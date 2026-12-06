import crypto from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import {
  ApiError,
  Environment,
  EventName,
  Paddle,
  Webhooks,
  type CountryCode,
  type Subscription,
  type SubscriptionNotification,
} from '@paddle/paddle-node-sdk';
import {
  DEFAULT_ANNUAL_DISCOUNT_PCT,
  DEFAULT_TRIAL_DAYS,
  computePlanPricing,
  formatCentsAmount,
  isValidPaddlePriceId,
  normalizeCurrencyCode,
  type BillingCadence,
  type BillingTaxPreview,
  type PaddlePriceMappingEntry,
  type PaddleReadinessState,
  type PaymentMethodType,
  type PaymentProviderId,
  type ProviderCapabilitySnapshot,
  type TrialActivationMode,
} from '../../src/lib/billingDomain.ts';
import type { SaasPlanId } from '../../src/lib/sentinelEngine.ts';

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
  paddleTransactionId?: string;
  isSandboxCheckout: boolean;
}

export interface CreatePortalSessionInput {
  orgId: string;
  providerCustomerId?: string | null;
  providerSubscriptionId?: string | null;
  returnUrl: string;
}

export interface ProviderPortalResult {
  portalUrl: string;
  isSandboxPortal: boolean;
}

export type CanonicalBillingEventType =
  | 'checkout.completed'
  | 'subscription.activated'
  | 'subscription.updated'
  | 'subscription.canceled'
  | 'subscription.past_due'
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
  remoteStatus?: 'trialing' | 'active' | 'past_due' | 'canceled' | 'paused';
  checkoutSessionId?: string;
  hostedInvoiceUrl?: string | null;
}

export interface PaddleSubscriptionSyncResult {
  planId?: SaasPlanId;
  cadence?: BillingCadence;
  pendingPlanId?: SaasPlanId | null;
  status: 'trialing' | 'active' | 'past_due' | 'canceled' | 'paused';
  currentPeriodStartMs?: number | null;
  currentPeriodEndMs?: number | null;
  cancelAtPeriodEnd: boolean;
  canceledAtMs?: number | null;
  trialEndsAtMs?: number | null;
}

export interface PaymentProviderAdapter {
  readonly id: PaymentProviderId;
  readonly displayName: string;
  getCapabilities(opts: {
    trialDays: number;
    annualDiscountPct: number;
    defaultTrialMode: TrialActivationMode;
  }): ProviderCapabilitySnapshot;
  createCheckoutSession(input: CreateCheckoutSessionInput): Promise<ProviderCheckoutResult>;
  createPortalSession(input: CreatePortalSessionInput): Promise<ProviderPortalResult>;
  verifyWebhook(
    rawBody: string,
    headers: IncomingHttpHeaders,
    nowMs?: number
  ): Promise<VerifiedBillingWebhookEvent>;
}

const EPHEMERAL_DEV_MOCK_SECRET = crypto.randomBytes(32).toString('hex');

export function resolveMockWebhookSecret(): string {
  if (process.env.NODE_ENV === 'production') {
    throw new BillingConfigurationError(
      'MOCK_DISABLED_IN_PRODUCTION',
      'Mock billing provider is strictly disabled in production.',
      403
    );
  }
  const fromEnv = process.env.SENTINEL_BILLING_MOCK_SECRET?.trim();
  return fromEnv && fromEnv.length >= 16 ? fromEnv : EPHEMERAL_DEV_MOCK_SECRET;
}

