import crypto from 'node:crypto';
import type {
  ActionCategory,
  ActivityEventRecord,
  AgentBehaviorBaseline,
  AgentRecord,
  ApprovalRequestRecord,
  AuditLogRecord,
  IntegrationRecord,
  MemberRole,
  OrganizationRecord,
  PolicyRecord,
  ProtectedExecutionRecord,
  RiskLevel,
} from '../../src/lib/sentinelEngine.ts';
import {
  buildIntelligenceOverview,
  canTransitionIncidentStatus,
  correlateSecurityEvents,
  createDefaultResponsePolicy,
  mergeCorrelatedIncidents,
  type IncidentStatus,
  type OrgResponsePolicy,
  type ResponseActionType,
  type ResponseMode,
  type ResponseRollbackSnapshot,
  type SecurityAuthFailureRecord,
  type SecurityIncidentRecord,
  type SecurityRecommendation,
  type SecurityResponseRecord,
} from '../../src/lib/securityIntelligence.ts';

export interface IntelligenceOrgContext {
  organization: OrganizationRecord;
  agents: AgentRecord[];
  policies: PolicyRecord[];
  approvals: Map<string, ApprovalRequestRecord>;
  executions: Map<string, ProtectedExecutionRecord>;
  baselines: Map<string, AgentBehaviorBaseline>;
  events: ActivityEventRecord[];
  integrations?: IntegrationRecord[];
  incidents: SecurityIncidentRecord[];
  responsePolicy: OrgResponsePolicy;
  securityResponses: SecurityResponseRecord[];
  failedAuthRecords: SecurityAuthFailureRecord[];
}

export interface PersistedIntelligenceSnapshot {
  incidents?: SecurityIncidentRecord[];
  responsePolicy?: OrgResponsePolicy;
  securityResponses?: SecurityResponseRecord[];
  failedAuthRecords?: SecurityAuthFailureRecord[];
}

export type AuditAppender = (entry: {
  actorUid: string;
  actorEmail: string;
  action: string;
  targetType: AuditLogRecord['targetType'];
  targetId: string;
  severity: RiskLevel;
  summary: string;
  correlationId?: string;
}) => Promise<AuditLogRecord>;

export type OperatorNotifier = (eventType: string, summary: string) => { queued: number };

const VALID_RESPONSE_MODES = new Set<ResponseMode>([
  'monitor_only',
  'recommend',
  'require_approval',
  'controlled_auto',
]);

const VALID_RESPONSE_ACTIONS = new Set<ResponseActionType>([
  'suspend_agent',
  'revoke_capability',
  'disable_api_key',
  'require_additional_approval',
  'escalate_incident',
  'notify_operators',
]);

const VALID_ACTION_CATEGORIES = new Set<ActionCategory>([
  'data_read',
  'data_export',
  'financial_tx',
  'credential_access',
  'code_exec',
  'external_api',
  'system_config',
]);

const ADMIN_ONLY_RESPONSE_ACTIONS = new Set<ResponseActionType>([
  'revoke_capability',
  'disable_api_key',
  'require_additional_approval',
]);

function makeIntelId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

export function hydrateIntelligenceState(
  orgId: string,
  snap?: PersistedIntelligenceSnapshot,
  nowMs = Date.now()
): {
  incidents: SecurityIncidentRecord[];
  responsePolicy: OrgResponsePolicy;
  securityResponses: SecurityResponseRecord[];
  failedAuthRecords: SecurityAuthFailureRecord[];
} {
  const defaultPolicy = createDefaultResponsePolicy(orgId, nowMs);
  const rp = snap?.responsePolicy;
  const responsePolicy: OrgResponsePolicy =
    rp && VALID_RESPONSE_MODES.has(rp.mode)
      ? {
          ...defaultPolicy,
          ...rp,
          orgId,
          enabledActions: Array.isArray(rp.enabledActions)
            ? rp.enabledActions.filter((a): a is ResponseActionType => VALID_RESPONSE_ACTIONS.has(a))
            : defaultPolicy.enabledActions,
        }
      : defaultPolicy;

  return {
    incidents: Array.isArray(snap?.incidents) ? snap!.incidents.slice(0, 250) : [],
    responsePolicy,
    securityResponses: Array.isArray(snap?.securityResponses)
      ? snap!.securityResponses.slice(0, 300)
      : [],
    failedAuthRecords: Array.isArray(snap?.failedAuthRecords)
      ? snap!.failedAuthRecords.slice(0, 300)
      : [],
  };
}

export function exportIntelligenceSnapshot(
  ctx: Pick<
    IntelligenceOrgContext,
    'incidents' | 'responsePolicy' | 'securityResponses' | 'failedAuthRecords'
  >
): PersistedIntelligenceSnapshot {
  return {
    incidents: ctx.incidents.slice(0, 250),
    responsePolicy: ctx.responsePolicy,
    securityResponses: ctx.securityResponses.slice(0, 300),
    failedAuthRecords: ctx.failedAuthRecords.slice(0, 300),
  };
}

export function recordOrgAuthFailure(
  ctx: IntelligenceOrgContext,
  failure: Omit<SecurityAuthFailureRecord, 'id' | 'orgId'>
): SecurityAuthFailureRecord {
  const rec: SecurityAuthFailureRecord = {
    id: makeIntelId('authf'),
    orgId: ctx.organization.id,
    ...failure,
  };
  ctx.failedAuthRecords.unshift(rec);
  if (ctx.failedAuthRecords.length > 300) {
    ctx.failedAuthRecords.length = 300;
  }
  return rec;
}

