import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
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

const MOCK_WEBHOOK_SECRET = 'test_mock_webhook_hmac_secret_2026';

function signMockWebhook(rawBody: string, timestampMs = Date.now()): string {
  const sig = crypto
    .createHmac('sha256', MOCK_WEBHOOK_SECRET)
    .update(`${timestampMs}.${rawBody}`, 'utf8')
    .digest('hex');
  return `t=${timestampMs},v1=${sig}`;
}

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

async function startIsolatedServer(envOverrides: Record<string, string | undefined>) {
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

  let logs = '';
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

async function run() {
  console.log('[Billing E2E] Starting isolated non-production server with mock provider + Company trial approved...');
  const srv = await startIsolatedServer({
    NODE_ENV: 'test',
    BILLING_PROVIDER: 'mock',
    APP_URL: '',
    SENTINEL_BILLING_MOCK_SECRET: MOCK_WEBHOOK_SECRET,
    PADDLE_COMPANY_TRIAL_APPROVED: 'true',
    PADDLE_COMPANY_TRIAL_DAYS: '7',
  });

  try {
    await syncSeedOrg(srv.baseUrl);

    // 1. Commercial catalog check ($39 / $129 & $1,290 / $3,600) + preview endpoint
    const catRes = await fetch(`${srv.baseUrl}/api/v1/billing/catalog`);
    assert.equal(catRes.status, 200);
    const catalog = (await catRes.json()) as {
      trialDays: number;
      capabilities: {
        isMockProvider: boolean;
        configured: boolean;
        activeProvider: string;
        companyTrialEnabled: boolean;
      };
      plans: Array<{
        id: string;
        monthlyPriceUsd: number | null;
        annualPriceUsd: number | null;
        trialAllowed: boolean;
      }>;
    };
    assert.equal(catalog.plans.length, 3);
    assert.equal(catalog.trialDays, 7);
    assert.equal(catalog.capabilities.isMockProvider, true);
    assert.equal(catalog.capabilities.companyTrialEnabled, true);

    const starterPlan = catalog.plans.find((p) => p.id === 'STARTER');
    const proPlan = catalog.plans.find((p) => p.id === 'PROFESSIONAL');
    const companyPlan = catalog.plans.find((p) => p.id === 'COMPANY');

    assert.equal(starterPlan?.monthlyPriceUsd, 39);
    assert.equal(starterPlan?.annualPriceUsd, null);
    assert.equal(starterPlan?.trialAllowed, false);

    assert.equal(proPlan?.monthlyPriceUsd, 129);
    assert.equal(proPlan?.annualPriceUsd, 1290);
    assert.equal(proPlan?.trialAllowed, false);

    assert.equal(companyPlan?.monthlyPriceUsd, null);
    assert.equal(companyPlan?.annualPriceUsd, 3600);
    assert.equal(companyPlan?.trialAllowed, true);

    const previewProRes = await fetch(`${srv.baseUrl}/api/v1/billing/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ planId: 'PROFESSIONAL', cadence: 'annual', countryCode: 'US' }),
    });
    assert.equal(previewProRes.status, 200);
    const previewPro = (await previewProRes.json()) as {
      preview: { subtotalCents: number; totalCents: number; currency: string };
    };
    assert.equal(previewPro.preview.subtotalCents, 129000);
    assert.equal(previewPro.preview.currency, 'USD');

    // Unsupported cadence rejected
    const badCadencePreview = await fetch(`${srv.baseUrl}/api/v1/billing/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ planId: 'STARTER', cadence: 'annual' }),
    });
    assert.equal(badCadencePreview.status, 400);

    const sub0Res = await fetch(`${srv.baseUrl}/api/v1/billing/subscription?orgId=${DEMO_ORG_ID}`, {
      headers: ADMIN_HEADERS,
    });
    assert.equal(sub0Res.status, 200);
    const sub0 = (await sub0Res.json()) as {
      subscription: { status: string };
      invoices: unknown[];
      trialEligibility: { eligible: boolean };
    };
    assert.equal(sub0.subscription.status, 'none');
    assert.equal(sub0.invoices.length, 0);
    assert.equal(sub0.trialEligibility.eligible, true);
    console.log('  [PASS] 1. Exact 3-plan catalog ($39 / $129 & $1,290 / $3,600) and preview endpoint verified');

    // 2. RBAC & cross-tenant protections + Starter/Pro trial rejection
    const unauthRes = await fetch(`${srv.baseUrl}/api/v1/billing/subscription?orgId=${DEMO_ORG_ID}`);
    assert.equal(unauthRes.status, 401);

    const viewerRead = await fetch(`${srv.baseUrl}/api/v1/billing/subscription?orgId=${DEMO_ORG_ID}`, {
      headers: VIEWER_HEADERS,
    });
    assert.equal(viewerRead.status, 200);

    const viewerTrial = await fetch(`${srv.baseUrl}/api/v1/billing/trial`, {
      method: 'POST',
      headers: VIEWER_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, planId: 'COMPANY' }),
    });
    assert.equal(viewerTrial.status, 403);

    const opCheckout = await fetch(`${srv.baseUrl}/api/v1/billing/checkout`, {
      method: 'POST',
      headers: OPERATOR_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, planId: 'STARTER', cadence: 'monthly' }),
    });
    assert.equal(opCheckout.status, 403);

    const crossOrgRes = await fetch(`${srv.baseUrl}/api/v1/billing/subscription?orgId=org_foreign_tenant`, {
      headers: ADMIN_HEADERS,
    });
    assert.equal(crossOrgRes.status, 403);

    const starterTrialDenied = await fetch(`${srv.baseUrl}/api/v1/billing/trial`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, planId: 'STARTER' }),
    });
    assert.equal(starterTrialDenied.status, 400);

    const proTrialDenied = await fetch(`${srv.baseUrl}/api/v1/billing/trial`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, planId: 'PROFESSIONAL' }),
    });
    assert.equal(proTrialDenied.status, 400);
    console.log('  [PASS] 2. RBAC (401/403), cross-org isolation, and Starter/Pro trial denial (400) verified');

    // 3. Company-exclusive 7-day trial activation & anti-abuse re-claim prevention
    const trialRes = await fetch(`${srv.baseUrl}/api/v1/billing/trial`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, planId: 'COMPANY', cadence: 'annual' }),
    });
    assert.equal(trialRes.status, 200);
    const trialData = (await trialRes.json()) as {
      activated: boolean;
      status: {
        subscription: { status: string; planId: string; cadence: string; trialEndsAtMs: number };
        trial: { isTrialing: boolean; remainingDays: number };
        trialEligibility: { eligible: boolean };
      };
    };
    assert.equal(trialData.activated, true);
    assert.equal(trialData.status.subscription.status, 'trialing');
    assert.equal(trialData.status.subscription.planId, 'COMPANY');
    assert.equal(trialData.status.subscription.cadence, 'annual');
    assert.equal(trialData.status.trial.isTrialing, true);
    assert.ok(trialData.status.trial.remainingDays >= 6);
    assert.equal(trialData.status.trialEligibility.eligible, false);

    // Repeat trial claim on same org -> 409 TRIAL_ALREADY_USED
    const repeatTrialRes = await fetch(`${srv.baseUrl}/api/v1/billing/trial`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, planId: 'COMPANY' }),
    });
    assert.equal(repeatTrialRes.status, 409);
    console.log('  [PASS] 3. Company 7-day trial activated with countdown and repeat-claim blocked (409)');

    // 4. Trial expiration enforcement -> blocks new agent credential issuance (402)
    const expRes = await fetch(`${srv.baseUrl}/api/v1/billing/sandbox/simulate`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, action: 'expire_trial' }),
    });
    assert.equal(expRes.status, 200);
    const keyBlockedAfterTrialRes = await fetch(`${srv.baseUrl}/api/v1/keys/generate`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID }),
    });
    assert.equal(keyBlockedAfterTrialRes.status, 402);
    const keyBlockedBody = (await keyBlockedAfterTrialRes.json()) as { code: string };
    assert.equal(keyBlockedBody.code, 'SUBSCRIPTION_REQUIRED');
    console.log('  [PASS] 4. Expired trial transitions to expired and blocks key issuance (402)');

    // 5. Checkout session creation NEVER grants paid status before verified webhook
    const badCadenceCheckout = await fetch(`${srv.baseUrl}/api/v1/billing/checkout`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, planId: 'STARTER', cadence: 'annual' }),
    });
    assert.equal(badCadenceCheckout.status, 400);

    const coRes = await fetch(`${srv.baseUrl}/api/v1/billing/checkout`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, planId: 'STARTER', cadence: 'monthly' }),
    });
    assert.equal(coRes.status, 200);
    const { session } = (await coRes.json()) as {
      session: { id: string; status: string; amountCents: number; targetPlanId: string };
    };
    assert.equal(session.status, 'pending');
    assert.equal(session.amountCents, 3900);

    const afterCoStatusRes = await fetch(
      `${srv.baseUrl}/api/v1/billing/subscription?orgId=${DEMO_ORG_ID}`,
      { headers: ADMIN_HEADERS }
    );
    const afterCoStatus = (await afterCoStatusRes.json()) as {
      subscription: { status: string };
    };
    assert.equal(afterCoStatus.subscription.status, 'expired');
    console.log('  [PASS] 5. Checkout session enforces cadence rules and leaves status unactivated until webhook');

    // 6. Invalid webhook signature rejection (wrong HMAC)
    const baseTs = Date.now();
    const checkoutWebhookBody = JSON.stringify({
      id: 'mevt_checkout_001',
      type: 'checkout.completed',
      eventTimestampMs: baseTs + 100,
      orgId: DEMO_ORG_ID,
      planId: 'STARTER',
      cadence: 'monthly',
      providerCustomerId: 'mock_cus_1',
      providerSubscriptionId: 'mock_sub_1',
      providerInvoiceId: 'mock_inv_001',
      amountCents: 3900,
      checkoutSessionId: session.id,
    });
    const badSigRes = await fetch(`${srv.baseUrl}/api/v1/billing/webhooks/mock`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sentinel-mock-signature': `t=${Date.now()},v1=${'0'.repeat(64)}`,
      },
      body: checkoutWebhookBody,
    });
    assert.equal(badSigRes.status, 401);
    console.log('  [PASS] 6. Invalid webhook signature rejected with HTTP 401');

    // 7. Verified webhook payment activation + duplicate idempotency + stale out-of-order rejection
    const goodSigRes = await fetch(`${srv.baseUrl}/api/v1/billing/webhooks/mock`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sentinel-mock-signature': signMockWebhook(checkoutWebhookBody),
      },
      body: checkoutWebhookBody,
    });
    assert.equal(goodSigRes.status, 200);
    const goodSigJson = (await goodSigRes.json()) as {
      received: boolean;
      duplicate: boolean;
      status: string;
      planId: string;
    };
    assert.equal(goodSigJson.received, true);
    assert.equal(goodSigJson.duplicate, false);
    assert.equal(goodSigJson.status, 'active');
    assert.equal(goodSigJson.planId, 'STARTER');

    const dupRes = await fetch(`${srv.baseUrl}/api/v1/billing/webhooks/mock`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sentinel-mock-signature': signMockWebhook(checkoutWebhookBody),
      },
      body: checkoutWebhookBody,
    });
    assert.equal(dupRes.status, 200);
    assert.equal(((await dupRes.json()) as { duplicate: boolean }).duplicate, true);

    const staleBody = JSON.stringify({
      id: 'mevt_stale_cancel_000',
      type: 'subscription.canceled',
      eventTimestampMs: baseTs + 50,
      orgId: DEMO_ORG_ID,
      planId: 'STARTER',
      cadence: 'monthly',
    });
    const staleRes = await fetch(`${srv.baseUrl}/api/v1/billing/webhooks/mock`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sentinel-mock-signature': signMockWebhook(staleBody),
      },
      body: staleBody,
    });
    assert.equal(staleRes.status, 200);
    assert.equal(((await staleRes.json()) as { staleIgnored: boolean }).staleIgnored, true);
    console.log('  [PASS] 7. Verified webhook activation, idempotency, and stale-event guard verified');

    // 8. Failed payment -> past_due (402) -> renewal -> refund
    const failBody = JSON.stringify({
      id: 'mevt_fail_002',
      type: 'invoice.payment_failed',
      eventTimestampMs: baseTs + 200,
      orgId: DEMO_ORG_ID,
      planId: 'STARTER',
      cadence: 'monthly',
      providerInvoiceId: 'mock_inv_fail_002',
      amountCents: 3900,
    });
    const failRes = await fetch(`${srv.baseUrl}/api/v1/billing/webhooks/mock`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sentinel-mock-signature': signMockWebhook(failBody),
      },
      body: failBody,
    });
    assert.equal(failRes.status, 200);
    assert.equal(((await failRes.json()) as { status: string }).status, 'past_due');

    const keyBlockedPastDue = await fetch(`${srv.baseUrl}/api/v1/keys/generate`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID }),
    });
    assert.equal(keyBlockedPastDue.status, 402);

    const renewBody = JSON.stringify({
      id: 'mevt_renew_003',
      type: 'invoice.paid',
      eventTimestampMs: baseTs + 300,
      orgId: DEMO_ORG_ID,
      planId: 'STARTER',
      cadence: 'monthly',
      providerInvoiceId: 'mock_inv_renew_003',
      amountCents: 3900,
    });
    const renewRes = await fetch(`${srv.baseUrl}/api/v1/billing/webhooks/mock`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sentinel-mock-signature': signMockWebhook(renewBody),
      },
      body: renewBody,
    });
    assert.equal(renewRes.status, 200);
    assert.equal(((await renewRes.json()) as { status: string }).status, 'active');

    const refundBody = JSON.stringify({
      id: 'mevt_refund_004',
      type: 'invoice.refunded',
      eventTimestampMs: baseTs + 400,
      orgId: DEMO_ORG_ID,
      planId: 'STARTER',
      cadence: 'monthly',
      providerInvoiceId: 'mock_inv_renew_003',
      amountCents: 3900,
    });
    const refundRes = await fetch(`${srv.baseUrl}/api/v1/billing/webhooks/mock`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sentinel-mock-signature': signMockWebhook(refundBody),
      },
      body: refundBody,
    });
    assert.equal(refundRes.status, 200);
    console.log('  [PASS] 8. Payment failure (past_due/402), renewal recovery, and refund lifecycle verified');

    // 9. Plan quota enforcement, upgrade/downgrade & cancellation
    const seed5 = createDemoWorkspaceState();
    await fetch(`${srv.baseUrl}/api/v1/gateway/sync`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({
        organization: seed5.organization,
        members: seed5.members,
        agents: seed5.agents,
        policies: seed5.policies,
        approvals: seed5.approvals,
      }),
    });
    const key6BlockedRes = await fetch(`${srv.baseUrl}/api/v1/keys/generate`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID }),
    });
    assert.equal(key6BlockedRes.status, 403);
    assert.equal(((await key6BlockedRes.json()) as { code: string }).code, 'PLAN_QUOTA_EXCEEDED');

    // Company monthly rejected (annual-only)
    const badCompanyMonthly = await fetch(`${srv.baseUrl}/api/v1/billing/change-plan`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, planId: 'COMPANY', cadence: 'monthly' }),
    });
    assert.equal(badCompanyMonthly.status, 400);

    const upgradeRes = await fetch(`${srv.baseUrl}/api/v1/billing/change-plan`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, planId: 'PROFESSIONAL', cadence: 'annual' }),
    });
    assert.equal(upgradeRes.status, 200);
    const upgradeJson = (await upgradeRes.json()) as {
      status: { subscription: { planId: string; cadence: string }; entitlements: { agentLimit: number } };
    };
    assert.equal(upgradeJson.status.subscription.planId, 'PROFESSIONAL');
    assert.equal(upgradeJson.status.subscription.cadence, 'annual');
    assert.equal(upgradeJson.status.entitlements.agentLimit, 25);

    const key6AllowedRes = await fetch(`${srv.baseUrl}/api/v1/keys/generate`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID }),
    });
    assert.equal(key6AllowedRes.status, 200);

    // Downgrade conflict if 6 agents > STARTER 5 cap
    const sixAgents = [...seed5.agents, { ...seed5.agents[0], id: 'agt_sixth', name: 'Sixth Bot' }];
    await fetch(`${srv.baseUrl}/api/v1/gateway/sync`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({
        organization: seed5.organization,
        members: seed5.members,
        agents: sixAgents,
        policies: seed5.policies,
        approvals: seed5.approvals,
      }),
    });
    const downgradeConflict = await fetch(`${srv.baseUrl}/api/v1/billing/change-plan`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, planId: 'STARTER', cadence: 'monthly', effectiveAt: 'immediate' }),
    });
    assert.equal(downgradeConflict.status, 409);

    const cancelImm = await fetch(`${srv.baseUrl}/api/v1/billing/cancel`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, immediate: true, reason: 'E2E cleanup' }),
    });
    assert.equal(cancelImm.status, 200);
    assert.equal(
      ((await cancelImm.json()) as { subscription: { status: string } }).subscription.status,
      'canceled'
    );
    console.log('  [PASS] 9. Quota enforcement, cadence validation, plan upgrade/downgrade, and cancellation verified');

    // 9b. Host header injection on checkout redirect/origin URL fails closed to loopback fallback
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
    const forgedSession = (JSON.parse(forgedCheckoutRes.body) as { session: { checkoutUrl: string } }).session;
    assert.equal(forgedSession.checkoutUrl.includes('evil.attacker.com'), false, 'Untrusted Host header must never enter checkoutUrl');
    assert.ok(forgedSession.checkoutUrl.includes('127.0.0.1'), 'Expected safe loopback fallback origin in checkoutUrl');
    console.log('  [PASS] 9b. Forged Host header rejected cleanly in checkout origin resolution');
  } finally {
    await srv.stop();
  }

  // 10. Production mode + official Paddle Billing webhooks, price ID mapping, readiness states, and Company trial gating
  console.log('[Billing E2E] Starting isolated PRODUCTION server to verify Paddle readiness & HMAC webhooks...');
  const paddleSecret = 'pdl_ntfset_prod_test_secret_12345';
  const starterPriceId = 'pri_01jstartermonthly00001';
  const proMonthlyPriceId = 'pri_01jpromonthly0000002';
  const proAnnualPriceId = 'pri_01jproannual00000003';
  const companyAnnualPriceId = 'pri_01jcompanyannual0004';

  const prodSrv = await startIsolatedServer({
    NODE_ENV: 'production',
    BILLING_PROVIDER: 'mock', // MUST be rejected and fall back to paddle
    PADDLE_ENV: 'production',
    PADDLE_API_KEY: 'pdl_live_apikey_test_placeholder_000001',
    PADDLE_CLIENT_TOKEN: 'live_test_client_token_000001',
    PADDLE_WEBHOOK_SECRET: paddleSecret,
    PADDLE_PRICE_STARTER_MONTHLY: starterPriceId,
    PADDLE_PRICE_PRO_MONTHLY: proMonthlyPriceId,
    PADDLE_PRICE_PRO_ANNUAL: proAnnualPriceId,
    PADDLE_PRICE_COMPANY_ANNUAL: companyAnnualPriceId,
    PADDLE_PRICES_CONFIRMED: 'true',
    // PADDLE_LIVE_APPROVED deliberately omitted -> live_account_awaiting_approval
  });

  try {
    await syncSeedOrg(prodSrv.baseUrl);

    const prodCat = (await (await fetch(`${prodSrv.baseUrl}/api/v1/billing/catalog`)).json()) as {
      trialDays: number;
      capabilities: {
        isMockProvider: boolean;
        activeProvider: string;
        readinessState: string;
        companyTrialEnabled: boolean;
        commercial: { purchasingEnabled: boolean };
      };
    };
    assert.equal(prodCat.capabilities.isMockProvider, false);
    assert.equal(prodCat.capabilities.activeProvider, 'paddle');
    assert.equal(prodCat.capabilities.readinessState, 'live_account_awaiting_approval');
    assert.equal(prodCat.capabilities.commercial.purchasingEnabled, false);
    assert.equal(prodCat.capabilities.companyTrialEnabled, false);
    assert.equal(prodCat.trialDays, 0);

    // Company trial must be blocked (403) when PADDLE_COMPANY_TRIAL_APPROVED is not true
    const blockedCompanyTrial = await fetch(`${prodSrv.baseUrl}/api/v1/billing/trial`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, planId: 'COMPANY' }),
    });
    assert.equal(blockedCompanyTrial.status, 403);

    // Mock webhook & simulator strictly disabled in production
    const prodMockWebhook = await fetch(`${prodSrv.baseUrl}/api/v1/billing/webhooks/mock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-sentinel-mock-signature': 't=1,v1=deadbeef' },
      body: '{}',
    });
    assert.equal(prodMockWebhook.status, 403);
    assert.equal(((await prodMockWebhook.json()) as { code: string }).code, 'MOCK_DISABLED_IN_PRODUCTION');

    // Checkout blocked honestly when live_account_awaiting_approval
    const blockedLiveCheckout = await fetch(`${prodSrv.baseUrl}/api/v1/billing/checkout`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, planId: 'PROFESSIONAL', cadence: 'monthly' }),
    });
    assert.equal(blockedLiveCheckout.status, 503);

    // Verify authentic Paddle-Signature HMAC-SHA256 webhook with Price-ID fallback resolution (no custom_data.planId!)
    const signPaddle = (rawBody: string, tsSec = Math.floor(Date.now() / 1000)) => {
      const h1 = crypto
        .createHmac('sha256', paddleSecret)
        .update(`${tsSec}:${rawBody}`, 'utf8')
        .digest('hex');
      return `ts=${tsSec};h1=${h1}`;
    };

    const paddleCompletedBody = JSON.stringify({
      event_id: 'evt_paddle_txn_001',
      event_type: 'transaction.completed',
      occurred_at: new Date().toISOString(),
      data: {
        id: 'txn_paddle_001',
        customer_id: 'ctm_001',
        subscription_id: 'sub_001',
        currency_code: 'USD',
        items: [{ price: { id: proMonthlyPriceId }, quantity: 1 }],
        details: {
          totals: { subtotal: '12900', tax: '0', grand_total: '12900' },
        },
        payments: [
          {
            method_details: {
              type: 'card',
              card: { type: 'visa', last4: '4242' },
            },
          },
        ],
        custom_data: {
          orgId: DEMO_ORG_ID,
        },
      },
    });

    const paddleOk = await fetch(`${prodSrv.baseUrl}/api/v1/billing/webhooks/paddle`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Paddle-Signature': signPaddle(paddleCompletedBody),
      },
      body: paddleCompletedBody,
    });
    assert.equal(paddleOk.status, 200);
    const paddleJson = (await paddleOk.json()) as { status: string; planId: string; cadence: string };
    assert.equal(paddleJson.status, 'active');
    assert.equal(paddleJson.planId, 'PROFESSIONAL');
    assert.equal(paddleJson.cadence, 'monthly');

    // Verify invoice paymentMethodSummary recorded
    const statusAfterPaddle = (await (
      await fetch(`${prodSrv.baseUrl}/api/v1/billing/subscription?orgId=${DEMO_ORG_ID}`, {
        headers: ADMIN_HEADERS,
      })
    ).json()) as {
      subscription: { lastPaymentMethodSummary: string | null };
      invoices: Array<{ providerInvoiceId: string; paymentMethodSummary: string | null }>;
    };
    assert.equal(statusAfterPaddle.subscription.lastPaymentMethodSummary, 'VISA •••• 4242');
    assert.equal(
      statusAfterPaddle.invoices.find((i) => i.providerInvoiceId === 'txn_paddle_001')
        ?.paymentMethodSummary,
      'VISA •••• 4242'
    );

    // Tampered Paddle signature fails closed 401
    const paddleBad = await fetch(`${prodSrv.baseUrl}/api/v1/billing/webhooks/paddle`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Paddle-Signature': `ts=${Math.floor(Date.now() / 1000)};h1=${'f'.repeat(64)}`,
      },
      body: paddleCompletedBody,
    });
    assert.equal(paddleBad.status, 401);

    // Paddle subscription.past_due -> blocks new keys (402)
    const paddlePastDueBody = JSON.stringify({
      event_id: 'evt_paddle_past_due_002',
      event_type: 'subscription.past_due',
      occurred_at: new Date(Date.now() + 2000).toISOString(),
      data: {
        id: 'sub_001',
        customer_id: 'ctm_001',
        currency_code: 'USD',
        items: [{ price: { id: proMonthlyPriceId }, quantity: 1 }],
        custom_data: { orgId: DEMO_ORG_ID },
      },
    });
    const pastDueRes = await fetch(`${prodSrv.baseUrl}/api/v1/billing/webhooks/paddle`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Paddle-Signature': signPaddle(paddlePastDueBody),
      },
      body: paddlePastDueBody,
    });
    assert.equal(pastDueRes.status, 200);
    assert.equal(((await pastDueRes.json()) as { status: string }).status, 'past_due');

    // Paddle adjustment.created (refund) -> marks txn_paddle_001 refunded
    const paddleRefundBody = JSON.stringify({
      event_id: 'evt_paddle_adj_003',
      event_type: 'adjustment.created',
      occurred_at: new Date(Date.now() + 4000).toISOString(),
      data: {
        id: 'adj_001',
        action: 'refund',
        status: 'approved',
        transaction_id: 'txn_paddle_001',
        subscription_id: 'sub_001',
        currency_code: 'USD',
        totals: { total: '12900' },
        custom_data: { orgId: DEMO_ORG_ID },
      },
    });
    const adjRes = await fetch(`${prodSrv.baseUrl}/api/v1/billing/webhooks/paddle`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Paddle-Signature': signPaddle(paddleRefundBody),
      },
      body: paddleRefundBody,
    });
    assert.equal(adjRes.status, 200);

    const statusAfterAdj = (await (
      await fetch(`${prodSrv.baseUrl}/api/v1/billing/subscription?orgId=${DEMO_ORG_ID}`, {
        headers: ADMIN_HEADERS,
      })
    ).json()) as {
      invoices: Array<{ providerInvoiceId: string; status: string }>;
    };
    assert.equal(
      statusAfterAdj.invoices.find((i) => i.providerInvoiceId === 'txn_paddle_001')?.status,
      'refunded'
    );

    console.log('  [PASS] 10. Production readiness gates, Paddle HMAC webhooks, Price ID mapping, past_due & refunds verified');

    // 11. Public billing catalog rate limiting (120/60s -> 429 BILLING_RATE_LIMITED + Retry-After)
    let rateLimitedResponse: Response | null = null;
    for (let i = 0; i < 125; i++) {
      const r = await fetch(`${prodSrv.baseUrl}/api/v1/billing/catalog`);
      if (r.status === 429) {
        rateLimitedResponse = r;
        break;
      }
      assert.equal(r.status, 200);
    }
    assert.ok(rateLimitedResponse, 'Expected public billing rate limiter to return HTTP 429 after 120 requests');
    assert.ok(rateLimitedResponse.headers.get('retry-after'), 'Expected Retry-After header on 429');
    const rlBody = (await rateLimitedResponse.json()) as { code: string };
    assert.equal(rlBody.code, 'BILLING_RATE_LIMITED');
    console.log('  [PASS] 11. Public billing catalog rate limiter returns 429 BILLING_RATE_LIMITED + Retry-After');
  } finally {
    await prodSrv.stop();
  }

  // 12. Paddle Sandbox mode gates, secret redaction, and webhook provider-ref fallback
  console.log('[Billing E2E] Starting isolated SANDBOX server (BILLING_PROVIDER=paddle, missing client token)...');
  const sandboxWebhookSecret = 'pdl_ntfset_sandbox_e2e_secret_98765';
  const sandboxApiKey = 'pdl_sdbx_apikey_e2e_secret_must_never_leak';
  const sandboxSrv = await startIsolatedServer({
    NODE_ENV: 'test',
    BILLING_PROVIDER: 'paddle',
    PADDLE_ENV: 'sandbox',
    PADDLE_API_KEY: sandboxApiKey,
    PADDLE_WEBHOOK_SECRET: sandboxWebhookSecret,
    // Intentionally omit PADDLE_CLIENT_TOKEN to confirm purchasingEnabled & overlay gate fail closed
    PADDLE_PRICE_STARTER_MONTHLY: starterPriceId,
    PADDLE_PRICE_PRO_MONTHLY: proMonthlyPriceId,
    PADDLE_PRICE_PRO_ANNUAL: proAnnualPriceId,
    PADDLE_PRICE_COMPANY_ANNUAL: companyAnnualPriceId,
    PADDLE_COMPANY_TRIAL_APPROVED: 'true',
    PADDLE_COMPANY_TRIAL_DAYS: '7',
  });

  try {
    await syncSeedOrg(sandboxSrv.baseUrl);

    const catRes = await fetch(`${sandboxSrv.baseUrl}/api/v1/billing/catalog`);
    assert.equal(catRes.status, 200);
    const rawCatText = await catRes.text();
    assert.equal(rawCatText.includes(sandboxApiKey), false, 'PADDLE_API_KEY must never appear in catalog response');
    assert.equal(rawCatText.includes(sandboxWebhookSecret), false, 'PADDLE_WEBHOOK_SECRET must never appear in catalog response');
    const sandboxCat = JSON.parse(rawCatText) as {
      capabilities: {
        activeProvider: string;
        environment: string;
        clientTokenConfigured: boolean;
        supportsInlineOverlayCheckout: boolean;
        commercial: { purchasingEnabled: boolean; purchasingBlockedReason: string | null };
      };
    };
    assert.equal(sandboxCat.capabilities.activeProvider, 'paddle');
    assert.equal(sandboxCat.capabilities.environment, 'sandbox');
    assert.equal(sandboxCat.capabilities.clientTokenConfigured, false);
    assert.equal(sandboxCat.capabilities.supportsInlineOverlayCheckout, false);
    assert.equal(sandboxCat.capabilities.commercial.purchasingEnabled, false);
    assert.ok(
      sandboxCat.capabilities.commercial.purchasingBlockedReason?.includes('PADDLE_CLIENT_TOKEN'),
      'Sandbox catalog must report missing PADDLE_CLIENT_TOKEN'
    );

    const checkoutBlockedRes = await fetch(`${sandboxSrv.baseUrl}/api/v1/billing/checkout`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, planId: 'STARTER', cadence: 'monthly' }),
    });
    assert.equal(checkoutBlockedRes.status, 503);

    const signSandboxPaddle = (rawBody: string, tsSec = Math.floor(Date.now() / 1000)) => {
      const h1 = crypto
        .createHmac('sha256', sandboxWebhookSecret)
        .update(`${tsSec}:${rawBody}`, 'utf8')
        .digest('hex');
      return `ts=${tsSec};h1=${h1}`;
    };

    // Expired webhook timestamp (> 300s) rejected 401
    const trialStartMs = Date.now();
    const trialingBody = JSON.stringify({
      event_id: 'evt_sdbx_trial_001',
      event_type: 'subscription.trialing',
      occurred_at: new Date(trialStartMs).toISOString(),
      data: {
        id: 'sub_sdbx_001',
        customer_id: 'ctm_sdbx_001',
        status: 'trialing',
        currency_code: 'USD',
        items: [{ price: { id: companyAnnualPriceId }, quantity: 1 }],
        current_billing_period: {
          starts_at: new Date(trialStartMs).toISOString(),
          ends_at: new Date(trialStartMs + 7 * 86_400_000).toISOString(),
        },
        custom_data: { orgId: DEMO_ORG_ID },
      },
    });
    const expiredSigRes = await fetch(`${sandboxSrv.baseUrl}/api/v1/billing/webhooks/paddle`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Paddle-Signature': signSandboxPaddle(trialingBody, Math.floor(trialStartMs / 1000) - 400),
      },
      body: trialingBody,
    });
    assert.equal(expiredSigRes.status, 401);

    // Valid subscription.trialing webhook binds sub_sdbx_001 -> DEMO_ORG_ID
    const trialingOkRes = await fetch(`${sandboxSrv.baseUrl}/api/v1/billing/webhooks/paddle`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Paddle-Signature': signSandboxPaddle(trialingBody),
      },
      body: trialingBody,
    });
    assert.equal(trialingOkRes.status, 200);
    const trialingOkJson = (await trialingOkRes.json()) as { status: string; planId: string };
    assert.equal(trialingOkJson.status, 'trialing');
    assert.equal(trialingOkJson.planId, 'COMPANY');

    // Subsequent subscription.updated WITHOUT custom_data.orgId resolves via sub_sdbx_001 -> active
    const subUpdatedNoOrgBody = JSON.stringify({
      event_id: 'evt_sdbx_upd_no_org_002',
      event_type: 'subscription.updated',
      occurred_at: new Date(trialStartMs + 3000).toISOString(),
      data: {
        id: 'sub_sdbx_001',
        customer_id: 'ctm_sdbx_001',
        status: 'active',
        currency_code: 'USD',
        items: [{ price: { id: companyAnnualPriceId }, quantity: 1 }],
        current_billing_period: {
          starts_at: new Date(trialStartMs + 3000).toISOString(),
          ends_at: new Date(trialStartMs + 365 * 86_400_000).toISOString(),
        },
      },
    });
    const updNoOrgRes = await fetch(`${sandboxSrv.baseUrl}/api/v1/billing/webhooks/paddle`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Paddle-Signature': signSandboxPaddle(subUpdatedNoOrgBody),
      },
      body: subUpdatedNoOrgBody,
    });
    assert.equal(updNoOrgRes.status, 200);
    const updNoOrgJson = (await updNoOrgRes.json()) as { status: string; planId: string };
    assert.equal(updNoOrgJson.status, 'active');
    assert.equal(updNoOrgJson.planId, 'COMPANY');

    // Webhook referencing unknown subscription/customer without orgId fails closed 400
    const unknownSubBody = JSON.stringify({
      event_id: 'evt_sdbx_unknown_003',
      event_type: 'subscription.updated',
      occurred_at: new Date(trialStartMs + 5000).toISOString(),
      data: {
        id: 'sub_unknown_999',
        customer_id: 'ctm_unknown_999',
        status: 'active',
      },
    });
    const unknownRes = await fetch(`${sandboxSrv.baseUrl}/api/v1/billing/webhooks/paddle`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Paddle-Signature': signSandboxPaddle(unknownSubBody),
      },
      body: unknownSubBody,
    });
    assert.equal(unknownRes.status, 400);

    console.log('  [PASS] 12. Sandbox client-token gate, secret redaction, replay expiry, and webhook tenant fallback verified');
  } finally {
    await sandboxSrv.stop();
  }

  console.log('\nALL COMMERCIAL PADDLE BILLING & SECURITY E2E SCENARIOS PASSED.');
}

run().catch((err) => {
  console.error('Billing E2E failure:', err);
  process.exit(1);
});
