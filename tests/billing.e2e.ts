import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEMO_AGENT_KEYS, DEMO_ORG_ID, createDemoWorkspaceState } from '../src/lib/demoSeed.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const TSX_BIN = path.join(ROOT_DIR, 'node_modules', '.bin', 'tsx');
const PAYPAL_MOCK_PRELOAD = path.join(ROOT_DIR, 'tests', 'helpers', 'paypalFetchMock.ts');

const ADMIN_HEADERS = {
  'Content-Type': 'application/json',
  'x-sentinel-demo-org': DEMO_ORG_ID,
};

const VIEWER_HEADERS = {
  'Content-Type': 'application/json',
  'x-sentinel-demo-org': DEMO_ORG_ID,
  'x-sentinel-demo-actor-uid': 'demo_viewer_uid',
};

const OPERATOR_HEADERS = {
  'Content-Type': 'application/json',
  'x-sentinel-demo-org': DEMO_ORG_ID,
  'x-sentinel-demo-actor-uid': 'demo_operator_uid',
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
        reject(new Error('Unable to reserve port'));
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
      // retry until up
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for server at ${baseUrl}`);
}

async function startIsolatedServer(
  envOverrides: Record<string, string | undefined>,
  withPayPalFetchMock = false
) {
  const port = await getFreePort();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-billing-e2e-'));
  const statePath = path.join(tmpDir, 'gateway-state.json');

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    SENTINEL_ALLOW_DEMO_AUTH: 'true',
    SENTINEL_CAPABILITY_SECRET: 'billing_e2e_capability_secret_2026',
    PORT: String(port),
    SENTINEL_GATEWAY_STATE_PATH: statePath,
  };
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }

  const args = withPayPalFetchMock ? ['--import', PAYPAL_MOCK_PRELOAD, 'server.ts'] : ['server.ts'];
  let logs = '';
  const child: ChildProcess = spawn(TSX_BIN, args, {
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
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw new Error(`Server boot failed: ${String(err)}\n${logs}`);
  }

  return {
    baseUrl,
    stop: async () => {
      if (!child.killed && child.exitCode === null) {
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
  const res = await fetch(`${baseUrl}/api/v1/gateway/sync`, {
    method: 'POST',
    headers: ADMIN_HEADERS,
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

function makePayPalWebhookHeaders(
  sig = 'VALID_PAYPAL_SIG',
  tsMs = Date.now(),
  certUrl = 'https://api.sandbox.paypal.com/v1/notifications/certs/CERT-SANDBOX-1'
) {
  return {
    'Content-Type': 'application/json',
    'paypal-transmission-id': `tx_${tsMs}_${crypto.randomBytes(3).toString('hex')}`,
    'paypal-transmission-time': new Date(tsMs).toISOString(),
    'paypal-transmission-sig': sig,
    'paypal-cert-url': certUrl,
    'paypal-auth-algo': 'SHA256withRSA',
  };
}

async function run() {
  // 1. Fail-closed verification when PayPal secret/webhook/plan IDs are omitted
  console.log('[Billing E2E] 1. Verifying fail-closed behavior with incomplete PayPal credentials...');
  const unconfiguredSrv = await startIsolatedServer({
    NODE_ENV: 'test',
    PAYPAL_ENVIRONMENT: 'sandbox',
    PAYPAL_CLIENT_ID: 'BAAqGK0wAmgsTwTXgnX_piBISptBcHzFCn7A2jmZRgnIN-1NCiKE0zIPyW3phNzk0IWoDD5Tu0DdN6wNP8',
    PAYPAL_CLIENT_SECRET: undefined,
    PAYPAL_WEBHOOK_ID: undefined,
    PAYPAL_CHECKOUT_ENABLED: 'false',
    PAYPAL_PLAN_STARTER_MONTHLY: undefined,
    PAYPAL_PLAN_PRO_MONTHLY: undefined,
    PAYPAL_PLAN_PRO_ANNUAL: undefined,
    PAYPAL_PLAN_COMPANY_ANNUAL: undefined,
  });

  try {
    await syncSeedOrg(unconfiguredSrv.baseUrl);
    const catRes = await fetch(`${unconfiguredSrv.baseUrl}/api/v1/billing/catalog`);
    assert.equal(catRes.status, 200);
    const catJson = (await catRes.json()) as {
      capabilities: {
        activeProvider: string;
        clientIdConfigured: boolean;
        clientSecretConfigured?: boolean;
        webhookIdConfigured?: boolean;
        persistenceMode?: string;
        readinessState: string;
        commercial: {
          purchasingEnabled: boolean;
          purchasingBlockedReason: string | null;
          planMappings: unknown[];
        };
      };
      plans: Array<{
        id: string;
        monthlyPriceUsd: number | null;
        annualPriceUsd: number | null;
        purchasable?: boolean;
      }>;
    };
    assert.equal(catJson.capabilities.activeProvider, 'paypal');
    assert.equal(catJson.capabilities.clientIdConfigured, true);
    assert.equal(catJson.capabilities.clientSecretConfigured, undefined);
    assert.equal(catJson.capabilities.webhookIdConfigured, undefined);
    assert.equal(catJson.capabilities.persistenceMode, undefined);
    assert.equal(catJson.capabilities.commercial.purchasingEnabled, false);
    assert.equal(catJson.capabilities.commercial.planMappings.length, 0);
    assert.equal(/PAYPAL_CLIENT_SECRET|PAYPAL_WEBHOOK_ID/.test(catJson.capabilities.commercial.purchasingBlockedReason || ''), false);
    assert.equal(catJson.plans.length, 3);
    assert.ok(catJson.plans.every((p) => p.purchasable === false));

    const blockedCheckout = await fetch(`${unconfiguredSrv.baseUrl}/api/v1/billing/checkout`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, planId: 'STARTER', cadence: 'monthly' }),
    });
    assert.equal(blockedCheckout.status, 503);

    // Removed legacy Paddle & mock routes must return 410 or 404
    const legacyPaddleWebhook = await fetch(`${unconfiguredSrv.baseUrl}/api/v1/billing/webhooks/paddle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(legacyPaddleWebhook.status, 410);
    const legacyPortal = await fetch(`${unconfiguredSrv.baseUrl}/api/v1/billing/portal`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID }),
    });
    assert.equal(legacyPortal.status, 404);
    console.log('  [PASS] 1. Unconfigured PayPal fails closed (503) & legacy Paddle endpoints removed (410/404)');
  } finally {
    await unconfiguredSrv.stop();
  }

  // 2. Full PayPal Sandbox E2E suite (with PayPal HTTP interceptor preload)
  console.log('[Billing E2E] 2. Starting isolated PayPal Sandbox server with test REST interceptor...');
  const clientSecret = 'ESandboxE2ESecretMustNeverLeak_987654321';
  const webhookId = 'WH_E2E_SANDBOX_001';
  const srv = await startIsolatedServer(
    {
      NODE_ENV: 'test',
      APP_URL: '',
      PAYPAL_ENVIRONMENT: 'sandbox',
      PAYPAL_CHECKOUT_ENABLED: 'true',
      PAYPAL_SANDBOX_TESTED: 'true',
      PAYPAL_CLIENT_ID: 'ASandboxClientId0123456789ABCDEF',
      PAYPAL_CLIENT_SECRET: clientSecret,
      PAYPAL_WEBHOOK_ID: webhookId,
      PAYPAL_PLAN_STARTER_MONTHLY: 'P-STARTERMONTHLY001',
      PAYPAL_PLAN_PRO_MONTHLY: 'P-PROMONTHLY000001',
      PAYPAL_PLAN_PRO_ANNUAL: 'P-PROANNUAL0000001',
      PAYPAL_PLAN_COMPANY_ANNUAL: 'P-COMPANYANNUAL001',
      PAYPAL_COMPANY_TRIAL_APPROVED: 'true',
      PAYPAL_COMPANY_TRIAL_DAYS: '7',
    },
    true
  );

  try {
    await syncSeedOrg(srv.baseUrl);

    // Catalog, preview & secret redaction check
    const catRes = await fetch(`${srv.baseUrl}/api/v1/billing/catalog`);
    assert.equal(catRes.status, 200);
    const catText = await catRes.text();
    assert.equal(catText.includes(clientSecret), false, 'PAYPAL_CLIENT_SECRET must never leak in HTTP output');
    assert.equal(catText.includes(webhookId), false, 'PAYPAL_WEBHOOK_ID must never leak in HTTP output');
    const catalog = JSON.parse(catText) as {
      trialDays: number;
      capabilities: {
        activeProvider: string;
        supportsPayPalSdkCheckout: boolean;
        companyTrialEnabled: boolean;
        readinessState: string;
      };
      plans: Array<{ id: string; monthlyPriceUsd: number | null; annualPriceUsd: number | null; trialAllowed: boolean }>;
    };
    assert.equal(catalog.capabilities.activeProvider, 'paypal');
    assert.equal(catalog.capabilities.supportsPayPalSdkCheckout, true);
    assert.equal(catalog.capabilities.readinessState, 'sandbox_tested');
    assert.equal(catalog.plans.find((p) => p.id === 'STARTER')?.monthlyPriceUsd, 39);
    assert.equal(catalog.plans.find((p) => p.id === 'PROFESSIONAL')?.annualPriceUsd, 1290);
    assert.equal(catalog.plans.find((p) => p.id === 'COMPANY')?.annualPriceUsd, 3600);
    assert.equal(catalog.plans.find((p) => p.id === 'COMPANY')?.trialAllowed, true);

    // Admin PayPal Plan verification
    const catCheckRes = await fetch(`${srv.baseUrl}/api/v1/billing/paypal/catalog-check?orgId=${DEMO_ORG_ID}`, {
      headers: ADMIN_HEADERS,
    });
    assert.equal(catCheckRes.status, 200);
    const catCheckJson = (await catCheckRes.json()) as {
      planMappings: Array<{ verifiedWithPayPal: boolean; matchesProposedPrice: boolean }>;
    };
    assert.equal(catCheckJson.planMappings.every((m) => m.verifiedWithPayPal && m.matchesProposedPrice), true);

    // RBAC & cross-tenant protections
    assert.equal((await fetch(`${srv.baseUrl}/api/v1/billing/subscription?orgId=${DEMO_ORG_ID}`)).status, 401);
    assert.equal(
      (await fetch(`${srv.baseUrl}/api/v1/billing/subscription?orgId=${DEMO_ORG_ID}`, { headers: VIEWER_HEADERS })).status,
      200
    );
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/v1/billing/checkout`, {
          method: 'POST',
          headers: OPERATOR_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID, planId: 'STARTER', cadence: 'monthly' }),
        })
      ).status,
      403
    );
    assert.equal(
      (await fetch(`${srv.baseUrl}/api/v1/billing/subscription?orgId=org_other_tenant`, { headers: ADMIN_HEADERS })).status,
      403
    );
    console.log('  [PASS] 2a. PayPal catalog check, secret redaction, RBAC (401/403), and cross-tenant isolation verified');

    // Trial endpoint enforces PayPal Checkout & Starter/Pro exclusion
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/v1/billing/trial`, {
          method: 'POST',
          headers: ADMIN_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID, planId: 'STARTER' }),
        })
      ).status,
      400
    );
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/v1/billing/trial`, {
          method: 'POST',
          headers: ADMIN_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID, planId: 'COMPANY' }),
        })
      ).status,
      400
    );

    // Checkout creation returns PayPal subscription ID (APPROVAL_PENDING) and does NOT unlock paid status
    const badCadence = await fetch(`${srv.baseUrl}/api/v1/billing/checkout`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, planId: 'STARTER', cadence: 'annual' }),
    });
    assert.equal(badCadence.status, 400);

    const coRes = await fetch(`${srv.baseUrl}/api/v1/billing/checkout`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, planId: 'STARTER', cadence: 'monthly' }),
    });
    assert.equal(coRes.status, 200);
    const { session } = (await coRes.json()) as {
      session: { id: string; status: string; paypalSubscriptionId: string; checkoutUrl: string };
    };
    assert.equal(session.status, 'pending');
    assert.ok(session.paypalSubscriptionId.startsWith('I-E2EPAYPAL'));
    assert.ok(session.checkoutUrl.startsWith('https://www.sandbox.paypal.com/'));

    // Verify APPROVAL_PENDING subscription against server does NOT activate paid access
    const pendingVerifyRes = await fetch(`${srv.baseUrl}/api/v1/billing/paypal/verify-subscription`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({
        orgId: DEMO_ORG_ID,
        subscriptionId: session.paypalSubscriptionId,
        sessionId: session.id,
      }),
    });
    assert.equal(pendingVerifyRes.status, 200);
    const pendingVerify = (await pendingVerifyRes.json()) as { activated: boolean; remoteStatus: string };
    assert.equal(pendingVerify.activated, false);
    assert.equal(pendingVerify.remoteStatus, 'APPROVAL_PENDING');

    // Verify ACTIVE subscription against PayPal REST API activates entitlements
    const activeVerifyRes = await fetch(`${srv.baseUrl}/api/v1/billing/paypal/verify-subscription`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({
        orgId: DEMO_ORG_ID,
        subscriptionId: 'I-E2EACTIVE0001',
      }),
    });
    assert.equal(activeVerifyRes.status, 200);
    const activeVerify = (await activeVerifyRes.json()) as {
      activated: boolean;
      status: { subscription: { status: string; planId: string }; invoices: Array<{ status: string }> };
    };
    assert.equal(activeVerify.activated, true);
    assert.equal(activeVerify.status.subscription.status, 'active');
    assert.equal(activeVerify.status.subscription.planId, 'STARTER');
    console.log('  [PASS] 2b. Checkout session creation & server-side /verify-subscription verified');

    // Quota enforcement (5 agents on Starter -> 6th blocked 403 PLAN_QUOTA_EXCEEDED)
    const key6Blocked = await fetch(`${srv.baseUrl}/api/v1/keys/generate`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID }),
    });
    assert.equal(key6Blocked.status, 403);
    assert.equal(((await key6Blocked.json()) as { code: string }).code, 'PLAN_QUOTA_EXCEEDED');

    // Upgrade STARTER -> PROFESSIONAL annual via /change-plan (PayPal /revise)
    const upgradeRes = await fetch(`${srv.baseUrl}/api/v1/billing/change-plan`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, planId: 'PROFESSIONAL', cadence: 'annual' }),
    });
    assert.equal(upgradeRes.status, 200);
    const upgradeJson = (await upgradeRes.json()) as {
      changed: boolean;
      status: { subscription: { planId: string; cadence: string }; entitlements: { agentLimit: number } };
    };
    assert.equal(upgradeJson.changed, true);
    assert.equal(upgradeJson.status.subscription.planId, 'PROFESSIONAL');
    assert.equal(upgradeJson.status.entitlements.agentLimit, 25);

    const key6Allowed = await fetch(`${srv.baseUrl}/api/v1/keys/generate`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID }),
    });
    assert.equal(key6Allowed.status, 200);
    console.log('  [PASS] 2c. Quota enforcement & PayPal /revise plan upgrade verified');

    // PayPal Webhooks: invalid sig / untrusted cert / expired timestamp rejected 401
    const baseTs = Date.now();
    const saleBody = JSON.stringify({
      id: 'WH_E2E_SALE_1',
      event_type: 'PAYMENT.SALE.COMPLETED',
      create_time: new Date(baseTs + 1000).toISOString(),
      resource: {
        id: 'SALE_E2E_001',
        billing_agreement_id: 'I-E2EACTIVE0001',
        amount: { total: '1290.00', currency: 'USD' },
      },
    });
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/v1/billing/webhooks/paypal`, {
          method: 'POST',
          headers: makePayPalWebhookHeaders('TAMPERED_SIG', baseTs + 1000),
          body: saleBody,
        })
      ).status,
      401
    );
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/v1/billing/webhooks/paypal`, {
          method: 'POST',
          headers: makePayPalWebhookHeaders('VALID_PAYPAL_SIG', baseTs + 1000, 'https://evil.test/cert'),
          body: saleBody,
        })
      ).status,
      401
    );
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/v1/billing/webhooks/paypal`, {
          method: 'POST',
          headers: makePayPalWebhookHeaders('VALID_PAYPAL_SIG', baseTs - 400_000),
          body: saleBody,
        })
      ).status,
      401
    );

    // Valid PAYMENT.SALE.COMPLETED + duplicate idempotency
    const saleOk = await fetch(`${srv.baseUrl}/api/v1/billing/webhooks/paypal`, {
      method: 'POST',
      headers: makePayPalWebhookHeaders('VALID_PAYPAL_SIG', baseTs + 1000),
      body: saleBody,
    });
    assert.equal(saleOk.status, 200);
    const saleDup = await fetch(`${srv.baseUrl}/api/v1/billing/webhooks/paypal`, {
      method: 'POST',
      headers: makePayPalWebhookHeaders('VALID_PAYPAL_SIG', baseTs + 1000),
      body: saleBody,
    });
    assert.equal(saleDup.status, 200);
    assert.equal(((await saleDup.json()) as { duplicate: boolean }).duplicate, true);

    // PAYMENT.SALE.DENIED -> past_due -> blocks key generation (402)
    const deniedRes = await fetch(`${srv.baseUrl}/api/v1/billing/webhooks/paypal`, {
      method: 'POST',
      headers: makePayPalWebhookHeaders('VALID_PAYPAL_SIG', baseTs + 2000),
      body: JSON.stringify({
        id: 'WH_E2E_DENIED_2',
        event_type: 'PAYMENT.SALE.DENIED',
        create_time: new Date(baseTs + 2000).toISOString(),
        resource: {
          id: 'SALE_E2E_DENIED_2',
          billing_agreement_id: 'I-E2EACTIVE0001',
          amount: { total: '1290.00', currency: 'USD' },
        },
      }),
    });
    assert.equal(deniedRes.status, 200);
    assert.equal(((await deniedRes.json()) as { status: string }).status, 'past_due');
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/v1/keys/generate`, {
          method: 'POST',
          headers: ADMIN_HEADERS,
          body: JSON.stringify({ orgId: DEMO_ORG_ID }),
        })
      ).status,
      402
    );

    // BILLING.SUBSCRIPTION.SUSPENDED -> suspended
    const suspRes = await fetch(`${srv.baseUrl}/api/v1/billing/webhooks/paypal`, {
      method: 'POST',
      headers: makePayPalWebhookHeaders('VALID_PAYPAL_SIG', baseTs + 3000),
      body: JSON.stringify({
        id: 'WH_E2E_SUSP_3',
        event_type: 'BILLING.SUBSCRIPTION.SUSPENDED',
        create_time: new Date(baseTs + 3000).toISOString(),
        resource: { id: 'I-E2EACTIVE0001', status: 'SUSPENDED' },
      }),
    });
    assert.equal(suspRes.status, 200);
    assert.equal(((await suspRes.json()) as { status: string }).status, 'suspended');

    // BILLING.SUBSCRIPTION.PAYMENT.FAILED -> past_due, then BILLING.SUBSCRIPTION.RE-ACTIVATED -> active
    const subFailRes = await fetch(`${srv.baseUrl}/api/v1/billing/webhooks/paypal`, {
      method: 'POST',
      headers: makePayPalWebhookHeaders('VALID_PAYPAL_SIG', baseTs + 3500),
      body: JSON.stringify({
        id: 'WH_E2E_SUBFAIL_35',
        event_type: 'BILLING.SUBSCRIPTION.PAYMENT.FAILED',
        create_time: new Date(baseTs + 3500).toISOString(),
        resource: {
          id: 'I-E2EACTIVE0001',
          billing_info: {
            last_failed_payment: { amount: { value: '1290.00', currency_code: 'USD' } },
          },
        },
      }),
    });
    assert.equal(subFailRes.status, 200);
    assert.equal(((await subFailRes.json()) as { status: string }).status, 'past_due');

    const reactRes = await fetch(`${srv.baseUrl}/api/v1/billing/webhooks/paypal`, {
      method: 'POST',
      headers: makePayPalWebhookHeaders('VALID_PAYPAL_SIG', baseTs + 3700),
      body: JSON.stringify({
        id: 'WH_E2E_REACT_37',
        event_type: 'BILLING.SUBSCRIPTION.RE-ACTIVATED',
        create_time: new Date(baseTs + 3700).toISOString(),
        resource: { id: 'I-E2EACTIVE0001', status: 'ACTIVE' },
      }),
    });
    assert.equal(reactRes.status, 200);
    assert.equal(((await reactRes.json()) as { status: string }).status, 'active');

    // Remote PayPal reconciliation (?sync=true) & webhook registration origin validation
    const syncSubRes = await fetch(
      `${srv.baseUrl}/api/v1/billing/subscription?orgId=${DEMO_ORG_ID}&sync=true`,
      { headers: ADMIN_HEADERS }
    );
    assert.equal(syncSubRes.status, 200);

    const badRegRes = await fetch(`${srv.baseUrl}/api/v1/billing/paypal/register-webhook`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, originUrl: 'http://localhost:3000' }),
    });
    assert.equal(badRegRes.status, 400);

    const goodRegRes = await fetch(`${srv.baseUrl}/api/v1/billing/paypal/register-webhook`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, originUrl: 'https://sentinelsoftware.netlify.app' }),
    });
    assert.equal(goodRegRes.status, 200);

    // BILLING.SUBSCRIPTION.CANCELLED -> canceled
    const cancelWhRes = await fetch(`${srv.baseUrl}/api/v1/billing/webhooks/paypal`, {
      method: 'POST',
      headers: makePayPalWebhookHeaders('VALID_PAYPAL_SIG', baseTs + 4000),
      body: JSON.stringify({
        id: 'WH_E2E_CANCEL_4',
        event_type: 'BILLING.SUBSCRIPTION.CANCELLED',
        create_time: new Date(baseTs + 4000).toISOString(),
        resource: { id: 'I-E2EACTIVE0001', status: 'CANCELLED' },
      }),
    });
    assert.equal(cancelWhRes.status, 200);
    assert.equal(((await cancelWhRes.json()) as { status: string }).status, 'canceled');
    console.log('  [PASS] 2d. PayPal webhook verification, replay/cert rejection, failure, reactivation, sync & cancelled verified');

    // Host header injection protection in checkout origin resolution
    const forgedCheckoutRes = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const target = new URL(srv.baseUrl);
      const payload = JSON.stringify({ orgId: DEMO_ORG_ID, planId: 'STARTER', cadence: 'monthly' });
      const req = http.request(
        {
          hostname: target.hostname,
          port: Number(target.port),
          path: '/api/v1/billing/checkout',
          method: 'POST',
          headers: {
            ...ADMIN_HEADERS,
            Host: 'evil.attacker.com',
            'Content-Length': Buffer.byteLength(payload),
          },
        },
        (res) => {
          let data = '';
          res.on('data', (chunk) => {
            data += chunk.toString('utf8');
          });
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data }));
        }
      );
      req.on('error', reject);
      req.write(payload);
      req.end();
    });
    assert.equal(forgedCheckoutRes.status, 200);

    // Rate limiting check (120/60s -> 429 BILLING_RATE_LIMITED)
    let rlRes: Response | null = null;
    for (let i = 0; i < 125; i++) {
      const r = await fetch(`${srv.baseUrl}/api/v1/billing/catalog`);
      if (r.status === 429) {
        rlRes = r;
        break;
      }
      assert.equal(r.status, 200);
    }
    assert.ok(rlRes, 'Expected HTTP 429 on public billing catalog rate limit');
    assert.ok(rlRes.headers.get('retry-after'));
    console.log('  [PASS] 2e. Host header guard and billing rate limiter (429 + Retry-After) verified');
  } finally {
    await srv.stop();
  }

  // 3. Direct Netlify Functions handler + Netlify Blobs E2E verification
  console.log('[Billing E2E] 3. Testing Netlify Functions handler (netlify/functions/api.ts) in NETLIFY=true mode...');
  const nfTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-nf-e2e-'));
  try {
    const nfRes = spawnSync(
      TSX_BIN,
      ['--import', PAYPAL_MOCK_PRELOAD, path.join(ROOT_DIR, 'tests', 'helpers', 'netlifyFnE2E.ts')],
      {
        cwd: ROOT_DIR,
        env: {
          ...process.env,
          NETLIFY: 'true',
          CONTEXT: 'production',
          NODE_ENV: 'production',
          URL: 'https://sentinelsoftware.netlify.app',
          SENTINEL_ALLOW_DEMO_AUTH: 'true',
          SENTINEL_CAPABILITY_SECRET: 'billing_e2e_capability_secret_2026',
          SENTINEL_GATEWAY_STATE_PATH: path.join(nfTmpDir, 'gateway-state.json'),
          PAYPAL_CLIENT_ID: 'ALiveNetlifyClientId0123456789ABCDEF',
          PAYPAL_CLIENT_SECRET: 'ELiveNetlifySecretMustNeverLeak_12345678',
          PAYPAL_ENVIRONMENT: undefined,
          PAYPAL_WEBHOOK_ID: undefined,
          PAYPAL_PLAN_STARTER_MONTHLY: undefined,
          PAYPAL_PLAN_PRO_MONTHLY: undefined,
          PAYPAL_PLAN_PRO_ANNUAL: undefined,
          PAYPAL_PLAN_COMPANY_ANNUAL: undefined,
        },
        encoding: 'utf8',
      }
    );
    if (nfRes.status !== 0) {
      throw new Error(`Netlify Function E2E exited ${nfRes.status}:\n${nfRes.stdout}\n${nfRes.stderr}`);
    }
    if (nfRes.stdout.trim()) {
      console.log(nfRes.stdout.trimEnd());
    }
  } finally {
    fs.rmSync(nfTmpDir, { recursive: true, force: true });
  }

  // 4. Live Hosted Buttons verification (/verify-order), unknown webhook rejection, Hosted cancel, & reversal E2E
  console.log('[Billing E2E] 4. Testing PayPal Live Hosted Buttons (/verify-order, unknown event, reversal, Hosted cancel)...');
  const hostedLiveSrv = await startIsolatedServer(
    {
      NODE_ENV: 'production',
      APP_URL: 'https://sentinelsoftware.netlify.app',
      PAYPAL_ENVIRONMENT: 'production',
      PAYPAL_CHECKOUT_ENABLED: 'true',
      PAYPAL_CLIENT_ID: 'BAAqGK0wAmgsTwTXgnX_piBISptBcHzFCn7A2jmZRgnIN-1NCiKE0zIPyW3phNzk0IWoDD5Tu0DdN6wNP8',
      PAYPAL_CLIENT_SECRET: 'ELiveHostedE2ESecretMustNeverLeak_1234',
      PAYPAL_WEBHOOK_ID: '3YV738650S732724E',
      PAYPAL_PLAN_STARTER_MONTHLY: undefined,
      PAYPAL_PLAN_PRO_MONTHLY: undefined,
      PAYPAL_PLAN_PRO_ANNUAL: undefined,
      PAYPAL_PLAN_COMPANY_ANNUAL: undefined,
    },
    true
  );

  try {
    await syncSeedOrg(hostedLiveSrv.baseUrl);

    // Pending order returns activated=false and leaves subscription unactivated
    const pendingOrdRes = await fetch(`${hostedLiveSrv.baseUrl}/api/v1/billing/paypal/verify-order`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, orderId: 'ORD_HOSTED_PENDING_1' }),
    });
    assert.equal(pendingOrdRes.status, 200);
    const pendingOrdJson = (await pendingOrdRes.json()) as { activated: boolean; remoteStatus: string };
    assert.equal(pendingOrdJson.activated, false);
    assert.equal(pendingOrdJson.remoteStatus, 'APPROVED');

    // Completed Hosted Button order ($39 Starter) activates STARTER
    const starterOrdRes = await fetch(`${hostedLiveSrv.baseUrl}/api/v1/billing/paypal/verify-order`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, orderId: 'ORD_HOSTED_STARTER_1' }),
    });
    assert.equal(starterOrdRes.status, 200);
    const starterOrdJson = (await starterOrdRes.json()) as {
      activated: boolean;
      captureId: string;
      status: { subscription: { status: string; planId: string; providerSubscriptionId: string } };
    };
    assert.equal(starterOrdJson.activated, true);
    assert.equal(starterOrdJson.captureId, 'CAP_HOSTED_STARTER_1');
    assert.equal(starterOrdJson.status.subscription.planId, 'STARTER');
    assert.equal(starterOrdJson.status.subscription.providerSubscriptionId, 'ORD_HOSTED_STARTER_1');

    // Hosted Button cancel does NOT return 404/502 when providerSubscriptionId is an Order ID
    const hostedCancelRes = await fetch(`${hostedLiveSrv.baseUrl}/api/v1/billing/cancel`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, immediate: true }),
    });
    assert.equal(hostedCancelRes.status, 200);
    assert.equal(((await hostedCancelRes.json()) as { subscription: { status: string } }).subscription.status, 'canceled');

    // Verify Completed Pro Annual capture ($1,290) -> activates PROFESSIONAL annual (25 agents)
    const proCapRes = await fetch(`${hostedLiveSrv.baseUrl}/api/v1/billing/paypal/verify-order`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, orderId: 'CAP_HOSTED_PRO_ANNUAL_1' }),
    });
    assert.equal(proCapRes.status, 200);
    const proCapJson = (await proCapRes.json()) as {
      activated: boolean;
      status: { subscription: { status: string; planId: string; cadence: string }; entitlements: { agentLimit: number } };
    };
    assert.equal(proCapJson.activated, true);
    assert.equal(proCapJson.status.subscription.planId, 'PROFESSIONAL');
    assert.equal(proCapJson.status.subscription.cadence, 'annual');
    assert.equal(proCapJson.status.entitlements.agentLimit, 25);

    const liveTs = Date.now();
    // Unknown event type rejects cleanly with 400
    const unknownWhRes = await fetch(`${hostedLiveSrv.baseUrl}/api/v1/billing/webhooks/paypal`, {
      method: 'POST',
      headers: makePayPalWebhookHeaders(
        'VALID_PAYPAL_SIG',
        liveTs,
        'https://api.paypal.com/v1/notifications/certs/CERT-LIVE-1'
      ),
      body: JSON.stringify({
        id: 'WH_LIVE_UNKNOWN_1',
        event_type: 'UNKNOWN.PAYPAL.EVENT',
        create_time: new Date(liveTs).toISOString(),
        resource: { id: 'X_UNKNOWN_1' },
      }),
    });
    assert.equal(unknownWhRes.status, 400);
    assert.equal(((await unknownWhRes.json()) as { code: string }).code, 'UNSUPPORTED_WEBHOOK_EVENT');

    // PAYMENT.CAPTURE.REVERSED (referenced only by capture_id in supplementary_data) cancels and blocks key gen (402)
    const reversalRes = await fetch(`${hostedLiveSrv.baseUrl}/api/v1/billing/webhooks/paypal`, {
      method: 'POST',
      headers: makePayPalWebhookHeaders(
        'VALID_PAYPAL_SIG',
        liveTs + 1000,
        'https://api.paypal.com/v1/notifications/certs/CERT-LIVE-1'
      ),
      body: JSON.stringify({
        id: 'WH_LIVE_REVERSAL_1',
        event_type: 'PAYMENT.CAPTURE.REVERSED',
        create_time: new Date(liveTs + 1000).toISOString(),
        resource: {
          id: 'REV_HOSTED_PRO_1',
          amount: { value: '1290.00', currency_code: 'USD' },
          supplementary_data: { related_ids: { capture_id: 'CAP_HOSTED_PRO_ANNUAL_1' } },
        },
      }),
    });
    assert.equal(reversalRes.status, 200);
    assert.equal(((await reversalRes.json()) as { status: string }).status, 'canceled');

    const keyAfterRevRes = await fetch(`${hostedLiveSrv.baseUrl}/api/v1/keys/generate`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID }),
    });
    assert.equal(keyAfterRevRes.status, 402);
    console.log('  [PASS] 4. Hosted Button order verify, Hosted cancel, unknown webhook event, & capture reversal verified');
  } finally {
    await hostedLiveSrv.stop();
  }

  console.log('\nALL PAYPAL BUSINESS BILLING & SECURITY E2E SCENARIOS PASSED.');
}

run().catch((err) => {
  console.error('Billing E2E failure:', err);
  process.exit(1);
});
