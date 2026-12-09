import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HOSTED_BUTTON_SERVER_VERIFICATION_NOTICE,
  PAYPAL_HOSTED_BUTTON_SPECS,
  buildPayPalHostedCheckoutUrl,
  getPayPalHostedButtonId,
  getPayPalHostedButtonSpec,
  isKnownPayPalHostedButtonId,
  isValidPayPalHostedButtonId,
  resolveHostedButtonForPlanCard,
  resolveHostedButtonSpecByAmountCents,
  resolvePayPalHostedCheckoutDestination,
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
  assert.match(mismatched.mismatchError ?? '', /mismatch/i);
  assert.equal(/PAYPAL_CLIENT_ID/i.test(mismatched.mismatchError ?? ''), false);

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

test('resolvePayPalPublicClientConfig trims accidental quotes and fails closed until server readiness confirms checkout', () => {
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

  // Fail closed when server capabilities haven't loaded (never bypass readiness checks from VITE env alone)
  const strategyNoCaps = resolveClientCheckoutStrategy({
    capabilities: null,
    publicClientIdOverride: quoted.clientId,
    publicEnvironmentOverride: 'production',
  });
  assert.equal(strategyNoCaps.mode, 'error');

  // Fail closed when capabilities indicate serverVerificationReady: false
  const strategyUnverifiedServer = resolveClientCheckoutStrategy({
    capabilities: {
      activeProvider: 'paypal',
      checkoutArchitecture: 'hosted_buttons',
      supportsPayPalSdkCheckout: true,
      paypalClientId: validClientId,
      environment: 'production',
      hostedButtons: {
        enabled: true,
        clientIdConfigured: true,
        serverVerificationReady: false,
        environment: 'production',
        blockedReason: 'Server verification incomplete',
      },
      commercial: {
        checkoutArchitecture: 'hosted_buttons',
        pricesConfirmed: true,
        allRequiredPlanIdsConfigured: true,
        companyTrialApprovedByAdmin: false,
        companyTrialDays: 0,
        checkoutEnabled: true,
        sandboxTested: false,
        readinessState: 'live_checkout_enabled',
        readinessLabel: 'Unavailable',
        planMappings: [],
        purchasingEnabled: true,
        purchasingBlockedReason: null,
      },
    },
    publicClientIdOverride: quoted.clientId,
    publicEnvironmentOverride: 'production',
  });
  assert.equal(strategyUnverifiedServer.mode, 'error');

  // Enabled only when backend confirms purchasingEnabled: true and serverVerificationReady: true
  const strategyVerifiedServer = resolveClientCheckoutStrategy({
    capabilities: {
      activeProvider: 'paypal',
      checkoutArchitecture: 'hosted_buttons',
      supportsPayPalSdkCheckout: true,
      paypalClientId: validClientId,
      environment: 'production',
      hostedButtons: {
        enabled: true,
        clientIdConfigured: true,
        serverVerificationReady: true,
        environment: 'production',
        blockedReason: null,
      },
      commercial: {
        checkoutArchitecture: 'hosted_buttons',
        pricesConfirmed: true,
        allRequiredPlanIdsConfigured: true,
        companyTrialApprovedByAdmin: false,
        companyTrialDays: 0,
        checkoutEnabled: true,
        sandboxTested: false,
        readinessState: 'live_checkout_enabled',
        readinessLabel: 'PayPal Live Checkout Active',
        planMappings: [],
        purchasingEnabled: true,
        purchasingBlockedReason: null,
      },
    },
    publicClientIdOverride: quoted.clientId,
    publicEnvironmentOverride: 'production',
  });
  assert.equal(strategyVerifiedServer.mode, 'paypal_hosted_buttons');
  if (strategyVerifiedServer.mode === 'paypal_hosted_buttons') {
    assert.equal(strategyVerifiedServer.clientId, validClientId);
    assert.equal(strategyVerifiedServer.environment, 'production');
  }

  // If server capabilities explicitly disable checkout, remain fail-closed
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
        blockedReason: 'PayPal Checkout is temporarily disabled.',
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
        purchasingBlockedReason: 'PayPal Checkout is temporarily disabled.',
      },
    },
    publicClientIdOverride: validClientId,
    publicEnvironmentOverride: 'production',
  });
  assert.equal(strategyDisabledByServer.mode, 'error');
});

