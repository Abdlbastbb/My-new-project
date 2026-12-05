import type { ActionCategory } from '../lib/sentinelEngine';
import {
  SentinelClientError,
  type VerifyCapabilityResponse,
  type createProtectedResourcePep,
} from './sentinelClient';

function resolveConfinedPosixPath(baseDir: string, relativePath: string): string | null {
  if (!relativePath || relativePath.includes('\0')) return null;
  const cleanRel = relativePath.replace(/\\/g, '/').trim();
  if (cleanRel.startsWith('/') || /^[a-zA-Z]:/.test(cleanRel)) {
    return null;
  }
  const cleanRoot = baseDir.replace(/\\/g, '/').replace(/\/+$/, '') || '/';
  const stack: string[] = [];
  for (const seg of cleanRel.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (stack.length === 0) return null;
      stack.pop();
    } else {
      stack.push(seg);
    }
  }
  return `${cleanRoot === '/' ? '' : cleanRoot}/${stack.join('/')}`;
}

export type ProtectedResourcePepHandle = ReturnType<typeof createProtectedResourcePep>;

export interface RestApiPepRequestSpec {
  headers: Headers | Record<string, string | string[] | undefined>;
  method: string;
  path: string;
  actionCategory: ActionCategory;
  toolName?: string;
  targetResource?: string;
  operationParams?: Record<string, unknown>;
  expectedAgentId?: string;
  consume?: boolean;
}

/**
 * Reusable REST API / HTTP microservice PEP guard.
 * Binds HTTP method + path + operationParams strictly to the capability's signed digest.
 */
export function createRestApiPepGuard(
  pep: ProtectedResourcePepHandle,
  defaults?: {
    expectedIssuer?: string;
    expectedAudience?: string;
    expectedOrgId?: string;
  }
) {
  async function enforce<TResult>(
    spec: RestApiPepRequestSpec,
    handler: (ctx: {
      executionId: string;
      verification: VerifyCapabilityResponse;
      method: string;
      path: string;
    }) => Promise<TResult>
  ): Promise<{ verification: VerifyCapabilityResponse; result: TResult }> {
    const method = spec.method.trim().toUpperCase();
    const cleanPath = spec.path.trim() || '/';
    const toolName = spec.toolName?.trim() || `http.${method.toLowerCase()}`;
    const targetResource = spec.targetResource?.trim() || `rest:${method}:${cleanPath}`;

    const verification = await pep.verifyIncomingHeaders(spec.headers, {
      expectedIssuer: defaults?.expectedIssuer,
      expectedAudience: defaults?.expectedAudience,
      expectedOrgId: defaults?.expectedOrgId,
      expectedActionCategory: spec.actionCategory,
      expectedToolName: toolName,
      expectedTargetResource: targetResource,
      expectedOperationParams: {
        method,
        path: cleanPath,
        ...(spec.operationParams ?? {}),
      },
      expectedAgentId: spec.expectedAgentId,
      consume: spec.consume ?? true,
    });

    const result = await handler({
      executionId: verification.executionId,
      verification,
      method,
      path: cleanPath,
    });
    return { verification, result };
  }

  return { enforce };
}

export type DatabaseQueryType = 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE';

export interface DatabaseOperationSpec {
  headers: Headers | Record<string, string | string[] | undefined>;
  database: string;
  table: string;
  queryType: DatabaseQueryType;
  limitRows: number;
  whereParams?: Record<string, unknown>;
  toolName?: string;
  targetResource?: string;
  expectedAgentId?: string;
  consume?: boolean;
}

/**
 * Reusable Database Operation PEP guard.
 * Enforces capability authorization bound to database, table, queryType, limitRows, and parameters.
 */
