import { normalizeSaasPlanId, type SaasPlanId } from './sentinelEngine';

export type PaymentProviderId = 'paypal';
export type BillingCadence = 'monthly' | 'annual';
export type SubscriptionStatus =
  | 'none'
  | 'trialing'
  | 'active'
  | 'past_due'
  | 'suspended'
  | 'canceled'
  | 'expired';

export type TrialActivationMode = 'no_payment_method' | 'payment_method_required';

export type PaymentMethodType =
  | 'paypal'
  | 'card'
  | 'visa'
  | 'mastercard'
  | 'amex'
  | 'discover';

export interface BillingPlanSpec {
  id: SaasPlanId;
  name: string;
  tagline: string;
  audience: string;
  monthlyPriceUsd: number | null;
  annualPriceUsd: number | null;
  allowedCadences: BillingCadence[];
  defaultCadence: BillingCadence;
  trialAllowed: boolean;
  pricingStatus: 'proposed' | 'confirmed';
  agentLimit: number;
  eventsPerMonthLimit: number | null;
  eventsPerMonthLabel: string;
  auditRetentionDays: number;
  seatLimit: number;
  recommended?: boolean;
  features: string[];
}

// Trials disabled by default on Starter and Professional; Company 7-day trial requires PayPal plan trial cycle + explicit admin approval
export const DEFAULT_TRIAL_DAYS = 0;
export const COMPANY_TRIAL_DAYS = 7;
export const DEFAULT_ANNUAL_DISCOUNT_PCT = 0;

export type PayPalReadinessState =
  | 'not_configured'
  | 'sandbox_configured'
  | 'sandbox_tested'
  | 'live_credentials_missing'
  | 'live_checkout_disabled'
  | 'live_checkout_enabled';

export const BILLING_PLANS: BillingPlanSpec[] = [
  {
    id: 'STARTER',
    name: 'Starter',
    tagline: 'Execution boundary, Ed25519 capability tokens, and hash-chained audit logs',
    audience: 'Independent developers, small SaaS teams, and early AI-agent projects',
    monthlyPriceUsd: 39,
    annualPriceUsd: null,
    allowedCadences: ['monthly'],
    defaultCadence: 'monthly',
    trialAllowed: false,
    pricingStatus: 'confirmed',
    agentLimit: 5,
    eventsPerMonthLimit: 50_000,
    eventsPerMonthLabel: '50,000 events / mo',
    auditRetentionDays: 30,
    seatLimit: 5,
    features: [
      'Up to 5 registered autonomous AI agents',
      'Policy rules engine & behavioral risk scoring',
      'Ed25519 single-use capability tokens & PEP verification',
      '30-day hash-chained audit logs',
      'Up to 5 workspace team members with RBAC roles',
    ],
  },
  {
    id: 'PROFESSIONAL',
    name: 'Professional',
    tagline: 'Human-in-the-loop approvals, intelligence correlations, and integration SDKs',
    audience: 'Growing SaaS businesses operating multiple AI agents with advanced governance',
    monthlyPriceUsd: 129,
    annualPriceUsd: 1290,
    allowedCadences: ['monthly', 'annual'],
    defaultCadence: 'monthly',
    trialAllowed: false,
    pricingStatus: 'confirmed',
    agentLimit: 25,
    eventsPerMonthLimit: 500_000,
    eventsPerMonthLabel: '500,000 events / mo',
    auditRetentionDays: 90,
    seatLimit: 20,
    recommended: true,
    features: [
      'Up to 25 registered autonomous AI agents',
      'Everything in Starter, plus human-in-the-loop approval workflows & execution TTL locks',
      'Security intelligence correlations & incident response workflows',
      '90-day server-MAC cryptographic audit explorer & CSV/PDF exports',
      'Up to 20 RBAC team members · LangChain, LangGraph, OpenAI, Gemini & n8n integration SDKs',
    ],
  },
  {
    id: 'COMPANY',
    name: 'Company',
    tagline: 'Centralized administration, attack-path analysis, and fleet emergency kill switch',
    audience: 'Organizations requiring centralized administration, governance, and security oversight',
    monthlyPriceUsd: null,
    annualPriceUsd: 3600,
    allowedCadences: ['annual'],
    defaultCadence: 'annual',
    trialAllowed: true, // Strictly gated: exclusive to Company, requires PayPal plan trial config + explicit admin approval
    pricingStatus: 'confirmed',
    agentLimit: 150,
    eventsPerMonthLimit: 3_000_000,
    eventsPerMonthLabel: '3,000,000 events / mo',
    auditRetentionDays: 365,
    seatLimit: 100,
    features: [
      'Up to 150 registered autonomous AI agents',
      'Everything in Professional, plus organization-level settings & governance oversight',
      'Attack-path blast radius analysis & automated containment policies',
      'Multi-agent emergency kill switch & universal resource PEP enforcement',
      '365-day server-MAC audit retention & up to 100 RBAC team members',
      'Outbound signed Slack & PagerDuty alert webhooks',
    ],
  },
];

