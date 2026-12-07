import { useEffect, useRef, useState } from 'react';
import { LogOut, Menu, X } from 'lucide-react';
import { ActivityView } from './components/ActivityView';
import { AgentsView } from './components/AgentsView';
import { AnalyticsView } from './components/AnalyticsView';
import { ApprovalsView } from './components/ApprovalsView';
import { AuditLogsView } from './components/AuditLogsView';
import { AuthGate } from './components/AuthGate';
import { BillingView } from './components/BillingView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { IntegrationsView } from './components/IntegrationsView';
import { OverviewView } from './components/OverviewView';
import { PermissionsView } from './components/PermissionsView';
import { ResourceEnforcementView } from './components/ResourceEnforcementView';
import { SecurityCenterView } from './components/SecurityCenterView';
import { SentinelBrandLockup } from './components/SentinelBrand';
import { InlineNotice, SNT_BTN_PRIMARY, TableSkeleton } from './components/SentinelPrimitives';
import { SettingsView } from './components/SettingsView';
import { classifyAppRoute, resolvePostAuthDestination } from './lib/authUtils';
import {
  ALL_NAV_ENTRIES,
  NAV_GROUPS,
  resolveNavRoute,
  type CanonicalNavId,
  type NavSectionId,
} from './lib/navigation';
import { SentinelProvider, useSentinel } from './lib/sentinelStore';

function resolveInitialNavFromUrl(): { tab: CanonicalNavId; subTab?: string } {
  if (typeof window === 'undefined') {
    return { tab: 'executive-dashboard', subTab: undefined };
  }
  const params = new URLSearchParams(window.location.search);
  const nav = params.get('nav');
  if (
    nav === 'billing' ||
    nav === 'billing-overview' ||
    params.has('checkout') ||
    params.has('sandboxCheckout')
  ) {
    return { tab: 'billing-overview', subTab: 'overview' };
  }
  if (nav === 'billing-invoices') {
    return { tab: 'billing-invoices', subTab: 'invoices' };
  }
  const parsed = classifyAppRoute(window.location.pathname);
  if (parsed.kind === 'dashboard' && parsed.navId) {
    return { tab: parsed.navId, subTab: undefined };
  }
  return { tab: 'executive-dashboard', subTab: undefined };
}

