# SENTINEL Threat Model

This document defines SENTINEL's trust boundaries, attacker profiles, threat vectors, implemented server-side mitigations, and explicit residual risks grounded in the current repository.

---

## 1. System Trust Boundaries

```text
+-----------------------+       HTTPS + Agent Key (snt_*)        +-------------------------------+
|  Autonomous AI Agent  |  + Optional HMAC Signature             |  SENTINEL Control Plane (PDP) |
|  (Untrusted Execution)| -------------------------------------> |  server.ts + Engine + Crypto  |
+-----------------------+                                        +-------------------------------+
            |                                                                    ^
            | Presents Ed25519 Capability Token                                  |
            | (x-sentinel-capability)                                            | Operator Auth
            v                                                                    | (Firebase ID Token
+-----------------------+   verify-capability (x-sentinel-service-key: snt_srv_*)|  + RBAC Rules)
| Protected Resource PEP| -----------------------------------------------------> +---------------+
| (Express / Domain     |                                                        | Console /     |
|  Guard / DB / Payout) |                                                        | Admin Users   |
+-----------------------+                                                        +---------------+
            |
            | Executes ONLY after signature + digest + single-use JTI claim pass
            v
+-----------------------+
| Sensitive Downstream  |
| Target (DB/Treasury/  |
| File Export/API)      |
+-----------------------+
```

### Trust Assumptions
1. **Agents are partially trusted at best**: Prompts, tool inputs, or model reasoning can be hijacked via prompt injection, goal misgeneralization, or compromised runtime containers. Agents MUST NEVER be trusted to self-report risk scores, policy decisions, or execution approvals.
2. **Protected Resource PEPs are trusted enforcement workloads** isolated from untrusted agent memory and holding audience-bound `snt_srv_*` service credentials.
3. **Control Plane operators** are authenticated via Firebase Authentication ID tokens (in production; demo sandbox auth is explicitly gated behind `SENTINEL_ALLOW_DEMO_AUTH` and disabled by default in `NODE_ENV=production`) and restricted by `viewer < operator < admin` workspace RBAC.

---

## 2. Attacker Profiles

| Profile | Capabilities | Primary Goal |
|---|---|---|
| **Prompt-Injected Agent** | Crafts arbitrary `toolName`, `targetResource`, `actionCategory`, `payloadSummary`, `estimatedCostUsd`, or `operationParams` using an active `snt_live_*` agent credential. | Bypass high-risk controls, downgrade action category, exfiltrate PII, or drain financial limits. |
| **Compromised Key / Replay Attacker** | Obtains a captured `capabilityToken`, `snt_*` credential, or signed HTTP request trace on the wire or in logs. | Replay an approved execution, forge a capability claim, or pivot across agents/tenants. |
| **Rogue / Escalated Tenant Operator** | Authenticated user with `viewer` or `operator` role in Org A or compromised browser client. | Mutate Org B resources, overwrite audit logs, forge client approvals/receipts, or trick outbound webhooks into scanning internal cloud metadata (`169.254.169.254`). |
| **Malicious Downstream Caller / Confused Deputy** | Presents a valid capability issued for Service A / Params X to Service B / Params Y. | Execute an unintended high-value transfer or directory escape under an existing authorization. |

---

## 3. Threat Vectors, Mitigations & Verification

### T1. Category Downgrade & Unmatched Tool Egress
- **Threat:** Agent submits `actionCategory: "data_read"` alongside mutating or egress tools (`stripe.get_refund`, `iam.get_grant_role`, `prod/credentials`, or unmatched external tools) to skip fail-closed gates.
- **Mitigation:** `inferCategoryFromAction` + `validateSubmittedActionCategory` (`server.ts`, `src/lib/sentinelEngine.ts`) detect mutating verbs inside compound names, recognize sensitive credential/financial resource paths, default unrecognized non-read tools to `external_api`, and enforce `FAIL_CLOSED_PROTECTED_CATEGORIES` (including `external_api`, `data_export`, `financial_tx`, `credential_access`, `code_exec`, `system_config`). Rejects with `403 CATEGORY_MISMATCH` or `403` fail-closed.

### T2. Post-Approval Parameter Tampering & Policy Drift (TOCTOU)
- **Threat:** An agent receives human approval for a $100 transfer, then mutates the transfer amount/destination at `/start` or after an admin deploys a stricter deny rule.
- **Mitigation:** Executions compute canonical `requestDigest` and SHA-256 `operationParamsDigest`. `/approvals/:id/execute`, `/gateway/executions/:id/start`, and `/gateway/verify-capability` re-run `evaluateLiveExecutionPolicyDrift` under shared execution/approval locks. Parameter mismatch fails with `403 POST_APPROVAL_TAMPER_DETECTED` / `403 CAPABILITY_PARAMS_MISMATCH`; policy version changes return `409 POLICY_DRIFT_REAUTH_REQUIRED`.

