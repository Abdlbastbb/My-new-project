# Quickstart Guide

Run and verify SENTINEL locally in minutes using an isolated local workspace.

## 1. Prerequisites

- Node.js 20+ (tested on container Node runtime)
- Dependencies installed (`npm install`)

## 2. Start the Control Plane

```bash
npm run dev
```

The Express + Vite middleware server binds port `3000` (`http://localhost:3000`).

Health check:

```bash
curl -s http://localhost:3000/api/health
```

## 3. Open the Operational Console

Navigate to `http://localhost:3000/?autostart=1` to enter the local Enterprise Demo Sandbox (`org_demo_sentinel`, admin role), or sign in via Firebase Authentication if configured.

## 4. Run the End-to-End PEP Agent Example

With the local server running on port `3000`:

```bash
SENTINEL_URL=http://localhost:3000 npx --yes tsx examples/nodejs-pep-resource-agent.ts
```

This script spins up an ephemeral HTTP Protected Resource protected by `createProtectedResourcePep` and verifies:
- Missing capability tokens are rejected (`401 MISSING_CAPABILITY_TOKEN`) with zero ledger mutations.
- Forged capability tokens are rejected (`401/403`) with zero ledger mutations.
- Blocked categories (`credential_access`) are halted at `/api/v1/gateway/executions` (`403`) before touching the callback.
- Authorized executions forward a single-use `x-sentinel-capability` header, mutate once, and block replay attempts (`409 CAPABILITY_REPLAY_DETECTED`).

## 5. Inspect in Console

Open **Execution History** in the console UI to inspect the new execution record in **Protected Executions & Capability Token Lifecycle**, including `capabilityState: CONSUMED`, `policyVersion`, `executionReceipt`, and `requestDigest -> resultDigest` without any raw HMAC token exposure.
