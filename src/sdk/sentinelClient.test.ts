import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  SentinelAgentClient,
  SentinelClientError,
  SentinelControlPlaneClient,
  createProtectedResourcePep,
  verifyCapabilityTokenLocally,
} from './sentinelClient.ts';
import { computeOperationParamsDigest } from '../lib/sentinelEngine.ts';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

test('SentinelAgentClient validates constructor configuration strictly', () => {
  assert.throws(
    () => new SentinelAgentClient({ baseUrl: '', apiKey: 'snt_live_123' }),
    (err: unknown) => err instanceof SentinelClientError && err.code === 'CLIENT_VALIDATION_ERROR'
  );
  assert.throws(
    () => new SentinelAgentClient({ baseUrl: 'ftp://sentinel.local', apiKey: 'snt_live_123' }),
    (err: unknown) => err instanceof SentinelClientError && err.status === 400
  );
  assert.throws(
    () => new SentinelAgentClient({ baseUrl: 'https://sentinel.local', apiKey: '   ' }),
    (err: unknown) => err instanceof SentinelClientError && err.code === 'CLIENT_VALIDATION_ERROR'
  );
  assert.throws(
    () => new SentinelAgentClient({ baseUrl: 'https://sentinel.local', apiKey: 'snt_123', timeoutMs: 0 }),
    (err: unknown) => err instanceof SentinelClientError && err.code === 'CLIENT_VALIDATION_ERROR'
  );
});

test('SentinelAgentClient validates action inputs and IDs prior to network requests', async () => {
  let called = false;
  const client = new SentinelAgentClient({
    baseUrl: 'https://sentinel.local',
    apiKey: 'snt_live_test',
    fetchImpl: async () => {
      called = true;
      return jsonResponse({});
    },
  });

  await assert.rejects(
    () =>
      client.authorizeAction({
        actionCategory: 'invalid_cat' as 'data_read',
        toolName: 'db.read',
        targetResource: 'users',
      }),
    (err: unknown) => err instanceof SentinelClientError && err.code === 'CLIENT_VALIDATION_ERROR'
  );
  await assert.rejects(
    () =>
      client.requestExecution({
        actionCategory: 'data_read',
        toolName: '   ',
        targetResource: 'users',
      }),
    (err: unknown) => err instanceof SentinelClientError && err.code === 'CLIENT_VALIDATION_ERROR'
  );
  await assert.rejects(
    () =>
      client.authorizeAction({
        actionCategory: 'data_read',
        toolName: 'db.read',
        targetResource: 'users',
        tokensInput: -5,
      }),
    (err: unknown) => err instanceof SentinelClientError && err.code === 'CLIENT_VALIDATION_ERROR'
  );
  await assert.rejects(
    () => client.getExecutionStatus(''),
    (err: unknown) => err instanceof SentinelClientError && err.code === 'CLIENT_VALIDATION_ERROR'
  );
  await assert.rejects(
    () => client.verifyCapability('   '),
    (err: unknown) => err instanceof SentinelClientError && err.code === 'CLIENT_VALIDATION_ERROR'
  );
  assert.equal(called, false);
});

test('SentinelAgentClient aborts hung requests with REQUEST_TIMEOUT and marks retryable errors', async () => {
  const client = new SentinelAgentClient({
    baseUrl: 'https://sentinel.local',
    apiKey: 'snt_live_test',
    timeoutMs: 25,
    fetchImpl: (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const abortErr = new Error('The operation was aborted');
          abortErr.name = 'AbortError';
          reject(abortErr);
        });
      }),
  });

  await assert.rejects(
    () => client.getExecutionStatus('exe_timeout'),
    (err: unknown) =>
      err instanceof SentinelClientError &&
      err.status === 408 &&
      err.code === 'REQUEST_TIMEOUT' &&
      err.isRetryable() === true
  );

  const rateLimited = new SentinelClientError('Too many requests', {
    status: 429,
    code: 'RATE_LIMITED',
    retryAfterSec: 12,
  });
  assert.equal(rateLimited.isRetryable(), true);
  assert.equal(rateLimited.isPolicyDenied(), false);

  const approvalHeld = new SentinelClientError('Held', {
    status: 202,
    code: 'APPROVAL_REQUIRED',
  });
  assert.equal(approvalHeld.isApprovalRequired(), true);
  assert.equal(approvalHeld.isRetryable(), false);

  const policyDenied = new SentinelClientError('Blocked', {
    status: 403,
    code: 'EXECUTION_REJECTED',
  });
  assert.equal(policyDenied.isPolicyDenied(), true);
});

