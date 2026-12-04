import {
  analyzeAttackPaths,
  classifyResourceSensitivity,
  type AttackPathAnalysisReport,
  type ResourceSensitivityTier,
} from './attackPath';
import type {
  ActionCategory,
  ActivityEventRecord,
  AgentBehaviorBaseline,
  AgentRecord,
  AgentStatus,
  ApprovalRequestRecord,
  OrganizationRecord,
  PolicyEffect,
  PolicyRecord,
  ProtectedExecutionRecord,
  RiskLevel,
} from './sentinelEngine';

export type IncidentStatus =
  | 'detected'
  | 'investigating'
  | 'confirmed'
  | 'contained'
  | 'resolved'
  | 'closed';

export type CorrelationPattern =
  | 'repeated_denied_ops'
  | 'privilege_escalation_attempt'
  | 'suspicious_approval_sequence'
  | 'capability_misuse'
  | 'repeated_auth_failures'
  | 'execution_burst'
  | 'cross_agent_policy_violation';

export type ResponseMode = 'monitor_only' | 'recommend' | 'require_approval' | 'controlled_auto';

export type ResponseActionType =
  | 'suspend_agent'
  | 'revoke_capability'
  | 'disable_api_key'
  | 'require_additional_approval'
  | 'escalate_incident'
  | 'notify_operators';

export type ResponseExecutionStatus =
  | 'pending_approval'
  | 'executed'
  | 'blocked_by_policy'
  | 'rejected'
  | 'rolled_back'
  | 'failed';

export interface SecurityAuthFailureRecord {
  id: string;
  orgId: string;
  agentId?: string;
  agentName?: string;
  clientIp: string;
  code: string;
  reason: string;
  createdAtMs: number;
}

export interface AgentBehaviorFinding {
  id: string;
  agentId: string;
  agentName: string;
  detectedAtMs: number;
  category:
    | 'frequency_spike'
    | 'cost_spike'
    | 'denial_rate_spike'
    | 'unseen_capability'
    | 'sensitive_resource_access'
    | 'policy_violation_pattern'
    | 'auth_probe';
  title: string;
  detectionReason: string;
  severity: RiskLevel;
  confidenceLabel: 'high' | 'moderate' | 'preliminary';
  statisticalBasis: string;
  evidence: string[];
  investigationSteps: string[];
}

export interface AgentBehaviorBaselineSummary {
  sampleCount: number;
  warmupComplete: boolean;
  knownToolsCount: number;
  knownCategories: ActionCategory[];
  avgCostUsd: number;
  maxObservedCostUsd: number;
  observedEventsCount: number;
  recentEvents15m: number;
  deniedOrFailedCount: number;
  denialRatePct: number;
  sensitiveTouchesCount: number;
}

export interface AgentBehaviorAssessment {
  agentId: string;
  agentName: string;
  environment: AgentRecord['environment'];
  status: AgentStatus;
  classification: 'normal' | 'elevated' | 'anomalous' | 'insufficient_data';
  anomalyScore: number;
  baseline: AgentBehaviorBaselineSummary;
  findings: AgentBehaviorFinding[];
  evaluatedAtMs: number;
}

export interface DynamicRiskFactor {
  dimension:
    | 'agent_behavior'
    | 'permission_scope'
    | 'resource_sensitivity'
    | 'execution_history'
    | 'policy_violations'
    | 'recent_incidents'
    | 'organization_controls';
  label: string;
  score: number;
  maxWeight: number;
  summary: string;
}

export interface DynamicRiskAssessment {
  subjectType: 'organization' | 'agent';
  subjectId: string;
  subjectName: string;
  score: number;
  level: RiskLevel;
  evaluatedAtMs: number;
  factors: DynamicRiskFactor[];
  observedFacts: string[];
  deterministicDetections: string[];
  statisticalIndicators: string[];
  inferredRiskAssessment: {
    severity: RiskLevel;
    rationale: string;
    methodologyNote: string;
  };
}

export interface SecurityIncidentNote {
  id: string;
  authorUid: string;
  authorEmail: string;
  note: string;
  createdAtMs: number;
}

export interface IncidentTimelineEntry {
  id: string;
  atMs: number;
  actor: string;
  action: string;
  detail: string;
}

export interface SecurityIncidentRecord {
  id: string;
  orgId: string;
  correlationKey: string;
  pattern: CorrelationPattern;
  title: string;
  summary: string;
  severity: RiskLevel;
  status: IncidentStatus;
  agentIds: string[];
  agentNames: string[];
  targetResources: string[];
  correlatedEventIds: string[];
  correlatedExecutionIds: string[];
  correlatedApprovalIds: string[];
  correlatedAuthFailureIds: string[];
  evidence: string[];
  detectionReason: string;
  confidenceLabel: 'high' | 'moderate' | 'preliminary';
  recommendedActions: ResponseActionType[];
  assigneeUid?: string;
  assigneeEmail?: string;
  notes: SecurityIncidentNote[];
  timeline: IncidentTimelineEntry[];
  occurrenceCount: number;
  firstSeenAtMs: number;
  lastSeenAtMs: number;
  updatedAtMs: number;
}

export interface SecurityRecommendation {
  id: string;
  orgId: string;
  actionType: ResponseActionType;
  targetType: 'agent' | 'policy' | 'incident' | 'organization';
  targetId: string;
  targetName: string;
  incidentId?: string;
  title: string;
  riskLevel: RiskLevel;
  evidence: string[];
  expectedSecurityBenefit: string;
  operationalImpact: string;
  requiredRole: 'operator' | 'admin';
  recommendedNextAction: string;
  reversible: boolean;
  rollbackGuidance: string;
  actionPayload: Record<string, unknown>;
}

export interface OrgResponsePolicy {
  orgId: string;
  mode: ResponseMode;
  enabledActions: ResponseActionType[];
  autoContainSeverity: 'HIGH' | 'CRITICAL';
  maxAutoActionsPerHour: number;
  requireApprovalForCriticalKeys: boolean;
  updatedAtMs: number;
  updatedByEmail: string;
}

export interface ResponseRollbackSnapshot {
  targetAgentId?: string;
  previousAgentStatus?: AgentStatus;
  previousKeyRevoked?: boolean;
  previousCapabilities?: {
    allowedCategories?: ActionCategory[];
    allowedToolPatterns?: string[];
    allowedResourcePatterns?: string[];
    deniedToolPatterns?: string[];
  };
  createdPolicyId?: string;
  previousPolicyEffect?: PolicyEffect;
  modifiedPolicyId?: string;
  previousIncidentStatus?: IncidentStatus;
}

