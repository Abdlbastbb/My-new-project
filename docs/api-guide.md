# API Guide

Base URL: `http://localhost:3000` (or `APP_URL`).

## Authentication Modes

### 1. Agent API Key Authentication
Used by autonomous agents on telemetry and gateway endpoints:
- Header: `x-sentinel-api-key: <agent_secret>` (or `x-sentinel-key` / `Authorization: Bearer snt_...`)
- Optional HMAC Request Signing headers (mandatory when `SENTINEL_REQUIRE_SIGNED_REQUESTS=true`):
  - `x-sentinel-timestamp`: Epoch milliseconds (`±5` minutes skew window)
  - `x-sentinel-nonce`: Unique nonce string (`10` minute persisted replay cache)
  - `x-sentinel-signature`: Hex `HMAC-SHA256(METHOD|PATH|TIMESTAMP|NONCE|RAW_BODY)`

### 2. Service Identity Authentication (Downstream PEPs)
Used by protected downstream resources calling `POST /api/v1/gateway/verify-capability` or reading `GET /api/v1/audit/evidence/:executionId`:
- Header: `x-sentinel-service-key: <snt_srv_...>` (or `Authorization: Bearer snt_srv_...`)
- Strictly bound to the organization's `allowedAudiences` list (`403 SERVICE_AUDIENCE_DENIED` on cross-audience attempts; `401 SERVICE_IDENTITY_REVOKED` when revoked/paused).

### 3. Dashboard / Operator Authentication
Used by the React Console and operator automation:
- `Authorization: Bearer <firebase_id_token>`
- In non-production / explicit demo mode (`SENTINEL_ALLOW_DEMO_AUTH=true`): `x-sentinel-demo-org: org_demo_sentinel`
- Server RBAC enforces minimum role (`viewer`, `operator`, `admin`) per endpoint and tenant isolation against the resolved member list.

---

## Core Endpoints

### Protocol Discovery & Cryptographic Keys (`SOEP-1.0`)
- `GET /.well-known/sentinel-enforcement-protocol.json` & `GET /api/v1/protocol/manifest` — Public SOEP-1.0 discovery manifest (cryptography, headers, endpoints, 5 PEP adapters, replay store metadata, error catalog, limitations).
- `GET /.well-known/sentinel-jwks.json` & `GET /api/v1/gateway/jwks` — Public Ed25519 JWKS (`OKP` / `Ed25519` / `EdDSA`) + active `kid`.
- `POST /api/v1/gateway/keys/rotate` (`admin`) — Rotates active Ed25519 signing key while keeping prior key in `verify_only` for in-flight token grace verification.
- `POST /api/v1/gateway/keys/:kid/revoke` (`admin`) — Immediately revokes an Ed25519 signing `kid` (`401 CAPABILITY_KEY_REVOKED`).

### System & Observability
- `GET /api/health` — Public liveness check.
- `GET /api/v1/system/health` (`viewer`+) — Runtime diagnostics, active agent/execution counts, `protocolVersion`, `capabilityActiveKid`, `capabilityKeysCount`, `serviceIdentitiesCount`, `replayStoreBackend`, `replayStoreDistributedSafe`, DLQ counts, latency stats.
- `GET /api/v1/observability/metrics` (`viewer`+) — Prometheus-compatible text metrics (`0.0.4`).

### Agent & Service Identity Lifecycle
- `POST /api/v1/keys/generate` (`admin`) — Generates one-time agent API key + SHA-256 hash.
- `POST /api/v1/gateway/sync` (`admin`) — Synchronizes org settings, members, agents, policies, approvals, and pricing into gateway state (non-reset sync preserves existing agent capability scopes & service identities).
- `POST /api/v1/agents/:agentId/status` (`operator`+) — Synchronous status transitions (`ACTIVE`, `PAUSED`, `BLOCKED`, `OFFLINE`).
- `POST /api/v1/agents/:agentId/revoke` (`operator`+) — Revokes agent credential and marks `REVOKED`.
- `POST /api/v1/agents/:agentId/rotate-key` (`admin`) — Rotates API key and optional `credentialExpiresInHours`.
- `POST /api/v1/agents/:agentId/capabilities` (`admin`) — Updates least-privilege `allowedCategories`, `allowedToolPatterns`, `allowedResourcePatterns`, `deniedToolPatterns`, `allowedPermissions`, and `credentialExpiresAtMs`.
- `GET /api/v1/service-identities` (`viewer`+) — Lists sanitized PEP service identities (`allowedAudiences`, key prefix, status).
- `POST /api/v1/service-identities` (`admin`) — Creates an audience-bound PEP Service Identity (`srv_*`), returning the one-time plaintext `snt_srv_*` key.
- `POST /api/v1/service-identities/:serviceId/rotate-key` (`admin`) — Rotates Service Identity secret.
- `POST /api/v1/service-identities/:serviceId/revoke` (`admin`) — Revokes Service Identity secret (`401 SERVICE_IDENTITY_REVOKED`).

