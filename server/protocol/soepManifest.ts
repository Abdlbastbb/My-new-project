import type { CapabilityStoreMetadata } from '../capability/consumptionStore.ts';
import type { CryptographicKeyProviderStatus } from '../crypto/keyProvider.ts';

export const SOEP_PROTOCOL_NAME = 'SENTINEL Open Enforcement Protocol';
export const SOEP_PROTOCOL_VERSION = 'SOEP-1.0';

export interface SoepErrorCatalogEntry {
  code: string;
  httpStatus: number;
  meaning: string;
}

export interface SoepManifest {
  protocol: string;
  version: string;
  supportedTokenVersions: number[];
  issuer: string;
  discovery: {
    manifestUri: string;
    jwksUri: string;
    wellKnownJwksUri: string;
    infrastructureStatusUri: string;
  };
  cryptography: {
    tokenType: 'sentinel-cap+jwt';
    signingAlgorithm: 'EdDSA';
    curve: 'Ed25519';
    canonicalDigestAlgorithm: 'SHA-256';
    canonicalSerialization: 'sorted-keys-json-v1';
    singleUseConsumption: true;
    individualCapabilityRevocation: true;
    keyProvider?: CryptographicKeyProviderStatus;
  };
  headers: {
    capabilityToken: string;
    executionId: string;
    executionReceipt: string;
    agentCredential: string;
    serviceCredential: string;
    requestTimestamp: string;
    requestNonce: string;
    requestSignature: string;
  };
  endpoints: {
    authorize: string;
    requestExecution: string;
    startExecution: string;
    verifyCapability: string;
    revokeCapability: string;
    listRevocations: string;
    completeExecution: string;
    cancelExecution: string;
    evidenceBundle: string;
    verifyEvidenceBundle: string;
    infrastructureStatus: string;
    serviceIdentities: string;
    keyRotate: string;
    keyRevoke: string;
  };
  enforcementAdapters: Array<{
    id:
      | 'rest_api'
      | 'express_middleware'
      | 'database_operation'
      | 'financial_transaction'
      | 'file_export'
      | 'business_operation';
    label: string;
    sdkExport: string;
    boundFields: string[];
  }>;
  replayProtection: CapabilityStoreMetadata;
  securityGuarantees: string[];
  explicitLimitations: string[];
  errorCatalog: SoepErrorCatalogEntry[];
  generatedAt: string;
}

