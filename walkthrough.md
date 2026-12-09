# Security Summary

**Reviewed Files**: 11 (`server.ts`, `server/billing/billingService.ts`, `src/lib/sentinelEngine.ts`, `src/lib/sentinelStore.tsx`, `firestore.rules`, `firebase-blueprint.json`, `security_spec.md`, `vite.config.ts`, `package.json`, `bun.lock`, and test suites)
**Issues Resolved**: 15 Fixed, 1 Needs Follow-Up (upstream transitive dependency)

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Category Inference & Unmatched Egress | `server.ts`, `src/lib/sentinelEngine.ts` | `927`, `766` | Compound read-prefixed mutating tools (such as `stripe.get_refund` or `iam.get_grant_role`), secret path aliases (`prod/credentials`), and unmapped tools could classify as `data_read`, and `external_api` did not fail closed without an explicit policy. | High | Fixed | Split read-only vs. mutating tool verb patterns, broadened financial/credential/compute/config path detection, defaulted non-read or external tools to `external_api`, and added `external_api` to `FAIL_CLOSED_PROTECTED_CATEGORIES`. |
| Policy Drift at Execution Start & PEP | `server.ts` | `1007`, `1782`, `2436`, `2627` | `/gateway/executions/:id/start` and `/gateway/verify-capability` did not run full live behavioral + governance re-evaluation across all active org/agent rules, and `/approvals/:id/execute` did not capture/carry execution cost. | High | Fixed | Added `evaluateLiveExecutionPolicyDrift` checking bound policy state, version drift, UTC windows, behavioral risk, and live governance decisions on `/approvals/:id/execute`, `/executions/:id/start`, and `/verify-capability`. |
| Sync Credential & Approval Tampering | `server.ts` | `1295` | Non-reset `/gateway/sync` payloads could supply altered agent key hashes or overwrite existing approval fields (`executionOutcome`, `toolName`, `expiresAtMs`) via client payloads. | High | Fixed | Locked existing agent credentials (`apiKeyPrefix`, `apiKeyHash`, `keyRevoked`, `credentialExpiresAtMs`) and locked existing decided/pending approvals against mutation during `/gateway/sync`; restricted new `/sync` approvals to `pending` without receipts. |
| Key Generation Tenant & Role Check | `server.ts`, `src/lib/sentinelStore.tsx` | `1278`, `1158` | `POST /api/v1/keys/generate` accepted dashboard auth without requiring an `orgId` or operator membership check in the target workspace. | Medium | Fixed | Required a valid `orgId` plus `operator` role in `resolveDashboardOrg`, and updated `registerAgent` in `sentinelStore.tsx` to include `orgId`. |
| Dead Capability Token Exposure | `server.ts` | `1874` | `POST /api/v1/approvals/:approvalId/execute` returned an already-consumed `capabilityToken` in the HTTP response body. | Low | Fixed | Removed `capabilityToken` from the `/approvals/:id/execute` response payload. |
| Capability Inspection Role Check | `server.ts` | `2512` | Dashboard callers using `POST /api/v1/gateway/verify-capability` with `consume: false` bypassed the `operator` role requirement. | Medium | Fixed | Enforced `operator` permission via `resolveDashboardOrg` on all dashboard capability verification calls regardless of `consume`. |
| Audit Chain Fail-Open & Demo Reset | `server.ts`, `src/lib/sentinelStore.tsx` | `383`, `2948`, `1677` | `POST /api/v1/audit/verify` defaulted `requireMac` to `false`, the demo seed lacked server-side v2 HMAC signatures, audit log trimming could pop the genesis link, and the UI only verified the local client cache. | High | Fixed | Defaulted `requireMac` to `true`, signed demo seed chains with server HMACs, preserved the genesis record when capping retained audit entries at 5,000, and updated `verifyAuditIntegrity` to verify against `/api/v1/audit/verify`. |
| Outbound Webhook SSRF & Redirects | `server.ts` | `1088`, `2987`, `3418` | Integration test/validation endpoints lacked async DNS resolution checks against private/reserved IPs, and DLQ retry delivery followed HTTP redirects that could bounce to internal hosts. | High | Fixed | Added `validateOutboundWebhookUrl` with `dns.lookup(..., { all: true })` private-range blocking across test/validation routes, and set `redirect: 'manual'` rejecting 3xx responses on DLQ retries. |
| Runtime Activity Event Persistence | `server.ts` | `120` | Runtime snapshots omitted `orgState.events`, clearing gateway telemetry activity across restarts. | Low | Fixed | Persisted `events` in runtime snapshots and restored them per organization on gateway initialization. |
| Firestore Rules Evidence & Decider Checks | `firestore.rules`, `firebase-blueprint.json` | `233`, `377`, `421` | Firestore client rules did not block forged v2/MAC/receipt fields on `auditLogs` creates, did not enforce lowercase 64-hex digests, and did not verify `decidedByUid`, approval expiry, or strict receipt format (`^rcp_[0-9a-f]{12}$`). | Medium | Fixed | Restricted client `auditLogs` creates from supplying `entryMac`, `canonicalVersion: 2`, or execution evidence fields; required 64-hex hash formats; bound `decidedByUid`, expiry window, `resolvedByUid`, and `^rcp_[0-9a-f]{12}$` receipt format. |
| Host Header Injection in Billing Origin URLs | `server.ts` | `5503` | `resolveAppOriginUrl` trusted an arbitrary incoming `Host` header when building billing checkout and portal return URLs if `APP_URL` was unset. | Medium | Fixed | Validated `APP_URL` strictly, restricted dynamic `Host` acceptance to valid loopback hosts or explicitly allowlisted origins in `ALLOWED_ORIGIN_HOSTS`, and added a safe `127.0.0.1` fallback. |
| Unthrottled Public Billing & Webhook Endpoints | `server.ts` | `400`, `5589`, `5905` | Public `/api/v1/billing/catalog`, `/api/v1/billing/preview`, and `/api/v1/billing/webhooks/:provider` accepted unlimited unauthenticated request bursts. | Medium | Fixed | Added per-IP sliding-window rate limiters (`120/60s` public catalog/preview, `300/60s` webhooks) returning HTTP `429` with `Retry-After` and `BILLING_RATE_LIMITED`. |
| Emergency Bulk Containment Gateway Desync | `src/lib/sentinelStore.tsx` | `2857` | `bulkSetAgentStatus` updated only local UI/Firestore state without calling the gateway `/revoke` or `/status` endpoints, leaving paused/revoked agents active at the server gateway until later sync. | High | Fixed | Updated `bulkSetAgentStatus` to call `/api/v1/agents/:id/revoke` or `/api/v1/agents/:id/status` on the server first and apply local/Firestore containment only for agents confirmed by the gateway. |
| Synthetic Proration Invoice in Live Billing Mode | `server/billing/billingService.ts` | `764` | Immediate plan changes created local synthetic `prorate_*` invoices even when `sub.provider === 'paddle'`, risking divergence from authoritative Paddle transaction webhooks. | Medium | Fixed | Restricted synthetic proration invoice creation to non-Paddle simulation mode so live Paddle invoices project exclusively from signed Paddle webhook transactions. |
| Missing COOP & CSP Baseline Headers | `server.ts` | `1415` | Express responses omitted `Cross-Origin-Opener-Policy`, `Content-Security-Policy` base/object directives, and conditional HSTS headers. | Low | Fixed | Added `Cross-Origin-Opener-Policy: same-origin-allow-popups`, `Content-Security-Policy: base-uri 'self'; object-src 'none'`, and conditional `Strict-Transport-Security` without breaking iframe or popup flows. |
| Upstream Transitive gRPC Package | `package.json`, `bun.lock` | `—` | `bun audit` flags two advisories in transitive `@grpc/grpc-js@1.9.16` pulled by `firebase` / `firebase-admin` Firestore Node bindings (`firebase@13.4.0` and `firebase-admin@14.5.1` are already current). This server uses `firebase-admin/auth` over HTTPS and the browser Firestore SDK rather than Node gRPC Firestore. | Low | Needs Follow-Up | Upgrade `firebase` / `firebase-admin` once Google ships a release pinning `@grpc/grpc-js >= 1.13.6` without breaking transitive bindings. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Fail-Closed Execution Gateway | `server.ts`, `src/lib/sentinelEngine.ts` | Every protected category (`data_export`, `financial_tx`, `credential_access`, `code_exec`, `system_config`, `external_api`) requires an explicit enabled allow/approval policy and re-evaluates live policy state at request, approval dispatch, start, and PEP verification. |
| Cryptographic Request & Capability Binding | `server.ts`, `src/sdk/sentinelClient.ts` | Agent credentials use SHA-256 hash verification with timing-safe checks, single-use replay nonces, canonical request digests, and HMAC-signed short-lived single-use `capabilityToken` JTI consumption at the Protected Resource PEP. |
| Tenant & Role Isolation | `server.ts`, `firestore.rules` | Every control-plane API validates workspace membership (`viewer` / `operator` / `admin`) against verified Firebase ID tokens (or explicit dev-only demo mode disabled by default in production), mirrored by fail-closed Firestore security rules. |
| Tamper-Evident Audit Chain | `server.ts`, `src/lib/sentinelStore.tsx` | Server audit commits use canonical v2 JSON SHA-256 chaining paired with server-secret HMAC (`entryMac`) and immutable execution receipts verified by `POST /api/v1/audit/verify`. |
| Outbound Webhook SSRF Guard | `server.ts` | Webhook URL validators block private/loopback/link-local IPv4/IPv6 ranges, perform DNS resolution checks before dialing, and refuse HTTP 3xx redirects. |
| Origin Binding, Headers & Billing Rate Limits | `server.ts`, `server/billing/billingService.ts` | Checkout/portal redirects validate allowlisted origins, public billing/webhook routes enforce sliding-window rate limits, live Paddle invoices derive solely from signed webhooks, and baseline COOP/CSP/nosniff headers protect browser sessions. |

