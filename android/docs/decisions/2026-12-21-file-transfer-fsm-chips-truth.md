# File-transfer lifecycle FSM chips truth (`zterm-network`)

日期：2026-12-21
状态：active

## 结论

`rust/crates/zterm-network/src/file_transfer.rs` 是可续传文件上传/下载生命周期 FSM 的唯一真源，
经零 host import 的 `network_wasm` 导出两条 2-chip 电路：

- `transfer.fsm_enabled_ops`：`FILE_TRANSFER_ENABLED_OP_RULES` 表投影当前状态可用操作与原有
  disabledReason 文案，保留 `PAUSED -> resume` 与 `ERROR -> retry` 的严格区分。
- `transfer.fsm_transition`：`FILE_TRANSFER_TRANSITION_RULES` 表执行 13 条有序状态迁移，保留
  `START` 清零/取整 totalBytes、`CHUNK_PROGRESS` 单调推进、`COMPLETE` 对齐 totalBytes、
  `FAIL` 记录错误消息、终态 `DONE`/`CANCELLED` 不可变与拒绝时零 mutation 契约。
- 两条电路均为 `// @chip:circuit-pure`、零手写 `if` / `match`，使用
  `pipeline_runtime::operators::{logic, lut}` 与 `StaticChain` 编译期芯片链。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/file_transfer.rs`
  （`@table:decisions` 对象 `FileTransferEnabledOps` / `FileTransferTransitions`，
  登记在 `rust/bins/zterm-media-rs/src/ontology.rs` 与 repo governance compile-time /
  zero-branch circuit 清单）。
- WASM 薄壳：`rust/crates/zterm-network/examples/network_wasm.rs` 新增
  `file_transfer_enabled_ops` / `file_transfer_transition` 分发，仍为零 host import ABI。
- TS 薄壳：`packages/shared/src/fsm/file-transfer-fsm.ts` 仅保留类型、初始 memory 构造、
  兼容 manifest 表视图与 `evalNetworkWasm` 调用；`FILE_TRANSFER_TRANSITION_TABLE` 为审计/
  兼容视图，不再作为运行时第二决策源。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/fsm src/files`
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `node ./scripts/check-v1-appsdk-governance.mjs`
