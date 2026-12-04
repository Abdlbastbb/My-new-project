import fs from 'node:fs';
import path from 'node:path';
import express, { type Express } from 'express';
import {
  SentinelAgentClient,
  SentinelClientError,
  createDatabaseOperationGuard,
  createExpressPepMiddleware,
  createFileExportGuard,
  createFinancialTransactionGuard,
  createProtectedResourcePep,
  type ExpressLikeRequest,
} from '../../src/sdk/sentinelClient.ts';

export interface ReferenceLedgerAccount {
  id: string;
  owner: string;
  balanceUsd: number;
  currency: string;
}

export interface ReferenceDatabaseSnapshot {
  customers: Array<{ id: string; email: string; tier: string; region: string }>;
  accounts: Record<string, ReferenceLedgerAccount>;
  auditTrail: Array<{
    txId: string;
    type: 'db_mutation' | 'financial_transfer' | 'file_export';
    executionId: string;
    summary: string;
    atMs: number;
  }>;
}

export interface ReferencePepServiceOptions {
  controlPlaneUrl: string;
  serviceKey: string;
  audience: string;
  orgId: string;
  exportRootDir: string;
  dbFilePath: string;
  initialData?: Partial<ReferenceDatabaseSnapshot>;
}

/**
 * Real Reference Protected Resource Service implementing SOEP-1.0 enforcement across:
 * 1. Express HTTP PEP Middleware (`createExpressPepMiddleware`)
 * 2. Real confined filesystem exports (`fs.realpathSync` + `path.sep` jail + `createFileExportGuard`)
 * 3. Transactional JSON-backed local database/ledger (`createDatabaseOperationGuard`, `createFinancialTransactionGuard`)
 *
 * Unauthorized, expired, revoked, wrong-audience, parameter-tampered, or replayed requests
 * fail closed prior to any filesystem or database mutation.
 */