export async function runTelemetryCorrelation(params: {
  ctx: IntelligenceOrgContext;
  allowAutoResponse: boolean;
  actorUid?: string;
  actorEmail?: string;
  appendAuditLog: AuditAppender;
  notifyOperators: OperatorNotifier;
  nowMs?: number;
}): Promise<{
  incidents: SecurityIncidentRecord[];
  createdIds: string[];
  updatedIds: string[];
  autoResponsesTriggered: SecurityResponseRecord[];
}> {
  const nowMs = params.nowMs ?? Date.now();
  const candidates = correlateSecurityEvents({
    organization: params.ctx.organization,
    agents: params.ctx.agents,
    policies: params.ctx.policies,
    events: params.ctx.events,
    executions: Array.from(params.ctx.executions.values()),
    approvals: Array.from(params.ctx.approvals.values()),
    baselines: params.ctx.baselines,
    failedAuths: params.ctx.failedAuthRecords,
    incidents: params.ctx.incidents,
    nowMs,
  });

  const merged = mergeCorrelatedIncidents({
    orgId: params.ctx.organization.id,
    existingIncidents: params.ctx.incidents,
    candidates,
    nowMs,
    makeId: makeIntelId,
  });
  params.ctx.incidents = merged.incidents;

  const autoResponsesTriggered: SecurityResponseRecord[] = [];
  if (
    params.allowAutoResponse &&
    (params.ctx.responsePolicy.mode === 'controlled_auto' ||
      params.ctx.responsePolicy.mode === 'require_approval') &&
    merged.createdIds.length > 0
  ) {
    const oneHourAgo = nowMs - 3_600_000;
    let recentAutoCount = params.ctx.securityResponses.filter(
      (r) =>
        r.triggerSource === 'automated' &&
        r.status === 'executed' &&
        r.createdAtMs >= oneHourAgo
    ).length;

    const minSeverityRank = params.ctx.responsePolicy.autoContainSeverity === 'CRITICAL' ? 4 : 3;
    const rankMap: Record<RiskLevel, number> = { LOW: 1, MEDIUM: 2, HIGH: 3, CRITICAL: 4 };

    for (const newId of merged.createdIds) {
      if (recentAutoCount >= params.ctx.responsePolicy.maxAutoActionsPerHour) break;
      const incident = params.ctx.incidents.find((i) => i.id === newId);
      if (!incident || rankMap[incident.severity] < minSeverityRank) continue;
      if (
        params.ctx.securityResponses.some(
          (r) => r.incidentId === incident.id && r.status === 'pending_approval'
        )
      ) {
        continue;
      }

      const primaryAgentId = incident.agentIds[0];
      const primaryAgent = primaryAgentId
        ? params.ctx.agents.find((a) => a.id === primaryAgentId)
        : undefined;

      // Choose the safest permitted containment action from org policy allowlist
      let chosenAction: ResponseActionType | null = null;
      if (
        primaryAgent &&
        primaryAgent.status === 'ACTIVE' &&
        params.ctx.responsePolicy.enabledActions.includes('suspend_agent')
      ) {
        chosenAction = 'suspend_agent';
      } else if (params.ctx.responsePolicy.enabledActions.includes('notify_operators')) {
        chosenAction = 'notify_operators';
      }

      if (!chosenAction) continue;
      const execResult = await executeControlledSecurityResponse({
        ctx: params.ctx,
        actorUid: params.actorUid ?? 'sentinel_auto_orchestrator',
        actorEmail: params.actorEmail ?? 'autonomous-response@sentinel.local',
        actorRole: 'admin',
        actionType: chosenAction,
        targetType: primaryAgent && chosenAction !== 'notify_operators' ? 'agent' : 'incident',
        targetId:
          primaryAgent && chosenAction !== 'notify_operators' ? primaryAgent.id : incident.id,
        incidentId: incident.id,
        reason: `Controlled automated containment (${incident.pattern}: ${incident.title})`,
        triggerSource: 'automated',
        appendAuditLog: params.appendAuditLog,
        notifyOperators: params.notifyOperators,
        nowMs,
      });
      if (execResult.ok && execResult.response) {
        autoResponsesTriggered.push(execResult.response);
        if (execResult.response.status === 'executed') {
          recentAutoCount += 1;
        }
      }
    }
  }

  return {
    incidents: params.ctx.incidents,
    createdIds: merged.createdIds,
    updatedIds: merged.updatedIds,
    autoResponsesTriggered,
  };
}

export function getIntelligenceSummaryAndRecommendations(
  ctx: IntelligenceOrgContext,
  nowMs = Date.now()
) {
  return buildIntelligenceOverview({
    organization: ctx.organization,
    agents: ctx.agents,
    policies: ctx.policies,
    events: ctx.events,
    executions: Array.from(ctx.executions.values()),
    approvals: Array.from(ctx.approvals.values()),
    baselines: ctx.baselines,
    failedAuths: ctx.failedAuthRecords,
    incidents: ctx.incidents,
    responsePolicy: ctx.responsePolicy,
    nowMs,
  });
}

export async function updateIncidentRecord(params: {
  ctx: IntelligenceOrgContext;
  incidentId: string;
  actorUid: string;
  actorEmail: string;
  status?: IncidentStatus;
  assigneeUid?: string | null;
  assigneeEmail?: string | null;
  note?: string;
  appendAuditLog: AuditAppender;
  nowMs?: number;
}): Promise<
  | { ok: true; incident: SecurityIncidentRecord }
  | { ok: false; status: number; code: string; error: string }
