# Competitive Landscape & Architectural Positioning

This document compares **SENTINEL** against adjacent security and AI infrastructure categories. All descriptions of SENTINEL reflect verified behavior in this repository; category comparisons describe general architectural paradigms and market assumptions (marked explicitly as assumptions where non-repo external products are discussed).

---

## 1. Where Existing Tools Stop

| Category | Representative Examples (Architectural Paradigm) | Primary Strength | Execution-Authority Gap for Autonomous AI Agents |
|---|---|---|---|
| **Human IAM & Workforce IdPs** | Okta, Auth0, Microsoft Entra ID | Authenticates humans and SSO sessions; manages static OAuth scopes / OIDC tokens. | Optimized for coarse user/app sessions (`30m–24h`). Does not bind short-lived tokens to canonical SHA-256 **tool operation parameters** (e.g., exact payout amount & beneficiary), evaluate multi-agent behavioral drift, or enforce single-use consumption at arbitrary internal tools. |
| **API Gateways & Service Meshes** | Kong, Envoy, AWS API Gateway | Rate limiting, TLS termination, JWT validation, ingress routing. | Sees HTTP verbs and coarse paths (`/payout`), not autonomous agent semantics (agent status kill-switch, prompt/tool action categories, two-stage human approval holds returning HTTP 202, or post-approval parameter tampering checks). |
| **LLM Prompt Firewalls & Text Guardrails** | Lakera, NeMo Guardrails, AWS Bedrock Guardrails | Scans prompts and completions for PII, toxicity, or prompt injection strings. | Operates probabilistic checks on **unstructured text before or around the model**, not cryptographic authorization at the **downstream resource execution boundary** (PEP). If an agent still invokes a tool or receives injected parameters, a text firewall cannot cryptographically stop downstream side effects on its own. |
| **Agent Frameworks & Workflow Tools** | LangChain, LangGraph, n8n | Orchestrates chains, tool graphs, retries, and developer ergonomics. | Execution frameworks sit *inside* the agent's own trust boundary. Human-in-the-loop checkpoints inside LangGraph/n8n remain coupled to workflow memory unless backed by an external control plane issuing verifiable tokens to independent resource services. |

---

## 2. How SENTINEL Complements & Differs

SENTINEL occupies the **Execution Authority & Policy Enforcement Layer (`SOEP-1.0`)** between orchestration frameworks and sensitive business systems:

1. **Protocol-Level Binding (`operationParamsDigest` + `Ed25519` JTI):**
   Instead of trusting bearer OAuth tokens reused across arbitrary calls, SENTINEL binds each approved execution to canonical operation parameters, target audience (`aud`), and policy version (`v`), requiring atomic single-use consumption (`jti`) at the protected resource PEP.
2. **Fail-Closed Deterministic Governance + Human Gates:**
   High-risk categories (`financial_tx`, `data_export`, `credential_access`, `code_exec`, `system_config`, `external_api`) fail closed without an active matching rule. Human approvals freeze exact `requestDigest` hashes and auto-invalidate (`409 POLICY_DRIFT_REAUTH_REQUIRED`) if policies tighten before execution.
3. **Composable with Frameworks & IdPs:**
   - **With IdPs:** Humans authenticate to SENTINEL via Firebase Auth (federating Google/enterprise identity) with `viewer`/`operator`/`admin` RBAC.
   - **With Frameworks:** Reference wrappers (`examples/langchain-tool-guard.ts`, `examples/langgraph-node-guard.ts`, `examples/n8n-workflow.json`) drop into existing agent stacks without rewriting orchestration logic.

---

## 3. Verified Facts vs. Market Assumptions

| Statement | Classification | Basis |
|---|---|---|
| SENTINEL validates Ed25519 signatures, canonical `operationParamsDigest`, policy drift, `jti` single-use replay protection, and hash-chained + HMAC audit logs end-to-end. | **Verified Repo Fact** | Verified across `server.ts`, `src/sdk/*`, `server/capability/*`, and automated tests. |
| SENTINEL's current default runtime uses single-host JSON + POSIX atomic file locking (`distributedSafeAcrossNodes: false`) and software Ed25519 keys unless external adapters/env config are attached. | **Verified Repo Fact** | Reported directly via `GET /api/v1/infrastructure/status` and `docs/known-limitations.md`. |
| Enterprises moving agents from read-only copilots into financial, DB, and SaaS mutation workflows will require dedicated execution-boundary governance separate from LLM prompt filters. | **Strategic Market Assumption** | Design thesis inferred from enterprise security architecture principles; not backed by third-party analyst survey metrics or claimed customer revenue. |
| Incumbent API gateways and LLM guardrail vendors may add agent-scoped capability protocols or acquire point tools over the next 12–24 months. | **Competitive Risk Assumption** | Standard market evolution risk; drives SENTINEL's focus on open discovery (`SOEP-1.0` + JWKS) and drop-in domain PEP adapters (`REST`, `DB`, `Financial`, `Confined FS`). |
