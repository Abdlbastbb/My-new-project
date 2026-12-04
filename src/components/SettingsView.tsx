import { useEffect, useState, type FormEvent } from 'react';
import {
  Building2,
  CreditCard,
  Download,
  LogOut,
  RotateCcw,
  ShieldCheck,
  UserCheck,
  UserPlus,
} from 'lucide-react';
import type { NavSectionId } from '../lib/navigation';
import type { MemberRole } from '../lib/sentinelEngine';
import { useSentinel } from '../lib/sentinelStore';
import { PageHeader, SegmentedTabs, SurfacePanel } from './SentinelPrimitives';

type OrgTab = 'org' | 'session';
type TeamTab = 'directory' | 'rbac';

function resolveOrgTab(hint?: string): OrgTab {
  return hint === 'session' ? 'session' : 'org';
}

function resolveTeamTab(hint?: string): TeamTab {
  if (hint === 'rbac') return 'rbac';
  return 'directory';
}

const RBAC_MATRIX: Array<{
  capability: string;
  admin: string;
  operator: string;
  viewer: string;
}> = [
  {
    capability: 'Emergency Kill Switch & Fleet Containment',
    admin: 'Allowed',
    operator: 'Allowed',
    viewer: 'Denied (403)',
  },
  {
    capability: 'Approve / Reject High-Risk Executions',
    admin: 'Allowed',
    operator: 'Allowed',
    viewer: 'Denied (403)',
  },
  {
    capability: 'Manage Policies & Least-Privilege Agent Scopes',
    admin: 'Allowed',
    operator: 'Allowed',
    viewer: 'Denied (403)',
  },
  {
    capability: 'Rotate Agent API Keys & Manage Webhooks',
    admin: 'Allowed',
    operator: 'Denied (403)',
    viewer: 'Denied (403)',
  },
  {
    capability: 'Organization Settings, Retention & RBAC Assignments',
    admin: 'Allowed',
    operator: 'Denied (403)',
    viewer: 'Denied (403)',
  },
  {
    capability: 'Audit Trail, Evidence Inspection & Compliance Exports',
    admin: 'Allowed',
    operator: 'Allowed',
    viewer: 'Allowed (Read-only)',
  },
];

