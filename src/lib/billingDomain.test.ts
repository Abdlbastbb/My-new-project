import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Paddle } from '@paddle/paddle-node-sdk';
import {
  BILLING_PLANS,
  computePlanPricing,
  computeRemainingTrialMs,
  createInitialSubscriptionRecord,
  evaluateSubscriptionEntitlements,
  formatCentsAmount,
  isCadenceSupportedForPlan,
  isPlanDowngrade,
  isPlanUpgrade,
  isSafeHostedCheckoutUrl,
  isValidPaddlePriceId,
  normalizeCurrencyCode,
  resolveClientCheckoutStrategy,
  resolvePlanCadence,
} from './billingDomain';
import { BillingService } from '../../server/billing/billingService';
import {
  PaddleProviderAdapter,
  detectPaddleCredentialEnvMismatch,
  getBillingConfigFromEnv,
  isPlaceholderSecret,
  resolvePaddleReadiness,
} from '../../server/billing/providers';
import type { OrganizationRecord, SaasPlanId } from './sentinelEngine';

function makeOrg(id: string, plan: SaasPlanId = 'STARTER'): OrganizationRecord {
  const now = 1_750_000_000_000;
  return {
    id,
    name: `Org ${id}`,
    slug: id,
    ownerId: 'uid_alice',
    plan,
    monthlyBudgetUsd: 1000,
    rateLimitPerMinute: 60,
    approvalTtlMinutes: 60,
    retentionDays: 30,
    createdAtMs: now,
    updatedAtMs: now,
  };
}

test('Centralized commercial plans enforce exact 3-plan pricing and supported intervals', () => {
  assert.equal(BILLING_PLANS.length, 3);
  const starterM = computePlanPricing('STARTER', 'monthly');
  const starterA = computePlanPricing('STARTER', 'annual');
  const proM = computePlanPricing('PROFESSIONAL', 'monthly');
  const proA = computePlanPricing('PROFESSIONAL', 'annual');
  const compM = computePlanPricing('COMPANY', 'monthly');
  const compA = computePlanPricing('COMPANY', 'annual');

  assert.equal(starterM.billedAmountCents, 3900);
  assert.equal(starterM.cadenceSupported, true);
  assert.equal(starterA.cadenceSupported, false);
  assert.equal(isCadenceSupportedForPlan('STARTER', 'annual'), false);

  assert.equal(proM.billedAmountCents, 12900);
  assert.equal(proM.cadenceSupported, true);
  assert.equal(proA.billedAmountCents, 129000);
  assert.equal(proA.cadenceSupported, true);
  assert.equal(proA.annualSavingsCents, 12900 * 12 - 129000);

  assert.equal(compM.cadenceSupported, false);
  assert.equal(isCadenceSupportedForPlan('COMPANY', 'monthly'), false);
  assert.equal(compA.billedAmountCents, 360000);
  assert.equal(compA.cadenceSupported, true);

  assert.equal(resolvePlanCadence('STARTER', 'annual'), 'monthly');
  assert.equal(resolvePlanCadence('COMPANY', 'monthly'), 'annual');
});

test('Upgrade and downgrade ordering matches commercial hierarchy', () => {
  assert.equal(isPlanUpgrade('STARTER', 'PROFESSIONAL'), true);
  assert.equal(isPlanUpgrade('PROFESSIONAL', 'COMPANY'), true);
  assert.equal(isPlanUpgrade('COMPANY', 'STARTER'), false);

  assert.equal(isPlanDowngrade('COMPANY', 'PROFESSIONAL'), true);
  assert.equal(isPlanDowngrade('PROFESSIONAL', 'STARTER'), true);
  assert.equal(isPlanDowngrade('STARTER', 'PROFESSIONAL'), false);
});

