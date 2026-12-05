export type AgentStatus = 'ACTIVE' | 'PAUSED' | 'BLOCKED' | 'REVOKED' | 'OFFLINE';
export type AgentEnvironment = 'production' | 'staging' | 'sandbox';
export type ActionCategory =
  | 'data_read'
  | 'data_export'
  | 'financial_tx'
  | 'credential_access'
  | 'code_exec'
  | 'external_api'
  | 'system_config';
export type EventType = 'tool_call' | 'execution' | 'error' | 'permission_request' | 'auth_check';
export type PolicyEffect = 'allow' | 'require_approval' | 'deny';
export type EventDecision = 'allowed' | 'blocked' | 'pending_approval';
export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired';
export type ExecutionOutcome = 'not_applicable' | 'held' | 'executed' | 'denied';
export type AlertStatus = 'open' | 'acknowledged' | 'resolved';
export type MemberRole = 'admin' | 'operator' | 'viewer';
export type SaasPlanId = 'STARTER' | 'PROFESSIONAL' | 'COMPANY';

export function normalizeSaasPlanId(raw: unknown): SaasPlanId {
  if (typeof raw !== 'string') return 'STARTER';
  const upper = raw.trim().toUpperCase();
  if (upper === 'STARTER') return 'STARTER';
  if (upper === 'PROFESSIONAL' || upper === 'GROWTH') return 'PROFESSIONAL';
  if (upper === 'COMPANY' || upper === 'BUSINESS' || upper === 'ENTERPRISE') return 'COMPANY';
  return 'STARTER';
}

export interface SaasPlanSpec {
  id: SaasPlanId;
  name: string;
  audience: string;
  monthlyPriceLabel: string;
  annualPriceLabel?: string;
  agentLimit: number;
  eventsPerMonthLabel: string;
  auditRetentionDays: number;
  features: string[];
}

export const SAAS_PLANS: SaasPlanSpec[] = [
  {
    id: 'STARTER',
    name: 'Starter',
    audience: 'Independent developers, small SaaS teams, and early AI-agent projects',
    monthlyPriceLabel: '$39 / mo',
    agentLimit: 5,
    eventsPerMonthLabel: '50,000 events / mo',
    auditRetentionDays: 30,
    features: [
      'Up to 5 registered autonomous AI agents',
      'Policy rules engine & behavioral risk scoring',
      'Ed25519 single-use capability tokens & PEP verification',
      '30-day hash-chained audit logs',
      'Up to 5 workspace team members with RBAC roles',
    ],
  },
  {
    id: 'PROFESSIONAL',
    name: 'Professional',
    audience: 'Growing SaaS businesses operating multiple AI agents with advanced governance',
    monthlyPriceLabel: '$129 / mo',
    annualPriceLabel: '$1,290 / yr',
    agentLimit: 25,
    eventsPerMonthLabel: '500,000 events / mo',
    auditRetentionDays: 90,
    features: [
      'Up to 25 registered autonomous AI agents',
      'Everything in Starter, plus human-in-the-loop approval workflows & execution TTL locks',
      'Security intelligence correlations & incident response workflows',
      '90-day server-MAC cryptographic audit explorer & CSV/PDF exports',
      'Up to 20 RBAC team members · LangChain, LangGraph, OpenAI, Gemini & n8n integration SDKs',
    ],
  },
  {
    id: 'COMPANY',
    name: 'Company',
    audience: 'Organizations requiring centralized administration, governance, and security oversight',
    monthlyPriceLabel: '$3,600 / yr',
    annualPriceLabel: '$3,600 / yr',
    agentLimit: 150,
    eventsPerMonthLabel: '3,000,000 events / mo',
    auditRetentionDays: 365,
    features: [
      'Up to 150 registered autonomous AI agents',
      'Everything in Professional, plus organization-level settings & governance oversight',
      'Attack-path blast radius analysis & automated containment policies',
      'Multi-agent emergency kill switch & universal resource PEP enforcement',
      '365-day server-MAC audit retention & up to 100 RBAC team members',
      'Outbound signed Slack & PagerDuty alert webhooks',
    ],
  },
];

