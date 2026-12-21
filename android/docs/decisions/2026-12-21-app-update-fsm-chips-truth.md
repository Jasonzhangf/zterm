# App update delivery & OTA FSM chips truth (`zterm-network`)

日期：2026-12-21
状态：active

## 结论

`rust/crates/zterm-network/src/app_update.rs` 是应用更新投递策略、静默下载完成策略与 OTA
生命周期 FSM 的唯一真源，经零 host import 的 `network_wasm` 导出四条 2-chip 电路：

- `update.delivery_policy`：`APP_UPDATE_DELIVERY_RULES` 表（支持可选外部表覆盖输入）求值
  manual/startup/periodic-background 的 13 条投递动作。
- `update.download_completion`：`APP_UPDATE_DOWNLOAD_COMPLETION_RULES` 表求值静默下载
  完成后 staged 或立即提示动作。
- `update.fsm_enabled_ops`：投影 `check` / `downloadAndInstall`（含 packageUrl guard）/ `cancel` /
  `retry` 的可用性与禁用原因。
- `update.fsm_transition`：22 条 `APP_UPDATE_TRANSITION_RULES` 迁移，保持
  `CHECKING -> ... -> INSTALLING -> RESTARTING` 线性流、`CANCEL` 的 hasVersion/noVersion
  分支、`FAIL` 错误消息记录、进度 clamp/round 与 `shouldReleaseLock` / `shouldForceRelaunch` 语义。
- 四组电路均为 `// @chip:circuit-pure`、零手写 `if` / `match`，使用
  `pipeline_runtime::operators::{logic, lut}` 与编译期 `StaticChain`。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/app_update.rs`
  （`@table:decisions` / `@table:transitions` 对象登记在
  `rust/bins/zterm-media-rs/src/ontology.rs` 与 repo governance compile-time /
  zero-branch circuit 清单）。
- WASM 薄壳：`rust/crates/zterm-network/examples/network_wasm.rs` 新增
  `app_update_delivery_decide` / `app_update_download_completion_decide` /
  `app_update_ota_enabled_ops` / `app_update_ota_transition` 分发。
- TS 薄壳：`packages/shared/src/fsm/app-update-ota-fsm.ts` 仅保留类型、初始 memory 构造、
  兼容 manifest 表视图与 `evalNetworkWasm` 调用；投递/下载完成策略的可选 cold table
  覆盖参数作为纯数据传入 Rust 电路求值；`APP_UPDATE_OTA_TRANSITION_TABLE` 为兼容/审计视图，
  不再作为运行时第二决策源。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/fsm src/files`
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `node ./scripts/check-v1-appsdk-governance.mjs`
