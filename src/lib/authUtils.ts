import type { CanonicalNavId } from './navigation';

export type AppRouteKind =
  | 'public_root'
  | 'auth_login'
  | 'auth_signup'
  | 'auth_onboarding'
  | 'checkout'
  | 'dashboard'
  | 'not_found';

export interface ParsedAppRoute {
  kind: AppRouteKind;
  pathname: string;
  navId?: CanonicalNavId;
}

const PROTECTED_PATH_MAP: Record<string, CanonicalNavId> = {
  '/dashboard': 'executive-dashboard',
  '/overview': 'executive-dashboard',
  '/health': 'system-health',
  '/agents': 'agent-registry',
  '/policies': 'permission-policies',
  '/approvals': 'approval-queue',
  '/executions': 'execution-history',
  '/enforcement': 'resource-enforcement',
  '/activity': 'activity-monitor',
  '/security': 'security-alerts',
  '/intelligence': 'risk-intelligence',
  '/emergency': 'emergency-controls',
  '/audit': 'audit-explorer',
  '/analytics': 'usage-analytics',
  '/docs': 'developer-docs',
  '/integrations': 'api-credentials',
  '/billing': 'billing-overview',
  '/invoices': 'billing-invoices',
  '/settings': 'organization-settings',
  '/team': 'team-members',
};

export function normalizePathname(pathname: string): string {
  if (!pathname || pathname === '/') return '/';
  const trimmed = pathname.replace(/\/+$/, '');
  return trimmed.length === 0 ? '/' : trimmed;
}

export function classifyAppRoute(pathname: string): ParsedAppRoute {
  const norm = normalizePathname(pathname);
  if (norm === '/' || norm === '/index.html') {
    return { kind: 'public_root', pathname: norm };
  }
  if (norm === '/login' || norm === '/signin') {
    return { kind: 'auth_login', pathname: norm };
  }
  if (norm === '/signup' || norm === '/register') {
    return { kind: 'auth_signup', pathname: norm };
  }
  if (norm === '/onboarding') {
    return { kind: 'auth_onboarding', pathname: norm };
  }
  if (norm === '/checkout') {
    return { kind: 'checkout', pathname: norm };
  }
  const mappedNav = PROTECTED_PATH_MAP[norm];
  if (mappedNav) {
    return { kind: 'dashboard', pathname: norm, navId: mappedNav };
  }
  return { kind: 'not_found', pathname: norm };
}

export function resolvePostAuthDestination(currentPathname: string): string {
  const parsed = classifyAppRoute(currentPathname);
  if (parsed.kind === 'dashboard' || parsed.kind === 'checkout') {
    return parsed.pathname;
  }
  return '/dashboard';
}

export function resolveTargetOrgId(uid: string, existingDefaultOrgId?: unknown): string {
  if (
    typeof existingDefaultOrgId === 'string' &&
    /^[a-zA-Z0-9_-]{1,128}$/.test(existingDefaultOrgId.trim())
  ) {
    return existingDefaultOrgId.trim();
  }
  const sanitizedUid = uid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 18) || 'workspace';
  return `org_${sanitizedUid}`;
}

export function deriveDefaultOrgSlug(uid: string, workspaceName?: string): string {
  const baseFromName = (workspaceName || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  const suffix = uid.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || '0000';
  const combined = baseFromName.length >= 2 ? `${baseFromName}-${suffix}` : `org-${suffix}`;
  return combined.slice(0, 64);
}

export function extractFirebaseErrorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string') {
    return (error as { code: string }).code;
  }
  if (error instanceof Error) {
    const match = error.message.match(/\((auth\/[a-z0-9-]+|firestore\/[a-z0-9-]+)\)/i);
    if (match?.[1]) return match[1].toLowerCase();
  }
  return '';
}

export function mapFirebaseAuthError(error: unknown, hostname = ''): string {
  const code = extractFirebaseErrorCode(error);
  const cleanHost = hostname.trim();

  switch (code) {
    case 'auth/unauthorized-domain':
      return cleanHost
        ? `Google Sign-In is blocked for host "${cleanHost}". Add "${cleanHost}" in Firebase Console -> Authentication -> Settings -> Authorized domains.`
        : 'This domain is not authorized for Firebase Authentication. Add the host in Firebase Console -> Authentication -> Settings -> Authorized domains.';
    case 'auth/popup-blocked':
      return 'Your browser blocked the authentication popup window. Redirecting via full-page Google Sign-In or allow popups for this site.';
    case 'auth/popup-closed-by-user':
      return 'Google Sign-In was closed before completion. Select an account to finish signing in.';
    case 'auth/cancelled-popup-request':
      return 'Another sign-in popup was already active. Please wait a moment and try again.';
    case 'auth/operation-not-allowed':
      return 'This sign-in provider is not enabled in Firebase Authentication Console for the configured project.';
    case 'auth/account-exists-with-different-credential':
      return 'An account with this email already exists under a different sign-in method. Sign in with the original provider.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Switch to Sign In instead.';
    case 'auth/invalid-email':
      return 'Enter a valid email address.';
    case 'auth/weak-password':
      return 'Password must be at least 6 characters long.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Invalid email or password.';
    case 'auth/user-disabled':
      return 'This account has been disabled by an administrator.';
    case 'auth/too-many-requests':
      return 'Too many authentication attempts. Wait briefly and try again.';
    case 'auth/network-request-failed':
      return 'Network request to Firebase Authentication failed. Check internet connectivity and retry.';
    default: {
      if (error instanceof Error && error.message) {
        if (error.message.includes('the client is offline')) {
          return 'Signed in, but Cloud Firestore could not be reached (client offline). Check network connectivity and retry.';
        }
        if (error.message.includes('Missing or insufficient permissions')) {
          return 'Cloud Firestore rejected workspace initialization due to security rules permissions. Verify deployed firestore.rules and verified email status.';
        }
        return error.message;
      }
      return 'Authentication failed. Please try again.';
    }
  }
}