test('Trial countdown and entitlements transition across all subscription statuses', () => {
  const now = 1_750_000_000_000;
  const sub = createInitialSubscriptionRecord('org_1', 'COMPANY', now, 'trialing');
  sub.trialStartedAtMs = now;
  sub.trialEndsAtMs = now + 7 * 86_400_000;
  sub.planId = 'COMPANY';

  const countdown = computeRemainingTrialMs(sub, now + 2 * 86_400_000);
  assert.equal(countdown.isTrialing, true);
  assert.equal(countdown.isExpired, false);
  assert.equal(countdown.remainingDays, 5);

  const entActiveTrial = evaluateSubscriptionEntitlements(sub, 'STARTER', now + 86_400_000);
  assert.equal(entActiveTrial.effectivePlanId, 'COMPANY');
  assert.equal(entActiveTrial.agentLimit, 150);
  assert.equal(entActiveTrial.allowsNewAgents, true);

  // Elapsed trial auto-restricts entitlements
  const entElapsed = evaluateSubscriptionEntitlements(sub, 'COMPANY', now + 8 * 86_400_000);
  assert.equal(entElapsed.allowsNewAgents, false);
  assert.equal(entElapsed.agentLimit, 0);

  // Past due pauses new agents while keeping existing plan enforcement visible
  const pastDue = { ...sub, status: 'past_due' as const, trialEndsAtMs: null, planId: 'PROFESSIONAL' as const };
  const entPastDue = evaluateSubscriptionEntitlements(pastDue, 'PROFESSIONAL', now);
  assert.equal(entPastDue.allowsNewAgents, false);
  assert.equal(entPastDue.allowsActiveEnforcement, true);
  assert.equal(entPastDue.agentLimit, 25);

  // Canceled revokes agent quota
  const canceled = { ...sub, status: 'canceled' as const, trialEndsAtMs: null };
  const entCanceled = evaluateSubscriptionEntitlements(canceled, 'COMPANY', now);
  assert.equal(entCanceled.allowsNewAgents, false);
  assert.equal(entCanceled.agentLimit, 0);
});

