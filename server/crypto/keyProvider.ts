import type {
  CapabilityJwksResponse,
} from '../../src/sdk/sentinelClient.ts';
import {
  CapabilityKeyManager,
  type CapabilityTokenClaims,
  type CapabilityVerifyOptions,
  type CapabilityVerifyResult,
  type PublicCapabilityJwk,
} from '../capability/capabilityService.ts';

export type KeyProviderType = 'local_ed25519' | 'cloud_kms' | 'hsm';

export type AttestationReadiness =
  | 'software_only'
  | 'attestation_interface_ready'
  | 'hardware_attested';

export interface CryptographicKeyProviderStatus {
  providerType: KeyProviderType;
  configured: boolean;
  hardwareBacked: boolean;
  attestationReadiness: AttestationReadiness;
  algorithm: 'EdDSA (Ed25519)';
  issuer: string;
  activeKid: string | null;
  activeKeyCount: number;
  verifyOnlyKeyCount: number;
  revokedKeyCount: number;
  supportsKeyRotation: boolean;
  supportsKeyRevocation: boolean;
  externalKmsEndpointConfigured: boolean;
  limitationNote: string;
}

export class KeyProviderNotConfiguredError extends Error {
  readonly code: 'KMS_NOT_CONFIGURED' | 'HSM_NOT_CONFIGURED';
  readonly providerType: KeyProviderType;
  readonly httpStatus = 503;

  constructor(
    providerType: 'cloud_kms' | 'hsm',
    detail?: string
  ) {
    const code = providerType === 'cloud_kms' ? 'KMS_NOT_CONFIGURED' : 'HSM_NOT_CONFIGURED';
    super(
      detail ||
        `Cryptographic key provider "${providerType}" is selected without a configured hardware/KMS transport. Failing closed (${code}).`
    );
    this.name = 'KeyProviderNotConfiguredError';
    this.code = code;
    this.providerType = providerType;
  }
}

export type MintCapabilityClaimsInput = Omit<
  CapabilityTokenClaims,
  'ver' | 'iss' | 'sub' | 'iat' | 'nbf' | 'exp'
> & {
  iss?: string;
  nbfMs?: number;
};

/**
 * Hardware-backed trust & KMS readiness boundary.
 *
 * All capability issuance, EdDSA signing, JWKS publication, key rotation, and key revocation
 * route through this interface so local software Ed25519 keys can be swapped for Cloud KMS
 * (GCP Cloud KMS / AWS KMS) or PKCS#11 HSM signing without changing control-plane callers.
 */
export interface CryptographicKeyProvider {
  readonly providerType: KeyProviderType;
  readonly hardwareBacked: boolean;
  readonly attestationReadiness: AttestationReadiness;
  getIssuer(): string;
  getActiveKeyId(): string;
  getPublicJwks(includeRevoked?: boolean): {
    issuer: string;
    activeKid: string;
    keys: PublicCapabilityJwk[];
  };
  mintCapabilityToken(claimsInput: MintCapabilityClaimsInput): {
    token: string;
    kid: string;
    claims: CapabilityTokenClaims;
  };
  verifyCapabilityToken(
    token: string,
    opts?: CapabilityVerifyOptions
  ): Promise<CapabilityVerifyResult>;
  rotateKey(reason?: string, nowMs?: number): {
    previousKid: string;
    newKid: string;
    publicJwks: PublicCapabilityJwk[];
  };
  revokeKey(kid: string, reason?: string, nowMs?: number): {
    revoked: boolean;
    activeKid: string;
    autoRotated: boolean;
    error?: string;
  };
  getStatus(): CryptographicKeyProviderStatus;
  healthCheck(): Promise<{ ok: boolean; detail: string }>;
}

export class LocalEd25519KeyProvider implements CryptographicKeyProvider {
  readonly providerType: KeyProviderType = 'local_ed25519';
  readonly hardwareBacked = false;
  readonly attestationReadiness: AttestationReadiness = 'attestation_interface_ready';
  private readonly manager: CapabilityKeyManager;

  constructor(opts?: { manager?: CapabilityKeyManager; keyRingPath?: string | null; issuer?: string }) {
    this.manager =
      opts?.manager ??
      new CapabilityKeyManager({
        keyRingPath: opts?.keyRingPath,
        issuer: opts?.issuer,
      });
  }

  getUnderlyingManager(): CapabilityKeyManager {
    return this.manager;
  }

  getIssuer(): string {
    return this.manager.issuer;
  }

  getActiveKeyId(): string {
    return this.manager.getActiveKeyId();
  }

  getPublicJwks(includeRevoked = false): {
    issuer: string;
    activeKid: string;
    keys: PublicCapabilityJwk[];
  } {
    return this.manager.getPublicJwks(includeRevoked);
  }

  mintCapabilityToken(claimsInput: MintCapabilityClaimsInput): {
    token: string;
    kid: string;
    claims: CapabilityTokenClaims;
  } {
    return this.manager.mintCapabilityToken(claimsInput);
  }

  verifyCapabilityToken(
    token: string,
    opts?: CapabilityVerifyOptions
  ): Promise<CapabilityVerifyResult> {
    return this.manager.verifyCapabilityToken(token, opts);
  }

  rotateKey(reason = 'scheduled_rotation', nowMs = Date.now()): {
    previousKid: string;
    newKid: string;
    publicJwks: PublicCapabilityJwk[];
  } {
    return this.manager.rotateKey(reason, nowMs);
  }

