# CLI client chips truth (`zterm-network`)

日期：2026-12-22
状态：active

## 结论

以下 3 个 CLI 策略文件的 3 条 `bindTypedChips` 电路已迁入
`rust/crates/zterm-network/src/cli_client.rs`，由零 host import `network_wasm` 导出 3 个 handler：

- `cli.argv.normalize` -> `cli_argv_normalize`（`cli-command-chips.ts`）
- `cli_auth.bootstrap` -> `cli_auth_bootstrap`（`cli-auth-bootstrap-chips.ts`）
- `cli_exec.session_select` -> `cli_exec_session_select`（`cli-exec-session-chips.ts`）

每条电路保持 2-chip 结构。argv 策略随请求携带 `policy`；auth bootstrap 与 exec session
使用 unique 精确/通配表匹配，cold table 随请求传入，保留 TS 侧冻冷表覆盖能力。TS 侧仅保留
`evalNetworkWasm` 薄壳、类型与冻冷表；`cli-command-chips.test.ts` 移除已不存在的
`.inspect()` 断言；删除 `packages/cli/src/config/chip-registry.ts` 中旧 auth/exec `.chips` 登记并移除已空的
`@table:chips` 模块，同时移除 `packages/shared/src/config/chip-registry.ts` 中旧 `cli.argv.normalize`
登记，在 `rust/bins/zterm-media-rs/src/ontology.rs` 新增 3 条 Rust 芯片登记。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/cli_client.rs`；
  WASM dispatch：`rust/crates/zterm-network/examples/network_wasm.rs`。
- CLI `exec` session IO、auth 本地存储与 daemon relay 访问仍保留在 TS 壳层，不在本电路内。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`（110 passed）
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs --bin zterm-media-rs`（128 passed, 3 ignored）
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/cli exec tsc --noEmit`
- `pnpm --dir packages/cli test`（396 passed, 1 skipped）
- `pnpm --dir packages/shared exec vitest run src/operators src/connection src/fsm src/files src/diagnostics src/remote-window`（421 passed）
- `pnpm --dir packages/shared exec vitest run src/terminal`（214 passed）
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `python3 ~/.agents/skills/table-driven-architecture/scripts/table_tool.py audit --root packages/shared/src --live --check-code --strict`（0 errors, 0 warnings）
- `~/.local/bin/chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`（476 circuits / 993 chips / 479 registered chips / 58 circuit-pure files，0 errors）
- `node ./scripts/check-v1-appsdk-governance.mjs`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
