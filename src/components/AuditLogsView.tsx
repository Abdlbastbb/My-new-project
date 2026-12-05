import { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FileCheck2,
  FileText,
  Search,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import {
  exportAuditLogsCsv,
  exportAuditPdf,
  exportCostPdf,
  exportCostReportCsv,
} from '../lib/reportExport';
import {
  summarizeCostsByAgent,
  type ChainVerificationResult,
  type RiskLevel,
} from '../lib/sentinelEngine';
import { useSentinel, type AuditAnchorStatusSnapshot } from '../lib/sentinelStore';
import {
  CopyableCode,
  EmptyState,
  MetricTile,
  PageHeader,
  SNT_BTN_PRIMARY,
  SNT_BTN_SECONDARY,
  SNT_INPUT_CLASS,
  SNT_SELECT_CLASS,
  SegmentedTabs,
  SurfacePanel,
} from './SentinelPrimitives';
import { RiskLevelLabel } from './StatusText';

type AuditTab = 'explorer' | 'reports';

function resolveAuditTab(hint?: string): AuditTab {
  return hint === 'reports' ? 'reports' : 'explorer';
}

export function AuditLogsView({ initialTab }: { initialTab?: string }) {
  const { workspace, verifyAuditIntegrity, refreshInfrastructureStatus } = useSentinel();
  const [activeTab, setActiveTab] = useState<AuditTab>(() => resolveAuditTab(initialTab));
  const [search, setSearch] = useState('');
  const [targetFilter, setTargetFilter] = useState('all');
  const [severityFilter, setSeverityFilter] = useState<'all' | RiskLevel>('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [verification, setVerification] = useState<ChainVerificationResult | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [anchorStatus, setAnchorStatus] = useState<AuditAnchorStatusSnapshot | null>(null);

  useEffect(() => {
    setActiveTab(resolveAuditTab(initialTab));
  }, [initialTab]);

  useEffect(() => {
    refreshInfrastructureStatus()
      .then((res) => {
        if (res?.auditAnchorStatus) setAnchorStatus(res.auditAnchorStatus);
      })
      .catch(() => {});
  }, [refreshInfrastructureStatus]);

  const filteredLogs = useMemo(() => {
    if (!workspace) return [];
    const fromMs = fromDate ? Date.parse(`${fromDate}T00:00:00Z`) : null;
    const toMs = toDate ? Date.parse(`${toDate}T23:59:59Z`) : null;
    return workspace.auditLogs.filter((log) => {
      if (targetFilter !== 'all' && log.targetType !== targetFilter) return false;
      if (severityFilter !== 'all' && log.severity !== severityFilter) return false;
      if (fromMs && log.createdAtMs < fromMs) return false;
      if (toMs && log.createdAtMs > toMs) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        return (
          log.action.toLowerCase().includes(q) ||
          log.actorEmail.toLowerCase().includes(q) ||
          log.summary.toLowerCase().includes(q) ||
          log.targetId.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [workspace, search, targetFilter, severityFilter, fromDate, toDate]);

  const costSummaries = useMemo(() => {
    if (!workspace) return [];
    return summarizeCostsByAgent(workspace.agents, workspace.events);
  }, [workspace]);

  if (!workspace) return null;

  const activeAgents = workspace.agents.filter((a) => a.status === 'ACTIVE').length;
  const blockedAgents = workspace.agents.filter(
    (a) => a.status === 'BLOCKED' || a.status === 'PAUSED' || a.status === 'REVOKED'
  ).length;
  const openAlerts = workspace.alerts.filter((a) => a.status !== 'resolved').length;
  const pendingApprovals = workspace.approvals.filter((a) => a.status === 'pending').length;
  const highSeverityLogs = workspace.auditLogs.filter(
    (l) => l.severity === 'CRITICAL' || l.severity === 'HIGH' || l.targetType === 'emergency'
  );

  const handleAuditCsv = () => exportAuditLogsCsv(workspace.organization.slug, filteredLogs);
  const handleAuditPdf = () =>
    exportAuditPdf({
      orgName: workspace.organization.name,
      orgSlug: workspace.organization.slug,
      logs: filteredLogs,
      activeAgents,
      blockedAgents,
      openAlerts,
      pendingApprovals,
    });

  const handleVerifyChain = async () => {
    setVerifying(true);
    try {
      const result = await verifyAuditIntegrity();
      setVerification(result);
    } finally {
      setVerifying(false);
    }
  };

  const handleExportVerificationReport = () => {
    if (!verification) return;
    const report = {
      organizationId: workspace.organization.id,
      organizationName: workspace.organization.name,
      storageModel:
        'SHA-256 tamper-evident hash chain (Firestore document storage; external WORM object-lock archival not enabled by default)',
      verification,
    };
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sentinel-audit-verification-${workspace.organization.slug}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Audit & Intelligence"
        title="Audit Explorer & Compliance Reports"
        description="Tamper-evident SHA-256 hash-chained governance log with cryptographic verification and formula-safe CSV/PDF compliance exports."
        actions={
          <>
            <button
              type="button"
              disabled={verifying}
              onClick={handleVerifyChain}
              className={SNT_BTN_SECONDARY}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>{verifying ? 'Verifying...' : 'Verify Hash Chain'}</span>
            </button>
            <button type="button" onClick={handleAuditCsv} className={SNT_BTN_SECONDARY}>
              <Download className="w-3.5 h-3.5" />
              <span>Export CSV</span>
            </button>
            <button type="button" onClick={handleAuditPdf} className={SNT_BTN_PRIMARY}>
              <FileText className="w-3.5 h-3.5" />
              <span>Export PDF</span>
            </button>
          </>
        }
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricTile
          label="Audit Records"
          value={workspace.auditLogs.length}
          hint="SHA-256 chained"
        />
        <MetricTile
          label="High / Critical Events"
          value={highSeverityLogs.length}
          tone={highSeverityLogs.length > 0 ? 'warning' : 'default'}
          hint="Security & emergency actions"
        />
        <MetricTile
          label="Active Agents"
          value={activeAgents}
          hint={`${openAlerts} open alert(s)`}
        />
        <MetricTile
          label="Restricted Fleet"
          value={blockedAgents}
          tone={blockedAgents > 0 ? 'critical' : 'default'}
          hint="Paused, blocked, or revoked"
        />
      </div>

      {verification && (
        <div
          role={verification.valid ? 'status' : 'alert'}
          className={`rounded-md border p-4 space-y-2 text-xs ${
            verification.valid
              ? 'bg-[var(--snt-ok-bg)] border-[var(--snt-ok-border)] text-[var(--snt-ok-text)]'
              : 'bg-[var(--snt-crit-bg)] border-[var(--snt-crit-border)] text-[var(--snt-crit-text)]'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 font-semibold">
              {verification.valid ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
              ) : (
                <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
              )}
              <span>
                {verification.valid
                  ? `Hash Chain Verified: ${verification.validLinks}/${verification.checkedCount} links cryptographically intact`
                  : `Integrity Mismatch Detected: ${verification.brokenLinks.length} broken link(s) across ${verification.checkedCount} records`}
              </span>
            </div>
            <button
              type="button"
              onClick={handleExportVerificationReport}
              className={`${SNT_BTN_SECONDARY} !py-1.5`}
            >
              Export Verification Report (JSON)
            </button>
          </div>
          <p className="font-mono text-[11px] text-[var(--snt-text-secondary)]">
            Genesis: {verification.genesisHash.slice(0, 16)}… · Head:{' '}
            {verification.headHash ? `${verification.headHash.slice(0, 16)}…` : '—'} · Anchor:{' '}
            {anchorStatus?.anchorType || 'local_hmac_hash_chain'} (immutableWORM=
            {String(anchorStatus?.immutableWormBacked ?? false)})
          </p>
          {anchorStatus?.limitationNote && (
            <p className="text-[11px] text-[var(--snt-text-muted)]">
              {anchorStatus.limitationNote}
            </p>
          )}
          {verification.brokenLinks.length > 0 && (
            <ul className="font-mono text-[11px] text-[var(--snt-crit-text)] list-disc list-inside">
              {verification.brokenLinks.map((b) => (
                <li key={b.logId}>
                  #{b.index} ({b.logId}): {b.reason}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <SegmentedTabs
        tabs={[
          { id: 'explorer', label: 'Audit Explorer & Integrity', count: filteredLogs.length },
          { id: 'reports', label: 'Compliance Reports & Export Center', count: 3 },
        ]}
        value={activeTab}
        onChange={setActiveTab}
        ariaLabel="Audit and Compliance sections"
      />

      {activeTab === 'explorer' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-6 gap-3">
            <div className="relative md:col-span-2">
              <Search className="w-3.5 h-3.5 text-[var(--snt-text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search actor, action, target ID, or summary..."
                className={`${SNT_INPUT_CLASS} pl-9`}
              />
            </div>
            <select
              value={targetFilter}
              onChange={(e) => setTargetFilter(e.target.value)}
              aria-label="Filter by target domain"
              className={SNT_SELECT_CLASS}
            >
              <option value="all">All Domains</option>
              <option value="agent">Agent Operations</option>
              <option value="policy">Policy Governance</option>
              <option value="approval">Approval Decisions</option>
              <option value="alert">Alert Responses</option>
              <option value="emergency">Emergency Actions</option>
              <option value="integration">Integrations</option>
              <option value="organization">Organization Settings</option>
            </select>
            <select
              value={severityFilter}
              onChange={(e) => setSeverityFilter(e.target.value as 'all' | RiskLevel)}
              aria-label="Filter by severity"
              className={SNT_SELECT_CLASS}
            >
              <option value="all">All Severities</option>
              <option value="CRITICAL">CRITICAL</option>
              <option value="HIGH">HIGH</option>
              <option value="MEDIUM">MEDIUM</option>
              <option value="LOW">LOW</option>
            </select>
            <div className="flex gap-2 md:col-span-2">
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                aria-label="From date"
                className={`${SNT_INPUT_CLASS} min-w-0 flex-1 !px-2.5 text-[11px]`}
              />
              <input
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                aria-label="To date"
                className={`${SNT_INPUT_CLASS} min-w-0 flex-1 !px-2.5 text-[11px]`}
              />
            </div>
          </div>

          <SurfacePanel
            title={`Hash-Chained Audit Trail (${filteredLogs.length})`}
            description={
              anchorStatus
                ? `Anchor: ${anchorStatus.anchorType} (externalWormConfigured=${String(anchorStatus.externalWormConfigured)}). Pair exported archives with external WORM object-lock storage for regulatory immutability.`
                : 'For regulatory WORM compliance, pair exported archives with external object-lock storage.'
            }
            padded={false}
          >
            {filteredLogs.length === 0 ? (
              <EmptyState
                title="No matching audit entries"
                description="Adjust your date window, domain filter, or search query."
              />
            ) : (
              <>
                <div className="md:hidden divide-y divide-[var(--snt-border)]">
                  {filteredLogs.map((log) => (
                    <div key={log.id} className="p-4 space-y-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <RiskLevelLabel level={log.severity} />
                        <span className="font-mono text-[11px] text-[var(--snt-text-muted)] tabular-nums">
                          {new Date(log.createdAtMs).toISOString().replace('T', ' ').slice(0, 19)}{' '}
                          UTC
                        </span>
                      </div>
                      <p className="font-mono text-[var(--snt-text-primary)]">{log.action}</p>
                      <p className="text-[var(--snt-text-secondary)] leading-relaxed">
                        {log.summary}
                      </p>
                      <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--snt-text-muted)]">
                        <span className="truncate">{log.actorEmail}</span>
                        {log.entryHash ? (
                          <CopyableCode
                            value={log.entryHash}
                            displayValue={log.entryHash.slice(0, 12)}
                            label={`Copy hash for ${log.action}`}
                          />
                        ) : (
                          <span className="font-mono">—</span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-[var(--snt-border)] text-[11px] text-[var(--snt-text-muted)] bg-[var(--snt-bg-table-head)]">
                        <th className="py-3 px-4 font-medium">Timestamp (UTC)</th>
                        <th className="py-3 px-4 font-medium">Severity</th>
                        <th className="py-3 px-4 font-medium">Actor</th>
                        <th className="py-3 px-4 font-medium">Action</th>
                        <th className="py-3 px-4 font-medium">Summary</th>
                        <th className="py-3 px-4 font-medium">SHA-256 Chain</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--snt-border)]">
                      {filteredLogs.map((log) => (
                        <tr
                          key={log.id}
                          className="hover:bg-[var(--snt-bg-hover)] transition-colors"
                        >
                          <td className="py-3 px-4 font-mono text-[11px] text-[var(--snt-text-muted)] whitespace-nowrap tabular-nums">
                            {new Date(log.createdAtMs).toISOString().replace('T', ' ').slice(0, 19)}
                          </td>
                          <td className="py-3 px-4">
                            <RiskLevelLabel level={log.severity} />
                          </td>
                          <td className="py-3 px-4 text-[var(--snt-text-primary)]">
                            {log.actorEmail}
                          </td>
                          <td className="py-3 px-4 font-mono text-[var(--snt-text-primary)] whitespace-nowrap">
                            {log.action}
                          </td>
                          <td className="py-3 px-4 text-[var(--snt-text-secondary)] max-w-md">
                            {log.summary}
                          </td>
                          <td className="py-3 px-4 font-mono text-[11px] text-[var(--snt-text-muted)] whitespace-nowrap">
                            {log.entryHash ? (
                              <CopyableCode
                                value={log.entryHash}
                                displayValue={log.entryHash.slice(0, 12)}
                                label={`Copy SHA-256 hash ${log.entryHash.slice(0, 12)}`}
                              />
                            ) : (
                              <span>—</span>
                            )}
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

      {activeTab === 'reports' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <SurfacePanel
              title="Security & Incident Report"
              description={`${highSeverityLogs.length} high/critical & emergency records`}
            >
              <div className="space-y-4">
                <p className="text-xs text-[var(--snt-text-secondary)] leading-relaxed">
                  Executive summary of agent containments, emergency kill-switch interventions,
                  blocked attempts, and critical escalations.
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => exportAuditLogsCsv(workspace.organization.slug, highSeverityLogs)}
                    className={SNT_BTN_SECONDARY}
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Incident CSV</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      exportAuditPdf({
                        orgName: workspace.organization.name,
                        orgSlug: workspace.organization.slug,
                        logs: highSeverityLogs,
                        activeAgents,
                        blockedAgents,
                        openAlerts,
                        pendingApprovals,
                      })
                    }
                    className={SNT_BTN_PRIMARY}
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>Incident PDF</span>
                  </button>
                </div>
              </div>
            </SurfacePanel>

            <SurfacePanel
              title="Full SHA-256 & MAC Audit Trail"
              description={`${workspace.auditLogs.length} immutable governance records`}
            >
              <div className="space-y-4">
                <p className="text-xs text-[var(--snt-text-secondary)] leading-relaxed">
                  Complete actor attribution, policy governance changes, approval decisions, and
                  SHA-256 chain hashes in formula-safe CSV or PDF.
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      exportAuditLogsCsv(workspace.organization.slug, workspace.auditLogs)
                    }
                    className={SNT_BTN_SECONDARY}
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Audit CSV</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      exportAuditPdf({
                        orgName: workspace.organization.name,
                        orgSlug: workspace.organization.slug,
                        logs: workspace.auditLogs,
                        activeAgents,
                        blockedAgents,
                        openAlerts,
                        pendingApprovals,
                      })
                    }
                    className={SNT_BTN_PRIMARY}
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>Audit PDF</span>
                  </button>
                </div>
              </div>
            </SurfacePanel>

            <SurfacePanel
              title="Estimated Cost & Reliability Dataset"
              description={`${costSummaries.length} registered fleet agents`}
            >
              <div className="space-y-4">
                <p className="text-xs text-[var(--snt-text-secondary)] leading-relaxed">
                  Agent token consumption, weighted latency, failure rates, estimated USD spend
                  against budget caps, and anomaly flags.
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      exportCostReportCsv(workspace.organization.slug, costSummaries)
                    }
                    className={SNT_BTN_SECONDARY}
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Cost CSV</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      exportCostPdf({
                        orgName: workspace.organization.name,
                        orgSlug: workspace.organization.slug,
                        monthlyBudgetUsd: workspace.organization.monthlyBudgetUsd,
                        summaries: costSummaries,
                      })
                    }
                    className={SNT_BTN_PRIMARY}
                  >
                    <FileCheck2 className="w-3.5 h-3.5" />
                    <span>Cost PDF</span>
                  </button>
                </div>
              </div>
            </SurfacePanel>
          </div>

          <SurfacePanel
            title={`High & Critical Security Incident Preview (${highSeverityLogs.length})`}
            padded={false}
          >
            {highSeverityLogs.length === 0 ? (
              <EmptyState
                title="No high-severity incidents recorded"
                description="Critical alerts, agent blocks, and emergency kill-switch activations appear here."
              />
            ) : (
              <>
                <div className="md:hidden divide-y divide-[var(--snt-border)]">
                  {highSeverityLogs.slice(0, 12).map((log) => (
                    <div key={log.id} className="p-4 space-y-1.5 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <RiskLevelLabel level={log.severity} />
                        <span className="font-mono text-[11px] text-[var(--snt-text-muted)] tabular-nums">
                          {new Date(log.createdAtMs).toISOString().replace('T', ' ').slice(0, 19)}{' '}
                          UTC
                        </span>
                      </div>
                      <p className="font-mono text-[var(--snt-text-primary)]">{log.action}</p>
                      <p className="text-[var(--snt-text-secondary)]">{log.summary}</p>
                    </div>
                  ))}
                </div>
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-[var(--snt-border)] text-[11px] text-[var(--snt-text-muted)] bg-[var(--snt-bg-table-head)]">
                        <th className="py-3 px-4 font-medium">Timestamp</th>
                        <th className="py-3 px-4 font-medium">Severity</th>
                        <th className="py-3 px-4 font-medium">Action</th>
                        <th className="py-3 px-4 font-medium">Summary</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--snt-border)]">
                      {highSeverityLogs.slice(0, 12).map((log) => (
                        <tr key={log.id} className="hover:bg-[var(--snt-bg-hover)]">
                          <td className="py-3 px-4 font-mono text-[11px] text-[var(--snt-text-muted)] whitespace-nowrap">
                            {new Date(log.createdAtMs).toISOString().replace('T', ' ').slice(0, 19)}{' '}
                            UTC
                          </td>
                          <td className="py-3 px-4">
                            <RiskLevelLabel level={log.severity} />
                          </td>
                          <td className="py-3 px-4 font-mono text-[var(--snt-text-primary)]">
                            {log.action}
                          </td>
                          <td className="py-3 px-4 text-[var(--snt-text-secondary)]">
                            {log.summary}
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
