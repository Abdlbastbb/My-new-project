import crypto from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import {
  BILLING_PLANS,
  computePlanPricing,
  computeRemainingTrialMs,
  createInitialSubscriptionRecord,
  evaluateSubscriptionEntitlements,
  formatCentsAmount,
  getBillingPlanSpec,
  isCadenceSupportedForPlan,
  isPlanDowngrade,
  isPlanUpgrade,
  normalizeCurrencyCode,
  type BillingCadence,
  type BillingCheckoutSessionRecord,
  type BillingEventLogRecord,
  type BillingInvoiceRecord,
  type BillingTaxPreview,
  type OrgSubscriptionRecord,
  type PaymentProviderId,
  type ProviderCapabilitySnapshot,
  type TrialActivationMode,
  type TrialEligibilityRecord,
} from '../../src/lib/billingDomain.ts';
import type { AuditLogRecord, OrganizationRecord, SaasPlanId } from '../../src/lib/sentinelEngine.ts';
import {
  BillingConfigurationError,
  MockSandboxProviderAdapter,
  PaddleProviderAdapter,
  getBillingConfigFromEnv,
  getProviderAdapter,
  type CanonicalBillingEventType,
  type VerifiedBillingWebhookEvent,
} from './providers.ts';

export interface OrgBillingState {
  subscription: OrgSubscriptionRecord;
  invoices: BillingInvoiceRecord[];
  events: BillingEventLogRecord[];
  checkoutSessions: Map<string, BillingCheckoutSessionRecord>;
}

export interface PersistedBillingOrgSnapshot {
  subscription: OrgSubscriptionRecord;
  invoices: BillingInvoiceRecord[];
  events: BillingEventLogRecord[];
  checkoutSessions: BillingCheckoutSessionRecord[];
}

export interface PersistedBillingGlobalSnapshot {
  processedWebhookEvents: Array<[string, number]>;
  trialClaims: Array<[string, { orgId: string; claimedAtMs: number }]>;
}

export interface BillingHostOrgContext {
  organization: OrganizationRecord;
  agentCount: number;
  memberCount: number;
  billing: OrgBillingState;
}

export type BillingAuditAppender = (entry: {
  actorUid: string;
  actorEmail: string;
  action: string;
  targetId: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  summary: string;
}) => Promise<AuditLogRecord | void>;

const MONTH_MS = 30 * 86_400_000;
const YEAR_MS = 365 * 86_400_000;

export class BillingService {
  private readonly processedWebhookEvents = new Map<string, number>();
  private readonly trialClaims = new Map<string, { orgId: string; claimedAtMs: number }>();

  constructor(
    private readonly paddleAdapterFactory: () => PaddleProviderAdapter = () =>
      new PaddleProviderAdapter()
  ) {}

  getConfig() {
    return getBillingConfigFromEnv();
  }

  getCapabilities(): ProviderCapabilitySnapshot {
    const cfg = this.getConfig();
    if (cfg.providerId === 'paddle') {
      return this.paddleAdapterFactory().getCapabilities({
        trialDays: cfg.trialDays,
        annualDiscountPct: cfg.annualDiscountPct,
        defaultTrialMode: cfg.defaultTrialMode,
      });
    }
    const adapter = getProviderAdapter(cfg.providerId);
    return adapter.getCapabilities({
      trialDays: cfg.trialDays,
      annualDiscountPct: cfg.annualDiscountPct,
      defaultTrialMode: cfg.defaultTrialMode,
    });
  }

  getCatalog() {
    const cfg = this.getConfig();
    const capabilities = this.getCapabilities();
    const plans = BILLING_PLANS.map((plan) => ({
      ...plan,
      trialAllowed: plan.id === 'COMPANY' && capabilities.companyTrialEnabled,
      monthlyPricing: computePlanPricing(plan.id, 'monthly'),
      annualPricing: computePlanPricing(plan.id, 'annual'),
    }));
    return {
      currency: cfg.currency,
      trialDays: capabilities.companyTrialEnabled ? capabilities.companyTrialDays : 0,
      annualDiscountPct: cfg.annualDiscountPct,
      defaultTrialMode: cfg.defaultTrialMode,
      capabilities,
      plans,
    };
  }

  async verifyPaddleCatalog() {
    const adapter = this.paddleAdapterFactory();
    const priceMappings = await adapter.verifyCatalogPrices();
    return {
      priceMappings,
      capabilities: this.getCapabilities(),
    };
  }

  async previewPricing(params: {
    planId: SaasPlanId;
    cadence: BillingCadence;
    countryCode?: string | null;
  }): Promise<BillingTaxPreview> {
    if (!isCadenceSupportedForPlan(params.planId, params.cadence)) {
      throw new BillingConfigurationError(
        'INVALID_BILLING_CADENCE',
        `Plan ${params.planId} does not support ${params.cadence} billing.`,
        400
      );
    }
    const cfg = this.getConfig();
    if (cfg.providerId === 'paddle') {
      const paddle = this.paddleAdapterFactory();
      return paddle.previewPricing(params);
    }
    const pricing = computePlanPricing(params.planId, params.cadence);
    const subtotalCents = pricing.billedAmountCents ?? 0;
    const caps = this.getCapabilities();
    return {
      planId: params.planId,
      cadence: params.cadence,
      currency: cfg.currency,
      countryCode: params.countryCode?.trim().toUpperCase() || null,
      subtotalCents,
      taxCents: 0,
      totalCents: subtotalCents,
      formattedSubtotal: formatCentsAmount(subtotalCents, cfg.currency),
      formattedTax: formatCentsAmount(0, cfg.currency),
      formattedTotal: formatCentsAmount(subtotalCents, cfg.currency),
      taxRate: null,
      taxSource: 'estimated_pre_tax',
      paypalAvailable: caps.paypal.available,
      availablePaymentMethods: caps.supportedPaymentMethods,
      trialPeriodDays: params.planId === 'COMPANY' && caps.companyTrialEnabled ? caps.companyTrialDays : 0,
    };
  }

  async getInvoicePdfUrl(params: {
    org: BillingHostOrgContext;
    invoiceId: string;
  }): Promise<{ url: string; invoiceId: string }> {
    const invoice = params.org.billing.invoices.find(
      (i) => i.id === params.invoiceId || i.providerInvoiceId === params.invoiceId
    );
    if (!invoice) {
      throw new BillingConfigurationError('INVOICE_NOT_FOUND', 'Billing invoice not found.', 404);
    }
    if (invoice.hostedInvoiceUrl) {
      return { url: invoice.hostedInvoiceUrl, invoiceId: invoice.id };
    }
    if (invoice.provider === 'paddle' && invoice.providerInvoiceId.startsWith('txn_')) {
      const paddle = this.paddleAdapterFactory();
      const url = await paddle.getInvoicePdfUrl(invoice.providerInvoiceId);
      invoice.hostedInvoiceUrl = url;
      return { url, invoiceId: invoice.id };
    }
    throw new BillingConfigurationError(
      'INVOICE_PDF_UNAVAILABLE',
      'Official PDF invoice download is only available for settled Paddle Billing transactions.',
      404
    );
  }

  exportGlobalSnapshot(): PersistedBillingGlobalSnapshot {
    const now = Date.now();
    // Prune processed webhook cache older than 30 days
    for (const [k, ts] of this.processedWebhookEvents.entries()) {
      if (now - ts > 30 * 86_400_000) this.processedWebhookEvents.delete(k);
    }
    return {
      processedWebhookEvents: Array.from(this.processedWebhookEvents.entries()).slice(-5000),
      trialClaims: Array.from(this.trialClaims.entries()),
    };
  }

