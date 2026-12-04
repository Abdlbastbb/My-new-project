# Policy Authoring Guide

Policies are evaluated deterministically in `evaluateGovernanceDecision` (`src/lib/sentinelEngine.ts`) after agent status and least-privilege capability scope checks pass.

## Policy Fields

| Field | Semantics |
|---|---|
| `targetAgentId` | Specific agent ID (e.g. `agt_fin_reconciler`) or `'all'` for all organization agents. |
| `actionCategory` | One of `data_read`, `data_export`, `financial_tx`, `credential_access`, `code_exec`, `external_api`, `system_config`. |
| `effect` | `deny`, `require_approval`, or `allow`. |
| `toolPattern` | Linear glob pattern (`*`, prefix/suffix/substring wildcards) matched against `toolName`. |
| `resourcePattern` | Linear glob pattern matched against `targetResource`. |
| `allowedHoursUtc` | Either `'24/7'` or `'HH:MM-HH:MM'` in UTC (supports midnight wraparound such as `'22:00-02:00'`). Validated strictly by `validateUtcWindowSpec` (fails closed on malformed strings). |
| `maxCostPerCallUsd` | Maximum estimated USD cost before an `allow` rule automatically escalates to `require_approval` (`0` = no per-call cap). |
| `version` | Monotonically increments on policy toggle/update; triggers `409 POLICY_DRIFT_REAUTH_REQUIRED` for stale in-flight executions at `/start`. |

## Precedence Rules
1. Any enabled matching `deny` policy (whether organization-wide or agent-specific) takes immediate precedence over agent-specific `allow` rules.
2. When no `deny` applies, agent-specific policies take precedence over `'all'` policies.
3. Within the winning tier, `deny` > `require_approval` > `allow`.
4. If an `allow` policy matches category/agent/globs but fails `allowedHoursUtc`, evaluation fails closed (`blocked`).
5. Protected categories (`financial_tx`, `data_export`, `credential_access`, `code_exec`, `system_config`, `external_api`) fail closed (`blocked`) if zero policies match.

## Dry-Run Simulation
Use **Permission Policies -> Policy Simulator** or `POST /api/v1/policies/simulate` to inspect `risk.reasons`, `governance.trace.candidatePolicies`, and `explainability` before activating a rule. Invalid `allowedHoursUtc` values in draft policies are rejected with HTTP `400 INVALID_UTC_WINDOW`.
