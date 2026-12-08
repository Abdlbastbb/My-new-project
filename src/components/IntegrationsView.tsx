import { useEffect, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Check,
  Copy,
  KeyRound,
  Plug,
  RefreshCw,
  Terminal,
  Webhook,
} from 'lucide-react';
import type { NavSectionId } from '../lib/navigation';
import { useSentinel } from '../lib/sentinelStore';
import {
  ConfirmActionDialog,
  CopyableCode,
  FilterButtonGroup,
  PageHeader,
  SNT_BTN_GHOST,
  SNT_BTN_PRIMARY,
  SNT_BTN_SECONDARY,
  SNT_INPUT_CLASS,
  SegmentedTabs,
  SurfacePanel,
} from './SentinelPrimitives';
import { AgentStatusLabel, formatRelativeTime } from './StatusText';

type CatalogFilter = 'all' | 'framework' | 'model_provider' | 'alerting';
type CredentialsTab = 'credentials' | 'webhooks' | 'catalog';
type SdkExampleTab = 'sdk' | 'http' | 'langchain' | 'langgraph' | 'n8n';

function resolveCredentialsTab(hint?: string): CredentialsTab {
  if (hint === 'webhooks' || hint === 'catalog') return hint;
  return 'credentials';
}

const BOUNDARY_MATRIX_ROWS = [
  {
    integration: 'Native TS SDK',
    intercepted: 'Protected action requests, /start, /complete, telemetry',
    notIntercepted: 'Direct process I/O outside executeProtectedAction',
    enforcementPoint: 'Gateway PEP + downstream /verify-capability',
    identityBinding: 'SHA-256 API key + optional HMAC nonce signature',
    authorizationCheck: 'Fail-closed PDP + capability token + digest binding',
    failureMode: 'Throws SentinelClientError; blocks tool callback',
    credentialHandling: 'Key hashed server-side; short-lived scoped capability',
  },
  {
    integration: 'Node.js + PEP',
    intercepted: 'Inbound HTTP resource mutations carrying x-sentinel-capability',
    notIntercepted: 'Direct DB/disk writes if network allows bypassing PEP server',
    enforcementPoint: 'createProtectedResourcePep.verifyIncomingHeaders()',
    identityBinding: 'Capability token claims (sub, jti, cid, ctg, tgt)',
    authorizationCheck: 'Server /verify-capability + single-use replay lock',
    failureMode: 'HTTP 401/403/409 aborts mutation before ledger write',
    credentialHandling: 'Only short-lived capability forwarded; never agent key',
  },
  {
    integration: 'Custom HTTP',
    intercepted: 'HTTP calls routed through /gateway/executions',
    notIntercepted: 'Unproxied third-party sockets if agent skips gateway',
    enforcementPoint: 'Control-plane Gateway + target resource verifier',
    identityBinding: 'x-sentinel-api-key + agent_id/org_id match',
    authorizationCheck: 'Pre-execution policy + UTC window + approval gate',
    failureMode: 'HTTP 401/403/409 aborts dispatch before side effect',
    credentialHandling: 'Bearer/secrets scrubbed; rotation invalidates old key',
  },
  {
    integration: 'LangChain Guard',
    intercepted: 'Wrapped tool.invoke() calls via guardLangChainTool',
    notIntercepted: 'Unwrapped standard LangChain tools',
    enforcementPoint: 'Tool wrapper pre-hook + Gateway /start lock',
    identityBinding: 'Bound SentinelAgentClient instance',
    authorizationCheck: 'Category + tool/resource glob scopes + approval',
    failureMode: 'Throws before underlying func() executes',
    credentialHandling: 'Passes executionReceipt + capabilityToken to func',
  },
  {
    integration: 'LangGraph Node',
    intercepted: 'Graph node transitions via createSentinelLangGraphNode',
    notIntercepted: 'State mutations outside guarded graph nodes',
    enforcementPoint: 'Node entrypoint; interrupts on APPROVAL_REQUIRED',
    identityBinding: 'Bound SentinelAgentClient instance',
    authorizationCheck: 'Pre-node PDP check; no wait loop on held state',
    failureMode: 'Returns blocked or interrupted_for_approval',
    credentialHandling: 'No agent secret written into graph state object',
  },
  {
    integration: 'n8n Workflow',
    intercepted: 'HTTP Request nodes calling /gateway/executions & /start',
    notIntercepted: 'Independent n8n nodes bypassing SENTINEL branch',
    enforcementPoint: 'Branch IF gate on state === EXECUTING + receipt',
    identityBinding: 'n8n credential header x-sentinel-api-key',
    authorizationCheck: 'Workflow pauses/halts unless /start yields receipt',
    failureMode: 'Workflow routes to denied/escalation branch',
    credentialHandling: 'Credential stored in n8n vault; redacted in payloads',
  },
];

