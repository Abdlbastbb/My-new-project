import { useMemo, useState, type FormEvent } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  FileCheck2,
  Radio,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { NavSectionId } from '../lib/navigation';
import type { ActionCategory, EventDecision, EventType } from '../lib/sentinelEngine';
import {
  useSentinel,
  type ExecutionEvidenceBundle,
  type IngestSimulationResponse,
} from '../lib/sentinelStore';
import {
  DetailDrawer,
  EmptyState,
  FilterButtonGroup,
  MetricTile,
  PageHeader,
  SurfacePanel,
} from './SentinelPrimitives';
import { DecisionLabel, RiskLevelLabel, formatRelativeTime } from './StatusText';

const LIFECYCLE_STAGES = [
  'REQUESTED',
  'VALIDATING',
  'APPROVAL_REQUIRED',
  'APPROVED',
  'EXECUTING',
  'COMPLETED / REJECTED',
];

export function ActivityView({
  section,
  onNavigate,
}: {
  section: 'activity-monitor' | 'execution-history';
  onNavigate: (target: NavSectionId, subTab?: string, agentId?: string) => void;
}) {
  const {
    workspace,
    sseConnected,
    gatewayExecutions,
    executionSummary,
    refreshGatewayExecutions,
    fetchExecutionEvidence,
    ingestAgentEventViaGateway,
  } = useSentinel();

  const [search, setSearch] = useState('');
  const [decisionFilter, setDecisionFilter] = useState<'all' | EventDecision>('all');
  const [expandedEventId, setExpandedEventId] = useState<string | null>(null);
  const [refreshingExecs, setRefreshingExecs] = useState(false);

  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [evidenceLoading, setEvidenceLoading] = useState(false);
  const [evidenceError, setEvidenceError] = useState<string | null>(null);
  const [selectedEvidence, setSelectedEvidence] = useState<ExecutionEvidenceBundle | null>(null);
  const [selectedExecutionId, setSelectedExecutionId] = useState<string | null>(null);

  const [agentId, setAgentId] = useState<string>('');
  const [eventIdInput, setEventIdInput] = useState('');
  const [eventType, setEventType] = useState<EventType>('tool_call');
  const [actionCategory, setActionCategory] = useState<ActionCategory>('financial_tx');
  const [toolName, setToolName] = useState('stripe.refund_batch');
  const [targetResource, setTargetResource] = useState('prod/payouts/settlement_89');
  const [payloadSummary, setPayloadSummary] = useState('Attempting automated payout refund of $4,200');
  const [tokensInput, setTokensInput] = useState(14000);
  const [tokensOutput, setTokensOutput] = useState(1800);
  const [sending, setSending] = useState(false);
  const [gatewayResult, setGatewayResult] = useState<IngestSimulationResponse | null>(null);
  const [gatewayError, setGatewayError] = useState<string | null>(null);

  const selectedAgentId = agentId || workspace?.agents[0]?.id || '';

  const filteredEvents = useMemo(() => {
    if (!workspace) return [];
    const q = search.trim().toLowerCase();
    return workspace.events.filter((e) => {
      if (decisionFilter !== 'all' && e.decision !== decisionFilter) return false;
      if (!q) return true;
      return (
        e.agentName.toLowerCase().includes(q) ||
        e.toolName.toLowerCase().includes(q) ||
        e.targetResource.toLowerCase().includes(q) ||
        e.payloadSummary.toLowerCase().includes(q)
      );
    });
  }, [workspace, search, decisionFilter]);

  const filteredGatewayExecutions = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return gatewayExecutions;
    return gatewayExecutions.filter(
      (ex) =>
        ex.agentName.toLowerCase().includes(q) ||
        ex.toolName.toLowerCase().includes(q) ||
        ex.targetResource.toLowerCase().includes(q) ||
        ex.id.toLowerCase().includes(q) ||
        (ex.executionReceipt ?? '').toLowerCase().includes(q)
    );
  }, [gatewayExecutions, search]);

  if (!workspace) return null;

  const handleInspectEvidence = async (executionId: string) => {
    setSelectedExecutionId(executionId);
    setEvidenceOpen(true);
    setEvidenceLoading(true);
    setEvidenceError(null);
    setSelectedEvidence(null);
    try {
      const bundle = await fetchExecutionEvidence(executionId);
      setSelectedEvidence(bundle);
    } catch (err) {
      setEvidenceError(
        err instanceof Error ? err.message : 'Unable to load cryptographic evidence bundle.'
      );
    } finally {
      setEvidenceLoading(false);
    }
  };

  const handleDispatchEvent = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedAgentId) return;
    setSending(true);
    setGatewayError(null);
    try {
      const res = await ingestAgentEventViaGateway({
        agentId: selectedAgentId,
        eventId: eventIdInput.trim() || undefined,
        eventType,
        actionCategory,
        toolName,
        targetResource,
        payloadSummary,
        tokensInput,
        tokensOutput,
      });
      setGatewayResult(res);
    } catch (err) {
      setGatewayError(err instanceof Error ? err.message : 'Failed to reach event ingestion API.');
    } finally {
      setSending(false);
    }
  };

  if (section === 'execution-history') {
    return (
      <div className="space-y-6">
        <PageHeader
          eyebrow="Execution Control"
          title={`Protected Executions & Evidence Ledger (${filteredGatewayExecutions.length})`}
          description="Server-enforced state machine, single-use Ed25519 capability JTI status, cryptographic digests, and inspectable SOEP-1.0 audit evidence bundles."
          actions={
            <button
              type="button"
              disabled={refreshingExecs}
              onClick={async () => {
                setRefreshingExecs(true);
                try {
                  await refreshGatewayExecutions();
                } finally {
                  setRefreshingExecs(false);
                }
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 rounded-md"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshingExecs ? 'animate-spin' : ''}`} />
              <span>{refreshingExecs ? 'Refreshing...' : 'Refresh Ledger'}</span>
            </button>
          }
        />

        {/* Enforced 6-Stage Execution Lifecycle Flow */}
        <SurfacePanel
          title="Enforced Execution Boundary Lifecycle"
          description="Every protected agent side effect must traverse server-controlled state transitions before a downstream PEP accepts its capability token."
        >
          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
            {LIFECYCLE_STAGES.map((stage, idx) => (
              <span key={stage} className="inline-flex items-center gap-2">
                <span className="text-slate-200">{stage}</span>
                {idx < LIFECYCLE_STAGES.length - 1 && (
                  <ArrowRight className="w-3 h-3 text-blue-400" />
                )}
              </span>
            ))}
          </div>
        </SurfacePanel>

        {executionSummary && (
          <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <MetricTile label="Active Capabilities" value={executionSummary.activeCapabilities} tone="cyan" />
            <MetricTile label="Consumed Tokens" value={executionSummary.consumedCapabilities} tone="emerald" />
            <MetricTile label="Expired / Closed" value={executionSummary.expiredCapabilities} />
            <MetricTile label="Pending Approval" value={executionSummary.pendingApproval} tone="amber" />
            <MetricTile label="Completed" value={executionSummary.completed} tone="emerald" />
            <MetricTile label="Rejected / Denied" value={executionSummary.rejectedOrDenied} tone="red" />
          </section>
        )}

        <SurfacePanel
          title="Gateway Protected Executions"
          description="Raw Ed25519 capability tokens are never exposed in listing APIs. Select Inspect Evidence to audit cryptographic traces."
          padded={false}
        >
          {filteredGatewayExecutions.length === 0 ? (
            <EmptyState
              title="No protected gateway executions recorded yet"
              description="Dispatch an action via the Node.js SDK, examples, or Live Event Gateway to inspect its capability lifecycle and evidence bundle."
              action={
                <button
                  type="button"
                  onClick={() => onNavigate('developer-docs')}
                  className="px-4 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-md"
                >
                  Open Developer Onboarding
                </button>
              }
            />
          ) : (
            <>
              {/* Mobile cards */}
              <div className="md:hidden divide-y divide-slate-800/70">
                {filteredGatewayExecutions.map((ex) => {
                  const stateClass =
                    ex.state === 'COMPLETED'
                      ? 'text-emerald-400'
                      : ex.state === 'EXECUTING' || ex.state === 'APPROVED'
                        ? 'text-cyan-300'
                        : ex.state === 'APPROVAL_REQUIRED'
                          ? 'text-amber-300'
                          : 'text-red-400';
                  return (
                    <div key={ex.id} className="p-4 space-y-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-slate-100">{ex.agentName}</span>
                        <span className={`font-mono font-semibold ${stateClass}`}>{ex.state}</span>
                      </div>
                      <p className="font-mono text-blue-300 truncate">{ex.toolName}</p>
                      <p className="font-mono text-[11px] text-slate-400 truncate">{ex.targetResource}</p>
                      <div className="flex items-center justify-between text-[11px] font-mono text-slate-400 pt-1">
                        <span>
                          cap={ex.capabilityState} · v{ex.policyVersion}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleInspectEvidence(ex.id)}
                          className="text-blue-400 hover:text-blue-300 font-sans font-medium"
                        >
                          Inspect Evidence
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Desktop table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-[11px] text-slate-400 bg-[#0A0F1D]">
                      <th className="py-2.5 px-3">Execution &amp; Agent</th>
                      <th className="py-2.5 px-3">Tool &amp; Resource</th>
                      <th className="py-2.5 px-3">Execution State</th>
                      <th className="py-2.5 px-3">Capability / JTI</th>
                      <th className="py-2.5 px-3">Policy &amp; Receipt</th>
                      <th className="py-2.5 px-3">Request → Result Digest</th>
                      <th className="py-2.5 px-3 text-right">Evidence</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {filteredGatewayExecutions.map((ex) => {
                      const capColor =
                        ex.capabilityState === 'active'
                          ? 'text-cyan-300'
                          : ex.capabilityState === 'consumed'
                            ? 'text-emerald-300'
                            : ex.capabilityState === 'expired'
                              ? 'text-amber-300'
                              : 'text-slate-400';
                      const stateClass =
                        ex.state === 'COMPLETED'
                          ? 'text-emerald-400'
                          : ex.state === 'EXECUTING' || ex.state === 'APPROVED'
                            ? 'text-cyan-300'
                            : ex.state === 'APPROVAL_REQUIRED'
                              ? 'text-amber-300'
                              : 'text-red-400';
                      return (
                        <tr key={ex.id} className="hover:bg-slate-800/20">
                          <td className="py-2.5 px-3">
                            <span className="font-medium text-slate-100 block">{ex.agentName}</span>
                            <span className="font-mono text-[10px] text-slate-500">{ex.id}</span>
                          </td>
                          <td className="py-2.5 px-3">
                            <span className="font-mono text-blue-300 block">{ex.toolName}</span>
                            <span className="font-mono text-[10px] text-slate-500">{ex.targetResource}</span>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span className={`font-mono font-semibold ${stateClass}`}>{ex.state}</span>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap space-y-0.5">
                            <span className={`block font-mono text-[11px] uppercase ${capColor}`}>
                              {ex.capabilityState}
                            </span>
                            {ex.capabilityJti && (
                              <span className="block font-mono text-[10px] text-slate-500">
                                jti={ex.capabilityJti.slice(0, 12)}…
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-slate-300">
                            <span className="block">policy v{ex.policyVersion}</span>
                            <span className="text-[10px] text-cyan-300">
                              {ex.executionReceipt || '—'}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[10px] text-slate-400 whitespace-nowrap">
                            <span>{ex.requestDigest ? `${ex.requestDigest.slice(0, 10)}…` : '—'}</span>
                            <span className="mx-1 text-slate-600">→</span>
                            <span>{ex.resultDigest ? `${ex.resultDigest.slice(0, 10)}…` : 'pending'}</span>
                          </td>
                          <td className="py-2.5 px-3 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => handleInspectEvidence(ex.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 rounded"
                            >
                              <FileCheck2 className="w-3 h-3 text-cyan-400" />
                              <span>Inspect</span>
                            </button>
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

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-sm font-semibold text-slate-100">
              Normalized Agent Event Ledger ({filteredEvents.length})
            </h3>
            <p className="text-xs text-slate-400">
              Tool calls, latency measurements, token accounting, and enforcement outcomes.
            </p>
          </div>
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter execution history..."
              aria-label="Filter execution history"
              className="pl-8 pr-3 py-1.5 text-xs bg-[#0D1322] border border-slate-800 rounded-md text-slate-100 placeholder:text-slate-500 w-64"
            />
          </div>
        </div>

        <SurfacePanel padded={false}>
          <div className="md:hidden divide-y divide-slate-800/70">
            {filteredEvents.map((evt) => (
              <div key={evt.id} className="p-4 space-y-1.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-slate-100">{evt.agentName}</span>
                  <DecisionLabel decision={evt.decision} />
                </div>
                <p className="font-mono text-blue-300 truncate">{evt.toolName}</p>
                <p className="font-mono text-[11px] text-slate-400 truncate">{evt.targetResource}</p>
                <div className="flex items-center justify-between">
                  <RiskLevelLabel level={evt.riskLevel} />
                  <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                    {evt.latencyMs}ms · ${evt.estimatedCostUsd.toFixed(4)}
                  </span>
                </div>
              </div>
            ))}
          </div>

          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-[11px] text-slate-400 bg-[#0A0F1D]">
                  <th className="py-2.5 px-4">Timestamp</th>
                  <th className="py-2.5 px-4">Agent</th>
                  <th className="py-2.5 px-4">Event / Tool</th>
                  <th className="py-2.5 px-4">Model</th>
                  <th className="py-2.5 px-4">Risk</th>
                  <th className="py-2.5 px-4">Decision</th>
                  <th className="py-2.5 px-4 text-right">Latency</th>
                  <th className="py-2.5 px-4 text-right">Cost</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {filteredEvents.map((evt) => (
                  <tr key={evt.id} className="hover:bg-slate-800/20">
                    <td className="py-2.5 px-4 font-mono text-[11px] text-slate-400 whitespace-nowrap tabular-nums">
                      {new Date(evt.createdAtMs).toISOString().replace('T', ' ').slice(0, 19)}
                    </td>
                    <td className="py-2.5 px-4 font-medium text-slate-100 whitespace-nowrap">
                      {evt.agentName}
                    </td>
                    <td className="py-2.5 px-4">
                      <span className="font-mono text-blue-300 block">{evt.toolName}</span>
                      <span className="font-mono text-[11px] text-slate-500">{evt.targetResource}</span>
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-300 whitespace-nowrap">{evt.model}</td>
                    <td className="py-2.5 px-4 whitespace-nowrap"><RiskLevelLabel level={evt.riskLevel} /></td>
                    <td className="py-2.5 px-4 whitespace-nowrap"><DecisionLabel decision={evt.decision} /></td>
                    <td className="py-2.5 px-4 text-right font-mono text-slate-300 tabular-nums whitespace-nowrap">
                      {evt.latencyMs}ms
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono text-slate-200 tabular-nums whitespace-nowrap">
                      ${evt.estimatedCostUsd.toFixed(4)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </SurfacePanel>

        {/* Cryptographic Execution Evidence Inspector Drawer */}
        <DetailDrawer
          open={evidenceOpen}
          title="Cryptographic Execution Evidence Bundle"
          subtitle={selectedExecutionId ? `GET /api/v1/audit/evidence/${selectedExecutionId}` : undefined}
          onClose={() => setEvidenceOpen(false)}
        >
          {evidenceLoading && (
            <p className="text-xs text-slate-400">Loading server evidence &amp; verifying audit chain...</p>
          )}
          {evidenceError && (
            <div className="p-3 bg-red-950/40 border border-red-800/60 rounded text-xs text-red-300">
              {evidenceError}
            </div>
          )}
          {selectedEvidence && (
            <div className="space-y-5 text-xs">
              <div className="grid grid-cols-2 gap-3 border-b border-slate-800/80 pb-4">
                <div>
                  <span className="text-slate-500 block">Lifecycle State</span>
                  <span className="font-mono text-sm font-semibold text-cyan-300">
                    {selectedEvidence.state}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Policy Version</span>
                  <span className="font-mono text-sm text-slate-100">
                    v{selectedEvidence.policyVersion}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Target Audience (aud)</span>
                  <span className="font-mono text-slate-200 break-all">
                    {selectedEvidence.audience || 'sentinel-protected-resource'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Delegated By</span>
                  <span className="font-mono text-slate-200">
                    {selectedEvidence.delegatedBy || 'Direct Agent Authority'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Execution Receipt</span>
                  <span className="font-mono text-slate-200">
                    {selectedEvidence.executionReceipt || 'None issued'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Approval Reference</span>
                  <span className="font-mono text-slate-200">
                    {selectedEvidence.approvalReference || 'Direct Policy Allow'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Capability KID / JTI</span>
                  <span className="font-mono text-[11px] text-slate-200 break-all">
                    {selectedEvidence.capabilityKeyId || '—'} · {selectedEvidence.capabilityJti || '—'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">PEP Consumption &amp; Outcome</span>
                  <span className="font-mono text-[11px] text-emerald-300">
                    {selectedEvidence.capabilityConsumptionResult || 'unconsumed'} /{' '}
                    {selectedEvidence.resourceExecutionOutcome || 'not_executed'}
                  </span>
                </div>
              </div>

              <div className="space-y-2 border-b border-slate-800/80 pb-4">
                <p className="font-semibold text-slate-200">Cryptographic Digests &amp; Audit Binding</p>
                <div className="space-y-1.5 font-mono text-[11px] bg-[#070B14] rounded p-3">
                  <p className="text-slate-400 break-all">
                    <span className="text-slate-500">operationParamsDigest:</span>{' '}
                    {selectedEvidence.operationParamsDigest || '—'}
                  </p>
                  <p className="text-slate-400 break-all">
                    <span className="text-slate-500">requestDigest:</span>{' '}
                    {selectedEvidence.requestDigest || '—'}
                  </p>
                  <p className="text-slate-400 break-all">
                    <span className="text-slate-500">resultDigest:</span>{' '}
                    {selectedEvidence.resultDigest || '—'}
                  </p>
                  <p className="text-slate-400 break-all">
                    <span className="text-slate-500">auditEntryHash:</span>{' '}
                    {selectedEvidence.auditEntryHash || '—'}
                  </p>
                  <p className="text-slate-400 break-all">
                    <span className="text-slate-500">auditEntryMac:</span>{' '}
                    {selectedEvidence.auditEntryMac || '—'} (v{selectedEvidence.canonicalVersion})
                  </p>
                  {selectedEvidence.replayProtectionStore && (
                    <p className="text-slate-400 break-all">
                      <span className="text-slate-500">replayStore:</span>{' '}
                      {selectedEvidence.replayProtectionStore.backend} (distributedSafe=
                      {String(selectedEvidence.replayProtectionStore.distributedSafeAcrossNodes)})
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2 pt-1">
                  {selectedEvidence.chainVerification.valid ? (
                    <span className="inline-flex items-center gap-1.5 text-emerald-400 font-mono text-[11px]">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Chain Verified ({selectedEvidence.chainVerification.validLinks}/
                      {selectedEvidence.chainVerification.checkedCount} intact)
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-red-400 font-mono text-[11px]">
                      <ShieldAlert className="w-3.5 h-3.5" />
                      Chain Verification Mismatch
                    </span>
                  )}
                </div>
              </div>

              {selectedEvidence.auditTrail && selectedEvidence.auditTrail.length > 0 && (
                <div className="space-y-2 border-b border-slate-800/80 pb-4">
                  <p className="font-semibold text-slate-200">
                    Linked Audit Events ({selectedEvidence.auditTrail.length})
                  </p>
                  <div className="divide-y divide-slate-800/70">
                    {selectedEvidence.auditTrail.map((entry) => (
                      <div key={entry.id} className="py-2 space-y-0.5">
                        <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                          <span className="text-blue-300">{entry.action}</span>
                          <span className="text-slate-500">{entry.severity}</span>
                        </div>
                        <p className="text-[11px] text-slate-400 break-words">{entry.summary}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <p className="font-semibold text-slate-200">
                  Server Pipeline Trace ({selectedEvidence.pipelineTrace.length} stages)
                </p>
                {selectedEvidence.pipelineTrace.length === 0 ? (
                  <p className="text-slate-500">No stage trace entries stored on this execution.</p>
                ) : (
                  <div className="divide-y divide-slate-800/70">
                    {selectedEvidence.pipelineTrace.map((step, i) => (
                      <div key={`${step.stage}-${i}`} className="py-2 flex items-start justify-between gap-3">
                        <div className="space-y-0.5 min-w-0">
                          <p className="font-mono text-slate-100">{step.stage}</p>
                          <p className="text-[11px] text-slate-400 break-words">{step.detail}</p>
                        </div>
                        <span
                          className={`font-mono text-[11px] shrink-0 ${
                            step.status === 'PASSED'
                              ? 'text-emerald-400'
                              : step.status === 'HELD'
                                ? 'text-amber-300'
                                : 'text-red-400'
                          }`}
                        >
                          {step.status}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </DetailDrawer>
      </div>
    );
  }

  // Default: Live Event Ingestion Gateway
  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Execution Control"
        title="Live Event Ingestion Gateway"
        description="Dispatch authenticated telemetry via POST /api/v1/events/ingest to test policy evaluation, duplicate event_id checks, and real-time SSE streaming."
        actions={
          <div className="inline-flex items-center gap-2 text-xs font-mono">
            <Radio
              className={`w-3.5 h-3.5 ${sseConnected ? 'text-emerald-400' : 'text-amber-400'}`}
            />
            <span className={sseConnected ? 'text-emerald-300' : 'text-amber-300'}>
              {sseConnected ? 'SSE Stream Connected' : 'SSE Connecting...'}
            </span>
          </div>
        }
      />

      <SurfacePanel>
        <div className="space-y-4">
          <form onSubmit={handleDispatchEvent} className="grid grid-cols-1 md:grid-cols-12 gap-3 text-xs">
            <div className="md:col-span-3">
              <label htmlFor="sim-agent" className="block text-slate-400 mb-1">
                Source Agent
              </label>
              <select
                id="sim-agent"
                value={selectedAgentId}
                onChange={(e) => setAgentId(e.target.value)}
                className="w-full px-3 py-2 bg-[#070B14] border border-slate-700 rounded-md text-slate-100"
              >
                {workspace.agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({a.status})
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-3">
              <label htmlFor="sim-cat" className="block text-slate-400 mb-1">
                Action Category
              </label>
              <select
                id="sim-cat"
                value={actionCategory}
                onChange={(e) => setActionCategory(e.target.value as ActionCategory)}
                className="w-full px-3 py-2 bg-[#070B14] border border-slate-700 rounded-md text-slate-100"
              >
                <option value="data_read">data_read</option>
                <option value="external_api">external_api</option>
                <option value="data_export">data_export</option>
                <option value="financial_tx">financial_tx</option>
                <option value="code_exec">code_exec</option>
                <option value="system_config">system_config</option>
                <option value="credential_access">credential_access</option>
              </select>
            </div>

            <div className="md:col-span-3">
              <label htmlFor="sim-tool" className="block text-slate-400 mb-1">
                Tool / Action Name
              </label>
              <input
                id="sim-tool"
                type="text"
                required
                value={toolName}
                onChange={(e) => setToolName(e.target.value)}
                className="w-full px-3 py-2 bg-[#070B14] border border-slate-700 rounded-md font-mono text-slate-100"
              />
            </div>

            <div className="md:col-span-3">
              <label htmlFor="sim-resource" className="block text-slate-400 mb-1">
                Target Resource
              </label>
              <input
                id="sim-resource"
                type="text"
                required
                value={targetResource}
                onChange={(e) => setTargetResource(e.target.value)}
                className="w-full px-3 py-2 bg-[#070B14] border border-slate-700 rounded-md font-mono text-slate-100"
              />
            </div>

            <div className="md:col-span-2">
              <label htmlFor="sim-type" className="block text-slate-400 mb-1">
                Event Type
              </label>
              <select
                id="sim-type"
                value={eventType}
                onChange={(e) => setEventType(e.target.value as EventType)}
                className="w-full px-3 py-2 bg-[#070B14] border border-slate-700 rounded-md text-slate-100"
              >
                <option value="tool_call">tool_call</option>
                <option value="permission_request">permission_request</option>
                <option value="execution">execution</option>
                <option value="auth_check">auth_check</option>
                <option value="error">error</option>
              </select>
            </div>

            <div className="md:col-span-2">
              <label htmlFor="sim-evtid" className="block text-slate-400 mb-1">
                Optional event_id
              </label>
              <input
                id="sim-evtid"
                type="text"
                value={eventIdInput}
                onChange={(e) => setEventIdInput(e.target.value)}
                placeholder="auto-generated"
                className="w-full px-3 py-2 bg-[#070B14] border border-slate-700 rounded-md font-mono text-slate-100"
              />
            </div>

            <div className="md:col-span-2">
              <label htmlFor="sim-tin" className="block text-slate-400 mb-1">
                Tokens In / Out
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  id="sim-tin"
                  type="number"
                  min={0}
                  value={tokensInput}
                  onChange={(e) => setTokensInput(Number(e.target.value))}
                  aria-label="Tokens In"
                  className="w-full px-2 py-2 bg-[#070B14] border border-slate-700 rounded-md font-mono text-slate-100"
                />
                <input
                  id="sim-tout"
                  type="number"
                  min={0}
                  value={tokensOutput}
                  onChange={(e) => setTokensOutput(Number(e.target.value))}
                  aria-label="Tokens Out"
                  className="w-full px-2 py-2 bg-[#070B14] border border-slate-700 rounded-md font-mono text-slate-100"
                />
              </div>
            </div>

            <div className="md:col-span-4">
              <label htmlFor="sim-summary" className="block text-slate-400 mb-1">
                Payload Summary
              </label>
              <input
                id="sim-summary"
                type="text"
                value={payloadSummary}
                onChange={(e) => setPayloadSummary(e.target.value)}
                className="w-full px-3 py-2 bg-[#070B14] border border-slate-700 rounded-md text-slate-100"
              />
            </div>

            <div className="md:col-span-2 flex items-end">
              <button
                type="submit"
                disabled={sending || !selectedAgentId}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-md disabled:opacity-50 whitespace-nowrap"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{sending ? 'Sending...' : 'Send Event'}</span>
              </button>
            </div>
          </form>

          {gatewayError && (
            <div className="text-xs text-red-300 bg-red-950/40 border border-red-800/60 rounded p-3">
              {gatewayError}
            </div>
          )}

          {gatewayResult && (
            <div
              role="status"
              className="border-t border-slate-800/80 pt-3 flex flex-wrap items-center justify-between gap-3 text-xs"
            >
              <div className="flex items-center gap-3 flex-wrap">
                <span className="font-mono text-slate-400">HTTP {gatewayResult.httpStatus}</span>
                <span className="font-mono font-semibold text-blue-300">
                  decision={gatewayResult.decision}
                </span>
                {gatewayResult.executionStatus && (
                  <span className="font-mono text-slate-400">
                    status={gatewayResult.executionStatus}
                  </span>
                )}
                <span className="text-slate-300">{gatewayResult.reason}</span>
              </div>
              {gatewayResult.matchedPolicy && (
                <span className="font-mono text-[11px] text-slate-400">
                  Policy: {gatewayResult.matchedPolicy}
                </span>
              )}
            </div>
          )}
        </div>
      </SurfacePanel>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search tool, agent, resource, summary..."
            aria-label="Search activity logs"
            className="pl-8 pr-3 py-1.5 text-xs bg-[#0D1322] border border-slate-800 rounded-md text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500 w-64 sm:w-72"
          />
        </div>

        <FilterButtonGroup<'all' | EventDecision>
          ariaLabel="Filter activity decision"
          value={decisionFilter}
          onChange={setDecisionFilter}
          options={[
            { id: 'all', label: 'All' },
            { id: 'allowed', label: 'Allowed' },
            { id: 'pending_approval', label: 'Pending Approval' },
            { id: 'blocked', label: 'Blocked' },
          ]}
        />
      </div>

      <SurfacePanel padded={false}>
        {filteredEvents.length === 0 ? (
          <EmptyState
            title="No activity events match the active filter"
            description="Adjust search or decision filters, or dispatch a live telemetry event above."
          />
        ) : (
          <div className="divide-y divide-slate-800/70">
            {filteredEvents.map((evt) => {
              const expanded = expandedEventId === evt.id;
              return (
                <div key={evt.id} className="px-5 py-3.5 hover:bg-slate-800/20 transition-colors">
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2">
                    <div className="flex items-center gap-3 flex-wrap min-w-0">
                      <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                        {new Date(evt.createdAtMs).toISOString().slice(11, 19)} UTC
                      </span>
                      <span className="text-xs font-medium text-slate-100">{evt.agentName}</span>
                      <span className="text-slate-600" aria-hidden="true">·</span>
                      <span className="font-mono text-xs text-blue-300">{evt.toolName}</span>
                      <span className="text-slate-600" aria-hidden="true">·</span>
                      <span className="font-mono text-xs text-slate-400 truncate max-w-xs">
                        {evt.targetResource}
                      </span>
                    </div>

                    <div className="flex items-center gap-4 shrink-0 flex-wrap">
                      <RiskLevelLabel level={evt.riskLevel} />
                      <DecisionLabel decision={evt.decision} />
                      <span className="font-mono text-xs text-slate-400 tabular-nums">
                        ${evt.estimatedCostUsd.toFixed(4)}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                        {formatRelativeTime(evt.createdAtMs)}
                      </span>
                      <button
                        type="button"
                        onClick={() => setExpandedEventId(expanded ? null : evt.id)}
                        className="text-xs text-blue-400 hover:text-blue-300 font-medium"
                      >
                        {expanded ? 'Hide' : 'Details'}
                      </button>
                    </div>
                  </div>

                  {expanded && (
                    <div className="mt-3 pt-3 border-t border-slate-800/70 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                      <div className="space-y-1">
                        <p className="text-slate-400">Payload Summary</p>
                        <p className="text-slate-200">{evt.payloadSummary}</p>
                        <p className="text-slate-500 font-mono text-[11px] pt-1">
                          Event ID: {evt.id} · Model: {evt.model} · Tokens:{' '}
                          {evt.tokensInput.toLocaleString()} in / {evt.tokensOutput.toLocaleString()} out ·
                          Latency: {evt.latencyMs}ms
                        </p>
                      </div>
                      <div className="space-y-1">
                        <p className="text-slate-400">Risk Engine Signals</p>
                        <ul className="list-disc list-inside text-slate-300 space-y-0.5">
                          {evt.riskReasons.map((r, idx) => (
                            <li key={idx}>{r}</li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </SurfacePanel>
    </div>
  );
}
