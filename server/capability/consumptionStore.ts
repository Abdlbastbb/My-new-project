import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface ConsumedCapabilityRecord {
  jti: string;
  orgId: string;
  execId: string;
  agentId: string;
  audience: string;
  requestDigest: string;
  consumedAtMs: number;
  expiresAtMs: number;
}

export interface CapabilityClaimRequest {
  jti: string;
  orgId: string;
  execId: string;
  agentId: string;
  audience: string;
  requestDigest: string;
  expiresAtMs: number;
  nowMs?: number;
}

export type CapabilityClaimResult =
  | {
      ok: true;
      record: ConsumedCapabilityRecord;
    }
  | {
      ok: false;
      status: 401 | 409 | 503;
      code: 'CAPABILITY_EXPIRED' | 'CAPABILITY_REPLAY_DETECTED' | 'CAPABILITY_STORAGE_UNAVAILABLE';
      error: string;
      consumedAtMs?: number;
    };

export interface RevokedCapabilityRecord {
  jti: string;
  orgId: string;
  execId?: string;
  agentId?: string;
  reason: string;
  revokedBy: string;
  revokedAtMs: number;
  expiresAtMs?: number;
}

export interface RevokeCapabilityRequest {
  jti: string;
  orgId: string;
  execId?: string;
  agentId?: string;
  reason: string;
  revokedBy: string;
  expiresAtMs?: number;
  nowMs?: number;
}

export type RevokeCapabilityResult =
  | {
      ok: true;
      alreadyRevoked: boolean;
      record: RevokedCapabilityRecord;
    }
  | {
      ok: false;
      status: 503;
      code: 'CAPABILITY_STORAGE_UNAVAILABLE';
      error: string;
    };

export type RevocationLookupResult =
  | {
      ok: true;
      revoked: boolean;
      record: RevokedCapabilityRecord | null;
    }
  | {
      ok: false;
      status: 503;
      code: 'CAPABILITY_STORAGE_UNAVAILABLE';
      error: string;
    };

export interface CapabilityStoreMetadata {
  backend: 'atomic_local_fs' | 'fail_closed_fault';
  distributedSafeAcrossNodes: boolean;
  claimDirectory?: string;
  limitationNote: string;
}

/**
 * Storage abstraction for atomic single-use capability consumption & individual JTI revocation.
 *
 * Production horizontal scaling across multiple stateless nodes MUST supply a
 * distributed transactional implementation (PostgreSQL UNIQUE INSERT / Redis SET NX PX /
 * Firestore create-transaction). Process-local or local-FS adapters must NEVER claim
 * multi-node distributed replay protection.
 */
export interface CapabilityConsumptionStore {
  readonly metadata: CapabilityStoreMetadata;
  claimSingleUse(req: CapabilityClaimRequest): Promise<CapabilityClaimResult>;
  getClaim(orgId: string, jti: string): Promise<ConsumedCapabilityRecord | null>;
  revokeCapability(req: RevokeCapabilityRequest): Promise<RevokeCapabilityResult>;
  isCapabilityRevoked(orgId: string, jti: string): Promise<RevocationLookupResult>;
  listRevokedCapabilities(orgId: string): Promise<RevokedCapabilityRecord[]>;
  resetForSandbox(): Promise<void>;
  healthCheck(): Promise<{ ok: boolean; detail: string }>;
}

function claimFileKey(orgId: string, jti: string): string {
  return crypto.createHash('sha256').update(`${orgId}:${jti}`, 'utf8').digest('hex');
}

/**
 * Strongest local-host atomic single-use capability consumption adapter without an external DB:
 * uses POSIX kernel-atomic `O_CREAT | O_EXCL` exclusive claim file creation per `(orgId, jti)`
 * combined with fsync durability and per-token async mutex serialization.
 *
 * Explicit limitation: safe against concurrent requests and local multi-process workers sharing
 * one filesystem, NOT safe across separate cloud instances lacking shared POSIX storage.
 */
export class AtomicFileCapabilityConsumptionStore implements CapabilityConsumptionStore {
  readonly metadata: CapabilityStoreMetadata;
  private readonly claimDir: string;
  private readonly keyQueues = new Map<string, Promise<unknown>>();

