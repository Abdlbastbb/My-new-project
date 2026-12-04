# Troubleshooting Guide

## HTTP Error Codes

| HTTP Status | `code` | Likely Cause & Fix |
|---|---|---|
| `400` | `INVALID_UTC_WINDOW` | Policy `allowedHoursUtc` must be `'24/7'` or `'HH:MM-HH:MM'` (00–23 hours or `24:00` end, 00–59 minutes). Fix the format in **Create Policy** or policy simulation payload. |
| `400` | `INVALID_ACTION_CATEGORY` | `allowedCategories` in capability update contained an unsupported value. Valid values: `data_read`, `data_export`, `financial_tx`, `credential_access`, `code_exec`, `external_api`, `system_config`. |
| `401` | `MISSING_CAPABILITY_TOKEN` | Protected resource PEP received request without `x-sentinel-capability`. Ensure agent uses `executeProtectedAction` and forwards `capabilityToken`. |
| `401` | `CREDENTIAL_EXPIRED` | Agent `credentialExpiresAtMs` elapsed. Extend expiration in **Agent Details -> Permission Configuration** or rotate key. |
| `403` | `CROSS_AGENT_DENIED` | Agent API key attempted to list executions or read `/api/v1/audit/evidence/:id` belonging to a different `agentId`. |
| `403` | `CAPABILITY_*` / `Fail-closed` | Either agent capability scope excluded category/tool/resource, explicit deny rule matched, or protected category had zero active allow/approval policies. |
| `408` | `REQUEST_TIMEOUT` | SDK request exceeded `timeoutMs` (default `15000ms`). Check `err.isRetryable()` and gateway health (`/api/health`). |
| `409` | `CAPABILITY_REPLAY_DETECTED` | Capability token was already consumed by a prior `verify-capability` call (`consume: true`). Obtain a fresh execution via `/gateway/executions` + `/start`. |
| `409` | `POLICY_DRIFT_REAUTH_REQUIRED` | A matching policy changed version after approval/creation. Create a new execution request under the current policy version. |
| `409` | `CONCURRENT_EXECUTION` | Concurrent `/start` or `/approvals/:id/execute` attempted while an execution lock is active. |
| `409` | `IDEMPOTENCY_CONFLICT` | Same `idempotencyKey` reused with different tool/resource/category/payload arguments. Use a unique `idempotencyKey` per distinct operation. |
| `429` | `RATE_LIMITED` | Sliding-window rate limit exceeded. Honor the HTTP `Retry-After` header (`err.retryAfterSec`). |

## Console & Firebase Notes
- **Firestore Connectivity Banner**: If running offline or in a sandboxed container without outbound Google Firestore network access, use `http://localhost:3000/?autostart=1` for local demo/gateway testing.
- **SSE Stream Reconnecting**: The Activity Monitor connects via ticketed `EventSource` (`/api/v1/events/stream-ticket` -> `/api/v1/events/stream`). Verify gateway session headers (`x-sentinel-demo-org` or Firebase ID token) are valid.