export const PLAN_RANK: Record<SaasPlanId, number> = {
  STARTER: 1,
  PROFESSIONAL: 2,
  COMPANY: 3,
};

export function isValidPayPalPlanId(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  return /^P-[A-Z0-9]{10,}$/i.test(raw.trim());
}

export function isValidPayPalClientId(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (trimmed.length < 16 || trimmed.length > 160) return false;
  const upper = trimmed.toUpperCase();
  if (
    upper.startsWith('MY_') ||
    upper.startsWith('YOUR_') ||
    upper.startsWith('REPLACE_') ||
    upper.startsWith('TODO_')
  ) {
    return false;
  }
  return /^[A-Za-z0-9_-]+$/.test(trimmed);
}

export function getBillingPlanSpec(planId: SaasPlanId | string | undefined): BillingPlanSpec {
  const normalized = normalizeSaasPlanId(planId);
  return BILLING_PLANS.find((p) => p.id === normalized) ?? BILLING_PLANS[0];
}

export function isCadenceSupportedForPlan(
  planId: SaasPlanId | string,
  cadence: BillingCadence
): boolean {
  const plan = getBillingPlanSpec(planId);
  return plan.allowedCadences.includes(cadence);
}

export function resolvePlanCadence(
  planId: SaasPlanId | string,
  requested?: BillingCadence
): BillingCadence {
  const plan = getBillingPlanSpec(planId);
  if (requested && plan.allowedCadences.includes(requested)) {
    return requested;
  }
  return plan.defaultCadence;
}

