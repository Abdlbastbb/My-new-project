# SENTINEL — Project Context

**Identity:** The Trust and Execution Security Infrastructure for Autonomous Systems  
**Core Principle:** `NO VALID AUTHORITY. NO EXECUTION.`  
**Protocol Standard:** `SOEP-1.0` (SENTINEL Open Enforcement Protocol)

## What SENTINEL Is
SENTINEL governs sensitive actions performed by autonomous AI agents and automated software through:
1. **Organization-Scoped Policy & Identity Control Plane**: Firebase Authentication + RBAC (`viewer` < `operator` < `admin`), tenant isolation (`orgId`), agent identity credentials (`snt_*`), audience-restricted Service Identities (`snt_srv_*`), monotonic scoped delegation, fail-closed protected categories, risk scoring, and human-in-the-loop approval workflows.
2. **Cryptographic Authority Engine (`sentinel-cap+jwt`)**: Short-lived asymmetric Ed25519 (`EdDSA`) capability tokens issued by `CryptographicKeyProvider`, bound to `iss`, `aud`, `sub`, `execId`, `orgId`, `actionCategory`, `toolName`, `targetResource`, `policyVersion`, canonical `requestDigest`, and sorted-JSON SHA-256 `operationParamsDigest`. Supports key rotation, `kid` revocation, individual `jti` revocation, and atomic single-use claim enforcement (`AtomicFileCapabilityConsumptionStore`).
3. **Universal Protected Resource Enforcement (PEP)**: Reusable SDK & Express middleware (`createProtectedResourcePep`, `createExpressPepMiddleware`, `createRestApiPepGuard`, `createDatabaseOperationGuard`, `createFileExportGuard`, `createFinancialTransactionGuard`, `createBusinessOperationGuard`) plus reference Express PEP service (`server/pep/referencePepService.ts`) ensuring unauthorized, tampered, expired, revoked, or replayed requests fail closed before resource mutations occur.
4. **Tamper-Evident Audit & Verifiable Execution Evidence**: Canonical JSON v2 SHA-256 hash-chained audit logs signed with server HMAC-SHA256 (`entryMac`), `AuditAnchorProvider` receipts, exportable evidence bundles (`GET /api/v1/audit/evidence/:executionId`), and cryptographic verification (`POST /api/v1/audit/evidence/verify`).

## Preserved Runtime Stack
- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS v4 (Midnight SOC dark theme), Firebase SDK.
- **Backend**: Express + TypeScript (`server.ts`, Node.js/npm via `tsx`), Firebase Admin SDK / Firestore persistence, SOEP-1.0 runtime gateway.
