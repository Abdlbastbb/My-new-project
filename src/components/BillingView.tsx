import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  CreditCard,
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
  isSafePayPalApproveUrl,
  normalizeCurrencyCode,
  normalizePaymentMethodLabel,
  resolveClientCheckoutStrategy,
  resolvePlanCadence,
  type BillingCadence,
  type BillingCheckoutSessionRecord,
  type BillingInvoiceRecord,
  type BillingTaxPreview,
  type PayPalCatalogVerificationReport,
  type PayPalPlanMappingEntry,
  type PayPalReadinessState,
  type SubscriptionStatus,
} from '../lib/billingDomain';
import type { NavSectionId } from '../lib/navigation';
import { renderPayPalSubscriptionButtons } from '../lib/paypalClient';
import {
  ALL_PAYPAL_HOSTED_BUTTON_LIST,
  resolveHostedButtonForPlanCard,
  resolvePayPalPublicClientConfig,
} from '../lib/paypalHostedButtons';
import type { SaasPlanId } from '../lib/sentinelEngine';
import { useSentinel } from '../lib/sentinelStore';
import { PayPalHostedButtonPanel } from './PayPalHostedButtonPanel';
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
    suspended: { label: 'Suspended', cls: 'text-[var(--snt-crit-text)]' },
    canceled: { label: 'Canceled', cls: 'text-[var(--snt-crit-text)]' },
    expired: { label: 'Expired', cls: 'text-[var(--snt-crit-text)]' },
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

