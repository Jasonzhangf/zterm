# Android legacy bindings + Remote Window/Terminal residual chips truth (`zterm-network`)

日期：2026-12-22
状态：active

## 结论

Android 旧版 `bindTypedChips` 5 个文件（21 条 `L2` 电路）以及 Remote Window / Terminal 残余直接表决策已收拢到
`rust/crates/zterm-network/src/android_workspace_chips.rs` 与共享 WASM 薄壳；业务 TS 文件不再直接调用
`l0TableDecide` / `decideRow`。

- `packages/shared/src/workspace/workspace-policy-wasm.ts` 新增 `bindWasmDecisionChips`：以薄壳对象保留两段式
  `classify -> decide` 检查拓扑（`inspect().execution` 仍为 2），行选择统一走 Rust
  `android_workspace_decide_exact` / `_ordered`；原 21 条 TS `L2` registry 行随之移除，决策电路由已登记的 Rust 通用芯片承载。
- 迁移的 21 条旧 `bindTypedChips` 电路：`session_history_storage.*`（4）、`session.*`（4）、`app_update.*`（4）、
  `file_transfer.*`（4）、`live_tui_runtime.*` + `app_shell.deep_link_session_route.chips`（5）。
- `TerminalSessionChannel` 的 tmux fallback 改为 `android_workspace_decide_ordered`（`*` 通配行仍保留）。
- Remote Window / Terminal 残余：`remote-window-bottom-docks-policy.ts`、`useRemoteWindowViewport.ts`、
  `RemoteWindowVirtualControlsOverlay.tsx`、`remote-window-overlay-geometry.ts`、
  `remote-window-overlay-projection-policy.ts`、`useRemoteWindowPlayback.ts`、`remote-window-recovery-state.ts`、
  `remote-window-network-route-policy.ts`、`remote-window-overlay-helpers.ts`、`useRemoteWindowControlMessages.ts`、
  `RemoteWindowBottomDocks.tsx`、`remote-window-touch-pair-runtime.ts` 改为 WASM 行决策薄壳。
- 新增 Rust 通用能力：
  - `android_workspace_decide_state_fact`：按 `state` + `facts` 布尔查找有序行（locked mode 等）。
  - `android_remote_window_recovery_decide`：Remote Window 流恢复状态机决策表迁入 Rust。
- `scripts/check-repo-appsdk-governance.mjs` 从 `COMPILE_TIME_CHIP_JS_FILES` 移除已迁移的
  `android/src/live-tui-runtime-chips.ts`。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/android_workspace_chips.rs`。
- WASM dispatch：`rust/crates/zterm-network/examples/network_wasm.rs`。
- ontology/registry：`rust/bins/zterm-media-rs/src/ontology.rs` 新增 `android_workspace.state_fact.chips`、
  `android_remote_window_recovery.decide.chips`；原 21 条 legacy TS `L2` registry 行已移除，`chip-registry.ts` 仅保留共享 L0 行。
- TS 冷表常量与外层 `CompositeChip` 导出保留，React/DOM、base64 解码、URL/regex 分类、网络与存储副作用仍在 Android 客户端。

## 验证门禁

- `node packages/shared/scripts/build-network-wasm.mjs`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `pnpm --dir android exec vitest run src/hooks/session-history-storage-chips.test.ts src/pages/wave7-runtime-chips.test.ts src/pages/wave12-chipspec-runtimes.test.ts src/pages/wave14-tui-buffer-chipspec.test.ts src/contexts/android-session-chips-l0.test.ts src/components/terminal/remote-window-recovery-state.test.ts src/components/terminal/remote-window-overlay-geometry.test.ts src/components/terminal/remote-window-overlay-helpers.test.ts src/components/terminal/remote-window-virtual-controls-policy.test.ts src/components/terminal/useRemoteWindowControlMessages.test.ts src/components/terminal/RemoteWindowVirtualControlsOverlay.test.tsx src/components/terminal/RemoteWindowBottomDocks.test.tsx src/lib/remote-window-touch-action-runtime.test.ts`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
