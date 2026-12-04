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
5. **Single-Use Atomic Consumption (`consume: true`)**:
   - Call `POST /api/v1/gateway/verify-capability` (using `x-sentinel-service-key` or agent/operator auth) with `{ capabilityToken, expectedAudience, expectedActionCategory, expectedToolName, expectedTargetResource, expectedOperationParams, consume: true }`.
   - Gateway confirms execution is `EXECUTING`, agent is still `ACTIVE`, and claims `jti` atomically inside `CapabilityConsumptionStore`.
   - Second presentation of the same `jti` fails with `409 CAPABILITY_REPLAY_DETECTED` and generates an immediate security intelligence correlation alert.
   - Unavailable claim store fails closed with `503 CAPABILITY_STORAGE_UNAVAILABLE`.
6. **Execute Resource Operation & Complete Gateway Record**: Perform side effect only after step 5 returns HTTP `200`, then notify `/api/v1/gateway/executions/:executionId/complete` to compute `resultDigest` and commit canonical `v2` audit evidence.

---

## 6. Reference Error Catalog

| Code | HTTP | Meaning |
| :--- | :--- | :--- |
| `MISSING_CAPABILITY_TOKEN` | `401` | No `x-sentinel-capability` header supplied. |
| `INVALID_CAPABILITY_SIGNATURE` | `401` | Ed25519 signature failed or token malformed. |
| `CAPABILITY_KEY_REVOKED` | `401` | Signing key `kid` has been revoked. |
| `CAPABILITY_EXPIRED` | `401` | Capability token expired before verification. |
| `CAPABILITY_AUDIENCE_MISMATCH` | `403` | Token `aud` does not match target protected service. |
| `CAPABILITY_SCOPE_MISMATCH` | `403` | `actionCategory`, `toolName`, or `targetResource` mismatch. |
| `CAPABILITY_PARAMS_MISMATCH` | `403` | Actual operation parameters diverge from `operationParamsDigest`. |
| `DELEGATION_SCOPE_EXCEEDED` | `403` | Delegated action/TTL exceeds delegating parent agent or narrow scope. |
| `SERVICE_IDENTITY_REVOKED` | `401` | Downstream PEP service credential paused or revoked. |
| `SERVICE_AUDIENCE_DENIED` | `403` | Service credential lacks permission for the token audience. |
| `CAPABILITY_REPLAY_DETECTED` | `409` | Single-use `jti` already consumed. |
| `CAPABILITY_STORAGE_UNAVAILABLE` | `503` | Atomic claim store unavailable; rejected fail-closed. |

---

## 7. Security Guarantees & Honest Boundaries

- **Enforced Guarantee**: Downstream services running an SOEP-1.0 PEP verify Ed25519 signatures, exact operation parameter digests, audience isolation, monotonic delegation bounds, and single-use JTI replay protection fail-closed before executing side effects.
- **Direct-Access Boundary**: If a target database, ledger, or bucket accepts unauthenticated or direct static credentials without passing through an SOEP-1.0 PEP, SENTINEL cannot intercept out-of-band syscalls or sockets. Production deployments must restrict target resources (via VPC firewall rules, mTLS, or short-lived IAM roles) so only the PEP can access the underlying store.
- **Single-Host Replay Store Notice**: The default `AtomicFileCapabilityConsumptionStore` guarantees atomic single-use JTI locking across concurrent requests and restarts on a single host or shared POSIX filesystem (`O_CREAT | O_EXCL` + `fsyncSync`). Multi-region/multi-node horizontal replicas MUST plug a shared distributed backend (PostgreSQL `UNIQUE` constraint or Redis `SET NX PX`) into `CapabilityConsumptionStore`.
