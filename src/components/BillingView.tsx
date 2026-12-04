import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Calendar,
  CheckCircle2,
  CreditCard,
  ExternalLink,
  FileText,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import {
  BILLING_PLANS,
  DEFAULT_ANNUAL_DISCOUNT_PCT,
  computePlanPricing,
  getBillingPlanSpec,
  isPlanDowngrade,
  isPlanUpgrade,
  normalizePaymentMethodLabel,
  type BillingCadence,
  type BillingCheckoutSessionRecord,
  type BillingInvoiceRecord,
  type SubscriptionStatus,
} from '../lib/billingDomain';
import type { NavSectionId } from '../lib/navigation';
import type { SaasPlanId } from '../lib/sentinelEngine';
import { useSentinel } from '../lib/sentinelStore';
import {
  ConfirmActionDialog,
  CopyableCode,
  DetailDrawer,
  EmptyState,
  FilterButtonGroup,
  InlineNotice,
  MetricTile,
  PageHeader,
  PermissionDeniedNotice,
  SNT_BTN_CRITICAL,
  SNT_BTN_NOMINAL,
  SNT_BTN_PRIMARY,
  SNT_BTN_SECONDARY,
  SNT_BTN_WARNING,
  SNT_INPUT_CLASS,
  SegmentedTabs,
  SurfacePanel,
} from './SentinelPrimitives';
import { formatRelativeTime } from './StatusText';

type BillingViewTab = 'overview' | 'invoices' | 'events';

function resolveInitialBillingTab(
  section: 'billing-overview' | 'billing-invoices',
  hint?: string
): BillingViewTab {
  if (hint === 'events') return 'events';
  if (hint === 'invoices') return 'invoices';
  if (hint === 'plans' || hint === 'overview') return 'overview';
  return section === 'billing-invoices' ? 'invoices' : 'overview';
}

function formatUsdCents(cents: number, currency = 'USD'): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}

