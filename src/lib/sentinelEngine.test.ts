import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DuplicateEventGuard,
  SlidingWindowRateLimiter,
  buildAuditCsv,
  buildCostCsv,
  canExecuteApprovedRequest,
  canTransitionExecutionState,
  canonicalStringify,
  checkAgentCapabilityScope,
  computeAuditEntryHash,
  computeCanonicalRequestDigest,
  deriveCapabilityLifecycleState,
  estimateModelCostUsd,
  evaluateBehavioralRisk,
  evaluateEventRisk,
  evaluateGovernanceDecision,
  expireStaleApprovals,
  isWithinUtcWindow,
  matchGlobPattern,
  normalizeAgentStatus,
  redactSensitiveData,
  sanitizeExecutionForApi,
  simulatePolicyScenario,
  summarizeCostsByAgent,
  summarizeExecutionsLifecycle,
  summarizePolicyToggleImpact,
  updateAgentBaseline,
  validateEventTimestamp,
  validateUtcWindowSpec,
  verifyAuditChainIntegrity,
  type AgentBehaviorBaseline,
  type AgentRecord,
  type ApprovalRequestRecord,
  type AuditLogRecord,
  type PolicyRecord,
  type ProtectedExecutionRecord,
} from './sentinelEngine';
import { analyzeAttackPaths } from './attackPath';

const sampleAgent: AgentRecord = {
  id: 'agt_fin_01',
  orgId: 'org_demo',
  ownerUid: 'usr_1',
  name: 'Treasury Reconciliation Bot',
  identityCode: 'agt-fin-01',
  project: 'Finance Ops',
  environment: 'production',
  model: 'gemini-2.5-pro',
  status: 'ACTIVE',
  riskScore: 18,
  apiKeyPrefix: 'snt_live_81f2',
  apiKeyHash: 'a'.repeat(64),
  keyRevoked: false,
  description: 'Reconciles daily payouts',
  totalRequests: 120,
  failedRequests: 2,
  avgLatencyMs: 310,
  estimatedCostUsd: 1.42,
  lastSeenAtMs: 1_700_000_000_000,
  createdAtMs: 1_700_000_000_000,
  updatedAtMs: 1_700_000_000_000,
};

const samplePolicies: PolicyRecord[] = [
  {
    id: 'pol_1',
    orgId: 'org_demo',
    ownerUid: 'usr_1',
    name: 'Require Approval for Financial Transactions',
    targetAgentId: 'all',
    actionCategory: 'financial_tx',
    effect: 'require_approval',
    maxCostPerCallUsd: 1.0,
    enabled: true,
    description: 'Human review for transfers',
    createdAtMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_000_000,
  },
  {
    id: 'pol_2',
    orgId: 'org_demo',
    ownerUid: 'usr_1',
    name: 'Deny Credential Store Access',
    targetAgentId: 'all',
    actionCategory: 'credential_access',
    effect: 'deny',
    maxCostPerCallUsd: 1.0,
    enabled: true,
    description: 'Never allow direct vault reads',
    createdAtMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_000_000,
  },
];

test('estimateModelCostUsd calculates exact token pricing and respects custom overrides', () => {
  const cost = estimateModelCostUsd('gemini-2.5-pro', 100_000, 10_000);
  assert.equal(cost, 0.225);

  const custom = estimateModelCostUsd('gemini-2.5-pro', 100_000, 10_000, {
    'gemini-2.5-pro': { input: 2.0, output: 12.0 },
  });
  assert.equal(custom, 0.32);
});

test('evaluateEventRisk detects critical PII, secret access, and failed auth spikes', () => {
  const result = evaluateEventRisk({
    agent: sampleAgent,
    actionCategory: 'credential_access',
    eventType: 'tool_call',
    toolName: 'vault.read_secret',
    targetResource: 'prod/aws_keys/.env',
    payloadSummary: 'Attempting export of production secret material',
    estimatedCostUsd: 0.02,
    failedAuthCount5m: 4,
  });
  assert.equal(result.riskLevel, 'CRITICAL');
  assert.ok(result.riskScore >= 80);
  assert.ok(result.reasons.some((r) => r.includes('failed authentication')));
});

test('evaluateGovernanceDecision blocks PAUSED, BLOCKED, REVOKED, OFFLINE agents immediately', () => {
  const risk = evaluateEventRisk({
    agent: sampleAgent,
    actionCategory: 'data_read',
    eventType: 'tool_call',
    toolName: 'ledger.list',
    targetResource: 'invoices_q3',
    payloadSummary: 'Read invoice summary',
    estimatedCostUsd: 0.01,
  });

  for (const status of ['PAUSED', 'BLOCKED', 'REVOKED', 'OFFLINE'] as const) {
    const decision = evaluateGovernanceDecision({
      agent: { ...sampleAgent, status },
      policies: samplePolicies,
      actionCategory: 'data_read',
      estimatedCostUsd: 0.01,
      risk,
    });
    assert.equal(decision.decision, 'blocked');
  }
  assert.equal(normalizeAgentStatus('revoked'), 'REVOKED');
});

