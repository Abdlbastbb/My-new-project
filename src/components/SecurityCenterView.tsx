import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  Eye,
  FileSearch,
  KeyRound,
  PauseCircle,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sliders,
} from 'lucide-react';
import { analyzeAttackPaths } from '../lib/attackPath';
import type { NavSectionId } from '../lib/navigation';
import type {
  DynamicRiskAssessment,
  ResponseActionType,
  ResponseMode,
  SecurityRecommendation,
} from '../lib/securityIntelligence';
import type { AgentStatus, RiskLevel } from '../lib/sentinelEngine';
import { useSentinel } from '../lib/sentinelStore';
import { SecurityIncidentDrawer } from './SecurityIncidentDrawer';
import {
  ConfirmActionDialog,
  EmptyState,
  FilterButtonGroup,
  InlineNotice,
  MetricTile,
  PageHeader,
  PermissionDeniedNotice,
  SegmentedTabs,
  SNT_BTN_CRITICAL,
  SNT_BTN_PRIMARY,
  SNT_BTN_SECONDARY,
  SNT_BTN_WARNING,
  SNT_INPUT_CLASS,
  SNT_SELECT_CLASS,
  SurfacePanel,
} from './SentinelPrimitives';
import { AgentStatusLabel, RiskLevelLabel, formatRelativeTime } from './StatusText';

const POSTURE_TONE: Record<
  'nominal' | 'guarded' | 'elevated' | 'critical',
  'nominal' | 'default' | 'warning' | 'critical'
> = {
  nominal: 'nominal',
  guarded: 'default',
  elevated: 'warning',
  critical: 'critical',
};

const RESPONSE_ACTION_META: Array<{ id: ResponseActionType; label: string; adminOnly: boolean }> = [
  { id: 'suspend_agent', label: 'Suspend Agent (PAUSED)', adminOnly: false },
  { id: 'notify_operators', label: 'Notify Operators (Alert/Webhook)', adminOnly: false },
  { id: 'escalate_incident', label: 'Escalate Incident', adminOnly: false },
  { id: 'require_additional_approval', label: 'Add Approval Policy', adminOnly: true },
  { id: 'revoke_capability', label: 'Revoke High-Risk Capabilities', adminOnly: true },
  { id: 'disable_api_key', label: 'Disable / Revoke API Key', adminOnly: true },
];

const MODE_LABELS: Record<ResponseMode, string> = {
  monitor_only: 'Monitor Only (Observe)',
  recommend: 'Recommend (Advisory Queue)',
  require_approval: 'Require Approval (Two-Step)',
  controlled_auto: 'Controlled Auto-Containment',
};

