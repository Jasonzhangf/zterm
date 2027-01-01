# M6 full feature parity and multi-host verification

M6 full feature parity and multi-host verification let engineers verify all 9 client surfaces backed by 8 zero-import WASM cold opcodes and expanded `zterm daemon` APIs across Android Emulator (`emulator-5582`), real device (`PLZ110` standalone `com.zterm.v3`), and dual physical hosts (`macbookair` + `jason-hw-desktop`).

## Sub-features

- `m6-wasm-cold-ops` verifies all 8 zero-import WASM cold opcodes (`HANDSHAKE`, `WORKSPACE_FRAME`, `SCROLL_STEP`, `WIDTH_LEASE`, `FILE_WINDOW`, `REMOTE_TOUCH`, `SCHEDULE_NEXT`, `ROUTE_SELECT`).
- `m6-daemon-parity-api` verifies SSE streaming (`/v1/sessions/<name>/stream`), session rename/detach/keys/width-lease, persisted session schedules firing into isolated tmux, 16 KiB x 8-chunk file upload/download + paste-image, clipboard hub, remote-window catalog/screenshot/stream/normalized-touch, and secret-free `/v1/debug/events`.
- `m6-ui-9-surfaces` verifies all 9 modular `v3/packages/ui-kit/src/panels/*.mjs` panels honoring `~/.agents/DESIGN.md` flat neutral floors with zero `CustomEvent` or `as unknown as`.
- `m6-emulator-full-parity` runs `verify-full-parity-l5.sh --serial emulator-5582` proving all 9 surfaces, zero crashes, zero WebView console errors, and `>= 3` full-screen PNG screenshots.
- `m6-plz110-real-device` runs standalone `com.zterm.v3` on `100.104.163.65:5555` (`ro.product.model == PLZ110`) only after emulator pass, asserting `com.zterm.android` metadata is 100% unchanged.
- `m6-dual-host-streaming` verifies distinct physical hosts (`macbookair` + `jason-hw-desktop`) with zero self-connect and clean teardown.

## How to get to it (user POV)

- Run `NN_CODE_CHECK_STRICT_INCOMPLETE=1 bash v3/scripts/verify-v3-gates.sh --require-emulator-l5` from the repository root.
- Run `bash v3/apps/android/scripts/verify-full-parity-l5.sh --serial emulator-5582 --evidence-dir v3/evidence/full-parity-emulator-l5`.
- Run `bash v3/apps/android/scripts/verify-full-parity-l5.sh --serial 100.104.163.65:5555 --evidence-dir v3/evidence/ptz110-real-device-l5` (only after emulator pass).

## Driving it with verify-zterm-v3

Preconditions:

- `bash v3/.agents/skills/verify-zterm-v3/scripts/verify-zterm-v3.sh doctor` exits `0` with `doctor=ok`.
- `zterm_v3_abi_wasm.wasm` is rebuilt with all 8 cold opcodes and `imports.length === 0`.
- `emulator-5582` is online before running Step 1; `100.104.163.65:5555` (`PLZ110`) is verified only after Step 1 passes.

- **Run automated workspace gates.** Execute `NN_CODE_CHECK_STRICT_INCOMPLETE=1 bash v3/scripts/verify-v3-gates.sh --require-emulator-l5`. Gate 6 discovers all `*.test.mjs` recursively under `v3/packages/ui-kit/src/` including `src/panels/*.test.mjs`. Exit code `0`, zero violations, zero gaps.
- **Verify emulator full-parity L5.** Run `verify-full-parity-l5.sh` against `emulator-5582`. Writes `v3/evidence/full-parity-emulator-l5/` report + `>= 3` PNG screenshots with zero crashes and zero residual `reverse` rules or PIDs.
- **Verify PLZ110 real-device L5.** Confirm `ro.product.model == PLZ110`, record baseline `dumpsys package com.zterm.android`, install standalone `com.zterm.v3` via `install -r`, drive all parity checks, assert `com.zterm.android` is unchanged, clean up all `reverse` rules/PIDs/temp dirs, and save `v3/evidence/ptz110-real-device-l5/plz110-l5-report.json`.
- **Verify dual physical-host streaming.** Confirm distinct host identities on `macbookair` and `jason-hw-desktop` without touching Mac Studio's production daemon or fullscreen capture.

## Gotchas

- Never touch `100.68.203.50:35333` (`SM-X910`), `adb-10AG9L1NCY001NX-*` (`V2602A`), or `com.zterm.android`.
- Never run `adb uninstall`, `adb shell pm clear`, or `adb install -d` on any device.
- Keep `v3/packages/ui-kit` zero-dependency pure ESM; never reintroduce `CustomEvent`, `as unknown as`, or cold-start test hooks in `MainActivity.java`.
