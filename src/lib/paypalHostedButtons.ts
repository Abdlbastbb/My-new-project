import {
  isSafePayPalApproveUrl,
  isValidPayPalClientId,
  resolvePlanCadence,
  type BillingCadence,
} from './billingDomain';
import type { SaasPlanId } from './sentinelEngine';

export type PayPalHostedButtonKey =
  | 'STARTER:monthly'
  | 'PROFESSIONAL:monthly'
  | 'PROFESSIONAL:annual'
  | 'COMPANY:annual';

export interface PayPalHostedButtonSpec {
  key: PayPalHostedButtonKey;
  planId: SaasPlanId;
  cadence: BillingCadence;
  hostedButtonId: string;
  planLabel: string;
  amountUsd: number;
  priceLabel: string;
  billingIntervalLabel: 'month' | 'year';
}

export const PAYPAL_HOSTED_BUTTON_SPECS: Record<PayPalHostedButtonKey, PayPalHostedButtonSpec> = {
  'STARTER:monthly': {
    key: 'STARTER:monthly',
    planId: 'STARTER',
    cadence: 'monthly',
    hostedButtonId: 'G87NB5GYJ3CAL',
    planLabel: 'Starter',
    amountUsd: 39,
    priceLabel: '$39/month',
    billingIntervalLabel: 'month',
  },
  'PROFESSIONAL:monthly': {
    key: 'PROFESSIONAL:monthly',
    planId: 'PROFESSIONAL',
    cadence: 'monthly',
    hostedButtonId: '7UWWGNFP3TXCJ',
    planLabel: 'Professional',
    amountUsd: 129,
    priceLabel: '$129/month',
    billingIntervalLabel: 'month',
  },
  'PROFESSIONAL:annual': {
    key: 'PROFESSIONAL:annual',
    planId: 'PROFESSIONAL',
    cadence: 'annual',
    hostedButtonId: '9QXYNW5PKHJ5J',
    planLabel: 'Professional Annual',
    amountUsd: 1290,
    priceLabel: '$1,290/year',
    billingIntervalLabel: 'year',
  },
  'COMPANY:annual': {
    key: 'COMPANY:annual',
    planId: 'COMPANY',
    cadence: 'annual',
    hostedButtonId: 'K256JTJ4V9H8Y',
    planLabel: 'Company',
    amountUsd: 3600,
    priceLabel: '$3,600/year',
    billingIntervalLabel: 'year',
  },
};

export const ALL_PAYPAL_HOSTED_BUTTON_LIST: ReadonlyArray<PayPalHostedButtonSpec> = [
  PAYPAL_HOSTED_BUTTON_SPECS['STARTER:monthly'],
  PAYPAL_HOSTED_BUTTON_SPECS['PROFESSIONAL:monthly'],
  PAYPAL_HOSTED_BUTTON_SPECS['PROFESSIONAL:annual'],
  PAYPAL_HOSTED_BUTTON_SPECS['COMPANY:annual'],
];

export const KNOWN_PAYPAL_HOSTED_BUTTON_IDS: ReadonlySet<string> = new Set(
  ALL_PAYPAL_HOSTED_BUTTON_LIST.map((b) => b.hostedButtonId.toUpperCase())
);

export function isKnownPayPalHostedButtonId(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  return KNOWN_PAYPAL_HOSTED_BUTTON_IDS.has(raw.trim().toUpperCase());
}

export function isValidPayPalHostedButtonId(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const normalized = raw.trim().toUpperCase();
  if (!normalized) return false;
  // Explicitly reject REST Subscription Plan IDs (P-...) and REST Product IDs (PROD-...).
  if (normalized.startsWith('P-') || normalized.startsWith('PROD-')) {
    return false;
  }
  return /^[A-Z0-9]{10,20}$/.test(normalized);
}

export function buildPayPalHostedCheckoutUrl(input: {
  hostedButtonId: string;
  environment?: 'sandbox' | 'production' | null;
  locale?: string | null;
  country?: string | null;
}): string {
  const hostedButtonId = typeof input.hostedButtonId === 'string' ? input.hostedButtonId.trim().toUpperCase() : '';
  if (!isValidPayPalHostedButtonId(hostedButtonId)) {
    throw new Error('Invalid PayPal Hosted Button ID for hosted checkout destination.');
  }

  const origin =
    input.environment === 'sandbox' ? 'https://www.sandbox.paypal.com' : 'https://www.paypal.com';
  const url = new URL(`/ncp/payment/${hostedButtonId}`, origin);

  const locale = typeof input.locale === 'string' ? input.locale.trim() : '';
  if (/^[a-z]{2}(?:-[A-Z]{2}|_[A-Z]{2})$/.test(locale)) {
    url.searchParams.set('locale.x', locale);
  }

  const country = typeof input.country === 'string' ? input.country.trim().toUpperCase() : '';
  if (/^[A-Z]{2}$/.test(country)) {
    url.searchParams.set('country.x', country);
  }

  const rendered = url.toString();
  if (!isSafePayPalApproveUrl(rendered)) {
    throw new Error('Constructed PayPal Hosted Checkout URL failed security validation.');
  }
  return rendered;
}

