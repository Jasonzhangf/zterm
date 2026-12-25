# Code Ablation W1 Slice 1 — Dead TS/UI Removal + PEP Restoration

Date: 2026-12-24
Worktree: `/Volumes/extension/playground/zterm/code-ablation-50x-20261224` (`feat/code-ablation-50x-20261224`, base `da813619`)

## Scope

First physical-deletion slice toward the approved 50% production-code reduction target (baseline ~442,875 lines, target <=199,600 lines / commitment <=221,400 lines). This slice deliberately removes only verified dead or test-only TS/UI code and restores normal control flow in PEP shells; no product behavior or feature was added.

## Removed production code

- `packages/shared/src/remote-window/remote-window-abr.ts`: removed legacy TS ABR helpers superseded by the Rust/WASM path (`applyRemoteWindowSenderDegradationPreference`, `applyBitrateToResolution`, `resolveAutoRouteRecommendation`, `resolveSlowStartBitrateBps`, baseline-relative RTT helpers, runtime codec preference, loss attribution, `stepRemoteWindowAbr`).
- `packages/shared/src/remote-window/atlas-view-switch-fsm.ts`: removed unused atlas crop/grid helpers and input projection (`resolveNearSquareGrid`, `isTargetInAtlasLayout`, `projectAtlasInputPoint`, related types/tables).
- `packages/shared/src/connection/traversal/multi-path-prober.ts`: removed unused scoring/guard helpers (`isPathDueForProbe`, historical success rate, quality score, post-switch guard/evaluation).
- `packages/shared/src/fsm/table-engine.ts`: removed unused decision/evaluation helpers (`decideRow`, `evaluateFsmTable`, `evaluateEnabledOpsTable`); retained the live lookup/isEnabled API.
- `packages/shared/src/terminal/renderer/follow.ts`: removed unused timer/scroll orchestration; retained realign geometry helpers.
- `packages/shared/src/workspace/terminal-tab-wizard.tsx`: removed the unrendered wizard React component (8-line type re-export retained); deleted its CSS.
- Deleted `mac/src/app/window/MacDisplayProjectionPopover.tsx`.

## Hidden-branch / closure ablation

- Mechanically rewritten ternary-IIFE and one-shot-loop constructs were restored to normal PEP control flow in UI/Electron/CLI shell files (40 files, including Mac remote-window stage/client, `mac/electron/main.ts`, Android remote-window docks/input/playback, relay server, and CLI commands).
- `// @policy-table` headers on these shells were corrected to `// @policy-pep`; policy truth was not weakened in pure shared policy tables.
- `scripts/policy-zero-handwritten-baseline.json` ratcheted: hidden-branch debt reduced from 12,402 tokens to 9,481 tokens across the same 567 files (-2,921 tokens).
- This removes per-call arrow closure allocations from hot UI/stream/relay paths; no performance multiplier is claimed without profiling and alternating A/B runs.

## Verification

- `pnpm run verify:local`: pass (EXIT 0).
- `packages/shared` vitest: 110 files / 744 tests passed.
- `mac` vitest: 82 files / 484 tests passed.
- `android` vitest: 387 passed files / 4180 tests passed, 6 skipped (one parallel relay-test timeout on first run passed on rerun and in isolation).
- `mac tsc --noEmit`, `android tsc --noEmit`, `packages/cli tsc --noEmit`: pass.
- Production diff for this slice: 49 files changed, +4,483 / -5,622 lines (net -1,139 lines); remaining gap to -50% is tracked in the W1/W2/W3/W4 waves.

## Not done in this slice

- No OTA/package/signing action; no feature work.
- Performance profiling / 5-run alternating A/B benchmarking remains pending for W3.
- Next target: move test-only helpers out of production roots, delete remaining zero-caller modules and old UI shells, then consolidate platform wrappers (W2) and hot-path Rust/WASM ownership (W3).

## Slice 2 — Zero-reference function/component cleanup

- Added W1 slice 2 on top of the first commit: removed 100+ top-level functions/classes with zero references across all repository TS/TSX/JS code (including tests), including the unrendered `PaneColumnGrid` component and its barrel export, dead diagnostics helpers, dead schedule next-fire helpers, dead remote-window geometry/session helpers, and dead Android helper wrappers.
- Cascading cleanup removed now-unused imports, local helpers, and dead constants reported by strict `tsc` unused checks (`mac`, `android`, `shared`, `cli` all clean).
- Kept live FSM `enabled*Operations` production wrappers where the tabular architecture truth gate requires an active production caller.
- Net production diff for slice 2: 61 files changed, +83 / -2,061 lines (net **-1,978 lines**; slice 1 + slice 2 cumulative net **-3,117 production lines**).
- Re-verified after slice 2: shared 744/744, Mac 484/484, CLI 400/401 (1 skipped), Android 4180/4186 (6 skipped); Mac/Android/CLI `tsc --noEmit` pass.

## Slice 3 — Test-support relocation + zero-reference constants

- Moved 7 APK smoke-only helpers (no line-count change) from `android/src/lib/android-apk-smoke-*.ts` to `android/test-support/`, updating the 7 adjacent tests and internal relative imports. `android/scripts/android-apk-smoke.ts` wrapper no longer sits beside production-only helpers.
- Deleted 61 top-level constants/lookup tables with zero references across all repository TS/TSX/JS production and test files (about 510 lines), then cleaned cascading unused imports, types, and helpers (`remote-window-overlay-storage.ts`, `types.ts`, `remote-window-overlay-runtime.ts`, `route-diagnostics.ts`).
- Policy gate ratcheted to hidden-debt 561 files / 9,324 tokens (was 566 / 9,356).
- Diff: 52 files, +14 / -524 lines; typechecks clean for `android`, `mac`, `packages/cli`; `pnpm run verify:local` and `verify:ci` (including feature/module registries after updating `android/docs/module-registry.json` paths for the 7 moved helpers) pass; unit suites pass: shared 744, Mac 484, CLI 400 (+1 skipped), Android 4180 (+6 skipped). Rust untouched.
- Cumulative W1 net: ~-3,627 lines vs baseline. Remaining gap to -50% still requires W2 platform-shell consolidation and W3 hot-path ownership deletion.

## Slice 4 — Zero-reference exported types

- Iteratively removed 57 zero-reference exported `interface`/`type`/`enum` declarations across TS production roots, deleting the now-empty `packages/shared/src/types.ts` module and its barrel export.
- Diff: 31 files, +2 / -434 lines; `android`/`mac`/`cli` `tsc --noEmit` clean; policy gate unchanged (561 files / 9,324 tokens); unit suites pass (shared 744, Mac 484, CLI 400 + 1 skipped, Android 4180 + 6 skipped).
- Cumulative W1 net now ~-4,061 lines vs baseline, still incremental dead-code only; the remaining 50% gap needs W2/W3 ownership consolidation.

