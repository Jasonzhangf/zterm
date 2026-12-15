import { V2_STATUS_OBSERVATION_CHIP } from "./operators/observation-chips.mjs";

export function observation(source, value, observedAt = new Date().toISOString()) {
  return V2_STATUS_OBSERVATION_CHIP.run(null, { source, value, observedAt });
}
