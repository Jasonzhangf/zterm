# ZTerm 代码消融结构审计（2026-12-24）

## 0. 结论先行

1. **继续做零引用函数/常量/测试 helper 的小修小补，无法接近 50%**：前面 9 个切片累计只减少了约 4.5k 行，占当前生产代码约 1.1%。结构性缺口在“同一能力被多层重复实现”和“策略/芯片代码以手写形式散落在 TS/Rust/Java 中”。
2. 当前生产代码约 **407,513 行**（TS/TSX/Rust 去掉内联测试/Java/Kotlin/ArkTS；统计口径见 §1）。目标 50% 即压到 **约 203,800 行**，需要净删除约 **203,700 行**。
3. 最大的结构性存量是 **策略/表/芯片标记代码共 211,948 行，占 52.0%**：其中 TS 147,343 行、Rust crates+bins 62,205 行、daemon-lite 2,400 行。TS 侧仍有 **6,193 处**机械三元 IIFE / 一次性循环（490 个文件），Rust 侧 98 个文件标记为 chip/table。这些不是“表驱动”，而是把手写决策包了一层表格/IIFE 语法。
4. 第二大存量是 **跨平台重复实现**：
   - Remote-window：Android 90 文件 41,493 行 + Mac 21 文件 15,412 行 + shared 32 文件 8,646 行 = **65,551 行**；
   - CLI 独立实现 24,832 行，虽有约 39 个文件通过相对路径或 `@zterm/shared` 复用部分 shared 模块（40 条不同 import 路径），但仍独立保留大量连接、终端会话、路由、槽位、账号、mirror 消费实现；
   - Android/Mac 存在成对重复 UI 组件与运行时（FileTransferSheet、FileHubDrawer、MinimalIcon、Pane workbench 等）。
5. 只靠“等价去重 + 单 owner 收口”预计可稳定删除 **13–18 万行（32%–44%）**；要达到 50% 必须再批准两项更深改造：**单一数据表源生成/执行（删除 TS 侧平行决策实现）** 和 **跨端共享 UI/控制器壳**。若这两项不做，任何切片都到不了 50%。

## 1. 统计口径与现状体量

统计排除 `*.test.*`、Rust `#[cfg(test)]` 之后的行，排除 `target/`、`node_modules/`、`dist/`。

| 区域 | 文件数 | 生产行数 | 占比 | 结构判断 |
|---|---:|---:|---:|---|
| `android/src` | 481 | 154,285 | 37.9% | 体量最大，UI/控制器/策略混杂 |
| `android/native/android/app/src/main` | 39 | 14,479 | 3.6% | Java 传输/插件壳偏厚 |
| `android/native/dagpipe/src` | 9 | 5,896 | 1.4% | Rust/AppSDK 管线代码 |
| `mac/src` | 86 | 45,257 | 11.1% | Remote-window/工作台/UI 重复 |
| `mac/electron` | 13 | 6,870 | 1.7% | 主进程 + preload 类型面 |
| `win/src` + `win/electron` | 16 | 2,761 | 0.7% | 壳层薄，优先级低 |
| `packages/shared/src` | 166 | 40,581 | 10.0% | 协议/策略/React 共享层，但未成为唯一实现 |
| `packages/cli/src` | 58 | 24,832 | 6.1% | 与 shared 完全隔离的独立客户端实现 |
| `packages/daemon-lite/src` | 36 | 18,783 | 4.6% | Rust daemon 与策略表 |
| `rust/crates` | 121 | 77,233 | 19.0% | `zterm-network` 48,199 行为核心 |
| `rust/bins` | 35 | 16,080 | 3.9% | `zterm-media-rs` 15,756 行 |
| 其他（desktop-gateway/ios/harmony） | 14 | 456 | 0.1% | 可忽略 |
| **合计** | **1,016** | **407,513** | **100%** | 目标 50% ≈ 203,800 行 |

## 2. 结构性发现（按收益排序）

### P0-1 策略层：TS/Rust 双重实现 + 手写隐藏分支，占生产代码 52%