## PoC Verification

### Disguised Tool & Unmatched Egress Category Bypass

#### Summary
| Field | Value |
|---|---|
| Issue Type | Policy Categorization & Fail-Open Bypass |
| Impact | High |
| Affected File | `server.ts:927`, `src/lib/sentinelEngine.ts:766` |
| Test Scenario | Agent sends `actionCategory: "data_read"` with `toolName: "stripe.get_refund"` or `toolName: "custom.read"` targeting `"prod/credentials"`, or sends unmatched `toolName: "webhook.dispatch_unmatched"` as `"external_api"`. |

#### How It Was Fixed
Compound tool names that combine a read prefix with a mutating verb now classify according to the mutating verb, resource aliases such as `prod/credentials` map to `credential_access`, unmatched non-read tools default to `external_api`, and `external_api` is enforced in `FAIL_CLOSED_PROTECTED_CATEGORIES`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Payload arrives at `/api/v1/gateway/authorize`, `/api/v1/gateway/executions`, or `/api/v1/events/ingest`. | Enters category validation |
| 2 | `validateSubmittedActionCategory` (`server.ts:986`) calls `inferCategoryFromAction` (`server.ts:927`), detecting `refund` / `credentials` and rejecting mismatch against `data_read`. | **Blocked (`403 CATEGORY_MISMATCH`)** |
| 3 | Unmatched `webhook.dispatch_unmatched` under `external_api` reaches `evaluateGovernanceDecision` (`src/lib/sentinelEngine.ts:1046`), which hits `FAIL_CLOSED_PROTECTED_CATEGORIES.has('external_api')`. | **Blocked (`403` Fail-closed)** |

