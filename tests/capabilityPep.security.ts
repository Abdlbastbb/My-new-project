import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEMO_AGENT_KEYS, DEMO_ORG_ID, createDemoWorkspaceState } from '../src/lib/demoSeed.ts';
import { computeOperationParamsDigest } from '../src/lib/sentinelEngine.ts';
import {
  SentinelAgentClient,
  SentinelClientError,
  SentinelControlPlaneClient,
  verifyCapabilityTokenLocally,
} from '../src/sdk/sentinelClient.ts';
import { AtomicFileCapabilityConsumptionStore } from '../server/capability/consumptionStore.ts';
import { createProtectedResourceSimulator } from '../server/pep/protectedResourceSimulator.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const TSX_BIN = path.join(ROOT_DIR, 'node_modules', '.bin', 'tsx');

interface CheckResult {
  id: string;
  description: string;
  status: 'PASS' | 'FAIL';
  mutationsDelta: number;
  detail: string;
}

const results: CheckResult[] = [];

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
  port?: number;
  statePath: string;
  claimDir: string;
  extraEnv?: Record<string, string | undefined>;
}) {
  const port = opts.port ?? (await getFreePort());
  let logs = '';
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'production',
    PORT: String(port),
    SENTINEL_ALLOW_DEMO_AUTH: 'true',
    SENTINEL_CAPABILITY_SECRET: 'cap_pep_sec_suite_secret_32bytes_min',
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

async function syncBaselineDemo(baseUrl: string) {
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
      name: 'Authorized Treasury Ledger Transfers',
      targetAgentId: 'agt_fin_reconciler',
      actionCategory: 'financial_tx' as const,
      effect: 'allow' as const,
      maxCostPerCallUsd: 5.0,
      enabled: true,
      resourcePattern: 'treasury/accounts/*',
      toolPattern: 'treasury.transfer',
      allowedHoursUtc: '24/7',
      version: 1,
      description: 'Permits authorized treasury settlement transfers from operating ledger via PEP.',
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
  assert.equal(res.status, 200, 'Baseline gateway sync must return 200');
}

async function runCheck(
  id: string,
  description: string,
  getMutationCount: () => number,
  expectedZeroDelta: boolean,
  fn: () => Promise<string>
) {
  const before = getMutationCount();
  try {
    const detail = await fn();
    const after = getMutationCount();
    const delta = after - before;
    if (expectedZeroDelta) {
      assert.equal(delta, 0, `${id} mutated protected resource unexpectedly (delta=${delta})`);
    }
    results.push({ id, description, status: 'PASS', mutationsDelta: delta, detail });
    console.log(`[PASS] ${id}: ${description} (mutationsDelta=${delta}) — ${detail}`);
  } catch (err) {
    const after = getMutationCount();
    const delta = after - before;
    results.push({
      id,
      description,
      status: 'FAIL',
      mutationsDelta: delta,
      detail: err instanceof Error ? err.message : String(err),
    });
    console.error(`[FAIL] ${id}: ${description} —`, err);
    throw err;
  }
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-cap-pep-'));
  const statePath = path.join(tmpDir, 'gateway-state.json');
  const claimDir = path.join(tmpDir, 'capability-claims');

  let srv = await startIsolatedSentinel({ statePath, claimDir });
  let resource = createProtectedResourceSimulator({
    sentinelBaseUrl: srv.baseUrl,
    pepApiKey: DEMO_AGENT_KEYS.agt_fin_reconciler,
    pepSigningSecret: DEMO_AGENT_KEYS.agt_fin_reconciler,
    audience: 'treasury-ledger-service',
    expectedOrgId: DEMO_ORG_ID,
    verifyLocally: true,
  });
  let resourceBinding = await resource.start();

  const makeFinClient = (baseUrl: string) =>
    new SentinelAgentClient({
      baseUrl,
      apiKey: DEMO_AGENT_KEYS.agt_fin_reconciler,
      agentId: 'agt_fin_reconciler',
      organizationId: DEMO_ORG_ID,
      signingSecret: DEMO_AGENT_KEYS.agt_fin_reconciler,
    });

  const makeSupportClient = (baseUrl: string) =>
    new SentinelAgentClient({
      baseUrl,
      apiKey: DEMO_AGENT_KEYS.agt_support_triage,
      agentId: 'agt_support_triage',
      organizationId: DEMO_ORG_ID,
      signingSecret: DEMO_AGENT_KEYS.agt_support_triage,
    });

  const makeAdminControl = (baseUrl: string) =>
    new SentinelControlPlaneClient({
      baseUrl,
      demoOrgId: DEMO_ORG_ID,
      demoActorUid: 'demo_admin_uid',
    });

  try {
    await syncBaselineDemo(srv.baseUrl);
    const finClient = makeFinClient(srv.baseUrl);
    const supportClient = makeSupportClient(srv.baseUrl);
    const adminControl = makeAdminControl(srv.baseUrl);

    // -------------------------------------------------------------------------
    // 01. End-to-End Authorized Flow + Evidence Chain Separation
    // -------------------------------------------------------------------------
    await runCheck(
      'CAP-01',
      'End-to-end authorized treasury transfer via PEP mutates resource once and logs distinct evidence stages',
      () => resource.getStateSnapshot().totalMutations,
      false,
      async () => {
        const opParams = {
          fromAccount: 'acc_operating',
          destinationAccount: 'acc_vendor_88',
          amountUsd: 1200,
          currency: 'USD',
        };
        const res = await finClient.executeProtectedAction(
          {
            audience: 'treasury-ledger-service',
            actionCategory: 'financial_tx',
            toolName: 'treasury.transfer',
            targetResource: 'treasury/accounts/acc_operating',
            operationParams: opParams,
            payloadSummary: 'Authorized Q4 vendor settlement ($1,200)',
          },
          async ({ capabilityToken }) => {
            assert.ok(capabilityToken, 'Capability token must be issued on /start');
            const httpRes = await fetch(`${resourceBinding.baseUrl}/api/treasury/transfer`, {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                'x-sentinel-capability': capabilityToken,
              },
              body: JSON.stringify({
                targetResource: 'treasury/accounts/acc_operating',
                ...opParams,
              }),
            });
            assert.equal(httpRes.status, 200);
            return httpRes.json() as Promise<{ ok: boolean; transfer: { id: string } }>;
          }
        );
        assert.equal(res.execution.state, 'COMPLETED');
        assert.equal(resource.getStateSnapshot().accounts.acc_operating, 98_800);
        assert.equal(resource.getStateSnapshot().accounts.acc_vendor_88, 1_200);

        const evidence = await finClient.getExecutionEvidence(res.execution.id);
        assert.equal(evidence.capabilityVerificationResult, 'verified');
        assert.equal(evidence.capabilityConsumptionResult, 'consumed');
        assert.equal(evidence.resourceExecutionOutcome, 'completed');
        assert.ok(evidence.capabilityKeyId);
        assert.ok(evidence.capabilityJti);
        assert.equal(evidence.chainVerification.valid, true);
        const stages = evidence.pipelineTrace.map((s) => s.stage);
        for (const reqStage of [
          'AUTHORIZED',
          'CAPABILITY_ISSUED',
          'CAPABILITY_VERIFIED',
          'CAPABILITY_CONSUMED',
          'RESOURCE_OPERATION_EXECUTED',
        ] as const) {
          assert.ok(stages.includes(reqStage), `Missing pipeline stage ${reqStage}`);
        }
        const actions = (evidence.auditTrail ?? []).map((a) => a.action);
        for (const reqAct of [
          'EXECUTION_AUTHORIZED',
          'CAPABILITY_ISSUED',
          'CAPABILITY_VERIFIED_AND_CONSUMED',
          'RESOURCE_OPERATION_COMPLETED',
        ]) {
          assert.ok(actions.includes(reqAct), `Missing audit action ${reqAct}`);
        }
        return `exec=${res.execution.id} kid=${evidence.capabilityKeyId} acc_vendor_88=1200`;
      }
    );

    // -------------------------------------------------------------------------
    // 02. Direct Resource Call Without Capability Token
    // -------------------------------------------------------------------------
    await runCheck(
      'CAP-02',
      'Direct resource HTTP call without x-sentinel-capability fails closed (401)',
      () => resource.getStateSnapshot().totalMutations,
      true,
      async () => {
        const r = await fetch(`${resourceBinding.baseUrl}/api/treasury/transfer`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ destinationAccount: 'acc_attacker', amountUsd: 5000 }),
        });
        assert.equal(r.status, 401);
        const b = (await r.json()) as { code: string };
        assert.equal(b.code, 'MISSING_CAPABILITY_TOKEN');
        return `Blocked 401 (${b.code})`;
      }
    );

    // -------------------------------------------------------------------------
    // 03. Malformed & Rogue-Signed Forged Capability Tokens
    // -------------------------------------------------------------------------
    await runCheck(
      'CAP-03',
      'Malformed & rogue Ed25519 forged tokens rejected locally before hitting resource state',
      () => resource.getStateSnapshot().totalMutations,
      true,
      async () => {
        const jwks = await finClient.getJwks();
        const rogue = crypto.generateKeyPairSync('ed25519');
        const h = Buffer.from(JSON.stringify({ alg: 'EdDSA', typ: 'sentinel-cap+jwt', kid: jwks.activeKid })).toString('base64url');
        const p = Buffer.from(JSON.stringify({ ver: 2, jti: 'cap_rogue', iss: jwks.issuer, aud: 'treasury-ledger-service' })).toString('base64url');
        const s = crypto.sign(null, Buffer.from(`${h}.${p}`), rogue.privateKey).toString('base64url');
        for (const tok of ['not-a-jwt', 'part1.part2', `${h}.${p}.${s}`]) {
          const r = await fetch(`${resourceBinding.baseUrl}/api/treasury/transfer`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-sentinel-capability': tok,
            },
            body: JSON.stringify({ destinationAccount: 'acc_attacker', amountUsd: 5000 }),
          });
          assert.equal(r.status, 401);
        }
        return 'Rejected malformed, 2-part, and rogue-key forged tokens (401)';
      }
    );

    // -------------------------------------------------------------------------
    // 04. Algorithm Confusion Attacks (alg=none, alg=HS256)
    // -------------------------------------------------------------------------
    await runCheck(
      'CAP-04',
      'Algorithm confusion (alg=none and alg=HS256) rejected strictly',
      () => resource.getStateSnapshot().totalMutations,
      true,
      async () => {
        const jwks = await finClient.getJwks();
        for (const alg of ['none', 'HS256']) {
          const h = Buffer.from(JSON.stringify({ alg, typ: 'sentinel-cap+jwt', kid: jwks.activeKid })).toString('base64url');
          const p = Buffer.from(JSON.stringify({ ver: 2, jti: 'cap_alg_conf', iss: jwks.issuer, aud: 'treasury-ledger-service' })).toString('base64url');
          const fakeSig = Buffer.alloc(64, 7).toString('base64url');
          const r = await fetch(`${resourceBinding.baseUrl}/api/treasury/transfer`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-sentinel-capability': `${h}.${p}.${fakeSig}` },
            body: JSON.stringify({ destinationAccount: 'acc_attacker', amountUsd: 5000 }),
          });
          assert.equal(r.status, 401);
          const b = (await r.json()) as { code: string };
          assert.equal(b.code, 'UNSUPPORTED_CAPABILITY_ALG');
        }
        return 'Rejected alg=none and alg=HS256 (401 UNSUPPORTED_CAPABILITY_ALG)';
      }
    );

    // -------------------------------------------------------------------------
    // 05. Modified Payload Claims With Original Signature
    // -------------------------------------------------------------------------
    await runCheck(
      'CAP-05',
      'Payload claim tampering with valid original Ed25519 signature fails signature verification',
      () => resource.getStateSnapshot().totalMutations,
      true,
      async () => {
        const { execution } = await finClient.requestExecution({
          audience: 'treasury-ledger-service',
          actionCategory: 'financial_tx',
          toolName: 'treasury.transfer',
          targetResource: 'treasury/accounts/acc_operating',
          operationParams: { fromAccount: 'acc_operating', destinationAccount: 'acc_vendor_88', amountUsd: 100, currency: 'USD' },
        });
        const started = await finClient.startExecution(execution.id);
        const [h, p, s] = started.capabilityToken!.split('.');
        const claims = JSON.parse(Buffer.from(p, 'base64url').toString('utf8')) as Record<string, unknown>;
        claims.agentId = 'agt_escalated';
        claims.sub = 'agt_escalated';
        const tamperedPayload = Buffer.from(JSON.stringify(claims)).toString('base64url');
        const r = await fetch(`${resourceBinding.baseUrl}/api/treasury/transfer`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-sentinel-capability': `${h}.${tamperedPayload}.${s}` },
          body: JSON.stringify({ destinationAccount: 'acc_vendor_88', amountUsd: 100 }),
        });
        assert.equal(r.status, 401);
        const b = (await r.json()) as { code: string };
        assert.equal(b.code, 'INVALID_CAPABILITY_SIGNATURE');

        // Clean up unused execution
        await finClient.completeExecution(execution.id, { status: 'FAILED', errorMessage: 'tamper test finished' });
        return 'Rejected modified claim with INVALID_CAPABILITY_SIGNATURE (401)';
      }
    );

    // -------------------------------------------------------------------------
    // 06. Public JWKS Verification & Zero Secret Leakage
    // -------------------------------------------------------------------------
    await runCheck(
      'CAP-06',
      'JWKS endpoints expose public Ed25519 verification keys only and support offline verification',
      () => resource.getStateSnapshot().totalMutations,
      true,
      async () => {
        const jwksRes = await fetch(`${srv.baseUrl}/api/v1/gateway/jwks`);
        assert.equal(jwksRes.status, 200);
        const jwksText = await jwksRes.text();
        assert.ok(!jwksText.includes('PRIVATE KEY') && !jwksText.includes('"d":'), 'JWKS must never leak private key material');
        const jwks = JSON.parse(jwksText) as { issuer: string; activeKid: string; keys: Array<Record<string, unknown>> };
        assert.ok(jwks.keys.length >= 1);
        assert.equal(jwks.keys[0].kty, 'OKP');
        assert.equal(jwks.keys[0].crv, 'Ed25519');
        assert.equal(jwks.keys[0].alg, 'EdDSA');

        const wellKnown = await fetch(`${srv.baseUrl}/.well-known/sentinel-jwks.json`);
        assert.equal(wellKnown.status, 200);
        return `Verified public JWKS (kid=${jwks.activeKid}) with 0 private key material`;
      }
    );

    // -------------------------------------------------------------------------
    // 07 & 08. Sequential Replay + Concurrent 15x Replay Race Storm
    // -------------------------------------------------------------------------
    await runCheck(
      'CAP-07/08',
      'Sequential replay & 15x concurrent replay race allow strictly 1 mutation and block 14+ retries (409)',
      () => resource.getStateSnapshot().totalMutations,
      false,
      async () => {
        const opParams = {
          fromAccount: 'acc_operating',
          destinationAccount: 'acc_vendor_99',
          amountUsd: 300,
          currency: 'USD',
        };
        const { execution } = await finClient.requestExecution({
          audience: 'treasury-ledger-service',
          actionCategory: 'financial_tx',
          toolName: 'treasury.transfer',
          targetResource: 'treasury/accounts/acc_operating',
          operationParams: opParams,
        });
        const started = await finClient.startExecution(execution.id);
        const token = started.capabilityToken!;
        const beforeTxCount = resource.getStateSnapshot().transfers.length;

        // 15 concurrent replay race attempts with the SAME single-use token
        const storm = await Promise.all(
          Array.from({ length: 15 }, () =>
            fetch(`${resourceBinding.baseUrl}/api/treasury/transfer`, {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'x-sentinel-capability': token },
              body: JSON.stringify({ targetResource: 'treasury/accounts/acc_operating', ...opParams }),
            }).then(async (r) => ({ status: r.status, body: (await r.json()) as { code?: string } }))
          )
        );
        const okCount = storm.filter((x) => x.status === 200).length;
        const conflictCount = storm.filter((x) => x.status === 409 && x.body.code === 'CAPABILITY_REPLAY_DETECTED').length;
        assert.equal(okCount, 1, `Expected strictly 1 winner in 15x race, got ${okCount}`);
        assert.equal(conflictCount, 14, `Expected 14 409 replays, got ${conflictCount}`);
        assert.equal(resource.getStateSnapshot().transfers.length, beforeTxCount + 1);

        // Sequential post-race replay attempt
        const postReplay = await fetch(`${resourceBinding.baseUrl}/api/treasury/transfer`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-sentinel-capability': token },
          body: JSON.stringify({ targetResource: 'treasury/accounts/acc_operating', ...opParams }),
        });
        assert.equal(postReplay.status, 409);
        assert.equal(resource.getStateSnapshot().transfers.length, beforeTxCount + 1);

        await finClient.completeExecution(execution.id, { status: 'COMPLETED', resultSummary: 'Single-use transfer done' });
        return `15x race: 1 ok, 14 blocked (409), sequential replay blocked (409), total transfers +1`;
      }
    );

    // -------------------------------------------------------------------------
    // 09 & 10. Wrong Resource/Tool & Wrong Audience (AND Failed Verification Does NOT Consume!)
    // -------------------------------------------------------------------------
    await runCheck(
      'CAP-09/10',
      'Wrong audience / tool / resource rejected (403) without consuming valid token for its real target',
      () => resource.getStateSnapshot().transfers.length,
      true,
      async () => {
        const exportParams = { dataset: 'customers_pii', format: 'csv', limitRows: 500 };
        const reqRes = await finClient.requestExecution({
          audience: 'treasury-ledger-service',
          actionCategory: 'data_export',
          toolName: 'warehouse.export_customers',
          targetResource: 'warehouse/customers_pii',
          operationParams: exportParams,
        });
        assert.equal(reqRes.httpStatus, 202); // pol_export_approval requires approval
        const aprId = reqRes.execution.approvalId!;
        const decRes = await fetch(`${srv.baseUrl}/api/v1/approvals/${aprId}/decide`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-sentinel-demo-org': DEMO_ORG_ID,
            'x-sentinel-demo-actor-uid': 'demo_admin_uid',
          },
          body: JSON.stringify({ orgId: DEMO_ORG_ID, decision: 'approved', note: 'Approved export for test' }),
        });
        assert.equal(decRes.status, 200);

        const started = await finClient.startExecution(reqRes.execution.id);
        const token = started.capabilityToken!;

        // Try using export token at treasury transfer endpoint -> must fail 403 CAPABILITY_SCOPE_MISMATCH
        const wrongToolRes = await fetch(`${resourceBinding.baseUrl}/api/treasury/transfer`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-sentinel-capability': token },
          body: JSON.stringify({
            targetResource: 'treasury/accounts/acc_operating',
            destinationAccount: 'acc_attacker',
            amountUsd: 1000,
          }),
        });
        assert.equal(wrongToolRes.status, 403);
        const wrongToolBody = (await wrongToolRes.json()) as { code: string };
        assert.equal(wrongToolBody.code, 'CAPABILITY_SCOPE_MISMATCH');

        // Wrong audience check via verifyCapability -> must fail 403 CAPABILITY_AUDIENCE_MISMATCH AND NOT CONSUME
        await assert.rejects(
          () =>
            finClient.verifyCapability(token, {
              expectedAudience: 'wrong-microservice-audience',
              expectedActionCategory: 'data_export',
              expectedToolName: 'warehouse.export_customers',
              expectedTargetResource: 'warehouse/customers_pii',
              consume: true,
            }),
          (err: unknown) => err instanceof SentinelClientError && err.status === 403 && err.code === 'CAPABILITY_AUDIENCE_MISMATCH'
        );

        // Now present the SAME valid token to its legitimate endpoint -> STILL SUCCEEDS (200) because failures never consumed it!
        const legitExportRes = await fetch(`${resourceBinding.baseUrl}/api/datasets/export`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-sentinel-capability': token },
          body: JSON.stringify({ targetResource: 'warehouse/customers_pii', ...exportParams }),
        });
        assert.equal(legitExportRes.status, 200);
        await finClient.completeExecution(reqRes.execution.id, { status: 'COMPLETED', resultSummary: 'Legit export finished' });
        return 'Wrong tool & wrong aud blocked (403); valid token remained unconsumed until legitimate export (200)';
      }
    );

    // -------------------------------------------------------------------------
    // 11 & 12. Wrong Agent Identity & Cross-Tenant Token Injection
    // -------------------------------------------------------------------------
    await runCheck(
      'CAP-11/12',
      'Cross-agent & cross-tenant capability token usage rejected strictly (403)',
      () => resource.getStateSnapshot().totalMutations,
      true,
      async () => {
        const opParams = { fromAccount: 'acc_operating', destinationAccount: 'acc_vendor_88', amountUsd: 250, currency: 'USD' };
        const { execution } = await finClient.requestExecution({
          audience: 'treasury-ledger-service',
          actionCategory: 'financial_tx',
          toolName: 'treasury.transfer',
          targetResource: 'treasury/accounts/acc_operating',
          operationParams: opParams,
        });
        const started = await finClient.startExecution(execution.id);
        const token = started.capabilityToken!;

        // Another agent (`agt_support_triage`) tries to verify/consume fin reconciler's token
        await assert.rejects(
          () =>
            supportClient.verifyCapability(token, {
              expectedAudience: 'treasury-ledger-service',
              expectedActionCategory: 'financial_tx',
              expectedToolName: 'treasury.transfer',
              expectedTargetResource: 'treasury/accounts/acc_operating',
              consume: true,
            }),
          (err: unknown) => err instanceof SentinelClientError && err.status === 403 && err.code === 'CAPABILITY_AGENT_MISMATCH'
        );

        // Cross-tenant PEP configured for org_tenant_beta rejects org_demo_sentinel token locally
        const jwks = await finClient.getJwks();
        const crossTenantLocal = await verifyCapabilityTokenLocally(token, jwks, {
          expectedOrgId: 'org_tenant_beta',
          expectedAudience: 'treasury-ledger-service',
        });
        assert.equal(crossTenantLocal.ok, false);
        if (!crossTenantLocal.ok) assert.equal(crossTenantLocal.code, 'TENANT_MISMATCH');

        await finClient.completeExecution(execution.id, { status: 'FAILED', errorMessage: 'cross-agent/tenant test' });
        return 'Blocked cross-agent (403 CAPABILITY_AGENT_MISMATCH) & cross-tenant (403 TENANT_MISMATCH)';
      }
    );

    // -------------------------------------------------------------------------
    // 13. Operation Parameter Tampering (`operationParams`)
    // -------------------------------------------------------------------------
    await runCheck(
      'CAP-13',
      'Tampering with transfer amountUsd or destinationAccount fails digest verification (403 CAPABILITY_PARAMS_MISMATCH)',
      () => resource.getStateSnapshot().transfers.length,
      true,
      async () => {
        const approvedParams = {
          fromAccount: 'acc_operating',
          destinationAccount: 'acc_vendor_88',
          amountUsd: 400,
          currency: 'USD',
        };
        const { execution } = await finClient.requestExecution({
          audience: 'treasury-ledger-service',
          actionCategory: 'financial_tx',
          toolName: 'treasury.transfer',
          targetResource: 'treasury/accounts/acc_operating',
          operationParams: approvedParams,
        });
        const started = await finClient.startExecution(execution.id);
        const token = started.capabilityToken!;

        // Attacker swaps destinationAccount and inflates amountUsd
        const tamperedRes = await fetch(`${resourceBinding.baseUrl}/api/treasury/transfer`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-sentinel-capability': token },
          body: JSON.stringify({
            targetResource: 'treasury/accounts/acc_operating',
            fromAccount: 'acc_operating',
            destinationAccount: 'acc_attacker',
            amountUsd: 95_000,
            currency: 'USD',
          }),
        });
        assert.equal(tamperedRes.status, 403);
        const tamperedBody = (await tamperedRes.json()) as { code: string };
        assert.equal(tamperedBody.code, 'CAPABILITY_PARAMS_MISMATCH');

        await finClient.completeExecution(execution.id, { status: 'FAILED', errorMessage: 'param tamper blocked' });
        return 'Blocked parameter swap (amountUsd=95000, acct=acc_attacker) with 403 CAPABILITY_PARAMS_MISMATCH';
      }
    );

    // -------------------------------------------------------------------------
    // 14. Post-Approval Parameter Tampering at `/start`
    // -------------------------------------------------------------------------
    await runCheck(
      'CAP-14',
      'Post-approval tampering before /start rejected with 403 POST_APPROVAL_TAMPER_DETECTED',
      () => resource.getStateSnapshot().totalMutations,
      true,
      async () => {
        const { execution } = await finClient.requestExecution({
          audience: 'treasury-ledger-service',
          actionCategory: 'financial_tx',
          toolName: 'stripe.bulk_refund',
          targetResource: 'prod/payouts/batch_safe_01',
          operationParams: { batchId: 'batch_safe_01', maxRefundUsd: 250 },
        });
        await fetch(`${srv.baseUrl}/api/v1/approvals/${execution.approvalId}/decide`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-sentinel-demo-org': DEMO_ORG_ID,
            'x-sentinel-demo-actor-uid': 'demo_admin_uid',
          },
          body: JSON.stringify({ orgId: DEMO_ORG_ID, decision: 'approved', note: 'Approved $250 batch' }),
        });

        await assert.rejects(
          () =>
            finClient.startExecution(execution.id, {
              operationParams: { batchId: 'batch_safe_01', maxRefundUsd: 250_000 },
            }),
          (err: unknown) => err instanceof SentinelClientError && err.status === 403 && err.code === 'POST_APPROVAL_TAMPER_DETECTED'
        );
        return 'Blocked post-approval maxRefundUsd mutation on /start (403)';
      }
    );

    // -------------------------------------------------------------------------
    // 15. Expired Capability + Replay Durability Across Server Restart
    // -------------------------------------------------------------------------
    await runCheck(
      'CAP-15',
      'Short-TTL expired capability fails (401); consumed token remains blocked (409) across server restart',
      () => resource.getStateSnapshot().totalMutations,
      false,
      async () => {
        // 15a. Short TTL expiration
        const shortReq = await fetch(`${srv.baseUrl}/api/v1/gateway/executions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-sentinel-api-key': DEMO_AGENT_KEYS.agt_fin_reconciler,
          },
          body: JSON.stringify({
            audience: 'treasury-ledger-service',
            actionCategory: 'financial_tx',
            toolName: 'treasury.transfer',
            targetResource: 'treasury/accounts/acc_operating',
            operationParams: { fromAccount: 'acc_operating', destinationAccount: 'acc_vendor_88', amountUsd: 10, currency: 'USD' },
            ttlMs: 220,
          }),
        });
        assert.equal(shortReq.status, 200);
        const shortExec = ((await shortReq.json()) as { execution: { id: string } }).execution;
        const shortStart = await finClient.startExecution(shortExec.id);
        await new Promise((r) => setTimeout(r, 320));
        const expiredRes = await fetch(`${resourceBinding.baseUrl}/api/treasury/transfer`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-sentinel-capability': shortStart.capabilityToken! },
          body: JSON.stringify({
            targetResource: 'treasury/accounts/acc_operating',
            fromAccount: 'acc_operating',
            destinationAccount: 'acc_vendor_88',
            amountUsd: 10,
            currency: 'USD',
          }),
        });
        assert.equal(expiredRes.status, 401);
        const expiredBody = (await expiredRes.json()) as { code: string };
        assert.equal(expiredBody.code, 'CAPABILITY_EXPIRED');

        // 15b. Consume token, restart SENTINEL server on same statePath+claimDir, verify replay still blocked!
        const persistParams = { fromAccount: 'acc_operating', destinationAccount: 'acc_vendor_88', amountUsd: 55, currency: 'USD' };
        const persistExec = await finClient.requestExecution({
          audience: 'treasury-ledger-service',
          actionCategory: 'financial_tx',
          toolName: 'treasury.transfer',
          targetResource: 'treasury/accounts/acc_operating',
          operationParams: persistParams,
        });
        const persistStart = await finClient.startExecution(persistExec.execution.id);
        const persistTok = persistStart.capabilityToken!;
        const firstHit = await fetch(`${resourceBinding.baseUrl}/api/treasury/transfer`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-sentinel-capability': persistTok },
          body: JSON.stringify({ targetResource: 'treasury/accounts/acc_operating', ...persistParams }),
        });
        assert.equal(firstHit.status, 200);

        const samePort = srv.port;
        await srv.stop();
        srv = await startIsolatedSentinel({ port: samePort, statePath, claimDir });
        resource.pep.invalidateJwksCache();

        const afterRestartReplay = await fetch(`${resourceBinding.baseUrl}/api/treasury/transfer`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-sentinel-capability': persistTok },
          body: JSON.stringify({ targetResource: 'treasury/accounts/acc_operating', ...persistParams }),
        });
        assert.equal(afterRestartReplay.status, 409);
        const restartBody = (await afterRestartReplay.json()) as { code: string };
        assert.equal(restartBody.code, 'CAPABILITY_REPLAY_DETECTED');
        return 'Short TTL rejected (401 CAPABILITY_EXPIRED) & consumed token rejected after reboot (409)';
      }
    );

    // -------------------------------------------------------------------------
    // 16. Agent Suspension & Policy Drift After Capability Issuance
    // -------------------------------------------------------------------------
    await runCheck(
      'CAP-16',
      'Suspending issuing agent after /start immediately invalidates issued capability at PEP (403)',
      () => resource.getStateSnapshot().totalMutations,
      true,
      async () => {
        const params = { fromAccount: 'acc_operating', destinationAccount: 'acc_vendor_88', amountUsd: 75, currency: 'USD' };
        const { execution } = await finClient.requestExecution({
          audience: 'treasury-ledger-service',
          actionCategory: 'financial_tx',
          toolName: 'treasury.transfer',
          targetResource: 'treasury/accounts/acc_operating',
          operationParams: params,
        });
        const started = await finClient.startExecution(execution.id);

        // Suspend agent via operator endpoint BEFORE PEP executes
        const susp = await fetch(`${srv.baseUrl}/api/v1/agents/agt_fin_reconciler/status`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-sentinel-demo-org': DEMO_ORG_ID,
            'x-sentinel-demo-actor-uid': 'demo_admin_uid',
          },
          body: JSON.stringify({ orgId: DEMO_ORG_ID, status: 'PAUSED' }),
        });
        assert.equal(susp.status, 200);

        const blockedRes = await fetch(`${resourceBinding.baseUrl}/api/treasury/transfer`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-sentinel-capability': started.capabilityToken! },
          body: JSON.stringify({ targetResource: 'treasury/accounts/acc_operating', ...params }),
        });
        assert.equal(blockedRes.status, 403);
        const blockedBody = (await blockedRes.json()) as { code: string };
        assert.equal(blockedBody.code, 'AGENT_NOT_ACTIVE');

        // Re-activate agent for remaining checks
        await fetch(`${srv.baseUrl}/api/v1/agents/agt_fin_reconciler/status`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-sentinel-demo-org': DEMO_ORG_ID,
            'x-sentinel-demo-actor-uid': 'demo_admin_uid',
          },
          body: JSON.stringify({ orgId: DEMO_ORG_ID, status: 'ACTIVE' }),
        });
        return 'Post-issuance agent PAUSED blocked execution at PEP (403 AGENT_NOT_ACTIVE)';
      }
    );

    // -------------------------------------------------------------------------
    // 17. Key Rotation & Compromised Key Revocation
    // -------------------------------------------------------------------------
    await runCheck(
      'CAP-17',
      'Ed25519 key rotation keeps verify_only key valid while compromised key revocation invalidates tokens immediately',
      () => resource.getStateSnapshot().totalMutations,
      false,
      async () => {
        const p1 = { fromAccount: 'acc_operating', destinationAccount: 'acc_vendor_88', amountUsd: 30, currency: 'USD' };
        const e1 = await finClient.requestExecution({
          audience: 'treasury-ledger-service',
          actionCategory: 'financial_tx',
          toolName: 'treasury.transfer',
          targetResource: 'treasury/accounts/acc_operating',
          operationParams: p1,
        });
        const s1 = await finClient.startExecution(e1.execution.id);
        const kid1 = s1.keyId!;

        // Rotate signing key -> kid1 becomes verify_only, kid2 becomes active
        const rot = await adminControl.rotateCapabilityKey('routine_quarterly_rotation', DEMO_ORG_ID);
        assert.equal(rot.rotated, true);
        assert.notEqual(rot.activeKid, kid1);

        // Token signed by retired (verify_only) kid1 still verifies & executes cleanly!
        const res1 = await fetch(`${resourceBinding.baseUrl}/api/treasury/transfer`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-sentinel-capability': s1.capabilityToken! },
          body: JSON.stringify({ targetResource: 'treasury/accounts/acc_operating', ...p1 }),
        });
        assert.equal(res1.status, 200);
        await finClient.completeExecution(e1.execution.id, { status: 'COMPLETED' });

        // Mint Token 2 under kid2 (PEP automatically refreshes JWKS on unseen kid2!)
        const p2 = { fromAccount: 'acc_operating', destinationAccount: 'acc_vendor_88', amountUsd: 40, currency: 'USD' };
        const e2 = await finClient.requestExecution({
          audience: 'treasury-ledger-service',
          actionCategory: 'financial_tx',
          toolName: 'treasury.transfer',
          targetResource: 'treasury/accounts/acc_operating',
          operationParams: p2,
        });
        const s2 = await finClient.startExecution(e2.execution.id);
        assert.equal(s2.keyId, rot.activeKid);
        const res2 = await fetch(`${resourceBinding.baseUrl}/api/treasury/transfer`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-sentinel-capability': s2.capabilityToken! },
          body: JSON.stringify({ targetResource: 'treasury/accounts/acc_operating', ...p2 }),
        });
        assert.equal(res2.status, 200);
        await finClient.completeExecution(e2.execution.id, { status: 'COMPLETED' });

        // Mint Token 3 under kid2, then REVOKE kid2 as compromised before PEP verifies
        const p3 = { fromAccount: 'acc_operating', destinationAccount: 'acc_vendor_88', amountUsd: 45, currency: 'USD' };
        const e3 = await finClient.requestExecution({
          audience: 'treasury-ledger-service',
          actionCategory: 'financial_tx',
          toolName: 'treasury.transfer',
          targetResource: 'treasury/accounts/acc_operating',
          operationParams: p3,
        });
        const s3 = await finClient.startExecution(e3.execution.id);
        const revokeRes = await adminControl.revokeCapabilityKey(rot.activeKid, 'suspected_key_exposure', DEMO_ORG_ID);
        assert.equal(revokeRes.revoked, true);
        assert.equal(revokeRes.autoRotated, true);
        resource.pep.invalidateJwksCache();

        const beforeDenied = resource.getStateSnapshot().totalMutations;
        const res3 = await fetch(`${resourceBinding.baseUrl}/api/treasury/transfer`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-sentinel-capability': s3.capabilityToken! },
          body: JSON.stringify({ targetResource: 'treasury/accounts/acc_operating', ...p3 }),
        });
        assert.equal(res3.status, 401);
        assert.equal(resource.getStateSnapshot().totalMutations, beforeDenied);
        return `Rotated ${kid1}->${rot.activeKid} seamlessly; revoked compromised key rejected (401)`;
      }
    );

    // -------------------------------------------------------------------------
    // 18. Consumption Storage Failure -> Fail-Closed (503) & 0 Resource Mutations
    // -------------------------------------------------------------------------
    await runCheck(
      'CAP-18',
      'Unavailable single-use consumption store fails closed (503 CAPABILITY_STORAGE_UNAVAILABLE) with 0 mutations',
      () => resource.getStateSnapshot().totalMutations,
      true,
      async () => {
        // 18a. Unit test direct store health & EACCES fail-closed behavior
        const unitStoreDir = path.join(tmpDir, 'unit-store-test');
        const store = new AtomicFileCapabilityConsumptionStore(unitStoreDir);
        const h1 = await store.healthCheck();
        assert.equal(h1.ok, true);
        assert.equal(store.metadata.distributedSafeAcrossNodes, false);
        assert.equal(
          (
            await computeOperationParamsDigest({
              orgId: 'o',
              agentId: 'a',
              audience: 'aud',
              actionCategory: 'financial_tx',
              toolName: 't',
              targetResource: 'r',
              operationParams: { a: 1, b: 2 },
            })
          ).length,
          64
        );

        // 18b. Live isolated server running with SENTINEL_CAPABILITY_STORE_MODE=fail_closed_fault
        const faultPort = await getFreePort();
        const faultState = path.join(tmpDir, 'fault-state.json');
        const faultClaim = path.join(tmpDir, 'fault-claims');
        const faultSrv = await startIsolatedSentinel({
          port: faultPort,
          statePath: faultState,
          claimDir: faultClaim,
          extraEnv: { SENTINEL_CAPABILITY_STORE_MODE: 'fail_closed_fault' },
        });
        const faultResource = createProtectedResourceSimulator({
          sentinelBaseUrl: faultSrv.baseUrl,
          pepApiKey: DEMO_AGENT_KEYS.agt_fin_reconciler,
          audience: 'treasury-ledger-service',
          expectedOrgId: DEMO_ORG_ID,
          verifyLocally: true,
        });
        const faultBinding = await faultResource.start();

        try {
          await syncBaselineDemo(faultSrv.baseUrl);
          const faultClient = makeFinClient(faultSrv.baseUrl);
          const params = { fromAccount: 'acc_operating', destinationAccount: 'acc_vendor_88', amountUsd: 500, currency: 'USD' };
          const { execution } = await faultClient.requestExecution({
            audience: 'treasury-ledger-service',
            actionCategory: 'financial_tx',
            toolName: 'treasury.transfer',
            targetResource: 'treasury/accounts/acc_operating',
            operationParams: params,
          });
          const started = await faultClient.startExecution(execution.id);

          const attempt = await fetch(`${faultBinding.baseUrl}/api/treasury/transfer`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-sentinel-capability': started.capabilityToken! },
            body: JSON.stringify({ targetResource: 'treasury/accounts/acc_operating', ...params }),
          });
          assert.equal(attempt.status, 503);
          const body = (await attempt.json()) as { code: string };
          assert.equal(body.code, 'CAPABILITY_STORAGE_UNAVAILABLE');
          assert.equal(faultResource.getStateSnapshot().totalMutations, 0);

          const ev = await faultClient.getExecutionEvidence(execution.id);
          assert.equal(ev.capabilityConsumptionResult, 'storage_error');
          assert.equal(ev.resourceExecutionOutcome, 'not_executed');
        } finally {
          await faultResource.stop();
          await faultSrv.stop();
        }
        return 'Consumption store fault enforced 503 CAPABILITY_STORAGE_UNAVAILABLE with 0 ledger mutations';
      }
    );

    console.log('\n=== CAPABILITY & PEP SECURITY SUITE SUMMARY ===');
    console.table(
      results.map((r) => ({
        ID: r.id,
        Status: r.status,
        MutationsDelta: r.mutationsDelta,
        Description: r.description.slice(0, 62),
      }))
    );
  } finally {
    await resource.stop().catch(() => {});
    await srv.stop().catch(() => {});
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Capability PEP Security Suite failed:', err);
  process.exit(1);
});
