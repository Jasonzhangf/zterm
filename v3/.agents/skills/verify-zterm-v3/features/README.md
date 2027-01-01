# zterm v3 verification map

This directory is the maintained source for empirically verifying user-facing and governance surfaces of `zterm v3`. Read this index before driving verification, then follow the matching feature recipe.

## Baseline preconditions

- Work inside an isolated `zterm` worktree containing `v3/.appsdk/project.json`.
- Put `appsdk`, `chip-netlist`, `chip-change-gate`, `node`, and `cargo` on `PATH` (or in `~/.local/bin` / `~/.cargo/bin`).
- Create a disposable scratch directory outside the evidence root.
- Run `bash v3/.agents/skills/verify-zterm-v3/scripts/verify-zterm-v3.sh doctor` and confirm `doctor=ok`.

## Driving conventions

- Run every command literally from the repository root.
- Capture command, stdout, stderr, and exit code into an explicit evidence directory outside scratch state.
- Clean up scratch state and recorded PIDs/sockets after both passing and failing runs and verify evidence files survive cleanup.

## Features

- [Gate baseline](./gate-baseline.md) covers Day-0 zero-debt AppSDK governance, `chip-netlist`, `nn-code`, `chip-change-gate`, Rust workspace tests, and JS/MJS workspace tests.
- [M2 chip circuits and ABI](./m2-chip-circuits.md) covers the 6 L1 domain crates, L2 scene circuits, L0 fan-in `>= 2` reuse enforcement, zero-import `abi-wasm`, and `abi-ffi` C-ABI stubs.
- [M3 runtime and zterm-bin](./m3-runtime-bin.md) covers `zterm` CLI / `zterm daemon` / `zterm relay`, isolated tmux socket handling, legacy read-only config import, fail-closed version handshake, and zero-residual cleanup.
- [M4 shared UI kit and app shells](./m4-ui-shells.md) covers `@zterm/v3-ui-kit` DESIGN.md floors, typed UI slots, thin Phase 1 host shell contracts (`android`, `mac`, `win`), Phase 2 `abi-ffi` skeletons (`ios`, `harmony`), and the real-device/packaged-app cutover checklist.
- [M5 emulator L5 and batched OTA](./m5-emulator-l5-ota.md) covers `emulator-5582` `com.zterm.v3` real APK L5 verification, the Batch 0 fail-closed OTA readiness gate, and Batch 0–4 rollout preconditions.
- [M6 full feature parity and multi-host verification](./m6-full-parity-multihost.md) covers all 9 modular UI surfaces, 8 WASM cold opcodes, expanded daemon SSE/schedule/file/clipboard/remote-window/debug endpoints, `emulator-5582` full-parity L5, `PLZ110` real-device standalone `com.zterm.v3` L5, and `macbookair` + `jason-hw-desktop` dual-host verification.
