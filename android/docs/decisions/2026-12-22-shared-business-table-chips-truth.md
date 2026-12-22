# Shared business residual tables chips truth (`zterm-network`)

日期：2026-12-22
状态：active

## 结论

`packages/shared/src` 剩余业务表文件的表决策已全部迁出直接 TS 求值；除共享表引擎/原语核心
（`fsm/table-engine.ts`、`fsm/chips.ts`、`operators/l0-primitives.ts`）外，业务 TS 不再直接调用
`decideRow` / `l0TableDecide` / `bindTypedChips`。

- 新增 `rust/crates/zterm-network/src/shared_business_chips.rs` 与 3 个 Terminal 窗口芯片：
  - `shared_business.terminal_cache_trim.chips`（`shared_business_terminal_cache_trim`）：
    `resolveTerminalCacheTrimBounds` 的 preferredStart → preferredEnd → tail 缓冲窗口裁剪。
  - `shared_business.terminal_local_window.chips`（`shared_business_terminal_local_window`）：
    `resolveUnclampedDesiredLocalWindow` 的 noCurrentWindow → preserveCurrentWindow →
    advanceToSparseEnd → rewindToSparseStart → keepAligned 对齐决策。
  - `shared_business.terminal_update_kind.chips`（`shared_business_terminal_update_kind`）：
    `resolveTerminalBufferUpdateKind` 的 replace / append / prepend / patch 分类。
  - `network_wasm.rs` 新增 3 个 op dispatch，`ontology.rs` 新增 3 条 registry 行。
- 其余业务表迁移到既有 `decideWorkspaceExact` / `decideWorkspaceOrdered` WASM 决策薄壳：
  - `operators/transfer-hub-policy.ts`：`TRANSFER_HUB_ITEM_DELIVERY_RULES` 按 `kind` 唯一匹配。
  - `react/pane-stage-tree.tsx`：`TREE_SEAM_POLICY_RULES` 与 `SCROLLABLE_TILE_CLIP_RULES` 精确匹配。
  - `react/preview-rail-layout.ts`：`PROPORTIONAL_PREVIEW_RAIL_RULES` 按 `mode` 唯一匹配。
  - `react/preview-rail-gesture.ts`：`OVERSCROLL_RULES` 按声明式事实字段有序匹配（移除 undefined 占位字段）。
  - `remote-window/atlas-view-switch-fsm.ts`：`ATLAS_FRAME_COMMIT_GATE_TABLE` 按四类事实字段唯一匹配。
  - `remote-window/host-stream-control.ts`：`HOST_STREAM_CONTROL_SOURCE_TABLE` 按 live/relay 布尔事实唯一匹配。
- `connection/terminal-buffer-window-table.ts` 的 TS 表常量保留为声明式行形状（`op` / `id` / `kind`），
  但已删除闭包谓词与 trim/对齐/分类实现体，执行统一走 Rust/WASM 芯片。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/shared_business_chips.rs` 与既有 `android_workspace_chips.rs`
  通用表匹配芯片；共享 TS 只保留表常量、类型与 WASM 薄壳。
- `l0-primitives.ts` 的 `l0RetryBackoffFold` 仍是 L0 原语层的通用重试退避折叠，不在业务表迁移范围。
- 预览布局的几何投影、React 状态与 DOM/指针事件仍留在 TS 壳层。

## 验证门禁

- `node packages/shared/scripts/build-network-wasm.mjs`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `pnpm --dir packages/shared exec vitest run src/connection/terminal-buffer-window-table.test.ts src/operators/transfer-hub-policy.test.ts src/remote-window/atlas-view-switch-fsm.test.ts src/remote-window/host-stream-control.test.ts src/react/preview-rail-layout.test.ts src/react/preview-rail-gesture.test.ts`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
