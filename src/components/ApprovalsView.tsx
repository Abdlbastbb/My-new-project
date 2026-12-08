import { useEffect, useState } from 'react';
import { Check, Clock, PauseCircle, Play, X } from 'lucide-react';
import type { NavSectionId } from '../lib/navigation';
import { useSentinel } from '../lib/sentinelStore';
import {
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
  SurfacePanel,
} from './SentinelPrimitives';
import { ApprovalStateLabel, RiskLevelLabel, formatRelativeTime } from './StatusText';

type ApprovalTab = 'queue' | 'ready' | 'history';
type HistoryFilter = 'all' | 'approved' | 'rejected' | 'expired';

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
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>('all');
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
  const filteredHistory = workspace.approvals.filter((a) => {
    if (historyFilter === 'all') return true;
    return a.status === historyFilter;
  });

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
      setLastExecBanner({
        ok: true,
        message:
          decision === 'approved'
            ? 'Operation approved and queued in Ready to Execute Gate.'
            : 'Operation rejected and recorded in audit trail.',
      });
    } catch (err) {
      setLastExecBanner({
        ok: false,
        message:
          err instanceof Error
            ? err.message
            : 'Unable to apply approval decision.',
      });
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
        eyebrow="Authorization & Policy"
        title="Two-Stage Approval Workflows"
        description="High-risk calls hold at HTTP 202 until approved, then pass POST /api/v1/approvals/:id/execute to verify ACTIVE state, unrevoked key, and TTL."
        actions={
          <button
            type="button"
            onClick={() => {
              expireApprovalsNow().catch((err) => {
                setLastExecBanner({
                  ok: false,
                  message: err instanceof Error ? err.message : 'Failed to expire stale approvals.',
                });
              });
            }}
            className={SNT_BTN_SECONDARY}
          >
            <Clock className="w-3.5 h-3.5" />
            <span>Expire Stale Approvals</span>
          </button>
        }
      />

      {lastExecBanner && (
        <InlineNotice
          tone={lastExecBanner.ok ? 'success' : 'error'}
          onDismiss={() => setLastExecBanner(null)}
        >
          <span className="font-mono">{lastExecBanner.message}</span>
        </InlineNotice>
      )}

      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricTile
          label="Pending Sign-Off"
          value={pending.length}
          tone={pending.length > 0 ? 'warning' : 'default'}
        />
        <MetricTile label="Ready to Execute" value={readyToExecute.length} />
        <MetricTile label="Completed Receipts" value={executedCount} />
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
                  className="bg-[var(--snt-bg-surface)] border border-[var(--snt-border)] rounded-md p-5 space-y-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => onNavigate('agent-details', 'overview', item.agentId)}
                          className="text-sm font-semibold text-[var(--snt-text-primary)] hover:underline cursor-pointer"
                        >
                          {item.agentName}
                        </button>
                        <RiskLevelLabel level={item.riskLevel} />
                        <span className="text-xs font-mono text-[var(--snt-warn-text)] tabular-nums">
                          Expires in {minsLeft}m
                        </span>
                      </div>
                      <p className="text-xs font-mono text-[var(--snt-text-primary)]">
                        {item.toolName} · {item.targetResource}
                      </p>
                      <p className="text-xs text-[var(--snt-text-secondary)]">{item.justification}</p>
                    </div>

                    <span className="text-xs font-mono text-[var(--snt-text-muted)]">
                      Requested {formatRelativeTime(item.createdAtMs)}
                    </span>
                  </div>

                  <div className="flex flex-col sm:flex-row gap-3 pt-3 border-t border-[var(--snt-border)]">
                    <input
                      type="text"
                      value={notes[item.id] ?? ''}
                      onChange={(e) => setNotes((prev) => ({ ...prev, [item.id]: e.target.value }))}
                      placeholder="Reviewer decision rationale (recorded in SHA-256 chained audit log)..."
                      className={`${SNT_INPUT_CLASS} flex-1`}
                    />
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        onClick={() => handleDecision(item.id, 'approved')}
                        className={SNT_BTN_PRIMARY}
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>Approve Execution</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        onClick={() => handleDecision(item.id, 'rejected')}
                        className={SNT_BTN_CRITICAL}
                      >
                        <X className="w-3.5 h-3.5" />
                        <span>Reject</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        onClick={() => handleDecision(item.id, 'rejected', item.agentId, true)}
                        className={SNT_BTN_WARNING}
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
                  className="bg-[var(--snt-bg-surface)] border border-[var(--snt-ok-border)] rounded-md p-5 flex flex-wrap items-center justify-between gap-4"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2.5 flex-wrap">
                      <span className="text-xs font-semibold text-[var(--snt-text-primary)]">
                        {item.agentName}
                      </span>
                      <ApprovalStateLabel status={item.status} outcome={item.executionOutcome} />
                    </div>
                    <p className="text-xs font-mono text-[var(--snt-text-primary)]">
                      {item.toolName} · {item.targetResource}
                    </p>
                    {fb && (
                      <p
                        className={`text-xs font-mono ${
                          fb.ok ? 'text-[var(--snt-ok-text)]' : 'text-[var(--snt-crit-text)]'
                        }`}
                      >
                        {fb.message}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={busyId === item.id}
                    onClick={() => handleExecute(item.id)}
                    className={SNT_BTN_PRIMARY}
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
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-[var(--snt-text-secondary)]">
              Filter governance decisions, rejected requests, expired holds, and execution receipts.
            </p>
            <FilterButtonGroup<HistoryFilter>
              options={[
                { id: 'all', label: `All (${workspace.approvals.length})` },
                {
                  id: 'approved',
                  label: `Approved (${workspace.approvals.filter((a) => a.status === 'approved').length})`,
                },
                {
                  id: 'rejected',
                  label: `Rejected (${workspace.approvals.filter((a) => a.status === 'rejected').length})`,
                },
                {
                  id: 'expired',
                  label: `Expired (${workspace.approvals.filter((a) => a.status === 'expired').length})`,
                },
              ]}
              value={historyFilter}
              onChange={setHistoryFilter}
              ariaLabel="Filter approval history"
            />
          </div>
          <SurfacePanel padded={false}>
            {filteredHistory.length === 0 ? (
              <EmptyState
                title="No matching approval history"
                description="Decisions, rejections, expiration events, and server execution receipts will appear here."
              />
            ) : (
              <>
                {/* Mobile cards */}
                <div className="md:hidden divide-y divide-[var(--snt-border)]">
                  {filteredHistory.map((item) => (
                  <div key={item.id} className="p-4 space-y-1.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-[var(--snt-text-primary)]">{item.agentName}</span>
                      <RiskLevelLabel level={item.riskLevel} />
                    </div>
                    <p className="font-mono text-[var(--snt-text-primary)] truncate">
                      {item.toolName} · {item.targetResource}
                    </p>
                    <div className="flex items-center justify-between gap-2 pt-1">
                      <ApprovalStateLabel status={item.status} outcome={item.executionOutcome} />
                      <span className="font-mono text-[11px] text-[var(--snt-text-muted)]">
                        {formatRelativeTime(item.updatedAtMs)}
                      </span>
                    </div>
                    {item.executionReceipt && (
                      <div className="flex items-center gap-1 text-[11px] text-[var(--snt-ok-text)]">
                        <span>Receipt:</span>
                        <CopyableCode value={item.executionReceipt} label="Copy execution receipt" />
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {/* Desktop table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[var(--snt-border)] text-[var(--snt-text-muted)] bg-[var(--snt-bg-table-head)]">
                      <th className="py-3 px-4 font-medium">Agent &amp; Tool</th>
                      <th className="py-3 px-4 font-medium">Target Resource</th>
                      <th className="py-3 px-4 font-medium">Risk</th>
                      <th className="py-3 px-4 font-medium">Lifecycle Outcome</th>
                      <th className="py-3 px-4 font-medium">Receipt / Correlation</th>
                      <th className="py-3 px-4 font-medium">Reviewer &amp; Note</th>
                      <th className="py-3 px-4 font-medium text-right">Updated</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--snt-border)]">
                    {filteredHistory.map((item) => {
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
                        <tr key={item.id} className="hover:bg-[var(--snt-bg-hover)]">
                          <td className="py-3 px-4">
                            <p className="font-medium text-[var(--snt-text-primary)]">{item.agentName}</p>
                            <p className="font-mono text-[11px] text-[var(--snt-text-secondary)]">
                              {item.toolName}
                            </p>
                          </td>
                          <td className="py-3 px-4 font-mono text-[var(--snt-text-secondary)]">
                            {item.targetResource}
                          </td>
                          <td className="py-3 px-4">
                            <RiskLevelLabel level={item.riskLevel} />
                          </td>
                          <td className="py-3 px-4 space-y-1">
                            <ApprovalStateLabel status={item.status} outcome={item.executionOutcome} />
                            <p className="font-mono text-[10px] text-[var(--snt-text-muted)]">
                              Stage: {lifecycleStage}
                            </p>
                          </td>
                          <td className="py-3 px-4 font-mono text-[11px] text-[var(--snt-text-secondary)]">
                            {item.executionReceipt ? (
                              <CopyableCode
                                value={item.executionReceipt}
                                label="Copy execution receipt"
                              />
                            ) : (
                              <span>—</span>
                            )}
                            <p className="text-[10px] text-[var(--snt-text-muted)]">
                              {item.correlationId || item.eventId}
                            </p>
                          </td>
                          <td className="py-3 px-4 text-[var(--snt-text-secondary)] max-w-xs">
                            <p className="truncate">{item.decisionNote || '—'}</p>
                            {item.decidedByEmail && (
                              <p className="text-[11px] text-[var(--snt-text-muted)]">
                                {item.decidedByEmail}
                              </p>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right font-mono text-[var(--snt-text-muted)] tabular-nums whitespace-nowrap">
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
        </div>
      )}
    </div>
  );
}
