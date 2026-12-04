import { useRef, useState } from 'react';
import { LogOut, Menu, Shield, X } from 'lucide-react';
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
import { SettingsView } from './components/SettingsView';
import {
  ALL_NAV_ENTRIES,
  NAV_GROUPS,
  resolveNavRoute,
  type CanonicalNavId,
  type NavSectionId,
} from './lib/navigation';
import { SentinelProvider, useSentinel } from './lib/sentinelStore';

function resolveInitialNavFromUrl(): { tab: CanonicalNavId; subTab?: string } {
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
  return { tab: 'executive-dashboard', subTab: undefined };
}

function SentinelShell() {
  const { mode, user, userRole, workspace, loadingData, logout } = useSentinel();
  const [initialNav] = useState(resolveInitialNavFromUrl);
  const [activeTab, setActiveTab] = useState<CanonicalNavId>(initialNav.tab);
  const [subTabHint, setSubTabHint] = useState<string | undefined>(initialNav.subTab);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const mainRef = useRef<HTMLElement | null>(null);

  if (mode === 'loading') {
    return (
      <div className="min-h-screen bg-[#070B14] flex items-center justify-center text-xs text-slate-400">
        Initializing SENTINEL control plane...
      </div>
    );
  }

  if (mode === 'unauthenticated' || !workspace) {
    return <AuthGate />;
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
    <div className="min-h-screen lg:h-screen lg:overflow-hidden bg-[#070B14] text-slate-100 flex">
      {/* Mobile Nav Overlay */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/70 lg:hidden"
          onClick={() => setMobileNavOpen(false)}
        />
      )}

      {/* Enterprise 9-Domain Navigation Rail */}
      <aside
        aria-label="Primary navigation"
        className={`fixed lg:static inset-y-0 left-0 z-50 w-64 shrink-0 lg:h-screen bg-[#0A0F1D] border-r border-slate-800/80 flex flex-col justify-between transition-transform duration-200 ${
          mobileNavOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        <div className="flex flex-col min-h-0 flex-1">
          <div className="px-5 h-14 border-b border-slate-800/80 flex items-center justify-between shrink-0">
            <div className="flex items-center gap-2.5">
              <div className="w-7 h-7 rounded-md bg-blue-600/20 border border-blue-500/40 flex items-center justify-center">
                <Shield className="w-4 h-4 text-blue-400" />
              </div>
              <span className="font-display font-bold tracking-tight text-sm text-slate-100">
                SENTINEL
              </span>
            </div>
            <button
              type="button"
              onClick={() => setMobileNavOpen(false)}
              aria-label="Close navigation menu"
              className="lg:hidden p-1 text-slate-400 hover:text-white rounded"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="px-5 py-3 border-b border-slate-800/60 shrink-0">
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="text-slate-500">Workspace</span>
              <span className="font-mono text-cyan-300">{workspace.organization.plan}</span>
            </div>
            <p className="text-xs font-medium text-slate-200 truncate mt-0.5">
              {workspace.organization.name}
            </p>
          </div>

          <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-3.5">
            {NAV_GROUPS.map((group) => (
              <div key={group.group} className="space-y-1">
                <p className="px-3 text-[10px] font-mono font-semibold tracking-wider text-slate-500 uppercase">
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
                      item.id === 'security-alerts' ? 'text-red-400' : 'text-blue-300';
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handleNavigate(item.id)}
                        aria-current={active ? 'page' : undefined}
                        className={`w-full flex items-center justify-between gap-2 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                          active
                            ? 'bg-blue-600/15 text-blue-300 border border-blue-500/30'
                            : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/45 border border-transparent'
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

        <div className="p-4 border-t border-slate-800/80 space-y-2.5 shrink-0">
          <div className="text-xs min-w-0">
            <div className="flex items-center justify-between gap-2">
              <p className="font-medium text-slate-200 truncate">
                {mode === 'demo' ? 'Demo Security Admin' : user?.displayName || 'Administrator'}
              </p>
              <span className="font-mono text-[10px] uppercase text-slate-400">{userRole}</span>
            </div>
            <p className="text-[11px] text-slate-500 truncate">
              {mode === 'demo' ? 'secops@northstar-demo.io' : user?.email || ''}
            </p>
          </div>
          <button
            type="button"
            onClick={logout}
            className="w-full inline-flex items-center justify-center gap-2 px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white bg-slate-800/70 hover:bg-slate-800 rounded-md transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>{mode === 'demo' ? 'Exit Demo Mode' : 'Sign Out'}</span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col lg:h-screen lg:overflow-hidden">
        {/* 3-Zone Top Header */}
        <header className="h-14 border-b border-slate-800/80 bg-[#070B14]/95 px-4 lg:px-8 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden shrink-0 p-1.5 text-slate-300 hover:text-white bg-[#0D1322] border border-slate-800 rounded-md"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[11px] text-slate-500 leading-none">
                <span className="hidden sm:inline">{activeNavMeta.group}</span>
                <span className="hidden sm:inline" aria-hidden="true">
                  /
                </span>
                <span className="text-slate-300 font-medium truncate sm:hidden">
                  {activeNavMeta.group}
                </span>
              </div>
              <h1 className="font-display text-sm lg:text-base font-semibold text-slate-100 truncate mt-0.5">
                {activeNavMeta.label}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {mode === 'demo' && (
              <span className="text-xs font-mono text-amber-300 whitespace-nowrap">
                <span className="sm:hidden">Sandbox</span>
                <span className="hidden sm:inline">Local Sandbox</span>
              </span>
            )}
            {activeTab !== 'approval-queue' && (pendingApprovals > 0 || readyToExecute > 0) && (
              <button
                type="button"
                onClick={() => handleNavigate('approval-queue', pendingApprovals > 0 ? 'queue' : 'ready')}
                className="hidden sm:inline-flex px-3.5 py-1.5 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-md transition-colors whitespace-nowrap"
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
            <div className="space-y-4">
              <div className="h-24 bg-[#0D1322] border border-slate-800 rounded-lg animate-pulse" />
              <div className="h-64 bg-[#0D1322] border border-slate-800 rounded-lg animate-pulse" />
            </div>
          ) : (
            <div className="max-w-[1440px] mx-auto">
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
