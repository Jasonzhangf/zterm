# ZTerm 代码消融最大收益审计（2026-12-24 复盘版）

## 0. 结论先行

1. **停止百行级、几十行级小修**。T17–T20 合计净减约 580 行，只占当前生产代码约 0.14%；再按这个粒度做几百个切片也无法接近 50%。
2. **当前第一收益不是“再找几个重复函数”，而是清理已经生成在源码里的伪策略脚手架**：
   - 生产 TS/TSX 中共有 **8,506 个零参 IIFE**，其中 **7,288 个跨多行**，IIFE 节点行跨度合计 **91,937 行**（嵌套重复统计）；
   - 其中 **8,436 个 IIFE 位于三元表达式分支**，本质是把手写 `if/else` 机械改写成 `cond ? (() => { ... })() : (() => { ... })()`；
   - 另有 **737 个 `__policy*` 一次性 for 循环**，覆盖 **5,413 行**；
   - `check-zero-handwritten-policy` 仍记录 **515 个文件 / 7,483 tokens 隐藏分支债务**。
   - 这层脚手架是纯机械膨胀：去掉后预计直接减少 **1.8 万–2.8 万行生产代码**，同时每轮热路径少分配 8,506 个闭包，并让后续策略表迁移面对真实可读代码。
3. **第二收益是测试资产表驱动化**：TS 测试 **640 文件 / 212,183 行**，Java 测试 **14 文件 / 6,347 行**，Top 25 测试文件就占 **72,022 行**，Top 50 占 **99,080 行**。通过公共 harness + case table + 黑盒断言收敛，先做 Top 50 可稳定减少 **4 万–6 万行**，不改产品二进制。
4. **第三收益是消除多 owner 的第二套实现**，按 ROI 排序：
   - Remote-window 命名相关文件 **94 个 / 44,958 行**（另有跨端关联 UI/hooks），Mac Stage 5,319、Mac Client 2,983、Android message/receiver/overlay runtime ~4k；收敛为 shared/Rust controller + 平台薄壳，预计 **1.2 万–1.8 万行**。
   - QoS/ABR 跨 `zterm-network`、`zterm-webrtc`、shared、Android 四层约 **8k–10k 行**，多于 4 个 owner；单源表 + 单执行器预计 **3k–5k 行**，同时是性能热路径。
   - 跨端 UI 与 CLI 重复：`FileTransferSheet` 1,185 vs 741、`FileHubDrawer` 1,367 vs 878、`MacPaneWorkbench`/`MacTerminalPane` 3,778，以及 CLI 24,837 行与 shared 39,088 行局部复用；共享 controller/UI + bundled core 预计 **1 万–1.6 万行**。
   - Rust 侧 `zterm-network` 56,821、`zterm-media-rs` 30,390（含部分测试）、表/策略/本体文件 **101 个 / 44,085 行**；平台采集/ontology/chips 单源化预计 **8k–1.5 万行**。
5. **按本轮审计的可执行路径**：
   - 先做 U1（脚手架清理）+ U2（Top 50 测试压缩）即可在低风险下拿到 **6 万–8 万行**（约 15%–19%）；
   - 再做 U3–U6 单 owner 收口，累计可到 **10 万–15 万行**（约 24%–36%）；
   - 要达到 50%（约 20 万行），仍必须完成两项架构级工作：**单一表源 codegen + 单一 Rust 执行器，删除 TS/Java/平台侧第二套决策层**，以及 **Remote-window/跨端 UI 的第二套状态机/组件实现彻底删除**。

## 1. 当前体量与口径

统计范围：git tracked 的 TS/TSX/JS/JSX/Rust/Java/Kotlin/Swift/ArkTS/CSS；排除 `*.test.*`、`*Tests.java`、docs、generated、`android/test-support`；Rust 仅扣除能识别的 `#[cfg(test)] mod` 块（仍有少量独立测试函数混入，因此为近似值）。

