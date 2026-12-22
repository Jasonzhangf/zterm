# CLI account-client chips truth (`zterm-network`)

日期：2026-12-22
状态：active

## 结论

`packages/cli/src/operators/cli-account-client-chips.ts` 的 4 条 `bindTypedChips` 电路已迁入
`rust/crates/zterm-network/src/cli_account_client.rs`，由零 host import `network_wasm` 导出：

- `cli_account_client.slot_server_error` -> `cli_account_client_slot_server_error`
- `cli_account_client.slot_http_action` -> `cli_account_client_slot_http_action`
- `cli_account_client.http_response_gate` -> `cli_account_client_http_response_gate`
- `cli_account_client.relay_url_validate` -> `cli_account_client_relay_url_validate`

每条电路保持 2-chip 结构，cold table 随请求传入，保留 TS 侧冻冷表覆盖能力。TS 侧仅保留
`evalNetworkWasm` 薄壳、类型与冻冷表；移除 shared chip-registry 中 4 条旧登记，在
`rust/bins/zterm-media-rs/src/ontology.rs` 补齐 4 条 Rust 芯片登记。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/cli_account_client.rs`；
  WASM dispatch：`rust/crates/zterm-network/examples/network_wasm.rs`。
- Relay base URL 的 WHATWG `new URL()` 解析与规范化属于 host Web API shell，保留在
  `cli-account-client-chips.ts` 的 `classifyRelayUrlHostFacts`，把解析事实交给 Rust/WASM
  做表决策（与 `bridge_endpoint` 的边界一致）。
- 账号请求 fetch、错误类构造与 CLI 输出仍留在 `account-client.ts`。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`（130 passed）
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
