# ZTerm V1 AppSDK `0.1.0019`（Chip 化 + DAGPipe 编译链 + Ontology 强绑定）全局改造计划

- **基线提交**：`origin/main` @ `291cbbded`（已含 PR #500 `appsdk-table-engine` `ae45194c` 统一与 PR #502）
- **工作树与分支**：`/Users/fanzhang/.codex/worktrees/zterm-v1-appsdk-0119/zterm`（`codex/v1-appsdk-0119-governance`）
  - 历史记录（已失效）：上述 `~/.codex/worktrees/zterm-v1-appsdk-0119/zterm` 是当时的落盘位置，现已废弃。现行真源为 `/Volumes/extension/worktrees/zterm/<name>`，见 [worktree 存储根决策](../decisions/2026-12-16-worktree-storage-root.md)。本节保留历史信息，不作为当前落盘路径。
- **目标 SDK 基线**：
  - `appsdk 0.1.0019 (rust)`（`https://github.com/Jasonzhangf/appsdk.git` @ `792244f20b24cf6631aaade3a36713af63adcb5b`）
  - `pipeline_runtime` / `dagpipe 0.4.0`（含 `ontology::{Ontology, ObjectRule, RelationRule, Ownership, BoundRelation, Chip, Effect, FixedChips, CompiledChain}` 与 `catalog::{Operation, Catalog, checked}`）
  - `appsdk-table-engine 0.1.0`（`https://github.com/Jasonzhangf/routecodex.git` @ `ae45194cbfd7a55b6878e9078e9730a4e0630902`）

## 架构映射与缺口分类（按 `AGENTS.md` 硬规则）

| 波次与子域 | 关联 DAGPipe 图 / 执行链 | 唯一 Owner | 缺口类型 | 必跑验收 Gate |
|---|---|---|---|---|
| **Wave 1：AppSDK 0.1.0019 合同收口、旧 0.1.4 合同物理清除与需求账本建立** | `appsdk.verify`、`appsdk.requirements.apply` | `.appsdk/project.json`、`android/.appsdk/`、`packages/daemon-lite/.appsdk/` | **物理移除 + 补链**（删除 `android/.appsdk/goal.json`、`android/contracts/{records,transitions,lifecycle-state-machines*,goal-clarification*}` 与 `lifecycle-contract-truth.test.ts` 共 30 个废止文件；建立正式 `.appsdk/requirements.json`；修正 `useRemoteWindowPlayback.ts` `@table:decisions`；升级 CI `appsdk.git@792244f20`） | `appsdk verify`、`appsdk requirements verify`、`table_tool.py extract --strict` |
| **Wave 2：`packages/daemon-lite` 三件套重塑 + `rust/` (`zterm-media-rs`) Ontology & `FixedChips` 实装** | `daemon.cli.dispatch`、`daemon.transfer.commit_upload`、`daemon.transfer.paste_image`、`daemon.delivery.enqueue`、`daemon.delivery.receipt`、`daemon.public_v1.app_lease`、`media.stream.admit` | `packages/daemon-lite/src/{skeleton,operators,config}`、`rust/bins/zterm-media-rs/src/ontology.rs` | **补链 + 结构重塑**（平铺 `skeleton/operators/config` 三件套；建立 `@table:objects`、`@table:relations`、`@table:permissions`、`@table:transitions`、`@table:protocols`；用 `Catalog::bind`、`FixedChips::bind_chips`、`Ownership` 与写前 `BoundRelation::check_count` 接管真实读写路径；支持 `zterm-daemon-lite dagpipe-inspect` 与 `zterm-media-rs` `/api/dagpipe`） | `appsdk verify packages/daemon-lite`、`cargo test --manifest-path packages/daemon-lite/Cargo.toml`、`cargo test --manifest-path rust/Cargo.toml -p zterm-webrtc -p zterm-media-rs` |
| **Wave 3：`android/native/dagpipe` 编译态 Chip 化与客户端共享 Ontology / 权限表收敛** | `android.input_dispatch`、`android.control_command`、`android.config_export`、`android.config_import` 及 Phase 0–8 全部 25 个运行时操作与 59 张静态图 | `android/native/dagpipe/src/{ontology,sese_core}.rs`、`android/src/lib/control-center/client-control-center.ts`、`scripts/check-v1-appsdk-governance.mjs` | **修图执行层 + 消融热路径重编译**（消除每次请求 `Registry::default()` + `parse_graph_json()` + `compile()` 热路径重编译，改为 `OnceLock` `CachedGraphPlan` + 4 条原生 `FixedChips` 单次编译链；建立客户端/桥接 V1 Ontology 与 `Catalog::bind`（25 操作）+ `inspectDagpipe`；客户端控制中心准入迁入 `@table:permissions` + `@table:decisions`（WASM `appsdk-table-engine` `decideRow`）；新增全仓 `scripts/check-v1-appsdk-governance.mjs` 门禁接入 `verify:ci`） | `pnpm --dir android run test:dagpipe-phase1`、`pnpm --dir android run type-check`、`pnpm run verify:ci`、`pnpm --dir packages/shared exec vitest run`、`table_tool.py extract --strict` |

## 执行状态
- [x] Wave 1：合同收口、旧 0.1.4 废止合同物理移除、需求账本建立与 CI 对齐
- [x] Wave 2：`packages/daemon-lite` 三件套 + Ontology + `FixedChips` 编译链 & `zterm-media-rs` Ontology/Chip 实装
- [x] Wave 3：`android/native/dagpipe` 编译态 Chip 化 + `android` 控制中心 WASM 表引擎收敛 + 全仓自动化治理门禁
