# Pricing Model, Customer Onboarding & Live Product Demonstration

---

## 1. Proposed SaaS Plan Structure (`SAAS_PLANS` in `src/lib/sentinelEngine.ts`)

SENTINEL structures workspace entitlement tiers cleanly around autonomous fleet size, governed event volume, audit log retention, and compliance/integration depth. All self-serve paid tiers include a **7-day free trial** and **20% annual billing discount** (calculated dynamically via `computePlanPricing` in `src/lib/billingDomain.ts`), backed by webhook-verified provider adapters (`Paddle`, `Stripe`, `PayPal` in `server/billing/providers.ts`).

| Plan Tier | Monthly List Price | Registered Agents | Monthly Guarded Events | Audit Retention | Target Buyer & Core Entitlements |
|---|---|---|---|---|---|
| **Starter (`STARTER`)** | `$29 / mo` | Up to `5` agents | `50,000 / mo` | `30 days` | Individual engineers & pilot security evaluations: core policy engine, behavioral risk scoring, 5 RBAC seats. |
| **Professional (`PROFESSIONAL`)** | `$79 / mo` | Up to `25` agents | `500,000 / mo` | `90 days` | Growing AI engineering teams: two-stage human approval workflows, TTL locks, CSV/PDF exports, LangChain / LangGraph / n8n connectors. |
| **Business (`BUSINESS`)** | `$199 / mo` | Up to `150` agents | `3,000,000 / mo` | `365 days` | Production AI fleets: multi-agent emergency kill switch, attack-path analysis, server-MAC audit explorer, SSRF-guarded Slack & PagerDuty alert webhooks. |
| **Enterprise (`ENTERPRISE`)** | `Custom pricing` | `Unlimited` (soft cap `10,000`) | `Unlimited volume` | `2,555 days` (7 yrs) | Regulated organizations: multi-environment isolation, custom SIEM streaming, dedicated KMS/HSM key custody & bespoke deployment SLAs. |

*Note on Commercial Status:* These pricing tiers define the implemented subscription domain model and console plan entitlements (`BillingView.tsx`). Hosted commercial transactions require configuring live `Paddle`, `Stripe`, or `PayPal` merchant credentials per [`deployment-guide.md`](./deployment-guide.md).

---

## 2. Customer Onboarding Flow (Self-Hosted Pilot or Tenant Workspace)

### Phase 1: Workspace Provisioning & Identity (Day 0 — ~5 minutes)
1. Boot the SENTINEL control plane (`npm run dev` locally or container image behind HTTPS).
2. Authenticate via **Google Sign-In** (backed by Firebase Authentication + tenant-isolated `firestore.rules`) or evaluate locally in Sandbox Mode (`?autostart=1` with `SENTINEL_ALLOW_DEMO_AUTH=true` in non-production environments).
3. Under **Organization & Settings**, confirm spend limits, rate limit per agent, approval TTL, and configured alert webhooks (`/.well-known/security.txt` contact metadata + Slack/PagerDuty HTTPS endpoints).

### Phase 2: Define Fail-Closed Policies & Least-Privilege Agents (Day 1)
1. Under **Agent Fleet**, register each autonomous worker (e.g., `treasury-payout-agent`), specifying explicit `allowedCategories`, `allowedToolPatterns`, `deniedToolPatterns`, `allowedResourcePatterns`, and `allowedPermissions` (`[]` defaults to fail-closed). Store the issued `snt_live_*` key in your agent secrets manager.
2. Under **Policies & Simulator**, create rules restricting high-risk categories (`financial_tx`, `data_export`) by environment (`production`), IP prefix allowlist, UTC operating window, and cost threshold (`> $500` -> `require_approval`).
3. Validate rules in the **Dry-Run Policy Simulator** tab without mutating production logs.

### Phase 3: Bind Downstream Protected Resources (`SOEP-1.0` PEP)
1. Under **Resource Enforcement & PEPs**, register an audience-bound **Service Identity** (`snt_srv_*`) scoped strictly to your downstream microservice audience (e.g. `treasury-payout-service`).
2. Wrap your sensitive endpoint with `createExpressPepMiddleware` or `createFinancialTransactionGuard` / `createDatabaseOperationGuard` / `createFileExportGuard` from `src/sdk/enforcementAdapters.ts`.
3. Ensure the protected database or payout API sits inside a private network/VPC/mTLS boundary so autonomous agents cannot reach it without traversing the PEP.

---

## 3. End-to-End Product Demonstration Script (Runnable Against Repo)

The repository includes an executable end-to-end demonstration pairing an autonomous agent client (`SentinelAgentClient`) with a protected payout microservice (`createFinancialTransactionGuard`):

### Automated Scripted Demo (`examples/nodejs-pep-resource-agent.ts`)
1. **Start the control plane** (`PORT=3000 SENTINEL_ALLOW_DEMO_AUTH=true npm run dev`).
2. **Run the PEP + Agent demonstration:**
   ```bash
   npx tsx examples/nodejs-pep-resource-agent.ts
   ```
3. **What the demo proves live:**
   - **Step 1 — Health & Protocol Discovery:** Verifies `GET /.well-known/sentinel-enforcement-protocol.json` and `GET /.well-known/sentinel-jwks.json`.
   - **Step 2 — Denied Baseline:** Attempts an unpermitted or out-of-scope action -> fails closed (`403`).
   - **Step 3 — Policy-Held Approval (`202 APPROVAL_REQUIRED`):** Agent submits `stripe.payout` above threshold -> gateway freezes canonical `requestDigest` and waits for human approval.
   - **Step 4 — Operator Sign-Off & Single-Use Ed25519 Capability Mint:** Operator approves -> agent calls `/start` -> gateway mints single-use `sentinel-cap+jwt` (`jti`) bound to `operationParamsDigest`.
   - **Step 5 — Downstream PEP Verification & Replay Rejection:** Protected payout service verifies Ed25519 signature via JWKS, consumes `jti` via `POST /api/v1/gateway/verify-capability` using `snt_srv_*`, executes transfer once, and rejects a replay attempt (`409 CAPABILITY_REPLAY_DETECTED`) + tampered parameter attempt (`403 CAPABILITY_PARAMS_MISMATCH`).
   - **Step 6 — Audit Evidence Verification:** Console operator inspects **Execution Control -> Inspect Evidence** and clicks **Verify Evidence Cryptographically**, confirming hash chain, `entryMac`, Ed25519 `kid`, and `operationParamsDigest`.
