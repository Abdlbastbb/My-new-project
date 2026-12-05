import {
  computeOperationParamsDigest,
  type ActionCategory,
  type ActivityEventRecord,
  type ApprovalRequestRecord,
  type ApprovalStatus,
  type AuditLogRecord,
  type AuthoritativeAuthDecision,
  type CapabilityTokenLifecycleState,
  type ChainVerificationResult,
  type DecisionExplanation,
  type EventType,
  type ExecutionLifecycleState,
  type ExecutionPipelineStageEntry,
  type ExecutionSummaryCounts,
  type RiskLevel,
  type SanitizedProtectedExecutionRecord,
} from '../lib/sentinelEngine';
import type {
  AgentBehaviorAssessment,
  DynamicRiskAssessment,
  IncidentStatus,
  OrgResponsePolicy,
  ResponseActionType,
  ResponseMode,
  SecurityAuthFailureRecord,
  SecurityIncidentRecord,
  SecurityIntelligenceOverview,
  SecurityRecommendation,
  SecurityResponseRecord,
} from '../lib/securityIntelligence';

const VALID_ACTION_CATEGORIES = new Set<ActionCategory>([
  'data_read',
  'data_export',
  'financial_tx',
  'credential_access',
  'code_exec',
  'external_api',
  'system_config',
]);

