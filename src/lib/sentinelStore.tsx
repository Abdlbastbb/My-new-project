import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  collection,
  deleteField,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  applySingleApprovalReconcile,
  reconcileWorkspaceApprovals,
} from './approvalReconcile';
import {
  deriveDefaultOrgSlug,
  extractFirebaseErrorCode,
  mapFirebaseAuthError,
  resolveTargetOrgId,
} from './authUtils';
import {
  DEMO_AGENT_KEYS,
  DEMO_ORG_ID,
  createDemoWorkspaceState,
  type SentinelWorkspaceState,
} from './demoSeed';
import {
  OperationType,
  auth,
  createUserWithEmailAndPassword,
  db,
  ensureAuthPersistence,
  getRedirectResult,
  googleAuthProvider,
  handleFirestoreError,
  reload,
  runFirestoreWithOfflineRetry,
  sendEmailVerification,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  testFirestoreConnection,
  updateProfile,
} from './firebase';
import {
  DEFAULT_MODEL_PRICING_PER_MILLION,
  computeAuditEntryHash,
  expireStaleApprovals,
  normalizeAgentStatus,
  normalizeRiskLevel,
  redactSensitiveData,
  simulatePolicyScenario,
  verifyAuditChainIntegrity,
  type ActionCategory,
  type ActivityEventRecord,
  type AgentEnvironment,
  type AgentRecord,
  type AgentStatus,
  type ApprovalRequestRecord,
  type AuditLogRecord,
  type ChainVerificationResult,
  type DlqDeliveryItem,
  type EventType,
  type ExecutionLifecycleState,
  type ExecutionPipelineStageEntry,
  type ExecutionSummaryCounts,
  type IntegrationRecord,
  type MemberRole,
  type ModelPricingTable,
  type OrgMemberRecord,
  type OrganizationRecord,
  type PolicyEffect,
  type PolicyRecord,
  type PolicySimulationResult,
  type RiskLevel,
  type SaasPlanId,
  type SanitizedProtectedExecutionRecord,
  type SecurityAlertRecord,
} from './sentinelEngine';
import type {
  BillingCadence,
  BillingCheckoutSessionRecord,
  BillingEventLogRecord,
  BillingInvoiceRecord,
  BillingPlanSpec,
  BillingTaxPreview,
  OrgSubscriptionRecord,
  PayPalCatalogVerificationReport,
  PayPalPlanMappingEntry,
  ProviderCapabilitySnapshot,
  TrialEligibilityRecord,
  computePlanPricing,
} from './billingDomain';
import type {
  IncidentStatus,
  OrgResponsePolicy,
  ResponseActionType,
  ResponseMode,
  SecurityAuthFailureRecord,
  SecurityIncidentRecord,
  SecurityIntelligenceOverview,
  SecurityRecommendation,
  SecurityResponseRecord,
} from './securityIntelligence';

export type BillingCatalogPlan = BillingPlanSpec & {
  monthlyPricing: ReturnType<typeof computePlanPricing>;
  annualPricing: ReturnType<typeof computePlanPricing>;
};

export interface BillingCatalogSnapshot {
  currency: string;
  trialDays: number;
  annualDiscountPct: number;
  defaultTrialMode: 'no_payment_method' | 'payment_method_required';
  capabilities: ProviderCapabilitySnapshot;
  plans: BillingCatalogPlan[];
}

export interface BillingStatusSnapshot {
  orgId: string;
  subscription: OrgSubscriptionRecord;
  entitlements: {
    effectivePlanId: SaasPlanId;
    agentLimit: number;
    eventsPerMonthLimit: number | null;
    auditRetentionDays: number;
    seatLimit: number;
    allowsNewAgents: boolean;
    allowsActiveEnforcement: boolean;
    restrictionReason?: string;
  };
  trial: {
    isTrialing: boolean;
    isExpired: boolean;
    remainingMs: number;
    remainingDays: number;
    remainingHours: number;
    countdownLabel: string;
  };
  trialEligibility: TrialEligibilityRecord;
  usage: {
    agentsUsed: number;
    agentLimit: number;
    membersUsed: number;
    seatLimit: number;
  };
  invoices: BillingInvoiceRecord[];
  events: BillingEventLogRecord[];
  pendingCheckout: BillingCheckoutSessionRecord | null;
  capabilities: ProviderCapabilitySnapshot;
}

export type AuthMode = 'loading' | 'unauthenticated' | 'firebase' | 'demo';

export interface SystemHealthSnapshot {
  status: string;
  protocolVersion?: string;
  capabilityActiveKid?: string;
  capabilityKeysCount?: number;
  keyProvider?: InfrastructureKeyProviderStatus;
  deploymentScope?: 'single_node_local' | 'multi_node_distributed';
  distributedSafeAcrossNodes?: boolean;
  auditAnchorType?: 'local_hmac_hash_chain' | 'external_worm_ledger';
  replayStoreBackend?: string;
  replayStoreDistributedSafe?: boolean;
  serviceIdentitiesCount?: number;
  uptimeSec: number;
  memoryRssMb: number;
  heapUsedMb: number;
  gatewayOrgCount: number;
  registeredAgentsCount: number;
  activeAgentsCount: number;
  activeExecutionsCount?: number;
  sseConnections: number;
  dedupeCacheSize: number;
  recentFailedAuthsTotal: number;
  totalIngestedSinceBoot: number;
  eventsPerMin?: number;
  p50LatencyMs?: number;
  p95LatencyMs?: number;
  avgApprovalMs?: number;
  apiErrorCountSinceBoot?: number;
  dlqPendingCount?: number;
  dlqExhaustedCount?: number;
  persistencePath?: string;
  nodeVersion: string;
  timestamp: string;
}

export interface InfrastructureKeyProviderStatus {
  providerType: 'local_ed25519' | 'cloud_kms' | 'hsm';
  configured: boolean;
  hardwareBacked: boolean;
  attestationReadiness: 'software_only' | 'attestation_interface_ready' | 'hardware_attested';
  algorithm: string;
  issuer: string;
  activeKid: string | null;
  activeKeyCount: number;
  verifyOnlyKeyCount: number;
  revokedKeyCount: number;
  supportsKeyRotation: boolean;
  supportsKeyRevocation: boolean;
  externalKmsEndpointConfigured: boolean;
  limitationNote: string;
}

export interface AuditAnchorStatusSnapshot {
  anchorType: 'local_hmac_hash_chain' | 'external_worm_ledger';
  immutableWormBacked: boolean;
  externalWormConfigured: boolean;
  limitationNote: string;
}

export interface AuditAnchorReceiptSnapshot {
  anchorId: string;
  anchorType: 'local_hmac_hash_chain' | 'external_worm_ledger';
  immutableWormBacked: boolean;
  guaranteeScope: 'single_node_local' | 'external_immutable_worm';
  orgId: string;
  executionId: string;
  headHash: string;
  chainLength: number;
  requestDigest: string;
  resultDigest: string | null;
  capabilityJti: string | null;
  anchoredAtMs: number;
  anchorDigest: string;
  anchorMac: string;
  note: string;
}

export interface InfrastructureSubsystemStatus {
  subsystem: string;
  backend: string;
  distributedSafeAcrossNodes: boolean;
  hardwareOrWormBacked: boolean;
  readyForSingleNode: boolean;
  readyForMultiNode: boolean;
  limitationNote: string;
}

export interface InfrastructureStatusSnapshot {
  orgId: string;
  readiness: {
    deploymentScope: 'single_node_local' | 'multi_node_distributed';
    distributedSafeAcrossNodes: boolean;
    hardwareBackedSigning: boolean;
    externalWormAuditAnchor: boolean;
    generatedAtMs: number;
    keyProvider: InfrastructureKeyProviderStatus;
    subsystems: InfrastructureSubsystemStatus[];
    productionRequirementsForHorizontalScale: string[];
  };
  auditAnchorStatus: AuditAnchorStatusSnapshot;
  health: {
    consumptionStore: { ok: boolean; detail?: string };
    keyProvider: { ok: boolean; detail?: string };
  };
}

export interface RevokedCapabilityEntry {
  jti: string;
  orgId: string;
  execId?: string;
  agentId?: string;
  revokedAtMs: number;
  revokedBy?: string;
  reason?: string;
  expiresAtMs?: number;
}

export interface EvidenceVerificationResult {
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
  keyProviderStatus: InfrastructureKeyProviderStatus;
  auditAnchorStatus: AuditAnchorStatusSnapshot;
  trustBoundaries: string[];
}

export interface IngestSimulationPayload {
  agentId: string;
  eventId?: string;
  eventType: EventType;
  actionCategory: ActionCategory;
  toolName: string;
  targetResource: string;
  payloadSummary: string;
  tokensInput: number;
  tokensOutput: number;
  model?: string;
  timestamp?: string;
}

export interface IngestSimulationResponse {
  httpStatus: number;
  decision: string;
  executionStatus?: string;
  reason: string;
  matchedPolicy?: string | null;
  event?: ActivityEventRecord;
  duplicate?: boolean;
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
  delegationScope?: {
    allowedCategories?: ActionCategory[];
    allowedToolPatterns?: string[];
    allowedResourcePatterns?: string[];
    maxTtlMinutes?: number;
  } | null;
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
  capabilityConsumptionResult?: string;
  capabilityConsumedAtMs?: number | null;
  capabilityRevoked?: boolean;
  capabilityRevokedAtMs?: number | null;
  capabilityRevokedReason?: string | null;
  resourceExecutionOutcome?: string;
  replayProtectionStore?: {
    backend: string;
    distributedSafeAcrossNodes: boolean;
    failClosedOnStorageError: boolean;
    claimRootPath?: string;
  };
  keyProviderStatus?: InfrastructureKeyProviderStatus;
  auditAnchorStatus?: AuditAnchorStatusSnapshot;
  anchorReceipt?: AuditAnchorReceiptSnapshot | null;
  state: ExecutionLifecycleState;
  pipelineTrace: ExecutionPipelineStageEntry[];
  auditTrail?: AuditLogRecord[];
  auditEntryHash: string | null;
  auditEntryMac: string | null;
  canonicalVersion: number;
  chainVerification: ChainVerificationResult;
}

