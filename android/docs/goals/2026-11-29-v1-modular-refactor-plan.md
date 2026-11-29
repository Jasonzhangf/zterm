# zterm v1 模块化重构分阶段实施与标准化 Release 计划

- **关联详细设计**：[`../design/2026-11-29-v1-modular-refactor-design.md`](../design/2026-11-29-v1-modular-refactor-design.md)
- **交互视觉基准**：[`../../../docs/design/zterm-v1-refactor-ui-prototype.html`](../../../docs/design/zterm-v1-refactor-ui-prototype.html)
- **集成主干分支**：`refactor/v1-modular-shell`（独立 Git Worktree：`/Volumes/extension/code/zterm/playground/v1-refactor-modular-shell`，基于 `main@82aa0a57`）

---

## 1. 分支治理与标准化 Release 规范

为确保重构过程随时可验证、可回滚、可按标准流水线发布（OTA + GitHub Release），采用 **“独立集成分支 + 里程碑 RC 预发布 + 正式合入 `main` Release”** 机制：

### 1.1 分支拓扑

```text
main (稳定生产基线)
 └── refactor/v1-modular-shell (本次 v1 重构集成分支，随时保持全绿可构建 APK)
      ├── refactor/v1-m0-registry-contracts   (M0: 注册表与三层契约底座)
      ├── refactor/v1-m1-shell-mock           (M1: 四角统一骨架 + 三模块全量 Mock)  --> v0.2.0-alpha.1 (内部体验包)
      ├── refactor/v1-m2-tui-cutover          (M2: 复用 v1 底层接入真实 TUI 模块)   --> v0.2.0-beta.1
      ├── refactor/v1-m3-stream-cutover       (M3: 剥离并接入真实串流模块 + 分屏)   --> v0.2.0-rc.1 (OTA 灰度候选)
      ├── refactor/v1-m4-monitor-webui        (M4: 监控模块 WebUI 实装替换 Mock)    --> v0.2.0-rc.2
      └── refactor/v1-m5-legacy-cleanup       (M5: 旧 TerminalPage 退役与正式发布)  --> PR 合并回 main -> v0.2.0 正式版
```

### 1.2 标准化构建与发布流水线（复用现有 Release 基建）

每个具备用户可见交付的里程碑（M1–M5）均严格执行以下标准流程（遵循 `AGENTS.md#本地-milestone-与-github-交付顺序`）：

1. **本地架构与代码门禁**：
   - `pnpm run verify:ci`（校验仓库布局 `test:repo-layout`、模块归属 `module-registry-truth`、边契约 `edge-registry-truth`、跨模块 import 图 `module-import-graph-truth`）
   - `pnpm --dir android run type-check` & `pnpm --dir android run test:ci-gates`
2. **标准化 APK 与回滚包构建（仅在里程碑需要真机验收/发布时执行）**：
   - 统一入口：`pnpm --dir android run build:android`（即 `android/scripts/build-android-debug.sh`）
   - 自动遵循 `android/contracts/app-version.json` 递增 `buildNumber`，同时产出：
     - 正常升级包 `zterm-<version>.<build>.apk`
     - 同构建绑定的防故障回滚包 `zterm-<version>.<build>.1.apk`
     - 校验完整的 OTA Manifest `update-dist/latest.json` 与 `~/.zterm/updates/latest.json`
3. **Android L5 真机 / 平板闭环验收**：
   - 覆盖手机竖屏/横屏、平板竖屏/横屏（单窗/双窗/三窗）、四角浮窗点击空白消隐、软键盘 `ImeAnchor` 抬升，以及 `test:android:terminal-real-device` 时间线证据。
4. **GitHub Actions 标准化发布**：
   - M3/M4 预发布阶段：在 `refactor/v1-modular-shell` 触发 `.github/workflows/android-release.yml`（指定 `tag: v0.2.0-rc.x`），生成带校验资产的 GitHub Pre-release。
   - M5 正式发布阶段：经系统架构审计通过后提 PR 合入 `main`，触发 `ci.yml` 全绿后通过 `android-release.yml` 发布正式版 `v0.2.0`，并按需同步 Relay 更新通道（`ZTERM_PUBLISH_RELAY=true`）。

---

## 2. 逐层交付里程碑计划（Mock 先行 → 逐层替换 → 层层可见）

### Milestone 0（M0）：模块注册表与三层核心契约立项
- **目标**：在不改动现有运行界面的前提下，先立住机器门禁与类型契约。
- **具体工作**：
  1. 更新 `android/docs/resource-registry.json`、`module-registry.json`、`edge-registry.json`，注册 `client.shell_skeleton`、`client.domain_tui`、`client.domain_stream`、`client.domain_monitor`、`client.monitor_probe`，并配置**三模块零互引门禁**（`domain-zero-coupling-truth.test.ts`）。
  2. 基于 `packages/kernel` 与 `packages/ui-contract` 实现 `TypedEventBus`、`ModuleOperator` 基类、`ShellModuleConfig` 校验器以及扩展后的 `ShellViewportProfile`（手机/平板横竖屏四态解析）。
