# UI projection chips truth (`zterm-network`)

日期：2026-12-21
状态：active

## 结论

`rust/crates/zterm-network/src/ui_projection.rs` 是共享 UI 投影层的唯一运行期策略真源，
经零 host import 的 `network_wasm` 导出七条 2-chip 电路：

- `ui_projection.ota_button`：应用更新按钮 label / tone / action / disabled / tooltip，
  消费 `app-update-ota` enabled ops。
- `ui_projection.network_route`：网络路由 badge / tone / fallback relay 标记。
- `ui_projection.stream_lifecycle`：串流状态文案、错误覆盖、retry/takeover/stop 按钮可见性。
- `ui_projection.viewport_zoom`：viewport 模式文案与 pan/reset/switch 能力投影。
- `ui_projection.file_transfer`：文件传输状态文案、tone 与 pause/resume/retry/cancel 能力。
- `ui_projection.transport_session_status`：idle/connecting/connected/error 标签与 tone。
- `ui_projection.session_runtime_capability`：session 生命周期到 buffer sync/open entry/
  connected control/TUI connection state 的能力投影，缺失或未知状态回落全 false 与
  `disconnected`。
- 七条电路均为 `// @chip:circuit-pure`、生产代码零手写 `if` / `match`，使用
  `pipeline_runtime::operators::{cmp, logic, lut, mux}` 与编译期 `StaticChain`。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/ui_projection.rs`
  （`@table:decisions` 对象登记在 `rust/bins/zterm-media-rs/src/ontology.rs` 与 repo
  governance compile-time / zero-branch circuit 清单）。
- WASM 薄壳：`rust/crates/zterm-network/examples/network_wasm.rs` 新增七条
  `ui_projection_*` 分发。
- TS 薄壳：`packages/shared/src/fsm/ui-projection-tables.ts` 仅保留类型、初始/兼容
  声明式投影数据表、`@table:ui` 审计标注与 `evalNetworkWasm` 调用；不再在 JS 中执行
  label 分支、disabled 判定、op 查找或 session capability 分支。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/fsm src/files`
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `node ./scripts/check-v1-appsdk-governance.mjs`
