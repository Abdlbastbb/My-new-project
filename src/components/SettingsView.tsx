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
import {
  CopyableCode,
  InlineNotice,
  PageHeader,
  SNT_BTN_CRITICAL,
  SNT_BTN_PRIMARY,
  SNT_BTN_SECONDARY,
  SNT_INPUT_CLASS,
  SNT_SELECT_CLASS,
  SegmentedTabs,
  SurfacePanel,
} from './SentinelPrimitives';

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
    billingStatus,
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

  useEffect(() => {
    if (!workspace?.organization) return;
    setOrgName(workspace.organization.name || '');
    setMonthlyBudgetUsd(String(workspace.organization.monthlyBudgetUsd ?? 2500));
    setRateLimitPerMinute(String(workspace.organization.rateLimitPerMinute ?? 60));
    setApprovalTtlMinutes(String(workspace.organization.approvalTtlMinutes ?? 60));
    setRetentionDays(String(workspace.organization.retentionDays ?? 90));
  }, [
    workspace?.organization?.id,
    workspace?.organization?.name,
    workspace?.organization?.monthlyBudgetUsd,
    workspace?.organization?.rateLimitPerMinute,
    workspace?.organization?.approvalTtlMinutes,
    workspace?.organization?.retentionDays,
  ]);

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
            <SurfacePanel
              title="Invite or Add Organization Operator"
              description="Adds a workspace RBAC operator record to the tenant directory. External Google accounts require UID-matched membership for Firestore session access."
            >
              <form
                onSubmit={handleAddMember}
                className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end"
              >
                <div>
                  <label className="block text-[11px] text-[var(--snt-text-secondary)] mb-1">
                    Full Name
                  </label>
                  <input
                    type="text"
                    required
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="e.g. Jordan Taylor"
                    className={SNT_INPUT_CLASS}
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[var(--snt-text-secondary)] mb-1">
                    Work Email
                  </label>
                  <input
                    type="email"
                    required
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    placeholder="jordan@company.io"
                    className={SNT_INPUT_CLASS}
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[var(--snt-text-secondary)] mb-1">
                    Assigned Role
                  </label>
                  <select
                    value={newRole}
                    onChange={(e) => setNewRole(e.target.value as MemberRole)}
                    className={`${SNT_SELECT_CLASS} w-full`}
                  >
                    <option value="admin">admin</option>
                    <option value="operator">operator</option>
                    <option value="viewer">viewer</option>
                  </select>
                </div>
                <button type="submit" disabled={addingMember} className={SNT_BTN_PRIMARY}>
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
              <div className="md:hidden divide-y divide-[var(--snt-border)]">
                {workspace.members.map((m) => (
                  <div key={m.uid} className="p-4 space-y-2.5 text-xs">
                    <div>
                      <p className="font-medium text-[var(--snt-text-primary)]">
                        {m.displayName}
                      </p>
                      <p className="font-mono text-[11px] text-[var(--snt-text-muted)]">
                        {m.email}
                      </p>
                    </div>
                    <select
                      value={m.role}
                      onChange={(e) => updateOrgMemberRole(m.uid, e.target.value as MemberRole)}
                      aria-label={`Change role for ${m.displayName}`}
                      className={`${SNT_SELECT_CLASS} w-full`}
                    >
                      <option value="admin">admin — Full control plane + credentials</option>
                      <option value="operator">operator — Approvals &amp; kill switch</option>
                      <option value="viewer">viewer — Read-only audit &amp; analytics</option>
                    </select>
                  </div>
                ))}
              </div>

              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-[var(--snt-border)] text-[11px] text-[var(--snt-text-muted)] bg-[var(--snt-bg-table-head)]">
                      <th className="py-3 px-4 font-medium">Name</th>
                      <th className="py-3 px-4 font-medium">Email</th>
                      <th className="py-3 px-4 font-medium">Assigned Role</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--snt-border)]">
                    {workspace.members.map((m) => (
                      <tr key={m.uid} className="hover:bg-[var(--snt-bg-hover)]">
                        <td className="py-3 px-4 font-medium text-[var(--snt-text-primary)]">
                          {m.displayName}
                        </td>
                        <td className="py-3 px-4 font-mono text-[var(--snt-text-secondary)]">
                          {m.email}
                        </td>
                        <td className="py-3 px-4">
                          <select
                            value={m.role}
                            onChange={(e) =>
                              updateOrgMemberRole(m.uid, e.target.value as MemberRole)
                            }
                            aria-label={`Change role for ${m.displayName}`}
                            className={SNT_SELECT_CLASS}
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
            <div className="md:hidden divide-y divide-[var(--snt-border)]">
              {RBAC_MATRIX.map((row) => (
                <div key={row.capability} className="p-4 space-y-2 text-xs">
                  <p className="font-medium text-[var(--snt-text-primary)]">{row.capability}</p>
                  <div className="grid grid-cols-3 gap-2 text-[11px] font-mono">
                    <div>
                      <span className="text-[var(--snt-text-muted)] block">admin</span>
                      <span className="text-[var(--snt-ok-text)]">{row.admin}</span>
                    </div>
                    <div>
                      <span className="text-[var(--snt-text-muted)] block">operator</span>
                      <span
                        className={
                          row.operator.startsWith('Allowed')
                            ? 'text-[var(--snt-ok-text)]'
                            : 'text-[var(--snt-crit-text)]'
                        }
                      >
                        {row.operator}
                      </span>
                    </div>
                    <div>
                      <span className="text-[var(--snt-text-muted)] block">viewer</span>
                      <span
                        className={
                          row.viewer.startsWith('Allowed')
                            ? 'text-[var(--snt-text-primary)]'
                            : 'text-[var(--snt-crit-text)]'
                        }
                      >
                        {row.viewer}
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[var(--snt-border)] text-[11px] text-[var(--snt-text-muted)] bg-[var(--snt-bg-table-head)]">
                    <th className="py-3 px-4 font-medium">Control Plane Capability</th>
                    <th className="py-3 px-4 font-medium">admin</th>
                    <th className="py-3 px-4 font-medium">operator</th>
                    <th className="py-3 px-4 font-medium">viewer</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--snt-border)]">
                  {RBAC_MATRIX.map((row) => (
                    <tr key={row.capability} className="hover:bg-[var(--snt-bg-hover)]">
                      <td className="py-3 px-4 text-[var(--snt-text-primary)]">
                        {row.capability}
                      </td>
                      <td className="py-3 px-4 font-mono text-[var(--snt-ok-text)]">{row.admin}</td>
                      <td
                        className={`py-3 px-4 font-mono ${
                          row.operator.startsWith('Allowed')
                            ? 'text-[var(--snt-ok-text)]'
                            : 'text-[var(--snt-crit-text)]'
                        }`}
                      >
                        {row.operator}
                      </td>
                      <td
                        className={`py-3 px-4 font-mono ${
                          row.viewer.startsWith('Allowed')
                            ? 'text-[var(--snt-text-primary)]'
                            : 'text-[var(--snt-crit-text)]'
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
            headerRight={
              <UserCheck className="w-4 h-4 text-[var(--snt-text-muted)]" aria-hidden="true" />
            }
          >
            <div className="space-y-4">
              <div>
                <p className="text-sm font-semibold text-[var(--snt-text-primary)]">
                  {mode === 'demo' ? 'Demo Security Admin' : user?.displayName || 'Administrator'}
                </p>
                <p className="text-xs font-mono text-[var(--snt-text-muted)] mt-0.5">
                  {mode === 'demo'
                    ? 'secops@northstar-demo.io'
                    : user?.email || 'Authenticated User'}
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 border-t border-[var(--snt-border)] text-xs">
                <div>
                  <span className="text-[var(--snt-text-muted)]">Auth Mode</span>
                  <p className="font-mono text-[var(--snt-text-primary)] mt-0.5 uppercase">
                    {mode}
                  </p>
                </div>
                <div>
                  <span className="text-[var(--snt-text-muted)]">Organization Role</span>
                  <p className="font-mono text-[var(--snt-text-primary)] mt-0.5 uppercase">
                    {userRole}
                  </p>
                </div>
                <div className="sm:col-span-2 space-y-1">
                  <span className="text-[var(--snt-text-muted)] block">Principal / User ID</span>
                  <CopyableCode
                    value={mode === 'demo' ? 'demo_admin_uid' : user?.uid || 'unknown'}
                    label="Copy principal user ID"
                  />
                </div>
              </div>

              <div className="pt-2">
                <button type="button" onClick={logout} className={SNT_BTN_CRITICAL}>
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
            headerRight={
              <Building2 className="w-4 h-4 text-[var(--snt-text-muted)]" aria-hidden="true" />
            }
          >
            <form onSubmit={handleSaveOrg} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-[var(--snt-text-secondary)] mb-1.5">
                    Organization Name
                  </label>
                  <input
                    type="text"
                    value={orgName}
                    onChange={(e) => setOrgName(e.target.value)}
                    className={SNT_INPUT_CLASS}
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[var(--snt-text-secondary)] mb-1.5">
                    Tenant Identifier
                  </label>
                  <div className="px-3 py-2 text-xs font-mono bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-md flex items-center justify-between">
                    <CopyableCode value={workspace.organization.id} label="Copy tenant identifier" />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[var(--snt-text-secondary)] mb-1.5">
                    Monthly Estimated Spend Cap (USD)
                  </label>
                  <input
                    type="number"
                    min="50"
                    value={monthlyBudgetUsd}
                    onChange={(e) => setMonthlyBudgetUsd(e.target.value)}
                    className={SNT_INPUT_CLASS}
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[var(--snt-text-secondary)] mb-1.5">
                    Ingestion Rate Limit (Events / Min / Agent)
                  </label>
                  <input
                    type="number"
                    min="5"
                    max="5000"
                    value={rateLimitPerMinute}
                    onChange={(e) => setRateLimitPerMinute(e.target.value)}
                    className={SNT_INPUT_CLASS}
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[var(--snt-text-secondary)] mb-1.5">
                    Default Approval TTL (Minutes)
                  </label>
                  <input
                    type="number"
                    min="5"
                    max="1440"
                    value={approvalTtlMinutes}
                    onChange={(e) => setApprovalTtlMinutes(e.target.value)}
                    className={SNT_INPUT_CLASS}
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[var(--snt-text-secondary)] mb-1.5">
                    Data Retention Window (Days, 1–3650)
                  </label>
                  <input
                    type="number"
                    min="1"
                    max="3650"
                    value={retentionDays}
                    onChange={(e) => setRetentionDays(e.target.value)}
                    className={SNT_INPUT_CLASS}
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[var(--snt-text-secondary)] mb-1.5">
                    Active SaaS Plan Tier
                  </label>
                  <div className="flex items-center justify-between gap-2 px-3 py-2 text-xs font-mono bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-md text-[var(--snt-text-primary)]">
                    <span className="inline-flex items-center gap-2">
                      <CreditCard className="w-3.5 h-3.5 text-[var(--snt-text-muted)]" />
                      <span>
                        {billingStatus?.subscription &&
                        (billingStatus.subscription.status === 'active' ||
                          billingStatus.subscription.status === 'trialing')
                          ? billingStatus.subscription.planId
                          : 'No Active Paid Plan'}
                      </span>
                    </span>
                    {onNavigate && (
                      <button
                        type="button"
                        onClick={() => onNavigate('billing-overview')}
                        className="font-sans text-[var(--snt-text-primary)] underline underline-offset-2 font-medium cursor-pointer"
                      >
                        Manage Billing
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {savedMsg && (
                <InlineNotice tone="success" onDismiss={() => setSavedMsg(null)}>
                  {savedMsg}
                </InlineNotice>
              )}

              <div className="pt-2">
                <button type="submit" disabled={saving} className={SNT_BTN_PRIMARY}>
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
                className={SNT_BTN_SECONDARY}
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export Organization Archive (JSON)</span>
              </button>
            }
          >
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs text-[var(--snt-text-secondary)]">
              <div className="space-y-1.5">
                <p className="font-mono text-[var(--snt-text-primary)] font-medium flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-[var(--snt-ok-text)]" />
                  <span>Collected &amp; Redacted Telemetry</span>
                </p>
                <p className="leading-relaxed">
                  Tool names, target resource identifiers, token counts, cost estimates, and redacted
                  summaries (API keys, private keys, tokens, SSNs, and card PANs are automatically
                  stripped server-side).
                </p>
              </div>
              <div className="space-y-1.5">
                <p className="font-mono text-[var(--snt-text-primary)] font-medium">
                  Excluded Data &amp; Retention Export
                </p>
                <p className="leading-relaxed">
                  Full LLM prompt/completion bodies are not collected by the SDK. Organization JSON
                  exports omit agent key hashes and honor the configured {retentionDays}-day window.
                </p>
              </div>
            </div>
          </SurfacePanel>

          <SurfacePanel
            title="Support, Security Disclosure & Diagnostics"
            description="Operator escalation metadata and sanitized diagnostic export for technical troubleshooting."
          >
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs text-[var(--snt-text-secondary)]">
              <div className="space-y-1.5">
                <p className="font-mono text-[var(--snt-text-primary)] font-medium">
                  Security Disclosure &amp; Incident Escalation
                </p>
                <p className="leading-relaxed">
                  Configure your organization security contact (e.g.{' '}
                  <code className="font-mono text-[var(--snt-text-primary)]">
                    /.well-known/security.txt
                  </code>
                  ) and signed Slack/PagerDuty alerting webhooks under Developer Platform → Webhook Endpoints before production rollout.
                </p>
              </div>
              <div className="space-y-2">
                <p className="font-mono text-[var(--snt-text-primary)] font-medium">
                  Diagnostic &amp; Audit Handoff Bundle
                </p>
                <p className="leading-relaxed">
                  Includes redacted events, policy versions, execution outcomes, and hash-chained audit records without agent secrets or plaintext API keys.
                </p>
                {onNavigate && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => onNavigate('developer-docs')}
                      className={SNT_BTN_SECONDARY}
                    >
                      Open Developer Onboarding
                    </button>
                    <button
                      type="button"
                      onClick={() => onNavigate('api-credentials', 'webhooks')}
                      className={SNT_BTN_SECONDARY}
                    >
                      Configure Alert Webhooks
                    </button>
                  </div>
                )}
              </div>
            </div>
          </SurfacePanel>

          {mode === 'demo' && (
            <SurfacePanel title="Reset Demo Sandbox State">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <p className="text-xs text-[var(--snt-text-secondary)]">
                  Restores seed agents, policies, alerts, and approval workflows inside the sandbox
                  workspace.
                </p>
                <button type="button" onClick={resetDemoMode} className={SNT_BTN_SECONDARY}>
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