export function createDatabaseOperationGuard(
  pep: ProtectedResourcePepHandle,
  defaults?: {
    expectedIssuer?: string;
    expectedAudience?: string;
    expectedOrgId?: string;
    allowedQueryTypes?: DatabaseQueryType[];
    maxAllowedLimitRows?: number;
  }
) {
  async function enforce<TResult>(
    spec: DatabaseOperationSpec,
    executeQuery: (ctx: {
      executionId: string;
      verification: VerifyCapabilityResponse;
      database: string;
      table: string;
      queryType: DatabaseQueryType;
      limitRows: number;
    }) => Promise<TResult>
  ): Promise<{ verification: VerifyCapabilityResponse; result: TResult }> {
    const database = spec.database.trim();
    const table = spec.table.trim();
    const queryType = spec.queryType;
    const limitRows = Number(spec.limitRows);

    if (!database || !table || !Number.isFinite(limitRows) || limitRows <= 0) {
      throw new SentinelClientError('Database operation requires valid database, table, and positive limitRows.', {
        status: 400,
        code: 'INVALID_DB_OPERATION_PARAMS',
      });
    }
    if (defaults?.allowedQueryTypes && !defaults.allowedQueryTypes.includes(queryType)) {
      throw new SentinelClientError(`Database query type "${queryType}" is disabled on this resource.`, {
        status: 403,
        code: 'DB_QUERY_TYPE_BLOCKED',
      });
    }
    if (defaults?.maxAllowedLimitRows !== undefined && limitRows > defaults.maxAllowedLimitRows) {
      throw new SentinelClientError(
        `Requested limitRows (${limitRows}) exceeds resource ceiling (${defaults.maxAllowedLimitRows}).`,
        { status: 403, code: 'DB_ROW_LIMIT_EXCEEDED' }
      );
    }

    const actionCategory: ActionCategory =
      queryType === 'SELECT' ? 'data_read' : queryType === 'DELETE' ? 'system_config' : 'data_export';
    const toolName = spec.toolName?.trim() || `db.${queryType.toLowerCase()}`;
    const targetResource = spec.targetResource?.trim() || `db://${database}/${table}`;

    const verification = await pep.verifyIncomingHeaders(spec.headers, {
      expectedIssuer: defaults?.expectedIssuer,
      expectedAudience: defaults?.expectedAudience,
      expectedOrgId: defaults?.expectedOrgId,
      expectedActionCategory: actionCategory,
      expectedToolName: toolName,
      expectedTargetResource: targetResource,
      expectedOperationParams: {
        database,
        table,
        queryType,
        limitRows,
        ...(spec.whereParams ? { whereParams: spec.whereParams } : {}),
      },
      expectedAgentId: spec.expectedAgentId,
      consume: spec.consume ?? true,
    });

    const result = await executeQuery({
      executionId: verification.executionId,
      verification,
      database,
      table,
      queryType,
      limitRows,
    });
    return { verification, result };
  }

  return { enforce };
}

export interface FinancialTransactionSpec {
  headers: Headers | Record<string, string | string[] | undefined>;
  fromAccount: string;
  destinationAccount: string;
  amountUsd: number;
  currency?: string;
  transactionReference?: string;
  toolName?: string;
  targetResource?: string;
  expectedAgentId?: string;
  consume?: boolean;
}

/**
 * Reusable Financial Transaction PEP guard.
 * Enforces Ed25519 signature, audience, single-use JTI, and exact ledger amount/destination/reference binding.
 */
export function createFinancialTransactionGuard(
  pep: ProtectedResourcePepHandle,
  defaults?: {
    expectedIssuer?: string;
    expectedAudience?: string;
    expectedOrgId?: string;
    maxSingleTransferUsd?: number;
  }
) {
  async function enforce<TResult>(
    spec: FinancialTransactionSpec,
    commitTransfer: (ctx: {
      executionId: string;
      verification: VerifyCapabilityResponse;
      normalized: {
        fromAccount: string;
        destinationAccount: string;
        amountUsd: number;
        currency: string;
        transactionReference?: string;
        targetResource: string;
      };
    }) => Promise<TResult>
  ): Promise<{ verification: VerifyCapabilityResponse; result: TResult }> {
    const fromAccount = spec.fromAccount.trim();
    const destinationAccount = spec.destinationAccount.trim();
    const amountUsd = Number(spec.amountUsd);
    const currency = (spec.currency || 'USD').trim().toUpperCase();
    const transactionReference = spec.transactionReference?.trim() || undefined;
    if (!fromAccount || !destinationAccount || !Number.isFinite(amountUsd) || amountUsd <= 0) {
      throw new SentinelClientError('fromAccount, destinationAccount, and positive finite amountUsd are required.', {
        status: 400,
        code: 'INVALID_TRANSFER_PARAMS',
      });
    }
    if (defaults?.maxSingleTransferUsd !== undefined && amountUsd > defaults.maxSingleTransferUsd) {
      throw new SentinelClientError(
        `Transfer amount ($${amountUsd}) exceeds protected resource limit ($${defaults.maxSingleTransferUsd}).`,
        { status: 403, code: 'TRANSFER_CEILING_EXCEEDED' }
      );
    }

    const targetResource = spec.targetResource?.trim() || `treasury/accounts/${fromAccount}`;
    const toolName = spec.toolName?.trim() || 'treasury.transfer';

    const verification = await pep.verifyIncomingHeaders(spec.headers, {
      expectedIssuer: defaults?.expectedIssuer,
      expectedAudience: defaults?.expectedAudience,
      expectedOrgId: defaults?.expectedOrgId,
      expectedActionCategory: 'financial_tx',
      expectedToolName: toolName,
      expectedTargetResource: targetResource,
      expectedOperationParams: {
        fromAccount,
        destinationAccount,
        amountUsd,
        currency,
        ...(transactionReference ? { transactionReference } : {}),
      },
      expectedAgentId: spec.expectedAgentId,
      consume: spec.consume ?? true,
    });

    const result = await commitTransfer({
      executionId: verification.executionId,
      verification,
      normalized: {
        fromAccount,
        destinationAccount,
        amountUsd,
        currency,
        ...(transactionReference ? { transactionReference } : {}),
        targetResource,
      },
    });
    return { verification, result };
  }

  return { enforce };
}