test('SentinelAgentClient signs requests with valid HMAC-SHA256 canonical headers', async () => {
  const signingSecret = 'unit_test_hmac_secret_value';
  let capturedHeaders: Record<string, string> = {};
  let capturedBody = '';
  let capturedPath = '';

  const client = new SentinelAgentClient({
    baseUrl: 'https://sentinel.local',
    apiKey: 'snt_live_signed',
    signingSecret,
    fetchImpl: async (input, init) => {
      capturedPath = new URL(String(input)).pathname;
      capturedHeaders = (init?.headers as Record<string, string>) || {};
      capturedBody = String(init?.body || '');
      return jsonResponse({
        authorized: true,
        decision: 'allowed',
        reason: 'ok',
        matchedPolicy: null,
        correlationId: 'cor_1',
        risk: { riskScore: 5, riskLevel: 'LOW', reasons: [] },
      });
    },
  });

  await client.authorizeAction({
    actionCategory: 'data_read',
    toolName: 'crm.list',
    targetResource: 'tickets/open',
  });

  const ts = capturedHeaders['x-sentinel-timestamp'];
  const nonce = capturedHeaders['x-sentinel-nonce'];
  const sig = capturedHeaders['x-sentinel-signature'];
  assert.ok(ts && nonce && sig);

  const canonical = `POST|${capturedPath}|${ts}|${nonce}|${capturedBody}`;
  const expectedSig = crypto.createHmac('sha256', signingSecret).update(canonical).digest('hex');
  assert.equal(sig, expectedSig);
});

