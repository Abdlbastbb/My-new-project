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
  createProtectedResourcePep,
} from '../src/sdk/sentinelClient.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const TSX_BIN = path.join(ROOT_DIR, 'node_modules', '.bin', 'tsx');

const DEMO_HEADERS = {
  'Content-Type': 'application/json',
  'x-sentinel-demo-org': DEMO_ORG_ID,
};

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (addr && typeof addr === 'object') {
        const port = addr.port;
        srv.close(() => resolve(port));
      } else {
        reject(new Error('Unable to reserve ephemeral port'));
      }
    });
  });
}

async function waitForHealth(baseUrl: string, timeoutMs = 12_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      // retry until healthy
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for SENTINEL at ${baseUrl}`);
}

async function startIsolatedServer() {
  const port = await getFreePort();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-ent-e2e-'));
  const statePath = path.join(tmpDir, 'gateway-state.json');

  let logs = '';
  const child: ChildProcess = spawn(TSX_BIN, ['server.ts'], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      SENTINEL_ALLOW_DEMO_AUTH: 'true',
      SENTINEL_CAPABILITY_SECRET: 'enterprise_e2e_capability_secret_material',
      PORT: String(port),
      SENTINEL_GATEWAY_STATE_PATH: statePath,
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
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw new Error(`Boot failed: ${String(err)}\n${logs}`);
  }

  return {
    baseUrl,
    stop: async () => {
      if (!child.killed) {
        child.kill('SIGTERM');
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            child.kill('SIGKILL');
            resolve();
          }, 3000);
          child.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

async function syncSeedWorkspace(baseUrl: string) {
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
      organization: seed.organization,
      members: seed.members,
      agents,
      policies: seed.policies,
      approvals: seed.approvals,
      resetRateLimits: true,
    }),
  });
  assert.equal(res.status, 200);
}

async function main() {
  const server = await startIsolatedServer();
  let pepHttpServer: http.Server | null = null;

  try {
    await syncSeedWorkspace(server.baseUrl);
    const { baseUrl } = server;

    const supportClient = new SentinelAgentClient({
      baseUrl,
      apiKey: DEMO_AGENT_KEYS.agt_support_triage,
      agentId: 'agt_support_triage',
      organizationId: DEMO_ORG_ID,
      timeoutMs: 10_000,
    });
    const finClient = new SentinelAgentClient({
      baseUrl,
      apiKey: DEMO_AGENT_KEYS.agt_fin_reconciler,
      agentId: 'agt_fin_reconciler',
      organizationId: DEMO_ORG_ID,
      timeoutMs: 10_000,
    });

    // 1. Validate /api/v1/policies/simulate rejects invalid UTC window format
    const badSimRes = await fetch(`${baseUrl}/api/v1/policies/simulate`, {
      method: 'POST',
      headers: DEMO_HEADERS,
      body: JSON.stringify({
        orgId: DEMO_ORG_ID,
        agentId: 'agt_support_triage',
        actionCategory: 'data_read',
        toolName: 'zendesk.read',
        targetResource: 'tickets/1',
        policies: [
          {
            id: 'pol_bad_utc',
            orgId: DEMO_ORG_ID,
            ownerUid: 'demo_admin_uid',
            name: 'Invalid UTC Policy',
            targetAgentId: 'all',
            actionCategory: 'data_read',
            effect: 'allow',
            allowedHoursUtc: '25:00-27:00',
            maxCostPerCallUsd: 1,
            enabled: true,
            description: 'invalid',
            createdAtMs: Date.now(),
            updatedAtMs: Date.now(),
          },
        ],
      }),
    });
    assert.equal(badSimRes.status, 400);
    const badSimBody = (await badSimRes.json()) as { code?: string };
    assert.equal(badSimBody.code, 'INVALID_UTC_WINDOW');
    console.log('[PASS] 1. Policy simulate rejects invalid UTC window (400 INVALID_UTC_WINDOW).');

    // 2. Validate /api/v1/agents/:agentId/capabilities & non-reset sync preservation
    const invalidCatRes = await fetch(`${baseUrl}/api/v1/agents/agt_support_triage/capabilities`, {
      method: 'POST',
      headers: DEMO_HEADERS,
      body: JSON.stringify({
        orgId: DEMO_ORG_ID,
        allowedCategories: ['nonexistent_cat'],
      }),
    });
    assert.equal(invalidCatRes.status, 400);
    const invalidCatJson = (await invalidCatRes.json()) as { code?: string };
    assert.equal(invalidCatJson.code, 'INVALID_ACTION_CATEGORY');

    const validCapRes = await fetch(`${baseUrl}/api/v1/agents/agt_support_triage/capabilities`, {
      method: 'POST',
      headers: DEMO_HEADERS,
      body: JSON.stringify({
        orgId: DEMO_ORG_ID,
        allowedCategories: ['data_read'],
        allowedToolPatterns: ['tickets.*', 'ledger.*'],
        allowedResourcePatterns: ['tickets/*', 'invoices/*'],
        deniedToolPatterns: ['ledger.drop_*'],
      }),
    });
    assert.equal(validCapRes.status, 200);

    // Non-reset sync omitting capability fields must preserve server scopes
    const seed = createDemoWorkspaceState();
    const syncPreserveRes = await fetch(`${baseUrl}/api/v1/gateway/sync`, {
      method: 'POST',
      headers: DEMO_HEADERS,
      body: JSON.stringify({
        organization: seed.organization,
        members: seed.members,
        agents: seed.agents.map((a) => ({
          ...a,
          apiKeyPrefix: DEMO_AGENT_KEYS[a.id].slice(0, 16),
          apiKeyHash: crypto.createHash('sha256').update(DEMO_AGENT_KEYS[a.id], 'utf8').digest('hex'),
        })),
        policies: seed.policies,
        approvals: seed.approvals,
      }),
    });
    assert.equal(syncPreserveRes.status, 200);

    await assert.rejects(
      () =>
        supportClient.requestExecution({
          actionCategory: 'data_read',
          toolName: 'ledger.drop_all',
          targetResource: 'invoices/1',
        }),
      (err: unknown) => err instanceof SentinelClientError && err.status === 403
    );
    console.log('[PASS] 2. Capability validation & non-reset sync preservation verified.');

    // 3. Downstream HTTP PEP blocks unauthenticated/replay & allows valid capability once
    const mutations: Array<{ execId: string; tool: string }> = [];
    const pep = createProtectedResourcePep(supportClient);
    pepHttpServer = http.createServer(async (req, res) => {
      if (req.method !== 'POST' || req.url !== '/mutate') {
        res.writeHead(404);
        res.end();
        return;
      }
      let raw = '';
      for await (const ch of req) raw += String(ch);
      const body = JSON.parse(raw || '{}') as { toolName: string; targetResource: string };
      try {
        const verified = await pep.verifyIncomingHeaders(req.headers, {
          expectedActionCategory: 'data_read',
          expectedToolName: body.toolName,
          expectedTargetResource: body.targetResource,
          expectedAgentId: 'agt_support_triage',
        });
        mutations.push({ execId: verified.executionId, tool: body.toolName });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, executionId: verified.executionId }));
      } catch (err) {
        const st = err instanceof SentinelClientError ? err.status : 403;
        const code = err instanceof SentinelClientError ? err.code : 'PEP_FAILED';
        res.writeHead(st, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ code, error: err instanceof Error ? err.message : String(err) }));
      }
    });
    await new Promise<void>((resolve) => pepHttpServer!.listen(0, '127.0.0.1', resolve));
    const pepAddr = pepHttpServer.address();
    assert.ok(pepAddr && typeof pepAddr === 'object');
    const pepUrl = `http://127.0.0.1:${pepAddr.port}/mutate`;

    let capturedCap = '';
    const okExec = await supportClient.executeProtectedAction(
      {
        actionCategory: 'data_read',
        toolName: 'tickets.fetch',
        targetResource: 'tickets/ZD-881',
        payloadSummary: 'Fetch ticket with PEP verification',
      },
      async ({ capabilityToken }) => {
        assert.ok(capabilityToken);
        capturedCap = capabilityToken;
        const pepRes = await fetch(pepUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-sentinel-capability': capabilityToken,
          },
          body: JSON.stringify({ toolName: 'tickets.fetch', targetResource: 'tickets/ZD-881' }),
        });
        assert.equal(pepRes.status, 200);
        return (await pepRes.json()) as { ok: boolean };
      }
    );
    assert.equal(mutations.length, 1);

    const replayRes = await fetch(pepUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-sentinel-capability': capturedCap,
      },
      body: JSON.stringify({ toolName: 'tickets.fetch', targetResource: 'tickets/ZD-881' }),
    });
    assert.equal(replayRes.status, 409);
    const replayJson = (await replayRes.json()) as { code?: string };
    assert.equal(replayJson.code, 'CAPABILITY_REPLAY_DETECTED');
    assert.equal(mutations.length, 1);
    console.log('[PASS] 3. End-to-end HTTP PEP enforced single-use capability and blocked replay (409).');

    // 4. GET /api/v1/gateway/executions redaction, summary, dashboard & agent self-scoping
    const agentList = await supportClient.listExecutions({ state: 'COMPLETED' });
    const found = agentList.executions.find((e) => e.id === okExec.execution.id);
    assert.ok(found, 'Execution missing from agent listExecutions');
    assert.equal('capabilityToken' in found, false, 'Raw capabilityToken must never leak');
    assert.equal(found.capabilityState, 'consumed');
    assert.ok(agentList.summary.consumedCapabilities >= 1);

    // Cross-agent query blocked
    const crossAgentListRes = await fetch(
      `${baseUrl}/api/v1/gateway/executions?agentId=agt_fin_reconciler`,
      { headers: { 'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_support_triage } }
    );
    assert.equal(crossAgentListRes.status, 403);
    const crossAgentJson = (await crossAgentListRes.json()) as { code?: string };
    assert.equal(crossAgentJson.code, 'CROSS_AGENT_DENIED');

    // Dashboard viewer read succeeds & strips tokens
    const dashListRes = await fetch(`${baseUrl}/api/v1/gateway/executions?orgId=${DEMO_ORG_ID}`, {
      headers: DEMO_HEADERS,
    });
    assert.equal(dashListRes.status, 200);
    const dashList = (await dashListRes.json()) as {
      executions: Array<Record<string, unknown>>;
      summary: { total: number; consumedCapabilities: number };
    };
    assert.ok(dashList.summary.total >= 1);
    assert.ok(dashList.executions.every((ex) => !('capabilityToken' in ex)));
    console.log('[PASS] 4. Execution list strips capability tokens, summarizes lifecycles, and enforces agent scoping.');

    // 5. Evidence bundle accessible to owning agent & denied to sibling agent
    const ownEvidence = await supportClient.getExecutionEvidence(okExec.execution.id);
    assert.equal(ownEvidence.executionId, okExec.execution.id);
    assert.equal(ownEvidence.chainVerification.valid, true);

    await assert.rejects(
      () => finClient.getExecutionEvidence(okExec.execution.id),
      (err: unknown) => err instanceof SentinelClientError && err.status === 403 && err.code === 'CROSS_AGENT_DENIED'
    );
    console.log('[PASS] 5. Audit evidence honors owning-agent access and blocks cross-agent access (403 CROSS_AGENT_DENIED).');
  } finally {
    if (pepHttpServer) {
      await new Promise<void>((resolve) => pepHttpServer!.close(() => resolve()));
    }
    await server.stop();
  }
}

main().catch((err) => {
  console.error('Enterprise E2E verification failed:', err);
  process.exit(1);
});
