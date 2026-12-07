import fs from 'node:fs';
import path from 'node:path';
import { getStore } from '@netlify/blobs';
import type {
  PersistedBillingGlobalSnapshot,
  PersistedBillingOrgSnapshot,
} from './billingService.ts';
import type {
  AgentRecord,
  AuditLogRecord,
  ModelPricingTable,
  OrgMemberRecord,
  OrganizationRecord,
  PolicyRecord,
} from '../../src/lib/sentinelEngine.ts';

export type PayPalPlanEnvKey =
  | 'PAYPAL_PLAN_STARTER_MONTHLY'
  | 'PAYPAL_PLAN_PRO_MONTHLY'
  | 'PAYPAL_PLAN_PRO_ANNUAL'
  | 'PAYPAL_PLAN_COMPANY_ANNUAL';

export type BillingPersistenceMode = 'netlify_blobs' | 'local_disk' | 'ephemeral_tmp';

export interface PersistedPayPalDynamicConfig {
  env: 'sandbox' | 'production';
  discoveredPlanIds?: Partial<Record<PayPalPlanEnvKey, string>>;
  registeredWebhookId?: string | null;
  registeredWebhookUrl?: string | null;
  updatedAtMs: number;
}

interface PersistedPayPalConfigEnvelope {
  sandbox?: PersistedPayPalDynamicConfig;
  production?: PersistedPayPalDynamicConfig;
}

export interface PersistedBillingIndex {
  subscriptions: Record<string, string[]>;
  customers: Record<string, string[]>;
}

export interface PersistedDurableOrgBundle {
  organization: OrganizationRecord;
  members: OrgMemberRecord[];
  agents: AgentRecord[];
  policies: PolicyRecord[];
  customPricing?: ModelPricingTable;
  auditLogs?: AuditLogRecord[];
  billing: PersistedBillingOrgSnapshot;
  updatedAtMs: number;
}

export interface BlobStoreLike {
  get(
    key: string,
    options?: { type?: 'json' | 'text'; consistency?: 'strong' | 'eventual' }
  ): Promise<any>;
  setJSON(key: string, value: unknown): Promise<any>;
}

const STORE_NAME = 'sentinel-billing-state';
const KEY_GLOBAL = 'billing/global';
const KEY_INDEX = 'billing/index';
const KEY_PAYPAL_CONFIG = 'billing/paypal-config';
const orgBlobKey = (orgId: string) => `billing/orgs/${encodeURIComponent(orgId)}`;

let testBlobStoreOverride: BlobStoreLike | null = null;
const dynamicConfigByEnv = new Map<'sandbox' | 'production', PersistedPayPalDynamicConfig>();
let localPayPalConfigPath: string | null = null;

export function setTestBlobStoreOverride(store: BlobStoreLike | null): void {
  testBlobStoreOverride = store;
}

export function setLocalPayPalConfigPath(filePath: string | null): void {
  localPayPalConfigPath = filePath;
}

export function clearDynamicPayPalConfigCache(): void {
  dynamicConfigByEnv.clear();
}

export function getDynamicPayPalConfig(
  env: 'sandbox' | 'production'
): PersistedPayPalDynamicConfig | null {
  return dynamicConfigByEnv.get(env) ?? null;
}

function resolveBlobStore(): BlobStoreLike | null {
  if (testBlobStoreOverride) {
    return testBlobStoreOverride;
  }
  const hasBlobsRuntime = Boolean(
    (globalThis as Record<string, unknown>).netlifyBlobsContext ||
      process.env.NETLIFY_BLOBS_CONTEXT ||
      (process.env.NETLIFY_SITE_ID && process.env.NETLIFY_AUTH_TOKEN)
  );
  if (!hasBlobsRuntime) {
    return null;
  }
  try {
    return getStore({
      name: STORE_NAME,
      consistency: 'strong',
    }) as unknown as BlobStoreLike;
  } catch {
    return null;
  }
}

