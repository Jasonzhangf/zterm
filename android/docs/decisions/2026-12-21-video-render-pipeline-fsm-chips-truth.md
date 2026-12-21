# Remote-window video render pipeline FSM chips truth (`zterm-network`)

日期：2026-12-21
状态：active

## 结论

`rust/crates/zterm-network/src/video_render_pipeline.rs` 是远程窗口视频渲染管线
（decode surface 就绪、live focus、overview crop、冻结帧占位、错误态与状态推导）的唯一
运行期策略真源，经零 host import 的 `network_wasm` 导出三条 2-chip 电路：

- `video_render_pipeline.fsm_enabled_ops`：投影 `paintLiveFocus` / `paintOverviewCrop` /
  `showFrozenPlaceholder` / `clearSurface` 的可用性与禁用原因。
- `video_render_pipeline.fsm_transition`：求值 ATTACH_STREAM / ENTER_OVERVIEW_CROP /
  LIVE_FRAME_DECODED / STREAM_RECONNECTING / RENDER_FAILED / DETACH_STREAM，保持冻结帧
  保留、非法帧拒绝、IDLE 拒绝、decodeOk 仅状态变化时推进 `enteredStateAtMs` 与 detach
  重置语义。
- `video_render_pipeline.derive_state`：按 TS 原优先级推导 RENDER_ERROR / IDLE /
  RENDERING_OVERVIEW_CROP / RENDERING_LIVE_FOCUS / RENDERING_FROZEN_PLACEHOLDER /
  AWAITING_FIRST_FRAME。
- 三条电路均为 `// @chip:circuit-pure`、生产代码零手写 `if` / `match`，使用
  `pipeline_runtime::operators::{cmp, logic, lut, mux}` 与编译期 `StaticChain`。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/video_render_pipeline.rs`
  （`@table:decisions` 对象登记在 `rust/bins/zterm-media-rs/src/ontology.rs` 与 repo
  governance compile-time / zero-branch circuit 清单）。
- WASM 薄壳：`rust/crates/zterm-network/examples/network_wasm.rs` 新增
  `video_render_pipeline_enabled_ops` / `video_render_pipeline_transition` /
  `video_render_pipeline_derive_state` 分发。
- TS 薄壳：`packages/shared/src/fsm/video-render-pipeline-fsm.ts` 仅保留类型、初始
  memory 构造、兼容/审计数据清单、`VIDEO_RENDER_VISIBILITY_TABLE` 声明式投影表与
  `evalNetworkWasm` 调用；不再在 JS 中执行状态推导、guard 或 transition reduce。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/fsm src/files`
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `node ./scripts/check-v1-appsdk-governance.mjs`
