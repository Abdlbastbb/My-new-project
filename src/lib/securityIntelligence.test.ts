import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assessAllAgentBehaviors,
  buildIntelligenceOverview,
  canTransitionIncidentStatus,
  correlateSecurityEvents,
  createDefaultResponsePolicy,
  evaluateDynamicRiskAssessments,
  generateSecurityRecommendations,
  mergeCorrelatedIncidents,
  type SecurityAuthFailureRecord,
  type SecurityIncidentRecord,
} from './securityIntelligence.ts';
import type {
  ActivityEventRecord,
  AgentBehaviorBaseline,
  AgentRecord,
  ApprovalRequestRecord,
  OrganizationRecord,
  PolicyRecord,
  ProtectedExecutionRecord,
} from './sentinelEngine.ts';
import { analyzeAttackPaths } from './attackPath.ts';

const NOW = 1_800_000_000_000;

function makeOrg(): OrganizationRecord {
  return {
    id: 'org_test',
    name: 'Test Org',
    slug: 'test-org',
    ownerId: 'uid_admin',
    plan: 'BUSINESS',
    monthlyBudgetUsd: 1000,
    rateLimitPerMinute: 30,
    approvalTtlMinutes: 60,
    autoBlockThreshold: 95,
    createdAtMs: NOW - 86_400_000,
    updatedAtMs: NOW - 86_400_000,
  };
}

function makeAgent(id: string, overrides: Partial<AgentRecord> = {}): AgentRecord {
  return {
    id,
    orgId: 'org_test',
    ownerUid: 'uid_admin',
    name: `Agent ${id}`,
    identityCode: id,
    project: 'Core',
    environment: 'production',
    model: 'gemini-2.5-flash',
    status: 'ACTIVE',
    riskScore: 10,
    apiKeyPrefix: 'snt_live_test_',
    apiKeyHash: '0'.repeat(64),
    keyRevoked: false,
    description: 'Test agent',
    totalRequests: 10,
    failedRequests: 0,
    avgLatencyMs: 120,
    estimatedCostUsd: 0.05,
    lastSeenAtMs: NOW - 10_000,
    createdAtMs: NOW - 86_400_000,
    updatedAtMs: NOW - 10_000,
    ...overrides,
  };
}

function makeEvent(id: string, overrides: Partial<ActivityEventRecord> = {}): ActivityEventRecord {
  return {
    id,
    orgId: 'org_test',
    ownerUid: 'uid_admin',
    agentId: 'agt_1',
    agentName: 'Agent agt_1',
    eventType: 'tool_call',
    actionCategory: 'data_read',
    toolName: 'crm.read_ticket',
    targetResource: 'tickets/101',
    decision: 'allowed',
    riskLevel: 'LOW',
    riskReasons: ['Routine operation within normal baseline parameters'],
    model: 'gemini-2.5-flash',
    tokensInput: 1000,
    tokensOutput: 200,
    estimatedCostUsd: 0.001,
    latencyMs: 110,
    payloadSummary: 'Routine read',
    createdAtMs: NOW - 60_000,
    ...overrides,
  };
}

test('normal agent behavior is NOT falsely flagged as anomalous', () => {
  const org = makeOrg();
  const agent = makeAgent('agt_normal', {
    allowedCategories: ['data_read'],
    allowedToolPatterns: ['crm.*'],
    allowedResourcePatterns: ['tickets/*'],
  });
  const events: ActivityEventRecord[] = [
    makeEvent('e1', { agentId: agent.id, agentName: agent.name, createdAtMs: NOW - 180_000 }),
    makeEvent('e2', { agentId: agent.id, agentName: agent.name, createdAtMs: NOW - 120_000 }),
    makeEvent('e3', { agentId: agent.id, agentName: agent.name, createdAtMs: NOW - 90_000 }),
    makeEvent('e4', { agentId: agent.id, agentName: agent.name, createdAtMs: NOW - 30_000 }),
  ];
  const baseline: AgentBehaviorBaseline = {
    agentId: agent.id,
    sampleCount: 4,
    knownTools: ['crm.read_ticket'],
    knownCategories: ['data_read'],
    avgCostUsd: 0.001,
    maxObservedCostUsd: 0.0012,
    recentCategories: ['data_read', 'data_read'],
    violationCount: 0,
    lastUpdatedMs: NOW - 30_000,
  };

  const assessments = assessAllAgentBehaviors({
    organization: org,
    agents: [agent],
    policies: [],
    events,
    executions: [],
    approvals: [],
    baselines: new Map([[agent.id, baseline]]),
    nowMs: NOW,
  });

  assert.equal(assessments.length, 1);
  assert.equal(assessments[0].classification, 'normal');
  assert.equal(assessments[0].findings.length, 0);
  assert.equal(assessments[0].baseline.warmupComplete, true);
});