- **可见产出与门禁**：
  - `pnpm --dir android run test:feature-registry` 与新契约单测 100% 通过；现有 v1 功能零回归。

---

### Milestone 1（M1）：统一四角 UI 骨架 + 三大模块全量 Mock 占位（首个真机可见交互版）
- **目标**：第一时间在真机/模拟器/浏览器跑通与 HTML 原型一致的现代移动端 UI 语言。
- **具体工作**：
  1. 实现 Layer 3 统一壳层 `UnifiedFourCornerShell`：
     - `CenterStage`（全屏画布 + 平板 `1 / 2 / 3 窗` 分屏网格与焦点边框）；
     - `CornerTrigger × 4`（四角安全区自适应胶囊按钮 + 状态呼吸灯 + 空闲半透明）；
     - `EphemeralOverlayHost`（浮窗/抽屉容器 + 点击空白遮罩关闭 + Android Back 键拦截 + 提交即收起）。
  2. 实现 Layer 2 核心编排算子：`WorkspaceOperator`（管理窗口列表、焦点路由、横竖屏布局自适应）与 `ShellOverlayOperator`。
  3. 接入三个模块的 **Mock Operator 与 Mock 视图**：
     - `MockTuiModule`：模拟终端输出流、模拟会话切换抽屉（`TR`）、快捷按键注入（`BL`）与命令输入（`BR`）；
     - `MockStreamModule`：模拟 60fps 远端窗口画布、窗口 Picker 与画质切换（`TR`）、触控开关（`BL`）；
     - `MockMonitorModule`：完整呈现 RCC 网关 / OpenWrt 路由器 / VPS 实时健康卡片与模拟告警流，支持节点过滤（`TR`）、模拟 Ping 巡检（`BL`）与刷新控制（`BR`）。
  4. 在 `App.tsx` 增加顶层开发切换入口（支持一键在旧 v1 界面与新统一骨架间切换对比）。
- **本层立即可见能力**：
  - 安装 `v0.2.0-alpha.1` 后，手机竖/横屏与平板竖/横屏即可真实体验四角“用完即走、点击空白消失”的手感、三模块零耦合切换，以及平板同屏三窗（TUI + 串流 + 监控）焦点联动。

---

### Milestone 2（M2）：TUI 模块真实能力接入（复用现有 v1 终端底座）
- **目标**：用现有 v1 经过严格验证的终端底层替换 `MockTuiModule`，实现 100% 沉浸式真实 TUI。
- **复用与重构清单**：
  1. `TuiModuleOperator` 对接现有 `SessionContext`、`useOpenTabRuntime`、`useSessionOpenActions`、`AndroidConnectionService` 与 `SessionRenderBufferStore`。
  2. `TuiStage` 直接嵌入现有 `TerminalView.tsx`（保持 `buffer-sync apply` 唯一重绘门禁、`adaptive-phone / mirror-fixed` 宽度模式与长按复制菜单）。
  3. 将现有散落面板收敛进 TUI 四角瞬态抽屉：
     - `TL`：模块切换 + 连接配置（复用 `ConnectionPropertiesPage` / `SettingsPage` 抽屉化投影 + OTA 升级入口 `AppUpdateSection`）；
     - `TR`：融合 `ConnectionsPage` 服务器连接入口与 `TerminalSessionDrawer` / `TmuxSessionPickerSheet`，选定会话后立即收起抽屉；
     - `BL`：从 `TerminalQuickBar` 提取纯快捷动作簇（`ESC/TAB/Ctrl/方向`、Snippet、打开 `FileTransferSheet`、触发 `RemoteScreenshot`、打开 `SessionScheduleSheet`）；
     - `BR`：对接原生 `ImeAnchorPlugin` 软键盘开关与多行命令草稿发送条，复用 `terminal-keyboard-lift.ts` 安全抬升。
- **本层立即可见能力**：
  - 真实连上 Mac/Linux `zterm-daemon` 操作 `tmux / vim / htop / claude`，主画布无常驻顶栏/底栏遮挡，手机与平板分屏下多会话同时在线（串流仍可由 Mock 或旧入口对照，监控继续保持可交互 Mock）。
  - 通过 Android L5 真机终端闭环门禁（`test:android:terminal-real-device`）。

---