test('SentinelAgentClient listExecutions, getExecutionEvidence, and executeProtectedAction lifecycle', async () => {
  const calls: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
  const client = new SentinelAgentClient({
    baseUrl: 'https://sentinel.local',
    apiKey: 'snt_live_exec',
    agentId: 'agt_1',
    organizationId: 'org_1',
    fetchImpl: async (input, init) => {
      const url = String(input);
      const method = init?.method || 'GET';
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      calls.push({ method, url, body });

      if (url.endsWith('/api/v1/gateway/executions') && method === 'POST') {
        return jsonResponse({
          execution: {
            id: 'exe_123',
            orgId: 'org_1',
            agentId: 'agt_1',
            agentName: 'Bot',
            correlationId: 'cor_123',
            idempotencyKey: 'idem_123',
            actionCategory: 'data_read',
            toolName: 'crm.read',
            targetResource: 'tickets/1',
            state: 'APPROVED',
            requestDigest: 'req_digest_1',
            reason: 'Allowed',
            riskScore: 10,
            riskLevel: 'LOW',
            expiresAtMs: Date.now() + 60_000,
            createdAtMs: Date.now(),
            updatedAtMs: Date.now(),
          },
        });
      }
      if (url.endsWith('/api/v1/gateway/executions/exe_123/start')) {
        return jsonResponse({
          executionReceipt: 'rcp_123',
          capabilityToken: 'cap_tok_123',
          execution: {
            id: 'exe_123',
            orgId: 'org_1',
            agentId: 'agt_1',
            agentName: 'Bot',
            correlationId: 'cor_123',
            idempotencyKey: 'idem_123',
            actionCategory: 'data_read',
            toolName: 'crm.read',
            targetResource: 'tickets/1',
            state: 'EXECUTING',
            reason: 'Started',
            riskScore: 10,
            riskLevel: 'LOW',
            expiresAtMs: Date.now() + 60_000,
            createdAtMs: Date.now(),
            updatedAtMs: Date.now(),
          },
        });
      }
      if (url.endsWith('/api/v1/gateway/executions/exe_123/complete')) {
        return jsonResponse({
          execution: {
            id: 'exe_123',
            state: body?.status || 'COMPLETED',
            resultDigest: 'res_digest_1',
          },
        });
      }
      if (url.includes('/api/v1/gateway/executions?')) {
        return jsonResponse({
          orgId: 'org_1',
          executions: [],
          summary: { total: 0 },
        });
      }
      if (url.endsWith('/api/v1/audit/evidence/exe_123')) {
        return jsonResponse({
          evidence: {
            executionId: 'exe_123',
            orgId: 'org_1',
            agentId: 'agt_1',
            state: 'COMPLETED',
          },
        });
      }
      return jsonResponse({}, 404);
    },
  });

  const execRes = await client.executeProtectedAction(
    {
      actionCategory: 'data_read',
      toolName: 'crm.read',
      targetResource: 'tickets/1',
    },
    async ({ executionReceipt, capabilityToken }) => ({
      receipt: executionReceipt,
      hasCap: Boolean(capabilityToken),
    })
  );
  assert.equal(execRes.executionReceipt, 'rcp_123');
  assert.equal(execRes.capabilityToken, 'cap_tok_123');
  assert.deepEqual(execRes.result, { receipt: 'rcp_123', hasCap: true });

  const listed = await client.listExecutions({ state: 'COMPLETED', capabilityState: 'consumed', limit: 25 });
  assert.equal(listed.orgId, 'org_1');
  assert.ok(
    calls.some((c) => c.url.includes('state=COMPLETED') && c.url.includes('capabilityState=consumed') && c.url.includes('limit=25'))
  );

  const evidence = await client.getExecutionEvidence('exe_123');
  assert.equal(evidence.executionId, 'exe_123');
});

test('createProtectedResourcePep fails closed on missing or invalid capabilities and reads headers case-insensitively', async () => {
  const verifiedPayloads: Array<Record<string, unknown>> = [];
  let mode: 'valid' | 'invalid' = 'valid';

  const pep = createProtectedResourcePep(
    {
      baseUrl: 'https://sentinel.local',
      apiKey: 'snt_live_pep',
      fetchImpl: async (_input, init) => {
        verifiedPayloads.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
        if (mode === 'invalid') {
          return jsonResponse({ valid: false, executionId: 'exe_x', policyVersion: 1, requestDigest: 'd', claims: {} });
        }
        return jsonResponse({
          valid: true,
          consumed: true,
          executionId: 'exe_ok',
          policyVersion: 2,
          requestDigest: 'req_ok',
          claims: { sub: 'agt_1' },
        });
      },
    },
    { verifyLocally: false }
  );

  await assert.rejects(
    () =>
      pep.verifyIncomingHeaders({}, {
        expectedActionCategory: 'financial_tx',
        expectedToolName: 'stripe.refund',
        expectedTargetResource: 'prod/payouts/1',
      }),
    (err: unknown) =>
      err instanceof SentinelClientError &&
      err.status === 401 &&
      err.code === 'MISSING_CAPABILITY_TOKEN'
  );

  const ok = await pep.verifyIncomingHeaders(
    { 'X-Sentinel-Capability': '  cap_tok_abc  ' },
    {
      expectedActionCategory: 'financial_tx',
      expectedToolName: 'stripe.refund',
      expectedTargetResource: 'prod/payouts/1',
      expectedAgentId: 'agt_1',
    }
  );
  assert.equal(ok.valid, true);
  assert.equal(ok.executionId, 'exe_ok');
  assert.equal(verifiedPayloads[0]?.capabilityToken, 'cap_tok_abc');
  assert.equal(verifiedPayloads[0]?.consume, true);

  mode = 'invalid';
  await assert.rejects(
    () =>
      pep.verifyRequest({
        capabilityToken: 'cap_tok_bad',
        expectedActionCategory: 'financial_tx',
        expectedToolName: 'stripe.refund',
        expectedTargetResource: 'prod/payouts/1',
      }),
    (err: unknown) =>
      err instanceof SentinelClientError &&
      err.status === 403 &&
      err.code === 'CAPABILITY_INVALID'
  );
});

