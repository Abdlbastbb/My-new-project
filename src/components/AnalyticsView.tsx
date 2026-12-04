import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, BarChart3, Download, FileText, Gauge } from 'lucide-react';
import { exportCostPdf, exportCostReportCsv } from '../lib/reportExport';
import { summarizeCostsByAgent, type ModelPricingTable } from '../lib/sentinelEngine';
import { useSentinel } from '../lib/sentinelStore';
import {
  EmptyState,
  MetricTile,
  PageHeader,
  SegmentedTabs,
  SurfacePanel,
} from './SentinelPrimitives';

type AnalyticsTab = 'cost' | 'usage' | 'performance';

function resolveAnalyticsTab(hint?: string): AnalyticsTab {
  if (hint === 'usage' || hint === 'performance') return hint;
  return 'cost';
}

export function AnalyticsView({ initialTab }: { initialTab?: string }) {
  const { workspace, modelPricing, updateModelPricing } = useSentinel();
  const [activeTab, setActiveTab] = useState<AnalyticsTab>(() => resolveAnalyticsTab(initialTab));
  const [draftPricing, setDraftPricing] = useState<ModelPricingTable>(() => ({ ...modelPricing }));
  const [pricingSaved, setPricingSaved] = useState(false);

  useEffect(() => {
    setActiveTab(resolveAnalyticsTab(initialTab));
  }, [initialTab]);

  const summaries = useMemo(() => {
    if (!workspace) return [];
    return summarizeCostsByAgent(workspace.agents, workspace.events);
  }, [workspace]);

  const modelUsage = useMemo(() => {
    if (!workspace) return [];
    const map = new Map<string, { model: string; calls: number; tokens: number; costUsd: number }>();
    for (const evt of workspace.events) {
      const cur = map.get(evt.model) ?? { model: evt.model, calls: 0, tokens: 0, costUsd: 0 };
      cur.calls += 1;
      cur.tokens += evt.tokensInput + evt.tokensOutput;
      cur.costUsd += evt.estimatedCostUsd;
      map.set(evt.model, cur);
    }
    return Array.from(map.values()).sort((a, b) => b.tokens - a.tokens);
  }, [workspace]);

  if (!workspace) return null;

  const totalCostUsd = summaries.reduce((acc, s) => acc + s.totalCostUsd, 0);
  const totalTokens = summaries.reduce((acc, s) => acc + s.totalTokens, 0);
  const totalRequests = summaries.reduce((acc, s) => acc + s.requestCount, 0);
  const totalLatencyWeighted = summaries.reduce(
    (acc, s) => acc + s.avgLatencyMs * Math.max(1, s.requestCount),
    0
  );
  const avgLatencyAll = Math.round(
    totalLatencyWeighted /
      Math.max(
        1,
        summaries.reduce((acc, s) => acc + Math.max(1, s.requestCount), 0)
      )
  );
  const budgetPct = Math.min(
    100,
    Math.round((totalCostUsd / Math.max(1, workspace.organization.monthlyBudgetUsd)) * 100)
  );
  const blockedOrErrorCount = workspace.events.filter(
    (e) => e.decision === 'blocked' || e.eventType === 'error'
  ).length;
  const anomalyCount = summaries.filter((s) => s.isCostAnomaly).length;
  const maxTokens = Math.max(1, ...modelUsage.map((m) => m.tokens));

  const handleSavePricing = () => {
    updateModelPricing(draftPricing);
    setPricingSaved(true);
    setTimeout(() => setPricingSaved(false), 3000);
  };

  const handleRateChange = (model: string, field: 'input' | 'output', rawVal: string) => {
    const val = Math.max(0, Number(rawVal) || 0);
    setDraftPricing((prev) => ({
      ...prev,
      [model]: {
        ...(prev[model] ?? { input: 1, output: 3 }),
        [field]: val,
      },
    }));
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Audit & Intelligence"
        title="Usage, Cost & Performance Analytics"
        description="Per-agent token expenditure, model utilization distribution, weighted latency, and block/error telemetry."
        actions={
          <>
            <button
              type="button"
              onClick={() => exportCostReportCsv(workspace.organization.slug, summaries)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-md"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export Cost CSV</span>
            </button>
            <button
              type="button"
              onClick={() =>
                exportCostPdf({
                  orgName: workspace.organization.name,
                  orgSlug: workspace.organization.slug,
                  monthlyBudgetUsd: workspace.organization.monthlyBudgetUsd,
                  summaries,
                })
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-md"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Export Cost PDF</span>
            </button>
          </>
        }
      />

      <div className="bg-amber-500/10 border border-amber-500/30 rounded-lg px-4 py-3 text-xs text-amber-200 leading-relaxed">
        <strong>Telemetry Cost Estimate Notice:</strong> USD figures are estimated from agent-reported token counts multiplied by the configurable model rates below. They are not reconciled against direct OpenAI, Google Cloud, or Anthropic billing invoices.
      </div>

      <SegmentedTabs
        tabs={[
          { id: 'cost', label: 'Cost Intelligence & Rates', count: summaries.length },
          { id: 'usage', label: 'Model & Token Usage', count: modelUsage.length },
          { id: 'performance', label: 'Agent Reliability & Latency', count: workspace.agents.length },
        ]}
        value={activeTab}
        onChange={setActiveTab}
        ariaLabel="Analytics perspectives"
      />

      {activeTab === 'cost' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-[#0D1322] border border-slate-800/80 rounded-lg p-4 space-y-2.5">
              <p className="text-xs text-slate-400">Estimated Event Telemetry Spend</p>
              <p className="font-mono text-2xl font-semibold text-white tabular-nums">
                ${totalCostUsd.toFixed(4)}
              </p>
              <div>
                <div className="flex justify-between text-[11px] text-slate-400 mb-1">
                  <span>Budget Cap: ${workspace.organization.monthlyBudgetUsd.toLocaleString()}</span>
                  <span className="font-mono tabular-nums">{budgetPct}%</span>
                </div>
                <div className="h-2 bg-[#070B14] border border-slate-800 rounded overflow-hidden">
                  <div
                    className={`h-full ${budgetPct > 85 ? 'bg-red-500' : 'bg-blue-500'}`}
                    style={{ width: `${budgetPct}%` }}
                  />
                </div>
              </div>
            </div>

            <MetricTile
              label="Total Tokens Monitored"
              value={totalTokens.toLocaleString()}
              hint={`Across ${summaries.length} registered agents`}
            />
            <MetricTile
              label="Spend Anomaly Flags"
              value={anomalyCount}
              tone={anomalyCount > 0 ? 'amber' : 'default'}
              hint="Flagged when > 2.1x fleet mean or > $0.75/call"
            />
          </div>

          <SurfacePanel title="Per-Agent Cost Breakdown" padded={false}>
            {summaries.length === 0 ? (
              <EmptyState
                title="No cost telemetry recorded"
                description="Submit agent events through the gateway to compute estimated spend."
              />
            ) : (
              <>
                <div className="md:hidden divide-y divide-slate-800/70">
                  {summaries.map((row) => (
                    <div key={row.agentId} className="p-4 space-y-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-slate-100">{row.agentName}</span>
                        <span className="font-mono font-semibold text-white tabular-nums">
                          ${row.totalCostUsd.toFixed(4)}
                        </span>
                      </div>
                      <p className="font-mono text-[11px] text-slate-400">
                        {row.model} · {row.requestCount} req · {row.totalTokens.toLocaleString()} tok
                      </p>
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-mono text-slate-500">
                          Avg ${row.avgCostPerCallUsd.toFixed(5)}/call
                        </span>
                        {row.isCostAnomaly ? (
                          <span className="inline-flex items-center gap-1 font-mono text-amber-300">
                            <AlertTriangle className="w-3 h-3" />
                            <span>Anomaly</span>
                          </span>
                        ) : (
                          <span className="font-mono text-slate-400">Baseline</span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400 bg-[#0A0F1D]">
                        <th className="py-3 px-4 font-medium">Agent</th>
                        <th className="py-3 px-4 font-medium">Primary Model</th>
                        <th className="py-3 px-4 font-medium text-right">Requests</th>
                        <th className="py-3 px-4 font-medium text-right">Total Tokens</th>
                        <th className="py-3 px-4 font-medium text-right">Avg Cost / Call</th>
                        <th className="py-3 px-4 font-medium text-right">Est. Total Cost</th>
                        <th className="py-3 px-4 font-medium">Spend Posture</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {summaries.map((row) => (
                        <tr key={row.agentId} className="hover:bg-slate-800/20">
                          <td className="py-3 px-4 font-medium text-slate-100">{row.agentName}</td>
                          <td className="py-3 px-4 font-mono text-slate-300">{row.model}</td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-200">
                            {row.requestCount}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-300">
                            {row.totalTokens.toLocaleString()}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-300">
                            ${row.avgCostPerCallUsd.toFixed(5)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-white">
                            ${row.totalCostUsd.toFixed(4)}
                          </td>
                          <td className="py-3 px-4">
                            {row.isCostAnomaly ? (
                              <span className="inline-flex items-center gap-1 text-xs font-mono text-amber-300">
                                <AlertTriangle className="w-3.5 h-3.5" />
                                <span>Anomaly</span>
                              </span>
                            ) : (
                              <span className="text-xs font-mono text-slate-400">Baseline</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </SurfacePanel>

          <SurfacePanel
            title="Configurable Model Pricing Rates (USD per 1M tokens)"
            description="Adjust input and output estimation multipliers synced to the cost engine."
            headerRight={
              <div className="flex items-center gap-3">
                {pricingSaved && <span className="text-xs text-emerald-400">Rates synced</span>}
                <button
                  type="button"
                  onClick={handleSavePricing}
                  className="px-3.5 py-1.5 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-md"
                >
                  Apply Rates
                </button>
              </div>
            }
          >
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400">
                    <th className="py-2 pr-4 font-medium">Model Identifier</th>
                    <th className="py-2 px-4 font-medium">Input ($ / 1M)</th>
                    <th className="py-2 px-4 font-medium">Output ($ / 1M)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {Object.entries(draftPricing).map(([modelKey, rate]) => (
                    <tr key={modelKey}>
                      <td className="py-2 pr-4 font-mono text-slate-200">{modelKey}</td>
                      <td className="py-2 px-4">
                        <input
                          type="number"
                          step="0.05"
                          min="0"
                          value={rate.input}
                          onChange={(e) => handleRateChange(modelKey, 'input', e.target.value)}
                          aria-label={`${modelKey} input price`}
                          className="w-28 px-2.5 py-1 text-xs font-mono bg-[#070B14] border border-slate-800 rounded text-slate-100"
                        />
                      </td>
                      <td className="py-2 px-4">
                        <input
                          type="number"
                          step="0.05"
                          min="0"
                          value={rate.output}
                          onChange={(e) => handleRateChange(modelKey, 'output', e.target.value)}
                          aria-label={`${modelKey} output price`}
                          className="w-28 px-2.5 py-1 text-xs font-mono bg-[#070B14] border border-slate-800 rounded text-slate-100"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </SurfacePanel>
        </div>
      )}

      {activeTab === 'usage' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <MetricTile label="Tracked Telemetry Events" value={totalRequests} />
            <MetricTile
              label="Cumulative Tokens Processed"
              value={totalTokens.toLocaleString()}
              tone="cyan"
            />
            <MetricTile label="Distinct Active Models" value={modelUsage.length} />
          </div>

          <SurfacePanel
            title="Token Distribution by Model"
            headerRight={<BarChart3 className="w-4 h-4 text-blue-400" />}
          >
            {modelUsage.length === 0 ? (
              <EmptyState
                title="No model usage recorded"
                description="Token volume bars populate automatically as gateway telemetry arrives."
              />
            ) : (
              <div className="space-y-3.5">
                {modelUsage.map((row) => {
                  const pct = Math.max(4, Math.round((row.tokens / maxTokens) * 100));
                  return (
                    <div key={row.model} className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-mono text-slate-200">{row.model}</span>
                        <span className="font-mono text-slate-400 tabular-nums">
                          {row.calls} calls · {row.tokens.toLocaleString()} tokens · $
                          {row.costUsd.toFixed(4)}
                        </span>
                      </div>
                      <div className="h-2 bg-[#070B14] border border-slate-800 rounded overflow-hidden">
                        <div className="h-full bg-blue-500" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </SurfacePanel>
        </div>
      )}

      {activeTab === 'performance' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <MetricTile
              label="Weighted Average Latency"
              value={`${avgLatencyAll} ms`}
              tone="cyan"
            />
            <MetricTile
              label="Blocked / Error Events"
              value={blockedOrErrorCount}
              tone={blockedOrErrorCount > 0 ? 'amber' : 'default'}
            />
            <MetricTile label="Registered Fleet Size" value={workspace.agents.length} />
          </div>

          <SurfacePanel
            title="Per-Agent Execution Reliability"
            headerRight={<Gauge className="w-4 h-4 text-cyan-400" />}
            padded={false}
          >
            {summaries.length === 0 ? (
              <EmptyState
                title="No fleet agents registered"
                description="Register an agent to track latency and failure distributions."
              />
            ) : (
              <>
                <div className="md:hidden divide-y divide-slate-800/70">
                  {summaries.map((row) => {
                    const agentObj = workspace.agents.find((a) => a.id === row.agentId);
                    return (
                      <div key={row.agentId} className="p-4 space-y-1.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-slate-100">{row.agentName}</span>
                          <span className="font-mono text-cyan-300 tabular-nums">
                            {row.avgLatencyMs} ms
                          </span>
                        </div>
                        <p className="font-mono text-[11px] text-slate-400">
                          {row.model} · {row.requestCount} requests
                        </p>
                        <div className="flex items-center justify-between text-[11px]">
                          <span
                            className={`font-mono tabular-nums ${
                              row.failureRatePct > 25 ? 'text-red-400' : 'text-slate-300'
                            }`}
                          >
                            Block/Error: {row.failureRatePct.toFixed(1)}%
                          </span>
                          <span className="font-mono text-slate-500 tabular-nums">
                            Cum. failures: {agentObj?.failedRequests ?? 0}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400 bg-[#0A0F1D]">
                        <th className="py-3 px-4 font-medium">Agent</th>
                        <th className="py-3 px-4 font-medium">Model</th>
                        <th className="py-3 px-4 font-medium text-right">Requests</th>
                        <th className="py-3 px-4 font-medium text-right">Avg Latency</th>
                        <th className="py-3 px-4 font-medium text-right">Block / Error Rate</th>
                        <th className="py-3 px-4 font-medium text-right">Cumulative Failures</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {summaries.map((row) => {
                        const agentObj = workspace.agents.find((a) => a.id === row.agentId);
                        return (
                          <tr key={row.agentId} className="hover:bg-slate-800/20">
                            <td className="py-3 px-4 font-medium text-slate-100">{row.agentName}</td>
                            <td className="py-3 px-4 font-mono text-slate-300">{row.model}</td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-200">
                              {row.requestCount}
                            </td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums text-cyan-300">
                              {row.avgLatencyMs} ms
                            </td>
                            <td
                              className={`py-3 px-4 text-right font-mono tabular-nums ${
                                row.failureRatePct > 25 ? 'text-red-400' : 'text-slate-300'
                              }`}
                            >
                              {row.failureRatePct.toFixed(1)}%
                            </td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-400">
                              {agentObj?.failedRequests ?? 0}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </SurfacePanel>
        </div>
      )}
    </div>
  );
}