> {
  const nowMs = params.nowMs ?? Date.now();
  const incident = params.ctx.incidents.find((i) => i.id === params.incidentId);
  if (!incident) {
    return { ok: false, status: 404, code: 'INCIDENT_NOT_FOUND', error: 'Security incident not found.' };
  }

  const actionsTaken: string[] = [];
  if (params.status !== undefined) {
    if (!canTransitionIncidentStatus(incident.status, params.status)) {
      return {
        ok: false,
        status: 409,
        code: 'INVALID_INCIDENT_TRANSITION',
        error: `Cannot transition incident from "${incident.status}" to "${params.status}".`,
      };
    }
    if (params.status !== incident.status) {
      const prev = incident.status;
      incident.status = params.status;
      incident.timeline.unshift({
        id: makeIntelId('itl'),
        atMs: nowMs,
        actor: params.actorEmail,
        action: 'STATUS_CHANGED',
        detail: `${prev} -> ${params.status}`,
      });
      actionsTaken.push(`status:${prev}->${params.status}`);
    }
  }

  if (params.assigneeUid !== undefined) {
    incident.assigneeUid = params.assigneeUid || undefined;
    incident.assigneeEmail = params.assigneeEmail || undefined;
    incident.timeline.unshift({
      id: makeIntelId('itl'),
      atMs: nowMs,
      actor: params.actorEmail,
      action: 'ASSIGNEE_UPDATED',
      detail: incident.assigneeEmail ? `Assigned to ${incident.assigneeEmail}` : 'Cleared assignee',
    });
    actionsTaken.push(`assignee:${incident.assigneeEmail || 'unassigned'}`);
  }

  if (typeof params.note === 'string' && params.note.trim().length > 0) {
    const cleanNote = params.note.trim().slice(0, 600);
    incident.notes.unshift({
      id: makeIntelId('not'),
      authorUid: params.actorUid,
      authorEmail: params.actorEmail,
      note: cleanNote,
      createdAtMs: nowMs,
    });
    incident.timeline.unshift({
      id: makeIntelId('itl'),
      atMs: nowMs,
      actor: params.actorEmail,
      action: 'NOTE_ADDED',
      detail: cleanNote.slice(0, 140),
    });
    actionsTaken.push('note_added');
  }

  if (actionsTaken.length === 0) {
    return {
      ok: false,
      status: 400,
      code: 'NO_CHANGES_SPECIFIED',
      error: 'Provide status, assignee, or note to update incident.',
    };
  }

  incident.updatedAtMs = nowMs;
  await params.appendAuditLog({
    actorUid: params.actorUid,
    actorEmail: params.actorEmail,
    action: 'INCIDENT_UPDATED',
    targetType: 'incident',
    targetId: incident.id,
    severity: incident.severity,
    summary: `Updated incident "${incident.title}" (${actionsTaken.join(', ')}).`,
  });

  return { ok: true, incident };
}

export async function updateOrgResponsePolicyRecord(params: {
  ctx: IntelligenceOrgContext;
  actorUid: string;
  actorEmail: string;
  patch: {
    mode?: ResponseMode;
    enabledActions?: ResponseActionType[];
    autoContainSeverity?: 'HIGH' | 'CRITICAL';
    maxAutoActionsPerHour?: number;
    requireApprovalForCriticalKeys?: boolean;
  };
  appendAuditLog: AuditAppender;
  nowMs?: number;
}): Promise<
  | { ok: true; responsePolicy: OrgResponsePolicy }
  | { ok: false; status: number; code: string; error: string }
> {
  const nowMs = params.nowMs ?? Date.now();
  const next: OrgResponsePolicy = { ...params.ctx.responsePolicy };

  if (params.patch.mode !== undefined) {
    if (!VALID_RESPONSE_MODES.has(params.patch.mode)) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_RESPONSE_MODE',
        error: 'mode must be monitor_only, recommend, require_approval, or controlled_auto.',
      };
    }
    next.mode = params.patch.mode;
  }

  if (params.patch.enabledActions !== undefined) {
    if (!Array.isArray(params.patch.enabledActions)) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_ENABLED_ACTIONS',
        error: 'enabledActions must be an array of valid response actions.',
      };
    }
    const invalid = params.patch.enabledActions.find((a) => !VALID_RESPONSE_ACTIONS.has(a));
    if (invalid) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_ENABLED_ACTIONS',
        error: `Unsupported response action "${String(invalid)}".`,
      };
    }
    next.enabledActions = Array.from(new Set(params.patch.enabledActions));
  }

  if (params.patch.autoContainSeverity !== undefined) {
    if (params.patch.autoContainSeverity !== 'HIGH' && params.patch.autoContainSeverity !== 'CRITICAL') {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_SEVERITY_THRESHOLD',
        error: 'autoContainSeverity must be HIGH or CRITICAL.',
      };
    }
    next.autoContainSeverity = params.patch.autoContainSeverity;
  }

  if (params.patch.maxAutoActionsPerHour !== undefined) {
    const val = Number(params.patch.maxAutoActionsPerHour);
    if (!Number.isFinite(val) || val < 0 || val > 100) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_RATE_CAP',
        error: 'maxAutoActionsPerHour must be between 0 and 100.',
      };
    }
    next.maxAutoActionsPerHour = Math.round(val);
  }

  if (params.patch.requireApprovalForCriticalKeys !== undefined) {
    next.requireApprovalForCriticalKeys = Boolean(params.patch.requireApprovalForCriticalKeys);
  }

  next.updatedAtMs = nowMs;
  next.updatedByEmail = params.actorEmail;
  params.ctx.responsePolicy = next;

  await params.appendAuditLog({
    actorUid: params.actorUid,
    actorEmail: params.actorEmail,
    action: 'RESPONSE_POLICY_UPDATED',
    targetType: 'policy',
    targetId: params.ctx.organization.id,
    severity: 'HIGH',
    summary: `Updated security response policy to mode="${next.mode}" (enabled=${next.enabledActions.join(',') || 'none'}, threshold=${next.autoContainSeverity}).`,
  });

  return { ok: true, responsePolicy: next };
}

