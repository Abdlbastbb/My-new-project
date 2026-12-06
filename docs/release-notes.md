# Release Notes — SENTINEL `v1.0.0-rc.1` (Production Release Candidate)

## Release Scope Summary

`1.0.0-rc.1` completes pre-launch hardening across backend security headers, error handling, public legal/security disclosure endpoints, SEO metadata, route recovery, and operational documentation on top of SENTINEL's SOEP-1.0 enforcement core.

## Included in `1.0.0-rc.1`

### 1. Pre-Execution & Cryptographic Security Core
- **SOEP-1.0 Gateway & PEP Verification**: Authenticated pre-execution authorization, two-stage human approval gates with policy-drift detection (`POLICY_DRIFT_REAUTH_REQUIRED`), Ed25519 capability minting (`kid` + `jti` + `operationParamsDigest`), and atomic single-use JTI claim (`O_CREAT | O_EXCL` + `fsyncSync`).
- **Revocation & Cancellation**: Individual JTI revocation (`/api/v1/gateway/capabilities/:jti/revoke`), JWKS key rotation/revocation (`/api/v1/gateway/keys/*`), and `EXECUTING -> CANCELLED` execution termination.
- **Audit Evidence Integrity**: SHA-256 hash-chained (`canonicalVersion: 2`) + server HMAC-signed (`entryMac`) audit logs with `/api/v1/audit/evidence/verify` cryptographic checks.

### 2. Pre-Launch API & Server Hardening (`server.ts`)
- **Explicit CORS Allowlist**: Configurable `SENTINEL_CORS_ORIGINS` + `APP_URL` (`Vary: Origin`, never wildcard `*` on control-plane routes) with preflight `OPTIONS` handling.
- **Hardening HTTP Headers**: `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`, and `X-Permitted-Cross-Domain-Policies: none`.
- **RFC 9116 `/.well-known/security.txt`**: Live `text/plain` endpoint honoring `SENTINEL_SECURITY_CONTACT` or an explicit unconfigured placeholder.
- **Clean API Errors & 404 Handling**: `/api/*` unknown routes return structured JSON `404 NOT_FOUND` instead of SPA HTML fallback; malformed JSON payloads return `400 INVALID_JSON_BODY` and oversized payloads return `413 PAYLOAD_TOO_LARGE` without stack-trace leakage.
- **Startup Production Guardrail**: Logs a structured warning if `NODE_ENV=production` is booted with `SENTINEL_ALLOW_DEMO_AUTH=true`.
- **Health Endpoint Version**: `GET /api/health` includes `"version": "1.0.0-rc.1"`.

### 3. Public Trust Surface, SEO & 404 Recovery (`index.html`, `AuthGate.tsx`, `App.tsx`)
- Added Twitter card metadata, `og:site_name`, `theme-color`, and Schema.org `SoftwareApplication` JSON-LD.
- Added interactive **Trust & Legal** section and live `/.well-known/security.txt` and `/.well-known/sentinel-enforcement-protocol.json` links on the public landing page.
- Added custom monochrome **HTTP 404 — Unrecognized Route** screen in `App.tsx` with one-click recovery back to `/`.

## Rollback, Backup & Monitoring Checklist

- **Backup Before Upgrade**: Snapshot `.sentinel-runtime/gateway-state.json`, `.sentinel-runtime/gateway-state.json.ed25519-keyring.json`, and `cap-claims-*` directories before replacing binaries/containers. Export tenant JSON archives via **Organization Settings -> Export Organization Archive**.
- **Rollback Procedure**: Restore the previous `server.ts` / `dist/` artifact and runtime snapshot files, verify `/api/health`, and check `/api/v1/audit/verify` on active tenants.
- **Monitoring Targets**: Scrape `GET /api/health` (200 OK) and authenticated `GET /api/v1/system/health` (`apiErrorCountSinceBoot`, `dlqPendingCount`, `p95LatencyMs`, `recentFailedAuthsTotal`).

## Honest Go / No-Go Gate Before Public Multi-Tenant Launch

- **PASS for Single-Host Evaluation & Controlled Pilot**: Core authorization, cryptography, RBAC, replay defense, audit verification, build, and automated security suites pass.
- **EXTERNAL ACTION REQUIRED Before Public GA**:
  1. **Deploy Updated `firestore.rules`** to Firebase project `gen-lang-client-0280344709` using a project owner account (`firebase deploy --only firestore:rules`), because `DeployRules` requires owner IAM permissions not held by the automated build environment.
  2. **Inject Production Secrets**: Set strong `SENTINEL_CAPABILITY_SECRET`, `SENTINEL_CAPABILITY_ED25519_PRIVATE_KEY`, `SENTINEL_WEBHOOK_SIGNING_SECRET`, `SENTINEL_CORS_ORIGINS`, `SENTINEL_SECURITY_CONTACT`, and set `SENTINEL_ALLOW_DEMO_AUTH=false` + `SENTINEL_REQUIRE_SIGNED_REQUESTS=true`.
  3. **Complete `[OWNER TO COMPLETE]` Legal Fields**: Populate entity name, jurisdiction, DPO/legal contact, and PayPal Business Subscriptions credentials (`PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_WEBHOOK_ID`, `PAYPAL_PLAN_*`) if charging external tenants.
  4. **Cluster Scaling (If Multi-Node)**: Swap `AtomicFileCapabilityConsumptionStore` and local file key provider for distributed DB/Redis consumption store and Cloud KMS/HSM.
