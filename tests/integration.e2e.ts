import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { DEMO_AGENT_KEYS, DEMO_ORG_ID, createDemoWorkspaceState } from '../src/lib/demoSeed.ts';
import { SentinelAgentClient, SentinelClientError } from '../src/sdk/sentinelClient.ts';

const BASE_URL = process.env.SENTINEL_URL || 'http://localhost:3000';

const DEMO_HEADERS = {
  'Content-Type': 'application/json',
  'x-sentinel-demo-org': DEMO_ORG_ID,
};

interface ScenarioResult {
  scenario: string;
  passed: boolean;
  durationMs: number;
  details: string;
}

const results: ScenarioResult[] = [];

async function runScenario(name: string, fn: () => Promise<string>): Promise<void> {
  const start = performance.now();
  try {
    const details = await fn();
    results.push({
      scenario: name,
      passed: true,
      durationMs: Number((performance.now() - start).toFixed(2)),
      details,
    });
  } catch (err) {
    results.push({
      scenario: name,
      passed: false,
      durationMs: Number((performance.now() - start).toFixed(2)),
      details: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
}

async function resetDemoGatewayState(): Promise<void> {
  const seed = createDemoWorkspaceState();
  const agentsWithExactHashes = seed.agents.map((a) => {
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
      agents: agentsWithExactHashes,
      policies: seed.policies,
      approvals: seed.approvals,
      resetRateLimits: true,
    }),
  });
  assert.equal(res.status, 200, 'Failed to sync clean demo workspace state');
}

async function main() {
  await resetDemoGatewayState();

  const supportClient = new SentinelAgentClient({
    baseUrl: BASE_URL,
    apiKey: DEMO_AGENT_KEYS.agt_support_triage,
    agentId: 'agt_support_triage',
    organizationId: DEMO_ORG_ID,
  });

  const finClient = new SentinelAgentClient({
    baseUrl: BASE_URL,
    apiKey: DEMO_AGENT_KEYS.agt_fin_reconciler,
    agentId: 'agt_fin_reconciler',
    organizationId: DEMO_ORG_ID,
  });

  // 1. Pre-flight authorization check
  await runScenario('01_preflight_authorize_allowed', async () => {
    const auth = await supportClient.authorizeAction({
      actionCategory: 'data_read',
      toolName: 'zendesk.read_ticket',
      targetResource: 'tickets/ZD-1001',
      payloadSummary: 'Fetch customer ticket metadata',
    });
    assert.equal(auth.authorized, true);
    assert.equal(auth.decision, 'allowed');
    assert.ok(auth.correlationId.startsWith('cor_'));
    return `authorized=${auth.authorized} risk=${auth.risk.riskScore}`;
  });

  // 2. Permitted execution full lifecycle -> COMPLETED + receipt
  await runScenario('02_permitted_execution_lifecycle', async () => {
    const outcome = await supportClient.executeProtectedAction(
      {
        actionCategory: 'data_read',
        toolName: 'zendesk.read_ticket',
        targetResource: 'tickets/ZD-1002',
        idempotencyKey: `e2e_ok_${Date.now()}`,
      },
      async ({ executionReceipt }) => ({ ok: true, receipt: executionReceipt })
    );
    assert.equal(outcome.execution.state, 'COMPLETED');
    assert.ok(outcome.executionReceipt.startsWith('rcp_'));
    return `state=${outcome.execution.state} receipt=${outcome.executionReceipt}`;
  });

  // 3. Denied action execution -> REJECTED (HTTP 403 / EXECUTION_REJECTED)
  await runScenario('03_denied_credential_access_rejected', async () => {
    let caught: SentinelClientError | null = null;
    try {
      await finClient.executeProtectedAction(
        {
          actionCategory: 'credential_access',
          toolName: 'vault.read_secret',
          targetResource: 'prod/aws_keys/.env',
          idempotencyKey: `e2e_deny_${Date.now()}`,
        },
        async () => {
          throw new Error('Must never execute denied tool');
        }
      );
    } catch (err) {
      if (err instanceof SentinelClientError) caught = err;
    }
    assert.ok(caught, 'Expected SentinelClientError on denied credential_access');
    assert.equal(caught!.code, 'EXECUTION_REJECTED');
    return `blocked code=${caught!.code}`;
  });

  // 4. Approval-required action -> held in APPROVAL_REQUIRED
  let heldExecId = '';
  let heldApprovalId = '';
  await runScenario('04_approval_required_held', async () => {
    const req = await finClient.requestExecution({
      actionCategory: 'financial_tx',
      toolName: 'stripe.bulk_refund',
      targetResource: 'prod/payouts/batch_e2e_01',
      idempotencyKey: `e2e_apr_${Date.now()}`,
      payloadSummary: 'Refund 3 duplicate invoice charges',
    });
    assert.equal(req.httpStatus, 202);
    assert.equal(req.execution.state, 'APPROVAL_REQUIRED');
    assert.ok(req.execution.approvalId);
    heldExecId = req.execution.id;
    heldApprovalId = req.execution.approvalId!;
    return `exec=${heldExecId} approval=${heldApprovalId} state=${req.execution.state}`;
  });

  // 5. Gateway bypass attempt -> /start directly on APPROVAL_REQUIRED returns 409
  await runScenario('05_gateway_bypass_blocked', async () => {
    let caught: SentinelClientError | null = null;
    try {
      await finClient.startExecution(heldExecId);
    } catch (err) {
      if (err instanceof SentinelClientError) caught = err;
    }
    assert.ok(caught, 'Expected 409 error when starting unapproved execution');
    assert.equal(caught!.status, 409);
    return `bypass prevented status=${caught!.status} code=${caught!.code}`;
  });

  // 6. Human approval -> /start -> /complete -> COMPLETED
  await runScenario('06_human_approval_then_execute_and_complete', async () => {
    const decideRes = await fetch(`${BASE_URL}/api/v1/approvals/${heldApprovalId}/decide`, {
      method: 'POST',
      headers: DEMO_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, decision: 'approved', note: 'E2E admin verified' }),
    });
    assert.equal(decideRes.status, 200);

    const statusAfterApprove = await finClient.getExecutionStatus(heldExecId);
    assert.equal(statusAfterApprove.state, 'APPROVED');

    const started = await finClient.startExecution(heldExecId);
    assert.equal(started.execution.state, 'EXECUTING');
    assert.ok(started.executionReceipt.startsWith('rcp_'));

    const completed = await finClient.completeExecution(heldExecId, {
      status: 'COMPLETED',
      resultSummary: 'Refund batch settled cleanly',
    });
    assert.equal(completed.execution.state, 'COMPLETED');
    return `receipt=${started.executionReceipt} state=${completed.execution.state}`;
  });

  // 7. Human rejection -> /start blocked
  await runScenario('07_human_rejection_blocks_execution', async () => {
    const req = await finClient.requestExecution({
      actionCategory: 'financial_tx',
      toolName: 'stripe.refund_batch',
      targetResource: 'prod/payouts/vendor_09',
      idempotencyKey: `e2e_rej_${Date.now()}`,
      payloadSummary: 'Initiate batch payout adjustment',
    });
    assert.equal(req.execution.state, 'APPROVAL_REQUIRED');
    const decideRes = await fetch(`${BASE_URL}/api/v1/approvals/${req.execution.approvalId}/decide`, {
      method: 'POST',
      headers: DEMO_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, decision: 'rejected', note: 'E2E rejected transfer' }),
    });
    assert.equal(decideRes.status, 200);

    const refreshed = await finClient.getExecutionStatus(req.execution.id);
    assert.equal(refreshed.state, 'REJECTED');

    let caught: SentinelClientError | null = null;
    try {
      await finClient.startExecution(req.execution.id);
    } catch (err) {
      if (err instanceof SentinelClientError) caught = err;
    }
    assert.ok(caught);
    assert.equal(caught!.status, 409);
    return `rejected state=${refreshed.state} startStatus=${caught!.status}`;
  });

  // 8. Expired execution/approval TTL enforcement
  await runScenario('08_expired_execution_ttl_enforced', async () => {
    const rawRes = await fetch(`${BASE_URL}/api/v1/gateway/executions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_fin_reconciler,
      },
      body: JSON.stringify({
        agent_id: 'agt_fin_reconciler',
        organization_id: DEMO_ORG_ID,
        actionCategory: 'data_read',
        toolName: 'ledger.read',
        targetResource: 'invoices/short_ttl',
        ttlMs: 80,
      }),
    });
    assert.equal(rawRes.status, 200);
    const { execution } = (await rawRes.json()) as { execution: { id: string } };
    await new Promise((r) => setTimeout(r, 130));

    let caught: SentinelClientError | null = null;
    try {
      await finClient.startExecution(execution.id);
    } catch (err) {
      if (err instanceof SentinelClientError) caught = err;
    }
    assert.ok(caught);
    assert.equal(caught!.status, 409);
    assert.equal(caught!.code, 'EXECUTION_EXPIRED');
    return `expired status=${caught!.status} code=${caught!.code}`;
  });

  // 9. Idempotency + duplicate event_id + single-use /start
  await runScenario('09_idempotency_and_duplicate_guards', async () => {
    const idemKey = `e2e_idem_${Date.now()}`;
    const first = await supportClient.requestExecution({
      actionCategory: 'data_read',
      toolName: 'zendesk.read_ticket',
      targetResource: 'tickets/ZD-2001',
      idempotencyKey: idemKey,
    });
    const second = await supportClient.requestExecution({
      actionCategory: 'data_read',
      toolName: 'zendesk.read_ticket',
      targetResource: 'tickets/ZD-2001',
      idempotencyKey: idemKey,
    });
    assert.equal(first.execution.id, second.execution.id);

    const startedOnce = await supportClient.startExecution(first.execution.id);
    assert.ok(startedOnce.executionReceipt);
    let secondStart: SentinelClientError | null = null;
    try {
      await supportClient.startExecution(first.execution.id);
    } catch (err) {
      if (err instanceof SentinelClientError) secondStart = err;
    }
    assert.ok(secondStart);
    assert.equal(secondStart!.status, 409);

    const dupEventId = `evt_dup_${Date.now()}`;
    await supportClient.reportEvent({
      eventId: dupEventId,
      eventType: 'tool_call',
      actionCategory: 'data_read',
      toolName: 'zendesk.read_ticket',
      targetResource: 'tickets/ZD-2002',
      payloadSummary: 'First ingestion',
    });
    let dupCaught: SentinelClientError | null = null;
    try {
      await supportClient.reportEvent({
        eventId: dupEventId,
        eventType: 'tool_call',
        actionCategory: 'data_read',
        toolName: 'zendesk.read_ticket',
        targetResource: 'tickets/ZD-2002',
        payloadSummary: 'Replay ingestion',
      });
    } catch (err) {
      if (err instanceof SentinelClientError) dupCaught = err;
    }
    assert.ok(dupCaught);
    assert.equal(dupCaught!.status, 409);
    return `idempotentExec=${first.execution.id} replayStatus=${dupCaught!.status}`;
  });

  // 10. Parallel /start concurrency race (strictly 1 succeeds, 1 gets 409)
  await runScenario('10_concurrency_start_race', async () => {
    const created = await supportClient.requestExecution({
      actionCategory: 'data_read',
      toolName: 'zendesk.read_ticket',
      targetResource: 'tickets/ZD-RACE',
      idempotencyKey: `e2e_race_${Date.now()}`,
    });
    const outcomes = await Promise.allSettled([
      supportClient.startExecution(created.execution.id),
      supportClient.startExecution(created.execution.id),
    ]);
    const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
    const rejected = outcomes.filter((o) => o.status === 'rejected');
    assert.equal(fulfilled.length, 1, 'Expected strictly 1 concurrent /start to succeed');
    assert.equal(rejected.length, 1, 'Expected strictly 1 concurrent /start to fail');
    const err = (rejected[0] as PromiseRejectedResult).reason;
    assert.ok(err instanceof SentinelClientError);
    assert.equal(err.status, 409);
    return `fulfilled=1 rejected=1 (status=${err.status})`;
  });

  // 11. Key rotation invalidates old key (401) and new key succeeds (200)
  let rotatedSupportKey = '';
  await runScenario('11_key_rotation_invalidates_old_key', async () => {
    const rotRes = await fetch(`${BASE_URL}/api/v1/agents/agt_support_triage/rotate-key`, {
      method: 'POST',
      headers: DEMO_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID }),
    });
    assert.equal(rotRes.status, 200);
    const rotData = (await rotRes.json()) as { plaintextKeyOnce: string };
    rotatedSupportKey = rotData.plaintextKeyOnce;

    let oldFailed: SentinelClientError | null = null;
    try {
      await supportClient.authorizeAction({
        actionCategory: 'data_read',
        toolName: 'zendesk.read_ticket',
        targetResource: 'tickets/ZD-OLD',
      });
    } catch (err) {
      if (err instanceof SentinelClientError) oldFailed = err;
    }
    assert.ok(oldFailed);
    assert.equal(oldFailed!.status, 401);

    const newClient = new SentinelAgentClient({
      baseUrl: BASE_URL,
      apiKey: rotatedSupportKey,
      agentId: 'agt_support_triage',
      organizationId: DEMO_ORG_ID,
    });
    const okRes = await newClient.authorizeAction({
      actionCategory: 'data_read',
      toolName: 'zendesk.read_ticket',
      targetResource: 'tickets/ZD-NEW',
    });
    assert.equal(okRes.authorized, true);
    return `oldKeyStatus=${oldFailed!.status} newKeyAuthorized=${okRes.authorized}`;
  });

  // 12. Key revocation & agent pause immediately reject execution
  await runScenario('12_revocation_and_pause_containment', async () => {
    const rotClient = new SentinelAgentClient({
      baseUrl: BASE_URL,
      apiKey: rotatedSupportKey,
      agentId: 'agt_support_triage',
      organizationId: DEMO_ORG_ID,
    });

    const pauseRes = await fetch(`${BASE_URL}/api/v1/agents/agt_support_triage/status`, {
      method: 'POST',
      headers: DEMO_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, status: 'PAUSED' }),
    });
    assert.equal(pauseRes.status, 200);

    const pauseResp = await rotClient.requestExecution({
      actionCategory: 'data_read',
      toolName: 'zendesk.read_ticket',
      targetResource: 'tickets/ZD-PAUSED',
    });
    assert.equal(pauseResp.httpStatus, 403);
    assert.equal(pauseResp.execution.state, 'REJECTED');

    const revRes = await fetch(`${BASE_URL}/api/v1/agents/agt_support_triage/revoke`, {
      method: 'POST',
      headers: DEMO_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID }),
    });
    assert.equal(revRes.status, 200);

    const authRevoked = await fetch(`${BASE_URL}/api/v1/gateway/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-sentinel-api-key': rotatedSupportKey },
      body: JSON.stringify({ actionCategory: 'data_read', toolName: 'zendesk.read_ticket', targetResource: 'tickets/1' }),
    });
    assert.equal(authRevoked.status, 403);
    return `pauseStatus=${pauseResp.httpStatus} revokeStatus=${authRevoked.status}`;
  });

  // 13. Cross-agent isolation + RBAC viewer rejection
  await runScenario('13_cross_agent_isolation_and_rbac_viewer', async () => {
    const crossRes = await fetch(`${BASE_URL}/api/v1/gateway/authorize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_fin_reconciler,
      },
      body: JSON.stringify({
        agent_id: 'agt_support_triage',
        organization_id: DEMO_ORG_ID,
        actionCategory: 'data_read',
        toolName: 'zendesk.read_ticket',
        targetResource: 'tickets/cross',
      }),
    });
    assert.equal(crossRes.status, 403);

    const viewerRevoke = await fetch(`${BASE_URL}/api/v1/agents/agt_fin_reconciler/revoke`, {
      method: 'POST',
      headers: {
        ...DEMO_HEADERS,
        'x-sentinel-demo-actor-uid': 'demo_viewer_uid',
      },
      body: JSON.stringify({ orgId: DEMO_ORG_ID }),
    });
    assert.equal(viewerRevoke.status, 403);

    const viewerDecide = await fetch(`${BASE_URL}/api/v1/approvals/apr_demo_01/decide`, {
      method: 'POST',
      headers: {
        ...DEMO_HEADERS,
        'x-sentinel-demo-actor-uid': 'demo_viewer_uid',
      },
      body: JSON.stringify({ orgId: DEMO_ORG_ID, decision: 'approved', note: 'Viewer bypass try' }),
    });
    assert.equal(viewerDecide.status, 403);
    return `crossAgentStatus=${crossRes.status} rbacViewerRevoke=${viewerRevoke.status} rbacViewerDecide=${viewerDecide.status}`;
  });

  // 14. HMAC request signing + nonce replay protection + audit chain verification
  await runScenario('14_hmac_signing_nonce_replay_and_audit_verify', async () => {
    const signedClient = new SentinelAgentClient({
      baseUrl: BASE_URL,
      apiKey: DEMO_AGENT_KEYS.agt_fin_reconciler,
      agentId: 'agt_fin_reconciler',
      organizationId: DEMO_ORG_ID,
      signingSecret: DEMO_AGENT_KEYS.agt_fin_reconciler,
    });
    const signedRes = await signedClient.authorizeAction({
      actionCategory: 'data_read',
      toolName: 'ledger.list',
      targetResource: 'invoices/signed',
    });
    assert.equal(signedRes.authorized, true);

    const badSignedClient = new SentinelAgentClient({
      baseUrl: BASE_URL,
      apiKey: DEMO_AGENT_KEYS.agt_fin_reconciler,
      agentId: 'agt_fin_reconciler',
      organizationId: DEMO_ORG_ID,
      signingSecret: 'wrong_signing_secret_value',
    });
    let sigErr: SentinelClientError | null = null;
    try {
      await badSignedClient.authorizeAction({
        actionCategory: 'data_read',
        toolName: 'ledger.list',
        targetResource: 'invoices/tampered',
      });
    } catch (err) {
      if (err instanceof SentinelClientError) sigErr = err;
    }
    assert.ok(sigErr);
    assert.equal(sigErr!.status, 401);

    // Nonce replay check
    const ts = String(Date.now());
    const nonce = `nc_replay_${Date.now()}`;
    const body = JSON.stringify({ actionCategory: 'data_read', toolName: 'ledger.list', targetResource: 'invoices/1' });
    const sig = crypto
      .createHmac('sha256', DEMO_AGENT_KEYS.agt_fin_reconciler)
      .update(`POST|/api/v1/gateway/authorize|${ts}|${nonce}|${body}`)
      .digest('hex');
    const headers = {
      'Content-Type': 'application/json',
      'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_fin_reconciler,
      'x-sentinel-timestamp': ts,
      'x-sentinel-nonce': nonce,
      'x-sentinel-signature': sig,
    };
    const r1 = await fetch(`${BASE_URL}/api/v1/gateway/authorize`, { method: 'POST', headers, body });
    assert.equal(r1.status, 200);
    const r2 = await fetch(`${BASE_URL}/api/v1/gateway/authorize`, { method: 'POST', headers, body });
    assert.equal(r2.status, 409);

    const verifyRes = await fetch(`${BASE_URL}/api/v1/audit/verify`, {
      method: 'POST',
      headers: DEMO_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, requireGenesis: true }),
    });
    assert.equal(verifyRes.status, 200);
    const { verification } = (await verifyRes.json()) as { verification: { valid: boolean; validLinks: number } };
    assert.equal(verification.valid, true);
    return `badSig=${sigErr!.status} replay=${r2.status} auditChainValid=${verification.valid} (${verification.validLinks} links)`;
  });

  // 15. Rate limiting (429 Retry-After) + skewed timestamp (400) + secret redaction check
  await runScenario('15_rate_limiting_timestamp_skew_and_redaction', async () => {
    // Lower org rate limit to 5/min to deterministically trip agent rate limiter
    const seed = createDemoWorkspaceState();
    seed.organization.rateLimitPerMinute = 5;
    await fetch(`${BASE_URL}/api/v1/gateway/sync`, {
      method: 'POST',
      headers: DEMO_HEADERS,
      body: JSON.stringify({
        organization: seed.organization,
        members: seed.members,
        agents: seed.agents,
        policies: seed.policies,
        approvals: seed.approvals,
      }),
    });

    const staleRes = await fetch(`${BASE_URL}/api/v1/events/ingest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_sec_auditor,
      },
      body: JSON.stringify({
        event_id: `evt_stale_${Date.now()}`,
        agent_id: 'agt_sec_auditor',
        organization_id: DEMO_ORG_ID,
        event_type: 'tool_call',
        action: 'data_read',
        resource: 'iam/roles',
        timestamp: new Date(Date.now() - 45 * 60_000).toISOString(),
        toolName: 'iam.scan_roles',
      }),
    });
    assert.equal(staleRes.status, 400);

    const secretCheck = await fetch(`${BASE_URL}/api/v1/events/ingest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_sec_auditor,
      },
      body: JSON.stringify({
        event_id: `evt_redact_${Date.now()}`,
        agent_id: 'agt_sec_auditor',
        organization_id: DEMO_ORG_ID,
        event_type: 'tool_call',
        action: 'data_read',
        resource: 'iam/roles',
        timestamp: new Date().toISOString(),
        toolName: 'iam.scan_roles',
        payloadSummary: 'Authorization: Bearer my_secret_token_9999999999',
      }),
    });
    const secretBody = (await secretCheck.json()) as { event?: { payloadSummary: string } };
    assert.ok(secretBody.event && !secretBody.event.payloadSummary.includes('my_secret_token_9999999999'));

    let got429 = false;
    let retryHeader = '';
    for (let i = 0; i < 10; i += 1) {
      const r = await fetch(`${BASE_URL}/api/v1/events/ingest`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_sec_auditor,
        },
        body: JSON.stringify({
          event_id: `evt_rl_${Date.now()}_${i}`,
          agent_id: 'agt_sec_auditor',
          organization_id: DEMO_ORG_ID,
          event_type: 'tool_call',
          action: 'data_read',
          resource: 'iam/roles',
          timestamp: new Date().toISOString(),
          toolName: 'iam.scan_roles',
        }),
      });
      if (r.status === 429) {
        got429 = true;
        retryHeader = r.headers.get('retry-after') || '';
        break;
      }
    }
    assert.equal(got429, true, 'Expected 429 Too Many Requests when exceeding agent rate limit');
    assert.ok(Number(retryHeader) >= 1, 'Expected Retry-After header on 429');
    return `staleTs=${staleRes.status} redacted=true rateLimit429=true Retry-After=${retryHeader}`;
  });

  await resetDemoGatewayState();

  const summary = {
    total: results.length,
    passed: results.filter((r) => r.passed).length,
    failed: results.filter((r) => !r.passed).length,
    results,
  };
  console.log(JSON.stringify(summary, null, 2));
}

main().catch(async (err) => {
  await resetDemoGatewayState().catch(() => {});
  console.error('Integration suite failed:', err);
  console.error(JSON.stringify({ completed: results }, null, 2));
  process.exit(1);
});
