# File Hub policy chips truth (`daemon-lite`)

日期：2026-12-21
状态：active

## 结论

`packages/daemon-lite/src/operators/file_hub_policy.rs` 是 File Hub 纯策略的唯一真源：
storage kind 归一化、share 目录归一化、文件名清洗、manifest 相对路径逃逸防护、
上传 id 清洗、发布文件名/目录准备与 share 相对路径冲突避让。
`file_hub.rs` 保留 HTTP/文件系统/事件通知等 IO 壳与既有类型，并调用纯策略 owner；
后端选择与上传模式选择改为通过 `pipeline_runtime::operators::lut::ordered_rule_decide`
和 `lut::cell_eq` 求值。

## 边界

- 纯策略 owner：`packages/daemon-lite/src/operators/file_hub_policy.rs`
  （`// @chip:circuit-pure`，零 `if`/`match`，使用
  `pipeline_runtime::operators::{logic, lut}`；在
  `scripts/check-repo-appsdk-governance.mjs` 的 zero-branch circuit 清单注册）。
- 薄壳/IO：`file_hub.rs` 的 HTTP handlers、文件读写、SSE/通知、manifest IO、
  `prune_expired_items` 与 `sanitize_upload_id`（uuid 兜底）保留为 shell。
- `file_hub_publish_pipeline` 的三个 compile-time chip 仍由 `file_hub.rs` 声明与注册；
  其输入准备与状态选择已改为无手写分支的纯策略调用。

## 验证门禁

- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `cargo test --manifest-path packages/daemon-lite/Cargo.toml --locked`