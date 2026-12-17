import { decideRow } from "../../../../../packages/shared/dist/fsm/table-engine.js";

// @table:permissions module=v2_accounts
export const ACCOUNT_AUTHORITY_PERMISSIONS = Object.freeze([
  { actor: "verified_account", channel: "accounts_port", target: "workspace.access", effect: "allow", guard: "grant_covers_workspace" },
  { actor: "verified_account", channel: "accounts_port", target: "machine.authorize", effect: "allow", guard: "machine_registered_and_active" },
  { actor: "management_grant_holder", channel: "accounts_port", target: "member_identity.manage", effect: "allow", guard: "holds_management_authority" },
]);

export type RelayHttpFact = "auth_rejected" | "not_found" | "validation_error" | "upstream_unavailable";

// @table:decisions object=Account module=v2_accounts
export const RELAY_HTTP_DECISION_ROWS = Object.freeze([
  { state: "relay_exchange", fact: "auth_rejected" as RelayHttpFact, op: "map_invalid_credentials", escalation: "reauthenticate" },
  { state: "relay_exchange", fact: "not_found" as RelayHttpFact, op: "map_not_found", escalation: "verify_target" },
  { state: "relay_exchange", fact: "validation_error" as RelayHttpFact, op: "map_invalid_input", escalation: "caller_fix" },
  { state: "relay_exchange", fact: "upstream_unavailable" as RelayHttpFact, op: "map_relay_unavailable", escalation: "retry_or_fail_closed" },
]);

export function decideRelayHttpCategory(status: number) {
  const fact: RelayHttpFact = status === 401 || status === 403
    ? "auth_rejected"
    : status === 404
      ? "not_found"
      : status >= 400 && status < 500
        ? "validation_error"
        : "upstream_unavailable";
  return decideRow(RELAY_HTTP_DECISION_ROWS, (row) => row.fact === fact);
}

export type AccountsAuthorityOutcomeFact =
  | "malformed_request"
  | "confirmed"
  | "rejected"
  | "failure"
  | "unknown";

// @table:decisions object=Account module=v2_accounts
export const ACCOUNTS_AUTHORITY_OUTCOME_ROWS = Object.freeze([
  { state: "resolving_authority", fact: "malformed_request" as AccountsAuthorityOutcomeFact, op: "accounts.outcome.reject-request", escalation: "caller_fix", status: "rejected_request", executeAuthority: false },
  { state: "resolving_authority", fact: "confirmed" as AccountsAuthorityOutcomeFact, op: "accounts.outcome.confirm", escalation: "none", status: "confirmed", executeAuthority: true },
  { state: "resolving_authority", fact: "rejected" as AccountsAuthorityOutcomeFact, op: "accounts.outcome.reject", escalation: "reauthorize", status: "rejected", executeAuthority: true },
  { state: "resolving_authority", fact: "failure" as AccountsAuthorityOutcomeFact, op: "accounts.outcome.fail", escalation: "inspect_authority", status: "failure", executeAuthority: true },
  { state: "resolving_authority", fact: "unknown" as AccountsAuthorityOutcomeFact, op: "accounts.outcome.unknown", escalation: "fail_closed", status: "unknown", executeAuthority: true },
]);