### Protected Execution, Scoped Delegation & Capability Verification
- `POST /api/v1/gateway/authorize` (Agent Auth) — Pre-flight PDP + risk dry check returning `authoritativeDecision` (`ALLOW | DENY | REQUIRE_APPROVAL`), structured `explanation` (`reasonCode`, `matchedRuleIds`, `summary`), and evaluation trace. Accepts `resourceOwnerOrgId`, `requestedPermissions`, `environment`, and `authorizationExpiresAtMs`.
- `POST /api/v1/gateway/executions` (Agent Auth) — Creates tracked execution (`200 APPROVED`, `202 APPROVAL_REQUIRED`, `403 REJECTED`) with `idempotencyKey`, `requestDigest`, `audience`, `operationParams`, optional `resourceOwnerOrgId` / `requestedPermissions` / `environment`, and optional `delegation: { delegatedBy, scope }`. Validates monotonic narrowing (`403 DELEGATION_SCOPE_EXCEEDED`), returning `authoritativeDecision` and `explanation`.
- `GET /api/v1/gateway/executions` (Agent Auth OR `viewer`+) — Lists token-redacted executions + `summary` counts. Agent keys are scoped to their own `agentId`.
- `GET /api/v1/gateway/executions/:executionId` (Agent Auth OR `viewer`+) — Returns token-redacted execution record.
- `POST /api/v1/gateway/executions/:executionId/start` (Agent Auth) — Acquires concurrency lock (`409 CONCURRENT_EXECUTION`), checks agent `ACTIVE`, credential expiry (`401`), post-approval tamper (`403 POST_APPROVAL_TAMPER_DETECTED`), and policy drift (`409`). Returns `executionReceipt` (`rcp_*`) and Ed25519-signed `capabilityToken` (`sentinel-cap+jwt`, `kid`, `operationParamsDigest`, `delegatedBy?`).
- `POST /api/v1/gateway/verify-capability` (Service Identity OR Agent Auth OR `viewer`+) — Downstream PEP verifier. Checks Ed25519 signature + revoked `kid` + revoked `jti`, expiry, service audience (`403 SERVICE_AUDIENCE_DENIED`), agent `ACTIVE`, execution `EXECUTING`, `operationParamsDigest` binding (`403 CAPABILITY_PARAMS_MISMATCH`), live policy/context drift, and atomic single-use `jti` consumption (`409 CAPABILITY_REPLAY_DETECTED`). Replay/tamper/forgery rejections automatically trigger Security Intelligence correlation.
- `POST /api/v1/gateway/capabilities/:jti/revoke` (`operator`+ or Issuing Agent) — Revokes an individual capability `jti` immediately and transitions any bound non-terminal execution to `REVOKED`.
- `POST /api/v1/gateway/executions/:executionId/complete` (Agent Auth) — Transitions `EXECUTING -> COMPLETED | FAILED`, computes `resultDigest`, releases execution lock, commits canonical v2 `AUDIT_COMMIT`.
- `POST /api/v1/gateway/executions/:executionId/cancel` (Agent Auth) — Cancels execution prior to completion, atomically revokes any issued `capabilityJti`, and releases lock.

### Approvals, Policies, Evidence, Intelligence & Audit
- `POST /api/v1/approvals/:approvalId/decide` (`operator`+) — Approve or reject held execution requests.
- `POST /api/v1/approvals/:approvalId/execute` (`operator`+) — Executes explicitly approved server-persisted requests after shared lock, TTL, capability scope, delegation propagation, and policy drift checks.
- `POST /api/v1/policies/simulate` (`viewer`+) — Dry-run policy simulation.
- `GET /api/v1/audit/evidence/:executionId` (Service Identity OR Agent Auth scoped to own execution OR `viewer`+) — Returns verifiable SOEP-1.0 evidence bundle (`audience`, `operationParamsDigest`, `delegatedBy`, `capabilityJti`, `capabilityKeyId`, verification/consumption timestamps, `replayProtectionStore`, digests, `auditEntryHash`, `auditEntryMac`, and `auditTrail`).
- `POST /api/v1/audit/verify` (`viewer`+) — Verifies SHA-256 hash chain and server HMAC signatures.
- `GET /api/v1/intelligence/incidents` / `POST /api/v1/intelligence/incidents/:id/respond` — Correlated security intelligence (`capability_misuse`, behavioral anomalies, cross-agent alerts) and operator actions.
- `GET /api/v1/security/attack-paths` (`viewer`+) — Deterministic cross-agent privilege/exfiltration path report.

### Event Ingestion & Webhooks
- `POST /api/v1/events/ingest` (Agent Auth) — Telemetry ingestion with sliding-window rate limit (`429` + `Retry-After`) and `DuplicateEventGuard` (`409`).
- `POST /api/v1/events/stream-ticket` / `GET /api/v1/events/stream` (`viewer`+) — Ticket-authenticated SSE stream.
- `POST /api/v1/integrations/test` / `POST /api/v1/integrations/validate-webhook` (`operator`+) — SSRF-safe webhook validation.
- `GET /api/v1/integrations/dlq` (`viewer`+) & `POST /api/v1/integrations/dlq/:itemId/retry` (`operator`+) — Dead Letter Queue inspection and retry.
