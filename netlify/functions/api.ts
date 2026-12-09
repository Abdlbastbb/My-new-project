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

export function normalizeNetlifyPath(rawPath: string): string {
  const pathOnly = rawPath || '/';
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
  if (pathOnly === '/.netlify/functions/api') {
    return '/api/health';
  }
  return pathOnly;
}

async function getServerlessHandler() {
  if (cachedExpressHandler) return cachedExpressHandler;
  if (!appInitPromise) {
    appInitPromise = createSentinelApp({ serveFrontend: false }).then((app) => {
      cachedExpressHandler = serverless(app, {
        request: (req: any, event: any) => {
          const rawPath = typeof event?.path === 'string' ? event.path : req.url || '/';
          const normalizedPath = normalizeNetlifyPath(rawPath);
          const q = event?.rawQuery ? `?${event.rawQuery}` : '';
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

  if (
    event &&
    typeof (event as unknown as { blobs?: unknown }).blobs === 'string' &&
    (event as unknown as { blobs: string }).blobs.length > 0
  ) {
    connectLambda(event as unknown as Parameters<typeof connectLambda>[0]);
  }

  // Normalize event.path and decode base64 body if delivered by Netlify/AWS Lambda
  const incomingPath = event.path || '/';
  const normalizedPath = normalizeNetlifyPath(incomingPath);
  const decodedBody =
    event.isBase64Encoded && typeof event.body === 'string'
      ? Buffer.from(event.body, 'base64').toString('utf8')
      : event.body;
  const normalizedEvent = {
    ...event,
    path: normalizedPath,
    body: decodedBody,
    isBase64Encoded: false,
  };

  await hydrateSharedBillingAndConfig().catch(() => {});
  const expressHandler = await getServerlessHandler();
  const response = await expressHandler(normalizedEvent as any, context as any);
  return response as ReturnType<Handler> extends Promise<infer R> ? R : never;
};
