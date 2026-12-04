import type {
  AuditLogRecord,
  OrganizationRecord,
  ProtectedExecutionRecord,
} from '../../src/lib/sentinelEngine.ts';
import type { CapabilityStoreMetadata } from '../capability/consumptionStore.ts';
import type { CryptographicKeyProviderStatus } from '../crypto/keyProvider.ts';

export interface LockAcquisitionResult {
  acquired: boolean;
  lockToken?: string;
  reason?: string;
}

export interface RateLimitDecision {
  allowed: boolean;
  currentCount: number;
  remaining: number;
  retryAfterSec: number;
}

export interface DistributedCoordinatorMetadata {
  backend: 'local_single_node' | 'redis' | 'postgres_advisory';
  distributedSafeAcrossNodes: boolean;
  limitationNote: string;
}

/**
 * Abstraction for cross-node concurrency locks, sliding-window rate limits,
 * nonce replay guards, and idempotency registration.
 */
export interface DistributedCoordinator {
  readonly metadata: DistributedCoordinatorMetadata;
  acquireExecutionLock(orgId: string, executionId: string, ttlMs?: number): Promise<LockAcquisitionResult>;
  releaseExecutionLock(orgId: string, executionId: string, lockToken?: string): Promise<void>;
  checkRateLimit(bucket: string, key: string, limitPerWindow: number, nowMs?: number): Promise<RateLimitDecision>;
  countRateLimitInWindow(bucket: string, key: string, nowMs?: number): Promise<number>;
  registerNonce(orgId: string, agentId: string, nonce: string, nowMs?: number): Promise<boolean>;
  registerIdempotency(dedupeKey: string, nowMs?: number): Promise<boolean>;
  resetOrgRateLimits(orgId: string): Promise<void>;
}

export interface ExecutionStateStore {
  readonly backend: 'local_memory_snapshot' | 'postgres' | 'firestore';
  readonly distributedSafeAcrossNodes: boolean;
  getExecution(orgId: string, executionId: string): Promise<ProtectedExecutionRecord | null>;
  saveExecution(orgId: string, execution: ProtectedExecutionRecord): Promise<void>;
  listExecutions(orgId: string): Promise<ProtectedExecutionRecord[]>;
}

export interface AuditStorageProvider {
  readonly backend: 'local_hash_chain' | 'postgres_append_only' | 'firestore';
  readonly distributedSafeAcrossNodes: boolean;
  appendAudit(orgId: string, entry: AuditLogRecord): Promise<void>;
  listAudit(orgId: string): Promise<AuditLogRecord[]>;
}

export interface AuditAnchorReceipt {
  anchorId: string;
  anchorType: 'local_hmac_hash_chain' | 'external_worm_ledger';
  immutableWormBacked: boolean;
  guaranteeScope: 'single_node_local' | 'external_immutable_worm';
  orgId: string;
  executionId: string;
  headHash: string;
  chainLength: number;
  requestDigest: string;
  resultDigest: string | null;
  capabilityJti: string | null;
  anchoredAtMs: number;
  anchorDigest: string;
  anchorMac: string;
  note: string;
}

export interface AuditAnchorVerificationResult {
  valid: boolean;
  anchorType: 'local_hmac_hash_chain' | 'external_worm_ledger';
  immutableWormBacked: boolean;
  digestValid: boolean;
  macValid: boolean;
  headHashMatches: boolean;
  reason?: string;
}

/**
 * Abstraction for anchoring hash-chain evidence heads.
 * Local adapters sign anchor receipts with HMAC-SHA256 + SHA-256 chain bindings,
 * explicitly reporting `immutableWormBacked: false` until an external WORM ledger
 * (S3 Object Lock, AWS QLDB, or immutable syslog/transparency log) is attached.
 */
export interface AuditAnchorProvider {
  readonly anchorType: 'local_hmac_hash_chain' | 'external_worm_ledger';
  readonly immutableWormBacked: boolean;
  getStatus(): {
    anchorType: 'local_hmac_hash_chain' | 'external_worm_ledger';
    immutableWormBacked: boolean;
    externalWormConfigured: boolean;
    limitationNote: string;
  };
  generateReceipt(input: {
    orgId: string;
    executionId: string;
    headHash: string;
    chainLength: number;
    requestDigest: string;
    resultDigest?: string | null;
    capabilityJti?: string | null;
    nowMs?: number;
  }): AuditAnchorReceipt;
  verifyReceipt(
    receipt: AuditAnchorReceipt,
    expected: {
      orgId: string;
      executionId: string;
      headHash: string;
      requestDigest?: string;
      resultDigest?: string | null;
      capabilityJti?: string | null;
    }
  ): AuditAnchorVerificationResult;
}

export interface SecurityEventBus {
  readonly backend: 'in_memory_sse' | 'redis_pubsub' | 'kafka';
  readonly distributedSafeAcrossNodes: boolean;
  publish(topic: string, payload: unknown): Promise<void>;
  subscribe(topic: string, listener: (payload: unknown) => void): () => void;
}

export interface OrgConfigStore {
  readonly backend: 'local_gateway_cache' | 'firestore' | 'postgres';
  getOrganization(orgId: string): Promise<OrganizationRecord | null>;
}

export interface InfrastructureSubsystemReport {
  subsystem:
    | 'coordinator'
    | 'capability_consumption'
    | 'execution_state'
    | 'audit_storage'
    | 'audit_anchor'
    | 'event_bus'
    | 'key_provider';
  backend: string;
  distributedSafeAcrossNodes: boolean;
  hardwareOrWormBacked: boolean;
  readyForSingleNode: boolean;
  readyForMultiNode: boolean;
  limitationNote: string;
}

export interface InfrastructureReadinessReport {
  deploymentScope: 'single_node_local' | 'multi_node_distributed';
  distributedSafeAcrossNodes: boolean;
  hardwareBackedSigning: boolean;
  externalWormAuditAnchor: boolean;
  generatedAtMs: number;
  keyProvider: CryptographicKeyProviderStatus;
  subsystems: InfrastructureSubsystemReport[];
  productionRequirementsForHorizontalScale: string[];
}
