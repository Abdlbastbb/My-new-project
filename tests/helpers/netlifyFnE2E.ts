import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { HandlerEvent, HandlerContext } from '@netlify/functions';
import {
  clearDynamicPayPalConfigCache,
  setTestBlobStoreOverride,
  type BlobStoreLike,
} from '../../server/billing/persistenceStore.ts';
import { DEMO_AGENT_KEYS, DEMO_ORG_ID, createDemoWorkspaceState } from '../../src/lib/demoSeed.ts';
import { handler } from '../../netlify/functions/api.ts';

function createMemoryBlobs(): BlobStoreLike {
  const store = new Map<string, string>();
  return {
    async get(key: string, options?: { type?: 'json' | 'text' }) {
      const raw = store.get(key);
      if (raw === undefined) return null;
      return options?.type === 'text' ? raw : JSON.parse(raw);
    },
    async setJSON(key: string, value: unknown) {
      store.set(key, JSON.stringify(value));
    },
  };
}

function makeEvent(params: {
  httpMethod: string;
  path: string;
  rawQuery?: string;
  headers?: Record<string, string>;
  body?: unknown;
  rawBodyString?: string;
  isBase64Encoded?: boolean;
}): HandlerEvent {
  const rawBody =
    params.rawBodyString !== undefined
      ? params.rawBodyString
      : params.body !== undefined
        ? JSON.stringify(params.body)
        : null;
  const body =
    rawBody !== null && params.isBase64Encoded
      ? Buffer.from(rawBody, 'utf8').toString('base64')
      : rawBody;
  const queryStringParameters: Record<string, string> = {};
  if (params.rawQuery) {
    const sp = new URLSearchParams(params.rawQuery);
    for (const [k, v] of sp.entries()) queryStringParameters[k] = v;
  }
  return {
    rawUrl: `https://sentinelsoftware.netlify.app${params.path}${params.rawQuery ? `?${params.rawQuery}` : ''}`,
    rawQuery: params.rawQuery || '',
    path: params.path,
    httpMethod: params.httpMethod,
    headers: {
      host: 'sentinelsoftware.netlify.app',
      'x-forwarded-proto': 'https',
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(params.headers ?? {}),
    },
    multiValueHeaders: {},
    queryStringParameters,
    multiValueQueryStringParameters: {},
    body,
    isBase64Encoded: Boolean(params.isBase64Encoded),
  };
}

const dummyContext = {
  callbackWaitsForEmptyEventLoop: true,
} as HandlerContext;

async function invoke(params: Parameters<typeof makeEvent>[0]) {
  const res = await handler(makeEvent(params), dummyContext);
  assert.ok(res, 'Netlify function handler must return a response object');
  return res;
}

