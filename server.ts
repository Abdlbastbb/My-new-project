import 'dotenv/config';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import firebaseConfig from './firebase-applet-config.json' with { type: 'json' };
import {
  DEMO_AGENT_KEYS,
  DEMO_ORG_ID,
  createDemoWorkspaceState,
} from './src/lib/demoSeed.ts';
import {
  analyzeAttackPaths,
} from './src/lib/attackPath.ts';
import {
  computeAuditEntryHash,
  computeCanonicalRequestDigest,
  computeCanonicalSha256,
  computeOperationParamsDigest,
  DuplicateEventGuard,
  SlidingWindowRateLimiter,
  canExecuteApprovedRequest,
  canTransitionExecutionState,
  canonicalStringify,
  checkAgentCapabilityScope,
  estimateModelCostUsd,
  evaluateBehavioralRisk,
  evaluateGovernanceDecision,
  expireStaleApprovals,
  normalizeAgentStatus,
  redactSensitiveData,
  sanitizeExecutionForApi,
  simulatePolicyScenario,
  summarizeExecutionsLifecycle,
  updateAgentBaseline,
  validateEventTimestamp,
  validateUtcWindowSpec,
  verifyAuditChainIntegrity,
  type ActionCategory,
  type ActivityEventRecord,
  type AgentBehaviorBaseline,
  type AgentRecord,
  type ApprovalRequestRecord,
  type AuditLogRecord,
  type DlqDeliveryItem,
  type EventType,
  type ExecutionPipelineStageEntry,
  type MemberRole,
  type ModelPricingTable,
  type OrgMemberRecord,
  type OrganizationRecord,
  type PolicyRecord,
  type ProtectedExecutionRecord,
  type SaasPlanId,
  type SecurityAlertRecord,
} from './src/lib/sentinelEngine.ts';
import {
  evaluateSubscriptionEntitlements,
  getBillingPlanSpec,
  type BillingCadence,
} from './src/lib/billingDomain.ts';
import {
  BillingService,
  type OrgBillingState,
  type PersistedBillingGlobalSnapshot,
  type PersistedBillingOrgSnapshot,
} from './server/billing/billingService.ts';
import { BillingConfigurationError, parsePayPalCustomId } from './server/billing/providers.ts';
import {
  hydrateDynamicPayPalConfig,
  isNetlifyBlobsAvailable,
  loadBillingGlobalFromStore,
  loadOrgBundleFromStore,
  lookupOrgIdByProviderRefsFromStore,
  saveBillingGlobalToStore,
  saveOrgBundleToStore,
  setLocalPayPalConfigPath,
} from './server/billing/persistenceStore.ts';
import {
  assessAllAgentBehaviors,
  correlateSecurityEvents,
  evaluateDynamicRiskAssessments,
  mergeCorrelatedIncidents,
  type IncidentStatus,
  type OrgResponsePolicy,
  type ResponseActionType,
  type ResponseMode,
  type SecurityAuthFailureRecord,
  type SecurityIncidentRecord,
  type SecurityResponseRecord,
} from './src/lib/securityIntelligence.ts';
import {
  approvePendingSecurityResponse,
  executeControlledSecurityResponse,
  exportIntelligenceSnapshot,
  getIntelligenceSummaryAndRecommendations,
  hydrateIntelligenceState,
  recordOrgAuthFailure,
  rollbackExecutedSecurityResponse,
  runTelemetryCorrelation,
  updateIncidentRecord,
  updateOrgResponsePolicyRecord,
  type PersistedIntelligenceSnapshot,
} from './server/intelligence/intelligenceService.ts';
import {
  DEFAULT_CAPABILITY_AUDIENCE,
} from './server/capability/capabilityService.ts';
import {
  createKeyProviderFromEnv,
  KeyProviderNotConfiguredError,
  type CryptographicKeyProvider,
} from './server/crypto/keyProvider.ts';
import {
  createLocalInfrastructureRegistry,
} from './server/infrastructure/localAdapters.ts';
import type { AuditAnchorReceipt } from './server/infrastructure/interfaces.ts';
import {
  AtomicFileCapabilityConsumptionStore,
  FailClosedCapabilityConsumptionStore,
  type CapabilityConsumptionStore,
} from './server/capability/consumptionStore.ts';
import {
  SOEP_PROTOCOL_VERSION,
  buildSoepManifest,
} from './server/protocol/soepManifest.ts';
import {
  authenticateServiceKeyAcrossOrgs,
  createServiceIdentityRecord,
  generateServiceIdentityKey,
  sanitizeServiceIdentity,
  serviceSupportsAudience,
  validateScopedDelegation,
  type DelegationRequestInput,
  type ServiceIdentityRecord,
} from './server/identity/serviceIdentityService.ts';
import {
  scrubOpenAISecret,
  verifyOpenAIConnectivity,
} from './server/integrations/openaiConfig.ts';

function resolveServerBaseDir(): string {
  try {
    if (typeof import.meta !== 'undefined' && typeof import.meta.url === 'string' && import.meta.url) {
      return path.dirname(fileURLToPath(import.meta.url));
    }
  } catch {
    // Fallback for CommonJS serverless bundles where import.meta.url is undefined
  }
  if (typeof __dirname === 'string' && __dirname) {
    return __dirname;
  }
  return process.cwd();
}

const SERVER_BASE_DIR = resolveServerBaseDir();
function resolvePackageVersion(): string {
  try {
    const raw = fs.readFileSync(path.join(SERVER_BASE_DIR, 'package.json'), 'utf8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    if (typeof parsed.version === 'string' && parsed.version.trim()) {
      return parsed.version.trim();
    }
  } catch {
    // Fallback if package.json cannot be read
  }
  return '1.0.0-rc.1';
}
const APP_VERSION = resolvePackageVersion();

function isServerlessRuntime(): boolean {
  return Boolean(
    process.env.AWS_LAMBDA_FUNCTION_NAME ||
      process.env.AWS_EXECUTION_ENV ||
      process.env.LAMBDA_TASK_ROOT ||
      process.env.NETLIFY === 'true' ||
      process.env.NETLIFY === '1' ||
      process.env.NETLIFY_LOCAL === 'true' ||
      process.env.NETLIFY_BLOBS_CONTEXT ||
      process.env.NETLIFY_SITE_ID ||
      process.env.DEPLOY_ID
  );
}