function hmacSha256Hex(secret: string, value: string): string {
  return crypto.createHmac('sha256', secret).update(value, 'utf8').digest('hex');
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const cleanA = a.trim().toLowerCase();
  const cleanB = b.trim().toLowerCase();
  if (!cleanA || cleanA.length !== cleanB.length || !/^[0-9a-f]+$/.test(cleanA)) {
    return false;
  }
  const bufA = Buffer.from(cleanA, 'hex');
  const bufB = Buffer.from(cleanB, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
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

function buildPaddlePriceId(planId: SaasPlanId, cadence: BillingCadence): string {
  const key =
    planId === 'STARTER' && cadence === 'monthly'
      ? 'PADDLE_PRICE_STARTER_MONTHLY'
      : planId === 'PROFESSIONAL'
        ? cadence === 'annual'
          ? 'PADDLE_PRICE_PRO_ANNUAL'
          : 'PADDLE_PRICE_PRO_MONTHLY'
        : planId === 'COMPANY' && cadence === 'annual'
          ? 'PADDLE_PRICE_COMPANY_ANNUAL'
          : '';
  return (key ? process.env[key] : '')?.trim() ?? '';
}

function resolvePlanFromPaddlePriceId(
  priceId: string | null | undefined
): { planId: SaasPlanId; cadence: BillingCadence } | null {
  if (!priceId || typeof priceId !== 'string') return null;
  const clean = priceId.trim();
  if (!clean) return null;
  const mapping: Array<[string, SaasPlanId, BillingCadence]> = [
    ['PADDLE_PRICE_STARTER_MONTHLY', 'STARTER', 'monthly'],
    ['PADDLE_PRICE_PRO_MONTHLY', 'PROFESSIONAL', 'monthly'],
    ['PADDLE_PRICE_PRO_ANNUAL', 'PROFESSIONAL', 'annual'],
    ['PADDLE_PRICE_COMPANY_ANNUAL', 'COMPANY', 'annual'],
  ];
  for (const [envKey, planId, cadence] of mapping) {
    if (process.env[envKey]?.trim() === clean) {
      return { planId, cadence };
    }
  }
  return null;
}

function buildStripePriceId(planId: SaasPlanId, cadence: BillingCadence): string {
  const key =
    planId === 'STARTER'
      ? cadence === 'annual'
        ? 'STRIPE_PRICE_STARTER_ANNUAL'
        : 'STRIPE_PRICE_STARTER_MONTHLY'
      : planId === 'PROFESSIONAL'
        ? cadence === 'annual'
          ? 'STRIPE_PRICE_PRO_ANNUAL'
          : 'STRIPE_PRICE_PRO_MONTHLY'
        : planId === 'COMPANY'
          ? cadence === 'annual'
            ? 'STRIPE_PRICE_BUSINESS_ANNUAL'
            : 'STRIPE_PRICE_BUSINESS_MONTHLY'
          : '';
  return (key ? process.env[key] : '')?.trim() ?? '';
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

export function detectPaddleCredentialEnvMismatch(env: 'sandbox' | 'production'): string | null {
  const apiKey = process.env.PADDLE_API_KEY?.trim() ?? '';
  const clientToken = process.env.PADDLE_CLIENT_TOKEN?.trim() ?? '';
  if (env === 'sandbox') {
    if (apiKey.startsWith('pdl_live_') || clientToken.startsWith('live_')) {
      return 'Sandbox mode (PADDLE_ENV=sandbox) cannot use live Paddle credentials (pdl_live_ or live_). Use Sandbox credentials only.';
    }
  } else {
    if (apiKey.startsWith('pdl_sdbx_') || clientToken.startsWith('test_')) {
      return 'Production mode (PADDLE_ENV=production) cannot use Sandbox Paddle credentials (pdl_sdbx_ or test_).';
    }
  }
  return null;
}

export function formatPaddleSdkError(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    const fieldDetails = Array.isArray(err.errors)
      ? err.errors
          .map((item) =>
            item && typeof item.message === 'string'
              ? item.field
                ? `${item.field}: ${item.message}`
                : item.message
              : ''
          )
          .filter(Boolean)
          .slice(0, 3)
          .join('; ')
      : '';
    const codePrefix = err.code ? `[${err.code}] ` : '';
    const baseDetail = err.detail || err.message || fallback;
    return `${codePrefix}${baseDetail}${fieldDetails ? ` (${fieldDetails})` : ''}`.slice(0, 280);
  }
  if (err instanceof BillingConfigurationError) {
    return err.message;
  }
  if (err instanceof Error && err.message.trim()) {
    return err.message.trim().slice(0, 280);
  }
  return fallback;
}

function resolvePaddleEnabledPaymentMethods(opts: {
  configured: boolean;
  isMockProvider: boolean;
  paypalEnabled: boolean;
}): PaymentMethodType[] {
  if (opts.isMockProvider) {
    return ['card', 'visa', 'mastercard', 'amex', 'paypal', 'google_pay', 'apple_pay'];
  }
  if (!opts.configured) return [];

  const rawList = process.env.PADDLE_ENABLED_PAYMENT_METHODS?.trim();
  if (rawList) {
    const out = new Set<PaymentMethodType>();
    for (const token of rawList.split(',').map((s) => s.trim().toLowerCase())) {
      if (token === 'card') {
        out.add('card');
        out.add('visa');
        out.add('mastercard');
        out.add('amex');
      } else if (token === 'paypal' && opts.paypalEnabled) {
        out.add('paypal');
      } else if (
        token === 'visa' ||
        token === 'mastercard' ||
        token === 'amex' ||
        token === 'discover' ||
        token === 'google_pay' ||
        token === 'apple_pay'
      ) {
        out.add(token);
      }
    }
    if (out.size > 0) return Array.from(out);
  }

  const defaults: PaymentMethodType[] = ['card', 'visa', 'mastercard', 'amex'];
  if (opts.paypalEnabled) defaults.push('paypal');
  return defaults;
}

export function resolvePaddleReadiness(opts: {
  isPaddle: boolean;
  configured: boolean;
  isMockProvider: boolean;
  hasClientToken: boolean;
  allRequiredPriceIdsConfigured: boolean;
  env: 'sandbox' | 'production';
}): {
  readinessState: PaddleReadinessState;
  readinessLabel: string;
  liveAccountApproved: boolean;
  liveCheckoutEnabled: boolean;
  sandboxTested: boolean;
} {
  const sandboxTested = process.env.PADDLE_SANDBOX_TESTED === 'true';
  const liveAccountApproved = process.env.PADDLE_LIVE_APPROVED === 'true';
  const liveCheckoutEnabled = process.env.PADDLE_CHECKOUT_ENABLED === 'true';

  if (opts.isMockProvider) {
    return {
      readinessState: 'sandbox_configured',
      readinessLabel: 'Development Mock Simulator (Non-Production)',
      liveAccountApproved: false,
      liveCheckoutEnabled: false,
      sandboxTested: true,
    };
  }

  if (!opts.isPaddle) {
    return {
      readinessState: opts.configured ? 'sandbox_configured' : 'not_configured',
      readinessLabel: opts.configured ? 'Provider configured' : 'Provider not configured',
      liveAccountApproved: false,
      liveCheckoutEnabled: false,
      sandboxTested,
    };
  }

  if (opts.env === 'sandbox') {
    if (!opts.configured) {
      return {
        readinessState: 'not_configured',
        readinessLabel: 'Not configured',
        liveAccountApproved,
        liveCheckoutEnabled: false,
        sandboxTested,
      };
    }
    if (sandboxTested && opts.allRequiredPriceIdsConfigured && opts.hasClientToken) {
      return {
        readinessState: 'sandbox_tested',
        readinessLabel: 'Sandbox tested',
        liveAccountApproved,
        liveCheckoutEnabled: false,
        sandboxTested,
      };
    }
    return {
      readinessState: 'sandbox_configured',
      readinessLabel: 'Sandbox configured',
      liveAccountApproved,
      liveCheckoutEnabled: false,
      sandboxTested,
    };
  }

  // Production environment checks
  if (!opts.configured || !opts.hasClientToken || !opts.allRequiredPriceIdsConfigured) {
    return {
      readinessState: 'live_credentials_missing',
      readinessLabel: 'Live credentials missing',
      liveAccountApproved,
      liveCheckoutEnabled: false,
      sandboxTested,
    };
  }
  if (!liveAccountApproved) {
    return {
      readinessState: 'live_account_awaiting_approval',
      readinessLabel: 'Live account awaiting approval',
      liveAccountApproved: false,
      liveCheckoutEnabled: false,
      sandboxTested,
    };
  }
  if (!liveCheckoutEnabled) {
    return {
      readinessState: 'live_account_approved',
      readinessLabel: 'Live account approved',
      liveAccountApproved: true,
      liveCheckoutEnabled: false,
      sandboxTested,
    };
  }
  return {
    readinessState: 'live_checkout_enabled',
    readinessLabel: 'Live checkout enabled',
    liveAccountApproved: true,
    liveCheckoutEnabled: true,
    sandboxTested,
  };
}

let cachedVerifiedMappings: {
  atMs: number;
  env: 'sandbox' | 'production';
  entries: Map<string, Partial<PaddlePriceMappingEntry>>;
} | null = null;

function buildCapabilityExtras(opts: {
  isPaddle: boolean;
  configured: boolean;
  isMockProvider: boolean;
  env: 'sandbox' | 'production';
}): Pick<
  ProviderCapabilitySnapshot,
  | 'clientTokenConfigured'
  | 'paddleClientToken'
  | 'readinessState'
  | 'readinessLabel'
  | 'paypal'
  | 'supportsInlineOverlayCheckout'
  | 'companyTrialDays'
  | 'companyTrialEnabled'
  | 'commercial'
> {
  const paddleClientTokenRaw = process.env.PADDLE_CLIENT_TOKEN?.trim() ?? '';
  const paddleClientToken = !isPlaceholderSecret(paddleClientTokenRaw) ? paddleClientTokenRaw : null;
  const currency = normalizeCurrencyCode(process.env.BILLING_DEFAULT_CURRENCY, 'USD');
  const paypalEnabled = opts.isMockProvider || process.env.PADDLE_PAYPAL_ENABLED === 'true';

  const companyTrialDaysRaw = Number(process.env.PADDLE_COMPANY_TRIAL_DAYS);
  const companyTrialDays =
    Number.isFinite(companyTrialDaysRaw) && companyTrialDaysRaw > 0
      ? Math.min(30, Math.floor(companyTrialDaysRaw))
      : 0;
  const companyTrialApproved =
    process.env.PADDLE_COMPANY_TRIAL_APPROVED === 'true' && companyTrialDays === 7;

  const rawMappings: Array<{
    planId: SaasPlanId;
    cadence: BillingCadence;
    envVar: string;
    expectedCents: number;
  }> = [
    {
      planId: 'STARTER',
      cadence: 'monthly',
      envVar: 'PADDLE_PRICE_STARTER_MONTHLY',
      expectedCents: 3900,
    },
    {
      planId: 'PROFESSIONAL',
      cadence: 'monthly',
      envVar: 'PADDLE_PRICE_PRO_MONTHLY',
      expectedCents: 12900,
    },
    {
      planId: 'PROFESSIONAL',
      cadence: 'annual',
      envVar: 'PADDLE_PRICE_PRO_ANNUAL',
      expectedCents: 129000,
    },
    {
      planId: 'COMPANY',
      cadence: 'annual',
      envVar: 'PADDLE_PRICE_COMPANY_ANNUAL',
      expectedCents: 360000,
    },
  ];

  const cached =
    cachedVerifiedMappings &&
    cachedVerifiedMappings.env === opts.env &&
    Date.now() - cachedVerifiedMappings.atMs < 300_000
      ? cachedVerifiedMappings.entries
      : null;

  const priceMappings: PaddlePriceMappingEntry[] = rawMappings.map((m) => {
    const rawId = process.env[m.envVar]?.trim() ?? '';
    const validId = isValidPaddlePriceId(rawId);
    const verifiedInfo = cached?.get(m.envVar);
    return {
      planId: m.planId,
      cadence: m.cadence,
      envVar: m.envVar,
      configured: validId,
      priceIdMasked: validId ? `${rawId.slice(0, 8)}...${rawId.slice(-4)}` : null,
      verifiedWithPaddle: Boolean(verifiedInfo?.verifiedWithPaddle),
      paddleUnitAmountCents: verifiedInfo?.paddleUnitAmountCents ?? null,
      paddleCurrency: verifiedInfo?.paddleCurrency ?? null,
      paddleTrialDays: verifiedInfo?.paddleTrialDays ?? null,
      matchesProposedPrice:
        verifiedInfo?.paddleUnitAmountCents != null
          ? verifiedInfo.paddleUnitAmountCents === m.expectedCents &&
            verifiedInfo.paddleCurrency === 'USD'
          : null,
    };
  });

  const allRequiredPriceIdsConfigured = priceMappings.every((m) => m.configured);
  const pricesConfirmedByAdmin = process.env.PADDLE_PRICES_CONFIRMED === 'true';
  const envMismatch = opts.isPaddle ? detectPaddleCredentialEnvMismatch(opts.env) : null;

  const readiness = resolvePaddleReadiness({
    isPaddle: opts.isPaddle,
    configured: opts.configured && !envMismatch,
    isMockProvider: opts.isMockProvider,
    hasClientToken: Boolean(paddleClientToken),
    allRequiredPriceIdsConfigured,
    env: opts.env,
  });

  const purchasingEnabled = opts.isMockProvider
    ? true
    : opts.isPaddle
      ? !envMismatch &&
        (opts.env === 'sandbox'
          ? opts.configured && Boolean(paddleClientToken) && allRequiredPriceIdsConfigured
          : readiness.readinessState === 'live_checkout_enabled' && pricesConfirmedByAdmin)
      : opts.configured;

  let purchasingBlockedReason: string | null = null;
  if (!purchasingEnabled) {
    if (envMismatch) {
      purchasingBlockedReason = envMismatch;
    } else if (!opts.configured) {
      purchasingBlockedReason =
        'Paddle server credentials (PADDLE_API_KEY and PADDLE_WEBHOOK_SECRET) are not configured.';
    } else if (!paddleClientToken) {
      purchasingBlockedReason =
        opts.env === 'production'
          ? 'Live PADDLE_CLIENT_TOKEN is missing for Paddle.js checkout.'
          : 'Sandbox PADDLE_CLIENT_TOKEN (test_...) is missing for Paddle.js overlay checkout.';
    } else if (!allRequiredPriceIdsConfigured) {
      purchasingBlockedReason =
        'Configure all four Paddle Price IDs (PADDLE_PRICE_STARTER_MONTHLY, PADDLE_PRICE_PRO_MONTHLY, PADDLE_PRICE_PRO_ANNUAL, PADDLE_PRICE_COMPANY_ANNUAL).';
    } else if (opts.env === 'production' && !readiness.liveAccountApproved) {
      purchasingBlockedReason =
        'Live Paddle account approval is pending (set PADDLE_LIVE_APPROVED=true once Paddle approves your account).';
    } else if (opts.env === 'production' && (!readiness.liveCheckoutEnabled || !pricesConfirmedByAdmin)) {
      purchasingBlockedReason =
        'Live checkout requires explicit admin enablement (PADDLE_PRICES_CONFIRMED=true and PADDLE_CHECKOUT_ENABLED=true).';
    } else {
      purchasingBlockedReason = 'Checkout is disabled until Paddle configuration checks pass.';
    }
  }

  return {
    clientTokenConfigured: Boolean(paddleClientToken),
    paddleClientToken: opts.isPaddle && !envMismatch ? paddleClientToken : null,
    readinessState: readiness.readinessState,
    readinessLabel: readiness.readinessLabel,
    paypal: {
      enabledInGateway: paypalEnabled,
      supportedForCurrency: currency === 'USD',
      supportedForRegion: true,
      available: paypalEnabled && opts.configured && !envMismatch,
      currency,
      countryCode: null,
      reason: !opts.configured
        ? 'PayPal availability is determined inside Paddle Checkout once Paddle credentials are configured.'
        : envMismatch
          ? envMismatch
          : paypalEnabled
            ? 'PayPal is enabled in Paddle Billing configuration (final eligibility is determined per buyer currency & region in Paddle Checkout).'
            : 'PayPal is not enabled in this gateway configuration.',
    },
    supportsInlineOverlayCheckout: Boolean(
      opts.isPaddle &&
        opts.configured &&
        paddleClientToken &&
        allRequiredPriceIdsConfigured &&
        !envMismatch
    ),
    companyTrialDays,
    companyTrialEnabled: companyTrialApproved,
    commercial: {
      pricesProposed: true,
      pricesConfirmedByAdmin,
      allRequiredPriceIdsConfigured,
      companyTrialApprovedByAdmin: companyTrialApproved,
      companyTrialDays,
      liveAccountApproved: readiness.liveAccountApproved,
      liveCheckoutEnabled: readiness.liveCheckoutEnabled,
      sandboxTested: readiness.sandboxTested,
      readinessState: readiness.readinessState,
      readinessLabel: readiness.readinessLabel,
      confirmedAtMs: null,
      confirmedByEmail: null,
      priceMappings,
      purchasingEnabled,
      purchasingBlockedReason,
    },
  };
}

export class PaddleProviderAdapter implements PaymentProviderAdapter {
  readonly id: PaymentProviderId = 'paddle';
  readonly displayName = 'Paddle Billing';

  constructor(private readonly customClientFactory?: (apiKey: string, env: Environment) => Paddle) {}

  private getEnvironment(): 'sandbox' | 'production' {
    return process.env.PADDLE_ENV === 'production' ? 'production' : 'sandbox';
  }

  private isConfigured(): boolean {
    return (
      !isPlaceholderSecret(process.env.PADDLE_API_KEY) &&
      !isPlaceholderSecret(process.env.PADDLE_WEBHOOK_SECRET)
    );
  }

  private createSdkClient(): Paddle {
    if (isPlaceholderSecret(process.env.PADDLE_API_KEY)) {
      throw new BillingConfigurationError(
        'PROVIDER_NOT_CONFIGURED',
        'Paddle API key is not configured on the server.',
        503
      );
    }
    const envName = this.getEnvironment();
    const mismatch = detectPaddleCredentialEnvMismatch(envName);
    if (mismatch) {
      throw new BillingConfigurationError('CREDENTIAL_ENVIRONMENT_MISMATCH', mismatch, 500);
    }
    const env = envName === 'production' ? Environment.production : Environment.sandbox;
    const apiKey = process.env.PADDLE_API_KEY!.trim();
    if (this.customClientFactory) {
      return this.customClientFactory(apiKey, env);
    }
    return new Paddle(apiKey, { environment: env });
  }

  private mapSubscriptionEntity(subEntity: Subscription): PaddleSubscriptionSyncResult {
    const firstPriceId = subEntity.items?.[0]?.price?.id ?? undefined;
    const custom = (subEntity.customData ?? {}) as Record<string, unknown>;
    const mapped = resolvePlanFromPaddlePriceId(firstPriceId);
    const planId = mapped?.planId ?? normalizePlanFromMetadata(custom.planId);
    const cadence = mapped?.cadence ?? normalizeCadenceFromMetadata(custom.cadence);
    const nowMs = Date.now();
    const period = subEntity.currentBillingPeriod;
    const scheduledAction = subEntity.scheduledChange?.action;
    const status =
      subEntity.status === 'trialing' ||
      subEntity.status === 'active' ||
      subEntity.status === 'past_due' ||
      subEntity.status === 'canceled' ||
      subEntity.status === 'paused'
        ? subEntity.status
        : 'active';

    return {
      planId,
      cadence,
      status,
      currentPeriodStartMs: period?.startsAt ? parseEpochMs(period.startsAt, nowMs) : null,
      currentPeriodEndMs: period?.endsAt ? parseEpochMs(period.endsAt, nowMs) : null,
      cancelAtPeriodEnd: scheduledAction === 'cancel',
      canceledAtMs: subEntity.canceledAt ? parseEpochMs(subEntity.canceledAt, nowMs) : null,
      trialEndsAtMs:
        status === 'trialing' && period?.endsAt ? parseEpochMs(period.endsAt, nowMs) : null,
    };
  }

  getCapabilities(opts: {
    trialDays: number;
    annualDiscountPct: number;
    defaultTrialMode: TrialActivationMode;
  }): ProviderCapabilitySnapshot {
    const configured = this.isConfigured();
    const env = this.getEnvironment();
    const extras = buildCapabilityExtras({ isPaddle: true, configured, isMockProvider: false, env });
    const methods = resolvePaddleEnabledPaymentMethods({
      configured: configured && !detectPaddleCredentialEnvMismatch(env),
      isMockProvider: false,
      paypalEnabled: extras.paypal.enabledInGateway,
    });
    return {
      activeProvider: 'paddle',
      providerDisplayName: this.displayName,
      configured,
      environment: env,
      isMockProvider: false,
      supportedPaymentMethods: methods,
      supportsHostedCheckout: configured && extras.commercial.allRequiredPriceIdsConfigured,
      supportsCustomerPortal: configured && !detectPaddleCredentialEnvMismatch(env),
      supportsTrialWithoutPaymentMethod: false,
      supportsTrialWithPaymentMethod: extras.companyTrialEnabled && configured,
      trialDays: extras.companyTrialEnabled ? extras.companyTrialDays : opts.trialDays,
      annualDiscountPct: opts.annualDiscountPct,
      defaultTrialMode: 'payment_method_required',
      ...extras,
      unconfiguredReason: configured
        ? extras.commercial.purchasingBlockedReason ?? undefined
        : 'Configure PADDLE_API_KEY, PADDLE_WEBHOOK_SECRET, PADDLE_CLIENT_TOKEN, and Paddle Price IDs on the server to enable Paddle checkout.',
    };
  }

  async verifyCatalogPrices(): Promise<PaddlePriceMappingEntry[]> {
    const env = this.getEnvironment();
    const configured = this.isConfigured();
    const mappings = buildCapabilityExtras({
      isPaddle: true,
      configured,
      isMockProvider: false,
      env,
    }).commercial.priceMappings;

    if (!configured || isPlaceholderSecret(process.env.PADDLE_API_KEY)) {
      return mappings;
    }

    const paddle = this.createSdkClient();
    const nextCache = new Map<string, Partial<PaddlePriceMappingEntry>>();

    const updated = await Promise.all(
      mappings.map(async (entry) => {
        const rawId = process.env[entry.envVar]?.trim() ?? '';
        if (!isValidPaddlePriceId(rawId)) return entry;
        try {
          const price = await paddle.prices.get(rawId);
          const cents = Number(price.unitPrice.amount);
          const currency = normalizeCurrencyCode(price.unitPrice.currencyCode, 'USD');
          const trialDays =
            price.trialPeriod?.interval === 'day'
              ? price.trialPeriod.frequency
              : price.trialPeriod?.interval === 'week'
                ? price.trialPeriod.frequency * 7
                : 0;
          const expectedCents =
            entry.planId === 'STARTER'
              ? 3900
              : entry.planId === 'PROFESSIONAL'
                ? entry.cadence === 'annual'
                  ? 129000
                  : 12900
                : 360000;
          const verified: Partial<PaddlePriceMappingEntry> = {
            verifiedWithPaddle: true,
            paddleUnitAmountCents: Number.isFinite(cents) ? cents : null,
            paddleCurrency: currency,
            paddleTrialDays: trialDays,
            verificationError: null,
          };
          nextCache.set(entry.envVar, verified);
          return {
            ...entry,
            ...verified,
            matchesProposedPrice:
              Number.isFinite(cents) && cents === expectedCents && currency === 'USD',
          };
        } catch (err) {
          return {
            ...entry,
            verifiedWithPaddle: false,
            matchesProposedPrice: false,
            verificationError: formatPaddleSdkError(err, 'Price lookup failed'),
          };
        }
      })
    );

    cachedVerifiedMappings = {
      atMs: Date.now(),
      env,
      entries: nextCache,
    };
    return updated;
  }

  async previewPricing(input: {
    planId: SaasPlanId;
    cadence: BillingCadence;
    countryCode?: string | null;
  }): Promise<BillingTaxPreview> {
    const pricing = computePlanPricing(input.planId, input.cadence);
    const baselineCents = pricing.billedAmountCents ?? 0;
    const priceId = buildPaddlePriceId(input.planId, input.cadence);
    const caps = this.getCapabilities({
      trialDays: 0,
      annualDiscountPct: 0,
      defaultTrialMode: 'payment_method_required',
    });

    const cleanCountry =
      typeof input.countryCode === 'string' && /^[A-Z]{2}$/i.test(input.countryCode.trim())
        ? (input.countryCode.trim().toUpperCase() as CountryCode)
        : null;

    if (!this.isConfigured() || !isValidPaddlePriceId(priceId)) {
      return {
        planId: input.planId,
        cadence: input.cadence,
        currency: 'USD',
        countryCode: cleanCountry,
        subtotalCents: baselineCents,
        taxCents: 0,
        totalCents: baselineCents,
        formattedSubtotal: formatCentsAmount(baselineCents, 'USD'),
        formattedTax: formatCentsAmount(0, 'USD'),
        formattedTotal: formatCentsAmount(baselineCents, 'USD'),
        taxRate: null,
        taxSource: 'estimated_pre_tax',
        paypalAvailable: false,
        availablePaymentMethods: caps.supportedPaymentMethods,
        trialPeriodDays: input.planId === 'COMPANY' && caps.companyTrialEnabled ? caps.companyTrialDays : 0,
        note: 'Base USD pricing shown before regional tax calculation. Connect Paddle credentials & Price IDs for live localized tax preview.',
      };
    }

    try {
      const paddle = this.createSdkClient();
      const preview = await paddle.pricingPreview.preview({
        items: [{ priceId, quantity: 1 }],
        address: cleanCountry ? { countryCode: cleanCountry } : undefined,
      });

      const lineItem = preview.details?.lineItems?.[0];
      const currency = normalizeCurrencyCode(preview.currencyCode, 'USD');
      const subtotalCents = Number(lineItem?.totals?.subtotal ?? baselineCents);
      const taxCents = Number(lineItem?.totals?.tax ?? 0);
      const totalCents = Number(lineItem?.totals?.total ?? subtotalCents + taxCents);
      const methods: PaymentMethodType[] = [];
      for (const m of preview.availablePaymentMethods ?? []) {
        if (m === 'card') {
          methods.push('card', 'visa', 'mastercard', 'amex');
        } else if (m === 'paypal' || m === 'apple_pay' || m === 'google_pay') {
          methods.push(m);
        }
      }
      const trialDays =
        lineItem?.price?.trialPeriod?.interval === 'day'
          ? lineItem.price.trialPeriod.frequency
          : input.planId === 'COMPANY' && caps.companyTrialEnabled
            ? caps.companyTrialDays
            : 0;

      return {
        planId: input.planId,
        cadence: input.cadence,
        currency,
        countryCode: cleanCountry ?? (preview.address?.countryCode || null),
        subtotalCents: Number.isFinite(subtotalCents) ? subtotalCents : baselineCents,
        taxCents: Number.isFinite(taxCents) ? taxCents : 0,
        totalCents: Number.isFinite(totalCents) ? totalCents : baselineCents,
        formattedSubtotal:
          lineItem?.formattedTotals?.subtotal || formatCentsAmount(subtotalCents, currency),
        formattedTax: lineItem?.formattedTotals?.tax || formatCentsAmount(taxCents, currency),
        formattedTotal: lineItem?.formattedTotals?.total || formatCentsAmount(totalCents, currency),
        taxRate: lineItem?.taxRate ?? null,
        taxSource: 'paddle_pricing_preview',
        paypalAvailable: (preview.availablePaymentMethods ?? []).includes('paypal'),
        availablePaymentMethods: methods.length > 0 ? methods : caps.supportedPaymentMethods,
        trialPeriodDays: trialDays,
      };
    } catch {
      return {
        planId: input.planId,
        cadence: input.cadence,
        currency: 'USD',
        countryCode: cleanCountry,
        subtotalCents: baselineCents,
        taxCents: 0,
        totalCents: baselineCents,
        formattedSubtotal: formatCentsAmount(baselineCents, 'USD'),
        formattedTax: formatCentsAmount(0, 'USD'),
        formattedTotal: formatCentsAmount(baselineCents, 'USD'),
        taxRate: null,
        taxSource: 'estimated_pre_tax',
        paypalAvailable: caps.paypal.available,
        availablePaymentMethods: caps.supportedPaymentMethods,
        trialPeriodDays: input.planId === 'COMPANY' && caps.companyTrialEnabled ? caps.companyTrialDays : 0,
        note: 'Localized Paddle preview temporarily unavailable; final tax and payment methods are calculated inside Paddle Checkout.',
      };
    }
  }

  async createCheckoutSession(input: CreateCheckoutSessionInput): Promise<ProviderCheckoutResult> {
    if (!this.isConfigured()) {
      throw new BillingConfigurationError(
        'PROVIDER_NOT_CONFIGURED',
        'Paddle Billing is not configured on the server (missing PADDLE_API_KEY or PADDLE_WEBHOOK_SECRET).',
        503
      );
    }
    const caps = this.getCapabilities({
      trialDays: input.trialDays,
      annualDiscountPct: input.annualDiscountPct,
      defaultTrialMode: 'payment_method_required',
    });
    if (!caps.commercial.purchasingEnabled) {
      throw new BillingConfigurationError(
        'CHECKOUT_NOT_ENABLED',
        caps.commercial.purchasingBlockedReason || 'Paddle checkout is not enabled in this environment.',
        503
      );
    }

    const priceId = buildPaddlePriceId(input.planId, input.cadence);
    if (!isValidPaddlePriceId(priceId)) {
      throw new BillingConfigurationError(
        'PROVIDER_PRICE_MISSING',
        `Valid Paddle Price ID is not configured for ${input.planId} (${input.cadence}).`,
        400
      );
    }

    const paddle = this.createSdkClient();
    const env = this.getEnvironment();
    try {
      const tx = await paddle.transactions.create({
        items: [{ priceId, quantity: 1 }],
        customerId: input.providerCustomerId || undefined,
        customData: {
          orgId: input.orgId,
          planId: input.planId,
          cadence: input.cadence,
          checkoutSessionId: input.sessionId,
          customerUid: input.customerUid,
          startWithTrial: input.startWithTrial ? 'true' : 'false',
        },
      });
      if (!tx?.id || !tx.id.startsWith('txn_')) {
        throw new BillingConfigurationError(
          'PROVIDER_CHECKOUT_FAILED',
          'Paddle transaction creation did not return a valid transaction ID (txn_).',
          502
        );
      }
      const checkoutUrl =
        typeof tx.checkout?.url === 'string' && tx.checkout.url.trim() ? tx.checkout.url.trim() : '';
      return {
        checkoutUrl,
        providerSessionId: tx.id,
        paddleTransactionId: tx.id,
        isSandboxCheckout: env === 'sandbox',
      };
    } catch (err) {
      if (err instanceof BillingConfigurationError) throw err;
      throw new BillingConfigurationError(
        'PROVIDER_CHECKOUT_FAILED',
        formatPaddleSdkError(err, 'Paddle transaction creation failed.'),
        502
      );
    }
  }

  async createPortalSession(input: CreatePortalSessionInput): Promise<ProviderPortalResult> {
    if (!this.isConfigured()) {
      throw new BillingConfigurationError(
        'PROVIDER_NOT_CONFIGURED',
        'Paddle Billing portal requires configured PADDLE_API_KEY and customer subscription.',
        503
      );
    }
    if (!input.providerCustomerId) {
      throw new BillingConfigurationError(
        'CUSTOMER_NOT_BOUND',
        'No Paddle customer record is bound to this organization yet.',
        400
      );
    }
    const paddle = this.createSdkClient();
    const env = this.getEnvironment();
    try {
      const subscriptionIds = input.providerSubscriptionId
        ? [input.providerSubscriptionId]
        : undefined;
      const portal = await paddle.customerPortalSessions.create(
        input.providerCustomerId,
        subscriptionIds
      );
      const url = portal.urls?.general?.overview;
      if (!url) {
        throw new BillingConfigurationError(
          'PROVIDER_PORTAL_FAILED',
          'Paddle portal session response did not include an overview URL.',
          502
        );
      }
      return { portalUrl: url, isSandboxPortal: env === 'sandbox' };
    } catch (err) {
      if (err instanceof BillingConfigurationError) throw err;
      throw new BillingConfigurationError(
        'PROVIDER_PORTAL_FAILED',
        formatPaddleSdkError(err, 'Paddle portal session failed.'),
        502
      );
    }
  }

  async getInvoicePdfUrl(transactionId: string): Promise<string> {
    if (!this.isConfigured()) {
      throw new BillingConfigurationError(
        'PROVIDER_NOT_CONFIGURED',
        'Paddle Billing API credentials are not configured on the server.',
        503
      );
    }
    const paddle = this.createSdkClient();
    try {
      const pdf = await paddle.transactions.getInvoicePDF(transactionId, {
        disposition: 'attachment',
      });
      if (!pdf.url) {
        throw new BillingConfigurationError(
          'INVOICE_PDF_UNAVAILABLE',
          'Paddle did not return an invoice PDF URL for this transaction.',
          404
        );
      }
      return pdf.url;
    } catch (err) {
      if (err instanceof BillingConfigurationError) throw err;
      throw new BillingConfigurationError(
        'INVOICE_PDF_FAILED',
        formatPaddleSdkError(err, 'Unable to retrieve Paddle invoice PDF.'),
        502
      );
    }
  }

  async updateRemoteSubscriptionPlan(params: {
    providerSubscriptionId: string;
    planId: SaasPlanId;
    cadence: BillingCadence;
    effectiveAt: 'immediate' | 'period_end';
    orgId: string;
  }): Promise<PaddleSubscriptionSyncResult | null> {
    if (!this.isConfigured()) return null;
    const priceId = buildPaddlePriceId(params.planId, params.cadence);
    if (!isValidPaddlePriceId(priceId)) {
      throw new BillingConfigurationError(
        'PROVIDER_PRICE_MISSING',
        `Paddle Price ID is not configured for ${params.planId} (${params.cadence}).`,
        400
      );
    }
    const paddle = this.createSdkClient();
    try {
      const updated = await paddle.subscriptions.update(params.providerSubscriptionId, {
        items: [{ priceId, quantity: 1 }],
        prorationBillingMode:
          params.effectiveAt === 'immediate' ? 'prorated_immediately' : 'do_not_bill',
        customData: {
          orgId: params.orgId,
          planId: params.planId,
          cadence: params.cadence,
        },
      });
      return this.mapSubscriptionEntity(updated);
    } catch (err) {
      if (err instanceof BillingConfigurationError) throw err;
      throw new BillingConfigurationError(
        'PROVIDER_SUBSCRIPTION_UPDATE_FAILED',
        formatPaddleSdkError(err, 'Paddle subscription update failed.'),
        502
      );
    }
  }

  async cancelRemoteSubscription(params: {
    providerSubscriptionId: string;
    immediate: boolean;
  }): Promise<PaddleSubscriptionSyncResult | null> {
    if (!this.isConfigured()) return null;
    const paddle = this.createSdkClient();
    try {
      const canceled = await paddle.subscriptions.cancel(params.providerSubscriptionId, {
        effectiveFrom: params.immediate ? 'immediately' : 'next_billing_period',
      });
      return this.mapSubscriptionEntity(canceled);
    } catch (err) {
      if (err instanceof BillingConfigurationError) throw err;
      throw new BillingConfigurationError(
        'PROVIDER_CANCEL_FAILED',
        formatPaddleSdkError(err, 'Paddle subscription cancellation failed.'),
        502
      );
    }
  }

  async verifyWebhook(
    rawBody: string,
    headers: IncomingHttpHeaders,
    nowMs?: number
  ): Promise<VerifiedBillingWebhookEvent> {
    const secret = process.env.PADDLE_WEBHOOK_SECRET?.trim();
    if (isPlaceholderSecret(secret)) {
      throw new BillingConfigurationError(
        'WEBHOOK_SECRET_MISSING',
        'PADDLE_WEBHOOK_SECRET is not configured.',
        503
      );
    }
    const sigHeader = getHeaderString(headers, 'paddle-signature');
    if (!sigHeader) {
      throw new BillingConfigurationError(
        'INVALID_WEBHOOK_SIGNATURE',
        'Missing Paddle-Signature header.',
        401
      );
    }

    const parts = new Map<string, string>();
    for (const seg of sigHeader.split(';')) {
      const idx = seg.indexOf('=');
      if (idx > 0) {
        parts.set(seg.slice(0, idx).trim(), seg.slice(idx + 1).trim());
      }
    }
    const ts = parts.get('ts') ?? '';
    const h1 = parts.get('h1') ?? '';
    const tsSec = Number(ts);
    const effectiveNowMs = nowMs ?? Date.now();
    if (!ts || !h1 || !Number.isFinite(tsSec) || Math.abs(effectiveNowMs / 1000 - tsSec) > 300) {
      throw new BillingConfigurationError(
        'INVALID_WEBHOOK_SIGNATURE',
        'Paddle webhook signature timestamp missing or outside replay window.',
        401
      );
    }

    const expected = hmacSha256Hex(secret!, `${ts}:${rawBody}`);
    if (!timingSafeHexEqual(h1, expected)) {
      throw new BillingConfigurationError(
        'INVALID_WEBHOOK_SIGNATURE',
        'Paddle webhook HMAC signature verification failed.',
        401
      );
    }

    let rawParsed: Record<string, any>;
    try {
      rawParsed = JSON.parse(rawBody || '{}') as Record<string, any>;
    } catch {
      throw new BillingConfigurationError(
        'INVALID_WEBHOOK_PAYLOAD',
        'Invalid JSON in Paddle webhook payload.',
        400
      );
    }

    // Use official Paddle SDK webhook unmarshaling when full Paddle schema is present, with resilient fallback
    let eventEntity: {
      eventId?: string;
      eventType?: string;
      occurredAt?: string;
      data?: Record<string, any>;
    };
    try {
      if (nowMs === undefined && Math.abs(Date.now() / 1000 - tsSec) <= 5) {
        eventEntity = (await new Webhooks().unmarshal(
          rawBody,
          secret!,
          sigHeader
        )) as unknown as typeof eventEntity;
      } else {
        eventEntity = Webhooks.fromJson(rawParsed as any) as unknown as typeof eventEntity;
      }
    } catch {
      try {
        eventEntity = Webhooks.fromJson(rawParsed as any) as unknown as typeof eventEntity;
      } catch {
        eventEntity = {
          eventId: rawParsed.event_id,
          eventType: rawParsed.event_type,
          occurredAt: rawParsed.occurred_at,
          data: rawParsed.data,
        };
      }
    }

    const rawType = String(eventEntity.eventType ?? rawParsed.event_type ?? '');
    const mapType: Record<string, CanonicalBillingEventType> = {
      [EventName.SubscriptionCreated]: 'subscription.activated',
      [EventName.SubscriptionTrialing]: 'subscription.activated',
      [EventName.SubscriptionActivated]: 'subscription.activated',
      [EventName.SubscriptionUpdated]: 'subscription.updated',
      [EventName.SubscriptionCanceled]: 'subscription.canceled',
      [EventName.SubscriptionPastDue]: 'subscription.past_due',
      [EventName.TransactionCompleted]: 'invoice.paid',
      [EventName.TransactionPaid]: 'checkout.completed',
      [EventName.TransactionPaymentFailed]: 'invoice.payment_failed',
      [EventName.AdjustmentCreated]: 'invoice.refunded',
      [EventName.AdjustmentUpdated]: 'invoice.refunded',
    };

    let canonicalType = mapType[rawType];
    if (!canonicalType) {
      throw new BillingConfigurationError(
        'UNSUPPORTED_WEBHOOK_EVENT',
        `Unsupported Paddle event_type "${rawType}".`,
        400
      );
    }

    const data = (eventEntity.data ?? rawParsed.data ?? {}) as Record<string, any>;
    const custom = (data?.customData ?? data?.custom_data ?? {}) as Record<string, unknown>;
    const orgId = typeof custom.orgId === 'string' ? custom.orgId.trim() : '';

    const providerCustomerId =
      typeof data?.customerId === 'string'
        ? data.customerId
        : typeof data?.customer_id === 'string'
          ? data.customer_id
          : undefined;
    const providerSubscriptionId =
      typeof data?.subscriptionId === 'string'
        ? data.subscriptionId
        : typeof data?.subscription_id === 'string'
          ? data.subscription_id
          : rawType.startsWith('subscription.') && typeof data?.id === 'string'
            ? data.id
            : undefined;

    if (!orgId && !providerSubscriptionId && !providerCustomerId) {
      throw new BillingConfigurationError(
        'MISSING_TENANT_METADATA',
        'Webhook payload missing custom_data.orgId and subscription/customer references.',
        400
      );
    }

    let remoteStatus: VerifiedBillingWebhookEvent['remoteStatus'];
    if (rawType.startsWith('subscription.')) {
      const subData = data as Partial<SubscriptionNotification>;
      if (
        subData.status === 'trialing' ||
        subData.status === 'active' ||
        subData.status === 'past_due' ||
        subData.status === 'canceled' ||
        subData.status === 'paused'
      ) {
        remoteStatus = subData.status;
      }
      if (rawType === EventName.SubscriptionUpdated) {
        if (subData.status === 'past_due') canonicalType = 'subscription.past_due';
        else if (subData.status === 'canceled') canonicalType = 'subscription.canceled';
        else if (subData.status === 'trialing' || subData.status === 'active') {
          canonicalType = 'subscription.updated';
        }
      }
    }

    // Resolve plan & cadence from custom_data first, falling back to Paddle Price ID mapping
    let planId = normalizePlanFromMetadata(custom.planId);
    let cadence = normalizeCadenceFromMetadata(custom.cadence);
    const firstPriceId: string | undefined =
      data?.items?.[0]?.price?.id ?? data?.items?.[0]?.priceId ?? undefined;
    if ((!planId || !cadence) && firstPriceId) {
      const mapped = resolvePlanFromPaddlePriceId(firstPriceId);
      if (mapped) {
        planId = planId ?? mapped.planId;
        cadence = cadence ?? mapped.cadence;
      }
    }

    const totals = data?.details?.totals ?? data?.totals;
    const rawTotal = totals?.grandTotal ?? totals?.grand_total ?? totals?.total;
    const rawSubtotal = totals?.subtotal;
    const rawTax = totals?.tax;
    const amountCents =
      typeof rawTotal === 'string' || typeof rawTotal === 'number'
        ? Number(rawTotal) || undefined
        : undefined;
    const subtotalCents =
      typeof rawSubtotal === 'string' || typeof rawSubtotal === 'number'
        ? Number(rawSubtotal) || undefined
        : undefined;
    const taxCents =
      typeof rawTax === 'string' || typeof rawTax === 'number'
        ? Number(rawTax) || undefined
        : undefined;

    const methodDetails =
      data?.payments?.[0]?.methodDetails ?? data?.payments?.[0]?.method_details ?? null;
    const paymentMethodType = methodDetails?.type ?? null;
    const cardBrand = methodDetails?.card?.type;
    const cardLast4 = methodDetails?.card?.last4;
    let paymentMethodSummary: string | null = null;
    if (paymentMethodType === 'card' && (cardBrand || cardLast4)) {
      paymentMethodSummary = `${String(cardBrand || 'CARD').toUpperCase()}${cardLast4 ? ` •••• ${cardLast4}` : ''}`;
    } else if (typeof paymentMethodType === 'string' && paymentMethodType.trim()) {
      paymentMethodSummary =
        paymentMethodType === 'paypal' ? 'PayPal' : paymentMethodType;
    }

    const currentPeriod = data?.currentBillingPeriod ?? data?.current_billing_period;
    const isTrialSub =
      rawType === EventName.SubscriptionTrialing ||
      (rawType.startsWith('subscription.') && data?.status === 'trialing');
    const trialEndRaw = isTrialSub
      ? (currentPeriod?.endsAt ?? currentPeriod?.ends_at ?? data?.nextBilledAt ?? data?.next_billed_at)
      : null;

    const scheduledAction = data?.scheduledChange?.action ?? data?.scheduled_change?.action;

    return {
      provider: 'paddle',
      providerEventId: String(
        eventEntity.eventId || rawParsed.event_id || `pad_${crypto.randomBytes(6).toString('hex')}`
      ),
      rawEventType: rawType,
      canonicalType,
      eventTimestampMs: parseEpochMs(eventEntity.occurredAt ?? rawParsed.occurred_at, effectiveNowMs),
      orgId,
      planId,
      cadence,
      providerCustomerId,
      providerSubscriptionId,
      providerInvoiceId:
        rawType.startsWith('transaction.') && typeof data?.id === 'string'
          ? data.id
          : typeof data?.transactionId === 'string'
            ? data.transactionId
            : typeof data?.transaction_id === 'string'
              ? data.transaction_id
              : undefined,
      subtotalCents,
      taxCents,
      amountCents,
      currency: normalizeCurrencyCode(data?.currencyCode ?? data?.currency_code, 'USD'),
      paymentMethodSummary,
      trialEndsAtMs: trialEndRaw ? parseEpochMs(trialEndRaw, effectiveNowMs) : undefined,
      currentPeriodStartMs:
        currentPeriod?.startsAt || currentPeriod?.starts_at
          ? parseEpochMs(currentPeriod.startsAt ?? currentPeriod.starts_at, effectiveNowMs)
          : undefined,
      currentPeriodEndMs:
        currentPeriod?.endsAt || currentPeriod?.ends_at
          ? parseEpochMs(currentPeriod.endsAt ?? currentPeriod.ends_at, effectiveNowMs)
          : undefined,
      cancelAtPeriodEnd: scheduledAction === 'cancel',
      remoteStatus,
      checkoutSessionId:
        typeof custom.checkoutSessionId === 'string' ? custom.checkoutSessionId : undefined,
      hostedInvoiceUrl: null,
    };
  }
}

export class StripeProviderAdapter implements PaymentProviderAdapter {
  readonly id: PaymentProviderId = 'stripe';
  readonly displayName = 'Stripe Billing';

  private isConfigured(): boolean {
    return (
      !isPlaceholderSecret(process.env.STRIPE_SECRET_KEY) &&
      !isPlaceholderSecret(process.env.STRIPE_WEBHOOK_SECRET)
    );
  }

  getCapabilities(opts: {
    trialDays: number;
    annualDiscountPct: number;
    defaultTrialMode: TrialActivationMode;
  }): ProviderCapabilitySnapshot {
    const configured = this.isConfigured();
    const key = process.env.STRIPE_SECRET_KEY?.trim() ?? '';
    const env = key.startsWith('sk_live_') ? 'production' : 'sandbox';
    const methods: PaymentMethodType[] = configured
      ? ['card', 'visa', 'mastercard', 'amex', 'google_pay', 'apple_pay']
      : [];
    return {
      activeProvider: 'stripe',
      providerDisplayName: this.displayName,
      configured,
      environment: env,
      isMockProvider: false,
      supportedPaymentMethods: methods,
      supportsHostedCheckout: configured,
      supportsCustomerPortal: configured,
      supportsTrialWithoutPaymentMethod: true,
      supportsTrialWithPaymentMethod: configured,
      trialDays: opts.trialDays,
      annualDiscountPct: opts.annualDiscountPct,
      defaultTrialMode: opts.defaultTrialMode,
      ...buildCapabilityExtras({ isPaddle: false, configured, isMockProvider: false, env }),
      unconfiguredReason: configured
        ? undefined
        : 'Configure STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, and plan price IDs on the server to enable hosted Stripe Checkout.',
    };
  }

  async createCheckoutSession(input: CreateCheckoutSessionInput): Promise<ProviderCheckoutResult> {
    if (!this.isConfigured()) {
      throw new BillingConfigurationError(
        'PROVIDER_NOT_CONFIGURED',
        'Stripe is not configured on the server (missing STRIPE_SECRET_KEY or STRIPE_WEBHOOK_SECRET).',
        503
      );
    }
    const priceId = buildStripePriceId(input.planId, input.cadence);
    if (!priceId) {
      throw new BillingConfigurationError(
        'PROVIDER_PRICE_MISSING',
        `Stripe price ID is not configured for ${input.planId} (${input.cadence}).`,
        400
      );
    }

    const params = new URLSearchParams();
    params.set('mode', 'subscription');
    params.set('success_url', input.successUrl);
    params.set('cancel_url', input.cancelUrl);
    params.set('customer_email', input.customerEmail);
    params.set('client_reference_id', input.orgId);
    params.set('line_items[0][price]', priceId);
    params.set('line_items[0][quantity]', '1');
    params.set('metadata[orgId]', input.orgId);
    params.set('metadata[planId]', input.planId);
    params.set('metadata[cadence]', input.cadence);
    params.set('metadata[checkoutSessionId]', input.sessionId);
    params.set('subscription_data[metadata][orgId]', input.orgId);
    params.set('subscription_data[metadata][planId]', input.planId);
    params.set('subscription_data[metadata][cadence]', input.cadence);
    if (input.startWithTrial && input.trialDays > 0) {
      params.set('subscription_data[trial_period_days]', String(input.trialDays));
    }

    const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY!.trim()}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await res.json().catch(() => ({}))) as {
      id?: string;
      url?: string;
      error?: { message?: string };
    };
    if (!res.ok || !json.url) {
      throw new BillingConfigurationError(
        'PROVIDER_CHECKOUT_FAILED',
        json.error?.message || `Stripe Checkout session failed (HTTP ${res.status}).`,
        502
      );
    }
    return {
      checkoutUrl: json.url,
      providerSessionId: json.id,
      isSandboxCheckout: false,
    };
  }

  async createPortalSession(input: CreatePortalSessionInput): Promise<ProviderPortalResult> {
    if (!this.isConfigured()) {
      throw new BillingConfigurationError(
        'PROVIDER_NOT_CONFIGURED',
        'Stripe Billing Portal requires configured STRIPE_SECRET_KEY.',
        503
      );
    }
    if (!input.providerCustomerId) {
      throw new BillingConfigurationError(
        'CUSTOMER_NOT_BOUND',
        'No Stripe customer ID is bound to this organization yet.',
        400
      );
    }
    const params = new URLSearchParams();
    params.set('customer', input.providerCustomerId);
    params.set('return_url', input.returnUrl);

    const res = await fetch('https://api.stripe.com/v1/billing_portal/sessions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY!.trim()}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await res.json().catch(() => ({}))) as {
      url?: string;
      error?: { message?: string };
    };
    if (!res.ok || !json.url) {
      throw new BillingConfigurationError(
        'PROVIDER_PORTAL_FAILED',
        json.error?.message || `Stripe portal creation failed (HTTP ${res.status}).`,
        502
      );
    }
    return { portalUrl: json.url, isSandboxPortal: false };
  }

  async verifyWebhook(
    rawBody: string,
    headers: IncomingHttpHeaders,
    nowMs = Date.now()
  ): Promise<VerifiedBillingWebhookEvent> {
    const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
    if (isPlaceholderSecret(secret)) {
      throw new BillingConfigurationError(
        'WEBHOOK_SECRET_MISSING',
        'STRIPE_WEBHOOK_SECRET is not configured.',
        503
      );
    }
    const sigHeader = getHeaderString(headers, 'stripe-signature');
    if (!sigHeader) {
      throw new BillingConfigurationError(
        'INVALID_WEBHOOK_SIGNATURE',
        'Missing Stripe-Signature header.',
        401
      );
    }
    let timestampStr = '';
    const v1Sigs: string[] = [];
    for (const part of sigHeader.split(',')) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k === 't') timestampStr = v;
      if (k === 'v1') v1Sigs.push(v);
    }
    const tsSec = Number(timestampStr);
    if (!timestampStr || v1Sigs.length === 0 || !Number.isFinite(tsSec) || Math.abs(nowMs / 1000 - tsSec) > 300) {
      throw new BillingConfigurationError(
        'INVALID_WEBHOOK_SIGNATURE',
        'Stripe signature timestamp missing or outside replay tolerance.',
        401
      );
    }
    const expected = hmacSha256Hex(secret!, `${timestampStr}.${rawBody}`);
    if (!v1Sigs.some((sig) => timingSafeHexEqual(sig, expected))) {
      throw new BillingConfigurationError(
        'INVALID_WEBHOOK_SIGNATURE',
        'Stripe webhook HMAC signature verification failed.',
        401
      );
    }

    const evt = JSON.parse(rawBody || '{}') as {
      id?: string;
      type?: string;
      created?: number;
      data?: { object?: Record<string, any> };
    };
    const rawType = String(evt.type || '');
    const mapType: Record<string, CanonicalBillingEventType> = {
      'checkout.session.completed': 'checkout.completed',
      'invoice.paid': 'invoice.paid',
      'invoice.payment_succeeded': 'invoice.paid',
      'invoice.payment_failed': 'invoice.payment_failed',
      'customer.subscription.created': 'subscription.activated',
      'customer.subscription.updated': 'subscription.updated',
      'customer.subscription.deleted': 'subscription.canceled',
      'charge.refunded': 'invoice.refunded',
    };
    const canonicalType = mapType[rawType];
    if (!canonicalType) {
      throw new BillingConfigurationError(
        'UNSUPPORTED_WEBHOOK_EVENT',
        `Unsupported Stripe webhook event "${rawType}".`,
        400
      );
    }

    const obj = evt.data?.object ?? {};
    const metadata = (obj.metadata ?? obj.subscription_details?.metadata ?? {}) as Record<string, unknown>;
    const orgId =
      typeof metadata.orgId === 'string'
        ? metadata.orgId.trim()
        : typeof obj.client_reference_id === 'string'
          ? obj.client_reference_id.trim()
          : '';
    if (!orgId) {
      throw new BillingConfigurationError(
        'MISSING_TENANT_METADATA',
        'Stripe event missing metadata.orgId.',
        400
      );
    }

    return {
      provider: 'stripe',
      providerEventId: String(evt.id || `str_${crypto.randomBytes(6).toString('hex')}`),
      rawEventType: rawType,
      canonicalType,
      eventTimestampMs: parseEpochMs(evt.created, nowMs),
      orgId,
      planId: normalizePlanFromMetadata(metadata.planId),
      cadence: normalizeCadenceFromMetadata(metadata.cadence),
      providerCustomerId: typeof obj.customer === 'string' ? obj.customer : undefined,
      providerSubscriptionId:
        typeof obj.subscription === 'string'
          ? obj.subscription
          : rawType.startsWith('customer.subscription.') && typeof obj.id === 'string'
            ? obj.id
            : undefined,
      providerInvoiceId:
        rawType.startsWith('invoice.') && typeof obj.id === 'string'
          ? obj.id
          : typeof obj.invoice === 'string'
            ? obj.invoice
            : undefined,
      amountCents:
        typeof obj.amount_paid === 'number'
          ? obj.amount_paid
          : typeof obj.amount_total === 'number'
            ? obj.amount_total
            : typeof obj.amount === 'number'
              ? obj.amount
              : undefined,
      refundedAmountCents:
        typeof obj.amount_refunded === 'number' ? obj.amount_refunded : undefined,
      currency: normalizeCurrencyCode(obj.currency, 'USD'),
      currentPeriodStartMs: obj.current_period_start
        ? parseEpochMs(obj.current_period_start, nowMs)
        : undefined,
      currentPeriodEndMs: obj.current_period_end
        ? parseEpochMs(obj.current_period_end, nowMs)
        : undefined,
      trialEndsAtMs: obj.trial_end ? parseEpochMs(obj.trial_end, nowMs) : undefined,
      cancelAtPeriodEnd: Boolean(obj.cancel_at_period_end),
      checkoutSessionId:
        typeof metadata.checkoutSessionId === 'string' ? metadata.checkoutSessionId : undefined,
      hostedInvoiceUrl: typeof obj.hosted_invoice_url === 'string' ? obj.hosted_invoice_url : null,
    };
  }
}

