# Stream-intent recovery decision chips truth (`zterm-network`)

日期：2026-12-21
状态：active

## 结论

`rust/crates/zterm-network/src/stream_recovery.rs` 是远程窗口串流恢复/重入决策表的唯一真源，
经零 host import 的 `network_wasm` 导出 2-chip 电路 `window.stream_recovery`：

- `chip_prepare_stream_recovery` 把 `op` / `recoveryState` / `connectionState` / `streamHealth` /
  `windowMatch` 通过 `lut::map_key_or` 映射为互斥位掩码，`hostReachable` 编码为 1/2；
- `chip_decide_stream_recovery` 通过 `lut::pla_unique` 求值 13 条
  `STREAM_RECOVERY_RULES` 决策表，保持全事实组合唯一命中、`delete-layout` 之外始终
  `preservePersistedIntent=true`、以及原有 `clearStaleRuntime` 行为；
- 电路为 `// @chip:circuit-pure`、零手写 `if` / `match`，使用
  `pipeline_runtime::operators::{logic, lut}` 与编译期 `StaticChain`。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/stream_recovery.rs`
  （`@table:decisions` 对象 `StreamIntentRecovery`，登记在
  `rust/bins/zterm-media-rs/src/ontology.rs` 与 repo governance compile-time /
  zero-branch circuit 清单）。
- WASM 薄壳：`rust/crates/zterm-network/examples/network_wasm.rs` 新增
  `stream_recovery_decide` 分发，仍为零 host import ABI。
- TS 薄壳：`packages/shared/src/fsm/stream-recovery-table.ts` 仅保留类型、兼容 manifest
  `STREAM_INTENT_RECOVERY_ROWS` 与 `evalNetworkWasm` 调用；不再保留 `when` 谓词 lambdas。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/fsm src/files`
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `node ./scripts/check-v1-appsdk-governance.mjs`
