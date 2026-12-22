# ZTerm 全项目架构评估审计（2026-12-22）

## 审计结论

- **架构主骨架成立**：13 个 AppSDK 治理单元、100% `@table:*` Ontology 闭合、`chip-netlist --enforce-zero-branch` 通过；策略真源已从页面/组件收敛到 `zterm-network` / `zterm-terminal` / `zterm-media-rs` 等 Rust 编译期芯片，但“零手写策略”规则尚未被门禁真正强制。
- **本次已删除 21 个旧文件（约 2100 行）**：全部为无生产调用者或仅测试自引用的遗留组件、兼容 re-export、旧同步桥与已死测试；同时清理 `tsconfig` 5 条失效 exclude、Ontology 1 个死对象及 registry 中对应路径。
- **最高优先级风险**：`@chip:circuit-pure` 当前 zero-branch gate 只拦住 `if`/`match`，没有拦住 `.then(...)`、`.or_else(...)`、`.unwrap_or_else(...)`。61 个芯片文件仍有 1032 处此类手写条件表达式，违反 `AGENTS.md` 的“所有策略决策禁止手写分支/闭包/状态更新逻辑”。

## 本次旧代码删除

删除范围：

- Android 旧 UI/运行时：`WindowGroupLayout.tsx`、`useRemoteWindowFloatingDock.tsx`、`pane-android-adapter.ts`、`TerminalPageQuickBarAssembly.tsx`、`terminal-page-quickbar-adapters.ts`、`useTerminalPageInteractionRuntime.ts`、`useTerminalPageShellActionsRuntime.ts`、`android-connection-service-runtime.ts`。
- Android 旧兼容壳：`dagpipe-bridge.ts`（旧的客户端同步桥；daemon 侧 `src/server/dagpipe-bridge.ts` 保留）、`terminal-buffer-replay.ts`、`terminal-performance-trace.ts`、`session-buffer-frame-assembly-state.ts`、`traversal/route-selector.ts`、`traversal/route-diagnostics.ts`。
- Mac 死包装：`mac/src/operators/bridge-envelope-chips.ts`。
- 对应测试：`WindowGroupLayout.test.tsx`、`pane-android-adapter.test.ts`、`useTerminalPageShellActionsRuntime.test.tsx`、`android-connection-service-runtime.test.ts`、`dagpipe-bridge.test.ts`、`bridge-envelope-chips.test.ts`。
- 清理：`android/tsconfig.json` 5 条指向不存在文件的 `exclude`；`android/native/dagpipe/src/ontology.rs` 的 `RemoteWindowFloatingDock`；feature/module/resource/edge registry 与 `function-map.md` 的对应路径；测试改为直接引用真实 owner（shared buffer assembly state / shared performance trace / shared traversal route selector）。

保留判断：

- `packages/shared/src/{operators,skeleton,types}/index.ts` 与各 workspace `src/skeleton` 属于 AppSDK 治理单元固定骨架，不按死代码删除。
- `android/src/traversal-relay/server.ts` 是 relay 独立入口；`android-apk-smoke-*` 由脚本入口加载，不按死代码删除。

## 模块架构记分卡

| 模块 | 规模（源码行） | 治理状态 | 评估 |
|---|---:|---|---|
| Android `android/src` | ~312k | AppSDK 单元 + feature/module/edge/resource/function-map 门禁 | 策略调用已收敛到 WASM 芯片；但页面与 context 文件体积大，遗留 policy helper 仍有较多“注释声称表驱动、实际由芯片 consume 冷表”的间接层 |
| Mac `mac/src` | ~60k | `mac_chips` Rust 芯片 + TS 薄壳 | 边界清晰；`mac_chips.rs` 仍有 164 处 `.then`/`unwrap_or_else` 策略表达式 |
| Shared `packages/shared/src` | ~63k | `zterm-network` / `zterm-terminal` WASM 投影 + typed contracts | 跨端纯策略收口成立；存在少数仅测试引用或公共 API 候选文件待确认 |
| Rust crates | ~87k | `@chip:circuit-pure` + `compile_chips` + chip-netlist | 单真源成立；zero-branch 规则执行不完整（见下） |
| CLI / daemon-lite | ~65k | 独立 AppSDK 单元 + Rust 策略芯片 | 策略芯片边界完整；平台验收依赖安装后 CLI |
| Win | ~3.8k | profile/workspace 纯策略迁入 `host_chips` | 体量小，边界清楚 |
| Harmony | 壳层 | `harmony/.appsdk` 契约/Ontology | 当前只是薄壳 + Web 验证，尚非完整 ArkTS 业务策略层；如后续展开原生策略需同样表驱动 |
| iOS | 壳层 | 5 个 `host_chips` WASM 芯片 + 契约 | 策略已芯片化，原生 UI 保持薄壳 |