  importGlobalSnapshot(snap?: PersistedBillingGlobalSnapshot): void {
    this.processedWebhookEvents.clear();
    this.trialClaims.clear();
    if (!snap) return;
    for (const [k, v] of snap.processedWebhookEvents ?? []) {
      if (typeof k === 'string' && typeof v === 'number') {
        this.processedWebhookEvents.set(k, v);
      }
    }
    for (const [k, v] of snap.trialClaims ?? []) {
      if (typeof k === 'string' && v && typeof v.orgId === 'string') {
        this.trialClaims.set(k, v);
      }
    }
  }

  exportOrgSnapshot(billing: OrgBillingState): PersistedBillingOrgSnapshot {
    return {
      subscription: billing.subscription,
      invoices: billing.invoices.slice(0, 200),
      events: billing.events.slice(0, 300),
      checkoutSessions: Array.from(billing.checkoutSessions.values()).slice(-100),
    };
  }

  createOrgBillingState(
    org: OrganizationRecord,
    snap?: PersistedBillingOrgSnapshot,
    initialStatus: 'none' | 'active' = 'none'
  ): OrgBillingState {
    if (snap?.subscription) {
      const sessions = new Map<string, BillingCheckoutSessionRecord>();
      for (const s of snap.checkoutSessions ?? []) {
        sessions.set(s.id, {
          ...s,
          currency: normalizeCurrencyCode(s.currency, 'USD'),
        });
      }
      return {
        subscription: snap.subscription,
        invoices: Array.isArray(snap.invoices)
          ? snap.invoices.map((inv) => ({
              ...inv,
              currency: normalizeCurrencyCode(inv.currency, 'USD'),
            }))
          : [],
        events: Array.isArray(snap.events) ? snap.events : [],
        checkoutSessions: sessions,
      };
    }
    return {
      subscription: createInitialSubscriptionRecord(
        org.id,
        org.plan || 'STARTER',
        org.createdAtMs || Date.now(),
        initialStatus
      ),
      invoices: [],
      events: [],
      checkoutSessions: new Map(),
    };
  }

  private normalizePrincipalKeys(uid?: string, email?: string): string[] {
    const keys: string[] = [];
    if (uid && uid.trim()) {
      keys.push(`uid:${uid.trim()}`);
    }
    if (email && email.trim()) {
      keys.push(`email:${email.trim().toLowerCase()}`);
    }
    return keys;
  }

  checkTrialEligibility(
    org: BillingHostOrgContext,
    actorUid: string,
    actorEmail: string
  ): TrialEligibilityRecord {
    const caps = this.getCapabilities();
    if (!caps.companyTrialEnabled || caps.companyTrialDays <= 0) {
      return {
        orgHasUsedTrial: false,
        principalHasUsedTrial: false,
        eligible: false,
        reason:
          'Free trials are disabled on Starter and Professional. A 7-day Company trial is available only when explicitly enabled by an administrator and configured in Paddle.',
      };
    }

    const sub = org.billing.subscription;
    const orgHasUsedTrial = Boolean(sub.trialStartedAtMs && sub.trialStartedAtMs > 0);
    if (orgHasUsedTrial) {
      return {
        orgHasUsedTrial: true,
        principalHasUsedTrial: true,
        eligible: false,
        reason: 'This organization has already used its 7-day Company trial.',
      };
    }
    if (sub.status === 'active') {
      return {
        orgHasUsedTrial: false,
        principalHasUsedTrial: false,
        eligible: false,
        reason: 'Organization already has an active paid subscription.',
      };
    }

    const keys = this.normalizePrincipalKeys(actorUid, actorEmail);
    for (const k of keys) {
      const existing = this.trialClaims.get(k);
      if (existing && existing.orgId !== org.organization.id) {
        return {
          orgHasUsedTrial: false,
          principalHasUsedTrial: true,
          eligible: false,
          reason: `Free trial eligibility exhausted: principal already claimed a trial on organization ${existing.orgId}.`,
        };
      }
    }

    return {
      orgHasUsedTrial: false,
      principalHasUsedTrial: false,
      eligible: true,
    };
  }

  private recordTrialClaim(orgId: string, actorUid: string, actorEmail: string, nowMs: number): void {
    for (const k of this.normalizePrincipalKeys(actorUid, actorEmail)) {
      if (!this.trialClaims.has(k)) {
        this.trialClaims.set(k, { orgId, claimedAtMs: nowMs });
      }
    }
  }

  refreshSubscriptionLifecycle(org: BillingHostOrgContext, nowMs = Date.now()): boolean {
    const sub = org.billing.subscription;
    let changed = false;

    if (sub.status === 'trialing' && sub.trialEndsAtMs && nowMs >= sub.trialEndsAtMs) {
      const prevStatus = sub.status;
      sub.status = 'expired';
      sub.updatedAtMs = nowMs;
      org.billing.events.unshift({
        id: `bevt_${crypto.randomBytes(6).toString('hex')}`,
        orgId: org.organization.id,
        provider: sub.provider ?? this.getConfig().providerId,
        providerEventId: `local_trial_exp_${sub.trialEndsAtMs}`,
        eventType: 'trial.expired',
        summary: `7-day free trial for ${sub.planId} expired.`,
        statusBefore: prevStatus,
        statusAfter: 'expired',
        planBefore: sub.planId,
        planAfter: sub.planId,
        eventTimestampMs: nowMs,
        receivedAtMs: nowMs,
      });
      changed = true;
    }

    if (
      sub.status === 'active' &&
      sub.cancelAtPeriodEnd &&
      sub.currentPeriodEndMs &&
      nowMs >= sub.currentPeriodEndMs
    ) {
      const prevStatus = sub.status;
      sub.status = 'canceled';
      sub.canceledAtMs = sub.canceledAtMs ?? nowMs;
      sub.updatedAtMs = nowMs;
      org.billing.events.unshift({
        id: `bevt_${crypto.randomBytes(6).toString('hex')}`,
        orgId: org.organization.id,
        provider: sub.provider ?? this.getConfig().providerId,
        providerEventId: `local_period_cancel_${sub.currentPeriodEndMs}`,
        eventType: 'subscription.canceled_at_period_end',
        summary: `Subscription canceled at end of billing period.`,
        statusBefore: prevStatus,
        statusAfter: 'canceled',
        planBefore: sub.planId,
        planAfter: sub.planId,
        eventTimestampMs: nowMs,
        receivedAtMs: nowMs,
      });
      changed = true;
    }

    // Expire stale pending checkout sessions
    for (const session of org.billing.checkoutSessions.values()) {
      if (session.status === 'pending' && nowMs > session.expiresAtMs) {
        session.status = 'expired';
        changed = true;
      }
    }

    return changed;
  }

  getBillingStatusSnapshot(
    org: BillingHostOrgContext,
    actorUid: string,
    actorEmail: string,
    nowMs = Date.now()
  ) {
    this.refreshSubscriptionLifecycle(org, nowMs);
    const sub = org.billing.subscription;
    const entitlements = evaluateSubscriptionEntitlements(sub, org.organization.plan, nowMs);
    const trialCountdown = computeRemainingTrialMs(sub, nowMs);
    const eligibility = this.checkTrialEligibility(org, actorUid, actorEmail);
    const capabilities = this.getCapabilities();
    const pendingCheckout =
      Array.from(org.billing.checkoutSessions.values())
        .filter((s) => s.status === 'pending' && s.expiresAtMs > nowMs)
        .sort((a, b) => b.createdAtMs - a.createdAtMs)[0] ?? null;

    return {
      orgId: org.organization.id,
      subscription: sub,
      entitlements,
      trial: trialCountdown,
      trialEligibility: eligibility,
      usage: {
        agentsUsed: org.agentCount,
        agentLimit: entitlements.agentLimit,
        membersUsed: org.memberCount,
        seatLimit: entitlements.seatLimit,
      },
      invoices: org.billing.invoices,
      events: org.billing.events,
      pendingCheckout,
      capabilities,
    };
  }

