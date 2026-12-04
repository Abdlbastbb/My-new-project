import { SentinelAgentClient } from '../src/sdk/sentinelClient.ts';

/**
 * Custom HTTP Autonomous Agent integration example.
 *
 * Interception boundary:
 *   - Intercepted: Any protected tool dispatch wrapped with `authorizeAction` / `executeProtectedAction`.
 *   - Protected resource integration: Forward `capabilityToken` via `x-sentinel-capability` to any
 *     downstream service PEP backed by `/api/v1/gateway/verify-capability`.
 *
 * Run: SENTINEL_URL=http://localhost:3000 npx --yes tsx examples/custom-http-agent.ts
 */
async function main() {
  const client = new SentinelAgentClient({
    baseUrl: process.env.SENTINEL_URL || 'http://localhost:3000',
    apiKey: process.env.SENTINEL_AGENT_KEY || 'snt_live_demo_support_triage_02',
    agentId: process.env.SENTINEL_AGENT_ID || 'agt_support_triage',
    organizationId: process.env.SENTINEL_ORG_ID || 'org_demo_sentinel',
    signingSecret: process.env.SENTINEL_SIGNING_SECRET || undefined,
    timeoutMs: 10_000,
  });

  // 1. Pre-flight authorization dry check
  const authCheck = await client.authorizeAction({
    actionCategory: 'data_read',
    toolName: 'zendesk.fetch_ticket',
    targetResource: 'tickets/ZD-90124',
    payloadSummary: 'Fetch enterprise support ticket context',
    tokensInput: 1200,
    tokensOutput: 240,
  });
  console.log('Pre-flight authorization:', authCheck);

  // 2. Execute action through explicit lifecycle (REQUESTED -> VALIDATING -> APPROVED -> EXECUTING -> COMPLETED)
  const outcome = await client.executeProtectedAction(
    {
      actionCategory: 'data_read',
      toolName: 'zendesk.fetch_ticket',
      targetResource: 'tickets/ZD-90124',
      payloadSummary: 'Read enterprise ticket metadata',
    },
    async ({ executionReceipt, capabilityToken, correlationId }) => {
      // Forward `x-sentinel-capability: capabilityToken` when invoking downstream protected HTTP services
      return {
        ticketId: 'ZD-90124',
        status: 'open',
        verifiedByReceipt: executionReceipt,
        hasCapabilityToken: Boolean(capabilityToken),
        correlationId,
      };
    }
  );

  console.log('Protected execution completed:', {
    executionId: outcome.execution.id,
    state: outcome.execution.state,
    executionReceipt: outcome.executionReceipt,
    result: outcome.result,
  });
}

main().catch((err) => {
  console.error('Agent execution stopped:', err);
  process.exit(1);
});