test('evaluateGovernanceDecision enforces require_approval on protected financial_tx', () => {
  const risk = evaluateEventRisk({
    agent: sampleAgent,
    actionCategory: 'financial_tx',
    eventType: 'permission_request',
    toolName: 'stripe.bulk_refund',
    targetResource: 'prod/payouts',
    payloadSummary: 'Refund 12 transactions',
    estimatedCostUsd: 0.04,
  });
  const decision = evaluateGovernanceDecision({
    agent: sampleAgent,
    policies: samplePolicies,
    actionCategory: 'financial_tx',
    estimatedCostUsd: 0.04,
    risk,
  });
  assert.equal(decision.decision, 'pending_approval');
  assert.equal(decision.requiresApproval, true);
});

test('validateEventTimestamp rejects stale or future-skewed timestamps', () => {
  const now = 1_700_000_000_000;
  assert.equal(validateEventTimestamp(now - 30_000, now).ok, true);
  assert.equal(validateEventTimestamp(now - 30 * 60_000, now).ok, false);
  assert.equal(validateEventTimestamp('not-a-date', now).ok, false);
});

test('DuplicateEventGuard rejects duplicate event_id keys within TTL', () => {
  const guard = new DuplicateEventGuard(60_000);
  assert.equal(guard.registerIfUnique('org_1:evt_1', 1000), true);
  assert.equal(guard.registerIfUnique('org_1:evt_1', 2000), false);
  assert.equal(guard.registerIfUnique('org_1:evt_1', 62_000), true);
});

test('Approval expiration and execution gate enforce strict authorization', () => {
  const baseApr: ApprovalRequestRecord = {
    id: 'apr_1',
    orgId: 'org_demo',
    ownerUid: 'usr_1',
    eventId: 'evt_1',
    agentId: sampleAgent.id,
    agentName: sampleAgent.name,
    toolName: 'stripe.bulk_refund',
    actionCategory: 'financial_tx',
    targetResource: 'prod/payouts',
    riskLevel: 'HIGH',
    justification: 'Batch refund',
    status: 'pending',
    executionOutcome: 'held',
    decidedByUid: '',
    decidedByEmail: '',
    decisionNote: '',
    expiresAtMs: 1_000_000,
    createdAtMs: 500_000,
    updatedAtMs: 500_000,
  };

  const expired = expireStaleApprovals([baseApr], 1_500_000);
  assert.equal(expired[0].status, 'expired');
  assert.equal(canExecuteApprovedRequest(expired[0], sampleAgent, 1_500_000).ok, false);

  const approved: ApprovalRequestRecord = {
    ...baseApr,
    status: 'approved',
    expiresAtMs: 2_000_000,
  };
  assert.equal(canExecuteApprovedRequest(approved, sampleAgent, 1_500_000).ok, true);
  assert.equal(
    canExecuteApprovedRequest({ ...approved, executionOutcome: 'executed' }, sampleAgent, 1_500_000).ok,
    false
  );
  assert.equal(
    canExecuteApprovedRequest(approved, { ...sampleAgent, status: 'PAUSED' }, 1_500_000).ok,
    false
  );
});

test('SlidingWindowRateLimiter enforces per-window limits', () => {
  const limiter = new SlidingWindowRateLimiter(2, 60_000);
  assert.equal(limiter.check('agt_1', 1000).allowed, true);
  assert.equal(limiter.check('agt_1', 2000).allowed, true);
  const third = limiter.check('agt_1', 3000);
  assert.equal(third.allowed, false);
  assert.ok(third.retryAfterSec >= 1);
  assert.equal(limiter.check('agt_1', 62_000).allowed, true);
});

test('Audit hash chaining and CSV builders work deterministically', async () => {
  const hash1 = await computeAuditEntryHash('GENESIS', {
    id: 'log_1',
    orgId: 'org_demo',
    ownerUid: 'usr_1',
    actorUid: 'usr_1',
    actorEmail: 'admin@acme.io',
    action: 'AGENT_BLOCKED',
    targetType: 'agent',
    targetId: 'agt_1',
    severity: 'HIGH',
    summary: '=CMD("calc")',
    createdAtMs: 1_700_000_000_000,
  });
  assert.equal(hash1.length, 64);

  const csv = buildAuditCsv([
    {
      id: 'log_1',
      orgId: 'org_demo',
      ownerUid: 'usr_1',
      actorUid: 'usr_1',
      actorEmail: 'admin@acme.io',
      action: 'AGENT_BLOCKED',
      targetType: 'agent',
      targetId: 'agt_1',
      severity: 'HIGH',
      summary: '=CMD("calc")',
      entryHash: hash1,
      createdAtMs: 1_700_000_000_000,
    },
  ]);
  assert.ok(csv.includes('"\'=CMD(""calc"")"'));
  assert.ok(csv.includes(hash1));

  const summaries = summarizeCostsByAgent([sampleAgent], []);
  const costCsv = buildCostCsv(summaries);
  assert.ok(costCsv.includes('Treasury Reconciliation Bot'));
});

