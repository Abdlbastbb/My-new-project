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
  isSafePayPalApproveUrl,
  isValidPayPalClientId,
  isValidPayPalPlanId,
  normalizeCurrencyCode,
  resolveClientCheckoutStrategy,
  resolvePlanCadence,
} from './billingDomain';
import { BillingService } from '../../server/billing/billingService';
import {
  BillingConfigurationError,
  PayPalProviderAdapter,
  clearPayPalPlanVerificationCache,
  encodePayPalCustomId,
  getBillingConfigFromEnv,
  getPayPalApiBaseUrl,
  isPlaceholderSecret,
  isTrustedPayPalCertUrl,
  parsePayPalCustomId,
  resolvePayPalEnvironment,
  resolvePayPalReadiness,
  readEnvTrimmed,
  sanitizeCapabilitiesForPublic,
} from '../../server/billing/providers';
import { hasValidNetlifyBlobsPayload, normalizeNetlifyPath } from '../../netlify/functions/api';
import {
  clearDynamicPayPalConfigCache,
  hydrateDynamicPayPalConfig,
  loadOrgBundleFromStore,
  lookupOrgIdByProviderRefsFromStore,
  saveDynamicPayPalConfig,
  saveOrgBundleToStore,
  setTestBlobStoreOverride,
  type BlobStoreLike,
} from '../../server/billing/persistenceStore';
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

