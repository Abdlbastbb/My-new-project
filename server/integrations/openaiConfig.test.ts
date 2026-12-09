import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OPENAI_MODELS_ENDPOINT,
  getOpenAIKeyConfigurationStatus,
  scrubOpenAISecret,
  verifyOpenAIConnectivity,
} from './openaiConfig.ts';

test('getOpenAIKeyConfigurationStatus reports missing or placeholder keys safely', () => {
  assert.deepEqual(getOpenAIKeyConfigurationStatus({}), {
    configured: false,
    reason: 'missing',
  });
  assert.deepEqual(getOpenAIKeyConfigurationStatus({ OPENAI_API_KEY: '   ' }), {
    configured: false,
    reason: 'missing',
  });
  assert.deepEqual(getOpenAIKeyConfigurationStatus({ OPENAI_API_KEY: 'MY_OPENAI_API_KEY' }), {
    configured: false,
    reason: 'placeholder',
  });
  assert.deepEqual(getOpenAIKeyConfigurationStatus({ OPENAI_API_KEY: 'sk-placeholder-value' }), {
    configured: false,
    reason: 'placeholder',
  });
  assert.deepEqual(getOpenAIKeyConfigurationStatus({ OPENAI_API_KEY: '"sk-live-abc1234567890"' }), {
    configured: true,
    reason: 'ok',
  });
});

test('verifyOpenAIConnectivity fails closed with missing_configuration when OPENAI_API_KEY is absent', async () => {
  let called = false;
  const result = await verifyOpenAIConnectivity({
    env: {},
    fetchImpl: async () => {
      called = true;
      throw new Error('Should not be called');
    },
  });

  assert.equal(called, false);
  assert.equal(result.status, 'missing_configuration');
  assert.equal(result.configured, false);
  assert.equal(result.reachable, false);
  assert.equal(result.httpStatus, 503);
});

test('verifyOpenAIConnectivity returns configured_and_reachable on valid 200 /v1/models response without exposing key', async () => {
  const testSecret = 'sk-proj-testsecret9876543210';
  let capturedUrl = '';
  let capturedAuth = '';

  const result = await verifyOpenAIConnectivity({
    env: { OPENAI_API_KEY: `  "${testSecret}"  ` },
    fetchImpl: async (input, init) => {
      capturedUrl = String(input);
      const headers = init?.headers as Record<string, string>;
      capturedAuth = headers?.Authorization ?? '';
      return new Response(
        JSON.stringify({ object: 'list', data: [{ id: 'gpt-4o-mini' }, { id: 'gpt-4.1' }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    },
  });

  assert.equal(capturedUrl, OPENAI_MODELS_ENDPOINT);
  assert.equal(capturedAuth, `Bearer ${testSecret}`);
  assert.equal(result.status, 'configured_and_reachable');
  assert.equal(result.configured, true);
  assert.equal(result.reachable, true);
  assert.equal(result.httpStatus, 200);
  assert.equal(result.modelCount, 2);
  assert.equal(JSON.stringify(result).includes(testSecret), false);
});

test('verifyOpenAIConnectivity classifies 401 authentication failure and scrubs echoed secret', async () => {
  const testSecret = 'sk-proj-invalid9876543210';
  const result = await verifyOpenAIConnectivity({
    env: { OPENAI_API_KEY: testSecret },
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          error: {
            message: `Incorrect API key provided: ${testSecret}.`,
            type: 'invalid_request_error',
            code: 'invalid_api_key',
          },
        }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      ),
  });

  assert.equal(result.status, 'authentication_failure');
  assert.equal(result.configured, true);
  assert.equal(result.reachable, false);
  assert.equal(result.httpStatus, 401);
  assert.equal(result.errorCode, 'invalid_api_key');
  assert.equal(JSON.stringify(result).includes(testSecret), false);
});

test('verifyOpenAIConnectivity classifies 429 insufficient_quota and network failures accurately', async () => {
  const testSecret = 'sk-proj-quota9876543210';
  const quotaResult = await verifyOpenAIConnectivity({
    env: { OPENAI_API_KEY: testSecret },
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          error: {
            message: 'You exceeded your current quota, please check your plan and billing details.',
            type: 'insufficient_quota',
            code: 'insufficient_quota',
          },
        }),
        { status: 429, headers: { 'Content-Type': 'application/json' } }
      ),
  });

  assert.equal(quotaResult.status, 'insufficient_quota');
  assert.equal(quotaResult.httpStatus, 429);
  assert.equal(quotaResult.reachable, false);

  const networkResult = await verifyOpenAIConnectivity({
    env: { OPENAI_API_KEY: testSecret },
    fetchImpl: async () => {
      throw new Error(`Connection reset with header Bearer ${testSecret}`);
    },
  });

  assert.equal(networkResult.status, 'network_error');
  assert.equal(networkResult.httpStatus, 502);
  assert.equal(networkResult.reachable, false);
  assert.equal(JSON.stringify(networkResult).includes(testSecret), false);
  assert.equal(scrubOpenAISecret(`leak ${testSecret}`, testSecret).includes(testSecret), false);
});