test('redactSensitiveData strips API keys, Bearer tokens, SSNs, and card PANs', () => {
  const raw =
    'Authorization: Bearer abcdef1234567890 secret=my_super_secret_pw key=snt_live_1234567890abcd ssn=123-45-6789';
  const safe = redactSensitiveData(raw);
  assert.ok(!safe.includes('abcdef1234567890'));
  assert.ok(!safe.includes('my_super_secret_pw'));
  assert.ok(!safe.includes('snt_live_1234567890abcd'));
  assert.ok(!safe.includes('123-45-6789'));
  assert.ok(safe.includes('[REDACTED'));
});

test('matchGlobPattern, isWithinUtcWindow, and execution state machine transitions', () => {
  assert.equal(matchGlobPattern('prod/*', 'prod/customer_records'), true);
  assert.equal(matchGlobPattern('prod/*', 'staging/customer_records'), false);
  // Linear runtime check on adversarial glob input
  assert.equal(matchGlobPattern('a*a*a*a*b', 'a'.repeat(60) + 'c'), false);

  const noonUtc = Date.UTC(2026, 0, 1, 12, 0, 0);
  const midnightUtc = Date.UTC(2026, 0, 1, 0, 30, 0);
  assert.equal(isWithinUtcWindow('08:00-18:00', noonUtc), true);
  assert.equal(isWithinUtcWindow('08:00-18:00', midnightUtc), false);
  assert.equal(isWithinUtcWindow('22:00-02:00', midnightUtc), true);

  assert.equal(canTransitionExecutionState('APPROVAL_REQUIRED', 'EXECUTING'), false);
  assert.equal(canTransitionExecutionState('APPROVED', 'EXECUTING'), true);
  assert.equal(canTransitionExecutionState('COMPLETED', 'EXECUTING'), false);
});

test('evaluateBehavioralRisk detects baseline drift, exfiltration sequences, and policy simulation trace', () => {
  let baseline: AgentBehaviorBaseline | undefined;
  for (let i = 0; i < 4; i += 1) {
    baseline = updateAgentBaseline(baseline, {
      agentId: sampleAgent.id,
      toolName: 'ledger.read',
      actionCategory: 'data_read',
      estimatedCostUsd: 0.01,
      nowMs: 1_700_000_000_000 + i * 1000,
    });
  }
  baseline = updateAgentBaseline(baseline, {
    agentId: sampleAgent.id,
    toolName: 'snowflake.export_csv',
    actionCategory: 'data_export',
    estimatedCostUsd: 0.02,
    wasViolation: true,
  });
  baseline = updateAgentBaseline(baseline, {
    agentId: sampleAgent.id,
    toolName: 'snowflake.export_csv',
    actionCategory: 'data_export',
    estimatedCostUsd: 0.02,
    wasViolation: true,
  });

  const sim = simulatePolicyScenario({
    agent: sampleAgent,
    policies: [
      ...samplePolicies,
      {
        id: 'pol_specific',
        orgId: 'org_demo',
        ownerUid: 'usr_1',
        name: 'Require Approval on Prod Webhook Egress',
        targetAgentId: sampleAgent.id,
        actionCategory: 'external_api',
        toolPattern: 'http.*',
        resourcePattern: 'prod/*',
        effect: 'require_approval',
        maxCostPerCallUsd: 0.5,
        enabled: true,
        version: 2,
        description: 'Agent-specific rule overrides org wildcard',
        createdAtMs: 1_700_000_000_000,
        updatedAtMs: 1_700_000_000_000,
      },
    ],
    baseline,
    actionCategory: 'external_api',
    toolName: 'http.post',
    targetResource: 'prod/external_webhook',
    payloadSummary: 'Send batch report',
    estimatedCostUsd: 0.25,
    autoBlockThreshold: 99,
  });

  assert.equal(sim.governance.matchedPolicyId, 'pol_specific');
  assert.equal(sim.governance.decision, 'pending_approval');
  assert.ok(sim.risk.behavioralSignals.length >= 2);
  assert.ok(sim.explainability.whatHappened.includes('http.post'));
});

test('verifyAuditChainIntegrity confirms valid chain and detects tampered log payload', async () => {
  const genesis = '0'.repeat(64);
  const base1: Omit<AuditLogRecord, 'entryHash' | 'prevHash'> = {
    id: 'aud_1',
    orgId: 'org_demo',
    ownerUid: 'usr_1',
    actorUid: 'usr_1',
    actorEmail: 'secops@acme.io',
    action: 'AGENT_REGISTERED',
    targetType: 'agent',
    targetId: 'agt_1',
    severity: 'LOW',
    summary: 'Registered agent',
    createdAtMs: 1_700_000_001_000,
  };
  const h1 = await computeAuditEntryHash(genesis, base1);
  const base2: Omit<AuditLogRecord, 'entryHash' | 'prevHash'> = {
    id: 'aud_2',
    orgId: 'org_demo',
    ownerUid: 'usr_1',
    actorUid: 'usr_1',
    actorEmail: 'secops@acme.io',
    action: 'POLICY_UPDATED',
    targetType: 'policy',
    targetId: 'pol_1',
    severity: 'MEDIUM',
    summary: 'Updated policy rule',
    createdAtMs: 1_700_000_002_000,
  };
  const h2 = await computeAuditEntryHash(h1, base2);

  const logs: AuditLogRecord[] = [
    { ...base2, prevHash: h1, entryHash: h2 },
    { ...base1, prevHash: genesis, entryHash: h1 },
  ];

  const okRes = await verifyAuditChainIntegrity(logs);
  assert.equal(okRes.valid, true);
  assert.equal(okRes.validLinks, 2);

  const tampered: AuditLogRecord[] = [
    { ...base2, summary: 'Tampered summary', prevHash: h1, entryHash: h2 },
    { ...base1, prevHash: genesis, entryHash: h1 },
  ];
  const badRes = await verifyAuditChainIntegrity(tampered);
  assert.equal(badRes.valid, false);
  assert.equal(badRes.brokenLinks[0]?.logId, 'aud_2');
});

