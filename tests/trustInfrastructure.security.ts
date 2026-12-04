import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEMO_AGENT_KEYS, DEMO_ORG_ID, createDemoWorkspaceState } from '../src/lib/demoSeed.ts';
import {
  SentinelAgentClient,
  SentinelClientError,
  SentinelControlPlaneClient,
} from '../src/sdk/sentinelClient.ts';
import { AtomicFileCapabilityConsumptionStore } from '../server/capability/consumptionStore.ts';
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
      // retry
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for SENTINEL server at ${baseUrl}`);
}

async function startIsolatedServer(opts: { statePath: string; claimDir: string }) {
  const port = await getFreePort();
  let logs = '';
  const child: ChildProcess = spawn(TSX_BIN, ['server.ts'], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      SENTINEL_ALLOW_DEMO_AUTH: 'true',
      SENTINEL_CAPABILITY_SECRET: 'trust_infra_suite_secret_32bytes_min',
      SENTINEL_GATEWAY_STATE_PATH: opts.statePath,
      SENTINEL_CAPABILITY_CLAIM_DIR: opts.claimDir,
    },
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
    throw new Error(`Server boot failed: ${String(err)}\n${logs}`);
  }

  return {
    baseUrl,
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

async function syncSeedOrg(baseUrl: string) {
  const seed = createDemoWorkspaceState();
  const agents = seed.agents.map((a) => {
    const k = DEMO_AGENT_KEYS[a.id];
    if (!k) return a;
    return {
      ...a,
      apiKeyPrefix: k.slice(0, 16),
      apiKeyHash: crypto.createHash('sha256').update(k, 'utf8').digest('hex'),
    };
  });
  const policies = [
    ...seed.policies,
    {
      id: 'pol_treasury_allow',
      orgId: DEMO_ORG_ID,
      ownerUid: 'demo_admin_uid',
      name: 'Authorized Treasury Transfers',
      targetAgentId: 'agt_fin_reconciler',
      actionCategory: 'financial_tx' as const,
      effect: 'allow' as const,
      maxCostPerCallUsd: 5.0,
      enabled: true,
      resourcePattern: 'treasury/accounts/*',
      toolPattern: 'treasury.transfer',
      allowedHoursUtc: '24/7',
      version: 1,
      description: 'Allow PEP-verified treasury ledger transfers',
      createdAtMs: Date.now(),
      updatedAtMs: Date.now(),
    },
    {
      id: 'pol_rest_allow',
      orgId: DEMO_ORG_ID,
      ownerUid: 'demo_admin_uid',
      name: 'Authorized REST & Business Ops',
      targetAgentId: 'agt_support_triage',
      actionCategory: 'external_api' as const,
      effect: 'allow' as const,
      maxCostPerCallUsd: 2.0,
      enabled: true,
      resourcePattern: '*',
      toolPattern: '*',
      allowedHoursUtc: '24/7',
      version: 1,
      description: 'Allow support triage PEP-bound REST/business calls',
      createdAtMs: Date.now(),
      updatedAtMs: Date.now(),
    },
  ];
  const res = await fetch(`${baseUrl}/api/v1/gateway/sync`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-sentinel-demo-org': DEMO_ORG_ID,
      'x-sentinel-demo-actor-uid': 'demo_admin_uid',
    },
    body: JSON.stringify({
      organization: seed.organization,
      members: seed.members,
      agents,
      policies,
      approvals: seed.approvals,
      resetRateLimits: true,
    }),
  });
  assert.equal(res.status, 200);
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-trust-sec-'));
  const statePath = path.join(tmpDir, 'gateway-state.json');
  const claimDir = path.join(tmpDir, 'claims');
  const srv = await startIsolatedServer({ statePath, claimDir });

  await syncSeedOrg(srv.baseUrl);
  const admin = new SentinelControlPlaneClient({
    baseUrl: srv.baseUrl,
    demoOrgId: DEMO_ORG_ID,
  });

  const simAudience = 'sentinel-protected-simulator';
  const simService = await admin.createServiceIdentity({
    orgId: DEMO_ORG_ID,
    name: 'Protected Simulator PEP',
    allowedAudiences: [simAudience],
  });

  const simulator = createProtectedResourceSimulator({
    sentinelBaseUrl: srv.baseUrl,
    pepServiceKey: simService.plaintextServiceKey,
    audience: simAudience,
  });
  const simBinding = await simulator.start();

  try {
    // 1. SOEP-1.0 Manifest Discovery
    const manifestRes = await fetch(`${srv.baseUrl}/.well-known/sentinel-enforcement-protocol.json`);
    assert.equal(manifestRes.status, 200);
    const manifest = (await manifestRes.json()) as {
      version: string;
      cryptography: { signingAlgorithm: string; tokenType: string };
      enforcementAdapters: Array<{ id: string }>;
      replayProtection: { backend: string; distributedSafeAcrossNodes: boolean };
    };
    assert.equal(manifest.version, 'SOEP-1.0');
    assert.equal(manifest.cryptography.signingAlgorithm, 'EdDSA');
    assert.equal(manifest.enforcementAdapters.length, 6);
    assert.equal(manifest.replayProtection.distributedSafeAcrossNodes, false);
    console.log('[PASS] 1. SOEP-1.0 manifest discovery & explicit distribution boundary verified.');

    // 2. Service Identity Audience Isolation, Key Rotation & Revocation
    const otherSvc = await admin.createServiceIdentity({
      orgId: DEMO_ORG_ID,
      name: 'Analytics-Only Service',
      allowedAudiences: ['analytics-warehouse-only'],
    });
    const supportAgent = new SentinelAgentClient({
      baseUrl: srv.baseUrl,
      apiKey: DEMO_AGENT_KEYS.agt_support_triage,
      agentId: 'agt_support_triage',
      organizationId: DEMO_ORG_ID,
    });
    const execReq = await supportAgent.requestExecution({
      audience: simAudience,
      actionCategory: 'data_read',
      toolName: 'db.select',
      targetResource: 'db://analytics/tickets',
      operationParams: { database: 'analytics', table: 'tickets', queryType: 'SELECT', limitRows: 10 },
      payloadSummary: 'Query ticket ledger',
    });
    const started = await supportAgent.startExecution(execReq.execution.id);
    assert.ok(started.capabilityToken);

    const wrongSvcClient = new SentinelAgentClient({
      baseUrl: srv.baseUrl,
      serviceKey: otherSvc.plaintextServiceKey,
      organizationId: DEMO_ORG_ID,
    });
    await assert.rejects(
      () =>
        wrongSvcClient.verifyCapability(started.capabilityToken!, {
          expectedAudience: simAudience,
          expectedActionCategory: 'data_read',
          expectedToolName: 'db.select',
          expectedTargetResource: 'db://analytics/tickets',
          expectedOperationParams: { database: 'analytics', table: 'tickets', queryType: 'SELECT', limitRows: 10 },
        }),
      (err: unknown) => err instanceof SentinelClientError && err.status === 403 && err.code === 'SERVICE_AUDIENCE_DENIED'
    );

    const rotatedOther = await admin.rotateServiceIdentityKey(otherSvc.serviceIdentity.id);
    assert.notEqual(rotatedOther.plaintextServiceKey, otherSvc.plaintextServiceKey);
    await assert.rejects(
      () =>
        wrongSvcClient.verifyCapability(started.capabilityToken!, {
          expectedAudience: 'analytics-warehouse-only',
        }),
      (err: unknown) => err instanceof SentinelClientError && err.status === 401
    );
    await admin.revokeServiceIdentity(otherSvc.serviceIdentity.id);
    const revokedSvcClient = new SentinelAgentClient({
      baseUrl: srv.baseUrl,
      serviceKey: rotatedOther.plaintextServiceKey,
      organizationId: DEMO_ORG_ID,
    });
    await assert.rejects(
      () =>
        revokedSvcClient.verifyCapability(started.capabilityToken!, {
          expectedAudience: 'analytics-warehouse-only',
        }),
      (err: unknown) => err instanceof SentinelClientError && err.status === 401 && err.code === 'SERVICE_IDENTITY_REVOKED'
    );
    await supportAgent.completeExecution(execReq.execution.id, {
      status: 'FAILED',
      errorMessage: 'Service identity probe completed',
    });
    console.log('[PASS] 2. Service Identity audience isolation, key rotation invalidation, and revocation enforced.');

    // 3. Scoped Delegation Monotonic Narrowing vs Escalation Rejection
    await assert.rejects(
      () =>
        supportAgent.requestExecution({
          audience: simAudience,
          actionCategory: 'data_read',
          toolName: 'tickets.list_open',
          targetResource: 'tickets/open',
          operationParams: { limit: 10 },
          delegation: {
            delegatedByAgentId: 'agt_fin_reconciler',
            scope: {
              allowedCategories: ['data_read'],
              allowedToolPatterns: ['ledger.*'],
            },
          },
        }),
      (err: unknown) => err instanceof SentinelClientError && err.status === 403 && err.code === 'DELEGATION_SCOPE_EXCEEDED'
    );
    const delegatedExec = await supportAgent.requestExecution({
      audience: simAudience,
      actionCategory: 'data_read',
      toolName: 'tickets.list_open',
      targetResource: 'tickets/open',
      operationParams: { limit: 5 },
      delegation: {
        delegatedByAgentId: 'agt_support_triage',
        scope: {
          allowedCategories: ['data_read'],
          allowedToolPatterns: ['tickets.*'],
          allowedResourcePatterns: ['tickets/*'],
          maxTtlMinutes: 5,
        },
      },
    });
    assert.equal(delegatedExec.execution.delegatedBy, 'agt_support_triage');
    const delegatedStart = await supportAgent.startExecution(delegatedExec.execution.id);
    const delegatedVerify = await new SentinelAgentClient({
      baseUrl: srv.baseUrl,
      serviceKey: simService.plaintextServiceKey,
      organizationId: DEMO_ORG_ID,
    }).verifyCapability(delegatedStart.capabilityToken!, {
      expectedAudience: simAudience,
      expectedActionCategory: 'data_read',
      expectedToolName: 'tickets.list_open',
      expectedTargetResource: 'tickets/open',
      expectedOperationParams: { limit: 5 },
    });
    assert.equal(delegatedVerify.valid, true);
    assert.equal(delegatedVerify.claims.delegatedBy, 'agt_support_triage');
    await supportAgent.completeExecution(delegatedExec.execution.id, { status: 'COMPLETED', resultSummary: 'Delegated read ok' });
    const evRes = await fetch(
      `${srv.baseUrl}/api/v1/audit/evidence/${encodeURIComponent(delegatedExec.execution.id)}?orgId=${DEMO_ORG_ID}`,
      { headers: { 'x-sentinel-demo-org': DEMO_ORG_ID } }
    );
    assert.equal(evRes.status, 200);
    const evJson = (await evRes.json()) as {
      evidence: { delegatedBy: string | null; capabilityConsumptionResult: string; audience: string };
    };
    assert.equal(evJson.evidence.delegatedBy, 'agt_support_triage');
    assert.equal(evJson.evidence.capabilityConsumptionResult, 'consumed');
    console.log('[PASS] 3. Scoped Delegation escalation blocked (403) and narrowed child token verified + audited.');

    // 4. All 5 Protected Resource Simulator Adapters End-to-End + Replay + Tamper + Traversal + Direct Bypass
    const finAgent = new SentinelAgentClient({
      baseUrl: srv.baseUrl,
      apiKey: DEMO_AGENT_KEYS.agt_fin_reconciler,
      agentId: 'agt_fin_reconciler',
      organizationId: DEMO_ORG_ID,
    });

    const directRes = await fetch(`${simBinding.baseUrl}/api/treasury/transfer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fromAccount: 'ops', destinationAccount: 'evil', amountUsd: 999, currency: 'USD' }),
    });
    assert.equal(directRes.status, 401);

    let capturedFinToken = '';
    const finOutcome = await finAgent.executeProtectedAction(
      {
        audience: simAudience,
        actionCategory: 'financial_tx',
        toolName: 'treasury.transfer',
        targetResource: 'treasury/accounts/acc_operating',
        operationParams: { fromAccount: 'acc_operating', destinationAccount: 'acc_vendor_88', amountUsd: 350, currency: 'USD' },
      },
      async ({ capabilityToken }) => {
        capturedFinToken = capabilityToken!;
        const r = await fetch(`${simBinding.baseUrl}/api/treasury/transfer`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-sentinel-capability': capabilityToken! },
          body: JSON.stringify({
            fromAccount: 'acc_operating',
            destinationAccount: 'acc_vendor_88',
            amountUsd: 350,
            currency: 'USD',
          }),
        });
        assert.equal(r.status, 200);
        return r.json();
      }
    );
    assert.equal(finOutcome.execution.state, 'COMPLETED');

    const finReplay = await fetch(`${simBinding.baseUrl}/api/treasury/transfer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-sentinel-capability': capturedFinToken },
      body: JSON.stringify({
        fromAccount: 'acc_operating',
        destinationAccount: 'acc_vendor_88',
        amountUsd: 350,
        currency: 'USD',
      }),
    });
    assert.equal(finReplay.status, 409);
    const finReplayBody = (await finReplay.json()) as { code: string };
    assert.equal(finReplayBody.code, 'CAPABILITY_REPLAY_DETECTED');

    await supportAgent.executeProtectedAction(
      {
        audience: simAudience,
        actionCategory: 'data_read',
        toolName: 'db.select',
        targetResource: 'db://analytics/tickets',
        operationParams: { database: 'analytics', table: 'tickets', queryType: 'SELECT', limitRows: 10 },
      },
      async ({ capabilityToken }) => {
        const r = await fetch(`${simBinding.baseUrl}/api/db/execute`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-sentinel-capability': capabilityToken! },
          body: JSON.stringify({ database: 'analytics', table: 'tickets', queryType: 'SELECT', limitRows: 10 }),
        });
        assert.equal(r.status, 200);
        return r.json();
      }
    );

    await supportAgent.executeProtectedAction(
      {
        audience: simAudience,
        actionCategory: 'external_api',
        toolName: 'http.post',
        targetResource: 'rest:POST:/v1/tickets/escalate',
        operationParams: { method: 'POST', path: '/v1/tickets/escalate', ticketId: 'ZD-77' },
      },
      async ({ capabilityToken }) => {
        const r = await fetch(`${simBinding.baseUrl}/api/rest/resource-mutation`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-sentinel-capability': capabilityToken! },
          body: JSON.stringify({
            method: 'POST',
            path: '/v1/tickets/escalate',
            actionCategory: 'external_api',
            operationParams: { ticketId: 'ZD-77' },
          }),
        });
        assert.equal(r.status, 200);
        return r.json();
      }
    );

    await supportAgent.executeProtectedAction(
      {
        audience: simAudience,
        actionCategory: 'external_api',
        toolName: 'crm.close_ticket',
        targetResource: 'business://crm/ZD-77',
        operationParams: { domain: 'crm', operation: 'close_ticket', entityId: 'ZD-77', resolution: 'fixed' },
      },
      async ({ capabilityToken }) => {
        const r = await fetch(`${simBinding.baseUrl}/api/business/execute`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-sentinel-capability': capabilityToken! },
          body: JSON.stringify({
            domain: 'crm',
            operation: 'close_ticket',
            entityId: 'ZD-77',
            actionCategory: 'external_api',
            operationParams: { resolution: 'fixed' },
          }),
        });
        assert.equal(r.status, 200);
        return r.json();
      }
    );

    const travRes = await fetch(`${simBinding.baseUrl}/api/datasets/export`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-sentinel-capability': 'any_tok' },
      body: JSON.stringify({ dataset: 'tickets', format: 'csv', limitRows: 10, relativePath: '../../etc/passwd' }),
    });
    assert.equal(travRes.status, 403);
    const travJson = (await travRes.json()) as { code: string };
    assert.equal(travJson.code, 'PATH_TRAVERSAL_BLOCKED');

    const simStateRes = await fetch(`${simBinding.baseUrl}/api/state`);
    const simState = (await simStateRes.json()) as {
      transfers: unknown[];
      dbOperations: unknown[];
      restMutations: unknown[];
      businessOperations: unknown[];
    };
    assert.equal(simState.transfers.length, 1);
    assert.equal(simState.dbOperations.length, 1);
    assert.equal(simState.restMutations.length, 1);
    assert.equal(simState.businessOperations.length, 1);
    console.log('[PASS] 4. All 5 PEP adapters enforced cleanly on simulator (1 mutation each, replay & traversal blocked).');

    // 5. Security Intelligence Correlation on Capability Replay
    const incidentsRes = await admin.listIncidents({ orgId: DEMO_ORG_ID });
    const replayIncident = incidentsRes.incidents.find((inc) =>
      inc.correlationKey.startsWith('capability_verification_abuse:')
    );
    assert.ok(replayIncident, 'Expected CAPABILITY_REPLAY_DETECTED to correlate into capability_misuse incident');
    assert.equal(replayIncident.severity, 'CRITICAL');
    console.log(`[PASS] 5. Capability replay correlated automatically into CRITICAL incident ${replayIncident.id}.`);

    // 6. Replay store fails closed on unwritable claim dir (both at startup and during runtime)
    assert.throws(() => new AtomicFileCapabilityConsumptionStore('/dev/null/impossible-sentinel-claims'));
    const runtimeCorruptDir = path.join(tmpDir, 'corrupted-claims-dir');
    const badStore = new AtomicFileCapabilityConsumptionStore(runtimeCorruptDir);
    fs.rmSync(runtimeCorruptDir, { recursive: true, force: true });
    fs.writeFileSync(runtimeCorruptDir, 'not-a-directory', 'utf8');
    const claimAttempt = await badStore.claimSingleUse({
      jti: 'cap_failclosed',
      orgId: DEMO_ORG_ID,
      execId: 'exe_fc',
      agentId: 'agt_1',
      audience: simAudience,
      requestDigest: 'req_fc',
      expiresAtMs: Date.now() + 60_000,
    });
    assert.equal(claimAttempt.ok, false);
    if (!claimAttempt.ok) {
      assert.equal(claimAttempt.code, 'CAPABILITY_STORAGE_UNAVAILABLE');
      assert.equal(claimAttempt.status, 503);
    }
    console.log('[PASS] 6. Capability consumption store fails closed (503) on unavailable storage.');
  } finally {
    await simulator.stop();
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('Trust Infrastructure security test suite failed:', err);
  process.exit(1);
});
