# SENTINEL Open Enforcement Protocol (`SOEP-1.0`)

`SOEP-1.0` defines how autonomous agents, execution gateways, and protected downstream resources discover cryptographic verification material, bind operations to verifiable capability assertions, enforce single-use consumption at the execution boundary, and verify execution evidence.

**Core Mandate:** *NO VALID AUTHORITY. NO EXECUTION.*

---

## 1. Protocol Discovery

Protected resource Policy Enforcement Points (PEPs) discover SENTINEL control-plane capabilities via unauthenticated public discovery endpoints:

| Endpoint | Purpose |
| :--- | :--- |
| `GET /.well-known/sentinel-enforcement-protocol.json` | Machine-readable SOEP-1.0 manifest (endpoints, headers, cryptography, replay store status, adapters, error catalog). |
| `GET /api/v1/protocol/manifest` | Canonical API alias returning the identical `SOEP-1.0` manifest JSON. |
| `GET /.well-known/sentinel-jwks.json` | Public Ed25519 JWKS (`OKP` / `Ed25519` / `EdDSA`) containing `active`, `verify_only`, and `revoked` key statuses. |
| `GET /api/v1/gateway/jwks` | API alias returning the same JWKS set and active `kid`. |

No private signing key, HMAC secret, or credential hash is ever exposed via discovery endpoints.

---

## 2. Cryptographic Format (`sentinel-cap+jwt`)

Capability tokens are compact JWS tokens with explicit header metadata and sorted-key SHA-256 canonical argument binding:

- **Header**: `{ "alg": "EdDSA", "typ": "sentinel-cap+jwt", "kid": "<capk_...>" }`
- **Curve / Algorithm**: `Ed25519` (`EdDSA`)
- **Canonical Serialization**: `sorted-keys-json-v1` -> `SHA-256` hex

### Standard Claims (`ver: 2`)

| Claim | Type | Description |
| :--- | :--- | :--- |
| `ver` | `2` | Protocol claim schema version. |
| `jti` | `string` | Unique single-use capability identifier (`cap_*`). |
| `iss` | `string` | Control-plane issuer (`sentinel-control-plane` by default). |
| `aud` | `string` | Bound protected downstream service/resource audience. |
| `sub` | `string` | Bound agent identifier (`agentId`). |
| `execId` | `string` | Gateway execution ID (`exec_*`). |
| `orgId` | `string` | Tenant/organization boundary (`org_*`). |
| `actionCategory` | `string` | Evaluated governance action category (`data_read`, `financial`, etc.). |
| `toolName` | `string` | Exact authorized tool/operation name. |
| `targetResource` | `string` | Exact bound target resource string. |
| `operationParamsDigest` | `string` | SHA-256 hex digest over sorted JSON `{ orgId, agentId, audience, actionCategory, toolName, targetResource, operationParams }`. |
| `requestDigest` | `string` | Canonical execution request digest bound at authorization time. |
| `policyVersion` | `number` | Matched policy version pinned when approved/started. |
| `policyContext` | `object` | `{ matchedPolicyId, policyVersion, decision, riskLevel, approvalId?, approvalStatus? }`. |
| `delegatedBy` | `string?` | Optional parent agent ID when issued under scoped delegation. |
| `delegationScope` | `object?` | Monotonically narrowed `{ allowedCategories?, allowedToolPatterns?, allowedResourcePatterns?, maxTtlMinutes? }`. |
| `receipt` | `string` | Single-use start receipt (`rcp_*`). |
| `iat`, `nbf`, `exp` | `number` | Epoch seconds (`issuedAtMs`, `expiresAtMs` in ms also present). |

---

## 3. Canonical HTTP Headers

