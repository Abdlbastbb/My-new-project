# Security Model

SENTINEL applies defense-in-depth across credential authentication, request signing, policy evaluation, human approval workflows, single-use capability tokens, and audit integrity.

## 1. Agent Identity & Credential Security
- Agent API secrets (`snt_live_*`) are stored server-side solely as **SHA-256 digests** (`apiKeyHash`) and verified using constant-time comparison (`crypto.timingSafeEqual`).
- Keys support explicit expiration (`credentialExpiresAtMs`) enforced during authorization, gateway `/start`, `/verify-capability`, and `/approvals/:id/execute`, plus synchronous revocation (`/api/v1/agents/:agentId/revoke`) and rotation (`/api/v1/agents/:agentId/rotate-key`).
- Optional per-request HMAC signing (`SENTINEL_REQUIRE_SIGNED_REQUESTS=true` or whenever `x-sentinel-signature` is provided) signs `${METHOD}|${PATH}|${TIMESTAMP}|${NONCE}|${RAW_BODY}` with a `±5` minute timestamp skew window and persisted `10`-minute nonce replay cache.

## 2. Fail-Closed Authorization & Least Privilege
1. **Agent Status Gate**: Only `ACTIVE` agents with `keyRevoked === false` and unexpired credentials may create or start executions.
2. **Least-Privilege Capability Scope (`checkAgentCapabilityScope`)**: Evaluates `allowedCategories`, `deniedToolPatterns` (takes precedence), `allowedToolPatterns`, and `allowedResourcePatterns`. Empty allowlists (`[]`) fail closed.
3. **Fail-Closed Protected Categories**: `financial_tx`, `data_export`, `credential_access`, `code_exec`, `system_config`, and `external_api` are blocked unless explicitly matched by an enabled policy permitting or requiring approval. `org`-wide `deny` rules cannot be overridden by an agent `allow` rule.
4. **Risk Thresholds & Behavioral Baselines**: Scores events (`0–100`), escalates unseen tools/cost spikes/suspicious sequences (`data_read -> data_export`, `credential_access -> code_exec`), holds `CRITICAL` (`>= 80`) events for human approval, and blocks at `autoBlockThreshold` (`50–99`).

## 3. Execution Binding, Concurrency & Single-Use Capabilities
- Executions transition strictly along the deterministic state machine (`canTransitionExecutionState`), locked across shared `exec:<id>` and `apr:<id>` keys during `/start` and `/approvals/:id/execute`.
- **Post-Approval Tamper Protection**: `/start` checks `requestDigest` and canonical tool/resource/category parameters against the approved execution.
- **Policy Drift Protection**: If any matching agent/category policy version changes after execution creation or approval, `/start` rejects with `409 POLICY_DRIFT_REAUTH_REQUIRED`.
- **Single-Use Capability Tokens**: `/start` mints an HMAC-SHA256 signed capability token (`jti`, `exp`, `sub`, `org`, `cid`, `ctg`, `tgt`, `req`, `pvr`). Downstream PEPs call `/api/v1/gateway/verify-capability` (`consume: true` by default), rejecting replayed tokens with `409 CAPABILITY_REPLAY_DETECTED`. Listing APIs (`GET /api/v1/gateway/executions`) strip `capabilityToken` and expose only `capabilityState` (`active` / `consumed` / `expired` / `none`) and `capabilityJti`.

## 4. Multi-Tenant Isolation & RBAC
- Human endpoints enforce Firebase ID token verification (unless demo auth is enabled via `SENTINEL_ALLOW_DEMO_AUTH`) and validate member role (`viewer` < `operator` < `admin`) against organization membership.
- Cross-tenant queries and cross-agent reads (`?agentId=<other>` or another agent's evidence bundle) return HTTP `403`.
- Sensitive credentials, JWTs, Bearer tokens, card PANs, and SSNs are scrubbed (`redactSensitiveData`) prior to persistence.

## 5. Tamper-Evident Audit Integrity
- Gateway and control-plane mutations append canonical JSON v2 SHA-256 hash-chained records (`prevHash -> entryHash`) signed with a server HMAC-SHA256 key (`entryMac`).
- `/api/v1/audit/verify` verifies genesis continuity, parent linkage, canonical digest recomputation, and HMAC verification (`requireMac: true`). External WORM object-lock storage is not built in by default (see [`known-limitations.md`](./known-limitations.md)).
