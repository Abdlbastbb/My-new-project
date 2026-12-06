# SENTINEL Commercial Brief, Investor Narrative & Technical Due Diligence Package

> **Integrity Notice:** This document strictly separates **verified engineering capabilities** in the repository from **unvalidated commercial assumptions** and **roadmap items**. SENTINEL does not fabricate live customer logos, ARR, external penetration test certifications, or compliance attestations.

---

## 1. Executive Narrative & Company Thesis

- **Product:** **SENTINEL** — Trust & Execution Security Infrastructure for Autonomous Systems.
- **Core Mandate:** **NO VALID AUTHORITY. NO EXECUTION.**
- **The Problem:** As software teams move AI agents from read-only chat assistants to autonomous actors calling payment APIs, production databases, and SaaS webhooks, two security gaps emerge:
  1. Prompt injection or model reasoning errors inside the agent turn valid static credentials into destructive side effects.
  2. Existing human IAM (OAuth/OIDC) and LLM prompt filters do not cryptographically bind an action's runtime **tool parameters** (`amount`, `beneficiary`, `destination path`) to policy rules, human approvals, and single-use execution receipts at the downstream resource boundary.
- **The Solution:** SENTINEL introduces an execution-authority control plane and open enforcement protocol (`SOEP-1.0`) where every sensitive autonomous action is policy-evaluated, risk-scored, optionally held for digest-bound human sign-off, minted a single-use Ed25519 capability token (`sentinel-cap+jwt`), consumed atomically at the downstream resource PEP, and committed to a hash-chained HMAC audit trail.

---

## 2. Investor Presentation Outline (Fact-Grounded)

1. **Why Now:** Autonomous agent orchestration frameworks (`LangChain`, `LangGraph`, `n8n`, custom MCP/tool callers) are shipping rapidly, creating machine identities with sensitive write privileges inside production apps.
2. **Architectural Differentiation (`SOEP-1.0`):**
   - Control plane acts as Policy Decision Point (PDP); independent resource microservices enforce Policy Enforcement Points (PEPs) without trusting the caller's environment.
   - Parameter-level SHA-256 `operationParamsDigest` binding stops post-approval tampering and confused-deputy execution.
   - Policy-drift detection invalidates in-flight approvals (`409 POLICY_DRIFT_REAUTH_REQUIRED`) whenever security posture tightens.
3. **Product & Developer Ecosystem (Built Today):**
   - Full Express + TypeScript backend control plane & React enterprise security console.
   - TypeScript SDK (`SentinelAgentClient`) + 5 composable PEP guards (`REST`, `DB`, `Financial`, `Confined File Export`, `Business`).
   - Runnable integrations (`examples/langchain-tool-guard.ts`, `examples/langgraph-node-guard.ts`, `examples/n8n-workflow.json`, `examples/nodejs-pep-resource-agent.ts`).
4. **Business Model (Implemented PayPal Business Subscriptions Tiers in `BILLING_PLANS` / `SAAS_PLANS`):**
   - Self-serve developer tier (`Starter $39/mo`), growing-fleet tier (`Professional $129/mo` or `$1,290/yr`), and organization-wide centralized governance (`Company $3,600/yr` annual-only).
   - *Explicit Assumption:* Conversion rates, willingness-to-pay at each tier, and sales cycle length have **not yet been validated in market** and represent commercialization assumptions to be tested with design-partner pilots.

---

## 3. Technical Due Diligence Summary

Auditors and technical evaluators can verify every claim below directly in this repository:

