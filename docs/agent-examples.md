# Agent Integration Examples

All runnable examples reside in `/examples` (see `/examples/README.md`).

## 1. Node.js Protected Resource + Autonomous Agent (`examples/nodejs-pep-resource-agent.ts`)

Demonstrates true end-to-end **control-plane + downstream PEP boundary enforcement**:
- Boots an ephemeral HTTP Protected Resource holding an in-memory ledger (`protectedLedger`).
- Protects `POST /api/ledger/record` using `createProtectedResourcePep(sentinelClient).verifyIncomingHeaders(...)`.
- Executes four security boundary assertions:
  1. Direct call without `x-sentinel-capability` fails closed (`401 MISSING_CAPABILITY_TOKEN`), `0` ledger writes.
  2. Forged capability token is rejected (`401/403`), `0` ledger writes.
  3. Blocked `credential_access` request is rejected at `/api/v1/gateway/executions` (`403`) before invoking executor callback, `0` ledger writes.
  4. Valid `data_read` execution forwards `x-sentinel-capability`, writes once (`COMPLETED`), and attempting to replay the same `capabilityToken` returns `409 CAPABILITY_REPLAY_DETECTED`.

## 2. Custom HTTP Autonomous Agent (`examples/custom-http-agent.ts`)

Demonstrates direct `authorizeAction` pre-flight check followed by `executeProtectedAction`, inspecting the issued `executionReceipt`, `capabilityToken` availability, and `correlationId`.

## 3. LangChain Guardrail Wrapper (`examples/langchain-tool-guard.ts`)

Wraps a knowledge-lookup tool using `guardLangChainTool`. Unwrapped LangChain tools are **not** intercepted; teams should enforce tool registration through a centralized wrapper factory.

## 4. LangGraph Checkpoint Node (`examples/langgraph-node-guard.ts`)

Demonstrates non-blocking human-in-the-loop interruption (`interrupted_for_approval`) on a protected `financial_tx` payout action without embedding agent API keys into the LangGraph state object.

## 5. n8n Low-Code Orchestration (`examples/n8n-workflow.json`)

Shows an HTTP workflow that calls `POST /api/v1/gateway/executions`, branches on `execution.state === "APPROVED"`, acquires the `/start` lock with digest binding, and passes `x-sentinel-capability` + `x-sentinel-receipt` headers to the protected downstream service.
