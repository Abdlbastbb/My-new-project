# SENTINEL Documentation

**SENTINEL** is an autonomous AI agent security control plane combining pre-execution policy evaluation, human-in-the-loop approval gates, single-use capability tokens, downstream Policy Enforcement Point (PEP) verification, and hash-chained + HMAC-signed audit trails.

## Navigation Index

| Document | Audience | Purpose |
|---|---|---|
| [`commercial-overview.md`](./commercial-overview.md) | Customers & Technical Partners | Executive positioning, target enterprise use cases, implemented capabilities, and deployment scope. |
| [`product-capability-matrix.md`](./product-capability-matrix.md) | Evaluators & Architects | Strict 3-tier breakdown: verified codebase capabilities vs. single-host bounds vs. external dependencies. |
| [`pricing-and-onboarding.md`](./pricing-and-onboarding.md) | Buyers & Onboarding Teams | Proposed SaaS plan tiers, phased customer onboarding guide, and live PEP + agent demo walkthrough. |
| [`competitive-landscape.md`](./competitive-landscape.md) | Product & Security Strategy | Architectural positioning vs. IAM, API gateways, LLM prompt firewalls, and frameworks (facts vs. assumptions). |
| [`investor-and-due-diligence.md`](./investor-and-due-diligence.md) | Investors & Technical Auditors | Executive narrative, technical due diligence verification table, and genuine gap-based roadmap. |
| [`threat-model.md`](./threat-model.md) | Security Engineers & Auditors | Trust boundaries, attacker profiles, T1–T7 attack vectors/mitigations, and residual deployment risks. |
| [`architecture.md`](./architecture.md) | Security Architects | Execution pipeline, gateway boundaries, persistence model, and state machines. |
| [`quickstart.md`](./quickstart.md) | Platform & Backend Engineers | Boot local control plane, register an agent, execute a protected action, verify audit chain. |
| [`api-guide.md`](./api-guide.md) | Integration Engineers | Authenticated HTTP contracts, RBAC requirements, capability checks, and error codes. |
| [`sdk-guide.md`](./sdk-guide.md) | AI Application Developers | `SentinelAgentClient`, `createProtectedResourcePep`, `SentinelClientError`, LangChain/LangGraph guards. |
| [`agent-examples.md`](./agent-examples.md) | Developers & Evaluators | Walkthrough of `/examples/*` including downstream Node.js PEP enforcement. |
| [`security-model.md`](./security-model.md) | Security Auditors | Cryptographic guarantees, RBAC matrix, tenant isolation, replay & drift protections. |
| [`policy-guide.md`](./policy-guide.md) | SecOps & Policy Authors | Fail-closed categories, glob patterns, UTC windows, behavioral risk, and dry-run simulation. |
| [`deployment-guide.md`](./deployment-guide.md) | SRE / DevOps | Environment variables, Firestore setup, atomic state snapshots, and production hardening. |
| [`release-notes.md`](./release-notes.md) | Release Managers & SRE | `v1.0.0-rc.1` summary, backup/rollback procedures, monitoring targets, and Go/No-Go gate. |
| [`security-disclosure.md`](./security-disclosure.md) | Security Researchers & Operators | RFC 9116 `/.well-known/security.txt` setup and coordinated vulnerability reporting. |
| [`privacy-notice.md`](./privacy-notice.md) | Legal & Evaluators | Technical data-processing disclosure template (`[OWNER TO COMPLETE]` fields marked). |
| [`terms-of-service.md`](./terms-of-service.md) | Legal & Buyers | Evaluation terms, single-host boundaries, and commercial prerequisites (`[OWNER TO COMPLETE]`). |
| [`known-limitations.md`](./known-limitations.md) | Security & Architecture Review | Explicit non-goals, single-instance locking/state boundaries, and dependency advisories. |
| [`troubleshooting.md`](./troubleshooting.md) | On-Call & Developers | Diagnosing HTTP `401`/`403`/`409`/`429`, UTC validation errors, and offline Firestore notices. |

