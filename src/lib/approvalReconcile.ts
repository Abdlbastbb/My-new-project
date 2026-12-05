import type { ActivityEventRecord, ApprovalRequestRecord, EventDecision } from './sentinelEngine';

export interface ReconciledApprovalUpdate {
  approval: ApprovalRequestRecord;
  eventId: string;
  eventDecision: EventDecision | null;
}

export interface ReconcileWorkspaceApprovalsResult {
  approvals: ApprovalRequestRecord[];
  events: ActivityEventRecord[];
  changed: boolean;
  reconciledUpdates: ReconciledApprovalUpdate[];
}

function deriveEventDecisionForApproval(
  status: ApprovalRequestRecord['status']
): EventDecision | null {
  if (status === 'approved') return 'allowed';
  if (status === 'rejected' || status === 'expired') return 'blocked';
  return null;
}

function approvalsDiffer(
  local: ApprovalRequestRecord,
  authoritative: ApprovalRequestRecord
): boolean {
  return (
    local.status !== authoritative.status ||
    local.executionOutcome !== authoritative.executionOutcome ||
    (local.executionReceipt || '') !== (authoritative.executionReceipt || '') ||
    (local.decidedByUid || '') !== (authoritative.decidedByUid || '') ||
    (local.decidedByEmail || '') !== (authoritative.decidedByEmail || '') ||
    (local.decisionNote || '') !== (authoritative.decisionNote || '')
  );
}

/**
 * Reconciles client-side approvals and linked event decisions against authoritative
 * server-side approvals returned by /api/v1/gateway/sync or 409 conflict responses.
 * Returns `changed: false` when local state already matches so React effects never loop.
 */
export function reconcileWorkspaceApprovals(
  localApprovals: ApprovalRequestRecord[],
  localEvents: ActivityEventRecord[],
  serverApprovals: ApprovalRequestRecord[]
): ReconcileWorkspaceApprovalsResult {
  if (!Array.isArray(serverApprovals) || serverApprovals.length === 0) {
    return {
      approvals: localApprovals,
      events: localEvents,
      changed: false,
      reconciledUpdates: [],
    };
  }

  const serverById = new Map<string, ApprovalRequestRecord>();
  for (const sApr of serverApprovals) {
    if (sApr && typeof sApr.id === 'string') {
      serverById.set(sApr.id, sApr);
    }
  }

  let approvalsChanged = false;
  const reconciledUpdates: ReconciledApprovalUpdate[] = [];
  const nextApprovals = localApprovals.map((localApr) => {
    const serverApr = serverById.get(localApr.id);
    if (!serverApr || !approvalsDiffer(localApr, serverApr)) {
      return localApr;
    }
    approvalsChanged = true;
    const merged: ApprovalRequestRecord = {
      ...localApr,
      status: serverApr.status,
      executionOutcome: serverApr.executionOutcome,
      decidedByUid: serverApr.decidedByUid || localApr.decidedByUid,
      decidedByEmail: serverApr.decidedByEmail || localApr.decidedByEmail,
      decisionNote: serverApr.decisionNote || localApr.decisionNote,
      executionReceipt: serverApr.executionReceipt ?? localApr.executionReceipt,
      expiresAtMs:
        typeof serverApr.expiresAtMs === 'number' ? serverApr.expiresAtMs : localApr.expiresAtMs,
      updatedAtMs:
        typeof serverApr.updatedAtMs === 'number' ? serverApr.updatedAtMs : localApr.updatedAtMs,
    };
    reconciledUpdates.push({
      approval: merged,
      eventId: merged.eventId,
      eventDecision: deriveEventDecisionForApproval(merged.status),
    });
    return merged;
  });

  // Add any server-only approvals missing locally (e.g., created by another tab or external call)
  const localIds = new Set(localApprovals.map((a) => a.id));
  const extraServerApprovals: ApprovalRequestRecord[] = [];
  for (const sApr of serverById.values()) {
    if (!localIds.has(sApr.id)) {
      approvalsChanged = true;
      extraServerApprovals.push(sApr);
      reconciledUpdates.push({
        approval: sApr,
        eventId: sApr.eventId,
        eventDecision: deriveEventDecisionForApproval(sApr.status),
      });
    }
  }

  const combinedApprovals =
    extraServerApprovals.length > 0
      ? [...extraServerApprovals, ...nextApprovals].sort((a, b) => b.createdAtMs - a.createdAtMs)
      : nextApprovals;

  const eventDecisionById = new Map<string, EventDecision>();
  for (const apr of combinedApprovals) {
    const derived = deriveEventDecisionForApproval(apr.status);
    if (derived && apr.eventId) {
      eventDecisionById.set(apr.eventId, derived);
    }
  }

  let eventsChanged = false;
  const nextEvents = localEvents.map((evt) => {
    const nextDecision = eventDecisionById.get(evt.id);
    if (nextDecision && evt.decision === 'pending_approval' && evt.decision !== nextDecision) {
      eventsChanged = true;
      return { ...evt, decision: nextDecision };
    }
    return evt;
  });

  return {
    approvals: approvalsChanged ? combinedApprovals : localApprovals,
    events: eventsChanged ? nextEvents : localEvents,
    changed: approvalsChanged || eventsChanged,
    reconciledUpdates,
  };
}

export function applySingleApprovalReconcile(
  localApprovals: ApprovalRequestRecord[],
  localEvents: ActivityEventRecord[],
  authoritativeApproval: ApprovalRequestRecord
): ReconcileWorkspaceApprovalsResult {
  return reconcileWorkspaceApprovals(localApprovals, localEvents, [authoritativeApproval]);
}
