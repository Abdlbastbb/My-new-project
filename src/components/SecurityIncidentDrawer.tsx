import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileSearch,
  KeyRound,
  PauseCircle,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import {
  canTransitionIncidentStatus,
  type IncidentStatus,
  type ResponseActionType,
  type SecurityIncidentRecord,
} from '../lib/securityIntelligence';
import { useSentinel, type IncidentDetailBundle } from '../lib/sentinelStore';
import { DetailDrawer, SegmentedTabs } from './SentinelPrimitives';
import { RiskLevelLabel, formatRelativeTime } from './StatusText';

const INCIDENT_STATUS_ORDER: IncidentStatus[] = [
  'detected',
  'investigating',
  'confirmed',
  'contained',
  'resolved',
  'closed',
];

const STATUS_STYLE: Record<IncidentStatus, string> = {
  detected: 'text-red-300',
  investigating: 'text-amber-300',
  confirmed: 'text-orange-300',
  contained: 'text-cyan-300',
  resolved: 'text-emerald-300',
  closed: 'text-slate-400',
};

export function SecurityIncidentDrawer({
  incidentId,
  onClose,
  onInspectAgent,
}: {
  incidentId: string | null;
  onClose: () => void;
  onInspectAgent: (agentId: string) => void;
}) {
  const {
    workspace,
    userRole,
    fetchIncidentDetail,
    updateIncident,
    executeSecurityResponse,
    approveSecurityResponse,
    rollbackSecurityResponse,
  } = useSentinel();

  const [detail, setDetail] = useState<IncidentDetailBundle | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{
    tone: 'ok' | 'err' | 'pending';
    text: string;
  } | null>(null);
  const [activeTab, setActiveTab] = useState<'timeline' | 'events' | 'executions' | 'auth'>(
    'timeline'
  );
  const [nextStatus, setNextStatus] = useState<IncidentStatus>('investigating');
  const [assigneeUid, setAssigneeUid] = useState<string>('');
  const [noteText, setNoteText] = useState('');
  const [responseReason, setResponseReason] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const loadDetail = async (id: string) => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await fetchIncidentDetail(id);
      setDetail(data);
      setNextStatus(data.incident.status);
      setAssigneeUid(data.incident.assigneeUid || '');
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load incident evidence.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!incidentId) {
      setDetail(null);
      setActionFeedback(null);
      setNoteText('');
      return;
    }
    loadDetail(incidentId);
  }, [incidentId]);

  const validNextStatuses = useMemo(() => {
    if (!detail) return [];
    return INCIDENT_STATUS_ORDER.filter((s) =>
      canTransitionIncidentStatus(detail.incident.status, s)
    );
  }, [detail]);

  if (!incidentId) return null;

  const incident: SecurityIncidentRecord | undefined = detail?.incident;
  const primaryAgentId = incident?.agentIds[0];
  const primaryAgent = primaryAgentId
    ? workspace?.agents.find((a) => a.id === primaryAgentId)
    : undefined;
  const canOperate = userRole === 'operator' || userRole === 'admin';
  const isAdmin = userRole === 'admin';

  const handleSaveTriage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!incident || !canOperate) return;
    setBusyAction('triage');
    setActionFeedback(null);
    try {
      const member = workspace?.members.find((m) => m.uid === assigneeUid);
      const patch: {
        status?: IncidentStatus;
        assigneeUid?: string | null;
        assigneeEmail?: string | null;
        note?: string;
      } = {};
      if (nextStatus !== incident.status) patch.status = nextStatus;
      if ((assigneeUid || '') !== (incident.assigneeUid || '')) {
        patch.assigneeUid = assigneeUid || null;
        patch.assigneeEmail = member?.email || null;
      }
      if (noteText.trim()) patch.note = noteText.trim();
      await updateIncident(incident.id, patch);
      setNoteText('');
      setActionFeedback({ tone: 'ok', text: 'Incident triage record updated and hash-audited.' });
      await loadDetail(incident.id);
    } catch (err) {
      setActionFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Failed to update incident.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunResponse = async (
    actionType: ResponseActionType,
    targetType: 'agent' | 'incident',
    targetId: string
  ) => {
    if (!incident) return;
    setBusyAction(actionType);
    setActionFeedback(null);
    try {
      const { response } = await executeSecurityResponse({
        actionType,
        targetType,
        targetId,
        incidentId: incident.id,
        reason:
          responseReason.trim() ||
          `Triggered from incident "${incident.title}" (${incident.pattern})`,
      });
      setActionFeedback({
        tone: response.status === 'pending_approval' ? 'pending' : 'ok',
        text: response.outcomeDetail,
      });
      await loadDetail(incident.id);
    } catch (err) {
      setActionFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Response action rejected.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleApproveResponse = async (
    responseId: string,
    decision: 'approved' | 'rejected'
  ) => {
    if (!incident) return;
    setBusyAction(`apr_${responseId}`);
    setActionFeedback(null);
    try {
      const updated = await approveSecurityResponse(responseId, decision);
      setActionFeedback({ tone: 'ok', text: updated.outcomeDetail });
      await loadDetail(incident.id);
    } catch (err) {
      setActionFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Approval failed.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRollbackResponse = async (responseId: string) => {
    if (!incident) return;
    setBusyAction(`rb_${responseId}`);
    setActionFeedback(null);
    try {
      const res = await rollbackSecurityResponse(
        responseId,
        responseReason.trim() || 'Rolled back during incident investigation'
      );
      setActionFeedback({ tone: 'ok', text: res.summary });
      await loadDetail(incident.id);
    } catch (err) {
      setActionFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Rollback failed.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <DetailDrawer
      open={Boolean(incidentId)}
      title={incident ? incident.title : 'Incident Investigation'}
      subtitle={
        incident
          ? `${incident.id} · ${incident.pattern} · Confidence: ${incident.confidenceLabel}`
          : incidentId
      }
      onClose={onClose}
    >
      {loading && !detail ? (
        <p className="text-xs text-slate-400">Loading correlated evidence bundle...</p>
      ) : loadError ? (
        <div className="bg-red-950/30 border border-red-800/60 rounded p-3 text-xs text-red-200">
          {loadError}
        </div>
      ) : incident && detail ? (
        <div className="space-y-5 text-xs">
          {/* Top summary bar */}
          <div className="bg-[#0D1322] border border-slate-800/80 rounded-lg p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 flex-wrap">
                <RiskLevelLabel level={incident.severity} />
                <span className="text-slate-600" aria-hidden="true">·</span>
                <span className={`font-mono uppercase font-medium ${STATUS_STYLE[incident.status]}`}>
                  {incident.status}
                </span>
                <span className="text-slate-600" aria-hidden="true">·</span>
                <span className="font-mono text-slate-400 tabular-nums">
                  {incident.correlatedEventIds.length} evt · {incident.correlatedExecutionIds.length} exe ·{' '}
                  {incident.correlatedAuthFailureIds.length} auth
                </span>
              </div>
              <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                Updated {formatRelativeTime(incident.updatedAtMs)}
              </span>
            </div>

            <p className="text-slate-200 leading-relaxed">{incident.detectionReason}</p>

            {incident.evidence.length > 0 && (
              <div className="border-t border-slate-800/70 pt-2.5 space-y-1">
                <p className="font-mono text-[10px] uppercase tracking-wider text-slate-500">
                  Correlated Evidence Signals
                </p>
                <ul className="space-y-1 text-slate-300 font-mono text-[11px]">
                  {incident.evidence.map((line, i) => (
                    <li key={`${incident.id}-ev-${i}`}>• {line}</li>
                  ))}
                </ul>
              </div>
            )}

            {incident.agentNames.length > 0 && primaryAgentId && (
              <div className="border-t border-slate-800/70 pt-2.5 flex flex-wrap items-center justify-between gap-2">
                <span className="text-slate-400">
                  Affected Agents:{' '}
                  <span className="text-slate-100 font-medium">{incident.agentNames.join(', ')}</span>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onInspectAgent(primaryAgentId);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded text-[11px]"
                >
                  <FileSearch className="w-3 h-3" />
                  <span>Open Agent Profile</span>
                </button>
              </div>
            )}
          </div>

          {actionFeedback && (
            <div
              className={`rounded-md border p-3 text-xs ${
                actionFeedback.tone === 'err'
                  ? 'bg-red-950/30 border-red-800/60 text-red-200'
                  : actionFeedback.tone === 'pending'
                    ? 'bg-amber-950/30 border-amber-700/60 text-amber-200'
                    : 'bg-emerald-950/30 border-emerald-800/60 text-emerald-200'
              }`}
            >
              {actionFeedback.text}
            </div>
          )}

          {/* Triage & Lifecycle Controls */}
          <form
            onSubmit={handleSaveTriage}
            className="bg-[#0D1322] border border-slate-800/80 rounded-lg p-4 space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <p className="font-display text-xs font-semibold text-slate-100 flex items-center gap-1.5">
                <UserCheck className="w-3.5 h-3.5 text-blue-400" />
                <span>Lifecycle Triage & Analyst Notes</span>
              </p>
              {!canOperate && (
                <span className="font-mono text-[10px] text-slate-500">
                  Read-only (requires operator+)
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="space-y-1 block">
                <span className="text-[11px] text-slate-400 block">Lifecycle Status</span>
                <select
                  aria-label="Incident lifecycle status"
                  disabled={!canOperate}
                  value={nextStatus}
                  onChange={(e) => setNextStatus(e.target.value as IncidentStatus)}
                  className="w-full px-2.5 py-1.5 bg-[#070B14] border border-slate-700 rounded text-slate-200"
                >
                  {validNextStatuses.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1 block">
                <span className="text-[11px] text-slate-400 block">Assigned Operator</span>
                <select
                  aria-label="Incident assignee"
                  disabled={!canOperate}
                  value={assigneeUid}
                  onChange={(e) => setAssigneeUid(e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-[#070B14] border border-slate-700 rounded text-slate-200"
                >
                  <option value="">Unassigned</option>
                  {workspace?.members.map((m) => (
                    <option key={m.uid} value={m.uid}>
                      {m.displayName} ({m.role})
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="space-y-1 block">
              <span className="text-[11px] text-slate-400 block">Investigation Note</span>
              <textarea
                rows={2}
                disabled={!canOperate}
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
                placeholder="Document containment rationale, root cause, or false-positive verification..."
                className="w-full px-2.5 py-1.5 bg-[#070B14] border border-slate-700 rounded text-slate-200 placeholder:text-slate-600"
              />
            </label>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={!canOperate || busyAction === 'triage'}
                className="px-3 py-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white font-medium rounded"
              >
                {busyAction === 'triage' ? 'Saving...' : 'Update Incident Record'}
              </button>
            </div>
          </form>

          {/* Controlled Containment Actions */}
          <div className="bg-[#0D1322] border border-slate-800/80 rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="font-display text-xs font-semibold text-slate-100 flex items-center gap-1.5">
                <ShieldAlert className="w-3.5 h-3.5 text-amber-400" />
                <span>Controlled Containment & Escalation</span>
              </p>
              <span className="font-mono text-[10px] text-slate-500">
                Audited & policy-enforced
              </span>
            </div>

            <input
              type="text"
              value={responseReason}
              onChange={(e) => setResponseReason(e.target.value)}
              placeholder="Optional operator justification for response / rollback..."
              className="w-full px-2.5 py-1.5 bg-[#070B14] border border-slate-700 rounded text-slate-200 placeholder:text-slate-600"
            />

            <div className="flex flex-wrap gap-2">
              {primaryAgent && primaryAgent.status === 'ACTIVE' && (
                <button
                  type="button"
                  disabled={!canOperate || busyAction !== null}
                  onClick={() => handleRunResponse('suspend_agent', 'agent', primaryAgent.id)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-200 rounded disabled:opacity-40"
                >
                  <PauseCircle className="w-3.5 h-3.5" />
                  <span>Suspend Agent</span>
                </button>
              )}
              {primaryAgent && (
                <button
                  type="button"
                  disabled={!isAdmin || busyAction !== null}
                  title={isAdmin ? 'Admin action' : 'Requires admin role'}
                  onClick={() =>
                    handleRunResponse('require_additional_approval', 'agent', primaryAgent.id)
                  }
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-blue-500/15 hover:bg-blue-500/25 border border-blue-500/35 text-blue-200 rounded disabled:opacity-40"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>Add Approval Guardrail</span>
                </button>
              )}
              {primaryAgent && (
                <button
                  type="button"
                  disabled={!isAdmin || busyAction !== null}
                  title={isAdmin ? 'Admin action' : 'Requires admin role'}
                  onClick={() => handleRunResponse('revoke_capability', 'agent', primaryAgent.id)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-orange-500/15 hover:bg-orange-500/25 border border-orange-500/35 text-orange-200 rounded disabled:opacity-40"
                >
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>Revoke High-Risk Scopes</span>
                </button>
              )}
              {primaryAgent && !primaryAgent.keyRevoked && (
                <button
                  type="button"
                  disabled={!isAdmin || busyAction !== null}
                  title={isAdmin ? 'Irreversible admin action' : 'Requires admin role'}
                  onClick={() => handleRunResponse('disable_api_key', 'agent', primaryAgent.id)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-red-600/20 hover:bg-red-600/35 border border-red-500/40 text-red-200 rounded disabled:opacity-40"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>Revoke API Key</span>
                </button>
              )}
              <button
                type="button"
                disabled={!canOperate || busyAction !== null}
                onClick={() => handleRunResponse('escalate_incident', 'incident', incident.id)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded disabled:opacity-40"
              >
                <Clock className="w-3.5 h-3.5" />
                <span>Escalate</span>
              </button>
            </div>
          </div>

          {/* Linked Responses (Pending Approvals & Rollbacks) */}
          {detail.responses.length > 0 && (
            <div className="bg-[#0D1322] border border-slate-800/80 rounded-lg p-4 space-y-2.5">
              <p className="font-display text-xs font-semibold text-slate-100">
                Response Actions ({detail.responses.length})
              </p>
              <div className="divide-y divide-slate-800/70">
                {detail.responses.map((rsp) => (
                  <div key={rsp.id} className="py-2.5 first:pt-0 last:pb-0 space-y-1.5">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="font-mono text-slate-100">
                        {rsp.actionType} · <span className="text-cyan-300">{rsp.status}</span>
                      </span>
                      <span className="font-mono text-[10px] text-slate-500">
                        {rsp.triggerSource} · {formatRelativeTime(rsp.updatedAtMs)}
                      </span>
                    </div>
                    <p className="text-slate-300">{rsp.outcomeDetail}</p>
                    <div className="flex flex-wrap gap-2 pt-1">
                      {rsp.status === 'pending_approval' && isAdmin && (
                        <>
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={() => handleApproveResponse(rsp.id, 'approved')}
                            className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-600/25 hover:bg-emerald-600/40 text-emerald-200 border border-emerald-500/40 rounded text-[11px]"
                          >
                            <CheckCircle2 className="w-3 h-3" />
                            <span>Approve & Execute</span>
                          </button>
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={() => handleApproveResponse(rsp.id, 'rejected')}
                            className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded text-[11px]"
                          >
                            Reject
                          </button>
                        </>
                      )}
                      {rsp.status === 'executed' && rsp.reversible && canOperate && (
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => handleRollbackResponse(rsp.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 border border-amber-500/35 rounded text-[11px]"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>Rollback</span>
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Evidence Inspector Tabs */}
          <div className="space-y-3">
            <SegmentedTabs
              ariaLabel="Incident evidence tabs"
              value={activeTab}
              onChange={setActiveTab}
              tabs={[
                { id: 'timeline', label: 'Timeline', count: incident.timeline.length },
                { id: 'events', label: 'Events', count: detail.relatedEvents.length },
                {
                  id: 'executions',
                  label: 'Executions & Approvals',
                  count: detail.relatedExecutions.length + detail.relatedApprovals.length,
                },
                { id: 'auth', label: 'Auth Failures', count: detail.relatedAuthFailures.length },
              ]}
            />

            {activeTab === 'timeline' && (
              <div className="space-y-2">
                {incident.timeline.map((item) => (
                  <div
                    key={item.id}
                    className="bg-[#0D1322] border border-slate-800/80 rounded p-3 space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                      <span className="text-blue-300">{item.action}</span>
                      <span className="text-slate-500">{formatRelativeTime(item.atMs)}</span>
                    </div>
                    <p className="text-slate-200">{item.detail}</p>
                    <p className="text-[10px] text-slate-500">Actor: {item.actor}</p>
                  </div>
                ))}
                {incident.notes.length > 0 && (
                  <div className="pt-2 space-y-1.5">
                    <p className="font-mono text-[10px] uppercase text-slate-500">Analyst Notes</p>
                    {incident.notes.map((n) => (
                      <div
                        key={n.id}
                        className="bg-[#0D1322] border border-slate-800/80 rounded p-3 space-y-1"
                      >
                        <div className="flex items-center justify-between font-mono text-[10px] text-slate-400">
                          <span>{n.authorEmail}</span>
                          <span>{formatRelativeTime(n.createdAtMs)}</span>
                        </div>
                        <p className="text-slate-200">{n.note}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'events' && (
              <div className="divide-y divide-slate-800/70 bg-[#0D1322] border border-slate-800/80 rounded">
                {detail.relatedEvents.length === 0 ? (
                  <p className="p-4 text-slate-500">No linked telemetry events recorded.</p>
                ) : (
                  detail.relatedEvents.map((ev) => (
                    <div key={ev.id} className="p-3 space-y-1">
                      <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                        <span className="text-slate-100">
                          {ev.toolName} · <span className="text-cyan-300">{ev.decision}</span>
                        </span>
                        <RiskLevelLabel level={ev.riskLevel} />
                      </div>
                      <p className="font-mono text-[11px] text-slate-400 break-all">
                        Target: {ev.targetResource} · Cost: ${ev.estimatedCostUsd.toFixed(4)}
                      </p>
                    </div>
                  ))
                )}
              </div>
            )}

            {activeTab === 'executions' && (
              <div className="divide-y divide-slate-800/70 bg-[#0D1322] border border-slate-800/80 rounded">
                {detail.relatedExecutions.length === 0 && detail.relatedApprovals.length === 0 ? (
                  <p className="p-4 text-slate-500">No linked protected executions or approvals.</p>
                ) : (
                  <>
                    {detail.relatedExecutions.map((ex) => (
                      <div key={ex.id} className="p-3 space-y-1 font-mono text-[11px]">
                        <div className="flex justify-between">
                          <span className="text-slate-100">
                            {ex.id} · {ex.toolName}
                          </span>
                          <span className="text-amber-300">{ex.state}</span>
                        </div>
                        <p className="text-slate-400">{ex.reason}</p>
                      </div>
                    ))}
                    {detail.relatedApprovals.map((ap) => (
                      <div key={ap.id} className="p-3 space-y-1 font-mono text-[11px]">
                        <div className="flex justify-between">
                          <span className="text-slate-100">
                            {ap.id} · {ap.toolName}
                          </span>
                          <span className="text-cyan-300">{ap.status}</span>
                        </div>
                        <p className="text-slate-400">{ap.justification}</p>
                      </div>
                    ))}
                  </>
                )}
              </div>
            )}

            {activeTab === 'auth' && (
              <div className="divide-y divide-slate-800/70 bg-[#0D1322] border border-slate-800/80 rounded">
                {detail.relatedAuthFailures.length === 0 ? (
                  <p className="p-4 text-slate-500">No linked authentication failures recorded.</p>
                ) : (
                  detail.relatedAuthFailures.map((f) => (
                    <div key={f.id} className="p-3 space-y-1 font-mono text-[11px]">
                      <div className="flex justify-between text-red-300">
                        <span>{f.reason}</span>
                        <span>{formatRelativeTime(f.createdAtMs)}</span>
                      </div>
                      <p className="text-slate-400">
                        IP: {f.clientIp} · Code: {f.code}
                        {f.agentName ? ` · Agent: ${f.agentName}` : ''}
                      </p>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </div>
      ) : null}
    </DetailDrawer>
  );
}