  async startNoCardTrial(params: {
    org: BillingHostOrgContext;
    planId: SaasPlanId;
    cadence?: BillingCadence;
    actorUid: string;
    actorEmail: string;
    audit: BillingAuditAppender;
    nowMs?: number;
  }) {
    const nowMs = params.nowMs ?? Date.now();
    this.refreshSubscriptionLifecycle(params.org, nowMs);

    if (params.planId !== 'COMPANY') {
      throw new BillingConfigurationError(
        'TRIAL_NOT_AVAILABLE_FOR_PLAN',
        'Starter ($39/mo) and Professional ($129/mo or $1,290/yr) do not include a free trial.',
        400
      );
    }

    const cfg = this.getConfig();
    const caps = this.getCapabilities();
    if (!caps.companyTrialEnabled || caps.companyTrialDays !== 7) {
      throw new BillingConfigurationError(
        'TRIAL_NOT_ENABLED',
        'The 7-day Company trial requires explicit administrator approval (PADDLE_COMPANY_TRIAL_APPROVED=true and PADDLE_COMPANY_TRIAL_DAYS=7) and Paddle price trial configuration.',
        403
      );
    }

    if (cfg.providerId !== 'mock') {
      throw new BillingConfigurationError(
        'PAYMENT_METHOD_REQUIRED_FOR_TRIAL',
        'This deployment requires initiating the 7-day Company trial through Paddle Checkout.',
        400
      );
    }

    const eligibility = this.checkTrialEligibility(params.org, params.actorUid, params.actorEmail);
    if (!eligibility.eligible) {
      throw new BillingConfigurationError(
        'TRIAL_ALREADY_USED',
        eligibility.reason || 'Free trial is no longer eligible for this account.',
        409
      );
    }

    const sub = params.org.billing.subscription;
    const prevStatus = sub.status;
    const prevPlan = sub.planId;
    const trialMs = caps.companyTrialDays * 86_400_000;
    const spec = getBillingPlanSpec(params.planId);

    sub.planId = 'COMPANY';
    sub.pendingPlanId = null;
    sub.cadence = 'annual';
    sub.status = 'trialing';
    sub.trialMode = 'no_payment_method';
    sub.trialStartedAtMs = nowMs;
    sub.trialEndsAtMs = nowMs + trialMs;
    sub.currentPeriodStartMs = nowMs;
    sub.currentPeriodEndMs = nowMs + trialMs;
    sub.cancelAtPeriodEnd = false;
    sub.canceledAtMs = null;
    sub.pastDueSinceMs = null;
    sub.updatedAtMs = nowMs;

    params.org.organization.plan = 'COMPANY';
    params.org.organization.retentionDays = spec.auditRetentionDays;
    params.org.organization.updatedAtMs = nowMs;

    this.recordTrialClaim(params.org.organization.id, params.actorUid, params.actorEmail, nowMs);

    params.org.billing.events.unshift({
      id: `bevt_${crypto.randomBytes(6).toString('hex')}`,
      orgId: params.org.organization.id,
      provider: sub.provider ?? cfg.providerId,
      providerEventId: `local_trial_start_${nowMs}`,
      eventType: 'trial.started',
      summary: `Activated ${caps.companyTrialDays}-day Company trial (admin approved).`,
      statusBefore: prevStatus,
      statusAfter: 'trialing',
      planBefore: prevPlan,
      planAfter: 'COMPANY',
      eventTimestampMs: nowMs,
      receivedAtMs: nowMs,
    });

    await params.audit({
      actorUid: params.actorUid,
      actorEmail: params.actorEmail,
      action: 'BILLING_TRIAL_STARTED',
      targetId: params.org.organization.id,
      severity: 'LOW',
      summary: `Started ${caps.companyTrialDays}-day Company trial (expires ${new Date(sub.trialEndsAtMs).toISOString()}).`,
    });

    return sub;
  }

  async createCheckoutSession(params: {
    org: BillingHostOrgContext;
    planId: SaasPlanId;
    cadence: BillingCadence;
    startWithTrial: boolean;
    actorUid: string;
    actorEmail: string;
    originUrl: string;
    audit: BillingAuditAppender;
    nowMs?: number;
  }): Promise<BillingCheckoutSessionRecord> {
    const nowMs = params.nowMs ?? Date.now();
    this.refreshSubscriptionLifecycle(params.org, nowMs);

    if (!isCadenceSupportedForPlan(params.planId, params.cadence)) {
      throw new BillingConfigurationError(
        'INVALID_BILLING_CADENCE',
        `Plan ${params.planId} does not support ${params.cadence} billing.`,
        400
      );
    }

    const cfg = this.getConfig();
    const caps = this.getCapabilities();
    if (params.startWithTrial) {
      if (params.planId !== 'COMPANY') {
        throw new BillingConfigurationError(
          'TRIAL_NOT_AVAILABLE_FOR_PLAN',
          'Free trials are not offered on Starter or Professional plans.',
          400
        );
      }
      if (!caps.companyTrialEnabled || caps.companyTrialDays !== 7) {
        throw new BillingConfigurationError(
          'TRIAL_NOT_ENABLED',
          '7-day Company trial is only available when explicitly approved by an administrator and configured in Paddle.',
          403
        );
      }
      const eligibility = this.checkTrialEligibility(params.org, params.actorUid, params.actorEmail);
      if (!eligibility.eligible) {
        throw new BillingConfigurationError(
          'TRIAL_ALREADY_USED',
          eligibility.reason || '7-day Company trial has already been claimed.',
          409
        );
      }
    }

    const adapter =
      cfg.providerId === 'paddle' ? this.paddleAdapterFactory() : getProviderAdapter(cfg.providerId);

    if (adapter.id === 'paddle') {
      const existingPending = Array.from(params.org.billing.checkoutSessions.values())
        .filter(
          (s) =>
            s.status === 'pending' &&
            s.provider === 'paddle' &&
            s.targetPlanId === params.planId &&
            s.cadence === params.cadence &&
            s.startWithTrial === params.startWithTrial &&
            s.expiresAtMs > nowMs &&
            nowMs - s.createdAtMs < 15_000 &&
            Boolean(s.paddleTransactionId?.startsWith('txn_'))
        )
        .sort((a, b) => b.createdAtMs - a.createdAtMs)[0];
      if (existingPending) {
        return existingPending;
      }
    }

    const sessionId = `chk_${crypto.randomBytes(7).toString('hex')}`;
    const cleanOrigin = params.originUrl.replace(/\/+$/, '');
    const successUrl = `${cleanOrigin}/?nav=billing&checkout=success&session=${encodeURIComponent(sessionId)}`;
    const cancelUrl = `${cleanOrigin}/?nav=billing&checkout=cancel&session=${encodeURIComponent(sessionId)}`;

    const result = await adapter.createCheckoutSession({
      sessionId,
      orgId: params.org.organization.id,
      orgName: params.org.organization.name,
      customerEmail: params.actorEmail,
      customerUid: params.actorUid,
      providerCustomerId: params.org.billing.subscription.providerCustomerId,
      planId: params.planId,
      cadence: params.cadence,
      startWithTrial: params.startWithTrial,
      trialDays: caps.companyTrialEnabled ? caps.companyTrialDays : 0,
      trialMode: params.startWithTrial ? 'payment_method_required' : 'no_payment_method',
      successUrl,
      cancelUrl,
      annualDiscountPct: cfg.annualDiscountPct,
    });

    const pricing = computePlanPricing(params.planId, params.cadence);
    const amountCents = params.startWithTrial ? 0 : pricing.billedAmountCents ?? 0;
    const session: BillingCheckoutSessionRecord = {
      id: sessionId,
      orgId: params.org.organization.id,
      initiatedByUid: params.actorUid,
      initiatedByEmail: params.actorEmail,
      provider: adapter.id,
      targetPlanId: params.planId,
      cadence: params.cadence,
      startWithTrial: params.startWithTrial,
      trialMode: params.startWithTrial ? 'payment_method_required' : 'no_payment_method',
      subtotalCents: amountCents,
      taxCents: 0,
      amountCents,
      currency: cfg.currency,
      status: 'pending',
      checkoutUrl: result.checkoutUrl,
      paddleTransactionId: result.paddleTransactionId ?? null,
      isSandboxCheckout: result.isSandboxCheckout,
      createdAtMs: nowMs,
      expiresAtMs: nowMs + 30 * 60_000,
    };
    params.org.billing.checkoutSessions.set(session.id, session);

    await params.audit({
      actorUid: params.actorUid,
      actorEmail: params.actorEmail,
      action: 'BILLING_CHECKOUT_INITIATED',
      targetId: session.id,
      severity: 'LOW',
      summary: `Created ${adapter.displayName} checkout session for ${params.planId} (${params.cadence}, trial=${params.startWithTrial}).`,
    });

    return session;
  }

