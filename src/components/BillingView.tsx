import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Calendar,
  CheckCircle2,
  CreditCard,
  Download,
  ExternalLink,
  FileText,
  Globe,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  BILLING_PLANS,
  computePlanPricing,
  formatCentsAmount,
  getBillingPlanSpec,
  isCadenceSupportedForPlan,
  isPlanDowngrade,
  isPlanUpgrade,
  normalizeCurrencyCode,
  normalizePaymentMethodLabel,
  resolveClientCheckoutStrategy,
  resolvePlanCadence,
  type BillingCadence,
  type BillingCheckoutSessionRecord,
  type BillingInvoiceRecord,
  type BillingTaxPreview,
  type PaddlePriceMappingEntry,
  type PaddleReadinessState,
  type SubscriptionStatus,
} from '../lib/billingDomain';
import type { NavSectionId } from '../lib/navigation';
import { getPaddleClient, openPaddleOverlayCheckout } from '../lib/paddleClient';
import type { SaasPlanId } from '../lib/sentinelEngine';
import { useSentinel } from '../lib/sentinelStore';
import { formatRelativeTime } from './StatusText';

import {
  SNT_BTN_CRITICAL,
  SNT_BTN_PRIMARY,
  SNT_BTN_SECONDARY,
  SNT_INPUT_CLASS,
} from './SentinelPrimitives';

type BillingViewTab = 'overview' | 'invoices' | 'events';

const COUNTRY_OPTIONS: Array<{ code: string; label: string }> = [
  { code: 'US', label: 'United States (USD)' },
  { code: 'GB', label: 'United Kingdom' },
  { code: 'DE', label: 'Germany (EU)' },
  { code: 'FR', label: 'France (EU)' },
  { code: 'CA', label: 'Canada' },
  { code: 'AU', label: 'Australia' },
  { code: 'JP', label: 'Japan' },
];

const BTN_PRIMARY = SNT_BTN_PRIMARY;
const BTN_SECONDARY = SNT_BTN_SECONDARY;
const BTN_CRITICAL = SNT_BTN_CRITICAL;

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
  return formatCentsAmount(cents, currency);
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
    trialing: { label: '7-Day Company Trial', cls: 'text-[var(--snt-text-primary)]' },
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
      return <span className="font-mono font-medium text-[var(--snt-ok-text)]">Paid</span>;
    case 'refunded':
      return <span className="font-mono font-medium text-[var(--snt-text-secondary)]">Refunded</span>;
    case 'failed':
      return <span className="font-mono font-medium text-[var(--snt-crit-text)]">Failed</span>;
    case 'open':
      return <span className="font-mono font-medium text-[var(--snt-warn-text)]">Open</span>;
  }
}

