# Synced layout / workspace presentation chips truth (`zterm-network`)

日期：2026-12-21
状态：active

## 结论

`rust/crates/zterm-network/src/workspace_synced_layout.rs` 是同步布局与工作区呈现策略的唯一真源，
共 8 条 2-chip 电路经零 import `network_wasm` 导出：
`workspace.atlas_grid`、`workspace.host_resolve`、`workspace.desktop_arrangement`、
`workspace.phone_window_pool`、`workspace.sync_status`、`workspace.upload_action`、
`workspace.download_action`、`workspace.adaptive_stage`。
`packages/shared/src/workspace/synced-layout.ts` 只保留类型、JSON 校验/解析、HTTP
`RelayLayoutSyncClient`、内容 hash、异步 chip 编排与 split-tree 结构组装；图集网格、host
解析优先级、桌面排列、手机窗口池、同步状态、上传/下载动作与自适应舞台判定全部走 wasm 薄壳。
TS 侧不保留任何并行决策表或行 manifest（原 `WORKSPACE_ATLAS_GRID_RULES`、host 解析优先级、
桌面排列、同步状态、上传/下载动作、自适应舞台行已全部删除），决策唯一真源是 Rust wasm 表。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/workspace_synced_layout.rs`
  （`// @chip:circuit-pure`，零 `if`/`match`；冷表 `WORKSPACE_ATLAS_GRID_RULES`、
  `HOST_RESOLUTION_PRIORITY_RULES`、`DESKTOP_ARRANGEMENT_RULES`、`SYNCED_LAYOUT_STATUS_RULES`、
  `SYNCED_LAYOUT_UPLOAD_RULES`、`SYNCED_LAYOUT_DOWNLOAD_RULES`、`ADAPTIVE_STAGE_LAYOUT_RULES`
  以 `@table:decisions` 声明并在 `rust/bins/zterm-media-rs/src/ontology.rs` 注册对象与
  ChipRegistryRow）。
- AppSDK 复用：图集网格、桌面排列、同步状态、上传/下载动作和自适应舞台的有序规则+兜底统一改用
  `pipeline_runtime::operators::lut::ordered_rule_decide`；hostname 匹配改用
  `identity::key_eq`，消除手写 trim/大小写比较分支。
- TS 薄壳：`resolveWorkspaceAtlasGrid`、`resolveHostForSyncedRef`、`planDesktopGroupArrangement`、
  `selectActivePhoneWindowPool`、`computeSyncedLayoutSyncStatus`、
  `decideSyncedLayoutUploadAction`、`decideSyncedLayoutDownloadAction`、`resolveAdaptiveStagePresentation`
  调用 wasm；异步 `SYNCED_LAYOUT_UPLOAD_CHIP` / `SYNCED_LAYOUT_DOWNLOAD_CHIP` 的
  status/action 判定改走上述 wasm 决策函数，context 不再携带 `statusRows`/`uploadRows`/`downloadRows`
  影子行；保留原有 `inspect().execution` 与 `graph.nodes` 契约。

## 验证门禁

- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`：412 circuits / 866 chips / 22 circuit-pure files / 0 errors
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`：12 governed units passed
- `cargo test --manifest-path rust/Cargo.toml -p zterm-network`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/workspace src/remote-window src/fsm`
- `packages/shared` build type-check
