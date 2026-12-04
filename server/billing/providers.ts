import crypto from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import {
  DEFAULT_ANNUAL_DISCOUNT_PCT,
  DEFAULT_TRIAL_DAYS,
  computePlanPricing,
  type BillingCadence,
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
  isSandboxCheckout: boolean;
}

export interface CreatePortalSessionInput {
  orgId: string;
  providerCustomerId?: string | null;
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
  amountCents?: number;
  refundedAmountCents?: number;
  currency?: string;
  trialEndsAtMs?: number | null;
  currentPeriodStartMs?: number | null;
  currentPeriodEndMs?: number | null;
  cancelAtPeriodEnd?: boolean;
  checkoutSessionId?: string;
  hostedInvoiceUrl?: string | null;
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
  if (upper === 'STARTER' || upper === 'PROFESSIONAL' || upper === 'BUSINESS' || upper === 'ENTERPRISE') {
    return upper;
  }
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
    planId === 'STARTER'
      ? cadence === 'annual'
        ? 'PADDLE_PRICE_STARTER_ANNUAL'
        : 'PADDLE_PRICE_STARTER_MONTHLY'
      : planId === 'PROFESSIONAL'
        ? cadence === 'annual'
          ? 'PADDLE_PRICE_PRO_ANNUAL'
          : 'PADDLE_PRICE_PRO_MONTHLY'
        : planId === 'BUSINESS'
          ? cadence === 'annual'
            ? 'PADDLE_PRICE_BUSINESS_ANNUAL'
            : 'PADDLE_PRICE_BUSINESS_MONTHLY'
          : '';
  return (key ? process.env[key] : '')?.trim() ?? '';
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
        : planId === 'BUSINESS'
          ? cadence === 'annual'
            ? 'STRIPE_PRICE_BUSINESS_ANNUAL'
            : 'STRIPE_PRICE_BUSINESS_MONTHLY'
          : '';
  return (key ? process.env[key] : '')?.trim() ?? '';
}

function isPlaceholderSecret(val: string | undefined): boolean {
  if (!val) return true;
  const trimmed = val.trim();
  return trimmed.length < 8 || trimmed.startsWith('MY_');
}

export class PaddleProviderAdapter implements PaymentProviderAdapter {
  readonly id: PaymentProviderId = 'paddle';
  readonly displayName = 'Paddle Billing';

  private isConfigured(): boolean {
    return (
      !isPlaceholderSecret(process.env.PADDLE_API_KEY) &&
      !isPlaceholderSecret(process.env.PADDLE_WEBHOOK_SECRET)
    );
  }

  getCapabilities(opts: {
    trialDays: number;
    annualDiscountPct: number;
    defaultTrialMode: TrialActivationMode;
  }): ProviderCapabilitySnapshot {
    const configured = this.isConfigured();
    const env = process.env.PADDLE_ENV === 'production' ? 'production' : 'sandbox';
    const methods: PaymentMethodType[] = configured
      ? ['card', 'visa', 'mastercard', 'paypal', 'google_pay', 'apple_pay']
      : [];
    return {
      activeProvider: 'paddle',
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
      unconfiguredReason: configured
        ? undefined
        : 'Configure PADDLE_API_KEY, PADDLE_WEBHOOK_SECRET, and plan price IDs on the server to enable hosted Paddle checkout.',
    };
  }

