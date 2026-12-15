import { bindTypedChips, chip } from "../../../../../packages/shared/dist/fsm/chips.js";

export const V2_ROUTING_RESOLVE_CHIP = bindTypedChips(
  "v2.routing.member_target_resolve",
  "route_query",
  "resolved_route",
  [
    chip("verify_member_lookup", "route_query", "validated", "Read", (_ctx, payload) => {
      if (!payload || typeof payload !== "object") {
        throw new TypeError("v2.routing.member_target_resolve: object payload required");
      }
      return payload;
    }),
    chip("select_active_binding", "validated", "resolved_route", "Pure", (_ctx, payload) => ({
      ...payload,
    })),
  ],
);
