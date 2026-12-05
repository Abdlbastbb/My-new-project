import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyAppRoute,
  deriveDefaultOrgSlug,
  extractFirebaseErrorCode,
  mapFirebaseAuthError,
  resolvePostAuthDestination,
  resolveTargetOrgId,
} from './authUtils.ts';

test('classifyAppRoute classifies public, auth, protected dashboard, and unknown paths accurately', () => {
  assert.equal(classifyAppRoute('/').kind, 'public_root');
  assert.equal(classifyAppRoute('/index.html').kind, 'public_root');
  assert.equal(classifyAppRoute('/login').kind, 'auth_login');
  assert.equal(classifyAppRoute('/signup').kind, 'auth_signup');
  assert.equal(classifyAppRoute('/onboarding').kind, 'auth_onboarding');

  const dash = classifyAppRoute('/dashboard');
  assert.equal(dash.kind, 'dashboard');
  assert.equal(dash.navId, 'executive-dashboard');

  const agents = classifyAppRoute('/agents/');
  assert.equal(agents.kind, 'dashboard');
  assert.equal(agents.navId, 'agent-registry');
  assert.equal(agents.pathname, '/agents');

  assert.equal(classifyAppRoute('/nonexistent-control-plane-route').kind, 'not_found');
});

test('resolvePostAuthDestination navigates to /dashboard or preserves valid protected routes', () => {
  assert.equal(resolvePostAuthDestination('/'), '/dashboard');
  assert.equal(resolvePostAuthDestination('/login'), '/dashboard');
  assert.equal(resolvePostAuthDestination('/signup'), '/dashboard');
  assert.equal(resolvePostAuthDestination('/billing'), '/billing');
  assert.equal(resolvePostAuthDestination('/security/'), '/security');
});

test('resolveTargetOrgId preserves valid existing org IDs or derives deterministic fallback', () => {
  assert.equal(resolveTargetOrgId('uid1234567890abcdefghij', 'org_custom_01'), 'org_custom_01');
  assert.equal(resolveTargetOrgId('uid1234567890abcdefghij', ''), 'org_uid1234567890abcde');
  assert.equal(resolveTargetOrgId('abc', undefined), 'org_abc');
});

test('deriveDefaultOrgSlug matches strict lowercase alphanumeric-hyphen rules', () => {
  const slug = deriveDefaultOrgSlug('AbCd1234EfGh', 'Northstar AI Security Ops!');
  assert.match(slug, /^[a-z0-9-]+$/);
  assert.ok(slug.startsWith('northstar-ai-security-ops-'));
  const fallbackSlug = deriveDefaultOrgSlug('AbCd1234', '');
  assert.match(fallbackSlug, /^[a-z0-9-]+$/);
});

test('mapFirebaseAuthError surfaces actionable messages including unauthorized hostname', () => {
  const unauthMsg = mapFirebaseAuthError(
    { code: 'auth/unauthorized-domain', message: 'Firebase: Error (auth/unauthorized-domain).' },
    'ais-dev-example.run.app'
  );
  assert.ok(unauthMsg.includes('ais-dev-example.run.app'));
  assert.ok(unauthMsg.includes('Authorized domains'));

  assert.equal(extractFirebaseErrorCode(new Error('Firebase: Error (auth/popup-blocked).')), 'auth/popup-blocked');
  assert.ok(mapFirebaseAuthError({ code: 'auth/popup-blocked' }).includes('popup'));
  assert.ok(mapFirebaseAuthError({ code: 'auth/invalid-credential' }).includes('Invalid email or password'));
  assert.ok(mapFirebaseAuthError(new Error('Client failure: the client is offline')).includes('offline'));
});