  async createCustomerPortalSession(params: {
    org: BillingHostOrgContext;
    originUrl: string;
  }): Promise<{ portalUrl: string; isSandboxPortal: boolean; provider: string }> {
    const sub = params.org.billing.subscription;
    const providerId = sub.provider ?? this.getConfig().providerId;
    const adapter =
      providerId === 'paddle' ? this.paddleAdapterFactory() : getProviderAdapter(providerId);
    const cleanOrigin = params.originUrl.replace(/\/+$/, '');
    const res = await adapter.createPortalSession({
      orgId: params.org.organization.id,
      providerCustomerId: sub.providerCustomerId,
      providerSubscriptionId: sub.providerSubscriptionId,
      returnUrl: `${cleanOrigin}/?nav=billing`,
    });
    return { ...res, provider: adapter.displayName };
  }

  async changeSubscriptionPlan(params: {
    org: BillingHostOrgContext;
    targetPlanId: SaasPlanId;
    cadence?: BillingCadence;
    effectiveAt?: 'immediate' | 'period_end';
    actorUid: string;
    actorEmail: string;
    audit: BillingAuditAppender;
    nowMs?: number;
  }) {
    const nowMs = params.nowMs ?? Date.now();
    this.refreshSubscriptionLifecycle(params.org, nowMs);
    const sub = params.org.billing.subscription;

    if (sub.status !== 'active' && sub.status !== 'trialing') {
      throw new BillingConfigurationError(
        'NO_ACTIVE_SUBSCRIPTION',
        `Cannot switch plans directly while subscription status is "${sub.status}". Complete checkout first.`,
        409
      );
    }

    const targetSpec = getBillingPlanSpec(params.targetPlanId);
    const nextCadence = params.cadence ?? targetSpec.defaultCadence;
    if (!isCadenceSupportedForPlan(params.targetPlanId, nextCadence)) {
      throw new BillingConfigurationError(
        'INVALID_BILLING_CADENCE',
        `Plan ${targetSpec.name} does not support ${nextCadence} billing.`,
        400
      );
    }
    if (params.targetPlanId === sub.planId && nextCadence === sub.cadence) {
      throw new BillingConfigurationError(
        'UNCHANGED_PLAN',
        'Organization is already on the selected plan and billing cadence.',
        400
      );
    }

    if (isPlanDowngrade(sub.planId, params.targetPlanId) && params.org.agentCount > targetSpec.agentLimit) {
      throw new BillingConfigurationError(
        'DOWNGRADE_QUOTA_CONFLICT',
        `Cannot downgrade to ${targetSpec.name} (limit ${targetSpec.agentLimit} agents) while ${params.org.agentCount} agents are registered.`,
        409
      );
    }

    const prevPlan = sub.planId;
    const prevStatus = sub.status;
    const upgrade = isPlanUpgrade(prevPlan, params.targetPlanId);
    const effectiveMode =
      !upgrade && params.effectiveAt === 'period_end' && sub.status === 'active'
        ? 'period_end'
        : 'immediate';

    let remoteSync: Awaited<ReturnType<PaddleProviderAdapter['updateRemoteSubscriptionPlan']>> = null;
    if (
      sub.provider === 'paddle' &&
      sub.providerSubscriptionId &&
      sub.providerSubscriptionId.startsWith('sub_')
    ) {
      remoteSync = await this.paddleAdapterFactory().updateRemoteSubscriptionPlan({
        providerSubscriptionId: sub.providerSubscriptionId,
        planId: params.targetPlanId,
        cadence: nextCadence,
        effectiveAt: effectiveMode,
        orgId: params.org.organization.id,
      });
    }

    const cfg = this.getConfig();
    if (effectiveMode === 'period_end') {
      sub.pendingPlanId = params.targetPlanId;
      sub.cadence = nextCadence;
      if (remoteSync) {
        if (remoteSync.currentPeriodStartMs) sub.currentPeriodStartMs = remoteSync.currentPeriodStartMs;
        if (remoteSync.currentPeriodEndMs) sub.currentPeriodEndMs = remoteSync.currentPeriodEndMs;
      }
      sub.updatedAtMs = nowMs;
      params.org.billing.events.unshift({
        id: `bevt_${crypto.randomBytes(6).toString('hex')}`,
        orgId: params.org.organization.id,
        provider: sub.provider ?? cfg.providerId,
        providerEventId: `local_plan_sched_${nowMs}`,
        eventType: 'subscription.downgrade_scheduled',
        summary: `Scheduled downgrade from ${prevPlan} to ${params.targetPlanId} at end of current billing period.`,
        statusBefore: prevStatus,
        statusAfter: sub.status,
        planBefore: prevPlan,
        planAfter: prevPlan,
        eventTimestampMs: nowMs,
        receivedAtMs: nowMs,
      });
      await params.audit({
        actorUid: params.actorUid,
        actorEmail: params.actorEmail,
        action: 'BILLING_DOWNGRADE_SCHEDULED',
        targetId: params.org.organization.id,
        severity: 'MEDIUM',
        summary: `Scheduled downgrade from ${prevPlan} to ${params.targetPlanId} at period end.`,
      });
      return { subscription: sub, changeType: 'scheduled_downgrade' as const, invoice: null };
    }

    const oldPricing = computePlanPricing(prevPlan, sub.cadence);
    const newPricing = computePlanPricing(params.targetPlanId, nextCadence);

    let generatedInvoice: BillingInvoiceRecord | null = null;
    if (
      sub.provider !== 'paddle' &&
      sub.status === 'active' &&
      upgrade &&
      newPricing.billedAmountCents &&
      oldPricing.billedAmountCents
    ) {
      const prorationCents = Math.max(0, newPricing.billedAmountCents - oldPricing.billedAmountCents);
      if (prorationCents > 0) {
        generatedInvoice = {
          id: `inv_${crypto.randomBytes(6).toString('hex')}`,
          orgId: params.org.organization.id,
          provider: sub.provider ?? cfg.providerId,
          providerInvoiceId: `prorate_${crypto.randomBytes(5).toString('hex')}`,
          subscriptionId: sub.providerSubscriptionId,
          planId: params.targetPlanId,
          cadence: nextCadence,
          amountCents: prorationCents,
          currency: cfg.currency,
          status: 'paid',
          description: `Prorated upgrade difference (${prevPlan} -> ${params.targetPlanId})`,
          periodStartMs: nowMs,
          periodEndMs: sub.currentPeriodEndMs ?? nowMs + (nextCadence === 'annual' ? YEAR_MS : MONTH_MS),
          hostedInvoiceUrl: null,
          createdAtMs: nowMs,
        };
        params.org.billing.invoices.unshift(generatedInvoice);
      }
    }

    const authoritativePlan = remoteSync?.planId ?? params.targetPlanId;
    const authoritativeCadence = remoteSync?.cadence ?? nextCadence;
    const authoritativeSpec = getBillingPlanSpec(authoritativePlan);
    if (remoteSync) {
      if (remoteSync.status === 'active' || remoteSync.status === 'trialing' || remoteSync.status === 'past_due' || remoteSync.status === 'canceled') {
        sub.status = remoteSync.status;
      }
      if (remoteSync.currentPeriodStartMs) sub.currentPeriodStartMs = remoteSync.currentPeriodStartMs;
      if (remoteSync.currentPeriodEndMs) sub.currentPeriodEndMs = remoteSync.currentPeriodEndMs;
      sub.cancelAtPeriodEnd = remoteSync.cancelAtPeriodEnd;
    }

    sub.planId = authoritativePlan;
    sub.pendingPlanId = null;
    sub.cadence = authoritativeCadence;
    sub.updatedAtMs = nowMs;
    params.org.organization.plan = authoritativePlan;
    params.org.organization.retentionDays = authoritativeSpec.auditRetentionDays;
    params.org.organization.updatedAtMs = nowMs;

    params.org.billing.events.unshift({
      id: `bevt_${crypto.randomBytes(6).toString('hex')}`,
      orgId: params.org.organization.id,
      provider: sub.provider ?? cfg.providerId,
      providerEventId: `local_plan_chg_${nowMs}`,
      eventType: upgrade ? 'subscription.upgraded' : 'subscription.downgraded',
      summary: `${upgrade ? 'Upgraded' : 'Changed'} subscription from ${prevPlan} to ${authoritativePlan} (${authoritativeCadence}).`,
      statusBefore: prevStatus,
      statusAfter: sub.status,
      planBefore: prevPlan,
      planAfter: authoritativePlan,
      eventTimestampMs: nowMs,
      receivedAtMs: nowMs,
    });

    await params.audit({
      actorUid: params.actorUid,
      actorEmail: params.actorEmail,
      action: upgrade ? 'BILLING_PLAN_UPGRADED' : 'BILLING_PLAN_DOWNGRADED',
      targetId: params.org.organization.id,
      severity: 'MEDIUM',
      summary: `${upgrade ? 'Upgraded' : 'Downgraded'} workspace subscription from ${prevPlan} to ${authoritativePlan} (${authoritativeCadence}).`,
    });

    return {
      subscription: sub,
      changeType: upgrade ? ('upgraded' as const) : ('downgraded' as const),
      invoice: generatedInvoice,
    };
  }