function SentinelShell() {
  const {
    mode,
    serverDemoAuthEnabled,
    user,
    userRole,
    workspace,
    billingStatus,
    loadingData,
    errorMessage,
    clearError,
    logout,
  } = useSentinel();

  const [notFoundPath, setNotFoundPath] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    const parsed = classifyAppRoute(window.location.pathname);
    return parsed.kind === 'not_found' ? window.location.pathname : null;
  });
  const [initialNav] = useState(resolveInitialNavFromUrl);
  const [activeTab, setActiveTab] = useState<CanonicalNavId>(initialNav.tab);
  const [subTabHint, setSubTabHint] = useState<string | undefined>(initialNav.subTab);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [sandboxNoticeDismissed, setSandboxNoticeDismissed] = useState(false);
  const mainRef = useRef<HTMLElement | null>(null);
  const prevAuthStateRef = useRef<boolean>(false);

  useEffect(() => {
    const handlePopState = () => {
      const parsed = classifyAppRoute(window.location.pathname);
      setNotFoundPath(parsed.kind === 'not_found' ? window.location.pathname : null);
      if (parsed.kind === 'dashboard' && parsed.navId) {
        setActiveTab(parsed.navId);
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const isAuthenticated = (mode === 'firebase' || mode === 'demo') && Boolean(workspace);

  useEffect(() => {
    const wasAuthed = prevAuthStateRef.current;
    prevAuthStateRef.current = isAuthenticated;
    if (!wasAuthed && isAuthenticated && typeof window !== 'undefined') {
      const targetPath = resolvePostAuthDestination(window.location.pathname);
      const parsed = classifyAppRoute(targetPath);
      if (parsed.kind === 'dashboard' && parsed.navId) {
        setActiveTab(parsed.navId);
      }
      const nextUrl = `${targetPath}${window.location.search}`;
      if (window.location.pathname !== targetPath) {
        window.history.replaceState({}, '', nextUrl);
      }
      setNotFoundPath(null);
    } else if (wasAuthed && !isAuthenticated && mode === 'unauthenticated' && typeof window !== 'undefined') {
      const parsed = classifyAppRoute(window.location.pathname);
      if (parsed.kind === 'dashboard') {
        window.history.replaceState({}, '', '/login');
      }
    }
  }, [isAuthenticated, mode]);

  if (notFoundPath) {
    return (
      <div className="min-h-screen bg-[var(--snt-bg-canvas)] text-[var(--snt-text-primary)] flex items-center justify-center p-6">
        <div className="max-w-lg w-full bg-[var(--snt-bg-surface)] border border-[var(--snt-border-strong)] rounded-md p-6 lg:p-8 space-y-5">
          <div className="flex items-center justify-between gap-4 border-b border-[var(--snt-border)] pb-4">
            <SentinelBrandLockup size="md" />
            <span className="font-mono text-xs text-[var(--snt-text-muted)]">HTTP 404</span>
          </div>
          <div className="space-y-2">
            <p className="text-[11px] font-mono uppercase tracking-[0.12em] text-[var(--snt-text-muted)]">
              Unrecognized Route
            </p>
            <h1 className="font-display text-xl font-semibold text-[var(--snt-text-primary)]">
              Requested control-plane path was not found.
            </h1>
            <p className="text-xs text-[var(--snt-text-secondary)] leading-relaxed">
              The path{' '}
              <code className="font-mono text-[var(--snt-text-primary)] bg-[var(--snt-bg-inset)] px-1.5 py-0.5 rounded-sm border border-[var(--snt-border)]">
                {notFoundPath}
              </code>{' '}
              does not correspond to an active SENTINEL view. Unknown{' '}
              <code className="font-mono text-[var(--snt-text-primary)]">/api/*</code> routes return JSON 404 directly.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              onClick={() => {
                window.history.replaceState({}, '', isAuthenticated ? '/dashboard' : '/');
                setNotFoundPath(null);
              }}
              className={SNT_BTN_PRIMARY}
            >
              Return to Control Plane
            </button>
            <a
              href="/.well-known/security.txt"
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs font-mono text-[var(--snt-text-secondary)] hover:text-[var(--snt-text-primary)] underline underline-offset-4"
            >
              /.well-known/security.txt
            </a>
          </div>
        </div>
      </div>
    );
  }

  if (mode === 'loading') {
    return (
      <div className="min-h-screen bg-[var(--snt-bg-canvas)] flex flex-col items-center justify-center gap-3 text-xs text-[var(--snt-text-muted)]">
        <SentinelBrandLockup size="md" />
        <span className="font-mono">Initializing SENTINEL control plane...</span>
      </div>
    );
  }

  if (mode === 'unauthenticated' || !workspace) {
    const parsed = typeof window !== 'undefined' ? classifyAppRoute(window.location.pathname) : null;
    const initialAuthMode = parsed?.kind === 'auth_signup' ? 'signup' : 'signin';
    return <AuthGate initialAuthMode={initialAuthMode} />;
  }

  const pendingApprovals = workspace.approvals.filter((a) => a.status === 'pending').length;
  const readyToExecute = workspace.approvals.filter(
    (a) => a.status === 'approved' && a.executionOutcome === 'held'
  ).length;
  const openCriticalAlerts = workspace.alerts.filter(
    (a) => a.status !== 'resolved' && (a.severity === 'CRITICAL' || a.severity === 'HIGH')
  ).length;

  const activeNavMeta =
    ALL_NAV_ENTRIES.find((n) => n.id === activeTab) ?? ALL_NAV_ENTRIES[0];

  const handleNavigate = (target: NavSectionId, explicitSubTab?: string, agentId?: string) => {
    const resolved = resolveNavRoute(target);
    if (agentId) setSelectedAgentId(agentId);
    setActiveTab(resolved.canonical);
    setSubTabHint(explicitSubTab ?? resolved.subTab);
    setMobileNavOpen(false);
    mainRef.current?.scrollTo({ top: 0 });
  };

  return (
    <div className="min-h-screen lg:h-screen lg:overflow-hidden bg-[var(--snt-bg-canvas)] text-[var(--snt-text-primary)] flex">
      {/* Mobile Nav Overlay */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/70 lg:hidden"
          onClick={() => setMobileNavOpen(false)}
        />
      )}

      {/* Institutional Navigation Rail */}
      <aside
        aria-label="Primary navigation"
        className={`fixed lg:static inset-y-0 left-0 z-50 w-64 shrink-0 lg:h-screen bg-[var(--snt-bg-rail)] border-r border-[var(--snt-border)] flex flex-col justify-between transition-transform duration-200 ${
          mobileNavOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        <div className="flex flex-col min-h-0 flex-1">
          <div className="px-5 h-14 border-b border-[var(--snt-border)] flex items-center justify-between shrink-0">
            <SentinelBrandLockup size="md" />
            <button
              type="button"
              onClick={() => setMobileNavOpen(false)}
              aria-label="Close navigation menu"
              className="lg:hidden p-1.5 text-[var(--snt-text-muted)] hover:text-[var(--snt-text-primary)] rounded-sm cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="px-5 py-3 border-b border-[var(--snt-border)] shrink-0">
            <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
              <span className="text-[var(--snt-text-muted)] uppercase tracking-wider">Workspace</span>
              <span className="text-[var(--snt-text-secondary)]">
                {billingStatus?.subscription.status === 'active' ||
                billingStatus?.subscription.status === 'trialing'
                  ? billingStatus.subscription.planId
                  : mode === 'demo'
                    ? 'SANDBOX'
                    : 'UNSUBSCRIBED'}
              </span>
            </div>
            <p className="text-xs font-medium text-[var(--snt-text-primary)] truncate mt-0.5">
              {workspace.organization.name}
            </p>
          </div>

          <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-4">
            {NAV_GROUPS.map((group) => (
              <div key={group.group} className="space-y-1">
                <p className="px-3 text-[10px] font-mono font-semibold tracking-[0.12em] text-[var(--snt-text-muted)] uppercase">
                  {group.group}
                </p>
                <div className="space-y-0.5">
                  {group.items.map((item) => {
                    const active = activeTab === item.id;
                    const badgeCount =
                      item.id === 'approval-queue'
                        ? pendingApprovals + readyToExecute
                        : item.id === 'security-alerts'
                          ? openCriticalAlerts
                          : 0;
                    const badgeColor =
                      item.id === 'security-alerts'
                        ? 'text-[var(--snt-crit-text)]'
                        : 'text-[var(--snt-warn-text)]';
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handleNavigate(item.id)}
                        aria-current={active ? 'page' : undefined}
                        className={`w-full flex items-center justify-between gap-2 px-3 py-1.5 text-xs font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer ${
                          active
                            ? 'bg-[var(--snt-bg-elevated)] text-[var(--snt-text-primary)] border border-[var(--snt-border-strong)]'
                            : 'text-[var(--snt-text-secondary)] hover:text-[var(--snt-text-primary)] hover:bg-[var(--snt-bg-hover)] border border-transparent'
                        }`}
                      >
                        <span className="truncate">{item.label}</span>
                        {badgeCount > 0 && (
                          <span className={`font-mono text-[11px] tabular-nums ${badgeColor}`}>
                            {badgeCount}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>
        </div>

        <div className="p-4 border-t border-[var(--snt-border)] space-y-2.5 shrink-0">
          <div className="text-xs min-w-0">
            <div className="flex items-center justify-between gap-2">
              <p className="font-medium text-[var(--snt-text-primary)] truncate">
                {mode === 'demo' ? 'Demo Security Admin' : user?.displayName || 'Administrator'}
              </p>
              <span className="font-mono text-[10px] uppercase text-[var(--snt-text-muted)]">
                {userRole}
              </span>
            </div>
            <p className="text-[11px] text-[var(--snt-text-muted)] truncate">
              {mode === 'demo' ? 'secops@northstar-demo.io' : user?.email || ''}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              void logout().then(() => {
                if (typeof window !== 'undefined') {
                  window.history.replaceState({}, '', '/');
                }
              });
            }}
            className="w-full inline-flex items-center justify-center gap-2 px-3 py-1.5 text-xs font-medium text-[var(--snt-text-secondary)] hover:text-[var(--snt-text-primary)] bg-[var(--snt-bg-elevated)] border border-[var(--snt-border)] hover:border-[var(--snt-border-strong)] rounded-sm transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>{mode === 'demo' ? 'Exit Demo Mode' : 'Sign Out'}</span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col lg:h-screen lg:overflow-hidden">
        {/* 3-Zone Top Header */}
        <header className="h-14 border-b border-[var(--snt-border)] bg-[var(--snt-bg-canvas)] px-4 lg:px-8 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden shrink-0 p-1.5 text-[var(--snt-text-secondary)] hover:text-[var(--snt-text-primary)] bg-[var(--snt-bg-surface)] border border-[var(--snt-border)] rounded-sm cursor-pointer"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-[0.1em] text-[var(--snt-text-muted)] leading-none">
                <span className="truncate">{activeNavMeta.group}</span>
              </div>
              <h1 className="font-display text-sm lg:text-base font-semibold text-[var(--snt-text-primary)] truncate mt-0.5">
                {activeNavMeta.label}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {mode === 'demo' && (
              <span className="text-xs font-mono text-[var(--snt-text-secondary)] whitespace-nowrap">
                <span className="sm:hidden">Sandbox</span>
                <span className="hidden sm:inline">
                  {serverDemoAuthEnabled === false ? 'Client Sandbox' : 'Local Sandbox'}
                </span>
              </span>
            )}
            {activeTab !== 'approval-queue' && (pendingApprovals > 0 || readyToExecute > 0) && (
              <button
                type="button"
                onClick={() => handleNavigate('approval-queue', pendingApprovals > 0 ? 'queue' : 'ready')}
                className={`hidden sm:inline-flex ${SNT_BTN_PRIMARY}`}
              >
                {pendingApprovals > 0
                  ? `Review Approvals (${pendingApprovals})`
                  : `Execute Approved (${readyToExecute})`}
              </button>
            )}
          </div>
        </header>

        {/* Scrollable Workspace Viewport */}
        <main ref={mainRef} className="flex-1 px-4 py-5 lg:px-8 lg:py-6 overflow-y-auto">
          {loadingData ? (
            <div className="max-w-[1440px] mx-auto space-y-4">
              <TableSkeleton rows={5} />
            </div>
          ) : (
            <div className="max-w-[1440px] mx-auto space-y-5">
              {errorMessage && (
                <InlineNotice
                  tone="error"
                  title="Control Plane Notice"
                  onDismiss={clearError}
                >
                  {errorMessage}
                </InlineNotice>
              )}

              {mode === 'demo' &&
                serverDemoAuthEnabled === false &&
                !sandboxNoticeDismissed &&
                activeTab !== 'resource-enforcement' && (
                  <InlineNotice
                    tone="info"
                    title="Client-Only Demo Sandbox"
                    onDismiss={() => setSandboxNoticeDismissed(true)}
                  >
                    This server has backend demo auth disabled (<code>SENTINEL_ALLOW_DEMO_AUTH=false</code>). Workspace inspection runs against local seed state; sign in with Google or run locally with <code>SENTINEL_ALLOW_DEMO_AUTH=true</code> for live gateway mutations.
                  </InlineNotice>
                )}

              {(activeTab === 'executive-dashboard' || activeTab === 'system-health') && (
                <OverviewView
                  section={activeTab}
                  initialTab={subTabHint}
                  onNavigate={handleNavigate}
                />
              )}

              {(activeTab === 'agent-registry' || activeTab === 'agent-details') && (
                <AgentsView
                  section={activeTab}
                  initialTab={subTabHint}
                  selectedAgentId={selectedAgentId}
                  onSelectAgent={setSelectedAgentId}
                  onNavigate={handleNavigate}
                />
              )}

              {(activeTab === 'security-alerts' ||
                activeTab === 'risk-intelligence' ||
                activeTab === 'emergency-controls') && (
                <SecurityCenterView
                  section={activeTab}
                  initialTab={subTabHint}
                  onNavigate={handleNavigate}
                />
              )}

              {activeTab === 'permission-policies' && (
                <PermissionsView initialTab={subTabHint} />
              )}

              {activeTab === 'approval-queue' && (
                <ApprovalsView initialTab={subTabHint} onNavigate={handleNavigate} />
              )}

              {(activeTab === 'execution-history' || activeTab === 'activity-monitor') && (
                <ActivityView section={activeTab} onNavigate={handleNavigate} />
              )}

              {activeTab === 'resource-enforcement' && (
                <ResourceEnforcementView onNavigate={handleNavigate} />
              )}

              {activeTab === 'audit-explorer' && (
                <AuditLogsView initialTab={subTabHint} />
              )}

              {activeTab === 'usage-analytics' && (
                <AnalyticsView initialTab={subTabHint} />
              )}

              {(activeTab === 'developer-docs' || activeTab === 'api-credentials') && (
                <IntegrationsView section={activeTab} initialTab={subTabHint} onNavigate={handleNavigate} />
              )}

              {(activeTab === 'billing-overview' || activeTab === 'billing-invoices') && (
                <BillingView section={activeTab} initialTab={subTabHint} onNavigate={handleNavigate} />
              )}

              {(activeTab === 'organization-settings' || activeTab === 'team-members') && (
                <SettingsView
                  section={activeTab}
                  initialTab={subTabHint}
                  onNavigate={handleNavigate}
                />
              )}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <SentinelProvider>
        <SentinelShell />
      </SentinelProvider>
    </ErrorBoundary>
  );
}