  constructor(claimDir: string) {
    this.claimDir = path.resolve(claimDir);
    this.metadata = {
      backend: 'atomic_local_fs',
      distributedSafeAcrossNodes: false,
      claimDirectory: this.claimDir,
      limitationNote:
        'Uses POSIX O_CREAT|O_EXCL atomic claim & revocation files on local disk. Guarantees single-use atomicity and JTI revocation under concurrency and restarts on one host/shared volume; multi-region/stateless multi-node deployments require replacing this adapter with a shared transactional DB (Postgres/Redis/Firestore).',
    };
    fs.mkdirSync(this.claimDir, { recursive: true, mode: 0o700 });
  }

  private resolveClaimPath(orgId: string, jti: string): string {
    const digest = claimFileKey(orgId, jti);
    const resolved = path.resolve(this.claimDir, `${digest}.claim.json`);
    if (!resolved.startsWith(this.claimDir + path.sep)) {
      throw new Error('Resolved claim path escaped claim directory boundary.');
    }
    return resolved;
  }

  private resolveRevokePath(orgId: string, jti: string): string {
    const digest = claimFileKey(orgId, jti);
    const resolved = path.resolve(this.claimDir, `${digest}.revoked.json`);
    if (!resolved.startsWith(this.claimDir + path.sep)) {
      throw new Error('Resolved revocation path escaped claim directory boundary.');
    }
    return resolved;
  }

