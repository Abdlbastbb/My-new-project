import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Ban,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Terminal,
  X,
} from 'lucide-react';
import type { NavSectionId } from '../lib/navigation';
import {
  DEFAULT_MODEL_PRICING_PER_MILLION,
  summarizeCostsByAgent,
  type ActionCategory,
  type AgentEnvironment,
  type AgentRecord,
  type AgentStatus,
} from '../lib/sentinelEngine';
import { useSentinel } from '../lib/sentinelStore';
import {
  ConfirmActionDialog,
  CopyableCode,
  EmptyState,
  FilterButtonGroup,
  InlineNotice,
  MetricTile,
  PageHeader,
  SegmentedTabs,
  SNT_BTN_CRITICAL,
  SNT_BTN_PRIMARY,
  SNT_BTN_SECONDARY,
  SNT_BTN_WARNING,
  SNT_INPUT_CLASS,
  SNT_SELECT_CLASS,
  SurfacePanel,
} from './SentinelPrimitives';
import {
  AgentStatusLabel,
  DecisionLabel,
  RiskLevelLabel,
  formatRelativeTime,
} from './StatusText';

type DetailTab =
  | 'overview'
  | 'permissions'
  | 'activity'
  | 'security'
  | 'analytics'
  | 'credentials'
  | 'emergency';

