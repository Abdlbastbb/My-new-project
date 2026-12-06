import { connectLambda } from '@netlify/blobs';
import type { Handler } from '@netlify/functions';
import serverless from 'serverless-http';
import { createSentinelApp, hydrateSharedBillingAndConfig } from '../../server.ts';

let cachedExpressHandler: ReturnType<typeof serverless> | null = null;
let appInitPromise: Promise<ReturnType<typeof serverless>> | null = null;

async function getServerlessHandler() {
  if (cachedExpressHandler) return cachedExpressHandler;
  if (!appInitPromise) {
    appInitPromise = createSentinelApp({ serveFrontend: false }).then((app) => {
      cachedExpressHandler = serverless(app, {
        request: (req: any, event: any) => {
          // Ensure Express routes see /api/* or /.well-known/* regardless of Netlify's /.netlify/functions/api prefix
          const rawPath = typeof event?.path === 'string' ? event.path : req.url || '/';
          if (rawPath.startsWith('/.netlify/functions/api/.well-known/')) {
            req.url = rawPath.replace('/.netlify/functions/api', '');
          } else if (rawPath.startsWith('/.netlify/functions/api/')) {
            const rest = rawPath.slice('/.netlify/functions/api'.length);
            const normalizedPath = rest.startsWith('/api/') ? rest : `/api${rest}`;
            const q = event?.rawQuery ? `?${event.rawQuery}` : '';
            req.url = `${normalizedPath}${q}`;
          } else if (rawPath === '/.netlify/functions/api') {
            req.url = '/api/health';
          }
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

  // Normalize event.path before passing to serverless-http so rawQuery/path match Express routes
  let normalizedEvent = event;
  const incomingPath = event.path || '/';
  if (incomingPath.startsWith('/.netlify/functions/api/.well-known/')) {
    normalizedEvent = {
      ...event,
      path: incomingPath.replace('/.netlify/functions/api', ''),
    };
  } else if (incomingPath.startsWith('/.netlify/functions/api/')) {
    const rest = incomingPath.slice('/.netlify/functions/api'.length);
    normalizedEvent = {
      ...event,
      path: rest.startsWith('/api/') ? rest : `/api${rest}`,
    };
  } else if (incomingPath === '/.netlify/functions/api') {
    normalizedEvent = {
      ...event,
      path: '/api/health',
    };
  }

  await hydrateSharedBillingAndConfig().catch(() => {});
  const expressHandler = await getServerlessHandler();
  const response = await expressHandler(normalizedEvent as any, context as any);
  return response as ReturnType<Handler> extends Promise<infer R> ? R : never;
};