  async cancelSubscription(params: {
    org: BillingHostOrgContext;
    immediate: boolean;
    reason?: string;
    actorUid: string;
    actorEmail: string;
    audit: BillingAuditAppender;
    nowMs?: number;
  }) {
    const nowMs = params.nowMs ?? Date.now();
    this.refreshSubscriptionLifecycle(params.org, nowMs);
    const sub = params.org.billing.subscription;

    if (sub.status !== 'active' && sub.status !== 'trialing' && sub.status !== 'past_due') {
      throw new BillingConfigurationError(
        'SUBSCRIPTION_NOT_CANCELABLE',
        `Cannot cancel subscription in state "${sub.status}".`,
        409
      );
    }

    const prevStatus = sub.status;
    let remoteCancelSync: Awaited<ReturnType<PaddleProviderAdapter['cancelRemoteSubscription']>> =
      null;
    if (
      sub.provider === 'paddle' &&
      sub.providerSubscriptionId &&
      sub.providerSubscriptionId.startsWith('sub_')
    ) {
      remoteCancelSync = await this.paddleAdapterFactory().cancelRemoteSubscription({
        providerSubscriptionId: sub.providerSubscriptionId,
        immediate: Boolean(params.immediate || sub.status === 'trialing' || sub.status === 'past_due'),
      });
    }

    if (remoteCancelSync) {
      if (remoteCancelSync.status === 'canceled') {
        sub.status = 'canceled';
        sub.cancelAtPeriodEnd = false;
        sub.canceledAtMs = remoteCancelSync.canceledAtMs ?? nowMs;
        sub.pendingPlanId = null;
      } else {
        sub.cancelAtPeriodEnd = remoteCancelSync.cancelAtPeriodEnd;
        sub.canceledAtMs = remoteCancelSync.canceledAtMs ?? nowMs;
        if (remoteCancelSync.currentPeriodEndMs) {
          sub.currentPeriodEndMs = remoteCancelSync.currentPeriodEndMs;
        }
      }
    } else if (params.immediate || sub.status === 'trialing' || sub.status === 'past_due') {
      sub.status = 'canceled';
      sub.cancelAtPeriodEnd = false;
      sub.canceledAtMs = nowMs;
      sub.pendingPlanId = null;
    } else {
      sub.cancelAtPeriodEnd = true;
      sub.canceledAtMs = nowMs;
    }
    sub.updatedAtMs = nowMs;

    const summary = sub.cancelAtPeriodEnd
      ? `Scheduled subscription cancellation at period end (${new Date(sub.currentPeriodEndMs ?? nowMs).toISOString()}).`
      : `Canceled subscription immediately (${params.reason || 'Admin requested'}).`;

    params.org.billing.events.unshift({
      id: `bevt_${crypto.randomBytes(6).toString('hex')}`,
      orgId: params.org.organization.id,
      provider: sub.provider ?? this.getConfig().providerId,
      providerEventId: `local_cancel_${nowMs}`,
      eventType: 'subscription.canceled',
      summary,
      statusBefore: prevStatus,
      statusAfter: sub.status,
      planBefore: sub.planId,
      planAfter: sub.planId,
      eventTimestampMs: nowMs,
      receivedAtMs: nowMs,
    });

    await params.audit({
      actorUid: params.actorUid,
      actorEmail: params.actorEmail,
      action: 'BILLING_SUBSCRIPTION_CANCELED',
      targetId: params.org.organization.id,
      severity: 'HIGH',
      summary,
    });

    return sub;
  }