export function SecurityCenterView({
  section,
  initialTab,
  onNavigate,
}: {
  section: 'security-alerts' | 'risk-intelligence' | 'emergency-controls';
  initialTab?: string;
  onNavigate: (target: NavSectionId, subTab?: string, agentId?: string) => void;
}) {
  const {
    workspace,
    userRole,
    updateAlertStatus,
    setAgentStatus,
    bulkSetAgentStatus,
    revokeAndBlockAgent,
    authorizedRestoreAgent,
    systemHealth,
    intelligenceOverview,
    intelligenceIncidents,
    intelligenceRecommendations,
    intelligenceResponses,
    intelligenceLoading,
    refreshIntelligence,
    correlateIntelligenceNow,
    updateResponsePolicy,
    executeSecurityResponse,
    approveSecurityResponse,
    rollbackSecurityResponse,
  } = useSentinel();

  const [alertsTab, setAlertsTab] = useState<'intelligence' | 'raw-alerts' | 'responses'>(
    initialTab === 'raw-alerts'
      ? 'raw-alerts'
      : initialTab === 'responses'
        ? 'responses'
        : 'intelligence'
  );
  const [severityFilter, setSeverityFilter] = useState<'all' | RiskLevel>('all');
  const [statusFilter, setStatusFilter] = useState<'unresolved' | 'all'>('unresolved');
  const [incidentFilter, setIncidentFilter] = useState<'active' | 'all'>('active');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [intelFeedback, setIntelFeedback] = useState<{
    tone: 'ok' | 'err' | 'pending';
    text: string;
  } | null>(null);
  const [inspectIncidentId, setInspectIncidentId] = useState<string | null>(null);
  const [selectedRiskSubjectId, setSelectedRiskSubjectId] = useState<string>('org');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkReason, setBulkReason] = useState('Emergency containment sweep');
  const [rollbackReasonById, setRollbackReasonById] = useState<Record<string, string>>({});

  const [emergencyConfirm, setEmergencyConfirm] = useState<
    | { kind: 'bulk'; status: AgentStatus; label: string }
    | { kind: 'revoke-one'; agentId: string; agentName: string }
    | null
  >(null);

  const serverPolicy = intelligenceOverview?.responsePolicy;
  const [draftMode, setDraftMode] = useState<ResponseMode>(serverPolicy?.mode ?? 'recommend');
  const [draftSeverity, setDraftSeverity] = useState<'HIGH' | 'CRITICAL'>(
    serverPolicy?.autoContainSeverity ?? 'CRITICAL'
  );
  const [draftRateCap, setDraftRateCap] = useState<number>(serverPolicy?.maxAutoActionsPerHour ?? 5);
  const [draftRequireKeyApproval, setDraftRequireKeyApproval] = useState<boolean>(
    serverPolicy?.requireApprovalForCriticalKeys ?? true
  );
  const [draftEnabledActions, setDraftEnabledActions] = useState<ResponseActionType[]>(
    serverPolicy?.enabledActions ?? ['suspend_agent', 'notify_operators', 'escalate_incident']
  );
  const [policySaving, setPolicySaving] = useState(false);

  useEffect(() => {
    if (!serverPolicy) return;
    setDraftMode(serverPolicy.mode);
    setDraftSeverity(serverPolicy.autoContainSeverity);
    setDraftRateCap(serverPolicy.maxAutoActionsPerHour);
    setDraftRequireKeyApproval(serverPolicy.requireApprovalForCriticalKeys);
    setDraftEnabledActions(serverPolicy.enabledActions);
  }, [
    serverPolicy?.mode,
    serverPolicy?.autoContainSeverity,
    serverPolicy?.maxAutoActionsPerHour,
    serverPolicy?.requireApprovalForCriticalKeys,
    serverPolicy?.updatedAtMs,
  ]);

  useEffect(() => {
    if (initialTab === 'raw-alerts' || initialTab === 'responses' || initialTab === 'intelligence') {
      setAlertsTab(initialTab);
    }
  }, [initialTab]);

  const filteredAlerts = useMemo(() => {
    if (!workspace) return [];
    return workspace.alerts.filter((a) => {
      if (statusFilter === 'unresolved' && a.status === 'resolved') return false;
      if (severityFilter !== 'all' && a.severity !== severityFilter) return false;
      return true;
    });
  }, [workspace, severityFilter, statusFilter]);

  const filteredIncidents = useMemo(() => {
    return intelligenceIncidents.filter((inc) => {
      const isActive = inc.status !== 'resolved' && inc.status !== 'closed';
      if (incidentFilter === 'active' && !isActive) return false;
      if (severityFilter !== 'all' && inc.severity !== severityFilter) return false;
      return true;
    });
  }, [intelligenceIncidents, incidentFilter, severityFilter]);

  const attackPathReport = useMemo(() => {
    if (!workspace) return null;
    return analyzeAttackPaths({
      agents: workspace.agents,
      policies: workspace.policies,
      events: workspace.events,
    });
  }, [workspace]);

  if (!workspace) return null;

  const canOperate = userRole === 'operator' || userRole === 'admin';
  const isAdmin = userRole === 'admin';

  const activeIncidentCount = intelligenceIncidents.filter(
    (i) => i.status !== 'resolved' && i.status !== 'closed'
  ).length;
  const unresolvedAlertCount = workspace.alerts.filter((a) => a.status !== 'resolved').length;
  const pendingResponseCount = intelligenceResponses.filter(
    (r) => r.status === 'pending_approval'
  ).length;

  const handleAlertUpdate = async (id: string, status: 'acknowledged' | 'resolved') => {
    setBusyId(id);
    try {
      await updateAlertStatus(id, status);
    } finally {
      setBusyId(null);
    }
  };

  const handleRunCorrelation = async () => {
    setBusyId('correlate');
    setIntelFeedback(null);
    try {
      await correlateIntelligenceNow(true);
      setIntelFeedback({
        tone: 'ok',
        text: 'Completed correlation sweep across telemetry, executions, approvals, and auth probes.',
      });
    } catch (err) {
      setIntelFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Correlation sweep failed.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleExecuteRecommendation = async (rec: SecurityRecommendation) => {
    setBusyId(rec.id);
    setIntelFeedback(null);
    try {
      const { response } = await executeSecurityResponse({
        actionType: rec.actionType,
        targetType: rec.targetType,
        targetId: rec.targetId,
        incidentId: rec.incidentId,
        recommendationId: rec.id,
        reason: rec.title,
        actionPayload: rec.actionPayload,
      });
      setIntelFeedback({
        tone: response.status === 'pending_approval' ? 'pending' : 'ok',
        text: response.outcomeDetail,
      });
    } catch (err) {
      setIntelFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Unable to execute recommendation.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleApproveQueuedResponse = async (
    responseId: string,
    decision: 'approved' | 'rejected'
  ) => {
    setBusyId(responseId);
    setIntelFeedback(null);
    try {
      const res = await approveSecurityResponse(responseId, decision);
      setIntelFeedback({ tone: 'ok', text: res.outcomeDetail });
    } catch (err) {
      setIntelFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Response approval decision failed.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleRollback = async (responseId: string) => {
    setBusyId(responseId);
    setIntelFeedback(null);
    try {
      const res = await rollbackSecurityResponse(
        responseId,
        rollbackReasonById[responseId]?.trim() || 'Operator-initiated rollback'
      );
      setIntelFeedback({ tone: 'ok', text: res.summary });
    } catch (err) {
      setIntelFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Rollback failed.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const selectAll = () => {
    if (selectedIds.length === workspace.agents.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(workspace.agents.map((a) => a.id));
    }
  };

  const toggleDraftAction = (action: ResponseActionType) => {
    setDraftEnabledActions((prev) =>
      prev.includes(action) ? prev.filter((a) => a !== action) : [...prev, action]
    );
  };

  const handleSaveResponsePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    setPolicySaving(true);
    setIntelFeedback(null);
    try {
      const saved = await updateResponsePolicy({
        mode: draftMode,
        enabledActions: draftEnabledActions,
        autoContainSeverity: draftSeverity,
        maxAutoActionsPerHour: Number(draftRateCap),
        requireApprovalForCriticalKeys: draftRequireKeyApproval,
      });
      setIntelFeedback({
        tone: 'ok',
        text: `Response policy saved: mode="${saved.mode}", threshold=${saved.autoContainSeverity}, max=${saved.maxAutoActionsPerHour}/hr.`,
      });
    } catch (err) {
      setIntelFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Failed to save response policy.',
      });
    } finally {
      setPolicySaving(false);
    }
  };

  // ============================================================================
  // SECTION: RISK INTELLIGENCE
  // ============================================================================
  if (section === 'risk-intelligence') {
    const highRiskEvents = workspace.events.filter(
      (e) => e.riskLevel === 'HIGH' || e.riskLevel === 'CRITICAL'
    );
    const orgRisk = intelligenceOverview?.organizationRisk;
    const agentRisks = intelligenceOverview?.agentRisks ?? [];
    const behaviors = intelligenceOverview?.agentBehaviors ?? [];
    const anomalousCount = behaviors.filter((b) => b.classification === 'anomalous').length;
    const selectedRisk: DynamicRiskAssessment | undefined =
      selectedRiskSubjectId === 'org'
        ? orgRisk
        : agentRisks.find((r) => r.subjectId === selectedRiskSubjectId) ?? orgRisk;

    return (
      <div className="space-y-6">
        <PageHeader
          eyebrow="Security Operations"
          title="Explainable Dynamic Risk & Behavioral Intelligence"
          description="Evidence-grounded posture combining observed telemetry facts, deterministic rules, per-agent baseline statistics, and capability attack-path topology."
          actions={
            <button
              type="button"
              disabled={intelligenceLoading}
              onClick={() => refreshIntelligence()}
              className={SNT_BTN_SECONDARY}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${intelligenceLoading ? 'animate-spin' : ''}`} />
              <span>Refresh Analysis</span>
            </button>
          }
        />

        <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <MetricTile
            label="Organization Dynamic Risk"
            value={orgRisk ? `${orgRisk.score}/100` : 'Evaluating...'}
            hint={orgRisk ? `${orgRisk.level} · 7-factor model` : 'Awaiting telemetry'}
            tone={
              orgRisk?.level === 'CRITICAL'
                ? 'critical'
                : orgRisk?.level === 'HIGH'
                  ? 'warning'
                  : 'nominal'
            }
          />
          <MetricTile
            label="Behavioral Anomalies"
            value={anomalousCount}
            hint={`Across ${workspace.agents.length} registered agents`}
            tone={anomalousCount > 0 ? 'warning' : 'default'}
          />
          <MetricTile
            label="High / Critical Events"
            value={highRiskEvents.length}
            hint={`Failed auths: ${systemHealth?.recentFailedAuthsTotal ?? 0}`}
            tone={highRiskEvents.length > 0 ? 'critical' : 'default'}
          />
          <MetricTile
            label="Auto-Block Threshold"
            value={`>= ${workspace.organization.autoBlockThreshold ?? 95}/100`}
            hint="Server-enforced limit"
          />
        </section>

        {selectedRisk && (
          <SurfacePanel
            title="Dynamic Risk Attribution & Explainability"
            description="Strictly separates verified telemetry facts, deterministic policy triggers, statistical deviations, and inferred posture."
            headerRight={
              <select
                aria-label="Select risk evaluation subject"
                value={selectedRiskSubjectId}
                onChange={(e) => setSelectedRiskSubjectId(e.target.value)}
                className={SNT_SELECT_CLASS}
              >
                <option value="org">Organization Posture ({workspace.organization.name})</option>
                {agentRisks.map((ar) => (
                  <option key={ar.subjectId} value={ar.subjectId}>
                    Agent: {ar.subjectName} ({ar.score}/100 · {ar.level})
                  </option>
                ))}
              </select>
            }
          >
            <div className="space-y-5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--snt-border)] pb-3">
                <div className="flex items-center gap-2.5 flex-wrap">
                  <RiskLevelLabel level={selectedRisk.level} />
                  <span className="text-[var(--snt-text-muted)]" aria-hidden="true">·</span>
                  <span className="font-mono text-[var(--snt-text-primary)] font-semibold tabular-nums">
                    Score {selectedRisk.score}/100
                  </span>
                  <span className="text-[var(--snt-text-muted)]" aria-hidden="true">·</span>
                  <span className="font-mono text-[var(--snt-text-secondary)]">
                    {selectedRisk.inferredRiskAssessment.methodologyNote}
                  </span>
                </div>
                <span className="font-mono text-[11px] text-[var(--snt-text-muted)] tabular-nums">
                  Evaluated {formatRelativeTime(selectedRisk.evaluatedAtMs)}
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <p className="font-mono text-[11px] uppercase tracking-wider text-[var(--snt-text-primary)]">
                    1. Observed Facts (Raw Telemetry)
                  </p>
                  <ul className="space-y-1 text-[var(--snt-text-secondary)] font-mono text-[11px]">
                    {selectedRisk.observedFacts.map((fact, idx) => (
                      <li key={`fact-${idx}`}>• {fact}</li>
                    ))}
                  </ul>
                </div>

                <div className="space-y-1.5">
                  <p className="font-mono text-[11px] uppercase tracking-wider text-[var(--snt-warn-text)]">
                    2. Deterministic Rule Detections
                  </p>
                  {selectedRisk.deterministicDetections.length === 0 ? (
                    <p className="text-[var(--snt-text-muted)]">
                      No deterministic violation rules triggered.
                    </p>
                  ) : (
                    <ul className="space-y-1 text-[var(--snt-text-secondary)] font-mono text-[11px]">
                      {selectedRisk.deterministicDetections.map((det, idx) => (
                        <li key={`det-${idx}`}>• {det}</li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="space-y-1.5">
                  <p className="font-mono text-[11px] uppercase tracking-wider text-[var(--snt-text-primary)]">
                    3. Statistical Baseline Indicators
                  </p>
                  {selectedRisk.statisticalIndicators.length === 0 ? (
                    <p className="text-[var(--snt-text-muted)]">
                      Within expected statistical envelope.
                    </p>
                  ) : (
                    <ul className="space-y-1 text-[var(--snt-text-secondary)] font-mono text-[11px]">
                      {selectedRisk.statisticalIndicators.map((stat, idx) => (
                        <li key={`stat-${idx}`}>• {stat}</li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="space-y-1.5">
                  <p className="font-mono text-[11px] uppercase tracking-wider text-[var(--snt-ok-text)]">
                    4. Inferred Risk Assessment
                  </p>
                  <p className="text-[var(--snt-text-primary)] leading-relaxed">
                    {selectedRisk.inferredRiskAssessment.rationale}
                  </p>
                </div>
              </div>

              <div className="border-t border-[var(--snt-border)] pt-4">
                <p className="font-mono text-[11px] uppercase tracking-wider text-[var(--snt-text-muted)] mb-2">
                  Weighted Factor Breakdown
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {selectedRisk.factors.map((f) => (
                    <div
                      key={f.dimension}
                      className="border border-[var(--snt-border)] bg-[var(--snt-bg-inset)] rounded-md p-3 space-y-0.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[var(--snt-text-primary)] font-medium">{f.label}</span>
                        <span className="font-mono text-[var(--snt-text-primary)] tabular-nums">
                          {f.score}/{f.maxWeight}
                        </span>
                      </div>
                      <p className="text-[11px] text-[var(--snt-text-secondary)] tabular-nums">
                        {f.summary}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </SurfacePanel>
        )}

        <SurfacePanel
          title="Agent Behavioral Baselines & Anomaly Detection"
          description="Per-agent statistical baseline tracking compared against recent telemetry windows."
          headerRight={<Activity className="w-4 h-4 text-[var(--snt-text-secondary)]" />}
          padded={false}
        >
          {behaviors.length === 0 ? (
            <EmptyState
              title="No behavioral data indexed yet"
              description="Ingest events or execute protected agent actions to establish baseline distributions."
            />
          ) : (
            <div className="divide-y divide-[var(--snt-border)] text-xs">
              {behaviors.map((b) => (
                <div key={b.agentId} className="p-4 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 flex-wrap">
                      <button
                        type="button"
                        onClick={() => onNavigate('agent-details', 'security', b.agentId)}
                        className="font-medium text-[var(--snt-text-primary)] hover:underline cursor-pointer"
                      >
                        {b.agentName}
                      </button>
                      <span className="text-[var(--snt-text-muted)]" aria-hidden="true">·</span>
                      <AgentStatusLabel status={b.status} />
                      <span className="text-[var(--snt-text-muted)]" aria-hidden="true">·</span>
                      <span className="font-mono text-[11px] text-[var(--snt-text-secondary)] tabular-nums">
                        Samples: {b.baseline.sampleCount} (
                        {b.baseline.warmupComplete ? 'Warmup complete' : 'Warmup incomplete'})
                      </span>
                    </div>
                    <div className="flex items-center gap-3 font-mono text-[11px] tabular-nums">
                      <span
                        className={
                          b.anomalyScore >= 60
                            ? 'text-[var(--snt-crit-text)]'
                            : b.anomalyScore >= 30
                              ? 'text-[var(--snt-warn-text)]'
                              : 'text-[var(--snt-ok-text)]'
                        }
                      >
                        Anomaly {b.anomalyScore}/100 ({b.classification})
                      </span>
                      <span className="text-[var(--snt-text-secondary)]">
                        Denied {b.baseline.denialRatePct}%
                      </span>
                      <span className="text-[var(--snt-text-secondary)]">
                        Avg ${b.baseline.avgCostUsd.toFixed(4)}
                      </span>
                    </div>
                  </div>

                  {b.findings.length === 0 ? (
                    <p className="text-[11px] text-[var(--snt-text-muted)]">
                      {b.baseline.warmupComplete
                        ? 'Nominal behavior within historical capability, volume, and cost baselines.'
                        : 'Warmup incomplete (<4 samples); statistical drift checks held conservative.'}
                    </p>
                  ) : (
                    <div className="space-y-1.5 pt-1">
                      {b.findings.map((an) => (
                        <div
                          key={an.id}
                          className="border border-[var(--snt-warn-border)] bg-[var(--snt-bg-inset)] rounded-md px-3 py-2 space-y-0.5 text-[11px]"
                        >
                          <div className="flex items-center gap-2 flex-wrap">
                            <RiskLevelLabel level={an.severity} />
                            <span className="font-medium text-[var(--snt-text-primary)]">
                              {an.title}
                            </span>
                            <span className="font-mono text-[var(--snt-text-muted)]">
                              ({an.category} · {an.confidenceLabel})
                            </span>
                          </div>
                          <p className="text-[var(--snt-text-secondary)]">{an.detectionReason}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </SurfacePanel>

        <SurfacePanel
          title="Deterministic & Behavioral Heuristic Matrix"
          description="Non-ML server evaluation rules + per-agent statistical baselines."
          headerRight={<ShieldCheck className="w-4 h-4 text-[var(--snt-text-secondary)]" />}
          padded={false}
        >
          <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-[var(--snt-border)] text-xs">
            {[
              ['PII & Regulated Datasets (+32)', 'Matches pii, ssn, passport, tax_id, customer_records, user_emails'],
              ['Credential & Vault Access (+40)', 'Matches secret, vault, kms, private_key, api_key, token, oauth, .env'],
              ['Destructive Financial Ops (+35)', 'Matches drop, truncate, delete_all, bulk_refund, wire_transfer, payout'],
              ['Privileged Shell & Code (+30)', 'Matches shell, bash, exec, eval, sudo, chmod, ssh'],
              ['Exfiltration Destinations (+38)', 'Matches exfiltrate, webhook.site, ngrok, pastebin, external_bucket'],
              ['Behavioral Baseline Deviation (+14 to +28)', 'Flags unseen tools after warmup (>=4 samples), >4x cost spikes, escalation chains, and repeat blocks'],
              ['Anomaly & Auth Telemetry (+20 to +25)', 'Flags burst calls >=80% of org limit, >=3 failed auths/5m, or >$1.50/call spikes'],
              ['5-Part Risk Explainability Output', 'Outputs: (1) What happened, (2) Why risky, (3) Policy matched, (4) Recommended action, (5) Enforced state'],
            ].map(([rule, desc]) => (
              <div key={rule} className="p-4 border-b border-[var(--snt-border)] space-y-1">
                <p className="font-mono text-[var(--snt-text-primary)] font-medium">{rule}</p>
                <p className="text-[var(--snt-text-secondary)]">{desc}</p>
              </div>
            ))}
          </div>
        </SurfacePanel>

        {attackPathReport && (
          <SurfacePanel
            title="Cross-Agent Attack-Path & Blast-Radius Analysis"
            description="Directed capability-to-resource graph across active agent credentials and policies."
            headerRight={
              <span className="font-mono text-[11px] text-[var(--snt-text-muted)] tabular-nums">
                {attackPathReport.nodeCount} nodes · {attackPathReport.edgeCount} edges
              </span>
            }
          >
            <div className="space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 border-b border-[var(--snt-border)] pb-4 text-xs">
                <div>
                  <span className="text-[var(--snt-text-secondary)] block">
                    Organization Blast Radius
                  </span>
                  <span className="font-mono text-xl font-semibold text-[var(--snt-warn-text)] tabular-nums">
                    {attackPathReport.orgBlastRadiusScore}/100
                  </span>
                </div>
                <div>
                  <span className="text-[var(--snt-text-secondary)] block">Graph Topology</span>
                  <span className="font-mono text-xl font-semibold text-[var(--snt-text-primary)] tabular-nums">
                    {attackPathReport.nodeCount} nodes · {attackPathReport.edgeCount} edges
                  </span>
                </div>
                <div>
                  <span className="text-[var(--snt-text-secondary)] block">
                    Detected Escalation Paths
                  </span>
                  <span
                    className={`font-mono text-xl font-semibold tabular-nums ${
                      attackPathReport.findings.length > 0
                        ? 'text-[var(--snt-crit-text)]'
                        : 'text-[var(--snt-text-primary)]'
                    }`}
                  >
                    {attackPathReport.findings.length}
                  </span>
                </div>
              </div>

              {attackPathReport.findings.length === 0 ? (
                <p className="text-xs text-[var(--snt-ok-text)] py-2">
                  No unguarded cross-agent escalation or exfiltration chains detected across active policies.
                </p>
              ) : (
                <div className="divide-y divide-[var(--snt-border)]">
                  {attackPathReport.findings.map((finding) => (
                    <div key={finding.id} className="py-3.5 first:pt-0 last:pb-0 space-y-2 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          <RiskLevelLabel level={finding.severity} />
                          <span className="font-mono text-[11px] text-[var(--snt-text-muted)]">
                            {finding.kind}
                          </span>
                          <span className="font-medium text-[var(--snt-text-primary)]">
                            {finding.title}
                          </span>
                        </div>
                        <span className="font-mono text-[11px] text-[var(--snt-warn-text)] tabular-nums">
                          Blast {finding.blastRadiusScore}/100
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-[var(--snt-text-primary)]">
                        {finding.pathNodes.map((node, idx) => (
                          <span key={`${finding.id}-${node}-${idx}`} className="inline-flex items-center gap-1.5">
                            <span>{node}</span>
                            {idx < finding.pathNodes.length - 1 && (
                              <ArrowRight className="w-3 h-3 text-[var(--snt-text-muted)]" />
                            )}
                          </span>
                        ))}
                      </div>

                      <p className="text-[var(--snt-text-secondary)] leading-relaxed">
                        {finding.explanation}
                      </p>
                      <p className="text-[var(--snt-ok-text)] text-[11px]">
                        Mitigation: {finding.recommendedMitigation}
                      </p>
                    </div>
                  ))}
                </div>
              )}

              <div className="border-t border-[var(--snt-border)] pt-4">
                <div className="md:hidden divide-y divide-[var(--snt-border)]">
                  {attackPathReport.agentExposure.map((item) => (
                    <div key={item.agentId} className="py-3 space-y-1 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => onNavigate('agent-details', 'permissions', item.agentId)}
                          className="font-medium text-[var(--snt-text-primary)] hover:underline cursor-pointer"
                        >
                          {item.agentName}
                        </button>
                        <span className="font-mono text-[var(--snt-warn-text)] tabular-nums">
                          {item.blastRadiusScore}/100
                        </span>
                      </div>
                      <p className="font-mono text-[11px] text-[var(--snt-text-secondary)]">
                        Tiers: {item.reachableTiers.join(', ') || 'Isolated'}
                      </p>
                    </div>
                  ))}
                </div>

                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-[var(--snt-border)] bg-[var(--snt-bg-table-head)] text-[var(--snt-text-muted)]">
                        <th className="py-2.5 px-3 font-medium">Agent</th>
                        <th className="py-2.5 px-3 font-medium">Env</th>
                        <th className="py-2.5 px-3 font-medium">Blast Score</th>
                        <th className="py-2.5 px-3 font-medium">Reachable Tiers</th>
                        <th className="py-2.5 px-3 font-medium">Unguarded Scopes</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--snt-border)]">
                      {attackPathReport.agentExposure.map((item) => (
                        <tr key={item.agentId} className="hover:bg-[var(--snt-bg-hover)]">
                          <td className="py-2.5 px-3 font-medium text-[var(--snt-text-primary)]">
                            <button
                              type="button"
                              onClick={() => onNavigate('agent-details', 'permissions', item.agentId)}
                              className="hover:underline cursor-pointer"
                            >
                              {item.agentName}
                            </button>
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-[var(--snt-text-muted)]">
                            {item.environment}
                          </td>
                          <td className="py-2.5 px-3 font-mono tabular-nums text-[var(--snt-warn-text)]">
                            {item.blastRadiusScore}/100
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-[var(--snt-text-secondary)]">
                            {item.reachableTiers.length > 0 ? item.reachableTiers.join(', ') : 'Isolated'}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-[var(--snt-text-muted)]">
                            {item.unguardedCategories.length > 0
                              ? item.unguardedCategories.join(', ')
                              : 'Scoped'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </SurfacePanel>
        )}
      </div>
    );
  }

  // ============================================================================
  // SECTION: EMERGENCY CONTROLS + AUTONOMOUS RESPONSE POLICY ENGINE
  // ============================================================================
  if (section === 'emergency-controls') {
    return (
      <div className="space-y-6">
        <PageHeader
          eyebrow="Security Operations"
          title="Emergency Controls & Autonomous Response Policy"
          description="Configure bounded security automation guardrails and execute immediate fleet containment across agents and credentials."
          actions={<ShieldAlert className="w-5 h-5 text-[var(--snt-crit-text)]" />}
        />

        {intelFeedback && (
          <InlineNotice tone={intelFeedback.tone === 'err' ? 'error' : 'success'}>
            {intelFeedback.text}
          </InlineNotice>
        )}

        <SurfacePanel
          title="Autonomous Response Policy Configuration"
          description="Controls whether detections stay advisory, queue for administrator approval, or execute bounded auto-containment."
          headerRight={
            <span className="font-mono text-[11px] text-[var(--snt-text-primary)] flex items-center gap-1.5">
              <Sliders className="w-3.5 h-3.5 text-[var(--snt-text-secondary)]" />
              <span>{MODE_LABELS[draftMode]}</span>
            </span>
          }
        >
          <form onSubmit={handleSaveResponsePolicy} className="space-y-4 text-xs">
            {!isAdmin && (
              <PermissionDeniedNotice
                requiredRole="admin"
                currentRole={userRole}
                context="autonomous response policy"
              />
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <label className="space-y-1 block">
                <span className="text-[var(--snt-text-secondary)] block">Response Enforcement Mode</span>
                <select
                  aria-label="Response enforcement mode"
                  disabled={!isAdmin}
                  value={draftMode}
                  onChange={(e) => setDraftMode(e.target.value as ResponseMode)}
                  className={`${SNT_SELECT_CLASS} w-full`}
                >
                  <option value="monitor_only">monitor_only (Observe only)</option>
                  <option value="recommend">recommend (Advisory queue)</option>
                  <option value="require_approval">require_approval (Two-step approval)</option>
                  <option value="controlled_auto">controlled_auto (Bounded auto-containment)</option>
                </select>
              </label>

              <label className="space-y-1 block">
                <span className="text-[var(--snt-text-secondary)] block">
                  Auto-Contain Severity Threshold
                </span>
                <select
                  aria-label="Auto-contain severity threshold"
                  disabled={!isAdmin}
                  value={draftSeverity}
                  onChange={(e) => setDraftSeverity(e.target.value as 'HIGH' | 'CRITICAL')}
                  className={`${SNT_SELECT_CLASS} w-full`}
                >
                  <option value="CRITICAL">CRITICAL only</option>
                  <option value="HIGH">HIGH &amp; CRITICAL</option>
                </select>
              </label>

              <label className="space-y-1 block">
                <span className="text-[var(--snt-text-secondary)] block">Max Auto-Actions / Hour</span>
                <input
                  type="number"
                  min={0}
                  max={100}
                  disabled={!isAdmin}
                  aria-label="Max auto actions per hour"
                  value={draftRateCap}
                  onChange={(e) => setDraftRateCap(Math.max(0, Math.min(100, Number(e.target.value))))}
                  className={`${SNT_INPUT_CLASS} tabular-nums font-mono`}
                />
              </label>
            </div>

            <div className="space-y-2 border-t border-[var(--snt-border)] pt-3">
              <p className="text-[var(--snt-text-secondary)]">Permitted Automated Actions</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {RESPONSE_ACTION_META.map((act) => (
                  <label
                    key={act.id}
                    className="flex items-center gap-2 text-[var(--snt-text-primary)] cursor-pointer py-1"
                  >
                    <input
                      type="checkbox"
                      disabled={!isAdmin}
                      checked={draftEnabledActions.includes(act.id)}
                      onChange={() => toggleDraftAction(act.id)}
                      className="rounded border-[var(--snt-border-strong)] bg-[var(--snt-bg-inset)]"
                    />
                    <span>{act.label}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-t border-[var(--snt-border)] pt-3">
              <label className="flex items-center gap-2 text-[var(--snt-text-secondary)] cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!isAdmin}
                  checked={draftRequireKeyApproval}
                  onChange={(e) => setDraftRequireKeyApproval(e.target.checked)}
                  className="rounded border-[var(--snt-border-strong)] bg-[var(--snt-bg-inset)]"
                />
                <span>Always require explicit admin approval before revoking critical API keys</span>
              </label>

              <button
                type="submit"
                disabled={!isAdmin || policySaving}
                className={SNT_BTN_PRIMARY}
              >
                {policySaving ? 'Saving Policy...' : 'Save Response Policy'}
              </button>
            </div>
          </form>
        </SurfacePanel>

        <InlineNotice tone="error">
          Containment operations immediately abort subsequent gateway authorizations and capability verifications. Restoring a REVOKED agent automatically rotates its API credential before re-activation.
        </InlineNotice>

        <SurfacePanel title="Multi-Agent Emergency Kill Switch" padded={false}>
          <div className="px-5 py-3.5 border-b border-[var(--snt-border)] flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={selectAll} className={SNT_BTN_SECONDARY}>
                {selectedIds.length === workspace.agents.length ? 'Clear Selection' : 'Select All Agents'}
              </button>
              <span className="font-mono text-[var(--snt-text-muted)]">
                {selectedIds.length} selected
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={bulkReason}
                onChange={(e) => setBulkReason(e.target.value)}
                aria-label="Bulk emergency action reason"
                className={`${SNT_INPUT_CLASS} w-full sm:w-56`}
              />
              <button
                type="button"
                disabled={selectedIds.length === 0}
                onClick={() =>
                  setEmergencyConfirm({ kind: 'bulk', status: 'PAUSED', label: 'Bulk Pause' })
                }
                className={SNT_BTN_WARNING}
              >
                Bulk Pause
              </button>
              <button
                type="button"
                disabled={selectedIds.length === 0}
                onClick={() =>
                  setEmergencyConfirm({ kind: 'bulk', status: 'BLOCKED', label: 'Bulk Block' })
                }
                className={SNT_BTN_CRITICAL}
              >
                Bulk Block
              </button>
              <button
                type="button"
                disabled={selectedIds.length === 0}
                onClick={() =>
                  setEmergencyConfirm({ kind: 'bulk', status: 'REVOKED', label: 'Revoke Keys' })
                }
                className={SNT_BTN_CRITICAL}
              >
                Revoke Keys
              </button>
            </div>
          </div>

          <div className="divide-y divide-[var(--snt-border)]">
            {workspace.agents.map((agent) => {
              const checked = selectedIds.includes(agent.id);
              return (
                <div
                  key={agent.id}
                  className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <label className="min-w-0 flex items-center gap-3 flex-wrap cursor-pointer">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleSelect(agent.id)}
                      className="rounded border-[var(--snt-border-strong)] bg-[var(--snt-bg-inset)]"
                    />
                    <span className="text-xs font-medium text-[var(--snt-text-primary)] truncate">
                      {agent.name}
                    </span>
                    <span className="text-[var(--snt-text-muted)]" aria-hidden="true">·</span>
                    <AgentStatusLabel status={agent.status} />
                    <span className="text-[var(--snt-text-muted)]" aria-hidden="true">·</span>
                    <span className="font-mono text-[11px] text-[var(--snt-text-secondary)] tabular-nums">
                      Risk {agent.riskScore}/100
                    </span>
                  </label>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {agent.status === 'ACTIVE' && (
                      <button
                        type="button"
                        onClick={() =>
                          setAgentStatus(agent.id, 'PAUSED', 'Emergency pause from Security Operations')
                        }
                        aria-label={`Emergency pause ${agent.name}`}
                        className={`${SNT_BTN_WARNING} !px-2.5 !py-1.5 text-[11px]`}
                      >
                        <PauseCircle className="w-3 h-3" />
                        <span>Pause</span>
                      </button>
                    )}
                    {!agent.keyRevoked && (
                      <button
                        type="button"
                        onClick={() =>
                          setEmergencyConfirm({
                            kind: 'revoke-one',
                            agentId: agent.id,
                            agentName: agent.name,
                          })
                        }
                        aria-label={`Emergency revoke ${agent.name}`}
                        className={`${SNT_BTN_CRITICAL} !px-2.5 !py-1.5 text-[11px]`}
                      >
                        <KeyRound className="w-3 h-3" />
                        <span>Revoke Key</span>
                      </button>
                    )}
                    {agent.status !== 'ACTIVE' && (
                      <button
                        type="button"
                        onClick={() =>
                          authorizedRestoreAgent(agent.id, 'Authorized recovery via Emergency Controls')
                        }
                        aria-label={`Restore ${agent.name}`}
                        className={`${SNT_BTN_PRIMARY} !px-2.5 !py-1.5 text-[11px]`}
                      >
                        <CheckCircle2 className="w-3 h-3" />
                        <span>Authorized Restore</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onNavigate('agent-details', 'security', agent.id)}
                      className={`${SNT_BTN_SECONDARY} !px-2.5 !py-1.5 text-[11px]`}
                    >
                      Inspect
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </SurfacePanel>

        <ConfirmActionDialog
          open={Boolean(emergencyConfirm)}
          title={
            emergencyConfirm?.kind === 'bulk'
              ? `Confirm ${emergencyConfirm.label}`
              : `Revoke Credential for ${emergencyConfirm?.agentName ?? ''}`
          }
          description={
            emergencyConfirm?.kind === 'bulk'
              ? `Apply ${emergencyConfirm.status} synchronously across ${selectedIds.length} selected agent(s).`
              : `Immediately revoke active API credentials and block ${emergencyConfirm?.agentName ?? ''}.`
          }
          targetLabel={
            emergencyConfirm?.kind === 'bulk'
              ? `${selectedIds.length} agent(s) · Reason: ${bulkReason}`
              : emergencyConfirm?.agentId
          }
          consequence={
            emergencyConfirm?.kind === 'bulk' && emergencyConfirm.status === 'PAUSED'
              ? 'Paused agents fail closed on new execution requests until resumed.'
              : 'Revoked credentials and blocked agents fail closed across all gateway and PEP checks.'
          }
          severity={
            emergencyConfirm?.kind === 'bulk' && emergencyConfirm.status === 'PAUSED'
              ? 'warning'
              : 'critical'
          }
          confirmLabel={emergencyConfirm?.kind === 'bulk' ? emergencyConfirm.label : 'Revoke Key'}
          onCancel={() => setEmergencyConfirm(null)}
          onConfirm={async () => {
            if (!emergencyConfirm) return;
            const action = emergencyConfirm;
            setEmergencyConfirm(null);
            if (action.kind === 'bulk') {
              await bulkSetAgentStatus(selectedIds, action.status, bulkReason);
            } else {
              await revokeAndBlockAgent(
                action.agentId,
                'Emergency credential revocation from Security Operations'
              );
            }
          }}
        />
      </div>
    );
  }

  // ============================================================================
  // SECTION: SECURITY ALERTS & UNIFIED SECURITY INTELLIGENCE CENTER
  // ============================================================================
  const posture = intelligenceOverview?.postureStatus ?? 'guarded';
  const trendBuckets = intelligenceOverview?.trendBuckets ?? [];
  const trendMax = Math.max(1, ...trendBuckets.map((b) => b.totalEvents));
  const anomalousFleetCount = (intelligenceOverview?.agentBehaviors ?? []).filter(
    (b) => b.classification === 'anomalous'
  ).length;
  const criticalIncidentCount = intelligenceOverview?.incidentStats.bySeverity.CRITICAL ?? 0;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Security Operations"
        title="Security Intelligence & Incident Response"
        description="Correlated security incidents, advisory recommendations, behavioral triage, raw gateway alerts, and reversible containment responses."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {canOperate && (
              <button
                type="button"
                disabled={busyId === 'correlate'}
                onClick={handleRunCorrelation}
                className={SNT_BTN_PRIMARY}
              >
                <Activity className="w-3.5 h-3.5" />
                <span>{busyId === 'correlate' ? 'Correlating...' : 'Run Correlation'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => onNavigate('emergency-controls')}
              className={SNT_BTN_SECONDARY}
            >
              <Sliders className="w-3.5 h-3.5" />
              <span>Response Policy</span>
            </button>
          </div>
        }
      />

      <SegmentedTabs
        ariaLabel="Security operations views"
        value={alertsTab}
        onChange={setAlertsTab}
        tabs={[
          { id: 'intelligence', label: 'Security Intelligence', count: activeIncidentCount },
          { id: 'raw-alerts', label: 'Raw Security Alerts', count: unresolvedAlertCount },
          {
            id: 'responses',
            label: 'Response Log & Approvals',
            count: pendingResponseCount > 0 ? pendingResponseCount : intelligenceResponses.length,
          },
        ]}
      />

      {intelFeedback && (
        <InlineNotice
          tone={
            intelFeedback.tone === 'err'
              ? 'error'
              : intelFeedback.tone === 'pending'
                ? 'warning'
                : 'success'
          }
        >
          {intelFeedback.text}
        </InlineNotice>
      )}

      {alertsTab === 'intelligence' && (
        <div className="space-y-5">
          <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <MetricTile
              label="Security Posture"
              value={posture.toUpperCase()}
              hint={
                intelligenceOverview?.organizationRisk
                  ? `Risk ${intelligenceOverview.organizationRisk.score}/100`
                  : 'Initializing...'
              }
              tone={POSTURE_TONE[posture]}
            />
            <MetricTile
              label="Active Incidents"
              value={activeIncidentCount}
              hint={`${criticalIncidentCount} critical · ${intelligenceIncidents.length} total`}
              tone={activeIncidentCount > 0 ? 'critical' : 'nominal'}
            />
            <MetricTile
              label="Anomalous Agents"
              value={anomalousFleetCount}
              hint={`Pending recommendations: ${intelligenceRecommendations.length}`}
              tone={anomalousFleetCount > 0 ? 'warning' : 'default'}
            />
            <MetricTile
              label="Response Policy Mode"
              value={serverPolicy?.mode ?? 'recommend'}
              hint={
                pendingResponseCount > 0
                  ? `${pendingResponseCount} pending admin approval`
                  : `Auto threshold: ${serverPolicy?.autoContainSeverity ?? 'CRITICAL'}`
              }
            />
          </section>

          <SurfacePanel
            title={`Correlated Security Incidents (${filteredIncidents.length})`}
            description="Deduplicated multi-signal detections across policy denials, auth failures, capability misuse, and anomalous spikes."
            headerRight={
              <div className="flex flex-wrap items-center gap-2">
                <FilterButtonGroup<'active' | 'all'>
                  ariaLabel="Filter incident status"
                  value={incidentFilter}
                  onChange={setIncidentFilter}
                  options={[
                    { id: 'active', label: 'Active' },
                    { id: 'all', label: 'All' },
                  ]}
                />
                <FilterButtonGroup<'all' | RiskLevel>
                  ariaLabel="Filter incident severity"
                  value={severityFilter}
                  onChange={setSeverityFilter}
                  options={[
                    { id: 'all', label: 'ALL' },
                    { id: 'CRITICAL', label: 'CRITICAL' },
                    { id: 'HIGH', label: 'HIGH' },
                    { id: 'MEDIUM', label: 'MEDIUM' },
                    { id: 'LOW', label: 'LOW' },
                  ]}
                />
              </div>
            }
            padded={false}
          >
            {filteredIncidents.length === 0 ? (
              <EmptyState
                title="No matching correlated incidents"
                description="All observed signals are within nominal baselines or filtered out. Click Run Correlation to re-evaluate recent telemetry."
              />
            ) : (
              <div className="divide-y divide-[var(--snt-border)]">
                {filteredIncidents.map((inc) => (
                  <div
                    key={inc.id}
                    className="p-4 lg:px-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 text-xs hover:bg-[var(--snt-bg-hover)]"
                  >
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <RiskLevelLabel level={inc.severity} />
                        <span className="text-[var(--snt-text-muted)]" aria-hidden="true">·</span>
                        <span className="font-mono uppercase text-[var(--snt-text-primary)]">
                          {inc.status}
                        </span>
                        <span className="text-[var(--snt-text-muted)]" aria-hidden="true">·</span>
                        <span className="font-mono text-[11px] text-[var(--snt-text-secondary)]">
                          {inc.pattern}
                        </span>
                        <span className="text-[var(--snt-text-muted)]" aria-hidden="true">·</span>
                        <span className="font-mono text-[11px] text-[var(--snt-text-muted)] tabular-nums">
                          {formatRelativeTime(inc.updatedAtMs)}
                        </span>
                      </div>
                      <h4 className="text-sm font-medium text-[var(--snt-text-primary)]">{inc.title}</h4>
                      <p className="text-[var(--snt-text-secondary)] leading-relaxed">
                        {inc.detectionReason}
                      </p>
                      <p className="font-mono text-[11px] text-[var(--snt-text-muted)] tabular-nums">
                        Agents: {inc.agentNames.join(', ') || 'Organization'} · Provenance:{' '}
                        {inc.correlatedEventIds.length} evt · {inc.correlatedExecutionIds.length} exe ·{' '}
                        {inc.correlatedAuthFailureIds.length} auth
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => setInspectIncidentId(inc.id)}
                        className={SNT_BTN_PRIMARY}
                      >
                        <FileSearch className="w-3.5 h-3.5" />
                        <span>Investigate</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </SurfacePanel>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <SurfacePanel
              title={`Advisory Recommendations (${intelligenceRecommendations.length})`}
              description="Strictly advisory — configurations are never altered silently without policy mode or operator execution."
              padded={false}
            >
              {intelligenceRecommendations.length === 0 ? (
                <EmptyState
                  title="No pending security recommendations"
                  description="No high-signal risks currently require mitigation."
                />
              ) : (
                <div className="divide-y divide-[var(--snt-border)] text-xs">
                  {intelligenceRecommendations.map((rec) => {
                    const needsAdmin = rec.requiredRole === 'admin' && !isAdmin;
                    return (
                      <div key={rec.id} className="p-4 space-y-2">
                        <div className="flex items-start justify-between gap-3">
                          <div className="space-y-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <RiskLevelLabel level={rec.riskLevel} />
                              <span className="font-mono text-[11px] text-[var(--snt-text-secondary)]">
                                {rec.actionType}
                              </span>
                              <span className="text-[var(--snt-text-muted)]" aria-hidden="true">·</span>
                              <span className="font-mono text-[11px] text-[var(--snt-text-muted)]">
                                Requires {rec.requiredRole}
                              </span>
                            </div>
                            <p className="font-medium text-[var(--snt-text-primary)]">{rec.title}</p>
                            <p className="text-[var(--snt-text-secondary)] leading-relaxed">
                              {rec.expectedSecurityBenefit}
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={!canOperate || needsAdmin || busyId === rec.id}
                            onClick={() => handleExecuteRecommendation(rec)}
                            title={
                              needsAdmin
                                ? 'Requires admin privileges'
                                : !canOperate
                                  ? 'Requires operator or admin privileges'
                                  : rec.operationalImpact
                            }
                            className={`${SNT_BTN_SECONDARY} shrink-0 !text-[11px]`}
                          >
                            {busyId === rec.id
                              ? 'Applying...'
                              : serverPolicy?.mode === 'require_approval'
                                ? 'Queue Approval'
                                : 'Apply Action'}
                          </button>
                        </div>
                        <p className="font-mono text-[11px] text-[var(--snt-text-muted)]">
                          Impact: {rec.operationalImpact} · {rec.rollbackGuidance}
                        </p>
                      </div>
                    );
                  })}
                </div>
              )}
            </SurfacePanel>

            <SurfacePanel
              title="Telemetry Activity & Block Rate Trend"
              description="Observed hourly gateway event counts and denied/blocked operations."
              headerRight={
                <span className="font-mono text-[11px] text-[var(--snt-text-muted)]">
                  {intelligenceOverview?.availability.historicalTrendStatus === 'available'
                    ? `${trendBuckets.length} hourly buckets`
                    : 'Trend unavailable'}
                </span>
              }
            >
              {intelligenceOverview?.availability.historicalTrendStatus !== 'available' ? (
                <div className="py-8 text-center space-y-2 text-xs">
                  <p className="text-[var(--snt-text-primary)] font-medium">
                    Historical Trend Unavailable
                  </p>
                  <p className="text-[var(--snt-text-muted)] max-w-sm mx-auto">
                    {intelligenceOverview?.availability.historicalTrendNote ||
                      'At least 2 distinct hourly telemetry buckets are required to display a trend chart without fabricating baseline history.'}
                  </p>
                </div>
              ) : (
                <div className="space-y-3 text-xs">
                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--snt-text-secondary)] pb-1">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-xs bg-[var(--snt-chart-ok)]" />
                      Permitted
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-xs bg-[var(--snt-chart-crit)]" />
                      Blocked / Denied
                    </span>
                  </div>
                  {trendBuckets.map((b) => {
                    const widthPct = Math.max(6, Math.round((b.totalEvents / trendMax) * 100));
                    const blockedPct =
                      b.totalEvents > 0 ? Math.round((b.blockedOrDenied / b.totalEvents) * 100) : 0;
                    const allowedPct = Math.max(0, 100 - blockedPct);
                    return (
                      <div key={b.bucketStartMs} className="space-y-1">
                        <div className="flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums">
                          <span className="text-[var(--snt-text-muted)]">{b.label}</span>
                          <span className="text-[var(--snt-text-secondary)]">
                            {b.totalEvents} events · {b.blockedOrDenied} blocked ({blockedPct}%) ·{' '}
                            {b.highRiskEvents} high-risk
                          </span>
                        </div>
                        <div className="h-2 bg-[var(--snt-chart-track)] rounded-xs overflow-hidden flex">
                          <div
                            className="h-full flex overflow-hidden"
                            style={{ width: `${widthPct}%` }}
                          >
                            {allowedPct > 0 && (
                              <div
                                className="bg-[var(--snt-chart-ok)] h-full"
                                style={{ width: `${allowedPct}%` }}
                              />
                            )}
                            {blockedPct > 0 && (
                              <div
                                className="bg-[var(--snt-chart-crit)] h-full"
                                style={{ width: `${blockedPct}%` }}
                              />
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </SurfacePanel>
          </div>
        </div>
      )}

      {alertsTab === 'raw-alerts' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <FilterButtonGroup<'unresolved' | 'all'>
              ariaLabel="Filter alert status"
              value={statusFilter}
              onChange={setStatusFilter}
              options={[
                { id: 'unresolved', label: 'Unresolved' },
                { id: 'all', label: 'All Alerts' },
              ]}
            />
            <FilterButtonGroup<'all' | RiskLevel>
              ariaLabel="Filter alert severity"
              value={severityFilter}
              onChange={setSeverityFilter}
              options={[
                { id: 'all', label: 'ALL' },
                { id: 'CRITICAL', label: 'CRITICAL' },
                { id: 'HIGH', label: 'HIGH' },
                { id: 'MEDIUM', label: 'MEDIUM' },
                { id: 'LOW', label: 'LOW' },
              ]}
            />
          </div>

          {filteredAlerts.length === 0 ? (
            <SurfacePanel>
              <EmptyState
                title="No alerts match the active filters"
                description="Switch to All Alerts or adjust severity filters to review historical detections."
              />
            </SurfacePanel>
          ) : (
            <div className="space-y-3">
              {filteredAlerts.map((alert) => {
                const targetAgent = workspace.agents.find((a) => a.id === alert.agentId);
                return (
                  <article
                    key={alert.id}
                    className="bg-[var(--snt-bg-surface)] border border-[var(--snt-border)] rounded-md p-5 space-y-3"
                  >
                    <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                      <div className="space-y-1.5 min-w-0">
                        <div className="flex items-center gap-2.5 flex-wrap">
                          <RiskLevelLabel level={alert.severity} />
                          <span className="text-[var(--snt-text-muted)]" aria-hidden="true">·</span>
                          <button
                            type="button"
                            onClick={() => onNavigate('agent-details', 'security', alert.agentId)}
                            className="text-xs font-medium text-[var(--snt-text-primary)] hover:underline cursor-pointer"
                          >
                            {alert.agentName}
                          </button>
                          {targetAgent && (
                            <>
                              <span className="text-[var(--snt-text-muted)]" aria-hidden="true">·</span>
                              <AgentStatusLabel status={targetAgent.status} />
                            </>
                          )}
                          <span className="text-[var(--snt-text-muted)]" aria-hidden="true">·</span>
                          <span className="font-mono text-[11px] text-[var(--snt-text-muted)]">
                            {alert.status} · {formatRelativeTime(alert.createdAtMs)}
                          </span>
                        </div>
                        <h3 className="text-sm font-medium text-[var(--snt-text-primary)]">
                          {alert.title}
                        </h3>
                        <p className="text-xs text-[var(--snt-text-secondary)] leading-relaxed">
                          {alert.explanation}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => onNavigate('agent-details', 'security', alert.agentId)}
                          className={SNT_BTN_SECONDARY}
                        >
                          <FileSearch className="w-3.5 h-3.5" />
                          <span>Inspect Agent</span>
                        </button>
                        {targetAgent?.status === 'ACTIVE' && (
                          <button
                            type="button"
                            onClick={() =>
                              setAgentStatus(
                                alert.agentId,
                                'PAUSED',
                                `Contained from alert ${alert.id}`
                              )
                            }
                            className={SNT_BTN_WARNING}
                          >
                            <PauseCircle className="w-3.5 h-3.5" />
                            <span>Contain Agent</span>
                          </button>
                        )}
                        {alert.status === 'open' && (
                          <button
                            type="button"
                            disabled={busyId === alert.id}
                            onClick={() => handleAlertUpdate(alert.id, 'acknowledged')}
                            className={SNT_BTN_SECONDARY}
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>Acknowledge</span>
                          </button>
                        )}
                        {alert.status !== 'resolved' && (
                          <button
                            type="button"
                            disabled={busyId === alert.id}
                            onClick={() => handleAlertUpdate(alert.id, 'resolved')}
                            className={SNT_BTN_PRIMARY}
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Resolve</span>
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="border-t border-[var(--snt-border)] pt-3 grid grid-cols-1 md:grid-cols-2 gap-3 text-[11px]">
                      <div>
                        <span className="text-[var(--snt-text-muted)] block mb-0.5">
                          Forensic Evidence
                        </span>
                        <p className="font-mono text-[var(--snt-text-secondary)] break-words">
                          {alert.evidence || alert.eventId}
                        </p>
                      </div>
                      <div>
                        <span className="text-[var(--snt-text-muted)] block mb-0.5">
                          Recommended Response
                        </span>
                        <p className="text-[var(--snt-text-primary)]">{alert.recommendedResponse}</p>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {alertsTab === 'responses' && (
        <SurfacePanel
          title={`Controlled Security Response Log (${intelligenceResponses.length})`}
          description="Audited record of queued approvals, executed containment actions, policy rejections, and state rollbacks."
          padded={false}
        >
          {intelligenceResponses.length === 0 ? (
            <EmptyState
              title="No security responses recorded yet"
              description="Responses executed manually from recommendations, incident triage, or controlled auto-containment appear here with full rollback controls."
            />
          ) : (
            <div className="divide-y divide-[var(--snt-border)] text-xs">
              {intelligenceResponses.map((rsp) => (
                <div key={rsp.id} className="p-4 lg:px-5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono font-semibold text-[var(--snt-text-primary)]">
                        {rsp.actionType}
                      </span>
                      <span className="text-[var(--snt-text-muted)]" aria-hidden="true">·</span>
                      <span className="text-[var(--snt-text-primary)]">{rsp.targetName}</span>
                      <span className="text-[var(--snt-text-muted)]" aria-hidden="true">·</span>
                      <span
                        className={`font-mono uppercase ${
                          rsp.status === 'executed'
                            ? 'text-[var(--snt-ok-text)]'
                            : rsp.status === 'pending_approval'
                              ? 'text-[var(--snt-warn-text)]'
                              : rsp.status === 'rolled_back'
                                ? 'text-[var(--snt-text-secondary)]'
                                : 'text-[var(--snt-crit-text)]'
                        }`}
                      >
                        {rsp.status}
                      </span>
                    </div>
                    <span className="font-mono text-[11px] text-[var(--snt-text-muted)] tabular-nums">
                      {rsp.triggerSource} ({rsp.policyModeAtRequest}) ·{' '}
                      {formatRelativeTime(rsp.updatedAtMs)}
                    </span>
                  </div>

                  <p className="text-[var(--snt-text-secondary)]">{rsp.outcomeDetail}</p>
                  <p className="font-mono text-[11px] text-[var(--snt-text-muted)]">
                    Actor: {rsp.requestedByEmail} · Reason: {rsp.reason} · {rsp.rollbackGuidance}
                  </p>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {rsp.status === 'pending_approval' && (
                      <>
                        <button
                          type="button"
                          disabled={!isAdmin || busyId === rsp.id}
                          onClick={() => handleApproveQueuedResponse(rsp.id, 'approved')}
                          className={SNT_BTN_PRIMARY}
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Approve &amp; Execute</span>
                        </button>
                        <button
                          type="button"
                          disabled={!isAdmin || busyId === rsp.id}
                          onClick={() => handleApproveQueuedResponse(rsp.id, 'rejected')}
                          className={SNT_BTN_SECONDARY}
                        >
                          Reject
                        </button>
                      </>
                    )}

                    {rsp.status === 'executed' && rsp.reversible && (
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={rollbackReasonById[rsp.id] ?? ''}
                          onChange={(e) =>
                            setRollbackReasonById((prev) => ({ ...prev, [rsp.id]: e.target.value }))
                          }
                          placeholder="Rollback reason..."
                          className={`${SNT_INPUT_CLASS} !w-48`}
                        />
                        <button
                          type="button"
                          disabled={!canOperate || busyId === rsp.id}
                          onClick={() => handleRollback(rsp.id)}
                          className={SNT_BTN_WARNING}
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Rollback Action</span>
                        </button>
                      </div>
                    )}

                    {rsp.incidentId && (
                      <button
                        type="button"
                        onClick={() => setInspectIncidentId(rsp.incidentId!)}
                        className={SNT_BTN_SECONDARY}
                      >
                        Inspect Incident
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </SurfacePanel>
      )}

      <SecurityIncidentDrawer
        incidentId={inspectIncidentId}
        onClose={() => setInspectIncidentId(null)}
        onInspectAgent={(agentId) => onNavigate('agent-details', 'security', agentId)}
      />
    </div>
  );
}
