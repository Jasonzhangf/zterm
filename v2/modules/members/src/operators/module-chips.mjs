import { bindTypedChips, chip } from "../../../../../packages/shared/dist/fsm/chips.js";

export const V2_MEMBERS_BINDING_CHIP = bindTypedChips(
  "v2.members.admit_binding",
  "binding_input",
  "admitted_binding",
  [
    chip("verify_member_identity", "binding_input", "validated", "Read", (_ctx, payload) => {
      if (!payload || typeof payload !== "object") {
        throw new TypeError("v2.members.admit_binding: object payload required");
      }
      return payload;
    }),
    chip("enforce_binding_generation", "validated", "admitted_binding", "Pure", (_ctx, payload) => ({
      ...payload,
    })),
  ],
);