test('Direct PayPal checkout URL builder validates Hosted Button IDs and rejects REST Product or Plan IDs', () => {
  assert.equal(isValidPayPalHostedButtonId('G87NB5GYJ3CAL'), true);
  assert.equal(isValidPayPalHostedButtonId('7uwwgnfp3txcj'), true);
  assert.equal(isValidPayPalHostedButtonId('9QXYNW5PKHJ5J'), true);
  assert.equal(isValidPayPalHostedButtonId('K256JTJ4V9H8Y'), true);

  assert.equal(isValidPayPalHostedButtonId('P-9A842100AB123456X'), false);
  assert.equal(isValidPayPalHostedButtonId('PROD-8XY12345Z9876543A'), false);
  assert.equal(isValidPayPalHostedButtonId(''), false);
  assert.equal(isValidPayPalHostedButtonId('short'), false);

  assert.throws(() =>
    buildPayPalHostedCheckoutUrl({
      hostedButtonId: 'P-9A842100AB123456X',
      environment: 'production',
    })
  );
  assert.throws(() =>
    buildPayPalHostedCheckoutUrl({
      hostedButtonId: 'PROD-8XY12345Z9876543A',
      environment: 'production',
    })
  );

  // Exact per-plan PayPal Hosted Checkout URLs
  assert.equal(
    buildPayPalHostedCheckoutUrl({
      hostedButtonId: resolveHostedButtonForPlanCard('STARTER', 'monthly').hostedButtonId,
      environment: 'production',
    }),
    'https://www.paypal.com/ncp/payment/G87NB5GYJ3CAL'
  );
  assert.equal(
    buildPayPalHostedCheckoutUrl({
      hostedButtonId: resolveHostedButtonForPlanCard('PROFESSIONAL', 'monthly').hostedButtonId,
      environment: 'production',
    }),
    'https://www.paypal.com/ncp/payment/7UWWGNFP3TXCJ'
  );
  assert.equal(
    buildPayPalHostedCheckoutUrl({
      hostedButtonId: resolveHostedButtonForPlanCard('PROFESSIONAL', 'annual').hostedButtonId,
      environment: 'production',
    }),
    'https://www.paypal.com/ncp/payment/9QXYNW5PKHJ5J'
  );
  assert.equal(
    buildPayPalHostedCheckoutUrl({
      hostedButtonId: resolveHostedButtonForPlanCard('COMPANY', 'annual').hostedButtonId,
      environment: 'production',
    }),
    'https://www.paypal.com/ncp/payment/K256JTJ4V9H8Y'
  );

  assert.equal(
    buildPayPalHostedCheckoutUrl({
      hostedButtonId: 'G87NB5GYJ3CAL',
      environment: 'sandbox',
      locale: 'en-US',
      country: 'US',
    }),
    'https://www.sandbox.paypal.com/ncp/payment/G87NB5GYJ3CAL?locale.x=en-US&country.x=US'
  );
});

test('resolvePayPalHostedCheckoutDestination honors valid matching form action and rejects mismatched or unsafe URLs', () => {
  // Valid PayPal-rendered form action for Professional monthly is preserved
  assert.equal(
    resolvePayPalHostedCheckoutDestination({
      hostedButtonId: '7UWWGNFP3TXCJ',
      environment: 'production',
      renderedFormAction: 'https://www.paypal.com/ncp/payment/7UWWGNFP3TXCJ?locale.x=en-US&country.x=US',
    }),
    'https://www.paypal.com/ncp/payment/7UWWGNFP3TXCJ?locale.x=en-US&country.x=US'
  );

  // Mismatched Hosted Button ID falls back to the selected plan's exact URL
  assert.equal(
    resolvePayPalHostedCheckoutDestination({
      hostedButtonId: '9QXYNW5PKHJ5J',
      environment: 'production',
      renderedFormAction: 'https://www.paypal.com/ncp/payment/G87NB5GYJ3CAL?locale.x=en-US',
    }),
    'https://www.paypal.com/ncp/payment/9QXYNW5PKHJ5J'
  );

  // Spoofed origin or checkout=success injection falls back safely
  assert.equal(
    resolvePayPalHostedCheckoutDestination({
      hostedButtonId: 'K256JTJ4V9H8Y',
      environment: 'production',
      renderedFormAction: 'https://evil.example.com/ncp/payment/K256JTJ4V9H8Y',
    }),
    'https://www.paypal.com/ncp/payment/K256JTJ4V9H8Y'
  );

  assert.equal(
    resolvePayPalHostedCheckoutDestination({
      hostedButtonId: 'K256JTJ4V9H8Y',
      environment: 'production',
      renderedFormAction: 'https://www.paypal.com/ncp/payment/K256JTJ4V9H8Y?checkout=success',
    }),
    'https://www.paypal.com/ncp/payment/K256JTJ4V9H8Y'
  );

  // Environment mismatch falls back to the configured environment host
  assert.equal(
    resolvePayPalHostedCheckoutDestination({
      hostedButtonId: 'G87NB5GYJ3CAL',
      environment: 'production',
      renderedFormAction: 'https://www.sandbox.paypal.com/ncp/payment/G87NB5GYJ3CAL',
    }),
    'https://www.paypal.com/ncp/payment/G87NB5GYJ3CAL'
  );
});

