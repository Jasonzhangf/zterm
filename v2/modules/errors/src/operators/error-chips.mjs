import { bindTypedChips, chip } from "../../../../../packages/shared/dist/fsm/chips.js";

export const V2_ERROR_NORMALIZE_CHIP = bindTypedChips(
  "v2.errors.normalize_typed_error",
  "raw_spec",
  "typed_spec",
  [
    chip("validate_error_code", "raw_spec", "coded_spec", "Pure", (_ctx, spec) => {
      const code = typeof spec?.code === "string" ? spec.code.trim() : "";
      if (!code) {
        throw new TypeError("TypedError requires a non-empty code");
      }
      return { ...spec, code };
    }),
    chip("normalize_error_message", "coded_spec", "typed_spec", "Pure", (_ctx, spec) => ({
      code: spec.code,
      owningModule: spec.owningModule,
      operationId: spec.operationId,
      cause: spec.cause,
      message: spec.message || spec.code,
    })),
  ],
);