| Diligence Area | Current Implementation Evidence | Verification Path |
|---|---|---|
| **Authentication & RBAC** | Firebase ID token validation (`server.ts`) + Firestore tenant rules (`firestore.rules`) enforcing `viewer < operator < admin`; demo auth disabled by default in production (`SENTINEL_ALLOW_DEMO_AUTH !== 'true'`). | `npx eslint firestore.rules`; `tests/securityCore.e2e.ts` |
| **Cryptography & Key Management** | SHA-256 + `timingSafeEqual` agent keys (`snt_*`), audience-bound service identities (`snt_srv_*`), Ed25519 (`EdDSA`) capability tokens via `node:crypto`, JWKS discovery (`/.well-known/sentinel-jwks.json`), fail-closed `cloud_kms`/`hsm` provider checks (`503`). | `server/crypto/keyProvider.ts`; `server/crypto/keyProvider.test.ts` |
| **Replay, TOCTOU & Tamper Resistance** | POSIX atomic `O_CREAT \| O_EXCL` + `fsyncSync` single-use JTI store, `requestDigest` + `operationParamsDigest` checks, policy drift checks across `/execute`, `/start`, `/verify-capability`. | `server/capability/consumptionStore.ts`; `tests/capabilityPep.security.ts`; `tests/adversarial.security.ts` |
| **Audit Chain & Evidence Bundles** | Canonical JSON v2 SHA-256 hash chaining + HMAC-SHA256 `entryMac`, genesis preservation, strict `/audit/verify` defaulting to `requireMac: true`, exportable evidence verification. | `POST /api/v1/audit/verify`; `tests/trustInfrastructure.security.ts` |
| **Automated Test Coverage** | Unit suites (`sentinelEngine`, `securityIntelligence`, `billingDomain`, `sentinelClient`, `capabilityService`, `keyProvider`) + end-to-end security & adversarial suites (`tests/*.ts`). | `npx tsx --test ...` and `npx tsx tests/*.ts` |
| **SSRF, XSS & Export Safety** | HTTPS + DNS private-CIDR SSRF guard + manual 3xx redirect rejection on webhooks; formula sanitization (`=`, `+`, `-`, `@`) on CSV exports; zero `dangerouslySetInnerHTML` / `eval`. | `server.ts` (`validateOutboundWebhookUrl`); `src/lib/reportExport.ts` |

---

## 4. Genuine Gap-Based Engineering & Commercial Roadmap

Rather than generic milestones, the roadmap prioritizes closing real technical and operational gaps documented in [`known-limitations.md`](./known-limitations.md) and [`threat-model.md`](./threat-model.md):

### Phase A — Distributed Multi-Node & External Trust Backends (Production Cluster Readiness)
1. **Distributed `CapabilityConsumptionStore` & `DistributedCoordinator`:** Implement PostgreSQL (`UNIQUE (jti)` constraint) and Redis (`SET NX PX` + Lua atomic revocation) adapters behind `server/infrastructure/interfaces.ts` so horizontal multi-replica gateways maintain `distributedSafeAcrossNodes: true`.
2. **Concrete KMS / HSM `CryptographicKeyProvider` Drivers:** Wire AWS KMS / GCP Cloud KMS asymmetric Ed25519/ECDSA or PKCS#11 HSM adapters into `server/crypto/keyProvider.ts` (`hardwareBacked: true`).
3. **Immutable WORM `AuditAnchorProvider`:** Implement an S3 Object Lock (Compliance Mode) + SIEM batch anchor exporter so audit receipts carry cryptographic proof of external immutable archival (`immutableWormBacked: true`).

### Phase B — Ecosystem Expansion & Enterprise Go-Live
4. **Native Python & Go PEP SDKs:** Port `SentinelAgentClient` and `SOEP-1.0` Ed25519 JWKS + `operationParamsDigest` verifier into PyPI (`sentinel-sdk`) and Go modules for Python-native agent backends.
5. **Live Merchant Billing & Telemetry Usage Metering:** Wire approved production `PAYPAL_*` keys (`PAYPAL_ENVIRONMENT=production`, `PAYPAL_CHECKOUT_ENABLED=true`, PayPal `P-...` Plan IDs) and automate quota enforcement telemetry against workspace plan ceilings.
6. **External Security Audit & Design-Partner Pilots:** Conduct an independent third-party cryptographic/application penetration test on `SOEP-1.0`, publish a signed security assessment summary, and run 3–5 scoped enterprise design-partner pilots (FinTech/ops workflows) to validate pricing and latency SLAs under production load.
