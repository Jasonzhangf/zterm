// @table:decisions object=Member module=v2_routing
export const ROUTING_ADDRESS_DECISION_ROWS = Object.freeze([
  { state: "resolving_member", fact: "exact_member_id_match", op: "return_resolved_member", escalation: "none" },
  { state: "resolving_member", fact: "unique_group_member_name", op: "return_resolved_member", escalation: "none" },
  { state: "resolving_member", fact: "multiple_name_matches", op: "reject_route_ambiguous", escalation: "specify_member_id" },
  { state: "resolving_member", fact: "no_matching_member", op: "reject_route_not_found", escalation: "verify_group_path" },
]);
