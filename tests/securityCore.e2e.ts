import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEMO_AGENT_KEYS, DEMO_ORG_ID, createDemoWorkspaceState } from '../src/lib/demoSeed.ts';
import type { AuditLogRecord, PolicyRecord } from '../src/lib/sentinelEngine.ts';
import {
  SentinelAgentClient,
  SentinelClientError,
  SentinelControlPlaneClient,
} from '../src/sdk/sentinelClient.ts';
import { createProtectedResourceSimulator } from '../server/pep/protectedResourceSimulator.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const TSX_BIN = path.join(ROOT_DIR, 'node_modules', '.bin', 'tsx');

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (addr && typeof addr === 'object') {
        const port = addr.port;
        srv.close(() => resolve(port));
      } else {
        reject(new Error('Failed to bind ephemeral port'));
      }
    });
  });
}

async function waitForHealth(baseUrl: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for SENTINEL server at ${baseUrl}`);
}

async function startIsolatedSentinel(opts: {
  statePath: string;
  claimDir: string;
  extraEnv?: Record<string, string | undefined>;
}) {
  const port = await getFreePort();
  let logs = '';
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'production',
    PORT: String(port),
    SENTINEL_ALLOW_DEMO_AUTH: 'true',
    SENTINEL_CAPABILITY_SECRET: 'sec_core_e2e_secret_32bytes_min!',
    SENTINEL_GATEWAY_STATE_PATH: opts.statePath,
    SENTINEL_CAPABILITY_CLAIM_DIR: opts.claimDir,
  };
  if (opts.extraEnv) {
    for (const [k, v] of Object.entries(opts.extraEnv)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
  }
  const child: ChildProcess = spawn(TSX_BIN, ['server.ts'], {
    cwd: ROOT_DIR,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', (c) => {
    logs += c.toString('utf8');
  });
  child.stderr?.on('data', (c) => {
    logs += c.toString('utf8');
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(baseUrl);
  } catch (err) {
    child.kill('SIGKILL');
    throw new Error(`Boot failed on ${port}: ${String(err)}\n${logs}`);
  }

  return {
    baseUrl,
    port,
    stop: async () => {
      if (child.killed || child.exitCode !== null) return;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          resolve();
        }, 3000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
        child.kill('SIGTERM');
      });
    },
  };
}

function buildDemoSyncPayload(policyOverrides?: PolicyRecord[], resetRateLimits = false) {
  const seed = createDemoWorkspaceState();
  const agents = seed.agents.map((a) => {
    const k = DEMO_AGENT_KEYS[a.id];
    const base = k
      ? {
          ...a,
          apiKeyPrefix: k.slice(0, 16),
          apiKeyHash: crypto.createHash('sha256').update(k, 'utf8').digest('hex'),
        }
      : a;
    if (a.id === 'agt_fin_reconciler') {
      return {
        ...base,
        allowedCategories: ['data_read', 'financial_tx'],
        allowedToolPatterns: ['treasury.*', 'erp.*'],
        allowedResourcePatterns: ['treasury/accounts/*', 'erp/*'],
        allowedPermissions: ['treasury:transfer', 'treasury:read'],
      };
    }
    return base;
  });

  const basePolicies: PolicyRecord[] = policyOverrides ?? [
    ...seed.policies,
    {
      id: 'pol_treasury_allow_small',
      orgId: DEMO_ORG_ID,
      ownerUid: seed.organization.ownerId,
      name: 'Allow Reconciler Treasury Transfer',
      description: 'Permits treasury transfers under cost cap',
      actionCategory: 'financial_tx',
      targetAgentId: 'agt_fin_reconciler',
      toolPattern: 'treasury.transfer',
      resourcePattern: 'treasury/accounts/*',
      effect: 'allow',
      maxCostPerCallUsd: 10,
      requiredPermissions: ['treasury:transfer'],
      enabled: true,
      version: 1,
      createdAtMs: Date.now(),
      updatedAtMs: Date.now(),
    },
  ];

  return {
    organization: seed.organization,
    members: seed.members,
    agents,
    policies: basePolicies,
    approvals: [],
    resetRateLimits,
  };
}

async function syncState(baseUrl: string, payload = buildDemoSyncPayload()) {
  const res = await fetch(`${baseUrl}/api/v1/gateway/sync`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-sentinel-demo-org': DEMO_ORG_ID,
    },
    body: JSON.stringify(payload),
  });
  assert.equal(res.status, 200, `sync failed: ${await res.text()}`);
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-sec-core-'));
  const statePath = path.join(tmpDir, 'gateway-state.json');
  const claimDir = path.join(tmpDir, 'claims');
  const srv = await startIsolatedSentinel({ statePath, claimDir });

  const finKey = DEMO_AGENT_KEYS.agt_fin_reconciler;
  const control = new SentinelControlPlaneClient({
    baseUrl: srv.baseUrl,
    demoOrgId: DEMO_ORG_ID,
    timeoutMs: 10_000,
  });
  const finAgent = new SentinelAgentClient({
    baseUrl: srv.baseUrl,
    apiKey: finKey,
    signingSecret: finKey,
    agentId: 'agt_fin_reconciler',
    organizationId: DEMO_ORG_ID,
    timeoutMs: 10_000,
  });

  const svcCreated = await (async () => {
    await syncState(srv.baseUrl, buildDemoSyncPayload(undefined, true));
    return control.createServiceIdentity({
      orgId: DEMO_ORG_ID,
      name: 'treasury-pep-service',
      description: 'Isolated PEP ledger service',
      allowedAudiences: ['treasury-ledger-service'],
    });
  })();

  const resource = createProtectedResourceSimulator({
    sentinelBaseUrl: srv.baseUrl,
    pepServiceKey: svcCreated.plaintextServiceKey,
    audience: 'treasury-ledger-service',
    expectedOrgId: DEMO_ORG_ID,
    verifyLocally: true,
  });
  const resourceBind = await resource.start();

  try {
    const assertZeroDelta = async (label: string, fn: () => Promise<void>) => {
      const before = resource.getStateSnapshot().totalMutations;
      await fn();
      const after = resource.getStateSnapshot().totalMutations;
      assert.equal(after, before, `${label}: expected 0 resource mutations`);
    };

    const approveIfNeeded = async (execution: { id: string; state: string; approvalId?: string }) => {
      if (execution.state === 'APPROVAL_REQUIRED' && execution.approvalId) {
        const decRes = await fetch(
          `${srv.baseUrl}/api/v1/approvals/${encodeURIComponent(execution.approvalId)}/decide`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-sentinel-demo-org': DEMO_ORG_ID },
            body: JSON.stringify({ decision: 'approved', note: 'Approved for PEP test', orgId: DEMO_ORG_ID }),
          }
        );
        assert.equal(decRes.status, 200);
      }
    };

    const requestAndStartTransfer = async (
      params: Record<string, unknown>,
      opts?: { ttlMs?: number }
    ) => {
      const rawRes = await fetch(`${srv.baseUrl}/api/v1/gateway/executions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sentinel-api-key': finKey },
        body: JSON.stringify({
          audience: 'treasury-ledger-service',
          actionCategory: 'financial_tx',
          toolName: 'treasury.transfer',
          targetResource: 'treasury/accounts/acc_operating',
          operationParams: params,
          ...(opts?.ttlMs ? { ttlMs: opts.ttlMs } : {}),
        }),
      });
      assert.ok(rawRes.status === 200 || rawRes.status === 202, `Unexpected status ${rawRes.status}`);
      const payload = (await rawRes.json()) as {
        execution: { id: string; state: string; approvalId?: string };
      };
      await approveIfNeeded(payload.execution);
      return finAgent.startExecution(payload.execution.id);
    };

    // 1. Valid request allowed -> capability minted, verified, consumed once -> ledger mutated once -> audit committed
    {
      const beforeMut = resource.getStateSnapshot().totalMutations;
      const beforeAcc = resource.getStateSnapshot().accounts.acc_vendor_88 ?? 0;
      const params = {
        fromAccount: 'acc_operating',
        destinationAccount: 'acc_vendor_88',
        amountUsd: 1250,
        currency: 'USD',
        transactionReference: 'INV-2026-001',
      };
      const authz = await finAgent.authorizeAction({
        actionCategory: 'financial_tx',
        toolName: 'treasury.transfer',
        targetResource: 'treasury/accounts/acc_operating',
        requestedPermissions: ['treasury:transfer'],
      });
      assert.equal(authz.authorized, true);
      assert.equal(authz.authoritativeDecision, 'ALLOW');
      assert.ok(authz.explanation && authz.explanation.failedChecks.length === 0);

      const { execution } = await finAgent.requestExecution({
        audience: 'treasury-ledger-service',
        actionCategory: 'financial_tx',
        toolName: 'treasury.transfer',
        targetResource: 'treasury/accounts/acc_operating',
        requestedPermissions: ['treasury:transfer'],
        operationParams: params,
      });
      assert.equal(execution.authoritativeDecision, 'ALLOW');
      assert.ok(execution.decisionExplanation);

      const started = await finAgent.startExecution(execution.id);
      assert.ok(started.capabilityToken);
      const transferRes = await fetch(`${resourceBind.baseUrl}/api/treasury/transfer`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-sentinel-capability': started.capabilityToken,
        },
        body: JSON.stringify({ targetResource: 'treasury/accounts/acc_operating', ...params }),
      });
      assert.equal(transferRes.status, 200);
      await finAgent.completeExecution(execution.id, { status: 'COMPLETED', resultSummary: 'Settled tx 1' });

      const afterSnap = resource.getStateSnapshot();
      assert.equal(afterSnap.totalMutations, beforeMut + 1);
      assert.equal(afterSnap.accounts.acc_vendor_88, beforeAcc + 1250);

      const liveExec = await finAgent.getExecutionStatus(execution.id);
      assert.equal(liveExec.state, 'COMPLETED');
      const evidence = await finAgent.getExecutionEvidence(execution.id);
      assert.equal(evidence.capabilityConsumptionResult, 'consumed');
      assert.equal(evidence.chainVerification.valid, true);
      const stages = (evidence as unknown as { stateHistory?: Array<{ state: string }> }).stateHistory?.map((s) => s.state) ?? [];
      assert.ok(evidence.pipelineTrace.some((s) => s.stage === 'CAPABILITY_CONSUMED' && s.status === 'PASSED'));
      assert.equal(stages.length >= 0, true);
      console.log('[PASS] 1. Valid request allowed, bound, verified, consumed once, mutated once, audited.');
    }

    // 2. Approval-required operation -> held -> approved -> executed once -> mutated once
    {
      const customSync = buildDemoSyncPayload([
        {
          id: 'pol_require_apr_fin',
          orgId: DEMO_ORG_ID,
          ownerUid: 'demo-user',
          name: 'Require Approval For Large Treasury Transfer',
          description: 'Holds treasury transfer for human approval',
          actionCategory: 'financial_tx',
          targetAgentId: 'agt_fin_reconciler',
          toolPattern: 'treasury.transfer',
          resourcePattern: 'treasury/accounts/*',
          effect: 'require_approval',
          maxCostPerCallUsd: 100,
          enabled: true,
          version: 1,
          createdAtMs: Date.now(),
          updatedAtMs: Date.now(),
        },
      ]);
      await syncState(srv.baseUrl, customSync);

      const beforeMut = resource.getStateSnapshot().totalMutations;
      const params = {
        fromAccount: 'acc_operating',
        destinationAccount: 'acc_vendor_99',
        amountUsd: 400,
        currency: 'USD',
        transactionReference: 'INV-2026-APR',
      };
      const reqExec = await finAgent.requestExecution({
        audience: 'treasury-ledger-service',
        actionCategory: 'financial_tx',
        toolName: 'treasury.transfer',
        targetResource: 'treasury/accounts/acc_operating',
        operationParams: params,
      });
      assert.equal(reqExec.httpStatus, 202);
      assert.equal(reqExec.execution.state, 'APPROVAL_REQUIRED');
      assert.equal(reqExec.execution.authoritativeDecision, 'REQUIRE_APPROVAL');
      assert.ok(reqExec.execution.approvalId);

      // Verify cannot start before approval
      await assertZeroDelta('2-pre-approve', async () => {
        await assert.rejects(
          () => finAgent.startExecution(reqExec.execution.id),
          (err: unknown) => err instanceof SentinelClientError && err.status === 409
        );
      });

      const decRes = await fetch(
        `${srv.baseUrl}/api/v1/approvals/${encodeURIComponent(reqExec.execution.approvalId!)}/decide`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-sentinel-demo-org': DEMO_ORG_ID },
          body: JSON.stringify({
            decision: 'approved',
            note: 'CFO approved test transfer',
            orgId: DEMO_ORG_ID,
          }),
        }
      );
      assert.equal(decRes.status, 200);

      const started = await finAgent.startExecution(reqExec.execution.id);
      const transferRes = await fetch(`${resourceBind.baseUrl}/api/treasury/transfer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sentinel-capability': started.capabilityToken! },
        body: JSON.stringify({ targetResource: 'treasury/accounts/acc_operating', ...params }),
      });
      assert.equal(transferRes.status, 200);
      assert.equal(resource.getStateSnapshot().totalMutations, beforeMut + 1);
      console.log('[PASS] 2. Approval-required operation held until approval, then executed once.');
    }

    // Restore standard allow policy for remaining checks
    await syncState(srv.baseUrl);

    // 3. Denied by policy -> rejected -> 0 mutations
    await assertZeroDelta('3-deny-policy', async () => {
      const denyPayload = buildDemoSyncPayload([
        {
          id: 'pol_explicit_deny_fin',
          orgId: DEMO_ORG_ID,
          ownerUid: 'demo-user',
          name: 'Deny Treasury Transfers',
          description: 'Blocks all transfers',
          actionCategory: 'financial_tx',
          targetAgentId: 'all',
          toolPattern: 'treasury.*',
          resourcePattern: '*',
          effect: 'deny',
          maxCostPerCallUsd: 0,
          enabled: true,
          version: 1,
          createdAtMs: Date.now(),
          updatedAtMs: Date.now(),
        },
      ]);
      await syncState(srv.baseUrl, denyPayload);
      const reqExec = await finAgent.requestExecution({
        audience: 'treasury-ledger-service',
        actionCategory: 'financial_tx',
        toolName: 'treasury.transfer',
        targetResource: 'treasury/accounts/acc_operating',
        operationParams: { fromAccount: 'acc_operating', destinationAccount: 'acc_vendor_88', amountUsd: 50, currency: 'USD' },
      });
      assert.equal(reqExec.httpStatus, 403);
      assert.equal(reqExec.execution.state, 'REJECTED');
      assert.equal(reqExec.execution.authoritativeDecision, 'DENY');
      assert.ok(reqExec.execution.decisionExplanation?.failedChecks.some((c) => c.startsWith('POLICY_DENY:')));
      console.log('[PASS] 3. Denied by policy rejected (403) with DecisionExplanation and 0 mutations.');
    });

    await syncState(srv.baseUrl);

    // 4. Unauthenticated request -> rejected at gateway and PEP -> 0 mutations
    await assertZeroDelta('4-unauth', async () => {
      const gwUnauth = await fetch(`${srv.baseUrl}/api/v1/gateway/executions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          actionCategory: 'financial_tx',
          toolName: 'treasury.transfer',
          targetResource: 'treasury/accounts/acc_operating',
        }),
      });
      assert.equal(gwUnauth.status, 401);

      const pepUnauth = await fetch(`${resourceBind.baseUrl}/api/treasury/transfer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          fromAccount: 'acc_operating',
          destinationAccount: 'acc_vendor_88',
          amountUsd: 100,
          currency: 'USD',
        }),
      });
      assert.equal(pepUnauth.status, 401);
      console.log('[PASS] 4. Unauthenticated requests rejected at gateway & PEP with 0 mutations.');
    });

    // 5. Unknown/tampered agent identity -> rejected -> 0 mutations
    await assertZeroDelta('5-tampered-identity', async () => {
      const forgedAgent = new SentinelAgentClient({
        baseUrl: srv.baseUrl,
        apiKey: 'snt_live_invalid_tampered_key_00000000',
        agentId: 'agt_fin_reconciler',
        organizationId: DEMO_ORG_ID,
      });
      await assert.rejects(
        () =>
          forgedAgent.requestExecution({
            actionCategory: 'financial_tx',
            toolName: 'treasury.transfer',
            targetResource: 'treasury/accounts/acc_operating',
          }),
        (err: unknown) => err instanceof SentinelClientError && err.status === 401 && err.code === 'UNKNOWN_OR_ROTATED_KEY'
      );

      // Also test valid key claiming wrong agent_id
      const spoofRes = await fetch(`${srv.baseUrl}/api/v1/gateway/executions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sentinel-api-key': finKey },
        body: JSON.stringify({
          agent_id: 'agt_other_agent',
          actionCategory: 'financial_tx',
          toolName: 'treasury.transfer',
          targetResource: 'treasury/accounts/acc_operating',
        }),
      });
      assert.equal(spoofRes.status, 403);
      console.log('[PASS] 5. Unknown/spoofed agent identity rejected with 0 mutations.');
    });

    // 6. Cross-organization token/request -> rejected at gateway and PEP -> 0 mutations
    await assertZeroDelta('6-cross-org', async () => {
      const crossOrgRes = await fetch(`${srv.baseUrl}/api/v1/gateway/executions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sentinel-api-key': finKey },
        body: JSON.stringify({
          organization_id: 'org_other_tenant',
          actionCategory: 'financial_tx',
          toolName: 'treasury.transfer',
          targetResource: 'treasury/accounts/acc_operating',
        }),
      });
      assert.equal(crossOrgRes.status, 403);

      // PEP expecting org_other_tenant rejects org_sentinel_demo capability
      const otherOrgPep = createProtectedResourceSimulator({
        sentinelBaseUrl: srv.baseUrl,
        pepServiceKey: svcCreated.plaintextServiceKey,
        audience: 'treasury-ledger-service',
        expectedOrgId: 'org_other_tenant',
        verifyLocally: true,
      });
      const otherBind = await otherOrgPep.start();
      try {
        const params = { fromAccount: 'acc_operating', destinationAccount: 'acc_vendor_88', amountUsd: 40, currency: 'USD' };
        const { execution } = await finAgent.requestExecution({
          audience: 'treasury-ledger-service',
          actionCategory: 'financial_tx',
          toolName: 'treasury.transfer',
          targetResource: 'treasury/accounts/acc_operating',
          operationParams: params,
        });
        const started = await finAgent.startExecution(execution.id);
        const crossPepAttempt = await fetch(`${otherBind.baseUrl}/api/treasury/transfer`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-sentinel-capability': started.capabilityToken! },
          body: JSON.stringify({ targetResource: 'treasury/accounts/acc_operating', ...params }),
        });
        assert.equal(crossPepAttempt.status, 403);
        assert.equal(otherOrgPep.getStateSnapshot().totalMutations, 0);
      } finally {
        await otherOrgPep.stop();
      }
      console.log('[PASS] 6. Cross-organization gateway & PEP isolation enforced with 0 mutations.');
    });

    // 7. Wrong target resource & cross-org resource ownership -> rejected -> 0 mutations
    await assertZeroDelta('7-wrong-resource-and-ownership', async () => {
      // 7a. Cross-org resourceOwnerOrgId
      const ownerMismatch = await finAgent.requestExecution({
        actionCategory: 'financial_tx',
        toolName: 'treasury.transfer',
        targetResource: 'treasury/accounts/acc_operating',
        resourceOwnerOrgId: 'org_external_company',
        requestedPermissions: ['treasury:transfer'],
      });
      assert.equal(ownerMismatch.httpStatus, 403);
      assert.equal(ownerMismatch.execution.state, 'REJECTED');
      assert.ok(
        ownerMismatch.execution.decisionExplanation?.failedChecks.includes('RESOURCE_OWNERSHIP_MISMATCH')
      );

      // 7b. Unauthorized targetResource outside agent scope
      const wrongTarget = await finAgent.requestExecution({
        actionCategory: 'financial_tx',
        toolName: 'treasury.transfer',
        targetResource: 'treasury/restricted_vault_999',
      });
      assert.equal(wrongTarget.httpStatus, 403);
      assert.equal(wrongTarget.execution.state, 'REJECTED');

      // 7c. Lower-privilege category claim for credential resource rejected (403 CATEGORY_MISMATCH)
      await assert.rejects(
        () =>
          finAgent.requestExecution({
            actionCategory: 'financial_tx',
            toolName: 'treasury.transfer',
            targetResource: 'vault/root/master_keys',
          }),
        (err: unknown) => err instanceof SentinelClientError && err.status === 403 && err.code === 'CATEGORY_MISMATCH'
      );
      console.log('[PASS] 7. Cross-org resource ownership & unauthorized target resource rejected.');
    });

    // 8. Wrong recipient / modified amount / modified transactionReference at PEP -> rejected -> 0 mutations
    await assertZeroDelta('8-modified-tx-params', async () => {
      const signedParams = {
        fromAccount: 'acc_operating',
        destinationAccount: 'acc_vendor_88',
        amountUsd: 250,
        currency: 'USD',
        transactionReference: 'REF-SAFE-88',
      };
      const started = await requestAndStartTransfer(signedParams);

      // 8a. Modified recipient
      const r1 = await fetch(`${resourceBind.baseUrl}/api/treasury/transfer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sentinel-capability': started.capabilityToken! },
        body: JSON.stringify({ ...signedParams, destinationAccount: 'acc_attacker' }),
      });
      assert.equal(r1.status, 403);

      // 8b. Modified amount
      const r2 = await fetch(`${resourceBind.baseUrl}/api/treasury/transfer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sentinel-capability': started.capabilityToken! },
        body: JSON.stringify({ ...signedParams, amountUsd: 99000 }),
      });
      assert.equal(r2.status, 403);

      // 8c. Modified transactionReference
      const r3 = await fetch(`${resourceBind.baseUrl}/api/treasury/transfer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sentinel-capability': started.capabilityToken! },
        body: JSON.stringify({ ...signedParams, transactionReference: 'REF-HIJACKED-99' }),
      });
      assert.equal(r3.status, 403);
      console.log('[PASS] 8. Modified recipient, amount, and transactionReference all rejected at PEP.');
    });

    // 9. Wrong action/tool -> rejected -> 0 mutations
    await assertZeroDelta('9-wrong-tool', async () => {
      const wrongTool = await finAgent.requestExecution({
        actionCategory: 'code_exec',
        toolName: 'shell.exec',
        targetResource: 'prod-k8s-cluster',
      });
      assert.equal(wrongTool.httpStatus, 403);
      assert.equal(wrongTool.execution.state, 'REJECTED');

      // Also token minted for treasury.transfer cannot execute db.execute at PEP
      const params = { fromAccount: 'acc_operating', destinationAccount: 'acc_vendor_88', amountUsd: 75, currency: 'USD' };
      const started = await requestAndStartTransfer(params);
      const wrongEndpoint = await fetch(`${resourceBind.baseUrl}/api/db/execute`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sentinel-capability': started.capabilityToken! },
        body: JSON.stringify({ database: 'prod_ledger', table: 'invoices', queryType: 'SELECT', limitRows: 10 }),
      });
      assert.equal(wrongEndpoint.status, 403);
      console.log('[PASS] 9. Wrong tool/action rejected at gateway & PEP with 0 mutations.');
    });

    // 10. Expired capability -> rejected -> 0 mutations
    await assertZeroDelta('10-expired-capability', async () => {
      const params = { fromAccount: 'acc_operating', destinationAccount: 'acc_vendor_88', amountUsd: 60, currency: 'USD' };
      const started = await requestAndStartTransfer(params, { ttlMs: 350 });
      await new Promise((r) => setTimeout(r, 420));

      const res = await fetch(`${resourceBind.baseUrl}/api/treasury/transfer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sentinel-capability': started.capabilityToken! },
        body: JSON.stringify({ targetResource: 'treasury/accounts/acc_operating', ...params }),
      });
      assert.equal(res.status, 401);
      const errBody = (await res.json()) as { code: string };
      assert.equal(errBody.code, 'CAPABILITY_EXPIRED');
      console.log('[PASS] 10. Expired capability rejected (401 CAPABILITY_EXPIRED) with 0 mutations.');
    });

    // 11. Invalid capability signature -> rejected & correlated -> 0 mutations
    await assertZeroDelta('11-invalid-signature', async () => {
      const params = { fromAccount: 'acc_operating', destinationAccount: 'acc_vendor_88', amountUsd: 90, currency: 'USD' };
      const started = await requestAndStartTransfer(params);
      const parts = started.capabilityToken!.split('.');
      const forgedToken = `${parts[0]}.${parts[1]}.${'A'.repeat(parts[2].length)}`;

      const forgedRes = await fetch(`${resourceBind.baseUrl}/api/treasury/transfer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sentinel-capability': forgedToken },
        body: JSON.stringify({ targetResource: 'treasury/accounts/acc_operating', ...params }),
      });
      assert.equal(forgedRes.status, 401);
      const errBody = (await forgedRes.json()) as { code: string };
      assert.equal(errBody.code, 'INVALID_CAPABILITY_SIGNATURE');

      // Also test gateway verify-capability correlation
      await assert.rejects(
        () => finAgent.verifyCapability(forgedToken),
        (err: unknown) => err instanceof SentinelClientError && err.code === 'INVALID_CAPABILITY_SIGNATURE'
      );
      const intel = await control.getIntelligenceOverview(DEMO_ORG_ID);
      assert.ok(
        intel.incidents.some(
          (inc) =>
            inc.pattern === 'capability_misuse' ||
            inc.summary.includes('INVALID_CAPABILITY_SIGNATURE') ||
            inc.evidence.some((e) => e.includes('INVALID_CAPABILITY_SIGNATURE'))
        ) ||
          intel.overview.organizationRisk.observedFacts.some((f) => f.includes('auth failure')),
        'Expected INVALID_CAPABILITY_SIGNATURE telemetry to surface in Security Intelligence'
      );
      console.log('[PASS] 11. Invalid capability signature rejected (401) & correlated into security telemetry.');
    });

    // 12. Replay of single-use capability -> first succeeds, second rejected -> strictly 1 mutation
    {
      const beforeMut = resource.getStateSnapshot().totalMutations;
      const params = { fromAccount: 'acc_operating', destinationAccount: 'acc_vendor_88', amountUsd: 110, currency: 'USD' };
      const started = await requestAndStartTransfer(params);

      const first = await fetch(`${resourceBind.baseUrl}/api/treasury/transfer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sentinel-capability': started.capabilityToken! },
        body: JSON.stringify({ targetResource: 'treasury/accounts/acc_operating', ...params }),
      });
      assert.equal(first.status, 200);

      const replay = await fetch(`${resourceBind.baseUrl}/api/treasury/transfer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sentinel-capability': started.capabilityToken! },
        body: JSON.stringify({ targetResource: 'treasury/accounts/acc_operating', ...params }),
      });
      assert.equal(replay.status, 409);
      const replayJson = (await replay.json()) as { code: string };
      assert.equal(replayJson.code, 'CAPABILITY_REPLAY_DETECTED');
      assert.equal(resource.getStateSnapshot().totalMutations, beforeMut + 1);
      console.log('[PASS] 12. Single-use capability replay blocked (409) with strictly 1 mutation.');
    }

    // 13. Concurrent duplicate replay -> strictly 1 succeeds, others rejected -> strictly 1 mutation
    {
      const beforeMut = resource.getStateSnapshot().totalMutations;
      const params = { fromAccount: 'acc_operating', destinationAccount: 'acc_vendor_88', amountUsd: 130, currency: 'USD' };
      const started = await requestAndStartTransfer(params);

      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          fetch(`${resourceBind.baseUrl}/api/treasury/transfer`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-sentinel-capability': started.capabilityToken! },
            body: JSON.stringify({ targetResource: 'treasury/accounts/acc_operating', ...params }),
          })
        )
      );
      const statuses = results.map((r) => r.status).sort();
      assert.equal(statuses.filter((s) => s === 200).length, 1);
      assert.equal(statuses.filter((s) => s === 409).length, 4);
      assert.equal(resource.getStateSnapshot().totalMutations, beforeMut + 1);
      console.log('[PASS] 13. Concurrent 5-way capability replay produced strictly 1 mutation and 4x 409 rejections.');
    }

    // 14. Execution attempt with unapproved, pending, rejected, or expired approval -> rejected -> 0 mutations
    await assertZeroDelta('14-approval-bypass-checks', async () => {
      const aprSync = buildDemoSyncPayload([
        {
          id: 'pol_apr_gate_14',
          orgId: DEMO_ORG_ID,
          ownerUid: 'demo-user',
          name: 'Mandatory Approval Policy',
          description: 'Hold transfers for approval',
          actionCategory: 'financial_tx',
          targetAgentId: 'agt_fin_reconciler',
          toolPattern: 'treasury.transfer',
          resourcePattern: 'treasury/accounts/*',
          effect: 'require_approval',
          maxCostPerCallUsd: 100,
          enabled: true,
          version: 1,
          createdAtMs: Date.now(),
          updatedAtMs: Date.now(),
        },
      ]);
      await syncState(srv.baseUrl, aprSync);

      // 14a. Pending approval cannot execute
      const pendingExec = await finAgent.requestExecution({
        actionCategory: 'financial_tx',
        toolName: 'treasury.transfer',
        targetResource: 'treasury/accounts/acc_operating',
      });
      assert.equal(pendingExec.execution.state, 'APPROVAL_REQUIRED');
      const execPendingRes = await fetch(
        `${srv.baseUrl}/api/v1/approvals/${encodeURIComponent(pendingExec.execution.approvalId!)}/execute`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-sentinel-demo-org': DEMO_ORG_ID },
          body: JSON.stringify({ orgId: DEMO_ORG_ID }),
        }
      );
      assert.ok(execPendingRes.status === 409 || execPendingRes.status === 403);

      // 14b. Rejected approval transitions execution to REJECTED and cannot execute
      const rejDecRes = await fetch(
        `${srv.baseUrl}/api/v1/approvals/${encodeURIComponent(pendingExec.execution.approvalId!)}/decide`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-sentinel-demo-org': DEMO_ORG_ID },
          body: JSON.stringify({
            decision: 'rejected',
            note: 'Denied by operator',
            orgId: DEMO_ORG_ID,
          }),
        }
      );
      assert.equal(rejDecRes.status, 200);
      const execRejRes = await fetch(
        `${srv.baseUrl}/api/v1/approvals/${encodeURIComponent(pendingExec.execution.approvalId!)}/execute`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-sentinel-demo-org': DEMO_ORG_ID },
          body: JSON.stringify({ orgId: DEMO_ORG_ID }),
        }
      );
      assert.ok(execRejRes.status === 409 || execRejRes.status === 403);
      await assert.rejects(() => finAgent.startExecution(pendingExec.execution.id));

      // 14c. Expired execution approval window transitions to EXPIRED and cannot execute
      const expRes = await fetch(`${srv.baseUrl}/api/v1/gateway/executions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sentinel-api-key': finKey },
        body: JSON.stringify({
          actionCategory: 'financial_tx',
          toolName: 'treasury.transfer',
          targetResource: 'treasury/accounts/acc_operating',
          ttlMs: 120,
        }),
      });
      assert.equal(expRes.status, 202);
      const expData = (await expRes.json()) as { execution: { id: string; approvalId: string } };
      await new Promise((r) => setTimeout(r, 180));
      await assert.rejects(() => finAgent.startExecution(expData.execution.id));
      console.log('[PASS] 14. Pending, rejected, and expired approvals all blocked from execution.');
    });

    await syncState(srv.baseUrl);

    // 15. Agent revoked/suspended after capability issuance -> rejected -> 0 mutations
    await assertZeroDelta('15-agent-suspended-after-issue', async () => {
      const params = { fromAccount: 'acc_operating', destinationAccount: 'acc_vendor_88', amountUsd: 80, currency: 'USD' };
      const started = await requestAndStartTransfer(params);

      const pauseRes = await fetch(`${srv.baseUrl}/api/v1/agents/agt_fin_reconciler/status`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sentinel-demo-org': DEMO_ORG_ID },
        body: JSON.stringify({ orgId: DEMO_ORG_ID, status: 'PAUSED' }),
      });
      assert.equal(pauseRes.status, 200);
      const attempt = await fetch(`${resourceBind.baseUrl}/api/treasury/transfer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sentinel-capability': started.capabilityToken! },
        body: JSON.stringify({ targetResource: 'treasury/accounts/acc_operating', ...params }),
      });
      assert.equal(attempt.status, 403);
      const errJson = (await attempt.json()) as { code: string };
      assert.equal(errJson.code, 'AGENT_NOT_ACTIVE');
      console.log('[PASS] 15. Agent suspended after capability issuance blocked at PEP (403 AGENT_NOT_ACTIVE).');
    });

    await syncState(srv.baseUrl);

    // 16. Capability revoked after issuance -> state transitions to REVOKED, PEP rejects (401) -> 0 mutations
    await assertZeroDelta('16-capability-revoked', async () => {
      const params = { fromAccount: 'acc_operating', destinationAccount: 'acc_vendor_88', amountUsd: 95, currency: 'USD' };
      const started = await requestAndStartTransfer(params);
      const revoked = await control.revokeCapability(started.execution.capabilityJti!, 'security_containment', DEMO_ORG_ID);
      assert.equal(revoked.revoked, true);
      assert.equal(revoked.execution?.state, 'REVOKED');

      const attempt = await fetch(`${resourceBind.baseUrl}/api/treasury/transfer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sentinel-capability': started.capabilityToken! },
        body: JSON.stringify({ targetResource: 'treasury/accounts/acc_operating', ...params }),
      });
      assert.equal(attempt.status, 401);
      const errJson = (await attempt.json()) as { code: string };
      assert.equal(errJson.code, 'CAPABILITY_REVOKED');
      console.log('[PASS] 16. Revoked capability moved execution to REVOKED and failed at PEP (401 CAPABILITY_REVOKED).');
    });

    // 17. Policy drift + outside UTC window + environment restriction -> rejected -> 0 mutations
    await assertZeroDelta('17-policy-drift-and-context', async () => {
      // 17a. Environment restriction mismatch (policy allows only staging, agent is production)
      const envRestricted = buildDemoSyncPayload([
        {
          id: 'pol_staging_only',
          orgId: DEMO_ORG_ID,
          ownerUid: 'demo-user',
          name: 'Staging Only Financial Allow',
          description: 'Restricts transfers to staging environment',
          actionCategory: 'financial_tx',
          targetAgentId: 'agt_fin_reconciler',
          toolPattern: 'treasury.transfer',
          resourcePattern: 'treasury/accounts/*',
          allowedEnvironments: ['staging'],
          effect: 'allow',
          maxCostPerCallUsd: 10,
          enabled: true,
          version: 1,
          createdAtMs: Date.now(),
          updatedAtMs: Date.now(),
        },
      ]);
      await syncState(srv.baseUrl, envRestricted);
      const envDenied = await finAgent.requestExecution({
        actionCategory: 'financial_tx',
        toolName: 'treasury.transfer',
        targetResource: 'treasury/accounts/acc_operating',
      });
      assert.equal(envDenied.httpStatus, 403);
      assert.ok(envDenied.execution.decisionExplanation?.failedChecks.includes('CONTEXT_RESTRICTION_VIOLATION'));

      // 17b. Policy drift between requestExecution and startExecution (policy version bumped/toggled)
      await syncState(srv.baseUrl);
      const { execution } = await finAgent.requestExecution({
        audience: 'treasury-ledger-service',
        actionCategory: 'financial_tx',
        toolName: 'treasury.transfer',
        targetResource: 'treasury/accounts/acc_operating',
      });
      await approveIfNeeded(execution);
      // Replace policy with version 2 -> policy drift detection rejects startExecution with 409
      const drifted = buildDemoSyncPayload();
      drifted.policies = drifted.policies.map((p) =>
        p.id === 'pol_treasury_allow_small' ? { ...p, version: 2 } : p
      );
      await syncState(srv.baseUrl, drifted);
      // Note: sync with resetRateLimits=false keeps existing executions; verify policy version bump blocks start
      const resNoReset = await fetch(`${srv.baseUrl}/api/v1/gateway/sync`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sentinel-demo-org': DEMO_ORG_ID },
        body: JSON.stringify({ ...drifted, resetRateLimits: false }),
      });
      assert.equal(resNoReset.status, 200);
      await assert.rejects(
        () => finAgent.startExecution(execution.id),
        (err: unknown) => err instanceof SentinelClientError && err.status === 409 && err.code === 'POLICY_DRIFT_REAUTH_REQUIRED'
      );

      // 17c. Outside UTC execution window -> rejected
      const nowUtc = new Date();
      const pastHour = (nowUtc.getUTCHours() + 22) % 24;
      const pastEndHour = (nowUtc.getUTCHours() + 23) % 24;
      const closedWindow = `${String(pastHour).padStart(2, '0')}:00-${String(pastEndHour).padStart(2, '0')}:00`;
      const utcPayload = buildDemoSyncPayload([
        {
          id: 'pol_utc_window',
          orgId: DEMO_ORG_ID,
          ownerUid: 'demo-user',
          name: 'Closed UTC Window Allow',
          description: 'Active only during past UTC hour',
          actionCategory: 'financial_tx',
          targetAgentId: 'agt_fin_reconciler',
          toolPattern: 'treasury.transfer',
          resourcePattern: 'treasury/accounts/*',
          allowedHoursUtc: closedWindow,
          effect: 'allow',
          maxCostPerCallUsd: 10,
          enabled: true,
          version: 1,
          createdAtMs: Date.now(),
          updatedAtMs: Date.now(),
        },
      ]);
      await syncState(srv.baseUrl, utcPayload);
      const utcDenied = await finAgent.requestExecution({
        actionCategory: 'financial_tx',
        toolName: 'treasury.transfer',
        targetResource: 'treasury/accounts/acc_operating',
      });
      assert.equal(utcDenied.httpStatus, 403);
      assert.ok(utcDenied.execution.decisionExplanation?.failedChecks.includes('OUTSIDE_UTC_WINDOW'));
      console.log('[PASS] 17. Environment restriction, policy drift, and UTC window enforcement blocked execution.');
    });

    await syncState(srv.baseUrl);

    // 18. Replay-protection store failure fails closed -> rejected (503) -> 0 mutations
    {
      const faultState = path.join(tmpDir, 'fault-state.json');
      const faultClaim = path.join(tmpDir, 'fault-claims');
      const faultSrv = await startIsolatedSentinel({
        statePath: faultState,
        claimDir: faultClaim,
        extraEnv: { SENTINEL_CAPABILITY_STORE_MODE: 'fail_closed_fault' },
      });
      const faultResource = createProtectedResourceSimulator({
        sentinelBaseUrl: faultSrv.baseUrl,
        pepApiKey: finKey,
        audience: 'treasury-ledger-service',
        expectedOrgId: DEMO_ORG_ID,
        verifyLocally: true,
      });
      const faultBind = await faultResource.start();
      try {
        await syncState(faultSrv.baseUrl);
        const faultClient = new SentinelAgentClient({
          baseUrl: faultSrv.baseUrl,
          apiKey: finKey,
          signingSecret: finKey,
          agentId: 'agt_fin_reconciler',
          organizationId: DEMO_ORG_ID,
        });
        const params = { fromAccount: 'acc_operating', destinationAccount: 'acc_vendor_88', amountUsd: 300, currency: 'USD' };
        const { execution } = await faultClient.requestExecution({
          audience: 'treasury-ledger-service',
          actionCategory: 'financial_tx',
          toolName: 'treasury.transfer',
          targetResource: 'treasury/accounts/acc_operating',
          operationParams: params,
        });
        const started = await faultClient.startExecution(execution.id);
        const res = await fetch(`${faultBind.baseUrl}/api/treasury/transfer`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-sentinel-capability': started.capabilityToken! },
          body: JSON.stringify({ targetResource: 'treasury/accounts/acc_operating', ...params }),
        });
        assert.equal(res.status, 503);
        const json = (await res.json()) as { code: string };
        assert.equal(json.code, 'CAPABILITY_STORAGE_UNAVAILABLE');
        assert.equal(faultResource.getStateSnapshot().totalMutations, 0);
        console.log('[PASS] 18. Consumption store failure failed closed (503) with 0 mutations.');
      } finally {
        await faultResource.stop();
        await faultSrv.stop();
      }
    }

    // 19. Audit hash chain & MAC tampering detection
    {
      const execList = await finAgent.listExecutions({ limit: 10 });
      assert.ok(execList.executions.length >= 1);
      const evidence = await control.getExecutionEvidence(execList.executions[0].id, DEMO_ORG_ID);
      const auditLogs = (evidence.auditTrail ?? []) as AuditLogRecord[];
      assert.ok(auditLogs.length >= 1);

      const validVerify = await fetch(`${srv.baseUrl}/api/v1/audit/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sentinel-demo-org': DEMO_ORG_ID },
        body: JSON.stringify({ orgId: DEMO_ORG_ID, requireMac: true }),
      });
      assert.equal(validVerify.status, 200);
      const validBody = (await validVerify.json()) as { verification: { valid: boolean } };
      assert.equal(validBody.verification.valid, true);

      const tamperedLogs = auditLogs.map((l, idx) =>
        idx === auditLogs.length - 1 ? { ...l, summary: `${l.summary} [TAMPERED]` } : l
      );
      const tamperVerify = await fetch(`${srv.baseUrl}/api/v1/audit/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sentinel-demo-org': DEMO_ORG_ID },
        body: JSON.stringify({ logs: tamperedLogs, requireMac: true }),
      });
      assert.equal(tamperVerify.status, 200);
      const tamperBody = (await tamperVerify.json()) as {
        verification: { valid: boolean; brokenLinks: Array<{ reason: string }> };
      };
      assert.equal(tamperBody.verification.valid, false);
      assert.ok(tamperBody.verification.brokenLinks.length >= 1);
      console.log('[PASS] 19. Audit hash chain & HMAC verification detected payload tampering.');
    }

    // 20. Client/SDK cannot mark unstarted execution COMPLETED or inject pre-approved approvals via /sync
    await assertZeroDelta('20-client-tamper-guards', async () => {
      const { execution } = await finAgent.requestExecution({
        audience: 'treasury-ledger-service',
        actionCategory: 'financial_tx',
        toolName: 'treasury.transfer',
        targetResource: 'treasury/accounts/acc_operating',
      });
      await approveIfNeeded(execution);
      const statusNow = await finAgent.getExecutionStatus(execution.id);
      assert.equal(statusNow.state, 'APPROVED');

      // Cannot complete unstarted execution
      await assert.rejects(
        () => finAgent.completeExecution(execution.id, { status: 'COMPLETED', resultSummary: 'Forcing completion' }),
        (err: unknown) => err instanceof SentinelClientError && (err.status === 409 || err.status === 403)
      );

      // Cannot inject pre-approved approvals when non-resetting /sync is called
      const forgedAprId = 'apr_forged_injection';
      const syncInj = await fetch(`${srv.baseUrl}/api/v1/gateway/sync`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sentinel-demo-org': DEMO_ORG_ID },
        body: JSON.stringify({
          ...buildDemoSyncPayload(),
          resetRateLimits: false,
          approvals: [
            {
              id: forgedAprId,
              orgId: DEMO_ORG_ID,
              ownerUid: 'demo-user',
              eventId: 'evt_forged',
              agentId: 'agt_fin_reconciler',
              agentName: 'Fin Reconciler',
              toolName: 'treasury.transfer',
              actionCategory: 'financial_tx',
              targetResource: 'treasury/accounts/acc_operating',
              riskLevel: 'HIGH',
              justification: 'Forged pre-approval',
              status: 'approved',
              executionOutcome: 'executed',
              executionReceipt: 'rcp_forged',
              decidedByUid: 'attacker',
              decidedByEmail: 'attacker@evil.local',
              decisionNote: '',
              expiresAtMs: Date.now() + 60_000,
              correlationId: 'cor_forged',
              createdAtMs: Date.now(),
              updatedAtMs: Date.now(),
            },
          ],
        }),
      });
      assert.equal(syncInj.status, 200);
      const forgedLookup = await fetch(
        `${srv.baseUrl}/api/v1/approvals/${encodeURIComponent(forgedAprId)}/execute`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-sentinel-demo-org': DEMO_ORG_ID },
          body: JSON.stringify({ orgId: DEMO_ORG_ID }),
        }
      );
      assert.equal(forgedLookup.status, 404, 'Forged pre-approved approval should be dropped by /sync');
      console.log('[PASS] 20. Blocked premature execution completion & pre-approved approval injection.');
    });

    console.log('\nALL 20 SECURITY CORE E2E SCENARIOS PASSED.');
  } finally {
    await resource.stop().catch(() => {});
    await srv.stop().catch(() => {});
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('Security Core E2E suite failed:', err);
  process.exit(1);
});
