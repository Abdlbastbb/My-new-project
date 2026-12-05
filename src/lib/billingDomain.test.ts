import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BILLING_PLANS,
  computePlanPricing,
  computeRemainingTrialMs,
  createInitialSubscriptionRecord,
  evaluateSubscriptionEntitlements,
  formatCentsAmount,
  isPlanDowngrade,
  isPlanUpgrade,
  normalizeCurrencyCode,
} from './billingDomain';
import { BillingService } from '../../server/billing/billingService';
import { getBillingConfigFromEnv } from '../../server/billing/providers';
import type { OrganizationRecord } from './sentinelEngine';

function makeOrg(id: string, plan: 'STARTER' | 'PROFESSIONAL' | 'BUSINESS' | 'ENTERPRISE' = 'STARTER'): OrganizationRecord {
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

test('Centralized billing plans enforce expected tiers, pricing, and annual discount', () => {
  assert.equal(BILLING_PLANS.length, 4);
  const starterM = computePlanPricing('STARTER', 'monthly', 20);
  const proM = computePlanPricing('PROFESSIONAL', 'monthly', 20);
  const bizM = computePlanPricing('BUSINESS', 'monthly', 20);
  const entM = computePlanPricing('ENTERPRISE', 'monthly', 20);

  assert.equal(starterM.billedAmountCents, 2900);
  assert.equal(proM.billedAmountCents, 7900);
  assert.equal(bizM.billedAmountCents, 19900);
  assert.equal(entM.isCustom, true);
  assert.equal(entM.billedAmountCents, null);
  assert.equal(entM.displayAmount, 'Custom pricing');

  const proA = computePlanPricing('PROFESSIONAL', 'annual', 20);
  assert.equal(proA.monthlyEquivalentCents, 6320); // $79 * 0.8 = $63.20
  assert.equal(proA.billedAmountCents, 6320 * 12);
  assert.equal(proA.annualSavingsCents, 7900 * 12 - 6320 * 12);
});

test('Upgrade and downgrade ordering matches commercial hierarchy', () => {
  assert.equal(isPlanUpgrade('STARTER', 'PROFESSIONAL'), true);
  assert.equal(isPlanUpgrade('PROFESSIONAL', 'BUSINESS'), true);
  assert.equal(isPlanUpgrade('BUSINESS', 'ENTERPRISE'), true);
  assert.equal(isPlanUpgrade('BUSINESS', 'STARTER'), false);

  assert.equal(isPlanDowngrade('BUSINESS', 'PROFESSIONAL'), true);
  assert.equal(isPlanDowngrade('PROFESSIONAL', 'STARTER'), true);
  assert.equal(isPlanDowngrade('STARTER', 'PROFESSIONAL'), false);
});

test('Trial countdown and entitlements transition across all subscription statuses', () => {
  const now = 1_750_000_000_000;
  const sub = createInitialSubscriptionRecord('org_1', 'STARTER', now, 'trialing');
  sub.trialStartedAtMs = now;
  sub.trialEndsAtMs = now + 7 * 86_400_000;
  sub.planId = 'PROFESSIONAL';

  const countdown = computeRemainingTrialMs(sub, now + 2 * 86_400_000);
  assert.equal(countdown.isTrialing, true);
  assert.equal(countdown.isExpired, false);
  assert.equal(countdown.remainingDays, 5);

  const entActiveTrial = evaluateSubscriptionEntitlements(sub, 'STARTER', now + 86_400_000);
  assert.equal(entActiveTrial.effectivePlanId, 'PROFESSIONAL');
  assert.equal(entActiveTrial.agentLimit, 25);
  assert.equal(entActiveTrial.allowsNewAgents, true);

  // Elapsed trial auto-restricts entitlements
  const entElapsed = evaluateSubscriptionEntitlements(sub, 'PROFESSIONAL', now + 8 * 86_400_000);
  assert.equal(entElapsed.allowsNewAgents, false);
  assert.equal(entElapsed.agentLimit, 0);

  // Past due pauses new agents while keeping existing plan enforcement visible
  const pastDue = { ...sub, status: 'past_due' as const, trialEndsAtMs: null };
  const entPastDue = evaluateSubscriptionEntitlements(pastDue, 'PROFESSIONAL', now);
  assert.equal(entPastDue.allowsNewAgents, false);
  assert.equal(entPastDue.allowsActiveEnforcement, true);
  assert.equal(entPastDue.agentLimit, 25);

  // Canceled revokes agent quota
  const canceled = { ...sub, status: 'canceled' as const, trialEndsAtMs: null };
  const entCanceled = evaluateSubscriptionEntitlements(canceled, 'PROFESSIONAL', now);
  assert.equal(entCanceled.allowsNewAgents, false);
  assert.equal(entCanceled.agentLimit, 0);
});

test('BillingService prevents cross-organization trial abuse for the same principal UID or email', async () => {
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

  await svc.startNoCardTrial({
    org: ctx1,
    planId: 'PROFESSIONAL',
    actorUid: 'uid_alice',
    actorEmail: 'Alice@Example.com',
    audit: async () => {},
    nowMs: 1_750_000_000_000,
  });

  // Same user trying on second org is rejected
  await assert.rejects(
    () =>
      svc.startNoCardTrial({
        org: ctx2,
        planId: 'BUSINESS',
        actorUid: 'uid_alice',
        actorEmail: 'alice@example.com',
        audit: async () => {},
        nowMs: 1_750_000_010_000,
      }),
    (err: unknown) =>
      err instanceof Error &&
      err.message.includes('already claimed a trial')
  );

  // Different UID sharing same normalized email is also rejected
  await assert.rejects(
    () =>
      svc.startNoCardTrial({
        org: ctx2,
        planId: 'STARTER',
        actorUid: 'uid_alice_alt',
        actorEmail: '  ALICE@example.com ',
        audit: async () => {},
        nowMs: 1_750_000_020_000,
      }),
    (err: unknown) =>
      err instanceof Error &&
      err.message.includes('already claimed a trial')
  );
});

test('Currency normalization and cents formatting fall back safely for invalid currency codes', () => {
  assert.equal(normalizeCurrencyCode('usd'), 'USD');
  assert.equal(normalizeCurrencyCode(' eur '), 'EUR');
  assert.equal(normalizeCurrencyCode('2008'), 'USD');
  assert.equal(normalizeCurrencyCode('MY_CURRENCY'), 'USD');
  assert.equal(normalizeCurrencyCode(''), 'USD');
  assert.equal(normalizeCurrencyCode(null), 'USD');
  assert.equal(normalizeCurrencyCode(2008), 'USD');

  assert.equal(formatCentsAmount(7900, '2008'), '$79');
  assert.equal(formatCentsAmount(6320, 'USD'), '$63.20');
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