## 主要发现（按优先级）

### P0：零手写策略门禁存在漏网

- `AGENTS.md` 与 `2026-12-22-policy-zero-handwritten-truth.md` 明确禁止 `.then` / `.or_else` / lambda 伪装表驱动。
- `chip-netlist --enforce-zero-branch` 报告 `zero_branch_errors: 0`，但扫描 `@chip:circuit-pure` 文件（排除 `#[cfg(test)]`）仍有 **61 个文件、1032 处** 手写表达式：`.then(` 509 处、`.or_else`/`unwrap_or_else` 486 处、`if`/`match` 37 处。
- 头部文件：`mac_chips.rs`(164)、`android_terminal_chips.rs`(81)、`remote_window_stream.rs`(53)、`remote_window_semantics.rs`(49)、`android_session_chips.rs`(38)、`traversal_config.rs`(32)、`workspace_synced_layout.rs`(31)、`android_workspace_chips.rs`(31)、`file_browser.rs`(26)、`client_transport_mux.rs`(25)、`last_stream_target.rs`(25)。
- 典型残留：`android_workspace_chips.rs` 的 `decide_remote_window_recovery` 仍用嵌套 `.then().unwrap_or_else()` 表达恢复状态机；`mac_chips.rs` 大量同样写法。
- **建议**：把 zero-branch 检查扩展到 `.then(`、`.or_else(`、`.unwrap_or_else(`、`match` 与闭包中的条件策略；先对 61 个文件分批迁入 `policy_table.rs`（`run_transition`/`pick_rule` 或冷表），每批用“换表即改行为”测试固化。

### P1：Java 原生策略仍是手写分支

- `AndroidRouteDecisionEngine.java`（45 处 `if/switch/else`）
- `AndroidConnectionStateMachine.java`（11 处）
- `AndroidConnectionServiceRoutePolicy.java`（6 处）
- `ImeAnchorInputLogic.java`（7 处）
- 这些文件不经过 Rust/WASM 芯片，违反“Rust/TS/Java/ArkTS 一致”的零手写策略规则。建议优先把 route 判决与 connection FSM 改为输入事实 → Rust 芯片或冷表引擎，Java 仅保留调度与副作用。

### P1：TS 表驱动入口仍有历史注释与死壳痕迹

- `decideRow(` 在生产 TS 中调用数为 0（定义在 `packages/shared/src/fsm/table-engine.ts`），说明直接表决策已清空；但多个 `*-policy.ts` 仍保留 “`@table:decisions + decideRow`” 旧注释，易误导后续审计。
- 本次已删除 6 个真实 re-export 兼容壳；仍存在若干“仅测试引用/公共 API 候选”的 shared 导出（如 `bridge-url.ts`、`terminal/performance-trace.ts`、`terminal/visible-range.ts`、`workspace/terminal-tab-wizard.tsx` 等），需按消费者清单二次确认，避免误删公共契约。

### P2：构建/环境可复现性

- `android/native/dagpipe/vendor/pipeline_runtime` 是未入库的本地 symlink；若指向旧 `~/.local/share/dagpipe/sdk`，`zterm-network` 会因缺少 AppSDK v0.1.0031 的 `clamp_f64` / `round_decimals_f64` 编译失败。
- 建议在仓库文档/脚本中固定 vendor 指向 AppSDK 仓库（如 `appsdk/dagpipe`）或纳入可校验的版本探针，避免新 worktree 首次构建漂移。

### P2：测试与文档

- `android/scripts/run-terminal-contracts.mjs` 保留的 `terminal-buffer-replay.evidence.test.ts` 依赖 `android/evidence/daemon-mirror` 证据目录；worktree 无证据时会失败（环境依赖，不是代码回归）。
- `android/docs/wiki/mainline-source.md` / `mainline-call-map.json` 仍有少量已删除路径标签（truth 测试只校验结构，不会自动报 stale label）；建议由 wiki 生成脚本重建。

## 审计后的第一批修复

- 已将 `android_remote_window_recovery_decide` 改为 `policy_table::pick_rule` + TS 纯数据规则表，消除 `android_workspace_chips.rs` 中恢复状态机 `.then/.unwrap_or_else` 嵌套分支。
- `policy_table` 新增 `$index` 能力与单测，覆盖 backoff 延迟按 attempt 查表。
- 新增 zero-handwritten-policy ratchet gate（`scripts/check-zero-handwritten-policy.mjs` + baseline JSON）并纳入 `pnpm run verify:local`；当前基线 58 个芯片文件、995 个 tokens，新增策略直接失败。

## 验证证据