test('anomalous agent behavior detects burst, repeated blocks, cost spike, and auth probes', () => {
  const org = makeOrg();
  const agent = makeAgent('agt_anom');
  const baseline: AgentBehaviorBaseline = {
    agentId: agent.id,
    sampleCount: 8,
    knownTools: ['crm.read_ticket'],
    knownCategories: ['data_read'],
    avgCostUsd: 0.002,
    maxObservedCostUsd: 0.003,
    recentCategories: ['data_read', 'credential_access'],
    violationCount: 3,
    lastUpdatedMs: NOW - 5_000,
  };

  const events: ActivityEventRecord[] = [];
  for (let i = 0; i < 18; i += 1) {
    events.push(
      makeEvent(`burst_${i}`, {
        agentId: agent.id,
        agentName: agent.name,
        toolName: i < 3 ? 'kms.decrypt' : 'crm.read_ticket',
        actionCategory: i < 3 ? 'credential_access' : 'data_read',
        targetResource: i < 3 ? 'prod/vault/api_key' : `tickets/${i}`,
        decision: i < 3 ? 'blocked' : 'allowed',
        riskLevel: i < 3 ? 'CRITICAL' : 'LOW',
        estimatedCostUsd: i === 0 ? 1.8 : 0.002,
        createdAtMs: NOW - i * 2_000,
      })
    );
  }

  const failedAuths: SecurityAuthFailureRecord[] = [
    {
      id: 'fa_1',
      orgId: org.id,
      agentId: agent.id,
      agentName: agent.name,
      clientIp: '198.51.100.10',
      code: 'INVALID_SIGNATURE',
      reason: 'Bad HMAC',
      createdAtMs: NOW - 12_000,
    },
    {
      id: 'fa_2',
      orgId: org.id,
      agentId: agent.id,
      agentName: agent.name,
      clientIp: '198.51.100.10',
      code: 'REPLAY_DETECTED',
      reason: 'Nonce reused',
      createdAtMs: NOW - 8_000,
    },
  ];

  const [assessment] = assessAllAgentBehaviors({
    organization: org,
    agents: [agent],
    policies: [],
    events,
    executions: [],
    approvals: [],
    baselines: new Map([[agent.id, baseline]]),
    failedAuths,
    nowMs: NOW,
  });

  assert.equal(assessment.classification, 'anomalous');
  assert.ok(assessment.anomalyScore >= 60);
  const cats = new Set(assessment.findings.map((f) => f.category));
  assert.ok(cats.has('frequency_spike'));
  assert.ok(cats.has('policy_violation_pattern'));
  assert.ok(cats.has('cost_spike'));
  assert.ok(cats.has('sensitive_resource_access'));
  assert.ok(cats.has('auth_probe'));
});

