# SENTINEL Integration Examples

Each example in this directory connects directly to a running SENTINEL Control Plane (`SENTINEL_URL`, default `http://localhost:3000`).

> **Security Boundary Note**: SENTINEL enforces controls **in-process via the SDK** and **out-of-process via target-service PEPs (`POST /api/v1/gateway/verify-capability`)**. If an agent holds direct network credentials to a database or third-party API without a PEP verifying `x-sentinel-capability`, SENTINEL cannot intercept unproxied direct calls.

## Examples

| File | Pattern | What It Demonstrates |
|---|---|---|
| `nodejs-pep-resource-agent.ts` | Native SDK + Downstream HTTP PEP | Starts a real HTTP protected resource guarded by `createProtectedResourcePep`. Proves missing capability (`401`), forged capability (`401/403`), denied category (`403`), single-use capability execution (`200`), and capability replay rejection (`409`). |
| `custom-http-agent.ts` | Native TypeScript SDK | Runs `authorizeAction` pre-flight check followed by `executeProtectedAction` and verifies downstream `x-sentinel-capability` forwarding + receipt completion. |
| `langchain-tool-guard.ts` | LangChain Tool Wrapper | Uses `guardLangChainTool` to enforce policies before tool execution and passes both `receipt` and `capabilityToken` to the wrapped handler. |
| `langgraph-node-guard.ts` | LangGraph Node Guard | Uses `createSentinelLangGraphNode` to stop high-risk `financial_tx` transitions cleanly with `interrupted_for_approval` instead of hanging or bypassing review. |
| `n8n-workflow.json` | n8n Low-Code Workflow | Declarative HTTP nodes calling `/api/v1/gateway/executions`, gating on `state === APPROVED`, claiming `/start` lock, and forwarding `x-sentinel-capability` + `x-sentinel-receipt` to the protected resource node. |

## Quick Run Commands

Ensure SENTINEL is running locally (`npm run dev` on port `3000`), then run any TypeScript example:

```bash
SENTINEL_URL=http://localhost:3000 npx --yes tsx examples/nodejs-pep-resource-agent.ts
SENTINEL_URL=http://localhost:3000 npx --yes tsx examples/custom-http-agent.ts
SENTINEL_URL=http://localhost:3000 npx --yes tsx examples/langchain-tool-guard.ts
SENTINEL_URL=http://localhost:3000 npx --yes tsx examples/langgraph-node-guard.ts
```

Optional environment variables:

- `SENTINEL_AGENT_KEY`: Override the demo agent API key (defaults to seeded demo keys in `src/lib/demoSeed.ts`).
- `SENTINEL_AGENT_ID`: Override the target `agent_id`.
- `SENTINEL_ORG_ID`: Override `organization_id` (default `org_demo_sentinel`).
- `SENTINEL_SIGNING_SECRET`: Set when enforcing optional HMAC-SHA256 request signing headers (`x-sentinel-timestamp`, `x-sentinel-nonce`, `x-sentinel-signature`).
