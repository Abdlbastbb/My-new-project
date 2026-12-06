# Privacy Notice (Template — Operator Must Review & Complete Legal Fields)

> **Status**: Production Release Candidate (`1.0.0-rc.1`) technical data-processing disclosure. Organizational legal entity details marked `[OWNER TO COMPLETE]` must be populated before accepting third-party customer data.

## 1. Data Controller & Contact Details

- **Product**: SENTINEL — Trust & Execution Control Infrastructure
- **Operating Legal Entity**: `[OWNER TO COMPLETE]`
- **Registered Address / Jurisdiction**: `[OWNER TO COMPLETE]`
- **Privacy / DPO Contact Email**: `[OWNER TO COMPLETE]`
- **Effective Date**: `[OWNER TO COMPLETE]`

## 2. Categories of Data Processed by the Software

### 2.1 Operator & Workspace Identity Data
When authenticated with Firebase Auth (Google Sign-In), SENTINEL stores:
- Firebase User ID (`uid`), email address, and display name (`users/{uid}`, `organizations/{orgId}/members/{uid}`).
- Workspace role (`admin`, `operator`, `viewer`).

### 2.2 Agent & Service Credentials
- Plaintext agent API keys (`snt_live_*`) and service identity keys (`snt_svc_*`) are displayed once on creation or rotation and **are not persisted in plaintext**. Only SHA-256 hashes and prefixes are stored.

### 2.3 Telemetry, Governance & Audit Data
- Agent action metadata (`toolName`, `actionCategory`, `targetResource`, token counts, estimated cost).
- Redacted payload summaries (`redactSensitiveData()` masks detected tokens/PII patterns before storage and export).
- Approval decisions, security alerts, risk incidents, and SHA-256 hash-chained + HMAC-signed audit entries.

### 2.4 Billing Records (When Live PayPal Adapter Configured)
- Subscription tier, cadence, trial timestamps, and webhook-verified PayPal billing metadata (no raw cardholder numbers or CVVs are handled or stored by SENTINEL; checkout and recurring billing delegate to **PayPal Business Subscriptions**).

## 3. Infrastructure Sub-Processors & Storage Locations

- **Google Cloud / Firebase Auth & Cloud Firestore**: Operator identity and tenant-isolated workspace records (`firebase-applet-config.json`).
- **Gateway Runtime Host**: Process-local atomic state snapshots (`.sentinel-runtime/gateway-state.json`) and capability JTI claim locks.
- **Operator-Configured Alert Webhooks**: Outbound SSRF-guarded HTTPS webhooks explicitly added by an organization administrator.

## 4. Retention & Export Controls

- Workspace administrators configure audit retention windows in **Organization Settings -> Governance & Privacy Settings** (90–365 days default range).
- Portable sanitized organization archives (`Export Organization Archive`, omitting `apiKeyHash`) and CSV/PDF governance reports can be generated on demand.

## 5. Operator Obligations Before General Availability

1. Complete the `[OWNER TO COMPLETE]` fields above with legal counsel review.
2. Publish your organization's Data Processing Addendum (DPA) and regional hosting disclosures.
3. Configure `SENTINEL_SECURITY_CONTACT` and ensure `firestore.rules` is deployed to the live Firebase project.
