import crypto from 'node:crypto';
import {
  DuplicateEventGuard,
  SlidingWindowRateLimiter,
  canonicalStringify,
} from '../../src/lib/sentinelEngine.ts';
import type { CapabilityStoreMetadata } from '../capability/consumptionStore.ts';
import type { CryptographicKeyProviderStatus } from '../crypto/keyProvider.ts';
import type {
  AuditAnchorProvider,
  AuditAnchorReceipt,
  AuditAnchorVerificationResult,
  DistributedCoordinator,
  DistributedCoordinatorMetadata,
  InfrastructureReadinessReport,
  LockAcquisitionResult,
  RateLimitDecision,
  SecurityEventBus,
} from './interfaces.ts';

export class LocalSingleNodeCoordinator implements DistributedCoordinator {
  readonly metadata: DistributedCoordinatorMetadata = {
    backend: 'local_single_node',
    distributedSafeAcrossNodes: false,
    limitationNote:
      'Execution locks, sliding-window rate limits, nonce replay guards, and idempotency sets operate in local process memory. Horizontal scaling across stateless instances requires Redis (SET NX PX / Lua) or PostgreSQL advisory locks.',
  };

  private readonly locks = new Map<string, { token: string; expiresAtMs: number }>();
  private readonly limiters = new Map<string, SlidingWindowRateLimiter>();
  private readonly nonceGuard = new DuplicateEventGuard(15 * 60_000);
  private readonly dedupeGuard = new DuplicateEventGuard(3_600_000);

  private getLimiter(bucket: string, limitPerWindow: number): SlidingWindowRateLimiter {
    let limiter = this.limiters.get(bucket);
    if (!limiter) {
      limiter = new SlidingWindowRateLimiter(limitPerWindow, 60_000);
      this.limiters.set(bucket, limiter);
    }
    return limiter;
  }

  async acquireExecutionLock(
    orgId: string,
    executionId: string,
    ttlMs = 30_000
  ): Promise<LockAcquisitionResult> {
    const key = `${orgId}:${executionId}`;
    const now = Date.now();
    const existing = this.locks.get(key);
    if (existing && existing.expiresAtMs > now) {
      return {
        acquired: false,
        reason: 'Execution is already locked by an active worker.',
      };
    }
    const lockToken = crypto.randomBytes(8).toString('hex');
    this.locks.set(key, { token: lockToken, expiresAtMs: now + Math.max(1000, ttlMs) });
    return { acquired: true, lockToken };
  }

  async releaseExecutionLock(
    orgId: string,
    executionId: string,
    lockToken?: string
  ): Promise<void> {
    const key = `${orgId}:${executionId}`;
    const existing = this.locks.get(key);
    if (!existing) return;
    if (!lockToken || existing.token === lockToken) {
      this.locks.delete(key);
    }
  }

  async checkRateLimit(
    bucket: string,
    key: string,
    limitPerWindow: number,
    nowMs = Date.now()
  ): Promise<RateLimitDecision> {
    return this.getLimiter(bucket, limitPerWindow).check(key, nowMs, limitPerWindow);
  }

  async countRateLimitInWindow(
    bucket: string,
    key: string,
    nowMs = Date.now()
  ): Promise<number> {
    return this.limiters.get(bucket)?.countInWindow(key, nowMs) ?? 0;
  }

  async registerNonce(
    orgId: string,
    agentId: string,
    nonce: string,
    nowMs = Date.now()
  ): Promise<boolean> {
    return this.nonceGuard.registerIfUnique(`${orgId}:${agentId}:${nonce}`, nowMs);
  }

  async registerIdempotency(dedupeKey: string, nowMs = Date.now()): Promise<boolean> {
    return this.dedupeGuard.registerIfUnique(dedupeKey, nowMs);
  }

  async resetOrgRateLimits(orgId: string): Promise<void> {
    for (const limiter of this.limiters.values()) {
      limiter.resetKey(orgId);
    }
  }
}

export class LocalAuditAnchorProvider implements AuditAnchorProvider {
  readonly anchorType = 'local_hmac_hash_chain' as const;
  readonly immutableWormBacked = false;
  private readonly getMacKey: () => Buffer;

  constructor(getMacKey: () => Buffer) {
    this.getMacKey = getMacKey;
  }

  getStatus() {
    return {
      anchorType: this.anchorType,
      immutableWormBacked: false,
      externalWormConfigured: Boolean(process.env.SENTINEL_AUDIT_WORM_ENDPOINT?.trim()),
      limitationNote:
        'Local SHA-256 hash chain with HMAC-SHA256 anchor receipts provides strong tamper detection inside the control plane. True external immutability requires exporting anchor heads to a WORM/Object-Lock ledger.',
    };
  }

