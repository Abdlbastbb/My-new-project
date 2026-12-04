import crypto from 'node:crypto';
import {
  checkAgentCapabilityScope,
  matchGlobPattern,
  type ActionCategory,
  type AgentRecord,
} from '../../src/lib/sentinelEngine.ts';

export type ServiceIdentityStatus = 'ACTIVE' | 'PAUSED' | 'REVOKED';

export interface ServiceIdentityRecord {
  id: string;
  orgId: string;
  name: string;
  description: string;
  allowedAudiences: string[];
  status: ServiceIdentityStatus;
  keyPrefix: string;
  keyHash: string;
  keyRevoked: boolean;
  createdAtMs: number;
  updatedAtMs: number;
  lastUsedAtMs?: number;
}

export type SanitizedServiceIdentityRecord = Omit<ServiceIdentityRecord, 'keyHash'>;

export interface DelegationScopeSpec {
  allowedCategories?: ActionCategory[];
  allowedToolPatterns?: string[];
  allowedResourcePatterns?: string[];
  maxTtlMinutes?: number;
}

export interface DelegationRequestInput {
  delegatedByAgentId: string;
  scope?: DelegationScopeSpec;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function generateServiceIdentityKey(): {
  plaintextKeyOnce: string;
  keyPrefix: string;
  keyHash: string;
} {
  const token = crypto.randomBytes(18).toString('hex');
  const plaintextKeyOnce = `snt_srv_${token}`;
  return {
    plaintextKeyOnce,
    keyPrefix: plaintextKeyOnce.slice(0, 16),
    keyHash: sha256Hex(plaintextKeyOnce),
  };
}

export function sanitizeServiceIdentity(rec: ServiceIdentityRecord): SanitizedServiceIdentityRecord {
  const { keyHash: _omitted, ...safe } = rec;
  return {
    ...safe,
    allowedAudiences: [...rec.allowedAudiences],
  };
}

export function createServiceIdentityRecord(params: {
  orgId: string;
  name: string;
  description?: string;
  allowedAudiences: string[];
  nowMs?: number;
}): { record: ServiceIdentityRecord; plaintextKeyOnce: string } {
  const nowMs = params.nowMs ?? Date.now();
  const key = generateServiceIdentityKey();
  const cleanAudiences = Array.from(
    new Set(
      params.allowedAudiences
        .map((a) => a.trim())
        .filter((a) => a.length > 0)
    )
  );
  if (cleanAudiences.length === 0) {
    throw new Error('At least one allowed audience must be configured for a service identity.');
  }
  const record: ServiceIdentityRecord = {
    id: `srv_${crypto.randomBytes(6).toString('hex')}`,
    orgId: params.orgId,
    name: params.name.trim(),
    description: (params.description ?? '').trim() || 'Downstream Protected Resource PEP verifier identity',
    allowedAudiences: cleanAudiences,
    status: 'ACTIVE',
    keyPrefix: key.keyPrefix,
    keyHash: key.keyHash,
    keyRevoked: false,
    createdAtMs: nowMs,
    updatedAtMs: nowMs,
  };
  return { record, plaintextKeyOnce: key.plaintextKeyOnce };
}

export function serviceSupportsAudience(service: ServiceIdentityRecord, audience: string): boolean {
  if (!audience) return false;
  return service.allowedAudiences.some(
    (pat) => pat === '*' || pat === audience || matchGlobPattern(pat, audience)
  );
}

export function authenticateServiceKeyAcrossOrgs<T extends { serviceIdentities: ServiceIdentityRecord[] }>(
  orgs: Iterable<T>,
  rawKey: string
):
  | { ok: true; org: T; service: ServiceIdentityRecord }
  | { ok: false; status: 401 | 403; code: string; error: string } {
  if (!rawKey || rawKey.length < 16 || rawKey.length > 128 || !rawKey.startsWith('snt_srv_')) {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_SERVICE_CREDENTIAL',
      error: 'Missing or malformed service identity credential (expected snt_srv_*).',
    };
  }
  const presentedHash = sha256Hex(rawKey);
  for (const org of orgs) {
    for (const svc of org.serviceIdentities) {
      if (timingSafeHexEqual(presentedHash, svc.keyHash)) {
        if (svc.keyRevoked || svc.status === 'REVOKED' || svc.status === 'PAUSED') {
          return {
            ok: false,
            status: 401,
            code: 'SERVICE_IDENTITY_REVOKED',
            error: `Service identity "${svc.name}" (${svc.id}) is ${svc.keyRevoked ? 'REVOKED' : svc.status}.`,
          };
        }
        svc.lastUsedAtMs = Date.now();
        return { ok: true, org, service: svc };
      }
    }
  }
  return {
    ok: false,
    status: 401,
    code: 'UNKNOWN_SERVICE_KEY',
    error: 'Service identity credential rejected or rotated.',
  };
}

/**
 * Validates monotonic permission narrowing when one agent acts under a delegated grant
 * from another agent (or a narrowed session scope). Delegations can strictly narrow
 * categories, tools, resources, and TTL — never expand beyond parent privileges.
 */