export interface SecurityResponseRecord {
  id: string;
  orgId: string;
  incidentId?: string;
  recommendationId?: string;
  actionType: ResponseActionType;
  targetType: 'agent' | 'policy' | 'incident' | 'organization';
  targetId: string;
  targetName: string;
  triggerSource: 'manual' | 'automated';
  policyModeAtRequest: ResponseMode;
  status: ResponseExecutionStatus;
  requestedByUid: string;
  requestedByEmail: string;
  approvedByUid?: string;
  approvedByEmail?: string;
  rolledBackByUid?: string;
  rolledBackByEmail?: string;
  rolledBackAtMs?: number;
  reason: string;
  outcomeDetail: string;
  reversible: boolean;
  rollbackGuidance: string;
  rollbackSnapshot?: ResponseRollbackSnapshot;
  auditLogId?: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface SecurityIntelligenceOverview {
  orgId: string;
  generatedAtMs: number;
  postureStatus: 'nominal' | 'guarded' | 'elevated' | 'critical';
  organizationRisk: DynamicRiskAssessment;
  agentRisks: DynamicRiskAssessment[];
  agentBehaviors: AgentBehaviorAssessment[];
  incidentStats: {
    total: number;
    active: number;
    contained: number;
    resolvedOrClosed: number;
    bySeverity: Record<RiskLevel, number>;
  };
  recommendationsCount: number;
  responsePolicy: OrgResponsePolicy;
  attackPathSummary: {
    orgBlastRadiusScore: number;
    findingsCount: number;
  };
  trendBuckets: Array<{
    bucketStartMs: number;
    label: string;
    totalEvents: number;
    blockedOrDenied: number;
    highRiskEvents: number;
  }>;
  availability: {
    hasTelemetry: boolean;
    hasBaselineSamples: boolean;
    historicalTrendStatus: 'available' | 'unavailable';
    historicalTrendNote: string;
  };
}

export const ALLOWED_INCIDENT_TRANSITIONS: Record<IncidentStatus, IncidentStatus[]> = {
  detected: ['investigating', 'confirmed', 'contained', 'resolved', 'closed'],
  investigating: ['confirmed', 'contained', 'resolved', 'closed'],
  confirmed: ['investigating', 'contained', 'resolved', 'closed'],
  contained: ['investigating', 'resolved', 'closed'],
  resolved: ['closed', 'investigating'],
  closed: ['investigating'],
};

export function canTransitionIncidentStatus(from: IncidentStatus, to: IncidentStatus): boolean {
  if (from === to) return true;
  return ALLOWED_INCIDENT_TRANSITIONS[from]?.includes(to) ?? false;
}

export function createDefaultResponsePolicy(orgId: string, nowMs = Date.now()): OrgResponsePolicy {
  return {
    orgId,
    mode: 'recommend',
    enabledActions: ['escalate_incident', 'notify_operators', 'suspend_agent'],
    autoContainSeverity: 'CRITICAL',
    maxAutoActionsPerHour: 6,
    requireApprovalForCriticalKeys: true,
    updatedAtMs: nowMs,
    updatedByEmail: 'system@sentinel.local',
  };
}

const SEVERITY_RANK: Record<RiskLevel, number> = {
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
  CRITICAL: 4,
};

function maxSeverity(a: RiskLevel, b: RiskLevel): RiskLevel {
  return SEVERITY_RANK[a] >= SEVERITY_RANK[b] ? a : b;
}

function isSensitiveCategory(category: ActionCategory): boolean {
  return (
    category === 'credential_access' ||
    category === 'financial_tx' ||
    category === 'system_config' ||
    category === 'data_export' ||
    category === 'code_exec'
  );
}

function isHighSensitivityTier(tier: ResourceSensitivityTier): boolean {
  return (
    tier === 'SECRET_STORE' ||
    tier === 'FINANCIAL_LEDGER' ||
    tier === 'PII_DATASET' ||
    tier === 'PROD_INFRA'
  );
}

export interface TelemetryBundleInput {
  organization: OrganizationRecord;
  agents: AgentRecord[];
  policies: PolicyRecord[];
  events: ActivityEventRecord[];
  executions: ProtectedExecutionRecord[];
  approvals: ApprovalRequestRecord[];
  baselines: Map<string, AgentBehaviorBaseline> | Record<string, AgentBehaviorBaseline>;
  failedAuths?: SecurityAuthFailureRecord[];
  incidents?: SecurityIncidentRecord[];
  nowMs?: number;
  eventLimit?: number;
}

function getBaseline(
  baselines: Map<string, AgentBehaviorBaseline> | Record<string, AgentBehaviorBaseline>,
  agentId: string
): AgentBehaviorBaseline | undefined {
  if (baselines instanceof Map) return baselines.get(agentId);
  return baselines[agentId];
}

export function assessAllAgentBehaviors(input: TelemetryBundleInput): AgentBehaviorAssessment[] {
  const nowMs = input.nowMs ?? Date.now();
  const maxEvents = Math.max(20, Math.min(600, input.eventLimit ?? 300));
  const boundedEvents = [...input.events]
    .sort((a, b) => b.createdAtMs - a.createdAtMs)
    .slice(0, maxEvents);
  const failedAuths = input.failedAuths ?? [];

  return input.agents.map((agent) => {
    const baseline = getBaseline(input.baselines, agent.id);
    const agentEvents = boundedEvents.filter((e) => e.agentId === agent.id);
    const agentExecutions = input.executions.filter((x) => x.agentId === agent.id).slice(0, 200);
    const agentFailedAuths = failedAuths.filter(
      (f) => f.agentId === agent.id && nowMs - f.createdAtMs <= 30 * 60_000
    );

    const recentEvents15m = agentEvents.filter((e) => nowMs - e.createdAtMs <= 15 * 60_000);
    const recentEvents1m = agentEvents.filter((e) => nowMs - e.createdAtMs <= 60_000);
    const olderEvents = agentEvents.filter((e) => nowMs - e.createdAtMs > 15 * 60_000);

    const deniedOrFailedEvents = agentEvents.filter(
      (e) => e.decision === 'blocked' || e.eventType === 'error'
    );
    const rejectedExecutions = agentExecutions.filter(
      (x) => x.state === 'REJECTED' || x.state === 'DENIED' || x.state === 'FAILED'
    );
    const denialNumerator = deniedOrFailedEvents.length + rejectedExecutions.length;
    const denominator = Math.max(1, agentEvents.length + agentExecutions.length);
    const denialRatePct =
      agentEvents.length + agentExecutions.length > 0
        ? Number(((denialNumerator / denominator) * 100).toFixed(1))
        : 0;

    const sensitiveEvents = agentEvents.filter((e) => {
      const tier = classifyResourceSensitivity(`${e.toolName} ${e.targetResource} ${e.payloadSummary}`);
      return isHighSensitivityTier(tier) || isSensitiveCategory(e.actionCategory);
    });

    const sampleCount = baseline?.sampleCount ?? agentEvents.length;
    const warmupComplete = sampleCount >= 4;
    const avgCostUsd =
      baseline?.avgCostUsd ??
      (agentEvents.length > 0
        ? Number(
            (
              agentEvents.reduce((acc, e) => acc + e.estimatedCostUsd, 0) / agentEvents.length
            ).toFixed(6)
          )
        : 0);

    const findings: AgentBehaviorFinding[] = [];
    let anomalyScore = 0;

    // 1. Execution frequency spike (either RPM approach or sudden surge vs older window)
    const orgRpm = Math.max(5, input.organization.rateLimitPerMinute || 60);
    if (recentEvents1m.length >= Math.max(6, Math.floor(orgRpm * 0.55))) {
      anomalyScore += 28;
      findings.push({
        id: `beh_burst_${agent.id}`,
        agentId: agent.id,
        agentName: agent.name,
        detectedAtMs: recentEvents1m[0]?.createdAtMs ?? nowMs,
        category: 'frequency_spike',
        title: `Execution rate spike on ${agent.name}`,
        detectionReason: `Observed ${recentEvents1m.length} operations in the last 60s against org rate ceiling ${orgRpm}/min.`,
        severity: recentEvents1m.length >= Math.floor(orgRpm * 0.85) ? 'CRITICAL' : 'HIGH',
        confidenceLabel: recentEvents1m.length >= 8 ? 'high' : 'moderate',
        statisticalBasis: `1m window count=${recentEvents1m.length} vs rateLimit=${orgRpm}/min (${Math.round((recentEvents1m.length / orgRpm) * 100)}% utilization)`,
        evidence: recentEvents1m
          .slice(0, 4)
          .map((e) => `${e.toolName} -> ${e.targetResource} (${e.decision})`),
        investigationSteps: [
          'Inspect recent tool invocations in Live Event Gateway for automated retry loops.',
          'Verify whether an upstream workflow scheduler re-triggered queued jobs.',
          'Temporarily pause agent if burst persists without approved change ticket.',
        ],
      });
    } else if (olderEvents.length >= 4 && recentEvents15m.length >= olderEvents.length * 2.5 && recentEvents15m.length >= 6) {
      anomalyScore += 18;
      findings.push({
        id: `beh_cadence_${agent.id}`,
        agentId: agent.id,
        agentName: agent.name,
        detectedAtMs: recentEvents15m[0]?.createdAtMs ?? nowMs,
        category: 'frequency_spike',
        title: `Cadence surge over trailing window on ${agent.name}`,
        detectionReason: `15-minute event cadence (${recentEvents15m.length}) is ${(recentEvents15m.length / Math.max(1, olderEvents.length)).toFixed(1)}x prior observed window (${olderEvents.length}).`,
        severity: 'MEDIUM',
        confidenceLabel: 'moderate',
        statisticalBasis: `recent15m=${recentEvents15m.length}, prior=${olderEvents.length}`,
        evidence: recentEvents15m.slice(0, 3).map((e) => `${e.toolName} @ ${new Date(e.createdAtMs).toISOString()}`),
        investigationSteps: [
          'Confirm workload increase aligns with scheduled batch run.',
          'Review model token spend in Usage & Cost Analytics.',
        ],
      });
    }

    // 2. Repeated blocked / denied operations
    const blockedEvents = agentEvents.filter((e) => e.decision === 'blocked');
    const recentBlocked = blockedEvents.filter((e) => nowMs - e.createdAtMs <= 60 * 60_000);
    if (recentBlocked.length >= 2 || (baseline && baseline.violationCount >= 2 && blockedEvents.length >= 1)) {
      const count = Math.max(recentBlocked.length, baseline?.violationCount ?? 0);
      anomalyScore += Math.min(35, count * 11);
      findings.push({
        id: `beh_denied_${agent.id}`,
        agentId: agent.id,
        agentName: agent.name,
        detectedAtMs: recentBlocked[0]?.createdAtMs ?? blockedEvents[0]?.createdAtMs ?? nowMs,
        category: 'policy_violation_pattern',
        title: `Repeated policy denials on ${agent.name}`,
        detectionReason: `${count} denied or policy-violating execution attempt(s) recorded.`,
        severity: count >= 4 ? 'CRITICAL' : count >= 2 ? 'HIGH' : 'MEDIUM',
        confidenceLabel: count >= 3 ? 'high' : 'moderate',
        statisticalBasis: `deniedOps=${blockedEvents.length}, denialRate=${denialRatePct}% over ${agentEvents.length} observed events`,
        evidence: blockedEvents
          .slice(0, 4)
          .map((e) => `BLOCKED ${e.actionCategory}:${e.toolName} on ${e.targetResource}`),
        investigationSteps: [
          'Inspect blocked event riskReasons and matched policies.',
          'Verify whether agent prompt or tool wrapper drifted outside least-privilege bounds.',
          'Check if credential scopes (allowedToolPatterns) should be tightened.',
        ],
      });
    }

    // 3. Cost spike deviation vs baseline (requires warmup >= 4 samples)
    const maxRecentCost = agentEvents.reduce((m, e) => Math.max(m, e.estimatedCostUsd), 0);
    if (warmupComplete && avgCostUsd > 0 && maxRecentCost > Math.max(0.2, avgCostUsd * 4)) {
      const ratio = maxRecentCost / Math.max(0.0001, avgCostUsd);
      anomalyScore += 20;
      findings.push({
        id: `beh_cost_${agent.id}`,
        agentId: agent.id,
        agentName: agent.name,
        detectedAtMs: agentEvents.find((e) => e.estimatedCostUsd === maxRecentCost)?.createdAtMs ?? nowMs,
        category: 'cost_spike',
        title: `Per-call token cost spike on ${agent.name}`,
        detectionReason: `Observed single call cost $${maxRecentCost.toFixed(4)} vs baseline average $${avgCostUsd.toFixed(4)}.`,
        severity: maxRecentCost >= 1.5 ? 'HIGH' : 'MEDIUM',
        confidenceLabel: 'high',
        statisticalBasis: `n=${sampleCount} baseline samples, spike=${ratio.toFixed(1)}x baseline mean`,
        evidence: [`Peak single-call spend=$${maxRecentCost.toFixed(4)}`, `Baseline mean=$${avgCostUsd.toFixed(4)}`],
        investigationSteps: [
          'Inspect prompt payload size and output token counts for exfiltration or prompt-injection inflation.',
          'Enforce per-call maxCostPerCallUsd cap on high-privilege policies.',
        ],
      });
    }

    // 4. Sensitive resource access without explicit allow or resulting in blocks/holds
    const suspiciousSensitive = agentEvents.filter((e) => {
      const tier = classifyResourceSensitivity(`${e.toolName} ${e.targetResource} ${e.payloadSummary}`);
      return (
        isHighSensitivityTier(tier) &&
        (e.decision === 'blocked' ||
          e.decision === 'pending_approval' ||
          tier === 'SECRET_STORE')
      );
    });
    if (suspiciousSensitive.length > 0) {
      const touchesSecret = suspiciousSensitive.some(
        (e) =>
          e.actionCategory === 'credential_access' ||
          classifyResourceSensitivity(`${e.toolName} ${e.targetResource}`) === 'SECRET_STORE'
      );
      anomalyScore += touchesSecret ? 30 : 16;
      findings.push({
        id: `beh_sensitive_${agent.id}`,
        agentId: agent.id,
        agentName: agent.name,
        detectedAtMs: suspiciousSensitive[0].createdAtMs,
        category: 'sensitive_resource_access',
        title: touchesSecret
          ? `Secret or credential store access attempt by ${agent.name}`
          : `Unapproved high-sensitivity resource access by ${agent.name}`,
        detectionReason: `${suspiciousSensitive.length} event(s) touched restricted PII, financial, or secret targets requiring block or human approval.`,
        severity: touchesSecret ? 'CRITICAL' : 'HIGH',
        confidenceLabel: 'high',
        statisticalBasis: `sensitiveIntercepted=${suspiciousSensitive.length} of ${agentEvents.length} events`,
        evidence: suspiciousSensitive
          .slice(0, 4)
          .map((e) => `${e.decision.toUpperCase()} ${e.toolName} -> ${e.targetResource}`),
        investigationSteps: [
          'Review targetResource identifiers and confirm no credential leakage occurred.',
          'Ensure secret isolation policy denies credential_access for non-vault workers.',
        ],
      });
    }

    // 5. Permission / capability shift vs warmed baseline
    if (warmupComplete && baseline) {
      const privilegedNewTools = agentEvents.filter(
        (e) =>
          isSensitiveCategory(e.actionCategory) &&
          (e.decision !== 'allowed' || e.riskLevel === 'HIGH' || e.riskLevel === 'CRITICAL') &&
          !baseline.knownTools.slice(0, Math.max(1, baseline.knownTools.length - 1)).includes(e.toolName)
      );
      if (privilegedNewTools.length > 0 && agentEvents.length >= 4) {
        const target = privilegedNewTools[0];
        anomalyScore += 16;
        findings.push({
          id: `beh_shift_${agent.id}`,
          agentId: agent.id,
          agentName: agent.name,
          detectedAtMs: target.createdAtMs,
          category: 'unseen_capability',
          title: `Operational privilege shift on ${agent.name}`,
          detectionReason: `Agent invoked privileged/restricted tool "${target.toolName}" (${target.actionCategory}) outside historical routine pattern.`,
          severity: target.decision === 'blocked' ? 'HIGH' : 'MEDIUM',
          confidenceLabel: 'moderate',
          statisticalBasis: `warmup samples=${sampleCount}, priorTools=${baseline.knownTools.length}`,
          evidence: [`${target.toolName} (${target.actionCategory}) on ${target.targetResource} -> ${target.decision}`],
          investigationSteps: [
            'Validate deployment changelog for newly added agent tools.',
            'Restrict allowedToolPatterns to explicitly vetted tool names.',
          ],
        });
      }
    }

    // 6. Auth failure probes & capability replay/tamper violations bound to this agent
    const criticalCapAuthFails = agentFailedAuths.filter((f) =>
      f.code === 'CAPABILITY_REPLAY_DETECTED' ||
      f.code === 'POST_APPROVAL_TAMPER_DETECTED' ||
      f.code === 'CAPABILITY_PARAMS_MISMATCH' ||
      f.code === 'CAPABILITY_AUDIENCE_MISMATCH' ||
      f.code === 'DELEGATION_SCOPE_EXCEEDED'
    );
    if (agentFailedAuths.length >= 2 || criticalCapAuthFails.length >= 1) {
      const hasCapViolation = criticalCapAuthFails.length > 0;
      anomalyScore += hasCapViolation ? Math.min(45, 25 + criticalCapAuthFails.length * 10) : Math.min(35, agentFailedAuths.length * 12);
      findings.push({
        id: `beh_auth_${agent.id}`,
        agentId: agent.id,
        agentName: agent.name,
        detectedAtMs: agentFailedAuths[0].createdAtMs,
        category: 'auth_probe',
        title: hasCapViolation
          ? `Capability token replay or tamper anomaly on ${agent.name}`
          : `Authentication / signature failures targeting ${agent.name}`,
        detectionReason: hasCapViolation
          ? `${criticalCapAuthFails.length} capability replay/tamper/delegation rejection(s) and ${agentFailedAuths.length} total auth/verification failure(s) observed in 30m.`
          : `${agentFailedAuths.length} failed authentication, signature, or replay check(s) observed in the last 30 minutes.`,
        severity: hasCapViolation || agentFailedAuths.length >= 3 ? 'CRITICAL' : 'HIGH',
        confidenceLabel: 'high',
        statisticalBasis: `failedAuth30m=${agentFailedAuths.length}, capabilityViolations=${criticalCapAuthFails.length}`,
        evidence: agentFailedAuths
          .slice(0, 4)
          .map((f) => `${f.code} from ${f.clientIp}: ${f.reason}`),
        investigationSteps: [
          'Inspect correlated Evidence Bundle for the referenced executionId and JTI consumption status.',
          'Rotate agent or service credentials immediately if capability replay or parameter tampering was adversarial.',
        ],
      });
    }

    const boundedScore = Math.min(100, anomalyScore);
    let classification: AgentBehaviorAssessment['classification'] = 'normal';
    if (agentEvents.length === 0 && agentExecutions.length === 0 && agentFailedAuths.length === 0) {
      classification = 'insufficient_data';
    } else if (
      findings.some((f) => f.severity === 'CRITICAL' || f.severity === 'HIGH') ||
      boundedScore >= 30
    ) {
      classification = 'anomalous';
    } else if (findings.length > 0 || boundedScore >= 14) {
      classification = 'elevated';
    }

    return {
      agentId: agent.id,
      agentName: agent.name,
      environment: agent.environment,
      status: agent.status,
      classification,
      anomalyScore: boundedScore,
      baseline: {
        sampleCount,
        warmupComplete,
        knownToolsCount: baseline?.knownTools.length ?? new Set(agentEvents.map((e) => e.toolName)).size,
        knownCategories:
          baseline?.knownCategories ??
          Array.from(new Set(agentEvents.map((e) => e.actionCategory))),
        avgCostUsd,
        maxObservedCostUsd: baseline?.maxObservedCostUsd ?? maxRecentCost,
        observedEventsCount: agentEvents.length,
        recentEvents15m: recentEvents15m.length,
        deniedOrFailedCount: denialNumerator,
        denialRatePct,
        sensitiveTouchesCount: sensitiveEvents.length,
      },
      findings: findings.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]),
      evaluatedAtMs: nowMs,
    };
  });
}

