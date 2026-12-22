# Android workspace / connections / tmux / file-transfer chips truth (`zterm-network`)

日期：2026-12-22
状态：active

## 结论

Android Workspace、Connections、Tmux 与 File Transfer 的 19 个 TS 文件中残留的 51 处直接表决策已迁入
`rust/crates/zterm-network/src/android_workspace_chips.rs`，由 `network_wasm` 导出 6 个 composite chips：

- `android_workspace.decide_exact.chips`：`exact` 行匹配（布尔、字符串、数字精确相等，忽略未提供字段）。
- `android_workspace.decide_ordered.chips`：按顺序首个匹配行。
- `android_workspace.decide_fact.chips`：基于布尔事实集选择首个匹配行。
- `android_workspace.decide_range.chips`：基于 `minField` / `maxField` 区间的行选择。
- `android_workspace.stream_member.chips`：workspace stream 成员校验/冲突分类。
- `android_workspace.focus.chips`：Remote Window workspace focus 条件计算与规则匹配。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/android_workspace_chips.rs`。
- WASM dispatch：`rust/crates/zterm-network/examples/network_wasm.rs`
  （`android_workspace_decide_exact` / `_ordered` / `_fact` / `_range` / `_stream_member` / `_focus`）。
- ontology/registry：`rust/bins/zterm-media-rs/src/ontology.rs` 登记 6 条 `ChipRegistryRow`；
  repo governance 的 compile-time / zero-branch 清单登记本 Rust 文件。
- Android 薄壳：`packages/shared/src/workspace/workspace-policy-wasm.ts` 统一调用 `evalNetworkWasm`；19 个业务 TS/TSX
  文件只保留冷表常量、React/DOM、存储与副作用编排，不再直接调用 `l0TableDecide` / `decideRow`。
- `WorkspaceFocus` 的绑定/可编辑判定及 `confirmed` 的 `revision` 比较已由 Rust 计算；React 侧只构造 facts。
- `WorkspaceStreamPane` / `WorkspaceLayoutLibrary` / `WorkspaceLayoutEditor` 等的现有表覆盖测试通过修改导出冷表驱动，
  保持不变；`RemoteWindowBottomDocks` 在 draft ack 边界裁剪 pending 对象，避免把运行时 timer 句柄传入 WASM JSON。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir android exec vitest run src/components/terminal/RemoteWindowOverlay.test.tsx src/pages/WorkspaceStreamPane.test.tsx src/pages/WorkspaceLayoutEditor.test.tsx src/pages/WorkspaceLayoutLibrary.test.tsx src/pages/ConnectionsWorkspacePickerSection.test.tsx src/lib/workspace-composition.test.ts src/lib/workspace-persistence.test.ts src/lib/workspace-split-tree.test.ts src/pages/workspace-stream-target.test.ts`
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-v1-appsdk-governance.mjs`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`

注：`WorkspaceLayoutLibrary.test.tsx` 的 2 个既有失败在 `origin/main` 基线同样存在（`normalizeAndroidWorkspaceState`
在单 pane `quadLayout` 上移除 `quadLayout`），与本次迁移无关；其余 6 个 suite 通过。
