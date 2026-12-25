# Shared remote-window tables consolidation (Wave T5)

日期：2026-12-24
状态：active

## 结论

`packages/shared/src/remote-window/**` 中仍以 `table` JSON 参数传给 WASM 的 12 张
TS 决策表已整体迁入唯一 Rust owner
`rust/crates/zterm-network/src/shared_remote_window_tables.rs`，全部改为标准
`pipeline_runtime::operators::flag_lut::FlagRow` 表，并由 Rust 单元测试枚举全部
布尔组合验证唯一性与优先级。

迁移的 12 张表：

- thumbnail canvas projection skip 表
- stage side gutter rails 表
- stream visibility 表
- focus canvas backend 表
- atlas focus UV crop 表
- virtual display size validation 表
- app stream routing 表
- display app mover 表
- source picker visible kinds / shared group / launcher 三张表
- remote audio command 表

## 消费方

- `rust/crates/zterm-network/src/shared_remote_window_chips.rs`：对应 classifier 直接读取
  静态 Rust 表，忽略旧 TS `table` 入参；WASM 输出契约保持不变。
- TS 9 个文件只保留输入构造与 WASM 薄调用，删除全部本地 `@table` 注解和表常量：
  `thumbnail-canvas-projection.ts`、`stage-gutter-layout.ts`、
  `stream-visibility-policy.ts`、`focus-canvas-uv-crop.ts`、`virtual-display-size.ts`、
  `display-app-mover.ts`、`app-stream-routing-policy.ts`、`source-picker-policy.ts`、
  `remote-audio-playback.ts`。

## 验证门禁

- `table_tool.py check-standard --root . --strict`：0 findings
- `table_tool.py extract --root . --strict`：0 parseErrors
- `pnpm run verify:local`
- `cargo test -p zterm-network`：165 passed
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm exec vitest run packages/shared/src/remote-window`：127 passed
- shared `tsc -p tsconfig.build.json --noEmit`、Mac/Android `type-check`
