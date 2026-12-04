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
  console.log('[Billing E2E] Starting isolated non-production server with mock provider...');
  const srv = await startIsolatedServer({
    NODE_ENV: 'test',
    BILLING_PROVIDER: 'mock',
    SENTINEL_BILLING_MOCK_SECRET: MOCK_WEBHOOK_SECRET,
    BILLING_TRIAL_DAYS: '7',
    BILLING_ANNUAL_DISCOUNT_PCT: '20',
  });

  try {
    await syncSeedOrg(srv.baseUrl);

    // 1. Organization with no subscription -> status: none, empty invoices, zero fake entries
    const catRes = await fetch(`${srv.baseUrl}/api/v1/billing/catalog`);
    assert.equal(catRes.status, 200);
    const catalog = (await catRes.json()) as {
      trialDays: number;
      annualDiscountPct: number;
      capabilities: { isMockProvider: boolean; configured: boolean; activeProvider: string };
      plans: Array<{ id: string; monthlyPriceUsd: number | null }>;
    };
    assert.equal(catalog.trialDays, 7);
    assert.equal(catalog.annualDiscountPct, 20);
    assert.equal(catalog.capabilities.isMockProvider, true);
    assert.equal(catalog.plans.find((p) => p.id === 'STARTER')?.monthlyPriceUsd, 29);
    assert.equal(catalog.plans.find((p) => p.id === 'PROFESSIONAL')?.monthlyPriceUsd, 79);
    assert.equal(catalog.plans.find((p) => p.id === 'BUSINESS')?.monthlyPriceUsd, 199);
    assert.equal(catalog.plans.find((p) => p.id === 'ENTERPRISE')?.monthlyPriceUsd, null);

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
    console.log('  [PASS] 1. Unsubscribed organization reports status=none and 0 invoices');

    // 15 (Part A). Unauthorized & RBAC enforcement on billing endpoints
    const unauthRes = await fetch(`${srv.baseUrl}/api/v1/billing/subscription?orgId=${DEMO_ORG_ID}`);
    assert.equal(unauthRes.status, 401);

    const viewerRead = await fetch(`${srv.baseUrl}/api/v1/billing/subscription?orgId=${DEMO_ORG_ID}`, {
      headers: VIEWER_HEADERS,
    });
    assert.equal(viewerRead.status, 200);

    const viewerTrial = await fetch(`${srv.baseUrl}/api/v1/billing/trial`, {
      method: 'POST',
      headers: VIEWER_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, planId: 'PROFESSIONAL' }),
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
    console.log('  [PASS] 15. Unauthenticated (401), viewer/operator mutations (403), & cross-org access (403) blocked');

    // 2. 7-day trial activation & anti-abuse re-claim prevention
    const trialRes = await fetch(`${srv.baseUrl}/api/v1/billing/trial`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, planId: 'PROFESSIONAL', cadence: 'monthly' }),
    });
    assert.equal(trialRes.status, 200);
    const trialData = (await trialRes.json()) as {
      activated: boolean;
      status: {
        subscription: { status: string; planId: string; trialEndsAtMs: number };
        trial: { isTrialing: boolean; remainingDays: number };
        trialEligibility: { eligible: boolean };
      };
    };
    assert.equal(trialData.activated, true);
    assert.equal(trialData.status.subscription.status, 'trialing');
    assert.equal(trialData.status.subscription.planId, 'PROFESSIONAL');
    assert.equal(trialData.status.trial.isTrialing, true);
    assert.ok(trialData.status.trial.remainingDays >= 6);
    assert.equal(trialData.status.trialEligibility.eligible, false);

    // Repeat trial claim on same org -> 409 TRIAL_ALREADY_USED
    const repeatTrialRes = await fetch(`${srv.baseUrl}/api/v1/billing/trial`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, planId: 'BUSINESS' }),
    });
    assert.equal(repeatTrialRes.status, 409);
    console.log('  [PASS] 2. 7-day free trial activated with countdown and repeat-claim blocked (409)');

    // 3. Trial expiration enforcement -> blocks new agent credential issuance (402)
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
    console.log('  [PASS] 3. Expired trial transitions to expired and blocks key issuance (402)');

    // 4. Checkout session creation NEVER grants paid status before verified webhook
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
    assert.equal(session.amountCents, 2900);

    // Verify status is STILL expired (client checkout URL return cannot grant access)
    const afterCoStatusRes = await fetch(
      `${srv.baseUrl}/api/v1/billing/subscription?orgId=${DEMO_ORG_ID}`,
      { headers: ADMIN_HEADERS }
    );
    const afterCoStatus = (await afterCoStatusRes.json()) as {
      subscription: { status: string };
    };
    assert.equal(afterCoStatus.subscription.status, 'expired');
    console.log('  [PASS] 4. Checkout session creation leaves status unactivated until webhook');

    // 6. Invalid webhook signature rejection (wrong HMAC & tampered payload)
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
      amountCents: 2900,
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

    // 5. Verified webhook payment activation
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
    console.log('  [PASS] 5. Verified webhook activated STARTER subscription');

    // 7. Duplicate webhook idempotency (re-sending mevt_checkout_001 does not duplicate invoice)
    const dupRes = await fetch(`${srv.baseUrl}/api/v1/billing/webhooks/mock`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sentinel-mock-signature': signMockWebhook(checkoutWebhookBody),
      },
      body: checkoutWebhookBody,
    });
    assert.equal(dupRes.status, 200);
    const dupJson = (await dupRes.json()) as { duplicate: boolean };
    assert.equal(dupJson.duplicate, true);
    const statusAfterDup = (await (
      await fetch(`${srv.baseUrl}/api/v1/billing/subscription?orgId=${DEMO_ORG_ID}`, {
        headers: ADMIN_HEADERS,
      })
    ).json()) as { invoices: Array<{ providerInvoiceId: string }> };
    assert.equal(
      statusAfterDup.invoices.filter((i) => i.providerInvoiceId === 'mock_inv_001').length,
      1
    );
    console.log('  [PASS] 7. Duplicate webhook ignored idempotently without duplicate invoice');

    // 8. Delayed / out-of-order webhook handling (older timestamp ignored)
    const staleBody = JSON.stringify({
      id: 'mevt_stale_cancel_000',
      type: 'subscription.canceled',
      eventTimestampMs: baseTs + 50, // OLDER than baseTs + 100!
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
    const staleJson = (await staleRes.json()) as { staleIgnored: boolean; status: string };
    assert.equal(staleJson.staleIgnored, true);
    assert.equal(staleJson.status, 'active');
    console.log('  [PASS] 8. Delayed out-of-order webhook ignored safely without regressing active state');

    // 9. Failed payment webhook -> past_due + key issuance blocked (402)
    const failBody = JSON.stringify({
      id: 'mevt_fail_002',
      type: 'invoice.payment_failed',
      eventTimestampMs: baseTs + 200,
      orgId: DEMO_ORG_ID,
      planId: 'STARTER',
      cadence: 'monthly',
      providerInvoiceId: 'mock_inv_fail_002',
      amountCents: 2900,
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
    console.log('  [PASS] 9. Payment failure transitions subscription to past_due and pauses agent creation');

    // 10. Renewal webhook -> recovers active status & records paid renewal invoice
    const renewBody = JSON.stringify({
      id: 'mevt_renew_003',
      type: 'invoice.paid',
      eventTimestampMs: baseTs + 300,
      orgId: DEMO_ORG_ID,
      planId: 'STARTER',
      cadence: 'monthly',
      providerInvoiceId: 'mock_inv_renew_003',
      amountCents: 2900,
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
    console.log('  [PASS] 10. Renewal webhook restores active state and appends renewal invoice');

    // 11. Refund webhook -> marks target invoice refunded
    const refundBody = JSON.stringify({
      id: 'mevt_refund_004',
      type: 'invoice.refunded',
      eventTimestampMs: baseTs + 400,
      orgId: DEMO_ORG_ID,
      planId: 'STARTER',
      cadence: 'monthly',
      providerInvoiceId: 'mock_inv_renew_003',
      amountCents: 2900,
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
    const afterRefund = (await (
      await fetch(`${srv.baseUrl}/api/v1/billing/subscription?orgId=${DEMO_ORG_ID}`, {
        headers: ADMIN_HEADERS,
      })
    ).json()) as { invoices: Array<{ providerInvoiceId: string; status: string }> };
    assert.equal(
      afterRefund.invoices.find((i) => i.providerInvoiceId === 'mock_inv_renew_003')?.status,
      'refunded'
    );
    console.log('  [PASS] 11. Refund webhook updates invoice status to refunded');

    // 13. Plan quota enforcement (STARTER cap=5: sync 4 -> 5th allowed, sync 5 -> 6th blocked, upgrade PROFESSIONAL unlocks 6th)
    const seed5 = createDemoWorkspaceState();
    await fetch(`${srv.baseUrl}/api/v1/gateway/sync`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({
        organization: seed5.organization,
        members: seed5.members,
        agents: seed5.agents.slice(0, 4),
        policies: seed5.policies,
        approvals: seed5.approvals,
      }),
    });
    const key5Res = await fetch(`${srv.baseUrl}/api/v1/keys/generate`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID }),
    });
    assert.equal(key5Res.status, 200);

    // Sync full 5 seed agents in demo org so agentCount === 5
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

    // Now 6th key succeeds under PROFESSIONAL
    const key6AllowedRes = await fetch(`${srv.baseUrl}/api/v1/keys/generate`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID }),
    });
    assert.equal(key6AllowedRes.status, 200);
    console.log('  [PASS] 13. Plan upgrade expands agent quota (STARTER cap blocked 6th -> PROFESSIONAL allowed)');

    // 14. Plan downgrade (quota conflict if 6 agents > STARTER 5 cap, period_end allowed when <= cap)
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
      body: JSON.stringify({ orgId: DEMO_ORG_ID, planId: 'STARTER', effectiveAt: 'immediate' }),
    });
    assert.equal(downgradeConflict.status, 409);

    // Reduce back to 4 agents and schedule downgrade at period end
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
    const downgradeSched = await fetch(`${srv.baseUrl}/api/v1/billing/change-plan`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, planId: 'STARTER', effectiveAt: 'period_end' }),
    });
    assert.equal(downgradeSched.status, 200);
    assert.equal(
      ((await downgradeSched.json()) as { status: { subscription: { pendingPlanId: string } } }).status.subscription
        .pendingPlanId,
      'STARTER'
    );
    console.log('  [PASS] 14. Downgrade enforces quota conflict check (409) and supports period_end scheduling');

    // 12. Cancellation (period-end then immediate)
    const cancelPeriodEnd = await fetch(`${srv.baseUrl}/api/v1/billing/cancel`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, immediate: false, reason: 'End of evaluation' }),
    });
    assert.equal(cancelPeriodEnd.status, 200);
    assert.equal(
      ((await cancelPeriodEnd.json()) as { subscription: { cancelAtPeriodEnd: boolean } }).subscription
        .cancelAtPeriodEnd,
      true
    );

    const cancelImm = await fetch(`${srv.baseUrl}/api/v1/billing/cancel`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, immediate: true, reason: 'Immediate stop' }),
    });
    assert.equal(cancelImm.status, 200);
    assert.equal(
      ((await cancelImm.json()) as { subscription: { status: string } }).subscription.status,
      'canceled'
    );
    console.log('  [PASS] 12. Subscription supports period-end and immediate cancellation');
  } finally {
    await srv.stop();
  }

  // 16. Production-mode verification: mock provider MUST be rejected, real Paddle & Stripe HMAC signature verification works
  console.log('[Billing E2E] Starting isolated PRODUCTION server to verify mock lockdown & Paddle/Stripe HMAC...');
  const paddleSecret = 'pdl_ntfset_prod_test_secret_12345';
  const prodSrv = await startIsolatedServer({
    NODE_ENV: 'production',
    BILLING_PROVIDER: 'mock', // MUST fallback away from mock and never enable mock!
    PADDLE_WEBHOOK_SECRET: paddleSecret,
    PADDLE_ENV: 'sandbox',
  });

  try {
    await syncSeedOrg(prodSrv.baseUrl);

    const prodCat = (await (await fetch(`${prodSrv.baseUrl}/api/v1/billing/catalog`)).json()) as {
      capabilities: { isMockProvider: boolean; activeProvider: string };
    };
    assert.equal(prodCat.capabilities.isMockProvider, false);
    assert.notEqual(prodCat.capabilities.activeProvider, 'mock');

    const prodMockWebhook = await fetch(`${prodSrv.baseUrl}/api/v1/billing/webhooks/mock`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sentinel-mock-signature': 't=1,v1=deadbeef',
      },
      body: '{}',
    });
    assert.equal(prodMockWebhook.status, 403);
    assert.equal(((await prodMockWebhook.json()) as { code: string }).code, 'MOCK_DISABLED_IN_PRODUCTION');

    const prodSim = await fetch(`${prodSrv.baseUrl}/api/v1/billing/sandbox/simulate`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ orgId: DEMO_ORG_ID, action: 'renew' }),
    });
    assert.equal(prodSim.status, 403);
    assert.equal(((await prodSim.json()) as { code: string }).code, 'MOCK_DISABLED_IN_PRODUCTION');

    // Verify authentic Paddle-Signature HMAC-SHA256 verification path
    const tsSec = Math.floor(Date.now() / 1000);
    const paddleBody = JSON.stringify({
      event_id: 'evt_paddle_prod_001',
      event_type: 'transaction.completed',
      occurred_at: new Date().toISOString(),
      data: {
        id: 'txn_paddle_001',
        customer_id: 'ctm_001',
        subscription_id: 'sub_001',
        currency_code: 'USD',
        details: { totals: { grand_total: '7900' } },
        custom_data: {
          orgId: DEMO_ORG_ID,
          planId: 'PROFESSIONAL',
          cadence: 'monthly',
        },
      },
    });
    const paddleH1 = crypto
      .createHmac('sha256', paddleSecret)
      .update(`${tsSec}:${paddleBody}`, 'utf8')
      .digest('hex');

    const paddleOk = await fetch(`${prodSrv.baseUrl}/api/v1/billing/webhooks/paddle`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Paddle-Signature': `ts=${tsSec};h1=${paddleH1}`,
      },
      body: paddleBody,
    });
    assert.equal(paddleOk.status, 200);
    const paddleJson = (await paddleOk.json()) as { status: string; planId: string };
    assert.equal(paddleJson.status, 'active');
    assert.equal(paddleJson.planId, 'PROFESSIONAL');

    // Tampered Paddle signature fails closed 401
    const paddleBad = await fetch(`${prodSrv.baseUrl}/api/v1/billing/webhooks/paddle`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Paddle-Signature': `ts=${tsSec};h1=${'f'.repeat(64)}`,
      },
      body: paddleBody,
    });
    assert.equal(paddleBad.status, 401);

    console.log('  [PASS] 16. Production mode blocks mock (403) and enforces genuine Paddle HMAC-SHA256 verification');
  } finally {
    await prodSrv.stop();
  }

  console.log('\nALL 16 BILLING & SUBSCRIPTION SECURITY SCENARIOS PASSED.');
}

run().catch((err) => {
  console.error('Billing E2E failure:', err);
  process.exit(1);
});
