# Resumable file-transfer resume policy chips truth (`zterm-network`)

日期：2026-12-22
状态：active

## 结论

`rust/crates/zterm-network/src/file_transfer_resume.rs` 是 resumable file-transfer 协议策略的
唯一运行期真源，经零 host import 的 `network_wasm` 导出六条 2-chip 电路：

- `file_transfer_resume.accept_proof`：下载前缀 SHA-256 proof 一致性校验、空前缀语义与
  `proofEchoed` 跨帧一致性门禁。
- `file_transfer_resume.validate_complete`：完成包 `totalBytes == expected == receivedBytes`
  且 `completedChunks == totalChunks ?? 0` 校验；缺失/非有限字段直接判无效。
- `file_transfer_resume.download_chunk_gate`：chunkIndex/totalChunks 安全整数、范围与
  已知 totalChunks 一致性；重复块相同则 `ignore`、冲突则 `reject`；base64 解码长度有效性与
  接收字节上限校验；输出 `accept | ignore | reject` 及协议错误文案。
- `file_transfer_resume.select_resume_event`：`PAUSED → RESUME`、`ERROR → RETRY`。
- `file_transfer_resume.compute_percent`：`done → 100`、非正总数 → `0`，其余按半点向上
  取整并封顶 99。
- `file_transfer_resume.resolve_parent_directory`：去尾斜杠后求父目录，根路径返回无父目录。
- 全部模块顶部 `// @chip:circuit-pure`，生产代码零手写 `if` / `match`，使用
  `pipeline_runtime::operators::{cmp, logic}` 与编译期 `StaticChain`。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/file_transfer_resume.rs`；芯片登记在
  `rust/bins/zterm-media-rs/src/ontology.rs`（`ChipRegistryRow`）与 repo governance
  compile-time / zero-branch circuit 清单。
- WASM 薄壳：`rust/crates/zterm-network/examples/network_wasm.rs` 新增六条
  `file_transfer_resume_*`。
- TS 薄壳：`packages/shared/src/files/file-transfer-resume.ts` 保留 Map/请求表、base64
  解码、SHA-256、时钟、重试序号与 FSM 事件编排；`finiteNumber` 仅做跨 WASM 边界数值钳制，
  所有协议判定经 `evalNetworkWasm` 调用 Rust 真源。格式化/截断展示 helpers 保留 TS。
- 新增 `packages/shared/src/files/file-transfer-resume-chips.test.ts` 覆盖 proof、chunk 重复/
  冲突/越界、完成校验、pause/resume 事件选择；mac `file-transfer-resume.test.ts` 覆盖进度与
  父目录回归。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs --bin zterm-media-rs`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/connection src/fsm src/files`
- `pnpm --dir mac exec vitest run src/components/file-transfer-resume.test.ts`
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-v1-appsdk-governance.mjs`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