export class PayPalProviderAdapter implements PaymentProviderAdapter {
  readonly id: PaymentProviderId = 'paypal';
  readonly displayName = 'PayPal Subscriptions';

  private isConfigured(): boolean {
    return (
      !isPlaceholderSecret(process.env.PAYPAL_CLIENT_ID) &&
      !isPlaceholderSecret(process.env.PAYPAL_CLIENT_SECRET) &&
      !isPlaceholderSecret(process.env.PAYPAL_WEBHOOK_SECRET)
    );
  }

  getCapabilities(opts: {
    trialDays: number;
    annualDiscountPct: number;
    defaultTrialMode: TrialActivationMode;
  }): ProviderCapabilitySnapshot {
    const configured = this.isConfigured();
    const env = process.env.PAYPAL_ENV === 'production' ? 'production' : 'sandbox';
    return {
      activeProvider: 'paypal',
      providerDisplayName: this.displayName,
      configured,
      environment: env,
      isMockProvider: false,
      supportedPaymentMethods: configured ? ['paypal', 'card', 'visa', 'mastercard'] : [],
      supportsHostedCheckout: configured,
      supportsCustomerPortal: false,
      supportsTrialWithoutPaymentMethod: true,
      supportsTrialWithPaymentMethod: configured,
      trialDays: opts.trialDays,
      annualDiscountPct: opts.annualDiscountPct,
      defaultTrialMode: opts.defaultTrialMode,
      ...buildCapabilityExtras({ isPaddle: false, configured, isMockProvider: false, env }),
      unconfiguredReason: configured
        ? undefined
        : 'Configure PAYPAL_CLIENT_ID, PAYPAL_CLIENT_SECRET, and PAYPAL_WEBHOOK_SECRET on the server to enable PayPal subscriptions.',
    };
  }