| 区域 | 生产行数（近似） | 占比 | 判断 |
|---|---:|---:|---|
| `android/src` | 155,869 | 34.6% | 最大存量，UI/上下文/运行时混杂 |
| `rust/crates` | 84,005 | 18.6% | `zterm-network` 独占约 56.8k |
| `mac/src` | 47,596 | 10.6% | Remote-window/工作台巨型组件 |
| `packages/shared` | 39,088 | 8.7% | 协议/策略/共享层，未完全成为唯一 owner |
| `rust/bins` | 26,019 | 5.8% | `zterm-media-rs` 30.4k 原始（含测试） |
| `packages/cli` | 24,837 | 5.5% | 与 shared 局部复用、仍有大量独立实现 |
| `packages/daemon-lite` | 20,886 | 4.6% | Rust daemon + 表/策略 |
| `android/native/java` | 15,474 | 3.4% | 传输/插件壳 |
| `rust/patches` | 10,381 | 2.3% | vendored webrtc-dtls patch |
| `android/native/dagpipe` | 7,172 | 1.6% | Rust 管线/本体 |
| `mac/electron` | 6,857 | 1.5% | 主进程/preload |
| 其他（win/ios/harmony 等） | 9,867 | 2.2% | 体量小 |
| **合计** | **约 450,945** | 100% | 不同统计口径下约 41 万–45 万行；50% 目标需净减约 20 万行 |

## 2. P0-A：隐藏 IIFE / 一次性循环脚手架（最优先，立即执行）

### 证据（AST 扫描全部 814 个生产 TS/TSX 文件）

| 指标 | 数值 |
|---|---:|
| 零参 IIFE 总数 | 8,506 |
| 多行 IIFE | 7,288（最小可删包装行约 14,576） |
| IIFE 行跨度合计 | 91,937（含嵌套重复） |
| 位于三元分支的 IIFE | 8,436（其中三元表达式直接位于 ReturnStatement 的 3,251 个） |
| async IIFE | 420 |
| `__policy*` 一次性 for 循环 | 737 个 / 5,413 行 |
| `if ((...))` 双括号模板 | 3,438 处 |
| 隐藏债务基线 | 515 文件 / 7,483 tokens |

分类：
- **201 个未标记 `@policy-table` 文件**：3,313 个 IIFE、2,666 个多行、300 个 `__policy` 循环；可直接还原为普通 `if/else/return`。
- **299 个标记 `@policy-table` 且含 IIFE 的文件**：5,193 个 IIFE、4,622 个多行、437 个循环；其中只有 **21 个文件**真的包含 `@table:` / `@chip:` 声明，另 **292 个是运行时/effects 文件被误标**为策略表文件，可改回 `// @policy-pep` 后还原控制流；21 个真表文件先把表拆到纯表模块，再处理宿主。
- 根因：`check-zero-handwritten-policy.mjs` 已经发现 `__policy*`/三元 IIFE 属于绕过写法，但 baseline 把这批生成债务冻结在 515 个文件 / 7,483 tokens；文件随后继续按这种反模式增长。

### 方案

1. 写 TypeScript AST codemod（一次性工具脚本，可复用）：
   - 对 ReturnStatement 内的三元 IIFE：还原为 `if (test) { ... return; } else { ... }`；表达式体 IIFE 还原为 `return expr;`；`return;` 分支还原为裸 `return;`；非 async 的 IIFE 才内联，async 节点单独保留或显式处理。
   - 对 ExpressionStatement 内的三元 IIFE：还原为 `if/else` 语句块。
   - 对 `cond ? (() => {...})() : undefined` 还原为 `if (cond) { ... }`。
   - 将 `for (let __policyOnceN = cond ? 1 : 0; __policyOnceN-- > 0;) { ... }` 还原为 `if (cond) { ... }`；带 `continue label`/`break` 的循环按控制流等价改写。
   - 清理 `if ((...))` 冗余括号。
2. 文件分类改造：
   - 292 个仅运行时/effects 的 `@policy-table` 文件改为 `@policy-pep`（沿用 W1 已有先例），还原正常控制流；
   - 21 个含 `@table:`/`@chip:` 的文件：把表声明迁到独立纯表模块，宿主文件降为 PEP；表内容不做语义改动；
   - 未标记 201 文件直接还原。
3. 验证与门禁：
   - 每批提交前跑 `tsc --noEmit`、相关 vitest、`pnpm run verify:local`、`check-zero-handwritten-policy`；
   - 用 `scripts/policy-zero-handwritten-baseline.json --update` 只向下更新 hidden debt，目标先降到 ≤100 文件，再清零；
   - 不允许用“删除逻辑/删测试/改业务规则”换取行数下降。

### 预期收益与风险