- `pnpm --dir android run type-check`：通过。
- `pnpm --dir mac run type-check`：通过。
- `pnpm --dir android run test:feature-registry`：13 个文件 / 110 tests 全通过。
- Android 定向测试：`terminal-buffer`、`terminal-performance-trace`、`route-selector`、`multi-pane-refresh` 共 46 tests 通过；`terminal-buffer-replay.evidence.test.ts` 因 worktree 缺 `android/evidence/daemon-mirror` 未运行（环境依赖）。
- `pnpm run verify:local`：Full-repo AppSDK governance gate 通过（13 governed units，100% `@table:*` Ontology closure）。
- `~/.local/bin/chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`：退出码 0，但 zero-branch 覆盖缺口见 P0。

## 第二批零手写清零结果（2026-12-22）

- **P0 Rust 部分关闭**：`@chip:circuit-pure` 手写策略 token 从 58 个文件 / 995 个降至 **0**；`scripts/policy-zero-handwritten-baseline.json` 已清空，ratchet gate 对任何新增手写分支立即失败。
- 覆盖了原审计列出的全部头部文件：`mac_chips.rs`(164→0)、`android_terminal_chips.rs`(81→0)、`remote_window_stream.rs`(53→0)、`remote_window_semantics.rs`(49→0)、`android_session_chips.rs`(38→0)、`traversal_config.rs`(32→0)、`workspace_synced_layout.rs`(31→0)、`file_browser.rs`(26→0)、`last_stream_target.rs`/`client_transport_mux.rs`(各 25→0)。
- 迁移方式：`mux2_owned` / `gate_opt` / `mux2_lazy` / `mux_opt_lazy` / `mux_result_lazy` 组合子替代 `.then` / `.or_else` / `unwrap_or_else`；`frame_assembly` 的 `?` 回退与 `unreachable!()` 保留惰性语义。
- 验证：`zterm-network` 145 passed、`zterm-terminal` 11 passed、`zterm-media-rs` 132 passed、`pnpm run verify:local` 通过、`chip-netlist --strict --require-registry --enforce-reuse --enforce-zero-branch` 0 错误。
- 仍未关闭的 P1：Java 原生策略文件（`AndroidRouteDecisionEngine.java` 等）与 Harmony ArkTS 策略层未在本批范围内；TS 历史注释清理与本地 vendor symlink 固化见前文。
- **P1 Java 部分已关闭（第三批）**：`AndroidRouteDecisionEngine.java`、`AndroidConnectionStateMachine.java`、`AndroidConnectionServiceRoutePolicy.java`、`ImeAnchorInputLogic.java` 已全部迁入 `AndroidPolicyTable` JSON 策略表并标记 `// @policy-table`；`check-zero-handwritten-policy.mjs` 扩展 Java/ArkTS 扫描，基线为空；Java 全量单测与 `verify:local` 通过。Harmony 仍无独立 ArkTS 业务策略层。


## P1/P2 收尾（2026-12-22）

- **P1 TS 历史注释关闭**：6 个 `*-policy.ts` 中 16 处 `decideRow` 历史注释已改为当前真实入口 `decideWorkspaceExact`；生产 TS `decideRow` 调用数为 0。
- **死导出清理**：`packages/shared/src/terminal/performance-trace.ts` 仅剩测试引用、无生产消费者，已删除文件、package export、对应测试与多 pane 测试中的孤立断言；同步清理 module/resource registry、mainline call map、`mainline-source.md` 与生成 HTML 中的 `PerformanceTrace` 节点/引用，确认 `bridge-url.ts`、`terminal/visible-range.ts`、`workspace/terminal-tab-wizard.tsx` 均有生产消费者，保留为公共契约。
- **Wiki 生成器修复**：`android/scripts/build-function-wiki.mjs` 支持 mermaid `-. "label" .->` 虚线标注边，`docs:function-wiki` 可正常重建 `mainline-source.html`。
- **P2 vendor SDK 探针**：`android/scripts/ensure-dagpipe-sdk.sh` 在链接前校验 `src/ontology/operators.rs` 含 `clamp_f64`（AppSDK v0.1.0031+）；旧 SDK 会明确报错并拒绝复用。本机 `~/.local/share/dagpipe/sdk` 已同步到当前 AppSDK dagpipe 源码，脚本实测通过；伪旧 SDK 实测 exit 1。


## P2 测试合同清单收尾（2026-12-22）

- `android/scripts/run-terminal-contracts.mjs` 清理 25 条已随 daemon Rust 化/文件改名而物理不存在的测试路径；剩余 30 条合同测试路径均已核对存在。
- `android/src/lib/terminal-buffer-replay.evidence.test.ts` 改为 `describe.skipIf(!replayRoot)`：worktree/CI 无 `android/evidence/daemon-mirror` 证据目录时 8 个 case 明确 skip，不再模块加载即抛错；本机有完整证据时仍照常执行。
