import crypto from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import {
  DEFAULT_ANNUAL_DISCOUNT_PCT,
  DEFAULT_TRIAL_DAYS,
  computePlanPricing,
  formatCentsAmount,
  isValidPayPalClientId,
  isValidPayPalPlanId,
  normalizeCurrencyCode,
  type BillingCadence,
  type BillingTaxPreview,
  type PayPalPlanMappingEntry,
  type PayPalReadinessState,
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
  remoteStatus?: 'trialing' | 'active' | 'past_due' | 'suspended' | 'canceled' | 'expired';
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

export function resolvePayPalEnvironment(): 'sandbox' | 'production' {
  const raw =
    process.env.PAYPAL_ENVIRONMENT?.trim().toLowerCase() ||
    process.env.PAYPAL_ENV?.trim().toLowerCase();
  return raw === 'production' || raw === 'live' ? 'production' : 'sandbox';
}

export function getPayPalApiBaseUrl(env: 'sandbox' | 'production'): string {
  return env === 'production'
    ? 'https://api-m.paypal.com'
    : 'https://api-m.sandbox.paypal.com';
}

export function buildPayPalPlanId(planId: SaasPlanId, cadence: BillingCadence): string {
  const key =
    planId === 'STARTER' && cadence === 'monthly'
      ? 'PAYPAL_PLAN_STARTER_MONTHLY'
      : planId === 'PROFESSIONAL'
        ? cadence === 'annual'
          ? 'PAYPAL_PLAN_PRO_ANNUAL'
          : 'PAYPAL_PLAN_PRO_MONTHLY'
        : planId === 'COMPANY' && cadence === 'annual'
          ? 'PAYPAL_PLAN_COMPANY_ANNUAL'
          : '';
  return (key ? process.env[key] : '')?.trim() ?? '';
}

export function resolvePlanFromPayPalPlanId(
  paypalPlanId: string | null | undefined
): { planId: SaasPlanId; cadence: BillingCadence } | null {
  if (!paypalPlanId || typeof paypalPlanId !== 'string') return null;
  const clean = paypalPlanId.trim();
  if (!clean) return null;
  const mapping: Array<[string, SaasPlanId, BillingCadence]> = [
    ['PAYPAL_PLAN_STARTER_MONTHLY', 'STARTER', 'monthly'],
    ['PAYPAL_PLAN_PRO_MONTHLY', 'PROFESSIONAL', 'monthly'],
    ['PAYPAL_PLAN_PRO_ANNUAL', 'PROFESSIONAL', 'annual'],
    ['PAYPAL_PLAN_COMPANY_ANNUAL', 'COMPANY', 'annual'],
  ];
  for (const [envKey, planId, cadence] of mapping) {
    if (process.env[envKey]?.trim() === clean) {
      return { planId, cadence };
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
    return process.env.PAYPAL_CLIENT_ID?.trim() ?? '';
  }

  private getClientSecret(): string {
    return process.env.PAYPAL_CLIENT_SECRET?.trim() ?? '';
  }

  private getWebhookId(): string {
    return process.env.PAYPAL_WEBHOOK_ID?.trim() ?? '';
  }

  private isCheckoutFlagEnabled(): boolean {
    return process.env.PAYPAL_CHECKOUT_ENABLED === 'true';
  }

  getCapabilities(opts: {
    trialDays: number;
    annualDiscountPct: number;
    defaultTrialMode: TrialActivationMode;
  }): ProviderCapabilitySnapshot {
    const env = this.getEnvironment();
    const rawClientId = this.getClientId();
    const clientIdConfigured = isValidPayPalClientId(rawClientId);
    const clientSecretConfigured = !isPlaceholderSecret(this.getClientSecret());
    const webhookIdConfigured = !isPlaceholderSecret(this.getWebhookId());
    const configured = clientIdConfigured && clientSecretConfigured && webhookIdConfigured;
    const checkoutEnabled = this.isCheckoutFlagEnabled();
    const sandboxTested = process.env.PAYPAL_SANDBOX_TESTED === 'true';
    const currency = normalizeCurrencyCode(process.env.BILLING_DEFAULT_CURRENCY, 'USD');

    const companyTrialDaysRaw = Number(process.env.PAYPAL_COMPANY_TRIAL_DAYS);
    const companyTrialDays =
      Number.isFinite(companyTrialDaysRaw) && companyTrialDaysRaw > 0
        ? Math.min(30, Math.floor(companyTrialDaysRaw))
        : 0;
    const companyTrialApproved =
      process.env.PAYPAL_COMPANY_TRIAL_APPROVED === 'true' && companyTrialDays === 7;

    const rawMappings: Array<{
      planId: SaasPlanId;
      cadence: BillingCadence;
      envVar: string;
      expectedCents: number;
    }> = [
      {
        planId: 'STARTER',
        cadence: 'monthly',
        envVar: 'PAYPAL_PLAN_STARTER_MONTHLY',
        expectedCents: 3900,
      },
      {
        planId: 'PROFESSIONAL',
        cadence: 'monthly',
        envVar: 'PAYPAL_PLAN_PRO_MONTHLY',
        expectedCents: 12900,
      },
      {
        planId: 'PROFESSIONAL',
        cadence: 'annual',
        envVar: 'PAYPAL_PLAN_PRO_ANNUAL',
        expectedCents: 129000,
      },
      {
        planId: 'COMPANY',
        cadence: 'annual',
        envVar: 'PAYPAL_PLAN_COMPANY_ANNUAL',
        expectedCents: 360000,
      },
    ];

    const cached =
      cachedVerifiedPlans &&
      cachedVerifiedPlans.env === env &&
      Date.now() - cachedVerifiedPlans.atMs < 300_000
        ? cachedVerifiedPlans.entries
        : null;

    const planMappings: PayPalPlanMappingEntry[] = rawMappings.map((m) => {
      const rawId = process.env[m.envVar]?.trim() ?? '';
      const validId = isValidPayPalPlanId(rawId);
      const verifiedInfo = cached?.get(m.envVar);
      return {
        planId: m.planId,
        cadence: m.cadence,
        envVar: m.envVar,
        configured: validId,
        planIdMasked: validId ? `${rawId.slice(0, 6)}...${rawId.slice(-4)}` : null,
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
        verificationError: verifiedInfo?.verificationError ?? null,
      };
    });

    const allRequiredPlanIdsConfigured = planMappings.every((m) => m.configured);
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
      configured && allRequiredPlanIdsConfigured && checkoutEnabled;

    const missingParts: string[] = [];
    if (!clientIdConfigured) missingParts.push('PAYPAL_CLIENT_ID');
    if (!clientSecretConfigured) missingParts.push('PAYPAL_CLIENT_SECRET');
    if (!webhookIdConfigured) missingParts.push('PAYPAL_WEBHOOK_ID');
    if (!allRequiredPlanIdsConfigured) {
      missingParts.push(
        'PayPal Plan IDs (PAYPAL_PLAN_STARTER_MONTHLY, PAYPAL_PLAN_PRO_MONTHLY, PAYPAL_PLAN_PRO_ANNUAL, PAYPAL_PLAN_COMPANY_ANNUAL)'
      );
    }

    let purchasingBlockedReason: string | null = null;
    if (!purchasingEnabled) {
      if (missingParts.length > 0) {
        purchasingBlockedReason = `PayPal Subscriptions configuration incomplete. Missing: ${missingParts.join(', ')}.`;
      } else if (!checkoutEnabled) {
        purchasingBlockedReason =
          'PayPal Checkout is currently disabled (set PAYPAL_CHECKOUT_ENABLED=true once plan IDs and webhooks are verified).';
      }
    }

    const methods: PaymentMethodType[] = configured
      ? ['paypal', 'card', 'visa', 'mastercard', 'amex']
      : [];

    return {
      activeProvider: 'paypal',
      providerDisplayName: this.displayName,
      configured,
      clientIdConfigured,
      paypalClientId: clientIdConfigured ? rawClientId : null,
      clientSecretConfigured,
      webhookIdConfigured,
      checkoutEnabled,
      environment: env,
      readinessState: readiness.readinessState,
      readinessLabel: readiness.readinessLabel,
      supportedPaymentMethods: methods,
      paypal: {
        enabledInGateway: purchasingEnabled,
        supportedForCurrency: currency === 'USD',
        available: purchasingEnabled && currency === 'USD',
        currency,
        reason: purchasingBlockedReason
          ? purchasingBlockedReason
          : 'PayPal Business Subscriptions Checkout is enabled.',
      },
      supportsPayPalSdkCheckout: purchasingEnabled,
      supportsHostedRedirectFallback: purchasingEnabled,
      supportsCustomerPortal: false,
      supportsTrialWithPaymentMethod: companyTrialApproved && purchasingEnabled,
      trialDays: companyTrialApproved ? companyTrialDays : opts.trialDays,
      companyTrialDays,
      companyTrialEnabled: companyTrialApproved,
      annualDiscountPct: opts.annualDiscountPct,
      defaultTrialMode: 'payment_method_required',
      commercial: {
        pricesConfirmed: allRequiredPlanIdsConfigured,
        allRequiredPlanIdsConfigured,
        companyTrialApprovedByAdmin: companyTrialApproved,
        companyTrialDays,
        checkoutEnabled,
        sandboxTested,
        readinessState: readiness.readinessState,
        readinessLabel: readiness.readinessLabel,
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
      throw new BillingConfigurationError(
        'CREDENTIAL_ENVIRONMENT_MISMATCH',
        `PayPal OAuth rejected credentials for PAYPAL_ENVIRONMENT=${env} (${data.error_description || 'invalid_client'}). Ensure Client ID, Secret, and Sandbox/Production setting match.`,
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
    method: 'GET' | 'POST',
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

  async verifyCatalogPlans(): Promise<PayPalPlanMappingEntry[]> {
    const env = this.getEnvironment();
    const caps = this.getCapabilities({
      trialDays: 0,
      annualDiscountPct: 0,
      defaultTrialMode: 'payment_method_required',
    });
    const mappings = caps.commercial.planMappings;

    if (!caps.clientIdConfigured || !caps.clientSecretConfigured) {
      return mappings;
    }

    const nextCache = new Map<string, Partial<PayPalPlanMappingEntry>>();

    const updated = await Promise.all(
      mappings.map(async (entry) => {
        const rawId = process.env[entry.envVar]?.trim() ?? '';
        if (!isValidPayPalPlanId(rawId)) return entry;
        try {
          const res = await this.paypalRequest<{
            id?: string;
            status?: string;
            billing_cycles?: Array<{
              tenure_type?: string;
              frequency?: { interval_unit?: string; interval_count?: number };
              pricing_scheme?: {
                fixed_price?: { value?: string; currency_code?: string };
              };
            }>;
            message?: string;
            name?: string;
          }>('GET', `/v1/billing/plans/${encodeURIComponent(rawId)}`);

          if (!res.ok || !res.data?.id) {
            const errMsg = res.data?.message || res.data?.name || `HTTP ${res.status}`;
            const failInfo: Partial<PayPalPlanMappingEntry> = {
              verifiedWithPayPal: false,
              verificationError: errMsg,
            };
            nextCache.set(entry.envVar, failInfo);
            return {
              ...entry,
              ...failInfo,
              matchesProposedPrice: false,
            };
          }

          const cycles = res.data.billing_cycles ?? [];
          const regularCycle =
            cycles.find((c) => c.tenure_type === 'REGULAR') ?? cycles[cycles.length - 1];
          const trialCycle = cycles.find((c) => c.tenure_type === 'TRIAL');

          const amountCents = parseDecimalAmountToCents(
            regularCycle?.pricing_scheme?.fixed_price?.value
          );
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

          const expectedCents =
            entry.planId === 'STARTER'
              ? 3900
              : entry.planId === 'PROFESSIONAL'
                ? entry.cadence === 'annual'
                  ? 129000
                  : 12900
                : 360000;
          const expectedInterval = entry.cadence === 'annual' ? 'YEAR' : 'MONTH';
          const planStatus = res.data.status || 'UNKNOWN';

          const verified: Partial<PayPalPlanMappingEntry> = {
            verifiedWithPayPal: true,
            paypalAmountCents: amountCents ?? null,
            paypalCurrency: currency,
            paypalInterval,
            paypalTrialDays: trialDays,
            paypalPlanStatus: planStatus,
            verificationError: null,
          };
          nextCache.set(entry.envVar, verified);

          return {
            ...entry,
            ...verified,
            matchesProposedPrice:
              planStatus === 'ACTIVE' &&
              amountCents === expectedCents &&
              currency === 'USD' &&
              paypalInterval === expectedInterval,
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'PayPal plan verification failed';
          const failInfo: Partial<PayPalPlanMappingEntry> = {
            verifiedWithPayPal: false,
            verificationError: msg,
          };
          nextCache.set(entry.envVar, failInfo);
          return {
            ...entry,
            ...failInfo,
            matchesProposedPrice: false,
          };
        }
      })
    );

    cachedVerifiedPlans = {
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

    let webhookEvent: Record<string, any>;
    try {
      webhookEvent = JSON.parse(rawBody || '{}') as Record<string, any>;
    } catch {
      throw new BillingConfigurationError(
        'INVALID_WEBHOOK_PAYLOAD',
        'Invalid JSON in PayPal webhook body.',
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

    const rawType = String(webhookEvent.event_type || '');
    const mapType: Record<string, CanonicalBillingEventType> = {
      'BILLING.SUBSCRIPTION.CREATED': 'subscription.created',
      'BILLING.SUBSCRIPTION.ACTIVATED': 'subscription.activated',
      'BILLING.SUBSCRIPTION.UPDATED': 'subscription.updated',
      'BILLING.SUBSCRIPTION.CANCELLED': 'subscription.canceled',
      'BILLING.SUBSCRIPTION.SUSPENDED': 'subscription.suspended',
      'BILLING.SUBSCRIPTION.EXPIRED': 'subscription.expired',
      'PAYMENT.SALE.COMPLETED': 'invoice.paid',
      'PAYMENT.SALE.DENIED': 'invoice.payment_failed',
      'PAYMENT.SALE.REFUNDED': 'invoice.refunded',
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
    const customParsed = parsePayPalCustomId(resource.custom_id ?? resource.custom);
    const isSaleEvent = rawType.startsWith('PAYMENT.SALE.');
    const isSubEvent = rawType.startsWith('BILLING.SUBSCRIPTION.');

    const providerSubscriptionId = isSaleEvent
      ? typeof resource.billing_agreement_id === 'string'
        ? resource.billing_agreement_id.trim()
        : undefined
      : isSubEvent && typeof resource.id === 'string'
        ? resource.id.trim()
        : undefined;

    const providerCustomerId =
      typeof resource.subscriber?.payer_id === 'string'
        ? resource.subscriber.payer_id.trim()
        : undefined;

    const orgId = customParsed.orgId;
    if (!orgId && !providerSubscriptionId && !providerCustomerId) {
      throw new BillingConfigurationError(
        'MISSING_TENANT_METADATA',
        'PayPal webhook missing custom_id orgId and subscription/payer references.',
        400
      );
    }

    const paypalPlanId = typeof resource.plan_id === 'string' ? resource.plan_id.trim() : undefined;
    const mappedPlan = resolvePlanFromPayPalPlanId(paypalPlanId);
    const planId = mappedPlan?.planId ?? normalizePlanFromMetadata(resource.plan_code);
    const cadence = mappedPlan?.cadence ?? normalizeCadenceFromMetadata(resource.cadence);

    const billingInfo = (resource.billing_info ?? {}) as Record<string, any>;
    const lastPayment = (billingInfo.last_payment ?? {}) as Record<string, any>;
    const saleAmount = (resource.amount ?? lastPayment.amount ?? {}) as Record<string, any>;

    const amountCents = parseDecimalAmountToCents(saleAmount.total ?? saleAmount.value);
    const refundedAmountCents =
      rawType === 'PAYMENT.SALE.REFUNDED'
        ? parseDecimalAmountToCents(
            saleAmount.total ?? resource.refund_amount?.value ?? saleAmount.value
          )
        : undefined;
    const currency = normalizeCurrencyCode(
      saleAmount.currency ?? saleAmount.currency_code ?? resource.currency_code,
      'USD'
    );

    let remoteStatus: VerifiedBillingWebhookEvent['remoteStatus'];
    if (isSubEvent) {
      const st = String(resource.status || '').toUpperCase();
      if (st === 'ACTIVE') remoteStatus = 'active';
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

    const providerInvoiceId = isSaleEvent
      ? typeof resource.sale_id === 'string' && resource.sale_id.trim()
        ? resource.sale_id.trim()
        : typeof resource.id === 'string'
          ? resource.id.trim()
          : undefined
      : undefined;

    return {
      provider: 'paypal',
      providerEventId: String(
        webhookEvent.id || `pp_evt_${crypto.randomBytes(6).toString('hex')}`
      ),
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
      checkoutSessionId: customParsed.checkoutSessionId,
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
