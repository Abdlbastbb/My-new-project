import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HOSTED_BUTTON_SERVER_VERIFICATION_NOTICE,
  PAYPAL_HOSTED_BUTTON_SPECS,
  getPayPalHostedButtonId,
  getPayPalHostedButtonSpec,
  isKnownPayPalHostedButtonId,
  resolveHostedButtonForPlanCard,
  resolveHostedButtonSpecByAmountCents,
  resolvePayPalPublicClientConfig,
} from './paypalHostedButtons';
import { computePlanPricing, resolveClientCheckoutStrategy } from './billingDomain';
import { decidePayPalSdkLoadAction } from './paypalClient';

test('PayPal Hosted Button mapping preserves exact 4 Hosted Button IDs, prices, and intervals', () => {
  assert.equal(Object.keys(PAYPAL_HOSTED_BUTTON_SPECS).length, 4);

  const starter = getPayPalHostedButtonSpec('STARTER', 'monthly');
  assert.ok(starter);
  assert.equal(starter.hostedButtonId, 'G87NB5GYJ3CAL');
  assert.equal(starter.amountUsd, 39);
  assert.equal(starter.priceLabel, '$39/month');
  assert.equal(computePlanPricing('STARTER', 'monthly').billedAmountCents, 3900);

  const proMonthly = getPayPalHostedButtonSpec('PROFESSIONAL', 'monthly');
  assert.ok(proMonthly);
  assert.equal(proMonthly.hostedButtonId, '7UWWGNFP3TXCJ');
  assert.equal(proMonthly.amountUsd, 129);
  assert.equal(proMonthly.priceLabel, '$129/month');
  assert.equal(computePlanPricing('PROFESSIONAL', 'monthly').billedAmountCents, 12900);

  const proAnnual = getPayPalHostedButtonSpec('PROFESSIONAL', 'annual');
  assert.ok(proAnnual);
  assert.equal(proAnnual.hostedButtonId, '9QXYNW5PKHJ5J');
  assert.equal(proAnnual.amountUsd, 1290);
  assert.equal(proAnnual.priceLabel, '$1,290/year');
  assert.equal(computePlanPricing('PROFESSIONAL', 'annual').billedAmountCents, 129000);

  const company = getPayPalHostedButtonSpec('COMPANY', 'annual');
  assert.ok(company);
  assert.equal(company.hostedButtonId, 'K256JTJ4V9H8Y');
  assert.equal(company.amountUsd, 3600);
  assert.equal(company.priceLabel, '$3,600/year');
  assert.equal(computePlanPricing('COMPANY', 'annual').billedAmountCents, 360000);

  assert.equal(isKnownPayPalHostedButtonId('G87NB5GYJ3CAL'), true);
  assert.equal(isKnownPayPalHostedButtonId('P-PLAN123456'), false);
  assert.equal(resolveHostedButtonSpecByAmountCents(3900)?.hostedButtonId, 'G87NB5GYJ3CAL');
  assert.equal(resolveHostedButtonSpecByAmountCents(360000)?.hostedButtonId, 'K256JTJ4V9H8Y');
});

test('Unsupported plan+cadence pairs return null and card resolution locks allowed intervals', () => {
  assert.equal(getPayPalHostedButtonId('STARTER', 'annual'), null);
  assert.equal(getPayPalHostedButtonId('COMPANY', 'monthly'), null);

  assert.equal(resolveHostedButtonForPlanCard('STARTER', 'annual').hostedButtonId, 'G87NB5GYJ3CAL');
  assert.equal(resolveHostedButtonForPlanCard('COMPANY', 'monthly').hostedButtonId, 'K256JTJ4V9H8Y');
  assert.equal(resolveHostedButtonForPlanCard('PROFESSIONAL', 'monthly').hostedButtonId, '7UWWGNFP3TXCJ');
  assert.equal(resolveHostedButtonForPlanCard('PROFESSIONAL', 'annual').hostedButtonId, '9QXYNW5PKHJ5J');
});

test('Public PayPal client ID resolution rejects placeholders, aligns matching IDs, and flags mismatches', () => {
  const validVite = 'BAAqGK0wAmgsTwTXgnX_piBISptBcHzFCn7A2jmZRgnIN-1NCiKE0zIPyW3phNzk0IWoDD5Tu0DdN6wNP8';
  const validCatalog = 'ASandboxClientId0123456789ABCDEF';

  assert.deepEqual(
    resolvePayPalPublicClientConfig({
      viteClientId: 'YOUR_PAYPAL_CLIENT_ID',
      catalogClientId: validCatalog,
      environment: 'sandbox',
    }),
    { clientId: validCatalog, environment: 'sandbox', mismatchError: null }
  );

  assert.deepEqual(
    resolvePayPalPublicClientConfig({
      viteClientId: validVite,
      catalogClientId: validVite,
      environment: 'production',
    }),
    { clientId: validVite, environment: 'production', mismatchError: null }
  );

  const mismatched = resolvePayPalPublicClientConfig({
    viteClientId: validVite,
    catalogClientId: validCatalog,
    environment: 'production',
  });
  assert.equal(mismatched.clientId, null);
  assert.match(mismatched.mismatchError ?? '', /does not match/i);

  assert.deepEqual(
    resolvePayPalPublicClientConfig({
      viteClientId: '',
      catalogClientId: null,
      environment: undefined,
    }),
    { clientId: null, environment: 'production', mismatchError: null }
  );
});

