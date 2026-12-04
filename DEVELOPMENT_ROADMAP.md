# SENTINEL — Development Roadmap

## Completed Foundations
- Node.js/npm + Express + Vite + React 19 + Firebase Auth/Firestore unified control plane (`SOEP-1.0`).
- Ed25519 asymmetric capability tokens (`sentinel-cap+jwt`), canonical sorted-JSON SHA-256 argument binding, JWKS discovery/rotation/revocation, Service Identities (`snt_srv_*`), and monotonic scoped delegation.
- `AtomicFileCapabilityConsumptionStore` with POSIX `O_CREAT | O_EXCL` single-use claim enforcement, individual `jti` revocation, and `EXECUTING -> CANCELLED` atomic JTI invalidation.
- `CryptographicKeyProvider` & distributed infrastructure interfaces (`DistributedCoordinator`, `AuditAnchorProvider`, etc.) with fail-closed KMS/HSM error behavior (`503 KMS_NOT_CONFIGURED` / `HSM_NOT_CONFIGURED`).
- Reusable Express PEP middleware (`createExpressPepMiddleware`), domain guards, and `referencePepService` with confined FS exports and transactional ledger/DB persistence.
- End-to-end cryptographic evidence verification (`POST /api/v1/audit/evidence/verify`) and Enterprise Console UI visibility.

## Next Infrastructure Milestones (Requires External Cloud Credentials)
1. **Distributed Backend Adapters**: Implement Redis (`SET NX PX` / Lua) or PostgreSQL (`UNIQUE` constraint + advisory locks) adapters for `CapabilityConsumptionStore` and `DistributedCoordinator` for multi-replica horizontal scaling.
2. **External KMS / HSM Transport**: Implement GCP Cloud KMS / AWS KMS / PKCS#11 HSM signing backend behind `CryptographicKeyProvider` so `hardwareBacked: true` and hardware attestation claims are externally verifiable.
3. **External WORM Audit Anchoring**: Connect `AuditAnchorProvider` to S3 Object Lock, AWS QLDB, or an immutable transparency log for independent third-party WORM retention (`immutableWormBacked: true`).
4. **Workload mTLS / VPC Admission**: Add documented Terraform/Kubernetes network policy templates demonstrating PEP-only downstream DB/IAM network access.
