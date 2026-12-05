# SENTINEL — Commercial & Technical Product Overview

**Positioning:** Security Infrastructure for the Autonomous AI Era  
**Core Mandate:** *NO VALID AUTHORITY. NO EXECUTION.*

---

## Executive Summary

Organizations deploying autonomous AI agents and automated workflows face an execution-authority problem: existing identity systems authenticate *users*, while LLM wrappers prompt-filter *text*, neither of which cryptographically governs what a software agent is permitted to execute against a treasury API, production database, or sensitive data export.

**SENTINEL** provides an execution security control plane and cryptographic enforcement protocol (`SOEP-1.0`) designed to sit between autonomous agents and protected enterprise resources. Every sensitive operation must pass deterministic policy evaluation, least-privilege capability checks, optional human-in-the-loop approval, and short-lived single-use Ed25519 capability verification at the target resource boundary before execution occurs.

---

## Core Capabilities Implemented

1. **Deterministic Authorization & Fail-Closed Governance (`ALLOW` / `DENY` / `REQUIRE_APPROVAL`)**
   - Protected action categories (`financial_tx`, `data_export`, `credential_access`, `code_exec`, `system_config`, `external_api`) fail closed unless explicitly authorized.
   - Evaluates tenant boundaries, cross-organization resource ownership isolation, explicit permissions, environment restrictions, IP allowlists, UTC time windows, per-call cost ceilings, and structured decision explanations (`DecisionExplanation`).
   - Enforces monotonic capability narrowing for delegated child requests (`403 DELEGATION_SCOPE_EXCEEDED`).

2. **Human-in-the-Loop Approval Workflow & Drift Protection**
   - Elevated or policy-gated operations pause cleanly (`202 APPROVAL_REQUIRED`) until an authorized operator approves or rejects.
   - Executions are cryptographically bound to `requestDigest` and matched `policyVersion`; post-approval parameter tampering returns `403 POST_APPROVAL_TAMPER_DETECTED`, and policy updates invalidate stale approvals (`409 POLICY_DRIFT_REAUTH_REQUIRED`).

3. **Cryptographic Single-Use Capability Enforcement (`SOEP-1.0`)**
   - Control plane mints short-lived asymmetric **Ed25519 (`EdDSA`) `sentinel-cap+jwt`** capability tokens bound to `aud`, `sub`, `orgId`, `toolName`, `targetResource`, and canonical SHA-256 `operationParamsDigest` (including transfer amounts, destinations, and `transactionReference`).
   - Downstream microservices verify signatures locally against public JWKS (`/.well-known/sentinel-jwks.json`) and consume each capability's `jti` atomically via `/api/v1/gateway/verify-capability` using audience-scoped Service Identities (`snt_srv_*`).
   - Replaying a consumed token fails closed (`409 CAPABILITY_REPLAY_DETECTED`), individual capabilities and signing keys can be revoked online, and claim storage outages fail closed (`503`).

4. **Drop-In Developer SDK & Domain PEP Adapters**
   - TypeScript client (`SentinelAgentClient`) plus Express middleware and 5 domain-specific Policy Enforcement Point guards (`createRestApiPepGuard`, `createDatabaseOperationGuard`, `createFinancialTransactionGuard`, `createFileExportGuard` with symlink/traversal jail, and `createBusinessOperationGuard`).
   - Reference integrations for custom HTTP agents, LangChain tools, LangGraph approval checkpoints, and n8n workflows.

5. **Tamper-Evident Audit Evidence & Security Intelligence**
   - Canonical v2 SHA-256 hash-chained audit records signed with server HMAC-SHA256 (`entryMac`), exportable per execution (`GET /api/v1/audit/evidence/:executionId`) and verifiable (`POST /api/v1/audit/verify`).
   - Real-time security correlation automatically raises correlated incidents on forged signatures, replay attempts, parameter tampering, or suspicious multi-step cross-agent behavior.

---

## Target Customers & High-Value Use Cases

| Segment | Primary Risk Addressed | SENTINEL Enforcement Pattern |
|---|---|---|
| **FinTech & Corporate Treasury Teams** | Unbounded AI-initiated payouts, vendor transfers, and account reconciliation errors | `createFinancialTransactionGuard` + `APPROVAL_REQUIRED` cost thresholds + parameter-bound `amountUsd` / `transactionReference` checks |
| **SaaS & Enterprise Engineering Platforms** | Autonomous coding, ops, and support agents touching customer databases or internal APIs | Scoped agent allowlists (`allowedPermissions`, `allowedResourcePatterns`), DB row limits, and `snt_srv_*` PEP middleware |
| **Data & Compliance Organizations** | Uncontrolled bulk PII exports, path-traversal file writes, or cross-tenant data access | Cross-org ownership checks (`RESOURCE_OWNERSHIP_MISMATCH`), `createFileExportGuard` path confinement, and verifiable audit evidence bundles |

---

## Deployment Profiles & Operational Honesty

- **Single-Host Evaluation & Self-Hosted Pilot (Current Release):** Runs as a self-contained Node.js + Express control plane with Vite SPA console, Firebase Authentication/Firestore tenant sync (plus local sandbox `?autostart=1`), POSIX atomic JTI claim locking (`AtomicFileCapabilityConsumptionStore`), and local Ed25519 software key ring (`LocalEd25519KeyProvider`).
- **Clustered Production Prerequisites:** Multi-node horizontal scaling requires plugging external distributed lock/JTI storage (PostgreSQL `UNIQUE` or Redis `SET NX`), Cloud KMS / HSM signing (`SENTINEL_KEY_PROVIDER_MODE=cloud_kms|hsm` fails closed when unconfigured), VPC/mTLS network isolation so agents cannot bypass PEPs directly, and WORM/SIEM export for immutable regulatory retention. See [`known-limitations.md`](./known-limitations.md) and [`deployment-guide.md`](./deployment-guide.md) for exact scope boundaries.