export interface OrganizationRecord {
  id: string;
  name: string;
  slug: string;
  ownerId: string;
  plan: SaasPlanId;
  monthlyBudgetUsd: number;
  rateLimitPerMinute: number;
  approvalTtlMinutes: number;
  retentionDays?: number;
  autoBlockThreshold?: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface OrgMemberRecord {
  uid: string;
  ownerUid: string;
  email: string;
  displayName: string;
  role: MemberRole;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface AgentRecord {
  id: string;
  orgId: string;
  ownerUid: string;
  name: string;
  identityCode: string;
  project: string;
  environment: AgentEnvironment;
  model: string;
  status: AgentStatus;
  riskScore: number;
  apiKeyPrefix: string;
  apiKeyHash: string;
  keyRevoked: boolean;
  description: string;
  totalRequests: number;
  failedRequests: number;
  avgLatencyMs: number;
  estimatedCostUsd: number;
  lastSeenAtMs: number;
  credentialExpiresAtMs?: number;
  allowedCategories?: ActionCategory[];
  allowedToolPatterns?: string[];
  allowedResourcePatterns?: string[];
  deniedToolPatterns?: string[];
  allowedPermissions?: string[];
  createdAtMs: number;
  updatedAtMs: number;
}

export interface PolicyRecord {
  id: string;
  orgId: string;
  ownerUid: string;
  name: string;
  targetAgentId: string;
  actionCategory: ActionCategory;
  effect: PolicyEffect;
  maxCostPerCallUsd: number;
  enabled: boolean;
  description: string;
  resourcePattern?: string;
  toolPattern?: string;
  allowedHoursUtc?: string;
  allowedEnvironments?: AgentEnvironment[];
  allowedIpPrefixes?: string[];
  requiredPermissions?: string[];
  version?: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface ActivityEventRecord {
  id: string;
  orgId: string;
  ownerUid: string;
  agentId: string;
  agentName: string;
  eventType: EventType;
  actionCategory: ActionCategory;
  toolName: string;
  targetResource: string;
  decision: EventDecision;
  riskLevel: RiskLevel;
  riskReasons: string[];
  model: string;
  tokensInput: number;
  tokensOutput: number;
  estimatedCostUsd: number;
  latencyMs: number;
  payloadSummary: string;
  correlationId?: string;
  triggeredPolicyId?: string;
  metadata?: Record<string, string | number | boolean>;
  createdAtMs: number;
}

export interface ApprovalRequestRecord {
  id: string;
  orgId: string;
  ownerUid: string;
  eventId: string;
  agentId: string;
  agentName: string;
  toolName: string;
  actionCategory: string;
  targetResource: string;
  riskLevel: RiskLevel;
  justification: string;
  status: ApprovalStatus;
  executionOutcome: ExecutionOutcome;
  decidedByUid: string;
  decidedByEmail: string;
  decisionNote: string;
  expiresAtMs: number;
  correlationId?: string;
  executionReceipt?: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface SecurityAlertRecord {
  id: string;
  orgId: string;
  ownerUid: string;
  eventId: string;
  agentId: string;
  agentName: string;
  severity: RiskLevel;
  title: string;
  explanation: string;
  evidence: string;
  recommendedResponse: string;
  status: AlertStatus;
  resolvedByUid: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface AuditLogRecord {
  id: string;
  orgId: string;
  ownerUid: string;
  actorUid: string;
  actorEmail: string;
  action: string;
  targetType:
    | 'agent'
    | 'policy'
    | 'approval'
    | 'alert'
    | 'organization'
    | 'integration'
    | 'emergency'
    | 'auth'
    | 'billing'
    | 'incident'
    | 'security_response';
  targetId: string;
  severity: RiskLevel;
  summary: string;
  prevHash?: string;
  entryHash?: string;
  entryMac?: string;
  canonicalVersion?: 1 | 2;
  correlationId?: string;
  policyVersion?: number;
  executionId?: string;
  requestDigest?: string;
  resultDigest?: string;
  executionReceipt?: string;
  createdAtMs: number;
}

export type AuthoritativeAuthDecision = 'ALLOW' | 'DENY' | 'REQUIRE_APPROVAL';

export interface DecisionExplanation {
  decision: AuthoritativeAuthDecision;
  legacyDecision: EventDecision;
  summary: string;
  organizationId?: string;
  agentId: string;
  agentStatus: AgentStatus;
  actionCategory: ActionCategory;
  toolName: string;
  targetResource: string;
  resourceOwnerOrgId?: string;
  requestedPermissions: string[];
  policyRulesEvaluated: number;
  policyRulesMatched: string[];
  failedChecks: string[];
  contextEvaluated: {
    environment: AgentEnvironment;
    sourceIp?: string;
    utcWindowChecked?: string;
    ttlExpiresAtMs?: number;
  };
  riskAssessment: {
    riskScore: number;
    riskLevel: RiskLevel;
    reasons: string[];
  };
}

export type ExecutionLifecycleState =
  | 'REQUESTED'
  | 'VALIDATING'
  | 'APPROVAL_REQUIRED'
  | 'APPROVED'
  | 'CAPABILITY_ISSUED'
  | 'VERIFIED'
  | 'CONSUMED'
  | 'EXECUTING'
  | 'COMPLETED'
  | 'FAILED'
  | 'REJECTED'
  | 'DENIED'
  | 'REVOKED'
  | 'CANCELLED'
  | 'EXPIRED';

export type ExecutionPipelineStage =
  | 'REQUEST_RECEIVED'
  | 'IDENTITY_VERIFICATION'
  | 'SIGNATURE_VERIFICATION'
  | 'REPLAY_PROTECTION'
  | 'CONTEXT_VALIDATION'
  | 'POLICY_EVALUATION'
  | 'RISK_EVALUATION'
  | 'APPROVAL_REQUIRED'
  | 'APPROVAL_DECIDED'
  | 'AUTHORIZED'
  | 'CAPABILITY_ISSUED'
  | 'CAPABILITY_VERIFIED'
  | 'CAPABILITY_CONSUMED'
  | 'RESOURCE_OPERATION_EXECUTED'
  | 'EXECUTION'
  | 'RESULT_VERIFICATION'
  | 'AUDIT_COMMIT';

export interface ExecutionPipelineStageEntry {
  stage: ExecutionPipelineStage;
  status: 'PASSED' | 'HELD' | 'FAILED';
  atMs: number;
  detail: string;
}

export interface ProtectedExecutionRecord {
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
  payloadSummary: string;
  operationParamsDigest?: string;
  resourceOwnerOrgId?: string;
  requestedPermissions?: string[];
  authoritativeDecision?: AuthoritativeAuthDecision;
  decisionExplanation?: DecisionExplanation;
  estimatedCostUsd?: number;
  state: ExecutionLifecycleState;
  requestDigest?: string;
  resultDigest?: string;
  policyVersion?: number;
  approvalId?: string;
  executionReceipt?: string;
  capabilityToken?: string;
  capabilityJti?: string;
  capabilityKeyId?: string;
  capabilityVerifiedAtMs?: number;
  capabilityConsumedAtMs?: number;
  capabilityRevokedAtMs?: number;
  capabilityRevokedReason?: string;
  capabilityVerificationResult?: 'verified' | 'rejected';
  capabilityConsumptionResult?: 'consumed' | 'replayed' | 'revoked' | 'unconsumed' | 'storage_error';
  resourceExecutionOutcome?: 'executed' | 'completed' | 'failed' | 'not_executed';
  reason: string;
  riskScore: number;
  riskLevel: RiskLevel;
  matchedPolicyId?: string | null;
  matchedPolicyName?: string | null;
  delegatedBy?: string;
  delegationScope?: {
    allowedCategories?: ActionCategory[];
    allowedToolPatterns?: string[];
    allowedResourcePatterns?: string[];
    maxTtlMinutes?: number;
  };
  resultSummary?: string;
  errorMessage?: string;
  expiresAtMs: number;
  createdAtMs: number;
  updatedAtMs: number;
  pipelineTrace?: ExecutionPipelineStageEntry[];
  stateHistory: Array<{ state: ExecutionLifecycleState; atMs: number; note: string }>;
}

export interface DlqDeliveryItem {
  id: string;
  orgId: string;
  integrationId: string;
  integrationName: string;
  endpointHost: string;
  eventType: string;
  payloadSummary: string;
  attempts: number;
  maxAttempts: number;
  lastError: string;
  status: 'pending_retry' | 'retrying' | 'exhausted' | 'delivered';
  nextRetryAtMs: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface IntegrationRecord {
  id: string;
  orgId: string;
  ownerUid: string;
  provider:
    | 'slack'
    | 'pagerduty'
    | 'datadog'
    | 'webhook'
    | 'n8n'
    | 'langchain'
    | 'langgraph'
    | 'openai'
    | 'gemini'
    | 'anthropic'
    | 'custom';
  category: 'alerting' | 'framework' | 'model_provider';
  name: string;
  endpointHost: string;
  configured: boolean;
  enabled: boolean;
  lastTestedAtMs: number;
  eventsSubscribed: string[];
  createdAtMs: number;
  updatedAtMs: number;
}

export type ModelPricingTable = Record<string, { input: number; output: number }>;

export const DEFAULT_MODEL_PRICING_PER_MILLION: ModelPricingTable = {
  'gemini-2.5-pro': { input: 1.25, output: 10.0 },
  'gemini-2.5-flash': { input: 0.15, output: 0.6 },
  'gpt-4o': { input: 2.5, output: 10.0 },
  'gpt-4.1-mini': { input: 0.4, output: 1.6 },
  'claude-3-7-sonnet': { input: 3.0, output: 15.0 },
  'claude-3-5-haiku': { input: 0.8, output: 4.0 },
  'llama-3.3-70b': { input: 0.59, output: 0.79 },
};

export function estimateModelCostUsd(
  model: string,
  tokensInput: number,
  tokensOutput: number,
  customPricing?: ModelPricingTable
): number {
  const safeIn = Math.max(0, Number.isFinite(tokensInput) ? tokensInput : 0);
  const safeOut = Math.max(0, Number.isFinite(tokensOutput) ? tokensOutput : 0);
  const rates =
    customPricing?.[model] ??
    DEFAULT_MODEL_PRICING_PER_MILLION[model] ?? { input: 1.0, output: 3.0 };
  const cost = (safeIn / 1_000_000) * rates.input + (safeOut / 1_000_000) * rates.output;
  return Number(cost.toFixed(6));
}

export function normalizeAgentStatus(status: string): AgentStatus {
  const upper = status.trim().toUpperCase();
  if (
    upper === 'ACTIVE' ||
    upper === 'PAUSED' ||
    upper === 'BLOCKED' ||
    upper === 'REVOKED' ||
    upper === 'OFFLINE'
  ) {
    return upper;
  }
  return 'OFFLINE';
}

export function normalizeRiskLevel(level: string): RiskLevel {
  const upper = level.trim().toUpperCase();
  if (upper === 'CRITICAL' || upper === 'HIGH' || upper === 'MEDIUM' || upper === 'LOW') {
    return upper;
  }
  return 'LOW';
}

export function validateEventTimestamp(
  timestampInput: unknown,
  nowMs = Date.now(),
  maxSkewMs = 15 * 60_000
): { ok: true; timestampMs: number } | { ok: false; error: string } {
  if (timestampInput === undefined || timestampInput === null || timestampInput === '') {
    return { ok: true, timestampMs: nowMs };
  }
  let parsedMs: number;
  if (typeof timestampInput === 'number') {
    parsedMs = timestampInput;
  } else if (typeof timestampInput === 'string') {
    const asNum = Number(timestampInput);
    parsedMs = Number.isFinite(asNum) && timestampInput.trim() !== '' ? asNum : Date.parse(timestampInput);
  } else {
    return { ok: false, error: 'Timestamp must be an ISO-8601 string or epoch milliseconds.' };
  }

  if (!Number.isFinite(parsedMs) || parsedMs <= 0) {
    return { ok: false, error: 'Malformed event timestamp.' };
  }

  if (Math.abs(nowMs - parsedMs) > maxSkewMs) {
    return {
      ok: false,
      error: `Event timestamp skew exceeds allowed window (${Math.round(maxSkewMs / 60_000)}m).`,
    };
  }

  return { ok: true, timestampMs: Math.round(parsedMs) };
}

export interface RiskEvaluationInput {
  agent: Pick<AgentRecord, 'environment' | 'riskScore'>;
  actionCategory: ActionCategory;
  eventType: EventType;
  toolName: string;
  targetResource: string;
  payloadSummary: string;
  estimatedCostUsd: number;
  recentBurstCount1m?: number;
  rateLimitPerMinute?: number;
  failedAuthCount5m?: number;
}

export interface RiskEvaluationResult {
  riskScore: number;
  riskLevel: RiskLevel;
  reasons: string[];
  recommendedResponse: string;
}

const SENSITIVE_RESOURCE_PATTERNS: Array<{ regex: RegExp; weight: number; reason: string }> = [
  { regex: /(pii|ssn|passport|tax_id|customer_records|user_emails)/i, weight: 32, reason: 'Targets sensitive PII dataset' },
  { regex: /(secret|vault|kms|private_key|api_key|token|oauth|\.env)/i, weight: 40, reason: 'Attempts access to secret or credential store' },
  { regex: /(prod|production|master_db|primary_ledger)/i, weight: 18, reason: 'Targets production infrastructure' },
  { regex: /(drop|truncate|delete_all|bulk_refund|wire_transfer|payout)/i, weight: 35, reason: 'Destructive or high-value irreversible operation' },
  { regex: /(shell|bash|exec|eval|sudo|chmod|ssh)/i, weight: 30, reason: 'Invokes privileged shell or code execution' },
  { regex: /(exfiltrate|webhook\.site|ngrok|pastebin|external_bucket)/i, weight: 38, reason: 'Potential external data exfiltration destination' },
];

const CATEGORY_BASE_SCORE: Record<ActionCategory, { score: number; label: string }> = {
  data_read: { score: 8, label: 'Standard read-only access' },
  external_api: { score: 20, label: 'External third-party API call' },
  data_export: { score: 42, label: 'Bulk data export operation' },
  code_exec: { score: 48, label: 'Dynamic code or shell execution' },
  financial_tx: { score: 54, label: 'Financial transaction or billing mutation' },
  system_config: { score: 58, label: 'System configuration or IAM mutation' },
  credential_access: { score: 68, label: 'Credential or secret material access' },
};

export function evaluateEventRisk(input: RiskEvaluationInput): RiskEvaluationResult {
  const reasons: string[] = [];
  const catMeta = CATEGORY_BASE_SCORE[input.actionCategory] ?? { score: 15, label: 'Unclassified operation' };
  let score = catMeta.score;

  if (catMeta.score >= 40) {
    reasons.push(`High-privilege action category: ${catMeta.label}`);
  }

  const combinedText = `${input.toolName} ${input.targetResource} ${input.payloadSummary}`;
  for (const pattern of SENSITIVE_RESOURCE_PATTERNS) {
    if (pattern.regex.test(combinedText)) {
      score += pattern.weight;
      reasons.push(pattern.reason);
    }
  }

  if (input.agent.environment === 'production' && score >= 25) {
    score += 10;
    reasons.push('Executed inside production environment');
  }

  if (input.eventType === 'error') {
    score += 12;
    reasons.push('Execution resulted in an error or exception');
  }

  if (input.estimatedCostUsd >= 1.5) {
    score += 22;
    reasons.push(`Abnormal single-call cost spike ($${input.estimatedCostUsd.toFixed(4)})`);
  } else if (input.estimatedCostUsd >= 0.4) {
    score += 10;
    reasons.push(`Elevated single-call token spend ($${input.estimatedCostUsd.toFixed(4)})`);
  }

  if (
    typeof input.recentBurstCount1m === 'number' &&
    typeof input.rateLimitPerMinute === 'number' &&
    input.rateLimitPerMinute > 0 &&
    input.recentBurstCount1m >= Math.floor(input.rateLimitPerMinute * 0.8)
  ) {
    score += 20;
    reasons.push(`Unusual execution burst (${input.recentBurstCount1m} calls/min approaching limit)`);
  }

  if (typeof input.failedAuthCount5m === 'number' && input.failedAuthCount5m >= 3) {
    score += 25;
    reasons.push(`Repeated failed authentication probes detected (${input.failedAuthCount5m} in 5m)`);
  }

  if (reasons.length === 0) {
    reasons.push('Routine operation within normal baseline parameters');
  }

  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  let riskLevel: RiskLevel = 'LOW';
  let recommendedResponse = 'Allow execution and continue passive telemetry monitoring.';
  if (clamped >= 80) {
    riskLevel = 'CRITICAL';
    recommendedResponse =
      'Block or hold operation immediately, audit agent credentials, and escalate to Security Admin.';
  } else if (clamped >= 55) {
    riskLevel = 'HIGH';
    recommendedResponse =
      'Require explicit human approval before execution and verify target resource scope.';
  } else if (clamped >= 28) {
    riskLevel = 'MEDIUM';
    recommendedResponse = 'Log supporting context and monitor for repeated escalation attempts.';
  }

  return {
    riskScore: clamped,
    riskLevel,
    reasons: reasons.slice(0, 10),
    recommendedResponse,
  };
}

export const ALLOWED_EXECUTION_TRANSITIONS: Record<ExecutionLifecycleState, ExecutionLifecycleState[]> = {
  REQUESTED: ['VALIDATING', 'REJECTED', 'DENIED', 'EXPIRED', 'CANCELLED'],
  VALIDATING: ['APPROVAL_REQUIRED', 'APPROVED', 'REJECTED', 'DENIED', 'EXPIRED', 'CANCELLED'],
  APPROVAL_REQUIRED: ['APPROVED', 'REJECTED', 'EXPIRED', 'CANCELLED'],
  APPROVED: ['CAPABILITY_ISSUED', 'EXECUTING', 'REJECTED', 'REVOKED', 'EXPIRED', 'CANCELLED'],
  CAPABILITY_ISSUED: ['VERIFIED', 'EXECUTING', 'REVOKED', 'EXPIRED', 'CANCELLED'],
  VERIFIED: ['CONSUMED', 'EXECUTING', 'COMPLETED', 'FAILED', 'REVOKED', 'EXPIRED', 'CANCELLED'],
  CONSUMED: ['EXECUTING', 'COMPLETED', 'FAILED', 'REVOKED', 'CANCELLED'],
  EXECUTING: ['VERIFIED', 'CONSUMED', 'COMPLETED', 'FAILED', 'REVOKED', 'CANCELLED'],
  COMPLETED: [],
  FAILED: [],
  REJECTED: [],
  DENIED: [],
  REVOKED: [],
  CANCELLED: [],
  EXPIRED: [],
};

export function canTransitionExecutionState(
  from: ExecutionLifecycleState,
  to: ExecutionLifecycleState
): boolean {
  return ALLOWED_EXECUTION_TRANSITIONS[from]?.includes(to) ?? false;
}

export function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  const entries = keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(obj[k])}`);
  return `{${entries.join(',')}}`;
}

export async function computeCanonicalSha256(value: unknown): Promise<string> {
  const canonical = typeof value === 'string' ? value : canonicalStringify(value);
  const encoded = new TextEncoder().encode(canonical);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function computeOperationParamsDigest(input: {
  orgId: string;
  agentId: string;
  audience: string;
  actionCategory: ActionCategory;
  toolName: string;
  targetResource: string;
  operationParams?: Record<string, unknown>;
}): Promise<string> {
  return computeCanonicalSha256({
    v: 1,
    orgId: input.orgId,
    agentId: input.agentId,
    audience: input.audience,
    actionCategory: input.actionCategory,
    toolName: input.toolName,
    targetResource: input.targetResource,
    operationParams: input.operationParams ?? {},
  });
}

export async function computeCanonicalRequestDigest(input: {
  orgId: string;
  agentId: string;
  actionCategory: ActionCategory;
  toolName: string;
  targetResource: string;
  payloadSummary: string;
  policyVersion: number;
  matchedPolicyId: string | null;
  audience?: string;
  operationParamsDigest?: string;
  model?: string;
  tokensInput?: number;
  tokensOutput?: number;
}): Promise<string> {
  return computeCanonicalSha256({
    orgId: input.orgId,
    agentId: input.agentId,
    actionCategory: input.actionCategory,
    toolName: input.toolName,
    targetResource: input.targetResource,
    payloadSummary: input.payloadSummary,
    policyVersion: input.policyVersion,
    matchedPolicyId: input.matchedPolicyId,
    ...(input.audience !== undefined ? { audience: input.audience } : {}),
    ...(input.operationParamsDigest !== undefined
      ? { operationParamsDigest: input.operationParamsDigest }
      : {}),
    ...(input.model !== undefined ? { model: input.model } : {}),
    ...(input.tokensInput !== undefined ? { tokensInput: input.tokensInput } : {}),
    ...(input.tokensOutput !== undefined ? { tokensOutput: input.tokensOutput } : {}),
  });
}

export function redactSensitiveData(input: string): string {
  if (!input) return '';
  return input
    .replace(/-----BEGIN [A-Z0-9 ]+ PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]+ PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]')
    .replace(/snt_live_[a-zA-Z0-9_-]{6,}/g, '[REDACTED_SENTINEL_KEY]')
    .replace(/\bAIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_GOOGLE_API_KEY]')
    .replace(/\b(?:sk|rk)-(?:proj-|live-|test-)?[a-zA-Z0-9_-]{14,}/g, '[REDACTED_API_KEY]')
    .replace(/\bgh[pousr]_[A-Za-z0-9_]{16,}/g, '[REDACTED_GITHUB_TOKEN]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]{12,}=*/gi, '$1[REDACTED_TOKEN]')
    .replace(/((?:api_key|apikey|secret|password|passwd|token|authorization)\s*[:=]\s*["']?)[^\s"',;}]+(["']?)/gi, '$1[REDACTED]$2')
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, '[REDACTED_SSN]')
    .replace(/\b(?:\d[ -]*?){13,16}\b/g, (m) => {
      const digits = m.replace(/\D/g, '');
      return digits.length >= 13 && digits.length <= 16 ? '[REDACTED_PAN]' : m;
    });
}

// Linear two-pointer glob matcher (* and ?) immune to catastrophic regex backtracking
export function matchGlobPattern(pattern: string | undefined, value: string): boolean {
  const cleanPattern = (pattern ?? '').trim().toLowerCase();
  if (!cleanPattern || cleanPattern === '*') return true;
  const text = (value ?? '').trim().toLowerCase();

  let pi = 0;
  let ti = 0;
  let starIdx = -1;
  let matchIdx = 0;

  while (ti < text.length) {
    if (pi < cleanPattern.length && (cleanPattern[pi] === '?' || cleanPattern[pi] === text[ti])) {
      pi += 1;
      ti += 1;
    } else if (pi < cleanPattern.length && cleanPattern[pi] === '*') {
      starIdx = pi;
      matchIdx = ti;
      pi += 1;
    } else if (starIdx !== -1) {
      pi = starIdx + 1;
      matchIdx += 1;
      ti = matchIdx;
    } else {
      return false;
    }
  }

  while (pi < cleanPattern.length && cleanPattern[pi] === '*') {
    pi += 1;
  }
  return pi === cleanPattern.length;
}

export function isWithinUtcWindow(windowSpec: string | undefined, nowMs = Date.now()): boolean {
  const raw = (windowSpec ?? '').trim();
  if (!raw || raw === '*' || raw.toLowerCase() === '24/7') return true;
  const match = raw.match(/^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/);
  if (!match) return false;

  const startHour = Number(match[1]);
  const startMinPart = Number(match[2]);
  const endHour = Number(match[3]);
  const endMinPart = Number(match[4]);
  if (
    !Number.isInteger(startHour) ||
    !Number.isInteger(startMinPart) ||
    !Number.isInteger(endHour) ||
    !Number.isInteger(endMinPart) ||
    startHour < 0 ||
    startHour > 23 ||
    startMinPart < 0 ||
    startMinPart > 59 ||
    endHour < 0 ||
    endHour > 24 ||
    endMinPart < 0 ||
    endMinPart > 59 ||
    (endHour === 24 && endMinPart > 0)
  ) {
    return false;
  }

  const startMin = startHour * 60 + startMinPart;
  const endMin = endHour * 60 + endMinPart;
  const d = new Date(nowMs);
  const currentMin = d.getUTCHours() * 60 + d.getUTCMinutes();
  if (startMin <= endMin) {
    return currentMin >= startMin && currentMin <= endMin;
  }
  return currentMin >= startMin || currentMin <= endMin;
}

export function validateUtcWindowSpec(
  windowSpec: string | undefined
): { ok: true; normalized: string } | { ok: false; error: string } {
  if (windowSpec === undefined) {
    return { ok: true, normalized: '24/7' };
  }
  const raw = windowSpec.trim();
  if (!raw) {
    return {
      ok: false,
      error: 'UTC window cannot be empty. Use "24/7", "*", or HH:MM-HH:MM.',
    };
  }
  if (raw === '*' || raw.toLowerCase() === '24/7') {
    return { ok: true, normalized: raw };
  }
  const match = raw.match(/^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/);
  if (!match) {
    return {
      ok: false,
      error: 'UTC window must be "24/7", "*", or HH:MM-HH:MM (24-hour UTC, e.g. 08:00-18:00).',
    };
  }
  const startHour = Number(match[1]);
  const startMinPart = Number(match[2]);
  const endHour = Number(match[3]);
  const endMinPart = Number(match[4]);
  if (
    !Number.isInteger(startHour) ||
    !Number.isInteger(startMinPart) ||
    !Number.isInteger(endHour) ||
    !Number.isInteger(endMinPart) ||
    startHour < 0 ||
    startHour > 23 ||
    startMinPart < 0 ||
    startMinPart > 59 ||
    endHour < 0 ||
    endHour > 24 ||
    endMinPart < 0 ||
    endMinPart > 59 ||
    (endHour === 24 && endMinPart > 0)
  ) {
    return {
      ok: false,
      error: 'Invalid hour or minute in UTC window. Hours must be 00–23 (or 24:00 end) and minutes 00–59.',
    };
  }
  return { ok: true, normalized: raw };
}

export interface PolicyCandidateTrace {
  policyId: string;
  policyName: string;
  version: number;
  effect: PolicyEffect;
  matched: boolean;
  skipReason?: string;
}

export interface PolicyEvaluationTrace {
  evaluatedAtMs: number;
  totalPoliciesChecked: number;
  candidatePolicies: PolicyCandidateTrace[];
  selectedPolicyId: string | null;
  selectedPolicyName: string | null;
  finalDecision: EventDecision;
  reason: string;
}

export interface GovernanceDecisionResult {
  decision: EventDecision;
  authoritativeDecision: AuthoritativeAuthDecision;
  matchedPolicyId: string | null;
  matchedPolicyName: string | null;
  matchedPolicyVersion?: number;
  requiresApproval: boolean;
  createAlert: boolean;
  enforcementReason: string;
  explanation: DecisionExplanation;
  trace?: PolicyEvaluationTrace;
}

const EFFECT_RANK: Record<PolicyEffect, number> = {
  allow: 1,
  require_approval: 2,
  deny: 3,
};

const FAIL_CLOSED_PROTECTED_CATEGORIES = new Set<ActionCategory>([
  'credential_access',
  'code_exec',
  'system_config',
  'financial_tx',
  'data_export',
  'external_api',
]);

export function checkAgentCapabilityScope(
  agent: Pick<
    AgentRecord,
    | 'name'
    | 'status'
    | 'keyRevoked'
    | 'credentialExpiresAtMs'
    | 'allowedCategories'
    | 'allowedToolPatterns'
    | 'allowedResourcePatterns'
    | 'deniedToolPatterns'
  >,
  ctx: {
    actionCategory: ActionCategory;
    toolName?: string;
    targetResource?: string;
    nowMs?: number;
  }
): { ok: true } | { ok: false; code: string; policyLabel: string; reason: string } {
  const nowMs = ctx.nowMs ?? Date.now();
  if (agent.keyRevoked || agent.status === 'REVOKED') {
    return {
      ok: false,
      code: 'CREDENTIAL_REVOKED',
      policyLabel: 'Credential Revocation Enforcement',
      reason: `Credentials for ${agent.name} have been revoked. Request rejected.`,
    };
  }
  if (agent.credentialExpiresAtMs && agent.credentialExpiresAtMs > 0 && nowMs > agent.credentialExpiresAtMs) {
    return {
      ok: false,
      code: 'CREDENTIAL_EXPIRED',
      policyLabel: 'Credential Expiration Enforcement',
      reason: `Credentials for ${agent.name} expired at ${new Date(agent.credentialExpiresAtMs).toISOString()}. Rotation required.`,
    };
  }
  if (agent.status === 'BLOCKED' || agent.status === 'PAUSED' || agent.status === 'OFFLINE') {
    return {
      ok: false,
      code: 'AGENT_NOT_ACTIVE',
      policyLabel: 'Agent Lifecycle Enforcement Gate',
      reason: `${agent.name} is currently ${agent.status}. Execution requests are blocked.`,
    };
  }
  const toolName = ctx.toolName || '';
  const targetResource = ctx.targetResource || '';
  if (
    toolName &&
    Array.isArray(agent.deniedToolPatterns) &&
    agent.deniedToolPatterns.some((pat) => matchGlobPattern(pat, toolName))
  ) {
    return {
      ok: false,
      code: 'CAPABILITY_EXPLICIT_DENY',
      policyLabel: 'Agent Explicit Tool Deny List',
      reason: `Tool "${toolName}" is explicitly denied on ${agent.name}'s capability profile.`,
    };
  }
  if (
    Array.isArray(agent.allowedCategories) &&
    (agent.allowedCategories.length === 0 || !agent.allowedCategories.includes(ctx.actionCategory))
  ) {
    return {
      ok: false,
      code: 'CAPABILITY_CATEGORY_DENIED',
      policyLabel: 'Least-Privilege Capability Scope',
      reason: `Agent ${agent.name} lacks capability permission for category "${ctx.actionCategory}".`,
    };
  }
  if (
    Array.isArray(agent.allowedToolPatterns) &&
    (agent.allowedToolPatterns.length === 0 ||
      !toolName ||
      !agent.allowedToolPatterns.some((pat) => matchGlobPattern(pat, toolName)))
  ) {
    return {
      ok: false,
      code: 'CAPABILITY_TOOL_SCOPE_EXCEEDED',
      policyLabel: 'Least-Privilege Tool Allowlist',
      reason: `Tool "${toolName || '<empty>'}" is outside ${agent.name}'s allowed tool patterns.`,
    };
  }
  if (
    Array.isArray(agent.allowedResourcePatterns) &&
    (agent.allowedResourcePatterns.length === 0 ||
      !targetResource ||
      !agent.allowedResourcePatterns.some((pat) => matchGlobPattern(pat, targetResource)))
  ) {
    return {
      ok: false,
      code: 'CAPABILITY_RESOURCE_SCOPE_EXCEEDED',
      policyLabel: 'Least-Privilege Resource Scope',
      reason: `Target "${targetResource || '<empty>'}" is outside ${agent.name}'s authorized resource scope.`,
    };
  }
  return { ok: true };
}

export function evaluateGovernanceDecision(params: {
  agent: Pick<AgentRecord, 'id' | 'name' | 'status' | 'keyRevoked' | 'environment'> &
    Partial<
      Pick<
        AgentRecord,
        | 'orgId'
        | 'credentialExpiresAtMs'
        | 'allowedCategories'
        | 'allowedToolPatterns'
        | 'allowedResourcePatterns'
        | 'deniedToolPatterns'
        | 'allowedPermissions'
      >
    >;
  policies: PolicyRecord[];
  orgId?: string;
  actionCategory: ActionCategory;
  toolName?: string;
  targetResource?: string;
  resourceOwnerOrgId?: string;
  requestedPermissions?: string[];
  context?: {
    sourceIp?: string;
    environment?: AgentEnvironment;
    authorizationExpiresAtMs?: number;
  };
  estimatedCostUsd: number;
  risk: RiskEvaluationResult;
  nowMs?: number;
  autoBlockThreshold?: number;
}): GovernanceDecisionResult {
  const {
    agent,
    policies,
    orgId = agent.orgId,
    actionCategory,
    toolName = '',
    targetResource = '',
    resourceOwnerOrgId,
    requestedPermissions = [],
    context,
    estimatedCostUsd,
    risk,
    nowMs = Date.now(),
    autoBlockThreshold,
  } = params;

  const effectiveEnv = context?.environment ?? agent.environment;

  const buildTrace = (
    candidates: PolicyCandidateTrace[],
    selectedPolicy: PolicyRecord | null,
    finalDecision: EventDecision,
    reason: string
  ): PolicyEvaluationTrace => ({
    evaluatedAtMs: nowMs,
    totalPoliciesChecked: policies.length,
    candidatePolicies: candidates,
    selectedPolicyId: selectedPolicy?.id ?? null,
    selectedPolicyName: selectedPolicy?.name ?? null,
    finalDecision,
    reason,
  });

  const toAuthDecision = (d: EventDecision): AuthoritativeAuthDecision =>
    d === 'allowed' ? 'ALLOW' : d === 'pending_approval' ? 'REQUIRE_APPROVAL' : 'DENY';

  const makeExplanation = (opts: {
    legacyDecision: EventDecision;
    summary: string;
    matchedIds: string[];
    failedChecks: string[];
    utcWindowChecked?: string;
  }): DecisionExplanation => ({
    decision: toAuthDecision(opts.legacyDecision),
    legacyDecision: opts.legacyDecision,
    summary: opts.summary,
    organizationId: orgId,
    agentId: agent.id,
    agentStatus: agent.status,
    actionCategory,
    toolName,
    targetResource,
    ...(resourceOwnerOrgId ? { resourceOwnerOrgId } : {}),
    requestedPermissions,
    policyRulesEvaluated: policies.length,
    policyRulesMatched: opts.matchedIds,
    failedChecks: opts.failedChecks,
    contextEvaluated: {
      environment: effectiveEnv,
      ...(context?.sourceIp ? { sourceIp: context.sourceIp } : {}),
      ...(opts.utcWindowChecked ? { utcWindowChecked: opts.utcWindowChecked } : {}),
      ...(context?.authorizationExpiresAtMs ? { ttlExpiresAtMs: context.authorizationExpiresAtMs } : {}),
    },
    riskAssessment: {
      riskScore: risk.riskScore,
      riskLevel: risk.riskLevel,
      reasons: risk.reasons,
    },
  });

  if (context?.authorizationExpiresAtMs && context.authorizationExpiresAtMs > 0 && nowMs > context.authorizationExpiresAtMs) {
    const reason = 'Authorization request TTL has already expired.';
    return {
      decision: 'blocked',
      authoritativeDecision: 'DENY',
      matchedPolicyId: null,
      matchedPolicyName: 'Authorization Expiration Enforcement',
      matchedPolicyVersion: 1,
      requiresApproval: false,
      createAlert: true,
      enforcementReason: reason,
      explanation: makeExplanation({
        legacyDecision: 'blocked',
        summary: reason,
        matchedIds: [],
        failedChecks: ['AUTHORIZATION_EXPIRED'],
      }),
      trace: buildTrace([], null, 'blocked', reason),
    };
  }

  if (resourceOwnerOrgId && orgId && resourceOwnerOrgId.trim() !== orgId.trim()) {
    const reason = `Cross-organization resource access denied: target belongs to "${resourceOwnerOrgId}", caller org is "${orgId}".`;
    return {
      decision: 'blocked',
      authoritativeDecision: 'DENY',
      matchedPolicyId: null,
      matchedPolicyName: 'Cross-Organization Ownership Isolation',
      matchedPolicyVersion: 1,
      requiresApproval: false,
      createAlert: true,
      enforcementReason: reason,
      explanation: makeExplanation({
        legacyDecision: 'blocked',
        summary: reason,
        matchedIds: [],
        failedChecks: ['RESOURCE_OWNERSHIP_MISMATCH'],
      }),
      trace: buildTrace([], null, 'blocked', reason),
    };
  }

  if (
    requestedPermissions.length > 0 &&
    Array.isArray(agent.allowedPermissions)
  ) {
    const unauthorizedPerm = requestedPermissions.find(
      (perm) => !agent.allowedPermissions!.some((pat) => matchGlobPattern(pat, perm))
    );
    if (unauthorizedPerm) {
      const reason = `Agent "${agent.name}" lacks requested permission "${unauthorizedPerm}".`;
      return {
        decision: 'blocked',
        authoritativeDecision: 'DENY',
        matchedPolicyId: null,
        matchedPolicyName: 'Requested Permission Scope Gate',
        matchedPolicyVersion: 1,
        requiresApproval: false,
        createAlert: true,
        enforcementReason: reason,
        explanation: makeExplanation({
          legacyDecision: 'blocked',
          summary: reason,
          matchedIds: [],
          failedChecks: [`PERMISSION_DENIED:${unauthorizedPerm}`],
        }),
        trace: buildTrace([], null, 'blocked', reason),
      };
    }
  }

  const capabilityCheck = checkAgentCapabilityScope(agent, {
    actionCategory,
    toolName,
    targetResource,
    nowMs,
  });
  if (!capabilityCheck.ok) {
    return {
      decision: 'blocked',
      authoritativeDecision: 'DENY',
      matchedPolicyId: null,
      matchedPolicyName: capabilityCheck.policyLabel,
      matchedPolicyVersion: 1,
      requiresApproval: false,
      createAlert: true,
      enforcementReason: capabilityCheck.reason,
      explanation: makeExplanation({
        legacyDecision: 'blocked',
        summary: capabilityCheck.reason,
        matchedIds: [],
        failedChecks: [capabilityCheck.code],
      }),
      trace: buildTrace([], null, 'blocked', capabilityCheck.reason),
    };
  }

  const candidateTraces: PolicyCandidateTrace[] = [];
  const applicable: PolicyRecord[] = [];
  let windowDeniedAllowPolicy: PolicyRecord | null = null;
  let contextDeniedAllowPolicy: { policy: PolicyRecord; detail: string } | null = null;

  for (const p of policies) {
    const ver = p.version ?? 1;
    if (!p.enabled) {
      candidateTraces.push({ policyId: p.id, policyName: p.name, version: ver, effect: p.effect, matched: false, skipReason: 'Disabled' });
      continue;
    }
    if (p.actionCategory !== actionCategory) {
      continue;
    }
    if (p.targetAgentId !== agent.id && p.targetAgentId !== 'all') {
      candidateTraces.push({ policyId: p.id, policyName: p.name, version: ver, effect: p.effect, matched: false, skipReason: 'Different target agent' });
      continue;
    }
    if (p.toolPattern && p.toolPattern.trim() !== '*' && (!toolName || !matchGlobPattern(p.toolPattern, toolName))) {
      candidateTraces.push({ policyId: p.id, policyName: p.name, version: ver, effect: p.effect, matched: false, skipReason: `Tool "${toolName}" did not match "${p.toolPattern}"` });
      continue;
    }
    if (p.resourcePattern && p.resourcePattern.trim() !== '*' && (!targetResource || !matchGlobPattern(p.resourcePattern, targetResource))) {
      candidateTraces.push({ policyId: p.id, policyName: p.name, version: ver, effect: p.effect, matched: false, skipReason: `Resource "${targetResource}" did not match "${p.resourcePattern}"` });
      continue;
    }
    if (Array.isArray(p.allowedEnvironments) && p.allowedEnvironments.length > 0 && !p.allowedEnvironments.includes(effectiveEnv)) {
      const detail = `Environment "${effectiveEnv}" is outside permitted policy environments (${p.allowedEnvironments.join(', ')})`;
      if (p.effect === 'allow') {
        contextDeniedAllowPolicy = contextDeniedAllowPolicy ?? { policy: p, detail };
      }
      candidateTraces.push({ policyId: p.id, policyName: p.name, version: ver, effect: p.effect, matched: false, skipReason: detail });
      continue;
    }
    if (Array.isArray(p.allowedIpPrefixes) && p.allowedIpPrefixes.length > 0) {
      const srcIp = (context?.sourceIp || '').trim();
      const ipMatched = Boolean(srcIp && p.allowedIpPrefixes.some((pref) => srcIp.startsWith(pref) || matchGlobPattern(pref, srcIp)));
      if (!ipMatched) {
        const detail = `Source IP "${srcIp || 'unknown'}" is outside policy network restriction (${p.allowedIpPrefixes.join(', ')})`;
        if (p.effect === 'allow') {
          contextDeniedAllowPolicy = contextDeniedAllowPolicy ?? { policy: p, detail };
        }
        candidateTraces.push({ policyId: p.id, policyName: p.name, version: ver, effect: p.effect, matched: false, skipReason: detail });
        continue;
      }
    }
    if (Array.isArray(p.requiredPermissions) && p.requiredPermissions.length > 0) {
      const grantedSet = Array.isArray(agent.allowedPermissions) ? agent.allowedPermissions : null;
      const missingPerm = p.requiredPermissions.find((reqPerm) => {
        const hasRequested =
          requestedPermissions.length === 0 || requestedPermissions.some((rp) => matchGlobPattern(reqPerm, rp) || rp === reqPerm);
        const hasGranted = !grantedSet || grantedSet.some((gp) => matchGlobPattern(gp, reqPerm));
        return !hasRequested || !hasGranted;
      });
      if (missingPerm) {
        const detail = `Required permission "${missingPerm}" is missing or not granted`;
        if (p.effect === 'allow') {
          contextDeniedAllowPolicy = contextDeniedAllowPolicy ?? { policy: p, detail };
        }
        candidateTraces.push({ policyId: p.id, policyName: p.name, version: ver, effect: p.effect, matched: false, skipReason: detail });
        continue;
      }
    }
    if (p.allowedHoursUtc && !isWithinUtcWindow(p.allowedHoursUtc, nowMs)) {
      if (p.effect === 'allow') {
        windowDeniedAllowPolicy = windowDeniedAllowPolicy ?? p;
        candidateTraces.push({ policyId: p.id, policyName: p.name, version: ver, effect: p.effect, matched: false, skipReason: `Outside allowed UTC window (${p.allowedHoursUtc})` });
        continue;
      }
    }
    candidateTraces.push({ policyId: p.id, policyName: p.name, version: ver, effect: p.effect, matched: true });
    applicable.push(p);
  }

  // Applicable explicit deny rules (org-wide or agent-specific) can never be bypassed by an agent allow rule
  const applicableDenies = applicable.filter((p) => p.effect === 'deny');
  const agentSpecific = applicable.filter((p) => p.targetAgentId === agent.id);
  const pool =
    applicableDenies.length > 0
      ? applicableDenies
      : agentSpecific.length > 0
        ? agentSpecific
        : applicable;
  pool.sort((a, b) => EFFECT_RANK[b.effect] - EFFECT_RANK[a.effect]);
  const primaryPolicy = pool[0] ?? null;
  const matchedPolicyNames = applicable.map((p) => `${p.name} (v${p.version ?? 1})`);

  if (primaryPolicy) {
    const pVer = primaryPolicy.version ?? 1;
    if (primaryPolicy.effect === 'deny') {
      const reason = `Blocked by policy "${primaryPolicy.name}" (${actionCategory} denied).`;
      return {
        decision: 'blocked',
        authoritativeDecision: 'DENY',
        matchedPolicyId: primaryPolicy.id,
        matchedPolicyName: primaryPolicy.name,
        matchedPolicyVersion: pVer,
        requiresApproval: false,
        createAlert: true,
        enforcementReason: reason,
        explanation: makeExplanation({
          legacyDecision: 'blocked',
          summary: reason,
          matchedIds: matchedPolicyNames,
          failedChecks: [`POLICY_DENY:${primaryPolicy.id}`],
          utcWindowChecked: primaryPolicy.allowedHoursUtc,
        }),
        trace: buildTrace(candidateTraces, primaryPolicy, 'blocked', reason),
      };
    }

    if (primaryPolicy.maxCostPerCallUsd > 0 && estimatedCostUsd > primaryPolicy.maxCostPerCallUsd) {
      const reason = `Call cost ($${estimatedCostUsd.toFixed(4)}) exceeds policy cap ($${primaryPolicy.maxCostPerCallUsd.toFixed(2)}). Held for human approval.`;
      return {
        decision: 'pending_approval',
        authoritativeDecision: 'REQUIRE_APPROVAL',
        matchedPolicyId: primaryPolicy.id,
        matchedPolicyName: primaryPolicy.name,
        matchedPolicyVersion: pVer,
        requiresApproval: true,
        createAlert: true,
        enforcementReason: reason,
        explanation: makeExplanation({
          legacyDecision: 'pending_approval',
          summary: reason,
          matchedIds: matchedPolicyNames,
          failedChecks: ['COST_CAP_EXCEEDED'],
          utcWindowChecked: primaryPolicy.allowedHoursUtc,
        }),
        trace: buildTrace(candidateTraces, primaryPolicy, 'pending_approval', reason),
      };
    }

    if (primaryPolicy.effect === 'require_approval') {
      const reason = `Policy "${primaryPolicy.name}" requires administrator authorization before execution.`;
      return {
        decision: 'pending_approval',
        authoritativeDecision: 'REQUIRE_APPROVAL',
        matchedPolicyId: primaryPolicy.id,
        matchedPolicyName: primaryPolicy.name,
        matchedPolicyVersion: pVer,
        requiresApproval: true,
        createAlert: risk.riskLevel === 'HIGH' || risk.riskLevel === 'CRITICAL',
        enforcementReason: reason,
        explanation: makeExplanation({
          legacyDecision: 'pending_approval',
          summary: reason,
          matchedIds: matchedPolicyNames,
          failedChecks: ['HUMAN_APPROVAL_REQUIRED'],
          utcWindowChecked: primaryPolicy.allowedHoursUtc,
        }),
        trace: buildTrace(candidateTraces, primaryPolicy, 'pending_approval', reason),
      };
    }
  } else if (windowDeniedAllowPolicy) {
    // Fail closed if an allow policy failed its UTC execution window check
    const reason = `Blocked by policy "${windowDeniedAllowPolicy.name}": outside permitted UTC window (${windowDeniedAllowPolicy.allowedHoursUtc}).`;
    return {
      decision: 'blocked',
      authoritativeDecision: 'DENY',
      matchedPolicyId: windowDeniedAllowPolicy.id,
      matchedPolicyName: windowDeniedAllowPolicy.name,
      matchedPolicyVersion: windowDeniedAllowPolicy.version ?? 1,
      requiresApproval: false,
      createAlert: true,
      enforcementReason: reason,
      explanation: makeExplanation({
        legacyDecision: 'blocked',
        summary: reason,
        matchedIds: [],
        failedChecks: ['OUTSIDE_UTC_WINDOW'],
        utcWindowChecked: windowDeniedAllowPolicy.allowedHoursUtc,
      }),
      trace: buildTrace(candidateTraces, windowDeniedAllowPolicy, 'blocked', reason),
    };
  } else if (contextDeniedAllowPolicy) {
    const reason = `Blocked by policy "${contextDeniedAllowPolicy.policy.name}": ${contextDeniedAllowPolicy.detail}.`;
    return {
      decision: 'blocked',
      authoritativeDecision: 'DENY',
      matchedPolicyId: contextDeniedAllowPolicy.policy.id,
      matchedPolicyName: contextDeniedAllowPolicy.policy.name,
      matchedPolicyVersion: contextDeniedAllowPolicy.policy.version ?? 1,
      requiresApproval: false,
      createAlert: true,
      enforcementReason: reason,
      explanation: makeExplanation({
        legacyDecision: 'blocked',
        summary: reason,
        matchedIds: [],
        failedChecks: ['CONTEXT_RESTRICTION_VIOLATION'],
      }),
      trace: buildTrace(candidateTraces, contextDeniedAllowPolicy.policy, 'blocked', reason),
    };
  } else if (FAIL_CLOSED_PROTECTED_CATEGORIES.has(actionCategory)) {
    // Fail closed when no explicit policy authorizes a sensitive/mutating category
    const reason = `Fail-closed zero-trust gate: no active policy permits protected category "${actionCategory}".`;
    return {
      decision: 'blocked',
      authoritativeDecision: 'DENY',
      matchedPolicyId: null,
      matchedPolicyName: 'Fail-Closed Protected Category Gate',
      matchedPolicyVersion: 1,
      requiresApproval: false,
      createAlert: true,
      enforcementReason: reason,
      explanation: makeExplanation({
        legacyDecision: 'blocked',
        summary: reason,
        matchedIds: [],
        failedChecks: ['NO_MATCHING_ALLOW_POLICY'],
      }),
      trace: buildTrace(candidateTraces, null, 'blocked', reason),
    };
  }

  if (
    typeof autoBlockThreshold === 'number' &&
    autoBlockThreshold >= 50 &&
    autoBlockThreshold < 100 &&
    risk.riskScore >= autoBlockThreshold
  ) {
    const reason = `Risk score (${risk.riskScore}/100) exceeded organization auto-block threshold (${autoBlockThreshold}/100).`;
    return {
      decision: 'blocked',
      authoritativeDecision: 'DENY',
      matchedPolicyId: null,
      matchedPolicyName: 'Automated Critical Risk Containment',
      matchedPolicyVersion: primaryPolicy?.version ?? 1,
      requiresApproval: false,
      createAlert: true,
      enforcementReason: reason,
      explanation: makeExplanation({
        legacyDecision: 'blocked',
        summary: reason,
        matchedIds: matchedPolicyNames,
        failedChecks: ['RISK_AUTO_BLOCK_THRESHOLD_EXCEEDED'],
      }),
      trace: buildTrace(candidateTraces, null, 'blocked', reason),
    };
  }

  if (risk.riskLevel === 'CRITICAL') {
    const reason = `Critical risk score (${risk.riskScore}/100) triggered mandatory human approval gate.`;
    return {
      decision: 'pending_approval',
      authoritativeDecision: 'REQUIRE_APPROVAL',
      matchedPolicyId: primaryPolicy?.id ?? null,
      matchedPolicyName: primaryPolicy?.name ?? 'Zero-Trust Critical Risk Gate',
      matchedPolicyVersion: primaryPolicy?.version ?? 1,
      requiresApproval: true,
      createAlert: true,
      enforcementReason: reason,
      explanation: makeExplanation({
        legacyDecision: 'pending_approval',
        summary: reason,
        matchedIds: matchedPolicyNames,
        failedChecks: ['CRITICAL_RISK_APPROVAL_GATE'],
      }),
      trace: buildTrace(candidateTraces, primaryPolicy, 'pending_approval', reason),
    };
  }

  const reason = primaryPolicy
    ? `Permitted under policy "${primaryPolicy.name}".`
    : 'Permitted under default read/low-risk baseline policy.';
  return {
    decision: 'allowed',
    authoritativeDecision: 'ALLOW',
    matchedPolicyId: primaryPolicy?.id ?? null,
    matchedPolicyName: primaryPolicy?.name ?? null,
    matchedPolicyVersion: primaryPolicy?.version ?? 1,
    requiresApproval: false,
    createAlert: risk.riskLevel === 'HIGH',
    enforcementReason: reason,
    explanation: makeExplanation({
      legacyDecision: 'allowed',
      summary: reason,
      matchedIds: matchedPolicyNames,
      failedChecks: [],
      utcWindowChecked: primaryPolicy?.allowedHoursUtc,
    }),
    trace: buildTrace(candidateTraces, primaryPolicy, 'allowed', reason),
  };
}

export interface AgentBehaviorBaseline {
  agentId: string;
  sampleCount: number;
  knownTools: string[];
  knownCategories: ActionCategory[];
  avgCostUsd: number;
  maxObservedCostUsd: number;
  recentCategories: ActionCategory[];
  violationCount: number;
  lastUpdatedMs: number;
}

export interface RiskExplainabilityReport {
  whatHappened: string;
  whyRisky: string[];
  whichPolicyTriggered: string;
  recommendedAction: string;
  autoEnforced: boolean;
}

export interface BehavioralRiskResult extends RiskEvaluationResult {
  behavioralSignals: string[];
  explainability: RiskExplainabilityReport;
}

export function createEmptyBaseline(agentId: string, nowMs = Date.now()): AgentBehaviorBaseline {
  return {
    agentId,
    sampleCount: 0,
    knownTools: [],
    knownCategories: [],
    avgCostUsd: 0,
    maxObservedCostUsd: 0,
    recentCategories: [],
    violationCount: 0,
    lastUpdatedMs: nowMs,
  };
}

export function updateAgentBaseline(
  prev: AgentBehaviorBaseline | undefined,
  event: {
    agentId: string;
    toolName: string;
    actionCategory: ActionCategory;
    estimatedCostUsd: number;
    wasViolation?: boolean;
    nowMs?: number;
  }
): AgentBehaviorBaseline {
  const nowMs = event.nowMs ?? Date.now();
  const base = prev ?? createEmptyBaseline(event.agentId, nowMs);
  const nextCount = base.sampleCount + 1;
  const nextAvgCost =
    base.sampleCount === 0
      ? event.estimatedCostUsd
      : (base.avgCostUsd * base.sampleCount + event.estimatedCostUsd) / nextCount;

  const knownTools = base.knownTools.includes(event.toolName)
    ? base.knownTools
    : [...base.knownTools, event.toolName].slice(-40);
  const knownCategories = base.knownCategories.includes(event.actionCategory)
    ? base.knownCategories
    : [...base.knownCategories, event.actionCategory];
  const recentCategories = [...base.recentCategories, event.actionCategory].slice(-6);

  return {
    agentId: event.agentId,
    sampleCount: nextCount,
    knownTools,
    knownCategories,
    avgCostUsd: Number(nextAvgCost.toFixed(6)),
    maxObservedCostUsd: Math.max(base.maxObservedCostUsd, event.estimatedCostUsd),
    recentCategories,
    violationCount: base.violationCount + (event.wasViolation ? 1 : 0),
    lastUpdatedMs: nowMs,
  };
}

export function evaluateBehavioralRisk(
  input: RiskEvaluationInput & { baseline?: AgentBehaviorBaseline }
): BehavioralRiskResult {
  const baseRisk = evaluateEventRisk(input);
  const behavioralSignals: string[] = [];
  let bonusScore = 0;

  const baseline = input.baseline;
  if (baseline && baseline.sampleCount >= 4) {
    if (!baseline.knownTools.includes(input.toolName)) {
      bonusScore += 14;
      behavioralSignals.push(`Deviation from agent baseline: unseen tool "${input.toolName}"`);
    }
    if (baseline.avgCostUsd > 0 && input.estimatedCostUsd > Math.max(0.15, baseline.avgCostUsd * 4)) {
      bonusScore += 16;
      behavioralSignals.push(
        `Cost deviation: $${input.estimatedCostUsd.toFixed(4)} vs baseline mean $${baseline.avgCostUsd.toFixed(4)}`
      );
    }
  }

  if (baseline) {
    const seq = [...baseline.recentCategories, input.actionCategory];
    const seqStr = seq.slice(-3).join('->');
    if (
      seqStr.includes('data_read->data_export->external_api') ||
      seqStr.includes('data_read->data_export')
    ) {
      bonusScore += 22;
      behavioralSignals.push('Suspicious action sequence detected: data read followed by export/external transfer');
    }
    if (seqStr.includes('credential_access->code_exec') || seqStr.includes('credential_access->external_api')) {
      bonusScore += 28;
      behavioralSignals.push('Privileged escalation sequence detected: credential access preceding execution/egress');
    }
    if (baseline.violationCount >= 2) {
      bonusScore += 18;
      behavioralSignals.push(`Repeated permission violations observed (${baseline.violationCount} prior blocks)`);
    }
  }

  const combinedReasons = Array.from(
    new Set([
      ...behavioralSignals,
      ...baseRisk.reasons.filter((r) => !r.startsWith('Routine operation') || behavioralSignals.length === 0),
    ])
  ).slice(0, 10);

  const riskScore = Math.max(0, Math.min(100, baseRisk.riskScore + bonusScore));
  let riskLevel: RiskLevel = 'LOW';
  let recommendedResponse = baseRisk.recommendedResponse;
  if (riskScore >= 80) {
    riskLevel = 'CRITICAL';
    recommendedResponse =
      'Block or hold operation immediately, audit agent credentials, and escalate to Security Admin.';
  } else if (riskScore >= 55) {
    riskLevel = 'HIGH';
    recommendedResponse =
      'Require explicit human approval before execution and verify target resource scope.';
  } else if (riskScore >= 28) {
    riskLevel = 'MEDIUM';
    recommendedResponse = 'Log supporting context and monitor for repeated escalation attempts.';
  }

  return {
    riskScore,
    riskLevel,
    reasons: combinedReasons,
    recommendedResponse,
    behavioralSignals,
    explainability: {
      whatHappened: `${input.toolName} targeting ${redactSensitiveData(input.targetResource)} (${input.actionCategory})`,
      whyRisky: combinedReasons,
      whichPolicyTriggered: 'Evaluated after risk scoring against active governance policy set',
      recommendedAction: recommendedResponse,
      autoEnforced: false,
    },
  };
}

export interface PolicySimulationInput {
  agent: Pick<AgentRecord, 'id' | 'name' | 'status' | 'keyRevoked' | 'environment' | 'riskScore'> &
    Partial<Pick<AgentRecord, 'orgId' | 'allowedPermissions'>>;
  policies: PolicyRecord[];
  orgId?: string;
  baseline?: AgentBehaviorBaseline;
  actionCategory: ActionCategory;
  toolName: string;
  targetResource: string;
  resourceOwnerOrgId?: string;
  requestedPermissions?: string[];
  context?: {
    sourceIp?: string;
    environment?: AgentEnvironment;
    authorizationExpiresAtMs?: number;
  };
  payloadSummary: string;
  estimatedCostUsd: number;
  nowMs?: number;
  autoBlockThreshold?: number;
}

export interface PolicySimulationResult {
  risk: BehavioralRiskResult;
  governance: GovernanceDecisionResult;
  explainability: RiskExplainabilityReport;
}

export function simulatePolicyScenario(input: PolicySimulationInput): PolicySimulationResult {
  const risk = evaluateBehavioralRisk({
    agent: input.agent,
    actionCategory: input.actionCategory,
    eventType: 'permission_request',
    toolName: input.toolName,
    targetResource: input.targetResource,
    payloadSummary: redactSensitiveData(input.payloadSummary),
    estimatedCostUsd: input.estimatedCostUsd,
    baseline: input.baseline,
  });

  const governance = evaluateGovernanceDecision({
    agent: input.agent,
    policies: input.policies,
    orgId: input.orgId,
    actionCategory: input.actionCategory,
    toolName: input.toolName,
    targetResource: input.targetResource,
    resourceOwnerOrgId: input.resourceOwnerOrgId,
    requestedPermissions: input.requestedPermissions,
    context: input.context,
    estimatedCostUsd: input.estimatedCostUsd,
    risk,
    nowMs: input.nowMs,
    autoBlockThreshold: input.autoBlockThreshold,
  });

  const explainability: RiskExplainabilityReport = {
    whatHappened: risk.explainability.whatHappened,
    whyRisky: risk.reasons,
    whichPolicyTriggered: governance.matchedPolicyName || 'Default Baseline Policy',
    recommendedAction: risk.recommendedResponse,
    autoEnforced: governance.decision !== 'allowed',
  };

  return {
    risk: { ...risk, explainability },
    governance,
    explainability,
  };
}

export function expireStaleApprovals(
  approvals: ApprovalRequestRecord[],
  nowMs = Date.now()
): ApprovalRequestRecord[] {
  return approvals.map((apr) => {
    if (apr.status === 'pending' && apr.expiresAtMs > 0 && nowMs > apr.expiresAtMs) {
      return {
        ...apr,
        status: 'expired',
        executionOutcome: 'denied',
        decisionNote: apr.decisionNote || 'Approval window expired prior to administrator action.',
        updatedAtMs: nowMs,
      };
    }
    return apr;
  });
}

export function canExecuteApprovedRequest(
  approval: ApprovalRequestRecord,
  agent: Pick<AgentRecord, 'status' | 'keyRevoked' | 'credentialExpiresAtMs'>,
  nowMs = Date.now()
): { ok: true } | { ok: false; reason: string } {
  if (approval.status !== 'approved') {
    return { ok: false, reason: `Approval is ${approval.status}; only approved requests may execute.` };
  }
  if (approval.expiresAtMs > 0 && nowMs > approval.expiresAtMs) {
    return { ok: false, reason: 'Approval authorization has expired.' };
  }
  if (approval.executionOutcome === 'executed') {
    return { ok: false, reason: 'Approval request has already been executed (replay prevented).' };
  }
  if (agent.keyRevoked || agent.status !== 'ACTIVE') {
    return {
      ok: false,
      reason: `Target agent is ${agent.keyRevoked ? 'REVOKED' : agent.status}; execution blocked.`,
    };
  }
  if (agent.credentialExpiresAtMs && agent.credentialExpiresAtMs > 0 && nowMs > agent.credentialExpiresAtMs) {
    return {
      ok: false,
      reason: 'Agent credential has expired prior to execution.',
    };
  }
  return { ok: true };
}

export class SlidingWindowRateLimiter {
  private readonly windowMs: number;
  private readonly maxRequests: number;
  private readonly hits: Map<string, number[]> = new Map();

  constructor(maxRequests: number, windowMs = 60_000) {
    this.maxRequests = Math.max(1, maxRequests);
    this.windowMs = Math.max(1000, windowMs);
  }

  check(
    key: string,
    nowMs = Date.now(),
    limitOverride?: number
  ): {
    allowed: boolean;
    currentCount: number;
    remaining: number;
    retryAfterSec: number;
  } {
    const limit = Math.max(1, limitOverride ?? this.maxRequests);
    const cutoff = nowMs - this.windowMs;
    const prev = (this.hits.get(key) ?? []).filter((ts) => ts > cutoff);

    if (prev.length >= limit) {
      this.hits.set(key, prev);
      const oldest = prev[0] ?? nowMs;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - nowMs) / 1000));
      return {
        allowed: false,
        currentCount: prev.length,
        remaining: 0,
        retryAfterSec,
      };
    }

