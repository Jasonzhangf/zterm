import { decideRow } from "../../../../../packages/shared/dist/fsm/table-engine.js";
import type { DurableStage } from "./receipt.ts";

export const DURABLE_STAGE_RANK: Readonly<Record<DurableStage, number>> = Object.freeze({
  accepted: 0,
  "remote-stored": 1,
  "host-delivered": 2,
  consumed: 3,
});

// @table:transitions object=MessageReceipt module=v2_delivery initial=accepted
export const DELIVERY_RECEIPT_TRANSITIONS = Object.freeze([
  { from: "accepted", op: "record_remote_stored", guard: "stage_advances", to: "remote-stored", emit: "receipt_confirmed" },
  { from: "accepted", op: "record_host_delivered", guard: "stage_advances", to: "host-delivered", emit: "receipt_confirmed" },
  { from: "accepted", op: "record_consumed", guard: "stage_advances", to: "consumed", emit: "receipt_confirmed" },
  { from: "remote-stored", op: "record_host_delivered", guard: "stage_advances", to: "host-delivered", emit: "receipt_confirmed" },
  { from: "remote-stored", op: "record_consumed", guard: "stage_advances", to: "consumed", emit: "receipt_confirmed" },
  { from: "host-delivered", op: "record_consumed", guard: "stage_advances", to: "consumed", emit: "receipt_confirmed" },
]);

export type DeliveryEvidenceFact =
  | "identity_mismatch"
  | "strong_stage_advance"
  | "strong_stage_stale_or_equal"
  | "error_outcome_update"
  | "weak_evidence_ignored";

// @table:decisions object=MessageReceipt module=v2_delivery
export const DELIVERY_EVIDENCE_DECISION_ROWS = Object.freeze([
  { state: "evaluating_evidence", fact: "identity_mismatch" as DeliveryEvidenceFact, op: "reject_mismatch", escalation: "caller_verify_ref" },
  { state: "evaluating_evidence", fact: "strong_stage_advance" as DeliveryEvidenceFact, op: "advance_stage_confirmed", escalation: "none" },
  { state: "evaluating_evidence", fact: "strong_stage_stale_or_equal" as DeliveryEvidenceFact, op: "ignore_evidence", escalation: "none" },
  { state: "evaluating_evidence", fact: "error_outcome_update" as DeliveryEvidenceFact, op: "record_error_outcome", escalation: "preserve_durable_stage" },
  { state: "evaluating_evidence", fact: "weak_evidence_ignored" as DeliveryEvidenceFact, op: "ignore_evidence", escalation: "none" },
]);

export function decideReceiptEvidenceAction(fact: DeliveryEvidenceFact) {
  return decideRow(DELIVERY_EVIDENCE_DECISION_ROWS, (row) => row.fact === fact);
}
