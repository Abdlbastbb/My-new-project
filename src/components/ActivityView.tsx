import { useMemo, useState, type FormEvent } from 'react';
import {
  ArrowRight,
  Ban,
  CheckCircle2,
  Download,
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
  type EvidenceVerificationResult,
  type ExecutionEvidenceBundle,
  type IngestSimulationResponse,
} from '../lib/sentinelStore';
import {
  ConfirmActionDialog,
  CopyableCode,
  DetailDrawer,
  EmptyState,
  FilterButtonGroup,
  InlineNotice,
  MetricTile,
  PageHeader,
  SNT_BTN_CRITICAL,
  SNT_BTN_GHOST,
  SNT_BTN_NOMINAL,
  SNT_BTN_PRIMARY,
  SNT_BTN_SECONDARY,
  SNT_INPUT_CLASS,
  SNT_SELECT_CLASS,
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
    userRole,
    sseConnected,
    gatewayExecutions,
    executionSummary,
    refreshGatewayExecutions,
    fetchExecutionEvidence,
    verifyExecutionEvidence,
    cancelExecution,
    ingestAgentEventViaGateway,
  } = useSentinel();

  const [search, setSearch] = useState('');
  const [decisionFilter, setDecisionFilter] = useState<'all' | EventDecision>('all');
  const [expandedEventId, setExpandedEventId] = useState<string | null>(null);
  const [refreshingExecs, setRefreshingExecs] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [pendingCancelExec, setPendingCancelExec] = useState<{
    id: string;
    agentName: string;
    toolName: string;
    state: string;
  } | null>(null);
  const [execActionError, setExecActionError] = useState<string | null>(null);

  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [evidenceLoading, setEvidenceLoading] = useState(false);
  const [evidenceError, setEvidenceError] = useState<string | null>(null);
  const [selectedEvidence, setSelectedEvidence] = useState<ExecutionEvidenceBundle | null>(null);
  const [selectedExecutionId, setSelectedExecutionId] = useState<string | null>(null);
  const [verifyingEvidence, setVerifyingEvidence] = useState(false);
  const [evidenceVerification, setEvidenceVerification] =
    useState<EvidenceVerificationResult | null>(null);

  const [agentId, setAgentId] = useState<string>('');
  const [eventIdInput, setEventIdInput] = useState('');
  const [eventType, setEventType] = useState<EventType>('tool_call');
  const [actionCategory, setActionCategory] = useState<ActionCategory>('financial_tx');
  const [toolName, setToolName] = useState('stripe.refund_batch');
  const [targetResource, setTargetResource] = useState('prod/payouts/settlement_89');
  const [payloadSummary, setPayloadSummary] = useState(
    'Attempting automated payout refund of $4,200'
  );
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

  const canOperate = userRole === 'admin' || userRole === 'operator';

  const handleInspectEvidence = async (executionId: string) => {
    setSelectedExecutionId(executionId);
    setEvidenceOpen(true);
    setEvidenceLoading(true);
    setEvidenceError(null);
    setSelectedEvidence(null);
    setEvidenceVerification(null);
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

  const handleVerifyEvidenceBundle = async () => {
    if (!selectedExecutionId || !selectedEvidence) return;
    setVerifyingEvidence(true);
    setEvidenceError(null);
    try {
      const result = await verifyExecutionEvidence(selectedExecutionId, selectedEvidence);
      setEvidenceVerification(result);
    } catch (err) {
      setEvidenceError(
        err instanceof Error ? err.message : 'Cryptographic evidence verification failed.'
      );
    } finally {
      setVerifyingEvidence(false);
    }
  };

  const handleDownloadEvidenceJson = () => {
    if (!selectedEvidence) return;
    const payload = {
      exportedAt: new Date().toISOString(),
      evidence: selectedEvidence,
      verification: evidenceVerification ?? undefined,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sentinel-evidence-${selectedEvidence.executionId}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const confirmCancelExecution = async () => {
    if (!pendingCancelExec) return;
    setCancellingId(pendingCancelExec.id);
    setExecActionError(null);
    try {
      await cancelExecution(
        pendingCancelExec.id,
        'Operator cancelled execution via Execution Control'
      );
      setPendingCancelExec(null);
    } catch (err) {
      setExecActionError(err instanceof Error ? err.message : 'Execution cancellation failed.');
    } finally {
      setCancellingId(null);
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
              className={SNT_BTN_SECONDARY}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshingExecs ? 'animate-spin' : ''}`} />
              <span>{refreshingExecs ? 'Refreshing...' : 'Refresh Ledger'}</span>
            </button>
          }
        />

        <SurfacePanel
          title="Enforced Execution Boundary Lifecycle"
          description="Every protected agent side effect must traverse server-controlled state transitions before a downstream PEP accepts its capability token."
        >
          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
            {LIFECYCLE_STAGES.map((stage, idx) => (
              <span key={stage} className="inline-flex items-center gap-2">
                <span className="text-[var(--snt-text-primary)]">{stage}</span>
                {idx < LIFECYCLE_STAGES.length - 1 && (
                  <ArrowRight
                    className="w-3 h-3 text-[var(--snt-text-muted)]"
                    aria-hidden="true"
                  />
                )}
              </span>
            ))}
          </div>
        </SurfacePanel>

        {executionSummary && (
          <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <MetricTile
              label="Active Capabilities"
              value={executionSummary.activeCapabilities}
              tone="default"
            />
            <MetricTile
              label="Consumed Tokens"
              value={executionSummary.consumedCapabilities}
              tone="nominal"
            />
            <MetricTile
              label="Expired / Revoked"
              value={
                executionSummary.expiredCapabilities + (executionSummary.revokedCapabilities ?? 0)
              }
              tone={(executionSummary.revokedCapabilities ?? 0) > 0 ? 'critical' : 'default'}
            />
            <MetricTile
              label="Pending Approval"
              value={executionSummary.pendingApproval}
              tone={executionSummary.pendingApproval > 0 ? 'warning' : 'default'}
            />
            <MetricTile
              label="Completed"
              value={executionSummary.completed}
              tone="nominal"
            />
            <MetricTile
              label="Rejected / Denied"
              value={executionSummary.rejectedOrDenied}
              tone={executionSummary.rejectedOrDenied > 0 ? 'critical' : 'default'}
            />
          </section>
        )}

        {execActionError && (
          <InlineNotice tone="error" onDismiss={() => setExecActionError(null)}>
            {execActionError}
          </InlineNotice>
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
                  className={SNT_BTN_PRIMARY}
                >
                  Open Developer Onboarding
                </button>
              }
            />
          ) : (
            <>
              {/* Mobile cards */}
              <div className="md:hidden divide-y divide-[var(--snt-border)]">
                {filteredGatewayExecutions.map((ex) => {
                  const stateClass =
                    ex.state === 'COMPLETED'
                      ? 'text-[var(--snt-ok-text)]'
                      : ex.state === 'EXECUTING' || ex.state === 'APPROVED'
                        ? 'text-[var(--snt-text-primary)]'
                        : ex.state === 'APPROVAL_REQUIRED'
                          ? 'text-[var(--snt-warn-text)]'
                          : 'text-[var(--snt-crit-text)]';
                  const canCancel =
                    canOperate &&
                    (ex.state === 'REQUESTED' ||
                      ex.state === 'APPROVAL_REQUIRED' ||
                      ex.state === 'APPROVED' ||
                      ex.state === 'EXECUTING');
                  return (
                    <div key={ex.id} className="p-4 space-y-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-[var(--snt-text-primary)]">
                          {ex.agentName}
                        </span>
                        <span className={`font-mono font-semibold ${stateClass}`}>{ex.state}</span>
                      </div>
                      <p className="font-mono text-[var(--snt-text-primary)] truncate">
                        {ex.toolName}
                      </p>
                      <p className="font-mono text-[11px] text-[var(--snt-text-muted)] truncate">
                        {ex.targetResource}
                      </p>
                      <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-[var(--snt-text-secondary)] pt-1">
                        <span>
                          cap={ex.capabilityState} · v{ex.policyVersion}
                        </span>
                        <div className="flex items-center gap-2">
                          {canCancel && (
                            <button
                              type="button"
                              onClick={() =>
                                setPendingCancelExec({
                                  id: ex.id,
                                  agentName: ex.agentName,
                                  toolName: ex.toolName,
                                  state: ex.state,
                                })
                              }
                              className="text-[var(--snt-crit-text)] font-sans font-medium cursor-pointer"
                            >
                              {ex.state === 'EXECUTING' ? 'Revoke JTI' : 'Cancel'}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleInspectEvidence(ex.id)}
                            className="text-[var(--snt-text-primary)] underline underline-offset-2 font-sans font-medium cursor-pointer"
                          >
                            Inspect Evidence
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Desktop table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[var(--snt-border)] text-[11px] text-[var(--snt-text-muted)] bg-[var(--snt-bg-table-head)]">
                      <th className="py-2.5 px-3 font-medium">Execution &amp; Agent</th>
                      <th className="py-2.5 px-3 font-medium">Tool &amp; Resource</th>
                      <th className="py-2.5 px-3 font-medium">Execution State</th>
                      <th className="py-2.5 px-3 font-medium">Capability / JTI</th>
                      <th className="py-2.5 px-3 font-medium">Policy &amp; Receipt</th>
                      <th className="py-2.5 px-3 font-medium">Request → Result Digest</th>
                      <th className="py-2.5 px-3 text-right font-medium">Evidence</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--snt-border)]">
                    {filteredGatewayExecutions.map((ex) => {
                      const capColor =
                        ex.capabilityState === 'active'
                          ? 'text-[var(--snt-text-primary)]'
                          : ex.capabilityState === 'consumed'
                            ? 'text-[var(--snt-ok-text)]'
                            : ex.capabilityState === 'revoked'
                              ? 'text-[var(--snt-crit-text)]'
                              : ex.capabilityState === 'expired'
                                ? 'text-[var(--snt-warn-text)]'
                                : 'text-[var(--snt-text-muted)]';
                      const stateClass =
                        ex.state === 'COMPLETED'
                          ? 'text-[var(--snt-ok-text)]'
                          : ex.state === 'EXECUTING' || ex.state === 'APPROVED'
                            ? 'text-[var(--snt-text-primary)]'
                            : ex.state === 'APPROVAL_REQUIRED'
                              ? 'text-[var(--snt-warn-text)]'
                              : 'text-[var(--snt-crit-text)]';
                      const canCancel =
                        canOperate &&
                        (ex.state === 'REQUESTED' ||
                          ex.state === 'APPROVAL_REQUIRED' ||
                          ex.state === 'APPROVED' ||
                          ex.state === 'EXECUTING');
                      return (
                        <tr
                          key={ex.id}
                          className="hover:bg-[var(--snt-bg-hover)] transition-colors"
                        >
                          <td className="py-2.5 px-3">
                            <span className="font-medium text-[var(--snt-text-primary)] block">
                              {ex.agentName}
                            </span>
                            <span className="font-mono text-[10px] text-[var(--snt-text-muted)]">
                              {ex.id}
                            </span>
                          </td>
                          <td className="py-2.5 px-3">
                            <span className="font-mono text-[var(--snt-text-primary)] block">
                              {ex.toolName}
                            </span>
                            <span className="font-mono text-[10px] text-[var(--snt-text-muted)]">
                              {ex.targetResource}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span className={`font-mono font-semibold ${stateClass}`}>
                              {ex.state}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap space-y-0.5">
                            <span className={`block font-mono text-[11px] uppercase ${capColor}`}>
                              {ex.capabilityState}
                            </span>
                            {ex.capabilityJti && (
                              <span className="block font-mono text-[10px] text-[var(--snt-text-muted)]">
                                jti={ex.capabilityJti.slice(0, 12)}…
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-[var(--snt-text-secondary)]">
                            <span className="block">policy v{ex.policyVersion}</span>
                            <span className="text-[10px] text-[var(--snt-text-muted)]">
                              {ex.executionReceipt || '—'}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[10px] text-[var(--snt-text-secondary)] whitespace-nowrap">
                            <span>
                              {ex.requestDigest ? `${ex.requestDigest.slice(0, 10)}…` : '—'}
                            </span>
                            <span className="mx-1 text-[var(--snt-text-muted)]">→</span>
                            <span>
                              {ex.resultDigest ? `${ex.resultDigest.slice(0, 10)}…` : 'pending'}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              {canCancel && (
                                <button
                                  type="button"
                                  disabled={cancellingId === ex.id}
                                  onClick={() =>
                                    setPendingCancelExec({
                                      id: ex.id,
                                      agentName: ex.agentName,
                                      toolName: ex.toolName,
                                      state: ex.state,
                                    })
                                  }
                                  className={`${SNT_BTN_CRITICAL} !px-2 !py-1 text-[11px]`}
                                >
                                  <Ban className="w-3 h-3" />
                                  <span>{ex.state === 'EXECUTING' ? 'Revoke JTI' : 'Cancel'}</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleInspectEvidence(ex.id)}
                                className={`${SNT_BTN_SECONDARY} !px-2.5 !py-1 text-[11px]`}
                              >
                                <FileCheck2 className="w-3 h-3" />
                                <span>Inspect</span>
                              </button>
                            </div>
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
            <h3 className="font-display text-sm font-semibold text-[var(--snt-text-primary)]">
              Normalized Agent Event Ledger ({filteredEvents.length})
            </h3>
            <p className="text-xs text-[var(--snt-text-secondary)]">
              Tool calls, latency measurements, token accounting, and enforcement outcomes.
            </p>
          </div>
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[var(--snt-text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter execution history..."
              aria-label="Filter execution history"
              className={`${SNT_INPUT_CLASS} pl-8 w-64`}
            />
          </div>
        </div>

        <SurfacePanel padded={false}>
          <div className="md:hidden divide-y divide-[var(--snt-border)]">
            {filteredEvents.map((evt) => (
              <div key={evt.id} className="p-4 space-y-1.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-[var(--snt-text-primary)]">
                    {evt.agentName}
                  </span>
                  <DecisionLabel decision={evt.decision} />
                </div>
                <p className="font-mono text-[var(--snt-text-primary)] truncate">{evt.toolName}</p>
                <p className="font-mono text-[11px] text-[var(--snt-text-muted)] truncate">
                  {evt.targetResource}
                </p>
                <div className="flex items-center justify-between">
                  <RiskLevelLabel level={evt.riskLevel} />
                  <span className="font-mono text-[11px] text-[var(--snt-text-secondary)] tabular-nums">
                    {evt.latencyMs}ms · ${evt.estimatedCostUsd.toFixed(4)}
                  </span>
                </div>
              </div>
            ))}
          </div>

          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[var(--snt-border)] text-[11px] text-[var(--snt-text-muted)] bg-[var(--snt-bg-table-head)]">
                  <th className="py-2.5 px-4 font-medium">Timestamp</th>
                  <th className="py-2.5 px-4 font-medium">Agent</th>
                  <th className="py-2.5 px-4 font-medium">Event / Tool</th>
                  <th className="py-2.5 px-4 font-medium">Model</th>
                  <th className="py-2.5 px-4 font-medium">Risk</th>
                  <th className="py-2.5 px-4 font-medium">Decision</th>
                  <th className="py-2.5 px-4 text-right font-medium">Latency</th>
                  <th className="py-2.5 px-4 text-right font-medium">Cost</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--snt-border)]">
                {filteredEvents.map((evt) => (
                  <tr
                    key={evt.id}
                    className="hover:bg-[var(--snt-bg-hover)] transition-colors"
                  >
                    <td className="py-2.5 px-4 font-mono text-[11px] text-[var(--snt-text-muted)] whitespace-nowrap tabular-nums">
                      {new Date(evt.createdAtMs).toISOString().replace('T', ' ').slice(0, 19)}
                    </td>
                    <td className="py-2.5 px-4 font-medium text-[var(--snt-text-primary)] whitespace-nowrap">
                      {evt.agentName}
                    </td>
                    <td className="py-2.5 px-4">
                      <span className="font-mono text-[var(--snt-text-primary)] block">
                        {evt.toolName}
                      </span>
                      <span className="font-mono text-[11px] text-[var(--snt-text-muted)]">
                        {evt.targetResource}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 font-mono text-[var(--snt-text-secondary)] whitespace-nowrap">
                      {evt.model}
                    </td>
                    <td className="py-2.5 px-4 whitespace-nowrap">
                      <RiskLevelLabel level={evt.riskLevel} />
                    </td>
                    <td className="py-2.5 px-4 whitespace-nowrap">
                      <DecisionLabel decision={evt.decision} />
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono text-[var(--snt-text-secondary)] tabular-nums whitespace-nowrap">
                      {evt.latencyMs}ms
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono text-[var(--snt-text-primary)] tabular-nums whitespace-nowrap">
                      ${evt.estimatedCostUsd.toFixed(4)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </SurfacePanel>

        <ConfirmActionDialog
          open={Boolean(pendingCancelExec)}
          title={
            pendingCancelExec?.state === 'EXECUTING'
              ? 'Revoke Active Capability JTI & Abort Execution'
              : 'Cancel Protected Execution'
          }
          description="Terminates this execution record in the control plane and invalidates any bound capability token."
          targetLabel={
            pendingCancelExec
              ? `${pendingCancelExec.agentName} · ${pendingCancelExec.toolName} (${pendingCancelExec.id})`
              : undefined
          }
          consequence={
            pendingCancelExec?.state === 'EXECUTING'
              ? 'Downstream PEPs verifying this capability JTI will immediately reject calls with HTTP 401 CAPABILITY_REVOKED.'
              : 'Execution transitions to a terminal cancelled state and cannot be resumed.'
          }
          severity={pendingCancelExec?.state === 'EXECUTING' ? 'critical' : 'warning'}
          confirmLabel={
            pendingCancelExec?.state === 'EXECUTING' ? 'Revoke JTI & Cancel' : 'Cancel Execution'
          }
          busy={Boolean(cancellingId)}
          onConfirm={confirmCancelExecution}
          onCancel={() => {
            if (!cancellingId) setPendingCancelExec(null);
          }}
        />

        {/* Cryptographic Execution Evidence Inspector Drawer */}
        <DetailDrawer
          open={evidenceOpen}
          title="Cryptographic Execution Evidence Bundle"
          subtitle={
            selectedExecutionId ? `GET /api/v1/audit/evidence/${selectedExecutionId}` : undefined
          }
          onClose={() => setEvidenceOpen(false)}
        >
          {evidenceLoading && (
            <p className="text-xs text-[var(--snt-text-secondary)]">
              Loading server evidence &amp; verifying audit chain...
            </p>
          )}
          {evidenceError && (
            <InlineNotice tone="error" onDismiss={() => setEvidenceError(null)}>
              {evidenceError}
            </InlineNotice>
          )}
          {selectedEvidence && (
            <div className="space-y-5 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 border-b border-[var(--snt-border)] pb-4">
                <div>
                  <span className="text-[var(--snt-text-muted)] block">Lifecycle State</span>
                  <span className="font-mono text-sm font-semibold text-[var(--snt-text-primary)]">
                    {selectedEvidence.state}
                  </span>
                </div>
                <div>
                  <span className="text-[var(--snt-text-muted)] block">Policy Version</span>
                  <span className="font-mono text-sm text-[var(--snt-text-primary)]">
                    v{selectedEvidence.policyVersion}
                  </span>
                </div>
                <div>
                  <span className="text-[var(--snt-text-muted)] block">Target Audience (aud)</span>
                  <span className="font-mono text-[var(--snt-text-secondary)] break-all">
                    {selectedEvidence.audience || 'sentinel-protected-resource'}
                  </span>
                </div>
                <div>
                  <span className="text-[var(--snt-text-muted)] block">Delegated By</span>
                  <span className="font-mono text-[var(--snt-text-secondary)]">
                    {selectedEvidence.delegatedBy || 'Direct Agent Authority'}
                  </span>
                </div>
                <div>
                  <span className="text-[var(--snt-text-muted)] block">Execution Receipt</span>
                  {selectedEvidence.executionReceipt ? (
                    <CopyableCode
                      value={selectedEvidence.executionReceipt}
                      label="Copy execution receipt"
                    />
                  ) : (
                    <span className="font-mono text-[var(--snt-text-muted)]">None issued</span>
                  )}
                </div>
                <div>
                  <span className="text-[var(--snt-text-muted)] block">Approval Reference</span>
                  <span className="font-mono text-[var(--snt-text-secondary)]">
                    {selectedEvidence.approvalReference || 'Direct Policy Allow'}
                  </span>
                </div>
                <div>
                  <span className="text-[var(--snt-text-muted)] block">Capability KID / JTI</span>
                  <div className="space-y-0.5">
                    <span className="font-mono text-[11px] text-[var(--snt-text-secondary)] block">
                      {selectedEvidence.capabilityKeyId || '—'}
                    </span>
                    {selectedEvidence.capabilityJti && (
                      <CopyableCode
                        value={selectedEvidence.capabilityJti}
                        label="Copy capability JTI"
                      />
                    )}
                  </div>
                </div>
                <div>
                  <span className="text-[var(--snt-text-muted)] block">
                    PEP Consumption &amp; Outcome
                  </span>
                  <span
                    className={`font-mono text-[11px] ${
                      selectedEvidence.capabilityRevoked
                        ? 'text-[var(--snt-crit-text)]'
                        : 'text-[var(--snt-ok-text)]'
                    }`}
                  >
                    {selectedEvidence.capabilityRevoked
                      ? 'REVOKED'
                      : selectedEvidence.capabilityConsumptionResult || 'unconsumed'}{' '}
                    / {selectedEvidence.resourceExecutionOutcome || 'not_executed'}
                  </span>
                </div>
              </div>

              {selectedEvidence.capabilityRevoked && (
                <InlineNotice tone="error" title="Capability Token Explicitly Revoked">
                  <span className="font-mono text-[11px]">
                    Reason: {selectedEvidence.capabilityRevokedReason || 'Revoked'}
                    {selectedEvidence.capabilityRevokedAtMs
                      ? ` · At ${new Date(selectedEvidence.capabilityRevokedAtMs).toISOString()}`
                      : ''}
                  </span>
                </InlineNotice>
              )}

              <div className="space-y-2.5 border-b border-[var(--snt-border)] pb-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold text-[var(--snt-text-primary)]">
                    Cryptographic Digests &amp; Audit Binding
                  </p>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={verifyingEvidence}
                      onClick={handleVerifyEvidenceBundle}
                      className={`${SNT_BTN_NOMINAL} !px-2.5 !py-1 text-[11px]`}
                    >
                      <ShieldCheck className="w-3 h-3" />
                      <span>
                        {verifyingEvidence ? 'Verifying...' : 'Verify Evidence Cryptographically'}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={handleDownloadEvidenceJson}
                      className={`${SNT_BTN_SECONDARY} !px-2.5 !py-1 text-[11px]`}
                    >
                      <Download className="w-3 h-3" />
                      <span>Export JSON</span>
                    </button>
                  </div>
                </div>
                <div className="space-y-2 font-mono text-[11px] bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-md p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[var(--snt-text-muted)]">operationParamsDigest</span>
                    {selectedEvidence.operationParamsDigest ? (
                      <CopyableCode
                        value={selectedEvidence.operationParamsDigest}
                        displayValue={`${selectedEvidence.operationParamsDigest.slice(0, 24)}…`}
                        label="Copy operationParamsDigest"
                      />
                    ) : (
                      <span className="text-[var(--snt-text-muted)]">—</span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[var(--snt-text-muted)]">requestDigest</span>
                    {selectedEvidence.requestDigest ? (
                      <CopyableCode
                        value={selectedEvidence.requestDigest}
                        displayValue={`${selectedEvidence.requestDigest.slice(0, 24)}…`}
                        label="Copy requestDigest"
                      />
                    ) : (
                      <span className="text-[var(--snt-text-muted)]">—</span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[var(--snt-text-muted)]">resultDigest</span>
                    {selectedEvidence.resultDigest ? (
                      <CopyableCode
                        value={selectedEvidence.resultDigest}
                        displayValue={`${selectedEvidence.resultDigest.slice(0, 24)}…`}
                        label="Copy resultDigest"
                      />
                    ) : (
                      <span className="text-[var(--snt-text-muted)]">—</span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[var(--snt-text-muted)]">auditEntryHash</span>
                    {selectedEvidence.auditEntryHash ? (
                      <CopyableCode
                        value={selectedEvidence.auditEntryHash}
                        displayValue={`${selectedEvidence.auditEntryHash.slice(0, 24)}…`}
                        label="Copy auditEntryHash"
                      />
                    ) : (
                      <span className="text-[var(--snt-text-muted)]">—</span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[var(--snt-text-muted)]">
                      auditEntryMac (v{selectedEvidence.canonicalVersion})
                    </span>
                    {selectedEvidence.auditEntryMac ? (
                      <CopyableCode
                        value={selectedEvidence.auditEntryMac}
                        displayValue={`${selectedEvidence.auditEntryMac.slice(0, 24)}…`}
                        label="Copy auditEntryMac"
                      />
                    ) : (
                      <span className="text-[var(--snt-text-muted)]">—</span>
                    )}
                  </div>
                  {selectedEvidence.anchorReceipt && (
                    <p className="text-[var(--snt-text-secondary)] break-all pt-1 border-t border-[var(--snt-border)]">
                      <span className="text-[var(--snt-text-muted)]">anchorReceipt:</span>{' '}
                      {selectedEvidence.anchorReceipt.anchorType} ·{' '}
                      {selectedEvidence.anchorReceipt.anchorId} · worm=
                      {String(selectedEvidence.anchorReceipt.immutableWormBacked)}
                    </p>
                  )}
                  {selectedEvidence.replayProtectionStore && (
                    <p className="text-[var(--snt-text-secondary)] break-all">
                      <span className="text-[var(--snt-text-muted)]">replayStore:</span>{' '}
                      {selectedEvidence.replayProtectionStore.backend} (distributedSafe=
                      {String(selectedEvidence.replayProtectionStore.distributedSafeAcrossNodes)})
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2 pt-1">
                  {selectedEvidence.chainVerification.valid ? (
                    <span className="inline-flex items-center gap-1.5 text-[var(--snt-ok-text)] font-mono text-[11px]">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Chain Verified ({selectedEvidence.chainVerification.validLinks}/
                      {selectedEvidence.chainVerification.checkedCount} intact)
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-[var(--snt-crit-text)] font-mono text-[11px]">
                      <ShieldAlert className="w-3.5 h-3.5" />
                      Chain Verification Mismatch
                    </span>
                  )}
                </div>

                {evidenceVerification && (
                  <div
                    className={`mt-2 p-3 rounded-md border space-y-2 ${
                      evidenceVerification.valid
                        ? 'bg-[var(--snt-ok-bg)] border-[var(--snt-ok-border)]'
                        : 'bg-[var(--snt-crit-bg)] border-[var(--snt-crit-border)]'
                    }`}
                  >
                    <p
                      className={`font-semibold flex items-center gap-1.5 ${
                        evidenceVerification.valid
                          ? 'text-[var(--snt-ok-text)]'
                          : 'text-[var(--snt-crit-text)]'
                      }`}
                    >
                      {evidenceVerification.valid ? (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      ) : (
                        <ShieldAlert className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {evidenceVerification.valid
                          ? 'Cryptographic Evidence Verification Passed'
                          : 'Cryptographic Evidence Verification Failed'}
                      </span>
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 font-mono text-[10px]">
                      {Object.entries(evidenceVerification.checks).map(([k, ok]) => (
                        <div
                          key={k}
                          className="flex items-center justify-between gap-2 bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] px-2 py-1 rounded-sm"
                        >
                          <span className="text-[var(--snt-text-secondary)] truncate">{k}</span>
                          <span
                            className={
                              ok ? 'text-[var(--snt-ok-text)]' : 'text-[var(--snt-crit-text)]'
                            }
                          >
                            {ok ? 'PASS' : 'FAIL'}
                          </span>
                        </div>
                      ))}
                    </div>
                    <div className="text-[10px] text-[var(--snt-text-secondary)] space-y-0.5">
                      {evidenceVerification.trustBoundaries.map((b, i) => (
                        <p key={i}>• {b}</p>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {selectedEvidence.auditTrail && selectedEvidence.auditTrail.length > 0 && (
                <div className="space-y-2 border-b border-[var(--snt-border)] pb-4">
                  <p className="font-semibold text-[var(--snt-text-primary)]">
                    Linked Audit Events ({selectedEvidence.auditTrail.length})
                  </p>
                  <div className="divide-y divide-[var(--snt-border)]">
                    {selectedEvidence.auditTrail.map((entry) => (
                      <div key={entry.id} className="py-2 space-y-0.5">
                        <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                          <span className="text-[var(--snt-text-primary)]">{entry.action}</span>
                          <span className="text-[var(--snt-text-muted)]">{entry.severity}</span>
                        </div>
                        <p className="text-[11px] text-[var(--snt-text-secondary)] break-words">
                          {entry.summary}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <p className="font-semibold text-[var(--snt-text-primary)]">
                  Server Pipeline Trace ({selectedEvidence.pipelineTrace.length} stages)
                </p>
                {selectedEvidence.pipelineTrace.length === 0 ? (
                  <p className="text-[var(--snt-text-muted)]">
                    No stage trace entries stored on this execution.
                  </p>
                ) : (
                  <div className="divide-y divide-[var(--snt-border)]">
                    {selectedEvidence.pipelineTrace.map((step, i) => (
                      <div
                        key={`${step.stage}-${i}`}
                        className="py-2 flex items-start justify-between gap-3"
                      >
                        <div className="space-y-0.5 min-w-0">
                          <p className="font-mono text-[var(--snt-text-primary)]">{step.stage}</p>
                          <p className="text-[11px] text-[var(--snt-text-secondary)] break-words">
                            {step.detail}
                          </p>
                        </div>
                        <span
                          className={`font-mono text-[11px] shrink-0 ${
                            step.status === 'PASSED'
                              ? 'text-[var(--snt-ok-text)]'
                              : step.status === 'HELD'
                                ? 'text-[var(--snt-warn-text)]'
                                : 'text-[var(--snt-crit-text)]'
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
              className={`w-3.5 h-3.5 ${
                sseConnected ? 'text-[var(--snt-ok-text)]' : 'text-[var(--snt-warn-text)]'
              }`}
              aria-hidden="true"
            />
            <span
              className={
                sseConnected ? 'text-[var(--snt-ok-text)]' : 'text-[var(--snt-warn-text)]'
              }
            >
              {sseConnected ? 'SSE Stream Connected' : 'SSE Connecting...'}
            </span>
          </div>
        }
      />

      <SurfacePanel>
        <div className="space-y-4">
          <form onSubmit={handleDispatchEvent} className="grid grid-cols-1 md:grid-cols-12 gap-3 text-xs">
            <div className="md:col-span-3">
              <label htmlFor="sim-agent" className="block text-[var(--snt-text-secondary)] mb-1">
                Source Agent
              </label>
              <select
                id="sim-agent"
                value={selectedAgentId}
                onChange={(e) => setAgentId(e.target.value)}
                className={`${SNT_SELECT_CLASS} w-full`}
              >
                {workspace.agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({a.status})
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-3">
              <label htmlFor="sim-cat" className="block text-[var(--snt-text-secondary)] mb-1">
                Action Category
              </label>
              <select
                id="sim-cat"
                value={actionCategory}
                onChange={(e) => setActionCategory(e.target.value as ActionCategory)}
                className={`${SNT_SELECT_CLASS} w-full`}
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
              <label htmlFor="sim-tool" className="block text-[var(--snt-text-secondary)] mb-1">
                Tool / Action Name
              </label>
              <input
                id="sim-tool"
                type="text"
                required
                value={toolName}
                onChange={(e) => setToolName(e.target.value)}
                className={`${SNT_INPUT_CLASS} font-mono`}
              />
            </div>

            <div className="md:col-span-3">
              <label htmlFor="sim-resource" className="block text-[var(--snt-text-secondary)] mb-1">
                Target Resource
              </label>
              <input
                id="sim-resource"
                type="text"
                required
                value={targetResource}
                onChange={(e) => setTargetResource(e.target.value)}
                className={`${SNT_INPUT_CLASS} font-mono`}
              />
            </div>

            <div className="md:col-span-2">
              <label htmlFor="sim-type" className="block text-[var(--snt-text-secondary)] mb-1">
                Event Type
              </label>
              <select
                id="sim-type"
                value={eventType}
                onChange={(e) => setEventType(e.target.value as EventType)}
                className={`${SNT_SELECT_CLASS} w-full`}
              >
                <option value="tool_call">tool_call</option>
                <option value="permission_request">permission_request</option>
                <option value="execution">execution</option>
                <option value="auth_check">auth_check</option>
                <option value="error">error</option>
              </select>
            </div>

            <div className="md:col-span-2">
              <label htmlFor="sim-evtid" className="block text-[var(--snt-text-secondary)] mb-1">
                Optional event_id
              </label>
              <input
                id="sim-evtid"
                type="text"
                value={eventIdInput}
                onChange={(e) => setEventIdInput(e.target.value)}
                placeholder="auto-generated"
                className={`${SNT_INPUT_CLASS} font-mono`}
              />
            </div>

            <div className="md:col-span-2">
              <label htmlFor="sim-tin" className="block text-[var(--snt-text-secondary)] mb-1">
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
                  className={`${SNT_INPUT_CLASS} !px-2 font-mono`}
                />
                <input
                  id="sim-tout"
                  type="number"
                  min={0}
                  value={tokensOutput}
                  onChange={(e) => setTokensOutput(Number(e.target.value))}
                  aria-label="Tokens Out"
                  className={`${SNT_INPUT_CLASS} !px-2 font-mono`}
                />
              </div>
            </div>

            <div className="md:col-span-4">
              <label htmlFor="sim-summary" className="block text-[var(--snt-text-secondary)] mb-1">
                Payload Summary
              </label>
              <input
                id="sim-summary"
                type="text"
                value={payloadSummary}
                onChange={(e) => setPayloadSummary(e.target.value)}
                className={SNT_INPUT_CLASS}
              />
            </div>

            <div className="md:col-span-2 flex items-end">
              <button
                type="submit"
                disabled={sending || !selectedAgentId}
                className={`${SNT_BTN_PRIMARY} w-full`}
              >
                <Send className="w-3.5 h-3.5" />
                <span>{sending ? 'Sending...' : 'Send Event'}</span>
              </button>
            </div>
          </form>

          {gatewayError && (
            <InlineNotice tone="error" onDismiss={() => setGatewayError(null)}>
              {gatewayError}
            </InlineNotice>
          )}

          {gatewayResult && (
            <div
              role="status"
              className="border-t border-[var(--snt-border)] pt-3 flex flex-wrap items-center justify-between gap-3 text-xs"
            >
              <div className="flex items-center gap-3 flex-wrap">
                <span className="font-mono text-[var(--snt-text-muted)]">
                  HTTP {gatewayResult.httpStatus}
                </span>
                <span
                  className={`font-mono font-semibold ${
                    gatewayResult.decision === 'blocked'
                      ? 'text-[var(--snt-crit-text)]'
                      : gatewayResult.decision === 'pending_approval'
                        ? 'text-[var(--snt-warn-text)]'
                        : 'text-[var(--snt-ok-text)]'
                  }`}
                >
                  decision={gatewayResult.decision}
                </span>
                {gatewayResult.executionStatus && (
                  <span className="font-mono text-[var(--snt-text-muted)]">
                    status={gatewayResult.executionStatus}
                  </span>
                )}
                <span className="text-[var(--snt-text-primary)]">{gatewayResult.reason}</span>
              </div>
              {gatewayResult.matchedPolicy && (
                <span className="font-mono text-[11px] text-[var(--snt-text-muted)]">
                  Policy: {gatewayResult.matchedPolicy}
                </span>
              )}
            </div>
          )}
        </div>
      </SurfacePanel>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-[var(--snt-text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search tool, agent, resource, summary..."
            aria-label="Search activity logs"
            className={`${SNT_INPUT_CLASS} pl-8 w-64 sm:w-72`}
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
          <div className="divide-y divide-[var(--snt-border)]">
            {filteredEvents.map((evt) => {
              const expanded = expandedEventId === evt.id;
              return (
                <div
                  key={evt.id}
                  className="px-5 py-3.5 hover:bg-[var(--snt-bg-hover)] transition-colors"
                >
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2">
                    <div className="flex items-center gap-3 flex-wrap min-w-0">
                      <span className="font-mono text-[11px] text-[var(--snt-text-muted)] tabular-nums">
                        {new Date(evt.createdAtMs).toISOString().slice(11, 19)} UTC
                      </span>
                      <span className="text-xs font-medium text-[var(--snt-text-primary)]">
                        {evt.agentName}
                      </span>
                      <span className="text-[var(--snt-text-muted)]" aria-hidden="true">
                        ·
                      </span>
                      <span className="font-mono text-xs text-[var(--snt-text-primary)]">
                        {evt.toolName}
                      </span>
                      <span className="text-[var(--snt-text-muted)]" aria-hidden="true">
                        ·
                      </span>
                      <span className="font-mono text-xs text-[var(--snt-text-secondary)] truncate max-w-xs">
                        {evt.targetResource}
                      </span>
                    </div>

                    <div className="flex items-center gap-4 shrink-0 flex-wrap">
                      <RiskLevelLabel level={evt.riskLevel} />
                      <DecisionLabel decision={evt.decision} />
                      <span className="font-mono text-xs text-[var(--snt-text-secondary)] tabular-nums">
                        ${evt.estimatedCostUsd.toFixed(4)}
                      </span>
                      <span className="font-mono text-[11px] text-[var(--snt-text-muted)] tabular-nums">
                        {formatRelativeTime(evt.createdAtMs)}
                      </span>
                      <button
                        type="button"
                        onClick={() => setExpandedEventId(expanded ? null : evt.id)}
                        className={`${SNT_BTN_GHOST} !px-2 !py-0.5`}
                      >
                        {expanded ? 'Hide' : 'Details'}
                      </button>
                    </div>
                  </div>

                  {expanded && (
                    <div className="mt-3 pt-3 border-t border-[var(--snt-border)] grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                      <div className="space-y-1">
                        <p className="text-[var(--snt-text-muted)]">Payload Summary</p>
                        <p className="text-[var(--snt-text-primary)]">{evt.payloadSummary}</p>
                        <p className="text-[var(--snt-text-muted)] font-mono text-[11px] pt-1">
                          Event ID: {evt.id} · Model: {evt.model} · Tokens:{' '}
                          {evt.tokensInput.toLocaleString()} in /{' '}
                          {evt.tokensOutput.toLocaleString()} out · Latency: {evt.latencyMs}ms
                        </p>
                      </div>
                      <div className="space-y-1">
                        <p className="text-[var(--snt-text-muted)]">Risk Engine Signals</p>
                        <ul className="list-disc list-inside text-[var(--snt-text-secondary)] space-y-0.5">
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
