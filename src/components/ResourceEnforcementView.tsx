import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Ban,
  Cpu,
  KeyRound,
  Layers,
  Lock,
  Play,
  RefreshCw,
  RotateCw,
  Server,
  ShieldCheck,
} from 'lucide-react';
import type { NavSectionId } from '../lib/navigation';
import {
  useSentinel,
  type CapabilityJwksSnapshot,
  type InfrastructureStatusSnapshot,
  type LiveEnforcementVerificationReport,
  type RevokedCapabilityEntry,
  type SanitizedServiceIdentity,
  type SoepManifestSnapshot,
} from '../lib/sentinelStore';
import {
  ConfirmActionDialog,
  CopyableCode,
  EmptyState,
  InlineNotice,
  MetricTile,
  PageHeader,
  SNT_BTN_CRITICAL,
  SNT_BTN_PRIMARY,
  SNT_BTN_SECONDARY,
  SNT_INPUT_CLASS,
  SNT_SELECT_CLASS,
  SurfacePanel,
} from './SentinelPrimitives';

export function ResourceEnforcementView({
  onNavigate,
}: {
  onNavigate: (target: NavSectionId, subTab?: string, agentId?: string) => void;
}) {
  const {
    mode,
    serverDemoAuthEnabled,
    workspace,
    userRole,
    agentPlaintextKeys,
    fetchSoepManifest,
    fetchCapabilityJwks,
    rotateCapabilitySigningKey,
    revokeCapabilitySigningKey,
    listServiceIdentities,
    createServiceIdentity,
    rotateServiceIdentityKey,
    revokeServiceIdentity,
    runLiveEnforcementVerification,
    refreshInfrastructureStatus,
    refreshRevocations,
    revokeCapabilityToken,
  } = useSentinel();

  const [manifest, setManifest] = useState<SoepManifestSnapshot | null>(null);
  const [jwks, setJwks] = useState<CapabilityJwksSnapshot | null>(null);
  const [services, setServices] = useState<SanitizedServiceIdentity[]>([]);
  const [infraStatus, setInfraStatus] = useState<InfrastructureStatusSnapshot | null>(null);
  const [revocations, setRevocations] = useState<RevokedCapabilityEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [rotatingKey, setRotatingKey] = useState(false);
  const [pendingRevokeKid, setPendingRevokeKid] = useState<string | null>(null);
  const [revokingKid, setRevokingKid] = useState<string | null>(null);

  const [revokeJtiInput, setRevokeJtiInput] = useState('');
  const [revokeJtiReason, setRevokeJtiReason] = useState('operator_capability_revoked');
  const [pendingRevokeJti, setPendingRevokeJti] = useState<{ jti: string; reason: string } | null>(
    null
  );
  const [revokingJti, setRevokingJti] = useState(false);

  // Create Service Identity Form
  const [svcName, setSvcName] = useState('');
  const [svcAudiences, setSvcAudiences] = useState('treasury-ledger-service, postgres-analytics');
  const [svcDesc, setSvcDesc] = useState('');
  const [creatingSvc, setCreatingSvc] = useState(false);
  const [issuedSvcSecret, setIssuedSvcSecret] = useState<{
    name: string;
    serviceId: string;
    plaintextKey: string;
    audiences: string[];
  } | null>(null);
  const [busyServiceId, setBusyServiceId] = useState<string | null>(null);
  const [pendingRevokeService, setPendingRevokeService] = useState<SanitizedServiceIdentity | null>(
    null
  );

  // Live End-to-End Protected Resource Enforcement Verifier
  const eligibleAgents =
    workspace?.agents.filter(
      (a) => a.status === 'ACTIVE' && !a.keyRevoked && Boolean(agentPlaintextKeys[a.id])
    ) ?? [];
  const defaultAgentId =
    eligibleAgents.find((a) => a.id === 'agt_support_triage')?.id ||
    eligibleAgents[0]?.id ||
    workspace?.agents[0]?.id ||
    '';

  const [probeAgentId, setProbeAgentId] = useState('');
  const [probeAudience, setProbeAudience] = useState('sentinel-protected-resource');
  const [probeServiceKey, setProbeServiceKey] = useState('');
  const [probeTool, setProbeTool] = useState('tickets.audit_snapshot');
  const [probeResource, setProbeResource] = useState('tickets/soep-probe-01');
  const [runningProbe, setRunningProbe] = useState(false);
  const [probeReport, setProbeReport] = useState<LiveEnforcementVerificationReport | null>(null);

  const effectiveAgentId = probeAgentId || defaultAgentId;
  const isAdmin = userRole === 'admin';
  const canOperate = userRole === 'admin' || userRole === 'operator';

  const demoAuthBlocked = mode === 'demo' && serverDemoAuthEnabled === false;

  const loadAll = useCallback(async () => {
    setLoading(true);
    setErrorBanner(null);
    try {
      const [mRes, jRes] = await Promise.allSettled([
        fetchSoepManifest(),
        fetchCapabilityJwks(true),
      ]);
      if (mRes.status === 'fulfilled') setManifest(mRes.value);
      if (jRes.status === 'fulfilled') setJwks(jRes.value);

      if (mode === 'demo' && serverDemoAuthEnabled !== true) {
        setServices([]);
        setInfraStatus(null);
        setRevocations([]);
        return;
      }

      const [sRes, infraRes, revsRes] = await Promise.allSettled([
        listServiceIdentities(),
        refreshInfrastructureStatus(),
        refreshRevocations(),
      ]);
      if (sRes.status === 'fulfilled') setServices(sRes.value);
      if (infraRes.status === 'fulfilled') setInfraStatus(infraRes.value);
      if (revsRes.status === 'fulfilled') setRevocations(revsRes.value);
      if (sRes.status === 'rejected') {
        setErrorBanner(
          sRes.reason instanceof Error
            ? sRes.reason.message
            : 'Unable to query authenticated service identities.'
        );
      }
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : 'Unable to query SOEP control-plane state.'
      );
    } finally {
      setLoading(false);
    }
  }, [
    mode,
    serverDemoAuthEnabled,
    fetchSoepManifest,
    fetchCapabilityJwks,
    listServiceIdentities,
    refreshInfrastructureStatus,
    refreshRevocations,
  ]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  if (!workspace) return null;

  const handleRevokeJtiRequest = (e: FormEvent) => {
    e.preventDefault();
    const targetJti = revokeJtiInput.trim();
    if (!targetJti) {
      setErrorBanner('Enter a capability JTI (e.g. cap_...) to revoke.');
      return;
    }
    setErrorBanner(null);
    setPendingRevokeJti({
      jti: targetJti,
      reason: revokeJtiReason.trim() || 'operator_capability_revoked',
    });
  };

  const confirmRevokeJti = async () => {
    if (!pendingRevokeJti) return;
    setRevokingJti(true);
    setErrorBanner(null);
    setStatusMessage(null);
    try {
      const res = await revokeCapabilityToken(pendingRevokeJti.jti, pendingRevokeJti.reason);
      setStatusMessage(
        res.alreadyRevoked
          ? `Capability ${pendingRevokeJti.jti} was already revoked.`
          : `Revoked capability ${pendingRevokeJti.jti}. Downstream PEP verification will reject it with 401 CAPABILITY_REVOKED.`
      );
      setRevokeJtiInput('');
      setPendingRevokeJti(null);
      await loadAll();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Capability JTI revocation failed.');
    } finally {
      setRevokingJti(false);
    }
  };

  const handleRotateSigningKey = async () => {
    setRotatingKey(true);
    setErrorBanner(null);
    setStatusMessage(null);
    try {
      const res = await rotateCapabilitySigningKey('operator_initiated_rotation');
      setStatusMessage(
        `Rotated Ed25519 capability signing key: ${res.previousKid} -> ${res.activeKid} (previous key held in verify_only).`
      );
      await loadAll();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Signing key rotation failed.');
    } finally {
      setRotatingKey(false);
    }
  };

  const confirmRevokeKidAction = async () => {
    if (!pendingRevokeKid) return;
    const kid = pendingRevokeKid;
    setRevokingKid(kid);
    setErrorBanner(null);
    setStatusMessage(null);
    try {
      const res = await revokeCapabilitySigningKey(kid, 'operator_revoked_kid');
      setPendingRevokeKid(null);
      setStatusMessage(
        `Revoked Ed25519 key ${res.revokedKid}. Active signing key is now ${res.activeKid}.`
      );
      await loadAll();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Key revocation failed.');
    } finally {
      setRevokingKid(null);
    }
  };

  const handleCreateServiceIdentity = async (e: FormEvent) => {
    e.preventDefault();
    const audiences = svcAudiences
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!svcName.trim() || audiences.length === 0) {
      setErrorBanner('Service name and at least one comma-separated audience are required.');
      return;
    }
    setCreatingSvc(true);
    setErrorBanner(null);
    setStatusMessage(null);
    try {
      const created = await createServiceIdentity({
        name: svcName.trim(),
        allowedAudiences: audiences,
        description: svcDesc.trim(),
      });
      setIssuedSvcSecret({
        name: created.serviceIdentity.name,
        serviceId: created.serviceIdentity.id,
        plaintextKey: created.plaintextServiceKey,
        audiences: created.serviceIdentity.allowedAudiences,
      });
      setProbeAudience(created.serviceIdentity.allowedAudiences[0] || 'sentinel-protected-resource');
      setProbeServiceKey(created.plaintextServiceKey);
      setSvcName('');
      setSvcDesc('');
      setStatusMessage(
        `Provisioned service identity ${created.serviceIdentity.id}. Store the one-time snt_srv_* secret immediately.`
      );
      await loadAll();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Service identity creation failed.');
    } finally {
      setCreatingSvc(false);
    }
  };

  const handleRotateServiceKey = async (svc: SanitizedServiceIdentity) => {
    setBusyServiceId(svc.id);
    setErrorBanner(null);
    try {
      const rotated = await rotateServiceIdentityKey(svc.id);
      setIssuedSvcSecret({
        name: rotated.serviceIdentity.name,
        serviceId: rotated.serviceIdentity.id,
        plaintextKey: rotated.plaintextServiceKey,
        audiences: rotated.serviceIdentity.allowedAudiences,
      });
      setProbeServiceKey(rotated.plaintextServiceKey);
      setStatusMessage(
        `Rotated service credential for "${svc.name}". Previous credential immediately invalidated.`
      );
      await loadAll();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Service credential rotation failed.');
    } finally {
      setBusyServiceId(null);
    }
  };

  const confirmRevokeServiceAction = async () => {
    if (!pendingRevokeService) return;
    const svc = pendingRevokeService;
    setBusyServiceId(svc.id);
    setErrorBanner(null);
    try {
      await revokeServiceIdentity(svc.id);
      setPendingRevokeService(null);
      setStatusMessage(
        `Revoked service identity "${svc.name}" (${svc.id}). Downstream calls will fail 401.`
      );
      await loadAll();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Service revocation failed.');
    } finally {
      setBusyServiceId(null);
    }
  };

  const handleRunLiveProbe = async (e: FormEvent) => {
    e.preventDefault();
    if (!effectiveAgentId) return;
    setRunningProbe(true);
    setErrorBanner(null);
    try {
      const report = await runLiveEnforcementVerification({
        agentId: effectiveAgentId,
        audience: probeAudience,
        serviceKey: probeServiceKey.trim() || undefined,
        toolName: probeTool,
        targetResource: probeResource,
      });
      setProbeReport(report);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Live enforcement probe failed.');
    } finally {
      setRunningProbe(false);
    }
  };

  const activeServicesCount = services.filter((s) => s.status === 'ACTIVE' && !s.keyRevoked).length;
  const activeKeyCount = jwks?.keys.filter((k) => k.status === 'active').length ?? 0;
  const verifyOnlyCount = jwks?.keys.filter((k) => k.status === 'verify_only').length ?? 0;
  const distributedSafe = manifest?.replayProtection.distributedSafeAcrossNodes ?? false;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Execution Control · SOEP-1.0"
        title="Resource Enforcement & Cryptographic Trust"
        description="Manage Ed25519 JWKS signing keys, audience-bound downstream PEP service identities, and run live single-use capability verification probes."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={loadAll}
              disabled={loading}
              className={SNT_BTN_SECONDARY}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh Trust State</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('execution-history')}
              className={SNT_BTN_SECONDARY}
            >
              <span>Protected Executions</span>
            </button>
          </div>
        }
      />

      {demoAuthBlocked && (
        <InlineNotice tone="info" title="Demo Sandbox — Read-Only Discovery Mode">
          Backend demo authentication is disabled on this server (<code>SENTINEL_ALLOW_DEMO_AUTH=false</code>). Public SOEP-1.0 protocol discovery and Ed25519 JWKS verification keys are live; protected service-identity mutations and gateway execution probes require authenticated Google Sign-In or running locally with <code>SENTINEL_ALLOW_DEMO_AUTH=true</code>.
        </InlineNotice>
      )}

      {errorBanner && (
        <InlineNotice tone="error" onDismiss={() => setErrorBanner(null)}>
          {errorBanner}
        </InlineNotice>
      )}

      {statusMessage && (
        <InlineNotice tone="success" onDismiss={() => setStatusMessage(null)}>
          {statusMessage}
        </InlineNotice>
      )}

      {/* Key Metrics */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricTile
          label="Enforcement Protocol"
          value={manifest?.version || 'SOEP-1.0'}
          hint={
            manifest
              ? `${manifest.cryptography.signingAlgorithm} · ${manifest.cryptography.tokenType}`
              : 'Loading manifest'
          }
          tone="default"
        />
        <MetricTile
          label="Active Signing Key"
          value={jwks?.activeKid ? jwks.activeKid.slice(0, 16) : '—'}
          hint={`${activeKeyCount} active · ${verifyOnlyCount} verify-only`}
          tone="default"
        />
        <MetricTile
          label="PEP Service Identities"
          value={activeServicesCount}
          hint={`${services.length} total registered verifiers`}
          tone="default"
        />
        <MetricTile
          label="Replay Claim Store"
          value={distributedSafe ? 'DISTRIBUTED' : 'SINGLE-HOST ATOMIC'}
          hint={manifest?.replayProtection.backend || 'atomic_file_claim_v1'}
          tone={distributedSafe ? 'nominal' : 'warning'}
        />
      </section>

      {/* Ed25519 JWKS & Signing Key Lifecycle */}
      <SurfacePanel
        title="Ed25519 Signing Key Ring & Public JWKS"
        description={`Issuer: ${jwks?.issuer || 'sentinel-control-plane'} · Discovery: /.well-known/sentinel-enforcement-protocol.json · /.well-known/sentinel-jwks.json`}
        headerRight={
          isAdmin ? (
            <button
              type="button"
              disabled={rotatingKey}
              onClick={handleRotateSigningKey}
              className={`${SNT_BTN_PRIMARY} !py-1.5`}
            >
              <RotateCw className={`w-3.5 h-3.5 ${rotatingKey ? 'animate-spin' : ''}`} />
              <span>{rotatingKey ? 'Rotating...' : 'Rotate Ed25519 Key'}</span>
            </button>
          ) : undefined
        }
        padded={false}
      >
        {!jwks || jwks.keys.length === 0 ? (
          <EmptyState
            title="No public keys loaded"
            description="Refresh trust state to inspect the active Ed25519 JWKS ring."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[var(--snt-border)] text-[11px] text-[var(--snt-text-muted)] bg-[var(--snt-bg-table-head)]">
                  <th className="py-2.5 px-4 font-medium">Key ID (kid)</th>
                  <th className="py-2.5 px-4 font-medium">Algorithm</th>
                  <th className="py-2.5 px-4 font-medium">Status</th>
                  <th className="py-2.5 px-4 font-medium">Public JWK (x)</th>
                  <th className="py-2.5 px-4 font-medium">Created</th>
                  <th className="py-2.5 px-4 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--snt-border)]">
                {jwks.keys.map((k) => {
                  const statusColor =
                    k.status === 'active'
                      ? 'text-[var(--snt-ok-text)]'
                      : k.status === 'verify_only'
                        ? 'text-[var(--snt-text-primary)]'
                        : 'text-[var(--snt-crit-text)]';
                  return (
                    <tr
                      key={k.kid}
                      className="hover:bg-[var(--snt-bg-hover)] transition-colors"
                    >
                      <td className="py-2.5 px-4 font-mono text-[var(--snt-text-primary)] whitespace-nowrap">
                        <CopyableCode value={k.kid} label={`Copy key ID ${k.kid}`} />
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[var(--snt-text-secondary)] whitespace-nowrap">
                        {k.alg} ({k.crv})
                      </td>
                      <td className={`py-2.5 px-4 font-mono uppercase whitespace-nowrap ${statusColor}`}>
                        {k.status}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[11px] text-[var(--snt-text-muted)] max-w-[240px] truncate">
                        {k.x}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[11px] text-[var(--snt-text-muted)] whitespace-nowrap tabular-nums">
                        {new Date(k.createdAtMs).toISOString().replace('T', ' ').slice(0, 19)}
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        {isAdmin && k.status !== 'revoked' ? (
                          <button
                            type="button"
                            disabled={revokingKid === k.kid}
                            onClick={() => setPendingRevokeKid(k.kid)}
                            className={`${SNT_BTN_CRITICAL} !px-2.5 !py-1 text-[11px]`}
                          >
                            Revoke Key
                          </button>
                        ) : (
                          <span className="font-mono text-[11px] text-[var(--snt-text-muted)]">
                            {k.status === 'revoked' ? 'Revoked' : 'Read-only'}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </SurfacePanel>

      {/* Downstream PEP Service Identities & Live E2E Probe */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-7 space-y-6">
          <SurfacePanel
            title={`Protected Service Identities (${services.length})`}
            description="Downstream resource PEPs authenticate with audience-scoped snt_srv_* credentials instead of reusing agent keys."
            headerRight={
              <Server className="w-4 h-4 text-[var(--snt-text-muted)]" aria-hidden="true" />
            }
          >
            <div className="space-y-4">
              {issuedSvcSecret && (
                <InlineNotice
                  tone="info"
                  title={`One-Time Service Identity Credential — ${issuedSvcSecret.name}`}
                  onDismiss={() => setIssuedSvcSecret(null)}
                >
                  <div className="space-y-1.5 pt-1">
                    <div className="bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-sm px-2.5 py-1.5">
                      <CopyableCode
                        value={issuedSvcSecret.plaintextKey}
                        label="Copy service identity secret"
                      />
                    </div>
                    <p className="text-[11px] text-[var(--snt-text-muted)]">
                      Allowed Audiences:{' '}
                      <span className="font-mono text-[var(--snt-text-primary)]">
                        {issuedSvcSecret.audiences.join(', ')}
                      </span>{' '}
                      · Loaded into the Live Verifier panel for immediate testing.
                    </p>
                  </div>
                </InlineNotice>
              )}

              {isAdmin && (
                <form
                  onSubmit={handleCreateServiceIdentity}
                  className="grid grid-cols-1 sm:grid-cols-12 gap-3 text-xs"
                >
                  <div className="sm:col-span-4">
                    <label
                      htmlFor="svc-name"
                      className="block text-[var(--snt-text-secondary)] mb-1"
                    >
                      Service Name
                    </label>
                    <input
                      id="svc-name"
                      type="text"
                      required
                      value={svcName}
                      onChange={(e) => setSvcName(e.target.value)}
                      placeholder="Treasury Settlement PEP"
                      className={SNT_INPUT_CLASS}
                    />
                  </div>
                  <div className="sm:col-span-5">
                    <label
                      htmlFor="svc-audiences"
                      className="block text-[var(--snt-text-secondary)] mb-1"
                    >
                      Allowed Audiences (comma-separated)
                    </label>
                    <input
                      id="svc-audiences"
                      type="text"
                      required
                      value={svcAudiences}
                      onChange={(e) => setSvcAudiences(e.target.value)}
                      className={`${SNT_INPUT_CLASS} font-mono`}
                    />
                  </div>
                  <div className="sm:col-span-3 flex items-end">
                    <button
                      type="submit"
                      disabled={creatingSvc}
                      className={`${SNT_BTN_PRIMARY} w-full`}
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                      <span>{creatingSvc ? 'Issuing...' : 'Create Service Key'}</span>
                    </button>
                  </div>
                </form>
              )}

              {services.length === 0 ? (
                <EmptyState
                  title="No PEP service identities provisioned"
                  description="Create an audience-bound snt_srv_* identity to isolate downstream resource verification."
                />
              ) : (
                <div className="divide-y divide-[var(--snt-border)] border border-[var(--snt-border)] rounded-md overflow-hidden">
                  {services.map((svc) => (
                    <div
                      key={svc.id}
                      className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs bg-[var(--snt-bg-inset)]"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-medium text-[var(--snt-text-primary)]">
                            {svc.name}
                          </span>
                          <span
                            className={`font-mono text-[11px] uppercase ${
                              svc.status === 'ACTIVE'
                                ? 'text-[var(--snt-ok-text)]'
                                : 'text-[var(--snt-crit-text)]'
                            }`}
                          >
                            {svc.status}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-[var(--snt-text-muted)]">
                          <CopyableCode value={svc.id} label={`Copy service ID ${svc.id}`} />
                          <span>
                            · prefix={svc.keyPrefix}… · audiences=[{svc.allowedAudiences.join(', ')}]
                          </span>
                        </div>
                      </div>
                      {isAdmin && svc.status !== 'REVOKED' && (
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={busyServiceId === svc.id}
                            onClick={() => handleRotateServiceKey(svc)}
                            className={`${SNT_BTN_SECONDARY} !px-2.5 !py-1 text-[11px]`}
                          >
                            Rotate Key
                          </button>
                          <button
                            type="button"
                            disabled={busyServiceId === svc.id}
                            onClick={() => setPendingRevokeService(svc)}
                            className={`${SNT_BTN_CRITICAL} !px-2.5 !py-1 text-[11px]`}
                          >
                            Revoke
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </SurfacePanel>
        </div>

        {/* Live End-to-End Protected Resource Verification Runner */}
        <div className="xl:col-span-5">
          <SurfacePanel
            title="Live SOEP Enforcement Verifier"
            description="Executes a real protected gateway lifecycle against /api/v1/gateway/*, tests argument tampering (403), single-use JTI claim (200), and replay rejection (409)."
            headerRight={
              <Lock className="w-4 h-4 text-[var(--snt-text-muted)]" aria-hidden="true" />
            }
          >
            <form onSubmit={handleRunLiveProbe} className="space-y-3 text-xs">
              <div>
                <label
                  htmlFor="probe-agent"
                  className="block text-[var(--snt-text-secondary)] mb-1"
                >
                  Authorized Agent (Session Plaintext Key)
                </label>
                <select
                  id="probe-agent"
                  value={effectiveAgentId}
                  onChange={(e) => setProbeAgentId(e.target.value)}
                  className={`${SNT_SELECT_CLASS} w-full`}
                >
                  {workspace.agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.status}
                      {agentPlaintextKeys[a.id] ? '' : ' · no session key'})
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="probe-audience"
                    className="block text-[var(--snt-text-secondary)] mb-1"
                  >
                    Target Audience (aud)
                  </label>
                  <input
                    id="probe-audience"
                    type="text"
                    required
                    value={probeAudience}
                    onChange={(e) => setProbeAudience(e.target.value)}
                    className={`${SNT_INPUT_CLASS} font-mono`}
                  />
                </div>
                <div>
                  <label
                    htmlFor="probe-tool"
                    className="block text-[var(--snt-text-secondary)] mb-1"
                  >
                    Tool Name
                  </label>
                  <input
                    id="probe-tool"
                    type="text"
                    required
                    value={probeTool}
                    onChange={(e) => setProbeTool(e.target.value)}
                    className={`${SNT_INPUT_CLASS} font-mono`}
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="probe-resource"
                  className="block text-[var(--snt-text-secondary)] mb-1"
                >
                  Target Resource
                </label>
                <input
                  id="probe-resource"
                  type="text"
                  required
                  value={probeResource}
                  onChange={(e) => setProbeResource(e.target.value)}
                  className={`${SNT_INPUT_CLASS} font-mono`}
                />
              </div>

              <div>
                <label
                  htmlFor="probe-svckey"
                  className="block text-[var(--snt-text-secondary)] mb-1"
                >
                  Optional Service Identity Secret (snt_srv_*)
                </label>
                <input
                  id="probe-svckey"
                  type="text"
                  value={probeServiceKey}
                  onChange={(e) => setProbeServiceKey(e.target.value)}
                  placeholder="Uses agent key if empty; paste snt_srv_* to enforce audience lock"
                  className={`${SNT_INPUT_CLASS} font-mono`}
                />
              </div>

              <button
                type="submit"
                disabled={runningProbe || !effectiveAgentId}
                className={`${SNT_BTN_PRIMARY} w-full`}
              >
                <Play className="w-3.5 h-3.5" />
                <span>
                  {runningProbe ? 'Executing Real SOEP Probe...' : 'Run Live Enforcement Probe'}
                </span>
              </button>
            </form>

            {probeReport && (
              <div className="mt-4 pt-4 border-t border-[var(--snt-border)] space-y-3 text-xs">
                <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                  <span className="text-[var(--snt-text-muted)]">
                    exec={probeReport.executionId || 'blocked'} · kid=
                    {probeReport.kid?.slice(0, 14) || '—'}
                  </span>
                  <span
                    className={
                      probeReport.replayBlocked && probeReport.tamperBlocked
                        ? 'text-[var(--snt-ok-text)]'
                        : 'text-[var(--snt-warn-text)]'
                    }
                  >
                    {probeReport.replayBlocked && probeReport.tamperBlocked
                      ? 'ALL CHECKS PASSED'
                      : 'PARTIAL / DENIED'}
                  </span>
                </div>

                <div className="divide-y divide-[var(--snt-border)] border border-[var(--snt-border)] rounded-md bg-[var(--snt-bg-inset)]">
                  {probeReport.steps.map((s) => (
                    <div
                      key={s.step}
                      className="px-3 py-2 flex items-start justify-between gap-2"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <p className="font-medium text-[var(--snt-text-primary)]">{s.step}</p>
                        <p className="font-mono text-[10px] text-[var(--snt-text-secondary)] break-all">
                          {s.detail}
                        </p>
                      </div>
                      <span
                        className={`font-mono text-[11px] shrink-0 tabular-nums ${
                          s.passed ? 'text-[var(--snt-ok-text)]' : 'text-[var(--snt-crit-text)]'
                        }`}
                      >
                        HTTP {s.httpStatus}
                      </span>
                    </div>
                  ))}
                </div>

                {probeReport.evidenceSummary && (
                  <p className="font-mono text-[10px] text-[var(--snt-text-muted)] break-all">
                    Evidence hash={probeReport.evidenceSummary.auditEntryHash?.slice(0, 24)}… ·
                    claim={probeReport.evidenceSummary.capabilityConsumptionResult} · chainValid=
                    {String(probeReport.evidenceSummary.chainValid)}
                  </p>
                )}
              </div>
            )}
          </SurfacePanel>
        </div>
      </div>

      {/* 5 Domain PEP Adapter Contracts & Architectural Honesty */}
      <SurfacePanel
        title="Reusable Protected Resource PEP Adapters (src/sdk/enforcementAdapters.ts)"
        description="Domain-specific Policy Enforcement Point guards bind exact operational arguments into Ed25519 operationParamsDigest before mutation."
        headerRight={
          <ShieldCheck className="w-4 h-4 text-[var(--snt-ok-text)]" aria-hidden="true" />
        }
        padded={false}
      >
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-[var(--snt-border)] text-[11px] text-[var(--snt-text-muted)] bg-[var(--snt-bg-table-head)]">
                <th className="py-2.5 px-4 font-medium">Adapter Domain</th>
                <th className="py-2.5 px-4 font-medium">SDK Export</th>
                <th className="py-2.5 px-4 font-medium">Cryptographically Bound Parameters</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--snt-border)]">
              {(manifest?.enforcementAdapters ?? []).map((adp) => (
                <tr key={adp.id} className="hover:bg-[var(--snt-bg-hover)] transition-colors">
                  <td className="py-2.5 px-4 font-medium text-[var(--snt-text-primary)] whitespace-nowrap">
                    {adp.label}
                  </td>
                  <td className="py-2.5 px-4 font-mono text-[var(--snt-text-primary)] whitespace-nowrap">
                    {adp.sdkExport}
                  </td>
                  <td className="py-2.5 px-4 font-mono text-[11px] text-[var(--snt-text-secondary)]">
                    {adp.boundFields.join(', ')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="p-4 border-t border-[var(--snt-border)] bg-[var(--snt-bg-table-head)]">
          <InlineNotice tone="warning" title="Architectural Enforcement Boundaries">
            <ul className="space-y-1 text-[11px]">
              {(manifest?.explicitLimitations ?? [
                'Out-of-band direct network/filesystem/DB access that bypasses the protected resource PEP is outside SENTINEL control unless network IAM/VPC rules block non-PEP callers.',
                'Single-host file-backed JTI claim locks enforce atomicity on one host; multi-region replicas require a shared transactional database or Redis Lua backend.',
              ]).map((lim, idx) => (
                <li key={idx}>• {lim}</li>
              ))}
            </ul>
          </InlineNotice>
        </div>
      </SurfacePanel>

      {/* Cryptographic Key Provider Readiness & Individual Capability JTI Revocations */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-6">
          <SurfacePanel
            title="Key Provider & Hardware Trust Readiness"
            description="Active capability signing provider, hardware attestation status, and fail-closed KMS/HSM boundaries."
            headerRight={
              <Cpu className="w-4 h-4 text-[var(--snt-text-muted)]" aria-hidden="true" />
            }
          >
            {infraStatus ? (
              <div className="space-y-4 text-xs">
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 bg-[var(--snt-bg-inset)] border border-[var(--snt-border)] rounded-md p-3.5">
                  <div>
                    <span className="text-[var(--snt-text-muted)] block">Provider Type</span>
                    <span className="font-mono text-[var(--snt-text-primary)] font-semibold">
                      {infraStatus.readiness.keyProvider.providerType}
                    </span>
                  </div>
                  <div>
                    <span className="text-[var(--snt-text-muted)] block">Hardware Backed</span>
                    <span
                      className={`font-mono font-semibold ${
                        infraStatus.readiness.keyProvider.hardwareBacked
                          ? 'text-[var(--snt-ok-text)]'
                          : 'text-[var(--snt-warn-text)]'
                      }`}
                    >
                      {infraStatus.readiness.keyProvider.hardwareBacked
                        ? 'YES (HSM/KMS)'
                        : 'NO (Software Key)'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[var(--snt-text-muted)] block">
                      Attestation Readiness
                    </span>
                    <span className="font-mono text-[var(--snt-text-secondary)]">
                      {infraStatus.readiness.keyProvider.attestationReadiness}
                    </span>
                  </div>
                  <div>
                    <span className="text-[var(--snt-text-muted)] block">Algorithm / Issuer</span>
                    <span className="font-mono text-[var(--snt-text-secondary)]">
                      {infraStatus.readiness.keyProvider.algorithm}
                    </span>
                  </div>
                  <div>
                    <span className="text-[var(--snt-text-muted)] block">Key Ring Counts</span>
                    <span className="font-mono text-[var(--snt-text-primary)] tabular-nums">
                      {infraStatus.readiness.keyProvider.activeKeyCount} active ·{' '}
                      {infraStatus.readiness.keyProvider.verifyOnlyKeyCount} verify ·{' '}
                      {infraStatus.readiness.keyProvider.revokedKeyCount} revoked
                    </span>
                  </div>
                  <div>
                    <span className="text-[var(--snt-text-muted)] block">Provider Health</span>
                    <span
                      className={`font-mono ${
                        infraStatus.health.keyProvider.ok
                          ? 'text-[var(--snt-ok-text)]'
                          : 'text-[var(--snt-crit-text)]'
                      }`}
                    >
                      {infraStatus.health.keyProvider.ok
                        ? 'HEALTHY'
                        : 'UNAVAILABLE (FAIL-CLOSED)'}
                    </span>
                  </div>
                </div>
                <p className="text-[11px] text-[var(--snt-text-secondary)] leading-relaxed">
                  {infraStatus.readiness.keyProvider.limitationNote}
                </p>
              </div>
            ) : (
              <EmptyState
                title="Infrastructure status unavailable"
                description="Refresh trust state to inspect CryptographicKeyProvider telemetry."
              />
            )}
          </SurfacePanel>
        </div>

        <div className="xl:col-span-6">
          <SurfacePanel
            title={`Individual Capability JTI Revocations (${revocations.length})`}
            description="Immediately invalidate any single active capability token by JTI or by cancelling an EXECUTING run."
            headerRight={
              <Ban className="w-4 h-4 text-[var(--snt-crit-text)]" aria-hidden="true" />
            }
          >
            <div className="space-y-4">
              {canOperate && (
                <form
                  onSubmit={handleRevokeJtiRequest}
                  className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 text-xs"
                >
                  <div className="sm:col-span-5">
                    <label
                      htmlFor="revoke-jti-input"
                      className="block text-[var(--snt-text-secondary)] mb-1"
                    >
                      Capability JTI
                    </label>
                    <input
                      id="revoke-jti-input"
                      type="text"
                      value={revokeJtiInput}
                      onChange={(e) => setRevokeJtiInput(e.target.value)}
                      placeholder="cap_..."
                      className={`${SNT_INPUT_CLASS} font-mono`}
                    />
                  </div>
                  <div className="sm:col-span-4">
                    <label
                      htmlFor="revoke-jti-reason"
                      className="block text-[var(--snt-text-secondary)] mb-1"
                    >
                      Revocation Reason
                    </label>
                    <input
                      id="revoke-jti-reason"
                      type="text"
                      value={revokeJtiReason}
                      onChange={(e) => setRevokeJtiReason(e.target.value)}
                      className={SNT_INPUT_CLASS}
                    />
                  </div>
                  <div className="sm:col-span-3 flex items-end">
                    <button
                      type="submit"
                      disabled={revokingJti}
                      className={`${SNT_BTN_CRITICAL} w-full`}
                    >
                      {revokingJti ? 'Revoking...' : 'Revoke JTI'}
                    </button>
                  </div>
                </form>
              )}

              {revocations.length === 0 ? (
                <EmptyState
                  title="No revoked capability JTIs recorded"
                  description="Revoked tokens (manual JTI revocations or cancelled EXECUTING runs) appear here immediately."
                />
              ) : (
                <div className="divide-y divide-[var(--snt-border)] border border-[var(--snt-border)] rounded-md max-h-60 overflow-y-auto bg-[var(--snt-bg-inset)]">
                  {revocations.map((rev) => (
                    <div
                      key={rev.jti}
                      className="px-3.5 py-2.5 flex items-start justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="text-[var(--snt-crit-text)]">
                          <CopyableCode value={rev.jti} label={`Copy revoked JTI ${rev.jti}`} />
                        </div>
                        <p className="text-[11px] text-[var(--snt-text-secondary)] truncate">
                          {rev.reason || 'Revoked'} · {rev.revokedBy || 'operator'}
                          {rev.execId ? ` · exec=${rev.execId}` : ''}
                        </p>
                      </div>
                      <span className="font-mono text-[10px] text-[var(--snt-text-muted)] whitespace-nowrap tabular-nums">
                        {new Date(rev.revokedAtMs).toISOString().replace('T', ' ').slice(0, 19)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </SurfacePanel>
        </div>
      </div>

      {/* Distributed Infrastructure Subsystems */}
      {infraStatus && (
        <SurfacePanel
          title="Distributed Infrastructure & Scale Readiness"
          description={`Deployment Scope: ${infraStatus.readiness.deploymentScope} · Audit Anchor: ${infraStatus.auditAnchorStatus.anchorType} (immutableWormBacked=${String(infraStatus.auditAnchorStatus.immutableWormBacked)})`}
          headerRight={
            <Layers className="w-4 h-4 text-[var(--snt-text-muted)]" aria-hidden="true" />
          }
          padded={false}
        >
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[var(--snt-border)] text-[11px] text-[var(--snt-text-muted)] bg-[var(--snt-bg-table-head)]">
                  <th className="py-2.5 px-4 font-medium">Subsystem</th>
                  <th className="py-2.5 px-4 font-medium">Active Adapter</th>
                  <th className="py-2.5 px-4 font-medium">Single-Node Safe</th>
                  <th className="py-2.5 px-4 font-medium">Multi-Node Safe</th>
                  <th className="py-2.5 px-4 font-medium">Boundary Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--snt-border)]">
                {infraStatus.readiness.subsystems.map((sub) => (
                  <tr
                    key={sub.subsystem}
                    className="hover:bg-[var(--snt-bg-hover)] transition-colors"
                  >
                    <td className="py-2.5 px-4 font-mono text-[var(--snt-text-primary)] whitespace-nowrap">
                      {sub.subsystem}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-[var(--snt-text-secondary)] whitespace-nowrap">
                      {sub.backend}
                    </td>
                    <td className="py-2.5 px-4 font-mono whitespace-nowrap">
                      <span
                        className={
                          sub.readyForSingleNode
                            ? 'text-[var(--snt-ok-text)]'
                            : 'text-[var(--snt-crit-text)]'
                        }
                      >
                        {sub.readyForSingleNode ? 'YES' : 'NO'}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 font-mono whitespace-nowrap">
                      <span
                        className={
                          sub.distributedSafeAcrossNodes
                            ? 'text-[var(--snt-ok-text)]'
                            : 'text-[var(--snt-warn-text)]'
                        }
                      >
                        {sub.distributedSafeAcrossNodes ? 'DISTRIBUTED' : 'LOCAL ONLY'}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-[11px] text-[var(--snt-text-secondary)]">
                      {sub.limitationNote}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {infraStatus.readiness.productionRequirementsForHorizontalScale.length > 0 && (
            <div className="px-4 py-3 border-t border-[var(--snt-border)] bg-[var(--snt-bg-table-head)] text-[11px] text-[var(--snt-text-secondary)] space-y-1">
              <p className="font-medium text-[var(--snt-text-primary)]">
                Horizontal Scale Production Requirements
              </p>
              {infraStatus.readiness.productionRequirementsForHorizontalScale.map((req, idx) => (
                <p key={idx}>• {req}</p>
              ))}
            </div>
          )}
        </SurfacePanel>
      )}

      {/* Confirm Ed25519 Signing Key Revocation */}
      <ConfirmActionDialog
        open={Boolean(pendingRevokeKid)}
        title="Revoke Ed25519 Capability Signing Key"
        description="Removes this public key from active and verify-only trust in JWKS. Downstream resource PEPs will immediately reject any capability token signed by this key."
        targetLabel={pendingRevokeKid ?? undefined}
        consequence="Any in-flight agent executions carrying capabilities signed under this kid will fail PEP verification."
        severity="critical"
        confirmLabel="Revoke Signing Key"
        busy={Boolean(revokingKid)}
        onConfirm={confirmRevokeKidAction}
        onCancel={() => {
          if (!revokingKid) setPendingRevokeKid(null);
        }}
      />

      {/* Confirm PEP Service Identity Revocation */}
      <ConfirmActionDialog
        open={Boolean(pendingRevokeService)}
        title="Revoke PEP Service Identity"
        description="Immediately invalidates the audience-bound snt_srv_* credential for this protected resource verifier."
        targetLabel={
          pendingRevokeService
            ? `${pendingRevokeService.name} (${pendingRevokeService.id})`
            : undefined
        }
        consequence="All downstream /api/v1/gateway/verify-capability requests from this resource service will be denied with HTTP 401."
        severity="critical"
        confirmLabel="Revoke Service Identity"
        busy={Boolean(busyServiceId)}
        onConfirm={confirmRevokeServiceAction}
        onCancel={() => {
          if (!busyServiceId) setPendingRevokeService(null);
        }}
      />

      {/* Confirm Individual Capability JTI Revocation */}
      <ConfirmActionDialog
        open={Boolean(pendingRevokeJti)}
        title="Revoke Individual Capability Token (JTI)"
        description="Adds this single capability JTI to the active control-plane revocation ledger."
        targetLabel={
          pendingRevokeJti
            ? `${pendingRevokeJti.jti} · reason: ${pendingRevokeJti.reason}`
            : undefined
        }
        consequence="Downstream PEP verification will immediately reject this JTI with HTTP 401 CAPABILITY_REVOKED."
        severity="critical"
        confirmLabel="Revoke Capability JTI"
        busy={revokingJti}
        onConfirm={confirmRevokeJti}
        onCancel={() => {
          if (!revokingJti) setPendingRevokeJti(null);
        }}
      />
    </div>
  );
}
