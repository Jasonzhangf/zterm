# Android Settings / FileHub / ControlCenter / Misc chips truth (`zterm-network`)

日期：2026-12-22
状态：active

## 结论

Android Settings、FileHub、ControlCenter 与 Misc 的 8 个 TS 文件中共 15 处直接表决策已迁入
`rust/crates/zterm-network/src/android_workspace_chips.rs`，由 `network_wasm` 通过现有复合芯片与新增唯一匹配芯片执行；
业务 TS 不再直接调用 `l0TableDecide` / `decideRow`。

- 迁移文件与决策数：`pages/file-hub-drawer-policy.ts`（3）、`pages/settings-page-policy.ts`（4）、
  `lib/control-center/client-control-center.ts`（2）、`lib/image-viewer-touch-table.ts`（1）、
  `lib/foreground-resume-telemetry.ts`（1）、`lib/harmony-drop-bridge.ts`（1）、
  `lib/session-tail-refresh-store.ts`（2）、`contexts/session-context-transfer-runtime.ts`（1）。
- 精确/有序行选择改走 `decideWorkspaceExact` / `decideWorkspaceOrdered`：
  FileHub 根路径、设备标签、偏好 host；Settings 诊断上传、更新 manifest 同步、live preview、保存提交；
  ControlCenter 能力权限行；Harmony SuperHub drop 路由；Foreground Resume phase 标签；
  Session Tail Refresh 迁移表；HTTP transfer timeout 表。
- `HTTP_TRANSFER_TIMEOUT_POLICY` 由函数谓词表改为声明式事实字段（`isFinal` / `isInitialAttempt`），由
  `android_workspace_decide_ordered` 执行，保留 final → initial → resume 优先级。
- 新增 Rust 唯一匹配能力：`android_workspace_decide_state_fact_unique` / `android_workspace.state_fact_unique.chips`
  （按 `state` + `facts` 布尔集做 `lookup_unique`，重复命中保持 `TABLE_RULE_AMBIGUOUS`），用于
  ControlCenter admission 与 attachment batch download 决策；Session Tail Refresh 的 ordered 语义继续走既有
  `android_workspace_state_fact`。
- 共享薄壳新增 `decideWorkspaceStateFactUnique`，并与既有 `decideWorkspaceExact` / `_ordered` / `_state_fact`
  统一从 `@zterm/shared/workspace/workspace-policy-wasm` 导出。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/android_workspace_chips.rs`。
- WASM dispatch：`rust/crates/zterm-network/examples/network_wasm.rs`（新增 `android_workspace_state_fact_unique`）。
- ontology/registry：`rust/bins/zterm-media-rs/src/ontology.rs` 新增 `android_workspace.state_fact_unique.chips`。
- Android 薄壳保留冷表常量、React/DOM、WebSocket/HTTP/文件 I/O 与对象身份组装；表行匹配、权限/准入分类、
  timeout 选择和 phase 映射都由 Rust 执行。

## 验证门禁

- `node packages/shared/scripts/build-network-wasm.mjs`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `pnpm --dir android exec vitest run src/pages/file-hub-drawer-policy.test.ts src/pages/wave11-sheets-chips.test.ts src/lib/control-center/client-control-center.test.ts src/lib/image-viewer-touch-table.test.ts src/lib/foreground-resume-telemetry.test.ts src/lib/harmony-drop-bridge.test.ts src/lib/session-tail-refresh-store.test.ts src/contexts/session-context-transfer-runtime.test.ts src/contexts/session-context-transfer-runtime.target.test.ts`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
