import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  canonicalStringify,
  computeOperationParamsDigest,
  type ActionCategory,
  type ApprovalStatus,
  type RiskLevel,
} from '../../src/lib/sentinelEngine.ts';

export const DEFAULT_CAPABILITY_ISSUER = process.env.SENTINEL_ISSUER?.trim() || 'sentinel-control-plane';
export const DEFAULT_CAPABILITY_AUDIENCE = 'sentinel-protected-resource';

export interface CapabilityPolicyContext {
  matchedPolicyId: string | null;
  policyVersion: number;
  decision: 'allowed';
  riskLevel: RiskLevel;
  approvalId?: string;
  approvalStatus?: ApprovalStatus;
}

export interface CapabilityTokenClaims {
  ver: 2;
  jti: string;
  iss: string;
  aud: string;
  sub: string;
  execId: string;
  orgId: string;
  agentId: string;
  actionCategory: ActionCategory;
  toolName: string;
  targetResource: string;
  operationParamsDigest: string;
  requestDigest: string;
  policyContext: CapabilityPolicyContext;
  approvalId?: string;
  policyVersion: number;
  delegatedBy?: string;
  delegationScope?: {
    allowedCategories?: ActionCategory[];
    allowedToolPatterns?: string[];
    allowedResourcePatterns?: string[];
    maxTtlMinutes?: number;
  };
  receipt: string;
  iat: number;
  nbf: number;
  exp: number;
  issuedAtMs: number;
  expiresAtMs: number;
}

export interface PublicCapabilityJwk {
  kty: 'OKP';
  crv: 'Ed25519';
  use: 'sig';
  alg: 'EdDSA';
  kid: string;
  x: string;
  status: 'active' | 'verify_only' | 'revoked';
  createdAtMs: number;
  retiredAtMs?: number;
  revokedAtMs?: number;
}

interface StoredCapabilityKeyEntry {
  kid: string;
  status: 'active' | 'verify_only' | 'revoked';
  publicKeyPem: string;
  privateKeyPem?: string;
  publicJwk: PublicCapabilityJwk;
  createdAtMs: number;
  retiredAtMs?: number;
  revokedAtMs?: number;
  rotationReason?: string;
}

interface PersistedKeyRingFile {
  version: 2;
  issuer: string;
  activeKid: string;
  keys: StoredCapabilityKeyEntry[];
}

export interface CapabilityVerifyOptions {
  expectedIssuer?: string;
  expectedAudience?: string;
  expectedOrgId?: string;
  expectedAgentId?: string;
  expectedActionCategory?: ActionCategory;
  expectedToolName?: string;
  expectedTargetResource?: string;
  expectedRequestDigest?: string;
  expectedOperationParamsDigest?: string;
  expectedOperationParams?: Record<string, unknown>;
  nowMs?: number;
}

export type CapabilityVerifyResult =
  | {
      ok: true;
      kid: string;
      claims: CapabilityTokenClaims;
    }
  | {
      ok: false;
      status: 401 | 403;
      code: string;
      error: string;
    };

function generateEd25519KeyEntry(nowMs = Date.now(), reason = 'initial_boot'): StoredCapabilityKeyEntry {
  const kid = `capk_${nowMs}_${crypto.randomBytes(4).toString('hex')}`;
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const exportedJwk = publicKey.export({ format: 'jwk' }) as { x?: string };
  if (!exportedJwk.x) {
    throw new Error('Failed to export Ed25519 public JWK x coordinate.');
  }
  return {
    kid,
    status: 'active',
    publicKeyPem,
    privateKeyPem,
    publicJwk: {
      kty: 'OKP',
      crv: 'Ed25519',
      use: 'sig',
      alg: 'EdDSA',
      kid,
      x: exportedJwk.x,
      status: 'active',
      createdAtMs: nowMs,
    },
    createdAtMs: nowMs,
    rotationReason: reason,
  };
}

function normalizeEnvPrivateKeyInput(raw: string | undefined): string | null {
  if (!raw) return null;
  let cleaned = raw.trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"') && cleaned.length >= 2) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'") && cleaned.length >= 2)
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (!cleaned) return null;
  if (/^(MY_[A-Z0-9_]+|<[^>]+>|null|undefined|none|changeme)$/i.test(cleaned)) {
    return null;
  }
  const withNewlines = cleaned.replace(/\\n/g, '\n').trim();
  if (withNewlines.includes('-----BEGIN')) {
    return withNewlines;
  }
  try {
    const decoded = Buffer.from(cleaned, 'base64').toString('utf8').trim();
    if (decoded.includes('-----BEGIN')) {
      return decoded;
    }
  } catch {
    // Ignore non-base64 strings
  }
  return withNewlines;
}

