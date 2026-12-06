# Deployment Guide

SENTINEL runs as a unified Node.js + Express + Vite/SPA service (`server.ts`) listening on `PORT` (default `3000`).

## Build & Start Commands

```bash
npm install
npm run lint
npm run build
NODE_ENV=production npm start
```

## Required & Recommended Environment Variables

See `.env.example` for template entries (never commit secrets):

| Variable | Production Recommendation | Notes |
|---|---|---|
| `PORT` | `3000` | Express server listen port. |
| `SENTINEL_CAPABILITY_SECRET` | Strong 32+ byte random secret | Signs/verifies HMAC capability tokens & server audit MACs (`entryMac`). Without it in non-test environments, ephemeral process-local random secret is generated on boot (invalidating in-flight capability tokens across restarts). |
| `SENTINEL_WEBHOOK_SIGNING_SECRET` | Strong 32+ byte random secret | Signs outbound webhook deliveries (`X-Sentinel-Webhook-Signature`). |
| `SENTINEL_ALLOW_DEMO_AUTH` | `"false"` | Defaults to `false` when `NODE_ENV=production`. Must never be `"true"` in production tenants. |
| `SENTINEL_REQUIRE_SIGNED_REQUESTS` | `"true"` | Enforces `x-sentinel-timestamp`, `x-sentinel-nonce`, and `x-sentinel-signature` on all agent API calls. |
| `SENTINEL_GATEWAY_STATE_PATH` | Persistent volume path | Atomic snapshot target for runtime executions, nonces, dedupe keys, audit chains, and DLQ (default `.sentinel-runtime/gateway-state.json`). |
| `APP_URL` | Public HTTPS origin | Canonical service URL metadata. |

## PayPal Business Subscriptions Configuration (Sandbox & LIVE Production)

SENTINEL integrates official **PayPal Business Subscriptions** (PayPal Subscriptions REST API v1 on the server + `@paypal/paypal-js` Subscriptions buttons on the frontend):

1. Configure server-only PayPal REST credentials in Netlify / server environment variables (never commit `PAYPAL_CLIENT_SECRET` or expose secrets client-side):
   - `PAYPAL_CLIENT_ID` (public Client ID matching the active environment)
   - `PAYPAL_CLIENT_SECRET` (server-only REST secret)
   - `PAYPAL_ENVIRONMENT` (`production` for LIVE Netlify deploys; automatically defaults to `production` when `NETLIFY=true` and `PAYPAL_CLIENT_ID` is present)
   - `PAYPAL_WEBHOOK_ID` (PayPal webhook ID for `/v1/notifications/verify-webhook-signature`, or auto-registered via `POST /api/v1/billing/paypal/register-webhook`)
   - `PAYPAL_PLAN_STARTER_MONTHLY`, `PAYPAL_PLAN_PRO_MONTHLY`, `PAYPAL_PLAN_PRO_ANNUAL`, `PAYPAL_PLAN_COMPANY_ANNUAL` (`P-...` recurring Subscription Plan IDs, or auto-discovered/provisioned against your PayPal merchant catalog)
   - Optional 7-day Company trial (disabled by default): `PAYPAL_COMPANY_TRIAL_APPROVED=true` and `PAYPAL_COMPANY_TRIAL_DAYS=7`
   - Checkout kill-switch: `PAYPAL_CHECKOUT_ENABLED` (`true` or `false`; automatically activates in Netlify `production` once credentials, webhook ID, and all 4 Plan IDs are verified)
2. Ensure the PayPal webhook destination points to your public HTTPS endpoint:
   - `https://<your-control-plane-origin>/api/v1/billing/webhooks/paypal`
   - Subscribe to `BILLING.SUBSCRIPTION.CREATED`, `BILLING.SUBSCRIPTION.ACTIVATED`, `BILLING.SUBSCRIPTION.RE-ACTIVATED`, `BILLING.SUBSCRIPTION.UPDATED`, `BILLING.SUBSCRIPTION.CANCELLED`, `BILLING.SUBSCRIPTION.SUSPENDED`, `BILLING.SUBSCRIPTION.EXPIRED`, `BILLING.SUBSCRIPTION.PAYMENT.FAILED`, `PAYMENT.SALE.COMPLETED`, `PAYMENT.SALE.DENIED`, and `PAYMENT.SALE.REFUNDED`.
3. Workspace admins can run **Verify PayPal Plans** (`GET /api/v1/billing/paypal/catalog-check`), **Provision Missing Plans** (`POST /api/v1/billing/paypal/provision-plans`), and **Register Webhook** (`POST /api/v1/billing/paypal/register-webhook`) directly from **Billing & Subscription -> Invoices & Plan Mapping** using the configured server credentials.

## Deployment Architecture (Netlify Functions + Netlify Blobs vs Unified Node.js)

- **Netlify Full-Stack (`netlify.toml` + `netlify/functions/api.ts`)**:
  - Builds the SPA (`npm run build` -> `dist/`) and bundles `netlify/functions/api.ts` (`esbuild`), which wraps `createSentinelApp({ serveFrontend: false })` via `serverless-http`.
  - Redirects `/api/*` and `/.well-known/*` directly to `/.netlify/functions/api/:splat` (`status = 200`, `force = true`) and falls back SPA routes to `/index.html`.
  - Persists subscriptions, invoices, checkout sessions, processed webhook idempotency keys, provider lookup indexes (`providerSubscriptionId -> orgId`), and dynamic catalog/webhook configuration durably across stateless Lambda invocations using **Netlify Blobs** (`@netlify/blobs` with `strong` consistency).
- **Standalone Persistent Node.js (`server.ts`)**:
  - Serves both the SPA and `/api/v1/*` directly (`NODE_ENV=production npm start`) with atomic file snapshots at `SENTINEL_GATEWAY_STATE_PATH`.

## Cloud Firestore & Security Rules
- Tenant control-plane records are stored in Cloud Firestore (`firebase-blueprint.json`, `firestore.rules`). Client direct writes to `/organizations/{orgId}/subscriptions` and `/invoices` are blocked (`allow write: if false`).
- Ensure `firestore.rules` is deployed (`firebase deploy --only firestore:rules`) when modifying tenant collections. Note that `agents.credentialExpiresAtMs` must be either omitted (`deleteField()`) or a non-negative `number` to satisfy `firestore.rules`.

## Backups & Export
- Gateway snapshots persist atomically (`tmp + rename`) on state mutations alongside Netlify Blobs on serverless deployments.
- Operators can export portable sanitized tenant archives (`apiKeyHash` stripped, secrets redacted) via **Workspace Settings -> Export Organization Archive**.
