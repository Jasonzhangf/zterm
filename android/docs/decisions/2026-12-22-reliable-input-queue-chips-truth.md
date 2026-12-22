# Reliable input queue chips truth (`zterm-terminal`)

日期：2026-12-22
状态：active

## 结论

`packages/shared/src/terminal/reliable-input/reliable-input-queue-chips.ts` 的 4 条
`bindTypedChips` 策略电路已迁入 `rust/crates/zterm-terminal/src/reliable_input.rs`，
由零 host import `terminal_wasm` 导出 4 个 handler：

- `terminal_reliable_input_cli_no_replay`：`reliable_input.cli_no_replay_policy`
- `terminal_reliable_input_policy_application`：`reliable_input.policy_application`
- `terminal_reliable_input_pump_transport_gate`：`reliable_input.pump_transport_gate`
- `terminal_reliable_input_ack_admission`：`reliable_input.ack_admission`

每条电路保持 2-chip 结构：classify facts -> `l0.table_decide`（undefined 字段为通配符，
匹配多条报 `TABLE_RULE_AMBIGUOUS`，无匹配报 `TABLE_NO_MATCH`）。TS 侧仅保留
`evalTerminalWasm` 薄壳、类型与 `@table:*` 冻冷表；删除 4 条旧 TS 芯片登记
（`reliable_input.*.chips`），在 `rust/bins/zterm-media-rs/src/ontology.rs` 新增对应
Rust 芯片登记。

## 边界

- 纯策略 owner：`rust/crates/zterm-terminal/src/reliable_input.rs`；
  WASM dispatch：`rust/crates/zterm-terminal/examples/terminal_wasm.rs`。
- 不改 reliable-input queue 编排壳、wire 协议或 daemon/input 传输语义；input wire
  仍保持 string-only。
- `reliable-input-queue-chips.test.ts` 移除不再存在的 `.inspect()` 断言，保留
  frozen cold-table 与 cold-table 覆盖行为测试。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-terminal`（11 passed）
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs --bin zterm-media-rs`（128 passed, 3 ignored）
- `node packages/shared/scripts/build-terminal-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/terminal src/operators src/fsm src/files src/diagnostics src/remote-window src/connection`（635 passed）
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `python3 ~/.agents/skills/table-driven-architecture/scripts/table_tool.py audit --root packages/shared/src --live --check-code --strict`（0 errors, 0 warnings）
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`（476 circuits / 993 chips / 479 registered chips / 56 circuit-pure files，0 errors）
- `node ./scripts/check-v1-appsdk-governance.mjs`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
