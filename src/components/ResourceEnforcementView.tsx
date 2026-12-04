import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Lock,
  Play,
  RefreshCw,
  RotateCw,
  Server,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { NavSectionId } from '../lib/navigation';
import {
  useSentinel,
  type CapabilityJwksSnapshot,
  type LiveEnforcementVerificationReport,
  type SanitizedServiceIdentity,
  type SoepManifestSnapshot,
} from '../lib/sentinelStore';
import {
  EmptyState,
  MetricTile,
  PageHeader,
  SurfacePanel,
} from './SentinelPrimitives';

export function ResourceEnforcementView({
  onNavigate,
}: {
  onNavigate: (target: NavSectionId, subTab?: string, agentId?: string) => void;
}) {
  const {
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
  } = useSentinel();

  const [manifest, setManifest] = useState<SoepManifestSnapshot | null>(null);
  const [jwks, setJwks] = useState<CapabilityJwksSnapshot | null>(null);
  const [services, setServices] = useState<SanitizedServiceIdentity[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [rotatingKey, setRotatingKey] = useState(false);
  const [confirmRevokeKid, setConfirmRevokeKid] = useState<string | null>(null);
  const [revokingKid, setRevokingKid] = useState<string | null>(null);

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
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [busyServiceId, setBusyServiceId] = useState<string | null>(null);

  // Live End-to-End Protected Resource Enforcement Verifier
  const eligibleAgents =
    workspace?.agents.filter((a) => a.status === 'ACTIVE' && !a.keyRevoked && Boolean(agentPlaintextKeys[a.id])) ?? [];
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

  const loadAll = useCallback(async () => {
    setLoading(true);
    setErrorBanner(null);
    try {
      const [m, j, s] = await Promise.all([
        fetchSoepManifest(),
        fetchCapabilityJwks(true),
        listServiceIdentities(),
      ]);
      setManifest(m);
      setJwks(j);
      setServices(s);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Unable to query SOEP control-plane state.');
    } finally {
      setLoading(false);
    }
  }, [fetchSoepManifest, fetchCapabilityJwks, listServiceIdentities]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  if (!workspace) return null;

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

  const handleRevokeKid = async (kid: string) => {
    setRevokingKid(kid);
    setErrorBanner(null);
    setStatusMessage(null);
    try {
      const res = await revokeCapabilitySigningKey(kid, 'operator_revoked_kid');
      setConfirmRevokeKid(null);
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
      setStatusMessage(`Rotated service credential for "${svc.name}". Previous credential immediately invalidated.`);
      await loadAll();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Service credential rotation failed.');
    } finally {
      setBusyServiceId(null);
    }
  };

  const handleRevokeService = async (svc: SanitizedServiceIdentity) => {
    setBusyServiceId(svc.id);
    setErrorBanner(null);
    try {
      await revokeServiceIdentity(svc.id);
      setStatusMessage(`Revoked service identity "${svc.name}" (${svc.id}). Downstream calls will fail 401.`);
      await loadAll();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Service revocation failed.');
    } finally {
      setBusyServiceId(null);
    }
  };

  const handleCopySecret = async (secret: string) => {
    try {
      await navigator.clipboard.writeText(secret);
      setCopiedSecret(true);
      setTimeout(() => setCopiedSecret(false), 2000);
    } catch {
      // Clipboard blocked in non-HTTPS contexts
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
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={loadAll}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 rounded-md"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh Trust State</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('execution-history')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#0D1322] border border-slate-700 hover:bg-slate-800 text-slate-200 rounded-md"
            >
              <span>Protected Executions</span>
            </button>
          </div>
        }
      />

      {errorBanner && (
        <div
          role="alert"
          className="bg-red-950/40 border border-red-800/70 rounded-md px-4 py-3 text-xs text-red-200 flex items-center gap-2"
        >
          <ShieldAlert className="w-4 h-4 text-red-400 shrink-0" />
          <span>{errorBanner}</span>
        </div>
      )}

      {statusMessage && (
        <div
          role="status"
          className="bg-emerald-950/35 border border-emerald-800/60 rounded-md px-4 py-3 text-xs text-emerald-200 flex items-center gap-2"
        >
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{statusMessage}</span>
        </div>
      )}

      {/* Key Metrics */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricTile
          label="Enforcement Protocol"
          value={manifest?.version || 'SOEP-1.0'}
          hint={manifest ? `${manifest.cryptography.signingAlgorithm} · ${manifest.cryptography.tokenType}` : 'Loading manifest'}
          tone="cyan"
        />
        <MetricTile
          label="Active Signing Key"
          value={jwks?.activeKid ? jwks.activeKid.slice(0, 16) : '—'}
          hint={`${activeKeyCount} active · ${verifyOnlyCount} verify-only`}
          tone="emerald"
        />
        <MetricTile
          label="PEP Service Identities"
          value={activeServicesCount}
          hint={`${services.length} total registered verifiers`}
          tone="blue"
        />
        <MetricTile
          label="Replay Claim Store"
          value={distributedSafe ? 'DISTRIBUTED' : 'SINGLE-HOST ATOMIC'}
          hint={manifest?.replayProtection.backend || 'atomic_file_claim_v1'}
          tone={distributedSafe ? 'emerald' : 'amber'}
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
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-md"
            >
              <RotateCw className={`w-3.5 h-3.5 ${rotatingKey ? 'animate-spin' : ''}`} />
              <span>{rotatingKey ? 'Rotating...' : 'Rotate Ed25519 Key'}</span>
            </button>
          ) : undefined
        }
        padded={false}
      >
        {!jwks || jwks.keys.length === 0 ? (
          <EmptyState title="No public keys loaded" description="Refresh trust state to inspect the active Ed25519 JWKS ring." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-[11px] text-slate-400 bg-[#0A0F1D]">
                  <th className="py-2.5 px-4 font-medium">Key ID (kid)</th>
                  <th className="py-2.5 px-4 font-medium">Algorithm</th>
                  <th className="py-2.5 px-4 font-medium">Status</th>
                  <th className="py-2.5 px-4 font-medium">Public JWK (x)</th>
                  <th className="py-2.5 px-4 font-medium">Created</th>
                  <th className="py-2.5 px-4 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {jwks.keys.map((k) => {
                  const statusColor =
                    k.status === 'active'
                      ? 'text-emerald-400'
                      : k.status === 'verify_only'
                        ? 'text-cyan-300'
                        : 'text-red-400';
                  return (
                    <tr key={k.kid} className="hover:bg-slate-800/20">
                      <td className="py-2.5 px-4 font-mono text-slate-100 whitespace-nowrap">{k.kid}</td>
                      <td className="py-2.5 px-4 font-mono text-slate-300 whitespace-nowrap">
                        {k.alg} ({k.crv})
                      </td>
                      <td className={`py-2.5 px-4 font-mono uppercase whitespace-nowrap ${statusColor}`}>
                        {k.status}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[11px] text-slate-400 max-w-[240px] truncate">
                        {k.x}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[11px] text-slate-400 whitespace-nowrap tabular-nums">
                        {new Date(k.createdAtMs).toISOString().replace('T', ' ').slice(0, 19)}
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        {isAdmin && k.status !== 'revoked' ? (
                          confirmRevokeKid === k.kid ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={revokingKid === k.kid}
                                onClick={() => handleRevokeKid(k.kid)}
                                className="px-2.5 py-1 text-[11px] font-medium bg-red-600 hover:bg-red-500 text-white rounded"
                              >
                                {revokingKid === k.kid ? 'Revoking...' : 'Confirm Revoke'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmRevokeKid(null)}
                                className="px-2 py-1 text-[11px] text-slate-400 hover:text-slate-200"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmRevokeKid(k.kid)}
                              className="px-2.5 py-1 text-[11px] font-medium bg-slate-800 hover:bg-red-900/50 hover:text-red-200 text-slate-300 rounded"
                            >
                              Revoke Key
                            </button>
                          )
                        ) : (
                          <span className="font-mono text-[11px] text-slate-500">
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
            headerRight={<Server className="w-4 h-4 text-blue-400" />}
          >
            <div className="space-y-4">
              {issuedSvcSecret && (
                <div className="bg-[#070B14] border border-cyan-500/40 rounded-md p-3.5 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-cyan-300">
                      One-Time Service Identity Credential — {issuedSvcSecret.name}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopySecret(issuedSvcSecret.plaintextKey)}
                      className="inline-flex items-center gap-1 text-xs text-blue-400 hover:text-blue-300"
                    >
                      {copiedSecret ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedSecret ? 'Copied' : 'Copy Secret'}</span>
                    </button>
                  </div>
                  <p className="font-mono text-[11px] text-slate-100 break-all bg-slate-900/80 px-2.5 py-1.5 rounded">
                    {issuedSvcSecret.plaintextKey}
                  </p>
                  <p className="text-[11px] text-slate-400">
                    Allowed Audiences:{' '}
                    <span className="font-mono text-slate-200">{issuedSvcSecret.audiences.join(', ')}</span> ·
                    Loaded into the Live Verifier panel on the right for immediate testing.
                  </p>
                </div>
              )}

              {isAdmin && (
                <form onSubmit={handleCreateServiceIdentity} className="grid grid-cols-1 sm:grid-cols-12 gap-3 text-xs">
                  <div className="sm:col-span-4">
                    <label htmlFor="svc-name" className="block text-slate-400 mb-1">
                      Service Name
                    </label>
                    <input
                      id="svc-name"
                      type="text"
                      required
                      value={svcName}
                      onChange={(e) => setSvcName(e.target.value)}
                      placeholder="Treasury Settlement PEP"
                      className="w-full px-3 py-2 bg-[#070B14] border border-slate-700 rounded-md text-slate-100 placeholder:text-slate-600"
                    />
                  </div>
                  <div className="sm:col-span-5">
                    <label htmlFor="svc-audiences" className="block text-slate-400 mb-1">
                      Allowed Audiences (comma-separated)
                    </label>
                    <input
                      id="svc-audiences"
                      type="text"
                      required
                      value={svcAudiences}
                      onChange={(e) => setSvcAudiences(e.target.value)}
                      className="w-full px-3 py-2 bg-[#070B14] border border-slate-700 rounded-md font-mono text-slate-100"
                    />
                  </div>
                  <div className="sm:col-span-3 flex items-end">
                    <button
                      type="submit"
                      disabled={creatingSvc}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-md whitespace-nowrap"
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
                <div className="divide-y divide-slate-800/70 border border-slate-800/80 rounded-md overflow-hidden">
                  {services.map((svc) => (
                    <div
                      key={svc.id}
                      className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs bg-[#0A0F1D]"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-medium text-slate-100">{svc.name}</span>
                          <span
                            className={`font-mono text-[11px] uppercase ${
                              svc.status === 'ACTIVE' ? 'text-emerald-400' : 'text-red-400'
                            }`}
                          >
                            {svc.status}
                          </span>
                        </div>
                        <p className="font-mono text-[11px] text-slate-400">
                          {svc.id} · prefix={svc.keyPrefix}… · audiences=[{svc.allowedAudiences.join(', ')}]
                        </p>
                      </div>
                      {isAdmin && svc.status !== 'REVOKED' && (
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={busyServiceId === svc.id}
                            onClick={() => handleRotateServiceKey(svc)}
                            className="px-2.5 py-1 text-[11px] font-medium bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 rounded"
                          >
                            Rotate Key
                          </button>
                          <button
                            type="button"
                            disabled={busyServiceId === svc.id}
                            onClick={() => handleRevokeService(svc)}
                            className="px-2.5 py-1 text-[11px] font-medium bg-slate-800 hover:bg-red-900/50 hover:text-red-200 disabled:opacity-50 text-slate-300 rounded"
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
            headerRight={<Lock className="w-4 h-4 text-cyan-400" />}
          >
            <form onSubmit={handleRunLiveProbe} className="space-y-3 text-xs">
              <div>
                <label htmlFor="probe-agent" className="block text-slate-400 mb-1">
                  Authorized Agent (Session Plaintext Key)
                </label>
                <select
                  id="probe-agent"
                  value={effectiveAgentId}
                  onChange={(e) => setProbeAgentId(e.target.value)}
                  className="w-full px-3 py-2 bg-[#070B14] border border-slate-700 rounded-md text-slate-100"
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
                  <label htmlFor="probe-audience" className="block text-slate-400 mb-1">
                    Target Audience (aud)
                  </label>
                  <input
                    id="probe-audience"
                    type="text"
                    required
                    value={probeAudience}
                    onChange={(e) => setProbeAudience(e.target.value)}
                    className="w-full px-3 py-2 bg-[#070B14] border border-slate-700 rounded-md font-mono text-slate-100"
                  />
                </div>
                <div>
                  <label htmlFor="probe-tool" className="block text-slate-400 mb-1">
                    Tool Name
                  </label>
                  <input
                    id="probe-tool"
                    type="text"
                    required
                    value={probeTool}
                    onChange={(e) => setProbeTool(e.target.value)}
                    className="w-full px-3 py-2 bg-[#070B14] border border-slate-700 rounded-md font-mono text-slate-100"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="probe-resource" className="block text-slate-400 mb-1">
                  Target Resource
                </label>
                <input
                  id="probe-resource"
                  type="text"
                  required
                  value={probeResource}
                  onChange={(e) => setProbeResource(e.target.value)}
                  className="w-full px-3 py-2 bg-[#070B14] border border-slate-700 rounded-md font-mono text-slate-100"
                />
              </div>

              <div>
                <label htmlFor="probe-svckey" className="block text-slate-400 mb-1">
                  Optional Service Identity Secret (snt_srv_*)
                </label>
                <input
                  id="probe-svckey"
                  type="text"
                  value={probeServiceKey}
                  onChange={(e) => setProbeServiceKey(e.target.value)}
                  placeholder="Uses agent key if empty; paste snt_srv_* to enforce audience lock"
                  className="w-full px-3 py-2 bg-[#070B14] border border-slate-700 rounded-md font-mono text-slate-100 placeholder:text-slate-600"
                />
              </div>

              <button
                type="submit"
                disabled={runningProbe || !effectiveAgentId}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-md"
              >
                <Play className="w-3.5 h-3.5" />
                <span>{runningProbe ? 'Executing Real SOEP Probe...' : 'Run Live Enforcement Probe'}</span>
              </button>
            </form>

            {probeReport && (
              <div className="mt-4 pt-4 border-t border-slate-800/80 space-y-3 text-xs">
                <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                  <span className="text-slate-400">
                    exec={probeReport.executionId || 'blocked'} · kid={probeReport.kid?.slice(0, 14) || '—'}
                  </span>
                  <span className={probeReport.replayBlocked && probeReport.tamperBlocked ? 'text-emerald-400' : 'text-amber-300'}>
                    {probeReport.replayBlocked && probeReport.tamperBlocked
                      ? 'ALL CHECKS PASSED'
                      : 'PARTIAL / DENIED'}
                  </span>
                </div>

                <div className="divide-y divide-slate-800/70 border border-slate-800/80 rounded-md bg-[#070B14]">
                  {probeReport.steps.map((s) => (
                    <div key={s.step} className="px-3 py-2 flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-0.5">
                        <p className="font-medium text-slate-200">{s.step}</p>
                        <p className="font-mono text-[10px] text-slate-400 break-all">{s.detail}</p>
                      </div>
                      <span
                        className={`font-mono text-[11px] shrink-0 tabular-nums ${
                          s.passed ? 'text-emerald-400' : 'text-red-400'
                        }`}
                      >
                        HTTP {s.httpStatus}
                      </span>
                    </div>
                  ))}
                </div>

                {probeReport.evidenceSummary && (
                  <p className="font-mono text-[10px] text-slate-400 break-all">
                    Evidence hash={probeReport.evidenceSummary.auditEntryHash?.slice(0, 24)}… · claim=
                    {probeReport.evidenceSummary.capabilityConsumptionResult} · chainValid=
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
        headerRight={<ShieldCheck className="w-4 h-4 text-emerald-400" />}
        padded={false}
      >
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-[11px] text-slate-400 bg-[#0A0F1D]">
                <th className="py-2.5 px-4 font-medium">Adapter Domain</th>
                <th className="py-2.5 px-4 font-medium">SDK Export</th>
                <th className="py-2.5 px-4 font-medium">Cryptographically Bound Parameters</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {(manifest?.enforcementAdapters ?? []).map((adp) => (
                <tr key={adp.id} className="hover:bg-slate-800/20">
                  <td className="py-2.5 px-4 font-medium text-slate-100 whitespace-nowrap">{adp.label}</td>
                  <td className="py-2.5 px-4 font-mono text-cyan-300 whitespace-nowrap">{adp.sdkExport}</td>
                  <td className="py-2.5 px-4 font-mono text-[11px] text-slate-300">
                    {adp.boundFields.join(', ')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="px-4 py-3 border-t border-slate-800/80 bg-[#0A0F1D] text-[11px] text-slate-400 space-y-1">
          <div className="flex items-center gap-1.5 text-amber-300 font-medium">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>Architectural Enforcement Boundaries</span>
          </div>
          {(manifest?.explicitLimitations ?? [
            'Out-of-band direct network/filesystem/DB access that bypasses the protected resource PEP is outside SENTINEL control unless network IAM/VPC rules block non-PEP callers.',
            'Single-host file-backed JTI claim locks enforce atomicity on one host; multi-region replicas require a shared transactional database or Redis Lua backend.',
          ]).map((lim, idx) => (
            <p key={idx} className="text-slate-400">
              • {lim}
            </p>
          ))}
        </div>
      </SurfacePanel>
    </div>
  );
}
