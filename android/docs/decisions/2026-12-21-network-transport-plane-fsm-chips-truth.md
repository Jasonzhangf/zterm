# Network transport plane FSM chips truth (`zterm-network`)

日期：2026-12-21
状态：active

## 结论

`rust/crates/zterm-network/src/network_transport_plane.rs` 是控制面 WebSocket、低延迟小包
DataChannel、可靠输入 DataChannel 与批量视频媒体解耦平面的唯一运行期策略真源，经零 host
import 的 `network_wasm` 导出两条 2-chip 电路：

- `network_transport_plane.fsm_enabled_ops`：投影 `sendSmallPacketFast` / `sendControlWs` /
  `upgradeToDataChannel` / `dropCoalescableMove` / `resetPlane` 的可用性与禁用原因。
- `network_transport_plane.fsm_transition`：求值 CONTROL_WS_* / FAST_DC_OPENED /
  RELIABLE_DC_OPENED / DC_CLOSED / BUFFERED_BYTES_UPDATED / RESET，保持 ordered state
  derivation（DataChannel 优先、16KiB 高水位背压、DataChannel 关闭后退回
  `DEGRADED_WS_FALLBACK`）、`enteredStateAtMs` 仅在状态变化时推进，并投影
  `fast-dc` / `reliable-dc` / `control-ws` / `none` activeLane。
- 两条电路均为 `// @chip:circuit-pure`、生产代码零手写 `if` / `match`，使用
  `pipeline_runtime::operators::{cmp, logic, lut, mux}` 与编译期 `StaticChain`。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/network_transport_plane.rs`
  （`@table:decisions` 对象登记在 `rust/bins/zterm-media-rs/src/ontology.rs` 与 repo
  governance compile-time / zero-branch circuit 清单）。
- WASM 薄壳：`rust/crates/zterm-network/examples/network_wasm.rs` 新增
  `network_transport_plane_enabled_ops` / `network_transport_plane_transition` 分发。
- TS 薄壳：`packages/shared/src/fsm/network-transport-plane-fsm.ts` 仅保留类型、初始
  memory 构造、兼容/审计数据清单与 `evalNetworkWasm` 调用；不再在 JS 中执行状态推导、
  active-lane 判定或 transition reduce。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/fsm src/files`
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `node ./scripts/check-v1-appsdk-governance.mjs`