export interface FileExportSpec {
  headers: Headers | Record<string, string | string[] | undefined>;
  dataset: string;
  format: string;
  limitRows: number;
  relativePath?: string;
  toolName?: string;
  targetResource?: string;
  expectedAgentId?: string;
  consume?: boolean;
}

/**
 * Reusable File Access & Sensitive Export PEP guard.
 * Enforces canonical root path confinement (blocks directory traversal) alongside capability verification.
 */
export function createFileExportGuard(
  pep: ProtectedResourcePepHandle,
  defaults?: {
    expectedIssuer?: string;
    expectedAudience?: string;
    expectedOrgId?: string;
    allowedBaseDir?: string;
  }
) {
  async function enforce<TResult>(
    spec: FileExportSpec,
    performExport: (ctx: {
      executionId: string;
      verification: VerifyCapabilityResponse;
      resolvedPath?: string;
    }) => Promise<TResult>
  ): Promise<{ verification: VerifyCapabilityResponse; result: TResult }> {
    const dataset = spec.dataset.trim();
    const format = spec.format.trim().toLowerCase();
    const limitRows = Number(spec.limitRows);
    if (!dataset || !format || !Number.isFinite(limitRows) || limitRows <= 0) {
      throw new SentinelClientError('File export requires dataset, format, and positive limitRows.', {
        status: 400,
        code: 'INVALID_EXPORT_PARAMS',
      });
    }

    let resolvedPath: string | undefined;
    if (spec.relativePath && defaults?.allowedBaseDir) {
      const confined = resolveConfinedPosixPath(defaults.allowedBaseDir, spec.relativePath);
      if (!confined) {
        throw new SentinelClientError('Path traversal outside confined export root blocked.', {
          status: 403,
          code: 'PATH_TRAVERSAL_BLOCKED',
        });
      }
      resolvedPath = confined;
    }

    const targetResource = spec.targetResource?.trim() || `warehouse/${dataset}`;
    const toolName = spec.toolName?.trim() || 'warehouse.export_customers';

    const verification = await pep.verifyIncomingHeaders(spec.headers, {
      expectedIssuer: defaults?.expectedIssuer,
      expectedAudience: defaults?.expectedAudience,
      expectedOrgId: defaults?.expectedOrgId,
      expectedActionCategory: 'data_export',
      expectedToolName: toolName,
      expectedTargetResource: targetResource,
      expectedOperationParams: {
        dataset,
        format,
        limitRows,
        ...(spec.relativePath ? { relativePath: spec.relativePath } : {}),
      },
      expectedAgentId: spec.expectedAgentId,
      consume: spec.consume ?? true,
    });

    const result = await performExport({
      executionId: verification.executionId,
      verification,
      resolvedPath,
    });
    return { verification, result };
  }

  return { enforce };
}

export interface BusinessOperationSpec {
  headers: Headers | Record<string, string | string[] | undefined>;
  domain: string;
  operation: string;
  entityId: string;
  actionCategory: ActionCategory;
  operationParams?: Record<string, unknown>;
  toolName?: string;
  targetResource?: string;
  expectedAgentId?: string;
  consume?: boolean;
}

/**
 * Reusable Internal Business Operation PEP guard for ERP, CRM, billing, and workflow mutations.
 */