export function AgentsView({
  section,
  initialTab,
  selectedAgentId,
  onSelectAgent,
  onNavigate,
}: {
  section: 'agent-registry' | 'agent-details';
  initialTab?: string;
  selectedAgentId: string | null;
  onSelectAgent: (id: string) => void;
  onNavigate: (target: NavSectionId, subTab?: string, agentId?: string) => void;
}) {
  const {
    workspace,
    registerAgent,
    setAgentStatus,
    revokeAndBlockAgent,
    authorizedRestoreAgent,
    rotateAgentKey,
    updateAgentCapabilities,
    togglePolicy,
    lastIssuedKey,
    clearLastIssuedKey,
    agentPlaintextKeys,
  } = useSentinel();

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | AgentStatus>('all');
  const [envFilter, setEnvFilter] = useState<'all' | AgentEnvironment>('all');
  const [projectFilter, setProjectFilter] = useState<string>('all');
  const [detailTab, setDetailTab] = useState<DetailTab>('overview');
  const [showRegisterModal, setShowRegisterModal] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [restoreReason, setRestoreReason] = useState('Security verification completed');
  const [capCategories, setCapCategories] = useState<ActionCategory[]>([]);
  const [capCategoryRestricted, setCapCategoryRestricted] = useState(false);
  const [capAllowedTools, setCapAllowedTools] = useState('*');
  const [capAllowedResources, setCapAllowedResources] = useState('*');
  const [capDeniedTools, setCapDeniedTools] = useState('');
  const [capAllowedPermissions, setCapAllowedPermissions] = useState('');
  const [capExpiryPreset, setCapExpiryPreset] = useState<'none' | '24h' | '7d' | '30d' | 'keep'>('none');
  const [capSaving, setCapSaving] = useState(false);
  const [capStatus, setCapStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const [confirmContain, setConfirmContain] = useState<{
    kind: 'block' | 'revoke';
    agent: AgentRecord;
  } | null>(null);

  const [form, setForm] = useState({
    name: '',
    identityCode: '',
    project: 'Finance Automation',
    environment: 'production' as AgentEnvironment,
    model: 'gemini-2.5-pro',
    description: '',
  });

  useEffect(() => {
    if (
      initialTab === 'overview' ||
      initialTab === 'permissions' ||
      initialTab === 'activity' ||
      initialTab === 'security' ||
      initialTab === 'analytics' ||
      initialTab === 'credentials' ||
      initialTab === 'emergency'
    ) {
      setDetailTab(initialTab);
    }
  }, [initialTab]);

  useEffect(() => {
    if (!showRegisterModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowRegisterModal(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showRegisterModal]);

  const projects = useMemo(() => {
    if (!workspace) return [];
    return Array.from(new Set(workspace.agents.map((a) => a.project))).sort();
  }, [workspace]);

  const filteredAgents = useMemo(() => {
    if (!workspace) return [];
    const q = search.trim().toLowerCase();
    return workspace.agents.filter((a) => {
      if (statusFilter !== 'all' && a.status !== statusFilter) return false;
      if (envFilter !== 'all' && a.environment !== envFilter) return false;
      if (projectFilter !== 'all' && a.project !== projectFilter) return false;
      if (!q) return true;
      return (
        a.name.toLowerCase().includes(q) ||
        a.identityCode.toLowerCase().includes(q) ||
        a.project.toLowerCase().includes(q) ||
        a.model.toLowerCase().includes(q)
      );
    });
  }, [workspace, search, statusFilter, envFilter, projectFilter]);

  const activeAgent: AgentRecord | null = useMemo(() => {
    if (!workspace || workspace.agents.length === 0) return null;
    if (selectedAgentId) {
      const found = workspace.agents.find((a) => a.id === selectedAgentId);
      if (found) return found;
    }
    return workspace.agents[0];
  }, [workspace, selectedAgentId]);

  useEffect(() => {
    if (!activeAgent) return;
    setCapCategoryRestricted(Array.isArray(activeAgent.allowedCategories));
    setCapCategories(activeAgent.allowedCategories ?? ['data_read']);
    setCapAllowedTools(activeAgent.allowedToolPatterns?.join(', ') || '*');
    setCapAllowedResources(activeAgent.allowedResourcePatterns?.join(', ') || '*');
    setCapDeniedTools(activeAgent.deniedToolPatterns?.join(', ') || '');
    setCapAllowedPermissions(activeAgent.allowedPermissions?.join(', ') || '');
    setCapExpiryPreset(activeAgent.credentialExpiresAtMs ? 'keep' : 'none');
    setCapStatus(null);
  }, [activeAgent?.id]);

  if (!workspace) return null;

  const handleRegister = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!form.name.trim() || !form.identityCode.trim() || !form.project.trim()) {
      setFormError('Agent name, identity code, and project are required.');
      return;
    }
    setSubmitting(true);
    try {
      const { agent } = await registerAgent(form);
      setShowRegisterModal(false);
      onSelectAgent(agent.id);
      setForm({
        name: '',
        identityCode: '',
        project: 'Finance Automation',
        environment: 'production',
        model: 'gemini-2.5-pro',
        description: '',
      });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to register agent.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      // Clipboard fallback
    }
  };

  const OneTimeKeyBanner = lastIssuedKey && (
    <div
      role="status"
      className="bg-[var(--snt-bg-surface)] border border-[var(--snt-text-primary)] rounded-md p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
    >
      <div className="space-y-1 min-w-0">
        <div className="flex items-center gap-2 text-xs font-medium text-[var(--snt-text-primary)]">
          <KeyRound className="w-4 h-4 shrink-0" />
          <span>One-Time API Credential Issued for {lastIssuedKey.agentName}</span>
        </div>
        <p className="text-xs text-[var(--snt-text-secondary)]">
          Store this secret securely. SENTINEL only persists its SHA-256 hash after issuance.
        </p>
        <code className="block text-xs font-mono bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-sm px-3 py-1.5 text-[var(--snt-text-primary)] break-all">
          {lastIssuedKey.plaintextKey}
        </code>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={() => handleCopyText('banner-key', lastIssuedKey.plaintextKey)}
          className={SNT_BTN_PRIMARY}
        >
          {copiedId === 'banner-key' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
          <span>{copiedId === 'banner-key' ? 'Copied' : 'Copy Key'}</span>
        </button>
        <button type="button" onClick={clearLastIssuedKey} className={SNT_BTN_SECONDARY}>
          Done
        </button>
      </div>
    </div>
  );

  if (section === 'agent-details') {
    if (!activeAgent) {
      return (
        <SurfacePanel>
          <EmptyState
            title="No agents registered yet"
            description="Register your first autonomous agent in Agent Fleet to inspect capabilities, policies, credentials, and activity."
            action={
              <button
                type="button"
                onClick={() => onNavigate('agent-registry')}
                className={SNT_BTN_PRIMARY}
              >
                Open Agent Fleet
              </button>
            }
          />
        </SurfacePanel>
      );
    }

    const agentEvents = workspace.events.filter((e) => e.agentId === activeAgent.id);
    const agentPolicies = workspace.policies.filter(
      (p) => p.targetAgentId === activeAgent.id || p.targetAgentId === 'all'
    );
    const agentAlerts = workspace.alerts.filter((a) => a.agentId === activeAgent.id);
    const agentAudits = workspace.auditLogs.filter((l) => l.targetId === activeAgent.id);
    const agentUsage =
      summarizeCostsByAgent([activeAgent], agentEvents).find((s) => s.agentId === activeAgent.id) ??
      null;
    const sessionKey = agentPlaintextKeys[activeAgent.id] ?? null;

    const boundSdkSnippet = `import { SentinelAgentClient } from './src/sdk/sentinelClient';

const sentinel = new SentinelAgentClient({
  baseUrl: '${window.location.origin}',
  apiKey: ${sessionKey && !activeAgent.keyRevoked ? `'${sessionKey}'` : 'process.env.SENTINEL_AGENT_KEY!'},
  agentId: '${activeAgent.id}',
  organizationId: '${workspace.organization.id}',
});

const result = await sentinel.executeProtectedAction(
  {
    actionCategory: '${activeAgent.allowedCategories?.[0] ?? 'data_read'}',
    toolName: 'ledger.read_snapshot',
    targetResource: 'tickets/sample_01',
    idempotencyKey: 'op-${activeAgent.identityCode}-001',
  },
  async ({ executionReceipt, capabilityToken }) => {
    // Forward capabilityToken in x-sentinel-capability to your downstream PEP
    return { ok: true, receipt: executionReceipt };
  }
);`;

    return (
      <div className="space-y-5">
        {OneTimeKeyBanner}

        <PageHeader
          eyebrow="Agent Security"
          title={activeAgent.name}
          description={`${activeAgent.identityCode} · ${activeAgent.project} · ${activeAgent.environment} · ${activeAgent.model}`}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <AgentStatusLabel status={activeAgent.status} />
              <label htmlFor="detail-agent-select" className="sr-only">
                Select agent to inspect
              </label>
              <select
                id="detail-agent-select"
                value={activeAgent.id}
                onChange={(e) => onSelectAgent(e.target.value)}
                className={SNT_SELECT_CLASS}
              >
                {workspace.agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({a.status})
                  </option>
                ))}
              </select>
            </div>
          }
        />

        <SegmentedTabs<DetailTab>
          value={detailTab}
          onChange={setDetailTab}
          ariaLabel="Agent lifecycle sections"
          tabs={[
            { id: 'overview', label: 'Overview' },
            { id: 'permissions', label: 'Capabilities & Policies', count: agentPolicies.length },
            { id: 'credentials', label: 'Credentials & SDK' },
            { id: 'activity', label: 'Activity', count: agentEvents.length },
            { id: 'security', label: 'Security & Audit', count: agentAlerts.length },
            { id: 'analytics', label: 'Cost & Reliability' },
            { id: 'emergency', label: 'Containment' },
          ]}
        />

        <SurfacePanel>
          {detailTab === 'overview' && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--snt-text-muted)]">
                <div className="flex items-center gap-2">
                  <span>Agent ID:</span>
                  <CopyableCode value={activeAgent.id} label="Copy agent ID" />
                </div>
                <div className="flex items-center gap-2">
                  <span>Identity Code:</span>
                  <CopyableCode value={activeAgent.identityCode} label="Copy identity code" />
                </div>
              </div>

              <p className="text-xs text-[var(--snt-text-secondary)] leading-relaxed">
                {activeAgent.description}
              </p>

              <div className="grid grid-cols-2 md:grid-cols-5 gap-4 text-xs border-t border-[var(--snt-border)] pt-4">
                <div>
                  <span className="text-[var(--snt-text-muted)] block">Risk Score</span>
                  <span className="font-mono text-base font-semibold text-[var(--snt-text-primary)] tabular-nums">
                    {activeAgent.riskScore}/100
                  </span>
                </div>
                <div>
                  <span className="text-[var(--snt-text-muted)] block">Total Requests</span>
                  <span className="font-mono text-base font-semibold text-[var(--snt-text-primary)] tabular-nums">
                    {activeAgent.totalRequests.toLocaleString()}
                  </span>
                </div>
                <div>
                  <span className="text-[var(--snt-text-muted)] block">Failed / Blocked</span>
                  <span
                    className={`font-mono text-base font-semibold tabular-nums ${
                      activeAgent.failedRequests > 0
                        ? 'text-[var(--snt-warn-text)]'
                        : 'text-[var(--snt-text-primary)]'
                    }`}
                  >
                    {activeAgent.failedRequests.toLocaleString()}
                  </span>
                </div>
                <div>
                  <span className="text-[var(--snt-text-muted)] block">Avg Latency</span>
                  <span className="font-mono text-base font-semibold text-[var(--snt-text-primary)] tabular-nums">
                    {activeAgent.avgLatencyMs}ms
                  </span>
                </div>
                <div>
                  <span className="text-[var(--snt-text-muted)] block">Last Seen</span>
                  <span className="font-mono text-base font-semibold text-[var(--snt-text-secondary)] tabular-nums">
                    {formatRelativeTime(activeAgent.lastSeenAtMs)}
                  </span>
                </div>
              </div>

              <div className="border-t border-[var(--snt-border)] pt-4 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="text-[var(--snt-text-secondary)]">
                  Next step in lifecycle: verify{' '}
                  <strong className="text-[var(--snt-text-primary)]">Capabilities &amp; Policies</strong> or copy the ready-to-run{' '}
                  <strong className="text-[var(--snt-text-primary)]">SDK Snippet</strong>.
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setDetailTab('permissions')}
                    className={SNT_BTN_SECONDARY}
                  >
                    Configure Scopes
                  </button>
                  <button
                    type="button"
                    onClick={() => setDetailTab('credentials')}
                    className={SNT_BTN_PRIMARY}
                  >
                    Get SDK Snippet
                  </button>
                </div>
              </div>
            </div>
          )}

          {detailTab === 'permissions' && (
            <div className="space-y-6">
              <div className="space-y-4 pb-6 border-b border-[var(--snt-border)]">
                <div className="flex items-start gap-2.5">
                  <ShieldCheck className="w-4 h-4 text-[var(--snt-text-primary)] shrink-0 mt-0.5" />
                  <div>
                    <h3 className="font-display text-xs font-semibold text-[var(--snt-text-primary)]">
                      Agent Least-Privilege Capability Profile
                    </h3>
                    <p className="text-[11px] text-[var(--snt-text-secondary)]">
                      Enforced on this agent before organization-wide rules. Empty allowlists fail closed; explicit denied tool patterns override all allow rules.
                    </p>
                  </div>
                </div>

                <div className="space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-2 text-[var(--snt-text-primary)] font-medium cursor-pointer">
                      <input
                        type="checkbox"
                        checked={capCategoryRestricted}
                        onChange={(e) => setCapCategoryRestricted(e.target.checked)}
                        className="rounded border-[var(--snt-border-strong)] bg-[var(--snt-bg-inset)]"
                      />
                      <span>Restrict Allowed Action Categories (Least-Privilege Allowlist)</span>
                    </label>
                    {!capCategoryRestricted && (
                      <span className="text-[11px] font-mono text-[var(--snt-text-muted)]">
                        Using organization policy baseline
                      </span>
                    )}
                  </div>

                  {capCategoryRestricted && (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
                      {(
                        [
                          'data_read',
                          'external_api',
                          'data_export',
                          'financial_tx',
                          'code_exec',
                          'system_config',
                          'credential_access',
                        ] as ActionCategory[]
                      ).map((cat) => {
                        const checked = capCategories.includes(cat);
                        return (
                          <label
                            key={cat}
                            className={`flex items-center gap-2 px-2.5 py-1.5 rounded-sm border font-mono text-[11px] cursor-pointer ${
                              checked
                                ? 'bg-[var(--snt-bg-elevated)] border-[var(--snt-text-primary)] text-[var(--snt-text-primary)]'
                                : 'bg-[var(--snt-bg-inset)] border-[var(--snt-border)] text-[var(--snt-text-muted)]'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                setCapCategories((prev) =>
                                  e.target.checked
                                    ? Array.from(new Set([...prev, cat]))
                                    : prev.filter((c) => c !== cat)
                                );
                              }}
                              className="rounded border-[var(--snt-border-strong)]"
                            />
                            <span>{cat}</span>
                          </label>
                        );
                      })}
                    </div>
                  )}

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-1">
                    <div>
                      <label
                        htmlFor="cap-allowed-tools"
                        className="block text-[11px] text-[var(--snt-text-secondary)] mb-1"
                      >
                        Allowed Tool Globs
                      </label>
                      <input
                        id="cap-allowed-tools"
                        type="text"
                        value={capAllowedTools}
                        onChange={(e) => setCapAllowedTools(e.target.value)}
                        placeholder="* or ledger.*, stripe.refund_*"
                        className={`${SNT_INPUT_CLASS} font-mono`}
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="cap-allowed-res"
                        className="block text-[11px] text-[var(--snt-text-secondary)] mb-1"
                      >
                        Allowed Resource Globs
                      </label>
                      <input
                        id="cap-allowed-res"
                        type="text"
                        value={capAllowedResources}
                        onChange={(e) => setCapAllowedResources(e.target.value)}
                        placeholder="* or prod/payouts/*"
                        className={`${SNT_INPUT_CLASS} font-mono`}
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="cap-denied-tools"
                        className="block text-[11px] text-[var(--snt-text-secondary)] mb-1"
                      >
                        Explicitly Denied Tool Globs
                      </label>
                      <input
                        id="cap-denied-tools"
                        type="text"
                        value={capDeniedTools}
                        onChange={(e) => setCapDeniedTools(e.target.value)}
                        placeholder="e.g. bash.*, vault.*"
                        className={`${SNT_INPUT_CLASS} font-mono`}
                      />
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="cap-allowed-perms"
                      className="block text-[11px] text-[var(--snt-text-secondary)] mb-1"
                    >
                      Granted Permission Scopes (optional — matched against policy requiredPermissions)
                    </label>
                    <input
                      id="cap-allowed-perms"
                      type="text"
                      value={capAllowedPermissions}
                      onChange={(e) => setCapAllowedPermissions(e.target.value)}
                      placeholder="e.g. treasury:read, treasury:transfer (leave blank for unrestricted)"
                      className={`${SNT_INPUT_CLASS} font-mono`}
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <div className="flex items-center gap-2">
                      <label htmlFor="cap-expiry" className="text-[11px] text-[var(--snt-text-secondary)]">
                        Credential Expiry Window:
                      </label>
                      <select
                        id="cap-expiry"
                        value={capExpiryPreset}
                        onChange={(e) =>
                          setCapExpiryPreset(e.target.value as 'none' | '24h' | '7d' | '30d' | 'keep')
                        }
                        className={`${SNT_SELECT_CLASS} font-mono text-[11px]`}
                      >
                        {activeAgent.credentialExpiresAtMs && (
                          <option value="keep">
                            Keep current ({new Date(activeAgent.credentialExpiresAtMs).toISOString().slice(0, 16)}Z)
                          </option>
                        )}
                        <option value="none">No fixed expiration</option>
                        <option value="24h">24 hours from now</option>
                        <option value="7d">7 days from now</option>
                        <option value="30d">30 days from now</option>
                      </select>
                    </div>

                    <button
                      type="button"
                      disabled={capSaving}
                      onClick={async () => {
                        setCapSaving(true);
                        setCapStatus(null);
                        try {
                          const parseList = (raw: string) =>
                            raw
                              .split(',')
                              .map((s) => s.trim())
                              .filter(Boolean);
                          const now = Date.now();
                          const nextExpiry =
                            capExpiryPreset === 'keep'
                              ? activeAgent.credentialExpiresAtMs
                              : capExpiryPreset === '24h'
                                ? now + 24 * 3_600_000
                                : capExpiryPreset === '7d'
                                  ? now + 7 * 24 * 3_600_000
                                  : capExpiryPreset === '30d'
                                    ? now + 30 * 24 * 3_600_000
                                    : null;
                          const perms = parseList(capAllowedPermissions);
                          await updateAgentCapabilities(activeAgent.id, {
                            allowedCategories: capCategoryRestricted ? capCategories : undefined,
                            allowedToolPatterns: parseList(capAllowedTools),
                            allowedResourcePatterns: parseList(capAllowedResources),
                            deniedToolPatterns: parseList(capDeniedTools),
                            allowedPermissions: perms.length > 0 ? perms : undefined,
                            credentialExpiresAtMs: nextExpiry,
                          });
                          setCapStatus({
                            ok: true,
                            message: 'Agent least-privilege capability scopes synced to gateway.',
                          });
                        } catch (err) {
                          setCapStatus({
                            ok: false,
                            message:
                              err instanceof Error
                                ? err.message
                                : 'Failed to save capability profile.',
                          });
                        } finally {
                          setCapSaving(false);
                        }
                      }}
                      className={SNT_BTN_PRIMARY}
                    >
                      {capSaving ? 'Saving Scopes...' : 'Save Capability Profile'}
                    </button>
                  </div>

                  {capStatus && (
                    <InlineNotice tone={capStatus.ok ? 'success' : 'error'}>
                      <span className="font-mono">{capStatus.message}</span>
                    </InlineNotice>
                  )}
                </div>
              </div>

              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <p className="text-xs text-[var(--snt-text-secondary)]">
                    Applicable Organization &amp; Agent Policies ({agentPolicies.length})
                  </p>
                  <button
                    type="button"
                    onClick={() => onNavigate('permission-policies')}
                    className="text-xs text-[var(--snt-text-primary)] hover:underline font-medium cursor-pointer"
                  >
                    Open Policy Simulator &amp; Rules →
                  </button>
                </div>
                <div className="divide-y divide-[var(--snt-border)] text-xs">
                  {agentPolicies.map((pol) => (
                    <div key={pol.id} className="py-2.5 flex items-center justify-between gap-4">
                      <div>
                        <p className="font-medium text-[var(--snt-text-primary)]">{pol.name}</p>
                        <p className="text-[11px] font-mono text-[var(--snt-text-secondary)]">
                          {pol.actionCategory} → {pol.effect} · cap ${pol.maxCostPerCallUsd.toFixed(2)}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => togglePolicy(pol.id, !pol.enabled)}
                        className={SNT_BTN_SECONDARY}
                      >
                        {pol.enabled ? 'Enabled' : 'Disabled'}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {detailTab === 'credentials' && (
            <div className="space-y-5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--snt-border)] pb-4">
                <div className="space-y-1">
                  <p className="text-[var(--snt-text-secondary)]">Stored Key Prefix &amp; Hash State</p>
                  <p className="font-mono text-sm text-[var(--snt-text-primary)]">
                    {activeAgent.apiKeyPrefix}••••••••{' '}
                    <span
                      className={
                        activeAgent.keyRevoked
                          ? 'text-[var(--snt-crit-text)]'
                          : 'text-[var(--snt-ok-text)]'
                      }
                    >
                      ({activeAgent.keyRevoked ? 'REVOKED' : 'ACTIVE SHA-256'})
                    </span>
                  </p>
                  <p className="text-[11px] font-mono text-[var(--snt-text-secondary)]">
                    Credential Expiry:{' '}
                    {activeAgent.credentialExpiresAtMs ? (
                      <span
                        className={
                          Date.now() > activeAgent.credentialExpiresAtMs
                            ? 'text-[var(--snt-crit-text)]'
                            : 'text-[var(--snt-text-primary)]'
                        }
                      >
                        {Date.now() > activeAgent.credentialExpiresAtMs ? 'EXPIRED at ' : 'Active until '}
                        {new Date(activeAgent.credentialExpiresAtMs).toISOString()}
                      </span>
                    ) : (
                      <span className="text-[var(--snt-text-muted)]">No expiry set</span>
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => rotateAgentKey(activeAgent.id)}
                  className={SNT_BTN_PRIMARY}
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Rotate API Key</span>
                </button>
              </div>

              {sessionKey ? (
                <div className="space-y-1.5">
                  <p className="text-[var(--snt-text-secondary)]">
                    Session Testing Key (In-Memory Sandbox Only)
                  </p>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-sm px-3 py-2 font-mono text-[var(--snt-text-primary)] break-all">
                      {sessionKey}
                    </code>
                    <button
                      type="button"
                      onClick={() => handleCopyText('sess-key', sessionKey)}
                      className={SNT_BTN_SECONDARY}
                    >
                      {copiedId === 'sess-key' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                </div>
              ) : (
                <p className="text-[var(--snt-text-muted)]">
                  Plaintext credentials are never retrievable after issuance. Rotate the key above to issue a fresh secret.
                </p>
              )}

              <div className="border-t border-[var(--snt-border)] pt-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[var(--snt-text-primary)] font-medium">
                    <Terminal className="w-4 h-4 text-[var(--snt-text-secondary)]" />
                    <span>Agent-Bound TypeScript SDK Snippet</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopyText('agent-sdk', boundSdkSnippet)}
                    className={SNT_BTN_SECONDARY}
                  >
                    {copiedId === 'agent-sdk' ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedId === 'agent-sdk' ? 'Copied' : 'Copy Snippet'}</span>
                  </button>
                </div>
                <pre className="bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-md p-4 text-[11px] font-mono text-[var(--snt-text-primary)] overflow-x-auto leading-relaxed">
                  {boundSdkSnippet}
                </pre>
              </div>
            </div>
          )}

          {detailTab === 'activity' && (
            <div className="space-y-2">
              {agentEvents.length === 0 ? (
                <EmptyState
                  title="No activity recorded for this agent"
                  description="Dispatch an action via the Live Event Gateway or SDK to see telemetry here."
                />
              ) : (
                <>
                  <div className="md:hidden divide-y divide-[var(--snt-border)]">
                    {agentEvents.map((e) => (
                      <div key={e.id} className="py-3 space-y-1 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[var(--snt-text-primary)]">{e.toolName}</span>
                          <DecisionLabel decision={e.decision} />
                        </div>
                        <p className="font-mono text-[11px] text-[var(--snt-text-secondary)] truncate">
                          {e.targetResource}
                        </p>
                        <div className="flex items-center justify-between">
                          <RiskLevelLabel level={e.riskLevel} />
                          <span className="font-mono text-[11px] text-[var(--snt-text-muted)] tabular-nums">
                            {e.latencyMs}ms
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="hidden md:block overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-[var(--snt-border)] text-[11px] text-[var(--snt-text-muted)] bg-[var(--snt-bg-table-head)]">
                          <th className="py-2 px-3">Tool</th>
                          <th className="py-2 px-3">Resource</th>
                          <th className="py-2 px-3">Risk</th>
                          <th className="py-2 px-3">Decision</th>
                          <th className="py-2 px-3 text-right">Latency</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--snt-border)]">
                        {agentEvents.map((e) => (
                          <tr key={e.id} className="hover:bg-[var(--snt-bg-hover)]">
                            <td className="py-2.5 px-3 font-mono text-[var(--snt-text-primary)]">
                              {e.toolName}
                            </td>
                            <td className="py-2.5 px-3 font-mono text-[var(--snt-text-secondary)]">
                              {e.targetResource}
                            </td>
                            <td className="py-2.5 px-3">
                              <RiskLevelLabel level={e.riskLevel} />
                            </td>
                            <td className="py-2.5 px-3">
                              <DecisionLabel decision={e.decision} />
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[var(--snt-text-secondary)]">
                              {e.latencyMs}ms
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          )}

          {detailTab === 'security' && (
            <div className="space-y-5 text-xs">
              <div className="space-y-2">
                <h3 className="font-medium text-[var(--snt-text-primary)]">
                  Security Alerts ({agentAlerts.length})
                </h3>
                {agentAlerts.length === 0 ? (
                  <p className="text-[var(--snt-text-muted)]">No security alerts recorded for this agent.</p>
                ) : (
                  <div className="divide-y divide-[var(--snt-border)]">
                    {agentAlerts.map((alt) => (
                      <div key={alt.id} className="py-2.5 space-y-1">
                        <div className="flex items-center gap-2">
                          <RiskLevelLabel level={alt.severity} />
                          <span className="font-medium text-[var(--snt-text-primary)]">{alt.title}</span>
                        </div>
                        <p className="text-[var(--snt-text-secondary)]">{alt.explanation}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-2 pt-3 border-t border-[var(--snt-border)]">
                <h3 className="font-medium text-[var(--snt-text-primary)]">
                  Governance Audit History ({agentAudits.length})
                </h3>
                {agentAudits.length === 0 ? (
                  <p className="text-[var(--snt-text-muted)]">No targeted audit events recorded yet.</p>
                ) : (
                  <div className="divide-y divide-[var(--snt-border)]">
                    {agentAudits.map((aud) => (
                      <div key={aud.id} className="py-2 flex items-center justify-between gap-2">
                        <span className="font-mono text-[var(--snt-text-primary)] shrink-0">
                          {aud.action}
                        </span>
                        <span className="text-[var(--snt-text-secondary)] truncate">{aud.summary}</span>
                        <span className="font-mono text-[var(--snt-text-muted)] shrink-0">
                          {formatRelativeTime(aud.createdAtMs)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {detailTab === 'analytics' && (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-xs">
              <div>
                <span className="text-[var(--snt-text-muted)] block">Cumulative Est. Spend</span>
                <span className="font-mono text-lg text-[var(--snt-text-primary)] tabular-nums mt-1 block">
                  ${activeAgent.estimatedCostUsd.toFixed(4)}
                </span>
              </div>
              <div>
                <span className="text-[var(--snt-text-muted)] block">Window Calls</span>
                <span className="font-mono text-lg text-[var(--snt-text-primary)] tabular-nums mt-1 block">
                  {agentUsage?.requestCount ?? 0}
                </span>
              </div>
              <div>
                <span className="text-[var(--snt-text-muted)] block">Window Tokens</span>
                <span className="font-mono text-lg text-[var(--snt-text-primary)] tabular-nums mt-1 block">
                  {(agentUsage?.totalTokens ?? 0).toLocaleString()}
                </span>
              </div>
              <div>
                <span className="text-[var(--snt-text-muted)] block">Window Failure Rate</span>
                <span className="font-mono text-lg text-[var(--snt-warn-text)] tabular-nums mt-1 block">
                  {agentUsage ? `${agentUsage.failureRatePct.toFixed(1)}%` : '0.0%'}
                </span>
              </div>
            </div>
          )}

          {detailTab === 'emergency' && (
            <div className="space-y-4 text-xs">
              <InlineNotice tone="warning">
                Emergency state transitions take effect synchronously in the ingestion gateway and generate hash-chained, server-MAC-signed audit records.
              </InlineNotice>

              <div className="flex flex-wrap items-center gap-2.5">
                {activeAgent.status === 'ACTIVE' && (
                  <button
                    type="button"
                    onClick={() =>
                      setAgentStatus(activeAgent.id, 'PAUSED', 'Paused from Agent Profile')
                    }
                    className={SNT_BTN_WARNING}
                  >
                    <PauseCircle className="w-3.5 h-3.5" />
                    <span>Pause Agent</span>
                  </button>
                )}

                {activeAgent.status !== 'BLOCKED' && activeAgent.status !== 'REVOKED' && (
                  <button
                    type="button"
                    onClick={() => setConfirmContain({ kind: 'block', agent: activeAgent })}
                    className={SNT_BTN_CRITICAL}
                  >
                    <Ban className="w-3.5 h-3.5" />
                    <span>Block Agent</span>
                  </button>
                )}

                {!activeAgent.keyRevoked && (
                  <button
                    type="button"
                    onClick={() => setConfirmContain({ kind: 'revoke', agent: activeAgent })}
                    className={SNT_BTN_CRITICAL}
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    <span>Revoke Credentials</span>
                  </button>
                )}
              </div>

              {activeAgent.status !== 'ACTIVE' && (
                <div className="border-t border-[var(--snt-border)] pt-4 space-y-2.5">
                  <label
                    htmlFor="restore-reason"
                    className="block text-[var(--snt-text-secondary)] font-medium"
                  >
                    Authorized Restore Reason (auto-rotates credentials if revoked)
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      id="restore-reason"
                      type="text"
                      value={restoreReason}
                      onChange={(e) => setRestoreReason(e.target.value)}
                      className={`${SNT_INPUT_CLASS} flex-1`}
                    />
                    <button
                      type="button"
                      onClick={() => authorizedRestoreAgent(activeAgent.id, restoreReason)}
                      className={SNT_BTN_PRIMARY}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Authorized Restore to ACTIVE</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </SurfacePanel>

        <ConfirmActionDialog
          open={Boolean(confirmContain)}
          title={
            confirmContain?.kind === 'revoke'
              ? 'Revoke Agent Credentials & Block'
              : 'Block Agent Execution'
          }
          description={
            confirmContain?.kind === 'revoke'
              ? `Immediately revoke the API key and transition ${confirmContain.agent.name} to REVOKED.`
              : `Immediately block ${confirmContain?.agent.name ?? ''} across gateway and PEP checkpoints.`
          }
          targetLabel={confirmContain?.agent.identityCode}
          consequence={
            confirmContain?.kind === 'revoke'
              ? 'Existing agent keys cannot be restored without issuing a rotated secret.'
              : 'In-flight and new execution requests fail closed with HTTP 403 until restored.'
          }
          severity="critical"
          confirmLabel={
            confirmContain?.kind === 'revoke' ? 'Revoke Credentials' : 'Block Agent'
          }
          onCancel={() => setConfirmContain(null)}
          onConfirm={async () => {
            if (!confirmContain) return;
            const target = confirmContain;
            setConfirmContain(null);
            if (target.kind === 'revoke') {
              await revokeAndBlockAgent(
                target.agent.id,
                'Credential revocation triggered from Agent Profile'
              );
            } else {
              await setAgentStatus(target.agent.id, 'BLOCKED', 'Blocked from Agent Profile');
            }
          }}
        />
      </div>
    );
  }

  // Default: Agent Fleet Registry
  const activeCount = workspace.agents.filter((a) => a.status === 'ACTIVE').length;
  const pausedCount = workspace.agents.filter((a) => a.status === 'PAUSED').length;
  const restrictedCount = workspace.agents.filter(
    (a) => a.status === 'BLOCKED' || a.status === 'REVOKED'
  ).length;
  const totalCost = workspace.agents.reduce((s, a) => s + a.estimatedCostUsd, 0);

  return (
    <div className="space-y-5">
      {OneTimeKeyBanner}

      <PageHeader
        eyebrow="Agent Security"
        title={`Agent Fleet (${workspace.agents.length})`}
        description="Unified identity registry, least-privilege capabilities, credentials, and instant containment controls."
        actions={
          <button
            type="button"
            onClick={() => setShowRegisterModal(true)}
            className={SNT_BTN_PRIMARY}
          >
            <Plus className="w-4 h-4" />
            <span>Register Agent</span>
          </button>
        }
      />

      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricTile label="Active Agents" value={activeCount} />
        <MetricTile
          label="Paused Agents"
          value={pausedCount}
          tone={pausedCount > 0 ? 'warning' : 'default'}
        />
        <MetricTile
          label="Blocked / Revoked"
          value={restrictedCount}
          tone={restrictedCount > 0 ? 'critical' : 'default'}
        />
        <MetricTile label="Fleet Est. Spend" value={`$${totalCost.toFixed(2)}`} />
      </section>

      {/* Filters Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 sm:flex-initial">
            <Search className="w-3.5 h-3.5 text-[var(--snt-text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search agent name, ID, model..."
              aria-label="Search AI agents"
              className={`${SNT_INPUT_CLASS} !pl-8 w-full sm:w-60`}
            />
          </div>

          <FilterButtonGroup<'all' | AgentStatus>
            ariaLabel="Filter by agent status"
            value={statusFilter}
            onChange={setStatusFilter}
            options={[
              { id: 'all', label: 'ALL' },
              { id: 'ACTIVE', label: 'ACTIVE' },
              { id: 'PAUSED', label: 'PAUSED' },
              { id: 'BLOCKED', label: 'BLOCKED' },
              { id: 'REVOKED', label: 'REVOKED' },
            ]}
          />

          <select
            value={envFilter}
            onChange={(e) => setEnvFilter(e.target.value as 'all' | AgentEnvironment)}
            aria-label="Filter by environment"
            className={SNT_SELECT_CLASS}
          >
            <option value="all">All Environments</option>
            <option value="production">production</option>
            <option value="staging">staging</option>
            <option value="sandbox">sandbox</option>
          </select>

          <select
            value={projectFilter}
            onChange={(e) => setProjectFilter(e.target.value)}
            aria-label="Filter by project"
            className={SNT_SELECT_CLASS}
          >
            <option value="all">All Projects</option>
            {projects.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>
      </div>

      <SurfacePanel padded={false}>
        {filteredAgents.length === 0 ? (
          <EmptyState
            title="No matching AI agents"
            description="Adjust search or filters, or register a new autonomous agent."
            action={
              <button
                type="button"
                onClick={() => setShowRegisterModal(true)}
                className={SNT_BTN_PRIMARY}
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Register Agent</span>
              </button>
            }
          />
        ) : (
          <>
            {/* Mobile Agent Cards */}
            <div className="md:hidden divide-y divide-[var(--snt-border)]">
              {filteredAgents.map((agent) => (
                <div key={agent.id} className="p-4 space-y-2.5 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        onSelectAgent(agent.id);
                        onNavigate('agent-details', 'overview', agent.id);
                      }}
                      className="text-left cursor-pointer"
                    >
                      <p className="font-medium text-[var(--snt-text-primary)] hover:underline">
                        {agent.name}
                      </p>
                      <p className="text-[11px] font-mono text-[var(--snt-text-muted)]">
                        {agent.identityCode} · {agent.project} · {agent.environment}
                      </p>
                    </button>
                    <AgentStatusLabel status={agent.status} />
                  </div>
                  <div className="flex items-center justify-between text-[11px] font-mono text-[var(--snt-text-secondary)]">
                    <span>{agent.model}</span>
                    <span>
                      {agent.totalRequests.toLocaleString()} req · ${agent.estimatedCostUsd.toFixed(2)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 pt-1">
                    {agent.status === 'ACTIVE' ? (
                      <button
                        type="button"
                        onClick={() => setAgentStatus(agent.id, 'PAUSED', 'Manual operator pause')}
                        className={`${SNT_BTN_WARNING} !px-2.5 !py-1 text-[11px]`}
                      >
                        <PauseCircle className="w-3 h-3" />
                        <span>Pause</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={agent.keyRevoked}
                        onClick={() => setAgentStatus(agent.id, 'ACTIVE', 'Resumed by administrator')}
                        className={`${SNT_BTN_SECONDARY} !px-2.5 !py-1 text-[11px]`}
                      >
                        <PlayCircle className="w-3 h-3" />
                        <span>Resume</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        onSelectAgent(agent.id);
                        onNavigate('agent-details', 'overview', agent.id);
                      }}
                      className={`${SNT_BTN_SECONDARY} !px-2.5 !py-1 text-[11px]`}
                    >
                      Inspect Profile
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop Fleet Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[var(--snt-border)] text-[11px] font-medium text-[var(--snt-text-muted)] bg-[var(--snt-bg-table-head)]">
                    <th className="py-2.5 px-4">Agent</th>
                    <th className="py-2.5 px-4">Project · Env</th>
                    <th className="py-2.5 px-4">Model</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-4 text-right">Requests</th>
                    <th className="py-2.5 px-4 text-right">Est. Cost</th>
                    <th className="py-2.5 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--snt-border)] text-xs">
                  {filteredAgents.map((agent) => (
                    <tr key={agent.id} className="hover:bg-[var(--snt-bg-hover)] transition-colors">
                      <td className="py-3 px-4">
                        <button
                          type="button"
                          onClick={() => {
                            onSelectAgent(agent.id);
                            onNavigate('agent-details', 'overview', agent.id);
                          }}
                          className="text-left group cursor-pointer"
                        >
                          <div className="font-medium text-[var(--snt-text-primary)] group-hover:underline">
                            {agent.name}
                          </div>
                          <div className="text-[11px] font-mono text-[var(--snt-text-muted)]">
                            {agent.identityCode} · {agent.apiKeyPrefix}…
                          </div>
                        </button>
                      </td>
                      <td className="py-3 px-4 text-[var(--snt-text-secondary)] whitespace-nowrap">
                        <span>{agent.project}</span>
                        <span className="text-[var(--snt-text-muted)] mx-1.5" aria-hidden="true">
                          ·
                        </span>
                        <span className="text-[var(--snt-text-muted)]">{agent.environment}</span>
                      </td>
                      <td className="py-3 px-4 font-mono text-[var(--snt-text-secondary)] whitespace-nowrap">
                        {agent.model}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <AgentStatusLabel status={agent.status} />
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-[var(--snt-text-primary)] tabular-nums">
                        {agent.totalRequests.toLocaleString()}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-[var(--snt-text-primary)] tabular-nums">
                        ${agent.estimatedCostUsd.toFixed(2)}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {agent.status === 'ACTIVE' ? (
                            <button
                              type="button"
                              onClick={() =>
                                setAgentStatus(agent.id, 'PAUSED', 'Manual operator pause')
                              }
                              aria-label={`Pause ${agent.name}`}
                              className={`${SNT_BTN_WARNING} !px-2 !py-1 text-[11px]`}
                            >
                              <PauseCircle className="w-3 h-3" />
                              <span>Pause</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={agent.keyRevoked}
                              onClick={() =>
                                setAgentStatus(agent.id, 'ACTIVE', 'Resumed by administrator')
                              }
                              aria-label={`Resume ${agent.name}`}
                              className={`${SNT_BTN_SECONDARY} !px-2 !py-1 text-[11px]`}
                            >
                              <PlayCircle className="w-3 h-3" />
                              <span>Resume</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              onSelectAgent(agent.id);
                              onNavigate('agent-details', 'overview', agent.id);
                            }}
                            aria-label={`Inspect ${agent.name}`}
                            className={`${SNT_BTN_SECONDARY} !px-2 !py-1 text-[11px]`}
                          >
                            Inspect
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </SurfacePanel>

      {/* Register Agent Modal */}
      {showRegisterModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="register-agent-title"
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowRegisterModal(false);
          }}
        >
          <div className="bg-[var(--snt-bg-surface)] border border-[var(--snt-border-strong)] rounded-md max-w-md w-full max-h-[90vh] overflow-y-auto p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2
                id="register-agent-title"
                className="font-display text-base font-semibold text-[var(--snt-text-primary)]"
              >
                Register AI Agent
              </h2>
              <button
                type="button"
                onClick={() => setShowRegisterModal(false)}
                aria-label="Close registration modal"
                className="p-1 text-[var(--snt-text-muted)] hover:text-[var(--snt-text-primary)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {formError && <InlineNotice tone="error">{formError}</InlineNotice>}

            <form onSubmit={handleRegister} className="space-y-3.5 text-xs">
              <div>
                <label htmlFor="agt-name" className="block text-[var(--snt-text-secondary)] mb-1">
                  Agent Name
                </label>
                <input
                  id="agt-name"
                  type="text"
                  required
                  value={form.name}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                  placeholder="e.g. Invoice Compliance Agent"
                  className={SNT_INPUT_CLASS}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="agt-code" className="block text-[var(--snt-text-secondary)] mb-1">
                    Identity Code
                  </label>
                  <input
                    id="agt-code"
                    type="text"
                    required
                    value={form.identityCode}
                    onChange={(e) => setForm((f) => ({ ...f, identityCode: e.target.value }))}
                    placeholder="e.g. agt-inv-06"
                    className={`${SNT_INPUT_CLASS} font-mono`}
                  />
                </div>
                <div>
                  <label
                    htmlFor="agt-project"
                    className="block text-[var(--snt-text-secondary)] mb-1"
                  >
                    Project
                  </label>
                  <input
                    id="agt-project"
                    type="text"
                    required
                    value={form.project}
                    onChange={(e) => setForm((f) => ({ ...f, project: e.target.value }))}
                    className={SNT_INPUT_CLASS}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="agt-env" className="block text-[var(--snt-text-secondary)] mb-1">
                    Environment
                  </label>
                  <select
                    id="agt-env"
                    value={form.environment}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, environment: e.target.value as AgentEnvironment }))
                    }
                    className={`${SNT_SELECT_CLASS} w-full`}
                  >
                    <option value="production">production</option>
                    <option value="staging">staging</option>
                    <option value="sandbox">sandbox</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="agt-model" className="block text-[var(--snt-text-secondary)] mb-1">
                    Primary Model
                  </label>
                  <select
                    id="agt-model"
                    value={form.model}
                    onChange={(e) => setForm((f) => ({ ...f, model: e.target.value }))}
                    className={`${SNT_SELECT_CLASS} w-full`}
                  >
                    {Object.keys(DEFAULT_MODEL_PRICING_PER_MILLION).map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="agt-desc" className="block text-[var(--snt-text-secondary)] mb-1">
                  Operational Scope
                </label>
                <textarea
                  id="agt-desc"
                  rows={2}
                  value={form.description}
                  onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                  placeholder="Describe permitted responsibilities and data boundaries..."
                  className={SNT_INPUT_CLASS}
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--snt-border)]">
                <button
                  type="button"
                  onClick={() => setShowRegisterModal(false)}
                  className={SNT_BTN_SECONDARY}
                >
                  Cancel
                </button>
                <button type="submit" disabled={submitting} className={SNT_BTN_PRIMARY}>
                  {submitting ? 'Generating Key...' : 'Register & Issue Key'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