export function isNetlifyBlobsAvailable(): boolean {
  return resolveBlobStore() !== null;
}

export function getPersistenceMode(isServerless: boolean): BillingPersistenceMode {
  if (isNetlifyBlobsAvailable()) {
    return 'netlify_blobs';
  }
  return isServerless ? 'ephemeral_tmp' : 'local_disk';
}

function addToIndexMap(map: Record<string, string[]>, refId: string | null | undefined, orgId: string): void {
  if (!refId || typeof refId !== 'string') return;
  const clean = refId.trim();
  if (!clean) return;
  const current = Array.isArray(map[clean]) ? map[clean] : [];
  if (!current.includes(orgId)) {
    map[clean] = [...current, orgId];
  }
}

function readLocalPayPalConfigEnvelope(filePath: string | null): PersistedPayPalConfigEnvelope | null {
  if (!filePath) return null;
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as PersistedPayPalConfigEnvelope;
    return raw && typeof raw === 'object' ? raw : null;
  } catch {
    return null;
  }
}

function writeLocalPayPalConfigEnvelope(filePath: string | null, envData: PersistedPayPalConfigEnvelope): void {
  if (!filePath) return;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(envData), 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch {
    // Non-fatal in read-only or ephemeral environments
  }
}

export async function hydrateDynamicPayPalConfig(overrideLocalPath?: string): Promise<void> {
  if (overrideLocalPath !== undefined) {
    localPayPalConfigPath = overrideLocalPath;
  }
  let envelope: PersistedPayPalConfigEnvelope | null = null;
  const store = resolveBlobStore();
  if (store) {
    try {
      const fromBlob = (await store.get(KEY_PAYPAL_CONFIG, {
        type: 'json',
        consistency: 'strong',
      })) as PersistedPayPalConfigEnvelope | null;
      if (fromBlob && typeof fromBlob === 'object') {
        envelope = fromBlob;
      }
    } catch {
      // Fall through to local file
    }
  }
  if (!envelope) {
    envelope = readLocalPayPalConfigEnvelope(localPayPalConfigPath);
  }
  if (!envelope) return;

  if (envelope.sandbox && envelope.sandbox.env === 'sandbox') {
    dynamicConfigByEnv.set('sandbox', envelope.sandbox);
  }
  if (envelope.production && envelope.production.env === 'production') {
    dynamicConfigByEnv.set('production', envelope.production);
  }
}

export async function saveDynamicPayPalConfig(
  update: Partial<PersistedPayPalDynamicConfig> & { env: 'sandbox' | 'production' }
): Promise<PersistedPayPalDynamicConfig> {
  const existing = dynamicConfigByEnv.get(update.env);
  const merged: PersistedPayPalDynamicConfig = {
    env: update.env,
    discoveredPlanIds: {
      ...(existing?.discoveredPlanIds ?? {}),
      ...(update.discoveredPlanIds ?? {}),
    },
    registeredWebhookId:
      update.registeredWebhookId !== undefined
        ? update.registeredWebhookId
        : existing?.registeredWebhookId ?? null,
    registeredWebhookUrl:
      update.registeredWebhookUrl !== undefined
        ? update.registeredWebhookUrl
        : existing?.registeredWebhookUrl ?? null,
    updatedAtMs: Date.now(),
  };
  dynamicConfigByEnv.set(update.env, merged);

  const envelope: PersistedPayPalConfigEnvelope = {
    sandbox: dynamicConfigByEnv.get('sandbox'),
    production: dynamicConfigByEnv.get('production'),
  };

  const store = resolveBlobStore();
  if (store) {
    const existingEnvelope = (await store
      .get(KEY_PAYPAL_CONFIG, { type: 'json', consistency: 'strong' })
      .catch(() => null)) as PersistedPayPalConfigEnvelope | null;
    const nextEnvelope: PersistedPayPalConfigEnvelope = {
      ...(existingEnvelope ?? {}),
      ...envelope,
    };
    await store.setJSON(KEY_PAYPAL_CONFIG, nextEnvelope);
  }
  writeLocalPayPalConfigEnvelope(localPayPalConfigPath, envelope);
  return merged;
}