test('checkAgentCapabilityScope enforces credential expiry, explicit denies, and least-privilege scopes', () => {
  const scopedAgent: AgentRecord = {
    ...sampleAgent,
    allowedCategories: ['data_read', 'financial_tx'],
    allowedToolPatterns: ['ledger.*', 'stripe.refund_*'],
    allowedResourcePatterns: ['invoices/*', 'prod/payouts/*'],
    deniedToolPatterns: ['stripe.refund_all'],
    credentialExpiresAtMs: 2_000_000,
  };

  assert.equal(
    checkAgentCapabilityScope(scopedAgent, {
      actionCategory: 'data_read',
      toolName: 'ledger.read',
      targetResource: 'invoices/2026',
      nowMs: 1_500_000,
    }).ok,
    true
  );

  const deniedExplicit = checkAgentCapabilityScope(scopedAgent, {
    actionCategory: 'financial_tx',
    toolName: 'stripe.refund_all',
    targetResource: 'prod/payouts/batch1',
    nowMs: 1_500_000,
  });
  assert.equal(deniedExplicit.ok, false);
  if (!deniedExplicit.ok) assert.equal(deniedExplicit.code, 'CAPABILITY_EXPLICIT_DENY');

  const deniedCat = checkAgentCapabilityScope(scopedAgent, {
    actionCategory: 'code_exec',
    toolName: 'shell.run',
    targetResource: 'invoices/1',
    nowMs: 1_500_000,
  });
  assert.equal(deniedCat.ok, false);
  if (!deniedCat.ok) assert.equal(deniedCat.code, 'CAPABILITY_CATEGORY_DENIED');

  const deniedTool = checkAgentCapabilityScope(scopedAgent, {
    actionCategory: 'data_read',
    toolName: 'vault.read',
    targetResource: 'invoices/1',
    nowMs: 1_500_000,
  });
  assert.equal(deniedTool.ok, false);
  if (!deniedTool.ok) assert.equal(deniedTool.code, 'CAPABILITY_TOOL_SCOPE_EXCEEDED');

  const deniedRes = checkAgentCapabilityScope(scopedAgent, {
    actionCategory: 'data_read',
    toolName: 'ledger.read',
    targetResource: 'secrets/env',
    nowMs: 1_500_000,
  });
  assert.equal(deniedRes.ok, false);
  if (!deniedRes.ok) assert.equal(deniedRes.code, 'CAPABILITY_RESOURCE_SCOPE_EXCEEDED');

  const expired = checkAgentCapabilityScope(scopedAgent, {
    actionCategory: 'data_read',
    toolName: 'ledger.read',
    targetResource: 'invoices/1',
    nowMs: 2_500_000,
  });
  assert.equal(expired.ok, false);
  if (!expired.ok) assert.equal(expired.code, 'CREDENTIAL_EXPIRED');
});

test('evaluateGovernanceDecision fails closed on unmatched protected categories and expired UTC allow windows', () => {
  const risk = evaluateEventRisk({
    agent: sampleAgent,
    actionCategory: 'code_exec',
    eventType: 'tool_call',
    toolName: 'bash.exec',
    targetResource: 'sandbox/runner',
    payloadSummary: 'Run diagnostic script',
    estimatedCostUsd: 0.01,
  });

  // No matching policy for code_exec -> Fail-Closed Protected Category Gate
  const failClosed = evaluateGovernanceDecision({
    agent: sampleAgent,
    policies: samplePolicies,
    actionCategory: 'code_exec',
    toolName: 'bash.exec',
    targetResource: 'sandbox/runner',
    estimatedCostUsd: 0.01,
    risk,
  });
  assert.equal(failClosed.decision, 'blocked');
  assert.match(failClosed.enforcementReason, /Fail-closed/i);

  // Allow policy with UTC window 08:00-18:00 tested at 02:00 UTC -> Fail closed
  const windowPolicy: PolicyRecord = {
    id: 'pol_utc',
    orgId: 'org_demo',
    ownerUid: 'usr_1',
    name: 'Business Hours Export Only',
    targetAgentId: 'all',
    actionCategory: 'data_export',
    effect: 'allow',
    allowedHoursUtc: '08:00-18:00',
    maxCostPerCallUsd: 1.0,
    enabled: true,
    description: 'UTC restriction',
    createdAtMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_000_000,
  };
  const twoAmUtc = Date.UTC(2026, 5, 1, 2, 0, 0);
  const outsideWindow = evaluateGovernanceDecision({
    agent: sampleAgent,
    policies: [windowPolicy],
    actionCategory: 'data_export',
    toolName: 'csv.export',
    targetResource: 'reports/q1',
    estimatedCostUsd: 0.01,
    risk,
    nowMs: twoAmUtc,
  });
  assert.equal(outsideWindow.decision, 'blocked');
  assert.match(outsideWindow.enforcementReason, /UTC window/i);
});

