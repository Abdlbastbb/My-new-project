# Known Limitations & Architectural Boundaries

This document states the exact security boundaries of the current SENTINEL implementation.

1. **No Kernel / Out-of-Band Process Interception**:
   - SENTINEL enforces policy via SDK guards, domain PEP adapters, and gateway/PEP cryptographic verification (`x-sentinel-capability` + Ed25519 JWKS + `/api/v1/gateway/verify-capability`).
   - If an unmanaged process holds direct static credentials to a database, bucket, or external HTTP target that does not enforce an SOEP-1.0 PEP, SENTINEL cannot intercept raw OS syscalls or sockets. Pair SENTINEL with network segmentation, mTLS, or VPC/IAM policies restricting target resources strictly to PEP callers.

2. **Single-Instance Runtime State & Local-Host Capability Consumption Store**:
   - `gatewayOrgs`, `inFlightExecutionLocks`, rate-limit windows, and `DuplicateEventGuard` reside in single Node.js process memory and flush atomically to `.sentinel-runtime/gateway-state.json`.
   - Single-use capability consumption uses `AtomicFileCapabilityConsumptionStore` (POSIX kernel-atomic `O_CREAT | O_EXCL` claim files + `fsyncSync`). This prevents double-execution across concurrent requests and restarts on a **single host or shared POSIX filesystem**, and fails closed (`503 CAPABILITY_STORAGE_UNAVAILABLE`) if storage fails, **but does not provide distributed replay protection across multiple isolated cloud nodes** without implementing the `CapabilityConsumptionStore` interface backed by PostgreSQL (`UNIQUE` insert), Redis (`SET NX PX`), or Firestore transactions.

3. **Capability Key Management (Ed25519 JWKS) & Audit HMAC Secret**:
   - Capability tokens are signed asymmetrically with **Ed25519 (`EdDSA`, `sentinel-cap+jwt`)** and verified publicly via `/api/v1/gateway/jwks` and `/.well-known/sentinel-jwks.json`, with online key rotation and revocation (`verify_only` / `revoked`).
   - If `SENTINEL_CAPABILITY_ED25519_PRIVATE_KEY` is omitted, `CapabilityKeyManager` auto-generates and persists a key ring at `.sentinel-runtime/capability-keys.json` (`0600`) for single-node durability. Production clusters must inject KMS-backed keys (`SENTINEL_CAPABILITY_ED25519_PRIVATE_KEY` + `SENTINEL_CAPABILITY_SECRET` for audit HMACs).

4. **Hash-Chained + MAC Audit Trail vs. External WORM Storage**:
   - Audit logs are SHA-256 hash-chained (`canonicalVersion: 2`) and server HMAC-signed (`entryMac`), providing cryptographic tamper detection via `/api/v1/audit/verify`.
   - Default local file and Firestore storage are NOT write-once-read-many (WORM) hardware/object-lock buckets; regulatory WORM deployments must export signed logs to S3 Object Lock (Compliance Mode) or an append-only SIEM.

5. **Billing Provider Credentials, Sandbox/Live Separation & Single-Node Billing Storage**:
   - `server/billing/providers.ts` implements `PayPalProviderAdapter` against PayPal Subscriptions REST API v1 (`api-m.sandbox.paypal.com` / `api-m.paypal.com`) with official `verify-webhook-signature` API verification, idempotent invoice/subscription projection, and server-side subscription verification (`GET /v1/billing/subscriptions/{id}`).
   - Sandbox and Live checkouts enforce environment-consistent credentials (`PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_WEBHOOK_ID`, mapped `PAYPAL_PLAN_*` IDs, and `PAYPAL_CHECKOUT_ENABLED=true`). Missing secrets, missing Plan IDs, or Sandbox/Production credential mismatches fail closed.
   - Billing subscriptions, invoices, checkout sessions, `processedWebhookEvents`, and `trialClaims` are persisted atomically to the single-node snapshot file (`SENTINEL_GATEWAY_STATE_PATH` / `.sentinel-runtime/gateway-state.json`) rather than a multi-node database or Firestore; multi-instance horizontal scaling requires migrating billing/gateway state to shared persistent storage.

6. **Transitive Package Advisories**:
   - Dependency tree inherits transitive `firebase-admin -> @google-cloud/firestore -> @grpc/grpc-js` packages from `package.json`; keep runtime Node TLS/gRPC packages patched through standard dependency maintenance.
