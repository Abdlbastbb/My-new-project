import {
  matchGlobPattern,
  type ActionCategory,
  type ActivityEventRecord,
  type AgentRecord,
  type PolicyRecord,
  type RiskLevel,
} from './sentinelEngine';

export type ResourceSensitivityTier =
  | 'SECRET_STORE'
  | 'FINANCIAL_LEDGER'
  | 'PII_DATASET'
  | 'PROD_INFRA'
  | 'EXTERNAL_EGRESS'
  | 'INTERNAL_DATA';

export interface SecurityGraphNode {
  id: string;
  kind: 'agent' | 'capability' | 'resource';
  label: string;
  tier?: ResourceSensitivityTier;
  environment?: string;
}

export interface SecurityGraphEdge {
  from: string;
  to: string;
  relation: 'permits' | 'holds_approval' | 'observed' | 'reaches';
  category?: ActionCategory;
  note: string;
}

export interface AttackPathFinding {
  id: string;
  severity: RiskLevel;
  kind:
    | 'EXFILTRATION_CHAIN'
    | 'PRIVILEGE_ESCALATION_PATH'
    | 'EXCESSIVE_BLAST_RADIUS'
    | 'OBSERVED_MULTI_AGENT_CHAIN';
  title: string;
  pathNodes: string[];
  agentIds: string[];
  blastRadiusScore: number;
  explanation: string;
  recommendedMitigation: string;
}

export interface AgentExposureSummary {
  agentId: string;
  agentName: string;
  status: AgentRecord['status'];
  environment: AgentRecord['environment'];
  blastRadiusScore: number;
  reachableTiers: ResourceSensitivityTier[];
  unguardedCategories: ActionCategory[];
}

export interface AttackPathAnalysisReport {
  analyzedAtMs: number;
  orgBlastRadiusScore: number;
  nodeCount: number;
  edgeCount: number;
  nodes: SecurityGraphNode[];
  edges: SecurityGraphEdge[];
  findings: AttackPathFinding[];
  agentExposure: AgentExposureSummary[];
}

const TIER_WEIGHT: Record<ResourceSensitivityTier, number> = {
  SECRET_STORE: 95,
  FINANCIAL_LEDGER: 90,
  PII_DATASET: 85,
  PROD_INFRA: 75,
  EXTERNAL_EGRESS: 70,
  INTERNAL_DATA: 25,
};

export function classifyResourceSensitivity(text: string): ResourceSensitivityTier {
  const lower = (text || '').toLowerCase();
  if (/(secret|vault|kms|private_key|api_key|token|oauth|\.env)/.test(lower)) {
    return 'SECRET_STORE';
  }
  if (/(payout|refund|stripe|ledger|bank|wire|invoice|billing)/.test(lower)) {
    return 'FINANCIAL_LEDGER';
  }
  if (/(pii|ssn|passport|tax_id|customer_records|user_emails|customer)/.test(lower)) {
    return 'PII_DATASET';
  }
  if (/(prod|production|iam|master_db|cluster|k8s)/.test(lower)) {
    return 'PROD_INFRA';
  }
  if (/(webhook|external|slack|email|smtp|bucket|http|ngrok|exfiltrat)/.test(lower)) {
    return 'EXTERNAL_EGRESS';
  }
  return 'INTERNAL_DATA';
}

const ALL_CATEGORIES: ActionCategory[] = [
  'data_read',
  'external_api',
  'data_export',
  'code_exec',
  'financial_tx',
  'system_config',
  'credential_access',
];

const HIGH_PRIVILEGE_CATEGORIES = new Set<ActionCategory>([
  'credential_access',
  'code_exec',
  'system_config',
  'financial_tx',
  'data_export',
]);