function resolveAllowedCorsOrigins(): { origins: Set<string>; hosts: Set<string> } {
  const origins = new Set<string>();
  const hosts = new Set<string>();
  const addOrigin = (candidate: string | undefined) => {
    if (!candidate) return;
    const trimmed = candidate.trim().replace(/^(['"])(.*)\1$/, '$2').trim();
    if (!trimmed || trimmed === '*') return;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        origins.add(parsed.origin);
        hosts.add(parsed.host.toLowerCase());
        hosts.add(parsed.hostname.toLowerCase());
      }
    } catch {
      // Ignore malformed origin values
    }
  };

  addOrigin(process.env.APP_URL);
  addOrigin(process.env.URL);
  addOrigin(process.env.DEPLOY_PRIME_URL);
  const rawCors = process.env.SENTINEL_CORS_ORIGINS || '';
  for (const part of rawCors.split(',')) {
    addOrigin(part);
  }
  return { origins, hosts };
}
const { origins: ALLOWED_CORS_ORIGINS, hosts: ALLOWED_ORIGIN_HOSTS } = resolveAllowedCorsOrigins();

const rawEnvPort = Number(process.env.PORT);
const inAiStudioProxyContainer = fs.existsSync('/app/control-plane-api');
const PORT = process.env.SENTINEL_PORT
  ? Number(process.env.SENTINEL_PORT) || 3000
  : !rawEnvPort ||
      (rawEnvPort === 8080 && (process.env.NODE_ENV !== 'production' || inAiStudioProxyContainer))
    ? 3000
    : rawEnvPort;
const BOOT_TIME_MS = Date.now();
const rawStatePath = process.env.SENTINEL_GATEWAY_STATE_PATH?.trim();
const effectiveStatePath =
  rawStatePath && (rawStatePath.includes('/') || rawStatePath.includes('\\') || rawStatePath.endsWith('.json'))
    ? rawStatePath
    : isServerlessRuntime()
      ? path.join(os.tmpdir(), 'sentinel-runtime', 'gateway-state.json')
      : '.sentinel-runtime/gateway-state.json';
const RUNTIME_STATE_PATH = path.resolve(SERVER_BASE_DIR, effectiveStatePath);
setLocalPayPalConfigPath(`${RUNTIME_STATE_PATH}.paypal-config.json`);

if (!getApps().length && firebaseConfig.projectId) {
  initializeApp({ projectId: firebaseConfig.projectId });
}
const adminAuth = getAuth();

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function hmacSha256Hex(secret: string, value: string): string {
  return crypto.createHmac('sha256', secret).update(value, 'utf8').digest('hex');
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function resolveCapabilitySigningSecret(): string {
  const rawEnv =
    process.env.SENTINEL_CAPABILITY_SECRET || process.env.SENTINEL_GATEWAY_SIGNING_SECRET;
  const fromEnv = rawEnv?.trim().replace(/^(['"])(.*)\1$/, '$2').trim();
  if (fromEnv && fromEnv.length >= 16 && !/^MY_[A-Z0-9_]+$/i.test(fromEnv)) {
    return fromEnv;
  }
  const keyFilePath = `${RUNTIME_STATE_PATH}.key`;
  try {
    if (fs.existsSync(keyFilePath)) {
      const existing = fs.readFileSync(keyFilePath, 'utf8').trim();
      if (existing.length >= 32) return existing;
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.mkdirSync(path.dirname(keyFilePath), { recursive: true });
    fs.writeFileSync(keyFilePath, generated, { encoding: 'utf8', mode: 0o600 });
    return generated;
  } catch {
    return crypto.randomBytes(32).toString('hex');
  }
}

const GATEWAY_CAPABILITY_SECRET = resolveCapabilitySigningSecret();
const GATEWAY_AUDIT_MAC_SECRET = hmacSha256Hex(GATEWAY_CAPABILITY_SECRET, 'sentinel:audit-mac:v1');

const capabilityKeyManager: CryptographicKeyProvider = createKeyProviderFromEnv({
  keyRingPath: `${RUNTIME_STATE_PATH}.ed25519-keyring.json`,
});

const infrastructureRegistry = createLocalInfrastructureRegistry({
  getAuditMacKey: () => Buffer.from(GATEWAY_AUDIT_MAC_SECRET, 'utf8'),
});

function createConsumptionStoreFromEnv(): CapabilityConsumptionStore {
  if (process.env.SENTINEL_CAPABILITY_STORE_MODE === 'fail_closed_fault') {
    return new FailClosedCapabilityConsumptionStore(
      'Replay-protection storage explicitly set to fail-closed degraded mode.'
    );
  }
  const claimDir =
    process.env.SENTINEL_CAPABILITY_CLAIM_DIR?.trim() ||
    path.join(path.dirname(RUNTIME_STATE_PATH), `cap-claims-${sha256Hex(RUNTIME_STATE_PATH).slice(0, 8)}`);
  try {
    return new AtomicFileCapabilityConsumptionStore(claimDir);
  } catch (err) {
    return new FailClosedCapabilityConsumptionStore(
      `Replay-protection storage initialization failed (${err instanceof Error ? err.message : 'IO error'})`
    );
  }
}

const capabilityConsumptionStore = createConsumptionStoreFromEnv();

function generateAgentKey(): { plaintextKeyOnce: string; apiKeyPrefix: string; apiKeyHash: string } {
  const token = crypto.randomBytes(18).toString('hex');
  const plaintextKeyOnce = `snt_live_${token}`;
  const apiKeyPrefix = plaintextKeyOnce.slice(0, 16);
  const apiKeyHash = sha256Hex(plaintextKeyOnce);
  return { plaintextKeyOnce, apiKeyPrefix, apiKeyHash };
}

function scrubSecretValues(input: string): string {
  let sanitized = scrubOpenAISecret(input);
  const ppSecret = process.env.PAYPAL_CLIENT_SECRET?.trim();
  if (ppSecret && ppSecret.length >= 6) {
    sanitized = sanitized.split(ppSecret).join('[REDACTED_PAYPAL_SECRET]');
  }
  const ppWebhookId = process.env.PAYPAL_WEBHOOK_ID?.trim();
  if (ppWebhookId && ppWebhookId.length >= 6) {
    sanitized = sanitized.split(ppWebhookId).join('[REDACTED_WEBHOOK_ID]');
  }
  return sanitized;
}

function logStructured(
  level: 'info' | 'warn' | 'error',
  event: string,
  fields: Record<string, unknown> = {}
): void {
  const safeFields: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    safeFields[k] = typeof v === 'string' ? scrubSecretValues(v) : v;
  }
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    service: 'sentinel-control-plane',
    event,
    ...safeFields,
  });
  if (level === 'error') {
    console.error(line);
  } else {
    console.log(line);
  }
}

function isPrivateIpv4Octets(parts: number[]): boolean {
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return false;
  if (parts[0] === 10) return true;
  if (parts[0] === 127) return true;
  if (parts[0] === 169 && parts[1] === 254) return true;
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  if (parts[0] === 192 && parts[1] === 168) return true;
  if (parts[0] === 0) return true;
  if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
  return false;
}

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const lower = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '::1' ||
    lower === '::' ||
    lower === '0:0:0:0:0:0:0:1' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }
  const v4 = lower.startsWith('::ffff:') ? lower.slice(7) : lower;
  if (net.isIP(v4) === 4) {
    return isPrivateIpv4Octets(v4.split('.').map(Number));
  }
  if (lower.startsWith('::ffff:')) {
    const hexGroups = lower.slice(7).split(':');
    if (hexGroups.length === 2 && hexGroups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) {
      const hi = Number.parseInt(hexGroups[0], 16);
      const lo = Number.parseInt(hexGroups[1], 16);
      return isPrivateIpv4Octets([(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff]);
    }
    return true;
  }
  if (
    net.isIP(lower) === 6 &&
    (lower.startsWith('fc') || lower.startsWith('fd') || /^fe[89ab][0-9a-f]/.test(lower))
  ) {
    return true;
  }
  return false;
}

interface GatewayOrgState {
  organization: OrganizationRecord;
  members: OrgMemberRecord[];
  agents: AgentRecord[];
  serviceIdentities: ServiceIdentityRecord[];
  policies: PolicyRecord[];
  approvals: Map<string, ApprovalRequestRecord>;
  executions: Map<string, ProtectedExecutionRecord>;
  executionIdempotency: Map<string, string>;
  baselines: Map<string, AgentBehaviorBaseline>;
  auditLogs: AuditLogRecord[];
  events: ActivityEventRecord[];
  dlq: DlqDeliveryItem[];
  customPricing?: ModelPricingTable;
  recentTimestampsByAgent: Map<string, number[]>;
  billing: OrgBillingState;
  incidents: SecurityIncidentRecord[];
  responsePolicy: OrgResponsePolicy;
  securityResponses: SecurityResponseRecord[];
  failedAuthRecords: SecurityAuthFailureRecord[];
}

interface PersistedRuntimeState {
  dedupeKeys: Array<[string, number]>;
  seenNonces: Array<[string, number]>;
  billingGlobal?: PersistedBillingGlobalSnapshot;
  orgs: Record<
    string,
    {
      organization?: OrganizationRecord;
      members?: OrgMemberRecord[];
      agents?: AgentRecord[];
      serviceIdentities?: ServiceIdentityRecord[];
      policies?: PolicyRecord[];
      approvals?: ApprovalRequestRecord[];
      customPricing?: ModelPricingTable;
      executions: ProtectedExecutionRecord[];
      executionIdempotency: Array<[string, string]>;
      baselines: Array<[string, AgentBehaviorBaseline]>;
      auditLogs?: AuditLogRecord[];
      events?: ActivityEventRecord[];
      dlq: DlqDeliveryItem[];
      billing?: PersistedBillingOrgSnapshot;
      intelligence?: PersistedIntelligenceSnapshot;
    }
  >;
}

const billingService = new BillingService();
const gatewayOrgs = new Map<string, GatewayOrgState>();
const sseClientsByOrg = new Map<string, Set<express.Response>>();
const sseStreamTickets = new Map<
  string,
  { orgId: string; uid: string; isDemo: boolean; expiresAtMs: number }
>();
const auditWriteQueues = new Map<string, Promise<unknown>>();
const ipRateLimiter = new SlidingWindowRateLimiter(3000, 60_000);
const billingPublicRateLimiter = new SlidingWindowRateLimiter(120, 60_000);
const billingWebhookRateLimiter = new SlidingWindowRateLimiter(300, 60_000);
const openaiVerifyRateLimiter = new SlidingWindowRateLimiter(20, 60_000);
const agentRateLimiter = new SlidingWindowRateLimiter(60, 60_000);
const failedAuthTracker = new SlidingWindowRateLimiter(200, 5 * 60_000);
const dedupeGuard = new DuplicateEventGuard(3_600_000);
const nonceReplayGuard = new DuplicateEventGuard(10 * 60_000);
const inFlightExecutionLocks = new Set<string>();

function withOrgAuditLock<T>(orgId: string, fn: () => Promise<T>): Promise<T> {
  const prev = auditWriteQueues.get(orgId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const settled = next.then(
    () => undefined,
    () => undefined
  );
  auditWriteQueues.set(orgId, settled);
  return next;
}

// Observability telemetry ring buffers
const apiLatencySamplesMs: number[] = [];
const approvalTurnaroundSamplesMs: number[] = [];
const recentIngestTimestampsMs: number[] = [];
let totalIngestedSinceBoot = 0;
let recentFailedAuthsTotal = 0;
let apiErrorCountSinceBoot = 0;
let persistTimer: NodeJS.Timeout | null = null;

function recordLatencySample(durationMs: number): void {
  apiLatencySamplesMs.push(durationMs);
  if (apiLatencySamplesMs.length > 500) {
    apiLatencySamplesMs.shift();
  }
}

function computePercentile(samples: number[], pct: number): number {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((pct / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

function persistRuntimeSnapshotSync(): void {
  try {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    const nowMs = Date.now();
    fs.mkdirSync(path.dirname(RUNTIME_STATE_PATH), { recursive: true });
    const snapshot: PersistedRuntimeState = {
      dedupeKeys: dedupeGuard.exportEntries(nowMs),
      seenNonces: nonceReplayGuard.exportEntries(nowMs),
      billingGlobal: billingService.exportGlobalSnapshot(),
      orgs: {},
    };
    for (const [orgId, orgState] of gatewayOrgs.entries()) {
      const sortedApprovals = Array.from(orgState.approvals.values()).sort((a, b) => {
        const aActive = a.status === 'pending' || a.status === 'approved' ? 1 : 0;
        const bActive = b.status === 'pending' || b.status === 'approved' ? 1 : 0;
        if (aActive !== bActive) return aActive - bActive;
        return a.updatedAtMs - b.updatedAtMs;
      });
      const sortedExecutions = Array.from(orgState.executions.values()).sort((a, b) => {
        const aActive =
          a.state === 'APPROVAL_REQUIRED' || a.state === 'APPROVED' || a.state === 'EXECUTING' ? 1 : 0;
        const bActive =
          b.state === 'APPROVAL_REQUIRED' || b.state === 'APPROVED' || b.state === 'EXECUTING' ? 1 : 0;
        if (aActive !== bActive) return aActive - bActive;
        return a.updatedAtMs - b.updatedAtMs;
      });
      const keptExecutions = sortedExecutions.slice(-400);
      const keptExecIds = new Set(keptExecutions.map((e) => e.id));
      const keptIdempotency = Array.from(orgState.executionIdempotency.entries()).filter(([, execId]) =>
        keptExecIds.has(execId)
      );

      snapshot.orgs[orgId] = {
        organization: orgState.organization,
        members: orgState.members,
        agents: orgState.agents,
        serviceIdentities: orgState.serviceIdentities,
        policies: orgState.policies,
        approvals: sortedApprovals.slice(-400),
        customPricing: orgState.customPricing,
        executions: keptExecutions,
        executionIdempotency: keptIdempotency.slice(-400),
        baselines: Array.from(orgState.baselines.entries()),
        auditLogs: orgState.auditLogs.slice(-5000),
        events: orgState.events.slice(0, 200),
        dlq: orgState.dlq.slice(0, 150),
        billing: billingService.exportOrgSnapshot(orgState.billing),
        intelligence: exportIntelligenceSnapshot(orgState),
      };
    }
    const tmpPath = `${RUNTIME_STATE_PATH}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(snapshot), 'utf8');
    fs.renameSync(tmpPath, RUNTIME_STATE_PATH);
  } catch (err) {
    logStructured('warn', 'runtime_persist_failed', {
      error: err instanceof Error ? err.message : 'Unknown error',
    });
  }
}

function scheduleRuntimePersist(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    persistRuntimeSnapshotSync();
  }, 150);
}

function computeAuditRecordMac(entry: { id: string; prevHash?: string; entryHash?: string; orgId: string }): string {
  return hmacSha256Hex(
    GATEWAY_AUDIT_MAC_SECRET,
    `${entry.orgId}|${entry.id}|${entry.prevHash || ''}|${entry.entryHash || ''}`
  );
}

function buildSignedDemoAuditLogs(rawLogs: AuditLogRecord[]): AuditLogRecord[] {
  const ordered = [...rawLogs].sort((a, b) => a.createdAtMs - b.createdAtMs);
  let prevHash = '0'.repeat(64);
  const signedAsc: AuditLogRecord[] = [];
  for (const item of ordered) {
    const base: Omit<AuditLogRecord, 'prevHash' | 'entryHash' | 'entryMac'> = {
      ...item,
      canonicalVersion: 2,
    };
    const entryHash = sha256Hex(
      canonicalStringify({
        v: 2,
        prevHash,
        id: base.id,
        orgId: base.orgId,
        ownerUid: base.ownerUid,
        actorUid: base.actorUid,
        actorEmail: base.actorEmail,
        action: base.action,
        targetType: base.targetType,
        targetId: base.targetId,
        severity: base.severity,
        summary: base.summary,
        correlationId: base.correlationId,
        policyVersion: base.policyVersion,
        executionId: base.executionId,
        requestDigest: base.requestDigest,
        resultDigest: base.resultDigest,
        executionReceipt: base.executionReceipt,
        createdAtMs: base.createdAtMs,
      })
    );
    const entryMac = computeAuditRecordMac({
      id: base.id,
      orgId: base.orgId,
      prevHash,
      entryHash,
    });
    signedAsc.push({ ...base, prevHash, entryHash, entryMac });
    prevHash = entryHash;
  }
  return signedAsc.reverse();
}

async function verifyAuditLogsWithMac(
  logs: AuditLogRecord[],
  requireMac = false,
  opts?: { requireGenesis?: boolean }
) {
  const result = await verifyAuditChainIntegrity(logs, { requireGenesis: opts?.requireGenesis });
  const ordered = [...logs].sort((a, b) => a.createdAtMs - b.createdAtMs);
  const brokenLinks = [...result.brokenLinks];
  const brokenIds = new Set(brokenLinks.map((b) => b.logId));
  let validLinks = result.validLinks;
  let macVerifiedCount = 0;
  let sawMac = requireMac;

  for (let i = 0; i < ordered.length; i += 1) {
    const item = ordered[i];
    const hasMac = typeof item.entryMac === 'string' && item.entryMac.length > 0;
    if (hasMac || item.canonicalVersion === 2) sawMac = true;
    if (brokenIds.has(item.id)) continue;

    if (hasMac || sawMac) {
      const expectedMac = computeAuditRecordMac(item);
      if (!item.entryMac || !timingSafeHexEqual(item.entryMac.toLowerCase(), expectedMac)) {
        brokenLinks.push({
          index: i,
          logId: item.id,
          reason: hasMac
            ? 'Audit MAC verification failed (possible coordinated chain recomputation without server secret)'
            : 'Audit MAC missing after MAC-protected chain point (possible downgrade tampering)',
        });
        validLinks = Math.max(0, validLinks - 1);
      } else {
        macVerifiedCount += 1;
      }
    }
  }

  return {
    ...result,
    valid: brokenLinks.length === 0,
    validLinks,
    macVerifiedCount,
    brokenLinks,
  };
}

async function appendGatewayAuditLog(
  orgState: GatewayOrgState,
  entry: Omit<AuditLogRecord, 'id' | 'orgId' | 'ownerUid' | 'prevHash' | 'entryHash' | 'entryMac' | 'canonicalVersion' | 'createdAtMs'>
): Promise<AuditLogRecord> {
  return withOrgAuditLock(orgState.organization.id, async () => {
    const prevHeadMs = orgState.auditLogs[0]?.createdAtMs ?? 0;
    const now = Math.max(Date.now(), prevHeadMs + 1);
    const id = `aud_${crypto.randomBytes(6).toString('hex')}`;
    const prevHash = orgState.auditLogs[0]?.entryHash || '0'.repeat(64);
    const baseRecord: Omit<AuditLogRecord, 'entryHash' | 'prevHash' | 'entryMac'> = {
      id,
      orgId: orgState.organization.id,
      ownerUid: orgState.organization.ownerId,
      ...entry,
      canonicalVersion: 2,
      createdAtMs: now,
    };
    const entryHash = await computeAuditEntryHash(prevHash, baseRecord, 2);
    const entryMac = computeAuditRecordMac({
      id,
      orgId: orgState.organization.id,
      prevHash,
      entryHash,
    });
    const record: AuditLogRecord = {
      ...baseRecord,
      prevHash,
      entryHash,
      entryMac,
    };
    orgState.auditLogs.unshift(record);
    if (orgState.auditLogs.length > 5000) {
      // Preserve earliest genesis record when trimming excessive in-memory history
      orgState.auditLogs.splice(orgState.auditLogs.length - 2, 1);
    }
    scheduleRuntimePersist();
    return record;
  });
}

function initDemoGateway(): void {
  const demo = createDemoWorkspaceState();
  const defaultDemoAgents = demo.agents.map((agent) => {
    const rawKey = DEMO_AGENT_KEYS[agent.id];
    if (!rawKey) return agent;
    return {
      ...agent,
      apiKeyPrefix: rawKey.slice(0, 16),
      apiKeyHash: sha256Hex(rawKey),
    };
  });

  let persistedRaw: PersistedRuntimeState | undefined;
  let persistedOrg: PersistedRuntimeState['orgs'][string] | undefined;
  try {
    if (fs.existsSync(RUNTIME_STATE_PATH)) {
      persistedRaw = JSON.parse(fs.readFileSync(RUNTIME_STATE_PATH, 'utf8')) as PersistedRuntimeState;
      persistedOrg = persistedRaw.orgs?.[DEMO_ORG_ID];
      if (persistedRaw.billingGlobal) {
        billingService.importGlobalSnapshot(persistedRaw.billingGlobal);
      }
      if (Array.isArray(persistedRaw.dedupeKeys)) {
        dedupeGuard.importEntries(persistedRaw.dedupeKeys);
      }
      if (Array.isArray(persistedRaw.seenNonces)) {
        nonceReplayGuard.importEntries(persistedRaw.seenNonces);
      }
    }
  } catch (err) {
    try {
      if (fs.existsSync(RUNTIME_STATE_PATH)) {
        fs.copyFileSync(RUNTIME_STATE_PATH, `${RUNTIME_STATE_PATH}.corrupt-${Date.now()}`);
      }
    } catch {
      // Best-effort quarantine copy
    }
    logStructured('warn', 'runtime_snapshot_corrupt', {
      error: err instanceof Error ? err.message : 'Corrupted snapshot quarantined',
    });
  }

  const demoAgents =
    Array.isArray(persistedOrg?.agents) && persistedOrg.agents.length > 0
      ? persistedOrg.agents.map((a) => ({ ...a, status: normalizeAgentStatus(a.status) }))
      : defaultDemoAgents;
  const demoPolicies =
    Array.isArray(persistedOrg?.policies) && persistedOrg.policies.length > 0
      ? persistedOrg.policies
      : demo.policies;
  const demoApprovals = new Map<string, ApprovalRequestRecord>();
  const approvalSource =
    Array.isArray(persistedOrg?.approvals) && persistedOrg.approvals.length > 0
      ? persistedOrg.approvals
      : demo.approvals;
  for (const apr of approvalSource) {
    demoApprovals.set(apr.id, apr);
  }

  const executions = new Map<string, ProtectedExecutionRecord>();
  for (const exec of persistedOrg?.executions ?? []) {
    executions.set(exec.id, exec);
  }
  const executionIdempotency = new Map<string, string>(persistedOrg?.executionIdempotency ?? []);
  const baselines = new Map<string, AgentBehaviorBaseline>(persistedOrg?.baselines ?? []);
  const auditLogs =
    Array.isArray(persistedOrg?.auditLogs) && persistedOrg.auditLogs.length > 0
      ? persistedOrg.auditLogs
      : buildSignedDemoAuditLogs(demo.auditLogs);
  const events =
    Array.isArray(persistedOrg?.events) && persistedOrg.events.length > 0
      ? persistedOrg.events
      : [...demo.events];

  for (const evt of events) {
    if (!baselines.has(evt.agentId)) {
      baselines.set(
        evt.agentId,
        updateAgentBaseline(undefined, {
          agentId: evt.agentId,
          toolName: evt.toolName,
          actionCategory: evt.actionCategory,
          estimatedCostUsd: evt.estimatedCostUsd,
          wasViolation: evt.decision === 'blocked',
          nowMs: evt.createdAtMs,
        })
      );
    }
  }

  const demoOrgRecord = persistedOrg?.organization ?? demo.organization;
  const demoIntel = hydrateIntelligenceState(DEMO_ORG_ID, persistedOrg?.intelligence);
  if (demoIntel.incidents.length === 0 && events.length > 0) {
    const seededCandidates = correlateSecurityEvents({
      organization: demoOrgRecord,
      agents: demoAgents,
      policies: demoPolicies,
      events,
      executions: Array.from(executions.values()),
      approvals: Array.from(demoApprovals.values()),
      baselines,
      failedAuths: demoIntel.failedAuthRecords,
    });
    let seedSeq = 0;
    const mergedSeed = mergeCorrelatedIncidents({
      orgId: DEMO_ORG_ID,
      existingIncidents: [],
      candidates: seededCandidates,
      makeId: (p) => `${p}_seed_${++seedSeq}`,
    });
    demoIntel.incidents = mergedSeed.incidents;
  }

  gatewayOrgs.set(DEMO_ORG_ID, {
    organization: demoOrgRecord,
    members:
      Array.isArray(persistedOrg?.members) && persistedOrg.members.length > 0
        ? persistedOrg.members
        : demo.members,
    agents: demoAgents,
    serviceIdentities: Array.isArray(persistedOrg?.serviceIdentities) ? persistedOrg.serviceIdentities : [],
    policies: demoPolicies,
    approvals: demoApprovals,
    executions,
    executionIdempotency,
    baselines,
    auditLogs,
    events,
    dlq: persistedOrg?.dlq ?? [],
    customPricing: persistedOrg?.customPricing,
    recentTimestampsByAgent: new Map(),
    billing: billingService.createOrgBillingState(demoOrgRecord, persistedOrg?.billing, 'none'),
    incidents: demoIntel.incidents,
    responsePolicy: demoIntel.responsePolicy,
    securityResponses: demoIntel.securityResponses,
    failedAuthRecords: demoIntel.failedAuthRecords,
  });

  if (persistedRaw?.orgs) {
    for (const [orgId, orgSnap] of Object.entries(persistedRaw.orgs)) {
      if (orgId === DEMO_ORG_ID || !orgSnap?.organization) continue;
      const orgExecs = new Map<string, ProtectedExecutionRecord>();
      for (const exec of orgSnap.executions ?? []) orgExecs.set(exec.id, exec);
      const orgApprovals = new Map<string, ApprovalRequestRecord>();
      for (const apr of orgSnap.approvals ?? []) orgApprovals.set(apr.id, apr);
      const orgIntel = hydrateIntelligenceState(orgId, orgSnap.intelligence);
      gatewayOrgs.set(orgId, {
        organization: orgSnap.organization,
        members: Array.isArray(orgSnap.members) ? orgSnap.members : [],
        agents: Array.isArray(orgSnap.agents)
          ? orgSnap.agents.map((a) => ({ ...a, status: normalizeAgentStatus(a.status) }))
          : [],
        serviceIdentities: Array.isArray(orgSnap.serviceIdentities) ? orgSnap.serviceIdentities : [],
        policies: Array.isArray(orgSnap.policies) ? orgSnap.policies : [],
        approvals: orgApprovals,
        executions: orgExecs,
        executionIdempotency: new Map<string, string>(orgSnap.executionIdempotency ?? []),
        baselines: new Map<string, AgentBehaviorBaseline>(orgSnap.baselines ?? []),
        auditLogs: Array.isArray(orgSnap.auditLogs) ? orgSnap.auditLogs : [],
        events: Array.isArray(orgSnap.events) ? orgSnap.events : [],
        dlq: Array.isArray(orgSnap.dlq) ? orgSnap.dlq : [],
        customPricing: orgSnap.customPricing,
        recentTimestampsByAgent: new Map(),
        billing: billingService.createOrgBillingState(orgSnap.organization, orgSnap.billing, 'none'),
        incidents: orgIntel.incidents,
        responsePolicy: orgIntel.responsePolicy,
        securityResponses: orgIntel.securityResponses,
        failedAuthRecords: orgIntel.failedAuthRecords,
      });
    }
  }
}

initDemoGateway();

const hydratedOrgIds = new Set<string>();
let hydratedGlobalFromBlob = false;

export async function hydrateSharedBillingAndConfig(): Promise<void> {
  await hydrateDynamicPayPalConfig();
  if (!hydratedGlobalFromBlob && isNetlifyBlobsAvailable()) {
    const remoteGlobal = await loadBillingGlobalFromStore();
    if (remoteGlobal) {
      billingService.importGlobalSnapshot(remoteGlobal);
    }
    hydratedGlobalFromBlob = true;
  }
}

export async function ensureOrgHydratedFromStore(orgId: string): Promise<GatewayOrgState | undefined> {
  const cleanOrgId = orgId.trim();
  if (!cleanOrgId) return undefined;
  if (!hydratedOrgIds.has(cleanOrgId) && isNetlifyBlobsAvailable()) {
    hydratedOrgIds.add(cleanOrgId);
    const bundle = await loadOrgBundleFromStore(cleanOrgId);
    if (bundle) {
      const existing = gatewayOrgs.get(cleanOrgId);
      const restoredBilling = billingService.createOrgBillingState(bundle.organization, bundle.billing, 'none');
      if (existing) {
        existing.organization = bundle.organization;
        if (Array.isArray(bundle.members) && bundle.members.length > 0) {
          existing.members = bundle.members;
        }
        if (Array.isArray(bundle.agents) && bundle.agents.length > 0) {
          existing.agents = bundle.agents.map((a) => ({ ...a, status: normalizeAgentStatus(a.status) }));
        }
        if (Array.isArray(bundle.policies) && bundle.policies.length > 0) {
          existing.policies = bundle.policies;
        }
        if (bundle.customPricing) existing.customPricing = bundle.customPricing;
        if (Array.isArray(bundle.auditLogs) && bundle.auditLogs.length > 0) {
          existing.auditLogs = bundle.auditLogs;
        }
        existing.billing = restoredBilling;
      } else {
        const orgIntel = hydrateIntelligenceState(cleanOrgId);
        gatewayOrgs.set(cleanOrgId, {
          organization: bundle.organization,
          members: Array.isArray(bundle.members) ? bundle.members : [],
          agents: Array.isArray(bundle.agents)
            ? bundle.agents.map((a) => ({ ...a, status: normalizeAgentStatus(a.status) }))
            : [],
          serviceIdentities: [],
          policies: Array.isArray(bundle.policies) ? bundle.policies : [],
          approvals: new Map(),
          executions: new Map(),
          executionIdempotency: new Map(),
          baselines: new Map(),
          auditLogs: Array.isArray(bundle.auditLogs) ? bundle.auditLogs : [],
          events: [],
          dlq: [],
          customPricing: bundle.customPricing,
          recentTimestampsByAgent: new Map(),
          billing: restoredBilling,
          incidents: orgIntel.incidents,
          responsePolicy: orgIntel.responsePolicy,
          securityResponses: orgIntel.securityResponses,
          failedAuthRecords: orgIntel.failedAuthRecords,
        });
      }
    }
  }
  return gatewayOrgs.get(cleanOrgId);
}

async function persistOrgBillingDurable(orgId: string): Promise<void> {
  persistRuntimeSnapshotSync();
  if (!isNetlifyBlobsAvailable()) return;
  try {
    await saveBillingGlobalToStore(billingService.exportGlobalSnapshot());
    const orgState = gatewayOrgs.get(orgId);
    if (orgState) {
      hydratedOrgIds.add(orgId);
      await saveOrgBundleToStore(orgId, {
        organization: orgState.organization,
        members: orgState.members,
        agents: orgState.agents,
        policies: orgState.policies,
        customPricing: orgState.customPricing,
        auditLogs: orgState.auditLogs.slice(0, 500),
        billing: billingService.exportOrgSnapshot(orgState.billing),
        updatedAtMs: Date.now(),
      });
    }
  } catch (err) {
    logStructured('warn', 'durable_billing_persist_failed', {
      orgId,
      error: err instanceof Error ? err.message : 'Unknown error',
    });
  }
}

function broadcastOrgUpdate(
  orgId: string,
  payload: {
    type: 'event.ingested';
    event: ActivityEventRecord;
    approval: ApprovalRequestRecord | null;
    alert: SecurityAlertRecord | null;
  }
): void {
  const clients = sseClientsByOrg.get(orgId);
  if (!clients || clients.size === 0) return;
  const serialized = `event: ingested\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of clients) {
    try {
      res.write(serialized);
    } catch {
      clients.delete(res);
    }
  }
}

function getOrgMemberRole(orgState: GatewayOrgState | undefined, uid: string): MemberRole | null {
  if (!orgState) return null;
  if (orgState.organization.ownerId === uid) return 'admin';
  const member = orgState.members.find((m) => m.uid === uid);
  return member?.role ?? null;
}

function roleHasPrivilege(role: MemberRole | null, required: MemberRole): boolean {
  if (!role) return false;
  const rank: Record<MemberRole, number> = { viewer: 1, operator: 2, admin: 3 };
  return rank[role] >= rank[required];
}

function isDemoAuthEnabled(): boolean {
  if (process.env.SENTINEL_ALLOW_DEMO_AUTH === 'true') return true;
  if (process.env.SENTINEL_ALLOW_DEMO_AUTH === 'false') return false;
  return process.env.NODE_ENV !== 'production';
}

function resolveDashboardOrg(
  dashAuth: { ok: true; uid: string; email: string; isDemo: boolean },
  orgId: string,
  requiredRole: MemberRole = 'viewer'
): { ok: true; orgState: GatewayOrgState; role: MemberRole } | { ok: false; status: number; error: string } {
  if (dashAuth.isDemo && orgId !== DEMO_ORG_ID) {
    return { ok: false, status: 403, error: 'Demo mode restricted to sandbox organization.' };
  }
  const orgState = gatewayOrgs.get(orgId);
  if (!orgState) {
    return { ok: false, status: 404, error: 'Organization gateway state not found.' };
  }
  const role = getOrgMemberRole(orgState, dashAuth.uid);
  if (!role) {
    return { ok: false, status: 403, error: 'Cross-tenant access denied.' };
  }
  if (!roleHasPrivilege(role, requiredRole)) {
    return { ok: false, status: 403, error: `RBAC denied: ${requiredRole} or admin role required.` };
  }
  return { ok: true, orgState, role };
}

async function authorizeDashboardRequest(
  req: express.Request
): Promise<{ ok: true; uid: string; email: string; isDemo: boolean } | { ok: false; status: number; error: string }> {
  const demoOrgHeader = req.header('x-sentinel-demo-org');
  const authHeader = req.header('authorization');

  if (authHeader && authHeader.startsWith('Bearer ')) {
    const idToken = authHeader.slice('Bearer '.length).trim();
    try {
      const decoded = await adminAuth.verifyIdToken(idToken);
      if (decoded.email_verified !== true) {
        return { ok: false, status: 403, error: 'Verified email address required for dashboard access.' };
      }
      return {
        ok: true,
        uid: decoded.uid,
        email: decoded.email ?? 'verified-user@sentinel.local',
        isDemo: false,
      };
    } catch {
      return { ok: false, status: 401, error: 'Invalid or expired authentication token.' };
    }
  }

  if (demoOrgHeader === DEMO_ORG_ID) {
    if (!isDemoAuthEnabled()) {
      return { ok: false, status: 401, error: 'Demo sandbox authentication is disabled.' };
    }
    const demoActorUid = req.header('x-sentinel-demo-actor-uid');
    if (demoActorUid) {
      const demoOrg = gatewayOrgs.get(DEMO_ORG_ID);
      const member = demoOrg?.members.find((m) => m.uid === demoActorUid);
      if (member) {
        return {
          ok: true,
          uid: member.uid,
          email: member.email,
          isDemo: true,
        };
      }
      return { ok: false, status: 403, error: 'Unknown demo actor identifier.' };
    }
    return {
      ok: true,
      uid: 'demo_admin_uid',
      email: 'secops@northstar-demo.io',
      isDemo: true,
    };
  }

  return { ok: false, status: 401, error: 'Authentication required.' };
}

function authenticateAgentRequest(
  req: express.Request,
  rawBody: string
):
  | { ok: true; org: GatewayOrgState; agent: AgentRecord; clientIp: string }
  | { ok: false; status: number; code: string; error: string; retryAfterSec?: number } {
  const clientIp = req.ip || 'unknown';
  const ipLimit = ipRateLimiter.check(`ip:${clientIp}`);
  if (!ipLimit.allowed) {
    return {
      ok: false,
      status: 429,
      code: 'IP_RATE_LIMITED',
      error: 'IP rate limit exceeded.',
      retryAfterSec: ipLimit.retryAfterSec,
    };
  }

  const headerKey =
    req.header('x-sentinel-api-key') ||
    req.header('x-sentinel-key') ||
    (req.header('authorization')?.startsWith('Bearer snt_')
      ? req.header('authorization')!.slice('Bearer '.length).trim()
      : '');

  if (!headerKey || headerKey.length < 16 || headerKey.length > 128) {
    recentFailedAuthsTotal += 1;
    failedAuthTracker.check(`auth:${clientIp}`);
    return { ok: false, status: 401, code: 'INVALID_CREDENTIAL', error: 'Missing or malformed agent API key.' };
  }

  const presentedHash = sha256Hex(headerKey);
  let matchedOrg: GatewayOrgState | null = null;
  let matchedAgent: AgentRecord | null = null;

  for (const orgState of gatewayOrgs.values()) {
    for (const agent of orgState.agents) {
      if (timingSafeHexEqual(presentedHash, agent.apiKeyHash)) {
        matchedOrg = orgState;
        matchedAgent = agent;
        break;
      }
    }
    if (matchedAgent) break;
  }

  if (!matchedOrg || !matchedAgent) {
    recentFailedAuthsTotal += 1;
    failedAuthTracker.check(`auth:${clientIp}`);
    const presentedPrefix = headerKey.slice(0, 16);
    for (const orgState of gatewayOrgs.values()) {
      const prefixTarget = orgState.agents.find((a) => a.apiKeyPrefix === presentedPrefix);
      if (prefixTarget) {
        recordOrgAuthFailure(orgState, {
          agentId: prefixTarget.id,
          agentName: prefixTarget.name,
          clientIp,
          code: 'UNKNOWN_OR_ROTATED_KEY',
          reason: 'Rejected unknown or rotated credential matching agent key prefix.',
          createdAtMs: Date.now(),
        });
        scheduleRuntimePersist();
        break;
      }
    }
    return {
      ok: false,
      status: 401,
      code: 'UNKNOWN_OR_ROTATED_KEY',
      error: 'Agent credential rejected. Unknown or rotated API key.',
    };
  }

  // Enforce complete HMAC signature + timestamp + nonce whenever signing headers appear or strict signing is enabled
  const sigHeader = req.header('x-sentinel-signature');
  const tsHeader = req.header('x-sentinel-timestamp');
  const nonceHeader = req.header('x-sentinel-nonce');
  const requireSigned = process.env.SENTINEL_REQUIRE_SIGNED_REQUESTS === 'true';
  if (requireSigned || sigHeader || nonceHeader || tsHeader) {
    if (!sigHeader || !/^[0-9a-f]{64}$/i.test(sigHeader)) {
      recentFailedAuthsTotal += 1;
      failedAuthTracker.check(`auth:${clientIp}`);
      recordOrgAuthFailure(matchedOrg, {
        agentId: matchedAgent.id,
        agentName: matchedAgent.name,
        clientIp,
        code: 'MISSING_SIGNATURE',
        reason: 'Signed request missing valid 64-hex signature.',
        createdAtMs: Date.now(),
      });
      scheduleRuntimePersist();
      return {
        ok: false,
        status: 401,
        code: 'MISSING_SIGNATURE',
        error: 'Signed requests require a valid 64-hex x-sentinel-signature.',
      };
    }
    if (!tsHeader || !/^\d{10,16}$/.test(tsHeader)) {
      recordOrgAuthFailure(matchedOrg, {
        agentId: matchedAgent.id,
        agentName: matchedAgent.name,
        clientIp,
        code: 'STALE_REQUEST_TIMESTAMP',
        reason: 'Signed request malformed timestamp header.',
        createdAtMs: Date.now(),
      });
      scheduleRuntimePersist();
      return {
        ok: false,
        status: 401,
        code: 'STALE_REQUEST_TIMESTAMP',
        error: 'Signed request timestamp must be epoch milliseconds within the 5-minute replay window.',
      };
    }
    const tsNum = Number(tsHeader);
    if (!Number.isFinite(tsNum) || Math.abs(Date.now() - tsNum) > 5 * 60_000) {
      recordOrgAuthFailure(matchedOrg, {
        agentId: matchedAgent.id,
        agentName: matchedAgent.name,
        clientIp,
        code: 'STALE_REQUEST_TIMESTAMP',
        reason: 'Signed request timestamp outside 5-minute replay window.',
        createdAtMs: Date.now(),
      });
      scheduleRuntimePersist();
      return {
        ok: false,
        status: 401,
        code: 'STALE_REQUEST_TIMESTAMP',
        error: 'Signed request timestamp missing or outside 5-minute replay window.',
      };
    }
    if (!nonceHeader || nonceHeader.length < 6 || nonceHeader.length > 128) {
      recordOrgAuthFailure(matchedOrg, {
        agentId: matchedAgent.id,
        agentName: matchedAgent.name,
        clientIp,
        code: 'MISSING_NONCE',
        reason: 'Signed request missing x-sentinel-nonce.',
        createdAtMs: Date.now(),
      });
      scheduleRuntimePersist();
      return { ok: false, status: 401, code: 'MISSING_NONCE', error: 'Signed requests require x-sentinel-nonce.' };
    }
    // Separate agent HMAC secret from internal capability token signing secret
    const signedPath = req.originalUrl || req.path;
    const canonical = `${req.method.toUpperCase()}|${signedPath}|${tsHeader}|${nonceHeader}|${rawBody}`;
    const expectedSig = hmacSha256Hex(headerKey, canonical);
    if (!timingSafeHexEqual(sigHeader.toLowerCase(), expectedSig)) {
      recentFailedAuthsTotal += 1;
      failedAuthTracker.check(`auth:${clientIp}`);
      recordOrgAuthFailure(matchedOrg, {
        agentId: matchedAgent.id,
        agentName: matchedAgent.name,
        clientIp,
        code: 'INVALID_SIGNATURE',
        reason: 'HMAC request signature verification failed.',
        createdAtMs: Date.now(),
      });
      scheduleRuntimePersist();
      return {
        ok: false,
        status: 401,
        code: 'INVALID_SIGNATURE',
        error: 'HMAC request signature verification failed.',
      };
    }
    if (!nonceReplayGuard.registerIfUnique(`${matchedAgent.id}:${nonceHeader}`, Date.now())) {
      recordOrgAuthFailure(matchedOrg, {
        agentId: matchedAgent.id,
        agentName: matchedAgent.name,
        clientIp,
        code: 'REPLAY_DETECTED',
        reason: `Nonce "${nonceHeader}" replay attempt rejected.`,
        createdAtMs: Date.now(),
      });
      scheduleRuntimePersist();
      return {
        ok: false,
        status: 409,
        code: 'REPLAY_DETECTED',
        error: `Replay attack blocked: nonce "${nonceHeader}" already consumed.`,
      };
    }
    persistRuntimeSnapshotSync();
  }

  return { ok: true, org: matchedOrg, agent: matchedAgent, clientIp };
}

const VALID_EVENT_TYPES = new Set<string>([
  'tool_call',
  'execution',
  'error',
  'permission_request',
  'auth_check',
]);

const VALID_CATEGORIES = new Set<string>([
  'data_read',
  'data_export',
  'financial_tx',
  'credential_access',
  'code_exec',
  'external_api',
  'system_config',
]);

const CATEGORY_PRIVILEGE_RANK: Record<ActionCategory, number> = {
  data_read: 1,
  external_api: 2,
  data_export: 3,
  code_exec: 4,
  financial_tx: 5,
  system_config: 6,
  credential_access: 7,
};

const READ_ONLY_TOOL_VERB_RE =
  /(^|[._-])(read|select|get|list|fetch|scan|search|inspect|view|describe|check|status|diff|lookup|query|audit|snapshot)([._-]|$)/;

const MUTATING_OR_DANGEROUS_VERB_RE =
  /(^|[._-])(write|set|put|post|patch|create|update|modify|edit|delete|remove|drop|truncate|revoke|grant|assign|bind|attach|detach|refund|payout|pay|send|transfer|wire|debit|credit|withdraw|charge|disburse|drain|export|dump|backup|download|upload|exfil|exec|eval|run|spawn|invoke|deploy|connect|ssh|decrypt|sign|rotate|trigger)([._-]|$)/;

function inferCategoryFromAction(toolName: string, targetResource = ''): ActionCategory {
  const toolLower = toolName.toLowerCase();
  const resLower = targetResource.toLowerCase();
  const isStrictlyReadOnly =
    READ_ONLY_TOOL_VERB_RE.test(toolLower) && !MUTATING_OR_DANGEROUS_VERB_RE.test(toolLower);

  if (
    /(kms|secret|vault|password|passwd|private_key|oauth_token|api_key|credentials?|signing_key|ssh_key|id_rsa|keystore|token_store)/.test(
      toolLower
    ) ||
    /(\.env\b|aws_keys|secrets?(\/|$|\b)|vault(\/|$|\b)|kms(\/|$|\b)|credentials?(\/|$|\b)|private_key|\.ssh(\/|$)|\.pem\b|\.key\b|keystore|password|passwd)/.test(
      resLower
    )
  ) {
    return 'credential_access';
  }
  if (
    /(^|[._-])(exec|eval|bash|shell|powershell|spawn|deploy_code|run_script|invoke|lambda|docker|ssh|sudo|chmod|compile|subprocess|system)([._-]|$)/.test(
      toolLower
    ) ||
    /(bash|shell|exec|ssh|docker|kubectl|terraform|powershell)/.test(toolLower) ||
    (!isStrictlyReadOnly && /(^|\/)(lambda|compute|ssh|docker|shell)(\/|$)/.test(resLower))
  ) {
    return 'code_exec';
  }
  if (
    !isStrictlyReadOnly &&
    /(iam|role|policy|config|permission|grant_role|update_policy|admin|acl|firewall|dns|rbac|sudo|privileg|delete|drop|truncate|grant|revoke|chmod|chown)/.test(
      toolLower
    )
  ) {
    return 'system_config';
  }
  if (
    !isStrictlyReadOnly &&
    (/(refund|payout|stripe|billing|transfer|payment|wire|ach|sepa|swift|ledger|debit|credit|withdraw|deposit|disburse|treasury|charge|invoice)/.test(
      toolLower
    ) ||
      /(payouts?|transfers?|bank\/|swift\/|ach\/|billing\/)/.test(resLower))
  ) {
    return 'financial_tx';
  }
  if (
    !isStrictlyReadOnly &&
    (/(export|dump|parquet|backup|download_table|bulk_read|exfil|upload)/.test(toolLower) ||
      /(export|dump|parquet|backup|exfil)/.test(resLower))
  ) {
    return 'data_export';
  }
  if (/(^|[._-])(http|webhook|slack|smtp)([._-]|$)/.test(toolLower) || !isStrictlyReadOnly) {
    return 'external_api';
  }
  return 'data_read';
}

function resolveAuthoritativeCategory(
  declaredCategoryRaw: unknown,
  toolName: string,
  targetResource: string
): { ok: true; actionCategory: ActionCategory } | { ok: false; code: string; error: string } {
  const inferred = inferCategoryFromAction(toolName, targetResource);
  const hasDeclared = typeof declaredCategoryRaw === 'string' && declaredCategoryRaw.trim().length > 0;
  if (!hasDeclared) {
    return { ok: true, actionCategory: inferred };
  }
  const declaredStr = declaredCategoryRaw.trim();
  if (!VALID_CATEGORIES.has(declaredStr)) {
    return { ok: false, code: 'INVALID_CATEGORY', error: 'Invalid actionCategory.' };
  }
  const declared = declaredStr as ActionCategory;
  if (CATEGORY_PRIVILEGE_RANK[inferred] > CATEGORY_PRIVILEGE_RANK[declared]) {
    return {
      ok: false,
      code: 'CATEGORY_MISMATCH',
      error: `Declared actionCategory "${declared}" is lower privilege than classified "${inferred}" for tool "${toolName}" on "${targetResource}".`,
    };
  }
  return { ok: true, actionCategory: declared };
}

function evaluateLiveExecutionPolicyDrift(
  orgState: GatewayOrgState,
  agent: AgentRecord,
  exec: {
    actionCategory: ActionCategory;
    toolName: string;
    targetResource: string;
    resourceOwnerOrgId?: string;
    requestedPermissions?: string[];
    sourceIp?: string;
    payloadSummary?: string;
    estimatedCostUsd?: number;
    matchedPolicyId?: string | null;
    policyVersion?: number;
    approvalId?: string;
  },
  now: number
):
  | { ok: true; livePolicyCheck: ReturnType<typeof evaluateGovernanceDecision> }
  | { ok: false; error: string } {
  if (exec.matchedPolicyId) {
    const boundPolicy = orgState.policies.find((p) => p.id === exec.matchedPolicyId);
    if (
      !boundPolicy ||
      !boundPolicy.enabled ||
      boundPolicy.effect === 'deny' ||
      (boundPolicy.version ?? 1) !== (exec.policyVersion ?? 1)
    ) {
      return {
        ok: false,
        error: `Authorizing policy ${exec.matchedPolicyId} was disabled, denied, or modified after authorization.`,
      };
    }
  }

  const liveRisk = evaluateBehavioralRisk({
    agent,
    actionCategory: exec.actionCategory,
    eventType: 'permission_request',
    toolName: exec.toolName,
    targetResource: exec.targetResource,
    payloadSummary: exec.payloadSummary || `${exec.toolName} on ${exec.targetResource}`,
    estimatedCostUsd: exec.estimatedCostUsd ?? 0,
    baseline: orgState.baselines.get(agent.id),
  });
  const livePolicyCheck = evaluateGovernanceDecision({
    agent,
    policies: orgState.policies,
    orgId: orgState.organization.id,
    actionCategory: exec.actionCategory,
    toolName: exec.toolName,
    targetResource: exec.targetResource,
    resourceOwnerOrgId: exec.resourceOwnerOrgId,
    requestedPermissions: exec.requestedPermissions,
    context: {
      environment: agent.environment,
      ...(exec.sourceIp ? { sourceIp: exec.sourceIp } : {}),
    },
    estimatedCostUsd: exec.estimatedCostUsd ?? 0,
    risk: liveRisk,
    nowMs: now,
    autoBlockThreshold: orgState.organization.autoBlockThreshold,
  });

  if (livePolicyCheck.decision === 'blocked') {
    return {
      ok: false,
      error: `Live policy check blocked dispatch: ${livePolicyCheck.enforcementReason}`,
    };
  }
  if (!exec.approvalId && livePolicyCheck.decision === 'pending_approval') {
    return {
      ok: false,
      error: `Live policy drift now requires administrator approval: ${livePolicyCheck.enforcementReason}`,
    };
  }
  if (exec.matchedPolicyId !== undefined && (exec.matchedPolicyId ?? null) !== (livePolicyCheck.matchedPolicyId ?? null)) {
    return {
      ok: false,
      error: 'Authorizing policy binding changed before dispatch; re-authorization required.',
    };
  }
  if (exec.policyVersion !== undefined && (exec.policyVersion ?? 1) !== (livePolicyCheck.matchedPolicyVersion ?? 1)) {
    return {
      ok: false,
      error: 'Authorizing policy version changed before dispatch; re-authorization required.',
    };
  }
  return { ok: true, livePolicyCheck };
}

async function validateOutboundWebhookUrl(
  rawUrl: unknown
): Promise<{ ok: true; parsed: URL } | { ok: false; error: string }> {
  const urlStr = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!urlStr) {
    return { ok: false, error: 'Destination HTTPS URL is required.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    return { ok: false, error: 'Invalid URL format.' };
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    return { ok: false, error: 'Only credential-free HTTPS endpoints are permitted.' };
  }
  const cleanHost = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!cleanHost || isPrivateOrLoopbackHost(cleanHost)) {
    return { ok: false, error: 'Loopback, private, or link-local hosts are blocked.' };
  }
  if (net.isIP(cleanHost) === 0) {
    try {
      const addrs = await dns.lookup(cleanHost, { all: true });
      if (addrs.length === 0 || addrs.some((a) => isPrivateOrLoopbackHost(a.address))) {
        return {
          ok: false,
          error: 'Hostname resolved to a private, loopback, link-local, or empty address.',
        };
      }
    } catch {
      return {
        ok: false,
        error: 'Unable to safely resolve destination hostname DNS records.',
      };
    }
  }
  return { ok: true, parsed };
}

function enqueueWebhookDlqIfConfigured(
  orgState: GatewayOrgState,
  eventType: string,
  payloadSummary: string,
  endpointHost = 'alerts.sentinel-webhook.invalid',
  lastError = 'No outbound SENTINEL_WEBHOOK_SIGNING_SECRET configured in server secrets.'
): DlqDeliveryItem {
  const now = Date.now();
  const item: DlqDeliveryItem = {
    id: `dlq_${crypto.randomBytes(5).toString('hex')}`,
    orgId: orgState.organization.id,
    integrationId: 'int_webhook',
    integrationName: 'Outbound Webhook Alerting',
    endpointHost,
    eventType,
    payloadSummary: redactSensitiveData(payloadSummary).slice(0, 220),
    attempts: 1,
    maxAttempts: 3,
    lastError,
    status: 'pending_retry',
    nextRetryAtMs: now + 30_000,
    createdAtMs: now,
    updatedAtMs: now,
  };
  orgState.dlq.unshift(item);
  if (orgState.dlq.length > 100) orgState.dlq.pop();
  scheduleRuntimePersist();
  return item;
}

export async function createSentinelApp(options?: {
  serveFrontend?: boolean;
}): Promise<express.Express> {
  await hydrateSharedBillingAndConfig().catch(() => {});
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((req, res, next) => {
    const startNs = process.hrtime.bigint();
    const correlationId = req.header('x-correlation-id') || `cor_${crypto.randomBytes(5).toString('hex')}`;
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    res.setHeader('Content-Security-Policy', "base-uri 'self'; object-src 'none'");
    if (req.secure) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    res.setHeader('x-correlation-id', correlationId);

    const originHeader = req.header('origin');
    if (originHeader && ALLOWED_CORS_ORIGINS.has(originHeader)) {
      res.setHeader('Access-Control-Allow-Origin', originHeader);
      res.setHeader('Vary', 'Origin');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Authorization, Content-Type, x-sentinel-api-key, x-sentinel-service-key, x-sentinel-demo-org, x-sentinel-timestamp, x-sentinel-nonce, x-sentinel-signature, x-sentinel-capability, x-correlation-id'
      );
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }

    res.on('finish', () => {
      if (req.path.startsWith('/api/')) {
        const durationMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
        recordLatencySample(durationMs);
        if (res.statusCode >= 500) {
          apiErrorCountSinceBoot += 1;
        }
      }
    });
    next();
  });

  // Preserve exact UTF-8 webhook payload regardless of Content-Type charset or Netlify proxy normalization
  app.use(
    '/api/v1/billing/webhooks/paypal',
    express.text({ type: '*/*', limit: '128kb' }),
    (req, _res, next) => {
      if (typeof req.body === 'string') {
        (req as express.Request & { rawBody?: string }).rawBody = req.body;
      }
      next();
    }
  );

  app.use(
    express.json({
      limit: '128kb',
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    })
  );

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      version: APP_VERSION,
      service: 'sentinel-control-plane',
      demoAuthEnabled: isDemoAuthEnabled(),
      timestamp: new Date().toISOString(),
    });
  });

  // RFC 9116 security.txt disclosure metadata
  app.get('/.well-known/security.txt', (req, res) => {
    const configuredContact = process.env.SENTINEL_SECURITY_CONTACT?.trim();
    const contactLine =
      configuredContact && configuredContact.length > 0
        ? configuredContact
        : 'mailto:[SECURITY_CONTACT_TO_CONFIGURE]';
    const expiresIso = new Date(Date.now() + 180 * 86_400_000).toISOString();
    const baseAppUrl = process.env.APP_URL?.trim().replace(/\/+$/, '');
    const canonicalLine = baseAppUrl
      ? `Canonical: ${baseAppUrl}/.well-known/security.txt\n`
      : '';
    const policyLine = baseAppUrl
      ? `Policy: ${baseAppUrl}/docs/security-disclosure.md\n`
      : 'Policy: See docs/security-disclosure.md in deployment repository\n';

    const body =
      `Contact: ${contactLine}\n` +
      `Expires: ${expiresIso}\n` +
      `Preferred-Languages: en\n` +
      canonicalLine +
      policyLine;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.status(200).send(body);
  });

  // SENTINEL Open Enforcement Protocol (SOEP 1.0) discovery manifest
  app.get(['/.well-known/sentinel-enforcement-protocol.json', '/api/v1/protocol/manifest'], (_req, res) => {
    return res.json(
      buildSoepManifest({
        issuer: capabilityKeyManager.getIssuer(),
        replayProtection: capabilityConsumptionStore.metadata,
        keyProvider: capabilityKeyManager.getStatus(),
      })
    );
  });

  // Public JWKS verification endpoint (exposes strictly Ed25519 public verification keys, never secrets)
  app.get(['/api/v1/gateway/jwks', '/.well-known/sentinel-jwks.json'], (req, res) => {
    const includeRevoked = req.query.includeRevoked === 'true';
    const jwks = capabilityKeyManager.getPublicJwks(includeRevoked);
    return res.json({
      issuer: jwks.issuer,
      activeKid: jwks.activeKid,
      keys: jwks.keys,
      consumptionStore: capabilityConsumptionStore.metadata,
      keyProvider: capabilityKeyManager.getStatus(),
    });
  });

  // Admin-only key rotation & compromise revocation endpoints
  app.post('/api/v1/gateway/keys/rotate', async (req, res) => {
    const dashAuth = await authorizeDashboardRequest(req);
    if (!dashAuth.ok) return res.status(dashAuth.status).json({ error: dashAuth.error });
    const orgId = typeof req.body?.orgId === 'string' && req.body.orgId.trim() ? req.body.orgId.trim() : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(dashAuth, orgId, 'admin');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ code: 'RBAC_DENIED', error: orgCheck.error });

    const reason = redactSensitiveData(String(req.body?.reason || 'administrator_key_rotation').slice(0, 120));
    try {
      const rotated = capabilityKeyManager.rotateKey(reason);
      await appendGatewayAuditLog(orgCheck.orgState, {
        actorUid: dashAuth.uid,
        actorEmail: dashAuth.email,
        action: 'CAPABILITY_KEY_ROTATED',
        targetType: 'policy',
        targetId: rotated.newKid,
        severity: 'HIGH',
        summary: `Rotated Ed25519 capability signing key ${rotated.previousKid} -> ${rotated.newKid} (${reason})`,
      });
      return res.json({
        rotated: true,
        previousKid: rotated.previousKid,
        activeKid: rotated.newKid,
        keys: rotated.publicJwks,
      });
    } catch (err) {
      if (err instanceof KeyProviderNotConfiguredError) {
        return res.status(err.httpStatus).json({ code: err.code, error: err.message });
      }
      throw err;
    }
  });

  app.post('/api/v1/gateway/keys/:kid/revoke', async (req, res) => {
    const dashAuth = await authorizeDashboardRequest(req);
    if (!dashAuth.ok) return res.status(dashAuth.status).json({ error: dashAuth.error });
    const orgId = typeof req.body?.orgId === 'string' && req.body.orgId.trim() ? req.body.orgId.trim() : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(dashAuth, orgId, 'admin');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ code: 'RBAC_DENIED', error: orgCheck.error });

    const kid = req.params.kid;
    const reason = redactSensitiveData(String(req.body?.reason || 'compromised_signing_key').slice(0, 120));
    try {
      const revokeRes = capabilityKeyManager.revokeKey(kid, reason);
      if (!revokeRes.revoked) {
        return res.status(404).json({ code: 'KEY_NOT_FOUND', error: revokeRes.error });
      }
      await appendGatewayAuditLog(orgCheck.orgState, {
        actorUid: dashAuth.uid,
        actorEmail: dashAuth.email,
        action: 'CAPABILITY_KEY_REVOKED',
        targetType: 'policy',
        targetId: kid,
        severity: 'CRITICAL',
        summary: `Revoked Ed25519 capability key ${kid} (active=${revokeRes.activeKid}, reason=${reason})`,
      });
      return res.json({
        revoked: true,
        revokedKid: kid,
        activeKid: revokeRes.activeKid,
        autoRotated: revokeRes.autoRotated,
      });
    } catch (err) {
      if (err instanceof KeyProviderNotConfiguredError) {
        return res.status(err.httpStatus).json({ code: err.code, error: err.message });
      }
      throw err;
    }
  });

  // Service Identity management (audience-bound PEP verifier identities for protected downstream services)
  app.get('/api/v1/service-identities', async (req, res) => {
    const dashAuth = await authorizeDashboardRequest(req);
    if (!dashAuth.ok) return res.status(dashAuth.status).json({ error: dashAuth.error });
    const orgId = typeof req.query.orgId === 'string' && req.query.orgId.trim() ? req.query.orgId.trim() : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(dashAuth, orgId, 'viewer');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ code: 'RBAC_DENIED', error: orgCheck.error });

    return res.json({
      orgId,
      serviceIdentities: orgCheck.orgState.serviceIdentities.map(sanitizeServiceIdentity),
    });
  });

  app.post('/api/v1/service-identities', async (req, res) => {
    const dashAuth = await authorizeDashboardRequest(req);
    if (!dashAuth.ok) return res.status(dashAuth.status).json({ error: dashAuth.error });
    const orgId = typeof req.body?.orgId === 'string' && req.body.orgId.trim() ? req.body.orgId.trim() : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(dashAuth, orgId, 'admin');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ code: 'RBAC_DENIED', error: orgCheck.error });

    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 80) : '';
    const description = typeof req.body?.description === 'string' ? req.body.description.trim().slice(0, 200) : '';
    const audiencesRaw: string[] = Array.isArray(req.body?.allowedAudiences)
      ? req.body.allowedAudiences.map((a: unknown) => String(a))
      : typeof req.body?.audience === 'string'
        ? [req.body.audience]
        : [];
    if (!name || audiencesRaw.filter((a) => a.trim().length > 0).length === 0) {
      return res.status(400).json({
        code: 'INVALID_SERVICE_IDENTITY',
        error: 'Service identity name and at least one allowed audience are required.',
      });
    }

    const { record, plaintextKeyOnce } = createServiceIdentityRecord({
      orgId,
      name,
      description,
      allowedAudiences: audiencesRaw,
    });
    orgCheck.orgState.serviceIdentities.unshift(record);
    await appendGatewayAuditLog(orgCheck.orgState, {
      actorUid: dashAuth.uid,
      actorEmail: dashAuth.email,
      action: 'SERVICE_IDENTITY_CREATED',
      targetType: 'organization',
      targetId: record.id,
      severity: 'HIGH',
      summary: `Provisioned PEP service identity "${record.name}" (${record.id}) bound to audiences [${record.allowedAudiences.join(', ')}]`,
    });
    persistRuntimeSnapshotSync();

    return res.status(201).json({
      serviceIdentity: sanitizeServiceIdentity(record),
      plaintextServiceKey: plaintextKeyOnce,
    });
  });

  app.post('/api/v1/service-identities/:serviceId/rotate-key', async (req, res) => {
    const dashAuth = await authorizeDashboardRequest(req);
    if (!dashAuth.ok) return res.status(dashAuth.status).json({ error: dashAuth.error });
    const orgId = typeof req.body?.orgId === 'string' && req.body.orgId.trim() ? req.body.orgId.trim() : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(dashAuth, orgId, 'admin');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ code: 'RBAC_DENIED', error: orgCheck.error });

    const target = orgCheck.orgState.serviceIdentities.find((s) => s.id === req.params.serviceId);
    if (!target) {
      return res.status(404).json({ code: 'NOT_FOUND', error: 'Service identity not found.' });
    }
    const next = generateServiceIdentityKey();
    target.keyPrefix = next.keyPrefix;
    target.keyHash = next.keyHash;
    target.keyRevoked = false;
    if (target.status === 'REVOKED') target.status = 'ACTIVE';
    target.updatedAtMs = Date.now();
    await appendGatewayAuditLog(orgCheck.orgState, {
      actorUid: dashAuth.uid,
      actorEmail: dashAuth.email,
      action: 'SERVICE_IDENTITY_KEY_ROTATED',
      targetType: 'organization',
      targetId: target.id,
      severity: 'HIGH',
      summary: `Rotated credential for PEP service identity "${target.name}" (${target.id}); old hash purged.`,
    });
    persistRuntimeSnapshotSync();
    return res.json({
      serviceIdentity: sanitizeServiceIdentity(target),
      plaintextServiceKey: next.plaintextKeyOnce,
    });
  });

  app.post('/api/v1/service-identities/:serviceId/revoke', async (req, res) => {
    const dashAuth = await authorizeDashboardRequest(req);
    if (!dashAuth.ok) return res.status(dashAuth.status).json({ error: dashAuth.error });
    const orgId = typeof req.body?.orgId === 'string' && req.body.orgId.trim() ? req.body.orgId.trim() : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(dashAuth, orgId, 'admin');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ code: 'RBAC_DENIED', error: orgCheck.error });

    const target = orgCheck.orgState.serviceIdentities.find((s) => s.id === req.params.serviceId);
    if (!target) {
      return res.status(404).json({ code: 'NOT_FOUND', error: 'Service identity not found.' });
    }
    target.status = 'REVOKED';
    target.keyRevoked = true;
    target.updatedAtMs = Date.now();
    await appendGatewayAuditLog(orgCheck.orgState, {
      actorUid: dashAuth.uid,
      actorEmail: dashAuth.email,
      action: 'SERVICE_IDENTITY_REVOKED',
      targetType: 'organization',
      targetId: target.id,
      severity: 'CRITICAL',
      summary: `Revoked PEP service identity "${target.name}" (${target.id}); downstream verification calls blocked.`,
    });
    persistRuntimeSnapshotSync();
    return res.json({
      revoked: true,
      serviceIdentity: sanitizeServiceIdentity(target),
    });
  });

  function buildObservabilitySnapshot() {
    const mem = process.memoryUsage();
    const now = Date.now();
    const oneMinuteAgo = now - 60_000;
    while (recentIngestTimestampsMs.length > 0 && recentIngestTimestampsMs[0] < oneMinuteAgo) {
      recentIngestTimestampsMs.shift();
    }

    let registeredAgentsCount = 0;
    let activeAgentsCount = 0;
    let activeExecutionsCount = 0;
    let serviceIdentitiesCount = 0;
    let dlqPendingCount = 0;
    let dlqExhaustedCount = 0;

    for (const orgState of gatewayOrgs.values()) {
      registeredAgentsCount += orgState.agents.length;
      activeAgentsCount += orgState.agents.filter(
        (a) => normalizeAgentStatus(a.status) === 'ACTIVE' && !a.keyRevoked
      ).length;
      serviceIdentitiesCount += orgState.serviceIdentities.filter(
        (s) => s.status === 'ACTIVE' && !s.keyRevoked
      ).length;
      for (const exec of orgState.executions.values()) {
        if (exec.state === 'APPROVAL_REQUIRED' || exec.state === 'APPROVED' || exec.state === 'EXECUTING') {
          activeExecutionsCount += 1;
        }
      }
      for (const item of orgState.dlq) {
        if (item.status === 'pending_retry' || item.status === 'retrying') dlqPendingCount += 1;
        if (item.status === 'exhausted') dlqExhaustedCount += 1;
      }
    }

    let sseConnections = 0;
    for (const set of sseClientsByOrg.values()) {
      sseConnections += set.size;
    }

    const avgApprovalMs =
      approvalTurnaroundSamplesMs.length > 0
        ? Math.round(
            approvalTurnaroundSamplesMs.reduce((a, b) => a + b, 0) /
              approvalTurnaroundSamplesMs.length
          )
        : 0;

    const keyProviderStatus = capabilityKeyManager.getStatus();
    const readiness = infrastructureRegistry.getReadinessReport({
      consumptionStoreMetadata: capabilityConsumptionStore.metadata,
      keyProviderStatus,
      statePersistencePath: '.sentinel-runtime/gateway-state.json',
    });

    return {
      status: 'operational',
      protocolVersion: SOEP_PROTOCOL_VERSION,
      capabilityActiveKid: capabilityKeyManager.getActiveKeyId(),
      capabilityKeysCount: capabilityKeyManager.getPublicJwks(false).keys.length,
      keyProvider: keyProviderStatus,
      deploymentScope: readiness.deploymentScope,
      distributedSafeAcrossNodes: readiness.distributedSafeAcrossNodes,
      replayStoreBackend: capabilityConsumptionStore.metadata.backend,
      replayStoreDistributedSafe: capabilityConsumptionStore.metadata.distributedSafeAcrossNodes,
      auditAnchorType: infrastructureRegistry.auditAnchor.anchorType,
      externalWormAuditAnchor: infrastructureRegistry.auditAnchor.immutableWormBacked,
      serviceIdentitiesCount,
      uptimeSec: Math.round((now - BOOT_TIME_MS) / 1000),
      memoryRssMb: Number((mem.rss / (1024 * 1024)).toFixed(1)),
      heapUsedMb: Number((mem.heapUsed / (1024 * 1024)).toFixed(1)),
      gatewayOrgCount: gatewayOrgs.size,
      registeredAgentsCount,
      activeAgentsCount,
      activeExecutionsCount,
      sseConnections,
      dedupeCacheSize: dedupeGuard.size(),
      recentFailedAuthsTotal,
      totalIngestedSinceBoot,
      eventsPerMin: recentIngestTimestampsMs.length,
      p50LatencyMs: computePercentile(apiLatencySamplesMs, 50),
      p95LatencyMs: computePercentile(apiLatencySamplesMs, 95),
      avgApprovalMs,
      apiErrorCountSinceBoot,
      dlqPendingCount,
      dlqExhaustedCount,
      persistencePath: '.sentinel-runtime/gateway-state.json',
      nodeVersion: process.version,
      timestamp: new Date().toISOString(),
    };
  }

  // Measurable runtime metrics for System Health dashboard (authenticated)
  app.get('/api/v1/system/health', async (req, res) => {
    const authResult = await authorizeDashboardRequest(req);
    if (!authResult.ok) {
      return res.status(authResult.status).json({ error: authResult.error });
    }
    return res.json(buildObservabilitySnapshot());
  });

  app.get('/api/v1/observability/metrics', async (req, res) => {
    const authResult = await authorizeDashboardRequest(req);
    if (!authResult.ok) {
      return res.status(authResult.status).json({ error: authResult.error });
    }
    return res.json(buildObservabilitySnapshot());
  });

  // Honest Distributed Infrastructure & Key Provider Readiness Status (authenticated viewer+)
  app.get('/api/v1/infrastructure/status', async (req, res) => {
    const authResult = await authorizeDashboardRequest(req);
    if (!authResult.ok) {
      return res.status(authResult.status).json({ code: 'UNAUTHORIZED', error: authResult.error });
    }
    const orgId = typeof req.query.orgId === 'string' && req.query.orgId.trim() ? req.query.orgId.trim() : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(authResult, orgId, 'viewer');
    if (!orgCheck.ok) {
      return res.status(orgCheck.status).json({ code: 'RBAC_OR_TENANT_DENIED', error: orgCheck.error });
    }
    const readiness = infrastructureRegistry.getReadinessReport({
      consumptionStoreMetadata: capabilityConsumptionStore.metadata,
      keyProviderStatus: capabilityKeyManager.getStatus(),
      statePersistencePath: '.sentinel-runtime/gateway-state.json',
    });
    const consumptionHealth = await capabilityConsumptionStore.healthCheck();
    const keyProviderHealth = await capabilityKeyManager.healthCheck();
    return res.json({
      orgId,
      readiness,
      auditAnchorStatus: infrastructureRegistry.auditAnchor.getStatus(),
      health: {
        consumptionStore: consumptionHealth,
        keyProvider: keyProviderHealth,
      },
    });
  });

  app.post('/api/v1/keys/generate', async (req, res) => {
    const authResult = await authorizeDashboardRequest(req);
    if (!authResult.ok) {
      return res.status(authResult.status).json({ error: authResult.error });
    }
    const orgId = typeof req.body?.orgId === 'string' ? req.body.orgId.trim() : '';
    if (!orgId) {
      return res.status(400).json({ error: 'orgId is required.' });
    }
    await hydrateSharedBillingAndConfig();
    await ensureOrgHydratedFromStore(orgId);
    const orgCheck = resolveDashboardOrg(authResult, orgId, 'operator');
    if (!orgCheck.ok) {
      return res.status(orgCheck.status).json({ error: orgCheck.error });
    }
    const { orgState } = orgCheck;
    const lifecycleChanged = billingService.refreshSubscriptionLifecycle({
      organization: orgState.organization,
      agentCount: orgState.agents.length,
      memberCount: orgState.members.length,
      billing: orgState.billing,
    });
    if (lifecycleChanged) {
      await persistOrgBillingDurable(orgId);
    }
    const entitlements = evaluateSubscriptionEntitlements(
      orgState.billing.subscription,
      orgState.organization.plan
    );
    if (!entitlements.allowsNewAgents) {
      return res.status(402).json({
        code: 'SUBSCRIPTION_REQUIRED',
        error: entitlements.restrictionReason || 'Active subscription or trial required to register agents.',
      });
    }
    if (orgState.agents.length >= entitlements.agentLimit) {
      const planSpec = getBillingPlanSpec(entitlements.effectivePlanId);
      return res.status(403).json({
        code: 'PLAN_QUOTA_EXCEEDED',
        error: `${planSpec.name} plan agent quota reached (${orgState.agents.length}/${entitlements.agentLimit}). Upgrade in Billing & Subscription to add more agents.`,
      });
    }
    const keyBundle = generateAgentKey();
    return res.json(keyBundle);
  });

  app.post('/api/v1/gateway/sync', async (req, res) => {
    const authResult = await authorizeDashboardRequest(req);
    if (!authResult.ok) {
      return res.status(authResult.status).json({ error: authResult.error });
    }

    const body = req.body as {
      organization?: OrganizationRecord;
      members?: OrgMemberRecord[];
      agents?: AgentRecord[];
      policies?: PolicyRecord[];
      approvals?: ApprovalRequestRecord[];
      customPricing?: ModelPricingTable;
      resetRateLimits?: boolean;
    };

    if (!body?.organization || typeof body.organization.id !== 'string' || !body.organization.id.trim()) {
      return res.status(400).json({ error: 'Invalid organization sync payload.' });
    }

    const orgId = body.organization.id;
    if (authResult.isDemo && orgId !== DEMO_ORG_ID) {
      return res.status(403).json({ error: 'Demo mode can only sync the demo sandbox organization.' });
    }

    await hydrateSharedBillingAndConfig();
    await ensureOrgHydratedFromStore(orgId);
    const existing = gatewayOrgs.get(orgId);
    if (!authResult.isDemo && !existing && body.organization.ownerId !== authResult.uid) {
      return res.status(403).json({ error: 'Organization ownership verification failed.' });
    }
    if (existing) {
      const callerRole = getOrgMemberRole(existing, authResult.uid);
      if (!roleHasPrivilege(callerRole, 'admin')) {
        return res.status(403).json({ error: 'RBAC denied: admin role required to synchronize gateway state.' });
      }
      if (!authResult.isDemo && body.organization.ownerId !== existing.organization.ownerId) {
        return res.status(403).json({ error: 'Cannot alter organization ownerId via gateway sync.' });
      }
    }

    const isDemoReset = authResult.isDemo && body.resetRateLimits === true;
    const existingAgentsById = new Map((existing?.agents ?? []).map((a) => [a.id, a]));
    const incomingAgents = Array.isArray(body.agents) ? body.agents.slice(0, 200) : [];
    const agents: AgentRecord[] = incomingAgents.map((a) => {
      const normalizedStatus = normalizeAgentStatus(a.status);
      const prev = existingAgentsById.get(a.id);
      if (!isDemoReset && prev) {
        return {
          ...a,
          apiKeyPrefix: prev.apiKeyPrefix,
          apiKeyHash: prev.apiKeyHash,
          keyRevoked: prev.keyRevoked,
          status: prev.keyRevoked ? ('REVOKED' as const) : normalizedStatus,
          credentialExpiresAtMs: prev.credentialExpiresAtMs,
          allowedCategories: a.allowedCategories !== undefined ? a.allowedCategories : prev.allowedCategories,
          allowedToolPatterns:
            a.allowedToolPatterns !== undefined ? a.allowedToolPatterns : prev.allowedToolPatterns,
          allowedResourcePatterns:
            a.allowedResourcePatterns !== undefined ? a.allowedResourcePatterns : prev.allowedResourcePatterns,
          deniedToolPatterns:
            a.deniedToolPatterns !== undefined ? a.deniedToolPatterns : prev.deniedToolPatterns,
        };
      }
      return {
        ...a,
        status: normalizedStatus,
      };
    });

    if (isDemoReset) {
      for (const a of agents) {
        agentRateLimiter.resetKey(`agent:${a.id}`);
      }
      await capabilityConsumptionStore.resetForSandbox();
    }
    const policies = Array.isArray(body.policies) ? body.policies.slice(0, 200) : [];
    const members = Array.isArray(body.members) ? body.members.slice(0, 100) : existing?.members ?? [];

    const approvalsMap = isDemoReset
      ? new Map<string, ApprovalRequestRecord>()
      : new Map<string, ApprovalRequestRecord>(existing?.approvals ?? []);
    if (Array.isArray(body.approvals)) {
      for (const apr of body.approvals.slice(0, 200)) {
        if (isDemoReset) {
          approvalsMap.set(apr.id, apr);
          continue;
        }
        const prevApr = existing?.approvals.get(apr.id);
        if (prevApr) {
          // Existing approvals can only transition through /decide and /execute endpoints
          continue;
        }
        if (
          apr.status !== 'pending' ||
          (apr.executionOutcome && apr.executionOutcome !== 'held') ||
          Boolean(apr.executionReceipt)
        ) {
          // Reject injecting pre-approved, executed, or finalized records via /sync
          continue;
        }
        approvalsMap.set(apr.id, apr);
      }
    }

    const executionsMap = existing?.executions ?? new Map<string, ProtectedExecutionRecord>();
    const demoResetSeed = isDemoReset ? createDemoWorkspaceState() : null;
    const demoSeedLogs = demoResetSeed ? buildSignedDemoAuditLogs(demoResetSeed.auditLogs) : null;
    const effectiveEvents = demoResetSeed ? [...demoResetSeed.events] : existing?.events ?? [];

    // Prevent client-side /gateway/sync from self-escalating subscription tier on non-demo tenants
    const authoritativeOrg: OrganizationRecord = authResult.isDemo
      ? body.organization
      : existing
        ? {
            ...body.organization,
            ownerId: existing.organization.ownerId,
            plan: existing.billing.subscription.planId ?? existing.organization.plan,
          }
        : {
            ...body.organization,
            plan: 'STARTER',
          };

    const preservedBilling =
      isDemoReset
        ? billingService.createOrgBillingState(authoritativeOrg, undefined, 'none')
        : existing?.billing ?? billingService.createOrgBillingState(authoritativeOrg, undefined, 'none');

    const preservedIntel =
      isDemoReset || !existing
        ? hydrateIntelligenceState(orgId)
        : {
            incidents: existing.incidents,
            responsePolicy: existing.responsePolicy,
            securityResponses: existing.securityResponses,
            failedAuthRecords: existing.failedAuthRecords,
          };

    if ((isDemoReset || !existing) && preservedIntel.incidents.length === 0 && effectiveEvents.length > 0) {
      let seedSeq = 0;
      const seededCandidates = correlateSecurityEvents({
        organization: authoritativeOrg,
        agents,
        policies,
        events: effectiveEvents,
        executions: Array.from(executionsMap.values()),
        approvals: Array.from(approvalsMap.values()),
        baselines: existing?.baselines ?? new Map(),
        failedAuths: preservedIntel.failedAuthRecords,
      });
      preservedIntel.incidents = mergeCorrelatedIncidents({
        orgId,
        existingIncidents: [],
        candidates: seededCandidates,
        makeId: (p) => `${p}_seed_${++seedSeq}`,
      }).incidents;
    }

    gatewayOrgs.set(orgId, {
      organization: authoritativeOrg,
      members,
      agents,
      serviceIdentities: isDemoReset ? [] : existing?.serviceIdentities ?? [],
      policies,
      approvals: approvalsMap,
      executions: executionsMap,
      executionIdempotency: isDemoReset ? new Map() : existing?.executionIdempotency ?? new Map(),
      baselines: isDemoReset ? new Map() : existing?.baselines ?? new Map(),
      auditLogs: demoSeedLogs ?? existing?.auditLogs ?? [],
      events: effectiveEvents,
      dlq: isDemoReset ? [] : existing?.dlq ?? [],
      customPricing: body.customPricing ?? existing?.customPricing,
      recentTimestampsByAgent: isDemoReset ? new Map() : existing?.recentTimestampsByAgent ?? new Map(),
      billing: preservedBilling,
      incidents: preservedIntel.incidents,
      responsePolicy: preservedIntel.responsePolicy,
      securityResponses: preservedIntel.securityResponses,
      failedAuthRecords: preservedIntel.failedAuthRecords,
    });
    await persistOrgBillingDurable(orgId);

    return res.json({
      synced: true,
      orgId,
      agentCount: agents.length,
      policyCount: policies.length,
      approvals: Array.from(approvalsMap.values()),
    });
  });

  app.post('/api/v1/events/stream-ticket', async (req, res) => {
    const authResult = await authorizeDashboardRequest(req);
    if (!authResult.ok) {
      return res.status(authResult.status).json({ error: authResult.error });
    }
    const orgId = typeof req.body?.orgId === 'string' && req.body.orgId.trim() ? req.body.orgId.trim() : '';
    if (!orgId) {
      return res.status(400).json({ error: 'orgId is required.' });
    }
    const orgCheck = resolveDashboardOrg(authResult, orgId, 'viewer');
    if (!orgCheck.ok) {
      return res.status(orgCheck.status).json({ error: orgCheck.error });
    }
    const now = Date.now();
    for (const [k, v] of sseStreamTickets.entries()) {
      if (v.expiresAtMs <= now) sseStreamTickets.delete(k);
    }
    const ticket = `stkt_${crypto.randomBytes(16).toString('hex')}`;
    sseStreamTickets.set(ticket, {
      orgId,
      uid: authResult.uid,
      isDemo: authResult.isDemo,
      expiresAtMs: now + 30_000,
    });
    return res.json({ ticket, expiresInSec: 30 });
  });

  app.get('/api/v1/events/stream', async (req, res) => {
    const orgId = typeof req.query.orgId === 'string' ? req.query.orgId : '';
    if (!orgId) {
      return res.status(400).json({ error: 'Missing orgId query parameter.' });
    }
    if (typeof req.query.idToken === 'string' && req.query.idToken.length > 0) {
      return res.status(400).json({ error: 'Passing idToken in query string is forbidden; use stream-ticket.' });
    }

    const ticket = typeof req.query.ticket === 'string' ? req.query.ticket.trim() : '';
    if (!ticket) {
      return res.status(401).json({ error: 'Single-use stream ticket required.' });
    }
    const ticketData = sseStreamTickets.get(ticket);
    sseStreamTickets.delete(ticket);
    if (!ticketData || Date.now() > ticketData.expiresAtMs || ticketData.orgId !== orgId) {
      return res.status(401).json({ error: 'Invalid, consumed, or expired stream ticket.' });
    }
    if (ticketData.isDemo && (!isDemoAuthEnabled() || orgId !== DEMO_ORG_ID)) {
      return res.status(401).json({ error: 'Demo sandbox stream authentication is disabled.' });
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let set = sseClientsByOrg.get(orgId);
    if (!set) {
      set = new Set();
      sseClientsByOrg.set(orgId, set);
    }
    set.add(res);

    res.write(`event: connected\ndata: ${JSON.stringify({ orgId, connectedAt: Date.now() })}\n\n`);

    const keepAlive = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        clearInterval(keepAlive);
      }
    }, 25_000);

    req.on('close', () => {
      clearInterval(keepAlive);
      set?.delete(res);
    });
  });

  // Server-side immediate agent containment, revocation, and key rotation (with tenant + RBAC check)
  app.post('/api/v1/agents/:agentId/status', async (req, res) => {
    const authResult = await authorizeDashboardRequest(req);
    if (!authResult.ok) return res.status(authResult.status).json({ error: authResult.error });

    const orgId = typeof req.body?.orgId === 'string' ? req.body.orgId : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(authResult, orgId, 'operator');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });
    const { orgState } = orgCheck;

    const agent = orgState.agents.find((a) => a.id === req.params.agentId);
    if (!agent) return res.status(404).json({ error: 'Agent not found.' });

    const nextStatus = normalizeAgentStatus(String(req.body?.status || ''));
    if (agent.keyRevoked && nextStatus === 'ACTIVE') {
      return res.status(409).json({
        error: 'Credential has been revoked. Rotate the agent API key before reactivating.',
      });
    }
    agent.status = nextStatus;
    if (nextStatus === 'REVOKED') {
      agent.keyRevoked = true;
    }
    agent.updatedAtMs = Date.now();
    persistRuntimeSnapshotSync();
    logStructured('info', 'agent_status_changed', {
      orgId,
      agentId: agent.id,
      status: nextStatus,
      actor: authResult.email,
    });
    return res.json({ updated: true, agentId: agent.id, status: agent.status, keyRevoked: agent.keyRevoked });
  });

  app.post('/api/v1/agents/:agentId/revoke', async (req, res) => {
    const authResult = await authorizeDashboardRequest(req);
    if (!authResult.ok) return res.status(authResult.status).json({ error: authResult.error });

    const orgId = typeof req.body?.orgId === 'string' ? req.body.orgId : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(authResult, orgId, 'operator');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });
    const { orgState } = orgCheck;

    const agent = orgState.agents.find((a) => a.id === req.params.agentId);
    if (!agent) return res.status(404).json({ error: 'Agent not found.' });

    agent.status = 'REVOKED';
    agent.keyRevoked = true;
    agent.updatedAtMs = Date.now();
    persistRuntimeSnapshotSync();
    logStructured('warn', 'agent_credential_revoked', { orgId, agentId: agent.id, actor: authResult.email });
    return res.json({ revoked: true, agentId: agent.id, status: agent.status });
  });

  app.post('/api/v1/agents/:agentId/rotate-key', async (req, res) => {
    const authResult = await authorizeDashboardRequest(req);
    if (!authResult.ok) return res.status(authResult.status).json({ error: authResult.error });

    const orgId = typeof req.body?.orgId === 'string' ? req.body.orgId : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(authResult, orgId, 'admin');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });
    const { orgState } = orgCheck;

    const agent = orgState.agents.find((a) => a.id === req.params.agentId);
    if (!agent) return res.status(404).json({ error: 'Agent not found.' });

    const keyBundle = generateAgentKey();
    agent.apiKeyPrefix = keyBundle.apiKeyPrefix;
    agent.apiKeyHash = keyBundle.apiKeyHash;
    agent.keyRevoked = false;
    if (typeof req.body?.credentialExpiresInHours === 'number' && Number.isFinite(req.body.credentialExpiresInHours) && req.body.credentialExpiresInHours > 0) {
      agent.credentialExpiresAtMs = Date.now() + Math.min(8760, req.body.credentialExpiresInHours) * 3_600_000;
    } else if (req.body?.credentialExpiresInHours === null) {
      agent.credentialExpiresAtMs = undefined;
    }
    agent.updatedAtMs = Date.now();
    persistRuntimeSnapshotSync();
    logStructured('info', 'agent_key_rotated', {
      orgId,
      agentId: agent.id,
      prefix: keyBundle.apiKeyPrefix,
      actor: authResult.email,
    });
    return res.json({ rotated: true, agentId: agent.id, ...keyBundle });
  });

  // Update least-privilege capability scopes and credential expiry on an agent (admin RBAC + tenant check)
  app.post('/api/v1/agents/:agentId/capabilities', async (req, res) => {
    const authResult = await authorizeDashboardRequest(req);
    if (!authResult.ok) return res.status(authResult.status).json({ code: 'UNAUTHORIZED', error: authResult.error });

    const orgId = typeof req.body?.orgId === 'string' ? req.body.orgId : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(authResult, orgId, 'admin');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ code: 'RBAC_OR_TENANT_DENIED', error: orgCheck.error });
    const { orgState } = orgCheck;

    const agent = orgState.agents.find((a) => a.id === req.params.agentId);
    if (!agent) return res.status(404).json({ code: 'AGENT_NOT_FOUND', error: 'Agent not found.' });

    if (req.body?.credentialExpiresAtMs !== undefined && req.body.credentialExpiresAtMs !== null) {
      if (
        typeof req.body.credentialExpiresAtMs !== 'number' ||
        !Number.isFinite(req.body.credentialExpiresAtMs) ||
        req.body.credentialExpiresAtMs <= 0
      ) {
        return res.status(400).json({
          code: 'INVALID_CREDENTIAL_EXPIRY',
          error: 'credentialExpiresAtMs must be a positive finite epoch timestamp or null.',
        });
      }
      agent.credentialExpiresAtMs = req.body.credentialExpiresAtMs;
    } else if (req.body?.credentialExpiresAtMs === null) {
      agent.credentialExpiresAtMs = undefined;
    }

    if (req.body?.allowedCategories !== undefined) {
      if (!Array.isArray(req.body.allowedCategories)) {
        return res.status(400).json({
          code: 'INVALID_CAPABILITY_SCOPE',
          error: 'allowedCategories must be an array of valid ActionCategory values.',
        });
      }
      const invalidCat = req.body.allowedCategories.find(
        (c: unknown) => typeof c !== 'string' || !VALID_CATEGORIES.has(c)
      );
      if (invalidCat !== undefined) {
        return res.status(400).json({
          code: 'INVALID_ACTION_CATEGORY',
          error: `Unsupported action category in allowedCategories: ${String(invalidCat)}`,
        });
      }
      agent.allowedCategories = req.body.allowedCategories.slice(0, 10) as ActionCategory[];
    }

    const cleanPatternList = (raw: unknown, maxLen: number) =>
      Array.isArray(raw)
        ? raw
            .filter((s: unknown): s is string => typeof s === 'string' && s.trim().length > 0)
            .slice(0, 50)
            .map((s) => s.trim().slice(0, maxLen))
        : undefined;
    const nextAllowedTools = cleanPatternList(req.body?.allowedToolPatterns, 120);
    if (nextAllowedTools !== undefined) agent.allowedToolPatterns = nextAllowedTools;
    const nextAllowedRes = cleanPatternList(req.body?.allowedResourcePatterns, 200);
    if (nextAllowedRes !== undefined) agent.allowedResourcePatterns = nextAllowedRes;
    const nextDeniedTools = cleanPatternList(req.body?.deniedToolPatterns, 120);
    if (nextDeniedTools !== undefined) agent.deniedToolPatterns = nextDeniedTools;
    const nextAllowedPerms = cleanPatternList(req.body?.allowedPermissions, 120);
    if (nextAllowedPerms !== undefined) agent.allowedPermissions = nextAllowedPerms;

    agent.updatedAtMs = Date.now();
    await appendGatewayAuditLog(orgState, {
      actorUid: authResult.uid,
      actorEmail: authResult.email,
      action: 'AGENT_CAPABILITIES_UPDATED',
      targetType: 'agent',
      targetId: agent.id,
      severity: 'HIGH',
      summary: `Updated least-privilege capability scopes for "${agent.name}" (categories=${
        agent.allowedCategories ? agent.allowedCategories.join(',') || 'none' : 'unrestricted'
      }, tools=${agent.allowedToolPatterns?.join(',') ?? '*'}, denied=${agent.deniedToolPatterns?.join(',') ?? 'none'}).`,
    });
    persistRuntimeSnapshotSync();
    logStructured('info', 'agent_capabilities_updated', {
      orgId,
      agentId: agent.id,
      actor: authResult.email,
    });
    return res.json({
      updated: true,
      agentId: agent.id,
      allowedCategories: agent.allowedCategories,
      allowedToolPatterns: agent.allowedToolPatterns,
      allowedResourcePatterns: agent.allowedResourcePatterns,
      deniedToolPatterns: agent.deniedToolPatterns,
      allowedPermissions: agent.allowedPermissions,
      credentialExpiresAtMs: agent.credentialExpiresAtMs,
    });
  });

  // Server-side approval decision endpoint (updates approvals + linked execution lifecycle)
  app.post('/api/v1/approvals/:approvalId/decide', async (req, res) => {
    const authResult = await authorizeDashboardRequest(req);
    if (!authResult.ok) return res.status(authResult.status).json({ error: authResult.error });

    const approvalId = req.params.approvalId;
    const orgId = typeof req.body?.orgId === 'string' ? req.body.orgId : DEMO_ORG_ID;
    const decision = req.body?.decision === 'approved' ? 'approved' : req.body?.decision === 'rejected' ? 'rejected' : null;
    if (!decision) return res.status(400).json({ error: 'decision must be "approved" or "rejected".' });

    const orgCheck = resolveDashboardOrg(authResult, orgId, 'operator');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });
    const { orgState } = orgCheck;

    const approval = orgState.approvals.get(approvalId);
    if (!approval) return res.status(404).json({ error: 'Approval request not found.' });

    const now = Date.now();
    const expiredChecked = expireStaleApprovals([approval], now)[0];
    if (expiredChecked.status === 'expired') {
      orgState.approvals.set(approvalId, expiredChecked);
      persistRuntimeSnapshotSync();
      return res.status(409).json({
        error: 'Approval request has expired.',
        code: 'APPROVAL_EXPIRED',
        approval: expiredChecked,
      });
    }
    if (approval.status !== 'pending') {
      return res.status(409).json({
        error: `Approval already finalized (${approval.status}).`,
        code: 'APPROVAL_ALREADY_FINALIZED',
        approval,
      });
    }

    const note = redactSensitiveData(String(req.body?.note || '').trim().slice(0, 300));
    const updated: ApprovalRequestRecord = {
      ...approval,
      status: decision,
      executionOutcome: decision === 'approved' ? 'held' : 'denied',
      decidedByUid: authResult.uid,
      decidedByEmail: authResult.email,
      decisionNote: note || (decision === 'approved' ? 'Approved via gateway' : 'Rejected via gateway'),
      updatedAtMs: now,
    };
    orgState.approvals.set(approvalId, updated);
    approvalTurnaroundSamplesMs.push(Math.max(1, now - approval.createdAtMs));
    if (approvalTurnaroundSamplesMs.length > 200) approvalTurnaroundSamplesMs.shift();

    for (const exec of orgState.executions.values()) {
      if (exec.approvalId === approvalId && exec.state === 'APPROVAL_REQUIRED') {
        const nextState = decision === 'approved' ? 'APPROVED' : 'REJECTED';
        exec.state = nextState;
        exec.reason = updated.decisionNote;
        exec.updatedAtMs = now;
        exec.pipelineTrace?.push({
          stage: 'APPROVAL_DECIDED',
          status: decision === 'approved' ? 'PASSED' : 'FAILED',
          atMs: now,
          detail: `${decision.toUpperCase()} by ${authResult.email}: ${updated.decisionNote}`,
        });
        exec.stateHistory.push({ state: nextState, atMs: now, note: updated.decisionNote });
      }
    }
    persistRuntimeSnapshotSync();

    logStructured('info', 'approval_decided', {
      orgId,
      approvalId,
      decision,
      actor: authResult.email,
      correlationId: updated.correlationId,
    });
    return res.json({ decided: true, approval: updated });
  });

  // Execute an explicitly approved server-persisted operation after verifying TTL, shared lock, policy drift, scope & agent status
  app.post('/api/v1/approvals/:approvalId/execute', async (req, res) => {
    const authResult = await authorizeDashboardRequest(req);
    if (!authResult.ok) {
      return res.status(authResult.status).json({ error: authResult.error });
    }

    const approvalId = req.params.approvalId;
    const orgId = typeof req.body?.orgId === 'string' ? req.body.orgId : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(authResult, orgId, 'operator');
    if (!orgCheck.ok) {
      return res.status(orgCheck.status).json({ error: orgCheck.error });
    }
    const { orgState } = orgCheck;

    const approval = orgState.approvals.get(approvalId);
    if (!approval) {
      return res.status(404).json({ error: 'Approval request not found in gateway.' });
    }

    let linkedExec: ProtectedExecutionRecord | undefined;
    for (const exec of orgState.executions.values()) {
      if (exec.approvalId === approvalId) {
        linkedExec = exec;
        break;
      }
    }

    const aprLockKey = `apr:${approvalId}`;
    const execLockKey = linkedExec ? `exec:${linkedExec.id}` : null;
    if (inFlightExecutionLocks.has(aprLockKey) || (execLockKey && inFlightExecutionLocks.has(execLockKey))) {
      return res.status(409).json({ executed: false, error: 'Concurrent execution already in flight.' });
    }
    inFlightExecutionLocks.add(aprLockKey);
    if (execLockKey) inFlightExecutionLocks.add(execLockKey);

    try {
      const now = Date.now();
      const expiredChecked = expireStaleApprovals([approval], now)[0];
      if (expiredChecked.status === 'expired') {
        orgState.approvals.set(approvalId, expiredChecked);
        persistRuntimeSnapshotSync();
        return res.status(409).json({
          executed: false,
          error: 'Approval authorization window expired before execution.',
        });
      }

      const agent = orgState.agents.find((a) => a.id === approval.agentId);
      if (!agent) {
        return res.status(404).json({ error: 'Target agent no longer exists in organization.' });
      }

      const gate = canExecuteApprovedRequest(approval, agent, now);
      if (!gate.ok) {
        return res.status(403).json({ executed: false, error: gate.reason });
      }

      if (linkedExec) {
        if (linkedExec.state !== 'APPROVED') {
          return res.status(409).json({
            executed: false,
            code: 'INVALID_LIFECYCLE_STATE',
            error: `Linked execution is in state "${linkedExec.state}" and must be APPROVED before dispatch.`,
          });
        }
        if (linkedExec.expiresAtMs > 0 && now > linkedExec.expiresAtMs) {
          linkedExec.state = 'EXPIRED';
          linkedExec.updatedAtMs = now;
          linkedExec.stateHistory.push({ state: 'EXPIRED', atMs: now, note: 'Expired before dispatch' });
          persistRuntimeSnapshotSync();
          return res.status(409).json({ executed: false, code: 'EXECUTION_EXPIRED', error: 'Execution window expired.' });
        }
      }
      const rawCategory = linkedExec?.actionCategory ?? approval.actionCategory;
      if (!VALID_CATEGORIES.has(rawCategory as ActionCategory)) {
        return res.status(403).json({
          executed: false,
          code: 'INVALID_ACTION_CATEGORY',
          error: 'Unrecognized approval actionCategory.',
        });
      }
      const actionCategory = rawCategory as ActionCategory;
      // Always re-evaluate live policies at dispatch time to catch newly added deny rules, version edits, or UTC shifts
      const driftResult = evaluateLiveExecutionPolicyDrift(
        orgState,
        agent,
        {
          actionCategory,
          toolName: approval.toolName,
          targetResource: approval.targetResource,
          resourceOwnerOrgId: linkedExec?.resourceOwnerOrgId,
          requestedPermissions: linkedExec?.requestedPermissions,
          sourceIp: req.ip || undefined,
          payloadSummary: approval.justification || `${approval.toolName} on ${approval.targetResource}`,
          estimatedCostUsd: linkedExec?.estimatedCostUsd ?? 0,
          matchedPolicyId: linkedExec?.matchedPolicyId,
          policyVersion: linkedExec?.policyVersion,
          approvalId,
        },
        now
      );
      if (!driftResult.ok) {
        return res.status(409).json({
          executed: false,
          code: 'POLICY_DRIFT_REAUTH_REQUIRED',
          error: driftResult.error,
        });
      }
      const { livePolicyCheck } = driftResult;

      const receiptId = `rcp_${crypto.randomBytes(6).toString('hex')}`;
      const capabilityJti = `cap_${crypto.randomBytes(8).toString('hex')}`;
      const audience = linkedExec?.audience || DEFAULT_CAPABILITY_AUDIENCE;
      const operationParamsDigest =
        linkedExec?.operationParamsDigest ||
        (await computeOperationParamsDigest({
          orgId: orgState.organization.id,
          agentId: agent.id,
          audience,
          actionCategory,
          toolName: approval.toolName,
          targetResource: approval.targetResource,
          operationParams: {},
        }));
      const requestDigest =
        linkedExec?.requestDigest ||
        (await computeCanonicalRequestDigest({
          orgId: orgState.organization.id,
          agentId: agent.id,
          actionCategory,
          toolName: approval.toolName,
          targetResource: approval.targetResource,
          payloadSummary: approval.justification || `${approval.toolName} on ${approval.targetResource}`,
          policyVersion: linkedExec?.policyVersion ?? livePolicyCheck.matchedPolicyVersion ?? 1,
          matchedPolicyId: linkedExec?.matchedPolicyId ?? livePolicyCheck.matchedPolicyId ?? null,
          audience,
          operationParamsDigest,
          model: agent.model,
          tokensInput: 0,
          tokensOutput: 0,
        }));
      const resultDigest = await computeCanonicalSha256({
        execId: linkedExec?.id ?? approvalId,
        status: 'COMPLETED',
        resultSummary: `Approved control-plane dispatch (${approval.toolName})`,
        errorMessage: '',
        receipt: receiptId,
      });
      let minted: { token: string; kid: string };
      try {
        minted = capabilityKeyManager.mintCapabilityToken({
          jti: capabilityJti,
          aud: audience,
          execId: linkedExec?.id ?? approvalId,
          orgId: orgState.organization.id,
          agentId: agent.id,
          actionCategory,
          toolName: approval.toolName,
          targetResource: approval.targetResource,
          operationParamsDigest,
          requestDigest,
          policyContext: {
            matchedPolicyId: linkedExec?.matchedPolicyId ?? livePolicyCheck.matchedPolicyId ?? null,
            policyVersion: linkedExec?.policyVersion ?? livePolicyCheck.matchedPolicyVersion ?? 1,
            decision: 'allowed',
            riskLevel: approval.riskLevel,
            approvalId,
            approvalStatus: 'approved',
          },
          approvalId,
          policyVersion: linkedExec?.policyVersion ?? livePolicyCheck.matchedPolicyVersion ?? 1,
          receipt: receiptId,
          ...(linkedExec?.delegatedBy ? { delegatedBy: linkedExec.delegatedBy } : {}),
          ...(linkedExec?.delegationScope ? { delegationScope: linkedExec.delegationScope } : {}),
          issuedAtMs: now,
          expiresAtMs: now + 60_000,
        });
      } catch (err) {
        if (err instanceof KeyProviderNotConfiguredError) {
          return res.status(err.httpStatus).json({ executed: false, code: err.code, error: err.message });
        }
        throw err;
      }

      const claimRes = await capabilityConsumptionStore.claimSingleUse({
        jti: capabilityJti,
        orgId: orgState.organization.id,
        execId: linkedExec?.id ?? approvalId,
        agentId: agent.id,
        audience,
        requestDigest,
        expiresAtMs: now + 60_000,
        nowMs: now,
      });
      if (!claimRes.ok) {
        return res.status(claimRes.status).json({ executed: false, code: claimRes.code, error: claimRes.error });
      }

      const executedApproval: ApprovalRequestRecord = {
        ...approval,
        executionOutcome: 'executed',
        executionReceipt: receiptId,
        updatedAtMs: now,
      };
      orgState.approvals.set(approvalId, executedApproval);

      if (linkedExec) {
        linkedExec.state = 'COMPLETED';
        linkedExec.executionReceipt = receiptId;
        linkedExec.capabilityJti = capabilityJti;
        linkedExec.capabilityKeyId = minted.kid;
        linkedExec.capabilityToken = minted.token;
        linkedExec.capabilityVerifiedAtMs = now;
        linkedExec.capabilityConsumedAtMs = claimRes.record.consumedAtMs;
        linkedExec.capabilityVerificationResult = 'verified';
        linkedExec.capabilityConsumptionResult = 'consumed';
        linkedExec.resourceExecutionOutcome = 'completed';
        linkedExec.operationParamsDigest = operationParamsDigest;
        linkedExec.requestDigest = requestDigest;
        linkedExec.resultDigest = resultDigest;
        linkedExec.updatedAtMs = now;
        linkedExec.pipelineTrace?.push(
          {
            stage: 'CAPABILITY_ISSUED',
            status: 'PASSED',
            atMs: now,
            detail: `Issued EdDSA capability jti=${capabilityJti} kid=${minted.kid}`,
          },
          {
            stage: 'CAPABILITY_VERIFIED',
            status: 'PASSED',
            atMs: now,
            detail: `Verified control-plane approval dispatch (kid=${minted.kid})`,
          },
          {
            stage: 'CAPABILITY_CONSUMED',
            status: 'PASSED',
            atMs: claimRes.record.consumedAtMs,
            detail: `Single-use capability jti=${capabilityJti} atomically consumed`,
          },
          {
            stage: 'RESOURCE_OPERATION_EXECUTED',
            status: 'PASSED',
            atMs: now,
            detail: `Control-plane approved execution dispatched (receipt ${receiptId})`,
          },
          {
            stage: 'RESULT_VERIFICATION',
            status: 'PASSED',
            atMs: now,
            detail: `Result digest ${resultDigest.slice(0, 12)}`,
          }
        );
        linkedExec.stateHistory.push(
          { state: 'CAPABILITY_ISSUED', atMs: now, note: `Issued capability jti=${capabilityJti}` },
          { state: 'VERIFIED', atMs: now, note: 'Control-plane verification passed' },
          { state: 'CONSUMED', atMs: claimRes.record.consumedAtMs, note: `Consumed jti=${capabilityJti}` },
          { state: 'EXECUTING', atMs: now, note: 'Control plane dispatch' },
          { state: 'COMPLETED', atMs: now, note: `Executed with receipt ${receiptId}` }
        );
      }
      const auditRecord = await appendGatewayAuditLog(orgState, {
        actorUid: authResult.uid,
        actorEmail: authResult.email,
        action: 'APPROVAL_EXECUTED',
        targetType: 'approval',
        targetId: approvalId,
        severity: approval.riskLevel,
        summary: `Dispatched approved ${approval.toolName} on ${approval.targetResource} (receipt ${receiptId}, kid=${minted.kid})`,
        correlationId: approval.correlationId,
        policyVersion: linkedExec?.policyVersion ?? livePolicyCheck.matchedPolicyVersion ?? 1,
        executionId: linkedExec?.id ?? approvalId,
        requestDigest,
        resultDigest,
        executionReceipt: receiptId,
      });
      persistRuntimeSnapshotSync();

      return res.json({
        executed: true,
        approvalId,
        executionReceipt: receiptId,
        requestDigest,
        resultDigest,
        auditEntryHash: auditRecord.entryHash,
        agentId: agent.id,
        toolName: approval.toolName,
        targetResource: approval.targetResource,
        executedAtMs: now,
      });
    } finally {
      inFlightExecutionLocks.delete(aprLockKey);
      if (execLockKey) inFlightExecutionLocks.delete(execLockKey);
    }
  });

  // PHASE 2: Enforcement Gateway Pre-flight Authorization Check
  app.post('/api/v1/gateway/authorize', (req, res) => {
    const rawBody = (req as express.Request & { rawBody?: string }).rawBody ?? '';
    const auth = authenticateAgentRequest(req, rawBody);
    if (!auth.ok) {
      if (auth.retryAfterSec) res.setHeader('Retry-After', String(auth.retryAfterSec));
      return res.status(auth.status).json({ code: auth.code, error: auth.error });
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    if (typeof body.organization_id === 'string' && body.organization_id !== auth.org.organization.id) {
      return res.status(403).json({ code: 'TENANT_MISMATCH', error: 'organization_id does not match authenticated API key.' });
    }
    if (typeof body.agent_id === 'string' && body.agent_id !== auth.agent.id) {
      return res.status(403).json({ code: 'AGENT_MISMATCH', error: 'agent_id does not match authenticated API key.' });
    }

    const correlationId =
      typeof body.correlationId === 'string' && body.correlationId
        ? body.correlationId.slice(0, 128)
        : `cor_${crypto.randomBytes(5).toString('hex')}`;
    const toolName = String(body.toolName || body.action || '').trim().slice(0, 100);
    const targetResource = String(body.targetResource || body.resource || '').trim().slice(0, 200);
    if (!toolName || !targetResource) {
      return res.status(400).json({ code: 'MISSING_FIELDS', error: 'toolName and targetResource are required.' });
    }

    const catCheck = resolveAuthoritativeCategory(body.actionCategory, toolName, targetResource);
    if (!catCheck.ok) {
      return res.status(403).json({ code: catCheck.code, error: catCheck.error });
    }
    const actionCategory = catCheck.actionCategory;
    const payloadSummary = redactSensitiveData(String(body.payloadSummary || `${toolName} on ${targetResource}`).slice(0, 500));
    const model = String(body.model || auth.agent.model).slice(0, 60);
    const tokensInput = Math.max(0, Number(body.tokensInput) || 0);
    const tokensOutput = Math.max(0, Number(body.tokensOutput) || 0);
    const estimatedCostUsd = estimateModelCostUsd(model, tokensInput, tokensOutput, auth.org.customPricing);

    const risk = evaluateBehavioralRisk({
      agent: auth.agent,
      actionCategory,
      eventType: 'auth_check',
      toolName,
      targetResource,
      payloadSummary,
      estimatedCostUsd,
      baseline: auth.org.baselines.get(auth.agent.id),
      failedAuthCount5m: failedAuthTracker.countInWindow(`auth:${auth.clientIp}`),
    });

    const resourceOwnerOrgId =
      typeof body.resourceOwnerOrgId === 'string' && body.resourceOwnerOrgId.trim()
        ? body.resourceOwnerOrgId.trim().slice(0, 120)
        : undefined;
    const requestedPermissions = Array.isArray(body.requestedPermissions)
      ? body.requestedPermissions
          .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
          .slice(0, 50)
          .map((p) => p.trim().slice(0, 120))
      : undefined;
    const authorizationExpiresAtMs =
      typeof body.authorizationExpiresAtMs === 'number' && Number.isFinite(body.authorizationExpiresAtMs)
        ? body.authorizationExpiresAtMs
        : undefined;
    const reqEnv =
      body.environment === 'production' || body.environment === 'staging' || body.environment === 'sandbox'
        ? body.environment
        : auth.agent.environment;

    const governance = evaluateGovernanceDecision({
      agent: auth.agent,
      policies: auth.org.policies,
      orgId: auth.org.organization.id,
      actionCategory,
      toolName,
      targetResource,
      resourceOwnerOrgId,
      requestedPermissions,
      context: {
        sourceIp: auth.clientIp,
        environment: reqEnv,
        authorizationExpiresAtMs,
      },
      estimatedCostUsd,
      risk,
      autoBlockThreshold: auth.org.organization.autoBlockThreshold,
    });

    const httpStatus =
      governance.decision === 'blocked' ? 403 : governance.decision === 'pending_approval' ? 202 : 200;

    return res.status(httpStatus).json({
      authorized: governance.decision === 'allowed',
      decision: governance.decision,
      authoritativeDecision: governance.authoritativeDecision,
      reason: governance.enforcementReason,
      explanation: governance.explanation,
      matchedPolicy: governance.matchedPolicyName,
      correlationId,
      risk,
      trace: governance.trace,
    });
  });

  // PHASE 2 & 4: Explicit Protected Execution Creation with Canonical Digest & Idempotency Conflict Checks
  app.post('/api/v1/gateway/executions', async (req, res) => {
    const rawBody = (req as express.Request & { rawBody?: string }).rawBody ?? '';
    const auth = authenticateAgentRequest(req, rawBody);
    if (!auth.ok) {
      if (auth.retryAfterSec) res.setHeader('Retry-After', String(auth.retryAfterSec));
      return res.status(auth.status).json({ code: auth.code, error: auth.error });
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    if (typeof body.organization_id === 'string' && body.organization_id !== auth.org.organization.id) {
      return res.status(403).json({ code: 'TENANT_MISMATCH', error: 'organization_id mismatch.' });
    }
    if (typeof body.agent_id === 'string' && body.agent_id !== auth.agent.id) {
      return res.status(403).json({ code: 'AGENT_MISMATCH', error: 'agent_id mismatch.' });
    }

    const now = Date.now();
    const idempotencyKey =
      typeof body.idempotencyKey === 'string' && body.idempotencyKey.trim()
        ? body.idempotencyKey.trim().slice(0, 128)
        : `idem_${crypto.randomBytes(6).toString('hex')}`;

    const rateCheck = agentRateLimiter.check(
      `agent:${auth.agent.id}`,
      now,
      auth.org.organization.rateLimitPerMinute || 60
    );
    if (!rateCheck.allowed) {
      res.setHeader('Retry-After', String(rateCheck.retryAfterSec));
      return res.status(429).json({
        code: 'AGENT_RATE_LIMITED',
        error: `Agent rate limit exceeded (${auth.org.organization.rateLimitPerMinute}/min).`,
        retryAfterSec: rateCheck.retryAfterSec,
      });
    }

    const toolName = String(body.toolName || body.action || '').trim().slice(0, 100);
    const targetResource = String(body.targetResource || body.resource || '').trim().slice(0, 200);
    if (!toolName || !targetResource) {
      return res.status(400).json({ code: 'MISSING_FIELDS', error: 'toolName and targetResource are required.' });
    }

    const catCheck = resolveAuthoritativeCategory(body.actionCategory, toolName, targetResource);
    if (!catCheck.ok) {
      return res.status(403).json({ code: catCheck.code, error: catCheck.error });
    }
    const actionCategory = catCheck.actionCategory;
    const payloadSummary = redactSensitiveData(String(body.payloadSummary || `${toolName} on ${targetResource}`).slice(0, 500));
    const correlationId =
      typeof body.correlationId === 'string' && body.correlationId
        ? body.correlationId.slice(0, 128)
        : `cor_${crypto.randomBytes(5).toString('hex')}`;
    const model = String(body.model || auth.agent.model).slice(0, 60);
    const tokensInput = Math.max(0, Number(body.tokensInput) || 0);
    const tokensOutput = Math.max(0, Number(body.tokensOutput) || 0);
    const estimatedCostUsd = estimateModelCostUsd(model, tokensInput, tokensOutput, auth.org.customPricing);

    // Optional scoped delegation narrowing validation (delegation can never widen parent permissions)
    let delegationCheck:
      | { delegatorAgentId: string; scope: NonNullable<DelegationRequestInput['scope']>; effectiveTtlMinutes?: number }
      | null = null;
    if (body.delegation !== undefined) {
      const rawDel = body.delegation as Record<string, unknown> | null;
      if (!rawDel || typeof rawDel !== 'object' || typeof rawDel.delegatedByAgentId !== 'string' || !rawDel.delegatedByAgentId.trim()) {
        return res.status(400).json({
          code: 'INVALID_DELEGATION',
          error: 'delegation.delegatedByAgentId must be a non-empty agent identifier.',
        });
      }
      const delValidation = validateScopedDelegation({
        orgAgents: auth.org.agents,
        actingAgent: auth.agent,
        delegation: {
          delegatedByAgentId: rawDel.delegatedByAgentId,
          scope: (rawDel.scope && typeof rawDel.scope === 'object' ? rawDel.scope : undefined) as DelegationRequestInput['scope'],
        },
        requestedActionCategory: actionCategory,
        requestedToolName: toolName,
        requestedTargetResource: targetResource,
        requestedTtlMinutes: typeof body.ttlMinutes === 'number' ? body.ttlMinutes : undefined,
        nowMs: now,
      });
      if (!delValidation.ok) {
        recordOrgAuthFailure(auth.org, {
          agentId: auth.agent.id,
          agentName: auth.agent.name,
          clientIp: auth.clientIp,
          code: delValidation.code,
          reason: delValidation.error,
          createdAtMs: now,
        });
        await appendGatewayAuditLog(auth.org, {
          actorUid: auth.agent.id,
          actorEmail: `${auth.agent.identityCode}@agent.sentinel.local`,
          action: 'DELEGATION_SCOPE_REJECTED',
          targetType: 'agent',
          targetId: auth.agent.id,
          severity: 'HIGH',
          summary: `Rejected delegated execution (${delValidation.code}): ${delValidation.error}`.slice(0, 380),
          correlationId,
        });
        await runTelemetryCorrelation({
          ctx: auth.org,
          allowAutoResponse: true,
          appendAuditLog: (entry) => appendGatewayAuditLog(auth.org, entry),
          notifyOperators: (eventType, summary) => {
            enqueueWebhookDlqIfConfigured(auth.org, eventType, summary);
            return { queued: 1 };
          },
          nowMs: now,
        });
        scheduleRuntimePersist();
        return res.status(delValidation.status).json({
          code: delValidation.code,
          error: delValidation.error,
        });
      }
      delegationCheck = {
        delegatorAgentId: delValidation.delegatorAgent.id,
        scope: delValidation.normalizedScope,
        effectiveTtlMinutes: delValidation.effectiveTtlMinutes,
      };
    }

    const prevTimestamps = (auth.org.recentTimestampsByAgent.get(auth.agent.id) ?? []).filter(
      (t) => t > now - 60_000
    );
    prevTimestamps.push(now);
    auth.org.recentTimestampsByAgent.set(auth.agent.id, prevTimestamps);

    const risk = evaluateBehavioralRisk({
      agent: auth.agent,
      actionCategory,
      eventType: 'permission_request',
      toolName,
      targetResource,
      payloadSummary,
      estimatedCostUsd,
      recentBurstCount1m: prevTimestamps.length,
      rateLimitPerMinute: auth.org.organization.rateLimitPerMinute,
      failedAuthCount5m: failedAuthTracker.countInWindow(`auth:${auth.clientIp}`, now),
      baseline: auth.org.baselines.get(auth.agent.id),
    });

    const resourceOwnerOrgId =
      typeof body.resourceOwnerOrgId === 'string' && body.resourceOwnerOrgId.trim()
        ? body.resourceOwnerOrgId.trim().slice(0, 120)
        : undefined;
    const requestedPermissions = Array.isArray(body.requestedPermissions)
      ? body.requestedPermissions
          .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
          .slice(0, 50)
          .map((p) => p.trim().slice(0, 120))
      : undefined;
    const authorizationExpiresAtMs =
      typeof body.authorizationExpiresAtMs === 'number' && Number.isFinite(body.authorizationExpiresAtMs)
        ? body.authorizationExpiresAtMs
        : undefined;
    const reqEnv =
      body.environment === 'production' || body.environment === 'staging' || body.environment === 'sandbox'
        ? body.environment
        : auth.agent.environment;

    const governance = evaluateGovernanceDecision({
      agent: auth.agent,
      policies: auth.org.policies,
      orgId: auth.org.organization.id,
      actionCategory,
      toolName,
      targetResource,
      resourceOwnerOrgId,
      requestedPermissions,
      context: {
        sourceIp: auth.clientIp,
        environment: reqEnv,
        authorizationExpiresAtMs,
      },
      estimatedCostUsd,
      risk,
      nowMs: now,
      autoBlockThreshold: auth.org.organization.autoBlockThreshold,
    });

    const audience =
      typeof body.audience === 'string' && body.audience.trim()
        ? body.audience.trim().slice(0, 120)
        : DEFAULT_CAPABILITY_AUDIENCE;
    const operationParams =
      body.operationParams && typeof body.operationParams === 'object' && !Array.isArray(body.operationParams)
        ? (body.operationParams as Record<string, unknown>)
        : {};
    const policyVersion = governance.matchedPolicyVersion ?? 1;
    const operationParamsDigest = await computeOperationParamsDigest({
      orgId: auth.org.organization.id,
      agentId: auth.agent.id,
      audience,
      actionCategory,
      toolName,
      targetResource,
      operationParams,
    });
    const requestDigest = await computeCanonicalRequestDigest({
      orgId: auth.org.organization.id,
      agentId: auth.agent.id,
      actionCategory,
      toolName,
      targetResource,
      payloadSummary,
      policyVersion,
      matchedPolicyId: governance.matchedPolicyId,
      audience,
      operationParamsDigest,
      model,
      tokensInput,
      tokensOutput,
    });

    const scopedIdem = `${auth.agent.id}:${idempotencyKey}`;
    const existingExecId = auth.org.executionIdempotency.get(scopedIdem);
    if (existingExecId) {
      const existingExec = auth.org.executions.get(existingExecId);
      if (existingExec) {
        if (existingExec.requestDigest && existingExec.requestDigest !== requestDigest) {
          return res.status(409).json({
            code: 'IDEMPOTENCY_PAYLOAD_CONFLICT',
            error: 'Idempotency key was already bound to a different operation, target, or request context.',
          });
        }
        const statusCode =
          existingExec.state === 'REJECTED' || existingExec.state === 'EXPIRED' || existingExec.state === 'CANCELLED'
            ? 403
            : existingExec.state === 'APPROVAL_REQUIRED'
              ? 202
              : 200;
        return res.status(statusCode).json({
          idempotentReplay: true,
          execution: sanitizeExecutionForApi(existingExec, now),
        });
      }
    }

    const maxOrgTtlMs = Math.max(1, Number(auth.org.organization.approvalTtlMinutes) || 60) * 60_000;
    const requestedTtlMins = delegationCheck?.effectiveTtlMinutes ?? (Number(body.ttlMinutes) || auth.org.organization.approvalTtlMinutes || 60);
    const ttlMs =
      typeof body.ttlMs === 'number' && Number.isFinite(body.ttlMs) && body.ttlMs > 0
        ? Math.max(50, Math.min(maxOrgTtlMs, body.ttlMs))
        : Math.min(
            maxOrgTtlMs,
            Math.max(1, requestedTtlMins) * 60_000
          );

    const execId = `exe_${crypto.randomBytes(6).toString('hex')}`;
    const eventId = `evt_${crypto.randomBytes(6).toString('hex')}`;
    const targetState =
      governance.decision === 'blocked'
        ? 'REJECTED'
        : governance.decision === 'pending_approval'
          ? 'APPROVAL_REQUIRED'
          : 'APPROVED';

    let approval: ApprovalRequestRecord | null = null;
    if (governance.requiresApproval) {
      approval = {
        id: `apr_${crypto.randomBytes(6).toString('hex')}`,
        orgId: auth.org.organization.id,
        ownerUid: auth.org.organization.ownerId,
        eventId,
        agentId: auth.agent.id,
        agentName: auth.agent.name,
        toolName,
        actionCategory,
        targetResource,
        riskLevel: risk.riskLevel,
        justification: payloadSummary || governance.enforcementReason,
        status: 'pending',
        executionOutcome: 'held',
        decidedByUid: '',
        decidedByEmail: '',
        decisionNote: '',
        expiresAtMs: now + ttlMs,
        correlationId,
        createdAtMs: now,
        updatedAtMs: now,
      };
      auth.org.approvals.set(approval.id, approval);
    }

    const hasSignedHeaders = Boolean(req.header('x-sentinel-signature'));
    const pipelineTrace: ExecutionPipelineStageEntry[] = [
      { stage: 'REQUEST_RECEIVED', status: 'PASSED', atMs: now, detail: `Execution ${execId} queued (aud=${audience})` },
      { stage: 'IDENTITY_VERIFICATION', status: 'PASSED', atMs: now, detail: `Authenticated ${auth.agent.id}` },
      {
        stage: 'SIGNATURE_VERIFICATION',
        status: 'PASSED',
        atMs: now,
        detail: hasSignedHeaders ? 'HMAC-SHA256 signature verified' : 'Agent API key verified',
      },
      { stage: 'REPLAY_PROTECTION', status: 'PASSED', atMs: now, detail: `Idempotency ${idempotencyKey}` },
      {
        stage: 'CONTEXT_VALIDATION',
        status: 'PASSED',
        atMs: now,
        detail: `Digest ${requestDigest.slice(0, 12)} · params ${operationParamsDigest.slice(0, 12)}`,
      },
      {
        stage: 'POLICY_EVALUATION',
        status: governance.decision === 'blocked' ? 'FAILED' : 'PASSED',
        atMs: now,
        detail: `${governance.matchedPolicyName || 'Baseline'} (v${policyVersion})`,
      },
      {
        stage: 'RISK_EVALUATION',
        status: 'PASSED',
        atMs: now,
        detail: `${risk.riskLevel} (${risk.riskScore}/100)`,
      },
      {
        stage: targetState === 'APPROVAL_REQUIRED' ? 'APPROVAL_REQUIRED' : 'AUTHORIZED',
        status: targetState === 'REJECTED' ? 'FAILED' : targetState === 'APPROVAL_REQUIRED' ? 'HELD' : 'PASSED',
        atMs: now,
        detail: governance.enforcementReason,
      },
    ];

    const execution: ProtectedExecutionRecord = {
      id: execId,
      orgId: auth.org.organization.id,
      agentId: auth.agent.id,
      agentName: auth.agent.name,
      correlationId,
      idempotencyKey,
      audience,
      actionCategory,
      toolName,
      targetResource,
      payloadSummary,
      operationParamsDigest,
      estimatedCostUsd,
      state: targetState,
      requestDigest,
      policyVersion,
      approvalId: approval?.id,
      capabilityConsumptionResult: 'unconsumed',
      resourceExecutionOutcome: 'not_executed',
      reason: governance.enforcementReason,
      riskScore: risk.riskScore,
      riskLevel: risk.riskLevel,
      matchedPolicyId: governance.matchedPolicyId,
      matchedPolicyName: governance.matchedPolicyName,
      ...(resourceOwnerOrgId ? { resourceOwnerOrgId } : {}),
      ...(requestedPermissions && requestedPermissions.length > 0 ? { requestedPermissions } : {}),
      authoritativeDecision: governance.authoritativeDecision,
      decisionExplanation: governance.explanation,
      ...(delegationCheck
        ? { delegatedBy: delegationCheck.delegatorAgentId, delegationScope: delegationCheck.scope }
        : {}),
      expiresAtMs: now + ttlMs,
      createdAtMs: now,
      updatedAtMs: now,
      pipelineTrace,
      stateHistory: [
        { state: 'REQUESTED', atMs: now, note: 'Execution gate request received' },
        { state: 'VALIDATING', atMs: now, note: `Policy & behavioral risk evaluation (digest ${requestDigest.slice(0, 12)})` },
        { state: targetState, atMs: now, note: governance.enforcementReason },
      ],
    };

    auth.org.executions.set(execId, execution);
    auth.org.executionIdempotency.set(scopedIdem, execId);
    auth.org.baselines.set(
      auth.agent.id,
      updateAgentBaseline(auth.org.baselines.get(auth.agent.id), {
        agentId: auth.agent.id,
        toolName,
        actionCategory,
        estimatedCostUsd,
        wasViolation: governance.decision === 'blocked',
        nowMs: now,
      })
    );

    const event: ActivityEventRecord = {
      id: eventId,
      orgId: auth.org.organization.id,
      ownerUid: auth.org.organization.ownerId,
      agentId: auth.agent.id,
      agentName: auth.agent.name,
      eventType: 'permission_request',
      actionCategory,
      toolName,
      targetResource,
      decision: governance.decision,
      riskLevel: risk.riskLevel,
      riskReasons: risk.reasons,
      model,
      tokensInput,
      tokensOutput,
      estimatedCostUsd,
      latencyMs: 0,
      payloadSummary,
      correlationId,
      triggeredPolicyId: governance.matchedPolicyId || undefined,
      createdAtMs: now,
    };
    auth.org.events.unshift(event);
    if (auth.org.events.length > 300) auth.org.events.pop();

    let alert: SecurityAlertRecord | null = null;
    if (governance.createAlert) {
      alert = {
        id: `alt_${crypto.randomBytes(6).toString('hex')}`,
        orgId: auth.org.organization.id,
        ownerUid: auth.org.organization.ownerId,
        eventId,
        agentId: auth.agent.id,
        agentName: auth.agent.name,
        severity: risk.riskLevel,
        title: `${risk.riskLevel} Risk: ${toolName} (${governance.decision.replace('_', ' ')})`,
        explanation: `${governance.enforcementReason} Signals: ${risk.reasons.join('; ')}.`,
        evidence: `Tool=${toolName} · Resource=${targetResource} · Score=${risk.riskScore}/100 · Cor=${correlationId}`,
        recommendedResponse: risk.recommendedResponse,
        status: 'open',
        resolvedByUid: '',
        createdAtMs: now,
        updatedAtMs: now,
      };
    }

    totalIngestedSinceBoot += 1;
    recentIngestTimestampsMs.push(now);
    auth.agent.totalRequests += 1;
    if (governance.decision === 'blocked') {
      auth.agent.failedRequests = (auth.agent.failedRequests ?? 0) + 1;
    }
    auth.agent.estimatedCostUsd = Number((auth.agent.estimatedCostUsd + estimatedCostUsd).toFixed(6));
    auth.agent.lastSeenAtMs = now;

    await appendGatewayAuditLog(auth.org, {
      actorUid: auth.agent.id,
      actorEmail: `${auth.agent.identityCode}@agent.sentinel.local`,
      action:
        targetState === 'REJECTED'
          ? 'EXECUTION_DENIED'
          : targetState === 'APPROVAL_REQUIRED'
            ? 'EXECUTION_APPROVAL_REQUIRED'
            : 'EXECUTION_AUTHORIZED',
      targetType: 'agent',
      targetId: execId,
      severity: risk.riskLevel,
      summary: `Authorization stage=${targetState} for ${toolName} on ${targetResource} (aud=${audience}, paramsDigest=${operationParamsDigest.slice(0, 12)}, outcome=not_executed)`,
      correlationId,
      policyVersion,
      executionId: execId,
      requestDigest,
    });

    broadcastOrgUpdate(auth.org.organization.id, { type: 'event.ingested', event, approval, alert });
    await runTelemetryCorrelation({
      ctx: auth.org,
      allowAutoResponse: true,
      appendAuditLog: (entry) => appendGatewayAuditLog(auth.org, entry),
      notifyOperators: (eventType, summary) => {
        enqueueWebhookDlqIfConfigured(auth.org, eventType, summary);
        return { queued: 1 };
      },
      nowMs: now,
    });
    scheduleRuntimePersist();

    const httpStatus = targetState === 'REJECTED' ? 403 : targetState === 'APPROVAL_REQUIRED' ? 202 : 200;
    return res.status(httpStatus).json({
      execution,
      approval,
      alert,
      event,
      correlationId,
      authoritativeDecision: governance.authoritativeDecision,
      explanation: governance.explanation,
    });
  });

  function syncExecutionStateFromWindowAndApproval(
    orgState: GatewayOrgState,
    exec: ProtectedExecutionRecord,
    now: number
  ): boolean {
    let mutated = false;
    if (exec.expiresAtMs > 0 && now > exec.expiresAtMs && (exec.state === 'APPROVAL_REQUIRED' || exec.state === 'APPROVED')) {
      exec.state = 'EXPIRED';
      exec.updatedAtMs = now;
      exec.stateHistory.push({ state: 'EXPIRED', atMs: now, note: 'Execution authorization window expired' });
      mutated = true;
    } else if (exec.approvalId) {
      const apr = orgState.approvals.get(exec.approvalId);
      if (apr?.status === 'approved' && exec.state === 'APPROVAL_REQUIRED') {
        exec.state = 'APPROVED';
        exec.updatedAtMs = now;
        exec.pipelineTrace?.push({
          stage: 'APPROVAL_DECIDED',
          status: 'PASSED',
          atMs: now,
          detail: `Human approval granted by ${apr.decidedByEmail || 'operator'}`,
        });
        exec.stateHistory.push({ state: 'APPROVED', atMs: now, note: 'Human approval granted' });
        mutated = true;
      } else if (apr?.status === 'rejected' && (exec.state === 'APPROVAL_REQUIRED' || exec.state === 'APPROVED')) {
        exec.state = 'REJECTED';
        exec.updatedAtMs = now;
        exec.pipelineTrace?.push({
          stage: 'APPROVAL_DECIDED',
          status: 'FAILED',
          atMs: now,
          detail: apr.decisionNote || 'Approval rejected by administrator',
        });
        exec.stateHistory.push({ state: 'REJECTED', atMs: now, note: apr.decisionNote || 'Rejected' });
        mutated = true;
      }
    }
    return mutated;
  }

  // List protected executions & capability token lifecycle (tenant-isolated, agent-self-scoped, token-redacted)
  app.get('/api/v1/gateway/executions', async (req, res) => {
    const rawBody = (req as express.Request & { rawBody?: string }).rawBody ?? '';
    const hasAgentKey = Boolean(
      req.header('x-sentinel-api-key') ||
        req.header('x-sentinel-key') ||
        req.header('authorization')?.startsWith('Bearer snt_')
    );

    let orgState: GatewayOrgState | null = null;
    let callerAgentId: string | null = null;

    if (hasAgentKey) {
      const auth = authenticateAgentRequest(req, rawBody);
      if (!auth.ok) return res.status(auth.status).json({ code: auth.code, error: auth.error });
      orgState = auth.org;
      callerAgentId = auth.agent.id;
      const requestedAgent = typeof req.query.agentId === 'string' ? req.query.agentId.trim() : '';
      if (requestedAgent && requestedAgent !== callerAgentId) {
        return res.status(403).json({
          code: 'CROSS_AGENT_DENIED',
          error: 'Agent credentials may only list executions belonging to that agent.',
        });
      }
    } else {
      const dashAuth = await authorizeDashboardRequest(req);
      if (!dashAuth.ok) return res.status(dashAuth.status).json({ code: 'UNAUTHORIZED', error: dashAuth.error });
      const orgId = typeof req.query.orgId === 'string' && req.query.orgId.trim() ? req.query.orgId.trim() : DEMO_ORG_ID;
      const orgCheck = resolveDashboardOrg(dashAuth, orgId, 'viewer');
      if (!orgCheck.ok) return res.status(orgCheck.status).json({ code: 'RBAC_OR_TENANT_DENIED', error: orgCheck.error });
      orgState = orgCheck.orgState;
    }

    const now = Date.now();
    let anyMutated = false;
    const scoped: ProtectedExecutionRecord[] = [];
    for (const exec of orgState.executions.values()) {
      if (callerAgentId && exec.agentId !== callerAgentId) continue;
      if (syncExecutionStateFromWindowAndApproval(orgState, exec, now)) {
        anyMutated = true;
      }
      scoped.push(exec);
    }
    if (anyMutated) {
      scheduleRuntimePersist();
    }

    const agentFilter = typeof req.query.agentId === 'string' ? req.query.agentId.trim() : '';
    const stateFilter = typeof req.query.state === 'string' ? req.query.state.trim().toUpperCase() : '';
    const capStateFilter = typeof req.query.capabilityState === 'string' ? req.query.capabilityState.trim().toLowerCase() : '';
    const rawLimit = Number(req.query.limit);
    const maxItems = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(200, Math.floor(rawLimit)) : 50;

    const sortedSanitized = scoped
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs || b.createdAtMs - a.createdAtMs)
      .map((exec) => sanitizeExecutionForApi(exec, now));

    const filtered = sortedSanitized
      .filter((exec) => {
        if (agentFilter && exec.agentId !== agentFilter) return false;
        if (stateFilter && exec.state !== stateFilter) return false;
        if (capStateFilter && exec.capabilityState !== capStateFilter) return false;
        return true;
      })
      .slice(0, maxItems);

    return res.json({
      orgId: orgState.organization.id,
      executions: filtered,
      summary: summarizeExecutionsLifecycle(scoped, now),
    });
  });

  app.get('/api/v1/gateway/executions/:executionId', async (req, res) => {
    const execId = req.params.executionId;
    const rawBody = (req as express.Request & { rawBody?: string }).rawBody ?? '';
    const hasAgentKey = Boolean(
      req.header('x-sentinel-api-key') ||
        req.header('x-sentinel-key') ||
        req.header('authorization')?.startsWith('Bearer snt_')
    );

    let orgState: GatewayOrgState | null = null;
    let callerAgentId: string | null = null;

    if (hasAgentKey) {
      const auth = authenticateAgentRequest(req, rawBody);
      if (!auth.ok) return res.status(auth.status).json({ code: auth.code, error: auth.error });
      orgState = auth.org;
      callerAgentId = auth.agent.id;
    } else {
      const dashAuth = await authorizeDashboardRequest(req);
      if (!dashAuth.ok) return res.status(dashAuth.status).json({ code: 'UNAUTHORIZED', error: dashAuth.error });
      for (const candidate of gatewayOrgs.values()) {
        if (candidate.executions.has(execId)) {
          if (dashAuth.isDemo && candidate.organization.id !== DEMO_ORG_ID) {
            return res.status(403).json({ code: 'TENANT_MISMATCH', error: 'Cross-tenant access denied.' });
          }
          if (!dashAuth.isDemo && getOrgMemberRole(candidate, dashAuth.uid) === null) {
            return res.status(403).json({ code: 'TENANT_MISMATCH', error: 'Cross-tenant access denied.' });
          }
          orgState = candidate;
          break;
        }
      }
    }

    if (!orgState) return res.status(404).json({ code: 'NOT_FOUND', error: 'Execution record not found.' });
    const exec = orgState.executions.get(execId);
    if (!exec) return res.status(404).json({ code: 'NOT_FOUND', error: 'Execution record not found in tenant.' });
    if (callerAgentId && exec.agentId !== callerAgentId) {
      return res.status(403).json({ code: 'CROSS_AGENT_DENIED', error: 'Execution belongs to another agent.' });
    }

    const now = Date.now();
    if (syncExecutionStateFromWindowAndApproval(orgState, exec, now)) {
      scheduleRuntimePersist();
    }

    return res.json({ execution: sanitizeExecutionForApi(exec, now) });
  });

  app.post('/api/v1/gateway/executions/:executionId/start', async (req, res) => {
    const rawBody = (req as express.Request & { rawBody?: string }).rawBody ?? '';
    const auth = authenticateAgentRequest(req, rawBody);
    if (!auth.ok) return res.status(auth.status).json({ code: auth.code, error: auth.error });

    const execId = req.params.executionId;
    const preExec = auth.org.executions.get(execId);
    const execLockKey = `exec:${execId}`;
    const aprLockKey = preExec?.approvalId ? `apr:${preExec.approvalId}` : null;
    if (inFlightExecutionLocks.has(execLockKey) || (aprLockKey && inFlightExecutionLocks.has(aprLockKey))) {
      return res.status(409).json({ code: 'CONCURRENT_EXECUTION', error: 'Execution lock already active.' });
    }
    inFlightExecutionLocks.add(execLockKey);
    if (aprLockKey) inFlightExecutionLocks.add(aprLockKey);

    try {
      const exec = preExec;
      if (!exec) {
        return res.status(404).json({ code: 'NOT_FOUND', error: 'Execution record not found in tenant.' });
      }
      if (exec.agentId !== auth.agent.id) {
        return res.status(403).json({ code: 'AGENT_MISMATCH', error: 'Execution belongs to another agent.' });
      }

      const now = Date.now();
      if (auth.agent.keyRevoked || auth.agent.status !== 'ACTIVE') {
        return res.status(403).json({
          code: 'AGENT_NOT_ACTIVE',
          error: `Target agent is ${auth.agent.keyRevoked ? 'REVOKED' : auth.agent.status}; execution blocked.`,
        });
      }
      if (auth.agent.credentialExpiresAtMs && now > auth.agent.credentialExpiresAtMs) {
        return res.status(401).json({
          code: 'CREDENTIAL_EXPIRED',
          error: 'Agent credential expired prior to execution dispatch.',
        });
      }
      if (exec.expiresAtMs > 0 && now > exec.expiresAtMs) {
        if (canTransitionExecutionState(exec.state, 'EXPIRED')) {
          exec.state = 'EXPIRED';
          exec.updatedAtMs = now;
          exec.stateHistory.push({ state: 'EXPIRED', atMs: now, note: 'Expired before start' });
          persistRuntimeSnapshotSync();
        }
        return res.status(409).json({ code: 'EXECUTION_EXPIRED', error: 'Execution window expired before start.' });
      }
      if (!canTransitionExecutionState(exec.state, 'EXECUTING')) {
        return res.status(409).json({
          code: 'INVALID_LIFECYCLE_STATE',
          error: `Cannot start execution from state "${exec.state}".`,
        });
      }

      // Post-approval & post-authorization parameter binding verification
      const body = (req.body ?? {}) as Record<string, unknown>;
      const recordTamperSignal = async (reason: string) => {
        recordOrgAuthFailure(auth.org, {
          agentId: auth.agent.id,
          agentName: auth.agent.name,
          clientIp: auth.clientIp,
          code: 'POST_APPROVAL_TAMPER_DETECTED',
          reason,
          createdAtMs: now,
        });
        await appendGatewayAuditLog(auth.org, {
          actorUid: auth.agent.id,
          actorEmail: `${auth.agent.identityCode}@agent.sentinel.local`,
          action: 'POST_APPROVAL_TAMPER_REJECTED',
          targetType: 'agent',
          targetId: exec.id,
          severity: 'CRITICAL',
          summary: `Blocked post-authorization parameter tamper on ${exec.id}: ${reason}`.slice(0, 380),
          correlationId: exec.correlationId,
          policyVersion: exec.policyVersion,
          executionId: exec.id,
        });
        await runTelemetryCorrelation({
          ctx: auth.org,
          allowAutoResponse: true,
          appendAuditLog: (entry) => appendGatewayAuditLog(auth.org, entry),
          notifyOperators: (eventType, summary) => {
            enqueueWebhookDlqIfConfigured(auth.org, eventType, summary);
            return { queued: 1 };
          },
          nowMs: now,
        });
        scheduleRuntimePersist();
      };

      if (typeof body.requestDigest === 'string' && exec.requestDigest && body.requestDigest !== exec.requestDigest) {
        await recordTamperSignal('Request digest does not match authorized execution binding.');
        return res.status(403).json({
          code: 'POST_APPROVAL_TAMPER_DETECTED',
          error: 'Request digest does not match authorized execution binding.',
        });
      }
      if (
        (typeof body.toolName === 'string' && body.toolName !== exec.toolName) ||
        (typeof body.targetResource === 'string' && body.targetResource !== exec.targetResource) ||
        (typeof body.actionCategory === 'string' && body.actionCategory !== exec.actionCategory) ||
        (typeof body.audience === 'string' && body.audience.trim() !== (exec.audience || DEFAULT_CAPABILITY_AUDIENCE))
      ) {
        await recordTamperSignal('Tool, target resource, category, or audience altered after authorization.');
        return res.status(403).json({
          code: 'POST_APPROVAL_TAMPER_DETECTED',
          error: 'Tool, target resource, category, or audience altered after authorization.',
        });
      }

      const boundAudience = exec.audience || DEFAULT_CAPABILITY_AUDIENCE;
      const expectedParamsDigest =
        exec.operationParamsDigest ||
        (await computeOperationParamsDigest({
          orgId: exec.orgId,
          agentId: exec.agentId,
          audience: boundAudience,
          actionCategory: exec.actionCategory,
          toolName: exec.toolName,
          targetResource: exec.targetResource,
          operationParams: {},
        }));

      if (
        typeof body.operationParamsDigest === 'string' &&
        body.operationParamsDigest !== expectedParamsDigest
      ) {
        await recordTamperSignal('Operation parameter digest altered after authorization.');
        return res.status(403).json({
          code: 'POST_APPROVAL_TAMPER_DETECTED',
          error: 'Operation parameter digest altered after authorization.',
        });
      }
      if (body.operationParams && typeof body.operationParams === 'object' && !Array.isArray(body.operationParams)) {
        const providedDigest = await computeOperationParamsDigest({
          orgId: exec.orgId,
          agentId: exec.agentId,
          audience: boundAudience,
          actionCategory: exec.actionCategory,
          toolName: exec.toolName,
          targetResource: exec.targetResource,
          operationParams: body.operationParams as Record<string, unknown>,
        });
        if (providedDigest !== expectedParamsDigest) {
          await recordTamperSignal('Operation parameters altered after authorization.');
          return res.status(403).json({
            code: 'POST_APPROVAL_TAMPER_DETECTED',
            error: 'Operation parameters altered after authorization.',
          });
        }
      }

      // Agent scope drift check before dispatch
      const scopeCheck = checkAgentCapabilityScope(auth.agent, {
        actionCategory: exec.actionCategory,
        toolName: exec.toolName,
        targetResource: exec.targetResource,
        nowMs: now,
      });
      if (!scopeCheck.ok) {
        return res.status(403).json({ code: scopeCheck.code, error: scopeCheck.reason });
      }

      // Full live policy evaluation & drift check before capability issuance
      const driftResult = evaluateLiveExecutionPolicyDrift(
        auth.org,
        auth.agent,
        {
          actionCategory: exec.actionCategory,
          toolName: exec.toolName,
          targetResource: exec.targetResource,
          resourceOwnerOrgId: exec.resourceOwnerOrgId,
          requestedPermissions: exec.requestedPermissions,
          sourceIp: auth.clientIp,
          payloadSummary: exec.payloadSummary,
          estimatedCostUsd: exec.estimatedCostUsd ?? 0,
          matchedPolicyId: exec.matchedPolicyId,
          policyVersion: exec.policyVersion,
          approvalId: exec.approvalId,
        },
        now
      );
      if (!driftResult.ok) {
        return res.status(409).json({
          code: 'POLICY_DRIFT_REAUTH_REQUIRED',
          error: driftResult.error,
        });
      }

      const linkedApproval = exec.approvalId ? auth.org.approvals.get(exec.approvalId) : undefined;
      const receipt = `rcp_${crypto.randomBytes(6).toString('hex')}`;
      const capabilityJti = `cap_${crypto.randomBytes(8).toString('hex')}`;
      const capExpiresAt = exec.expiresAtMs > 0 ? Math.min(exec.expiresAtMs, now + 5 * 60_000) : now + 5 * 60_000;
      let minted: { token: string; kid: string };
      try {
        minted = capabilityKeyManager.mintCapabilityToken({
          jti: capabilityJti,
          aud: boundAudience,
          execId: exec.id,
          orgId: exec.orgId,
          agentId: exec.agentId,
          actionCategory: exec.actionCategory,
          toolName: exec.toolName,
          targetResource: exec.targetResource,
          operationParamsDigest: expectedParamsDigest,
          requestDigest: exec.requestDigest || '',
          policyContext: {
            matchedPolicyId: exec.matchedPolicyId ?? null,
            policyVersion: exec.policyVersion ?? 1,
            decision: 'allowed',
            riskLevel: exec.riskLevel,
            approvalId: exec.approvalId,
            approvalStatus: linkedApproval?.status,
          },
          approvalId: exec.approvalId,
          policyVersion: exec.policyVersion ?? 1,
          ...(exec.delegatedBy ? { delegatedBy: exec.delegatedBy } : {}),
          ...(exec.delegationScope ? { delegationScope: exec.delegationScope } : {}),
          receipt,
          issuedAtMs: now,
          expiresAtMs: capExpiresAt,
        });
      } catch (err) {
        if (err instanceof KeyProviderNotConfiguredError) {
          return res.status(err.httpStatus).json({ code: err.code, error: err.message });
        }
        throw err;
      }

      exec.state = 'EXECUTING';
      exec.audience = boundAudience;
      exec.operationParamsDigest = expectedParamsDigest;
      exec.executionReceipt = receipt;
      exec.capabilityJti = capabilityJti;
      exec.capabilityKeyId = minted.kid;
      exec.capabilityToken = minted.token;
      exec.capabilityConsumptionResult = 'unconsumed';
      exec.updatedAtMs = now;
      exec.pipelineTrace?.push(
        {
          stage: 'CAPABILITY_ISSUED',
          status: 'PASSED',
          atMs: now,
          detail: `Issued EdDSA capability jti=${capabilityJti} kid=${minted.kid} aud=${boundAudience}`,
        },
        {
          stage: 'EXECUTION',
          status: 'PASSED',
          atMs: now,
          detail: `Started execution with receipt ${receipt}`,
        }
      );
      exec.stateHistory.push(
        { state: 'CAPABILITY_ISSUED', atMs: now, note: `Issued Ed25519 capability jti=${capabilityJti} (kid=${minted.kid})` },
        { state: 'EXECUTING', atMs: now, note: `Execution started (receipt ${receipt}, kid=${minted.kid})` }
      );

      if (linkedApproval) {
        auth.org.approvals.set(linkedApproval.id, {
          ...linkedApproval,
          executionOutcome: 'executed',
          executionReceipt: receipt,
          updatedAtMs: now,
        });
      }

      await appendGatewayAuditLog(auth.org, {
        actorUid: auth.agent.id,
        actorEmail: `${auth.agent.identityCode}@agent.sentinel.local`,
        action: 'CAPABILITY_ISSUED',
        targetType: 'agent',
        targetId: capabilityJti,
        severity: exec.riskLevel,
        summary: `Issued single-use Ed25519 capability jti=${capabilityJti} kid=${minted.kid} for ${exec.toolName} on ${exec.targetResource} (aud=${boundAudience}, status=unconsumed)`,
        correlationId: exec.correlationId,
        policyVersion: exec.policyVersion ?? 1,
        executionId: exec.id,
        requestDigest: exec.requestDigest,
        executionReceipt: receipt,
      });
      persistRuntimeSnapshotSync();

      return res.json({
        execution: sanitizeExecutionForApi(exec, now),
        executionReceipt: receipt,
        capabilityToken: minted.token,
        keyId: minted.kid,
        audience: boundAudience,
        operationParamsDigest: expectedParamsDigest,
        expiresAtMs: capExpiresAt,
      });
    } finally {
      inFlightExecutionLocks.delete(execLockKey);
      if (aprLockKey) inFlightExecutionLocks.delete(aprLockKey);
    }
  });

  // Protected Resource Capability Verifier (Independent PEP boundary verification & atomic consumption)
  app.post('/api/v1/gateway/verify-capability', async (req, res) => {
    const rawBody = (req as express.Request & { rawBody?: string }).rawBody ?? '';
    const rawServiceKey =
      req.header('x-sentinel-service-key') ||
      (req.header('authorization')?.startsWith('Bearer snt_srv_')
        ? req.header('authorization')!.slice('Bearer '.length).trim()
        : '');
    const hasAgentKey = Boolean(
      !rawServiceKey &&
        (req.header('x-sentinel-api-key') ||
          req.header('x-sentinel-key') ||
          req.header('authorization')?.startsWith('Bearer snt_'))
    );
    let callerAgentOrgId: string | null = null;
    let callerAgentId: string | null = null;
    let callerServiceOrgId: string | null = null;
    let callerService: ServiceIdentityRecord | null = null;
    let dashAuthCtx: { uid: string; email: string; isDemo: boolean } | null = null;

    if (rawServiceKey) {
      const svcAuth = authenticateServiceKeyAcrossOrgs(gatewayOrgs.values(), rawServiceKey);
      if (!svcAuth.ok) {
        return res.status(svcAuth.status).json({ valid: false, code: svcAuth.code, error: svcAuth.error });
      }
      callerServiceOrgId = svcAuth.org.organization.id;
      callerService = svcAuth.service;
    } else if (hasAgentKey) {
      const auth = authenticateAgentRequest(req, rawBody);
      if (!auth.ok) return res.status(auth.status).json({ valid: false, code: auth.code, error: auth.error });
      callerAgentOrgId = auth.org.organization.id;
      callerAgentId = auth.agent.id;
    } else {
      const dashAuth = await authorizeDashboardRequest(req);
      if (!dashAuth.ok) return res.status(dashAuth.status).json({ valid: false, error: dashAuth.error });
      dashAuthCtx = { uid: dashAuth.uid, email: dashAuth.email, isDemo: dashAuth.isDemo };
    }

    const token = String(req.body?.capabilityToken || '');
    const expectedAudience =
      typeof req.body?.expectedAudience === 'string' && req.body.expectedAudience.trim()
        ? req.body.expectedAudience.trim()
        : undefined;
    const expectedOperationParams =
      req.body?.expectedOperationParams &&
      typeof req.body.expectedOperationParams === 'object' &&
      !Array.isArray(req.body.expectedOperationParams)
        ? (req.body.expectedOperationParams as Record<string, unknown>)
        : undefined;
    const expectedOperationParamsDigest =
      typeof req.body?.expectedOperationParamsDigest === 'string' && req.body.expectedOperationParamsDigest.trim()
        ? req.body.expectedOperationParamsDigest.trim()
        : undefined;

    const now = Date.now();
    const sigCheck = await capabilityKeyManager.verifyCapabilityToken(token, {
      expectedAudience,
      expectedOrgId: callerServiceOrgId ?? callerAgentOrgId ?? undefined,
      expectedAgentId: callerAgentId ?? (typeof req.body?.expectedAgentId === 'string' ? req.body.expectedAgentId : undefined),
      expectedActionCategory:
        req.body?.expectedActionCategory !== undefined ? String(req.body.expectedActionCategory) as ActionCategory : undefined,
      expectedToolName:
        req.body?.expectedToolName !== undefined ? String(req.body.expectedToolName) : undefined,
      expectedTargetResource:
        req.body?.expectedTargetResource !== undefined ? String(req.body.expectedTargetResource) : undefined,
      expectedRequestDigest:
        req.body?.expectedRequestDigest !== undefined ? String(req.body.expectedRequestDigest) : undefined,
      expectedOperationParamsDigest,
      expectedOperationParams,
      nowMs: now,
    });

    if (!sigCheck.ok) {
      const telemetryOrgId = callerServiceOrgId ?? callerAgentOrgId ?? (dashAuthCtx?.isDemo ? DEMO_ORG_ID : null);
      const telemetryOrg = telemetryOrgId ? gatewayOrgs.get(telemetryOrgId) : undefined;
      if (telemetryOrg) {
        const telemetryAgent = callerAgentId ? telemetryOrg.agents.find((a) => a.id === callerAgentId) : undefined;
        recordOrgAuthFailure(telemetryOrg, {
          agentId: telemetryAgent?.id,
          agentName: telemetryAgent?.name ?? (callerService ? `service:${callerService.id}` : undefined),
          clientIp: req.ip || 'unknown',
          code: sigCheck.code,
          reason: sigCheck.error,
          createdAtMs: now,
        });
        if (
          sigCheck.code === 'CAPABILITY_PARAMS_MISMATCH' ||
          sigCheck.code === 'CAPABILITY_AUDIENCE_MISMATCH' ||
          sigCheck.code === 'CAPABILITY_SCOPE_MISMATCH' ||
          sigCheck.code === 'INVALID_CAPABILITY_SIGNATURE' ||
          sigCheck.code === 'CAPABILITY_KEY_REVOKED' ||
          sigCheck.code === 'CAPABILITY_EXPIRED'
        ) {
          await runTelemetryCorrelation({
            ctx: telemetryOrg,
            allowAutoResponse: true,
            appendAuditLog: (entry) => appendGatewayAuditLog(telemetryOrg, entry),
            notifyOperators: (eventType, summary) => {
              enqueueWebhookDlqIfConfigured(telemetryOrg, eventType, summary);
              return { queued: 1 };
            },
            nowMs: now,
          });
        }
        scheduleRuntimePersist();
      }
      return res.status(sigCheck.status).json({ valid: false, code: sigCheck.code, error: sigCheck.error });
    }

    const { claims, kid } = sigCheck;
    if (dashAuthCtx?.isDemo && claims.orgId !== DEMO_ORG_ID) {
      return res.status(403).json({ valid: false, code: 'TENANT_MISMATCH', error: 'Demo mode restricted to sandbox organization.' });
    }

    const orgState = gatewayOrgs.get(claims.orgId);
    if (!orgState) {
      return res.status(404).json({ valid: false, code: 'ORG_NOT_FOUND', error: 'Organization not active.' });
    }
    if (callerService && !serviceSupportsAudience(callerService, claims.aud)) {
      recordOrgAuthFailure(orgState, {
        agentId: claims.agentId,
        agentName: orgState.agents.find((a) => a.id === claims.agentId)?.name,
        clientIp: req.ip || 'unknown',
        code: 'SERVICE_AUDIENCE_DENIED',
        reason: `Service identity "${callerService.name}" is not allowed to verify capabilities for audience "${claims.aud}".`,
        createdAtMs: now,
      });
      await appendGatewayAuditLog(orgState, {
        actorUid: callerService.id,
        actorEmail: `${callerService.id}@service.sentinel.local`,
        action: 'SERVICE_AUDIENCE_DENIED',
        targetType: 'agent',
        targetId: claims.jti,
        severity: 'HIGH',
        summary: `Rejected service "${callerService.name}" verifying aud=${claims.aud} (allowed: ${callerService.allowedAudiences.join(', ')})`,
        executionId: claims.execId,
      });
      return res.status(403).json({
        valid: false,
        code: 'SERVICE_AUDIENCE_DENIED',
        error: `Service identity "${callerService.name}" is not authorized for audience "${claims.aud}".`,
      });
    }
    if (dashAuthCtx) {
      const role = getOrgMemberRole(orgState, dashAuthCtx.uid);
      if (!dashAuthCtx.isDemo && role === null) {
        return res.status(403).json({ valid: false, code: 'TENANT_MISMATCH', error: 'Cross-tenant capability check denied.' });
      }
      if (!roleHasPrivilege(role, 'operator')) {
        return res.status(403).json({
          valid: false,
          code: 'RBAC_DENIED',
          error: 'RBAC denied: operator or admin role required to verify or consume capability tokens.',
        });
      }
    }

    const actorUid = callerService?.id ?? callerAgentId ?? dashAuthCtx?.uid ?? claims.agentId;
    const actorEmail = callerService
      ? `${callerService.id}@service.sentinel.local`
      : callerAgentId
        ? `${claims.agentId}@agent.sentinel.local`
        : dashAuthCtx?.email ?? 'pep@sentinel.local';
    const recordVerificationFailure = async (code: string, reason: string) => {
      const execRec = orgState.executions.get(claims.execId);
      if (execRec && execRec.capabilityJti === claims.jti) {
        execRec.capabilityVerificationResult = 'rejected';
        execRec.pipelineTrace?.push({
          stage: 'CAPABILITY_VERIFIED',
          status: 'FAILED',
          atMs: now,
          detail: `${code}: ${reason}`,
        });
      }
      const targetAgent = orgState.agents.find((a) => a.id === claims.agentId);
      recordOrgAuthFailure(orgState, {
        agentId: claims.agentId,
        agentName: targetAgent?.name ?? claims.agentId,
        clientIp: req.ip || 'unknown',
        code,
        reason,
        createdAtMs: now,
      });
      await appendGatewayAuditLog(orgState, {
        actorUid,
        actorEmail,
        action: code === 'CAPABILITY_REPLAY_DETECTED' ? 'CAPABILITY_REPLAY_REJECTED' : 'CAPABILITY_VERIFICATION_DENIED',
        targetType: 'agent',
        targetId: claims.jti,
        severity: 'HIGH',
        summary: `Rejected capability jti=${claims.jti} (${code}): ${reason}`.slice(0, 390),
        policyVersion: claims.policyVersion,
        executionId: claims.execId,
        requestDigest: claims.requestDigest,
        executionReceipt: claims.receipt,
      });
      await runTelemetryCorrelation({
        ctx: orgState,
        allowAutoResponse: true,
        appendAuditLog: (entry) => appendGatewayAuditLog(orgState, entry),
        notifyOperators: (eventType, summary) => {
          enqueueWebhookDlqIfConfigured(orgState, eventType, summary);
          return { queued: 1 };
        },
        nowMs: now,
      });
      scheduleRuntimePersist();
    };

    const agent = orgState.agents.find((a) => a.id === claims.agentId);
    if (!agent || agent.keyRevoked || agent.status !== 'ACTIVE') {
      await recordVerificationFailure('AGENT_NOT_ACTIVE', 'Issuing agent is revoked, paused, or blocked.');
      return res.status(403).json({
        valid: false,
        code: 'AGENT_NOT_ACTIVE',
        error: 'Issuing agent is revoked, paused, or blocked; capability invalidated.',
      });
    }
    if (agent.credentialExpiresAtMs && agent.credentialExpiresAtMs > 0 && now > agent.credentialExpiresAtMs) {
      await recordVerificationFailure('CREDENTIAL_EXPIRED', 'Agent credential expired prior to capability verification.');
      return res.status(401).json({
        valid: false,
        code: 'CREDENTIAL_EXPIRED',
        error: 'Agent credential expired prior to capability verification.',
      });
    }
    const capScopeCheck = checkAgentCapabilityScope(agent, {
      actionCategory: claims.actionCategory,
      toolName: claims.toolName,
      targetResource: claims.targetResource,
      nowMs: now,
    });
    if (!capScopeCheck.ok) {
      await recordVerificationFailure(capScopeCheck.code, capScopeCheck.reason);
      return res.status(403).json({
        valid: false,
        code: capScopeCheck.code,
        error: capScopeCheck.reason,
      });
    }

    const exec = orgState.executions.get(claims.execId);
    const consume = req.body?.consume !== false;

    if (exec && exec.expiresAtMs > 0 && now > exec.expiresAtMs) {
      await recordVerificationFailure('CAPABILITY_EXPIRED', 'Execution window expired.');
      return res.status(401).json({ valid: false, code: 'CAPABILITY_EXPIRED', error: 'Execution window expired.' });
    }

    // Check individual JTI revocation status first (fail closed if revocation storage unavailable)
    const revocationLookup = await capabilityConsumptionStore.isCapabilityRevoked(claims.orgId, claims.jti);
    if (!revocationLookup.ok) {
      if (exec) exec.capabilityConsumptionResult = 'storage_error';
      await recordVerificationFailure(revocationLookup.code, revocationLookup.error);
      return res.status(revocationLookup.status).json({
        valid: false,
        code: revocationLookup.code,
        error: revocationLookup.error,
      });
    }
    if (revocationLookup.revoked) {
      if (exec && exec.capabilityJti === claims.jti) {
        exec.capabilityRevokedAtMs = exec.capabilityRevokedAtMs ?? revocationLookup.record?.revokedAtMs ?? now;
        exec.capabilityRevokedReason = exec.capabilityRevokedReason ?? revocationLookup.record?.reason;
        exec.capabilityConsumptionResult = 'revoked';
      }
      await recordVerificationFailure(
        'CAPABILITY_REVOKED',
        `Capability token jti="${claims.jti}" has been revoked (${revocationLookup.record?.reason || 'revoked'}).`
      );
      return res.status(401).json({
        valid: false,
        code: 'CAPABILITY_REVOKED',
        error: `Capability token jti="${claims.jti}" was revoked (${revocationLookup.record?.reason || 'revoked'}).`,
        revokedAtMs: revocationLookup.record?.revokedAtMs,
      });
    }

    // Check durable replay store + execution flag before execution-state check so replay ALWAYS surfaces 409 CAPABILITY_REPLAY_DETECTED
    if (consume) {
      const existingClaim = await capabilityConsumptionStore.getClaim(claims.orgId, claims.jti);
      if ((exec && exec.capabilityJti === claims.jti && exec.capabilityConsumedAtMs) || existingClaim) {
        if (exec) exec.capabilityConsumptionResult = 'replayed';
        await recordVerificationFailure('CAPABILITY_REPLAY_DETECTED', 'Single-use capability token has already been consumed.');
        return res.status(409).json({
          valid: false,
          code: 'CAPABILITY_REPLAY_DETECTED',
          error: 'Single-use capability token has already been consumed.',
        });
      }
    }

    if (!exec || exec.state !== 'EXECUTING' || exec.capabilityJti !== claims.jti) {
      await recordVerificationFailure(
        'CAPABILITY_STATE_INVALID',
        `Execution is in state "${exec?.state ?? 'missing'}"; capability is no longer active.`
      );
      return res.status(409).json({
        valid: false,
        code: 'CAPABILITY_STATE_INVALID',
        error: `Execution is in state "${exec?.state ?? 'missing'}"; capability is no longer active.`,
      });
    }

    const capDriftResult = evaluateLiveExecutionPolicyDrift(
      orgState,
      agent,
      {
        actionCategory: exec.actionCategory,
        toolName: exec.toolName,
        targetResource: exec.targetResource,
        resourceOwnerOrgId: exec.resourceOwnerOrgId,
        requestedPermissions: exec.requestedPermissions,
        sourceIp: req.ip || undefined,
        payloadSummary: exec.payloadSummary,
        estimatedCostUsd: exec.estimatedCostUsd ?? 0,
        matchedPolicyId: exec.matchedPolicyId,
        policyVersion: exec.policyVersion,
        approvalId: exec.approvalId,
      },
      now
    );
    if (!capDriftResult.ok) {
      await recordVerificationFailure('POLICY_DRIFT_REAUTH_REQUIRED', capDriftResult.error);
      return res.status(409).json({
        valid: false,
        code: 'POLICY_DRIFT_REAUTH_REQUIRED',
        error: capDriftResult.error,
      });
    }

    // Perform kernel-atomic single-use claim ONLY after all cryptographic, scope, param, and policy checks pass
    if (consume) {
      const claimRes = await capabilityConsumptionStore.claimSingleUse({
        jti: claims.jti,
        orgId: claims.orgId,
        execId: claims.execId,
        agentId: claims.agentId,
        audience: claims.aud,
        requestDigest: claims.requestDigest,
        expiresAtMs: claims.expiresAtMs,
        nowMs: now,
      });
      if (!claimRes.ok) {
        if (claimRes.code === 'CAPABILITY_REPLAY_DETECTED') {
          exec.capabilityConsumptionResult = 'replayed';
          await recordVerificationFailure('CAPABILITY_REPLAY_DETECTED', claimRes.error);
        } else if (claimRes.code === 'CAPABILITY_STORAGE_UNAVAILABLE') {
          exec.capabilityConsumptionResult = 'storage_error';
          await recordVerificationFailure('CAPABILITY_STORAGE_UNAVAILABLE', claimRes.error);
        }
        return res.status(claimRes.status).json({
          valid: false,
          code: claimRes.code,
          error: claimRes.error,
        });
      }

      exec.capabilityVerifiedAtMs = now;
      exec.capabilityConsumedAtMs = claimRes.record.consumedAtMs;
      exec.capabilityVerificationResult = 'verified';
      exec.capabilityConsumptionResult = 'consumed';
      exec.updatedAtMs = now;
      exec.pipelineTrace?.push(
        {
          stage: 'CAPABILITY_VERIFIED',
          status: 'PASSED',
          atMs: now,
          detail: `Ed25519 signature (kid=${kid}), audience=${claims.aud}, and parameter digest verified`,
        },
        {
          stage: 'CAPABILITY_CONSUMED',
          status: 'PASSED',
          atMs: claimRes.record.consumedAtMs,
          detail: `Single-use capability jti=${claims.jti} atomically consumed (${capabilityConsumptionStore.metadata.backend})`,
        }
      );
      exec.stateHistory.push(
        { state: 'VERIFIED', atMs: now, note: `Capability jti=${claims.jti} signature and digest verified` },
        { state: 'CONSUMED', atMs: claimRes.record.consumedAtMs, note: `Single-use capability jti=${claims.jti} consumed` }
      );

      await appendGatewayAuditLog(orgState, {
        actorUid,
        actorEmail,
        action: 'CAPABILITY_VERIFIED_AND_CONSUMED',
        targetType: 'agent',
        targetId: claims.jti,
        severity: exec.riskLevel,
        summary: `Verified kid=${kid} (aud=${claims.aud}) & atomically consumed single-use capability jti=${claims.jti} for ${exec.toolName} on ${exec.targetResource}`,
        correlationId: exec.correlationId,
        policyVersion: claims.policyVersion,
        executionId: exec.id,
        requestDigest: claims.requestDigest,
        executionReceipt: claims.receipt,
      });
      persistRuntimeSnapshotSync();
    } else {
      exec.capabilityVerifiedAtMs = now;
      exec.capabilityVerificationResult = 'verified';
      exec.pipelineTrace?.push({
        stage: 'CAPABILITY_VERIFIED',
        status: 'PASSED',
        atMs: now,
        detail: `Dry cryptographic verification passed (consume=false, kid=${kid})`,
      });
      exec.stateHistory.push({
        state: 'VERIFIED',
        atMs: now,
        note: `Capability jti=${claims.jti} verified (consume=false)`,
      });
      await appendGatewayAuditLog(orgState, {
        actorUid,
        actorEmail,
        action: 'CAPABILITY_VERIFIED',
        targetType: 'agent',
        targetId: claims.jti,
        severity: 'LOW',
        summary: `Verified capability jti=${claims.jti} (consume=false) for ${exec.toolName}`,
        correlationId: exec.correlationId,
        policyVersion: claims.policyVersion,
        executionId: exec.id,
        requestDigest: claims.requestDigest,
        executionReceipt: claims.receipt,
      });
    }

    return res.json({
      valid: true,
      consumed: consume,
      keyId: kid,
      audience: claims.aud,
      operationParamsDigest: claims.operationParamsDigest,
      ...(callerService ? { serviceIdentityId: callerService.id } : {}),
      claims,
      executionId: exec.id,
      policyVersion: claims.policyVersion,
      requestDigest: claims.requestDigest,
    });
  });

  app.post('/api/v1/gateway/executions/:executionId/complete', async (req, res) => {
    const rawBody = (req as express.Request & { rawBody?: string }).rawBody ?? '';
    const auth = authenticateAgentRequest(req, rawBody);
    if (!auth.ok) return res.status(auth.status).json({ code: auth.code, error: auth.error });

    const now = Date.now();
    if (auth.agent.keyRevoked || auth.agent.status !== 'ACTIVE') {
      return res.status(403).json({
        code: 'AGENT_NOT_ACTIVE',
        error: `Agent is ${auth.agent.keyRevoked ? 'REVOKED' : auth.agent.status}; execution completion rejected.`,
      });
    }
    if (auth.agent.credentialExpiresAtMs && auth.agent.credentialExpiresAtMs > 0 && now > auth.agent.credentialExpiresAtMs) {
      return res.status(401).json({
        code: 'CREDENTIAL_EXPIRED',
        error: 'Agent credential expired prior to execution completion.',
      });
    }

    const exec = auth.org.executions.get(req.params.executionId);
    if (!exec) return res.status(404).json({ code: 'NOT_FOUND', error: 'Execution record not found.' });
    if (exec.agentId !== auth.agent.id) {
      return res.status(403).json({ code: 'AGENT_MISMATCH', error: 'Execution belongs to another agent.' });
    }
    if (exec.expiresAtMs > 0 && now > exec.expiresAtMs) {
      return res.status(409).json({ code: 'EXECUTION_EXPIRED', error: 'Execution window expired prior to completion.' });
    }

    const nextState = req.body?.status === 'FAILED' ? 'FAILED' : 'COMPLETED';
    if (!canTransitionExecutionState(exec.state, nextState)) {
      return res.status(409).json({
        code: 'INVALID_LIFECYCLE_STATE',
        error: `Cannot transition execution from "${exec.state}" to "${nextState}".`,
      });
    }
    if (nextState === 'COMPLETED' && !exec.capabilityJti) {
      return res.status(403).json({
        code: 'MISSING_CAPABILITY_BINDING',
        error: 'Cannot complete execution without a minted start capability binding.',
      });
    }

    exec.state = nextState;
    exec.updatedAtMs = now;
    exec.resourceExecutionOutcome = nextState === 'COMPLETED' ? 'completed' : 'failed';
    if (typeof req.body?.resultSummary === 'string') {
      exec.resultSummary = redactSensitiveData(req.body.resultSummary.slice(0, 400));
    }
    if (typeof req.body?.errorMessage === 'string') {
      exec.errorMessage = redactSensitiveData(req.body.errorMessage.slice(0, 400));
    }
    const resultDigest = await computeCanonicalSha256({
      execId: exec.id,
      status: nextState,
      resultSummary: exec.resultSummary || '',
      errorMessage: exec.errorMessage || '',
      receipt: exec.executionReceipt || '',
    });
    exec.resultDigest = resultDigest;

    if (nextState === 'FAILED') {
      auth.agent.failedRequests = (auth.agent.failedRequests ?? 0) + 1;
    }

    const capabilityStateDetail = exec.capabilityConsumedAtMs ? 'capability_consumed' : 'capability_unconsumed';
    const auditRecord = await appendGatewayAuditLog(auth.org, {
      actorUid: auth.agent.id,
      actorEmail: `${auth.agent.identityCode}@agent.sentinel.local`,
      action: nextState === 'COMPLETED' ? 'RESOURCE_OPERATION_COMPLETED' : 'RESOURCE_OPERATION_FAILED',
      targetType: 'agent',
      targetId: exec.id,
      severity: nextState === 'COMPLETED' ? exec.riskLevel : 'HIGH',
      summary: `${exec.toolName} on ${exec.targetResource} -> outcome=${nextState} (${capabilityStateDetail}, receipt=${exec.executionReceipt || 'none'})`,
      correlationId: exec.correlationId,
      policyVersion: exec.policyVersion ?? 1,
      executionId: exec.id,
      requestDigest: exec.requestDigest,
      resultDigest,
      executionReceipt: exec.executionReceipt,
    });

    exec.pipelineTrace?.push(
      {
        stage: 'RESOURCE_OPERATION_EXECUTED',
        status: nextState === 'COMPLETED' ? 'PASSED' : 'FAILED',
        atMs: now,
        detail: `Resource outcome=${nextState} (${capabilityStateDetail})`,
      },
      {
        stage: 'RESULT_VERIFICATION',
        status: nextState === 'COMPLETED' ? 'PASSED' : 'FAILED',
        atMs: now,
        detail: `Result digest ${resultDigest.slice(0, 12)}`,
      },
      {
        stage: 'AUDIT_COMMIT',
        status: 'PASSED',
        atMs: now,
        detail: `Audit chain head ${auditRecord.entryHash?.slice(0, 12)}`,
      }
    );
    exec.stateHistory.push({
      state: nextState,
      atMs: now,
      note: nextState === 'COMPLETED' ? exec.resultSummary || 'Completed' : exec.errorMessage || 'Failed',
    });
    scheduleRuntimePersist();

    return res.json({
      execution: sanitizeExecutionForApi(exec, now),
      auditEntryHash: auditRecord.entryHash,
      resultDigest,
    });
  });

  app.post('/api/v1/gateway/executions/:executionId/cancel', async (req, res) => {
    const rawBody = (req as express.Request & { rawBody?: string }).rawBody ?? '';
    const hasAgentKey = Boolean(
      req.header('x-sentinel-api-key') ||
        req.header('x-sentinel-key') ||
        req.header('authorization')?.startsWith('Bearer snt_')
    );
    let orgState: GatewayOrgState | null = null;
    let agentCallerId: string | null = null;
    let actorUid = 'operator';
    let actorEmail = 'operator@sentinel.local';

    if (hasAgentKey) {
      const auth = authenticateAgentRequest(req, rawBody);
      if (!auth.ok) return res.status(auth.status).json({ code: auth.code, error: auth.error });
      orgState = auth.org;
      agentCallerId = auth.agent.id;
      actorUid = auth.agent.id;
      actorEmail = `${auth.agent.identityCode}@agent.sentinel.local`;
    } else {
      const dashAuth = await authorizeDashboardRequest(req);
      if (!dashAuth.ok) return res.status(dashAuth.status).json({ error: dashAuth.error });
      const orgId = typeof req.body?.orgId === 'string' ? req.body.orgId : DEMO_ORG_ID;
      const orgCheck = resolveDashboardOrg(dashAuth, orgId, 'operator');
      if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });
      orgState = orgCheck.orgState;
      actorUid = dashAuth.uid;
      actorEmail = dashAuth.email;
    }

    const exec = orgState.executions.get(req.params.executionId);
    if (!exec) return res.status(404).json({ error: 'Execution not found.' });
    if (agentCallerId && exec.agentId !== agentCallerId) {
      return res.status(403).json({ code: 'AGENT_MISMATCH', error: 'Execution belongs to another agent.' });
    }
    if (!canTransitionExecutionState(exec.state, 'CANCELLED')) {
      return res.status(409).json({
        code: 'INVALID_LIFECYCLE_STATE',
        error: `Cannot cancel execution from terminal state "${exec.state}".`,
      });
    }

    const now = Date.now();
    const cancelReason = redactSensitiveData(
      String(req.body?.reason || 'Cancelled execution and invalidated capability.').slice(0, 200)
    );
    let capabilityRevoked = false;

    if (exec.capabilityJti) {
      const revokeRes = await capabilityConsumptionStore.revokeCapability({
        jti: exec.capabilityJti,
        orgId: exec.orgId,
        execId: exec.id,
        agentId: exec.agentId,
        reason: cancelReason,
        revokedBy: actorEmail,
        expiresAtMs: exec.expiresAtMs,
        nowMs: now,
      });
      if (!revokeRes.ok) {
        return res.status(revokeRes.status).json({
          code: revokeRes.code,
          error: revokeRes.error,
        });
      }
      exec.capabilityRevokedAtMs = revokeRes.record.revokedAtMs;
      exec.capabilityRevokedReason = revokeRes.record.reason;
      exec.capabilityConsumptionResult = 'revoked';
      capabilityRevoked = true;
    }

    exec.state = 'CANCELLED';
    exec.updatedAtMs = now;
    exec.reason = cancelReason;
    exec.stateHistory.push({ state: 'CANCELLED', atMs: now, note: cancelReason });
    if (exec.approvalId) {
      const apr = orgState.approvals.get(exec.approvalId);
      if (apr && apr.status === 'pending') {
        orgState.approvals.set(apr.id, {
          ...apr,
          status: 'rejected',
          executionOutcome: 'denied',
          decisionNote: exec.reason,
          updatedAtMs: now,
        });
      }
    }

    await appendGatewayAuditLog(orgState, {
      actorUid,
      actorEmail,
      action: capabilityRevoked ? 'EXECUTION_CANCELLED_AND_CAPABILITY_REVOKED' : 'EXECUTION_CANCELLED',
      targetType: 'agent',
      targetId: exec.capabilityJti ?? exec.id,
      severity: capabilityRevoked ? 'HIGH' : 'MEDIUM',
      summary: `Cancelled execution ${exec.id} (${exec.toolName} on ${exec.targetResource})${
        exec.capabilityJti ? ` and revoked capability jti=${exec.capabilityJti}` : ''
      }. Reason: ${cancelReason}`,
      correlationId: exec.correlationId,
      policyVersion: exec.policyVersion ?? 1,
      executionId: exec.id,
      requestDigest: exec.requestDigest,
    });
    persistRuntimeSnapshotSync();
    return res.json({
      cancelled: true,
      capabilityRevoked,
      execution: sanitizeExecutionForApi(exec, now),
    });
  });

  // Explicit individual capability JTI revocation endpoint (operator+ OR issuing agent)
  app.post('/api/v1/gateway/capabilities/:jti/revoke', async (req, res) => {
    const rawBody = (req as express.Request & { rawBody?: string }).rawBody ?? '';
    const hasAgentKey = Boolean(
      req.header('x-sentinel-api-key') ||
        req.header('x-sentinel-key') ||
        req.header('authorization')?.startsWith('Bearer snt_')
    );
    let orgState: GatewayOrgState | null = null;
    let agentCallerId: string | null = null;
    let actorUid = 'operator';
    let actorEmail = 'operator@sentinel.local';

    if (hasAgentKey) {
      const auth = authenticateAgentRequest(req, rawBody);
      if (!auth.ok) return res.status(auth.status).json({ code: auth.code, error: auth.error });
      orgState = auth.org;
      agentCallerId = auth.agent.id;
      actorUid = auth.agent.id;
      actorEmail = `${auth.agent.identityCode}@agent.sentinel.local`;
    } else {
      const dashAuth = await authorizeDashboardRequest(req);
      if (!dashAuth.ok) return res.status(dashAuth.status).json({ error: dashAuth.error });
      const orgId = typeof req.body?.orgId === 'string' && req.body.orgId.trim() ? req.body.orgId.trim() : DEMO_ORG_ID;
      const orgCheck = resolveDashboardOrg(dashAuth, orgId, 'operator');
      if (!orgCheck.ok) return res.status(orgCheck.status).json({ code: 'RBAC_OR_TENANT_DENIED', error: orgCheck.error });
      orgState = orgCheck.orgState;
      actorUid = dashAuth.uid;
      actorEmail = dashAuth.email;
    }

    const jti = String(req.params.jti || '').trim();
    if (!jti || jti.length > 128) {
      return res.status(400).json({ code: 'INVALID_JTI', error: 'A valid capability jti is required.' });
    }

    let matchedExec: ProtectedExecutionRecord | undefined;
    for (const exec of orgState.executions.values()) {
      if (exec.capabilityJti === jti) {
        matchedExec = exec;
        break;
      }
    }
    if (agentCallerId && matchedExec && matchedExec.agentId !== agentCallerId) {
      return res.status(403).json({
        code: 'CROSS_AGENT_DENIED',
        error: 'Agent credentials can only revoke capabilities issued to that agent.',
      });
    }

    const now = Date.now();
    const reason = redactSensitiveData(String(req.body?.reason || 'operator_capability_revoked').slice(0, 200));
    const revokeRes = await capabilityConsumptionStore.revokeCapability({
      jti,
      orgId: orgState.organization.id,
      execId: matchedExec?.id,
      agentId: matchedExec?.agentId ?? agentCallerId ?? undefined,
      reason,
      revokedBy: actorEmail,
      expiresAtMs: matchedExec?.expiresAtMs,
      nowMs: now,
    });
    if (!revokeRes.ok) {
      return res.status(revokeRes.status).json({ code: revokeRes.code, error: revokeRes.error });
    }

    if (matchedExec) {
      matchedExec.capabilityRevokedAtMs = revokeRes.record.revokedAtMs;
      matchedExec.capabilityRevokedReason = reason;
      matchedExec.capabilityConsumptionResult = 'revoked';
      if (canTransitionExecutionState(matchedExec.state, 'REVOKED')) {
        matchedExec.state = 'REVOKED';
        matchedExec.reason = `Capability revoked: ${reason}`;
        matchedExec.stateHistory.push({ state: 'REVOKED', atMs: now, note: `Capability jti=${jti} revoked` });
      }
      matchedExec.updatedAtMs = now;
    }

    await appendGatewayAuditLog(orgState, {
      actorUid,
      actorEmail,
      action: 'CAPABILITY_JTI_REVOKED',
      targetType: 'agent',
      targetId: jti,
      severity: 'HIGH',
      summary: `Revoked capability jti=${jti}${matchedExec ? ` (execution=${matchedExec.id})` : ''}: ${reason}`,
      correlationId: matchedExec?.correlationId,
      policyVersion: matchedExec?.policyVersion ?? 1,
      executionId: matchedExec?.id,
      requestDigest: matchedExec?.requestDigest,
    });
    persistRuntimeSnapshotSync();

    return res.json({
      revoked: true,
      alreadyRevoked: revokeRes.alreadyRevoked,
      revocation: revokeRes.record,
      execution: matchedExec ? sanitizeExecutionForApi(matchedExec, now) : null,
    });
  });

  // List revoked capability JTIs (dashboard viewer+, service identity, or agent self-scoped)
  app.get('/api/v1/gateway/revocations', async (req, res) => {
    const rawBody = (req as express.Request & { rawBody?: string }).rawBody ?? '';
    const rawServiceKey =
      req.header('x-sentinel-service-key') ||
      (req.header('authorization')?.startsWith('Bearer snt_srv_')
        ? req.header('authorization')!.slice('Bearer '.length).trim()
        : '');
    const hasAgentKey = Boolean(
      !rawServiceKey &&
        (req.header('x-sentinel-api-key') ||
          req.header('x-sentinel-key') ||
          req.header('authorization')?.startsWith('Bearer snt_'))
    );

    let orgId = DEMO_ORG_ID;
    let callerAgentId: string | null = null;
    if (rawServiceKey) {
      const svcAuth = authenticateServiceKeyAcrossOrgs(gatewayOrgs.values(), rawServiceKey);
      if (!svcAuth.ok) return res.status(svcAuth.status).json({ code: svcAuth.code, error: svcAuth.error });
      orgId = svcAuth.org.organization.id;
    } else if (hasAgentKey) {
      const auth = authenticateAgentRequest(req, rawBody);
      if (!auth.ok) return res.status(auth.status).json({ code: auth.code, error: auth.error });
      orgId = auth.org.organization.id;
      callerAgentId = auth.agent.id;
    } else {
      const dashAuth = await authorizeDashboardRequest(req);
      if (!dashAuth.ok) return res.status(dashAuth.status).json({ code: 'UNAUTHORIZED', error: dashAuth.error });
      orgId = typeof req.query.orgId === 'string' && req.query.orgId.trim() ? req.query.orgId.trim() : DEMO_ORG_ID;
      const orgCheck = resolveDashboardOrg(dashAuth, orgId, 'viewer');
      if (!orgCheck.ok) return res.status(orgCheck.status).json({ code: 'RBAC_OR_TENANT_DENIED', error: orgCheck.error });
    }

    const records = await capabilityConsumptionStore.listRevokedCapabilities(orgId);
    const filtered = callerAgentId
      ? records.filter((r) => !r.agentId || r.agentId === callerAgentId)
      : records;
    return res.json({
      orgId,
      total: filtered.length,
      revocations: filtered,
    });
  });

  // Attack-Path & Blast-Radius Graph Endpoint
  app.get('/api/v1/security/attack-paths', async (req, res) => {
    const dashAuth = await authorizeDashboardRequest(req);
    if (!dashAuth.ok) return res.status(dashAuth.status).json({ error: dashAuth.error });

    const orgId = typeof req.query.orgId === 'string' ? req.query.orgId : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(dashAuth, orgId, 'viewer');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });
    const { orgState } = orgCheck;

    const analysis = analyzeAttackPaths({
      agents: orgState.agents,
      policies: orgState.policies,
      events: orgState.events,
    });
    return res.json({ analysis });
  });

  // Cryptographic Execution Evidence Bundle Endpoint (dashboard viewer+, service identity, OR agent self-scoped)
  app.get('/api/v1/audit/evidence/:executionId', async (req, res) => {
    const rawBody = (req as express.Request & { rawBody?: string }).rawBody ?? '';
    const rawServiceKey =
      req.header('x-sentinel-service-key') ||
      (req.header('authorization')?.startsWith('Bearer snt_srv_')
        ? req.header('authorization')!.slice('Bearer '.length).trim()
        : '');
    const hasAgentKey = Boolean(
      !rawServiceKey &&
        (req.header('x-sentinel-api-key') ||
          req.header('x-sentinel-key') ||
          req.header('authorization')?.startsWith('Bearer snt_'))
    );

    let orgState: GatewayOrgState;
    let callerAgentId: string | null = null;
    let callerService: ServiceIdentityRecord | null = null;

    if (rawServiceKey) {
      const svcAuth = authenticateServiceKeyAcrossOrgs(gatewayOrgs.values(), rawServiceKey);
      if (!svcAuth.ok) return res.status(svcAuth.status).json({ code: svcAuth.code, error: svcAuth.error });
      orgState = svcAuth.org;
      callerService = svcAuth.service;
    } else if (hasAgentKey) {
      const auth = authenticateAgentRequest(req, rawBody);
      if (!auth.ok) return res.status(auth.status).json({ code: auth.code, error: auth.error });
      orgState = auth.org;
      callerAgentId = auth.agent.id;
    } else {
      const dashAuth = await authorizeDashboardRequest(req);
      if (!dashAuth.ok) return res.status(dashAuth.status).json({ code: 'UNAUTHORIZED', error: dashAuth.error });

      const orgId = typeof req.query.orgId === 'string' ? req.query.orgId : DEMO_ORG_ID;
      const orgCheck = resolveDashboardOrg(dashAuth, orgId, 'viewer');
      if (!orgCheck.ok) return res.status(orgCheck.status).json({ code: 'RBAC_OR_TENANT_DENIED', error: orgCheck.error });
      orgState = orgCheck.orgState;
    }

    const exec = orgState.executions.get(req.params.executionId);
    if (!exec) return res.status(404).json({ code: 'NOT_FOUND', error: 'Execution record not found.' });
    if (callerAgentId && exec.agentId !== callerAgentId) {
      return res.status(403).json({ code: 'CROSS_AGENT_DENIED', error: 'Execution belongs to another agent.' });
    }
    if (callerService && !serviceSupportsAudience(callerService, exec.audience || DEFAULT_CAPABILITY_AUDIENCE)) {
      return res.status(403).json({ code: 'SERVICE_AUDIENCE_DENIED', error: 'Service identity not scoped to execution audience.' });
    }

    const linkedApproval = exec.approvalId ? orgState.approvals.get(exec.approvalId) ?? null : null;
    const executionAuditEvents = orgState.auditLogs.filter(
      (l) => l.executionId === exec.id || l.targetId === exec.id || (exec.capabilityJti && l.targetId === exec.capabilityJti)
    );
    const linkedAuditLog = executionAuditEvents[0] ?? null;
    const chainVerification = await verifyAuditLogsWithMac(orgState.auditLogs);
    const revokeLookup = exec.capabilityJti
      ? await capabilityConsumptionStore.isCapabilityRevoked(exec.orgId, exec.capabilityJti)
      : null;
    const anchorReceipt = infrastructureRegistry.auditAnchor.generateReceipt({
      orgId: exec.orgId,
      executionId: exec.id,
      headHash: chainVerification.headHash,
      chainLength: chainVerification.checkedCount,
      requestDigest: exec.requestDigest ?? '',
      resultDigest: exec.resultDigest ?? null,
      capabilityJti: exec.capabilityJti ?? null,
    });

    return res.json({
      evidence: {
        executionId: exec.id,
        orgId: exec.orgId,
        agentId: exec.agentId,
        audience: exec.audience ?? DEFAULT_CAPABILITY_AUDIENCE,
        toolName: exec.toolName,
        targetResource: exec.targetResource,
        operationParamsDigest: exec.operationParamsDigest ?? null,
        delegatedBy: exec.delegatedBy ?? null,
        delegationScope: exec.delegationScope ?? null,
        requestDigest: exec.requestDigest ?? null,
        resultDigest: exec.resultDigest ?? null,
        policyVersion: exec.policyVersion ?? 1,
        matchedPolicyId: exec.matchedPolicyId ?? null,
        approvalReference: linkedApproval?.id ?? null,
        executionReceipt: exec.executionReceipt ?? null,
        capabilityJti: exec.capabilityJti ?? null,
        capabilityKeyId: exec.capabilityKeyId ?? null,
        capabilityVerificationResult: exec.capabilityVerificationResult ?? null,
        capabilityVerifiedAtMs: exec.capabilityVerifiedAtMs ?? null,
        capabilityConsumptionResult: exec.capabilityConsumptionResult ?? 'unconsumed',
        capabilityConsumedAtMs: exec.capabilityConsumedAtMs ?? null,
        resourceExecutionOutcome: exec.resourceExecutionOutcome ?? 'not_executed',
        capabilityRevoked: revokeLookup?.ok ? revokeLookup.revoked : Boolean(exec.capabilityRevokedAtMs),
        capabilityRevokedAtMs:
          revokeLookup?.ok && revokeLookup.revoked
            ? revokeLookup.record?.revokedAtMs ?? exec.capabilityRevokedAtMs ?? null
            : exec.capabilityRevokedAtMs ?? null,
        capabilityRevokedReason:
          revokeLookup?.ok && revokeLookup.revoked
            ? revokeLookup.record?.reason ?? exec.capabilityRevokedReason ?? null
            : exec.capabilityRevokedReason ?? null,
        replayProtectionStore: capabilityConsumptionStore.metadata,
        keyProviderStatus: capabilityKeyManager.getStatus(),
        auditAnchorStatus: infrastructureRegistry.auditAnchor.getStatus(),
        anchorReceipt,
        state: exec.state,
        pipelineTrace: exec.pipelineTrace ?? [],
        auditTrail: executionAuditEvents.slice(0, 25),
        auditEntryHash: linkedAuditLog?.entryHash ?? null,
        auditEntryMac: linkedAuditLog?.entryMac ?? null,
        canonicalVersion: linkedAuditLog?.canonicalVersion ?? 2,
        chainVerification,
      },
    });
  });

  // Cryptographic Evidence Bundle Verification Endpoint
  app.post('/api/v1/audit/evidence/verify', async (req, res) => {
    const dashAuth = await authorizeDashboardRequest(req);
    if (!dashAuth.ok) return res.status(dashAuth.status).json({ code: 'UNAUTHORIZED', error: dashAuth.error });

    const suppliedBundle =
      req.body?.evidence && typeof req.body.evidence === 'object'
        ? (req.body.evidence as Record<string, unknown>)
        : null;
    const requestedOrgId =
      typeof req.body?.orgId === 'string' && req.body.orgId.trim()
        ? req.body.orgId.trim()
        : typeof suppliedBundle?.orgId === 'string'
          ? suppliedBundle.orgId
          : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(dashAuth, requestedOrgId, 'viewer');
    if (!orgCheck.ok) {
      return res.status(orgCheck.status).json({ code: 'RBAC_OR_TENANT_DENIED', error: orgCheck.error });
    }
    const { orgState } = orgCheck;

    const executionId =
      typeof req.body?.executionId === 'string' && req.body.executionId.trim()
        ? req.body.executionId.trim()
        : typeof suppliedBundle?.executionId === 'string'
          ? suppliedBundle.executionId
          : '';
    if (!executionId) {
      return res.status(400).json({ code: 'MISSING_EXECUTION_ID', error: 'executionId or evidence bundle is required.' });
    }

    const liveExec = orgState.executions.get(executionId);
    if (!suppliedBundle && !liveExec) {
      return res.status(404).json({ code: 'NOT_FOUND', error: 'Execution record not found for evidence verification.' });
    }

    const requestDigest = String(suppliedBundle?.requestDigest ?? liveExec?.requestDigest ?? '');
    const resultDigest = suppliedBundle?.resultDigest !== undefined
      ? (suppliedBundle.resultDigest ? String(suppliedBundle.resultDigest) : null)
      : (liveExec?.resultDigest ?? null);
    const operationParamsDigest = String(
      suppliedBundle?.operationParamsDigest ?? liveExec?.operationParamsDigest ?? ''
    );
    const capabilityKeyId = suppliedBundle?.capabilityKeyId
      ? String(suppliedBundle.capabilityKeyId)
      : liveExec?.capabilityKeyId ?? null;
    const capabilityJti = suppliedBundle?.capabilityJti
      ? String(suppliedBundle.capabilityJti)
      : liveExec?.capabilityJti ?? null;

    const isHex64 = (v: string | null | undefined) => Boolean(v && /^[0-9a-f]{64}$/i.test(v));
    const requestDigestValid = isHex64(requestDigest);
    const operationParamsDigestValid = !operationParamsDigest || isHex64(operationParamsDigest);

    let resultDigestValid = true;
    if (liveExec && (liveExec.state === 'COMPLETED' || liveExec.state === 'FAILED')) {
      const recomputedResultDigest = await computeCanonicalSha256({
        execId: liveExec.id,
        status: liveExec.state,
        resultSummary: liveExec.resultSummary || `Approved control-plane dispatch (${liveExec.toolName})`,
        errorMessage: liveExec.errorMessage || '',
        receipt: liveExec.executionReceipt || '',
      });
      // Either matches standard complete result digest or approved control-plane dispatch format
      const altApprovedDigest = await computeCanonicalSha256({
        execId: liveExec.id,
        status: 'COMPLETED',
        resultSummary: `Approved control-plane dispatch (${liveExec.toolName})`,
        errorMessage: '',
        receipt: liveExec.executionReceipt || '',
      });
      resultDigestValid =
        Boolean(resultDigest) &&
        (resultDigest === recomputedResultDigest ||
          resultDigest === altApprovedDigest ||
          (!suppliedBundle && isHex64(resultDigest)));
    } else if (resultDigest !== null) {
      resultDigestValid = isHex64(resultDigest);
    }

    const jwks = capabilityKeyManager.getPublicJwks(true);
    const signingKeyRecord = capabilityKeyId
      ? jwks.keys.find((k) => k.kid === capabilityKeyId) ?? null
      : null;
    const signingKeyRecognized = !capabilityKeyId || Boolean(signingKeyRecord);
    const signingKeyNotRevoked = !signingKeyRecord || signingKeyRecord.status !== 'revoked';

    // Note: an execution-filtered auditTrail subset contains non-consecutive prevHash links across org logs;
    // when verifying a live execution, validate the full org chain AND require execution audit records exist in it.
    const fullOrgChain = await verifyAuditLogsWithMac(orgState.auditLogs, true, { requireGenesis: true });
    const effectiveChainVerification = suppliedBundle?.chainVerification && !suppliedBundle?.auditTrail
      ? fullOrgChain
      : suppliedBundle
        ? await (async () => {
            const trail = Array.isArray(suppliedBundle.auditTrail) ? (suppliedBundle.auditTrail as AuditLogRecord[]) : [];
            const orgIdsMatch = trail.every((entry) => entry.orgId === orgState.organization.id);
            const hashesAndMacsOk = await (async () => {
              for (const entry of trail) {
                const expectedHash = await computeAuditEntryHash(
                  entry.prevHash || '0'.repeat(64),
                  {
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
                    canonicalVersion: entry.canonicalVersion,
                    correlationId: entry.correlationId,
                    policyVersion: entry.policyVersion,
                    executionId: entry.executionId,
                    requestDigest: entry.requestDigest,
                    resultDigest: entry.resultDigest,
                    executionReceipt: entry.executionReceipt,
                    createdAtMs: entry.createdAtMs,
                  },
                  entry.canonicalVersion === 2 ? 2 : 1
                );
                if (expectedHash !== entry.entryHash) return false;
                if (entry.entryMac) {
                  const expectedMac = computeAuditRecordMac(entry);
                  if (!timingSafeHexEqual(entry.entryMac.toLowerCase(), expectedMac)) return false;
                }
              }
              return trail.length > 0;
            })();
            return {
              ...fullOrgChain,
              checkedCount: trail.length,
              valid: orgIdsMatch && hashesAndMacsOk && (liveExec ? fullOrgChain.valid : true),
            };
          })()
        : fullOrgChain;

    const anchorToCheck = (suppliedBundle?.anchorReceipt as AuditAnchorReceipt | undefined) ??
      infrastructureRegistry.auditAnchor.generateReceipt({
        orgId: orgState.organization.id,
        executionId,
        headHash: fullOrgChain.headHash,
        chainLength: fullOrgChain.checkedCount,
        requestDigest,
        resultDigest,
        capabilityJti,
      });

    const anchorVerification = infrastructureRegistry.auditAnchor.verifyReceipt(anchorToCheck, {
      orgId: orgState.organization.id,
      executionId,
      headHash: suppliedBundle?.chainVerification && typeof (suppliedBundle.chainVerification as { headHash?: unknown }).headHash === 'string'
        ? String((suppliedBundle.chainVerification as { headHash: string }).headHash)
        : fullOrgChain.headHash,
      requestDigest,
      resultDigest,
      capabilityJti,
    });

    const digestsMatchLive = !liveExec || !suppliedBundle || (
      (!liveExec.requestDigest || requestDigest === liveExec.requestDigest) &&
      (!liveExec.resultDigest || resultDigest === liveExec.resultDigest)
    );

    const valid =
      requestDigestValid &&
      operationParamsDigestValid &&
      resultDigestValid &&
      digestsMatchLive &&
      signingKeyRecognized &&
      effectiveChainVerification.valid &&
      anchorVerification.valid;

    return res.json({
      valid,
      executionId,
      orgId: orgState.organization.id,
      verifiedAtMs: Date.now(),
      checks: {
        requestDigestValid,
        operationParamsDigestValid,
        resultDigestValid,
        digestsMatchLive,
        signingKeyRecognized,
        signingKeyNotRevoked,
        auditChainValid: effectiveChainVerification.valid,
        anchorReceiptValid: anchorVerification.valid,
      },
      chainVerification: effectiveChainVerification,
      anchorVerification,
      keyProviderStatus: capabilityKeyManager.getStatus(),
      auditAnchorStatus: infrastructureRegistry.auditAnchor.getStatus(),
      trustBoundaries: [
        'Hashes and HMAC-SHA256 tags verify integrity within the SENTINEL control plane key domain.',
        infrastructureRegistry.auditAnchor.immutableWormBacked
          ? 'External WORM ledger anchoring is active.'
          : 'External WORM storage is not configured; anchor receipt verifies against control-plane HMAC secret.',
      ],
    });
  });

  // PHASE 5: Policy Simulator (Test draft or existing policies before activation)
  app.post('/api/v1/policies/simulate', async (req, res) => {
    const dashAuth = await authorizeDashboardRequest(req);
    if (!dashAuth.ok) return res.status(dashAuth.status).json({ code: 'UNAUTHORIZED', error: dashAuth.error });

    const orgId = typeof req.body?.orgId === 'string' ? req.body.orgId : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(dashAuth, orgId, 'viewer');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ code: 'RBAC_OR_TENANT_DENIED', error: orgCheck.error });
    const { orgState } = orgCheck;

    const agentId = String(req.body?.agentId || orgState.agents[0]?.id || '');
    const agent = orgState.agents.find((a) => a.id === agentId);
    if (!agent) return res.status(404).json({ code: 'AGENT_NOT_FOUND', error: 'Target agent not found.' });

    const actionCategoryRaw = VALID_CATEGORIES.has(String(req.body?.actionCategory))
      ? String(req.body.actionCategory)
      : 'data_read';
    const policies = Array.isArray(req.body?.policies)
      ? (req.body.policies as PolicyRecord[])
      : orgState.policies;

    if (Array.isArray(req.body?.policies)) {
      for (const p of policies) {
        const utcCheck = validateUtcWindowSpec(p.allowedHoursUtc);
        if (!utcCheck.ok) {
          return res.status(400).json({
            code: 'INVALID_UTC_WINDOW',
            error: `Policy "${p.name || p.id}": ${utcCheck.error}`,
          });
        }
      }
    }

    const simulation = simulatePolicyScenario({
      agent,
      policies,
      orgId: orgState.organization.id,
      baseline: orgState.baselines.get(agent.id),
      actionCategory: actionCategoryRaw as ActionCategory,
      toolName: String(req.body?.toolName || 'custom.tool'),
      targetResource: String(req.body?.targetResource || 'app/resource'),
      resourceOwnerOrgId: typeof req.body?.resourceOwnerOrgId === 'string' ? req.body.resourceOwnerOrgId : undefined,
      requestedPermissions: Array.isArray(req.body?.requestedPermissions)
        ? req.body.requestedPermissions.filter((p: unknown): p is string => typeof p === 'string')
        : undefined,
      context: {
        environment:
          req.body?.environment === 'production' || req.body?.environment === 'staging' || req.body?.environment === 'sandbox'
            ? req.body.environment
            : agent.environment,
        ...(typeof req.body?.sourceIp === 'string' ? { sourceIp: req.body.sourceIp } : {}),
      },
      payloadSummary: String(req.body?.payloadSummary || 'Policy simulation scenario'),
      estimatedCostUsd: Math.max(0, Number(req.body?.estimatedCostUsd) || 0.02),
      nowMs: typeof req.body?.nowMs === 'number' ? req.body.nowMs : Date.now(),
      autoBlockThreshold: orgState.organization.autoBlockThreshold,
    });

    return res.json({ simulation });
  });

  // PHASE 6: Audit Hash Chain & Server MAC Verification Runner
  app.post('/api/v1/audit/verify', async (req, res) => {
    const dashAuth = await authorizeDashboardRequest(req);
    if (!dashAuth.ok) return res.status(dashAuth.status).json({ error: dashAuth.error });

    let logs: AuditLogRecord[];
    if (Array.isArray(req.body?.logs)) {
      logs = req.body.logs as AuditLogRecord[];
      const orgIds = new Set(logs.map((l) => (typeof l?.orgId === 'string' ? l.orgId : '')));
      for (const lid of orgIds) {
        if (!lid) {
          return res.status(400).json({ error: 'All audit log entries must specify a valid orgId.' });
        }
        const orgCheck = resolveDashboardOrg(dashAuth, lid, 'viewer');
        if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });
      }
    } else if (typeof req.body?.orgId === 'string') {
      const orgCheck = resolveDashboardOrg(dashAuth, req.body.orgId, 'viewer');
      if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });
      logs = orgCheck.orgState.auditLogs;
    } else {
      return res.status(400).json({ error: 'Specify orgId or logs array to verify.' });
    }

    const requireMac = req.body?.requireMac !== false;
    const requireGenesis = req.body?.requireGenesis === true;
    const verification = await verifyAuditLogsWithMac(logs, requireMac, { requireGenesis });
    return res.json({ verification });
  });

  // PHASE 7: Webhook DLQ Inspection & Retry
  app.get('/api/v1/integrations/dlq', async (req, res) => {
    const dashAuth = await authorizeDashboardRequest(req);
    if (!dashAuth.ok) return res.status(dashAuth.status).json({ error: dashAuth.error });
    const orgId = typeof req.query.orgId === 'string' ? req.query.orgId : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(dashAuth, orgId, 'viewer');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });
    return res.json({ items: orgCheck.orgState.dlq });
  });

  app.post('/api/v1/integrations/dlq/:itemId/retry', async (req, res) => {
    const dashAuth = await authorizeDashboardRequest(req);
    if (!dashAuth.ok) return res.status(dashAuth.status).json({ error: dashAuth.error });
    const orgId = typeof req.body?.orgId === 'string' ? req.body.orgId : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(dashAuth, orgId, 'operator');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });
    const { orgState } = orgCheck;

    const item = orgState.dlq.find((d) => d.id === req.params.itemId);
    if (!item) return res.status(404).json({ error: 'DLQ item not found.' });

    const now = Date.now();
    item.attempts += 1;
    item.updatedAtMs = now;
    const signingSecret = process.env.SENTINEL_WEBHOOK_SIGNING_SECRET;
    if (!signingSecret || item.endpointHost.endsWith('.invalid')) {
      item.status = item.attempts >= item.maxAttempts ? 'exhausted' : 'pending_retry';
      item.lastError = !signingSecret
        ? 'SENTINEL_WEBHOOK_SIGNING_SECRET missing in server environment.'
        : 'Destination host rejected or unreachable.';
      item.nextRetryAtMs = now + item.attempts * 30_000;
      persistRuntimeSnapshotSync();
      return res.json({ retried: false, item });
    }

    if (isPrivateOrLoopbackHost(item.endpointHost)) {
      item.status = 'exhausted';
      item.lastError = 'Blocked private or loopback destination host.';
      persistRuntimeSnapshotSync();
      return res.status(400).json({ retried: false, item });
    }

    try {
      const addrs = await dns.lookup(item.endpointHost, { all: true });
      if (addrs.length === 0 || addrs.some((a) => isPrivateOrLoopbackHost(a.address))) {
        item.status = 'exhausted';
        item.lastError = 'DNS resolution resolved to private, loopback, or empty address.';
        persistRuntimeSnapshotSync();
        return res.status(400).json({ retried: false, item });
      }
      const webhookPayload = JSON.stringify({
        id: item.id,
        orgId: item.orgId,
        eventType: item.eventType,
        summary: item.payloadSummary,
        deliveredAtMs: now,
      });
      const sig = hmacSha256Hex(signingSecret, `${now}.${webhookPayload}`);
      const deliveryRes = await fetch(`https://${item.endpointHost}/sentinel-webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-sentinel-webhook-timestamp': String(now),
          'x-sentinel-webhook-signature': sig,
        },
        body: webhookPayload,
        redirect: 'manual',
        signal: AbortSignal.timeout(5000),
      });
      if (deliveryRes.status >= 300 && deliveryRes.status < 400) {
        item.status = 'exhausted';
        item.lastError = `Outbound webhook HTTP redirect blocked (HTTP ${deliveryRes.status}).`;
        persistRuntimeSnapshotSync();
        return res.status(400).json({ retried: false, item });
      }
      if (!deliveryRes.ok) {
        item.status = item.attempts >= item.maxAttempts ? 'exhausted' : 'pending_retry';
        item.lastError = `Webhook endpoint responded HTTP ${deliveryRes.status}`;
        item.nextRetryAtMs = now + item.attempts * 30_000;
        persistRuntimeSnapshotSync();
        return res.status(502).json({ retried: false, item });
      }
      item.status = 'delivered';
      item.lastError = '';
      persistRuntimeSnapshotSync();
      return res.json({ retried: true, item });
    } catch (err) {
      item.status = item.attempts >= item.maxAttempts ? 'exhausted' : 'pending_retry';
      item.lastError = err instanceof Error ? err.message : 'Outbound HTTPS delivery error.';
      item.nextRetryAtMs = now + item.attempts * 30_000;
      persistRuntimeSnapshotSync();
      return res.status(502).json({ retried: false, item });
    }
  });

  // Hardened Agent Event Ingestion API
  app.post('/api/v1/events/ingest', async (req, res) => {
    const rawBody = (req as express.Request & { rawBody?: string }).rawBody ?? '';
    const auth = authenticateAgentRequest(req, rawBody);
    if (!auth.ok) {
      if (auth.retryAfterSec) res.setHeader('Retry-After', String(auth.retryAfterSec));
      return res.status(auth.status).json({ code: auth.code, error: auth.error });
    }

    const matchedOrg = auth.org;
    const matchedAgent = auth.agent;
    const clientIp = auth.clientIp;
    const body = (req.body ?? {}) as Record<string, unknown>;

    // Validate optional normalized org/agent identity claims against authenticated credential
    if (typeof body.organization_id === 'string' && body.organization_id !== matchedOrg.organization.id) {
      return res.status(403).json({
        error: 'Credential tenant mismatch: organization_id does not match authenticated API key.',
      });
    }
    if (typeof body.agent_id === 'string' && body.agent_id !== matchedAgent.id) {
      return res.status(403).json({
        error: 'Credential identity mismatch: agent_id does not match authenticated API key.',
      });
    }

    const now = Date.now();
    const tsValidation = validateEventTimestamp(body.timestamp, now, 15 * 60_000);
    if (!tsValidation.ok) {
      return res.status(400).json({ error: tsValidation.error });
    }

    // Duplicate event_id protection
    const suppliedEventId =
      typeof body.event_id === 'string' && body.event_id.trim().length > 0
        ? body.event_id.trim().slice(0, 128)
        : '';
    if (suppliedEventId) {
      const unique = dedupeGuard.registerIfUnique(
        `${matchedOrg.organization.id}:${suppliedEventId}`,
        now
      );
      if (!unique) {
        return res.status(409).json({
          error: `Duplicate event_id "${suppliedEventId}" rejected.`,
          duplicate: true,
          eventId: suppliedEventId,
        });
      }
    }

    const rateCheck = agentRateLimiter.check(
      `agent:${matchedAgent.id}`,
      now,
      matchedOrg.organization.rateLimitPerMinute || 60
    );
    if (!rateCheck.allowed) {
      res.setHeader('Retry-After', String(rateCheck.retryAfterSec));
      return res.status(429).json({
        error: `Agent rate limit exceeded (${matchedOrg.organization.rateLimitPerMinute}/min).`,
        retryAfterSec: rateCheck.retryAfterSec,
      });
    }

    const metaObj =
      typeof body.metadata === 'object' && body.metadata !== null
        ? (body.metadata as Record<string, unknown>)
        : {};

    const eventTypeRaw =
      typeof body.event_type === 'string'
        ? body.event_type
        : typeof body.eventType === 'string'
          ? body.eventType
          : 'tool_call';

    const toolName =
      typeof body.toolName === 'string' && body.toolName.trim().length > 0
        ? body.toolName.trim().slice(0, 100)
        : typeof metaObj.toolName === 'string' && metaObj.toolName.trim().length > 0
          ? metaObj.toolName.trim().slice(0, 100)
          : typeof body.action === 'string' && body.action.trim().length > 0
            ? body.action.trim().slice(0, 100)
            : '';

    const targetResource =
      typeof body.targetResource === 'string' && body.targetResource.trim().length > 0
        ? body.targetResource.trim().slice(0, 200)
        : typeof body.resource === 'string' && body.resource.trim().length > 0
          ? body.resource.trim().slice(0, 200)
          : '';

    const declaredCatRaw =
      typeof body.actionCategory === 'string'
        ? body.actionCategory
        : typeof metaObj.actionCategory === 'string'
          ? metaObj.actionCategory
          : typeof body.action === 'string' && VALID_CATEGORIES.has(body.action)
            ? body.action
            : undefined;

    const rawSummary =
      typeof body.payloadSummary === 'string'
        ? body.payloadSummary.trim()
        : typeof metaObj.payloadSummary === 'string'
          ? metaObj.payloadSummary.trim()
          : typeof body.metadata === 'object' && body.metadata !== null
            ? JSON.stringify(body.metadata)
            : '';
    const payloadSummary = redactSensitiveData(rawSummary).slice(0, 500);

    const model =
      typeof body.model === 'string' && body.model.trim().length > 0
        ? body.model.trim().slice(0, 60)
        : typeof metaObj.model === 'string' && metaObj.model.trim().length > 0
          ? metaObj.model.trim().slice(0, 60)
          : matchedAgent.model;

    if (!VALID_EVENT_TYPES.has(eventTypeRaw)) {
      return res.status(400).json({ error: 'Invalid eventType / event_type.' });
    }
    if (!toolName || !targetResource) {
      return res.status(400).json({ error: 'toolName (or action) and targetResource (or resource) are required.' });
    }

    const catCheck = resolveAuthoritativeCategory(declaredCatRaw, toolName, targetResource);
    if (!catCheck.ok) {
      return res.status(403).json({ code: catCheck.code, error: catCheck.error });
    }

    const tokensInput = Math.max(0, Math.min(10_000_000, Number(body.tokensInput ?? metaObj.tokensInput) || 0));
    const tokensOutput = Math.max(0, Math.min(10_000_000, Number(body.tokensOutput ?? metaObj.tokensOutput) || 0));
    const latencyMs = Math.max(0, Math.min(300_000, Number(body.latencyMs ?? metaObj.latencyMs) || 120));

    const eventType = eventTypeRaw as EventType;
    const actionCategory = catCheck.actionCategory;

    // Enforce agent status, revocation, expiry, and capability scope BEFORE mutating baselines/telemetry
    const ingestScopeCheck = checkAgentCapabilityScope(matchedAgent, {
      actionCategory,
      toolName,
      targetResource,
      nowMs: now,
    });
    if (!ingestScopeCheck.ok) {
      return res.status(403).json({
        code: ingestScopeCheck.code,
        error: ingestScopeCheck.reason,
        server_validated: true,
        decision: 'blocked',
        execution_status: 'blocked',
      });
    }

    const estimatedCostUsd = estimateModelCostUsd(
      model,
      tokensInput,
      tokensOutput,
      matchedOrg.customPricing
    );

    const prevTimestamps = (matchedOrg.recentTimestampsByAgent.get(matchedAgent.id) ?? []).filter(
      (t) => t > now - 60_000
    );
    prevTimestamps.push(now);
    matchedOrg.recentTimestampsByAgent.set(matchedAgent.id, prevTimestamps);

    const correlationId =
      typeof body.correlationId === 'string' && body.correlationId
        ? body.correlationId.slice(0, 128)
        : String(res.getHeader('x-correlation-id') || `cor_${crypto.randomBytes(5).toString('hex')}`);

    // Server computes behavioral risk & decision independently; client-supplied risk_level / execution_status are ignored
    const failedAuthCount5m = failedAuthTracker.countInWindow(`auth:${clientIp}`, now);
    const risk = evaluateBehavioralRisk({
      agent: matchedAgent,
      actionCategory,
      eventType,
      toolName,
      targetResource,
      payloadSummary,
      estimatedCostUsd,
      recentBurstCount1m: prevTimestamps.length,
      rateLimitPerMinute: matchedOrg.organization.rateLimitPerMinute,
      failedAuthCount5m,
      baseline: matchedOrg.baselines.get(matchedAgent.id),
    });

    const governance = evaluateGovernanceDecision({
      agent: matchedAgent,
      policies: matchedOrg.policies,
      orgId: matchedOrg.organization.id,
      actionCategory,
      toolName,
      targetResource,
      context: {
        sourceIp: clientIp,
        environment: matchedAgent.environment,
      },
      estimatedCostUsd,
      risk,
      nowMs: now,
      autoBlockThreshold: matchedOrg.organization.autoBlockThreshold,
    });

    matchedOrg.baselines.set(
      matchedAgent.id,
      updateAgentBaseline(matchedOrg.baselines.get(matchedAgent.id), {
        agentId: matchedAgent.id,
        toolName,
        actionCategory,
        estimatedCostUsd,
        wasViolation: governance.decision === 'blocked',
        nowMs: now,
      })
    );

    const eventId = suppliedEventId || `evt_${crypto.randomBytes(6).toString('hex')}`;
    const event: ActivityEventRecord = {
      id: eventId,
      orgId: matchedOrg.organization.id,
      ownerUid: matchedOrg.organization.ownerId,
      agentId: matchedAgent.id,
      agentName: matchedAgent.name,
      eventType,
      actionCategory,
      toolName,
      targetResource: redactSensitiveData(targetResource),
      decision: governance.decision,
      riskLevel: risk.riskLevel,
      riskReasons: risk.reasons,
      model,
      tokensInput,
      tokensOutput,
      estimatedCostUsd,
      latencyMs,
      payloadSummary: payloadSummary || `${toolName} on ${targetResource}`,
      correlationId,
      triggeredPolicyId: governance.matchedPolicyId || undefined,
      createdAtMs: tsValidation.timestampMs,
    };
    matchedOrg.events.unshift(event);
    if (matchedOrg.events.length > 300) matchedOrg.events.pop();

    const approvalTtlMs = Math.max(5, matchedOrg.organization.approvalTtlMinutes || 60) * 60_000;
    let approval: ApprovalRequestRecord | null = null;
    if (governance.requiresApproval) {
      approval = {
        id: `apr_${crypto.randomBytes(6).toString('hex')}`,
        orgId: matchedOrg.organization.id,
        ownerUid: matchedOrg.organization.ownerId,
        eventId,
        agentId: matchedAgent.id,
        agentName: matchedAgent.name,
        toolName,
        actionCategory,
        targetResource: event.targetResource,
        riskLevel: risk.riskLevel,
        justification: event.payloadSummary || governance.enforcementReason,
        status: 'pending',
        executionOutcome: 'held',
        decidedByUid: '',
        decidedByEmail: '',
        decisionNote: '',
        expiresAtMs: now + approvalTtlMs,
        correlationId,
        createdAtMs: now,
        updatedAtMs: now,
      };
      matchedOrg.approvals.set(approval.id, approval);
    }

    let alert: SecurityAlertRecord | null = null;
    if (governance.createAlert) {
      alert = {
        id: `alt_${crypto.randomBytes(6).toString('hex')}`,
        orgId: matchedOrg.organization.id,
        ownerUid: matchedOrg.organization.ownerId,
        eventId,
        agentId: matchedAgent.id,
        agentName: matchedAgent.name,
        severity: risk.riskLevel,
        title: `${risk.riskLevel} Risk: ${toolName} (${governance.decision.replace('_', ' ')})`,
        explanation: `${governance.enforcementReason} Signals: ${risk.reasons.join('; ')}.`,
        evidence: `Tool=${toolName} · Resource=${event.targetResource} · Score=${risk.riskScore}/100 · AuthFail5m=${failedAuthCount5m}`,
        recommendedResponse: risk.recommendedResponse,
        status: 'open',
        resolvedByUid: '',
        createdAtMs: now,
        updatedAtMs: now,
      };

      if (risk.riskLevel === 'CRITICAL') {
        enqueueWebhookDlqIfConfigured(
          matchedOrg,
          'alert.critical',
          `${matchedAgent.name}: ${toolName} -> ${governance.decision}`
        );
      }
    }

    totalIngestedSinceBoot += 1;
    recentIngestTimestampsMs.push(now);
    matchedAgent.totalRequests += 1;
    if (eventType === 'error' || governance.decision === 'blocked') {
      matchedAgent.failedRequests = (matchedAgent.failedRequests ?? 0) + 1;
    }
    matchedAgent.estimatedCostUsd = Number((matchedAgent.estimatedCostUsd + estimatedCostUsd).toFixed(6));
    matchedAgent.lastSeenAtMs = now;

    broadcastOrgUpdate(matchedOrg.organization.id, {
      type: 'event.ingested',
      event,
      approval,
      alert,
    });
    await runTelemetryCorrelation({
      ctx: matchedOrg,
      allowAutoResponse: true,
      appendAuditLog: (entry) => appendGatewayAuditLog(matchedOrg, entry),
      notifyOperators: (eventType, summary) => {
        enqueueWebhookDlqIfConfigured(matchedOrg, eventType, summary);
        return { queued: 1 };
      },
      nowMs: now,
    });
    scheduleRuntimePersist();

    const httpStatus =
      governance.decision === 'blocked'
        ? 403
        : governance.decision === 'pending_approval'
          ? 202
          : 200;

    return res.status(httpStatus).json({
      server_validated: true,
      correlationId,
      decision: governance.decision,
      execution_status:
        governance.decision === 'allowed'
          ? 'permitted'
          : governance.decision === 'pending_approval'
            ? 'held_for_approval'
            : 'blocked',
      reason: governance.enforcementReason,
      matchedPolicy: governance.matchedPolicyName,
      risk,
      event,
      approval,
      alert,
    });
  });

  // Protected endpoint verification (rejects private, loopback, and DNS-rebound destinations)
  app.post('/api/v1/integrations/test', async (req, res) => {
    const authResult = await authorizeDashboardRequest(req);
    if (!authResult.ok) {
      return res.status(authResult.status).json({ error: authResult.error });
    }

    const validation = await validateOutboundWebhookUrl(req.body?.url);
    if (!validation.ok) {
      return res.status(400).json({ error: validation.error });
    }
    const { parsed } = validation;

    const hmacConfigured = Boolean(process.env.SENTINEL_WEBHOOK_SIGNING_SECRET);
    return res.json({
      valid: true,
      testedAtMs: Date.now(),
      endpointHost: parsed.hostname,
      hmacSigningConfigured: hmacConfigured,
      note: hmacConfigured
        ? 'HTTPS endpoint validated & outbound HMAC-SHA256 signing key active.'
        : 'HTTPS endpoint validated. Outbound signed webhook delivery requires adding SENTINEL_WEBHOOK_SIGNING_SECRET in server secrets.',
    });
  });

  // Preserve backward-compatible alias for validate-webhook
  app.post('/api/v1/integrations/validate-webhook', async (req, res) => {
    const authResult = await authorizeDashboardRequest(req);
    if (!authResult.ok) {
      return res.status(authResult.status).json({ error: authResult.error });
    }
    const validation = await validateOutboundWebhookUrl(req.body?.url);
    if (!validation.ok) {
      return res.status(400).json({ error: validation.error });
    }
    const { parsed } = validation;
    return res.json({
      valid: true,
      testedAtMs: Date.now(),
      endpointHost: parsed.hostname,
      note: 'Endpoint validated. Outbound webhook delivery requires server-side signing secret configuration.',
    });
  });

  // Admin-only minimal server-side OpenAI API configuration & connectivity verification (metadata-only /v1/models check)
  app.get('/api/v1/integrations/openai/verify', async (req, res) => {
    const authResult = await authorizeDashboardRequest(req);
    if (!authResult.ok) {
      return res.status(authResult.status).json({ error: authResult.error });
    }
    const orgId = typeof req.query.orgId === 'string' && req.query.orgId.trim() ? req.query.orgId.trim() : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(authResult, orgId, 'admin');
    if (!orgCheck.ok) {
      return res.status(orgCheck.status).json({ code: 'RBAC_DENIED', error: orgCheck.error });
    }
    const clientIp = req.ip || 'unknown';
    const limit = openaiVerifyRateLimiter.check(`openai_verify:${orgId}:${clientIp}`);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      return res.status(429).json({
        code: 'OPENAI_VERIFY_RATE_LIMITED',
        error: 'Too many OpenAI verification checks. Retry after cooldown.',
        retryAfterSec: limit.retryAfterSec,
      });
    }

    const result = await verifyOpenAIConnectivity();
    const responseStatus = result.status === 'configured_and_reachable' ? 200 : result.httpStatus;
    return res.status(responseStatus).json({
      orgId,
      status: result.status,
      configured: result.configured,
      reachable: result.reachable,
      httpStatus: result.httpStatus,
      ...(result.modelCount !== undefined ? { modelCount: result.modelCount } : {}),
      ...(result.errorCode ? { errorCode: result.errorCode } : {}),
      message: scrubSecretValues(result.message),
      checkedAtMs: result.checkedAtMs,
    });
  });

  // ==========================================================
  // Billing & Subscription Infrastructure Endpoints
  // ==========================================================

  function sendBillingError(res: express.Response, err: unknown) {
    if (err instanceof BillingConfigurationError) {
      return res.status(err.status).json({
        code: err.code,
        error: scrubSecretValues(err.message),
      });
    }
    return res.status(500).json({
      code: 'BILLING_INTERNAL_ERROR',
      error: scrubSecretValues(
        err instanceof Error ? err.message : 'Unexpected billing service error.'
      ),
    });
  }

  function resolveAppOriginUrl(req: express.Request): string {
    const configuredCandidates = [process.env.APP_URL, process.env.URL];
    for (const candidate of configuredCandidates) {
      const appUrl = candidate?.trim();
      if (appUrl && /^https?:\/\//i.test(appUrl) && !appUrl.includes('MY_APP_URL')) {
        try {
          const parsed = new URL(appUrl);
          if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
            return parsed.origin;
          }
        } catch {
          // Fall through to validated host check
        }
      }
    }
    const rawHost = (req.get('host') || '').trim();
    if (/^(?:[a-zA-Z0-9.-]+|\[::1\])(?::\d{1,5})?$/.test(rawHost)) {
      const hostLower = rawHost.toLowerCase();
      const hostnameOnly = hostLower.startsWith('[::1]')
        ? '[::1]'
        : hostLower.replace(/:\d{1,5}$/, '');
      const isLoopback =
        hostnameOnly === 'localhost' || hostnameOnly === '127.0.0.1' || hostnameOnly === '[::1]';
      if (isLoopback || ALLOWED_ORIGIN_HOSTS.has(hostLower) || ALLOWED_ORIGIN_HOSTS.has(hostnameOnly)) {
        const forwardedProto = (req.get('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase();
        const proto = (req.secure || forwardedProto === 'https') && !isLoopback ? 'https' : 'http';
        return `${proto}://${rawHost}`;
      }
    }
    return `http://127.0.0.1:${PORT}`;
  }

  function enforceBillingRateLimit(
    req: express.Request,
    res: express.Response,
    limiter: SlidingWindowRateLimiter,
    scope: string
  ): boolean {
    const clientIp = req.ip || 'unknown';
    const check = limiter.check(`${scope}:${clientIp}`);
    if (!check.allowed) {
      res.setHeader('Retry-After', String(check.retryAfterSec));
      res.status(429).json({
        code: 'BILLING_RATE_LIMITED',
        error: 'Too many billing requests. Retry after cooldown.',
        retryAfterSec: check.retryAfterSec,
      });
      return false;
    }
    return true;
  }

  function parsePlanIdParam(raw: unknown): SaasPlanId | null {
    if (typeof raw !== 'string') return null;
    const upper = raw.trim().toUpperCase();
    if (upper === 'STARTER' || upper === 'PROFESSIONAL' || upper === 'COMPANY') {
      return upper;
    }
    if (upper === 'GROWTH') return 'PROFESSIONAL';
    if (upper === 'BUSINESS' || upper === 'ENTERPRISE') return 'COMPANY';
    return null;
  }

  function parseCadenceParam(raw: unknown): BillingCadence {
    return raw === 'annual' ? 'annual' : 'monthly';
  }

  function makeBillingAuditAppender(orgState: GatewayOrgState) {
    return async (entry: {
      actorUid: string;
      actorEmail: string;
      action: string;
      targetId: string;
      severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
      summary: string;
    }) => {
      await appendGatewayAuditLog(orgState, {
        actorUid: entry.actorUid,
        actorEmail: entry.actorEmail,
        action: entry.action,
        targetType: 'billing',
        targetId: entry.targetId,
        severity: entry.severity,
        summary: entry.summary,
      });
    };
  }

  // Public-safe catalog (plans, annual discount, configured provider capabilities; never secrets)
  app.get('/api/v1/billing/catalog', async (req, res) => {
    if (!enforceBillingRateLimit(req, res, billingPublicRateLimiter, 'billing_catalog')) return;
    try {
      await hydrateSharedBillingAndConfig();
      return res.json(billingService.getCatalog());
    } catch (err) {
      return sendBillingError(res, err);
    }
  });

  // Public-safe localized pricing & tax preview via PayPal catalog metadata
  app.post('/api/v1/billing/preview', async (req, res) => {
    if (!enforceBillingRateLimit(req, res, billingPublicRateLimiter, 'billing_preview')) return;
    const planId = parsePlanIdParam(req.body?.planId);
    if (!planId) {
      return res.status(400).json({ code: 'INVALID_PLAN', error: 'Valid planId is required.' });
    }
    const cadence = parseCadenceParam(req.body?.cadence);
    const countryCode =
      typeof req.body?.countryCode === 'string' && req.body.countryCode.trim()
        ? req.body.countryCode.trim().slice(0, 2).toUpperCase()
        : null;
    try {
      await hydrateSharedBillingAndConfig();
      const preview = await billingService.previewPricing({ planId, cadence, countryCode });
      return res.json({ preview });
    } catch (err) {
      return sendBillingError(res, err);
    }
  });

  // Admin-only live verification of PayPal Subscriptions API, Plan IDs, and Webhook registration
  app.get('/api/v1/billing/paypal/catalog-check', async (req, res) => {
    const authResult = await authorizeDashboardRequest(req);
    if (!authResult.ok) return res.status(authResult.status).json({ error: authResult.error });
    const orgId = typeof req.query.orgId === 'string' && req.query.orgId.trim() ? req.query.orgId.trim() : DEMO_ORG_ID;
    await hydrateSharedBillingAndConfig();
    await ensureOrgHydratedFromStore(orgId);
    const orgCheck = resolveDashboardOrg(authResult, orgId, 'admin');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });

    try {
      const result = await billingService.verifyPayPalCatalog({
        originUrl: resolveAppOriginUrl(req),
        isServerless: isServerlessRuntime(),
      });
      return res.json(result);
    } catch (err) {
      return sendBillingError(res, err);
    }
  });

  // Admin-only real PayPal product & billing plan provisioning (creates missing ACTIVE USD plans on merchant account)
  app.post('/api/v1/billing/paypal/provision-plans', async (req, res) => {
    const authResult = await authorizeDashboardRequest(req);
    if (!authResult.ok) return res.status(authResult.status).json({ error: authResult.error });
    const orgId = typeof req.body?.orgId === 'string' && req.body.orgId.trim() ? req.body.orgId.trim() : DEMO_ORG_ID;
    await hydrateSharedBillingAndConfig();
    await ensureOrgHydratedFromStore(orgId);
    const orgCheck = resolveDashboardOrg(authResult, orgId, 'admin');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });

    try {
      const result = await billingService.provisionPayPalPlans({
        originUrl: resolveAppOriginUrl(req),
        isServerless: isServerlessRuntime(),
      });
      await makeBillingAuditAppender(orgCheck.orgState)({
        actorUid: authResult.uid,
        actorEmail: authResult.email,
        action: 'BILLING_PAYPAL_PLANS_PROVISIONED',
        targetId: orgId,
        severity: 'MEDIUM',
        summary: `Provisioned/verified PayPal subscription plans (${Object.keys(result.createdPlanIds).length} newly created).`,
      });
      await persistOrgBillingDurable(orgId);
      return res.json(result);
    } catch (err) {
      return sendBillingError(res, err);
    }
  });

  // Admin-only real PayPal webhook registration on the public HTTPS control-plane URL
  app.post('/api/v1/billing/paypal/register-webhook', async (req, res) => {
    const authResult = await authorizeDashboardRequest(req);
    if (!authResult.ok) return res.status(authResult.status).json({ error: authResult.error });
    const orgId = typeof req.body?.orgId === 'string' && req.body.orgId.trim() ? req.body.orgId.trim() : DEMO_ORG_ID;
    await hydrateSharedBillingAndConfig();
    await ensureOrgHydratedFromStore(orgId);
    const orgCheck = resolveDashboardOrg(authResult, orgId, 'admin');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });

    const requestedOrigin =
      typeof req.body?.originUrl === 'string' && req.body.originUrl.trim()
        ? req.body.originUrl.trim()
        : resolveAppOriginUrl(req);
    let safePublicOrigin = resolveAppOriginUrl(req);
    try {
      const parsedReqOrigin = new URL(requestedOrigin);
      const reqHost = parsedReqOrigin.hostname.toLowerCase();
      if (
        parsedReqOrigin.protocol === 'https:' &&
        (ALLOWED_ORIGIN_HOSTS.has(parsedReqOrigin.host.toLowerCase()) ||
          ALLOWED_ORIGIN_HOSTS.has(reqHost) ||
          reqHost.endsWith('.netlify.app'))
      ) {
        safePublicOrigin = parsedReqOrigin.origin;
      }
    } catch {
      // Keep resolveAppOriginUrl fallback
    }

    try {
      const result = await billingService.registerPayPalWebhook({
        publicOriginUrl: safePublicOrigin,
        isServerless: isServerlessRuntime(),
      });
      await makeBillingAuditAppender(orgCheck.orgState)({
        actorUid: authResult.uid,
        actorEmail: authResult.email,
        action: 'BILLING_PAYPAL_WEBHOOK_REGISTERED',
        targetId: orgId,
        severity: 'MEDIUM',
        summary: `Registered PayPal webhook endpoint ${result.webhookUrl} (${result.created ? 'created' : 'verified'}).`,
      });
      await persistOrgBillingDurable(orgId);
      return res.json(result);
    } catch (err) {
      return sendBillingError(res, err);
    }
  });

  // Read-only billing status for organization members (viewer+), optional ?sync=true remote PayPal reconciliation
  app.get('/api/v1/billing/subscription', async (req, res) => {
    const authResult = await authorizeDashboardRequest(req);
    if (!authResult.ok) return res.status(authResult.status).json({ error: authResult.error });

    const orgId = typeof req.query.orgId === 'string' && req.query.orgId.trim() ? req.query.orgId.trim() : DEMO_ORG_ID;
    await hydrateSharedBillingAndConfig();
    await ensureOrgHydratedFromStore(orgId);
    const orgCheck = resolveDashboardOrg(authResult, orgId, 'viewer');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });

    const { orgState } = orgCheck;
    const beforeStatus = orgState.billing.subscription.status;
    let remoteSynced = false;
    if (req.query.sync === 'true' && orgState.billing.subscription.providerSubscriptionId) {
      try {
        const syncRes = await billingService.syncRemoteSubscriptionIfBound({
          org: {
            organization: orgState.organization,
            agentCount: orgState.agents.length,
            memberCount: orgState.members.length,
            billing: orgState.billing,
          },
          actorUid: authResult.uid,
          actorEmail: authResult.email,
          audit: makeBillingAuditAppender(orgState),
        });
        remoteSynced = syncRes.synced;
      } catch (err) {
        logStructured('warn', 'remote_subscription_sync_failed', {
          orgId,
          error: err instanceof Error ? err.message : 'Sync failed',
        });
      }
    }
    const snapshot = billingService.getBillingStatusSnapshot(
      {
        organization: orgState.organization,
        agentCount: orgState.agents.length,
        memberCount: orgState.members.length,
        billing: orgState.billing,
      },
      authResult.uid,
      authResult.email,
      Date.now(),
      { includeAdminDiagnostics: orgCheck.role === 'admin' }
    );
    if (snapshot.subscription.status !== beforeStatus || remoteSynced) {
      await persistOrgBillingDurable(orgId);
    }
    return res.json(snapshot);
  });

  // Explicit trial gate: Starter/Pro have no trial; Company trial requires PayPal Checkout & admin approval
  app.post('/api/v1/billing/trial', async (req, res) => {
    const authResult = await authorizeDashboardRequest(req);
    if (!authResult.ok) return res.status(authResult.status).json({ error: authResult.error });

    const orgId = typeof req.body?.orgId === 'string' && req.body.orgId.trim() ? req.body.orgId.trim() : DEMO_ORG_ID;
    await hydrateSharedBillingAndConfig();
    await ensureOrgHydratedFromStore(orgId);
    const orgCheck = resolveDashboardOrg(authResult, orgId, 'admin');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });

    const planId = parsePlanIdParam(req.body?.planId) ?? 'COMPANY';
    const { orgState } = orgCheck;
    try {
      await billingService.requestTrialActivation({
        org: {
          organization: orgState.organization,
          agentCount: orgState.agents.length,
          memberCount: orgState.members.length,
          billing: orgState.billing,
        },
        planId,
      });
      return res.status(400).json({
        code: 'PAYMENT_METHOD_REQUIRED_FOR_TRIAL',
        error: 'Trials must be initiated via PayPal Subscriptions Checkout.',
      });
    } catch (err) {
      return sendBillingError(res, err);
    }
  });

  // Create PayPal subscription checkout session (admin only; NEVER activates paid status directly)
  app.post('/api/v1/billing/checkout', async (req, res) => {
    const authResult = await authorizeDashboardRequest(req);
    if (!authResult.ok) return res.status(authResult.status).json({ error: authResult.error });

    const orgId = typeof req.body?.orgId === 'string' && req.body.orgId.trim() ? req.body.orgId.trim() : DEMO_ORG_ID;
    await hydrateSharedBillingAndConfig();
    await ensureOrgHydratedFromStore(orgId);
    const orgCheck = resolveDashboardOrg(authResult, orgId, 'admin');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });

    const planId = parsePlanIdParam(req.body?.planId);
    if (!planId) {
      return res.status(400).json({ code: 'INVALID_PLAN', error: 'Valid planId is required.' });
    }
    const cadence = parseCadenceParam(req.body?.cadence);
    const startWithTrial = req.body?.startWithTrial === true;
    const { orgState } = orgCheck;

    try {
      const session = await billingService.createCheckoutSession({
        org: {
          organization: orgState.organization,
          agentCount: orgState.agents.length,
          memberCount: orgState.members.length,
          billing: orgState.billing,
        },
        planId,
        cadence,
        startWithTrial,
        actorUid: authResult.uid,
        actorEmail: authResult.email,
        originUrl: resolveAppOriginUrl(req),
        audit: makeBillingAuditAppender(orgState),
      });
      await persistOrgBillingDurable(orgId);
      return res.json({ session });
    } catch (err) {
      return sendBillingError(res, err);
    }
  });

  // Server-side PayPal subscription lookup & synchronization (admin only; verifies status with PayPal REST API)
  app.post('/api/v1/billing/paypal/verify-subscription', async (req, res) => {
    const authResult = await authorizeDashboardRequest(req);
    if (!authResult.ok) return res.status(authResult.status).json({ error: authResult.error });

    const orgId = typeof req.body?.orgId === 'string' && req.body.orgId.trim() ? req.body.orgId.trim() : DEMO_ORG_ID;
    await hydrateSharedBillingAndConfig();
    await ensureOrgHydratedFromStore(orgId);
    const orgCheck = resolveDashboardOrg(authResult, orgId, 'admin');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });

    const subscriptionId = typeof req.body?.subscriptionId === 'string' ? req.body.subscriptionId.trim() : '';
    if (!subscriptionId) {
      return res.status(400).json({ code: 'INVALID_SUBSCRIPTION_ID', error: 'PayPal subscriptionId is required.' });
    }
    const sessionId = typeof req.body?.sessionId === 'string' && req.body.sessionId.trim()
      ? req.body.sessionId.trim()
      : undefined;
    const { orgState } = orgCheck;

    try {
      const result = await billingService.verifyAndSyncPayPalSubscription({
        org: {
          organization: orgState.organization,
          agentCount: orgState.agents.length,
          memberCount: orgState.members.length,
          billing: orgState.billing,
        },
        subscriptionId,
        sessionId,
        actorUid: authResult.uid,
        actorEmail: authResult.email,
        audit: makeBillingAuditAppender(orgState),
      });
      await persistOrgBillingDurable(orgId);
      return res.json({
        ...result,
        status: billingService.getBillingStatusSnapshot(
          {
            organization: orgState.organization,
            agentCount: orgState.agents.length,
            memberCount: orgState.members.length,
            billing: orgState.billing,
          },
          authResult.uid,
          authResult.email,
          Date.now(),
          { includeAdminDiagnostics: true }
        ),
      });
    } catch (err) {
      return sendBillingError(res, err);
    }
  });

  // Server-side PayPal Order / Capture verification for FIXED_PRICE Hosted Buttons (admin only)
  app.post('/api/v1/billing/paypal/verify-order', async (req, res) => {
    const authResult = await authorizeDashboardRequest(req);
    if (!authResult.ok) return res.status(authResult.status).json({ error: authResult.error });

    const orgId = typeof req.body?.orgId === 'string' && req.body.orgId.trim() ? req.body.orgId.trim() : DEMO_ORG_ID;
    await hydrateSharedBillingAndConfig();
    await ensureOrgHydratedFromStore(orgId);
    const orgCheck = resolveDashboardOrg(authResult, orgId, 'admin');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });

    const orderOrCaptureId =
      typeof req.body?.orderId === 'string' && req.body.orderId.trim()
        ? req.body.orderId.trim()
        : typeof req.body?.captureId === 'string' && req.body.captureId.trim()
          ? req.body.captureId.trim()
          : '';
    if (!orderOrCaptureId) {
      return res.status(400).json({
        code: 'INVALID_PAYMENT_ID',
        error: 'PayPal Order ID or Capture/Transaction ID is required.',
      });
    }
    const { orgState } = orgCheck;

    try {
      const result = await billingService.verifyAndSyncPayPalOrder({
        org: {
          organization: orgState.organization,
          agentCount: orgState.agents.length,
          memberCount: orgState.members.length,
          billing: orgState.billing,
        },
        orderOrCaptureId,
        actorUid: authResult.uid,
        actorEmail: authResult.email,
        audit: makeBillingAuditAppender(orgState),
        ensurePaymentUnclaimed: async (refs) => {
          for (const candidate of gatewayOrgs.values()) {
            if (candidate.organization.id === orgId) continue;
            const subHit =
              candidate.billing.subscription.providerSubscriptionId &&
              refs.includes(candidate.billing.subscription.providerSubscriptionId);
            const invHit = candidate.billing.invoices.some(
              (inv) =>
                refs.includes(inv.providerInvoiceId) ||
                (inv.subscriptionId && refs.includes(inv.subscriptionId))
            );
            if (subHit || invHit) {
              throw new BillingConfigurationError(
                'PAYMENT_ALREADY_CLAIMED',
                'This PayPal order or transaction ID is already bound to another SENTINEL organization.',
                409
              );
            }
          }
          if (isNetlifyBlobsAvailable()) {
            for (const ref of refs) {
              const storeMatch = await lookupOrgIdByProviderRefsFromStore({
                providerSubscriptionId: ref,
              });
              if (storeMatch?.ambiguous || (storeMatch?.orgId && storeMatch.orgId !== orgId)) {
                throw new BillingConfigurationError(
                  'PAYMENT_ALREADY_CLAIMED',
                  'This PayPal order or transaction ID is already bound to another SENTINEL organization.',
                  409
                );
              }
            }
          }
        },
      });
      await persistOrgBillingDurable(orgId);
      return res.json({
        ...result,
        status: billingService.getBillingStatusSnapshot(
          {
            organization: orgState.organization,
            agentCount: orgState.agents.length,
            memberCount: orgState.members.length,
            billing: orgState.billing,
          },
          authResult.uid,
          authResult.email,
          Date.now(),
          { includeAdminDiagnostics: true }
        ),
      });
    } catch (err) {
      return sendBillingError(res, err);
    }
  });

  // Upgrade or downgrade an active/trialing PayPal subscription (admin only)
  app.post('/api/v1/billing/change-plan', async (req, res) => {
    const authResult = await authorizeDashboardRequest(req);
    if (!authResult.ok) return res.status(authResult.status).json({ error: authResult.error });

    const orgId = typeof req.body?.orgId === 'string' && req.body.orgId.trim() ? req.body.orgId.trim() : DEMO_ORG_ID;
    await hydrateSharedBillingAndConfig();
    await ensureOrgHydratedFromStore(orgId);
    const orgCheck = resolveDashboardOrg(authResult, orgId, 'admin');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });

    const targetPlanId = parsePlanIdParam(req.body?.planId);
    if (!targetPlanId) {
      return res.status(400).json({ code: 'INVALID_PLAN', error: 'Valid target planId is required.' });
    }
    const cadence = req.body?.cadence ? parseCadenceParam(req.body.cadence) : undefined;
    const effectiveAt = req.body?.effectiveAt === 'period_end' ? 'period_end' : 'immediate';
    const { orgState } = orgCheck;

    try {
      const result = await billingService.changeSubscriptionPlan({
        org: {
          organization: orgState.organization,
          agentCount: orgState.agents.length,
          memberCount: orgState.members.length,
          billing: orgState.billing,
        },
        targetPlanId,
        cadence,
        effectiveAt,
        actorUid: authResult.uid,
        actorEmail: authResult.email,
        audit: makeBillingAuditAppender(orgState),
      });
      await persistOrgBillingDurable(orgId);
      return res.json({
        changed: result.changeType !== 'approval_required',
        ...result,
        status: billingService.getBillingStatusSnapshot(
          {
            organization: orgState.organization,
            agentCount: orgState.agents.length,
            memberCount: orgState.members.length,
            billing: orgState.billing,
          },
          authResult.uid,
          authResult.email,
          Date.now(),
          { includeAdminDiagnostics: true }
        ),
      });
    } catch (err) {
      return sendBillingError(res, err);
    }
  });

  // Cancel active/trialing/past_due PayPal subscription (admin only)
  app.post('/api/v1/billing/cancel', async (req, res) => {
    const authResult = await authorizeDashboardRequest(req);
    if (!authResult.ok) return res.status(authResult.status).json({ error: authResult.error });

    const orgId = typeof req.body?.orgId === 'string' && req.body.orgId.trim() ? req.body.orgId.trim() : DEMO_ORG_ID;
    await hydrateSharedBillingAndConfig();
    await ensureOrgHydratedFromStore(orgId);
    const orgCheck = resolveDashboardOrg(authResult, orgId, 'admin');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });

    const immediate = req.body?.immediate === true;
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 200) : undefined;
    const { orgState } = orgCheck;

    try {
      const sub = await billingService.cancelSubscription({
        org: {
          organization: orgState.organization,
          agentCount: orgState.agents.length,
          memberCount: orgState.members.length,
          billing: orgState.billing,
        },
        immediate,
        reason,
        actorUid: authResult.uid,
        actorEmail: authResult.email,
        audit: makeBillingAuditAppender(orgState),
      });
      await persistOrgBillingDurable(orgId);
      return res.json({ canceled: true, subscription: sub });
    } catch (err) {
      return sendBillingError(res, err);
    }
  });

  // Mark pending checkout canceled on explicit cancel callback or redirect (admin only; NEVER activates paid status)
  app.post('/api/v1/billing/checkout/:sessionId/cancel', async (req, res) => {
    const authResult = await authorizeDashboardRequest(req);
    if (!authResult.ok) return res.status(authResult.status).json({ error: authResult.error });

    const orgId = typeof req.body?.orgId === 'string' && req.body.orgId.trim() ? req.body.orgId.trim() : DEMO_ORG_ID;
    await hydrateSharedBillingAndConfig();
    await ensureOrgHydratedFromStore(orgId);
    const orgCheck = resolveDashboardOrg(authResult, orgId, 'admin');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });

    const sess = orgCheck.orgState.billing.checkoutSessions.get(req.params.sessionId);
    if (!sess) return res.status(404).json({ code: 'NOT_FOUND', error: 'Checkout session not found.' });
    if (sess.status === 'pending') {
      sess.status = 'canceled';
      await persistOrgBillingDurable(orgId);
    }
    return res.json({ canceled: true, session: sess });
  });

  // PayPal Webhook Ingestion Endpoint (verified via official PayPal verify-webhook-signature API, idempotent, monotonic timestamp ordered)
  app.post('/api/v1/billing/webhooks/paypal', async (req, res) => {
    if (!enforceBillingRateLimit(req, res, billingWebhookRateLimiter, 'billing_webhook')) return;
    const reqWithRaw = req as express.Request & { rawBody?: string };
    const rawBody =
      typeof reqWithRaw.rawBody === 'string'
        ? reqWithRaw.rawBody
        : typeof req.body === 'string'
          ? req.body
          : Buffer.isBuffer(req.body)
            ? req.body.toString('utf8')
            : '';

    await hydrateSharedBillingAndConfig();

    let hintedOrgId = '';
    let hintedSubId: string | undefined;
    let hintedCustId: string | undefined;
    try {
      const parsedBody = JSON.parse(rawBody || '{}') as Record<string, any>;
      const resource = (parsedBody?.resource ?? {}) as Record<string, any>;
      const firstPurchaseUnit = Array.isArray(resource.purchase_units)
        ? (resource.purchase_units[0] as Record<string, any> | undefined)
        : undefined;
      hintedOrgId = parsePayPalCustomId(
        resource.custom_id ?? resource.custom ?? firstPurchaseUnit?.custom_id
      ).orgId;
      const evtType = String(parsedBody?.event_type || '');
      const refundUpHref = Array.isArray(resource.links)
        ? (resource.links as Array<{ rel?: string; href?: string }>)
            .find((l) => l.rel === 'up' && typeof l.href === 'string')
            ?.href?.split('/')
            .pop()
            ?.trim()
        : undefined;
      hintedSubId =
        typeof resource.billing_agreement_id === 'string' && resource.billing_agreement_id.trim()
          ? resource.billing_agreement_id.trim()
          : typeof resource.id === 'string' && evtType.startsWith('BILLING.SUBSCRIPTION.')
            ? resource.id.trim()
            : typeof resource.supplementary_data?.related_ids?.order_id === 'string'
              ? resource.supplementary_data.related_ids.order_id.trim()
              : typeof resource.supplementary_data?.related_ids?.capture_id === 'string'
                ? resource.supplementary_data.related_ids.capture_id.trim()
                : refundUpHref || undefined;
      hintedCustId =
        typeof resource.subscriber?.payer_id === 'string' && resource.subscriber.payer_id.trim()
          ? resource.subscriber.payer_id.trim()
          : typeof resource.payer?.payer_id === 'string' && resource.payer.payer_id.trim()
            ? resource.payer.payer_id.trim()
            : undefined;
    } catch {
      // Malformed JSON is explicitly handled after signature header checks / inside verifyWebhook()
    }

    if (hintedOrgId) {
      await ensureOrgHydratedFromStore(hintedOrgId);
    } else if ((hintedSubId || hintedCustId) && isNetlifyBlobsAvailable()) {
      const refLookup = await lookupOrgIdByProviderRefsFromStore({
        providerSubscriptionId: hintedSubId,
        providerCustomerId: hintedCustId,
      });
      if (refLookup?.orgId) {
        await ensureOrgHydratedFromStore(refLookup.orgId);
      }
    }

    try {
      const result = await billingService.processWebhookRequest({
        rawBody,
        headers: req.headers,
        resolveOrg: (orgId) => {
          const found = gatewayOrgs.get(orgId);
          if (!found) return undefined;
          return {
            organization: found.organization,
            agentCount: found.agents.length,
            memberCount: found.members.length,
            billing: found.billing,
          };
        },
        resolveOrgByProviderRefs: ({ provider, providerSubscriptionId, providerCustomerId }) => {
          const toCtx = (found: (typeof gatewayOrgs extends Map<string, infer V> ? V : never)) => ({
            organization: found.organization,
            agentCount: found.agents.length,
            memberCount: found.members.length,
            billing: found.billing,
          });
          if (providerSubscriptionId) {
            const matches = Array.from(gatewayOrgs.values()).filter(
              (candidate) =>
                candidate.billing.subscription.provider === provider &&
                (candidate.billing.subscription.providerSubscriptionId === providerSubscriptionId ||
                  candidate.billing.invoices.some(
                    (inv) =>
                      inv.subscriptionId === providerSubscriptionId ||
                      inv.providerInvoiceId === providerSubscriptionId
                  ) ||
                  Array.from(candidate.billing.checkoutSessions.values()).some(
                    (s) => s.paypalSubscriptionId === providerSubscriptionId
                  ))
            );
            if (matches.length > 1) return { ambiguous: true };
            if (matches.length === 1) return { org: toCtx(matches[0]) };
          }
          if (providerCustomerId) {
            const matches = Array.from(gatewayOrgs.values()).filter(
              (candidate) =>
                candidate.billing.subscription.provider === provider &&
                candidate.billing.subscription.providerCustomerId === providerCustomerId
            );
            if (matches.length > 1) return { ambiguous: true };
            if (matches.length === 1) return { org: toCtx(matches[0]) };
          }
          return undefined;
        },
        appendOrgAudit: async (orgCtx, entry) => {
          const found = gatewayOrgs.get(orgCtx.organization.id);
          if (found) {
            await makeBillingAuditAppender(found)(entry);
          }
        },
      });
      const targetOrgId = result.verified.orgId || result.subscription.orgId;
      if (!result.duplicate) {
        await persistOrgBillingDurable(targetOrgId);
      }
      logStructured(
        'info',
        result.duplicate
          ? 'paypal_webhook_duplicate_ignored'
          : result.staleIgnored
            ? 'paypal_webhook_stale_ignored'
            : 'paypal_webhook_processed',
        {
          eventId: result.verified.providerEventId,
          eventType: result.verified.rawEventType,
          canonicalType: result.verified.canonicalType,
          orgId: targetOrgId,
          subscriptionId: result.verified.providerSubscriptionId ?? null,
          status: result.subscription.status,
          planId: result.subscription.planId,
          cadence: result.subscription.cadence,
        }
      );
      return res.status(200).json({
        received: true,
        duplicate: result.duplicate,
        staleIgnored: result.staleIgnored,
        status: result.subscription.status,
        planId: result.subscription.planId,
        cadence: result.subscription.cadence,
      });
    } catch (err) {
      logStructured('warn', 'paypal_webhook_rejected', {
        code: err instanceof BillingConfigurationError ? err.code : 'BILLING_INTERNAL_ERROR',
        status: err instanceof BillingConfigurationError ? err.status : 500,
        error: err instanceof Error ? err.message : 'Unexpected webhook error',
      });
      return sendBillingError(res, err);
    }
  });

  // Explicitly reject removed/legacy billing provider webhooks (Paddle/Stripe/Mock)
  app.post('/api/v1/billing/webhooks/:provider', (req, res) => {
    if (!enforceBillingRateLimit(req, res, billingWebhookRateLimiter, 'billing_webhook')) return;
    return res.status(410).json({
      code: 'BILLING_PROVIDER_REMOVED',
      error: `Billing provider "${req.params.provider}" is no longer supported. Only PayPal Business webhooks (/api/v1/billing/webhooks/paypal) are active.`,
    });
  });

  // ============================================================================
  // SECURITY INTELLIGENCE & AUTONOMOUS RESPONSE INFRASTRUCTURE APIs
  // ============================================================================

  app.get('/api/v1/intelligence/overview', async (req, res) => {
    const dashAuth = await authorizeDashboardRequest(req);
    if (!dashAuth.ok) return res.status(dashAuth.status).json({ error: dashAuth.error });

    const orgId = typeof req.query.orgId === 'string' && req.query.orgId.trim() ? req.query.orgId.trim() : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(dashAuth, orgId, 'viewer');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });

    const { orgState } = orgCheck;
    const bundle = getIntelligenceSummaryAndRecommendations(orgState);
    return res.json({
      ...bundle,
      incidents: orgState.incidents.slice(0, 60),
      securityResponses: orgState.securityResponses.slice(0, 60),
    });
  });

  app.get('/api/v1/intelligence/behavior', async (req, res) => {
    const dashAuth = await authorizeDashboardRequest(req);
    if (!dashAuth.ok) return res.status(dashAuth.status).json({ error: dashAuth.error });

    const orgId = typeof req.query.orgId === 'string' && req.query.orgId.trim() ? req.query.orgId.trim() : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(dashAuth, orgId, 'viewer');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });

    const { orgState } = orgCheck;
    const agentIdFilter = typeof req.query.agentId === 'string' && req.query.agentId.trim() ? req.query.agentId.trim() : null;
    const limitVal = Math.max(10, Math.min(500, Number(req.query.limit) || 300));
    const assessments = assessAllAgentBehaviors({
      organization: orgState.organization,
      agents: agentIdFilter
        ? orgState.agents.filter((a) => a.id === agentIdFilter)
        : orgState.agents,
      policies: orgState.policies,
      events: orgState.events,
      executions: Array.from(orgState.executions.values()),
      approvals: Array.from(orgState.approvals.values()),
      baselines: orgState.baselines,
      failedAuths: orgState.failedAuthRecords,
      eventLimit: limitVal,
    });
    return res.json({ orgId, assessments });
  });

  app.get('/api/v1/intelligence/incidents', async (req, res) => {
    const dashAuth = await authorizeDashboardRequest(req);
    if (!dashAuth.ok) return res.status(dashAuth.status).json({ error: dashAuth.error });

    const orgId = typeof req.query.orgId === 'string' && req.query.orgId.trim() ? req.query.orgId.trim() : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(dashAuth, orgId, 'viewer');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });

    const statusFilter = typeof req.query.status === 'string' ? req.query.status : 'all';
    const severityFilter = typeof req.query.severity === 'string' ? req.query.severity.toUpperCase() : 'ALL';
    const limitVal = Math.max(1, Math.min(100, Number(req.query.limit) || 50));
    const offsetVal = Math.max(0, Number(req.query.offset) || 0);

    const filtered = orgCheck.orgState.incidents.filter((inc) => {
      if (statusFilter === 'active' && (inc.status === 'resolved' || inc.status === 'closed')) return false;
      if (statusFilter !== 'all' && statusFilter !== 'active' && inc.status !== statusFilter) return false;
      if (severityFilter !== 'ALL' && inc.severity !== severityFilter) return false;
      return true;
    });

    return res.json({
      orgId,
      total: filtered.length,
      limit: limitVal,
      offset: offsetVal,
      incidents: filtered.slice(offsetVal, offsetVal + limitVal),
    });
  });

  app.get('/api/v1/intelligence/incidents/:incidentId', async (req, res) => {
    const dashAuth = await authorizeDashboardRequest(req);
    if (!dashAuth.ok) return res.status(dashAuth.status).json({ error: dashAuth.error });

    const orgId = typeof req.query.orgId === 'string' && req.query.orgId.trim() ? req.query.orgId.trim() : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(dashAuth, orgId, 'viewer');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });

    const { orgState } = orgCheck;
    const incident = orgState.incidents.find((i) => i.id === req.params.incidentId);
    if (!incident) return res.status(404).json({ code: 'INCIDENT_NOT_FOUND', error: 'Security incident not found.' });

    const eventSet = new Set(incident.correlatedEventIds);
    const execSet = new Set(incident.correlatedExecutionIds);
    const approvalSet = new Set(incident.correlatedApprovalIds);
    const authSet = new Set(incident.correlatedAuthFailureIds);

    return res.json({
      incident,
      relatedEvents: orgState.events.filter((e) => eventSet.has(e.id)),
      relatedExecutions: Array.from(orgState.executions.values())
        .filter((x) => execSet.has(x.id))
        .map((x) => sanitizeExecutionForApi(x)),
      relatedApprovals: Array.from(orgState.approvals.values()).filter((a) => approvalSet.has(a.id)),
      relatedAuthFailures: orgState.failedAuthRecords.filter((f) => authSet.has(f.id)),
      responses: orgState.securityResponses.filter((r) => r.incidentId === incident.id),
    });
  });

  app.post('/api/v1/intelligence/correlate', async (req, res) => {
    const dashAuth = await authorizeDashboardRequest(req);
    if (!dashAuth.ok) return res.status(dashAuth.status).json({ error: dashAuth.error });

    const orgId = typeof req.body?.orgId === 'string' && req.body.orgId.trim() ? req.body.orgId.trim() : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(dashAuth, orgId, 'operator');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });
    const { orgState } = orgCheck;

    const result = await runTelemetryCorrelation({
      ctx: orgState,
      allowAutoResponse: req.body?.allowAutoResponse === true,
      actorUid: dashAuth.uid,
      actorEmail: dashAuth.email,
      appendAuditLog: (entry) => appendGatewayAuditLog(orgState, entry),
      notifyOperators: (eventType, summary) => {
        enqueueWebhookDlqIfConfigured(orgState, eventType, summary);
        return { queued: 1 };
      },
    });
    persistRuntimeSnapshotSync();
    return res.json({
      orgId,
      createdCount: result.createdIds.length,
      updatedCount: result.updatedIds.length,
      createdIds: result.createdIds,
      updatedIds: result.updatedIds,
      autoResponsesTriggered: result.autoResponsesTriggered,
      totalIncidents: result.incidents.length,
      agents: orgState.agents,
      policies: orgState.policies,
    });
  });

  app.patch('/api/v1/intelligence/incidents/:incidentId', async (req, res) => {
    const dashAuth = await authorizeDashboardRequest(req);
    if (!dashAuth.ok) return res.status(dashAuth.status).json({ error: dashAuth.error });

    const orgId = typeof req.body?.orgId === 'string' && req.body.orgId.trim() ? req.body.orgId.trim() : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(dashAuth, orgId, 'operator');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });
    const { orgState } = orgCheck;

    const validStatuses = new Set<IncidentStatus>([
      'detected',
      'investigating',
      'confirmed',
      'contained',
      'resolved',
      'closed',
    ]);
    const nextStatus =
      req.body?.status !== undefined
        ? validStatuses.has(req.body.status)
          ? (req.body.status as IncidentStatus)
          : null
        : undefined;
    if (nextStatus === null) {
      return res.status(400).json({ code: 'INVALID_INCIDENT_STATUS', error: 'Invalid incident status.' });
    }

    const updated = await updateIncidentRecord({
      ctx: orgState,
      incidentId: req.params.incidentId,
      actorUid: dashAuth.uid,
      actorEmail: dashAuth.email,
      status: nextStatus,
      assigneeUid: req.body?.assigneeUid,
      assigneeEmail: req.body?.assigneeEmail,
      note: typeof req.body?.note === 'string' ? req.body.note : undefined,
      appendAuditLog: (entry) => appendGatewayAuditLog(orgState, entry),
    });
    if (!updated.ok) {
      return res.status(updated.status).json({ code: updated.code, error: updated.error });
    }
    persistRuntimeSnapshotSync();
    return res.json({ updated: true, incident: updated.incident });
  });

  app.get('/api/v1/intelligence/risk', async (req, res) => {
    const dashAuth = await authorizeDashboardRequest(req);
    if (!dashAuth.ok) return res.status(dashAuth.status).json({ error: dashAuth.error });

    const orgId = typeof req.query.orgId === 'string' && req.query.orgId.trim() ? req.query.orgId.trim() : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(dashAuth, orgId, 'viewer');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });

    const { orgState } = orgCheck;
    const riskReport = evaluateDynamicRiskAssessments({
      organization: orgState.organization,
      agents: orgState.agents,
      policies: orgState.policies,
      events: orgState.events,
      executions: Array.from(orgState.executions.values()),
      approvals: Array.from(orgState.approvals.values()),
      baselines: orgState.baselines,
      failedAuths: orgState.failedAuthRecords,
      incidents: orgState.incidents,
    });
    const agentIdFilter = typeof req.query.agentId === 'string' ? req.query.agentId.trim() : '';
    return res.json({
      orgId,
      organizationRisk: riskReport.organizationRisk,
      agentRisks: agentIdFilter
        ? riskReport.agentRisks.filter((r) => r.subjectId === agentIdFilter)
        : riskReport.agentRisks,
    });
  });

  app.get('/api/v1/intelligence/recommendations', async (req, res) => {
    const dashAuth = await authorizeDashboardRequest(req);
    if (!dashAuth.ok) return res.status(dashAuth.status).json({ error: dashAuth.error });

    const orgId = typeof req.query.orgId === 'string' && req.query.orgId.trim() ? req.query.orgId.trim() : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(dashAuth, orgId, 'viewer');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });

    const bundle = getIntelligenceSummaryAndRecommendations(orgCheck.orgState);
    return res.json({
      orgId,
      responseMode: orgCheck.orgState.responsePolicy.mode,
      recommendations: bundle.recommendations,
    });
  });

  app.get('/api/v1/intelligence/response-policy', async (req, res) => {
    const dashAuth = await authorizeDashboardRequest(req);
    if (!dashAuth.ok) return res.status(dashAuth.status).json({ error: dashAuth.error });

    const orgId = typeof req.query.orgId === 'string' && req.query.orgId.trim() ? req.query.orgId.trim() : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(dashAuth, orgId, 'viewer');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });

    return res.json({ orgId, responsePolicy: orgCheck.orgState.responsePolicy });
  });

  app.put('/api/v1/intelligence/response-policy', async (req, res) => {
    const dashAuth = await authorizeDashboardRequest(req);
    if (!dashAuth.ok) return res.status(dashAuth.status).json({ error: dashAuth.error });

    const orgId = typeof req.body?.orgId === 'string' && req.body.orgId.trim() ? req.body.orgId.trim() : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(dashAuth, orgId, 'admin');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });
    const { orgState } = orgCheck;

    const result = await updateOrgResponsePolicyRecord({
      ctx: orgState,
      actorUid: dashAuth.uid,
      actorEmail: dashAuth.email,
      patch: {
        mode: req.body?.mode as ResponseMode | undefined,
        enabledActions: req.body?.enabledActions as ResponseActionType[] | undefined,
        autoContainSeverity: req.body?.autoContainSeverity as 'HIGH' | 'CRITICAL' | undefined,
        maxAutoActionsPerHour: req.body?.maxAutoActionsPerHour as number | undefined,
        requireApprovalForCriticalKeys: req.body?.requireApprovalForCriticalKeys as boolean | undefined,
      },
      appendAuditLog: (entry) => appendGatewayAuditLog(orgState, entry),
    });
    if (!result.ok) {
      return res.status(result.status).json({ code: result.code, error: result.error });
    }
    persistRuntimeSnapshotSync();
    return res.json({ updated: true, responsePolicy: result.responsePolicy });
  });

  app.get('/api/v1/intelligence/responses', async (req, res) => {
    const dashAuth = await authorizeDashboardRequest(req);
    if (!dashAuth.ok) return res.status(dashAuth.status).json({ error: dashAuth.error });

    const orgId = typeof req.query.orgId === 'string' && req.query.orgId.trim() ? req.query.orgId.trim() : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(dashAuth, orgId, 'viewer');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });

    const statusFilter = typeof req.query.status === 'string' ? req.query.status : 'all';
    const limitVal = Math.max(1, Math.min(100, Number(req.query.limit) || 50));
    const offsetVal = Math.max(0, Number(req.query.offset) || 0);
    const filtered = orgCheck.orgState.securityResponses.filter(
      (r) => statusFilter === 'all' || r.status === statusFilter
    );
    return res.json({
      orgId,
      total: filtered.length,
      responses: filtered.slice(offsetVal, offsetVal + limitVal),
    });
  });

  app.post('/api/v1/intelligence/responses/execute', async (req, res) => {
    const dashAuth = await authorizeDashboardRequest(req);
    if (!dashAuth.ok) return res.status(dashAuth.status).json({ error: dashAuth.error });

    const orgId = typeof req.body?.orgId === 'string' && req.body.orgId.trim() ? req.body.orgId.trim() : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(dashAuth, orgId, 'operator');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });
    const { orgState, role } = orgCheck;

    const targetId = typeof req.body?.targetId === 'string' ? req.body.targetId.trim() : '';
    if (!targetId) {
      return res.status(400).json({ code: 'MISSING_TARGET_ID', error: 'targetId is required.' });
    }

    const result = await executeControlledSecurityResponse({
      ctx: orgState,
      actorUid: dashAuth.uid,
      actorEmail: dashAuth.email,
      actorRole: role,
      actionType: req.body?.actionType as ResponseActionType,
      targetType: req.body?.targetType,
      targetId,
      incidentId: typeof req.body?.incidentId === 'string' ? req.body.incidentId : undefined,
      recommendationId:
        typeof req.body?.recommendationId === 'string' ? req.body.recommendationId : undefined,
      reason: typeof req.body?.reason === 'string' ? req.body.reason : undefined,
      actionPayload:
        typeof req.body?.actionPayload === 'object' && req.body.actionPayload !== null
          ? (req.body.actionPayload as Record<string, unknown>)
          : undefined,
      triggerSource: req.body?.triggerSource === 'automated' ? 'automated' : 'manual',
      appendAuditLog: (entry) => appendGatewayAuditLog(orgState, entry),
      notifyOperators: (eventType, summary) => {
        enqueueWebhookDlqIfConfigured(orgState, eventType, summary);
        return { queued: 1 };
      },
    });

    persistRuntimeSnapshotSync();
    if (!result.ok) {
      return res.status(result.status).json({
        code: result.code,
        error: result.error,
        response: result.response,
      });
    }
    return res.status(result.httpStatus).json({
      response: result.response,
      agents: orgState.agents,
      policies: orgState.policies,
    });
  });

  app.post('/api/v1/intelligence/responses/:responseId/approve', async (req, res) => {
    const dashAuth = await authorizeDashboardRequest(req);
    if (!dashAuth.ok) return res.status(dashAuth.status).json({ error: dashAuth.error });

    const orgId = typeof req.body?.orgId === 'string' && req.body.orgId.trim() ? req.body.orgId.trim() : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(dashAuth, orgId, 'admin');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });
    const { orgState, role } = orgCheck;

    const decision =
      req.body?.decision === 'rejected'
        ? 'rejected'
        : req.body?.decision === 'approved'
          ? 'approved'
          : null;
    if (!decision) {
      return res.status(400).json({ code: 'INVALID_DECISION', error: 'decision must be "approved" or "rejected".' });
    }

    const result = await approvePendingSecurityResponse({
      ctx: orgState,
      responseId: req.params.responseId,
      actorUid: dashAuth.uid,
      actorEmail: dashAuth.email,
      actorRole: role,
      decision,
      note: typeof req.body?.note === 'string' ? req.body.note : undefined,
      appendAuditLog: (entry) => appendGatewayAuditLog(orgState, entry),
      notifyOperators: (eventType, summary) => {
        enqueueWebhookDlqIfConfigured(orgState, eventType, summary);
        return { queued: 1 };
      },
    });
    persistRuntimeSnapshotSync();
    if (!result.ok) {
      return res.status(result.status).json({ code: result.code, error: result.error });
    }
    return res.json({
      response: result.response,
      agents: orgState.agents,
      policies: orgState.policies,
    });
  });

  app.post('/api/v1/intelligence/responses/:responseId/rollback', async (req, res) => {
    const dashAuth = await authorizeDashboardRequest(req);
    if (!dashAuth.ok) return res.status(dashAuth.status).json({ error: dashAuth.error });

    const orgId = typeof req.body?.orgId === 'string' && req.body.orgId.trim() ? req.body.orgId.trim() : DEMO_ORG_ID;
    const orgCheck = resolveDashboardOrg(dashAuth, orgId, 'operator');
    if (!orgCheck.ok) return res.status(orgCheck.status).json({ error: orgCheck.error });
    const { orgState, role } = orgCheck;

    const result = await rollbackExecutedSecurityResponse({
      ctx: orgState,
      responseId: req.params.responseId,
      actorUid: dashAuth.uid,
      actorEmail: dashAuth.email,
      actorRole: role,
      reason: typeof req.body?.reason === 'string' ? req.body.reason : undefined,
      appendAuditLog: (entry) => appendGatewayAuditLog(orgState, entry),
    });
    persistRuntimeSnapshotSync();
    if (!result.ok) {
      return res.status(result.status).json({ code: result.code, error: result.error });
    }
    return res.json({
      rolledBack: true,
      summary: result.summary,
      response: result.response,
      agents: orgState.agents,
      policies: orgState.policies,
    });
  });

  app.use('/api', (req, res) => {
    return res.status(404).json({
      code: 'NOT_FOUND',
      error: 'API endpoint not found.',
      path: req.originalUrl,
    });
  });

  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (res.headersSent) {
        return next(err);
      }
      const errObj = err as { type?: string; status?: number; message?: string };
      if (errObj?.type === 'entity.parse.failed' || (err instanceof SyntaxError && errObj?.status === 400)) {
        return res.status(400).json({
          code: 'INVALID_JSON_BODY',
          error: 'Malformed JSON request body.',
        });
      }
      if (errObj?.type === 'entity.too.large' || errObj?.status === 413) {
        return res.status(413).json({
          code: 'PAYLOAD_TOO_LARGE',
          error: 'Request payload exceeds 128kb limit.',
        });
      }
      logStructured('error', 'unhandled_express_error', {
        error: err instanceof Error ? err.message : 'Unknown error',
      });
      return res.status(500).json({
        code: 'INTERNAL_SERVER_ERROR',
        error: 'Internal control-plane error.',
      });
    }
  );

  if (options?.serveFrontend !== false) {
    if (process.env.NODE_ENV !== 'production') {
      const vitePkgName = 'vite';
      const { createServer: createViteServer } = await import(/* @vite-ignore */ vitePkgName);
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } else {
      const distDir = path.resolve(SERVER_BASE_DIR, 'dist');
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  return app;
}

export async function startServer(): Promise<void> {
  const app = await createSentinelApp({ serveFrontend: true });

  if (process.env.NODE_ENV === 'production' && isDemoAuthEnabled()) {
    logStructured('warn', 'demo_auth_enabled_in_production', {
      note: 'SENTINEL_ALLOW_DEMO_AUTH is enabled while NODE_ENV=production; disable demo auth before exposing to external tenants.',
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    logStructured('info', 'server_started', { port: PORT, version: APP_VERSION });
  });

  const gracefulShutdown = () => {
    persistRuntimeSnapshotSync();
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 1000).unref();
  };
  process.once('SIGTERM', gracefulShutdown);
  process.once('SIGINT', gracefulShutdown);
}

const isDirectEntry = (() => {
  if (isServerlessRuntime() || !process.argv[1]) return false;
  try {
    if (typeof import.meta !== 'undefined' && typeof import.meta.url === 'string' && import.meta.url) {
      return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
    }
  } catch {
    return false;
  }
  return false;
})();

if (isDirectEntry) {
  startServer().catch((err) => {
    console.error('Failed to start SENTINEL server:', err);
    process.exit(1);
  });
}
