import type { SaasPlanId } from './sentinelEngine';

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
  | 'paypal'
  | 'google_pay'
  | 'apple_pay';

export interface BillingPlanSpec {
  id: SaasPlanId;
  name: string;
  tagline: string;
  audience: string;
  monthlyPriceUsd: number | null; // null = custom pricing
  agentLimit: number;
  eventsPerMonthLimit: number | null; // null = unlimited
  eventsPerMonthLabel: string;
  auditRetentionDays: number;
  seatLimit: number;
  customPricingLabel?: string;
  recommended?: boolean;
  features: string[];
}

export const DEFAULT_TRIAL_DAYS = 7;
export const DEFAULT_ANNUAL_DISCOUNT_PCT = 20;

export const BILLING_PLANS: BillingPlanSpec[] = [
  {
    id: 'STARTER',
    name: 'Starter',
    tagline: 'Essential execution boundary & telemetry controls',
    audience: 'For individual engineers and early security deployments',
    monthlyPriceUsd: 29,
    agentLimit: 5,
    eventsPerMonthLimit: 50_000,
    eventsPerMonthLabel: '50,000 events / mo',
    auditRetentionDays: 30,
    seatLimit: 5,
    features: [
      'Up to 5 autonomous AI agents',
      '50,000 guarded events / month',
      'Core policy rules & behavioral risk scoring',
      '30-day hash-chained audit retention',
      'Up to 5 RBAC team seats',
    ],
  },
  {
    id: 'PROFESSIONAL',
    name: 'Professional',
    tagline: 'Human-in-the-loop governance & capability enforcement',
    audience: 'For growing engineering & AI operations teams',
    monthlyPriceUsd: 79,
    agentLimit: 25,
    eventsPerMonthLimit: 500_000,
    eventsPerMonthLabel: '500,000 events / mo',
    auditRetentionDays: 90,
    seatLimit: 20,
    recommended: true,
    features: [
      'Up to 25 autonomous AI agents',
      '500,000 guarded events / month',
      'Two-stage human approval workflows & TTL locks',
      '90-day cryptographic audit & CSV/PDF exports',
      'n8n, LangChain, OpenAI & Gemini connectors',
    ],
  },
  {
    id: 'BUSINESS',
    name: 'Business',
    tagline: 'Multi-agent blast radius defense & automated alerting',
    audience: 'For production AI fleets requiring enterprise governance',
    monthlyPriceUsd: 199,
    agentLimit: 150,
    eventsPerMonthLimit: 3_000_000,
    eventsPerMonthLabel: '3,000,000 events / mo',
    auditRetentionDays: 365,
    seatLimit: 100,
    features: [
      'Up to 150 autonomous AI agents',
      '3,000,000 guarded events / month',
      'Multi-agent emergency kill switch & attack-path analysis',
      '365-day server-MAC tamper-evident audit explorer',
      'Outbound signed Slack & PagerDuty alert webhooks',
    ],
  },
  {
    id: 'ENTERPRISE',
    name: 'Enterprise',
    tagline: 'Dedicated security posture, unlimited scale & custom SLAs',
    audience: 'For regulated organizations with bespoke governance needs',
    monthlyPriceUsd: null,
    customPricingLabel: 'Custom pricing',
    agentLimit: 10_000,
    eventsPerMonthLimit: null,
    eventsPerMonthLabel: 'Unlimited volume',
    auditRetentionDays: 2555,
    seatLimit: 1000,
    features: [
      'Unlimited agents & multi-environment isolation',
      'Custom SIEM streaming & dedicated key management',
      '7-year compliance audit retention (2,555 days)',
      'Custom SLA, security onboarding & procurement invoicing',
    ],
  },
];

export const PLAN_RANK: Record<SaasPlanId, number> = {
  STARTER: 1,
  PROFESSIONAL: 2,
  BUSINESS: 3,
  ENTERPRISE: 4,
};

export function getBillingPlanSpec(planId: SaasPlanId | string | undefined): BillingPlanSpec {
  const normalized = String(planId || 'STARTER').trim().toUpperCase();
  return (
    BILLING_PLANS.find((p) => p.id === normalized) ??
    BILLING_PLANS[0]
  );
}

