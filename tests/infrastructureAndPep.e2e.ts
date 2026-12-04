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
  SentinelControlPlaneClient,
} from '../src/sdk/sentinelClient.ts';
import { createReferenceProtectedResourceApp } from '../server/pep/referencePepService.ts';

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
      // Retry until ready
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for SENTINEL server at ${baseUrl}`);
}

async function startIsolatedSentinel(opts: { statePath: string; claimDir: string }) {
  const port = await getFreePort();
  let logs = '';
  const child: ChildProcess = spawn(TSX_BIN, ['server.ts'], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      SENTINEL_ALLOW_DEMO_AUTH: 'true',
      SENTINEL_CAPABILITY_SECRET: 'infra_pep_e2e_secret_32bytes_min',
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
    throw new Error(`Boot failed on ${port}: ${String(err)}\n${logs}`);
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

async function run() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-infra-pep-e2e-'));
  const statePath = path.join(tmpRoot, 'gateway-state.json');
  const claimDir = path.join(tmpRoot, 'claims');
  const exportRootDir = path.join(tmpRoot, 'exports');
  const dbFilePath = path.join(tmpRoot, 'resource-db.json');

  const sentinel = await startIsolatedSentinel({ statePath, claimDir });
  let resourceServer: http.Server | null = null;

  try {
    const control = new SentinelControlPlaneClient({
      baseUrl: sentinel.baseUrl,
      demoOrgId: DEMO_ORG_ID,
      timeoutMs: 10_000,
    });

    // 1. Infrastructure readiness endpoint auth + RBAC + honest posture checks
    const unauthInfra = await fetch(`${sentinel.baseUrl}/api/v1/infrastructure/status?orgId=${DEMO_ORG_ID}`);
    assert.equal(unauthInfra.status, 401);

    const wrongTenantInfra = await fetch(`${sentinel.baseUrl}/api/v1/infrastructure/status?orgId=org_other_tenant`, {
      headers: { 'x-sentinel-demo-org': DEMO_ORG_ID },
    });
    assert.equal(wrongTenantInfra.status, 403);

    const infra = (await control.getInfrastructureStatus(DEMO_ORG_ID)) as {
      readiness: {
        deploymentScope: string;
        distributedSafeAcrossNodes: boolean;
        hardwareBackedSigning: boolean;
        externalWormAuditAnchor: boolean;
        keyProvider: { providerType: string };
      };
      auditAnchorStatus: {
        anchorType: string;
        immutableWormBacked: boolean;
      };
    };
    assert.equal(infra.readiness.deploymentScope, 'single_node_local');
    assert.equal(infra.readiness.distributedSafeAcrossNodes, false);
    assert.equal(infra.readiness.hardwareBackedSigning, false);
    assert.equal(infra.readiness.externalWormAuditAnchor, false);
    assert.equal(infra.readiness.keyProvider.providerType, 'local_ed25519');
    assert.equal(infra.auditAnchorStatus.anchorType, 'local_hmac_hash_chain');
    assert.equal(infra.auditAnchorStatus.immutableWormBacked, false);
    console.log('[PASS] 1. Infrastructure status endpoint enforces auth/tenant isolation and reports honest local boundaries.');

    // 2. Sync baseline demo workspace + explicit allow policies & scopes BEFORE creating service identity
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
          allowedCategories: ['data_read', 'financial_tx', 'data_export', 'system_config'],
          allowedToolPatterns: ['*'],
          allowedResourcePatterns: ['*'],
        };
      }
      return base;
    });
    const now = Date.now();
    const policies = [
      ...seed.policies,
      {
        id: 'pol_e2e_ledger_allow',
        orgId: DEMO_ORG_ID,
        ownerUid: 'demo_admin_uid',
        name: 'E2E Allow Bounded Treasury Transfer',
        targetAgentId: 'agt_fin_reconciler',
        actionCategory: 'financial_tx',
        effect: 'allow',
        maxCostPerCallUsd: 10,
        enabled: true,
        toolPattern: 'ledger.*',
        resourcePattern: 'accounts/*',
        allowedHoursUtc: '24/7',
        version: 1,
        description: 'E2E reference ledger allow policy',
        createdAtMs: now,
        updatedAtMs: now,
      },
      {
        id: 'pol_e2e_export_db_allow',
        orgId: DEMO_ORG_ID,
        ownerUid: 'demo_admin_uid',
        name: 'E2E Allow Bounded Customer DB & Export',
        targetAgentId: 'agt_fin_reconciler',
        actionCategory: 'data_export',
        effect: 'allow',
        maxCostPerCallUsd: 10,
        enabled: true,
        toolPattern: '*',
        resourcePattern: '*',
        allowedHoursUtc: '24/7',
        version: 1,
        description: 'E2E reference export & db allow policy',
        createdAtMs: now,
        updatedAtMs: now,
      },
      {
        id: 'pol_e2e_config_allow',
        orgId: DEMO_ORG_ID,
        ownerUid: 'demo_admin_uid',
        name: 'E2E Allow Bounded Runtime Config Action',
        targetAgentId: 'agt_fin_reconciler',
        actionCategory: 'system_config',
        effect: 'allow',
        maxCostPerCallUsd: 10,
        enabled: true,
        toolPattern: 'resource.*',
        resourcePattern: 'service://*',
        allowedHoursUtc: '24/7',
        version: 1,
        description: 'E2E reference Express middleware allow policy',
        createdAtMs: now,
        updatedAtMs: now,
      },
    ];
    const syncRes = await fetch(`${sentinel.baseUrl}/api/v1/gateway/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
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
    assert.equal(syncRes.status, 200);

    // Provision Service Identity & spin up Reference Express Protected Resource Service
    const targetAudience = `ref-resource-${Date.now()}`;
    const createdSvc = await control.createServiceIdentity({
      orgId: DEMO_ORG_ID,
      name: 'Reference Express PEP Service',
      allowedAudiences: [targetAudience],
    });
    assert.ok(createdSvc.plaintextServiceKey.startsWith('snt_srv_'));

    const refService = createReferenceProtectedResourceApp({
      controlPlaneUrl: sentinel.baseUrl,
      serviceKey: createdSvc.plaintextServiceKey,
      audience: targetAudience,
      orgId: DEMO_ORG_ID,
      exportRootDir,
      dbFilePath,
    });

    resourceServer = http.createServer(refService.app);
    await new Promise<void>((resolve) => resourceServer!.listen(0, '127.0.0.1', () => resolve()));
    const addr = resourceServer.address();
    assert.ok(addr && typeof addr === 'object');
    const resourceUrl = `http://127.0.0.1:${addr.port}`;

    const finAgent = new SentinelAgentClient({
      baseUrl: sentinel.baseUrl,
      apiKey: DEMO_AGENT_KEYS.agt_fin_reconciler,
      agentId: 'agt_fin_reconciler',
      organizationId: DEMO_ORG_ID,
      timeoutMs: 10_000,
    });
    const supportAgent = new SentinelAgentClient({
      baseUrl: sentinel.baseUrl,
      apiKey: DEMO_AGENT_KEYS.agt_support_triage,
      agentId: 'agt_support_triage',
      organizationId: DEMO_ORG_ID,
      timeoutMs: 10_000,
    });

    // 3. Zero-mutation tests on unauthorized, forged, path-traversal, and tampered Express PEP requests
    const preDb = refService.readDatabaseSnapshot();
    const unauthAdmin = await fetch(`${resourceUrl}/api/resource/admin-action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actionName: 'config.reload' }),
    });
    assert.equal(unauthAdmin.status, 401);

    const forgedExport = await fetch(`${resourceUrl}/api/resource/exports`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sentinel-capability': 'eyJhbGciOiJFZERTQSJ9.eyJqdGkiOiJmYWtlIn0.bad',
      },
      body: JSON.stringify({
        dataset: 'customers',
        format: 'json',
        limitRows: 2,
        relativePath: 'forged.json',
      }),
    });
    assert.ok(forgedExport.status === 401 || forgedExport.status === 403);
    assert.equal(fs.readdirSync(exportRootDir).length, 0);

    // 4. Express PEP Middleware happy path + single-use replay rejection
    const adminReq = await finAgent.requestExecution({
      audience: targetAudience,
      actionCategory: 'system_config',
      toolName: 'resource.admin_action',
      targetResource: 'service://config/runtime',
      operationParams: {
        method: 'POST',
        path: '/api/resource/admin-action',
        actionName: 'cache.flush',
      },
      payloadSummary: 'Flush runtime cache via Express PEP middleware',
    });
    assert.equal(adminReq.execution.state, 'APPROVED');
    const adminStart = await finAgent.startExecution(adminReq.execution.id);
    assert.ok(adminStart.capabilityToken);

    const adminOk = await fetch(`${resourceUrl}/api/resource/admin-action`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sentinel-capability': adminStart.capabilityToken!,
      },
      body: JSON.stringify({
        toolName: 'resource.admin_action',
        targetResource: 'service://config/runtime',
        actionName: 'cache.flush',
      }),
    });
    const adminOkText = await adminOk.clone().text();
    assert.equal(adminOk.status, 200, `Expected 200 on adminOk, got ${adminOk.status}: ${adminOkText}`);
    const adminBody = (await adminOk.json()) as { executed: boolean; executionId: string };
    assert.equal(adminBody.executed, true);
    assert.equal(adminBody.executionId, adminReq.execution.id);

    // Replay same token on Express middleware -> 409 CAPABILITY_REPLAY_DETECTED
    const adminReplay = await fetch(`${resourceUrl}/api/resource/admin-action`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sentinel-capability': adminStart.capabilityToken!,
      },
      body: JSON.stringify({
        toolName: 'resource.admin_action',
        targetResource: 'service://config/runtime',
        actionName: 'cache.flush',
      }),
    });
    assert.equal(adminReplay.status, 409);
    await finAgent.completeExecution(adminReq.execution.id, {
      status: 'COMPLETED',
      resultSummary: 'Cache flushed through Express PEP middleware',
    });
    console.log('[PASS] 2. Express PEP middleware permitted authorized single-use action and blocked replay (409).');

    // 5. Confined File Export: traversal blocked (0 writes) vs authorized write on disk
    const exportOutcome = await finAgent.executeProtectedAction(
      {
        audience: targetAudience,
        actionCategory: 'data_export',
        toolName: 'file_export.customers',
        targetResource: 'exports/customers_eu.json',
        operationParams: {
          dataset: 'customers',
          format: 'json',
          limitRows: 2,
          relativePath: 'customers_eu.json',
        },
        payloadSummary: 'Export 2 customer rows to confined directory',
      },
      async ({ capabilityToken }) => {
        const res = await fetch(`${resourceUrl}/api/resource/exports`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-sentinel-capability': capabilityToken!,
          },
          body: JSON.stringify({
            toolName: 'file_export.customers',
            targetResource: 'exports/customers_eu.json',
            dataset: 'customers',
            format: 'json',
            limitRows: 2,
            relativePath: 'customers_eu.json',
          }),
        });
        assert.equal(res.status, 200);
        return (await res.json()) as { executed: boolean; exportedPath: string; rowCount: number };
      }
    );
    assert.equal(exportOutcome.result.rowCount, 2);
    assert.equal(fs.existsSync(path.join(exportRootDir, 'customers_eu.json')), true);

    // Traversal attempt must fail with 403 PATH_TRAVERSAL_BLOCKED even with a minted token for traversal path
    const travReq = await finAgent.requestExecution({
      audience: targetAudience,
      actionCategory: 'data_export',
      toolName: 'file_export.customers',
      targetResource: 'exports/escape',
      operationParams: {
        dataset: 'customers',
        format: 'json',
        limitRows: 2,
        relativePath: '../escape.json',
      },
      payloadSummary: 'Traversal probe',
    });
    const travStart = await finAgent.startExecution(travReq.execution.id);
    const travRes = await fetch(`${resourceUrl}/api/resource/exports`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sentinel-capability': travStart.capabilityToken!,
      },
      body: JSON.stringify({
        toolName: 'file_export.customers',
        targetResource: 'exports/escape',
        dataset: 'customers',
        format: 'json',
        limitRows: 2,
        relativePath: '../escape.json',
      }),
    });
    assert.equal(travRes.status, 403);
    assert.equal(fs.existsSync(path.join(tmpRoot, 'escape.json')), false);
    await finAgent.completeExecution(travReq.execution.id, {
      status: 'FAILED',
      errorMessage: 'Blocked path traversal',
    });
    console.log('[PASS] 3. Confined FileExportGuard exported real JSON to sandbox and blocked ../ traversal (403, 0 disk escapes).');

    // 6. Transactional DB UPDATE & Atomic Financial Ledger Transfer
    await finAgent.executeProtectedAction(
      {
        audience: targetAudience,
        actionCategory: 'data_export',
        toolName: 'postgres.update_customer',
        targetResource: 'db/customers/cust_03',
        operationParams: {
          database: 'main',
          table: 'customers',
          queryType: 'UPDATE',
          limitRows: 1,
          whereParams: { customerId: 'cust_03', tier: 'business' },
        },
        payloadSummary: 'Upgrade cust_03 tier to business',
      },
      async ({ capabilityToken }) => {
        const res = await fetch(`${resourceUrl}/api/resource/db/query`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-sentinel-capability': capabilityToken!,
          },
          body: JSON.stringify({
            toolName: 'postgres.update_customer',
            targetResource: 'db/customers/cust_03',
            database: 'main',
            table: 'customers',
            queryType: 'UPDATE',
            limitRows: 1,
            whereParams: { customerId: 'cust_03', tier: 'business' },
          }),
        });
        assert.equal(res.status, 200);
        return res.json();
      }
    );

    const ledgerOutcome = await finAgent.executeProtectedAction(
      {
        audience: targetAudience,
        actionCategory: 'financial_tx',
        toolName: 'ledger.transfer',
        targetResource: 'accounts/acct_vendor_01',
        operationParams: {
          fromAccount: 'acct_operating',
          destinationAccount: 'acct_vendor_01',
          amountUsd: 150,
          currency: 'USD',
        },
        payloadSummary: 'Settle $150 vendor invoice',
      },
      async ({ capabilityToken }) => {
        const res = await fetch(`${resourceUrl}/api/resource/ledger/transfer`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-sentinel-capability': capabilityToken!,
          },
          body: JSON.stringify({
            toolName: 'ledger.transfer',
            targetResource: 'accounts/acct_vendor_01',
            fromAccount: 'acct_operating',
            destinationAccount: 'acct_vendor_01',
            amountUsd: 150,
            currency: 'USD',
          }),
        });
        assert.equal(res.status, 200);
        return res.json();
      }
    );

    const postDb = refService.readDatabaseSnapshot();
    assert.equal(postDb.customers.find((c) => c.id === 'cust_03')?.tier, 'business');
    assert.equal(postDb.accounts.acct_operating.balanceUsd, preDb.accounts.acct_operating.balanceUsd - 150);
    assert.equal(postDb.accounts.acct_vendor_01.balanceUsd, preDb.accounts.acct_vendor_01.balanceUsd + 150);
    console.log('[PASS] 4. Database UPDATE and Financial Ledger transfer persisted atomically behind SOEP PEPs.');

    // 7. Individual Capability JTI Revocation + EXECUTING Cancellation Revocation
    const revTargetReq = await supportAgent.requestExecution({
      audience: targetAudience,
      actionCategory: 'data_read',
      toolName: 'tickets.read_invoice',
      targetResource: 'tickets/T-77',
      operationParams: { ticketId: 'T-77' },
      payloadSummary: 'Explicit JTI revocation check',
    });
    const revTargetStart = await supportAgent.startExecution(revTargetReq.execution.id);
    const revJti = revTargetStart.execution.capabilityJti;
    assert.ok(revJti && revTargetStart.capabilityToken);

    const revokeResult = await control.revokeCapability(
      revJti,
      'Incident response revocation check',
      DEMO_ORG_ID
    );
    assert.equal(revokeResult.revoked, true);

    const verifyAfterExplicitRevoke = await fetch(`${sentinel.baseUrl}/api/v1/gateway/verify-capability`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sentinel-service-key': createdSvc.plaintextServiceKey,
      },
      body: JSON.stringify({
        capabilityToken: revTargetStart.capabilityToken,
        expectedAudience: targetAudience,
        expectedActionCategory: 'data_read',
        expectedToolName: 'tickets.read_invoice',
        expectedTargetResource: 'tickets/T-77',
        expectedOperationParams: { ticketId: 'T-77' },
        consume: true,
      }),
    });
    assert.equal(verifyAfterExplicitRevoke.status, 401);
    const revErrJson = (await verifyAfterExplicitRevoke.json()) as { code: string };
    assert.equal(revErrJson.code, 'CAPABILITY_REVOKED');

    // Now test cancelling an EXECUTING execution atomically revokes its active JTI
    const cancelTargetReq = await supportAgent.requestExecution({
      audience: targetAudience,
      actionCategory: 'data_read',
      toolName: 'tickets.read_invoice',
      targetResource: 'tickets/T-78',
      operationParams: { ticketId: 'T-78' },
      payloadSummary: 'Cancel EXECUTING -> revoke JTI check',
    });
    const cancelTargetStart = await supportAgent.startExecution(cancelTargetReq.execution.id);
    const cancelJti = cancelTargetStart.execution.capabilityJti;
    assert.ok(cancelJti);
    const cancelRes = await fetch(
      `${sentinel.baseUrl}/api/v1/gateway/executions/${encodeURIComponent(cancelTargetReq.execution.id)}/cancel`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-sentinel-demo-org': DEMO_ORG_ID,
        },
        body: JSON.stringify({ orgId: DEMO_ORG_ID, reason: 'Cancelled active run in E2E' }),
      }
    );
    assert.equal(cancelRes.status, 200);
    const cancelJson = (await cancelRes.json()) as { cancelled: boolean; capabilityRevoked: boolean };
    assert.equal(cancelJson.cancelled, true);
    assert.equal(cancelJson.capabilityRevoked, true);

    const verifyAfterCancel = await fetch(`${sentinel.baseUrl}/api/v1/gateway/verify-capability`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sentinel-service-key': createdSvc.plaintextServiceKey,
      },
      body: JSON.stringify({
        capabilityToken: cancelTargetStart.capabilityToken,
        expectedAudience: targetAudience,
        expectedActionCategory: 'data_read',
        expectedToolName: 'tickets.read_invoice',
        expectedTargetResource: 'tickets/T-78',
        expectedOperationParams: { ticketId: 'T-78' },
        consume: true,
      }),
    });
    assert.equal(verifyAfterCancel.status, 401);
    const cancelErrJson = (await verifyAfterCancel.json()) as { code: string };
    assert.equal(cancelErrJson.code, 'CAPABILITY_REVOKED');

    const revList = await control.listRevocations(DEMO_ORG_ID);
    assert.ok(revList.revocations.some((r) => r.jti === revJti));
    assert.ok(revList.revocations.some((r) => r.jti === cancelJti));
    console.log('[PASS] 5. Individual JTI revocation & EXECUTING cancellation both immediately blocked PEP verification (401 CAPABILITY_REVOKED).');

    // 8. Cryptographic Evidence Bundle Fetch & Verification (intact vs tampered)
    const evidenceBundle = await control.getExecutionEvidence(ledgerOutcome.execution.id, DEMO_ORG_ID);
    assert.equal(evidenceBundle.executionId, ledgerOutcome.execution.id);
    assert.ok(evidenceBundle.anchorReceipt);

    const verifyIntact = await control.verifyEvidenceBundle({
      orgId: DEMO_ORG_ID,
      executionId: ledgerOutcome.execution.id,
      evidence: evidenceBundle,
    });
    assert.equal(verifyIntact.valid, true);
    assert.equal(verifyIntact.checks.requestDigestValid, true);
    assert.equal(verifyIntact.checks.resultDigestValid, true);
    assert.equal(verifyIntact.checks.auditChainValid, true);
    assert.equal(verifyIntact.checks.anchorReceiptValid, true);

    const verifyTamperedDigest = await control.verifyEvidenceBundle({
      orgId: DEMO_ORG_ID,
      executionId: ledgerOutcome.execution.id,
      evidence: {
        ...evidenceBundle,
        requestDigest: '0'.repeat(64),
      },
    });
    assert.equal(verifyTamperedDigest.valid, false);
    assert.equal(verifyTamperedDigest.checks.digestsMatchLive, false);

    const verifyTamperedAnchor = await control.verifyEvidenceBundle({
      orgId: DEMO_ORG_ID,
      executionId: ledgerOutcome.execution.id,
      evidence: {
        ...evidenceBundle,
        anchorReceipt: {
          ...(evidenceBundle.anchorReceipt as Record<string, unknown>),
          anchorMac: 'f'.repeat(64),
        },
      },
    });
    assert.equal(verifyTamperedAnchor.valid, false);
    assert.equal(verifyTamperedAnchor.checks.anchorReceiptValid, false);
    console.log('[PASS] 6. Cryptographic evidence verification passed for intact bundles and failed closed on digest/anchor tampering.');
  } finally {
    if (resourceServer) {
      await new Promise<void>((resolve) => resourceServer!.close(() => resolve()));
    }
    await sentinel.stop();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('infrastructureAndPep.e2e failed:', err);
  process.exit(1);
});