- 直接行数：**1.8 万–2.8 万行**（保守下界 = 7,288 个多行 IIFE × 2 行包装 + 部分三元结构合并 + 循环脚手架）。
- 性能：8,506 个立即调用闭包在热路径（事件处理、状态 reducer、布局投影）上不再分配；改善渲染帧与输入路径。
- 风险：**低–中**，纯控制流等价改写；主要风险是 `this`/async/return 语义，AST 分类与全量测试可覆盖。建议单独一个 PR / 2–3 个子批次。

## 3. P0-B：测试资产压缩（低风险，第二大行数收益）

### 证据

- TS 测试 640 文件 / **212,183 行**；Java 测试 14 文件 / 6,347 行；Rust `#[cfg(test)] mod` 约 20,551 行（另有独立测试函数未完全计入）。
- Top 25 测试文件 **72,022 行**，Top 50 **99,080 行**，占全部 TS/Java 测试 45%。
- 超大测试文件：`RemoteWindowOverlay.test.tsx` 7,284、`SessionContext.ws-refresh.test.tsx` 7,046、`session-context-buffer-runtime.test.ts` 6,488、`TerminalView.dynamic-refresh.test.tsx` 5,798、`AndroidConnectionServiceTransportTest.java` 4,443。
- 之前的 12 行归一化窗口审计显示测试内部重复窗口折算约 9.8 万行（含重叠，是上界）；说明大量测试在重复拼装同一套 session/buffer/transport/overlay 场景。

### 方案

1. Top 10 测试先抽取共享 harness：session/transport mock、buffer event 序列构造器、overlay mount 工厂、WebRTC/traversal fake；复用已有 `android/src/test-utils/`。
2. 同一测试文件内的重复 `it(...)` 块改为 **case table**：`{ name, input, expect }` 数组驱动，保留全部断言与边界输入，不减少场景覆盖。
3. 删除白盒实现锁定型重复测试（只验证私有调用顺序/中间字段、且已有公开行为测试覆盖的用例）。
4. 每批用 mutation/关键路径验证：至少对 3 个核心模块（buffer apply、remote-window stream、session transport）执行测试有效性核对；测试数量可下降但断言覆盖不降。

### 预期收益与风险

- Top 25 压缩 40%–55% → **3 万–4 万行**；Top 50 全部处理 → **4.5 万–6 万行**；全量测试可到 **6 万–8 万行**。
- 风险：低（不影响产品二进制）；主要注意防止把真实回归场景压成过粗用例。适合与 U1 并行，但作为单独提交便于回滚。

## 4. P1：单 owner / 第二套实现收敛（架构级，单 Wave 千行到万行）

### P1-1 Remote-window 纵向收口（预计 1.2 万–1.8 万行）

- 当前命名相关 **94 文件 / 44,958 行**：
  - Mac：`MacRemoteWindowStage.tsx` 5,319、`MacRemoteWindowClient.ts` 2,983、`MacRemoteRightUtilityRail.tsx` 1,017、`MacFloatingQuickBar.tsx` 1,000、`useMacRemoteWindowInputHandlers.ts` 810；
  - Android：`remote-window-message-runtime.ts` 1,488、`remote-window-receiver-runtime.ts` 1,436、`remote-window-overlay-runtime.ts` 1,032、`remote-window-overlay-styles.ts` 962、`remote-window-video-quality.ts` 952、`RemoteWindowBottomDocks.tsx` 2,691；
  - 唯一语义已有 `rust/crates/zterm-network/src/remote_window_semantics.rs` 2,062 与 shared remote-window 目录。
- 目标：把消息解析/状态迁移/布局投影/输入映射统一到 shared controller + Rust WASM 语义模块；Android/Mac 只保留平台音频、全屏、WebRTC、触摸注入与薄 JSX。
- 先做可验证切片：删掉 Android `remote-window-message-runtime`/`receiver-runtime`/`overlay-runtime` 中与 shared 语义重复的 reducer，Mac `MacRemoteWindowClient` 去状态机只留传输/媒体绑定。
- 风险：中–高，涉及真机串流（键盘/鼠标/触摸、音频、剪贴板、恢复）；必须按 streaming operators 红线与 L5 真机验证，不能只跑单测。

### P1-2 QoS/ABR 单源（预计 3k–5k 行 + 热路径收益）

