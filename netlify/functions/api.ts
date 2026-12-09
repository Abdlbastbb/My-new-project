import { connectLambda } from '@netlify/blobs';
import type { Handler } from '@netlify/functions';
import serverless from 'serverless-http';
import { createSentinelApp, hydrateSharedBillingAndConfig } from '../../server.ts';

let cachedExpressHandler: ReturnType<typeof serverless> | null = null;
let appInitPromise: Promise<ReturnType<typeof serverless>> | null = null;

const WELL_KNOWN_FILENAMES = new Set([
  'security.txt',
  'sentinel-enforcement-protocol.json',
  'sentinel-jwks.json',
]);

function extractPathnameFromRawUrl(rawUrl?: unknown): string | null {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    return new URL(rawUrl.trim(), 'https://sentinel.local').pathname || null;
  } catch {
    return null;
  }
}

export function normalizeNetlifyPath(rawPath: string, rawUrl?: string): string {
  const pathOnly = typeof rawPath === 'string' ? rawPath.trim() || '/' : '/';
  if (pathOnly.startsWith('/.netlify/functions/api/.well-known/')) {
    return pathOnly.slice('/.netlify/functions/api'.length);
  }
  if (pathOnly.startsWith('/.netlify/functions/api/')) {
    const rest = pathOnly.slice('/.netlify/functions/api'.length);
    const bareRest = rest.startsWith('/') ? rest.slice(1) : rest;
    if (WELL_KNOWN_FILENAMES.has(bareRest)) {
      return `/.well-known/${bareRest}`;
    }
    return rest.startsWith('/api/') ? rest : `/api${rest}`;
  }
  if (pathOnly === '/.netlify/functions/api' || pathOnly === '/' || pathOnly === '') {
    const rawPathname = extractPathnameFromRawUrl(rawUrl);
    if (rawPathname && (rawPathname.startsWith('/api/') || rawPathname.startsWith('/.well-known/'))) {
      return rawPathname;
    }
    if (pathOnly === '/.netlify/functions/api') {
      return '/api/health';
    }
  }
  return pathOnly;
}

function buildQuerySuffix(event: any): string {
  if (typeof event?.rawQuery === 'string' && event.rawQuery.length > 0) {
    return `?${event.rawQuery}`;
  }
  if (typeof event?.rawQueryString === 'string' && event.rawQueryString.length > 0) {
    return `?${event.rawQueryString}`;
  }
  if (event?.multiValueQueryStringParameters && typeof event.multiValueQueryStringParameters === 'object') {
    const sp = new URLSearchParams();
    for (const [k, vals] of Object.entries(event.multiValueQueryStringParameters)) {
      if (Array.isArray(vals)) {
        for (const v of vals) {
          if (typeof v === 'string') sp.append(k, v);
        }
      }
    }
    const qs = sp.toString();
    if (qs) return `?${qs}`;
  }
  if (event?.queryStringParameters && typeof event.queryStringParameters === 'object') {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(event.queryStringParameters)) {
      if (typeof v === 'string') sp.append(k, v);
    }
    const qs = sp.toString();
    if (qs) return `?${qs}`;
  }
  if (typeof event?.rawUrl === 'string' && event.rawUrl.includes('?')) {
    try {
      return new URL(event.rawUrl, 'https://sentinel.local').search || '';
    } catch {
      return '';
    }
  }
  return '';
}

export function hasValidNetlifyBlobsPayload(event: unknown): event is Parameters<typeof connectLambda>[0] {
  if (!event || typeof event !== 'object') return false;
  const candidate = event as { blobs?: unknown; headers?: unknown };
  if (typeof candidate.blobs !== 'string' || !candidate.blobs.trim()) return false;
  if (!candidate.headers || typeof candidate.headers !== 'object') return false;

  try {
    const decoded = Buffer.from(candidate.blobs.trim(), 'base64').toString('utf8');
    const parsed = JSON.parse(decoded) as { url?: unknown; token?: unknown };
    if (!parsed || typeof parsed !== 'object') return false;
    if (typeof parsed.url !== 'string' || !parsed.url.trim()) return false;
    if (typeof parsed.token !== 'string' || !parsed.token.trim()) return false;
    const parsedUrl = new URL(parsed.url.trim());
    return parsedUrl.protocol === 'https:' || parsedUrl.protocol === 'http:';
  } catch {
    return false;
  }
}

async function getServerlessHandler() {
  if (cachedExpressHandler) return cachedExpressHandler;
  if (!appInitPromise) {
    appInitPromise = createSentinelApp({ serveFrontend: false }).then((app) => {
      cachedExpressHandler = serverless(app, {
        request: (req: any, event: any) => {
          const rawPath =
            typeof event?.path === 'string'
              ? event.path
              : typeof event?.rawPath === 'string'
                ? event.rawPath
                : req.url || '/';
          const normalizedPath = normalizeNetlifyPath(rawPath, event?.rawUrl);
          const q = buildQuerySuffix(event);
          req.url = `${normalizedPath}${q}`;
        },
      });
      return cachedExpressHandler;
    });
  }
  return appInitPromise;
}

export const handler: Handler = async (event, context) => {
  context.callbackWaitsForEmptyEventLoop = false;

  if (hasValidNetlifyBlobsPayload(event)) {
    try {
      connectLambda(event);
    } catch {
      // Fall back to local/tmp persistence if Netlify Blobs context initialization fails
    }
  }

  // Normalize event.path and decode base64 body if delivered by Netlify/AWS Lambda
  const incomingPath =
    (typeof event?.path === 'string' && event.path) ||
    (typeof (event as unknown as { rawPath?: unknown })?.rawPath === 'string'
      ? (event as unknown as { rawPath: string }).rawPath
      : '/');
  const normalizedPath = normalizeNetlifyPath(incomingPath, event?.rawUrl);
  const decodedBody =
    event?.isBase64Encoded && typeof event.body === 'string'
      ? Buffer.from(event.body, 'base64').toString('utf8')
      : event?.body ?? null;
  const normalizedEvent = {
    ...event,
    path: normalizedPath,
    body: decodedBody,
    isBase64Encoded: false,
  };

  try {
    await hydrateSharedBillingAndConfig().catch(() => {});
    const expressHandler = await getServerlessHandler();
    const response = await expressHandler(normalizedEvent as any, context as any);
    return response as ReturnType<Handler> extends Promise<infer R> ? R : never;
  } catch (err) {
    console.error(
      JSON.stringify({
        ts: new Date().toISOString(),
        level: 'error',
        service: 'sentinel-netlify-api',
        event: 'serverless_handler_error',
        path: normalizedPath,
        error: err instanceof Error ? err.message : 'Unhandled serverless invocation failure',
      })
    );
    return {
      statusCode: 500,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      },
      body: JSON.stringify({
        code: 'FUNCTION_EXECUTION_ERROR',
        error: 'SENTINEL API function failed while handling request.',
      }),
    };
  }
};