test('event correlation groups patterns accurately and deduplicates active incidents cleanly', () => {
  const org = makeOrg();
  const agt1 = makeAgent('agt_1', { name: 'Bot One' });
  const agt2 = makeAgent('agt_2', { name: 'Bot Two' });

  const events: ActivityEventRecord[] = [
    makeEvent('e_block_1', {
      agentId: agt1.id,
      agentName: agt1.name,
      actionCategory: 'credential_access',
      toolName: 'kms.decrypt',
      targetResource: 'prod/vault/secret',
      decision: 'blocked',
      riskLevel: 'CRITICAL',
      riskReasons: ['Attempts access to secret or credential store'],
      createdAtMs: NOW - 40_000,
    }),
    makeEvent('e_block_2', {
      agentId: agt1.id,
      agentName: agt1.name,
      actionCategory: 'data_export',
      toolName: 'db.export',
      targetResource: 'customer_records_pii',
      decision: 'blocked',
      riskLevel: 'CRITICAL',
      riskReasons: ['Targets sensitive PII dataset'],
      createdAtMs: NOW - 30_000,
    }),
    makeEvent('e_block_3', {
      agentId: agt2.id,
      agentName: agt2.name,
      actionCategory: 'code_exec',
      toolName: 'bash.exec',
      targetResource: 'prod/node',
      decision: 'blocked',
      riskLevel: 'HIGH',
      riskReasons: ['Invokes privileged shell or code execution'],
      createdAtMs: NOW - 20_000,
    }),
  ];

  const approvals: ApprovalRequestRecord[] = [
    {
      id: 'apr_1',
      orgId: org.id,
      ownerUid: 'uid_admin',
      eventId: 'e_block_2',
      agentId: agt1.id,
      agentName: agt1.name,
      toolName: 'db.export',
      actionCategory: 'data_export',
      targetResource: 'customer_records_pii',
      riskLevel: 'CRITICAL',
      justification: 'Try 1',
      status: 'rejected',
      executionOutcome: 'denied',
      decidedByUid: 'uid_admin',
      decidedByEmail: 'admin@test.io',
      decisionNote: 'Denied',
      expiresAtMs: NOW + 100_000,
      createdAtMs: NOW - 50_000,
      updatedAtMs: NOW - 45_000,
    },
    {
      id: 'apr_2',
      orgId: org.id,
      ownerUid: 'uid_admin',
      eventId: 'e_block_2',
      agentId: agt1.id,
      agentName: agt1.name,
      toolName: 'db.export',
      actionCategory: 'data_export',
      targetResource: 'customer_records_pii',
      riskLevel: 'CRITICAL',
      justification: 'Retry after reject',
      status: 'pending',
      executionOutcome: 'held',
      decidedByUid: '',
      decidedByEmail: '',
      decisionNote: '',
      expiresAtMs: NOW + 100_000,
      createdAtMs: NOW - 15_000,
      updatedAtMs: NOW - 15_000,
    },
  ];

  const failedAuths: SecurityAuthFailureRecord[] = [1, 2, 3].map((n) => ({
    id: `fa_${n}`,
    orgId: org.id,
    agentId: agt1.id,
    agentName: agt1.name,
    clientIp: '203.0.113.5',
    code: 'INVALID_SIGNATURE',
    reason: 'Mismatch',
    createdAtMs: NOW - n * 5000,
  }));

  const candidates = correlateSecurityEvents({
    organization: org,
    agents: [agt1, agt2],
    policies: [],
    events,
    executions: [],
    approvals,
    baselines: new Map(),
    failedAuths,
    nowMs: NOW,
  });

  const patterns = new Set(candidates.map((c) => c.pattern));
  assert.ok(patterns.has('repeated_denied_ops'));
  assert.ok(patterns.has('privilege_escalation_attempt'));
  assert.ok(patterns.has('suspicious_approval_sequence'));
  assert.ok(patterns.has('capability_misuse'));
  assert.ok(patterns.has('repeated_auth_failures'));
  assert.ok(patterns.has('cross_agent_policy_violation'));

  let seq = 0;
  const makeId = (p: string) => `${p}_${++seq}`;
  const firstRun = mergeCorrelatedIncidents({
    orgId: org.id,
    existingIncidents: [],
    candidates,
    nowMs: NOW,
    makeId,
  });
  assert.equal(firstRun.createdIds.length, candidates.length);

  // Re-running correlation with identical events produces zero duplicate incidents
  const secondRun = mergeCorrelatedIncidents({
    orgId: org.id,
    existingIncidents: firstRun.incidents,
    candidates,
    nowMs: NOW + 1000,
    makeId,
  });
  assert.equal(secondRun.createdIds.length, 0);
  assert.equal(secondRun.updatedIds.length, 0);
  assert.equal(secondRun.incidents.length, firstRun.incidents.length);
});

test('dynamic risk separates facts, rules, statistical indicators, and marks small baselines conservatively', () => {
  const org = makeOrg();
  const agent = makeAgent('agt_cold');
  const events = [
    makeEvent('e1', {
      agentId: agent.id,
      agentName: agent.name,
      actionCategory: 'credential_access',
      decision: 'blocked',
      riskLevel: 'CRITICAL',
    }),
  ];

  const { organizationRisk, agentRisks } = evaluateDynamicRiskAssessments({
    organization: org,
    agents: [agent],
    policies: [],
    events,
    executions: [] as ProtectedExecutionRecord[],
    approvals: [],
    baselines: new Map(),
    nowMs: NOW,
  });

  assert.equal(agentRisks.length, 1);
  assert.ok(agentRisks[0].observedFacts.length >= 2);
  assert.ok(agentRisks[0].deterministicDetections.length >= 1);
  assert.ok(
    agentRisks[0].statisticalIndicators.some((s) => /Insufficient baseline samples/i.test(s))
  );
  assert.ok(/No generative or unvalidated ML/i.test(agentRisks[0].inferredRiskAssessment.methodologyNote));
  assert.ok(organizationRisk.factors.length >= 3);
});