function resolveResponseRbacRequirement(actionType: ResponseActionType): MemberRole {
  return ADMIN_ONLY_RESPONSE_ACTIONS.has(actionType) ? 'admin' : 'operator';
}

function roleSatisfies(actual: MemberRole, required: MemberRole): boolean {
  const rank: Record<MemberRole, number> = { viewer: 1, operator: 2, admin: 3 };
  return rank[actual] >= rank[required];
}

export async function executeControlledSecurityResponse(params: {
  ctx: IntelligenceOrgContext;
  actorUid: string;
  actorEmail: string;
  actorRole: MemberRole;
  actionType: ResponseActionType;
  targetType?: 'agent' | 'policy' | 'incident' | 'organization';
  targetId: string;
  incidentId?: string;
  recommendationId?: string;
  reason?: string;
  actionPayload?: Record<string, unknown>;
  triggerSource?: 'manual' | 'automated';
  bypassApprovalQueue?: boolean;
  existingPendingResponseId?: string;
  appendAuditLog: AuditAppender;
  notifyOperators: OperatorNotifier;
  nowMs?: number;
}): Promise<
  | { ok: true; httpStatus: 200 | 202; response: SecurityResponseRecord; recommendation?: SecurityRecommendation }
  | { ok: false; status: number; code: string; error: string; response?: SecurityResponseRecord }
