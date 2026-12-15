import { decideRow } from "../../../../../packages/shared/dist/fsm/table-engine.js";

export type BoardTicketErrorFact =
  | "scope_forbidden"
  | "provider_section_degraded"
  | "unexpected_ticket_error";

// @table:decisions object=BoardView module=v2_board
export const BOARD_TICKET_ERROR_ROWS = Object.freeze([
  { state: "reading_goal_tickets", fact: "scope_forbidden" as BoardTicketErrorFact, op: "reject_board_scope", escalation: "abort_query" },
  { state: "reading_goal_tickets", fact: "provider_section_degraded" as BoardTicketErrorFact, op: "degrade_goal_section", escalation: "preserve_other_goals" },
  { state: "reading_goal_tickets", fact: "unexpected_ticket_error" as BoardTicketErrorFact, op: "rethrow_unexpected", escalation: "abort_query" },
]);

export function decideBoardTicketErrorHandling(fact: BoardTicketErrorFact) {
  return decideRow(BOARD_TICKET_ERROR_ROWS, (row) => row.fact === fact);
}
