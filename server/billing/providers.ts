import crypto from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import {
  DEFAULT_ANNUAL_DISCOUNT_PCT,
  DEFAULT_TRIAL_DAYS,
  REQUIRED_PAYPAL_WEBHOOK_EVENTS,
  computePlanPricing,
  formatCentsAmount,
  isValidPayPalClientId,
  isValidPayPalPlanId,
  normalizeCurrencyCode,
  type BillingCadence,
  type BillingTaxPreview,
  type PayPalCatalogVerificationReport,
  type PayPalCheckoutArchitecture,
  type PayPalHostedButtonCapabilityEntry,
  type PayPalPlanMappingEntry,
  type PayPalReadinessState,
  type PaymentMethodType,
  type PaymentProviderId,
  type ProviderCapabilitySnapshot,
  type TrialActivationMode,
} from '../../src/lib/billingDomain.ts';
import {
  ALL_PAYPAL_HOSTED_BUTTON_LIST,
  isKnownPayPalHostedButtonId,
  resolveHostedButtonSpecByAmountCents,
} from '../../src/lib/paypalHostedButtons.ts';
import type { SaasPlanId } from '../../src/lib/sentinelEngine.ts';
import {
  clearDynamicPayPalConfigCache,
  getDynamicPayPalConfig,
  getPersistenceMode,
  saveDynamicPayPalConfig,
  type PayPalPlanEnvKey,
} from './persistenceStore.ts';

export class BillingConfigurationError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export interface CreateCheckoutSessionInput {
  sessionId: string;
  orgId: string;
  orgName: string;
  customerEmail: string;
  customerUid: string;
  providerCustomerId?: string | null;
  planId: SaasPlanId;
  cadence: BillingCadence;
  startWithTrial: boolean;
  trialDays: number;
  trialMode: TrialActivationMode;
  successUrl: string;
  cancelUrl: string;
  annualDiscountPct: number;
}

export interface ProviderCheckoutResult {
  checkoutUrl: string;
  providerSessionId?: string;
  paypalSubscriptionId?: string;
  paypalPlanId?: string;
  isSandboxCheckout: boolean;
}

export type CanonicalBillingEventType =
  | 'subscription.created'
  | 'subscription.activated'
  | 'subscription.updated'
  | 'subscription.canceled'
  | 'subscription.suspended'
  | 'subscription.expired'
  | 'invoice.paid'
  | 'invoice.payment_failed'
  | 'invoice.refunded';

export interface VerifiedBillingWebhookEvent {
  provider: PaymentProviderId;
  providerEventId: string;
  rawEventType: string;
  canonicalType: CanonicalBillingEventType;
  eventTimestampMs: number;
  orgId: string;
  planId?: SaasPlanId;
  cadence?: BillingCadence;
  providerCustomerId?: string;
  providerSubscriptionId?: string;
  providerInvoiceId?: string;
  subtotalCents?: number;
  taxCents?: number;
  amountCents?: number;
  refundedAmountCents?: number;
  currency?: string;
  paymentMethodSummary?: string | null;
  trialEndsAtMs?: number | null;
  currentPeriodStartMs?: number | null;
  currentPeriodEndMs?: number | null;
  cancelAtPeriodEnd?: boolean;
  remoteStatus?:
    | 'approval_pending'
    | 'approved'
    | 'trialing'
    | 'active'
    | 'past_due'
    | 'suspended'
    | 'canceled'
    | 'expired';
  paymentCompleted?: boolean;
  paypalPlanId?: string;
  checkoutSessionId?: string;
  hostedInvoiceUrl?: string | null;
}

export interface PayPalSubscriptionDetails {
  id: string;
  paypalPlanId: string;
  planId?: SaasPlanId;
  cadence?: BillingCadence;
  remoteStatus:
    | 'APPROVAL_PENDING'
    | 'APPROVED'
    | 'ACTIVE'
    | 'SUSPENDED'
    | 'CANCELLED'
    | 'EXPIRED';
  orgId: string;
  checkoutSessionId?: string;
  providerCustomerId?: string;
  subscriberEmail?: string;
  inTrial: boolean;
  trialEndsAtMs?: number | null;
  currentPeriodStartMs?: number | null;
  currentPeriodEndMs?: number | null;
  lastPaymentAmountCents?: number;
  lastPaymentCurrency?: string;
  lastPaymentTimeMs?: number | null;
}

export interface PayPalSubscriptionRevisionResult {
  approvalRequiredUrl?: string | null;
  subscription: PayPalSubscriptionDetails | null;
}

export interface PayPalOrderOrCaptureDetails {
  orderId: string;
  captureId: string | null;
  lookupType: 'order' | 'capture';
  remoteStatus: string;
  isCompleted: boolean;
  amountCents: number | null;
  currency: string;
  planId?: SaasPlanId;
  cadence?: BillingCadence;
  hostedButtonId?: string;
  orgId: string;
  checkoutSessionId?: string;
  providerCustomerId?: string;
  payerEmail?: string;
  paidAtMs: number;
}

export interface PayPalAdapterDependencies {
  fetchImpl?: typeof fetch;
}

function normalizePlanFromMetadata(raw: unknown): SaasPlanId | undefined {
  if (typeof raw !== 'string') return undefined;
  const upper = raw.trim().toUpperCase();
  if (upper === 'STARTER' || upper === 'PROFESSIONAL' || upper === 'COMPANY') {
    return upper;
  }
  if (upper === 'GROWTH') return 'PROFESSIONAL';
  if (upper === 'BUSINESS' || upper === 'ENTERPRISE') return 'COMPANY';
  return undefined;
}

function normalizeCadenceFromMetadata(raw: unknown): BillingCadence | undefined {
  if (raw === 'annual' || raw === 'yearly' || raw === 'year') return 'annual';
  if (raw === 'monthly' || raw === 'month') return 'monthly';
  return undefined;
}

function getHeaderString(headers: IncomingHttpHeaders, name: string): string {
  const val = headers[name.toLowerCase()];
  if (Array.isArray(val)) return val[0] ?? '';
  return typeof val === 'string' ? val : '';
}

function parseEpochMs(raw: unknown, fallbackMs: number): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw < 1e12 ? raw * 1000 : raw;
  }
  if (typeof raw === 'string' && raw.trim()) {
    const asNum = Number(raw);
    if (Number.isFinite(asNum) && asNum > 0) {
      return asNum < 1e12 ? asNum * 1000 : asNum;
    }
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return fallbackMs;
}

function parseDecimalAmountToCents(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.round(raw * 100);
  }
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Number(raw.trim());
    if (Number.isFinite(parsed)) {
      return Math.round(parsed * 100);
    }
  }
  return undefined;
}

export function isPlaceholderSecret(val: string | undefined): boolean {
  if (!val) return true;
  const trimmed = val.trim();
  if (trimmed.length < 8) return true;
  const upper = trimmed.toUpperCase();
  return (
    upper.startsWith('MY_') ||
    upper.startsWith('YOUR_') ||
    upper.startsWith('REPLACE_') ||
    upper.startsWith('CHANGEME') ||
    upper.startsWith('TODO_') ||
    upper === 'CHANGE_ME' ||
    (trimmed.startsWith('<') && trimmed.endsWith('>'))
  );
}

export function readEnvTrimmed(key: string): string {
  const raw = process.env[key];
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/^(['"])(.*)\1$/, '$2').trim();
}

export function isLiveHostedButtonsClientId(raw: string | undefined): boolean {
  if (typeof raw !== 'string') return false;
  return /^BAA[A-Za-z0-9_-]{20,}$/.test(raw.trim());
}

export function resolvePayPalEnvironment(): 'sandbox' | 'production' {
  const clientIdCandidates = [
    readEnvTrimmed('PAYPAL_CLIENT_ID'),
    readEnvTrimmed('PAYPAL_HOSTED_BUTTON_CLIENT_ID'),
    readEnvTrimmed('VITE_PAYPAL_CLIENT_ID'),
  ];
  if (clientIdCandidates.some((id) => isLiveHostedButtonsClientId(id))) {
    // Hosted Buttons BAA... tokens only exist in PayPal Live; routing them to
    // api-m.sandbox.paypal.com causes HTTP 401 invalid_client authentication failures.
    return 'production';
  }

  const raw = (
    readEnvTrimmed('PAYPAL_ENVIRONMENT') ||
    readEnvTrimmed('PAYPAL_ENV') ||
    readEnvTrimmed('VITE_PAYPAL_ENVIRONMENT')
  ).toLowerCase();
  if (raw === 'production' || raw === 'live') return 'production';
  if (raw === 'sandbox') return 'sandbox';

  const isProductionDeploy =
    readEnvTrimmed('NETLIFY').toLowerCase() === 'true' ||
    readEnvTrimmed('CONTEXT').toLowerCase() === 'production' ||
    readEnvTrimmed('NODE_ENV').toLowerCase() === 'production';
  const hasAnyClientId = Boolean(
    readEnvTrimmed('PAYPAL_CLIENT_ID') ||
      readEnvTrimmed('PAYPAL_HOSTED_BUTTON_CLIENT_ID') ||
      readEnvTrimmed('VITE_PAYPAL_CLIENT_ID')
  );
  if (isProductionDeploy && hasAnyClientId) {
    return 'production';
  }
  return 'sandbox';
}

export function getPayPalApiBaseUrl(env: 'sandbox' | 'production'): string {
  return env === 'production'
    ? 'https://api-m.paypal.com'
    : 'https://api-m.sandbox.paypal.com';
}

const PLAN_SPEC_DEFS: ReadonlyArray<{
  planId: SaasPlanId;
  cadence: BillingCadence;
  envVar: PayPalPlanEnvKey;
  expectedCents: number;
  expectedInterval: 'MONTH' | 'YEAR';
  displayName: string;
}> = [
  {
    planId: 'STARTER',
    cadence: 'monthly',
    envVar: 'PAYPAL_PLAN_STARTER_MONTHLY',
    expectedCents: 3900,
    expectedInterval: 'MONTH',
    displayName: 'SENTINEL Starter (Monthly)',
  },
  {
    planId: 'PROFESSIONAL',
    cadence: 'monthly',
    envVar: 'PAYPAL_PLAN_PRO_MONTHLY',
    expectedCents: 12900,
    expectedInterval: 'MONTH',
    displayName: 'SENTINEL Professional (Monthly)',
  },
  {
    planId: 'PROFESSIONAL',
    cadence: 'annual',
    envVar: 'PAYPAL_PLAN_PRO_ANNUAL',
    expectedCents: 129000,
    expectedInterval: 'YEAR',
    displayName: 'SENTINEL Professional (Annual)',
  },
  {
    planId: 'COMPANY',
    cadence: 'annual',
    envVar: 'PAYPAL_PLAN_COMPANY_ANNUAL',
    expectedCents: 360000,
    expectedInterval: 'YEAR',
    displayName: 'SENTINEL Company (Annual)',
  },
];

function getEffectivePlanConfig(envVar: PayPalPlanEnvKey): {
  planId: string;
  source: 'env' | 'paypal_discovered' | 'missing';
  hostedButtonCollision?: string;
} {
  const fromEnv = readEnvTrimmed(envVar);
  if (isKnownPayPalHostedButtonId(fromEnv)) {
    return { planId: '', source: 'missing', hostedButtonCollision: fromEnv };
  }
  if (isValidPayPalPlanId(fromEnv)) {
    return { planId: fromEnv, source: 'env' };
  }
  const env = resolvePayPalEnvironment();
  const fromDynamic = getDynamicPayPalConfig(env)?.discoveredPlanIds?.[envVar]?.trim() ?? '';
  if (!isKnownPayPalHostedButtonId(fromDynamic) && isValidPayPalPlanId(fromDynamic)) {
    return { planId: fromDynamic, source: 'paypal_discovered' };
  }
  return { planId: '', source: 'missing' };
}

function getEffectiveWebhookConfig(): {
  webhookId: string;
  source: 'env' | 'stored' | 'missing';
  registeredWebhookUrl: string | null;
} {
  const fromEnv = readEnvTrimmed('PAYPAL_WEBHOOK_ID');
  if (!isPlaceholderSecret(fromEnv)) {
    return { webhookId: fromEnv, source: 'env', registeredWebhookUrl: null };
  }
  const env = resolvePayPalEnvironment();
  const dyn = getDynamicPayPalConfig(env);
  const fromDyn = dyn?.registeredWebhookId?.trim() ?? '';
  if (!isPlaceholderSecret(fromDyn)) {
    return {
      webhookId: fromDyn,
      source: 'stored',
      registeredWebhookUrl: dyn?.registeredWebhookUrl ?? null,
    };
  }
  return { webhookId: '', source: 'missing', registeredWebhookUrl: null };
}

export function buildPayPalPlanId(planId: SaasPlanId, cadence: BillingCadence): string {
  const match = PLAN_SPEC_DEFS.find((d) => d.planId === planId && d.cadence === cadence);
  if (!match) return '';
  return getEffectivePlanConfig(match.envVar).planId;
}

export function resolvePlanFromPayPalPlanId(
  paypalPlanId: string | null | undefined
): { planId: SaasPlanId; cadence: BillingCadence } | null {
  if (!paypalPlanId || typeof paypalPlanId !== 'string') return null;
  const clean = paypalPlanId.trim();
  if (!clean) return null;
  for (const def of PLAN_SPEC_DEFS) {
    if (getEffectivePlanConfig(def.envVar).planId === clean) {
      return { planId: def.planId, cadence: def.cadence };
    }
  }
  return null;
}

export function encodePayPalCustomId(input: {
  orgId: string;
  sessionId?: string;
}): string {
  const org = input.orgId.trim().slice(0, 64);
  const sess = (input.sessionId || '').trim().slice(0, 48);
  return sess ? `${org}|${sess}` : org;
}

export function parsePayPalCustomId(raw: unknown): {
  orgId: string;
  checkoutSessionId?: string;
} {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { orgId: '' };
  }
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      return {
        orgId: typeof parsed.orgId === 'string' ? parsed.orgId.trim() : '',
        checkoutSessionId:
          typeof parsed.checkoutSessionId === 'string'
            ? parsed.checkoutSessionId.trim()
            : undefined,
      };
    } catch {
      return { orgId: '' };
    }
  }
  const sepIdx = trimmed.indexOf('|');
  if (sepIdx >= 0) {
    const orgId = trimmed.slice(0, sepIdx).trim();
    const sess = trimmed.slice(sepIdx + 1).trim();
    return {
      orgId,
      checkoutSessionId: sess || undefined,
    };
  }
  return { orgId: trimmed };
}

