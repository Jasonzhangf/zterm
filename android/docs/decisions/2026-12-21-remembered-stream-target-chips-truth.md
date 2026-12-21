# Remembered stream target / canonical app identity chips truth (`zterm-network`)

日期：2026-12-21
状态：active

## 结论

`rust/crates/zterm-network/src/last_stream_target.rs` 是最近串流目标恢复与规范应用身份策略的
唯一真源：应用别名归一化（`window.app_name`）、跨机器应用身份比较
（`window.app_identity_matches`）、candidate 过滤/排序替换解析（`window.app_target_resolve`）、
remembered/saved 目标分层匹配（`window.target_match`）以及恢复选择决策
（`window.selection_decision`）通过零 import `network_wasm` 导出。
`packages/shared/src/remote-window/last-stream-target.ts` 仅保留类型、Storage/JSON 持久化
与默认 picker 回调，所有查询/匹配/排序/选择都走 wasm 薄壳。

- AppSDK 复用：应用身份键/owner/title 比较统一改用 `pipeline_runtime::operators::identity::key_eq`，
  保留原规范化与候选排序顺序，移除手写大小写折叠相等分支。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/last_stream_target.rs`
  （`// @chip:circuit-pure`，零 `if`/`match`，5 条 2-chip 电路；冷表
  `CANONICAL_APP_ALIAS_RULES`、`STREAM_TARGET_RECOVERY_RULES`、
  `REMEMBERED_TARGET_MATCH_RULES`、`SAVED_SESSION_TARGET_MATCH_RULES` 以
  `@table:decisions` 声明并在 `rust/bins/zterm-media-rs/src/ontology.rs` 注册对象与
  ChipRegistryRow）。
- TS 薄壳：`extractCanonicalAppName` / `normalizeCanonicalAppName` /
  `canonicalAppIdentityMatches` / `resolveCanonicalAppTarget` /
  `resolveRememberedStreamTargetOutcome` / `resolveSavedStreamSessionTargetOutcome` /
  `resolveStreamTargetSelectionDecision` 调用 wasm；`read/writeRememberedStreamTarget`
  的 Storage/JSON 读写与 `pickDefaultTarget` 回调留在 shell。

## 验证门禁

- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `cargo test --manifest-path rust/Cargo.toml -p zterm-network`
- `pnpm --dir packages/shared exec vitest run src/fsm src/remote-window src/workspace`
- `packages/shared` build type-check
