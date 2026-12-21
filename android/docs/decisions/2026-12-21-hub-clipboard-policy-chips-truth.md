# File Hub / Clipboard Hub policy chips truth (`zterm-network`)

日期：2026-12-21
状态：active

## 结论

`rust/crates/zterm-network/src/hub_policy.rs` 是 File Hub 路由/存储选择与 Clipboard Hub 过滤/
幂等同步分类的唯一真源，共 4 条 2-chip 电路经零 import `network_wasm` 导出：
`hub.best_route`、`hub.storage_selection`、`hub.clipboard_filter`、
`hub.clipboard_idempotent_sync`。
`packages/shared/src/operators/file-hub-chips.ts` 与
`packages/shared/src/operators/clipboard-hub-chips.ts` 只保留常量、类型、manifest 表视图、
配置解析/合并、清单裁剪与排序/哈希 shell；路由、存储选择、过滤与幂等同步判定全部走 wasm 薄壳。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/hub_policy.rs`
  （`// @chip:circuit-pure`，零 `if`/`match`；冷表 `FILE_HUB_BEST_ROUTE_RULES`、
  `FILE_HUB_STORAGE_SELECTION_RULES`、`CLIPBOARD_FILTER_RULES`、
  `CLIPBOARD_IDEMPOTENT_SYNC_RULES` 以 `@table:decisions` 声明并在
  `rust/bins/zterm-media-rs/src/ontology.rs` 注册对象与 ChipRegistryRow）。
- AppSDK 复用：路由/存储/过滤/幂等动作查表统一改用 `pipeline_runtime::operators::lut::ordered_rule_decide`；
  Clipboard 幂等内容先经 `ring_dedup::idempotent_marker_classify` 分类（empty/echo/duplicate/new）再裁决动作，
  移除手写 trim/标记比较链。
- TS 薄壳：`FILE_HUB_BEST_ROUTE_CHIP.run`、`FILE_HUB_STORAGE_SELECTION_CHIP.run`、
  `CLIPBOARD_FILTER_CHIP.run`、`CLIPBOARD_IDEMPOTENT_SYNC_CHIP.run` 与
  `decideClipboardIdempotentSync` 调用 wasm；导出的 `FILE_HUB_BEST_ROUTE_TABLE`、
  `FILE_HUB_STORAGE_SELECTION_TABLE`、`CLIPBOARD_FILTER_POLICY_TABLE`、
  `CLIPBOARD_IDEMPOTENT_SYNC_TABLE` 仅作为 UI/审计兼容 manifest。

## 验证门禁

- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`：412 circuits / 866 chips / 23 circuit-pure files / 0 errors
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `cargo test --manifest-path rust/Cargo.toml -p zterm-network`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/operators src/fsm src/workspace`
- `packages/shared` build type-check