export function isTrustedPayPalCertUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'api.paypal.com' ||
      host === 'api.sandbox.paypal.com' ||
      host === 'api-m.paypal.com' ||
      host === 'api-m.sandbox.paypal.com'
    );
  } catch {
    return false;
  }
}

export function resolvePayPalReadiness(opts: {
  clientIdConfigured: boolean;
  clientSecretConfigured: boolean;
  webhookIdConfigured: boolean;
  allRequiredPlanIdsConfigured: boolean;
  checkoutEnabled: boolean;
  sandboxTested: boolean;
  env: 'sandbox' | 'production';
}): {
  readinessState: PayPalReadinessState;
  readinessLabel: string;
} {
  const allCredsPresent =
    opts.clientIdConfigured && opts.clientSecretConfigured && opts.webhookIdConfigured;

  if (opts.env === 'sandbox') {
    if (!allCredsPresent || !opts.allRequiredPlanIdsConfigured) {
      return {
        readinessState: 'not_configured',
        readinessLabel: 'Not configured',
      };
    }
    if (opts.sandboxTested) {
      return {
        readinessState: 'sandbox_tested',
        readinessLabel: 'Sandbox tested',
      };
    }
    return {
      readinessState: 'sandbox_configured',
      readinessLabel: 'Sandbox configured',
    };
  }

  if (!allCredsPresent || !opts.allRequiredPlanIdsConfigured) {
    return {
      readinessState: 'live_credentials_missing',
      readinessLabel: 'Live credentials missing',
    };
  }
  if (!opts.checkoutEnabled) {
    return {
      readinessState: 'live_checkout_disabled',
      readinessLabel: 'Live checkout disabled',
    };
  }
  return {
    readinessState: 'live_checkout_enabled',
    readinessLabel: 'Live checkout enabled',
  };
}

let cachedVerifiedPlans: {
  atMs: number;
  env: 'sandbox' | 'production';
  entries: Map<string, Partial<PayPalPlanMappingEntry>>;
} | null = null;

export function clearPayPalPlanVerificationCache(): void {
  cachedVerifiedPlans = null;
  clearDynamicPayPalConfigCache();
}

export class PayPalProviderAdapter {
  readonly id: PaymentProviderId = 'paypal';
  readonly displayName = 'PayPal Business Subscriptions';

  private readonly fetchImpl: typeof fetch;
  private tokenCache: {
    accessToken: string;
    expiresAtMs: number;
    env: 'sandbox' | 'production';
    clientId: string;
  } | null = null;

