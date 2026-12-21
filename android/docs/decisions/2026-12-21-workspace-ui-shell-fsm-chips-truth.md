# Workspace UI shell panel FSM chips truth (`zterm-network`)

日期：2026-12-21
状态：active

## 结论

`rust/crates/zterm-network/src/workspace_ui_shell.rs` 是 workspace / right-rail 互斥面板
（Network HUD、Quality/Route 菜单、Control Center、Diagnostics、App Picker、PiP）的唯一
运行期策略真源，经零 host import 的 `network_wasm` 导出两条 2-chip 电路：

- `workspace_ui_shell.fsm_enabled_ops`：投影 `openPanel` / `togglePanel` / `closePanel` /
  `enterPip` / `exitPip` 的可用性与禁用原因。
- `workspace_ui_shell.fsm_transition`：unique 规则表求值 10 条迁移，保持单面板互斥、
  toggle 同面板关闭、close 无面板拒绝、PiP 中拒绝面板意图、ENTER/EXIT PIP 的
  `previousPanel` 语义。
- 两条电路均为 `// @chip:circuit-pure`、生产代码零手写 `if` / `match`，使用
  `pipeline_runtime::operators::{cmp, logic, lut, mux}` 与编译期 `StaticChain`。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/workspace_ui_shell.rs`
  （`@table:decisions` 对象登记在 `rust/bins/zterm-media-rs/src/ontology.rs` 与 repo
  governance compile-time / zero-branch circuit 清单）。
- WASM 薄壳：`rust/crates/zterm-network/examples/network_wasm.rs` 新增
  `workspace_ui_shell_enabled_ops` / `workspace_ui_shell_transition` 分发。
- TS 薄壳：`packages/shared/src/fsm/workspace-ui-shell-fsm.ts` 仅保留类型、初始 memory
  构造、兼容/审计数据清单与 `evalNetworkWasm` 调用；不再在 JS 中执行 panel toggling 或
  transition reduce。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/fsm src/files`
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `node ./scripts/check-v1-appsdk-governance.mjs`
