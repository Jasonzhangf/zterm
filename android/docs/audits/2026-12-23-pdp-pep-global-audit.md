# ZTerm PDP/PEP 全局审计（2026-12-23）

## 结论

当前仓库的策略门禁存在系统性盲区：`zero-handwritten-policy` 的 `0 files / 0 tokens` 只说明带 `// @policy-table` 的文件里没有字面 `if/else/switch`，不代表策略已迁入 PDP 表/芯片。历史重置脚本把大量手写条件改写成 `for (let __policyOnceN = cond ? 1 : 0; ...)` 与三元 IIFE，形成隐藏债务。

## 已确认问题

| 优先级 | 问题 | 证据 |
|---|---|---|
| P0 | 手写分支机械改写成 `__policy*` 单次循环 / 三元 IIFE 绕过门禁 | 245 文件 3039 个 `__policy*` 标识，585 policy 文件共 13889 hidden tokens |
| P0 | 路由选择引擎后二次裁决 | `packages/shared/src/connection/traversal/route-selector.ts` 调用 WASM 后又用 `rankMeasuredRoutes` 覆盖 |
| P0 | CLI/UI 文件与策略混写 | `packages/cli/src/commands/hub.ts` 等命令处理器包含存储选择与同步优先级判断 |
| P1 | Rust 门禁未覆盖 `.unwrap_or/.filter/.find/.any/.all/.and_then/.map_or` 与闭包体 | 107 个 Rust policy 文件存在上述表达式（含正常解析默认值，需逐项裁定） |
| P1 | 文件级 `@policy-table` 覆盖 UI/IO 大文件 | 如 `MacRemoteWindowStage.tsx`、`MacRemoteWindowClient.ts`、`MacAppShell.tsx` |
| P1 | 表格审计运行非绿色 | `table_tool audit --live --check-code --strict`：19 errors、50 warnings |

## 本轮已关闭

1. 门禁新增 hidden 分支扫描与只降不升基线（`hiddenBranchFiles`）；新增 `__policy*`、三元 IIFE 或条件单次循环会失败。
2. `route-selector.ts` 删除引擎后二次裁决，measured route 事实进入 Rust `route_selector` PDP，一次裁决输出最终选择；保留多候选与 reachable 语义。
3. 验证探针：向 policy 文件注入 `__policyOnce1` 与 `? (() =>` 均触发 exit 1；Rust 8 个 route selector 测试、TS 5 个 route selector 测试通过。
4. 恢复网络遍历层 `socket.ts`、`socket-backends.ts`、`route-diagnostics.ts` 的正常 PEP 控制流并标记 `// @policy-pep`；策略仍由 route-selector WASM PDP 与 `TRAVERSAL_*`/`RTC_BACKEND_*` chips 裁决；hidden 分支扫描扩展到全部生产 TS/TSX，基线降至 582 files / 13696 tokens。
5. 恢复 14 个 CLI 命令模块（`hub.ts` 等）的正常 PEP 控制流并标记 `// @policy-pep`，策略仍由 `CLI_HUB_*`/`FILE_HUB_*`/`CLI_SLOT_*` 等 chips/tables 承担；hidden 基线降至 569 files / 12403 tokens。

## 后续顺序

1. 按 `hiddenBranchFiles` 存量账单分批迁移：优先网络路由/串流恢复/布局同步/终端输入。
2. UI 组件只保留展示与事件 PEP；领域策略抽到纯策略表或 Rust 芯片。
3. CLI 命令只保留 IO 与参数 marshaling；存储选择、同步优先级迁入共享表。
4. Rust 扩展盲区统计后，对纯策略表达式逐项分类迁移。
5. 最终验收：`hiddenBranchFiles` 清零、`table_tool audit --strict` 清零、每个迁移配改表行为测试。
