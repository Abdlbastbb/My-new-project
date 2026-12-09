import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Activity,
  ArrowRight,
  Check,
  FileSearch,
  KeyRound,
  Loader2,
  Lock,
  MailCheck,
  ShieldAlert,
  Terminal,
} from 'lucide-react';
import { computePlanPricing, type BillingCadence } from '../lib/billingDomain';
import {
  resolveHostedButtonForPlanCard,
  resolvePayPalPublicClientConfig,
} from '../lib/paypalHostedButtons';
import { SAAS_PLANS, type SaasPlanId } from '../lib/sentinelEngine';
import { useSentinel } from '../lib/sentinelStore';
import { PayPalHostedButtonPanel } from './PayPalHostedButtonPanel';
import { SentinelBrandLockup, SentinelMark } from './SentinelBrand';
import {
  InlineNotice,
  SNT_BTN_PRIMARY,
  SNT_BTN_SECONDARY,
  SNT_INPUT_CLASS,
} from './SentinelPrimitives';

type PublicSection = 'overview' | 'features' | 'security' | 'pricing' | 'docs' | 'trust';
type AuthTab = 'signin' | 'signup';

export function AuthGate({ initialAuthMode = 'signin' }: { initialAuthMode?: AuthTab }) {
  const {
    authBusy,
    pendingVerificationUser,
    signInWithGoogle,
    signInWithEmail,
    signUpWithEmail,
    resendVerificationEmail,
    refreshVerificationStatus,
    logout,
    enterDemoMode,
    billingCatalog,
    refreshBilling,
    errorMessage,
    clearError,
  } = useSentinel();

  const [activeSection, setActiveSection] = useState<PublicSection>('overview');
  const [authTab, setAuthTab] = useState<AuthTab>(initialAuthMode);
  const [pricingCadence, setPricingCadence] = useState<BillingCadence>('monthly');
  const [selectedPricingPlanId, setSelectedPricingPlanId] = useState<SaasPlanId | null>(null);
  const [workspaceName, setWorkspaceName] = useState('Northstar AI Operations');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [verificationSentNote, setVerificationSentNote] = useState<string | null>(null);
  const authPanelRef = useRef<HTMLDivElement | null>(null);

  const isBusy = authBusy !== null;

  useEffect(() => {
    if (activeSection === 'pricing' && !billingCatalog) {
      void refreshBilling();
    }
  }, [activeSection, billingCatalog, refreshBilling]);

  const payPalPublicConfig = resolvePayPalPublicClientConfig({
    viteClientId: import.meta.env.VITE_PAYPAL_CLIENT_ID,
    catalogClientId: billingCatalog?.capabilities?.paypalClientId,
    environment: billingCatalog?.capabilities?.environment,
  });

  const focusAuthCard = (tab: AuthTab) => {
    setActiveSection('overview');
    setAuthTab(tab);
    clearError();
    setTimeout(() => {
      authPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 30);
  };

  const handleEmailAuthSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setVerificationSentNote(null);
    if (authTab === 'signin') {
      await signInWithEmail(email, password);
    } else {
      await signUpWithEmail({
        email,
        password,
        displayName: fullName,
        workspaceName,
      });
    }
  };

  const handleResendVerification = async () => {
    setVerificationSentNote(null);
    await resendVerificationEmail();
    setVerificationSentNote('A fresh verification email was sent. Check your inbox and spam folder.');
  };

  return (
    <div className="min-h-screen bg-[var(--snt-bg-canvas)] text-[var(--snt-text-primary)] flex flex-col justify-between">
      {/* Top Navigation Bar */}
      <header className="h-14 border-b border-[var(--snt-border)] px-4 lg:px-10 flex items-center justify-between gap-4 bg-[var(--snt-bg-canvas)] sticky top-0 z-30">
        <div className="flex items-center gap-7 min-w-0">
          <button
            type="button"
            onClick={() => setActiveSection('overview')}
            className="flex items-center gap-2.5 shrink-0 cursor-pointer"
          >
            <SentinelBrandLockup size="md" />
          </button>

          <nav aria-label="Public product navigation" className="hidden md:flex items-center gap-1">
            {(
              [
                ['overview', 'Overview'],
                ['features', 'Architecture'],
                ['security', 'Security Guarantees'],
                ['pricing', 'Plans'],
                ['docs', 'API Reference'],
                ['trust', 'Trust & Legal'],
              ] as const
            ).map(([id, label]) => {
              const active = activeSection === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveSection(id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer border ${
                    active
                      ? 'bg-[var(--snt-bg-elevated)] text-[var(--snt-text-primary)] border-[var(--snt-border-strong)]'
                      : 'border-transparent text-[var(--snt-text-secondary)] hover:text-[var(--snt-text-primary)] hover:bg-[var(--snt-bg-hover)]'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => focusAuthCard('signin')}
            className={`hidden sm:inline-flex ${SNT_BTN_SECONDARY}`}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => enterDemoMode(workspaceName)}
            className={SNT_BTN_PRIMARY}
          >
            Open Sandbox
          </button>
        </div>
      </header>

      {/* Mobile Section Strip */}
      <div className="md:hidden border-b border-[var(--snt-border)] px-4 py-1.5 flex items-center gap-1 overflow-x-auto bg-[var(--snt-bg-rail)]">
        {(
          [
            ['overview', 'Overview'],
            ['features', 'Architecture'],
            ['security', 'Security'],
            ['pricing', 'Plans'],
            ['docs', 'API'],
            ['trust', 'Trust & Legal'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setActiveSection(id)}
            className={`px-3 py-1 text-xs font-medium rounded-sm whitespace-nowrap cursor-pointer ${
              activeSection === id
                ? 'bg-[var(--snt-accent-bg)] text-[var(--snt-accent-fg)]'
                : 'text-[var(--snt-text-secondary)]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <main className="flex-1 px-4 lg:px-10 py-8 lg:py-12 max-w-6xl w-full mx-auto space-y-10">
        {/* Overview & Access Split */}
        {activeSection === 'overview' && (
          <>
            <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
              <div className="lg:col-span-7 flex flex-col justify-center space-y-6">
                <div className="space-y-3">
                  <p className="text-[11px] font-mono uppercase tracking-[0.14em] text-[var(--snt-text-muted)]">
                    Autonomous Systems Trust &amp; Execution Control Plane
                  </p>
                  <h1 className="font-display text-3xl lg:text-4xl font-semibold tracking-tight text-[var(--snt-text-primary)] leading-[1.15]">
                    No Valid Authority. No Execution.
                  </h1>
                  <p className="text-sm lg:text-base text-[var(--snt-text-secondary)] leading-relaxed max-w-xl">
                    SENTINEL enforces the execution boundary between autonomous AI agents and production infrastructure—binding deterministic policy evaluation, Ed25519 capability tokens, two-stage human sign-off, and hash-chained audit evidence.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                  <div className="bg-[var(--snt-bg-surface)] border border-[var(--snt-border)] rounded-md p-4 space-y-1.5">
                    <div className="flex items-center gap-2 text-[var(--snt-text-primary)] text-sm font-medium">
                      <KeyRound className="w-4 h-4 text-[var(--snt-text-secondary)]" />
                      <span>Single-Use Capability Tokens</span>
                    </div>
                    <p className="text-xs text-[var(--snt-text-secondary)] leading-relaxed">
                      SHA-256 agent keys combined with short-lived asymmetric Ed25519 capability JTI tokens consumed atomically at downstream PEPs.
                    </p>
                  </div>
                  <div className="bg-[var(--snt-bg-surface)] border border-[var(--snt-border)] rounded-md p-4 space-y-1.5">
                    <div className="flex items-center gap-2 text-[var(--snt-text-primary)] text-sm font-medium">
                      <Lock className="w-4 h-4 text-[var(--snt-text-secondary)]" />
                      <span>Two-Stage Human Gates</span>
                    </div>
                    <p className="text-xs text-[var(--snt-text-secondary)] leading-relaxed">
                      Financial mutations and sensitive exports pause at HTTP 202 with request-digest binding and policy drift detection.
                    </p>
                  </div>
                </div>

                <div className="border-t border-[var(--snt-border)] pt-4 grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
                  <div>
                    <span className="text-[var(--snt-text-muted)] block">Lifecycle</span>
                    <span className="font-mono text-[var(--snt-text-primary)]">6-Stage Gate</span>
                  </div>
                  <div>
                    <span className="text-[var(--snt-text-muted)] block">Protocol</span>
                    <span className="font-mono text-[var(--snt-text-primary)]">SOEP-1.0 / Ed25519</span>
                  </div>
                  <div>
                    <span className="text-[var(--snt-text-muted)] block">Telemetry</span>
                    <span className="font-mono text-[var(--snt-text-primary)]">Live SSE Stream</span>
                  </div>
                  <div>
                    <span className="text-[var(--snt-text-muted)] block">Audit Chain</span>
                    <span className="font-mono text-[var(--snt-text-primary)]">SHA-256 + MAC</span>
                  </div>
                </div>
              </div>

              {/* Access & Onboarding Panel */}
              <div
                ref={authPanelRef}
                className="lg:col-span-5 bg-[var(--snt-bg-surface)] border border-[var(--snt-border-strong)] rounded-md p-6 lg:p-7 flex flex-col justify-between space-y-5"
              >
                {pendingVerificationUser ? (
                  <div className="space-y-4">
                    <div className="flex items-center gap-2.5">
                      <MailCheck className="w-5 h-5 text-[var(--snt-warn-text)] shrink-0" />
                      <div>
                        <h2 className="font-display text-lg font-semibold text-[var(--snt-text-primary)]">
                          Verify Your Email Address
                        </h2>
                        <p className="text-xs text-[var(--snt-text-secondary)]">
                          Tenant rules require verified email ownership before workspace initialization.
                        </p>
                      </div>
                    </div>

                    <div className="bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-md p-3.5 text-xs space-y-1">
                      <span className="text-[var(--snt-text-muted)] block">Pending Principal</span>
                      <span className="font-mono text-[var(--snt-text-primary)] break-all">
                        {pendingVerificationUser.email}
                      </span>
                    </div>

                    {errorMessage && (
                      <InlineNotice tone="error" onDismiss={clearError}>
                        {errorMessage}
                      </InlineNotice>
                    )}

                    {verificationSentNote && (
                      <InlineNotice tone="success" onDismiss={() => setVerificationSentNote(null)}>
                        {verificationSentNote}
                      </InlineNotice>
                    )}

                    <div className="space-y-2.5">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={refreshVerificationStatus}
                        className={`w-full py-2.5 text-sm ${SNT_BTN_PRIMARY}`}
                      >
                        {authBusy === 'verify' ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Check className="w-4 h-4" />
                        )}
                        <span>I Verified My Email — Continue</span>
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={handleResendVerification}
                        className={`w-full py-2 text-xs ${SNT_BTN_SECONDARY}`}
                      >
                        Resend Verification Email
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={logout}
                        className="w-full py-1.5 text-xs text-[var(--snt-text-muted)] hover:text-[var(--snt-text-primary)] transition-colors cursor-pointer"
                      >
                        Sign out and use another account
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <h2 className="font-display text-lg font-semibold text-[var(--snt-text-primary)]">
                          Access Control Plane
                        </h2>
                        <div
                          role="tablist"
                          aria-label="Authentication mode"
                          className="inline-flex border border-[var(--snt-border)] rounded-sm bg-[var(--snt-bg-inset)] p-0.5"
                        >
                          <button
                            type="button"
                            role="tab"
                            aria-selected={authTab === 'signin'}
                            onClick={() => {
                              setAuthTab('signin');
                              clearError();
                            }}
                            className={`px-2.5 py-1 text-[11px] font-medium rounded-xs transition-colors cursor-pointer ${
                              authTab === 'signin'
                                ? 'bg-[var(--snt-bg-elevated)] text-[var(--snt-text-primary)]'
                                : 'text-[var(--snt-text-muted)] hover:text-[var(--snt-text-primary)]'
                            }`}
                          >
                            Sign In
                          </button>
                          <button
                            type="button"
                            role="tab"
                            aria-selected={authTab === 'signup'}
                            onClick={() => {
                              setAuthTab('signup');
                              clearError();
                            }}
                            className={`px-2.5 py-1 text-[11px] font-medium rounded-xs transition-colors cursor-pointer ${
                              authTab === 'signup'
                                ? 'bg-[var(--snt-bg-elevated)] text-[var(--snt-text-primary)]'
                                : 'text-[var(--snt-text-muted)] hover:text-[var(--snt-text-primary)]'
                            }`}
                          >
                            Create Account
                          </button>
                        </div>
                      </div>
                      <p className="text-xs text-[var(--snt-text-secondary)] leading-relaxed">
                        {authTab === 'signin'
                          ? 'Authenticate with Google or work credentials to enter your tenant control plane.'
                          : 'Provision a new isolated SENTINEL tenant workspace with Firestore security isolation.'}
                      </p>
                    </div>

                    {errorMessage && (
                      <InlineNotice tone="error" onDismiss={clearError}>
                        {errorMessage}
                      </InlineNotice>
                    )}

                    <div className="space-y-3">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          signInWithGoogle(authTab === 'signup' ? workspaceName : undefined)
                        }
                        className={`w-full py-2.5 text-sm ${SNT_BTN_PRIMARY}`}
                      >
                        {authBusy === 'google' ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>Connecting Google Account...</span>
                          </>
                        ) : (
                          <>
                            <span>
                              {authTab === 'signup' ? 'Continue with Google' : 'Sign in with Google'}
                            </span>
                            <ArrowRight className="w-4 h-4" />
                          </>
                        )}
                      </button>

                      <div className="relative py-1 flex items-center">
                        <div className="flex-grow border-t border-[var(--snt-border)]" />
                        <span className="px-3 text-[11px] text-[var(--snt-text-muted)]">
                          or with email credentials
                        </span>
                        <div className="flex-grow border-t border-[var(--snt-border)]" />
                      </div>

                      <form onSubmit={handleEmailAuthSubmit} className="space-y-2.5 text-xs">
                        {authTab === 'signup' && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            <div>
                              <label
                                htmlFor="auth-full-name"
                                className="block text-[11px] text-[var(--snt-text-secondary)] mb-1"
                              >
                                Full Name
                              </label>
                              <input
                                id="auth-full-name"
                                type="text"
                                required
                                autoComplete="name"
                                placeholder="Alex Mercer"
                                value={fullName}
                                onChange={(e) => setFullName(e.target.value)}
                                className={SNT_INPUT_CLASS}
                              />
                            </div>
                            <div>
                              <label
                                htmlFor="auth-org-name"
                                className="block text-[11px] text-[var(--snt-text-secondary)] mb-1"
                              >
                                Workspace Name
                              </label>
                              <input
                                id="auth-org-name"
                                type="text"
                                required
                                placeholder="Acme Security Ops"
                                value={workspaceName}
                                onChange={(e) => setWorkspaceName(e.target.value)}
                                className={SNT_INPUT_CLASS}
                              />
                            </div>
                          </div>
                        )}

                        <div>
                          <label
                            htmlFor="auth-email"
                            className="block text-[11px] text-[var(--snt-text-secondary)] mb-1"
                          >
                            Work Email
                          </label>
                          <input
                            id="auth-email"
                            type="email"
                            required
                            autoComplete="email"
                            placeholder="operator@company.com"
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            className={SNT_INPUT_CLASS}
                          />
                        </div>

                        <div>
                          <label
                            htmlFor="auth-password"
                            className="block text-[11px] text-[var(--snt-text-secondary)] mb-1"
                          >
                            Password
                          </label>
                          <input
                            id="auth-password"
                            type="password"
                            required
                            minLength={6}
                            autoComplete={authTab === 'signin' ? 'current-password' : 'new-password'}
                            placeholder="Minimum 6 characters"
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            className={SNT_INPUT_CLASS}
                          />
                        </div>

                        <button
                          type="submit"
                          disabled={isBusy}
                          className={`w-full py-2 text-xs ${SNT_BTN_SECONDARY}`}
                        >
                          {(authBusy === 'email' || authBusy === 'register') && (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          )}
                          <span>
                            {authTab === 'signin'
                              ? authBusy === 'email'
                                ? 'Signing In...'
                                : 'Sign In with Email'
                              : authBusy === 'register'
                                ? 'Provisioning Account...'
                                : 'Create Account & Workspace'}
                          </span>
                        </button>
                      </form>

                      <div className="border-t border-[var(--snt-border)] pt-3 space-y-2">
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <label
                            htmlFor="onboarding-org"
                            className="text-[var(--snt-text-muted)]"
                          >
                            Local Evaluation Sandbox
                          </label>
                          <span className="font-mono text-[var(--snt-text-muted)]">No login required</span>
                        </div>
                        <div className="flex gap-2">
                          <input
                            id="onboarding-org"
                            type="text"
                            aria-label="Sandbox Organization Name"
                            value={workspaceName}
                            onChange={(e) => setWorkspaceName(e.target.value)}
                            className={SNT_INPUT_CLASS}
                          />
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => enterDemoMode(workspaceName)}
                            className={`${SNT_BTN_SECONDARY} shrink-0`}
                          >
                            <Terminal className="w-3.5 h-3.5" />
                            <span>Enter Sandbox</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  </>
                )}

                <p className="text-[11px] text-[var(--snt-text-muted)] leading-relaxed border-t border-[var(--snt-border)] pt-3">
                  Demo Sandbox runs against live Express PDP/PEP execution gates, Ed25519 capability signing, replay protection, and audit chain verification.
                </p>
              </div>
            </section>

            {/* Five Core Operational Guarantees */}
            <section className="bg-[var(--snt-bg-surface)] border border-[var(--snt-border)] rounded-md p-6 space-y-4">
              <h2 className="font-display text-sm font-semibold text-[var(--snt-text-primary)]">
                Core Security Control Boundaries
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-5 divide-y md:divide-y-0 md:divide-x divide-[var(--snt-border)] text-xs">
                {[
                  ['01 / Visibility', 'Track every agent tool call, resource target, and token spend in real time.'],
                  ['02 / Least Privilege', 'Restrict allowed categories, tool globs, resource globs, and UTC execution windows.'],
                  ['03 / Risk Engine', 'Server-side scoring for PII, credential access, behavioral drift, and burst anomalies.'],
                  ['04 / Human Sign-Off', 'Bind approvals to exact request digests and block execution if policies change mid-flight.'],
                  ['05 / Kill Switch', 'Suspend compromised agents synchronously and revoke API credentials across the fleet.'],
                ].map(([title, desc]) => (
                  <div
                    key={title}
                    className="py-3 md:py-0 md:px-4 first:pt-0 md:first:pl-0 last:pb-0 md:last:pr-0 space-y-1.5"
                  >
                    <p className="font-mono text-[var(--snt-text-primary)] font-semibold">{title}</p>
                    <p className="text-[var(--snt-text-secondary)] leading-relaxed">{desc}</p>
                  </div>
                ))}
              </div>
            </section>
          </>
        )}

        {/* Architecture Modules */}
        {activeSection === 'features' && (
          <section className="space-y-6">
            <div className="space-y-1.5">
              <p className="text-[11px] font-mono uppercase tracking-[0.12em] text-[var(--snt-text-muted)]">
                Capability Architecture
              </p>
              <h1 className="font-display text-2xl font-semibold text-[var(--snt-text-primary)]">
                Integrated Enterprise Control Domains
              </h1>
              <p className="text-sm text-[var(--snt-text-secondary)] max-w-2xl">
                Every control domain connects directly into SENTINEL&apos;s server-enforced Policy Decision Point and downstream Policy Enforcement Points.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {[
                {
                  Icon: SentinelMark,
                  title: 'Command Center & Agent Fleet',
                  body: 'Monitor security posture, manage registered agents across environments, configure least-privilege scopes, and copy agent-bound SDK snippets.',
                },
                {
                  Icon: Activity,
                  title: 'Execution Control & Evidence',
                  body: 'Inspect protected execution lifecycles, request/result SHA-256 digests, single-use capability JTI state, and cryptographic audit evidence bundles.',
                },
                {
                  Icon: Lock,
                  title: 'Policy Simulator & Approval Gate',
                  body: 'Dry-run candidate rules across the 8-stage evaluation trace and enforce two-stage approval authorization with TTL and policy-drift protection.',
                },
                {
                  Icon: ShieldAlert,
                  title: 'Security Ops & Attack Paths',
                  body: 'Triage alerts directly into containment workflows and analyze cross-agent blast radius across reachable infrastructure tiers.',
                },
                {
                  Icon: KeyRound,
                  title: 'Emergency Fleet Containment',
                  body: 'Bulk-pause or block agents synchronously in the gateway, revoke compromised keys, and enforce rotated-key recovery.',
                },
                {
                  Icon: FileSearch,
                  title: 'Hash-Chained Audit & Exports',
                  body: 'Verify SHA-256 + server-MAC audit chains and export formula-safe CSV or formatted PDF governance dossiers.',
                },
              ].map(({ Icon, title, body }) => (
                <div
                  key={title}
                  className="bg-[var(--snt-bg-surface)] border border-[var(--snt-border)] rounded-md p-5 space-y-2"
                >
                  <div className="flex items-center gap-2 text-[var(--snt-text-primary)] font-medium text-sm">
                    <Icon className="w-4 h-4 text-[var(--snt-text-secondary)]" size={16} />
                    <span>{title}</span>
                  </div>
                  <p className="text-xs text-[var(--snt-text-secondary)] leading-relaxed">{body}</p>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Security Guarantees */}
        {activeSection === 'security' && (
          <section className="space-y-6">
            <div className="space-y-1.5">
              <p className="text-[11px] font-mono uppercase tracking-[0.12em] text-[var(--snt-text-muted)]">
                Security Architecture
              </p>
              <h1 className="font-display text-2xl font-semibold text-[var(--snt-text-primary)]">
                Zero-Trust Enforcement &amp; Tenant Isolation
              </h1>
              <p className="text-sm text-[var(--snt-text-secondary)] max-w-2xl">
                Client-supplied risk scores, execution claims, and forged approval objects are never trusted. Verification executes fail-closed on the server.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              {[
                [
                  'Cryptographic Credentials & Capabilities',
                  'Agent keys are hashed via SHA-256 with timing-safe comparison; runtime executions require short-lived Ed25519 capability tokens consumed atomically once per execution.',
                ],
                [
                  'Server-Computed Risk & Policy Drift',
                  'Risk scores, category bounds, and policy versions are evaluated server-side. Policy updates invalidate prior approvals with POLICY_DRIFT_REAUTH_REQUIRED.',
                ],
                [
                  'Replay, Nonce & Digest Binding',
                  'Duplicate event_id values, replayed capability tokens, timestamp skew (>5m signed / >15m ingest), and payload digest mismatches fail closed with HTTP 409.',
                ],
                [
                  'SSRF-Protected Outbound Webhooks',
                  'Alert webhook validators enforce HTTPS and strictly deny loopback, link-local (169.254.0.0/16), and RFC1918 private destinations.',
                ],
                [
                  'Firestore Tenant Rules & RBAC',
                  'Strict viewer, operator, and admin separation across Firestore security rules and Express gateway endpoints.',
                ],
                [
                  'Formula-Safe Audit & Evidence Exports',
                  'CSV generators sanitize spreadsheet formulas (=, +, -, @) while JSON/evidence endpoints emit verifiable cryptographic digests.',
                ],
              ].map(([heading, copy]) => (
                <div
                  key={heading}
                  className="bg-[var(--snt-bg-surface)] border border-[var(--snt-border)] rounded-md p-5 space-y-1.5"
                >
                  <h3 className="font-display text-sm font-semibold text-[var(--snt-text-primary)]">
                    {heading}
                  </h3>
                  <p className="text-[var(--snt-text-secondary)] leading-relaxed">{copy}</p>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Plans — Clean White Commercial Interface */}
        {activeSection === 'pricing' && (
          <section className="bg-white text-neutral-950 border border-neutral-200 rounded-lg p-6 sm:p-8 space-y-8">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-neutral-200 pb-6">
              <div className="space-y-1.5">
                <p className="text-[11px] font-mono uppercase tracking-[0.12em] text-neutral-500">
                  Commercial Pricing
                </p>
                <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-neutral-950">
                  Simple, Transparent Workspace Licensing
                </h1>
                <p className="text-sm text-neutral-600 max-w-2xl">
                  All base rates are in USD. Subscriptions and recurring billing are processed securely through PayPal Business Subscriptions.
                </p>
              </div>

              <div
                className="inline-flex items-center border border-neutral-300 rounded-md p-0.5 bg-neutral-100 self-start"
                role="group"
                aria-label="Billing interval toggle"
              >
                <button
                  type="button"
                  onClick={() => setPricingCadence('monthly')}
                  className={`px-3.5 py-1.5 text-xs font-medium rounded whitespace-nowrap cursor-pointer ${
                    pricingCadence === 'monthly'
                      ? 'bg-neutral-950 text-white'
                      : 'text-neutral-700 hover:text-neutral-950'
                  }`}
                >
                  Monthly
                </button>
                <button
                  type="button"
                  onClick={() => setPricingCadence('annual')}
                  className={`px-3.5 py-1.5 text-xs font-medium rounded whitespace-nowrap cursor-pointer ${
                    pricingCadence === 'annual'
                      ? 'bg-neutral-950 text-white'
                      : 'text-neutral-700 hover:text-neutral-950'
                  }`}
                >
                  Annual Billing
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              {SAAS_PLANS.map((plan) => {
                const effectiveCadence: BillingCadence =
                  plan.id === 'STARTER'
                    ? 'monthly'
                    : plan.id === 'COMPANY'
                      ? 'annual'
                      : pricingCadence;
                const pricing = computePlanPricing(plan.id, effectiveCadence);
                const hostedButtonSpec = resolveHostedButtonForPlanCard(plan.id, pricingCadence);
                const isSelected = selectedPricingPlanId === plan.id;
                const companyTrialEnabled = Boolean(
                  plan.id === 'COMPANY' && billingCatalog?.capabilities?.companyTrialEnabled
                );
                const planCatalogEntry = billingCatalog?.plans?.find((p) => p.id === plan.id);
                const planPurchasable =
                  planCatalogEntry?.purchasable ??
                  Boolean(
                    billingCatalog?.capabilities?.commercial?.purchasingEnabled &&
                      (billingCatalog?.capabilities?.checkoutArchitecture !== 'hosted_buttons' ||
                        billingCatalog?.capabilities?.hostedButtons?.serverVerificationReady !== false)
                  );
                const checkoutReady =
                  Boolean(billingCatalog?.capabilities?.commercial?.purchasingEnabled) &&
                  Boolean(planPurchasable) &&
                  Boolean(payPalPublicConfig.clientId) &&
                  !payPalPublicConfig.mismatchError;

                return (
                  <div
                    key={plan.id}
                    data-testid={`pricing-card-${plan.id}`}
                    data-selected={isSelected && checkoutReady ? 'true' : 'false'}
                    className={`rounded-lg p-6 flex flex-col justify-between space-y-6 bg-white transition-shadow ${
                      isSelected && checkoutReady
                        ? 'border-2 border-neutral-950 ring-2 ring-neutral-950/15'
                        : plan.id === 'PROFESSIONAL'
                          ? 'border-2 border-neutral-950'
                          : 'border border-neutral-200'
                    }`}
                  >
                    <div className="space-y-4">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[11px] uppercase tracking-wider text-neutral-500">
                          {plan.id}
                        </span>
                        {isSelected && checkoutReady ? (
                          <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-neutral-950">
                            Selected
                          </span>
                        ) : plan.id === 'PROFESSIONAL' ? (
                          <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-neutral-950">
                            Most Popular
                          </span>
                        ) : null}
                        {!(isSelected && checkoutReady) && plan.id === 'COMPANY' && companyTrialEnabled && (
                          <span className="font-mono text-[11px] font-medium text-neutral-700">
                            7-day trial available
                          </span>
                        )}
                      </div>

                      <div>
                        <h2 className="font-display text-xl font-semibold text-neutral-950">
                          {plan.name}
                        </h2>
                        <div className="mt-2 flex items-baseline gap-1.5">
                          <span className="font-mono text-3xl font-semibold text-neutral-950 tabular-nums">
                            {pricing.displayAmount}
                          </span>
                          <span className="text-xs font-medium text-neutral-600">
                            USD {pricing.cadenceLabel}
                          </span>
                        </div>
                        <p className="text-[11px] font-mono text-neutral-500 mt-1">
                          {plan.id === 'STARTER'
                            ? 'Monthly billing only · No free trial'
                            : plan.id === 'COMPANY'
                              ? companyTrialEnabled
                                ? 'Annual billing only · 7-day trial supported'
                                : 'Annual billing only'
                              : effectiveCadence === 'annual'
                                ? 'Billed $1,290/yr · Save $258/yr vs monthly · No free trial'
                                : 'Billed monthly or $1,290/yr annually · No free trial'}
                        </p>
                        <p className="text-xs text-neutral-600 mt-2.5 leading-relaxed">
                          {plan.audience}
                        </p>
                      </div>

                      <div className="border-t border-b border-neutral-200 py-3 text-xs font-mono text-neutral-800 space-y-1 tabular-nums">
                        <p>Up to {plan.agentLimit} registered AI agents</p>
                        <p>{plan.eventsPerMonthLabel}</p>
                        <p>{plan.auditRetentionDays}-day cryptographic audit retention</p>
                      </div>

                      <ul className="space-y-2.5 text-xs text-neutral-700">
                        {plan.features.map((feat) => (
                          <li key={feat} className="flex items-start gap-2.5">
                            <Check className="w-3.5 h-3.5 text-neutral-950 shrink-0 mt-0.5" aria-hidden="true" />
                            <span>{feat}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <div className="space-y-2.5 pt-2">
                      <button
                        type="button"
                        disabled={!checkoutReady}
                        aria-pressed={isSelected && checkoutReady}
                        data-testid={`select-plan-${plan.id}`}
                        onClick={() => {
                          if (!checkoutReady) return;
                          setSelectedPricingPlanId((prev) => (prev === plan.id ? null : plan.id));
                        }}
                        className={`w-full py-2.5 px-4 rounded-md text-xs font-medium whitespace-nowrap ${
                          !checkoutReady
                            ? 'bg-neutral-100 text-neutral-500 border border-neutral-200 cursor-not-allowed'
                            : isSelected || plan.id === 'PROFESSIONAL'
                              ? 'bg-neutral-950 text-white hover:bg-neutral-800 border border-neutral-950 cursor-pointer'
                              : 'bg-white text-neutral-950 border border-neutral-300 hover:bg-neutral-50 cursor-pointer'
                        }`}
                      >
                        {!checkoutReady
                          ? 'Checkout Temporarily Unavailable'
                          : isSelected
                            ? `${plan.name} Selected`
                            : `Select ${plan.name} (${hostedButtonSpec.priceLabel})`}
                      </button>

                      {isSelected && checkoutReady && (
                        <PayPalHostedButtonPanel
                          spec={hostedButtonSpec}
                          clientId={payPalPublicConfig.clientId}
                          clientIdMismatchError={payPalPublicConfig.mismatchError}
                          environment={payPalPublicConfig.environment}
                          variant="light"
                          onClearSelection={() => setSelectedPricingPlanId(null)}
                        />
                      )}

                      <button
                        type="button"
                        onClick={() => focusAuthCard('signup')}
                        className="w-full py-2 px-4 rounded-md text-xs font-medium bg-white text-neutral-950 border border-neutral-300 hover:bg-neutral-50 transition-colors whitespace-nowrap cursor-pointer"
                      >
                        Create Account for {plan.name}
                      </button>
                      <button
                        type="button"
                        onClick={() => enterDemoMode(workspaceName)}
                        className="w-full py-2 px-4 rounded-md text-xs font-medium text-neutral-600 hover:text-neutral-950 hover:bg-neutral-100 transition-colors whitespace-nowrap cursor-pointer"
                      >
                        Evaluate in Sandbox
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="border-t border-neutral-200 pt-5 text-xs text-neutral-600 flex flex-wrap items-center justify-between gap-3">
              <span>
                All prices are in USD. Subscriptions renew automatically on their billing interval unless canceled anytime from Workspace Billing &amp; Subscription, and workspace entitlements activate only after server verification.
              </span>
              <span className="font-mono text-[11px] text-neutral-500">
                Security contact policy: /.well-known/security.txt
              </span>
            </div>
          </section>
        )}

        {/* API Reference */}
        {activeSection === 'docs' && (
          <section className="space-y-5">
            <div className="space-y-1.5">
              <p className="text-[11px] font-mono uppercase tracking-[0.12em] text-[var(--snt-text-muted)]">
                Gateway Contract
              </p>
              <h1 className="font-display text-2xl font-semibold text-[var(--snt-text-primary)]">
                Protected Execution &amp; Event Ingestion API
              </h1>
              <p className="text-sm text-[var(--snt-text-secondary)]">
                Enforce execution boundaries in Node.js, TypeScript, LangChain, LangGraph, n8n, or any HTTP client.
              </p>
            </div>

            <pre className="bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-md p-5 text-xs font-mono text-[var(--snt-text-primary)] overflow-x-auto leading-relaxed">{`POST /api/v1/gateway/executions
Headers:
  x-sentinel-api-key: snt_live_<issued_key>
  Content-Type: application/json

Body:
{
  "actionCategory": "financial_tx",
  "toolName": "stripe.bulk_refund",
  "targetResource": "prod/payouts/batch_2026_11",
  "idempotencyKey": "refund-batch-09",
  "payloadSummary": "Refund 3 duplicate charges"
}`}</pre>
          </section>
        )}

        {/* Trust, Legal & Disclosure */}
        {activeSection === 'trust' && (
          <section className="space-y-6">
            <div className="space-y-1.5">
              <p className="text-[11px] font-mono uppercase tracking-[0.12em] text-[var(--snt-text-muted)]">
                Governance &amp; Release Disclosures
              </p>
              <h1 className="font-display text-2xl font-semibold text-[var(--snt-text-primary)]">
                Privacy, Evaluation Terms &amp; Security Disclosure
              </h1>
              <p className="text-sm text-[var(--snt-text-secondary)] max-w-3xl">
                SENTINEL v1.0.0-rc.1 is published as a single-host control plane release candidate. Deployment operators must configure organizational legal, billing, and security contact details before onboarding third-party tenants.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="bg-[var(--snt-bg-surface)] border border-[var(--snt-border)] rounded-md p-5 space-y-2">
                <h2 className="font-display text-sm font-semibold text-[var(--snt-text-primary)]">
                  Privacy &amp; Data Handling Summary
                </h2>
                <p className="text-[var(--snt-text-secondary)] leading-relaxed">
                  Authenticated workspaces store Firebase UID, email, display name, RBAC role, agent credentials (SHA-256 hashes only), policies, sanitized execution payloads, and hash-chained audit records inside tenant-scoped Cloud Firestore collections.
                </p>
                <p className="text-[var(--snt-text-muted)] leading-relaxed">
                  Reference document: <code className="font-mono text-[var(--snt-text-primary)]">docs/privacy-notice.md</code>. Data Controller &amp; DPO contact: <span className="font-mono text-[var(--snt-text-primary)]">[OWNER TO COMPLETE]</span>.
                </p>
              </div>

              <div className="bg-[var(--snt-bg-surface)] border border-[var(--snt-border)] rounded-md p-5 space-y-2">
                <h2 className="font-display text-sm font-semibold text-[var(--snt-text-primary)]">
                  Evaluation Terms &amp; Boundaries
                </h2>
                <p className="text-[var(--snt-text-secondary)] leading-relaxed">
                  Default local deployments operate on a single Node.js host with file-backed Ed25519 key rings and POSIX O_EXCL replay locks. Multi-node clusters require shared persistent KMS/HSM signing and distributed capability stores.
                </p>
                <p className="text-[var(--snt-text-muted)] leading-relaxed">
                  Reference document: <code className="font-mono text-[var(--snt-text-primary)]">docs/terms-of-service.md</code>. Governing Law &amp; Legal Entity: <span className="font-mono text-[var(--snt-text-primary)]">[OWNER TO COMPLETE]</span>.
                </p>
              </div>

              <div className="bg-[var(--snt-bg-surface)] border border-[var(--snt-border)] rounded-md p-5 space-y-2">
                <h2 className="font-display text-sm font-semibold text-[var(--snt-text-primary)]">
                  Vulnerability Disclosure &amp; security.txt
                </h2>
                <p className="text-[var(--snt-text-secondary)] leading-relaxed">
                  Security researchers can inspect RFC 9116 disclosure metadata served directly at{' '}
                  <a
                    href="/.well-known/security.txt"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-mono text-[var(--snt-text-primary)] underline underline-offset-4"
                  >
                    /.well-known/security.txt
                  </a>{' '}
                  alongside SOEP discovery at{' '}
                  <a
                    href="/.well-known/sentinel-enforcement-protocol.json"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-mono text-[var(--snt-text-primary)] underline underline-offset-4"
                  >
                    /.well-known/sentinel-enforcement-protocol.json
                  </a>
                  .
                </p>
                <p className="text-[var(--snt-text-muted)] leading-relaxed">
                  Policy guide: <code className="font-mono text-[var(--snt-text-primary)]">docs/security-disclosure.md</code>.
                </p>
              </div>

              <div className="bg-[var(--snt-bg-surface)] border border-[var(--snt-border)] rounded-md p-5 space-y-2">
                <h2 className="font-display text-sm font-semibold text-[var(--snt-text-primary)]">
                  Self-Hosted Evaluation &amp; Release Notes
                </h2>
                <p className="text-[var(--snt-text-secondary)] leading-relaxed">
                  No external compliance certifications or customer endorsements are claimed until formally audited and configured by the deployment owner. Review{' '}
                  <code className="font-mono text-[var(--snt-text-primary)]">docs/release-notes.md</code> and{' '}
                  <code className="font-mono text-[var(--snt-text-primary)]">docs/deployment-guide.md</code> prior to launch.
                </p>
                <p className="text-[var(--snt-text-muted)] leading-relaxed">
                  Operator commercial/security email: <span className="font-mono text-[var(--snt-text-primary)]">[OWNER TO COMPLETE]</span>.
                </p>
              </div>
            </div>
          </section>
        )}
      </main>

      <footer className="border-t border-[var(--snt-border)] px-6 lg:px-10 py-4 text-xs text-[var(--snt-text-muted)] flex flex-wrap items-center justify-between gap-4">
        <span className="font-mono uppercase tracking-wider text-[11px]">
          SENTINEL v1.0.0-rc.1 — Trust &amp; Execution Control Infrastructure
        </span>
        <div className="flex flex-wrap items-center gap-4">
          <button
            type="button"
            onClick={() => setActiveSection('trust')}
            className="hover:text-[var(--snt-text-primary)] underline-offset-4 hover:underline cursor-pointer"
          >
            Privacy &amp; Evaluation Terms
          </button>
          <a
            href="/.well-known/security.txt"
            target="_blank"
            rel="noopener noreferrer"
            className="font-mono hover:text-[var(--snt-text-primary)] underline-offset-4 hover:underline"
          >
            /.well-known/security.txt
          </a>
          <a
            href="/.well-known/sentinel-enforcement-protocol.json"
            target="_blank"
            rel="noopener noreferrer"
            className="font-mono hover:text-[var(--snt-text-primary)] underline-offset-4 hover:underline"
          >
            SOEP-1.0 Manifest
          </a>
        </div>
      </footer>
    </div>
  );
}
