import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  Check,
  Database,
  Radio,
  RefreshCw,
  ShieldAlert,
  X,
} from 'lucide-react';
import type { NavSectionId } from '../lib/navigation';
import { useSentinel } from '../lib/sentinelStore';
import {
  EmptyState,
  InlineNotice,
  MetricTile,
  PageHeader,
  SegmentedTabs,
  SNT_BTN_CRITICAL,
  SNT_BTN_PRIMARY,
  SNT_BTN_SECONDARY,
  SurfacePanel,
} from './SentinelPrimitives';
import {
  AgentStatusLabel,
  DecisionLabel,
  RiskLevelLabel,
  formatRelativeTime,
} from './StatusText';

type OverviewTab = 'overview' | 'posture';

export function OverviewView({
  section,
  initialTab,
  onNavigate,
}: {
  section: 'executive-dashboard' | 'system-health';
  initialTab?: string;
  onNavigate: (target: NavSectionId, subTab?: string, agentId?: string) => void;
}) {
  const {
    workspace,
    decideApproval,
    systemHealth,
    refreshSystemHealth,
    dlqItems,
    retryDlqItem,
    sseConnected,
    firestoreConnected,
    mode,
  } = useSentinel();

  const [tab, setTab] = useState<OverviewTab>(
    initialTab === 'posture' ? 'posture' : 'overview'
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const [quickDecisionNotice, setQuickDecisionNotice] = useState<{
    tone: 'warning' | 'success';
    message: string;
  } | null>(null);
  const [refreshingHealth, setRefreshingHealth] = useState(false);
  const [retryingDlqId, setRetryingDlqId] = useState<string | null>(null);

  useEffect(() => {
    if (initialTab === 'posture') setTab('posture');
    else if (initialTab === 'overview') setTab('overview');
  }, [initialTab]);

  const metrics = useMemo(() => {
    if (!workspace) {
      return {
        totalAgents: 0,
        activeAgents: 0,
        suspendedAgents: 0,
        pendingApprovals: 0,
        criticalAlerts: 0,
        totalCostUsd: 0,
      };
    }
    const totalAgents = workspace.agents.length;
    const activeAgents = workspace.agents.filter((a) => a.status === 'ACTIVE').length;
    const suspendedAgents = workspace.agents.filter(
      (a) => a.status === 'PAUSED' || a.status === 'BLOCKED' || a.status === 'REVOKED'
    ).length;
    const pendingApprovals = workspace.approvals.filter((a) => a.status === 'pending').length;
    const criticalAlerts = workspace.alerts.filter(
      (a) => a.status !== 'resolved' && (a.severity === 'CRITICAL' || a.severity === 'HIGH')
    ).length;
    const totalCostUsd = workspace.agents.reduce((sum, a) => sum + a.estimatedCostUsd, 0);
    return {
      totalAgents,
      activeAgents,
      suspendedAgents,
      pendingApprovals,
      criticalAlerts,
      totalCostUsd,
    };
  }, [workspace]);

  const executionBuckets = useMemo(() => {
    const events = workspace?.events ?? [];
    const labels = ['T-5h', 'T-4h', 'T-3h', 'T-2h', 'T-1h', 'Latest'];
    const buckets = labels.map((label) => ({ label, allowed: 0, held: 0, blocked: 0 }));
    const now = Date.now();
    for (const evt of events) {
      const ageHours = Math.floor(Math.max(0, now - evt.createdAtMs) / 3_600_000);
      const idx = Math.max(0, Math.min(5, 5 - Math.min(5, ageHours)));
      if (evt.decision === 'allowed') buckets[idx].allowed += 1;
      else if (evt.decision === 'pending_approval') buckets[idx].held += 1;
      else buckets[idx].blocked += 1;
    }
    const maxVal = Math.max(1, ...buckets.map((b) => b.allowed + b.held + b.blocked));
    return { buckets, maxVal };
  }, [workspace?.events]);

  if (!workspace) return null;

  const handleQuickDecision = async (id: string, decision: 'approved' | 'rejected') => {
    setBusyId(id);
    setQuickDecisionNotice(null);
    try {
      await decideApproval(
        id,
        decision,
        decision === 'approved' ? 'Approved from Command Center' : 'Rejected from Command Center'
      );
      setQuickDecisionNotice({
        tone: 'success',
        message:
          decision === 'approved'
            ? 'Operation approved and moved to Ready to Execute Gate.'
            : 'Operation rejected and blocked on gateway.',
      });
    } catch (err) {
      setQuickDecisionNotice({
        tone: 'warning',
        message:
          err instanceof Error
            ? err.message
            : 'Unable to record approval decision. Please refresh and verify queue state.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleRefreshHealth = async () => {
    setRefreshingHealth(true);
    try {
      await refreshSystemHealth();
    } finally {
      setRefreshingHealth(false);
    }
  };

  if (section === 'system-health') {
    return (
      <div className="space-y-6">
        <PageHeader
          eyebrow="Command Center"
          title="System Health & Gateway Diagnostics"
          description="Live server telemetry, SSE connection state, latency percentiles, and outbound webhook dead-letter recovery."
          actions={
            <button
              type="button"
              onClick={handleRefreshHealth}
              disabled={refreshingHealth}
              className={SNT_BTN_SECONDARY}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshingHealth ? 'animate-spin' : ''}`} />
              <span>{refreshingHealth ? 'Refreshing...' : 'Refresh Telemetry'}</span>
            </button>
          }
        />

        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <MetricTile
            label="Ingestion Gateway"
            value={systemHealth ? systemHealth.status.toUpperCase() : 'CHECKING'}
            hint={systemHealth ? `Uptime ${systemHealth.uptimeSec}s` : 'Probing runtime'}
            tone={systemHealth?.status === 'ok' ? 'nominal' : 'default'}
          />
          <MetricTile
            label="SSE Telemetry Stream"
            value={sseConnected ? 'CONNECTED' : 'RECONNECTING'}
            hint={`Active listeners: ${systemHealth?.sseConnections ?? 0}`}
            tone={sseConnected ? 'nominal' : 'warning'}
          />
          <MetricTile
            label="Persistence Layer"
            value={mode === 'demo' ? 'LOCAL SANDBOX' : firestoreConnected ? 'FIRESTORE LIVE' : 'OFFLINE'}
            hint={mode === 'demo' ? 'In-memory evaluation + runtime file' : 'Cloud Firestore verified'}
            tone={mode === 'demo' ? 'default' : firestoreConnected ? 'nominal' : 'critical'}
          />
          <MetricTile
            label="Process Memory (RSS)"
            value={systemHealth ? `${systemHealth.memoryRssMb} MB` : '—'}
            hint={
              systemHealth
                ? `Heap ${systemHealth.heapUsedMb} MB · ${systemHealth.nodeVersion}`
                : 'Awaiting telemetry'
            }
          />
        </section>

        <SurfacePanel
          title="Measured Gateway Latency & Runtime Counters"
          description="Computed directly from live Express middleware timings and sliding-window trackers."
        >
          <div className="space-y-4">
            <div className="grid grid-cols-2 md:grid-cols-5 gap-4 text-xs">
              <div>
                <span className="text-[var(--snt-text-muted)] block">API Latency (p50 / p95)</span>
                <span className="font-mono text-base text-[var(--snt-text-primary)] tabular-nums">
                  {systemHealth?.p50LatencyMs ?? 0}ms / {systemHealth?.p95LatencyMs ?? 0}ms
                </span>
              </div>
              <div>
                <span className="text-[var(--snt-text-muted)] block">Events / Min (1m Window)</span>
                <span className="font-mono text-base text-[var(--snt-text-primary)] tabular-nums">
                  {systemHealth?.eventsPerMin ?? 0}
                </span>
              </div>
              <div>
                <span className="text-[var(--snt-text-muted)] block">Avg Approval Turnaround</span>
                <span className="font-mono text-base text-[var(--snt-text-primary)] tabular-nums">
                  {systemHealth?.avgApprovalMs ? `${Math.round(systemHealth.avgApprovalMs)}ms` : '—'}
                </span>
              </div>
              <div>
                <span className="text-[var(--snt-text-muted)] block">Tracked Executions</span>
                <span className="font-mono text-base text-[var(--snt-text-primary)] tabular-nums">
                  {systemHealth?.activeExecutionsCount ?? 0}
                </span>
              </div>
              <div>
                <span className="text-[var(--snt-text-muted)] block">API 5xx Since Boot</span>
                <span
                  className={`font-mono text-base tabular-nums ${
                    (systemHealth?.apiErrorCountSinceBoot ?? 0) > 0
                      ? 'text-[var(--snt-warn-text)]'
                      : 'text-[var(--snt-text-primary)]'
                  }`}
                >
                  {systemHealth?.apiErrorCountSinceBoot ?? 0}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-5 gap-4 text-xs border-t border-[var(--snt-border)] pt-4">
              <div>
                <span className="text-[var(--snt-text-muted)] block">Synced Organizations</span>
                <span className="font-mono text-base text-[var(--snt-text-primary)] tabular-nums">
                  {systemHealth?.gatewayOrgCount ?? 0}
                </span>
              </div>
              <div>
                <span className="text-[var(--snt-text-muted)] block">Active / Total Agents</span>
                <span className="font-mono text-base text-[var(--snt-text-primary)] tabular-nums">
                  {systemHealth?.activeAgentsCount ?? 0} / {systemHealth?.registeredAgentsCount ?? 0}
                </span>
              </div>
              <div>
                <span className="text-[var(--snt-text-muted)] block">Ingested Since Boot</span>
                <span className="font-mono text-base text-[var(--snt-text-primary)] tabular-nums">
                  {systemHealth?.totalIngestedSinceBoot ?? 0}
                </span>
              </div>
              <div>
                <span className="text-[var(--snt-text-muted)] block">Dedupe Cache Keys</span>
                <span className="font-mono text-base text-[var(--snt-text-primary)] tabular-nums">
                  {systemHealth?.dedupeCacheSize ?? 0}
                </span>
              </div>
              <div>
                <span className="text-[var(--snt-text-muted)] block">Failed Auth Probes</span>
                <span
                  className={`font-mono text-base tabular-nums ${
                    (systemHealth?.recentFailedAuthsTotal ?? 0) > 0
                      ? 'text-[var(--snt-warn-text)]'
                      : 'text-[var(--snt-text-primary)]'
                  }`}
                >
                  {systemHealth?.recentFailedAuthsTotal ?? 0}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-5 gap-4 text-xs border-t border-[var(--snt-border)] pt-4">
              <div>
                <span className="text-[var(--snt-text-muted)] block">Protocol Standard</span>
                <span className="font-mono text-base text-[var(--snt-text-primary)]">
                  {systemHealth?.protocolVersion || 'SOEP-1.0'}
                </span>
              </div>
              <div>
                <span className="text-[var(--snt-text-muted)] block">Key Provider</span>
                <span className="font-mono text-xs text-[var(--snt-text-primary)] block">
                  {systemHealth?.keyProvider?.providerType || 'local_ed25519'} (
                  {systemHealth?.keyProvider?.hardwareBacked ? 'HSM/KMS' : 'Software'})
                </span>
                <span className="font-mono text-[10px] text-[var(--snt-text-muted)] truncate block">
                  kid={systemHealth?.capabilityActiveKid || '—'}
                </span>
              </div>
              <div>
                <span className="text-[var(--snt-text-muted)] block">JWKS / Service IDs</span>
                <span className="font-mono text-base text-[var(--snt-text-primary)] tabular-nums">
                  {systemHealth?.capabilityKeysCount ?? 0} keys · {systemHealth?.serviceIdentitiesCount ?? 0} PEPs
                </span>
              </div>
              <div>
                <span className="text-[var(--snt-text-muted)] block">Deployment Scope</span>
                <span
                  className={`font-mono text-xs ${
                    systemHealth?.distributedSafeAcrossNodes
                      ? 'text-[var(--snt-ok-text)]'
                      : 'text-[var(--snt-warn-text)]'
                  }`}
                >
                  {systemHealth?.distributedSafeAcrossNodes ? 'Multi-Node Distributed' : 'Single-Node Local'}
                </span>
              </div>
              <div>
                <span className="text-[var(--snt-text-muted)] block">Replay &amp; Audit Anchor</span>
                <span className="font-mono text-xs text-[var(--snt-text-primary)] block">
                  {systemHealth?.replayStoreBackend || 'atomic_file_claim_v1'}
                </span>
                <span className="font-mono text-[10px] text-[var(--snt-text-muted)] block">
                  {systemHealth?.auditAnchorType || 'local_hmac_hash_chain'}
                </span>
              </div>
            </div>

            <div className="text-[11px] text-[var(--snt-text-muted)] flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[var(--snt-border)]">
              <div className="flex flex-wrap items-center gap-2">
                <Database className="w-3.5 h-3.5 text-[var(--snt-text-secondary)]" />
                <span>Sampled: {systemHealth ? systemHealth.timestamp : 'Pending initial probe'}</span>
                <span aria-hidden="true">·</span>
                <Radio className="w-3.5 h-3.5 text-[var(--snt-text-secondary)]" />
                <span>
                  Snapshot: {systemHealth?.persistencePath || '.sentinel-runtime/gateway-state.json'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('resource-enforcement')}
                className="text-xs text-[var(--snt-text-primary)] hover:underline font-medium cursor-pointer"
              >
                Manage Signing Keys &amp; PEPs →
              </button>
            </div>
          </div>
        </SurfacePanel>

        <SurfacePanel
          title={`Outbound Webhook Dead-Letter Queue (${dlqItems.length})`}
          description="Failed critical alert webhook deliveries queued for manual or backoff retry."
          headerRight={
            <span className="font-mono text-[11px] text-[var(--snt-text-muted)] tabular-nums">
              Pending {systemHealth?.dlqPendingCount ?? 0} · Exhausted {systemHealth?.dlqExhaustedCount ?? 0}
            </span>
          }
          padded={false}
        >
          {dlqItems.length === 0 ? (
            <EmptyState
              title="Dead-letter queue is empty"
              description="Undelivered outbound alert webhooks appear here automatically when destination endpoints fail."
            />
          ) : (
            <div className="divide-y divide-[var(--snt-border)]">
              {dlqItems.map((item) => (
                <div key={item.id} className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="space-y-0.5 min-w-0">
                    <p className="font-medium text-[var(--snt-text-primary)]">
                      {item.integrationName} ({item.endpointHost}) ·{' '}
                      <span className="font-mono text-[var(--snt-warn-text)]">{item.status}</span>
                    </p>
                    <p className="font-mono text-[11px] text-[var(--snt-text-secondary)] truncate">
                      Attempts {item.attempts}/{item.maxAttempts} · {item.lastError || item.payloadSummary}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={retryingDlqId === item.id || item.status === 'delivered'}
                    onClick={async () => {
                      setRetryingDlqId(item.id);
                      try {
                        await retryDlqItem(item.id);
                      } catch {
                        // Error state is handled by store/health refresh
                      } finally {
                        setRetryingDlqId(null);
                      }
                    }}
                    className={SNT_BTN_SECONDARY}
                  >
                    {retryingDlqId === item.id
                      ? 'Retrying...'
                      : item.status === 'delivered'
                        ? 'Delivered'
                        : 'Retry Delivery'}
                  </button>
                </div>
              ))}
            </div>
          )}
        </SurfacePanel>
      </div>
    );
  }

  const pendingList = workspace.approvals.filter((a) => a.status === 'pending').slice(0, 4);
  const recentEvents = workspace.events.slice(0, 7);
  const allowedCount = workspace.events.filter((e) => e.decision === 'allowed').length;
  const heldCount = workspace.events.filter((e) => e.decision === 'pending_approval').length;
  const blockedCount = workspace.events.filter((e) => e.decision === 'blocked').length;
  const riskyAgents = [...workspace.agents].sort((a, b) => b.riskScore - a.riskScore);
  const openAlerts = workspace.alerts.filter((a) => a.status !== 'resolved');

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Command Center"
        title="Executive Security & Operational Overview"
        description={`Real-time fleet posture, authorization queue, and telemetry enforcement across ${workspace.organization.name}.`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onNavigate('execution-history')}
              className={SNT_BTN_SECONDARY}
            >
              <Activity className="w-3.5 h-3.5" />
              <span>Execution Control</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('emergency-controls')}
              className={SNT_BTN_CRITICAL}
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              <span>Emergency Controls</span>
            </button>
          </div>
        }
      />

      <SegmentedTabs<OverviewTab>
        value={tab}
        onChange={setTab}
        ariaLabel="Command Overview tabs"
        tabs={[
          { id: 'overview', label: 'Command Overview' },
          { id: 'posture', label: 'Posture & Risk Ranking', count: openAlerts.length },
        ]}
      />

      {tab === 'posture' ? (
        <div className="space-y-6">
          <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <MetricTile
              label="Allowed Events"
              value={allowedCount}
              tone={allowedCount > 0 ? 'nominal' : 'default'}
            />
            <MetricTile
              label="Held for Approval"
              value={heldCount}
              tone={heldCount > 0 ? 'warning' : 'default'}
            />
            <MetricTile
              label="Blocked Operations"
              value={blockedCount}
              tone={blockedCount > 0 ? 'critical' : 'default'}
            />
            <MetricTile
              label="Open Alerts"
              value={openAlerts.length}
              tone={openAlerts.length > 0 ? 'warning' : 'nominal'}
            />
          </section>

          <SurfacePanel
            title="Agent Risk Ranking"
            description="Select any agent to inspect least-privilege scopes, credentials, and audit history."
            headerRight={
              <button
                type="button"
                onClick={() => onNavigate('security-alerts')}
                className="text-xs text-[var(--snt-text-primary)] hover:underline font-medium cursor-pointer"
              >
                Open Security Alerts →
              </button>
            }
            padded={false}
          >
            {/* Mobile cards */}
            <div className="md:hidden divide-y divide-[var(--snt-border)]">
              {riskyAgents.map((agent) => (
                <div key={agent.id} className="p-4 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => onNavigate('agent-details', 'overview', agent.id)}
                      className="font-medium text-[var(--snt-text-primary)] hover:underline text-left cursor-pointer"
                    >
                      {agent.name}
                    </button>
                    <AgentStatusLabel status={agent.status} />
                  </div>
                  <div className="flex items-center justify-between text-[11px] font-mono text-[var(--snt-text-secondary)]">
                    <span>{agent.environment}</span>
                    <span>
                      Risk <strong className="text-[var(--snt-text-primary)]">{agent.riskScore}/100</strong> ·{' '}
                      {agent.keyRevoked ? 'Key Revoked' : 'Key Active'}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[var(--snt-border)] text-[11px] text-[var(--snt-text-muted)] bg-[var(--snt-bg-table-head)]">
                    <th className="py-2.5 px-4 font-medium">Agent</th>
                    <th className="py-2.5 px-4 font-medium">Environment</th>
                    <th className="py-2.5 px-4 font-medium">Status</th>
                    <th className="py-2.5 px-4 font-medium text-right">Risk Score</th>
                    <th className="py-2.5 px-4 font-medium text-right">Credentials</th>
                    <th className="py-2.5 px-4 font-medium text-right">Inspect</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--snt-border)]">
                  {riskyAgents.map((agent) => (
                    <tr key={agent.id} className="hover:bg-[var(--snt-bg-hover)] transition-colors">
                      <td className="py-2.5 px-4 font-medium text-[var(--snt-text-primary)]">{agent.name}</td>
                      <td className="py-2.5 px-4 font-mono text-[var(--snt-text-secondary)]">{agent.environment}</td>
                      <td className="py-2.5 px-4">
                        <AgentStatusLabel status={agent.status} />
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-[var(--snt-text-primary)]">
                        {agent.riskScore}/100
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono text-[var(--snt-text-secondary)]">
                        {agent.keyRevoked ? 'Revoked' : 'Valid'}
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => onNavigate('agent-details', 'overview', agent.id)}
                          className="text-[var(--snt-text-primary)] hover:underline font-medium cursor-pointer"
                        >
                          Profile
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </SurfacePanel>
        </div>
      ) : (
        <div className="space-y-6">
          <section
            aria-label="Key security and operational metrics"
            className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-4"
          >
            <MetricTile
              label="Total Agents"
              value={metrics.totalAgents}
              hint="Registered identities"
            />
            <MetricTile
              label="Active Agents"
              value={metrics.activeAgents}
              hint="Authorized to execute"
              tone={metrics.activeAgents > 0 ? 'nominal' : 'default'}
            />
            <MetricTile
              label="Suspended / Revoked"
              value={metrics.suspendedAgents}
              hint="Paused, blocked, revoked"
              tone={metrics.suspendedAgents > 0 ? 'warning' : 'default'}
            />
            <MetricTile
              label="Pending Approvals"
              value={metrics.pendingApprovals}
              hint="Awaiting sign-off"
              tone={metrics.pendingApprovals > 0 ? 'warning' : 'default'}
            />
            <MetricTile
              label="High / Critical Alerts"
              value={metrics.criticalAlerts}
              hint="Unresolved risk flags"
              tone={metrics.criticalAlerts > 0 ? 'critical' : 'nominal'}
            />
            <MetricTile
              label="Est. Operational Cost"
              value={`$${metrics.totalCostUsd.toFixed(2)}`}
              hint={`Budget $${workspace.organization.monthlyBudgetUsd.toFixed(0)}/mo`}
            />
          </section>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
            <section className="lg:col-span-7 bg-[var(--snt-bg-surface)] border border-[var(--snt-border)] rounded-md p-5 flex flex-col justify-between space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h3 className="font-display text-sm font-semibold text-[var(--snt-text-primary)]">
                    Execution &amp; Enforcement Trends
                  </h3>
                  <p className="text-xs text-[var(--snt-text-secondary)]">
                    Allowed, pending approval, and blocked calls across recent hourly windows
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--snt-text-secondary)]">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-xs bg-[var(--snt-chart-ok)] inline-block" />
                    Allowed
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-xs bg-[var(--snt-chart-warn)] inline-block" />
                    Pending
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-xs bg-[var(--snt-chart-crit)] inline-block" />
                    Blocked
                  </span>
                </div>
              </div>

              <div className="h-44 flex items-end gap-3 pt-4 border-b border-[var(--snt-border)] pb-2">
                {executionBuckets.buckets.map((bucket) => {
                  const total = bucket.allowed + bucket.held + bucket.blocked;
                  const allowedPct = Math.round((bucket.allowed / executionBuckets.maxVal) * 100);
                  const heldPct = Math.round((bucket.held / executionBuckets.maxVal) * 100);
                  const blockedPct = Math.round((bucket.blocked / executionBuckets.maxVal) * 100);
                  return (
                    <div
                      key={bucket.label}
                      className="flex-1 flex flex-col items-center gap-1.5 h-full justify-end"
                      title={`${bucket.label}: ${bucket.allowed} allowed, ${bucket.held} pending, ${bucket.blocked} blocked`}
                    >
                      <span className="text-[10px] font-mono text-[var(--snt-text-muted)] tabular-nums min-h-[14px]">
                        {total > 0 ? total : ''}
                      </span>
                      <div className="w-full max-w-[44px] flex flex-col justify-end gap-0.5 h-28">
                        {bucket.blocked > 0 && (
                          <div
                            className="w-full bg-[var(--snt-chart-crit)] rounded-t-xs transition-all"
                            style={{ height: `${Math.max(8, blockedPct)}%` }}
                            title={`${bucket.blocked} blocked`}
                          />
                        )}
                        {bucket.held > 0 && (
                          <div
                            className="w-full bg-[var(--snt-chart-warn)] rounded-xs transition-all"
                            style={{ height: `${Math.max(8, heldPct)}%` }}
                            title={`${bucket.held} pending approval`}
                          />
                        )}
                        {bucket.allowed > 0 && (
                          <div
                            className="w-full bg-[var(--snt-chart-ok)] rounded-xs transition-all"
                            style={{ height: `${Math.max(8, allowedPct)}%` }}
                            title={`${bucket.allowed} allowed`}
                          />
                        )}
                        {total === 0 && (
                          <div className="w-full bg-[var(--snt-chart-track)] h-1 rounded-xs" />
                        )}
                      </div>
                      <span className="text-[11px] font-mono text-[var(--snt-text-muted)]">{bucket.label}</span>
                    </div>
                  );
                })}
              </div>

              <div className="flex items-center justify-between text-xs text-[var(--snt-text-secondary)]">
                <span>
                  Tracked events:{' '}
                  <strong className="font-mono text-[var(--snt-text-primary)] tabular-nums">
                    {workspace.events.length}
                  </strong>
                </span>
                <button
                  type="button"
                  onClick={() => onNavigate('usage-analytics', 'cost')}
                  className="inline-flex items-center gap-1 text-[var(--snt-text-primary)] hover:underline font-medium cursor-pointer"
                >
                  <span>Inspect cost intelligence</span>
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </section>

            <section className="lg:col-span-5 bg-[var(--snt-bg-surface)] border border-[var(--snt-border)] rounded-md p-5 flex flex-col justify-between space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="font-display text-sm font-semibold text-[var(--snt-text-primary)]">
                    Pending Approval Queue
                  </h3>
                  <p className="text-xs text-[var(--snt-text-secondary)]">
                    Operations held for human sign-off
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('approval-queue', 'queue')}
                  className="text-xs text-[var(--snt-text-primary)] hover:underline font-medium whitespace-nowrap cursor-pointer"
                >
                  Open workflow →
                </button>
              </div>

              {quickDecisionNotice && (
                <InlineNotice
                  tone={quickDecisionNotice.tone}
                  onDismiss={() => setQuickDecisionNotice(null)}
                >
                  {quickDecisionNotice.message}
                </InlineNotice>
              )}

              {pendingList.length === 0 ? (
                <div className="flex-1 flex flex-col items-center justify-center text-center py-8 border-t border-[var(--snt-border)]">
                  <p className="text-sm text-[var(--snt-text-primary)] font-medium">No pending approvals</p>
                  <p className="text-xs text-[var(--snt-text-muted)] mt-1">
                    Protected agent actions requiring sign-off will appear here.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-[var(--snt-border)] flex-1">
                  {pendingList.map((item) => (
                    <div
                      key={item.id}
                      className="py-3 first:pt-0 last:pb-0 flex items-start justify-between gap-3"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <button
                            type="button"
                            onClick={() => onNavigate('agent-details', 'overview', item.agentId)}
                            className="text-xs font-medium text-[var(--snt-text-primary)] hover:underline truncate cursor-pointer"
                          >
                            {item.agentName}
                          </button>
                          <span className="text-[var(--snt-text-muted)]" aria-hidden="true">·</span>
                          <RiskLevelLabel level={item.riskLevel} />
                        </div>
                        <p className="text-xs font-mono text-[var(--snt-text-primary)] truncate">
                          {item.toolName}
                        </p>
                        <p className="text-[11px] text-[var(--snt-text-secondary)] truncate">
                          {item.targetResource}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={busyId === item.id}
                          onClick={() => handleQuickDecision(item.id, 'approved')}
                          aria-label={`Approve ${item.toolName} for ${item.agentName}`}
                          className={`${SNT_BTN_PRIMARY} !px-2 !py-1.5`}
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={busyId === item.id}
                          onClick={() => handleQuickDecision(item.id, 'rejected')}
                          aria-label={`Reject ${item.toolName} for ${item.agentName}`}
                          className={`${SNT_BTN_CRITICAL} !px-2 !py-1.5`}
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          <SurfacePanel
            title="Recent Agent Activity"
            description="Latest tool invocations, risk ratings, and gateway enforcement outcomes."
            headerRight={
              <div className="flex items-center gap-3">
                {metrics.criticalAlerts > 0 && (
                  <button
                    type="button"
                    onClick={() => onNavigate('security-alerts')}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--snt-crit-text)] hover:underline cursor-pointer"
                  >
                    <ShieldAlert className="w-3.5 h-3.5" />
                    <span>Inspect {metrics.criticalAlerts} alerts</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onNavigate('activity-monitor')}
                  className="text-xs text-[var(--snt-text-primary)] hover:underline font-medium whitespace-nowrap cursor-pointer"
                >
                  Live Gateway →
                </button>
              </div>
            }
            padded={false}
          >
            {recentEvents.length === 0 ? (
              <EmptyState
                title="No agent events recorded yet"
                description="Register an agent and dispatch an action through the Live Event Gateway to observe real-time enforcement."
              />
            ) : (
              <>
                {/* Mobile stacked rows */}
                <div className="md:hidden divide-y divide-[var(--snt-border)]">
                  {recentEvents.map((evt) => (
                    <div key={evt.id} className="p-4 space-y-1.5 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-[var(--snt-text-primary)]">{evt.agentName}</span>
                        <DecisionLabel decision={evt.decision} />
                      </div>
                      <p className="font-mono text-[var(--snt-text-primary)] truncate">{evt.toolName}</p>
                      <p className="font-mono text-[11px] text-[var(--snt-text-secondary)] truncate">
                        {evt.targetResource}
                      </p>
                      <div className="flex items-center justify-between pt-1">
                        <RiskLevelLabel level={evt.riskLevel} />
                        <span className="font-mono text-[11px] text-[var(--snt-text-muted)] tabular-nums">
                          ${evt.estimatedCostUsd.toFixed(4)} · {formatRelativeTime(evt.createdAtMs)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Desktop table */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-[var(--snt-border)] text-[11px] font-medium text-[var(--snt-text-muted)] bg-[var(--snt-bg-table-head)]">
                        <th className="py-2.5 px-4">Agent</th>
                        <th className="py-2.5 px-4">Tool / Action</th>
                        <th className="py-2.5 px-4">Target Resource</th>
                        <th className="py-2.5 px-4">Risk</th>
                        <th className="py-2.5 px-4">Decision</th>
                        <th className="py-2.5 px-4 text-right">Est. Cost</th>
                        <th className="py-2.5 px-4 text-right">Time</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--snt-border)] text-xs">
                      {recentEvents.map((evt) => (
                        <tr key={evt.id} className="hover:bg-[var(--snt-bg-hover)] transition-colors">
                          <td className="py-2.5 px-4 font-medium text-[var(--snt-text-primary)] whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => onNavigate('agent-details', 'overview', evt.agentId)}
                              className="hover:underline text-left cursor-pointer"
                            >
                              {evt.agentName}
                            </button>
                          </td>
                          <td className="py-2.5 px-4 font-mono text-[var(--snt-text-primary)] whitespace-nowrap">
                            {evt.toolName}
                          </td>
                          <td className="py-2.5 px-4 font-mono text-[var(--snt-text-secondary)] max-w-[240px] truncate">
                            {evt.targetResource}
                          </td>
                          <td className="py-2.5 px-4 whitespace-nowrap">
                            <RiskLevelLabel level={evt.riskLevel} />
                          </td>
                          <td className="py-2.5 px-4 whitespace-nowrap">
                            <DecisionLabel decision={evt.decision} />
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono text-[var(--snt-text-secondary)] tabular-nums whitespace-nowrap">
                            ${evt.estimatedCostUsd.toFixed(4)}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono text-[var(--snt-text-muted)] tabular-nums whitespace-nowrap">
                            {formatRelativeTime(evt.createdAtMs)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </SurfacePanel>
        </div>
      )}
    </div>
  );
}
