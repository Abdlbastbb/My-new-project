# Architecture

SENTINEL separates **control-plane decision making** (Policy Decision Point / PDP) from **execution-boundary enforcement** (SDK clients, 5 domain-specific Policy Enforcement Point adapters, and downstream resource verifiers) under the **SENTINEL Open Enforcement Protocol (`SOEP-1.0`)**.

## Modular Service Domain Layout

```text
server.ts (Control-Plane HTTP Gateway & Runtime Coordinator)
 ├── server/protocol/soepManifest.ts        — SOEP-1.0 discovery manifest & protocol error catalog
 ├── server/identity/serviceIdentityService.ts — Audience-bound PEP credentials (snt_srv_*) & monotonic scoped delegation
 ├── server/capability/capabilityService.ts — Ed25519 (EdDSA) key ring, JWKS, key rotation/revocation, sentinel-cap+jwt mint/verify
 ├── server/capability/consumptionStore.ts  — Fail-closed atomic single-use JTI claim store
 ├── server/pep/protectedResourceSimulator.ts — Reference downstream PEP server using all 5 adapters
 ├── server/intelligence/correlationEngine.ts — Telemetry, replay/tamper detection & cross-agent risk correlation
 └── server/billing/*                       — Enterprise plan catalog & usage/quota enforcement
```

## End-to-End Trust & Enforcement Pipeline (`SOEP-1.0`)

```text
Autonomous Agent / SDK (Agent key snt_* or Delegated Child Request)
   │
   │ 1. POST /api/v1/gateway/executions (idempotencyKey + requestDigest + audience + operationParams + optional delegation)
   ▼
SENTINEL Control Plane Gateway
   ├── Authenticate Agent API key (timing-safe SHA-256) & optional HMAC timestamp/nonce/signature
   ├── Verify agent ACTIVE, not revoked, credential unexpired
   ├── If delegated: validateScopedDelegation (monotonic narrowing against parent agent & delegationScope -> 403 DELEGATION_SCOPE_EXCEEDED)
   ├── Evaluate Least-Privilege Capability Scopes & Behavioral Risk Policies
   │
   ├──► REJECTED (HTTP 403) ──► Execution halts; security incident telemetry updated
   ├──► APPROVAL_REQUIRED (HTTP 202) ──► Held until human operator/admin decides
   └──► APPROVED (HTTP 200)
          │
          │ 2. POST /api/v1/gateway/executions/:id/start
          ▼
   Concurrency Lock + Policy Drift Check + Post-Approval Tamper Check
   Mints: `rcp_*` receipt + short-lived Ed25519 `sentinel-cap+jwt` token (`kid`, `jti`, `aud`, `operationParamsDigest`, `delegatedBy?`)
          │
          │ 3. Caller presents `x-sentinel-capability: <token>` to Protected Resource PEP
          ▼
   Protected Resource PEP Adapter (REST / Database / Financial / File Export / Business)
          ├── Verifies Ed25519 signature locally against GET /.well-known/sentinel-jwks.json (rejects revoked kid / forged / expired)
          ├── Enforces aud, actionCategory, toolName, targetResource, SHA-256 operationParamsDigest & adapter invariants (e.g. path confinement)
          └── Calls POST /api/v1/gateway/verify-capability (with x-sentinel-service-key: snt_srv_* or agent auth)
                 ├── Checks Service Identity audience authorization (403 SERVICE_AUDIENCE_DENIED)
                 ├── Checks execution state === EXECUTING & agent ACTIVE
                 └── Atomically consumes single-use jti (409 CAPABILITY_REPLAY_DETECTED -> Security Intelligence correlation)
          │
          │ 4. Side effect executes on protected resource
          ▼
   POST /api/v1/gateway/executions/:executionId/complete
          └── Computes resultDigest, releases execution lock, commits canonical v2 SHA-256 + MAC audit evidence
```

## Reusable PEP Adapters (`src/sdk/enforcementAdapters.ts`)

1. `createRestApiPepGuard` — HTTP method, path, tool, resource, and body parameter binding.
2. `createDatabaseOperationGuard` — database, table, `queryType` (`SELECT|INSERT|UPDATE|DELETE`), row limit caps, and parameterized `whereParams`.
3. `createFinancialTransactionGuard` — source account, destination account, `amountUsd` ceiling, `currency`, and `transactionReference` binding.
4. `createFileExportGuard` — dataset, format, row limit, and pure POSIX path confinement (`403 PATH_TRAVERSAL_BLOCKED`).
5. `createBusinessOperationGuard` — internal workflow domain, operation, entity ID, and arguments binding.

## Explicit Architectural Boundaries

1. **Protected Resource Boundary**: SENTINEL enforces authorization at the SDK wrapper and at any downstream resource implementing SOEP-1.0 PEP verification. Unmanaged processes holding direct network/filesystem credentials to unguarded targets bypass SENTINEL unless blocked by network/IAM isolation.
2. **Persistence & Single-Host Boundary**: Tenant settings sync with Firestore or demo memory (`?autostart=1`); gateway runtime maps persist atomically to `.sentinel-runtime/gateway-state.json` (or `SENTINEL_GATEWAY_STATE_PATH`); `AtomicFileCapabilityConsumptionStore` provides POSIX kernel-atomic JTI locking on a single host (`503` fail-closed on failure). Multi-node deployments require replacing `CapabilityConsumptionStore` with a shared transactional store (PostgreSQL/Redis).
3. **Audit Chain Integrity**: Execution and governance evidence uses canonical v2 SHA-256 hash chaining (`prevHash -> entryHash`) + server HMAC (`entryMac`), verified via `/api/v1/audit/verify`.
