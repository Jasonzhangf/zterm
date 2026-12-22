# Recovery gate chips truth (`zterm-network`)

日期：2026-12-22
状态：active

## 结论

`packages/shared/src/operators/recovery-gate-chips.ts` 的两条 TS `bindTypedChips` 策略电路
（`shared.reconnect_gate.chips`、`shared.keyframe_recovery.chips`）已迁入
`rust/crates/zterm-network/src/recovery_gate.rs`，由零 host import `network_wasm`
导出 `reconnect_gate_plan` / `keyframe_recovery_plan`，TS 侧只保留直接
`evalNetworkWasm` 的 `{ run }` 薄壳。

- `shared.reconnect_gate`：2-chip 编译期电路
  （`l0.fsm_guard_transition` -> `l0.retry_backoff_fold`）。
- `shared.keyframe_recovery`：3-chip 编译期电路
  （`l0.fsm_guard_transition` -> `l0.retry_backoff_fold` -> `l0.table_decide`）。
- 迁移后 `l0.fsm_guard_transition` / `l0.retry_backoff_fold` / `l0.table_decide`
  仍由两条 Rust 编译期电路复用，netlist reuse 门槛保持通过。
- 冷表：serialized `transitionSpecs`、`backoff`、`commands` 由 TS 薄壳传入；
  `transitionSpecs` 以数据化 `from/on/to/reduce/refuse` 表达过渡语义，
  backoff/commands 覆盖仍会改变公开计划。既有函数式 `transitions` 保留给
  `l0.fsm_guard_transition` 原语测试使用。
- 删除 `packages/shared/src/config/chip-registry.ts` 两条旧 TS 芯片登记
  （`shared.reconnect_gate.chips`、`shared.keyframe_recovery.chips`），新增
  `rust/bins/zterm-media-rs/src/ontology.rs` 两条 Rust 芯片登记。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/recovery_gate.rs`；
  WASM dispatch：`rust/crates/zterm-network/examples/network_wasm.rs`；
  registry：`rust/bins/zterm-media-rs/src/ontology.rs`。
- 不改 terminal buffer / renderer / FSM 编排壳；本地 `l0-primitives.ts` 已在 chips-8 清理中移除（AppSDK v0.1.0031 接管 L0）。
- 同时清理 `l0-primitives.test.ts` 中依赖已删除 TS `.inspect()` 的
  L1 fan-in 测试块（Wave 43/44 迁除投影壳后的遗留）。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`（103 passed）
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs --bin zterm-media-rs`（128 passed, 3 ignored）
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/operators src/connection src/fsm src/files src/diagnostics src/remote-window`（421 passed）
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `python3 ~/.agents/skills/table-driven-architecture/scripts/table_tool.py audit --root packages/shared/src --live --check-code --strict`（0 errors, 0 warnings）
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`（476 circuits / 993 chips / 479 registered chips / 54 circuit-pure files，0 errors）
- `node ./scripts/check-v1-appsdk-governance.mjs`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