  async createCheckoutSession(): Promise<ProviderCheckoutResult> {
    if (!this.isConfigured()) {
      throw new BillingConfigurationError(
        'PROVIDER_NOT_CONFIGURED',
        'PayPal Subscriptions is not configured on the server.',
        503
      );
    }
    throw new BillingConfigurationError(
      'PAYPAL_PLAN_MAPPING_REQUIRED',
      'Configure PayPal billing plan IDs (PAYPAL_PLAN_*) before creating live PayPal subscription links.',
      400
    );
  }

  async createPortalSession(): Promise<ProviderPortalResult> {
    throw new BillingConfigurationError(
      'PORTAL_UNSUPPORTED',
      'PayPal subscription management occurs directly inside the PayPal account dashboard.',
      400
    );
  }

  async verifyWebhook(
    rawBody: string,
    headers: IncomingHttpHeaders,
    nowMs = Date.now()
  ): Promise<VerifiedBillingWebhookEvent> {
    const secret = process.env.PAYPAL_WEBHOOK_SECRET?.trim();
    if (isPlaceholderSecret(secret)) {
      throw new BillingConfigurationError(
        'WEBHOOK_SECRET_MISSING',
        'PAYPAL_WEBHOOK_SECRET is not configured.',
        503
      );
    }
    const sigHeader = getHeaderString(headers, 'x-paypal-transmission-sig');
    const tsHeader = getHeaderString(headers, 'x-paypal-transmission-time');
    if (!sigHeader || !tsHeader) {
      throw new BillingConfigurationError(
        'INVALID_WEBHOOK_SIGNATURE',
        'Missing PayPal webhook signature headers.',
        401
      );
    }
    const tsMs = parseEpochMs(tsHeader, 0);
    if (!tsMs || Math.abs(nowMs - tsMs) > 300_000) {
      throw new BillingConfigurationError(
        'INVALID_WEBHOOK_SIGNATURE',
        'PayPal webhook timestamp missing or outside replay window.',
        401
      );
    }
    const expected = hmacSha256Hex(secret!, `${tsHeader}|${rawBody}`);
    if (!timingSafeHexEqual(sigHeader, expected)) {
      throw new BillingConfigurationError(
        'INVALID_WEBHOOK_SIGNATURE',
        'PayPal webhook signature verification failed.',
        401
      );
    }

    const evt = JSON.parse(rawBody || '{}') as {
      id?: string;
      event_type?: string;
      create_time?: string;
      resource?: Record<string, any>;
    };
    const rawType = String(evt.event_type || '');
    const mapType: Record<string, CanonicalBillingEventType> = {
      'BILLING.SUBSCRIPTION.ACTIVATED': 'subscription.activated',
      'BILLING.SUBSCRIPTION.UPDATED': 'subscription.updated',
      'BILLING.SUBSCRIPTION.CANCELLED': 'subscription.canceled',
      'PAYMENT.SALE.COMPLETED': 'invoice.paid',
      'PAYMENT.SALE.DENIED': 'invoice.payment_failed',
      'PAYMENT.SALE.REFUNDED': 'invoice.refunded',
    };
    const canonicalType = mapType[rawType];
    if (!canonicalType) {
      throw new BillingConfigurationError(
        'UNSUPPORTED_WEBHOOK_EVENT',
        `Unsupported PayPal event_type "${rawType}".`,
        400
      );
    }
    const resource = evt.resource ?? {};
    const custom = (resource.custom_data ?? {}) as Record<string, unknown>;
    const orgId = typeof custom.orgId === 'string' ? custom.orgId.trim() : '';
    if (!orgId) {
      throw new BillingConfigurationError(
        'MISSING_TENANT_METADATA',
        'PayPal event missing resource.custom_data.orgId.',
        400
      );
    }
    return {
      provider: 'paypal',
      providerEventId: String(evt.id || `pp_${crypto.randomBytes(6).toString('hex')}`),
      rawEventType: rawType,
      canonicalType,
      eventTimestampMs: parseEpochMs(evt.create_time, nowMs),
      orgId,
      planId: normalizePlanFromMetadata(custom.planId),
      cadence: normalizeCadenceFromMetadata(custom.cadence),
      providerSubscriptionId: typeof resource.id === 'string' ? resource.id : undefined,
      checkoutSessionId:
        typeof custom.checkoutSessionId === 'string' ? custom.checkoutSessionId : undefined,
    };
  }
}