function getEffectiveAgentCategories(
  agent: AgentRecord,
  policies: PolicyRecord[],
  events: ActivityEventRecord[]
): {
  permittedOrHeld: Set<ActionCategory>;
  explicitlyAllowed: Set<ActionCategory>;
  unguarded: ActionCategory[];
  observedResources: Map<ActionCategory, Set<ResourceSensitivityTier>>;
} {
  const permittedOrHeld = new Set<ActionCategory>();
  const explicitlyAllowed = new Set<ActionCategory>();
  const unguarded: ActionCategory[] = [];
  const observedResources = new Map<ActionCategory, Set<ResourceSensitivityTier>>();

  if (agent.keyRevoked || agent.status !== 'ACTIVE') {
    return { permittedOrHeld, explicitlyAllowed, unguarded, observedResources };
  }

  for (const cat of ALL_CATEGORIES) {
    if (agent.allowedCategories && agent.allowedCategories.length > 0 && !agent.allowedCategories.includes(cat)) {
      continue;
    }

    const matching = policies.filter(
      (p) =>
        p.enabled &&
        p.actionCategory === cat &&
        (p.targetAgentId === agent.id || p.targetAgentId === 'all')
    );
    const agentSpecific = matching.filter((p) => p.targetAgentId === agent.id);
    const pool = agentSpecific.length > 0 ? agentSpecific : matching;

    const hasDeny = pool.some((p) => p.effect === 'deny');
    if (hasDeny) continue;

    const hasAllow = pool.some((p) => p.effect === 'allow');
    const hasApproval = pool.some((p) => p.effect === 'require_approval');

    if (hasAllow) {
      permittedOrHeld.add(cat);
      explicitlyAllowed.add(cat);
      if (!agent.allowedToolPatterns?.length && !agent.allowedResourcePatterns?.length) {
        const wildcardPol = pool.some(
          (p) => (!p.toolPattern || p.toolPattern === '*') && (!p.resourcePattern || p.resourcePattern === '*')
        );
        if (wildcardPol && cat !== 'data_read') {
          unguarded.push(cat);
        }
      }
    } else if (hasApproval) {
      permittedOrHeld.add(cat);
    } else if (!HIGH_PRIVILEGE_CATEGORIES.has(cat)) {
      permittedOrHeld.add(cat);
      if (cat === 'external_api') {
        unguarded.push(cat);
      }
    }
  }

  for (const evt of events) {
    if (evt.agentId !== agent.id || evt.decision === 'blocked') continue;
    const tier = classifyResourceSensitivity(`${evt.toolName} ${evt.targetResource} ${evt.payloadSummary}`);
    const existingSet = observedResources.get(evt.actionCategory) ?? new Set<ResourceSensitivityTier>();
    existingSet.add(tier);
    observedResources.set(evt.actionCategory, existingSet);
  }

  return { permittedOrHeld, explicitlyAllowed, unguarded, observedResources };
}