    prev.push(nowMs);
    this.hits.set(key, prev);
    return {
      allowed: true,
      currentCount: prev.length,
      remaining: Math.max(0, limit - prev.length),
      retryAfterSec: 0,
    };
  }

  countInWindow(key: string, nowMs = Date.now()): number {
    const cutoff = nowMs - this.windowMs;
    return (this.hits.get(key) ?? []).filter((ts) => ts > cutoff).length;
  }

  resetKey(key: string): void {
    this.hits.delete(key);
  }
}

export class DuplicateEventGuard {
  private readonly ttlMs: number;
  private readonly seen: Map<string, number> = new Map();

  constructor(ttlMs = 3_600_000) {
    this.ttlMs = Math.max(1000, ttlMs);
  }

  registerIfUnique(dedupeKey: string, nowMs = Date.now()): boolean {
    for (const [k, ts] of this.seen.entries()) {
      if (nowMs - ts > this.ttlMs) {
        this.seen.delete(k);
      }
    }
    if (this.seen.has(dedupeKey)) {
      return false;
    }
    this.seen.set(dedupeKey, nowMs);
    return true;
  }

  exportEntries(nowMs = Date.now()): Array<[string, number]> {
    const out: Array<[string, number]> = [];
    for (const [k, ts] of this.seen.entries()) {
      if (nowMs - ts <= this.ttlMs) {
        out.push([k, ts]);
      } else {
        this.seen.delete(k);
      }
    }
    return out.slice(-5000);
  }

