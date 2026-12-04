import { useState } from 'react';
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  FileSearch,
  KeyRound,
  Lock,
  Shield,
  ShieldAlert,
  Terminal,
} from 'lucide-react';
import { SAAS_PLANS } from '../lib/sentinelEngine';
import { useSentinel } from '../lib/sentinelStore';

type PublicSection = 'overview' | 'features' | 'security' | 'pricing' | 'docs';

export function AuthGate() {
  const { signInWithGoogle, enterDemoMode, errorMessage, clearError } = useSentinel();
  const [activeSection, setActiveSection] = useState<PublicSection>('overview');
  const [workspaceName, setWorkspaceName] = useState('Northstar AI Operations');

  return (
    <div className="min-h-screen bg-[#070B14] text-slate-100 flex flex-col justify-between">
      {/* 3-Zone Top Bar */}
      <header className="h-14 border-b border-slate-800/80 px-4 lg:px-10 flex items-center justify-between gap-4 bg-[#070B14]/95 sticky top-0 z-30">
        <div className="flex items-center gap-6 min-w-0">
          <button
            type="button"
            onClick={() => setActiveSection('overview')}
            className="flex items-center gap-2.5 shrink-0"
          >
            <div className="w-7 h-7 rounded-md bg-blue-600/15 border border-blue-500/30 flex items-center justify-center">
              <Shield className="w-4 h-4 text-blue-400" />
            </div>
            <span className="font-display font-bold tracking-tight text-sm sm:text-base text-slate-100">
              SENTINEL
            </span>
          </button>

          <nav aria-label="Public product navigation" className="hidden md:flex items-center gap-1">
            {(
              [
                ['overview', 'Overview'],
                ['features', 'Architecture'],
                ['security', 'Security Guarantees'],
                ['pricing', 'Plans'],
                ['docs', 'API Reference'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setActiveSection(id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  activeSection === id
                    ? 'bg-blue-600/15 text-blue-300 border border-blue-500/30'
                    : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                {label}
              </button>
            ))}
          </nav>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={signInWithGoogle}
            className="hidden sm:inline-flex px-3.5 py-1.5 text-xs font-medium text-slate-200 hover:text-white border border-slate-700 hover:border-slate-600 rounded-md transition-colors whitespace-nowrap"
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => enterDemoMode(workspaceName)}
            className="px-3.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-md transition-colors whitespace-nowrap"
          >
            Open Sandbox
          </button>
        </div>
      </header>

      {/* Mobile Section Strip */}
      <div className="md:hidden border-b border-slate-800/80 px-4 py-1.5 flex items-center gap-1 overflow-x-auto bg-[#0A0F1D]">
        {(
          [
            ['overview', 'Overview'],
            ['features', 'Architecture'],
            ['security', 'Security'],
            ['pricing', 'Plans'],
            ['docs', 'API'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setActiveSection(id)}
            className={`px-3 py-1 text-xs font-medium rounded whitespace-nowrap ${
              activeSection === id ? 'bg-blue-600 text-white' : 'text-slate-400'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <main className="flex-1 px-4 lg:px-10 py-8 lg:py-10 max-w-6xl w-full mx-auto space-y-10">
        {/* Overview & Access Split */}
        {activeSection === 'overview' && (
          <>
            <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
              <div className="lg:col-span-7 flex flex-col justify-center space-y-6">
                <div className="space-y-3">
                  <p className="text-[11px] font-mono uppercase tracking-wider text-blue-400">
                    Enterprise AI Agent Security Control Plane
                  </p>
                  <h1 className="font-display text-3xl lg:text-4xl font-semibold tracking-tight text-slate-50 leading-tight">
                    Enforce Every Agent Action Before Execution.
                  </h1>
                  <p className="text-sm lg:text-base text-slate-400 leading-relaxed max-w-xl">
                    SENTINEL sits at the execution boundary between autonomous agents and production systems—enforcing least-privilege capability tokens, deterministic policy evaluation, human approval gates, and tamper-evident audit chains.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                  <div className="bg-[#0D1322] border border-slate-800/80 rounded-lg p-4 space-y-1.5">
                    <div className="flex items-center gap-2 text-slate-100 text-sm font-medium">
                      <KeyRound className="w-4 h-4 text-blue-400" />
                      <span>Single-Use Capability Tokens</span>
                    </div>
                    <p className="text-xs text-slate-400 leading-relaxed">
                      SHA-256 agent keys combined with short-lived HMAC capability JTI tokens consumed atomically at downstream PEPs.
                    </p>
                  </div>
                  <div className="bg-[#0D1322] border border-slate-800/80 rounded-lg p-4 space-y-1.5">
                    <div className="flex items-center gap-2 text-slate-100 text-sm font-medium">
                      <Lock className="w-4 h-4 text-blue-400" />
                      <span>Two-Stage Human Gates</span>
                    </div>
                    <p className="text-xs text-slate-400 leading-relaxed">
                      Financial mutations and sensitive exports pause at HTTP 202 with request-digest binding and policy drift detection.
                    </p>
                  </div>
                </div>

                <div className="border-t border-slate-800/80 pt-4 grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
                  <div>
                    <span className="text-slate-500 block">Lifecycle</span>
                    <span className="font-mono text-slate-200">6-Stage Gate</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Verification</span>
                    <span className="font-mono text-slate-200">HMAC + Digest</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Telemetry</span>
                    <span className="font-mono text-slate-200">Live SSE Stream</span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Audit Chain</span>
                    <span className="font-mono text-slate-200">SHA-256 + MAC</span>
                  </div>
                </div>
              </div>

              {/* Access & Onboarding Panel */}
              <div className="lg:col-span-5 bg-[#0D1322] border border-slate-800/80 rounded-lg p-6 lg:p-7 flex flex-col justify-between space-y-5">
                <div className="space-y-1.5">
                  <h2 className="font-display text-lg font-semibold text-slate-100">
                    Access Control Plane
                  </h2>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Sign in with Google for persistent Firestore multi-tenant isolation, or launch an isolated local sandbox workspace immediately.
                  </p>
                </div>

                {errorMessage && (
                  <div className="bg-red-950/40 border border-red-800/60 rounded-md p-3 text-xs text-red-200 flex items-start justify-between gap-2">
                    <span>{errorMessage}</span>
                    <button
                      type="button"
                      onClick={clearError}
                      className="text-red-300 hover:text-white underline shrink-0"
                    >
                      Dismiss
                    </button>
                  </div>
                )}

                <div className="space-y-3">
                  <button
                    type="button"
                    onClick={signInWithGoogle}
                    className="w-full flex items-center justify-center gap-2.5 px-4 py-2.5 text-sm font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-md transition-colors"
                  >
                    <span>Sign in with Google</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>

                  <div className="relative py-1 flex items-center">
                    <div className="flex-grow border-t border-slate-800" />
                    <span className="px-3 text-xs text-slate-500">or evaluate locally</span>
                    <div className="flex-grow border-t border-slate-800" />
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="onboarding-org" className="block text-xs text-slate-400">
                      Sandbox Organization Name
                    </label>
                    <input
                      id="onboarding-org"
                      type="text"
                      value={workspaceName}
                      onChange={(e) => setWorkspaceName(e.target.value)}
                      className="w-full px-3 py-2 text-xs bg-[#070B14] border border-slate-700 rounded-md text-slate-100 focus:outline-none focus:border-blue-500"
                    />
                  </div>

                  <button
                    type="button"
                    onClick={() => enterDemoMode(workspaceName)}
                    className="w-full flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium bg-[#131B2E] hover:bg-[#19243E] border border-slate-700 text-slate-200 rounded-md transition-colors"
                  >
                    <Terminal className="w-4 h-4 text-blue-400" />
                    <span>Enter Demo Sandbox</span>
                  </button>
                </div>

                <p className="text-[11px] text-slate-500 leading-relaxed border-t border-slate-800/80 pt-3">
                  Demo Sandbox runs against live Express PDP/PEP execution gates, HMAC signing, replay protection, and audit chain verification.
                </p>
              </div>
            </section>

            {/* Five Core Operational Guarantees */}
            <section className="bg-[#0D1322] border border-slate-800/80 rounded-lg p-6 space-y-4">
              <h2 className="font-display text-sm font-semibold text-slate-100">
                Core Security Control Boundaries
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-5 divide-y md:divide-y-0 md:divide-x divide-slate-800/80 text-xs">
                {[
                  ['1. Visibility', 'Track every agent tool call, resource target, and token spend in real time.'],
                  ['2. Least Privilege', 'Restrict allowed categories, tool globs, resource globs, and UTC execution windows.'],
                  ['3. Risk Engine', 'Server-side scoring for PII, credential access, behavioral drift, and burst anomalies.'],
                  ['4. Human Sign-Off', 'Bind approvals to exact request digests and block execution if policies change mid-flight.'],
                  ['5. Kill Switch', 'Suspend compromised agents synchronously and revoke API credentials across the fleet.'],
                ].map(([title, desc]) => (
                  <div
                    key={title}
                    className="py-3 md:py-0 md:px-4 first:pt-0 md:first:pl-0 last:pb-0 md:last:pr-0 space-y-1"
                  >
                    <p className="font-mono text-blue-300 font-medium">{title}</p>
                    <p className="text-slate-400 leading-relaxed">{desc}</p>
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
              <p className="text-[11px] font-mono uppercase tracking-wider text-blue-400">
                Capability Architecture
              </p>
              <h1 className="font-display text-2xl font-semibold text-slate-100">
                Nine Integrated Enterprise Control Domains
              </h1>
              <p className="text-sm text-slate-400 max-w-2xl">
                Every view connects directly into SENTINEL&apos;s server-enforced Policy Decision Point and downstream Policy Enforcement Points.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {[
                {
                  Icon: Shield,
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
                  className="bg-[#0D1322] border border-slate-800/80 rounded-lg p-5 space-y-2"
                >
                  <div className="flex items-center gap-2 text-slate-100 font-medium text-sm">
                    <Icon className="w-4 h-4 text-blue-400" />
                    <span>{title}</span>
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">{body}</p>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Security Guarantees */}
        {activeSection === 'security' && (
          <section className="space-y-6">
            <div className="space-y-1.5">
              <p className="text-[11px] font-mono uppercase tracking-wider text-blue-400">
                Security Architecture
              </p>
              <h1 className="font-display text-2xl font-semibold text-slate-100">
                Zero-Trust Enforcement &amp; Tenant Isolation
              </h1>
              <p className="text-sm text-slate-400 max-w-2xl">
                Client-supplied risk scores, execution claims, and forged approval objects are never trusted. Verification executes fail-closed on the server.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              {[
                [
                  'Cryptographic Credentials & Capabilities',
                  'Agent keys are hashed via SHA-256 with timing-safe comparison; runtime executions require short-lived HMAC capability tokens consumed once per execution.',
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
                  className="bg-[#0D1322] border border-slate-800/80 rounded-lg p-5 space-y-1.5"
                >
                  <h3 className="font-display text-sm font-semibold text-slate-100">{heading}</h3>
                  <p className="text-slate-400 leading-relaxed">{copy}</p>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Plans */}
        {activeSection === 'pricing' && (
          <section className="space-y-6">
            <div className="space-y-1.5">
              <p className="text-[11px] font-mono uppercase tracking-wider text-blue-400">
                Commercial Tiers
              </p>
              <h1 className="font-display text-2xl font-semibold text-slate-100">
                Workspace Plan Entitlements
              </h1>
              <p className="text-xs text-slate-400">
                Starter ($29/mo), Professional ($79/mo), and Business ($199/mo) include a 7-day free trial and 20% annual savings with webhook-verified provider billing inside Billing &amp; Subscription.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
              {SAAS_PLANS.map((plan) => (
                <div
                  key={plan.id}
                  className={`bg-[#0D1322] border rounded-lg p-5 flex flex-col justify-between space-y-5 ${
                    plan.id === 'BUSINESS' ? 'border-blue-500/60' : 'border-slate-800/80'
                  }`}
                >
                  <div className="space-y-3">
                    <div>
                      <p className="font-mono text-[11px] text-blue-400">{plan.id}</p>
                      <h2 className="font-display text-lg font-semibold text-slate-100">
                        {plan.name}
                      </h2>
                      <p className="font-mono text-xl font-semibold text-slate-50 mt-1 tabular-nums">
                        {plan.monthlyPriceLabel}
                      </p>
                      <p className="text-xs text-slate-400 mt-1">{plan.audience}</p>
                    </div>

                    <div className="border-t border-slate-800 pt-3 text-xs font-mono text-slate-300 space-y-1">
                      <p>{plan.eventsPerMonthLabel}</p>
                      <p>{plan.auditRetentionDays}-day retention</p>
                    </div>

                    <ul className="space-y-2 text-xs text-slate-300">
                      {plan.features.map((feat) => (
                        <li key={feat} className="flex items-start gap-2">
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                          <span>{feat}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <button
                    type="button"
                    onClick={() => enterDemoMode(workspaceName)}
                    className="w-full py-2 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-100 rounded-md transition-colors"
                  >
                    Evaluate {plan.name} in Sandbox
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* API Reference */}
        {activeSection === 'docs' && (
          <section className="space-y-5">
            <div className="space-y-1.5">
              <p className="text-[11px] font-mono uppercase tracking-wider text-blue-400">
                Gateway Contract
              </p>
              <h1 className="font-display text-2xl font-semibold text-slate-100">
                Protected Execution &amp; Event Ingestion API
              </h1>
              <p className="text-sm text-slate-400">
                Enforce execution boundaries in Node.js, TypeScript, LangChain, LangGraph, n8n, or any HTTP client.
              </p>
            </div>

            <pre className="bg-[#0D1322] border border-slate-800/80 rounded-lg p-5 text-xs font-mono text-slate-300 overflow-x-auto leading-relaxed">{`POST /api/v1/gateway/executions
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
      </main>

      <footer className="border-t border-slate-800/60 px-6 lg:px-10 py-4 text-xs text-slate-500 flex flex-wrap items-center justify-between gap-4">
        <span>SENTINEL — AI Agent Security Control Plane</span>
        <span>Multi-Tenant Isolation · Server-Side Enforcement · Cryptographic Audit</span>
      </footer>
    </div>
  );
}