export class MockSandboxProviderAdapter implements PaymentProviderAdapter {
  readonly id: PaymentProviderId = 'mock';
  readonly displayName = 'Sandbox Payment Simulator (Dev/Test Only)';

  private assertNotProduction(): void {
    if (process.env.NODE_ENV === 'production') {
      throw new BillingConfigurationError(
        'MOCK_DISABLED_IN_PRODUCTION',
        'Mock billing provider is strictly blocked when NODE_ENV=production.',
        403
      );
    }
  }

  getCapabilities(opts: {
    trialDays: number;
    annualDiscountPct: number;
    defaultTrialMode: TrialActivationMode;
  }): ProviderCapabilitySnapshot {
    if (process.env.NODE_ENV === 'production') {
      return {
        activeProvider: 'paddle',
        providerDisplayName: 'Paddle Billing',
        configured: false,
        environment: 'production',
        isMockProvider: false,
        supportedPaymentMethods: [],
        supportsHostedCheckout: false,
        supportsCustomerPortal: false,
        supportsTrialWithoutPaymentMethod: true,
        supportsTrialWithPaymentMethod: false,
        trialDays: opts.trialDays,
        annualDiscountPct: opts.annualDiscountPct,
        defaultTrialMode: opts.defaultTrialMode,
        ...buildCapabilityExtras({ isPaddle: true, configured: false, isMockProvider: false, env: 'production' }),
        unconfiguredReason: 'Mock billing is blocked in production.',
      };
    }

    return {
      activeProvider: 'mock',
      providerDisplayName: this.displayName,
      configured: true,
      environment: 'sandbox',
      isMockProvider: true,
      supportedPaymentMethods: ['card', 'visa', 'mastercard', 'amex', 'paypal', 'google_pay', 'apple_pay'],
      supportsHostedCheckout: true,
      supportsCustomerPortal: true,
      supportsTrialWithoutPaymentMethod: true,
      supportsTrialWithPaymentMethod: true,
      trialDays: opts.trialDays,
      annualDiscountPct: opts.annualDiscountPct,
      defaultTrialMode: opts.defaultTrialMode,
      ...buildCapabilityExtras({ isPaddle: false, configured: true, isMockProvider: true, env: 'sandbox' }),
    };
  }