  importEntries(entries: Array<[string, number]>, nowMs = Date.now()): void {
    for (const [k, ts] of entries) {
      if (typeof k === 'string' && typeof ts === 'number' && nowMs - ts <= this.ttlMs) {
        this.seen.set(k, ts);
      }
    }
  }

  size(): number {
    return this.seen.size;
  }
}

export async function computeAuditEntryHash(
  prevHash: string,
  entry: Omit<AuditLogRecord, 'entryHash' | 'prevHash'>,
  versionOverride?: 1 | 2
): Promise<string> {
  const version = versionOverride ?? entry.canonicalVersion ?? 1;
  if (version === 2) {
    return computeCanonicalSha256({
      v: 2,
      prevHash,
      id: entry.id,
      orgId: entry.orgId,
      ownerUid: entry.ownerUid,
      actorUid: entry.actorUid,
      actorEmail: entry.actorEmail,
      action: entry.action,
      targetType: entry.targetType,
      targetId: entry.targetId,
      severity: entry.severity,
      summary: entry.summary,
      correlationId: entry.correlationId,
      policyVersion: entry.policyVersion,
      executionId: entry.executionId,
      requestDigest: entry.requestDigest,
      resultDigest: entry.resultDigest,
      executionReceipt: entry.executionReceipt,
      createdAtMs: entry.createdAtMs,
    });
  }
  const canonical = `${prevHash}|${entry.id}|${entry.orgId}|${entry.actorUid}|${entry.action}|${entry.targetType}|${entry.targetId}|${entry.createdAtMs}|${entry.summary}`;
  const encoded = new TextEncoder().encode(canonical);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export interface ChainVerificationResult {
  valid: boolean;
  checkedCount: number;
  validLinks: number;
  macVerifiedCount?: number;
  brokenLinks: Array<{ index: number; logId: string; reason: string }>;
  genesisHash: string;
  headHash: string;
  verifiedAtMs: number;
}

export async function verifyAuditChainIntegrity(
  logs: AuditLogRecord[],
  opts?: { requireGenesis?: boolean }
): Promise<ChainVerificationResult> {
  const verifiedAtMs = Date.now();
  if (logs.length === 0) {
    return {
      valid: true,
      checkedCount: 0,
      validLinks: 0,
      brokenLinks: [],
      genesisHash: '0'.repeat(64),
      headHash: '0'.repeat(64),
      verifiedAtMs,
    };
  }

  const ordered = [...logs].sort((a, b) => a.createdAtMs - b.createdAtMs);
  const brokenLinks: Array<{ index: number; logId: string; reason: string }> = [];
  const seenIds = new Set<string>();
  let validLinks = 0;

  for (let i = 0; i < ordered.length; i += 1) {
    const item = ordered[i];
    if (seenIds.has(item.id)) {
      brokenLinks.push({ index: i, logId: item.id, reason: `Duplicate audit log ID "${item.id}"` });
      continue;
    }
    seenIds.add(item.id);

    if (!item.entryHash) {
      brokenLinks.push({ index: i, logId: item.id, reason: 'Missing entryHash digest' });
      continue;
    }

    const prevHash = item.prevHash ?? '0'.repeat(64);
    if (i === 0 && opts?.requireGenesis === true && prevHash !== '0'.repeat(64)) {
      brokenLinks.push({
        index: 0,
        logId: item.id,
        reason: 'Chain genesis prevHash mismatch (possible prefix truncation)',
      });
      continue;
    }
    if (i > 0) {
      const prior = ordered[i - 1];
      if (!prior.entryHash || prevHash !== prior.entryHash) {
        brokenLinks.push({
          index: i,
          logId: item.id,
          reason: `prevHash mismatch (expected ${(prior.entryHash || '<missing>').slice(0, 12)}…, got ${prevHash.slice(0, 12)}…)`,
        });
        continue;
      }
    }

    const expectedHash = await computeAuditEntryHash(
      prevHash,
      {
        id: item.id,
        orgId: item.orgId,
        ownerUid: item.ownerUid,
        actorUid: item.actorUid,
        actorEmail: item.actorEmail,
        action: item.action,
        targetType: item.targetType,
        targetId: item.targetId,
        severity: item.severity,
        summary: item.summary,
        canonicalVersion: item.canonicalVersion,
        correlationId: item.correlationId,
        policyVersion: item.policyVersion,
        executionId: item.executionId,
        requestDigest: item.requestDigest,
        resultDigest: item.resultDigest,
        executionReceipt: item.executionReceipt,
        createdAtMs: item.createdAtMs,
      },
      item.canonicalVersion === 2 ? 2 : 1
    );

    if (expectedHash !== item.entryHash) {
      brokenLinks.push({
        index: i,
        logId: item.id,
        reason: `Tampered payload or hash mismatch (expected ${expectedHash.slice(0, 12)}…, stored ${item.entryHash.slice(0, 12)}…)`,
      });
      continue;
    }
    validLinks += 1;
  }

  return {
    valid: brokenLinks.length === 0,
    checkedCount: ordered.length,
    validLinks,
    brokenLinks,
    genesisHash: ordered[0]?.prevHash || '0'.repeat(64),
    headHash: ordered[ordered.length - 1]?.entryHash || '',
    verifiedAtMs,
  };
}

export function sanitizeCsvCell(value: unknown): string {
  const raw = String(value ?? '');
  const formulaSafe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  const escaped = formulaSafe.replace(/"/g, '""');
  return `"${escaped}"`;
}

export function buildAuditCsv(logs: AuditLogRecord[]): string {
  const header = [
    'Timestamp (ISO)',
    'Severity',
    'Actor Email',
    'Action',
    'Target Type',
    'Target ID',
    'Summary',
    'Integrity Hash',
  ]
    .map(sanitizeCsvCell)
    .join(',');
  const rows = logs.map((log) =>
    [
      new Date(log.createdAtMs).toISOString(),
      log.severity,
      log.actorEmail,
      log.action,
      log.targetType,
      log.targetId,
      log.summary,
      log.entryHash || '',
    ]
      .map(sanitizeCsvCell)
      .join(',')
  );
  return [header, ...rows].join('\n');
}

export interface AgentCostSummary {
  agentId: string;
  agentName: string;
  model: string;
  project: string;
  requestCount: number;
  totalTokens: number;
  totalCostUsd: number;
  avgCostPerCallUsd: number;
  avgLatencyMs: number;
  failureRatePct: number;
  isCostAnomaly: boolean;
}

export function summarizeCostsByAgent(
  agents: AgentRecord[],
  events: ActivityEventRecord[]
): AgentCostSummary[] {
  const map = new Map<
    string,
    AgentCostSummary & { totalLatencyMs: number; failedCount: number }
  >();

  for (const agent of agents) {
    map.set(agent.id, {
      agentId: agent.id,
      agentName: agent.name,
      model: agent.model,
      project: agent.project,
      requestCount: 0,
      totalTokens: 0,
      totalCostUsd: 0,
      avgCostPerCallUsd: 0,
      avgLatencyMs: agent.avgLatencyMs,
      failureRatePct: 0,
      isCostAnomaly: false,
      totalLatencyMs: 0,
      failedCount: 0,
    });
  }

  for (const evt of events) {
    const existing = map.get(evt.agentId) ?? {
      agentId: evt.agentId,
      agentName: evt.agentName,
      model: evt.model,
      project: 'Unassigned',
      requestCount: 0,
      totalTokens: 0,
      totalCostUsd: 0,
      avgCostPerCallUsd: 0,
      avgLatencyMs: 0,
      failureRatePct: 0,
      isCostAnomaly: false,
      totalLatencyMs: 0,
      failedCount: 0,
    };
    existing.requestCount += 1;
    existing.totalTokens += evt.tokensInput + evt.tokensOutput;
    existing.totalCostUsd = Number((existing.totalCostUsd + evt.estimatedCostUsd).toFixed(6));
    existing.totalLatencyMs += evt.latencyMs;
    if (evt.eventType === 'error' || evt.decision === 'blocked') {
      existing.failedCount += 1;
    }
    map.set(evt.agentId, existing);
  }

  const summaries = Array.from(map.values());
  const activeCosts = summaries.map((s) => s.totalCostUsd).filter((c) => c > 0);
  const meanCost =
    activeCosts.length > 0 ? activeCosts.reduce((a, b) => a + b, 0) / activeCosts.length : 0;

  return summaries
    .map(({ totalLatencyMs, failedCount, ...item }) => {
      const avgCostPerCallUsd =
        item.requestCount > 0 ? Number((item.totalCostUsd / item.requestCount).toFixed(6)) : 0;
      const avgLatencyMs =
        item.requestCount > 0 ? Math.round(totalLatencyMs / item.requestCount) : item.avgLatencyMs;
      const failureRatePct =
        item.requestCount > 0 ? Number(((failedCount / item.requestCount) * 100).toFixed(1)) : 0;
      const isCostAnomaly =
        item.totalCostUsd > 0 &&
        (item.totalCostUsd > Math.max(5, meanCost * 2.1) || avgCostPerCallUsd > 0.75);
      return {
        ...item,
        avgCostPerCallUsd,
        avgLatencyMs,
        failureRatePct,
        isCostAnomaly,
      };
    })
    .sort((a, b) => b.totalCostUsd - a.totalCostUsd);
}

export function buildCostCsv(summaries: AgentCostSummary[]): string {
  const header = [
    'Agent ID',
    'Agent Name',
    'Project',
    'Primary Model',
    'Requests',
    'Total Tokens',
    'Avg Latency (ms)',
    'Failure Rate (%)',
    'Estimated Cost (USD)',
    'Avg Cost / Call (USD)',
    'Cost Anomaly',
  ]
    .map(sanitizeCsvCell)
    .join(',');
  const rows = summaries.map((s) =>
    [
      s.agentId,
      s.agentName,
      s.project,
      s.model,
      s.requestCount,
      s.totalTokens,
      s.avgLatencyMs,
      s.failureRatePct.toFixed(1),
      s.totalCostUsd.toFixed(6),
      s.avgCostPerCallUsd.toFixed(6),
      s.isCostAnomaly ? 'YES' : 'NO',
    ]
      .map(sanitizeCsvCell)
      .join(',')
  );
  return [header, ...rows].join('\n');
}

export type CapabilityTokenLifecycleState = 'none' | 'active' | 'consumed' | 'revoked' | 'expired';

export type SanitizedProtectedExecutionRecord = Omit<ProtectedExecutionRecord, 'capabilityToken'> & {
  capabilityState: CapabilityTokenLifecycleState;
  capabilityIssued: boolean;
};

export interface ExecutionSummaryCounts {
  total: number;
  activeCapabilities: number;
  consumedCapabilities: number;
  revokedCapabilities?: number;
  expiredCapabilities: number;
  pendingApproval: number;
  approvedReady: number;
  executing: number;
  completed: number;
  rejectedOrDenied: number;
  failedOrCancelledOrExpired: number;
}

export function deriveCapabilityLifecycleState(
  exec: Pick<
    ProtectedExecutionRecord,
    | 'capabilityJti'
    | 'capabilityToken'
    | 'capabilityConsumedAtMs'
    | 'capabilityRevokedAtMs'
    | 'expiresAtMs'
    | 'state'
  >,
  nowMs = Date.now()
): CapabilityTokenLifecycleState {
  if (!exec.capabilityJti && !exec.capabilityToken) {
    return 'none';
  }
  if (typeof exec.capabilityRevokedAtMs === 'number' && exec.capabilityRevokedAtMs > 0) {
    return 'revoked';
  }
  if (typeof exec.capabilityConsumedAtMs === 'number' && exec.capabilityConsumedAtMs > 0) {
    return 'consumed';
  }
  if (
    exec.state === 'EXPIRED' ||
    exec.state === 'CANCELLED' ||
    exec.state === 'REJECTED' ||
    exec.state === 'DENIED' ||
    exec.state === 'REVOKED' ||
    exec.state === 'FAILED' ||
    (exec.expiresAtMs > 0 && nowMs > exec.expiresAtMs)
  ) {
    return 'expired';
  }
  if (exec.state === 'COMPLETED') {
    // Completed without a PEP verify-capability consume call; token is no longer active
    return 'expired';
  }
  return 'active';
}

export function sanitizeExecutionForApi(
  exec: ProtectedExecutionRecord,
  nowMs = Date.now()
): SanitizedProtectedExecutionRecord {
  const { capabilityToken, ...rest } = exec;
  return {
    ...rest,
    capabilityState: deriveCapabilityLifecycleState(exec, nowMs),
    capabilityIssued: Boolean(exec.capabilityJti || capabilityToken),
  };
}

export function summarizeExecutionsLifecycle(
  executions: Array<
    Pick<
      ProtectedExecutionRecord,
      | 'state'
      | 'capabilityJti'
      | 'capabilityToken'
      | 'capabilityConsumedAtMs'
      | 'capabilityRevokedAtMs'
      | 'expiresAtMs'
    >
  >,
  nowMs = Date.now()
): ExecutionSummaryCounts {
  const summary: ExecutionSummaryCounts = {
    total: executions.length,
    activeCapabilities: 0,
    consumedCapabilities: 0,
    revokedCapabilities: 0,
    expiredCapabilities: 0,
    pendingApproval: 0,
    approvedReady: 0,
    executing: 0,
    completed: 0,
    rejectedOrDenied: 0,
    failedOrCancelledOrExpired: 0,
  };
  for (const exec of executions) {
    const capState = deriveCapabilityLifecycleState(exec, nowMs);
    if (capState === 'active') summary.activeCapabilities += 1;
    else if (capState === 'consumed') summary.consumedCapabilities += 1;
    else if (capState === 'revoked') summary.revokedCapabilities = (summary.revokedCapabilities ?? 0) + 1;
    else if (capState === 'expired') summary.expiredCapabilities += 1;

    if (exec.state === 'APPROVAL_REQUIRED') summary.pendingApproval += 1;
    else if (exec.state === 'APPROVED') summary.approvedReady += 1;
    else if (exec.state === 'CAPABILITY_ISSUED' || exec.state === 'VERIFIED' || exec.state === 'CONSUMED' || exec.state === 'EXECUTING') {
      summary.executing += 1;
    } else if (exec.state === 'COMPLETED') summary.completed += 1;
    else if (exec.state === 'REJECTED' || exec.state === 'DENIED') summary.rejectedOrDenied += 1;
    else if (exec.state === 'FAILED' || exec.state === 'CANCELLED' || exec.state === 'REVOKED' || exec.state === 'EXPIRED') {
      summary.failedOrCancelledOrExpired += 1;
    }
  }
  return summary;
}

export function summarizePolicyToggleImpact(params: {
  policy: PolicyRecord;
  inFlightExecutions: Array<Pick<ProtectedExecutionRecord, 'state' | 'matchedPolicyId' | 'agentId'>>;
}): { affectedInFlightCount: number; driftWarning: string | null } {
  const affected = params.inFlightExecutions.filter(
    (e) =>
      (e.state === 'APPROVED' || e.state === 'EXECUTING') &&
      (params.policy.targetAgentId === 'all' || params.policy.targetAgentId === e.agentId)
  ).length;
  if (affected === 0) {
    return { affectedInFlightCount: 0, driftWarning: null };
  }
  return {
    affectedInFlightCount: affected,
    driftWarning: `Updating "${params.policy.name}" bumps its version and will require re-authorization (${affected} active/approved execution(s) impacted).`,
  };
}