function ReadinessToneClass(state: PaddleReadinessState | undefined): string {
  switch (state) {
    case 'live_checkout_enabled':
    case 'sandbox_tested':
      return 'text-[var(--snt-ok-text)] border-[var(--snt-ok-border)] bg-[var(--snt-ok-bg)]';
    case 'live_account_approved':
    case 'sandbox_configured':
      return 'text-[var(--snt-text-primary)] border-[var(--snt-border-strong)] bg-[var(--snt-bg-elevated)]';
    case 'live_account_awaiting_approval':
    case 'live_credentials_missing':
    case 'not_configured':
    default:
      return 'text-[var(--snt-warn-text)] border-[var(--snt-warn-border)] bg-[var(--snt-warn-bg)]';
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
    user,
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
    previewBillingPrice,
    verifyPaddleCatalog,
    fetchInvoicePdfUrl,
  } = useSentinel();

  const [tab, setTab] = useState<BillingViewTab>(() =>
    resolveInitialBillingTab(section, initialTab)
  );
  const [cadence, setCadence] = useState<BillingCadence>('monthly');
  const [countryCode, setCountryCode] = useState<string>('US');
  const [planPreviews, setPlanPreviews] = useState<Record<string, BillingTaxPreview>>({});
  const [verifiedMappings, setVerifiedMappings] = useState<PaddlePriceMappingEntry[] | null>(null);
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
  const [draftPreview, setDraftPreview] = useState<BillingTaxPreview | null>(null);
  const [draftPreviewLoading, setDraftPreviewLoading] = useState(false);

  const [cancelDrawerOpen, setCancelDrawerOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [confirmImmediateCancel, setConfirmImmediateCancel] = useState(false);

  const [sandboxSession, setSandboxSession] = useState<BillingCheckoutSessionRecord | null>(null);
  const sandboxPanelRef = useRef<HTMLDivElement | null>(null);
  const checkoutInFlightRef = useRef(false);

  const [portalSessionLink, setPortalSessionLink] = useState<{
    portalUrl: string;
    provider: string;
  } | null>(null);

  const [invoicePdfUrls, setInvoicePdfUrls] = useState<Record<string, string>>({});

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

    if (
      sandboxParam &&
      billingStatus?.capabilities?.isMockProvider &&
      billingStatus?.pendingCheckout?.provider === 'mock' &&
      billingStatus?.pendingCheckout?.isSandboxCheckout &&
      billingStatus?.pendingCheckout?.id === sandboxParam
    ) {
      setSandboxSession(billingStatus.pendingCheckout);
      params.delete('sandboxCheckout');
      mutatedUrl = true;
    }

    if (mutatedUrl) {
      const qs = params.toString();
      const nextUrl = `${window.location.pathname}${qs ? `?${qs}` : ''}`;
      window.history.replaceState({}, '', nextUrl);
    }
  }, [billingStatus?.capabilities?.isMockProvider, billingStatus?.pendingCheckout, cancelCheckoutSession, refreshBilling]);

  const capabilities = billingStatus?.capabilities ?? billingCatalog?.capabilities;
  const sub = billingStatus?.subscription;
  const currency = normalizeCurrencyCode(billingCatalog?.currency, 'USD');
  const isAdmin = userRole === 'admin';
  const companyTrialDays = capabilities?.companyTrialDays ?? 7;

  const currentPlanSpec = useMemo(
    () => getBillingPlanSpec(sub?.planId ?? workspace?.organization.plan ?? 'STARTER'),
    [sub?.planId, workspace?.organization.plan]
  );

  useEffect(() => {
    if (sub?.cadence) {
      setCadence(sub.cadence);
    }
  }, [sub?.cadence]);

  useEffect(() => {
    if (
      capabilities?.activeProvider !== 'paddle' ||
      !capabilities.supportsInlineOverlayCheckout ||
      !capabilities.paddleClientToken
    ) {
      return;
    }
    getPaddleClient({
      token: capabilities.paddleClientToken,
      environment: capabilities.environment,
    }).catch(() => {
      // Errors are surfaced cleanly if checkout launch fails.
    });
  }, [
    capabilities?.activeProvider,
    capabilities?.supportsInlineOverlayCheckout,
    capabilities?.paddleClientToken,
    capabilities?.environment,
  ]);

  // Fetch localized price previews for displayed commercial plans
  useEffect(() => {
    let active = true;
    const targets: Array<{ planId: SaasPlanId; cadence: BillingCadence }> = [
      { planId: 'STARTER', cadence: 'monthly' },
      { planId: 'PROFESSIONAL', cadence: isCadenceSupportedForPlan('PROFESSIONAL', cadence) ? cadence : 'monthly' },
      { planId: 'COMPANY', cadence: 'annual' },
    ];
    Promise.all(
      targets.map(async (item) => {
        try {
          const preview = await previewBillingPrice({
            planId: item.planId,
            cadence: item.cadence,
            countryCode: countryCode || null,
          });
          return [`${item.planId}:${item.cadence}`, preview] as const;
        } catch {
          return null;
        }
      })
    ).then((entries) => {
      if (!active) return;
      const next: Record<string, BillingTaxPreview> = {};
      for (const entry of entries) {
        if (entry) next[entry[0]] = entry[1];
      }
      setPlanPreviews(next);
    });
    return () => {
      active = false;
    };
  }, [cadence, countryCode, capabilities?.configured, previewBillingPrice]);

  // Fetch authoritative pre-checkout preview when drawer opens
  useEffect(() => {
    if (!checkoutDraft) {
      setDraftPreview(null);
      return;
    }
    let active = true;
    setDraftPreviewLoading(true);
    previewBillingPrice({
      planId: checkoutDraft.planId,
      cadence: checkoutDraft.cadence,
      countryCode: countryCode || null,
    })
      .then((res) => {
        if (active) setDraftPreview(res);
      })
      .catch(() => {
        if (active) setDraftPreview(null);
      })
      .finally(() => {
        if (active) setDraftPreviewLoading(false);
      });
    return () => {
      active = false;
    };
  }, [checkoutDraft, countryCode, previewBillingPrice]);

  // Close open dialogs on Escape
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (confirmImmediateCancel && busyAction !== 'cancel_sub') {
        setConfirmImmediateCancel(false);
      } else if (cancelDrawerOpen && busyAction !== 'cancel_sub') {
        setCancelDrawerOpen(false);
      } else if (checkoutDraft && busyAction !== 'launch_checkout') {
        setCheckoutDraft(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [checkoutDraft, cancelDrawerOpen, confirmImmediateCancel, busyAction]);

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
  const customerEmail =
    user?.email ?? workspace.members.find((m) => m.role === 'admin')?.email ?? null;
  const priceMappings = verifiedMappings ?? capabilities?.commercial.priceMappings ?? [];

  const handleStartCompanyTrial = async () => {
    setBusyAction('trial_COMPANY');
    setFeedback(null);
    try {
      const updated = await startBillingTrial('COMPANY', 'annual');
      setFeedback({
        tone: 'success',
        message: `${companyTrialDays}-day Company trial activated (${updated.trial.countdownLabel}).`,
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Unable to start Company trial.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleVerifyPaddleCatalog = async () => {
    setBusyAction('verify_catalog');
    setFeedback(null);
    try {
      const res = await verifyPaddleCatalog();
      setVerifiedMappings(res.priceMappings);
      const verifiedCount = res.priceMappings.filter((m) => m.verifiedWithPaddle).length;
      setFeedback({
        tone: verifiedCount === res.priceMappings.length ? 'success' : 'info',
        message: `Verified ${verifiedCount} of ${res.priceMappings.length} price IDs against Paddle Catalog API (${res.capabilities.readinessLabel}).`,
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Paddle catalog verification failed.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleProceedCheckout = async () => {
    if (!checkoutDraft || checkoutInFlightRef.current) return;
    checkoutInFlightRef.current = true;
    setBusyAction('launch_checkout');
    setFeedback(null);
    let createdSession: BillingCheckoutSessionRecord | null = null;
    let sessionOpened = false;
    try {
      const session = await createBillingCheckout(checkoutDraft);
      createdSession = session;
      setCheckoutDraft(null);

      const strategy = resolveClientCheckoutStrategy({
        session,
        capabilities,
        currentOrigin: window.location.origin,
      });

      if (strategy.mode === 'mock_simulator') {
        sessionOpened = true;
        setSandboxSession(session);
        setFeedback({
          tone: 'info',
          message: `Initialized development sandbox session ${session.id}. Complete payment below via signed webhook.`,
        });
        requestAnimationFrame(() => {
          sandboxPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
        return;
      }

      if (strategy.mode === 'paddle_overlay') {
        const clientToken = capabilities?.paddleClientToken?.trim() ?? '';
        if (!clientToken) {
          throw new Error('Paddle Checkout client token is not configured on the server.');
        }
        let overlayCompleted = false;
        let overlayFailed = false;
        const opened = await openPaddleOverlayCheckout({
          token: clientToken,
          environment: strategy.environment,
          transactionId: strategy.transactionId,
          customerEmail,
          successUrl: `${window.location.origin}/?nav=billing&checkout=success&session=${encodeURIComponent(session.id)}`,
          onEvent: (event) => {
            if (event.name === 'checkout.completed') {
              overlayCompleted = true;
              setFeedback({
                tone: 'info',
                message:
                  'Payment submitted in Paddle Checkout. Waiting for verified Paddle webhook confirmation before activating entitlements.',
              });
              refreshBilling().catch(() => {});
              setTimeout(() => refreshBilling().catch(() => {}), 2500);
              setTimeout(() => refreshBilling().catch(() => {}), 5500);
            } else if (event.name === 'checkout.payment.failed') {
              overlayFailed = true;
              setFeedback({
                tone: 'error',
                message:
                  event.detail ||
                  'Payment authorization failed in Paddle Checkout. Please verify your card or payment method.',
              });
              refreshBilling().catch(() => {});
            } else if (event.name === 'checkout.error') {
              overlayFailed = true;
              setFeedback({
                tone: 'error',
                message:
                  event.detail ||
                  'Paddle Checkout reported an error while processing payment details.',
              });
            } else if (event.name === 'checkout.closed') {
              if (!overlayCompleted) {
                cancelCheckoutSession(session.id).catch(() => {});
                if (!overlayFailed) {
                  setFeedback({
                    tone: 'info',
                    message:
                      'Paddle Checkout was closed before payment completion. No charge was captured and workspace entitlements are unchanged.',
                  });
                }
              } else {
                refreshBilling().catch(() => {});
              }
            }
          },
        });
        if (opened) {
          sessionOpened = true;
          return;
        }
        throw new Error('Paddle.js could not open the checkout overlay.');
      }

      if (strategy.mode === 'hosted_redirect') {
        sessionOpened = true;
        window.location.assign(strategy.url);
        return;
      }

      throw new Error(strategy.reason);
    } catch (err) {
      if (createdSession && !sessionOpened) {
        await cancelCheckoutSession(createdSession.id).catch(() => {});
      }
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Unable to initiate Paddle Checkout.',
      });
    } finally {
      checkoutInFlightRef.current = false;
      setBusyAction(null);
    }
  };

  const handlePlanChange = async (
    targetPlanId: SaasPlanId,
    targetCadence: BillingCadence,
    effectiveAt: 'immediate' | 'period_end' = 'immediate'
  ) => {
    setBusyAction(`change_${targetPlanId}`);
    setFeedback(null);
    try {
      const updated = await changeBillingPlan({
        planId: targetPlanId,
        cadence: targetCadence,
        effectiveAt,
      });
      setFeedback({
        tone: 'success',
        message:
          updated.subscription.pendingPlanId && effectiveAt === 'period_end'
            ? `Scheduled downgrade to ${getBillingPlanSpec(targetPlanId).name} at period end (${formatDate(updated.subscription.currentPeriodEndMs)}).`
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
        message: `Generated authenticated ${res.provider} Customer Portal session.`,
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

  const handleLoadInvoicePdf = async (invoiceId: string) => {
    setBusyAction(`pdf_${invoiceId}`);
    setFeedback(null);
    try {
      const res = await fetchInvoicePdfUrl(invoiceId);
      setInvoicePdfUrls((prev) => ({ ...prev, [invoiceId]: res.url }));
      setFeedback({
        tone: 'success',
        message: 'Invoice PDF download link retrieved from Paddle Billing.',
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Invoice PDF is not available yet.',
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
          'Verified webhook processed: payment confirmed and subscription activated.',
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
    ? computePlanPricing(checkoutDraft.planId, checkoutDraft.cadence)
    : null;

  return (
    <div className="bg-[var(--snt-bg-surface)] text-[var(--snt-text-primary)] border border-[var(--snt-border)] rounded-lg p-5 sm:p-8 space-y-7">
      {/* Header */}
      <header className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-[var(--snt-border)] pb-6">
        <div className="space-y-1.5">
          <p className="text-[11px] font-mono uppercase tracking-[0.12em] text-[var(--snt-text-muted)]">
            Commercial Governance &amp; Paddle Billing
          </p>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-[var(--snt-text-primary)]">
            Billing &amp; Subscription Management
          </h1>
          <p className="text-xs sm:text-sm text-[var(--snt-text-secondary)] max-w-2xl">
            Webhook-verified subscription lifecycle, localized Paddle PricingPreview, server-enforced fleet quotas, and auditable invoices for{' '}
            <span className="font-medium text-[var(--snt-text-primary)]">{workspace.organization.name}</span>.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {capabilities && (
            <span
              className={`inline-flex items-center px-2.5 py-1.5 rounded-md border font-mono text-[11px] font-medium whitespace-nowrap ${ReadinessToneClass(capabilities.readinessState)}`}
            >
              {capabilities.readinessLabel} ({capabilities.environment})
            </span>
          )}
          <button
            type="button"
            onClick={() => refreshBilling()}
            disabled={billingLoading}
            className={BTN_SECONDARY}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${billingLoading ? 'animate-spin' : ''}`} />
            <span>Sync Billing</span>
          </button>
          {isAdmin && capabilities?.activeProvider === 'paddle' && (
            <button
              type="button"
              disabled={busyAction === 'verify_catalog'}
              onClick={handleVerifyPaddleCatalog}
              className={BTN_SECONDARY}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>{busyAction === 'verify_catalog' ? 'Verifying...' : 'Verify Paddle Catalog'}</span>
            </button>
          )}
          {isAdmin &&
            capabilities?.supportsCustomerPortal &&
            (status === 'active' || status === 'past_due' || status === 'trialing') && (
              <button
                type="button"
                disabled={busyAction === 'portal'}
                onClick={handleOpenPortal}
                className={BTN_PRIMARY}
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>{busyAction === 'portal' ? 'Opening Portal...' : 'Customer Portal'}</span>
              </button>
            )}
        </div>
      </header>

      {/* Feedback Banner */}
      {feedback && (
        <div
          role="status"
          className={`flex items-start justify-between gap-3 rounded-md border px-4 py-3 text-xs ${
            feedback.tone === 'success'
              ? 'bg-[var(--snt-ok-bg)] border-[var(--snt-ok-border)] text-[var(--snt-ok-text)]'
              : feedback.tone === 'error'
                ? 'bg-[var(--snt-crit-bg)] border-[var(--snt-crit-border)] text-[var(--snt-crit-text)]'
                : 'bg-[var(--snt-bg-inset)] border-[var(--snt-border-strong)] text-[var(--snt-text-primary)]'
          }`}
        >
          <span>{feedback.message}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="Dismiss billing notification"
            className="text-[var(--snt-text-muted)] hover:text-[var(--snt-text-primary)] shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Role Notice */}
      {!isAdmin && (
        <div className="rounded-md border border-[var(--snt-border-strong)] bg-[var(--snt-bg-inset)] px-4 py-3 text-xs text-[var(--snt-text-secondary)]">
          Read-only access (<span className="font-mono font-medium text-[var(--snt-text-primary)]">{userRole}</span>). Workspace administrators manage plan upgrades, Paddle Checkout, and subscription cancellations.
        </div>
      )}

      {/* Honest Readiness / Configuration Notice */}
      {capabilities && !capabilities.commercial.purchasingEnabled && capabilities.commercial.purchasingBlockedReason && (
        <div className="rounded-md border border-[var(--snt-warn-border)] bg-[var(--snt-warn-bg)] px-4 py-3 text-xs text-[var(--snt-warn-text)] space-y-1">
          <p className="font-medium">
            Checkout Activation Status: {capabilities.readinessLabel}
          </p>
          <p className="opacity-90">{capabilities.commercial.purchasingBlockedReason}</p>
        </div>
      )}

      {/* Customer Portal Ready Link */}
      {portalSessionLink && (
        <div className="bg-[var(--snt-bg-inset)] border border-[var(--snt-border-strong)] rounded-md px-4 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="min-w-0">
            <p className="font-medium text-[var(--snt-text-primary)]">
              Authenticated Customer Billing Portal Session Ready ({portalSessionLink.provider})
            </p>
            <p className="font-mono text-[11px] text-[var(--snt-text-secondary)] truncate max-w-xl">
              {portalSessionLink.portalUrl}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {portalSessionLink.portalUrl.startsWith('http') &&
              !portalSessionLink.portalUrl.includes('sandboxCheckout=') && (
                <a
                  href={portalSessionLink.portalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={BTN_PRIMARY}
                >
                  <span>Open Paddle Portal</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
            <button
              type="button"
              onClick={() => setPortalSessionLink(null)}
              className={BTN_SECONDARY}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Past Due / Expired / Pending Alerts */}
      {status === 'past_due' && (
        <div className="rounded-md border border-[var(--snt-warn-border)] bg-[var(--snt-warn-bg)] px-4 py-3.5 text-xs text-[var(--snt-warn-text)] flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <p className="font-semibold">Payment Past Due — New Agent Key Provisioning Suspended</p>
            <p className="opacity-90">
              {entitlements?.restrictionReason ||
                'Your most recent charge failed. Update payment details in Paddle Customer Portal to restore agent registration.'}
            </p>
          </div>
          {isAdmin && capabilities?.isMockProvider && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => handleSandboxSimulate('renew')}
              className={BTN_PRIMARY}
            >
              Simulate Payment Recovery (Webhook)
            </button>
          )}
        </div>
      )}

      {(status === 'expired' || status === 'canceled') && (
        <div className="rounded-md border border-[var(--snt-crit-border)] bg-[var(--snt-crit-bg)] px-4 py-3 text-xs text-[var(--snt-crit-text)] space-y-0.5">
          <p className="font-semibold">
            {status === 'expired' ? 'Company Trial Expired' : 'Subscription Canceled'}
          </p>
          <p>
            {entitlements?.restrictionReason ||
              'Subscribe to a commercial plan below to restore agent registration and active key provisioning.'}
          </p>
        </div>
      )}

      {sub?.cancelAtPeriodEnd && status === 'active' && (
        <div className="rounded-md border border-[var(--snt-warn-border)] bg-[var(--snt-warn-bg)] px-4 py-3 text-xs text-[var(--snt-warn-text)]">
          Cancellation scheduled for end of current billing period on{' '}
          <strong className="font-mono">{formatDate(sub.currentPeriodEndMs)}</strong>. Service remains active until that date.
        </div>
      )}

      {sub?.pendingPlanId && (
        <div className="rounded-md border border-[var(--snt-border-strong)] bg-[var(--snt-bg-inset)] px-4 py-3 text-xs text-[var(--snt-text-secondary)]">
          Scheduled plan change: transitioning to{' '}
          <strong className="font-mono text-[var(--snt-text-primary)]">{sub.pendingPlanId}</strong> on{' '}
          <strong className="font-mono text-[var(--snt-text-primary)]">{formatDate(sub.currentPeriodEndMs)}</strong>.
        </div>
      )}

      {/* Non-Prod Sandbox Simulator Panel when explicitly using BILLING_PROVIDER=mock */}
      {capabilities?.isMockProvider &&
        (sandboxSession?.provider === 'mock' ||
          (billingStatus?.pendingCheckout?.provider === 'mock' &&
            billingStatus?.pendingCheckout?.isSandboxCheckout)) && (
        <div
          ref={sandboxPanelRef}
          className="rounded-lg border border-[var(--snt-border-strong)] bg-[var(--snt-bg-inset)] p-5 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--snt-border)] pb-3">
            <div>
              <h2 className="font-display text-sm font-semibold text-[var(--snt-text-primary)]">
                Development Sandbox Checkout Session
              </h2>
              <p className="text-xs text-[var(--snt-text-secondary)]">
                Test webhook delivery before live Paddle keys are activated. Entitlements unlock strictly on verified HMAC webhook delivery.
              </p>
            </div>
            <span className="font-mono text-[11px] text-[var(--snt-text-muted)]">
              {(sandboxSession ?? billingStatus?.pendingCheckout)?.id}
            </span>
          </div>

          {(() => {
            const activeSess =
              sandboxSession?.provider === 'mock'
                ? sandboxSession
                : billingStatus?.pendingCheckout?.provider === 'mock'
                  ? billingStatus.pendingCheckout
                  : null;
            if (!activeSess) return null;
            const targetSpec = getBillingPlanSpec(activeSess.targetPlanId);
            return (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
                <div className="lg:col-span-7 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <div>
                    <span className="text-[var(--snt-text-muted)] block">Plan</span>
                    <span className="font-mono font-semibold text-[var(--snt-text-primary)]">
                      {targetSpec.name} ({activeSess.cadence})
                    </span>
                  </div>
                  <div>
                    <span className="text-[var(--snt-text-muted)] block">Due Today</span>
                    <span className="font-mono font-semibold text-[var(--snt-text-primary)] tabular-nums">
                      {activeSess.startWithTrial
                        ? formatUsdCents(0, activeSess.currency)
                        : formatUsdCents(activeSess.amountCents, activeSess.currency)}
                    </span>
                  </div>
                  <div>
                    <span className="text-[var(--snt-text-muted)] block">Recurring</span>
                    <span className="font-mono text-[var(--snt-text-primary)] tabular-nums">
                      {formatUsdCents(activeSess.amountCents, activeSess.currency)}
                    </span>
                  </div>
                  <div>
                    <span className="text-[var(--snt-text-muted)] block">Status</span>
                    <span className="font-mono uppercase text-[var(--snt-text-secondary)]">{activeSess.status}</span>
                  </div>
                </div>
                <div className="lg:col-span-5 flex flex-wrap items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={!isAdmin || busyAction !== null}
                    onClick={() => handleSandboxSimulate('complete_checkout', activeSess.id)}
                    className={BTN_PRIMARY}
                  >
                    {busyAction === 'sim_complete_checkout'
                      ? 'Confirming Webhook...'
                      : 'Complete Payment (Webhook)'}
                  </button>
                  <button
                    type="button"
                    disabled={!isAdmin || busyAction !== null}
                    onClick={() => handleSandboxSimulate('fail_checkout', activeSess.id)}
                    className={BTN_SECONDARY}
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
                    className={BTN_SECONDARY}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* Subscription Overview Cards */}
      <section
        aria-label="Subscription posture metrics"
        className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4"
      >
        <div className="bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-md p-4 space-y-1.5">
          <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--snt-text-muted)]">
            Current Workspace Plan
          </p>
          <p className="font-display text-lg font-semibold text-[var(--snt-text-primary)]">
            {currentPlanSpec.name}
          </p>
          <p className="text-xs text-[var(--snt-text-secondary)] font-mono tabular-nums">
            {computePlanPricing(
              currentPlanSpec.id,
              resolvePlanCadence(currentPlanSpec.id, sub?.cadence)
            ).displayAmount}{' '}
            {computePlanPricing(
              currentPlanSpec.id,
              resolvePlanCadence(currentPlanSpec.id, sub?.cadence)
            ).cadenceLabel}
          </p>
        </div>

        <div className="bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-md p-4 space-y-1.5">
          <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--snt-text-muted)]">
            Subscription Status
          </p>
          <p className="text-lg">
            <SubscriptionStatusText status={status} />
          </p>
          <p className="text-xs text-[var(--snt-text-secondary)] font-mono truncate">
            {sub?.lastPaymentMethodSummary
              ? `Method: ${sub.lastPaymentMethodSummary}`
              : `Provider: ${capabilities?.providerDisplayName ?? 'Paddle Billing'}`}
          </p>
        </div>

        <div className="bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-md p-4 space-y-1.5">
          <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--snt-text-muted)]">
            {status === 'trialing' ? 'Trial Countdown' : 'Current Billing Period'}
          </p>
          <p className="font-mono text-lg font-semibold text-[var(--snt-text-primary)] tabular-nums">
            {status === 'trialing'
              ? trialInfo?.countdownLabel || `${companyTrialDays}d trial`
              : sub?.currentPeriodEndMs
                ? formatDate(sub.currentPeriodEndMs)
                : 'Not subscribed'}
          </p>
          <p className="text-xs text-[var(--snt-text-secondary)]">
            {status === 'trialing' && sub?.trialEndsAtMs
              ? `Trial ends ${formatDate(sub.trialEndsAtMs)}`
              : status === 'active'
                ? sub?.cancelAtPeriodEnd
                  ? 'Cancels at period end'
                  : 'Auto-renew active'
                : 'Activates upon verified payment'}
          </p>
        </div>

        <div className="bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-md p-4 space-y-1.5">
          <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--snt-text-muted)]">
            Enforced Fleet Quotas
          </p>
          <p className="font-mono text-lg font-semibold text-[var(--snt-text-primary)] tabular-nums">
            {usage.agentsUsed} / {usage.agentLimit} agents
          </p>
          <p className="text-xs text-[var(--snt-text-secondary)] font-mono tabular-nums">
            {currentPlanSpec.auditRetentionDays}-day retention · {usage.membersUsed}/{usage.seatLimit} seats
          </p>
        </div>
      </section>

      {/* Monochrome Navigation Tabs */}
      <div
        role="tablist"
        aria-label="Billing sections"
        className="flex flex-wrap items-center gap-2 border-b border-[var(--snt-border)] pb-3"
      >
        {(
          [
            { id: 'overview', label: 'Plans & Checkout' },
            { id: 'invoices', label: `Invoices & Catalog (${invoices.length})` },
            { id: 'events', label: `Billing Event Ledger (${events.length})` },
          ] as Array<{ id: BillingViewTab; label: string }>
        ).map((item) => (
          <button
            key={item.id}
            role="tab"
            type="button"
            aria-selected={tab === item.id}
            onClick={() => {
              setTab(item.id);
              if (onNavigate) {
                if (item.id === 'overview') onNavigate('billing-overview', 'overview');
                else if (item.id === 'invoices') onNavigate('billing-invoices', 'invoices');
                else onNavigate('billing-invoices', 'events');
              }
            }}
            className={`px-3.5 py-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
              tab === item.id
                ? 'bg-[var(--snt-accent-bg)] text-[var(--snt-accent-fg)]'
                : 'bg-[var(--snt-bg-inset)] text-[var(--snt-text-secondary)] border border-[var(--snt-border)] hover:bg-[var(--snt-bg-hover)] hover:text-[var(--snt-text-primary)]'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* TAB 1: PLANS & CHECKOUT */}
      {tab === 'overview' && (
        <div className="space-y-8">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="space-y-1">
              <h2 className="font-display text-base font-semibold text-[var(--snt-text-primary)]">
                Commercial Subscription Plans
              </h2>
              <p className="text-xs text-[var(--snt-text-secondary)]">
                Base pricing in USD. Select your country for localized tax preview via Paddle PricingPreview before checkout.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-2 text-xs text-[var(--snt-text-secondary)] border border-[var(--snt-border-strong)] rounded-md px-2.5 py-1.5 bg-[var(--snt-bg-inset)]">
                <Globe className="w-3.5 h-3.5 text-[var(--snt-text-muted)]" aria-hidden="true" />
                <span className="sr-only">Country for tax preview</span>
                <select
                  value={countryCode}
                  onChange={(e) => setCountryCode(e.target.value)}
                  className="bg-[var(--snt-bg-inset)] text-xs font-medium text-[var(--snt-text-primary)] focus:outline-none"
                >
                  {COUNTRY_OPTIONS.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>

              <div
                className="inline-flex items-center border border-[var(--snt-border-strong)] rounded-md p-0.5 bg-[var(--snt-bg-inset)]"
                role="group"
                aria-label="Billing interval"
              >
                <button
                  type="button"
                  onClick={() => setCadence('monthly')}
                  className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                    cadence === 'monthly'
                      ? 'bg-[var(--snt-accent-bg)] text-[var(--snt-accent-fg)]'
                      : 'text-[var(--snt-text-secondary)] hover:text-[var(--snt-text-primary)]'
                  }`}
                >
                  Monthly
                </button>
                <button
                  type="button"
                  onClick={() => setCadence('annual')}
                  className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                    cadence === 'annual'
                      ? 'bg-[var(--snt-accent-bg)] text-[var(--snt-accent-fg)]'
                      : 'text-[var(--snt-text-secondary)] hover:text-[var(--snt-text-primary)]'
                  }`}
                >
                  Annual
                </button>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {plans.map((plan) => {
              const planCadence = resolvePlanCadence(plan.id, cadence);
              const pricing = computePlanPricing(plan.id, planCadence);
              const localizedPreview = planPreviews[`${plan.id}:${planCadence}`];
              const isCurrentTier =
                (status === 'active' || status === 'trialing' || status === 'past_due') &&
                sub?.planId === plan.id;
              const isExactCurrentCadence = isCurrentTier && sub?.cadence === planCadence;
              const isUpgrade =
                (status === 'active' || status === 'trialing') &&
                isPlanUpgrade(sub?.planId ?? 'STARTER', plan.id);
              const isDowngrade =
                (status === 'active' || status === 'trialing') &&
                isPlanDowngrade(sub?.planId ?? 'STARTER', plan.id);
              const companyTrialEligible = Boolean(
                plan.id === 'COMPANY' &&
                  capabilities?.companyTrialEnabled &&
                  trialEligibility?.eligible
              );

              return (
                <div
                  key={plan.id}
                  className={`rounded-lg p-6 flex flex-col justify-between gap-6 bg-[var(--snt-bg-inset)] ${
                    isCurrentTier || plan.recommended
                      ? 'border-2 border-[var(--snt-text-primary)]'
                      : 'border border-[var(--snt-border)]'
                  }`}
                >
                  <div className="space-y-4">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-mono text-[11px] uppercase tracking-wider text-[var(--snt-text-muted)]">
                          {plan.id}
                        </p>
                        <h3 className="font-display text-xl font-semibold text-[var(--snt-text-primary)] mt-0.5">
                          {plan.name}
                        </h3>
                      </div>
                      {isCurrentTier ? (
                        <span className="font-mono text-[11px] font-semibold text-[var(--snt-ok-text)] whitespace-nowrap">
                          {status === 'trialing' ? 'Active Trial' : 'Current Plan'}
                        </span>
                      ) : plan.recommended ? (
                        <span className="font-mono text-[11px] font-semibold text-[var(--snt-text-primary)] whitespace-nowrap">
                          Recommended
                        </span>
                      ) : null}
                    </div>

                    <div>
                      <div className="flex items-baseline gap-1.5">
                        <span className="font-mono text-3xl font-semibold text-[var(--snt-text-primary)] tabular-nums">
                          {localizedPreview?.taxSource === 'paddle_pricing_preview'
                            ? localizedPreview.formattedSubtotal
                            : pricing.displayAmount}
                        </span>
                        <span className="text-xs font-medium text-[var(--snt-text-secondary)]">
                          {localizedPreview?.taxSource === 'paddle_pricing_preview'
                            ? `${localizedPreview.currency} ${pricing.cadenceLabel}`
                            : `USD ${pricing.cadenceLabel}`}
                        </span>
                      </div>

                      <p className="text-[11px] font-mono text-[var(--snt-text-muted)] mt-1">
                        {plan.id === 'STARTER'
                          ? 'Monthly billing only · No free trial'
                          : plan.id === 'COMPANY'
                            ? companyTrialEligible
                              ? `Annual billing only · ${companyTrialDays}-day trial enabled`
                              : 'Annual billing only'
                            : planCadence === 'annual'
                              ? 'Billed $1,290/yr · Save $258/yr · No free trial'
                              : 'Also available annually ($1,290/yr) · No free trial'}
                      </p>

                      {localizedPreview && localizedPreview.taxSource === 'paddle_pricing_preview' && (
                        <p className="text-[11px] font-mono text-[var(--snt-text-secondary)] mt-1 tabular-nums">
                          Est. total ({countryCode}): {localizedPreview.formattedTotal}{' '}
                          {localizedPreview.taxCents > 0
                            ? `(incl. ${localizedPreview.formattedTax} tax)`
                            : '(pre-tax)'}
                        </p>
                      )}

                      <p className="text-xs text-[var(--snt-text-secondary)] mt-2.5 leading-relaxed">
                        {plan.audience}
                      </p>
                    </div>

                    <div className="border-t border-b border-[var(--snt-border)] py-3 space-y-1 text-xs font-mono text-[var(--snt-text-primary)] tabular-nums">
                      <p>Up to {plan.agentLimit} registered AI agents</p>
                      <p>{plan.eventsPerMonthLabel}</p>
                      <p>{plan.auditRetentionDays.toLocaleString('en-US')}-day audit retention</p>
                      <p>Up to {plan.seatLimit} RBAC workspace members</p>
                    </div>

                    <ul className="space-y-2.5 text-xs text-[var(--snt-text-secondary)]">
                      {plan.features.map((feat) => (
                        <li key={feat} className="flex items-start gap-2.5">
                          <CheckCircle2
                            className="w-3.5 h-3.5 text-[var(--snt-text-primary)] shrink-0 mt-0.5"
                            aria-hidden="true"
                          />
                          <span>{feat}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="space-y-2 pt-2">
                    {status === 'none' || status === 'expired' || status === 'canceled' ? (
                      <>
                        {companyTrialEligible && capabilities?.supportsTrialWithoutPaymentMethod && (
                          <button
                            type="button"
                            disabled={!isAdmin || busyAction !== null}
                            onClick={handleStartCompanyTrial}
                            className={`${BTN_PRIMARY} w-full`}
                          >
                            {busyAction === 'trial_COMPANY'
                              ? 'Activating Company Trial...'
                              : `Start ${companyTrialDays}-Day Company Trial`}
                          </button>
                        )}
                        {companyTrialEligible && capabilities?.supportsTrialWithPaymentMethod && (
                          <button
                            type="button"
                            disabled={!isAdmin || busyAction !== null}
                            onClick={() =>
                              setCheckoutDraft({
                                planId: 'COMPANY',
                                cadence: 'annual',
                                startWithTrial: true,
                              })
                            }
                            className={`${BTN_PRIMARY} w-full`}
                          >
                            Start {companyTrialDays}-Day Company Trial
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={!isAdmin || busyAction !== null}
                          onClick={() =>
                            setCheckoutDraft({
                              planId: plan.id,
                              cadence: planCadence,
                              startWithTrial: false,
                            })
                          }
                          className={`${
                            companyTrialEligible ? BTN_SECONDARY : BTN_PRIMARY
                          } w-full`}
                        >
                          Subscribe to {plan.name} ({planCadence})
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
                                cadence: planCadence,
                                startWithTrial: false,
                              })
                            }
                            className={`${BTN_PRIMARY} w-full`}
                          >
                            Subscribe to {plan.name} ({planCadence})
                          </button>
                        )}
                        {!isCurrentTier && (
                          <button
                            type="button"
                            disabled={!isAdmin || busyAction !== null}
                            onClick={() => handlePlanChange(plan.id, planCadence, 'immediate')}
                            className={`${BTN_SECONDARY} w-full`}
                          >
                            Switch to {plan.name}
                          </button>
                        )}
                      </>
                    ) : isExactCurrentCadence ? (
                      <button type="button" disabled className={`${BTN_SECONDARY} w-full`}>
                        Current Plan ({planCadence})
                      </button>
                    ) : isUpgrade ? (
                      <button
                        type="button"
                        disabled={!isAdmin || busyAction !== null}
                        onClick={() => handlePlanChange(plan.id, planCadence, 'immediate')}
                        className={`${BTN_PRIMARY} w-full`}
                      >
                        Upgrade to {plan.name}
                      </button>
                    ) : isDowngrade ? (
                      <div className="space-y-1.5">
                        <button
                          type="button"
                          disabled={!isAdmin || busyAction !== null}
                          onClick={() => handlePlanChange(plan.id, planCadence, 'period_end')}
                          className={`${BTN_SECONDARY} w-full`}
                        >
                          Downgrade at Period End
                        </button>
                        <button
                          type="button"
                          disabled={!isAdmin || busyAction !== null}
                          onClick={() => handlePlanChange(plan.id, planCadence, 'immediate')}
                          className={`${BTN_SECONDARY} w-full text-[11px]`}
                        >
                          Downgrade Immediately
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={!isAdmin || busyAction !== null}
                        onClick={() => handlePlanChange(plan.id, planCadence, 'immediate')}
                        className={`${BTN_PRIMARY} w-full`}
                      >
                        Switch to {planCadence === 'annual' ? 'Annual' : 'Monthly'} Billing
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Trial Governance & Cancellation Controls */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-lg p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-sm font-semibold text-[var(--snt-text-primary)]">
                  Trial Policy &amp; Eligibility
                </h3>
                <ShieldCheck className="w-4 h-4 text-[var(--snt-text-secondary)]" aria-hidden="true" />
              </div>
              <div className="space-y-2 text-xs text-[var(--snt-text-secondary)]">
                <div className="flex justify-between border-b border-[var(--snt-border)] pb-2">
                  <span className="text-[var(--snt-text-muted)]">Starter &amp; Professional Trials</span>
                  <span className="font-mono text-[var(--snt-text-primary)]">Disabled (No Free Trial)</span>
                </div>
                <div className="flex justify-between border-b border-[var(--snt-border)] pb-2">
                  <span className="text-[var(--snt-text-muted)]">Company Plan 7-Day Trial</span>
                  <span className="font-mono text-[var(--snt-text-primary)]">
                    {capabilities?.companyTrialEnabled
                      ? `Enabled (${companyTrialDays} days)`
                      : 'Not Enabled'}
                  </span>
                </div>
                <div className="flex justify-between border-b border-[var(--snt-border)] pb-2">
                  <span className="text-[var(--snt-text-muted)]">Organization Eligibility</span>
                  <span className="font-mono text-[var(--snt-text-primary)]">
                    {!capabilities?.companyTrialEnabled
                      ? 'Unavailable'
                      : trialEligibility?.eligible
                        ? 'Eligible for Company Trial'
                        : 'Claimed / Exhausted'}
                  </span>
                </div>
                <p className="text-[var(--snt-text-secondary)] leading-relaxed pt-1">
                  {trialEligibility?.reason ||
                    'Company 7-day trials are only available when configured in Paddle Billing and explicitly enabled by an administrator.'}
                </p>
              </div>
            </div>

            <div className="bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-lg p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-sm font-semibold text-[var(--snt-text-primary)]">
                  Subscription Cancellation &amp; Billing Controls
                </h3>
                <Calendar className="w-4 h-4 text-[var(--snt-text-secondary)]" aria-hidden="true" />
              </div>
              <p className="text-xs text-[var(--snt-text-secondary)] leading-relaxed">
                Schedule cancellation for the end of your current period (
                <span className="font-mono text-[var(--snt-text-primary)]">{formatDate(sub?.currentPeriodEndMs)}</span>
                ) or terminate immediately. Paid subscriptions can also manage payment methods inside the Paddle Customer Portal.
              </p>
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={
                    !isAdmin ||
                    (status !== 'active' && status !== 'trialing' && status !== 'past_due')
                  }
                  onClick={() => setCancelDrawerOpen(true)}
                  className={BTN_CRITICAL}
                >
                  Cancel Subscription
                </button>
                <button
                  type="button"
                  onClick={() => setTab('invoices')}
                  className={BTN_SECONDARY}
                >
                  View Invoices &amp; Price Mapping
                </button>
              </div>
            </div>
          </div>

          {capabilities?.isMockProvider && isAdmin && (
            <div className="bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-lg p-5 space-y-3">
              <div>
                <h3 className="font-display text-sm font-semibold text-[var(--snt-text-primary)]">
                  Development Sandbox Webhook Simulator
                </h3>
                <p className="text-xs text-[var(--snt-text-secondary)]">
                  Active only in non-production environments when BILLING_PROVIDER=mock. Every action dispatches a signed webhook.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busyAction !== null || status !== 'trialing'}
                  onClick={() => handleSandboxSimulate('expire_trial')}
                  className={BTN_SECONDARY}
                >
                  Expire Active Trial
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null || (status !== 'active' && status !== 'past_due')}
                  onClick={() => handleSandboxSimulate('renew')}
                  className={BTN_SECONDARY}
                >
                  Simulate Renewal Webhook
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null || status !== 'active'}
                  onClick={() => handleSandboxSimulate('payment_failed')}
                  className={BTN_SECONDARY}
                >
                  Simulate Payment Failure
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null || !invoices.some((i) => i.status === 'paid')}
                  onClick={() => handleSandboxSimulate('refund_latest')}
                  className={BTN_SECONDARY}
                >
                  Refund Latest Paid Invoice
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: INVOICES, PAYMENT METHODS & PADDLE CATALOG MAPPING */}
      {tab === 'invoices' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-5 bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-lg p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-sm font-semibold text-[var(--snt-text-primary)]">
                  Payment Gateway &amp; Enabled Methods
                </h2>
                <CreditCard className="w-4 h-4 text-[var(--snt-text-secondary)]" aria-hidden="true" />
              </div>

              <div className="space-y-2.5 text-xs">
                <div className="flex justify-between border-b border-[var(--snt-border)] pb-2">
                  <span className="text-[var(--snt-text-muted)]">Billing Provider</span>
                  <span className="font-mono font-semibold text-[var(--snt-text-primary)]">
                    {capabilities?.providerDisplayName ?? 'Paddle Billing'}
                  </span>
                </div>
                <div className="flex justify-between border-b border-[var(--snt-border)] pb-2">
                  <span className="text-[var(--snt-text-muted)]">Environment</span>
                  <span className="font-mono uppercase text-[var(--snt-text-primary)]">
                    {capabilities?.environment ?? 'sandbox'}
                  </span>
                </div>
                <div className="flex justify-between border-b border-[var(--snt-border)] pb-2">
                  <span className="text-[var(--snt-text-muted)]">Readiness State</span>
                  <span className="font-mono text-[var(--snt-text-primary)]">
                    {capabilities?.readinessLabel ?? 'Not configured'}
                  </span>
                </div>
                <div className="flex justify-between border-b border-[var(--snt-border)] pb-2">
                  <span className="text-[var(--snt-text-muted)]">Paddle.js Overlay Token</span>
                  <span className="font-mono text-[var(--snt-text-primary)]">
                    {capabilities?.clientTokenConfigured ? 'Configured' : 'Not Configured'}
                  </span>
                </div>
              </div>

              <div className="space-y-2">
                <p className="text-xs text-[var(--snt-text-muted)]">Enabled Payment Methods</p>
                <div className="flex flex-wrap gap-2">
                  {(capabilities?.supportedPaymentMethods ?? []).length === 0 ? (
                    <span className="text-xs text-[var(--snt-text-muted)]">No methods configured.</span>
                  ) : (
                    capabilities!.supportedPaymentMethods.map((method) => (
                      <span
                        key={method}
                        className="px-2.5 py-1 text-xs font-mono bg-[var(--snt-bg-surface)] border border-[var(--snt-border-strong)] rounded text-[var(--snt-text-primary)]"
                      >
                        {normalizePaymentMethodLabel(method)}
                      </span>
                    ))
                  )}
                </div>
              </div>
            </div>

            <div className="lg:col-span-7 bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-lg overflow-hidden">
              <div className="px-5 py-4 border-b border-[var(--snt-border)] flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="font-display text-sm font-semibold text-[var(--snt-text-primary)]">
                    Paddle Catalog Price Mapping
                  </h2>
                  <p className="text-xs text-[var(--snt-text-secondary)]">
                    Centralized environment mapping for Starter, Professional, and Company prices.
                  </p>
                </div>
                {isAdmin && capabilities?.activeProvider === 'paddle' && (
                  <button
                    type="button"
                    disabled={busyAction === 'verify_catalog'}
                    onClick={handleVerifyPaddleCatalog}
                    className={BTN_SECONDARY}
                  >
                    Verify Catalog
                  </button>
                )}
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-[var(--snt-border)] bg-[var(--snt-bg-table-head)] text-[11px] text-[var(--snt-text-muted)]">
                      <th className="py-2.5 px-4 font-medium">Plan</th>
                      <th className="py-2.5 px-4 font-medium">Env Var</th>
                      <th className="py-2.5 px-4 font-medium">Price ID</th>
                      <th className="py-2.5 px-4 font-medium">Catalog Check</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--snt-border)]">
                    {priceMappings.map((entry) => (
                      <tr key={`${entry.planId}_${entry.cadence}`} className="hover:bg-[var(--snt-bg-hover)]">
                        <td className="py-2.5 px-4 font-mono text-[var(--snt-text-primary)] whitespace-nowrap">
                          {entry.planId} ({entry.cadence})
                        </td>
                        <td className="py-2.5 px-4 font-mono text-[var(--snt-text-secondary)] whitespace-nowrap">
                          {entry.envVar}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-[var(--snt-text-primary)] whitespace-nowrap">
                          {entry.priceIdMasked ?? 'Unset'}
                        </td>
                        <td className="py-2.5 px-4 font-mono whitespace-nowrap">
                          {entry.verifiedWithPaddle ? (
                            <span className="text-[var(--snt-ok-text)]">
                              Verified {entry.paddleUnitAmountCents !== null ? formatUsdCents(entry.paddleUnitAmountCents, entry.paddleCurrency || 'USD') : ''}
                            </span>
                          ) : entry.verificationError ? (
                            <span className="text-[var(--snt-crit-text)]" title={entry.verificationError}>
                              Verification Failed ({entry.verificationError})
                            </span>
                          ) : entry.configured ? (
                            <span className="text-[var(--snt-text-secondary)]">Configured (unverified)</span>
                          ) : (
                            <span className="text-[var(--snt-warn-text)]">Missing</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Invoices Table */}
          <div className="bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-[var(--snt-border)] flex items-center justify-between">
              <div>
                <h2 className="font-display text-sm font-semibold text-[var(--snt-text-primary)]">
                  Invoices &amp; Payment History ({invoices.length})
                </h2>
                <p className="text-xs text-[var(--snt-text-secondary)]">
                  Recorded exclusively from verified Paddle transactions, renewals, and refunds.
                </p>
              </div>
              <FileText className="w-4 h-4 text-[var(--snt-text-muted)]" aria-hidden="true" />
            </div>

            {invoices.length === 0 ? (
              <div className="px-6 py-12 text-center space-y-1.5">
                <p className="text-sm font-medium text-[var(--snt-text-primary)]">
                  No invoices or payment transactions yet
                </p>
                <p className="text-xs text-[var(--snt-text-secondary)] max-w-md mx-auto">
                  Invoices appear automatically after a verified subscription transaction or renewal webhook completes.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-[var(--snt-border)] bg-[var(--snt-bg-table-head)] text-[11px] text-[var(--snt-text-muted)]">
                      <th className="py-2.5 px-4 font-medium">Reference</th>
                      <th className="py-2.5 px-4 font-medium">Date</th>
                      <th className="py-2.5 px-4 font-medium">Description</th>
                      <th className="py-2.5 px-4 font-medium">Method</th>
                      <th className="py-2.5 px-4 font-medium">Status</th>
                      <th className="py-2.5 px-4 font-medium text-right">Amount</th>
                      <th className="py-2.5 px-4 font-medium text-right">Invoice PDF</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--snt-border)]">
                    {invoices.map((inv) => {
                      const pdfUrl = invoicePdfUrls[inv.id] ?? inv.hostedInvoiceUrl;
                      return (
                        <tr key={inv.id} className="hover:bg-[var(--snt-bg-hover)]">
                          <td className="py-3 px-4 font-mono text-[var(--snt-text-primary)] whitespace-nowrap">
                            {inv.providerInvoiceId}
                          </td>
                          <td className="py-3 px-4 font-mono text-[var(--snt-text-secondary)] whitespace-nowrap">
                            {formatDate(inv.createdAtMs)}
                          </td>
                          <td className="py-3 px-4 text-[var(--snt-text-secondary)]">{inv.description}</td>
                          <td className="py-3 px-4 font-mono text-[var(--snt-text-secondary)] whitespace-nowrap">
                            {inv.paymentMethodSummary || inv.provider.toUpperCase()}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <InvoiceStatusText status={inv.status} />
                          </td>
                          <td className="py-3 px-4 text-right font-mono text-[var(--snt-text-primary)] tabular-nums whitespace-nowrap">
                            {formatUsdCents(inv.amountCents, inv.currency)}
                            {inv.taxCents && inv.taxCents > 0 ? (
                              <span className="block text-[11px] text-[var(--snt-text-muted)]">
                                Incl. {formatUsdCents(inv.taxCents, inv.currency)} tax
                              </span>
                            ) : null}
                            {inv.refundedAmountCents && inv.refundedAmountCents > 0 ? (
                              <span className="block text-[11px] text-[var(--snt-text-muted)]">
                                Refunded {formatUsdCents(inv.refundedAmountCents, inv.currency)}
                              </span>
                            ) : null}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            {pdfUrl ? (
                              <a
                                href={pdfUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--snt-text-primary)] underline underline-offset-4 hover:opacity-80"
                              >
                                <Download className="w-3.5 h-3.5" />
                                <span>Download PDF</span>
                              </a>
                            ) : inv.provider === 'paddle' &&
                              inv.providerInvoiceId.startsWith('txn_') ? (
                              <button
                                type="button"
                                disabled={busyAction === `pdf_${inv.id}`}
                                onClick={() => handleLoadInvoicePdf(inv.id)}
                                className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--snt-text-secondary)] hover:text-[var(--snt-text-primary)] underline underline-offset-4 cursor-pointer"
                              >
                                <Download className="w-3.5 h-3.5" />
                                <span>
                                  {busyAction === `pdf_${inv.id}` ? 'Fetching...' : 'Get PDF'}
                                </span>
                              </button>
                            ) : (
                              <span className="font-mono text-[11px] text-[var(--snt-text-muted)]">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: BILLING EVENT LEDGER */}
      {tab === 'events' && (
        <div className="bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-[var(--snt-border)]">
            <h2 className="font-display text-sm font-semibold text-[var(--snt-text-primary)]">
              Verified Billing Event Ledger ({events.length})
            </h2>
            <p className="text-xs text-[var(--snt-text-secondary)]">
              Chronological audit record of trial activations, Paddle webhooks, plan changes, and replay protections.
            </p>
          </div>
          {events.length === 0 ? (
            <div className="px-6 py-12 text-center space-y-1.5">
              <p className="text-sm font-medium text-[var(--snt-text-primary)]">
                No billing lifecycle events recorded yet
              </p>
              <p className="text-xs text-[var(--snt-text-secondary)]">
                Verified payment webhooks, renewals, and plan updates appear here.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[var(--snt-border)]">
              {events.map((evt) => (
                <div
                  key={evt.id}
                  className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs hover:bg-[var(--snt-bg-hover)]"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-semibold text-[var(--snt-text-primary)]">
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
        </div>
      )}

      {/* Pre-Checkout Review Modal */}
      {checkoutDraft && checkoutDraftPricing && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="checkout-review-title"
        >
          <div className="bg-[var(--snt-bg-surface)] text-[var(--snt-text-primary)] border border-[var(--snt-border-strong)] rounded-lg max-w-lg w-full p-6 space-y-5 shadow-2xl max-h-[92vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3 border-b border-[var(--snt-border)] pb-4">
              <div>
                <h2 id="checkout-review-title" className="font-display text-lg font-semibold text-[var(--snt-text-primary)]">
                  Review Subscription &amp; Order Summary
                </h2>
                <p className="font-mono text-xs text-[var(--snt-text-secondary)] mt-0.5">
                  {checkoutDraftPricing.plan.name} · {checkoutDraft.cadence.toUpperCase()}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCheckoutDraft(null)}
                aria-label="Close checkout review"
                className="text-[var(--snt-text-muted)] hover:text-[var(--snt-text-primary)] p-1 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-md p-4 space-y-2.5 text-xs">
              <div className="flex justify-between">
                <span className="text-[var(--snt-text-secondary)]">Selected Plan</span>
                <span className="font-mono font-semibold text-[var(--snt-text-primary)]">
                  {checkoutDraftPricing.plan.name}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--snt-text-secondary)]">Billing Interval</span>
                <span className="font-mono uppercase text-[var(--snt-text-primary)]">
                  {checkoutDraft.cadence}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--snt-text-secondary)]">Subtotal</span>
                <span className="font-mono text-[var(--snt-text-primary)] tabular-nums">
                  {draftPreviewLoading
                    ? 'Calculating...'
                    : draftPreview
                      ? draftPreview.formattedSubtotal
                      : formatUsdCents(checkoutDraftPricing.billedAmountCents ?? 0, currency)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--snt-text-secondary)]">
                  Estimated Tax ({countryCode}
                  {draftPreview?.taxRate ? ` · ${draftPreview.taxRate}%` : ''})
                </span>
                <span className="font-mono text-[var(--snt-text-primary)] tabular-nums">
                  {draftPreviewLoading
                    ? 'Calculating...'
                    : draftPreview
                      ? draftPreview.formattedTax
                      : formatUsdCents(0, currency)}
                </span>
              </div>
              <div className="border-t border-[var(--snt-border)] pt-2.5 flex justify-between">
                <span className="font-semibold text-[var(--snt-text-primary)]">Total Due Today</span>
                <span className="font-mono text-sm font-semibold text-[var(--snt-text-primary)] tabular-nums">
                  {checkoutDraft.startWithTrial
                    ? formatUsdCents(0, draftPreview?.currency ?? currency)
                    : draftPreview
                      ? draftPreview.formattedTotal
                      : formatUsdCents(checkoutDraftPricing.billedAmountCents ?? 0, currency)}
                </span>
              </div>
              <div className="flex justify-between text-[11px] text-[var(--snt-text-muted)]">
                <span>
                  {checkoutDraft.startWithTrial
                    ? `Recurring after ${companyTrialDays}-day trial`
                    : 'Recurring rate'}
                </span>
                <span className="font-mono tabular-nums">
                  {(draftPreview
                    ? draftPreview.formattedTotal
                    : formatUsdCents(checkoutDraftPricing.billedAmountCents ?? 0, currency)) +
                    ` / ${checkoutDraft.cadence === 'annual' ? 'year' : 'month'}`}
                </span>
              </div>
            </div>

            {draftPreview?.note && (
              <p className="text-[11px] text-[var(--snt-text-secondary)] leading-relaxed">{draftPreview.note}</p>
            )}

            <div className="space-y-2 text-xs text-[var(--snt-text-secondary)] leading-relaxed">
              <p>
                <strong className="text-[var(--snt-text-primary)]">Activation &amp; Webhooks:</strong> Workspace entitlements activate strictly after Paddle verifies payment via signed webhook.
              </p>
              <p>
                <strong className="text-[var(--snt-text-primary)]">Cancellation Policy:</strong> Cancel anytime from Billing &amp; Subscription to stop future renewals at period end, or cancel immediately.
              </p>
              <p>
                <strong className="text-[var(--snt-text-primary)]">Payment Methods:</strong>{' '}
                {(draftPreview?.availablePaymentMethods ?? capabilities?.supportedPaymentMethods ?? []).length > 0
                  ? (draftPreview?.availablePaymentMethods ?? capabilities?.supportedPaymentMethods ?? [])
                      .map((m) => normalizePaymentMethodLabel(m))
                      .join(', ')
                  : 'Handled securely in Paddle Checkout'}
                . Final method availability is determined by Paddle Checkout for your region.
              </p>
            </div>

            {capabilities && !capabilities.commercial.purchasingEnabled && (
              <div className="rounded-md border border-[var(--snt-warn-border)] bg-[var(--snt-warn-bg)] px-3.5 py-2.5 text-xs text-[var(--snt-warn-text)]">
                {capabilities.commercial.purchasingBlockedReason ||
                  'Paddle checkout credentials or catalog configuration are incomplete on this server.'}
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[var(--snt-border)]">
              <button
                type="button"
                onClick={() => setCheckoutDraft(null)}
                className={BTN_SECONDARY}
              >
                Back
              </button>
              <button
                type="button"
                disabled={
                  !capabilities?.commercial.purchasingEnabled || busyAction === 'launch_checkout'
                }
                onClick={handleProceedCheckout}
                className={BTN_PRIMARY}
              >
                <span>
                  {busyAction === 'launch_checkout'
                    ? 'Preparing Checkout...'
                    : capabilities?.isMockProvider
                      ? 'Continue to Sandbox Checkout'
                      : 'Proceed to Paddle Checkout'}
                </span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Cancellation Modal */}
      {cancelDrawerOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cancel-sub-title"
        >
          <div className="bg-[var(--snt-bg-surface)] text-[var(--snt-text-primary)] border border-[var(--snt-border-strong)] rounded-lg max-w-md w-full p-6 space-y-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-[var(--snt-border)] pb-3">
              <div>
                <h2 id="cancel-sub-title" className="font-display text-lg font-semibold text-[var(--snt-text-primary)]">
                  Cancel Subscription
                </h2>
                <p className="font-mono text-xs text-[var(--snt-text-secondary)] mt-0.5">
                  {currentPlanSpec.name} ({status})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCancelDrawerOpen(false)}
                aria-label="Close cancellation dialog"
                className="text-[var(--snt-text-muted)] hover:text-[var(--snt-text-primary)] p-1 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-[var(--snt-text-secondary)] leading-relaxed">
              Choose whether to keep your workspace active through the end of the current period or terminate immediately.
            </p>

            <div>
              <label className="block text-xs font-medium text-[var(--snt-text-secondary)] mb-1.5">
                Cancellation Reason (optional, recorded in audit logs)
              </label>
              <input
                type="text"
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="e.g. Consolidating environments or switching billing accounts"
                className={SNT_INPUT_CLASS}
              />
            </div>

            {confirmImmediateCancel ? (
              <div className="rounded-md border border-[var(--snt-crit-border)] bg-[var(--snt-crit-bg)] p-3.5 space-y-3 text-xs text-[var(--snt-crit-text)]">
                <p className="font-semibold">
                  Confirm immediate termination? New agent registration and key issuance will be locked immediately.
                </p>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={busyAction === 'cancel_sub'}
                    onClick={() => setConfirmImmediateCancel(false)}
                    className={BTN_SECONDARY}
                  >
                    Keep Active
                  </button>
                  <button
                    type="button"
                    disabled={busyAction === 'cancel_sub'}
                    onClick={() => handleCancelSubscription(true)}
                    className={BTN_CRITICAL}
                  >
                    {busyAction === 'cancel_sub' ? 'Canceling...' : 'Confirm Immediate Cancel'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-2 pt-1">
                {status === 'active' && (
                  <button
                    type="button"
                    disabled={busyAction === 'cancel_sub'}
                    onClick={() => handleCancelSubscription(false)}
                    className={`${BTN_SECONDARY} w-full py-2.5`}
                  >
                    Cancel at Period End ({formatDate(sub?.currentPeriodEndMs)})
                  </button>
                )}
                <button
                  type="button"
                  disabled={busyAction === 'cancel_sub'}
                  onClick={() => setConfirmImmediateCancel(true)}
                  className={`${BTN_CRITICAL} w-full py-2.5`}
                >
                  Cancel Immediately &amp; Lock Agent Provisioning
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