  async processWebhookRequest(params: {
    providerParam: string;
    rawBody: string;
    headers: IncomingHttpHeaders;
    resolveOrg: (orgId: string) => BillingHostOrgContext | undefined;
    resolveOrgByProviderRefs?: (refs: {
      provider: PaymentProviderId;
      providerSubscriptionId?: string;
      providerCustomerId?: string;
    }) => { org?: BillingHostOrgContext; ambiguous?: boolean } | undefined;
    appendOrgAudit: (
      org: BillingHostOrgContext,
      entry: {
        actorUid: string;
        actorEmail: string;
        action: string;
        targetId: string;
        severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
        summary: string;
      }
    ) => Promise<void>;
    nowMs?: number;
  }): Promise<{
    verified: VerifiedBillingWebhookEvent;
    duplicate: boolean;
    staleIgnored: boolean;
    subscription: OrgSubscriptionRecord;
  }> {
    const nowMs = params.nowMs ?? Date.now();
    const cleanProvider = params.providerParam.trim().toLowerCase();
    if (
      cleanProvider !== 'paddle' &&
      cleanProvider !== 'stripe' &&
      cleanProvider !== 'paypal' &&
      cleanProvider !== 'mock'
    ) {
      throw new BillingConfigurationError(
        'UNKNOWN_BILLING_PROVIDER',
        `Unknown billing provider "${params.providerParam}".`,
        400
      );
    }

    const adapter =
      cleanProvider === 'paddle'
        ? this.paddleAdapterFactory()
        : getProviderAdapter(cleanProvider);
    const verified = await adapter.verifyWebhook(params.rawBody, params.headers, nowMs);

    const dedupeKey = `${verified.provider}:${verified.providerEventId}`;
    let org: BillingHostOrgContext | undefined;
    if (verified.orgId) {
      org = params.resolveOrg(verified.orgId);
    } else if (params.resolveOrgByProviderRefs) {
      const refMatch = params.resolveOrgByProviderRefs({
        provider: verified.provider,
        providerSubscriptionId: verified.providerSubscriptionId,
        providerCustomerId: verified.providerCustomerId,
      });
      if (refMatch?.ambiguous) {
        throw new BillingConfigurationError(
          'AMBIGUOUS_TENANT_MAPPING',
          'Webhook matched multiple organizations by provider subscription or customer ID.',
          409
        );
      }
      org = refMatch?.org;
    }

    if (!org) {
      throw new BillingConfigurationError(
        verified.orgId ? 'ORG_NOT_FOUND' : 'MISSING_TENANT_METADATA',
        verified.orgId
          ? `Target organization "${verified.orgId}" not found for webhook.`
          : 'Webhook payload did not match an organization via custom_data.orgId or stored provider references.',
        verified.orgId ? 404 : 400
      );
    }

    if (this.processedWebhookEvents.has(dedupeKey)) {
      return {
        verified,
        duplicate: true,
        staleIgnored: false,
        subscription: org.billing.subscription,
      };
    }

    this.processedWebhookEvents.set(dedupeKey, nowMs);
    this.refreshSubscriptionLifecycle(org, nowMs);

    const sub = org.billing.subscription;
    const statusBefore = sub.status;
    const planBefore = sub.planId;
    const isStaleOutOfOrder =
      sub.lastWebhookEventAtMs > 0 && verified.eventTimestampMs < sub.lastWebhookEventAtMs;

    if (isStaleOutOfOrder) {
      org.billing.events.unshift({
        id: `bevt_${crypto.randomBytes(6).toString('hex')}`,
        orgId: org.organization.id,
        provider: verified.provider,
        providerEventId: verified.providerEventId,
        eventType: `${verified.canonicalType}:stale_ignored`,
        summary: `Ignored out-of-order stale webhook (${verified.rawEventType}, ts=${verified.eventTimestampMs} < latest=${sub.lastWebhookEventAtMs}).`,
        statusBefore,
        statusAfter: sub.status,
        planBefore,
        planAfter: sub.planId,
        eventTimestampMs: verified.eventTimestampMs,
        receivedAtMs: nowMs,
      });
      return {
        verified,
        duplicate: false,
        staleIgnored: true,
        subscription: sub,
      };
    }

    const cfg = this.getConfig();
    const targetPlan: SaasPlanId = verified.planId ?? sub.planId ?? 'STARTER';
    const targetCadence: BillingCadence = verified.cadence ?? sub.cadence ?? 'monthly';
    const periodLenMs = targetCadence === 'annual' ? YEAR_MS : MONTH_MS;

    if (verified.providerCustomerId) sub.providerCustomerId = verified.providerCustomerId;
    if (verified.providerSubscriptionId) sub.providerSubscriptionId = verified.providerSubscriptionId;
    if (verified.paymentMethodSummary) sub.lastPaymentMethodSummary = verified.paymentMethodSummary;
    sub.provider = verified.provider;
    sub.lastWebhookEventId = verified.providerEventId;
    sub.lastWebhookEventAtMs = verified.eventTimestampMs;
    sub.updatedAtMs = nowMs;

    let matchedCheckoutSession: BillingCheckoutSessionRecord | undefined;
    if (verified.checkoutSessionId) {
      matchedCheckoutSession = org.billing.checkoutSessions.get(verified.checkoutSessionId);
      if (matchedCheckoutSession) {
        matchedCheckoutSession.status =
          verified.canonicalType === 'invoice.payment_failed' ? 'failed' : 'completed';
        matchedCheckoutSession.completedAtMs = nowMs;
      }
    }

    let summary = `Processed ${verified.provider} webhook ${verified.rawEventType}.`;

    switch (verified.canonicalType) {
      case 'checkout.completed':
      case 'subscription.activated': {
        const isTrialing =
          typeof verified.trialEndsAtMs === 'number' && verified.trialEndsAtMs > nowMs;
        sub.planId = targetPlan;
        sub.cadence = targetCadence;
        sub.pendingPlanId = null;
        sub.cancelAtPeriodEnd = false;
        sub.canceledAtMs = null;
        sub.pastDueSinceMs = null;
        if (isTrialing) {
          sub.status = 'trialing';
          sub.trialMode = 'payment_method_required';
          sub.trialStartedAtMs = sub.trialStartedAtMs ?? verified.eventTimestampMs;
          sub.trialEndsAtMs = verified.trialEndsAtMs!;
          sub.currentPeriodStartMs = verified.eventTimestampMs;
          sub.currentPeriodEndMs = verified.trialEndsAtMs!;
          this.recordTrialClaim(
            org.organization.id,
            matchedCheckoutSession?.initiatedByUid ?? '',
            matchedCheckoutSession?.initiatedByEmail ?? '',
            nowMs
          );
        } else {
          sub.status = 'active';
          sub.currentPeriodStartMs = verified.currentPeriodStartMs ?? verified.eventTimestampMs;
          sub.currentPeriodEndMs =
            verified.currentPeriodEndMs ?? (sub.currentPeriodStartMs + periodLenMs);
          sub.lastPaymentStatus = 'succeeded';
        }
        const spec = getBillingPlanSpec(targetPlan);
        org.organization.plan = targetPlan;
        org.organization.retentionDays = spec.auditRetentionDays;
        org.organization.updatedAtMs = nowMs;

        const pricing = computePlanPricing(targetPlan, targetCadence);
        const chargedCents =
          typeof verified.amountCents === 'number'
            ? verified.amountCents
            : isTrialing
              ? 0
              : pricing.billedAmountCents ?? 0;
        if (!isTrialing && chargedCents > 0) {
          this.upsertInvoice(org, {
            id: `inv_${crypto.randomBytes(6).toString('hex')}`,
            orgId: org.organization.id,
            provider: verified.provider,
            providerInvoiceId:
              verified.providerInvoiceId || `inv_chk_${verified.providerEventId}`,
            subscriptionId: sub.providerSubscriptionId,
            planId: targetPlan,
            cadence: targetCadence,
            subtotalCents: verified.subtotalCents,
            taxCents: verified.taxCents,
            amountCents: chargedCents,
            currency: verified.currency || cfg.currency,
            paymentMethodSummary: verified.paymentMethodSummary ?? sub.lastPaymentMethodSummary,
            status: 'paid',
            description: `${spec.name} plan (${targetCadence}) activation`,
            periodStartMs: sub.currentPeriodStartMs ?? nowMs,
            periodEndMs: sub.currentPeriodEndMs ?? nowMs + periodLenMs,
            hostedInvoiceUrl: verified.hostedInvoiceUrl ?? null,
            createdAtMs: verified.eventTimestampMs,
          });
        }
        summary = `${isTrialing ? 'Trial' : 'Subscription'} activated for ${spec.name} (${targetCadence}) via ${verified.provider}.`;
        break;
      }

      case 'invoice.paid': {
        const effectivePlan = sub.pendingPlanId ?? targetPlan;
        const spec = getBillingPlanSpec(effectivePlan);
        const pricing = computePlanPricing(effectivePlan, targetCadence);
        sub.planId = effectivePlan;
        sub.pendingPlanId = null;
        sub.cadence = targetCadence;
        sub.status = 'active';
        sub.pastDueSinceMs = null;
        sub.cancelAtPeriodEnd = false;
        sub.lastPaymentStatus = 'succeeded';
        sub.currentPeriodStartMs = verified.currentPeriodStartMs ?? verified.eventTimestampMs;
        sub.currentPeriodEndMs =
          verified.currentPeriodEndMs ?? (sub.currentPeriodStartMs + periodLenMs);
        org.organization.plan = effectivePlan;
        org.organization.retentionDays = spec.auditRetentionDays;
        org.organization.updatedAtMs = nowMs;

        const amountCents =
          typeof verified.amountCents === 'number'
            ? verified.amountCents
            : pricing.billedAmountCents ?? 0;
        this.upsertInvoice(org, {
          id: `inv_${crypto.randomBytes(6).toString('hex')}`,
          orgId: org.organization.id,
          provider: verified.provider,
          providerInvoiceId: verified.providerInvoiceId || `inv_${verified.providerEventId}`,
          subscriptionId: sub.providerSubscriptionId,
          planId: effectivePlan,
          cadence: targetCadence,
          subtotalCents: verified.subtotalCents,
          taxCents: verified.taxCents,
          amountCents,
          currency: verified.currency || cfg.currency,
          paymentMethodSummary: verified.paymentMethodSummary ?? sub.lastPaymentMethodSummary,
          status: 'paid',
          description: `${spec.name} (${targetCadence}) subscription invoice`,
          periodStartMs: sub.currentPeriodStartMs,
          periodEndMs: sub.currentPeriodEndMs,
          hostedInvoiceUrl: verified.hostedInvoiceUrl ?? null,
          createdAtMs: verified.eventTimestampMs,
        });
        summary = `Verified payment for ${spec.name} (${targetCadence}) — ${formatCentsAmount(amountCents, verified.currency || cfg.currency)}.`;
        break;
      }

      case 'invoice.payment_failed':
      case 'subscription.past_due': {
        sub.status = 'past_due';
        sub.pastDueSinceMs = sub.pastDueSinceMs ?? verified.eventTimestampMs;
        sub.lastPaymentStatus = 'failed';
        const pricing = computePlanPricing(sub.planId, sub.cadence);
        if (verified.providerInvoiceId || verified.amountCents) {
          this.upsertInvoice(org, {
            id: `inv_${crypto.randomBytes(6).toString('hex')}`,
            orgId: org.organization.id,
            provider: verified.provider,
            providerInvoiceId: verified.providerInvoiceId || `inv_fail_${verified.providerEventId}`,
            subscriptionId: sub.providerSubscriptionId,
            planId: sub.planId,
            cadence: sub.cadence,
            amountCents: verified.amountCents ?? pricing.billedAmountCents ?? 0,
            currency: verified.currency || cfg.currency,
            status: 'failed',
            description: `Payment failed for ${getBillingPlanSpec(sub.planId).name} renewal`,
            periodStartMs: sub.currentPeriodStartMs ?? verified.eventTimestampMs,
            periodEndMs: sub.currentPeriodEndMs ?? verified.eventTimestampMs + periodLenMs,
            hostedInvoiceUrl: verified.hostedInvoiceUrl ?? null,
            createdAtMs: verified.eventTimestampMs,
          });
        }
        summary = `Payment failed; subscription moved to past_due.`;
        break;
      }

      case 'subscription.updated': {
        sub.planId = targetPlan;
        sub.cadence = targetCadence;
        if (sub.pendingPlanId && sub.pendingPlanId === targetPlan) {
          sub.pendingPlanId = null;
        }
        if (verified.remoteStatus === 'active') {
          sub.status = 'active';
          sub.pastDueSinceMs = null;
          sub.trialEndsAtMs = null;
        } else if (verified.remoteStatus === 'trialing') {
          sub.status = 'trialing';
          if (verified.trialEndsAtMs) sub.trialEndsAtMs = verified.trialEndsAtMs;
        }
        if (verified.cancelAtPeriodEnd !== undefined) {
          sub.cancelAtPeriodEnd = verified.cancelAtPeriodEnd;
        }
        if (verified.currentPeriodStartMs) sub.currentPeriodStartMs = verified.currentPeriodStartMs;
        if (verified.currentPeriodEndMs) sub.currentPeriodEndMs = verified.currentPeriodEndMs;
        const spec = getBillingPlanSpec(targetPlan);
        org.organization.plan = targetPlan;
        org.organization.retentionDays = spec.auditRetentionDays;
        org.organization.updatedAtMs = nowMs;
        summary = `Updated subscription to ${spec.name} (${targetCadence}, status=${sub.status}).`;
        break;
      }

      case 'subscription.canceled': {
        if (verified.cancelAtPeriodEnd) {
          sub.cancelAtPeriodEnd = true;
          sub.canceledAtMs = verified.eventTimestampMs;
          summary = `Subscription set to cancel at end of billing period.`;
        } else {
          sub.status = 'canceled';
          sub.cancelAtPeriodEnd = false;
          sub.canceledAtMs = verified.eventTimestampMs;
          summary = `Subscription canceled via ${verified.provider} webhook.`;
        }
        break;
      }

      case 'invoice.refunded': {
        sub.lastPaymentStatus = 'refunded';
        const refundCents = verified.refundedAmountCents ?? verified.amountCents ?? 0;
        const existingInv = verified.providerInvoiceId
          ? org.billing.invoices.find((i) => i.providerInvoiceId === verified.providerInvoiceId)
          : org.billing.invoices.find((i) => i.status === 'paid');
        if (existingInv) {
          existingInv.status = 'refunded';
          existingInv.refundedAmountCents = refundCents || existingInv.amountCents;
        } else {
          this.upsertInvoice(org, {
            id: `inv_${crypto.randomBytes(6).toString('hex')}`,
            orgId: org.organization.id,
            provider: verified.provider,
            providerInvoiceId: verified.providerInvoiceId || `inv_ref_${verified.providerEventId}`,
            subscriptionId: sub.providerSubscriptionId,
            planId: sub.planId,
            cadence: sub.cadence,
            amountCents: refundCents,
            refundedAmountCents: refundCents,
            currency: verified.currency || cfg.currency,
            status: 'refunded',
            description: `Refund processed for ${getBillingPlanSpec(sub.planId).name}`,
            periodStartMs: sub.currentPeriodStartMs ?? verified.eventTimestampMs,
            periodEndMs: sub.currentPeriodEndMs ?? verified.eventTimestampMs,
            hostedInvoiceUrl: null,
            createdAtMs: verified.eventTimestampMs,
          });
        }
        summary = `Recorded refund of $${((refundCents || existingInv?.amountCents || 0) / 100).toFixed(2)} ${verified.currency || cfg.currency}.`;
        break;
      }
    }

    org.billing.events.unshift({
      id: `bevt_${crypto.randomBytes(6).toString('hex')}`,
      orgId: org.organization.id,
      provider: verified.provider,
      providerEventId: verified.providerEventId,
      eventType: verified.canonicalType,
      summary,
      statusBefore,
      statusAfter: sub.status,
      planBefore,
      planAfter: sub.planId,
      eventTimestampMs: verified.eventTimestampMs,
      receivedAtMs: nowMs,
    });

    await params.appendOrgAudit(org, {
      actorUid: `billing:${verified.provider}`,
      actorEmail: `${verified.provider}-webhook@sentinel.billing`,
      action: `BILLING_${verified.canonicalType.replace('.', '_').toUpperCase()}`,
      targetId: verified.providerEventId,
      severity:
        verified.canonicalType === 'invoice.payment_failed' ||
        verified.canonicalType === 'subscription.past_due'
          ? 'HIGH'
          : 'LOW',
      summary,
    });

    return {
      verified,
      duplicate: false,
      staleIgnored: false,
      subscription: sub,
    };
  }