export function createReferenceProtectedResourceApp(opts: ReferencePepServiceOptions): {
  app: Express;
  readDatabaseSnapshot: () => ReferenceDatabaseSnapshot;
  exportRootDir: string;
  dbFilePath: string;
} {
  const exportRootResolved = path.resolve(opts.exportRootDir);
  fs.mkdirSync(exportRootResolved, { recursive: true, mode: 0o700 });
  const exportRootReal = fs.realpathSync(exportRootResolved);

  const dbFileResolved = path.resolve(opts.dbFilePath);
  fs.mkdirSync(path.dirname(dbFileResolved), { recursive: true, mode: 0o700 });

  const seedDb: ReferenceDatabaseSnapshot = {
    customers: opts.initialData?.customers ?? [
      { id: 'cust_01', email: 'alice@northstar.example', tier: 'enterprise', region: 'us-east' },
      { id: 'cust_02', email: 'bob@northstar.example', tier: 'business', region: 'eu-west' },
      { id: 'cust_03', email: 'carol@northstar.example', tier: 'starter', region: 'us-west' },
    ],
    accounts: opts.initialData?.accounts ?? {
      acct_operating: { id: 'acct_operating', owner: 'Northstar Ops', balanceUsd: 10000, currency: 'USD' },
      acct_vendor_01: { id: 'acct_vendor_01', owner: 'Cloud Vendor', balanceUsd: 250, currency: 'USD' },
    },
    auditTrail: opts.initialData?.auditTrail ?? [],
  };

  if (!fs.existsSync(dbFileResolved)) {
    fs.writeFileSync(dbFileResolved, JSON.stringify(seedDb, null, 2), { encoding: 'utf8', mode: 0o600 });
  }

  function readDatabaseSnapshot(): ReferenceDatabaseSnapshot {
    return JSON.parse(fs.readFileSync(dbFileResolved, 'utf8')) as ReferenceDatabaseSnapshot;
  }

  function writeDatabaseAtomic(next: ReferenceDatabaseSnapshot): void {
    const tmp = `${dbFileResolved}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, dbFileResolved);
  }

  function resolveSafeExportFilePath(relativePath: string): string {
    if (!relativePath || relativePath.includes('\0') || path.isAbsolute(relativePath)) {
      throw new SentinelClientError('Invalid or non-relative export path blocked.', {
        status: 403,
        code: 'PATH_TRAVERSAL_BLOCKED',
      });
    }
    const candidate = path.resolve(exportRootReal, relativePath);
    if (!candidate.startsWith(exportRootReal + path.sep)) {
      throw new SentinelClientError('Path traversal outside confined export root blocked.', {
        status: 403,
        code: 'PATH_TRAVERSAL_BLOCKED',
      });
    }
    return candidate;
  }

  const serviceClient = new SentinelAgentClient({
    baseUrl: opts.controlPlaneUrl,
    serviceKey: opts.serviceKey,
    organizationId: opts.orgId,
  });

  const pep = createProtectedResourcePep(serviceClient, {
    audience: opts.audience,
    expectedOrgId: opts.orgId,
    verifyLocally: true,
  });

  const dbGuard = createDatabaseOperationGuard(pep, {
    expectedAudience: opts.audience,
    expectedOrgId: opts.orgId,
    allowedQueryTypes: ['SELECT', 'UPDATE', 'DELETE'],
    maxAllowedLimitRows: 500,
  });

  const financialGuard = createFinancialTransactionGuard(pep, {
    expectedAudience: opts.audience,
    expectedOrgId: opts.orgId,
    maxSingleTransferUsd: 5000,
  });

  const fileExportGuard = createFileExportGuard(pep, {
    expectedAudience: opts.audience,
    expectedOrgId: opts.orgId,
    allowedBaseDir: exportRootReal,
  });

  const app = express();
  app.use(express.json({ limit: '128kb' }));

  app.get('/health', (_req, res) => {
    res.json({
      status: 'operational',
      audience: opts.audience,
      orgId: opts.orgId,
      exportRoot: exportRootReal,
      directAccessWarning:
        'Protected routes fail closed on missing/invalid/replayed/revoked SOEP capabilities. In production, enforce VPC/IAM isolation so agents cannot access storage directly.',
    });
  });

  // 1. Express PEP Middleware route: sensitive HTTP admin action
  app.post(
    '/api/resource/admin-action',
    createExpressPepMiddleware(
      pep,
      (req: ExpressLikeRequest) => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const actionName = String(body.actionName || 'config.reload');
        return {
          actionCategory: 'system_config',
          toolName: String(body.toolName || 'resource.admin_action'),
          targetResource: String(body.targetResource || 'service://config/runtime'),
          operationParams: {
            method: 'POST',
            path: '/api/resource/admin-action',
            actionName,
          },
        };
      },
      { expectedAudience: opts.audience, expectedOrgId: opts.orgId }
    ),
    (req, res) => {
      const verification = (req as ExpressLikeRequest).sentinelVerification!;
      res.json({
        executed: true,
        executionId: verification.executionId,
        audience: verification.audience,
        serviceIdentityId: verification.serviceIdentityId,
      });
    }
  );

  // 2. Real confined filesystem export protected by FileExportGuard
  app.post('/api/resource/exports', async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const dataset = String(body.dataset || '');
      const format = String(body.format || 'json');
      const limitRows = Number(body.limitRows);
      const relativePath = String(body.relativePath || '');

      const { verification, result } = await fileExportGuard.enforce(
        {
          headers: req.headers,
          dataset,
          format,
          limitRows,
          relativePath,
          toolName: typeof body.toolName === 'string' ? body.toolName : undefined,
          targetResource: typeof body.targetResource === 'string' ? body.targetResource : undefined,
        },
        async ({ executionId }) => {
          const targetPath = resolveSafeExportFilePath(relativePath);
          fs.mkdirSync(path.dirname(targetPath), { recursive: true, mode: 0o700 });
          const snapshot = readDatabaseSnapshot();
          const rows = snapshot.customers.slice(0, limitRows);
          const content =
            format === 'csv'
              ? ['id,email,tier,region', ...rows.map((r) => `${r.id},${r.email},${r.tier},${r.region}`)].join('\n')
              : JSON.stringify({ executionId, dataset, rows }, null, 2);

          fs.writeFileSync(targetPath, content, { encoding: 'utf8', mode: 0o600 });
          const nextDb: ReferenceDatabaseSnapshot = {
            ...snapshot,
            auditTrail: [
              ...snapshot.auditTrail,
              {
                txId: `tx_${Date.now()}`,
                type: 'file_export',
                executionId,
                summary: `Exported ${rows.length} row(s) of ${dataset} to ${relativePath}`,
                atMs: Date.now(),
              },
            ],
          };
          writeDatabaseAtomic(nextDb);
          return {
            exportedPath: targetPath,
            rowCount: rows.length,
            bytesWritten: Buffer.byteLength(content, 'utf8'),
          };
        }
      );
      return res.json({ executed: true, executionId: verification.executionId, ...result });
    } catch (err) {
      if (err instanceof SentinelClientError) {
        return res.status(err.status).json({ executed: false, code: err.code, error: err.message });
      }
      return res.status(500).json({
        executed: false,
        code: 'EXPORT_ERROR',
        error: err instanceof Error ? err.message : 'Export error',
      });
    }
  });

  // 3. Transactional local DB mutation (SELECT / UPDATE / DELETE) protected by DatabaseOperationGuard
  app.post('/api/resource/db/query', async (req, res) => {
    const preTxSnapshot = readDatabaseSnapshot();
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const database = String(body.database || '');
      const table = String(body.table || '');
      const queryType = String(body.queryType || 'SELECT') as 'SELECT' | 'UPDATE' | 'DELETE';
      const limitRows = Number(body.limitRows);
      const whereParams =
        body.whereParams && typeof body.whereParams === 'object' && !Array.isArray(body.whereParams)
          ? (body.whereParams as Record<string, unknown>)
          : undefined;

      const { verification, result } = await dbGuard.enforce(
        {
          headers: req.headers,
          database,
          table,
          queryType,
          limitRows,
          whereParams,
          toolName: typeof body.toolName === 'string' ? body.toolName : undefined,
          targetResource: typeof body.targetResource === 'string' ? body.targetResource : undefined,
        },
        async ({ executionId }) => {
          if (table !== 'customers') {
            throw new SentinelClientError(`Unknown table "${table}".`, { status: 400, code: 'UNKNOWN_TABLE' });
          }
          const current = readDatabaseSnapshot();
          if (queryType === 'SELECT') {
            return { rows: current.customers.slice(0, limitRows), mutated: false };
          }
          const targetCustomerId = String(whereParams?.customerId || '');
          if (!targetCustomerId) {
            throw new SentinelClientError('whereParams.customerId required for mutation.', {
              status: 400,
              code: 'INVALID_DB_MUTATION',
            });
          }
          let affected = 0;
          let updatedCustomers = current.customers;
          if (queryType === 'UPDATE') {
            const nextTier = String(whereParams?.tier || 'enterprise');
            updatedCustomers = current.customers.map((c) => {
              if (c.id === targetCustomerId) {
                affected += 1;
                return { ...c, tier: nextTier };
              }
              return c;
            });
          } else if (queryType === 'DELETE') {
            updatedCustomers = current.customers.filter((c) => {
              if (c.id === targetCustomerId) {
                affected += 1;
                return false;
              }
              return true;
            });
          }
          writeDatabaseAtomic({
            ...current,
            customers: updatedCustomers,
            auditTrail: [
              ...current.auditTrail,
              {
                txId: `db_${Date.now()}`,
                type: 'db_mutation',
                executionId,
                summary: `${queryType} ${table} affected=${affected}`,
                atMs: Date.now(),
              },
            ],
          });
          return { mutated: true, affectedRows: affected };
        }
      );

      return res.json({ executed: true, executionId: verification.executionId, ...result });
    } catch (err) {
      // Transactional rollback safeguard if partial state occurred after PEP check
      writeDatabaseAtomic(preTxSnapshot);
      if (err instanceof SentinelClientError) {
        return res.status(err.status).json({ executed: false, code: err.code, error: err.message });
      }
      return res.status(500).json({
        executed: false,
        code: 'DB_TRANSACTION_ROLLED_BACK',
        error: err instanceof Error ? err.message : 'Database transaction failed and rolled back.',
      });
    }
  });

  // 4. Atomic Business / Financial ledger transfer protected by FinancialTransactionGuard
  app.post('/api/resource/ledger/transfer', async (req, res) => {
    const preTxSnapshot = readDatabaseSnapshot();
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const { verification, result } = await financialGuard.enforce(
        {
          headers: req.headers,
          fromAccount: String(body.fromAccount || ''),
          destinationAccount: String(body.destinationAccount || ''),
          amountUsd: Number(body.amountUsd),
          currency: typeof body.currency === 'string' ? body.currency : 'USD',
          toolName: typeof body.toolName === 'string' ? body.toolName : undefined,
          targetResource: typeof body.targetResource === 'string' ? body.targetResource : undefined,
        },
        async ({ executionId, normalized }) => {
          const current = readDatabaseSnapshot();
          const source = current.accounts[normalized.fromAccount];
          const dest = current.accounts[normalized.destinationAccount];
          if (!source || !dest) {
            throw new SentinelClientError('Source or destination ledger account not found.', {
              status: 404,
              code: 'ACCOUNT_NOT_FOUND',
            });
          }
          if (source.balanceUsd < normalized.amountUsd) {
            throw new SentinelClientError('Insufficient funds in source ledger account.', {
              status: 409,
              code: 'INSUFFICIENT_FUNDS',
            });
          }
          source.balanceUsd = Number((source.balanceUsd - normalized.amountUsd).toFixed(2));
          dest.balanceUsd = Number((dest.balanceUsd + normalized.amountUsd).toFixed(2));
          current.auditTrail.push({
            txId: `fin_${Date.now()}`,
            type: 'financial_transfer',
            executionId,
            summary: `${normalized.fromAccount} -> ${normalized.destinationAccount} ($${normalized.amountUsd} ${normalized.currency})`,
            atMs: Date.now(),
          });
          writeDatabaseAtomic(current);
          return {
            fromAccount: source,
            destinationAccount: dest,
            transferredUsd: normalized.amountUsd,
          };
        }
      );

      return res.json({ executed: true, executionId: verification.executionId, ...result });
    } catch (err) {
      writeDatabaseAtomic(preTxSnapshot);
      if (err instanceof SentinelClientError) {
        return res.status(err.status).json({ executed: false, code: err.code, error: err.message });
      }
      return res.status(500).json({
        executed: false,
        code: 'LEDGER_ROLLED_BACK',
        error: err instanceof Error ? err.message : 'Transfer failed and rolled back.',
      });
    }
  });

  return {
    app,
    readDatabaseSnapshot,
    exportRootDir: exportRootReal,
    dbFilePath: dbFileResolved,
  };
}