export function resolvePayPalHostedCheckoutDestination(input: {
  hostedButtonId: string;
  environment?: 'sandbox' | 'production' | null;
  renderedFormAction?: string | null;
}): string {
  const fallbackUrl = buildPayPalHostedCheckoutUrl({
    hostedButtonId: input.hostedButtonId,
    environment: input.environment,
  });

  const rawAction = typeof input.renderedFormAction === 'string' ? input.renderedFormAction.trim() : '';
  if (!rawAction || !isSafePayPalApproveUrl(rawAction)) {
    return fallbackUrl;
  }

  try {
    const parsed = new URL(rawAction);
    const expectedId = input.hostedButtonId.trim().toUpperCase();
    const expectedPath = `/NCP/PAYMENT/${expectedId}`;
    const host = parsed.hostname.toLowerCase();
    const isExpectedEnvHost =
      input.environment === 'sandbox'
        ? host === 'www.sandbox.paypal.com' || host === 'sandbox.paypal.com'
        : host === 'www.paypal.com' || host === 'paypal.com';

    if (!isExpectedEnvHost || parsed.pathname.toUpperCase() !== expectedPath) {
      return fallbackUrl;
    }

    return parsed.toString();
  } catch {
    return fallbackUrl;
  }
}

export function resolveHostedButtonSpecByAmountCents(
  amountCents: number | undefined
): PayPalHostedButtonSpec | null {
  if (typeof amountCents !== 'number' || !Number.isFinite(amountCents)) return null;
  const match = ALL_PAYPAL_HOSTED_BUTTON_LIST.find(
    (item) => Math.round(item.amountUsd * 100) === Math.round(amountCents)
  );
  return match ?? null;
}

export const HOSTED_BUTTON_SERVER_VERIFICATION_NOTICE =
  'Payment does not automatically activate workspace subscriptions or entitlements until verified by the server.';

export function getPayPalHostedButtonSpec(
  planId: SaasPlanId,
  cadence: BillingCadence
): PayPalHostedButtonSpec | null {
  const candidateKey = `${planId}:${cadence}` as PayPalHostedButtonKey;
  return Object.prototype.hasOwnProperty.call(PAYPAL_HOSTED_BUTTON_SPECS, candidateKey)
    ? PAYPAL_HOSTED_BUTTON_SPECS[candidateKey]
    : null;
}

export function getPayPalHostedButtonId(
  planId: SaasPlanId,
  cadence: BillingCadence
): string | null {
  return getPayPalHostedButtonSpec(planId, cadence)?.hostedButtonId ?? null;
}

export function resolveHostedButtonForPlanCard(
  planId: SaasPlanId,
  requestedCadence: BillingCadence
): PayPalHostedButtonSpec {
  const effectiveCadence = resolvePlanCadence(planId, requestedCadence);
  const spec = getPayPalHostedButtonSpec(planId, effectiveCadence);
  if (!spec) {
    throw new Error(`No PayPal Hosted Button configured for ${planId} (${effectiveCadence}).`);
  }
  return spec;
}

function normalizeEnvToken(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/^(['"])(.*)\1$/, '$2').trim();
}

export function resolvePayPalPublicClientConfig(input: {
  viteClientId?: string | null;
  catalogClientId?: string | null;
  environment?: 'sandbox' | 'production' | null;
}): {
  clientId: string | null;
  environment: 'sandbox' | 'production';
  mismatchError?: string | null;
} {
  const viteCandidate = normalizeEnvToken(input.viteClientId);
  const catalogCandidate = normalizeEnvToken(input.catalogClientId);

  const viteValid = isValidPayPalClientId(viteCandidate);
  const catalogValid = isValidPayPalClientId(catalogCandidate);

  if (viteValid && catalogValid && viteCandidate !== catalogCandidate) {
    return {
      clientId: null,
      environment: input.environment === 'sandbox' ? 'sandbox' : 'production',
      mismatchError:
        'PayPal checkout configuration mismatch detected. Please contact an administrator.',
    };
  }

  const clientId = viteValid ? viteCandidate : catalogValid ? catalogCandidate : null;
  const resolvedEnvironment: 'sandbox' | 'production' =
    clientId && /^BAA[A-Za-z0-9_-]{20,}$/.test(clientId)
      ? 'production'
      : input.environment === 'sandbox'
        ? 'sandbox'
        : 'production';

  return {
    clientId,
    environment: resolvedEnvironment,
    mismatchError: null,
  };
}