证据：
- 含 `@table:` / `@policy-table` / `@chip:` / `#[compile_chips]` 标记的生产代码 **211,948 行**：
  - `android/src` 78,565 行 / 226 文件；
  - `packages/shared/src` 31,381 行 / 109 文件；
  - `mac/src` 25,149 行 / 46 文件；
  - `packages/cli/src` 12,248 行 / 35 文件；
  - Rust crates 55,915 行 / 78 文件；
  - Rust bins 6,290 行 / 20 文件；
  - `daemon-lite` 2,400 行 / 10 文件。
- TS 侧仍有 **6,193 处** `? (() =>` / `__policyOnce`（Android 3,648 / Mac 879 / shared 1,069 / CLI 597），说明所谓 `@policy-table` 大量仍是手写 if/else 伪装成三元表达式；政策门禁隐藏债务为 517 文件 / 7,506 token。
- TS 定义 320 个 `@table:*` object，Rust 定义 145 个，**按 object id 只有 11 个重合**。同一个策略域（StreamIntentRecovery、AppUpdate、FileHub、ClipboardHub、RemoteWindow、QoS/ABR 等）在不同层各写一份，且命名/结构无法自动对账。
- 典型多层策略：QoS/ABR 同时分布在
  - `rust/crates/zterm-network/src/client_abr.rs` 2,171 行（prod）
  - `qos_tables.rs` 2,012 行
  - `qos_circuit.rs` 1,666 行
  - `rust/crates/zterm-webrtc/src/qos_controller.rs` prod 166 行（其余为内联测试）
  - `packages/shared/src/remote-window/remote-window-abr.ts` 298 行
  - `android/src/lib/remote-window-video-quality.ts` 953 行 + `remote-window-video-quality-chips.ts` 721 行
  合计约 **8,000 行**，至少 4 个 owner 同时在决定画质/码率。

结构问题：不是“表不够多”，而是**表不是数据、执行器不唯一、TS/Rust 不共享同一份真源**。每个平台把策略再翻译一遍，再用手写函数实现决策，必然膨胀。

结构动作（单一 PDP / PEP）：
- 定义一份 schema-first 决策表源（JSON/TOML 或 AppSDK `@table` 源文件），codegen 到 Rust/WASM；TS 只保留类型化 binding 和渲染投影，**删除 TS 侧手写决策表和隐藏 IIFE**。
- 一个 Rust 通用执行器（table engine/StaticChain）负责查表与事件计算；所有 TS/Java/Electron 只做 PEP：收集事实、调用 wasm、应用结果。
- 每个策略域只保留一个 owner 和一个测试锚点。
- 预计删除：**80,000–110,000 行**（策略/表标记代码压缩 40%–55%），同时可让热路径调用从 JS 多层分支收敛到单次 WASM 查表。

风险/门禁：`check-zero-handwritten-policy`、`@table:*` Ontology closure、`check-repo-appsdk-governance`、`tabular-architecture-truth`、WASM 双端构建。

### P0-2 Remote-window 纵向重复：三端 143 个文件、65.5k 行

证据：
- Android 90 文件 41,493 行；Mac 21 文件 15,412 行；shared 32 文件 8,646 行。
- 巨型 god 文件：
  - `mac/src/app/remote-window/MacRemoteWindowStage.tsx` 5,320 行
  - `MacRemoteWindowClient.ts` 2,984 行（把连接、QoS、音频、恢复、统计、事件处理混在一个类）
  - Android `RemoteWindowBottomDocks.tsx` 2,691 / `RemoteWindowOverlayController.tsx` 1,550 / `RemoteWindowVirtualControlsOverlay.tsx` 1,491 / `remote-window-message-runtime.ts` 1,488 / `remote-window-receiver-runtime.ts` 1,436 / `useRemoteWindowSurfaceInput.ts` 1,436 / `RemoteWindowMorePanel.tsx` 1,340 / `remote-window-overlay-runtime.ts` 1,032
- 10 行归一化滑动窗口检测到的重复块（跨文件重复片段，下限）：
  - `RemoteWindowOverlayController.tsx` ↔ `useRemoteWindowStreamStarter.ts` 200 行
  - ↔ `useRemoteWindowSurfaceInput.ts` 190 行
  - ↔ `useRemoteWindowLifecycleEffects.ts` 140 行
