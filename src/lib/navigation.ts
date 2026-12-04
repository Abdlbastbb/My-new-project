export type NavSectionId =
  | 'executive-dashboard'
  | 'system-health'
  | 'security-summary'
  | 'agent-registry'
  | 'agent-details'
  | 'activity-monitor'
  | 'execution-history'
  | 'resource-enforcement'
  | 'security-alerts'
  | 'risk-intelligence'
  | 'permission-policies'
  | 'emergency-controls'
  | 'approval-queue'
  | 'approval-history'
  | 'organization-policies'
  | 'access-management'
  | 'usage-analytics'
  | 'cost-intelligence'
  | 'agent-performance'
  | 'operational-reports'
  | 'audit-explorer'
  | 'security-reports'
  | 'csv-export'
  | 'pdf-export'
  | 'api-credentials'
  | 'webhook-management'
  | 'integration-catalog'
  | 'developer-docs'
  | 'billing-overview'
  | 'billing-invoices'
  | 'organization-settings'
  | 'team-members'
  | 'roles-permissions'
  | 'billing'
  | 'account-settings';

export type CanonicalNavId =
  | 'executive-dashboard'
  | 'system-health'
  | 'agent-registry'
  | 'agent-details'
  | 'security-alerts'
  | 'risk-intelligence'
  | 'emergency-controls'
  | 'permission-policies'
  | 'approval-queue'
  | 'execution-history'
  | 'resource-enforcement'
  | 'activity-monitor'
  | 'audit-explorer'
  | 'usage-analytics'
  | 'developer-docs'
  | 'api-credentials'
  | 'billing-overview'
  | 'billing-invoices'
  | 'organization-settings'
  | 'team-members';

export interface NavEntry {
  id: CanonicalNavId;
  label: string;
  group: string;
}

export interface NavGroup {
  group: string;
  items: NavEntry[];
}

export const NAV_GROUPS: NavGroup[] = [
  {
    group: 'COMMAND CENTER',
    items: [
      { id: 'executive-dashboard', label: 'Command Overview', group: 'COMMAND CENTER' },
      { id: 'system-health', label: 'System Health', group: 'COMMAND CENTER' },
    ],
  },
  {
    group: 'AGENT MANAGEMENT',
    items: [
      { id: 'agent-registry', label: 'Agent Fleet', group: 'AGENT MANAGEMENT' },
      { id: 'agent-details', label: 'Agent Profile', group: 'AGENT MANAGEMENT' },
    ],
  },
  {
    group: 'SECURITY OPERATIONS',
    items: [
      { id: 'security-alerts', label: 'Security Alerts', group: 'SECURITY OPERATIONS' },
      { id: 'risk-intelligence', label: 'Risk Intelligence', group: 'SECURITY OPERATIONS' },
      { id: 'emergency-controls', label: 'Emergency Controls', group: 'SECURITY OPERATIONS' },
    ],
  },
  {
    group: 'POLICIES & GOVERNANCE',
    items: [
      { id: 'permission-policies', label: 'Policies & Simulator', group: 'POLICIES & GOVERNANCE' },
      { id: 'approval-queue', label: 'Approval Workflows', group: 'POLICIES & GOVERNANCE' },
    ],
  },
  {
    group: 'EXECUTION CONTROL',
    items: [
      { id: 'execution-history', label: 'Protected Executions', group: 'EXECUTION CONTROL' },
      { id: 'resource-enforcement', label: 'Resource Enforcement', group: 'EXECUTION CONTROL' },
      { id: 'activity-monitor', label: 'Live Event Gateway', group: 'EXECUTION CONTROL' },
    ],
  },
  {
    group: 'AUDIT & INTELLIGENCE',
    items: [
      { id: 'audit-explorer', label: 'Audit & Compliance', group: 'AUDIT & INTELLIGENCE' },
      { id: 'usage-analytics', label: 'Usage & Cost Analytics', group: 'AUDIT & INTELLIGENCE' },
    ],
  },
  {
    group: 'DEVELOPER PLATFORM',
    items: [
      { id: 'developer-docs', label: 'Onboarding & SDK Docs', group: 'DEVELOPER PLATFORM' },
      { id: 'api-credentials', label: 'Credentials & Catalog', group: 'DEVELOPER PLATFORM' },
    ],
  },
  {
    group: 'BILLING & SUBSCRIPTION',
    items: [
      { id: 'billing-overview', label: 'Subscription & Plans', group: 'BILLING & SUBSCRIPTION' },
      { id: 'billing-invoices', label: 'Invoices & Payment Methods', group: 'BILLING & SUBSCRIPTION' },
    ],
  },
  {
    group: 'ORGANIZATION SETTINGS',
    items: [
      { id: 'organization-settings', label: 'Organization & Privacy', group: 'ORGANIZATION SETTINGS' },
      { id: 'team-members', label: 'Team & RBAC', group: 'ORGANIZATION SETTINGS' },
    ],
  },
];

export const ALL_NAV_ENTRIES: NavEntry[] = NAV_GROUPS.flatMap((g) => g.items);

export function resolveNavRoute(target: NavSectionId): {
  canonical: CanonicalNavId;
  subTab?: string;
} {
  switch (target) {
    case 'security-summary':
      return { canonical: 'executive-dashboard', subTab: 'posture' };
    case 'approval-history':
      return { canonical: 'approval-queue', subTab: 'history' };
    case 'organization-policies':
      return { canonical: 'permission-policies', subTab: 'guardrails' };
    case 'access-management':
    case 'roles-permissions':
      return { canonical: 'team-members', subTab: 'rbac' };
    case 'billing':
      return { canonical: 'billing-overview', subTab: 'plans' };
    case 'cost-intelligence':
      return { canonical: 'usage-analytics', subTab: 'cost' };
    case 'agent-performance':
      return { canonical: 'usage-analytics', subTab: 'performance' };
    case 'operational-reports':
    case 'security-reports':
    case 'csv-export':
    case 'pdf-export':
      return { canonical: 'audit-explorer', subTab: 'reports' };
    case 'webhook-management':
      return { canonical: 'api-credentials', subTab: 'webhooks' };
    case 'integration-catalog':
      return { canonical: 'api-credentials', subTab: 'catalog' };
    case 'account-settings':
      return { canonical: 'organization-settings', subTab: 'session' };
    default:
      return { canonical: target };
  }
}