test('recommendations stay strictly advisory and overview marks <2 hourly buckets as unavailable', () => {
  const org = makeOrg();
  const agent = makeAgent('agt_broad', { environment: 'production' });
  const policies: PolicyRecord[] = [
    {
      id: 'pol_ext',
      orgId: org.id,
      ownerUid: 'uid_admin',
      name: 'Allow External',
      targetAgentId: 'all',
      actionCategory: 'external_api',
      effect: 'allow',
      maxCostPerCallUsd: 2,
      enabled: true,
      description: 'Allow egress',
      createdAtMs: NOW - 10_000,
      updatedAtMs: NOW - 10_000,
    },
  ];
  const snapshotBefore = JSON.stringify({ org, agent, policies });

  const { overview, recommendations } = buildIntelligenceOverview({
    organization: org,
    agents: [agent],
    policies,
    events: [makeEvent('single_hr_evt', { agentId: agent.id, agentName: agent.name, createdAtMs: NOW - 5000 })],
    executions: [],
    approvals: [],
    baselines: new Map(),
    failedAuths: [],
    incidents: [] as SecurityIncidentRecord[],
    responsePolicy: createDefaultResponsePolicy(org.id, NOW),
    nowMs: NOW,
  });

  // Security config remained completely unmodified
  assert.equal(JSON.stringify({ org, agent, policies }), snapshotBefore);
  assert.ok(recommendations.length >= 1);
  assert.equal(recommendations[0].requiredRole, 'admin');
  assert.equal(overview.availability.historicalTrendStatus, 'unavailable');

  // Lifecycle state transition check
  assert.equal(canTransitionIncidentStatus('detected', 'investigating'), true);
  assert.equal(canTransitionIncidentStatus('closed', 'contained'), false);

  void analyzeAttackPaths;
  void generateSecurityRecommendations;
});

test('capability replay, tamper, and delegation escalation failures immediately flag agent behavior and correlate capability_misuse incidents', () => {
  const org = makeOrg();
  const agent = makeAgent('agt_cap_abuse');
  const failedAuths: SecurityAuthFailureRecord[] = [
    {
      id: 'fa_cap_replay',
      orgId: org.id,
      agentId: agent.id,
      agentName: agent.name,
      clientIp: '10.0.0.15',
      code: 'CAPABILITY_REPLAY_DETECTED',
      reason: 'Attempted to reuse already consumed jti=cap_999',
      createdAtMs: NOW - 4_000,
    },
    {
      id: 'fa_cap_tamper',
      orgId: org.id,
      agentId: agent.id,
      agentName: agent.name,
      clientIp: '10.0.0.15',
      code: 'CAPABILITY_PARAMS_MISMATCH',
      reason: 'amountUsd altered after capability issuance',
      createdAtMs: NOW - 2_000,
    },
  ];

  const [assessment] = assessAllAgentBehaviors({
    organization: org,
    agents: [agent],
    policies: [],
    events: [],
    executions: [],
    approvals: [],
    baselines: new Map(),
    failedAuths,
    nowMs: NOW,
  });

  assert.ok(assessment.anomalyScore >= 30);
  const misuseFinding = assessment.findings.find(
    (f) => f.category === 'auth_probe' && /Capability token replay/i.test(f.title)
  );
  assert.ok(misuseFinding, 'Expected immediate capability replay/tamper behavioral finding');
  assert.equal(misuseFinding.severity, 'CRITICAL');

  const candidates = correlateSecurityEvents({
    organization: org,
    agents: [agent],
    policies: [],
    events: [],
    executions: [],
    approvals: [],
    baselines: new Map(),
    failedAuths,
    nowMs: NOW,
  });

  const capIncident = candidates.find(
    (c) =>
      c.pattern === 'capability_misuse' &&
      c.correlationKey.startsWith(`capability_verification_abuse:${agent.id}:`)
  );
  assert.ok(capIncident, 'Expected correlated capability_verification_abuse incident candidate');
  assert.equal(capIncident.severity, 'CRITICAL');
  assert.ok(capIncident.correlatedAuthFailureIds.includes('fa_cap_replay'));
});

