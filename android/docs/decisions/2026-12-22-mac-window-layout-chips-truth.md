# macOS window / layout chips truth (`zterm-network`)

日期：2026-12-22
状态：active

## 结论

macOS 残余表策略与 8 个纯窗口/布局算子已迁入 `rust/crates/zterm-network/src/mac_chips.rs`，
由 `network_wasm` 与 `zterm-media-rs` ontology 注册为 13 个可治理芯片，`mac/src` 与 `mac/electron`
不再直接调用 `decideRow` / `l0TableDecide` / `bindTypedChips`。

- 新增通用表规则芯片：
  - `mac_rule.exact_strict_null.chips`（`mac_mac_rule_exact_strict_null`）：严格 null 精确匹配，用于
    `panel-drop-policy` 与 `MacRemoteWindowStage` 的可空分类表。
  - `mac_rule.numeric_range.chips`（`mac_mac_rule_numeric_range`）：按 `minInclusive` / `minExclusive` /
    `maxInclusive` / `maxExclusive` 做唯一范围匹配，用于 `mac-new-tab-home-policy` 的宽度布局模式。
- 新增 8 个纯窗口/布局算子芯片：
  - `mac_display.preset_parse.chips`（`mac_mac_display_preset_parse`）
  - `mac_display.recommend_layout.chips`（`mac_mac_display_recommend_layout`）
  - `mac_display.projection_plan.chips`（`mac_mac_display_projection_plan`）
  - `mac_display.window_action.chips`（`mac_mac_display_window_action`）
  - `mac_display.collapsed_pill_bounds.chips`（`mac_mac_display_collapsed_pill_bounds`）
  - `mac_pane.drop_zone.chips`（`mac_mac_pane_drop_zone`）
  - `mac_pane.drop_preview_style.chips`（`mac_mac_pane_drop_preview_style`）
  - `mac_pane.layout_rects.chips`（`mac_mac_pane_layout_rects`）
- 新增 3 个悬浮窗策略芯片：
  - `mac_floating.orientation.chips`（`mac_mac_floating_orientation`）
  - `mac_floating.format_label.chips`（`mac_mac_floating_format_label`）
  - `mac_floating.aspect_resolve.chips`（`mac_mac_floating_aspect_resolve`）
- 迁移的 Mac 文件：`mac/electron/floating-window-geometry.ts`、`mac/electron/window-manager.ts`、
  `mac/src/app/MacTerminalPane.tsx`、`mac/src/app/operators/mac-pane-header-policy.ts`、
  `mac/src/app/operators/panel-drop-policy.ts`、`mac/src/app/operators/panel-screenshot-editor-policy.ts`、
  `mac/src/app/remote-window/MacRemoteWindowClient.ts`、`mac/src/app/remote-window/MacRemoteWindowStage.tsx`、
  `mac/src/app/remote-window/useMacRemoteWindowInputHandlers.ts`、`mac/src/app/window/display-projection-operator.ts`、
  `mac/src/app/workspace/layout-profile-operator.ts`、`mac/src/app/workspace/pane-dock-operator.ts`、
  `mac/src/app/workspace/window-instance-guard.ts`、`mac/src/operators/mac-floating-window-policy.ts`、
  `mac/src/operators/mac-new-tab-home-policy.ts`、`mac/src/operators/mac-remote-window-stage-chips.ts`、
  `mac/src/operators/mac-settings-menu-chips.ts`、`mac/src/operators/mac-source-policy.ts`。
- 共享薄壳：`packages/shared/src/workspace/workspace-policy-wasm.ts` 新增 `decideMacExactStrictNull` 与
  `decideMacRangeRow`；Electron 主进程通过 `@zterm/shared/workspace/workspace-policy-wasm-node` 与
  `@zterm/shared/remote-window/zterm-network-wasm-node` 的 dist ESM 子路径消费 WASM，避免 Node ESM 直读 TS 源码。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/mac_chips.rs`。
- WASM dispatch：`rust/crates/zterm-network/examples/network_wasm.rs`（13 个 `mac_mac_*` op）。
- ontology/registry：`rust/bins/zterm-media-rs/src/ontology.rs`（13 条 `mac_*` chip registry 行）。
- `applyInitialDisplayPaneLayout` 保留 TS 副作用壳；`resolveProjectedDisplayWindowId` 保持简单模板。
- `evaluateFsmTable` / `evaluateFrameDispatchTable` 继续通过共享 `table-engine` 的 WASM 表引擎执行；
  `MAC_PANE_DRAG_HIT_TRANSITION_TABLE.find` 仍为闭包谓词表，不在本批 13 个芯片范围内。

## 验证门禁

- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared build`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `pnpm --dir mac exec tsc --noEmit && pnpm --dir mac exec tsc --noEmit -p tsconfig.node.json`
- `pnpm --dir mac test`（除既有基线 `MacRemoteWindowClient.test.ts` 的 host focus receipt 失败外全部通过）
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
