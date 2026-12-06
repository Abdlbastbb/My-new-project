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

## Paddle Billing Configuration (Sandbox & Production)

SENTINEL integrates official **Paddle Billing** (`@paddle/paddle-node-sdk` on the server + `@paddle/paddle-js` overlay on the frontend):

1. Set `BILLING_PROVIDER=paddle` (default) and `PADDLE_ENV=sandbox` during Sandbox integration.
2. Configure Sandbox-matching credentials in server environment variables (never commit secrets or mix Sandbox/Live keys):
   - `PADDLE_API_KEY` (`pdl_sdbx_apikey_...` for Sandbox)
   - `PADDLE_CLIENT_TOKEN` (`test_...` for Sandbox Paddle.js overlay)
   - `PADDLE_WEBHOOK_SECRET` (`pdl_ntfset_...` Sandbox webhook endpoint secret)
   - `PADDLE_PRICE_STARTER_MONTHLY`, `PADDLE_PRICE_PRO_MONTHLY`, `PADDLE_PRICE_PRO_ANNUAL`, `PADDLE_PRICE_COMPANY_ANNUAL` (`pri_...`)
   - Optional 7-day Company trial (disabled by default): `PADDLE_COMPANY_TRIAL_APPROVED=true` and `PADDLE_COMPANY_TRIAL_DAYS=7`
3. In Paddle Sandbox Dashboard -> Developer Tools -> Notifications, point the HTTPS webhook destination to:
   - `https://<your-control-plane-origin>/api/v1/billing/webhooks/paddle`
4. Verify mapped Price IDs via **Verify Paddle Catalog** in Billing (`GET /api/v1/billing/paddle/verify`), complete a Sandbox checkout + webhook delivery, and only set `PADDLE_ENV=production`, live credentials, `PADDLE_PRICES_CONFIRMED=true`, `PADDLE_LIVE_APPROVED=true`, and `PADDLE_CHECKOUT_ENABLED=true` once approved for Live.

## Deployment Architecture (Unified Node.js Server vs Static Hosting)

- `server.ts` serves both the built SPA (`dist/`) and `/api/v1/*` control-plane / billing / webhook routes in a persistent Node.js Express process.
- Static-only CDN hosts (such as Netlify static hosting without a Node backend) **cannot** serve `/api/v1/billing/webhooks/paddle`, checkout creation, or gateway persistence directly; if hosting the frontend on Netlify, proxy `/api/*` and `/.well-known/*` to a persistent `server.ts` backend (Cloud Run / VM / container with persistent disk volume at `SENTINEL_GATEWAY_STATE_PATH`).

## Cloud Firestore & Security Rules
- Tenant control-plane records are stored in Cloud Firestore (`firebase-blueprint.json`, `firestore.rules`). Client direct writes to `/organizations/{orgId}/subscriptions` and `/invoices` are blocked (`allow write: if false`).
- Ensure `firestore.rules` is deployed (`firebase deploy --only firestore:rules`) when modifying tenant collections. Note that `agents.credentialExpiresAtMs` must be either omitted (`deleteField()`) or a non-negative `number` to satisfy `firestore.rules`.

## Backups & Export
- Gateway snapshots persist atomically (`tmp + rename`) on state mutations.
- Operators can export portable sanitized tenant archives (`apiKeyHash` stripped, secrets redacted) via **Workspace Settings -> Export Organization Archive**.
