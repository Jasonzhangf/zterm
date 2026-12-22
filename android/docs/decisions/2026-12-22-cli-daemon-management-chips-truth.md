# CLI daemon-management chips truth (`zterm-network`)

日期：2026-12-22
状态：active

## 结论

`packages/cli/src/operators/cli-daemon-management-chips.ts` 的 4 条 `bindTypedChips` 电路已迁入
`rust/crates/zterm-network/src/cli_daemon_management.rs`，由零 host import `network_wasm` 导出：

- `cli_daemon_management.public_manifest_validation` -> `cli_daemon_management_public_manifest`
- `cli_daemon_management.payload_compatibility` -> `cli_daemon_management_payload_compat`
- `cli_daemon_management.darwin_helper_probe` -> `cli_daemon_management_native_probe`
- `cli_daemon_management.readonly_command_preflight` -> `cli_daemon_management_readonly_preflight`

每条电路保持 2-chip 结构，cold table 随请求传入，保留 TS 侧冻冷表覆盖能力。TS 侧仅保留
`evalNetworkWasm` 薄壳、类型与冻冷表；移除 shared chip-registry 中 4 条旧登记，在
`rust/bins/zterm-media-rs/src/ontology.rs` 补齐 4 条 Rust 芯片登记；`wave15` 测试移除已不存在的
`.inspect()` 断言。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/cli_daemon_management.rs`；
  WASM dispatch：`rust/crates/zterm-network/examples/network_wasm.rs`。
- 文件系统探测、进程/exe 检查、native addon 加载与 CLI 输出仍留在 TS/Node 壳层。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`（134 passed）
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs --bin zterm-media-rs`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/cli exec tsc --noEmit`
- `pnpm --dir packages/cli test`
- `pnpm --dir packages/shared exec vitest run src/operators src/connection src/fsm src/files src/diagnostics src/remote-window`
- `pnpm --dir packages/shared exec vitest run src/terminal`
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `python3 ~/.agents/skills/table-driven-architecture/scripts/table_tool.py audit --root packages/shared/src --live --check-code --strict`
- `~/.local/bin/chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-v1-appsdk-governance.mjs`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `pnpm run verify:ci`
