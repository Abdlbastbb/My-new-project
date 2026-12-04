import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  LocalEd25519KeyProvider,
  UnconfiguredExternalKeyProvider,
  KeyProviderNotConfiguredError,
  createKeyProviderFromEnv,
} from './keyProvider.ts';
import { LocalAuditAnchorProvider } from '../infrastructure/localAdapters.ts';
import {
  AtomicFileCapabilityConsumptionStore,
  FailClosedCapabilityConsumptionStore,
} from '../capability/consumptionStore.ts';
import { DEFAULT_CAPABILITY_AUDIENCE } from '../capability/capabilityService.ts';

test('LocalEd25519KeyProvider signs, rotates, revokes, and reports honest non-hardware status', async () => {
  const provider = new LocalEd25519KeyProvider({ keyRingPath: null });
  const initialStatus = provider.getStatus();
  assert.equal(initialStatus.providerType, 'local_ed25519');
  assert.equal(initialStatus.configured, true);
  assert.equal(initialStatus.hardwareBacked, false);
  assert.equal(initialStatus.attestationReadiness, 'attestation_interface_ready');
  assert.ok(initialStatus.activeKid?.startsWith('capk_'));

  const now = Date.now();
  const minted = await provider.mintCapabilityToken({
    jti: 'cap_unit_local_1',
    aud: DEFAULT_CAPABILITY_AUDIENCE,
    execId: 'exec_unit_1',
    orgId: 'org_demo_sentinel',
    agentId: 'agt_fin_reconciler',
    actionCategory: 'data_read',
    toolName: 'ledger.read',
    targetResource: 'ledger/main',
    operationParamsDigest: 'a'.repeat(64),
    requestDigest: 'b'.repeat(64),
    policyContext: {
      matchedPolicyId: 'pol_1',
      policyVersion: 1,
      decision: 'allowed',
      riskLevel: 'LOW',
    },
    policyVersion: 1,
    receipt: 'rcp_unit_1',
    issuedAtMs: now,
    expiresAtMs: now + 60_000,
  });
  assert.ok(minted.token.split('.').length === 3);
  assert.equal(minted.kid, initialStatus.activeKid);
  assert.equal(minted.claims.jti, 'cap_unit_local_1');

  const verified = await provider.verifyCapabilityToken(minted.token, {
    expectedAudience: DEFAULT_CAPABILITY_AUDIENCE,
    nowMs: now + 1000,
  });
  assert.equal(verified.ok, true);

  const rotated = provider.rotateKey('unit_test_rotation');
  assert.notEqual(rotated.newKid, rotated.previousKid);

  // Previous key remains verify_only until revoked
  const verifiedAfterRotate = await provider.verifyCapabilityToken(minted.token, {
    expectedAudience: DEFAULT_CAPABILITY_AUDIENCE,
    nowMs: now + 1500,
  });
  assert.equal(verifiedAfterRotate.ok, true);

  // Revoking previous key rejects old token
  const revRes = provider.revokeKey(rotated.previousKid, 'unit_test_revoke');
  assert.equal(revRes.revoked, true);
  const verifiedAfterRevoke = await provider.verifyCapabilityToken(minted.token, {
    expectedAudience: DEFAULT_CAPABILITY_AUDIENCE,
    nowMs: now + 2000,
  });
  assert.equal(verifiedAfterRevoke.ok, false);
  assert.equal(verifiedAfterRevoke.code, 'CAPABILITY_KEY_REVOKED');
});

test('UnconfiguredExternalKeyProvider strictly fails closed for cloud_kms and hsm with no software fallback', async () => {
  for (const mode of ['cloud_kms', 'hsm'] as const) {
    const provider = new UnconfiguredExternalKeyProvider(mode);
    const status = provider.getStatus();
    assert.equal(status.providerType, mode);
    assert.equal(status.configured, false);
    assert.equal(status.hardwareBacked, false);
    assert.equal(status.attestationReadiness, 'attestation_interface_ready');
    assert.equal(status.activeKid, null);

    const health = await provider.healthCheck();
    assert.equal(health.ok, false);

    assert.throws(
      () =>
        provider.mintCapabilityToken({
          jti: 'cap_fail_closed',
          aud: DEFAULT_CAPABILITY_AUDIENCE,
          execId: 'exec_fail_closed',
          orgId: 'org_demo_sentinel',
          agentId: 'agt_1',
          actionCategory: 'data_read',
          toolName: 'tool',
          targetResource: 'res',
          operationParamsDigest: 'a'.repeat(64),
          requestDigest: 'b'.repeat(64),
          policyContext: { matchedPolicyId: null, policyVersion: 1, decision: 'allowed', riskLevel: 'LOW' },
          policyVersion: 1,
          receipt: 'rcp_1',
          issuedAtMs: Date.now(),
          expiresAtMs: Date.now() + 60_000,
        }),
      (err: unknown) =>
        err instanceof KeyProviderNotConfiguredError &&
        err.httpStatus === 503 &&
        err.code === (mode === 'cloud_kms' ? 'KMS_NOT_CONFIGURED' : 'HSM_NOT_CONFIGURED')
    );

    const prevMode = process.env.SENTINEL_KEY_PROVIDER_MODE;
    process.env.SENTINEL_KEY_PROVIDER_MODE = mode;
    try {
      const fromEnv = createKeyProviderFromEnv({ keyRingPath: null });
      assert.equal(fromEnv.providerType, mode);
      assert.equal(fromEnv.getStatus().configured, false);
    } finally {
      if (prevMode === undefined) delete process.env.SENTINEL_KEY_PROVIDER_MODE;
      else process.env.SENTINEL_KEY_PROVIDER_MODE = prevMode;
    }
  }
});