- 当前相关文件约 10.9k 原始行：`client_abr.rs` 2,154、`qos_tables.rs` 2,075、`qos_circuit.rs` 1,963、`qos_controller.rs` 1,429（含 1,263 行测试）、Android `remote-window-video-quality.ts` 952 + chips 720、shared `remote-window-abr.ts` 297、`qos_fsm.rs` 291。
- 目标：一份决策表源 + 一个 Rust 执行器；Android/shared 仅保留类型化绑定与视图投影；删除平行表/第二套候选计算。
- 这是“单源表 codegen”最有价值的样板：既有明确 owner，又能给下游 Android 画质策略删除提供模板；先 profiling 确认 per-frame 调用频次，再替换 JSON/分支路径。

### P1-3 跨端 UI 共享 + CLI bundled core（预计 1 万–1.6 万行）

- 成对重复：`FileTransferSheet.tsx` 1,185 + 741；`FileHubDrawer.tsx` 1,367 + 878（Mac 还有 `UnifiedTransferHubDrawer.tsx`）；`MacPaneWorkbench.tsx` 1,156 + `MacTerminalPane.tsx` 2,622；`App.tsx` 2,583 + 2,431。
- 做法：抽 headless controller/hook 到 `packages/shared/src/react` 或新 `client-core`；平台侧只留平台文件选择器/路径/样式壳。`MinimalIcon` 等基础组件只留 shared 一份。
- CLI：在保持独立发布的前提下，把协议/连接/终端/槽位纯逻辑打成 build-time bundled core，删除 CLI 与 shared 的第二套实现；命令层只留参数解析与输出。

### P1-4 Rust 平台/表/本体单源（预计 8k–15k 行）

- `zterm-network` 56,821 行、`zterm-media-rs` 30,390 行（含测试）、表/策略/本体文件 101 个 / 44,085 行；
- `rust/crates/zterm-capture-vt/src/linux.rs` 与 `windows.rs` 有跨平台重复块；`zterm-capture-vt` 与 `zterm-input` 也有重复；
- 三份 Rust ontology（`zterm-media-rs` 3,344、`dagpipe` 1,499、`daemon-lite` 880）+ 多端 `config/ontology.ts` 由单一 schema 生成；删除手写副本。
- `zterm-network` 与 `zterm-terminal` 的 wasm examples/bindings 样板抽公共 bridge 宏/适配器。

## 5. 50% 目标路径与收益汇总

| 顺序 | Wave | 预计净减 | 风险 | 是否动产品行为 |
|---|---|---:|---|---|
| 1 | U1 隐藏 IIFE / `__policy` 循环清理 + 292 文件 PEP 重分类 | 2 万–3 万 | 低–中 | 等价改写，否 |
| 2 | U2 Top 25/50 测试 harness + case table 压缩 | 4 万–6 万 | 低 | 否（仅测试） |
| 3 | U3 Remote-window 单 controller + 平台薄壳 | 1.2 万–1.8 万 | 中–高 | 保留行为，需 L5 |
| 4 | U4 QoS/ABR 单源 + 单执行器 | 3k–5k | 中 | 需流媒体/真机验收 |
| 5 | U5 跨端 UI controller + CLI bundled core | 1 万–1.6 万 | 中 | 保留行为 |
| 6 | U6 Rust 平台采集/ontology/chips 单源 | 8k–1.5 万 | 中 | 保留行为 |
|  | **小计** | **10 万–15 万（22%–33%）** |  |  |
| 7 | U7 单一表源 schema + codegen + 单一 Rust 执行器（删除 TS/Java 第二套决策层） | 6 万–9 万 | 高，但唯一能到 50% 的杠杆 | 需跨端验收 |
|  | **累计** | **16 万–24 万（35%–53%）** |  |  |

注：按当前 41 万–45 万行口径，50% 目标约需净减 20 万–22 万行；U1–U6 是低争议高确定收益，U7 是决定能否真正达到 50% 的关键。

## 6. 明确停止项

- 停止继续提交 <1,000 行的零引用清理、单文件 JSX 选项表化、纯 re-export/测试 helper 搬迁；除非它是上述 U1–U7 某个 Wave 的附带清理。
- 停止把“更改 `@policy-table` header 后把 `if` 换成三元 IIFE”当作达标；这类做法已制造 515 个隐藏债务文件 / 7,483 tokens，后续必须把真实策略迁到表/芯片，把运行时模块显式标成 PEP。
- 停止无 profiling/A-B 的“热路径优化”声称；性能收益必须绑定调用频次、分配统计、>=5 轮交替 A/B。

## 7. 建议立即开工顺序

