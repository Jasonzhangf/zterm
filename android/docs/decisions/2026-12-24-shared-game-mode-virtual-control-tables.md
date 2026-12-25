# Shared game-mode and virtual-control tables moved to Rust owner (Wave T6)

日期：2026-12-24
状态：active

## 结论

`packages/shared/src/remote-window/game-mode-policy.ts` 与 `virtual-controls.ts` 中剩余的
TS `@table:*` 声明和表常量已迁入 `rust/crates/zterm-network/src/shared_remote_window_tables.rs`，
TS 只保留输入构造和 WASM 薄调用：

- `GAME_MODE_PROFILE_RULES`：6 行 `FlagRow<GameModePolicyDecision, 6>`，事实为
  `gameMode` + 归一化后的 pathKind one-hot；覆盖 lan/tailscale/p2p/relay/unknown 与关闭态。
- `GAME_MODE_CAPTURE_POLICY_RULES`：2 行 `FlagRow<GameModeCapturePolicy, 1>`。
- `STANDARD_GAMEPAD_TO_XUSB_BUTTON_MAP`：按表规范降级为 Rust 普通常量 `(index, mask)` 切片，
  不再贴 `@table:decisions` 标签，仅由 `shared_remote_window_gamepad_projection` 消费。
- `VIRTUAL_CONTROL_TAP_ACTION_RULES`：5 行 `FlagRow<VirtualControlTapAction, 4>`。
- `VIRTUAL_CONTROL_DRAG_MODE_RULES`：5 行 `FlagRow<VirtualControlDragMode, 4>`。

`packages/shared/src/config/ontology.ts` 补充 `VirtualControlTapAction`、
`VirtualControlDragPolicy` 对象及 `governs` 关系，满足全仓 Ontology 闭合门禁。

## 验证门禁

- `table_tool.py check-standard --root . --strict`：0 findings
- `table_tool.py extract --root . --strict`：0 parseErrors
- `cargo test -p zterm-network`：165 passed（含全部布尔/归一化事实枚举）
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm exec vitest run packages/shared/src/remote-window`：23 files / 127 tests passed
- `pnpm run verify:local`、shared `tsc`、Mac/Android `type-check`