#### Conclusion
**Fix Verified** - Neither disguised compound tool verbs nor unmapped external actions can downgrade or bypass policy checks.

### Mid-Flight Policy Drift After Start / Approval

#### Summary
| Field | Value |
|---|---|
| Issue Type | Time-of-Check to Time-of-Use Authorization Gap |
| Impact | High |
| Affected File | `server.ts:1007`, `server.ts:2436`, `server.ts:2627` |
| Test Scenario | Agent starts an execution and obtains a valid `capabilityToken`; an administrator immediately adds an org-wide `deny` policy before the agent reaches the Protected Resource PEP (`/payout` calling `/api/v1/gateway/verify-capability`). |

#### How It Was Fixed
Extracted `evaluateLiveExecutionPolicyDrift` to check both bound policy version/state and live re-evaluation of all org and agent rules (`evaluateGovernanceDecision`), invoked across `/approvals/:id/execute`, `/gateway/executions/:id/start`, and `/gateway/verify-capability`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Protected Resource PEP submits `capabilityToken` to `POST /api/v1/gateway/verify-capability` (`server.ts:2512`). | Token signature and scope pass initial check |
| 2 | `evaluateLiveExecutionPolicyDrift` (`server.ts:2627`) re-runs behavioral risk and `evaluateGovernanceDecision` against current org policies before consuming the token. | Newly added org `deny` policy matches |
| 3 | Gateway aborts verification with HTTP `409 POLICY_DRIFT_REAUTH_REQUIRED` and PEP rejects the resource mutation. | **Blocked Safely (0 mutations)** |