test('Canonical JSON v2 audit hash prevents delimiter collision and DuplicateEventGuard serializes entries', async () => {
  assert.equal(canonicalStringify({ b: 2, a: 1, nested: { z: true, m: false } }), '{"a":1,"b":2,"nested":{"m":false,"z":true}}');

  const genesis = '0'.repeat(64);
  const entryA: Omit<AuditLogRecord, 'entryHash' | 'prevHash'> = {
    id: 'aud_col_1',
    orgId: 'org_demo',
    ownerUid: 'usr_1',
    actorUid: 'usr_1',
    actorEmail: 'sec@acme.io',
    action: 'TOOL',
    targetType: 'agent',
    targetId: 'a|b',
    severity: 'LOW',
    summary: 'c',
    canonicalVersion: 2,
    createdAtMs: 1_700_000_000_000,
  };
  const entryB: Omit<AuditLogRecord, 'entryHash' | 'prevHash'> = {
    ...entryA,
    targetId: 'a',
    summary: 'b|c',
  };
  const hA = await computeAuditEntryHash(genesis, entryA, 2);
  const hB = await computeAuditEntryHash(genesis, entryB, 2);
  assert.notEqual(hA, hB);

  const g1 = new DuplicateEventGuard(60_000);
  g1.registerIfUnique('nonce_1', 10_000);
  const exported = g1.exportEntries(15_000);
  const g2 = new DuplicateEventGuard(60_000);
  g2.importEntries(exported, 20_000);
  assert.equal(g2.registerIfUnique('nonce_1', 21_000), false);
});

test('analyzeAttackPaths identifies cross-agent exfiltration, privilege escalation, and respects agent suspension', () => {
  const readerAgent: AgentRecord = {
    ...sampleAgent,
    id: 'agt_reader',
    name: 'CRM Reader',
    environment: 'production',
  };
  const egressAgent: AgentRecord = {
    ...sampleAgent,
    id: 'agt_egress',
    name: 'External Webhook Agent',
    environment: 'production',
  };
  const execAgent: AgentRecord = {
    ...sampleAgent,
    id: 'agt_exec',
    name: 'Infra Runner',
    environment: 'production',
  };
  const policies: PolicyRecord[] = [
    {
      id: 'p_read',
      orgId: 'org_demo',
      ownerUid: 'usr_1',
      name: 'Allow Data Read',
      targetAgentId: 'agt_reader',
      actionCategory: 'data_read',
      effect: 'allow',
      maxCostPerCallUsd: 1,
      enabled: true,
      description: '',
      createdAtMs: 1000,
      updatedAtMs: 1000,
    },
    {
      id: 'p_ext',
      orgId: 'org_demo',
      ownerUid: 'usr_1',
      name: 'Allow External API',
      targetAgentId: 'agt_egress',
      actionCategory: 'external_api',
      effect: 'allow',
      maxCostPerCallUsd: 1,
      enabled: true,
      description: '',
      createdAtMs: 1000,
      updatedAtMs: 1000,
    },
    {
      id: 'p_sec',
      orgId: 'org_demo',
      ownerUid: 'usr_1',
      name: 'Approval Secret Read',
      targetAgentId: 'agt_reader',
      actionCategory: 'credential_access',
      effect: 'require_approval',
      maxCostPerCallUsd: 1,
      enabled: true,
      description: '',
      createdAtMs: 1000,
      updatedAtMs: 1000,
    },
    {
      id: 'p_exec',
      orgId: 'org_demo',
      ownerUid: 'usr_1',
      name: 'Allow Code Exec',
      targetAgentId: 'agt_exec',
      actionCategory: 'code_exec',
      effect: 'allow',
      maxCostPerCallUsd: 1,
      enabled: true,
      description: '',
      createdAtMs: 1000,
      updatedAtMs: 1000,
    },
  ];

  const report = analyzeAttackPaths({
    agents: [readerAgent, egressAgent, execAgent, { ...sampleAgent, id: 'agt_revoked', status: 'REVOKED', keyRevoked: true }],
    policies,
    events: [
      {
        id: 'evt_1',
        orgId: 'org_demo',
        ownerUid: 'usr_1',
        agentId: 'agt_reader',
        agentName: 'CRM Reader',
        eventType: 'tool_call',
        actionCategory: 'data_read',
        toolName: 'crm.fetch',
        targetResource: 'prod/customer_records_pii',
        decision: 'allowed',
        riskLevel: 'MEDIUM',
        riskReasons: [],
        model: 'gemini-2.5-pro',
        tokensInput: 100,
        tokensOutput: 50,
        estimatedCostUsd: 0.01,
        latencyMs: 100,
        payloadSummary: 'Fetch PII records',
        createdAtMs: 1_700_000_000_000,
      },
      {
        id: 'evt_2',
        orgId: 'org_demo',
        ownerUid: 'usr_1',
        agentId: 'agt_egress',
        agentName: 'External Webhook Agent',
        eventType: 'tool_call',
        actionCategory: 'external_api',
        toolName: 'http.post',
        targetResource: 'external_webhook',
        decision: 'allowed',
        riskLevel: 'LOW',
        riskReasons: [],
        model: 'gemini-2.5-pro',
        tokensInput: 100,
        tokensOutput: 50,
        estimatedCostUsd: 0.01,
        latencyMs: 100,
        payloadSummary: 'Send webhook',
        createdAtMs: 1_700_000_020_000,
      },
    ],
  });

  assert.ok(report.orgBlastRadiusScore >= 60);
  assert.ok(report.findings.some((f) => f.kind === 'EXFILTRATION_CHAIN'));
  assert.ok(report.findings.some((f) => f.kind === 'PRIVILEGE_ESCALATION_PATH'));
  assert.ok(report.findings.some((f) => f.kind === 'OBSERVED_MULTI_AGENT_CHAIN'));
  const revokedExposure = report.agentExposure.find((a) => a.agentId === 'agt_revoked');
  assert.equal(revokedExposure?.blastRadiusScore, 0);
});

