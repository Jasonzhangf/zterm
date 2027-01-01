# zterm v3 Batched OTA Rollout & Rollback Plan

Policy lock: emulator verification before any production mutation and batched OTA rollout (`模拟器验证后才能改 / 分批 OTA`).

## Global Redlines

- Never touch physical Android devices during Batch 0; all Batch 0 `adb` commands target `emulator-5582` exclusively with standalone package `com.zterm.v3`.
- Never overwrite, uninstall, or clear `com.zterm.android` during Batch 0.
- Never run `ZTERM_PUBLISH_RELAY=true` or compute release SHA/checksum manifests before an approved release batch.
- Never use ad-hoc macOS signing (`codesign -s -` / `codesign --sign -` / `Signature=adhoc`); always resolve a persistent Keychain identity via `v3/apps/mac/scripts/resolve-sign-identity.sh`.
- Never self-connect during remote window streaming verification; client and target daemon must run on two distinct physical hosts.
- Never inject test hooks, probes, or self-checks into production cold-start entrypoints (`MainActivity`, `Application`, production `main`).

## Batch 0 — Hard Prerequisite (Read-Only Gate)

Entry criteria before any production cutover, version bump, or OTA publish:

1. All 6 zero-debt AppSDK governance gates pass offline via `bash v3/scripts/verify-v3-gates.sh` (`appsdk verify v3` = 0 findings, `chip-netlist` = 0 errors across topology/registry/reuse/zero-branch, `nn-code check` = 0 violations, Rust workspace tests green, Node tests green).
2. Isolated empirical runtime proof exists at `v3/evidence/verify-zterm-v3-m3/proof.json` with `status: "pass"` and every check strictly `true` (including `cleanup.daemonPortClosed` and `cleanup.relayPortClosed`).
3. Android Emulator (`emulator-5582`) L5 proof exists at `v3/evidence/android-emulator-l5/l5-report.json`:
   - `emulatorSerial` starts with `emulator-` (physical serials fail closed).
   - `packageName === "com.zterm.v3"`.
   - `wasmImportsCount === 0` (zero JS policy fallback).
   - `daemonSessionVerified === true` and `commandRoundTripVerified === true`.
   - `logcatCrashCount === 0`, `webConsoleErrorCount === 0`, `cleanupVerified === true`.
   - At least 2 non-empty, valid PNG screenshots exist on disk.
4. Read-only dry-run gate exits `0`:

   ```bash
   node v3/scripts/verify-ota-readiness.mjs
   ```

Rollback: none required (Batch 0 is strictly read-only and never mutates production installations or `.build-meta.json`).

## Batch 1 — Daemon, CLI & Relay Parallel Cutover

Scope: `v3/apps/zterm-bin` (`daemon`, `relay`, `cli`).

1. Deploy `zterm-bin` side-by-side on non-conflicting loopback/tailnet ports alongside the legacy daemon.
2. Run the read-only legacy config importer against existing user config; verify byte-identical source preservation and fail-closed rejection on malformed inputs.
3. Verify zero-client-state daemon health, Rex API revision `24` / protocol major `3` handshake acceptance, legacy `v2` `426` rejection, outbox deduplication, DLQ poison isolation, and Relay `signalToken` vs daemon `authToken` isolation.
4. Keep the legacy daemon stopped only after active CLI/agent sessions drain cleanly.

Rollback trigger: handshake failure, delivery state mismatch, or unexpected restart loop.

Rollback action: stop the v3 `zterm-bin` listener, switch client endpoints back to the legacy daemon port, and keep legacy config files untouched (they were never mutated).

## Batch 2 — Android Canary OTA

Scope: `v3/apps/android` (`com.zterm.v3` / authorized production package transition).

1. Confirm Batch 0 gate (`node v3/scripts/verify-ota-readiness.mjs`) and Batch 1 health are green.
2. Perform exactly one version bump via `bump-build-version.mjs` (never bump manually or touch legacy `.build-meta.json` prematurely).
3. Reserve the `.1` rollback slot before promoting the canary build.
4. Verify in-place upgrade on the emulator first:

   ```bash
   adb -s emulator-5582 install -r <canary-apk>
   ```

   Re-run emulator smoke (launch, live tmux session render, command round-trip, zero logcat crash, zero WebView console error).
5. Only after emulator upgrade verification passes, authorize canary OTA publication (separate explicit approval required before enabling `ZTERM_PUBLISH_RELAY=true` and computing release manifests/SHA-256).

Rollback trigger: emulator or canary crash, WebView console error regression, WASM load failure, or broken reconnect/backpressure flow.

Rollback action: promote the preserved `.1` rollback slot on Relay, freeze further cohort expansion, and collect logcat + proof artifacts without wiping user state.

## Batch 3 — Desktop Packaged Rollouts (macOS & Windows)

Scope: thin Electron shells `v3/apps/mac/electron/` and `v3/apps/win/electron/` loading shared `v3/packages/ui-kit/index.html`.

1. macOS:
   - Resolve persistent Keychain identity with `bash v3/apps/mac/scripts/resolve-sign-identity.sh` (precedence: `ZTERM_MAC_SIGN_IDENTITY` -> `Apple Development:` -> `ZTerm Local Code Signing`).
   - Current host verified identity (read-only): `Apple Development: 2094423@qq.com (KP5U6FRSFY)`.
   - Package the `.app` with that persistent identity (zero ad-hoc signing) and verify:

     ```bash
     codesign --verify --deep --strict <path-to-app>
     codesign -dv <path-to-app> 2>&1 | grep -v 'Signature=adhoc'
     ```

   - Smoke-test the real packaged `.app` without replacing `/Applications/ZTerm.app` until verified.
2. Windows:
   - Package the thin Electron shell bound to `\\.\pipe\*` WezTerm mux pipe and live `windowBounds` IPC validation (stale `windowBoundsTopLeftPx` rejected fail-closed).
   - Smoke-test the real packaged Windows app against live daemon/relay endpoints.
3. Remote Window Streaming verification:
   - Execute between two distinct physical hosts (never self-connect).
   - Capture only a dedicated small test window; verify clean teardown of test windows, processes, ports, and temp files.

Rollback trigger: signing/verification error, Keychain/TCC prompt regression, IPC validation failure, or dual-host streaming latency/frame defect.

Rollback action: keep prior packaged `.app` / Windows installer active and halt promotion of the new desktop artifact.

## Batch 4 — Phase 2 C-ABI Clients & Legacy Retirement

Scope: `v3/apps/ios`, `v3/apps/harmony`, and legacy root directories (`android/`, `mac/`, `win/`, `ios/`, `harmony/`, `packages/`, `rust/`).

1. Implement and empirically verify Phase 2 `ios` and `harmony` clients bound to `v3/chips/abi-ffi` (`ffi_abi_version=1`, `protocol_major=3`, `rex_api_revision=24`, 4 `zterm_v3_ffi_*` entrypoints).
2. Confirm zero active production dependency remains on legacy root directories after Batches 1-3 complete a stable soak period.
3. Only with explicit deletion approval, remove legacy root directories in a dedicated cleanup PR and re-run all governance gates + smoke proofs.

Rollback action: revert the cleanup PR before branch pruning if any legacy consumer resurfaces.
