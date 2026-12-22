# Traversal socket orchestration policy chips truth (`zterm-network`)

日期：2026-12-22
状态：active

## 结论

`packages/shared/src/connection/traversal/traversal-socket-chips.ts` 的前五条纯编排策略已迁入
`rust/crates/zterm-network/src/traversal_socket.rs`，经零 host import 的 `network_wasm`
导出五条 2-chip 电路：

- `traversal.candidate_batch_plan`：按 selectable diagnostics / tierCost / standby host
  组装候选批次（Rust 只返回 `batchIndices`，TS 薄壳按索引回填原始候选对象，保持对象身份）。
- `traversal.standard_open_route`：分类 inactive open 与 open confirmation 状态并查表。
- `traversal.standard_close_route`：分类 superseded-unsettled close 并查表。
- `traversal.initial_failure_fallback`：判定 auth termination 与未携带 token query 的
  直连 `ws` 能否越过认证回退到 RTC；WHATWG URL token query 提取保留为 TS shell 预计算
  输入 `hasNonEmptyTokenQueryParam`，Rust 只做纯判定。
- `traversal.initial_control_gate`：判定 active attempt 资格与 open requirement 是否满足。
- 模块顶部 `// @chip:circuit-pure`，生产代码零手写 `if` / `match`，使用
  `pipeline_runtime::operators::{cmp, logic}` 与编译期 `StaticChain`。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/traversal_socket.rs`；芯片登记在
  `rust/bins/zterm-media-rs/src/ontology.rs`（`ChipRegistryRow`）与 repo governance
  compile-time / zero-branch circuit 清单。
- WASM 薄壳：`rust/crates/zterm-network/examples/network_wasm.rs` 新增
  `traversal_{candidate_batch_plan,standard_open_route,standard_close_route,initial_failure_fallback,initial_control_gate}`。
- Cold-table 数据/类型继续由 `traversal-socket-chips.ts` 导出并保留 `@table:decisions`；
  五个 `*_CHIPS.run(table, input)` 只做序列化 + `evalNetworkWasm` 薄壳，支持自定义
  cold-table 替换。移除了 `packages/shared/src/config/chip-registry.ts` 对应五条旧
  `.chips` 登记。
- 其余四条 `traversal.{standard_message_route,standby_control_gate,race_fallback_gate,initial_event_route}` 已在 Wave 41 迁入同一模块，见 `2026-12-22-traversal-socket-chips-wave41-truth.md`。
- `socket.ts` 的 socket/timer/relay 编排保持 TS shell，不扩权、不改 terminal buffer/renderer 真源；
  `traversal-socket-chips.test.ts` 删除已不存在的 `.inspect()` 断言，其余意图测试通过。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`（97 passed）
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs --bin zterm-media-rs`（128 passed, 3 ignored）
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/connection src/fsm src/files`（257 passed）
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `python3 ~/.agents/skills/table-driven-architecture/scripts/table_tool.py audit --root packages/shared/src --live --check-code --strict`（0 errors, 0 warnings）
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-v1-appsdk-governance.mjs`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
