// @table:transitions object=MemberBinding module=v2_members initial=unbound
export const MEMBER_BINDING_TRANSITIONS = Object.freeze([
  { from: "unbound", op: "bind_session", guard: "expected_generation_zero_and_host_reachable", to: "bound", emit: "generation_incremented" },
  { from: "bound", op: "rebind_session", guard: "expected_generation_matches_and_host_reachable", to: "bound", emit: "generation_incremented" },
  { from: "bound", op: "restore_binding", guard: "expected_generation_matches_and_machine_matches", to: "bound", emit: "binding_verified" },
]);
