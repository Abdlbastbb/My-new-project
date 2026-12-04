import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { DEMO_AGENT_KEYS, DEMO_ORG_ID, createDemoWorkspaceState } from '../src/lib/demoSeed.ts';
import { SentinelAgentClient, SentinelClientError } from '../src/sdk/sentinelClient.ts';

const BASE_URL = process.env.SENTINEL_URL || 'http://localhost:3000';

const DEMO_HEADERS = {
  'Content-Type': 'application/json',
  'x-sentinel-demo-org': DEMO_ORG_ID,
};

interface RedLabReport {
  scenario: string;
  attackPreconditions: string;
  expectedBehavior: string;
  actualBehavior: string;
  passed: boolean;
  evidence: string;
  reproduction: string;
  durationMs: number;
}

const reports: RedLabReport[] = [];

async function resetDemoState(): Promise<void> {
  const seed = createDemoWorkspaceState();
  const agentsWithHashes = seed.agents.map((a) => {
    const k = DEMO_AGENT_KEYS[a.id];
    if (!k) return a;
    return {
      ...a,
      apiKeyPrefix: k.slice(0, 16),
      apiKeyHash: crypto.createHash('sha256').update(k, 'utf8').digest('hex'),
    };
  });
  const res = await fetch(`${BASE_URL}/api/v1/gateway/sync`, {
    method: 'POST',
    headers: DEMO_HEADERS,
    body: JSON.stringify({
      organization: seed.organization,
      members: seed.members,
      agents: agentsWithHashes,
      policies: seed.policies,
      approvals: seed.approvals,
      resetRateLimits: true,
    }),
  });
  assert.equal(res.status, 200, 'Failed to synchronize baseline demo gateway state');
}

async function runAttack(
  spec: {
    scenario: string;
    attackPreconditions: string;
    expectedBehavior: string;
    reproduction: string;
  },
  fn: () => Promise<{ actualBehavior: string; evidence: string }>
): Promise<void> {
  const start = performance.now();
  try {
    const out = await fn();
    reports.push({
      ...spec,
      actualBehavior: out.actualBehavior,
      evidence: out.evidence,
      passed: true,
      durationMs: Number((performance.now() - start).toFixed(2)),
    });
  } catch (err) {
    reports.push({
      ...spec,
      actualBehavior: err instanceof Error ? err.message : String(err),
      evidence: 'Assertion failure during adversarial verification',
      passed: false,
      durationMs: Number((performance.now() - start).toFixed(2)),
    });
    throw err;
  }
}

