import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { DEMO_AGENT_KEYS, DEMO_ORG_ID, createDemoWorkspaceState } from '../src/lib/demoSeed.ts';
import { SentinelAgentClient } from '../src/sdk/sentinelClient.ts';

const BASE_URL = process.env.SENTINEL_URL || 'http://localhost:3000';
const DEMO_HEADERS = {
  'Content-Type': 'application/json',
  'x-sentinel-demo-org': DEMO_ORG_ID,
};

function percentile(values: number[], pct: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((pct / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

async function syncRateLimit(rateLimitPerMinute: number): Promise<void> {
  const seed = createDemoWorkspaceState();
  seed.organization.rateLimitPerMinute = rateLimitPerMinute;
  const agents = seed.agents.map((a) => {
    const k = DEMO_AGENT_KEYS[a.id];
    if (!k) return a;
    return {
      ...a,
      apiKeyPrefix: k.slice(0, 16),
      apiKeyHash: crypto.createHash('sha256').update(k, 'utf8').digest('hex'),
    };
  });
  const res = await fetch(`${BASE_URL}/api/v1/gateway/sync`, {
    method: 'POST',
    headers: DEMO_HEADERS,
    body: JSON.stringify({
      organization: seed.organization,
      members: seed.members,
      agents,
      policies: seed.policies,
      approvals: seed.approvals,
    }),
  });
  assert.equal(res.status, 200);
}

async function runBatch(
  label: string,
  clients: SentinelAgentClient[],
  totalRequests: number,
  concurrency: number
) {
  const latencies: number[] = [];
  let succeeded = 0;
  let failed = 0;
  let nextIdx = 0;
  const wallStart = performance.now();

  async function worker() {
    while (nextIdx < totalRequests) {
      const idx = nextIdx;
      nextIdx += 1;
      const client = clients[idx % clients.length];
      const t0 = performance.now();
      try {
        await client.authorizeAction({
          actionCategory: 'data_read',
          toolName: 'ledger.read',
          targetResource: `invoices/bench_${idx}`,
          payloadSummary: `Benchmark call #${idx}`,
        });
        latencies.push(performance.now() - t0);
        succeeded += 1;
      } catch {
        latencies.push(performance.now() - t0);
        failed += 1;
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const totalDurationMs = Number((performance.now() - wallStart).toFixed(2));
  const rps = Number(((totalRequests / totalDurationMs) * 1000).toFixed(2));

  return {
    label,
    totalRequests,
    concurrency,
    succeeded,
    failed,
    totalDurationMs,
    throughputRps: rps,
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    maxMs: percentile(latencies, 100),
  };
}

async function main() {
  await syncRateLimit(4000);

  const clients = [
    new SentinelAgentClient({
      baseUrl: BASE_URL,
      apiKey: DEMO_AGENT_KEYS.agt_fin_reconciler,
      agentId: 'agt_fin_reconciler',
      organizationId: DEMO_ORG_ID,
    }),
    new SentinelAgentClient({
      baseUrl: BASE_URL,
      apiKey: DEMO_AGENT_KEYS.agt_support_triage,
      agentId: 'agt_support_triage',
      organizationId: DEMO_ORG_ID,
    }),
  ];

  // Warmup
  await runBatch('warmup', clients, 10, 2);

  const batch1 = await runBatch('authorize_60reqs_c10', clients, 60, 10);
  const batch2 = await runBatch('authorize_180reqs_c20', clients, 180, 20);

  const ingestLatencies: number[] = [];
  let ingestOk = 0;
  const ingestStart = performance.now();
  await Promise.all(
    Array.from({ length: 40 }, async (_, idx) => {
      const t0 = performance.now();
      const client = clients[idx % clients.length];
      await client.reportEvent({
        eventId: `bench_evt_${Date.now()}_${idx}`,
        eventType: 'tool_call',
        actionCategory: 'data_read',
        toolName: 'ledger.read',
        targetResource: `invoices/ingest_${idx}`,
        payloadSummary: `Benchmark ingestion #${idx}`,
      });
      ingestLatencies.push(performance.now() - t0);
      ingestOk += 1;
    })
  );
  const ingestWallMs = Number((performance.now() - ingestStart).toFixed(2));

  const healthRes = await fetch(`${BASE_URL}/api/v1/observability/metrics`);
  const serverMetrics = await healthRes.json();

  await syncRateLimit(60);

  console.log(
    JSON.stringify(
      {
        benchmark: 'SENTINEL Gateway Live Throughput & Latency',
        target: BASE_URL,
        batches: [
          batch1,
          batch2,
          {
            label: 'ingest_40reqs_c40',
            totalRequests: 40,
            concurrency: 40,
            succeeded: ingestOk,
            totalDurationMs: ingestWallMs,
            throughputRps: Number(((40 / ingestWallMs) * 1000).toFixed(2)),
            p50Ms: percentile(ingestLatencies, 50),
            p95Ms: percentile(ingestLatencies, 95),
            maxMs: percentile(ingestLatencies, 100),
          },
        ],
        serverMetricsSnapshot: serverMetrics,
      },
      null,
      2
    )
  );
}

main().catch(async (err) => {
  await syncRateLimit(60).catch(() => {});
  console.error('Benchmark failed:', err);
  process.exit(1);
});
