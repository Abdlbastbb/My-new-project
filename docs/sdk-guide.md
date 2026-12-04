# TypeScript SDK Guide (`src/sdk/sentinelClient.ts`)

`SentinelAgentClient` provides a typed, fail-closed client for Node.js and edge TypeScript agent runtimes.

## Installation & Configuration

Import directly from `src/sdk/sentinelClient.ts`:

```ts
import {
  SentinelAgentClient,
  SentinelClientError,
  createProtectedResourcePep,
  guardLangChainTool,
  createSentinelLangGraphNode,
} from '../src/sdk/sentinelClient';

const client = new SentinelAgentClient({
  baseUrl: 'http://localhost:3000', // validated http/https URL
  apiKey: process.env.SENTINEL_AGENT_KEY!,
  agentId: 'agt_support_triage',
  organizationId: 'org_demo_sentinel',
  signingSecret: process.env.SENTINEL_SIGNING_SECRET, // optional HMAC request signing
  timeoutMs: 15_000, // default 15000ms AbortController HTTP timeout
});
```

Invalid constructor inputs (`baseUrl`, `apiKey`, `timeoutMs`) immediately throw `SentinelClientError` with `status: 400` and `code: 'CLIENT_VALIDATION_ERROR'`.

## Client Methods

| Method | Purpose |
|---|---|
| `authorizeAction(input)` | Pre-flight PDP evaluation against `/api/v1/gateway/authorize`. |
| `requestExecution(input)` | Registers tracked execution (`APPROVED`, `APPROVAL_REQUIRED`, `REJECTED`) bound to `audience` and `operationParams`. |
| `startExecution(executionId, binding?)` | Acquires concurrency lock and mints `executionReceipt` + single-use Ed25519 `capabilityToken` (`typ: sentinel-cap+jwt`). |
| `getJwks()` | Fetches strictly public Ed25519 verification keys (`GET /api/v1/gateway/jwks`). |
| `verifyCapability(token, expected?)` | Invokes `/api/v1/gateway/verify-capability` for policy-drift checking and atomic single-use consumption. |
| `completeExecution(executionId, outcome)` | Records `COMPLETED` / `FAILED` + commits `AUDIT_COMMIT`. |
| `cancelExecution(executionId, reason?)` | Cancels non-completed execution cleanly. |
| `executeProtectedAction(input, executor, opts?)` | Orchestrates full lifecycle (`request -> [poll approval] -> start -> executor -> complete/fail`). |
| `listExecutions(filter?)` | Lists token-redacted execution history and lifecycle summary for the authenticated agent. |
| `getExecutionStatus(executionId)` | Fetches current sanitized execution record. |
| `getExecutionEvidence(executionId)` | Fetches verifiable request/result digests, capability verification/consumption status, and audit chain proof. |
| `reportEvent(input)` | Dispatches telemetry event to `/api/v1/events/ingest`. |

## Downstream Policy Enforcement Point (`createProtectedResourcePep`)

Target microservices use `createProtectedResourcePep` to verify `x-sentinel-capability` **locally against public Ed25519 JWKS** first (signature, `kid` non-revoked, `aud`, `iss`, timestamps, and canonical `operationParams` digest) and then atomically consume the `jti` on the control plane before mutating state:

```ts
const pep = createProtectedResourcePep(client, {
  audience: 'treasury-ledger-service',
  verifyLocally: true,
});

// 1. Throws SentinelClientError(401 MISSING_CAPABILITY_TOKEN) if header missing
// 2. Verifies Ed25519 signature + aud + operationParams locally via /api/v1/gateway/jwks
// 3. Atomically consumes jti at /api/v1/gateway/verify-capability (409 on replay, 503 fail-closed on store failure)
const claims = await pep.verifyIncomingHeaders(req.headers, {
  expectedAudience: 'treasury-ledger-service',
  expectedActionCategory: 'financial_tx',
  expectedToolName: 'treasury.transfer',
  expectedTargetResource: 'treasury/accounts/acc_operating',
  expectedOperationParams: { fromAccount: 'acc_operating', destinationAccount: 'vendor_88', amountUsd: 500, currency: 'USD' },
  expectedAgentId: 'agt_fin_reconciler',
});
```

## Error Handling (`SentinelClientError`)

`SentinelClientError` exposes structured status/code metadata plus helper predicates:
- `err.isRetryable()` — true on HTTP `429`, HTTP `503`, or `REQUEST_TIMEOUT` (`408`).
- `err.isApprovalRequired()` — true when `err.code === 'APPROVAL_REQUIRED'` (`202` held execution when `waitForApproval` is false).
- `err.isPolicyDenied()` — true on HTTP `403` rejections.

## LangChain & LangGraph Helpers

- **`guardLangChainTool`**: Wraps `invoke(input)` in `executeProtectedAction` (supports optional `audience` and `resolveOperationParams`), invoking `func(input, receipt, capabilityToken)` only after `/start` succeeds.
- **`createSentinelLangGraphNode`**: Runs `executeProtectedAction(..., { waitForApproval: false })` and converts `APPROVAL_REQUIRED` into `{ status: 'interrupted_for_approval', executionId, correlationId }` so graph execution checkpoints cleanly.
