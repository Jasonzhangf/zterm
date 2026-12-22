# CLI slots chips truth (`zterm-network`)

日期：2026-12-22
状态：active

## 结论

`packages/cli/src/operators/cli-slots-chips.ts` 的 4 条 `bindTypedChips` 电路已迁入
`rust/crates/zterm-network/src/cli_slots.rs`，由零 host import `network_wasm` 导出 4 个 handler：

- `cli_slots.server_match` -> `cli_slots_server_match`
- `cli_slots.session_match` -> `cli_slots_session_match`
- `cli_slots.preview_verification` -> `cli_slots_preview_verify`
- `cli_slots.mutation_outcome` -> `cli_slots_mutation_outcome`

每条电路保持 2-chip 结构，cold table 随请求传入，保留 TS 侧冻冷表覆盖能力。TS 侧仅保留
`evalNetworkWasm` 薄壳、类型与冻冷表；`wave16-cli-slots-account-chipspec.test.ts` 移除已不存在的
`.inspect()` 断言；移除 `packages/shared/src/config/chip-registry.ts` 中 4 条旧 `cli_slots.*`
登记，在 `rust/bins/zterm-media-rs/src/ontology.rs` 新增 4 条 Rust 芯片登记。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/cli_slots.rs`；
  WASM dispatch：`rust/crates/zterm-network/examples/network_wasm.rs`。
- slot store IO、网络预览请求和 CLI 输出渲染仍保留在 CLI TS 壳层，不在本电路内。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`（126 passed）
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs --bin zterm-media-rs`（128 passed, 3 ignored）
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/cli exec tsc --noEmit`
- `pnpm --dir packages/cli test`
- `pnpm --dir packages/shared exec vitest run src/operators src/connection src/fsm src/files src/diagnostics src/remote-window`
- `pnpm --dir packages/shared exec vitest run src/terminal`
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `python3 ~/.agents/skills/table-driven-architecture/scripts/table_tool.py audit --root packages/shared/src --live --check-code --strict`
- `~/.local/bin/chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`（476 circuits / 993 chips / 479 registered chips / 62 circuit-pure files，0 errors）
- `node ./scripts/check-v1-appsdk-governance.mjs`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `pnpm run verify:ci`
