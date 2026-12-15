import { decideRow } from "../../../../../packages/shared/dist/fsm/table-engine.js";
import type { WriteOperationKind, WriteOperationState } from "./write-operation.ts";

// @table:transitions object=TicketOperation module=v2_tickets initial=pending
export const TICKET_WRITE_OPERATION_TRANSITIONS = Object.freeze([
  { from: "pending", op: "provider_confirm", guard: "provider_returned_id", to: "succeeded", emit: "binding_committed" },
  { from: "pending", op: "provider_reject", guard: "definitive_4xx_error", to: "failed", emit: "operation_failed" },
  { from: "pending", op: "provider_ambiguous", guard: "transport_or_5xx_error", to: "unknown", emit: "reconcile_required" },
  { from: "pending", op: "supersede_state_op", guard: "close_or_reopen_kind", to: "superseded", emit: "operation_superseded" },
  { from: "unknown", op: "manual_reconcile", guard: "has_attribution_evidence", to: "succeeded", emit: "manual_confirmed" },
  { from: "unknown", op: "supersede_state_op", guard: "close_or_reopen_kind", to: "superseded", emit: "operation_superseded" },
]);

// @table:permissions module=v2_tickets
export const TICKET_MUTATION_PERMISSION_ROWS = Object.freeze([
  { actor: "workspace_member", channel: "tickets_port", target: "ticket.read_or_create", effect: "allow", guard: "actor_in_workspace" },
  { actor: "ticket_owner_or_delegate", channel: "tickets_port", target: "ticket.append_report", effect: "allow", guard: "self_or_delegated_reporter" },
  { actor: "reconcile_authorized_member", channel: "tickets_port", target: "ticket.confirm_remote_result", effect: "allow", guard: "holds_reconcile_permission" },
]);

export type SupersedeFact = "state_op_pending_or_unknown" | "non_supersede_eligible";

// @table:decisions object=TicketOperation module=v2_tickets
export const TICKET_SUPERSEDE_DECISION_ROWS = Object.freeze([
  { state: "evaluating_supersede", fact: "state_op_pending_or_unknown" as SupersedeFact, op: "mark_superseded", escalation: "none", eligible: true },
  { state: "evaluating_supersede", fact: "non_supersede_eligible" as SupersedeFact, op: "keep_existing_state", escalation: "none", eligible: false },
]);

export function isSupersedeEligible(kind: WriteOperationKind, state: WriteOperationState): boolean {
  const isStateOp = kind === "close" || kind === "reopen";
  const isOpenOutcome = state === "pending" || state === "unknown";
  const fact: SupersedeFact = isStateOp && isOpenOutcome
    ? "state_op_pending_or_unknown"
    : "non_supersede_eligible";
  return decideRow(TICKET_SUPERSEDE_DECISION_ROWS, (row) => row.fact === fact).eligible;
}
