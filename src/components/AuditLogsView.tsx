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
import { useSentinel } from '../lib/sentinelStore';
import {
  EmptyState,
  MetricTile,
  PageHeader,
  SegmentedTabs,
  SurfacePanel,
} from './SentinelPrimitives';
import { RiskLevelLabel } from './StatusText';

type AuditTab = 'explorer' | 'reports';

function resolveAuditTab(hint?: string): AuditTab {
  return hint === 'reports' ? 'reports' : 'explorer';
}

export function AuditLogsView({ initialTab }: { initialTab?: string }) {
  const { workspace, verifyAuditIntegrity } = useSentinel();
  const [activeTab, setActiveTab] = useState<AuditTab>(() => resolveAuditTab(initialTab));
  const [search, setSearch] = useState('');
  const [targetFilter, setTargetFilter] = useState('all');
  const [severityFilter, setSeverityFilter] = useState<'all' | RiskLevel>('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [verification, setVerification] = useState<ChainVerificationResult | null>(null);
  const [verifying, setVerifying] = useState(false);

  useEffect(() => {
    setActiveTab(resolveAuditTab(initialTab));
  }, [initialTab]);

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
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-emerald-600/20 hover:bg-emerald-600/35 text-emerald-300 border border-emerald-500/40 rounded-md"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>{verifying ? 'Verifying...' : 'Verify Hash Chain'}</span>
            </button>
            <button
              type="button"
              onClick={handleAuditCsv}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-md"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export CSV</span>
            </button>
            <button
              type="button"
              onClick={handleAuditPdf}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-md"
            >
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
          tone={highSeverityLogs.length > 0 ? 'amber' : 'default'}
          hint="Security & emergency actions"
        />
        <MetricTile
          label="Active Agents"
          value={activeAgents}
          tone="emerald"
          hint={`${openAlerts} open alert(s)`}
        />
        <MetricTile
          label="Restricted Fleet"
          value={blockedAgents}
          tone={blockedAgents > 0 ? 'red' : 'default'}
          hint="Paused, blocked, or revoked"
        />
      </div>

      {verification && (
        <div
          className={`rounded-lg border p-4 space-y-2 text-xs ${
            verification.valid
              ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-200'
              : 'bg-red-500/10 border-red-500/35 text-red-200'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 font-semibold">
              {verification.valid ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              ) : (
                <ShieldAlert className="w-4 h-4 text-red-400 shrink-0" />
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
              className="px-3 py-1.5 text-xs font-medium bg-[#070B14] border border-slate-700 hover:border-slate-500 text-slate-200 rounded"
            >
              Export Verification Report (JSON)
            </button>
          </div>
          <p className="font-mono text-[11px] text-slate-300">
            Genesis: {verification.genesisHash.slice(0, 16)}… · Head:{' '}
            {verification.headHash ? `${verification.headHash.slice(0, 16)}…` : '—'}
          </p>
          {verification.brokenLinks.length > 0 && (
            <ul className="font-mono text-[11px] text-red-300 list-disc list-inside">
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
          <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
            <div className="relative md:col-span-2">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search actor, action, target ID, or summary..."
                className="w-full pl-9 pr-3 py-2 text-xs bg-[#0D1322] border border-slate-800 rounded-md text-slate-100 placeholder-slate-500 focus:outline-none focus:border-blue-500"
              />
            </div>
            <select
              value={targetFilter}
              onChange={(e) => setTargetFilter(e.target.value)}
              aria-label="Filter by target domain"
              className="px-3 py-2 text-xs bg-[#0D1322] border border-slate-800 rounded-md text-slate-200 focus:outline-none focus:border-blue-500"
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
              className="px-3 py-2 text-xs bg-[#0D1322] border border-slate-800 rounded-md text-slate-200 focus:outline-none focus:border-blue-500"
            >
              <option value="all">All Severities</option>
              <option value="CRITICAL">CRITICAL</option>
              <option value="HIGH">HIGH</option>
              <option value="MEDIUM">MEDIUM</option>
              <option value="LOW">LOW</option>
            </select>
            <div className="flex gap-1.5">
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                aria-label="From date"
                className="w-1/2 px-2 py-2 text-[11px] bg-[#0D1322] border border-slate-800 rounded-md text-slate-300"
              />
              <input
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                aria-label="To date"
                className="w-1/2 px-2 py-2 text-[11px] bg-[#0D1322] border border-slate-800 rounded-md text-slate-300"
              />
            </div>
          </div>

          <SurfacePanel
            title={`Hash-Chained Audit Trail (${filteredLogs.length})`}
            description="For regulatory WORM compliance, pair exported archives with external object-lock storage."
            padded={false}
          >
            {filteredLogs.length === 0 ? (
              <EmptyState
                title="No matching audit entries"
                description="Adjust your date window, domain filter, or search query."
              />
            ) : (
              <>
                <div className="md:hidden divide-y divide-slate-800/70">
                  {filteredLogs.map((log) => (
                    <div key={log.id} className="p-4 space-y-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <RiskLevelLabel level={log.severity} />
                        <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                          {new Date(log.createdAtMs).toISOString().replace('T', ' ').slice(0, 19)} UTC
                        </span>
                      </div>
                      <p className="font-mono text-cyan-300">{log.action}</p>
                      <p className="text-slate-300 leading-relaxed">{log.summary}</p>
                      <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                        <span className="truncate">{log.actorEmail}</span>
                        <span className="font-mono text-slate-500 shrink-0">
                          {log.entryHash ? log.entryHash.slice(0, 12) : '—'}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400 bg-[#0A0F1D]">
                        <th className="py-3 px-4 font-medium">Timestamp (UTC)</th>
                        <th className="py-3 px-4 font-medium">Severity</th>
                        <th className="py-3 px-4 font-medium">Actor</th>
                        <th className="py-3 px-4 font-medium">Action</th>
                        <th className="py-3 px-4 font-medium">Summary</th>
                        <th className="py-3 px-4 font-medium">SHA-256 Chain</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {filteredLogs.map((log) => (
                        <tr key={log.id} className="hover:bg-slate-800/20">
                          <td className="py-3 px-4 font-mono text-[11px] text-slate-400 whitespace-nowrap tabular-nums">
                            {new Date(log.createdAtMs).toISOString().replace('T', ' ').slice(0, 19)}
                          </td>
                          <td className="py-3 px-4">
                            <RiskLevelLabel level={log.severity} />
                          </td>
                          <td className="py-3 px-4 text-slate-200">{log.actorEmail}</td>
                          <td className="py-3 px-4 font-mono text-cyan-300 whitespace-nowrap">
                            {log.action}
                          </td>
                          <td className="py-3 px-4 text-slate-300 max-w-md">{log.summary}</td>
                          <td className="py-3 px-4 font-mono text-[11px] text-slate-500">
                            {log.entryHash ? log.entryHash.slice(0, 12) : '—'}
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
                <p className="text-xs text-slate-400 leading-relaxed">
                  Executive summary of agent containments, emergency kill-switch interventions, blocked attempts, and critical escalations.
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => exportAuditLogsCsv(workspace.organization.slug, highSeverityLogs)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-md"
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
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-md"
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
                <p className="text-xs text-slate-400 leading-relaxed">
                  Complete actor attribution, policy governance changes, approval decisions, and SHA-256 chain hashes in formula-safe CSV or PDF.
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => exportAuditLogsCsv(workspace.organization.slug, workspace.auditLogs)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-md"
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
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-md"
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
                <p className="text-xs text-slate-400 leading-relaxed">
                  Agent token consumption, weighted latency, failure rates, estimated USD spend against budget caps, and anomaly flags.
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => exportCostReportCsv(workspace.organization.slug, costSummaries)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-md"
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
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-md"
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
                <div className="md:hidden divide-y divide-slate-800/70">
                  {highSeverityLogs.slice(0, 12).map((log) => (
                    <div key={log.id} className="p-4 space-y-1.5 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <RiskLevelLabel level={log.severity} />
                        <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                          {new Date(log.createdAtMs).toISOString().replace('T', ' ').slice(0, 19)} UTC
                        </span>
                      </div>
                      <p className="font-mono text-cyan-300">{log.action}</p>
                      <p className="text-slate-300">{log.summary}</p>
                    </div>
                  ))}
                </div>
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400 bg-[#0A0F1D]">
                        <th className="py-3 px-4 font-medium">Timestamp</th>
                        <th className="py-3 px-4 font-medium">Severity</th>
                        <th className="py-3 px-4 font-medium">Action</th>
                        <th className="py-3 px-4 font-medium">Summary</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {highSeverityLogs.slice(0, 12).map((log) => (
                        <tr key={log.id}>
                          <td className="py-3 px-4 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                            {new Date(log.createdAtMs).toISOString().replace('T', ' ').slice(0, 19)} UTC
                          </td>
                          <td className="py-3 px-4">
                            <RiskLevelLabel level={log.severity} />
                          </td>
                          <td className="py-3 px-4 font-mono text-cyan-300">{log.action}</td>
                          <td className="py-3 px-4 text-slate-300">{log.summary}</td>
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
