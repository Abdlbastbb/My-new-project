import { normalizeSaasPlanId, type SaasPlanId } from './sentinelEngine';

export type PaymentProviderId = 'paddle' | 'stripe' | 'paypal' | 'mock';
export type BillingCadence = 'monthly' | 'annual';
export type SubscriptionStatus =
  | 'none'
  | 'trialing'
  | 'active'
  | 'past_due'
  | 'canceled'
  | 'expired';

export type TrialActivationMode = 'no_payment_method' | 'payment_method_required';

export type PaymentMethodType =
  | 'card'
  | 'visa'
  | 'mastercard'
  | 'amex'
  | 'discover'
  | 'paypal'
  | 'google_pay'
  | 'apple_pay';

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

// Trials disabled by default on all tiers; Company trial requires Paddle trial configuration + admin approval
export const DEFAULT_TRIAL_DAYS = 0;
export const DEFAULT_ANNUAL_DISCOUNT_PCT = 0;

export const BILLING_PLANS: BillingPlanSpec[] = [
  {
    id: 'STARTER',
    name: 'Starter',
    tagline: 'Execution boundary, Ed25519 capability tokens, and telemetry',
    audience: 'For individual engineers and early security deployments',
    monthlyPriceUsd: 29,
    annualPriceUsd: null,
    allowedCadences: ['monthly'],
    defaultCadence: 'monthly',
    trialAllowed: false,
    pricingStatus: 'proposed',
    agentLimit: 5,
    eventsPerMonthLimit: 50_000,
    eventsPerMonthLabel: '50,000 events / mo',
    auditRetentionDays: 30,
    seatLimit: 5,
    features: [
      'Up to 5 registered autonomous AI agents',
      '50,000 guarded telemetry events / month',
      'Policy rules engine & behavioral risk scoring',
      'Ed25519 single-use capability tokens & PEP verification',
      '30-day hash-chained audit logs · up to 5 RBAC seats',
    ],
  },
  {
    id: 'PROFESSIONAL',
    name: 'Professional',
    tagline: 'Human-in-the-loop approvals, intelligence correlations, and connectors',
    audience: 'For engineering and security teams running production agents',
    monthlyPriceUsd: 99,
    annualPriceUsd: 990,
    allowedCadences: ['monthly', 'annual'],
    defaultCadence: 'monthly',
    trialAllowed: false,
    pricingStatus: 'proposed',
    agentLimit: 25,
    eventsPerMonthLimit: 500_000,
    eventsPerMonthLabel: '500,000 events / mo',
    auditRetentionDays: 90,
    seatLimit: 20,
    recommended: true,
    features: [
      'Up to 25 registered autonomous AI agents',
      '500,000 guarded telemetry events / month',
      'Human-in-the-loop approval workflows & execution TTL locks',
      'Security intelligence correlations & incident response workflows',
      '90-day server-MAC cryptographic audit explorer & CSV/PDF exports',
      'Up to 20 RBAC team seats · n8n, LangChain, OpenAI & Gemini connectors',
    ],
  },
  {
    id: 'COMPANY',
    name: 'Company',
    tagline: 'Multi-agent blast radius defense, kill switch, and enterprise alerting',
    audience: 'For multi-team organizations operating regulated AI fleets',
    monthlyPriceUsd: null,
    annualPriceUsd: 2400,
    allowedCadences: ['annual'],
    defaultCadence: 'annual',
    trialAllowed: true, // Strictly gated on Paddle trial config + explicit admin approval
    pricingStatus: 'proposed',
    agentLimit: 150,
    eventsPerMonthLimit: 3_000_000,
    eventsPerMonthLabel: '3,000,000 events / mo',
    auditRetentionDays: 365,
    seatLimit: 100,
    features: [
      'Up to 150 registered autonomous AI agents',
      '3,000,000 guarded telemetry events / month',
      'Attack-path analysis & automated containment response rules',
      'Multi-agent emergency kill switch & universal resource enforcement',
      '365-day server-MAC audit retention · up to 100 RBAC seats',
      'Outbound signed Slack & PagerDuty alert webhooks',
    ],
  },
];

export const PLAN_RANK: Record<SaasPlanId, number> = {
  STARTER: 1,
  PROFESSIONAL: 2,
  COMPANY: 3,
};

export function isValidPaddlePriceId(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  return /^pri_[a-z0-9]{10,}$/i.test(raw.trim());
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

  // Annual cadence: use exact specified annual price (no synthetic % discount math)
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

export interface PaddlePriceMappingEntry {
  planId: SaasPlanId;
  cadence: BillingCadence;
  envVar: string;
  configured: boolean;
  priceIdMasked: string | null;
  verifiedWithPaddle: boolean;
  paddleUnitAmountCents: number | null;
  paddleCurrency: string | null;
  paddleTrialDays: number | null;
  matchesProposedPrice: boolean | null;
}

export interface PayPalAvailabilityInfo {
  enabledInGateway: boolean;
  supportedForCurrency: boolean;
  supportedForRegion: boolean;
  available: boolean;
  currency: string;
  countryCode: string | null;
  reason: string;
}

export interface AdminCommercialConfig {
  pricesProposed: boolean;
  pricesConfirmedByAdmin: boolean;
  allRequiredPriceIdsConfigured: boolean;
  companyTrialApprovedByAdmin: boolean;
  companyTrialDays: number;
  confirmedAtMs: number | null;
  confirmedByEmail: string | null;
  priceMappings: PaddlePriceMappingEntry[];
  purchasingEnabled: boolean;
  purchasingBlockedReason: string | null;
}

export interface ProviderCapabilitySnapshot {
  activeProvider: PaymentProviderId;
  providerDisplayName: string;
  configured: boolean;
  clientTokenConfigured: boolean;
  paddleClientToken: string | null;
  environment: 'sandbox' | 'production';
  isMockProvider: boolean;
  supportedPaymentMethods: PaymentMethodType[];
  paypal: PayPalAvailabilityInfo;
  supportsHostedCheckout: boolean;
  supportsInlineOverlayCheckout: boolean;
  supportsCustomerPortal: boolean;
  supportsTrialWithoutPaymentMethod: boolean;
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
  countryCode: string;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  taxRate: string | null;
  taxSource: 'paddle_pricing_preview' | 'estimated_pre_tax';
  paypalAvailable: boolean;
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
  paddleTransactionId?: string | null;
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
  if (!subscription) {
    const fallbackSpec = getBillingPlanSpec(orgPlanId);
    return {
      effectivePlanId: fallbackSpec.id,
      agentLimit: fallbackSpec.agentLimit,
      eventsPerMonthLimit: fallbackSpec.eventsPerMonthLimit,
      auditRetentionDays: fallbackSpec.auditRetentionDays,
      seatLimit: fallbackSpec.seatLimit,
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

  if (effectiveStatus === 'expired' || effectiveStatus === 'canceled') {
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
          ? 'Your subscription trial has expired. Complete checkout on an active plan to register or manage agents.'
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
        'Subscription payment is past due. Resolve the failed payment method before provisioning new agents.',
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
    case 'paypal':
      return 'PayPal';
    case 'google_pay':
      return 'Google Pay';
    case 'apple_pay':
      return 'Apple Pay';
  }
}