  private computeAnchorDigest(payload: {
    orgId: string;
    executionId: string;
    headHash: string;
    chainLength: number;
    requestDigest: string;
    resultDigest: string | null;
    capabilityJti: string | null;
    anchoredAtMs: number;
  }): string {
    return crypto
      .createHash('sha256')
      .update(canonicalStringify({ v: 1, ...payload }), 'utf8')
      .digest('hex');
  }

  generateReceipt(input: {
    orgId: string;
    executionId: string;
    headHash: string;
    chainLength: number;
    requestDigest: string;
    resultDigest?: string | null;
    capabilityJti?: string | null;
    nowMs?: number;
  }): AuditAnchorReceipt {
    const anchoredAtMs = input.nowMs ?? Date.now();
    const core = {
      orgId: input.orgId,
      executionId: input.executionId,
      headHash: input.headHash,
      chainLength: input.chainLength,
      requestDigest: input.requestDigest,
      resultDigest: input.resultDigest ?? null,
      capabilityJti: input.capabilityJti ?? null,
      anchoredAtMs,
    };
    const anchorDigest = this.computeAnchorDigest(core);
    const anchorMac = crypto
      .createHmac('sha256', this.getMacKey())
      .update(`anchor|${anchorDigest}`, 'utf8')
      .digest('hex');

    return {
      anchorId: `anc_${anchoredAtMs}_${anchorDigest.slice(0, 8)}`,
      anchorType: 'local_hmac_hash_chain',
      immutableWormBacked: false,
      guaranteeScope: 'single_node_local',
      ...core,
      anchorDigest,
      anchorMac,
      note: 'Tamper-evident local HMAC+SHA256 hash-chain anchor (not an external WORM ledger).',
    };
  }

  verifyReceipt(
    receipt: AuditAnchorReceipt,
    expected: {
      orgId: string;
      executionId: string;
      headHash: string;
      requestDigest?: string;
      resultDigest?: string | null;
      capabilityJti?: string | null;
    }
  ): AuditAnchorVerificationResult {
    const recomputedDigest = this.computeAnchorDigest({
      orgId: receipt.orgId,
      executionId: receipt.executionId,
      headHash: receipt.headHash,
      chainLength: receipt.chainLength,
      requestDigest: receipt.requestDigest,
      resultDigest: receipt.resultDigest ?? null,
      capabilityJti: receipt.capabilityJti ?? null,
      anchoredAtMs: receipt.anchoredAtMs,
    });
    const digestValid = recomputedDigest === receipt.anchorDigest;

    const expectedMac = crypto
      .createHmac('sha256', this.getMacKey())
      .update(`anchor|${receipt.anchorDigest}`, 'utf8')
      .digest('hex');
    const macValid =
      typeof receipt.anchorMac === 'string' &&
      receipt.anchorMac.length === expectedMac.length &&
      crypto.timingSafeEqual(Buffer.from(receipt.anchorMac, 'utf8'), Buffer.from(expectedMac, 'utf8'));

    const headHashMatches =
      receipt.orgId === expected.orgId &&
      receipt.executionId === expected.executionId &&
      receipt.headHash === expected.headHash &&
      (expected.requestDigest === undefined || receipt.requestDigest === expected.requestDigest) &&
      (expected.resultDigest === undefined || (receipt.resultDigest ?? null) === expected.resultDigest) &&
      (expected.capabilityJti === undefined || (receipt.capabilityJti ?? null) === expected.capabilityJti);

    const valid = digestValid && macValid && headHashMatches;
    return {
      valid,
      anchorType: receipt.anchorType,
      immutableWormBacked: receipt.immutableWormBacked,
      digestValid,
      macValid,
      headHashMatches,
      ...(!valid
        ? {
            reason: !digestValid
              ? 'Anchor payload digest mismatch (evidence modified).'
              : !macValid
                ? 'Anchor HMAC signature verification failed.'
                : 'Anchor metadata does not match execution evidence head.',
          }
        : {}),
    };
  }
}

export class InMemorySecurityEventBus implements SecurityEventBus {
  readonly backend = 'in_memory_sse' as const;
  readonly distributedSafeAcrossNodes = false;
  private readonly listeners = new Map<string, Set<(payload: unknown) => void>>();

  async publish(topic: string, payload: unknown): Promise<void> {
    const subs = this.listeners.get(topic);
    if (!subs) return;
    for (const fn of subs) {
      try {
        fn(payload);
      } catch {
        // Isolate subscriber failures
      }
    }
  }

  subscribe(topic: string, listener: (payload: unknown) => void): () => void {
    let subs = this.listeners.get(topic);
    if (!subs) {
      subs = new Set();
      this.listeners.set(topic, subs);
    }
    subs.add(listener);
    return () => {
      subs?.delete(listener);
      if (subs && subs.size === 0) {
        this.listeners.delete(topic);
      }
    };
  }
}

