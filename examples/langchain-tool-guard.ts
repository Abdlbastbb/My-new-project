import { SentinelAgentClient, guardLangChainTool } from '../src/sdk/sentinelClient.ts';

/**
 * LangChain Tool Guard integration example.
 * Wraps sensitive LangChain tools so SENTINEL enforces policy, rate limits, and approvals
 * before the tool implementation runs, and forwards both `receipt` and `capabilityToken`.
 *
 * Interception boundary: Only tool calls invoked through `guardLangChainTool(...).invoke()`
 * pass through SENTINEL; unwrapped tools in a chain execute outside SENTINEL governance.
 */
async function main() {
  const client = new SentinelAgentClient({
    baseUrl: process.env.SENTINEL_URL || 'http://localhost:3000',
    apiKey: process.env.SENTINEL_AGENT_KEY || 'snt_live_demo_support_triage_02',
    agentId: process.env.SENTINEL_AGENT_ID || 'agt_support_triage',
    organizationId: process.env.SENTINEL_ORG_ID || 'org_demo_sentinel',
    timeoutMs: 10_000,
  });

  const kbSearchTool = guardLangChainTool<{ query: string }, { hits: string[]; capabilityIssued: boolean }>({
    client,
    name: 'kb.semantic_lookup',
    description: 'Search internal enterprise runbooks',
    actionCategory: 'data_read',
    resolveTargetResource: (input) => `docs/search?q=${encodeURIComponent(input.query)}`,
    func: async (input, receipt, capabilityToken) => {
      console.log(
        `Executing LangChain tool with SENTINEL receipt=${receipt}, capabilityIssued=${Boolean(capabilityToken)}`
      );
      // Forward `x-sentinel-capability: capabilityToken` to downstream knowledge API PEP if applicable
      return {
        hits: [`Runbook for ${input.query}`],
        capabilityIssued: Boolean(capabilityToken),
      };
    },
  });

  const result = await kbSearchTool.invoke({ query: 'sso-saml-rotation' });
  console.log('LangChain guarded output:', result);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