export interface CapabilityJwkItem {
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

export interface CapabilityJwksSnapshot {
  issuer: string;
  activeKid: string;
  keys: CapabilityJwkItem[];
  consumptionStore?: {
    backend: string;
    distributedSafeAcrossNodes: boolean;
    failClosedOnStorageError: boolean;
    claimRootPath?: string;
  };
}

export interface SoepManifestSnapshot {
  protocol: string;
  version: string;
  supportedTokenVersions: number[];
  issuer: string;
  discovery: {
    manifestUri: string;
    jwksUri: string;
    wellKnownJwksUri: string;
  };
  cryptography: {
    tokenType: string;
    signingAlgorithm: string;
    curve: string;
    canonicalDigestAlgorithm: string;
    canonicalSerialization: string;
    singleUseConsumption: boolean;
  };
  headers: Record<string, string>;
  endpoints: Record<string, string>;
  enforcementAdapters: Array<{
    id: string;
    label: string;
    sdkExport: string;
    boundFields: string[];
  }>;
  replayProtection: {
    backend: string;
    distributedSafeAcrossNodes: boolean;
    failClosedOnStorageError: boolean;
    claimRootPath?: string;
  };
  securityGuarantees: string[];
  explicitLimitations: string[];
  errorCatalog: Array<{
    code: string;
    httpStatus: number;
    meaning: string;
  }>;
  generatedAt: string;
}

export interface SanitizedServiceIdentity {
  id: string;
  orgId: string;
  name: string;
  description: string;
  allowedAudiences: string[];
  keyPrefix: string;
  status: 'ACTIVE' | 'PAUSED' | 'REVOKED';
  keyRevoked: boolean;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface LiveEnforcementStepResult {
  step: string;
  httpStatus: number;
  passed: boolean;
  detail: string;
}

export interface LiveEnforcementVerificationReport {
  executionId?: string;
  audience: string;
  kid?: string;
  jti?: string;
  operationParamsDigest?: string;
  replayBlocked: boolean;
  tamperBlocked: boolean;
  steps: LiveEnforcementStepResult[];
  evidenceSummary?: {
    auditEntryHash: string | null;
    capabilityConsumptionResult?: string;
    chainValid: boolean;
  };
  ranAtMs: number;
}

export interface IncidentDetailBundle {
  incident: SecurityIncidentRecord;
  relatedEvents: ActivityEventRecord[];
  relatedExecutions: SanitizedProtectedExecutionRecord[];
  relatedApprovals: ApprovalRequestRecord[];
  relatedAuthFailures: SecurityAuthFailureRecord[];
  responses: SecurityResponseRecord[];
}

export interface IntelligenceOverviewResponse {
  overview: SecurityIntelligenceOverview;
  recommendations: SecurityRecommendation[];
  incidents: SecurityIncidentRecord[];
  securityResponses: SecurityResponseRecord[];
}

interface SentinelContextValue {
  mode: AuthMode;
  authBusy: 'google' | 'email' | 'register' | 'verify' | null;
  pendingVerificationUser: User | null;
  serverDemoAuthEnabled: boolean | null;
  user: User | null;
  userRole: MemberRole;
  workspace: SentinelWorkspaceState | null;
  loadingData: boolean;
  sseConnected: boolean;
  firestoreConnected: boolean | null;
  systemHealth: SystemHealthSnapshot | null;
  dlqItems: DlqDeliveryItem[];
  gatewayExecutions: SanitizedProtectedExecutionRecord[];
  executionSummary: ExecutionSummaryCounts | null;
  intelligenceOverview: SecurityIntelligenceOverview | null;
  intelligenceIncidents: SecurityIncidentRecord[];
  intelligenceRecommendations: SecurityRecommendation[];
  intelligenceResponses: SecurityResponseRecord[];
  intelligenceLoading: boolean;
  billingCatalog: BillingCatalogSnapshot | null;
  billingCatalogError: string | null;
  billingStatus: BillingStatusSnapshot | null;
  billingLoading: boolean;
  modelPricing: ModelPricingTable;
  errorMessage: string | null;
  lastIssuedKey: { agentName: string; plaintextKey: string } | null;
  agentPlaintextKeys: Record<string, string>;
  clearLastIssuedKey: () => void;
  clearError: () => void;
  signInWithGoogle: (workspaceNameHint?: string) => Promise<void>;
  signInWithEmail: (email: string, password: string) => Promise<void>;
  signUpWithEmail: (input: {
    email: string;
    password: string;
    displayName: string;
    workspaceName?: string;
  }) => Promise<void>;
  resendVerificationEmail: () => Promise<void>;
  refreshVerificationStatus: () => Promise<void>;
  enterDemoMode: (customOrgName?: string) => void;
  resetDemoMode: () => void;
  logout: () => Promise<void>;
  refreshSystemHealth: () => Promise<void>;
  refreshDlq: () => Promise<void>;
  refreshGatewayExecutions: () => Promise<void>;
  refreshIntelligence: () => Promise<void>;
  correlateIntelligenceNow: (allowAutoResponse?: boolean) => Promise<void>;
  fetchIncidentDetail: (incidentId: string) => Promise<IncidentDetailBundle>;
  updateIncident: (
    incidentId: string,
    patch: {
      status?: IncidentStatus;
      assigneeUid?: string | null;
      assigneeEmail?: string | null;
      note?: string;
    }
  ) => Promise<SecurityIncidentRecord>;
  updateResponsePolicy: (patch: {
    mode?: ResponseMode;
    enabledActions?: ResponseActionType[];
    autoContainSeverity?: 'HIGH' | 'CRITICAL';
    maxAutoActionsPerHour?: number;
    requireApprovalForCriticalKeys?: boolean;
  }) => Promise<OrgResponsePolicy>;
  executeSecurityResponse: (input: {
    actionType: ResponseActionType;
    targetType?: 'agent' | 'policy' | 'incident' | 'organization';
    targetId: string;
    incidentId?: string;
    recommendationId?: string;
    reason?: string;
    actionPayload?: Record<string, unknown>;
  }) => Promise<{ response: SecurityResponseRecord }>;
  approveSecurityResponse: (
    responseId: string,
    decision: 'approved' | 'rejected',
    note?: string
  ) => Promise<SecurityResponseRecord>;
  rollbackSecurityResponse: (
    responseId: string,
    reason?: string
  ) => Promise<{ summary: string; response: SecurityResponseRecord }>;
  refreshBilling: (opts?: { syncRemote?: boolean }) => Promise<void>;
  createBillingCheckout: (input: {
    planId: SaasPlanId;
    cadence: BillingCadence;
    startWithTrial?: boolean;
  }) => Promise<BillingCheckoutSessionRecord>;
  verifyPayPalSubscription: (input: {
    subscriptionId: string;
    sessionId?: string;
  }) => Promise<{
    verified: boolean;
    activated: boolean;
    remoteStatus: string;
    status: BillingStatusSnapshot;
  }>;
  verifyPayPalOrder: (input: {
    orderOrCaptureId: string;
  }) => Promise<{
    verified: boolean;
    activated: boolean;
    remoteStatus: string;
    orderId: string;
    captureId: string | null;
    status: BillingStatusSnapshot;
  }>;
  changeBillingPlan: (input: {
    planId: SaasPlanId;
    cadence?: BillingCadence;
    effectiveAt?: 'immediate' | 'period_end';
  }) => Promise<{
    changed: boolean;
    changeType: 'upgraded' | 'downgraded' | 'approval_required';
    approvalUrl: string | null;
    status: BillingStatusSnapshot;
  }>;
  cancelBillingSubscription: (input: {
    immediate?: boolean;
    reason?: string;
  }) => Promise<OrgSubscriptionRecord>;
  cancelCheckoutSession: (sessionId: string) => Promise<void>;
  previewBillingPrice: (input: {
    planId: SaasPlanId;
    cadence: BillingCadence;
    countryCode?: string | null;
  }) => Promise<BillingTaxPreview>;
  verifyPayPalCatalog: () => Promise<
    PayPalCatalogVerificationReport & {
      capabilities: ProviderCapabilitySnapshot;
    }
  >;
  provisionPayPalPlans: () => Promise<{
    report: PayPalCatalogVerificationReport;
    createdPlanIds: Record<string, string>;
    planMappings: PayPalPlanMappingEntry[];
    capabilities: ProviderCapabilitySnapshot;
  }>;
  registerPayPalWebhook: (originUrl?: string) => Promise<{
    webhookId: string;
    webhookUrl: string;
    created: boolean;
    report: PayPalCatalogVerificationReport;
    planMappings: PayPalPlanMappingEntry[];
    capabilities: ProviderCapabilitySnapshot;
  }>;
  retryDlqItem: (itemId: string) => Promise<void>;
  updateModelPricing: (table: ModelPricingTable) => void;
  registerAgent: (input: {
    name: string;
    identityCode: string;
    project: string;
    environment: AgentEnvironment;
    model: string;
    description: string;
  }) => Promise<{ agent: AgentRecord; plaintextKeyOnce: string }>;
  setAgentStatus: (agentId: string, status: AgentStatus, reason: string) => Promise<void>;
  bulkSetAgentStatus: (agentIds: string[], status: AgentStatus, reason: string) => Promise<void>;
  revokeAndBlockAgent: (agentId: string, reason: string) => Promise<void>;
  authorizedRestoreAgent: (agentId: string, reason: string) => Promise<string | null>;
  rotateAgentKey: (agentId: string) => Promise<string>;
  updateAgentCapabilities: (
    agentId: string,
    scopes: {
      allowedCategories?: ActionCategory[];
      allowedToolPatterns?: string[];
      allowedResourcePatterns?: string[];
      deniedToolPatterns?: string[];
      allowedPermissions?: string[];
      credentialExpiresAtMs?: number | null;
    }
  ) => Promise<void>;
  createPolicy: (input: {
    name: string;
    targetAgentId: string;
    actionCategory: ActionCategory;
    effect: PolicyEffect;
    maxCostPerCallUsd: number;
    description: string;
    resourcePattern?: string;
    toolPattern?: string;
    allowedHoursUtc?: string;
    allowedEnvironments?: AgentEnvironment[];
    allowedIpPrefixes?: string[];
    requiredPermissions?: string[];
  }) => Promise<void>;
  updatePolicy: (
    policyId: string,
    input: {
      name: string;
      targetAgentId: string;
      actionCategory: ActionCategory;
      effect: PolicyEffect;
      maxCostPerCallUsd: number;
      description: string;
      resourcePattern?: string;
      toolPattern?: string;
      allowedHoursUtc?: string;
      allowedEnvironments?: AgentEnvironment[];
      allowedIpPrefixes?: string[];
      requiredPermissions?: string[];
    }
  ) => Promise<void>;
  togglePolicy: (policyId: string, enabled: boolean) => Promise<void>;
  simulatePolicy: (input: {
    agentId: string;
    actionCategory: ActionCategory;
    toolName: string;
    targetResource: string;
    payloadSummary: string;
    estimatedCostUsd: number;
    sourceIp?: string;
    requestedPermissions?: string[];
    draftPolicy?: PolicyRecord | null;
  }) => Promise<PolicySimulationResult>;
  verifyAuditIntegrity: () => Promise<ChainVerificationResult>;
  fetchExecutionEvidence: (executionId: string) => Promise<ExecutionEvidenceBundle>;
  verifyExecutionEvidence: (
    executionId: string,
    evidence?: ExecutionEvidenceBundle | null
  ) => Promise<EvidenceVerificationResult>;
  refreshInfrastructureStatus: () => Promise<InfrastructureStatusSnapshot | null>;
  refreshRevocations: () => Promise<RevokedCapabilityEntry[]>;
  revokeCapabilityToken: (
    jti: string,
    reason?: string
  ) => Promise<{ revoked: boolean; alreadyRevoked: boolean }>;
  cancelExecution: (
    executionId: string,
    reason?: string
  ) => Promise<{ cancelled: boolean; capabilityRevoked: boolean }>;
  exportOrganizationBundle: () => string;
  decideApproval: (
    approvalId: string,
    decision: 'approved' | 'rejected',
    note: string
  ) => Promise<void>;
  executeApprovedAction: (
    approvalId: string
  ) => Promise<{ ok: boolean; receipt?: string; error?: string }>;
  expireApprovalsNow: () => Promise<void>;
  updateAlertStatus: (alertId: string, status: 'acknowledged' | 'resolved') => Promise<void>;
  updateIntegration: (
    integrationId: string,
    patch: { endpointHost: string; enabled: boolean; configured: boolean; lastTestedAtMs?: number }
  ) => Promise<void>;
  testIntegrationEndpoint: (
    integrationId: string,
    url: string
  ) => Promise<{ ok: boolean; endpointHost?: string; message: string }>;
  updateOrganizationSettings: (patch: {
    name?: string;
    monthlyBudgetUsd?: number;
    rateLimitPerMinute?: number;
    approvalTtlMinutes?: number;
    retentionDays?: number;
    autoBlockThreshold?: number;
  }) => Promise<void>;
  addOrgMember: (input: { displayName: string; email: string; role: MemberRole }) => Promise<void>;
  updateOrgMemberRole: (memberUid: string, role: MemberRole) => Promise<void>;
  ingestAgentEventViaGateway: (
    input: IngestSimulationPayload
  ) => Promise<IngestSimulationResponse>;
  fetchSoepManifest: () => Promise<SoepManifestSnapshot>;
  fetchCapabilityJwks: (includeRevoked?: boolean) => Promise<CapabilityJwksSnapshot>;
  rotateCapabilitySigningKey: (reason?: string) => Promise<{ activeKid: string; previousKid: string }>;
  revokeCapabilitySigningKey: (kid: string, reason?: string) => Promise<{ revokedKid: string; activeKid: string }>;
  listServiceIdentities: () => Promise<SanitizedServiceIdentity[]>;
  createServiceIdentity: (input: {
    name: string;
    allowedAudiences: string[];
    description?: string;
  }) => Promise<{ serviceIdentity: SanitizedServiceIdentity; plaintextServiceKey: string }>;
  rotateServiceIdentityKey: (
    serviceId: string
  ) => Promise<{ serviceIdentity: SanitizedServiceIdentity; plaintextServiceKey: string }>;
  revokeServiceIdentity: (serviceId: string) => Promise<SanitizedServiceIdentity>;
  runLiveEnforcementVerification: (input: {
    agentId: string;
    audience: string;
    serviceKey?: string;
    toolName?: string;
    targetResource?: string;
    operationParams?: Record<string, unknown>;
  }) => Promise<LiveEnforcementVerificationReport>;
}

const SentinelContext = createContext<SentinelContextValue | null>(null);

function tsToMs(value: unknown): number {
  if (value instanceof Timestamp) return value.toMillis();
  if (typeof value === 'number') return value;
  return Date.now();
}

function normalizePlan(plan: unknown): SaasPlanId {
  if (typeof plan !== 'string') return 'STARTER';
  const upper = plan.trim().toUpperCase();
  if (upper === 'STARTER' || upper === 'PROFESSIONAL' || upper === 'COMPANY') {
    return upper;
  }
  if (upper === 'GROWTH') return 'PROFESSIONAL';
  if (upper === 'BUSINESS' || upper === 'ENTERPRISE') return 'COMPANY';
  return 'STARTER';
}

function makeId(prefix: string): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}_${hex}`;
}

export function SentinelProvider({ children }: { children: React.ReactNode }) {
  const [mode, setMode] = useState<AuthMode>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('autostart') === '1' ? 'demo' : 'loading';
  });
  const [authBusy, setAuthBusy] = useState<'google' | 'email' | 'register' | 'verify' | null>(null);
  const [pendingVerificationUser, setPendingVerificationUser] = useState<User | null>(null);
  const [activeOrgId, setActiveOrgId] = useState<string | null>(null);
  const [serverDemoAuthEnabled, setServerDemoAuthEnabled] = useState<boolean | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [workspace, setWorkspace] = useState<SentinelWorkspaceState | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('autostart') === '1' ? createDemoWorkspaceState() : null;
  });
  const [loadingData, setLoadingData] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);
  const [firestoreConnected, setFirestoreConnected] = useState<boolean | null>(null);
  const [systemHealth, setSystemHealth] = useState<SystemHealthSnapshot | null>(null);
  const [dlqItems, setDlqItems] = useState<DlqDeliveryItem[]>([]);
  const [gatewayExecutions, setGatewayExecutions] = useState<SanitizedProtectedExecutionRecord[]>([]);
  const [executionSummary, setExecutionSummary] = useState<ExecutionSummaryCounts | null>(null);
  const [intelligenceOverview, setIntelligenceOverview] = useState<SecurityIntelligenceOverview | null>(null);
  const [intelligenceIncidents, setIntelligenceIncidents] = useState<SecurityIncidentRecord[]>([]);
  const [intelligenceRecommendations, setIntelligenceRecommendations] = useState<SecurityRecommendation[]>([]);
  const [intelligenceResponses, setIntelligenceResponses] = useState<SecurityResponseRecord[]>([]);
  const [intelligenceLoading, setIntelligenceLoading] = useState(false);
  const [billingCatalog, setBillingCatalog] = useState<BillingCatalogSnapshot | null>(null);
  const [billingCatalogError, setBillingCatalogError] = useState<string | null>(null);
  const [billingStatus, setBillingStatus] = useState<BillingStatusSnapshot | null>(null);
  const [billingLoading, setBillingLoading] = useState(false);
  const [modelPricing, setModelPricing] = useState<ModelPricingTable>(() => ({
    ...DEFAULT_MODEL_PRICING_PER_MILLION,
  }));
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [lastIssuedKey, setLastIssuedKey] = useState<{
    agentName: string;
    plaintextKey: string;
  } | null>(null);
  const [agentPlaintextKeys, setAgentPlaintextKeys] = useState<Record<string, string>>(() => ({
    ...DEMO_AGENT_KEYS,
  }));

  const modeRef = useRef(mode);
  modeRef.current = mode;
  const authBusyRef = useRef(authBusy);
  authBusyRef.current = authBusy;
  const pendingWorkspaceNameRef = useRef<string | undefined>(undefined);
  const serverDemoAuthRef = useRef(serverDemoAuthEnabled);
  serverDemoAuthRef.current = serverDemoAuthEnabled;
  const approvalsInFlightRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    let active = true;
    fetch('/api/health')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { demoAuthEnabled?: boolean } | null) => {
        if (!active) return;
        setServerDemoAuthEnabled(Boolean(data?.demoAuthEnabled));
      })
      .catch(() => {
        if (active) setServerDemoAuthEnabled(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const runCheck = (forceRetry = false) => {
      testFirestoreConnection(forceRetry)
        .then((ok) => {
          if (active) setFirestoreConnected(ok);
        })
        .catch(() => {
          if (active) setFirestoreConnected(false);
        });
    };
    runCheck();
    const handleOnline = () => runCheck(true);
    window.addEventListener('online', handleOnline);
    return () => {
      active = false;
      window.removeEventListener('online', handleOnline);
    };
  }, []);

  const getAuthHeaders = useCallback(async (): Promise<Record<string, string>> => {
    if (modeRef.current === 'demo') {
      return {
        'Content-Type': 'application/json',
        'x-sentinel-demo-org': DEMO_ORG_ID,
      };
    }
    if (auth.currentUser) {
      const token = await auth.currentUser.getIdToken();
      return {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      };
    }
    return { 'Content-Type': 'application/json' };
  }, []);

  const isBackendDemoBlocked = () =>
    modeRef.current === 'demo' && serverDemoAuthRef.current !== true;

  const refreshSystemHealth = useCallback(async () => {
    if (isBackendDemoBlocked()) return;
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/v1/system/health', { headers });
      if (res.ok) {
        const data = (await res.json()) as SystemHealthSnapshot;
        setSystemHealth(data);
      }
    } catch {
      // Transient health poll errors do not crash workspace
    }
  }, [getAuthHeaders]);

  const refreshDlq = useCallback(async () => {
    if (!workspace || isBackendDemoBlocked()) return;
    try {
      const headers = await getAuthHeaders();
      const res = await fetch(
        `/api/v1/integrations/dlq?orgId=${encodeURIComponent(workspace.organization.id)}`,
        { headers }
      );
      if (res.ok) {
        const data = (await res.json()) as { items?: DlqDeliveryItem[] };
        setDlqItems(Array.isArray(data.items) ? data.items : []);
      }
    } catch {
      // Non-fatal
    }
  }, [workspace?.organization.id, getAuthHeaders]);

  const refreshGatewayExecutions = useCallback(async () => {
    if (!workspace || isBackendDemoBlocked()) return;
    try {
      const headers = await getAuthHeaders();
      const res = await fetch(
        `/api/v1/gateway/executions?orgId=${encodeURIComponent(workspace.organization.id)}&limit=100`,
        { headers }
      );
      if (res.ok) {
        const data = (await res.json()) as {
          executions?: SanitizedProtectedExecutionRecord[];
          summary?: ExecutionSummaryCounts;
        };
        setGatewayExecutions(Array.isArray(data.executions) ? data.executions : []);
        setExecutionSummary(data.summary ?? null);
      }
    } catch {
      // Non-fatal
    }
  }, [workspace?.organization.id, getAuthHeaders]);

  const retryDlqItem = useCallback(
    async (itemId: string) => {
      if (!workspace) return;
      const headers = await getAuthHeaders();
      await fetch(`/api/v1/integrations/dlq/${encodeURIComponent(itemId)}/retry`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ orgId: workspace.organization.id }),
      });
      await refreshDlq();
      await refreshSystemHealth();
    },
    [workspace?.organization.id, getAuthHeaders, refreshDlq, refreshSystemHealth]
  );

  const fetchBillingWithOrgSyncRetry = useCallback(
    async (
      url: string,
      init: RequestInit,
      authHeaders: Record<string, string>,
      orgSnapshot?: SentinelWorkspaceState | null
    ): Promise<Response> => {
      let res = await fetch(url, init);
      let contentType = (res.headers.get('content-type') || '').toLowerCase();

      if (res.status === 404 && contentType.includes('application/json') && orgSnapshot) {
        const peek = (await res.clone().json().catch(() => ({}))) as { error?: string };
        if (peek.error && /Organization gateway state not found/i.test(peek.error)) {
          const syncRes = await fetch('/api/v1/gateway/sync', {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({
              organization: orgSnapshot.organization,
              members: orgSnapshot.members,
              agents: orgSnapshot.agents,
              policies: orgSnapshot.policies,
              approvals: orgSnapshot.approvals,
              customPricing: modelPricing,
            }),
          });
          if (syncRes.ok) {
            res = await fetch(url, init);
            contentType = (res.headers.get('content-type') || '').toLowerCase();
          }
        }
      }

      if (!contentType.includes('application/json')) {
        throw new Error(
          `API endpoint ${url.split('?')[0]} returned HTTP ${res.status} (${contentType || 'non-JSON'}). Check deployment API routing (/api/* -> Express/Netlify Function).`
        );
      }

      return res;
    },
    [modelPricing]
  );

  const refreshBilling = useCallback(async (opts?: { syncRemote?: boolean }) => {
    setBillingLoading(true);
    try {
      const headers = await getAuthHeaders();
      const canReadSubscription = Boolean(workspace) && !isBackendDemoBlocked();
      const syncQuery = opts?.syncRemote ? '&sync=true' : '';
      const [catSettled, subSettled] = await Promise.allSettled([
        fetch('/api/v1/billing/catalog'),
        canReadSubscription && workspace
          ? fetchBillingWithOrgSyncRetry(
              `/api/v1/billing/subscription?orgId=${encodeURIComponent(workspace.organization.id)}${syncQuery}`,
              { headers },
              headers,
              workspace
            )
          : Promise.resolve(null),
      ]);

      if (catSettled.status === 'fulfilled') {
        const catRes = catSettled.value;
        const catContentType = (catRes.headers.get('content-type') || '').toLowerCase();
        if (catRes.ok && catContentType.includes('application/json')) {
          const catData = (await catRes.json()) as BillingCatalogSnapshot;
          setBillingCatalog(catData);
          setBillingCatalogError(null);
        } else {
          setBillingCatalogError(
            `Billing API /api/v1/billing/catalog returned HTTP ${catRes.status} (${catContentType || 'non-JSON'}). Verify Netlify Functions (netlify/functions/api) and /api/* redirects are deployed.`
          );
        }
      } else {
        const reason = catSettled.reason;
        setBillingCatalogError(
          reason instanceof Error && reason.message
            ? reason.message
            : 'Unable to reach /api/v1/billing/catalog.'
        );
      }

      if (subSettled.status === 'fulfilled' && subSettled.value && subSettled.value.ok) {
        const statusData = (await subSettled.value.json()) as BillingStatusSnapshot;
        setBillingStatus(statusData);
        if (
          statusData.subscription.status === 'trialing' ||
          statusData.subscription.status === 'active'
        ) {
          setWorkspace((prev) =>
            prev && prev.organization.plan !== statusData.subscription.planId
              ? {
                  ...prev,
                  organization: {
                    ...prev.organization,
                    plan: statusData.subscription.planId,
                  },
                }
              : prev
          );
        } else if (statusData.subscription.status === 'none') {
          setWorkspace((prev) =>
            prev && prev.organization.plan !== 'STARTER'
              ? {
                  ...prev,
                  organization: {
                    ...prev.organization,
                    plan: 'STARTER',
                  },
                }
              : prev
          );
        }
      }
    } catch (err) {
      setBillingCatalogError(
        err instanceof Error && err.message ? err.message : 'Unable to reach /api/v1/billing/catalog.'
      );
    } finally {
      setBillingLoading(false);
    }
  }, [workspace, getAuthHeaders, fetchBillingWithOrgSyncRetry]);

  const createBillingCheckout = useCallback(
    async (input: {
      planId: SaasPlanId;
      cadence: BillingCadence;
      startWithTrial?: boolean;
    }): Promise<BillingCheckoutSessionRecord> => {
      if (!workspace) throw new Error('Workspace not initialized');
      const headers = await getAuthHeaders();
      const res = await fetchBillingWithOrgSyncRetry(
        '/api/v1/billing/checkout',
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            orgId: workspace.organization.id,
            planId: input.planId,
            cadence: input.cadence,
            startWithTrial: Boolean(input.startWithTrial),
          }),
        },
        headers,
        workspace
      );
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        session?: BillingCheckoutSessionRecord;
      };
      if (!res.ok || !data.session) {
        throw new Error(data.error || `Checkout session initialization failed (${res.status}).`);
      }
      await refreshBilling();
      return data.session;
    },
    [workspace, getAuthHeaders, fetchBillingWithOrgSyncRetry, refreshBilling]
  );

  const verifyPayPalSubscription = useCallback(
    async (input: {
      subscriptionId: string;
      sessionId?: string;
    }): Promise<{
      verified: boolean;
      activated: boolean;
      remoteStatus: string;
      status: BillingStatusSnapshot;
    }> => {
      if (!workspace) throw new Error('Workspace not initialized');
      const headers = await getAuthHeaders();
      const res = await fetchBillingWithOrgSyncRetry(
        '/api/v1/billing/paypal/verify-subscription',
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            orgId: workspace.organization.id,
            subscriptionId: input.subscriptionId,
            sessionId: input.sessionId,
          }),
        },
        headers,
        workspace
      );
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        verified?: boolean;
        activated?: boolean;
        remoteStatus?: string;
        status?: BillingStatusSnapshot;
      };
      if (!res.ok || !data.status) {
        throw new Error(data.error || `PayPal subscription verification failed (${res.status}).`);
      }
      setBillingStatus(data.status);
      if (data.activated) {
        setWorkspace((prev) =>
          prev
            ? {
                ...prev,
                organization: {
                  ...prev.organization,
                  plan: data.status!.subscription.planId,
                  retentionDays: data.status!.entitlements.auditRetentionDays,
                  updatedAtMs: Date.now(),
                },
              }
            : prev
        );
      }
      return {
        verified: Boolean(data.verified),
        activated: Boolean(data.activated),
        remoteStatus: data.remoteStatus || 'UNKNOWN',
        status: data.status,
      };
    },
    [workspace, getAuthHeaders, fetchBillingWithOrgSyncRetry]
  );

  const verifyPayPalOrder = useCallback(
    async (input: {
      orderOrCaptureId: string;
    }): Promise<{
      verified: boolean;
      activated: boolean;
      remoteStatus: string;
      orderId: string;
      captureId: string | null;
      status: BillingStatusSnapshot;
    }> => {
      if (!workspace) throw new Error('Workspace not initialized');
      const headers = await getAuthHeaders();
      const trimmedId = input.orderOrCaptureId.trim();
      const res = await fetchBillingWithOrgSyncRetry(
        '/api/v1/billing/paypal/verify-order',
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            orgId: workspace.organization.id,
            orderId: trimmedId,
          }),
        },
        headers,
        workspace
      );
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        verified?: boolean;
        activated?: boolean;
        remoteStatus?: string;
        orderId?: string;
        captureId?: string | null;
        status?: BillingStatusSnapshot;
      };
      if (!res.ok || !data.status) {
        throw new Error(data.error || `PayPal order/capture verification failed (${res.status}).`);
      }
      setBillingStatus(data.status);
      if (data.activated) {
        setWorkspace((prev) =>
          prev
            ? {
                ...prev,
                organization: {
                  ...prev.organization,
                  plan: data.status!.subscription.planId,
                  retentionDays: data.status!.entitlements.auditRetentionDays,
                  updatedAtMs: Date.now(),
                },
              }
            : prev
        );
      }
      return {
        verified: Boolean(data.verified),
        activated: Boolean(data.activated),
        remoteStatus: data.remoteStatus || 'UNKNOWN',
        orderId: data.orderId || trimmedId,
        captureId: data.captureId ?? null,
        status: data.status,
      };
    },
    [workspace, getAuthHeaders, fetchBillingWithOrgSyncRetry]
  );

  const changeBillingPlan = useCallback(
    async (input: {
      planId: SaasPlanId;
      cadence?: BillingCadence;
      effectiveAt?: 'immediate' | 'period_end';
    }): Promise<{
      changed: boolean;
      changeType: 'upgraded' | 'downgraded' | 'approval_required';
      approvalUrl: string | null;
      status: BillingStatusSnapshot;
    }> => {
      if (!workspace) throw new Error('Workspace not initialized');
      const headers = await getAuthHeaders();
      const res = await fetchBillingWithOrgSyncRetry(
        '/api/v1/billing/change-plan',
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            orgId: workspace.organization.id,
            planId: input.planId,
            cadence: input.cadence,
            effectiveAt: input.effectiveAt,
          }),
        },
        headers,
        workspace
      );
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        changed?: boolean;
        changeType?: 'upgraded' | 'downgraded' | 'approval_required';
        approvalUrl?: string | null;
        status?: BillingStatusSnapshot;
      };
      if (!res.ok || !data.status) {
        throw new Error(data.error || `Plan change rejected (${res.status}).`);
      }
      setBillingStatus(data.status);
      if (data.changeType !== 'approval_required') {
        setWorkspace((prev) =>
          prev
            ? {
                ...prev,
                organization: {
                  ...prev.organization,
                  plan: data.status!.subscription.planId,
                  retentionDays: data.status!.entitlements.auditRetentionDays,
                  updatedAtMs: Date.now(),
                },
              }
            : prev
        );
      }
      return {
        changed: Boolean(data.changed),
        changeType: data.changeType ?? 'upgraded',
        approvalUrl: data.approvalUrl ?? null,
        status: data.status,
      };
    },
    [workspace, getAuthHeaders, fetchBillingWithOrgSyncRetry]
  );

  const cancelBillingSubscription = useCallback(
    async (input: { immediate?: boolean; reason?: string }): Promise<OrgSubscriptionRecord> => {
      if (!workspace) throw new Error('Workspace not initialized');
      const headers = await getAuthHeaders();
      const res = await fetchBillingWithOrgSyncRetry(
        '/api/v1/billing/cancel',
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            orgId: workspace.organization.id,
            immediate: Boolean(input.immediate),
            reason: input.reason,
          }),
        },
        headers,
        workspace
      );
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        subscription?: OrgSubscriptionRecord;
      };
      if (!res.ok || !data.subscription) {
        throw new Error(data.error || `Subscription cancellation failed (${res.status}).`);
      }
      await refreshBilling();
      return data.subscription;
    },
    [workspace, getAuthHeaders, fetchBillingWithOrgSyncRetry, refreshBilling]
  );

  const cancelCheckoutSession = useCallback(
    async (sessionId: string) => {
      if (!workspace) return;
      const headers = await getAuthHeaders();
      await fetch(`/api/v1/billing/checkout/${encodeURIComponent(sessionId)}/cancel`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ orgId: workspace.organization.id }),
      });
      await refreshBilling();
    },
    [workspace, getAuthHeaders, refreshBilling]
  );

  const previewBillingPrice = useCallback(
    async (input: {
      planId: SaasPlanId;
      cadence: BillingCadence;
      countryCode?: string | null;
    }): Promise<BillingTaxPreview> => {
      const res = await fetch('/api/v1/billing/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          planId: input.planId,
          cadence: input.cadence,
          countryCode: input.countryCode || undefined,
        }),
      });
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (!contentType.includes('application/json')) {
        throw new Error(
          `API endpoint /api/v1/billing/preview returned HTTP ${res.status} (non-JSON). Check deployment API routing.`
        );
      }
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        preview?: BillingTaxPreview;
      };
      if (!res.ok || !data.preview) {
        throw new Error(data.error || `Unable to preview localized pricing (${res.status}).`);
      }
      return data.preview;
    },
    []
  );

  const verifyPayPalCatalog = useCallback(async (): Promise<
    PayPalCatalogVerificationReport & {
      capabilities: ProviderCapabilitySnapshot;
    }
  > => {
    if (!workspace) throw new Error('Workspace not initialized');
    const headers = await getAuthHeaders();
    const url = `/api/v1/billing/paypal/catalog-check?orgId=${encodeURIComponent(workspace.organization.id)}`;
    const res = await fetchBillingWithOrgSyncRetry(url, { headers }, headers, workspace);

    const data = (await res.json().catch(() => ({}))) as Partial<
      PayPalCatalogVerificationReport & {
        error?: string;
        capabilities?: ProviderCapabilitySnapshot;
      }
    >;
    if (!res.ok || !data.planMappings || !data.capabilities) {
      throw new Error(data.error || `PayPal verification failed (${res.status}).`);
    }
    await refreshBilling();
    return {
      checkoutArchitecture: data.checkoutArchitecture,
      oauthVerified: Boolean(data.oauthVerified),
      subscriptionsApiSupported: Boolean(data.subscriptionsApiSupported),
      accountStatusMessage: data.accountStatusMessage || '',
      discoveredProductCount: Number(data.discoveredProductCount ?? 0),
      discoveredPlanCount: Number(data.discoveredPlanCount ?? 0),
      autoMatchedEnvVars: Array.isArray(data.autoMatchedEnvVars) ? data.autoMatchedEnvVars : [],
      webhookStatus: data.webhookStatus ?? 'missing',
      webhookUrl: data.webhookUrl ?? null,
      webhookSource: data.webhookSource ?? 'missing',
      requiredWebhookEvents: Array.isArray(data.requiredWebhookEvents)
        ? data.requiredWebhookEvents
        : [],
      persistenceMode: data.persistenceMode ?? 'local_disk',
      planMappings: data.planMappings,
      hostedButtonMappings: Array.isArray(data.hostedButtonMappings)
        ? data.hostedButtonMappings
        : undefined,
      capabilities: data.capabilities,
    };
  }, [workspace, getAuthHeaders, fetchBillingWithOrgSyncRetry, refreshBilling]);

  const provisionPayPalPlans = useCallback(async (): Promise<{
    report: PayPalCatalogVerificationReport;
    createdPlanIds: Record<string, string>;
    planMappings: PayPalPlanMappingEntry[];
    capabilities: ProviderCapabilitySnapshot;
  }> => {
    if (!workspace) throw new Error('Workspace not initialized');
    const headers = await getAuthHeaders();
    const res = await fetchBillingWithOrgSyncRetry(
      '/api/v1/billing/paypal/provision-plans',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ orgId: workspace.organization.id }),
      },
      headers,
      workspace
    );
    const data = (await res.json().catch(() => ({}))) as {
      error?: string;
      report?: PayPalCatalogVerificationReport;
      createdPlanIds?: Record<string, string>;
      planMappings?: PayPalPlanMappingEntry[];
      capabilities?: ProviderCapabilitySnapshot;
    };
    if (!res.ok || !data.report || !data.planMappings || !data.capabilities) {
      throw new Error(data.error || `PayPal plan provisioning failed (${res.status}).`);
    }
    await refreshBilling();
    return {
      report: data.report,
      createdPlanIds: data.createdPlanIds ?? {},
      planMappings: data.planMappings,
      capabilities: data.capabilities,
    };
  }, [workspace, getAuthHeaders, fetchBillingWithOrgSyncRetry, refreshBilling]);

  const registerPayPalWebhook = useCallback(
    async (originUrl?: string): Promise<{
      webhookId: string;
      webhookUrl: string;
      created: boolean;
      report: PayPalCatalogVerificationReport;
      planMappings: PayPalPlanMappingEntry[];
      capabilities: ProviderCapabilitySnapshot;
    }> => {
      if (!workspace) throw new Error('Workspace not initialized');
      const headers = await getAuthHeaders();
      const res = await fetchBillingWithOrgSyncRetry(
        '/api/v1/billing/paypal/register-webhook',
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            orgId: workspace.organization.id,
            originUrl:
              originUrl || (typeof window !== 'undefined' ? window.location.origin : undefined),
          }),
        },
        headers,
        workspace
      );
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        webhookId?: string;
        webhookUrl?: string;
        created?: boolean;
        report?: PayPalCatalogVerificationReport;
        planMappings?: PayPalPlanMappingEntry[];
        capabilities?: ProviderCapabilitySnapshot;
      };
      if (!res.ok || !data.webhookId || !data.report || !data.planMappings || !data.capabilities) {
        throw new Error(data.error || `PayPal webhook registration failed (${res.status}).`);
      }
      await refreshBilling();
      return {
        webhookId: data.webhookId,
        webhookUrl: data.webhookUrl || '',
        created: Boolean(data.created),
        report: data.report,
        planMappings: data.planMappings,
        capabilities: data.capabilities,
      };
    },
    [workspace, getAuthHeaders, fetchBillingWithOrgSyncRetry, refreshBilling]
  );

  const refreshIntelligence = useCallback(async () => {
    if (!workspace || isBackendDemoBlocked()) return;
    setIntelligenceLoading(true);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch(
        `/api/v1/intelligence/overview?orgId=${encodeURIComponent(workspace.organization.id)}`,
        { headers }
      );
      if (res.ok) {
        const data = (await res.json()) as IntelligenceOverviewResponse;
        setIntelligenceOverview(data.overview ?? null);
        setIntelligenceIncidents(Array.isArray(data.incidents) ? data.incidents : []);
        setIntelligenceRecommendations(
          Array.isArray(data.recommendations) ? data.recommendations : []
        );
        setIntelligenceResponses(
          Array.isArray(data.securityResponses) ? data.securityResponses : []
        );
      }
    } catch {
      // Transient fetch failure should not interrupt workspace operations
    } finally {
      setIntelligenceLoading(false);
    }
  }, [workspace?.organization.id, getAuthHeaders]);

  const applyServerAgentPolicySync = useCallback(
    (payload: { agents?: AgentRecord[]; policies?: PolicyRecord[] }) => {
      if (modeRef.current !== 'demo') return;
      if (!payload.agents && !payload.policies) return;
      setWorkspace((prev) =>
        prev
          ? {
              ...prev,
              ...(Array.isArray(payload.agents) ? { agents: payload.agents } : {}),
              ...(Array.isArray(payload.policies) ? { policies: payload.policies } : {}),
            }
          : prev
      );
    },
    []
  );

  const correlateIntelligenceNow = useCallback(
    async (allowAutoResponse = false) => {
      if (!workspace) throw new Error('Workspace not initialized');
      const headers = await getAuthHeaders();
      const res = await fetch('/api/v1/intelligence/correlate', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          orgId: workspace.organization.id,
          allowAutoResponse,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        agents?: AgentRecord[];
        policies?: PolicyRecord[];
      };
      if (!res.ok) {
        throw new Error(data.error || `Correlation run failed (${res.status}).`);
      }
      applyServerAgentPolicySync(data);
      await refreshIntelligence();
    },
    [workspace, getAuthHeaders, applyServerAgentPolicySync, refreshIntelligence]
  );

  const fetchIncidentDetail = useCallback(
    async (incidentId: string): Promise<IncidentDetailBundle> => {
      if (!workspace) throw new Error('Workspace not initialized');
      const headers = await getAuthHeaders();
      const res = await fetch(
        `/api/v1/intelligence/incidents/${encodeURIComponent(incidentId)}?orgId=${encodeURIComponent(workspace.organization.id)}`,
        { headers }
      );
      const data = (await res.json().catch(() => ({}))) as Partial<IncidentDetailBundle> & {
        error?: string;
      };
      if (!res.ok || !data.incident) {
        throw new Error(data.error || `Failed to load incident details (${res.status}).`);
      }
      return data as IncidentDetailBundle;
    },
    [workspace, getAuthHeaders]
  );

  const updateIncident = useCallback(
    async (
      incidentId: string,
      patch: {
        status?: IncidentStatus;
        assigneeUid?: string | null;
        assigneeEmail?: string | null;
        note?: string;
      }
    ): Promise<SecurityIncidentRecord> => {
      if (!workspace) throw new Error('Workspace not initialized');
      const headers = await getAuthHeaders();
      const res = await fetch(
        `/api/v1/intelligence/incidents/${encodeURIComponent(incidentId)}`,
        {
          method: 'PATCH',
          headers,
          body: JSON.stringify({
            orgId: workspace.organization.id,
            ...patch,
          }),
        }
      );
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        incident?: SecurityIncidentRecord;
      };
      if (!res.ok || !data.incident) {
        throw new Error(data.error || `Failed to update incident (${res.status}).`);
      }
      await refreshIntelligence();
      return data.incident;
    },
    [workspace, getAuthHeaders, refreshIntelligence]
  );

  const updateResponsePolicy = useCallback(
    async (patch: {
      mode?: ResponseMode;
      enabledActions?: ResponseActionType[];
      autoContainSeverity?: 'HIGH' | 'CRITICAL';
      maxAutoActionsPerHour?: number;
      requireApprovalForCriticalKeys?: boolean;
    }): Promise<OrgResponsePolicy> => {
      if (!workspace) throw new Error('Workspace not initialized');
      const headers = await getAuthHeaders();
      const res = await fetch('/api/v1/intelligence/response-policy', {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          orgId: workspace.organization.id,
          ...patch,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        responsePolicy?: OrgResponsePolicy;
      };
      if (!res.ok || !data.responsePolicy) {
        throw new Error(data.error || `Failed to update response policy (${res.status}).`);
      }
      await refreshIntelligence();
      return data.responsePolicy;
    },
    [workspace, getAuthHeaders, refreshIntelligence]
  );

  const executeSecurityResponse = useCallback(
    async (input: {
      actionType: ResponseActionType;
      targetType?: 'agent' | 'policy' | 'incident' | 'organization';
      targetId: string;
      incidentId?: string;
      recommendationId?: string;
      reason?: string;
      actionPayload?: Record<string, unknown>;
    }): Promise<{ response: SecurityResponseRecord }> => {
      if (!workspace) throw new Error('Workspace not initialized');
      const headers = await getAuthHeaders();
      const res = await fetch('/api/v1/intelligence/responses/execute', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          orgId: workspace.organization.id,
          ...input,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        response?: SecurityResponseRecord;
        agents?: AgentRecord[];
        policies?: PolicyRecord[];
      };
      if (!res.ok || !data.response) {
        throw new Error(data.error || `Response action failed (${res.status}).`);
      }
      applyServerAgentPolicySync(data);
      await refreshIntelligence();
      return { response: data.response };
    },
    [workspace, getAuthHeaders, applyServerAgentPolicySync, refreshIntelligence]
  );

  const approveSecurityResponse = useCallback(
    async (
      responseId: string,
      decision: 'approved' | 'rejected',
      note?: string
    ): Promise<SecurityResponseRecord> => {
      if (!workspace) throw new Error('Workspace not initialized');
      const headers = await getAuthHeaders();
      const res = await fetch(
        `/api/v1/intelligence/responses/${encodeURIComponent(responseId)}/approve`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            orgId: workspace.organization.id,
            decision,
            note,
          }),
        }
      );
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        response?: SecurityResponseRecord;
        agents?: AgentRecord[];
        policies?: PolicyRecord[];
      };
      if (!res.ok || !data.response) {
        throw new Error(data.error || `Approval decision failed (${res.status}).`);
      }
      applyServerAgentPolicySync(data);
      await refreshIntelligence();
      return data.response;
    },
    [workspace, getAuthHeaders, applyServerAgentPolicySync, refreshIntelligence]
  );

  const rollbackSecurityResponse = useCallback(
    async (
      responseId: string,
      reason?: string
    ): Promise<{ summary: string; response: SecurityResponseRecord }> => {
      if (!workspace) throw new Error('Workspace not initialized');
      const headers = await getAuthHeaders();
      const res = await fetch(
        `/api/v1/intelligence/responses/${encodeURIComponent(responseId)}/rollback`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            orgId: workspace.organization.id,
            reason,
          }),
        }
      );
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        summary?: string;
        response?: SecurityResponseRecord;
        agents?: AgentRecord[];
        policies?: PolicyRecord[];
      };
      if (!res.ok || !data.response) {
        throw new Error(data.error || `Response rollback failed (${res.status}).`);
      }
      applyServerAgentPolicySync(data);
      await refreshIntelligence();
      return {
        summary: data.summary || 'Rollback applied.',
        response: data.response,
      };
    },
    [workspace, getAuthHeaders, applyServerAgentPolicySync, refreshIntelligence]
  );

  useEffect(() => {
    if (mode !== 'demo' && mode !== 'firebase') return;
    if (mode === 'demo' && serverDemoAuthEnabled === null) return;
    if (mode === 'demo' && serverDemoAuthEnabled === false) {
      refreshBilling();
      return;
    }
    refreshSystemHealth();
    refreshDlq();
    refreshGatewayExecutions();
    refreshIntelligence();
    refreshBilling();
    const timer = setInterval(() => {
      refreshSystemHealth();
      refreshDlq();
      refreshGatewayExecutions();
      refreshIntelligence();
    }, 15_000);
    return () => clearInterval(timer);
  }, [
    mode,
    serverDemoAuthEnabled,
    refreshSystemHealth,
    refreshDlq,
    refreshGatewayExecutions,
    refreshIntelligence,
    refreshBilling,
  ]);

  const syncGateway = useCallback(
    async (
      org: OrganizationRecord,
      members: OrgMemberRecord[],
      agents: AgentRecord[],
      policies: PolicyRecord[],
      approvals: ApprovalRequestRecord[],
      pricing: ModelPricingTable
    ) => {
      if (isBackendDemoBlocked()) return;
      try {
        const headers = await getAuthHeaders();
        const res = await fetch('/api/v1/gateway/sync', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            organization: org,
            members,
            agents,
            policies,
            approvals,
            customPricing: pricing,
          }),
        });
        if (!res.ok) return;
        const data = (await res.json().catch(() => ({}))) as {
          approvals?: ApprovalRequestRecord[];
        };
        if (Array.isArray(data.approvals) && data.approvals.length > 0) {
          const serverApprovals = data.approvals;
          if (modeRef.current === 'demo') {
            setWorkspace((prev) => {
              if (!prev || prev.organization.id !== org.id) return prev;
              const reconciled = reconcileWorkspaceApprovals(
                prev.approvals,
                prev.events,
                serverApprovals
              );
              if (!reconciled.changed) return prev;
              return {
                ...prev,
                approvals: reconciled.approvals,
                events: reconciled.events,
              };
            });
          } else {
            const reconciled = reconcileWorkspaceApprovals(
              approvals,
              [],
              serverApprovals
            );
            if (reconciled.changed) {
              setWorkspace((prev) => {
                if (!prev || prev.organization.id !== org.id) return prev;
                const liveReconciled = reconcileWorkspaceApprovals(
                  prev.approvals,
                  prev.events,
                  serverApprovals
                );
                if (!liveReconciled.changed) return prev;
                return {
                  ...prev,
                  approvals: liveReconciled.approvals,
                  events: liveReconciled.events,
                };
              });
              for (const upd of reconciled.reconciledUpdates) {
                try {
                  await updateDoc(doc(db, 'organizations', org.id, 'approvals', upd.approval.id), {
                    status: upd.approval.status,
                    executionOutcome: upd.approval.executionOutcome,
                    decidedByUid: upd.approval.decidedByUid,
                    decidedByEmail: upd.approval.decidedByEmail,
                    decisionNote: upd.approval.decisionNote,
                    ...(upd.approval.executionReceipt
                      ? { executionReceipt: upd.approval.executionReceipt }
                      : {}),
                    updatedAt: serverTimestamp(),
                  });
                  if (upd.eventId && upd.eventDecision) {
                    await updateDoc(doc(db, 'organizations', org.id, 'events', upd.eventId), {
                      decision: upd.eventDecision,
                    }).catch(() => {});
                  }
                } catch (err) {
                  console.warn('Skipped Firestore approval reconciliation write:', err);
                }
              }
            }
          }
        }
      } catch (err) {
        console.error('Gateway sync failed:', err);
      }
    },
    [getAuthHeaders]
  );

  useEffect(() => {
    if (!workspace) return;
    if (mode !== 'demo' && mode !== 'firebase') return;
    if (mode === 'demo' && serverDemoAuthEnabled !== true) return;
    syncGateway(
      workspace.organization,
      workspace.members,
      workspace.agents,
      workspace.policies,
      workspace.approvals,
      modelPricing
    );
  }, [
    workspace?.organization,
    workspace?.members,
    workspace?.agents,
    workspace?.policies,
    workspace?.approvals,
    modelPricing,
    mode,
    syncGateway,
  ]);

  const bootstrapFirebaseOrg = useCallback(
    async (firebaseUser: User, preferredOrgName?: string): Promise<string> => {
      const userRef = doc(db, 'users', firebaseUser.uid);
      let userSnap;
      try {
        userSnap = await runFirestoreWithOfflineRetry(() => getDoc(userRef));
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, `users/${firebaseUser.uid}`);
      }

      const displayName =
        firebaseUser.displayName?.trim() ||
        firebaseUser.email?.split('@')[0] ||
        'Security Administrator';
      const email = firebaseUser.email || 'admin@sentinel.local';
      let orgId = resolveTargetOrgId(
        firebaseUser.uid,
        userSnap.exists() ? userSnap.data().defaultOrgId : undefined
      );

      if (!userSnap.exists()) {
        try {
          await runFirestoreWithOfflineRetry(() =>
            setDoc(userRef, {
              uid: firebaseUser.uid,
              email,
              displayName,
              defaultOrgId: orgId,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            })
          );
        } catch (error) {
          handleFirestoreError(error, OperationType.CREATE, `users/${firebaseUser.uid}`);
        }
      } else if (!userSnap.data().defaultOrgId) {
        try {
          await runFirestoreWithOfflineRetry(() =>
            updateDoc(userRef, {
              defaultOrgId: orgId,
              updatedAt: serverTimestamp(),
            })
          );
        } catch (error) {
          handleFirestoreError(error, OperationType.UPDATE, `users/${firebaseUser.uid}`);
        }
      }

      const orgRef = doc(db, 'organizations', orgId);
      let orgExists = false;
      try {
        const orgSnap = await runFirestoreWithOfflineRetry(() => getDoc(orgRef));
        orgExists = orgSnap.exists();
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, `organizations/${orgId}`);
      }

      if (!orgExists) {
        const orgDisplayName =
          preferredOrgName?.trim() || `${displayName} Workspace`;
        const slug = deriveDefaultOrgSlug(firebaseUser.uid, preferredOrgName);
        try {
          await setDoc(orgRef, {
            id: orgId,
            name: orgDisplayName.slice(0, 100),
            slug,
            ownerId: firebaseUser.uid,
            plan: 'STARTER',
            monthlyBudgetUsd: 1000,
            rateLimitPerMinute: 60,
            approvalTtlMinutes: 60,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          await setDoc(doc(db, 'organizations', orgId, 'members', firebaseUser.uid), {
            uid: firebaseUser.uid,
            ownerUid: firebaseUser.uid,
            email,
            displayName,
            role: 'admin',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });

          const defaultPolicies: Array<{
            id: string;
            name: string;
            actionCategory: ActionCategory;
            effect: PolicyEffect;
            maxCostPerCallUsd: number;
            description: string;
          }> = [
            {
              id: 'pol_default_fin',
              name: 'Require Approval for Financial Mutations',
              actionCategory: 'financial_tx',
              effect: 'require_approval',
              maxCostPerCallUsd: 2.0,
              description: 'Enforces human authorization before financial or billing tool calls.',
            },
            {
              id: 'pol_default_cred',
              name: 'Deny Secret & Credential Reads',
              actionCategory: 'credential_access',
              effect: 'deny',
              maxCostPerCallUsd: 0.5,
              description: 'Blocks direct agent access to vaults, keys, and secret material.',
            },
          ];

          for (const p of defaultPolicies) {
            await setDoc(doc(db, 'organizations', orgId, 'policies', p.id), {
              id: p.id,
              orgId,
              ownerUid: firebaseUser.uid,
              name: p.name,
              targetAgentId: 'all',
              actionCategory: p.actionCategory,
              effect: p.effect,
              maxCostPerCallUsd: p.maxCostPerCallUsd,
              enabled: true,
              description: p.description,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }

          const logId = makeId('aud');
          const createdAtMs = Date.now();
          const prevHash = '0'.repeat(64);
          const entryHash = await computeAuditEntryHash(prevHash, {
            id: logId,
            orgId,
            ownerUid: firebaseUser.uid,
            actorUid: firebaseUser.uid,
            actorEmail: email,
            action: 'ORGANIZATION_CREATED',
            targetType: 'organization',
            targetId: orgId,
            severity: 'LOW',
            summary: `Initialized SENTINEL control center for ${orgDisplayName}.`,
            createdAtMs,
          });

          await setDoc(doc(db, 'organizations', orgId, 'auditLogs', logId), {
            id: logId,
            orgId,
            ownerUid: firebaseUser.uid,
            actorUid: firebaseUser.uid,
            actorEmail: email,
            action: 'ORGANIZATION_CREATED',
            targetType: 'organization',
            targetId: orgId,
            severity: 'LOW',
            summary: `Initialized SENTINEL control center for ${orgDisplayName}.`,
            prevHash,
            entryHash,
            createdAt: serverTimestamp(),
          });
        } catch (error) {
          handleFirestoreError(error, OperationType.WRITE, `organizations/${orgId}`);
        }
      } else {
        // Ensure member record exists for the owner even if partial bootstrap occurred previously
        const memberRef = doc(db, 'organizations', orgId, 'members', firebaseUser.uid);
        try {
          const memberSnap = await getDoc(memberRef);
          if (!memberSnap.exists()) {
            await setDoc(memberRef, {
              uid: firebaseUser.uid,
              ownerUid: firebaseUser.uid,
              email,
              displayName,
              role: 'admin',
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
        } catch {
          // Non-fatal if member record is already governed by tenant admin
        }
      }

      return orgId;
    },
    []
  );

  const activateAuthenticatedUser = useCallback(
    async (fbUser: User) => {
      if (!fbUser.emailVerified) {
        setPendingVerificationUser(fbUser);
        setUser(null);
        setActiveOrgId(null);
        if (modeRef.current !== 'demo') {
          setWorkspace(null);
          setMode('unauthenticated');
        }
        return;
      }

      setPendingVerificationUser(null);
      setMode('loading');
      setLoadingData(true);
      setErrorMessage(null);
      try {
        const resolvedOrgId = await bootstrapFirebaseOrg(
          fbUser,
          pendingWorkspaceNameRef.current
        );
        pendingWorkspaceNameRef.current = undefined;
        setActiveOrgId(resolvedOrgId);
        setUser(fbUser);
        setMode('firebase');
      } catch (err) {
        const msg = mapFirebaseAuthError(err, window.location.hostname);
        setErrorMessage(msg);
        setUser(null);
        setActiveOrgId(null);
        setWorkspace(null);
        setMode('unauthenticated');
      } finally {
        setLoadingData(false);
      }
    },
    [bootstrapFirebaseOrg]
  );

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1') {
      return;
    }

    let active = true;
    let unsub: (() => void) | null = null;

    (async () => {
      await ensureAuthPersistence();
      if (!active) return;

      void getRedirectResult(auth).catch((err) => {
        if (active) {
          setErrorMessage(mapFirebaseAuthError(err, window.location.hostname));
        }
      });

      unsub = onAuthStateChanged(auth, async (fbUser) => {
        if (!active) return;
        if (!fbUser) {
          setUser(null);
          setPendingVerificationUser(null);
          setActiveOrgId(null);
          setMode((prev) => (prev === 'demo' ? 'demo' : 'unauthenticated'));
          if (modeRef.current !== 'demo') {
            setWorkspace(null);
          }
          return;
        }
        await activateAuthenticatedUser(fbUser);
      });
    })();

    return () => {
      active = false;
      unsub?.();
    };
  }, [activateAuthenticatedUser]);

  useEffect(() => {
    if (mode !== 'firebase' || !user) return;

    const orgId = activeOrgId || resolveTargetOrgId(user.uid);
    let active = true;

    const initialOrg: OrganizationRecord = {
      id: orgId,
      name: `${user.displayName || 'Enterprise'} Workspace`,
      slug: deriveDefaultOrgSlug(user.uid),
      ownerId: user.uid,
      plan: 'STARTER',
      monthlyBudgetUsd: 1000,
      rateLimitPerMinute: 60,
      approvalTtlMinutes: 60,
      createdAtMs: Date.now(),
      updatedAtMs: Date.now(),
    };

    setWorkspace((prev) =>
      prev && prev.organization.id === orgId
        ? prev
        : {
            organization: initialOrg,
            members: [],
            agents: [],
            policies: [],
            events: [],
            approvals: [],
            alerts: [],
            auditLogs: [],
            integrations: [],
          }
    );

    const unsubs: Array<() => void> = [];

    unsubs.push(
      onSnapshot(
        doc(db, 'organizations', orgId),
        (snap) => {
          if (!active || !snap.exists()) return;
          const d = snap.data();
          setWorkspace((prev) =>
            prev
              ? {
                  ...prev,
                  organization: {
                    id: d.id,
                    name: d.name,
                    slug: d.slug,
                    ownerId: d.ownerId,
                    plan: normalizePlan(d.plan),
                    monthlyBudgetUsd: d.monthlyBudgetUsd,
                    rateLimitPerMinute: d.rateLimitPerMinute,
                    approvalTtlMinutes: typeof d.approvalTtlMinutes === 'number' ? d.approvalTtlMinutes : 60,
                    retentionDays: typeof d.retentionDays === 'number' ? d.retentionDays : 90,
                    autoBlockThreshold: typeof d.autoBlockThreshold === 'number' ? d.autoBlockThreshold : 95,
                    createdAtMs: tsToMs(d.createdAt),
                    updatedAtMs: tsToMs(d.updatedAt),
                  },
                }
              : prev
          );
        },
        (err) => {
          if (!active) return;
          console.error(`Firestore org listener error (${orgId}):`, err);
          setErrorMessage(mapFirebaseAuthError(err, window.location.hostname));
        }
      )
    );

    const subscribeList = <T extends { createdAtMs?: number }>(
      subcol: string,
      mapDoc: (d: Record<string, any>) => T,
      apply: (items: T[], prev: SentinelWorkspaceState) => SentinelWorkspaceState
    ) => {
      // Single-field where query avoids missing Firestore composite index failures; sort descending client-side.
      const q = query(
        collection(db, 'organizations', orgId, subcol),
        where('ownerUid', '==', user.uid),
        limit(150)
      );
      unsubs.push(
        onSnapshot(
          q,
          (snap) => {
            if (!active) return;
            const items = snap.docs
              .map((docSnap) => mapDoc(docSnap.data()))
              .sort((a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0));
            setWorkspace((prev) => (prev ? apply(items, prev) : prev));
          },
          (err) => {
            if (!active) return;
            console.error(`Firestore subcollection listener error (${subcol}):`, err);
            setErrorMessage(mapFirebaseAuthError(err, window.location.hostname));
          }
        )
      );
    };

    subscribeList(
      'members',
      (d) => ({
        uid: d.uid,
        ownerUid: d.ownerUid,
        email: d.email,
        displayName: d.displayName,
        role: d.role,
        createdAtMs: tsToMs(d.createdAt),
        updatedAtMs: tsToMs(d.updatedAt),
      }),
      (members, prev) => ({ ...prev, members })
    );

    subscribeList(
      'agents',
      (d) => ({
        id: d.id,
        orgId: d.orgId,
        ownerUid: d.ownerUid,
        name: d.name,
        identityCode: d.identityCode,
        project: d.project,
        environment: d.environment,
        model: d.model,
        status: normalizeAgentStatus(String(d.status || 'ACTIVE')),
        riskScore: d.riskScore,
        apiKeyPrefix: d.apiKeyPrefix,
        apiKeyHash: d.apiKeyHash,
        keyRevoked: Boolean(d.keyRevoked),
        description: d.description || '',
        totalRequests: d.totalRequests ?? 0,
        failedRequests: d.failedRequests ?? 0,
        avgLatencyMs: d.avgLatencyMs ?? 0,
        estimatedCostUsd: d.estimatedCostUsd ?? 0,
        credentialExpiresAtMs:
          typeof d.credentialExpiresAtMs === 'number' ? d.credentialExpiresAtMs : undefined,
        allowedCategories: Array.isArray(d.allowedCategories) ? d.allowedCategories : undefined,
        allowedToolPatterns: Array.isArray(d.allowedToolPatterns)
          ? d.allowedToolPatterns
          : undefined,
        allowedResourcePatterns: Array.isArray(d.allowedResourcePatterns)
          ? d.allowedResourcePatterns
          : undefined,
        deniedToolPatterns: Array.isArray(d.deniedToolPatterns)
          ? d.deniedToolPatterns
          : undefined,
        allowedPermissions: Array.isArray(d.allowedPermissions)
          ? d.allowedPermissions
          : undefined,
        lastSeenAtMs: tsToMs(d.lastSeenAt),
        createdAtMs: tsToMs(d.createdAt),
        updatedAtMs: tsToMs(d.updatedAt),
      }),
      (agents, prev) => ({ ...prev, agents })
    );

    subscribeList(
      'policies',
      (d) => ({
        id: d.id,
        orgId: d.orgId,
        ownerUid: d.ownerUid,
        name: d.name,
        targetAgentId: d.targetAgentId,
        actionCategory: d.actionCategory,
        effect: d.effect,
        maxCostPerCallUsd: d.maxCostPerCallUsd,
        enabled: d.enabled,
        description: d.description,
        resourcePattern: d.resourcePattern || '*',
        toolPattern: d.toolPattern || '*',
        allowedHoursUtc: d.allowedHoursUtc || '24/7',
        ...(Array.isArray(d.allowedEnvironments) ? { allowedEnvironments: d.allowedEnvironments } : {}),
        ...(Array.isArray(d.allowedIpPrefixes) ? { allowedIpPrefixes: d.allowedIpPrefixes } : {}),
        ...(Array.isArray(d.requiredPermissions) ? { requiredPermissions: d.requiredPermissions } : {}),
        version: typeof d.version === 'number' ? d.version : 1,
        createdAtMs: tsToMs(d.createdAt),
        updatedAtMs: tsToMs(d.updatedAt),
      }),
      (policies, prev) => ({ ...prev, policies })
    );

    subscribeList(
      'events',
      (d) => ({
        id: d.id,
        orgId: d.orgId,
        ownerUid: d.ownerUid,
        agentId: d.agentId,
        agentName: d.agentName,
        eventType: d.eventType,
        actionCategory: d.actionCategory,
        toolName: d.toolName,
        targetResource: d.targetResource,
        decision: d.decision,
        riskLevel: normalizeRiskLevel(String(d.riskLevel || 'LOW')),
        riskReasons: Array.isArray(d.riskReasons) ? d.riskReasons : [],
        model: d.model,
        tokensInput: d.tokensInput,
        tokensOutput: d.tokensOutput,
        estimatedCostUsd: d.estimatedCostUsd,
        latencyMs: d.latencyMs,
        payloadSummary: d.payloadSummary,
        correlationId: d.correlationId,
        triggeredPolicyId: d.triggeredPolicyId,
        createdAtMs: tsToMs(d.createdAt),
      }),
      (events, prev) => ({ ...prev, events })
    );

    subscribeList(
      'approvals',
      (d) => ({
        id: d.id,
        orgId: d.orgId,
        ownerUid: d.ownerUid,
        eventId: d.eventId,
        agentId: d.agentId,
        agentName: d.agentName,
        toolName: d.toolName,
        actionCategory: d.actionCategory,
        targetResource: d.targetResource,
        riskLevel: normalizeRiskLevel(String(d.riskLevel || 'HIGH')),
        justification: d.justification,
        status: d.status,
        executionOutcome: d.executionOutcome || (d.status === 'rejected' ? 'denied' : 'held'),
        decidedByUid: d.decidedByUid || '',
        decidedByEmail: d.decidedByEmail || '',
        decisionNote: d.decisionNote || '',
        expiresAtMs: typeof d.expiresAtMs === 'number' ? d.expiresAtMs : tsToMs(d.createdAt) + 3_600_000,
        correlationId: d.correlationId,
        executionReceipt: d.executionReceipt,
        createdAtMs: tsToMs(d.createdAt),
        updatedAtMs: tsToMs(d.updatedAt),
      }),
      (approvals, prev) => ({ ...prev, approvals })
    );

    subscribeList(
      'alerts',
      (d) => ({
        id: d.id,
        orgId: d.orgId,
        ownerUid: d.ownerUid,
        eventId: d.eventId,
        agentId: d.agentId,
        agentName: d.agentName,
        severity: normalizeRiskLevel(String(d.severity || 'HIGH')),
        title: d.title,
        explanation: d.explanation,
        evidence: d.evidence || `${d.agentName} · Event ${d.eventId}`,
        recommendedResponse: d.recommendedResponse || 'Inspect event telemetry and verify agent permissions.',
        status: d.status,
        resolvedByUid: d.resolvedByUid || '',
        createdAtMs: tsToMs(d.createdAt),
        updatedAtMs: tsToMs(d.updatedAt),
      }),
      (alerts, prev) => ({ ...prev, alerts })
    );

    subscribeList(
      'auditLogs',
      (d) => ({
        id: d.id,
        orgId: d.orgId,
        ownerUid: d.ownerUid,
        actorUid: d.actorUid,
        actorEmail: d.actorEmail,
        action: d.action,
        targetType: d.targetType,
        targetId: d.targetId,
        severity: normalizeRiskLevel(String(d.severity || 'LOW')),
        summary: d.summary,
        prevHash: d.prevHash || '',
        entryHash: d.entryHash || '',
        entryMac: typeof d.entryMac === 'string' ? d.entryMac : undefined,
        canonicalVersion: (d.canonicalVersion === 2 ? 2 : 1) as 1 | 2,
        correlationId: d.correlationId,
        policyVersion: d.policyVersion,
        executionId: typeof d.executionId === 'string' ? d.executionId : undefined,
        requestDigest: typeof d.requestDigest === 'string' ? d.requestDigest : undefined,
        resultDigest: typeof d.resultDigest === 'string' ? d.resultDigest : undefined,
        executionReceipt: typeof d.executionReceipt === 'string' ? d.executionReceipt : undefined,
        createdAtMs: tsToMs(d.createdAt),
      }),
      (auditLogs, prev) => ({ ...prev, auditLogs })
    );

    subscribeList(
      'integrations',
      (d) => ({
        id: d.id,
        orgId: d.orgId,
        ownerUid: d.ownerUid,
        provider: d.provider,
        category: d.category || 'alerting',
        name: d.name,
        endpointHost: d.endpointHost,
        configured: d.configured,
        enabled: d.enabled,
        lastTestedAtMs: typeof d.lastTestedAtMs === 'number' ? d.lastTestedAtMs : 0,
        eventsSubscribed: Array.isArray(d.eventsSubscribed) ? d.eventsSubscribed : [],
        createdAtMs: tsToMs(d.createdAt),
        updatedAtMs: tsToMs(d.updatedAt),
      }),
      (integrations, prev) => ({ ...prev, integrations })
    );

    return () => {
      active = false;
      for (const unsub of unsubs) unsub();
    };
  }, [mode, user, activeOrgId]);

  // Real-time Server-Sent Events (SSE) subscription
  const orgIdForStream = workspace?.organization.id ?? '';
  useEffect(() => {
    if (!orgIdForStream || (mode !== 'demo' && mode !== 'firebase')) return;
    if (mode === 'demo' && serverDemoAuthEnabled !== true) return;

    let cancelled = false;
    let es: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = async () => {
      const headers = await getAuthHeaders();
      const ticketRes = await fetch('/api/v1/events/stream-ticket', {
        method: 'POST',
        headers,
        body: JSON.stringify({ orgId: orgIdForStream }),
      });
      if (!ticketRes.ok) {
        if (!cancelled) {
          setSseConnected(false);
          if (ticketRes.status !== 401 && ticketRes.status !== 403) {
            reconnectTimer = setTimeout(() => {
              if (!cancelled) connect().catch(() => {});
            }, 5000);
          }
        }
        return;
      }
      const ticketData = (await ticketRes.json()) as { ticket?: string };
      if (cancelled || !ticketData.ticket) return;

      const streamUrl = `/api/v1/events/stream?orgId=${encodeURIComponent(orgIdForStream)}&ticket=${encodeURIComponent(ticketData.ticket)}`;
      es = new EventSource(streamUrl);

      es.addEventListener('connected', () => {
        if (!cancelled) setSseConnected(true);
      });

      es.addEventListener('ingested', async (msg) => {
        try {
          const parsed = JSON.parse((msg as MessageEvent).data) as {
            event: ActivityEventRecord;
            approval: ApprovalRequestRecord | null;
            alert: SecurityAlertRecord | null;
          };

          if (modeRef.current === 'demo') {
            setWorkspace((prev) => {
              if (!prev) return prev;
              const exists = prev.events.some((e) => e.id === parsed.event.id);
              if (exists) return prev;
              return {
                ...prev,
                events: [parsed.event, ...prev.events].slice(0, 150),
                approvals: parsed.approval
                  ? [parsed.approval, ...prev.approvals]
                  : prev.approvals,
                alerts: parsed.alert ? [parsed.alert, ...prev.alerts] : prev.alerts,
                agents: prev.agents.map((a) =>
                  a.id === parsed.event.agentId
                    ? {
                        ...a,
                        totalRequests: a.totalRequests + 1,
                        failedRequests:
                          parsed.event.eventType === 'error' || parsed.event.decision === 'blocked'
                            ? a.failedRequests + 1
                            : a.failedRequests,
                        estimatedCostUsd: Number(
                          (a.estimatedCostUsd + parsed.event.estimatedCostUsd).toFixed(6)
                        ),
                        lastSeenAtMs: parsed.event.createdAtMs,
                        riskScore:
                          parsed.event.riskLevel === 'CRITICAL'
                            ? Math.max(a.riskScore, 88)
                            : parsed.event.riskLevel === 'HIGH'
                              ? Math.max(a.riskScore, 64)
                              : a.riskScore,
                      }
                    : a
                ),
              };
            });
          } else if (auth.currentUser) {
            const evtRef = doc(db, 'organizations', orgIdForStream, 'events', parsed.event.id);
            const existing = await getDoc(evtRef);
            if (!existing.exists()) {
              await setDoc(evtRef, {
                ...parsed.event,
                createdAt: serverTimestamp(),
              });
              if (parsed.approval) {
                await setDoc(
                  doc(db, 'organizations', orgIdForStream, 'approvals', parsed.approval.id),
                  {
                    ...parsed.approval,
                    createdAt: serverTimestamp(),
                    updatedAt: serverTimestamp(),
                  }
                );
              }
              if (parsed.alert) {
                await setDoc(
                  doc(db, 'organizations', orgIdForStream, 'alerts', parsed.alert.id),
                  {
                    ...parsed.alert,
                    createdAt: serverTimestamp(),
                    updatedAt: serverTimestamp(),
                  }
                );
              }
              const agentRef = doc(db, 'organizations', orgIdForStream, 'agents', parsed.event.agentId);
              const agSnap = await getDoc(agentRef);
              if (agSnap.exists()) {
                const cur = agSnap.data();
                await updateDoc(agentRef, {
                  totalRequests: (cur.totalRequests || 0) + 1,
                  failedRequests:
                    parsed.event.eventType === 'error' || parsed.event.decision === 'blocked'
                      ? (cur.failedRequests || 0) + 1
                      : cur.failedRequests || 0,
                  estimatedCostUsd: Number(
                    ((cur.estimatedCostUsd || 0) + parsed.event.estimatedCostUsd).toFixed(6)
                  ),
                  lastSeenAt: serverTimestamp(),
                  updatedAt: serverTimestamp(),
                });
              }
            }
          }
          refreshGatewayExecutions().catch(() => {});
          refreshIntelligence().catch(() => {});
        } catch (err) {
          console.error('Failed to process SSE event:', err);
        }
      });

      es.onerror = () => {
        if (cancelled) return;
        setSseConnected(false);
        es?.close();
        es = null;
        if (!reconnectTimer) {
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            if (!cancelled) connect().catch(() => {});
          }, 5000);
        }
      };
    };

    connect().catch(() => {
      if (!cancelled) setSseConnected(false);
    });

    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      setSseConnected(false);
      es?.close();
    };
  }, [orgIdForStream, mode, serverDemoAuthEnabled, getAuthHeaders]);

  const signInWithGoogle = useCallback(async (workspaceNameHint?: string) => {
    if (authBusyRef.current) return;
    setErrorMessage(null);
    setAuthBusy('google');
    pendingWorkspaceNameRef.current = workspaceNameHint?.trim() || undefined;
    try {
      await ensureAuthPersistence();
      await signInWithPopup(auth, googleAuthProvider);
    } catch (err) {
      const code = extractFirebaseErrorCode(err);
      if (code === 'auth/popup-blocked') {
        try {
          setErrorMessage(mapFirebaseAuthError(err, window.location.hostname));
          await signInWithRedirect(auth, googleAuthProvider);
          return;
        } catch (redirectErr) {
          setErrorMessage(mapFirebaseAuthError(redirectErr, window.location.hostname));
          return;
        }
      }
      setErrorMessage(mapFirebaseAuthError(err, window.location.hostname));
    } finally {
      setAuthBusy(null);
    }
  }, []);

  const signInWithEmail = useCallback(async (email: string, password: string) => {
    if (authBusyRef.current) return;
    const cleanEmail = email.trim();
    if (!cleanEmail || !password) {
      setErrorMessage('Enter both email address and password.');
      return;
    }
    setErrorMessage(null);
    setAuthBusy('email');
    try {
      await ensureAuthPersistence();
      const cred = await signInWithEmailAndPassword(auth, cleanEmail, password);
      if (!cred.user.emailVerified) {
        setPendingVerificationUser(cred.user);
      }
    } catch (err) {
      setErrorMessage(mapFirebaseAuthError(err, window.location.hostname));
    } finally {
      setAuthBusy(null);
    }
  }, []);

  const signUpWithEmail = useCallback(
    async (input: {
      email: string;
      password: string;
      displayName: string;
      workspaceName?: string;
    }) => {
      if (authBusyRef.current) return;
      const cleanEmail = input.email.trim();
      const cleanName = input.displayName.trim();
      if (!cleanEmail || !input.password || !cleanName) {
        setErrorMessage('Provide full name, work email, and password to create your workspace.');
        return;
      }
      setErrorMessage(null);
      setAuthBusy('register');
      pendingWorkspaceNameRef.current = input.workspaceName?.trim() || `${cleanName} Workspace`;
      try {
        await ensureAuthPersistence();
        const cred = await createUserWithEmailAndPassword(auth, cleanEmail, input.password);
        await updateProfile(cred.user, { displayName: cleanName });
        await sendEmailVerification(cred.user);
        setPendingVerificationUser(cred.user);
      } catch (err) {
        setErrorMessage(mapFirebaseAuthError(err, window.location.hostname));
      } finally {
        setAuthBusy(null);
      }
    },
    []
  );

  const resendVerificationEmail = useCallback(async () => {
    const target = auth.currentUser;
    if (!target || authBusyRef.current) return;
    setErrorMessage(null);
    setAuthBusy('verify');
    try {
      await sendEmailVerification(target);
    } catch (err) {
      setErrorMessage(mapFirebaseAuthError(err, window.location.hostname));
    } finally {
      setAuthBusy(null);
    }
  }, []);

  const refreshVerificationStatus = useCallback(async () => {
    const target = auth.currentUser;
    if (!target || authBusyRef.current) return;
    setErrorMessage(null);
    setAuthBusy('verify');
    try {
      await reload(target);
      if (!target.emailVerified) {
        setErrorMessage(
          'Email verification is not detected yet. Open the verification link sent to your inbox, then retry.'
        );
        return;
      }
      await activateAuthenticatedUser(target);
    } catch (err) {
      setErrorMessage(mapFirebaseAuthError(err, window.location.hostname));
    } finally {
      setAuthBusy(null);
    }
  }, [activateAuthenticatedUser]);

  const enterDemoMode = useCallback((customOrgName?: string) => {
    setErrorMessage(null);
    setAgentPlaintextKeys({ ...DEMO_AGENT_KEYS });
    const seed = createDemoWorkspaceState();
    if (customOrgName && customOrgName.trim().length > 0) {
      seed.organization.name = customOrgName.trim();
    }
    setWorkspace(seed);
    setMode('demo');
  }, []);

  const resetDemoMode = useCallback(() => {
    if (modeRef.current !== 'demo') return;
    setAgentPlaintextKeys({ ...DEMO_AGENT_KEYS });
    const fresh = createDemoWorkspaceState();
    setWorkspace(fresh);
    setLastIssuedKey(null);
    setGatewayExecutions([]);
    setExecutionSummary(null);
    getAuthHeaders()
      .then((headers) =>
        fetch('/api/v1/gateway/sync', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            organization: fresh.organization,
            members: fresh.members,
            agents: fresh.agents,
            policies: fresh.policies,
            approvals: fresh.approvals,
            customPricing: modelPricing,
            resetRateLimits: true,
          }),
        })
      )
      .then(() => Promise.all([refreshBilling(), refreshIntelligence()]))
      .catch(() => {});
  }, [getAuthHeaders, modelPricing, refreshBilling, refreshIntelligence]);

  const logout = useCallback(async () => {
    setLastIssuedKey(null);
    setGatewayExecutions([]);
    setExecutionSummary(null);
    setIntelligenceOverview(null);
    setIntelligenceIncidents([]);
    setIntelligenceRecommendations([]);
    setIntelligenceResponses([]);
    setBillingStatus(null);
    setPendingVerificationUser(null);
    setActiveOrgId(null);
    setErrorMessage(null);
    if (auth.currentUser || modeRef.current === 'firebase') {
      await signOut(auth).catch(() => {});
    }
    setUser(null);
    setWorkspace(null);
    setMode('unauthenticated');
  }, []);

  const appendAudit = useCallback(
    async (
      orgId: string,
      ownerUid: string,
      action: string,
      targetType: AuditLogRecord['targetType'],
      targetId: string,
      summary: string,
      severity: RiskLevel = 'LOW'
    ) => {
      const logId = makeId('aud');
      const actorUid =
        modeRef.current === 'demo' ? 'demo_admin_uid' : auth.currentUser?.uid || 'unknown';
      const actorEmail =
        modeRef.current === 'demo'
          ? 'secops@northstar-demo.io'
          : auth.currentUser?.email || 'admin@sentinel.local';
      const now = Date.now();
      const prevHash = workspace?.auditLogs[0]?.entryHash || '0'.repeat(64);
      const entryHash = await computeAuditEntryHash(prevHash, {
        id: logId,
        orgId,
        ownerUid,
        actorUid,
        actorEmail,
        action,
        targetType,
        targetId,
        severity,
        summary,
        createdAtMs: now,
      });

      const record: AuditLogRecord = {
        id: logId,
        orgId,
        ownerUid,
        actorUid,
        actorEmail,
        action,
        targetType,
        targetId,
        severity,
        summary,
        prevHash,
        entryHash,
        createdAtMs: now,
      };

      if (modeRef.current === 'demo') {
        setWorkspace((prev) =>
          prev ? { ...prev, auditLogs: [record, ...prev.auditLogs] } : prev
        );
      } else {
        try {
          await setDoc(doc(db, 'organizations', orgId, 'auditLogs', logId), {
            id: logId,
            orgId,
            ownerUid,
            actorUid,
            actorEmail,
            action,
            targetType,
            targetId,
            severity,
            summary,
            prevHash,
            entryHash,
            createdAt: serverTimestamp(),
          });
        } catch (error) {
          handleFirestoreError(error, OperationType.CREATE, `organizations/${orgId}/auditLogs`);
        }
      }
    },
    [workspace?.auditLogs]
  );

  const registerAgent = useCallback(
    async (input: {
      name: string;
      identityCode: string;
      project: string;
      environment: AgentEnvironment;
      model: string;
      description: string;
    }) => {
      if (!workspace) throw new Error('Workspace not initialized');
      const headers = await getAuthHeaders();
      const keyRes = await fetch('/api/v1/keys/generate', {
        method: 'POST',
        headers,
        body: JSON.stringify({ orgId: workspace.organization.id }),
      });
      if (!keyRes.ok) {
        const errBody = (await keyRes.json().catch(() => ({}))) as { error?: string };
        throw new Error(
          errBody.error || `Failed to generate cryptographic agent credential (${keyRes.status}).`
        );
      }
      const keyData = (await keyRes.json()) as {
        plaintextKeyOnce: string;
        apiKeyPrefix: string;
        apiKeyHash: string;
      };

      const now = Date.now();
      const agentId = makeId('agt');
      const orgId = workspace.organization.id;
      const ownerUid = workspace.organization.ownerId;

      const agent: AgentRecord = {
        id: agentId,
        orgId,
        ownerUid,
        name: input.name.trim(),
        identityCode: input.identityCode.trim(),
        project: input.project.trim(),
        environment: input.environment,
        model: input.model,
        status: 'ACTIVE',
        riskScore: 10,
        apiKeyPrefix: keyData.apiKeyPrefix,
        apiKeyHash: keyData.apiKeyHash,
        keyRevoked: false,
        description: input.description.trim(),
        totalRequests: 0,
        failedRequests: 0,
        avgLatencyMs: 0,
        estimatedCostUsd: 0,
        lastSeenAtMs: now,
        createdAtMs: now,
        updatedAtMs: now,
      };

      if (modeRef.current === 'demo') {
        setWorkspace((prev) => (prev ? { ...prev, agents: [agent, ...prev.agents] } : prev));
      } else {
        try {
          await setDoc(doc(db, 'organizations', orgId, 'agents', agentId), {
            id: agent.id,
            orgId: agent.orgId,
            ownerUid: agent.ownerUid,
            name: agent.name,
            identityCode: agent.identityCode,
            project: agent.project,
            environment: agent.environment,
            model: agent.model,
            status: agent.status,
            riskScore: agent.riskScore,
            apiKeyPrefix: agent.apiKeyPrefix,
            apiKeyHash: agent.apiKeyHash,
            keyRevoked: agent.keyRevoked,
            description: agent.description,
            totalRequests: agent.totalRequests,
            failedRequests: agent.failedRequests,
            avgLatencyMs: agent.avgLatencyMs,
            estimatedCostUsd: agent.estimatedCostUsd,
            lastSeenAt: serverTimestamp(),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } catch (error) {
          handleFirestoreError(error, OperationType.CREATE, `organizations/${orgId}/agents/${agentId}`);
        }
      }

      setAgentPlaintextKeys((prev) => ({ ...prev, [agentId]: keyData.plaintextKeyOnce }));
      setLastIssuedKey({ agentName: agent.name, plaintextKey: keyData.plaintextKeyOnce });
      await appendAudit(
        orgId,
        ownerUid,
        'AGENT_REGISTERED',
        'agent',
        agentId,
        `Registered AI agent "${agent.name}" (${agent.identityCode}) in ${agent.environment}.`,
        'LOW'
      );
      return { agent, plaintextKeyOnce: keyData.plaintextKeyOnce };
    },
    [workspace, getAuthHeaders, appendAudit]
  );

  const setAgentStatus = useCallback(
    async (agentId: string, status: AgentStatus, reason: string) => {
      if (!workspace) return;
      const orgId = workspace.organization.id;
      const ownerUid = workspace.organization.ownerId;
      const target = workspace.agents.find((a) => a.id === agentId);
      if (!target) return;

      const headers = await getAuthHeaders();
      const statusRes = await fetch(`/api/v1/agents/${encodeURIComponent(agentId)}/status`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ orgId, status }),
      });
      if (!statusRes.ok) {
        const errBody = (await statusRes.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || `Failed to update agent status on gateway (${statusRes.status}).`);
      }

      if (modeRef.current === 'demo') {
        setWorkspace((prev) =>
          prev
            ? {
                ...prev,
                agents: prev.agents.map((a) =>
                  a.id === agentId ? { ...a, status, updatedAtMs: Date.now() } : a
                ),
              }
            : prev
        );
      } else {
        try {
          await updateDoc(doc(db, 'organizations', orgId, 'agents', agentId), {
            status,
            updatedAt: serverTimestamp(),
          });
        } catch (error) {
          handleFirestoreError(error, OperationType.UPDATE, `organizations/${orgId}/agents/${agentId}`);
        }
      }

      await appendAudit(
        orgId,
        ownerUid,
        `AGENT_STATUS_${status}`,
        status === 'BLOCKED' || status === 'PAUSED' || status === 'REVOKED' ? 'emergency' : 'agent',
        agentId,
        `${target.name} status set to ${status}. Reason: ${reason}`,
        status === 'BLOCKED' || status === 'REVOKED' ? 'HIGH' : status === 'PAUSED' ? 'MEDIUM' : 'LOW'
      );
    },
    [workspace, appendAudit, getAuthHeaders]
  );

  const bulkSetAgentStatus = useCallback(
    async (agentIds: string[], status: AgentStatus, reason: string) => {
      if (!workspace || agentIds.length === 0) return;
      const orgId = workspace.organization.id;
      const ownerUid = workspace.organization.ownerId;
      const headers = await getAuthHeaders();

      const succeededIds: string[] = [];
      const failures: string[] = [];
      for (const id of agentIds) {
        const endpoint =
          status === 'REVOKED'
            ? `/api/v1/agents/${encodeURIComponent(id)}/revoke`
            : `/api/v1/agents/${encodeURIComponent(id)}/status`;
        const body = status === 'REVOKED' ? { orgId } : { orgId, status };
        const res = await fetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        });
        if (res.ok) {
          succeededIds.push(id);
        } else {
          const errBody = (await res.json().catch(() => ({}))) as { error?: string };
          failures.push(`${id}: ${errBody.error || `HTTP ${res.status}`}`);
        }
      }

      const idSet = new Set(succeededIds);
      if (succeededIds.length > 0) {
        if (modeRef.current === 'demo') {
          setWorkspace((prev) =>
            prev
              ? {
                  ...prev,
                  agents: prev.agents.map((a) =>
                    idSet.has(a.id)
                      ? {
                          ...a,
                          status,
                          keyRevoked: status === 'REVOKED' ? true : a.keyRevoked,
                          updatedAtMs: Date.now(),
                        }
                      : a
                  ),
                }
              : prev
          );
        } else {
          for (const id of succeededIds) {
            try {
              await updateDoc(doc(db, 'organizations', orgId, 'agents', id), {
                status,
                ...(status === 'REVOKED' ? { keyRevoked: true } : {}),
                updatedAt: serverTimestamp(),
              });
            } catch (error) {
              handleFirestoreError(error, OperationType.UPDATE, `organizations/${orgId}/agents/${id}`);
            }
          }
        }

        await appendAudit(
          orgId,
          ownerUid,
          `EMERGENCY_BULK_${status}`,
          'emergency',
          succeededIds.join(',').slice(0, 120),
          `Bulk set ${succeededIds.length} agent(s) to ${status}. Reason: ${reason}`,
          status === 'REVOKED' || status === 'BLOCKED' ? 'CRITICAL' : 'HIGH'
        );
      }

      if (failures.length > 0) {
        throw new Error(`Bulk containment failed for ${failures.length} agent(s): ${failures.join('; ')}`);
      }
    },
    [workspace, appendAudit, getAuthHeaders]
  );

  const revokeAndBlockAgent = useCallback(
    async (agentId: string, reason: string) => {
      if (!workspace) return;
      const orgId = workspace.organization.id;
      const ownerUid = workspace.organization.ownerId;
      const target = workspace.agents.find((a) => a.id === agentId);
      if (!target) return;

      const headers = await getAuthHeaders();
      const revokeRes = await fetch(`/api/v1/agents/${encodeURIComponent(agentId)}/revoke`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ orgId }),
      });
      if (!revokeRes.ok) {
        const errBody = (await revokeRes.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || `Failed to revoke agent on gateway (${revokeRes.status}).`);
      }

      if (modeRef.current === 'demo') {
        setWorkspace((prev) =>
          prev
            ? {
                ...prev,
                agents: prev.agents.map((a) =>
                  a.id === agentId
                    ? { ...a, status: 'REVOKED', keyRevoked: true, updatedAtMs: Date.now() }
                    : a
                ),
              }
            : prev
        );
      } else {
        try {
          await updateDoc(doc(db, 'organizations', orgId, 'agents', agentId), {
            status: 'REVOKED',
            keyRevoked: true,
            updatedAt: serverTimestamp(),
          });
        } catch (error) {
          handleFirestoreError(error, OperationType.UPDATE, `organizations/${orgId}/agents/${agentId}`);
        }
      }

      await appendAudit(
        orgId,
        ownerUid,
        'EMERGENCY_KEY_REVOKED',
        'emergency',
        agentId,
        `Emergency credential revocation for "${target.name}". Reason: ${reason}`,
        'CRITICAL'
      );
    },
    [workspace, appendAudit, getAuthHeaders]
  );

  const rotateAgentKey = useCallback(
    async (agentId: string) => {
      if (!workspace) throw new Error('Workspace not initialized');
      const orgId = workspace.organization.id;
      const ownerUid = workspace.organization.ownerId;
      const target = workspace.agents.find((a) => a.id === agentId);
      if (!target) throw new Error('Agent not found');

      const headers = await getAuthHeaders();
      const keyRes = await fetch(`/api/v1/agents/${encodeURIComponent(agentId)}/rotate-key`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ orgId }),
      });
      if (!keyRes.ok) throw new Error('Key generation failed.');
      const keyData = (await keyRes.json()) as {
        plaintextKeyOnce: string;
        apiKeyPrefix: string;
        apiKeyHash: string;
      };

      if (modeRef.current === 'demo') {
        setWorkspace((prev) =>
          prev
            ? {
                ...prev,
                agents: prev.agents.map((a) =>
                  a.id === agentId
                    ? {
                        ...a,
                        apiKeyPrefix: keyData.apiKeyPrefix,
                        apiKeyHash: keyData.apiKeyHash,
                        keyRevoked: false,
                        status: a.status === 'BLOCKED' || a.status === 'REVOKED' ? 'PAUSED' : a.status,
                        updatedAtMs: Date.now(),
                      }
                    : a
                ),
              }
            : prev
        );
      } else {
        try {
          await updateDoc(doc(db, 'organizations', orgId, 'agents', agentId), {
            apiKeyPrefix: keyData.apiKeyPrefix,
            apiKeyHash: keyData.apiKeyHash,
            keyRevoked: false,
            updatedAt: serverTimestamp(),
          });
        } catch (error) {
          handleFirestoreError(error, OperationType.UPDATE, `organizations/${orgId}/agents/${agentId}`);
        }
      }

      setAgentPlaintextKeys((prev) => ({ ...prev, [agentId]: keyData.plaintextKeyOnce }));
      setLastIssuedKey({ agentName: target.name, plaintextKey: keyData.plaintextKeyOnce });
      await appendAudit(
        orgId,
        ownerUid,
        'AGENT_KEY_ROTATED',
        'agent',
        agentId,
        `Rotated API credentials for "${target.name}" (prefix ${keyData.apiKeyPrefix}).`,
        'MEDIUM'
      );
      return keyData.plaintextKeyOnce;
    },
    [workspace, getAuthHeaders, appendAudit]
  );

  const authorizedRestoreAgent = useCallback(
    async (agentId: string, reason: string): Promise<string | null> => {
      if (!workspace) return null;
      const target = workspace.agents.find((a) => a.id === agentId);
      if (!target) return null;

      let rotatedKey: string | null = null;
      if (target.keyRevoked || target.status === 'REVOKED') {
        rotatedKey = await rotateAgentKey(agentId);
      }
      await setAgentStatus(agentId, 'ACTIVE', `Authorized restore: ${reason}`);
      return rotatedKey;
    },
    [workspace, rotateAgentKey, setAgentStatus]
  );

  const updateAgentCapabilities = useCallback(
    async (
      agentId: string,
      scopes: {
        allowedCategories?: ActionCategory[];
        allowedToolPatterns?: string[];
        allowedResourcePatterns?: string[];
        deniedToolPatterns?: string[];
        allowedPermissions?: string[];
        credentialExpiresAtMs?: number | null;
      }
    ) => {
      if (!workspace) throw new Error('Workspace not initialized');
      const orgId = workspace.organization.id;
      const ownerUid = workspace.organization.ownerId;
      const target = workspace.agents.find((a) => a.id === agentId);
      if (!target) throw new Error('Agent not found');

      const headers = await getAuthHeaders();
      const capRes = await fetch(`/api/v1/agents/${encodeURIComponent(agentId)}/capabilities`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ orgId, ...scopes }),
      });
      const data = (await capRes.json().catch(() => ({}))) as {
        error?: string;
        allowedCategories?: ActionCategory[];
        allowedToolPatterns?: string[];
        allowedResourcePatterns?: string[];
        deniedToolPatterns?: string[];
        allowedPermissions?: string[];
        credentialExpiresAtMs?: number;
      };
      if (!capRes.ok) {
        throw new Error(data.error || `Failed to update capability scopes (${capRes.status}).`);
      }

      if (modeRef.current === 'demo') {
        setWorkspace((prev) =>
          prev
            ? {
                ...prev,
                agents: prev.agents.map((a) =>
                  a.id === agentId
                    ? {
                        ...a,
                        allowedCategories: data.allowedCategories,
                        allowedToolPatterns: data.allowedToolPatterns,
                        allowedResourcePatterns: data.allowedResourcePatterns,
                        deniedToolPatterns: data.deniedToolPatterns,
                        allowedPermissions: data.allowedPermissions,
                        credentialExpiresAtMs: data.credentialExpiresAtMs,
                        updatedAtMs: Date.now(),
                      }
                    : a
                ),
              }
            : prev
        );
      } else {
        try {
          await updateDoc(doc(db, 'organizations', orgId, 'agents', agentId), {
            ...(data.allowedCategories !== undefined ? { allowedCategories: data.allowedCategories } : {}),
            ...(data.allowedToolPatterns !== undefined ? { allowedToolPatterns: data.allowedToolPatterns } : {}),
            ...(data.allowedResourcePatterns !== undefined
              ? { allowedResourcePatterns: data.allowedResourcePatterns }
              : {}),
            ...(data.deniedToolPatterns !== undefined ? { deniedToolPatterns: data.deniedToolPatterns } : {}),
            ...(data.allowedPermissions !== undefined ? { allowedPermissions: data.allowedPermissions } : {}),
            credentialExpiresAtMs:
              typeof data.credentialExpiresAtMs === 'number' && data.credentialExpiresAtMs > 0
                ? data.credentialExpiresAtMs
                : deleteField(),
            updatedAt: serverTimestamp(),
          });
        } catch (error) {
          handleFirestoreError(error, OperationType.UPDATE, `organizations/${orgId}/agents/${agentId}`);
        }
      }

      await appendAudit(
        orgId,
        ownerUid,
        'AGENT_CAPABILITIES_UPDATED',
        'agent',
        agentId,
        `Updated least-privilege capability profile for "${target.name}" (categories=${
          data.allowedCategories ? data.allowedCategories.join(', ') || 'none' : 'unrestricted'
        }, tools=${data.allowedToolPatterns?.join(', ') ?? '*'}, permissions=${data.allowedPermissions?.join(', ') ?? 'unrestricted'}).`,
        'HIGH'
      );
    },
    [workspace, getAuthHeaders, appendAudit]
  );

  const createPolicy = useCallback(
    async (input: {
      name: string;
      targetAgentId: string;
      actionCategory: ActionCategory;
      effect: PolicyEffect;
      maxCostPerCallUsd: number;
      description: string;
      resourcePattern?: string;
      toolPattern?: string;
      allowedHoursUtc?: string;
      allowedEnvironments?: AgentEnvironment[];
      allowedIpPrefixes?: string[];
      requiredPermissions?: string[];
    }) => {
      if (!workspace) return;
      const orgId = workspace.organization.id;
      const ownerUid = workspace.organization.ownerId;
      const policyId = makeId('pol');
      const now = Date.now();
      const allowedEnvironments =
        input.allowedEnvironments && input.allowedEnvironments.length > 0
          ? input.allowedEnvironments
          : undefined;
      const allowedIpPrefixes =
        input.allowedIpPrefixes && input.allowedIpPrefixes.length > 0
          ? input.allowedIpPrefixes.slice(0, 50)
          : undefined;
      const requiredPermissions =
        input.requiredPermissions && input.requiredPermissions.length > 0
          ? input.requiredPermissions.slice(0, 50)
          : undefined;

      const policy: PolicyRecord = {
        id: policyId,
        orgId,
        ownerUid,
        name: input.name.trim(),
        targetAgentId: input.targetAgentId,
        actionCategory: input.actionCategory,
        effect: input.effect,
        maxCostPerCallUsd: Math.max(0, input.maxCostPerCallUsd),
        enabled: true,
        description: input.description.trim(),
        resourcePattern: (input.resourcePattern || '*').trim().slice(0, 200),
        toolPattern: (input.toolPattern || '*').trim().slice(0, 120),
        allowedHoursUtc: (input.allowedHoursUtc || '24/7').trim().slice(0, 20),
        ...(allowedEnvironments ? { allowedEnvironments } : {}),
        ...(allowedIpPrefixes ? { allowedIpPrefixes } : {}),
        ...(requiredPermissions ? { requiredPermissions } : {}),
        version: 1,
        createdAtMs: now,
        updatedAtMs: now,
      };

      if (modeRef.current === 'demo') {
        setWorkspace((prev) => (prev ? { ...prev, policies: [policy, ...prev.policies] } : prev));
      } else {
        try {
          await setDoc(doc(db, 'organizations', orgId, 'policies', policyId), {
            id: policy.id,
            orgId: policy.orgId,
            ownerUid: policy.ownerUid,
            name: policy.name,
            targetAgentId: policy.targetAgentId,
            actionCategory: policy.actionCategory,
            effect: policy.effect,
            maxCostPerCallUsd: policy.maxCostPerCallUsd,
            enabled: policy.enabled,
            description: policy.description,
            resourcePattern: policy.resourcePattern,
            toolPattern: policy.toolPattern,
            allowedHoursUtc: policy.allowedHoursUtc,
            ...(allowedEnvironments ? { allowedEnvironments } : {}),
            ...(allowedIpPrefixes ? { allowedIpPrefixes } : {}),
            ...(requiredPermissions ? { requiredPermissions } : {}),
            version: policy.version,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } catch (error) {
          handleFirestoreError(error, OperationType.CREATE, `organizations/${orgId}/policies/${policyId}`);
        }
      }

      await appendAudit(
        orgId,
        ownerUid,
        'POLICY_CREATED',
        'policy',
        policyId,
        `Created v1 policy "${policy.name}" (${policy.actionCategory} -> ${policy.effect}, resource=${policy.resourcePattern}, tool=${policy.toolPattern}).`,
        'MEDIUM'
      );
    },
    [workspace, appendAudit]
  );

  const updatePolicy = useCallback(
    async (
      policyId: string,
      input: {
        name: string;
        targetAgentId: string;
        actionCategory: ActionCategory;
        effect: PolicyEffect;
        maxCostPerCallUsd: number;
        description: string;
        resourcePattern?: string;
        toolPattern?: string;
        allowedHoursUtc?: string;
        allowedEnvironments?: AgentEnvironment[];
        allowedIpPrefixes?: string[];
        requiredPermissions?: string[];
      }
    ) => {
      if (!workspace) return;
      const orgId = workspace.organization.id;
      const ownerUid = workspace.organization.ownerId;
      const target = workspace.policies.find((p) => p.id === policyId);
      if (!target) return;

      const nextVersion = (target.version ?? 1) + 1;
      const now = Date.now();
      const allowedEnvironments =
        input.allowedEnvironments && input.allowedEnvironments.length > 0
          ? input.allowedEnvironments
          : [];
      const allowedIpPrefixes =
        input.allowedIpPrefixes && input.allowedIpPrefixes.length > 0
          ? input.allowedIpPrefixes.slice(0, 50)
          : [];
      const requiredPermissions =
        input.requiredPermissions && input.requiredPermissions.length > 0
          ? input.requiredPermissions.slice(0, 50)
          : [];

      const updatedFields = {
        name: input.name.trim(),
        targetAgentId: input.targetAgentId,
        actionCategory: input.actionCategory,
        effect: input.effect,
        maxCostPerCallUsd: Math.max(0, input.maxCostPerCallUsd),
        description: input.description.trim(),
        resourcePattern: (input.resourcePattern || '*').trim().slice(0, 200),
        toolPattern: (input.toolPattern || '*').trim().slice(0, 120),
        allowedHoursUtc: (input.allowedHoursUtc || '24/7').trim().slice(0, 20),
        allowedEnvironments,
        allowedIpPrefixes,
        requiredPermissions,
        version: nextVersion,
      };

      if (modeRef.current === 'demo') {
        setWorkspace((prev) =>
          prev
            ? {
                ...prev,
                policies: prev.policies.map((p) =>
                  p.id === policyId
                    ? {
                        ...p,
                        ...updatedFields,
                        updatedAtMs: now,
                      }
                    : p
                ),
              }
            : prev
        );
      } else {
        try {
          await updateDoc(doc(db, 'organizations', orgId, 'policies', policyId), {
            ...updatedFields,
            updatedAt: serverTimestamp(),
          });
        } catch (error) {
          handleFirestoreError(error, OperationType.UPDATE, `organizations/${orgId}/policies/${policyId}`);
        }
      }

      await appendAudit(
        orgId,
        ownerUid,
        'POLICY_UPDATED',
        'policy',
        policyId,
        `Updated policy "${updatedFields.name}" to v${nextVersion} (${updatedFields.actionCategory} -> ${updatedFields.effect}, resource=${updatedFields.resourcePattern}, tool=${updatedFields.toolPattern}).`,
        'MEDIUM'
      );
    },
    [workspace, appendAudit]
  );

  const togglePolicy = useCallback(
    async (policyId: string, enabled: boolean) => {
      if (!workspace) return;
      const orgId = workspace.organization.id;
      const ownerUid = workspace.organization.ownerId;
      const target = workspace.policies.find((p) => p.id === policyId);
      if (!target) return;

      const nextVersion = (target.version ?? 1) + 1;
      if (modeRef.current === 'demo') {
        setWorkspace((prev) =>
          prev
            ? {
                ...prev,
                policies: prev.policies.map((p) =>
                  p.id === policyId ? { ...p, enabled, version: nextVersion, updatedAtMs: Date.now() } : p
                ),
              }
            : prev
        );
      } else {
        try {
          await updateDoc(doc(db, 'organizations', orgId, 'policies', policyId), {
            enabled,
            version: nextVersion,
            updatedAt: serverTimestamp(),
          });
        } catch (error) {
          handleFirestoreError(error, OperationType.UPDATE, `organizations/${orgId}/policies/${policyId}`);
        }
      }

      await appendAudit(
        orgId,
        ownerUid,
        enabled ? 'POLICY_ENABLED' : 'POLICY_DISABLED',
        'policy',
        policyId,
        `${enabled ? 'Enabled' : 'Disabled'} policy "${target.name}" (v${nextVersion}).`,
        'MEDIUM'
      );
    },
    [workspace, appendAudit]
  );

  const simulatePolicy = useCallback(
    async (input: {
      agentId: string;
      actionCategory: ActionCategory;
      toolName: string;
      targetResource: string;
      payloadSummary: string;
      estimatedCostUsd: number;
      sourceIp?: string;
      requestedPermissions?: string[];
      draftPolicy?: PolicyRecord | null;
    }): Promise<PolicySimulationResult> => {
      if (!workspace) throw new Error('Workspace not initialized');
      const targetPolicies = input.draftPolicy
        ? [input.draftPolicy, ...workspace.policies]
        : workspace.policies;

      if (!isBackendDemoBlocked()) {
        try {
          const headers = await getAuthHeaders();
          const res = await fetch('/api/v1/policies/simulate', {
            method: 'POST',
            headers,
            body: JSON.stringify({
              orgId: workspace.organization.id,
              agentId: input.agentId,
              actionCategory: input.actionCategory,
              toolName: input.toolName,
              targetResource: input.targetResource,
              payloadSummary: input.payloadSummary,
              estimatedCostUsd: input.estimatedCostUsd,
              ...(input.sourceIp ? { sourceIp: input.sourceIp } : {}),
              ...(input.requestedPermissions?.length ? { requestedPermissions: input.requestedPermissions } : {}),
              policies: targetPolicies,
            }),
          });
          if (res.ok) {
            const data = (await res.json()) as { simulation: PolicySimulationResult };
            return data.simulation;
          }
        } catch {
          // Local deterministic simulation fallback
        }
      }

      const agent = workspace.agents.find((a) => a.id === input.agentId) ?? workspace.agents[0];
      return simulatePolicyScenario({
        agent,
        policies: targetPolicies,
        orgId: workspace.organization.id,
        actionCategory: input.actionCategory,
        toolName: input.toolName,
        targetResource: input.targetResource,
        requestedPermissions: input.requestedPermissions,
        context: {
          environment: agent?.environment,
          ...(input.sourceIp ? { sourceIp: input.sourceIp } : {}),
        },
        payloadSummary: input.payloadSummary,
        estimatedCostUsd: input.estimatedCostUsd,
        autoBlockThreshold: workspace.organization.autoBlockThreshold,
      });
    },
    [workspace, getAuthHeaders]
  );

  const verifyAuditIntegrity = useCallback(async (): Promise<ChainVerificationResult> => {
    if (!workspace) throw new Error('Workspace not initialized');
    const localResult = await verifyAuditChainIntegrity(workspace.auditLogs);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/v1/audit/verify', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          orgId: workspace.organization.id,
          requireMac: true,
          requireGenesis: true,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { verification?: ChainVerificationResult };
        if (data.verification) {
          const combinedBroken = [...data.verification.brokenLinks];
          const seenBrokenIds = new Set(combinedBroken.map((b) => b.logId));
          for (const lb of localResult.brokenLinks) {
            if (!seenBrokenIds.has(lb.logId)) {
              combinedBroken.push(lb);
            }
          }
          return {
            ...data.verification,
            valid: data.verification.valid && localResult.valid,
            brokenLinks: combinedBroken,
          };
        }
      }
    } catch {
      // Fallback to local verification when gateway is unreachable
    }
    return localResult;
  }, [workspace, getAuthHeaders]);

  const fetchExecutionEvidence = useCallback(
    async (executionId: string): Promise<ExecutionEvidenceBundle> => {
      if (!workspace) throw new Error('Workspace not initialized');
      const headers = await getAuthHeaders();
      const orgId = encodeURIComponent(workspace.organization.id);
      const res = await fetch(
        `/api/v1/audit/evidence/${encodeURIComponent(executionId)}?orgId=${orgId}`,
        { headers }
      );
      const data = (await res.json().catch(() => ({}))) as {
        evidence?: ExecutionEvidenceBundle;
        error?: string;
      };
      if (!res.ok || !data.evidence) {
        throw new Error(data.error || `Failed to load execution evidence (${res.status}).`);
      }
      return data.evidence;
    },
    [workspace, getAuthHeaders]
  );

  const verifyExecutionEvidence = useCallback(
    async (
      executionId: string,
      evidence?: ExecutionEvidenceBundle | null
    ): Promise<EvidenceVerificationResult> => {
      if (!workspace) throw new Error('Workspace not initialized');
      const headers = await getAuthHeaders();
      const res = await fetch('/api/v1/audit/evidence/verify', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          orgId: workspace.organization.id,
          executionId,
          ...(evidence ? { evidence } : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as Partial<EvidenceVerificationResult> & {
        error?: string;
      };
      if (!res.ok || typeof data.valid !== 'boolean') {
        throw new Error(data.error || `Evidence verification failed (${res.status}).`);
      }
      return data as EvidenceVerificationResult;
    },
    [workspace, getAuthHeaders]
  );

  const refreshInfrastructureStatus = useCallback(async (): Promise<InfrastructureStatusSnapshot | null> => {
    if (!workspace || isBackendDemoBlocked()) return null;
    const headers = await getAuthHeaders();
    const res = await fetch(
      `/api/v1/infrastructure/status?orgId=${encodeURIComponent(workspace.organization.id)}`,
      { headers }
    );
    const data = (await res.json().catch(() => ({}))) as Partial<InfrastructureStatusSnapshot> & {
      error?: string;
    };
    if (!res.ok || !data.readiness) {
      throw new Error(data.error || `Failed to load infrastructure readiness (${res.status}).`);
    }
    return data as InfrastructureStatusSnapshot;
  }, [workspace, getAuthHeaders]);

  const refreshRevocations = useCallback(async (): Promise<RevokedCapabilityEntry[]> => {
    if (!workspace || isBackendDemoBlocked()) return [];
    const headers = await getAuthHeaders();
    const res = await fetch(
      `/api/v1/gateway/revocations?orgId=${encodeURIComponent(workspace.organization.id)}`,
      { headers }
    );
    const data = (await res.json().catch(() => ({}))) as {
      revocations?: RevokedCapabilityEntry[];
      error?: string;
    };
    if (!res.ok) {
      throw new Error(data.error || `Failed to load capability revocations (${res.status}).`);
    }
    return Array.isArray(data.revocations) ? data.revocations : [];
  }, [workspace, getAuthHeaders]);

  const revokeCapabilityToken = useCallback(
    async (
      jti: string,
      reason = 'operator_console_revocation'
    ): Promise<{ revoked: boolean; alreadyRevoked: boolean }> => {
      if (!workspace) throw new Error('Workspace not initialized');
      const headers = await getAuthHeaders();
      const res = await fetch(`/api/v1/gateway/capabilities/${encodeURIComponent(jti)}/revoke`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ orgId: workspace.organization.id, reason }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        revoked?: boolean;
        alreadyRevoked?: boolean;
        error?: string;
      };
      if (!res.ok || !data.revoked) {
        throw new Error(data.error || `Capability JTI revocation failed (${res.status}).`);
      }
      await Promise.all([refreshGatewayExecutions(), refreshIntelligence(), refreshSystemHealth()]);
      return {
        revoked: Boolean(data.revoked),
        alreadyRevoked: Boolean(data.alreadyRevoked),
      };
    },
    [workspace, getAuthHeaders, refreshGatewayExecutions, refreshIntelligence, refreshSystemHealth]
  );

  const cancelExecution = useCallback(
    async (
      executionId: string,
      reason = 'Operator cancelled execution and invalidated active capability.'
    ): Promise<{ cancelled: boolean; capabilityRevoked: boolean }> => {
      if (!workspace) throw new Error('Workspace not initialized');
      const headers = await getAuthHeaders();
      const res = await fetch(
        `/api/v1/gateway/executions/${encodeURIComponent(executionId)}/cancel`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ orgId: workspace.organization.id, reason }),
        }
      );
      const data = (await res.json().catch(() => ({}))) as {
        cancelled?: boolean;
        capabilityRevoked?: boolean;
        error?: string;
      };
      if (!res.ok || !data.cancelled) {
        throw new Error(data.error || `Execution cancellation failed (${res.status}).`);
      }
      await Promise.all([refreshGatewayExecutions(), refreshIntelligence(), refreshSystemHealth()]);
      return {
        cancelled: Boolean(data.cancelled),
        capabilityRevoked: Boolean(data.capabilityRevoked),
      };
    },
    [workspace, getAuthHeaders, refreshGatewayExecutions, refreshIntelligence, refreshSystemHealth]
  );

  const exportOrganizationBundle = useCallback((): string => {
    if (!workspace) return '{}';
    const retentionMs = (workspace.organization.retentionDays ?? 90) * 86_400_000;
    const cutoffMs = Date.now() - retentionMs;
    const bundle = {
      exportedAt: new Date().toISOString(),
      retentionDays: workspace.organization.retentionDays ?? 90,
      organization: workspace.organization,
      agents: workspace.agents.map(({ apiKeyHash: _h, ...safeAgent }) => safeAgent),
      policies: workspace.policies,
      events: workspace.events
        .filter((e) => e.createdAtMs >= cutoffMs)
        .map((e) => ({ ...e, payloadSummary: redactSensitiveData(e.payloadSummary) })),
      approvals: workspace.approvals.filter((a) => a.createdAtMs >= cutoffMs),
      alerts: workspace.alerts.filter((a) => a.createdAtMs >= cutoffMs),
      auditLogs: workspace.auditLogs,
    };
    return JSON.stringify(bundle, null, 2);
  }, [workspace]);

  const decideApproval = useCallback(
    async (approvalId: string, decision: 'approved' | 'rejected', note: string) => {
      if (!workspace) return;
      if (approvalsInFlightRef.current.has(approvalId)) return;

      const orgId = workspace.organization.id;
      const ownerUid = workspace.organization.ownerId;
      const item = workspace.approvals.find((a) => a.id === approvalId);
      if (!item) return;
      if (item.status !== 'pending') {
        refreshGatewayExecutions().catch(() => {});
        throw new Error(`Approval already finalized (${item.status}). Queue updated.`);
      }

      approvalsInFlightRef.current.add(approvalId);
      try {
        const decidedByUid =
          modeRef.current === 'demo' ? 'demo_admin_uid' : auth.currentUser?.uid || '';
        const decidedByEmail =
          modeRef.current === 'demo'
            ? 'secops@northstar-demo.io'
            : auth.currentUser?.email || 'admin@sentinel.local';
        const eventDecision: 'allowed' | 'blocked' =
          decision === 'approved' ? 'allowed' : 'blocked';
        const executionOutcome: 'held' | 'denied' =
          decision === 'approved' ? 'held' : 'denied';

        const nowMs = Date.now();
        const updatedApprovals = workspace.approvals.map((a) =>
          a.id === approvalId
            ? {
                ...a,
                status: decision,
                executionOutcome,
                decidedByUid,
                decidedByEmail,
                decisionNote: note,
                updatedAtMs: nowMs,
              }
            : a
        );

        const headers = await getAuthHeaders();
        const decideRes = await fetch(`/api/v1/approvals/${encodeURIComponent(approvalId)}/decide`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ orgId, decision, note }),
        });

        if (!decideRes.ok && decideRes.status !== 404) {
          const errBody = (await decideRes.json().catch(() => ({}))) as {
            error?: string;
            code?: string;
            approval?: ApprovalRequestRecord;
          };
          if (decideRes.status === 409 && errBody.approval) {
            const authApr = errBody.approval;
            const derivedEventDecision: 'allowed' | 'blocked' =
              authApr.status === 'approved' ? 'allowed' : 'blocked';

            if (modeRef.current === 'demo') {
              setWorkspace((prev) => {
                if (!prev || prev.organization.id !== orgId) return prev;
                const res = applySingleApprovalReconcile(prev.approvals, prev.events, authApr);
                if (!res.changed) return prev;
                return { ...prev, approvals: res.approvals, events: res.events };
              });
            } else {
              setWorkspace((prev) => {
                if (!prev || prev.organization.id !== orgId) return prev;
                const res = applySingleApprovalReconcile(prev.approvals, prev.events, authApr);
                if (!res.changed) return prev;
                return { ...prev, approvals: res.approvals, events: res.events };
              });
              try {
                await updateDoc(doc(db, 'organizations', orgId, 'approvals', approvalId), {
                  status: authApr.status,
                  executionOutcome: authApr.executionOutcome,
                  decidedByUid: authApr.decidedByUid || '',
                  decidedByEmail: authApr.decidedByEmail || '',
                  decisionNote: authApr.decisionNote || '',
                  ...(authApr.executionReceipt ? { executionReceipt: authApr.executionReceipt } : {}),
                  updatedAt: serverTimestamp(),
                });
                await updateDoc(doc(db, 'organizations', orgId, 'events', item.eventId), {
                  decision: derivedEventDecision,
                }).catch(() => {});
              } catch (error) {
                handleFirestoreError(
                  error,
                  OperationType.UPDATE,
                  `organizations/${orgId}/approvals/${approvalId}`
                );
              }
            }
            refreshGatewayExecutions().catch(() => {});
            throw new Error(
              errBody.error
                ? `${errBody.error} Queue synchronized with gateway state.`
                : `Approval already finalized (${authApr.status}). Queue synchronized.`
            );
          }
          throw new Error(errBody.error || `Approval decision rejected by gateway (${decideRes.status}).`);
        }

        if (modeRef.current === 'demo') {
          setWorkspace((prev) =>
            prev
              ? {
                  ...prev,
                  approvals: updatedApprovals,
                  events: prev.events.map((e) =>
                    e.id === item.eventId ? { ...e, decision: eventDecision } : e
                  ),
                }
              : prev
          );
        } else {
          try {
            await updateDoc(doc(db, 'organizations', orgId, 'approvals', approvalId), {
              status: decision,
              executionOutcome,
              decidedByUid,
              decidedByEmail,
              decisionNote: note,
              updatedAt: serverTimestamp(),
            });
            await updateDoc(doc(db, 'organizations', orgId, 'events', item.eventId), {
              decision: eventDecision,
            });
          } catch (error) {
            handleFirestoreError(
              error,
              OperationType.UPDATE,
              `organizations/${orgId}/approvals/${approvalId}`
            );
          }
        }

        await syncGateway(
          workspace.organization,
          workspace.members,
          workspace.agents,
          workspace.policies,
          updatedApprovals,
          modelPricing
        );

        await appendAudit(
          orgId,
          ownerUid,
          decision === 'approved' ? 'APPROVAL_GRANTED' : 'APPROVAL_REJECTED',
          'approval',
          approvalId,
          `${decision === 'approved' ? 'Approved' : 'Rejected'} ${item.toolName} on ${item.targetResource} for ${item.agentName}. Note: ${note || 'None'}`,
          decision === 'approved' ? 'MEDIUM' : 'HIGH'
        );
        refreshGatewayExecutions().catch(() => {});
      } finally {
        approvalsInFlightRef.current.delete(approvalId);
      }
    },
    [workspace, modelPricing, syncGateway, appendAudit, getAuthHeaders, refreshGatewayExecutions]
  );

  const executeApprovedAction = useCallback(
    async (
      approvalId: string
    ): Promise<{ ok: boolean; receipt?: string; error?: string }> => {
      if (!workspace) return { ok: false, error: 'Workspace not initialized.' };
      const orgId = workspace.organization.id;
      const ownerUid = workspace.organization.ownerId;
      const approval = workspace.approvals.find((a) => a.id === approvalId);
      if (!approval) return { ok: false, error: 'Approval item not found.' };

      const headers = await getAuthHeaders();
      const res = await fetch(`/api/v1/approvals/${encodeURIComponent(approvalId)}/execute`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ orgId, approval }),
      });
      const data = (await res.json()) as {
        executed?: boolean;
        executionReceipt?: string;
        error?: string;
      };

      if (!res.ok || !data.executed) {
        return { ok: false, error: data.error || 'Execution blocked by control plane.' };
      }

      if (modeRef.current === 'demo') {
        setWorkspace((prev) =>
          prev
            ? {
                ...prev,
                approvals: prev.approvals.map((a) =>
                  a.id === approvalId
                    ? {
                        ...a,
                        executionOutcome: 'executed',
                        executionReceipt: data.executionReceipt,
                        updatedAtMs: Date.now(),
                      }
                    : a
                ),
              }
            : prev
        );
      } else {
        try {
          await updateDoc(doc(db, 'organizations', orgId, 'approvals', approvalId), {
            executionOutcome: 'executed',
            executionReceipt: data.executionReceipt || '',
            updatedAt: serverTimestamp(),
          });
        } catch (error) {
          handleFirestoreError(
            error,
            OperationType.UPDATE,
            `organizations/${orgId}/approvals/${approvalId}`
          );
        }
      }

      await appendAudit(
        orgId,
        ownerUid,
        'APPROVAL_EXECUTED',
        'approval',
        approvalId,
        `Executed authorized ${approval.toolName} for ${approval.agentName} (receipt ${data.executionReceipt}).`,
        'MEDIUM'
      );
      refreshGatewayExecutions().catch(() => {});

      return { ok: true, receipt: data.executionReceipt };
    },
    [workspace, getAuthHeaders, appendAudit, refreshGatewayExecutions]
  );

  const expireApprovalsNow = useCallback(async () => {
    if (!workspace) return;
    const updated = expireStaleApprovals(workspace.approvals);
    const changed = updated.filter((u, idx) => u.status !== workspace.approvals[idx]?.status);
    if (changed.length === 0) return;

    if (modeRef.current === 'demo') {
      setWorkspace((prev) => (prev ? { ...prev, approvals: updated } : prev));
    } else {
      for (const item of changed) {
        try {
          await updateDoc(
            doc(db, 'organizations', workspace.organization.id, 'approvals', item.id),
            {
              status: 'expired',
              executionOutcome: 'denied',
              decisionNote: item.decisionNote,
              updatedAt: serverTimestamp(),
            }
          );
        } catch (error) {
          handleFirestoreError(
            error,
            OperationType.UPDATE,
            `organizations/${workspace.organization.id}/approvals/${item.id}`
          );
        }
      }
    }
    refreshGatewayExecutions().catch(() => {});
  }, [workspace, refreshGatewayExecutions]);

  const updateAlertStatus = useCallback(
    async (alertId: string, status: 'acknowledged' | 'resolved') => {
      if (!workspace) return;
      const orgId = workspace.organization.id;
      const ownerUid = workspace.organization.ownerId;
      const alert = workspace.alerts.find((a) => a.id === alertId);
      if (!alert) return;

      const resolvedByUid =
        status === 'resolved'
          ? modeRef.current === 'demo'
            ? 'demo_admin_uid'
            : auth.currentUser?.uid || ''
          : '';

      if (modeRef.current === 'demo') {
        setWorkspace((prev) =>
          prev
            ? {
                ...prev,
                alerts: prev.alerts.map((a) =>
                  a.id === alertId ? { ...a, status, resolvedByUid, updatedAtMs: Date.now() } : a
                ),
              }
            : prev
        );
      } else {
        try {
          await updateDoc(doc(db, 'organizations', orgId, 'alerts', alertId), {
            status,
            resolvedByUid,
            updatedAt: serverTimestamp(),
          });
        } catch (error) {
          handleFirestoreError(error, OperationType.UPDATE, `organizations/${orgId}/alerts/${alertId}`);
        }
      }

      await appendAudit(
        orgId,
        ownerUid,
        `ALERT_${status.toUpperCase()}`,
        'alert',
        alertId,
        `Marked alert "${alert.title}" as ${status}.`,
        'LOW'
      );
    },
    [workspace, appendAudit]
  );

  const updateIntegration = useCallback(
    async (
      integrationId: string,
      patch: { endpointHost: string; enabled: boolean; configured: boolean; lastTestedAtMs?: number }
    ) => {
      if (!workspace) return;
      const orgId = workspace.organization.id;
      const ownerUid = workspace.organization.ownerId;
      const target = workspace.integrations.find((i) => i.id === integrationId);

      if (modeRef.current === 'demo') {
        setWorkspace((prev) =>
          prev
            ? {
                ...prev,
                integrations: prev.integrations.map((i) =>
                  i.id === integrationId ? { ...i, ...patch, updatedAtMs: Date.now() } : i
                ),
              }
            : prev
        );
      } else {
        try {
          const ref = doc(db, 'organizations', orgId, 'integrations', integrationId);
          const snap = await getDoc(ref);
          if (snap.exists()) {
            await updateDoc(ref, { ...patch, updatedAt: serverTimestamp() });
          } else {
            await setDoc(ref, {
              id: integrationId,
              orgId,
              ownerUid,
              provider: integrationId.replace('int_', ''),
              category: target?.category ?? 'alerting',
              name: target?.name ?? integrationId,
              endpointHost: patch.endpointHost,
              configured: patch.configured,
              enabled: patch.enabled,
              lastTestedAtMs: patch.lastTestedAtMs ?? 0,
              eventsSubscribed: target?.eventsSubscribed ?? ['alert.critical'],
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
        } catch (error) {
          handleFirestoreError(
            error,
            OperationType.WRITE,
            `organizations/${orgId}/integrations/${integrationId}`
          );
        }
      }

      await appendAudit(
        orgId,
        ownerUid,
        'INTEGRATION_UPDATED',
        'integration',
        integrationId,
        `Updated connector "${target?.name || integrationId}" (host=${patch.endpointHost || 'unset'}, enabled=${patch.enabled}).`,
        'LOW'
      );
    },
    [workspace, appendAudit]
  );

  const testIntegrationEndpoint = useCallback(
    async (
      integrationId: string,
      url: string
    ): Promise<{ ok: boolean; endpointHost?: string; message: string }> => {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/v1/integrations/test', {
        method: 'POST',
        headers,
        body: JSON.stringify({ url }),
      });
      const data = (await res.json()) as {
        valid?: boolean;
        endpointHost?: string;
        testedAtMs?: number;
        note?: string;
        error?: string;
      };
      if (!res.ok || !data.valid || !data.endpointHost) {
        return { ok: false, message: data.error || 'Endpoint verification failed.' };
      }
      await updateIntegration(integrationId, {
        endpointHost: data.endpointHost,
        configured: true,
        enabled: true,
        lastTestedAtMs: data.testedAtMs ?? Date.now(),
      });
      return {
        ok: true,
        endpointHost: data.endpointHost,
        message: data.note || 'Endpoint validated and saved.',
      };
    },
    [getAuthHeaders, updateIntegration]
  );

  const updateOrganizationSettings = useCallback(
    async (patch: {
      name?: string;
      monthlyBudgetUsd?: number;
      rateLimitPerMinute?: number;
      approvalTtlMinutes?: number;
      retentionDays?: number;
      autoBlockThreshold?: number;
    }) => {
      if (!workspace) return;
      const orgId = workspace.organization.id;
      const ownerUid = workspace.organization.ownerId;

      const cleanPatch = {
        name: patch.name !== undefined ? patch.name : workspace.organization.name,
        monthlyBudgetUsd:
          patch.monthlyBudgetUsd !== undefined
            ? patch.monthlyBudgetUsd
            : workspace.organization.monthlyBudgetUsd,
        rateLimitPerMinute:
          patch.rateLimitPerMinute !== undefined
            ? patch.rateLimitPerMinute
            : workspace.organization.rateLimitPerMinute,
        approvalTtlMinutes:
          patch.approvalTtlMinutes !== undefined
            ? patch.approvalTtlMinutes
            : workspace.organization.approvalTtlMinutes,
        retentionDays:
          patch.retentionDays !== undefined
            ? patch.retentionDays
            : workspace.organization.retentionDays ?? 90,
        autoBlockThreshold:
          patch.autoBlockThreshold !== undefined
            ? patch.autoBlockThreshold
            : workspace.organization.autoBlockThreshold ?? 95,
      };

      if (modeRef.current === 'demo') {
        setWorkspace((prev) =>
          prev
            ? {
                ...prev,
                organization: {
                  ...prev.organization,
                  ...cleanPatch,
                  updatedAtMs: Date.now(),
                },
              }
            : prev
        );
      } else {
        try {
          await updateDoc(doc(db, 'organizations', orgId), {
            ...cleanPatch,
            updatedAt: serverTimestamp(),
          });
        } catch (error) {
          handleFirestoreError(error, OperationType.UPDATE, `organizations/${orgId}`);
        }
      }

      await appendAudit(
        orgId,
        ownerUid,
        'ORGANIZATION_SETTINGS_UPDATED',
        'organization',
        orgId,
        `Updated settings: budget=$${cleanPatch.monthlyBudgetUsd}/mo, rate=${cleanPatch.rateLimitPerMinute}/min, TTL=${cleanPatch.approvalTtlMinutes}m, retention=${cleanPatch.retentionDays}d, autoBlock=${cleanPatch.autoBlockThreshold}.`,
        'LOW'
      );
    },
    [workspace, appendAudit]
  );

  const addOrgMember = useCallback(
    async (input: { displayName: string; email: string; role: MemberRole }) => {
      if (!workspace) return;
      const orgId = workspace.organization.id;
      const ownerUid = workspace.organization.ownerId;
      const memberUid = makeId('mbr');
      const now = Date.now();

      const member = {
        uid: memberUid,
        ownerUid,
        email: input.email.trim(),
        displayName: input.displayName.trim(),
        role: input.role,
        createdAtMs: now,
        updatedAtMs: now,
      };

      if (modeRef.current === 'demo') {
        setWorkspace((prev) => (prev ? { ...prev, members: [...prev.members, member] } : prev));
      } else {
        try {
          await setDoc(doc(db, 'organizations', orgId, 'members', memberUid), {
            uid: member.uid,
            ownerUid: member.ownerUid,
            email: member.email,
            displayName: member.displayName,
            role: member.role,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } catch (error) {
          handleFirestoreError(error, OperationType.CREATE, `organizations/${orgId}/members/${memberUid}`);
        }
      }

      await appendAudit(
        orgId,
        ownerUid,
        'MEMBER_ADDED',
        'organization',
        memberUid,
        `Provisioned ${member.role} access for ${member.displayName} (${member.email}).`,
        'MEDIUM'
      );
    },
    [workspace, appendAudit]
  );

  const updateOrgMemberRole = useCallback(
    async (memberUid: string, role: MemberRole) => {
      if (!workspace) return;
      const orgId = workspace.organization.id;
      const ownerUid = workspace.organization.ownerId;
      const target = workspace.members.find((m) => m.uid === memberUid);
      if (!target) return;

      if (modeRef.current === 'demo') {
        setWorkspace((prev) =>
          prev
            ? {
                ...prev,
                members: prev.members.map((m) =>
                  m.uid === memberUid ? { ...m, role, updatedAtMs: Date.now() } : m
                ),
              }
            : prev
        );
      } else {
        try {
          await updateDoc(doc(db, 'organizations', orgId, 'members', memberUid), {
            role,
            updatedAt: serverTimestamp(),
          });
        } catch (error) {
          handleFirestoreError(
            error,
            OperationType.UPDATE,
            `organizations/${orgId}/members/${memberUid}`
          );
        }
      }

      await appendAudit(
        orgId,
        ownerUid,
        'MEMBER_ROLE_CHANGED',
        'organization',
        memberUid,
        `Changed RBAC role for ${target.email} from ${target.role} to ${role}.`,
        'HIGH'
      );
    },
    [workspace, appendAudit]
  );

  const ingestAgentEventViaGateway = useCallback(
    async (input: IngestSimulationPayload): Promise<IngestSimulationResponse> => {
      const apiKey = agentPlaintextKeys[input.agentId];
      if (!apiKey) {
        throw new Error(
          'Plaintext API key for this agent is not in current session memory. Rotate the key in Agent Credentials to test live ingestion.'
        );
      }

      const res = await fetch('/api/v1/events/ingest', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-sentinel-api-key': apiKey,
        },
        body: JSON.stringify({
          event_id: input.eventId,
          agent_id: input.agentId,
          organization_id: workspace?.organization.id,
          event_type: input.eventType,
          action: input.toolName,
          resource: input.targetResource,
          timestamp: input.timestamp || new Date().toISOString(),
          eventType: input.eventType,
          actionCategory: input.actionCategory,
          toolName: input.toolName,
          targetResource: input.targetResource,
          payloadSummary: input.payloadSummary,
          tokensInput: input.tokensInput,
          tokensOutput: input.tokensOutput,
          model: input.model,
        }),
      });

      const data = (await res.json()) as {
        decision?: string;
        execution_status?: string;
        reason?: string;
        error?: string;
        duplicate?: boolean;
        matchedPolicy?: string | null;
        event?: ActivityEventRecord;
      };

      await Promise.all([refreshGatewayExecutions(), refreshIntelligence()]);

      return {
        httpStatus: res.status,
        decision: data.decision ?? (res.status === 409 ? 'duplicate' : 'rejected'),
        executionStatus: data.execution_status,
        reason: data.reason ?? data.error ?? 'Request processed by SENTINEL gateway.',
        matchedPolicy: data.matchedPolicy,
        event: data.event,
        duplicate: data.duplicate,
      };
    },
    [agentPlaintextKeys, workspace?.organization.id, refreshGatewayExecutions, refreshIntelligence]
  );

  const fetchSoepManifest = useCallback(async (): Promise<SoepManifestSnapshot> => {
    const res = await fetch('/api/v1/protocol/manifest');
    if (!res.ok) {
      throw new Error(`Failed to fetch SOEP-1.0 manifest (${res.status}).`);
    }
    return (await res.json()) as SoepManifestSnapshot;
  }, []);

  const fetchCapabilityJwks = useCallback(async (includeRevoked = true): Promise<CapabilityJwksSnapshot> => {
    const res = await fetch(`/api/v1/gateway/jwks?includeRevoked=${includeRevoked ? 'true' : 'false'}`);
    if (!res.ok) {
      throw new Error(`Failed to fetch Ed25519 JWKS (${res.status}).`);
    }
    return (await res.json()) as CapabilityJwksSnapshot;
  }, []);

  const rotateCapabilitySigningKey = useCallback(
    async (reason = 'console_key_rotation'): Promise<{ activeKid: string; previousKid: string }> => {
      if (!workspace) throw new Error('Workspace not initialized');
      const headers = await getAuthHeaders();
      const res = await fetch('/api/v1/gateway/keys/rotate', {
        method: 'POST',
        headers,
        body: JSON.stringify({ orgId: workspace.organization.id, reason }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        activeKid?: string;
        previousKid?: string;
        error?: string;
      };
      if (!res.ok || !data.activeKid || !data.previousKid) {
        throw new Error(data.error || `Signing key rotation failed (${res.status}).`);
      }
      await refreshSystemHealth();
      return { activeKid: data.activeKid, previousKid: data.previousKid };
    },
    [workspace, getAuthHeaders, refreshSystemHealth]
  );

  const revokeCapabilitySigningKey = useCallback(
    async (kid: string, reason = 'console_key_revocation'): Promise<{ revokedKid: string; activeKid: string }> => {
      if (!workspace) throw new Error('Workspace not initialized');
      const headers = await getAuthHeaders();
      const res = await fetch(`/api/v1/gateway/keys/${encodeURIComponent(kid)}/revoke`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ orgId: workspace.organization.id, reason }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        revokedKid?: string;
        activeKid?: string;
        error?: string;
      };
      if (!res.ok || !data.revokedKid || !data.activeKid) {
        throw new Error(data.error || `Key revocation failed (${res.status}).`);
      }
      await refreshSystemHealth();
      return { revokedKid: data.revokedKid, activeKid: data.activeKid };
    },
    [workspace, getAuthHeaders, refreshSystemHealth]
  );

  const listServiceIdentities = useCallback(async (): Promise<SanitizedServiceIdentity[]> => {
    if (!workspace || isBackendDemoBlocked()) return [];
    const headers = await getAuthHeaders();
    const res = await fetch(
      `/api/v1/service-identities?orgId=${encodeURIComponent(workspace.organization.id)}`,
      { headers }
    );
    const data = (await res.json().catch(() => ({}))) as {
      serviceIdentities?: SanitizedServiceIdentity[];
      error?: string;
    };
    if (!res.ok) {
      throw new Error(data.error || `Failed to load service identities (${res.status}).`);
    }
    return Array.isArray(data.serviceIdentities) ? data.serviceIdentities : [];
  }, [workspace, getAuthHeaders]);

  const createServiceIdentity = useCallback(
    async (input: {
      name: string;
      allowedAudiences: string[];
      description?: string;
    }): Promise<{ serviceIdentity: SanitizedServiceIdentity; plaintextServiceKey: string }> => {
      if (!workspace) throw new Error('Workspace not initialized');
      const headers = await getAuthHeaders();
      const res = await fetch('/api/v1/service-identities', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          orgId: workspace.organization.id,
          name: input.name,
          allowedAudiences: input.allowedAudiences,
          description: input.description ?? '',
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        serviceIdentity?: SanitizedServiceIdentity;
        plaintextServiceKey?: string;
        error?: string;
      };
      if (!res.ok || !data.serviceIdentity || !data.plaintextServiceKey) {
        throw new Error(data.error || `Service identity creation failed (${res.status}).`);
      }
      await refreshSystemHealth();
      return {
        serviceIdentity: data.serviceIdentity,
        plaintextServiceKey: data.plaintextServiceKey,
      };
    },
    [workspace, getAuthHeaders, refreshSystemHealth]
  );

  const rotateServiceIdentityKey = useCallback(
    async (
      serviceId: string
    ): Promise<{ serviceIdentity: SanitizedServiceIdentity; plaintextServiceKey: string }> => {
      if (!workspace) throw new Error('Workspace not initialized');
      const headers = await getAuthHeaders();
      const res = await fetch(`/api/v1/service-identities/${encodeURIComponent(serviceId)}/rotate-key`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ orgId: workspace.organization.id }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        serviceIdentity?: SanitizedServiceIdentity;
        plaintextServiceKey?: string;
        error?: string;
      };
      if (!res.ok || !data.serviceIdentity || !data.plaintextServiceKey) {
        throw new Error(data.error || `Service key rotation failed (${res.status}).`);
      }
      return {
        serviceIdentity: data.serviceIdentity,
        plaintextServiceKey: data.plaintextServiceKey,
      };
    },
    [workspace, getAuthHeaders]
  );

  const revokeServiceIdentity = useCallback(
    async (serviceId: string): Promise<SanitizedServiceIdentity> => {
      if (!workspace) throw new Error('Workspace not initialized');
      const headers = await getAuthHeaders();
      const res = await fetch(`/api/v1/service-identities/${encodeURIComponent(serviceId)}/revoke`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ orgId: workspace.organization.id }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        serviceIdentity?: SanitizedServiceIdentity;
        error?: string;
      };
      if (!res.ok || !data.serviceIdentity) {
        throw new Error(data.error || `Service identity revocation failed (${res.status}).`);
      }
      await refreshSystemHealth();
      return data.serviceIdentity;
    },
    [workspace, getAuthHeaders, refreshSystemHealth]
  );

  const runLiveEnforcementVerification = useCallback(
    async (input: {
      agentId: string;
      audience: string;
      serviceKey?: string;
      toolName?: string;
      targetResource?: string;
      operationParams?: Record<string, unknown>;
    }): Promise<LiveEnforcementVerificationReport> => {
      if (!workspace) throw new Error('Workspace not initialized');
      const agentKey = agentPlaintextKeys[input.agentId];
      if (!agentKey) {
        throw new Error(
          'Plaintext API key for this agent is unavailable in session memory. Rotate the agent key in Credentials first.'
        );
      }

      const steps: LiveEnforcementStepResult[] = [];
      const audience = input.audience.trim() || 'sentinel-protected-resource';
      const toolName = input.toolName?.trim() || 'tickets.audit_snapshot';
      const targetResource = input.targetResource?.trim() || 'tickets/soep-probe-01';
      const operationParams = input.operationParams ?? { probeId: `prb_${Date.now()}`, limit: 5 };
      const idempotencyKey = `soep_probe_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;

      // 1. Request Protected Execution
      const reqRes = await fetch('/api/v1/gateway/executions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-sentinel-api-key': agentKey,
        },
        body: JSON.stringify({
          agentId: input.agentId,
          orgId: workspace.organization.id,
          idempotencyKey,
          audience,
          actionCategory: 'data_read',
          toolName,
          targetResource,
          operationParams,
          payloadSummary: `SOEP-1.0 live protected resource verification probe (${audience})`,
        }),
      });
      const reqBody = (await reqRes.json().catch(() => ({}))) as {
        execution?: { id: string; state: string; operationParamsDigest?: string };
        error?: string;
        code?: string;
      };
      if (!reqRes.ok || !reqBody.execution?.id) {
        steps.push({
          step: '1. POST /api/v1/gateway/executions',
          httpStatus: reqRes.status,
          passed: false,
          detail: reqBody.error || reqBody.code || `Gateway returned ${reqRes.status}`,
        });
        return { audience, replayBlocked: false, tamperBlocked: false, steps, ranAtMs: Date.now() };
      }

      const executionId = reqBody.execution.id;
      steps.push({
        step: '1. Authorize Protected Execution',
        httpStatus: reqRes.status,
        passed: reqBody.execution.state === 'APPROVED',
        detail: `execution=${executionId} state=${reqBody.execution.state}`,
      });

      if (reqBody.execution.state !== 'APPROVED') {
        await refreshGatewayExecutions();
        return {
          executionId,
          audience,
          operationParamsDigest: reqBody.execution.operationParamsDigest,
          replayBlocked: false,
          tamperBlocked: false,
          steps,
          ranAtMs: Date.now(),
        };
      }

      // 2. Start Execution -> Mint Ed25519 Capability Token
      const startRes = await fetch(`/api/v1/gateway/executions/${encodeURIComponent(executionId)}/start`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-sentinel-api-key': agentKey,
        },
        body: JSON.stringify({}),
      });
      const startBody = (await startRes.json().catch(() => ({}))) as {
        capabilityToken?: string;
        keyId?: string;
        capabilityKeyId?: string;
        capabilityJti?: string;
        operationParamsDigest?: string;
        execution?: {
          capabilityJti?: string;
          capabilityKeyId?: string;
        };
        error?: string;
      };
      if (!startRes.ok || !startBody.capabilityToken) {
        steps.push({
          step: '2. Mint Ed25519 Capability (/start)',
          httpStatus: startRes.status,
          passed: false,
          detail: startBody.error || `Start failed (${startRes.status})`,
        });
        return { executionId, audience, replayBlocked: false, tamperBlocked: false, steps, ranAtMs: Date.now() };
      }
      const mintedKeyId =
        startBody.keyId ?? startBody.capabilityKeyId ?? startBody.execution?.capabilityKeyId ?? 'unknown';
      const mintedJti =
        startBody.execution?.capabilityJti ?? startBody.capabilityJti ?? 'unknown';
      steps.push({
        step: '2. Mint Ed25519 Capability Token',
        httpStatus: startRes.status,
        passed: true,
        detail: `kid=${mintedKeyId} jti=${mintedJti}`,
      });

      const pepAuthHeaders: Record<string, string> = input.serviceKey?.trim()
        ? { 'Content-Type': 'application/json', 'x-sentinel-service-key': input.serviceKey.trim() }
        : { 'Content-Type': 'application/json', 'x-sentinel-api-key': agentKey };

      // 3. Parameter Tamper Probe (MUST reject 403 CAPABILITY_PARAMS_MISMATCH WITHOUT consuming JTI)
      const tamperRes = await fetch('/api/v1/gateway/verify-capability', {
        method: 'POST',
        headers: pepAuthHeaders,
        body: JSON.stringify({
          capabilityToken: startBody.capabilityToken,
          expectedAudience: audience,
          expectedActionCategory: 'data_read',
          expectedToolName: toolName,
          expectedTargetResource: targetResource,
          expectedOperationParams: { ...operationParams, tamperedAmountUsd: 999999 },
          consume: true,
        }),
      });
      const tamperBody = (await tamperRes.json().catch(() => ({}))) as { code?: string; error?: string };
      const tamperBlocked = tamperRes.status === 403 && tamperBody.code === 'CAPABILITY_PARAMS_MISMATCH';
      steps.push({
        step: '3. Parameter Tamper Defense Probe',
        httpStatus: tamperRes.status,
        passed: tamperBlocked,
        detail: tamperBody.code || tamperBody.error || 'Expected CAPABILITY_PARAMS_MISMATCH',
      });

      // 4. Legitimate PEP Verification + Single-Use Consumption
      const verifyRes = await fetch('/api/v1/gateway/verify-capability', {
        method: 'POST',
        headers: pepAuthHeaders,
        body: JSON.stringify({
          capabilityToken: startBody.capabilityToken,
          expectedAudience: audience,
          expectedActionCategory: 'data_read',
          expectedToolName: toolName,
          expectedTargetResource: targetResource,
          expectedOperationParams: operationParams,
          consume: true,
        }),
      });
      const verifyBody = (await verifyRes.json().catch(() => ({}))) as {
        valid?: boolean;
        consumed?: boolean;
        serviceIdentityId?: string | null;
        code?: string;
        error?: string;
      };
      steps.push({
        step: '4. PEP Verification & Single-Use JTI Claim',
        httpStatus: verifyRes.status,
        passed: verifyRes.ok && Boolean(verifyBody.valid),
        detail: verifyRes.ok
          ? `valid=true consumed=${Boolean(verifyBody.consumed)} verifier=${verifyBody.serviceIdentityId || 'agent_auth'}`
          : verifyBody.code || verifyBody.error || `Failed (${verifyRes.status})`,
      });

      // 5. Replay Probe with the Exact Same Token (MUST fail 409 CAPABILITY_REPLAY_DETECTED)
      const replayRes = await fetch('/api/v1/gateway/verify-capability', {
        method: 'POST',
        headers: pepAuthHeaders,
        body: JSON.stringify({
          capabilityToken: startBody.capabilityToken,
          expectedAudience: audience,
          expectedActionCategory: 'data_read',
          expectedToolName: toolName,
          expectedTargetResource: targetResource,
          expectedOperationParams: operationParams,
          consume: true,
        }),
      });
      const replayBody = (await replayRes.json().catch(() => ({}))) as { code?: string; error?: string };
      const replayBlocked = replayRes.status === 409 && replayBody.code === 'CAPABILITY_REPLAY_DETECTED';
      steps.push({
        step: '5. Single-Use Replay Rejection Probe',
        httpStatus: replayRes.status,
        passed: replayBlocked,
        detail: replayBody.code || replayBody.error || 'Expected CAPABILITY_REPLAY_DETECTED',
      });

      // 6. Complete Execution & Fetch Signed Evidence Bundle
      const completeRes = await fetch(`/api/v1/gateway/executions/${encodeURIComponent(executionId)}/complete`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-sentinel-api-key': agentKey,
        },
        body: JSON.stringify({
          status: 'COMPLETED',
          resultSummary: 'SOEP-1.0 verification probe completed',
        }),
      });
      steps.push({
        step: '6. Finalize Execution & Commit Evidence',
        httpStatus: completeRes.status,
        passed: completeRes.ok,
        detail: completeRes.ok ? 'AUDIT_COMMIT recorded' : `Completion HTTP ${completeRes.status}`,
      });

      let evidenceSummary: LiveEnforcementVerificationReport['evidenceSummary'];
      try {
        const evidence = await fetchExecutionEvidence(executionId);
        evidenceSummary = {
          auditEntryHash: evidence.auditEntryHash,
          capabilityConsumptionResult: evidence.capabilityConsumptionResult,
          chainValid: evidence.chainVerification.valid,
        };
      } catch {
        // Non-fatal if evidence fetch is restricted
      }

      await Promise.all([refreshGatewayExecutions(), refreshIntelligence(), refreshSystemHealth()]);

      return {
        executionId,
        audience,
        kid: startBody.capabilityKeyId,
        jti: startBody.capabilityJti,
        operationParamsDigest: startBody.operationParamsDigest,
        replayBlocked,
        tamperBlocked,
        steps,
        evidenceSummary,
        ranAtMs: Date.now(),
      };
    },
    [
      workspace,
      agentPlaintextKeys,
      fetchExecutionEvidence,
      refreshGatewayExecutions,
      refreshIntelligence,
      refreshSystemHealth,
    ]
  );

  const currentUid = mode === 'demo' ? 'demo_admin_uid' : user?.uid ?? '';
  const userRole: MemberRole =
    workspace?.members.find((m) => m.uid === currentUid)?.role ?? 'admin';

  const value: SentinelContextValue = {
    mode,
    authBusy,
    pendingVerificationUser,
    serverDemoAuthEnabled,
    user,
    userRole,
    workspace,
    loadingData,
    sseConnected,
    firestoreConnected,
    systemHealth,
    dlqItems,
    gatewayExecutions,
    executionSummary,
    intelligenceOverview,
    intelligenceIncidents,
    intelligenceRecommendations,
    intelligenceResponses,
    intelligenceLoading,
    billingCatalog,
    billingCatalogError,
    billingStatus,
    billingLoading,
    modelPricing,
    errorMessage,
    lastIssuedKey,
    agentPlaintextKeys,
    clearLastIssuedKey: () => setLastIssuedKey(null),
    clearError: () => setErrorMessage(null),
    signInWithGoogle,
    signInWithEmail,
    signUpWithEmail,
    resendVerificationEmail,
    refreshVerificationStatus,
    enterDemoMode,
    resetDemoMode,
    logout,
    refreshSystemHealth,
    refreshDlq,
    refreshGatewayExecutions,
    refreshIntelligence,
    correlateIntelligenceNow,
    fetchIncidentDetail,
    updateIncident,
    updateResponsePolicy,
    executeSecurityResponse,
    approveSecurityResponse,
    rollbackSecurityResponse,
    refreshBilling,
    createBillingCheckout,
    verifyPayPalSubscription,
    verifyPayPalOrder,
    changeBillingPlan,
    cancelBillingSubscription,
    cancelCheckoutSession,
    previewBillingPrice,
    verifyPayPalCatalog,
    provisionPayPalPlans,
    registerPayPalWebhook,
    retryDlqItem,
    updateModelPricing: (table) => setModelPricing(table),
    registerAgent,
    setAgentStatus,
    bulkSetAgentStatus,
    revokeAndBlockAgent,
    authorizedRestoreAgent,
    rotateAgentKey,
    updateAgentCapabilities,
    createPolicy,
    updatePolicy,
    togglePolicy,
    simulatePolicy,
    verifyAuditIntegrity,
    fetchExecutionEvidence,
    verifyExecutionEvidence,
    refreshInfrastructureStatus,
    refreshRevocations,
    revokeCapabilityToken,
    cancelExecution,
    exportOrganizationBundle,
    decideApproval,
    executeApprovedAction,
    expireApprovalsNow,
    updateAlertStatus,
    updateIntegration,
    testIntegrationEndpoint,
    updateOrganizationSettings,
    addOrgMember,
    updateOrgMemberRole,
    ingestAgentEventViaGateway,
    fetchSoepManifest,
    fetchCapabilityJwks,
    rotateCapabilitySigningKey,
    revokeCapabilitySigningKey,
    listServiceIdentities,
    createServiceIdentity,
    rotateServiceIdentityKey,
    revokeServiceIdentity,
    runLiveEnforcementVerification,
  };

  return <SentinelContext.Provider value={value}>{children}</SentinelContext.Provider>;
}

export function useSentinel(): SentinelContextValue {
  const ctx = useContext(SentinelContext);
  if (!ctx) throw new Error('useSentinel must be used within SentinelProvider');
  return ctx;
}

export async function verifyAuditLogConnectivity(orgId: string): Promise<number> {
  const snap = await getDocs(
    query(collection(db, 'organizations', orgId, 'auditLogs'), limit(1))
  );
  return snap.size;
}