export function computePlanPricing(
  planId: SaasPlanId | string,
  cadence: BillingCadence
): {
  plan: BillingPlanSpec;
  cadence: BillingCadence;
  cadenceSupported: boolean;
  isCustom: boolean;
  monthlyEquivalentCents: number | null;
  billedAmountCents: number | null;
  annualSavingsCents: number | null;
  displayAmount: string;
  cadenceLabel: string;
  annualTotalLabel: string | null;
} {
  const plan = getBillingPlanSpec(planId);
  const cadenceSupported = plan.allowedCadences.includes(cadence);

  if (cadence === 'monthly') {
    if (!cadenceSupported || plan.monthlyPriceUsd === null) {
      return {
        plan,
        cadence,
        cadenceSupported: false,
        isCustom: false,
        monthlyEquivalentCents: null,
        billedAmountCents: null,
        annualSavingsCents: null,
        displayAmount: plan.annualPriceUsd
          ? `$${plan.annualPriceUsd.toLocaleString('en-US')}`
          : 'Unavailable',
        cadenceLabel: plan.annualPriceUsd ? '/ year (annual plan only)' : 'Monthly unavailable',
        annualTotalLabel: plan.annualPriceUsd
          ? `$${plan.annualPriceUsd.toLocaleString('en-US')}/yr`
          : null,
      };
    }

    const billedAmountCents = Math.round(plan.monthlyPriceUsd * 100);
    return {
      plan,
      cadence,
      cadenceSupported: true,
      isCustom: false,
      monthlyEquivalentCents: billedAmountCents,
      billedAmountCents,
      annualSavingsCents: 0,
      displayAmount: `$${plan.monthlyPriceUsd.toLocaleString('en-US')}`,
      cadenceLabel: '/ month',
      annualTotalLabel:
        plan.annualPriceUsd !== null
          ? `$${plan.annualPriceUsd.toLocaleString('en-US')}/yr option`
          : null,
    };
  }

  if (!cadenceSupported || plan.annualPriceUsd === null) {
    return {
      plan,
      cadence,
      cadenceSupported: false,
      isCustom: false,
      monthlyEquivalentCents:
        plan.monthlyPriceUsd !== null ? Math.round(plan.monthlyPriceUsd * 100) : null,
      billedAmountCents: null,
      annualSavingsCents: null,
      displayAmount:
        plan.monthlyPriceUsd !== null
          ? `$${plan.monthlyPriceUsd.toLocaleString('en-US')}`
          : 'Unavailable',
      cadenceLabel:
        plan.monthlyPriceUsd !== null ? '/ month (monthly plan only)' : 'Annual unavailable',
      annualTotalLabel: null,
    };
  }

  const billedAmountCents = Math.round(plan.annualPriceUsd * 100);
  const monthlyEquivalentCents = Math.round(billedAmountCents / 12);
  const annualSavingsCents =
    plan.monthlyPriceUsd !== null
      ? Math.max(0, Math.round(plan.monthlyPriceUsd * 100) * 12 - billedAmountCents)
      : 0;

  return {
    plan,
    cadence,
    cadenceSupported: true,
    isCustom: false,
    monthlyEquivalentCents,
    billedAmountCents,
    annualSavingsCents,
    displayAmount: `$${plan.annualPriceUsd.toLocaleString('en-US')}`,
    cadenceLabel: '/ year',
    annualTotalLabel: `$${plan.annualPriceUsd.toLocaleString('en-US')}/yr`,
  };
}

export const REQUIRED_PAYPAL_WEBHOOK_EVENTS: string[] = [
  'CHECKOUT.ORDER.COMPLETED',
  'PAYMENT.CAPTURE.COMPLETED',
  'PAYMENT.CAPTURE.DENIED',
  'PAYMENT.CAPTURE.REFUNDED',
  'BILLING.SUBSCRIPTION.CREATED',
  'BILLING.SUBSCRIPTION.ACTIVATED',
  'BILLING.SUBSCRIPTION.UPDATED',
  'BILLING.SUBSCRIPTION.CANCELLED',
  'BILLING.SUBSCRIPTION.SUSPENDED',
  'BILLING.SUBSCRIPTION.EXPIRED',
  'BILLING.SUBSCRIPTION.PAYMENT.FAILED',
  'BILLING.SUBSCRIPTION.RE-ACTIVATED',
  'PAYMENT.SALE.COMPLETED',
  'PAYMENT.SALE.DENIED',
  'PAYMENT.SALE.REFUNDED',
];

export type PayPalCheckoutArchitecture = 'hosted_buttons' | 'subscriptions_api';

export interface PayPalHostedButtonCapabilityEntry {
  planId: SaasPlanId;
  cadence: BillingCadence;
  hostedButtonId: string;
  planLabel: string;
  amountUsd: number;
  priceLabel: string;
  configured: boolean;
}

export interface PayPalHostedButtonsCapability {
  enabled: boolean;
  clientIdConfigured: boolean;
  serverVerificationReady: boolean;
  environment: 'sandbox' | 'production';
  blockedReason: string | null;
  buttons: PayPalHostedButtonCapabilityEntry[];
}

export type BillingPersistenceMode = 'netlify_blobs' | 'local_disk' | 'ephemeral_tmp';

