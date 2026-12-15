import { bindTypedChips, chip } from "../../../../../packages/shared/dist/fsm/chips.js";

export const V2_TMUX_PROBE_CONFIG_CHIP = bindTypedChips(
  "v2.host_adapters.admit_probe_config",
  "raw_options",
  "admitted_options",
  [
    chip("validate_socket_name", "raw_options", "socket_checked", "Pure", (_ctx, opts = {}) => {
      const socketName = typeof opts.socketName === "string" ? opts.socketName.trim() : "";
      if (!socketName) {
        throw new TypeError("host probe requires a tmux socketName");
      }
      return { ...opts, socketName };
    }),
    chip("validate_tmux_backend", "socket_checked", "admitted_options", "Pure", (_ctx, opts) => {
      const backend = typeof opts.backend === "string" ? opts.backend.trim() : "tmux";
      if (backend !== "tmux") {
        throw new TypeError(`unsupported host backend: ${backend}`);
      }
      return { ...opts, backend };
    }),
  ],
);
