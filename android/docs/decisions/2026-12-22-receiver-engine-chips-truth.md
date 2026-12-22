# Receiver engine cold-slot chips truth (`zterm-network`)

日期：2026-12-22
状态：active

## 结论

`packages/shared/src/remote-window/receiver-engine-chips.ts` 中的两条 TS `bindTypedChips` 策略电路
（`receiver_engine.stats_recovery.chips`、`receiver_engine.peer_lifecycle.chips`）
及纯算术辅助（`foldReceiverStatsDeltas`、`resolveReceiverPeerHealth`）已迁入
`rust/crates/zterm-network/src/receiver_engine.rs`，由零 host import `network_wasm`
导出：

- `receiver_stats_fold`：nullable 计数器差量、码率/丢包/抖动折叠。
- `receiver_stats_recovery_plan`：3-chip `receiver_engine.stats_recovery` 电路
  （fold -> classify evidence -> decide ordered recovery table）。
- `receiver_peer_health_resolve`：connection + ICE 状态经冷健康表归一。
- `receiver_peer_lifecycle_plan`：2-chip `receiver_engine.peer_lifecycle` 电路
  （resolve health -> transition spec matcher）。

TS 侧只保留 `evalNetworkWasm` 薄壳与 `@table:*` 冷数据导出；删除
`receiver_engine.stats_recovery.chips` / `receiver_engine.peer_lifecycle.chips`
两条旧 TS 芯片登记，在 `rust/bins/zterm-media-rs/src/ontology.rs` 新增对应 Rust
芯片登记。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/receiver_engine.rs`；
  WASM dispatch：`rust/crates/zterm-network/examples/network_wasm.rs`。
- `RECEIVER_PEER_LIFECYCLE_TRANSITIONS` 保留可扩散的 `guardHealth` 元数据，使
  覆盖 `transitions` 的 `to`/`actions` 仍能按数据进入 Rust matcher。
- `readReceiverInboundCounters` 保留为 report 字段读取/清洗薄壳；平台 WebRTC
  生命周期与定时器壳不变。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`（105 passed）
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs --bin zterm-media-rs`（128 passed, 3 ignored）
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/operators src/connection src/fsm src/files src/diagnostics src/remote-window`（421 passed）
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `python3 ~/.agents/skills/table-driven-architecture/scripts/table_tool.py audit --root packages/shared/src --live --check-code --strict`（0 errors, 0 warnings）
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`（476 circuits / 993 chips / 479 registered chips / 55 circuit-pure files，0 errors）
- `node ./scripts/check-v1-appsdk-governance.mjs`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
