# Traversal WebRTC socket backends policy chips truth (`zterm-network`)

日期：2026-12-22
状态：active

## 结论

`packages/shared/src/connection/traversal/socket-backends-chips.ts` 的四条 WebRTC
traversal 后端纯策略已迁入 `rust/crates/zterm-network/src/socket_backends.rs`，经零
host import 的 `network_wasm` 导出四条 2-chip 电路：

- `socket_backends.webrtc_ready_state`：按 disposed / published-open / dataChannel
  readyState / signal socket readyState 分类并查表投影 `0|1|2|3` readyState。
- `socket_backends.webrtc_route_detect`：分类 nominated candidate-pair 与 TURN relay
  候选，查表决定 `rtc-relay` 提升、relayTransport 更新与是否 emit selected pair。
- `socket_backends.webrtc_connection_state`：将 PeerConnection state 归类为
  failed/closed/disconnected/connected/other，查表输出 action 与 closeCode。
- `socket_backends.webrtc_signal_frame`：分类 rtc-error/rtc-answer/rtc-candidate/other
  帧与 ICE candidate 资格/队列满状态，查表输出 signaling frame action。
- 模块顶部 `// @chip:circuit-pure`，生产代码零手写 `if` / `match`，使用
  `pipeline_runtime::operators::{cmp, logic}` 与编译期 `StaticChain`。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/socket_backends.rs`；芯片登记在
  `rust/bins/zterm-media-rs/src/ontology.rs`（`ChipRegistryRow`）与 repo governance
  compile-time / zero-branch circuit 清单。
- WASM 薄壳：`rust/crates/zterm-network/examples/network_wasm.rs` 新增
  `socket_backends_webrtc_{ready_state,route_detect,connection_state,signal_frame}`。
- Cold-table 数据/类型继续由 `socket-backends-chips.ts` 导出并保留 `@table:decisions`；
  四个 `RTC_BACKEND_*_CHIPS.run(table, input)` 只做序列化 + `evalNetworkWasm` 薄壳，
  自定义 cold-table 替换语义由 Rust 表匹配保留。移除了
  `packages/shared/src/config/chip-registry.ts` 四条已无实现的 `.chips` 旧登记。
- `socket-backends.ts` 的 WebRTC peer/socket/timer 编排保持 TS shell，不扩权、不改
  terminal buffer/renderer 真源；既有 `socket-backends-chips.test.ts` 4 项与
  `socket.initial-attempt.test.ts` 35 项通过。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs --bin zterm-media-rs`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/connection src/fsm src/files`
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `python3 ~/.agents/skills/table-driven-architecture/scripts/table_tool.py audit --root packages/shared/src --live --check-code --strict`
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-v1-appsdk-governance.mjs`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`