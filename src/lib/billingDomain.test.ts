import test from 'node:test';
import assert from 'node:assert/strict';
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
  isValidPaddlePriceId,
  normalizeCurrencyCode,
  resolvePlanCadence,
} from './billingDomain';
import { BillingService } from '../../server/billing/billingService';
import { getBillingConfigFromEnv, resolvePaddleReadiness } from '../../server/billing/providers';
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
