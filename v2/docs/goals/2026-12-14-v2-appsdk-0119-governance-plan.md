# ZTerm V2 Wave 4 AppSDK 0.1.0019 (Chip + DAGPipe 0.4.0 + Ontology) 治理改造计划

日期：2026-12-14
工作树：`/Users/fanzhang/.codex/worktrees/zterm-v2-appsdk-0119/zterm`

历史记录（已失效）：上述 `~/.codex/worktrees/zterm-v2-appsdk-0119/zterm` 是当时的落盘位置，现已废弃。现行真源为 `/Volumes/extension/worktrees/zterm/<name>`，见 [worktree 存储根决策](../../../android/docs/decisions/2026-12-16-worktree-storage-root.md)。本行保留历史信息，不作为当前落盘路径。
分支：`codex/v2-appsdk-0119-governance`（基于 `codex/v1-appsdk-0119-governance` @ `ee055acac`）
上游治理基准：
- `appsdk 0.1.0019` (`792244f20b24cf6631aaade3a36713af63adcb5b`)
- `dagpipe` / `pipeline_runtime 0.4.0` (`Chip` + `FixedChips` + `Catalog::bind` + `Ontology::load` + `Ownership::bind` + `BoundRelation::check_count` + `OnceLock` 编译计划缓存)
- `appsdk-table-engine 0.1.0` (`ae45194cbfd7a55b6878e9078e9730a4e0630902`，通过 Rust 原生与 `@zterm/shared` WASM 统一驱动)

## 1. 现状盘点与 Gap 清单

1. **AppSDK 0.1.0019 项目合同与需求账本缺失**：`v2/` 及其下 22 个子模块无任何 `.appsdk/project.json` 与 `.appsdk/requirements.json`。
2. **8 个已实现模块存在 `FORBIDDEN_LAYER_DIRS`（`ports`/`adapters`/`composition`）及 `application`/`domain` 旧四层目录**：
   - `v2/modules/accounts/src/{adapters,ports,application,domain}`
   - `v2/modules/board/src/{adapters,ports,application,domain}`
   - `v2/modules/connections/src/{adapters,ports,application,channels,domain}`
   - `v2/modules/delivery/src/{adapters,ports,application,domain}`
   - `v2/modules/goals/src/{adapters,ports,application,domain}`
   - `v2/modules/members/src/{adapters,application}`
   - `v2/modules/organization/src/{adapters,application,domain}`
   - `v2/modules/tickets/src/{adapters,ports,composition,application,domain}`
   此外 `v2/modules/routing/src/application` 与 `v2/modules/daemon/src` 尚未按 `skeleton` + `operators` + `config` 三件套归位（其余 7 个仅含 `DESIGN.md` 的设计占位目录无源码分层违规）。
3. **零代码态 `@table:*` 注解与残留 JSON 本体文件**：
   - `v2/` 全目录 `0` 处 `@table:*` 代码表，反而残留 1,100+ 行静态文档 JSON `v2/docs/mvp/delivery-ontology.json`。
   - `daemon`（70+ 错误码转 HTTP 状态码 `switch`、终端准入错误归类与链路状态判定）、`tickets`（写操作状态流转、Vikunja HTTP 状态裁决、动作权限判定）、`delivery`（回执阶段与结局判定）、`connections`（机器链路状态机）、`accounts`、`board` 均使用手写 `switch`/`if-else`，未走唯一 `appsdk-table-engine`。
4. **10 张 V2 `.graph.json` SESE 图未经过 `pipeline_runtime 0.4.0` 注册算子编译且缺乏 `FixedChips` / `/api/dagpipe` 运行时自省**：
   - `v2/docs/dagpipe/graphs/*.graph.json`（8 张）与 `v2/modules/organization/docs/dagpipe/graphs/*.graph.json`（2 张）既未纳入 CI `dagpipe graph validate`，也无 Rust `pipeline_runtime::compile(&graph, &registry)` 强类型算子/Schema/Effect 编译校验与 `OnceLock` 缓存。

## 2. Wave 4 实施批次

- [x] **Wave 4B — 三件套（`skeleton` + `operators` + `config`）全量重塑与禁止层物理清零**
  - 重塑 `accounts`、`board`、`connections`、`delivery`、`goals`、`members`、`organization`、`tickets`、`routing`、`daemon` 为 `src/{skeleton,operators,config}`（保留 `src/public/*` 公开导出契约不变），物理删除 `v2/` 下全部 `ports`、`adapters`、`composition`、`application`、`domain`、`channels` 目录。
- [x] **Wave 4C — V2 代码态 `@table:*` Ontology、`v2/dagpipe-rs` 编译链、唯一 WASM 表引擎收敛与 JSON 本体消融**
  - 物理删除 `v2/docs/mvp/delivery-ontology.json`，更新 `v2/docs/mvp/delivery-ontology.md` 指向代码态真源。
  - 新建 `v2/dagpipe-rs`（三件套 `src/{skeleton,operators,config}`，依赖 `pipeline_runtime 0.4.0` + `appsdk-table-engine` `ae45194c`）：声明 V2 23 个 `ObjectRule`、21 条 `RelationRule`、`Ontology::load`、`Ownership::bind`、`Catalog::bind`、5 条 `FixedChips` 编译链（含写前 `BoundRelation::check_count` 容量校验）及全部 10 张 V2 `.graph.json` SESE 图的 `OnceLock` `compile()` 强校验与 `inspect` CLI。
  - 在 `daemon`、`tickets`、`delivery`、`connections`、`accounts`、`board` 落地 `@table:*` 源码表并通过 `@zterm/shared` 唯一 WASM `appsdk-table-engine`（`decideRow` / `lookupRow` / `evaluateFsmTable` / `evaluateEnabledOpsTable`）裁决；在 V2 `daemon` 实装不可变 `FixedChips` 执行链、写前关系基数校验与 `GET /api/dagpipe` HTTP 自省端点。
- [x] **Wave 4D — AppSDK 0.1.0019 合同账本与全仓 CI 自动化治理门禁**
  - 为 `v2`、`v2/dagpipe-rs`、`accounts`、`board`、`connections`、`daemon`、`delivery`、`tickets`、`webui` 共 9 个受管单元写入 `.appsdk/project.json` 并通过 `appsdk requirements apply` 生成授权 `.appsdk/requirements.json`。
  - 新增 `scripts/check-v2-appsdk-governance.mjs` 与 `scripts/check-v2-appsdk-governance.test.mjs`，接入根 `package.json` (`verify:ci`) 与 `.github/workflows/ci.yml`（`v2` 与 `dagpipe` 任务）。
  - 执行 `appsdk verify`、`appsdk requirements verify`、`dagpipe graph validate`、`table_tool.py extract --strict`、`cargo test --manifest-path v2/dagpipe-rs/Cargo.toml`、`v2/modules/*` 全量回归与 `pnpm run verify:ci`。