test('verifyCapabilityTokenLocally & default local-first PEP verify Ed25519 JWKS signatures, audience, params digest, expiry, and key rotation', async () => {
  const kp1 = crypto.generateKeyPairSync('ed25519');
  const kp2 = crypto.generateKeyPairSync('ed25519');
  const pub1 = kp1.publicKey.export({ format: 'jwk' }) as { x: string };
  const pub2 = kp2.publicKey.export({ format: 'jwk' }) as { x: string };

  const opParams = { amountUsd: 2500, currency: 'USD', destinationAccount: 'vendor_acct_88' };
  const opDigest = await computeOperationParamsDigest({
    orgId: 'org_1',
    agentId: 'agt_1',
    audience: 'treasury-ledger-service',
    actionCategory: 'financial_tx',
    toolName: 'treasury.transfer',
    targetResource: 'ledger/operating',
    operationParams: opParams,
  });

  function signEdDsa(privateKey: crypto.KeyObject, kid: string, overrides: Record<string, unknown> = {}) {
    const now = Date.now();
    const header = Buffer.from(JSON.stringify({ alg: 'EdDSA', typ: 'sentinel-cap+jwt', kid })).toString('base64url');
    const claims = {
      ver: 2,
      jti: 'cap_jti_1',
      iss: 'sentinel-control-plane',
      aud: 'treasury-ledger-service',
      sub: 'agt_1',
      execId: 'exe_1',
      orgId: 'org_1',
      agentId: 'agt_1',
      actionCategory: 'financial_tx',
      toolName: 'treasury.transfer',
      targetResource: 'ledger/operating',
      operationParamsDigest: opDigest,
      requestDigest: 'req_d_1',
      policyContext: {
        matchedPolicyId: 'pol_1',
        policyVersion: 3,
        decision: 'allowed',
        riskLevel: 'MEDIUM',
      },
      policyVersion: 3,
      receipt: 'rcp_1',
      iat: now - 1000,
      nbf: now - 1000,
      exp: now + 60_000,
      issuedAtMs: now - 1000,
      expiresAtMs: now + 60_000,
      ...overrides,
    };
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
    const sig = crypto.sign(null, Buffer.from(`${header}.${payload}`, 'utf8'), privateKey).toString('base64url');
    return `${header}.${payload}.${sig}`;
  }

  let activeKeys = [
    { kty: 'OKP' as const, crv: 'Ed25519' as const, use: 'sig' as const, alg: 'EdDSA' as const, kid: 'kid_1', x: pub1.x, status: 'active' as const, createdAtMs: 1 },
  ];
  let jwksFetches = 0;
  let verifyEndpointCalls = 0;

  const pep = createProtectedResourcePep(
    {
      baseUrl: 'https://sentinel.local',
      apiKey: 'snt_live_pep',
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith('/api/v1/gateway/jwks')) {
          jwksFetches += 1;
          return jsonResponse({ issuer: 'sentinel-control-plane', activeKid: 'kid_1', keys: activeKeys });
        }
        verifyEndpointCalls += 1;
        return jsonResponse({
          valid: true,
          consumed: true,
          keyId: 'kid_1',
          audience: 'treasury-ledger-service',
          operationParamsDigest: opDigest,
          executionId: 'exe_1',
          policyVersion: 3,
          requestDigest: 'req_d_1',
          claims: { sub: 'agt_1' },
        });
      },
    },
    { audience: 'treasury-ledger-service', expectedIssuer: 'sentinel-control-plane', verifyLocally: true }
  );

  // 1. Valid token passes local verification AND reaches control-plane consume
  const tok1 = signEdDsa(kp1.privateKey, 'kid_1');
  const res1 = await pep.verifyIncomingHeaders(
    { 'x-sentinel-capability': tok1 },
    {
      expectedActionCategory: 'financial_tx',
      expectedToolName: 'treasury.transfer',
      expectedTargetResource: 'ledger/operating',
      expectedOperationParams: opParams,
      expectedAgentId: 'agt_1',
    }
  );
  assert.equal(res1.valid, true);
  assert.equal(verifyEndpointCalls, 1);

  // 2. Tampered operation parameters fail LOCALLY before hitting /verify-capability
  await assert.rejects(
    () =>
      pep.verifyIncomingHeaders(
        { 'x-sentinel-capability': tok1 },
        {
          expectedActionCategory: 'financial_tx',
          expectedToolName: 'treasury.transfer',
          expectedTargetResource: 'ledger/operating',
          expectedOperationParams: { ...opParams, amountUsd: 999999 },
          expectedAgentId: 'agt_1',
        }
      ),
    (err: unknown) => err instanceof SentinelClientError && err.status === 403 && err.code === 'CAPABILITY_PARAMS_MISMATCH'
  );
  assert.equal(verifyEndpointCalls, 1);

  // 3. Wrong audience fails LOCALLY before hitting /verify-capability
  const wrongAudTok = signEdDsa(kp1.privateKey, 'kid_1', { aud: 'other-service' });
  await assert.rejects(
    () =>
      pep.verifyRequest({
        capabilityToken: wrongAudTok,
        expectedActionCategory: 'financial_tx',
        expectedToolName: 'treasury.transfer',
        expectedTargetResource: 'ledger/operating',
      }),
    (err: unknown) => err instanceof SentinelClientError && err.status === 403 && err.code === 'CAPABILITY_AUDIENCE_MISMATCH'
  );
  assert.equal(verifyEndpointCalls, 1);

  // 4. Forged Ed25519 signature signed with wrong private key fails LOCALLY
  const forgedTok = signEdDsa(kp2.privateKey, 'kid_1');
  await assert.rejects(
    () =>
      pep.verifyRequest({
        capabilityToken: forgedTok,
        expectedActionCategory: 'financial_tx',
        expectedToolName: 'treasury.transfer',
        expectedTargetResource: 'ledger/operating',
      }),
    (err: unknown) => err instanceof SentinelClientError && err.status === 401 && err.code === 'INVALID_CAPABILITY_SIGNATURE'
  );
  assert.equal(verifyEndpointCalls, 1);

  // 5. Key rotation: unseen kid_2 forces JWKS cache refresh once and verifies cleanly
  activeKeys = [
    { kty: 'OKP', crv: 'Ed25519', use: 'sig', alg: 'EdDSA', kid: 'kid_1', x: pub1.x, status: 'revoked' as unknown as 'active', createdAtMs: 1 },
    { kty: 'OKP', crv: 'Ed25519', use: 'sig', alg: 'EdDSA', kid: 'kid_2', x: pub2.x, status: 'active', createdAtMs: 2 },
  ];
  const rotatedTok = signEdDsa(kp2.privateKey, 'kid_2');
  const fetchesBefore = jwksFetches;
  const resRotated = await pep.verifyRequest({
    capabilityToken: rotatedTok,
    expectedActionCategory: 'financial_tx',
    expectedToolName: 'treasury.transfer',
    expectedTargetResource: 'ledger/operating',
    expectedOperationParams: opParams,
  });
  assert.equal(resRotated.valid, true);
  assert.equal(jwksFetches, fetchesBefore + 1);
  assert.equal(verifyEndpointCalls, 2);

  // 6. Revoked key check rejects locally even if signature is mathematically valid
  const localRevoked = await verifyCapabilityTokenLocally(
    tok1,
    { issuer: 'sentinel-control-plane', keys: activeKeys },
    { expectedAudience: 'treasury-ledger-service' }
  );
  assert.equal(localRevoked.ok, false);
  if (!localRevoked.ok) {
    assert.equal(localRevoked.code, 'CAPABILITY_KEY_REVOKED');
  }
});