test('Trial policy disables Starter/Professional trials and gates Company 7-day trial behind explicit approval + anti-abuse', async () => {
  const prevProvider = process.env.BILLING_PROVIDER;
  const prevApproved = process.env.PADDLE_COMPANY_TRIAL_APPROVED;
  const prevDays = process.env.PADDLE_COMPANY_TRIAL_DAYS;
  try {
    process.env.BILLING_PROVIDER = 'mock';
    delete process.env.PADDLE_COMPANY_TRIAL_APPROVED;
    delete process.env.PADDLE_COMPANY_TRIAL_DAYS;

    const svc = new BillingService();
    const org1 = makeOrg('org_alpha');
    const org2 = makeOrg('org_beta');
    const ctx1 = {
      organization: org1,
      agentCount: 0,
      memberCount: 1,
      billing: svc.createOrgBillingState(org1, undefined, 'none'),
    };
    const ctx2 = {
      organization: org2,
      agentCount: 0,
      memberCount: 1,
      billing: svc.createOrgBillingState(org2, undefined, 'none'),
    };

    // Starter & Professional never permit trials
    await assert.rejects(
      () =>
        svc.startNoCardTrial({
          org: ctx1,
          planId: 'STARTER',
          actorUid: 'uid_alice',
          actorEmail: 'alice@example.com',
          audit: async () => {},
        }),
      (err: unknown) => err instanceof Error && err.message.includes('do not include a free trial')
    );

    await assert.rejects(
      () =>
        svc.startNoCardTrial({
          org: ctx1,
          planId: 'PROFESSIONAL',
          actorUid: 'uid_alice',
          actorEmail: 'alice@example.com',
          audit: async () => {},
        }),
      (err: unknown) => err instanceof Error && err.message.includes('do not include a free trial')
    );

    // Company trial rejected when admin has not explicitly enabled it
    await assert.rejects(
      () =>
        svc.startNoCardTrial({
          org: ctx1,
          planId: 'COMPANY',
          actorUid: 'uid_alice',
          actorEmail: 'alice@example.com',
          audit: async () => {},
        }),
      (err: unknown) =>
        err instanceof Error && err.message.includes('explicit administrator approval')
    );

    // Explicitly enable Company 7-day trial
    process.env.PADDLE_COMPANY_TRIAL_APPROVED = 'true';
    process.env.PADDLE_COMPANY_TRIAL_DAYS = '7';

    // Under Paddle provider, direct no-card trial endpoint requires Paddle Checkout
    process.env.BILLING_PROVIDER = 'paddle';
    await assert.rejects(
      () =>
        svc.startNoCardTrial({
          org: ctx1,
          planId: 'COMPANY',
          cadence: 'annual',
          actorUid: 'uid_alice',
          actorEmail: 'alice@example.com',
          audit: async () => {},
        }),
      (err: unknown) =>
        err instanceof Error && err.message.includes('Paddle Checkout')
    );

    // Under non-prod mock mode, Company no-card trial activates and enforces anti-abuse
    process.env.BILLING_PROVIDER = 'mock';
    const sub = await svc.startNoCardTrial({
      org: ctx1,
      planId: 'COMPANY',
      cadence: 'annual',
      actorUid: 'uid_alice',
      actorEmail: 'Alice@Example.com',
      audit: async () => {},
      nowMs: 1_750_000_000_000,
    });
    assert.equal(sub.status, 'trialing');
    assert.equal(sub.planId, 'COMPANY');

    // Same user trying on second org is rejected
    await assert.rejects(
      () =>
        svc.startNoCardTrial({
          org: ctx2,
          planId: 'COMPANY',
          actorUid: 'uid_alice',
          actorEmail: 'alice@example.com',
          audit: async () => {},
          nowMs: 1_750_000_010_000,
        }),
      (err: unknown) =>
        err instanceof Error && err.message.includes('already claimed a trial')
    );

    // Different UID sharing same normalized email is also rejected
    await assert.rejects(
      () =>
        svc.startNoCardTrial({
          org: ctx2,
          planId: 'COMPANY',
          actorUid: 'uid_alice_alt',
          actorEmail: '  ALICE@example.com ',
          audit: async () => {},
          nowMs: 1_750_000_020_000,
        }),
      (err: unknown) =>
        err instanceof Error && err.message.includes('already claimed a trial')
    );
  } finally {
    if (prevProvider === undefined) delete process.env.BILLING_PROVIDER;
    else process.env.BILLING_PROVIDER = prevProvider;
    if (prevApproved === undefined) delete process.env.PADDLE_COMPANY_TRIAL_APPROVED;
    else process.env.PADDLE_COMPANY_TRIAL_APPROVED = prevApproved;
    if (prevDays === undefined) delete process.env.PADDLE_COMPANY_TRIAL_DAYS;
    else process.env.PADDLE_COMPANY_TRIAL_DAYS = prevDays;
  }
});

