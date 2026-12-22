# Android session context chips truth (`zterm-network`)

日期：2026-12-22
状态：active

## 结论

Android 会话上下文/缓冲区/传输的 8 个 `session-*-chips.ts` 文件共 31 条
`bindTypedChips` 电路已迁入 `rust/crates/zterm-network/src/android_session_chips.rs`，
由 `network_wasm` 导出 31 个 `android_session_*`（Value 桥接）句柄。冷表仍随请求传入，
保留表覆盖能力。

- 缓冲区与同步（8 条）：`session_buffer_helpers` 4 条（frame repair/rejection、post-apply visible range、full-tail authority）与 `buffer` 4 条（head pull plan、pull suppression gate、sync epoch gate、post-apply follow-up）。
- 生命周期与远程窗口（7 条）：`session` 3 条（connect reuse、close disposition、schedule reconnect）与 `session_remote_window` 4 条（transport poll、media ICE route、stream start preflight、payload envelope）。
- 传输、复用与即时传输（16 条）：`session_transfer` 5 条、`session` mux/failure/target 7 条、`session_transport` 4 条（network signal sweep、probe admission、probe failure route、live buffer admission）。

缓冲区读取修复、follow pull、pull coverage/exact snapshot 与 repair signature 的计算在
Rust 内按 `zterm-terminal` 既有纯策略语义对齐（含 authoritative available end 与
`missingRanges` 签名）；Android TS 文件仅保留 `evalNetworkWasm` 薄壳与冻冷表。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/android_session_chips.rs`；
  WASM dispatch：`rust/crates/zterm-network/examples/network_wasm.rs`；
  ontology/registry：`rust/bins/zterm-media-rs/src/ontology.rs`、
  `packages/shared/src/config/chip-registry.ts`。
- WebSocket/MUX 传输、resize、timer、文件读写与 React state 仍留在 Android 宿主层。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs --bin zterm-media-rs`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir android exec vitest run src/contexts/android-session-chips-l0.test.ts src/pages/wave10-core-surfaces-chips.test.ts src/pages/wave12-chipspec-runtimes.test.ts src/pages/wave13-remote-window-chipspec.test.ts src/pages/wave14-tui-buffer-chipspec.test.ts src/pages/wave6-orchestration-chips.test.ts src/pages/wave7-runtime-chips.test.ts`
- `pnpm --dir android exec tsc --noEmit`
- `pnpm --dir packages/shared exec vitest run src/operators src/connection src/fsm src/files src/diagnostics src/remote-window`
- `pnpm --dir packages/shared exec vitest run src/terminal`
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `python3 ~/.agents/skills/table-driven-architecture/scripts/table_tool.py audit --root packages/shared/src --live --check-code --strict`
- `~/.local/bin/chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-v1-appsdk-governance.mjs`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `pnpm run verify:ci`