export interface PayPalPlanMappingEntry {
  planId: SaasPlanId;
  cadence: BillingCadence;
  envVar: string;
  configured: boolean;
  planIdMasked: string | null;
  planSource?: 'env' | 'paypal_discovered' | 'paypal_provisioned' | 'missing';
  paypalPlanName?: string | null;
  verifiedWithPayPal: boolean;
  paypalAmountCents: number | null;
  paypalCurrency: string | null;
  paypalInterval: 'MONTH' | 'YEAR' | null;
  paypalTrialDays: number | null;
  paypalPlanStatus: string | null;
  matchesProposedPrice: boolean | null;
  verificationError?: string | null;
}

export interface PayPalWebhookStatusInfo {
  configured: boolean;
  source: 'env' | 'stored' | 'missing';
  registeredWebhookUrl: string | null;
  requiredEvents: string[];
}

export interface PayPalCatalogVerificationReport {
  checkoutArchitecture?: PayPalCheckoutArchitecture;
  oauthVerified: boolean;
  subscriptionsApiSupported: boolean;
  accountStatusMessage: string;
  discoveredProductCount: number;
  discoveredPlanCount: number;
  autoMatchedEnvVars: string[];
  webhookStatus: 'verified' | 'missing' | 'mismatch';
  webhookUrl: string | null;
  webhookSource: 'env' | 'stored' | 'missing';
  requiredWebhookEvents: string[];
  persistenceMode: BillingPersistenceMode;
  planMappings: PayPalPlanMappingEntry[];
  hostedButtonMappings?: PayPalHostedButtonCapabilityEntry[];
}

export interface PayPalAvailabilityInfo {
  enabledInGateway: boolean;
  supportedForCurrency: boolean;
  available: boolean;
  currency: string;
  reason: string;
}

export interface AdminCommercialConfig {
  checkoutArchitecture?: PayPalCheckoutArchitecture;
  pricesConfirmed: boolean;
  allRequiredPlanIdsConfigured: boolean;
  companyTrialApprovedByAdmin: boolean;
  companyTrialDays: number;
  checkoutEnabled: boolean;
  sandboxTested: boolean;
  readinessState: PayPalReadinessState;
  readinessLabel: string;
  planMappings: PayPalPlanMappingEntry[];
  purchasingEnabled: boolean;
  purchasingBlockedReason: string | null;
}

export interface ProviderCapabilitySnapshot {
  activeProvider: PaymentProviderId;
  providerDisplayName: string;
  checkoutArchitecture?: PayPalCheckoutArchitecture;
  configured: boolean;
  clientIdConfigured: boolean;
  paypalClientId: string | null;
  clientSecretConfigured: boolean;
  webhookIdConfigured: boolean;
  checkoutEnabled: boolean;
  environment: 'sandbox' | 'production';
  readinessState: PayPalReadinessState;
  readinessLabel: string;
  persistenceMode?: BillingPersistenceMode;
  webhookRegistration?: PayPalWebhookStatusInfo;
  supportedPaymentMethods: PaymentMethodType[];
  paypal: PayPalAvailabilityInfo;
  hostedButtons?: PayPalHostedButtonsCapability;
  supportsPayPalSdkCheckout: boolean;
  supportsHostedRedirectFallback: boolean;
  supportsCustomerPortal: boolean;
  supportsTrialWithPaymentMethod: boolean;
  trialDays: number;
  companyTrialDays: number;
  companyTrialEnabled: boolean;
  annualDiscountPct: number;
  defaultTrialMode: TrialActivationMode;
  commercial: AdminCommercialConfig;
  unconfiguredReason?: string;
}

export interface BillingTaxPreview {
  planId: SaasPlanId;
  cadence: BillingCadence;
  currency: string;
  countryCode: string | null;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  formattedSubtotal: string;
  formattedTax: string;
  formattedTotal: string;
  taxRate: string | null;
  taxSource: 'paypal_plan_catalog' | 'estimated_pre_tax';
  paypalAvailable: boolean;
  availablePaymentMethods: PaymentMethodType[];
  trialPeriodDays: number;
  note?: string;
}