function formatDate(ms: number | null | undefined): string {
  if (!ms || ms <= 0) return '—';
  return new Date(ms).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function SubscriptionStatusText({ status }: { status: SubscriptionStatus }) {
  const styles: Record<SubscriptionStatus, { label: string; cls: string }> = {
    none: { label: 'No Active Subscription', cls: 'text-[var(--snt-text-secondary)]' },
    trialing: { label: '7-Day Free Trial', cls: 'text-[var(--snt-text-primary)]' },
    active: { label: 'Active', cls: 'text-[var(--snt-ok-text)]' },
    past_due: { label: 'Past Due', cls: 'text-[var(--snt-warn-text)]' },
    canceled: { label: 'Canceled', cls: 'text-[var(--snt-crit-text)]' },
    expired: { label: 'Trial Expired', cls: 'text-[var(--snt-crit-text)]' },
  };
  const meta = styles[status] ?? styles.none;
  return <span className={`font-mono font-semibold ${meta.cls}`}>{meta.label}</span>;
}

function InvoiceStatusText({ status }: { status: BillingInvoiceRecord['status'] }) {
  switch (status) {
    case 'paid':
      return <span className="font-mono text-[var(--snt-ok-text)]">Paid</span>;
    case 'refunded':
      return <span className="font-mono text-[var(--snt-text-primary)]">Refunded</span>;
    case 'failed':
      return <span className="font-mono text-[var(--snt-crit-text)]">Failed</span>;
    case 'open':
      return <span className="font-mono text-[var(--snt-warn-text)]">Open</span>;
  }
}

export function BillingView({
  section,
  initialTab,
  onNavigate,
}: {
  section: 'billing-overview' | 'billing-invoices';
  initialTab?: string;
  onNavigate?: (target: NavSectionId, subTab?: string) => void;
}) {
  const {
    userRole,
    workspace,
    billingCatalog,
    billingStatus,
    billingLoading,
    refreshBilling,
    startBillingTrial,
    createBillingCheckout,
    changeBillingPlan,
    cancelBillingSubscription,
    openBillingPortal,
    cancelCheckoutSession,
    simulateSandboxBilling,
  } = useSentinel();

  const [tab, setTab] = useState<BillingViewTab>(() =>
    resolveInitialBillingTab(section, initialTab)
  );
  const [cadence, setCadence] = useState<BillingCadence>('monthly');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    tone: 'success' | 'info' | 'error';
    message: string;
  } | null>(null);

  const [checkoutDraft, setCheckoutDraft] = useState<{
    planId: SaasPlanId;
    cadence: BillingCadence;
    startWithTrial: boolean;
  } | null>(null);

  const [enterpriseDrawerOpen, setEnterpriseDrawerOpen] = useState(false);

  const [cancelDrawerOpen, setCancelDrawerOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [confirmImmediateCancel, setConfirmImmediateCancel] = useState(false);

  const [sandboxSession, setSandboxSession] = useState<BillingCheckoutSessionRecord | null>(null);
  const sandboxPanelRef = useRef<HTMLDivElement | null>(null);

  const [portalSessionLink, setPortalSessionLink] = useState<{
    portalUrl: string;
    provider: string;
  } | null>(null);

  useEffect(() => {
    setTab(resolveInitialBillingTab(section, initialTab));
  }, [section, initialTab]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const checkoutParam = params.get('checkout');
    const sessionParam = params.get('session');
    const sandboxParam = params.get('sandboxCheckout');

    let mutatedUrl = false;
    if (checkoutParam === 'success') {
      setFeedback({
        tone: 'info',
        message: `Checkout redirect received${sessionParam ? ` (${sessionParam})` : ''}. Entitlements activate strictly after verified server webhook confirmation.`,
      });
      refreshBilling().catch(() => {});
      params.delete('checkout');
      params.delete('session');
      mutatedUrl = true;
    } else if (checkoutParam === 'cancel' && sessionParam) {
      cancelCheckoutSession(sessionParam)
        .then(() => {
          setFeedback({
            tone: 'info',
            message:
              'Checkout was canceled before completion. No payment was captured and workspace entitlements are unchanged.',
          });
        })
        .catch(() => {});
      params.delete('checkout');
      params.delete('session');
      mutatedUrl = true;
    }

    if (sandboxParam && billingStatus?.pendingCheckout?.id === sandboxParam) {
      setSandboxSession(billingStatus.pendingCheckout);
      params.delete('sandboxCheckout');
      mutatedUrl = true;
    }

    if (mutatedUrl) {
      const qs = params.toString();
      const nextUrl = `${window.location.pathname}${qs ? `?${qs}` : ''}`;
      window.history.replaceState({}, '', nextUrl);
    }
  }, [billingStatus?.pendingCheckout, cancelCheckoutSession, refreshBilling]);

  const capabilities = billingStatus?.capabilities ?? billingCatalog?.capabilities;
  const sub = billingStatus?.subscription;
  const annualDiscountPct =
    billingCatalog?.annualDiscountPct ??
    capabilities?.annualDiscountPct ??
    DEFAULT_ANNUAL_DISCOUNT_PCT;
  const trialDays = billingCatalog?.trialDays ?? capabilities?.trialDays ?? 7;
  const currency = billingCatalog?.currency ?? 'USD';
  const isAdmin = userRole === 'admin';

  const currentPlanSpec = useMemo(
    () => getBillingPlanSpec(sub?.planId ?? workspace?.organization.plan ?? 'STARTER'),
    [sub?.planId, workspace?.organization.plan]
  );

  useEffect(() => {
    if (sub?.cadence) {
      setCadence(sub.cadence);
    }
  }, [sub?.cadence]);

  if (!workspace) return null;

  const plans = billingCatalog?.plans ?? BILLING_PLANS;
  const invoices = billingStatus?.invoices ?? [];
  const events = billingStatus?.events ?? [];
  const status: SubscriptionStatus = sub?.status ?? 'none';
  const usage = billingStatus?.usage ?? {
    agentsUsed: workspace.agents.length,
    agentLimit: currentPlanSpec.agentLimit,
    membersUsed: workspace.members.length,
    seatLimit: currentPlanSpec.seatLimit,
  };
  const entitlements = billingStatus?.entitlements;
  const trialInfo = billingStatus?.trial;
  const trialEligibility = billingStatus?.trialEligibility;

  const handleStartNoCardTrial = async (planId: SaasPlanId) => {
    setBusyAction(`trial_${planId}`);
    setFeedback(null);
    try {
      const updated = await startBillingTrial(planId, cadence);
      setFeedback({
        tone: 'success',
        message: `${trialDays}-day free trial activated on ${getBillingPlanSpec(planId).name} (${updated.trial.countdownLabel}).`,
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Unable to start trial.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleProceedCheckout = async () => {
    if (!checkoutDraft) return;
    setBusyAction('launch_checkout');
    setFeedback(null);
    try {
      const session = await createBillingCheckout(checkoutDraft);
      setCheckoutDraft(null);
      if (session.isSandboxCheckout) {
        setSandboxSession(session);
        setFeedback({
          tone: 'info',
          message: `Initialized sandbox checkout session ${session.id}. Complete or cancel below; entitlements unlock only after signed webhook delivery.`,
        });
        requestAnimationFrame(() => {
          sandboxPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
      } else if (session.checkoutUrl) {
        window.location.assign(session.checkoutUrl);
      }
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Unable to initiate checkout.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handlePlanChange = async (
    targetPlanId: SaasPlanId,
    effectiveAt: 'immediate' | 'period_end' = 'immediate'
  ) => {
    setBusyAction(`change_${targetPlanId}`);
    setFeedback(null);
    try {
      const updated = await changeBillingPlan({
        planId: targetPlanId,
        cadence,
        effectiveAt,
      });
      setFeedback({
        tone: 'success',
        message:
          updated.subscription.pendingPlanId && effectiveAt === 'period_end'
            ? `Scheduled downgrade to ${getBillingPlanSpec(targetPlanId).name} at current period end (${formatDate(updated.subscription.currentPeriodEndMs)}).`
            : `Subscription updated to ${getBillingPlanSpec(targetPlanId).name} (${updated.subscription.cadence}).`,
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Plan modification rejected.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancelSubscription = async (immediate: boolean) => {
    setBusyAction('cancel_sub');
    setFeedback(null);
    try {
      const updated = await cancelBillingSubscription({
        immediate,
        reason: cancelReason.trim() || undefined,
      });
      setConfirmImmediateCancel(false);
      setCancelDrawerOpen(false);
      setCancelReason('');
      setFeedback({
        tone: 'info',
        message: immediate
          ? 'Subscription canceled immediately. New agent key issuance is now locked.'
          : `Subscription scheduled for cancellation at period end (${formatDate(updated.currentPeriodEndMs)}).`,
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Unable to cancel subscription.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenPortal = async () => {
    setBusyAction('portal');
    setFeedback(null);
    try {
      const res = await openBillingPortal();
      setPortalSessionLink(res);
      setFeedback({
        tone: 'info',
        message: `Generated authenticated ${res.provider} billing portal session.`,
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Customer portal unavailable.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSandboxSimulate = async (
    action:
      | 'complete_checkout'
      | 'fail_checkout'
      | 'renew'
      | 'payment_failed'
      | 'refund_latest'
      | 'expire_trial'
      | 'cancel_immediate',
    checkoutSessionId?: string
  ) => {
    setBusyAction(`sim_${action}`);
    setFeedback(null);
    try {
      await simulateSandboxBilling(action, checkoutSessionId);
      if (action === 'complete_checkout' || action === 'fail_checkout') {
        setSandboxSession(null);
      }
      const messages: Record<typeof action, string> = {
        complete_checkout:
          'Verified HMAC webhook processed: payment confirmed and subscription activated.',
        fail_checkout:
          'Signed payment failure webhook processed: subscription marked past_due and invoice recorded.',
        renew: 'Signed renewal webhook processed: billing period extended and invoice generated.',
        payment_failed:
          'Signed payment failure webhook processed: account moved to past_due; new agent registration paused.',
        refund_latest:
          'Signed refund webhook processed: latest paid invoice transitioned to refunded.',
        expire_trial:
          'Trial expiration evaluated: subscription transitioned from trialing to expired.',
        cancel_immediate:
          'Signed cancellation webhook processed: subscription transitioned to canceled.',
      };
      setFeedback({
        tone: action === 'complete_checkout' || action === 'renew' ? 'success' : 'info',
        message: messages[action],
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Sandbox webhook simulation failed.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const checkoutDraftPricing = checkoutDraft
    ? computePlanPricing(checkoutDraft.planId, checkoutDraft.cadence, annualDiscountPct)
    : null;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Commercial Governance & Billing"
        title="Billing & Subscription Management"
        description={`Provider-verified subscription lifecycle, ${trialDays}-day free trials, server-enforced fleet quotas, and auditable invoice ledger for ${workspace.organization.name}.`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => refreshBilling()}
              disabled={billingLoading}
              className={SNT_BTN_SECONDARY}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${billingLoading ? 'animate-spin' : ''}`} />
              <span>Sync Billing</span>
            </button>
            {isAdmin &&
              capabilities?.supportsCustomerPortal &&
              (status === 'active' || status === 'past_due') && (
                <button
                  type="button"
                  disabled={busyAction === 'portal'}
                  onClick={handleOpenPortal}
                  className={SNT_BTN_SECONDARY}
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>{busyAction === 'portal' ? 'Opening Portal...' : 'Payment Portal'}</span>
                </button>
              )}
          </div>
        }
      />

      {feedback && (
        <InlineNotice tone={feedback.tone} onDismiss={() => setFeedback(null)}>
          {feedback.message}
        </InlineNotice>
      )}

      {!isAdmin && (
        <PermissionDeniedNotice
          requiredRole="admin"
          currentRole={userRole}
          context="plan changes and checkout"
        />
      )}

      {portalSessionLink && (
        <div className="bg-[var(--snt-bg-surface)] border border-[var(--snt-border-strong)] rounded-md px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div>
            <p className="font-medium text-[var(--snt-text-primary)]">
              Customer Billing Portal Session Ready ({portalSessionLink.provider})
            </p>
            <p className="font-mono text-[11px] text-[var(--snt-text-muted)] truncate max-w-xl">
              {portalSessionLink.portalUrl}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {portalSessionLink.portalUrl.startsWith('http') &&
              !portalSessionLink.portalUrl.includes('sandboxCheckout=') && (
                <a
                  href={portalSessionLink.portalUrl}
                  rel="noopener noreferrer"
                  className={SNT_BTN_PRIMARY}
                >
                  <span>Continue to {portalSessionLink.provider}</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
            <button
              type="button"
              onClick={() => setPortalSessionLink(null)}
              className={SNT_BTN_SECONDARY}
            >
              Close
            </button>
          </div>
        </div>
      )}

      {status === 'past_due' && (
        <InlineNotice tone="warning" title="Payment Past Due — New Agent Key Provisioning Suspended">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>
              {entitlements?.restrictionReason ||
                'Your most recent renewal charge failed. Resolve billing details to re-enable new agent registration.'}
            </span>
            {isAdmin && capabilities?.isMockProvider && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => handleSandboxSimulate('renew')}
                className={SNT_BTN_WARNING}
              >
                Simulate Payment Recovery (Webhook)
              </button>
            )}
          </div>
        </InlineNotice>
      )}

      {(status === 'expired' || status === 'canceled') && (
        <InlineNotice
          tone="error"
          title={status === 'expired' ? '7-Day Free Trial Expired' : 'Subscription Canceled'}
        >
          {entitlements?.restrictionReason ||
            'Activate a paid plan below to restore full agent key issuance and active fleet expansion.'}
        </InlineNotice>
      )}

      {sub?.cancelAtPeriodEnd && status === 'active' && (
        <InlineNotice tone="warning">
          Cancellation scheduled for end of current billing period on{' '}
          <strong className="font-mono">{formatDate(sub.currentPeriodEndMs)}</strong>. Access
          remains active until then.
        </InlineNotice>
      )}

      {sub?.pendingPlanId && (
        <InlineNotice tone="info">
          Scheduled plan change: transitioning to{' '}
          <strong className="font-mono">{sub.pendingPlanId}</strong> on{' '}
          <strong className="font-mono">{formatDate(sub.currentPeriodEndMs)}</strong>.
        </InlineNotice>
      )}

      {(sandboxSession || billingStatus?.pendingCheckout?.isSandboxCheckout) && (
        <div ref={sandboxPanelRef}>
          <SurfacePanel
            title="Hosted Checkout Sandbox Session"
            description="Simulates an external provider checkout redirect. Entitlements are granted strictly when the signed webhook payload reaches /api/v1/billing/webhooks/mock."
            headerRight={
              <span className="font-mono text-[11px] text-[var(--snt-warn-text)]">
                SESSION {(sandboxSession ?? billingStatus?.pendingCheckout)?.id}
              </span>
            }
          >
            {(() => {
              const activeSess = sandboxSession ?? billingStatus?.pendingCheckout;
              if (!activeSess) return null;
              const targetSpec = getBillingPlanSpec(activeSess.targetPlanId);
              return (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-center">
                  <div className="lg:col-span-7 space-y-2 text-xs">
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <div>
                        <span className="text-[var(--snt-text-muted)] block">Selected Plan</span>
                        <span className="font-mono text-[var(--snt-text-primary)] font-semibold">
                          {targetSpec.name} ({activeSess.cadence})
                        </span>
                      </div>
                      <div>
                        <span className="text-[var(--snt-text-muted)] block">Due Today</span>
                        <span className="font-mono text-[var(--snt-ok-text)] font-semibold tabular-nums">
                          {activeSess.startWithTrial
                            ? formatUsdCents(0, activeSess.currency)
                            : formatUsdCents(activeSess.amountCents, activeSess.currency)}
                        </span>
                      </div>
                      <div>
                        <span className="text-[var(--snt-text-muted)] block">Recurring Rate</span>
                        <span className="font-mono text-[var(--snt-text-primary)] tabular-nums">
                          {formatUsdCents(activeSess.amountCents, activeSess.currency)}
                        </span>
                      </div>
                      <div>
                        <span className="text-[var(--snt-text-muted)] block">Session Status</span>
                        <span className="font-mono text-[var(--snt-warn-text)] uppercase">
                          {activeSess.status}
                        </span>
                      </div>
                    </div>
                    <p className="text-[var(--snt-text-secondary)] leading-relaxed pt-1">
                      Notice: simply closing or redirecting with{' '}
                      <span className="font-mono">?checkout=success</span> does not activate this
                      subscription. Only a verified HMAC-SHA256 webhook confirmation transitions
                      state to{' '}
                      <span className="font-mono text-[var(--snt-text-primary)]">
                        {activeSess.startWithTrial ? 'trialing' : 'active'}
                      </span>
                      .
                    </p>
                  </div>
                  <div className="lg:col-span-5 flex flex-wrap items-center justify-end gap-2">
                    <button
                      type="button"
                      disabled={!isAdmin || busyAction !== null}
                      onClick={() => handleSandboxSimulate('complete_checkout', activeSess.id)}
                      className={SNT_BTN_NOMINAL}
                    >
                      {busyAction === 'sim_complete_checkout'
                        ? 'Dispatching Signed Webhook...'
                        : 'Complete Payment (Signed Webhook)'}
                    </button>
                    <button
                      type="button"
                      disabled={!isAdmin || busyAction !== null}
                      onClick={() => handleSandboxSimulate('fail_checkout', activeSess.id)}
                      className={SNT_BTN_WARNING}
                    >
                      Simulate Decline
                    </button>
                    <button
                      type="button"
                      disabled={!isAdmin || busyAction !== null}
                      onClick={async () => {
                        await cancelCheckoutSession(activeSess.id);
                        setSandboxSession(null);
                        setFeedback({
                          tone: 'info',
                          message: 'Checkout session canceled before completion.',
                        });
                      }}
                      className={SNT_BTN_SECONDARY}
                    >
                      Cancel Session
                    </button>
                  </div>
                </div>
              );
            })()}
          </SurfacePanel>
        </div>
      )}

      {/* Key Subscription & Quota Tiles */}
      <section
        aria-label="Subscription posture metrics"
        className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4"
      >
        <MetricTile
          label="Active Plan Tier"
          value={currentPlanSpec.name.toUpperCase()}
          hint={`Cadence: ${sub?.cadence ?? 'monthly'} · ${
            currentPlanSpec.monthlyPriceUsd === null
              ? 'Custom agreement'
              : computePlanPricing(
                  currentPlanSpec.id,
                  sub?.cadence ?? 'monthly',
                  annualDiscountPct
                ).displayAmount +
                ' ' +
                computePlanPricing(
                  currentPlanSpec.id,
                  sub?.cadence ?? 'monthly',
                  annualDiscountPct
                ).cadenceLabel
          }`}
          tone="default"
        />
        <div className="bg-[var(--snt-bg-surface)] border border-[var(--snt-border)] rounded-md p-4 flex flex-col justify-between gap-1.5">
          <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--snt-text-muted)]">
            Subscription State
          </p>
          <p className="text-lg">
            <SubscriptionStatusText status={status} />
          </p>
          <p className="text-[11px] text-[var(--snt-text-secondary)] font-mono">
            Provider: {capabilities?.providerDisplayName ?? 'Unconfigured'}
          </p>
        </div>
        <MetricTile
          label={status === 'trialing' ? 'Trial Countdown' : 'Current Period End'}
          value={
            status === 'trialing'
              ? trialInfo?.countdownLabel || `${trialDays}d trial`
              : sub?.currentPeriodEndMs
                ? formatDate(sub.currentPeriodEndMs)
                : 'Not enrolled'
          }
          hint={
            status === 'trialing' && sub?.trialEndsAtMs
              ? `Expires ${formatDate(sub.trialEndsAtMs)}`
              : status === 'active'
                ? sub?.cancelAtPeriodEnd
                  ? 'Cancels at period end'
                  : 'Auto-renew enabled'
                : `${trialDays}-day free trial available`
          }
          tone={status === 'active' ? 'nominal' : 'default'}
        />
        <MetricTile
          label="Enforced Agent Quota"
          value={`${usage.agentsUsed} / ${usage.agentLimit >= 10000 ? 'Unlimited' : usage.agentLimit}`}
          hint={`${currentPlanSpec.auditRetentionDays}-day audit retention · ${usage.membersUsed}/${usage.seatLimit} seats`}
          tone={
            entitlements && !entitlements.allowsNewAgents
              ? 'critical'
              : usage.agentsUsed >= usage.agentLimit
                ? 'warning'
                : 'default'
          }
        />
      </section>

      <SegmentedTabs<BillingViewTab>
        value={tab}
        onChange={(next) => {
          setTab(next);
          if (onNavigate) {
            if (next === 'overview') onNavigate('billing-overview', 'overview');
            else if (next === 'invoices') onNavigate('billing-invoices', 'invoices');
            else onNavigate('billing-invoices', 'events');
          }
        }}
        ariaLabel="Billing and subscription views"
        tabs={[
          { id: 'overview', label: 'Subscription & Plans' },
          { id: 'invoices', label: 'Invoices & Payment Methods', count: invoices.length },
          { id: 'events', label: 'Billing Event Ledger', count: events.length },
        ]}
      />

      {tab === 'overview' && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h3 className="font-display text-sm font-semibold text-[var(--snt-text-primary)]">
                Commercial Plans &amp; Enforced Entitlements
              </h3>
              <p className="text-xs text-[var(--snt-text-secondary)]">
                Every tier enforces server-side agent limits, event capacity, RBAC seats, and
                cryptographic audit retention.
              </p>
            </div>
            <div className="flex items-center gap-3">
              <span className="text-xs font-mono text-[var(--snt-text-secondary)]">
                Annual saves {annualDiscountPct}%
              </span>
              <FilterButtonGroup<BillingCadence>
                ariaLabel="Billing cadence"
                value={cadence}
                onChange={setCadence}
                options={[
                  { id: 'monthly', label: 'Monthly' },
                  { id: 'annual', label: `Annual (-${annualDiscountPct}%)` },
                ]}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
            {plans.map((plan) => {
              const pricing = computePlanPricing(plan.id, cadence, annualDiscountPct);
              const isCurrentTier =
                (status === 'active' || status === 'trialing' || status === 'past_due') &&
                sub?.planId === plan.id;
              const isExactCurrentCadence = isCurrentTier && sub?.cadence === cadence;
              const isUpgrade =
                (status === 'active' || status === 'trialing') &&
                isPlanUpgrade(sub?.planId ?? 'STARTER', plan.id);
              const isDowngrade =
                (status === 'active' || status === 'trialing') &&
                isPlanDowngrade(sub?.planId ?? 'STARTER', plan.id);

              return (
                <div
                  key={plan.id}
                  className={`bg-[var(--snt-bg-surface)] border rounded-md p-5 flex flex-col justify-between gap-5 ${
                    isCurrentTier
                      ? 'border-[var(--snt-text-primary)]'
                      : plan.recommended
                        ? 'border-[var(--snt-border-strong)]'
                        : 'border-[var(--snt-border)]'
                  }`}
                >
                  <div className="space-y-4">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-mono text-[11px] text-[var(--snt-text-muted)] uppercase">
                          {plan.id}
                        </p>
                        <h4 className="font-display text-lg font-semibold text-[var(--snt-text-primary)]">
                          {plan.name}
                        </h4>
                      </div>
                      {isCurrentTier ? (
                        <span className="font-mono text-[11px] text-[var(--snt-ok-text)] whitespace-nowrap">
                          {status === 'trialing' ? 'Current Trial' : 'Active Plan'}
                        </span>
                      ) : plan.recommended ? (
                        <span className="font-mono text-[11px] text-[var(--snt-text-primary)] whitespace-nowrap">
                          Recommended
                        </span>
                      ) : null}
                    </div>

                    <div>
                      <div className="flex items-baseline gap-1.5">
                        <span className="font-mono text-2xl font-semibold text-[var(--snt-text-primary)] tabular-nums">
                          {pricing.displayAmount}
                        </span>
                        <span className="text-xs text-[var(--snt-text-muted)]">
                          {pricing.cadenceLabel}
                        </span>
                      </div>
                      <p className="text-xs text-[var(--snt-text-secondary)] mt-1.5 leading-relaxed">
                        {plan.audience}
                      </p>
                    </div>

                    <div className="border-t border-b border-[var(--snt-border)] py-3 space-y-1 text-xs font-mono text-[var(--snt-text-primary)] tabular-nums">
                      <p>
                        {plan.agentLimit >= 10000
                          ? 'Unlimited registered agents'
                          : `Up to ${plan.agentLimit} registered agents`}
                      </p>
                      <p>{plan.eventsPerMonthLabel}</p>
                      <p>{plan.auditRetentionDays.toLocaleString('en-US')}-day audit retention</p>
                    </div>

                    <ul className="space-y-2 text-xs text-[var(--snt-text-secondary)]">
                      {plan.features.map((feat) => (
                        <li key={feat} className="flex items-start gap-2">
                          <CheckCircle2
                            className="w-3.5 h-3.5 text-[var(--snt-text-primary)] shrink-0 mt-0.5"
                            aria-hidden="true"
                          />
                          <span>{feat}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="space-y-2 pt-1">
                    {plan.id === 'ENTERPRISE' ? (
                      <button
                        type="button"
                        onClick={() => setEnterpriseDrawerOpen(true)}
                        className={`${SNT_BTN_SECONDARY} w-full`}
                      >
                        Request Enterprise Agreement
                      </button>
                    ) : status === 'none' || status === 'expired' || status === 'canceled' ? (
                      <>
                        {trialEligibility?.eligible &&
                          capabilities?.supportsTrialWithoutPaymentMethod && (
                            <button
                              type="button"
                              disabled={!isAdmin || busyAction !== null}
                              onClick={() => handleStartNoCardTrial(plan.id)}
                              className={`${SNT_BTN_PRIMARY} w-full`}
                            >
                              {busyAction === `trial_${plan.id}`
                                ? 'Activating Trial...'
                                : `Start ${trialDays}-Day Free Trial`}
                            </button>
                          )}
                        <button
                          type="button"
                          disabled={!isAdmin || busyAction !== null}
                          onClick={() =>
                            setCheckoutDraft({
                              planId: plan.id,
                              cadence,
                              startWithTrial: Boolean(
                                trialEligibility?.eligible &&
                                  !capabilities?.supportsTrialWithoutPaymentMethod &&
                                  capabilities?.supportsTrialWithPaymentMethod
                              ),
                            })
                          }
                          className={`${
                            trialEligibility?.eligible &&
                            capabilities?.supportsTrialWithoutPaymentMethod
                              ? SNT_BTN_SECONDARY
                              : SNT_BTN_PRIMARY
                          } w-full`}
                        >
                          Subscribe to {plan.name}
                        </button>
                      </>
                    ) : status === 'trialing' ? (
                      <>
                        {isCurrentTier && (
                          <button
                            type="button"
                            disabled={!isAdmin || busyAction !== null}
                            onClick={() =>
                              setCheckoutDraft({
                                planId: plan.id,
                                cadence,
                                startWithTrial: false,
                              })
                            }
                            className={`${SNT_BTN_PRIMARY} w-full`}
                          >
                            Convert Trial to Paid Plan
                          </button>
                        )}
                        {!isCurrentTier && (
                          <button
                            type="button"
                            disabled={!isAdmin || busyAction !== null}
                            onClick={() => handlePlanChange(plan.id, 'immediate')}
                            className={`${SNT_BTN_SECONDARY} w-full`}
                          >
                            Switch Trial to {plan.name}
                          </button>
                        )}
                      </>
                    ) : isExactCurrentCadence ? (
                      <button
                        type="button"
                        disabled
                        className={`${SNT_BTN_SECONDARY} w-full`}
                      >
                        Current Plan ({cadence})
                      </button>
                    ) : isUpgrade ? (
                      <button
                        type="button"
                        disabled={!isAdmin || busyAction !== null}
                        onClick={() => handlePlanChange(plan.id, 'immediate')}
                        className={`${SNT_BTN_PRIMARY} w-full`}
                      >
                        Upgrade to {plan.name} (Prorated)
                      </button>
                    ) : isDowngrade ? (
                      <div className="space-y-1.5">
                        <button
                          type="button"
                          disabled={!isAdmin || busyAction !== null}
                          onClick={() => handlePlanChange(plan.id, 'period_end')}
                          className={`${SNT_BTN_SECONDARY} w-full`}
                        >
                          Downgrade at Period End
                        </button>
                        <button
                          type="button"
                          disabled={!isAdmin || busyAction !== null}
                          onClick={() => handlePlanChange(plan.id, 'immediate')}
                          className={`${SNT_BTN_SECONDARY} w-full !py-1.5 text-[11px]`}
                        >
                          Downgrade Immediately
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={!isAdmin || busyAction !== null}
                        onClick={() => handlePlanChange(plan.id, 'immediate')}
                        className={`${SNT_BTN_PRIMARY} w-full`}
                      >
                        Switch to {cadence === 'annual' ? 'Annual' : 'Monthly'} Billing
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <SurfacePanel
              title="Trial & Anti-Abuse Policy"
              className="lg:col-span-6"
              headerRight={
                <ShieldCheck className="w-4 h-4 text-[var(--snt-ok-text)]" aria-hidden="true" />
              }
            >
              <div className="space-y-3 text-xs text-[var(--snt-text-secondary)]">
                <div className="flex items-center justify-between border-b border-[var(--snt-border)] pb-2">
                  <span className="text-[var(--snt-text-muted)]">Free Trial Duration</span>
                  <span className="font-mono text-[var(--snt-text-primary)]">{trialDays} Days</span>
                </div>
                <div className="flex items-center justify-between border-b border-[var(--snt-border)] pb-2">
                  <span className="text-[var(--snt-text-muted)]">Activation Mode</span>
                  <span className="font-mono text-[var(--snt-text-primary)]">
                    {capabilities?.defaultTrialMode === 'payment_method_required'
                      ? 'Payment Method Required at Checkout'
                      : 'No Card Required (Verified Account)'}
                  </span>
                </div>
                <div className="flex items-center justify-between border-b border-[var(--snt-border)] pb-2">
                  <span className="text-[var(--snt-text-muted)]">
                    Organization / Principal Eligibility
                  </span>
                  <span
                    className={`font-mono ${
                      trialEligibility?.eligible
                        ? 'text-[var(--snt-ok-text)]'
                        : 'text-[var(--snt-warn-text)]'
                    }`}
                  >
                    {trialEligibility?.eligible ? 'Eligible' : 'Claimed / Exhausted'}
                  </span>
                </div>
                <p className="text-[var(--snt-text-secondary)] leading-relaxed">
                  {trialEligibility?.reason ||
                    `Each verified account and organization receives one ${trialDays}-day free trial. Trials automatically expire unless converted to a webhook-verified subscription before expiration.`}
                </p>
              </div>
            </SurfacePanel>

            <SurfacePanel
              title="Subscription Cancellation & Controls"
              className="lg:col-span-6"
              headerRight={
                <Calendar className="w-4 h-4 text-[var(--snt-text-muted)]" aria-hidden="true" />
              }
            >
              <div className="space-y-4 text-xs">
                <p className="text-[var(--snt-text-secondary)] leading-relaxed">
                  Cancel at period end to preserve fleet coverage until{' '}
                  <span className="font-mono text-[var(--snt-text-primary)]">
                    {formatDate(sub?.currentPeriodEndMs)}
                  </span>
                  , or cancel immediately to revoke future billing and lock new agent registration.
                </p>
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    disabled={
                      !isAdmin ||
                      (status !== 'active' && status !== 'trialing' && status !== 'past_due')
                    }
                    onClick={() => setCancelDrawerOpen(true)}
                    className={SNT_BTN_CRITICAL}
                  >
                    Cancel Subscription
                  </button>
                  {onNavigate && (
                    <button
                      type="button"
                      onClick={() => setTab('invoices')}
                      className={SNT_BTN_SECONDARY}
                    >
                      Inspect Invoices &amp; Payment Methods
                    </button>
                  )}
                </div>
              </div>
            </SurfacePanel>
          </div>

          {capabilities?.isMockProvider && isAdmin && (
            <SurfacePanel
              title="Development Sandbox Billing Simulator"
              description="Available only in non-production environments when BILLING_PROVIDER=mock. Every action executes through the signed HMAC-SHA256 webhook verification path."
            >
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busyAction !== null || status !== 'trialing'}
                  onClick={() => handleSandboxSimulate('expire_trial')}
                  className={SNT_BTN_SECONDARY}
                >
                  Expire Active Trial
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null || (status !== 'active' && status !== 'past_due')}
                  onClick={() => handleSandboxSimulate('renew')}
                  className={SNT_BTN_SECONDARY}
                >
                  Simulate Renewal Webhook
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null || status !== 'active'}
                  onClick={() => handleSandboxSimulate('payment_failed')}
                  className={SNT_BTN_WARNING}
                >
                  Simulate Payment Failure
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null || !invoices.some((i) => i.status === 'paid')}
                  onClick={() => handleSandboxSimulate('refund_latest')}
                  className={SNT_BTN_SECONDARY}
                >
                  Refund Latest Paid Invoice
                </button>
              </div>
            </SurfacePanel>
          )}
        </div>
      )}

      {tab === 'invoices' && (
        <div className="space-y-6">
          <SurfacePanel
            title="Payment Provider & Accepted Payment Methods"
            description="Payment methods are rendered strictly from the active server provider configuration."
            headerRight={
              <CreditCard className="w-4 h-4 text-[var(--snt-text-muted)]" aria-hidden="true" />
            }
          >
            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <span className="text-[var(--snt-text-muted)] block">
                    Active Billing Provider
                  </span>
                  <span className="font-mono text-[var(--snt-text-primary)] font-semibold">
                    {capabilities?.providerDisplayName ?? 'Unknown'}
                  </span>
                </div>
                <div>
                  <span className="text-[var(--snt-text-muted)] block">Environment Mode</span>
                  <span className="font-mono text-[var(--snt-text-primary)] uppercase">
                    {capabilities?.environment ?? 'sandbox'}
                  </span>
                </div>
                <div>
                  <span className="text-[var(--snt-text-muted)] block">Credential Readiness</span>
                  <span
                    className={`font-mono ${
                      capabilities?.configured
                        ? 'text-[var(--snt-ok-text)]'
                        : 'text-[var(--snt-warn-text)]'
                    }`}
                  >
                    {capabilities?.configured
                      ? 'Configured (Webhook Secret Ready)'
                      : 'Credentials Required'}
                  </span>
                </div>
              </div>

              {capabilities?.unconfiguredReason && (
                <InlineNotice tone="warning">{capabilities.unconfiguredReason}</InlineNotice>
              )}

              <div className="pt-2 border-t border-[var(--snt-border)] space-y-2">
                <p className="text-[var(--snt-text-muted)]">Accepted Checkout Payment Methods</p>
                <div className="flex flex-wrap gap-2">
                  {(capabilities?.supportedPaymentMethods ?? []).length === 0 ? (
                    <span className="text-[var(--snt-text-muted)]">
                      No payment methods configured.
                    </span>
                  ) : (
                    capabilities!.supportedPaymentMethods.map((method) => (
                      <span
                        key={method}
                        className="px-2.5 py-1 text-xs font-mono bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-sm text-[var(--snt-text-primary)]"
                      >
                        {normalizePaymentMethodLabel(method)}
                      </span>
                    ))
                  )}
                </div>
              </div>
            </div>
          </SurfacePanel>

          <SurfacePanel
            title={`Invoices & Payment Transactions (${invoices.length})`}
            description="Every invoice entry corresponds strictly to a server-verified provider webhook or prorated billing adjustment."
            headerRight={
              <FileText className="w-4 h-4 text-[var(--snt-text-muted)]" aria-hidden="true" />
            }
            padded={false}
          >
            {invoices.length === 0 ? (
              <EmptyState
                title="No billing invoices or payment transactions yet"
                description="Invoices appear here only after a verified subscription payment, prorated plan upgrade, or renewal webhook completes."
              />
            ) : (
              <>
                <div className="md:hidden divide-y divide-[var(--snt-border)]">
                  {invoices.map((inv) => (
                    <div key={inv.id} className="p-4 space-y-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <CopyableCode
                          value={inv.providerInvoiceId}
                          label={`Copy invoice ${inv.providerInvoiceId}`}
                        />
                        <InvoiceStatusText status={inv.status} />
                      </div>
                      <p className="text-[var(--snt-text-secondary)]">{inv.description}</p>
                      <div className="flex items-center justify-between font-mono text-[11px] text-[var(--snt-text-muted)] tabular-nums">
                        <span>{formatDate(inv.createdAtMs)}</span>
                        <span className="text-[var(--snt-text-primary)] font-semibold">
                          {formatUsdCents(inv.amountCents, inv.currency)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-[var(--snt-border)] text-[11px] text-[var(--snt-text-muted)] bg-[var(--snt-bg-table-head)]">
                        <th className="py-2.5 px-4 font-medium">Invoice Reference</th>
                        <th className="py-2.5 px-4 font-medium">Date</th>
                        <th className="py-2.5 px-4 font-medium">Description</th>
                        <th className="py-2.5 px-4 font-medium">Provider</th>
                        <th className="py-2.5 px-4 font-medium">Status</th>
                        <th className="py-2.5 px-4 font-medium text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--snt-border)]">
                      {invoices.map((inv) => (
                        <tr key={inv.id} className="hover:bg-[var(--snt-bg-hover)]">
                          <td className="py-2.5 px-4 font-mono text-[var(--snt-text-primary)] whitespace-nowrap">
                            <CopyableCode
                              value={inv.providerInvoiceId}
                              label={`Copy invoice ${inv.providerInvoiceId}`}
                            />
                          </td>
                          <td className="py-2.5 px-4 font-mono text-[var(--snt-text-muted)] whitespace-nowrap">
                            {formatDate(inv.createdAtMs)}
                          </td>
                          <td className="py-2.5 px-4 text-[var(--snt-text-secondary)]">
                            {inv.description}
                          </td>
                          <td className="py-2.5 px-4 font-mono text-[var(--snt-text-muted)] uppercase whitespace-nowrap">
                            {inv.provider}
                          </td>
                          <td className="py-2.5 px-4 whitespace-nowrap">
                            <InvoiceStatusText status={inv.status} />
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono text-[var(--snt-text-primary)] tabular-nums whitespace-nowrap">
                            {formatUsdCents(inv.amountCents, inv.currency)}
                            {inv.refundedAmountCents && inv.refundedAmountCents > 0 ? (
                              <span className="text-[var(--snt-text-muted)] block text-[11px]">
                                Refunded {formatUsdCents(inv.refundedAmountCents, inv.currency)}
                              </span>
                            ) : null}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </SurfacePanel>
        </div>
      )}

      {tab === 'events' && (
        <SurfacePanel
          title={`Verified Billing Event Ledger (${events.length})`}
          description="Chronological log of trial activations, HMAC-verified webhooks, plan changes, and out-of-order protections."
          padded={false}
        >
          {events.length === 0 ? (
            <EmptyState
              title="No billing lifecycle events recorded yet"
              description="Trial activations, verified payment webhooks, and plan upgrades will be logged here."
            />
          ) : (
            <div className="divide-y divide-[var(--snt-border)]">
              {events.map((evt) => (
                <div
                  key={evt.id}
                  className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[var(--snt-text-primary)] font-semibold">
                        {evt.eventType}
                      </span>
                      <span className="font-mono text-[11px] text-[var(--snt-text-muted)]">
                        {evt.statusBefore} → {evt.statusAfter} ({evt.planAfter})
                      </span>
                    </div>
                    <p className="text-[var(--snt-text-secondary)]">{evt.summary}</p>
                    <p className="font-mono text-[11px] text-[var(--snt-text-muted)] truncate">
                      Provider: {evt.provider} · Event ID: {evt.providerEventId}
                    </p>
                  </div>
                  <span className="font-mono text-[11px] text-[var(--snt-text-muted)] tabular-nums shrink-0">
                    {formatRelativeTime(evt.receivedAtMs)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </SurfacePanel>
      )}

      {/* Pre-Checkout Transparent Review Drawer */}
      <DetailDrawer
        open={Boolean(checkoutDraft && checkoutDraftPricing)}
        title="Review Subscription & Checkout Terms"
        subtitle={
          checkoutDraft
            ? `${getBillingPlanSpec(checkoutDraft.planId).name} · ${checkoutDraft.cadence.toUpperCase()}`
            : undefined
        }
        onClose={() => setCheckoutDraft(null)}
      >
        {checkoutDraft && checkoutDraftPricing && (
          <div className="space-y-5 text-xs">
            <div className="bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-md p-4 space-y-2.5">
              <div className="flex justify-between">
                <span className="text-[var(--snt-text-muted)]">Plan Tier</span>
                <span className="font-mono text-[var(--snt-text-primary)] font-semibold">
                  {checkoutDraftPricing.plan.name}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--snt-text-muted)]">Billing Cadence</span>
                <span className="font-mono text-[var(--snt-text-secondary)] uppercase">
                  {checkoutDraft.cadence}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--snt-text-muted)]">Due Today</span>
                <span className="font-mono text-[var(--snt-ok-text)] font-semibold tabular-nums">
                  {checkoutDraft.startWithTrial
                    ? formatUsdCents(0, currency)
                    : formatUsdCents(checkoutDraftPricing.billedAmountCents ?? 0, currency)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--snt-text-muted)]">
                  {checkoutDraft.startWithTrial
                    ? `Recurring Charge After ${trialDays}-Day Trial`
                    : 'Recurring Billing Rate'}
                </span>
                <span className="font-mono text-[var(--snt-text-primary)] tabular-nums">
                  {formatUsdCents(checkoutDraftPricing.billedAmountCents ?? 0, currency)} (
                  {checkoutDraft.cadence})
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--snt-text-muted)]">Enforced Quotas</span>
                <span className="font-mono text-[var(--snt-text-primary)]">
                  {checkoutDraftPricing.plan.agentLimit} agents ·{' '}
                  {checkoutDraftPricing.plan.auditRetentionDays}d retention
                </span>
              </div>
            </div>

            <div className="space-y-2.5 text-[var(--snt-text-secondary)] leading-relaxed">
              <h4 className="font-display text-sm font-semibold text-[var(--snt-text-primary)]">
                Billing Transparency &amp; Cancellation Policy
              </h4>
              <p>
                <strong className="text-[var(--snt-text-primary)]">Free Trial Terms:</strong>{' '}
                {checkoutDraft.startWithTrial
                  ? `You will not be charged during the ${trialDays}-day trial. Trial ends ${formatDate(Date.now() + trialDays * 86_400_000)}.`
                  : 'Subscription activates immediately upon verified payment webhook confirmation.'}
              </p>
              <p>
                <strong className="text-[var(--snt-text-primary)]">Cancellation:</strong> Cancel
                anytime from Billing &amp; Subscription to stop future renewals at period end, or
                cancel immediately.
              </p>
              <p>
                <strong className="text-[var(--snt-text-primary)]">Failed Payment Policy:</strong>{' '}
                If a renewal charge fails, status moves to{' '}
                <span className="font-mono text-[var(--snt-warn-text)]">past_due</span> and new
                agent provisioning pauses until payment succeeds.
              </p>
            </div>

            <div className="space-y-2">
              <p className="text-[var(--snt-text-muted)]">
                Supported Methods via {capabilities?.providerDisplayName ?? 'Active Provider'}
              </p>
              <div className="flex flex-wrap gap-2">
                {(capabilities?.supportedPaymentMethods ?? []).map((m) => (
                  <span
                    key={m}
                    className="px-2 py-1 font-mono text-[11px] bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-sm text-[var(--snt-text-secondary)]"
                  >
                    {normalizePaymentMethodLabel(m)}
                  </span>
                ))}
              </div>
            </div>

            {!capabilities?.configured && (
              <InlineNotice tone="warning">
                {capabilities?.unconfiguredReason ||
                  'Payment provider credentials are not configured on this server yet.'}
              </InlineNotice>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[var(--snt-border)]">
              <button
                type="button"
                onClick={() => setCheckoutDraft(null)}
                className={SNT_BTN_SECONDARY}
              >
                Back
              </button>
              <button
                type="button"
                disabled={!capabilities?.configured || busyAction === 'launch_checkout'}
                onClick={handleProceedCheckout}
                className={SNT_BTN_PRIMARY}
              >
                <span>
                  {busyAction === 'launch_checkout'
                    ? 'Creating Session...'
                    : 'Proceed to Hosted Checkout'}
                </span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </DetailDrawer>

      {/* Enterprise Sales Drawer */}
      <DetailDrawer
        open={enterpriseDrawerOpen}
        title="SENTINEL Enterprise Security Agreement"
        subtitle="Custom pricing · Unlimited fleet & 7-year compliance retention"
        onClose={() => setEnterpriseDrawerOpen(false)}
      >
        <div className="space-y-4 text-xs text-[var(--snt-text-secondary)] leading-relaxed">
          <p>
            Enterprise agreements include custom SLA guarantees, unlimited autonomous AI agents,
            dedicated HMAC key custody, SIEM event streaming, and procurement invoicing (Net-30 / PO
            / Wire).
          </p>
          <div className="bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-md p-4 space-y-2">
            <p className="font-mono text-[var(--snt-text-primary)] font-semibold">
              Enterprise Provisioning Contact
            </p>
            <p>
              Security Sales &amp; Solutions Engineering:{' '}
              <span className="font-mono text-[var(--snt-text-primary)]">
                enterprise@sentinel-security.example
              </span>
            </p>
            <div className="flex flex-wrap items-center gap-2 text-[var(--snt-text-muted)]">
              <span>Tenant ID to reference:</span>
              <CopyableCode value={workspace.organization.id} label="Copy tenant ID" />
            </div>
          </div>
          <p className="text-[var(--snt-text-muted)]">
            Self-serve card checkout is intentionally disabled for custom Enterprise pricing to
            prevent unauthorized over-provisioning.
          </p>
        </div>
      </DetailDrawer>

      {/* Cancellation Confirmation Drawer */}
      <DetailDrawer
        open={cancelDrawerOpen}
        title="Cancel Subscription"
        subtitle={`Current plan: ${currentPlanSpec.name} (${status})`}
        onClose={() => setCancelDrawerOpen(false)}
      >
        <div className="space-y-5 text-xs">
          <p className="text-[var(--snt-text-secondary)] leading-relaxed">
            Choose whether to keep your organization covered through the end of the current period
            or terminate immediately.
          </p>

          <div>
            <label className="block text-[var(--snt-text-muted)] mb-1.5">
              Cancellation Reason (optional, logged to audit trail)
            </label>
            <input
              type="text"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="e.g. Consolidating environments or switching billing accounts"
              className={SNT_INPUT_CLASS}
            />
          </div>

          <div className="space-y-2.5 pt-2">
            {status === 'active' && (
              <button
                type="button"
                disabled={busyAction === 'cancel_sub'}
                onClick={() => handleCancelSubscription(false)}
                className={`${SNT_BTN_SECONDARY} w-full !py-2.5`}
              >
                Cancel at End of Period ({formatDate(sub?.currentPeriodEndMs)})
              </button>
            )}
            <button
              type="button"
              disabled={busyAction === 'cancel_sub'}
              onClick={() => setConfirmImmediateCancel(true)}
              className={`${SNT_BTN_CRITICAL} w-full !py-2.5`}
            >
              Cancel Immediately &amp; Lock Agent Provisioning
            </button>
          </div>
        </div>
      </DetailDrawer>

      <ConfirmActionDialog
        open={confirmImmediateCancel}
        title="Cancel Subscription Immediately"
        description="Immediately terminates your active SENTINEL subscription and locks new agent registration and API key issuance."
        targetLabel={`${workspace.organization.name} · ${currentPlanSpec.name} (${status})`}
        consequence="Existing fleet operations beyond active entitlements will be restricted until a new subscription is activated."
        severity="critical"
        confirmLabel="Confirm Immediate Cancellation"
        busy={busyAction === 'cancel_sub'}
        onConfirm={() => handleCancelSubscription(true)}
        onCancel={() => {
          if (busyAction !== 'cancel_sub') setConfirmImmediateCancel(false);
        }}
      />
    </div>
  );
}