function buildEntryFromEnv(privatePemRaw: string, kidOverride?: string, nowMs = Date.now()): StoredCapabilityKeyEntry {
  const normalizedInput = normalizeEnvPrivateKeyInput(privatePemRaw);
  if (!normalizedInput) {
    throw new Error('SENTINEL_CAPABILITY_ED25519_PRIVATE_KEY is empty or placeholder.');
  }

  let privateKey: crypto.KeyObject;
  if (normalizedInput.includes('-----BEGIN')) {
    privateKey = crypto.createPrivateKey(normalizedInput);
  } else {
    const compact = normalizedInput.replace(/\s+/g, '');
    const der = Buffer.from(compact, 'base64');
    if (der.length > 0 && der.toString('base64').replace(/=+$/, '') === compact.replace(/=+$/, '')) {
      privateKey = crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
    } else {
      privateKey = crypto.createPrivateKey(normalizedInput);
    }
  }

  if (privateKey.asymmetricKeyType !== 'ed25519') {
    throw new Error(`SENTINEL_CAPABILITY_ED25519_PRIVATE_KEY must be ed25519, received "${privateKey.asymmetricKeyType}"`);
  }
  const publicKey = crypto.createPublicKey(privateKey);
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const normalizedPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const exportedJwk = publicKey.export({ format: 'jwk' }) as { x?: string };
  if (!exportedJwk.x) {
    throw new Error('Failed to export Ed25519 public JWK from env key.');
  }
  const kid =
    kidOverride?.trim() ||
    `capk_env_${crypto.createHash('sha256').update(exportedJwk.x).digest('hex').slice(0, 12)}`;
  return {
    kid,
    status: 'active',
    publicKeyPem,
    privateKeyPem: normalizedPem,
    publicJwk: {
      kty: 'OKP',
      crv: 'Ed25519',
      use: 'sig',
      alg: 'EdDSA',
      kid,
      x: exportedJwk.x,
      status: 'active',
      createdAtMs: nowMs,
    },
    createdAtMs: nowMs,
    rotationReason: 'configured_env',
  };
}

export class CapabilityKeyManager {
  readonly issuer: string;
  private readonly keyRingPath: string | null;
  private keys = new Map<string, StoredCapabilityKeyEntry>();
  private activeKid = '';

  constructor(opts?: { keyRingPath?: string | null; issuer?: string }) {
    this.issuer = opts?.issuer?.trim() || DEFAULT_CAPABILITY_ISSUER;
    this.keyRingPath = opts?.keyRingPath === null ? null : opts?.keyRingPath || null;
    this.initialize();
  }

