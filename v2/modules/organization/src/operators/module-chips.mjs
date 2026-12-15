import { bindTypedChips, chip } from "../../../../../packages/shared/dist/fsm/chips.js";

export const V2_ORGANIZATION_ASSIGN_CHIP = bindTypedChips(
  "v2.organization.manager_assign",
  "assign_input",
  "admitted_assignment",
  [
    chip("verify_workspace_scope", "assign_input", "validated", "Read", (_ctx, payload) => {
      if (!payload || typeof payload !== "object") {
        throw new TypeError("v2.organization.manager_assign: object payload required");
      }
      return payload;
    }),
    chip("prevent_self_cycle", "validated", "admitted_assignment", "Pure", (_ctx, payload) => ({
      ...payload,
    })),
  ],
);