function ReadinessToneClass(state: PayPalReadinessState | undefined): string {
  switch (state) {
    case 'live_checkout_enabled':
    case 'sandbox_tested':
      return 'text-[var(--snt-ok-text)] border-[var(--snt-ok-border)] bg-[var(--snt-ok-bg)]';
    case 'sandbox_configured':
      return 'text-[var(--snt-text-primary)] border-[var(--snt-border-strong)] bg-[var(--snt-bg-elevated)]';
    case 'live_credentials_missing':
    case 'live_checkout_disabled':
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
    userRole,
    workspace,
    billingCatalog,
    billingCatalogError,
    billingStatus,
    billingLoading,
    refreshBilling,
    createBillingCheckout,
    verifyPayPalSubscription,
    verifyPayPalOrder,
    changeBillingPlan,
    cancelBillingSubscription,
    cancelCheckoutSession,
    previewBillingPrice,
    verifyPayPalCatalog,
    provisionPayPalPlans,
    registerPayPalWebhook,
  } = useSentinel();

  const [tab, setTab] = useState<BillingViewTab>(() =>
    resolveInitialBillingTab(section, initialTab)
  );
  const [cadence, setCadence] = useState<BillingCadence>('monthly');
  const [countryCode, setCountryCode] = useState<string>('US');
  const [planPreviews, setPlanPreviews] = useState<Record<string, BillingTaxPreview>>({});
  const [verifiedMappings, setVerifiedMappings] = useState<PayPalPlanMappingEntry[] | null>(null);
  const [catalogReport, setCatalogReport] = useState<PayPalCatalogVerificationReport | null>(null);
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

  const [sdkButtonsReady, setSdkButtonsReady] = useState(false);
  const [sdkButtonsError, setSdkButtonsError] = useState<string | null>(null);
  const paypalButtonsContainerRef = useRef<HTMLDivElement | null>(null);
  const activeCheckoutSessionRef = useRef<BillingCheckoutSessionRecord | null>(null);
  const checkoutInFlightRef = useRef(false);

  const [pendingRevisionApprovalUrl, setPendingRevisionApprovalUrl] = useState<string | null>(null);
  const [cancelDrawerOpen, setCancelDrawerOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [manualPaymentIdInput, setManualPaymentIdInput] = useState('');

  useEffect(() => {
    setTab(resolveInitialBillingTab(section, initialTab));
  }, [section, initialTab]);

  const capabilities = billingStatus?.capabilities ?? billingCatalog?.capabilities;
  const checkoutArchitecture = capabilities?.checkoutArchitecture ?? 'hosted_buttons';
  const payPalPublicConfig = resolvePayPalPublicClientConfig({
    viteClientId: import.meta.env.VITE_PAYPAL_CLIENT_ID,
    catalogClientId: capabilities?.paypalClientId,
    environment: capabilities?.environment,
  });
  const sub = billingStatus?.subscription;
  const currency = normalizeCurrencyCode(billingCatalog?.currency, 'USD');
  const isAdmin = userRole === 'admin';
  const companyTrialDays = capabilities?.companyTrialDays ?? 7;

  // Handle return URL parameters after PayPal approval redirect (never unlocks without server verification)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const checkoutParam = params.get('checkout');
    const sessionParam = params.get('session') || undefined;
    const subscriptionIdParam = params.get('subscription_id') || undefined;
    const orderIdParam =
      params.get('order_id') || params.get('token') || params.get('tx') || undefined;

    let mutatedUrl = false;
    if (checkoutParam === 'success') {
      if (subscriptionIdParam && isAdmin) {
        setBusyAction('verify_subscription');
        verifyPayPalSubscription({
          subscriptionId: subscriptionIdParam,
          sessionId: sessionParam,
        })
          .then((res) => {
            setFeedback({
              tone: res.activated ? 'success' : 'info',
              message: res.activated
                ? `PayPal subscription ${subscriptionIdParam} verified with PayPal (${res.remoteStatus}). Workspace entitlements are active.`
                : `PayPal subscription ${subscriptionIdParam} returned status ${res.remoteStatus}. Entitlements unlock after verified PayPal activation.`,
            });
          })
          .catch((err) => {
            setFeedback({
              tone: 'error',
              message:
                err instanceof Error
                  ? err.message
                  : 'Unable to verify PayPal subscription return.',
            });
          })
          .finally(() => setBusyAction(null));
      } else if (orderIdParam && isAdmin) {
        setBusyAction('verify_order');
        verifyPayPalOrder({ orderOrCaptureId: orderIdParam })
          .then((res) => {
            setFeedback({
              tone: res.activated ? 'success' : 'info',
              message: res.activated
                ? `PayPal payment ${res.captureId || res.orderId} verified (${res.remoteStatus}). Workspace entitlements are active.`
                : `PayPal order ${res.orderId} returned status ${res.remoteStatus}. Entitlements activate once payment completes.`,
            });
          })
          .catch((err) => {
            setFeedback({
              tone: 'error',
              message:
                err instanceof Error
                  ? err.message
                  : 'Unable to verify PayPal order return.',
            });
          })
          .finally(() => setBusyAction(null));
      } else {
        setFeedback({
          tone: 'info',
          message: `PayPal checkout redirect received${sessionParam ? ` (${sessionParam})` : ''}. Entitlements activate strictly after PayPal server/webhook confirmation.`,
        });
        refreshBilling().catch(() => {});
      }
      params.delete('checkout');
      params.delete('session');
      params.delete('subscription_id');
      params.delete('order_id');
      params.delete('ba_token');
      params.delete('token');
      params.delete('tx');
      params.delete('st');
      params.delete('amt');
      params.delete('cc');
      params.delete('PayerID');
      mutatedUrl = true;
    } else if (checkoutParam === 'cancel') {
      if (sessionParam) {
        cancelCheckoutSession(sessionParam)
          .then(() => {
            setFeedback({
              tone: 'info',
              message:
                'PayPal checkout was canceled before completion. No payment was captured and workspace entitlements are unchanged.',
            });
          })
          .catch(() => {});
      }
      params.delete('checkout');
      params.delete('session');
      params.delete('order_id');
      params.delete('token');
      mutatedUrl = true;
    }

    if (mutatedUrl) {
      const qs = params.toString();
      const nextUrl = `${window.location.pathname}${qs ? `?${qs}` : ''}`;
      window.history.replaceState({}, '', nextUrl);
    }
  }, [cancelCheckoutSession, isAdmin, refreshBilling, verifyPayPalOrder, verifyPayPalSubscription]);

  const currentPlanSpec = useMemo(
    () => getBillingPlanSpec(sub?.planId ?? workspace?.organization.plan ?? 'STARTER'),
    [sub?.planId, workspace?.organization.plan]
  );

  useEffect(() => {
    if (sub?.cadence) {
      setCadence(sub.cadence);
    }
  }, [sub?.cadence]);

  // Fetch base price previews for displayed commercial plans
  useEffect(() => {
    let active = true;
    const targets: Array<{ planId: SaasPlanId; cadence: BillingCadence }> = [
      { planId: 'STARTER', cadence: 'monthly' },
      {
        planId: 'PROFESSIONAL',
        cadence: isCadenceSupportedForPlan('PROFESSIONAL', cadence) ? cadence : 'monthly',
      },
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

  // Fetch authoritative pre-checkout preview when review modal opens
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

  const checkoutStrategy = useMemo(
    () =>
      resolveClientCheckoutStrategy({
        capabilities,
        session: null,
        publicClientIdOverride: payPalPublicConfig.clientId,
        publicEnvironmentOverride: payPalPublicConfig.environment,
        currentOrigin: typeof window !== 'undefined' ? window.location.origin : undefined,
      }),
    [capabilities, payPalPublicConfig.clientId, payPalPublicConfig.environment]
  );

  // Mount official PayPal JS SDK Subscription Buttons inside the Review Modal when configured
  useEffect(() => {
    setSdkButtonsReady(false);
    setSdkButtonsError(null);
    activeCheckoutSessionRef.current = null;

    if (
      !checkoutDraft ||
      !isAdmin ||
      checkoutStrategy.mode !== 'paypal_sdk_buttons' ||
      !paypalButtonsContainerRef.current
    ) {
      return;
    }

    let cancelled = false;
    let cleanupHandle: { close: () => Promise<void> } | undefined;
    const container = paypalButtonsContainerRef.current;

    renderPayPalSubscriptionButtons({
      container,
      clientId: checkoutStrategy.clientId,
      environment: checkoutStrategy.environment,
      currency: checkoutStrategy.currency,
      createSubscription: async () => {
        if (checkoutInFlightRef.current) {
          throw new Error('Checkout request already in progress.');
        }
        checkoutInFlightRef.current = true;
        setBusyAction('launch_checkout');
        try {
          const session = await createBillingCheckout(checkoutDraft);
          activeCheckoutSessionRef.current = session;
          if (!session.paypalSubscriptionId) {
            throw new Error('Server did not return a PayPal subscription ID.');
          }
          return session.paypalSubscriptionId;
        } finally {
          checkoutInFlightRef.current = false;
          setBusyAction(null);
        }
      },
      onApprove: async (subscriptionId) => {
        setBusyAction('verify_subscription');
        try {
          const verification = await verifyPayPalSubscription({
            subscriptionId,
            sessionId: activeCheckoutSessionRef.current?.id,
          });
          setCheckoutDraft(null);
          setFeedback({
            tone: verification.activated ? 'success' : 'info',
            message: verification.activated
              ? `PayPal subscription ${subscriptionId} verified and activated (${verification.remoteStatus}).`
              : `PayPal checkout approved (${subscriptionId}, remote status: ${verification.remoteStatus}). Entitlements activate once PayPal confirms active billing.`,
          });
        } catch (err) {
          setFeedback({
            tone: 'error',
            message:
              err instanceof Error
                ? err.message
                : 'PayPal approval succeeded, but server-side subscription verification failed.',
          });
        } finally {
          setBusyAction(null);
        }
      },
      onCancel: async () => {
        if (activeCheckoutSessionRef.current) {
          await cancelCheckoutSession(activeCheckoutSessionRef.current.id).catch(() => {});
          activeCheckoutSessionRef.current = null;
        }
        setFeedback({
          tone: 'info',
          message:
            'PayPal Checkout was closed before payment approval. No charge was captured and workspace entitlements are unchanged.',
        });
      },
      onError: (err) => {
        if (cancelled) return;
        if (activeCheckoutSessionRef.current) {
          cancelCheckoutSession(activeCheckoutSessionRef.current.id).catch(() => {});
          activeCheckoutSessionRef.current = null;
        }
        setFeedback({
          tone: 'error',
          message: err.message || 'PayPal Checkout reported an error.',
        });
      },
    })
      .then((handle) => {
        if (cancelled) {
          void handle.close();
          return;
        }
        cleanupHandle = handle;
        setSdkButtonsReady(true);
      })
      .catch((err) => {
        if (cancelled) return;
        setSdkButtonsError(
          err instanceof Error
            ? err.message
            : 'Unable to initialize PayPal Subscription Buttons in this browser.'
        );
      });

    return () => {
      cancelled = true;
      if (cleanupHandle) void cleanupHandle.close();
      container.replaceChildren();
    };
  }, [
    checkoutDraft,
    checkoutStrategy,
    isAdmin,
    createBillingCheckout,
    verifyPayPalSubscription,
    cancelCheckoutSession,
  ]);

  // Close open dialogs on Escape
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (cancelDrawerOpen && busyAction !== 'cancel_sub') {
        setCancelDrawerOpen(false);
      } else if (
        checkoutDraft &&
        busyAction !== 'launch_checkout' &&
        busyAction !== 'verify_subscription'
      ) {
        setCheckoutDraft(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [checkoutDraft, cancelDrawerOpen, busyAction]);

  if (!workspace) return null;

  const plans = billingCatalog?.plans ?? BILLING_PLANS;
  const invoices = billingStatus?.invoices ?? [];
  const events = billingStatus?.events ?? [];
  const status: SubscriptionStatus = sub?.status ?? 'none';
  const hasVerifiedPaidPlan =
    status === 'active' || status === 'trialing' || status === 'past_due';
  const baselineSpec = getBillingPlanSpec('STARTER');
  const usage = billingStatus?.usage ?? {
    agentsUsed: workspace.agents.length,
    agentLimit: hasVerifiedPaidPlan ? currentPlanSpec.agentLimit : baselineSpec.agentLimit,
    membersUsed: workspace.members.length,
    seatLimit: hasVerifiedPaidPlan ? currentPlanSpec.seatLimit : baselineSpec.seatLimit,
  };
  const entitlements = billingStatus?.entitlements;
  const trialInfo = billingStatus?.trial;
  const trialEligibility = billingStatus?.trialEligibility;
  const planMappings = verifiedMappings ?? capabilities?.commercial.planMappings ?? [];
  const hostedButtonMappings =
    catalogReport?.hostedButtonMappings ??
    capabilities?.hostedButtons?.buttons ??
    ALL_PAYPAL_HOSTED_BUTTON_LIST.map((spec) => ({
      planId: spec.planId,
      cadence: spec.cadence,
      hostedButtonId: spec.hostedButtonId,
      planLabel: spec.planLabel,
      amountUsd: spec.amountUsd,
      priceLabel: spec.priceLabel,
      configured: true,
    }));

  const handleVerifyPayPalCatalog = async () => {
    setBusyAction('verify_catalog');
    setFeedback(null);
    try {
      const res = await verifyPayPalCatalog();
      setCatalogReport(res);
      setVerifiedMappings(res.planMappings);
      const arch = res.checkoutArchitecture ?? checkoutArchitecture;
      if (arch === 'hosted_buttons') {
        const mappedButtons =
          res.hostedButtonMappings?.filter((b) => b.configured).length ??
          ALL_PAYPAL_HOSTED_BUTTON_LIST.length;
        setFeedback({
          tone: res.oauthVerified
            ? 'success'
            : payPalPublicConfig.clientId
              ? 'info'
              : 'error',
          message: `${res.accountStatusMessage} ${mappedButtons}/${ALL_PAYPAL_HOSTED_BUTTON_LIST.length} PayPal Hosted Buttons mapped; webhook status: ${res.webhookStatus}.`,
        });
      } else {
        const verifiedCount = res.planMappings.filter((m) => m.verifiedWithPayPal).length;
        setFeedback({
          tone:
            res.oauthVerified &&
            res.subscriptionsApiSupported &&
            verifiedCount === res.planMappings.length
              ? 'success'
              : res.oauthVerified
                ? 'info'
                : 'error',
          message: `${res.accountStatusMessage} Verified ${verifiedCount}/${res.planMappings.length} PayPal Plan IDs; webhook status: ${res.webhookStatus}.`,
        });
      }
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'PayPal catalog verification failed.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleProvisionPayPalPlans = async () => {
    setBusyAction('provision_plans');
    setFeedback(null);
    try {
      const res = await provisionPayPalPlans();
      setCatalogReport(res.report);
      setVerifiedMappings(res.planMappings);
      const createdCount = Object.keys(res.createdPlanIds).length;
      setFeedback({
        tone: 'success',
        message:
          createdCount > 0
            ? `Created ${createdCount} missing PayPal Billing Plan(s) in ${res.capabilities.environment.toUpperCase()} and updated active plan mappings.`
            : 'All 4 SENTINEL PayPal Billing Plans are already active and matched in PayPal.',
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Unable to provision PayPal Billing Plans.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRegisterPayPalWebhook = async () => {
    setBusyAction('register_webhook');
    setFeedback(null);
    try {
      const res = await registerPayPalWebhook(
        typeof window !== 'undefined' ? window.location.origin : undefined
      );
      setCatalogReport(res.report);
      setVerifiedMappings(res.planMappings);
      setFeedback({
        tone: 'success',
        message: `PayPal webhook ${res.created ? 'registered' : 'verified'} for ${res.webhookUrl} (${res.report.webhookStatus}).`,
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Unable to register PayPal webhook.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleHostedRedirectFallback = async () => {
    if (!checkoutDraft || checkoutInFlightRef.current) return;
    checkoutInFlightRef.current = true;
    setBusyAction('launch_checkout');
    setFeedback(null);
    let createdSession: BillingCheckoutSessionRecord | null = null;
    try {
      const session = await createBillingCheckout(checkoutDraft);
      createdSession = session;
      if (isSafePayPalApproveUrl(session.checkoutUrl, window.location.origin)) {
        window.location.assign(session.checkoutUrl);
        return;
      }
      throw new Error('PayPal did not return a valid approval URL for redirect.');
    } catch (err) {
      if (createdSession) {
        await cancelCheckoutSession(createdSession.id).catch(() => {});
      }
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Unable to launch PayPal approval redirect.',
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
    setPendingRevisionApprovalUrl(null);
    try {
      const updated = await changeBillingPlan({
        planId: targetPlanId,
        cadence: targetCadence,
        effectiveAt,
      });
      if (
        updated.changeType === 'approval_required' &&
        updated.approvalUrl &&
        isSafePayPalApproveUrl(updated.approvalUrl, window.location.origin)
      ) {
        setPendingRevisionApprovalUrl(updated.approvalUrl);
        setFeedback({
          tone: 'info',
          message:
            'PayPal requires buyer re-approval for this plan revision before billing changes take effect.',
        });
        return;
      }
      setFeedback({
        tone: 'success',
        message: `PayPal subscription updated to ${getBillingPlanSpec(targetPlanId).name} (${updated.status.subscription.cadence}).`,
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

  const usesHostedButtonsTransition =
    checkoutArchitecture === 'hosted_buttons' ||
    !sub?.providerSubscriptionId ||
    !/^I-/i.test(sub.providerSubscriptionId);

  const handlePlanTransition = (targetPlanId: SaasPlanId, targetCadence: BillingCadence) => {
    if (usesHostedButtonsTransition) {
      const targetSpec = getBillingPlanSpec(targetPlanId);
      if (
        sub &&
        isPlanDowngrade(sub.planId, targetPlanId) &&
        usage.agentsUsed > targetSpec.agentLimit
      ) {
        setFeedback({
          tone: 'error',
          message: `Cannot switch to ${targetSpec.name} while ${usage.agentsUsed} agents are registered (plan limit: ${targetSpec.agentLimit}). Suspend or remove extra agents first.`,
        });
        return;
      }
      setFeedback(null);
      setCheckoutDraft({
        planId: targetPlanId,
        cadence: targetCadence,
        startWithTrial: false,
      });
      return;
    }
    void handlePlanChange(targetPlanId, targetCadence, 'immediate');
  };

  const handleCancelSubscription = async () => {
    setBusyAction('cancel_sub');
    setFeedback(null);
    try {
      await cancelBillingSubscription({
        immediate: true,
        reason: cancelReason.trim() || undefined,
      });
      setCancelDrawerOpen(false);
      setCancelReason('');
      setFeedback({
        tone: 'info',
        message:
          'PayPal subscription canceled. Recurring billing stopped and new agent key issuance is now locked.',
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Unable to cancel PayPal subscription.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleManualVerifyPayment = async () => {
    const trimmed = manualPaymentIdInput.trim();
    if (!trimmed) {
      setFeedback({
        tone: 'error',
        message: 'Enter a PayPal Order ID, Capture/Transaction ID, or Subscription ID (I-...).',
      });
      return;
    }
    setBusyAction('verify_manual_payment');
    setFeedback(null);
    try {
      if (/^I-/i.test(trimmed)) {
        const res = await verifyPayPalSubscription({ subscriptionId: trimmed });
        setManualPaymentIdInput('');
        setFeedback({
          tone: res.activated ? 'success' : 'info',
          message: res.activated
            ? `PayPal subscription ${trimmed} verified with PayPal (${res.remoteStatus}). Workspace entitlements are now active.`
            : `PayPal subscription ${trimmed} returned status ${res.remoteStatus}. Entitlements unlock after verified PayPal activation.`,
        });
      } else {
        const res = await verifyPayPalOrder({ orderOrCaptureId: trimmed });
        setManualPaymentIdInput('');
        setFeedback({
          tone: res.activated ? 'success' : 'info',
          message: res.activated
            ? `PayPal payment ${res.captureId || res.orderId} verified (${res.remoteStatus}). Workspace entitlements are now active.`
            : `PayPal payment ${res.orderId} returned status ${res.remoteStatus}. Entitlements remain locked until PayPal marks payment COMPLETED.`,
        });
      }
    } catch (err) {
      setFeedback({
        tone: 'error',
        message:
          err instanceof Error ? err.message : 'Unable to verify PayPal payment ID with PayPal.',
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
            Commercial Governance &amp;{' '}
            {checkoutArchitecture === 'hosted_buttons'
              ? 'PayPal Hosted Buttons Checkout'
              : 'PayPal Business Subscriptions'}
          </p>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-[var(--snt-text-primary)]">
            Billing &amp; Subscription Management
          </h1>
          <p className="text-xs sm:text-sm text-[var(--snt-text-secondary)] max-w-2xl">
            {checkoutArchitecture === 'hosted_buttons'
              ? 'PayPal Hosted Buttons checkout with server-verified webhook settlement, enforced fleet quotas, and auditable payment history for '
              : 'Server-verified PayPal Subscriptions REST lifecycle, webhook-backed entitlements, server-enforced fleet quotas, and auditable payment history for '}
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
            onClick={() => refreshBilling({ syncRemote: true })}
            disabled={billingLoading}
            className={BTN_SECONDARY}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${billingLoading ? 'animate-spin' : ''}`} />
            <span>Sync Billing</span>
          </button>
          {isAdmin && (
            <button
              type="button"
              disabled={busyAction === 'verify_catalog'}
              onClick={handleVerifyPayPalCatalog}
              className={BTN_SECONDARY}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>
                {busyAction === 'verify_catalog'
                  ? 'Verifying...'
                  : checkoutArchitecture === 'hosted_buttons'
                    ? 'Verify PayPal Config'
                    : 'Verify PayPal Plans'}
              </span>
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
          Read-only access (<span className="font-mono font-medium text-[var(--snt-text-primary)]">{userRole}</span>). Workspace administrators manage plan upgrades, PayPal Subscription Checkout, and cancellations.
        </div>
      )}

      {/* Honest Readiness / Configuration / API Routing Notices */}
      {billingCatalogError && !capabilities && (
        <div
          role="alert"
          className="rounded-md border border-[var(--snt-warn-border)] bg-[var(--snt-warn-bg)] px-4 py-3 text-xs text-[var(--snt-warn-text)] space-y-1"
        >
          <p className="font-medium">Billing API Routing Unavailable</p>
          <p className="opacity-90">{billingCatalogError}</p>
        </div>
      )}
      {capabilities && !capabilities.commercial.purchasingEnabled && capabilities.commercial.purchasingBlockedReason && (
        <div className="rounded-md border border-[var(--snt-warn-border)] bg-[var(--snt-warn-bg)] px-4 py-3 text-xs text-[var(--snt-warn-text)] space-y-1">
          <p className="font-medium">
            PayPal Checkout Activation Status: {capabilities.readinessLabel}
          </p>
          <p className="opacity-90">{capabilities.commercial.purchasingBlockedReason}</p>
        </div>
      )}

      {/* Pending PayPal Plan Revision Approval Link */}
      {pendingRevisionApprovalUrl && (
        <div className="bg-[var(--snt-bg-inset)] border border-[var(--snt-border-strong)] rounded-md px-4 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="min-w-0 space-y-0.5">
            <p className="font-medium text-[var(--snt-text-primary)]">
              Buyer Re-Approval Required by PayPal for Plan Change
            </p>
            <p className="text-[var(--snt-text-secondary)]">
              Complete plan revision approval on PayPal; your workspace plan updates strictly after PayPal confirms the revised subscription.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <a
              href={pendingRevisionApprovalUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={BTN_PRIMARY}
            >
              <span>Approve Change in PayPal</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
            <button
              type="button"
              onClick={() => setPendingRevisionApprovalUrl(null)}
              className={BTN_SECONDARY}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Past Due / Suspended / Expired / Canceled Alerts */}
      {status === 'past_due' && (
        <div className="rounded-md border border-[var(--snt-warn-border)] bg-[var(--snt-warn-bg)] px-4 py-3.5 text-xs text-[var(--snt-warn-text)] space-y-0.5">
          <p className="font-semibold">Payment Past Due — New Agent Key Provisioning Suspended</p>
          <p className="opacity-90">
            {entitlements?.restrictionReason ||
              'Your most recent PayPal recurring payment failed. Update your PayPal funding source to restore agent registration.'}
          </p>
        </div>
      )}

      {(status === 'expired' || status === 'canceled' || status === 'suspended') && (
        <div className="rounded-md border border-[var(--snt-crit-border)] bg-[var(--snt-crit-bg)] px-4 py-3 text-xs text-[var(--snt-crit-text)] space-y-0.5">
          <p className="font-semibold">
            {status === 'suspended'
              ? 'PayPal Subscription Suspended'
              : status === 'expired'
                ? 'Subscription / Trial Expired'
                : 'Subscription Canceled'}
          </p>
          <p>
            {entitlements?.restrictionReason ||
              'Subscribe to a commercial plan below via PayPal Subscriptions to restore agent registration and active key provisioning.'}
          </p>
        </div>
      )}

      {sub?.pendingPlanId && (
        <div className="rounded-md border border-[var(--snt-border-strong)] bg-[var(--snt-bg-inset)] px-4 py-3 text-xs text-[var(--snt-text-secondary)]">
          Pending PayPal plan revision to{' '}
          <strong className="font-mono text-[var(--snt-text-primary)]">{sub.pendingPlanId}</strong>{' '}
          awaiting buyer approval / webhook confirmation.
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
            {hasVerifiedPaidPlan ? currentPlanSpec.name : 'No Paid Plan'}
          </p>
          <p className="text-xs text-[var(--snt-text-secondary)] font-mono tabular-nums">
            {hasVerifiedPaidPlan
              ? `${
                  computePlanPricing(
                    currentPlanSpec.id,
                    resolvePlanCadence(currentPlanSpec.id, sub?.cadence)
                  ).displayAmount
                } ${
                  computePlanPricing(
                    currentPlanSpec.id,
                    resolvePlanCadence(currentPlanSpec.id, sub?.cadence)
                  ).cadenceLabel
                }`
              : 'Unsubscribed · Activates upon verified PayPal payment'}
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
              : `Provider: ${capabilities?.providerDisplayName ?? 'PayPal Hosted Buttons'}`}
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
                ? 'PayPal billing active'
                : 'Activates upon verified PayPal payment'}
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
            {entitlements?.auditRetentionDays ??
              (hasVerifiedPaidPlan ? currentPlanSpec.auditRetentionDays : baselineSpec.auditRetentionDays)}
            -day retention · {usage.membersUsed}/{usage.seatLimit} seats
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
            { id: 'invoices', label: `Invoices & Plan Mapping (${invoices.length})` },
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
                Base rates in USD processed via{' '}
                {checkoutArchitecture === 'hosted_buttons'
                  ? 'PayPal Hosted Buttons'
                  : 'PayPal Business Subscriptions'}
                . Applicable taxes are calculated in PayPal Checkout based on your billing region.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-2 text-xs text-[var(--snt-text-secondary)] border border-[var(--snt-border-strong)] rounded-md px-2.5 py-1.5 bg-[var(--snt-bg-inset)]">
                <Globe className="w-3.5 h-3.5 text-[var(--snt-text-muted)]" aria-hidden="true" />
                <span className="sr-only">Billing region</span>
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
                          {localizedPreview?.taxSource === 'paypal_plan_catalog'
                            ? localizedPreview.formattedSubtotal
                            : pricing.displayAmount}
                        </span>
                        <span className="text-xs font-medium text-[var(--snt-text-secondary)]">
                          {localizedPreview?.taxSource === 'paypal_plan_catalog'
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
                    {status === 'none' || status === 'expired' || status === 'canceled' || status === 'suspended' ? (
                      <>
                        {companyTrialEligible && (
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
                            onClick={() => handlePlanTransition(plan.id, planCadence)}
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
                        onClick={() => handlePlanTransition(plan.id, planCadence)}
                        className={`${BTN_PRIMARY} w-full`}
                      >
                        Upgrade to {plan.name}
                      </button>
                    ) : isDowngrade ? (
                      <button
                        type="button"
                        disabled={!isAdmin || busyAction !== null}
                        onClick={() => handlePlanTransition(plan.id, planCadence)}
                        className={`${BTN_SECONDARY} w-full`}
                      >
                        Downgrade to {plan.name}
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={!isAdmin || busyAction !== null}
                        onClick={() => handlePlanTransition(plan.id, planCadence)}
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
                    'Company 7-day trials require explicit administrator approval (PAYPAL_COMPANY_TRIAL_APPROVED=true) and a configured PayPal Plan trial cycle.'}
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
                {sub?.providerSubscriptionId && !/^I-/i.test(sub.providerSubscriptionId)
                  ? 'Canceling immediately revokes active paid entitlements and locks new agent registration for this workspace.'
                  : (
                    <>
                      Canceling calls PayPal Subscriptions{' '}
                      <code className="font-mono text-[var(--snt-text-primary)]">/cancel</code> to stop future recurring billing immediately and lock new agent registration.
                    </>
                  )}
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
                  View Invoices &amp; Plan Mapping
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: INVOICES, GATEWAY STATUS & PAYPAL PLAN MAPPING */}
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
                    {capabilities?.providerDisplayName ?? 'PayPal Hosted Buttons'}
                  </span>
                </div>
                <div className="flex justify-between border-b border-[var(--snt-border)] pb-2">
                  <span className="text-[var(--snt-text-muted)]">Checkout Architecture</span>
                  <span className="font-mono text-[var(--snt-text-primary)]">
                    {checkoutArchitecture === 'hosted_buttons'
                      ? 'PayPal Hosted Buttons'
                      : 'PayPal Subscriptions REST'}
                  </span>
                </div>
                <div className="flex justify-between border-b border-[var(--snt-border)] pb-2">
                  <span className="text-[var(--snt-text-muted)]">Environment</span>
                  <span className="font-mono uppercase text-[var(--snt-text-primary)]">
                    {capabilities?.environment ?? payPalPublicConfig.environment}
                  </span>
                </div>
                <div className="flex justify-between border-b border-[var(--snt-border)] pb-2">
                  <span className="text-[var(--snt-text-muted)]">Readiness State</span>
                  <span className="font-mono text-[var(--snt-text-primary)]">
                    {capabilities?.readinessLabel ?? 'Not configured'}
                  </span>
                </div>
                <div className="flex justify-between border-b border-[var(--snt-border)] pb-2">
                  <span className="text-[var(--snt-text-muted)]">PayPal Client ID</span>
                  <span className="font-mono text-[var(--snt-text-primary)]">
                    {payPalPublicConfig.mismatchError
                      ? 'Mismatch (VITE vs Server)'
                      : payPalPublicConfig.clientId || capabilities?.clientIdConfigured
                        ? 'Configured'
                        : 'Missing'}
                  </span>
                </div>
                <div className="flex justify-between border-b border-[var(--snt-border)] pb-2">
                  <span className="text-[var(--snt-text-muted)]">PayPal REST Secret</span>
                  <span className="font-mono text-[var(--snt-text-primary)]">
                    {capabilities?.clientSecretConfigured ? 'Configured' : 'Missing'}
                  </span>
                </div>
                <div className="flex justify-between border-b border-[var(--snt-border)] pb-2">
                  <span className="text-[var(--snt-text-muted)]">PayPal Webhook ID</span>
                  <span className="font-mono text-[var(--snt-text-primary)]">
                    {capabilities?.webhookIdConfigured
                      ? `Configured (${capabilities.webhookRegistration?.source ?? 'env'})`
                      : 'Missing'}
                  </span>
                </div>
                <div className="flex justify-between border-b border-[var(--snt-border)] pb-2">
                  <span className="text-[var(--snt-text-muted)]">Persistence Store</span>
                  <span className="font-mono text-[var(--snt-text-primary)]">
                    {capabilities?.persistenceMode === 'netlify_blobs'
                      ? 'Netlify Blobs (Durable)'
                      : capabilities?.persistenceMode === 'ephemeral_tmp'
                        ? 'Serverless /tmp (Configure Blobs)'
                        : 'Local Disk Snapshot'}
                  </span>
                </div>
                {catalogReport && (
                  <div className="flex justify-between border-b border-[var(--snt-border)] pb-2">
                    <span className="text-[var(--snt-text-muted)]">OAuth &amp; Verification</span>
                    <span className="font-mono text-[var(--snt-text-primary)]">
                      {catalogReport.oauthVerified
                        ? checkoutArchitecture === 'hosted_buttons'
                          ? `OAuth Verified (${catalogReport.webhookStatus})`
                          : `Supported (${catalogReport.discoveredPlanCount} plans)`
                        : 'Unverified'}
                    </span>
                  </div>
                )}
              </div>

              {isAdmin && (
                <div className="flex flex-wrap gap-2 pt-1">
                  {checkoutArchitecture === 'subscriptions_api' && (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={handleProvisionPayPalPlans}
                      className={BTN_SECONDARY}
                    >
                      {busyAction === 'provision_plans'
                        ? 'Provisioning Plans...'
                        : 'Provision Missing Plans'}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={handleRegisterPayPalWebhook}
                    className={BTN_SECONDARY}
                  >
                    {busyAction === 'register_webhook'
                      ? 'Registering Webhook...'
                      : 'Register Webhook'}
                  </button>
                </div>
              )}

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
                    {checkoutArchitecture === 'hosted_buttons'
                      ? 'PayPal Hosted Button Mapping'
                      : 'PayPal Plan ID Mapping'}
                  </h2>
                  <p className="text-xs text-[var(--snt-text-secondary)]">
                    {checkoutArchitecture === 'hosted_buttons'
                      ? 'Configured PayPal Hosted Button IDs for Starter, Professional, and Company tiers (separate from Subscriptions REST P-... IDs).'
                      : 'Environment variable or PayPal catalog mapping for Starter, Professional, and Company PayPal Subscription Plans.'}
                  </p>
                </div>
                {isAdmin && (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={handleVerifyPayPalCatalog}
                    className={BTN_SECONDARY}
                  >
                    {busyAction === 'verify_catalog'
                      ? 'Verifying...'
                      : checkoutArchitecture === 'hosted_buttons'
                        ? 'Verify PayPal Configuration'
                        : 'Verify PayPal Plans'}
                  </button>
                )}
              </div>
              <div className="overflow-x-auto">
                {checkoutArchitecture === 'hosted_buttons' ? (
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-[var(--snt-border)] bg-[var(--snt-bg-table-head)] text-[11px] text-[var(--snt-text-muted)]">
                        <th className="py-2.5 px-3 font-medium">Plan</th>
                        <th className="py-2.5 px-3 font-medium">Rate</th>
                        <th className="py-2.5 px-3 font-medium">Button ID</th>
                        <th className="py-2.5 px-3 font-medium">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--snt-border)]">
                      {hostedButtonMappings.map((btn) => (
                        <tr key={`${btn.planId}_${btn.cadence}`} className="hover:bg-[var(--snt-bg-hover)]">
                          <td className="py-2.5 px-3 font-mono text-[var(--snt-text-primary)] whitespace-nowrap">
                            {btn.planLabel} ({btn.cadence})
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[var(--snt-text-secondary)] whitespace-nowrap">
                            {btn.priceLabel}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[var(--snt-text-primary)] whitespace-nowrap">
                            {btn.hostedButtonId}
                          </td>
                          <td className="py-2.5 px-3 font-mono whitespace-nowrap">
                            {payPalPublicConfig.mismatchError ? (
                              <span
                                className="text-[var(--snt-crit-text)]"
                                title={payPalPublicConfig.mismatchError}
                              >
                                Client ID Mismatch
                              </span>
                            ) : payPalPublicConfig.clientId && capabilities?.hostedButtons?.enabled ? (
                              <span className="text-[var(--snt-ok-text)]">
                                Ready ({capabilities.environment})
                              </span>
                            ) : (
                              <span
                                className="text-[var(--snt-warn-text)]"
                                title="Configure PAYPAL_CLIENT_ID or VITE_PAYPAL_CLIENT_ID"
                              >
                                Needs Client ID
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-[var(--snt-border)] bg-[var(--snt-bg-table-head)] text-[11px] text-[var(--snt-text-muted)]">
                        <th className="py-2.5 px-4 font-medium">Plan</th>
                        <th className="py-2.5 px-4 font-medium">Env Var</th>
                        <th className="py-2.5 px-4 font-medium">PayPal Plan ID</th>
                        <th className="py-2.5 px-4 font-medium">Catalog Check</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--snt-border)]">
                      {planMappings.map((entry) => (
                        <tr key={`${entry.planId}_${entry.cadence}`} className="hover:bg-[var(--snt-bg-hover)]">
                          <td className="py-2.5 px-4 font-mono text-[var(--snt-text-primary)] whitespace-nowrap">
                            {entry.planId} ({entry.cadence})
                          </td>
                          <td className="py-2.5 px-4 font-mono text-[var(--snt-text-secondary)] whitespace-nowrap">
                            {entry.envVar}
                          </td>
                          <td className="py-2.5 px-4 font-mono text-[var(--snt-text-primary)] whitespace-nowrap">
                            {entry.planIdMasked ?? 'Unset'}
                          </td>
                          <td className="py-2.5 px-4 font-mono whitespace-nowrap">
                            {entry.verifiedWithPayPal ? (
                              <span className="text-[var(--snt-ok-text)]">
                                Verified {entry.paypalAmountCents !== null ? formatUsdCents(entry.paypalAmountCents, entry.paypalCurrency || 'USD') : ''}
                              </span>
                            ) : entry.verificationError ? (
                              <span className="text-[var(--snt-crit-text)]" title={entry.verificationError}>
                                {entry.verificationError}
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
                )}
              </div>
              {planMappings.some((m) => Boolean(m.verificationError)) && (
                <div className="px-5 py-3 border-t border-[var(--snt-border)] bg-[var(--snt-crit-bg)] text-[11px] text-[var(--snt-crit-text)]">
                  {planMappings
                    .filter((m) => m.verificationError)
                    .map((m) => `${m.envVar}: ${m.verificationError}`)
                    .join(' · ')}
                </div>
              )}
            </div>
          </div>

          {/* Manual PayPal Payment / Order / Subscription Verification (Server-Verified Only) */}
          {isAdmin && (
            <div className="bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-lg p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="font-display text-sm font-semibold text-[var(--snt-text-primary)]">
                    Server-Side PayPal Payment Verification
                  </h2>
                  <p className="text-xs text-[var(--snt-text-secondary)]">
                    Verify a completed PayPal Hosted Button Order/Capture ID or Subscriptions ID (<span className="font-mono">I-...</span>) directly against PayPal REST API before unlocking workspace entitlements.
                  </p>
                </div>
              </div>
              <div className="flex flex-col sm:flex-row gap-2.5">
                <input
                  type="text"
                  value={manualPaymentIdInput}
                  onChange={(e) => setManualPaymentIdInput(e.target.value)}
                  placeholder="Enter PayPal Order ID, Transaction/Capture ID, or Subscription ID (I-...)"
                  aria-label="PayPal Order, Capture, or Subscription ID"
                  className={`${SNT_INPUT_CLASS} flex-1 font-mono`}
                />
                <button
                  type="button"
                  disabled={busyAction !== null || !manualPaymentIdInput.trim()}
                  onClick={handleManualVerifyPayment}
                  className={BTN_PRIMARY}
                >
                  {busyAction === 'verify_manual_payment'
                    ? 'Verifying with PayPal...'
                    : 'Verify Payment with PayPal'}
                </button>
              </div>
            </div>
          )}

          {/* Invoices Table */}
          <div className="bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-[var(--snt-border)] flex items-center justify-between">
              <div>
                <h2 className="font-display text-sm font-semibold text-[var(--snt-text-primary)]">
                  Payments &amp; Ledger Receipts ({invoices.length})
                </h2>
                <p className="text-xs text-[var(--snt-text-secondary)]">
                  Recorded exclusively from server-verified PayPal subscriptions, sale completions, denied payments, and refunds.
                </p>
              </div>
              <FileText className="w-4 h-4 text-[var(--snt-text-muted)]" aria-hidden="true" />
            </div>

            {invoices.length === 0 ? (
              <div className="px-6 py-12 text-center space-y-1.5">
                <p className="text-sm font-medium text-[var(--snt-text-primary)]">
                  No verified PayPal payment transactions yet
                </p>
                <p className="text-xs text-[var(--snt-text-secondary)] max-w-md mx-auto">
                  Payment records appear automatically after PayPal confirms a subscription charge or renewal webhook.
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
                      <th className="py-2.5 px-4 font-medium text-right">Billing Period</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--snt-border)]">
                    {invoices.map((inv) => (
                      <tr key={inv.id} className="hover:bg-[var(--snt-bg-hover)]">
                        <td className="py-3 px-4 font-mono text-[var(--snt-text-primary)] whitespace-nowrap">
                          {inv.providerInvoiceId}
                        </td>
                        <td className="py-3 px-4 font-mono text-[var(--snt-text-secondary)] whitespace-nowrap">
                          {formatDate(inv.createdAtMs)}
                        </td>
                        <td className="py-3 px-4 text-[var(--snt-text-secondary)]">{inv.description}</td>
                        <td className="py-3 px-4 font-mono text-[var(--snt-text-secondary)] whitespace-nowrap">
                          {inv.paymentMethodSummary || 'PayPal'}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <InvoiceStatusText status={inv.status} />
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-[var(--snt-text-primary)] tabular-nums whitespace-nowrap">
                          {formatUsdCents(inv.amountCents, inv.currency)}
                          {inv.refundedAmountCents && inv.refundedAmountCents > 0 ? (
                            <span className="block text-[11px] text-[var(--snt-text-muted)]">
                              Refunded {formatUsdCents(inv.refundedAmountCents, inv.currency)}
                            </span>
                          ) : null}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-[11px] text-[var(--snt-text-secondary)] whitespace-nowrap">
                          {formatDate(inv.periodStartMs)} – {formatDate(inv.periodEndMs)}
                        </td>
                      </tr>
                    ))}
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
              Chronological audit record of verified PayPal webhooks, server subscription checks, plan revisions, and replay protections.
            </p>
          </div>
          {events.length === 0 ? (
            <div className="px-6 py-12 text-center space-y-1.5">
              <p className="text-sm font-medium text-[var(--snt-text-primary)]">
                No billing lifecycle events recorded yet
              </p>
              <p className="text-xs text-[var(--snt-text-secondary)]">
                Verified PayPal webhooks, subscription checks, and plan updates appear here.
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

      {/* Pre-Checkout Review & PayPal Subscriptions Modal */}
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
              {checkoutArchitecture === 'hosted_buttons' && (
                <div className="flex justify-between">
                  <span className="text-[var(--snt-text-secondary)]">PayPal Hosted Button ID</span>
                  <span className="font-mono text-[var(--snt-text-primary)]">
                    {resolveHostedButtonForPlanCard(checkoutDraft.planId, checkoutDraft.cadence).hostedButtonId}
                  </span>
                </div>
              )}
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

            {draftPreview?.note &&
              draftPreview.note !== capabilities?.commercial.purchasingBlockedReason && (
                <p className="text-[11px] text-[var(--snt-text-secondary)] leading-relaxed">
                  {draftPreview.note}
                </p>
              )}

            <div className="space-y-2 text-xs text-[var(--snt-text-secondary)] leading-relaxed">
              <p>
                <strong className="text-[var(--snt-text-primary)]">Activation &amp; Webhooks:</strong>{' '}
                {checkoutArchitecture === 'hosted_buttons'
                  ? 'Workspace entitlements activate strictly after PayPal payment settlement is verified against PayPal signed webhooks and server verification.'
                  : "Workspace entitlements activate strictly after PayPal subscription approval is verified against PayPal's REST API and signed webhooks."}
              </p>
              <p>
                <strong className="text-[var(--snt-text-primary)]">Cancellation Policy:</strong> Cancel anytime from Billing &amp; Subscription to terminate recurring PayPal billing.
              </p>
              <p>
                <strong className="text-[var(--snt-text-primary)]">Payment Methods:</strong>{' '}
                {(draftPreview?.availablePaymentMethods ?? capabilities?.supportedPaymentMethods ?? []).length > 0
                  ? (draftPreview?.availablePaymentMethods ?? capabilities?.supportedPaymentMethods ?? [])
                      .map((m) => normalizePaymentMethodLabel(m))
                      .join(', ')
                  : 'PayPal & Debit/Credit Card via PayPal Business'}
                .
              </p>
            </div>

            {payPalPublicConfig.mismatchError ? (
              <div
                role="alert"
                className="rounded-md border border-[var(--snt-crit-border)] bg-[var(--snt-crit-bg)] px-3.5 py-2.5 text-xs text-[var(--snt-crit-text)]"
              >
                {payPalPublicConfig.mismatchError}
              </div>
            ) : capabilities && !capabilities.commercial.purchasingEnabled ? (
              <div className="rounded-md border border-[var(--snt-warn-border)] bg-[var(--snt-warn-bg)] px-3.5 py-2.5 text-xs text-[var(--snt-warn-text)]">
                {capabilities.commercial.purchasingBlockedReason ||
                  'PayPal Checkout requires PAYPAL_CLIENT_ID matching the active PayPal environment.'}
              </div>
            ) : !capabilities && billingCatalogError ? (
              <div
                role="alert"
                className="rounded-md border border-[var(--snt-warn-border)] bg-[var(--snt-warn-bg)] px-3.5 py-2.5 text-xs text-[var(--snt-warn-text)]"
              >
                {billingCatalogError}
              </div>
            ) : null}

            {/* Unified PayPal Hosted Buttons Checkout inside Review Modal */}
            {!payPalPublicConfig.mismatchError &&
              isAdmin &&
              checkoutStrategy.mode === 'paypal_hosted_buttons' && (
                <div className="space-y-3 pt-1">
                  <PayPalHostedButtonPanel
                    spec={resolveHostedButtonForPlanCard(checkoutDraft.planId, checkoutDraft.cadence)}
                    clientId={checkoutStrategy.clientId}
                    clientIdMismatchError={payPalPublicConfig.mismatchError}
                    environment={checkoutStrategy.environment}
                    variant="theme"
                  />
                  {capabilities?.hostedButtons && !capabilities.hostedButtons.serverVerificationReady && (
                    <div className="rounded-md border border-[var(--snt-warn-border)] bg-[var(--snt-warn-bg)] px-3.5 py-2.5 text-[11px] text-[var(--snt-warn-text)]">
                      Server-side PayPal REST verification is incomplete: configure{' '}
                      <span className="font-mono">PAYPAL_CLIENT_SECRET</span> and{' '}
                      <span className="font-mono">PAYPAL_WEBHOOK_ID</span> so confirmed PayPal order/capture webhooks can activate workspace entitlements automatically.
                    </div>
                  )}
                </div>
              )}

            {/* Official PayPal JS SDK Subscription Buttons Container (Subscriptions REST API mode) */}
            {!payPalPublicConfig.mismatchError &&
              capabilities?.commercial.purchasingEnabled &&
              isAdmin &&
              checkoutStrategy.mode === 'paypal_sdk_buttons' && (
                <div className="space-y-2.5 pt-1">
                  {!sdkButtonsReady && !sdkButtonsError && (
                    <div className="rounded-md border border-[var(--snt-border)] bg-[var(--snt-bg-inset)] px-4 py-3 text-xs font-mono text-[var(--snt-text-secondary)] text-center">
                      Loading PayPal Subscription Checkout...
                    </div>
                  )}
                  <div
                    ref={paypalButtonsContainerRef}
                    data-testid="paypal-subscription-buttons"
                    className="min-h-[44px]"
                  />
                  {sdkButtonsError && (
                    <div className="rounded-md border border-[var(--snt-warn-border)] bg-[var(--snt-warn-bg)] px-3.5 py-2.5 text-xs text-[var(--snt-warn-text)] space-y-2">
                      <p>{sdkButtonsError}</p>
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={handleHostedRedirectFallback}
                        className={BTN_PRIMARY}
                      >
                        <span>
                          {busyAction === 'launch_checkout'
                            ? 'Preparing Redirect...'
                            : 'Continue on PayPal.com'}
                        </span>
                        <ExternalLink className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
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
              {(Boolean(payPalPublicConfig.mismatchError) ||
                (capabilities ? !capabilities.commercial.purchasingEnabled : false) ||
                (checkoutStrategy.mode !== 'paypal_hosted_buttons' &&
                  checkoutStrategy.mode !== 'paypal_sdk_buttons')) && (
                <button
                  type="button"
                  disabled={
                    Boolean(payPalPublicConfig.mismatchError) ||
                    !isAdmin ||
                    !capabilities?.commercial.purchasingEnabled ||
                    checkoutArchitecture === 'hosted_buttons' ||
                    busyAction === 'launch_checkout'
                  }
                  onClick={handleHostedRedirectFallback}
                  className={BTN_PRIMARY}
                >
                  {payPalPublicConfig.mismatchError
                    ? 'PayPal Client ID Mismatch'
                    : busyAction === 'launch_checkout'
                      ? 'Preparing PayPal Checkout...'
                      : billingLoading && !capabilities
                        ? 'Loading PayPal Checkout...'
                        : capabilities && !capabilities.clientIdConfigured
                          ? 'PayPal Checkout Requires Client ID'
                          : capabilities && !capabilities.commercial.purchasingEnabled
                            ? 'PayPal Checkout Disabled'
                            : 'PayPal Checkout Requires Client ID'}
                </button>
              )}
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
                  Cancel PayPal Subscription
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
              {sub?.providerSubscriptionId && !/^I-/i.test(sub.providerSubscriptionId)
                ? 'Canceling immediately revokes active Hosted Button workspace entitlements and locks new agent registration.'
                : 'Canceling calls PayPal Subscriptions API to terminate recurring billing immediately and locks new agent registration for this workspace.'}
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

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={busyAction === 'cancel_sub'}
                onClick={() => setCancelDrawerOpen(false)}
                className={BTN_SECONDARY}
              >
                Keep Active
              </button>
              <button
                type="button"
                disabled={busyAction === 'cancel_sub'}
                onClick={handleCancelSubscription}
                className={BTN_CRITICAL}
              >
                {busyAction === 'cancel_sub'
                  ? 'Canceling...'
                  : 'Cancel PayPal Subscription'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