export interface OrgSubscriptionRecord {
  orgId: string;
  planId: SaasPlanId;
  pendingPlanId?: SaasPlanId | null;
  status: SubscriptionStatus;
  cadence: BillingCadence;
  provider: PaymentProviderId | null;
  providerCustomerId?: string | null;
  providerSubscriptionId?: string | null;
  lastPaymentMethodSummary?: string | null;
  trialMode?: TrialActivationMode | null;
  trialStartedAtMs?: number | null;
  trialEndsAtMs?: number | null;
  currentPeriodStartMs?: number | null;
  currentPeriodEndMs?: number | null;
  cancelAtPeriodEnd: boolean;
  canceledAtMs?: number | null;
  pastDueSinceMs?: number | null;
  lastPaymentStatus?: 'succeeded' | 'failed' | 'refunded' | null;
  lastWebhookEventId?: string | null;
  lastWebhookEventAtMs: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface BillingInvoiceRecord {
  id: string;
  orgId: string;
  provider: PaymentProviderId;
  providerInvoiceId: string;
  subscriptionId?: string | null;
  planId: SaasPlanId;
  cadence: BillingCadence;
  subtotalCents?: number;
  taxCents?: number;
  amountCents: number;
  refundedAmountCents?: number;
  currency: string;
  paymentMethodSummary?: string | null;
  status: 'paid' | 'failed' | 'refunded' | 'open';
  description: string;
  periodStartMs: number;
  periodEndMs: number;
  hostedInvoiceUrl?: string | null;
  createdAtMs: number;
}

export interface BillingEventLogRecord {
  id: string;
  orgId: string;
  provider: PaymentProviderId;
  providerEventId: string;
  eventType: string;
  summary: string;
  statusBefore: SubscriptionStatus;
  statusAfter: SubscriptionStatus;
  planBefore: SaasPlanId;
  planAfter: SaasPlanId;
  eventTimestampMs: number;
  receivedAtMs: number;
}

export interface BillingCheckoutSessionRecord {
  id: string;
  orgId: string;
  initiatedByUid: string;
  initiatedByEmail: string;
  provider: PaymentProviderId;
  targetPlanId: SaasPlanId;
  cadence: BillingCadence;
  startWithTrial: boolean;
  trialMode: TrialActivationMode;
  subtotalCents: number;
  taxCents: number;
  amountCents: number;
  currency: string;
  status: 'pending' | 'completed' | 'canceled' | 'failed' | 'expired';
  checkoutUrl: string;
  paypalSubscriptionId?: string | null;
  paypalPlanId?: string | null;
  isSandboxCheckout: boolean;
  createdAtMs: number;
  expiresAtMs: number;
  completedAtMs?: number | null;
}

export interface TrialEligibilityRecord {
  orgHasUsedTrial: boolean;
  principalHasUsedTrial: boolean;
  eligible: boolean;
  reason?: string;
}

export function computeRemainingTrialMs(
  subscription: Pick<OrgSubscriptionRecord, 'status' | 'trialEndsAtMs'>,
  nowMs = Date.now()
): {
  isTrialing: boolean;
  isExpired: boolean;
  remainingMs: number;
  remainingDays: number;
  remainingHours: number;
  countdownLabel: string;
} {
  if (!subscription.trialEndsAtMs || subscription.trialEndsAtMs <= 0) {
    return {
      isTrialing: false,
      isExpired: subscription.status === 'expired',
      remainingMs: 0,
      remainingDays: 0,
      remainingHours: 0,
      countdownLabel: subscription.status === 'expired' ? 'Trial expired' : 'No trial active',
    };
  }
  const diff = subscription.trialEndsAtMs - nowMs;
  if (diff <= 0 || subscription.status === 'expired') {
    return {
      isTrialing: false,
      isExpired: true,
      remainingMs: 0,
      remainingDays: 0,
      remainingHours: 0,
      countdownLabel: 'Trial expired',
    };
  }
  const remainingDays = Math.floor(diff / 86_400_000);
  const remainingHours = Math.floor((diff % 86_400_000) / 3_600_000);
  const label =
    remainingDays >= 1
      ? `${remainingDays}d ${remainingHours}h remaining`
      : `${Math.max(1, remainingHours)}h remaining`;
  return {
    isTrialing: subscription.status === 'trialing',
    isExpired: false,
    remainingMs: diff,
    remainingDays,
    remainingHours,
    countdownLabel: label,
  };
}

export function isPlanUpgrade(fromPlan: SaasPlanId, toPlan: SaasPlanId): boolean {
  return PLAN_RANK[normalizeSaasPlanId(toPlan)] > PLAN_RANK[normalizeSaasPlanId(fromPlan)];
}

export function isPlanDowngrade(fromPlan: SaasPlanId, toPlan: SaasPlanId): boolean {
  return PLAN_RANK[normalizeSaasPlanId(toPlan)] < PLAN_RANK[normalizeSaasPlanId(fromPlan)];
}

export function evaluateSubscriptionEntitlements(
  subscription: OrgSubscriptionRecord | null | undefined,
  orgPlanId: SaasPlanId,
  nowMs = Date.now()
): {
  effectivePlanId: SaasPlanId;
  agentLimit: number;
  eventsPerMonthLimit: number | null;
  auditRetentionDays: number;
  seatLimit: number;
  allowsNewAgents: boolean;
  allowsActiveEnforcement: boolean;
  restrictionReason?: string;
} {
  if (!subscription || subscription.status === 'none') {
    const baselineSpec = getBillingPlanSpec(
      orgPlanId === 'COMPANY' || orgPlanId === 'PROFESSIONAL' ? 'STARTER' : orgPlanId
    );
    return {
      effectivePlanId: baselineSpec.id,
      agentLimit: baselineSpec.agentLimit,
      eventsPerMonthLimit: baselineSpec.eventsPerMonthLimit,
      auditRetentionDays: baselineSpec.auditRetentionDays,
      seatLimit: baselineSpec.seatLimit,
      allowsNewAgents: true,
      allowsActiveEnforcement: true,
    };
  }

  const effectiveStatus: SubscriptionStatus =
    subscription.status === 'trialing' &&
    subscription.trialEndsAtMs &&
    nowMs > subscription.trialEndsAtMs
      ? 'expired'
      : subscription.status;

  if (
    effectiveStatus === 'expired' ||
    effectiveStatus === 'canceled' ||
    effectiveStatus === 'suspended'
  ) {
    return {
      effectivePlanId: normalizeSaasPlanId(subscription.planId),
      agentLimit: 0,
      eventsPerMonthLimit: 0,
      auditRetentionDays: 30,
      seatLimit: 5,
      allowsNewAgents: false,
      allowsActiveEnforcement: false,
      restrictionReason:
        effectiveStatus === 'expired'
          ? 'Your subscription or trial has expired. Complete PayPal checkout on an active plan to register or manage agents.'
          : effectiveStatus === 'suspended'
            ? 'Your PayPal subscription is suspended. Reactivate or subscribe to an active plan in Billing & Subscription to continue.'
            : 'Your subscription is canceled. Reactivate a plan in Billing & Subscription to continue.',
    };
  }

  if (effectiveStatus === 'past_due') {
    const spec = getBillingPlanSpec(subscription.planId);
    return {
      effectivePlanId: spec.id,
      agentLimit: spec.agentLimit,
      eventsPerMonthLimit: spec.eventsPerMonthLimit,
      auditRetentionDays: spec.auditRetentionDays,
      seatLimit: spec.seatLimit,
      allowsNewAgents: false,
      allowsActiveEnforcement: true,
      restrictionReason:
        'Subscription payment is past due. Resolve the failed PayPal billing charge before provisioning new agents.',
    };
  }

  if (subscription.lastPaymentStatus === 'refunded') {
    return {
      effectivePlanId: normalizeSaasPlanId(subscription.planId),
      agentLimit: 0,
      eventsPerMonthLimit: 0,
      auditRetentionDays: 30,
      seatLimit: 5,
      allowsNewAgents: false,
      allowsActiveEnforcement: false,
      restrictionReason:
        'Latest PayPal payment was refunded or reversed. Complete a new verified PayPal payment to restore active access.',
    };
  }

  const activeSpec = getBillingPlanSpec(subscription.planId);
  return {
    effectivePlanId: activeSpec.id,
    agentLimit: activeSpec.agentLimit,
    eventsPerMonthLimit: activeSpec.eventsPerMonthLimit,
    auditRetentionDays: activeSpec.auditRetentionDays,
    seatLimit: activeSpec.seatLimit,
    allowsNewAgents: true,
    allowsActiveEnforcement: true,
  };
}

export function createInitialSubscriptionRecord(
  orgId: string,
  planId: SaasPlanId = 'STARTER',
  nowMs = Date.now(),
  initialStatus: SubscriptionStatus = 'none'
): OrgSubscriptionRecord {
  const spec = getBillingPlanSpec(planId);
  return {
    orgId,
    planId: spec.id,
    pendingPlanId: null,
    status: initialStatus,
    cadence: spec.defaultCadence,
    provider: null,
    providerCustomerId: null,
    providerSubscriptionId: null,
    lastPaymentMethodSummary: null,
    trialMode: null,
    trialStartedAtMs: null,
    trialEndsAtMs: null,
    currentPeriodStartMs: null,
    currentPeriodEndMs: null,
    cancelAtPeriodEnd: false,
    canceledAtMs: null,
    pastDueSinceMs: null,
    lastPaymentStatus: null,
    lastWebhookEventId: null,
    lastWebhookEventAtMs: 0,
    createdAtMs: nowMs,
    updatedAtMs: nowMs,
  };
}

export function normalizeCurrencyCode(raw: unknown, fallback = 'USD'): string {
  const safeFallback =
    typeof fallback === 'string' && /^[A-Z]{3}$/.test(fallback.trim().toUpperCase())
      ? fallback.trim().toUpperCase()
      : 'USD';
  if (typeof raw !== 'string') return safeFallback;
  const candidate = raw.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(candidate)) return safeFallback;
  try {
    new Intl.NumberFormat('en-US', { style: 'currency', currency: candidate });
    return candidate;
  } catch {
    return safeFallback;
  }
}

