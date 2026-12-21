# Terminal follow/reading scroll FSM chips truth (`zterm-network`)

日期：2026-12-21
状态：active

## 结论

`rust/crates/zterm-network/src/terminal_follow_scroll.rs` 是终端 renderer 侧
follow / reading / programmatic-scroll / layout-settle 状态机与 "scrollToBottom"
选项投影的唯一运行期策略真源，经零 host import 的 `network_wasm` 导出两条 2-chip 电路：

- `terminal_follow_scroll.fsm_enabled_ops`：投影 `scrollToBottom` / `enterReading` /
  `beginLayoutSettle` / `autoFollowOutput` 的可用性与禁用原因。
- `terminal_follow_scroll.fsm_transition`：ordered 规则表求值用户上滚、回底、程序化滚动起止、
  layout settle 起止与 output append；保持 reading 下 output append 不拖动
  `renderBottomIndex`、programmatic/layout end 根据 `atBottom` 回 follow 或 reading、
  `OUTPUT_APPENDED` 在 follow 态同步推进 `renderBottomIndex` 与 `totalLines`。
- 两条电路均为 `// @chip:circuit-pure`、生产代码零手写 `if` / `match`，使用
  `pipeline_runtime::operators::{cmp, logic, lut, mux}` 与编译期 `StaticChain`。

## 边界

- 本次仅迁移 `client.renderer_window` 的纯 follow/reading 策略算子；不改变
  buffer manager / daemon mirror / sparse buffer / DOM renderer 的 ownership，
  不引入第二套 renderer window 真相，不改变 follow/reading 的架构边界。
- 纯策略 owner：`rust/crates/zterm-network/src/terminal_follow_scroll.rs`
  （`@table:decisions` 对象登记在 `rust/bins/zterm-media-rs/src/ontology.rs` 与 repo
  governance compile-time / zero-branch circuit 清单）。
- WASM 薄壳：`rust/crates/zterm-network/examples/network_wasm.rs` 新增
  `terminal_follow_scroll_enabled_ops` / `terminal_follow_scroll_transition` 分发。
- TS 薄壳：`packages/shared/src/fsm/terminal-follow-scroll-fsm.ts` 仅保留类型、初始
  memory 构造、兼容/审计数据清单与 `evalNetworkWasm` 调用；不再在 JS 中执行 ordered
  transition matching 或 reduce。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/fsm src/files`
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `node ./scripts/check-v1-appsdk-governance.mjs`