1. **先做 U1**：它不需要等架构决策、AST 可自动改写、测试可快速验证、一次可拿 2 万+ 行并清理治理债务。
2. **并行准备 U2**：测试 harness/case table 的改动与 U1 独立，适合和 U1 交替推进。
3. U1 完成后立刻选 **U4 QoS/ABR** 作为 U7 单源表样板；U3 Remote-window 放在 U4 之后以复用同一 controller/model，减少二次改动。
## 4. U1 实测结果（2026-12-24）

U1 已落地：AST codemod 还原 494 个隐藏债务文件（三元 IIFE、`__policyOnce/Else/Cond`、`__policySw` 分支），292 个误标 `// @policy-table` 的运行时文件降级为 `// @policy-pep`，并合并 3 组重复函数（`terminalRowsEqual` 归一到 shared、clipboard storage helper 复用、删除未用 `rowsEqual`）。

- 生产代码净减 **5,383 行**（492 文件，+37,352 / -42,735），其中 494 个隐藏债务文件约净减 5.0k 行。
- `hiddenBranchFiles` 从 **515 文件 / 7,483 tokens** 降至 **55 文件 / 157 tokens**，`tsPolicyFiles` 归零。
- 结论修正：IIFE 包装大多与已有行共行，原估 1.8 万–2.8 万行高估约 4–5 倍。U1 的真实收益是清退隐藏分支债务、恢复普通控制流与可读性；行数目标主力应直接转向 U2（测试 harness / case table）与 U7（单源表 codegen）。

## 5. U2 实测结果（2026-12-24，第一批）

U2 第一批先对 Top 10 测试文件的重复结构做 harness/工厂提取，不动产品行为、不删断言；14 个测试文件净减 **3,342 行**（+892 / -4,234），797 个受影响用例全部通过。

| 文件 | 原行数 | 现行数 | 净减 | 做法 |
|---|---:|---:|---:|---|
| `TerminalView.dynamic-refresh.test.tsx` | 5,798 | 4,537 | 1,261 | 95 处内联 `<TerminalView>` 收敛为 `terminalSessionElement`，重复 tail session 构造收敛为 `makeTailSession` |
| `SessionContext.ws-refresh.test.tsx` | 7,046 | 6,663 | 383 | 多会话 render、双 socket connect、单会话 connect+render 抽 factory |
| `RemoteWindowOverlay.test.tsx` | 7,284 | 6,935 | 349 | 35 处 `getBoundingClientRect` 定义收敛为 `mockRemoteWindowSurface/mockSurfaceRect` |
| `TerminalPage.android-ime.test.tsx` | 2,894 | 2,595 | 299 | 20+ 处显式 TerminalPage 全量 props 改走 `createTerminalPageProps` |
| `FileTransferSheet.test.tsx` | 3,086 | 2,729 | 357 | JSX 默认 props、消息通道、file-list response 抽 helper |
| `session-context-buffer-runtime.test.ts` | 6,488 | 6,310 | 178 | old-generation buffer、常用 refs 组装抽 helper |
| `session-context-transport-runtime.test.ts` | 2,380 | 2,208 | 172 | mock socket / mux-ready 帧构造抽 helper |
| `remote-window-receiver-runtime.test.ts` | 2,272 | 2,181 | 91 | 12 处完整 v2 offer 字面量收敛为 `makeOfferV2` |
| 其余 6 个文件 | — | — | 252 | TerminalView.test 9 处 render 包装、TerminalPage 各隔离测试 props 收敛、reconnect refs 收敛 |

结论修正：
- Top 25 测试文件 12 行归一化 exact-duplicate 窗口覆盖率只有 3%–33%（多数 <20%），因此“机械抽重复块”做不出 4–6 万行；第一批实测单位文件压缩率约 5%–22%。
- 要达到 U2 的 4–6 万行目标，后续必须处理真正占行数的部分：Top 25 中大量逐条 `it` 的相似场景改 case table（共享 setup/act/assert 骨架），以及清理锁死私有实现签名的白盒测试；仅靠继续抽 helper 上限约 5k–8k 行。
- 下一步按收益优先级：先做 U4 QoS/ABR 单源样板（给 U7 提供可复制模板），U2 继续按 Top 文件 case-table 批次推进，而不是再提交 <1k 的单文件 helper 清理。

## 5.1 U2 第二批（2026-12-25，测试 harness 跨文件收口）

