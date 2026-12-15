import { bindTypedChips, chip } from "../../../../../packages/shared/dist/fsm/chips.js";

export const V2_TERMINAL_FRAME_ADMISSION_CHIP = bindTypedChips(
  "v2.terminal.admit_frame_chunk",
  "raw_chunk",
  "admitted_chunk",
  [
    chip("verify_chunk_object", "raw_chunk", "object_chunk", "Pure", (_ctx, chunk) => {
      if (!chunk || typeof chunk !== "object") {
        throw new TypeError("terminal frame chunk must be an object");
      }
      return chunk;
    }),
    chip("verify_revision_integer", "object_chunk", "admitted_chunk", "Pure", (_ctx, chunk) => {
      if (chunk.revision !== undefined && (!Number.isInteger(chunk.revision) || chunk.revision < 0)) {
        throw new RangeError("terminal frame revision must be a non-negative integer");
      }
      return chunk;
    }),
  ],
);