test('computeCanonicalRequestDigest detects model/token changes and canExecuteApprovedRequest blocks expired agent keys', async () => {
  const baseDigest = await computeCanonicalRequestDigest({
    orgId: 'org_demo',
    agentId: 'agt_1',
    actionCategory: 'data_read',
    toolName: 'ledger.read',
    targetResource: 'invoices/1',
    payloadSummary: 'read invoice',
    policyVersion: 1,
    matchedPolicyId: null,
    model: 'gemini-2.5-flash',
    tokensInput: 100,
    tokensOutput: 50,
  });
  const swappedModelDigest = await computeCanonicalRequestDigest({
    orgId: 'org_demo',
    agentId: 'agt_1',
    actionCategory: 'data_read',
    toolName: 'ledger.read',
    targetResource: 'invoices/1',
    payloadSummary: 'read invoice',
    policyVersion: 1,
    matchedPolicyId: null,
    model: 'gpt-4o',
    tokensInput: 100,
    tokensOutput: 50,
  });
  const swappedTokenDigest = await computeCanonicalRequestDigest({
    orgId: 'org_demo',
    agentId: 'agt_1',
    actionCategory: 'data_read',
    toolName: 'ledger.read',
    targetResource: 'invoices/1',
    payloadSummary: 'read invoice',
    policyVersion: 1,
    matchedPolicyId: null,
    model: 'gemini-2.5-flash',
    tokensInput: 900_000,
    tokensOutput: 50,
  });
  assert.notEqual(baseDigest, swappedModelDigest);
  assert.notEqual(baseDigest, swappedTokenDigest);

  const validApr: ApprovalRequestRecord = {
    id: 'apr_exp_check',
    orgId: 'org_demo',
    ownerUid: 'usr_1',
    eventId: 'evt_1',
    agentId: sampleAgent.id,
    agentName: sampleAgent.name,
    toolName: 'stripe.bulk_refund',
    actionCategory: 'financial_tx',
    targetResource: 'prod/payouts',
    riskLevel: 'HIGH',
    justification: 'Approved transfer',
    status: 'approved',
    executionOutcome: 'held',
    decidedByUid: 'usr_1',
    decidedByEmail: 'admin@acme.io',
    decisionNote: 'ok',
    expiresAtMs: 5_000_000,
    createdAtMs: 1_000_000,
    updatedAtMs: 1_000_000,
  };
  const expiredCredCheck = canExecuteApprovedRequest(
    validApr,
    { ...sampleAgent, credentialExpiresAtMs: 2_000_000 },
    3_000_000
  );
  assert.equal(expiredCredCheck.ok, false);
});

