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
  type TrialEligibilityRecord,
} from '../../src/lib/billingDomain.ts';
import type { AuditLogRecord, OrganizationRecord, SaasPlanId } from '../../src/lib/sentinelEngine.ts';
import {
  BillingConfigurationError,
  PayPalProviderAdapter,
  getBillingConfigFromEnv,
  sanitizeCapabilitiesForPublic,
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
    private readonly paypalAdapterFactory: () => PayPalProviderAdapter = () =>
      new PayPalProviderAdapter()
  ) {}

  getConfig() {
    return getBillingConfigFromEnv();
  }

  getCapabilities(): ProviderCapabilitySnapshot {
    const cfg = this.getConfig();
    return this.paypalAdapterFactory().getCapabilities({
      trialDays: cfg.trialDays,
      annualDiscountPct: cfg.annualDiscountPct,
      defaultTrialMode: cfg.defaultTrialMode,
    });
  }

  getCatalog() {
    const cfg = this.getConfig();
    const rawCapabilities = this.getCapabilities();
    const capabilities = sanitizeCapabilitiesForPublic(rawCapabilities);
    const plans = BILLING_PLANS.map((plan) => {
      let purchasable = rawCapabilities.commercial.purchasingEnabled;
      if (rawCapabilities.checkoutArchitecture === 'subscriptions_api') {
        const planMappings = rawCapabilities.commercial.planMappings.filter(
          (m) => m.planId === plan.id
        );
        purchasable =
          rawCapabilities.commercial.purchasingEnabled &&
          planMappings.length > 0 &&
          planMappings.every(
            (m) =>
              m.configured &&
              !m.verificationError &&
              m.matchesProposedPrice !== false &&
              (m.paypalPlanStatus == null || m.paypalPlanStatus === 'ACTIVE')
          );
      }
      return {
        ...plan,
        purchasable,
        trialAllowed: plan.id === 'COMPANY' && capabilities.companyTrialEnabled,
        monthlyPricing: computePlanPricing(plan.id, 'monthly'),
        annualPricing: computePlanPricing(plan.id, 'annual'),
      };
    });
    return {
      currency: cfg.currency,
      trialDays: capabilities.companyTrialEnabled ? capabilities.companyTrialDays : 0,
      annualDiscountPct: cfg.annualDiscountPct,
      defaultTrialMode: cfg.defaultTrialMode,
      capabilities,
      plans,
    };
  }

  async verifyPayPalCatalog(opts?: { originUrl?: string; isServerless?: boolean }) {
    const adapter = this.paypalAdapterFactory();
    const report = await adapter.verifyCatalogPlans(opts);
    return {
      ...report,
      capabilities: this.getCapabilities(),
    };
  }

  async provisionPayPalPlans(opts?: { originUrl?: string; isServerless?: boolean }) {
    const adapter = this.paypalAdapterFactory();
    const result = await adapter.provisionLivePlans(opts);
    return {
      ...result,
      planMappings: result.report.planMappings,
      capabilities: this.getCapabilities(),
    };
  }

  async registerPayPalWebhook(opts: { publicOriginUrl: string; isServerless?: boolean }) {
    const adapter = this.paypalAdapterFactory();
    const result = await adapter.registerPayPalWebhook(opts);
    return {
      ...result,
      planMappings: result.report.planMappings,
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
    return this.paypalAdapterFactory().previewPricing(params);
  }

  exportGlobalSnapshot(): PersistedBillingGlobalSnapshot {
    const now = Date.now();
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
          provider: 'paypal',
          currency: normalizeCurrencyCode(s.currency, 'USD'),
        });
      }
      const normalizedSubPlan =
        snap.subscription.status === 'none' ? 'STARTER' : snap.subscription.planId;
      return {
        subscription: {
          ...snap.subscription,
          planId: normalizedSubPlan,
          provider: snap.subscription.provider ? 'paypal' : null,
        },
        invoices: Array.isArray(snap.invoices)
          ? snap.invoices.map((inv) => ({
              ...inv,
              provider: 'paypal',
              currency: normalizeCurrencyCode(inv.currency, 'USD'),
            }))
          : [],
        events: Array.isArray(snap.events) ? snap.events : [],
        checkoutSessions: sessions,
      };
    }
    const safeInitialPlan = initialStatus === 'none' ? 'STARTER' : org.plan || 'STARTER';
    return {
      subscription: createInitialSubscriptionRecord(
        org.id,
        safeInitialPlan,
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
          'Free trials are disabled on Starter and Professional. A 7-day Company trial is available only when explicitly enabled by an administrator and configured in PayPal.',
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
        provider: 'paypal',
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
        provider: 'paypal',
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
    nowMs = Date.now(),
    opts?: { includeAdminDiagnostics?: boolean }
  ) {
    this.refreshSubscriptionLifecycle(org, nowMs);
    const sub = org.billing.subscription;
    const entitlements = evaluateSubscriptionEntitlements(sub, org.organization.plan, nowMs);
    const trialCountdown = computeRemainingTrialMs(sub, nowMs);
    const eligibility = this.checkTrialEligibility(org, actorUid, actorEmail);
    const rawCapabilities = this.getCapabilities();
    const capabilities = opts?.includeAdminDiagnostics
      ? rawCapabilities
      : sanitizeCapabilitiesForPublic(rawCapabilities);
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

  async requestTrialActivation(params: {
    org: BillingHostOrgContext;
    planId: SaasPlanId;
  }) {
    if (params.planId !== 'COMPANY') {
      throw new BillingConfigurationError(
        'TRIAL_NOT_AVAILABLE_FOR_PLAN',
        'Starter ($39/mo) and Professional ($129/mo or $1,290/yr) do not include a free trial.',
        400
      );
    }
    const caps = this.getCapabilities();
    if (!caps.companyTrialEnabled || caps.companyTrialDays !== 7) {
      throw new BillingConfigurationError(
        'TRIAL_NOT_ENABLED',
        'The 7-day Company trial requires explicit administrator approval (PAYPAL_COMPANY_TRIAL_APPROVED=true and PAYPAL_COMPANY_TRIAL_DAYS=7) and a PayPal plan trial cycle.',
        403
      );
    }
    throw new BillingConfigurationError(
      'PAYMENT_METHOD_REQUIRED_FOR_TRIAL',
      'Company trials must be initiated and approved inside PayPal Subscriptions Checkout.',
      400
    );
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
          '7-day Company trial is only available when explicitly approved by an administrator and configured in PayPal.',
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

    const existingPending = Array.from(params.org.billing.checkoutSessions.values())
      .filter(
        (s) =>
          s.status === 'pending' &&
          s.provider === 'paypal' &&
          s.targetPlanId === params.planId &&
          s.cadence === params.cadence &&
          s.startWithTrial === params.startWithTrial &&
          s.expiresAtMs > nowMs &&
          nowMs - s.createdAtMs < 15_000 &&
          Boolean(s.paypalSubscriptionId)
      )
      .sort((a, b) => b.createdAtMs - a.createdAtMs)[0];
    if (existingPending) {
      return existingPending;
    }

    const adapter = this.paypalAdapterFactory();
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
      provider: 'paypal',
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
      paypalSubscriptionId: result.paypalSubscriptionId ?? null,
      paypalPlanId: result.paypalPlanId ?? null,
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
      summary: `Created PayPal subscription checkout session for ${params.planId} (${params.cadence}, trial=${params.startWithTrial}).`,
    });

    return session;
  }

  async verifyAndSyncPayPalSubscription(params: {
    org: BillingHostOrgContext;
    subscriptionId: string;
    sessionId?: string;
    actorUid: string;
    actorEmail: string;
    audit: BillingAuditAppender;
    nowMs?: number;
  }): Promise<{
    verified: boolean;
    activated: boolean;
    remoteStatus: string;
    subscription: OrgSubscriptionRecord;
  }> {
    const nowMs = params.nowMs ?? Date.now();
    this.refreshSubscriptionLifecycle(params.org, nowMs);
    const adapter = this.paypalAdapterFactory();
    const details = await adapter.getSubscriptionDetails(params.subscriptionId);

    const expectedSession = params.sessionId
      ? params.org.billing.checkoutSessions.get(params.sessionId)
      : Array.from(params.org.billing.checkoutSessions.values()).find(
          (s) => s.paypalSubscriptionId === details.id
        );

    const orgMatchesCustomId = details.orgId && details.orgId === params.org.organization.id;
    const orgMatchesSession = Boolean(expectedSession && expectedSession.orgId === params.org.organization.id);
    const orgMatchesExistingSub =
      params.org.billing.subscription.providerSubscriptionId === details.id;

    if (!orgMatchesCustomId && !orgMatchesSession && !orgMatchesExistingSub) {
      throw new BillingConfigurationError(
        'SUBSCRIPTION_OWNERSHIP_UNVERIFIED',
        'PayPal subscription does not belong to this organization.',
        403
      );
    }

    if (!details.planId || !details.cadence) {
      throw new BillingConfigurationError(
        'UNMAPPED_PAYPAL_PLAN',
        `PayPal subscription plan "${details.paypalPlanId}" is not mapped to any SENTINEL tier.`,
        400
      );
    }

    const sub = params.org.billing.subscription;
    const prevStatus = sub.status;
    const prevPlan = sub.planId;
    sub.provider = 'paypal';
    sub.providerSubscriptionId = details.id;
    if (details.providerCustomerId) sub.providerCustomerId = details.providerCustomerId;
    sub.lastPaymentMethodSummary = 'PayPal';
    sub.updatedAtMs = nowMs;

    if (details.remoteStatus === 'APPROVAL_PENDING' || details.remoteStatus === 'APPROVED') {
      return {
        verified: true,
        activated: false,
        remoteStatus: details.remoteStatus,
        subscription: sub,
      };
    }

    if (details.remoteStatus === 'SUSPENDED' || details.remoteStatus === 'CANCELLED' || details.remoteStatus === 'EXPIRED') {
      sub.status =
        details.remoteStatus === 'SUSPENDED'
          ? 'suspended'
          : details.remoteStatus === 'CANCELLED'
            ? 'canceled'
            : 'expired';
      if (details.remoteStatus === 'CANCELLED') {
        sub.canceledAtMs = sub.canceledAtMs ?? nowMs;
      }
      return {
        verified: true,
        activated: false,
        remoteStatus: details.remoteStatus,
        subscription: sub,
      };
    }

    // PayPal server confirmed status === 'ACTIVE'
    const caps = this.getCapabilities();
    const isVerifiedTrial =
      details.inTrial &&
      details.planId === 'COMPANY' &&
      caps.companyTrialEnabled &&
      this.checkTrialEligibility(params.org, params.actorUid, params.actorEmail).eligible;

    const hasVerifiedPayment =
      typeof details.lastPaymentAmountCents === 'number' && details.lastPaymentAmountCents > 0;

    if (!isVerifiedTrial && !hasVerifiedPayment && details.remoteStatus === 'ACTIVE') {
      // PayPal ACTIVE subscription verified directly from PayPal REST API
      // (Trial with $0 initial payment or active agreement where initial capture is settling via PAYMENT.SALE.COMPLETED)
    }

    const spec = getBillingPlanSpec(details.planId);
    const periodLenMs = details.cadence === 'annual' ? YEAR_MS : MONTH_MS;

    sub.planId = details.planId;
    sub.cadence = details.cadence;
    sub.pendingPlanId = null;
    sub.cancelAtPeriodEnd = false;
    sub.canceledAtMs = null;
    sub.pastDueSinceMs = null;

    if (isVerifiedTrial) {
      sub.status = 'trialing';
      sub.trialMode = 'payment_method_required';
      sub.trialStartedAtMs = sub.trialStartedAtMs ?? nowMs;
      sub.trialEndsAtMs = details.trialEndsAtMs ?? nowMs + caps.companyTrialDays * 86_400_000;
      sub.currentPeriodStartMs = details.currentPeriodStartMs ?? nowMs;
      sub.currentPeriodEndMs = sub.trialEndsAtMs;
      this.recordTrialClaim(params.org.organization.id, params.actorUid, params.actorEmail, nowMs);
    } else {
      sub.status = 'active';
      sub.trialEndsAtMs = null;
      sub.currentPeriodStartMs = details.currentPeriodStartMs ?? nowMs;
      sub.currentPeriodEndMs = details.currentPeriodEndMs ?? nowMs + periodLenMs;
      if (hasVerifiedPayment) {
        sub.lastPaymentStatus = 'succeeded';
      }
    }

    params.org.organization.plan = details.planId;
    params.org.organization.retentionDays = spec.auditRetentionDays;
    params.org.organization.updatedAtMs = nowMs;

    if (expectedSession && expectedSession.status === 'pending') {
      expectedSession.status = 'completed';
      expectedSession.completedAtMs = nowMs;
    }

    if (hasVerifiedPayment && details.lastPaymentAmountCents! > 0) {
      const paymentTs = details.lastPaymentTimeMs ?? nowMs;
      this.upsertInvoice(params.org, {
        id: `inv_${crypto.randomBytes(6).toString('hex')}`,
        orgId: params.org.organization.id,
        provider: 'paypal',
        providerInvoiceId: `pp_sub_${details.id}_${paymentTs}`,
        subscriptionId: details.id,
        planId: details.planId,
        cadence: details.cadence,
        amountCents: details.lastPaymentAmountCents!,
        currency: details.lastPaymentCurrency || 'USD',
        paymentMethodSummary: 'PayPal',
        status: 'paid',
        description: `${spec.name} (${details.cadence}) PayPal subscription payment`,
        periodStartMs: sub.currentPeriodStartMs ?? nowMs,
        periodEndMs: sub.currentPeriodEndMs ?? nowMs + periodLenMs,
        hostedInvoiceUrl: null,
        createdAtMs: paymentTs,
      });
    }

    params.org.billing.events.unshift({
      id: `bevt_${crypto.randomBytes(6).toString('hex')}`,
      orgId: params.org.organization.id,
      provider: 'paypal',
      providerEventId: `pp_verify_${details.id}_${nowMs}`,
      eventType: 'subscription.server_verified',
      summary: `Server-verified PayPal subscription ${details.id} (${spec.name}, status=${sub.status}).`,
      statusBefore: prevStatus,
      statusAfter: sub.status,
      planBefore: prevPlan,
      planAfter: sub.planId,
      eventTimestampMs: nowMs,
      receivedAtMs: nowMs,
    });

    await params.audit({
      actorUid: params.actorUid,
      actorEmail: params.actorEmail,
      action: 'BILLING_PAYPAL_SUBSCRIPTION_VERIFIED',
      targetId: details.id,
      severity: 'LOW',
      summary: `Verified PayPal subscription ${details.id} on ${spec.name} (${sub.status}).`,
    });

    return {
      verified: true,
      activated: sub.status === 'active' || sub.status === 'trialing',
      remoteStatus: details.remoteStatus,
      subscription: sub,
    };
  }

  async verifyAndSyncPayPalOrder(params: {
    org: BillingHostOrgContext;
    orderOrCaptureId: string;
    actorUid: string;
    actorEmail: string;
    audit: BillingAuditAppender;
    ensurePaymentUnclaimed?: (refs: string[]) => Promise<void>;
    nowMs?: number;
  }): Promise<{
    verified: boolean;
    activated: boolean;
    remoteStatus: string;
    orderId: string;
    captureId: string | null;
    subscription: OrgSubscriptionRecord;
  }> {
    const nowMs = params.nowMs ?? Date.now();
    this.refreshSubscriptionLifecycle(params.org, nowMs);
    const adapter = this.paypalAdapterFactory();
    const details = await adapter.getOrderOrCaptureDetails(params.orderOrCaptureId);

    if (details.orgId && details.orgId !== params.org.organization.id) {
      throw new BillingConfigurationError(
        'PAYMENT_OWNERSHIP_UNVERIFIED',
        'PayPal order or capture custom_id belongs to a different organization.',
        403
      );
    }

    const candidateRefs = Array.from(
      new Set([details.orderId, details.captureId].filter((v): v is string => Boolean(v)))
    );
    if (params.ensurePaymentUnclaimed && candidateRefs.length > 0) {
      await params.ensurePaymentUnclaimed(candidateRefs);
    }

    const refundedPriorMatch = params.org.billing.invoices.some(
      (inv) =>
        inv.status === 'refunded' &&
        (inv.providerInvoiceId === details.orderId ||
          (details.captureId && inv.providerInvoiceId === details.captureId) ||
          inv.subscriptionId === details.orderId)
    );
    if (refundedPriorMatch) {
      throw new BillingConfigurationError(
        'PAYMENT_REFUNDED',
        'This PayPal payment has been refunded or reversed and cannot activate a subscription.',
        409
      );
    }

    const sub = params.org.billing.subscription;
    if (!details.isCompleted) {
      return {
        verified: true,
        activated: false,
        remoteStatus: details.remoteStatus,
        orderId: details.orderId,
        captureId: details.captureId,
        subscription: sub,
      };
    }

    if (details.currency !== 'USD' || !details.planId || !details.cadence) {
      throw new BillingConfigurationError(
        'UNMAPPED_PAYPAL_PAYMENT',
        `Completed PayPal payment (${details.amountCents !== null ? (details.amountCents / 100).toFixed(2) : 'unknown'} ${details.currency}) does not match any active SENTINEL tier ($39, $129, $1,290, or $3,600 USD).`,
        400
      );
    }

    const prevStatus = sub.status;
    const prevPlan = sub.planId;
    const spec = getBillingPlanSpec(details.planId);
    const periodLenMs = details.cadence === 'annual' ? YEAR_MS : MONTH_MS;

    sub.provider = 'paypal';
    sub.providerSubscriptionId = details.orderId;
    if (details.providerCustomerId) sub.providerCustomerId = details.providerCustomerId;
    sub.planId = details.planId;
    sub.cadence = details.cadence;
    sub.pendingPlanId = null;
    sub.status = 'active';
    sub.trialEndsAtMs = null;
    sub.cancelAtPeriodEnd = false;
    sub.canceledAtMs = null;
    sub.pastDueSinceMs = null;
    sub.lastPaymentStatus = 'succeeded';
    sub.lastPaymentMethodSummary = 'PayPal Hosted Button';
    sub.currentPeriodStartMs = details.paidAtMs;
    sub.currentPeriodEndMs = details.paidAtMs + periodLenMs;
    sub.updatedAtMs = nowMs;

    params.org.organization.plan = details.planId;
    params.org.organization.retentionDays = spec.auditRetentionDays;
    params.org.organization.updatedAtMs = nowMs;

    const invoiceRef = details.captureId || details.orderId;
    this.upsertInvoice(params.org, {
      id: `inv_${crypto.randomBytes(6).toString('hex')}`,
      orgId: params.org.organization.id,
      provider: 'paypal',
      providerInvoiceId: invoiceRef,
      subscriptionId: details.orderId,
      planId: details.planId,
      cadence: details.cadence,
      amountCents: details.amountCents ?? computePlanPricing(details.planId, details.cadence).billedAmountCents ?? 0,
      currency: details.currency,
      paymentMethodSummary: 'PayPal Hosted Button',
      status: 'paid',
      description: `${spec.name} (${details.cadence}) PayPal Hosted Button payment`,
      periodStartMs: sub.currentPeriodStartMs,
      periodEndMs: sub.currentPeriodEndMs,
      hostedInvoiceUrl: null,
      createdAtMs: details.paidAtMs,
    });

    params.org.billing.events.unshift({
      id: `bevt_${crypto.randomBytes(6).toString('hex')}`,
      orgId: params.org.organization.id,
      provider: 'paypal',
      providerEventId: `pp_order_verify_${invoiceRef}_${nowMs}`,
      eventType: 'order.server_verified',
      summary: `Server-verified PayPal Hosted Button payment ${invoiceRef} for ${spec.name} (${details.cadence}).`,
      statusBefore: prevStatus,
      statusAfter: sub.status,
      planBefore: prevPlan,
      planAfter: sub.planId,
      eventTimestampMs: details.paidAtMs,
      receivedAtMs: nowMs,
    });

    await params.audit({
      actorUid: params.actorUid,
      actorEmail: params.actorEmail,
      action: 'BILLING_PAYPAL_ORDER_VERIFIED',
      targetId: invoiceRef,
      severity: 'LOW',
      summary: `Verified PayPal Hosted Button payment ${invoiceRef} (${spec.name}, ${details.cadence}).`,
    });

    return {
      verified: true,
      activated: true,
      remoteStatus: details.remoteStatus,
      orderId: details.orderId,
      captureId: details.captureId,
      subscription: sub,
    };
  }

  async syncRemoteSubscriptionIfBound(params: {
    org: BillingHostOrgContext;
    actorUid: string;
    actorEmail: string;
    audit: BillingAuditAppender;
    nowMs?: number;
  }): Promise<{ synced: boolean; remoteStatus?: string }> {
    const subId = params.org.billing.subscription.providerSubscriptionId;
    if (!subId || !this.getCapabilities().configured) {
      return { synced: false };
    }
    const result = await this.verifyAndSyncPayPalSubscription({
      org: params.org,
      subscriptionId: subId,
      actorUid: params.actorUid,
      actorEmail: params.actorEmail,
      audit: params.audit,
      nowMs: params.nowMs,
    });
    return { synced: result.verified, remoteStatus: result.remoteStatus };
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
        `Cannot switch plans directly while subscription status is "${sub.status}". Complete PayPal checkout first.`,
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

    if (!sub.providerSubscriptionId) {
      throw new BillingConfigurationError(
        'MISSING_PAYPAL_SUBSCRIPTION',
        'No active PayPal subscription ID is bound to this workspace.',
        409
      );
    }

    const prevPlan = sub.planId;
    const prevStatus = sub.status;
    const upgrade = isPlanUpgrade(prevPlan, params.targetPlanId);

    const revision = await this.paypalAdapterFactory().reviseRemoteSubscriptionPlan({
      providerSubscriptionId: sub.providerSubscriptionId,
      planId: params.targetPlanId,
      cadence: nextCadence,
    });

    if (revision.approvalRequiredUrl) {
      sub.pendingPlanId = params.targetPlanId;
      sub.updatedAtMs = nowMs;
      return {
        subscription: sub,
        changeType: 'approval_required' as const,
        approvalUrl: revision.approvalRequiredUrl,
        invoice: null,
      };
    }

    const authoritativePlan = revision.subscription?.planId ?? params.targetPlanId;
    const authoritativeCadence = revision.subscription?.cadence ?? nextCadence;
    const authoritativeSpec = getBillingPlanSpec(authoritativePlan);

    sub.planId = authoritativePlan;
    sub.pendingPlanId = null;
    sub.cadence = authoritativeCadence;
    if (revision.subscription?.currentPeriodStartMs) {
      sub.currentPeriodStartMs = revision.subscription.currentPeriodStartMs;
    }
    if (revision.subscription?.currentPeriodEndMs) {
      sub.currentPeriodEndMs = revision.subscription.currentPeriodEndMs;
    }
    sub.updatedAtMs = nowMs;
    params.org.organization.plan = authoritativePlan;
    params.org.organization.retentionDays = authoritativeSpec.auditRetentionDays;
    params.org.organization.updatedAtMs = nowMs;

    params.org.billing.events.unshift({
      id: `bevt_${crypto.randomBytes(6).toString('hex')}`,
      orgId: params.org.organization.id,
      provider: 'paypal',
      providerEventId: `pp_plan_rev_${nowMs}`,
      eventType: upgrade ? 'subscription.upgraded' : 'subscription.downgraded',
      summary: `${upgrade ? 'Upgraded' : 'Changed'} PayPal subscription from ${prevPlan} to ${authoritativePlan} (${authoritativeCadence}).`,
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
      summary: `${upgrade ? 'Upgraded' : 'Downgraded'} PayPal subscription from ${prevPlan} to ${authoritativePlan} (${authoritativeCadence}).`,
    });

    return {
      subscription: sub,
      changeType: upgrade ? ('upgraded' as const) : ('downgraded' as const),
      approvalUrl: null,
      invoice: null,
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
    if (sub.providerSubscriptionId && /^I-/i.test(sub.providerSubscriptionId)) {
      await this.paypalAdapterFactory().cancelRemoteSubscription({
        providerSubscriptionId: sub.providerSubscriptionId,
        reason: params.reason,
      });
    }

    // Cancel workspace subscription access and clear any pending plan revision
    sub.status = 'canceled';
    sub.cancelAtPeriodEnd = false;
    sub.canceledAtMs = nowMs;
    sub.pendingPlanId = null;
    sub.updatedAtMs = nowMs;

    const summary = `Canceled PayPal subscription (${params.reason || 'Admin requested'}).`;

    params.org.billing.events.unshift({
      id: `bevt_${crypto.randomBytes(6).toString('hex')}`,
      orgId: params.org.organization.id,
      provider: 'paypal',
      providerEventId: `pp_cancel_${nowMs}`,
      eventType: 'subscription.canceled',
      summary,
      statusBefore: prevStatus,
      statusAfter: 'canceled',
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
    const adapter = this.paypalAdapterFactory();
    const verified = await adapter.verifyWebhook(params.rawBody, params.headers, nowMs);

    const dedupeKey = `${verified.provider}:${verified.providerEventId}`;
    let org: BillingHostOrgContext | undefined;

    if (verified.orgId) {
      org = params.resolveOrg(verified.orgId);
      if (org && verified.providerSubscriptionId && params.resolveOrgByProviderRefs) {
        const refMatch = params.resolveOrgByProviderRefs({
          provider: verified.provider,
          providerSubscriptionId: verified.providerSubscriptionId,
        });
        if (refMatch?.ambiguous) {
          throw new BillingConfigurationError(
            'AMBIGUOUS_TENANT_MAPPING',
            'PayPal subscription reference is associated with multiple SENTINEL organizations.',
            409
          );
        }
        if (refMatch?.org && refMatch.org.organization.id !== org.organization.id) {
          throw new BillingConfigurationError(
            'SUBSCRIPTION_TENANT_MISMATCH',
            'PayPal subscription ID belongs to a different SENTINEL organization.',
            409
          );
        }
      }
    } else if (params.resolveOrgByProviderRefs) {
      const refMatch = params.resolveOrgByProviderRefs({
        provider: verified.provider,
        providerSubscriptionId: verified.providerSubscriptionId,
        providerCustomerId: verified.providerCustomerId,
      });
      if (refMatch?.ambiguous) {
        throw new BillingConfigurationError(
          'AMBIGUOUS_TENANT_MAPPING',
          'PayPal webhook matched multiple organizations by subscription or payer ID.',
          409
        );
      }
      org = refMatch?.org;
    }

    // Fallback: if org/plan metadata was omitted on a subscription/sale webhook, consult PayPal Subscriptions API
    let fetchedDetails: Awaited<ReturnType<PayPalProviderAdapter['getSubscriptionDetails']>> | null =
      null;
    const isSubOrSaleEvent =
      verified.rawEventType.startsWith('BILLING.SUBSCRIPTION.') ||
      verified.rawEventType.startsWith('PAYMENT.SALE.');
    if (
      !org &&
      isSubOrSaleEvent &&
      verified.providerSubscriptionId
    ) {
      try {
        fetchedDetails = await adapter.getSubscriptionDetails(verified.providerSubscriptionId);
        if (fetchedDetails.orgId) {
          org = params.resolveOrg(fetchedDetails.orgId);
        }
      } catch {
        // Handled cleanly below as missing/unknown org
      }
    }

    if (!org) {
      throw new BillingConfigurationError(
        verified.orgId ? 'ORG_NOT_FOUND' : 'MISSING_TENANT_METADATA',
        verified.orgId
          ? `Target organization "${verified.orgId}" not found for PayPal webhook.`
          : 'PayPal webhook payload did not match an organization via custom_id or stored subscription references.',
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

    // For subscription activation/reactivation, verify remote subscription status if omitted in webhook resource
    let resolvedRemoteStatus = verified.remoteStatus;
    let resolvedPlanId = verified.planId ?? fetchedDetails?.planId;
    let resolvedCadence = verified.cadence ?? fetchedDetails?.cadence;

    if (
      verified.canonicalType === 'subscription.activated' &&
      !resolvedRemoteStatus &&
      verified.providerSubscriptionId
    ) {
      try {
        const remote =
          fetchedDetails ?? (await adapter.getSubscriptionDetails(verified.providerSubscriptionId));
        if (remote.remoteStatus === 'ACTIVE') resolvedRemoteStatus = 'active';
        else if (remote.remoteStatus === 'SUSPENDED') resolvedRemoteStatus = 'suspended';
        else if (remote.remoteStatus === 'CANCELLED') resolvedRemoteStatus = 'canceled';
        else if (remote.remoteStatus === 'EXPIRED') resolvedRemoteStatus = 'expired';
        else if (remote.remoteStatus === 'APPROVED') resolvedRemoteStatus = 'approved';
        else resolvedRemoteStatus = 'approval_pending';
        if (!resolvedPlanId && remote.planId) resolvedPlanId = remote.planId;
        if (!resolvedCadence && remote.cadence) resolvedCadence = remote.cadence;
      } catch {
        // Leave unresolved; activation branch below refuses unverified activation cleanly
      }
    }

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
        provider: 'paypal',
        providerEventId: verified.providerEventId,
        eventType: `${verified.canonicalType}:stale_ignored`,
        summary: `Ignored out-of-order stale PayPal webhook (${verified.rawEventType}, ts=${verified.eventTimestampMs} < latest=${sub.lastWebhookEventAtMs}).`,
        statusBefore,
        statusAfter: sub.status,
        planBefore,
        planAfter: sub.planId,
        eventTimestampMs: verified.eventTimestampMs,
        receivedAtMs: nowMs,
      });
      this.processedWebhookEvents.set(dedupeKey, nowMs);
      return {
        verified,
        duplicate: false,
        staleIgnored: true,
        subscription: sub,
      };
    }

    const cfg = this.getConfig();
    const targetPlan: SaasPlanId = resolvedPlanId ?? sub.planId ?? 'STARTER';
    const targetCadence: BillingCadence = resolvedCadence ?? sub.cadence ?? 'monthly';
    const periodLenMs = targetCadence === 'annual' ? YEAR_MS : MONTH_MS;

    if (verified.providerCustomerId) sub.providerCustomerId = verified.providerCustomerId;
    if (
      verified.providerSubscriptionId &&
      (verified.canonicalType !== 'subscription.created' ||
        !sub.providerSubscriptionId ||
        sub.status === 'none' ||
        sub.status === 'canceled' ||
        sub.status === 'expired')
    ) {
      sub.providerSubscriptionId = verified.providerSubscriptionId;
    }
    if (verified.paymentMethodSummary) sub.lastPaymentMethodSummary = verified.paymentMethodSummary;
    sub.provider = 'paypal';
    sub.lastWebhookEventId = verified.providerEventId;
    sub.lastWebhookEventAtMs = verified.eventTimestampMs;
    sub.updatedAtMs = nowMs;

    let matchedCheckoutSession: BillingCheckoutSessionRecord | undefined;
    if (verified.checkoutSessionId) {
      matchedCheckoutSession = org.billing.checkoutSessions.get(verified.checkoutSessionId);
      if (matchedCheckoutSession) {
        if (verified.canonicalType === 'invoice.payment_failed') {
          matchedCheckoutSession.status = 'failed';
          matchedCheckoutSession.completedAtMs = nowMs;
        } else if (
          (verified.canonicalType === 'subscription.activated' && resolvedRemoteStatus === 'active') ||
          (verified.canonicalType === 'invoice.paid' && verified.paymentCompleted !== false)
        ) {
          matchedCheckoutSession.status = 'completed';
          matchedCheckoutSession.completedAtMs = nowMs;
        }
      }
    }

    let summary = `Processed PayPal webhook ${verified.rawEventType}.`;

    switch (verified.canonicalType) {
      case 'subscription.created': {
        // Subscription created in PayPal is APPROVAL_PENDING — NEVER activate paid access here
        summary = `Recorded PayPal subscription creation (${verified.providerSubscriptionId || 'pending'}); awaiting payment/activation.`;
        break;
      }

      case 'subscription.activated': {
        if (resolvedRemoteStatus !== 'active') {
          if (resolvedRemoteStatus === 'suspended') {
            sub.status = 'suspended';
            summary = `Did not activate subscription ${verified.providerSubscriptionId || ''}: PayPal status is SUSPENDED.`;
          } else if (resolvedRemoteStatus === 'canceled') {
            sub.status = 'canceled';
            sub.canceledAtMs = sub.canceledAtMs ?? verified.eventTimestampMs;
            summary = `Did not activate subscription ${verified.providerSubscriptionId || ''}: PayPal status is CANCELLED.`;
          } else if (resolvedRemoteStatus === 'expired') {
            sub.status = 'expired';
            summary = `Did not activate subscription ${verified.providerSubscriptionId || ''}: PayPal status is EXPIRED.`;
          } else {
            summary = `Ignored subscription activation for ${verified.providerSubscriptionId || 'unknown'}: PayPal status (${resolvedRemoteStatus || 'unverified'}) is not ACTIVE.`;
          }
          break;
        }

        const caps = this.getCapabilities();
        const isTrialing =
          typeof verified.trialEndsAtMs === 'number' &&
          verified.trialEndsAtMs > nowMs &&
          targetPlan === 'COMPANY' &&
          caps.companyTrialEnabled;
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
          sub.trialEndsAtMs = null;
          sub.currentPeriodStartMs = verified.currentPeriodStartMs ?? verified.eventTimestampMs;
          sub.currentPeriodEndMs =
            verified.currentPeriodEndMs ?? sub.currentPeriodStartMs + periodLenMs;
          sub.lastPaymentStatus = 'succeeded';
        }

        const spec = getBillingPlanSpec(targetPlan);
        org.organization.plan = targetPlan;
        org.organization.retentionDays = spec.auditRetentionDays;
        org.organization.updatedAtMs = nowMs;

        const chargedCents = typeof verified.amountCents === 'number' ? verified.amountCents : 0;
        if (!isTrialing && chargedCents > 0) {
          this.upsertInvoice(org, {
            id: `inv_${crypto.randomBytes(6).toString('hex')}`,
            orgId: org.organization.id,
            provider: 'paypal',
            providerInvoiceId:
              verified.providerInvoiceId || `pp_act_${verified.providerEventId}`,
            subscriptionId: sub.providerSubscriptionId,
            planId: targetPlan,
            cadence: targetCadence,
            amountCents: chargedCents,
            currency: verified.currency || cfg.currency,
            paymentMethodSummary: 'PayPal',
            status: 'paid',
            description: `${spec.name} (${targetCadence}) subscription activation`,
            periodStartMs: sub.currentPeriodStartMs ?? nowMs,
            periodEndMs: sub.currentPeriodEndMs ?? nowMs + periodLenMs,
            hostedInvoiceUrl: null,
            createdAtMs: verified.eventTimestampMs,
          });
        }
        summary = `${isTrialing ? 'Trial' : 'Subscription'} activated for ${spec.name} (${targetCadence}) via PayPal.`;
        break;
      }

      case 'invoice.paid': {
        if (verified.paymentCompleted === false) {
          summary = `Recorded non-completed PayPal payment event (${verified.rawEventType}); paid access remains inactive until completion.`;
          break;
        }
        const isOneTimeCaptureOrOrder =
          verified.rawEventType === 'PAYMENT.CAPTURE.COMPLETED' ||
          verified.rawEventType === 'CHECKOUT.ORDER.COMPLETED';
        if (isOneTimeCaptureOrOrder && (!verified.planId || !verified.cadence || verified.currency !== 'USD')) {
          summary = `Ignored unmapped PayPal payment (${verified.rawEventType}, ${verified.amountCents ?? 'unknown'} ${verified.currency || 'USD'}); exact plan amount did not match.`;
          break;
        }
        const effectivePlan = sub.pendingPlanId ?? targetPlan;
        const spec = getBillingPlanSpec(effectivePlan);
        const pricing = computePlanPricing(effectivePlan, targetCadence);
        if (
          verified.currency !== 'USD' ||
          (typeof verified.amountCents === 'number' &&
            pricing.billedAmountCents != null &&
            verified.amountCents < pricing.billedAmountCents)
        ) {
          summary = `Ignored underpaid or non-USD PayPal payment (${verified.rawEventType}, ${verified.amountCents ?? 'unknown'} ${verified.currency || 'USD'}).`;
          break;
        }
        sub.planId = effectivePlan;
        sub.pendingPlanId = null;
        sub.cadence = targetCadence;
        sub.status = 'active';
        sub.trialEndsAtMs = null;
        sub.pastDueSinceMs = null;
        sub.cancelAtPeriodEnd = false;
        sub.lastPaymentStatus = 'succeeded';
        sub.currentPeriodStartMs = verified.currentPeriodStartMs ?? verified.eventTimestampMs;
        sub.currentPeriodEndMs =
          verified.currentPeriodEndMs ?? sub.currentPeriodStartMs + periodLenMs;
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
          provider: 'paypal',
          providerInvoiceId: verified.providerInvoiceId || `pp_sale_${verified.providerEventId}`,
          subscriptionId: sub.providerSubscriptionId,
          planId: effectivePlan,
          cadence: targetCadence,
          amountCents,
          currency: verified.currency || cfg.currency,
          paymentMethodSummary: 'PayPal',
          status: 'paid',
          description: `${spec.name} (${targetCadence}) PayPal renewal payment`,
          periodStartMs: sub.currentPeriodStartMs,
          periodEndMs: sub.currentPeriodEndMs,
          hostedInvoiceUrl: null,
          createdAtMs: verified.eventTimestampMs,
        });
        summary = `Verified PayPal payment for ${spec.name} (${targetCadence}) — ${formatCentsAmount(amountCents, verified.currency || cfg.currency)}.`;
        break;
      }

      case 'invoice.payment_failed': {
        sub.status = 'past_due';
        sub.pastDueSinceMs = sub.pastDueSinceMs ?? verified.eventTimestampMs;
        sub.lastPaymentStatus = 'failed';
        const pricing = computePlanPricing(sub.planId, sub.cadence);
        if (
          verified.providerInvoiceId ||
          verified.amountCents ||
          verified.rawEventType === 'BILLING.SUBSCRIPTION.PAYMENT.FAILED'
        ) {
          this.upsertInvoice(org, {
            id: `inv_${crypto.randomBytes(6).toString('hex')}`,
            orgId: org.organization.id,
            provider: 'paypal',
            providerInvoiceId: verified.providerInvoiceId || `pp_fail_${verified.providerEventId}`,
            subscriptionId: sub.providerSubscriptionId,
            planId: sub.planId,
            cadence: sub.cadence,
            amountCents: verified.amountCents ?? pricing.billedAmountCents ?? 0,
            currency: verified.currency || cfg.currency,
            paymentMethodSummary: 'PayPal',
            status: 'failed',
            description: `PayPal recurring payment failed for ${getBillingPlanSpec(sub.planId).name}`,
            periodStartMs: sub.currentPeriodStartMs ?? verified.eventTimestampMs,
            periodEndMs: sub.currentPeriodEndMs ?? verified.eventTimestampMs + periodLenMs,
            hostedInvoiceUrl: null,
            createdAtMs: verified.eventTimestampMs,
          });
        }
        summary = `PayPal payment failed (${verified.rawEventType}); subscription moved to past_due.`;
        break;
      }

      case 'subscription.updated': {
        if (
          resolvedRemoteStatus === 'approval_pending' ||
          resolvedRemoteStatus === 'approved'
        ) {
          summary = `Recorded pending PayPal subscription update (${resolvedRemoteStatus}); entitlements unchanged until ACTIVE.`;
          break;
        }
        if (resolvedRemoteStatus === 'active' || sub.status === 'active' || sub.status === 'trialing') {
          sub.planId = targetPlan;
          sub.cadence = targetCadence;
          if (sub.pendingPlanId && sub.pendingPlanId === targetPlan) {
            sub.pendingPlanId = null;
          }
          const spec = getBillingPlanSpec(targetPlan);
          org.organization.plan = targetPlan;
          org.organization.retentionDays = spec.auditRetentionDays;
          org.organization.updatedAtMs = nowMs;
        }
        if (resolvedRemoteStatus === 'active') {
          sub.status = 'active';
          sub.pastDueSinceMs = null;
          sub.trialEndsAtMs = null;
        } else if (resolvedRemoteStatus === 'suspended') {
          sub.status = 'suspended';
        } else if (resolvedRemoteStatus === 'canceled') {
          sub.status = 'canceled';
          sub.canceledAtMs = verified.eventTimestampMs;
        } else if (resolvedRemoteStatus === 'expired') {
          sub.status = 'expired';
        }
        if (verified.currentPeriodStartMs) sub.currentPeriodStartMs = verified.currentPeriodStartMs;
        if (verified.currentPeriodEndMs) sub.currentPeriodEndMs = verified.currentPeriodEndMs;
        const updatedSpec = getBillingPlanSpec(sub.planId);
        summary = `Updated PayPal subscription to ${updatedSpec.name} (${sub.cadence}, status=${sub.status}).`;
        break;
      }

      case 'subscription.suspended': {
        sub.status = 'suspended';
        sub.pendingPlanId = null;
        summary = `PayPal subscription suspended; agent registration & execution capabilities paused.`;
        break;
      }

      case 'subscription.expired': {
        sub.status = 'expired';
        sub.pendingPlanId = null;
        summary = `PayPal subscription expired.`;
        break;
      }

      case 'subscription.canceled': {
        sub.status = 'canceled';
        sub.cancelAtPeriodEnd = false;
        sub.canceledAtMs = verified.eventTimestampMs;
        sub.pendingPlanId = null;
        summary = `Subscription canceled via PayPal webhook.`;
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
            provider: 'paypal',
            providerInvoiceId: verified.providerInvoiceId || `pp_ref_${verified.providerEventId}`,
            subscriptionId: sub.providerSubscriptionId,
            planId: sub.planId,
            cadence: sub.cadence,
            amountCents: refundCents,
            refundedAmountCents: refundCents,
            currency: verified.currency || cfg.currency,
            paymentMethodSummary: 'PayPal',
            status: 'refunded',
            description: `PayPal refund processed for ${getBillingPlanSpec(sub.planId).name}`,
            periodStartMs: sub.currentPeriodStartMs ?? verified.eventTimestampMs,
            periodEndMs: sub.currentPeriodEndMs ?? verified.eventTimestampMs,
            hostedInvoiceUrl: null,
            createdAtMs: verified.eventTimestampMs,
          });
        }
        const isReversal = verified.rawEventType.endsWith('.REVERSED');
        const paidTargetCents = existingInv?.amountCents ?? 0;
        const isFullRefund = isReversal || refundCents === 0 || refundCents >= paidTargetCents;
        if (isFullRefund && sub.status !== 'suspended' && sub.status !== 'expired') {
          sub.status = 'canceled';
          sub.canceledAtMs = verified.eventTimestampMs;
          sub.cancelAtPeriodEnd = false;
          sub.pendingPlanId = null;
        }
        summary = `Recorded PayPal ${isReversal ? 'chargeback reversal' : 'refund'} of ${formatCentsAmount(refundCents || existingInv?.amountCents || 0, verified.currency || cfg.currency)}${isFullRefund ? '; paid entitlements revoked' : ''}.`;
        break;
      }
    }

    org.billing.events.unshift({
      id: `bevt_${crypto.randomBytes(6).toString('hex')}`,
      orgId: org.organization.id,
      provider: 'paypal',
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
      actorUid: 'billing:paypal',
      actorEmail: 'paypal-webhook@sentinel.billing',
      action: `BILLING_${verified.canonicalType.replace('.', '_').toUpperCase()}`,
      targetId: verified.providerEventId,
      severity:
        verified.canonicalType === 'invoice.payment_failed' ||
        verified.canonicalType === 'subscription.suspended' ||
        verified.canonicalType === 'subscription.canceled'
          ? 'HIGH'
          : 'LOW',
      summary,
    });

    this.processedWebhookEvents.set(dedupeKey, nowMs);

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
}
