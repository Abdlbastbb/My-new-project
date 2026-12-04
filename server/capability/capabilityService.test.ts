import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { CapabilityKeyManager, DEFAULT_CAPABILITY_AUDIENCE } from './capabilityService';

function withEnvKey(val: string | undefined, fn: () => void): void {
  const prev = process.env.SENTINEL_CAPABILITY_ED25519_PRIVATE_KEY;
  const prevKid = process.env.SENTINEL_CAPABILITY_KEY_ID;
  if (val === undefined) {
    delete process.env.SENTINEL_CAPABILITY_ED25519_PRIVATE_KEY;
  } else {
    process.env.SENTINEL_CAPABILITY_ED25519_PRIVATE_KEY = val;
  }
  delete process.env.SENTINEL_CAPABILITY_KEY_ID;
  try {
    fn();
  } finally {
    if (prev === undefined) delete process.env.SENTINEL_CAPABILITY_ED25519_PRIVATE_KEY;
    else process.env.SENTINEL_CAPABILITY_ED25519_PRIVATE_KEY = prev;
    if (prevKid === undefined) delete process.env.SENTINEL_CAPABILITY_KEY_ID;
    else process.env.SENTINEL_CAPABILITY_KEY_ID = prevKid;
  }
}

test('CapabilityKeyManager ignores empty quotes, placeholders, and malformed env keys without crashing', async () => {
  for (const candidate of ['""', "''", 'MY_SENTINEL_CAPABILITY_ED25519_PRIVATE_KEY', 'not-a-valid-key']) {
    let manager!: CapabilityKeyManager;
    withEnvKey(candidate, () => {
      manager = new CapabilityKeyManager({ keyRingPath: null });
    });
    assert.ok(manager.getActiveKeyId().startsWith('capk_'));
    const now = Date.now();
    const { token } = manager.mintCapabilityToken({
      jti: `jti_test_${now}`,
      aud: DEFAULT_CAPABILITY_AUDIENCE,
      execId: 'exec_test_1',
      orgId: 'org_sentinel_demo',
      agentId: 'agt_fin_reconciler',
      actionCategory: 'financial_tx',
      toolName: 'wire_transfer',
      targetResource: 'acc_vendor_88',
      operationParamsDigest: 'digest_1',
      requestDigest: 'req_1',
      policyContext: {
        matchedPolicyId: 'pol_1',
        policyVersion: 1,
        decision: 'allowed',
        riskLevel: 'MEDIUM',
      },
      policyVersion: 1,
      receipt: 'rcpt_1',
      issuedAtMs: now,
      expiresAtMs: now + 60_000,
    });
    const verified = await manager.verifyCapabilityToken(token, {
      expectedAudience: DEFAULT_CAPABILITY_AUDIENCE,
      nowMs: now + 1000,
    });
    assert.equal(verified.ok, true);
  }
});

test('CapabilityKeyManager supports base64-encoded Ed25519 PKCS8 PEM env keys', async () => {
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const b64 = Buffer.from(pem, 'utf8').toString('base64');

  let manager!: CapabilityKeyManager;
  withEnvKey(b64, () => {
    manager = new CapabilityKeyManager({ keyRingPath: null });
  });
  assert.ok(manager.getActiveKeyId().startsWith('capk_env_'));
});