  private enqueue<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.keyQueues.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const settled = next.then(
      () => undefined,
      () => undefined
    );
    this.keyQueues.set(key, settled);
    void settled.finally(() => {
      if (this.keyQueues.get(key) === settled) {
        this.keyQueues.delete(key);
      }
    });
    return next;
  }

  async claimSingleUse(req: CapabilityClaimRequest): Promise<CapabilityClaimResult> {
    const nowMs = req.nowMs ?? Date.now();
    if (!req.jti || !req.orgId || !req.execId || !req.agentId) {
      return {
        ok: false,
        status: 503,
        code: 'CAPABILITY_STORAGE_UNAVAILABLE',
        error: 'Incomplete capability consumption claim metadata; failing closed.',
      };
    }
    if (req.expiresAtMs > 0 && nowMs > req.expiresAtMs) {
      return {
        ok: false,
        status: 401,
        code: 'CAPABILITY_EXPIRED',
        error: 'Capability token expired prior to atomic consumption.',
      };
    }

    const lockKey = `${req.orgId}:${req.jti}`;
    return this.enqueue(lockKey, async () => {
      let claimPath: string;
      try {
        claimPath = this.resolveClaimPath(req.orgId, req.jti);
      } catch (err) {
        return {
          ok: false,
          status: 503,
          code: 'CAPABILITY_STORAGE_UNAVAILABLE',
          error: err instanceof Error ? err.message : 'Invalid claim path.',
        };
      }

      const record: ConsumedCapabilityRecord = {
        jti: req.jti,
        orgId: req.orgId,
        execId: req.execId,
        agentId: req.agentId,
        audience: req.audience,
        requestDigest: req.requestDigest,
        consumedAtMs: nowMs,
        expiresAtMs: req.expiresAtMs,
      };

      let fd: number | null = null;
      try {
        if (!fs.existsSync(this.claimDir)) {
          fs.mkdirSync(this.claimDir, { recursive: true, mode: 0o700 });
        }
        fd = fs.openSync(
          claimPath,
          fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY,
          0o600
        );
        fs.writeFileSync(fd, JSON.stringify(record), 'utf8');
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        fd = null;
        return { ok: true, record };
      } catch (err) {
        if (fd !== null) {
          try {
            fs.closeSync(fd);
          } catch {
            // ignore close cleanup error
          }
        }
        const nodeErr = err as NodeJS.ErrnoException;
        if (nodeErr?.code === 'EEXIST') {
          let existingConsumedAt: number | undefined;
          try {
            const existingRaw = JSON.parse(fs.readFileSync(claimPath, 'utf8')) as Partial<ConsumedCapabilityRecord>;
            if (typeof existingRaw.consumedAtMs === 'number') {
              existingConsumedAt = existingRaw.consumedAtMs;
            }
          } catch {
            // Existing lock file present even if metadata unreadable -> still treat as consumed
          }
          return {
            ok: false,
            status: 409,
            code: 'CAPABILITY_REPLAY_DETECTED',
            error: 'Single-use capability token has already been consumed.',
            consumedAtMs: existingConsumedAt,
          };
        }

        return {
          ok: false,
          status: 503,
          code: 'CAPABILITY_STORAGE_UNAVAILABLE',
          error: `Replay-protection storage failure (${nodeErr?.code || 'IO_ERROR'}): failing closed.`,
        };
      }
    });
  }

  async getClaim(orgId: string, jti: string): Promise<ConsumedCapabilityRecord | null> {
    try {
      const claimPath = this.resolveClaimPath(orgId, jti);
      if (!fs.existsSync(claimPath)) return null;
      return JSON.parse(fs.readFileSync(claimPath, 'utf8')) as ConsumedCapabilityRecord;
    } catch {
      return null;
    }
  }

  async revokeCapability(req: RevokeCapabilityRequest): Promise<RevokeCapabilityResult> {
    const nowMs = req.nowMs ?? Date.now();
    if (!req.jti || !req.orgId) {
      return {
        ok: false,
        status: 503,
        code: 'CAPABILITY_STORAGE_UNAVAILABLE',
        error: 'Incomplete capability revocation metadata; failing closed.',
      };
    }

    const lockKey = `revoke:${req.orgId}:${req.jti}`;
    return this.enqueue(lockKey, async () => {
      let revokePath: string;
      try {
        revokePath = this.resolveRevokePath(req.orgId, req.jti);
      } catch (err) {
        return {
          ok: false,
          status: 503,
          code: 'CAPABILITY_STORAGE_UNAVAILABLE',
          error: err instanceof Error ? err.message : 'Invalid revocation path.',
        };
      }

      const record: RevokedCapabilityRecord = {
        jti: req.jti,
        orgId: req.orgId,
        ...(req.execId ? { execId: req.execId } : {}),
        ...(req.agentId ? { agentId: req.agentId } : {}),
        reason: req.reason || 'operator_revoked',
        revokedBy: req.revokedBy || 'system',
        revokedAtMs: nowMs,
        ...(req.expiresAtMs ? { expiresAtMs: req.expiresAtMs } : {}),
      };

      let fd: number | null = null;
      try {
        if (!fs.existsSync(this.claimDir)) {
          fs.mkdirSync(this.claimDir, { recursive: true, mode: 0o700 });
        }
        fd = fs.openSync(
          revokePath,
          fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY,
          0o600
        );
        fs.writeFileSync(fd, JSON.stringify(record), 'utf8');
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        fd = null;
        return { ok: true, alreadyRevoked: false, record };
      } catch (err) {
        if (fd !== null) {
          try {
            fs.closeSync(fd);
          } catch {
            // ignore close cleanup
          }
        }
        const nodeErr = err as NodeJS.ErrnoException;
        if (nodeErr?.code === 'EEXIST') {
          try {
            const existing = JSON.parse(
              fs.readFileSync(revokePath, 'utf8')
            ) as RevokedCapabilityRecord;
            return { ok: true, alreadyRevoked: true, record: existing };
          } catch {
            return { ok: true, alreadyRevoked: true, record };
          }
        }
        return {
          ok: false,
          status: 503,
          code: 'CAPABILITY_STORAGE_UNAVAILABLE',
          error: `Capability revocation storage failure (${nodeErr?.code || 'IO_ERROR'}): failing closed.`,
        };
      }
    });
  }

  async isCapabilityRevoked(orgId: string, jti: string): Promise<RevocationLookupResult> {
    if (!orgId || !jti) {
      return {
        ok: false,
        status: 503,
        code: 'CAPABILITY_STORAGE_UNAVAILABLE',
        error: 'Cannot evaluate capability revocation without orgId and jti.',
      };
    }
    try {
      const revokePath = this.resolveRevokePath(orgId, jti);
      if (!fs.existsSync(revokePath)) {
        return { ok: true, revoked: false, record: null };
      }
      const parsed = JSON.parse(fs.readFileSync(revokePath, 'utf8')) as RevokedCapabilityRecord;
      return { ok: true, revoked: true, record: parsed };
    } catch (err) {
      const nodeErr = err as NodeJS.ErrnoException;
      return {
        ok: false,
        status: 503,
        code: 'CAPABILITY_STORAGE_UNAVAILABLE',
        error: `Capability revocation lookup failed (${nodeErr?.code || 'IO_ERROR'}): failing closed.`,
      };
    }
  }

  async listRevokedCapabilities(orgId: string): Promise<RevokedCapabilityRecord[]> {
    if (!fs.existsSync(this.claimDir)) return [];
    const results: RevokedCapabilityRecord[] = [];
    for (const entry of fs.readdirSync(this.claimDir)) {
      if (!entry.endsWith('.revoked.json')) continue;
      const fullPath = path.resolve(this.claimDir, entry);
      if (!fullPath.startsWith(this.claimDir + path.sep)) continue;
      try {
        const rec = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as RevokedCapabilityRecord;
        if (rec && rec.orgId === orgId) {
          results.push(rec);
        }
      } catch {
        // Ignore corrupt/partial unrelated entry during listing
      }
    }
    return results.sort((a, b) => b.revokedAtMs - a.revokedAtMs);
  }

  async resetForSandbox(): Promise<void> {
    if (!fs.existsSync(this.claimDir)) return;
    for (const entry of fs.readdirSync(this.claimDir)) {
      if (entry.endsWith('.claim.json') || entry.endsWith('.revoked.json')) {
        fs.rmSync(path.join(this.claimDir, entry), { force: true });
      }
    }
  }

  async healthCheck(): Promise<{ ok: boolean; detail: string }> {
    try {
      const probePath = path.join(this.claimDir, `.health_${process.pid}_${Date.now()}.tmp`);
      const fd = fs.openSync(
        probePath,
        fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY,
        0o600
      );
      fs.closeSync(fd);
      fs.rmSync(probePath, { force: true });
      return { ok: true, detail: `Atomic local FS claim & revocation store writable at ${this.claimDir}` };
    } catch (err) {
      const nodeErr = err as NodeJS.ErrnoException;
      return {
        ok: false,
        detail: `Replay store health check failed (${nodeErr?.code || 'ERR'}): failing closed`,
      };
    }
  }
}