export function SettingsView({
  section,
  initialTab,
  onNavigate,
}: {
  section: 'organization-settings' | 'team-members';
  initialTab?: string;
  onNavigate?: (target: NavSectionId, subTab?: string) => void;
}) {
  const {
    mode,
    user,
    userRole,
    workspace,
    updateOrganizationSettings,
    addOrgMember,
    updateOrgMemberRole,
    exportOrganizationBundle,
    resetDemoMode,
    logout,
  } = useSentinel();

  const [orgTab, setOrgTab] = useState<OrgTab>(() => resolveOrgTab(initialTab));
  const [teamTab, setTeamTab] = useState<TeamTab>(() => resolveTeamTab(initialTab));

  const [orgName, setOrgName] = useState(workspace?.organization.name || '');
  const [monthlyBudgetUsd, setMonthlyBudgetUsd] = useState(
    String(workspace?.organization.monthlyBudgetUsd ?? 2500)
  );
  const [rateLimitPerMinute, setRateLimitPerMinute] = useState(
    String(workspace?.organization.rateLimitPerMinute ?? 60)
  );
  const [approvalTtlMinutes, setApprovalTtlMinutes] = useState(
    String(workspace?.organization.approvalTtlMinutes ?? 60)
  );
  const [retentionDays, setRetentionDays] = useState(
    String(workspace?.organization.retentionDays ?? 90)
  );
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newRole, setNewRole] = useState<MemberRole>('operator');
  const [addingMember, setAddingMember] = useState(false);

  useEffect(() => {
    setOrgTab(resolveOrgTab(initialTab));
    setTeamTab(resolveTeamTab(initialTab));
  }, [initialTab]);

  if (!workspace) return null;

  const handleSaveOrg = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSavedMsg(null);
    try {
      await updateOrganizationSettings({
        name: orgName.trim() || workspace.organization.name,
        monthlyBudgetUsd: Math.max(50, Number(monthlyBudgetUsd) || 1000),
        rateLimitPerMinute: Math.max(5, Math.min(5000, Number(rateLimitPerMinute) || 60)),
        approvalTtlMinutes: Math.max(5, Math.min(1440, Number(approvalTtlMinutes) || 60)),
        retentionDays: Math.max(1, Math.min(3650, Number(retentionDays) || 90)),
      });
      setSavedMsg('Organization configuration saved and synced.');
    } finally {
      setSaving(false);
    }
  };

  const handleDownloadOrgArchive = () => {
    const json = exportOrganizationBundle();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sentinel-org-archive-${workspace.organization.slug}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleAddMember = async (e: FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newEmail.trim()) return;
    setAddingMember(true);
    try {
      await addOrgMember({ displayName: newName, email: newEmail, role: newRole });
      setNewName('');
      setNewEmail('');
    } finally {
      setAddingMember(false);
    }
  };

  if (section === 'team-members') {
    return (
      <div className="space-y-6">
        <PageHeader
          eyebrow="Organization Settings"
          title="Team Directory & RBAC Enforcement Matrix"
          description="Unified operator roster, inline least-privilege role management, and server-verified permission boundaries."
        />

        <SegmentedTabs
          tabs={[
            { id: 'directory', label: 'Team & Role Assignments', count: workspace.members.length },
            { id: 'rbac', label: 'RBAC Enforcement Matrix', count: RBAC_MATRIX.length },
          ]}
          value={teamTab}
          onChange={setTeamTab}
          ariaLabel="Team and RBAC tabs"
        />

        {teamTab === 'directory' && (
          <div className="space-y-6">
            <SurfacePanel title="Invite or Add Organization Operator">
              <form
                onSubmit={handleAddMember}
                className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end"
              >
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Full Name</label>
                  <input
                    type="text"
                    required
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="e.g. Jordan Taylor"
                    className="w-full px-3 py-2 text-xs bg-[#070B14] border border-slate-800 rounded-md text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Work Email</label>
                  <input
                    type="email"
                    required
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    placeholder="jordan@company.io"
                    className="w-full px-3 py-2 text-xs bg-[#070B14] border border-slate-800 rounded-md text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Assigned Role</label>
                  <select
                    value={newRole}
                    onChange={(e) => setNewRole(e.target.value as MemberRole)}
                    className="w-full px-3 py-2 text-xs bg-[#070B14] border border-slate-800 rounded-md text-slate-100"
                  >
                    <option value="admin">admin</option>
                    <option value="operator">operator</option>
                    <option value="viewer">viewer</option>
                  </select>
                </div>
                <button
                  type="submit"
                  disabled={addingMember}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-md"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>{addingMember ? 'Adding...' : 'Add Member'}</span>
                </button>
              </form>
            </SurfacePanel>

            <SurfacePanel
              title={`Authorized Operators (${workspace.members.length})`}
              description="Role changes take effect immediately and are recorded in the hash-chained audit trail."
              padded={false}
            >
              <div className="md:hidden divide-y divide-slate-800/70">
                {workspace.members.map((m) => (
                  <div key={m.uid} className="p-4 space-y-2.5 text-xs">
                    <div>
                      <p className="font-medium text-slate-100">{m.displayName}</p>
                      <p className="font-mono text-[11px] text-slate-400">{m.email}</p>
                    </div>
                    <select
                      value={m.role}
                      onChange={(e) => updateOrgMemberRole(m.uid, e.target.value as MemberRole)}
                      aria-label={`Change role for ${m.displayName}`}
                      className="w-full px-2.5 py-1.5 text-xs bg-[#070B14] border border-slate-800 rounded-md text-slate-200"
                    >
                      <option value="admin">admin — Full control plane + credentials</option>
                      <option value="operator">operator — Approvals &amp; kill switch</option>
                      <option value="viewer">viewer — Read-only audit &amp; analytics</option>
                    </select>
                  </div>
                ))}
              </div>

              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400 bg-[#0A0F1D]">
                      <th className="py-3 px-4 font-medium">Name</th>
                      <th className="py-3 px-4 font-medium">Email</th>
                      <th className="py-3 px-4 font-medium">Assigned Role</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {workspace.members.map((m) => (
                      <tr key={m.uid}>
                        <td className="py-3 px-4 font-medium text-slate-100">{m.displayName}</td>
                        <td className="py-3 px-4 font-mono text-slate-300">{m.email}</td>
                        <td className="py-3 px-4">
                          <select
                            value={m.role}
                            onChange={(e) => updateOrgMemberRole(m.uid, e.target.value as MemberRole)}
                            aria-label={`Change role for ${m.displayName}`}
                            className="px-2.5 py-1.5 text-xs bg-[#070B14] border border-slate-800 rounded-md text-slate-200"
                          >
                            <option value="admin">admin — Full control plane + credentials</option>
                            <option value="operator">operator — Approvals &amp; kill switch</option>
                            <option value="viewer">viewer — Read-only audit &amp; analytics</option>
                          </select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </SurfacePanel>
          </div>
        )}

        {teamTab === 'rbac' && (
          <SurfacePanel
            title="Server-Enforced RBAC Capability Matrix"
            description="Authorization checks are verified server-side per tenant membership before state mutations or key issuance."
            padded={false}
          >
            <div className="md:hidden divide-y divide-slate-800/70">
              {RBAC_MATRIX.map((row) => (
                <div key={row.capability} className="p-4 space-y-2 text-xs">
                  <p className="font-medium text-slate-100">{row.capability}</p>
                  <div className="grid grid-cols-3 gap-2 text-[11px] font-mono">
                    <div>
                      <span className="text-slate-500 block">admin</span>
                      <span className="text-emerald-400">{row.admin}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">operator</span>
                      <span className={row.operator.startsWith('Allowed') ? 'text-emerald-400' : 'text-red-400'}>
                        {row.operator}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">viewer</span>
                      <span className={row.viewer.startsWith('Allowed') ? 'text-cyan-300' : 'text-red-400'}>
                        {row.viewer}
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400 bg-[#0A0F1D]">
                    <th className="py-3 px-4 font-medium">Control Plane Capability</th>
                    <th className="py-3 px-4 font-medium">admin</th>
                    <th className="py-3 px-4 font-medium">operator</th>
                    <th className="py-3 px-4 font-medium">viewer</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {RBAC_MATRIX.map((row) => (
                    <tr key={row.capability}>
                      <td className="py-3 px-4 text-slate-200">{row.capability}</td>
                      <td className="py-3 px-4 font-mono text-emerald-400">{row.admin}</td>
                      <td
                        className={`py-3 px-4 font-mono ${
                          row.operator.startsWith('Allowed') ? 'text-emerald-400' : 'text-red-400'
                        }`}
                      >
                        {row.operator}
                      </td>
                      <td
                        className={`py-3 px-4 font-mono ${
                          row.viewer.startsWith('Allowed') ? 'text-cyan-300' : 'text-red-400'
                        }`}
                      >
                        {row.viewer}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </SurfacePanel>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Organization & Settings"
        title="Organization Governance, Privacy & Session"
        description="Configure tenant guardrails, retention windows, data minimization exports, and verify your authenticated session context."
      />

      <SegmentedTabs
        tabs={[
          { id: 'org', label: 'Organization & Data Privacy' },
          { id: 'session', label: 'Account & Session Security' },
        ]}
        value={orgTab}
        onChange={setOrgTab}
        ariaLabel="Organization and session settings"
      />

      {orgTab === 'session' && (
        <div className="max-w-2xl">
          <SurfacePanel
            title="Authenticated Principal & Tenant Isolation Context"
            headerRight={<UserCheck className="w-4 h-4 text-blue-400" />}
          >
            <div className="space-y-4">
              <div>
                <p className="text-sm font-semibold text-white">
                  {mode === 'demo' ? 'Demo Security Admin' : user?.displayName || 'Administrator'}
                </p>
                <p className="text-xs font-mono text-slate-400 mt-0.5">
                  {mode === 'demo' ? 'secops@northstar-demo.io' : user?.email || 'Authenticated User'}
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 border-t border-slate-800/80 text-xs">
                <div>
                  <span className="text-slate-500">Auth Mode</span>
                  <p className="font-mono text-slate-200 mt-0.5 uppercase">{mode}</p>
                </div>
                <div>
                  <span className="text-slate-500">Organization Role</span>
                  <p className="font-mono text-cyan-300 mt-0.5 uppercase">{userRole}</p>
                </div>
                <div className="sm:col-span-2">
                  <span className="text-slate-500">Principal / User ID</span>
                  <p className="font-mono text-slate-300 mt-0.5 break-all">
                    {mode === 'demo' ? 'demo_admin_uid' : user?.uid || 'unknown'}
                  </p>
                </div>
              </div>

              <div className="pt-2">
                <button
                  type="button"
                  onClick={logout}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium bg-red-600/20 hover:bg-red-600/30 border border-red-500/40 text-red-300 rounded-md"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>{mode === 'demo' ? 'Exit Demo Mode' : 'Sign Out'}</span>
                </button>
              </div>
            </div>
          </SurfacePanel>
        </div>
      )}

      {orgTab === 'org' && (
        <div className="space-y-6 max-w-4xl">
          <SurfacePanel
            title="Organization Governance Configuration"
            headerRight={<Building2 className="w-4 h-4 text-blue-400" />}
          >
            <form onSubmit={handleSaveOrg} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Organization Name
                  </label>
                  <input
                    type="text"
                    value={orgName}
                    onChange={(e) => setOrgName(e.target.value)}
                    className="w-full px-3 py-2 text-xs bg-[#070B14] border border-slate-800 rounded-md text-slate-100 focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Tenant Identifier
                  </label>
                  <input
                    type="text"
                    readOnly
                    value={workspace.organization.id}
                    className="w-full px-3 py-2 text-xs font-mono bg-[#070B14] border border-slate-800 rounded-md text-slate-400"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Monthly Estimated Spend Cap (USD)
                  </label>
                  <input
                    type="number"
                    min="50"
                    value={monthlyBudgetUsd}
                    onChange={(e) => setMonthlyBudgetUsd(e.target.value)}
                    className="w-full px-3 py-2 text-xs bg-[#070B14] border border-slate-800 rounded-md text-slate-100 focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Ingestion Rate Limit (Events / Min / Agent)
                  </label>
                  <input
                    type="number"
                    min="5"
                    max="5000"
                    value={rateLimitPerMinute}
                    onChange={(e) => setRateLimitPerMinute(e.target.value)}
                    className="w-full px-3 py-2 text-xs bg-[#070B14] border border-slate-800 rounded-md text-slate-100 focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Default Approval TTL (Minutes)
                  </label>
                  <input
                    type="number"
                    min="5"
                    max="1440"
                    value={approvalTtlMinutes}
                    onChange={(e) => setApprovalTtlMinutes(e.target.value)}
                    className="w-full px-3 py-2 text-xs bg-[#070B14] border border-slate-800 rounded-md text-slate-100 focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Data Retention Window (Days, 1–3650)
                  </label>
                  <input
                    type="number"
                    min="1"
                    max="3650"
                    value={retentionDays}
                    onChange={(e) => setRetentionDays(e.target.value)}
                    className="w-full px-3 py-2 text-xs bg-[#070B14] border border-slate-800 rounded-md text-slate-100 focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Active SaaS Plan Tier
                  </label>
                  <div className="flex items-center justify-between gap-2 px-3 py-2 text-xs font-mono bg-[#070B14] border border-slate-800 rounded-md text-cyan-300">
                    <span className="inline-flex items-center gap-2">
                      <CreditCard className="w-3.5 h-3.5" />
                      <span>{workspace.organization.plan}</span>
                    </span>
                    {onNavigate && (
                      <button
                        type="button"
                        onClick={() => onNavigate('billing-overview')}
                        className="font-sans text-blue-400 hover:text-blue-300 font-medium"
                      >
                        Manage Billing
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {savedMsg && <p className="text-xs text-emerald-400">{savedMsg}</p>}

              <div className="pt-2">
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-md transition-colors"
                >
                  {saving ? 'Saving Settings...' : 'Save Settings'}
                </button>
              </div>
            </form>
          </SurfacePanel>

          <SurfacePanel
            title="Data Privacy & Minimization Controls"
            headerRight={
              <button
                type="button"
                onClick={handleDownloadOrgArchive}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-100 rounded-md"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export Organization Archive (JSON)</span>
              </button>
            }
          >
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs text-slate-300">
              <div className="space-y-1.5">
                <p className="font-mono text-cyan-300 font-medium flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Collected &amp; Redacted Telemetry</span>
                </p>
                <p className="text-slate-400 leading-relaxed">
                  Tool names, target resource identifiers, token counts, cost estimates, and redacted summaries (API keys, private keys, tokens, SSNs, and card PANs are automatically stripped server-side).
                </p>
              </div>
              <div className="space-y-1.5">
                <p className="font-mono text-cyan-300 font-medium">
                  Excluded Data &amp; Retention Export
                </p>
                <p className="text-slate-400 leading-relaxed">
                  Full LLM prompt/completion bodies are not collected by the SDK. Organization JSON exports omit agent key hashes and honor the configured {retentionDays}-day window.
                </p>
              </div>
            </div>
          </SurfacePanel>

          {mode === 'demo' && (
            <SurfacePanel title="Reset Demo Sandbox State">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <p className="text-xs text-slate-400">
                  Restores seed agents, policies, alerts, and approval workflows inside the sandbox workspace.
                </p>
                <button
                  type="button"
                  onClick={resetDemoMode}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-md"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reset Sandbox</span>
                </button>
              </div>
            </SurfacePanel>
          )}
        </div>
      )}
    </div>
  );
}