  private upsertInvoice(org: BillingHostOrgContext, invoice: BillingInvoiceRecord): void {
    const normalized: BillingInvoiceRecord = {
      ...invoice,
      currency: normalizeCurrencyCode(invoice.currency, 'USD'),
    };
    const existing = org.billing.invoices.find(
      (i) => i.providerInvoiceId === normalized.providerInvoiceId
    );
    if (existing) return;
    org.billing.invoices.unshift(normalized);
    if (org.billing.invoices.length > 200) org.billing.invoices.pop();
  }

  async simulateSandboxEvent(params: {
    org: BillingHostOrgContext;
    action:
      | 'complete_checkout'
      | 'fail_checkout'
      | 'renew'
      | 'payment_failed'
      | 'refund_latest'
      | 'expire_trial'
      | 'cancel_immediate';
    checkoutSessionId?: string;
    actorUid: string;
    actorEmail: string;
    appendOrgAudit: (
      org: BillingHostOrgContext,
      entry: {
        actorUid: string;
        actorEmail: string;
        action: string;
        targetId: string;
        severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
        summary: string;
      }
    ) => Promise<void>;
    nowMs?: number;
  }) {
    if (process.env.NODE_ENV === 'production') {
      throw new BillingConfigurationError(
        'MOCK_DISABLED_IN_PRODUCTION',
        'Sandbox billing simulation is strictly disabled in production.',
        403
      );
    }
    const cfg = this.getConfig();
    if (cfg.providerId !== 'mock') {
      throw new BillingConfigurationError(
        'SANDBOX_SIMULATION_REQUIRES_MOCK_PROVIDER',
        `Sandbox simulation requires active provider "mock" (currently "${cfg.providerId}").`,
        400
      );
    }

    const nowMs = params.nowMs ?? Date.now();
    const mockAdapter = new MockSandboxProviderAdapter();

    if (params.action === 'expire_trial') {
      const sub = params.org.billing.subscription;
      if (sub.status !== 'trialing') {
        throw new BillingConfigurationError(
          'NO_ACTIVE_TRIAL',
          'Organization is not currently in a free trial.',
          409
        );
      }
      sub.trialEndsAtMs = nowMs - 1000;
      this.refreshSubscriptionLifecycle(params.org, nowMs);
      await params.appendOrgAudit(params.org, {
        actorUid: params.actorUid,
        actorEmail: params.actorEmail,
        action: 'BILLING_TRIAL_EXPIRED',
        targetId: params.org.organization.id,
        severity: 'MEDIUM',
        summary: `7-day free trial transitioned to expired state.`,
      });
      return { simulated: true, subscription: sub };
    }

    let eventType: CanonicalBillingEventType;
    let planId: SaasPlanId = params.org.billing.subscription.planId;
    let cadence: BillingCadence = params.org.billing.subscription.cadence;
    let trialEndsAtMs: number | null | undefined;
    let amountCents: number | undefined;
    let providerInvoiceId: string | undefined;
    const checkoutSessionId = params.checkoutSessionId;

    if (params.action === 'complete_checkout' || params.action === 'fail_checkout') {
      const session = checkoutSessionId
        ? params.org.billing.checkoutSessions.get(checkoutSessionId)
        : Array.from(params.org.billing.checkoutSessions.values()).find(
            (s) => s.status === 'pending'
          );
      if (!session) {
        throw new BillingConfigurationError(
          'CHECKOUT_SESSION_NOT_FOUND',
          'No pending checkout session found to simulate.',
          404
        );
      }
      planId = session.targetPlanId;
      cadence = session.cadence;
      if (params.action === 'fail_checkout') {
        eventType = 'invoice.payment_failed';
        amountCents = session.amountCents;
      } else {
        eventType = 'checkout.completed';
        if (session.startWithTrial) {
          const caps = this.getCapabilities();
          const days = caps.companyTrialDays || cfg.trialDays || 7;
          trialEndsAtMs = nowMs + days * 86_400_000;
          amountCents = 0;
          this.recordTrialClaim(
            params.org.organization.id,
            params.actorUid,
            params.actorEmail,
            nowMs
          );
        } else {
          amountCents = session.amountCents;
        }
      }
    } else if (params.action === 'renew') {
      eventType = 'invoice.paid';
      amountCents =
        computePlanPricing(planId, cadence).billedAmountCents ?? 0;
    } else if (params.action === 'payment_failed') {
      eventType = 'invoice.payment_failed';
    } else if (params.action === 'refund_latest') {
      const latestPaid = params.org.billing.invoices.find((i) => i.status === 'paid');
      if (!latestPaid) {
        throw new BillingConfigurationError(
          'NO_PAID_INVOICE_TO_REFUND',
          'No paid invoice exists to refund.',
          409
        );
      }
      eventType = 'invoice.refunded';
      providerInvoiceId = latestPaid.providerInvoiceId;
      amountCents = latestPaid.amountCents;
    } else {
      eventType = 'subscription.canceled';
    }

    const payload = JSON.stringify({
      id: `mevt_${crypto.randomBytes(6).toString('hex')}`,
      type: eventType,
      eventTimestampMs: nowMs,
      orgId: params.org.organization.id,
      planId,
      cadence,
      providerCustomerId:
        params.org.billing.subscription.providerCustomerId ||
        `mock_cus_${params.org.organization.id}`,
      providerSubscriptionId:
        params.org.billing.subscription.providerSubscriptionId ||
        `mock_sub_${params.org.organization.id}`,
      providerInvoiceId,
      amountCents,
      trialEndsAtMs,
      checkoutSessionId,
    });
    const sigHeader = mockAdapter.signWebhookPayload(payload, nowMs);

    const processed = await this.processWebhookRequest({
      providerParam: 'mock',
      rawBody: payload,
      headers: { 'x-sentinel-mock-signature': sigHeader },
      resolveOrg: () => params.org,
      appendOrgAudit: params.appendOrgAudit,
      nowMs,
    });

    return {
      simulated: true,
      subscription: processed.subscription,
      eventType,
    };
  }
}