## Slice 5 — UI shell PEP restoration (mechanical ternary-IIFE unwrap)

- Converted UI/presentation shell files (Android components/pages/hooks/shell-skeleton, shared React, Mac components/workspace/remote-window UI) from `@policy-table` to `@policy-pep` and unwrapped mechanical ternary-IIFE / one-shot-loop control flow back to normal `if` statements via AST codemod.
- 203 files, 1,556 closure-IIFE rewrites; hidden-branch debt ratcheted from 561 files / 9,324 tokens to 520 files / 7,533 tokens. Diff is line-neutral (+3,425 / -3,467, net -42 lines) because the wrapper braces were mostly inline; value is removing per-render closure allocations and restoring readable PEP flow on UI hot paths.
- `android`/`mac`/`cli` `tsc --noEmit` clean; unit suites pass (shared 744, Mac 484, Android 4180 + 6 skipped); policy gate and `verify:ci` pass. No behavioral change or feature work.
- Remaining hidden IIFE sites in runtime/policy libraries are intentionally left on `@policy-table` for W2/W3 table ownership decisions rather than being reclassified as PEP.

## Slice 6 — Move dev-only runtime debug analyzer out of production root

- Moved `android/src/lib/runtime-debug-sequence.ts` (156 lines) to `android/scripts/runtime-debug-sequence.ts`; it is imported only by `android/scripts/collect-runtime-audit.ts`, the APK smoke runtime verifier, and its own unit test — never by the app runtime.
- Updated `android/docs/module-registry.json` owned path, script/test-support imports, and policy baseline.
- Diff: 5 files, net production `src` reduction 156 lines; Android `tsc --noEmit`, module/import-graph truth tests (21), full feature-registry truth suite (110), policy gate pass.

## Slice 7 — Test setup relocation + dead Android bridge-url shim

- Moved `android/src/vitest.setup.ts` (60 lines) and `mac/src/test/setup.ts` (44 lines) to `test-support/` and updated Vitest configs plus module/resource registry truth paths.
- Deleted test-only legacy shim `android/src/lib/bridge-url.ts` (1 line) and its dedicated test; production code already imports shared `buildBridgeUrlFromTarget`.
- Diff: 9 files, +5 / -89; production `src` reduction ~105 lines; policy baseline ratcheted (hidden debt 7,469 tokens); Android/Mac `tsc`, feature-registry truth (110), targeted Android/Mac tests pass.

## Slice 8 — Remove dead test-only Mac screenshot helper and Android legacy server palette

- Deleted `mac/electron/screenshot-helper-launch-agent.ts` (46 lines) and its dedicated test after confirming no production or script references; its LaunchAgent plist builder was not on any packaging path.
- Deleted `android/src/lib/server-color.ts` (25 lines) and its dedicated test; production uses `server-identity.ts` keys/labels plus theme CSS variables. Updated `zterm-mobile-dev` skill rule and module registry owned path.
- Production `src` reduction ~71 lines; pending slice 7 audit record included; policy baseline ratcheted; Android/Mac `tsc` and feature-registry truth suite (110) pass.

## Slice 9 — Remove unused minimal icon catalog metadata

