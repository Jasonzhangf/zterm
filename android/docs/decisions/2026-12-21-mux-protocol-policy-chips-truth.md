# Daemon mux protocol policy chips truth (`daemon-lite`)

日期：2026-12-21
状态：active

## 结论

`packages/daemon-lite/src/skeleton/mux_protocol_policy.rs` 是 daemon mux 外层帧路由、内部
消息路由、adaptive-width 计划与 channel-open 结果的唯一纯策略真源：

- `route_mux_frame_pipeline`（`daemon.protocol.route_frame`）使用 `lut::lookup_unique`
  封装“未命中允许默认值、歧义继续报错”的查表语义，外层/内部消息类型不再写 `match`。
- `adaptive_width_pipeline`（`daemon.protocol.adaptive_width_plan`）与
  `decide_channel_open_outcome` 使用 `lut::pla_ordered` / `lut::ordered_rule_decide` +
  `lut::cell_eq` / `logic::and3` 求值有序决策表，保留 `min_adaptive_cols` 覆写能力。
- 规则表 `MUX_OUTER_FRAME_RULES`、`MUX_TARGET_MESSAGE_RULES`、
  `MUX_CHANNEL_MESSAGE_RULES`、`MUX_ADAPTIVE_WIDTH_RULES`、
  `MUX_CHANNEL_OPEN_PLAN_RULES` 仍保持 `@table:*` 治理注解与既有公开路径。

## 边界

- 纯策略 owner：`packages/daemon-lite/src/skeleton/mux_protocol_policy.rs`
  （`// @chip:circuit-pure`，零 `if` / `match`，登记在 repo governance compile-time /
  zero-branch circuit 清单）。
- 薄壳/IO：`skeleton/protocol.rs` 通过 `pub use super::mux_protocol_policy::*;` 保持
  `skeleton::protocol::*` 公开 API 与 ontology authority path
  `skeleton::protocol::MUX_OUTER_FRAME_RULES` 可解析，帧收发、状态管理与 handler 逻辑不变。
- `skeleton/mod.rs` 仅声明 `pub(crate) mod mux_protocol_policy;`，无第二策略真源。

## 验证门禁

- `cargo test --manifest-path packages/daemon-lite/Cargo.toml --locked`
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `node ./scripts/check-v1-appsdk-governance.mjs`
