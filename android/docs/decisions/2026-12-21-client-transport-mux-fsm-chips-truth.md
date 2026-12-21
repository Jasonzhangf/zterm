# Client transport mux FSM chips truth (`zterm-network`)

日期：2026-12-21
状态：active

## 结论

`rust/crates/zterm-network/src/client_transport_mux.rs` 是客户端物理传输 + mux channel
生命周期的唯一运行期策略真源，经零 host import 的 `network_wasm` 导出两条 2-chip 电路：

- `client_transport_mux.fsm_enabled_ops`：投影 `connect` / `openChannel` / `sendFrame` /
  `closeChannel` / `disconnect` 可用性与禁用原因，保持 channel 状态与 transport 状态
  双重 guard。
- `client_transport_mux.fsm_transition`：求值 generation 隔离（stale generation 显式拒绝）、
  CONNECT / TRANSPORT_OPENED / BACKPRESSURE_* / TRANSPORT_CLOSED / CHANNEL_OPEN_START /
  CHANNEL_OPEN_ACK / CHANNEL_OPEN_FAILED / CHANNEL_CLOSE，保持背压不重连、打开失败原子
  清除 phantom channel、物理关闭清空全部 channel 的语义。
- 两条电路均为 `// @chip:circuit-pure`、生产代码零手写 `if` / `match`，使用
  `pipeline_runtime::operators::{cmp, logic, lut, mux}` 与编译期 `StaticChain`。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/client_transport_mux.rs`
  （`@table:decisions` 对象登记在 `rust/bins/zterm-media-rs/src/ontology.rs` 与 repo
  governance compile-time / zero-branch circuit 清单）。
- WASM 薄壳：`rust/crates/zterm-network/examples/network_wasm.rs` 新增
  `client_transport_mux_enabled_ops` / `client_transport_mux_transition` 分发。
- TS 薄壳：`packages/shared/src/fsm/client-transport-mux-fsm.ts` 仅保留类型、初始
  memory 构造、兼容/审计数据清单与 `evalNetworkWasm` 调用；不再在 JS 中执行表格
  求值、generation guard 或 transition reduce。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/fsm src/files`
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `node ./scripts/check-v1-appsdk-governance.mjs`