test('SentinelControlPlaneClient validates credentials and exercises intelligence/response endpoints', async () => {
  const unauthed = new SentinelControlPlaneClient({
    baseUrl: 'https://sentinel.local',
    fetchImpl: async () => jsonResponse({}),
  });
  await assert.rejects(
    () => unauthed.getIntelligenceOverview('org_demo'),
    (err: unknown) => err instanceof SentinelClientError && err.status === 401
  );

  const calls: Array<{ method: string; url: string; headers: Record<string, string>; body?: Record<string, unknown> }> = [];
  const cp = new SentinelControlPlaneClient({
    baseUrl: 'https://sentinel.local',
    demoOrgId: 'org_demo_northstar',
    fetchImpl: async (input, init) => {
      const url = String(input);
      const method = init?.method || 'GET';
      const headers = (init?.headers as Record<string, string>) || {};
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      calls.push({ method, url, headers, body });

      if (url.includes('/api/v1/intelligence/overview')) {
        return jsonResponse({
          overview: { orgId: 'org_demo_northstar', postureStatus: 'guarded' },
          recommendations: [],
          incidents: [],
          securityResponses: [],
        });
      }
      if (url.includes('/api/v1/intelligence/correlate')) {
        return jsonResponse({ orgId: 'org_demo_northstar', createdCount: 1, updatedCount: 0, createdIds: ['inc_1'], updatedIds: [], autoResponsesTriggered: [], totalIncidents: 1 });
      }
      if (url.includes('/api/v1/intelligence/incidents/inc_1') && method === 'PATCH') {
        return jsonResponse({ updated: true, incident: { id: 'inc_1', status: 'investigating' } });
      }
      if (url.includes('/api/v1/intelligence/response-policy') && method === 'PUT') {
        return jsonResponse({ updated: true, responsePolicy: { orgId: 'org_demo_northstar', mode: 'controlled_auto' } });
      }
      if (url.includes('/api/v1/intelligence/responses/execute')) {
        return jsonResponse({ response: { id: 'rsp_1', actionType: 'suspend_agent', status: 'executed' } }, 200);
      }
      if (url.includes('/api/v1/intelligence/responses/rsp_1/rollback')) {
        return jsonResponse({ rolledBack: true, summary: 'Restored ACTIVE', response: { id: 'rsp_1', status: 'rolled_back' } });
      }
      return jsonResponse({}, 404);
    },
  });

  const ov = await cp.getIntelligenceOverview();
  assert.equal(ov.overview.postureStatus, 'guarded');
  assert.equal(calls[0]?.headers['x-sentinel-demo-org'], 'org_demo_northstar');

  const corr = await cp.correlateIncidents({ allowAutoResponse: true });
  assert.equal(corr.createdCount, 1);

  const patched = await cp.updateIncident('inc_1', { status: 'investigating', note: 'Triaging alert' });
  assert.equal(patched.incident.status, 'investigating');

  const pol = await cp.updateResponsePolicy({ mode: 'controlled_auto', maxAutoActionsPerHour: 4 });
  assert.equal(pol.responsePolicy.mode, 'controlled_auto');

  const execRes = await cp.executeSecurityResponse({ actionType: 'suspend_agent', targetId: 'agt_1', incidentId: 'inc_1' });
  assert.equal(execRes.httpStatus, 200);
  assert.equal(execRes.response.status, 'executed');

  const rb = await cp.rollbackSecurityResponse('rsp_1', { reason: 'Verified false alarm' });
  assert.equal(rb.rolledBack, true);

  // Delegation via SentinelAgentClient
  const agentWithControl = new SentinelAgentClient({
    baseUrl: 'https://sentinel.local',
    apiKey: 'snt_live_123',
    bearerToken: 'firebase_jwt_123',
    organizationId: 'org_custom',
    fetchImpl: async (input, init) => {
      const headers = (init?.headers as Record<string, string>) || {};
      assert.equal(headers.Authorization, 'Bearer firebase_jwt_123');
      assert.ok(String(input).includes('/api/v1/intelligence/risk?orgId=org_custom'));
      return jsonResponse({ orgId: 'org_custom', organizationRisk: { score: 22 }, agentRisks: [] });
    },
  });
  const risk = await agentWithControl.getDynamicRisk();
  assert.equal(risk.organizationRisk.score, 22);
});