export function buildSoepManifest(params: {
  issuer: string;
  replayProtection: CapabilityStoreMetadata;
  keyProvider?: CryptographicKeyProviderStatus;
}): SoepManifest {
  return {
    protocol: SOEP_PROTOCOL_NAME,
    version: SOEP_PROTOCOL_VERSION,
    supportedTokenVersions: [2],
    issuer: params.issuer,
    discovery: {
      manifestUri: '/.well-known/sentinel-enforcement-protocol.json',
      jwksUri: '/api/v1/gateway/jwks',
      wellKnownJwksUri: '/.well-known/sentinel-jwks.json',
      infrastructureStatusUri: '/api/v1/infrastructure/status',
    },
    cryptography: {
      tokenType: 'sentinel-cap+jwt',
      signingAlgorithm: 'EdDSA',
      curve: 'Ed25519',
      canonicalDigestAlgorithm: 'SHA-256',
      canonicalSerialization: 'sorted-keys-json-v1',
      singleUseConsumption: true,
      individualCapabilityRevocation: true,
      ...(params.keyProvider ? { keyProvider: params.keyProvider } : {}),
    },
    headers: {
      capabilityToken: 'x-sentinel-capability',
      executionId: 'x-sentinel-execution-id',
      executionReceipt: 'x-sentinel-receipt',
      agentCredential: 'x-sentinel-api-key',
      serviceCredential: 'x-sentinel-service-key',
      requestTimestamp: 'x-sentinel-timestamp',
      requestNonce: 'x-sentinel-nonce',
      requestSignature: 'x-sentinel-signature',
    },
    endpoints: {
      authorize: 'POST /api/v1/gateway/authorize',
      requestExecution: 'POST /api/v1/gateway/executions',
      startExecution: 'POST /api/v1/gateway/executions/:executionId/start',
      verifyCapability: 'POST /api/v1/gateway/verify-capability',
      revokeCapability: 'POST /api/v1/gateway/capabilities/:jti/revoke',
      listRevocations: 'GET /api/v1/gateway/revocations',
      completeExecution: 'POST /api/v1/gateway/executions/:executionId/complete',
      cancelExecution: 'POST /api/v1/gateway/executions/:executionId/cancel',
      evidenceBundle: 'GET /api/v1/audit/evidence/:executionId',
      verifyEvidenceBundle: 'POST /api/v1/audit/evidence/verify',
      infrastructureStatus: 'GET /api/v1/infrastructure/status',
      serviceIdentities: '/api/v1/service-identities',
      keyRotate: 'POST /api/v1/gateway/keys/rotate',
      keyRevoke: 'POST /api/v1/gateway/keys/:kid/revoke',
    },
    enforcementAdapters: [
      {
        id: 'rest_api',
        label: 'REST API & HTTP Microservice PEP',
        sdkExport: 'createRestApiPepGuard',
        boundFields: ['method', 'path', 'toolName', 'targetResource', 'operationParams'],
      },
      {
        id: 'express_middleware',
        label: 'Express Route PEP Middleware',
        sdkExport: 'createExpressPepMiddleware',
        boundFields: ['method', 'path', 'toolName', 'targetResource', 'operationParams'],
      },
      {
        id: 'database_operation',
        label: 'Database Query & Mutation PEP',
        sdkExport: 'createDatabaseOperationGuard',
        boundFields: ['database', 'table', 'queryType', 'limitRows', 'params'],
      },
      {
        id: 'financial_transaction',
        label: 'Financial Ledger & Payout PEP',
        sdkExport: 'createFinancialTransactionGuard',
        boundFields: ['fromAccount', 'destinationAccount', 'amountUsd', 'currency'],
      },
      {
        id: 'file_export',
        label: 'File Access & Sensitive Export PEP',
        sdkExport: 'createFileExportGuard',
        boundFields: ['dataset', 'format', 'limitRows', 'resolvedPath'],
      },
      {
        id: 'business_operation',
        label: 'Internal Business Workflow PEP',
        sdkExport: 'createBusinessOperationGuard',
        boundFields: ['domain', 'operation', 'entityId', 'operationParams'],
      },
    ],
    replayProtection: params.replayProtection,
    securityGuarantees: [
      'Protected resources verify Ed25519 (EdDSA) capability signatures against public JWKS before execution.',
      'Audience (aud), tenant (orgId), agent (sub/agentId), actionCategory, toolName, targetResource, and SHA-256 operationParamsDigest are cryptographically bound.',
      'Single-use JTI consumption uses atomic claim semantics and fails closed (503) if replay storage is unavailable.',
      'Individual capability tokens (jti) can be explicitly revoked or automatically invalidated upon execution cancellation.',
      'Scoped delegation tokens enforce strict monotonic narrowing and can never escalate beyond delegating agent bounds.',
    ],
    explicitLimitations: [
      'Out-of-band direct network/filesystem/DB access that bypasses the protected resource PEP is outside SENTINEL control unless network IAM/VPC/firewall isolation blocks non-PEP callers.',
      'Single-host file-backed JTI claim/revocation locks enforce atomicity on one host; multi-region replicas require a shared transactional database or Redis Lua backend.',
      'Local Ed25519 software keys require configuring a Cloud KMS or PKCS#11 HSM key provider for hardware-backed attestation.',
      'Audit log hash chains + HMAC tags detect tampering at verification time but are not external hardware WORM storage unless an AuditAnchorProvider WORM backend is attached.',
    ],
    errorCatalog: [
      { code: 'MISSING_CAPABILITY_TOKEN', httpStatus: 401, meaning: 'No x-sentinel-capability header supplied.' },
      { code: 'INVALID_CAPABILITY_SIGNATURE', httpStatus: 401, meaning: 'Ed25519 cryptographic signature failed verification.' },
      { code: 'CAPABILITY_KEY_REVOKED', httpStatus: 401, meaning: 'Signing key kid has been revoked by administrator.' },
      { code: 'CAPABILITY_REVOKED', httpStatus: 401, meaning: 'Individual capability token jti was explicitly revoked or invalidated.' },
      { code: 'CAPABILITY_EXPIRED', httpStatus: 401, meaning: 'Capability token TTL elapsed before verification.' },
      { code: 'CAPABILITY_AUDIENCE_MISMATCH', httpStatus: 403, meaning: 'Token aud claim does not match protected service identity.' },
      { code: 'CAPABILITY_PARAMS_MISMATCH', httpStatus: 403, meaning: 'Operation arguments differ from authorized operationParamsDigest.' },
      { code: 'CAPABILITY_SCOPE_MISMATCH', httpStatus: 403, meaning: 'Tool, actionCategory, or targetResource does not match token claims.' },
      { code: 'DELEGATION_SCOPE_EXCEEDED', httpStatus: 403, meaning: 'Delegated request attempted permissions broader than delegating agent or narrow scope.' },
      { code: 'SERVICE_IDENTITY_REVOKED', httpStatus: 401, meaning: 'Downstream PEP service credential has been paused or revoked.' },
      { code: 'SERVICE_AUDIENCE_DENIED', httpStatus: 403, meaning: 'Service identity is not authorized to verify tokens for the target audience.' },
      { code: 'CAPABILITY_REPLAY_DETECTED', httpStatus: 409, meaning: 'Single-use capability jti was already consumed.' },
      { code: 'CAPABILITY_STORAGE_UNAVAILABLE', httpStatus: 503, meaning: 'Replay-protection or revocation store unreachable; failed closed.' },
      { code: 'KMS_NOT_CONFIGURED', httpStatus: 503, meaning: 'Cloud KMS key provider selected without configured KMS transport; failed closed.' },
      { code: 'HSM_NOT_CONFIGURED', httpStatus: 503, meaning: 'HSM key provider selected without configured PKCS#11 transport; failed closed.' },
    ],
    generatedAt: new Date().toISOString(),
  };
}