- 同一能力已有 Rust `remote_window_semantics.rs`（2,104 行原始）与 shared `remote-window-semantics.ts` 670 行，但 Android/Mac 又各自实现消息 runtime、receiver runtime、overlay runtime、input hooks。

结构动作（一能力一 owner）：
- 以现有 Rust `zterm-network::remote_window_semantics` + shared `packages/shared/src/remote-window` 为唯一 controller/模型；输出不可变 `RemoteWindowProjection`。
- Android/Mac 只保留薄渲染层（虚拟按键布局、平台全屏/音频输出、输入源注入适配），删除：
  - `remote-window-message-runtime.ts`（1,488）
  - `remote-window-receiver-runtime.ts`（1,436）
  - `remote-window-overlay-runtime.ts`（1,032）
  - `remote-window-video-quality*.ts`（1,674，归 QoS 单源）
  - Mac `MacRemoteWindowClient.ts` 中除平台 WebRTC/音频/窗口绑定外的逻辑（约 2k）
  - 重复 hooks 聚合为单一 `useRemoteWindowController` + 事件 reducer。
- 预计删除：**20,000–26,000 行**（65.5k → 约 40k；Mac Stage 拆为 projection renderer，不再持状态机/协议）。

风险/门禁：remote-window streaming operators skill 红线（唯一 VideoQosController、编码队列 ≥16、RTP PTS、PLI IDR、独立 Pacer 不得回退）；真机 / L5 / 流媒体验收。

### P1-1 跨平台 UI 复制：FileTransfer / FileHub / 设置 / 连接页

证据：
- 同名/同职责重复：
  - `android/src/components/terminal/FileTransferSheet.tsx` 1,212 ↔ `mac/src/components/FileTransferSheet.tsx` 741
  - `android/src/pages/FileHubDrawer.tsx` 1,368 ↔ `mac/src/components/FileHubDrawer.tsx` 482
  - `mac/src/components/FileHubDrawer.tsx` ↔ `mac/src/components/UnifiedTransferHubDrawer.tsx` 190 行重复块
  - `android/src/components/ambient/MinimalIcon.tsx` 62 ↔ `mac/src/components/MinimalIcon.tsx` 60（330 行归一化窗口重复）
  - Mac `MacPaneWorkbench.tsx` ↔ `MacTerminalPane.tsx` 290 行重复块
  - `pane-profile.ts` ↔ `terminal-layout-profile.ts` 630 行重复块
  - `session-context-core.ts` ↔ `session-context-public-facade-runtime.ts` 470 行重复块；`SessionContext.tsx` ↔ `session-context-provider-runtime.ts` 290 行、↔ `session-context-provider-facade-assemblies.ts` 240 行
  - `session-buffer-store.ts` ↔ `session-render-buffer-store.ts` 160、↔ `session-viewport-mode-store.ts` 150、↔ `session-head-store.ts` 130
- Android pages/components 共 74k 行，Mac app 35k 行，而 shared React 只有一部分。

结构动作：
- 抽出跨端 headless controller/hook（连接表单、文件传输队列、FileHub 列表、会话布局投影），放进 `packages/shared/src/react` 或新 `packages/client-core`；平台端只保留平台能力注入和最薄 JSX 样式壳。
- `MinimalIcon` 只保留 shared 一份 React 实现；`FileTransferSheet` / `FileHubDrawer` 共享同一 UI + 状态机，Android/Mac 各留平台文件选择器/路径适配。
- 预计删除：**12,000–18,000 行**（跨端 UI/控制器重复，含 session store/facade 合并）。

### P1-2 CLI 独立实现与 shared 半复用：24.8k 行，局部复用

证据：
- `packages/cli/src` 58 文件 24,832 行，约 39 个生产文件通过相对路径 `../../shared/src/...` 或 `@zterm/shared` 导入 shared（40 条不同 import 路径），但协议、连接、会话、路由等核心逻辑仍与 Android/Mac 各自实现，属于局部复用而非完全断链。
- 重复实现连接/终端/路由/槽位/账号/传输：
  - `connection.ts` 1,358、`mirror-consumer.ts` 1,182、`terminal-session.ts` 980、`daemon-management.ts` 1,025、`account-client.ts` 919、`slot-store.ts` 459、`remote-transfer.ts` 438、`commands/slots.ts` 1,035、`commands/sync.ts` 1,075 等。