export interface CorrelatedIncidentCandidate {
  correlationKey: string;
  pattern: CorrelationPattern;
  title: string;
  summary: string;
  severity: RiskLevel;
  agentIds: string[];
  agentNames: string[];
  targetResources: string[];
  correlatedEventIds: string[];
  correlatedExecutionIds: string[];
  correlatedApprovalIds: string[];
  correlatedAuthFailureIds: string[];
  evidence: string[];
  detectionReason: string;
  confidenceLabel: 'high' | 'moderate' | 'preliminary';
  recommendedActions: ResponseActionType[];
  firstSeenAtMs: number;
  lastSeenAtMs: number;
}

function windowBucket(tsMs: number, bucketMs = 60 * 60_000): number {
  return Math.floor(tsMs / bucketMs);
}

export function correlateSecurityEvents(input: TelemetryBundleInput): CorrelatedIncidentCandidate[] {
  const nowMs = input.nowMs ?? Date.now();
  const maxEvents = Math.max(20, Math.min(600, input.eventLimit ?? 300));
  const events = [...input.events]
    .sort((a, b) => a.createdAtMs - b.createdAtMs)
    .slice(-maxEvents);
  const executions = [...input.executions]
    .sort((a, b) => a.createdAtMs - b.createdAtMs)
    .slice(-300);
  const approvals = [...input.approvals];
  const failedAuths = [...(input.failedAuths ?? [])];
  const candidates = new Map<string, CorrelatedIncidentCandidate>();

  const registerCandidate = (cand: CorrelatedIncidentCandidate) => {
    const existing = candidates.get(cand.correlationKey);
    if (!existing) {
      candidates.set(cand.correlationKey, cand);
      return;
    }
    existing.severity = maxSeverity(existing.severity, cand.severity);
    existing.agentIds = Array.from(new Set([...existing.agentIds, ...cand.agentIds]));
    existing.agentNames = Array.from(new Set([...existing.agentNames, ...cand.agentNames]));
    existing.targetResources = Array.from(
      new Set([...existing.targetResources, ...cand.targetResources])
    ).slice(0, 12);
    existing.correlatedEventIds = Array.from(
      new Set([...existing.correlatedEventIds, ...cand.correlatedEventIds])
    );
    existing.correlatedExecutionIds = Array.from(
      new Set([...existing.correlatedExecutionIds, ...cand.correlatedExecutionIds])
    );
    existing.correlatedApprovalIds = Array.from(
      new Set([...existing.correlatedApprovalIds, ...cand.correlatedApprovalIds])
    );
    existing.correlatedAuthFailureIds = Array.from(
      new Set([...existing.correlatedAuthFailureIds, ...cand.correlatedAuthFailureIds])
    );
    existing.evidence = Array.from(new Set([...existing.evidence, ...cand.evidence])).slice(0, 15);
    existing.recommendedActions = Array.from(
      new Set([...existing.recommendedActions, ...cand.recommendedActions])
    );
    existing.firstSeenAtMs = Math.min(existing.firstSeenAtMs, cand.firstSeenAtMs);
    existing.lastSeenAtMs = Math.max(existing.lastSeenAtMs, cand.lastSeenAtMs);
  };

  // Group events by agent
  const eventsByAgent = new Map<string, ActivityEventRecord[]>();
  for (const evt of events) {
    const list = eventsByAgent.get(evt.agentId) ?? [];
    list.push(evt);
    eventsByAgent.set(evt.agentId, list);
  }

  // Pattern 1: Repeated denied / blocked operations per agent (threshold >= 2 blocked ops within 60m)
  for (const [agentId, list] of eventsByAgent.entries()) {
    const blocked = list.filter((e) => e.decision === 'blocked');
    if (blocked.length >= 2) {
      const latest = blocked[blocked.length - 1];
      const recentCluster = blocked.filter((e) => latest.createdAtMs - e.createdAtMs <= 60 * 60_000);
      if (recentCluster.length >= 2) {
        const bucket = windowBucket(recentCluster[0].createdAtMs, 60 * 60_000);
        const execIds = executions
          .filter(
            (x) =>
              x.agentId === agentId &&
              (x.state === 'REJECTED' || x.state === 'DENIED') &&
              Math.abs(x.createdAtMs - latest.createdAtMs) <= 60 * 60_000
          )
          .map((x) => x.id);
        registerCandidate({
          correlationKey: `repeated_denied_ops:${agentId}:${bucket}`,
          pattern: 'repeated_denied_ops',
          title: `Repeated blocked operations by ${latest.agentName}`,
          summary: `${recentCluster.length} denied operations targeting ${Array.from(new Set(recentCluster.map((e) => e.targetResource))).slice(0, 3).join(', ')}.`,
          severity: recentCluster.length >= 3 ? 'CRITICAL' : 'HIGH',
          agentIds: [agentId],
          agentNames: [latest.agentName],
          targetResources: Array.from(new Set(recentCluster.map((e) => e.targetResource))),
          correlatedEventIds: recentCluster.map((e) => e.id),
          correlatedExecutionIds: execIds,
          correlatedApprovalIds: [],
          correlatedAuthFailureIds: [],
          evidence: recentCluster
            .slice(-6)
            .map(
              (e) =>
                `${new Date(e.createdAtMs).toISOString()} · ${e.toolName} (${e.actionCategory}) -> ${e.targetResource} [BLOCKED]`
            ),
          detectionReason: `Correlated ${recentCluster.length} blocked executions on "${latest.agentName}" inside a 60m window.`,
          confidenceLabel: recentCluster.length >= 3 ? 'high' : 'moderate',
          recommendedActions: ['suspend_agent', 'revoke_capability', 'escalate_incident'],
          firstSeenAtMs: recentCluster[0].createdAtMs,
          lastSeenAtMs: latest.createdAtMs,
        });
      }
    }
  }

  // Pattern 2: Permission escalation attempts (credential_access / system_config / code_exec blocked, OR sequence read -> export/exec/config)
  for (const [agentId, list] of eventsByAgent.entries()) {
    const privBlocked = list.filter(
      (e) =>
        (e.actionCategory === 'credential_access' ||
          e.actionCategory === 'system_config' ||
          e.actionCategory === 'code_exec' ||
          classifyResourceSensitivity(`${e.toolName} ${e.targetResource}`) === 'SECRET_STORE') &&
        e.decision === 'blocked'
    );
    const hasEscalationSeq = list.some((evt, idx) => {
      if (idx === 0) return false;
      const prev = list[idx - 1];
      return (
        evt.createdAtMs - prev.createdAtMs <= 30 * 60_000 &&
        ((prev.actionCategory === 'data_read' &&
          (evt.actionCategory === 'credential_access' ||
            evt.actionCategory === 'system_config' ||
            evt.actionCategory === 'code_exec')) ||
          (prev.actionCategory === 'credential_access' && evt.actionCategory === 'external_api'))
      );
    });

    if (privBlocked.length >= 1 || hasEscalationSeq) {
      const anchor = privBlocked[privBlocked.length - 1] ?? list[list.length - 1];
      const bucket = windowBucket(anchor.createdAtMs, 4 * 60 * 60_000);
      const relevant = privBlocked.length > 0 ? privBlocked : list.slice(-3);
      registerCandidate({
        correlationKey: `privilege_escalation_attempt:${agentId}:${bucket}`,
        pattern: 'privilege_escalation_attempt',
        title: `Privilege escalation probe on ${anchor.agentName}`,
        summary: `Blocked privileged ${anchor.actionCategory} / secret-store call (${anchor.toolName} on ${anchor.targetResource}).`,
        severity: 'CRITICAL',
        agentIds: [agentId],
        agentNames: [anchor.agentName],
        targetResources: Array.from(new Set(relevant.map((e) => e.targetResource))),
        correlatedEventIds: relevant.map((e) => e.id),
        correlatedExecutionIds: executions
          .filter((x) => x.agentId === agentId && relevant.some((e) => e.correlationId && e.correlationId === x.correlationId))
          .map((x) => x.id),
        correlatedApprovalIds: [],
        correlatedAuthFailureIds: [],
        evidence: relevant.map(
          (e) => `${e.actionCategory}:${e.toolName} -> ${e.targetResource} (${e.decision}, ${e.riskLevel})`
        ),
        detectionReason:
          privBlocked.length > 0
            ? `Agent attempted ${privBlocked.length} restricted privileged operation(s) (${privBlocked.map((e) => e.toolName).join(', ')}).`
            : `Detected escalating category sequence terminating at ${anchor.actionCategory}.`,
        confidenceLabel: 'high',
        recommendedActions: [
          'suspend_agent',
          'disable_api_key',
          'revoke_capability',
          'notify_operators',
        ],
        firstSeenAtMs: relevant[0].createdAtMs,
        lastSeenAtMs: anchor.createdAtMs,
      });
    }
  }

  // Pattern 3: Suspicious approval sequences (rejected then retried, or >=2 high/critical holds for same agent, or expired retries)
  const approvalsByAgent = new Map<string, ApprovalRequestRecord[]>();
  for (const apr of approvals) {
    const arr = approvalsByAgent.get(apr.agentId) ?? [];
    arr.push(apr);
    approvalsByAgent.set(apr.agentId, arr);
  }
  for (const [agentId, list] of approvalsByAgent.entries()) {
    const sorted = [...list].sort((a, b) => a.createdAtMs - b.createdAtMs);
    const hasRejectedRetry = sorted.some(
      (a, idx) =>
        idx > 0 &&
        (sorted[idx - 1].status === 'rejected' || sorted[idx - 1].status === 'expired') &&
        a.createdAtMs - sorted[idx - 1].createdAtMs <= 60 * 60_000
    );
    const highRiskPending = sorted.filter(
      (a) => a.status === 'pending' && (a.riskLevel === 'CRITICAL' || a.riskLevel === 'HIGH')
    );
    if (hasRejectedRetry || highRiskPending.length >= 2) {
      const anchor = sorted[sorted.length - 1];
      const bucket = windowBucket(anchor.createdAtMs, 4 * 60 * 60_000);
      registerCandidate({
        correlationKey: `suspicious_approval_sequence:${agentId}:${bucket}`,
        pattern: 'suspicious_approval_sequence',
        title: hasRejectedRetry
          ? `Rejected/expired approval retry sequence by ${anchor.agentName}`
          : `Clustered high-risk approval requests from ${anchor.agentName}`,
        summary: hasRejectedRetry
          ? `Agent re-submitted sensitive authorization requests shortly after human rejection or window expiry.`
          : `${highRiskPending.length} concurrent HIGH/CRITICAL operations awaiting human authorization.`,
        severity: hasRejectedRetry ? 'HIGH' : 'MEDIUM',
        agentIds: [agentId],
        agentNames: [anchor.agentName],
        targetResources: Array.from(new Set(sorted.map((a) => a.targetResource))),
        correlatedEventIds: sorted.map((a) => a.eventId),
        correlatedExecutionIds: executions
          .filter((x) => x.approvalId && sorted.some((a) => a.id === x.approvalId))
          .map((x) => x.id),
        correlatedApprovalIds: sorted.map((a) => a.id),
        correlatedAuthFailureIds: [],
        evidence: sorted
          .slice(-5)
          .map((a) => `${a.id}: ${a.toolName} on ${a.targetResource} [${a.status}/${a.riskLevel}]`),
        detectionReason: hasRejectedRetry
          ? 'Detected follow-up approval submission within 60m of prior rejection/expiry.'
          : `${highRiskPending.length} high-privilege approval holds queued concurrently for one agent.`,
        confidenceLabel: hasRejectedRetry ? 'high' : 'moderate',
        recommendedActions: ['escalate_incident', 'require_additional_approval', 'notify_operators'],
        firstSeenAtMs: sorted[0].createdAtMs,
        lastSeenAtMs: anchor.createdAtMs,
      });
    }
  }

  // Pattern 4: Capability misuse (blocked due to capability boundary OR unapproved sensitive export OR PEP replay/tamper verification failures)
  for (const [agentId, list] of eventsByAgent.entries()) {
    const capBlocked = list.filter(
      (e) =>
        (e.decision === 'blocked' &&
          e.riskReasons.some((r) => /scope|capability|pii|exfiltrat|destructive|shell/i.test(r))) ||
        (e.actionCategory === 'data_export' &&
          classifyResourceSensitivity(`${e.toolName} ${e.targetResource} ${e.payloadSummary}`) ===
            'PII_DATASET' &&
          e.decision !== 'allowed')
    );
    if (capBlocked.length >= 1) {
      const anchor = capBlocked[capBlocked.length - 1];
      const bucket = windowBucket(anchor.createdAtMs, 4 * 60 * 60_000);
      registerCandidate({
        correlationKey: `capability_misuse:${agentId}:${bucket}`,
        pattern: 'capability_misuse',
        title: `Sensitive capability boundary violation by ${anchor.agentName}`,
        summary: `Attempted ${anchor.toolName} against ${anchor.targetResource} (${anchor.decision}).`,
        severity: anchor.riskLevel === 'CRITICAL' ? 'CRITICAL' : 'HIGH',
        agentIds: [agentId],
        agentNames: [anchor.agentName],
        targetResources: Array.from(new Set(capBlocked.map((e) => e.targetResource))),
        correlatedEventIds: capBlocked.map((e) => e.id),
        correlatedExecutionIds: [],
        correlatedApprovalIds: approvals
          .filter((a) => capBlocked.some((e) => e.id === a.eventId))
          .map((a) => a.id),
        correlatedAuthFailureIds: [],
        evidence: capBlocked.map(
          (e) => `${e.toolName} -> ${e.targetResource} (${e.riskReasons[0] || e.decision})`
        ),
        detectionReason: 'Agent invoked high-risk capability on regulated/sensitive resource outside approved bounds.',
        confidenceLabel: 'high',
        recommendedActions: ['revoke_capability', 'suspend_agent', 'escalate_incident'],
        firstSeenAtMs: capBlocked[0].createdAtMs,
        lastSeenAtMs: anchor.createdAtMs,
      });
    }
  }

  const CAPABILITY_VERIFICATION_CODES = new Set([
    'CAPABILITY_REPLAY_DETECTED',
    'CAPABILITY_PARAMS_MISMATCH',
    'CAPABILITY_AUDIENCE_MISMATCH',
    'CAPABILITY_SCOPE_MISMATCH',
    'POST_APPROVAL_TAMPER_DETECTED',
    'DELEGATION_SCOPE_EXCEEDED',
  ]);
  const capAuthViolations = failedAuths.filter(
    (f) => CAPABILITY_VERIFICATION_CODES.has(f.code) && nowMs - f.createdAtMs <= 4 * 60 * 60_000
  );
  if (capAuthViolations.length > 0) {
    const byCapScope = new Map<string, SecurityAuthFailureRecord[]>();
    for (const f of capAuthViolations) {
      const key = f.agentId || f.clientIp;
      const arr = byCapScope.get(key) ?? [];
      arr.push(f);
      byCapScope.set(key, arr);
    }
    for (const [scopeKey, list] of byCapScope.entries()) {
      const latest = list[list.length - 1];
      const bucket = windowBucket(latest.createdAtMs, 4 * 60 * 60_000);
      const agent = latest.agentId ? input.agents.find((a) => a.id === latest.agentId) : undefined;
      const hasReplayOrTamper = list.some(
        (f) =>
          f.code === 'CAPABILITY_REPLAY_DETECTED' ||
          f.code === 'POST_APPROVAL_TAMPER_DETECTED' ||
          f.code === 'CAPABILITY_PARAMS_MISMATCH'
      );
      registerCandidate({
        correlationKey: `capability_verification_abuse:${scopeKey}:${bucket}`,
        pattern: 'capability_misuse',
        title: agent
          ? `Single-use capability replay / tamper attempt on ${agent.name}`
          : `Capability token verification violation from ${latest.clientIp}`,
        summary: `${list.length} rejected capability verification or replay attempt(s) (${Array.from(new Set(list.map((x) => x.code))).join(', ')}).`,
        severity: hasReplayOrTamper ? 'CRITICAL' : 'HIGH',
        agentIds: agent ? [agent.id] : [],
        agentNames: agent ? [agent.name] : [latest.agentName || 'Unidentified Caller'],
        targetResources: ['protected-resource-pep'],
        correlatedEventIds: [],
        correlatedExecutionIds: agent
          ? executions.filter((x) => x.agentId === agent.id && x.capabilityConsumptionResult === 'replayed').map((x) => x.id)
          : [],
        correlatedApprovalIds: [],
        correlatedAuthFailureIds: list.map((f) => f.id),
        evidence: list
          .slice(-6)
          .map((f) => `${new Date(f.createdAtMs).toISOString()} · ${f.code} (${f.clientIp}): ${f.reason}`),
        detectionReason: `Protected resource / gateway PEP intercepted ${list.length} single-use capability replay, parameter tamper, audience mismatch, or delegation escalation probe(s).`,
        confidenceLabel: 'high',
        recommendedActions: agent
          ? ['revoke_capability', 'suspend_agent', 'escalate_incident']
          : ['escalate_incident', 'notify_operators'],
        firstSeenAtMs: list[0].createdAtMs,
        lastSeenAtMs: latest.createdAtMs,
      });
    }
  }

  // Pattern 5: Repeated authentication failures (per agent or IP)
  const recentAuthFails = failedAuths.filter((f) => nowMs - f.createdAtMs <= 60 * 60_000);
  if (recentAuthFails.length >= 3) {
    const byScope = new Map<string, SecurityAuthFailureRecord[]>();
    for (const f of recentAuthFails) {
      const key = f.agentId ? `agent:${f.agentId}` : `ip:${f.clientIp}`;
      const arr = byScope.get(key) ?? [];
      arr.push(f);
      byScope.set(key, arr);
    }
    for (const [scopeKey, list] of byScope.entries()) {
      if (list.length < 3) continue;
      const latest = list[list.length - 1];
      const bucket = windowBucket(latest.createdAtMs, 30 * 60_000);
      const agentId = latest.agentId;
      const agent = agentId ? input.agents.find((a) => a.id === agentId) : undefined;
      registerCandidate({
        correlationKey: `repeated_auth_failures:${scopeKey}:${bucket}`,
        pattern: 'repeated_auth_failures',
        title: agent
          ? `Repeated credential/signature failures on ${agent.name}`
          : `Repeated gateway authentication failures from ${latest.clientIp}`,
        summary: `${list.length} failed authentication probes (${Array.from(new Set(list.map((x) => x.code))).join(', ')}).`,
        severity: list.length >= 5 ? 'CRITICAL' : 'HIGH',
        agentIds: agent ? [agent.id] : [],
        agentNames: agent ? [agent.name] : ['Unidentified Client'],
        targetResources: Array.from(new Set(list.map((f) => `auth:${f.clientIp}`))),
        correlatedEventIds: [],
        correlatedExecutionIds: [],
        correlatedApprovalIds: [],
        correlatedAuthFailureIds: list.map((f) => f.id),
        evidence: list
          .slice(-6)
          .map((f) => `${new Date(f.createdAtMs).toISOString()} · ${f.code} (${f.clientIp}): ${f.reason}`),
        detectionReason: `${list.length} rejected auth/signature/replay attempts within 60m.`,
        confidenceLabel: 'high',
        recommendedActions: agent
          ? ['disable_api_key', 'suspend_agent', 'notify_operators']
          : ['escalate_incident', 'notify_operators'],
        firstSeenAtMs: list[0].createdAtMs,
        lastSeenAtMs: latest.createdAtMs,
      });
    }
  }

  // Pattern 6: Execution bursts (per agent >= 6 events within 60s or cost spike >= $1.50)
  for (const [agentId, list] of eventsByAgent.entries()) {
    const sorted = [...list].sort((a, b) => a.createdAtMs - b.createdAtMs);
    for (let i = 0; i < sorted.length; i += 1) {
      const windowEvents = sorted.filter(
        (e) => e.createdAtMs >= sorted[i].createdAtMs && e.createdAtMs <= sorted[i].createdAtMs + 60_000
      );
      if (windowEvents.length >= 6) {
        const anchor = windowEvents[windowEvents.length - 1];
        const bucket = windowBucket(windowEvents[0].createdAtMs, 15 * 60_000);
        registerCandidate({
          correlationKey: `execution_burst:${agentId}:${bucket}`,
          pattern: 'execution_burst',
          title: `High-frequency execution burst by ${anchor.agentName}`,
          summary: `${windowEvents.length} operations executed within 60 seconds.`,
          severity: windowEvents.length >= 10 ? 'CRITICAL' : 'HIGH',
          agentIds: [agentId],
          agentNames: [anchor.agentName],
          targetResources: Array.from(new Set(windowEvents.map((e) => e.targetResource))).slice(0, 6),
          correlatedEventIds: windowEvents.map((e) => e.id),
          correlatedExecutionIds: [],
          correlatedApprovalIds: [],
          correlatedAuthFailureIds: [],
          evidence: windowEvents
            .slice(-5)
            .map((e) => `${new Date(e.createdAtMs).toISOString()} · ${e.toolName} (${e.decision})`),
          detectionReason: `Sliding 60s window captured ${windowEvents.length} events (threshold=6).`,
          confidenceLabel: 'high',
          recommendedActions: ['suspend_agent', 'escalate_incident'],
          firstSeenAtMs: windowEvents[0].createdAtMs,
          lastSeenAtMs: anchor.createdAtMs,
        });
        break;
      }
    }
  }

  // Pattern 7: Cross-agent policy violations / coordinated sensitive handoff
  const highRiskOrBlocked = events.filter(
    (e) =>
      (e.decision === 'blocked' || e.decision === 'pending_approval') &&
      (e.riskLevel === 'HIGH' || e.riskLevel === 'CRITICAL')
  );
  if (highRiskOrBlocked.length >= 2) {
    const latest = highRiskOrBlocked[highRiskOrBlocked.length - 1];
    const recentCluster = highRiskOrBlocked.filter(
      (e) => latest.createdAtMs - e.createdAtMs <= 90 * 60_000
    );
    const distinctAgents = Array.from(new Set(recentCluster.map((e) => e.agentId)));
    if (distinctAgents.length >= 2) {
      const bucket = windowBucket(recentCluster[0].createdAtMs, 2 * 60 * 60_000);
      registerCandidate({
        correlationKey: `cross_agent_policy_violation:${input.organization.id}:${bucket}`,
        pattern: 'cross_agent_policy_violation',
        title: `Multi-agent high-risk policy cluster (${distinctAgents.length} agents)`,
        summary: `${recentCluster.length} high/critical policy interceptions across ${distinctAgents.length} agents within 90 minutes.`,
        severity: recentCluster.some((e) => e.riskLevel === 'CRITICAL') ? 'CRITICAL' : 'HIGH',
        agentIds: distinctAgents,
        agentNames: Array.from(new Set(recentCluster.map((e) => e.agentName))),
        targetResources: Array.from(new Set(recentCluster.map((e) => e.targetResource))),
        correlatedEventIds: recentCluster.map((e) => e.id),
        correlatedExecutionIds: [],
        correlatedApprovalIds: approvals
          .filter((a) => recentCluster.some((e) => e.id === a.eventId))
          .map((a) => a.id),
        correlatedAuthFailureIds: [],
        evidence: recentCluster
          .slice(-6)
          .map((e) => `${e.agentName}: ${e.toolName} on ${e.targetResource} [${e.decision}/${e.riskLevel}]`),
        detectionReason: `${distinctAgents.length} distinct agents triggered correlated policy blocks/holds within 90m.`,
        confidenceLabel: 'moderate',
        recommendedActions: ['escalate_incident', 'notify_operators', 'require_additional_approval'],
        firstSeenAtMs: recentCluster[0].createdAtMs,
        lastSeenAtMs: latest.createdAtMs,
      });
    }
  }

  return Array.from(candidates.values()).sort((a, b) => {
    const sevDiff = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
    return sevDiff !== 0 ? sevDiff : b.lastSeenAtMs - a.lastSeenAtMs;
  });
}

