# Remote-window stream lifecycle FSM chips truth (`zterm-network`)

日期：2026-12-21
状态：active

## 结论

`rust/crates/zterm-network/src/remote_window_stream.rs` 是远程窗口串流会话生命周期
FSM 的唯一真源：启用操作投影（`window.stream_fsm_enabled_ops`）、带 guard 的
状态迁移与 memory reduction（`window.stream_fsm_transition`）以及 legacy phase 映射
（`window.stream_legacy_phase`）均通过零 import `network_wasm` 导出。
`packages/shared/src/fsm/remote-window-stream-fsm.ts` 只保留类型、初始 memory 构造、
导出 edge manifest 兼容视图与 wasm 薄包装。

- AppSDK 复用：legacy phase 映射改用 `pipeline_runtime::operators::lut::ordered_rule_decide`，
  保留 `error` 兜底并移除手写 `.iter().find().map().unwrap_or_else`。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/remote_window_stream.rs`
  （`// @chip:circuit-pure`，零 `if`/`match`，3 条 2-chip 电路；
  `STREAM_ENABLED_OP_RULES` / `STREAM_TRANSITION_RULES` / `LEGACY_PHASE_RULES`
  以 `@table:decisions` 声明并在 `rust/bins/zterm-media-rs/src/ontology.rs` 注册对象与
  ChipRegistryRow）。
- TS 薄壳：`enabledRemoteWindowStreamOperations` / `evaluateRemoteWindowStreamTransition` /
  `applyRemoteWindowStreamEvent` / `mapRemoteWindowStreamStateToLegacyPhase` 调用
  `window_stream_enabled_ops` / `window_stream_transition` / `window_stream_legacy_phase`；
  `REMOTE_WINDOW_STREAM_TRANSITION_SPEC` 与兼容 `REMOTE_WINDOW_STREAM_TRANSITION_TABLE`
  仅保留边清单数据，供索引/审计与测试断言。

## 验证门禁

- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `cargo test --manifest-path rust/Cargo.toml -p zterm-network`
- `pnpm --dir packages/shared exec vitest run src/fsm src/remote-window`
- `packages/shared` build type-check