export interface SentinelClientConfig {
  baseUrl: string;
  apiKey?: string;
  serviceKey?: string;
  agentId?: string;
  organizationId?: string;
  signingSecret?: string;
  bearerToken?: string;
  demoOrgId?: string;
  demoActorUid?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface SentinelControlPlaneConfig {
  baseUrl: string;
  organizationId?: string;
  bearerToken?: string;
  demoOrgId?: string;
  demoActorUid?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface SanitizedServiceIdentity {
  id: string;
  orgId: string;
  name: string;
  description: string;
  allowedAudiences: string[];
  status: 'ACTIVE' | 'PAUSED' | 'REVOKED';
  keyPrefix: string;
  keyRevoked: boolean;
  createdAtMs: number;
  updatedAtMs: number;
  lastUsedAtMs?: number;
}

export interface DelegationScopeInput {
  allowedCategories?: ActionCategory[];
  allowedToolPatterns?: string[];
  allowedResourcePatterns?: string[];
  maxTtlMinutes?: number;
}

export interface ProtectedActionInput {
  idempotencyKey?: string;
  correlationId?: string;
  audience?: string;
  actionCategory: ActionCategory;
  toolName: string;
  targetResource: string;
  resourceOwnerOrgId?: string;
  requestedPermissions?: string[];
  operationParams?: Record<string, unknown>;
  payloadSummary?: string;
  model?: string;
  tokensInput?: number;
  tokensOutput?: number;
  ttlMinutes?: number;
  delegation?: {
    delegatedByAgentId: string;
    scope?: DelegationScopeInput;
  };
}

export interface AuthorizeActionResponse {
  authorized: boolean;
  decision: 'allowed' | 'blocked' | 'pending_approval';
  authoritativeDecision?: AuthoritativeAuthDecision;
  reason: string;
  explanation?: DecisionExplanation;
  matchedPolicy: string | null;
  correlationId: string;
  risk: {
    riskScore: number;
    riskLevel: RiskLevel;
    reasons: string[];
  };
}

export interface ExecutionGatewayRecord {
  id: string;
  orgId: string;
  agentId: string;
  agentName: string;
  correlationId: string;
  idempotencyKey: string;
  audience?: string;
  actionCategory: ActionCategory;
  toolName: string;
  targetResource: string;
  resourceOwnerOrgId?: string;
  requestedPermissions?: string[];
  authoritativeDecision?: AuthoritativeAuthDecision;
  decisionExplanation?: DecisionExplanation;
  operationParamsDigest?: string;
  state: ExecutionLifecycleState;
  requestDigest?: string;
  resultDigest?: string;
  policyVersion?: number;
  delegatedBy?: string;
  delegationScope?: DelegationScopeInput;
  approvalId?: string;
  executionReceipt?: string;
  capabilityToken?: string;
  capabilityJti?: string;
  capabilityKeyId?: string;
  capabilityVerifiedAtMs?: number;
  capabilityVerificationResult?: 'verified' | 'rejected';
  capabilityConsumedAtMs?: number;
  capabilityRevokedAtMs?: number;
  capabilityRevokedReason?: string;
  capabilityConsumptionResult?: 'unconsumed' | 'consumed' | 'replayed' | 'revoked' | 'storage_error';
  resourceExecutionOutcome?: 'not_executed' | 'completed' | 'failed';
  capabilityState?: CapabilityTokenLifecycleState;
  capabilityIssued?: boolean;
  reason: string;
  riskScore: number;
  riskLevel: RiskLevel;
  expiresAtMs: number;
  createdAtMs: number;
  updatedAtMs: number;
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

export interface CapabilityJwksResponse {
  issuer: string;
  activeKid: string;
  keys: PublicCapabilityJwk[];
  consumptionStore?: {
    backend: string;
    distributedSafeAcrossNodes: boolean;
    claimDirectory?: string;
    limitationNote: string;
  };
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
  policyContext: {
    matchedPolicyId: string | null;
    policyVersion: number;
    decision: 'allowed';
    riskLevel: RiskLevel;
    approvalId?: string;
    approvalStatus?: ApprovalStatus;
  };
  approvalId?: string;
  policyVersion: number;
  delegatedBy?: string;
  delegationScope?: DelegationScopeInput;
  receipt: string;
  iat: number;
  nbf: number;
  exp: number;
  issuedAtMs: number;
  expiresAtMs: number;
}

export interface VerifyCapabilityResponse {
  valid: boolean;
  consumed?: boolean;
  keyId?: string;
  audience?: string;
  operationParamsDigest?: string;
  serviceIdentityId?: string;
  executionId: string;
  policyVersion: number;
  requestDigest: string;
  claims: CapabilityTokenClaims | Record<string, unknown>;
}

export interface ExecutionEvidenceBundle {
  executionId: string;
  orgId: string;
  agentId: string;
  audience?: string;
  toolName: string;
  targetResource: string;
  operationParamsDigest?: string | null;
  delegatedBy?: string | null;
  delegationScope?: DelegationScopeInput | null;
  requestDigest: string | null;
  resultDigest: string | null;
  policyVersion: number;
  matchedPolicyId: string | null;
  approvalReference: string | null;
  executionReceipt: string | null;
  capabilityJti?: string | null;
  capabilityKeyId?: string | null;
  capabilityVerificationResult?: string | null;
  capabilityVerifiedAtMs?: number | null;
  capabilityConsumptionResult?: string | null;
  capabilityConsumedAtMs?: number | null;
  capabilityRevoked?: boolean;
  capabilityRevokedAtMs?: number | null;
  capabilityRevokedReason?: string | null;
  resourceExecutionOutcome?: string | null;
  replayProtectionStore?: {
    backend: string;
    distributedSafeAcrossNodes: boolean;
    limitationNote: string;
  };
  keyProviderStatus?: Record<string, unknown>;
  auditAnchorStatus?: Record<string, unknown>;
  anchorReceipt?: Record<string, unknown> | null;
  state: ExecutionLifecycleState;
  pipelineTrace: ExecutionPipelineStageEntry[];
  auditTrail?: AuditLogRecord[];
  auditEntryHash: string | null;
  auditEntryMac: string | null;
  canonicalVersion: number;
  chainVerification: ChainVerificationResult;
}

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

export interface EvidenceVerificationResponse {
  valid: boolean;
  executionId: string;
  orgId: string;
  verifiedAtMs: number;
  checks: {
    requestDigestValid: boolean;
    operationParamsDigestValid: boolean;
    resultDigestValid: boolean;
    digestsMatchLive: boolean;
    signingKeyRecognized: boolean;
    signingKeyNotRevoked: boolean;
    auditChainValid: boolean;
    anchorReceiptValid: boolean;
  };
  chainVerification: ChainVerificationResult;
  anchorVerification: {
    valid: boolean;
    anchorType: string;
    immutableWormBacked: boolean;
    digestValid: boolean;
    macValid: boolean;
    headHashMatches: boolean;
    reason?: string;
  };
  trustBoundaries: string[];
}

export class SentinelClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly correlationId?: string;
  readonly retryAfterSec?: number;
  readonly details?: unknown;

  constructor(
    message: string,
    opts: {
      status: number;
      code: string;
      correlationId?: string;
      retryAfterSec?: number;
      details?: unknown;
    }
  ) {
    super(message);
    this.name = 'SentinelClientError';
    this.status = opts.status;
    this.code = opts.code;
    this.correlationId = opts.correlationId;
    this.retryAfterSec = opts.retryAfterSec;
    this.details = opts.details;
  }

  isRetryable(): boolean {
    return this.status === 429 || this.status === 503 || this.code === 'REQUEST_TIMEOUT';
  }

  isApprovalRequired(): boolean {
    return this.code === 'APPROVAL_REQUIRED';
  }

  isPolicyDenied(): boolean {
    return this.status === 403;
  }
}

async function computeHmacSha256Hex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await globalThis.crypto.subtle.sign('HMAC', key, enc.encode(message));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('');
}

function randomToken(prefix: string): string {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  return `${prefix}_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

function assertNonEmptyString(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new SentinelClientError(`${fieldName} must be a non-empty string.`, {
      status: 400,
      code: 'CLIENT_VALIDATION_ERROR',
    });
  }
  return value.trim();
}

function assertActionInput(input: ProtectedActionInput): void {
  if (!input || typeof input !== 'object') {
    throw new SentinelClientError('Action input payload is required.', {
      status: 400,
      code: 'CLIENT_VALIDATION_ERROR',
    });
  }
  if (!VALID_ACTION_CATEGORIES.has(input.actionCategory)) {
    throw new SentinelClientError(
      `Invalid actionCategory "${String(input.actionCategory)}".`,
      {
        status: 400,
        code: 'CLIENT_VALIDATION_ERROR',
        correlationId: input.correlationId,
      }
    );
  }
  assertNonEmptyString(input.toolName, 'toolName');
  assertNonEmptyString(input.targetResource, 'targetResource');

  if (
    input.tokensInput !== undefined &&
    (!Number.isFinite(input.tokensInput) || input.tokensInput < 0)
  ) {
    throw new SentinelClientError('tokensInput must be a finite non-negative number.', {
      status: 400,
      code: 'CLIENT_VALIDATION_ERROR',
      correlationId: input.correlationId,
    });
  }
  if (
    input.tokensOutput !== undefined &&
    (!Number.isFinite(input.tokensOutput) || input.tokensOutput < 0)
  ) {
    throw new SentinelClientError('tokensOutput must be a finite non-negative number.', {
      status: 400,
      code: 'CLIENT_VALIDATION_ERROR',
      correlationId: input.correlationId,
    });
  }
  if (
    input.ttlMinutes !== undefined &&
    (!Number.isFinite(input.ttlMinutes) || input.ttlMinutes <= 0)
  ) {
    throw new SentinelClientError('ttlMinutes must be a positive finite number.', {
      status: 400,
      code: 'CLIENT_VALIDATION_ERROR',
      correlationId: input.correlationId,
    });
  }
}

export class SentinelAgentClient {
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly serviceKey?: string;
  private readonly agentId?: string;
  private readonly organizationId?: string;
  private readonly signingSecret?: string;
  private readonly bearerToken?: string;
  private readonly demoOrgId?: string;
  private readonly demoActorUid?: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private controlPlane?: SentinelControlPlaneClient;

  constructor(config: SentinelClientConfig) {
    if (!config || typeof config !== 'object') {
      throw new SentinelClientError('SentinelClientConfig is required.', {
        status: 400,
        code: 'CLIENT_VALIDATION_ERROR',
      });
    }
    const cleanUrl = assertNonEmptyString(config.baseUrl, 'baseUrl').replace(/\/+$/, '');
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(cleanUrl);
    } catch {
      throw new SentinelClientError(`Invalid SENTINEL baseUrl: "${cleanUrl}"`, {
        status: 400,
        code: 'CLIENT_VALIDATION_ERROR',
      });
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new SentinelClientError('baseUrl must use http: or https: protocol.', {
        status: 400,
        code: 'CLIENT_VALIDATION_ERROR',
      });
    }

    const cleanKey = config.apiKey?.trim() || undefined;
    const cleanServiceKey = config.serviceKey?.trim() || undefined;
    if (!cleanKey && !cleanServiceKey) {
      throw new SentinelClientError('Either apiKey or serviceKey must be provided.', {
        status: 400,
        code: 'CLIENT_VALIDATION_ERROR',
      });
    }
    const timeoutMs = config.timeoutMs ?? 15_000;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new SentinelClientError('timeoutMs must be a positive finite number.', {
        status: 400,
        code: 'CLIENT_VALIDATION_ERROR',
      });
    }

    this.baseUrl = cleanUrl;
    this.apiKey = cleanKey;
    this.serviceKey = cleanServiceKey;
    this.agentId = config.agentId?.trim() || undefined;
    this.organizationId = config.organizationId?.trim() || undefined;
    this.signingSecret = config.signingSecret?.trim() || undefined;
    this.bearerToken = config.bearerToken?.trim() || undefined;
    this.demoOrgId = config.demoOrgId?.trim() || undefined;
    this.demoActorUid = config.demoActorUid?.trim() || undefined;
    this.timeoutMs = timeoutMs;
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  asControlPlane(): SentinelControlPlaneClient {
    if (!this.controlPlane) {
      this.controlPlane = new SentinelControlPlaneClient({
        baseUrl: this.baseUrl,
        organizationId: this.organizationId,
        bearerToken: this.bearerToken,
        demoOrgId: this.demoOrgId,
        demoActorUid: this.demoActorUid,
        timeoutMs: this.timeoutMs,
        fetchImpl: this.fetchImpl,
      });
    }
    return this.controlPlane;
  }

  private async buildHeaders(method: string, path: string, bodyJson: string): Promise<Record<string, string>> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.apiKey) {
      headers['x-sentinel-api-key'] = this.apiKey;
    }
    if (this.serviceKey) {
      headers['x-sentinel-service-key'] = this.serviceKey;
    }

    if (this.signingSecret) {
      const timestamp = String(Date.now());
      const nonce = randomToken('nc');
      const canonical = `${method.toUpperCase()}|${path}|${timestamp}|${nonce}|${bodyJson}`;
      const signature = await computeHmacSha256Hex(this.signingSecret, canonical);
      headers['x-sentinel-timestamp'] = timestamp;
      headers['x-sentinel-nonce'] = nonce;
      headers['x-sentinel-signature'] = signature;
    }

    return headers;
  }

  private async fetchWithTimeout(
    path: string,
    init: RequestInit,
    correlationId?: string,
    overrideTimeoutMs?: number
  ): Promise<Response> {
    const controller = new AbortController();
    const limitMs = overrideTimeoutMs ?? this.timeoutMs;
    const timer = setTimeout(() => controller.abort(), limitMs);
    try {
      return await this.fetchImpl(`${this.baseUrl}${path}`, {
        ...init,
        signal: controller.signal,
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new SentinelClientError(
          `Request to SENTINEL gateway (${path}) timed out after ${limitMs}ms.`,
          {
            status: 408,
            code: 'REQUEST_TIMEOUT',
            correlationId,
          }
        );
      }
      throw new SentinelClientError(
        err instanceof Error ? err.message : 'Network error calling SENTINEL gateway.',
        {
          status: 503,
          code: 'NETWORK_ERROR',
          correlationId,
        }
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private async requestJson<T>(
    method: string,
    path: string,
    payload?: Record<string, unknown>,
    correlationId?: string
  ): Promise<T> {
    const bodyJson = payload ? JSON.stringify(payload) : '';
    const headers = await this.buildHeaders(method, path, bodyJson);
    const res = await this.fetchWithTimeout(
      path,
      {
        method,
        headers,
        body: payload ? bodyJson : undefined,
      },
      correlationId
    );

    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      parsed = { error: text };
    }

    if (!res.ok) {
      const retryHeader = res.headers.get('retry-after');
      throw new SentinelClientError(
        String(parsed.error || parsed.reason || `SENTINEL gateway error (${res.status})`),
        {
          status: res.status,
          code: String(parsed.code || `HTTP_${res.status}`),
          correlationId: typeof parsed.correlationId === 'string' ? parsed.correlationId : correlationId,
          retryAfterSec: retryHeader ? Number(retryHeader) : undefined,
          details: parsed,
        }
      );
    }

    return parsed as unknown as T;
  }

  async authorizeAction(input: ProtectedActionInput): Promise<AuthorizeActionResponse> {
    assertActionInput(input);
    const correlationId = input.correlationId ?? randomToken('cor');
    return this.requestJson<AuthorizeActionResponse>(
      'POST',
      '/api/v1/gateway/authorize',
      {
        agent_id: this.agentId,
        organization_id: this.organizationId,
        correlationId,
        actionCategory: input.actionCategory,
        toolName: input.toolName.trim(),
        targetResource: input.targetResource.trim(),
        ...(input.resourceOwnerOrgId ? { resourceOwnerOrgId: input.resourceOwnerOrgId.trim() } : {}),
        ...(input.requestedPermissions ? { requestedPermissions: input.requestedPermissions } : {}),
        payloadSummary: input.payloadSummary ?? `${input.toolName} on ${input.targetResource}`,
        model: input.model,
        tokensInput: input.tokensInput ?? 0,
        tokensOutput: input.tokensOutput ?? 0,
      },
      correlationId
    );
  }

  async requestExecution(
    input: ProtectedActionInput
  ): Promise<{ httpStatus: number; execution: ExecutionGatewayRecord }> {
    assertActionInput(input);
    const idempotencyKey = input.idempotencyKey ?? randomToken('idem');
    const correlationId = input.correlationId ?? randomToken('cor');
    const path = '/api/v1/gateway/executions';
    const body = {
      agent_id: this.agentId,
      organization_id: this.organizationId,
      idempotencyKey,
      correlationId,
      ...(input.audience ? { audience: input.audience.trim() } : {}),
      actionCategory: input.actionCategory,
      toolName: input.toolName.trim(),
      targetResource: input.targetResource.trim(),
      ...(input.resourceOwnerOrgId ? { resourceOwnerOrgId: input.resourceOwnerOrgId.trim() } : {}),
      ...(input.requestedPermissions ? { requestedPermissions: input.requestedPermissions } : {}),
      ...(input.operationParams ? { operationParams: input.operationParams } : {}),
      ...(input.delegation ? { delegation: input.delegation } : {}),
      payloadSummary: input.payloadSummary ?? `${input.toolName} on ${input.targetResource}`,
      model: input.model,
      tokensInput: input.tokensInput ?? 0,
      tokensOutput: input.tokensOutput ?? 0,
      ttlMinutes: input.ttlMinutes,
    };
    const bodyJson = JSON.stringify(body);
    const headers = await this.buildHeaders('POST', path, bodyJson);
    const res = await this.fetchWithTimeout(
      path,
      {
        method: 'POST',
        headers,
        body: bodyJson,
      },
      correlationId
    );
    const parsed = (await res.json()) as {
      execution?: ExecutionGatewayRecord;
      error?: string;
      code?: string;
    };
    if (!parsed.execution && !res.ok) {
      const retryHeader = res.headers.get('retry-after');
      throw new SentinelClientError(parsed.error || `Gateway rejected request (${res.status})`, {
        status: res.status,
        code: parsed.code || `HTTP_${res.status}`,
        correlationId,
        retryAfterSec: retryHeader ? Number(retryHeader) : undefined,
        details: parsed,
      });
    }
    return { httpStatus: res.status, execution: parsed.execution! };
  }

  async listExecutions(filter?: {
    state?: ExecutionLifecycleState;
    capabilityState?: CapabilityTokenLifecycleState;
    limit?: number;
  }): Promise<{
    orgId: string;
    executions: SanitizedProtectedExecutionRecord[];
    summary: ExecutionSummaryCounts;
  }> {
    const params = new URLSearchParams();
    if (filter?.state) params.set('state', filter.state);
    if (filter?.capabilityState) params.set('capabilityState', filter.capabilityState);
    if (filter?.limit !== undefined) {
      if (!Number.isFinite(filter.limit) || filter.limit <= 0) {
        throw new SentinelClientError('limit must be a positive finite number.', {
          status: 400,
          code: 'CLIENT_VALIDATION_ERROR',
        });
      }
      params.set('limit', String(Math.floor(filter.limit)));
    }
    const qs = params.toString();
    const path = qs ? `/api/v1/gateway/executions?${qs}` : '/api/v1/gateway/executions';
    return this.requestJson('GET', path);
  }

  async getExecutionStatus(executionId: string): Promise<ExecutionGatewayRecord> {
    const cleanId = assertNonEmptyString(executionId, 'executionId');
    const data = await this.requestJson<{ execution: ExecutionGatewayRecord }>(
      'GET',
      `/api/v1/gateway/executions/${encodeURIComponent(cleanId)}`
    );
    return data.execution;
  }

  async getExecutionEvidence(executionId: string): Promise<ExecutionEvidenceBundle> {
    const cleanId = assertNonEmptyString(executionId, 'executionId');
    const data = await this.requestJson<{ evidence: ExecutionEvidenceBundle }>(
      'GET',
      `/api/v1/audit/evidence/${encodeURIComponent(cleanId)}`
    );
    return data.evidence;
  }

  async getJwks(): Promise<CapabilityJwksResponse> {
    const res = await this.fetchWithTimeout('/api/v1/gateway/jwks', {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      parsed = { error: text };
    }
    if (!res.ok) {
      throw new SentinelClientError(
        String(parsed.error || `Failed to fetch SENTINEL public JWKS (${res.status})`),
        {
          status: res.status,
          code: String(parsed.code || `HTTP_${res.status}`),
          details: parsed,
        }
      );
    }
    return parsed as unknown as CapabilityJwksResponse;
  }

  async startExecution(
    executionId: string,
    binding?: {
      requestDigest?: string;
      audience?: string;
      operationParamsDigest?: string;
      operationParams?: Record<string, unknown>;
      actionCategory?: ActionCategory;
      toolName?: string;
      targetResource?: string;
    }
  ): Promise<{
    execution: ExecutionGatewayRecord;
    executionReceipt: string;
    capabilityToken?: string;
    keyId?: string;
    audience?: string;
    operationParamsDigest?: string;
    expiresAtMs?: number;
  }> {
    const cleanId = assertNonEmptyString(executionId, 'executionId');
    return this.requestJson(
      'POST',
      `/api/v1/gateway/executions/${encodeURIComponent(cleanId)}/start`,
      binding ?? {}
    );
  }

  async verifyCapability(
    capabilityToken: string,
    expected?: {
      expectedIssuer?: string;
      expectedAudience?: string;
      expectedOrgId?: string;
      expectedActionCategory?: ActionCategory;
      expectedToolName?: string;
      expectedTargetResource?: string;
      expectedRequestDigest?: string;
      expectedOperationParamsDigest?: string;
      expectedOperationParams?: Record<string, unknown>;
      expectedAgentId?: string;
      consume?: boolean;
    }
  ): Promise<VerifyCapabilityResponse> {
    const cleanToken = assertNonEmptyString(capabilityToken, 'capabilityToken');
    return this.requestJson(
      'POST',
      '/api/v1/gateway/verify-capability',
      {
        capabilityToken: cleanToken,
        ...(expected ?? {}),
      }
    );
  }

  async cancelExecution(
    executionId: string,
    reason?: string
  ): Promise<{ cancelled: boolean; capabilityRevoked?: boolean; execution: ExecutionGatewayRecord }> {
    const cleanId = assertNonEmptyString(executionId, 'executionId');
    return this.requestJson(
      'POST',
      `/api/v1/gateway/executions/${encodeURIComponent(cleanId)}/cancel`,
      { reason }
    );
  }

  async revokeCapability(
    jti: string,
    reason = 'agent_or_operator_revoked'
  ): Promise<{
    revoked: boolean;
    alreadyRevoked: boolean;
    revocation: RevokedCapabilityRecord;
    execution: ExecutionGatewayRecord | null;
  }> {
    const cleanJti = assertNonEmptyString(jti, 'jti');
    return this.requestJson(
      'POST',
      `/api/v1/gateway/capabilities/${encodeURIComponent(cleanJti)}/revoke`,
      { reason }
    );
  }

  async listRevocations(orgId?: string): Promise<{
    orgId: string;
    total: number;
    revocations: RevokedCapabilityRecord[];
  }> {
    const qs = orgId?.trim() ? `?orgId=${encodeURIComponent(orgId.trim())}` : '';
    return this.requestJson('GET', `/api/v1/gateway/revocations${qs}`);
  }

  async completeExecution(
    executionId: string,
    outcome: { status: 'COMPLETED' | 'FAILED'; resultSummary?: string; errorMessage?: string }
  ): Promise<{ execution: ExecutionGatewayRecord; auditEntryHash?: string; resultDigest?: string }> {
    const cleanId = assertNonEmptyString(executionId, 'executionId');
    if (outcome.status !== 'COMPLETED' && outcome.status !== 'FAILED') {
      throw new SentinelClientError('outcome.status must be "COMPLETED" or "FAILED".', {
        status: 400,
        code: 'CLIENT_VALIDATION_ERROR',
      });
    }
    return this.requestJson<{ execution: ExecutionGatewayRecord; auditEntryHash?: string; resultDigest?: string }>(
      'POST',
      `/api/v1/gateway/executions/${encodeURIComponent(cleanId)}/complete`,
      outcome
    );
  }

  async executeProtectedAction<TResult>(
    input: ProtectedActionInput,
    executor: (ctx: {
      executionId: string;
      executionReceipt: string;
      capabilityToken?: string;
      keyId?: string;
      audience?: string;
      operationParamsDigest?: string;
      correlationId: string;
    }) => Promise<TResult>,
    options?: { waitForApproval?: boolean; pollIntervalMs?: number; timeoutMs?: number }
  ): Promise<{
    execution: ExecutionGatewayRecord;
    executionReceipt: string;
    capabilityToken?: string;
    keyId?: string;
    audience?: string;
    operationParamsDigest?: string;
    result: TResult;
  }> {
    assertActionInput(input);
    const { execution: initial } = await this.requestExecution(input);
    let current = initial;

    if (
      current.state === 'REJECTED' ||
      current.state === 'DENIED' ||
      current.state === 'CANCELLED' ||
      current.state === 'REVOKED' ||
      current.state === 'EXPIRED'
    ) {
      throw new SentinelClientError(current.reason, {
        status: 403,
        code: `EXECUTION_${current.state}`,
        correlationId: current.correlationId,
        details: current,
      });
    }

    if (current.state === 'APPROVAL_REQUIRED') {
      if (!options?.waitForApproval) {
        throw new SentinelClientError(
          `Action "${input.toolName}" requires human approval (execution ${current.id}).`,
          {
            status: 202,
            code: 'APPROVAL_REQUIRED',
            correlationId: current.correlationId,
            details: current,
          }
        );
      }

      const pollMs = Math.max(250, options.pollIntervalMs ?? 1500);
      const deadline = Date.now() + (options.timeoutMs ?? 120_000);
      while (current.state === 'APPROVAL_REQUIRED') {
        if (Date.now() > deadline) {
          throw new SentinelClientError('Timed out waiting for administrator approval.', {
            status: 408,
            code: 'APPROVAL_WAIT_TIMEOUT',
            correlationId: current.correlationId,
          });
        }
        await new Promise((r) => setTimeout(r, pollMs));
        current = await this.getExecutionStatus(current.id);
      }

      if (current.state !== 'APPROVED') {
        throw new SentinelClientError(current.reason || `Execution ended in state ${current.state}`, {
          status: 403,
          code: `EXECUTION_${current.state}`,
          correlationId: current.correlationId,
          details: current,
        });
      }
    }

    const started = await this.startExecution(current.id, {
      requestDigest: current.requestDigest,
      audience: input.audience ?? current.audience,
      operationParamsDigest: current.operationParamsDigest,
      operationParams: input.operationParams,
      actionCategory: current.actionCategory,
      toolName: current.toolName,
      targetResource: current.targetResource,
    });
    try {
      const result = await executor({
        executionId: started.execution.id,
        executionReceipt: started.executionReceipt,
        capabilityToken: started.capabilityToken,
        keyId: started.keyId ?? started.execution.capabilityKeyId,
        audience: started.audience ?? started.execution.audience,
        operationParamsDigest: started.operationParamsDigest ?? started.execution.operationParamsDigest,
        correlationId: started.execution.correlationId,
      });
      const completed = await this.completeExecution(started.execution.id, {
        status: 'COMPLETED',
        resultSummary: `Tool "${input.toolName}" finished cleanly.`,
      });
      return {
        execution: completed.execution,
        executionReceipt: started.executionReceipt,
        capabilityToken: started.capabilityToken,
        keyId: started.keyId,
        audience: started.audience,
        operationParamsDigest: started.operationParamsDigest,
        result,
      };
    } catch (err) {
      await this.completeExecution(started.execution.id, {
        status: 'FAILED',
        errorMessage: err instanceof Error ? err.message : 'Tool execution threw an error.',
      }).catch(() => {});
      throw err;
    }
  }

  async reportEvent(input: {
    eventId?: string;
    eventType: EventType;
    actionCategory: ActionCategory;
    toolName: string;
    targetResource: string;
    payloadSummary: string;
    model?: string;
    tokensInput?: number;
    tokensOutput?: number;
    latencyMs?: number;
    correlationId?: string;
  }) {
    if (!VALID_ACTION_CATEGORIES.has(input.actionCategory)) {
      throw new SentinelClientError(`Invalid actionCategory "${String(input.actionCategory)}".`, {
        status: 400,
        code: 'CLIENT_VALIDATION_ERROR',
      });
    }
    assertNonEmptyString(input.toolName, 'toolName');
    assertNonEmptyString(input.targetResource, 'targetResource');
    assertNonEmptyString(input.payloadSummary, 'payloadSummary');

    const correlationId = input.correlationId ?? randomToken('cor');
    return this.requestJson<Record<string, unknown>>(
      'POST',
      '/api/v1/events/ingest',
      {
        event_id: input.eventId ?? randomToken('evt'),
        agent_id: this.agentId,
        organization_id: this.organizationId,
        correlationId,
        event_type: input.eventType,
        action: input.toolName.trim(),
        resource: input.targetResource.trim(),
        timestamp: new Date().toISOString(),
        actionCategory: input.actionCategory,
        toolName: input.toolName.trim(),
        targetResource: input.targetResource.trim(),
        payloadSummary: input.payloadSummary,
        model: input.model,
        tokensInput: input.tokensInput ?? 0,
        tokensOutput: input.tokensOutput ?? 0,
        latencyMs: input.latencyMs ?? 120,
      },
      correlationId
    );
  }

  getIntelligenceOverview(orgId?: string) {
    return this.asControlPlane().getIntelligenceOverview(orgId);
  }

  getAgentBehaviorAssessments(filter?: { orgId?: string; agentId?: string; limit?: number }) {
    return this.asControlPlane().getAgentBehaviorAssessments(filter);
  }

  listIncidents(filter?: {
    orgId?: string;
    status?: IncidentStatus | 'active' | 'all';
    severity?: RiskLevel | 'ALL';
    limit?: number;
    offset?: number;
  }) {
    return this.asControlPlane().listIncidents(filter);
  }

  getIncidentDetail(incidentId: string, orgId?: string) {
    return this.asControlPlane().getIncidentDetail(incidentId, orgId);
  }

  correlateIncidents(input?: { orgId?: string; allowAutoResponse?: boolean }) {
    return this.asControlPlane().correlateIncidents(input);
  }

  updateIncident(
    incidentId: string,
    patch: {
      orgId?: string;
      status?: IncidentStatus;
      assigneeUid?: string | null;
      assigneeEmail?: string | null;
      note?: string;
    }
  ) {
    return this.asControlPlane().updateIncident(incidentId, patch);
  }

  getDynamicRisk(filter?: { orgId?: string; agentId?: string }) {
    return this.asControlPlane().getDynamicRisk(filter);
  }

  getRecommendations(orgId?: string) {
    return this.asControlPlane().getRecommendations(orgId);
  }

  getResponsePolicy(orgId?: string) {
    return this.asControlPlane().getResponsePolicy(orgId);
  }

  updateResponsePolicy(patch: {
    orgId?: string;
    mode?: ResponseMode;
    enabledActions?: ResponseActionType[];
    autoContainSeverity?: 'HIGH' | 'CRITICAL';
    maxAutoActionsPerHour?: number;
    requireApprovalForCriticalKeys?: boolean;
  }) {
    return this.asControlPlane().updateResponsePolicy(patch);
  }

  listSecurityResponses(filter?: {
    orgId?: string;
    status?: SecurityResponseRecord['status'] | 'all';
    limit?: number;
    offset?: number;
  }) {
    return this.asControlPlane().listSecurityResponses(filter);
  }

  executeSecurityResponse(input: {
    orgId?: string;
    actionType: ResponseActionType;
    targetType?: 'agent' | 'policy' | 'incident' | 'organization';
    targetId: string;
    incidentId?: string;
    recommendationId?: string;
    reason?: string;
    actionPayload?: Record<string, unknown>;
    triggerSource?: 'manual' | 'automated';
  }) {
    return this.asControlPlane().executeSecurityResponse(input);
  }

  approveSecurityResponse(
    responseId: string,
    input: { orgId?: string; decision: 'approved' | 'rejected'; note?: string }
  ) {
    return this.asControlPlane().approveSecurityResponse(responseId, input);
  }

  rollbackSecurityResponse(responseId: string, input?: { orgId?: string; reason?: string }) {
    return this.asControlPlane().rollbackSecurityResponse(responseId, input);
  }
}

export interface IncidentDetailResponse {
  incident: SecurityIncidentRecord;
  relatedEvents: ActivityEventRecord[];
  relatedExecutions: SanitizedProtectedExecutionRecord[];
  relatedApprovals: ApprovalRequestRecord[];
  relatedAuthFailures: SecurityAuthFailureRecord[];
  responses: SecurityResponseRecord[];
}

export class SentinelControlPlaneClient {
  private readonly baseUrl: string;
  private readonly organizationId?: string;
  private readonly bearerToken?: string;
  private readonly demoOrgId?: string;
  private readonly demoActorUid?: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(config: SentinelControlPlaneConfig) {
    if (!config || typeof config !== 'object') {
      throw new SentinelClientError('SentinelControlPlaneConfig is required.', {
        status: 400,
        code: 'CLIENT_VALIDATION_ERROR',
      });
    }
    const cleanUrl = assertNonEmptyString(config.baseUrl, 'baseUrl').replace(/\/+$/, '');
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(cleanUrl);
    } catch {
      throw new SentinelClientError(`Invalid SENTINEL baseUrl: "${cleanUrl}"`, {
        status: 400,
        code: 'CLIENT_VALIDATION_ERROR',
      });
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new SentinelClientError('baseUrl must use http: or https: protocol.', {
        status: 400,
        code: 'CLIENT_VALIDATION_ERROR',
      });
    }
    const timeoutMs = config.timeoutMs ?? 15_000;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new SentinelClientError('timeoutMs must be a positive finite number.', {
        status: 400,
        code: 'CLIENT_VALIDATION_ERROR',
      });
    }
    this.baseUrl = cleanUrl;
    this.organizationId = config.organizationId?.trim() || undefined;
    this.bearerToken = config.bearerToken?.trim() || undefined;
    this.demoOrgId = config.demoOrgId?.trim() || undefined;
    this.demoActorUid = config.demoActorUid?.trim() || undefined;
    this.timeoutMs = timeoutMs;
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  private buildControlHeaders(): Record<string, string> {
    if (!this.bearerToken && !this.demoOrgId) {
      throw new SentinelClientError(
        'Control-plane intelligence requests require bearerToken or demoOrgId credentials.',
        { status: 401, code: 'CLIENT_VALIDATION_ERROR' }
      );
    }
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.bearerToken) {
      headers.Authorization = `Bearer ${this.bearerToken}`;
    } else if (this.demoOrgId) {
      headers['x-sentinel-demo-org'] = this.demoOrgId;
      if (this.demoActorUid) {
        headers['x-sentinel-demo-actor-uid'] = this.demoActorUid;
      }
    }
    return headers;
  }

  private async requestJson<T>(
    method: string,
    path: string,
    payload?: Record<string, unknown>
  ): Promise<{ status: number; data: T }> {
    const headers = this.buildControlHeaders();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: payload ? JSON.stringify(payload) : undefined,
        signal: controller.signal,
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new SentinelClientError(
          `Control-plane request (${path}) timed out after ${this.timeoutMs}ms.`,
          { status: 408, code: 'REQUEST_TIMEOUT' }
        );
      }
      throw new SentinelClientError(
        err instanceof Error ? err.message : 'Network error calling SENTINEL intelligence API.',
        { status: 503, code: 'NETWORK_ERROR' }
      );
    } finally {
      clearTimeout(timer);
    }

    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      parsed = { error: text };
    }

    if (!res.ok) {
      throw new SentinelClientError(
        String(parsed.error || `SENTINEL intelligence error (${res.status})`),
        {
          status: res.status,
          code: String(parsed.code || `HTTP_${res.status}`),
          details: parsed,
        }
      );
    }
    return { status: res.status, data: parsed as unknown as T };
  }

  private resolveOrgQuery(orgId?: string): string {
    const effective = orgId?.trim() || this.organizationId || this.demoOrgId;
    return effective ? `orgId=${encodeURIComponent(effective)}` : '';
  }

  async getIntelligenceOverview(orgId?: string): Promise<{
    overview: SecurityIntelligenceOverview;
    recommendations: SecurityRecommendation[];
    incidents: SecurityIncidentRecord[];
    securityResponses: SecurityResponseRecord[];
  }> {
    const qs = this.resolveOrgQuery(orgId);
    const { data } = await this.requestJson<{
      overview: SecurityIntelligenceOverview;
      recommendations: SecurityRecommendation[];
      incidents: SecurityIncidentRecord[];
      securityResponses: SecurityResponseRecord[];
    }>('GET', qs ? `/api/v1/intelligence/overview?${qs}` : '/api/v1/intelligence/overview');
    return data;
  }

  async getAgentBehaviorAssessments(filter?: {
    orgId?: string;
    agentId?: string;
    limit?: number;
  }): Promise<{ orgId: string; assessments: AgentBehaviorAssessment[] }> {
    const params = new URLSearchParams();
    const effectiveOrg = filter?.orgId?.trim() || this.organizationId || this.demoOrgId;
    if (effectiveOrg) params.set('orgId', effectiveOrg);
    if (filter?.agentId) params.set('agentId', filter.agentId);
    if (filter?.limit !== undefined) params.set('limit', String(Math.floor(filter.limit)));
    const qs = params.toString();
    const { data } = await this.requestJson<{ orgId: string; assessments: AgentBehaviorAssessment[] }>(
      'GET',
      qs ? `/api/v1/intelligence/behavior?${qs}` : '/api/v1/intelligence/behavior'
    );
    return data;
  }

  async listIncidents(filter?: {
    orgId?: string;
    status?: IncidentStatus | 'active' | 'all';
    severity?: RiskLevel | 'ALL';
    limit?: number;
    offset?: number;
  }): Promise<{
    orgId: string;
    total: number;
    limit: number;
    offset: number;
    incidents: SecurityIncidentRecord[];
  }> {
    const params = new URLSearchParams();
    const effectiveOrg = filter?.orgId?.trim() || this.organizationId || this.demoOrgId;
    if (effectiveOrg) params.set('orgId', effectiveOrg);
    if (filter?.status) params.set('status', filter.status);
    if (filter?.severity) params.set('severity', filter.severity);
    if (filter?.limit !== undefined) params.set('limit', String(Math.floor(filter.limit)));
    if (filter?.offset !== undefined) params.set('offset', String(Math.floor(filter.offset)));
    const qs = params.toString();
    const { data } = await this.requestJson<{
      orgId: string;
      total: number;
      limit: number;
      offset: number;
      incidents: SecurityIncidentRecord[];
    }>('GET', qs ? `/api/v1/intelligence/incidents?${qs}` : '/api/v1/intelligence/incidents');
    return data;
  }

  async getIncidentDetail(incidentId: string, orgId?: string): Promise<IncidentDetailResponse> {
    const cleanId = assertNonEmptyString(incidentId, 'incidentId');
    const qs = this.resolveOrgQuery(orgId);
    const path = `/api/v1/intelligence/incidents/${encodeURIComponent(cleanId)}${qs ? `?${qs}` : ''}`;
    const { data } = await this.requestJson<IncidentDetailResponse>('GET', path);
    return data;
  }

  async correlateIncidents(input?: { orgId?: string; allowAutoResponse?: boolean }): Promise<{
    orgId: string;
    createdCount: number;
    updatedCount: number;
    createdIds: string[];
    updatedIds: string[];
    autoResponsesTriggered: SecurityResponseRecord[];
    totalIncidents: number;
  }> {
    const effectiveOrg = input?.orgId?.trim() || this.organizationId || this.demoOrgId;
    const { data } = await this.requestJson<{
      orgId: string;
      createdCount: number;
      updatedCount: number;
      createdIds: string[];
      updatedIds: string[];
      autoResponsesTriggered: SecurityResponseRecord[];
      totalIncidents: number;
    }>('POST', '/api/v1/intelligence/correlate', {
      ...(effectiveOrg ? { orgId: effectiveOrg } : {}),
      allowAutoResponse: input?.allowAutoResponse === true,
    });
    return data;
  }

  async updateIncident(
    incidentId: string,
    patch: {
      orgId?: string;
      status?: IncidentStatus;
      assigneeUid?: string | null;
      assigneeEmail?: string | null;
      note?: string;
    }
  ): Promise<{ updated: boolean; incident: SecurityIncidentRecord }> {
    const cleanId = assertNonEmptyString(incidentId, 'incidentId');
    const effectiveOrg = patch.orgId?.trim() || this.organizationId || this.demoOrgId;
    const { data } = await this.requestJson<{ updated: boolean; incident: SecurityIncidentRecord }>(
      'PATCH',
      `/api/v1/intelligence/incidents/${encodeURIComponent(cleanId)}`,
      {
        ...(effectiveOrg ? { orgId: effectiveOrg } : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.assigneeUid !== undefined ? { assigneeUid: patch.assigneeUid } : {}),
        ...(patch.assigneeEmail !== undefined ? { assigneeEmail: patch.assigneeEmail } : {}),
        ...(patch.note !== undefined ? { note: patch.note } : {}),
      }
    );
    return data;
  }

  async getDynamicRisk(filter?: {
    orgId?: string;
    agentId?: string;
  }): Promise<{
    orgId: string;
    organizationRisk: DynamicRiskAssessment;
    agentRisks: DynamicRiskAssessment[];
  }> {
    const params = new URLSearchParams();
    const effectiveOrg = filter?.orgId?.trim() || this.organizationId || this.demoOrgId;
    if (effectiveOrg) params.set('orgId', effectiveOrg);
    if (filter?.agentId) params.set('agentId', filter.agentId);
    const qs = params.toString();
    const { data } = await this.requestJson<{
      orgId: string;
      organizationRisk: DynamicRiskAssessment;
      agentRisks: DynamicRiskAssessment[];
    }>('GET', qs ? `/api/v1/intelligence/risk?${qs}` : '/api/v1/intelligence/risk');
    return data;
  }

  async getRecommendations(orgId?: string): Promise<{
    orgId: string;
    responseMode: ResponseMode;
    recommendations: SecurityRecommendation[];
  }> {
    const qs = this.resolveOrgQuery(orgId);
    const { data } = await this.requestJson<{
      orgId: string;
      responseMode: ResponseMode;
      recommendations: SecurityRecommendation[];
    }>('GET', qs ? `/api/v1/intelligence/recommendations?${qs}` : '/api/v1/intelligence/recommendations');
    return data;
  }

  async getResponsePolicy(orgId?: string): Promise<{ orgId: string; responsePolicy: OrgResponsePolicy }> {
    const qs = this.resolveOrgQuery(orgId);
    const { data } = await this.requestJson<{ orgId: string; responsePolicy: OrgResponsePolicy }>(
      'GET',
      qs ? `/api/v1/intelligence/response-policy?${qs}` : '/api/v1/intelligence/response-policy'
    );
    return data;
  }

  async updateResponsePolicy(patch: {
    orgId?: string;
    mode?: ResponseMode;
    enabledActions?: ResponseActionType[];
    autoContainSeverity?: 'HIGH' | 'CRITICAL';
    maxAutoActionsPerHour?: number;
    requireApprovalForCriticalKeys?: boolean;
  }): Promise<{ updated: boolean; responsePolicy: OrgResponsePolicy }> {
    const effectiveOrg = patch.orgId?.trim() || this.organizationId || this.demoOrgId;
    const { data } = await this.requestJson<{ updated: boolean; responsePolicy: OrgResponsePolicy }>(
      'PUT',
      '/api/v1/intelligence/response-policy',
      {
        ...(effectiveOrg ? { orgId: effectiveOrg } : {}),
        ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
        ...(patch.enabledActions !== undefined ? { enabledActions: patch.enabledActions } : {}),
        ...(patch.autoContainSeverity !== undefined ? { autoContainSeverity: patch.autoContainSeverity } : {}),
        ...(patch.maxAutoActionsPerHour !== undefined ? { maxAutoActionsPerHour: patch.maxAutoActionsPerHour } : {}),
        ...(patch.requireApprovalForCriticalKeys !== undefined
          ? { requireApprovalForCriticalKeys: patch.requireApprovalForCriticalKeys }
          : {}),
      }
    );
    return data;
  }

  async listSecurityResponses(filter?: {
    orgId?: string;
    status?: SecurityResponseRecord['status'] | 'all';
    limit?: number;
    offset?: number;
  }): Promise<{ orgId: string; total: number; responses: SecurityResponseRecord[] }> {
    const params = new URLSearchParams();
    const effectiveOrg = filter?.orgId?.trim() || this.organizationId || this.demoOrgId;
    if (effectiveOrg) params.set('orgId', effectiveOrg);
    if (filter?.status) params.set('status', filter.status);
    if (filter?.limit !== undefined) params.set('limit', String(Math.floor(filter.limit)));
    if (filter?.offset !== undefined) params.set('offset', String(Math.floor(filter.offset)));
    const qs = params.toString();
    const { data } = await this.requestJson<{
      orgId: string;
      total: number;
      responses: SecurityResponseRecord[];
    }>('GET', qs ? `/api/v1/intelligence/responses?${qs}` : '/api/v1/intelligence/responses');
    return data;
  }

  async executeSecurityResponse(input: {
    orgId?: string;
    actionType: ResponseActionType;
    targetType?: 'agent' | 'policy' | 'incident' | 'organization';
    targetId: string;
    incidentId?: string;
    recommendationId?: string;
    reason?: string;
    actionPayload?: Record<string, unknown>;
    triggerSource?: 'manual' | 'automated';
  }): Promise<{ httpStatus: number; response: SecurityResponseRecord }> {
    const targetId = assertNonEmptyString(input.targetId, 'targetId');
    const effectiveOrg = input.orgId?.trim() || this.organizationId || this.demoOrgId;
    const { status, data } = await this.requestJson<{ response: SecurityResponseRecord }>(
      'POST',
      '/api/v1/intelligence/responses/execute',
      {
        ...(effectiveOrg ? { orgId: effectiveOrg } : {}),
        actionType: input.actionType,
        ...(input.targetType ? { targetType: input.targetType } : {}),
        targetId,
        ...(input.incidentId ? { incidentId: input.incidentId } : {}),
        ...(input.recommendationId ? { recommendationId: input.recommendationId } : {}),
        ...(input.reason ? { reason: input.reason } : {}),
        ...(input.actionPayload ? { actionPayload: input.actionPayload } : {}),
        ...(input.triggerSource ? { triggerSource: input.triggerSource } : {}),
      }
    );
    return { httpStatus: status, response: data.response };
  }

  async approveSecurityResponse(
    responseId: string,
    input: { orgId?: string; decision: 'approved' | 'rejected'; note?: string }
  ): Promise<{ response: SecurityResponseRecord }> {
    const cleanId = assertNonEmptyString(responseId, 'responseId');
    const effectiveOrg = input.orgId?.trim() || this.organizationId || this.demoOrgId;
    const { data } = await this.requestJson<{ response: SecurityResponseRecord }>(
      'POST',
      `/api/v1/intelligence/responses/${encodeURIComponent(cleanId)}/approve`,
      {
        ...(effectiveOrg ? { orgId: effectiveOrg } : {}),
        decision: input.decision,
        ...(input.note ? { note: input.note } : {}),
      }
    );
    return data;
  }

  async rollbackSecurityResponse(
    responseId: string,
    input?: { orgId?: string; reason?: string }
  ): Promise<{ rolledBack: boolean; summary: string; response: SecurityResponseRecord }> {
    const cleanId = assertNonEmptyString(responseId, 'responseId');
    const effectiveOrg = input?.orgId?.trim() || this.organizationId || this.demoOrgId;
    const { data } = await this.requestJson<{
      rolledBack: boolean;
      summary: string;
      response: SecurityResponseRecord;
    }>('POST', `/api/v1/intelligence/responses/${encodeURIComponent(cleanId)}/rollback`, {
      ...(effectiveOrg ? { orgId: effectiveOrg } : {}),
      ...(input?.reason ? { reason: input.reason } : {}),
    });
    return data;
  }

  async rotateCapabilityKey(
    reason = 'scheduled_rotation',
    orgId?: string
  ): Promise<{
    rotated: boolean;
    previousKid: string;
    activeKid: string;
    keys: PublicCapabilityJwk[];
  }> {
    const effectiveOrg = orgId?.trim() || this.organizationId || this.demoOrgId;
    const { data } = await this.requestJson<{
      rotated: boolean;
      previousKid: string;
      activeKid: string;
      keys: PublicCapabilityJwk[];
    }>('POST', '/api/v1/gateway/keys/rotate', {
      ...(effectiveOrg ? { orgId: effectiveOrg } : {}),
      reason,
    });
    return data;
  }

  async revokeCapabilityKey(
    kid: string,
    reason = 'compromised_signing_key',
    orgId?: string
  ): Promise<{
    revoked: boolean;
    revokedKid: string;
    activeKid: string;
    autoRotated: boolean;
  }> {
    const cleanKid = assertNonEmptyString(kid, 'kid');
    const effectiveOrg = orgId?.trim() || this.organizationId || this.demoOrgId;
    const { data } = await this.requestJson<{
      revoked: boolean;
      revokedKid: string;
      activeKid: string;
      autoRotated: boolean;
    }>('POST', `/api/v1/gateway/keys/${encodeURIComponent(cleanKid)}/revoke`, {
      ...(effectiveOrg ? { orgId: effectiveOrg } : {}),
      reason,
    });
    return data;
  }

  async listServiceIdentities(orgId?: string): Promise<{
    orgId: string;
    serviceIdentities: SanitizedServiceIdentity[];
  }> {
    const qs = this.resolveOrgQuery(orgId);
    const { data } = await this.requestJson<{
      orgId: string;
      serviceIdentities: SanitizedServiceIdentity[];
    }>('GET', qs ? `/api/v1/service-identities?${qs}` : '/api/v1/service-identities');
    return data;
  }

  async createServiceIdentity(input: {
    name: string;
    description?: string;
    allowedAudiences: string[];
    orgId?: string;
  }): Promise<{
    serviceIdentity: SanitizedServiceIdentity;
    plaintextServiceKey: string;
  }> {
    const cleanName = assertNonEmptyString(input.name, 'name');
    const effectiveOrg = input.orgId?.trim() || this.organizationId || this.demoOrgId;
    const { data } = await this.requestJson<{
      serviceIdentity: SanitizedServiceIdentity;
      plaintextServiceKey: string;
    }>('POST', '/api/v1/service-identities', {
      ...(effectiveOrg ? { orgId: effectiveOrg } : {}),
      name: cleanName,
      description: input.description,
      allowedAudiences: input.allowedAudiences,
    });
    return data;
  }

  async rotateServiceIdentityKey(serviceId: string, orgId?: string): Promise<{
    serviceIdentity: SanitizedServiceIdentity;
    plaintextServiceKey: string;
  }> {
    const cleanId = assertNonEmptyString(serviceId, 'serviceId');
    const effectiveOrg = orgId?.trim() || this.organizationId || this.demoOrgId;
    const { data } = await this.requestJson<{
      serviceIdentity: SanitizedServiceIdentity;
      plaintextServiceKey: string;
    }>('POST', `/api/v1/service-identities/${encodeURIComponent(cleanId)}/rotate-key`, {
      ...(effectiveOrg ? { orgId: effectiveOrg } : {}),
    });
    return data;
  }

  async revokeServiceIdentity(serviceId: string, orgId?: string): Promise<{
    revoked: boolean;
    serviceIdentity: SanitizedServiceIdentity;
  }> {
    const cleanId = assertNonEmptyString(serviceId, 'serviceId');
    const effectiveOrg = orgId?.trim() || this.organizationId || this.demoOrgId;
    const { data } = await this.requestJson<{
      revoked: boolean;
      serviceIdentity: SanitizedServiceIdentity;
    }>('POST', `/api/v1/service-identities/${encodeURIComponent(cleanId)}/revoke`, {
      ...(effectiveOrg ? { orgId: effectiveOrg } : {}),
    });
    return data;
  }

  async revokeCapability(
    jti: string,
    reason = 'operator_capability_revoked',
    orgId?: string
  ): Promise<{
    revoked: boolean;
    alreadyRevoked: boolean;
    revocation: RevokedCapabilityRecord;
    execution: ExecutionGatewayRecord | null;
  }> {
    const cleanJti = assertNonEmptyString(jti, 'jti');
    const effectiveOrg = orgId?.trim() || this.organizationId || this.demoOrgId;
    const { data } = await this.requestJson<{
      revoked: boolean;
      alreadyRevoked: boolean;
      revocation: RevokedCapabilityRecord;
      execution: ExecutionGatewayRecord | null;
    }>('POST', `/api/v1/gateway/capabilities/${encodeURIComponent(cleanJti)}/revoke`, {
      ...(effectiveOrg ? { orgId: effectiveOrg } : {}),
      reason,
    });
    return data;
  }

  async listRevocations(orgId?: string): Promise<{
    orgId: string;
    total: number;
    revocations: RevokedCapabilityRecord[];
  }> {
    const qs = this.resolveOrgQuery(orgId);
    const { data } = await this.requestJson<{
      orgId: string;
      total: number;
      revocations: RevokedCapabilityRecord[];
    }>('GET', qs ? `/api/v1/gateway/revocations?${qs}` : '/api/v1/gateway/revocations');
    return data;
  }

  async getExecutionEvidence(
    executionId: string,
    orgId?: string
  ): Promise<ExecutionEvidenceBundle> {
    const cleanId = assertNonEmptyString(executionId, 'executionId');
    const qs = this.resolveOrgQuery(orgId);
    const { data } = await this.requestJson<{ evidence: ExecutionEvidenceBundle }>(
      'GET',
      qs
        ? `/api/v1/audit/evidence/${encodeURIComponent(cleanId)}?${qs}`
        : `/api/v1/audit/evidence/${encodeURIComponent(cleanId)}`
    );
    return data.evidence;
  }

  async verifyEvidenceBundle(input: {
    executionId?: string;
    evidence?: ExecutionEvidenceBundle | Record<string, unknown>;
    orgId?: string;
  }): Promise<EvidenceVerificationResponse> {
    const effectiveOrg = input.orgId?.trim() || this.organizationId || this.demoOrgId;
    const { data } = await this.requestJson<EvidenceVerificationResponse>(
      'POST',
      '/api/v1/audit/evidence/verify',
      {
        ...(effectiveOrg ? { orgId: effectiveOrg } : {}),
        ...(input.executionId ? { executionId: input.executionId } : {}),
        ...(input.evidence ? { evidence: input.evidence } : {}),
      }
    );
    return data;
  }

  async getInfrastructureStatus(orgId?: string): Promise<Record<string, unknown>> {
    const qs = this.resolveOrgQuery(orgId);
    const { data } = await this.requestJson<Record<string, unknown>>(
      'GET',
      qs ? `/api/v1/infrastructure/status?${qs}` : '/api/v1/infrastructure/status'
    );
    return data;
  }
}

function readHeaderCaseInsensitive(
  headers: Headers | Record<string, string | string[] | undefined>,
  name: string
): string | undefined {
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    return headers.get(name) ?? undefined;
  }
  const targetLower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === targetLower) {
      if (Array.isArray(v)) return v[0];
      return v;
    }
  }
  return undefined;
}

function decodeBase64UrlToBytes(b64url: string): Uint8Array {
  const normalized = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), '=');
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function decodeBase64UrlToUtf8(b64url: string): string {
  return new TextDecoder().decode(decodeBase64UrlToBytes(b64url));
}

export interface VerifyCapabilityLocallyOptions {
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

/**
 * Verifies an Ed25519 JWS capability token (`typ: "sentinel-cap+jwt"`, `alg: "EdDSA"`)
 * directly inside a downstream Protected Resource PEP using public JWKS material
 * via WebCrypto (`globalThis.crypto.subtle`), prior to atomic control-plane consumption.
 */
export async function verifyCapabilityTokenLocally(
  token: string,
  jwks: CapabilityJwksResponse | { keys: PublicCapabilityJwk[]; issuer?: string },
  expected: VerifyCapabilityLocallyOptions = {}
): Promise<
  | { ok: true; kid: string; claims: CapabilityTokenClaims }
  | { ok: false; status: 401 | 403; code: string; error: string }
> {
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
    header = JSON.parse(decodeBase64UrlToUtf8(headerB64)) as typeof header;
  } catch {
    return {
      ok: false,
      status: 401,
      code: 'MALFORMED_CAPABILITY_HEADER',
      error: 'Unable to parse capability token header.',
    };
  }

  if (
    header.alg !== 'EdDSA' ||
    header.typ !== 'sentinel-cap+jwt' ||
    typeof header.kid !== 'string' ||
    !header.kid
  ) {
    return {
      ok: false,
      status: 401,
      code: 'UNSUPPORTED_CAPABILITY_ALG',
      error: 'Capability token must declare alg="EdDSA", typ="sentinel-cap+jwt", and a valid kid.',
    };
  }

  const keyEntry = (jwks.keys || []).find((k) => k.kid === header.kid);
  if (!keyEntry) {
    return {
      ok: false,
      status: 401,
      code: 'UNKNOWN_SIGNING_KEY',
      error: `Capability signing key "${header.kid}" is not present in JWKS.`,
    };
  }
  if (keyEntry.status === 'revoked') {
    return {
      ok: false,
      status: 401,
      code: 'CAPABILITY_KEY_REVOKED',
      error: `Capability signing key "${header.kid}" has been revoked.`,
    };
  }

  try {
    const sigBytes = decodeBase64UrlToBytes(sigB64);
    if (sigBytes.byteLength !== 64) {
      return {
        ok: false,
        status: 401,
        code: 'INVALID_CAPABILITY_SIGNATURE',
        error: 'Ed25519 capability signature length invalid.',
      };
    }
    const cryptoKey = await globalThis.crypto.subtle.importKey(
      'jwk',
      {
        kty: 'OKP',
        crv: 'Ed25519',
        x: keyEntry.x,
        ext: true,
      },
      { name: 'Ed25519' },
      false,
      ['verify']
    );
    const sigBuf = new Uint8Array(sigBytes.byteLength);
    sigBuf.set(sigBytes);
    const inputBuf = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
    const valid = await globalThis.crypto.subtle.verify(
      'Ed25519',
      cryptoKey,
      sigBuf.buffer,
      inputBuf
    );
    if (!valid) {
      return {
        ok: false,
        status: 401,
        code: 'INVALID_CAPABILITY_SIGNATURE',
        error: 'Ed25519 capability signature verification failed locally.',
      };
    }
  } catch {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_CAPABILITY_SIGNATURE',
      error: 'Ed25519 capability cryptographic verification failed.',
    };
  }

  let claims: CapabilityTokenClaims;
  try {
    claims = JSON.parse(decodeBase64UrlToUtf8(payloadB64)) as CapabilityTokenClaims;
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

  const nowMs = expected.nowMs ?? Date.now();
  if (
    !Number.isFinite(claims.iat) ||
    !Number.isFinite(claims.nbf) ||
    !Number.isFinite(claims.exp) ||
    claims.exp <= claims.iat
  ) {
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
      error: 'Capability token is not valid before nbf.',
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

  const expectedIssuer = expected.expectedIssuer ?? jwks.issuer;
  if (expectedIssuer && claims.iss !== expectedIssuer) {
    return {
      ok: false,
      status: 403,
      code: 'CAPABILITY_ISSUER_MISMATCH',
      error: `Untrusted capability issuer "${claims.iss}".`,
    };
  }
  if (expected.expectedAudience && claims.aud !== expected.expectedAudience) {
    return {
      ok: false,
      status: 403,
      code: 'CAPABILITY_AUDIENCE_MISMATCH',
      error: `Capability audience "${claims.aud}" does not match "${expected.expectedAudience}".`,
    };
  }
  if (expected.expectedOrgId && claims.orgId !== expected.expectedOrgId) {
    return {
      ok: false,
      status: 403,
      code: 'TENANT_MISMATCH',
      error: 'Capability token belongs to a different organization.',
    };
  }
  if (expected.expectedAgentId && claims.agentId !== expected.expectedAgentId) {
    return {
      ok: false,
      status: 403,
      code: 'CAPABILITY_AGENT_MISMATCH',
      error: 'Capability token belongs to a different agent.',
    };
  }
  if (
    (expected.expectedActionCategory !== undefined && claims.actionCategory !== expected.expectedActionCategory) ||
    (expected.expectedToolName !== undefined && claims.toolName !== expected.expectedToolName) ||
    (expected.expectedTargetResource !== undefined && claims.targetResource !== expected.expectedTargetResource)
  ) {
    return {
      ok: false,
      status: 403,
      code: 'CAPABILITY_SCOPE_MISMATCH',
      error: 'Capability scope binding mismatch at protected resource.',
    };
  }
  if (expected.expectedRequestDigest !== undefined && claims.requestDigest !== expected.expectedRequestDigest) {
    return {
      ok: false,
      status: 403,
      code: 'CAPABILITY_DIGEST_MISMATCH',
      error: 'Capability requestDigest mismatch.',
    };
  }
  if (
    expected.expectedOperationParamsDigest !== undefined &&
    claims.operationParamsDigest !== expected.expectedOperationParamsDigest
  ) {
    return {
      ok: false,
      status: 403,
      code: 'CAPABILITY_PARAMS_MISMATCH',
      error: 'Operation parameter digest does not match capability authorization.',
    };
  }
  if (expected.expectedOperationParams !== undefined) {
    const computedParamsDigest = await computeOperationParamsDigest({
      orgId: claims.orgId,
      agentId: claims.agentId,
      audience: claims.aud,
      actionCategory: claims.actionCategory,
      toolName: claims.toolName,
      targetResource: claims.targetResource,
      operationParams: expected.expectedOperationParams,
    });
    if (computedParamsDigest !== claims.operationParamsDigest) {
      return {
        ok: false,
        status: 403,
        code: 'CAPABILITY_PARAMS_MISMATCH',
        error: 'Security-relevant operation parameters do not match capability digest.',
      };
    }
  }

  return { ok: true, kid: header.kid, claims };
}

export interface ProtectedResourcePepOptions {
  audience?: string;
  expectedIssuer?: string;
  expectedOrgId?: string;
  /**
   * When true (default), verifies the Ed25519 signature, timestamps, audience,
   * and operation parameters locally using cached public JWKS before calling
   * the SENTINEL control plane for atomic single-use consumption.
   */
  verifyLocally?: boolean;
  jwksCacheTtlMs?: number;
}

/**
 * Policy Enforcement Point (PEP) helper for downstream protected resource services.
 * Fails closed whenever capability headers are missing, forged, replayed, expired,
 * out-of-scope, wrong-audience, parameter-tampered, or when verification storage is unavailable.
 */
export function createProtectedResourcePep(
  clientOrConfig: SentinelAgentClient | SentinelClientConfig,
  pepOpts?: ProtectedResourcePepOptions
) {
  const client =
    clientOrConfig instanceof SentinelAgentClient
      ? clientOrConfig
      : new SentinelAgentClient(clientOrConfig);

  const verifyLocally = pepOpts?.verifyLocally ?? true;
  const jwksCacheTtlMs = Math.max(1000, pepOpts?.jwksCacheTtlMs ?? 60_000);
  let cachedJwks: { fetchedAtMs: number; value: CapabilityJwksResponse } | null = null;

  async function loadJwks(forceRefresh = false): Promise<CapabilityJwksResponse> {
    const now = Date.now();
    if (!forceRefresh && cachedJwks && now - cachedJwks.fetchedAtMs < jwksCacheTtlMs) {
      return cachedJwks.value;
    }
    const fresh = await client.getJwks();
    cachedJwks = { fetchedAtMs: now, value: fresh };
    return fresh;
  }

  function invalidateJwksCache(): void {
    cachedJwks = null;
  }

  async function verifyRequest(params: {
    capabilityToken: string | undefined;
    expectedIssuer?: string;
    expectedAudience?: string;
    expectedOrgId?: string;
    expectedActionCategory: ActionCategory;
    expectedToolName: string;
    expectedTargetResource: string;
    expectedRequestDigest?: string;
    expectedOperationParamsDigest?: string;
    expectedOperationParams?: Record<string, unknown>;
    expectedAgentId?: string;
    consume?: boolean;
  }): Promise<VerifyCapabilityResponse> {
    if (!params.capabilityToken || !params.capabilityToken.trim()) {
      throw new SentinelClientError('Missing x-sentinel-capability header; resource mutation blocked.', {
        status: 401,
        code: 'MISSING_CAPABILITY_TOKEN',
      });
    }
    const cleanToken = params.capabilityToken.trim();
    const cleanTool = assertNonEmptyString(params.expectedToolName, 'expectedToolName');
    const cleanResource = assertNonEmptyString(params.expectedTargetResource, 'expectedTargetResource');
    const expectedAudience = params.expectedAudience?.trim() || pepOpts?.audience?.trim() || undefined;
    const expectedIssuer = params.expectedIssuer?.trim() || pepOpts?.expectedIssuer?.trim() || undefined;
    const expectedOrgId = params.expectedOrgId?.trim() || pepOpts?.expectedOrgId?.trim() || undefined;

    if (verifyLocally) {
      let jwks = await loadJwks(false);
      let localRes = await verifyCapabilityTokenLocally(cleanToken, jwks, {
        expectedIssuer,
        expectedAudience,
        expectedOrgId,
        expectedAgentId: params.expectedAgentId,
        expectedActionCategory: params.expectedActionCategory,
        expectedToolName: cleanTool,
        expectedTargetResource: cleanResource,
        expectedRequestDigest: params.expectedRequestDigest,
        expectedOperationParamsDigest: params.expectedOperationParamsDigest,
        expectedOperationParams: params.expectedOperationParams,
      });

      if (!localRes.ok && localRes.code === 'UNKNOWN_SIGNING_KEY') {
        jwks = await loadJwks(true);
        localRes = await verifyCapabilityTokenLocally(cleanToken, jwks, {
          expectedIssuer,
          expectedAudience,
          expectedOrgId,
          expectedAgentId: params.expectedAgentId,
          expectedActionCategory: params.expectedActionCategory,
          expectedToolName: cleanTool,
          expectedTargetResource: cleanResource,
          expectedRequestDigest: params.expectedRequestDigest,
          expectedOperationParamsDigest: params.expectedOperationParamsDigest,
          expectedOperationParams: params.expectedOperationParams,
        });
      }

      if (!localRes.ok) {
        throw new SentinelClientError(localRes.error, {
          status: localRes.status,
          code: localRes.code,
        });
      }
    }

    const verification = await client.verifyCapability(cleanToken, {
      expectedIssuer,
      expectedAudience,
      expectedOrgId,
      expectedActionCategory: params.expectedActionCategory,
      expectedToolName: cleanTool,
      expectedTargetResource: cleanResource,
      expectedRequestDigest: params.expectedRequestDigest,
      expectedOperationParamsDigest: params.expectedOperationParamsDigest,
      expectedOperationParams: params.expectedOperationParams,
      expectedAgentId: params.expectedAgentId,
      consume: params.consume ?? true,
    });

    if (!verification.valid) {
      throw new SentinelClientError('Capability verification failed at protected resource.', {
        status: 403,
        code: 'CAPABILITY_INVALID',
        details: verification,
      });
    }
    return verification;
  }

  async function verifyIncomingHeaders(
    headers: Headers | Record<string, string | string[] | undefined>,
    expected: {
      expectedIssuer?: string;
      expectedAudience?: string;
      expectedOrgId?: string;
      expectedActionCategory: ActionCategory;
      expectedToolName: string;
      expectedTargetResource: string;
      expectedRequestDigest?: string;
      expectedOperationParamsDigest?: string;
      expectedOperationParams?: Record<string, unknown>;
      expectedAgentId?: string;
      consume?: boolean;
      capabilityHeaderName?: string;
    }
  ): Promise<VerifyCapabilityResponse> {
    const token = readHeaderCaseInsensitive(
      headers,
      expected.capabilityHeaderName ?? 'x-sentinel-capability'
    );
    return verifyRequest({
      capabilityToken: token,
      expectedIssuer: expected.expectedIssuer,
      expectedAudience: expected.expectedAudience,
      expectedOrgId: expected.expectedOrgId,
      expectedActionCategory: expected.expectedActionCategory,
      expectedToolName: expected.expectedToolName,
      expectedTargetResource: expected.expectedTargetResource,
      expectedRequestDigest: expected.expectedRequestDigest,
      expectedOperationParamsDigest: expected.expectedOperationParamsDigest,
      expectedOperationParams: expected.expectedOperationParams,
      expectedAgentId: expected.expectedAgentId,
      consume: expected.consume,
    });
  }

  return {
    verifyRequest,
    verifyIncomingHeaders,
    invalidateJwksCache,
  };
}

export function guardLangChainTool<TInput extends Record<string, unknown>, TOutput>(params: {
  client: SentinelAgentClient;
  name: string;
  description: string;
  actionCategory: ActionCategory;
  audience?: string;
  resolveTargetResource: (input: TInput) => string;
  resolveOperationParams?: (input: TInput) => Record<string, unknown>;
  func: (input: TInput, receipt: string, capabilityToken?: string) => Promise<TOutput>;
  waitForApproval?: boolean;
}) {
  return {
    name: params.name,
    description: params.description,
    async invoke(input: TInput): Promise<TOutput> {
      const targetResource = params.resolveTargetResource(input);
      const operationParams = params.resolveOperationParams?.(input);
      const { executionReceipt, result } = await params.client.executeProtectedAction(
        {
          audience: params.audience,
          actionCategory: params.actionCategory,
          toolName: params.name,
          targetResource,
          operationParams,
          payloadSummary: `LangChain tool "${params.name}" invoked on ${targetResource}`,
        },
        async (ctx) => params.func(input, ctx.executionReceipt, ctx.capabilityToken),
        { waitForApproval: params.waitForApproval }
      );
      if (!executionReceipt) {
        throw new Error('Missing SENTINEL execution receipt.');
      }
      return result;
    },
  };
}

export function createSentinelLangGraphNode<TState extends Record<string, unknown>>(params: {
  client: SentinelAgentClient;
  nodeName: string;
  actionCategory: ActionCategory;
  audience?: string;
  resolveResource: (state: TState) => string;
  resolveOperationParams?: (state: TState) => Record<string, unknown>;
  nodeFn: (state: TState, receipt: string, capabilityToken?: string) => Promise<Partial<TState>>;
}) {
  return async (
    state: TState
  ): Promise<
    | { status: 'completed'; patch: Partial<TState>; executionReceipt: string; capabilityToken?: string }
    | { status: 'interrupted_for_approval'; executionId: string; correlationId: string }
    | { status: 'blocked'; reason: string }
  > => {
    const targetResource = params.resolveResource(state);
    const operationParams = params.resolveOperationParams?.(state);
    try {
      const { executionReceipt, capabilityToken, result } = await params.client.executeProtectedAction(
        {
          audience: params.audience,
          actionCategory: params.actionCategory,
          toolName: params.nodeName,
          targetResource,
          operationParams,
          payloadSummary: `LangGraph node "${params.nodeName}" transitioning on ${targetResource}`,
        },
        async (ctx) => params.nodeFn(state, ctx.executionReceipt, ctx.capabilityToken),
        { waitForApproval: false }
      );
      return { status: 'completed', patch: result, executionReceipt, capabilityToken };
    } catch (err) {
      if (err instanceof SentinelClientError && err.code === 'APPROVAL_REQUIRED') {
        const exec = err.details as ExecutionGatewayRecord | undefined;
        return {
          status: 'interrupted_for_approval',
          executionId: exec?.id || 'unknown',
          correlationId: err.correlationId || '',
        };
      }
      if (err instanceof SentinelClientError) {
        return { status: 'blocked', reason: err.message };
      }
      throw err;
    }
  };
}

export * from './enforcementAdapters';

