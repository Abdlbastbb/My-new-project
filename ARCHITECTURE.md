# SENTINEL — System Architecture

## High-Level Layers

1. **Control Plane & Auth (`server.ts`, `src/lib/firebase.ts`, `src/lib/sentinelEngine.ts`)**
   - Authenticates console users (Firebase ID tokens / gated demo mode) and workloads (`snt_*` Agent Keys, `snt_srv_*` Service Identities, optional HMAC-SHA256 request signing + replay nonces).
   - Evaluates least-privilege capabilities, category policies, behavioral risk baselines, and approval holds.
2. **Authority & Key Infrastructure (`/server/capability/*`, `/server/crypto/keyProvider.ts`)**
   - `CryptographicKeyProvider` mints Ed25519 `sentinel-cap+jwt` tokens and exposes public JWKS (`/.well-known/sentinel-jwks.json`).
   - `CapabilityConsumptionStore` (`AtomicFileCapabilityConsumptionStore`) provides POSIX `O_CREAT | O_EXCL` single-use `jti` locking and persistent `.revoked.json` revocation state, failing closed (`503`) on I/O errors.
3. **Distributed Readiness Layer (`/server/infrastructure/interfaces.ts`, `localAdapters.ts`)**
   - Decouples locks, rate limits, nonces, idempotency, state persistence, event streaming, and audit anchoring behind replaceable subsystem interfaces queried via `GET /api/v1/infrastructure/status`.
4. **Developer SDK & Protected Resource PEPs (`src/sdk/sentinelClient.ts`, `src/sdk/enforcementAdapters.ts`, `server/pep/*`)**
   - `SentinelAgentClient` & `SentinelControlPlaneClient` wrap execution lifecycle, JWKS discovery, local Ed25519 + canonical digest verification, revocation, and evidence verification.
   - `createExpressPepMiddleware` and domain PEP guards (`createRestApiPepGuard`, `createDatabaseOperationGuard`, `createFileExportGuard`, `createFinancialTransactionGuard`, `createBusinessOperationGuard`) enforce fail-closed authorization directly at downstream resource boundaries.
5. **Evidence & Enterprise UI (`src/components/*`, `src/lib/sentinelStore.tsx`)**
   - Midnight SOC React SPA presenting Governance Overview, Security Center, Policy & Approval workflows, Resource Enforcement & Key/Infrastructure readiness, Execution Control with JTI revocation, and Audit Evidence verification.
