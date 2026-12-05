import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, BarChart3, Download, FileText, Gauge } from 'lucide-react';
import { exportCostPdf, exportCostReportCsv } from '../lib/reportExport';
import { summarizeCostsByAgent, type ModelPricingTable } from '../lib/sentinelEngine';
import { useSentinel } from '../lib/sentinelStore';
import {
  EmptyState,
  InlineNotice,
  MetricTile,
  PageHeader,
  SNT_BTN_PRIMARY,
  SNT_BTN_SECONDARY,
  SNT_INPUT_CLASS,
  SegmentedTabs,
  SurfacePanel,
} from './SentinelPrimitives';

type AnalyticsTab = 'cost' | 'usage' | 'performance';

function resolveAnalyticsTab(hint?: string): AnalyticsTab {
  if (hint === 'usage' || hint === 'performance') return hint;
  return 'cost';
}

export function AnalyticsView({ initialTab }: { initialTab?: string }) {
  const { workspace, mode, modelPricing, updateModelPricing } = useSentinel();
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

  const decisionMix = useMemo(() => {
    if (!workspace) return { allowed: 0, pending: 0, blocked: 0, total: 0 };
    let allowed = 0;
    let pending = 0;
    let blocked = 0;
    for (const evt of workspace.events) {
      if (evt.decision === 'allowed') allowed += 1;
      else if (evt.decision === 'pending_approval') pending += 1;
      else blocked += 1;
    }
    return { allowed, pending, blocked, total: workspace.events.length };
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
              className={SNT_BTN_SECONDARY}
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
              className={SNT_BTN_PRIMARY}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Export Cost PDF</span>
            </button>
          </>
        }
      />

      <InlineNotice
        tone={mode === 'demo' ? 'info' : 'warning'}
        title={mode === 'demo' ? 'Sandbox Telemetry & Cost Estimate Notice' : 'Telemetry Cost Estimate Notice'}
      >
        {mode === 'demo' ? 'Displaying seeded sandbox telemetry combined with live gateway test events. ' : ''}
        USD figures are computed directly from agent-reported token counts multiplied by the configurable model rates below—never reconciled against external provider billing APIs.
      </InlineNotice>

      <SegmentedTabs
        tabs={[
          { id: 'cost', label: 'Cost Intelligence & Rates', count: summaries.length },
          { id: 'usage', label: 'Model & Token Usage', count: modelUsage.length },
          {
            id: 'performance',
            label: 'Agent Reliability & Latency',
            count: workspace.agents.length,
          },
        ]}
        value={activeTab}
        onChange={setActiveTab}
        ariaLabel="Analytics perspectives"
      />

      {activeTab === 'cost' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-[var(--snt-bg-surface)] border border-[var(--snt-border)] rounded-md p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--snt-text-muted)]">
                  Estimated Event Telemetry Spend
                </p>
                <span
                  className={`font-mono text-[10px] uppercase ${
                    budgetPct >= 90
                      ? 'text-[var(--snt-crit-text)]'
                      : budgetPct >= 75
                        ? 'text-[var(--snt-warn-text)]'
                        : 'text-[var(--snt-ok-text)]'
                  }`}
                >
                  {budgetPct >= 90 ? 'Critical' : budgetPct >= 75 ? 'Elevated' : 'Healthy'}
                </span>
              </div>
              <p className="font-mono text-2xl font-semibold text-[var(--snt-text-primary)] tabular-nums">
                ${totalCostUsd.toFixed(4)}
              </p>
              <div>
                <div className="flex justify-between text-[11px] text-[var(--snt-text-secondary)] mb-1">
                  <span>
                    Budget Cap: ${workspace.organization.monthlyBudgetUsd.toLocaleString()}
                  </span>
                  <span className="font-mono tabular-nums">{budgetPct}%</span>
                </div>
                <div className="h-2 bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-sm overflow-hidden">
                  <div
                    className={`h-full transition-all ${
                      budgetPct >= 90
                        ? 'bg-[var(--snt-chart-crit)]'
                        : budgetPct >= 75
                          ? 'bg-[var(--snt-chart-warn)]'
                          : 'bg-[var(--snt-chart-ok)]'
                    }`}
                    style={{ width: `${Math.max(budgetPct > 0 ? 2 : 0, budgetPct)}%` }}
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
              tone={anomalyCount > 0 ? 'warning' : 'nominal'}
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
                <div className="md:hidden divide-y divide-[var(--snt-border)]">
                  {summaries.map((row) => (
                    <div key={row.agentId} className="p-4 space-y-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-[var(--snt-text-primary)]">
                          {row.agentName}
                        </span>
                        <span className="font-mono font-semibold text-[var(--snt-text-primary)] tabular-nums">
                          ${row.totalCostUsd.toFixed(4)}
                        </span>
                      </div>
                      <p className="font-mono text-[11px] text-[var(--snt-text-secondary)]">
                        {row.model} · {row.requestCount} req · {row.totalTokens.toLocaleString()}{' '}
                        tok
                      </p>
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-mono text-[var(--snt-text-muted)]">
                          Avg ${row.avgCostPerCallUsd.toFixed(5)}/call
                        </span>
                        {row.isCostAnomaly ? (
                          <span className="inline-flex items-center gap-1 font-mono text-[var(--snt-warn-text)]">
                            <AlertTriangle className="w-3 h-3" />
                            <span>Anomaly</span>
                          </span>
                        ) : (
                          <span className="font-mono text-[var(--snt-text-muted)]">Baseline</span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-[var(--snt-border)] text-[11px] text-[var(--snt-text-muted)] bg-[var(--snt-bg-table-head)]">
                        <th className="py-3 px-4 font-medium">Agent</th>
                        <th className="py-3 px-4 font-medium">Primary Model</th>
                        <th className="py-3 px-4 font-medium text-right">Requests</th>
                        <th className="py-3 px-4 font-medium text-right">Total Tokens</th>
                        <th className="py-3 px-4 font-medium text-right">Avg Cost / Call</th>
                        <th className="py-3 px-4 font-medium text-right">Est. Total Cost</th>
                        <th className="py-3 px-4 font-medium">Spend Posture</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--snt-border)]">
                      {summaries.map((row) => (
                        <tr key={row.agentId} className="hover:bg-[var(--snt-bg-hover)]">
                          <td className="py-3 px-4 font-medium text-[var(--snt-text-primary)]">
                            {row.agentName}
                          </td>
                          <td className="py-3 px-4 font-mono text-[var(--snt-text-secondary)]">
                            {row.model}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-[var(--snt-text-primary)]">
                            {row.requestCount}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-[var(--snt-text-secondary)]">
                            {row.totalTokens.toLocaleString()}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-[var(--snt-text-secondary)]">
                            ${row.avgCostPerCallUsd.toFixed(5)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-[var(--snt-text-primary)]">
                            ${row.totalCostUsd.toFixed(4)}
                          </td>
                          <td className="py-3 px-4">
                            {row.isCostAnomaly ? (
                              <span className="inline-flex items-center gap-1 text-xs font-mono text-[var(--snt-warn-text)]">
                                <AlertTriangle className="w-3.5 h-3.5" />
                                <span>Anomaly</span>
                              </span>
                            ) : (
                              <span className="text-xs font-mono text-[var(--snt-text-muted)]">
                                Baseline
                              </span>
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
                {pricingSaved && (
                  <span className="text-xs font-mono text-[var(--snt-ok-text)]">Rates synced</span>
                )}
                <button
                  type="button"
                  onClick={handleSavePricing}
                  className={`${SNT_BTN_PRIMARY} !py-1.5`}
                >
                  Apply Rates
                </button>
              </div>
            }
          >
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[var(--snt-border)] text-[var(--snt-text-muted)]">
                    <th className="py-2 pr-4 font-medium">Model Identifier</th>
                    <th className="py-2 px-4 font-medium">Input ($ / 1M)</th>
                    <th className="py-2 px-4 font-medium">Output ($ / 1M)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--snt-border)]">
                  {Object.entries(draftPricing).map(([modelKey, rate]) => (
                    <tr key={modelKey}>
                      <td className="py-2 pr-4 font-mono text-[var(--snt-text-primary)]">
                        {modelKey}
                      </td>
                      <td className="py-2 px-4">
                        <input
                          type="number"
                          step="0.05"
                          min="0"
                          value={rate.input}
                          onChange={(e) => handleRateChange(modelKey, 'input', e.target.value)}
                          aria-label={`${modelKey} input price`}
                          className={`${SNT_INPUT_CLASS} !w-28 !py-1 font-mono`}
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
                          className={`${SNT_INPUT_CLASS} !w-28 !py-1 font-mono`}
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
              tone="default"
            />
            <MetricTile label="Distinct Active Models" value={modelUsage.length} />
          </div>

          <SurfacePanel
            title="Enforcement Decision Mix"
            description="Distribution of gateway authorization outcomes across all observed telemetry."
            headerRight={
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--snt-text-secondary)]">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-xs bg-[var(--snt-chart-ok)]" />
                  Allowed ({decisionMix.allowed})
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-xs bg-[var(--snt-chart-warn)]" />
                  Pending ({decisionMix.pending})
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-xs bg-[var(--snt-chart-crit)]" />
                  Blocked ({decisionMix.blocked})
                </span>
              </div>
            }
          >
            {decisionMix.total === 0 ? (
              <EmptyState
                title="No decision outcomes recorded"
                description="Execute or ingest events to measure authorization distribution."
              />
            ) : (
              <div className="space-y-2.5">
                <div className="h-3 bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-sm overflow-hidden flex">
                  {decisionMix.allowed > 0 && (
                    <div
                      className="h-full bg-[var(--snt-chart-ok)]"
                      style={{ width: `${(decisionMix.allowed / decisionMix.total) * 100}%` }}
                      title={`Allowed: ${decisionMix.allowed}`}
                    />
                  )}
                  {decisionMix.pending > 0 && (
                    <div
                      className="h-full bg-[var(--snt-chart-warn)]"
                      style={{ width: `${(decisionMix.pending / decisionMix.total) * 100}%` }}
                      title={`Pending Approval: ${decisionMix.pending}`}
                    />
                  )}
                  {decisionMix.blocked > 0 && (
                    <div
                      className="h-full bg-[var(--snt-chart-crit)]"
                      style={{ width: `${(decisionMix.blocked / decisionMix.total) * 100}%` }}
                      title={`Blocked: ${decisionMix.blocked}`}
                    />
                  )}
                </div>
                <div className="flex flex-wrap justify-between text-[11px] font-mono text-[var(--snt-text-muted)] tabular-nums">
                  <span>
                    Pass Rate: {Math.round((decisionMix.allowed / decisionMix.total) * 100)}%
                  </span>
                  <span>
                    Hold / Block Rate:{' '}
                    {Math.round(
                      ((decisionMix.pending + decisionMix.blocked) / decisionMix.total) * 100
                    )}
                    %
                  </span>
                </div>
              </div>
            )}
          </SurfacePanel>

          <SurfacePanel
            title="Token Distribution by Model"
            headerRight={
              <BarChart3 className="w-4 h-4 text-[var(--snt-text-muted)]" aria-hidden="true" />
            }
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
                  const sharePct =
                    totalTokens > 0 ? Math.round((row.tokens / totalTokens) * 100) : 0;
                  return (
                    <div key={row.model} className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-mono text-[var(--snt-text-primary)]">
                          {row.model}
                        </span>
                        <span className="font-mono text-[var(--snt-text-secondary)] tabular-nums">
                          {sharePct}% share · {row.calls} calls · {row.tokens.toLocaleString()} tokens · $
                          {row.costUsd.toFixed(4)}
                        </span>
                      </div>
                      <div className="h-2 bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-sm overflow-hidden">
                        <div
                          className="h-full bg-[var(--snt-chart-primary)]"
                          style={{ width: `${pct}%` }}
                        />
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
              tone={avgLatencyAll > 2500 ? 'warning' : 'nominal'}
            />
            <MetricTile
              label="Blocked / Error Events"
              value={blockedOrErrorCount}
              tone={blockedOrErrorCount > 0 ? 'critical' : 'nominal'}
            />
            <MetricTile label="Registered Fleet Size" value={workspace.agents.length} />
          </div>

          <SurfacePanel
            title="Per-Agent Execution Reliability"
            headerRight={
              <Gauge className="w-4 h-4 text-[var(--snt-text-muted)]" aria-hidden="true" />
            }
            padded={false}
          >
            {summaries.length === 0 ? (
              <EmptyState
                title="No fleet agents registered"
                description="Register an agent to track latency and failure distributions."
              />
            ) : (
              <>
                <div className="md:hidden divide-y divide-[var(--snt-border)]">
                  {summaries.map((row) => {
                    const agentObj = workspace.agents.find((a) => a.id === row.agentId);
                    return (
                      <div key={row.agentId} className="p-4 space-y-1.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-[var(--snt-text-primary)]">
                            {row.agentName}
                          </span>
                          <span className="font-mono text-[var(--snt-text-primary)] tabular-nums">
                            {row.avgLatencyMs} ms
                          </span>
                        </div>
                        <p className="font-mono text-[11px] text-[var(--snt-text-secondary)]">
                          {row.model} · {row.requestCount} requests
                        </p>
                        <div className="flex items-center justify-between text-[11px]">
                          <span
                            className={`font-mono tabular-nums ${
                              row.failureRatePct > 25
                                ? 'text-[var(--snt-crit-text)]'
                                : 'text-[var(--snt-text-secondary)]'
                            }`}
                          >
                            Block/Error: {row.failureRatePct.toFixed(1)}%
                          </span>
                          <span className="font-mono text-[var(--snt-text-muted)] tabular-nums">
                            Cum. failures: {agentObj?.failedRequests ?? 0}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-[var(--snt-border)] text-[11px] text-[var(--snt-text-muted)] bg-[var(--snt-bg-table-head)]">
                        <th className="py-3 px-4 font-medium">Agent</th>
                        <th className="py-3 px-4 font-medium">Model</th>
                        <th className="py-3 px-4 font-medium text-right">Requests</th>
                        <th className="py-3 px-4 font-medium text-right">Avg Latency</th>
                        <th className="py-3 px-4 font-medium text-right">Block / Error Rate</th>
                        <th className="py-3 px-4 font-medium text-right">Cumulative Failures</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--snt-border)]">
                      {summaries.map((row) => {
                        const agentObj = workspace.agents.find((a) => a.id === row.agentId);
                        return (
                          <tr key={row.agentId} className="hover:bg-[var(--snt-bg-hover)]">
                            <td className="py-3 px-4 font-medium text-[var(--snt-text-primary)]">
                              {row.agentName}
                            </td>
                            <td className="py-3 px-4 font-mono text-[var(--snt-text-secondary)]">
                              {row.model}
                            </td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums text-[var(--snt-text-primary)]">
                              {row.requestCount}
                            </td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums text-[var(--snt-text-primary)]">
                              {row.avgLatencyMs} ms
                            </td>
                            <td
                              className={`py-3 px-4 text-right font-mono tabular-nums ${
                                row.failureRatePct > 25
                                  ? 'text-[var(--snt-crit-text)]'
                                  : 'text-[var(--snt-text-secondary)]'
                              }`}
                            >
                              {row.failureRatePct.toFixed(1)}%
                            </td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums text-[var(--snt-text-muted)]">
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