### T3. Capability Token Forgery, Replay, Cross-Service Misuse & Revocation Races
- **Threat:** Attacker replays a single-use capability token, reuses an execution `aud=service-a` token on `service-b`, or executes after kill-switch activation.
- **Mitigation (`SOEP-1.0`):**
  - Tokens are signed with **Ed25519 (`EdDSA`, `sentinel-cap+jwt`)** and verified via `/api/v1/gateway/jwks` and `/.well-known/sentinel-jwks.json`.
  - PEPs validate `aud`, `actionCategory`, `toolName`, `targetResource`, and recompute `operationParamsDigest` directly from the parsed HTTP/domain request body.
  - `POST /api/v1/gateway/verify-capability` checks `jti` revocation (`401 CAPABILITY_REVOKED`), key status (`401 CAPABILITY_KEY_REVOKED`), and claims `jti` atomically inside `AtomicFileCapabilityConsumptionStore` (`O_CREAT | O_EXCL` + `fsyncSync`). Duplicate presentations return `409 CAPABILITY_REPLAY_DETECTED` and trigger security correlation alerts.
  - Cancelling an `EXECUTING` run or revoking an agent/key immediately prevents capability verification.

### T4. Confined Path Traversal & Database/Financial Scope Abuse
- **Threat:** Approved export or database tool attempts `../../etc/passwd`, symlink escape, `DROP TABLE`, or excess rows.
- **Mitigation:** Domain PEP adapters in `src/sdk/enforcementAdapters.ts` enforce `fs.realpathSync` POSIX jail containment (`403 PATH_TRAVERSAL_BLOCKED`), query allowlists & max row bounds (`createDatabaseOperationGuard`), and amount/account ceilings (`createFinancialTransactionGuard`) prior to side effects.

### T5. Control-Plane Sync Tampering & Cross-Tenant Access
- **Threat:** Tampered client sync resets an executed approval to `held`, overwrites agent `apiKeyHash`, or creates forged v2/MAC audit entries in Firestore.
- **Mitigation:**
  - Server `/api/v1/gateway/sync` preserves server-stored credentials (`apiKeyHash`, `keyRevoked`, `credentialExpiresAtMs`) and locks existing approvals against mutation.
  - `firestore.rules` blocks client writes to `auditLogs` carrying `entryMac`, `canonicalVersion: 2`, or server receipt fields, binds `decidedByUid` and approval TTLs, validates 64-hex digests, and isolates every collection by tenant membership and role.

### T6. Outbound Webhook SSRF & Redirect Smuggling
- **Threat:** Admin/operator registers a Slack/PagerDuty webhook targeting `127.0.0.1`, `169.254.169.254`, RFC1918 subnets, or an HTTP 302 redirect to an internal metadata IP.
- **Mitigation:** `validateOutboundWebhookUrl` enforces HTTPS, rejects IPv4/IPv6 private/loopback/link-local literals, resolves DNS (`dns.lookup(..., { all: true })`) against private CIDRs prior to dialing, and dispatches with `redirect: 'manual'` refusing 3xx hops.

### T7. Audit Log Tampering & Log Forgery
- **Threat:** Unauthorized user or compromised storage silently alters or truncates historical audit entries.
- **Mitigation:** Canonical JSON v2 SHA-256 hash chaining (`prevHash -> entryHash`) signed by server HMAC-SHA256 (`entryMac`), preserving the genesis record during retention caps and verifiable via `POST /api/v1/audit/verify` (`requireMac: true` by default) and `POST /api/v1/audit/evidence/verify`.

---

## 4. Explicit Residual Risks & Deployment Requirements

1. **Out-of-Band Direct Resource Bypass:** SENTINEL cannot intercept raw OS sockets or direct database connections if the autonomous agent runtime itself holds static database/cloud credentials or unrestricted network egress. Protected targets must sit in private VPC/mTLS segments reachable solely via SOEP-1.0 PEP workloads.
2. **Multi-Node Replay Split-Brain:** `AtomicFileCapabilityConsumptionStore` protects a single host or shared POSIX mount (`distributedSafeAcrossNodes: false`). Multi-node autoscaling clusters MUST deploy a distributed SQL (`UNIQUE`) or Redis (`SET NX PX`) `CapabilityConsumptionStore` and distributed coordinator.
3. **Hardware Key Custody & Legal WORM Archival:** Default single-host key rings (`LocalEd25519KeyProvider`) and local/Firestore audit chains (`LocalAuditAnchorProvider`, `immutableWormBacked: false`) depend on host/project root security. Regulated deployments require KMS/HSM signing (`SENTINEL_KEY_PROVIDER_MODE=cloud_kms|hsm` with concrete provider adapter) and external S3 Object Lock / SIEM archival.