| Header | Purpose |
| :--- | :--- |
| `x-sentinel-capability` | Compact Ed25519 JWS capability token sent by agent/caller to the protected resource PEP. |
| `x-sentinel-execution-id` | Optional explicit execution correlation header. |
| `x-sentinel-receipt` | Gateway start receipt (`rcp_*`). |
| `x-sentinel-api-key` | Agent API credential (`snt_...`) used by agents calling SENTINEL gateway routes. |
| `x-sentinel-service-key` | Audience-bound downstream Service Identity credential (`snt_srv_*`) used by PEPs calling `/api/v1/gateway/verify-capability` or reading `/api/v1/audit/evidence/:executionId`. |
| `x-sentinel-timestamp` / `x-sentinel-nonce` / `x-sentinel-signature` | Optional (or mandatory when `SENTINEL_REQUIRE_SIGNED_REQUESTS=true`) HMAC-SHA256 request authentication headers. |

---

## 4. Identity & Scoped Delegation Model

1. **Agent Identity (`agt_*` / `snt_*`)**: Scoped by explicit category allowlists, tool globs, resource globs, denied tool globs, credential TTL, and live operational status (`ACTIVE`, `PAUSED`, `BLOCKED`, `OFFLINE`, `REVOKED`).
2. **Service Identity (`srv_*` / `snt_srv_*`)**: Dedicated credentials for protected resource PEPs. A service identity carries `allowedAudiences` (exact names or `*` globs). Calling `/api/v1/gateway/verify-capability` with a token whose `aud` is outside the service identity's `allowedAudiences` fails with `403 SERVICE_AUDIENCE_DENIED`.
3. **Scoped Delegation (`delegation: { delegatedBy, scope }`)**: An authorized agent may request a narrowed child authority bound to `delegatedBy` and constrained by `delegationScope`. The server enforces strict monotonic narrowing (`validateScopedDelegation`):
   - Parent agent must exist in the same tenant, be `ACTIVE`, non-revoked, and unexpired.
   - Requested operation must pass both parent agent bounds and the narrower delegation allowlists and TTL caps.
   - Any widening or out-of-scope escalation is rejected immediately with `403 DELEGATION_SCOPE_EXCEEDED` and emits security telemetry.

---

## 5. Protected Resource PEP Verification Algorithm

Every compliant PEP MUST fail closed in the following order **before** performing any side effect:

1. **Extract Token**: Read `x-sentinel-capability` header. Missing token -> reject `401 MISSING_CAPABILITY_TOKEN`.
2. **Fetch & Match Public Key (Ed25519 JWKS)**:
   - Parse JWS header, require `alg === 'EdDSA'`, `typ === 'sentinel-cap+jwt'`, and `kid`.
   - Look up `kid` in cached `/api/v1/gateway/jwks` (refreshing if unknown `kid` is encountered).
   - Reject `401 CAPABILITY_KEY_REVOKED` if `jwk.status === 'revoked'`.
   - Verify Ed25519 signature over `<header>.<payload>` using the JWK public key. Failure -> `401 INVALID_CAPABILITY_SIGNATURE`.
3. **Validate Temporal Bounds**: Verify `nowMs >= nbf * 1000` and `nowMs <= expiresAtMs`. Expired -> `401 CAPABILITY_EXPIRED`.
4. **Verify Context & Argument Digests**:
   - Require `claims.iss === expectedIssuer` (when configured) and `claims.aud === expectedAudience` (`403 CAPABILITY_AUDIENCE_MISMATCH`).
   - Verify `actionCategory`, `toolName`, and `targetResource` match the actual resource operation about to run (`403 CAPABILITY_SCOPE_MISMATCH`).
   - Recompute `SHA-256(canonicalJson({ orgId: claims.orgId, agentId: claims.agentId, audience: claims.aud, actionCategory, toolName, targetResource, operationParams }))` from the **actual parsed request payload at the resource**, not from caller claims. Require constant-time equality with `claims.operationParamsDigest` (`403 CAPABILITY_PARAMS_MISMATCH`).
   - Enforce any resource-local invariants (for example, confined POSIX path checks on file exports -> `403 PATH_TRAVERSAL_BLOCKED`).
