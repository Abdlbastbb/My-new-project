# SENTINEL Firestore Security Specification

## 1. Data Invariants
1. **Organization Isolation**: Every agent, policy, event, approval, alert, audit log, and integration document belongs to a single `/organizations/{orgId}` parent and stores matching `orgId` and `ownerUid`.
2. **PII Isolation**: User profiles (`/users/{userId}`) and organization member emails are readable only by the owning user or verified organization admins.
3. **Immutable Audit Logs**: Documents in `/organizations/{orgId}/auditLogs/{logId}` can only be created by verified org members and can never be updated or deleted (`allow update, delete: if false;`).
4. **Terminal Approval Locking**: Once an approval request transitions from `pending` to `approved` or `rejected`, non-admin members cannot mutate or reopen it.
5. **Email Verification Mandate**: All authenticated write operations require `request.auth.token.email_verified == true`.
6. **Temporal Integrity**: `createdAt` must equal `request.time` on creation and remain immutable on updates; `updatedAt` must equal `request.time` on updates.
7. **ID & Payload Bounds**: Every document ID matches `^[a-zA-Z0-9_\-]+$` (`<= 128` chars), and every string and array field enforces strict length limits.
8. **Server-Signed Evidence Restriction & Receipt Format**: Client Firestore audit log writes cannot supply server-only `entryMac`, `canonicalVersion: 2`, `executionId`, `requestDigest`, `resultDigest`, or `executionReceipt` fields, and `prevHash`/`entryHash` must be valid 64-character lowercase hex digests. Approval transitions out of `pending` require `decidedByUid == request.auth.uid` (unless expiring) within `expiresAtMs`, and `approved -> executed` requires an authentic `^rcp_[0-9a-f]{12}$` receipt.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated Write**: Creating an agent with `request.auth == null` -> `PERMISSION_DENIED`.
2. **Unverified Email Write**: Creating an organization with `email_verified: false` -> `PERMISSION_DENIED`.
3. **Cross-Tenant Read/Write**: User A attempting to read or write `/organizations/org_b/agents/agt_1` -> `PERMISSION_DENIED`.
4. **Role Self-Escalation**: A viewer attempting to update their `/organizations/{orgId}/members/{uid}` doc `role` from `viewer` to `admin` -> `PERMISSION_DENIED`.
5. **Shadow Field Injection**: Creating an agent with extra undocumented key `isSystemBypass: true` -> `PERMISSION_DENIED`.
6. **ID Poisoning**: Creating `/organizations/org_1/agents/a...2000chars` -> `PERMISSION_DENIED`.
7. **Client Timestamp Spoofing**: Creating an audit log with a backdated `createdAt` (`!= request.time`) -> `PERMISSION_DENIED`.
8. **Audit Log Tampering**: Attempting `update` or `delete` on `/organizations/{orgId}/auditLogs/{logId}` -> `PERMISSION_DENIED`.
9. **Approval Terminal Override**: Re-setting an already `approved` approval back to `pending` as an operator -> `PERMISSION_DENIED`.
10. **PII Blanket List**: Listing `/users` to scrape all emails -> `PERMISSION_DENIED`.
11. **Array Flood**: Creating an event with 50 `riskReasons` (> 10 max) -> `PERMISSION_DENIED`.
12. **Owner Spoofing**: Creating an organization with `ownerId: "victim_uid"` while authenticated as `"attacker_uid"` -> `PERMISSION_DENIED`.
13. **Forged Server Audit Evidence**: Client creating an audit log with `entryMac`, `canonicalVersion: 2`, or `executionReceipt` -> `PERMISSION_DENIED`.
14. **Forged Approval Receipt or Decider UID**: Transitioning an approval with a malformed `executionReceipt` or spoofed `decidedByUid != request.auth.uid` -> `PERMISSION_DENIED`.
