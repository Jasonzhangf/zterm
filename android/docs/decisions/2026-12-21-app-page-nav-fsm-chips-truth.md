# Top-level app page navigation FSM chips truth (`zterm-network`)

日期：2026-12-21
状态：active

## 结论

`rust/crates/zterm-network/src/app_page_navigation.rs` 是客户端顶级页面导航状态机
（`CONNECTIONS <-> TERMINAL / STREAM / SETTINGS / CONNECTION_PROPERTIES`）的唯一运行期
策略真源，经零 host import 的 `network_wasm` 导出两条 2-chip 电路：

- `app_page_nav.fsm_enabled_ops`：投影 `openTuiSession` / `openStream` / `openSettings` /
  `openHostProps` / `closeStream` / `switchToTui` / `backToHome` 的可用性与禁用原因。
- `app_page_nav.fsm_transition`：unique 规则表求值 8 条迁移，保持 STREAM 与 TERMINAL 隔离
  （打开 stream 不覆盖 `activeTuiSessionId`）、`SWITCH_TO_TUI` 必须显式用户意图、空
  sessionId 拒绝、`BACK_TO_HOME` 清理 `editingHostId` 且仅在离开 STREAM 时清理
  `activeStreamSessionId`。
- 两条电路均为 `// @chip:circuit-pure`、生产代码零手写 `if` / `match`，使用
  `pipeline_runtime::operators::{cmp, logic, lut, mux}` 与编译期 `StaticChain`。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/app_page_navigation.rs`
  （`@table:decisions` 对象登记在 `rust/bins/zterm-media-rs/src/ontology.rs` 与 repo
  governance compile-time / zero-branch circuit 清单）。
- WASM 薄壳：`rust/crates/zterm-network/examples/network_wasm.rs` 新增
  `app_page_nav_enabled_ops` / `app_page_nav_transition` 分发。
- TS 薄壳：`packages/shared/src/fsm/app-page-navigation-fsm.ts` 仅保留类型、初始 memory
  构造、兼容/审计数据清单与 `evalNetworkWasm` 调用；不再在 JS 中执行 guard、to/reduce 或
  禁用原因逻辑。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/fsm src/files`
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `node ./scripts/check-v1-appsdk-governance.mjs`
