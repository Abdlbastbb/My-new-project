# SENTINEL — Current State & Honest Security Boundaries

**Last Verified:** Unit suites (46/46 passing), E2E & Security suites (`infrastructureAndPep.e2e.ts`, `capabilityPep.security.ts`, `trustInfrastructure.security.ts`, `adversarial.security.ts`, `enterprise.e2e.ts`, `intelligence.e2e.ts`, `billing.e2e.ts`, `integration.e2e.ts`, `redlab.e2e.ts` passing), and TypeScript examples passing.

## Implemented Capabilities
- **Authority & Lifecycle Engine**:
  - `REQUESTED -> VALIDATING -> APPROVAL_REQUIRED -> APPROVED -> APPROVAL_DECIDED -> EXECUTING -> COMPLETED | FAILED | CANCELLED | DENIED` deterministic execution state machine.
  - Cancelling an `APPROVAL_REQUIRED`, `APPROVED`, or `EXECUTING` execution (`POST /api/v1/gateway/executions/:id/cancel`) atomically revokes active `capabilityJti` credentials.
  - Explicit individual capability revocation (`POST /api/v1/gateway/capabilities/:jti/revoke`) and listing (`GET /api/v1/gateway/revocations`), enforced before single-use consumption in `/api/v1/gateway/verify-capability` (`401 CAPABILITY_REVOKED`).
- **Cryptographic Key Provider Abstraction (`/server/crypto/keyProvider.ts`)**:
  - `LocalEd25519KeyProvider` manages software Ed25519 PKCS#8 keys, JWKS (`/.well-known/sentinel-jwks.json`), rotation, and `kid` revocation.
  - `UnconfiguredExternalKeyProvider` implements fail-closed contracts for `SENTINEL_KEY_PROVIDER_MODE=cloud_kms | hsm` (`503 KMS_NOT_CONFIGURED` / `HSM_NOT_CONFIGURED`) with zero silent downgrade to software keys.
- **Distributed Infrastructure Abstractions (`/server/infrastructure/interfaces.ts`, `localAdapters.ts`, `GET /api/v1/infrastructure/status`)**:
  - Clean interfaces (`DistributedCoordinator`, `ExecutionStateStore`, `AuditStorageProvider`, `AuditAnchorProvider`, `SecurityEventBus`, `OrgConfigStore`) plus honest single-node local adapters reporting `distributedSafeAcrossNodes: false`.
- **Express Middleware & Reference Protected Resource Service (`/src/sdk/enforcementAdapters.ts`, `/server/pep/referencePepService.ts`)**:
  - `createExpressPepMiddleware` verifies Ed25519 signatures, live-request `operationParamsDigest`, and single-use consumption prior to calling `next()`.
  - `referencePepService` combines Express middleware, real confined FS exports (`fs.realpathSync` + `path.sep` jail), transactional local database updates/deletes, and atomic financial ledger transfers.
- **Cryptographic Evidence Verification & Enterprise Console UI**:
  - `POST /api/v1/audit/evidence/verify` checks `requestDigest`, `operationParamsDigest`, `resultDigest`, live execution digests, recognized JWKS `kid`, audit chain + server HMAC, and `AuditAnchorProvider` receipts.
  - UI surfaces Key Provider readiness, Distributed Infrastructure table, individual `jti` revocation controls, `EXECUTING -> CANCELLED` JTI revocation buttons, and live Evidence Bundle verification + JSON export.

## Explicit Architectural Limitations (Honest Boundaries)
1. **Single-Host Runtime State**: Default `LocalSingleNodeCoordinator`, `AtomicFileCapabilityConsumptionStore`, `LocalAuditAnchorProvider`, and `InMemorySecurityEventBus` are single-node safe only (`distributedSafeAcrossNodes: false`). Multi-node HA requires external distributed backends (Redis/PostgreSQL/PubSub).
2. **Software Key Material**: Default `LocalEd25519KeyProvider` stores keys in host memory/local keyring (`hardwareBacked: false`). Production HSM/KMS hardware attestation requires wiring a remote Cloud KMS / PKCS#11 client.
3. **Non-WORM Local Anchors**: `LocalAuditAnchorProvider` signs receipts via control-plane HMAC-SHA256 (`immutableWormBacked: false`) until external WORM object-lock or transparency log anchoring is connected.
4. **Direct-Access Bypass Threat**: If a downstream DB, storage bucket, or payment API remains directly reachable by agent credentials outside an SOEP-1.0 PEP, SENTINEL cannot intercept out-of-band calls. Network isolation (VPC, mTLS, short-lived IAM roles bound solely to the PEP) is mandatory in production.
5. **Runtime Environment Flag**: Dev/demo authentication (`SENTINEL_ALLOW_DEMO_AUTH`) defaults fail-closed (`false`) in hardened deployments unless explicitly enabled for local/isolated testing.