test('LocalAuditAnchorProvider verifies valid receipts and rejects headHash/MAC tampering', () => {
  const anchor = new LocalAuditAnchorProvider(() => Buffer.from('unit-test-anchor-secret-key-32bytes', 'utf8'));
  const status = anchor.getStatus();
  assert.equal(status.anchorType, 'local_hmac_hash_chain');
  assert.equal(status.immutableWormBacked, false);
  assert.equal(status.externalWormConfigured, false);

  const headHash = 'c'.repeat(64);
  const receipt = anchor.generateReceipt({
    orgId: 'org_demo_sentinel',
    executionId: 'exec_anchor_1',
    headHash,
    chainLength: 4,
    requestDigest: 'd'.repeat(64),
    resultDigest: 'e'.repeat(64),
    capabilityJti: 'cap_anchor_1',
  });
  assert.equal(receipt.immutableWormBacked, false);
  assert.equal(receipt.guaranteeScope, 'single_node_local');

  const ok = anchor.verifyReceipt(receipt, {
    orgId: 'org_demo_sentinel',
    executionId: 'exec_anchor_1',
    headHash,
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.digestValid, true);
  assert.equal(ok.macValid, true);
  assert.equal(ok.headHashMatches, true);

  const tamperedHead = anchor.verifyReceipt(receipt, {
    orgId: 'org_demo_sentinel',
    executionId: 'exec_anchor_1',
    headHash: 'f'.repeat(64),
  });
  assert.equal(tamperedHead.valid, false);
  assert.equal(tamperedHead.headHashMatches, false);

  const tamperedMac = anchor.verifyReceipt(
    { ...receipt, anchorMac: '0'.repeat(64) },
    {
      orgId: 'org_demo_sentinel',
      executionId: 'exec_anchor_1',
      headHash,
    }
  );
  assert.equal(tamperedMac.valid, false);
  assert.equal(tamperedMac.macValid, false);
});

test('AtomicFileCapabilityConsumptionStore supports idempotent JTI revocation and FailClosed store rejects with 503', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-rev-unit-'));
  try {
    const store = new AtomicFileCapabilityConsumptionStore(tmpDir);
    const rev1 = await store.revokeCapability({
      jti: 'cap_rev_1',
      orgId: 'org_demo',
      execId: 'exec_1',
      agentId: 'agt_1',
      reason: 'Compromised session',
      revokedBy: 'secops@demo.io',
    });
    assert.equal(rev1.ok, true);
    if (rev1.ok) {
      assert.equal(rev1.alreadyRevoked, false);
      assert.equal(rev1.record.jti, 'cap_rev_1');
    }

    const rev2 = await store.revokeCapability({
      jti: 'cap_rev_1',
      orgId: 'org_demo',
      reason: 'Duplicate call',
      revokedBy: 'secops@demo.io',
    });
    assert.equal(rev2.ok, true);
    if (rev2.ok) {
      assert.equal(rev2.alreadyRevoked, true);
      assert.equal(rev2.record.reason, 'Compromised session');
    }

    const lookup = await store.isCapabilityRevoked('org_demo', 'cap_rev_1');
    assert.equal(lookup.ok, true);
    if (lookup.ok) {
      assert.equal(lookup.revoked, true);
      assert.equal(lookup.record?.execId, 'exec_1');
    }

    const notRevoked = await store.isCapabilityRevoked('org_demo', 'cap_clean_2');
    assert.equal(notRevoked.ok, true);
    if (notRevoked.ok) assert.equal(notRevoked.revoked, false);

    const list = await store.listRevokedCapabilities('org_demo');
    assert.equal(list.length, 1);
    assert.equal(list[0].jti, 'cap_rev_1');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const failStore = new FailClosedCapabilityConsumptionStore('Simulated disk failure');
  const failRevoke = await failStore.revokeCapability({
    jti: 'cap_x',
    orgId: 'org_demo',
    reason: 'fail_closed_check',
    revokedBy: 'secops@demo.io',
  });
  assert.equal(failRevoke.ok, false);
  if (!failRevoke.ok) assert.equal(failRevoke.status, 503);

  const failCheck = await failStore.isCapabilityRevoked('org_demo', 'cap_x');
  assert.equal(failCheck.ok, false);
  if (!failCheck.ok) assert.equal(failCheck.status, 503);
});
