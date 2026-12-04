# SENTINEL Documentation

**SENTINEL** is an autonomous AI agent security control plane combining pre-execution policy evaluation, human-in-the-loop approval gates, single-use capability tokens, downstream Policy Enforcement Point (PEP) verification, and hash-chained + HMAC-signed audit trails.

## Navigation Index

| Document | Audience | Purpose |
|---|---|---|
| [`architecture.md`](./architecture.md) | Security Architects | Execution pipeline, gateway boundaries, persistence model, and state machines. |
| [`quickstart.md`](./quickstart.md) | Platform & Backend Engineers | Boot local control plane, register an agent, execute a protected action, verify audit chain. |
| [`api-guide.md`](./api-guide.md) | Integration Engineers | Authenticated HTTP contracts, RBAC requirements, capability checks, and error codes. |
| [`sdk-guide.md`](./sdk-guide.md) | AI Application Developers | `SentinelAgentClient`, `createProtectedResourcePep`, `SentinelClientError`, LangChain/LangGraph guards. |
| [`agent-examples.md`](./agent-examples.md) | Developers & Evaluators | Walkthrough of `/examples/*` including downstream Node.js PEP enforcement. |
| [`security-model.md`](./security-model.md) | Security Auditors | Cryptographic guarantees, RBAC matrix, tenant isolation, replay & drift protections. |
| [`policy-guide.md`](./policy-guide.md) | SecOps & Policy Authors | Fail-closed categories, glob patterns, UTC windows, behavioral risk, and dry-run simulation. |
| [`deployment-guide.md`](./deployment-guide.md) | SRE / DevOps | Environment variables, Firestore setup, atomic state snapshots, and production hardening. |
| [`known-limitations.md`](./known-limitations.md) | Security & Architecture Review | Explicit non-goals, single-instance locking/state boundaries, and dependency advisories. |
| [`troubleshooting.md`](./troubleshooting.md) | On-Call & Developers | Diagnosing HTTP `401`/`403`/`409`/`429`, UTC validation errors, and offline Firestore notices. |
