# Traversal socket orchestration policy chips Wave 41 truth (`zterm-network`)

日期：2026-12-22
状态：active

## 结论

`packages/shared/src/connection/traversal/traversal-socket-chips.ts` 剩余四条策略已迁入
`rust/crates/zterm-network/src/traversal_socket.rs`，经零 host import 的 `network_wasm`
导出四条 2-chip 电路，至此该文件全部九条策略完成 Rust/WASM 算子化：

- `traversal.standard_message_route`：分类 inactive / awaiting-race-ready / mux-ready /
  open-confirmation 阻断事实并查表，输出 ignore / fail / promote / forward。
- `traversal.standby_control_gate`：按控制 op、standby host、pending settle、stage open、
  client close 与 standby routes 查表输出 allowed。
- `traversal.race_fallback_gate`：区分 flush-batch 与 attempt-confirmation 资格，查表输出
  skip / send-race-hello / fail-timed-out-provisional / promote-fallback。
- `traversal.initial_event_route`：按事件类型与 transaction generation guard 分类
  committed/blocked 事实并查表，输出初始 attempt 生命周期动作。
- 模块顶部 `// @chip:circuit-pure`，全部生产代码位于 `#[cfg(test)]` 之前，零手写
  `if` / `match`，使用 `pipeline_runtime::operators::{cmp, logic}` 与编译期 `StaticChain`。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/traversal_socket.rs`；芯片登记在
  `rust/bins/zterm-media-rs/src/ontology.rs`（`ChipRegistryRow`）。
- WASM 薄壳：`rust/crates/zterm-network/examples/network_wasm.rs` 新增
  `traversal_{standard_message_route,standby_control_gate,race_fallback_gate,initial_event_route}`。
- `traversal-socket-chips.ts` 仅保留 cold-table 数据/类型与九个 `*_CHIPS.run(table, input)`
  WASM 薄壳，已移除 `bindTypedChips` / `chip` / `l0TableDecide` 依赖；同时从
  `packages/shared/src/config/chip-registry.ts` 移除四条旧 `.chips` 登记，并从
  `scripts/check-repo-appsdk-governance.mjs` 的 `COMPILE_TIME_CHIP_JS_FILES` 移除该已全量迁移文件。
- `socket.ts` 的 socket/timer/relay 编排保持 TS shell，不扩权、不改 terminal
  buffer/renderer 真源；`traversal-socket-chips.test.ts` 3 项意图测试通过。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`（99 passed）
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs --bin zterm-media-rs`（128 passed, 3 ignored）
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/connection src/fsm src/files`（257 passed）
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `python3 ~/.agents/skills/table-driven-architecture/scripts/table_tool.py audit --root packages/shared/src --live --check-code --strict`（0 errors, 0 warnings）
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`（484 circuits / 1010 chips / 52 circuit-pure files）
- `node ./scripts/check-v1-appsdk-governance.mjs`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