- shared 已有 40.5k 行协议/连接/终端/reliable input/traversal/workspace 真源。

结构动作：
- 不破坏 CLI “可独立发布”（`scripts/independent-release.test.mjs`）的前提下，把协议/连接/终端/槽位纯逻辑抽到 build-time bundled 的 `packages/protocol-core`（esbuild 打进 `dist/main.mjs`，CLI package 仍不依赖运行时 workspace 包）。
- 删除 CLI 内重复实现；`commands/*` 只保留参数解析与输出格式化。
- 预计删除：**8,000–12,000 行**。

### P1-3 Rust media/network god modules 与生成代码膨胀

证据：
- 整个 Rust crates 策略/chip 标记 55,915 行（其中 `zterm-network/src` 生产 48,199 行）；核心大文件：`client_route.rs` 2,680、`client_abr.rs` 2,171、`remote_window_semantics.rs` 2,104、`qos_tables.rs` 2,093、`android_terminal_chips.rs` 2,020、`qos_circuit.rs` 1,954、`mac_chips.rs` 1,776、`network_diagnostics.rs` 1,619、`traversal_socket.rs` 1,524、`relay_directory.rs` 1,351。
- `rust/bins/zterm-media-rs/src` 生产 15,756 行：`virtual_stage.rs` 1,918、`encoder_pool.rs` 966、`media_chips.rs` 1,786、`input_dispatch.rs` 1,091、`ontology.rs` 931；另有 5,436 行内联测试在 `stream_start.rs`、3,183 行在 `main.rs`（测试不是直接削减目标，但说明单文件职责和测试布局失衡）。
- `zterm-capture-vt` 生产 11,115 行，`linux.rs` ↔ `windows.rs` 存在 350 行归一化窗口重复。
- `zterm-input` 生产 8,138 行，`input_policy_chips.rs` 1,433 + `windows_ime_table.rs` 等平台表重复。

结构动作：
- 用 P0-1 的单一表源生成 Rust chips，删除手写 duplicated match/if 表与 TS 镜像；把 `client_route`/`client_abr`/`qos_*` 合并到统一 route/qos 决策模块，避免同一算法在 crates 与 bins 两边维护。
- `zterm-media-rs` 抽取 `stage` / `encoder` / `input` 三个独立库 crate 或模块边界，平台 capture 合并为共享 trait + 平台薄驱动（linux/windows/mac 同一采集接口），删除重复平台策略。
- 预计删除：**15,000–25,000 行**（生成表/重复平台实现/多 owner 算法；不含把测试挪文件）。

### P2 Android Java 传输/插件壳与兼容层

证据：
- `AndroidConnectionService.java` 3,982 行、`AndroidRtcTransportBackend.java` 1,345、`AppUpdatePlugin.java` 1,231、`StoragePermissionPlugin.java` 1,186、`ImeAnchorPlugin.java` 838、`AndroidPolicyTable.java` 440、`AndroidRouteDecisionEngine.java` 406、`AndroidConnectionStateMachine.java` 392。
- 传输状态机/路由策略与 TS/Rust 存在职责重叠；Java 内仍有手写 policy 表加载与决策壳。
- Android 仍有 5 个纯 re-export 兼容 shim（如 `bridge-url.ts`、`buffer-frame-assembly/session-buffer-frame-assembly.ts` 等）。

结构动作：Java 收薄为 Android 生命周期/WebRTC/Surface/权限/IME 适配层，策略与状态迁移交给单一 Rust/WASM 引擎；删除兼容 shim 与重复 policy 表。预计删除：**3,000–5,000 行**。

### P2 生成式 ontology / registry 多份落盘