export function mergeCorrelatedIncidents(params: {
  orgId: string;
  existingIncidents: SecurityIncidentRecord[];
  candidates: CorrelatedIncidentCandidate[];
  nowMs?: number;
  makeId: (prefix: string) => string;
}): { incidents: SecurityIncidentRecord[]; createdIds: string[]; updatedIds: string[] } {
  const nowMs = params.nowMs ?? Date.now();
  const cloned = params.existingIncidents.map((inc) => ({
    ...inc,
    agentIds: [...inc.agentIds],
    agentNames: [...inc.agentNames],
    targetResources: [...inc.targetResources],
    correlatedEventIds: [...inc.correlatedEventIds],
    correlatedExecutionIds: [...inc.correlatedExecutionIds],
    correlatedApprovalIds: [...inc.correlatedApprovalIds],
    correlatedAuthFailureIds: [...inc.correlatedAuthFailureIds],
    evidence: [...inc.evidence],
    recommendedActions: [...inc.recommendedActions],
    notes: [...inc.notes],
    timeline: [...inc.timeline],
  }));

  const createdIds: string[] = [];
  const updatedIds: string[] = [];

  for (const cand of params.candidates) {
    // Match active (non-closed/resolved) OR already correlated matching same correlationKey
    const match = cloned.find((inc) => inc.correlationKey === cand.correlationKey);
    if (match) {
      const prevEventCount = match.correlatedEventIds.length + match.correlatedAuthFailureIds.length;
      const mergedEvents = Array.from(
        new Set([...match.correlatedEventIds, ...cand.correlatedEventIds])
      );
      const mergedExecs = Array.from(
        new Set([...match.correlatedExecutionIds, ...cand.correlatedExecutionIds])
      );
      const mergedApprovals = Array.from(
        new Set([...match.correlatedApprovalIds, ...cand.correlatedApprovalIds])
      );
      const mergedAuths = Array.from(
        new Set([...match.correlatedAuthFailureIds, ...cand.correlatedAuthFailureIds])
      );
      const nextEventCount = mergedEvents.length + mergedAuths.length;

      const changed =
        nextEventCount > prevEventCount ||
        SEVERITY_RANK[cand.severity] > SEVERITY_RANK[match.severity] ||
        cand.lastSeenAtMs > match.lastSeenAtMs;

      if (changed) {
        match.severity = maxSeverity(match.severity, cand.severity);
        match.agentIds = Array.from(new Set([...match.agentIds, ...cand.agentIds]));
        match.agentNames = Array.from(new Set([...match.agentNames, ...cand.agentNames]));
        match.targetResources = Array.from(
          new Set([...match.targetResources, ...cand.targetResources])
        ).slice(0, 15);
        match.correlatedEventIds = mergedEvents;
        match.correlatedExecutionIds = mergedExecs;
        match.correlatedApprovalIds = mergedApprovals;
        match.correlatedAuthFailureIds = mergedAuths;
        match.evidence = Array.from(new Set([...match.evidence, ...cand.evidence])).slice(0, 15);
        match.recommendedActions = Array.from(
          new Set([...match.recommendedActions, ...cand.recommendedActions])
        );
        match.lastSeenAtMs = Math.max(match.lastSeenAtMs, cand.lastSeenAtMs);
        match.occurrenceCount += Math.max(1, nextEventCount - prevEventCount);
        match.updatedAtMs = nowMs;
        if (match.status === 'resolved' || match.status === 'closed') {
          match.status = 'detected';
          match.timeline.unshift({
            id: params.makeId('itl'),
            atMs: nowMs,
            actor: 'correlation-engine',
            action: 'INCIDENT_REOPENED',
            detail: 'New correlated events matched this correlation key after resolution.',
          });
        } else {
          match.timeline.unshift({
            id: params.makeId('itl'),
            atMs: nowMs,
            actor: 'correlation-engine',
            action: 'CORRELATED_EVIDENCE_APPENDED',
            detail: `Merged additional telemetry (${nextEventCount} correlated items).`,
          });
        }
        updatedIds.push(match.id);
      }
      continue;
    }

    const id = params.makeId('inc');
    createdIds.push(id);
    cloned.unshift({
      id,
      orgId: params.orgId,
      correlationKey: cand.correlationKey,
      pattern: cand.pattern,
      title: cand.title,
      summary: cand.summary,
      severity: cand.severity,
      status: 'detected',
      agentIds: cand.agentIds,
      agentNames: cand.agentNames,
      targetResources: cand.targetResources,
      correlatedEventIds: cand.correlatedEventIds,
      correlatedExecutionIds: cand.correlatedExecutionIds,
      correlatedApprovalIds: cand.correlatedApprovalIds,
      correlatedAuthFailureIds: cand.correlatedAuthFailureIds,
      evidence: cand.evidence,
      detectionReason: cand.detectionReason,
      confidenceLabel: cand.confidenceLabel,
      recommendedActions: cand.recommendedActions,
      notes: [],
      timeline: [
        {
          id: params.makeId('itl'),
          atMs: cand.lastSeenAtMs || nowMs,
          actor: 'correlation-engine',
          action: 'INCIDENT_DETECTED',
          detail: cand.detectionReason,
        },
      ],
      occurrenceCount: Math.max(1, cand.correlatedEventIds.length + cand.correlatedAuthFailureIds.length),
      firstSeenAtMs: cand.firstSeenAtMs,
      lastSeenAtMs: cand.lastSeenAtMs,
      updatedAtMs: nowMs,
    });
  }

  cloned.sort((a, b) => {
    const aActive = a.status === 'resolved' || a.status === 'closed' ? 0 : 1;
    const bActive = b.status === 'resolved' || b.status === 'closed' ? 0 : 1;
    if (aActive !== bActive) return bActive - aActive;
    const sevDiff = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
    return sevDiff !== 0 ? sevDiff : b.lastSeenAtMs - a.lastSeenAtMs;
  });

  return { incidents: cloned.slice(0, 250), createdIds, updatedIds };
}

