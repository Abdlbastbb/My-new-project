import { SentinelAgentClient, createSentinelLangGraphNode } from '../src/sdk/sentinelClient.ts';

interface RefundGraphState extends Record<string, unknown> {
  batchId: string;
  amountUsd: number;
  status: string;
}

/**
 * LangGraph Checkpoint Node Guard example.
 * High-risk transitions (`financial_tx`) return `interrupted_for_approval` cleanly instead of
 * bypassing human review. Note that no agent API keys or secrets are written into graph state.
 */
async function main() {
  const client = new SentinelAgentClient({
    baseUrl: process.env.SENTINEL_URL || 'http://localhost:3000',
    apiKey: process.env.SENTINEL_AGENT_KEY || 'snt_live_demo_fin_reconciler_01',
    agentId: process.env.SENTINEL_AGENT_ID || 'agt_fin_reconciler',
    organizationId: process.env.SENTINEL_ORG_ID || 'org_demo_sentinel',
    timeoutMs: 10_000,
  });

  const guardedPayoutNode = createSentinelLangGraphNode<RefundGraphState>({
    client,
    nodeName: 'stripe.bulk_refund',
    actionCategory: 'financial_tx',
    resolveResource: (state) => `prod/payouts/${state.batchId}`,
    nodeFn: async (state, receipt, capabilityToken) => {
      // Downstream payout service verifies `x-sentinel-capability: capabilityToken` via PEP
      console.log(`Executing LangGraph payout node with receipt=${receipt}, cap=${Boolean(capabilityToken)}`);
      return {
        status: `settled:${receipt}:${state.amountUsd}`,
      };
    },
  });

  const transition = await guardedPayoutNode({
    batchId: 'batch_2026_12',
    amountUsd: 4200,
    status: 'queued',
  });

  console.log('LangGraph node transition result:', transition);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