test('fail-closed security regressions: malformed UTC windows, empty allowlists, org-wide deny precedence, and genesis checks', async () => {
  assert.equal(isWithinUtcWindow('malformed-window', Date.UTC(2026, 0, 1, 12, 0)), false);
  assert.equal(isWithinUtcWindow('25:00-26:00', Date.UTC(2026, 0, 1, 12, 0)), false);
  assert.equal(isWithinUtcWindow('09:99-17:00', Date.UTC(2026, 0, 1, 12, 0)), false);
  assert.equal(isWithinUtcWindow('24:01-24:30', Date.UTC(2026, 0, 1, 12, 0)), false);
  assert.equal(isWithinUtcWindow('00:00-24:00', Date.UTC(2026, 0, 1, 23, 59)), true);

  const emptyAllowlistAgent: AgentRecord = {
    ...sampleAgent,
    allowedCategories: [],
    allowedToolPatterns: [],
    allowedResourcePatterns: [],
  };
  const emptyCatCheck = checkAgentCapabilityScope(emptyAllowlistAgent, {
    actionCategory: 'data_read',
    toolName: 'ledger.read',
    targetResource: 'invoices/1',
  });
  assert.equal(emptyCatCheck.ok, false);
  if (!emptyCatCheck.ok) {
    assert.equal(emptyCatCheck.code, 'CAPABILITY_CATEGORY_DENIED');
  }

  const emptyToolCheck = checkAgentCapabilityScope(
    { ...sampleAgent, allowedCategories: ['data_read'], allowedToolPatterns: [] },
    { actionCategory: 'data_read', toolName: 'ledger.read', targetResource: 'invoices/1' }
  );
  assert.equal(emptyToolCheck.ok, false);

  const emptyToolInputCheck = checkAgentCapabilityScope(
    { ...sampleAgent, allowedCategories: ['data_read'], allowedToolPatterns: ['ledger.*'] },
    { actionCategory: 'data_read', toolName: '', targetResource: 'invoices/1' }
  );
  assert.equal(emptyToolInputCheck.ok, false);

  const risk = evaluateBehavioralRisk({
    agent: sampleAgent,
    actionCategory: 'external_api',
    eventType: 'tool_call',
    toolName: 'webhook.post',
    targetResource: 'external/hook',
    payloadSummary: 'Outbound webhook call',
    estimatedCostUsd: 0.01,
  });
  const orgDenyVsAgentAllow = evaluateGovernanceDecision({
    agent: sampleAgent,
    actionCategory: 'external_api',
    toolName: 'webhook.post',
    targetResource: 'external/hook',
    estimatedCostUsd: 0.01,
    risk,
    policies: [
      {
        id: 'pol_org_deny',
        orgId: 'org_demo',
        ownerUid: 'usr_1',
        name: 'Org-Wide External Egress Deny',
        targetAgentId: 'all',
        actionCategory: 'external_api',
        effect: 'deny',
        maxCostPerCallUsd: 1,
        enabled: true,
        description: 'Block external webhooks globally',
        createdAtMs: 1000,
        updatedAtMs: 1000,
      },
      {
        id: 'pol_agent_allow',
        orgId: 'org_demo',
        ownerUid: 'usr_1',
        name: 'Agent Allow External API',
        targetAgentId: sampleAgent.id,
        actionCategory: 'external_api',
        effect: 'allow',
        maxCostPerCallUsd: 1,
        enabled: true,
        description: 'Attempted exception allow',
        createdAtMs: 1000,
        updatedAtMs: 1000,
      },
    ],
  });
  assert.equal(orgDenyVsAgentAllow.decision, 'blocked');
  assert.equal(orgDenyVsAgentAllow.matchedPolicyId, 'pol_org_deny');

  // Truncated chain missing genesis must fail when requireGenesis=true
  const entry1Base: Omit<AuditLogRecord, 'entryHash' | 'prevHash'> = {
    id: 'aud_g1',
    orgId: 'org_demo',
    ownerUid: 'usr_1',
    actorUid: 'usr_1',
    actorEmail: 'sec@acme.io',
    action: 'TEST_1',
    targetType: 'agent',
    targetId: 'agt_1',
    severity: 'LOW',
    summary: 'Genesis',
    canonicalVersion: 2,
    createdAtMs: 1000,
  };
  const h1 = await computeAuditEntryHash('0'.repeat(64), entry1Base, 2);
  const entry2Base: Omit<AuditLogRecord, 'entryHash' | 'prevHash'> = {
    ...entry1Base,
    id: 'aud_g2',
    action: 'TEST_2',
    summary: 'Second',
    createdAtMs: 2000,
  };
  const h2 = await computeAuditEntryHash(h1, entry2Base, 2);
  const truncatedResult = await verifyAuditChainIntegrity(
    [{ ...entry2Base, prevHash: h1, entryHash: h2 }],
    { requireGenesis: true }
  );
  assert.equal(truncatedResult.valid, false);

  const dupResult = await verifyAuditChainIntegrity([
    { ...entry1Base, prevHash: '0'.repeat(64), entryHash: h1 },
    { ...entry1Base, prevHash: h1, entryHash: h1, createdAtMs: 2000 },
  ]);
  assert.equal(dupResult.valid, false);

  // Unmatched external_api must fail closed rather than auto-allowing
  const extRisk = evaluateBehavioralRisk({
    agent: sampleAgent,
    actionCategory: 'external_api',
    eventType: 'tool_call',
    toolName: 'wire.send_money',
    targetResource: 'external/swift_wire',
    payloadSummary: 'Outbound unpermitted wire transfer',
    estimatedCostUsd: 0.05,
  });
  const extFailClosed = evaluateGovernanceDecision({
    agent: sampleAgent,
    policies: samplePolicies,
    actionCategory: 'external_api',
    toolName: 'wire.send_money',
    targetResource: 'external/swift_wire',
    estimatedCostUsd: 0.05,
    risk: extRisk,
  });
  assert.equal(extFailClosed.decision, 'blocked');
  assert.match(extFailClosed.enforcementReason, /Fail-closed/i);

  const execCostCheck: import('./sentinelEngine').ProtectedExecutionRecord = {
    id: 'exe_cost_check',
    orgId: 'org_demo',
    agentId: sampleAgent.id,
    agentName: sampleAgent.name,
    correlationId: 'cor_cost_check',
    idempotencyKey: 'idem_cost_check',
    actionCategory: 'data_read',
    toolName: 'ledger.read',
    targetResource: 'invoices/1',
    payloadSummary: 'check cost field',
    requestDigest: 'a'.repeat(64),
    state: 'APPROVED',
    policyVersion: 1,
    matchedPolicyId: null,
    estimatedCostUsd: 0.42,
    reason: 'Approved',
    riskScore: 10,
    riskLevel: 'LOW',
    stateHistory: [{ state: 'APPROVED', atMs: Date.now(), note: 'Approved' }],
    expiresAtMs: Date.now() + 60_000,
    createdAtMs: Date.now(),
    updatedAtMs: Date.now(),
  };
  assert.equal(execCostCheck.estimatedCostUsd, 0.42);
});