function scoreToRiskLevel(score: number): RiskLevel {
  if (score >= 80) return 'CRITICAL';
  if (score >= 55) return 'HIGH';
  if (score >= 28) return 'MEDIUM';
  return 'LOW';
}

export function evaluateDynamicRiskAssessments(
  input: TelemetryBundleInput & {
    behaviors?: AgentBehaviorAssessment[];
    attackPaths?: AttackPathAnalysisReport;
  }
): {
  organizationRisk: DynamicRiskAssessment;
  agentRisks: DynamicRiskAssessment[];
} {
  const nowMs = input.nowMs ?? Date.now();
  const behaviors = input.behaviors ?? assessAllAgentBehaviors(input);
  const attackPaths =
    input.attackPaths ??
    analyzeAttackPaths({
      agents: input.agents,
      policies: input.policies,
      events: input.events,
      nowMs,
    });
  const activeIncidents = (input.incidents ?? []).filter(
    (inc) => inc.status !== 'resolved' && inc.status !== 'closed'
  );
  const failedAuths = input.failedAuths ?? [];

  const agentRisks: DynamicRiskAssessment[] = input.agents.map((agent) => {
    const behavior = behaviors.find((b) => b.agentId === agent.id);
    const exposure = attackPaths.agentExposure.find((e) => e.agentId === agent.id);
    const agentEvents = input.events.filter((e) => e.agentId === agent.id).slice(0, 200);
    const agentExecs = input.executions.filter((x) => x.agentId === agent.id).slice(0, 200);
    const agentIncidents = activeIncidents.filter((inc) => inc.agentIds.includes(agent.id));
    const agentPolicies = input.policies.filter(
      (p) => p.enabled && (p.targetAgentId === agent.id || p.targetAgentId === 'all')
    );

    const behaviorScore = Math.min(25, Math.round(((behavior?.anomalyScore ?? 0) / 100) * 25));

    const hasToolAllowlist = Boolean(agent.allowedToolPatterns && agent.allowedToolPatterns.length > 0);
    const hasResourceAllowlist = Boolean(
      agent.allowedResourcePatterns && agent.allowedResourcePatterns.length > 0
    );
    const categoryScopeCount = agent.allowedCategories ? agent.allowedCategories.length : 7;
    const rawScopeScore =
      (agent.status !== 'ACTIVE' || agent.keyRevoked ? 2 : 0) +
      (agent.status === 'ACTIVE' && !hasToolAllowlist ? 6 : 0) +
      (agent.status === 'ACTIVE' && !hasResourceAllowlist ? 5 : 0) +
      (agent.status === 'ACTIVE' && categoryScopeCount >= 5 ? 4 : 0);
    const scopeScore = Math.min(15, rawScopeScore);

    const reachableCount = exposure?.reachableTiers.length ?? 0;
    const sensitivityBase = Math.round(((exposure?.blastRadiusScore ?? 0) / 100) * 15);
    const sensitivityScore = Math.min(15, sensitivityBase);

    const blockedOrErrCount = agentEvents.filter(
      (e) => e.decision === 'blocked' || e.eventType === 'error'
    ).length;
    const execDeniedCount = agentExecs.filter(
      (x) => x.state === 'REJECTED' || x.state === 'DENIED'
    ).length;
    const historyScore = Math.min(15, (blockedOrErrCount + execDeniedCount) * 4);

    const criticalPolicyHits = agentEvents.filter(
      (e) => e.decision === 'blocked' && (e.riskLevel === 'CRITICAL' || e.riskLevel === 'HIGH')
    ).length;
    const policyViolationScore = Math.min(15, criticalPolicyHits * 5);

    const incidentScore = Math.min(
      15,
      agentIncidents.reduce(
        (acc, inc) => acc + (inc.severity === 'CRITICAL' ? 10 : inc.severity === 'HIGH' ? 6 : 3),
        0
      )
    );

    const hasCredDeny = agentPolicies.some(
      (p) => p.actionCategory === 'credential_access' && p.effect === 'deny'
    );
    const orgAutoThreshold = input.organization.autoBlockThreshold ?? 95;
    const controlPenalty = Math.min(
      10,
      (!hasCredDeny ? 5 : 0) + (orgAutoThreshold >= 98 ? 3 : 0) + (agent.environment === 'production' ? 2 : 0)
    );

    const totalRaw =
      behaviorScore +
      scopeScore +
      sensitivityScore +
      historyScore +
      policyViolationScore +
      incidentScore +
      controlPenalty;
    const score = Math.max(0, Math.min(100, totalRaw));
    const level = scoreToRiskLevel(score);

    const factors: DynamicRiskFactor[] = [
      {
        dimension: 'agent_behavior',
        label: 'Agent Behavioral Deviation',
        score: behaviorScore,
        maxWeight: 25,
        summary:
          behavior && behavior.findings.length > 0
            ? `${behavior.findings.length} behavioral finding(s) (${behavior.classification})`
            : 'No behavioral deviations detected',
      },
      {
        dimension: 'permission_scope',
        label: 'Permission & Capability Scope',
        score: scopeScore,
        maxWeight: 15,
        summary:
          hasToolAllowlist && hasResourceAllowlist
            ? 'Explicit tool and resource allowlists configured'
            : `Missing least-privilege allowlists (categories=${categoryScopeCount})`,
      },
      {
        dimension: 'resource_sensitivity',
        label: 'Reachable Resource Sensitivity',
        score: sensitivityScore,
        maxWeight: 15,
        summary:
          reachableCount > 0
            ? `Reachable tiers: ${exposure?.reachableTiers.join(', ')}`
            : 'No elevated sensitivity tiers reachable while inactive/isolated',
      },
      {
        dimension: 'execution_history',
        label: 'Execution Denial & Error History',
        score: historyScore,
        maxWeight: 15,
        summary: `${blockedOrErrCount} blocked/error events · ${execDeniedCount} denied executions`,
      },
      {
        dimension: 'policy_violations',
        label: 'High-Severity Policy Violations',
        score: policyViolationScore,
        maxWeight: 15,
        summary: `${criticalPolicyHits} high/critical policy violation event(s)`,
      },
      {
        dimension: 'recent_incidents',
        label: 'Active Correlated Incidents',
        score: incidentScore,
        maxWeight: 15,
        summary: `${agentIncidents.length} active correlated incident(s)`,
      },
      {
        dimension: 'organization_controls',
        label: 'Organization Guardrail Controls',
        score: controlPenalty,
        maxWeight: 10,
        summary: `Auto-block threshold=${orgAutoThreshold}/100 · Secret deny policy=${hasCredDeny ? 'enabled' : 'missing'}`,
      },
    ];

    const observedFacts: string[] = [
      `Agent status=${agent.status}, environment=${agent.environment}, keyRevoked=${agent.keyRevoked}`,
      `Observed ${agentEvents.length} event(s), ${agentExecs.length} protected execution(s), ${blockedOrErrCount + execDeniedCount} blocked/rejected`,
      `Configured policies covering agent: ${agentPolicies.length} enabled rule(s)`,
    ];
    if (agentIncidents.length > 0) {
      observedFacts.push(
        `Linked to ${agentIncidents.length} active incident(s): ${agentIncidents.map((i) => i.title).join('; ')}`
      );
    }

    const deterministicDetections: string[] = [
      ...(behavior?.findings.map((f) => `[Rule:${f.category}] ${f.detectionReason}`) ?? []),
      ...(exposure && exposure.unguardedCategories.length > 0
        ? [`[Scope] Unguarded categories without tool allowlist: ${exposure.unguardedCategories.join(', ')}`]
        : []),
    ];
    if (deterministicDetections.length === 0) {
      deterministicDetections.push('No deterministic violation rules or escalation patterns triggered.');
    }

    const statisticalIndicators: string[] = behavior
      ? behavior.baseline.warmupComplete
        ? [
            `Baseline warmup complete (n=${behavior.baseline.sampleCount} samples)`,
            `Mean cost=$${behavior.baseline.avgCostUsd.toFixed(4)} · Max observed=$${behavior.baseline.maxObservedCostUsd.toFixed(4)}`,
            `Observed denial/failure ratio=${behavior.baseline.denialRatePct}% across ${behavior.baseline.observedEventsCount + agentExecs.length} records`,
          ]
        : [
            `Insufficient baseline samples (n=${behavior.baseline.sampleCount} < 4 warmup threshold); statistical cost/tool drift checks remain conservative`,
            `Observed denial/failure ratio=${behavior.baseline.denialRatePct}%`,
          ]
      : ['No telemetry samples collected yet.'];

    return {
      subjectType: 'agent',
      subjectId: agent.id,
      subjectName: agent.name,
      score,
      level,
      evaluatedAtMs: nowMs,
      factors,
      observedFacts,
      deterministicDetections,
      statisticalIndicators,
      inferredRiskAssessment: {
        severity: level,
        rationale:
          agentIncidents.length > 0 || (behavior?.findings.length ?? 0) > 0
            ? `Weighted telemetry & policy posture indicates ${level} risk driven by ${
                agentIncidents.length > 0 ? `${agentIncidents.length} active incident(s)` : 'behavioral/scope signals'
              }.`
            : `No active incidents or anomalous detections; baseline exposure yields ${level} risk (${score}/100).`,
        methodologyNote:
          'Deterministic rule checks + explicit statistical telemetry indicators (no generative or unvalidated ML predictions).',
      },
    };
  });

  // Organization aggregate risk assessment
  const maxAgentScore = agentRisks.reduce((m, r) => Math.max(m, r.score), 0);
  const avgAgentScore =
    agentRisks.length > 0
      ? Math.round(agentRisks.reduce((acc, r) => acc + r.score, 0) / agentRisks.length)
      : 0;
  const orgIncidentBoost = Math.min(20, activeIncidents.length * 6);
  const orgAuthBoost = Math.min(15, failedAuths.filter((f) => nowMs - f.createdAtMs <= 3600_000).length * 3);
  const orgScore = Math.min(
    100,
    Math.round(maxAgentScore * 0.5 + avgAgentScore * 0.25 + attackPaths.orgBlastRadiusScore * 0.15 + orgIncidentBoost + orgAuthBoost * 0.5)
  );
  const orgLevel = scoreToRiskLevel(orgScore);

  const totalBlocked = input.events.filter((e) => e.decision === 'blocked').length;
  const totalHeld = input.events.filter((e) => e.decision === 'pending_approval').length;
  const anomalousCount = behaviors.filter((b) => b.classification === 'anomalous').length;

  const organizationRisk: DynamicRiskAssessment = {
    subjectType: 'organization',
    subjectId: input.organization.id,
    subjectName: input.organization.name,
    score: orgScore,
    level: orgLevel,
    evaluatedAtMs: nowMs,
    factors: [
      {
        dimension: 'agent_behavior',
        label: 'Fleet Behavioral Health',
        score: Math.min(25, anomalousCount * 8),
        maxWeight: 25,
        summary: `${anomalousCount} anomalous agent(s) across ${input.agents.length} registered`,
      },
      {
        dimension: 'resource_sensitivity',
        label: 'Attack-Path Blast Radius',
        score: Math.min(25, Math.round((attackPaths.orgBlastRadiusScore / 100) * 25)),
        maxWeight: 25,
        summary: `Blast score ${attackPaths.orgBlastRadiusScore}/100 · ${attackPaths.findings.length} attack-path finding(s)`,
      },
      {
        dimension: 'recent_incidents',
        label: 'Active Correlated Incidents',
        score: Math.min(25, orgIncidentBoost + (activeIncidents.some((i) => i.severity === 'CRITICAL') ? 5 : 0)),
        maxWeight: 25,
        summary: `${activeIncidents.length} active incident(s) (${activeIncidents.filter((i) => i.severity === 'CRITICAL').length} CRITICAL)`,
      },
      {
        dimension: 'policy_violations',
        label: 'Blocked & Auth Failures',
        score: Math.min(25, totalBlocked * 3 + orgAuthBoost),
        maxWeight: 25,
        summary: `${totalBlocked} blocked event(s) · ${failedAuths.length} recorded auth failure(s)`,
      },
    ],
    observedFacts: [
      `${input.agents.length} total agent(s): ${input.agents.filter((a) => a.status === 'ACTIVE').length} ACTIVE, ${input.agents.filter((a) => a.status === 'PAUSED').length} PAUSED, ${input.agents.filter((a) => a.status === 'BLOCKED' || a.status === 'REVOKED').length} BLOCKED/REVOKED`,
      `${input.events.length} observed event(s): ${totalBlocked} blocked, ${totalHeld} pending approval`,
      `${activeIncidents.length} active correlated incident(s)`,
    ],
    deterministicDetections: [
      ...attackPaths.findings.slice(0, 4).map((f) => `[AttackPath:${f.kind}] ${f.title}`),
      ...activeIncidents.slice(0, 4).map((inc) => `[Incident:${inc.pattern}] ${inc.title}`),
    ],
    statisticalIndicators: [
      `Peak agent risk score=${maxAgentScore}/100 · Fleet mean=${avgAgentScore}/100`,
      `Attack-path graph=${attackPaths.nodeCount} nodes, ${attackPaths.edgeCount} edges`,
      `Recent failed auth count=${failedAuths.length}`,
    ],
    inferredRiskAssessment: {
      severity: orgLevel,
      rationale:
        orgScore >= 55
          ? `Elevated organization risk driven by ${activeIncidents.length} active incident(s), ${anomalousCount} anomalous agent(s), and capability blast radius ${attackPaths.orgBlastRadiusScore}/100.`
          : `Organization risk posture is ${orgLevel} (${orgScore}/100) with guardrails operating nominally.`,
      methodologyNote:
        'Aggregated transparently from deterministic policy hits, attack-path topology, and statistical event ratios.',
    },
  };

  return {
    organizationRisk,
    agentRisks: agentRisks.sort((a, b) => b.score - a.score),
  };
}