#### Conclusion
**Fix Verified** - Newly enacted restrictions or policy changes immediately invalidate approved executions and in-flight capabilities before the protected resource acts.

### Gateway Sync Mutation, Role Checks, SSRF & Default Audit MAC Verification

#### Summary
| Field | Value |
|---|---|
| Issue Type | Control-Plane Integrity, Missing Access Check, SSRF & Fail-Open Verification |
| Impact | High |
| Affected File | `server.ts:1278`, `server.ts:1295`, `server.ts:2948`, `server.ts:1088` |
| Test Scenario | Tampered `/gateway/sync` attempts to reset an executed approval to `executionOutcome: "held"` or overwrite an active agent's `apiKeyHash`; un-MAC'd v1 forged logs hit `/audit/verify` without `requireMac`; SSRF URL `http://127.0.0.1:8080/webhook` hits `/integrations/test` and `/integrations/validate-webhook`. |

#### How It Was Fixed
Non-reset `/gateway/sync` ignores credential mutations on existing agents and leaves existing approvals immutable; `/keys/generate` and `/verify-capability` enforce `operator` access; `/audit/verify` defaults `requireMac` to `true`; and `validateOutboundWebhookUrl` enforces DNS resolution against private/loopback IP ranges.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Non-reset `/gateway/sync` (`server.ts:1320`) processes existing agents and approvals, preserving server-stored credentials and skipping mutations on existing approvals. | Replay `/approvals/:id/execute` stays rejected (`403`); forged hash rejected (`401`) |
| 2 | Forged un-MAC'd chain hits `POST /api/v1/audit/verify` (`server.ts:2964`), where `requireMac` defaults to `true` (`req.body?.requireMac !== false`). | **Rejected (`valid: false`)** |
| 3 | Internal/unresolvable webhook URL hits `validateOutboundWebhookUrl` (`server.ts:1088`), checking IPv4/IPv6 CIDR bounds and `dns.lookup`. | **Blocked (`400`)** |

#### Conclusion
**Fix Verified** - Control-plane synchronization, indirect RBAC routes, outbound webhooks, and audit integrity verification all fail closed under adversarial input.

### Billing Origin Spoofing, Endpoint Rate Limiting & Emergency Containment Parity

#### Summary
| Field | Value |
|---|---|
| Issue Type | Redirect Origin Injection, Missing Rate Limits & Control/Gateway Containment Desync |
| Impact | High |
| Affected File | `server.ts:5503`, `server.ts:5589`, `server.ts:5905`, `src/lib/sentinelStore.tsx:2857` |
| Test Scenario | Client sends forged `Host: evil.attacker.com` to `POST /api/v1/billing/checkout`; burst requests hit `GET /api/v1/billing/catalog` above threshold; administrator invokes revoke/status containment on active agents and agents immediately call `POST /api/v1/gateway/authorize`. |

#### How It Was Fixed
`resolveAppOriginUrl` rejects untrusted `Host` headers outside configured loopback or CORS-allowlisted origins, public billing and webhook endpoints enforce per-IP sliding-window limits returning `429 BILLING_RATE_LIMITED`, HTTP responses emit `COOP`/`CSP`/`nosniff` security headers, live Paddle plan changes avoid synthetic local proration invoices, and `bulkSetAgentStatus` commits `/revoke` or `/status` to the gateway before updating workspace state.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `POST /api/v1/billing/checkout` arrives with `Host: evil.attacker.com`; `resolveAppOriginUrl` (`server.ts:5503`) checks `ALLOWED_ORIGIN_HOSTS` and loopback rules. | **Falls back to `http://127.0.0.1:${PORT}` (attacker domain excluded)** |
| 2 | Requests exceeding 120/60s reach `enforceBillingRateLimit` (`server.ts:5589`). | **Blocked (`429 BILLING_RATE_LIMITED` + `Retry-After`)** |
| 3 | `bulkSetAgentStatus` (`src/lib/sentinelStore.tsx:2857`) calls `/api/v1/agents/:id/revoke` and `/status` synchronously before updating local state, followed by agent `/gateway/authorize`. | **Rejected immediately (`403`)** |

#### Conclusion
**Fix Verified** - Forged origin headers cannot poison billing redirects, public billing routes throttle bursts, and bulk agent containment takes immediate effect at the server gateway.