test('Paddle readiness states and Price ID validator reflect honest configuration states', () => {
  assert.equal(isValidPaddlePriceId('pri_01j8z8v2abcdef123456'), true);
  assert.equal(isValidPaddlePriceId('price_fake'), false);
  assert.equal(isValidPaddlePriceId(''), false);

  const prevLiveApproved = process.env.PADDLE_LIVE_APPROVED;
  const prevCheckoutEnabled = process.env.PADDLE_CHECKOUT_ENABLED;
  const prevSandboxTested = process.env.PADDLE_SANDBOX_TESTED;

  try {
    delete process.env.PADDLE_LIVE_APPROVED;
    delete process.env.PADDLE_CHECKOUT_ENABLED;
    delete process.env.PADDLE_SANDBOX_TESTED;

    assert.equal(
      resolvePaddleReadiness({
        isPaddle: true,
        configured: false,
        isMockProvider: false,
        hasClientToken: false,
        allRequiredPriceIdsConfigured: false,
        env: 'sandbox',
      }).readinessState,
      'not_configured'
    );

    assert.equal(
      resolvePaddleReadiness({
        isPaddle: true,
        configured: true,
        isMockProvider: false,
        hasClientToken: true,
        allRequiredPriceIdsConfigured: true,
        env: 'sandbox',
      }).readinessState,
      'sandbox_configured'
    );

    process.env.PADDLE_SANDBOX_TESTED = 'true';
    assert.equal(
      resolvePaddleReadiness({
        isPaddle: true,
        configured: true,
        isMockProvider: false,
        hasClientToken: true,
        allRequiredPriceIdsConfigured: true,
        env: 'sandbox',
      }).readinessState,
      'sandbox_tested'
    );

    assert.equal(
      resolvePaddleReadiness({
        isPaddle: true,
        configured: false,
        isMockProvider: false,
        hasClientToken: false,
        allRequiredPriceIdsConfigured: false,
        env: 'production',
      }).readinessState,
      'live_credentials_missing'
    );

    assert.equal(
      resolvePaddleReadiness({
        isPaddle: true,
        configured: true,
        isMockProvider: false,
        hasClientToken: true,
        allRequiredPriceIdsConfigured: true,
        env: 'production',
      }).readinessState,
      'live_account_awaiting_approval'
    );

    process.env.PADDLE_LIVE_APPROVED = 'true';
    assert.equal(
      resolvePaddleReadiness({
        isPaddle: true,
        configured: true,
        isMockProvider: false,
        hasClientToken: true,
        allRequiredPriceIdsConfigured: true,
        env: 'production',
      }).readinessState,
      'live_account_approved'
    );

    process.env.PADDLE_CHECKOUT_ENABLED = 'true';
    assert.equal(
      resolvePaddleReadiness({
        isPaddle: true,
        configured: true,
        isMockProvider: false,
        hasClientToken: true,
        allRequiredPriceIdsConfigured: true,
        env: 'production',
      }).readinessState,
      'live_checkout_enabled'
    );
  } finally {
    if (prevLiveApproved === undefined) delete process.env.PADDLE_LIVE_APPROVED;
    else process.env.PADDLE_LIVE_APPROVED = prevLiveApproved;
    if (prevCheckoutEnabled === undefined) delete process.env.PADDLE_CHECKOUT_ENABLED;
    else process.env.PADDLE_CHECKOUT_ENABLED = prevCheckoutEnabled;
    if (prevSandboxTested === undefined) delete process.env.PADDLE_SANDBOX_TESTED;
    else process.env.PADDLE_SANDBOX_TESTED = prevSandboxTested;
  }
});

test('Currency normalization and cents formatting fall back safely for invalid currency codes', () => {
  assert.equal(normalizeCurrencyCode('usd'), 'USD');
  assert.equal(normalizeCurrencyCode(' eur '), 'EUR');
  assert.equal(normalizeCurrencyCode('2008'), 'USD');
  assert.equal(normalizeCurrencyCode('MY_CURRENCY'), 'USD');
  assert.equal(normalizeCurrencyCode(''), 'USD');
  assert.equal(normalizeCurrencyCode(null), 'USD');
  assert.equal(normalizeCurrencyCode(2008), 'USD');

  assert.equal(formatCentsAmount(3900, '2008'), '$39');
  assert.equal(formatCentsAmount(12900, 'USD'), '$129');
  assert.equal(formatCentsAmount(0, 'INVALID'), '$0');

  const prev = process.env.BILLING_DEFAULT_CURRENCY;
  try {
    process.env.BILLING_DEFAULT_CURRENCY = '2008';
    const cfg = getBillingConfigFromEnv();
    assert.equal(cfg.currency, 'USD');
  } finally {
    if (prev === undefined) delete process.env.BILLING_DEFAULT_CURRENCY;
    else process.env.BILLING_DEFAULT_CURRENCY = prev;
  }
});

