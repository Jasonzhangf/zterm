# Viewport zoom/pan FSM chips truth (`zterm-network`)

日期：2026-12-21
状态：active

## 结论

`rust/crates/zterm-network/src/viewport_zoom_pan.rs` 是视口适配、缩放/平移、IME 抬升、
显示模式与 PiP 锁定的唯一运行期策略真源，经零 host import 的 `network_wasm` 导出两条
2-chip 电路：

- `viewport.zoom_pan_enabled_ops`：投影 `zoomIn` / `zoomOut` / `pan` / `resetZoom` /
  `switchDisplayMode` 的可用性与禁用原因（含 PiP 锁定、max/min scale、baseline pan 判定）。
- `viewport.zoom_pan_transition`：以 ordered rule 表求值 `SET_PIP` / `SET_DISPLAY_MODE` /
  `ZOOM_TO` / `PAN_BY` / `RESET_VIEWPORT` / `IME_LIFT_CHANGED`，保持 `resolveBaseState`
  优先级（IME_LIFTED > ZOOMED_INTERACTIVE > FILL_CONTAINER / FIT_WIDTH_CENTERED）、缩放与
  pan 的 clamp、IME lift 的 round-and-clamp、PiP 拒绝零 mutation 与恢复状态语义。
- 两条电路均为 `// @chip:circuit-pure`、生产代码零手写 `if` / `match`，使用
  `pipeline_runtime::operators::{cmp, logic, lut, mux}` 与编译期 `StaticChain`。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/viewport_zoom_pan.rs`
  （`@table:decisions` 对象登记在 `rust/bins/zterm-media-rs/src/ontology.rs` 与 repo
  governance compile-time / zero-branch circuit 清单）。
- WASM 薄壳：`rust/crates/zterm-network/examples/network_wasm.rs` 新增
  `viewport_zoom_pan_enabled_ops` / `viewport_zoom_pan_transition` 分发。
- TS 薄壳：`packages/shared/src/fsm/viewport-zoom-pan-fsm.ts` 仅保留类型、初始 memory
  构造、兼容/审计数据清单与 `evalNetworkWasm` 调用；不再在 JS 中执行 clamp、状态推导或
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
