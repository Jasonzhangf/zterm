# Windows / iOS host admission chips truth (`zterm-network`)

日期：2026-12-22
状态：active

## 结论

Windows 与 iOS 剩余的 4 条 legacy `bindTypedChips` 电路已迁入
`rust/crates/zterm-network/src/host_chips.rs`，由 `network_wasm` 导出 3 个句柄
（`HostValueRequest { table, input }`，冷策略 `HostColdPolicy`）。

- `windows.workspace.target_admit`：host/port 校验与默认 session 归一化。
- `windows.remote_access_client`：pane 上限钳制、workspace fact 分类与 owner 行投影。
- `ios.native_host.admit_bridges`：core transport bridge 与设备能力 bridge 的准入校验。
- `ios_host.bind_adapter`：`packages/ios-host` WebView bridge 与 host transport 对象绑定校验。

Windows/iOS TS 文件仅保留 `evalNetworkWasm` 薄壳与 `WasmHostChip` 接口；iOS 原生对象引用不进入 JSON，
薄壳只传递 truthiness 投影并在校验通过后返回原 dep 引用。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/host_chips.rs`。
- WASM dispatch：`rust/crates/zterm-network/examples/network_wasm.rs`。
- ontology/registry：`rust/bins/zterm-media-rs/src/ontology.rs`、`packages/shared/src/config/chip-registry.ts`。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs --bin zterm-media-rs`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir win exec vitest run src/operators/workspace-target-chips.test.ts src/windows-architecture-truth.test.ts`
- `pnpm --dir win exec tsc --noEmit`
- `pnpm --dir ios run type-check`
- `python3 ~/.agents/skills/table-driven-architecture/scripts/table_tool.py audit --root packages/shared/src --live --check-code --strict`
- `~/.local/bin/chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-v1-appsdk-governance.mjs`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `pnpm run verify:ci`
