# CLI hub chips truth (`zterm-network`)

日期：2026-12-22
状态：active

## 结论

`packages/cli/src/operators/cli-hub-chips.ts` 的 4 条 `bindTypedChips` 策略电路已迁入
`rust/crates/zterm-network/src/cli_hub.rs`，由零 host import `network_wasm` 导出 4 个 handler：

- `cli_hub_command_dispatch`：`cli_hub.command_dispatch`
- `cli_hub_ttl_parse`：`cli_hub.ttl_parse`
- `cli_hub_backend_admission`：`cli_hub.backend_admission`
- `cli_hub_option_classify`：`cli_hub.option_classify`

每条电路保持 2-chip 结构：classify facts -> `l0.table_decide`。命令/选项分类使用 ordered
首匹配，TTL/后端准入使用 unique 精确唯一匹配，均通过请求携带 cold table，保留 TS 侧冻冷表
覆盖能力。TS 侧仅保留 `evalNetworkWasm` 薄壳、类型与 `@table:*` 冻冷表；删除
`cli-hub-chips.ts` 的 compile-time JS chip 登记，在
`rust/bins/zterm-media-rs/src/ontology.rs` 新增 4 条 Rust 芯片登记。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/cli_hub.rs`；
  WASM dispatch：`rust/crates/zterm-network/examples/network_wasm.rs`。
- Direct-path LAN/Tailscale 分类保持原 TS 规则（`192.168.`/`10.`/`172.16-31.` 以及
  `100.` 前缀）；CLI 命令解析与 Hub IO 编排壳不变。
- 同步把 `traversal-socket-chips.ts` 与 `reliable-input-queue-chips.ts` 的 WASM 薄壳类型
  注解收敛为 `WasmChip<Table, Input, Output>`，使 CLI `tsc --noEmit` 可完整通过。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`（107 passed）
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs --bin zterm-media-rs`（128 passed, 3 ignored）
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/cli exec tsc --noEmit`
- `pnpm --dir packages/cli test`（396 passed, 1 skipped）
- `pnpm --dir packages/shared exec vitest run src/operators src/connection src/fsm src/files src/diagnostics src/remote-window`（421 passed）
- `pnpm --dir packages/shared exec vitest run src/terminal`（214 passed）
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `python3 ~/.agents/skills/table-driven-architecture/scripts/table_tool.py audit --root packages/shared/src --live --check-code --strict`（0 errors, 0 warnings）
- `~/.local/bin/chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`（476 circuits / 993 chips / 479 registered chips / 57 circuit-pure files，0 errors）
- `node ./scripts/check-v1-appsdk-governance.mjs`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