  revokeKey(kid: string, reason = 'key_compromise', nowMs = Date.now()): {
    revoked: boolean;
    activeKid: string;
    autoRotated: boolean;
    error?: string;
  } {
    return this.manager.revokeKey(kid, reason, nowMs);
  }

  getStatus(): CryptographicKeyProviderStatus {
    const jwks = this.manager.getPublicJwks(true);
    const activeKeyCount = jwks.keys.filter((k) => k.status === 'active').length;
    const verifyOnlyKeyCount = jwks.keys.filter((k) => k.status === 'verify_only').length;
    const revokedKeyCount = jwks.keys.filter((k) => k.status === 'revoked').length;
    return {
      providerType: 'local_ed25519',
      configured: true,
      hardwareBacked: false,
      attestationReadiness: this.attestationReadiness,
      algorithm: 'EdDSA (Ed25519)',
      issuer: this.manager.issuer,
      activeKid: this.manager.getActiveKeyId(),
      activeKeyCount,
      verifyOnlyKeyCount,
      revokedKeyCount,
      supportsKeyRotation: true,
      supportsKeyRevocation: true,
      externalKmsEndpointConfigured: Boolean(process.env.SENTINEL_KMS_KEY_RESOURCE?.trim()),
      limitationNote:
        'Signing keys are software Ed25519 PKCS#8 keys managed in process memory / local key ring. Hardware root-of-trust attestation requires configuring Cloud KMS or PKCS#11 HSM backing.',
    };
  }

  async healthCheck(): Promise<{ ok: boolean; detail: string }> {
    const activeKid = this.manager.getActiveKeyId();
    if (!activeKid) {
      return { ok: false, detail: 'Local Ed25519 key provider has no active signing key.' };
    }
    return {
      ok: true,
      detail: `Software Ed25519 key provider active (kid=${activeKid}, hardwareBacked=false).`,
    };
  }
}

/**
 * Explicit fail-closed adapter contract for external Cloud KMS or HSM providers.
 * Refuses to mint tokens or rotate keys with software fallbacks when selected without
 * real remote KMS/HSM transport configuration.
 */
export class UnconfiguredExternalKeyProvider implements CryptographicKeyProvider {
  readonly providerType: 'cloud_kms' | 'hsm';
  readonly hardwareBacked = false;
  readonly attestationReadiness: AttestationReadiness = 'attestation_interface_ready';
  private readonly issuer: string;

  constructor(providerType: 'cloud_kms' | 'hsm', issuer = 'sentinel-control-plane') {
    this.providerType = providerType;
    this.issuer = issuer;
  }

  getIssuer(): string {
    return this.issuer;
  }

  getActiveKeyId(): string {
    return '';
  }

  getPublicJwks(_includeRevoked?: boolean): { issuer: string; activeKid: string; keys: PublicCapabilityJwk[] } {
    return { issuer: this.issuer, activeKid: '', keys: [] };
  }

  mintCapabilityToken(_claimsInput?: MintCapabilityClaimsInput): never {
    throw new KeyProviderNotConfiguredError(this.providerType);
  }

  async verifyCapabilityToken(
    _token?: string,
    _opts?: CapabilityVerifyOptions
  ): Promise<CapabilityVerifyResult> {
    return {
      ok: false,
      status: 401,
      code: this.providerType === 'cloud_kms' ? 'KMS_NOT_CONFIGURED' : 'HSM_NOT_CONFIGURED',
      error: `External ${this.providerType} provider is not configured; cannot verify tokens.`,
    };
  }

  rotateKey(_reason?: string, _nowMs?: number): never {
    throw new KeyProviderNotConfiguredError(this.providerType);
  }

  revokeKey(_kid?: string, _reason?: string, _nowMs?: number): never {
    throw new KeyProviderNotConfiguredError(this.providerType);
  }

  getStatus(): CryptographicKeyProviderStatus {
    return {
      providerType: this.providerType,
      configured: false,
      hardwareBacked: false,
      attestationReadiness: 'attestation_interface_ready',
      algorithm: 'EdDSA (Ed25519)',
      issuer: this.issuer,
      activeKid: null,
      activeKeyCount: 0,
      verifyOnlyKeyCount: 0,
      revokedKeyCount: 0,
      supportsKeyRotation: true,
      supportsKeyRevocation: true,
      externalKmsEndpointConfigured: Boolean(process.env.SENTINEL_KMS_KEY_RESOURCE?.trim()),
      limitationNote: `${this.providerType} mode selected without a connected hardware/KMS client. Fails closed on signing, rotation, and verification.`,
    };
  }

  async healthCheck(): Promise<{ ok: boolean; detail: string }> {
    return {
      ok: false,
      detail: `${this.providerType} selected without configured credentials/client (failing closed).`,
    };
  }
}

export function createKeyProviderFromEnv(opts?: {
  mode?: KeyProviderType;
  keyRingPath?: string | null;
  issuer?: string;
}): CryptographicKeyProvider {
  const rawMode = (opts?.mode ?? process.env.SENTINEL_KEY_PROVIDER_MODE ?? 'local_ed25519')
    .trim()
    .toLowerCase();
  const issuer = opts?.issuer?.trim() || process.env.SENTINEL_ISSUER?.trim() || 'sentinel-control-plane';

  if (rawMode === 'cloud_kms' || rawMode === 'hsm') {
    return new UnconfiguredExternalKeyProvider(rawMode, issuer);
  }
  return new LocalEd25519KeyProvider({
    keyRingPath: opts?.keyRingPath,
    issuer,
  });
}

export type { CapabilityJwksResponse };