### Milestone 3（M3）：串流模块（Streaming）独立剥离与真实 WebRTC 接入
- **目标**：将远端窗口串流从旧 `TerminalPage.tsx` 中彻底解耦为平级模块 `client.domain_stream`。
- **复用与重构清单**：
  1. `StreamModuleOperator` 直接消费现有 `remote-window-receiver-runtime.ts`、`remote-window-quality-controller.ts`、`remote-window-message-runtime.ts` 与 `remote-window-dual-stream-runtime.ts`，不再依赖 `TerminalPage` 中转任何回调。
  2. `StreamStage` 承载 WebRTC 视频画布与 `remote-window-touch-action-runtime.ts`（完整保留已冻结的 1x Direct Touch、双指同向滚轮/反向缩放、`scale > 1.01` 本地平移契约）。
  3. 串流专属四角面板落地：
     - `TR`：复用 `RemoteWindowTargetPicker` 选择远端 macOS 窗口 / iTerm2 pane，切换 `Smooth / Quality`；
     - `BL`：触控模式指示、本地缩放重置、远端窗口显式 Resize、窗口截图（`useRemoteWindowScreenshot`）；
     - `BR`：独立订阅 `ImeAnchorPlugin` 透传远端键盘事件（利用 `remote-window-input-mapping.ts`），彻底消除原 `TerminalPage` 中 TUI 与串流争抢输入的耦合逻辑。
- **本层立即可见能力**：
  - 手机可单窗全屏串流远端桌面窗口；**平板横屏可左半屏跑真实 TUI 终端、右半屏同时跑 60fps WebRTC 远端窗口串流**，点击哪一侧，四角工具自动切换为哪一侧的控制器。可打出 `v0.2.0-rc.1` 候选包。

---

### Milestone 4（M4）：监控模块（RCC / 路由器 / VPS WebUI）真实链路实装
- **目标**：在保持 `MonitorModuleOperator` 和四角 UI 不变的前提下，将底层 `MockMonitorProbeAdapter` 切换为真实监控探针与 WebUI 承载能力。
- **具体工作**：
  1. 定义并实现 `LiveMonitorProbeAdapter`：
     - 对接 **RCC / Relay** 健康与在线设备状态接口；
     - 对接 **路由器（OpenWrt / 网关）** 与 **VPS** 状态采集端点（HTTP API / `/app` 通道推送或受控 WebUI URL）；
     - 支持在监控 `CenterStage` 一键在“原生聚合指标总览卡片”与“节点原生 WebUI 详情视图”之间切换。
  2. 实现阈值告警评估算子，当 RCC 断连或 VPS 负载异常时，即使当前焦点在 TUI 或串流模块，左上角 `TL` 模块切换胶囊也能通过轻量角标提示监控异常（通过 EventBus 订阅只读健康摘要级别，零模块直接耦合）。
- **本层立即可见能力**：
  - 三大模块（TUI、串流、监控）全部完成真实业务闭环，手机/平板统一体验完整就绪。

---

### Milestone 5（M5）：旧巨型组件退役、全量审计与 `v0.2.0` 标准化正式发布
- **目标**：清理历史技术债，完成正式合并与标准化版本发布。
- **具体工作**：
  1. 移除兼容期开关，物理下线旧版巨型耦合页 `TerminalPage.tsx`（179KB）及其专属胶水层，更新 `module-registry.json` 的 `owned_paths` 与 `edge-registry.json`（确保 `pending_removal` 只减不增）。
  2. 执行完整测试矩阵：`pnpm run verify:ci`、`pnpm --dir android run test:ci-gates`、`pnpm --dir android run test:remote-window-webrtc-loopback`、Android 手机+平板真机 L5 闭环验收。
  3. 提交系统架构与代码整体审计；通过后将 `refactor/v1-modular-shell` 提 PR 合并至 `main`，通过标准化 `android-release.yml` 发布 `v0.2.0` Release 与 OTA 更新包。

---

## 3. 里程碑进度与可交付物总览表

| 阶段 | 核心产出 | TUI 模块 | 串流模块 | 监控模块 | 标准发布节点 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **M0** | 注册表门禁 + Kernel/EventBus/Operator 契约 | 现有 v1 | 现有 v1 | 未挂载 | 仅内部 CI 门禁 |
| **M1** | 统一四角 UI 骨架 + 平板多窗网格 | Mock Operator | Mock Operator | Mock Operator | `v0.2.0-alpha.1` |
| **M2** | 复用 v1 底座完成 TUI 迁入新壳 | **真实链路** | Mock Operator | Mock Operator | `v0.2.0-beta.1` |
| **M3** | 串流彻底解耦 `TerminalPage` 并迁入新壳 | **真实链路** | **真实链路** | Mock Operator | `v0.2.0-rc.1` |
| **M4** | RCC / 路由器 / VPS 健康采集与 WebUI 实装 | **真实链路** | **真实链路** | **真实链路** | `v0.2.0-rc.2` |
| **M5** | 退役旧 `TerminalPage` + 全量门禁 + 合入 `main` | **真实链路** | **真实链路** | **真实链路** | **`v0.2.0` 正式 Release** |
