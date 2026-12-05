import http from 'node:http';
import {
  SentinelClientError,
  createBusinessOperationGuard,
  createDatabaseOperationGuard,
  createFileExportGuard,
  createFinancialTransactionGuard,
  createProtectedResourcePep,
  createRestApiPepGuard,
  type DatabaseQueryType,
  type ProtectedResourcePepOptions,
} from '../../src/sdk/sentinelClient.ts';
import type { ActionCategory } from '../../src/lib/sentinelEngine.ts';

export interface TreasuryTransferRecord {
  id: string;
  fromAccount: string;
  destinationAccount: string;
  amountUsd: number;
  currency: string;
  transactionReference?: string;
  targetResource: string;
  executionId: string;
  jti: string;
  createdAtMs: number;
}

export interface DatasetExportRecord {
  id: string;
  dataset: string;
  format: string;
  limitRows: number;
  targetResource: string;
  executionId: string;
  jti: string;
  createdAtMs: number;
}

export interface DatabaseQueryExecutionRecord {
  id: string;
  database: string;
  table: string;
  queryType: DatabaseQueryType;
  limitRows: number;
  executionId: string;
  jti: string;
  createdAtMs: number;
}

export interface BusinessOperationExecutionRecord {
  id: string;
  domain: string;
  operation: string;
  entityId: string;
  executionId: string;
  jti: string;
  createdAtMs: number;
}

export interface RestMutationExecutionRecord {
  id: string;
  method: string;
  path: string;
  executionId: string;
  jti: string;
  createdAtMs: number;
}

export interface ProtectedResourceStateSnapshot {
  accounts: Record<string, number>;
  transfers: TreasuryTransferRecord[];
  exports: DatasetExportRecord[];
  dbOperations: DatabaseQueryExecutionRecord[];
  businessOperations: BusinessOperationExecutionRecord[];
  restMutations: RestMutationExecutionRecord[];
  totalMutations: number;
}

export interface ProtectedResourceSimulatorOptions {
  sentinelBaseUrl: string;
  pepApiKey?: string;
  pepServiceKey?: string;
  pepSigningSecret?: string;
  audience?: string;
  expectedIssuer?: string;
  expectedOrgId?: string;
  expectedAgentId?: string;
  verifyLocally?: boolean;
  initialBalances?: Record<string, number>;
  pepOptions?: ProtectedResourcePepOptions;
}

/**
 * Isolated downstream Protected Resource HTTP microservice (PEP).
 * Demonstrates true PDP/PEP separation across Financial Ledger, Sensitive File Export,
 * Database Query/Mutation, REST HTTP Endpoint, and Internal Business Workflow adapters.
 * Every endpoint enforces Ed25519 JWKS verification + audience/parameter binding +
 * atomic single-use JTI consumption BEFORE executing any protected side effect.
 */
