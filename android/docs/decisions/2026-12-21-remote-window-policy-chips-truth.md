# Remote-window capability & group-sync policy chips truth (`zterm-network`)

日期：2026-12-21
状态：active

## 结论

`rust/crates/zterm-network/src/remote_window_policy.rs` 是远程窗口宿主能力判定、catalog 状态投影、
共享 group prompt 排序、成员集合变更比较与 group member selection 同步的唯一真源，
通过零 host import 的 `network_wasm` 导出给 `packages/shared`。
`packages/shared/src/remote-window/stream-capability.ts` 与
`packages/shared/src/workspace/group-sync.ts` 只保留类型、wasm 薄包装和 IO/展示壳。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/remote_window_policy.rs`
  （`// @chip:circuit-pure`，零 `if`/`match`，5 条 2-chip 电路：
  `window.stream_capability`、`window.stream_catalog`、`window.group_prompt_order`、
  `window.group_members_changed`、`window.group_member_sync`；冷表以
  `@table:decisions` 声明并在 `rust/bins/zterm-media-rs/src/ontology.rs` 注册）。
- TS 薄壳：
  - `stream-capability.ts` 的 `resolveHostStreamCapability` / `projectHostStreamCatalog`
    调用 `window_stream_capability` / `window_stream_catalog`；remote stream history 的
    Storage/JSON/Date.now 持久化仍留作 IO shell。
  - `group-sync.ts` 的 `orderSupportedGroupsForPrompt` / `pickPrimarySupportedGroup` /
    `haveGroupMembersChanged` / `syncSharedGroupMemberSelection` 分别调用
    `window_group_prompt_order` / `window_group_members_changed` / `window_group_member_sync`；
    `formatSupportedGroupMembers` 的中文展示文案仍留作展示壳。
- 暂留 shell：`remote-window-stream-fsm.ts` 仍使用 TS AppSDK 表引擎
  （`evaluateFsmTable`，带 `REMOTE_WINDOW_STREAM_TRANSITION_SPEC/TABLE` 测试契约）；
  `last-stream-target.ts`、`synced-layout.ts`、`remote-window-semantics.ts` 与
  `zterm-media-rs` 的 `workspace_atlas.rs` / `virtual_stage.rs` 手写几何仍待后续批次迁移。

## 验证门禁

- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `cargo test --manifest-path rust/Cargo.toml -p zterm-network`
- `pnpm --dir packages/shared exec vitest run src/remote-window src/workspace`
- `packages/shared` build type-check