证据：`zterm-media-rs/src/ontology.rs`（prod 931）、`android/native/dagpipe/src/ontology.rs` 1,499、`daemon-lite/src/config/ontology.rs` 880，以及 shared/mac/win/cli/ios/harmony/desktop-gateway 各自的 `config/ontology.ts`。`dagpipe` 与 `media-rs` 的 Rust ontology 有 170 行归一化重复块。预计从单一 schema 生成，删除手写副本与漂移：**3,000–5,000 行**。

## 3. 50% 目标可达性测算

按当前 407.5k 行，需要净删约 **203.7k 行**。

| 工作流 | 预计净删 | 占当前 |
|---|---:|---:|
| P0-1 单源策略表 + 单一 Rust 执行器（含 QoS/ABR 收口） | 80k–110k | 19.6%–27.0% |
| P0-2 Remote-window 单 controller + 平台薄壳 | 20k–26k | 4.9%–6.4% |
| P1-1 跨端共享 UI/控制器 + session store 合并 | 12k–18k | 2.9%–4.4% |
| P1-2 CLI bundled shared core | 8k–12k | 2.0%–2.9% |
| P1-3 Rust media/network 单 owner/平台合并 | 15k–25k | 3.7%–6.1% |
| P2 Java 壳化 + ontology 单源 + 兼容层 | 6k–10k | 1.5%–2.5% |
| **合计** | **141k–201k** | **34.6%–49.3%** |

结论：
- 按中位值约 171k（42%）；要达到 50% 必须同时满足：P0-1 取上限、Remote-window/UI 合并彻底、CLI 与 Rust 重复层全部删除，且不能再保留平台级第二套状态机/第二套组件实现。
- 如果只做“去重 + 外壳合并”，预计止步于 35%–42%；剩余 8–15 个百分点必须从“删除第二套可执行层”获得：TS 决策执行层（只在 wasm binding 保留）、平台专属重复 UI 状态层、旧兼容层。
- 这些目标不允许用“移动文件/删除测试/重命名”替代；每个 PR 必须给出 `production lines before/after`、`owner`、`gate` 和运行时验收证据。

## 4. 建议执行顺序（不再做小修）

1. **Wave S1（先行 1 个 PR，P0 基座）**：定一版决策表 schema + Rust 通用执行器 + codegen；选 `QoS/ABR` 或 `StreamIntentRecovery` 做样板，验证 TS/Rust 表只存一份，删除 TS 旧表/隐藏 IIFE。验收：单测 + policy baseline 下降 + wasm 双端构建 + 真机远端串流不回归。
2. **Wave S2**：按域批量迁移策略表（Android/Shared/Mac/CLI 顺序），每域一个 PR；删除旧 TS 决策实现和 `@policy-table`/`@table` 副本；同步减少 `hidden-debt` 到 0 目标。预计累计 -70k～-100k。
3. **Wave S3**：Remote-window 垂直收口（先 shared controller/model 测试，再 Android 薄壳，再 Mac 薄壳）；保持 streaming operators 红线，逐设备验收。预计 -20k～-26k。
4. **Wave S4**：跨端 UI/控制器（FileTransfer/FileHub/Connections/Settings）+ CLI bundled core；每项先删重复层再迁移调用方，禁止保留双实现并行开关。预计 -20k～-30k。
5. **Wave S5**：Rust media/network god files 拆分与平台采集合并 + Java 薄壳 + ontology 单源；清理剩余兼容 shim。预计 -21k～-30k。
6. 每个 Wave 后跑完整 `verify:local`、`verify:ci`、各端 `tsc/vitest`、policy/registry 门禁；只对涉及运行时/真机行为的改动补 L5 证据；禁止在未验证前发布 OTA。

## 5. 审计判定与停止项

- **停止**继续提交 <300 行的零引用清理、测试 helper 搬迁、仅换 header 的 IIFE 重写；这些不会改变 owner 和分层，累计收益不足以支撑 50% 目标。
- `@policy-table` 文件数虽多，但其中 UI/展示文件应保持 PEP；真正要消融的是 runtime/connection/transport/remote-window/QoS 的策略实现。
- 首个结构样板建议选 **QoS/ABR**：跨 Rust network/webrtc + shared + Android 四层、约 8k 行、已有明确 run 证据和 L5 验证路径，最适合证明“单源表 + 单执行器”的收益与可回滚性。