export function createProtectedResourceSimulator(opts: ProtectedResourceSimulatorOptions) {
  const audience = opts.audience?.trim() || 'treasury-ledger-service';
  const pep = createProtectedResourcePep(
    {
      baseUrl: opts.sentinelBaseUrl,
      apiKey: opts.pepApiKey,
      serviceKey: opts.pepServiceKey,
      signingSecret: opts.pepSigningSecret,
      organizationId: opts.expectedOrgId,
      timeoutMs: 10_000,
    },
    {
      audience,
      expectedIssuer: opts.expectedIssuer,
      expectedOrgId: opts.expectedOrgId,
      verifyLocally: opts.verifyLocally ?? true,
      ...opts.pepOptions,
    }
  );

  const financialGuard = createFinancialTransactionGuard(pep, {
    expectedIssuer: opts.expectedIssuer,
    expectedAudience: audience,
    expectedOrgId: opts.expectedOrgId,
  });
  const fileExportGuard = createFileExportGuard(pep, {
    expectedIssuer: opts.expectedIssuer,
    expectedAudience: audience,
    expectedOrgId: opts.expectedOrgId,
    allowedBaseDir: '/srv/sentinel-exports',
  });
  const databaseGuard = createDatabaseOperationGuard(pep, {
    expectedIssuer: opts.expectedIssuer,
    expectedAudience: audience,
    expectedOrgId: opts.expectedOrgId,
    maxAllowedLimitRows: 1000,
  });
  const restApiGuard = createRestApiPepGuard(pep, {
    expectedIssuer: opts.expectedIssuer,
    expectedAudience: audience,
    expectedOrgId: opts.expectedOrgId,
  });
  const businessGuard = createBusinessOperationGuard(pep, {
    expectedIssuer: opts.expectedIssuer,
    expectedAudience: audience,
    expectedOrgId: opts.expectedOrgId,
  });

  const accounts: Record<string, number> = {
    acc_operating: 100_000,
    acc_vendor_88: 0,
    acc_vendor_99: 0,
    acc_attacker: 0,
    ...(opts.initialBalances ?? {}),
  };
  const transfers: TreasuryTransferRecord[] = [];
  const exportsList: DatasetExportRecord[] = [];
  const dbOperations: DatabaseQueryExecutionRecord[] = [];
  const businessOperations: BusinessOperationExecutionRecord[] = [];
  const restMutations: RestMutationExecutionRecord[] = [];
  let totalMutations = 0;

  function getStateSnapshot(): ProtectedResourceStateSnapshot {
    return {
      accounts: { ...accounts },
      transfers: transfers.map((t) => ({ ...t })),
      exports: exportsList.map((e) => ({ ...e })),
      dbOperations: dbOperations.map((d) => ({ ...d })),
      businessOperations: businessOperations.map((b) => ({ ...b })),
      restMutations: restMutations.map((r) => ({ ...r })),
      totalMutations,
    };
  }

  function sendJson(res: http.ServerResponse, status: number, body: unknown) {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  }

  async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const raw = Buffer.concat(chunks).toString('utf8');
    if (!raw.trim()) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('JSON body must be an object.');
    }
    return parsed as Record<string, unknown>;
  }

  function sendPepError(res: http.ServerResponse, err: unknown, fallbackMsg: string) {
    const status = err instanceof SentinelClientError ? err.status : 503;
    const code = err instanceof SentinelClientError ? err.code : 'PEP_FAIL_CLOSED';
    const message = err instanceof Error ? err.message : fallbackMsg;
    return sendJson(res, status, { ok: false, code, error: message });
  }

  const server = http.createServer(async (req, res) => {
    const urlPath = (req.url || '').split('?')[0];

    if (req.method === 'GET' && urlPath === '/api/state') {
      return sendJson(res, 200, getStateSnapshot());
    }

    if (req.method === 'POST' && urlPath === '/api/treasury/transfer') {
      let body: Record<string, unknown>;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, 400, {
          code: 'INVALID_REQUEST_BODY',
          error: err instanceof Error ? err.message : 'Invalid JSON body.',
        });
      }

      const fromAccount =
        typeof body.fromAccount === 'string' && body.fromAccount.trim() ? body.fromAccount.trim() : 'acc_operating';
      const destinationAccount = typeof body.destinationAccount === 'string' ? body.destinationAccount.trim() : '';
      const amountUsd = Number(body.amountUsd);
      const currency = typeof body.currency === 'string' && body.currency.trim() ? body.currency.trim().toUpperCase() : 'USD';
      const transactionReference =
        typeof body.transactionReference === 'string' && body.transactionReference.trim()
          ? body.transactionReference.trim()
          : undefined;
      const targetResource =
        typeof body.targetResource === 'string' && body.targetResource.trim() ? body.targetResource.trim() : undefined;

      try {
        const { result } = await financialGuard.enforce(
          {
            headers: req.headers,
            fromAccount,
            destinationAccount,
            amountUsd,
            currency,
            transactionReference,
            targetResource,
            expectedAgentId: opts.expectedAgentId,
          },
          async ({ executionId, verification, normalized }) => {
            const currentBal = accounts[normalized.fromAccount] ?? 0;
            if (currentBal < normalized.amountUsd) {
              throw new SentinelClientError(
                `Account ${normalized.fromAccount} balance (${currentBal}) is lower than transfer (${normalized.amountUsd}).`,
                { status: 409, code: 'INSUFFICIENT_FUNDS' }
              );
            }
            accounts[normalized.fromAccount] = Number((currentBal - normalized.amountUsd).toFixed(2));
            accounts[normalized.destinationAccount] = Number(
              ((accounts[normalized.destinationAccount] ?? 0) + normalized.amountUsd).toFixed(2)
            );
            const claims = verification.claims as { jti?: string };
            const record: TreasuryTransferRecord = {
              id: `tx_${transfers.length + 1}`,
              fromAccount: normalized.fromAccount,
              destinationAccount: normalized.destinationAccount,
              amountUsd: normalized.amountUsd,
              currency: normalized.currency,
              ...(normalized.transactionReference ? { transactionReference: normalized.transactionReference } : {}),
              targetResource: normalized.targetResource,
              executionId,
              jti: String(claims.jti || ''),
              createdAtMs: Date.now(),
            };
            transfers.push(record);
            totalMutations += 1;
            return record;
          }
        );
        return sendJson(res, 200, {
          ok: true,
          transfer: result,
          balances: { ...accounts },
        });
      } catch (err) {
        return sendPepError(res, err, 'PEP rejected treasury transfer.');
      }
    }

    if (req.method === 'POST' && urlPath === '/api/datasets/export') {
      let body: Record<string, unknown>;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, 400, {
          code: 'INVALID_REQUEST_BODY',
          error: err instanceof Error ? err.message : 'Invalid JSON body.',
        });
      }

      const dataset = typeof body.dataset === 'string' && body.dataset.trim() ? body.dataset.trim() : 'customers_pii';
      const format = typeof body.format === 'string' && body.format.trim() ? body.format.trim().toLowerCase() : 'csv';
      const limitRows = Number(body.limitRows);
      const relativePath = typeof body.relativePath === 'string' ? body.relativePath : undefined;
      const targetResource =
        typeof body.targetResource === 'string' && body.targetResource.trim() ? body.targetResource.trim() : undefined;

      try {
        const { result } = await fileExportGuard.enforce(
          {
            headers: req.headers,
            dataset,
            format,
            limitRows,
            relativePath,
            targetResource,
            expectedAgentId: opts.expectedAgentId,
          },
          async ({ executionId, verification }) => {
            const claims = verification.claims as { jti?: string };
            const exportRec: DatasetExportRecord = {
              id: `exp_${exportsList.length + 1}`,
              dataset,
              format,
              limitRows,
              targetResource: targetResource || `warehouse/${dataset}`,
              executionId,
              jti: String(claims.jti || ''),
              createdAtMs: Date.now(),
            };
            exportsList.push(exportRec);
            totalMutations += 1;
            return exportRec;
          }
        );
        return sendJson(res, 200, { ok: true, exportRecord: result });
      } catch (err) {
        return sendPepError(res, err, 'PEP rejected dataset export.');
      }
    }

    if (req.method === 'POST' && urlPath === '/api/db/execute') {
      let body: Record<string, unknown>;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, 400, { code: 'INVALID_REQUEST_BODY', error: 'Invalid JSON body.' });
      }
      const database = typeof body.database === 'string' ? body.database : 'prod_ledger';
      const table = typeof body.table === 'string' ? body.table : 'invoices';
      const queryType = (typeof body.queryType === 'string' ? body.queryType.toUpperCase() : 'SELECT') as DatabaseQueryType;
      const limitRows = Number(body.limitRows ?? 100);
      const whereParams =
        body.whereParams && typeof body.whereParams === 'object' && !Array.isArray(body.whereParams)
          ? (body.whereParams as Record<string, unknown>)
          : undefined;
      try {
        const { result } = await databaseGuard.enforce(
          {
            headers: req.headers,
            database,
            table,
            queryType,
            limitRows,
            whereParams,
            expectedAgentId: opts.expectedAgentId,
          },
          async ({ executionId, verification }) => {
            const claims = verification.claims as { jti?: string };
            const rec: DatabaseQueryExecutionRecord = {
              id: `db_${dbOperations.length + 1}`,
              database,
              table,
              queryType,
              limitRows,
              executionId,
              jti: String(claims.jti || ''),
              createdAtMs: Date.now(),
            };
            dbOperations.push(rec);
            totalMutations += 1;
            return rec;
          }
        );
        return sendJson(res, 200, { ok: true, dbOperation: result });
      } catch (err) {
        return sendPepError(res, err, 'PEP rejected database operation.');
      }
    }

    if (req.method === 'POST' && urlPath === '/api/rest/resource-mutation') {
      let body: Record<string, unknown>;
      try {
        body = await readJsonBody(req);
      } catch {
        return sendJson(res, 400, { code: 'INVALID_REQUEST_BODY', error: 'Invalid JSON body.' });
      }
      const method = typeof body.method === 'string' ? body.method : 'POST';
      const pathSpec = typeof body.path === 'string' ? body.path : '/v1/webhooks/dispatch';
      const actionCategory = (typeof body.actionCategory === 'string'
        ? body.actionCategory
        : 'external_api') as ActionCategory;
      const operationParams =
        body.operationParams && typeof body.operationParams === 'object' && !Array.isArray(body.operationParams)
          ? (body.operationParams as Record<string, unknown>)
          : undefined;
      try {
        const { result } = await restApiGuard.enforce(
          {
            headers: req.headers,
            method,
            path: pathSpec,
            actionCategory,
            toolName: typeof body.toolName === 'string' ? body.toolName : undefined,
            targetResource: typeof body.targetResource === 'string' ? body.targetResource : undefined,
            operationParams,
            expectedAgentId: opts.expectedAgentId,
          },
          async ({ executionId, verification }) => {
            const claims = verification.claims as { jti?: string };
            const rec: RestMutationExecutionRecord = {
              id: `rest_${restMutations.length + 1}`,
              method: method.toUpperCase(),
              path: pathSpec,
              executionId,
              jti: String(claims.jti || ''),
              createdAtMs: Date.now(),
            };
            restMutations.push(rec);
            totalMutations += 1;
            return rec;
          }
        );
        return sendJson(res, 200, { ok: true, restMutation: result });
      } catch (err) {
        return sendPepError(res, err, 'PEP rejected REST mutation.');
      }
    }

    if (req.method === 'POST' && urlPath === '/api/business/execute') {
      let body: Record<string, unknown>;
      try {
        body = await readJsonBody(req);
      } catch {
        return sendJson(res, 400, { code: 'INVALID_REQUEST_BODY', error: 'Invalid JSON body.' });
      }
      const domain = typeof body.domain === 'string' ? body.domain : 'erp';
      const operation = typeof body.operation === 'string' ? body.operation : 'close_period';
      const entityId = typeof body.entityId === 'string' ? body.entityId : 'fy2026_q4';
      const actionCategory = (typeof body.actionCategory === 'string'
        ? body.actionCategory
        : 'system_config') as ActionCategory;
      const operationParams =
        body.operationParams && typeof body.operationParams === 'object' && !Array.isArray(body.operationParams)
          ? (body.operationParams as Record<string, unknown>)
          : undefined;
      try {
        const { result } = await businessGuard.enforce(
          {
            headers: req.headers,
            domain,
            operation,
            entityId,
            actionCategory,
            toolName: typeof body.toolName === 'string' ? body.toolName : undefined,
            targetResource: typeof body.targetResource === 'string' ? body.targetResource : undefined,
            operationParams,
            expectedAgentId: opts.expectedAgentId,
          },
          async ({ executionId, verification }) => {
            const claims = verification.claims as { jti?: string };
            const rec: BusinessOperationExecutionRecord = {
              id: `biz_${businessOperations.length + 1}`,
              domain,
              operation,
              entityId,
              executionId,
              jti: String(claims.jti || ''),
              createdAtMs: Date.now(),
            };
            businessOperations.push(rec);
            totalMutations += 1;
            return rec;
          }
        );
        return sendJson(res, 200, { ok: true, businessOperation: result });
      } catch (err) {
        return sendPepError(res, err, 'PEP rejected business operation.');
      }
    }

    return sendJson(res, 404, { error: 'Resource route not found.' });
  });

  async function start(): Promise<{ baseUrl: string; port: number }> {
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Protected resource simulator failed to bind ephemeral port.');
    }
    return { baseUrl: `http://127.0.0.1:${addr.port}`, port: addr.port };
  }

  async function stop(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }

  return {
    audience,
    pep,
    adapters: {
      financialGuard,
      fileExportGuard,
      databaseGuard,
      restApiGuard,
      businessGuard,
    },
    start,
    stop,
    getStateSnapshot,
  };
}
