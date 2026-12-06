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

## PayPal Business Subscriptions Configuration (Sandbox & Production)

SENTINEL integrates official **PayPal Business Subscriptions** (PayPal Subscriptions REST API v1 on the server + `@paypal/paypal-js` Subscriptions buttons on the frontend):

1. Set `BILLING_PROVIDER=paypal`, `BILLING_DEFAULT_CURRENCY=USD`, and `PAYPAL_ENVIRONMENT=sandbox` during Sandbox integration.
2. Configure PayPal REST credentials and Subscription Plan IDs in server environment variables (never commit `PAYPAL_CLIENT_SECRET` or mix Sandbox/Live credentials):
   - `PAYPAL_CLIENT_ID` (public Client ID matching the active environment)
   - `PAYPAL_CLIENT_SECRET` (server-only REST secret)
   - `PAYPAL_WEBHOOK_ID` (PayPal Developer Dashboard webhook ID for `/v1/notifications/verify-webhook-signature`)
   - `PAYPAL_PLAN_STARTER_MONTHLY`, `PAYPAL_PLAN_PRO_MONTHLY`, `PAYPAL_PLAN_PRO_ANNUAL`, `PAYPAL_PLAN_COMPANY_ANNUAL` (`P-...` recurring Subscription Plan IDs)
   - Optional 7-day Company trial (disabled by default): `PAYPAL_COMPANY_TRIAL_APPROVED=true` and `PAYPAL_COMPANY_TRIAL_DAYS=7`
   - Explicit checkout activation switch: `PAYPAL_CHECKOUT_ENABLED=true`
3. In PayPal Developer Dashboard -> Apps & Credentials -> Webhooks, point the HTTPS webhook destination to:
   - `https://<your-control-plane-origin>/api/v1/billing/webhooks/paypal`
   - Subscribe to `BILLING.SUBSCRIPTION.CREATED`, `BILLING.SUBSCRIPTION.ACTIVATED`, `BILLING.SUBSCRIPTION.UPDATED`, `BILLING.SUBSCRIPTION.CANCELLED`, `BILLING.SUBSCRIPTION.SUSPENDED`, `BILLING.SUBSCRIPTION.EXPIRED`, `PAYMENT.SALE.COMPLETED`, `PAYMENT.SALE.DENIED`, and `PAYMENT.SALE.REFUNDED`.
4. Verify mapped Plan IDs via **Verify PayPal Plans** in Billing (`GET /api/v1/billing/paypal/catalog-check`), complete a Sandbox checkout + webhook delivery, set `PAYPAL_SANDBOX_TESTED=true`, and switch to `PAYPAL_ENVIRONMENT=production` with matching Live credentials and Live `P-...` Plan IDs when launching Live.

## Deployment Architecture (Unified Node.js Server vs Static Hosting)

- `server.ts` serves both the built SPA (`dist/`) and `/api/v1/*` control-plane / billing / webhook routes in a persistent Node.js Express process.
- Static-only CDN hosts (such as `https://sentinelsoftware.netlify.app/` without a Node backend) **cannot** execute `/api/v1/billing/webhooks/paypal`, server-side PayPal OAuth/subscription verification, or gateway persistence directly; when hosting the SPA on Netlify, proxy `/api/*` and `/.well-known/*` to a persistent `server.ts` backend (Cloud Run / VM / container with persistent disk volume at `SENTINEL_GATEWAY_STATE_PATH`).

## Cloud Firestore & Security Rules
- Tenant control-plane records are stored in Cloud Firestore (`firebase-blueprint.json`, `firestore.rules`). Client direct writes to `/organizations/{orgId}/subscriptions` and `/invoices` are blocked (`allow write: if false`).
- Ensure `firestore.rules` is deployed (`firebase deploy --only firestore:rules`) when modifying tenant collections. Note that `agents.credentialExpiresAtMs` must be either omitted (`deleteField()`) or a non-negative `number` to satisfy `firestore.rules`.

## Backups & Export
- Gateway snapshots persist atomically (`tmp + rename`) on state mutations.
- Operators can export portable sanitized tenant archives (`apiKeyHash` stripped, secrets redacted) via **Workspace Settings -> Export Organization Archive**.
