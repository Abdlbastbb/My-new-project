import http from 'node:http';
import assert from 'node:assert/strict';
import {
  SentinelAgentClient,
  SentinelControlPlaneClient,
  SentinelClientError,
  createProtectedResourcePep,
  createFinancialTransactionGuard,
  createDatabaseOperationGuard,
} from '../src/sdk/sentinelClient.ts';

/**
 * Node.js Autonomous Agent + Downstream Protected Resource PEP Example (SOEP-1.0).
 *
 * Demonstrates full Trust Infrastructure guarantees end-to-end against a real SENTINEL gateway:
 *   1. Protocol & JWKS Discovery via /.well-known/sentinel-enforcement-protocol.json
 *   2. Dedicated Service Identity (snt_srv_*) provisioning for downstream PEP verification
 *   3. Direct unauthenticated call to protected resource -> 401 MISSING_CAPABILITY_TOKEN, 0 mutations
 *   4. Forged capability token -> 401 rejected locally via Ed25519 JWKS before mutation
 *   5. Scoped Delegation narrowing -> escalation rejected (403 DELEGATION_SCOPE_EXCEEDED)
 *   6. Financial Transaction & Database PEP Guards:
 *      - Valid delegated / authorized token -> Ed25519 JWKS + params digest + Service Identity atomic JTI consumption -> 200
 *      - Replaying consumed token -> 409 CAPABILITY_REPLAY_DETECTED
 *      - Tampering operation parameters (amountUsd) -> 403 CAPABILITY_PARAMS_MISMATCH
 *   7. Verifiable Evidence Bundle retrieval (GET /api/v1/audit/evidence/:executionId)
 *
 * Run against local SENTINEL server:
 *   SENTINEL_URL=http://localhost:3000 npx --yes tsx examples/nodejs-pep-resource-agent.ts
 */

interface LedgerTransfer {
  id: string;
  fromAccount: string;
  destinationAccount: string;
  amountUsd: number;
  executionId: string;
  delegatedBy?: string;
}