export async function loadBillingGlobalFromStore(): Promise<PersistedBillingGlobalSnapshot | null> {
  const store = resolveBlobStore();
  if (!store) return null;
  try {
    const data = (await store.get(KEY_GLOBAL, {
      type: 'json',
      consistency: 'strong',
    })) as PersistedBillingGlobalSnapshot | null;
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

export async function saveBillingGlobalToStore(
  snapshot: PersistedBillingGlobalSnapshot
): Promise<void> {
  const store = resolveBlobStore();
  if (!store) return;
  await store.setJSON(KEY_GLOBAL, snapshot);
}

export async function loadOrgBundleFromStore(
  orgId: string
): Promise<PersistedDurableOrgBundle | null> {
  const store = resolveBlobStore();
  if (!store) return null;
  try {
    const data = (await store.get(orgBlobKey(orgId), {
      type: 'json',
      consistency: 'strong',
    })) as PersistedDurableOrgBundle | null;
    return data && typeof data === 'object' && data.organization ? data : null;
  } catch {
    return null;
  }
}

export async function saveOrgBundleToStore(
  orgId: string,
  bundle: PersistedDurableOrgBundle
): Promise<void> {
  const store = resolveBlobStore();
  if (!store) return;

  await store.setJSON(orgBlobKey(orgId), bundle);

  const subIds = new Set<string>();
  if (bundle.billing.subscription.providerSubscriptionId) {
    subIds.add(bundle.billing.subscription.providerSubscriptionId);
  }
  for (const s of bundle.billing.checkoutSessions ?? []) {
    if (s.paypalSubscriptionId) subIds.add(s.paypalSubscriptionId);
  }
  for (const inv of bundle.billing.invoices ?? []) {
    if (inv.subscriptionId) subIds.add(inv.subscriptionId);
    if (inv.providerInvoiceId) subIds.add(inv.providerInvoiceId);
  }
  const custId = bundle.billing.subscription.providerCustomerId;

  if (subIds.size > 0 || custId) {
    const currentIndex =
      ((await store
        .get(KEY_INDEX, { type: 'json', consistency: 'strong' })
        .catch(() => null)) as PersistedBillingIndex | null) ?? {
        subscriptions: {},
        customers: {},
      };
    const nextIndex: PersistedBillingIndex = {
      subscriptions: { ...(currentIndex.subscriptions ?? {}) },
      customers: { ...(currentIndex.customers ?? {}) },
    };
    for (const subId of subIds) {
      addToIndexMap(nextIndex.subscriptions, subId, orgId);
    }
    addToIndexMap(nextIndex.customers, custId, orgId);
    await store.setJSON(KEY_INDEX, nextIndex);
  }
}

export async function lookupOrgIdByProviderRefsFromStore(refs: {
  providerSubscriptionId?: string;
  providerCustomerId?: string;
}): Promise<{ orgId?: string; ambiguous?: boolean } | null> {
  const store = resolveBlobStore();
  if (!store) return null;

  const index = (await store
    .get(KEY_INDEX, { type: 'json', consistency: 'strong' })
    .catch(() => null)) as PersistedBillingIndex | null;
  if (!index) return null;

  if (refs.providerSubscriptionId) {
    const subMatches = index.subscriptions?.[refs.providerSubscriptionId.trim()];
    if (Array.isArray(subMatches)) {
      if (subMatches.length > 1) return { ambiguous: true };
      if (subMatches.length === 1) return { orgId: subMatches[0] };
    }
  }
  if (refs.providerCustomerId) {
    const custMatches = index.customers?.[refs.providerCustomerId.trim()];
    if (Array.isArray(custMatches)) {
      if (custMatches.length > 1) return { ambiguous: true };
      if (custMatches.length === 1) return { orgId: custMatches[0] };
    }
  }
  return null;
}
