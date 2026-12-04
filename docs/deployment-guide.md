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

## Cloud Firestore & Security Rules
- Tenant control-plane records are stored in Cloud Firestore (`firebase-blueprint.json`, `firestore.rules`).
- Ensure `firestore.rules` is deployed (`firebase deploy --only firestore:rules`) when modifying tenant collections. Note that `agents.credentialExpiresAtMs` must be either omitted (`deleteField()`) or a non-negative `number` to satisfy `firestore.rules`.

## Backups & Export
- Gateway snapshots persist atomically (`tmp + rename`) on state mutations.
- Operators can export portable sanitized tenant archives (`apiKeyHash` stripped, secrets redacted) via **Workspace Settings -> Export Organization Archive**.