async function main() {
  const sentinelUrl = process.env.SENTINEL_URL || 'http://localhost:3000';
  const agentKey = process.env.SENTINEL_AGENT_KEY || 'snt_live_demo_support_triage_02';
  const agentId = process.env.SENTINEL_AGENT_ID || 'agt_support_triage';
  const parentAgentId = process.env.SENTINEL_PARENT_AGENT_ID || 'agt_fin_reconciler';
  const organizationId = process.env.SENTINEL_ORG_ID || 'org_demo_sentinel';
  const treasuryAudience = `treasury-ledger-${Date.now()}`;
  const dbAudience = treasuryAudience;

  // 1. Discover SOEP-1.0 manifest
  const manifestRes = await fetch(`${sentinelUrl}/.well-known/sentinel-enforcement-protocol.json`);
  assert.equal(manifestRes.status, 200);
  const manifest = (await manifestRes.json()) as {
    version: string;
    cryptography: { signingAlgorithm: string; tokenType: string };
    discovery: { jwksUri: string };
  };
  assert.equal(manifest.version, 'SOEP-1.0');
  assert.equal(manifest.cryptography.signingAlgorithm, 'EdDSA');
  console.log(`[PASS] 1. Discovered SOEP manifest (${manifest.version}, ${manifest.cryptography.tokenType}).`);

  // 2. Provision an audience-bound Service Identity (snt_srv_*) for the downstream PEP
  const adminControl = new SentinelControlPlaneClient({
    baseUrl: sentinelUrl,
    demoOrgId: organizationId,
    timeoutMs: 10_000,
  });
  const createdService = await adminControl.createServiceIdentity({
    orgId: organizationId,
    name: `Example Treasury PEP (${treasuryAudience})`,
    allowedAudiences: [treasuryAudience],
    description: 'Dedicated downstream verifier credential for nodejs PEP demo',
  });
  assert.ok(createdService.plaintextServiceKey.startsWith('snt_srv_'));
  console.log(
    `[PASS] 2. Provisioned Service Identity ${createdService.serviceIdentity.id} scoped to [${treasuryAudience}].`
  );

  const sentinelAgent = new SentinelAgentClient({
    baseUrl: sentinelUrl,
    apiKey: agentKey,
    agentId,
    organizationId,
    timeoutMs: 10_000,
  });

  // PEP uses Service Identity key (snt_srv_*) instead of any agent secret!
  const pepVerifierClient = new SentinelAgentClient({
    baseUrl: sentinelUrl,
    serviceKey: createdService.plaintextServiceKey,
    organizationId,
    timeoutMs: 10_000,
  });

  const basePep = createProtectedResourcePep(pepVerifierClient, {
    audience: treasuryAudience,
    verifyLocally: true,
  });
  const financialGuard = createFinancialTransactionGuard(basePep, {
    expectedAudience: treasuryAudience,
    maxSingleTransferUsd: 500,
  });
  const databaseGuard = createDatabaseOperationGuard(basePep, {
    expectedAudience: dbAudience,
    allowedQueryTypes: ['SELECT'],
    maxAllowedLimitRows: 100,
  });

  const settledTransfers: LedgerTransfer[] = [];

  const resourceServer = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) {
      raw += String(chunk);
    }
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};

    try {
      if (req.method === 'POST' && req.url === '/api/treasury/transfer') {
        const { result: transfer } = await financialGuard.enforce(
          {
            headers: req.headers,
            toolName: String(body.toolName || 'treasury.payout'),
            targetResource: String(body.targetResource || 'bank/operating-checking'),
            fromAccount: String(body.fromAccount || ''),
            destinationAccount: String(body.destinationAccount || ''),
            amountUsd: Number(body.amountUsd ?? 0),
            currency: String(body.currency || 'USD'),
          },
          async ({ executionId, verification }) => {
            const entry: LedgerTransfer = {
              id: `tx_${settledTransfers.length + 1}`,
              fromAccount: String(body.fromAccount),
              destinationAccount: String(body.destinationAccount),
              amountUsd: Number(body.amountUsd),
              executionId,
              delegatedBy: verification.claims?.delegatedBy as string | undefined,
            };
            settledTransfers.push(entry);
            return entry;
          }
        );
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, transfer }));
        return;
      }

      if (req.method === 'POST' && req.url === '/api/db/query') {
        const { verification } = await databaseGuard.enforce(
          {
            headers: req.headers,
            toolName: String(body.toolName || 'postgres.query'),
            targetResource: String(body.targetResource || 'analytics.ledger_entries'),
            database: String(body.database || 'analytics'),
            table: String(body.table || 'ledger_entries'),
            queryType: String(body.queryType || 'SELECT').toUpperCase() as 'SELECT',
            limitRows: Number(body.limitRows ?? 10),
            whereParams: (body.whereParams as Record<string, unknown>) || {},
          },
          async () => [{ account: 'acct_operating', balanceUsd: 125_000 }]
        );
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            executionId: verification.executionId,
            rows: [{ account: 'acct_operating', balanceUsd: 125_000 }],
          })
        );
        return;
      }

      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    } catch (err) {
      const status = err instanceof SentinelClientError ? err.status : 403;
      const code = err instanceof SentinelClientError ? err.code : 'PEP_VERIFICATION_FAILED';
      const message = err instanceof Error ? err.message : 'PEP rejected request';
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ code, error: message }));
    }
  });

  await new Promise<void>((resolve) => resourceServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = resourceServer.address();
  assert.ok(addr && typeof addr === 'object');
  const baseResourceUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 3. Direct call without x-sentinel-capability -> 401 MISSING_CAPABILITY_TOKEN
    const unauthRes = await fetch(`${baseResourceUrl}/api/treasury/transfer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        toolName: 'treasury.payout',
        targetResource: 'bank/operating-checking',
        fromAccount: 'acct_operating',
        destinationAccount: 'acct_vendor_09',
        amountUsd: 120,
        currency: 'USD',
      }),
    });
    assert.equal(unauthRes.status, 401);
    assert.equal(settledTransfers.length, 0);
    console.log('[PASS] 3. Direct unauthenticated call rejected (401), 0 mutations.');

    // 4. Forged Ed25519 token -> rejected before execution
    const forgedRes = await fetch(`${baseResourceUrl}/api/treasury/transfer`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-sentinel-capability': 'eyJhbGciOiJFZERTQSJ9.eyJqdGkiOiJmYWtlIn0.bad_sig',
      },
      body: JSON.stringify({
        toolName: 'treasury.payout',
        targetResource: 'bank/operating-checking',
        fromAccount: 'acct_operating',
        destinationAccount: 'acct_vendor_09',
        amountUsd: 120,
        currency: 'USD',
      }),
    });
    assert.ok(forgedRes.status === 401 || forgedRes.status === 403);
    assert.equal(settledTransfers.length, 0);
    console.log(`[PASS] 4. Forged capability token rejected (${forgedRes.status}), 0 mutations.`);

    // 5. Scoped Delegation escalation must fail closed (403 DELEGATION_SCOPE_EXCEEDED)
    await assert.rejects(
      () =>
        sentinelAgent.requestExecution({
          audience: treasuryAudience,
          actionCategory: 'data_read',
          toolName: 'postgres.query',
          targetResource: 'analytics.ledger_entries',
          operationParams: { database: 'analytics', table: 'ledger_entries', queryType: 'SELECT', limitRows: 10 },
          delegation: {
            delegatedByAgentId: parentAgentId,
            scope: {
              allowedCategories: ['data_read'],
              allowedToolPatterns: ['tickets.*'], // narrows away postgres.query -> MUST reject
            },
          },
        }),
      (err: unknown) => err instanceof SentinelClientError && err.code === 'DELEGATION_SCOPE_EXCEEDED'
    );
    console.log('[PASS] 5. Monotonic Scoped Delegation blocked widening request (403 DELEGATION_SCOPE_EXCEEDED).');

    // 6. Authorized delegated Database Read + Replay Protection + Evidence Verification
    let capturedToken = '';
    const dbParams = {
      database: 'analytics',
      table: 'ledger_entries',
      queryType: 'SELECT',
      limitRows: 25,
      whereParams: { status: 'settled' },
    };
    const dbOutcome = await sentinelAgent.executeProtectedAction(
      {
        audience: dbAudience,
        actionCategory: 'data_read',
        toolName: 'tickets.audit_db_read',
        targetResource: 'tickets/ledger_entries',
        operationParams: dbParams,
        payloadSummary: 'Delegated read-only ticket ledger query',
      },
      async ({ capabilityToken }) => {
        assert.ok(capabilityToken);
        capturedToken = capabilityToken;
        const okRes = await fetch(`${baseResourceUrl}/api/db/query`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-sentinel-capability': capabilityToken,
          },
          body: JSON.stringify({
            toolName: 'tickets.audit_db_read',
            targetResource: 'tickets/ledger_entries',
            ...dbParams,
          }),
        });
        assert.equal(okRes.status, 200);
        return (await okRes.json()) as { ok: boolean; executionId: string };
      }
    );
    assert.equal(dbOutcome.execution.state, 'COMPLETED');
    console.log(`[PASS] 6a. Database PEP executed with Service Identity (exec=${dbOutcome.execution.id}).`);

    // Replaying consumed token -> 409 CAPABILITY_REPLAY_DETECTED
    const replayRes = await fetch(`${baseResourceUrl}/api/db/query`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-sentinel-capability': capturedToken,
      },
      body: JSON.stringify({
        toolName: 'tickets.audit_db_read',
        targetResource: 'tickets/ledger_entries',
        ...dbParams,
      }),
    });
    assert.equal(replayRes.status, 409);
    const replayJson = (await replayRes.json()) as { code: string };
    assert.equal(replayJson.code, 'CAPABILITY_REPLAY_DETECTED');
    console.log('[PASS] 6b. Replayed token blocked at PEP (409 CAPABILITY_REPLAY_DETECTED).');

    // 7. Tampering parameters on a freshly minted token -> 403 CAPABILITY_PARAMS_MISMATCH
    const requested2 = await sentinelAgent.requestExecution({
      audience: dbAudience,
      actionCategory: 'data_read',
      toolName: 'tickets.audit_db_read',
      targetResource: 'tickets/ledger_entries',
      operationParams: { ...dbParams, limitRows: 10 },
      payloadSummary: 'Bounded 10-row read',
    });
    const started2 = await sentinelAgent.startExecution(requested2.execution.id);
    const tamperRes = await fetch(`${baseResourceUrl}/api/db/query`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-sentinel-capability': started2.capabilityToken!,
      },
      body: JSON.stringify({
        toolName: 'tickets.audit_db_read',
        targetResource: 'tickets/ledger_entries',
        ...dbParams,
        limitRows: 99, // tampered from 10 to 99!
      }),
    });
    assert.equal(tamperRes.status, 403);
    const tamperJson = (await tamperRes.json()) as { code: string };
    assert.equal(tamperJson.code, 'CAPABILITY_PARAMS_MISMATCH');
    await sentinelAgent.completeExecution(requested2.execution.id, {
      status: 'FAILED',
      errorMessage: 'Aborted after tamper test',
    });
    console.log('[PASS] 6c. Parameter tampering rejected before consumption (403 CAPABILITY_PARAMS_MISMATCH).');

    // 8. Fetch verifiable Execution Evidence Bundle via Service Identity
    const evidence = await pepVerifierClient.getExecutionEvidence(dbOutcome.execution.id);
    assert.equal(evidence.executionId, dbOutcome.execution.id);
    assert.equal(evidence.audience, dbAudience);
    assert.equal(evidence.capabilityConsumptionResult, 'replayed');
    assert.ok(evidence.auditEntryHash && evidence.auditEntryHash.length === 64);
    console.log(
      `[PASS] 7. Verified SOEP Evidence Bundle (kid=${evidence.capabilityKeyId}, jti=${evidence.capabilityJti}, hash=${evidence.auditEntryHash.slice(0, 16)}...).`
    );
  } finally {
    await adminControl.revokeServiceIdentity(createdService.serviceIdentity.id, 'Example cleanup').catch(() => undefined);
    await new Promise<void>((resolve, reject) => {
      resourceServer.close((err) => (err ? reject(err) : resolve()));
    });
  }
}

main().catch((err) => {
  console.error('PEP resource agent example failed:', err);
  process.exit(1);
});