export function formatCentsAmount(cents: number, currency: unknown = 'USD'): string {
  const safeCents = Number.isFinite(cents) ? cents : 0;
  const safeCurrency = normalizeCurrencyCode(currency, 'USD');
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: safeCurrency,
    minimumFractionDigits: safeCents % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(safeCents / 100);
}

export function normalizePaymentMethodLabel(method: PaymentMethodType): string {
  switch (method) {
    case 'paypal':
      return 'PayPal';
    case 'card':
      return 'Credit / Debit Card';
    case 'visa':
      return 'Visa';
    case 'mastercard':
      return 'Mastercard';
    case 'amex':
      return 'American Express';
    case 'discover':
      return 'Discover';
  }
}

export function isSafePayPalApproveUrl(
  rawUrl: string | null | undefined,
  currentOrigin?: string
): boolean {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    const isPayPalHost =
      host === 'www.paypal.com' ||
      host === 'paypal.com' ||
      host === 'www.sandbox.paypal.com' ||
      host === 'sandbox.paypal.com';
    if (!isPayPalHost) return false;
    if (currentOrigin) {
      try {
        const originParsed = new URL(currentOrigin);
        if (parsed.origin === originParsed.origin) {
          return false;
        }
      } catch {
        // Ignore malformed currentOrigin
      }
    }
    if (parsed.searchParams.get('checkout') === 'success') {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export type ClientCheckoutStrategy =
  | {
      mode: 'paypal_hosted_buttons';
      clientId: string;
      environment: 'sandbox' | 'production';
      currency: string;
    }
  | {
      mode: 'paypal_sdk_buttons';
      clientId: string;
      environment: 'sandbox' | 'production';
      currency: string;
    }
  | { mode: 'hosted_redirect'; url: string }
  | { mode: 'error'; reason: string };

export function resolveClientCheckoutStrategy(input: {
  capabilities?: Pick<
    ProviderCapabilitySnapshot,
    | 'activeProvider'
    | 'checkoutArchitecture'
    | 'supportsPayPalSdkCheckout'
    | 'paypalClientId'
    | 'environment'
    | 'hostedButtons'
    | 'commercial'
  > | null;
  session?: Pick<
    BillingCheckoutSessionRecord,
    'provider' | 'checkoutUrl' | 'paypalSubscriptionId' | 'currency'
  > | null;
  publicClientIdOverride?: string | null;
  publicEnvironmentOverride?: 'sandbox' | 'production' | null;
  currentOrigin?: string;
}): ClientCheckoutStrategy {
  const {
    capabilities,
    session,
    currentOrigin,
    publicClientIdOverride,
    publicEnvironmentOverride,
  } = input;
  const normalizedOverride =
    typeof publicClientIdOverride === 'string'
      ? publicClientIdOverride.trim().replace(/^(['"])(.*)\1$/, '$2').trim()
      : '';

  if (!capabilities) {
    if (isValidPayPalClientId(normalizedOverride)) {
      return {
        mode: 'paypal_hosted_buttons',
        clientId: normalizedOverride,
        environment: publicEnvironmentOverride === 'sandbox' ? 'sandbox' : 'production',
        currency: normalizeCurrencyCode(session?.currency, 'USD'),
      };
    }
    return {
      mode: 'error',
      reason: 'PayPal billing capabilities have not finished loading.',
    };
  }

  const resolvedClientId =
    (isValidPayPalClientId(normalizedOverride) ? normalizedOverride : '') ||
    (capabilities.paypalClientId?.trim() ?? '');

  if (capabilities.checkoutArchitecture === 'hosted_buttons') {
    if (
      capabilities.hostedButtons?.enabled &&
      isValidPayPalClientId(resolvedClientId)
    ) {
      const hostedEnv: 'sandbox' | 'production' =
        /^BAA[A-Za-z0-9_-]{20,}$/.test(resolvedClientId)
          ? 'production'
          : publicEnvironmentOverride ?? capabilities.environment;
      return {
        mode: 'paypal_hosted_buttons',
        clientId: resolvedClientId,
        environment: hostedEnv,
        currency: normalizeCurrencyCode(session?.currency, 'USD'),
      };
    }
    return {
      mode: 'error',
      reason:
        capabilities.hostedButtons?.blockedReason ||
        capabilities.commercial.purchasingBlockedReason ||
        'PayPal Hosted Buttons checkout requires a valid PayPal Client ID matching the active environment.',
    };
  }

  if (!capabilities.commercial.purchasingEnabled) {
    return {
      mode: 'error',
      reason:
        capabilities.commercial.purchasingBlockedReason ||
        'PayPal subscription checkout is not enabled in this environment.',
    };
  }
  if (capabilities.supportsPayPalSdkCheckout && isValidPayPalClientId(resolvedClientId)) {
    return {
      mode: 'paypal_sdk_buttons',
      clientId: resolvedClientId,
      environment: capabilities.environment,
      currency: normalizeCurrencyCode(session?.currency, 'USD'),
    };
  }
  if (session && isSafePayPalApproveUrl(session.checkoutUrl, currentOrigin)) {
    return {
      mode: 'hosted_redirect',
      url: session.checkoutUrl,
    };
  }
  return {
    mode: 'error',
    reason:
      capabilities.commercial.purchasingBlockedReason ||
      'PayPal Subscriptions Checkout requires PAYPAL_CLIENT_ID, PAYPAL_CLIENT_SECRET, PAYPAL_WEBHOOK_ID, and PayPal Plan IDs.',
  };
}
