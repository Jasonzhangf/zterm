import { decideRow } from "../../../../../packages/shared/dist/fsm/table-engine.js";

// @table:transitions object=MachineLink module=v2_connections initial=connecting
export const MACHINE_LINK_TRANSITIONS = Object.freeze([
  { from: "connecting", op: "verify_handshake", guard: "peer_identity_verified", to: "connected", emit: "link_ready" },
  { from: "connecting", op: "fail_handshake", guard: "transport_or_identity_failed", to: "failed", emit: "link_error" },
  { from: "connected", op: "close_own_link", guard: "caller_owns_generation", to: "closed", emit: "link_closed" },
  { from: "connected", op: "detect_disconnect", guard: "transport_dropped", to: "failed", emit: "link_dropped" },
]);

export type GenerationFenceFact = "generation_matches" | "generation_superseded";

// @table:decisions object=MachineLink module=v2_connections
export const LINK_GENERATION_FENCE_ROWS = Object.freeze([
  { state: "active_link", fact: "generation_matches" as GenerationFenceFact, op: "accept_generation", escalation: "none", accepted: true },
  { state: "active_link", fact: "generation_superseded" as GenerationFenceFact, op: " fence_stale_callback", escalation: "discard_callback", accepted: false },
]);

export function evaluateGenerationFence(currentGeneration: number, callbackGeneration: number): boolean {
  const fact: GenerationFenceFact = currentGeneration === callbackGeneration
    ? "generation_matches"
    : "generation_superseded";
  return decideRow(LINK_GENERATION_FENCE_ROWS, (row) => row.fact === fact).accepted;
}
