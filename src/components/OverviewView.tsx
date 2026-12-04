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
  MetricTile,
  PageHeader,
  SegmentedTabs,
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
    const buckets = labels.map((label) => ({ label, allowed: 0, flagged: 0 }));
    const now = Date.now();
    for (const evt of events) {
      const ageHours = Math.floor(Math.max(0, now - evt.createdAtMs) / 3_600_000);
      const idx = Math.max(0, Math.min(5, 5 - Math.min(5, ageHours)));
      if (evt.decision === 'allowed') buckets[idx].allowed += 1;
      else buckets[idx].flagged += 1;
    }
    const maxVal = Math.max(1, ...buckets.map((b) => b.allowed + b.flagged));
    return { buckets, maxVal };
  }, [workspace?.events]);

  if (!workspace) return null;

  const handleQuickDecision = async (id: string, decision: 'approved' | 'rejected') => {
    setBusyId(id);
    try {
      await decideApproval(
        id,
        decision,
        decision === 'approved' ? 'Approved from Command Center' : 'Rejected from Command Center'
      );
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
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-100 rounded-md"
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
            tone="emerald"
          />
          <MetricTile
            label="SSE Telemetry Stream"
            value={sseConnected ? 'CONNECTED' : 'RECONNECTING'}
            hint={`Active listeners: ${systemHealth?.sseConnections ?? 0}`}
            tone={sseConnected ? 'emerald' : 'amber'}
          />
          <MetricTile
            label="Persistence Layer"
            value={mode === 'demo' ? 'LOCAL SANDBOX' : firestoreConnected ? 'FIRESTORE LIVE' : 'OFFLINE'}
            hint={mode === 'demo' ? 'In-memory evaluation + runtime file' : 'Cloud Firestore verified'}
            tone={mode === 'demo' || firestoreConnected ? 'default' : 'red'}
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
                <span className="text-slate-500 block">API Latency (p50 / p95)</span>
                <span className="font-mono text-base text-cyan-300 tabular-nums">
                  {systemHealth?.p50LatencyMs ?? 0}ms / {systemHealth?.p95LatencyMs ?? 0}ms
                </span>
              </div>
              <div>
                <span className="text-slate-500 block">Events / Min (1m Window)</span>
                <span className="font-mono text-base text-slate-100 tabular-nums">
                  {systemHealth?.eventsPerMin ?? 0}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block">Avg Approval Turnaround</span>
                <span className="font-mono text-base text-slate-100 tabular-nums">
                  {systemHealth?.avgApprovalMs ? `${Math.round(systemHealth.avgApprovalMs)}ms` : '—'}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block">Tracked Executions</span>
                <span className="font-mono text-base text-blue-300 tabular-nums">
                  {systemHealth?.activeExecutionsCount ?? 0}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block">API 5xx Since Boot</span>
                <span className="font-mono text-base text-amber-300 tabular-nums">
                  {systemHealth?.apiErrorCountSinceBoot ?? 0}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-5 gap-4 text-xs border-t border-slate-800/70 pt-4">
              <div>
                <span className="text-slate-500 block">Synced Organizations</span>
                <span className="font-mono text-base text-slate-100 tabular-nums">
                  {systemHealth?.gatewayOrgCount ?? 0}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block">Active / Total Agents</span>
                <span className="font-mono text-base text-slate-100 tabular-nums">
                  {systemHealth?.activeAgentsCount ?? 0} / {systemHealth?.registeredAgentsCount ?? 0}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block">Ingested Since Boot</span>
                <span className="font-mono text-base text-blue-300 tabular-nums">
                  {systemHealth?.totalIngestedSinceBoot ?? 0}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block">Dedupe Cache Keys</span>
                <span className="font-mono text-base text-slate-100 tabular-nums">
                  {systemHealth?.dedupeCacheSize ?? 0}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block">Failed Auth Probes</span>
                <span className="font-mono text-base text-amber-300 tabular-nums">
                  {systemHealth?.recentFailedAuthsTotal ?? 0}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-5 gap-4 text-xs border-t border-slate-800/70 pt-4">
              <div>
                <span className="text-slate-500 block">Protocol Standard</span>
                <span className="font-mono text-base text-cyan-300">
                  {systemHealth?.protocolVersion || 'SOEP-1.0'}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block">Active Ed25519 KID</span>
                <span className="font-mono text-sm text-slate-100 truncate block">
                  {systemHealth?.capabilityActiveKid || '—'}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block">JWKS Keys Loaded</span>
                <span className="font-mono text-base text-slate-100 tabular-nums">
                  {systemHealth?.capabilityKeysCount ?? 0}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block">PEP Service Identities</span>
                <span className="font-mono text-base text-blue-300 tabular-nums">
                  {systemHealth?.serviceIdentitiesCount ?? 0}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block">Replay Store Mode</span>
                <span
                  className={`font-mono text-xs ${
                    systemHealth?.replayStoreDistributedSafe ? 'text-emerald-400' : 'text-amber-300'
                  }`}
                >
                  {systemHealth?.replayStoreDistributedSafe
                    ? 'Distributed Safe'
                    : `Single-Host (${systemHealth?.replayStoreBackend || 'atomic_file'})`}
                </span>
              </div>
            </div>

            <div className="text-[11px] text-slate-500 flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-800/70">
              <div className="flex flex-wrap items-center gap-2">
                <Database className="w-3.5 h-3.5 text-slate-400" />
                <span>Sampled: {systemHealth ? systemHealth.timestamp : 'Pending initial probe'}</span>
                <span aria-hidden="true">·</span>
                <Radio className="w-3.5 h-3.5 text-slate-400" />
                <span>
                  Snapshot: {systemHealth?.persistencePath || '.sentinel-runtime/gateway-state.json'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('resource-enforcement')}
                className="text-xs text-blue-400 hover:text-blue-300 font-medium"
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
            <span className="font-mono text-[11px] text-slate-400 tabular-nums">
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
            <div className="divide-y divide-slate-800/70">
              {dlqItems.map((item) => (
                <div key={item.id} className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="space-y-0.5 min-w-0">
                    <p className="font-medium text-slate-200">
                      {item.integrationName} ({item.endpointHost}) ·{' '}
                      <span className="font-mono text-amber-300">{item.status}</span>
                    </p>
                    <p className="font-mono text-[11px] text-slate-400 truncate">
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
                      } finally {
                        setRetryingDlqId(null);
                      }
                    }}
                    className="px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 rounded-md"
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
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#0D1322] border border-slate-800 hover:bg-slate-800 text-slate-200 rounded-md"
            >
              <Activity className="w-3.5 h-3.5 text-cyan-400" />
              <span>Execution Control</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('emergency-controls')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-red-600/20 border border-red-500/40 hover:bg-red-600/30 text-red-200 rounded-md"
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
            <MetricTile label="Allowed Events" value={allowedCount} tone="emerald" />
            <MetricTile label="Held for Approval" value={heldCount} tone="amber" />
            <MetricTile label="Blocked Operations" value={blockedCount} tone="red" />
            <MetricTile label="Open Alerts" value={openAlerts.length} tone="blue" />
          </section>

          <SurfacePanel
            title="Agent Risk Ranking"
            description="Select any agent to inspect least-privilege scopes, credentials, and audit history."
            headerRight={
              <button
                type="button"
                onClick={() => onNavigate('security-alerts')}
                className="text-xs text-blue-400 hover:text-blue-300 font-medium"
              >
                Open Security Alerts
              </button>
            }
            padded={false}
          >
            {/* Mobile cards */}
            <div className="md:hidden divide-y divide-slate-800/70">
              {riskyAgents.map((agent) => (
                <div key={agent.id} className="p-4 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => onNavigate('agent-details', 'overview', agent.id)}
                      className="font-medium text-slate-100 hover:text-blue-300 text-left"
                    >
                      {agent.name}
                    </button>
                    <AgentStatusLabel status={agent.status} />
                  </div>
                  <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
                    <span>{agent.environment}</span>
                    <span>
                      Risk <strong className="text-slate-100">{agent.riskScore}/100</strong> ·{' '}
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
                  <tr className="border-b border-slate-800/80 text-[11px] text-slate-400 bg-[#0A0F1D]">
                    <th className="py-2.5 px-4 font-medium">Agent</th>
                    <th className="py-2.5 px-4 font-medium">Environment</th>
                    <th className="py-2.5 px-4 font-medium">Status</th>
                    <th className="py-2.5 px-4 font-medium text-right">Risk Score</th>
                    <th className="py-2.5 px-4 font-medium text-right">Credentials</th>
                    <th className="py-2.5 px-4 font-medium text-right">Inspect</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {riskyAgents.map((agent) => (
                    <tr key={agent.id} className="hover:bg-slate-800/25">
                      <td className="py-2.5 px-4 font-medium text-slate-100">{agent.name}</td>
                      <td className="py-2.5 px-4 font-mono text-slate-400">{agent.environment}</td>
                      <td className="py-2.5 px-4">
                        <AgentStatusLabel status={agent.status} />
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-100">
                        {agent.riskScore}/100
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono text-slate-300">
                        {agent.keyRevoked ? 'Revoked' : 'Valid'}
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => onNavigate('agent-details', 'overview', agent.id)}
                          className="text-blue-400 hover:text-blue-300 font-medium"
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
              tone="emerald"
            />
            <MetricTile
              label="Suspended / Revoked"
              value={metrics.suspendedAgents}
              hint="Paused, blocked, revoked"
              tone="amber"
            />
            <MetricTile
              label="Pending Approvals"
              value={metrics.pendingApprovals}
              hint="Awaiting sign-off"
              tone="blue"
            />
            <MetricTile
              label="High / Critical Alerts"
              value={metrics.criticalAlerts}
              hint="Unresolved risk flags"
              tone="red"
            />
            <MetricTile
              label="Est. Operational Cost"
              value={`$${metrics.totalCostUsd.toFixed(2)}`}
              hint={`Budget $${workspace.organization.monthlyBudgetUsd.toFixed(0)}/mo`}
            />
          </section>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
            <section className="lg:col-span-7 bg-[#0D1322] border border-slate-800/80 rounded-lg p-5 flex flex-col justify-between space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h3 className="font-display text-sm font-semibold text-slate-100">
                    Execution &amp; Enforcement Trends
                  </h3>
                  <p className="text-xs text-slate-400">
                    Permitted vs. held or blocked calls across recent hours
                  </p>
                </div>
                <div className="flex items-center gap-4 text-xs text-slate-400">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-xs bg-blue-500 inline-block" />
                    Allowed
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-xs bg-amber-500 inline-block" />
                    Held / Blocked
                  </span>
                </div>
              </div>

              <div className="h-44 flex items-end gap-3 pt-4 border-b border-slate-800/80 pb-2">
                {executionBuckets.buckets.map((bucket) => {
                  const allowedPct = Math.round((bucket.allowed / executionBuckets.maxVal) * 100);
                  const flaggedPct = Math.round((bucket.flagged / executionBuckets.maxVal) * 100);
                  return (
                    <div
                      key={bucket.label}
                      className="flex-1 flex flex-col items-center gap-2 h-full justify-end"
                    >
                      <div className="w-full max-w-[44px] flex flex-col justify-end gap-0.5 h-32">
                        {bucket.flagged > 0 && (
                          <div
                            className="w-full bg-amber-500/85 rounded-t-xs transition-all"
                            style={{ height: `${Math.max(10, flaggedPct)}%` }}
                            title={`${bucket.flagged} held or blocked`}
                          />
                        )}
                        {bucket.allowed > 0 && (
                          <div
                            className="w-full bg-blue-500/85 rounded-xs transition-all"
                            style={{ height: `${Math.max(10, allowedPct)}%` }}
                            title={`${bucket.allowed} allowed`}
                          />
                        )}
                        {bucket.allowed === 0 && bucket.flagged === 0 && (
                          <div className="w-full bg-slate-800/60 h-1 rounded-xs" />
                        )}
                      </div>
                      <span className="text-[11px] font-mono text-slate-500">{bucket.label}</span>
                    </div>
                  );
                })}
              </div>

              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>
                  Tracked events:{' '}
                  <strong className="font-mono text-slate-200 tabular-nums">
                    {workspace.events.length}
                  </strong>
                </span>
                <button
                  type="button"
                  onClick={() => onNavigate('usage-analytics', 'cost')}
                  className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300 font-medium"
                >
                  <span>Inspect cost intelligence</span>
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </section>

            <section className="lg:col-span-5 bg-[#0D1322] border border-slate-800/80 rounded-lg p-5 flex flex-col justify-between space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="font-display text-sm font-semibold text-slate-100">
                    Pending Approval Queue
                  </h3>
                  <p className="text-xs text-slate-400">
                    Operations held for human sign-off
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('approval-queue', 'queue')}
                  className="text-xs text-blue-400 hover:text-blue-300 font-medium whitespace-nowrap"
                >
                  Open workflow
                </button>
              </div>

              {pendingList.length === 0 ? (
                <div className="flex-1 flex flex-col items-center justify-center text-center py-8 border-t border-slate-800/70">
                  <p className="text-sm text-slate-300 font-medium">No pending approvals</p>
                  <p className="text-xs text-slate-500 mt-1">
                    Protected agent actions requiring sign-off will appear here.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-slate-800/80 flex-1">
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
                            className="text-xs font-medium text-slate-100 hover:text-blue-300 truncate"
                          >
                            {item.agentName}
                          </button>
                          <span className="text-slate-600" aria-hidden="true">·</span>
                          <RiskLevelLabel level={item.riskLevel} />
                        </div>
                        <p className="text-xs font-mono text-blue-300 truncate">{item.toolName}</p>
                        <p className="text-[11px] text-slate-400 truncate">{item.targetResource}</p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={busyId === item.id}
                          onClick={() => handleQuickDecision(item.id, 'approved')}
                          aria-label={`Approve ${item.toolName} for ${item.agentName}`}
                          className="p-1.5 rounded bg-emerald-600/20 hover:bg-emerald-600/35 text-emerald-300 border border-emerald-500/30 transition-colors disabled:opacity-50"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={busyId === item.id}
                          onClick={() => handleQuickDecision(item.id, 'rejected')}
                          aria-label={`Reject ${item.toolName} for ${item.agentName}`}
                          className="p-1.5 rounded bg-red-600/20 hover:bg-red-600/35 text-red-300 border border-red-500/30 transition-colors disabled:opacity-50"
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
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-red-400 hover:text-red-300"
                  >
                    <ShieldAlert className="w-3.5 h-3.5" />
                    <span>Inspect {metrics.criticalAlerts} alerts</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onNavigate('activity-monitor')}
                  className="text-xs text-blue-400 hover:text-blue-300 font-medium whitespace-nowrap"
                >
                  Live Gateway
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
                <div className="md:hidden divide-y divide-slate-800/70">
                  {recentEvents.map((evt) => (
                    <div key={evt.id} className="p-4 space-y-1.5 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-slate-100">{evt.agentName}</span>
                        <DecisionLabel decision={evt.decision} />
                      </div>
                      <p className="font-mono text-blue-300 truncate">{evt.toolName}</p>
                      <p className="font-mono text-[11px] text-slate-400 truncate">
                        {evt.targetResource}
                      </p>
                      <div className="flex items-center justify-between pt-1">
                        <RiskLevelLabel level={evt.riskLevel} />
                        <span className="font-mono text-[11px] text-slate-500 tabular-nums">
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
                      <tr className="border-b border-slate-800/80 text-[11px] font-medium text-slate-400 bg-[#0A0F1D]">
                        <th className="py-2.5 px-4">Agent</th>
                        <th className="py-2.5 px-4">Tool / Action</th>
                        <th className="py-2.5 px-4">Target Resource</th>
                        <th className="py-2.5 px-4">Risk</th>
                        <th className="py-2.5 px-4">Decision</th>
                        <th className="py-2.5 px-4 text-right">Est. Cost</th>
                        <th className="py-2.5 px-4 text-right">Time</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60 text-xs">
                      {recentEvents.map((evt) => (
                        <tr key={evt.id} className="hover:bg-slate-800/25 transition-colors">
                          <td className="py-2.5 px-4 font-medium text-slate-200 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => onNavigate('agent-details', 'overview', evt.agentId)}
                              className="hover:text-blue-300 text-left"
                            >
                              {evt.agentName}
                            </button>
                          </td>
                          <td className="py-2.5 px-4 font-mono text-blue-300 whitespace-nowrap">
                            {evt.toolName}
                          </td>
                          <td className="py-2.5 px-4 font-mono text-slate-400 max-w-[240px] truncate">
                            {evt.targetResource}
                          </td>
                          <td className="py-2.5 px-4 whitespace-nowrap">
                            <RiskLevelLabel level={evt.riskLevel} />
                          </td>
                          <td className="py-2.5 px-4 whitespace-nowrap">
                            <DecisionLabel decision={evt.decision} />
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono text-slate-300 tabular-nums whitespace-nowrap">
                            ${evt.estimatedCostUsd.toFixed(4)}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono text-slate-500 tabular-nums whitespace-nowrap">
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