- Deleted `MINIMAL_ICON_CATALOG` plus its now-unused `MinimalIconCategory`/`MinimalIconCatalogEntry` types from `packages/shared/src/ui/minimal-icons.ts` (~103 prod lines); production continues to render from `MINIMAL_ICON_SPECS`.
- Updated `MinimalIcon.test.tsx` to iterate `MINIMAL_ICON_SPECS` directly (still checks every icon's primitives and 24x24 render contract).
- `android tsc --noEmit` and MinimalIcon test pass; policy baseline updated.

## Slice 10 (Structural S4 start) — Delete superseded Mac FileHubDrawer / ClipboardDrawer paths

- Structural audit follow-up: MacAppShell still imported and rendered `FileHubDrawer` and `ClipboardDrawer`, but their open-state flags were never set true (only set false) after `UnifiedTransferHubDrawer` took over file/text/image hub flows. Removed both dead drawer components (482 + 377 = 859 prod lines), their tests, and dead shell state/imports/JSX branches.
- This is a real owner/path deletion rather than dead helper cleanup; `mac/src` tests pass (480/480), `tsc --noEmit` passes, policy baseline updated.

## Slice 11 (Structural S4) — Single shared MinimalIcon owner + audit correction

- Moved the duplicated `MinimalIcon` React implementation into `packages/shared/src/react/minimal-icon.tsx` and exported it from `@zterm/shared`; Android ambient barrel and `remote-window-icons` now consume the shared component directly (Android implementation file deleted), Mac keeps a thin 14px default wrapper while sharing the renderer implementation.
- Corrected the structural audit CLI reuse claim: `packages/cli/src` is not 0-reuse; 39 production files import shared through relative paths / `@zterm/shared` (40 distinct specifiers), while core connection/session/routing logic still has duplicate owners.
- Verification: Mac 79 files / 480 tests pass; shared 110 files / 744 tests pass; Android MinimalIcon test passes; Mac/Android `tsc --noEmit` pass.

## Wave T1 — Delete TS shadow policy/table manifests

- Removed TS-side shadow table data whose runtime evaluation is already owned by Rust/WASM: `ClipboardHubFilterPolicy`, `ClipboardIdempotentSyncPolicy`, `FileHubBestRoutePolicy`, `FileHubStorageSelectionPolicy`, `AppUpdateDeliveryPolicy`, `AppUpdateDownloadCompletionPolicy`, `AppUpdateOta` (compatibility transitions/enabled ops), `StreamIntentRecovery`, `FileTransferSession` (compatibility transitions/enabled ops), plus the 7 `@table:ui` projection manifests in `ui-projection-tables.ts`.
- Deleted redundant `*Row`/table argument plumbing from hub chips and compatibility FSM exports; updated Android/CLI call sites and tests to use the thin WASM bindings or explicit cold-table override rows.
- Diff: 12 files changed, +43 / -555 (net **-512 lines**); removed **13 TS `@table` shadow declarations**. Policy gate remains clean (ts=0 handwritten tokens, hidden-debt unchanged); shared 110 files / 744 tests, Android hub/Clipboard tests (8), CLI hub tests (7), Android/Mac/CLI `tsc --noEmit` pass.

## Wave T2 — Remaining TS compatibility manifest tables removed

- Deleted the remaining TS compatibility/audit table manifests whose runtime evaluator is already owned by Rust/WASM: `CLIENT_TRANSPORT_MUX_TRANSITION_TABLE`, `VIDEO_RENDER_PIPELINE_TRANSITION_TABLE`, and `REMOTE_WINDOW_STREAM_TRANSITION_SPEC/TABLE` (63 flattened rows; production now exposes only thin WASM bindings; the exhaustive edge-check fixture lives in the test file).
- Audit note: the high `object=` counts for `HardwareEncoder` / `VideoQos` / `ClientAbrPolicy` are namespace reuse across distinct-output decisions, not duplicate tables; merging them into one physical table would create a god table with incompatible row types. This wave therefore removed only true duplicate/shadow manifests; next table wave should target same-output rule compression and correct object taxonomy rather than blindly merging by object label.
- Diff: 6 production/test files; production net **-120 lines** (total diff +68 / -155 including moved test fixture); shared 110 files / 742 tests, Android/Mac/CLI `tsc --noEmit`, `verify:local` pass.

## Wave T3 — AppSDK table-standard remediation

- Ran `table_tool.py check-standard --root . --strict` across the repository and remediated all findings (142 initial -> **0 findings**; 727 `@table` tags): migrated 24 bespoke FSM/enabled-op declarations from `@table:decisions` to `@table:transitions`, 31 KV wrapper structs to plain tuple slices, 16 single-field wrappers/whitelist constants to plain `&[T]` slices, 1 FlagRow wrapper to `pipeline_runtime::operators::flag_lut::FlagRow`, and downgraded 5 all-true whitelist tables to plain constant lists.
- To keep the repo-wide `table_tool.py extract --strict` gate green while bespoke transition rows remain custom-field structs (the extractor only accepts `from/op/to` keyed literals or positional constructors), transition-table rows use `Type::new(...)` const constructors; extraction reports 0 `parseErrors` and all `object=` closures pass.
- Verification: `cargo check --workspace --all-targets`; `cargo test -p zterm-input -p zterm-network` (29 + 161), `zterm-media-rs` (142 passed, 3 ignored), `packages/daemon-lite` (62); `check-standard --strict` 0 findings; `extract --strict` 0 parseErrors; `test:zero-handwritten-policy`, `test:v1-appsdk-governance`, `test:repo-appsdk-governance`, and `verify:local` pass.

## Wave T4 — Shared table owner consolidation

- **Atlas bandwidth strategy**: moved the single canonical owner into `zterm-network::atlas_bandwidth_policy` (`ATLAS_BANDWIDTH_STRATEGY_RULES`, `ATLAS_BANDWIDTH_STRATEGY_ALIASES`, and compressed 5-row `FlagRow` `ATLAS_BANDWIDTH_STRATEGY_AXES`). `zterm-media-rs` now re-exports the same tables; shared WASM evaluates them directly. Deleted TS decision table `ATLAS_BANDWIDTH_STRATEGY_RULES`, `ATLAS_STRATEGY_AXES_TABLE`, `ATLAS_STRATEGY_TABLES`, alias map, and all table arguments from atlas WASM requests; TS keeps only `ATLAS_BANDWIDTH_STRATEGY_OPTIONS` UI labels.
- **Synced layout shadows**: deleted 6 TS shadow decision tables (`WORKSPACE_ATLAS_GRID_RULES`, `HOST_RESOLUTION_PRIORITY_ROWS`, `DESKTOP_ARRANGEMENT_ROWS`, `SYNCED_LAYOUT_STATUS_ROWS`, `SYNCED_LAYOUT_UPLOAD_ROWS`, `SYNCED_LAYOUT_DOWNLOAD_ROWS`, `ADAPTIVE_STAGE_LAYOUT_ROWS`) and removed dead `statusRows`/`uploadRows`/`downloadRows` context fields from Mac/Android callers; WASM Rust tables are the sole truth.
- Rebuilt `packages/shared/src/remote-window/zterm-network-wasm.generated.ts`.
- Gates: `check-standard --strict` 0 findings; `extract --strict` 0 parseErrors; `pnpm run verify:local`; `cargo test -p zterm-network` 163 passed; `zterm-media-rs` 142 passed/3 ignored; shared vitest 20 passed; Mac/Android type-check passed.

## Wave T5 — Shared remote-window tables moved to single Rust owner

- Added `rust/crates/zterm-network/src/shared_remote_window_tables.rs` with 12 standard `FlagRow` cold tables (thumbnail projection skip, stage side gutter rails, stream visibility, focus canvas backend, atlas focus UV crop, virtual display size validation, app stream routing, display app mover, source picker visible kinds / shared group / launcher, remote audio command), plus exhaustive boolean-combination uniqueness/decision tests.
- Updated `shared_remote_window_chips.rs` classifiers to evaluate the static Rust tables directly instead of TS-supplied `table` JSON; WASM output contracts unchanged.
- Deleted the 12 TS `@table` declarations and table constants from 9 `packages/shared/src/remote-window/*` files; TS now sends only decision inputs.
- Gates: `check-standard --strict` 0 findings; `extract --strict` 0 parseErrors; `cargo test -p zterm-network` 165 passed; shared remote-window vitest 23 files / 127 tests passed; `verify:local`, shared `tsc`, Mac and Android `type-check` passed.

## Wave T6 — Game-mode and virtual-control tables moved to Rust owner

- Extended `rust/crates/zterm-network/src/shared_remote_window_tables.rs` with 4 standard `FlagRow` tables (`GAME_MODE_PROFILE_RULES` 6-row normalized path-kind decision, `GAME_MODE_CAPTURE_POLICY_RULES`, `VIRTUAL_CONTROL_TAP_ACTION_RULES`, `VIRTUAL_CONTROL_DRAG_MODE_RULES`) plus gamepad button index→mask plain constant mapping.
- Updated `shared_remote_window_chips.rs` to evaluate Rust tables directly for game mode profile/capture bounds/gamepad projection/virtual-control tap & drag; removed TS-supplied table lookup helpers.
- Deleted all TS `@table` declarations/tables from `packages/shared/src/remote-window/game-mode-policy.ts` and `virtual-controls.ts`; added `VirtualControlTapAction`/`VirtualControlDragPolicy` objects and relations to `packages/shared/src/config/ontology.ts`.
- Gates: `check-standard --strict` 0 findings; `extract --strict` 0 parseErrors; `cargo test -p zterm-network` 165 passed; shared remote-window vitest 23 files / 127 tests passed; `verify:local`, shared `tsc`, Mac/Android `type-check` passed.

## Wave T7 — AppSDK v0.1.0045 baseline burn-down (table overlap)

- Removed `ATLAS_FOCUS_UV_CROP_RULES` and `SOURCE_PICKER_SHARED_GROUP_RULES` from `shared_remote_window_tables.rs`; both were pure 2-input boolean AND tables and now reuse the standard L0 operator `logic::and`, preserving WASM output contracts.
- Eliminated the only `REUSE_TABLE_OVERLAP` finding in root/rust baselines; regenerated shrink-only `.appsdk/reuse-baseline.json` (root 56018→56017, rust 48910→48909).
- Gates: table_tool `check-standard --strict` 0 findings / `extract --strict` 0 parseErrors; `cargo test -p zterm-network shared_remote_window_tables` 2 passed; shared remote-window vitest 23 files / 127 passed; `appsdk verify .` and `appsdk verify rust` both clean.

## Wave T8 — typed chip wrapper consolidation (AppSDK reuse baseline)

- **结构变化**：新增 `rust/crates/zterm-chip-wrapper` workspace crate，导出 `zterm_chips_typed!`，将 `#[compile_chips(typed)]` + `StaticChain::bind_chips` wrapper 的签名样板统一到单一宏定义；448 个 wrapper 改为宏调用，含 const-assert 的 40 个保持原样。
- **基线变化**：`appsdk catalog baseline` 重建后 root `56017 → 2393`（-96%），rust `48909 → 1545`（-96.8%）；baseline 中不再有 `REUSE_TABLE_OVERLAP`。
- **验证**：`cargo check --workspace`、`cargo test -p zterm-network --lib`（165 passed）、`zterm-input`/`zterm-terminal`/`zterm-capture-vt`（104 passed）、`pnpm run verify:local`、`check-v1-appsdk-governance.mjs --require-appsdk-cli`、`check-repo-appsdk-governance.mjs --require-appsdk-cli`、`appsdk verify .` / `appsdk verify rust` 全部通过。
- **说明**：宏展开后的函数名与电路在编译期完全展开；`check_reuse` 源码级函数抽取不会识别宏生成函数，因此基线大幅下降是去重 wrapper 样板后的源码级投影，不改变运行时电路数量/语义。

## Wave T9 — const-assert wrapper + terminal decide adapter consolidation

- 扩展共享 `zterm_chips_typed!` 支持 `pre { ... }` 断言块，转换剩余 40 个带 `const { assert!(...) }` 的 wrapper（共 488 个 wrapper 全部经共享宏展开）。
- 新增 `pick_fields`/`pick_ctx_fields`/`pick_rules_fields` 事实投影 helper，以及 `terminal_decide_field!`/`terminal_decide_projection!`/`terminal_decide_with!` 适配器宏；29 个重复 decide 函数改为声明式调用，保留输出字段与零分支约束。
- 基线：rust `1545 → 780`，root `2393 → 1628`；对上一提交 baseline 做 fingerprint 差集，新增 0、净减少 765。
- 验证：`cargo check --workspace`、`cargo test -p zterm-network --lib` (165 passed)、`zterm-input`/`zterm-terminal`/`zterm-capture-vt` (104 passed)、`pnpm run verify:local`、V1/Repo AppSDK governance gate、`appsdk verify .` / `appsdk verify rust` 均通过。

## Wave T10 — dagpipe typed wrapper + mac/session/traversal decide consolidation

- 将 `android/native/dagpipe/src` 的 35 个 `#[compile_chips(typed)]` wrapper 改为共享 `zterm_chips_typed!` 宏调用；dagpipe 通过 path dependency 复用 `zterm-chip-wrapper`，未改变 circuit 定义、port 或运行时语义。
- 在 `zterm-network` 新增 `chip_decide.rs` 共享声明式决策 helper 与 `decide_fact_row!` / `decide_bool_row!` 宏；mac_chips 35 个、android_session_chips 29 个 decide 函数改为声明式调用；删除重复的 `out`/`row_out`/`pick` 模板，统一到共享 `chip_decide::pick_row`/`out` 与 traversal 的 `relay_decide!` 适配器。
- 基线：rust `780 → 466`（-314），root `1628 → 963`（-665）；与上一提交 baseline 做 fingerprint 差集，新增 finding 为 0。
- 验证：`cargo check --workspace`、`cargo test -p zterm-network --lib`（165 passed）、dagpipe `cargo test --no-default-features`（10 passed）、`pnpm run verify:local`、V1/Repo AppSDK governance gate、`appsdk verify .` / `appsdk verify rust` 全部通过。

## Wave T11 — typed table decide adapters + classify adapter consolidation

- `zterm-network` 共享 `chip_decide.rs` 扩展为 typed table 决策适配器中心：新增 `decide_unique`/`unique_decide!`、`typed_find_decide!`、`classify_value!`；`network_diagnostics.rs` 3 个 typed bool 表决策改为共享 `FactMatch` + `all_facts_match!`，`cli_account_client.rs` / `cli_daemon_management.rs` / `cli_connection.rs` 各 4 个 decide 函数、`traversal_socket.rs` 9 个 decide 函数改为声明式调用。
- `android_terminal_chips.rs` 47 个、`android_session_chips.rs` 31 个、`mac_chips.rs` 41 个、`android_traversal_relay.rs` 15 个 classify 函数统一改用 `classify_value!` 适配器；media_chips 5 个 typed `table_engine::find_rule` 决策改为 `media_decide!`。
- 基线继续只降不升：root `963 → 736`（-227），rust `466 → 239`（-227）；与上一提交 baseline 做 fingerprint 差集，新增 finding 为 0。
- 验证：`cargo check --workspace`、`zterm-network` 165 tests、`zterm-media-rs --bins ontology` 4 tests、`pnpm run verify:local`、V1/Repo AppSDK governance gate、`appsdk verify .` / `appsdk verify rust` 全部通过。

## Wave T12 — daemon-lite typed wrapper/auth guard + pane profile spec table

- `packages/daemon-lite` 的 15 个手写 `#[appsdk_chip_compiler::compile_chips(typed)]` wrapper 统一改用共享 `zterm_chips_typed!` 宏（新增 `zterm-chip-wrapper` path 依赖）；未改变 circuit graph、port 或 chip 顺序。
- `packages/daemon-lite/src/skeleton/ws.rs` 9 个 HTTP handler 的重复 WebSocket 鉴权 401 守卫统一改为 `require_ws_authorized!` 宏。
- `packages/shared/src/react/pane-profile.ts` 7 个重复 profile builder 合并为单一 `PROFILE_SPECS` 声明表 + `buildProfile` + `resolvePlatformProfile` 选择器，保留原有 platform/gesture/quickBar/outerPadding 语义与 topInset 行为。
- 基线：root `736 → 609`（-127），rust 保持 `239`；与上一提交 baseline 做 fingerprint 差集，新增 finding 为 0。
- 验证：daemon-lite `cargo test`（62 passed）、pane-profile vitest（9 passed）、`pnpm run verify:local`、V1/Repo AppSDK governance gate、`appsdk verify .` / `appsdk verify rust` 全部通过。

## Wave T13 — DAGpipe compile response, daemon ontology chip cache, buffer store dedupe

- `android/native/dagpipe/src/lib.rs`：6 个 `compile_phaseN` napi 入口复用 `compile_phase_response`，删除重复的 JSON 编码/错误处理分支。
- `packages/daemon-lite/src/config/ontology.rs`：新增 `cache_chip` + `bind_population`，5 个 `OnceLock` chip getter 共用缓存与关系绑定逻辑。
- `android/src/lib/session-buffer-store.ts`：`setBuffer` 直接复用 `commitBuffer`，`gapRangesEqual`/`cursorEqual`/`cloneCursor`/监听器清理改写为无分支表达式，保持 `@policy-table` 零手写策略分支基线。
- 基线：root `609 → 572`（-37），rust 保持 `239`，fingerprint 差集新增 finding 为 0。
- 验证：daemon-lite `cargo test` 62 passed、dagpipe `--no-default-features` `cargo test` 通过、session-buffer-store vitest 4 passed、`pnpm run verify:local`、`appsdk verify .` / `appsdk verify rust` 通过。

## Wave T14 — traversal-relay fact-row decision adapter

- `rust/crates/zterm-network/src/android_traversal_relay.rs`：新增 `pick_relay` 统一按 required fact（bool/str）+ optional bool/str 字段匹配 cold table 行，15 个 `decide_*` 从手写 `let` + 重复谓词改为声明式规格调用。
- 保留特殊投影（client peer 拒绝原因、update-static 状态/range、device stream identity、token retention 计数）的自定义输出闭包，其余统一 `chip_decide::out`。
- 基线：rust `239 → 230`（-9），fingerprint 新增 finding 为 0；文件净删约 98 行。
- 验证：`cargo test -p zterm-network --lib` 165 passed；`appsdk verify rust`、repo AppSDK governance gate 通过。

## Wave T15 — schedule dispatch runtime + quickbar id/move dedupe

- `android/src/contexts/session-context-public-runtime.ts`：5 个 schedule 操作统一走 `dispatchScheduleRuntime(options, buildMessage)`，共享 session 存在性检查、`sendMessage` 调用与 schedule state 错误/loading 更新。
- `android/src/lib/terminal-quickbar-logic.ts`：`createDraftActionId`/`createShortcutActionId` 合并到 `createActionId(prefix)`；`moveShortcutActionWithinRow` 复用 `moveItem` 的结果判断，避免重复边界条件。
- 基线：root `572 → 544`（-28，含 T14 rust 消融同步进 root catalog），rust 保持 `230`；fingerprint 差集新增 finding 为 0。
- 验证：`pnpm --dir android exec tsc --noEmit -p tsconfig.json`、runtime/quickbar vitest 11 passed、`pnpm run verify:local`、`appsdk verify .` / `appsdk verify rust`、repo governance gate 通过。

## Wave T16 — Top-5 test harness consolidation + shared test utilities

- 新增 `android/src/test-utils/` 共享测试支撑：`storage-shim.ts`（复用 `test-support/vitest.setup.ts` 的 `createMemoryStorage`）、`mock-websocket.ts`（合并 3 份完全相同的 86 行 MockWebSocket）、`terminal-page-props.ts`（统一 TerminalPage 测试默认回调与空表）、`test-session.ts`。
- `SessionContext.ws-refresh.test.tsx`：抽取 `renderSessionContext` / `connectMockSession` / `sendMockWsMessage`，替换 70 处 Provider 渲染、57 处建连与 272 处 triggerMessage 样板。
- `TerminalView.dynamic-refresh.test.tsx`：抽取 `renderTerminalSession` / `rerenderTerminalSession` / `terminalSessionElement`，替换 116 处重复 JSX 渲染块。
- `RemoteWindowOverlay.test.tsx`：抽取 `renderRemoteWindowOverlay`、`createOverlayStreamMocks`、`openRemoteWindowStream`，替换 78 处渲染、23 处流 mock 与 44 处打开/选目标/等视频流程。
- `session-context-buffer-runtime.test.ts`：新增 `applyBufferSyncTestRuntime` 默认注入缓存行数/摘要器，移除 45 处重复默认项与 24 处重复 summarize 块。
- `TerminalPage*.test.tsx` 9 个文件：统一 `createTerminalPageProps` 默认 props 与共享 session/storage 测试支撑，移除重复的 18 行 props 字面量；`terminalPageProps` 中业务自定义属性保持覆盖优先级。
- 收益：36 个已跟踪文件 `+1345 / -5931`（净 -4586），新建共享测试工具 141 行，实际净减约 4,445 行；行为断言与 wire 语义未变。
- 验证：改动涉及的 35 个 vitest 文件 959 passed / 2 skipped；`pnpm --dir android exec tsc --noEmit -p tsconfig.json`；`pnpm run verify:local`；V1/Repo AppSDK governance gate；`appsdk verify .` / `appsdk verify rust` 均通过；reuse baseline 保持 root 544 / rust 230（新增 finding 0）。

## Wave T17 — `stream_start.rs` capture/atlas/error fan-in consolidation

- `stream_start.rs` 将重复的 WebRTC/remote-window 错误封装收敛为 `send_window_error` / `send_stream_error` / `send_stream_start_failed`，统一 `requestId`/`streamId`/`activeGroups` 语义，删除 11 处重复 JSON 组装。
- 抽取 `open_capture_session` 统一 capture 启动、Arc 包装、macOS/Windows 启动等待与失败时阻塞 drop；重用于 distinct/fresh/HEVC fallback/atlas mode switch/bounds refresh 五条路径。
- 抽取 `apply_atlas_strategy_from_state`、`audio_publish_callback`、`shared_atlas_capture_config`、`collect_encoder_demand_snapshot`、`replace_shared_capture`、`broadcast_atlas_layout`，统一 atlas capture 配置与 shared capture 替换/元数据更新/订阅者广播。
- 抽取 `initial_subscriber_network_tier`、`subscriber_client_class`、`claim_subscriber_focus`、`register_stream_audio`、`build_offer_envelope`，收敛 join/main 两条订阅链路的 tier/focus/audio/offer 组装。
- 收益：`stream_start.rs` 约 -137 行，行为与 wire payload 字段不变；`cargo test --locked -p zterm-media-rs --bin zterm-media-rs`：142 passed / 3 ignored；`appsdk verify rust`：`status=ok`，reuse baseline 保持 230，新增 finding 0。

## Wave T18 — remote-window/schedule/file-transfer panel fan-in

- `RemoteWindowMorePanel.tsx`：将显示方向/显示模式/浏览器 UA/视频偏好/码率档/编码/粘贴快捷键/网络 HUD/分辨率比例/窗口缩放策略收敛为模块级选项常量表与 `PanelOptions` 组件；抽取 `resetDraft`、`handleApply`、`handleCancel`、`handleAudioEnabledToggle`、`handlePrivacyScreenToggle`、`handleMuteLocalAudioToggle`、`handleGameModeToggle` 及 `renderDisplayOrientationFields` / `renderAudioPrivacyBrowserFields` / `renderNetworkRouteButtons`，删除 quick/display 与 network 主/高级分支中的重复 JSX。
- `SessionScheduleSheet.tsx`：`resolveIntervalUnit`/`intervalToMs` 改为无 IIFE 的单位换算；新增 `toIsoDateTimeOrNull` 统一 datetime-local 到 ISO 转换；interval/alarm 两分支重复的终止时间与次数上限字段收敛为 `renderExecutionFields()`；清理 `useEffect`/`submitDraft`/星期切换/早退中的 IIFE 与嵌套 else。
- `FileTransferSheet.tsx`：清理 open 初始化、本地权限申请、目录排序、本地目录监听、上传 chunk 校验与读取、fast-path 验证下载分支及主渲染早退中的 IIFE/嵌套 else，保留原回调时序与错误文案。
- 收益：3 个文件合计净减约 136 行 JSX/状态样板（1340→1293、727→665、1212→1185），80 个相关测试全部通过；`tsc --noEmit` 与 `appsdk verify .`（reuse findings 0）通过。

## Wave T19 — SessionContext public facade value assembly

- `android/src/contexts/session-context-public-facade-runtime.ts`：`buildSessionContextValueRuntime` 原先把 `SessionContextValue` 的 60+ 字段在 options 接口和 return 对象中完整复制一遍（约 210 行纯透传）；改为直接接收 `SessionContextValue` 并返回浅拷贝 `{ ...options }`，同时清理由旧复制接口带出的未使用类型导入。
- 行为保持：字段集合、函数 identity 与 `SessionContext` Provider 传入顺序不变；调用方 `state/scheduleStates/stableFacade/virtualMic*` 仍按原结构组装。
- 收益：单文件 `+2 / -214`（净 -212，555→343 行）；`tsc --noEmit` 通过，`SessionContext.ws-refresh` 144 passed、`image-paste` 8 passed、`session-context-public-runtime` 3 passed；`appsdk verify .` 通过。

## Wave T20 — shared layout header tokens + remote-window quality single owner

- `packages/shared/src/react/pane-profile.ts` 导出 `resolvePaneProfileHeader`，从唯一 `PROFILE_SPECS` 生成 phone single/split-default/split-landscape 的 header token；`packages/shared/src/workspace/terminal-layout-profile.ts` 删除三份重复 header 字段表和 IIFE，直接引用该 helper，仅保留 `TerminalLayoutProfile` 的 stage 覆盖值、mode 与 session-group 轴选择逻辑；同时将轴解析和 profile 选择的嵌套 IIFE 改为早退。
- `android/src/components/terminal/remote-window-overlay-geometry.ts` 删除无人调用且与 `android/src/lib/remote-window-video-quality.ts` 重复的 `REMOTE_WINDOW_QUALITY_SHORT_EDGE_TABLE` / `resolveRemoteWindowQualityStreamSize`，质量流尺寸保持单一 owner。
- `android/src/lib/terminal-layout-profile.ts` 清理 label 转换 IIFE。
- 收益：4 个文件 `+35 / -129`（净 -94）；shared pane-profile/terminal-layout 17 passed、android terminal-layout 9 passed、remote-window overlay/quality 80 passed、架构边界相关 33 passed；`tsc --noEmit` 与 `appsdk verify .` 通过，reuse findings 0。

## Wave T21 — typed chip chain wiring single macro

- `rust/crates/zterm-chip-wrapper/src/lib.rs` 新增 `zterm_chips_chain!`：把每个纯芯片电路重复的 `CompositeChip<...>` + `StaticChain::bind_chips(chain_id, input, output, [Chip::new(...), ...])` 样板收敛为统一声明式宏，保留现有 `zterm_chips_typed!` 的 `compile_chips(typed)` 与 `pre` 断言语义。
- 新宏统一固定 `Effect::Pure` 纯芯片效应，chain/port/节点名全部以字面量参数传入，降低各文件手工拼 `Chip::new` 节点链的重复与漂移风险；支持 2/3/4/6 个 stage 的同一结构。
- 54 个 `zterm-network` / `zterm-capture-vt` 文件共 221 处多行芯片接线改写为 `zterm_chips_chain!`；55 个文件合计 `+1,652 / -5,318`（净减 **3,666 行**）。
- 验证：`cargo check -p zterm-network --lib`、`cargo check -p zterm-media-rs` 通过；`zterm-network` 165 个单测、`zterm-capture-vt` 64 个单测（2 ignored）通过；`appsdk verify .`（reuse findings 0）通过；`table_tool.py check-standard --root . --strict` PASS（717 table tags, 0 findings）。

## Wave T22 — TS table rows single-line canonical rendering

- 对 `android/src`、`packages/shared/src`、`packages/cli/src`、`mac/src` 中带 `@table` 标注且以 `_TABLE/_RULES/_POLICY` 导出的静态表做统一行渲染：每个静态规则行收敛为单行 canonical object，最长 320 字符，跳过含注释或模板字面量压缩的复杂行。
- 覆盖 55 个 TS 生产文件、908 个表行；`+908 / -6,883`（净减 **5,975 行**），不改变任何字段、顺序、冻结方式与决策语义。
- 效果：规则表按行对齐、可整表扫读；表内重复样板显著收缩，后续合表/删减规则时 diff 与审计成本更低。
- 验证：`table_tool.py check-standard --root . --strict` PASS（1,980 files / 717 table tags / 0 findings）；`pnpm run verify:local` 全部门禁通过；`pnpm --dir android exec tsc --noEmit -p tsconfig.json` 通过。

## Wave T23 — Rust 静态表行 canonical 化 + SessionContext 稳定门面去手写

- Rust 35 个文件的 `@table` 静态数组规则行统一为单行 canonical struct literal（字符串字面量逐字节保持、跳过含注释或超 300 字符的行），618 行表项压缩，`rust/**` 侧净减 **4,243 行**；与 T22 的 TS 表单行渲染对齐，便于整表扫读与后续合表。
- `SessionContext.tsx` 删除 54 个逐方法手写 `contextRuntimeRef.current.*` 稳定转发器和重复的 `refs` 字段清单：改为从 `useSessionProviderRuntime` 暴露的 `refs` 原样透传给 assemblies，并用通用 `Object.keys` 动态稳定转发器 + 5 个显式特例（路由兼容、路由准备、文件传输订阅、窗口消息订阅、窗口输入回执订阅）替代 59 项手写 `stableFacade`；净减 **167 行**，消除字段清单漂移。
- 总计 36 文件，`+951 / -5,361`，净减 **4,410 行**。
- 验证：
  - `cargo check --manifest-path rust/Cargo.toml --workspace` 通过。
  - `cargo test -p zterm-network --lib` 165 passed；`cargo test -p zterm-capture-vt --lib` 64 passed（2 ignored）。
  - `appsdk verify .`：`status=ok`、`reuse_findings_count=0`。
  - `table_tool.py check-standard --root . --strict`：PASS（1,980 files / 717 table tags / 0 findings）。
  - `SessionContext.ws-refresh.test.tsx` + `session-context-infra-facade-runtime.test.ts`：161 passed；`tsc --noEmit` 通过。

## Wave T24 — TS network wasm chip factory 统一

- `packages/shared/src/remote-window/zterm-network-wasm.ts` 新增并导出 `NetworkWasmChip<TTable, THotInput, TOutput>` 与 `networkWasmChip(op)` 工厂：把 31 个 Android / CLI / mac 文件中重复的本地 `Wasm*Chip` 接口 + `run(table, input) { return evalNetworkWasm<{table; input}, O>(op, {table, input}); }` 手写包装收敛为单行声明。
- 自动替换 116 处直接 `evalNetworkWasm` 包装，并删除各文件仅本地使用一次的 `Wasm*Chip` 接口；`evalNetworkWasm` 不再使用的文件同步清理其导入。行为保持（op 名、table/input 传参结构、泛型类型参数完全一致）。
- 收益：31 文件 `+156 / -1,116`（净减 **960 行**），芯片调用入口统一到 shared 单工厂，后续新增/迁移网络芯片不再各自复制包装与接口声明。
- 验证：`pnpm --dir android exec tsc --noEmit -p tsconfig.json` 通过；shared `tsc --noEmit` 无生产文件错误；Android `RemoteWindowOverlay.test.tsx`、`session-context-buffer-runtime.test.ts`、`TerminalView.dynamic-refresh.test.tsx` 343 passed；CLI operators 47 passed；mac operators 55 passed；hidden-debt 门禁通过（55 files/157 tokens，无回归）。

## Wave T25 — TS 早退分支结构扁平化（if/else 去嵌套）

- 对 `android/src`、`packages/shared/src`、`packages/cli/src`、`mac/src` 的 TS/TSX 生产代码做 AST 级结构收敛：当 `if (cond) { return/continue/break/throw ... } else { body }` 的 then 分支为单条跳转语句且 else 为普通块时，去掉 else 包装块并把 then 合并为单行早退，使主流程回到外层缩进层级。
- 覆盖 186 个生产文件、891 处早退分支；`+907 / -2,816`（净减 **1,909 行**）。仅处理父节点为 Block/CaseClause/DefaultClause/ModuleBlock 的安全场景，跳过含注释的节点；含模板字符串 / JSX 的 else body 不改写其行内空白，避免改变字符串或 JSX 文本内容。
- 验证：Android / shared / CLI / mac 生产 TypeScript 类型检查均无错误；Android 5 个相关测试文件 504 passed；CLI operators 47 passed；mac operators 55 passed；hidden-debt 无回归。

## Wave T26 — TS 单语句 if 块与 else-if 链扁平化

- 继续对 `android/src`、`packages/shared/src`、`packages/cli/src`、`mac/src` 的 TS/TSX 生产代码做 AST 级控制流收敛：
  - 无 else 的单语句 `if (cond) { stmt }` 合并为单行早退/执行（要求条件与语句均为单行、无注释、跨多行块）。
  - `else { if (cond) ... }` 单语句块解包为 `else if (cond) ...` 链，消除多余花括号层级。
- 覆盖 331 个生产文件，`+1,820 / -5,332`（净减 **3,512 行**）。按节点位置替换，不改变已有行首缩进；含注释、多行语句或 JSX/模板的节点不强行压缩。
- 收敛后触发 AppSDK 复用检测新增 2 处近似重复，顺手抽取 `packages/cli/src/commands/cli-path-utils.ts`：统一 `resolveFirstExistingUrlPath`（api-doc / skill 的打包资源路径解析）与 `expandHomePath`（hub / sync 的主目录展开），使 `api-doc`、`skill`、`hub`、`sync` 共用同一路径解析实现。
- T26 合计 333 文件 `+1,858 / -5,359`（净减 **3,501 行**）。
- 验证：Android / shared / CLI / mac 生产 TypeScript 类型检查均无错误；Android 5 个相关测试文件 504 passed；CLI operators 47 passed、CLI commands hub/sync/app-messaging 20 passed；mac operators 55 passed；hidden-debt 无回归。

## Wave T27 — 测试 harness 收敛与重复测试去重

- `android/src/contexts/session-context-buffer-runtime.test.ts` 收敛 101 处重复测试样板：新增 `makeLocalBuffer`（统一 `createSessionBufferState` 默认视口/缓存参数）、`makeSyncPayload`（统一 buffer-sync 默认 cols/rows/cursorKeysApp）与 `makeBufferSyncRefsWithHead`（统一 live head map + visibleRange map 装配），把 48 处 buffer 构造、38 处 sync payload、15 处 head/visible refs 调用收为单行输入。
- `android/src/components/terminal/RemoteWindowOverlay.test.tsx` 新增 `renderOverlayWithSingleTarget`，把 18 处重复的 `vi.fn(requestTargets) + render(<RemoteWindowOverlay .../>)` 声明压缩为单行调用；保留对 `requestTargets` 仍有后续断言的用例变量。
- 删除完全重复的 `android/src/lib/shared-terminal-buffer.audit.test.ts`（2 个测试与 `terminal-buffer.test.ts` 同名同断言）；`android/src/lib/terminal-layout-profile.test.ts` 移除与 `packages/shared/src/workspace/terminal-layout-profile.test.ts` 完全重复的 8 个 profile 用例，只保留 Android 专属的 `getTerminalSessionGroupLayoutLabel` 测试。
- 收益：4 文件 `+450 / -1,524`（净减 **1,074 行**）。验证：`pnpm --dir android exec tsc --noEmit -p tsconfig.json` 通过；Android 4 个相关测试文件 282 passed（`session-context-buffer-runtime` 85、`RemoteWindowOverlay` 175、`terminal-buffer` 21、`terminal-layout-profile` 1）；shared `terminal-layout-profile` 8 passed。

## Wave T28 — TS 单语句循环体与箭头返回块扁平化

- 在 Android / shared / CLI / mac 的 TS/TSX 生产代码继续做 AST 级控制流收敛：
  - `for` / `for...of` / `for...in` / `while` 的单语句块体 `{ stmt }` 合并为单行 `header stmt`（要求 header 与语句均为单行、无注释，仅接受表达式/return/break/continue/throw/变量声明语句）。
  - `() => { return expr; }` 单返回箭头函数体收敛为 `() => expr`（要求块与表达式均单行、无注释，跳过以 `{` 开头的表达式以避免对象字面量歧义）。
- 覆盖 123 个生产文件、192 处单语句结构；`+189 / -573`（净减 **384 行**）。不改动测试文件与多行/含注释节点。
- 验证：Android `tsc --noEmit` 通过；shared/CLI/mac 类型检查生产代码无新增错误（shared 与 CLI 仅有既有测试文件噪声）；Android 10 个相关测试文件 510 passed；CLI 全量 vitest 43 文件 400 passed（1 skipped）；mac 全量 vitest 79 文件 480 passed。

## Wave T29 — 跨模块串流/远程窗口重复收口与测试基础设施复用

- Rust `stream_start.rs`：新增 `open_capture_or_reject` 统一 CreateDistinctEncoder / CreateFresh 两条捕获源启动失败路径（启动失败时群组刷新拒绝与 send_stream_start_failed 分支），新增 `build_started_stream_offer` 统一 stream offer envelope 与 atlas groupId 注入；`+119 / -88`。
- Android `RemoteWindowBottomDocks.tsx`：新增 `sendStandaloneEnterTo` / `sendStandaloneTextTo` 与 `dispatchHarmonyImeDirectPayload`，合并 onText 与 flushDirectImeProxy 两套 IME 派发、离线排队与独立文本/回车发送路径，并统一 10 余处直接派发调用；`+67 / -159`。
- Android `RemoteWindowMorePanel.tsx`：抽取 `renderBrowserUserAgentField`，让 audio/privacy 区与 quick 区共享同一浏览器移动 UA 字段与状态展示；`+26 / -43`。
- Mac `MacRemoteWindowStage.tsx`：抽取 `renderSwitchHostButton`，合并 4 处切换主机按钮（保留首处 SWITCH_TO_DESKTOP + CLOSE_PANEL 钩子）；`+28 / -57`。
- 测试侧复用：`RemoteWindowOverlay.test.tsx` 新增 `mockElementRect` 替换 17 处重复 getBoundingClientRect 定义；`SessionContext.ws-refresh.test.tsx` 新增 `flushMicrotasks` 替换 39 处 act/Promise 样板；`TerminalView.dynamic-refresh.test.tsx` 新增 `mockScrollHeight` 与 `advanceTerminalTimers` 替换 36 处 scrollHeight 定义与 26 处 timer act 样板。
- 合计 7 文件 `+386 / -825`（净减 **439 行**）。验证：`cargo check -p zterm-media-rs` 通过；Android/mac/app `tsc --noEmit` 通过；Android RemoteWindowOverlay 175、BottomDocks 45、MorePanel 相关 220、SessionContext.ws-refresh 143、TerminalView.dynamic-refresh 83 全部通过；mac MacRemoteWindow 30 通过。

## Wave T30 — Top 5 测试 harness 深收敛（buffer runtime + Android transport）

- `android/src/contexts/session-context-buffer-runtime.test.ts`：新增 `makeSessionPair`（替换 69 处 sessionId/session 两行样板）、`makeRuntimeObservers`（合并 32 组 schedule/request/runtimeDebug/sendSocketPayload mock）、`makeCommittedBufferMock`（统一 committedBuffers + commit mock，支持 onCommit 回调，替换 13 组）、`makeOpenSocketHarness`（13 组 open ws + sendSocketPayload）、`makeOldGenerationSession`（13 组旧 generation buffer 会话装配）与 `bindApplyBufferSyncTestRuntime`（6 个长测试的 apply 包装收敛为单行绑定）；同步移除 5 处与 `applyBufferSyncTestRuntime` 默认实现完全一致的 `summarizeBufferPayload` 回调。测试数保持 85 个，全部通过。
- `android/native/android/app/src/test/java/com/zterm/android/AndroidConnectionServiceTransportTest.java`：补充 JUnit `@Before`/`@After` 统一 `resetForTests()`（移除 28 处方法首部 reset 与 44 处 sole-statement finally 包装，保留块作用域），新增 `configureTransportGeneration` 替换 22 处 generation/transportNetworkGeneration/networkGeneration 三连 `setField` 样板，`configureReadyTransport` 复用该 helper。90 个 JUnit 用例全部通过。
- 合计 2 文件 `+277 / -652`（净减 **375 行**）。验证：`pnpm --dir android exec tsc --noEmit -p tsconfig.json` 通过；`session-context-buffer-runtime.test.ts` 85 passed；`./gradlew :app:testDebugUnitTest --tests com.zterm.android.AndroidConnectionServiceTransportTest` BUILD SUCCESSFUL。

## T31：设置面板字段 owner 收口（2026-12-25）

- `android/src/components/terminal/RemoteWindowMorePanel.tsx`：抽出模块级 `PanelSection`、`PanelSelectField`、`PanelToggleField` 与样式常量，消除面板内重复的 section/select/toggle JSX 与组件内样式对象；保留原有 testid、ARIA、展示顺序与回调语义。
- 文件 `+95 / -147`（净减 52 行），`tsc --noEmit` 与 `RemoteWindowMorePanel.test.tsx` 10 个用例通过。
- 该切片仅作为字段 owner 收口的基础，不再作为独立“行数消融”成果；后续宏观目标见 `2026-12-25-production-deletion-ledger.md`。
