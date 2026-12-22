# Shared remote-window table-policy chips truth (`zterm-network`)

日期：2026-12-22
状态：active

## 结论

12 个 Shared Remote Window TS 决策表文件、共 22 条表策略电路已迁入
`rust/crates/zterm-network/src/shared_remote_window_chips.rs`，由 `network_wasm` 导出 22 个
`shared_remote_window_*` 句柄（`SharedRemoteWindowValueRequest { table, input }`，冷策略
`SharedRemoteWindowColdPolicy`）。TS 侧 `@table:decisions` 表仍是可注入冷表，薄壳通过
`evalNetworkWasm` 传入表与输入，逻辑与几何计算归 Rust 纯电路。

覆盖模块：

- App stream routing（1）、display app mover（1）。
- Focus canvas backend / atlas UV crop（2）。
- Game mode profile / capture policy / capture bounds / gamepad projection（4）。
- Remote audio command（1）、source picker 3 条策略（3）。
- Stage side gutter（1）、atlas strategy normalize/spec/decompose/from-axes（4）。
- Stream visibility（1）、thumbnail canvas projection（1）。
- Virtual controls tap action / drag mode（2）、virtual display size validation（1）。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/shared_remote_window_chips.rs`。
- WASM dispatch：`rust/crates/zterm-network/examples/network_wasm.rs`。
- ontology/registry：`rust/bins/zterm-media-rs/src/ontology.rs`、`packages/shared/src/config/chip-registry.ts`。
- 虚拟控件的闭包谓词已迁入 Rust，TS 表保留 `ruleId`/动作顺序作为可替换冷表。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs --bin zterm-media-rs`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/remote-window/{app-stream-routing-policy,display-app-mover,focus-canvas-uv-crop,game-mode-policy,remote-audio-playback,source-picker-policy,stage-gutter-layout,stage-layout-config,stream-visibility-policy,thumbnail-canvas-projection,virtual-controls,virtual-display-size}.test.ts`
- `python3 ~/.agents/skills/table-driven-architecture/scripts/table_tool.py audit --root packages/shared/src --live --check-code --strict`
- `~/.local/bin/chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-v1-appsdk-governance.mjs`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `pnpm run verify:ci`