  private initialize(): void {
    const envPriv = normalizeEnvPrivateKeyInput(process.env.SENTINEL_CAPABILITY_ED25519_PRIVATE_KEY);
    const rawEnvKid = process.env.SENTINEL_CAPABILITY_KEY_ID?.trim();
    const envKid = rawEnvKid?.replace(/^(['"])(.*)\1$/, '$2').trim() || undefined;

    if (this.keyRingPath && fs.existsSync(this.keyRingPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.keyRingPath, 'utf8')) as PersistedKeyRingFile;
        if (parsed && Array.isArray(parsed.keys) && parsed.keys.length > 0 && parsed.activeKid) {
          for (const entry of parsed.keys) {
            if (entry?.kid && entry.publicKeyPem && entry.publicJwk) {
              this.keys.set(entry.kid, entry);
            }
          }
          if (this.keys.has(parsed.activeKid)) {
            this.activeKid = parsed.activeKid;
          }
        }
      } catch {
        // Fall through to re-generate cleanly if file is unreadable
      }
    }

    if (envPriv) {
      try {
        const envEntry = buildEntryFromEnv(envPriv, envKid);
        for (const existing of this.keys.values()) {
          if (existing.kid !== envEntry.kid && existing.status === 'active') {
            existing.status = 'verify_only';
            existing.publicJwk.status = 'verify_only';
            existing.retiredAtMs = existing.retiredAtMs ?? Date.now();
          }
        }
        this.keys.set(envEntry.kid, envEntry);
        this.activeKid = envEntry.kid;
        this.persist();
        return;
      } catch (err) {
        if (process.env.SENTINEL_STRICT_ENV_KEYS === 'true') {
          throw err;
        }
        const safeReason =
          err instanceof Error && err.message.includes('must be ed25519')
            ? err.message
            : 'Unable to parse SENTINEL_CAPABILITY_ED25519_PRIVATE_KEY as Ed25519 PKCS8 PEM/DER; falling back to local key ring.';
        console.warn(
          JSON.stringify({
            ts: new Date().toISOString(),
            level: 'warn',
            service: 'sentinel-control-plane',
            event: 'capability_env_key_invalid_fallback',
            reason: safeReason,
          })
        );
      }
    }

    if (!this.activeKid || !this.keys.get(this.activeKid)?.privateKeyPem) {
      const initial = generateEd25519KeyEntry(Date.now(), 'initial_boot');
      this.keys.set(initial.kid, initial);
      this.activeKid = initial.kid;
      this.persist();
    }
  }

  private persist(): void {
    if (!this.keyRingPath) return;
    try {
      fs.mkdirSync(path.dirname(this.keyRingPath), { recursive: true });
      const payload: PersistedKeyRingFile = {
        version: 2,
        issuer: this.issuer,
        activeKid: this.activeKid,
        keys: Array.from(this.keys.values()),
      };
      const tmp = `${this.keyRingPath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, this.keyRingPath);
    } catch {
      // Best-effort persistence in read-only containers; in-memory keys stay active
    }
  }

  getActiveKeyId(): string {
    return this.activeKid;
  }

  /**
   * Exports strictly PUBLIC verification keys (never private key material or HMAC secrets).
   */
  getPublicJwks(includeRevoked = false): {
    issuer: string;
    activeKid: string;
    keys: PublicCapabilityJwk[];
  } {
    const keys = Array.from(this.keys.values())
      .filter((k) => includeRevoked || k.status !== 'revoked')
      .map((k) => ({ ...k.publicJwk, status: k.status }));
    return {
      issuer: this.issuer,
      activeKid: this.activeKid,
      keys,
    };
  }

  rotateKey(reason = 'scheduled_rotation', nowMs = Date.now()): {
    previousKid: string;
    newKid: string;
    publicJwks: PublicCapabilityJwk[];
  } {
    const previousKid = this.activeKid;
    const prev = this.keys.get(previousKid);
    if (prev && prev.status === 'active') {
      prev.status = 'verify_only';
      prev.publicJwk.status = 'verify_only';
      prev.retiredAtMs = nowMs;
    }

    const nextEntry = generateEd25519KeyEntry(nowMs, reason);
    this.keys.set(nextEntry.kid, nextEntry);
    this.activeKid = nextEntry.kid;
    this.persist();

    return {
      previousKid,
      newKid: nextEntry.kid,
      publicJwks: this.getPublicJwks().keys,
    };
  }

  revokeKey(kid: string, reason = 'key_compromise', nowMs = Date.now()): {
    revoked: boolean;
    activeKid: string;
    autoRotated: boolean;
    error?: string;
  } {
    const target = this.keys.get(kid);
    if (!target) {
      return {
        revoked: false,
        activeKid: this.activeKid,
        autoRotated: false,
        error: `Signing key "${kid}" not found in key ring.`,
      };
    }
    target.status = 'revoked';
    target.publicJwk.status = 'revoked';
    target.revokedAtMs = nowMs;
    target.rotationReason = reason;
    // Strip private key material once revoked so compromised key can never sign again
    delete target.privateKeyPem;

    let autoRotated = false;
    if (this.activeKid === kid) {
      const replacement = generateEd25519KeyEntry(nowMs, `auto_rotate_after_revoke:${kid}`);
      this.keys.set(replacement.kid, replacement);
      this.activeKid = replacement.kid;
      autoRotated = true;
    }

    this.persist();
    return {
      revoked: true,
      activeKid: this.activeKid,
      autoRotated,
    };
  }

  mintCapabilityToken(claimsInput: Omit<CapabilityTokenClaims, 'ver' | 'iss' | 'sub' | 'iat' | 'nbf' | 'exp'> & {
    iss?: string;
    nbfMs?: number;
  }): { token: string; kid: string; claims: CapabilityTokenClaims } {
    const active = this.keys.get(this.activeKid);
    if (!active || active.status !== 'active' || !active.privateKeyPem) {
      throw new Error('No active Ed25519 capability signing key is available.');
    }

    const iat = claimsInput.issuedAtMs;
    const nbf = claimsInput.nbfMs ?? iat;
    const exp = claimsInput.expiresAtMs;
    if (!Number.isFinite(iat) || !Number.isFinite(exp) || exp <= iat) {
      throw new Error('Capability token expiration must be strictly greater than issuance time.');
    }
    if (!claimsInput.aud || !claimsInput.aud.trim()) {
      throw new Error('Capability token requires explicit intended audience ("aud").');
    }

    const claims: CapabilityTokenClaims = {
      ...claimsInput,
      ver: 2,
      iss: claimsInput.iss?.trim() || this.issuer,
      aud: claimsInput.aud.trim(),
      sub: claimsInput.agentId,
      iat,
      nbf,
      exp,
    };

    const headerB64 = Buffer.from(
      canonicalStringify({
        alg: 'EdDSA',
        typ: 'sentinel-cap+jwt',
        kid: active.kid,
      }),
      'utf8'
    ).toString('base64url');
    const payloadB64 = Buffer.from(canonicalStringify(claims), 'utf8').toString('base64url');
    const signingInput = `${headerB64}.${payloadB64}`;
    const signature = crypto.sign(null, Buffer.from(signingInput, 'utf8'), active.privateKeyPem);

    return {
      token: `${signingInput}.${signature.toString('base64url')}`,
      kid: active.kid,
      claims,
    };
  }

  async verifyCapabilityToken(
    token: string,
    opts: CapabilityVerifyOptions = {}
  ): Promise<CapabilityVerifyResult> {
    return verifyEd25519CapabilityToken(
      token,
      (kid) => {
        const entry = this.keys.get(kid);
        if (!entry) return { found: false as const };
        return {
          found: true as const,
          status: entry.status,
          publicKeyPem: entry.publicKeyPem,
        };
      },
      {
        ...opts,
        expectedIssuer: opts.expectedIssuer ?? this.issuer,
      }
    );
  }
}

export async function verifyEd25519CapabilityToken(
  token: string,
  resolveKey: (
    kid: string
  ) =>
    | { found: false }
    | { found: true; status: 'active' | 'verify_only' | 'revoked'; publicKeyPem?: string; publicJwk?: PublicCapabilityJwk },
  opts: CapabilityVerifyOptions = {}
): Promise<CapabilityVerifyResult> {
  const parts = String(token || '').split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    return {
      ok: false,
      status: 401,
      code: 'MALFORMED_CAPABILITY_TOKEN',
      error: 'Capability token must be a compact 3-part EdDSA JWS token.',
    };
  }

  const [headerB64, payloadB64, sigB64] = parts;
  let header: { alg?: unknown; typ?: unknown; kid?: unknown };
  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')) as typeof header;
  } catch {
    return {
      ok: false,
      status: 401,
      code: 'MALFORMED_CAPABILITY_HEADER',
      error: 'Unable to parse capability token header.',
    };
  }

  if (header.alg !== 'EdDSA' || header.typ !== 'sentinel-cap+jwt' || typeof header.kid !== 'string' || !header.kid) {
    return {
      ok: false,
      status: 401,
      code: 'UNSUPPORTED_CAPABILITY_ALG',
      error: 'Capability token must declare alg="EdDSA", typ="sentinel-cap+jwt", and a valid kid.',
    };
  }

  const keyInfo = resolveKey(header.kid);
  if (!keyInfo.found) {
    return {
      ok: false,
      status: 401,
      code: 'UNKNOWN_SIGNING_KEY',
      error: `Capability signing key "${header.kid}" is not recognized.`,
    };
  }
  if (keyInfo.status === 'revoked') {
    return {
      ok: false,
      status: 401,
      code: 'CAPABILITY_KEY_REVOKED',
      error: `Capability signing key "${header.kid}" has been revoked.`,
    };
  }

  let sigValid = false;
  try {
    const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, 'utf8');
    const sigBuf = Buffer.from(sigB64, 'base64url');
    if (sigBuf.length !== 64) {
      return {
        ok: false,
        status: 401,
        code: 'INVALID_CAPABILITY_SIGNATURE',
        error: 'Ed25519 capability signature length invalid.',
      };
    }
    const pubKeyObj = keyInfo.publicKeyPem
      ? crypto.createPublicKey(keyInfo.publicKeyPem)
      : keyInfo.publicJwk
        ? crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: keyInfo.publicJwk.x }, format: 'jwk' })
        : null;
    if (!pubKeyObj) {
      return {
        ok: false,
        status: 401,
        code: 'UNKNOWN_SIGNING_KEY',
        error: 'No public verification material for capability kid.',
      };
    }
    sigValid = crypto.verify(null, signingInput, pubKeyObj, sigBuf);
  } catch {
    sigValid = false;
  }

  if (!sigValid) {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_CAPABILITY_SIGNATURE',
      error: 'Ed25519 capability cryptographic signature verification failed.',
    };
  }

  let claims: CapabilityTokenClaims;
  try {
    claims = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as CapabilityTokenClaims;
  } catch {
    return {
      ok: false,
      status: 401,
      code: 'MALFORMED_CAPABILITY_PAYLOAD',
      error: 'Unable to parse capability token claims.',
    };
  }

  if (
    claims.ver !== 2 ||
    !claims.jti ||
    !claims.iss ||
    !claims.aud ||
    !claims.sub ||
    !claims.execId ||
    !claims.orgId ||
    !claims.agentId ||
    claims.sub !== claims.agentId ||
    !claims.toolName ||
    !claims.targetResource ||
    !claims.actionCategory ||
    !claims.operationParamsDigest ||
    !claims.policyContext ||
    claims.policyContext.decision !== 'allowed'
  ) {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_CAPABILITY_CLAIMS',
      error: 'Capability token missing required security claims.',
    };
  }

  const nowMs = opts.nowMs ?? Date.now();
  if (!Number.isFinite(claims.iat) || !Number.isFinite(claims.nbf) || !Number.isFinite(claims.exp) || claims.exp <= claims.iat) {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_CAPABILITY_TIMESTAMPS',
      error: 'Capability token validity timestamps are invalid.',
    };
  }
  if (nowMs < claims.nbf) {
    return {
      ok: false,
      status: 401,
      code: 'CAPABILITY_NOT_YET_VALID',
      error: 'Capability token is not valid before its nbf timestamp.',
    };
  }
  if (nowMs > claims.exp || nowMs > claims.expiresAtMs) {
    return {
      ok: false,
      status: 401,
      code: 'CAPABILITY_EXPIRED',
      error: 'Capability token has expired.',
    };
  }

  if (opts.expectedIssuer && claims.iss !== opts.expectedIssuer) {
    return {
      ok: false,
      status: 403,
      code: 'CAPABILITY_ISSUER_MISMATCH',
      error: `Untrusted capability issuer "${claims.iss}".`,
    };
  }
  if (opts.expectedAudience && claims.aud !== opts.expectedAudience) {
    return {
      ok: false,
      status: 403,
      code: 'CAPABILITY_AUDIENCE_MISMATCH',
      error: `Capability audience "${claims.aud}" does not match expected resource "${opts.expectedAudience}".`,
    };
  }
  if (opts.expectedOrgId && claims.orgId !== opts.expectedOrgId) {
    return {
      ok: false,
      status: 403,
      code: 'TENANT_MISMATCH',
      error: 'Capability token belongs to a different organization.',
    };
  }
  if (opts.expectedAgentId && claims.agentId !== opts.expectedAgentId) {
    return {
      ok: false,
      status: 403,
      code: 'CAPABILITY_AGENT_MISMATCH',
      error: 'Capability token belongs to a different agent.',
    };
  }
  if (
    (opts.expectedActionCategory !== undefined && claims.actionCategory !== opts.expectedActionCategory) ||
    (opts.expectedToolName !== undefined && claims.toolName !== opts.expectedToolName) ||
    (opts.expectedTargetResource !== undefined && claims.targetResource !== opts.expectedTargetResource)
  ) {
    return {
      ok: false,
      status: 403,
      code: 'CAPABILITY_SCOPE_MISMATCH',
      error: 'Capability token binding does not match requested protected resource, category, or tool.',
    };
  }
  if (opts.expectedRequestDigest !== undefined && claims.requestDigest !== opts.expectedRequestDigest) {
    return {
      ok: false,
      status: 403,
      code: 'CAPABILITY_DIGEST_MISMATCH',
      error: 'Capability requestDigest does not match authorized execution.',
    };
  }
  if (
    opts.expectedOperationParamsDigest !== undefined &&
    claims.operationParamsDigest !== opts.expectedOperationParamsDigest
  ) {
    return {
      ok: false,
      status: 403,
      code: 'CAPABILITY_PARAMS_MISMATCH',
      error: 'Operation parameter digest does not match capability authorization.',
    };
  }
  if (opts.expectedOperationParams !== undefined) {
    const computedDigest = await computeOperationParamsDigest({
      orgId: claims.orgId,
      agentId: claims.agentId,
      audience: claims.aud,
      actionCategory: claims.actionCategory,
      toolName: claims.toolName,
      targetResource: claims.targetResource,
      operationParams: opts.expectedOperationParams,
    });
    if (computedDigest !== claims.operationParamsDigest) {
      return {
        ok: false,
        status: 403,
        code: 'CAPABILITY_PARAMS_MISMATCH',
        error: 'Security-relevant operation parameters were altered after capability issuance.',
      };
    }
  }

  return {
    ok: true,
    kid: header.kid,
    claims,
  };
}
