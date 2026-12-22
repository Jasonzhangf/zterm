# Android traversal-relay chips truth (`zterm-network`)

日期：2026-12-22
状态：active

## 结论

`android/src/traversal-relay/relay-server-chips.ts` 的 7 条与
`android/src/traversal-relay/relay-store-chips.ts` 的 8 条 `bindTypedChips` 电路已迁入
`rust/crates/zterm-network/src/android_traversal_relay.rs`，由零 host import `network_wasm`
导出 15 个 `android_relay_*` 句柄。cold table 仍随请求传入，保留表覆盖能力。

`relay_store.offline_device_cleanup` 的物理连接查询保留在 TS 宿主壳：先按原有短路条件判定是否
需要查询，再把 `hasPhysicalSocketConnection` 事实送入纯 Rust 电路。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/android_traversal_relay.rs`；
  WASM dispatch：`rust/crates/zterm-network/examples/network_wasm.rs`。
- HTTP/WebSocket 传输、文件读取与数据库写入仍留在 Android relay server/store 宿主层。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs --bin zterm-media-rs`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir android exec vitest run src/traversal-relay/relay-server-chips.test.ts src/traversal-relay/relay-store-chips.test.ts`
- `python3 ~/.agents/skills/table-driven-architecture/scripts/table_tool.py audit --root packages/shared/src --live --check-code --strict`
- `~/.local/bin/chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-v1-appsdk-governance.mjs`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `pnpm run verify:ci`