  constructor(deps: PayPalAdapterDependencies = {}) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
  }

  private getEnvironment(): 'sandbox' | 'production' {
    return resolvePayPalEnvironment();
  }

  private getClientId(): string {
    const serverClientId = readEnvTrimmed('PAYPAL_CLIENT_ID');
    if (isValidPayPalClientId(serverClientId)) {
      return serverClientId;
    }
    const viteClientId = readEnvTrimmed('VITE_PAYPAL_CLIENT_ID');
    return isValidPayPalClientId(viteClientId) ? viteClientId : serverClientId || viteClientId;
  }

  private getClientIdAlignment(): {
    clientId: string;
    hostedPublicClientId: string;
    clientIdConfigured: boolean;
    mismatch: boolean;
  } {
    const serverClientId = readEnvTrimmed('PAYPAL_CLIENT_ID');
    const viteClientId = readEnvTrimmed('VITE_PAYPAL_CLIENT_ID');
    const dedicatedHostedClientId = readEnvTrimmed('PAYPAL_HOSTED_BUTTON_CLIENT_ID');
    const serverValid = isValidPayPalClientId(serverClientId);
    const viteValid = isValidPayPalClientId(viteClientId);
    const dedicatedHostedValid = isValidPayPalClientId(dedicatedHostedClientId);

    if (serverValid && viteValid && serverClientId !== viteClientId) {
      return {
        clientId: '',
        hostedPublicClientId: '',
        clientIdConfigured: false,
        mismatch: true,
      };
    }

    const clientId = serverValid ? serverClientId : viteValid ? viteClientId : '';
    const hostedPublicClientId = dedicatedHostedValid ? dedicatedHostedClientId : clientId;
    return {
      clientId,
      hostedPublicClientId,
      clientIdConfigured: isValidPayPalClientId(clientId),
      mismatch: false,
    };
  }

  private getClientSecret(): string {
    return readEnvTrimmed('PAYPAL_CLIENT_SECRET');
  }

  private getWebhookId(): string {
    return getEffectiveWebhookConfig().webhookId;
  }

  private isCheckoutFlagEnabled(opts: {
    env: 'sandbox' | 'production';
    configured: boolean;
    allRequiredPlanIdsConfigured: boolean;
  }): boolean {
    const raw = readEnvTrimmed('PAYPAL_CHECKOUT_ENABLED').toLowerCase();
    if (raw === 'false') return false;
    if (raw === 'true') return true;
    const isNetlifyProd =
      opts.env === 'production' &&
      (readEnvTrimmed('NETLIFY').toLowerCase() === 'true' ||
        readEnvTrimmed('CONTEXT').toLowerCase() === 'production');
    return isNetlifyProd && opts.configured && opts.allRequiredPlanIdsConfigured;
  }

  getCapabilities(opts: {
    trialDays: number;
    annualDiscountPct: number;
    defaultTrialMode: TrialActivationMode;
    isServerless?: boolean;
  }): ProviderCapabilitySnapshot {
    const env = this.getEnvironment();
    const clientAlignment = this.getClientIdAlignment();
    const rawClientId = clientAlignment.clientId;
    const clientIdConfigured = clientAlignment.clientIdConfigured;
    const clientSecretConfigured = !isPlaceholderSecret(this.getClientSecret());
    const webhookCfg = getEffectiveWebhookConfig();
    const webhookIdConfigured = Boolean(webhookCfg.webhookId);
    const configured = clientIdConfigured && clientSecretConfigured && webhookIdConfigured;
    const sandboxTested = readEnvTrimmed('PAYPAL_SANDBOX_TESTED').toLowerCase() === 'true';
    const currency = normalizeCurrencyCode(readEnvTrimmed('BILLING_DEFAULT_CURRENCY'), 'USD');

    const companyTrialDaysRaw = Number(readEnvTrimmed('PAYPAL_COMPANY_TRIAL_DAYS'));
    const companyTrialDays =
      Number.isFinite(companyTrialDaysRaw) && companyTrialDaysRaw > 0
        ? Math.min(30, Math.floor(companyTrialDaysRaw))
        : 0;
    const companyTrialApproved =
      readEnvTrimmed('PAYPAL_COMPANY_TRIAL_APPROVED').toLowerCase() === 'true' &&
      companyTrialDays === 7;

    const cached =
      cachedVerifiedPlans &&
      cachedVerifiedPlans.env === env &&
      Date.now() - cachedVerifiedPlans.atMs < 300_000
        ? cachedVerifiedPlans.entries
        : null;

    const planMappings: PayPalPlanMappingEntry[] = PLAN_SPEC_DEFS.map((m) => {
      const effective = getEffectivePlanConfig(m.envVar);
      const rawId = effective.planId;
      const validId = isValidPayPalPlanId(rawId);
      const verifiedInfo = cached?.get(m.envVar);
      const collisionError = effective.hostedButtonCollision
        ? `Hosted Button ID (${effective.hostedButtonCollision}) cannot be placed in ${m.envVar} (Subscriptions REST API requires a P-... Plan ID).`
        : null;
      return {
        planId: m.planId,
        cadence: m.cadence,
        envVar: m.envVar,
        configured: validId,
        planIdMasked: validId ? `${rawId.slice(0, 6)}...${rawId.slice(-4)}` : null,
        planSource: validId ? verifiedInfo?.planSource ?? effective.source : 'missing',
        paypalPlanName: verifiedInfo?.paypalPlanName ?? null,
        verifiedWithPayPal: Boolean(verifiedInfo?.verifiedWithPayPal),
        paypalAmountCents: verifiedInfo?.paypalAmountCents ?? null,
        paypalCurrency: verifiedInfo?.paypalCurrency ?? null,
        paypalInterval: verifiedInfo?.paypalInterval ?? null,
        paypalTrialDays: verifiedInfo?.paypalTrialDays ?? null,
        paypalPlanStatus: verifiedInfo?.paypalPlanStatus ?? null,
        matchesProposedPrice:
          verifiedInfo?.paypalAmountCents != null
            ? verifiedInfo.paypalAmountCents === m.expectedCents &&
              verifiedInfo.paypalCurrency === 'USD'
            : null,
        verificationError: collisionError ?? verifiedInfo?.verificationError ?? null,
      };
    });

    const allRequiredPlanIdsConfigured = planMappings.every((m) => m.configured);
    const explicitMode = readEnvTrimmed('BILLING_PAYPAL_MODE').toLowerCase();
    const checkoutArchitecture: PayPalCheckoutArchitecture =
      explicitMode === 'subscriptions_api'
        ? 'subscriptions_api'
        : explicitMode === 'hosted_buttons'
          ? 'hosted_buttons'
          : allRequiredPlanIdsConfigured
            ? 'subscriptions_api'
            : 'hosted_buttons';

    const checkoutFlagRaw = readEnvTrimmed('PAYPAL_CHECKOUT_ENABLED').toLowerCase();
    const checkoutEnabled = this.isCheckoutFlagEnabled({
      env,
      configured,
      allRequiredPlanIdsConfigured,
    });
    const hostedServerVerificationReady =
      clientIdConfigured && clientSecretConfigured && webhookIdConfigured;
    const hostedButtonsCheckoutEnabled =
      hostedServerVerificationReady &&
      !clientAlignment.mismatch &&
      checkoutFlagRaw !== 'false';

    const hostedButtonsList: PayPalHostedButtonCapabilityEntry[] = ALL_PAYPAL_HOSTED_BUTTON_LIST.map(
      (spec) => ({
        planId: spec.planId,
        cadence: spec.cadence,
        hostedButtonId: spec.hostedButtonId,
        planLabel: spec.planLabel,
        amountUsd: spec.amountUsd,
        priceLabel: spec.priceLabel,
        configured: Boolean(spec.hostedButtonId),
      })
    );

    const missingParts: string[] = [];
    if (clientAlignment.mismatch) {
      missingParts.push('matching PAYPAL_CLIENT_ID & VITE_PAYPAL_CLIENT_ID');
    } else if (!clientIdConfigured) {
      missingParts.push('PAYPAL_CLIENT_ID');
    }
    if (!clientSecretConfigured) missingParts.push('PAYPAL_CLIENT_SECRET');
    if (!webhookIdConfigured) missingParts.push('PAYPAL_WEBHOOK_ID');
    if (checkoutArchitecture === 'subscriptions_api' && !allRequiredPlanIdsConfigured) {
      missingParts.push(
        'PayPal Plan IDs (PAYPAL_PLAN_STARTER_MONTHLY, PAYPAL_PLAN_PRO_MONTHLY, PAYPAL_PLAN_PRO_ANNUAL, PAYPAL_PLAN_COMPANY_ANNUAL)'
      );
    }

    const hostedBlockedReason = clientAlignment.mismatch
      ? 'PAYPAL_CLIENT_ID and VITE_PAYPAL_CLIENT_ID do not match. Align both credentials in the same PayPal environment.'
      : checkoutFlagRaw === 'false'
        ? `PayPal Checkout is currently disabled (PAYPAL_CHECKOUT_ENABLED=false).${
            missingParts.length > 0 ? ` Missing: ${missingParts.join(', ')}.` : ''
          }`
        : !hostedServerVerificationReady
          ? `PayPal Checkout server verification is incomplete. Missing: ${missingParts.join(', ')}.`
          : null;

    const readiness = resolvePayPalReadiness({
      clientIdConfigured,
      clientSecretConfigured,
      webhookIdConfigured,
      allRequiredPlanIdsConfigured,
      checkoutEnabled,
      sandboxTested,
      env,
    });

    const purchasingEnabled =
      checkoutArchitecture === 'hosted_buttons'
        ? hostedButtonsCheckoutEnabled
        : configured && allRequiredPlanIdsConfigured && checkoutEnabled;

    let purchasingBlockedReason: string | null = null;
    if (checkoutArchitecture === 'hosted_buttons') {
      purchasingBlockedReason = hostedBlockedReason;
    } else if (!purchasingEnabled) {
      if (missingParts.length > 0) {
        purchasingBlockedReason = `PayPal Subscriptions configuration incomplete. Missing: ${missingParts.join(', ')}.`;
      } else if (!checkoutEnabled) {
        purchasingBlockedReason =
          'PayPal Checkout is currently disabled (set PAYPAL_CHECKOUT_ENABLED=true once plan IDs and webhooks are verified).';
      }
    }

    const methods: PaymentMethodType[] =
      (checkoutArchitecture === 'hosted_buttons' ? hostedButtonsCheckoutEnabled : configured)
        ? ['paypal', 'card', 'visa', 'mastercard', 'amex']
        : [];

    const isServerless =
      opts.isServerless ??
      Boolean(
        process.env.AWS_LAMBDA_FUNCTION_NAME ||
          process.env.NETLIFY === 'true' ||
          process.env.LAMBDA_TASK_ROOT
      );

    return {
      activeProvider: 'paypal',
      providerDisplayName:
        checkoutArchitecture === 'hosted_buttons'
          ? 'PayPal Hosted Buttons'
          : this.displayName,
      checkoutArchitecture,
      configured:
        checkoutArchitecture === 'hosted_buttons' ? hostedButtonsCheckoutEnabled : configured,
      clientIdConfigured,
      paypalClientId: clientIdConfigured
        ? checkoutArchitecture === 'hosted_buttons'
          ? clientAlignment.hostedPublicClientId
          : rawClientId
        : null,
      clientSecretConfigured,
      webhookIdConfigured,
      checkoutEnabled:
        checkoutArchitecture === 'hosted_buttons' ? hostedButtonsCheckoutEnabled : checkoutEnabled,
      environment: env,
      readinessState:
        checkoutArchitecture === 'hosted_buttons'
          ? hostedButtonsCheckoutEnabled
            ? env === 'production'
              ? 'live_checkout_enabled'
              : sandboxTested
                ? 'sandbox_tested'
                : 'sandbox_configured'
            : checkoutFlagRaw === 'false'
              ? env === 'production'
                ? 'live_checkout_disabled'
                : 'sandbox_configured'
              : 'not_configured'
          : readiness.readinessState,
      readinessLabel:
        checkoutArchitecture === 'hosted_buttons'
          ? hostedButtonsCheckoutEnabled
            ? env === 'production'
              ? 'Hosted Buttons live (webhook verification ready)'
              : 'Hosted Buttons sandbox ready'
            : 'Hosted Buttons server verification incomplete'
          : readiness.readinessLabel,
      persistenceMode: getPersistenceMode(isServerless),
      webhookRegistration: {
        configured: webhookIdConfigured,
        source: webhookCfg.source,
        registeredWebhookUrl: webhookCfg.registeredWebhookUrl,
        requiredEvents: REQUIRED_PAYPAL_WEBHOOK_EVENTS,
      },
      supportedPaymentMethods: methods,
      paypal: {
        enabledInGateway: purchasingEnabled,
        supportedForCurrency: currency === 'USD',
        available: purchasingEnabled && currency === 'USD',
        currency,
        reason: purchasingBlockedReason
          ? purchasingBlockedReason
          : checkoutArchitecture === 'hosted_buttons'
            ? 'PayPal Hosted Buttons Checkout is enabled.'
            : 'PayPal Business Subscriptions Checkout is enabled.',
      },
      hostedButtons: {
        enabled: hostedButtonsCheckoutEnabled,
        clientIdConfigured,
        serverVerificationReady: hostedServerVerificationReady,
        environment: env,
        blockedReason: hostedBlockedReason,
        buttons: hostedButtonsList,
      },
      supportsPayPalSdkCheckout: purchasingEnabled,
      supportsHostedRedirectFallback:
        checkoutArchitecture === 'subscriptions_api' && purchasingEnabled,
      supportsCustomerPortal: false,
      supportsTrialWithPaymentMethod:
        checkoutArchitecture === 'subscriptions_api' && companyTrialApproved && purchasingEnabled,
      trialDays: companyTrialApproved ? companyTrialDays : opts.trialDays,
      companyTrialDays,
      companyTrialEnabled:
        checkoutArchitecture === 'subscriptions_api' && companyTrialApproved,
      annualDiscountPct: opts.annualDiscountPct,
      defaultTrialMode: 'payment_method_required',
      commercial: {
        checkoutArchitecture,
        pricesConfirmed:
          checkoutArchitecture === 'hosted_buttons' ? true : allRequiredPlanIdsConfigured,
        allRequiredPlanIdsConfigured,
        companyTrialApprovedByAdmin: companyTrialApproved,
        companyTrialDays,
        checkoutEnabled:
          checkoutArchitecture === 'hosted_buttons'
            ? hostedButtonsCheckoutEnabled
            : checkoutEnabled,
        sandboxTested,
        readinessState:
          checkoutArchitecture === 'hosted_buttons'
            ? hostedButtonsCheckoutEnabled
              ? env === 'production'
                ? 'live_checkout_enabled'
                : 'sandbox_configured'
              : 'not_configured'
            : readiness.readinessState,
        readinessLabel:
          checkoutArchitecture === 'hosted_buttons'
            ? hostedButtonsCheckoutEnabled
              ? env === 'production'
                ? 'Hosted Buttons live'
                : 'Hosted Buttons sandbox'
              : 'Hosted Buttons server verification incomplete'
            : readiness.readinessLabel,
        planMappings,
        purchasingEnabled,
        purchasingBlockedReason,
      },
      unconfiguredReason: purchasingBlockedReason ?? undefined,
    };
  }

  private async getAccessToken(): Promise<string> {
    const env = this.getEnvironment();
    const clientId = this.getClientId();
    const clientSecret = this.getClientSecret();
    if (!isValidPayPalClientId(clientId) || isPlaceholderSecret(clientSecret)) {
      throw new BillingConfigurationError(
        'PROVIDER_NOT_CONFIGURED',
        'PayPal OAuth requires PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET on the server.',
        503
      );
    }

    const nowMs = Date.now();
    if (
      this.tokenCache &&
      this.tokenCache.env === env &&
      this.tokenCache.clientId === clientId &&
      nowMs < this.tokenCache.expiresAtMs - 60_000
    ) {
      return this.tokenCache.accessToken;
    }

    const baseUrl = getPayPalApiBaseUrl(env);
    const basicAuth = Buffer.from(`${clientId}:${clientSecret}`, 'utf8').toString('base64');

    const res = await this.fetchImpl(`${baseUrl}/v1/oauth2/token`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basicAuth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: 'grant_type=client_credentials',
      signal: AbortSignal.timeout(10_000),
    });

    const data = (await res.json().catch(() => ({}))) as {
      access_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };

    if (res.status === 401 || data.error === 'invalid_client') {
      const hint = isLiveHostedButtonsClientId(clientId)
        ? 'PAYPAL_CLIENT_ID is currently set to a Hosted Buttons BAA... token; REST OAuth requires the Live REST App Client ID paired with PAYPAL_CLIENT_SECRET (you may keep BAA... in PAYPAL_HOSTED_BUTTON_CLIENT_ID).'
        : 'Ensure Client ID, Secret, and Sandbox/Production setting match.';
      throw new BillingConfigurationError(
        'CREDENTIAL_ENVIRONMENT_MISMATCH',
        `PayPal OAuth rejected credentials for PAYPAL_ENVIRONMENT=${env} (${data.error_description || 'invalid_client'}). ${hint}`,
        401
      );
    }

    if (!res.ok || !data.access_token) {
      throw new BillingConfigurationError(
        'PAYPAL_OAUTH_FAILED',
        data.error_description || `PayPal OAuth token request failed (HTTP ${res.status}).`,
        502
      );
    }

    const expiresSec = typeof data.expires_in === 'number' && data.expires_in > 120 ? data.expires_in : 3600;
    this.tokenCache = {
      accessToken: data.access_token,
      expiresAtMs: nowMs + expiresSec * 1000,
      env,
      clientId,
    };
    return data.access_token;
  }

  private async paypalRequest<T>(
    method: 'GET' | 'POST' | 'PATCH',
    endpointPath: string,
    body?: unknown
  ): Promise<{ status: number; ok: boolean; data: T }> {
    const token = await this.getAccessToken();
    const baseUrl = getPayPalApiBaseUrl(this.getEnvironment());
    const res = await this.fetchImpl(`${baseUrl}${endpointPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(method === 'POST' ? { Prefer: 'return=representation' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(12_000),
    });

    const data = (await res.json().catch(() => ({}))) as T;
    return { status: res.status, ok: res.ok, data };
  }

  private async fetchSinglePayPalPlan(rawId: string): Promise<{
    ok: boolean;
    id: string;
    name: string | null;
    planStatus: string;
    amountCents: number | null;
    currency: string;
    paypalInterval: 'MONTH' | 'YEAR' | null;
    trialDays: number;
    errorMsg: string | null;
  }> {
    const res = await this.paypalRequest<{
      id?: string;
      name?: string;
      status?: string;
      billing_cycles?: Array<{
        tenure_type?: string;
        frequency?: { interval_unit?: string; interval_count?: number };
        pricing_scheme?: {
          fixed_price?: { value?: string; currency_code?: string };
        };
      }>;
      message?: string;
    }>('GET', `/v1/billing/plans/${encodeURIComponent(rawId)}`);

    if (!res.ok || !res.data?.id) {
      const errMsg = res.data?.message || res.data?.name || `HTTP ${res.status}`;
      return {
        ok: false,
        id: rawId,
        name: null,
        planStatus: 'UNKNOWN',
        amountCents: null,
        currency: 'USD',
        paypalInterval: null,
        trialDays: 0,
        errorMsg: String(errMsg),
      };
    }

    const cycles = res.data.billing_cycles ?? [];
    const regularCycle =
      cycles.find((c) => c.tenure_type === 'REGULAR') ?? cycles[cycles.length - 1];
    const trialCycle = cycles.find((c) => c.tenure_type === 'TRIAL');

    const amountCents =
      parseDecimalAmountToCents(regularCycle?.pricing_scheme?.fixed_price?.value) ?? null;
    const currency = normalizeCurrencyCode(
      regularCycle?.pricing_scheme?.fixed_price?.currency_code,
      'USD'
    );
    const rawInterval = regularCycle?.frequency?.interval_unit;
    const paypalInterval =
      rawInterval === 'YEAR' || rawInterval === 'MONTH' ? rawInterval : null;

    let trialDays = 0;
    if (trialCycle?.frequency?.interval_unit === 'DAY') {
      trialDays = Number(trialCycle.frequency.interval_count ?? 0) || 0;
    } else if (trialCycle?.frequency?.interval_unit === 'WEEK') {
      trialDays = (Number(trialCycle.frequency.interval_count ?? 0) || 0) * 7;
    }

    return {
      ok: true,
      id: res.data.id,
      name: typeof res.data.name === 'string' ? res.data.name : null,
      planStatus: res.data.status || 'UNKNOWN',
      amountCents,
      currency,
      paypalInterval,
      trialDays,
      errorMsg: null,
    };
  }

  async verifyCatalogPlans(opts?: {
    originUrl?: string;
    isServerless?: boolean;
    forceSubscriptionsApi?: boolean;
  }): Promise<PayPalCatalogVerificationReport> {
    const env = this.getEnvironment();
    const isServerless =
      opts?.isServerless ??
      Boolean(
        process.env.AWS_LAMBDA_FUNCTION_NAME ||
          process.env.NETLIFY === 'true' ||
          process.env.LAMBDA_TASK_ROOT
      );
    const persistenceMode = getPersistenceMode(isServerless);
    const caps = this.getCapabilities({
      trialDays: 0,
      annualDiscountPct: 0,
      defaultTrialMode: 'payment_method_required',
      isServerless,
    });
    const mappings = caps.commercial.planMappings;
    const hostedButtonMappings = caps.hostedButtons?.buttons ?? [];
    const webhookCfg = getEffectiveWebhookConfig();
    const checkoutArchitecture: PayPalCheckoutArchitecture = opts?.forceSubscriptionsApi
      ? 'subscriptions_api'
      : caps.checkoutArchitecture ?? 'hosted_buttons';

    if (!caps.clientIdConfigured || !caps.clientSecretConfigured) {
      const statusDetail =
        checkoutArchitecture === 'hosted_buttons'
          ? caps.clientIdConfigured
            ? `PayPal Hosted Buttons Client ID configured (${env.toUpperCase()}). Server PAYPAL_CLIENT_SECRET is required to verify OAuth credentials and PayPal webhook signatures.`
            : 'PAYPAL_CLIENT_ID (or VITE_PAYPAL_CLIENT_ID) and PAYPAL_CLIENT_SECRET are not configured on this server.'
          : 'PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET are not configured on this server.';
      return {
        checkoutArchitecture,
        oauthVerified: false,
        subscriptionsApiSupported: false,
        accountStatusMessage: statusDetail,
        discoveredProductCount: 0,
        discoveredPlanCount: 0,
        autoMatchedEnvVars: [],
        webhookStatus: webhookCfg.webhookId ? 'unverified' : 'missing',
        webhookUrl: webhookCfg.registeredWebhookUrl,
        webhookSource: webhookCfg.source,
        requiredWebhookEvents: REQUIRED_PAYPAL_WEBHOOK_EVENTS,
        persistenceMode,
        planMappings: mappings,
        hostedButtonMappings,
      };
    }

    try {
      await this.getAccessToken();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'PayPal OAuth verification failed.';
      return {
        checkoutArchitecture,
        oauthVerified: false,
        subscriptionsApiSupported: false,
        accountStatusMessage: msg,
        discoveredProductCount: 0,
        discoveredPlanCount: 0,
        autoMatchedEnvVars: [],
        webhookStatus: webhookCfg.webhookId ? 'unverified' : 'missing',
        webhookUrl: webhookCfg.registeredWebhookUrl,
        webhookSource: webhookCfg.source,
        requiredWebhookEvents: REQUIRED_PAYPAL_WEBHOOK_EVENTS,
        persistenceMode,
        planMappings: mappings,
        hostedButtonMappings,
      };
    }

    // Check webhooks (and Subscriptions catalog only if in subscriptions_api mode or probing available plans)
    const webhooksResPromise = this.paypalRequest<{
      webhooks?: Array<{
        id?: string;
        url?: string;
        event_types?: Array<{ name?: string }>;
      }>;
    }>('GET', '/v1/notifications/webhooks').catch(() => ({
      status: 502,
      ok: false,
      data: {} as {
        webhooks?: Array<{
          id?: string;
          url?: string;
          event_types?: Array<{ name?: string }>;
        }>;
      },
    }));

    if (checkoutArchitecture === 'hosted_buttons') {
      const webhooksRes = await webhooksResPromise;

      let webhookStatus: 'verified' | 'missing' | 'mismatch' | 'unverified' = webhookCfg.webhookId
        ? 'unverified'
        : 'missing';
      let webhookUrl = webhookCfg.registeredWebhookUrl;
      let webhookSource = webhookCfg.source;
      let discoveredWebhookId: string | undefined;
      let discoveredWebhookUrl: string | undefined;

      if (webhooksRes.ok && Array.isArray(webhooksRes.data?.webhooks)) {
        const targetUrl = opts?.originUrl
          ? `${opts.originUrl.replace(/\/+$/, '')}/api/v1/billing/webhooks/paypal`
          : null;
        const configuredAppOrigin = process.env.APP_URL?.trim().replace(/\/+$/, '');
        const configuredAppWebhookUrl = configuredAppOrigin
          ? `${configuredAppOrigin}/api/v1/billing/webhooks/paypal`
          : null;
        const byId = webhookCfg.webhookId
          ? webhooksRes.data.webhooks.find((w) => w.id === webhookCfg.webhookId)
          : undefined;
        const byUrl = targetUrl
          ? webhooksRes.data.webhooks.find(
              (w) => typeof w.url === 'string' && w.url.replace(/\/+$/, '') === targetUrl
            )
          : undefined;
        const matched = byId ?? byUrl;

        if (matched?.id) {
          webhookUrl = typeof matched.url === 'string' ? matched.url : webhookUrl;
          const cleanMatchedUrl = typeof matched.url === 'string' ? matched.url.replace(/\/+$/, '') : '';
          const subscribedNames = new Set(
            (matched.event_types ?? []).map((e) => String(e.name || '').toUpperCase())
          );
          const hasPaymentOrSubEvents =
            subscribedNames.size === 0 ||
            subscribedNames.has('*') ||
            subscribedNames.has('PAYMENT.CAPTURE.COMPLETED') ||
            subscribedNames.has('CHECKOUT.ORDER.COMPLETED') ||
            subscribedNames.has('PAYMENT.SALE.COMPLETED') ||
            subscribedNames.has('BILLING.SUBSCRIPTION.ACTIVATED');
          const urlIsCanonicalWebhookPath =
            cleanMatchedUrl.startsWith('https://') &&
            cleanMatchedUrl.endsWith('/api/v1/billing/webhooks/paypal');
          const urlMatchesTarget =
            !targetUrl ||
            cleanMatchedUrl === targetUrl ||
            (Boolean(configuredAppWebhookUrl) && cleanMatchedUrl === configuredAppWebhookUrl) ||
            (Boolean(byId) && urlIsCanonicalWebhookPath);
          webhookStatus = hasPaymentOrSubEvents && urlMatchesTarget ? 'verified' : 'mismatch';

          if (!webhookCfg.webhookId && byUrl?.id) {
            discoveredWebhookId = byUrl.id;
            discoveredWebhookUrl = webhookUrl ?? targetUrl ?? undefined;
            webhookSource = 'stored';
          }
        } else if (webhookCfg.webhookId) {
          webhookStatus = 'mismatch';
        } else {
          webhookStatus = 'missing';
        }
      }

      if (discoveredWebhookId) {
        await saveDynamicPayPalConfig({
          env,
          registeredWebhookId: discoveredWebhookId,
          registeredWebhookUrl: discoveredWebhookUrl ?? null,
        });
      }

      return {
        checkoutArchitecture: 'hosted_buttons',
        oauthVerified: true,
        subscriptionsApiSupported: false,
        accountStatusMessage: `PayPal ${env.toUpperCase()} OAuth verified (${hostedButtonMappings.length} configured checkout tiers; webhook ${webhookStatus}).`,
        discoveredProductCount: 0,
        discoveredPlanCount: 0,
        autoMatchedEnvVars: [],
        webhookStatus,
        webhookUrl,
        webhookSource,
        requiredWebhookEvents: REQUIRED_PAYPAL_WEBHOOK_EVENTS,
        persistenceMode,
        planMappings: mappings,
        hostedButtonMappings,
      };
    }

    // Verify PayPal Catalog & Subscriptions REST API support on the live/sandbox account
    const [productsRes, plansListRes, webhooksRes] = await Promise.all([
      this.paypalRequest<{
        total_items?: number;
        products?: Array<{ id?: string; name?: string }>;
        message?: string;
        name?: string;
      }>('GET', '/v1/catalogs/products?page_size=20&total_required=true').catch(() => ({
        status: 502,
        ok: false,
        data: { message: 'Unable to reach PayPal Products API.' } as {
          total_items?: number;
          products?: Array<{ id?: string; name?: string }>;
          message?: string;
          name?: string;
        },
      })),
      this.paypalRequest<{
        total_items?: number;
        plans?: Array<{ id?: string; name?: string; status?: string }>;
        message?: string;
        name?: string;
      }>('GET', '/v1/billing/plans?page_size=20&total_required=true').catch(() => ({
        status: 502,
        ok: false,
        data: { message: 'Unable to reach PayPal Billing Plans API.' } as {
          total_items?: number;
          plans?: Array<{ id?: string; name?: string; status?: string }>;
          message?: string;
          name?: string;
        },
      })),
      webhooksResPromise,
    ]);

    const subscriptionsApiSupported = productsRes.ok && plansListRes.ok;
    const discoveredProductCount =
      Number(productsRes.data?.total_items ?? productsRes.data?.products?.length ?? 0) || 0;
    const listedPlans = Array.isArray(plansListRes.data?.plans) ? plansListRes.data.plans : [];
    const discoveredPlanCount =
      Number(plansListRes.data?.total_items ?? listedPlans.length ?? 0) || 0;

    // Fetch details for active merchant plans when any SENTINEL plan env var is unset
    const anyMissingSlot = PLAN_SPEC_DEFS.some(
      (def) => getEffectivePlanConfig(def.envVar).source === 'missing'
    );
    const inspectedMerchantPlans: Array<{
      id: string;
      name: string | null;
      planStatus: string;
      amountCents: number | null;
      currency: string;
      paypalInterval: 'MONTH' | 'YEAR' | null;
      trialDays: number;
    }> = [];

    if (anyMissingSlot && plansListRes.ok && listedPlans.length > 0) {
      const candidateIds = listedPlans
        .filter((p) => p?.id && (!p.status || p.status.toUpperCase() === 'ACTIVE'))
        .map((p) => String(p.id))
        .slice(0, 20);
      const inspected = await Promise.all(candidateIds.map((id) => this.fetchSinglePayPalPlan(id)));
      for (const item of inspected) {
        if (item.ok && item.planStatus === 'ACTIVE') {
          inspectedMerchantPlans.push(item);
        }
      }
    }

    const nextCache = new Map<string, Partial<PayPalPlanMappingEntry>>();
    const discoveredToPersist: Partial<Record<PayPalPlanEnvKey, string>> = {};
    const autoMatchedEnvVars: string[] = [];

    const updatedMappings = await Promise.all(
      PLAN_SPEC_DEFS.map(async (def) => {
        const baseEntry = mappings.find((m) => m.envVar === def.envVar)!;
        const effective = getEffectivePlanConfig(def.envVar);
        let activePlanId = effective.planId;
        let planSource: PayPalPlanMappingEntry['planSource'] = effective.source;

        if (!isValidPayPalPlanId(activePlanId) && inspectedMerchantPlans.length > 0) {
          const matchingMerchantPlans = inspectedMerchantPlans.filter(
            (candidate) =>
              candidate.planStatus === 'ACTIVE' &&
              candidate.currency === 'USD' &&
              candidate.amountCents === def.expectedCents &&
              candidate.paypalInterval === def.expectedInterval
          );
          const preferred =
            matchingMerchantPlans.find((c) =>
              (c.name || '').toUpperCase().includes('SENTINEL')
            ) ?? matchingMerchantPlans[0];
          if (preferred && isValidPayPalPlanId(preferred.id)) {
            activePlanId = preferred.id;
            planSource = 'paypal_discovered';
            discoveredToPersist[def.envVar] = activePlanId;
            autoMatchedEnvVars.push(def.envVar);
          }
        }

        if (!isValidPayPalPlanId(activePlanId)) {
          return {
            ...baseEntry,
            configured: false,
            planIdMasked: null,
            planSource: 'missing' as const,
            verifiedWithPayPal: false,
            matchesProposedPrice: null,
          };
        }

        try {
          const detail = await this.fetchSinglePayPalPlan(activePlanId);
          if (!detail.ok) {
            const failInfo: Partial<PayPalPlanMappingEntry> = {
              planSource,
              verifiedWithPayPal: false,
              verificationError: detail.errorMsg,
            };
            nextCache.set(def.envVar, failInfo);
            return {
              ...baseEntry,
              configured: true,
              planIdMasked: `${activePlanId.slice(0, 6)}...${activePlanId.slice(-4)}`,
              ...failInfo,
              matchesProposedPrice: false,
            };
          }

          const verified: Partial<PayPalPlanMappingEntry> = {
            planSource,
            paypalPlanName: detail.name,
            verifiedWithPayPal: true,
            paypalAmountCents: detail.amountCents,
            paypalCurrency: detail.currency,
            paypalInterval: detail.paypalInterval,
            paypalTrialDays: detail.trialDays,
            paypalPlanStatus: detail.planStatus,
            verificationError: null,
          };
          nextCache.set(def.envVar, verified);

          return {
            ...baseEntry,
            configured: true,
            planIdMasked: `${activePlanId.slice(0, 6)}...${activePlanId.slice(-4)}`,
            ...verified,
            matchesProposedPrice:
              detail.planStatus === 'ACTIVE' &&
              detail.amountCents === def.expectedCents &&
              detail.currency === 'USD' &&
              detail.paypalInterval === def.expectedInterval,
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'PayPal plan verification failed';
          const failInfo: Partial<PayPalPlanMappingEntry> = {
            planSource,
            verifiedWithPayPal: false,
            verificationError: msg,
          };
          nextCache.set(def.envVar, failInfo);
          return {
            ...baseEntry,
            configured: true,
            planIdMasked: `${activePlanId.slice(0, 6)}...${activePlanId.slice(-4)}`,
            ...failInfo,
            matchesProposedPrice: false,
          };
        }
      })
    );

    // Check / auto-discover registered webhook on PayPal
    let webhookStatus: 'verified' | 'missing' | 'mismatch' | 'unverified' = webhookCfg.webhookId
      ? 'unverified'
      : 'missing';
    let webhookUrl = webhookCfg.registeredWebhookUrl;
    let webhookSource = webhookCfg.source;
    let discoveredWebhookId: string | undefined;
    let discoveredWebhookUrl: string | undefined;

    if (webhooksRes.ok && Array.isArray(webhooksRes.data?.webhooks)) {
      const targetUrl = opts?.originUrl
        ? `${opts.originUrl.replace(/\/+$/, '')}/api/v1/billing/webhooks/paypal`
        : null;
      const byId = webhookCfg.webhookId
        ? webhooksRes.data.webhooks.find((w) => w.id === webhookCfg.webhookId)
        : undefined;
      const byUrl =
        targetUrl
          ? webhooksRes.data.webhooks.find(
              (w) => typeof w.url === 'string' && w.url.replace(/\/+$/, '') === targetUrl
            )
          : undefined;
      const matched = byId ?? byUrl;

      if (matched?.id) {
        webhookUrl = typeof matched.url === 'string' ? matched.url : webhookUrl;
        const subscribedNames = new Set(
          (matched.event_types ?? []).map((e) => String(e.name || '').toUpperCase())
        );
        const hasAllEvents = REQUIRED_PAYPAL_WEBHOOK_EVENTS.every((reqEvt) =>
          subscribedNames.has(reqEvt)
        );
        const urlMatchesTarget =
          !targetUrl || (typeof matched.url === 'string' && matched.url.replace(/\/+$/, '') === targetUrl);
        webhookStatus = hasAllEvents && urlMatchesTarget ? 'verified' : 'mismatch';

        if (!webhookCfg.webhookId && byUrl?.id) {
          discoveredWebhookId = byUrl.id;
          discoveredWebhookUrl = webhookUrl ?? targetUrl ?? undefined;
          webhookSource = 'stored';
        }
      } else if (webhookCfg.webhookId) {
        webhookStatus = 'mismatch';
      } else {
        webhookStatus = 'missing';
      }
    }

    if (Object.keys(discoveredToPersist).length > 0 || discoveredWebhookId) {
      await saveDynamicPayPalConfig({
        env,
        ...(Object.keys(discoveredToPersist).length > 0
          ? { discoveredPlanIds: discoveredToPersist }
          : {}),
        ...(discoveredWebhookId
          ? {
              registeredWebhookId: discoveredWebhookId,
              registeredWebhookUrl: discoveredWebhookUrl ?? null,
            }
          : {}),
      });
    }

    cachedVerifiedPlans = {
      atMs: Date.now(),
      env,
      entries: nextCache,
    };

    const accountStatusMessage = subscriptionsApiSupported
      ? `PayPal ${env.toUpperCase()} OAuth & Subscriptions API verified (${discoveredProductCount} catalog product(s), ${discoveredPlanCount} billing plan(s)).`
      : `PayPal OAuth succeeded, but Subscriptions API inspection returned HTTP ${productsRes.ok ? plansListRes.status : productsRes.status} (${productsRes.data?.message || plansListRes.data?.message || 'verify Subscriptions API permissions on this PayPal REST app'}).`;

    return {
      checkoutArchitecture: 'subscriptions_api',
      oauthVerified: true,
      subscriptionsApiSupported,
      accountStatusMessage,
      discoveredProductCount,
      discoveredPlanCount,
      autoMatchedEnvVars,
      webhookStatus,
      webhookUrl,
      webhookSource,
      requiredWebhookEvents: REQUIRED_PAYPAL_WEBHOOK_EVENTS,
      persistenceMode,
      planMappings: updatedMappings,
      hostedButtonMappings,
    };
  }

  async provisionLivePlans(opts?: {
    originUrl?: string;
    isServerless?: boolean;
  }): Promise<{
    report: PayPalCatalogVerificationReport;
    createdPlanIds: Partial<Record<PayPalPlanEnvKey, string>>;
    productId: string | null;
  }> {
    const env = this.getEnvironment();
    const initial = await this.verifyCatalogPlans({
      ...opts,
      forceSubscriptionsApi: true,
    });
    if (!initial.oauthVerified || !initial.subscriptionsApiSupported) {
      throw new BillingConfigurationError(
        'SUBSCRIPTIONS_API_UNAVAILABLE',
        initial.accountStatusMessage,
        502
      );
    }

    const missingDefs = PLAN_SPEC_DEFS.filter((def) => {
      const mapping = initial.planMappings.find((m) => m.envVar === def.envVar);
      return !(mapping?.verifiedWithPayPal && mapping.matchesProposedPrice);
    });

    if (missingDefs.length === 0) {
      return {
        report: initial,
        createdPlanIds: {},
        productId: null,
      };
    }

    // Find or create SENTINEL catalog product on PayPal
    const productsRes = await this.paypalRequest<{
      products?: Array<{ id?: string; name?: string }>;
      message?: string;
    }>('GET', '/v1/catalogs/products?page_size=20');

    let productId =
      productsRes.data?.products?.find(
        (p) => typeof p.name === 'string' && p.name.toUpperCase().includes('SENTINEL')
      )?.id ?? null;

    if (!productId) {
      const createdProduct = await this.paypalRequest<{ id?: string; message?: string }>(
        'POST',
        '/v1/catalogs/products',
        {
          name: 'SENTINEL AI Security Platform',
          description:
            'Autonomous AI agent execution governance, Ed25519 capability tokens, and cryptographic audit trails.',
          type: 'SERVICE',
          category: 'SOFTWARE',
        }
      );
      if (!createdProduct.ok || !createdProduct.data?.id) {
        throw new BillingConfigurationError(
          'PAYPAL_PRODUCT_CREATION_FAILED',
          createdProduct.data?.message ||
            `Failed to create PayPal catalog product (HTTP ${createdProduct.status}).`,
          502
        );
      }
      productId = createdProduct.data.id;
    }

    const companyTrialDaysRaw = Number(process.env.PAYPAL_COMPANY_TRIAL_DAYS);
    const companyTrialApproved =
      process.env.PAYPAL_COMPANY_TRIAL_APPROVED === 'true' && companyTrialDaysRaw === 7;

    const createdPlanIds: Partial<Record<PayPalPlanEnvKey, string>> = {};
    for (const def of missingDefs) {
      const priceValue = (def.expectedCents / 100).toFixed(2);
      const billingCycles: Array<Record<string, unknown>> = [];
      let seq = 1;
      if (def.planId === 'COMPANY' && companyTrialApproved) {
        billingCycles.push({
          frequency: { interval_unit: 'DAY', interval_count: 7 },
          tenure_type: 'TRIAL',
          sequence: seq++,
          total_cycles: 1,
          pricing_scheme: {
            fixed_price: { value: '0.00', currency_code: 'USD' },
          },
        });
      }
      billingCycles.push({
        frequency: { interval_unit: def.expectedInterval, interval_count: 1 },
        tenure_type: 'REGULAR',
        sequence: seq,
        total_cycles: 0,
        pricing_scheme: {
          fixed_price: { value: priceValue, currency_code: 'USD' },
        },
      });

      const createdPlan = await this.paypalRequest<{ id?: string; message?: string }>(
        'POST',
        '/v1/billing/plans',
        {
          product_id: productId,
          name: def.displayName,
          description: `${def.displayName} commercial SaaS subscription`,
          status: 'ACTIVE',
          billing_cycles: billingCycles,
          payment_preferences: {
            auto_bill_outstanding: true,
            setup_fee_failure_action: 'CANCEL',
            payment_failure_threshold: 3,
          },
        }
      );

      if (!createdPlan.ok || !createdPlan.data?.id) {
        throw new BillingConfigurationError(
          'PAYPAL_PLAN_CREATION_FAILED',
          createdPlan.data?.message ||
            `Failed to create PayPal plan for ${def.envVar} (HTTP ${createdPlan.status}).`,
          502
        );
      }
      createdPlanIds[def.envVar] = createdPlan.data.id;
    }

    await saveDynamicPayPalConfig({
      env,
      discoveredPlanIds: createdPlanIds,
    });
    cachedVerifiedPlans = null;
    const report = await this.verifyCatalogPlans(opts);
    return { report, createdPlanIds, productId };
  }

  async registerPayPalWebhook(opts: {
    publicOriginUrl: string;
    isServerless?: boolean;
  }): Promise<{
    webhookId: string;
    webhookUrl: string;
    created: boolean;
    report: PayPalCatalogVerificationReport;
  }> {
    let parsedOrigin: URL;
    try {
      parsedOrigin = new URL(opts.publicOriginUrl.trim());
    } catch {
      throw new BillingConfigurationError(
        'INVALID_WEBHOOK_ORIGIN',
        'A valid public HTTPS origin URL is required to register a PayPal webhook.',
        400
      );
    }
    const host = parsedOrigin.hostname.toLowerCase();
    if (
      parsedOrigin.protocol !== 'https:' ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1'
    ) {
      throw new BillingConfigurationError(
        'INVALID_WEBHOOK_ORIGIN',
        'PayPal LIVE webhooks require a public HTTPS origin (localhost / HTTP cannot receive PayPal webhooks).',
        400
      );
    }

    const cleanOrigin = parsedOrigin.origin.replace(/\/+$/, '');
    const targetUrl = `${cleanOrigin}/api/v1/billing/webhooks/paypal`;
    const env = this.getEnvironment();

    const listRes = await this.paypalRequest<{
      webhooks?: Array<{
        id?: string;
        url?: string;
        event_types?: Array<{ name?: string }>;
      }>;
      message?: string;
    }>('GET', '/v1/notifications/webhooks');

    if (!listRes.ok) {
      throw new BillingConfigurationError(
        'PAYPAL_WEBHOOK_LIST_FAILED',
        listRes.data?.message ||
          `Unable to inspect PayPal webhooks (HTTP ${listRes.status}).`,
        502
      );
    }

    const existing = (listRes.data?.webhooks ?? []).find(
      (w) => typeof w.url === 'string' && w.url.replace(/\/+$/, '') === targetUrl
    );

    let webhookId = existing?.id?.trim() ?? '';
    let created = false;

    if (webhookId) {
      const subscribed = new Set(
        (existing?.event_types ?? []).map((e) => String(e.name || '').toUpperCase())
      );
      const missingEvents = REQUIRED_PAYPAL_WEBHOOK_EVENTS.some((ev) => !subscribed.has(ev));
      if (missingEvents) {
        const patchRes = await this.paypalRequest<{ message?: string }>(
          'PATCH',
          `/v1/notifications/webhooks/${encodeURIComponent(webhookId)}`,
          [
            {
              op: 'replace',
              path: '/event_types',
              value: REQUIRED_PAYPAL_WEBHOOK_EVENTS.map((name) => ({ name })),
            },
          ]
        );
        if (!patchRes.ok) {
          throw new BillingConfigurationError(
            'PAYPAL_WEBHOOK_UPDATE_FAILED',
            patchRes.data?.message ||
              `Failed to update PayPal webhook events (HTTP ${patchRes.status}).`,
            502
          );
        }
      }
    } else {
      const createRes = await this.paypalRequest<{
        id?: string;
        url?: string;
        message?: string;
      }>('POST', '/v1/notifications/webhooks', {
        url: targetUrl,
        event_types: REQUIRED_PAYPAL_WEBHOOK_EVENTS.map((name) => ({ name })),
      });
      if (!createRes.ok || !createRes.data?.id) {
        throw new BillingConfigurationError(
          'PAYPAL_WEBHOOK_CREATE_FAILED',
          createRes.data?.message ||
            `Failed to register PayPal webhook for ${targetUrl} (HTTP ${createRes.status}).`,
          502
        );
      }
      webhookId = createRes.data.id.trim();
      created = true;
    }

    await saveDynamicPayPalConfig({
      env,
      registeredWebhookId: webhookId,
      registeredWebhookUrl: targetUrl,
    });

    const report = await this.verifyCatalogPlans({
      originUrl: cleanOrigin,
      isServerless: opts.isServerless,
    });
    return { webhookId, webhookUrl: targetUrl, created, report };
  }

  async previewPricing(input: {
    planId: SaasPlanId;
    cadence: BillingCadence;
    countryCode?: string | null;
  }): Promise<BillingTaxPreview> {
    const pricing = computePlanPricing(input.planId, input.cadence);
    const baselineCents = pricing.billedAmountCents ?? 0;
    const caps = this.getCapabilities({
      trialDays: 0,
      annualDiscountPct: 0,
      defaultTrialMode: 'payment_method_required',
    });

    const mapping = caps.commercial.planMappings.find(
      (m) => m.planId === input.planId && m.cadence === input.cadence
    );
    const subtotalCents =
      mapping?.verifiedWithPayPal && mapping.paypalAmountCents !== null
        ? mapping.paypalAmountCents
        : baselineCents;
    const currency = mapping?.paypalCurrency || 'USD';
    const trialDays =
      input.planId === 'COMPANY' && caps.companyTrialEnabled
        ? mapping?.paypalTrialDays && mapping.paypalTrialDays > 0
          ? mapping.paypalTrialDays
          : caps.companyTrialDays
        : 0;

    return {
      planId: input.planId,
      cadence: input.cadence,
      currency,
      countryCode:
        typeof input.countryCode === 'string' && /^[A-Z]{2}$/i.test(input.countryCode.trim())
          ? input.countryCode.trim().toUpperCase()
          : null,
      subtotalCents,
      taxCents: 0,
      totalCents: subtotalCents,
      formattedSubtotal: formatCentsAmount(subtotalCents, currency),
      formattedTax: formatCentsAmount(0, currency),
      formattedTotal: formatCentsAmount(subtotalCents, currency),
      taxRate: null,
      taxSource: mapping?.verifiedWithPayPal ? 'paypal_plan_catalog' : 'estimated_pre_tax',
      paypalAvailable: caps.paypal.available,
      availablePaymentMethods: caps.supportedPaymentMethods,
      trialPeriodDays: trialDays,
      note: caps.commercial.purchasingEnabled
        ? 'Subscriptions are billed in USD via PayPal Business Subscriptions. Applicable taxes (if configured in your PayPal plan) are displayed during PayPal approval.'
        : caps.commercial.purchasingBlockedReason || undefined,
    };
  }

  async createCheckoutSession(input: CreateCheckoutSessionInput): Promise<ProviderCheckoutResult> {
    const caps = this.getCapabilities({
      trialDays: input.trialDays,
      annualDiscountPct: input.annualDiscountPct,
      defaultTrialMode: 'payment_method_required',
    });

    if (!caps.configured) {
      throw new BillingConfigurationError(
        'PROVIDER_NOT_CONFIGURED',
        caps.commercial.purchasingBlockedReason ||
          'PayPal Business credentials are not configured on the server.',
        503
      );
    }

    if (!caps.commercial.purchasingEnabled) {
      throw new BillingConfigurationError(
        'CHECKOUT_NOT_ENABLED',
        caps.commercial.purchasingBlockedReason ||
          'PayPal subscription checkout is not enabled in this environment.',
        503
      );
    }

    const paypalPlanId = buildPayPalPlanId(input.planId, input.cadence);
    if (!isValidPayPalPlanId(paypalPlanId)) {
      throw new BillingConfigurationError(
        'PAYPAL_PLAN_MAPPING_REQUIRED',
        `Valid PayPal Plan ID (P-...) is not configured for ${input.planId} (${input.cadence}).`,
        400
      );
    }

    const env = this.getEnvironment();
    const res = await this.paypalRequest<{
      id?: string;
      status?: string;
      links?: Array<{ href?: string; rel?: string; method?: string }>;
      message?: string;
      details?: Array<{ description?: string; issue?: string }>;
    }>('POST', '/v1/billing/subscriptions', {
      plan_id: paypalPlanId,
      custom_id: encodePayPalCustomId({ orgId: input.orgId, sessionId: input.sessionId }),
      subscriber: {
        email_address: input.customerEmail,
      },
      application_context: {
        brand_name: 'SENTINEL',
        locale: 'en-US',
        shipping_preference: 'NO_SHIPPING',
        user_action: 'SUBSCRIBE_NOW',
        return_url: input.successUrl,
        cancel_url: input.cancelUrl,
      },
    });

    if (!res.ok || !res.data?.id) {
      const detailMsg = res.data?.details?.[0]?.description || res.data?.message;
      throw new BillingConfigurationError(
        'PROVIDER_CHECKOUT_FAILED',
        detailMsg || `PayPal subscription creation failed (HTTP ${res.status}).`,
        502
      );
    }

    const approveLink =
      res.data.links?.find((l) => l.rel === 'approve' && typeof l.href === 'string')?.href?.trim() ??
      '';

    return {
      checkoutUrl: approveLink,
      providerSessionId: res.data.id,
      paypalSubscriptionId: res.data.id,
      paypalPlanId,
      isSandboxCheckout: env === 'sandbox',
    };
  }

  private parseSubscriptionResource(
    sub: Record<string, any>,
    fallbackNowMs = Date.now()
  ): PayPalSubscriptionDetails {
    const paypalPlanId = typeof sub.plan_id === 'string' ? sub.plan_id.trim() : '';
    const mapped = resolvePlanFromPayPalPlanId(paypalPlanId);
    const parsedCustom = parsePayPalCustomId(sub.custom_id);
    const billingInfo = (sub.billing_info ?? {}) as Record<string, any>;
    const lastPayment = (billingInfo.last_payment ?? {}) as Record<string, any>;
    const cycleExecutions = Array.isArray(billingInfo.cycle_executions)
      ? (billingInfo.cycle_executions as Array<Record<string, any>>)
      : [];

    const trialCycle = cycleExecutions.find((c) => c.tenure_type === 'TRIAL');
    const inTrial = Boolean(
      trialCycle &&
        Number(trialCycle.cycles_completed ?? 0) > 0 &&
        Number(trialCycle.cycles_remaining ?? 0) >= 0 &&
        !lastPayment?.amount?.value
    );

    const startRaw = sub.start_time ?? sub.create_time;
    const nextBillingRaw = billingInfo.next_billing_time;
    const currentPeriodStartMs = startRaw ? parseEpochMs(startRaw, fallbackNowMs) : null;
    const currentPeriodEndMs = nextBillingRaw ? parseEpochMs(nextBillingRaw, fallbackNowMs) : null;

    const rawStatus = String(sub.status || 'APPROVAL_PENDING').toUpperCase();
    const remoteStatus: PayPalSubscriptionDetails['remoteStatus'] =
      rawStatus === 'ACTIVE' ||
      rawStatus === 'APPROVED' ||
      rawStatus === 'SUSPENDED' ||
      rawStatus === 'CANCELLED' ||
      rawStatus === 'EXPIRED'
        ? (rawStatus as PayPalSubscriptionDetails['remoteStatus'])
        : 'APPROVAL_PENDING';

    return {
      id: String(sub.id || ''),
      paypalPlanId,
      planId: mapped?.planId,
      cadence: mapped?.cadence,
      remoteStatus,
      orgId: parsedCustom.orgId,
      checkoutSessionId: parsedCustom.checkoutSessionId,
      providerCustomerId:
        typeof sub.subscriber?.payer_id === 'string' ? sub.subscriber.payer_id : undefined,
      subscriberEmail:
        typeof sub.subscriber?.email_address === 'string'
          ? sub.subscriber.email_address
          : undefined,
      inTrial,
      trialEndsAtMs: inTrial && currentPeriodEndMs ? currentPeriodEndMs : null,
      currentPeriodStartMs,
      currentPeriodEndMs,
      lastPaymentAmountCents: parseDecimalAmountToCents(lastPayment?.amount?.value),
      lastPaymentCurrency: lastPayment?.amount?.currency_code
        ? normalizeCurrencyCode(lastPayment.amount.currency_code, 'USD')
        : undefined,
      lastPaymentTimeMs: lastPayment?.time ? parseEpochMs(lastPayment.time, fallbackNowMs) : null,
    };
  }

  async getSubscriptionDetails(subscriptionId: string): Promise<PayPalSubscriptionDetails> {
    const cleanId = subscriptionId.trim();
    if (!cleanId) {
      throw new BillingConfigurationError(
        'INVALID_SUBSCRIPTION_ID',
        'PayPal subscription ID is required.',
        400
      );
    }

    const res = await this.paypalRequest<Record<string, any>>(
      'GET',
      `/v1/billing/subscriptions/${encodeURIComponent(cleanId)}`
    );

    if (res.status === 404) {
      throw new BillingConfigurationError(
        'SUBSCRIPTION_NOT_FOUND',
        `PayPal subscription "${cleanId}" was not found in the active PayPal environment.`,
        404
      );
    }

    if (!res.ok || !res.data?.id) {
      throw new BillingConfigurationError(
        'PAYPAL_VERIFICATION_FAILED',
        String(res.data?.message || `Unable to fetch PayPal subscription (${res.status}).`),
        502
      );
    }

    return this.parseSubscriptionResource(res.data);
  }

  async getOrderOrCaptureDetails(rawId: string): Promise<PayPalOrderOrCaptureDetails> {
    const cleanId = rawId.trim();
    if (!cleanId) {
      throw new BillingConfigurationError(
        'INVALID_PAYMENT_ID',
        'PayPal Order ID or Capture/Transaction ID is required.',
        400
      );
    }

    const orderRes = await this.paypalRequest<Record<string, any>>(
      'GET',
      `/v2/checkout/orders/${encodeURIComponent(cleanId)}`
    );

    if (orderRes.ok && orderRes.data?.id) {
      const order = orderRes.data;
      const units = Array.isArray(order.purchase_units)
        ? (order.purchase_units as Array<Record<string, any>>)
        : [];
      const firstUnit = units[0] ?? {};
      const captures = Array.isArray(firstUnit.payments?.captures)
        ? (firstUnit.payments.captures as Array<Record<string, any>>)
        : [];
      const completedCapture =
        captures.find((c) => String(c.status || '').toUpperCase() === 'COMPLETED') ?? captures[0];

      const amountObj = (completedCapture?.amount ?? firstUnit.amount ?? {}) as Record<string, any>;
      const amountCents = parseDecimalAmountToCents(amountObj.value) ?? null;
      const currency = normalizeCurrencyCode(amountObj.currency_code, 'USD');
      const remoteStatus = String(
        completedCapture?.status ?? order.status ?? 'UNKNOWN'
      ).toUpperCase();
      const isCompleted =
        captures.length > 0
          ? String(completedCapture?.status || '').toUpperCase() === 'COMPLETED'
          : String(order.status || '').toUpperCase() === 'COMPLETED';
      const customParsed = parsePayPalCustomId(
        firstUnit.custom_id ?? completedCapture?.custom_id ?? order.custom_id
      );
      const matchedSpec =
        currency === 'USD' && amountCents !== null
          ? resolveHostedButtonSpecByAmountCents(amountCents)
          : null;
      const timeRaw = completedCapture?.create_time ?? order.update_time ?? order.create_time;

      return {
        orderId: String(order.id),
        captureId:
          typeof completedCapture?.id === 'string' && completedCapture.id.trim()
            ? completedCapture.id.trim()
            : null,
        lookupType: 'order',
        remoteStatus,
        isCompleted,
        amountCents,
        currency,
        planId: matchedSpec?.planId,
        cadence: matchedSpec?.cadence,
        hostedButtonId: matchedSpec?.hostedButtonId,
        orgId: customParsed.orgId,
        checkoutSessionId: customParsed.checkoutSessionId,
        providerCustomerId:
          typeof order.payer?.payer_id === 'string' ? order.payer.payer_id : undefined,
        payerEmail:
          typeof order.payer?.email_address === 'string'
            ? order.payer.email_address
            : undefined,
        paidAtMs: parseEpochMs(timeRaw, Date.now()),
      };
    }

    // Fallback to PayPal Captures API (supports PayPal Transaction / Capture IDs)
    const captureRes = await this.paypalRequest<Record<string, any>>(
      'GET',
      `/v2/payments/captures/${encodeURIComponent(cleanId)}`
    );

    if (captureRes.status === 404 || !captureRes.ok || !captureRes.data?.id) {
      throw new BillingConfigurationError(
        captureRes.status === 404 ? 'PAYMENT_NOT_FOUND' : 'PAYPAL_VERIFICATION_FAILED',
        captureRes.status === 404
          ? `PayPal Order/Capture "${cleanId}" was not found in the active PayPal environment.`
          : String(
              captureRes.data?.message ||
                orderRes.data?.message ||
                `Unable to verify PayPal payment (${captureRes.status}).`
            ),
        captureRes.status === 404 ? 404 : 502
      );
    }

    const cap = captureRes.data;
    const capStatus = String(cap.status || 'UNKNOWN').toUpperCase();
    const amountCents = parseDecimalAmountToCents(cap.amount?.value) ?? null;
    const currency = normalizeCurrencyCode(cap.amount?.currency_code, 'USD');
    const customParsed = parsePayPalCustomId(cap.custom_id);
    const matchedSpec =
      currency === 'USD' && amountCents !== null
        ? resolveHostedButtonSpecByAmountCents(amountCents)
        : null;
    const relatedOrderId =
      typeof cap.supplementary_data?.related_ids?.order_id === 'string' &&
      cap.supplementary_data.related_ids.order_id.trim()
        ? cap.supplementary_data.related_ids.order_id.trim()
        : String(cap.id);

    return {
      orderId: relatedOrderId,
      captureId: String(cap.id),
      lookupType: 'capture',
      remoteStatus: capStatus,
      isCompleted: capStatus === 'COMPLETED',
      amountCents,
      currency,
      planId: matchedSpec?.planId,
      cadence: matchedSpec?.cadence,
      hostedButtonId: matchedSpec?.hostedButtonId,
      orgId: customParsed.orgId,
      checkoutSessionId: customParsed.checkoutSessionId,
      paidAtMs: parseEpochMs(cap.create_time ?? cap.update_time, Date.now()),
    };
  }

  async reviseRemoteSubscriptionPlan(params: {
    providerSubscriptionId: string;
    planId: SaasPlanId;
    cadence: BillingCadence;
  }): Promise<PayPalSubscriptionRevisionResult> {
    const newPayPalPlanId = buildPayPalPlanId(params.planId, params.cadence);
    if (!isValidPayPalPlanId(newPayPalPlanId)) {
      throw new BillingConfigurationError(
        'PAYPAL_PLAN_MAPPING_REQUIRED',
        `PayPal Plan ID is not configured for ${params.planId} (${params.cadence}).`,
        400
      );
    }

    const res = await this.paypalRequest<Record<string, any>>(
      'POST',
      `/v1/billing/subscriptions/${encodeURIComponent(params.providerSubscriptionId)}/revise`,
      { plan_id: newPayPalPlanId }
    );

    if (!res.ok) {
      const detail =
        res.data?.details?.[0]?.description ||
        res.data?.message ||
        `PayPal subscription plan revision failed (HTTP ${res.status}).`;
      throw new BillingConfigurationError('PROVIDER_SUBSCRIPTION_UPDATE_FAILED', String(detail), 502);
    }

    const links = Array.isArray(res.data?.links)
      ? (res.data.links as Array<{ rel?: string; href?: string }>)
      : [];
    const approvalUrl =
      links.find((l) => l.rel === 'approve' && typeof l.href === 'string')?.href?.trim() ?? null;

    if (approvalUrl) {
      return {
        approvalRequiredUrl: approvalUrl,
        subscription: null,
      };
    }

    const refreshed = await this.getSubscriptionDetails(params.providerSubscriptionId);
    return {
      approvalRequiredUrl: null,
      subscription: refreshed,
    };
  }

  async cancelRemoteSubscription(params: {
    providerSubscriptionId: string;
    reason?: string;
  }): Promise<void> {
    const token = await this.getAccessToken();
    const baseUrl = getPayPalApiBaseUrl(this.getEnvironment());
    const res = await this.fetchImpl(
      `${baseUrl}/v1/billing/subscriptions/${encodeURIComponent(params.providerSubscriptionId)}/cancel`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          reason: (params.reason || 'Canceled by workspace administrator').slice(0, 128),
        }),
        signal: AbortSignal.timeout(10_000),
      }
    );

    if (!res.ok && res.status !== 204) {
      const errData = (await res.json().catch(() => ({}))) as { message?: string };
      throw new BillingConfigurationError(
        'PROVIDER_CANCEL_FAILED',
        errData.message || `PayPal subscription cancellation failed (HTTP ${res.status}).`,
        502
      );
    }
  }

  async verifyWebhook(
    rawBody: string,
    headers: IncomingHttpHeaders,
    nowMs = Date.now()
  ): Promise<VerifiedBillingWebhookEvent> {
    const webhookId = this.getWebhookId();
    if (isPlaceholderSecret(webhookId)) {
      throw new BillingConfigurationError(
        'WEBHOOK_ID_MISSING',
        'PAYPAL_WEBHOOK_ID is not configured on the server.',
        503
      );
    }

    const transmissionId = getHeaderString(headers, 'paypal-transmission-id').trim();
    const transmissionTime = getHeaderString(headers, 'paypal-transmission-time').trim();
    const transmissionSig = getHeaderString(headers, 'paypal-transmission-sig').trim();
    const certUrl = getHeaderString(headers, 'paypal-cert-url').trim();
    const authAlgo = getHeaderString(headers, 'paypal-auth-algo').trim();

    if (!transmissionId || !transmissionTime || !transmissionSig || !certUrl || !authAlgo) {
      throw new BillingConfigurationError(
        'INVALID_WEBHOOK_SIGNATURE',
        'Missing required PayPal webhook verification headers.',
        401
      );
    }

    if (!isTrustedPayPalCertUrl(certUrl)) {
      throw new BillingConfigurationError(
        'INVALID_WEBHOOK_SIGNATURE',
        'Untrusted PayPal certificate URL in webhook header.',
        401
      );
    }

    const tsMs = parseEpochMs(transmissionTime, 0);
    if (!tsMs || Math.abs(nowMs - tsMs) > 300_000) {
      throw new BillingConfigurationError(
        'INVALID_WEBHOOK_SIGNATURE',
        'PayPal webhook transmission timestamp missing or outside 5-minute replay tolerance.',
        401
      );
    }

    if (!rawBody || !rawBody.trim()) {
      throw new BillingConfigurationError(
        'INVALID_WEBHOOK_PAYLOAD',
        'PayPal webhook request body is empty.',
        400
      );
    }

    let webhookEvent: Record<string, any>;
    try {
      const parsed = JSON.parse(rawBody) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Webhook body must be a JSON object.');
      }
      webhookEvent = parsed as Record<string, any>;
    } catch {
      throw new BillingConfigurationError(
        'INVALID_WEBHOOK_PAYLOAD',
        'Invalid JSON in PayPal webhook body.',
        400
      );
    }

    const providerEventId = typeof webhookEvent.id === 'string' ? webhookEvent.id.trim() : '';
    if (!providerEventId) {
      throw new BillingConfigurationError(
        'INVALID_WEBHOOK_PAYLOAD',
        'PayPal webhook event payload is missing an event id.',
        400
      );
    }

    // Official PayPal REST Webhook Signature Verification
    const verifyRes = await this.paypalRequest<{
      verification_status?: string;
      message?: string;
    }>('POST', '/v1/notifications/verify-webhook-signature', {
      auth_algo: authAlgo,
      cert_url: certUrl,
      transmission_id: transmissionId,
      transmission_sig: transmissionSig,
      transmission_time: transmissionTime,
      webhook_id: webhookId,
      webhook_event: webhookEvent,
    });

    if (!verifyRes.ok) {
      throw new BillingConfigurationError(
        'WEBHOOK_VERIFICATION_UNAVAILABLE',
        verifyRes.data?.message || `PayPal webhook verification API failed (HTTP ${verifyRes.status}).`,
        verifyRes.status === 401 ? 401 : 502
      );
    }

    if (verifyRes.data?.verification_status !== 'SUCCESS') {
      throw new BillingConfigurationError(
        'INVALID_WEBHOOK_SIGNATURE',
        'PayPal verify-webhook-signature returned FAILURE.',
        401
      );
    }

    const rawType = String(webhookEvent.event_type || '').trim();
    const mapType: Record<string, CanonicalBillingEventType> = {
      'CHECKOUT.ORDER.APPROVED': 'subscription.created',
      'CHECKOUT.ORDER.COMPLETED': 'invoice.paid',
      'PAYMENT.CAPTURE.COMPLETED': 'invoice.paid',
      'PAYMENT.CAPTURE.DENIED': 'invoice.payment_failed',
      'PAYMENT.CAPTURE.REFUNDED': 'invoice.refunded',
      'PAYMENT.CAPTURE.REVERSED': 'invoice.refunded',
      'BILLING.SUBSCRIPTION.CREATED': 'subscription.created',
      'BILLING.SUBSCRIPTION.ACTIVATED': 'subscription.activated',
      'BILLING.SUBSCRIPTION.RE-ACTIVATED': 'subscription.activated',
      'BILLING.SUBSCRIPTION.UPDATED': 'subscription.updated',
      'BILLING.SUBSCRIPTION.CANCELLED': 'subscription.canceled',
      'BILLING.SUBSCRIPTION.SUSPENDED': 'subscription.suspended',
      'BILLING.SUBSCRIPTION.EXPIRED': 'subscription.expired',
      'BILLING.SUBSCRIPTION.PAYMENT.FAILED': 'invoice.payment_failed',
      'PAYMENT.SALE.COMPLETED': 'invoice.paid',
      'PAYMENT.SALE.DENIED': 'invoice.payment_failed',
      'PAYMENT.SALE.REFUNDED': 'invoice.refunded',
      'PAYMENT.SALE.REVERSED': 'invoice.refunded',
    };

    let canonicalType = mapType[rawType];
    if (!canonicalType) {
      throw new BillingConfigurationError(
        'UNSUPPORTED_WEBHOOK_EVENT',
        `Unsupported PayPal webhook event_type "${rawType}".`,
        400
      );
    }

    const resource = (webhookEvent.resource ?? {}) as Record<string, any>;
    const firstPurchaseUnit = Array.isArray(resource.purchase_units)
      ? (resource.purchase_units[0] as Record<string, any> | undefined)
      : undefined;
    const customParsed = parsePayPalCustomId(
      resource.custom_id ?? resource.custom ?? firstPurchaseUnit?.custom_id
    );
    const isSaleEvent = rawType.startsWith('PAYMENT.SALE.');
    const isCaptureOrOrderEvent =
      rawType.startsWith('PAYMENT.CAPTURE.') || rawType.startsWith('CHECKOUT.ORDER.');
    const isSubEvent = rawType.startsWith('BILLING.SUBSCRIPTION.');

    const relatedOrderId =
      typeof resource.supplementary_data?.related_ids?.order_id === 'string' &&
      resource.supplementary_data.related_ids.order_id.trim()
        ? resource.supplementary_data.related_ids.order_id.trim()
        : undefined;
    const relatedCaptureId =
      typeof resource.supplementary_data?.related_ids?.capture_id === 'string' &&
      resource.supplementary_data.related_ids.capture_id.trim()
        ? resource.supplementary_data.related_ids.capture_id.trim()
        : undefined;
    const refundUpLinkId = Array.isArray(resource.links)
      ? (resource.links as Array<{ rel?: string; href?: string }>)
          .find((l) => l.rel === 'up' && typeof l.href === 'string')
          ?.href?.split('/')
          .pop()
          ?.trim()
      : undefined;

    const providerSubscriptionId = isSaleEvent
      ? typeof resource.billing_agreement_id === 'string' && resource.billing_agreement_id.trim()
        ? resource.billing_agreement_id.trim()
        : undefined
      : isSubEvent && typeof resource.id === 'string' && resource.id.trim()
        ? resource.id.trim()
        : isCaptureOrOrderEvent
          ? relatedOrderId ||
            (rawType.startsWith('CHECKOUT.ORDER.') &&
            typeof resource.id === 'string' &&
            resource.id.trim()
              ? resource.id.trim()
              : relatedCaptureId || refundUpLinkId)
          : undefined;

    const providerCustomerId =
      typeof resource.subscriber?.payer_id === 'string' && resource.subscriber.payer_id.trim()
        ? resource.subscriber.payer_id.trim()
        : typeof resource.payer?.payer_id === 'string' && resource.payer.payer_id.trim()
          ? resource.payer.payer_id.trim()
          : undefined;

    const orgId = customParsed.orgId;
    if (!orgId && !providerSubscriptionId && !providerCustomerId) {
      throw new BillingConfigurationError(
        'MISSING_TENANT_METADATA',
        'PayPal webhook missing custom_id orgId and subscription/payer references.',
        400
      );
    }

    const billingInfo = (resource.billing_info ?? {}) as Record<string, any>;
    const lastPayment = (billingInfo.last_payment ?? {}) as Record<string, any>;
    const lastFailedPayment = (billingInfo.last_failed_payment ?? {}) as Record<string, any>;
    const saleAmount = (
      resource.amount ??
      firstPurchaseUnit?.amount ??
      (rawType === 'BILLING.SUBSCRIPTION.PAYMENT.FAILED'
        ? lastFailedPayment.amount
        : lastPayment.amount) ??
      {}
    ) as Record<string, any>;

    const amountCents = parseDecimalAmountToCents(saleAmount.total ?? saleAmount.value);
    const refundedAmountCents =
      rawType === 'PAYMENT.SALE.REFUNDED' ||
      rawType === 'PAYMENT.SALE.REVERSED' ||
      rawType === 'PAYMENT.CAPTURE.REFUNDED' ||
      rawType === 'PAYMENT.CAPTURE.REVERSED'
        ? parseDecimalAmountToCents(
            saleAmount.total ?? resource.refund_amount?.value ?? saleAmount.value
          )
        : undefined;
    const currency = normalizeCurrencyCode(
      saleAmount.currency ?? saleAmount.currency_code ?? resource.currency_code,
      'USD'
    );

    const rawPayPalPlanId =
      typeof resource.plan_id === 'string' && resource.plan_id.trim()
        ? resource.plan_id.trim()
        : undefined;
    if (rawPayPalPlanId && isKnownPayPalHostedButtonId(rawPayPalPlanId)) {
      throw new BillingConfigurationError(
        'INVALID_PAYPAL_PLAN_ID',
        `Hosted Button ID (${rawPayPalPlanId}) cannot be treated as a PayPal Subscription Plan ID.`,
        400
      );
    }

    const paypalPlanId = rawPayPalPlanId;
    const mappedPlan = resolvePlanFromPayPalPlanId(paypalPlanId);
    const matchedHostedSpec =
      isCaptureOrOrderEvent && currency === 'USD'
        ? resolveHostedButtonSpecByAmountCents(amountCents)
        : null;
    const planId =
      mappedPlan?.planId ??
      normalizePlanFromMetadata(resource.plan_code) ??
      matchedHostedSpec?.planId;
    const cadence =
      mappedPlan?.cadence ??
      normalizeCadenceFromMetadata(resource.cadence) ??
      matchedHostedSpec?.cadence;

    let remoteStatus: VerifiedBillingWebhookEvent['remoteStatus'];
    if (isSubEvent) {
      const st = String(resource.status || '').trim().toUpperCase();
      if (st === 'APPROVAL_PENDING') remoteStatus = 'approval_pending';
      else if (st === 'APPROVED') remoteStatus = 'approved';
      else if (st === 'ACTIVE') remoteStatus = 'active';
      else if (st === 'SUSPENDED') {
        remoteStatus = 'suspended';
        if (rawType === 'BILLING.SUBSCRIPTION.UPDATED') canonicalType = 'subscription.suspended';
      } else if (st === 'CANCELLED') {
        remoteStatus = 'canceled';
        if (rawType === 'BILLING.SUBSCRIPTION.UPDATED') canonicalType = 'subscription.canceled';
      } else if (st === 'EXPIRED') {
        remoteStatus = 'expired';
        if (rawType === 'BILLING.SUBSCRIPTION.UPDATED') canonicalType = 'subscription.expired';
      }
    }

    let paymentCompleted: boolean | undefined;
    if (canonicalType === 'invoice.paid') {
      const paymentStateRaw = String(resource.state ?? resource.status ?? '')
        .trim()
        .toUpperCase();
      if (paymentStateRaw) {
        paymentCompleted = paymentStateRaw === 'COMPLETED';
      } else {
        paymentCompleted = true;
      }
    }

    const cycleExecutions = Array.isArray(billingInfo.cycle_executions)
      ? (billingInfo.cycle_executions as Array<Record<string, any>>)
      : [];
    const trialCycle = cycleExecutions.find((c) => c.tenure_type === 'TRIAL');
    const inTrial = Boolean(
      trialCycle &&
        Number(trialCycle.cycles_completed ?? 0) > 0 &&
        Number(trialCycle.cycles_remaining ?? 0) >= 0 &&
        !lastPayment?.amount?.value
    );

    const nextBillingRaw = billingInfo.next_billing_time;
    const startTimeRaw = resource.start_time ?? webhookEvent.create_time;

    const providerInvoiceId =
      isSaleEvent || isCaptureOrOrderEvent
        ? typeof resource.sale_id === 'string' && resource.sale_id.trim()
          ? resource.sale_id.trim()
          : (rawType === 'PAYMENT.CAPTURE.REFUNDED' || rawType === 'PAYMENT.CAPTURE.REVERSED') &&
              (relatedCaptureId || refundUpLinkId)
            ? relatedCaptureId || refundUpLinkId
            : typeof resource.id === 'string'
              ? resource.id.trim()
              : undefined
        : undefined;

    return {
      provider: 'paypal',
      providerEventId,
      rawEventType: rawType,
      canonicalType,
      eventTimestampMs: parseEpochMs(webhookEvent.create_time, nowMs),
      orgId,
      planId,
      cadence,
      providerCustomerId,
      providerSubscriptionId,
      providerInvoiceId,
      amountCents,
      refundedAmountCents,
      currency,
      paymentMethodSummary: 'PayPal',
      trialEndsAtMs:
        inTrial && nextBillingRaw ? parseEpochMs(nextBillingRaw, nowMs) : undefined,
      currentPeriodStartMs: startTimeRaw ? parseEpochMs(startTimeRaw, nowMs) : undefined,
      currentPeriodEndMs: nextBillingRaw ? parseEpochMs(nextBillingRaw, nowMs) : undefined,
      cancelAtPeriodEnd: false,
      remoteStatus,
      paymentCompleted,
      paypalPlanId,
      checkoutSessionId: customParsed.checkoutSessionId,
      hostedInvoiceUrl: null,
    };
  }
}

export function sanitizeCapabilitiesForPublic(
  caps: ProviderCapabilitySnapshot
): ProviderCapabilitySnapshot {
  const publicAvailable = Boolean(caps.commercial.purchasingEnabled);
  const publicReason = publicAvailable
    ? 'PayPal checkout is available.'
    : 'Checkout is temporarily unavailable. Please try again later or contact support.';

  return {
    activeProvider: caps.activeProvider,
    providerDisplayName: 'PayPal',
    checkoutArchitecture: caps.checkoutArchitecture,
    configured: publicAvailable,
    clientIdConfigured: caps.clientIdConfigured,
    paypalClientId: publicAvailable ? caps.paypalClientId : null,
    checkoutEnabled: publicAvailable,
    environment: caps.environment,
    readinessState: caps.readinessState,
    readinessLabel: publicAvailable ? 'Checkout available' : 'Checkout unavailable',
    supportedPaymentMethods: publicAvailable ? caps.supportedPaymentMethods : [],
    paypal: {
      enabledInGateway: publicAvailable,
      supportedForCurrency: caps.paypal.supportedForCurrency,
      available: publicAvailable && caps.paypal.supportedForCurrency,
      currency: caps.paypal.currency,
      reason: publicReason,
    },
    hostedButtons: caps.hostedButtons
      ? {
          enabled: Boolean(caps.hostedButtons.enabled && caps.hostedButtons.serverVerificationReady),
          clientIdConfigured: caps.hostedButtons.clientIdConfigured,
          serverVerificationReady: caps.hostedButtons.serverVerificationReady,
          environment: caps.hostedButtons.environment,
          blockedReason: publicAvailable ? null : publicReason,
        }
      : undefined,
    supportsPayPalSdkCheckout: publicAvailable && caps.supportsPayPalSdkCheckout,
    supportsHostedRedirectFallback: publicAvailable && caps.supportsHostedRedirectFallback,
    supportsCustomerPortal: false,
    supportsTrialWithPaymentMethod: caps.supportsTrialWithPaymentMethod,
    trialDays: caps.trialDays,
    companyTrialDays: caps.companyTrialDays,
    companyTrialEnabled: caps.companyTrialEnabled,
    annualDiscountPct: caps.annualDiscountPct,
    defaultTrialMode: caps.defaultTrialMode,
    commercial: {
      checkoutArchitecture: caps.commercial.checkoutArchitecture,
      pricesConfirmed: caps.commercial.pricesConfirmed,
      allRequiredPlanIdsConfigured: caps.commercial.allRequiredPlanIdsConfigured,
      companyTrialApprovedByAdmin: caps.commercial.companyTrialApprovedByAdmin,
      companyTrialDays: caps.commercial.companyTrialDays,
      checkoutEnabled: publicAvailable,
      sandboxTested: caps.commercial.sandboxTested,
      readinessState: caps.commercial.readinessState,
      readinessLabel: publicAvailable ? 'Checkout available' : 'Checkout unavailable',
      planMappings: [],
      purchasingEnabled: publicAvailable,
      purchasingBlockedReason: publicAvailable ? null : publicReason,
    },
    unconfiguredReason: publicAvailable ? undefined : publicReason,
  };
}

export function getBillingConfigFromEnv(): {
  providerId: PaymentProviderId;
  trialDays: number;
  annualDiscountPct: number;
  defaultTrialMode: TrialActivationMode;
  currency: string;
} {
  const companyTrialApproved = process.env.PAYPAL_COMPANY_TRIAL_APPROVED === 'true';
  const rawCompanyTrialDays = Number(process.env.PAYPAL_COMPANY_TRIAL_DAYS);
  const trialDays =
    companyTrialApproved && Number.isFinite(rawCompanyTrialDays) && rawCompanyTrialDays === 7
      ? 7
      : DEFAULT_TRIAL_DAYS;

  const rawDiscount = Number(process.env.BILLING_ANNUAL_DISCOUNT_PCT);
  const annualDiscountPct =
    Number.isFinite(rawDiscount) && rawDiscount >= 0 && rawDiscount <= 50
      ? Math.round(rawDiscount)
      : DEFAULT_ANNUAL_DISCOUNT_PCT;

  const defaultTrialMode: TrialActivationMode = 'payment_method_required';
  const currency = normalizeCurrencyCode(process.env.BILLING_DEFAULT_CURRENCY, 'USD');

  return {
    providerId: 'paypal',
    trialDays,
    annualDiscountPct,
    defaultTrialMode,
    currency,
  };
}