test('decidePayPalSdkLoadAction prevents duplicate PayPal SDK script tags', () => {
  const clientId = 'ASandboxClientId0123456789ABCDEF';
  const key = `${clientId}:sandbox:USD:hosted-buttons`;

  assert.equal(
    decidePayPalSdkLoadAction({
      requestedKey: key,
      cachedKey: null,
      hasInFlightPromise: false,
      existingDomScripts: [],
      hasButtonsGlobal: false,
      hasHostedButtonsGlobal: false,
      mode: 'hosted-buttons',
      clientId,
    }),
    'load_new_script'
  );

  assert.equal(
    decidePayPalSdkLoadAction({
      requestedKey: key,
      cachedKey: key,
      hasInFlightPromise: true,
      existingDomScripts: [{ src: `https://www.sandbox.paypal.com/sdk/js?client-id=${clientId}&components=hosted-buttons` }],
      hasButtonsGlobal: false,
      hasHostedButtonsGlobal: false,
      mode: 'hosted-buttons',
      clientId,
    }),
    'reuse_cached_promise'
  );

  assert.equal(
    decidePayPalSdkLoadAction({
      requestedKey: key,
      cachedKey: `${clientId}:sandbox:USD:subscription`,
      hasInFlightPromise: false,
      existingDomScripts: [{ src: `https://www.sandbox.paypal.com/sdk/js?client-id=${clientId}&components=buttons,hosted-buttons` }],
      hasButtonsGlobal: true,
      hasHostedButtonsGlobal: true,
      mode: 'hosted-buttons',
      clientId,
    }),
    'reuse_existing_global'
  );

  assert.equal(
    decidePayPalSdkLoadAction({
      requestedKey: `${clientId}:sandbox:USD:subscription`,
      cachedKey: key,
      hasInFlightPromise: false,
      existingDomScripts: [{ src: `https://www.sandbox.paypal.com/sdk/js?client-id=${clientId}&components=hosted-buttons` }],
      hasButtonsGlobal: false,
      hasHostedButtonsGlobal: true,
      mode: 'subscription',
      clientId,
    }),
    'replace_incompatible_script'
  );
});

test('Hosted Button notice does not claim automatic subscription activation without server verification', () => {
  assert.ok(HOSTED_BUTTON_SERVER_VERIFICATION_NOTICE.toLowerCase().includes('does not automatically activate'));
  assert.ok(HOSTED_BUTTON_SERVER_VERIFICATION_NOTICE.toLowerCase().includes('verified by the server'));
});

test('resolvePayPalPublicClientConfig trims accidental surrounding quotes and resolves Hosted Buttons when catalog is unavailable', () => {
  const validClientId =
    'BAAqGK0wAmgsTwTXgnX_piBISptBcHzFCn7A2jmZRgnIN-1NCiKE0zIPyW3phNzk0IWoDD5Tu0DdN6wNP8';

  const quoted = resolvePayPalPublicClientConfig({
    viteClientId: `"${validClientId}"`,
    catalogClientId: null,
    environment: 'production',
  });
  assert.equal(quoted.clientId, validClientId);
  assert.equal(quoted.environment, 'production');
  assert.equal(quoted.mismatchError, null);

  // Even if /api/v1/billing/catalog hasn't loaded or returned 404, valid VITE_PAYPAL_CLIENT_ID enables Hosted Buttons
  const strategyNoCaps = resolveClientCheckoutStrategy({
    capabilities: null,
    publicClientIdOverride: quoted.clientId,
    publicEnvironmentOverride: 'production',
  });
  assert.equal(strategyNoCaps.mode, 'paypal_hosted_buttons');
  if (strategyNoCaps.mode === 'paypal_hosted_buttons') {
    assert.equal(strategyNoCaps.clientId, validClientId);
    assert.equal(strategyNoCaps.environment, 'production');
  }

  // Without capabilities OR override, strategy stays fail-closed
  const strategyMissingAll = resolveClientCheckoutStrategy({
    capabilities: null,
    publicClientIdOverride: null,
  });
  assert.equal(strategyMissingAll.mode, 'error');

  // If server capabilities explicitly disable Hosted Buttons (e.g. PAYPAL_CHECKOUT_ENABLED=false), remain fail-closed
  const strategyDisabledByServer = resolveClientCheckoutStrategy({
    capabilities: {
      activeProvider: 'paypal',
      checkoutArchitecture: 'hosted_buttons',
      supportsPayPalSdkCheckout: false,
      paypalClientId: validClientId,
      environment: 'production',
      hostedButtons: {
        enabled: false,
        clientIdConfigured: true,
        serverVerificationReady: true,
        environment: 'production',
        blockedReason: 'PayPal Checkout is currently disabled (PAYPAL_CHECKOUT_ENABLED=false).',
        buttons: [],
      },
      commercial: {
        checkoutArchitecture: 'hosted_buttons',
        pricesConfirmed: true,
        allRequiredPlanIdsConfigured: false,
        companyTrialApprovedByAdmin: false,
        companyTrialDays: 0,
        checkoutEnabled: false,
        sandboxTested: false,
        readinessState: 'live_checkout_disabled',
        readinessLabel: 'Live checkout disabled',
        planMappings: [],
        purchasingEnabled: false,
        purchasingBlockedReason: 'PayPal Checkout is currently disabled (PAYPAL_CHECKOUT_ENABLED=false).',
      },
    },
    publicClientIdOverride: validClientId,
    publicEnvironmentOverride: 'production',
  });
  assert.equal(strategyDisabledByServer.mode, 'error');
});