export function IntegrationsView({
  section,
  initialTab,
  onNavigate,
}: {
  section: 'developer-docs' | 'api-credentials';
  initialTab?: string;
  onNavigate: (target: NavSectionId, explicitSubTab?: string, agentId?: string) => void;
}) {
  const {
    workspace,
    agentPlaintextKeys,
    rotateAgentKey,
    updateIntegration,
    testIntegrationEndpoint,
  } = useSentinel();
  const [activeTab, setActiveTab] = useState<CredentialsTab>(() =>
    resolveCredentialsTab(initialTab)
  );
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [rotatingId, setRotatingId] = useState<string | null>(null);
  const [pendingRotateAgent, setPendingRotateAgent] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [editingHosts, setEditingHosts] = useState<Record<string, string>>({});
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; message: string }>>(
    {}
  );
  const [catalogFilter, setCatalogFilter] = useState<CatalogFilter>('all');
  const [activeGuideStep, setActiveGuideStep] = useState<number>(1);
  const [sdkExampleTab, setSdkExampleTab] = useState<SdkExampleTab>('sdk');

  useEffect(() => {
    setActiveTab(resolveCredentialsTab(initialTab));
  }, [initialTab]);

  if (!workspace) return null;

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard?.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      setCopiedId(null);
    }
  };

  const confirmRotate = async () => {
    if (!pendingRotateAgent) return;
    setRotatingId(pendingRotateAgent.id);
    try {
      await rotateAgentKey(pendingRotateAgent.id);
      setPendingRotateAgent(null);
    } finally {
      setRotatingId(null);
    }
  };

  const handleTestEndpoint = async (id: string, fallbackHost: string) => {
    const raw = (editingHosts[id] ?? fallbackHost).trim();
    const urlToTest =
      raw.startsWith('http://') || raw.startsWith('https://')
        ? raw
        : raw
          ? `https://${raw}/sentinel-webhook`
          : '';
    if (!urlToTest) {
      setTestResults((prev) => ({
        ...prev,
        [id]: { ok: false, message: 'Enter an HTTPS endpoint URL or host before validating.' },
      }));
      return;
    }
    setTestingId(id);
    try {
      const res = await testIntegrationEndpoint(id, urlToTest);
      setTestResults((prev) => ({
        ...prev,
        [id]: { ok: res.ok, message: res.message },
      }));
      if (res.ok && res.endpointHost) {
        setEditingHosts((prev) => ({ ...prev, [id]: res.endpointHost! }));
      }
    } finally {
      setTestingId(null);
    }
  };

  const primaryAgent = workspace.agents[0];
  const origin = window.location.origin;

  const curlSnippet = `curl -X POST "${origin}/api/v1/events/ingest" \\
  -H "Content-Type: application/json" \\
  -H "x-sentinel-api-key: <AGENT_API_KEY>" \\
  -d '{
    "event_id": "evt_unique_001",
    "agent_id": "${primaryAgent?.id || 'agt_id'}",
    "organization_id": "${workspace.organization.id}",
    "event_type": "tool_call",
    "action": "data_export",
    "resource": "snowflake.customer_records",
    "timestamp": "${new Date().toISOString()}",
    "metadata": {
      "toolName": "snowflake.export_csv",
      "payloadSummary": "Export billing table snapshot",
      "model": "gpt-4o",
      "tokensInput": 1800,
      "tokensOutput": 520
    }
  }'`;

  if (section === 'developer-docs') {
    const activeAgentId = primaryAgent?.id || 'agt_fin_reconciler';
    const activeOrgId = workspace.organization.id;

    const frameworkSnippets: Record<SdkExampleTab, { label: string; subtitle: string; code: string }> = {
      sdk: {
        label: 'TypeScript SDK',
        subtitle: 'Fail-closed execution wrapper with automatic approval polling',
        code: `import { SentinelAgentClient } from './src/sdk/sentinelClient';

const client = new SentinelAgentClient({
  baseUrl: '${origin}',
  apiKey: process.env.SENTINEL_AGENT_KEY!,
  agentId: '${activeAgentId}',
  organizationId: '${activeOrgId}',
  signingSecret: process.env.SENTINEL_SIGNING_SECRET, // optional HMAC-SHA256 signing
});

// Explicit Enforcement Lifecycle:
// REQUESTED -> VALIDATING -> APPROVAL_REQUIRED -> APPROVED -> EXECUTING -> COMPLETED
const result = await client.executeProtectedAction(
  {
    actionCategory: 'financial_tx',
    toolName: 'stripe.bulk_refund',
    targetResource: 'prod/payouts/batch_09',
    idempotencyKey: 'refund-batch-09',
    payloadSummary: 'Refund 3 duplicate charges',
  },
  async ({ executionReceipt, capabilityToken }) => {
    // Forward x-sentinel-capability to downstream PEP resource
    return { refundedCount: 3, receipt: executionReceipt, hasCap: Boolean(capabilityToken) };
  },
  { pollIntervalMs: 1000, timeoutMs: 60_000 }
);`,
      },
      http: {
        label: 'HTTP Gateway API',
        subtitle: 'Language-agnostic gateway workflow (executions -> start lock -> verify -> complete)',
        code: `// 1. Request pre-execution policy evaluation
const execRes = await fetch('${origin}/api/v1/gateway/executions', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'x-sentinel-api-key': process.env.SENTINEL_AGENT_KEY!,
  },
  body: JSON.stringify({
    agent_id: '${activeAgentId}',
    organization_id: '${activeOrgId}',
    actionCategory: 'data_read',
    toolName: 'zendesk.fetch_ticket',
    targetResource: 'tickets/ZD-90124',
    idempotencyKey: 'ticket-read-90124',
  }),
});
const { execution } = await execRes.json();

// 2. Claim single-use /start lock and mint short-lived Ed25519 capability token
const startRes = await fetch(\`${origin}/api/v1/gateway/executions/\${execution.id}/start\`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'x-sentinel-api-key': process.env.SENTINEL_AGENT_KEY!,
  },
  body: JSON.stringify({ requestDigest: execution.requestDigest }),
});
const { executionReceipt, capabilityToken } = await startRes.json();

// 3. Forward capabilityToken + executionReceipt to downstream PEP, then call /complete`,
      },
      langchain: {
        label: 'LangChain Guard',
        subtitle: 'Wrap sensitive LangChain tools so unapproved tool calls never execute',
        code: `import { SentinelAgentClient, guardLangChainTool } from './src/sdk/sentinelClient';

const client = new SentinelAgentClient({
  baseUrl: '${origin}',
  apiKey: process.env.SENTINEL_AGENT_KEY!,
  agentId: '${activeAgentId}',
  organizationId: '${activeOrgId}',
});

const kbSearchTool = guardLangChainTool<{ query: string }, { hits: string[]; capabilityIssued: boolean }>({
  client,
  name: 'kb.semantic_lookup',
  description: 'Search internal enterprise runbooks',
  actionCategory: 'data_read',
  resolveTargetResource: (input) => \`docs/search?q=\${encodeURIComponent(input.query)}\`,
  func: async (input, receipt, capabilityToken) => {
    // Only reached after SENTINEL policy approval & single-use /start lock
    return {
      hits: [\`Runbook for \${input.query}\`],
      capabilityIssued: Boolean(capabilityToken),
    };
  },
});

const result = await kbSearchTool.invoke({ query: 'sso-saml-rotation' });`,
      },
      langgraph: {
        label: 'LangGraph Node',
        subtitle: 'Interrupt graph transitions cleanly on APPROVAL_REQUIRED without looping',
        code: `import { SentinelAgentClient, createSentinelLangGraphNode } from './src/sdk/sentinelClient';

const client = new SentinelAgentClient({
  baseUrl: '${origin}',
  apiKey: process.env.SENTINEL_AGENT_KEY!,
  agentId: '${activeAgentId}',
  organizationId: '${activeOrgId}',
});

const guardedPayoutNode = createSentinelLangGraphNode({
  client,
  nodeName: 'stripe.bulk_refund',
  actionCategory: 'financial_tx',
  resolveResource: (state: { batchId: string }) => \`prod/payouts/\${state.batchId}\`,
  nodeFn: async (state, receipt, capabilityToken) => {
    // Verify x-sentinel-capability on downstream service via /verify-capability
    return { status: \`settled:\${receipt}\`, hasCap: Boolean(capabilityToken) };
  },
});

const transition = await guardedPayoutNode({ batchId: 'batch_2026_12' });`,
      },
      n8n: {
        label: 'n8n Workflow JSON',
        subtitle: 'HTTP Request + IF gate workflow template bound to this workspace',
        code: JSON.stringify(
          {
            name: 'SENTINEL Protected Agent Execution Workflow',
            nodes: [
              {
                name: 'Request Execution Gate',
                method: 'POST',
                url: `${origin}/api/v1/gateway/executions`,
                headers: { 'x-sentinel-api-key': '={{$env.SENTINEL_AGENT_KEY}}' },
                body: {
                  agent_id: activeAgentId,
                  organization_id: activeOrgId,
                  actionCategory: 'financial_tx',
                  toolName: 'stripe.bulk_refund',
                  targetResource: 'prod/payouts/{{$json.batchId}}',
                },
              },
              {
                name: 'Check Decision (IF state === APPROVED)',
                next: `POST ${origin}/api/v1/gateway/executions/{{$json.execution.id}}/start`,
              },
              {
                name: 'Forward Downstream PEP Headers',
                headers: {
                  'x-sentinel-capability': '={{$json.capabilityToken}}',
                  'x-sentinel-receipt': '={{$json.executionReceipt}}',
                },
              },
            ],
          },
          null,
          2
        ),
      },
    };

    const activeFrameworkSnippet = frameworkSnippets[sdkExampleTab];

    const onboardingSteps = [
      {
        step: 1,
        title: 'Issue Agent Credentials',
        summary:
          'Register an autonomous agent or rotate an existing SHA-256 API key inside Credentials & Catalog.',
        ctaLabel: 'Open Credentials',
        onClick: () => onNavigate('api-credentials', 'credentials'),
      },
      {
        step: 2,
        title: 'Configure SDK Client',
        summary:
          'Instantiate SentinelAgentClient with SENTINEL_URL, your agent API key, and optional HMAC signingSecret.',
        ctaLabel: 'Inspect SDK Code',
        onClick: () => setActiveGuideStep(2),
      },
      {
        step: 3,
        title: 'Bind Agent Identity',
        summary:
          'Every API call is cryptographically bound to agent_id, org_id, environment, and server-side key hash.',
        ctaLabel: 'Open Agent Profile',
        onClick: () => onNavigate('agent-details', 'profile', primaryAgent?.id),
      },
      {
        step: 4,
        title: 'Define Least-Privilege Scopes',
        summary:
          'Restrict allowed action categories, globbed tool/target scopes, and credential expiry windows per agent.',
        ctaLabel: 'Edit Capabilities',
        onClick: () => onNavigate('agent-details', 'capabilities', primaryAgent?.id),
      },
      {
        step: 5,
        title: 'Enforce Gateway & Downstream PEP',
        summary:
          'Wrap side-effect tools with executeProtectedAction and verify x-sentinel-capability on target servers via createProtectedResourcePep.',
        ctaLabel: 'View Endpoint Contracts',
        onClick: () => setActiveGuideStep(5),
      },
      {
        step: 6,
        title: 'Verify Live Event Ingestion',
        summary:
          'Send a signed or dry-run telemetry event through the gateway and confirm fail-closed PDP evaluation.',
        ctaLabel: 'Open Live Gateway',
        onClick: () => onNavigate('activity-monitor'),
      },
      {
        step: 7,
        title: 'Monitor Protected Executions',
        summary:
          'Inspect execution state transitions, capability JTIs, and verifiable evidence bundles in real time.',
        ctaLabel: 'Open Executions',
        onClick: () => onNavigate('execution-history'),
      },
    ];

    const selectedGuide =
      onboardingSteps.find((s) => s.step === activeGuideStep) ?? onboardingSteps[0];

    return (
      <div className="space-y-6">
        <PageHeader
          eyebrow="Developer Platform"
          title="Developer Onboarding, SDK & Security Boundaries"
          description="Guided 7-step integration workflow, TypeScript SDK contracts, downstream PEP verification, and explicit runtime boundaries across TypeScript, Node.js, LangChain, LangGraph, and n8n."
          actions={
            <button
              type="button"
              onClick={() => onNavigate('api-credentials', 'credentials')}
              className={SNT_BTN_PRIMARY}
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>Manage API Credentials</span>
            </button>
          }
        />

        {/* 7-Step Developer Onboarding Workflow */}
        <SurfacePanel
          title="7-Step Agent Integration Workflow"
          description="Follow each checkpoint to move an autonomous agent from key issuance to downstream PEP enforcement."
        >
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-2">
              {onboardingSteps.map((s) => {
                const selected = s.step === activeGuideStep;
                return (
                  <button
                    key={s.step}
                    type="button"
                    onClick={() => setActiveGuideStep(s.step)}
                    className={`p-3 rounded-md border text-left transition-colors cursor-pointer ${
                      selected
                        ? 'bg-[var(--snt-bg-elevated)] border-[var(--snt-text-primary)] text-[var(--snt-text-primary)]'
                        : 'bg-[var(--snt-bg-inset)] border-[var(--snt-border)] text-[var(--snt-text-secondary)] hover:text-[var(--snt-text-primary)] hover:border-[var(--snt-border-strong)]'
                    }`}
                  >
                    <p
                      className={`font-mono text-[10px] ${
                        selected ? 'text-[var(--snt-text-primary)] font-semibold' : 'text-[var(--snt-text-muted)]'
                      }`}
                    >
                      STEP 0{s.step}
                    </p>
                    <p className="text-xs font-medium mt-1 leading-snug">{s.title}</p>
                  </button>
                );
              })}
            </div>

            <div className="p-4 rounded-md bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1">
                <p className="text-xs font-semibold text-[var(--snt-text-primary)]">
                  Step {selectedGuide.step}: {selectedGuide.title}
                </p>
                <p className="text-xs text-[var(--snt-text-secondary)] leading-relaxed">
                  {selectedGuide.summary}
                </p>
              </div>
              <button
                type="button"
                onClick={selectedGuide.onClick}
                className={`${SNT_BTN_SECONDARY} shrink-0`}
              >
                <span>{selectedGuide.ctaLabel}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </SurfacePanel>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <SurfacePanel
            title="SDK & Framework Integration Snippets"
            headerRight={
              <button
                type="button"
                onClick={() => handleCopy(`sdk-doc-${sdkExampleTab}`, activeFrameworkSnippet.code)}
                className={SNT_BTN_GHOST}
              >
                {copiedId === `sdk-doc-${sdkExampleTab}` ? (
                  <Check className="w-3.5 h-3.5 text-[var(--snt-ok-text)]" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedId === `sdk-doc-${sdkExampleTab}` ? 'Copied' : 'Copy'}</span>
              </button>
            }
          >
            <div className="space-y-3">
              <FilterButtonGroup
                options={[
                  { id: 'sdk', label: 'TypeScript SDK' },
                  { id: 'http', label: 'HTTP Gateway' },
                  { id: 'langchain', label: 'LangChain' },
                  { id: 'langgraph', label: 'LangGraph' },
                  { id: 'n8n', label: 'n8n Workflow' },
                ]}
                value={sdkExampleTab}
                onChange={setSdkExampleTab}
                ariaLabel="Select framework integration snippet"
              />
              <div className="flex items-center gap-2 text-xs text-[var(--snt-text-secondary)]">
                <Terminal className="w-3.5 h-3.5 text-[var(--snt-text-muted)] shrink-0" />
                <span>{activeFrameworkSnippet.subtitle}</span>
              </div>
              <pre className="bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-md p-4 text-[11px] font-mono text-[var(--snt-text-primary)] overflow-x-auto leading-relaxed">
                {activeFrameworkSnippet.code}
              </pre>
              <div className="text-[11px] text-[var(--snt-text-secondary)] space-y-1">
                <p className="font-semibold text-[var(--snt-text-primary)]">
                  Runnable Repository Examples (/examples/README.md):
                </p>
                <p className="font-mono text-[var(--snt-text-muted)]">
                  /examples/nodejs-pep-resource-agent.ts · /examples/custom-http-agent.ts
                </p>
                <p className="font-mono text-[var(--snt-text-muted)]">
                  /examples/langchain-tool-guard.ts · /examples/langgraph-node-guard.ts ·
                  /examples/n8n-workflow.json
                </p>
                <p className="text-[var(--snt-text-secondary)] pt-1">
                  Exports{' '}
                  <code className="font-mono text-[var(--snt-text-primary)]">
                    createProtectedResourcePep
                  </code>
                  ,{' '}
                  <code className="font-mono text-[var(--snt-text-primary)]">
                    createFinancialTransactionGuard
                  </code>
                  ,{' '}
                  <code className="font-mono text-[var(--snt-text-primary)]">
                    createDatabaseOperationGuard
                  </code>
                  ,{' '}
                  <code className="font-mono text-[var(--snt-text-primary)]">
                    createRestApiPepGuard
                  </code>
                  ,{' '}
                  <code className="font-mono text-[var(--snt-text-primary)]">
                    createFileExportGuard
                  </code>
                  , and{' '}
                  <code className="font-mono text-[var(--snt-text-primary)]">
                    getExecutionEvidence
                  </code>
                  .
                </p>
              </div>
            </div>
          </SurfacePanel>

          <SurfacePanel
            title="SOEP-1.0 Gateway & Ed25519 Signing Contracts"
            headerRight={
              <BookOpen className="w-4 h-4 text-[var(--snt-text-muted)]" aria-hidden="true" />
            }
          >
            <div className="divide-y divide-[var(--snt-border)] text-xs text-[var(--snt-text-secondary)]">
              <div className="py-2.5">
                <span className="font-mono font-semibold text-[var(--snt-text-primary)]">
                  GET /.well-known/sentinel-enforcement-protocol.json &amp;
                  /.well-known/sentinel-jwks.json
                </span>{' '}
                — Public SOEP-1.0 protocol discovery manifest and Ed25519 public JWKS verification
                key ring.
              </div>
              <div className="py-2.5">
                <span className="font-mono font-semibold text-[var(--snt-text-primary)]">
                  POST /api/v1/gateway/executions
                </span>{' '}
                — Creates tracked execution (
                <code className="font-mono text-[var(--snt-text-primary)]">APPROVED</code>,{' '}
                <code className="font-mono text-[var(--snt-text-primary)]">APPROVAL_REQUIRED</code>{' '}
                202, or <code className="font-mono text-[var(--snt-text-primary)]">REJECTED</code>{' '}
                403) with idempotency keys, argument binding, and monotonic{' '}
                <code className="font-mono text-[var(--snt-text-primary)]">delegation</code>{' '}
                narrowing.
              </div>
              <div className="py-2.5">
                <span className="font-mono font-semibold text-[var(--snt-text-primary)]">
                  POST /api/v1/gateway/executions/:id/start
                </span>{' '}
                — Acquires concurrency lock, checks credential expiry, post-approval{' '}
                <code className="font-mono text-[var(--snt-text-primary)]">requestDigest</code>{' '}
                binding &amp; policy drift, issues{' '}
                <code className="font-mono text-[var(--snt-text-primary)]">rcp_*</code> receipt +
                Ed25519{' '}
                <code className="font-mono text-[var(--snt-text-primary)]">sentinel-cap+jwt</code>{' '}
                capability token (<code className="font-mono text-[var(--snt-text-primary)]">kid</code>
                ,{' '}
                <code className="font-mono text-[var(--snt-text-primary)]">
                  operationParamsDigest
                </code>
                ).
              </div>
              <div className="py-2.5">
                <span className="font-mono font-semibold text-[var(--snt-text-primary)]">
                  POST /api/v1/gateway/verify-capability
                </span>{' '}
                — Accepts{' '}
                <code className="font-mono text-[var(--snt-text-primary)]">
                  x-sentinel-service-key
                </code>{' '}
                (<code className="font-mono text-[var(--snt-text-primary)]">snt_srv_*</code>) or
                agent auth; verifies Ed25519 signature, revoked{' '}
                <code className="font-mono text-[var(--snt-text-primary)]">kid</code>, service
                audience,{' '}
                <code className="font-mono text-[var(--snt-text-primary)]">
                  operationParamsDigest
                </code>
                , and atomic single-use{' '}
                <code className="font-mono text-[var(--snt-text-primary)]">jti</code> consumption.
              </div>
              <div className="py-2.5">
                <span className="font-mono font-semibold text-[var(--snt-text-primary)]">
                  POST /api/v1/gateway/executions/:id/complete &amp; GET /api/v1/gateway/executions
                </span>{' '}
                — Finalizes state (
                <code className="font-mono text-[var(--snt-text-primary)]">COMPLETED</code>/
                <code className="font-mono text-[var(--snt-text-primary)]">FAILED</code>) with{' '}
                <code className="font-mono text-[var(--snt-text-primary)]">AUDIT_COMMIT</code>;
                lists token-redacted execution &amp; capability status.
              </div>
              <div className="py-2.5">
                <span className="font-mono font-semibold text-[var(--snt-text-primary)]">
                  GET /api/v1/audit/evidence/:id &amp; /api/v1/service-identities
                </span>{' '}
                — Exports SOEP-1.0 verifiable evidence bundles and manages audience-bound downstream
                PEP service identities.
              </div>
              <div className="py-2.5">
                <span className="font-mono font-semibold text-[var(--snt-text-primary)]">
                  Optional Request Signing Headers
                </span>{' '}
                —{' '}
                <code className="font-mono text-[var(--snt-text-primary)]">
                  x-sentinel-timestamp
                </code>{' '}
                (ms, ±5m skew),{' '}
                <code className="font-mono text-[var(--snt-text-primary)]">x-sentinel-nonce</code>{' '}
                (10m persistent replay window),{' '}
                <code className="font-mono text-[var(--snt-text-primary)]">
                  x-sentinel-signature
                </code>{' '}
                (
                <code className="font-mono text-[var(--snt-text-primary)]">
                  HMAC-SHA256(METHOD|PATH|TS|NONCE|RAWBODY)
                </code>
                ).
              </div>
            </div>
          </SurfacePanel>
        </div>

        <SurfacePanel
          title="Integration Security Boundary Matrix (Explicit Guarantees)"
          description="SENTINEL enforces pre-execution gates at the gateway and downstream PEP verifiers — it cannot intercept out-of-band OS syscalls executed by unmanaged processes."
          padded={false}
        >
          <div className="md:hidden divide-y divide-[var(--snt-border)]">
            {BOUNDARY_MATRIX_ROWS.map((row) => (
              <div key={row.integration} className="p-4 space-y-2 text-xs">
                <p className="font-semibold text-[var(--snt-text-primary)]">{row.integration}</p>
                <p className="font-mono text-[11px] text-[var(--snt-text-primary)]">
                  {row.enforcementPoint}
                </p>
                <div className="space-y-1 text-[11px] text-[var(--snt-text-secondary)]">
                  <p>
                    <span className="text-[var(--snt-text-muted)]">Intercepted:</span>{' '}
                    {row.intercepted}
                  </p>
                  <p>
                    <span className="text-[var(--snt-text-muted)]">Not Intercepted:</span>{' '}
                    {row.notIntercepted}
                  </p>
                  <p>
                    <span className="text-[var(--snt-text-muted)]">Authorization:</span>{' '}
                    {row.authorizationCheck}
                  </p>
                  <p className="text-[var(--snt-warn-text)]">
                    <span className="text-[var(--snt-text-muted)]">Failure Mode:</span>{' '}
                    {row.failureMode}
                  </p>
                </div>
              </div>
            ))}
          </div>

          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left text-[11px] border-collapse">
              <thead>
                <tr className="border-b border-[var(--snt-border)] bg-[var(--snt-bg-table-head)] text-[var(--snt-text-muted)]">
                  <th className="py-2.5 px-3 font-medium">Integration</th>
                  <th className="py-2.5 px-3 font-medium">Intercepted</th>
                  <th className="py-2.5 px-3 font-medium">Not Intercepted</th>
                  <th className="py-2.5 px-3 font-medium">Enforcement Point</th>
                  <th className="py-2.5 px-3 font-medium">Identity Binding</th>
                  <th className="py-2.5 px-3 font-medium">Authorization Check</th>
                  <th className="py-2.5 px-3 font-medium">Failure Mode</th>
                  <th className="py-2.5 px-3 font-medium">Credential Handling</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--snt-border)] text-[var(--snt-text-secondary)]">
                {BOUNDARY_MATRIX_ROWS.map((row) => (
                  <tr
                    key={row.integration}
                    className="hover:bg-[var(--snt-bg-hover)] align-top transition-colors"
                  >
                    <td className="py-2.5 px-3 font-medium text-[var(--snt-text-primary)] whitespace-nowrap">
                      {row.integration}
                    </td>
                    <td className="py-2.5 px-3">{row.intercepted}</td>
                    <td className="py-2.5 px-3 text-[var(--snt-text-muted)]">
                      {row.notIntercepted}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[var(--snt-text-primary)]">
                      {row.enforcementPoint}
                    </td>
                    <td className="py-2.5 px-3">{row.identityBinding}</td>
                    <td className="py-2.5 px-3">{row.authorizationCheck}</td>
                    <td className="py-2.5 px-3 text-[var(--snt-warn-text)]">
                      {row.failureMode}
                    </td>
                    <td className="py-2.5 px-3">{row.credentialHandling}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </SurfacePanel>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 text-xs">
          <SurfacePanel title="Security Architecture">
            <p className="text-[var(--snt-text-secondary)] leading-relaxed">
              Agent keys are stored only as SHA-256 hashes and verified with timing-safe comparison.
              Server-side RBAC enforces{' '}
              <code className="font-mono text-[var(--snt-text-primary)]">viewer</code>,{' '}
              <code className="font-mono text-[var(--snt-text-primary)]">operator</code>, and{' '}
              <code className="font-mono text-[var(--snt-text-primary)]">admin</code> privileges
              across containment, policy simulation, gateway sync, and approval decisions. Payloads
              are scrubbed for secrets and regulated patterns before persistence.
            </p>
          </SurfacePanel>
          <SurfacePanel title="Deployment, Backup & Recovery">
            <p className="text-[var(--snt-text-secondary)] leading-relaxed">
              Tenant records reside in Cloud Firestore (
              <code className="font-mono text-[var(--snt-text-primary)]">firestore.rules</code>).
              Active gateway executions, replay nonces, dedupe caches, hash-chained + HMAC-signed
              audit logs, and webhook DLQ snapshots flush atomically to{' '}
              <code className="font-mono text-[var(--snt-text-primary)]">
                .sentinel-runtime/gateway-state.json
              </code>
              . Use Organization &amp; Privacy → Export Archive for portable JSON backups.
            </p>
          </SurfacePanel>
          <SurfacePanel title="Troubleshooting & Known Boundaries">
            <p className="text-[var(--snt-text-secondary)] leading-relaxed">
              HTTP 409 indicates duplicate event/nonce replay, capability replay, payload conflict
              on an idempotency key, policy drift, expired approvals, or concurrent{' '}
              <code className="font-mono text-[var(--snt-text-primary)]">/start</code> lock
              contention; 429 includes{' '}
              <code className="font-mono text-[var(--snt-text-primary)]">Retry-After</code>.
              Current gateway state persistence targets a single Node instance; external WORM
              object-lock storage and KMS/HSM custody require external infrastructure configuration
              (live checkout requires PayPal Business Subscriptions credentials &amp; Plan IDs).
            </p>
          </SurfacePanel>
        </div>
      </div>
    );
  }

  const webhooks = workspace.integrations.filter((i) => i.category === 'alerting');
  const filteredConnectors = workspace.integrations.filter((i) =>
    catalogFilter === 'all' ? true : i.category === catalogFilter
  );

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Developer Platform"
        title="Credentials, Webhooks & Integration Catalog"
        description="Manage per-agent SHA-256 credentials, SSRF-guarded outbound webhook endpoints, and connector validation states."
      />

      <SegmentedTabs
        tabs={[
          { id: 'credentials', label: 'API Credentials', count: workspace.agents.length },
          { id: 'webhooks', label: 'Webhook Endpoints (SSRF-Guarded)', count: webhooks.length },
          { id: 'catalog', label: 'Integration Catalog', count: workspace.integrations.length },
        ]}
        value={activeTab}
        onChange={setActiveTab}
        ariaLabel="Credentials and integrations tabs"
      />

      {activeTab === 'credentials' && (
        <div className="space-y-6">
          <SurfacePanel
            title="Agent API Credentials & Cryptographic Keys"
            description="Plaintext tokens are shown only during initial issuance or rotation in the active session."
            padded={false}
          >
            <div className="md:hidden divide-y divide-[var(--snt-border)]">
              {workspace.agents.map((ag) => {
                const sessionKey = agentPlaintextKeys[ag.id];
                return (
                  <div key={ag.id} className="p-4 space-y-2.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="font-medium text-[var(--snt-text-primary)]">{ag.name}</p>
                        <CopyableCode value={ag.id} label={`Copy agent ID ${ag.id}`} />
                      </div>
                      <AgentStatusLabel status={ag.status} />
                    </div>
                    <p className="font-mono text-[11px] text-[var(--snt-text-secondary)]">
                      Prefix: {ag.apiKeyPrefix}
                    </p>
                    <div className="flex items-center justify-between gap-2 pt-1">
                      {sessionKey && !ag.keyRevoked ? (
                        <button
                          type="button"
                          onClick={() => handleCopy(ag.id, sessionKey)}
                          className="inline-flex items-center gap-1.5 text-xs font-mono text-[var(--snt-ok-text)] cursor-pointer"
                        >
                          {copiedId === ag.id ? (
                            <>
                              <Check className="w-3.5 h-3.5" />
                              <span>Copied Key</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" />
                              <span>Copy Key</span>
                            </>
                          )}
                        </button>
                      ) : (
                        <span className="text-[11px] font-mono text-[var(--snt-text-muted)]">
                          {ag.keyRevoked ? 'Revoked' : 'Hash stored only'}
                        </span>
                      )}
                      <button
                        type="button"
                        disabled={rotatingId === ag.id}
                        onClick={() => setPendingRotateAgent({ id: ag.id, name: ag.name })}
                        className={`${SNT_BTN_SECONDARY} !py-1.5`}
                      >
                        <RefreshCw className="w-3 h-3" />
                        <span>{rotatingId === ag.id ? 'Rotating...' : 'Rotate Key'}</span>
                      </button>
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
                    <th className="py-3 px-4 font-medium">Status</th>
                    <th className="py-3 px-4 font-medium">Key Prefix</th>
                    <th className="py-3 px-4 font-medium">Session Secret</th>
                    <th className="py-3 px-4 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--snt-border)]">
                  {workspace.agents.map((ag) => {
                    const sessionKey = agentPlaintextKeys[ag.id];
                    return (
                      <tr key={ag.id} className="hover:bg-[var(--snt-bg-hover)] transition-colors">
                        <td className="py-3 px-4">
                          <p className="font-medium text-[var(--snt-text-primary)]">{ag.name}</p>
                          <CopyableCode value={ag.id} label={`Copy agent ID ${ag.id}`} />
                        </td>
                        <td className="py-3 px-4">
                          <AgentStatusLabel status={ag.status} />
                        </td>
                        <td className="py-3 px-4 font-mono text-[var(--snt-text-primary)]">
                          {ag.apiKeyPrefix}
                        </td>
                        <td className="py-3 px-4">
                          {sessionKey && !ag.keyRevoked ? (
                            <button
                              type="button"
                              onClick={() => handleCopy(ag.id, sessionKey)}
                              className="inline-flex items-center gap-1.5 text-xs font-mono text-[var(--snt-ok-text)] hover:underline cursor-pointer"
                            >
                              {copiedId === ag.id ? (
                                <>
                                  <Check className="w-3.5 h-3.5" />
                                  <span>Copied Key</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3.5 h-3.5" />
                                  <span>Copy Key</span>
                                </>
                              )}
                            </button>
                          ) : (
                            <span className="text-[11px] font-mono text-[var(--snt-text-muted)]">
                              {ag.keyRevoked ? 'Revoked' : 'Hash stored only'}
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <button
                            type="button"
                            disabled={rotatingId === ag.id}
                            onClick={() => setPendingRotateAgent({ id: ag.id, name: ag.name })}
                            className={`${SNT_BTN_SECONDARY} !py-1.5`}
                          >
                            <RefreshCw className="w-3 h-3" />
                            <span>{rotatingId === ag.id ? 'Rotating...' : 'Rotate Key'}</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </SurfacePanel>

          <SurfacePanel
            title="Quick Ingestion Verification (cURL)"
            headerRight={
              <button
                type="button"
                onClick={() => handleCopy('curl', curlSnippet)}
                className={SNT_BTN_GHOST}
              >
                {copiedId === 'curl' ? (
                  <Check className="w-3.5 h-3.5 text-[var(--snt-ok-text)]" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedId === 'curl' ? 'Copied' : 'Copy'}</span>
              </button>
            }
          >
            <pre className="bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-md p-4 text-[11px] font-mono text-[var(--snt-text-primary)] overflow-x-auto leading-relaxed">
              {curlSnippet}
            </pre>
          </SurfacePanel>
        </div>
      )}

      {activeTab === 'webhooks' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {webhooks.map((intg) => {
            const hostValue = editingHosts[intg.id] ?? intg.endpointHost;
            const feedback = testResults[intg.id];
            return (
              <SurfacePanel
                key={intg.id}
                title={intg.name}
                headerRight={
                  <span
                    className={`text-xs font-mono ${
                      intg.configured && intg.enabled
                        ? 'text-[var(--snt-ok-text)]'
                        : intg.configured
                          ? 'text-[var(--snt-warn-text)]'
                          : 'text-[var(--snt-text-muted)]'
                    }`}
                  >
                    {intg.configured
                      ? intg.enabled
                        ? 'Validated & Enabled'
                        : 'Configured (Paused)'
                      : 'Unconfigured'}
                  </span>
                }
              >
                <div className="space-y-3">
                  <div>
                    <label className="block text-[11px] text-[var(--snt-text-secondary)] mb-1">
                      Destination URL or Hostname (SSRF-filtered: public HTTPS only)
                    </label>
                    <input
                      type="text"
                      value={hostValue}
                      onChange={(e) =>
                        setEditingHosts((prev) => ({ ...prev, [intg.id]: e.target.value }))
                      }
                      placeholder="https://hooks.example.com/sentinel"
                      className={`${SNT_INPUT_CLASS} font-mono`}
                    />
                  </div>

                  {feedback && (
                    <p
                      className={`text-xs ${
                        feedback.ok ? 'text-[var(--snt-ok-text)]' : 'text-[var(--snt-crit-text)]'
                      }`}
                    >
                      {feedback.message}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <span className="text-[11px] font-mono text-[var(--snt-text-muted)] flex items-center gap-1.5">
                      <Webhook className="w-3.5 h-3.5 text-[var(--snt-text-muted)]" />
                      <span>
                        {intg.lastTestedAtMs > 0
                          ? `Tested ${formatRelativeTime(intg.lastTestedAtMs)}`
                          : 'Not yet validated'}
                      </span>
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={testingId === intg.id}
                        onClick={() => handleTestEndpoint(intg.id, intg.endpointHost)}
                        className={`${SNT_BTN_PRIMARY} !py-1.5`}
                      >
                        {testingId === intg.id ? 'Validating...' : 'Validate & Test'}
                      </button>
                      {intg.configured && (
                        <button
                          type="button"
                          onClick={() =>
                            updateIntegration(intg.id, {
                              endpointHost: hostValue,
                              configured: true,
                              enabled: !intg.enabled,
                            })
                          }
                          className={`${SNT_BTN_SECONDARY} !py-1.5`}
                        >
                          {intg.enabled ? 'Disable' : 'Enable'}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </SurfacePanel>
            );
          })}
        </div>
      )}

      {activeTab === 'catalog' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-[var(--snt-text-secondary)]">
              Connectors explicitly show whether real endpoint credentials have been configured and
              validated — no simulated connection statuses.
            </p>
            <FilterButtonGroup
              options={[
                { id: 'all', label: 'All Connectors' },
                { id: 'framework', label: 'Frameworks' },
                { id: 'model_provider', label: 'Model Providers' },
                { id: 'alerting', label: 'Alerting & SIEM' },
              ]}
              value={catalogFilter}
              onChange={setCatalogFilter}
              ariaLabel="Filter connector catalog"
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredConnectors.map((intg) => {
              const hostVal = editingHosts[intg.id] ?? intg.endpointHost;
              const fb = testResults[intg.id];
              return (
                <div
                  key={intg.id}
                  className="bg-[var(--snt-bg-surface)] border border-[var(--snt-border)] rounded-md p-5 flex flex-col justify-between gap-4"
                >
                  <div className="space-y-2">
                    <div className="flex items-center gap-2">
                      <Plug className="w-4 h-4 text-[var(--snt-text-muted)] shrink-0" />
                      <h3 className="text-sm font-semibold text-[var(--snt-text-primary)]">
                        {intg.name}
                      </h3>
                    </div>
                    <p
                      className={`text-[11px] font-mono ${
                        intg.configured
                          ? 'text-[var(--snt-ok-text)]'
                          : 'text-[var(--snt-warn-text)]'
                      }`}
                    >
                      {intg.configured
                        ? intg.enabled
                          ? 'Configured & Active'
                          : 'Configured (Disabled)'
                        : 'Unconfigured — Requires Endpoint/Credentials'}
                    </p>
                    <p className="text-[11px] text-[var(--snt-text-muted)]">
                      Category:{' '}
                      <span className="font-mono text-[var(--snt-text-secondary)]">
                        {intg.category}
                      </span>
                    </p>
                  </div>

                  <div className="space-y-2">
                    <input
                      type="text"
                      value={hostVal}
                      onChange={(e) =>
                        setEditingHosts((prev) => ({ ...prev, [intg.id]: e.target.value }))
                      }
                      placeholder="https://connector-endpoint.example.com"
                      aria-label={`Endpoint for ${intg.name}`}
                      className={`${SNT_INPUT_CLASS} !py-1.5 font-mono`}
                    />
                    {fb && (
                      <p
                        className={`text-[11px] ${
                          fb.ok ? 'text-[var(--snt-ok-text)]' : 'text-[var(--snt-crit-text)]'
                        }`}
                      >
                        {fb.message}
                      </p>
                    )}
                    <button
                      type="button"
                      disabled={testingId === intg.id}
                      onClick={() => handleTestEndpoint(intg.id, intg.endpointHost)}
                      className={`${SNT_BTN_SECONDARY} w-full !py-1.5`}
                    >
                      {testingId === intg.id ? 'Validating...' : 'Save & Validate Endpoint'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <ConfirmActionDialog
        open={Boolean(pendingRotateAgent)}
        title="Rotate Agent API Key"
        description="Generates a new SHA-256 agent credential and immediately invalidates the prior key."
        targetLabel={
          pendingRotateAgent
            ? `${pendingRotateAgent.name} (${pendingRotateAgent.id})`
            : undefined
        }
        consequence="Any running agent instances configured with the previous API key will receive HTTP 401 until updated."
        severity="warning"
        confirmLabel="Rotate Credential"
        busy={Boolean(rotatingId)}
        onConfirm={confirmRotate}
        onCancel={() => {
          if (!rotatingId) setPendingRotateAgent(null);
        }}
      />
    </div>
  );
}
