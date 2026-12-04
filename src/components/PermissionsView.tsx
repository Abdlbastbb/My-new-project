import { useEffect, useState, type FormEvent } from 'react';
import { Lock, Play, Plus, ShieldCheck } from 'lucide-react';
import {
  summarizePolicyToggleImpact,
  validateUtcWindowSpec,
  type ActionCategory,
  type PolicyEffect,
  type PolicyRecord,
  type PolicySimulationResult,
} from '../lib/sentinelEngine';
import { useSentinel } from '../lib/sentinelStore';
import {
  EmptyState,
  MetricTile,
  PageHeader,
  SegmentedTabs,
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
    togglePolicy,
    simulatePolicy,
    updateOrganizationSettings,
  } = useSentinel();

  const [tab, setTab] = useState<PolicyTab>(
    initialTab === 'simulator' || initialTab === 'guardrails' ? initialTab : 'policies'
  );
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState('');
  const [targetAgentId, setTargetAgentId] = useState('all');
  const [actionCategory, setActionCategory] = useState<ActionCategory>('data_export');
  const [effect, setEffect] = useState<PolicyEffect>('require_approval');
  const [maxCostPerCallUsd, setMaxCostPerCallUsd] = useState('1.50');
  const [resourcePattern, setResourcePattern] = useState('*');
  const [toolPattern, setToolPattern] = useState('*');
  const [allowedHoursUtc, setAllowedHoursUtc] = useState('24/7');
  const [description, setDescription] = useState('');
  const [policyFormError, setPolicyFormError] = useState<string | null>(null);
  const [driftBanner, setDriftBanner] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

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
  const [simRunning, setSimRunning] = useState(false);
  const [simResult, setSimResult] = useState<PolicySimulationResult | null>(null);

  useEffect(() => {
    if (initialTab === 'simulator' || initialTab === 'guardrails' || initialTab === 'policies') {
      setTab(initialTab);
    }
  }, [initialTab]);

  if (!workspace) return null;

  const activePolicies = workspace.policies.filter((p) => p.enabled).length;
  const denyPolicies = workspace.policies.filter((p) => p.enabled && p.effect === 'deny').length;
  const gatedPolicies = workspace.policies.filter(
    (p) => p.enabled && p.effect === 'require_approval'
  ).length;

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
    setSaving(true);
    try {
      await createPolicy({
        name,
        targetAgentId,
        actionCategory,
        effect,
        maxCostPerCallUsd: Number(maxCostPerCallUsd) || 0,
        resourcePattern: resourcePattern.trim() || '*',
        toolPattern: toolPattern.trim() || '*',
        allowedHoursUtc: allowedHoursUtc.trim() || '24/7',
        description,
      });
      setName('');
      setDescription('');
      setResourcePattern('*');
      setToolPattern('*');
      setAllowedHoursUtc('24/7');
      setShowCreate(false);
    } finally {
      setSaving(false);
    }
  };

  const handleTogglePolicy = async (pol: PolicyRecord) => {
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
      const result = await simulatePolicy({
        agentId: simAgentId || workspace.agents[0]?.id || '',
        actionCategory: simCategory,
        toolName: simToolName,
        targetResource: simResource,
        payloadSummary: simSummary,
        estimatedCostUsd: Math.max(0, Number(simCost) || 0),
      });
      setSimResult(result);
    } finally {
      setSimRunning(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Policy & Governance"
        title="Permission Policies, Dry-Run Simulator & Guardrails"
        description="Deterministic rules evaluated server-side before execution, dry-run validation, and tenant-wide zero-trust bounds."
        actions={
          <button
            type="button"
            onClick={() => {
              setPolicyFormError(null);
              setShowCreate(true);
            }}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-md transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>Create Policy</span>
          </button>
        }
      />

      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricTile label="Active Rules" value={activePolicies} tone="emerald" />
        <MetricTile label="Deny Rules" value={denyPolicies} tone="red" />
        <MetricTile label="Approval Gates" value={gatedPolicies} tone="amber" />
        <MetricTile
          label="Auto-Block Score"
          value={`≥ ${workspace.organization.autoBlockThreshold ?? 95}/100`}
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
        <div
          role="status"
          className="bg-amber-950/35 border border-amber-700/50 rounded-md px-4 py-2.5 flex items-center justify-between gap-3 text-xs text-amber-200"
        >
          <span>{driftBanner}</span>
          <button
            type="button"
            onClick={() => setDriftBanner(null)}
            className="text-amber-300 hover:text-white font-medium shrink-0"
          >
            Dismiss
          </button>
        </div>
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
              <div className="md:hidden divide-y divide-slate-800/70">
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
                          <p className="font-medium text-slate-100">
                            {pol.name}{' '}
                            <span className="font-mono text-[10px] text-slate-500">
                              v{pol.version ?? 1}
                            </span>
                          </p>
                          <p className="text-[11px] text-slate-400">{targetAgent}</p>
                        </div>
                        <span
                          className={`font-mono font-medium ${
                            pol.effect === 'deny'
                              ? 'text-red-400'
                              : pol.effect === 'require_approval'
                                ? 'text-amber-300'
                                : 'text-emerald-400'
                          }`}
                        >
                          {pol.effect}
                        </span>
                      </div>
                      <p className="font-mono text-[11px] text-slate-300">
                        {pol.actionCategory} · tool={pol.toolPattern || '*'} · res=
                        {pol.resourcePattern || '*'}
                      </p>
                      <div className="flex items-center justify-between pt-1">
                        <span className="font-mono text-[11px] text-slate-400">
                          {pol.allowedHoursUtc || '24/7'} ·{' '}
                          {pol.maxCostPerCallUsd > 0 ? `$${pol.maxCostPerCallUsd.toFixed(2)}` : 'No cap'}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleTogglePolicy(pol)}
                          className="px-2.5 py-1 text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 rounded"
                        >
                          {pol.enabled ? 'Disable' : 'Enable'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Desktop table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400 bg-[#0A0F1D]">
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
                  <tbody className="divide-y divide-slate-800/70">
                    {workspace.policies.map((pol) => {
                      const targetAgent =
                        pol.targetAgentId === 'all'
                          ? 'All Organization Agents'
                          : workspace.agents.find((a) => a.id === pol.targetAgentId)?.name ||
                            pol.targetAgentId;
                      return (
                        <tr key={pol.id} className="hover:bg-slate-800/20">
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-2">
                              <p className="font-medium text-slate-100">{pol.name}</p>
                              <span className="font-mono text-[10px] text-slate-500">
                                v{pol.version ?? 1}
                              </span>
                            </div>
                            {pol.description && (
                              <p className="text-[11px] text-slate-500 mt-0.5">{pol.description}</p>
                            )}
                          </td>
                          <td className="py-3 px-4 text-slate-300">{targetAgent}</td>
                          <td className="py-3 px-4 font-mono text-slate-300 space-y-0.5">
                            <p>{pol.actionCategory}</p>
                            <p className="text-[10px] text-slate-500">
                              tool={pol.toolPattern || '*'} · res={pol.resourcePattern || '*'}
                            </p>
                          </td>
                          <td className="py-3 px-4 font-mono text-[11px] text-slate-400">
                            {pol.allowedHoursUtc || '24/7'}
                          </td>
                          <td className="py-3 px-4">
                            <span
                              className={`font-mono font-medium ${
                                pol.effect === 'deny'
                                  ? 'text-red-400'
                                  : pol.effect === 'require_approval'
                                    ? 'text-amber-300'
                                    : 'text-emerald-400'
                              }`}
                            >
                              {pol.effect}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-300">
                            {pol.maxCostPerCallUsd > 0 ? `$${pol.maxCostPerCallUsd.toFixed(2)}` : 'No cap'}
                          </td>
                          <td className="py-3 px-4">
                            <span
                              className={`font-mono text-xs ${
                                pol.enabled ? 'text-emerald-400' : 'text-slate-500'
                              }`}
                            >
                              {pol.enabled ? 'Active' : 'Disabled'}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right">
                            <button
                              type="button"
                              onClick={() => handleTogglePolicy(pol)}
                              className="px-2.5 py-1.5 text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-md"
                            >
                              {pol.enabled ? 'Disable' : 'Enable'}
                            </button>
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
                <label className="block text-[11px] text-slate-400 mb-1">Agent</label>
                <select
                  value={simAgentId || workspace.agents[0]?.id || ''}
                  onChange={(e) => setSimAgentId(e.target.value)}
                  className="w-full px-2.5 py-2 text-xs bg-[#070B14] border border-slate-800 rounded-md text-slate-100"
                >
                  {workspace.agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Category</label>
                <select
                  value={simCategory}
                  onChange={(e) => setSimCategory(e.target.value as ActionCategory)}
                  className="w-full px-2.5 py-2 text-xs bg-[#070B14] border border-slate-800 rounded-md text-slate-100"
                >
                  {CATEGORIES.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Tool Name</label>
                <input
                  type="text"
                  value={simToolName}
                  onChange={(e) => setSimToolName(e.target.value)}
                  className="w-full px-2.5 py-2 text-xs font-mono bg-[#070B14] border border-slate-800 rounded-md text-slate-100"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Target Resource</label>
                <input
                  type="text"
                  value={simResource}
                  onChange={(e) => setSimResource(e.target.value)}
                  className="w-full px-2.5 py-2 text-xs font-mono bg-[#070B14] border border-slate-800 rounded-md text-slate-100"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Est. Cost (USD)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={simCost}
                  onChange={(e) => setSimCost(e.target.value)}
                  className="w-full px-2.5 py-2 text-xs font-mono bg-[#070B14] border border-slate-800 rounded-md text-slate-100"
                />
              </div>
              <button
                type="submit"
                disabled={simRunning}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-md"
              >
                <Play className="w-3.5 h-3.5" />
                <span>{simRunning ? 'Simulating...' : 'Run Dry-Run'}</span>
              </button>
            </form>

            <input
              type="text"
              value={simSummary}
              onChange={(e) => setSimSummary(e.target.value)}
              placeholder="Simulated payload summary (sensitive credentials auto-redacted)"
              aria-label="Simulated payload summary"
              className="w-full px-3 py-2 text-xs bg-[#070B14] border border-slate-800 rounded-md text-slate-200"
            />

            {simResult && (
              <div className="border-t border-slate-800/80 pt-4 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 flex-wrap">
                    <span className="text-slate-400">Predicted Outcome:</span>
                    <span
                      className={`font-mono font-semibold ${
                        simResult.governance.decision === 'blocked'
                          ? 'text-red-400'
                          : simResult.governance.decision === 'pending_approval'
                            ? 'text-amber-300'
                            : 'text-emerald-400'
                      }`}
                    >
                      {simResult.governance.decision.toUpperCase()}
                    </span>
                    <span className="font-mono text-slate-400">
                      Risk: {simResult.risk.riskScore}/100 ({simResult.risk.riskLevel})
                    </span>
                  </div>
                  <span className="font-mono text-cyan-300">
                    Matched: {simResult.explainability.whichPolicyTriggered}
                  </span>
                </div>
                <p className="text-slate-300">{simResult.governance.enforcementReason}</p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-800/60 text-[11px]">
                  <div>
                    <p className="font-semibold text-slate-400 mb-1">Risk &amp; Behavioral Signals</p>
                    <ul className="space-y-1 text-slate-300 list-disc list-inside">
                      {simResult.risk.reasons.map((r) => (
                        <li key={r}>{r}</li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <p className="font-semibold text-slate-400 mb-1">
                      Evaluation Trace ({simResult.governance.trace?.candidatePolicies.length ?? 0} candidates)
                    </p>
                    <div className="space-y-1 font-mono">
                      {(simResult.governance.trace?.candidatePolicies ?? []).map((c) => (
                        <p key={c.policyId} className={c.matched ? 'text-emerald-400' : 'text-slate-500'}>
                          [{c.matched ? 'MATCH' : 'SKIP'}] {c.policyName} v{c.version} ({c.effect})
                          {c.skipReason ? ` — ${c.skipReason}` : ''}
                        </p>
                      ))}
                      {(simResult.governance.trace?.candidatePolicies.length ?? 0) === 0 && (
                        <p className="text-slate-500">No category-matching policy rules evaluated.</p>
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
              <ShieldCheck className="w-5 h-5 text-blue-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-slate-100">
                  Mandatory Zero-Trust Critical Risk Gate (Always Active)
                </h3>
                <p className="text-slate-400 leading-relaxed">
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
                  <label className="block text-xs text-slate-300 mb-1.5">
                    Approval Expiration Window (min)
                  </label>
                  <input
                    type="number"
                    min={5}
                    max={1440}
                    value={ttlMinutes}
                    onChange={(e) => setTtlMinutes(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono bg-[#070B14] border border-slate-800 rounded-md text-slate-100 focus:outline-none focus:border-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-300 mb-1.5">
                    Rate Limit (events / min / agent)
                  </label>
                  <input
                    type="number"
                    min={5}
                    max={5000}
                    value={rateLimit}
                    onChange={(e) => setRateLimit(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono bg-[#070B14] border border-slate-800 rounded-md text-slate-100 focus:outline-none focus:border-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-300 mb-1.5">
                    Monthly Estimated Spend Cap (USD)
                  </label>
                  <input
                    type="number"
                    min={50}
                    value={budgetUsd}
                    onChange={(e) => setBudgetUsd(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono bg-[#070B14] border border-slate-800 rounded-md text-slate-100 focus:outline-none focus:border-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-300 mb-1.5">
                    Auto-Block Risk Threshold (50–100)
                  </label>
                  <input
                    type="number"
                    min={50}
                    max={100}
                    value={autoBlockThreshold}
                    onChange={(e) => setAutoBlockThreshold(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono bg-[#070B14] border border-slate-800 rounded-md text-slate-100 focus:outline-none focus:border-blue-500"
                  />
                </div>
              </div>

              {orgNotice && <p className="text-xs text-emerald-400">{orgNotice}</p>}

              <button
                type="submit"
                disabled={savingOrg}
                className="px-4 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-md transition-colors"
              >
                {savingOrg ? 'Saving Guardrails...' : 'Save Organization Guardrails'}
              </button>
            </form>
          </SurfacePanel>
        </div>
      )}

      {showCreate && (
        <div
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Create Permission Policy"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowCreate(false);
          }}
        >
          <div className="bg-[#0D1322] border border-slate-700 rounded-lg max-w-lg w-full max-h-[90vh] overflow-y-auto p-6">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <Lock className="w-4 h-4 text-blue-400" />
                <h3 className="font-display text-base font-semibold text-white">
                  Create Permission Policy
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="text-xs text-slate-400 hover:text-white"
              >
                Close
              </button>
            </div>

            {policyFormError && (
              <p
                role="alert"
                className="mb-3 text-xs text-red-300 bg-red-950/50 border border-red-800/60 rounded p-2.5"
              >
                {policyFormError}
              </p>
            )}

            <form onSubmit={handleCreate} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Policy Name
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Gate External Webhook Exports"
                  className="w-full px-3 py-2 text-xs bg-[#070B14] border border-slate-800 rounded-md text-slate-100 focus:outline-none focus:border-blue-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Target Agent
                  </label>
                  <select
                    value={targetAgentId}
                    onChange={(e) => setTargetAgentId(e.target.value)}
                    className="w-full px-3 py-2 text-xs bg-[#070B14] border border-slate-800 rounded-md text-slate-100 focus:outline-none focus:border-blue-500"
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
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Action Category
                  </label>
                  <select
                    value={actionCategory}
                    onChange={(e) => setActionCategory(e.target.value as ActionCategory)}
                    className="w-full px-3 py-2 text-xs bg-[#070B14] border border-slate-800 rounded-md text-slate-100 focus:outline-none focus:border-blue-500"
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
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Enforcement Effect
                  </label>
                  <select
                    value={effect}
                    onChange={(e) => setEffect(e.target.value as PolicyEffect)}
                    className="w-full px-3 py-2 text-xs bg-[#070B14] border border-slate-800 rounded-md text-slate-100 focus:outline-none focus:border-blue-500"
                  >
                    {EFFECTS.map((ef) => (
                      <option key={ef.value} value={ef.value}>
                        {ef.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Max Cost / Call (USD, 0 = none)
                  </label>
                  <input
                    type="number"
                    step="0.05"
                    min="0"
                    value={maxCostPerCallUsd}
                    onChange={(e) => setMaxCostPerCallUsd(e.target.value)}
                    className="w-full px-3 py-2 text-xs bg-[#070B14] border border-slate-800 rounded-md text-slate-100 focus:outline-none focus:border-blue-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Resource Glob Pattern
                  </label>
                  <input
                    type="text"
                    value={resourcePattern}
                    onChange={(e) => setResourcePattern(e.target.value)}
                    placeholder="* or prod/*"
                    className="w-full px-3 py-2 text-xs font-mono bg-[#070B14] border border-slate-800 rounded-md text-slate-100 focus:outline-none focus:border-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Tool Glob Pattern
                  </label>
                  <input
                    type="text"
                    value={toolPattern}
                    onChange={(e) => setToolPattern(e.target.value)}
                    placeholder="* or stripe.*"
                    className="w-full px-3 py-2 text-xs font-mono bg-[#070B14] border border-slate-800 rounded-md text-slate-100 focus:outline-none focus:border-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Allowed UTC Window
                  </label>
                  <input
                    type="text"
                    value={allowedHoursUtc}
                    onChange={(e) => setAllowedHoursUtc(e.target.value)}
                    placeholder="24/7 or 08:00-18:00"
                    className="w-full px-3 py-2 text-xs font-mono bg-[#070B14] border border-slate-800 rounded-md text-slate-100 focus:outline-none focus:border-blue-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Rationale / Governance Description
                </label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Describe why this boundary exists"
                  className="w-full px-3 py-2 text-xs bg-[#070B14] border border-slate-800 rounded-md text-slate-100 focus:outline-none focus:border-blue-500"
                />
              </div>

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-300 hover:text-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-md"
                >
                  {saving ? 'Saving Policy...' : 'Save Policy'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