  async createCheckoutSession(input: CreateCheckoutSessionInput): Promise<ProviderCheckoutResult> {
    this.assertNotProduction();
    const pricing = computePlanPricing(input.planId, input.cadence);
    if (pricing.isCustom || pricing.billedAmountCents === null) {
      throw new BillingConfigurationError(
        'CUSTOM_PLAN_REQUIRES_SALES',
        'Enterprise custom agreements require procurement invoicing rather than self-serve checkout.',
        400
      );
    }
    const separator = input.successUrl.includes('?') ? '&' : '?';
    return {
      checkoutUrl: `${input.successUrl}${separator}sandboxCheckout=${encodeURIComponent(input.sessionId)}`,
      providerSessionId: `mock_cs_${input.sessionId}`,
      isSandboxCheckout: true,
    };
  }

  async createPortalSession(input: CreatePortalSessionInput): Promise<ProviderPortalResult> {
    this.assertNotProduction();
    return {
      portalUrl: input.returnUrl,
      isSandboxPortal: true,
    };
  }

  signWebhookPayload(rawBody: string, timestampMs = Date.now()): string {
    this.assertNotProduction();
    const secret = resolveMockWebhookSecret();
    const sig = hmacSha256Hex(secret, `${timestampMs}.${rawBody}`);
    return `t=${timestampMs},v1=${sig}`;
  }