test('Client checkout routing chooses Paddle overlay in Paddle Sandbox and rejects unsafe success redirects', () => {
  // Real Paddle Sandbox session must route to paddle_overlay, NOT mock simulator
  const paddleStrategy = resolveClientCheckoutStrategy({
    session: {
      provider: 'paddle',
      isSandboxCheckout: true,
      paddleTransactionId: 'txn_01sandboxtx123456',
      checkoutUrl: '',
    },
    capabilities: {
      isMockProvider: false,
      supportsInlineOverlayCheckout: true,
      paddleClientToken: 'test_sandbox_client_token',
      environment: 'sandbox',
    },
    currentOrigin: 'http://127.0.0.1:3000',
  });
  assert.deepEqual(paddleStrategy, {
    mode: 'paddle_overlay',
    transactionId: 'txn_01sandboxtx123456',
    environment: 'sandbox',
  });

  // Only provider === 'mock' uses the mock simulator
  const mockStrategy = resolveClientCheckoutStrategy({
    session: {
      provider: 'mock',
      isSandboxCheckout: true,
      paddleTransactionId: null,
      checkoutUrl: 'http://127.0.0.1:3000/?nav=billing&checkout=success&sandboxCheckout=chk_1',
    },
    capabilities: {
      isMockProvider: true,
      supportsInlineOverlayCheckout: false,
      paddleClientToken: null,
      environment: 'sandbox',
    },
    currentOrigin: 'http://127.0.0.1:3000',
  });
  assert.deepEqual(mockStrategy, { mode: 'mock_simulator' });

  // Fake same-origin ?checkout=success redirect must never be accepted
  assert.equal(
    isSafeHostedCheckoutUrl('http://127.0.0.1:3000/?nav=billing&checkout=success&session=chk_1', 'http://127.0.0.1:3000'),
    false
  );
  assert.equal(
    isSafeHostedCheckoutUrl('https://sandbox-checkout.paddle.com/checkout?_ptxn=txn_01abc', 'http://127.0.0.1:3000'),
    true
  );

  // Missing client token with no safe hosted URL fails closed with error mode
  const errorStrategy = resolveClientCheckoutStrategy({
    session: {
      provider: 'paddle',
      isSandboxCheckout: true,
      paddleTransactionId: 'txn_01sandboxtx123456',
      checkoutUrl: 'http://127.0.0.1:3000/?nav=billing&checkout=success&session=chk_1',
    },
    capabilities: {
      isMockProvider: false,
      supportsInlineOverlayCheckout: false,
      paddleClientToken: null,
      environment: 'sandbox',
    },
    currentOrigin: 'http://127.0.0.1:3000',
  });
  assert.equal(errorStrategy.mode, 'error');
});