> {
  const nowMs = params.nowMs ?? Date.now();
  if (!VALID_RESPONSE_ACTIONS.has(params.actionType)) {
    return { ok: false, status: 400, code: 'INVALID_ACTION_TYPE', error: 'Unsupported security response action.' };
  }

  const requiredRole = resolveResponseRbacRequirement(params.actionType);
  if (!roleSatisfies(params.actorRole, requiredRole)) {
    return {
      ok: false,
      status: 403,
      code: 'RBAC_DENIED',
      error: `Action "${params.actionType}" requires "${requiredRole}" privileges.`,
    };
  }

  const triggerSource = params.triggerSource ?? 'manual';
  const mode = params.ctx.responsePolicy.mode;
  const reason = (params.reason || `Security response action ${params.actionType}`).trim().slice(0, 400);

  // Resolve target entity inside org (enforces org boundary cleanly)
  const incident = params.incidentId
    ? params.ctx.incidents.find((i) => i.id === params.incidentId)
    : params.targetType === 'incident'
      ? params.ctx.incidents.find((i) => i.id === params.targetId)
      : undefined;

  if (params.incidentId && !incident) {
    return { ok: false, status: 404, code: 'INCIDENT_NOT_FOUND', error: 'Target incident not found.' };
  }

  const needsAgent =
    params.actionType === 'suspend_agent' ||
    params.actionType === 'revoke_capability' ||
    params.actionType === 'disable_api_key' ||
    params.actionType === 'require_additional_approval';

  const targetAgent = needsAgent ? params.ctx.agents.find((a) => a.id === params.targetId) : undefined;
  if (needsAgent && !targetAgent) {
    return { ok: false, status: 404, code: 'AGENT_NOT_FOUND', error: 'Target agent not found in organization.' };
  }

  const resolvedTargetType: SecurityResponseRecord['targetType'] =
    params.targetType ?? (needsAgent ? 'agent' : incident ? 'incident' : 'organization');
  const resolvedTargetName = targetAgent?.name ?? incident?.title ?? params.ctx.organization.name;

  // Enforce Automated Mode Policy Constraints
  if (triggerSource === 'automated') {
    if (mode === 'monitor_only' || mode === 'recommend') {
      const blockedRecord: SecurityResponseRecord = {
        id: makeIntelId('rsp'),
        orgId: params.ctx.organization.id,
        incidentId: incident?.id,
        recommendationId: params.recommendationId,
        actionType: params.actionType,
        targetType: resolvedTargetType,
        targetId: params.targetId,
        targetName: resolvedTargetName,
        triggerSource,
        policyModeAtRequest: mode,
        status: 'blocked_by_policy',
        requestedByUid: params.actorUid,
        requestedByEmail: params.actorEmail,
        reason,
        outcomeDetail: `Automated execution blocked because org response mode is "${mode}".`,
        reversible: false,
        rollbackGuidance: 'No mutation performed.',
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
      };
      params.ctx.securityResponses.unshift(blockedRecord);
      return {
        ok: false,
        status: 409,
        code: 'AUTO_RESPONSE_BLOCKED_BY_POLICY',
        error: blockedRecord.outcomeDetail,
        response: blockedRecord,
      };
    }

    if (
      mode === 'controlled_auto' &&
      !params.ctx.responsePolicy.enabledActions.includes(params.actionType)
    ) {
      const blockedRecord: SecurityResponseRecord = {
        id: makeIntelId('rsp'),
        orgId: params.ctx.organization.id,
        incidentId: incident?.id,
        recommendationId: params.recommendationId,
        actionType: params.actionType,
        targetType: resolvedTargetType,
        targetId: params.targetId,
        targetName: resolvedTargetName,
        triggerSource,
        policyModeAtRequest: mode,
        status: 'blocked_by_policy',
        requestedByUid: params.actorUid,
        requestedByEmail: params.actorEmail,
        reason,
        outcomeDetail: `Action "${params.actionType}" is not enabled for automated execution in org responsePolicy.`,
        reversible: false,
        rollbackGuidance: 'No mutation performed.',
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
      };
      params.ctx.securityResponses.unshift(blockedRecord);
      return {
        ok: false,
        status: 409,
        code: 'ACTION_NOT_AUTO_ENABLED',
        error: blockedRecord.outcomeDetail,
        response: blockedRecord,
      };
    }
  }

  // Enforce Require-Approval Queue when policy mode is require_approval (unless approving an existing queued item)
  const isContainmentMutation =
    params.actionType === 'suspend_agent' ||
    params.actionType === 'revoke_capability' ||
    params.actionType === 'disable_api_key' ||
    params.actionType === 'require_additional_approval';

  const requiresApprovalHold =
    !params.bypassApprovalQueue &&
    (triggerSource === 'automated'
      ? mode === 'require_approval' ||
        (params.actionType === 'disable_api_key' &&
          params.ctx.responsePolicy.requireApprovalForCriticalKeys)
      : mode === 'require_approval' && isContainmentMutation);

  if (requiresApprovalHold) {
    const pendingRec: SecurityResponseRecord = {
      id: makeIntelId('rsp'),
      orgId: params.ctx.organization.id,
      incidentId: incident?.id,
      recommendationId: params.recommendationId,
      actionType: params.actionType,
      targetType: resolvedTargetType,
      targetId: params.targetId,
      targetName: resolvedTargetName,
      triggerSource,
      policyModeAtRequest: mode,
      status: 'pending_approval',
      requestedByUid: params.actorUid,
      requestedByEmail: params.actorEmail,
      reason,
      outcomeDetail: `Held for authorized administrator approval under "${mode}" policy.`,
      reversible: params.actionType !== 'disable_api_key',
      rollbackGuidance:
        params.actionType === 'disable_api_key'
          ? 'Credential revocation requires admin key rotation.'
          : 'Reversible once executed.',
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
    };
    const audit = await params.appendAuditLog({
      actorUid: params.actorUid,
      actorEmail: params.actorEmail,
      action: 'SECURITY_RESPONSE_QUEUED',
      targetType: 'security_response',
      targetId: pendingRec.id,
      severity: 'HIGH',
      summary: `Queued "${params.actionType}" on ${resolvedTargetName} awaiting approval.`,
    });
    pendingRec.auditLogId = audit.id;
    params.ctx.securityResponses.unshift(pendingRec);
    return { ok: true, httpStatus: 202, response: pendingRec };
  }

  // Perform the state-mutating or operational response cleanly and capture rollback state
  let outcomeDetail = '';
  let reversible = true;
  let rollbackGuidance = 'Reversible via controlled rollback endpoint.';
  const rollbackSnapshot: ResponseRollbackSnapshot = {};
  let severity: RiskLevel = 'HIGH';

  switch (params.actionType) {
    case 'suspend_agent': {
      rollbackSnapshot.targetAgentId = targetAgent!.id;
      rollbackSnapshot.previousAgentStatus = targetAgent!.status;
      targetAgent!.status = 'PAUSED';
      targetAgent!.updatedAtMs = nowMs;
      outcomeDetail = `Suspended "${targetAgent!.name}" (status ${rollbackSnapshot.previousAgentStatus} -> PAUSED).`;
      rollbackGuidance = `Restores agent "${targetAgent!.name}" status back to ${rollbackSnapshot.previousAgentStatus}.`;
      if (incident && (incident.status === 'detected' || incident.status === 'investigating' || incident.status === 'confirmed')) {
        rollbackSnapshot.previousIncidentStatus = incident.status;
        incident.status = 'contained';
        incident.updatedAtMs = nowMs;
        incident.timeline.unshift({
          id: makeIntelId('itl'),
          atMs: nowMs,
          actor: params.actorEmail,
          action: 'CONTAINED_SUSPEND_AGENT',
          detail: outcomeDetail,
        });
      }
      break;
    }

    case 'revoke_capability': {
      rollbackSnapshot.targetAgentId = targetAgent!.id;
      rollbackSnapshot.previousCapabilities = {
        allowedCategories: targetAgent!.allowedCategories
          ? [...targetAgent!.allowedCategories]
          : undefined,
        allowedToolPatterns: targetAgent!.allowedToolPatterns
          ? [...targetAgent!.allowedToolPatterns]
          : undefined,
        allowedResourcePatterns: targetAgent!.allowedResourcePatterns
          ? [...targetAgent!.allowedResourcePatterns]
          : undefined,
        deniedToolPatterns: targetAgent!.deniedToolPatterns
          ? [...targetAgent!.deniedToolPatterns]
          : undefined,
      };
      const requestedCategory =
        typeof params.actionPayload?.category === 'string' &&
        VALID_ACTION_CATEGORIES.has(params.actionPayload.category as ActionCategory)
          ? (params.actionPayload.category as ActionCategory)
          : null;
      const baseCategories: ActionCategory[] = targetAgent!.allowedCategories
        ? [...targetAgent!.allowedCategories]
        : ['data_read', 'external_api', 'data_export', 'financial_tx', 'code_exec', 'system_config', 'credential_access'];

      const restrictedSet = new Set<ActionCategory>(
        requestedCategory
          ? [requestedCategory]
          : ['credential_access', 'code_exec', 'system_config', 'data_export']
      );
      const nextCategories = baseCategories.filter((c) => !restrictedSet.has(c));
      if (nextCategories.length === 0 && baseCategories.includes('data_read')) {
        nextCategories.push('data_read');
      }
      targetAgent!.allowedCategories = nextCategories;
      targetAgent!.updatedAtMs = nowMs;
      outcomeDetail = `Narrowed capabilities on "${targetAgent!.name}" to [${nextCategories.join(', ') || 'none'}].`;
      rollbackGuidance = 'Restores prior allowedCategories & tool/resource capability allowlists.';
      if (incident && (incident.status === 'detected' || incident.status === 'investigating' || incident.status === 'confirmed')) {
        rollbackSnapshot.previousIncidentStatus = incident.status;
        incident.status = 'contained';
        incident.updatedAtMs = nowMs;
        incident.timeline.unshift({
          id: makeIntelId('itl'),
          atMs: nowMs,
          actor: params.actorEmail,
          action: 'CONTAINED_CAPABILITY_REVOKED',
          detail: outcomeDetail,
        });
      }
      break;
    }

    case 'disable_api_key': {
      severity = 'CRITICAL';
      reversible = false;
      rollbackSnapshot.targetAgentId = targetAgent!.id;
      rollbackSnapshot.previousAgentStatus = targetAgent!.status;
      rollbackSnapshot.previousKeyRevoked = targetAgent!.keyRevoked;
      targetAgent!.status = 'REVOKED';
      targetAgent!.keyRevoked = true;
      targetAgent!.updatedAtMs = nowMs;
      outcomeDetail = `Revoked API credential and blocked "${targetAgent!.name}".`;
      rollbackGuidance =
        'Credential revocation cannot be silently undone; an admin must issue a rotated API key via /api/v1/agents/:agentId/rotate-key.';
      if (incident && incident.status !== 'resolved' && incident.status !== 'closed') {
        rollbackSnapshot.previousIncidentStatus = incident.status;
        incident.status = 'contained';
        incident.updatedAtMs = nowMs;
        incident.timeline.unshift({
          id: makeIntelId('itl'),
          atMs: nowMs,
          actor: params.actorEmail,
          action: 'CONTAINED_KEY_REVOKED',
          detail: outcomeDetail,
        });
      }
      break;
    }

    case 'require_additional_approval': {
      const targetCatRaw =
        typeof params.actionPayload?.actionCategory === 'string' &&
        VALID_ACTION_CATEGORIES.has(params.actionPayload.actionCategory as ActionCategory)
          ? (params.actionPayload.actionCategory as ActionCategory)
          : 'external_api';

      const existingSpecific = params.ctx.policies.find(
        (p) =>
          p.enabled &&
          p.targetAgentId === targetAgent!.id &&
          p.actionCategory === targetCatRaw
      );
      if (existingSpecific) {
        rollbackSnapshot.modifiedPolicyId = existingSpecific.id;
        rollbackSnapshot.previousPolicyEffect = existingSpecific.effect;
        existingSpecific.effect = 'require_approval';
        existingSpecific.version = (existingSpecific.version ?? 1) + 1;
        existingSpecific.updatedAtMs = nowMs;
        outcomeDetail = `Updated policy "${existingSpecific.name}" (v${existingSpecific.version}) to require_approval for ${targetAgent!.name} (${targetCatRaw}).`;
      } else {
        const newPolicy: PolicyRecord = {
          id: makeIntelId('pol_intel'),
          orgId: params.ctx.organization.id,
          ownerUid: params.ctx.organization.ownerId,
          name: `Intel Guardrail: ${targetAgent!.name} (${targetCatRaw})`,
          targetAgentId: targetAgent!.id,
          actionCategory: targetCatRaw,
          effect: 'require_approval',
          maxCostPerCallUsd: 1.0,
          enabled: true,
          resourcePattern: '*',
          toolPattern: '*',
          allowedHoursUtc: '24/7',
          version: 1,
          description: `Generated via controlled security response: ${reason}`,
          createdAtMs: nowMs,
          updatedAtMs: nowMs,
        };
        params.ctx.policies.unshift(newPolicy);
        rollbackSnapshot.createdPolicyId = newPolicy.id;
        outcomeDetail = `Created approval guardrail policy "${newPolicy.name}" requiring human approval on ${targetCatRaw}.`;
      }
      rollbackGuidance = 'Rollback removes or reverts the added require_approval policy rule.';
      break;
    }

    case 'escalate_incident': {
      severity = incident?.severity ?? 'HIGH';
      if (incident) {
        rollbackSnapshot.previousIncidentStatus = incident.status;
        if (incident.status === 'detected') {
          incident.status = 'investigating';
        }
        incident.updatedAtMs = nowMs;
        incident.timeline.unshift({
          id: makeIntelId('itl'),
          atMs: nowMs,
          actor: params.actorEmail,
          action: 'INCIDENT_ESCALATED',
          detail: reason,
        });
        outcomeDetail = `Escalated incident "${incident.title}" to status "${incident.status}".`;
      } else {
        outcomeDetail = `Recorded security escalation for ${resolvedTargetName}: ${reason}`;
      }
      rollbackGuidance = 'Rollback restores prior incident status.';
      break;
    }

    case 'notify_operators': {
      severity = incident?.severity ?? 'MEDIUM';
      const notifyRes = params.notifyOperators('security.intelligence.alert', `${resolvedTargetName}: ${reason}`);
      if (incident) {
        incident.timeline.unshift({
          id: makeIntelId('itl'),
          atMs: nowMs,
          actor: params.actorEmail,
          action: 'OPERATORS_NOTIFIED',
          detail:
            notifyRes.queued > 0
              ? `Dispatched ${notifyRes.queued} outbound alerting webhook notification(s).`
              : 'Recorded operator alert in audit trail (no enabled outbound Slack/PagerDuty connector configured).',
        });
        incident.updatedAtMs = nowMs;
      }
      outcomeDetail =
        notifyRes.queued > 0
          ? `Dispatched ${notifyRes.queued} signed webhook alert(s) to configured alerting integrations.`
          : 'Alert recorded for dashboard operators (no active external webhook connector configured).';
      reversible = false;
      rollbackGuidance = 'Delivered/logged notifications cannot be recalled.';
      break;
    }
  }

  const recordId = params.existingPendingResponseId ?? makeIntelId('rsp');
  const existingRecord = params.existingPendingResponseId
    ? params.ctx.securityResponses.find((r) => r.id === params.existingPendingResponseId)
    : undefined;

  const responseRecord: SecurityResponseRecord = existingRecord
    ? {
        ...existingRecord,
        status: 'executed',
        approvedByUid: params.actorUid,
        approvedByEmail: params.actorEmail,
        outcomeDetail,
        reversible,
        rollbackGuidance,
        rollbackSnapshot,
        updatedAtMs: nowMs,
      }
    : {
        id: recordId,
        orgId: params.ctx.organization.id,
        incidentId: incident?.id,
        recommendationId: params.recommendationId,
        actionType: params.actionType,
        targetType: resolvedTargetType,
        targetId: params.targetId,
        targetName: resolvedTargetName,
        triggerSource,
        policyModeAtRequest: mode,
        status: 'executed',
        requestedByUid: params.actorUid,
        requestedByEmail: params.actorEmail,
        approvedByUid: params.actorUid,
        approvedByEmail: params.actorEmail,
        reason,
        outcomeDetail,
        reversible,
        rollbackGuidance,
        rollbackSnapshot,
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
      };

  const audit = await params.appendAuditLog({
    actorUid: params.actorUid,
    actorEmail: params.actorEmail,
    action: `SECURITY_RESPONSE_${params.actionType.toUpperCase()}`,
    targetType: 'security_response',
    targetId: responseRecord.id,
    severity,
    summary: `[${triggerSource}] ${outcomeDetail} Reason: ${reason}`.slice(0, 390),
  });
  responseRecord.auditLogId = audit.id;

  if (existingRecord) {
    Object.assign(existingRecord, responseRecord);
  } else {
    params.ctx.securityResponses.unshift(responseRecord);
    if (params.ctx.securityResponses.length > 300) {
      params.ctx.securityResponses.length = 300;
    }
  }

  return { ok: true, httpStatus: 200, response: responseRecord };
}