export function createBusinessOperationGuard(
  pep: ProtectedResourcePepHandle,
  defaults?: {
    expectedIssuer?: string;
    expectedAudience?: string;
    expectedOrgId?: string;
  }
) {
  async function enforce<TResult>(
    spec: BusinessOperationSpec,
    runBusinessOp: (ctx: {
      executionId: string;
      verification: VerifyCapabilityResponse;
    }) => Promise<TResult>
  ): Promise<{ verification: VerifyCapabilityResponse; result: TResult }> {
    const domain = spec.domain.trim();
    const operation = spec.operation.trim();
    const entityId = spec.entityId.trim();
    if (!domain || !operation || !entityId) {
      throw new SentinelClientError('Business operation requires domain, operation, and entityId.', {
        status: 400,
        code: 'INVALID_BUSINESS_OPERATION_PARAMS',
      });
    }

    const toolName = spec.toolName?.trim() || `${domain}.${operation}`;
    const targetResource = spec.targetResource?.trim() || `business://${domain}/${entityId}`;

    const verification = await pep.verifyIncomingHeaders(spec.headers, {
      expectedIssuer: defaults?.expectedIssuer,
      expectedAudience: defaults?.expectedAudience,
      expectedOrgId: defaults?.expectedOrgId,
      expectedActionCategory: spec.actionCategory,
      expectedToolName: toolName,
      expectedTargetResource: targetResource,
      expectedOperationParams: {
        domain,
        operation,
        entityId,
        ...(spec.operationParams ?? {}),
      },
      expectedAgentId: spec.expectedAgentId,
      consume: spec.consume ?? true,
    });

    const result = await runBusinessOp({
      executionId: verification.executionId,
      verification,
    });
    return { verification, result };
  }

  return { enforce };
}

export interface ExpressLikeRequest {
  method: string;
  path?: string;
  originalUrl?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
  params?: Record<string, string>;
  query?: Record<string, unknown>;
  sentinelVerification?: VerifyCapabilityResponse;
}

export interface ExpressLikeResponse {
  status(code: number): ExpressLikeResponse;
  json(payload: unknown): unknown;
}

export type ExpressLikeNext = (err?: unknown) => void;

export interface ExpressPepMiddlewareSpec {
  actionCategory: ActionCategory;
  toolName: string;
  targetResource: string;
  operationParams?: Record<string, unknown>;
  expectedIssuer?: string;
  expectedAudience?: string;
  expectedOrgId?: string;
  expectedAgentId?: string;
  expectedRequestDigest?: string;
  expectedOperationParamsDigest?: string;
  consume?: boolean;
  capabilityHeaderName?: string;
}

/**
 * Reusable Express.js Route Policy Enforcement Point (PEP) middleware.
 *
 * Verifies Ed25519 capability signature, issuer, audience, tenant, tool/resource scope,
 * operationParamsDigest, revocation status, and single-use consumption BEFORE calling `next()`.
 * Always fails closed (401/403/409/503) so unauthorized requests never reach route handlers.
 */
export function createExpressPepMiddleware<TReq extends ExpressLikeRequest = ExpressLikeRequest>(
  pep: ProtectedResourcePepHandle,
  resolveSpec: (req: TReq) => ExpressPepMiddlewareSpec | Promise<ExpressPepMiddlewareSpec>,
  defaults?: {
    expectedIssuer?: string;
    expectedAudience?: string;
    expectedOrgId?: string;
  }
) {
  return async (req: TReq, res: ExpressLikeResponse, next: ExpressLikeNext): Promise<void> => {
    try {
      const spec = await resolveSpec(req);
      const verification = await pep.verifyIncomingHeaders(req.headers, {
        expectedIssuer: spec.expectedIssuer ?? defaults?.expectedIssuer,
        expectedAudience: spec.expectedAudience ?? defaults?.expectedAudience,
        expectedOrgId: spec.expectedOrgId ?? defaults?.expectedOrgId,
        expectedActionCategory: spec.actionCategory,
        expectedToolName: spec.toolName,
        expectedTargetResource: spec.targetResource,
        expectedRequestDigest: spec.expectedRequestDigest,
        expectedOperationParamsDigest: spec.expectedOperationParamsDigest,
        expectedOperationParams: spec.operationParams,
        expectedAgentId: spec.expectedAgentId,
        consume: spec.consume ?? true,
        capabilityHeaderName: spec.capabilityHeaderName,
      });
      req.sentinelVerification = verification;
      next();
    } catch (err) {
      if (err instanceof SentinelClientError) {
        res.status(err.status).json({
          verified: false,
          code: err.code,
          error: err.message,
          ...(err.correlationId ? { correlationId: err.correlationId } : {}),
        });
        return;
      }
      res.status(503).json({
        verified: false,
        code: 'PEP_ENFORCEMENT_UNAVAILABLE',
        error: err instanceof Error ? err.message : 'Protected resource PEP failed closed.',
      });
    }
  };
}
