import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applySingleApprovalReconcile,
  reconcileWorkspaceApprovals,
} from './approvalReconcile';
import type { ActivityEventRecord, ApprovalRequestRecord } from './sentinelEngine';

const makeApproval = (
  overrides: Partial<ApprovalRequestRecord> = {}
): ApprovalRequestRecord => ({
  id: 'apr_demo_01',
  orgId: 'org_demo_sentinel',
  ownerUid: 'demo_admin_uid',
  eventId: 'evt_demo_01',
  agentId: 'agt_1',
  agentName: 'Treasury Reconciliation Agent',
  toolName: 'stripe.bulk_refund',
  actionCategory: 'financial_tx',
  targetResource: 'prod/payouts/batch_2026_11',
  riskLevel: 'HIGH',
  justification: 'Batch refund requires admin approval',
  status: 'pending',
  executionOutcome: 'held',
  decidedByUid: '',
  decidedByEmail: '',
  decisionNote: '',
  expiresAtMs: 2_000_000,
  createdAtMs: 1_000_000,
  updatedAtMs: 1_000_000,
  ...overrides,
});

const makeEvent = (
  overrides: Partial<ActivityEventRecord> = {}
): ActivityEventRecord => ({
  id: 'evt_demo_01',
  orgId: 'org_demo_sentinel',
  ownerUid: 'demo_admin_uid',
  agentId: 'agt_1',
  agentName: 'Treasury Reconciliation Agent',
  eventType: 'permission_request',
  actionCategory: 'financial_tx',
  toolName: 'stripe.bulk_refund',
  targetResource: 'prod/payouts/batch_2026_11',
  decision: 'pending_approval',
  riskLevel: 'HIGH',
  riskReasons: ['Financial mutation requires sign-off'],
  model: 'gemini-2.5-pro',
  tokensInput: 1000,
  tokensOutput: 200,
  estimatedCostUsd: 0.04,
  latencyMs: 500,
  payloadSummary: 'Refund batch',
  createdAtMs: 1_000_000,
  ...overrides,
});

test('reconcileWorkspaceApprovals updates stale pending approvals and linked event decisions', () => {
  const localApprovals = [makeApproval()];
  const localEvents = [makeEvent()];
  const serverApprovals = [
    makeApproval({
      status: 'approved',
      executionOutcome: 'held',
      decidedByUid: 'demo_admin_uid',
      decidedByEmail: 'secops@northstar-demo.io',
      decisionNote: 'Approved from Command Center',
      updatedAtMs: 1_500_000,
    }),
  ];

  const result = reconcileWorkspaceApprovals(localApprovals, localEvents, serverApprovals);
  assert.equal(result.changed, true);
  assert.equal(result.approvals[0].status, 'approved');
  assert.equal(result.approvals[0].decisionNote, 'Approved from Command Center');
  assert.equal(result.events[0].decision, 'allowed');
  assert.equal(result.reconciledUpdates.length, 1);
  assert.equal(result.reconciledUpdates[0].eventDecision, 'allowed');
});

test('reconcileWorkspaceApprovals returns changed=false when local and server approvals match', () => {
  const localApprovals = [
    makeApproval({
      status: 'approved',
      decidedByUid: 'demo_admin_uid',
      decidedByEmail: 'secops@northstar-demo.io',
      decisionNote: 'Authorized',
    }),
  ];
  const localEvents = [makeEvent({ decision: 'allowed' })];

  const result = reconcileWorkspaceApprovals(localApprovals, localEvents, [...localApprovals]);
  assert.equal(result.changed, false);
  assert.equal(result.approvals, localApprovals);
  assert.equal(result.events, localEvents);
  assert.equal(result.reconciledUpdates.length, 0);
});

test('applySingleApprovalReconcile handles rejected/expired server conflicts and appends missing approvals', () => {
  const localApprovals = [makeApproval({ id: 'apr_1', eventId: 'evt_1' })];
  const localEvents = [makeEvent({ id: 'evt_1' })];
  const rejectedServer = makeApproval({
    id: 'apr_1',
    eventId: 'evt_1',
    status: 'rejected',
    executionOutcome: 'denied',
    decisionNote: 'Denied in another session',
  });

  const rejectedRes = applySingleApprovalReconcile(localApprovals, localEvents, rejectedServer);
  assert.equal(rejectedRes.changed, true);
  assert.equal(rejectedRes.approvals[0].status, 'rejected');
  assert.equal(rejectedRes.approvals[0].executionOutcome, 'denied');
  assert.equal(rejectedRes.events[0].decision, 'blocked');

  const extraServer = makeApproval({
    id: 'apr_2',
    eventId: 'evt_2',
    status: 'expired',
    executionOutcome: 'denied',
    createdAtMs: 2_000_000,
  });
  const merged = reconcileWorkspaceApprovals(rejectedRes.approvals, rejectedRes.events, [
    extraServer,
  ]);
  assert.equal(merged.changed, true);
  assert.equal(merged.approvals.length, 2);
  assert.equal(merged.approvals[0].id, 'apr_2');
});