export interface LocalInfrastructureRegistry {
  coordinator: DistributedCoordinator;
  auditAnchor: AuditAnchorProvider;
  eventBus: SecurityEventBus;
  getReadinessReport(params: {
    consumptionStoreMetadata: CapabilityStoreMetadata;
    keyProviderStatus: CryptographicKeyProviderStatus;
    statePersistencePath: string;
  }): InfrastructureReadinessReport;
}

export function createLocalInfrastructureRegistry(opts: {
  getAuditMacKey: () => Buffer;
}): LocalInfrastructureRegistry {
  const coordinator = new LocalSingleNodeCoordinator();
  const auditAnchor = new LocalAuditAnchorProvider(opts.getAuditMacKey);
  const eventBus = new InMemorySecurityEventBus();

  return {
    coordinator,
    auditAnchor,
    eventBus,
    getReadinessReport({ consumptionStoreMetadata, keyProviderStatus, statePersistencePath }) {
      const anchorStatus = auditAnchor.getStatus();
      const distributedSafeAcrossNodes =
        coordinator.metadata.distributedSafeAcrossNodes &&
        consumptionStoreMetadata.distributedSafeAcrossNodes;

      return {
        deploymentScope: distributedSafeAcrossNodes ? 'multi_node_distributed' : 'single_node_local',
        distributedSafeAcrossNodes,
        hardwareBackedSigning: keyProviderStatus.hardwareBacked,
        externalWormAuditAnchor: anchorStatus.immutableWormBacked,
        generatedAtMs: Date.now(),
        keyProvider: keyProviderStatus,
        subsystems: [
          {
            subsystem: 'key_provider',
            backend: keyProviderStatus.providerType,
            distributedSafeAcrossNodes: keyProviderStatus.providerType !== 'local_ed25519',
            hardwareOrWormBacked: keyProviderStatus.hardwareBacked,
            readyForSingleNode: keyProviderStatus.configured,
            readyForMultiNode: keyProviderStatus.providerType !== 'local_ed25519' && keyProviderStatus.configured,
            limitationNote: keyProviderStatus.limitationNote,
          },
          {
            subsystem: 'capability_consumption',
            backend: consumptionStoreMetadata.backend,
            distributedSafeAcrossNodes: consumptionStoreMetadata.distributedSafeAcrossNodes,
            hardwareOrWormBacked: false,
            readyForSingleNode: consumptionStoreMetadata.backend === 'atomic_local_fs',
            readyForMultiNode: consumptionStoreMetadata.distributedSafeAcrossNodes,
            limitationNote: consumptionStoreMetadata.limitationNote,
          },
          {
            subsystem: 'coordinator',
            backend: coordinator.metadata.backend,
            distributedSafeAcrossNodes: coordinator.metadata.distributedSafeAcrossNodes,
            hardwareOrWormBacked: false,
            readyForSingleNode: true,
            readyForMultiNode: false,
            limitationNote: coordinator.metadata.limitationNote,
          },
          {
            subsystem: 'execution_state',
            backend: 'local_memory_snapshot',
            distributedSafeAcrossNodes: false,
            hardwareOrWormBacked: false,
            readyForSingleNode: true,
            readyForMultiNode: false,
            limitationNote: `Persisted atomically to local snapshot (${statePersistencePath}); multi-node clusters require shared PostgreSQL/Firestore state transactions.`,
          },
          {
            subsystem: 'audit_storage',
            backend: 'local_hash_chain',
            distributedSafeAcrossNodes: false,
            hardwareOrWormBacked: false,
            readyForSingleNode: true,
            readyForMultiNode: false,
            limitationNote:
              'SHA-256 hash chain + HMAC-SHA256 signatures stored locally with snapshot durability.',
          },
          {
            subsystem: 'audit_anchor',
            backend: anchorStatus.anchorType,
            distributedSafeAcrossNodes: false,
            hardwareOrWormBacked: anchorStatus.immutableWormBacked,
            readyForSingleNode: true,
            readyForMultiNode: anchorStatus.immutableWormBacked,
            limitationNote: anchorStatus.limitationNote,
          },
          {
            subsystem: 'event_bus',
            backend: eventBus.backend,
            distributedSafeAcrossNodes: eventBus.distributedSafeAcrossNodes,
            hardwareOrWormBacked: false,
            readyForSingleNode: true,
            readyForMultiNode: false,
            limitationNote:
              'In-process SSE fanout. Cross-instance streaming requires Redis Pub/Sub or Kafka.',
          },
        ],
        productionRequirementsForHorizontalScale: [
          'Configure Redis / PostgreSQL adapter for CapabilityConsumptionStore single-use JTI claims & JTI revocations.',
          'Configure DistributedCoordinator backed by Redis / advisory locks for rate limits, nonces, and execution locks.',
          'Configure CryptographicKeyProvider with Cloud KMS or PKCS#11 HSM signing keys.',
          'Attach an external WORM AuditAnchorProvider (e.g., S3 Object Lock or immutable transparency log) for compliance immutability.',
        ],
      };
    },
  };
}
