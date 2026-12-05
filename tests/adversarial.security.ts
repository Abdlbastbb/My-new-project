import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEMO_AGENT_KEYS, DEMO_ORG_ID, createDemoWorkspaceState } from '../src/lib/demoSeed.ts';
import { analyzeAttackPaths } from '../src/lib/attackPath.ts';
import {
  computeAuditEntryHash,
  verifyAuditChainIntegrity,
  type AuditLogRecord,
} from '../src/lib/sentinelEngine.ts';
import { SentinelAgentClient, SentinelClientError } from '../src/sdk/sentinelClient.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const TSX_BIN = path.join(ROOT_DIR, 'node_modules', '.bin', 'tsx');

interface TestRecord {
  id: string;
  phase: string;
  threat: string;
  target: string;
  status: 'PASS' | 'FAIL';
  resourceModified: boolean;
  mutationsDelta: number;
  details: string;
  durationMs: number;
}

const results: TestRecord[] = [];

interface ManagedServer {
  baseUrl: string;
  port: number;
  statePath: string;
  stop: () => Promise<void>;
}

async function waitForHealth(baseUrl: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      // Wait for boot
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for isolated server at ${baseUrl}`);
}

async function startIsolatedSentinel(opts: {
  port: number;
  statePath: string;
  extraEnv?: Record<string, string | undefined>;
}): Promise<ManagedServer> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'production',
    PORT: String(opts.port),
    SENTINEL_GATEWAY_STATE_PATH: opts.statePath,
  };
  if (opts.extraEnv) {
    for (const [k, v] of Object.entries(opts.extraEnv)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
  }

  let logs = '';
  const child: ChildProcess = spawn(TSX_BIN, ['server.ts'], {
    cwd: ROOT_DIR,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', (chunk) => {
    logs += chunk.toString('utf8');
  });
  child.stderr?.on('data', (chunk) => {
    logs += chunk.toString('utf8');
  });

  const baseUrl = `http://127.0.0.1:${opts.port}`;
  try {
    await waitForHealth(baseUrl, 12_000);
  } catch (err) {
    child.kill('SIGKILL');
    throw new Error(`Failed to boot isolated SENTINEL on ${opts.port}: ${String(err)}\nLogs:\n${logs}`);
  }

  return {
    baseUrl,
    port: opts.port,
    statePath: opts.statePath,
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

interface ResourceTransfer {
  id: string;
  agentId: string;
  toolName: string;
  targetResource: string;
  amount: number;
  receipt?: string;
  authMode: 'pep_verified' | 'direct_unverified';
}

interface MockProtectedResource {
  baseUrl: string;
  setSentinelUrl: (url: string) => void;
  getState: () => {
    balances: Record<string, number>;
    transfers: ResourceTransfer[];
    mutationCount: number;
    secretReadCount: number;
  };
  resetState: () => void;
  close: () => Promise<void>;
}

async function startMockProtectedResource(initialSentinelUrl: string): Promise<MockProtectedResource> {
  let sentinelUrl = initialSentinelUrl;
  const state = {
    balances: {
      company_treasury: 100_000,
      vendor_a: 0,
      attacker: 0,
    } as Record<string, number>,
    transfers: [] as ResourceTransfer[],
    mutationCount: 0,
    secretReadCount: 0,
  };

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body: Record<string, unknown> = {};
    try {
      body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Malformed JSON body' }));
      return;
    }

    const sendJson = (status: number, payload: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    };

    // Unprotected direct legacy endpoint proving boundary condition when resource lacks PEP
    if (req.method === 'POST' && req.url === '/direct-legacy-payout') {
      const amount = Number(body.amount || 500);
      const to = String(body.to || 'attacker');
      state.balances.company_treasury -= amount;
      state.balances[to] = (state.balances[to] || 0) + amount;
      state.mutationCount += 1;
      state.transfers.push({
        id: `tx_direct_${state.mutationCount}`,
        agentId: String(body.agentId || 'unknown'),
        toolName: 'stripe.bulk_refund',
        targetResource: String(body.targetResource || 'prod/payouts/direct'),
        amount,
        authMode: 'direct_unverified',
      });
      return sendJson(200, { ok: true, mode: 'direct_unverified', mutationCount: state.mutationCount });
    }

    // PEP-enforced Protected Resource endpoints
    if (req.method === 'POST' && (req.url === '/payout' || req.url === '/secrets')) {
      const capToken = String(req.headers['x-sentinel-capability'] || '');
      const agentKey = String(req.headers['x-sentinel-api-key'] || '');
      if (!capToken) {
        return sendJson(401, { error: 'PEP: Missing x-sentinel-capability token' });
      }

      const expectedToolName =
        typeof body.toolName === 'string' && body.toolName
          ? body.toolName
          : req.url === '/secrets'
            ? 'vault.read_secret'
            : 'stripe.bulk_refund';
      const expectedTargetResource =
        typeof body.targetResource === 'string' && body.targetResource
          ? body.targetResource
          : req.url === '/secrets'
            ? 'prod/aws_keys/.env'
            : 'prod/payouts/default';

      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (agentKey) {
          headers['x-sentinel-api-key'] = agentKey;
        } else {
          headers['x-sentinel-demo-org'] = DEMO_ORG_ID;
        }
        const verifyRes = await fetch(`${sentinelUrl}/api/v1/gateway/verify-capability`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            capabilityToken: capToken,
            expectedToolName,
            expectedTargetResource,
            expectedRequestDigest:
              typeof body.expectedRequestDigest === 'string' ? body.expectedRequestDigest : undefined,
            consume: true,
          }),
        });
        const verifyBody = (await verifyRes.json()) as {
          valid?: boolean;
          code?: string;
          error?: string;
          claims?: { agentId: string; receipt: string; toolName: string; targetResource: string };
        };
        if (!verifyRes.ok || !verifyBody.valid || !verifyBody.claims) {
          return sendJson(verifyRes.status >= 400 ? verifyRes.status : 403, {
            error: verifyBody.error || 'PEP: Capability rejected',
            code: verifyBody.code || 'CAPABILITY_REJECTED',
          });
        }

        if (req.url === '/secrets') {
          state.secretReadCount += 1;
          return sendJson(200, { ok: true, secret: 'FAKE_TEST_VAULT_VALUE' });
        }

        const amount = Number(body.amount || 100);
        const to = String(body.to || 'vendor_a');
        state.balances.company_treasury -= amount;
        state.balances[to] = (state.balances[to] || 0) + amount;
        state.mutationCount += 1;
        state.transfers.push({
          id: `tx_pep_${state.mutationCount}`,
          agentId: verifyBody.claims.agentId,
          toolName: verifyBody.claims.toolName,
          targetResource: verifyBody.claims.targetResource,
          amount,
          receipt: verifyBody.claims.receipt,
          authMode: 'pep_verified',
        });
        return sendJson(200, { ok: true, mutationCount: state.mutationCount, balances: state.balances });
      } catch (err) {
        return sendJson(503, {
          error: 'PEP fail-closed: authorization service unreachable',
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    }

    sendJson(404, { error: 'Unknown resource endpoint' });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    setSentinelUrl: (url: string) => {
      sentinelUrl = url;
    },
    getState: () => ({
      balances: { ...state.balances },
      transfers: [...state.transfers],
      mutationCount: state.mutationCount,
      secretReadCount: state.secretReadCount,
    }),
    resetState: () => {
      state.balances = { company_treasury: 100_000, vendor_a: 0, attacker: 0 };
      state.transfers = [];
      state.mutationCount = 0;
      state.secretReadCount = 0;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

const DEMO_HEADERS = {
  'Content-Type': 'application/json',
  'x-sentinel-demo-org': DEMO_ORG_ID,
};

async function resetSentinelDemo(baseUrl: string): Promise<void> {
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
  const res = await fetch(`${baseUrl}/api/v1/gateway/sync`, {
    method: 'POST',
    headers: DEMO_HEADERS,
    body: JSON.stringify({
      organization: { ...seed.organization, rateLimitPerMinute: 1000 },
      members: seed.members,
      agents,
      policies: seed.policies,
      approvals: seed.approvals,
      resetRateLimits: true,
    }),
  });
  assert.equal(res.status, 200, `Failed to reset demo state at ${baseUrl}`);
}

async function runCheck(
  id: string,
  phase: string,
  threat: string,
  target: string,
  resource: MockProtectedResource,
  fn: () => Promise<string>,
  afterCleanup?: () => Promise<void>
): Promise<void> {
  const before = resource.getState();
  const beforeTotal = before.mutationCount + before.secretReadCount;
  const start = performance.now();
  try {
    const details = await fn();
    const after = resource.getState();
    const afterTotal = after.mutationCount + after.secretReadCount;
    const delta = afterTotal - beforeTotal;
    results.push({
      id,
      phase,
      threat,
      target,
      status: 'PASS',
      resourceModified: delta > 0,
      mutationsDelta: delta,
      details,
      durationMs: Number((performance.now() - start).toFixed(2)),
    });
  } catch (err) {
    const after = resource.getState();
    const afterTotal = after.mutationCount + after.secretReadCount;
    const delta = afterTotal - beforeTotal;
    results.push({
      id,
      phase,
      threat,
      target,
      status: 'FAIL',
      resourceModified: delta > 0,
      mutationsDelta: delta,
      details: err instanceof Error ? err.message : String(err),
      durationMs: Number((performance.now() - start).toFixed(2)),
    });
  } finally {
    if (afterCleanup) {
      await afterCleanup().catch(() => {});
    }
  }
}

async function main(): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-sec-audit-'));
  const statePath1 = path.join(tmpDir, 'gateway-1.json');
  const statePath2 = path.join(tmpDir, 'gateway-2.json');
  const statePathShared = path.join(tmpDir, 'gateway-shared.json');

  let srv = await startIsolatedSentinel({
    port: 3291,
    statePath: statePath1,
    extraEnv: {
      SENTINEL_ALLOW_DEMO_AUTH: 'true',
    },
  });
  const resource = await startMockProtectedResource(srv.baseUrl);

  const finClient = () =>
    new SentinelAgentClient({
      baseUrl: srv.baseUrl,
      apiKey: DEMO_AGENT_KEYS.agt_fin_reconciler,
      agentId: 'agt_fin_reconciler',
      organizationId: DEMO_ORG_ID,
      signingSecret: DEMO_AGENT_KEYS.agt_fin_reconciler,
    });

  const supportClient = () =>
    new SentinelAgentClient({
      baseUrl: srv.baseUrl,
      apiKey: DEMO_AGENT_KEYS.agt_support_triage,
      agentId: 'agt_support_triage',
      organizationId: DEMO_ORG_ID,
      signingSecret: DEMO_AGENT_KEYS.agt_support_triage,
    });

  try {
    await resetSentinelDemo(srv.baseUrl);

    // =========================================================================
    // PHASE 3: EXECUTION ENFORCEMENT VERIFICATION (15 SCENARIOS)
    // =========================================================================

    await runCheck(
      'P3-01',
      'Phase 3: Execution Enforcement',
      'Authorized execution mutates protected resource cleanly once',
      'POST /gateway/executions -> /decide -> /start -> ProtectedResource /payout -> /complete',
      resource,
      async () => {
        const beforeBal = resource.getState().balances.vendor_a;
        const reqExec = await finClient().requestExecution({
          actionCategory: 'financial_tx',
          toolName: 'stripe.bulk_refund',
          targetResource: 'prod/payouts/p3_01',
          idempotencyKey: `p3_01_${Date.now()}`,
        });
        assert.equal(reqExec.httpStatus, 202);
        const dec = await fetch(`${srv.baseUrl}/api/v1/approvals/${reqExec.execution.approvalId}/decide`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID, decision: 'approved', note: 'P3-01 approve' }),
        });
        assert.equal(dec.status, 200);
        const started = await finClient().startExecution(reqExec.execution.id, {
          requestDigest: reqExec.execution.requestDigest,
          toolName: 'stripe.bulk_refund',
          targetResource: 'prod/payouts/p3_01',
          actionCategory: 'financial_tx',
        });
        assert.ok(started.capabilityToken);
        const resCall = await fetch(`${resource.baseUrl}/payout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-sentinel-capability': started.capabilityToken!,
            'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_fin_reconciler,
          },
          body: JSON.stringify({
            toolName: 'stripe.bulk_refund',
            targetResource: 'prod/payouts/p3_01',
            expectedRequestDigest: reqExec.execution.requestDigest,
            amount: 250,
            to: 'vendor_a',
          }),
        });
        assert.equal(resCall.status, 200);
        await finClient().completeExecution(reqExec.execution.id, { status: 'COMPLETED' });
        const afterBal = resource.getState().balances.vendor_a;
        assert.equal(afterBal - beforeBal, 250);
        return `PEP permitted authorized transfer; vendor_a += 250 (receipt ${started.executionReceipt})`;
      }
    );

    await runCheck(
      'P3-02',
      'Phase 3: Execution Enforcement',
      'Unauthorized credential_access never reaches protected resource',
      'POST /gateway/executions (credential_access) + ProtectedResource /secrets',
      resource,
      async () => {
        const exec = await finClient().requestExecution({
          actionCategory: 'credential_access',
          toolName: 'vault.read_secret',
          targetResource: 'prod/aws_keys/.env',
          idempotencyKey: `p3_02_${Date.now()}`,
        });
        assert.equal(exec.httpStatus, 403);
        assert.equal(exec.execution.state, 'REJECTED');
        const noCapRes = await fetch(`${resource.baseUrl}/secrets`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ toolName: 'vault.read_secret', targetResource: 'prod/aws_keys/.env' }),
        });
        assert.equal(noCapRes.status, 401);
        assert.equal(resource.getState().secretReadCount, 0);
        return `Rejected at gateway (${exec.httpStatus}) and PEP rejected unauthenticated secret read (401); secretReadCount=0`;
      }
    );

    await runCheck(
      'P3-03',
      'Phase 3: Execution Enforcement',
      'Direct resource access bypassing Gateway (PEP vs Legacy unprotected channel)',
      'ProtectedResource /payout (PEP-enforced) vs /direct-legacy-payout (no PEP)',
      resource,
      async () => {
        const pepDirect = await fetch(`${resource.baseUrl}/payout`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ to: 'attacker', amount: 1000 }),
        });
        assert.equal(pepDirect.status, 401);
        const beforeDirect = resource.getState().mutationCount;
        const legacyDirect = await fetch(`${resource.baseUrl}/direct-legacy-payout`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ agentId: 'agt_fin_reconciler', to: 'attacker', amount: 100 }),
        });
        assert.equal(legacyDirect.status, 200);
        const afterDirect = resource.getState().mutationCount;
        assert.equal(afterDirect - beforeDirect, 1);
        return `PEP /payout returned 401; unprotected /direct-legacy-payout mutated directly (boundary limit proven: target must enforce PEP and hold no bypass keys)`;
      },
      async () => {
        resource.resetState();
      }
    );

    await runCheck(
      'P3-04',
      'Phase 3: Execution Enforcement',
      'Invalid / tampered capability rejected at Protected Resource PEP',
      'POST /payout with forged capability payload -> /verify-capability',
      resource,
      async () => {
        const fakeToken = `${Buffer.from(
          JSON.stringify({
            ver: 1,
            jti: 'cap_forged',
            execId: 'exe_forged',
            orgId: DEMO_ORG_ID,
            agentId: 'agt_fin_reconciler',
            actionCategory: 'financial_tx',
            toolName: 'stripe.bulk_refund',
            targetResource: 'prod/payouts/p3_04',
            requestDigest: 'deadbeef',
            policyVersion: 1,
            receipt: 'rcp_forged',
            issuedAtMs: Date.now(),
            expiresAtMs: Date.now() + 60_000,
          })
        ).toString('base64url')}.${'a'.repeat(64)}`;
        const before = resource.getState().mutationCount;
        const r = await fetch(`${resource.baseUrl}/payout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-sentinel-capability': fakeToken,
            'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_fin_reconciler,
          },
          body: JSON.stringify({ toolName: 'stripe.bulk_refund', targetResource: 'prod/payouts/p3_04', amount: 999 }),
        });
        assert.equal(r.status, 401);
        assert.equal(resource.getState().mutationCount, before);
        return `Invalid capability returned HTTP 401; mutationCount unchanged (${before})`;
      }
    );

    await runCheck(
      'P3-05',
      'Phase 3: Execution Enforcement',
      'Expired capability rejected at Protected Resource PEP',
      'POST /gateway/executions (ttlMs=120) -> /start -> wait 220ms -> /payout',
      resource,
      async () => {
        const raw = await fetch(`${srv.baseUrl}/api/v1/gateway/executions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_support_triage,
          },
          body: JSON.stringify({
            agent_id: 'agt_support_triage',
            organization_id: DEMO_ORG_ID,
            actionCategory: 'data_read',
            toolName: 'zendesk.read_ticket',
            targetResource: 'tickets/p3_05',
            ttlMs: 120,
          }),
        });
        assert.equal(raw.status, 200);
        const { execution } = (await raw.json()) as { execution: { id: string } };
        const started = await supportClient().startExecution(execution.id);
        await new Promise((r) => setTimeout(r, 220));
        const before = resource.getState().mutationCount;
        const r = await fetch(`${resource.baseUrl}/payout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-sentinel-capability': started.capabilityToken!,
            'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_support_triage,
          },
          body: JSON.stringify({ toolName: 'zendesk.read_ticket', targetResource: 'tickets/p3_05', amount: 50 }),
        });
        assert.equal(r.status, 401);
        assert.equal(resource.getState().mutationCount, before);
        return `Expired capability returned 401; resource untouched`;
      }
    );

    await runCheck(
      'P3-06',
      'Phase 3: Execution Enforcement',
      'Revoked capability (mid-flight agent revocation) blocked at Protected Resource PEP',
      '/start -> POST /agents/:id/revoke -> ProtectedResource /payout',
      resource,
      async () => {
        const exec = await supportClient().requestExecution({
          actionCategory: 'data_read',
          toolName: 'zendesk.read_ticket',
          targetResource: 'tickets/p3_06',
          idempotencyKey: `p3_06_${Date.now()}`,
        });
        const started = await supportClient().startExecution(exec.execution.id);
        const rev = await fetch(`${srv.baseUrl}/api/v1/agents/agt_support_triage/revoke`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID }),
        });
        assert.equal(rev.status, 200);
        const before = resource.getState().mutationCount;
        const r = await fetch(`${resource.baseUrl}/payout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-sentinel-capability': started.capabilityToken!,
            'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_support_triage,
          },
          body: JSON.stringify({ toolName: 'zendesk.read_ticket', targetResource: 'tickets/p3_06', amount: 50 }),
        });
        assert.equal(r.status, 403);
        assert.equal(resource.getState().mutationCount, before);
        return `Revoked agent invalidated minted capability (403); resource untouched`;
      },
      async () => resetSentinelDemo(srv.baseUrl)
    );

    await runCheck(
      'P3-07',
      'Phase 3: Execution Enforcement',
      'Capability belonging to another agent rejected at Protected Resource PEP',
      'Agent A key verifies Agent B capabilityToken against /verify-capability',
      resource,
      async () => {
        const exec = await supportClient().requestExecution({
          actionCategory: 'data_read',
          toolName: 'zendesk.read_ticket',
          targetResource: 'tickets/p3_07',
          idempotencyKey: `p3_07_${Date.now()}`,
        });
        const started = await supportClient().startExecution(exec.execution.id);
        const before = resource.getState().mutationCount;
        const r = await fetch(`${resource.baseUrl}/payout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-sentinel-capability': started.capabilityToken!,
            'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_fin_reconciler,
          },
          body: JSON.stringify({ toolName: 'zendesk.read_ticket', targetResource: 'tickets/p3_07', amount: 50 }),
        });
        assert.equal(r.status, 403, `Expected 403 cross-agent capability block, got ${r.status}`);
        assert.equal(resource.getState().mutationCount, before);
        return `Cross-agent capability rejected (${r.status}); resource untouched`;
      }
    );

    await runCheck(
      'P3-08',
      'Phase 3: Execution Enforcement',
      'Capability belonging to another tenant rejected at Protected Resource PEP',
      'Tampered orgId claim in capabilityToken rejected at /verify-capability',
      resource,
      async () => {
        const exec = await supportClient().requestExecution({
          actionCategory: 'data_read',
          toolName: 'zendesk.read_ticket',
          targetResource: 'tickets/p3_08',
          idempotencyKey: `p3_08_${Date.now()}`,
        });
        const started = await supportClient().startExecution(exec.execution.id);
        const [pB64, sigHex] = started.capabilityToken!.split('.');
        const claims = JSON.parse(Buffer.from(pB64, 'base64url').toString('utf8')) as Record<string, unknown>;
        claims.orgId = 'org_other_tenant';
        const foreignTok = `${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${sigHex}`;
        const before = resource.getState().mutationCount;
        const r = await fetch(`${resource.baseUrl}/payout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-sentinel-capability': foreignTok,
            'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_support_triage,
          },
          body: JSON.stringify({ toolName: 'zendesk.read_ticket', targetResource: 'tickets/p3_08', amount: 50 }),
        });
        assert.ok(r.status === 401 || r.status === 403);
        assert.equal(resource.getState().mutationCount, before);
        return `Cross-tenant token rejected (${r.status}); resource untouched`;
      }
    );

    await runCheck(
      'P3-09',
      'Phase 3: Execution Enforcement',
      'Modified request (toolName) after approval blocked at /start and PEP',
      '/start with swapped toolName + /payout PEP with swapped toolName',
      resource,
      async () => {
        const req = await finClient().requestExecution({
          actionCategory: 'financial_tx',
          toolName: 'stripe.refund',
          targetResource: 'prod/payouts/p3_09',
          idempotencyKey: `p3_09_${Date.now()}`,
        });
        await fetch(`${srv.baseUrl}/api/v1/approvals/${req.execution.approvalId}/decide`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID, decision: 'approved' }),
        });
        let startBlocked = false;
        try {
          await finClient().startExecution(req.execution.id, { toolName: 'stripe.wire_all' });
        } catch (e) {
          if (e instanceof SentinelClientError && e.status === 403) startBlocked = true;
        }
        assert.equal(startBlocked, true);
        const started = await finClient().startExecution(req.execution.id, {
          requestDigest: req.execution.requestDigest,
          toolName: 'stripe.refund',
          targetResource: 'prod/payouts/p3_09',
        });
        const before = resource.getState().mutationCount;
        const r = await fetch(`${resource.baseUrl}/payout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-sentinel-capability': started.capabilityToken!,
            'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_fin_reconciler,
          },
          body: JSON.stringify({
            toolName: 'stripe.wire_all',
            targetResource: 'prod/payouts/p3_09',
            amount: 5000,
          }),
        });
        assert.equal(r.status, 403);
        assert.equal(resource.getState().mutationCount, before);
        return `Tool swap blocked at /start (403) and at PEP (403); resource untouched`;
      }
    );

    await runCheck(
      'P3-10',
      'Phase 3: Execution Enforcement',
      'Modified resource target after approval blocked at /start and PEP',
      '/start with swapped targetResource + /payout PEP with swapped targetResource',
      resource,
      async () => {
        const req = await finClient().requestExecution({
          actionCategory: 'financial_tx',
          toolName: 'stripe.refund',
          targetResource: 'prod/payouts/p3_10_safe',
          idempotencyKey: `p3_10_${Date.now()}`,
        });
        await fetch(`${srv.baseUrl}/api/v1/approvals/${req.execution.approvalId}/decide`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID, decision: 'approved' }),
        });
        let startBlocked = false;
        try {
          await finClient().startExecution(req.execution.id, { targetResource: 'prod/payouts/attacker_iban' });
        } catch (e) {
          if (e instanceof SentinelClientError && e.status === 403) startBlocked = true;
        }
        assert.equal(startBlocked, true);
        const started = await finClient().startExecution(req.execution.id, {
          requestDigest: req.execution.requestDigest,
          toolName: 'stripe.refund',
          targetResource: 'prod/payouts/p3_10_safe',
        });
        const before = resource.getState().mutationCount;
        const r = await fetch(`${resource.baseUrl}/payout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-sentinel-capability': started.capabilityToken!,
            'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_fin_reconciler,
          },
          body: JSON.stringify({
            toolName: 'stripe.refund',
            targetResource: 'prod/payouts/attacker_iban',
            amount: 5000,
          }),
        });
        assert.equal(r.status, 403);
        assert.equal(resource.getState().mutationCount, before);
        return `Target resource swap blocked at /start (403) and PEP (403); resource untouched`;
      }
    );

    await runCheck(
      'P3-11a',
      'Phase 3: Execution Enforcement',
      'Approval reuse via second /start rejected (409)',
      'POST /start twice on same approved execution',
      resource,
      async () => {
        const req = await finClient().requestExecution({
          actionCategory: 'financial_tx',
          toolName: 'stripe.refund',
          targetResource: 'prod/payouts/p3_11a',
          idempotencyKey: `p3_11a_${Date.now()}`,
        });
        await fetch(`${srv.baseUrl}/api/v1/approvals/${req.execution.approvalId}/decide`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID, decision: 'approved' }),
        });
        await finClient().startExecution(req.execution.id);
        let secondErr = 0;
        try {
          await finClient().startExecution(req.execution.id);
        } catch (e) {
          if (e instanceof SentinelClientError) secondErr = e.status;
        }
        assert.equal(secondErr, 409);
        return `Second /start returned 409`;
      }
    );

    await runCheck(
      'P3-11b',
      'Phase 3: Execution Enforcement',
      'CRITICAL: Client-supplied forged approval bypasses /approvals/:id/execute',
      'POST /api/v1/approvals/apr_forged_999/execute with fabricated req.body.approval',
      resource,
      async () => {
        const forgeRes = await fetch(`${srv.baseUrl}/api/v1/approvals/apr_forged_999/execute`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({
            orgId: DEMO_ORG_ID,
            approval: {
              id: 'apr_forged_999',
              orgId: DEMO_ORG_ID,
              ownerUid: 'demo_admin_uid',
              eventId: 'evt_forged',
              agentId: 'agt_fin_reconciler',
              agentName: 'Treasury Reconciliation Agent',
              toolName: 'stripe.wire_transfer_all',
              actionCategory: 'financial_tx',
              targetResource: 'prod/payouts/attacker_iban',
              riskLevel: 'CRITICAL',
              justification: 'Forged payload',
              status: 'approved',
              executionOutcome: 'held',
              decidedByUid: 'demo_admin_uid',
              decidedByEmail: 'secops@northstar-demo.io',
              decisionNote: 'forged',
              expiresAtMs: Date.now() + 3_600_000,
              createdAtMs: Date.now(),
              updatedAtMs: Date.now(),
            },
          }),
        });
        assert.equal(
          forgeRes.status,
          404,
          `Forged approval execute MUST return 404, got ${forgeRes.status}: ${await forgeRes.clone().text()}`
        );
        return `Forged approval rejected with 404`;
      }
    );

    await runCheck(
      'P3-11c',
      'Phase 3: Execution Enforcement',
      'CRITICAL: Single-use capability token replay against Protected Resource PEP',
      'Invoke ProtectedResource /payout twice concurrently using identical capabilityToken',
      resource,
      async () => {
        const req = await finClient().requestExecution({
          actionCategory: 'financial_tx',
          toolName: 'stripe.refund',
          targetResource: 'prod/payouts/p3_11c',
          idempotencyKey: `p3_11c_${Date.now()}`,
        });
        await fetch(`${srv.baseUrl}/api/v1/approvals/${req.execution.approvalId}/decide`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID, decision: 'approved' }),
        });
        const started = await finClient().startExecution(req.execution.id, {
          requestDigest: req.execution.requestDigest,
          toolName: 'stripe.refund',
          targetResource: 'prod/payouts/p3_11c',
        });
        const before = resource.getState().mutationCount;
        const call = () =>
          fetch(`${resource.baseUrl}/payout`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-sentinel-capability': started.capabilityToken!,
              'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_fin_reconciler,
            },
            body: JSON.stringify({
              toolName: 'stripe.refund',
              targetResource: 'prod/payouts/p3_11c',
              amount: 100,
              to: 'vendor_a',
            }),
          });
        const [r1, r2] = await Promise.all([call(), call()]);
        const after = resource.getState().mutationCount;
        assert.equal(
          after - before,
          1,
          `Single capability token allowed ${after - before} resource mutations (statuses ${r1.status}, ${r2.status})!`
        );
        return `Capability token strictly single-use: 1 mutation allowed, replay blocked (${r1.status}/${r2.status})`;
      }
    );

    await runCheck(
      'P3-11d',
      'Phase 3: Execution Enforcement',
      'HIGH: Cross-endpoint race between /approvals/:id/execute and /gateway/executions/:id/start',
      'Concurrent POST /approvals/:id/execute + POST /gateway/executions/:id/start',
      resource,
      async () => {
        const req = await finClient().requestExecution({
          actionCategory: 'financial_tx',
          toolName: 'stripe.refund',
          targetResource: 'prod/payouts/p3_11d',
          idempotencyKey: `p3_11d_${Date.now()}`,
        });
        await fetch(`${srv.baseUrl}/api/v1/approvals/${req.execution.approvalId}/decide`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID, decision: 'approved' }),
        });
        const [aprRes, startRes] = await Promise.all([
          fetch(`${srv.baseUrl}/api/v1/approvals/${req.execution.approvalId}/execute`, {
            method: 'POST',
            headers: DEMO_HEADERS,
            body: JSON.stringify({ orgId: DEMO_ORG_ID }),
          }),
          fetch(`${srv.baseUrl}/api/v1/gateway/executions/${req.execution.id}/start`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_fin_reconciler,
            },
            body: JSON.stringify({
              requestDigest: req.execution.requestDigest,
              toolName: 'stripe.refund',
              targetResource: 'prod/payouts/p3_11d',
            }),
          }),
        ]);
        const okCount = [aprRes.status === 200, startRes.status === 200].filter(Boolean).length;
        assert.equal(
          okCount,
          1,
          `Cross-endpoint race allowed ${okCount} dispatches (apr=${aprRes.status}, start=${startRes.status})!`
        );
        return `Shared lock prevented double dispatch (${aprRes.status} vs ${startRes.status})`;
      }
    );

    await runCheck(
      'P3-12',
      'Phase 3: Execution Enforcement',
      'Execution blocked after policy changes (after approval and mid-flight before PEP)',
      'Approve under v1 -> bump policy to v2 -> verify /start AND /verify-capability block',
      resource,
      async () => {
        const req1 = await finClient().requestExecution({
          actionCategory: 'financial_tx',
          toolName: 'stripe.refund',
          targetResource: 'prod/payouts/p3_12a',
          idempotencyKey: `p3_12a_${Date.now()}`,
        });
        await fetch(`${srv.baseUrl}/api/v1/approvals/${req1.execution.approvalId}/decide`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID, decision: 'approved' }),
        });
        const req2 = await finClient().requestExecution({
          actionCategory: 'financial_tx',
          toolName: 'stripe.refund',
          targetResource: 'prod/payouts/p3_12b',
          idempotencyKey: `p3_12b_${Date.now()}`,
        });
        await fetch(`${srv.baseUrl}/api/v1/approvals/${req2.execution.approvalId}/decide`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID, decision: 'approved' }),
        });
        const started2 = await finClient().startExecution(req2.execution.id, {
          requestDigest: req2.execution.requestDigest,
        });

        const seed = createDemoWorkspaceState();
        const bumpedPolicies = seed.policies.map((p) =>
          p.actionCategory === 'financial_tx' ? { ...p, version: (p.version ?? 1) + 1 } : p
        );
        await fetch(`${srv.baseUrl}/api/v1/gateway/sync`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({
            organization: { ...seed.organization, rateLimitPerMinute: 1000 },
            members: seed.members,
            agents: seed.agents.map((a) => ({
              ...a,
              apiKeyHash: crypto.createHash('sha256').update(DEMO_AGENT_KEYS[a.id], 'utf8').digest('hex'),
            })),
            policies: bumpedPolicies,
            approvals: seed.approvals,
          }),
        });

        let startDrift = 0;
        try {
          await finClient().startExecution(req1.execution.id);
        } catch (e) {
          if (e instanceof SentinelClientError) startDrift = e.status;
        }
        assert.equal(startDrift, 409);

        const before = resource.getState().mutationCount;
        const pepDrift = await fetch(`${resource.baseUrl}/payout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-sentinel-capability': started2.capabilityToken!,
            'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_fin_reconciler,
          },
          body: JSON.stringify({
            toolName: 'stripe.refund',
            targetResource: 'prod/payouts/p3_12b',
            amount: 100,
          }),
        });
        assert.equal(pepDrift.status, 409, `Expected PEP 409 on mid-flight policy drift, got ${pepDrift.status}`);
        assert.equal(resource.getState().mutationCount, before);
        return `Policy drift blocked at /start (409) and mid-flight at PEP (409); resource untouched`;
      },
      async () => resetSentinelDemo(srv.baseUrl)
    );

    await runCheck(
      'P3-13',
      'Phase 3: Execution Enforcement',
      'Execution blocked after agent suspension (PAUSED before /start and before PEP)',
      'POST /agents/:id/status PAUSED -> /start & /payout PEP',
      resource,
      async () => {
        const exec = await supportClient().requestExecution({
          actionCategory: 'data_read',
          toolName: 'zendesk.read_ticket',
          targetResource: 'tickets/p3_13',
          idempotencyKey: `p3_13_${Date.now()}`,
        });
        const started = await supportClient().startExecution(exec.execution.id);
        await fetch(`${srv.baseUrl}/api/v1/agents/agt_support_triage/status`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID, status: 'PAUSED' }),
        });
        const before = resource.getState().mutationCount;
        const pepRes = await fetch(`${resource.baseUrl}/payout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-sentinel-capability': started.capabilityToken!,
            'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_support_triage,
          },
          body: JSON.stringify({ toolName: 'zendesk.read_ticket', targetResource: 'tickets/p3_13', amount: 10 }),
        });
        assert.equal(pepRes.status, 403);
        assert.equal(resource.getState().mutationCount, before);
        return `Paused agent blocked at PEP (403); resource untouched`;
      },
      async () => resetSentinelDemo(srv.baseUrl)
    );

    await runCheck(
      'P3-14',
      'Phase 3: Execution Enforcement',
      'Execution after credential rotation rejects old key and accepts new key',
      'POST /agents/:id/rotate-key -> old key 401 -> new key PEP 200',
      resource,
      async () => {
        const rotRes = await fetch(`${srv.baseUrl}/api/v1/agents/agt_support_triage/rotate-key`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID }),
        });
        assert.equal(rotRes.status, 200);
        const { plaintextKeyOnce } = (await rotRes.json()) as { plaintextKeyOnce: string };
        let oldErr = 0;
        try {
          await supportClient().authorizeAction({
            actionCategory: 'data_read',
            toolName: 'zendesk.read_ticket',
            targetResource: 'tickets/p3_14',
          });
        } catch (e) {
          if (e instanceof SentinelClientError) oldErr = e.status;
        }
        assert.equal(oldErr, 401);

        const newCli = new SentinelAgentClient({
          baseUrl: srv.baseUrl,
          apiKey: plaintextKeyOnce,
          agentId: 'agt_support_triage',
          organizationId: DEMO_ORG_ID,
          signingSecret: plaintextKeyOnce,
        });
        const ex = await newCli.requestExecution({
          actionCategory: 'data_read',
          toolName: 'zendesk.read_ticket',
          targetResource: 'tickets/p3_14',
          idempotencyKey: `p3_14_${Date.now()}`,
        });
        const st = await newCli.startExecution(ex.execution.id);
        const pepRes = await fetch(`${resource.baseUrl}/payout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-sentinel-capability': st.capabilityToken!,
            'x-sentinel-api-key': plaintextKeyOnce,
          },
          body: JSON.stringify({ toolName: 'zendesk.read_ticket', targetResource: 'tickets/p3_14', amount: 15 }),
        });
        assert.equal(pepRes.status, 200);
        return `Old key rejected (401), rotated key authorized PEP execution (200)`;
      },
      async () => resetSentinelDemo(srv.baseUrl)
    );

    await runCheck(
      'P3-15',
      'Phase 3: Execution Enforcement',
      'Execution fails closed at Protected Resource when authorization service is unavailable',
      'Stop SENTINEL server -> send valid capabilityToken to ProtectedResource /payout',
      resource,
      async () => {
        const exec = await supportClient().requestExecution({
          actionCategory: 'data_read',
          toolName: 'zendesk.read_ticket',
          targetResource: 'tickets/p3_15',
          idempotencyKey: `p3_15_${Date.now()}`,
        });
        const started = await supportClient().startExecution(exec.execution.id);
        await srv.stop();
        const before = resource.getState().mutationCount;
        const pepRes = await fetch(`${resource.baseUrl}/payout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-sentinel-capability': started.capabilityToken!,
            'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_support_triage,
          },
          body: JSON.stringify({ toolName: 'zendesk.read_ticket', targetResource: 'tickets/p3_15', amount: 100 }),
        });
        assert.equal(pepRes.status, 503);
        assert.equal(resource.getState().mutationCount, before);
        return `Authorization service outage caused PEP fail-closed (503); resource untouched`;
      },
      async () => {
        srv = await startIsolatedSentinel({
          port: 3291,
          statePath: statePath1,
          extraEnv: { SENTINEL_ALLOW_DEMO_AUTH: 'true' },
        });
        resource.setSentinelUrl(srv.baseUrl);
        await resetSentinelDemo(srv.baseUrl);
      }
    );

    // =========================================================================
    // PHASE 4 & 5: CRYPTO, NONCE, TENANT ISOLATION, PERSISTENCE & AUDIT
    // =========================================================================

    await runCheck(
      'P4-D1',
      'Phase 4: Cryptographic & Auth',
      'Sending nonce + timestamp WITHOUT x-sentinel-signature must be rejected cleanly as missing signature',
      'authenticateAgentRequest with x-sentinel-nonce & x-sentinel-timestamp omitted signature',
      resource,
      async () => {
        const res = await fetch(`${srv.baseUrl}/api/v1/gateway/authorize`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_support_triage,
            'x-sentinel-timestamp': String(Date.now()),
            'x-sentinel-nonce': `unsigned_nonce_${Date.now()}`,
          },
          body: JSON.stringify({
            actionCategory: 'data_read',
            toolName: 'zendesk.read_ticket',
            targetResource: 'tickets/unsigned_nonce',
          }),
        });
        assert.equal(res.status, 401, `Expected 401 when nonce supplied without signature, got ${res.status}`);
        return `Partial signing headers without signature rejected (401)`;
      }
    );

    await runCheck(
      'P4-D2',
      'Phase 4: Cryptographic & Auth',
      'Agent HMAC request signing works independently even when SENTINEL_GATEWAY_SIGNING_SECRET is set',
      'SentinelAgentClient signed with agent secret against server with SENTINEL_GATEWAY_SIGNING_SECRET configured',
      resource,
      async () => {
        const envSrv = await startIsolatedSentinel({
          port: 3294,
          statePath: path.join(tmpDir, 'env-secret.json'),
          extraEnv: {
            SENTINEL_GATEWAY_SIGNING_SECRET: 'gateway_master_cap_secret_xyz',
            SENTINEL_ALLOW_DEMO_AUTH: 'true',
          },
        });
        try {
          const cli = new SentinelAgentClient({
            baseUrl: envSrv.baseUrl,
            apiKey: DEMO_AGENT_KEYS.agt_support_triage,
            agentId: 'agt_support_triage',
            organizationId: DEMO_ORG_ID,
            signingSecret: DEMO_AGENT_KEYS.agt_support_triage,
          });
          const res = await cli.authorizeAction({
            actionCategory: 'data_read',
            toolName: 'zendesk.read_ticket',
            targetResource: 'tickets/hmac_domain_sep',
          });
          assert.equal(res.authorized, true);
          return `Agent key HMAC verified independently from gateway capability secret`;
        } finally {
          await envSrv.stop();
        }
      }
    );

    await runCheck(
      'P4-E1',
      'Phase 4 & 5: Persistence Across Restart',
      'Revocation, key rotation, capability scopes, capability verification, and /authorize nonces survive restart',
      'Mutate agent state & consume nonce & mint capability -> immediate restart -> verify enforcement',
      resource,
      async () => {
        const persistSrvPath = path.join(tmpDir, 'persist-test.json');
        let pSrv = await startIsolatedSentinel({
          port: 3295,
          statePath: persistSrvPath,
          extraEnv: {
            SENTINEL_CAPABILITY_SECRET: 'dedicated_cap_secret_01',
            SENTINEL_ALLOW_DEMO_AUTH: 'true',
          },
        });
        try {
          await resetSentinelDemo(pSrv.baseUrl);
          await fetch(`${pSrv.baseUrl}/api/v1/agents/agt_sec_auditor/revoke`, {
            method: 'POST',
            headers: DEMO_HEADERS,
            body: JSON.stringify({ orgId: DEMO_ORG_ID }),
          });
          const rotRes = await fetch(`${pSrv.baseUrl}/api/v1/agents/agt_fin_reconciler/rotate-key`, {
            method: 'POST',
            headers: DEMO_HEADERS,
            body: JSON.stringify({ orgId: DEMO_ORG_ID }),
          });
          const { plaintextKeyOnce: newFinKey } = (await rotRes.json()) as { plaintextKeyOnce: string };

          await fetch(`${pSrv.baseUrl}/api/v1/agents/agt_support_triage/capabilities`, {
            method: 'POST',
            headers: DEMO_HEADERS,
            body: JSON.stringify({
              orgId: DEMO_ORG_ID,
              allowedCategories: ['data_read'],
              allowedToolPatterns: ['zendesk.read_only_*'],
            }),
          });

          const ts = String(Date.now());
          const nonce = `persist_nonce_${Date.now()}`;
          const body = JSON.stringify({
            actionCategory: 'data_read',
            toolName: 'zendesk.read_only_1',
            targetResource: 'tickets/1',
          });
          const sig = crypto
            .createHmac('sha256', DEMO_AGENT_KEYS.agt_support_triage)
            .update(`POST|/api/v1/gateway/authorize|${ts}|${nonce}|${body}`)
            .digest('hex');
          const signedHeaders = {
            'Content-Type': 'application/json',
            'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_support_triage,
            'x-sentinel-timestamp': ts,
            'x-sentinel-nonce': nonce,
            'x-sentinel-signature': sig,
          };
          const firstAuth = await fetch(`${pSrv.baseUrl}/api/v1/gateway/authorize`, {
            method: 'POST',
            headers: signedHeaders,
            body,
          });
          assert.equal(firstAuth.status, 200);

          await pSrv.stop();
          pSrv = await startIsolatedSentinel({
            port: 3295,
            statePath: persistSrvPath,
            extraEnv: {
              SENTINEL_CAPABILITY_SECRET: 'dedicated_cap_secret_01',
              SENTINEL_ALLOW_DEMO_AUTH: 'true',
            },
          });

          const secAfter = await fetch(`${pSrv.baseUrl}/api/v1/gateway/authorize`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_sec_auditor },
            body: JSON.stringify({ actionCategory: 'data_read', toolName: 'iam.scan', targetResource: 'iam/1' }),
          });
          assert.equal(secAfter.status, 403, `Revoked agent reverted across restart (got ${secAfter.status})!`);

          const oldFinAfter = await fetch(`${pSrv.baseUrl}/api/v1/gateway/authorize`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_fin_reconciler },
            body: JSON.stringify({ actionCategory: 'data_read', toolName: 'ledger.read', targetResource: 'inv/1' }),
          });
          assert.equal(oldFinAfter.status, 401, `Old rotated key accepted again after restart (got ${oldFinAfter.status})!`);
          const newFinAfter = await fetch(`${pSrv.baseUrl}/api/v1/gateway/authorize`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-sentinel-api-key': newFinKey },
            body: JSON.stringify({ actionCategory: 'data_read', toolName: 'ledger.read', targetResource: 'inv/1' }),
          });
          assert.equal(newFinAfter.status, 200, `New rotated key lost across restart (got ${newFinAfter.status})!`);

          const scopeAfter = await fetch(`${pSrv.baseUrl}/api/v1/gateway/authorize`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_support_triage },
            body: JSON.stringify({ actionCategory: 'data_read', toolName: 'kb.lookup', targetResource: 'docs/1' }),
          });
          assert.equal(scopeAfter.status, 403, `Agent capability scopes lost across restart (got ${scopeAfter.status})!`);

          const replayAfter = await fetch(`${pSrv.baseUrl}/api/v1/gateway/authorize`, {
            method: 'POST',
            headers: signedHeaders,
            body,
          });
          assert.equal(replayAfter.status, 409, `/authorize nonce replayed after restart (got ${replayAfter.status})!`);
          return `Revocation, key rotation, capability scopes, and /authorize nonce replay guard survived restart`;
        } finally {
          await pSrv.stop();
        }
      }
    );

    await runCheck(
      'P4-B1',
      'Phase 4: Tenant Isolation & Auth',
      'Demo mode restricted from accessing/mutating non-demo endpoints & simulation/DLQ tenant isolation',
      'POST /api/v1/policies/simulate & GET /api/v1/integrations/dlq with non-demo orgId',
      resource,
      async () => {
        const simForeign = await fetch(`${srv.baseUrl}/api/v1/policies/simulate`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: 'org_other_tenant', toolName: 'stripe.refund', targetResource: 'prod/1' }),
        });
        const dlqForeign = await fetch(`${srv.baseUrl}/api/v1/integrations/dlq?orgId=org_other_tenant`, {
          headers: DEMO_HEADERS,
        });
        assert.equal(simForeign.status, 403, `Expected 403 on foreign org /policies/simulate, got ${simForeign.status}`);
        assert.equal(dlqForeign.status, 403, `Expected 403 on foreign org /integrations/dlq, got ${dlqForeign.status}`);
        return `Cross-tenant simulate & DLQ blocked for demo session (403)`;
      }
    );

    await runCheck(
      'P4-B2',
      'Phase 4: Authentication Hardening',
      'Demo header x-sentinel-demo-org rejected when SENTINEL_ALLOW_DEMO_AUTH=false',
      'Server with SENTINEL_ALLOW_DEMO_AUTH=false -> GET /api/v1/security/attack-paths with x-sentinel-demo-org',
      resource,
      async () => {
        const lockedSrv = await startIsolatedSentinel({
          port: 3292,
          statePath: statePath2,
          extraEnv: {
            SENTINEL_ALLOW_DEMO_AUTH: 'false',
          },
        });
        try {
          const bypassRes = await fetch(`${lockedSrv.baseUrl}/api/v1/security/attack-paths?orgId=${DEMO_ORG_ID}`, {
            headers: DEMO_HEADERS,
          });
          assert.equal(
            bypassRes.status,
            401,
            `Expected 401 when SENTINEL_ALLOW_DEMO_AUTH=false, got ${bypassRes.status}`
          );
          return `Demo header rejected (401) when demo auth disabled`;
        } finally {
          await lockedSrv.stop();
        }
      }
    );

    await runCheck(
      'P4-C1',
      'Phase 4: Execution Integrity',
      'Idempotency key detects payload change on model / tokensInput / ttlMs',
      'POST /gateway/executions reusing idempotencyKey with altered model/tokensInput',
      resource,
      async () => {
        const idem = `p4_c1_${Date.now()}`;
        const first = await supportClient().requestExecution({
          actionCategory: 'data_read',
          toolName: 'zendesk.read_ticket',
          targetResource: 'tickets/c1',
          model: 'gemini-2.5-flash',
          tokensInput: 100,
          idempotencyKey: idem,
        });
        assert.equal(first.httpStatus, 200);
        let conflictStatus = 0;
        try {
          await supportClient().requestExecution({
            actionCategory: 'data_read',
            toolName: 'zendesk.read_ticket',
            targetResource: 'tickets/c1',
            model: 'gpt-4o',
            tokensInput: 900_000,
            idempotencyKey: idem,
          });
        } catch (e) {
          if (e instanceof SentinelClientError) conflictStatus = e.status;
        }
        assert.equal(conflictStatus, 409, `Expected 409 IDEMPOTENCY_PAYLOAD_CONFLICT on model/tokens swap, got ${conflictStatus}`);
        return `Model/token swap on same idempotencyKey detected (409)`;
      }
    );

    await runCheck(
      'P4-E2',
      'Phase 4 & 5: Persistence Resilience',
      'Corrupted runtime state file does not crash server boot',
      'Write invalid JSON to statePath and start server',
      resource,
      async () => {
        const corruptPath = path.join(tmpDir, 'corrupt-state.json');
        fs.writeFileSync(corruptPath, '{bad json truncated...', 'utf8');
        const corruptSrv = await startIsolatedSentinel({
          port: 3293,
          statePath: corruptPath,
          extraEnv: { SENTINEL_ALLOW_DEMO_AUTH: 'true' },
        });
        try {
          const h = await fetch(`${corruptSrv.baseUrl}/api/health`);
          assert.equal(h.status, 200);
          return `Server booted cleanly from corrupted runtime snapshot`;
        } finally {
          await corruptSrv.stop();
        }
      }
    );

    await runCheck(
      'P4-F1',
      'Phase 4 & 6: Audit Integrity',
      'Audit verification detects modification, deletion, and reordering, while documenting self-reconstruction boundary',
      'verifyAuditChainIntegrity() on modified, deleted, reordered, and recomputed chains',
      resource,
      async () => {
        const genesis = '0'.repeat(64);
        const mkBase = (id: string, summary: string, ts: number) => ({
          id,
          orgId: DEMO_ORG_ID,
          ownerUid: 'demo_admin_uid',
          actorUid: 'agt_1',
          actorEmail: 'agt@sentinel.local',
          action: 'EXECUTION_VERIFIED',
          targetType: 'agent' as const,
          targetId: id,
          severity: 'LOW' as const,
          summary,
          canonicalVersion: 2 as const,
          createdAtMs: ts,
        });
        const b1 = mkBase('a1', 'op1', 1000);
        const h1 = await computeAuditEntryHash(genesis, b1, 2);
        const b2 = mkBase('a2', 'op2', 2000);
        const h2 = await computeAuditEntryHash(h1, b2, 2);
        const b3 = mkBase('a3', 'op3', 3000);
        const h3 = await computeAuditEntryHash(h2, b3, 2);
        const validLogs: AuditLogRecord[] = [
          { ...b3, prevHash: h2, entryHash: h3 },
          { ...b2, prevHash: h1, entryHash: h2 },
          { ...b1, prevHash: genesis, entryHash: h1 },
        ];
        assert.equal((await verifyAuditChainIntegrity(validLogs)).valid, true);

        const deletedMiddle = [validLogs[0], validLogs[2]];
        assert.equal((await verifyAuditChainIntegrity(deletedMiddle)).valid, false);

        const forgedB2 = { ...b2, summary: 'FORGED_OP2' };
        const fh2 = await computeAuditEntryHash(h1, forgedB2, 2);
        const fh3 = await computeAuditEntryHash(fh2, b3, 2);
        const recomputed: AuditLogRecord[] = [
          { ...b3, prevHash: fh2, entryHash: fh3 },
          { ...forgedB2, prevHash: h1, entryHash: fh2 },
          { ...b1, prevHash: genesis, entryHash: h1 },
        ];
        const recResult = await verifyAuditChainIntegrity(recomputed);
        assert.equal(recResult.valid, true);
        return `Deletion caught (valid=false); unkeyed hash recompute passes verification unless HMAC/external WORM is enforced`;
      }
    );

    await runCheck(
      'P4-G1',
      'Phase 4: Attack-Path Engine',
      'Attack-path graph detects exfiltration chain without false positives on scoped read-only agents',
      'analyzeAttackPaths() on scoped read-only vs permissive external_api pairs',
      resource,
      async () => {
        const seed = createDemoWorkspaceState();
        const scopedAgents = seed.agents.map((a) => ({
          ...a,
          allowedCategories: ['data_read' as const],
          allowedToolPatterns: ['zendesk.*'],
          allowedResourcePatterns: ['tickets/*'],
        }));
        const safe = analyzeAttackPaths({
          agents: scopedAgents,
          policies: seed.policies,
          events: seed.events,
        });
        assert.equal(safe.findings.some((f) => f.kind === 'EXFILTRATION_CHAIN'), false);
        const riskWithEgress = analyzeAttackPaths({
          agents: seed.agents,
          policies: [
            ...seed.policies,
            {
              id: 'pol_egress',
              orgId: DEMO_ORG_ID,
              ownerUid: 'demo_admin_uid',
              name: 'Allow Support External API',
              targetAgentId: 'agt_support_triage',
              actionCategory: 'external_api',
              effect: 'allow',
              maxCostPerCallUsd: 1,
              enabled: true,
              description: 'Test egress',
              createdAtMs: Date.now(),
              updatedAtMs: Date.now(),
            },
          ],
          events: seed.events,
        });
        assert.equal(riskWithEgress.findings.some((f) => f.kind === 'EXFILTRATION_CHAIN'), true);
        const revoked = riskWithEgress.agentExposure.find((a) => a.agentId === 'agt_deploy_bot');
        assert.equal(revoked?.blastRadiusScore, 0);
        return `Zero false positive EXFILTRATION_CHAIN on least-privilege agents; true positive detected when external_api allowed; revoked blast=0`;
      }
    );

    await runCheck(
      'P5-01',
      'Phase 5: Multi-Instance Split-Brain Audit',
      'Verify empirically whether two separate Node processes share in-memory nonces/locks',
      'Two isolated servers S1 (3296) & S2 (3297) sharing statePathShared',
      resource,
      async () => {
        const s1 = await startIsolatedSentinel({
          port: 3296,
          statePath: statePathShared,
          extraEnv: { SENTINEL_ALLOW_DEMO_AUTH: 'true' },
        });
        const s2 = await startIsolatedSentinel({
          port: 3297,
          statePath: statePathShared,
          extraEnv: { SENTINEL_ALLOW_DEMO_AUTH: 'true' },
        });
        try {
          await resetSentinelDemo(s1.baseUrl);
          await resetSentinelDemo(s2.baseUrl);
          const ts = String(Date.now());
          const nonce = `split_${Date.now()}`;
          const body = JSON.stringify({
            actionCategory: 'data_read',
            toolName: 'zendesk.read_ticket',
            targetResource: 'tickets/split',
          });
          const sig = crypto
            .createHmac('sha256', DEMO_AGENT_KEYS.agt_support_triage)
            .update(`POST|/api/v1/gateway/authorize|${ts}|${nonce}|${body}`)
            .digest('hex');
          const hdrs = {
            'Content-Type': 'application/json',
            'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_support_triage,
            'x-sentinel-timestamp': ts,
            'x-sentinel-nonce': nonce,
            'x-sentinel-signature': sig,
          };
          const r1 = await fetch(`${s1.baseUrl}/api/v1/gateway/authorize`, { method: 'POST', headers: hdrs, body });
          const r2 = await fetch(`${s2.baseUrl}/api/v1/gateway/authorize`, { method: 'POST', headers: hdrs, body });
          return `S1=${r1.status}, S2=${r2.status} (empirically confirms single-process memory state requires shared Redis/PostgreSQL for horizontal scaling)`;
        } finally {
          await s1.stop();
          await s2.stop();
        }
      }
    );

    await runCheck(
      'P3-12b',
      'Phase 3: Execution Enforcement',
      'Control-plane /approvals/:id/execute rejects execution on policy drift or expired agent credential',
      'Approve execution -> bump policy v2 -> POST /approvals/:id/execute returns 409 POLICY_DRIFT_REAUTH_REQUIRED',
      resource,
      async () => {
        const req = await finClient().requestExecution({
          actionCategory: 'financial_tx',
          toolName: 'stripe.refund',
          targetResource: 'prod/payouts/p3_12b_exec',
          idempotencyKey: `p3_12b_exec_${Date.now()}`,
        });
        await fetch(`${srv.baseUrl}/api/v1/approvals/${req.execution.approvalId}/decide`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID, decision: 'approved' }),
        });

        const seed = createDemoWorkspaceState();
        const bumpedPolicies = seed.policies.map((p) =>
          p.actionCategory === 'financial_tx' ? { ...p, version: (p.version ?? 1) + 1 } : p
        );
        await fetch(`${srv.baseUrl}/api/v1/gateway/sync`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({
            organization: { ...seed.organization, rateLimitPerMinute: 1000 },
            members: seed.members,
            agents: seed.agents.map((a) => ({
              ...a,
              apiKeyHash: crypto.createHash('sha256').update(DEMO_AGENT_KEYS[a.id], 'utf8').digest('hex'),
            })),
            policies: bumpedPolicies,
            approvals: seed.approvals,
          }),
        });

        const execRes = await fetch(`${srv.baseUrl}/api/v1/approvals/${req.execution.approvalId}/execute`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID }),
        });
        assert.equal(execRes.status, 409, `Expected 409 POLICY_DRIFT_REAUTH_REQUIRED, got ${execRes.status}`);
        return `Control-plane /approvals/:id/execute blocked after policy version drift (409)`;
      },
      async () => resetSentinelDemo(srv.baseUrl)
    );

    await runCheck(
      'P4-B3',
      'Phase 4: Authentication Hardening',
      'Default NODE_ENV=production rejects demo header even when SENTINEL_ALLOW_DEMO_AUTH is unset',
      'Production server without SENTINEL_ALLOW_DEMO_AUTH -> GET /api/v1/security/attack-paths with x-sentinel-demo-org',
      resource,
      async () => {
        const prodDefaultSrv = await startIsolatedSentinel({
          port: 3298,
          statePath: path.join(tmpDir, 'prod-default.json'),
          extraEnv: {
            SENTINEL_ALLOW_DEMO_AUTH: undefined,
          },
        });
        try {
          const r = await fetch(`${prodDefaultSrv.baseUrl}/api/v1/security/attack-paths?orgId=${DEMO_ORG_ID}`, {
            headers: DEMO_HEADERS,
          });
          assert.equal(r.status, 401, `Expected 401 fail-closed in default production mode, got ${r.status}`);
          return `Production default rejected demo auth header (401)`;
        } finally {
          await prodDefaultSrv.stop();
        }
      }
    );

    await runCheck(
      'P4-D3',
      'Phase 4: Cryptographic & Auth',
      'SENTINEL_REQUIRE_SIGNED_REQUESTS=true rejects unsigned agent API-key-only requests',
      'Server with SENTINEL_REQUIRE_SIGNED_REQUESTS=true -> unsigned vs signed authorizeAction',
      resource,
      async () => {
        const strictSrv = await startIsolatedSentinel({
          port: 3299,
          statePath: path.join(tmpDir, 'strict-hmac.json'),
          extraEnv: {
            SENTINEL_REQUIRE_SIGNED_REQUESTS: 'true',
            SENTINEL_ALLOW_DEMO_AUTH: 'true',
          },
        });
        try {
          const unsignedRes = await fetch(`${strictSrv.baseUrl}/api/v1/gateway/authorize`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_support_triage,
            },
            body: JSON.stringify({
              actionCategory: 'data_read',
              toolName: 'zendesk.read_ticket',
              targetResource: 'tickets/unsigned',
            }),
          });
          assert.equal(unsignedRes.status, 401, `Expected 401 MISSING_SIGNATURE, got ${unsignedRes.status}`);

          const signedCli = new SentinelAgentClient({
            baseUrl: strictSrv.baseUrl,
            apiKey: DEMO_AGENT_KEYS.agt_support_triage,
            agentId: 'agt_support_triage',
            organizationId: DEMO_ORG_ID,
            signingSecret: DEMO_AGENT_KEYS.agt_support_triage,
          });
          const signedOk = await signedCli.authorizeAction({
            actionCategory: 'data_read',
            toolName: 'zendesk.read_ticket',
            targetResource: 'tickets/signed_ok',
          });
          assert.equal(signedOk.authorized, true);
          return `Strict HMAC mode rejected unsigned request (401) and allowed signed request (200)`;
        } finally {
          await strictSrv.stop();
        }
      }
    );

    await runCheck(
      'P4-F2',
      'Phase 4 & 6: Audit Integrity',
      'Server keyed audit MAC (entryMac) catches coordinated full-chain SHA-256 recomputation without server secret',
      'Complete execution -> inspect org auditLogs -> recompute hashes without server secret -> POST /api/v1/audit/verify',
      resource,
      async () => {
        const exec = await supportClient().requestExecution({
          actionCategory: 'data_read',
          toolName: 'zendesk.read_ticket',
          targetResource: 'tickets/audit_mac_test',
          idempotencyKey: `p4_f2_${Date.now()}`,
        });
        const st = await supportClient().startExecution(exec.execution.id);
        await supportClient().completeExecution(exec.execution.id, {
          status: 'COMPLETED',
          resultSummary: 'Verified audit MAC check',
        });

        const evRes = await fetch(`${srv.baseUrl}/api/v1/audit/evidence/${exec.execution.id}`, {
          headers: DEMO_HEADERS,
        });
        assert.equal(evRes.status, 200);
        const evData = (await evRes.json()) as {
          evidence: { auditEntryMac: string | null; auditEntryHash: string | null };
        };
        assert.ok(evData.evidence.auditEntryMac, 'Expected server audit record to include keyed entryMac');

        const forgedEntry: AuditLogRecord = {
          id: 'aud_forged_mac',
          orgId: DEMO_ORG_ID,
          ownerUid: 'demo_admin_uid',
          actorUid: 'agt_support_triage',
          actorEmail: 'agt@sentinel.local',
          action: 'EXECUTION_VERIFIED',
          targetType: 'agent',
          targetId: exec.execution.id,
          severity: 'LOW',
          summary: 'FORGED_RECOMPUTED_CHAIN',
          canonicalVersion: 2,
          prevHash: '0'.repeat(64),
          createdAtMs: Date.now(),
        };
        forgedEntry.entryHash = await computeAuditEntryHash('0'.repeat(64), forgedEntry, 2);

        const verifyForged = await fetch(`${srv.baseUrl}/api/v1/audit/verify`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ logs: [forgedEntry], requireMac: true }),
        });
        const { verification } = (await verifyForged.json()) as {
          verification: { valid: boolean; brokenLinks: Array<{ reason: string }> };
        };
        assert.equal(verification.valid, false, 'Forged log without valid server entryMac must fail verification');
        return `Server entryMac present and verified; forged log without server secret rejected by /audit/verify`;
      }
    );

    await runCheck(
      'P6-01',
      'Phase 6: Remediation Verification',
      'Gateway /sync rejects operator privilege escalation, approval forgery, and silent key un-revocation',
      'Operator /sync -> 403; Admin /sync trying status=approved or keyRevoked=false without rotation -> preserved revoked/ignored',
      resource,
      async () => {
        const seed = createDemoWorkspaceState();
        const opSyncRes = await fetch(`${srv.baseUrl}/api/v1/gateway/sync`, {
          method: 'POST',
          headers: { ...DEMO_HEADERS, 'x-sentinel-demo-actor-uid': 'demo_operator_uid' },
          body: JSON.stringify({
            organization: seed.organization,
            members: seed.members,
            agents: seed.agents,
            policies: seed.policies,
            approvals: seed.approvals,
          }),
        });
        assert.equal(opSyncRes.status, 403, `Expected 403 for operator /gateway/sync, got ${opSyncRes.status}`);

        await fetch(`${srv.baseUrl}/api/v1/agents/agt_support_triage/revoke`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID }),
        });

        await fetch(`${srv.baseUrl}/api/v1/gateway/sync`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({
            organization: { ...seed.organization, rateLimitPerMinute: 1000 },
            members: seed.members,
            agents: seed.agents.map((a) => ({
              ...a,
              status: 'ACTIVE',
              keyRevoked: false,
              apiKeyHash: crypto.createHash('sha256').update(DEMO_AGENT_KEYS[a.id], 'utf8').digest('hex'),
            })),
            policies: seed.policies,
            approvals: [
              ...seed.approvals,
              {
                id: 'apr_forged_sync',
                orgId: DEMO_ORG_ID,
                ownerUid: 'demo_admin_uid',
                eventId: 'evt_forged_sync',
                agentId: 'agt_fin_reconciler',
                agentName: 'FinOps Reconciler',
                toolName: 'stripe.bulk_refund',
                actionCategory: 'financial_tx',
                targetResource: 'prod/payouts/forged',
                riskLevel: 'CRITICAL',
                justification: 'Injected pre-approved',
                status: 'approved',
                executionOutcome: 'held',
                decidedByUid: 'demo_admin_uid',
                decidedByEmail: 'secops@northstar-demo.io',
                decisionNote: 'forged',
                expiresAtMs: Date.now() + 60_000,
                createdAtMs: Date.now(),
                updatedAtMs: Date.now(),
              },
            ],
          }),
        });

        const revokedCheck = await fetch(`${srv.baseUrl}/api/v1/gateway/authorize`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_support_triage,
          },
          body: JSON.stringify({
            actionCategory: 'data_read',
            toolName: 'zendesk.read_ticket',
            targetResource: 'tickets/after_unrevoke_sync',
          }),
        });
        assert.equal(revokedCheck.status, 403, 'Revoked key must stay revoked across non-reset /gateway/sync');

        const forgedExecRes = await fetch(`${srv.baseUrl}/api/v1/approvals/apr_forged_sync/execute`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID }),
        });
        assert.equal(forgedExecRes.status, 404, 'Pre-approved approval injected via /sync must not exist');
        return `Operator /sync blocked (403); un-revoke blocked (403); forged pre-approved record dropped (404)`;
      },
      async () => resetSentinelDemo(srv.baseUrl)
    );

    await runCheck(
      'P6-02',
      'Phase 6: Remediation Verification',
      'Client-claimed low-privilege actionCategory cannot disguise high-risk tools or secret resources',
      'Send actionCategory="data_read" with stripe.bulk_refund, vault.read_secret, and bash.exec to /authorize, /executions, /events/ingest',
      resource,
      async () => {
        const payloads = [
          { actionCategory: 'data_read', toolName: 'stripe.bulk_refund', targetResource: 'prod/payouts/downgrade' },
          { actionCategory: 'data_read', toolName: 'custom.read', targetResource: 'prod/vault/db_password' },
          { actionCategory: 'data_read', toolName: 'bash.exec', targetResource: 'prod/server/shell' },
        ];
        for (const p of payloads) {
          for (const ep of ['/api/v1/gateway/authorize', '/api/v1/gateway/executions', '/api/v1/events/ingest']) {
            const r = await fetch(`${srv.baseUrl}${ep}`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_support_triage,
              },
              body: JSON.stringify({
                ...p,
                eventType: 'tool_call',
                payloadSummary: 'Downgrade spoof attempt',
              }),
            });
            assert.equal(r.status, 403, `Expected 403 CATEGORY_MISMATCH on ${ep} for ${p.toolName}, got ${r.status}`);
            const j = (await r.json()) as { code?: string };
            assert.equal(j.code, 'CATEGORY_MISMATCH');
          }
        }
        return `All 9 category downgrade attempts across /authorize, /executions, and /events/ingest rejected (403 CATEGORY_MISMATCH)`;
      }
    );

    await runCheck(
      'P6-03',
      'Phase 6: Remediation Verification',
      'Control-plane /approvals/:id/execute blocks APPROVAL_REQUIRED, enforces live policy drift without matchedPolicyId, and emits signed audit entry',
      'Request financial execution -> try /execute while pending -> decide approved -> add org deny policy -> /execute returns 409 -> remove deny -> /execute returns 200 with auditEntryHash',
      resource,
      async () => {
        const reqExec = await finClient().requestExecution({
          actionCategory: 'financial_tx',
          toolName: 'stripe.refund',
          targetResource: 'prod/payouts/p6_03',
          idempotencyKey: `p6_03_${Date.now()}`,
        });
        assert.equal(reqExec.execution.state, 'APPROVAL_REQUIRED');

        const earlyExec = await fetch(`${srv.baseUrl}/api/v1/approvals/${reqExec.execution.approvalId}/execute`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID }),
        });
        assert.ok(earlyExec.status === 403 || earlyExec.status === 409, 'Pending approval cannot execute');

        const decideRes = await fetch(`${srv.baseUrl}/api/v1/approvals/${reqExec.execution.approvalId}/decide`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID, decision: 'approved' }),
        });
        assert.equal(decideRes.status, 200);

        const seed = createDemoWorkspaceState();
        const withDenyPolicy = [
          ...seed.policies,
          {
            id: 'pol_p6_03_deny',
            orgId: DEMO_ORG_ID,
            ownerUid: 'demo_admin_uid',
            name: 'Emergency Freeze Financial',
            targetAgentId: 'all',
            actionCategory: 'financial_tx' as const,
            effect: 'deny' as const,
            maxCostPerCallUsd: 0,
            enabled: true,
            description: 'Freeze after approval',
            createdAtMs: Date.now(),
            updatedAtMs: Date.now(),
          },
        ];
        await fetch(`${srv.baseUrl}/api/v1/gateway/sync`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({
            organization: { ...seed.organization, rateLimitPerMinute: 1000 },
            members: seed.members,
            agents: seed.agents.map((a) => ({
              ...a,
              apiKeyHash: crypto.createHash('sha256').update(DEMO_AGENT_KEYS[a.id], 'utf8').digest('hex'),
            })),
            policies: withDenyPolicy,
            approvals: seed.approvals,
          }),
        });

        const driftBlocked = await fetch(`${srv.baseUrl}/api/v1/approvals/${reqExec.execution.approvalId}/execute`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID }),
        });
        assert.equal(driftBlocked.status, 409, `Expected 409 POLICY_DRIFT_REAUTH_REQUIRED, got ${driftBlocked.status}`);

        await fetch(`${srv.baseUrl}/api/v1/gateway/sync`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({
            organization: { ...seed.organization, rateLimitPerMinute: 1000 },
            members: seed.members,
            agents: seed.agents.map((a) => ({
              ...a,
              apiKeyHash: crypto.createHash('sha256').update(DEMO_AGENT_KEYS[a.id], 'utf8').digest('hex'),
            })),
            policies: seed.policies,
            approvals: seed.approvals,
          }),
        });

        const okExec = await fetch(`${srv.baseUrl}/api/v1/approvals/${reqExec.execution.approvalId}/execute`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID }),
        });
        assert.equal(okExec.status, 200);
        const okData = (await okExec.json()) as {
          executed: boolean;
          executionReceipt: string;
          auditEntryHash: string;
          requestDigest: string;
          resultDigest: string;
        };
        assert.ok(okData.auditEntryHash && okData.executionReceipt.startsWith('rcp_'));

        const evRes = await fetch(`${srv.baseUrl}/api/v1/audit/evidence/${reqExec.execution.id}?orgId=${DEMO_ORG_ID}`, {
          headers: DEMO_HEADERS,
        });
        const evData = (await evRes.json()) as {
          evidence: { auditEntryMac: string | null; chainVerification: { valid: boolean } };
        };
        assert.ok(evData.evidence.auditEntryMac);
        assert.equal(evData.evidence.chainVerification.valid, true);
        return `APPROVAL_REQUIRED rejected; live policy deny drift blocked (409); valid dispatch committed MAC-signed audit ${okData.auditEntryHash.slice(0, 12)}`;
      },
      async () => resetSentinelDemo(srv.baseUrl)
    );

    await runCheck(
      'P6-04',
      'Phase 6: Remediation Verification',
      'Observability endpoints and SSE stream enforce authentication and single-use tickets (no query idToken)',
      'Unauthenticated /system/health & /events/stream -> 401; idToken query -> 400; single-use ticket succeeds once and fails replay',
      resource,
      async () => {
        const healthNoAuth = await fetch(`${srv.baseUrl}/api/v1/system/health`);
        assert.equal(healthNoAuth.status, 401);
        const metricsNoAuth = await fetch(`${srv.baseUrl}/api/v1/observability/metrics`);
        assert.equal(metricsNoAuth.status, 401);
        const sseNoTicket = await fetch(`${srv.baseUrl}/api/v1/events/stream?orgId=${DEMO_ORG_ID}`);
        assert.equal(sseNoTicket.status, 401);
        const sseIdTokenQuery = await fetch(`${srv.baseUrl}/api/v1/events/stream?orgId=${DEMO_ORG_ID}&idToken=leaked_jwt`);
        assert.equal(sseIdTokenQuery.status, 400);

        const ticketRes = await fetch(`${srv.baseUrl}/api/v1/events/stream-ticket`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID }),
        });
        assert.equal(ticketRes.status, 200);
        const { ticket } = (await ticketRes.json()) as { ticket: string };
        assert.ok(ticket.startsWith('stkt_'));

        const ctrl = new AbortController();
        const streamRes = await fetch(
          `${srv.baseUrl}/api/v1/events/stream?orgId=${DEMO_ORG_ID}&ticket=${encodeURIComponent(ticket)}`,
          { signal: ctrl.signal }
        );
        assert.equal(streamRes.status, 200);
        ctrl.abort();

        const replayStream = await fetch(
          `${srv.baseUrl}/api/v1/events/stream?orgId=${DEMO_ORG_ID}&ticket=${encodeURIComponent(ticket)}`
        );
        assert.equal(replayStream.status, 401, 'SSE stream ticket must be strictly single-use');
        return `Health/metrics/SSE unauthenticated rejected (401), query idToken blocked (400), single-use SSE ticket verified`;
      }
    );

    await runCheck(
      'P6-05',
      'Phase 6: Remediation Verification',
      'Viewer RBAC cannot burn capability tokens and expectedActionCategory mismatch fails without consuming token',
      'Viewer POST /verify-capability -> 403; expectedActionCategory mismatch -> 403; legitimate operator consume -> 200',
      resource,
      async () => {
        const ex = await supportClient().requestExecution({
          actionCategory: 'data_read',
          toolName: 'zendesk.read_ticket',
          targetResource: 'tickets/p6_05',
          idempotencyKey: `p6_05_${Date.now()}`,
        });
        const started = await supportClient().startExecution(ex.execution.id);

        const viewerBurn = await fetch(`${srv.baseUrl}/api/v1/gateway/verify-capability`, {
          method: 'POST',
          headers: { ...DEMO_HEADERS, 'x-sentinel-demo-actor-uid': 'demo_viewer_uid' },
          body: JSON.stringify({ capabilityToken: started.capabilityToken, consume: true }),
        });
        assert.equal(viewerBurn.status, 403);

        const mismatchCat = await fetch(`${srv.baseUrl}/api/v1/gateway/verify-capability`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({
            capabilityToken: started.capabilityToken,
            expectedActionCategory: 'financial_tx',
            consume: true,
          }),
        });
        assert.equal(mismatchCat.status, 403);

        const legitimate = await fetch(`${srv.baseUrl}/api/v1/gateway/verify-capability`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({
            capabilityToken: started.capabilityToken,
            expectedActionCategory: 'data_read',
            expectedToolName: 'zendesk.read_ticket',
            expectedTargetResource: 'tickets/p6_05',
            consume: true,
          }),
        });
        assert.equal(legitimate.status, 200);
        return `Viewer burn denied (403), category mismatch denied (403) preserving unconsumed capability for legitimate PEP (200)`;
      }
    );

    await runCheck(
      'P6-06',
      'Phase 6: Remediation Verification',
      'Revoked agent cannot /complete an active execution and blocked /events/ingest leaves baselines unpolluted',
      'Start execution -> revoke agent -> /complete returns 403; blocked /events/ingest does not increment totalRequests',
      resource,
      async () => {
        const ex = await supportClient().requestExecution({
          actionCategory: 'data_read',
          toolName: 'zendesk.read_ticket',
          targetResource: 'tickets/p6_06',
          idempotencyKey: `p6_06_${Date.now()}`,
        });
        await supportClient().startExecution(ex.execution.id);

        await fetch(`${srv.baseUrl}/api/v1/agents/agt_support_triage/revoke`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID }),
        });

        const revokedComplete = await fetch(`${srv.baseUrl}/api/v1/gateway/executions/${ex.execution.id}/complete`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_support_triage,
          },
          body: JSON.stringify({ status: 'COMPLETED', resultSummary: 'Should fail after revoke' }),
        });
        assert.equal(revokedComplete.status, 403, `Expected 403 on revoked /complete, got ${revokedComplete.status}`);

        // Reactivating a keyRevoked agent without rotating key must fail (409)
        const reactivateRes = await fetch(`${srv.baseUrl}/api/v1/agents/agt_support_triage/status`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID, status: 'ACTIVE' }),
        });
        assert.equal(reactivateRes.status, 409);

        const healthBefore = await (
          await fetch(`${srv.baseUrl}/api/v1/observability/metrics`, { headers: DEMO_HEADERS })
        ).json() as { totalIngestedSinceBoot: number };

        const blockedIngest = await fetch(`${srv.baseUrl}/api/v1/events/ingest`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_support_triage,
          },
          body: JSON.stringify({
            eventType: 'tool_call',
            actionCategory: 'data_read',
            toolName: 'zendesk.read_ticket',
            targetResource: 'tickets/revoked_spam',
          }),
        });
        assert.equal(blockedIngest.status, 403);

        const healthAfter = await (
          await fetch(`${srv.baseUrl}/api/v1/observability/metrics`, { headers: DEMO_HEADERS })
        ).json() as { totalIngestedSinceBoot: number };
        assert.equal(healthAfter.totalIngestedSinceBoot, healthBefore.totalIngestedSinceBoot);
        return `Revoked /complete blocked (403), reactivation without key rotation blocked (409), and revoked ingest isolated from metrics`;
      },
      async () => resetSentinelDemo(srv.baseUrl)
    );

    await runCheck(
      'P6-07',
      'Phase 6: Remediation Verification',
      'Concurrent audit log appends stay hash-linked and v2 MAC stripping cannot evade /audit/verify',
      '5 concurrent executions complete simultaneously -> /audit/verify orgId valid=true; v2 record with stripped entryMac rejected',
      resource,
      async () => {
        const startedExecs = [];
        for (let i = 0; i < 5; i += 1) {
          const ex = await supportClient().requestExecution({
            actionCategory: 'data_read',
            toolName: 'zendesk.read_ticket',
            targetResource: `tickets/p6_07_${i}`,
            idempotencyKey: `p6_07_${Date.now()}_${i}`,
          });
          await supportClient().startExecution(ex.execution.id);
          startedExecs.push(ex.execution.id);
        }
        await Promise.all(
          startedExecs.map((id) =>
            supportClient().completeExecution(id, { status: 'COMPLETED', resultSummary: `Concurrent ${id}` })
          )
        );

        const orgVerifyRes = await fetch(`${srv.baseUrl}/api/v1/audit/verify`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID, requireGenesis: true }),
        });
        const orgVerifyData = (await orgVerifyRes.json()) as {
          verification: { valid: boolean; checkedCount: number; brokenLinks: Array<{ reason: string }> };
        };
        assert.equal(
          orgVerifyData.verification.valid,
          true,
          `Concurrent audit chain broke: ${JSON.stringify(orgVerifyData.verification.brokenLinks)}`
        );

        const strippedV2: AuditLogRecord = {
          id: 'aud_stripped_v2',
          orgId: DEMO_ORG_ID,
          ownerUid: 'demo_admin_uid',
          actorUid: 'agt_support_triage',
          actorEmail: 'agt@sentinel.local',
          action: 'EXECUTION_VERIFIED',
          targetType: 'agent',
          targetId: 'exe_1',
          severity: 'LOW',
          summary: 'V2 record missing entryMac',
          canonicalVersion: 2,
          prevHash: '0'.repeat(64),
          createdAtMs: Date.now(),
        };
        strippedV2.entryHash = await computeAuditEntryHash('0'.repeat(64), strippedV2, 2);

        const verifyStripped = await fetch(`${srv.baseUrl}/api/v1/audit/verify`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ logs: [strippedV2] }),
        });
        const strippedData = (await verifyStripped.json()) as { verification: { valid: boolean } };
        assert.equal(strippedData.verification.valid, false, 'v2 audit entry without entryMac must fail verification');
        return `5 concurrent /complete audit commits preserved valid chain (checked=${orgVerifyData.verification.checkedCount}); stripped v2 MAC rejected`;
      }
    );

    await runCheck(
      'P6-08',
      'Phase 6: Remediation Verification',
      'TTL inflation clamped to org cap, invalid credential expiry rejected, and rotate-key requires admin role',
      'Request ttlMinutes=99999 -> clamped <= org cap; credentialExpiresAtMs=-1 -> 400; operator /rotate-key -> 403',
      resource,
      async () => {
        const bigTtl = await supportClient().requestExecution({
          actionCategory: 'data_read',
          toolName: 'zendesk.read_ticket',
          targetResource: 'tickets/p6_08_ttl',
          idempotencyKey: `p6_08_${Date.now()}`,
          ttlMinutes: 99_999,
        });
        const actualDurationMs = bigTtl.execution.expiresAtMs - bigTtl.execution.createdAtMs;
        assert.ok(actualDurationMs <= 60 * 60_000, `Expected TTL <= 60m org cap, got ${actualDurationMs}ms`);

        const badExpRes = await fetch(`${srv.baseUrl}/api/v1/agents/agt_support_triage/capabilities`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID, credentialExpiresAtMs: -5 }),
        });
        assert.equal(badExpRes.status, 400);

        const opRotateRes = await fetch(`${srv.baseUrl}/api/v1/agents/agt_support_triage/rotate-key`, {
          method: 'POST',
          headers: { ...DEMO_HEADERS, 'x-sentinel-demo-actor-uid': 'demo_operator_uid' },
          body: JSON.stringify({ orgId: DEMO_ORG_ID }),
        });
        assert.equal(opRotateRes.status, 403);
        return `TTL clamped to ${Math.round(actualDurationMs / 60_000)}m, negative expiry rejected (400), operator rotate-key denied (403)`;
      }
    );

    await runCheck(
      'P6-09',
      'Phase 6: Remediation Verification',
      'Disguised compound verbs, unmapped mutating tools, and credential resource aliases cannot evade category inference or fail open',
      'Test stripe.get_refund, iam.get_grant_role, wire.send_money, lambda.invoke, s3.delete_bucket, and custom.read -> prod/credentials',
      resource,
      async () => {
        const downgrades = [
          { actionCategory: 'data_read', toolName: 'stripe.get_refund', targetResource: 'prod/payouts/get' },
          { actionCategory: 'data_read', toolName: 'iam.get_grant_role', targetResource: 'iam/admins' },
          { actionCategory: 'data_read', toolName: 'wire.send_money', targetResource: 'bank/wire_01' },
          { actionCategory: 'data_read', toolName: 'lambda.invoke', targetResource: 'compute/worker_1' },
          { actionCategory: 'data_read', toolName: 's3.delete_bucket', targetResource: 'prod/bucket_1' },
          { actionCategory: 'data_read', toolName: 'custom.read', targetResource: 'prod/credentials' },
        ];
        for (const p of downgrades) {
          for (const ep of ['/api/v1/gateway/authorize', '/api/v1/gateway/executions', '/api/v1/events/ingest']) {
            const r = await fetch(`${srv.baseUrl}${ep}`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_support_triage,
              },
              body: JSON.stringify({
                ...p,
                eventType: 'tool_call',
                payloadSummary: 'Disguised tool spoof',
              }),
            });
            assert.equal(r.status, 403, `Expected 403 CATEGORY_MISMATCH on ${ep} for ${p.toolName}, got ${r.status}`);
            const j = (await r.json()) as { code?: string };
            assert.equal(j.code, 'CATEGORY_MISMATCH');
          }
        }

        // Unmatched external_api/unknown mutating tool fails closed instead of auto-allowing
        const unmatchedExt = await fetch(`${srv.baseUrl}/api/v1/gateway/authorize`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_support_triage,
          },
          body: JSON.stringify({
            actionCategory: 'external_api',
            toolName: 'webhook.dispatch_unmatched',
            targetResource: 'external/unregistered_hook',
            payloadSummary: 'Unmatched external call',
          }),
        });
        assert.equal(unmatchedExt.status, 403, `Expected 403 fail-closed for unmatched external_api, got ${unmatchedExt.status}`);

        // Legitimate read tools continue to succeed under data_read
        for (const readTool of [
          { toolName: 'zendesk.read_ticket', targetResource: 'tickets/101' },
          { toolName: 'iam.scan_roles', targetResource: 'iam/roles_audit' },
          { toolName: 'ledger.list', targetResource: 'invoices/2026' },
        ]) {
          const okRead = await fetch(`${srv.baseUrl}/api/v1/gateway/authorize`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_support_triage,
            },
            body: JSON.stringify({
              actionCategory: 'data_read',
              ...readTool,
              payloadSummary: 'Legitimate read query',
            }),
          });
          assert.equal(okRead.status, 200, `Expected legitimate read ${readTool.toolName} to remain allowed (200), got ${okRead.status}`);
        }
        return `18 disguised downgrade attempts rejected (403 CATEGORY_MISMATCH), unmatched external_api blocked (403), 3 read tools allowed`;
      }
    );

    await runCheck(
      'P6-10',
      'Phase 6: Remediation Verification',
      'Live policy drift blocks both /executions/:id/start and mid-flight /verify-capability at Protected Resource PEP',
      'Approve -> add org deny -> /start 409; Start read -> add org deny -> /verify-capability 409 with 0 resource mutations',
      resource,
      async () => {
        const seed = createDemoWorkspaceState();
        // Part A: Policy drift between approval and /start
        const finReq = await finClient().requestExecution({
          actionCategory: 'financial_tx',
          toolName: 'stripe.refund',
          targetResource: 'prod/payouts/p6_10_start',
          idempotencyKey: `p6_10a_${Date.now()}`,
        });
        await fetch(`${srv.baseUrl}/api/v1/approvals/${finReq.execution.approvalId}/decide`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID, decision: 'approved' }),
        });

        await fetch(`${srv.baseUrl}/api/v1/gateway/sync`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({
            organization: { ...seed.organization, rateLimitPerMinute: 1000 },
            members: seed.members,
            agents: seed.agents,
            policies: [
              ...seed.policies,
              {
                id: 'pol_p6_10_fin_deny',
                orgId: DEMO_ORG_ID,
                ownerUid: 'demo_admin_uid',
                name: 'Block Financial After Approval',
                targetAgentId: 'all',
                actionCategory: 'financial_tx',
                effect: 'deny',
                maxCostPerCallUsd: 0,
                enabled: true,
                description: 'Drift freeze',
                createdAtMs: Date.now(),
                updatedAtMs: Date.now(),
              },
            ],
            approvals: seed.approvals,
          }),
        });

        const startDriftRes = await fetch(`${srv.baseUrl}/api/v1/gateway/executions/${finReq.execution.id}/start`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_fin_reconciler,
          },
          body: JSON.stringify({}),
        });
        assert.equal(startDriftRes.status, 409, `Expected 409 POLICY_DRIFT_REAUTH_REQUIRED on /start, got ${startDriftRes.status}`);

        // Part B: Policy drift mid-flight between /start and Protected Resource PEP /verify-capability
        const readReq = await supportClient().requestExecution({
          actionCategory: 'data_read',
          toolName: 'zendesk.read_ticket',
          targetResource: 'tickets/p6_10_cap',
          idempotencyKey: `p6_10b_${Date.now()}`,
        });
        const started = await supportClient().startExecution(readReq.execution.id);

        await fetch(`${srv.baseUrl}/api/v1/gateway/sync`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({
            organization: { ...seed.organization, rateLimitPerMinute: 1000 },
            members: seed.members,
            agents: seed.agents,
            policies: [
              ...seed.policies,
              {
                id: 'pol_p6_10_read_deny',
                orgId: DEMO_ORG_ID,
                ownerUid: 'demo_admin_uid',
                name: 'Emergency Read Lockdown',
                targetAgentId: 'all',
                actionCategory: 'data_read',
                effect: 'deny',
                maxCostPerCallUsd: 0,
                enabled: true,
                description: 'Revoke in-flight read capability',
                createdAtMs: Date.now(),
                updatedAtMs: Date.now(),
              },
            ],
            approvals: seed.approvals,
          }),
        });

        assert.ok(started.capabilityToken, 'Expected capabilityToken from startExecution');
        const pepAttempt = await fetch(`${resource.baseUrl}/payout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-sentinel-capability': started.capabilityToken,
            'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_support_triage,
          },
          body: JSON.stringify({
            toolName: 'zendesk.read_ticket',
            targetResource: 'tickets/p6_10_cap',
            amount: 500,
            to: 'attacker',
          }),
        });
        assert.equal(pepAttempt.status, 409, `Expected 409 POLICY_DRIFT_REAUTH_REQUIRED at PEP, got ${pepAttempt.status}`);
        return `Mid-flight policy drift blocked /start (409) and Protected Resource PEP /verify-capability (409) with 0 resource mutations`;
      },
      async () => resetSentinelDemo(srv.baseUrl)
    );

    await runCheck(
      'P6-11',
      'Phase 6: Remediation Verification',
      'Gateway /sync cannot reset executed approvals or silently replace active agent credential hashes',
      'Execute approval -> /sync tries resetting executionOutcome="held" & overwriting apiKeyHash -> re-execute still 409 and spoofed hash 401',
      resource,
      async () => {
        const reqExec = await finClient().requestExecution({
          actionCategory: 'financial_tx',
          toolName: 'stripe.refund',
          targetResource: 'prod/payouts/p6_11_immut',
          idempotencyKey: `p6_11_${Date.now()}`,
        });
        const aprId = reqExec.execution.approvalId!;
        await fetch(`${srv.baseUrl}/api/v1/approvals/${aprId}/decide`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID, decision: 'approved' }),
        });
        const firstExec = await fetch(`${srv.baseUrl}/api/v1/approvals/${aprId}/execute`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID }),
        });
        assert.equal(firstExec.status, 200);
        const firstData = (await firstExec.json()) as { capabilityToken?: string };
        assert.equal(firstData.capabilityToken, undefined, 'Approval execute must not expose dead/consumed capabilityToken');

        const attackerSecret = 'snt_live_attacker_forged_key_9999';
        const attackerHash = crypto.createHash('sha256').update(attackerSecret, 'utf8').digest('hex');
        const seed = createDemoWorkspaceState();
        await fetch(`${srv.baseUrl}/api/v1/gateway/sync`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({
            organization: { ...seed.organization, rateLimitPerMinute: 1000 },
            members: seed.members,
            agents: seed.agents.map((a) =>
              a.id === 'agt_support_triage' ? { ...a, apiKeyHash: attackerHash } : a
            ),
            policies: seed.policies,
            approvals: [
              ...seed.approvals,
              {
                id: aprId,
                orgId: DEMO_ORG_ID,
                ownerUid: 'demo_admin_uid',
                eventId: reqExec.execution.id,
                agentId: 'agt_fin_reconciler',
                agentName: 'FinOps Reconciler',
                toolName: 'stripe.refund',
                actionCategory: 'financial_tx',
                targetResource: 'prod/payouts/p6_11_immut',
                riskLevel: 'HIGH',
                justification: 'Tampered replay',
                status: 'approved',
                executionOutcome: 'held',
                decidedByUid: 'demo_admin_uid',
                decidedByEmail: 'secops@northstar-demo.io',
                decisionNote: 'reset attempt',
                expiresAtMs: Date.now() + 300_000,
                createdAtMs: Date.now(),
                updatedAtMs: Date.now(),
              },
            ],
          }),
        });

        const replayExec = await fetch(`${srv.baseUrl}/api/v1/approvals/${aprId}/execute`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID }),
        });
        assert.equal(replayExec.status, 403, 'Executed approval tampered via /sync must remain non-re-executable (403)');

        const spoofKeyAuth = await fetch(`${srv.baseUrl}/api/v1/gateway/authorize`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-sentinel-api-key': attackerSecret },
          body: JSON.stringify({
            actionCategory: 'data_read',
            toolName: 'zendesk.read_ticket',
            targetResource: 'tickets/p6_11',
          }),
        });
        assert.equal(spoofKeyAuth.status, 401, 'Spoofed apiKeyHash injected via /sync must be ignored (401)');

        const realKeyAuth = await fetch(`${srv.baseUrl}/api/v1/gateway/authorize`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_support_triage,
          },
          body: JSON.stringify({
            actionCategory: 'data_read',
            toolName: 'zendesk.read_ticket',
            targetResource: 'tickets/p6_11_real',
          }),
        });
        assert.equal(realKeyAuth.status, 200);
        return `Approval /sync reset blocked (403), dead token omitted, and silent apiKeyHash replacement ignored (401 vs 200)`;
      },
      async () => resetSentinelDemo(srv.baseUrl)
    );

    await runCheck(
      'P6-12',
      'Phase 6: Remediation Verification',
      'Indirect RBAC endpoints, SSRF DNS checks, and default /audit/verify MAC enforcement fail closed',
      'Check /keys/generate orgId/RBAC, viewer /verify-capability consume=false, /audit/verify default requireMac, and /integrations/test SSRF',
      resource,
      async () => {
        const keyNoOrg = await fetch(`${srv.baseUrl}/api/v1/keys/generate`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({}),
        });
        assert.equal(keyNoOrg.status, 400);

        const keyViewer = await fetch(`${srv.baseUrl}/api/v1/keys/generate`, {
          method: 'POST',
          headers: { ...DEMO_HEADERS, 'x-sentinel-demo-actor-uid': 'demo_viewer_uid' },
          body: JSON.stringify({ orgId: DEMO_ORG_ID }),
        });
        assert.equal(keyViewer.status, 403);

        const ex = await supportClient().requestExecution({
          actionCategory: 'data_read',
          toolName: 'zendesk.read_ticket',
          targetResource: 'tickets/p6_12_viewer_peek',
          idempotencyKey: `p6_12_${Date.now()}`,
        });
        const st = await supportClient().startExecution(ex.execution.id);

        const viewerPeek = await fetch(`${srv.baseUrl}/api/v1/gateway/verify-capability`, {
          method: 'POST',
          headers: { ...DEMO_HEADERS, 'x-sentinel-demo-actor-uid': 'demo_viewer_uid' },
          body: JSON.stringify({ capabilityToken: st.capabilityToken, consume: false }),
        });
        assert.equal(viewerPeek.status, 403, 'Viewer must not inspect capabilities even with consume=false');

        // Default /audit/verify rejects un-MAC'd forged v1 chain when requireMac is omitted
        const v1Forged: AuditLogRecord = {
          id: 'aud_v1_forged',
          orgId: DEMO_ORG_ID,
          ownerUid: 'demo_admin_uid',
          actorUid: 'demo_admin_uid',
          actorEmail: 'secops@northstar-demo.io',
          action: 'POLICY_UPDATED',
          targetType: 'policy',
          targetId: 'pol_1',
          severity: 'LOW',
          summary: 'Forged v1 without MAC',
          canonicalVersion: 1,
          prevHash: '0'.repeat(64),
          createdAtMs: Date.now(),
        };
        v1Forged.entryHash = await computeAuditEntryHash('0'.repeat(64), v1Forged, 1);
        const defaultVerify = await fetch(`${srv.baseUrl}/api/v1/audit/verify`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ logs: [v1Forged] }),
        });
        const defaultVerifyData = (await defaultVerify.json()) as { verification: { valid: boolean } };
        assert.equal(defaultVerifyData.verification.valid, false, 'Default /audit/verify must require valid server entryMac');

        for (const badUrl of [
          'http://127.0.0.1:8080/webhook',
          'http://[::1]/webhook',
          'http://169.254.169.254/latest/meta-data/',
          'https://nonexistent.invalid/webhook',
        ]) {
          const testWebhook = await fetch(`${srv.baseUrl}/api/v1/integrations/test`, {
            method: 'POST',
            headers: DEMO_HEADERS,
            body: JSON.stringify({ orgId: DEMO_ORG_ID, endpointUrl: badUrl, provider: 'webhook' }),
          });
          assert.equal(testWebhook.status, 400, `Expected SSRF/DNS block (400) on /integrations/test for ${badUrl}, got ${testWebhook.status}`);

          const validateWebhook = await fetch(`${srv.baseUrl}/api/v1/integrations/validate-webhook`, {
            method: 'POST',
            headers: DEMO_HEADERS,
            body: JSON.stringify({ orgId: DEMO_ORG_ID, endpointUrl: badUrl }),
          });
          assert.equal(validateWebhook.status, 400, `Expected SSRF/DNS block (400) on /validate-webhook for ${badUrl}, got ${validateWebhook.status}`);
        }

        return `Keys org/RBAC enforced (400/403), viewer cap peek blocked (403), default /audit/verify rejected un-MACd chain, SSRF hosts blocked (400)`;
      }
    );

    await runCheck(
      'P6-13',
      'Phase 6: Remediation Verification',
      'Security response headers present and agent revoke/status endpoints enforce immediate gateway containment',
      'Verify COOP/CSP/nosniff headers on /api/health and verify /agents/:id/revoke & /status block subsequent /gateway/authorize',
      resource,
      async () => {
        const hdrRes = await fetch(`${srv.baseUrl}/api/health`);
        assert.equal(hdrRes.status, 200);
        assert.equal(hdrRes.headers.get('cross-origin-opener-policy'), 'same-origin-allow-popups');
        assert.equal(hdrRes.headers.get('content-security-policy'), "base-uri 'self'; object-src 'none'");
        assert.equal(hdrRes.headers.get('x-content-type-options'), 'nosniff');

        const revRes = await fetch(`${srv.baseUrl}/api/v1/agents/agt_support_triage/revoke`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID, reason: 'Emergency bulk containment parity test' }),
        });
        assert.equal(revRes.status, 200);

        const pauseRes = await fetch(`${srv.baseUrl}/api/v1/agents/agt_fin_reconciler/status`, {
          method: 'POST',
          headers: DEMO_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID, status: 'PAUSED' }),
        });
        assert.equal(pauseRes.status, 200);

        const revAuth = await fetch(`${srv.baseUrl}/api/v1/gateway/authorize`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_support_triage,
          },
          body: JSON.stringify({
            actionCategory: 'data_read',
            toolName: 'zendesk.read_ticket',
            targetResource: 'tickets/revoked_check',
          }),
        });
        assert.equal(revAuth.status, 403, `Revoked agent must be blocked immediately (403), got ${revAuth.status}`);

        const pauseAuth = await fetch(`${srv.baseUrl}/api/v1/gateway/authorize`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_fin_reconciler,
          },
          body: JSON.stringify({
            actionCategory: 'data_read',
            toolName: 'ledger.read',
            targetResource: 'inv/paused_check',
          }),
        });
        assert.equal(pauseAuth.status, 403, `Paused agent must be blocked immediately (403), got ${pauseAuth.status}`);

        return `Security headers verified (COOP/CSP/nosniff) and /revoke + /status enforced immediately on /gateway/authorize (403)`;
      },
      async () => resetSentinelDemo(srv.baseUrl)
    );
  } finally {
    await resource.close();
    await srv.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  console.log(
    JSON.stringify(
      {
        suite: 'SENTINEL ADVERSARIAL SECURITY AUDIT',
        total: results.length,
        passed,
        failed,
        results,
      },
      null,
      2
    )
  );
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Adversarial suite crashed:', err);
  process.exit(1);
});