export function validateScopedDelegation(params: {
  orgAgents: AgentRecord[];
  actingAgent: AgentRecord;
  delegation: DelegationRequestInput;
  requestedActionCategory: ActionCategory;
  requestedToolName: string;
  requestedTargetResource: string;
  requestedTtlMinutes?: number;
  nowMs?: number;
}):
  | {
      ok: true;
      delegatorAgent: AgentRecord;
      effectiveTtlMinutes?: number;
      normalizedScope: DelegationScopeSpec;
    }
  | {
      ok: false;
      status: 401 | 403 | 404;
      code: string;
      error: string;
    } {
  const nowMs = params.nowMs ?? Date.now();
  const delegatorId = params.delegation.delegatedByAgentId.trim();
  const delegator = params.orgAgents.find((a) => a.id === delegatorId);
  if (!delegator) {
    return {
      ok: false,
      status: 404,
      code: 'DELEGATOR_NOT_FOUND',
      error: `Delegating agent "${delegatorId}" was not found in tenant.`,
    };
  }
  if (delegator.orgId !== params.actingAgent.orgId) {
    return {
      ok: false,
      status: 403,
      code: 'TENANT_MISMATCH',
      error: 'Cross-organization delegation is strictly forbidden.',
    };
  }
  if (delegator.keyRevoked || delegator.status !== 'ACTIVE') {
    return {
      ok: false,
      status: 403,
      code: 'DELEGATOR_NOT_ACTIVE',
      error: `Delegating agent "${delegator.name}" is ${delegator.keyRevoked ? 'REVOKED' : delegator.status}.`,
    };
  }
  if (delegator.credentialExpiresAtMs && delegator.credentialExpiresAtMs > 0 && nowMs > delegator.credentialExpiresAtMs) {
    return {
      ok: false,
      status: 401,
      code: 'DELEGATOR_CREDENTIAL_EXPIRED',
      error: `Delegating agent "${delegator.name}" credential has expired.`,
    };
  }

  // 1. Requested action must fit inside the delegating parent agent's capability profile
  const parentCheck = checkAgentCapabilityScope(delegator, {
    actionCategory: params.requestedActionCategory,
    toolName: params.requestedToolName,
    targetResource: params.requestedTargetResource,
    nowMs,
  });
  if (!parentCheck.ok) {
    return {
      ok: false,
      status: 403,
      code: 'DELEGATION_SCOPE_EXCEEDED',
      error: `Delegation escalation rejected: delegator "${delegator.name}" lacks privilege (${parentCheck.reason}).`,
    };
  }

  // 2. Requested action must also fit inside the explicit narrowed delegation scope
  const scope = params.delegation.scope ?? {};
  if (Array.isArray(scope.allowedCategories) && scope.allowedCategories.length > 0) {
    if (!scope.allowedCategories.includes(params.requestedActionCategory)) {
      return {
        ok: false,
        status: 403,
        code: 'DELEGATION_SCOPE_EXCEEDED',
        error: `Action category "${params.requestedActionCategory}" is outside delegated scope [${scope.allowedCategories.join(', ')}].`,
      };
    }
    if (
      Array.isArray(delegator.allowedCategories) &&
      scope.allowedCategories.some((c) => !delegator.allowedCategories!.includes(c))
    ) {
      return {
        ok: false,
        status: 403,
        code: 'DELEGATION_SCOPE_EXCEEDED',
        error: 'Delegation scope attempted to grant categories wider than delegating agent permissions.',
      };
    }
  }

  if (Array.isArray(scope.allowedToolPatterns) && scope.allowedToolPatterns.length > 0) {
    if (!scope.allowedToolPatterns.some((p) => matchGlobPattern(p, params.requestedToolName))) {
      return {
        ok: false,
        status: 403,
        code: 'DELEGATION_SCOPE_EXCEEDED',
        error: `Tool "${params.requestedToolName}" is outside delegated tool scope.`,
      };
    }
  }

  if (Array.isArray(scope.allowedResourcePatterns) && scope.allowedResourcePatterns.length > 0) {
    if (!scope.allowedResourcePatterns.some((p) => matchGlobPattern(p, params.requestedTargetResource))) {
      return {
        ok: false,
        status: 403,
        code: 'DELEGATION_SCOPE_EXCEEDED',
        error: `Target resource "${params.requestedTargetResource}" is outside delegated resource scope.`,
      };
    }
  }

  let effectiveTtl = params.requestedTtlMinutes;
  if (typeof scope.maxTtlMinutes === 'number' && Number.isFinite(scope.maxTtlMinutes) && scope.maxTtlMinutes > 0) {
    if (effectiveTtl !== undefined && effectiveTtl > scope.maxTtlMinutes) {
      return {
        ok: false,
        status: 403,
        code: 'DELEGATION_SCOPE_EXCEEDED',
        error: `Requested delegation TTL (${effectiveTtl}m) exceeds narrowed delegation ceiling (${scope.maxTtlMinutes}m).`,
      };
    }
    effectiveTtl = scope.maxTtlMinutes;
  }

  return {
    ok: true,
    delegatorAgent: delegator,
    effectiveTtlMinutes: effectiveTtl,
    normalizedScope: {
      allowedCategories: scope.allowedCategories ?? [params.requestedActionCategory],
      allowedToolPatterns: scope.allowedToolPatterns ?? [params.requestedToolName],
      allowedResourcePatterns: scope.allowedResourcePatterns ?? [params.requestedTargetResource],
      maxTtlMinutes: scope.maxTtlMinutes,
    },
  };
}