async function run() {
  const blobs = createMemoryBlobs();
  setTestBlobStoreOverride(blobs);

  const adminHeaders = {
    'x-sentinel-demo-org': DEMO_ORG_ID,
  };

  // 1. /.well-known/security.txt & health via Netlify redirect path
  const secRes = await invoke({
    httpMethod: 'GET',
    path: '/.netlify/functions/api/.well-known/security.txt',
  });
  assert.equal(secRes.statusCode, 200);
  assert.ok((secRes.body || '').includes('Contact:'));

  const healthRes = await invoke({
    httpMethod: 'GET',
    path: '/.netlify/functions/api',
  });
  assert.equal(healthRes.statusCode, 200);
  assert.equal(JSON.parse(healthRes.body || '{}').status, 'ok');

  // 2. Sync demo org into memory + @netlify/blobs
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
  const syncRes = await invoke({
    httpMethod: 'POST',
    path: '/.netlify/functions/api/v1/gateway/sync',
    headers: adminHeaders,
    body: {
      organization: seed.organization,
      members: seed.members,
      agents,
      policies: seed.policies,
      approvals: seed.approvals,
      resetRateLimits: true,
    },
  });
  assert.equal(syncRes.statusCode, 200);

  // 3. Provision LIVE plans dynamically + register LIVE HTTPS webhook via Netlify function routes
  const provRes = await invoke({
    httpMethod: 'POST',
    path: '/.netlify/functions/api/v1/billing/paypal/provision-plans',
    headers: adminHeaders,
    body: { orgId: DEMO_ORG_ID },
  });
  assert.equal(provRes.statusCode, 200);
  const provJson = JSON.parse(provRes.body || '{}') as {
    report: { oauthVerified: boolean; subscriptionsApiSupported: boolean; persistenceMode: string };
  };
  assert.equal(provJson.report.oauthVerified, true);
  assert.equal(provJson.report.subscriptionsApiSupported, true);
  assert.equal(provJson.report.persistenceMode, 'netlify_blobs');

  const regRes = await invoke({
    httpMethod: 'POST',
    path: '/.netlify/functions/api/v1/billing/paypal/register-webhook',
    headers: adminHeaders,
    body: { orgId: DEMO_ORG_ID, originUrl: 'https://sentinelsoftware.netlify.app' },
  });
  assert.equal(regRes.statusCode, 200);
  const regJson = JSON.parse(regRes.body || '{}') as {
    webhookId: string;
    webhookUrl: string;
    report: { webhookStatus: string };
  };
  assert.ok(regJson.webhookId);
  assert.equal(regJson.webhookUrl, 'https://sentinelsoftware.netlify.app/api/v1/billing/webhooks/paypal');
  assert.equal(regJson.report.webhookStatus, 'verified');

  // 4. Clear in-memory dynamic PayPal cache (simulate fresh serverless invocation) & verify catalog auto-enables
  clearDynamicPayPalConfigCache();
  const catRes = await invoke({
    httpMethod: 'GET',
    path: '/.netlify/functions/api/v1/billing/catalog',
  });
  assert.equal(catRes.statusCode, 200);
  const catJson = JSON.parse(catRes.body || '{}') as {
    capabilities: {
      environment: string;
      persistenceMode?: string;
      commercial: { allRequiredPlanIdsConfigured: boolean; purchasingEnabled: boolean };
    };
  };
  assert.equal(catJson.capabilities.environment, 'production');
  assert.equal(catJson.capabilities.persistenceMode, undefined);
  assert.equal(catJson.capabilities.commercial.allRequiredPlanIdsConfigured, true);
  assert.equal(catJson.capabilities.commercial.purchasingEnabled, true);

  // 5. Verify ACTIVE subscription & test webhook lookup via Netlify Blobs index (without custom_id)
  const verifyRes = await invoke({
    httpMethod: 'POST',
    path: '/.netlify/functions/api/v1/billing/paypal/verify-subscription',
    headers: adminHeaders,
    body: { orgId: DEMO_ORG_ID, subscriptionId: 'I-E2EACTIVE0001' },
  });
  assert.equal(verifyRes.statusCode, 200);
  assert.equal(JSON.parse(verifyRes.body || '{}').activated, true);

  const now = Date.now();
  const whFailRes = await invoke({
    httpMethod: 'POST',
    path: '/.netlify/functions/api/v1/billing/webhooks/paypal',
    headers: {
      'paypal-transmission-id': `tx_nf_fail_${now}`,
      'paypal-transmission-time': new Date(now).toISOString(),
      'paypal-transmission-sig': 'VALID_PAYPAL_SIG',
      'paypal-cert-url': 'https://api.paypal.com/v1/notifications/certs/CERT-LIVE-1',
      'paypal-auth-algo': 'SHA256withRSA',
    },
    rawBodyString: JSON.stringify({
      id: `WH_NF_FAIL_${now}`,
      event_type: 'BILLING.SUBSCRIPTION.PAYMENT.FAILED',
      create_time: new Date(now).toISOString(),
      resource: {
        id: 'I-E2EACTIVE0001',
        billing_info: {
          last_failed_payment: { amount: { value: '39.00', currency_code: 'USD' } },
        },
      },
    }),
  });
  assert.equal(whFailRes.statusCode, 200);
  assert.equal(JSON.parse(whFailRes.body || '{}').status, 'past_due');

  const whReactRes = await invoke({
    httpMethod: 'POST',
    path: '/.netlify/functions/api/v1/billing/webhooks/paypal',
    isBase64Encoded: true,
    headers: {
      'paypal-transmission-id': `tx_nf_react_${now}`,
      'paypal-transmission-time': new Date(now + 1000).toISOString(),
      'paypal-transmission-sig': 'VALID_PAYPAL_SIG',
      'paypal-cert-url': 'https://api.paypal.com/v1/notifications/certs/CERT-LIVE-1',
      'paypal-auth-algo': 'SHA256withRSA',
    },
    rawBodyString: JSON.stringify({
      id: `WH_NF_REACT_${now}`,
      event_type: 'BILLING.SUBSCRIPTION.RE-ACTIVATED',
      create_time: new Date(now + 1000).toISOString(),
      resource: {
        id: 'I-E2EACTIVE0001',
        status: 'ACTIVE',
      },
    }),
  });
  assert.equal(whReactRes.statusCode, 200);
  assert.equal(JSON.parse(whReactRes.body || '{}').status, 'active');

  // 6. Verify /api/v1/billing/webhooks/paypal Netlify redirect path, duplicate suppression, and signature/payload guards
  const whDupRes = await invoke({
    httpMethod: 'POST',
    path: '/api/v1/billing/webhooks/paypal',
    headers: {
      'paypal-transmission-id': `tx_nf_react_${now}`,
      'paypal-transmission-time': new Date(now + 1000).toISOString(),
      'paypal-transmission-sig': 'VALID_PAYPAL_SIG',
      'paypal-cert-url': 'https://api.paypal.com/v1/notifications/certs/CERT-LIVE-1',
      'paypal-auth-algo': 'SHA256withRSA',
    },
    rawBodyString: JSON.stringify({
      id: `WH_NF_REACT_${now}`,
      event_type: 'BILLING.SUBSCRIPTION.RE-ACTIVATED',
      create_time: new Date(now + 1000).toISOString(),
      resource: {
        id: 'I-E2EACTIVE0001',
        status: 'ACTIVE',
      },
    }),
  });
  assert.equal(whDupRes.statusCode, 200);
  assert.equal(JSON.parse(whDupRes.body || '{}').duplicate, true);

  const whBadSigRes = await invoke({
    httpMethod: 'POST',
    path: '/api/v1/billing/webhooks/paypal',
    headers: {
      'paypal-transmission-id': `tx_nf_bad_${now}`,
      'paypal-transmission-time': new Date(now + 1000).toISOString(),
      'paypal-transmission-sig': 'TAMPERED_SIG',
      'paypal-cert-url': 'https://api.paypal.com/v1/notifications/certs/CERT-LIVE-1',
      'paypal-auth-algo': 'SHA256withRSA',
    },
    rawBodyString: JSON.stringify({
      id: `WH_NF_BAD_${now}`,
      event_type: 'BILLING.SUBSCRIPTION.CANCELLED',
      create_time: new Date(now + 1000).toISOString(),
      resource: { id: 'I-E2EACTIVE0001', status: 'CANCELLED' },
    }),
  });
  assert.equal(whBadSigRes.statusCode, 401);
  assert.equal(
    (whBadSigRes.body || '').includes(process.env.PAYPAL_CLIENT_SECRET || 'ELiveNetlifySecret'),
    false,
    'PAYPAL_CLIENT_SECRET must never leak in error output'
  );

  const whBadJsonRes = await invoke({
    httpMethod: 'POST',
    path: '/api/v1/billing/webhooks/paypal',
    headers: {
      'paypal-transmission-id': `tx_nf_json_${now}`,
      'paypal-transmission-time': new Date(now + 1000).toISOString(),
      'paypal-transmission-sig': 'VALID_PAYPAL_SIG',
      'paypal-cert-url': 'https://api.paypal.com/v1/notifications/certs/CERT-LIVE-1',
      'paypal-auth-algo': 'SHA256withRSA',
    },
    rawBodyString: '{malformed-json',
  });
  assert.equal(whBadJsonRes.statusCode, 400);

  console.log('  [PASS] 3. Netlify Functions handler + Netlify Blobs persistence & webhooks verified');
}

run().catch((err) => {
  console.error('Netlify Function E2E failure:', err);
  process.exit(1);
});