5. **Revocation & Single-Use Atomic Consumption (`consume: true`)**:
   - Call `POST /api/v1/gateway/verify-capability` (using `x-sentinel-service-key` or agent/operator auth) with `{ capabilityToken, expectedAudience, expectedActionCategory, expectedToolName, expectedTargetResource, expectedOperationParams, consume: true }`.
   - Gateway checks individual `jti` revocation (`POST /api/v1/gateway/capabilities/:jti/revoke` or cancelled `EXECUTING` run -> `401 CAPABILITY_REVOKED`) **before** checking or claiming single-use consumption.
   - Gateway confirms execution is `EXECUTING`, agent is still `ACTIVE`, and claims `jti` atomically inside `CapabilityConsumptionStore`.
   - Second presentation of the same `jti` fails with `409 CAPABILITY_REPLAY_DETECTED` and generates an immediate security intelligence correlation alert.
   - Unavailable claim or revocation store fails closed with `503 CAPABILITY_STORAGE_UNAVAILABLE`.
6. **Execute Resource Operation & Complete Gateway Record**: Perform side effect only after step 5 returns HTTP `200`, then notify `/api/v1/gateway/executions/:executionId/complete` to compute `resultDigest` and commit canonical `v2` audit evidence and `AuditAnchorProvider` receipts.

---

## 6. Lifecycle Control, Revocation & Evidence Verification APIs

| Endpoint | Method | Role / Auth | Purpose |
| :--- | :--- | :--- | :--- |
| `/api/v1/gateway/capabilities/:jti/revoke` | `POST` | Operator/Admin or Issuing Agent | Revokes an individual capability `jti` immediately (`AtomicFileCapabilityConsumptionStore` + execution record sync). |
| `/api/v1/gateway/revocations` | `GET` | Viewer+, Service Identity, or Agent (self-scoped) | Lists active capability `jti` revocations for auditability and local PEP verification awareness. |
| `/api/v1/gateway/executions/:executionId/cancel` | `POST` | Operator/Admin or Owning Agent | Cancels `REQUESTED`, `APPROVAL_REQUIRED`, `APPROVED`, or `EXECUTING` executions; cancelling `EXECUTING` atomically revokes `capabilityJti` before committing state. |
| `/api/v1/audit/evidence/:executionId` | `GET` | Viewer+, Service Identity, or Agent (self-scoped) | Exports verifiable evidence bundle (`requestDigest`, `operationParamsDigest`, `resultDigest`, signing `kid`, revocation status, audit chain digests, `anchorReceipt`). |
| `/api/v1/audit/evidence/verify` | `POST` | Viewer+ | Cryptographically verifies an exported evidence bundle or `executionId` (digests, JWKS signing key status, audit chain/HMAC, and `AuditAnchorProvider` receipt). |
| `/api/v1/infrastructure/status` | `GET` | Viewer+ | Reports `CryptographicKeyProvider` hardware/attestation readiness and distributed deployment boundaries across subsystems. |

---

## 7. Express Middleware & Reference Protected Resource Services

SENTINEL provides a production-structured Express middleware (`createExpressPepMiddleware` in `src/sdk/enforcementAdapters.ts`) plus composable resource guards:
- **REST API Enforcement**: `createExpressPepMiddleware` validates `x-sentinel-capability`, verifies Ed25519 JWKS signatures + canonical argument digests derived from the live HTTP request (`extractOperation`), and enforces single-use consumption via `snt_srv_*` before calling `next()`.
- **Database Operations**: `createDatabaseOperationGuard` enforces query type allowlists (`SELECT` / `UPDATE` / `DELETE`), row limits, table/DB bindings, and transactional rollback on failure.
- **Confined File Exports**: `createFileExportGuard` enforces POSIX `fs.realpathSync` + `path.resolve` jail containment so `..` traversal or symlink escapes fail with `403 PATH_TRAVERSAL_BLOCKED` and zero disk writes on denial.
- **Financial / Administrative Transactions**: `createFinancialTransactionGuard` enforces amount ceilings, account bindings, and atomic rollback on error.