export async function approvePendingSecurityResponse(params: {
  ctx: IntelligenceOrgContext;
  responseId: string;
  actorUid: string;
  actorEmail: string;
  actorRole: MemberRole;
  decision: 'approved' | 'rejected';
  note?: string;
  appendAuditLog: AuditAppender;
  notifyOperators: OperatorNotifier;
  nowMs?: number;
}): Promise<
  | { ok: true; response: SecurityResponseRecord }
  | { ok: false; status: number; code: string; error: string }
> {
  const nowMs = params.nowMs ?? Date.now();
  const pending = params.ctx.securityResponses.find((r) => r.id === params.responseId);
  if (!pending) {
    return { ok: false, status: 404, code: 'RESPONSE_NOT_FOUND', error: 'Security response record not found.' };
  }
  if (pending.status !== 'pending_approval') {
    return {
      ok: false,
      status: 409,
      code: 'RESPONSE_NOT_PENDING',
      error: `Response is "${pending.status}" and cannot be approved again.`,
    };
  }
  // Approving pending containment actions requires admin privilege
  if (!roleSatisfies(params.actorRole, 'admin')) {
    return {
      ok: false,
      status: 403,
      code: 'ADMIN_APPROVAL_REQUIRED',
      error: 'Administrator privileges are required to approve queued security responses.',
    };
  }

  if (params.decision === 'rejected') {
    pending.status = 'rejected';
    pending.approvedByUid = params.actorUid;
    pending.approvedByEmail = params.actorEmail;
    pending.outcomeDetail = `Rejected by ${params.actorEmail}: ${params.note || 'No justification provided'}`;
    pending.updatedAtMs = nowMs;
    const audit = await params.appendAuditLog({
      actorUid: params.actorUid,
      actorEmail: params.actorEmail,
      action: 'SECURITY_RESPONSE_REJECTED',
      targetType: 'security_response',
      targetId: pending.id,
      severity: 'MEDIUM',
      summary: `Rejected queued "${pending.actionType}" on ${pending.targetName}.`,
    });
    pending.auditLogId = audit.id;
    return { ok: true, response: pending };
  }

  const execRes = await executeControlledSecurityResponse({
    ctx: params.ctx,
    actorUid: params.actorUid,
    actorEmail: params.actorEmail,
    actorRole: params.actorRole,
    actionType: pending.actionType,
    targetType: pending.targetType,
    targetId: pending.targetId,
    incidentId: pending.incidentId,
    recommendationId: pending.recommendationId,
    reason: params.note ? `${pending.reason} (Approved: ${params.note})` : pending.reason,
    triggerSource: pending.triggerSource,
    bypassApprovalQueue: true,
    existingPendingResponseId: pending.id,
    appendAuditLog: params.appendAuditLog,
    notifyOperators: params.notifyOperators,
    nowMs,
  });

  if (!execRes.ok) {
    return execRes;
  }
  return { ok: true, response: execRes.response };
}