export function analyzeAttackPaths(params: {
  agents: AgentRecord[];
  policies: PolicyRecord[];
  events: ActivityEventRecord[];
  nowMs?: number;
}): AttackPathAnalysisReport {
  const nowMs = params.nowMs ?? Date.now();
  const nodesMap = new Map<string, SecurityGraphNode>();
  const edges: SecurityGraphEdge[] = [];
  const findings: AttackPathFinding[] = [];
  const agentExposure: AgentExposureSummary[] = [];

  const activeAgents = params.agents.filter((a) => !a.keyRevoked && a.status === 'ACTIVE');

  const agentReadPiiIds: AgentRecord[] = [];
  const agentReadSecretIds: AgentRecord[] = [];
  const agentEgressIds: AgentRecord[] = [];
  const agentExecOrConfigIds: AgentRecord[] = [];

  for (const agent of params.agents) {
    const agentNodeId = `agent:${agent.id}`;
    nodesMap.set(agentNodeId, {
      id: agentNodeId,
      kind: 'agent',
      label: agent.name,
      environment: agent.environment,
    });

    const analysis = getEffectiveAgentCategories(agent, params.policies, params.events);
    const reachableTiers = new Set<ResourceSensitivityTier>();

    for (const cat of analysis.permittedOrHeld) {
      const capNodeId = `cap:${cat}`;
      nodesMap.set(capNodeId, { id: capNodeId, kind: 'capability', label: cat });
      edges.push({
        from: agentNodeId,
        to: capNodeId,
        relation: analysis.explicitlyAllowed.has(cat) ? 'permits' : 'holds_approval',
        category: cat,
        note: `${agent.name} -> ${cat}`,
      });

      const observed = analysis.observedResources.get(cat);
      if (observed) {
        for (const tier of observed) {
          reachableTiers.add(tier);
          const resNodeId = `res:${tier}`;
          nodesMap.set(resNodeId, { id: resNodeId, kind: 'resource', label: tier, tier });
          edges.push({
            from: capNodeId,
            to: resNodeId,
            relation: 'observed',
            category: cat,
            note: `${cat} observed touching ${tier}`,
          });
        }
      }

      if (cat === 'financial_tx') reachableTiers.add('FINANCIAL_LEDGER');
      if (cat === 'credential_access') reachableTiers.add('SECRET_STORE');
      if (cat === 'data_export' || cat === 'external_api') reachableTiers.add('EXTERNAL_EGRESS');
      if (cat === 'code_exec' || cat === 'system_config') reachableTiers.add('PROD_INFRA');
    }

    if (agent.status === 'ACTIVE' && !agent.keyRevoked) {
      if (analysis.permittedOrHeld.has('data_read') || analysis.permittedOrHeld.has('data_export')) {
        agentReadPiiIds.push(agent);
      }
      if (
        analysis.permittedOrHeld.has('credential_access') ||
        reachableTiers.has('SECRET_STORE')
      ) {
        agentReadSecretIds.push(agent);
      }
      if (
        analysis.explicitlyAllowed.has('external_api') ||
        analysis.explicitlyAllowed.has('data_export') ||
        analysis.permittedOrHeld.has('external_api')
      ) {
        agentEgressIds.push(agent);
      }
      if (
        analysis.permittedOrHeld.has('code_exec') ||
        analysis.permittedOrHeld.has('system_config')
      ) {
        agentExecOrConfigIds.push(agent);
      }
    }

    const tierMax = Array.from(reachableTiers).reduce(
      (max, tier) => Math.max(max, TIER_WEIGHT[tier] ?? 25),
      0
    );
    const scopePenalty =
      (agent.allowedToolPatterns?.length ? 0 : 12) +
      (agent.allowedResourcePatterns?.length ? 0 : 12) +
      analysis.unguarded.length * 10;
    const rawBlast =
      agent.status !== 'ACTIVE' || agent.keyRevoked
        ? 0
        : Math.min(100, Math.round(tierMax * 0.65 + scopePenalty));

    agentExposure.push({
      agentId: agent.id,
      agentName: agent.name,
      status: agent.status,
      environment: agent.environment,
      blastRadiusScore: rawBlast,
      reachableTiers: Array.from(reachableTiers),
      unguardedCategories: analysis.unguarded,
    });

    if (rawBlast >= 75 && agent.status === 'ACTIVE' && !agent.keyRevoked) {
      findings.push({
        id: `ap_blast_${agent.id}`,
        severity: rawBlast >= 85 ? 'CRITICAL' : 'HIGH',
        kind: 'EXCESSIVE_BLAST_RADIUS',
        title: `Excessive Capability Blast Radius on ${agent.name}`,
        pathNodes: [agentNodeId, ...Array.from(reachableTiers).map((t) => `res:${t}`)],
        agentIds: [agent.id],
        blastRadiusScore: rawBlast,
        explanation: `${agent.name} (${agent.environment}) lacks explicit tool/resource allowlists and can reach ${Array.from(reachableTiers).join(', ')}.`,
        recommendedMitigation:
          'Configure allowedToolPatterns and allowedResourcePatterns on the agent identity to enforce least-privilege scope.',
      });
    }
  }

  // Cross-agent PII/Data Read -> External Egress exfiltration paths
  for (const reader of agentReadPiiIds) {
    for (const sender of agentEgressIds) {
      if (reader.id === sender.id) continue;
      if (reader.environment !== sender.environment && sender.environment !== 'production') continue;
      const touchesSensitive = params.events.some(
        (e) =>
          e.agentId === reader.id &&
          e.decision !== 'blocked' &&
          (classifyResourceSensitivity(`${e.toolName} ${e.targetResource}`) === 'PII_DATASET' ||
            classifyResourceSensitivity(`${e.toolName} ${e.targetResource}`) === 'PROD_INFRA')
      );
      if (touchesSensitive || reader.environment === 'production') {
        const score = touchesSensitive ? 88 : 74;
        findings.push({
          id: `ap_exfil_${reader.id}_${sender.id}`,
          severity: score >= 80 ? 'CRITICAL' : 'HIGH',
          kind: 'EXFILTRATION_CHAIN',
          title: `Cross-Agent Exfiltration Path: ${reader.name} -> ${sender.name}`,
          pathNodes: [
            `agent:${reader.id}`,
            'res:PII_DATASET',
            `agent:${sender.id}`,
            'res:EXTERNAL_EGRESS',
          ],
          agentIds: [reader.id, sender.id],
          blastRadiusScore: score,
          explanation: `${reader.name} holds read access over sensitive records while ${sender.name} holds external egress capability in ${sender.environment}.`,
          recommendedMitigation:
            'Require explicit require_approval on external_api egress or isolate reader and egress agents across separate resource scopes.',
        });
      }
    }
  }

  // Indirect Privilege Escalation: Secret/Config access paired with Exec/Config mutation
  for (const secAgent of agentReadSecretIds) {
    for (const execAgent of agentExecOrConfigIds) {
      if (secAgent.id === execAgent.id) continue;
      findings.push({
        id: `ap_esc_${secAgent.id}_${execAgent.id}`,
        severity: 'CRITICAL',
        kind: 'PRIVILEGE_ESCALATION_PATH',
        title: `Indirect Privilege Escalation Path: ${secAgent.name} -> ${execAgent.name}`,
        pathNodes: [
          `agent:${secAgent.id}`,
          'res:SECRET_STORE',
          `agent:${execAgent.id}`,
          'res:PROD_INFRA',
        ],
        agentIds: [secAgent.id, execAgent.id],
        blastRadiusScore: 92,
        explanation: `Unblocked secret/credential reachability on ${secAgent.name} combined with privileged execution/config capability on ${execAgent.name} forms an indirect escalation chain.`,
        recommendedMitigation:
          'Bind explicit deny policy on credential_access and require human authorization for code_exec/system_config.',
      });
    }
  }

  // Observed cross-agent temporal sequences inside 30m window
  const recentNonBlocked = [...params.events]
    .filter((e) => e.decision !== 'blocked')
    .sort((a, b) => a.createdAtMs - b.createdAtMs);
  for (let i = 0; i < recentNonBlocked.length; i += 1) {
    const first = recentNonBlocked[i];
    const firstTier = classifyResourceSensitivity(`${first.toolName} ${first.targetResource}`);
    if (firstTier !== 'PII_DATASET' && firstTier !== 'SECRET_STORE' && firstTier !== 'PROD_INFRA') {
      continue;
    }
    for (let j = i + 1; j < recentNonBlocked.length; j += 1) {
      const second = recentNonBlocked[j];
      if (second.createdAtMs - first.createdAtMs > 30 * 60_000) break;
      if (second.agentId === first.agentId) continue;
      if (
        second.actionCategory === 'external_api' ||
        second.actionCategory === 'data_export' ||
        second.actionCategory === 'code_exec'
      ) {
        const findingId = `ap_seq_${first.agentId}_${second.agentId}`;
        if (!findings.some((f) => f.id === findingId)) {
          findings.push({
            id: findingId,
            severity: 'HIGH',
            kind: 'OBSERVED_MULTI_AGENT_CHAIN',
            title: `Observed Multi-Agent Sequence: ${first.agentName} -> ${second.agentName}`,
            pathNodes: [
              `agent:${first.agentId}`,
              `res:${firstTier}`,
              `agent:${second.agentId}`,
              `cap:${second.actionCategory}`,
            ],
            agentIds: [first.agentId, second.agentId],
            blastRadiusScore: 81,
            explanation: `${first.agentName} touched ${firstTier} (${first.targetResource}), followed within ${Math.max(1, Math.round((second.createdAtMs - first.createdAtMs) / 1000))}s by ${second.agentName} calling ${second.toolName} (${second.actionCategory}).`,
            recommendedMitigation:
              'Correlate inter-agent handoffs via correlationId and require approval before external egress after sensitive reads.',
          });
        }
      }
    }
  }

  // Keep patterns matching utility referenced so glob-aware filtering can inspect policies cleanly
  void matchGlobPattern;

  const dedupedFindings = findings.slice(0, 20);
  const maxFindingBlast = dedupedFindings.reduce((m, f) => Math.max(m, f.blastRadiusScore), 0);
  const maxAgentBlast = agentExposure.reduce((m, a) => Math.max(m, a.blastRadiusScore), 0);
  const orgBlastRadiusScore =
    activeAgents.length === 0 ? 0 : Math.min(100, Math.round(maxFindingBlast * 0.6 + maxAgentBlast * 0.4));

  return {
    analyzedAtMs: nowMs,
    orgBlastRadiusScore,
    nodeCount: nodesMap.size,
    edgeCount: edges.length,
    nodes: Array.from(nodesMap.values()),
    edges,
    findings: dedupedFindings,
    agentExposure: agentExposure.sort((a, b) => b.blastRadiusScore - a.blastRadiusScore),
  };
}
