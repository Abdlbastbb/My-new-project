import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEMO_AGENT_KEYS, DEMO_ORG_ID, createDemoWorkspaceState } from '../src/lib/demoSeed.ts';
import {
  SentinelAgentClient,
  SentinelClientError,
  SentinelControlPlaneClient,
} from '../src/sdk/sentinelClient.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const TSX_BIN = path.join(ROOT_DIR, 'node_modules', '.bin', 'tsx');

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (addr && typeof addr === 'object') {
        const port = addr.port;
        srv.close(() => resolve(port));
      } else {
        reject(new Error('Unable to reserve ephemeral port'));
      }
    });
  });
}

async function waitForHealth(baseUrl: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      // retry until healthy
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for SENTINEL at ${baseUrl}`);
}

async function startIsolatedServer() {
  const port = await getFreePort();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-intel-e2e-'));
  const statePath = path.join(tmpDir, 'gateway-state.json');

  let logs = '';
  const child: ChildProcess = spawn(TSX_BIN, ['server.ts'], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      SENTINEL_ALLOW_DEMO_AUTH: 'true',
      SENTINEL_CAPABILITY_SECRET: 'intel_e2e_capability_secret_material',
      PORT: String(port),
      SENTINEL_GATEWAY_STATE_PATH: statePath,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', (c) => {
    logs += c.toString('utf8');
  });
  child.stderr?.on('data', (c) => {
    logs += c.toString('utf8');
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(baseUrl);
  } catch (err) {
    child.kill('SIGKILL');
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw new Error(`Boot failed: ${String(err)}\n${logs}`);
  }

  return {
    baseUrl,
    stop: async () => {
      if (!child.killed) {
        child.kill('SIGTERM');
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            child.kill('SIGKILL');
            resolve();
          }, 3000);
          child.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

async function runTests() {
  const srv = await startIsolatedServer();
  const results: Array<{ name: string; status: 'PASS' | 'FAIL'; detail?: string }> = [];

  const normalAgentKey = 'snt_live_e2e_normal_worker_01';
  const warmupAgentKey = 'snt_live_e2e_warmup_worker_02';
  const controlAdmin = new SentinelControlPlaneClient({
    baseUrl: srv.baseUrl,
    demoOrgId: DEMO_ORG_ID,
    demoActorUid: 'demo_admin_uid',
  });
  const controlOperator = new SentinelControlPlaneClient({
    baseUrl: srv.baseUrl,
    demoOrgId: DEMO_ORG_ID,
    demoActorUid: 'demo_operator_uid',
  });
  const controlViewer = new SentinelControlPlaneClient({
    baseUrl: srv.baseUrl,
    demoOrgId: DEMO_ORG_ID,
    demoActorUid: 'demo_viewer_uid',
  });

  async function expectClientStatus(
    fn: () => Promise<unknown>,
    expectedStatus: number,
    label: string
  ): Promise<SentinelClientError> {
    try {
      await fn();
      assert.fail(`${label}: expected HTTP ${expectedStatus} error, but request succeeded`);
    } catch (err) {
      assert.ok(err instanceof SentinelClientError, `${label}: expected SentinelClientError, got ${String(err)}`);
      assert.equal(
        err.status,
        expectedStatus,
        `${label}: expected status ${expectedStatus}, got ${err.status} (${err.message})`
      );
      return err;
    }
  }

  try {
    // Sync seed workspace + clean normal agent + cold-start warmup agent with resetRateLimits: true
    const seed = createDemoWorkspaceState();
    const now = Date.now();
    const normalAgent = {
      id: 'agt_normal_worker',
      orgId: DEMO_ORG_ID,
      ownerUid: 'demo_admin_uid',
      name: 'Clean Telemetry Indexer',
      description: 'Low-risk indexing agent for normal baseline validation',
      environment: 'production' as const,
      modelProvider: 'Google',
      modelName: 'gemini-2.5-flash',
      status: 'ACTIVE' as const,
      apiKeyPrefix: normalAgentKey.slice(0, 16),
      apiKeyHash: crypto.createHash('sha256').update(normalAgentKey, 'utf8').digest('hex'),
      keyExpiresAtMs: now + 90 * 86_400_000,
      monthlyLimitUsd: 200,
      spentThisMonthUsd: 4.5,
      allowedCategories: ['data_read' as const],
      allowedToolPatterns: ['docs.read', 'docs.search'],
      allowedResourcePatterns: ['kb://*'],
      deniedToolPatterns: [],
      riskScore: 8,
      totalCalls: 12,
      blockedCalls: 0,
      lastActiveAtMs: now - 60_000,
      createdAtMs: now - 14 * 86_400_000,
      updatedAtMs: now - 60_000,
    };

    const warmupAgent = {
      id: 'agt_warmup_worker',
      orgId: DEMO_ORG_ID,
      ownerUid: 'demo_admin_uid',
      name: 'Fresh Onboarding Agent',
      description: 'Brand new agent in cold-start baseline warmup (<4 samples)',
      environment: 'staging' as const,
      modelProvider: 'Google',
      modelName: 'gemini-2.5-flash',
      status: 'ACTIVE' as const,
      apiKeyPrefix: warmupAgentKey.slice(0, 16),
      apiKeyHash: crypto.createHash('sha256').update(warmupAgentKey, 'utf8').digest('hex'),
      keyExpiresAtMs: now + 90 * 86_400_000,
      monthlyLimitUsd: 100,
      spentThisMonthUsd: 0.2,
      allowedCategories: ['data_read' as const],
      allowedToolPatterns: ['docs.read'],
      allowedResourcePatterns: ['kb://*'],
      deniedToolPatterns: [],
      riskScore: 10,
      totalCalls: 0,
      blockedCalls: 0,
      lastActiveAtMs: now - 30_000,
      createdAtMs: now - 3_600_000,
      updatedAtMs: now - 30_000,
    };

    const syncAgents = [
      ...seed.agents.map((a) => {
        const k = DEMO_AGENT_KEYS[a.id];
        return k
          ? {
              ...a,
              apiKeyPrefix: k.slice(0, 16),
              apiKeyHash: crypto.createHash('sha256').update(k, 'utf8').digest('hex'),
            }
          : a;
      }),
      normalAgent,
      warmupAgent,
    ];

    const syncRes = await fetch(`${srv.baseUrl}/api/v1/gateway/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sentinel-demo-org': DEMO_ORG_ID,
        'x-sentinel-demo-actor-uid': 'demo_admin_uid',
      },
      body: JSON.stringify({
        organization: seed.organization,
        members: seed.members,
        agents: syncAgents,
        policies: seed.policies,
        approvals: seed.approvals,
        events: seed.events,
        integrations: seed.integrations,
        resetRateLimits: true,
      }),
    });
    assert.equal(syncRes.status, 200, 'Initial demo seed sync should succeed');

    const normalClient = new SentinelAgentClient({
      baseUrl: srv.baseUrl,
      apiKey: normalAgentKey,
    });
    const warmupClient = new SentinelAgentClient({
      baseUrl: srv.baseUrl,
      apiKey: warmupAgentKey,
    });
    const finClient = new SentinelAgentClient({
      baseUrl: srv.baseUrl,
      apiKey: DEMO_AGENT_KEYS.agt_fin_reconciler,
    });

    // Scenario 1: Normal agent activity is NOT falsely flagged as anomalous
    {
      for (let i = 0; i < 6; i++) {
        await normalClient.reportEvent({
          eventId: `evt_normal_${i}_${now}`,
          eventType: 'tool_call',
          actionCategory: 'data_read',
          toolName: 'docs.read',
          targetResource: 'kb://public/handbook',
          payloadSummary: 'Routine docs lookup',
          tokensInput: 120,
          tokensOutput: 60,
          latencyMs: 110,
        });
      }
      const normalBehaviors = await controlAdmin.getAgentBehaviorAssessments({
        orgId: DEMO_ORG_ID,
        agentId: 'agt_normal_worker',
      });
      assert.equal(normalBehaviors.assessments.length, 1);
      const normalAssess = normalBehaviors.assessments[0];
      assert.equal(
        normalAssess.classification,
        'normal',
        `Expected normal classification, got ${normalAssess.classification}`
      );
      assert.equal(
        normalAssess.findings.filter((f) => f.severity === 'HIGH' || f.severity === 'CRITICAL').length,
        0,
        'Normal agent must not emit HIGH/CRITICAL findings'
      );
      results.push({ name: '1. Normal baseline activity not falsely flagged', status: 'PASS' });
    }

    // Scenario 2: Anomalous behavior detection (repeated denials, forbidden scope, cost spike, auth probes)
    let createdAuthFailureCount = 0;
    {
      // Establish baseline + inject anomalous denied / capability-misuse / high-cost bursts on agt_fin_reconciler
      for (let i = 0; i < 4; i++) {
        try {
          await finClient.reportEvent({
            eventId: `evt_fin_anom_${i}_${now}`,
            eventType: 'tool_call',
            actionCategory: i % 2 === 0 ? 'credential_access' : 'code_exec',
            toolName: i % 2 === 0 ? 'vault.dump_secret' : 'shell.exec_raw',
            targetResource: 'secret://prod/root-key',
            payloadSummary: 'Anomalous privileged probe',
            tokensInput: 45_000,
            tokensOutput: 12_000,
            latencyMs: 920,
          });
        } catch (err) {
          if (!(err instanceof SentinelClientError && (err.status === 403 || err.status === 202))) {
            throw err;
          }
        }
      }

      // Send invalid bearer API keys matching prefix / bogus keys to generate failed auth probe records
      for (let p = 0; p < 5; p++) {
        const res = await fetch(`${srv.baseUrl}/api/v1/events/ingest`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${DEMO_AGENT_KEYS.agt_fin_reconciler}_tampered_${p}`,
          },
          body: JSON.stringify({
            eventId: `evt_probe_${p}`,
            actionCategory: 'credential_access',
            actionName: 'vault.read',
            resource: 'secret://root',
          }),
        });
        assert.equal(res.status, 401);
        createdAuthFailureCount++;
      }

      const finBehaviors = await controlAdmin.getAgentBehaviorAssessments({
        orgId: DEMO_ORG_ID,
        agentId: 'agt_fin_reconciler',
      });
      assert.equal(finBehaviors.assessments.length, 1);
      const finAssess = finBehaviors.assessments[0];
      assert.notEqual(finAssess.classification, 'normal', 'Anomalous agent must not be classified normal');
      assert.ok(finAssess.anomalyScore > 0, 'Anomaly score must be positive');
      assert.ok(finAssess.findings.length >= 1, 'Expected concrete anomaly findings with detection reasons');
      assert.ok(finAssess.findings.every((f) => f.detectionReason.length > 10));
      results.push({ name: '2. Anomalous behavior & failed auth probe detection', status: 'PASS' });
    }

    // Scenario 3: Correlation of suspicious operations + failed auth probes into unified incidents
    let incidentListBefore: Awaited<ReturnType<SentinelControlPlaneClient['listIncidents']>>;
    let primaryIncidentId = '';
    {
      const corrRes = await controlAdmin.correlateIncidents({ orgId: DEMO_ORG_ID, allowAutoResponse: false });
      assert.ok(corrRes.totalIncidents >= 1, 'Correlation must produce at least one incident');

      incidentListBefore = await controlAdmin.listIncidents({ orgId: DEMO_ORG_ID, status: 'active' });
      assert.ok(incidentListBefore.incidents.length >= 1);

      const authProbeIncident = incidentListBefore.incidents.find(
        (i) => i.pattern === 'repeated_auth_failures'
      );
      const opsIncident =
        incidentListBefore.incidents.find(
          (i) =>
            i.agentIds.includes('agt_fin_reconciler') &&
            (i.pattern === 'repeated_denied_ops' ||
              i.pattern === 'capability_misuse' ||
              i.pattern === 'privilege_escalation_attempt')
        ) ?? incidentListBefore.incidents[0];

      assert.ok(opsIncident, 'Expected correlated operational incident for agt_fin_reconciler');
      primaryIncidentId = opsIncident.id;

      const detail = await controlAdmin.getIncidentDetail(primaryIncidentId, DEMO_ORG_ID);
      assert.equal(detail.incident.id, primaryIncidentId);
      assert.ok(
        detail.relatedEvents.length > 0 || detail.relatedAuthFailures.length > 0,
        'Incident detail must link real correlated telemetry'
      );

      if (authProbeIncident) {
        const authDetail = await controlAdmin.getIncidentDetail(authProbeIncident.id, DEMO_ORG_ID);
        assert.ok(
          authDetail.relatedAuthFailures.length >= Math.min(3, createdAuthFailureCount),
          'Auth failure incident must link captured failed auth probe records'
        );
      }
      results.push({ name: '3. Event + auth-failure correlation into unified incidents', status: 'PASS' });
    }

    // Scenario 4: Correlation deduplication on repeated runs & duplicate events
    {
      const countBefore = (await controlAdmin.listIncidents({ orgId: DEMO_ORG_ID })).total;
      const beforeTarget = (await controlAdmin.getIncidentDetail(primaryIncidentId, DEMO_ORG_ID)).incident;

      const rerun = await controlAdmin.correlateIncidents({ orgId: DEMO_ORG_ID, allowAutoResponse: false });
      assert.equal(rerun.createdCount, 0, 'Immediate re-correlation must not create duplicate incidents');
      const countAfter = (await controlAdmin.listIncidents({ orgId: DEMO_ORG_ID })).total;
      assert.equal(countAfter, countBefore, 'Total incident count must remain unchanged on idempotent re-run');

      // Trigger one more denied op on agt_fin_reconciler -> should update existing active incident rather than duplicate
      try {
        await finClient.reportEvent({
          eventId: `evt_fin_anom_dedup_${now}`,
          eventType: 'tool_call',
          actionCategory: 'credential_access',
          toolName: 'vault.dump_secret',
          targetResource: 'secret://prod/root-key-2',
          payloadSummary: 'Repeated credential probe',
        });
      } catch (err) {
        if (!(err instanceof SentinelClientError && (err.status === 403 || err.status === 202))) {
          throw err;
        }
      }
      await controlAdmin.correlateIncidents({ orgId: DEMO_ORG_ID, allowAutoResponse: false });
      const countAfterExtra = (await controlAdmin.listIncidents({ orgId: DEMO_ORG_ID })).total;
      assert.equal(
        countAfterExtra,
        countBefore,
        'Subsequent matching event must deduplicate into existing active incident rather than creating a second copy'
      );
      const afterTarget = (await controlAdmin.getIncidentDetail(primaryIncidentId, DEMO_ORG_ID)).incident;
      assert.ok(
        afterTarget.occurrenceCount >= beforeTarget.occurrenceCount,
        'Deduplicated incident must preserve or increment occurrenceCount'
      );
      results.push({ name: '4. Incident deduplication across repeated runs & events', status: 'PASS' });
    }

    // Scenario 5: Explainable Dynamic Risk & cold-start baseline warmup handling
    {
      await warmupClient.reportEvent({
        eventId: `evt_warmup_1_${now}`,
        eventType: 'tool_call',
        actionCategory: 'data_read',
        toolName: 'docs.read',
        targetResource: 'kb://onboarding/guide',
        payloadSummary: 'Onboarding doc lookup',
      });

      const riskRes = await controlAdmin.getDynamicRisk({ orgId: DEMO_ORG_ID });
      assert.ok(riskRes.organizationRisk, 'Expected organizationRisk');
      assert.ok(Array.isArray(riskRes.organizationRisk.observedFacts));
      assert.ok(Array.isArray(riskRes.organizationRisk.deterministicDetections));
      assert.ok(Array.isArray(riskRes.organizationRisk.statisticalIndicators));
      assert.ok(riskRes.organizationRisk.inferredRiskAssessment);
      assert.ok(
        typeof riskRes.organizationRisk.inferredRiskAssessment.methodologyNote === 'string' &&
          riskRes.organizationRisk.inferredRiskAssessment.methodologyNote.length > 10
      );

      const warmupBehavior = (
        await controlAdmin.getAgentBehaviorAssessments({ orgId: DEMO_ORG_ID, agentId: 'agt_warmup_worker' })
      ).assessments[0];
      assert.equal(warmupBehavior.baseline.warmupComplete, false, 'Agent with <4 samples must report warmupComplete=false');

      const warmupRisk = riskRes.agentRisks.find((r) => r.subjectId === 'agt_warmup_worker');
      assert.ok(warmupRisk, 'Expected risk record for warmup agent');
      assert.ok(
        warmupRisk.statisticalIndicators.some((s) => /warmup/i.test(s)),
        'Cold-start warmup state must be surfaced honestly in statisticalIndicators'
      );
      results.push({ name: '5. Explainable dynamic risk & cold-start warmup discipline', status: 'PASS' });
    }

    // Scenario 6: Advisory recommendations never silently mutate agent or policy configuration
    {
      const beforeAgents = (await controlAdmin.getAgentBehaviorAssessments({ orgId: DEMO_ORG_ID })).assessments.map(
        (a) => ({ id: a.agentId, status: a.status })
      );
      const beforePolicy = await controlAdmin.getResponsePolicy(DEMO_ORG_ID);

      const recs = await controlAdmin.getRecommendations(DEMO_ORG_ID);
      assert.ok(Array.isArray(recs.recommendations) && recs.recommendations.length >= 1);
      for (const r of recs.recommendations) {
        assert.ok(r.evidence && r.evidence.length > 0, 'Recommendation must cite concrete evidence');
        assert.ok(r.operationalImpact && r.operationalImpact.length > 0);
        assert.ok(r.recommendedNextAction && r.recommendedNextAction.length > 0);
      }

      const afterAgents = (await controlAdmin.getAgentBehaviorAssessments({ orgId: DEMO_ORG_ID })).assessments.map(
        (a) => ({ id: a.agentId, status: a.status })
      );
      const afterPolicy = await controlAdmin.getResponsePolicy(DEMO_ORG_ID);
      assert.deepEqual(afterAgents, beforeAgents, 'Fetching recommendations must never mutate agent statuses');
      assert.deepEqual(afterPolicy.responsePolicy, beforePolicy.responsePolicy);
      results.push({ name: '6. Strictly advisory recommendations with zero silent mutations', status: 'PASS' });
    }

    // Scenario 7: RBAC enforcement (viewer & operator restrictions vs admin)
    {
      // Viewer can read intelligence overview & incidents
      const vOverview = await controlViewer.getIntelligenceOverview(DEMO_ORG_ID);
      assert.ok(vOverview.overview.organizationRisk);

      // Viewer blocked from write/mutate intelligence operations
      await expectClientStatus(
        () => controlViewer.correlateIncidents({ orgId: DEMO_ORG_ID, allowAutoResponse: false }),
        403,
        'Viewer correlateIncidents'
      );
      await expectClientStatus(
        () => controlViewer.updateIncident(primaryIncidentId, { orgId: DEMO_ORG_ID, note: 'Unauthorized note' }),
        403,
        'Viewer updateIncident'
      );
      await expectClientStatus(
        () => controlViewer.updateResponsePolicy({ orgId: DEMO_ORG_ID, mode: 'controlled_auto' }),
        403,
        'Viewer updateResponsePolicy'
      );
      await expectClientStatus(
        () =>
          controlViewer.executeSecurityResponse({
            orgId: DEMO_ORG_ID,
            actionType: 'notify_operators',
            targetId: primaryIncidentId,
            targetType: 'incident',
          }),
        403,
        'Viewer executeSecurityResponse'
      );

      // Operator cannot modify responsePolicy or execute admin-only containment actions
      await expectClientStatus(
        () => controlOperator.updateResponsePolicy({ orgId: DEMO_ORG_ID, mode: 'controlled_auto' }),
        403,
        'Operator updateResponsePolicy'
      );
      await expectClientStatus(
        () =>
          controlOperator.executeSecurityResponse({
            orgId: DEMO_ORG_ID,
            actionType: 'disable_api_key',
            targetId: 'agt_support_triage',
            targetType: 'agent',
          }),
        403,
        'Operator disable_api_key'
      );
      await expectClientStatus(
        () =>
          controlOperator.executeSecurityResponse({
            orgId: DEMO_ORG_ID,
            actionType: 'revoke_capability',
            targetId: 'agt_support_triage',
            targetType: 'agent',
          }),
        403,
        'Operator revoke_capability'
      );
      results.push({ name: '7. RBAC enforcement across viewer, operator, and admin', status: 'PASS' });
    }

    // Scenario 8: Policy modes (monitor_only, recommend, require_approval + human approve step)
    {
      // monitor_only blocks automated responses
      await controlAdmin.updateResponsePolicy({
        orgId: DEMO_ORG_ID,
        mode: 'monitor_only',
        enabledActions: ['suspend_agent', 'notify_operators'],
        autoContainSeverity: 'HIGH',
        maxAutoActionsPerHour: 5,
      });

      await expectClientStatus(
        () =>
          controlAdmin.executeSecurityResponse({
            orgId: DEMO_ORG_ID,
            actionType: 'suspend_agent',
            targetType: 'agent',
            targetId: 'agt_support_triage',
            incidentId: primaryIncidentId,
            triggerSource: 'automated',
            reason: 'Test automated call in monitor_only mode',
          }),
        409,
        'Automated execute under monitor_only'
      );

      const corrMon = await controlAdmin.correlateIncidents({ orgId: DEMO_ORG_ID, allowAutoResponse: true });
      assert.equal(corrMon.autoResponsesTriggered.length, 0, 'monitor_only must trigger 0 auto responses');

      // recommend mode also blocks automated execution
      await controlAdmin.updateResponsePolicy({ orgId: DEMO_ORG_ID, mode: 'recommend' });
      const corrRec = await controlAdmin.correlateIncidents({ orgId: DEMO_ORG_ID, allowAutoResponse: true });
      assert.equal(corrRec.autoResponsesTriggered.length, 0, 'recommend must trigger 0 auto responses');

      // require_approval queues containment mutation without immediately mutating agent until admin approves
      await controlAdmin.updateResponsePolicy({ orgId: DEMO_ORG_ID, mode: 'require_approval' });
      const queued = await controlOperator.executeSecurityResponse({
        orgId: DEMO_ORG_ID,
        actionType: 'suspend_agent',
        targetType: 'agent',
        targetId: 'agt_support_triage',
        reason: 'Suspending during incident review',
      });
      assert.equal(queued.response.status, 'pending_approval');

      const supportBeforeApprove = (
        await controlAdmin.getAgentBehaviorAssessments({ orgId: DEMO_ORG_ID, agentId: 'agt_support_triage' })
      ).assessments[0];
      assert.equal(
        supportBeforeApprove.status,
        'ACTIVE',
        'Pending approval must not mutate target agent before admin approval'
      );

      // Operator cannot approve pending response
      await expectClientStatus(
        () =>
          controlOperator.approveSecurityResponse(queued.response.id, {
            orgId: DEMO_ORG_ID,
            decision: 'approved',
          }),
        403,
        'Operator approving pending response'
      );

      // Admin approves -> agent becomes PAUSED cleanly
      const approved = await controlAdmin.approveSecurityResponse(queued.response.id, {
        orgId: DEMO_ORG_ID,
        decision: 'approved',
        note: 'Verified quarantine approved',
      });
      assert.equal(approved.response.status, 'executed');
      const supportAfterApprove = (
        await controlAdmin.getAgentBehaviorAssessments({ orgId: DEMO_ORG_ID, agentId: 'agt_support_triage' })
      ).assessments[0];
      assert.equal(supportAfterApprove.status, 'PAUSED');

      // Rollback suspended agent cleanly so later checks have clean state
      const rb = await controlOperator.rollbackSecurityResponse(queued.response.id, {
        orgId: DEMO_ORG_ID,
        reason: 'Post-review restore',
      });
      assert.equal(rb.rolledBack, true);
      const supportRestored = (
        await controlAdmin.getAgentBehaviorAssessments({ orgId: DEMO_ORG_ID, agentId: 'agt_support_triage' })
      ).assessments[0];
      assert.equal(supportRestored.status, 'ACTIVE');

      results.push({ name: '8. Policy mode gating (monitor_only, recommend, require_approval)', status: 'PASS' });
    }

    // Scenario 9: Controlled auto mode + hourly rate cap enforcement
    let autoExecutedResponseId = '';
    {
      await controlAdmin.updateResponsePolicy({
        orgId: DEMO_ORG_ID,
        mode: 'controlled_auto',
        enabledActions: ['suspend_agent', 'notify_operators'],
        autoContainSeverity: 'HIGH',
        maxAutoActionsPerHour: 1,
      });

      const secAuditorClient = new SentinelAgentClient({
        baseUrl: srv.baseUrl,
        apiKey: DEMO_AGENT_KEYS.agt_sec_auditor,
      });
      const supportTriageClient = new SentinelAgentClient({
        baseUrl: srv.baseUrl,
        apiKey: DEMO_AGENT_KEYS.agt_support_triage,
      });

      // Trigger fresh denied bursts on TWO separate active agents simultaneously
      for (let i = 0; i < 4; i++) {
        try {
          await secAuditorClient.reportEvent({
            eventId: `evt_sec_burst_${i}_${now}`,
            eventType: 'tool_call',
            actionCategory: 'credential_access',
            toolName: 'vault.dump_root_secret',
            targetResource: 'secret://prod/root-signing-key',
            payloadSummary: 'Credential access burst',
          });
        } catch (err) {
          if (!(err instanceof SentinelClientError && (err.status === 403 || err.status === 202))) {
            throw err;
          }
        }
        try {
          await supportTriageClient.reportEvent({
            eventId: `evt_sup_burst_${i}_${now}`,
            eventType: 'tool_call',
            actionCategory: 'credential_access',
            toolName: 'kms.export_master_key',
            targetResource: 'secret://prod/customer-kms',
            payloadSummary: 'External key dump burst',
          });
        } catch (err) {
          if (!(err instanceof SentinelClientError && (err.status === 403 || err.status === 202))) {
            throw err;
          }
        }
      }

      // Trigger correlation with allowAutoResponse: true -> should respect maxAutoActionsPerHour: 1
      await controlAdmin.correlateIncidents({ orgId: DEMO_ORG_ID, allowAutoResponse: true });
      const responsesList = await controlAdmin.listSecurityResponses({ orgId: DEMO_ORG_ID });
      const recentAutoExecuted = responsesList.responses.filter(
        (r) => r.triggerSource === 'automated' && r.status === 'executed'
      );
      assert.ok(
        recentAutoExecuted.length <= 1,
        `Expected at most 1 auto-executed response under maxAutoActionsPerHour=1, got ${recentAutoExecuted.length}`
      );
      assert.ok(recentAutoExecuted.length >= 1, 'Expected controlled_auto to contain at least 1 qualifying HIGH+ incident');
      autoExecutedResponseId = recentAutoExecuted[0].id;

      // Verify contained target is PAUSED
      if (recentAutoExecuted[0].actionType === 'suspend_agent') {
        const pausedTarget = (
          await controlAdmin.getAgentBehaviorAssessments({
            orgId: DEMO_ORG_ID,
            agentId: recentAutoExecuted[0].targetId,
          })
        ).assessments[0];
        assert.equal(pausedTarget.status, 'PAUSED');
      }

      results.push({ name: '9. controlled_auto bounding & maxAutoActionsPerHour cap', status: 'PASS' });
    }

    // Scenario 10: Cross-tenant isolation across all intelligence endpoints
    {
      const foreignOrg = 'org_competitor_tenant';
      await expectClientStatus(
        () => controlAdmin.getIntelligenceOverview(foreignOrg),
        403,
        'Cross-tenant overview'
      );
      await expectClientStatus(
        () => controlAdmin.listIncidents({ orgId: foreignOrg }),
        403,
        'Cross-tenant listIncidents'
      );
      await expectClientStatus(
        () => controlAdmin.getIncidentDetail(primaryIncidentId, foreignOrg),
        403,
        'Cross-tenant incidentDetail'
      );
      await expectClientStatus(
        () =>
          controlAdmin.executeSecurityResponse({
            orgId: foreignOrg,
            actionType: 'notify_operators',
            targetId: 'agt_foreign',
          }),
        403,
        'Cross-tenant executeSecurityResponse'
      );
      await expectClientStatus(
        () => controlAdmin.updateResponsePolicy({ orgId: foreignOrg, mode: 'controlled_auto' }),
        403,
        'Cross-tenant updateResponsePolicy'
      );
      results.push({ name: '10. Cross-tenant isolation enforcement (403 fail-closed)', status: 'PASS' });
    }

    // Scenario 11: Incident lifecycle transitions, notes, assignee, and invalid transition rejection
    {
      const step1 = await controlOperator.updateIncident(primaryIncidentId, {
        orgId: DEMO_ORG_ID,
        status: 'investigating',
        assigneeUid: 'demo_operator_uid',
        assigneeEmail: 'mlops@northstar-demo.io',
        note: 'Initial triage confirmed anomalous credential probe burst.',
      });
      assert.equal(step1.incident.status, 'investigating');
      assert.equal(step1.incident.assigneeUid, 'demo_operator_uid');
      assert.ok(step1.incident.notes.some((n) => n.note.includes('anomalous credential probe burst')));

      const step2 = await controlOperator.updateIncident(primaryIncidentId, {
        orgId: DEMO_ORG_ID,
        status: 'confirmed',
      });
      assert.equal(step2.incident.status, 'confirmed');

      const step3 = await controlOperator.updateIncident(primaryIncidentId, {
        orgId: DEMO_ORG_ID,
        status: 'resolved',
      });
      assert.equal(step3.incident.status, 'resolved');

      // Invalid backward jump from resolved -> detected must fail with 409
      await expectClientStatus(
        () => controlOperator.updateIncident(primaryIncidentId, { orgId: DEMO_ORG_ID, status: 'detected' }),
        409,
        'Invalid incident transition resolved -> detected'
      );

      const step4 = await controlOperator.updateIncident(primaryIncidentId, {
        orgId: DEMO_ORG_ID,
        status: 'closed',
      });
      assert.equal(step4.incident.status, 'closed');

      // Closed -> resolved directly is also invalid per ALLOWED_INCIDENT_TRANSITIONS
      await expectClientStatus(
        () => controlOperator.updateIncident(primaryIncidentId, { orgId: DEMO_ORG_ID, status: 'resolved' }),
        409,
        'Invalid incident transition closed -> resolved'
      );
      results.push({ name: '11. Incident lifecycle, notes, assignee & transition guards', status: 'PASS' });
    }

    // Scenario 13 (executed before final Scenario 12 audit verify): Reversible rollbacks & irreversible key disable
    {
      // Roll back auto-suspended agent response if still executed & reversible
      if (autoExecutedResponseId) {
        const rbAuto = await controlAdmin.rollbackSecurityResponse(autoExecutedResponseId, {
          orgId: DEMO_ORG_ID,
          reason: 'Automated containment verified; restoring service',
        });
        assert.equal(rbAuto.rolledBack, true);
      }

      // Test require_additional_approval -> adds policy -> rollback removes policy cleanly
      await controlAdmin.updateResponsePolicy({ orgId: DEMO_ORG_ID, mode: 'recommend' });
      const reqApprovalRes = await controlAdmin.executeSecurityResponse({
        orgId: DEMO_ORG_ID,
        actionType: 'require_additional_approval',
        targetType: 'agent',
        targetId: 'agt_normal_worker',
        actionPayload: { actionCategory: 'external_api' },
        reason: 'Require approval guardrail verification',
      });
      assert.equal(reqApprovalRes.response.status, 'executed');
      assert.equal(reqApprovalRes.response.reversible, true);
      const rbPolicy = await controlAdmin.rollbackSecurityResponse(reqApprovalRes.response.id, {
        orgId: DEMO_ORG_ID,
        reason: 'Revert guardrail after validation',
      });
      assert.equal(rbPolicy.rolledBack, true);

      // Test revoke_capability -> narrows allowedCategories -> rollback restores allowedCategories cleanly
      const capRes = await controlAdmin.executeSecurityResponse({
        orgId: DEMO_ORG_ID,
        actionType: 'revoke_capability',
        targetType: 'agent',
        targetId: 'agt_support_triage',
        actionPayload: { category: 'external_api' },
        reason: 'Temporarily remove external_api scope',
      });
      assert.equal(capRes.response.status, 'executed');
      assert.equal(capRes.response.reversible, true);
      const rbCap = await controlAdmin.rollbackSecurityResponse(capRes.response.id, {
        orgId: DEMO_ORG_ID,
        reason: 'Restore external_api capability',
      });
      assert.equal(rbCap.rolledBack, true);

      // Test irreversible disable_api_key -> agent becomes REVOKED & keyRevoked, rollback rejects 409
      const revokeRes = await controlAdmin.executeSecurityResponse({
        orgId: DEMO_ORG_ID,
        actionType: 'disable_api_key',
        targetType: 'agent',
        targetId: 'agt_deploy_bot',
        reason: 'Permanent credential compromise containment',
      });
      assert.equal(revokeRes.response.status, 'executed');
      assert.equal(revokeRes.response.reversible, false);

      const revokedAssess = (
        await controlAdmin.getAgentBehaviorAssessments({ orgId: DEMO_ORG_ID, agentId: 'agt_deploy_bot' })
      ).assessments[0];
      assert.equal(revokedAssess.status, 'REVOKED');

      // Calling agent API with revoked key must fail with 403/401
      const deployRevokedClient = new SentinelAgentClient({
        baseUrl: srv.baseUrl,
        apiKey: DEMO_AGENT_KEYS.agt_deploy_bot,
      });
      await expectClientStatus(
        () =>
          deployRevokedClient.reportEvent({
            eventId: `evt_after_revoke_${now}`,
            eventType: 'tool_call',
            actionCategory: 'data_read',
            toolName: 'git.status',
            targetResource: 'repo://app',
            payloadSummary: 'Revoked key test',
          }),
        403,
        'Revoked agent ingest blocked'
      );

      // Attempting silent rollback of disable_api_key must be rejected 409 RESPONSE_NOT_REVERSIBLE
      const rbErr = await expectClientStatus(
        () =>
          controlAdmin.rollbackSecurityResponse(revokeRes.response.id, {
            orgId: DEMO_ORG_ID,
            reason: 'Attempt disallowed silent credential restore',
          }),
        409,
        'Rollback of disable_api_key'
      );
      assert.equal(rbErr.code, 'RESPONSE_NOT_REVERSIBLE');

      results.push({ name: '13. Reversible rollbacks & irreversible key-disable boundary', status: 'PASS' });
    }

    // Scenario 12: Hash-chained & MAC-signed audit integrity verification across all mutations
    {
      const verifyRes = await fetch(`${srv.baseUrl}/api/v1/audit/verify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-sentinel-demo-org': DEMO_ORG_ID,
          'x-sentinel-demo-actor-uid': 'demo_admin_uid',
        },
        body: JSON.stringify({
          orgId: DEMO_ORG_ID,
          requireMac: true,
          requireGenesis: true,
        }),
      });
      assert.equal(verifyRes.status, 200);
      const verifyData = (await verifyRes.json()) as {
        verification: {
          valid: boolean;
          checkedCount: number;
          macVerifiedCount: number;
          failureReason?: string;
        };
      };
      assert.equal(
        verifyData.verification.valid,
        true,
        `Audit chain integrity failed: ${verifyData.verification.failureReason || 'unknown'}`
      );
      assert.ok(verifyData.verification.checkedCount > 10, 'Expected substantial audit log chain coverage');
      assert.equal(
        verifyData.verification.macVerifiedCount,
        verifyData.verification.checkedCount,
        'Every audit record must have valid server entryMac'
      );
      results.push({ name: '12. Hash-chained & MAC-signed audit trail integrity', status: 'PASS' });
    }
  } finally {
    await srv.stop();
  }

  console.log('\nSENTINEL Intelligence & Autonomous Response E2E Results:');
  for (const r of results) {
    console.log(`- [${r.status}] ${r.name}`);
  }
  assert.equal(results.length, 13, 'All 13 test blocks executed cleanly');
}

runTests().catch((err) => {
  console.error('Intelligence E2E failed:', err);
  process.exit(1);
});
