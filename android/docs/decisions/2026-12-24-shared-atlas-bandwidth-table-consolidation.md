# Shared Atlas bandwidth strategy table consolidation

日期：2026-12-24
状态：active

## 结论

Workspace Atlas 带宽策略的唯一物理表 owner 是 `rust/crates/zterm-network/src/atlas_bandwidth_policy.rs`：

- `ATLAS_BANDWIDTH_STRATEGY_RULES`：`strategy -> AtlasBandwidthStrategySpec`（packing mode、从窗降帧、动态降分）。
- `ATLAS_BANDWIDTH_STRATEGY_ALIASES`：wire 别名归一化。
- `ATLAS_BANDWIDTH_STRATEGY_AXES`：`FlagRow<AtlasBandwidthStrategy, 3>` 的轴→策略决策表（5 行覆盖 8 组合）。

## 消费方

- Host media：`rust/bins/zterm-media-rs/src/workspace_atlas_policy.rs` 通过 `pub(crate) use` 复用同一张表。
- Shared WASM：`shared_remote_window_atlas_*` 直接求值 Rust 表并输出 TS 契约字段；TS 不再把表对象传入 WASM。
- TS：`packages/shared/src/remote-window/stage-layout-config.ts` 只保留 UI 展示选项
  `ATLAS_BANDWIDTH_STRATEGY_OPTIONS`（strategy/label/description）与 WASM 薄绑定；
  原 `ATLAS_BANDWIDTH_STRATEGY_RULES` 决策字段、`ATLAS_STRATEGY_AXES_TABLE`、
  `ATLAS_STRATEGY_TABLES` 与 alias map 已删除。

同时删除 `packages/shared/src/workspace/synced-layout.ts` 的 6 张 TS 影子决策表
（workspace atlas grid、host resolution priority、desktop arrangement、sync status、upload action、
download action、adaptive stage）及上传/下载 chip context 中仅透传的影子行；TS 只调用 WASM。

## 验证门禁

- `table_tool.py check-standard --root . --strict`：0 findings
- `table_tool.py extract --root . --strict`：0 parseErrors
- `pnpm run verify:local`
- `cargo test -p zterm-network` / `cargo test --bin zterm-media-rs`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir mac run type-check` / `pnpm --dir android run type-check`