test('validateUtcWindowSpec accepts valid UTC ranges and rejects malformed strings fail-closed', () => {
  assert.deepEqual(validateUtcWindowSpec('24/7'), { ok: true, normalized: '24/7' });
  assert.deepEqual(validateUtcWindowSpec('08:00-18:00'), { ok: true, normalized: '08:00-18:00' });
  assert.deepEqual(validateUtcWindowSpec('22:00-02:00'), { ok: true, normalized: '22:00-02:00' });
  assert.deepEqual(validateUtcWindowSpec('00:00-24:00'), { ok: true, normalized: '00:00-24:00' });

  for (const bad of ['', '9:00-17:00', '25:00-26:00', '08:65-17:00', '24:01-24:30', 'weekdays']) {
    const res = validateUtcWindowSpec(bad);
    assert.equal(res.ok, false, `Expected "${bad}" to be rejected`);
  }
});

test('deriveCapabilityLifecycleState, sanitizeExecutionForApi, summarizeExecutionsLifecycle, and summarizePolicyToggleImpact', () => {
  const now = 2_000_000;
  const makeExec = (overrides: Partial<ProtectedExecutionRecord>): ProtectedExecutionRecord => ({
    id: 'exe_base',
    orgId: 'org_demo',
    agentId: sampleAgent.id,
    agentName: sampleAgent.name,
    correlationId: 'cor_1',
    idempotencyKey: 'idem_1',
    actionCategory: 'data_read',
    toolName: 'ledger.read',
    targetResource: 'invoices/1',
    payloadSummary: 'read',
    requestDigest: 'd'.repeat(64),
    state: 'EXECUTING',
    policyVersion: 1,
    matchedPolicyId: null,
    reason: 'ok',
    riskScore: 10,
    riskLevel: 'LOW',
    stateHistory: [],
    expiresAtMs: now + 60_000,
    createdAtMs: now - 10_000,
    updatedAtMs: now,
    ...overrides,
  });

  const activeExec = makeExec({
    id: 'exe_active',
    capabilityJti: 'jti_active',
    capabilityToken: 'SECRET_TOKEN_SHOULD_BE_STRIPPED',
  });
  const consumedExec = makeExec({
    id: 'exe_consumed',
    state: 'COMPLETED',
    capabilityJti: 'jti_consumed',
    capabilityToken: 'SECRET_2',
    capabilityConsumedAtMs: now - 1000,
  });
  const expiredExec = makeExec({
    id: 'exe_expired',
    state: 'APPROVED',
    capabilityJti: 'jti_expired',
    expiresAtMs: now - 1,
  });
  const pendingExec = makeExec({
    id: 'exe_pending',
    state: 'APPROVAL_REQUIRED',
  });
  const rejectedExec = makeExec({
    id: 'exe_rejected',
    state: 'REJECTED',
  });

  assert.equal(deriveCapabilityLifecycleState(activeExec, now), 'active');
  assert.equal(deriveCapabilityLifecycleState(consumedExec, now), 'consumed');
  assert.equal(deriveCapabilityLifecycleState(expiredExec, now), 'expired');
  assert.equal(deriveCapabilityLifecycleState(pendingExec, now), 'none');

  const sanitized = sanitizeExecutionForApi(activeExec, now);
  assert.equal('capabilityToken' in sanitized, false);
  assert.equal(sanitized.capabilityState, 'active');
  assert.equal(sanitized.capabilityIssued, true);
  assert.equal(sanitized.capabilityJti, 'jti_active');

  const summary = summarizeExecutionsLifecycle(
    [activeExec, consumedExec, expiredExec, pendingExec, rejectedExec],
    now
  );
  assert.equal(summary.total, 5);
  assert.equal(summary.activeCapabilities, 1);
  assert.equal(summary.consumedCapabilities, 1);
  assert.equal(summary.expiredCapabilities, 1);
  assert.equal(summary.executing, 1);
  assert.equal(summary.completed, 1);
  assert.equal(summary.approvedReady, 1);
  assert.equal(summary.pendingApproval, 1);
  assert.equal(summary.rejectedOrDenied, 1);

  const impact = summarizePolicyToggleImpact({
    policy: samplePolicies[0],
    inFlightExecutions: [activeExec, consumedExec, pendingExec],
  });
  assert.equal(impact.affectedInFlightCount, 1);
  assert.ok(impact.driftWarning && impact.driftWarning.includes('1 active/approved execution'));

  const noImpact = summarizePolicyToggleImpact({
    policy: { ...samplePolicies[0], targetAgentId: 'agt_other' },
    inFlightExecutions: [activeExec],
  });
  assert.equal(noImpact.affectedInFlightCount, 0);
  assert.equal(noImpact.driftWarning, null);
});


