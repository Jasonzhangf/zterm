# CLI terminal-session chips truth (`zterm-network`)

日期：2026-12-22
状态：active

## 结论

`packages/cli/src/operators/cli-terminal-session-chips.ts` 的 4 条 `bindTypedChips` 电路已迁入
`rust/crates/zterm-network/src/cli_terminal_session.rs`，由零 host import `network_wasm` 导出：

- `cli_terminal_session.local_command_route` -> `cli_terminal_session_local_command`
- `cli_terminal_session.connection_event_route` -> `cli_terminal_session_connection_event`
- `cli_terminal_session.exit_synthesis` -> `cli_terminal_session_exit_synthesis`
- `cli_terminal_session.stage_failure_policy` -> `cli_terminal_session_stage_failure`

每条电路保持 2-chip 结构，cold table 随请求传入，保留 TS 侧冻冷表覆盖能力。TS 侧仅保留
`evalNetworkWasm` 薄壳、类型与冻冷表；移除 shared chip-registry 中 4 条旧登记，在
`rust/bins/zterm-media-rs/src/ontology.rs` 补齐 4 条 Rust 芯片登记，测试移除已不存在的
`.inspect()` 断言。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/cli_terminal_session.rs`；
  WASM dispatch：`rust/crates/zterm-network/examples/network_wasm.rs`。
- 终端流、连接事件、信号监听、输入输出与清理生命周期仍留在 `packages/cli/src/terminal-session.ts`。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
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
