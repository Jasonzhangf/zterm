# M5 emulator L5 and batched OTA

M5 emulator L5 and batched OTA enforce that the standalone `com.zterm.v3` Android debug APK passes live WebView, zero-import WASM, isolated `zterm daemon` tmux round-trip, and crash-free `logcat` checks on `emulator-5582` before any OTA batch or desktop/legacy cutover step may proceed.

## Sub-features

- `m5-emulator-l5` installs standalone `com.zterm.v3` strictly on `emulator-5582` (`adb -s emulator-5582`), verifies `assets/public/zterm_v3_abi_wasm.wasm` loads with zero imports, drives live tmux buffer rendering and command round-trip against an isolated daemon/tmux socket, and captures `>= 2` full-screen PNG screenshots plus `l5-report.json`.
- `m5-batch0-readiness` runs read-only `node v3/scripts/verify-ota-readiness.mjs` (or `bash v3/scripts/verify-v3-gates.sh --require-emulator-l5`) verifying `l5-report.json` (`emulator-*` serial, `com.zterm.v3`, zero imports, zero crashes/console errors, cleanup verified, `>= 2` PNG screenshots) and `v3/evidence/verify-zterm-v3-m3/proof.json`.
- `m5-batched-rollout` enforces the Batch 0–4 progression in `v3/docs/batched-ota-rollout-plan.md`: Batch 0 (emulator L5 + 6 zero-debt gates) -> Batch 1 (parallel `zterm-bin` daemon/CLI/relay cutover) -> Batch 2 (Android Canary OTA with emulator upgrade first) -> Batch 3 (persistent Keychain signed Mac `.app` + Win packaged app + dual-host streaming) -> Batch 4 (Phase 2 `ios`/`harmony` + legacy deletion).

## How to get to it (user POV)

- Run `bash v3/apps/android/scripts/build-v3-debug-apk.sh`.
- Run `bash v3/apps/android/scripts/verify-emulator-l5.sh`.
- Run `node v3/scripts/verify-ota-readiness.mjs`.
- Run `bash v3/scripts/verify-v3-gates.sh --require-emulator-l5`.

## Driving it with verify-zterm-v3

Preconditions:

- Android emulator `emulator-5582` is booted and online (never target physical devices).
- `v3/packages/ui-kit/` web shell and `zterm_v3_abi_wasm.wasm` are built cleanly.
- `v3/evidence/verify-zterm-v3-m3/proof.json` exists with all checks `true`.

- **Build standalone debug APK.** Run `bash v3/apps/android/scripts/build-v3-debug-apk.sh`. APK uses package name `com.zterm.v3` and bundles `assets/public/index.html` and zero-import `assets/public/zterm_v3_abi_wasm.wasm`.
- **Run isolated emulator L5 pass.** Run `bash v3/apps/android/scripts/verify-emulator-l5.sh`. Writes `v3/evidence/android-emulator-l5/l5-report.json`, `logcat-check.txt`, and `>= 2` full-screen PNG screenshots; removes `adb -s emulator-5582 reverse` rules, stops recorded PIDs, and deletes isolated tmux sockets/temp dirs.
- **Run Batch 0 OTA readiness gate.** Run `bash v3/scripts/verify-v3-gates.sh --require-emulator-l5`. Exit code `0`, all governance/Rust/JS gates pass, and `verify-ota-readiness.mjs` reports Batch 0 ready without mutating files or publishing OTA.

## Gotchas

- Every `adb` call must explicitly pass `-s emulator-5582`; never target physical devices or touch `com.zterm.android`.
- Never inject test hooks into `MainActivity.java` cold start or compute release SHA snapshots prior to actual release/OTA packaging.
- Default `bash v3/scripts/verify-v3-gates.sh` remains runnable offline without an attached emulator; pass `--require-emulator-l5` to enforce Batch 0 readiness.
