import { useEffect, useState, type FormEvent } from 'react';
import { Lock, Play, Plus, ShieldCheck, X } from 'lucide-react';
import {
  summarizePolicyToggleImpact,
  validateUtcWindowSpec,
  type ActionCategory,
  type AgentEnvironment,
  type PolicyEffect,
  type PolicyRecord,
  type PolicySimulationResult,
} from '../lib/sentinelEngine';
import { useSentinel } from '../lib/sentinelStore';
import {
  ConfirmActionDialog,
  EmptyState,
  InlineNotice,
  MetricTile,
  PageHeader,
  SegmentedTabs,
  SNT_BTN_PRIMARY,
  SNT_BTN_SECONDARY,
  SNT_INPUT_CLASS,
  SNT_SELECT_CLASS,
  SurfacePanel,
} from './SentinelPrimitives';

type PolicyTab = 'policies' | 'simulator' | 'guardrails';

const CATEGORIES: Array<{ value: ActionCategory; label: string }> = [
  { value: 'data_read', label: 'Data Read' },
  { value: 'data_export', label: 'Data Export' },
  { value: 'financial_tx', label: 'Financial Transaction' },
  { value: 'credential_access', label: 'Credential Access' },
  { value: 'code_exec', label: 'Code Execution' },
  { value: 'external_api', label: 'External API Call' },
  { value: 'system_config', label: 'System Configuration' },
];

const EFFECTS: Array<{ value: PolicyEffect; label: string }> = [
  { value: 'allow', label: 'Allow' },
  { value: 'require_approval', label: 'Require Human Approval' },
  { value: 'deny', label: 'Deny Immediately' },
];