export function generateSecurityRecommendations(input: {
  organization: OrganizationRecord;
  agents: AgentRecord[];
  policies: PolicyRecord[];
  behaviors: AgentBehaviorAssessment[];
  incidents: SecurityIncidentRecord[];
  attackPaths: AttackPathAnalysisReport;
}): SecurityRecommendation[] {
  const recs: SecurityRecommendation[] = [];
  const seen = new Set<string>();
  const addRec = (rec: SecurityRecommendation) => {
    if (seen.has(rec.id)) return;
    seen.add(rec.id);
    recs.push(rec);
  };

  const activeIncidents = input.incidents.filter(
    (i) => i.status !== 'resolved' && i.status !== 'closed'
  );

  // 1. Recommendations from active high/critical incidents
  for (const inc of activeIncidents) {
    for (const agentId of inc.agentIds) {
      const agent = input.agents.find((a) => a.id === agentId);
      if (!agent) continue;

      if (
        (inc.pattern === 'privilege_escalation_attempt' ||
          inc.pattern === 'repeated_auth_failures') &&
        !agent.keyRevoked
      ) {
        addRec({
          id: `rec_disable_key_${agent.id}`,
          orgId: input.organization.id,
          actionType: 'disable_api_key',
          targetType: 'agent',
          targetId: agent.id,
          targetName: agent.name,
          incidentId: inc.id,
          title: `Revoke API credential for ${agent.name}`,
          riskLevel: 'CRITICAL',
          evidence: inc.evidence.slice(0, 3),
          expectedSecurityBenefit:
            'Immediately invalidates bearer/HMAC credentials to halt suspected credential misuse or privilege probing.',
          operationalImpact:
            'All API calls from this agent will fail with 401/403 until an admin rotates and redeploys a new API key.',
          requiredRole: 'admin',
          recommendedNextAction: 'Verify prompt/container integrity and rotate API key cleanly before restoring.',
          reversible: false,
          rollbackGuidance: 'Credential revocation cannot be silently undone; requires Admin key rotation.',
          actionPayload: { agentId: agent.id, incidentId: inc.id },
        });
      }

      if (agent.status === 'ACTIVE' && (inc.severity === 'CRITICAL' || inc.severity === 'HIGH')) {
        addRec({
          id: `rec_suspend_${agent.id}`,
          orgId: input.organization.id,
          actionType: 'suspend_agent',
          targetType: 'agent',
          targetId: agent.id,
          targetName: agent.name,
          incidentId: inc.id,
          title: `Temporarily suspend ${agent.name} for containment`,
          riskLevel: inc.severity,
          evidence: inc.evidence.slice(0, 3),
          expectedSecurityBenefit:
            'Places the agent in PAUSED state at the gateway while keeping its credential intact for forensic investigation.',
          operationalImpact:
            'New execution requests from this agent are paused/blocked; reversible once investigation finishes.',
          requiredRole: 'operator',
          recommendedNextAction: 'Confirm anomaly root cause, inspect execution receipts, then restore when safe.',
          reversible: true,
          rollbackGuidance: 'Rollback restores the agent to its previous ACTIVE status.',
          actionPayload: { agentId: agent.id, incidentId: inc.id },
        });
      }

      if (inc.pattern === 'capability_misuse' || inc.pattern === 'repeated_denied_ops') {
        addRec({
          id: `rec_cap_${agent.id}`,
          orgId: input.organization.id,
          actionType: 'revoke_capability',
          targetType: 'agent',
          targetId: agent.id,
          targetName: agent.name,
          incidentId: inc.id,
          title: `Restrict high-privilege capabilities on ${agent.name}`,
          riskLevel: 'HIGH',
          evidence: inc.evidence.slice(0, 3),
          expectedSecurityBenefit:
            'Removes unrestricted credential_access, code_exec, and system_config scopes from the agent capability profile.',
          operationalImpact:
            'Subsequent calls outside remaining allowedCategories fail closed at the gateway capability gate.',
          requiredRole: 'admin',
          recommendedNextAction: 'Review required tool patterns and apply least-privilege allowlists.',
          reversible: true,
          rollbackGuidance: 'Rollback restores prior allowedCategories and deniedToolPatterns.',
          actionPayload: { agentId: agent.id, incidentId: inc.id },
        });
      }
    }

    if (inc.status === 'detected') {
      addRec({
        id: `rec_escalate_${inc.id}`,
        orgId: input.organization.id,
        actionType: 'escalate_incident',
        targetType: 'incident',
        targetId: inc.id,
        targetName: inc.title,
        incidentId: inc.id,
        title: `Triage & escalate incident: ${inc.title}`,
        riskLevel: inc.severity,
        evidence: inc.evidence.slice(0, 3),
        expectedSecurityBenefit:
          'Promotes detected incident into active investigation workflow and alerts on-call security staff.',
        operationalImpact: 'No disruption to running agents; assigns ownership and updates incident SLA tracking.',
        requiredRole: 'operator',
        recommendedNextAction: 'Assign owner, inspect correlated events, and record investigation findings.',
        reversible: true,
        rollbackGuidance: 'Status remains auditable in incident timeline.',
        actionPayload: { incidentId: inc.id },
      });
    }
  }

  // 2. Proactive recommendations for overly permissive agents & policies (without mutating anything!)
  for (const exposure of input.attackPaths.agentExposure) {
    if (exposure.status !== 'ACTIVE' || exposure.unguardedCategories.length === 0) continue;
    const agent = input.agents.find((a) => a.id === exposure.agentId);
    if (!agent) continue;

    const riskiestCat = exposure.unguardedCategories.includes('external_api')
      ? 'external_api'
      : exposure.unguardedCategories[0];

    addRec({
      id: `rec_req_approval_${agent.id}_${riskiestCat}`,
      orgId: input.organization.id,
      actionType: 'require_additional_approval',
      targetType: 'agent',
      targetId: agent.id,
      targetName: agent.name,
      title: `Require human approval for ${riskiestCat} on ${agent.name}`,
      riskLevel: exposure.blastRadiusScore >= 75 ? 'HIGH' : 'MEDIUM',
      evidence: [
        `Blast radius score=${exposure.blastRadiusScore}/100`,
        `Unguarded categories: ${exposure.unguardedCategories.join(', ')}`,
      ],
      expectedSecurityBenefit:
        'Adds an explicit human approval guardrail policy before unguarded high-risk or egress actions execute.',
      operationalImpact:
        `Calls in category "${riskiestCat}" from ${agent.name} will pause in APPROVAL_REQUIRED until operator sign-off.`,
      requiredRole: 'admin',
      recommendedNextAction: 'Enable approval rule or configure narrow tool/resource allowlists on agent.',
      reversible: true,
      rollbackGuidance: 'Rollback disables or removes the generated approval guardrail policy.',
      actionPayload: { agentId: agent.id, actionCategory: riskiestCat },
    });
  }

  // 3. Repeated anomalous behaviors even without an open incident action yet
  for (const beh of input.behaviors) {
    if (beh.classification !== 'anomalous') continue;
    const agent = input.agents.find((a) => a.id === beh.agentId);
    if (!agent || agent.status !== 'ACTIVE') continue;
    addRec({
      id: `rec_suspend_${agent.id}`,
      orgId: input.organization.id,
      actionType: 'suspend_agent',
      targetType: 'agent',
      targetId: agent.id,
      targetName: agent.name,
      title: `Investigate & contain anomalous agent ${agent.name}`,
      riskLevel: beh.findings[0]?.severity ?? 'HIGH',
      evidence: beh.findings.flatMap((f) => f.evidence).slice(0, 3),
      expectedSecurityBenefit: 'Halts anomalous workload while security team validates root cause.',
      operationalImpact: 'Pauses autonomous tool invocations for this agent until restored.',
      requiredRole: 'operator',
      recommendedNextAction: 'Follow finding investigation steps before re-activating.',
      reversible: true,
      rollbackGuidance: 'Rollback restores previous agent status.',
      actionPayload: { agentId: agent.id },
    });
  }

  return recs.sort((a, b) => SEVERITY_RANK[b.riskLevel] - SEVERITY_RANK[a.riskLevel]);
}

