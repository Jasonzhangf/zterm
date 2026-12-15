import { bindTypedChips, chip } from "../../../../../packages/shared/dist/fsm/chips.js";

export const V2_STATUS_OBSERVATION_CHIP = bindTypedChips(
  "v2.status.project_observation",
  "raw_observation",
  "projected_observation",
  [
    chip("stamp_timestamp", "raw_observation", "stamped", "Pure", (_ctx, input) => ({
      source: input.source,
      value: input.value,
      observedAt: input.observedAt ?? new Date().toISOString(),
    })),
    chip("freeze_envelope", "stamped", "projected_observation", "Pure", (_ctx, stamped) => ({
      source: stamped.source,
      observedAt: stamped.observedAt,
      value: stamped.value,
    })),
  ],
);