---

## Final Engineering & Commercialization Alignment Delta (2026-12-05)

- **Firestore Blueprint & Security Rules Sync:** Synchronized `firebase-blueprint.json` and `firestore.rules` with policy constraint arrays (`allowedEnvironments`, `allowedIpPrefixes`, `requiredPermissions`), agent permission scopes (`allowedPermissions`), and incident audit target enums (`incident`, `security_response`); validated locally with `npx eslint firestore.rules` (0 warnings/errors). *(Note: Remote rules push to `gen-lang-client-0280344709` requires project-owner IAM permissions and was blocked in this session with caller permission denied.)*
- **Billing, Midnight Dark Polarity & State Hardening:** Re-themed `BillingView.tsx` and `paddleClient.ts` checkout overlays to Midnight SOC dark polarity matching the rest of the console; suppressed synthetic `prorate_*` invoice fabrication for live Paddle subscriptions; fixed `bulkSetAgentStatus` server containment, `runLiveEnforcementVerification` key/JTI parsing, `PermissionsView`/`SettingsView` workspace state hydration, `IntegrationsView` clipboard error handling, `vite.config.ts` ESM `__dirname` replacement, and aligned commercial docs to the 3-plan Paddle catalog (`Starter $39/mo`, `Professional $129/mo or $1,290/yr`, `Company $3,600/yr`).
- **Commercial, Threat & Due-Diligence Documentation:** Authored and synchronized `/docs/threat-model.md`, `/docs/product-capability-matrix.md`, `/docs/competitive-landscape.md`, `/docs/pricing-and-onboarding.md`, `/docs/investor-and-due-diligence.md`, `/docs/terms-of-service.md`, `/docs/privacy-notice.md`, and `/docs/known-limitations.md`.

---

## PayPal Billing Repair, Fail-Closed Checkout & Tenant Isolation Hardening

- **Fail-Closed PayPal Checkout Readiness (`server/billing/providers.ts`, `src/lib/billingDomain.ts`, `src/components/AuthGate.tsx`, `src/components/BillingView.tsx`):** Required `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, and `PAYPAL_WEBHOOK_ID` (plus matched verified plan mappings in `subscriptions_api` mode) before marking any plan `purchasable` or setting `purchasingEnabled: true`. Removed the client blind fallback that allowed Hosted Buttons checkout when `capabilities === null`; unverified or unready plans display as unavailable (`Checkout Temporarily Unavailable`) and cannot launch checkout.
- **Public & Non-Admin Capability Redaction (`server/billing/providers.ts`, `server/billing/billingService.ts`, `server.ts`, `src/components/PayPalHostedButtonPanel.tsx`):** Added `sanitizeCapabilitiesForPublic` to strip `persistenceMode`, `clientSecretConfigured`, `webhookIdConfigured`, `webhookRegistration`, `hostedButtons.buttons`, internal plan mappings, env var names, and raw Hosted Button IDs from `GET /api/v1/billing/catalog` and non-admin billing status responses. Extended `scrubSecretValues` to redact `PAYPAL_WEBHOOK_ID` alongside `PAYPAL_CLIENT_SECRET`, and removed raw Hosted Button IDs and env var diagnostics from pricing/checkout DOM attributes and customer-facing errors.
- **Webhook & Payment Settlement Integrity (`server/billing/providers.ts`, `server/billing/billingService.ts`, `netlify/functions/api.ts`):** Restricted capture/order completion checks to settled `COMPLETED` state (rejecting non-settled `APPROVED` orders and unmapped payment amounts without falling back to `STARTER`), added server-side USD currency & amount validation on `PAYMENT.SALE.COMPLETED`, blocked re-verification of refunded/reversed PayPal orders (`409 PAYMENT_REFUNDED`), normalized `event.isBase64Encoded` request bodies in the Netlify Function wrapper before signature verification, and defaulted unverified webhook catalog status to `'unverified'`.
- **Firestore Tenant Isolation (`firestore.rules`):** Removed hardcoded bootstrap admin email bypass clauses from `firestore.rules` so every tenant collection (`/users`, `/organizations`, `/members`, `/agents`, `/policies`, `/events`, `/approvals`, `/alerts`, `/auditLogs`, `/integrations`, `/subscriptions`, `/invoices`) strictly requires verified UID ownership or verified workspace membership; validated with `npx eslint firestore.rules` and deployed updated Firestore rules.