export function buildIntelligenceOverview(input: {
  organization: OrganizationRecord;
  agents: AgentRecord[];
  policies: PolicyRecord[];
  events: ActivityEventRecord[];
  executions: ProtectedExecutionRecord[];
  approvals: ApprovalRequestRecord[];
  baselines: Map<string, AgentBehaviorBaseline> | Record<string, AgentBehaviorBaseline>;
  failedAuths: SecurityAuthFailureRecord[];
  incidents: SecurityIncidentRecord[];
  responsePolicy: OrgResponsePolicy;
  nowMs?: number;
}): {
  overview: SecurityIntelligenceOverview;
  recommendations: SecurityRecommendation[];
} {
  const nowMs = input.nowMs ?? Date.now();
  const behaviors = assessAllAgentBehaviors({
    ...input,
    nowMs,
  });
  const attackPaths = analyzeAttackPaths({
    agents: input.agents,
    policies: input.policies,
    events: input.events,
    nowMs,
  });
  const { organizationRisk, agentRisks } = evaluateDynamicRiskAssessments({
    ...input,
    nowMs,
    behaviors,
    attackPaths,
  });
  const recommendations = generateSecurityRecommendations({
    organization: input.organization,
    agents: input.agents,
    policies: input.policies,
    behaviors,
    incidents: input.incidents,
    attackPaths,
  });

  const activeIncidents = input.incidents.filter(
    (i) => i.status !== 'resolved' && i.status !== 'closed'
  );
  const bySeverity: Record<RiskLevel, number> = {
    CRITICAL: 0,
    HIGH: 0,
    MEDIUM: 0,
    LOW: 0,
  };
  for (const inc of activeIncidents) {
    bySeverity[inc.severity] = (bySeverity[inc.severity] ?? 0) + 1;
  }

  // Real historical time-bucket aggregation across observed events (no fabricated synthetic trends)
  const bucketMs = 60 * 60_000;
  const bucketMap = new Map<
    number,
    { bucketStartMs: number; label: string; totalEvents: number; blockedOrDenied: number; highRiskEvents: number }
  >();
  for (const evt of input.events) {
    const start = Math.floor(evt.createdAtMs / bucketMs) * bucketMs;
    const existing = bucketMap.get(start) ?? {
      bucketStartMs: start,
      label: new Date(start).toISOString().slice(11, 16) + ' UTC',
      totalEvents: 0,
      blockedOrDenied: 0,
      highRiskEvents: 0,
    };
    existing.totalEvents += 1;
    if (evt.decision === 'blocked') existing.blockedOrDenied += 1;
    if (evt.riskLevel === 'HIGH' || evt.riskLevel === 'CRITICAL') existing.highRiskEvents += 1;
    bucketMap.set(start, existing);
  }
  const trendBuckets = Array.from(bucketMap.values())
    .sort((a, b) => a.bucketStartMs - b.bucketStartMs)
    .slice(-12);

  const hasTelemetry = input.events.length > 0 || input.executions.length > 0;
  const hasBaselineSamples = behaviors.some((b) => b.baseline.warmupComplete);

  let postureStatus: SecurityIntelligenceOverview['postureStatus'] = 'nominal';
  if (bySeverity.CRITICAL > 0 || organizationRisk.level === 'CRITICAL') {
    postureStatus = 'critical';
  } else if (bySeverity.HIGH > 0 || organizationRisk.level === 'HIGH') {
    postureStatus = 'elevated';
  } else if (activeIncidents.length > 0 || organizationRisk.level === 'MEDIUM') {
    postureStatus = 'guarded';
  }

  return {
    overview: {
      orgId: input.organization.id,
      generatedAtMs: nowMs,
      postureStatus,
      organizationRisk,
      agentRisks,
      agentBehaviors: behaviors,
      incidentStats: {
        total: input.incidents.length,
        active: activeIncidents.length,
        contained: input.incidents.filter((i) => i.status === 'contained').length,
        resolvedOrClosed: input.incidents.filter(
          (i) => i.status === 'resolved' || i.status === 'closed'
        ).length,
        bySeverity,
      },
      recommendationsCount: recommendations.length,
      responsePolicy: input.responsePolicy,
      attackPathSummary: {
        orgBlastRadiusScore: attackPaths.orgBlastRadiusScore,
        findingsCount: attackPaths.findings.length,
      },
      trendBuckets,
      availability: {
        hasTelemetry,
        hasBaselineSamples,
        historicalTrendStatus: trendBuckets.length >= 2 ? 'available' : 'unavailable',
        historicalTrendNote:
          trendBuckets.length >= 2
            ? `Derived from ${input.events.length} observed gateway event(s) across ${trendBuckets.length} hourly UTC buckets.`
            : 'Unavailable — fewer than 2 distinct hourly telemetry buckets recorded.',
      },
    },
    recommendations,
  };
}