export function PermissionsView({ initialTab }: { initialTab?: string }) {
  const {
    workspace,
    gatewayExecutions,
    createPolicy,
    updatePolicy,
    togglePolicy,
    simulatePolicy,
    updateOrganizationSettings,
  } = useSentinel();

  const [tab, setTab] = useState<PolicyTab>(
    initialTab === 'simulator' || initialTab === 'guardrails' ? initialTab : 'policies'
  );
  const [showCreate, setShowCreate] = useState(false);
  const [editingPolicy, setEditingPolicy] = useState<PolicyRecord | null>(null);
  const [name, setName] = useState('');
  const [targetAgentId, setTargetAgentId] = useState('all');
  const [actionCategory, setActionCategory] = useState<ActionCategory>('data_export');
  const [effect, setEffect] = useState<PolicyEffect>('require_approval');
  const [maxCostPerCallUsd, setMaxCostPerCallUsd] = useState('1.50');
  const [resourcePattern, setResourcePattern] = useState('*');
  const [toolPattern, setToolPattern] = useState('*');
  const [allowedHoursUtc, setAllowedHoursUtc] = useState('24/7');
  const [allowedEnvironments, setAllowedEnvironments] = useState<AgentEnvironment[]>([]);
  const [allowedIpPrefixes, setAllowedIpPrefixes] = useState('');
  const [requiredPermissions, setRequiredPermissions] = useState('');
  const [description, setDescription] = useState('');
  const [policyFormError, setPolicyFormError] = useState<string | null>(null);
  const [driftBanner, setDriftBanner] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDisablePolicy, setConfirmDisablePolicy] = useState<PolicyRecord | null>(null);

  const [ttlMinutes, setTtlMinutes] = useState(
    String(workspace?.organization.approvalTtlMinutes ?? 60)
  );
  const [rateLimit, setRateLimit] = useState(
    String(workspace?.organization.rateLimitPerMinute ?? 60)
  );
  const [budgetUsd, setBudgetUsd] = useState(
    String(workspace?.organization.monthlyBudgetUsd ?? 2500)
  );
  const [autoBlockThreshold, setAutoBlockThreshold] = useState(
    String(workspace?.organization.autoBlockThreshold ?? 95)
  );
  const [orgNotice, setOrgNotice] = useState<string | null>(null);
  const [savingOrg, setSavingOrg] = useState(false);

  const [simAgentId, setSimAgentId] = useState(workspace?.agents[0]?.id ?? '');
  const [simCategory, setSimCategory] = useState<ActionCategory>('data_export');
  const [simToolName, setSimToolName] = useState('snowflake.export_csv');
  const [simResource, setSimResource] = useState('prod/customer_pii_records');
  const [simSummary, setSimSummary] = useState('Dry-run test export of billing customer table');
  const [simCost, setSimCost] = useState('0.18');
  const [simSourceIp, setSimSourceIp] = useState('');
  const [simPermissions, setSimPermissions] = useState('');
  const [simRunning, setSimRunning] = useState(false);
  const [simResult, setSimResult] = useState<PolicySimulationResult | null>(null);

  useEffect(() => {
    if (initialTab === 'simulator' || initialTab === 'guardrails' || initialTab === 'policies') {
      setTab(initialTab);
    }
  }, [initialTab]);

  useEffect(() => {
    if (!workspace?.organization) return;
    setTtlMinutes(String(workspace.organization.approvalTtlMinutes ?? 60));
    setRateLimit(String(workspace.organization.rateLimitPerMinute ?? 60));
    setBudgetUsd(String(workspace.organization.monthlyBudgetUsd ?? 2500));
    setAutoBlockThreshold(String(workspace.organization.autoBlockThreshold ?? 95));
  }, [
    workspace?.organization?.id,
    workspace?.organization?.approvalTtlMinutes,
    workspace?.organization?.rateLimitPerMinute,
    workspace?.organization?.monthlyBudgetUsd,
    workspace?.organization?.autoBlockThreshold,
  ]);

  useEffect(() => {
    if (!workspace?.agents.length) return;
    if (!simAgentId || !workspace.agents.some((a) => a.id === simAgentId)) {
      setSimAgentId(workspace.agents[0].id);
    }
  }, [workspace?.agents, simAgentId]);

  useEffect(() => {
    if (!showCreate) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowCreate(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showCreate]);

  if (!workspace) return null;

  const activePolicies = workspace.policies.filter((p) => p.enabled).length;
  const denyPolicies = workspace.policies.filter((p) => p.enabled && p.effect === 'deny').length;
  const gatedPolicies = workspace.policies.filter(
    (p) => p.enabled && p.effect === 'require_approval'
  ).length;

  const openCreatePolicyModal = () => {
    setEditingPolicy(null);
    setPolicyFormError(null);
    setName('');
    setTargetAgentId('all');
    setActionCategory('data_export');
    setEffect('require_approval');
    setMaxCostPerCallUsd('1.50');
    setResourcePattern('*');
    setToolPattern('*');
    setAllowedHoursUtc('24/7');
    setAllowedEnvironments([]);
    setAllowedIpPrefixes('');
    setRequiredPermissions('');
    setDescription('');
    setShowCreate(true);
  };

  const openEditPolicyModal = (pol: PolicyRecord) => {
    setEditingPolicy(pol);
    setPolicyFormError(null);
    setName(pol.name);
    setTargetAgentId(pol.targetAgentId);
    setActionCategory(pol.actionCategory);
    setEffect(pol.effect);
    setMaxCostPerCallUsd(String(pol.maxCostPerCallUsd ?? 0));
    setResourcePattern(pol.resourcePattern || '*');
    setToolPattern(pol.toolPattern || '*');
    setAllowedHoursUtc(pol.allowedHoursUtc || '24/7');
    setAllowedEnvironments(pol.allowedEnvironments ?? []);
    setAllowedIpPrefixes((pol.allowedIpPrefixes ?? []).join(', '));
    setRequiredPermissions((pol.requiredPermissions ?? []).join(', '));
    setDescription(pol.description || '');
    setShowCreate(true);
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setPolicyFormError(null);
    if (!name.trim()) {
      setPolicyFormError('Policy name is required.');
      return;
    }
    const utcCheck = validateUtcWindowSpec(allowedHoursUtc);
    if (!utcCheck.ok) {
      setPolicyFormError(utcCheck.error);
      return;
    }
    const parseCommaList = (raw: string) =>
      raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    const payload = {
      name,
      targetAgentId,
      actionCategory,
      effect,
      maxCostPerCallUsd: Number(maxCostPerCallUsd) || 0,
      resourcePattern: resourcePattern.trim() || '*',
      toolPattern: toolPattern.trim() || '*',
      allowedHoursUtc: allowedHoursUtc.trim() || '24/7',
      allowedEnvironments: allowedEnvironments.length > 0 ? allowedEnvironments : undefined,
      allowedIpPrefixes: parseCommaList(allowedIpPrefixes),
      requiredPermissions: parseCommaList(requiredPermissions),
      description,
    };
    setSaving(true);
    try {
      if (editingPolicy) {
        const impact = summarizePolicyToggleImpact({
          policy: editingPolicy,
          inFlightExecutions: gatewayExecutions,
        });
        await updatePolicy(editingPolicy.id, payload);
        setDriftBanner(
          impact.driftWarning ??
            `Policy "${payload.name}" updated to v${(editingPolicy.version ?? 1) + 1}; in-flight executions created under older policy versions will require re-authorization at /start.`
        );
      } else {
        await createPolicy(payload);
      }
      setEditingPolicy(null);
      setName('');
      setDescription('');
      setResourcePattern('*');
      setToolPattern('*');
      setAllowedHoursUtc('24/7');
      setAllowedEnvironments([]);
      setAllowedIpPrefixes('');
      setRequiredPermissions('');
      setShowCreate(false);
    } catch (err) {
      setPolicyFormError(err instanceof Error ? err.message : 'Unable to save policy rule.');
    } finally {
      setSaving(false);
    }
  };

  const applyTogglePolicy = async (pol: PolicyRecord) => {
    const impact = summarizePolicyToggleImpact({
      policy: pol,
      inFlightExecutions: gatewayExecutions,
    });
    if (impact.driftWarning) {
      setDriftBanner(impact.driftWarning);
    } else {
      setDriftBanner(
        `Policy "${pol.name}" bumped to v${(pol.version ?? 1) + 1}; in-flight executions created under older policy versions will trigger POLICY_DRIFT_REAUTH_REQUIRED (409) at /start.`
      );
    }
    await togglePolicy(pol.id, !pol.enabled);
  };

  const handleTogglePolicyClick = async (pol: PolicyRecord) => {
    if (pol.enabled) {
      setConfirmDisablePolicy(pol);
      return;
    }
    await applyTogglePolicy(pol);
  };

  const handleSaveOrgGuardrails = async (e: FormEvent) => {
    e.preventDefault();
    setSavingOrg(true);
    setOrgNotice(null);
    try {
      await updateOrganizationSettings({
        approvalTtlMinutes: Math.max(5, Math.min(1440, Number(ttlMinutes) || 60)),
        rateLimitPerMinute: Math.max(5, Math.min(5000, Number(rateLimit) || 60)),
        monthlyBudgetUsd: Math.max(50, Number(budgetUsd) || 2500),
        autoBlockThreshold: Math.max(50, Math.min(100, Number(autoBlockThreshold) || 95)),
      });
      setOrgNotice('Organization-wide guardrails updated and synced to ingestion gateway.');
    } finally {
      setSavingOrg(false);
    }
  };

  const handleRunSimulation = async (e: FormEvent) => {
    e.preventDefault();
    setSimRunning(true);
    try {
      const requestedPermissions = simPermissions
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const result = await simulatePolicy({
        agentId: simAgentId || workspace.agents[0]?.id || '',
        actionCategory: simCategory,
        toolName: simToolName,
        targetResource: simResource,
        payloadSummary: simSummary,
        estimatedCostUsd: Math.max(0, Number(simCost) || 0),
        sourceIp: simSourceIp.trim() || undefined,
        requestedPermissions: requestedPermissions.length > 0 ? requestedPermissions : undefined,
      });
      setSimResult(result);
    } finally {
      setSimRunning(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Authorization & Policy"
        title="Permission Policies, Dry-Run Simulator & Guardrails"
        description="Deterministic rules evaluated server-side before execution, dry-run validation, and tenant-wide zero-trust bounds."
        actions={
          <button
            type="button"
            onClick={openCreatePolicyModal}
            className={SNT_BTN_PRIMARY}
          >
            <Plus className="w-4 h-4" />
            <span>Create Policy</span>
          </button>
        }
      />

      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricTile label="Active Rules" value={activePolicies} />
        <MetricTile label="Deny Rules" value={denyPolicies} tone={denyPolicies > 0 ? 'critical' : 'default'} />
        <MetricTile label="Approval Gates" value={gatedPolicies} tone={gatedPolicies > 0 ? 'warning' : 'default'} />
        <MetricTile
          label="Auto-Block Score"
          value={`>= ${workspace.organization.autoBlockThreshold ?? 95}/100`}
        />
      </section>

      <SegmentedTabs<PolicyTab>
        value={tab}
        onChange={setTab}
        ariaLabel="Policy governance tabs"
        tabs={[
          { id: 'policies', label: 'Permission Policies', count: workspace.policies.length },
          { id: 'simulator', label: 'Dry-Run Policy Simulator' },
          { id: 'guardrails', label: 'Organization Guardrails' },
        ]}
      />

      {driftBanner && (
        <InlineNotice tone="warning" onDismiss={() => setDriftBanner(null)}>
          {driftBanner}
        </InlineNotice>
      )}

      {tab === 'policies' && (
        <SurfacePanel padded={false}>
          {workspace.policies.length === 0 ? (
            <EmptyState
              title="No permission policies configured"
              description="Create a policy rule to enforce category, tool, resource, UTC window, and cost boundaries."
            />
          ) : (
            <>
              {/* Mobile cards */}
              <div className="md:hidden divide-y divide-[var(--snt-border)]">
                {workspace.policies.map((pol) => {
                  const targetAgent =
                    pol.targetAgentId === 'all'
                      ? 'All Agents'
                      : workspace.agents.find((a) => a.id === pol.targetAgentId)?.name ||
                        pol.targetAgentId;
                  return (
                    <div key={pol.id} className="p-4 space-y-2 text-xs">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="font-medium text-[var(--snt-text-primary)]">
                            {pol.name}{' '}
                            <span className="font-mono text-[10px] text-[var(--snt-text-muted)]">
                              v{pol.version ?? 1}
                            </span>
                          </p>
                          <p className="text-[11px] text-[var(--snt-text-secondary)]">{targetAgent}</p>
                        </div>
                        <span
                          className={`font-mono font-medium ${
                            pol.effect === 'deny'
                              ? 'text-[var(--snt-crit-text)]'
                              : pol.effect === 'require_approval'
                                ? 'text-[var(--snt-warn-text)]'
                                : 'text-[var(--snt-ok-text)]'
                          }`}
                        >
                          {pol.effect}
                        </span>
                      </div>
                      <p className="font-mono text-[11px] text-[var(--snt-text-secondary)]">
                        {pol.actionCategory} · tool={pol.toolPattern || '*'} · res=
                        {pol.resourcePattern || '*'}
                      </p>
                      {(pol.allowedEnvironments?.length ||
                        pol.allowedIpPrefixes?.length ||
                        pol.requiredPermissions?.length) ? (
                        <p className="font-mono text-[10px] text-[var(--snt-text-muted)]">
                          {[
                            pol.allowedEnvironments?.length
                              ? `env=${pol.allowedEnvironments.join('|')}`
                              : null,
                            pol.allowedIpPrefixes?.length
                              ? `ip=${pol.allowedIpPrefixes.join(',')}`
                              : null,
                            pol.requiredPermissions?.length
                              ? `perm=${pol.requiredPermissions.join(',')}`
                              : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      ) : null}
                      <div className="flex items-center justify-between pt-1 gap-2">
                        <span className="font-mono text-[11px] text-[var(--snt-text-muted)]">
                          {pol.allowedHoursUtc || '24/7'} ·{' '}
                          {pol.maxCostPerCallUsd > 0 ? `$${pol.maxCostPerCallUsd.toFixed(2)}` : 'No cap'}
                        </span>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => openEditPolicyModal(pol)}
                            className={`${SNT_BTN_SECONDARY} !px-2.5 !py-1`}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => handleTogglePolicyClick(pol)}
                            className={`${SNT_BTN_SECONDARY} !px-2.5 !py-1`}
                          >
                            {pol.enabled ? 'Disable' : 'Enable'}
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Desktop table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[var(--snt-border)] text-[var(--snt-text-muted)] bg-[var(--snt-bg-table-head)]">
                      <th className="py-3 px-4 font-medium">Policy &amp; Version</th>
                      <th className="py-3 px-4 font-medium">Scope</th>
                      <th className="py-3 px-4 font-medium">Category &amp; Patterns</th>
                      <th className="py-3 px-4 font-medium">UTC Window</th>
                      <th className="py-3 px-4 font-medium">Effect</th>
                      <th className="py-3 px-4 font-medium text-right">Max Cost / Call</th>
                      <th className="py-3 px-4 font-medium">State</th>
                      <th className="py-3 px-4 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--snt-border)]">
                    {workspace.policies.map((pol) => {
                      const targetAgent =
                        pol.targetAgentId === 'all'
                          ? 'All Organization Agents'
                          : workspace.agents.find((a) => a.id === pol.targetAgentId)?.name ||
                            pol.targetAgentId;
                      return (
                        <tr key={pol.id} className="hover:bg-[var(--snt-bg-hover)]">
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-2">
                              <p className="font-medium text-[var(--snt-text-primary)]">{pol.name}</p>
                              <span className="font-mono text-[10px] text-[var(--snt-text-muted)]">
                                v{pol.version ?? 1}
                              </span>
                            </div>
                            {pol.description && (
                              <p className="text-[11px] text-[var(--snt-text-muted)] mt-0.5">
                                {pol.description}
                              </p>
                            )}
                          </td>
                          <td className="py-3 px-4 text-[var(--snt-text-secondary)]">{targetAgent}</td>
                          <td className="py-3 px-4 font-mono text-[var(--snt-text-primary)] space-y-0.5">
                            <p>{pol.actionCategory}</p>
                            <p className="text-[10px] text-[var(--snt-text-muted)]">
                              tool={pol.toolPattern || '*'} · res={pol.resourcePattern || '*'}
                            </p>
                            {(pol.allowedEnvironments?.length ||
                              pol.allowedIpPrefixes?.length ||
                              pol.requiredPermissions?.length) ? (
                              <p className="text-[10px] text-[var(--snt-text-secondary)]">
                                {[
                                  pol.allowedEnvironments?.length
                                    ? `env=${pol.allowedEnvironments.join('|')}`
                                    : null,
                                  pol.allowedIpPrefixes?.length
                                    ? `ip=${pol.allowedIpPrefixes.join(',')}`
                                    : null,
                                  pol.requiredPermissions?.length
                                    ? `perm=${pol.requiredPermissions.join(',')}`
                                    : null,
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </p>
                            ) : null}
                          </td>
                          <td className="py-3 px-4 font-mono text-[11px] text-[var(--snt-text-secondary)]">
                            {pol.allowedHoursUtc || '24/7'}
                          </td>
                          <td className="py-3 px-4">
                            <span
                              className={`font-mono font-medium ${
                                pol.effect === 'deny'
                                  ? 'text-[var(--snt-crit-text)]'
                                  : pol.effect === 'require_approval'
                                    ? 'text-[var(--snt-warn-text)]'
                                    : 'text-[var(--snt-ok-text)]'
                              }`}
                            >
                              {pol.effect}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-[var(--snt-text-secondary)]">
                            {pol.maxCostPerCallUsd > 0 ? `$${pol.maxCostPerCallUsd.toFixed(2)}` : 'No cap'}
                          </td>
                          <td className="py-3 px-4">
                            <span
                              className={`font-mono text-xs ${
                                pol.enabled
                                  ? 'text-[var(--snt-ok-text)]'
                                  : 'text-[var(--snt-text-muted)]'
                              }`}
                            >
                              {pol.enabled ? 'Active' : 'Disabled'}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => openEditPolicyModal(pol)}
                                className={`${SNT_BTN_SECONDARY} !px-2.5 !py-1.5`}
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                onClick={() => handleTogglePolicyClick(pol)}
                                className={`${SNT_BTN_SECONDARY} !px-2.5 !py-1.5`}
                              >
                                {pol.enabled ? 'Disable' : 'Enable'}
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </SurfacePanel>
      )}

      {tab === 'simulator' && (
        <SurfacePanel
          title="Policy Simulator (Dry-Run Enforcement Check)"
          description="Evaluate how active rules, glob patterns, and behavioral baselines classify a hypothetical call without persisting events."
        >
          <div className="space-y-4">
            <form onSubmit={handleRunSimulation} className="grid grid-cols-1 md:grid-cols-6 gap-3 items-end">
              <div>
                <label className="block text-[11px] text-[var(--snt-text-secondary)] mb-1">
                  Agent
                </label>
                <select
                  value={simAgentId || workspace.agents[0]?.id || ''}
                  onChange={(e) => setSimAgentId(e.target.value)}
                  className={`${SNT_SELECT_CLASS} w-full`}
                >
                  {workspace.agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-[var(--snt-text-secondary)] mb-1">
                  Category
                </label>
                <select
                  value={simCategory}
                  onChange={(e) => setSimCategory(e.target.value as ActionCategory)}
                  className={`${SNT_SELECT_CLASS} w-full`}
                >
                  {CATEGORIES.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-[var(--snt-text-secondary)] mb-1">
                  Tool Name
                </label>
                <input
                  type="text"
                  value={simToolName}
                  onChange={(e) => setSimToolName(e.target.value)}
                  className={`${SNT_INPUT_CLASS} font-mono`}
                />
              </div>
              <div>
                <label className="block text-[11px] text-[var(--snt-text-secondary)] mb-1">
                  Target Resource
                </label>
                <input
                  type="text"
                  value={simResource}
                  onChange={(e) => setSimResource(e.target.value)}
                  className={`${SNT_INPUT_CLASS} font-mono`}
                />
              </div>
              <div>
                <label className="block text-[11px] text-[var(--snt-text-secondary)] mb-1">
                  Est. Cost (USD)
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={simCost}
                  onChange={(e) => setSimCost(e.target.value)}
                  className={`${SNT_INPUT_CLASS} font-mono`}
                />
              </div>
              <button type="submit" disabled={simRunning} className={SNT_BTN_PRIMARY}>
                <Play className="w-3.5 h-3.5" />
                <span>{simRunning ? 'Simulating...' : 'Run Dry-Run'}</span>
              </button>
            </form>

            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <div className="md:col-span-2">
                <input
                  type="text"
                  value={simSummary}
                  onChange={(e) => setSimSummary(e.target.value)}
                  placeholder="Simulated payload summary (sensitive credentials auto-redacted)"
                  aria-label="Simulated payload summary"
                  className={SNT_INPUT_CLASS}
                />
              </div>
              <input
                type="text"
                value={simSourceIp}
                onChange={(e) => setSimSourceIp(e.target.value)}
                placeholder="Optional Source IP (e.g. 10.0.4.12)"
                aria-label="Simulated source IP"
                className={`${SNT_INPUT_CLASS} font-mono`}
              />
              <input
                type="text"
                value={simPermissions}
                onChange={(e) => setSimPermissions(e.target.value)}
                placeholder="Optional Permissions (comma-sep)"
                aria-label="Simulated requested permissions"
                className={`${SNT_INPUT_CLASS} font-mono`}
              />
            </div>

            {simResult && (
              <div className="border-t border-[var(--snt-border)] pt-4 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 flex-wrap">
                    <span className="text-[var(--snt-text-secondary)]">Predicted Outcome:</span>
                    <span
                      className={`font-mono font-semibold ${
                        simResult.governance.decision === 'blocked'
                          ? 'text-[var(--snt-crit-text)]'
                          : simResult.governance.decision === 'pending_approval'
                            ? 'text-[var(--snt-warn-text)]'
                            : 'text-[var(--snt-ok-text)]'
                      }`}
                    >
                      {simResult.governance.decision.toUpperCase()}
                    </span>
                    <span className="font-mono text-[var(--snt-text-secondary)]">
                      Risk: {simResult.risk.riskScore}/100 ({simResult.risk.riskLevel})
                    </span>
                  </div>
                  <span className="font-mono text-[var(--snt-text-primary)]">
                    Matched: {simResult.explainability.whichPolicyTriggered}
                  </span>
                </div>
                <p className="text-[var(--snt-text-primary)]">{simResult.governance.enforcementReason}</p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-[var(--snt-border)] text-[11px]">
                  <div>
                    <p className="font-semibold text-[var(--snt-text-secondary)] mb-1">
                      Risk &amp; Behavioral Signals
                    </p>
                    <ul className="space-y-1 text-[var(--snt-text-primary)] list-disc list-inside">
                      {simResult.risk.reasons.map((r) => (
                        <li key={r}>{r}</li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <p className="font-semibold text-[var(--snt-text-secondary)] mb-1">
                      Evaluation Trace ({simResult.governance.trace?.candidatePolicies.length ?? 0} candidates)
                    </p>
                    <div className="space-y-1 font-mono">
                      {(simResult.governance.trace?.candidatePolicies ?? []).map((c) => (
                        <p
                          key={c.policyId}
                          className={
                            c.matched ? 'text-[var(--snt-ok-text)]' : 'text-[var(--snt-text-muted)]'
                          }
                        >
                          [{c.matched ? 'MATCH' : 'SKIP'}] {c.policyName} v{c.version} ({c.effect})
                          {c.skipReason ? ` — ${c.skipReason}` : ''}
                        </p>
                      ))}
                      {(simResult.governance.trace?.candidatePolicies.length ?? 0) === 0 && (
                        <p className="text-[var(--snt-text-muted)]">
                          No category-matching policy rules evaluated.
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </SurfacePanel>
      )}

      {tab === 'guardrails' && (
        <div className="space-y-5 max-w-3xl">
          <SurfacePanel>
            <div className="flex items-start gap-3 text-xs">
              <ShieldCheck className="w-5 h-5 text-[var(--snt-text-primary)] shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-[var(--snt-text-primary)]">
                  Mandatory Zero-Trust Critical Risk Gate (Always Active)
                </h3>
                <p className="text-[var(--snt-text-secondary)] leading-relaxed">
                  Regardless of permissive rules, any event scored CRITICAL (&ge; 80/100) is held for human approval, and requests from PAUSED, BLOCKED, REVOKED, or OFFLINE agents fail closed with HTTP 403.
                </p>
              </div>
            </div>
          </SurfacePanel>

          <SurfacePanel
            title="Tenant Thresholds & Expiration Windows"
            description="Canonical organization-wide security guardrails synced directly to the gateway."
          >
            <form onSubmit={handleSaveOrgGuardrails} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs text-[var(--snt-text-secondary)] mb-1.5">
                    Approval Expiration Window (min)
                  </label>
                  <input
                    type="number"
                    min={5}
                    max={1440}
                    value={ttlMinutes}
                    onChange={(e) => setTtlMinutes(e.target.value)}
                    className={`${SNT_INPUT_CLASS} font-mono`}
                  />
                </div>
                <div>
                  <label className="block text-xs text-[var(--snt-text-secondary)] mb-1.5">
                    Rate Limit (events / min / agent)
                  </label>
                  <input
                    type="number"
                    min={5}
                    max={5000}
                    value={rateLimit}
                    onChange={(e) => setRateLimit(e.target.value)}
                    className={`${SNT_INPUT_CLASS} font-mono`}
                  />
                </div>
                <div>
                  <label className="block text-xs text-[var(--snt-text-secondary)] mb-1.5">
                    Monthly Estimated Spend Cap (USD)
                  </label>
                  <input
                    type="number"
                    min={50}
                    value={budgetUsd}
                    onChange={(e) => setBudgetUsd(e.target.value)}
                    className={`${SNT_INPUT_CLASS} font-mono`}
                  />
                </div>
                <div>
                  <label className="block text-xs text-[var(--snt-text-secondary)] mb-1.5">
                    Auto-Block Risk Threshold (50–100)
                  </label>
                  <input
                    type="number"
                    min={50}
                    max={100}
                    value={autoBlockThreshold}
                    onChange={(e) => setAutoBlockThreshold(e.target.value)}
                    className={`${SNT_INPUT_CLASS} font-mono`}
                  />
                </div>
              </div>

              {orgNotice && <InlineNotice tone="success">{orgNotice}</InlineNotice>}

              <button type="submit" disabled={savingOrg} className={SNT_BTN_PRIMARY}>
                {savingOrg ? 'Saving Guardrails...' : 'Save Organization Guardrails'}
              </button>
            </form>
          </SurfacePanel>
        </div>
      )}

      {showCreate && (
        <div
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label={editingPolicy ? 'Edit Permission Policy' : 'Create Permission Policy'}
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setEditingPolicy(null);
              setShowCreate(false);
            }
          }}
        >
          <div className="bg-[var(--snt-bg-surface)] border border-[var(--snt-border-strong)] rounded-md max-w-lg w-full max-h-[90vh] overflow-y-auto p-6">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <Lock className="w-4 h-4 text-[var(--snt-text-primary)]" />
                <div>
                  <h3 className="font-display text-base font-semibold text-[var(--snt-text-primary)]">
                    {editingPolicy ? 'Edit Permission Policy' : 'Create Permission Policy'}
                  </h3>
                  {editingPolicy && (
                    <p className="font-mono text-[10px] text-[var(--snt-text-muted)]">
                      Current v{editingPolicy.version ?? 1} → saves as v{(editingPolicy.version ?? 1) + 1}
                    </p>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingPolicy(null);
                  setShowCreate(false);
                }}
                aria-label="Close modal"
                className="p-1 text-[var(--snt-text-muted)] hover:text-[var(--snt-text-primary)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {policyFormError && (
              <div className="mb-3">
                <InlineNotice tone="error">{policyFormError}</InlineNotice>
              </div>
            )}

            <form onSubmit={handleCreate} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-[var(--snt-text-secondary)] mb-1.5">
                  Policy Name
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Gate External Webhook Exports"
                  className={SNT_INPUT_CLASS}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[var(--snt-text-secondary)] mb-1.5">
                    Target Agent
                  </label>
                  <select
                    value={targetAgentId}
                    onChange={(e) => setTargetAgentId(e.target.value)}
                    className={`${SNT_SELECT_CLASS} w-full`}
                  >
                    <option value="all">All Organization Agents</option>
                    {workspace.agents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[var(--snt-text-secondary)] mb-1.5">
                    Action Category
                  </label>
                  <select
                    value={actionCategory}
                    onChange={(e) => setActionCategory(e.target.value as ActionCategory)}
                    className={`${SNT_SELECT_CLASS} w-full`}
                  >
                    {CATEGORIES.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[var(--snt-text-secondary)] mb-1.5">
                    Enforcement Effect
                  </label>
                  <select
                    value={effect}
                    onChange={(e) => setEffect(e.target.value as PolicyEffect)}
                    className={`${SNT_SELECT_CLASS} w-full`}
                  >
                    {EFFECTS.map((ef) => (
                      <option key={ef.value} value={ef.value}>
                        {ef.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[var(--snt-text-secondary)] mb-1.5">
                    Max Cost / Call (USD, 0 = none)
                  </label>
                  <input
                    type="number"
                    step="0.05"
                    min="0"
                    value={maxCostPerCallUsd}
                    onChange={(e) => setMaxCostPerCallUsd(e.target.value)}
                    className={`${SNT_INPUT_CLASS} font-mono`}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[var(--snt-text-secondary)] mb-1.5">
                    Resource Glob Pattern
                  </label>
                  <input
                    type="text"
                    value={resourcePattern}
                    onChange={(e) => setResourcePattern(e.target.value)}
                    placeholder="* or prod/*"
                    className={`${SNT_INPUT_CLASS} font-mono`}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--snt-text-secondary)] mb-1.5">
                    Tool Glob Pattern
                  </label>
                  <input
                    type="text"
                    value={toolPattern}
                    onChange={(e) => setToolPattern(e.target.value)}
                    placeholder="* or stripe.*"
                    className={`${SNT_INPUT_CLASS} font-mono`}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--snt-text-secondary)] mb-1.5">
                    Allowed UTC Window
                  </label>
                  <input
                    type="text"
                    value={allowedHoursUtc}
                    onChange={(e) => setAllowedHoursUtc(e.target.value)}
                    placeholder="24/7 or 08:00-18:00"
                    className={`${SNT_INPUT_CLASS} font-mono`}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[var(--snt-text-secondary)] mb-1.5">
                    Allowed Source IP Prefixes (optional)
                  </label>
                  <input
                    type="text"
                    value={allowedIpPrefixes}
                    onChange={(e) => setAllowedIpPrefixes(e.target.value)}
                    placeholder="e.g. 10.0., 192.168.1.*"
                    className={`${SNT_INPUT_CLASS} font-mono`}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--snt-text-secondary)] mb-1.5">
                    Required Agent Permissions (optional)
                  </label>
                  <input
                    type="text"
                    value={requiredPermissions}
                    onChange={(e) => setRequiredPermissions(e.target.value)}
                    placeholder="e.g. treasury:transfer"
                    className={`${SNT_INPUT_CLASS} font-mono`}
                  />
                </div>
              </div>

              <div>
                <span className="block text-xs font-medium text-[var(--snt-text-secondary)] mb-1.5">
                  Environment Restriction (leave unchecked for all)
                </span>
                <div className="flex flex-wrap gap-2">
                  {(['production', 'staging', 'sandbox'] as AgentEnvironment[]).map((env) => {
                    const checked = allowedEnvironments.includes(env);
                    return (
                      <label
                        key={env}
                        className={`inline-flex items-center gap-2 px-2.5 py-1.5 rounded-sm border font-mono text-[11px] cursor-pointer ${
                          checked
                            ? 'bg-[var(--snt-bg-elevated)] border-[var(--snt-text-primary)] text-[var(--snt-text-primary)]'
                            : 'bg-[var(--snt-bg-inset)] border-[var(--snt-border)] text-[var(--snt-text-muted)]'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setAllowedEnvironments((prev) =>
                              e.target.checked
                                ? Array.from(new Set([...prev, env]))
                                : prev.filter((item) => item !== env)
                            )
                          }
                          className="rounded border-[var(--snt-border-strong)]"
                        />
                        <span>{env}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--snt-text-secondary)] mb-1.5">
                  Rationale / Governance Description
                </label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Describe why this boundary exists"
                  className={SNT_INPUT_CLASS}
                />
              </div>

              <div className="flex justify-end gap-3 pt-2 border-t border-[var(--snt-border)]">
                <button
                  type="button"
                  onClick={() => {
                    setEditingPolicy(null);
                    setShowCreate(false);
                  }}
                  className={SNT_BTN_SECONDARY}
                >
                  Cancel
                </button>
                <button type="submit" disabled={saving} className={SNT_BTN_PRIMARY}>
                  {saving
                    ? editingPolicy
                      ? 'Saving New Version...'
                      : 'Saving Policy...'
                    : editingPolicy
                      ? `Save Policy v${(editingPolicy.version ?? 1) + 1}`
                      : 'Save Policy'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmActionDialog
        open={Boolean(confirmDisablePolicy)}
        title="Disable Permission Policy"
        description={`Disabling "${confirmDisablePolicy?.name ?? ''}" removes this rule from live authorization decisions and increments its version.`}
        targetLabel={
          confirmDisablePolicy
            ? `${confirmDisablePolicy.actionCategory} · ${confirmDisablePolicy.effect}`
            : undefined
        }
        consequence="Any in-flight executions created under older policy versions will trigger POLICY_DRIFT_REAUTH_REQUIRED (409) at /start."
        severity="warning"
        confirmLabel="Disable Policy"
        onCancel={() => setConfirmDisablePolicy(null)}
        onConfirm={async () => {
          if (!confirmDisablePolicy) return;
          const target = confirmDisablePolicy;
          setConfirmDisablePolicy(null);
          await applyTogglePolicy(target);
        }}
      />
    </div>
  );
}