  async verifyWebhook(
    rawBody: string,
    headers: IncomingHttpHeaders,
    nowMs = Date.now()
  ): Promise<VerifiedBillingWebhookEvent> {
    this.assertNotProduction();
    const secret = resolveMockWebhookSecret();
    const sigHeader = getHeaderString(headers, 'x-sentinel-mock-signature');
    if (!sigHeader) {
      throw new BillingConfigurationError(
        'INVALID_WEBHOOK_SIGNATURE',
        'Missing X-Sentinel-Mock-Signature header.',
        401
      );
    }

    let tsStr = '';
    let v1 = '';
    for (const part of sigHeader.split(',')) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k === 't') tsStr = v;
      if (k === 'v1') v1 = v;
    }
    const tsMs = Number(tsStr);
    if (!tsStr || !v1 || !Number.isFinite(tsMs) || Math.abs(nowMs - tsMs) > 300_000) {
      throw new BillingConfigurationError(
        'INVALID_WEBHOOK_SIGNATURE',
        'Sandbox webhook signature timestamp missing or expired.',
        401
      );
    }

    const expected = hmacSha256Hex(secret, `${tsStr}.${rawBody}`);
    if (!timingSafeHexEqual(v1, expected)) {
      throw new BillingConfigurationError(
        'INVALID_WEBHOOK_SIGNATURE',
        'Sandbox webhook HMAC signature verification failed.',
        401
      );
    }

    const evt = JSON.parse(rawBody || '{}') as {
      id?: string;
      type?: CanonicalBillingEventType;
      eventTimestampMs?: number;
      orgId?: string;
      planId?: string;
      cadence?: BillingCadence;
      providerCustomerId?: string;
      providerSubscriptionId?: string;
      providerInvoiceId?: string;
      amountCents?: number;
      refundedAmountCents?: number;
      currency?: string;
      trialEndsAtMs?: number | null;
      currentPeriodStartMs?: number | null;
      currentPeriodEndMs?: number | null;
      cancelAtPeriodEnd?: boolean;
      checkoutSessionId?: string;
    };

    const allowed = new Set<CanonicalBillingEventType>([
      'checkout.completed',
      'subscription.activated',
      'subscription.updated',
      'subscription.canceled',
      'subscription.past_due',
      'invoice.paid',
      'invoice.payment_failed',
      'invoice.refunded',
    ]);
    if (!evt.type || !allowed.has(evt.type)) {
      throw new BillingConfigurationError(
        'UNSUPPORTED_WEBHOOK_EVENT',
        `Unsupported billing webhook event type "${String(evt.type || '')}".`,
        400
      );
    }
    const orgId = typeof evt.orgId === 'string' ? evt.orgId.trim() : '';
    if (!orgId) {
      throw new BillingConfigurationError(
        'MISSING_TENANT_METADATA',
        'Webhook payload missing orgId.',
        400
      );
    }

    return {
      provider: 'mock',
      providerEventId: String(evt.id || `mevt_${crypto.randomBytes(6).toString('hex')}`),
      rawEventType: evt.type,
      canonicalType: evt.type,
      eventTimestampMs: parseEpochMs(evt.eventTimestampMs, nowMs),
      orgId,
      planId: normalizePlanFromMetadata(evt.planId),
      cadence: normalizeCadenceFromMetadata(evt.cadence),
      providerCustomerId: evt.providerCustomerId,
      providerSubscriptionId: evt.providerSubscriptionId,
      providerInvoiceId: evt.providerInvoiceId,
      amountCents: evt.amountCents,
      refundedAmountCents: evt.refundedAmountCents,
      currency: normalizeCurrencyCode(evt.currency, 'USD'),
      trialEndsAtMs: evt.trialEndsAtMs,
      currentPeriodStartMs: evt.currentPeriodStartMs,
      currentPeriodEndMs: evt.currentPeriodEndMs,
      cancelAtPeriodEnd: evt.cancelAtPeriodEnd,
      checkoutSessionId: evt.checkoutSessionId,
      hostedInvoiceUrl: null,
    };
  }
}

