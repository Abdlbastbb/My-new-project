# Coordinated Security Vulnerability Disclosure Policy

## 1. Public Security Metadata Endpoint

SENTINEL serves an RFC 9116 disclosure file directly from the control plane at:

- `GET /.well-known/security.txt`

Configure the operator security reporting address via environment variable:

```bash
SENTINEL_SECURITY_CONTACT=mailto:security@yourdomain.com
```

If `SENTINEL_SECURITY_CONTACT` is not set, `/.well-known/security.txt` renders `mailto:[SECURITY_CONTACT_TO_CONFIGURE]` so unconfigured instances never advertise a fabricated address.

## 2. How to Report a Security Issue

- **Primary Contact**: `[OWNER TO COMPLETE / configured via SENTINEL_SECURITY_CONTACT]`
- **PGP Encryption Fingerprint**: `[OWNER TO COMPLETE — Optional]`
- **Expected Acknowledgement Window**: `[OWNER TO COMPLETE — e.g., 48 business hours]`

Please include:
1. Affected endpoint, component, or SDK file (for example `/api/v1/gateway/verify-capability` or `firestore.rules`).
2. Step-by-step reproduction instructions, HTTP traces, or proof-of-concept script.
3. Expected vs. observed security boundary behavior.

## 3. In-Scope Security Guarantees

Security reports are especially welcome for issues affecting:
- Cross-tenant isolation (`ownerUid` / `orgId` boundaries in `server.ts` or `firestore.rules`)
- Replay protection (`jti` single-use consumption, `event_id` deduplication, `x-sentinel-nonce` enforcement)
- Ed25519 capability signature, parameter digest (`operationParamsDigest`), audience, or key-revocation enforcement
- Policy drift or two-stage human approval bypasses
- Webhook SSRF filtering or audit log hash/MAC chain verification

## 4. Disclosure Guidelines

- Avoid testing against third-party customer workspaces or exhausting shared infrastructure rate limits.
- Allow reasonable time for remediation and release verification before public disclosure.