  async createCheckoutSession(input: CreateCheckoutSessionInput): Promise<ProviderCheckoutResult> {
    if (!this.isConfigured()) {
      throw new BillingConfigurationError(
        'PROVIDER_NOT_CONFIGURED',
        'Paddle Billing is not configured on the server (missing PADDLE_API_KEY or PADDLE_WEBHOOK_SECRET).',
        503
      );
    }
    const priceId = buildPaddlePriceId(input.planId, input.cadence);
    if (!priceId) {
      throw new BillingConfigurationError(
        'PROVIDER_PRICE_MISSING',
        `Paddle price ID is not configured for ${input.planId} (${input.cadence}).`,
        400
      );
    }

    const baseUrl =
      process.env.PADDLE_ENV === 'production'
        ? 'https://api.paddle.com'
        : 'https://sandbox-api.paddle.com';
    const res = await fetch(`${baseUrl}/transactions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.PADDLE_API_KEY!.trim()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        items: [{ price_id: priceId, quantity: 1 }],
        custom_data: {
          orgId: input.orgId,
          planId: input.planId,
          cadence: input.cadence,
          checkoutSessionId: input.sessionId,
          customerUid: input.customerUid,
        },
        checkout: {
          url: input.successUrl,
        },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await res.json().catch(() => ({}))) as {
      data?: { id?: string; checkout?: { url?: string } };
      error?: { detail?: string };
    };
    if (!res.ok || !json.data?.checkout?.url) {
      throw new BillingConfigurationError(
        'PROVIDER_CHECKOUT_FAILED',
        json.error?.detail || `Paddle transaction creation failed (HTTP ${res.status}).`,
        502
      );
    }
    return {
      checkoutUrl: json.data.checkout.url,
      providerSessionId: json.data.id,
      isSandboxCheckout: false,
    };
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
    const baseUrl =
      process.env.PADDLE_ENV === 'production'
        ? 'https://api.paddle.com'
        : 'https://sandbox-api.paddle.com';
    const res = await fetch(
      `${baseUrl}/customers/${encodeURIComponent(input.providerCustomerId)}/portal-sessions`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.PADDLE_API_KEY!.trim()}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(10_000),
      }
    );
    const json = (await res.json().catch(() => ({}))) as {
      data?: { urls?: { general?: { overview?: string } } };
      error?: { detail?: string };
    };
    const url = json.data?.urls?.general?.overview;
    if (!res.ok || !url) {
      throw new BillingConfigurationError(
        'PROVIDER_PORTAL_FAILED',
        json.error?.detail || `Paddle portal session failed (HTTP ${res.status}).`,
        502
      );
    }
    return { portalUrl: url, isSandboxPortal: false };
  }

  async verifyWebhook(
    rawBody: string,
    headers: IncomingHttpHeaders,
    nowMs = Date.now()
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
    if (!ts || !h1 || !Number.isFinite(tsSec) || Math.abs(nowMs / 1000 - tsSec) > 300) {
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

    const payload = JSON.parse(rawBody || '{}') as {
      event_id?: string;
      event_type?: string;
      occurred_at?: string;
      data?: Record<string, any>;
    };
    const rawType = String(payload.event_type || '');
    const mapType: Record<string, CanonicalBillingEventType> = {
      'subscription.activated': 'subscription.activated',
      'subscription.updated': 'subscription.updated',
      'subscription.canceled': 'subscription.canceled',
      'subscription.past_due': 'subscription.past_due',
      'transaction.completed': 'invoice.paid',
      'transaction.payment_failed': 'invoice.payment_failed',
      'adjustment.created': 'invoice.refunded',
    };
    const canonicalType = mapType[rawType];
    if (!canonicalType) {
      throw new BillingConfigurationError(
        'UNSUPPORTED_WEBHOOK_EVENT',
        `Unsupported Paddle event_type "${rawType}".`,
        400
      );
    }

    const data = payload.data ?? {};
    const custom = (data.custom_data ?? {}) as Record<string, unknown>;
    const orgId = typeof custom.orgId === 'string' ? custom.orgId.trim() : '';
    if (!orgId) {
      throw new BillingConfigurationError(
        'MISSING_TENANT_METADATA',
        'Webhook payload missing custom_data.orgId.',
        400
      );
    }

    return {
      provider: 'paddle',
      providerEventId: String(payload.event_id || `pad_${crypto.randomBytes(6).toString('hex')}`),
      rawEventType: rawType,
      canonicalType,
      eventTimestampMs: parseEpochMs(payload.occurred_at, nowMs),
      orgId,
      planId: normalizePlanFromMetadata(custom.planId),
      cadence: normalizeCadenceFromMetadata(custom.cadence),
      providerCustomerId: typeof data.customer_id === 'string' ? data.customer_id : undefined,
      providerSubscriptionId:
        typeof data.subscription_id === 'string'
          ? data.subscription_id
          : rawType.startsWith('subscription.') && typeof data.id === 'string'
            ? data.id
            : undefined,
      providerInvoiceId:
        rawType.startsWith('transaction.') && typeof data.id === 'string' ? data.id : undefined,
      amountCents:
        typeof data.details?.totals?.total === 'string'
          ? Number(data.details.totals.total) || undefined
          : undefined,
      currency:
        typeof data.currency_code === 'string' ? data.currency_code.toUpperCase() : 'USD',
      currentPeriodStartMs: data.current_billing_period?.starts_at
        ? parseEpochMs(data.current_billing_period.starts_at, nowMs)
        : undefined,
      currentPeriodEndMs: data.current_billing_period?.ends_at
        ? parseEpochMs(data.current_billing_period.ends_at, nowMs)
        : undefined,
      cancelAtPeriodEnd: data.scheduled_change?.action === 'cancel',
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
      currency: typeof obj.currency === 'string' ? obj.currency.toUpperCase() : 'USD',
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
        unconfiguredReason: 'Mock billing is blocked in production.',
      };
    }

    return {
      activeProvider: 'mock',
      providerDisplayName: this.displayName,
      configured: true,
      environment: 'sandbox',
      isMockProvider: true,
      supportedPaymentMethods: ['card', 'visa', 'mastercard', 'paypal', 'google_pay', 'apple_pay'],
      supportsHostedCheckout: true,
      supportsCustomerPortal: true,
      supportsTrialWithoutPaymentMethod: true,
      supportsTrialWithPaymentMethod: true,
      trialDays: opts.trialDays,
      annualDiscountPct: opts.annualDiscountPct,
      defaultTrialMode: opts.defaultTrialMode,
    };
  }

  async createCheckoutSession(input: CreateCheckoutSessionInput): Promise<ProviderCheckoutResult> {
    this.assertNotProduction();
    const pricing = computePlanPricing(input.planId, input.cadence, input.annualDiscountPct);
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
      currency: evt.currency || 'USD',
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
    if (isProd) {
      // Production strictly rejects mock billing regardless of explicit override
      providerId = 'paddle';
    } else {
      providerId = 'mock';
    }
  } else {
    if (isProd) {
      providerId = 'paddle';
    } else {
      const hasPaddle = !isPlaceholderSecret(process.env.PADDLE_API_KEY);
      const hasStripe = !isPlaceholderSecret(process.env.STRIPE_SECRET_KEY);
      const hasPayPal = !isPlaceholderSecret(process.env.PAYPAL_CLIENT_ID);
      providerId = hasPaddle ? 'paddle' : hasStripe ? 'stripe' : hasPayPal ? 'paypal' : 'mock';
    }
  }

  const rawTrialDays = Number(process.env.BILLING_TRIAL_DAYS);
  const trialDays =
    Number.isFinite(rawTrialDays) && rawTrialDays >= 1 && rawTrialDays <= 30
      ? Math.floor(rawTrialDays)
      : DEFAULT_TRIAL_DAYS;

  const rawDiscount = Number(process.env.BILLING_ANNUAL_DISCOUNT_PCT);
  const annualDiscountPct =
    Number.isFinite(rawDiscount) && rawDiscount >= 0 && rawDiscount <= 50
      ? Math.round(rawDiscount)
      : DEFAULT_ANNUAL_DISCOUNT_PCT;

  const defaultTrialMode: TrialActivationMode =
    process.env.BILLING_TRIAL_MODE === 'payment_method_required'
      ? 'payment_method_required'
      : 'no_payment_method';

  const currency = (process.env.BILLING_DEFAULT_CURRENCY || 'USD').trim().toUpperCase().slice(0, 8);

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