test('GET /api/v1/integrations/openai/verify enforces auth & admin RBAC on Express and Netlify handler', async () => {
  const http = await import('node:http');
  const { createSentinelApp } = await import('../../server.ts');
  const { handler } = await import('../../netlify/functions/api.ts');
  const { DEMO_ORG_ID } = await import('../../src/lib/demoSeed.ts');

  const app = await createSentinelApp({ serveFrontend: false });
  const srv = http.createServer(app);
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));

  try {
    const addr = srv.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    const unauthRes = await fetch(`${baseUrl}/api/v1/integrations/openai/verify`);
    assert.equal(unauthRes.status, 401);

    const viewerRes = await fetch(`${baseUrl}/api/v1/integrations/openai/verify?orgId=${DEMO_ORG_ID}`, {
      headers: {
        'x-sentinel-demo-org': DEMO_ORG_ID,
        'x-sentinel-demo-actor-uid': 'demo_viewer_uid',
      },
    });
    assert.equal(viewerRes.status, 403);

    const prevKey = process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    try {
      const adminRes = await fetch(`${baseUrl}/api/v1/integrations/openai/verify?orgId=${DEMO_ORG_ID}`, {
        headers: { 'x-sentinel-demo-org': DEMO_ORG_ID },
      });
      const adminBody = (await adminRes.json()) as {
        status: string;
        configured: boolean;
        reachable: boolean;
        errorCode?: string;
      };
      assert.equal(adminRes.status, 503);
      assert.equal(adminBody.status, 'missing_configuration');
      assert.equal(adminBody.configured, false);
      assert.equal(adminBody.reachable, false);

      const nfRes = (await handler(
        {
          httpMethod: 'GET',
          path: '/.netlify/functions/api/v1/integrations/openai/verify',
          rawUrl: `https://sentinelsoftware.netlify.app/.netlify/functions/api/v1/integrations/openai/verify?orgId=${DEMO_ORG_ID}`,
          rawQuery: `orgId=${DEMO_ORG_ID}`,
          queryStringParameters: { orgId: DEMO_ORG_ID },
          headers: {
            host: 'sentinelsoftware.netlify.app',
            'x-sentinel-demo-org': DEMO_ORG_ID,
          },
          multiValueHeaders: {},
          body: null,
          isBase64Encoded: false,
        } as unknown as Parameters<typeof handler>[0],
        { callbackWaitsForEmptyEventLoop: false } as unknown as Parameters<typeof handler>[1]
      )) as { statusCode: number; body: string };

      assert.equal(nfRes.statusCode, 503);
      const nfJson = JSON.parse(nfRes.body) as { status: string; configured: boolean; reachable: boolean };
      assert.equal(nfJson.status, 'missing_configuration');
      assert.equal(nfJson.configured, false);
      assert.equal(nfJson.reachable, false);
    } finally {
      if (prevKey !== undefined) {
        process.env.OPENAI_API_KEY = prevKey;
      }
    }
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});
