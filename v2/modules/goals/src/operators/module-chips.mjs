import { bindTypedChips, chip } from "../../../../../packages/shared/dist/fsm/chips.js";

export const V2_GOALS_MUTATION_CHIP = bindTypedChips(
  "v2.goals.admit_goal_write",
  "goal_input",
  "admitted_goal",
  [
    chip("verify_workspace_goal", "goal_input", "validated", "Read", (_ctx, payload) => {
      if (!payload || typeof payload !== "object") {
        throw new TypeError("v2.goals.admit_goal_write: object payload required");
      }
      return payload;
    }),
    chip("normalize_goal_title", "validated", "admitted_goal", "Pure", (_ctx, payload) => ({
      ...payload,
    })),
  ],
);