/**
 * Deterministic fail-closed store adapter used when replay-protection storage cannot be reached
 * or for security chaos testing.
 */
export class FailClosedCapabilityConsumptionStore implements CapabilityConsumptionStore {
  readonly metadata: CapabilityStoreMetadata = {
    backend: 'fail_closed_fault',
    distributedSafeAcrossNodes: false,
    limitationNote: 'Simulated or degraded unavailable replay-protection backend that strictly fails closed.',
  };

  private readonly reason: string;

  constructor(reason = 'Configured replay-protection database unavailable.') {
    this.reason = reason;
  }

  async claimSingleUse(_req?: CapabilityClaimRequest): Promise<CapabilityClaimResult> {
    return {
      ok: false,
      status: 503,
      code: 'CAPABILITY_STORAGE_UNAVAILABLE',
      error: `${this.reason} Capability consumption denied (fail-closed).`,
    };
  }

  async getClaim(_orgId?: string, _jti?: string): Promise<null> {
    return null;
  }

  async revokeCapability(_req?: RevokeCapabilityRequest): Promise<RevokeCapabilityResult> {
    return {
      ok: false,
      status: 503,
      code: 'CAPABILITY_STORAGE_UNAVAILABLE',
      error: `${this.reason} Capability revocation denied (fail-closed).`,
    };
  }

  async isCapabilityRevoked(_orgId?: string, _jti?: string): Promise<RevocationLookupResult> {
    return {
      ok: false,
      status: 503,
      code: 'CAPABILITY_STORAGE_UNAVAILABLE',
      error: `${this.reason} Capability revocation check denied (fail-closed).`,
    };
  }

  async listRevokedCapabilities(_orgId?: string): Promise<RevokedCapabilityRecord[]> {
    return [];
  }

  async resetForSandbox(_orgId?: string): Promise<void> {
    // no-op
  }

  async healthCheck(): Promise<{ ok: boolean; detail: string }> {
    return { ok: false, detail: this.reason };
  }
}