export function getBillingConfigFromEnv(): {
  providerId: PaymentProviderId;
  trialDays: number;
  annualDiscountPct: number;
  defaultTrialMode: TrialActivationMode;
  currency: string;
} {
  const isProd = process.env.NODE_ENV === 'production';
  const rawProvider = process.env.BILLING_PROVIDER?.trim().toLowerCase();

  let providerId: PaymentProviderId;
  if (rawProvider === 'paddle' || rawProvider === 'stripe' || rawProvider === 'paypal') {
    providerId = rawProvider;
  } else if (rawProvider === 'mock') {
    providerId = isProd ? 'paddle' : 'mock';
  } else {
    // Primary billing platform is official Paddle Billing in both sandbox & production
    providerId = 'paddle';
  }

  const companyTrialApproved = process.env.PADDLE_COMPANY_TRIAL_APPROVED === 'true';
  const rawCompanyTrialDays = Number(process.env.PADDLE_COMPANY_TRIAL_DAYS);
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
    providerId,
    trialDays,
    annualDiscountPct,
    defaultTrialMode,
    currency,
  };
}

export function getProviderAdapter(providerId: PaymentProviderId): PaymentProviderAdapter {
  switch (providerId) {
    case 'paddle':
      return new PaddleProviderAdapter();
    case 'stripe':
      return new StripeProviderAdapter();
    case 'paypal':
      return new PayPalProviderAdapter();
    case 'mock':
      if (process.env.NODE_ENV === 'production') {
        throw new BillingConfigurationError(
          'MOCK_DISABLED_IN_PRODUCTION',
          'Mock billing provider is strictly disabled in production.',
          403
        );
      }
      return new MockSandboxProviderAdapter();
  }
}