See `server/pep/referencePepService.ts` for a runnable reference Express application binding all four adapters behind SOEP-1.0.

---

## 8. Reference Error Catalog

| Code | HTTP | Meaning |
| :--- | :--- | :--- |
| `MISSING_CAPABILITY_TOKEN` | `401` | No `x-sentinel-capability` header supplied. |
| `INVALID_CAPABILITY_SIGNATURE` | `401` | Ed25519 signature failed or token malformed. |
| `CAPABILITY_KEY_REVOKED` | `401` | Signing key `kid` has been revoked. |
| `CAPABILITY_REVOKED` | `401` | Individual capability `jti` was explicitly revoked or its `EXECUTING` run was cancelled. |
| `CAPABILITY_EXPIRED` | `401` | Capability token expired before verification. |
| `CAPABILITY_AUDIENCE_MISMATCH` | `403` | Token `aud` does not match target protected service. |
| `CAPABILITY_SCOPE_MISMATCH` | `403` | `actionCategory`, `toolName`, or `targetResource` mismatch. |
| `CAPABILITY_PARAMS_MISMATCH` | `403` | Actual operation parameters diverge from `operationParamsDigest`. |
| `DELEGATION_SCOPE_EXCEEDED` | `403` | Delegated action/TTL exceeds delegating parent agent or narrow scope. |
| `SERVICE_IDENTITY_REVOKED` | `401` | Downstream PEP service credential paused or revoked. |
| `SERVICE_AUDIENCE_DENIED` | `403` | Service credential lacks permission for the token audience. |
| `CAPABILITY_REPLAY_DETECTED` | `409` | Single-use `jti` already consumed. |
| `CAPABILITY_STORAGE_UNAVAILABLE` | `503` | Atomic claim or revocation store unavailable; rejected fail-closed. |
| `KMS_NOT_CONFIGURED` / `HSM_NOT_CONFIGURED` | `503` | External KMS/HSM provider mode selected without live provider credentials; fails closed with no software fallback. |

---

## 9. Security Guarantees & Honest Architectural Boundaries

- **Enforced Guarantee**: Downstream services running an SOEP-1.0 PEP verify Ed25519 signatures, exact operation parameter digests, audience isolation, individual `jti` revocation, monotonic delegation bounds, and single-use replay protection fail-closed before executing side effects.
- **Direct-Access Bypass Threat & Mandatory Network Controls**: SENTINEL is an application-layer and protocol-layer enforcement control plane. If a target database, filesystem directory, or payment API remains directly reachable to an agent with static credentials or permissive VPC security groups, that agent could bypass the PEP out of band. Production deployments MUST place the protected store inside a private network boundary where only the PEP workload identity (via VPC firewall rules, mTLS, or short-lived IAM role assumption) holds downstream credentials.
- **Key Provider Readiness**: `LocalEd25519KeyProvider` runs software Ed25519 in host memory (`hardwareBacked: false`). Selecting `SENTINEL_KEY_PROVIDER_MODE=cloud_kms` or `hsm` without configuring an external adapter fails closed (`503 KMS_NOT_CONFIGURED` / `HSM_NOT_CONFIGURED`) rather than silently downgrading to local software keys.
- **Single-Host vs Distributed Scope**: `AtomicFileCapabilityConsumptionStore`, `LocalSingleNodeCoordinator`, and `LocalAuditAnchorProvider` provide atomic single-host durability (`O_CREAT | O_EXCL` + `fsyncSync`, HMAC-SHA256 hash chain receipts) with `distributedSafeAcrossNodes: false` and `immutableWormBacked: false`. Multi-node horizontal scale and external legal WORM retention require plugging distributed `CapabilityConsumptionStore`, `DistributedCoordinator`, and WORM `AuditAnchorProvider` implementations.