export function computePlanPricing(
  planId: SaasPlanId,
  cadence: BillingCadence,
  annualDiscountPct = DEFAULT_ANNUAL_DISCOUNT_PCT
): {
  plan: BillingPlanSpec;
  cadence: BillingCadence;
  isCustom: boolean;
  monthlyEquivalentCents: number | null;
  billedAmountCents: number | null;
  annualSavingsCents: number | null;
  annualDiscountPct: number;
  displayAmount: string;
  cadenceLabel: string;
} {
  const plan = getBillingPlanSpec(planId);
  const clampedDiscount = Math.max(0, Math.min(50, Math.round(annualDiscountPct)));
  if (plan.monthlyPriceUsd === null) {
    return {
      plan,
      cadence,
      isCustom: true,
      monthlyEquivalentCents: null,
      billedAmountCents: null,
      annualSavingsCents: null,
      annualDiscountPct: clampedDiscount,
      displayAmount: plan.customPricingLabel || 'Custom pricing',
      cadenceLabel: 'Custom agreement',
    };
  }

  const baseMonthlyCents = Math.round(plan.monthlyPriceUsd * 100);
  if (cadence === 'monthly') {
    return {
      plan,
      cadence,
      isCustom: false,
      monthlyEquivalentCents: baseMonthlyCents,
      billedAmountCents: baseMonthlyCents,
      annualSavingsCents: 0,
      annualDiscountPct: clampedDiscount,
      displayAmount: `$${(baseMonthlyCents / 100).toFixed(0)}`,
      cadenceLabel: '/ month',
    };
  }

  const discountedMonthlyCents = Math.round(baseMonthlyCents * (1 - clampedDiscount / 100));
  const annualTotalCents = discountedMonthlyCents * 12;
  const annualFullCents = baseMonthlyCents * 12;
  const monthlyDecimals = discountedMonthlyCents % 100 === 0 ? 0 : 2;
  const annualDecimals = annualTotalCents % 100 === 0 ? 0 : 2;
  const annualTotalFormatted = (annualTotalCents / 100).toLocaleString('en-US', {
    minimumFractionDigits: annualDecimals,
    maximumFractionDigits: annualDecimals,
  });
  return {
    plan,
    cadence,
    isCustom: false,
    monthlyEquivalentCents: discountedMonthlyCents,
    billedAmountCents: annualTotalCents,
    annualSavingsCents: annualFullCents - annualTotalCents,
    annualDiscountPct: clampedDiscount,
    displayAmount: `$${(discountedMonthlyCents / 100).toFixed(monthlyDecimals)}`,
    cadenceLabel: `/ mo billed annually ($${annualTotalFormatted}/yr)`,
  };
}

export interface ProviderCapabilitySnapshot {
  activeProvider: PaymentProviderId;
  providerDisplayName: string;
  configured: boolean;
  environment: 'sandbox' | 'production';
  isMockProvider: boolean;
  supportedPaymentMethods: PaymentMethodType[];
  supportsHostedCheckout: boolean;
  supportsCustomerPortal: boolean;
  supportsTrialWithoutPaymentMethod: boolean;
  supportsTrialWithPaymentMethod: boolean;
  trialDays: number;
  annualDiscountPct: number;
  defaultTrialMode: TrialActivationMode;
  unconfiguredReason?: string;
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
  amountCents: number;
  refundedAmountCents?: number;
  currency: string;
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
  amountCents: number;
  currency: string;
  status: 'pending' | 'completed' | 'canceled' | 'failed' | 'expired';
  checkoutUrl: string;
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
  return PLAN_RANK[toPlan] > PLAN_RANK[fromPlan];
}

export function isPlanDowngrade(fromPlan: SaasPlanId, toPlan: SaasPlanId): boolean {
  return PLAN_RANK[toPlan] < PLAN_RANK[fromPlan];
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
      effectivePlanId: subscription.planId,
      agentLimit: 0,
      eventsPerMonthLimit: 0,
      auditRetentionDays: 30,
      seatLimit: 5,
      allowsNewAgents: false,
      allowsActiveEnforcement: false,
      restrictionReason:
        effectiveStatus === 'expired'
          ? 'Your 7-day trial has expired. Upgrade to a paid plan to register or manage active agents.'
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
  return {
    orgId,
    planId,
    pendingPlanId: null,
    status: initialStatus,
    cadence: 'monthly',
    provider: null,
    providerCustomerId: null,
    providerSubscriptionId: null,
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
    case 'paypal':
      return 'PayPal';
    case 'google_pay':
      return 'Google Pay';
    case 'apple_pay':
      return 'Apple Pay';
  }
}
