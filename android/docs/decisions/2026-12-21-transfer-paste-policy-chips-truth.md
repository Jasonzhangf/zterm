# Daemon transfer paste policy chips truth (`daemon-lite`)

日期：2026-12-21
状态：active

## 结论

`packages/daemon-lite/src/operators/transfer/paste_policy.rs` 是 daemon paste-image 目标分类与
`DaemonPasteImagePolicy` 决策表的唯一纯策略真源：

- `classify_paste_target` 用 `pipeline_runtime::operators::logic` 组合目标 kind / window 字段判断，
  不再使用手写 `if` / `match` 分支。
- `paste_rule_holds` 将事实优先级编码为查表并交给 `lut::map_key_or` 求值。
- `resolve_paste_image_decision` 使用 `lut::pla_unique` 执行唯一决策表，并通过
  `lut::map_key_or` 将 op 映射为批准/拒绝结果，保留既有错误文案与
  `TABLE_RULE_AMBIGUOUS` / `TABLE_NO_MATCH` 契约。

## 边界

- 纯策略 owner：`packages/daemon-lite/src/operators/transfer/paste_policy.rs`
  （`// @chip:circuit-pure`，零 `if` / `match`，登记在 repo governance zero-branch circuit 清单）。
- 薄壳/IO：`transfer/mod.rs` 通过 `pub use` 保留既有类型/函数/表 API，
  `chip_classify_paste` / `chip_decide_paste` / `chip_prepare_paste` 继续负责会话/媒体查询、
  图片读取与 UUID/Base64 组装。
- 测试仍可注入自定义 `PasteDecisionSpecRow` 表验证冲突拒绝与行为切换，未改动既有契约。

## 验证门禁

- `cargo test --manifest-path packages/daemon-lite/Cargo.toml --locked`
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`