本批不改产品行为、不删断言，把分散在多个 App/TerminalPage/Java 测试里的重复 mock、会话样本、反射样板和视口安装/恢复骨架统一到共享测试 harness；18 个代码/测试文件净减 **735 行**（+438 / -1,173，含新增 2 个共享 fixture 文件），另更新本审计文档。

| 范围 | 净减 | 做法 |
|---|---:|---|
| `android/src/test-utils/session-fixtures.ts` + 11 个 `TerminalPage.*.test.tsx` | 268 | `makeSession` / `makeRemoteWindowTarget` 统一共享（支持 `overrides`、`buffer`、`daemonHead*`）；`android-ime` 视口安装/恢复骨架收敛为 `installViewportMetrics` |
| `android/src/test-utils/app-shell-mocks.tsx` + 4 个 App 首屏/IME/Relay 测试 | 219 | 存储 hooks、App 更新 hook、占位页面/面板组件统一异步 mock 工厂，4 个 App 测试文件各删 61–88 行重复 mock 字面量 |
| `AndroidConnectionServiceTransportTest.java` | 248 | `registerEventCollector`、`declaredMethod`（替代 94 处反射查找 + 93 处 `setAccessible`）、`configureReadyTransport` 收敛 20 处传输初始化样板 |

验证：受影响 14 个 TS 测试文件 160 用例全过；`tsc --noEmit` 通过；Java `AndroidConnectionServiceTransportTest` 90 用例通过；`verify:local` 与隐藏债务门禁无回归。

结论：这类 cross-file harness 仍属于 U2 低风险层，覆盖范围扩大后单批收益约 0.7k–1k 行；要冲击 4–6 万行测试压缩，下一批必须进入单文件内的 case table（共享 setup/act/assert）与白盒私有实现测试清理，而不是继续做 fixture 搬迁。

## 5.2 U2 第三批（2026-12-25，单文件 case table 表格化）

本批按“单文件 case table、保留全部边界场景”的方向推进，18 个 TS/TSX 测试文件净减 **1,736 行**（+407 / -2,143），不修改产品行为、不删覆盖场景。

| 范围 | 净减 | 做法 |
|---|---:|---|
| `android/src/contexts/session-sync-helpers.test.ts` | 429 | 44 个“单 `expect(fn(...)).matcher(expected)`”测试按 matcher 收敛为 `it.each` 行表（闭包 + 期望值），保留 76 个原用例 |
| `android/src/pages/TerminalPage.android-ime.test.tsx` | 207 | 8 个 viewport 单测收敛为 `withTestViewport` + `resolveKeyboardLiftPx` 行表，保留原边界输入 |
| `android/src/contexts/SessionContext.ws-refresh.test.tsx` | 204 | 删除 1 个完全重复测试；4 组相似场景合并为 `it.each` 行字段（gap start、liveButtons、secondHead、probeResponse） |
| `android/src/contexts/session-context-buffer-runtime.test.ts` | 191 | 同窗口 tail-refresh 两场景、sparse tail 可见区两场景、frame 过期两场景改为 `it.each` 表，共享 setup/act/断言骨架 |
| `android/src/lib/open-tab-persistence.test.ts` | 211 | 单断言 storage 读写/失败用例收敛为行表 |
| 其余 13 个测试文件 | 494 | `app-update-relay-manifest` 71、`useRemoteWindowControlMessages` 56、`traversal/config` 45、`pull-state-planner` 42、`external-rtc-evidence` 34、`session-group-viewport` 74、`session-context-remote-window-runtime` 28、`renderer` 28、`standard-tmux-socket` 26、`session-context-transport-runtime` 25、`remote-window-input-mapping` 22、`terminal-keyboard-lift` 22、`remote-window-virtual-controls-policy` 21 |

验证：Android `tsc --noEmit` 通过；Android 13 个变更测试文件共 532 个用例通过；`packages/shared` 48 个用例、`packages/cli` 8 个用例、`mac` 5 个用例通过；`check-zero-handwritten-policy` 通过（hidden-debt 保持 55 files / 157 tokens）。

结论：单文件 case table 对纯单断言/同骨架测试有效（单文件最高压缩 31%–41%），但 multi-expect 场景与状态化集成测试仍占主体；下一批继续按 U2 压缩 Top 文件，同时优先切到 U4（QoS/ABR 单源）拿结构性千行级收益。