test('Placeholder secret validator & Sandbox/Live credential mismatch gate prevent unsafe cross-environment setup', () => {
  assert.equal(isPlaceholderSecret('YOUR_PADDLE_API_KEY'), true);
  assert.equal(isPlaceholderSecret('REPLACE_WITH_SECRET'), true);
  assert.equal(isPlaceholderSecret('<token>'), true);
  assert.equal(isPlaceholderSecret('pdl_sdbx_apikey_valid_test_001'), false);

  const saved = {
    PADDLE_ENV: process.env.PADDLE_ENV,
    PADDLE_API_KEY: process.env.PADDLE_API_KEY,
    PADDLE_CLIENT_TOKEN: process.env.PADDLE_CLIENT_TOKEN,
    PADDLE_WEBHOOK_SECRET: process.env.PADDLE_WEBHOOK_SECRET,
    PADDLE_PRICE_STARTER_MONTHLY: process.env.PADDLE_PRICE_STARTER_MONTHLY,
    PADDLE_PRICE_PRO_MONTHLY: process.env.PADDLE_PRICE_PRO_MONTHLY,
    PADDLE_PRICE_PRO_ANNUAL: process.env.PADDLE_PRICE_PRO_ANNUAL,
    PADDLE_PRICE_COMPANY_ANNUAL: process.env.PADDLE_PRICE_COMPANY_ANNUAL,
  };

  try {
    process.env.PADDLE_ENV = 'sandbox';
    process.env.PADDLE_API_KEY = 'pdl_live_apikey_disallowed_in_sandbox';
    process.env.PADDLE_CLIENT_TOKEN = 'test_sandbox_client_token_001';
    process.env.PADDLE_WEBHOOK_SECRET = 'pdl_ntfset_sandbox_secret_001';
    process.env.PADDLE_PRICE_STARTER_MONTHLY = 'pri_01jstartermonthly00001';
    process.env.PADDLE_PRICE_PRO_MONTHLY = 'pri_01jpromonthly0000002';
    process.env.PADDLE_PRICE_PRO_ANNUAL = 'pri_01jproannual00000003';
    process.env.PADDLE_PRICE_COMPANY_ANNUAL = 'pri_01jcompanyannual0004';

    const mismatch = detectPaddleCredentialEnvMismatch('sandbox');
    assert.ok(mismatch && mismatch.includes('cannot use live Paddle credentials'));

    const caps = new PaddleProviderAdapter().getCapabilities({
      trialDays: 0,
      annualDiscountPct: 17,
      defaultTrialMode: 'payment_method_required',
    });
    assert.equal(caps.commercial.purchasingEnabled, false);
    assert.equal(caps.supportsInlineOverlayCheckout, false);
    assert.equal(caps.paddleClientToken, null);
    assert.ok(caps.commercial.purchasingBlockedReason?.includes('cannot use live Paddle credentials'));
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('PaddleProviderAdapter + BillingService checkout creation, idempotency, plan sync, and webhook lifecycle work cleanly', async () => {
  const saved = {
    BILLING_PROVIDER: process.env.BILLING_PROVIDER,
    PADDLE_ENV: process.env.PADDLE_ENV,
    PADDLE_API_KEY: process.env.PADDLE_API_KEY,
    PADDLE_CLIENT_TOKEN: process.env.PADDLE_CLIENT_TOKEN,
    PADDLE_WEBHOOK_SECRET: process.env.PADDLE_WEBHOOK_SECRET,
    PADDLE_PRICE_STARTER_MONTHLY: process.env.PADDLE_PRICE_STARTER_MONTHLY,
    PADDLE_PRICE_PRO_MONTHLY: process.env.PADDLE_PRICE_PRO_MONTHLY,
    PADDLE_PRICE_PRO_ANNUAL: process.env.PADDLE_PRICE_PRO_ANNUAL,
    PADDLE_PRICE_COMPANY_ANNUAL: process.env.PADDLE_PRICE_COMPANY_ANNUAL,
    PADDLE_COMPANY_TRIAL_APPROVED: process.env.PADDLE_COMPANY_TRIAL_APPROVED,
    PADDLE_COMPANY_TRIAL_DAYS: process.env.PADDLE_COMPANY_TRIAL_DAYS,
  };

  try {
    const webhookSecret = 'pdl_ntfset_sandbox_unit_secret_001';
    process.env.BILLING_PROVIDER = 'paddle';
    process.env.PADDLE_ENV = 'sandbox';
    process.env.PADDLE_API_KEY = 'pdl_sdbx_apikey_unit_test_000001';
    process.env.PADDLE_CLIENT_TOKEN = 'test_unit_client_token_000001';
    process.env.PADDLE_WEBHOOK_SECRET = webhookSecret;
    process.env.PADDLE_PRICE_STARTER_MONTHLY = 'pri_01jstartermonthly00001';
    process.env.PADDLE_PRICE_PRO_MONTHLY = 'pri_01jpromonthly0000002';
    process.env.PADDLE_PRICE_PRO_ANNUAL = 'pri_01jproannual00000003';
    process.env.PADDLE_PRICE_COMPANY_ANNUAL = 'pri_01jcompanyannual0004';
    process.env.PADDLE_COMPANY_TRIAL_APPROVED = 'true';
    process.env.PADDLE_COMPANY_TRIAL_DAYS = '7';

    const createdTxRequests: Array<Record<string, unknown>> = [];
    let txSeq = 0;

    const fakePaddleClient = {
      transactions: {
        create: async (payload: Record<string, unknown>) => {
          createdTxRequests.push(payload);
          txSeq += 1;
          return {
            id: `txn_01sandbox_unit_${txSeq}`,
            checkout: null,
          };
        },
      },
      subscriptions: {
        update: async () => ({
          status: 'active',
          items: [{ price: { id: 'pri_01jproannual00000003' } }],
          currentBillingPeriod: {
            startsAt: new Date('2026-01-01T00:00:00Z').toISOString(),
            endsAt: new Date('2027-01-01T00:00:00Z').toISOString(),
          },
          scheduledChange: null,
          canceledAt: null,
          customData: { orgId: 'org_paddle_u1', planId: 'PROFESSIONAL', cadence: 'annual' },
        }),
        cancel: async () => ({
          status: 'active',
          items: [{ price: { id: 'pri_01jproannual00000003' } }],
          currentBillingPeriod: {
            startsAt: new Date('2026-01-01T00:00:00Z').toISOString(),
            endsAt: new Date('2027-01-01T00:00:00Z').toISOString(),
          },
          scheduledChange: { action: 'cancel' },
          canceledAt: new Date('2026-02-01T00:00:00Z').toISOString(),
          customData: { orgId: 'org_paddle_u1', planId: 'PROFESSIONAL', cadence: 'annual' },
        }),
      },
    } as unknown as Paddle;

    const svc = new BillingService(() => new PaddleProviderAdapter(() => fakePaddleClient));
    const org1 = makeOrg('org_paddle_u1');
    const org2 = makeOrg('org_paddle_u2');
    const ctx1 = {
      organization: org1,
      agentCount: 2,
      memberCount: 1,
      billing: svc.createOrgBillingState(org1, undefined, 'none'),
    };
    const ctx2 = {
      organization: org2,
      agentCount: 0,
      memberCount: 1,
      billing: svc.createOrgBillingState(org2, undefined, 'none'),
    };
    const orgMap = new Map([
      [org1.id, ctx1],
      [org2.id, ctx2],
    ]);

    const nowMs = 1_760_000_000_000;
    const sess1 = await svc.createCheckoutSession({
      org: ctx1,
      planId: 'COMPANY',
      cadence: 'annual',
      startWithTrial: true,
      actorUid: 'uid_paddle_owner',
      actorEmail: 'owner@acme.test',
      originUrl: 'http://127.0.0.1:3000',
      audit: async () => {},
      nowMs,
    });
    assert.equal(sess1.paddleTransactionId, 'txn_01sandbox_unit_1');
    assert.equal(sess1.checkoutUrl, '');
    assert.equal('checkout' in createdTxRequests[0], false, 'transactions.create must not pass checkout.url');
    assert.equal((createdTxRequests[0].customData as Record<string, unknown>).startWithTrial, 'true');

    // Duplicate click within 15s reuses pending Paddle session
    const sessDup = await svc.createCheckoutSession({
      org: ctx1,
      planId: 'COMPANY',
      cadence: 'annual',
      startWithTrial: true,
      actorUid: 'uid_paddle_owner',
      actorEmail: 'owner@acme.test',
      originUrl: 'http://127.0.0.1:3000',
      audit: async () => {},
      nowMs: nowMs + 2000,
    });
    assert.equal(sessDup.id, sess1.id);
    assert.equal(createdTxRequests.length, 1);

    const signPaddle = (rawBody: string, tsSec: number) => {
      const h1 = crypto
        .createHmac('sha256', webhookSecret)
        .update(`${tsSec}:${rawBody}`, 'utf8')
        .digest('hex');
      return `ts=${tsSec};h1=${h1}`;
    };

    // Expired timestamp > 300s must fail 401
    const trialBody = JSON.stringify({
      event_id: 'evt_trial_u1',
      event_type: 'subscription.trialing',
      occurred_at: new Date(nowMs + 5000).toISOString(),
      data: {
        id: 'sub_01u1',
        customer_id: 'ctm_01u1',
        status: 'trialing',
        currency_code: 'USD',
        items: [{ price: { id: 'pri_01jcompanyannual0004' }, quantity: 1 }],
        current_billing_period: {
          starts_at: new Date(nowMs + 5000).toISOString(),
          ends_at: new Date(nowMs + 7 * 86_400_000).toISOString(),
        },
        custom_data: {
          orgId: org1.id,
          checkoutSessionId: sess1.id,
        },
      },
    });
    const staleSigTs = Math.floor((nowMs + 5000) / 1000) - 360;
    await assert.rejects(
      () =>
        svc.processWebhookRequest({
          providerParam: 'paddle',
          rawBody: trialBody,
          headers: { 'paddle-signature': signPaddle(trialBody, staleSigTs) },
          resolveOrg: (id) => orgMap.get(id),
          appendOrgAudit: async () => {},
          nowMs: nowMs + 5000,
        }),
      (err: unknown) => err instanceof Error && err.message.includes('replay window')
    );

    // Valid subscription.trialing webhook activates trial + records anti-abuse principal claim
    const validTsSec = Math.floor((nowMs + 5000) / 1000);
    const trialRes = await svc.processWebhookRequest({
      providerParam: 'paddle',
      rawBody: trialBody,
      headers: { 'paddle-signature': signPaddle(trialBody, validTsSec) },
      resolveOrg: (id) => orgMap.get(id),
      appendOrgAudit: async () => {},
      nowMs: nowMs + 5000,
    });
    assert.equal(trialRes.subscription.status, 'trialing');
    assert.equal(trialRes.subscription.planId, 'COMPANY');
    assert.equal(svc.checkTrialEligibility(ctx2, 'uid_paddle_owner', 'owner@acme.test').eligible, false);

    // Webhook missing custom_data.orgId resolves uniquely by providerSubscriptionId
    const subUpdatedNoOrgBody = JSON.stringify({
      event_id: 'evt_sub_updated_no_org',
      event_type: 'subscription.updated',
      occurred_at: new Date(nowMs + 10_000).toISOString(),
      data: {
        id: 'sub_01u1',
        customer_id: 'ctm_01u1',
        status: 'active',
        currency_code: 'USD',
        items: [{ price: { id: 'pri_01jcompanyannual0004' }, quantity: 1 }],
        current_billing_period: {
          starts_at: new Date(nowMs + 10_000).toISOString(),
          ends_at: new Date(nowMs + 365 * 86_400_000).toISOString(),
        },
      },
    });
    const updRes = await svc.processWebhookRequest({
      providerParam: 'paddle',
      rawBody: subUpdatedNoOrgBody,
      headers: { 'paddle-signature': signPaddle(subUpdatedNoOrgBody, Math.floor((nowMs + 10_000) / 1000)) },
      resolveOrg: (id) => orgMap.get(id),
      resolveOrgByProviderRefs: ({ provider, providerSubscriptionId }) => {
        const found = Array.from(orgMap.values()).find(
          (o) =>
            o.billing.subscription.provider === provider &&
            o.billing.subscription.providerSubscriptionId === providerSubscriptionId
        );
        return found ? { org: found } : undefined;
      },
      appendOrgAudit: async () => {},
      nowMs: nowMs + 10_000,
    });
    assert.equal(updRes.subscription.status, 'active');
    assert.equal(updRes.subscription.trialEndsAtMs, null);

    // Paddle plan change syncs from authoritative SDK Subscription return
    const planChange = await svc.changeSubscriptionPlan({
      org: ctx1,
      targetPlanId: 'PROFESSIONAL',
      cadence: 'annual',
      effectiveAt: 'immediate',
      actorUid: 'uid_paddle_owner',
      actorEmail: 'owner@acme.test',
      audit: async () => {},
      nowMs: nowMs + 15_000,
    });
    assert.equal(planChange.subscription.planId, 'PROFESSIONAL');
    assert.equal(planChange.subscription.cadence, 'annual');
    assert.equal(planChange.invoice, null, 'Paddle billing awaits webhook for invoice creation');

    // Period-end cancel syncs scheduled_change.action === cancel from SDK
    const canceled = await svc.cancelSubscription({
      org: ctx1,
      immediate: false,
      actorUid: 'uid_paddle_owner',
      actorEmail: 'owner@acme.test',
      audit: async () => {},
      nowMs: nowMs + 20_000,
    });
    assert.equal(canceled.status, 'active');
    assert.equal(canceled.cancelAtPeriodEnd, true);
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