function makeJsonResponse(status: number, body: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const VALID_PAYPAL_ENV = {
  BILLING_PROVIDER: 'paypal',
  BILLING_DEFAULT_CURRENCY: 'USD',
  PAYPAL_ENVIRONMENT: 'sandbox',
  PAYPAL_CHECKOUT_ENABLED: 'true',
  PAYPAL_CLIENT_ID: 'ASandboxClientId0123456789ABCDEF',
  PAYPAL_CLIENT_SECRET: 'ESandboxClientSecret0123456789ABCDEF',
  PAYPAL_WEBHOOK_ID: 'WH_SANDBOX_0123456789',
  PAYPAL_PLAN_STARTER_MONTHLY: 'P-STARTERMONTHLY001',
  PAYPAL_PLAN_PRO_MONTHLY: 'P-PROMONTHLY000001',
  PAYPAL_PLAN_PRO_ANNUAL: 'P-PROANNUAL0000001',
  PAYPAL_PLAN_COMPANY_ANNUAL: 'P-COMPANYANNUAL001',
  PAYPAL_COMPANY_TRIAL_APPROVED: 'true',
  PAYPAL_COMPANY_TRIAL_DAYS: '7',
};

function withSavedEnv(overrides: Record<string, string | undefined>, fn: () => Promise<void> | void) {
  const keys = Array.from(
    new Set([
      ...Object.keys(VALID_PAYPAL_ENV),
      'PAYPAL_SANDBOX_TESTED',
      'NETLIFY',
      'CONTEXT',
      'NODE_ENV',
      'URL',
      ...Object.keys(overrides),
    ])
  );
  const saved: Record<string, string | undefined> = {};
  for (const k of keys) saved[k] = process.env[k];

  const apply = async () => {
    clearPayPalPlanVerificationCache();
    clearDynamicPayPalConfigCache();
    setTestBlobStoreOverride(null);
    for (const [k, v] of Object.entries(overrides)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    return await fn();
  };

  return Promise.resolve()
    .then(apply)
    .finally(() => {
      clearPayPalPlanVerificationCache();
      clearDynamicPayPalConfigCache();
      setTestBlobStoreOverride(null);
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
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

test('Entitlements restrict suspended, past_due, canceled, and expired subscriptions accurately', () => {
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

  const entElapsed = evaluateSubscriptionEntitlements(sub, 'COMPANY', now + 8 * 86_400_000);
  assert.equal(entElapsed.allowsNewAgents, false);
  assert.equal(entElapsed.agentLimit, 0);

  const pastDue = {
    ...sub,
    status: 'past_due' as const,
    trialEndsAtMs: null,
    planId: 'PROFESSIONAL' as const,
  };
  const entPastDue = evaluateSubscriptionEntitlements(pastDue, 'PROFESSIONAL', now);
  assert.equal(entPastDue.allowsNewAgents, false);
  assert.equal(entPastDue.allowsActiveEnforcement, true);
  assert.equal(entPastDue.agentLimit, 25);

  const suspended = { ...sub, status: 'suspended' as const, trialEndsAtMs: null };
  const entSuspended = evaluateSubscriptionEntitlements(suspended, 'COMPANY', now);
  assert.equal(entSuspended.allowsNewAgents, false);
  assert.equal(entSuspended.allowsActiveEnforcement, false);
  assert.equal(entSuspended.agentLimit, 0);

  const canceled = { ...sub, status: 'canceled' as const, trialEndsAtMs: null };
  const entCanceled = evaluateSubscriptionEntitlements(canceled, 'COMPANY', now);
  assert.equal(entCanceled.allowsNewAgents, false);
  assert.equal(entCanceled.agentLimit, 0);
});

test('PayPal Plan ID, Client ID, Cert URL, and readiness validators enforce strict safety', () => {
  assert.equal(isValidPayPalPlanId('P-5ML4271244454362WXNWU5NQ'), true);
  assert.equal(isValidPayPalPlanId('JULF6T2P9YRQQ'), false);
  assert.equal(isValidPayPalPlanId('pri_01abc'), false);
  assert.equal(isValidPayPalPlanId(''), false);

  assert.equal(
    isValidPayPalClientId('BAAqGK0wAmgsTwTXgnX_piBISptBcHzFCn7A2jmZRgnIN-1NCiKE0zIPyW3phNzk0IWoDD5Tu0DdN6wNP8'),
    true
  );
  assert.equal(isValidPayPalClientId('YOUR_PAYPAL_CLIENT_ID'), false);
  assert.equal(isValidPayPalClientId('short'), false);

  assert.equal(isPlaceholderSecret('YOUR_PAYPAL_SECRET'), true);
  assert.equal(isPlaceholderSecret('REPLACE_WITH_SECRET'), true);
  assert.equal(isPlaceholderSecret('<secret>'), true);
  assert.equal(isPlaceholderSecret('ESandboxSecret0123456789'), false);

  assert.equal(isTrustedPayPalCertUrl('https://api.paypal.com/v1/notifications/certs/CERT-1'), true);
  assert.equal(
    isTrustedPayPalCertUrl('https://api.sandbox.paypal.com/v1/notifications/certs/CERT-1'),
    true
  );
  assert.equal(isTrustedPayPalCertUrl('http://api.paypal.com/v1/cert'), false);
  assert.equal(isTrustedPayPalCertUrl('https://evil.example.com/cert.pem'), false);

  const encoded = encodePayPalCustomId({ orgId: 'org_demo_1', sessionId: 'chk_abc123' });
  assert.deepEqual(parsePayPalCustomId(encoded), {
    orgId: 'org_demo_1',
    checkoutSessionId: 'chk_abc123',
  });
  assert.deepEqual(parsePayPalCustomId('org_plain_id'), { orgId: 'org_plain_id' });

  assert.equal(getPayPalApiBaseUrl('sandbox'), 'https://api-m.sandbox.paypal.com');
  assert.equal(getPayPalApiBaseUrl('production'), 'https://api-m.paypal.com');
});

test('PayPal readiness matrix accurately distinguishes unconfigured, sandbox, and production states', () => {
  assert.equal(
    resolvePayPalReadiness({
      clientIdConfigured: false,
      clientSecretConfigured: false,
      webhookIdConfigured: false,
      allRequiredPlanIdsConfigured: false,
      checkoutEnabled: false,
      sandboxTested: false,
      env: 'sandbox',
    }).readinessState,
    'not_configured'
  );

  assert.equal(
    resolvePayPalReadiness({
      clientIdConfigured: true,
      clientSecretConfigured: true,
      webhookIdConfigured: true,
      allRequiredPlanIdsConfigured: true,
      checkoutEnabled: true,
      sandboxTested: false,
      env: 'sandbox',
    }).readinessState,
    'sandbox_configured'
  );

  assert.equal(
    resolvePayPalReadiness({
      clientIdConfigured: true,
      clientSecretConfigured: true,
      webhookIdConfigured: true,
      allRequiredPlanIdsConfigured: true,
      checkoutEnabled: true,
      sandboxTested: true,
      env: 'sandbox',
    }).readinessState,
    'sandbox_tested'
  );

  assert.equal(
    resolvePayPalReadiness({
      clientIdConfigured: true,
      clientSecretConfigured: false,
      webhookIdConfigured: false,
      allRequiredPlanIdsConfigured: false,
      checkoutEnabled: false,
      sandboxTested: false,
      env: 'production',
    }).readinessState,
    'live_credentials_missing'
  );

  assert.equal(
    resolvePayPalReadiness({
      clientIdConfigured: true,
      clientSecretConfigured: true,
      webhookIdConfigured: true,
      allRequiredPlanIdsConfigured: true,
      checkoutEnabled: false,
      sandboxTested: false,
      env: 'production',
    }).readinessState,
    'live_checkout_disabled'
  );

  assert.equal(
    resolvePayPalReadiness({
      clientIdConfigured: true,
      clientSecretConfigured: true,
      webhookIdConfigured: true,
      allRequiredPlanIdsConfigured: true,
      checkoutEnabled: true,
      sandboxTested: true,
      env: 'production',
    }).readinessState,
    'live_checkout_enabled'
  );
});

test('Currency normalization and environment config always select PayPal as sole active provider', async () => {
  assert.equal(normalizeCurrencyCode('usd'), 'USD');
  assert.equal(normalizeCurrencyCode('2008'), 'USD');
  assert.equal(formatCentsAmount(3900, 'USD'), '$39');
  assert.equal(formatCentsAmount(129000, 'USD'), '$1,290');

  await withSavedEnv(
    {
      BILLING_PROVIDER: 'paddle',
      BILLING_DEFAULT_CURRENCY: '2008',
      PAYPAL_ENVIRONMENT: 'live',
    },
    () => {
      const cfg = getBillingConfigFromEnv();
      assert.equal(cfg.providerId, 'paypal');
      assert.equal(cfg.currency, 'USD');
      assert.equal(resolvePayPalEnvironment(), 'production');
    }
  );
});

test('Client checkout strategy selects paypal_sdk_buttons only when fully enabled and rejects forged redirects', () => {
  const sdkStrategy = resolveClientCheckoutStrategy({
    capabilities: {
      activeProvider: 'paypal',
      supportsPayPalSdkCheckout: true,
      paypalClientId: 'ASandboxClientId0123456789ABCDEF',
      environment: 'sandbox',
      commercial: {
        pricesConfirmed: true,
        allRequiredPlanIdsConfigured: true,
        companyTrialApprovedByAdmin: false,
        companyTrialDays: 7,
        checkoutEnabled: true,
        sandboxTested: false,
        readinessState: 'sandbox_configured',
        readinessLabel: 'Sandbox configured',
        planMappings: [],
        purchasingEnabled: true,
        purchasingBlockedReason: null,
      },
    },
    currentOrigin: 'http://127.0.0.1:3000',
  });
  assert.equal(sdkStrategy.mode, 'paypal_sdk_buttons');

  assert.equal(
    isSafePayPalApproveUrl('http://127.0.0.1:3000/?checkout=success', 'http://127.0.0.1:3000'),
    false
  );
  assert.equal(
    isSafePayPalApproveUrl('https://evil.example.com/approve', 'http://127.0.0.1:3000'),
    false
  );
  assert.equal(
    isSafePayPalApproveUrl('https://www.sandbox.paypal.com/webapps/billing/subscriptions?ba_token=BA-123', 'http://127.0.0.1:3000'),
    true
  );

  const disabledStrategy = resolveClientCheckoutStrategy({
    capabilities: {
      activeProvider: 'paypal',
      supportsPayPalSdkCheckout: false,
      paypalClientId: 'BAAqGK0wAmgsTwTXgnX_piBISptBcHzFCn7A2jmZRgnIN-1NCiKE0zIPyW3phNzk0IWoDD5Tu0DdN6wNP8',
      environment: 'production',
      commercial: {
        pricesConfirmed: false,
        allRequiredPlanIdsConfigured: false,
        companyTrialApprovedByAdmin: false,
        companyTrialDays: 7,
        checkoutEnabled: false,
        sandboxTested: false,
        readinessState: 'live_credentials_missing',
        readinessLabel: 'Live credentials missing',
        planMappings: [],
        purchasingEnabled: false,
        purchasingBlockedReason: 'Missing PAYPAL_CLIENT_SECRET',
      },
    },
  });
  assert.equal(disabledStrategy.mode, 'error');
});

test('Missing secrets and 401 OAuth environment mismatch fail closed without leaking secrets', async () => {
  await withSavedEnv(
    {
      ...VALID_PAYPAL_ENV,
      PAYPAL_CLIENT_SECRET: undefined,
      PAYPAL_WEBHOOK_ID: undefined,
    },
    async () => {
      const adapter = new PayPalProviderAdapter();
      const caps = adapter.getCapabilities({
        trialDays: 0,
        annualDiscountPct: 0,
        defaultTrialMode: 'payment_method_required',
      });
      assert.equal(caps.commercial.purchasingEnabled, false);
      assert.ok(caps.commercial.purchasingBlockedReason?.includes('PAYPAL_CLIENT_SECRET'));
      assert.ok(caps.commercial.purchasingBlockedReason?.includes('PAYPAL_WEBHOOK_ID'));

      await assert.rejects(
        () =>
          adapter.createCheckoutSession({
            sessionId: 'chk_1',
            orgId: 'org_1',
            orgName: 'Org 1',
            customerEmail: 'admin@org.test',
            customerUid: 'uid_1',
            planId: 'STARTER',
            cadence: 'monthly',
            startWithTrial: false,
            trialDays: 0,
            trialMode: 'payment_method_required',
            successUrl: 'http://127.0.0.1:3000/?checkout=success',
            cancelUrl: 'http://127.0.0.1:3000/?checkout=cancel',
            annualDiscountPct: 0,
          }),
        (err: unknown) => err instanceof BillingConfigurationError && err.status === 503
      );
    }
  );

  // 401 invalid_client from PayPal OAuth produces CREDENTIAL_ENVIRONMENT_MISMATCH
  await withSavedEnv(VALID_PAYPAL_ENV, async () => {
    const adapter = new PayPalProviderAdapter({
      fetchImpl: async () =>
        makeJsonResponse(401, {
          error: 'invalid_client',
          error_description: 'Client Authentication failed',
        }),
    });
    await assert.rejects(
      () => adapter.getSubscriptionDetails('I-1234567890'),
      (err: unknown) =>
        err instanceof BillingConfigurationError &&
        err.code === 'CREDENTIAL_ENVIRONMENT_MISMATCH' &&
        err.status === 401
    );
  });
});

test('Trial policy rejects Starter/Pro and enforces PayPal Checkout & admin approval for Company', async () => {
  await withSavedEnv(
    {
      ...VALID_PAYPAL_ENV,
      PAYPAL_COMPANY_TRIAL_APPROVED: 'false',
    },
    async () => {
      const svc = new BillingService(() => new PayPalProviderAdapter());
      const org = makeOrg('org_trial_1');
      const ctx = {
        organization: org,
        agentCount: 0,
        memberCount: 1,
        billing: svc.createOrgBillingState(org, undefined, 'none'),
      };

      await assert.rejects(
        () => svc.requestTrialActivation({ org: ctx, planId: 'STARTER' }),
        (err: unknown) => err instanceof BillingConfigurationError && err.code === 'TRIAL_NOT_AVAILABLE_FOR_PLAN'
      );

      await assert.rejects(
        () => svc.requestTrialActivation({ org: ctx, planId: 'COMPANY' }),
        (err: unknown) => err instanceof BillingConfigurationError && err.code === 'TRIAL_NOT_ENABLED'
      );

      await assert.rejects(
        () =>
          svc.createCheckoutSession({
            org: ctx,
            planId: 'COMPANY',
            cadence: 'annual',
            startWithTrial: true,
            actorUid: 'uid_a',
            actorEmail: 'a@example.com',
            originUrl: 'http://127.0.0.1:3000',
            audit: async () => {},
          }),
        (err: unknown) => err instanceof BillingConfigurationError && err.code === 'TRIAL_NOT_ENABLED'
      );
    }
  );
});

test('PayPalProviderAdapter + BillingService full subscription checkout, verification, revision, cancel, and 9 webhook events', async () => {
  await withSavedEnv(VALID_PAYPAL_ENV, async () => {
    const remoteSubs = new Map<string, Record<string, any>>();
    const apiCalls: Array<{ method: string; path: string; body?: any }> = [];
    let verifyShouldFail = false;

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const parsed = new URL(url);
      const method = (init?.method || 'GET').toUpperCase();
      const body =
        typeof init?.body === 'string' && parsed.pathname !== '/v1/oauth2/token'
          ? JSON.parse(init.body)
          : undefined;
      apiCalls.push({ method, path: parsed.pathname, body });

      if (parsed.pathname === '/v1/oauth2/token') {
        return makeJsonResponse(200, {
          access_token: 'pp_test_access_token_123',
          expires_in: 3600,
        });
      }

      if (parsed.pathname.startsWith('/v1/billing/plans/') && method === 'GET') {
        const planId = parsed.pathname.split('/').pop()!;
        const priceMap: Record<string, { value: string; unit: string; trial?: boolean }> = {
          'P-STARTERMONTHLY001': { value: '39.00', unit: 'MONTH' },
          'P-PROMONTHLY000001': { value: '129.00', unit: 'MONTH' },
          'P-PROANNUAL0000001': { value: '1290.00', unit: 'YEAR' },
          'P-COMPANYANNUAL001': { value: '3600.00', unit: 'YEAR', trial: true },
        };
        const cfg = priceMap[planId];
        if (!cfg) return makeJsonResponse(404, { message: 'Plan not found' });
        return makeJsonResponse(200, {
          id: planId,
          status: 'ACTIVE',
          billing_cycles: [
            ...(cfg.trial
              ? [
                  {
                    tenure_type: 'TRIAL',
                    frequency: { interval_unit: 'DAY', interval_count: 7 },
                  },
                ]
              : []),
            {
              tenure_type: 'REGULAR',
              frequency: { interval_unit: cfg.unit, interval_count: 1 },
              pricing_scheme: {
                fixed_price: { value: cfg.value, currency_code: 'USD' },
              },
            },
          ],
        });
      }

      if (parsed.pathname === '/v1/billing/subscriptions' && method === 'POST') {
        const subId = 'I-SANDBOXSUB001';
        const rec = {
          id: subId,
          status: 'APPROVAL_PENDING',
          plan_id: body.plan_id,
          custom_id: body.custom_id,
          subscriber: body.subscriber,
          links: [
            {
              rel: 'approve',
              href: `https://www.sandbox.paypal.com/webapps/billing/subscriptions?ba_token=${subId}`,
              method: 'GET',
            },
          ],
        };
        remoteSubs.set(subId, rec);
        return makeJsonResponse(201, rec);
      }

      if (parsed.pathname.match(/^\/v1\/billing\/subscriptions\/[^/]+$/) && method === 'GET') {
        const subId = parsed.pathname.split('/').pop()!;
        const rec = remoteSubs.get(subId);
        if (!rec) return makeJsonResponse(404, { message: 'Not found' });
        return makeJsonResponse(200, rec);
      }

      if (parsed.pathname.endsWith('/revise') && method === 'POST') {
        const subId = parsed.pathname.split('/')[4];
        const rec = remoteSubs.get(subId)!;
        rec.plan_id = body.plan_id;
        return makeJsonResponse(200, {
          plan_id: body.plan_id,
          links: [],
        });
      }

      if (parsed.pathname.endsWith('/cancel') && method === 'POST') {
        const subId = parsed.pathname.split('/')[4];
        const rec = remoteSubs.get(subId);
        if (rec) rec.status = 'CANCELLED';
        return new Response(null, { status: 204 });
      }

      if (parsed.pathname === '/v1/notifications/verify-webhook-signature' && method === 'POST') {
        return makeJsonResponse(200, {
          verification_status: verifyShouldFail ? 'FAILURE' : 'SUCCESS',
        });
      }

      return makeJsonResponse(404, { message: 'Unhandled endpoint' });
    };

    const adapterFactory = () => new PayPalProviderAdapter({ fetchImpl: fakeFetch });
    const svc = new BillingService(adapterFactory);

    const org1 = makeOrg('org_pp_1');
    const org2 = makeOrg('org_pp_2');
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

    // 1. Catalog verification queries all 4 PayPal plans
    const verifiedCatalog = await svc.verifyPayPalCatalog();
    assert.equal(verifiedCatalog.planMappings.length, 4);
    assert.equal(
      verifiedCatalog.planMappings.every((m) => m.verifiedWithPayPal && m.matchesProposedPrice),
      true
    );

    // 2. Checkout creation creates APPROVAL_PENDING PayPal subscription without activating org
    const nowMs = 1_760_000_000_000;
    const sess = await svc.createCheckoutSession({
      org: ctx1,
      planId: 'COMPANY',
      cadence: 'annual',
      startWithTrial: true,
      actorUid: 'uid_owner',
      actorEmail: 'owner@acme.test',
      originUrl: 'http://127.0.0.1:3000',
      audit: async () => {},
      nowMs,
    });
    assert.equal(sess.paypalSubscriptionId, 'I-SANDBOXSUB001');
    assert.equal(sess.paypalPlanId, 'P-COMPANYANNUAL001');
    assert.equal(ctx1.billing.subscription.status, 'none');

    // 3. Server verification while APPROVAL_PENDING does NOT activate
    const pendingVerify = await svc.verifyAndSyncPayPalSubscription({
      org: ctx1,
      subscriptionId: 'I-SANDBOXSUB001',
      sessionId: sess.id,
      actorUid: 'uid_owner',
      actorEmail: 'owner@acme.test',
      audit: async () => {},
      nowMs: nowMs + 1000,
    });
    assert.equal(pendingVerify.verified, true);
    assert.equal(pendingVerify.activated, false);
    assert.equal(ctx1.billing.subscription.status, 'none');

    // Cross-tenant verification rejected with 403
    await assert.rejects(
      () =>
        svc.verifyAndSyncPayPalSubscription({
          org: ctx2,
          subscriptionId: 'I-SANDBOXSUB001',
          actorUid: 'uid_attacker',
          actorEmail: 'evil@other.test',
          audit: async () => {},
          nowMs: nowMs + 1500,
        }),
      (err: unknown) => err instanceof BillingConfigurationError && err.status === 403
    );

    // 4. Simulate PayPal buyer approval -> ACTIVE trial in PayPal -> server verify activates trialing
    remoteSubs.set('I-SANDBOXSUB001', {
      id: 'I-SANDBOXSUB001',
      status: 'ACTIVE',
      plan_id: 'P-COMPANYANNUAL001',
      custom_id: encodePayPalCustomId({ orgId: org1.id, sessionId: sess.id }),
      start_time: new Date(nowMs + 2000).toISOString(),
      subscriber: { payer_id: 'PAYER123', email_address: 'owner@acme.test' },
      billing_info: {
        next_billing_time: new Date(nowMs + 7 * 86_400_000).toISOString(),
        cycle_executions: [{ tenure_type: 'TRIAL', cycles_completed: 1, cycles_remaining: 0 }],
      },
    });
    const activeTrialVerify = await svc.verifyAndSyncPayPalSubscription({
      org: ctx1,
      subscriptionId: 'I-SANDBOXSUB001',
      sessionId: sess.id,
      actorUid: 'uid_owner',
      actorEmail: 'owner@acme.test',
      audit: async () => {},
      nowMs: nowMs + 2000,
    });
    assert.equal(activeTrialVerify.activated, true);
    assert.equal(ctx1.billing.subscription.status, 'trialing');
    assert.equal(ctx1.billing.subscription.planId, 'COMPANY');
    assert.equal(svc.checkTrialEligibility(ctx2, 'uid_owner', 'owner@acme.test').eligible, false);

    // 5. Webhook verification guards & all 9 events
    const makeWebhookHeaders = (tsMs: number, certUrl = 'https://api.sandbox.paypal.com/v1/notifications/certs/CERT-1') => ({
      'paypal-transmission-id': `tx_${tsMs}`,
      'paypal-transmission-time': new Date(tsMs).toISOString(),
      'paypal-transmission-sig': 'sig_ok',
      'paypal-cert-url': certUrl,
      'paypal-auth-algo': 'SHA256withRSA',
    });

    // Reject untrusted cert URL
    await assert.rejects(
      () =>
        svc.processWebhookRequest({
          rawBody: '{}',
          headers: makeWebhookHeaders(nowMs + 5000, 'https://attacker.test/cert.pem'),
          resolveOrg: (id) => orgMap.get(id),
          appendOrgAudit: async () => {},
          nowMs: nowMs + 5000,
        }),
      (err: unknown) => err instanceof BillingConfigurationError && err.status === 401
    );

    // Reject expired replay timestamp (>300s)
    await assert.rejects(
      () =>
        svc.processWebhookRequest({
          rawBody: '{}',
          headers: makeWebhookHeaders(nowMs - 400_000),
          resolveOrg: (id) => orgMap.get(id),
          appendOrgAudit: async () => {},
          nowMs: nowMs + 5000,
        }),
      (err: unknown) => err instanceof BillingConfigurationError && err.status === 401
    );

    // Reject PayPal FAILURE verification status
    verifyShouldFail = true;
    await assert.rejects(
      () =>
        svc.processWebhookRequest({
          rawBody: JSON.stringify({ id: 'WH-FAIL', event_type: 'BILLING.SUBSCRIPTION.ACTIVATED' }),
          headers: makeWebhookHeaders(nowMs + 5000),
          resolveOrg: (id) => orgMap.get(id),
          appendOrgAudit: async () => {},
          nowMs: nowMs + 5000,
        }),
      (err: unknown) => err instanceof BillingConfigurationError && err.status === 401
    );
    verifyShouldFail = false;

    const sendWebhook = async (evt: Record<string, any>, tsOffsetMs: number) => {
      const ts = nowMs + tsOffsetMs;
      return svc.processWebhookRequest({
        rawBody: JSON.stringify({
          create_time: new Date(ts).toISOString(),
          ...evt,
        }),
        headers: makeWebhookHeaders(ts),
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
        nowMs: ts,
      });
    };

    // CREATED does not activate org_pp_2
    await sendWebhook(
      {
        id: 'EVT_CREATED_1',
        event_type: 'BILLING.SUBSCRIPTION.CREATED',
        resource: {
          id: 'I-SUB-ORG2',
          plan_id: 'P-STARTERMONTHLY001',
          custom_id: encodePayPalCustomId({ orgId: org2.id }),
        },
      },
      10_000
    );
    assert.equal(ctx2.billing.subscription.status, 'none');

    // ACTIVATED unlocks org_pp_2 STARTER
    const act2 = await sendWebhook(
      {
        id: 'EVT_ACT_2',
        event_type: 'BILLING.SUBSCRIPTION.ACTIVATED',
        resource: {
          id: 'I-SUB-ORG2',
          plan_id: 'P-STARTERMONTHLY001',
          status: 'ACTIVE',
          subscriber: { payer_id: 'PAYER_ORG2' },
          billing_info: {
            next_billing_time: new Date(nowMs + 30 * 86_400_000).toISOString(),
            last_payment: { amount: { value: '39.00', currency_code: 'USD' } },
          },
          custom_id: encodePayPalCustomId({ orgId: org2.id }),
        },
      },
      12_000
    );
    assert.equal(act2.subscription.status, 'active');
    assert.equal(act2.subscription.planId, 'STARTER');

    // Duplicate webhook returns duplicate=true idempotently
    const dupAct = await sendWebhook(
      {
        id: 'EVT_ACT_2',
        event_type: 'BILLING.SUBSCRIPTION.ACTIVATED',
        resource: {
          id: 'I-SUB-ORG2',
          plan_id: 'P-STARTERMONTHLY001',
          custom_id: encodePayPalCustomId({ orgId: org2.id }),
        },
      },
      13_000
    );
    assert.equal(dupAct.duplicate, true);

    // UPDATED resolves by providerSubscriptionId without custom_id and upgrades to PRO annual
    const upd2 = await sendWebhook(
      {
        id: 'EVT_UPD_3',
        event_type: 'BILLING.SUBSCRIPTION.UPDATED',
        resource: {
          id: 'I-SUB-ORG2',
          plan_id: 'P-PROANNUAL0000001',
          status: 'ACTIVE',
        },
      },
      15_000
    );
    assert.equal(upd2.subscription.planId, 'PROFESSIONAL');
    assert.equal(upd2.subscription.cadence, 'annual');

    // PAYMENT.SALE.COMPLETED records paid invoice
    await sendWebhook(
      {
        id: 'EVT_SALE_4',
        event_type: 'PAYMENT.SALE.COMPLETED',
        resource: {
          id: 'SALE-001',
          billing_agreement_id: 'I-SUB-ORG2',
          amount: { total: '1290.00', currency: 'USD' },
        },
      },
      20_000
    );
    assert.ok(ctx2.billing.invoices.some((i) => i.providerInvoiceId === 'SALE-001' && i.status === 'paid'));

    // PAYMENT.SALE.DENIED moves subscription to past_due
    await sendWebhook(
      {
        id: 'EVT_DENIED_5',
        event_type: 'PAYMENT.SALE.DENIED',
        resource: {
          id: 'SALE-FAIL-1',
          billing_agreement_id: 'I-SUB-ORG2',
          amount: { total: '1290.00', currency: 'USD' },
        },
      },
      25_000
    );
    assert.equal(ctx2.billing.subscription.status, 'past_due');

    // PAYMENT.SALE.REFUNDED updates SALE-001 -> refunded
    await sendWebhook(
      {
        id: 'EVT_REFUND_6',
        event_type: 'PAYMENT.SALE.REFUNDED',
        resource: {
          id: 'REFUND-001',
          sale_id: 'SALE-001',
          billing_agreement_id: 'I-SUB-ORG2',
          amount: { total: '1290.00', currency: 'USD' },
        },
      },
      30_000
    );
    assert.equal(
      ctx2.billing.invoices.find((i) => i.providerInvoiceId === 'SALE-001')?.status,
      'refunded'
    );

    // SUSPENDED locks entitlements
    await sendWebhook(
      {
        id: 'EVT_SUSP_7',
        event_type: 'BILLING.SUBSCRIPTION.SUSPENDED',
        resource: { id: 'I-SUB-ORG2', status: 'SUSPENDED' },
      },
      35_000
    );
    assert.equal(ctx2.billing.subscription.status, 'suspended');
    assert.equal(evaluateSubscriptionEntitlements(ctx2.billing.subscription, 'PROFESSIONAL').agentLimit, 0);

    // EXPIRED
    await sendWebhook(
      {
        id: 'EVT_EXP_8',
        event_type: 'BILLING.SUBSCRIPTION.EXPIRED',
        resource: { id: 'I-SUB-ORG2', status: 'EXPIRED' },
      },
      40_000
    );
    assert.equal(ctx2.billing.subscription.status, 'expired');

    // CANCELLED
    await sendWebhook(
      {
        id: 'EVT_CAN_9',
        event_type: 'BILLING.SUBSCRIPTION.CANCELLED',
        resource: { id: 'I-SUB-ORG2', status: 'CANCELLED' },
      },
      45_000
    );
    assert.equal(ctx2.billing.subscription.status, 'canceled');

    // Plan revision + cancel on org_pp_1 via PayPal REST API
    const rev = await svc.changeSubscriptionPlan({
      org: ctx1,
      targetPlanId: 'PROFESSIONAL',
      cadence: 'annual',
      actorUid: 'uid_owner',
      actorEmail: 'owner@acme.test',
      audit: async () => {},
      nowMs: nowMs + 50_000,
    });
    assert.equal(rev.subscription.planId, 'PROFESSIONAL');
    assert.equal(rev.subscription.cadence, 'annual');

    const canceled = await svc.cancelSubscription({
      org: ctx1,
      immediate: true,
      reason: 'Unit test teardown',
      actorUid: 'uid_owner',
      actorEmail: 'owner@acme.test',
      audit: async () => {},
      nowMs: nowMs + 55_000,
    });
    assert.equal(canceled.status, 'canceled');
    assert.ok(apiCalls.some((c) => c.path.endsWith('/revise')));
    assert.ok(apiCalls.some((c) => c.path.endsWith('/cancel')));
  });
});

function createInMemoryBlobStore(): BlobStoreLike {
  const data = new Map<string, string>();
  return {
    async get(key: string, opts?: { type?: 'json' | 'text' }) {
      const raw = data.get(key);
      if (raw === undefined) return null;
      return opts?.type === 'text' ? raw : JSON.parse(raw);
    },
    async setJSON(key: string, value: unknown) {
      data.set(key, JSON.stringify(value));
    },
  };
}

test('resolvePayPalEnvironment defaults to production on Netlify when PAYPAL_CLIENT_ID is present unless overridden', async () => {
  await withSavedEnv(
    {
      PAYPAL_ENVIRONMENT: undefined,
      PAYPAL_ENV: undefined,
      NETLIFY: 'true',
      CONTEXT: 'production',
      PAYPAL_CLIENT_ID: VALID_PAYPAL_ENV.PAYPAL_CLIENT_ID,
    },
    () => {
      assert.equal(resolvePayPalEnvironment(), 'production');
    }
  );

  await withSavedEnv(
    {
      PAYPAL_ENVIRONMENT: 'sandbox',
      NETLIFY: 'true',
      CONTEXT: 'production',
      PAYPAL_CLIENT_ID: VALID_PAYPAL_ENV.PAYPAL_CLIENT_ID,
    },
    () => {
      assert.equal(resolvePayPalEnvironment(), 'sandbox');
    }
  );

  await withSavedEnv(
    {
      PAYPAL_ENVIRONMENT: undefined,
      PAYPAL_ENV: undefined,
      NETLIFY: undefined,
      CONTEXT: undefined,
      NODE_ENV: 'development',
      PAYPAL_CLIENT_ID: VALID_PAYPAL_ENV.PAYPAL_CLIENT_ID,
    },
    () => {
      assert.equal(resolvePayPalEnvironment(), 'sandbox');
    }
  );
});

test('Netlify Blobs persistenceStore preserves dynamic PayPal config, org bundles, and provider index across cold starts', async () => {
  await withSavedEnv(VALID_PAYPAL_ENV, async () => {
    const blobStore = createInMemoryBlobStore();
    setTestBlobStoreOverride(blobStore);

    await saveDynamicPayPalConfig({
      env: 'production',
      discoveredPlanIds: {
        PAYPAL_PLAN_STARTER_MONTHLY: 'P-LIVE111111111111',
      },
      registeredWebhookId: 'WH-LIVE-9999',
      registeredWebhookUrl: 'https://sentinelsoftware.netlify.app/api/v1/billing/webhooks/paypal',
    });

    const org = makeOrg('org_blob_1', 'PROFESSIONAL');
    const svc = new BillingService(() => new PayPalProviderAdapter());
    const billing = svc.createOrgBillingState(org, undefined, 'active');
    billing.subscription.providerSubscriptionId = 'I-BLOBSUB001';
    billing.subscription.providerCustomerId = 'PAYER_BLOB_01';

    await saveOrgBundleToStore(org.id, {
      organization: org,
      members: [],
      agents: [],
      policies: [],
      billing: svc.exportOrgSnapshot(billing),
      updatedAtMs: Date.now(),
    });

    // Simulate cold-start instance clearing in-memory cache
    clearDynamicPayPalConfigCache();
    await hydrateDynamicPayPalConfig();

    const loadedBundle = await loadOrgBundleFromStore(org.id);
    assert.ok(loadedBundle);
    assert.equal(loadedBundle.billing.subscription.providerSubscriptionId, 'I-BLOBSUB001');

    const bySub = await lookupOrgIdByProviderRefsFromStore({
      providerSubscriptionId: 'I-BLOBSUB001',
    });
    assert.equal(bySub?.orgId, org.id);

    const byCust = await lookupOrgIdByProviderRefsFromStore({
      providerCustomerId: 'PAYER_BLOB_01',
    });
    assert.equal(byCust?.orgId, org.id);
  });
});

test('PayPal plan auto-discovery, live plan provisioning, webhook registration, and payment failure/reactivation events work end-to-end', async () => {
  await withSavedEnv(
    {
      ...VALID_PAYPAL_ENV,
      PAYPAL_ENVIRONMENT: 'production',
      PAYPAL_WEBHOOK_ID: undefined,
      PAYPAL_PLAN_STARTER_MONTHLY: undefined,
      PAYPAL_PLAN_PRO_MONTHLY: undefined,
      PAYPAL_PLAN_PRO_ANNUAL: undefined,
      PAYPAL_PLAN_COMPANY_ANNUAL: undefined,
      PAYPAL_CHECKOUT_ENABLED: undefined,
      BILLING_PAYPAL_MODE: 'subscriptions_api',
      NETLIFY: 'true',
      CONTEXT: 'production',
    },
    async () => {
      const blobStore = createInMemoryBlobStore();
      setTestBlobStoreOverride(blobStore);

      const createdPlans = new Map<string, any>([
        [
          'P-EXISTINGSTARTER01',
          {
            id: 'P-EXISTINGSTARTER01',
            name: 'SENTINEL Starter (Monthly)',
            status: 'ACTIVE',
            billing_cycles: [
              {
                tenure_type: 'REGULAR',
                frequency: { interval_unit: 'MONTH', interval_count: 1 },
                pricing_scheme: { fixed_price: { value: '39.00', currency_code: 'USD' } },
              },
            ],
          },
        ],
      ]);
      const webhooks = new Map<string, { id: string; url: string; event_types: Array<{ name: string }> }>();
      let planCreateSeq = 0;

      const fakeFetch: typeof fetch = async (input, init) => {
        const parsed = new URL(typeof input === 'string' ? input : input.toString());
        const method = (init?.method || 'GET').toUpperCase();
        const body =
          typeof init?.body === 'string' && parsed.pathname !== '/v1/oauth2/token'
            ? JSON.parse(init.body)
            : {};

        if (parsed.pathname === '/v1/oauth2/token') {
          return makeJsonResponse(200, { access_token: 'pp_live_tok', expires_in: 3600 });
        }
        if (parsed.pathname === '/v1/catalogs/products' && method === 'GET') {
          return makeJsonResponse(200, {
            total_items: 1,
            products: [{ id: 'PROD-SENTINEL-LIVE', name: 'SENTINEL AI Security Platform' }],
          });
        }
        if (parsed.pathname === '/v1/billing/plans' && method === 'GET') {
          const list = Array.from(createdPlans.values()).map((p) => ({
            id: p.id,
            name: p.name,
            status: p.status,
          }));
          return makeJsonResponse(200, { total_items: list.length, plans: list });
        }
        if (parsed.pathname === '/v1/billing/plans' && method === 'POST') {
          planCreateSeq += 1;
          const id = `P-LIVEPROV00000${planCreateSeq}`;
          const rec = {
            id,
            name: body.name,
            status: 'ACTIVE',
            billing_cycles: body.billing_cycles,
          };
          createdPlans.set(id, rec);
          return makeJsonResponse(201, rec);
        }
        if (parsed.pathname.startsWith('/v1/billing/plans/') && method === 'GET') {
          const id = parsed.pathname.split('/').pop()!;
          const rec = createdPlans.get(id);
          return rec ? makeJsonResponse(200, rec) : makeJsonResponse(404, { message: 'Not found' });
        }
        if (parsed.pathname === '/v1/notifications/webhooks' && method === 'GET') {
          return makeJsonResponse(200, { webhooks: Array.from(webhooks.values()) });
        }
        if (parsed.pathname === '/v1/notifications/webhooks' && method === 'POST') {
          const rec = {
            id: 'WH-LIVE-REG001',
            url: body.url,
            event_types: body.event_types,
          };
          webhooks.set(rec.id, rec);
          return makeJsonResponse(201, rec);
        }
        if (parsed.pathname === '/v1/notifications/verify-webhook-signature' && method === 'POST') {
          return makeJsonResponse(200, { verification_status: 'SUCCESS' });
        }
        return makeJsonResponse(404, { message: `Unhandled ${method} ${parsed.pathname}` });
      };

      const adapter = new PayPalProviderAdapter({ fetchImpl: fakeFetch });
      const svc = new BillingService(() => adapter);

      // 1. Auto-discovery finds existing Starter plan on PayPal without env var
      const preReport = await svc.verifyPayPalCatalog({
        originUrl: 'https://sentinelsoftware.netlify.app',
        isServerless: true,
      });
      assert.equal(preReport.oauthVerified, true);
      assert.equal(preReport.subscriptionsApiSupported, true);
      assert.ok(preReport.autoMatchedEnvVars.includes('PAYPAL_PLAN_STARTER_MONTHLY'));
      assert.equal(preReport.persistenceMode, 'netlify_blobs');

      // 2. Provision missing 3 plans via PayPal REST API
      const prov = await svc.provisionPayPalPlans({
        originUrl: 'https://sentinelsoftware.netlify.app',
        isServerless: true,
      });
      assert.equal(Object.keys(prov.createdPlanIds).length, 3);
      assert.equal(
        prov.report.planMappings.every((m) => m.verifiedWithPayPal && m.matchesProposedPrice),
        true
      );

      // 3. Register webhook rejects HTTP/localhost and succeeds for HTTPS Netlify domain
      await assert.rejects(
        () => svc.registerPayPalWebhook({ publicOriginUrl: 'http://localhost:3000', isServerless: true }),
        (err: unknown) => err instanceof BillingConfigurationError && err.code === 'INVALID_WEBHOOK_ORIGIN'
      );

      const whReg = await svc.registerPayPalWebhook({
        publicOriginUrl: 'https://sentinelsoftware.netlify.app',
        isServerless: true,
      });
      assert.equal(whReg.webhookId, 'WH-LIVE-REG001');
      assert.equal(whReg.webhookUrl, 'https://sentinelsoftware.netlify.app/api/v1/billing/webhooks/paypal');
      assert.equal(whReg.report.webhookStatus, 'verified');

      // Capabilities should now be live_checkout_enabled automatically on Netlify production
      const caps = adapter.getCapabilities({
        trialDays: 7,
        annualDiscountPct: 17,
        defaultTrialMode: 'payment_method_required',
        isServerless: true,
      });
      assert.equal(caps.commercial.allRequiredPlanIdsConfigured, true);
      assert.equal(caps.commercial.purchasingEnabled, true);

      // 4. BILLING.SUBSCRIPTION.PAYMENT.FAILED & BILLING.SUBSCRIPTION.RE-ACTIVATED
      const org = makeOrg('org_live_evt_1', 'PROFESSIONAL');
      const ctx = {
        organization: org,
        agentCount: 1,
        memberCount: 1,
        billing: svc.createOrgBillingState(org, undefined, 'active'),
      };
      ctx.billing.subscription.planId = 'PROFESSIONAL';
      ctx.billing.subscription.cadence = 'monthly';
      ctx.billing.subscription.providerSubscriptionId = 'I-LIVESUB99';

      const nowMs = 1_765_000_000_000;
      const sendEvt = (evt: Record<string, any>, offsetMs: number) => {
        const ts = nowMs + offsetMs;
        return svc.processWebhookRequest({
          rawBody: JSON.stringify({ create_time: new Date(ts).toISOString(), ...evt }),
          headers: {
            'paypal-transmission-id': `tx_${ts}`,
            'paypal-transmission-time': new Date(ts).toISOString(),
            'paypal-transmission-sig': 'sig_ok',
            'paypal-cert-url': 'https://api.paypal.com/v1/notifications/certs/CERT-LIVE-1',
            'paypal-auth-algo': 'SHA256withRSA',
          },
          resolveOrg: (id) => (id === org.id ? ctx : undefined),
          resolveOrgByProviderRefs: ({ providerSubscriptionId }) =>
            providerSubscriptionId === 'I-LIVESUB99' ? { org: ctx } : undefined,
          appendOrgAudit: async () => {},
          nowMs: ts,
        });
      };

      const failRes = await sendEvt(
        {
          id: 'EVT_PAY_FAILED_1',
          event_type: 'BILLING.SUBSCRIPTION.PAYMENT.FAILED',
          resource: {
            id: 'I-LIVESUB99',
            billing_info: {
              last_failed_payment: {
                amount: { value: '129.00', currency_code: 'USD' },
              },
            },
          },
        },
        1000
      );
      assert.equal(failRes.subscription.status, 'past_due');
      assert.ok(ctx.billing.invoices.some((i) => i.status === 'failed' && i.amountCents === 12900));

      const reactRes = await sendEvt(
        {
          id: 'EVT_REACTIVATED_2',
          event_type: 'BILLING.SUBSCRIPTION.RE-ACTIVATED',
          resource: {
            id: 'I-LIVESUB99',
            status: 'ACTIVE',
          },
        },
        2000
      );
      assert.equal(reactRes.subscription.status, 'active');
      assert.equal(evaluateSubscriptionEntitlements(ctx.billing.subscription, 'PROFESSIONAL').allowsNewAgents, true);
    }
  );
});

test('Hosted Buttons mode enables checkout cleanly without P-* plan IDs and rejects Hosted Button IDs placed in PAYPAL_PLAN_*', async () => {
  await withSavedEnv(
    {
      ...VALID_PAYPAL_ENV,
      PAYPAL_PLAN_STARTER_MONTHLY: 'G87NB5GYJ3CAL',
      PAYPAL_PLAN_PRO_MONTHLY: undefined,
      PAYPAL_PLAN_PRO_ANNUAL: undefined,
      PAYPAL_PLAN_COMPANY_ANNUAL: 'K256JTJ4V9H8Y',
      PAYPAL_CHECKOUT_ENABLED: undefined,
      BILLING_PAYPAL_MODE: undefined,
    },
    async () => {
      clearPayPalPlanVerificationCache();
      let planLookupAttempted = false;
      const fakeFetch: typeof fetch = async (input) => {
        const parsed = new URL(typeof input === 'string' ? input : input.toString());
        if (parsed.pathname === '/v1/oauth2/token') {
          return makeJsonResponse(200, { access_token: 'pp_tok_hosted', expires_in: 3600 });
        }
        if (parsed.pathname.startsWith('/v1/billing/plans')) {
          planLookupAttempted = true;
        }
        if (parsed.pathname === '/v1/notifications/webhooks') {
          return makeJsonResponse(200, {
            webhooks: [
              {
                id: VALID_PAYPAL_ENV.PAYPAL_WEBHOOK_ID,
                url: 'https://sentinelsoftware.netlify.app/api/v1/billing/webhooks/paypal',
                event_types: [{ name: 'PAYMENT.CAPTURE.COMPLETED' }],
              },
            ],
          });
        }
        return makeJsonResponse(404, { message: 'Not Found' });
      };

      const adapter = new PayPalProviderAdapter({ fetchImpl: fakeFetch });
      const caps = adapter.getCapabilities({
        trialDays: 7,
        annualDiscountPct: 17,
        defaultTrialMode: 'payment_method_required',
      });

      assert.equal(caps.checkoutArchitecture, 'hosted_buttons');
      assert.equal(caps.commercial.purchasingEnabled, true);
      assert.equal(caps.hostedButtons?.enabled, true);
      assert.equal(caps.hostedButtons?.buttons?.length, 4);
      const starterMap = caps.commercial.planMappings.find(
        (m) => m.envVar === 'PAYPAL_PLAN_STARTER_MONTHLY'
      );
      assert.equal(starterMap?.configured, false);
      assert.match(starterMap?.verificationError ?? '', /Hosted Button ID/i);

      const strategy = resolveClientCheckoutStrategy({ capabilities: caps });
      assert.equal(strategy.mode, 'paypal_hosted_buttons');
      if (strategy.mode === 'paypal_hosted_buttons') {
        assert.equal(strategy.clientId, VALID_PAYPAL_ENV.PAYPAL_CLIENT_ID);
      }

      const report = await adapter.verifyCatalogPlans({
        originUrl: 'https://sentinelsoftware.netlify.app',
      });
      assert.equal(report.checkoutArchitecture, 'hosted_buttons');
      assert.equal(report.oauthVerified, true);
      assert.equal(report.hostedButtonMappings?.length, 4);
      assert.equal(planLookupAttempted, false);
    }
  );
});

test('Client ID mismatch between PAYPAL_CLIENT_ID and VITE_PAYPAL_CLIENT_ID disables checkout explicitly', async () => {
  await withSavedEnv(
    {
      ...VALID_PAYPAL_ENV,
      PAYPAL_CLIENT_ID: 'BAAqGK0wAmgsTwTXgnX_piBISptBcHzFCn7A2jmZRgnIN-1NCiKE0zIPyW3phNzk0IWoDD5Tu0DdN6wNP8',
      VITE_PAYPAL_CLIENT_ID: 'AMismatchedClientId0123456789ABCDEF',
      PAYPAL_PLAN_STARTER_MONTHLY: undefined,
      PAYPAL_PLAN_PRO_MONTHLY: undefined,
      PAYPAL_PLAN_PRO_ANNUAL: undefined,
      PAYPAL_PLAN_COMPANY_ANNUAL: undefined,
    },
    () => {
      const adapter = new PayPalProviderAdapter();
      const caps = adapter.getCapabilities({
        trialDays: 7,
        annualDiscountPct: 17,
        defaultTrialMode: 'payment_method_required',
      });
      assert.equal(caps.clientIdConfigured, false);
      assert.equal(caps.commercial.purchasingEnabled, false);
      assert.match(caps.commercial.purchasingBlockedReason ?? '', /do not match/i);
    }
  );
});

test('Unverified status=none never grants COMPANY entitlements or displays COMPANY plan as active', () => {
  const org = makeOrg('org_unverified_company', 'COMPANY');
  const svc = new BillingService(() => new PayPalProviderAdapter());
  const billing = svc.createOrgBillingState(org, undefined, 'none');

  assert.equal(billing.subscription.status, 'none');
  assert.equal(billing.subscription.planId, 'STARTER');

  const ents = evaluateSubscriptionEntitlements(billing.subscription, 'COMPANY');
  assert.equal(ents.effectivePlanId, 'STARTER');
  assert.equal(ents.agentLimit, 5);
});

test('Verified PAYMENT.CAPTURE.COMPLETED webhook for $39.00 activates Starter subscription in Hosted Buttons mode', async () => {
  await withSavedEnv(
    {
      ...VALID_PAYPAL_ENV,
      PAYPAL_PLAN_STARTER_MONTHLY: undefined,
      PAYPAL_PLAN_PRO_MONTHLY: undefined,
      PAYPAL_PLAN_PRO_ANNUAL: undefined,
      PAYPAL_PLAN_COMPANY_ANNUAL: undefined,
    },
    async () => {
      const fakeFetch: typeof fetch = async (input) => {
        const parsed = new URL(typeof input === 'string' ? input : input.toString());
        if (parsed.pathname === '/v1/oauth2/token') {
          return makeJsonResponse(200, { access_token: 'pp_tok_wh', expires_in: 3600 });
        }
        if (parsed.pathname === '/v1/notifications/verify-webhook-signature') {
          return makeJsonResponse(200, { verification_status: 'SUCCESS' });
        }
        return makeJsonResponse(404, { message: 'Not Found' });
      };

      const org = makeOrg('org_hosted_capture_1', 'STARTER');
      const svc = new BillingService(() => new PayPalProviderAdapter({ fetchImpl: fakeFetch }));
      const ctx = {
        organization: org,
        agentCount: 1,
        memberCount: 1,
        billing: svc.createOrgBillingState(org, undefined, 'none'),
      };

      const ts = 1_766_000_000_000;
      const res = await svc.processWebhookRequest({
        rawBody: JSON.stringify({
          id: 'EVT_HOSTED_CAPTURE_1',
          event_type: 'PAYMENT.CAPTURE.COMPLETED',
          create_time: new Date(ts).toISOString(),
          resource: {
            id: 'CAP_STARTER_001',
            custom_id: org.id,
            status: 'COMPLETED',
            amount: { value: '39.00', currency_code: 'USD' },
          },
        }),
        headers: {
          'paypal-transmission-id': 'tx_hosted_1',
          'paypal-transmission-time': new Date(ts).toISOString(),
          'paypal-transmission-sig': 'sig_ok',
          'paypal-cert-url': 'https://api.paypal.com/v1/notifications/certs/CERT-LIVE-1',
          'paypal-auth-algo': 'SHA256withRSA',
        },
        resolveOrg: (id) => (id === org.id ? ctx : undefined),
        resolveOrgByProviderRefs: () => undefined,
        appendOrgAudit: async () => {},
        nowMs: ts,
      });

      assert.equal(res.subscription.status, 'active');
      assert.equal(res.subscription.planId, 'STARTER');
      assert.ok(ctx.billing.invoices.some((i) => i.status === 'paid' && i.amountCents === 3900));
    }
  );
});

test('PayPal webhook rejects invalid signatures, untrusted certs, malformed payloads, missing IDs, Hosted Button plan IDs, and cross-tenant spoofing', async () => {
  await withSavedEnv({ ...VALID_PAYPAL_ENV }, async () => {
    const fakeFetch: typeof fetch = async (input, init) => {
      const parsed = new URL(typeof input === 'string' ? input : input.toString());
      if (parsed.pathname === '/v1/oauth2/token') {
        return makeJsonResponse(200, { access_token: 'pp_tok_sec', expires_in: 3600 });
      }
      if (parsed.pathname === '/v1/notifications/verify-webhook-signature') {
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
        return makeJsonResponse(200, {
          verification_status: body.transmission_sig === 'SIG_OK' ? 'SUCCESS' : 'FAILURE',
        });
      }
      return makeJsonResponse(404, { message: 'Not Found' });
    };

    const orgA = makeOrg('org_wh_sec_a', 'STARTER');
    const orgB = makeOrg('org_wh_sec_b', 'PROFESSIONAL');
    const svc = new BillingService(() => new PayPalProviderAdapter({ fetchImpl: fakeFetch }));
    const ctxA = {
      organization: orgA,
      agentCount: 1,
      memberCount: 1,
      billing: svc.createOrgBillingState(orgA, undefined, 'none'),
    };
    const ctxB = {
      organization: orgB,
      agentCount: 1,
      memberCount: 1,
      billing: svc.createOrgBillingState(orgB, undefined, 'active'),
    };
    ctxB.billing.subscription.provider = 'paypal';
    ctxB.billing.subscription.providerSubscriptionId = 'I-ORGB-LOCKED';

    const orgs = new Map([
      [orgA.id, ctxA],
      [orgB.id, ctxB],
    ]);

    const nowMs = 1_767_000_000_000;
    const okHeaders = {
      'paypal-transmission-id': 'tx_sec_1',
      'paypal-transmission-time': new Date(nowMs).toISOString(),
      'paypal-transmission-sig': 'SIG_OK',
      'paypal-cert-url': 'https://api.sandbox.paypal.com/v1/notifications/certs/CERT-SBX-1',
      'paypal-auth-algo': 'SHA256withRSA',
    };

    const callWh = (rawBody: string, headers: Record<string, string> = okHeaders) =>
      svc.processWebhookRequest({
        rawBody,
        headers,
        resolveOrg: (id) => orgs.get(id),
        resolveOrgByProviderRefs: ({ provider, providerSubscriptionId }) => {
          const hit = Array.from(orgs.values()).find(
            (c) =>
              c.billing.subscription.provider === provider &&
              c.billing.subscription.providerSubscriptionId === providerSubscriptionId
          );
          return hit ? { org: hit } : undefined;
        },
        appendOrgAudit: async () => {},
        nowMs,
      });

    // Empty & malformed JSON -> 400
    await assert.rejects(
      () => callWh('   '),
      (e: unknown) => e instanceof BillingConfigurationError && e.status === 400 && e.code === 'INVALID_WEBHOOK_PAYLOAD'
    );
    await assert.rejects(
      () => callWh('{not-valid-json'),
      (e: unknown) => e instanceof BillingConfigurationError && e.status === 400 && e.code === 'INVALID_WEBHOOK_PAYLOAD'
    );

    // Missing event.id -> 400
    await assert.rejects(
      () =>
        callWh(
          JSON.stringify({
            event_type: 'BILLING.SUBSCRIPTION.ACTIVATED',
            resource: { id: 'I-NEW-1', custom_id: orgA.id, status: 'ACTIVE' },
          })
        ),
      (e: unknown) => e instanceof BillingConfigurationError && e.status === 400
    );

    // Invalid signature -> 401
    await assert.rejects(
      () =>
        callWh(
          JSON.stringify({
            id: 'WH_BAD_SIG',
            event_type: 'BILLING.SUBSCRIPTION.ACTIVATED',
            create_time: new Date(nowMs).toISOString(),
            resource: { id: 'I-NEW-1', custom_id: orgA.id, status: 'ACTIVE' },
          }),
          { ...okHeaders, 'paypal-transmission-sig': 'SIG_TAMPERED' }
        ),
      (e: unknown) => e instanceof BillingConfigurationError && e.status === 401 && e.code === 'INVALID_WEBHOOK_SIGNATURE'
    );

    // Untrusted cert URL -> 401
    await assert.rejects(
      () =>
        callWh(
          JSON.stringify({
            id: 'WH_BAD_CERT',
            event_type: 'BILLING.SUBSCRIPTION.ACTIVATED',
            resource: { id: 'I-NEW-1', custom_id: orgA.id, status: 'ACTIVE' },
          }),
          { ...okHeaders, 'paypal-cert-url': 'https://attacker.example/paypal-cert.pem' }
        ),
      (e: unknown) => e instanceof BillingConfigurationError && e.status === 401
    );

    // Hosted Button ID passed as plan_id -> 400
    await assert.rejects(
      () =>
        callWh(
          JSON.stringify({
            id: 'WH_HB_PLAN_ABUSE',
            event_type: 'BILLING.SUBSCRIPTION.ACTIVATED',
            create_time: new Date(nowMs).toISOString(),
            resource: {
              id: 'I-NEW-1',
              custom_id: orgA.id,
              plan_id: 'G87NB5GYJ3CAL',
              status: 'ACTIVE',
            },
          })
        ),
      (e: unknown) => e instanceof BillingConfigurationError && e.code === 'INVALID_PAYPAL_PLAN_ID'
    );

    // Cross-tenant subscription ID ownership mismatch -> 409
    await assert.rejects(
      () =>
        callWh(
          JSON.stringify({
            id: 'WH_CROSS_TENANT',
            event_type: 'BILLING.SUBSCRIPTION.ACTIVATED',
            create_time: new Date(nowMs).toISOString(),
            resource: {
              id: 'I-ORGB-LOCKED',
              custom_id: orgA.id,
              plan_id: VALID_PAYPAL_ENV.PAYPAL_PLAN_COMPANY_ANNUAL,
              status: 'ACTIVE',
            },
          })
        ),
      (e: unknown) => e instanceof BillingConfigurationError && e.status === 409 && e.code === 'SUBSCRIPTION_TENANT_MISMATCH'
    );

    assert.equal(ctxA.billing.subscription.status, 'none');
    assert.equal(ctxB.billing.subscription.planId, 'PROFESSIONAL');
  });
});

test('PayPal webhook enforces full subscription & sale lifecycle transitions and remote status verification', async () => {
  await withSavedEnv({ ...VALID_PAYPAL_ENV }, async () => {
    const fakeFetch: typeof fetch = async (input) => {
      const parsed = new URL(typeof input === 'string' ? input : input.toString());
      if (parsed.pathname === '/v1/oauth2/token') {
        return makeJsonResponse(200, { access_token: 'pp_tok_life', expires_in: 3600 });
      }
      if (parsed.pathname === '/v1/notifications/verify-webhook-signature') {
        return makeJsonResponse(200, { verification_status: 'SUCCESS' });
      }
      if (parsed.pathname === '/v1/billing/subscriptions/I-SUB-LIFE-1') {
        return makeJsonResponse(200, {
          id: 'I-SUB-LIFE-1',
          status: 'ACTIVE',
          plan_id: VALID_PAYPAL_ENV.PAYPAL_PLAN_PRO_MONTHLY,
          custom_id: 'org_wh_life_1',
        });
      }
      return makeJsonResponse(404, { message: 'Not Found' });
    };

    const org = makeOrg('org_wh_life_1', 'STARTER');
    const svc = new BillingService(() => new PayPalProviderAdapter({ fetchImpl: fakeFetch }));
    const ctx = {
      organization: org,
      agentCount: 1,
      memberCount: 1,
      billing: svc.createOrgBillingState(org, undefined, 'none'),
    };

    const baseTs = 1_768_000_000_000;
    const send = (offsetMs: number, event_type: string, id: string, resource: Record<string, any>) => {
      const ts = baseTs + offsetMs;
      return svc.processWebhookRequest({
        rawBody: JSON.stringify({
          id,
          event_type,
          create_time: new Date(ts).toISOString(),
          resource,
        }),
        headers: {
          'paypal-transmission-id': `tx_${id}`,
          'paypal-transmission-time': new Date(ts).toISOString(),
          'paypal-transmission-sig': 'SIG',
          'paypal-cert-url': 'https://api.sandbox.paypal.com/v1/notifications/certs/CERT-1',
          'paypal-auth-algo': 'SHA256withRSA',
        },
        resolveOrg: (orgId) => (orgId === org.id ? ctx : undefined),
        resolveOrgByProviderRefs: ({ providerSubscriptionId }) =>
          providerSubscriptionId === ctx.billing.subscription.providerSubscriptionId
            ? { org: ctx }
            : undefined,
        appendOrgAudit: async () => {},
        nowMs: ts,
      });
    };

    // 1. BILLING.SUBSCRIPTION.CREATED -> must remain 'none' (unpaid)
    const created = await send(1000, 'BILLING.SUBSCRIPTION.CREATED', 'EVT_CRT_1', {
      id: 'I-SUB-LIFE-1',
      custom_id: org.id,
      plan_id: VALID_PAYPAL_ENV.PAYPAL_PLAN_PRO_MONTHLY,
      status: 'APPROVAL_PENDING',
    });
    assert.equal(created.subscription.status, 'none');

    // 2. BILLING.SUBSCRIPTION.ACTIVATED with APPROVAL_PENDING -> must NOT activate
    const badAct = await send(2000, 'BILLING.SUBSCRIPTION.ACTIVATED', 'EVT_ACT_PENDING', {
      id: 'I-SUB-LIFE-1',
      custom_id: org.id,
      plan_id: VALID_PAYPAL_ENV.PAYPAL_PLAN_PRO_MONTHLY,
      status: 'APPROVAL_PENDING',
    });
    assert.equal(badAct.subscription.status, 'none');

    // 3. BILLING.SUBSCRIPTION.ACTIVATED with omitted status -> verifies against PayPal GET /subscriptions -> activates PROFESSIONAL
    const verifiedAct = await send(3000, 'BILLING.SUBSCRIPTION.ACTIVATED', 'EVT_ACT_OK', {
      id: 'I-SUB-LIFE-1',
      custom_id: org.id,
      plan_id: VALID_PAYPAL_ENV.PAYPAL_PLAN_PRO_MONTHLY,
    });
    assert.equal(verifiedAct.subscription.status, 'active');
    assert.equal(verifiedAct.subscription.planId, 'PROFESSIONAL');
    assert.equal(org.plan, 'PROFESSIONAL');

    // 4. BILLING.SUBSCRIPTION.UPDATED -> upgrades to PROFESSIONAL annual
    const updated = await send(4000, 'BILLING.SUBSCRIPTION.UPDATED', 'EVT_UPD_1', {
      id: 'I-SUB-LIFE-1',
      plan_id: VALID_PAYPAL_ENV.PAYPAL_PLAN_PRO_ANNUAL,
      status: 'ACTIVE',
    });
    assert.equal(updated.subscription.status, 'active');
    assert.equal(updated.subscription.cadence, 'annual');

    // 5. PAYMENT.SALE.COMPLETED (by billing_agreement_id only) -> creates paid invoice
    const saleOk = await send(5000, 'PAYMENT.SALE.COMPLETED', 'EVT_SALE_OK_1', {
      id: 'SALE_LIFE_1',
      billing_agreement_id: 'I-SUB-LIFE-1',
      state: 'completed',
      amount: { total: '1290.00', currency: 'USD' },
    });
    assert.equal(saleOk.subscription.status, 'active');
    assert.equal(ctx.billing.invoices.some((i) => i.providerInvoiceId === 'SALE_LIFE_1' && i.status === 'paid'), true);

    // 6. Duplicate event ID returns duplicate=true with zero extra invoices
    const dupSale = await send(5000, 'PAYMENT.SALE.COMPLETED', 'EVT_SALE_OK_1', {
      id: 'SALE_LIFE_1',
      billing_agreement_id: 'I-SUB-LIFE-1',
      state: 'completed',
      amount: { total: '1290.00', currency: 'USD' },
    });
    assert.equal(dupSale.duplicate, true);
    assert.equal(ctx.billing.invoices.filter((i) => i.providerInvoiceId === 'SALE_LIFE_1').length, 1);

    // 7. PAYMENT.SALE.DENIED -> past_due
    const saleDenied = await send(6000, 'PAYMENT.SALE.DENIED', 'EVT_SALE_DENY_1', {
      id: 'SALE_LIFE_FAIL_1',
      billing_agreement_id: 'I-SUB-LIFE-1',
      amount: { total: '1290.00', currency: 'USD' },
    });
    assert.equal(saleDenied.subscription.status, 'past_due');

    // 8. PAYMENT.SALE.REFUNDED -> marks refund on original sale & updates lastPaymentStatus
    const saleRefunded = await send(7000, 'PAYMENT.SALE.REFUNDED', 'EVT_SALE_REF_1', {
      id: 'REFUND_LIFE_1',
      sale_id: 'SALE_LIFE_1',
      billing_agreement_id: 'I-SUB-LIFE-1',
      amount: { total: '1290.00', currency: 'USD' },
    });
    assert.equal(saleRefunded.subscription.lastPaymentStatus, 'refunded');
    assert.equal(
      ctx.billing.invoices.find((i) => i.providerInvoiceId === 'SALE_LIFE_1')?.status,
      'refunded'
    );

    // 9. BILLING.SUBSCRIPTION.SUSPENDED -> suspended
    const suspended = await send(8000, 'BILLING.SUBSCRIPTION.SUSPENDED', 'EVT_SUSP_1', {
      id: 'I-SUB-LIFE-1',
      status: 'SUSPENDED',
    });
    assert.equal(suspended.subscription.status, 'suspended');

    // 10. BILLING.SUBSCRIPTION.EXPIRED -> expired
    const expired = await send(9000, 'BILLING.SUBSCRIPTION.EXPIRED', 'EVT_EXP_1', {
      id: 'I-SUB-LIFE-1',
      status: 'EXPIRED',
    });
    assert.equal(expired.subscription.status, 'expired');

    // 11. BILLING.SUBSCRIPTION.CANCELLED -> canceled
    const canceled = await send(10000, 'BILLING.SUBSCRIPTION.CANCELLED', 'EVT_CNC_1', {
      id: 'I-SUB-LIFE-1',
      status: 'CANCELLED',
    });
    assert.equal(canceled.subscription.status, 'canceled');
  });
});

test('Hosted Button verifyAndSyncPayPalOrder, full refund/reversal revocation, Hosted cancellation, and unknown webhook events work accurately', async () => {
  await withSavedEnv(
    {
      ...VALID_PAYPAL_ENV,
      PAYPAL_ENVIRONMENT: 'production',
      PAYPAL_WEBHOOK_ID: '3YV738650S732724E',
      PAYPAL_PLAN_STARTER_MONTHLY: undefined,
      PAYPAL_PLAN_PRO_MONTHLY: undefined,
      PAYPAL_PLAN_PRO_ANNUAL: undefined,
      PAYPAL_PLAN_COMPANY_ANNUAL: undefined,
      APP_URL: 'https://sentinelsoftware.netlify.app',
    },
    async () => {
      let subCancelCalled = false;
      const fakeFetch: typeof fetch = async (input) => {
        const parsed = new URL(typeof input === 'string' ? input : input.toString());
        if (parsed.pathname === '/v1/oauth2/token') {
          return makeJsonResponse(200, { access_token: 'pp_live_tok', expires_in: 3600 });
        }
        if (parsed.pathname === '/v1/notifications/verify-webhook-signature') {
          return makeJsonResponse(200, { verification_status: 'SUCCESS' });
        }
        if (parsed.pathname === '/v1/notifications/webhooks') {
          return makeJsonResponse(200, {
            webhooks: [
              {
                id: '3YV738650S732724E',
                url: 'https://sentinelsoftware.netlify.app/api/v1/billing/webhooks/paypal',
                event_types: [{ name: 'BILLING.SUBSCRIPTION.ACTIVATED' }],
              },
            ],
          });
        }
        if (parsed.pathname.includes('/v1/billing/subscriptions/') && parsed.pathname.endsWith('/cancel')) {
          subCancelCalled = true;
          return makeJsonResponse(404, { message: 'Not a subscription ID' });
        }
        if (parsed.pathname === '/v2/checkout/orders/ORD_COMPLETE_129') {
          return makeJsonResponse(200, {
            id: 'ORD_COMPLETE_129',
            status: 'COMPLETED',
            payer: { payer_id: 'PAYER_LIVE_1', email_address: 'buyer@example.com' },
            purchase_units: [
              {
                custom_id: 'org_hb_1',
                payments: {
                  captures: [
                    {
                      id: 'CAP_LIVE_129',
                      status: 'COMPLETED',
                      custom_id: 'org_hb_1',
                      create_time: new Date().toISOString(),
                      amount: { value: '129.00', currency_code: 'USD' },
                    },
                  ],
                },
              },
            ],
          });
        }
        if (parsed.pathname === '/v2/checkout/orders/ORD_PENDING_1') {
          return makeJsonResponse(200, {
            id: 'ORD_PENDING_1',
            status: 'APPROVED',
            purchase_units: [{ custom_id: 'org_hb_1', amount: { value: '39.00', currency_code: 'USD' } }],
          });
        }
        if (parsed.pathname === '/v2/checkout/orders/ORD_OTHER_TENANT') {
          return makeJsonResponse(200, {
            id: 'ORD_OTHER_TENANT',
            status: 'COMPLETED',
            purchase_units: [
              {
                custom_id: 'org_someone_else',
                payments: {
                  captures: [
                    {
                      id: 'CAP_OTHER_1',
                      status: 'COMPLETED',
                      amount: { value: '39.00', currency_code: 'USD' },
                    },
                  ],
                },
              },
            ],
          });
        }
        if (parsed.pathname === '/v2/checkout/orders/ORD_UNMAPPED_AMT') {
          return makeJsonResponse(200, {
            id: 'ORD_UNMAPPED_AMT',
            status: 'COMPLETED',
            purchase_units: [
              {
                custom_id: 'org_hb_1',
                payments: {
                  captures: [
                    {
                      id: 'CAP_ODD_1',
                      status: 'COMPLETED',
                      amount: { value: '77.00', currency_code: 'USD' },
                    },
                  ],
                },
              },
            ],
          });
        }
        return makeJsonResponse(404, { message: 'Not Found' });
      };

      const adapter = new PayPalProviderAdapter({ fetchImpl: fakeFetch });
      // Webhook registered on Netlify Live origin stays verified even when catalog check runs from preview origin
      const catReport = await adapter.verifyCatalogPlans({
        originUrl: 'https://preview.local.example:3000',
      });
      assert.equal(catReport.webhookStatus, 'verified');

      const svc = new BillingService(() => adapter);
      const org = makeOrg('org_hb_1', 'STARTER');
      const ctx = {
        organization: org,
        agentCount: 1,
        memberCount: 1,
        billing: svc.createOrgBillingState(org, undefined, 'none'),
      };

      // Pending order must NOT activate paid subscription
      const pendingRes = await svc.verifyAndSyncPayPalOrder({
        org: ctx,
        orderOrCaptureId: 'ORD_PENDING_1',
        actorUid: 'uid_a',
        actorEmail: 'a@example.com',
        audit: async () => {},
      });
      assert.equal(pendingRes.activated, false);
      assert.equal(ctx.billing.subscription.status, 'none');

      // Other tenant's custom_id rejects with 403
      await assert.rejects(
        () =>
          svc.verifyAndSyncPayPalOrder({
            org: ctx,
            orderOrCaptureId: 'ORD_OTHER_TENANT',
            actorUid: 'uid_a',
            actorEmail: 'a@example.com',
            audit: async () => {},
          }),
        (e: unknown) => e instanceof BillingConfigurationError && e.status === 403 && e.code === 'PAYMENT_OWNERSHIP_UNVERIFIED'
      );

      // Unmapped amount rejects cleanly
      await assert.rejects(
        () =>
          svc.verifyAndSyncPayPalOrder({
            org: ctx,
            orderOrCaptureId: 'ORD_UNMAPPED_AMT',
            actorUid: 'uid_a',
            actorEmail: 'a@example.com',
            audit: async () => {},
          }),
        (e: unknown) => e instanceof BillingConfigurationError && e.status === 400 && e.code === 'UNMAPPED_PAYPAL_PAYMENT'
      );

      // Completed $129 order activates PROFESSIONAL monthly
      const okRes = await svc.verifyAndSyncPayPalOrder({
        org: ctx,
        orderOrCaptureId: 'ORD_COMPLETE_129',
        actorUid: 'uid_a',
        actorEmail: 'a@example.com',
        audit: async () => {},
      });
      assert.equal(okRes.activated, true);
      assert.equal(okRes.captureId, 'CAP_LIVE_129');
      assert.equal(ctx.billing.subscription.status, 'active');
      assert.equal(ctx.billing.subscription.planId, 'PROFESSIONAL');
      assert.equal(evaluateSubscriptionEntitlements(ctx.billing.subscription, 'PROFESSIONAL').allowsNewAgents, true);

      // Hosted Button cancel never sends a bogus /v1/billing/subscriptions/{orderId}/cancel request
      const cancelledSub = await svc.cancelSubscription({
        org: ctx,
        immediate: true,
        actorUid: 'uid_a',
        actorEmail: 'a@example.com',
        audit: async () => {},
      });
      assert.equal(cancelledSub.status, 'canceled');
      assert.equal(subCancelCalled, false);

      // Re-activate via verifyAndSyncPayPalOrder, then test PAYMENT.CAPTURE.REVERSED & unknown event
      await svc.verifyAndSyncPayPalOrder({
        org: ctx,
        orderOrCaptureId: 'ORD_COMPLETE_129',
        actorUid: 'uid_a',
        actorEmail: 'a@example.com',
        audit: async () => {},
      });
      assert.equal(ctx.billing.subscription.status, 'active');

      const ts = 1_769_000_000_000;
      const sendWh = (evt: Record<string, any>) =>
        svc.processWebhookRequest({
          rawBody: JSON.stringify({ create_time: new Date(ts).toISOString(), ...evt }),
          headers: {
            'paypal-transmission-id': `tx_${evt.id}`,
            'paypal-transmission-time': new Date(ts).toISOString(),
            'paypal-transmission-sig': 'SIG',
            'paypal-cert-url': 'https://api.paypal.com/v1/notifications/certs/CERT-LIVE-1',
            'paypal-auth-algo': 'SHA256withRSA',
          },
          resolveOrg: (id) => (id === org.id ? ctx : undefined),
          resolveOrgByProviderRefs: ({ providerSubscriptionId }) => {
            if (
              ctx.billing.subscription.providerSubscriptionId === providerSubscriptionId ||
              ctx.billing.invoices.some(
                (i) => i.providerInvoiceId === providerSubscriptionId || i.subscriptionId === providerSubscriptionId
              )
            ) {
              return { org: ctx };
            }
            return undefined;
          },
          appendOrgAudit: async () => {},
          nowMs: ts,
        });

      // Unknown event type -> 400 UNSUPPORTED_WEBHOOK_EVENT
      await assert.rejects(
        () =>
          sendWh({
            id: 'EVT_UNKNOWN_HB_1',
            event_type: 'MERCHANT.PARTNER-CONSENT.REVOKED',
            resource: { id: 'X-1' },
          }),
        (e: unknown) => e instanceof BillingConfigurationError && e.status === 400 && e.code === 'UNSUPPORTED_WEBHOOK_EVENT'
      );

      // PAYMENT.CAPTURE.REVERSED linked by supplementary_data.related_ids.capture_id revokes entitlements
      const revRes = await sendWh({
        id: 'EVT_REV_HB_1',
        event_type: 'PAYMENT.CAPTURE.REVERSED',
        resource: {
          id: 'REV_LIVE_1',
          amount: { value: '129.00', currency_code: 'USD' },
          supplementary_data: { related_ids: { capture_id: 'CAP_LIVE_129', order_id: 'ORD_COMPLETE_129' } },
        },
      });
      assert.equal(revRes.subscription.status, 'canceled');
      assert.equal(revRes.subscription.lastPaymentStatus, 'refunded');
      const entAfterRev = evaluateSubscriptionEntitlements(revRes.subscription, 'PROFESSIONAL', ts);
      assert.equal(entAfterRev.allowsNewAgents, false);
      assert.equal(entAfterRev.allowsActiveEnforcement, false);
      assert.equal(entAfterRev.agentLimit, 0);

      // Direct safeguard: even if subscription status were 'active' while lastPaymentStatus === 'refunded', entitlements remain locked
      const forgedActiveRefunded = { ...ctx.billing.subscription, status: 'active' as const, lastPaymentStatus: 'refunded' as const };
      const entSafeguard = evaluateSubscriptionEntitlements(forgedActiveRefunded, 'COMPANY', ts);
      assert.equal(entSafeguard.allowsNewAgents, false);
      assert.equal(entSafeguard.allowsActiveEnforcement, false);
      assert.equal(entSafeguard.agentLimit, 0);
    }
  );
});

test('Quoted Netlify PayPal env vars normalize cleanly and Netlify Function path normalization preserves /.well-known and /api routes', async () => {
  await withSavedEnv(
    {
      NETLIFY: 'true',
      CONTEXT: 'production',
      PAYPAL_CLIENT_ID: `"${VALID_PAYPAL_ENV.PAYPAL_CLIENT_ID}"`,
      VITE_PAYPAL_CLIENT_ID: `'${VALID_PAYPAL_ENV.PAYPAL_CLIENT_ID}'`,
      PAYPAL_CLIENT_SECRET: `"${VALID_PAYPAL_ENV.PAYPAL_CLIENT_SECRET}"`,
      PAYPAL_WEBHOOK_ID: ' "3YV738650S732724E" ',
      PAYPAL_ENVIRONMENT: '"production"',
      PAYPAL_CHECKOUT_ENABLED: undefined,
      BILLING_PAYPAL_MODE: undefined,
    },
    () => {
      assert.equal(readEnvTrimmed('PAYPAL_WEBHOOK_ID'), '3YV738650S732724E');
      assert.equal(resolvePayPalEnvironment(), 'production');

      const adapter = new PayPalProviderAdapter();
      const caps = adapter.getCapabilities({
        trialDays: 7,
        annualDiscountPct: 17,
        defaultTrialMode: 'payment_method_required',
        isServerless: true,
      });
      assert.equal(caps.clientIdConfigured, true);
      assert.equal(caps.clientSecretConfigured, true);
      assert.equal(caps.webhookIdConfigured, true);
      assert.equal(caps.commercial.purchasingEnabled, true);
      assert.equal(caps.hostedButtons?.enabled, true);
      assert.equal(caps.hostedButtons?.serverVerificationReady, true);
    }
  );

  assert.equal(normalizeNetlifyPath('/.netlify/functions/api'), '/api/health');
  assert.equal(
    normalizeNetlifyPath('/.netlify/functions/api', 'https://sentinelsoftware.netlify.app/api/v1/billing/catalog'),
    '/api/v1/billing/catalog'
  );
  assert.equal(
    normalizeNetlifyPath('/', 'https://sentinelsoftware.netlify.app/api/v1/billing/catalog'),
    '/api/v1/billing/catalog'
  );
  assert.equal(normalizeNetlifyPath('/.netlify/functions/api/v1/billing/catalog'), '/api/v1/billing/catalog');
  assert.equal(normalizeNetlifyPath('/.netlify/functions/api/.well-known/security.txt'), '/.well-known/security.txt');
  assert.equal(normalizeNetlifyPath('/.netlify/functions/api/security.txt'), '/.well-known/security.txt');
  assert.equal(
    normalizeNetlifyPath('/.netlify/functions/api/sentinel-enforcement-protocol.json'),
    '/.well-known/sentinel-enforcement-protocol.json'
  );

  assert.equal(hasValidNetlifyBlobsPayload({ blobs: 'not-valid', headers: {} }), false);
  assert.equal(
    hasValidNetlifyBlobsPayload({
      blobs: Buffer.from(JSON.stringify({ url: 'ftp://bad', token: 'tok' }), 'utf8').toString('base64'),
      headers: {},
    }),
    false
  );
  assert.equal(
    hasValidNetlifyBlobsPayload({
      blobs: Buffer.from(JSON.stringify({ url: 'https://blobs.netlify.app', token: 'tok_123' }), 'utf8').toString('base64'),
      headers: { 'x-nf-site-id': 'site_1' },
    }),
    true
  );
});

test('Security hardening: Hosted Buttons fails closed without server verification secrets, public capabilities omit internal metadata, unmapped/non-settled webhooks fail safely, and refunded orders cannot re-verify', async () => {
  // 1. Hosted Buttons MUST disable purchasing if PAYPAL_CLIENT_SECRET or PAYPAL_WEBHOOK_ID is missing
  await withSavedEnv(
    {
      ...VALID_PAYPAL_ENV,
      PAYPAL_ENVIRONMENT: 'production',
      PAYPAL_CLIENT_SECRET: undefined,
      PAYPAL_WEBHOOK_ID: '3YV738650S732724E',
      PAYPAL_PLAN_STARTER_MONTHLY: undefined,
      PAYPAL_PLAN_PRO_MONTHLY: undefined,
      PAYPAL_PLAN_PRO_ANNUAL: undefined,
      PAYPAL_PLAN_COMPANY_ANNUAL: undefined,
    },
    () => {
      const adapter = new PayPalProviderAdapter();
      const caps = adapter.getCapabilities({
        trialDays: 7,
        annualDiscountPct: 17,
        defaultTrialMode: 'payment_method_required',
        isServerless: true,
      });
      assert.equal(caps.commercial.purchasingEnabled, false);
      assert.equal(caps.hostedButtons?.serverVerificationReady, false);

      // Public sanitization omits persistenceMode, secret/webhook flags, buttons, plan mappings, env var names, and paypalClientId when blocked
      const pub = sanitizeCapabilitiesForPublic(caps);
      assert.equal(pub.persistenceMode, undefined);
      assert.equal(pub.clientSecretConfigured, undefined);
      assert.equal(pub.webhookIdConfigured, undefined);
      assert.equal(pub.webhookRegistration, undefined);
      assert.equal(pub.hostedButtons?.buttons, undefined);
      assert.equal(pub.commercial.planMappings.length, 0);
      assert.equal(pub.paypalClientId, null);
      assert.equal(/PAYPAL_CLIENT_SECRET|PAYPAL_WEBHOOK_ID/.test(pub.commercial.purchasingBlockedReason || ''), false);
    }
  );

  // 2. Webhook unmapped capture amount ($1.00), non-settled CHECKOUT.ORDER.COMPLETED (APPROVED), and refunded order re-verification block
  await withSavedEnv(
    {
      ...VALID_PAYPAL_ENV,
      PAYPAL_ENVIRONMENT: 'production',
      PAYPAL_WEBHOOK_ID: '3YV738650S732724E',
      PAYPAL_PLAN_STARTER_MONTHLY: undefined,
      PAYPAL_PLAN_PRO_MONTHLY: undefined,
      PAYPAL_PLAN_PRO_ANNUAL: undefined,
      PAYPAL_PLAN_COMPANY_ANNUAL: undefined,
    },
    async () => {
      const fakeFetch: typeof fetch = async (input) => {
        const parsed = new URL(typeof input === 'string' ? input : input.toString());
        if (parsed.pathname === '/v1/oauth2/token') {
          return makeJsonResponse(200, { access_token: 'pp_tok_sec', expires_in: 3600 });
        }
        if (parsed.pathname === '/v1/notifications/verify-webhook-signature') {
          return makeJsonResponse(200, { verification_status: 'SUCCESS' });
        }
        if (parsed.pathname === '/v1/notifications/webhooks') {
          return makeJsonResponse(403, { message: 'Forbidden' });
        }
        if (parsed.pathname === '/v2/checkout/orders/ORD_REFUNDED_ALREADY') {
          return makeJsonResponse(200, {
            id: 'ORD_REFUNDED_ALREADY',
            status: 'COMPLETED',
            purchase_units: [
              {
                custom_id: 'org_sec_1',
                payments: {
                  captures: [
                    {
                      id: 'CAP_REFUNDED_ALREADY',
                      status: 'COMPLETED',
                      amount: { value: '39.00', currency_code: 'USD' },
                    },
                  ],
                },
              },
            ],
          });
        }
        return makeJsonResponse(404, { message: 'Not Found' });
      };

      const adapter = new PayPalProviderAdapter({ fetchImpl: fakeFetch });
      const report = await adapter.verifyCatalogPlans({ originUrl: 'https://sentinelsoftware.netlify.app' });
      assert.equal(report.webhookStatus, 'unverified');

      const svc = new BillingService(() => adapter);
      const org = makeOrg('org_sec_1', 'STARTER');
      const ctx = {
        organization: org,
        agentCount: 1,
        memberCount: 1,
        billing: svc.createOrgBillingState(org, undefined, 'none'),
      };

      const ts = 1_770_000_000_000;
      const sendWh = (evt: Record<string, any>) =>
        svc.processWebhookRequest({
          rawBody: JSON.stringify({ create_time: new Date(ts).toISOString(), ...evt }),
          headers: {
            'paypal-transmission-id': `tx_${evt.id}`,
            'paypal-transmission-time': new Date(ts).toISOString(),
            'paypal-transmission-sig': 'SIG',
            'paypal-cert-url': 'https://api.paypal.com/v1/notifications/certs/CERT-LIVE-1',
            'paypal-auth-algo': 'SHA256withRSA',
          },
          resolveOrg: (id) => (id === org.id ? ctx : undefined),
          resolveOrgByProviderRefs: () => undefined,
          appendOrgAudit: async () => {},
          nowMs: ts,
        });

      // Non-settled CHECKOUT.ORDER.COMPLETED with status='APPROVED' must NOT activate
      await sendWh({
        id: 'EVT_SEC_APPROVED_ORDER',
        event_type: 'CHECKOUT.ORDER.COMPLETED',
        resource: {
          id: 'ORD_UNSETTLED_APPROVED',
          status: 'APPROVED',
          custom_id: org.id,
          purchase_units: [{ amount: { value: '39.00', currency_code: 'USD' } }],
        },
      });
      assert.equal(ctx.billing.subscription.status, 'none');

      // Unmapped $1.00 capture must NOT fall back to activating STARTER
      await sendWh({
        id: 'EVT_SEC_PENNY_CAPTURE',
        event_type: 'PAYMENT.CAPTURE.COMPLETED',
        resource: {
          id: 'CAP_PENNY_1',
          status: 'COMPLETED',
          custom_id: org.id,
          amount: { value: '1.00', currency_code: 'USD' },
        },
      });
      assert.equal(ctx.billing.subscription.status, 'none');

      // Refunded capture recorded on org cannot be re-verified to reactivate entitlements
      ctx.billing.invoices.push({
        id: 'inv_ref_1',
        orgId: org.id,
        provider: 'paypal',
        providerInvoiceId: 'CAP_REFUNDED_ALREADY',
        subscriptionId: 'ORD_REFUNDED_ALREADY',
        planId: 'STARTER',
        cadence: 'monthly',
        amountCents: 3900,
        currency: 'USD',
        status: 'refunded',
        description: 'Refunded order',
        periodStartMs: ts - 1000,
        periodEndMs: ts + 1000,
        createdAtMs: ts,
        refundedAmountCents: 3900,
        paymentMethodSummary: 'PayPal',
      });

      await assert.rejects(
        () =>
          svc.verifyAndSyncPayPalOrder({
            org: ctx,
            orderOrCaptureId: 'ORD_REFUNDED_ALREADY',
            actorUid: 'uid_a',
            actorEmail: 'a@example.com',
            audit: async () => {},
          }),
        (e: unknown) => e instanceof BillingConfigurationError && e.status === 409 && e.code === 'PAYMENT_REFUNDED'
      );
    }
  );
});

test('Live BAA... Hosted Buttons Client ID forces production environment and supports separate REST OAuth Client ID', async () => {
  const liveHostedId =
    'BAALXqiSQnuHOkBKMX-nV3BPuvQyvPXhRUpccUkXium22rRqtush21Sm0TxPjRbpbqr1ia4D_BuYTBewmQ';
  const restClientId = 'ALiveRestAppClientId0123456789ABCDEF';
  const restSecret = 'ELiveRestAppSecret0123456789ABCDEF';

  // 1. Even if PAYPAL_ENVIRONMENT=sandbox is left in Netlify env, BAA... forces production OAuth & capabilities
  await withSavedEnv(
    {
      ...VALID_PAYPAL_ENV,
      PAYPAL_ENVIRONMENT: 'sandbox',
      PAYPAL_CLIENT_ID: liveHostedId,
      VITE_PAYPAL_CLIENT_ID: liveHostedId,
      PAYPAL_CLIENT_SECRET: restSecret,
      PAYPAL_PLAN_STARTER_MONTHLY: undefined,
      PAYPAL_PLAN_PRO_MONTHLY: undefined,
      PAYPAL_PLAN_PRO_ANNUAL: undefined,
      PAYPAL_PLAN_COMPANY_ANNUAL: undefined,
    },
    async () => {
      assert.equal(resolvePayPalEnvironment(), 'production');
      const requestedUrls: string[] = [];
      const adapter = new PayPalProviderAdapter({
        fetchImpl: async (url) => {
          requestedUrls.push(String(url));
          return new Response(
            JSON.stringify({
              error: 'invalid_client',
              error_description: 'Client Authentication failed',
            }),
            { status: 401, headers: { 'Content-Type': 'application/json' } }
          );
        },
      });
      const caps = adapter.getCapabilities({
        trialDays: 0,
        annualDiscountPct: 0,
        defaultTrialMode: 'payment_method_required',
      });
      assert.equal(caps.environment, 'production');
      assert.equal(caps.hostedButtons?.environment, 'production');

      const report = await adapter.verifyCatalogPlans({ originUrl: 'https://sentinelsoft.netlify.app' });
      assert.equal(report.oauthVerified, false);
      assert.ok(requestedUrls[0]?.startsWith('https://api-m.paypal.com/v1/oauth2/token'));
      assert.match(report.accountStatusMessage, /PAYPAL_HOSTED_BUTTON_CLIENT_ID/);
    }
  );

  // 2. When PAYPAL_HOSTED_BUTTON_CLIENT_ID is set separately, OAuth uses REST PAYPAL_CLIENT_ID while catalog exposes hosted BAA... ID
  await withSavedEnv(
    {
      ...VALID_PAYPAL_ENV,
      PAYPAL_ENVIRONMENT: 'production',
      PAYPAL_CLIENT_ID: restClientId,
      VITE_PAYPAL_CLIENT_ID: undefined,
      PAYPAL_HOSTED_BUTTON_CLIENT_ID: liveHostedId,
      PAYPAL_CLIENT_SECRET: restSecret,
      PAYPAL_PLAN_STARTER_MONTHLY: undefined,
      PAYPAL_PLAN_PRO_MONTHLY: undefined,
      PAYPAL_PLAN_PRO_ANNUAL: undefined,
      PAYPAL_PLAN_COMPANY_ANNUAL: undefined,
    },
    async () => {
      let seenAuthHeader = '';
      const adapter = new PayPalProviderAdapter({
        fetchImpl: async (url, init) => {
          const u = String(url);
          if (u.includes('/v1/oauth2/token')) {
            seenAuthHeader = String((init?.headers as Record<string, string>)?.Authorization || '');
            return new Response(JSON.stringify({ access_token: 'tok_live', expires_in: 3600 }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          if (u.includes('/v1/notifications/webhooks')) {
            return new Response(
              JSON.stringify({
                webhooks: [
                  {
                    id: VALID_PAYPAL_ENV.PAYPAL_WEBHOOK_ID,
                    url: 'https://sentinelsoft.netlify.app/api/v1/billing/webhooks/paypal',
                    event_types: [{ name: 'PAYMENT.CAPTURE.COMPLETED' }],
                  },
                ],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return new Response('{}', { status: 404 });
        },
      });

      const caps = adapter.getCapabilities({
        trialDays: 0,
        annualDiscountPct: 0,
        defaultTrialMode: 'payment_method_required',
      });
      assert.equal(caps.checkoutArchitecture, 'hosted_buttons');
      assert.equal(caps.environment, 'production');
      assert.equal(caps.paypalClientId, liveHostedId);
      assert.equal(caps.commercial.purchasingEnabled, true);

      const report = await adapter.verifyCatalogPlans({ originUrl: 'https://sentinelsoft.netlify.app' });
      assert.equal(report.oauthVerified, true);
      assert.equal(report.webhookStatus, 'verified');
      const decodedBasic = Buffer.from(seenAuthHeader.replace(/^Basic\s+/i, ''), 'base64').toString('utf8');
      assert.equal(decodedBasic, `${restClientId}:${restSecret}`);
    }
  );
});

