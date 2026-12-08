import {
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
  'Payment through PayPal Hosted Buttons does not automatically activate workspace subscriptions or entitlements until verified by the server.';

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
        'Frontend VITE_PAYPAL_CLIENT_ID does not match server PAYPAL_CLIENT_ID. Align both Client IDs to the same PayPal app and environment.',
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