test('5 domain PEP enforcement adapters validate bounds, path traversal, and exact operationParams binding', async () => {
  const {
    createRestApiPepGuard,
    createDatabaseOperationGuard,
    createFinancialTransactionGuard,
    createFileExportGuard,
    createBusinessOperationGuard,
  } = await import('./enforcementAdapters.ts');

  const verifiedCalls: Array<{
    expectedActionCategory: string;
    expectedToolName: string;
    expectedTargetResource: string;
    expectedOperationParams: Record<string, unknown>;
  }> = [];

  const mockPep = {
    verifyIncomingHeaders: async (
      headers: Record<string, string | string[] | undefined>,
      opts: {
        expectedActionCategory: string;
        expectedToolName: string;
        expectedTargetResource: string;
        expectedOperationParams?: Record<string, unknown>;
      }
    ) => {
      if (!headers['x-sentinel-capability']) {
        throw new SentinelClientError('Missing capability', { status: 401, code: 'MISSING_CAPABILITY_TOKEN' });
      }
      verifiedCalls.push({
        expectedActionCategory: opts.expectedActionCategory,
        expectedToolName: opts.expectedToolName,
        expectedTargetResource: opts.expectedTargetResource,
        expectedOperationParams: opts.expectedOperationParams ?? {},
      });
      return {
        valid: true,
        consumed: true,
        executionId: 'exe_adp_1',
        policyVersion: 2,
        requestDigest: 'req_1',
        claims: { sub: 'agt_1' },
      };
    },
  } as unknown as ReturnType<typeof createProtectedResourcePep>;

  // 1. REST API adapter
  const restGuard = createRestApiPepGuard(mockPep, { expectedAudience: 'svc-rest' });
  const restOut = await restGuard.enforce(
    {
      headers: { 'x-sentinel-capability': 'tok_1' },
      method: 'post',
      path: '/v1/orders/99/refund',
      actionCategory: 'financial_tx',
      operationParams: { reason: 'damaged' },
    },
    async ({ method, path }) => `${method}:${path}`
  );
  assert.equal(restOut.result, 'POST:/v1/orders/99/refund');
  assert.equal(verifiedCalls[0]?.expectedOperationParams.method, 'POST');

  // 2. Database adapter: enforces allowed query types and row cap before touching DB
  const dbGuard = createDatabaseOperationGuard(mockPep, {
    allowedQueryTypes: ['SELECT'],
    maxAllowedLimitRows: 100,
  });
  await assert.rejects(
    () =>
      dbGuard.enforce(
        {
          headers: { 'x-sentinel-capability': 'tok_1' },
          database: 'analytics',
          table: 'users',
          queryType: 'DELETE',
          limitRows: 10,
        },
        async () => 'never'
      ),
    (err: unknown) => err instanceof SentinelClientError && err.code === 'DB_QUERY_TYPE_BLOCKED'
  );
  await assert.rejects(
    () =>
      dbGuard.enforce(
        {
          headers: { 'x-sentinel-capability': 'tok_1' },
          database: 'analytics',
          table: 'users',
          queryType: 'SELECT',
          limitRows: 500,
        },
        async () => 'never'
      ),
    (err: unknown) => err instanceof SentinelClientError && err.code === 'DB_ROW_LIMIT_EXCEEDED'
  );
  const dbOk = await dbGuard.enforce(
    {
      headers: { 'x-sentinel-capability': 'tok_1' },
      database: 'analytics',
      table: 'tickets',
      queryType: 'SELECT',
      limitRows: 20,
      whereParams: { status: 'open' },
    },
    async ({ limitRows }) => ({ rows: limitRows })
  );
  assert.deepEqual(dbOk.result, { rows: 20 });

  // 3. Financial adapter: enforces ceiling and normalizes account/currency params
  const finGuard = createFinancialTransactionGuard(mockPep, { maxSingleTransferUsd: 5000 });
  await assert.rejects(
    () =>
      finGuard.enforce(
        {
          headers: { 'x-sentinel-capability': 'tok_1' },
          fromAccount: 'acct_ops',
          destinationAccount: 'acct_ext',
          amountUsd: 12_000,
        },
        async () => 'never'
      ),
    (err: unknown) => err instanceof SentinelClientError && err.code === 'TRANSFER_CEILING_EXCEEDED'
  );
  const finOk = await finGuard.enforce(
    {
      headers: { 'x-sentinel-capability': 'tok_1' },
      fromAccount: 'acct_ops',
      destinationAccount: 'acct_vendor',
      amountUsd: 750,
      currency: 'usd',
    },
    async ({ normalized }) => normalized
  );
  assert.equal(finOk.result.currency, 'USD');

  // 4. File export adapter: enforces POSIX root confinement against path traversal
  const fileGuard = createFileExportGuard(mockPep, { allowedBaseDir: '/var/sentinel/exports' });
  await assert.rejects(
    () =>
      fileGuard.enforce(
        {
          headers: { 'x-sentinel-capability': 'tok_1' },
          dataset: 'invoices',
          format: 'csv',
          limitRows: 100,
          relativePath: '../../etc/passwd',
        },
        async () => 'never'
      ),
    (err: unknown) => err instanceof SentinelClientError && err.code === 'PATH_TRAVERSAL_BLOCKED'
  );
  const fileOk = await fileGuard.enforce(
    {
      headers: { 'x-sentinel-capability': 'tok_1' },
      dataset: 'invoices',
      format: 'csv',
      limitRows: 50,
      relativePath: '2026/dec/q4_report.csv',
    },
    async ({ resolvedPath }) => resolvedPath
  );
  assert.equal(fileOk.result, '/var/sentinel/exports/2026/dec/q4_report.csv');

  // 5. Business operation adapter
  const bizGuard = createBusinessOperationGuard(mockPep);
  const bizOk = await bizGuard.enforce(
    {
      headers: { 'x-sentinel-capability': 'tok_1' },
      domain: 'crm',
      operation: 'merge_account',
      entityId: 'acct_42',
      actionCategory: 'external_api',
      operationParams: { targetId: 'acct_99' },
    },
    async ({ executionId }) => executionId
  );
  assert.equal(bizOk.result, 'exe_adp_1');

  // Verify serviceKey header forwarding on SentinelAgentClient
  let seenServiceHeader = '';
  const svcClient = new SentinelAgentClient({
    baseUrl: 'https://sentinel.local',
    serviceKey: 'snt_srv_demo_123456',
    fetchImpl: async (_url, init) => {
      seenServiceHeader = ((init?.headers as Record<string, string>) || {})['x-sentinel-service-key'] || '';
      return jsonResponse({
        valid: true,
        consumed: true,
        executionId: 'exe_svc',
        policyVersion: 1,
        requestDigest: 'd',
        claims: { sub: 'agt_1' },
      });
    },
  });
  await svcClient.verifyCapability('tok_abc', { expectedAudience: 'billing-svc' });
  assert.equal(seenServiceHeader, 'snt_srv_demo_123456');
});

