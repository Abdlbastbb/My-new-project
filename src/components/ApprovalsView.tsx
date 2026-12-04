import { useEffect, useState } from 'react';
import { Check, Clock, PauseCircle, Play, ShieldAlert, X } from 'lucide-react';
import type { NavSectionId } from '../lib/navigation';
import { useSentinel } from '../lib/sentinelStore';
import {
  EmptyState,
  MetricTile,
  PageHeader,
  SegmentedTabs,
  SurfacePanel,
} from './SentinelPrimitives';
import { ApprovalStateLabel, RiskLevelLabel, formatRelativeTime } from './StatusText';

type ApprovalTab = 'queue' | 'ready' | 'history';

export function ApprovalsView({
  initialTab,
  onNavigate,
}: {
  initialTab?: string;
  onNavigate: (target: NavSectionId, subTab?: string, agentId?: string) => void;
}) {
  const {
    workspace,
    decideApproval,
    executeApprovedAction,
    expireApprovalsNow,
    setAgentStatus,
  } = useSentinel();

  const [tab, setTab] = useState<ApprovalTab>(
    initialTab === 'ready' || initialTab === 'history' ? initialTab : 'queue'
  );
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [execFeedback, setExecFeedback] = useState<
    Record<string, { ok: boolean; message: string }>
  >({});
  const [lastExecBanner, setLastExecBanner] = useState<{ ok: boolean; message: string } | null>(
    null
  );

  useEffect(() => {
    if (initialTab === 'queue' || initialTab === 'ready' || initialTab === 'history') {
      setTab(initialTab);
    }
  }, [initialTab]);

  if (!workspace) return null;

  const pending = workspace.approvals.filter((a) => a.status === 'pending');
  const readyToExecute = workspace.approvals.filter(
    (a) => a.status === 'approved' && a.executionOutcome === 'held'
  );
  const executedCount = workspace.approvals.filter((a) => a.executionOutcome === 'executed').length;

  const handleDecision = async (
    id: string,
    decision: 'approved' | 'rejected',
    agentId?: string,
    pauseOnReject?: boolean
  ) => {
    setBusyId(id);
    try {
      const note =
        notes[id]?.trim() ||
        (decision === 'approved'
          ? 'Authorized by administrator'
          : 'Rejected by governance review');
      await decideApproval(id, decision, note);
      if (decision === 'rejected' && pauseOnReject && agentId) {
        await setAgentStatus(agentId, 'PAUSED', `Auto-paused after rejected request ${id}`);
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleExecute = async (approvalId: string) => {
    setBusyId(approvalId);
    try {
      const res = await executeApprovedAction(approvalId);
      const msg = res.ok
        ? { ok: true, message: `Executed cleanly · Receipt ${res.receipt}` }
        : { ok: false, message: res.error || 'Execution refused by control plane.' };
      setExecFeedback((prev) => ({
        ...prev,
        [approvalId]: msg,
      }));
      setLastExecBanner(msg);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Policy & Governance"
        title="Two-Stage Approval Workflows"
        description="High-risk calls hold at HTTP 202 until approved, then pass POST /api/v1/approvals/:id/execute to verify ACTIVE state, unrevoked key, and TTL."
        actions={
          <button
            type="button"
            onClick={() => expireApprovalsNow()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-md whitespace-nowrap"
          >
            <Clock className="w-3.5 h-3.5" />
            <span>Expire Stale Approvals</span>
          </button>
        }
      />

      {lastExecBanner && (
        <div
          role="status"
          className={`rounded-lg border p-3.5 flex items-center justify-between gap-3 text-xs font-mono ${
            lastExecBanner.ok
              ? 'bg-cyan-500/10 border-cyan-500/40 text-cyan-200'
              : 'bg-red-500/10 border-red-500/40 text-red-300'
          }`}
        >
          <span>{lastExecBanner.message}</span>
          <button
            type="button"
            onClick={() => setLastExecBanner(null)}
            className="text-slate-400 hover:text-white"
          >
            Dismiss
          </button>
        </div>
      )}

      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricTile label="Pending Sign-Off" value={pending.length} tone="amber" />
        <MetricTile label="Ready to Execute" value={readyToExecute.length} tone="blue" />
        <MetricTile label="Completed Receipts" value={executedCount} tone="emerald" />
        <MetricTile label="Total Reviews" value={workspace.approvals.length} />
      </section>

      <SegmentedTabs<ApprovalTab>
        value={tab}
        onChange={setTab}
        ariaLabel="Approval workflow views"
        tabs={[
          { id: 'queue', label: 'Pending Queue', count: pending.length },
          { id: 'ready', label: 'Ready to Execute Gate', count: readyToExecute.length },
          { id: 'history', label: 'Approval History', count: workspace.approvals.length },
        ]}
      />

      {tab === 'queue' && (
        <div className="space-y-3">
          {pending.length === 0 ? (
            <SurfacePanel>
              <EmptyState
                title="No pending approval requests"
                description="All held requests have been reviewed. New operations exceeding risk or policy thresholds appear here automatically."
              />
            </SurfacePanel>
          ) : (
            pending.map((item) => {
              const minsLeft = Math.max(0, Math.round((item.expiresAtMs - Date.now()) / 60_000));
              return (
                <div
                  key={item.id}
                  className="bg-[#0D1322] border border-slate-800/80 rounded-lg p-5 space-y-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => onNavigate('agent-details', 'overview', item.agentId)}
                          className="text-sm font-semibold text-white hover:text-blue-300"
                        >
                          {item.agentName}
                        </button>
                        <RiskLevelLabel level={item.riskLevel} />
                        <span className="text-xs font-mono text-amber-300">
                          Expires in {minsLeft}m
                        </span>
                      </div>
                      <p className="text-xs font-mono text-cyan-300">
                        {item.toolName} · {item.targetResource}
                      </p>
                      <p className="text-xs text-slate-400">{item.justification}</p>
                    </div>

                    <span className="text-xs font-mono text-slate-500">
                      Requested {formatRelativeTime(item.createdAtMs)}
                    </span>
                  </div>

                  <div className="flex flex-col sm:flex-row gap-3 pt-3 border-t border-slate-800/70">
                    <input
                      type="text"
                      value={notes[item.id] ?? ''}
                      onChange={(e) => setNotes((prev) => ({ ...prev, [item.id]: e.target.value }))}
                      placeholder="Reviewer decision rationale (recorded in SHA-256 chained audit log)..."
                      className="flex-1 px-3 py-2 text-xs bg-[#070B14] border border-slate-800 rounded-md text-slate-100 placeholder-slate-500 focus:outline-none focus:border-blue-500"
                    />
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        onClick={() => handleDecision(item.id, 'approved')}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded-md transition-colors"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>Approve Execution</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        onClick={() => handleDecision(item.id, 'rejected')}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-red-600/80 hover:bg-red-600 disabled:opacity-50 text-white rounded-md transition-colors"
                      >
                        <X className="w-3.5 h-3.5" />
                        <span>Reject</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        onClick={() => handleDecision(item.id, 'rejected', item.agentId, true)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/40 disabled:opacity-50 text-amber-300 rounded-md transition-colors"
                      >
                        <PauseCircle className="w-3.5 h-3.5" />
                        <span>Reject &amp; Pause Agent</span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {tab === 'ready' && (
        <div className="space-y-3">
          {readyToExecute.length === 0 ? (
            <SurfacePanel>
              <EmptyState
                title="No approved operations awaiting execution"
                description="When you approve an item from the Pending Queue, it enters the Stage-2 Server Execution Gate here."
              />
            </SurfacePanel>
          ) : (
            readyToExecute.map((item) => {
              const fb = execFeedback[item.id];
              return (
                <div
                  key={item.id}
                  className="bg-[#0D1322] border border-emerald-500/35 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2.5 flex-wrap">
                      <span className="text-xs font-semibold text-white">{item.agentName}</span>
                      <ApprovalStateLabel status={item.status} outcome={item.executionOutcome} />
                    </div>
                    <p className="text-xs font-mono text-cyan-300">
                      {item.toolName} · {item.targetResource}
                    </p>
                    {fb && (
                      <p className={`text-xs font-mono ${fb.ok ? 'text-cyan-300' : 'text-red-400'}`}>
                        {fb.message}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={busyId === item.id}
                    onClick={() => handleExecute(item.id)}
                    className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-md transition-colors"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>
                      {busyId === item.id ? 'Validating Gate...' : 'Execute Authorized Action'}
                    </span>
                  </button>
                </div>
              );
            })
          )}
        </div>
      )}

      {tab === 'history' && (
        <SurfacePanel padded={false}>
          {workspace.approvals.length === 0 ? (
            <EmptyState
              title="No approval history yet"
              description="Decisions, expiration events, and server execution receipts will be logged here."
            />
          ) : (
            <>
              {/* Mobile cards */}
              <div className="md:hidden divide-y divide-slate-800/70">
                {workspace.approvals.map((item) => (
                  <div key={item.id} className="p-4 space-y-1.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-slate-100">{item.agentName}</span>
                      <RiskLevelLabel level={item.riskLevel} />
                    </div>
                    <p className="font-mono text-cyan-300 truncate">
                      {item.toolName} · {item.targetResource}
                    </p>
                    <div className="flex items-center justify-between gap-2 pt-1">
                      <ApprovalStateLabel status={item.status} outcome={item.executionOutcome} />
                      <span className="font-mono text-[11px] text-slate-500">
                        {formatRelativeTime(item.updatedAtMs)}
                      </span>
                    </div>
                    {item.executionReceipt && (
                      <p className="font-mono text-[11px] text-cyan-300">
                        Receipt: {item.executionReceipt}
                      </p>
                    )}
                  </div>
                ))}
              </div>

              {/* Desktop table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400 bg-[#0A0F1D]">
                      <th className="py-3 px-4 font-medium">Agent &amp; Tool</th>
                      <th className="py-3 px-4 font-medium">Target Resource</th>
                      <th className="py-3 px-4 font-medium">Risk</th>
                      <th className="py-3 px-4 font-medium">Lifecycle Outcome</th>
                      <th className="py-3 px-4 font-medium">Receipt / Correlation</th>
                      <th className="py-3 px-4 font-medium">Reviewer &amp; Note</th>
                      <th className="py-3 px-4 font-medium text-right">Updated</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {workspace.approvals.map((item) => {
                      const lifecycleStage =
                        item.status === 'expired'
                          ? 'EXPIRED'
                          : item.status === 'rejected'
                            ? 'REJECTED'
                            : item.status === 'approved' && item.executionOutcome === 'executed'
                              ? 'COMPLETED'
                              : item.status === 'approved'
                                ? 'APPROVED'
                                : 'APPROVAL_REQUIRED';
                      return (
                        <tr key={item.id} className="hover:bg-slate-800/20">
                          <td className="py-3 px-4">
                            <p className="font-medium text-slate-100">{item.agentName}</p>
                            <p className="font-mono text-[11px] text-slate-400">{item.toolName}</p>
                          </td>
                          <td className="py-3 px-4 font-mono text-slate-300">{item.targetResource}</td>
                          <td className="py-3 px-4">
                            <RiskLevelLabel level={item.riskLevel} />
                          </td>
                          <td className="py-3 px-4 space-y-1">
                            <ApprovalStateLabel status={item.status} outcome={item.executionOutcome} />
                            <p className="font-mono text-[10px] text-slate-500">
                              Stage: {lifecycleStage}
                            </p>
                          </td>
                          <td className="py-3 px-4 font-mono text-[11px] text-slate-400">
                            <p className="text-cyan-300">{item.executionReceipt || '—'}</p>
                            <p className="text-[10px] text-slate-500">
                              {item.correlationId || item.eventId}
                            </p>
                          </td>
                          <td className="py-3 px-4 text-slate-400 max-w-xs">
                            <p className="truncate">{item.decisionNote || '—'}</p>
                            {item.decidedByEmail && (
                              <p className="text-[11px] text-slate-500">{item.decidedByEmail}</p>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right font-mono text-slate-400 tabular-nums whitespace-nowrap">
                            {formatRelativeTime(item.updatedAtMs)}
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
    </div>
  );
}
