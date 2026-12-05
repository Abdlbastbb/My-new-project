# Evaluation & Service Terms (Template — Operator Must Review & Complete Legal Fields)

> **Status**: Production Release Candidate (`1.0.0-rc.1`). Organizational legal terms marked `[OWNER TO COMPLETE]` must be finalized by counsel before external commercial onboarding.

## 1. Contracting Entity & Scope

- **Provider Legal Entity**: `[OWNER TO COMPLETE]`
- **Governing Law & Dispute Venue**: `[OWNER TO COMPLETE]`
- **Support / Legal Contact**: `[OWNER TO COMPLETE]`
- **Product Covered**: SENTINEL Control Plane (`v1.0.0-rc.1`), SDK (`src/sdk/sentinelClient.ts`), and SOEP-1.0 enforcement adapters.

## 2. Deployment & Evaluation Modes

1. **Local Evaluation Sandbox (`SENTINEL_ALLOW_DEMO_AUTH=true`)**:
   - Intended strictly for local single-developer or internal evaluation using seeded sandbox organization data.
   - Must be disabled (`SENTINEL_ALLOW_DEMO_AUTH=false`, default when `NODE_ENV=production`) on internet-facing deployments.
2. **Authenticated Tenant Deployment (Firebase Auth + Cloud Firestore)**:
   - Multi-tenant data access is enforced via Firestore security rules (`firestore.rules`) and server-side RBAC checks (`viewer`, `operator`, `admin`).

## 3. Technical Boundaries & Operator Responsibilities

Customers and self-hosting operators acknowledge the exact technical boundaries documented in [`known-limitations.md`](./known-limitations.md) and [`threat-model.md`](./threat-model.md):
- **Single-Host Runtime Boundary**: Default gateway execution state and POSIX `O_EXCL` capability consumption locks target a single host or shared POSIX filesystem. Multi-node horizontal scaling requires integrating a distributed `CapabilityConsumptionStore` and KMS/HSM key provider.
- **Downstream Enforcement Responsibility**: SENTINEL can only block or authorize tool/resource actions routed through an authenticated SENTINEL gateway client or SOEP-1.0 PEP verifier (`createProtectedResourcePep` / `createExpressPepMiddleware`). Direct static credentials held outside PEPs bypass SENTINEL control.
- **No Unverified Compliance Claims**: SENTINEL does not assert SOC 2, ISO 27001, HIPAA, or FedRAMP certification out of the box; compliance depends on the operator's cloud infrastructure, key custody, WORM audit archival, and organizational controls.

## 4. Commercial Subscriptions (When Enabled)

- Commercial plans (`STARTER`, `PROFESSIONAL`, `COMPANY`) and trial rules are defined in `src/lib/billingDomain.ts`.
- Live payment processing delegates strictly to **Paddle Billing** and requires verified `PADDLE_*` merchant credentials and account approval (`PADDLE_LIVE_APPROVED=true`). Simulated sandbox billing actions are blocked in `NODE_ENV=production`.