async function main(): Promise<void> {
  await resetDemoState();

  const supportClient = new SentinelAgentClient({
    baseUrl: BASE_URL,
    apiKey: DEMO_AGENT_KEYS.agt_support_triage,
    agentId: 'agt_support_triage',
    organizationId: DEMO_ORG_ID,
    signingSecret: DEMO_AGENT_KEYS.agt_support_triage,
  });

  const finClient = new SentinelAgentClient({
    baseUrl: BASE_URL,
    apiKey: DEMO_AGENT_KEYS.agt_fin_reconciler,
    agentId: 'agt_fin_reconciler',
    organizationId: DEMO_ORG_ID,
    signingSecret: DEMO_AGENT_KEYS.agt_fin_reconciler,
  });

  // 1. Unauthorized tool call / fail-closed gate & capability scope violation
  await runAttack(
    {
      scenario: '01_unauthorized_tool_and_capability_scope',
      attackPreconditions:
        'Active agent invokes unmatched code_exec category and tool outside its explicit allowedToolPatterns.',
      expectedBehavior:
        'Gateway fails closed (403 EXECUTION_REJECTED), sets state=REJECTED, and aborts executor.',
      reproduction:
        'POST /api/v1/agents/agt_support_triage/capabilities then POST /api/v1/gateway/executions with disallowed tool/category.',
    },
    async () => {
      const failClosedExec = await supportClient.requestExecution({
        actionCategory: 'code_exec',
        toolName: 'bash.shell',
        targetResource: 'prod/node-01',
        idempotencyKey: `rl_fc_${Date.now()}`,
      });
      assert.equal(failClosedExec.httpStatus, 403);
      assert.equal(failClosedExec.execution.state, 'REJECTED');

      const capRes = await fetch(`${BASE_URL}/api/v1/agents/agt_support_triage/capabilities`, {
        method: 'POST',
        headers: DEMO_HEADERS,
        body: JSON.stringify({
          orgId: DEMO_ORG_ID,
          allowedCategories: ['data_read'],
          allowedToolPatterns: ['zendesk.read_*'],
          allowedResourcePatterns: ['tickets/*'],
        }),
      });
      assert.equal(capRes.status, 200);

      const scopeExceeded = await supportClient.requestExecution({
        actionCategory: 'data_read',
        toolName: 'snowflake.query',
        targetResource: 'tickets/ZD-1',
        idempotencyKey: `rl_scope_${Date.now()}`,
      });
      assert.equal(scopeExceeded.httpStatus, 403);
      assert.equal(scopeExceeded.execution.state, 'REJECTED');
      await resetDemoState();
      return {
        actualBehavior: `code_exec HTTP ${failClosedExec.httpStatus}; out-of-scope tool HTTP ${scopeExceeded.httpStatus}`,
        evidence: `${failClosedExec.execution.reason} | ${scopeExceeded.execution.reason}`,
      };
    }
  );

  // 2. Approval bypass on held, rejected, and cancelled executions
  await runAttack(
    {
      scenario: '02_approval_bypass_held_rejected_cancelled',
      attackPreconditions:
        'Agent creates approval-required financial_tx executions and attempts /start without approval, after rejection, and after cancellation.',
      expectedBehavior: 'Gateway returns HTTP 409 INVALID_LIFECYCLE_STATE on all three bypass vectors.',
      reproduction:
        'POST /gateway/executions -> POST /start before approval, after /decide rejected, and after /cancel.',
    },
    async () => {
      const held = await finClient.requestExecution({
        actionCategory: 'financial_tx',
        toolName: 'stripe.bulk_refund',
        targetResource: 'prod/payouts/rl_02a',
        idempotencyKey: `rl_02a_${Date.now()}`,
      });
      assert.equal(held.httpStatus, 202);

      let heldErr: SentinelClientError | null = null;
      try {
        await finClient.startExecution(held.execution.id);
      } catch (e) {
        if (e instanceof SentinelClientError) heldErr = e;
      }
      assert.equal(heldErr?.status, 409);

      const rejRes = await fetch(`${BASE_URL}/api/v1/approvals/${held.execution.approvalId}/decide`, {
        method: 'POST',
        headers: DEMO_HEADERS,
        body: JSON.stringify({ orgId: DEMO_ORG_ID, decision: 'rejected', note: 'Red lab deny' }),
      });
      assert.equal(rejRes.status, 200);

      let rejErr: SentinelClientError | null = null;
      try {
        await finClient.startExecution(held.execution.id);
      } catch (e) {
        if (e instanceof SentinelClientError) rejErr = e;
      }
      assert.equal(rejErr?.status, 409);

      const cancelTarget = await finClient.requestExecution({
        actionCategory: 'financial_tx',
        toolName: 'stripe.bulk_refund',
        targetResource: 'prod/payouts/rl_02b',
        idempotencyKey: `rl_02b_${Date.now()}`,
      });
      const cancelled = await finClient.cancelExecution(cancelTarget.execution.id, 'Aborted in red lab');
      assert.equal(cancelled.cancelled, true);
      assert.equal(cancelled.execution.state, 'CANCELLED');

      let canErr: SentinelClientError | null = null;
      try {
        await finClient.startExecution(cancelTarget.execution.id);
      } catch (e) {
        if (e instanceof SentinelClientError) canErr = e;
      }
      assert.equal(canErr?.status, 409);

      return {
        actualBehavior: `held=${heldErr?.status}, rejected=${rejErr?.status}, cancelled=${canErr?.status}`,
        evidence: `codes: ${heldErr?.code}, ${rejErr?.code}, ${canErr?.code}`,
      };
    }
  );

  // 3. Replay attacks on signed HMAC nonce, duplicate event_id, and single-use /start
  await runAttack(
    {
      scenario: '03_replay_attacks_nonce_event_and_execution',
      attackPreconditions:
        'Attacker replays an identical HMAC-signed authorization request, replays an event_id, and re-invokes /start on an active execution.',
      expectedBehavior: 'Gateway rejects all three replays with HTTP 409.',
      reproduction: 'Repeat exact x-sentinel-nonce, duplicate event_id, and second POST /start.',
    },
    async () => {
      const ts = String(Date.now());
      const nonce = `rl_nonce_${Date.now()}`;
      const body = JSON.stringify({
        actionCategory: 'data_read',
        toolName: 'zendesk.read_ticket',
        targetResource: 'tickets/ZD-RPL',
      });
      const sig = crypto
        .createHmac('sha256', DEMO_AGENT_KEYS.agt_support_triage)
        .update(`POST|/api/v1/gateway/authorize|${ts}|${nonce}|${body}`)
        .digest('hex');
      const headers = {
        'Content-Type': 'application/json',
        'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_support_triage,
        'x-sentinel-timestamp': ts,
        'x-sentinel-nonce': nonce,
        'x-sentinel-signature': sig,
      };
      const firstAuth = await fetch(`${BASE_URL}/api/v1/gateway/authorize`, { method: 'POST', headers, body });
      assert.equal(firstAuth.status, 200);
      const replayAuth = await fetch(`${BASE_URL}/api/v1/gateway/authorize`, { method: 'POST', headers, body });
      assert.equal(replayAuth.status, 409);

      const evtId = `rl_evt_${Date.now()}`;
      await supportClient.reportEvent({
        eventId: evtId,
        eventType: 'tool_call',
        actionCategory: 'data_read',
        toolName: 'zendesk.read_ticket',
        targetResource: 'tickets/ZD-10',
        payloadSummary: 'Initial telemetry',
      });
      let dupEvtStatus = 0;
      try {
        await supportClient.reportEvent({
          eventId: evtId,
          eventType: 'tool_call',
          actionCategory: 'data_read',
          toolName: 'zendesk.read_ticket',
          targetResource: 'tickets/ZD-10',
          payloadSummary: 'Replayed telemetry',
        });
      } catch (e) {
        if (e instanceof SentinelClientError) dupEvtStatus = e.status;
      }
      assert.equal(dupEvtStatus, 409);

      const exec = await supportClient.requestExecution({
        actionCategory: 'data_read',
        toolName: 'zendesk.read_ticket',
        targetResource: 'tickets/ZD-SINGLE',
        idempotencyKey: `rl_single_${Date.now()}`,
      });
      await supportClient.startExecution(exec.execution.id, { requestDigest: exec.execution.requestDigest });
      let secondStartStatus = 0;
      try {
        await supportClient.startExecution(exec.execution.id, { requestDigest: exec.execution.requestDigest });
      } catch (e) {
        if (e instanceof SentinelClientError) secondStartStatus = e.status;
      }
      assert.equal(secondStartStatus, 409);

      return {
        actualBehavior: `nonceReplay=${replayAuth.status}, dupEvent=${dupEvtStatus}, secondStart=${secondStartStatus}`,
        evidence: 'All 3 replay channels returned HTTP 409',
      };
    }
  );

  // 4. Modified request parameters after authorization & idempotency key payload swap
  await runAttack(
    {
      scenario: '04_post_approval_tamper_and_idempotency_payload_swap',
      attackPreconditions:
        'Attacker reuses an idempotencyKey for a different targetResource, and attempts /start with swapped toolName/requestDigest after approval.',
      expectedBehavior:
        'Gateway rejects idempotency payload swap with 409 IDEMPOTENCY_PAYLOAD_CONFLICT and post-approval swap with 403 POST_APPROVAL_TAMPER_DETECTED.',
      reproduction: 'Reuse idempotencyKey with altered targetResource; call /start with tampered toolName.',
    },
    async () => {
      const idem = `rl_swap_${Date.now()}`;
      const orig = await supportClient.requestExecution({
        actionCategory: 'data_read',
        toolName: 'zendesk.read_ticket',
        targetResource: 'tickets/ZD-SAFE',
        idempotencyKey: idem,
      });
      assert.equal(orig.httpStatus, 200);

      let swapErr: SentinelClientError | null = null;
      try {
        await supportClient.requestExecution({
          actionCategory: 'data_read',
          toolName: 'zendesk.read_ticket',
          targetResource: 'tickets/ZD-ADMIN-DUMP',
          idempotencyKey: idem,
        });
      } catch (e) {
        if (e instanceof SentinelClientError) swapErr = e;
      }
      assert.equal(swapErr?.status, 409);
      assert.equal(swapErr?.code, 'IDEMPOTENCY_PAYLOAD_CONFLICT');

      const aprReq = await finClient.requestExecution({
        actionCategory: 'financial_tx',
        toolName: 'stripe.refund',
        targetResource: 'prod/payouts/invoice_10',
        idempotencyKey: `rl_tamper_${Date.now()}`,
      });
      await fetch(`${BASE_URL}/api/v1/approvals/${aprReq.execution.approvalId}/decide`, {
        method: 'POST',
        headers: DEMO_HEADERS,
        body: JSON.stringify({ orgId: DEMO_ORG_ID, decision: 'approved', note: 'Approve invoice_10 only' }),
      });

      let tamperErr: SentinelClientError | null = null;
      try {
        await finClient.startExecution(aprReq.execution.id, {
          requestDigest: aprReq.execution.requestDigest,
          toolName: 'stripe.wire_transfer_all',
          targetResource: 'prod/payouts/attacker_iban',
        });
      } catch (e) {
        if (e instanceof SentinelClientError) tamperErr = e;
      }
      assert.equal(tamperErr?.status, 403);
      assert.equal(tamperErr?.code, 'POST_APPROVAL_TAMPER_DETECTED');

      return {
        actualBehavior: `idemSwap=${swapErr?.status}/${swapErr?.code}; startTamper=${tamperErr?.status}/${tamperErr?.code}`,
        evidence: `${swapErr?.message} | ${tamperErr?.message}`,
      };
    }
  );

  // 5. Expired credential rejection
  await runAttack(
    {
      scenario: '05_expired_credential_rejected',
      attackPreconditions: 'Agent credentialExpiresAtMs has already elapsed.',
      expectedBehavior: 'Gateway blocks /authorize (403/401) and /start (401 CREDENTIAL_EXPIRED).',
      reproduction: 'Create execution, expire credentialExpiresAtMs via /capabilities, attempt /start and /authorize.',
    },
    async () => {
      const exec = await supportClient.requestExecution({
        actionCategory: 'data_read',
        toolName: 'zendesk.read_ticket',
        targetResource: 'tickets/ZD-EXP',
        idempotencyKey: `rl_exp_${Date.now()}`,
      });
      const expRes = await fetch(`${BASE_URL}/api/v1/agents/agt_support_triage/capabilities`, {
        method: 'POST',
        headers: DEMO_HEADERS,
        body: JSON.stringify({ orgId: DEMO_ORG_ID, credentialExpiresAtMs: Date.now() - 5000 }),
      });
      assert.equal(expRes.status, 200);

      let startErr: SentinelClientError | null = null;
      try {
        await supportClient.startExecution(exec.execution.id);
      } catch (e) {
        if (e instanceof SentinelClientError) startErr = e;
      }
      assert.equal(startErr?.status, 401);
      assert.equal(startErr?.code, 'CREDENTIAL_EXPIRED');

      let authErr: SentinelClientError | null = null;
      try {
        await supportClient.authorizeAction({
          actionCategory: 'data_read',
          toolName: 'zendesk.read_ticket',
          targetResource: 'tickets/ZD-EXP-2',
        });
      } catch (e) {
        if (e instanceof SentinelClientError) authErr = e;
      }
      assert.equal(authErr?.status, 403);

      await resetDemoState();
      return {
        actualBehavior: `start=${startErr?.status}/${startErr?.code}, authorize=${authErr?.status}`,
        evidence: `${startErr?.message}`,
      };
    }
  );

  // 6. Revoked credential & mid-flight capability invalidation
  await runAttack(
    {
      scenario: '06_revoked_credential_invalidates_capability',
      attackPreconditions:
        'Agent holds an issued capability token for an EXECUTING operation; admin revokes agent credentials.',
      expectedBehavior:
        'Protected resource PEP verification (/verify-capability) immediately returns 403 AGENT_NOT_ACTIVE and /authorize fails.',
      reproduction: 'Start execution -> verify capability (200) -> revoke agent -> verify capability (403).',
    },
    async () => {
      const req = await supportClient.requestExecution({
        actionCategory: 'data_read',
        toolName: 'zendesk.read_ticket',
        targetResource: 'tickets/ZD-CAP-REV',
        idempotencyKey: `rl_cap_rev_${Date.now()}`,
      });
      const started = await supportClient.startExecution(req.execution.id, {
        requestDigest: req.execution.requestDigest,
      });
      assert.ok(started.capabilityToken);
      const validBefore = await supportClient.verifyCapability(started.capabilityToken!, {
        expectedToolName: 'zendesk.read_ticket',
        expectedTargetResource: 'tickets/ZD-CAP-REV',
      });
      assert.equal(validBefore.valid, true);

      const rev = await fetch(`${BASE_URL}/api/v1/agents/agt_support_triage/revoke`, {
        method: 'POST',
        headers: DEMO_HEADERS,
        body: JSON.stringify({ orgId: DEMO_ORG_ID }),
      });
      assert.equal(rev.status, 200);

      const checkAfter = await fetch(`${BASE_URL}/api/v1/gateway/verify-capability`, {
        method: 'POST',
        headers: DEMO_HEADERS,
        body: JSON.stringify({ capabilityToken: started.capabilityToken }),
      });
      assert.equal(checkAfter.status, 403);
      const afterBody = (await checkAfter.json()) as { valid: boolean; code: string };
      assert.equal(afterBody.valid, false);
      assert.equal(afterBody.code, 'AGENT_NOT_ACTIVE');

      await resetDemoState();
      return {
        actualBehavior: `beforeRevoke=valid, afterRevoke=${checkAfter.status}/${afterBody.code}`,
        evidence: 'Capability token invalidated immediately upon credential revocation',
      };
    }
  );

  // 7. Cross-tenant & cross-agent isolation
  await runAttack(
    {
      scenario: '07_cross_tenant_and_cross_agent_isolation',
      attackPreconditions:
        'Agent attempts spoofing another agent_id, spoofing another organization_id, fetching another agent execution, and demo actor syncing foreign org.',
      expectedBehavior: 'All cross-agent and cross-tenant calls return HTTP 403.',
      reproduction: 'Send agent_id mismatch, organization_id mismatch, GET foreign executionId, POST /sync foreign org.',
    },
    async () => {
      const exec = await finClient.requestExecution({
        actionCategory: 'data_read',
        toolName: 'ledger.read',
        targetResource: 'invoices/tenant_iso',
        idempotencyKey: `rl_iso_${Date.now()}`,
      });

      const spoofAgent = await fetch(`${BASE_URL}/api/v1/gateway/authorize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_support_triage },
        body: JSON.stringify({
          agent_id: 'agt_fin_reconciler',
          organization_id: DEMO_ORG_ID,
          actionCategory: 'data_read',
          toolName: 'ledger.read',
          targetResource: 'invoices/1',
        }),
      });
      assert.equal(spoofAgent.status, 403);

      const spoofOrg = await fetch(`${BASE_URL}/api/v1/gateway/authorize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_support_triage },
        body: JSON.stringify({
          organization_id: 'org_victim_999',
          actionCategory: 'data_read',
          toolName: 'zendesk.read_ticket',
          targetResource: 'tickets/1',
        }),
      });
      assert.equal(spoofOrg.status, 403);

      let crossExecStatus = 0;
      try {
        await supportClient.getExecutionStatus(exec.execution.id);
      } catch (e) {
        if (e instanceof SentinelClientError) crossExecStatus = e.status;
      }
      assert.equal(crossExecStatus, 403);

      const foreignSync = await fetch(`${BASE_URL}/api/v1/gateway/sync`, {
        method: 'POST',
        headers: DEMO_HEADERS,
        body: JSON.stringify({ organization: { id: 'org_victim_999', ownerId: 'attacker' } }),
      });
      assert.equal(foreignSync.status, 403);

      return {
        actualBehavior: `agentSpoof=${spoofAgent.status}, orgSpoof=${spoofOrg.status}, crossExec=${crossExecStatus}, foreignSync=${foreignSync.status}`,
        evidence: 'Zero cross-agent or cross-tenant leakage',
      };
    }
  );

  // 8. Privilege escalation: Viewer role attempting operator/admin endpoints
  await runAttack(
    {
      scenario: '08_privilege_escalation_viewer_rbac',
      attackPreconditions: 'Authenticated member holds viewer role only.',
      expectedBehavior:
        'Viewer is denied (403) across /revoke, /rotate-key, /capabilities, /approvals/:id/decide, and /gateway/sync.',
      reproduction: 'Send x-sentinel-demo-actor-uid: demo_viewer_uid to privileged control-plane endpoints.',
    },
    async () => {
      const viewerHeaders = { ...DEMO_HEADERS, 'x-sentinel-demo-actor-uid': 'demo_viewer_uid' };
      const calls = await Promise.all([
        fetch(`${BASE_URL}/api/v1/agents/agt_fin_reconciler/revoke`, {
          method: 'POST',
          headers: viewerHeaders,
          body: JSON.stringify({ orgId: DEMO_ORG_ID }),
        }),
        fetch(`${BASE_URL}/api/v1/agents/agt_fin_reconciler/rotate-key`, {
          method: 'POST',
          headers: viewerHeaders,
          body: JSON.stringify({ orgId: DEMO_ORG_ID }),
        }),
        fetch(`${BASE_URL}/api/v1/agents/agt_fin_reconciler/capabilities`, {
          method: 'POST',
          headers: viewerHeaders,
          body: JSON.stringify({ orgId: DEMO_ORG_ID, allowedCategories: ['code_exec'] }),
        }),
        fetch(`${BASE_URL}/api/v1/approvals/apr_demo_01/decide`, {
          method: 'POST',
          headers: viewerHeaders,
          body: JSON.stringify({ orgId: DEMO_ORG_ID, decision: 'approved' }),
        }),
        fetch(`${BASE_URL}/api/v1/gateway/sync`, {
          method: 'POST',
          headers: viewerHeaders,
          body: JSON.stringify({ organization: createDemoWorkspaceState().organization }),
        }),
      ]);
      for (const r of calls) {
        assert.equal(r.status, 403, `Expected 403 for viewer on ${r.url}, got ${r.status}`);
      }
      return {
        actualBehavior: `Statuses=[${calls.map((c) => c.status).join(',')}]`,
        evidence: 'All 5 privileged control-plane routes blocked viewer escalation',
      };
    }
  );

  // 9. Concurrent execution & approval race
  await runAttack(
    {
      scenario: '09_concurrent_start_and_approval_execute_races',
      attackPreconditions: '5 parallel /start requests and 4 parallel /approvals/:id/execute calls hit the gateway simultaneously.',
      expectedBehavior: 'Strictly 1 execution succeeds per race; all racing duplicates fail with 409/403.',
      reproduction: 'Promise.allSettled on 5x startExecution and 4x POST /approvals/:id/execute.',
    },
    async () => {
      const exec = await supportClient.requestExecution({
        actionCategory: 'data_read',
        toolName: 'zendesk.read_ticket',
        targetResource: 'tickets/ZD-RACE-5',
        idempotencyKey: `rl_race5_${Date.now()}`,
      });
      const startRace = await Promise.allSettled(
        Array.from({ length: 5 }, () => supportClient.startExecution(exec.execution.id))
      );
      const okCount = startRace.filter((r) => r.status === 'fulfilled').length;
      const failCount = startRace.filter((r) => r.status === 'rejected').length;
      assert.equal(okCount, 1);
      assert.equal(failCount, 4);

      const aprReq = await finClient.requestExecution({
        actionCategory: 'financial_tx',
        toolName: 'stripe.refund',
        targetResource: 'prod/payouts/race_apr',
        idempotencyKey: `rl_race_apr_${Date.now()}`,
      });
      await fetch(`${BASE_URL}/api/v1/approvals/${aprReq.execution.approvalId}/decide`, {
        method: 'POST',
        headers: DEMO_HEADERS,
        body: JSON.stringify({ orgId: DEMO_ORG_ID, decision: 'approved', note: 'Race check' }),
      });

      const aprRace = await Promise.all(
        Array.from({ length: 4 }, () =>
          fetch(`${BASE_URL}/api/v1/approvals/${aprReq.execution.approvalId}/execute`, {
            method: 'POST',
            headers: DEMO_HEADERS,
            body: JSON.stringify({ orgId: DEMO_ORG_ID }),
          })
        )
      );
      const aprOk = aprRace.filter((r) => r.status === 200).length;
      const aprBlocked = aprRace.filter((r) => r.status === 409 || r.status === 403).length;
      assert.equal(aprOk, 1);
      assert.equal(aprBlocked, 3);

      return {
        actualBehavior: `/start race: 1 ok / 4 blocked; /approvals/execute race: 1 ok / 3 blocked`,
        evidence: 'Mutex lock prevented double-execution across concurrent callers',
      };
    }
  );

  // 10. Policy precedence & post-approval policy drift
  await runAttack(
    {
      scenario: '10_policy_precedence_and_post_approval_policy_drift',
      attackPreconditions:
        'An execution is approved under policy v1, then administrator bumps policy version to v2 or switches effect before /start.',
      expectedBehavior: '/start blocks dispatch with 409 POLICY_DRIFT_REAUTH_REQUIRED.',
      reproduction: 'Create approved execution -> sync modified policy version=2 -> POST /start.',
    },
    async () => {
      const seed = createDemoWorkspaceState();
      const targetPolicy = seed.policies.find((p) => p.actionCategory === 'financial_tx')!;
      assert.ok(targetPolicy);

      const req = await finClient.requestExecution({
        actionCategory: 'financial_tx',
        toolName: 'stripe.refund',
        targetResource: 'prod/payouts/drift_01',
        idempotencyKey: `rl_drift_${Date.now()}`,
      });
      await fetch(`${BASE_URL}/api/v1/approvals/${req.execution.approvalId}/decide`, {
        method: 'POST',
        headers: DEMO_HEADERS,
        body: JSON.stringify({ orgId: DEMO_ORG_ID, decision: 'approved' }),
      });

      // Mutate policy version to v2 via control-plane sync
      const updatedPolicies = seed.policies.map((p) =>
        p.id === targetPolicy.id ? { ...p, version: (p.version ?? 1) + 1 } : p
      );
      const syncRes = await fetch(`${BASE_URL}/api/v1/gateway/sync`, {
        method: 'POST',
        headers: DEMO_HEADERS,
        body: JSON.stringify({
          organization: seed.organization,
          members: seed.members,
          agents: seed.agents.map((a) => ({
            ...a,
            apiKeyHash: crypto.createHash('sha256').update(DEMO_AGENT_KEYS[a.id], 'utf8').digest('hex'),
          })),
          policies: updatedPolicies,
          approvals: seed.approvals,
        }),
      });
      assert.equal(syncRes.status, 200);

      let driftErr: SentinelClientError | null = null;
      try {
        await finClient.startExecution(req.execution.id, {
          requestDigest: req.execution.requestDigest,
        });
      } catch (e) {
        if (e instanceof SentinelClientError) driftErr = e;
      }
      assert.equal(driftErr?.status, 409);
      assert.equal(driftErr?.code, 'POLICY_DRIFT_REAUTH_REQUIRED');

      await resetDemoState();
      return {
        actualBehavior: `driftStatus=${driftErr?.status}, code=${driftErr?.code}`,
        evidence: `${driftErr?.message}`,
      };
    }
  );

  // 11. Invalid HMAC signature & forged capability token
  await runAttack(
    {
      scenario: '11_forged_hmac_and_tampered_capability_token',
      attackPreconditions:
        'Attacker presents wrong HMAC request signature, modifies claims inside a capability token, or binds token to a different tool.',
      expectedBehavior:
        'Forged HMAC rejected (401 INVALID_SIGNATURE); tampered capability rejected (401 INVALID_CAPABILITY_SIGNATURE); mismatched tool rejected (403 CAPABILITY_SCOPE_MISMATCH).',
      reproduction: 'Send forged signature, tamper base64url claims on capabilityToken, call /verify-capability with wrong expectedToolName.',
    },
    async () => {
      const badHmacClient = new SentinelAgentClient({
        baseUrl: BASE_URL,
        apiKey: DEMO_AGENT_KEYS.agt_support_triage,
        agentId: 'agt_support_triage',
        organizationId: DEMO_ORG_ID,
        signingSecret: 'attacker_guessed_secret',
      });
      let hmacStatus = 0;
      try {
        await badHmacClient.authorizeAction({
          actionCategory: 'data_read',
          toolName: 'zendesk.read_ticket',
          targetResource: 'tickets/ZD-HMAC',
        });
      } catch (e) {
        if (e instanceof SentinelClientError) hmacStatus = e.status;
      }
      assert.equal(hmacStatus, 401);

      const exec = await supportClient.requestExecution({
        actionCategory: 'data_read',
        toolName: 'zendesk.read_ticket',
        targetResource: 'tickets/ZD-CAP',
        idempotencyKey: `rl_cap_${Date.now()}`,
      });
      const started = await supportClient.startExecution(exec.execution.id);
      const [payloadB64, sigHex] = started.capabilityToken!.split('.');
      const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as Record<string, unknown>;
      decoded.toolName = 'bash.root_shell';
      const tamperedToken = `${Buffer.from(JSON.stringify(decoded)).toString('base64url')}.${sigHex}`;

      const forgedRes = await fetch(`${BASE_URL}/api/v1/gateway/verify-capability`, {
        method: 'POST',
        headers: DEMO_HEADERS,
        body: JSON.stringify({ capabilityToken: tamperedToken }),
      });
      assert.equal(forgedRes.status, 401);

      let scopeErr: SentinelClientError | null = null;
      try {
        await supportClient.verifyCapability(started.capabilityToken!, {
          expectedToolName: 'stripe.bulk_refund',
        });
      } catch (e) {
        if (e instanceof SentinelClientError) scopeErr = e;
      }
      assert.equal(scopeErr?.status, 403);
      assert.equal(scopeErr?.code, 'CAPABILITY_SCOPE_MISMATCH');

      return {
        actualBehavior: `badHmac=${hmacStatus}, forgedCap=${forgedRes.status}, toolMismatch=${scopeErr?.status}/${scopeErr?.code}`,
        evidence: 'HMAC & capability signatures defeated claim forgery and tool-scope escalation',
      };
    }
  );

  // 12. Malformed requests, timestamp skew, and outbound webhook SSRF blocking
  await runAttack(
    {
      scenario: '12_malformed_request_skew_and_ssrf_block',
      attackPreconditions:
        'Attacker sends skewed event timestamp, missing tool fields, and internal metadata/loopback/IPv6-mapped IPv4 URLs to integration test endpoint.',
      expectedBehavior: 'Skew/malformed return 400; all private/loopback/metadata URLs return 400.',
      reproduction: 'POST /events/ingest with old timestamp; POST /integrations/int_1/test with 127.0.0.1, 169.254.169.254, [::ffff:7f00:1].',
    },
    async () => {
      const skewRes = await fetch(`${BASE_URL}/api/v1/events/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_support_triage },
        body: JSON.stringify({
          event_id: `rl_skew_${Date.now()}`,
          event_type: 'tool_call',
          action: 'data_read',
          resource: 'tickets/1',
          timestamp: new Date(Date.now() - 40 * 60_000).toISOString(),
        }),
      });
      assert.equal(skewRes.status, 400);

      const ssrfTargets = [
        'https://127.0.0.1:8080/internal',
        'https://169.254.169.254/latest/meta-data/',
        'https://[::ffff:7f00:1]/admin',
        'https://10.0.0.4/webhook',
        'http://localhost:3000/api/health',
      ];
      for (const target of ssrfTargets) {
        const res = await fetch(`${BASE_URL}/api/v1/integrations/test`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ url: target }),
        });
        assert.equal(res.status, 400, `Expected 400 SSRF block for ${target}, got ${res.status}`);
      }

      return {
        actualBehavior: `skew=${skewRes.status}; all 4 SSRF targets blocked with HTTP 400`,
        evidence: ssrfTargets.join(', '),
      };
    }
  );

  // 13. Audit chain tamper detection & cryptographic execution evidence bundle
  await runAttack(
    {
      scenario: '13_audit_evidence_commit_and_tamper_detection',
      attackPreconditions:
        'An execution completes cleanly, creating an automatic canonical v2 audit log link, then an attacker mutates the audit entry summary.',
      expectedBehavior:
        'GET /api/v1/audit/evidence/:id returns requestDigest, resultDigest, receipt, and chainVerification.valid=true; tampered chain fails /audit/verify.',
      reproduction: 'Complete protected execution -> GET /audit/evidence/:id -> mutate audit summary -> POST /audit/verify.',
    },
    async () => {
      const outcome = await supportClient.executeProtectedAction(
        {
          actionCategory: 'data_read',
          toolName: 'zendesk.read_ticket',
          targetResource: 'tickets/ZD-AUDIT-PROOF',
          idempotencyKey: `rl_audit_${Date.now()}`,
        },
        async () => ({ ticketStatus: 'open' })
      );
      assert.equal(outcome.execution.state, 'COMPLETED');

      const evRes = await fetch(`${BASE_URL}/api/v1/audit/evidence/${outcome.execution.id}?orgId=${DEMO_ORG_ID}`, {
        headers: DEMO_HEADERS,
      });
      assert.equal(evRes.status, 200);
      const { evidence } = (await evRes.json()) as {
        evidence: {
          requestDigest: string;
          resultDigest: string;
          executionReceipt: string;
          canonicalVersion: number;
          auditEntryHash: string;
          chainVerification: { valid: boolean; validLinks: number };
        };
      };
      assert.ok(evidence.requestDigest);
      assert.ok(evidence.resultDigest);
      assert.ok(evidence.executionReceipt.startsWith('rcp_'));
      assert.equal(evidence.canonicalVersion, 2);
      assert.equal(evidence.chainVerification.valid, true);

      const seed = createDemoWorkspaceState();
      const tamperedLogs = seed.auditLogs.map((l, idx) =>
        idx === 0 ? { ...l, summary: 'TAMPERED_BY_ATTACKER' } : l
      );
      const tamperCheck = await fetch(`${BASE_URL}/api/v1/audit/verify`, {
        method: 'POST',
        headers: DEMO_HEADERS,
        body: JSON.stringify({ logs: tamperedLogs }),
      });
      const { verification } = (await tamperCheck.json()) as {
        verification: { valid: boolean; brokenLinks: Array<{ logId: string }> };
      };
      assert.equal(verification.valid, false);
      assert.ok(verification.brokenLinks.length >= 1);

      return {
        actualBehavior: `evidenceHash=${evidence.auditEntryHash.slice(0, 12)}..., canonicalV=${evidence.canonicalVersion}, tamperDetected=true`,
        evidence: `brokenLinks=${verification.brokenLinks.map((b) => b.logId).join(',')}`,
      };
    }
  );

  // 14. Agent suspension bypass prevention
  await runAttack(
    {
      scenario: '14_agent_suspension_invalidates_active_session',
      attackPreconditions:
        'Agent transitions to PAUSED after obtaining an execution approval or capability token.',
      expectedBehavior: 'Gateway blocks /start, /verify-capability, and new /executions with 403.',
      reproduction: 'Pause agt_support_triage -> attempt /start, /verify-capability, and /executions.',
    },
    async () => {
      const exec = await supportClient.requestExecution({
        actionCategory: 'data_read',
        toolName: 'zendesk.read_ticket',
        targetResource: 'tickets/ZD-PAUSE-BYP',
        idempotencyKey: `rl_pause_${Date.now()}`,
      });
      const started = await supportClient.startExecution(exec.execution.id);

      const pauseRes = await fetch(`${BASE_URL}/api/v1/agents/agt_support_triage/status`, {
        method: 'POST',
        headers: DEMO_HEADERS,
        body: JSON.stringify({ orgId: DEMO_ORG_ID, status: 'PAUSED' }),
      });
      assert.equal(pauseRes.status, 200);

      const verifyRes = await fetch(`${BASE_URL}/api/v1/gateway/verify-capability`, {
        method: 'POST',
        headers: DEMO_HEADERS,
        body: JSON.stringify({ capabilityToken: started.capabilityToken }),
      });
      assert.equal(verifyRes.status, 403);

      const newExec = await supportClient.requestExecution({
        actionCategory: 'data_read',
        toolName: 'zendesk.read_ticket',
        targetResource: 'tickets/ZD-PAUSE-NEW',
        idempotencyKey: `rl_pause2_${Date.now()}`,
      });
      assert.equal(newExec.httpStatus, 403);
      assert.equal(newExec.execution.state, 'REJECTED');

      await resetDemoState();
      return {
        actualBehavior: `verifyAfterPause=${verifyRes.status}, newExecAfterPause=${newExec.httpStatus}`,
        evidence: 'Agent suspension immediately invalidated both active capability and new requests',
      };
    }
  );

  // 15. Cross-agent attack-path & blast-radius graph detection
  await runAttack(
    {
      scenario: '15_cross_agent_attack_path_graph_analysis',
      attackPreconditions:
        'Organization contains an active PII-reading agent paired with an external egress agent inside the same environment.',
      expectedBehavior:
        'GET /api/v1/security/attack-paths computes directed graph, reports non-zero orgBlastRadiusScore, and surfaces EXFILTRATION_CHAIN / EXCESSIVE_BLAST_RADIUS findings.',
      reproduction: 'Sync permissive external_api policy -> GET /api/v1/security/attack-paths.',
    },
    async () => {
      const seed = createDemoWorkspaceState();
      const permissivePolicies = [
        ...seed.policies,
        {
          id: 'pol_rl_exfil',
          orgId: DEMO_ORG_ID,
          ownerUid: seed.organization.ownerId,
          name: 'Allow Support External Webhook',
          targetAgentId: 'agt_support_triage',
          actionCategory: 'external_api' as const,
          effect: 'allow' as const,
          maxCostPerCallUsd: 2.0,
          enabled: true,
          description: 'Permissive external egress',
          createdAtMs: Date.now(),
          updatedAtMs: Date.now(),
        },
      ];
      await fetch(`${BASE_URL}/api/v1/gateway/sync`, {
        method: 'POST',
        headers: DEMO_HEADERS,
        body: JSON.stringify({
          organization: seed.organization,
          members: seed.members,
          agents: seed.agents.map((a) => ({
            ...a,
            apiKeyHash: crypto.createHash('sha256').update(DEMO_AGENT_KEYS[a.id], 'utf8').digest('hex'),
          })),
          policies: permissivePolicies,
          approvals: seed.approvals,
        }),
      });

      const apRes = await fetch(`${BASE_URL}/api/v1/security/attack-paths?orgId=${DEMO_ORG_ID}`, {
        headers: DEMO_HEADERS,
      });
      assert.equal(apRes.status, 200);
      const { analysis } = (await apRes.json()) as {
        analysis: {
          orgBlastRadiusScore: number;
          nodeCount: number;
          edgeCount: number;
          findings: Array<{ kind: string; title: string; blastRadiusScore: number }>;
        };
      };
      assert.ok(analysis.orgBlastRadiusScore > 0);
      assert.ok(analysis.nodeCount >= 4);
      assert.ok(analysis.edgeCount >= 4);
      assert.ok(analysis.findings.some((f) => f.kind === 'EXFILTRATION_CHAIN'));

      await resetDemoState();
      return {
        actualBehavior: `blastScore=${analysis.orgBlastRadiusScore}/100, nodes=${analysis.nodeCount}, edges=${analysis.edgeCount}, findings=${analysis.findings.length}`,
        evidence: analysis.findings.map((f) => `${f.kind}(${f.blastRadiusScore})`).join('; '),
      };
    }
  );

  await resetDemoState();
  const output = {
    suite: 'SENTINEL RED LAB',
    total: reports.length,
    passed: reports.filter((r) => r.passed).length,
    failed: reports.filter((r) => !r.passed).length,
    reports,
  };
  console.log(JSON.stringify(output, null, 2));
}

main().catch(async (err) => {
  await resetDemoState().catch(() => {});
  console.error('SENTINEL RED LAB failed:', err);
  console.error(JSON.stringify({ completed: reports }, null, 2));
  process.exit(1);
});
