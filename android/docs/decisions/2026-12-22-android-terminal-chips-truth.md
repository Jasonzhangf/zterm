# Android terminal / remote-window frontend chips truth (`zterm-network`)

日期：2026-12-22
状态：active

## 结论

Android Terminal 与 Remote Window 前端策略的 11 个 legacy `bindTypedChips` 文件、共 47 条电路已迁入
`rust/crates/zterm-network/src/android_terminal_chips.rs`，由 `network_wasm` 导出 47 个
`android_terminal_*` 句柄（`TerminalValueRequest { table, input }`，冷策略 `AndroidTerminalColdPolicy`）。
冷表（数组或 policy 对象）随请求传入，保留运行时覆盖能力。

- Terminal keyboard viewport（4）：shell height、keyboard toggle、IME emit、IME key route。
- Terminal quickbar（5）：shell surface、draft sync、split tool、file attach、row layout。
- Terminal page（4）：pane attach admission、tab swipe、workspace pane close、workspace restore。
- Terminal view（4）：mirror-fixed bounds、follow scroll guard、surface layer style、follow scroll target。
- Remote window overlay（4）：video primary mode、target select、fresh target match、stream setup admit。
- Remote window stream starter（4）：admission intent、video profile mode、launch dispatch、settlement policy。
- Remote window overlay projection（3）：close dialog、aspect resize、controller disposition。
- Remote window message（4）：input enqueue plan、input ack disposition、workspace atlas verify、quality settle outcome。
- Remote window video quality（4）：zoom capture factor、video pressure classify、adaptive step、initial network profile。
- Remote window surface input（7）：source rect、pinch disposition、classic double tap、wheel route、workspace pinch stage、pinch fullscreen mode、long press action。
- Remote window bottom docks（4）：composer IME、draft ack、occlusion、PC key dispatch。

Android TS 文件仅保留 `evalNetworkWasm` 薄壳与 `WasmTerminalChip` 接口；React/DOM、IME 生命周期、
手势事件、存储与网络副作用仍留在 Android 客户端。`Set`/回调等非 JSON 输入在薄壳边界归一化为数组/布尔值。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/android_terminal_chips.rs`。
- WASM dispatch：`rust/crates/zterm-network/examples/network_wasm.rs`。
- ontology/registry：`rust/bins/zterm-media-rs/src/ontology.rs`、`packages/shared/src/config/chip-registry.ts`。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs --bin zterm-media-rs`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir android exec vitest run src/pages/wave6-orchestration-chips.test.ts src/pages/wave7-runtime-chips.test.ts src/pages/wave8-video-quality-chips.test.ts src/pages/wave9-ui-input-chips.test.ts src/pages/wave10-core-surfaces-chips.test.ts src/pages/wave12-chipspec-runtimes.test.ts src/pages/wave16-terminal-keyboard-viewport-chipspec.test.ts src/pages/wave17-chipspec-runtimes.test.ts src/pages/wave18-chipspec-runtimes.test.ts src/components/terminal/RemoteWindowBottomDocks.test.tsx src/components/terminal/terminal-quickbar-shell-guards.test.ts src/components/terminal/RemoteWindowOverlay.gesture-matrix.test.tsx src/contexts/android-session-chips-l0.test.ts`
- `pnpm --dir android exec tsc --noEmit`
- `python3 ~/.agents/skills/table-driven-architecture/scripts/table_tool.py audit --root packages/shared/src --live --check-code --strict`
- `~/.local/bin/chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-v1-appsdk-governance.mjs`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `pnpm run verify:ci`