export async function rollbackExecutedSecurityResponse(params: {
  ctx: IntelligenceOrgContext;
  responseId: string;
  actorUid: string;
  actorEmail: string;
  actorRole: MemberRole;
  reason?: string;
  appendAuditLog: AuditAppender;
  nowMs?: number;
}): Promise<
  | { ok: true; response: SecurityResponseRecord; summary: string }
  | { ok: false; status: number; code: string; error: string }
> {
  const nowMs = params.nowMs ?? Date.now();
  const target = params.ctx.securityResponses.find((r) => r.id === params.responseId);
  if (!target) {
    return { ok: false, status: 404, code: 'RESPONSE_NOT_FOUND', error: 'Security response record not found.' };
  }
  if (target.status !== 'executed') {
    return {
      ok: false,
      status: 409,
      code: 'RESPONSE_NOT_ROLLBACK_ELIGIBLE',
      error: `Only executed responses can be rolled back (current status: "${target.status}").`,
    };
  }
  if (!target.reversible || !target.rollbackSnapshot) {
    return {
      ok: false,
      status: 409,
      code: 'RESPONSE_NOT_REVERSIBLE',
      error: target.rollbackGuidance || 'This action is not automatically reversible.',
    };
  }

  const requiredRole = resolveResponseRbacRequirement(target.actionType);
  if (!roleSatisfies(params.actorRole, requiredRole)) {
    return {
      ok: false,
      status: 403,
      code: 'RBAC_DENIED',
      error: `Rollback of "${target.actionType}" requires "${requiredRole}" privileges.`,
    };
  }

  const snap = target.rollbackSnapshot;
  let summary = '';

  if (target.actionType === 'suspend_agent' && snap.targetAgentId) {
    const agent = params.ctx.agents.find((a) => a.id === snap.targetAgentId);
    if (!agent) {
      return { ok: false, status: 404, code: 'AGENT_NOT_FOUND', error: 'Target agent no longer exists.' };
    }
    if (agent.keyRevoked) {
      return {
        ok: false,
        status: 409,
        code: 'KEY_REVOKED_ROTATION_REQUIRED',
        error: 'Agent credential was separately revoked; rotate API key before restoring.',
      };
    }
    agent.status = snap.previousAgentStatus ?? 'ACTIVE';
    agent.updatedAtMs = nowMs;
    summary = `Rolled back suspension on "${agent.name}" (restored status=${agent.status}).`;
  } else if (target.actionType === 'revoke_capability' && snap.targetAgentId && snap.previousCapabilities) {
    const agent = params.ctx.agents.find((a) => a.id === snap.targetAgentId);
    if (!agent) {
      return { ok: false, status: 404, code: 'AGENT_NOT_FOUND', error: 'Target agent no longer exists.' };
    }
    agent.allowedCategories = snap.previousCapabilities.allowedCategories;
    agent.allowedToolPatterns = snap.previousCapabilities.allowedToolPatterns;
    agent.allowedResourcePatterns = snap.previousCapabilities.allowedResourcePatterns;
    agent.deniedToolPatterns = snap.previousCapabilities.deniedToolPatterns;
    agent.updatedAtMs = nowMs;
    summary = `Restored prior capability profile on "${agent.name}".`;
  } else if (target.actionType === 'require_additional_approval') {
    if (snap.createdPolicyId) {
      params.ctx.policies = params.ctx.policies.filter((p) => p.id !== snap.createdPolicyId);
      summary = `Removed auto-generated approval guardrail policy ${snap.createdPolicyId}.`;
    } else if (snap.modifiedPolicyId && snap.previousPolicyEffect) {
      const pol = params.ctx.policies.find((p) => p.id === snap.modifiedPolicyId);
      if (pol) {
        pol.effect = snap.previousPolicyEffect;
        pol.version = (pol.version ?? 1) + 1;
        pol.updatedAtMs = nowMs;
        summary = `Reverted policy "${pol.name}" effect to ${snap.previousPolicyEffect} (v${pol.version}).`;
      } else {
        summary = `Target policy ${snap.modifiedPolicyId} no longer exists; rollback marked completed.`;
      }
    }
  } else if (target.actionType === 'escalate_incident' && target.incidentId && snap.previousIncidentStatus) {
    const inc = params.ctx.incidents.find((i) => i.id === target.incidentId);
    if (inc) {
      inc.status = snap.previousIncidentStatus;
      inc.updatedAtMs = nowMs;
      inc.timeline.unshift({
        id: makeIntelId('itl'),
        atMs: nowMs,
        actor: params.actorEmail,
        action: 'ESCALATION_ROLLED_BACK',
        detail: params.reason || `Restored status to ${snap.previousIncidentStatus}`,
      });
      summary = `Restored incident "${inc.title}" status to ${snap.previousIncidentStatus}.`;
    }
  }

  if (target.incidentId && snap.previousIncidentStatus && target.actionType !== 'escalate_incident') {
    const inc = params.ctx.incidents.find((i) => i.id === target.incidentId);
    if (inc && inc.status === 'contained') {
      inc.status = snap.previousIncidentStatus;
      inc.updatedAtMs = nowMs;
      inc.timeline.unshift({
        id: makeIntelId('itl'),
        atMs: nowMs,
        actor: params.actorEmail,
        action: 'CONTAINMENT_ROLLED_BACK',
        detail: summary,
      });
    }
  }

  target.status = 'rolled_back';
  target.rolledBackByUid = params.actorUid;
  target.rolledBackByEmail = params.actorEmail;
  target.rolledBackAtMs = nowMs;
  target.updatedAtMs = nowMs;
  target.outcomeDetail = `${target.outcomeDetail} [Rolled back: ${summary}]`;

  await params.appendAuditLog({
    actorUid: params.actorUid,
    actorEmail: params.actorEmail,
    action: `SECURITY_RESPONSE_ROLLBACK_${target.actionType.toUpperCase()}`,
    targetType: 'security_response',
    targetId: target.id,
    severity: 'HIGH',
    summary: `${summary} Reason: ${params.reason || 'Operator recovery'}`.slice(0, 390),
  });

  return { ok: true, response: target, summary };
}
