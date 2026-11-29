# zterm v1 模块化重构工程交接与全量详细设计蓝图（Handoff Blueprint）

- **文档定位**：供接手 Agent 直接读取执行的完整工程蓝图（含架构红线、已落地代码清单、当前阻塞 Bug 精确根因、M2–M5 逐文件接口与实现规格、`ego-browser` 强制实测闭环）。
- **关联文档**：
  - 总体设计：[`./2026-11-29-v1-modular-refactor-design.md`](./2026-11-29-v1-modular-refactor-design.md)
  - 里程碑与发版计划：[`../goals/2026-11-29-v1-modular-refactor-plan.md`](../goals/2026-11-29-v1-modular-refactor-plan.md)
  - 视觉与交互 HTML 原型：[`../../../docs/design/zterm-v1-refactor-ui-prototype.html`](../../../docs/design/zterm-v1-refactor-ui-prototype.html)
- **独立工作区与分支**：
  - Git Worktree：`/Volumes/extension/code/zterm/playground/v1-refactor-modular-shell`
  - 分支名：`refactor/v1-modular-shell`
  - 本地预览地址：`http://localhost:5179/?shell=modular`

## 1. 不可逾越的工程红线（Hard Constraints）

1. **工作区与产品线物理隔离**：
   - 所有代码读写、构建与提交**只允许**在 `/Volumes/extension/code/zterm/playground/v1-refactor-modular-shell` 内进行。
   - **严禁**修改主仓库目录 `/Volumes/extension/code/zterm` 下的工作树；**严禁**触碰同仓独立产品线 `v2/` 目录。
2. **后端与协议零破坏**：
   - `daemon` 侧（`android/src/server/*`）与 `@zterm/shared` wire 协议保持 100% 兼容，不得改变 `mux-hello / mux-ready / mux-channel-open / mux-channel-opened / buffer-sync` 协议语义。
3. **三大入口模块零耦合（机器门禁强制阻断）**：
   - `client.domain_tui`（`src/modules/tui/*`）、`client.domain_stream`（`src/modules/stream/*`）、`client.domain_monitor`（`src/modules/monitor/*`）三者之间**禁止任何直接或间接源码 `import`**。
   - 任何模块接入底层 v1 能力时，必须在模块内部定义纯 TypeScript Port 接口（如 `TuiRuntimePort`、`StreamRuntimePort`），由外层 `client.app_shell`（`src/Live*RuntimeAdapter.tsx` + `src/ModularShellHost.tsx`）通过依赖倒置注入。
   - 每次新增源码文件必须同步核对 `android/docs/module-registry.json` 的 `owned_paths` 与 `android/docs/edge-registry.json`，确保 `pnpm run verify:ci` 与 `domain-zero-coupling-truth.test.ts` 100% 通过。
4. **未用真实浏览器自检严禁交付**：
   - 本机装有带 HTTP API 的 `ego-browser`（先查阅 `~/.agents/skills` / `~/.codex/skills` / `~/.claude/skills` 下的 `ego-browser` `SKILL.md`）。
   - 任何前端改动完成后，Agent **必须亲自通过 `ego-browser` API 访问 `http://localhost:5179/?shell=modular`**，抓取真实 DOM、截图、Console 错误与 WebSocket 帧，确认真实主机连接成功、终端正常渲染且可收发命令后，才允许向用户汇报。

## 2. 三层架构与统一四角交互规范（已冻结设计）

### 2.1 三层职责划分

1. **Layer 1 — 原子能力层（Atomic Capabilities）**：
   - 完整复用现有 v1 经过生产验证的底层模块：`SessionContext`、`useOpenTabRuntime`、`useSessionOpenActions`、`useTerminalShellActions`、`AndroidConnectionService`、`SessionRenderBufferStore`、`TerminalView`、`ImeAnchorPlugin`、`remote-window-receiver-runtime`、`remote-window-touch-action-runtime`、`FileTransferSheet`、`SessionScheduleSheet`。
   - 新增独立探针底座：`src/lib/monitor-probe/*`（`MonitorProbePort`）。
2. **Layer 2 — 事件与算子编排层（`src/lib/shell-skeleton/*`）**：
   - `TypedEventBus<ShellControlEventMap>`（`event-bus.ts`）：仅承载低频控制事件（窗口焦点、布局切换、浮层开关、监控告警角标），**严禁承载终端行文本或 WebRTC 视频帧**。
   - `WorkspaceOperator`（`workspace-operator.ts`）：持有可见窗格集合 `visibleWindows: [{ windowId, moduleId }]`、焦点窗格 `focusedWindowId`、网格布局 `gridLayout`（`1x1` | `1x2` | `2x1` | `1+2`）及明暗主题。
   - `ShellOverlayOperator`（`overlay-operator.ts`）：管理四角互斥瞬态浮层（`activeCorner: 'tl' | 'tr' | 'bl' | 'br' | null`），保证同一时刻最多展开一个角。
   - `BaseModuleOperator<TState, TIntent, TProjection>`（`operator-contract.ts`）：按 `windowId` 隔离多窗口状态，向 Layer 3 输出不可变快照供 `useSyncExternalStore` 订阅。
3. **Layer 3 — 统一四角 UI 呈现层（`UnifiedFourCornerShell.tsx` + `ShellConfigSheet.tsx`）**：
   - **全屏无常驻栏**：`CenterStage` 占满 `100%` 视口，无常驻 Header 或底部工具条。
   - **响应式 Profile（`viewport-profile.ts`）**：
     - `phone-portrait`（短边 `< 600px` 竖屏）：`1x1` 单窗；
     - `phone-landscape`（短边 `< 600px` 横屏）：`1x1` 单窗，侧滑紧凑浮窗；
     - `tablet-portrait`（短边 `>= 600px` 竖屏）：支持 `1x1`、`1x2`（上下双窗）；
     - `tablet-landscape`（短边 `>= 600px` 横屏）：支持 `1x1`、`1x2`、`2x1`（左右双窗）、`1+2`（左主窗 + 右上下双副窗）。
   - **多窗焦点动态绑定**：平板分屏时，点击任意窗格即更新 `focusedWindowId`，屏幕四角的胶囊文案、状态呼吸灯及点开后的抽屉面板**自动绑定到当前焦点窗格所属模块与实例**。
   - **“用完即走”三路消隐**：点击浮层外空白遮罩（`shell-overlay-backdrop`）、按下 `Esc` / Android `Back` 键、或在 `autoDismissOnCommit: true` 面板完成点选（如切换主机/会话/布局），浮层立即自动关闭。

### 2.2 四角槽位与配置中心详细交互矩阵

| 槽位 | 交互定位 | `TUI 终端` (`tui`) | `串流窗口` (`stream`) | `健康监控` (`monitor`) |
| :--- | :--- | :--- | :--- | :--- |
| **`TL` 左上** | 模块切换 + 分屏编排 + 配置菜单入口 | 状态灯（绿=已连，黄=连接中，灰=未连）+ `TUI · 实时`；若后台监控有未静音告警且当前不在监控模块，显示红色告警数角标。点开可切模块、切平板分屏、切明暗主题、打开 `ShellConfigSheet` | 状态灯 + `串流`；共享统一工作台菜单 | 健康灯（绿/黄/红）+ `监控` + 未静音告警数角标；共享统一工作台菜单 |
| **`TR` 右上** | 目标与会话目录抽屉（点选自动收起） | 实时活跃标签列表（切换 / 重连 / 关闭）+ 已保存主机 / 服务器预设 / 在线 Relay 设备列表 + `+ 新建/选择 tmux 会话`（调起 `TmuxSessionPickerSheet`）+ `+ 直连主机` 表单 | 远端桌面窗口 / iTerm2 pane 实时目标列表（附分辨率与状态）+ 画质档位切换（`Smooth 60fps` / `Balanced` / `Quality`）+ 断开按钮 | 节点分类过滤（全部 / `RCC` / `OpenWrt 路由器` / `VPS`）+ 节点快速跳转列表 |
| **`BL` 左下** | 模块专属辅助工具箱 | **v1 完整双排快捷键盘**：左侧固定 `3×2` 方向与核心簇（`拷贝 / ↑ / 键盘 / ← / ↓ / →`），右侧两排横向滚动条（Row 1: `Esc / ⌫ / Tab / ↵ / ␣ / 继续 / Paste / ⇧Tab / ⇧↵ / CTRL / ALT / +自定义`；Row 2: `↑滚 / ↓滚 / 清屏 / 文件 / 图片 / 同步 / 截图 / 行号 / 状态 / 定时`）。右上提供 `连按保持/单按即收` 切换与显式 `收起 ▾` 按钮 | 触控路由切换（`1x 直触透传` vs `缩放平移`）+ 缩放倍率（`1x / 1.25x / 1.5x` 重置）+ 远端窗口自适应 Resize + 远端窗口截图 | 视图模式切换（`原生指标卡片` vs `受控 WebUI 嵌入视图`）+ 节点 Ping/MTR 诊断执行器 + 告警静音开关 |
| **`BR` 右下** | 主输入 / 刷新热区 | 原生 `ImeAnchor` 软键盘唤起/收起 + 命令草稿输入条（支持保存每会话草稿 `useSessionDraftStorage`，回车/点发送即写入终端并收起） | 远端窗口软键盘唤起 + 快捷组合键（`⌘C / ⌘V / ⌘Tab / Esc`）+ 文本透传发送条 | 立即刷新采样按钮 + 自动轮询周期切换（`手动 / 5s / 15s / 30s`） |
| **配置中心** | `TL -> 配置菜单` (`ShellConfigSheet`) | 5 大分类：`连接与升级`（直接嵌入 `ConnectionConfigSection` + `AppUpdate` + 配置导入导出）、`终端 TUI`（列宽模式、字号、终端主题与外壳皮肤，双向持久化 `BridgeSettings`）、`远程串流`（默认画质、自然滚动）、`监控探针`（RCC / OpenWrt / VPS 端点地址与告警角标开关，持久化存储）、`外观与诊断`（主题、方向锁 `useScreenOrientationLock`、Runtime Debug 上送、切回旧版入口） | 同左 | 同左 |

## 3. 当前代码现状审计与阻塞问题根因（必读）

### 3.1 已落地文件清单（`HEAD @ 240260b5`）

- **骨架层（`client.shell_skeleton`）**：
  - `android/src/lib/shell-skeleton/event-bus.ts`
  - `android/src/lib/shell-skeleton/module-config.ts`
  - `android/src/lib/shell-skeleton/operator-contract.ts`
  - `android/src/lib/shell-skeleton/workspace-operator.ts`
  - `android/src/lib/shell-skeleton/overlay-operator.ts`
  - `android/src/lib/shell-skeleton/viewport-profile.ts`
  - `android/src/lib/shell-skeleton/UnifiedFourCornerShell.tsx`
  - `android/src/lib/shell-skeleton/ShellConfigSheet.tsx`
  - `android/src/lib/shell-skeleton/unified-four-corner-shell.css`
- **三大独立领域模块**：
  - `client.domain_tui`：`android/src/modules/tui/{index.ts, manifest.ts, tui-runtime-port.ts, MockTuiViews.tsx}`
  - `client.domain_stream`：`android/src/modules/stream/{index.ts, manifest.ts, MockStreamViews.tsx}`
  - `client.domain_monitor`：`android/src/modules/monitor/{index.ts, manifest.ts, MockMonitorViews.tsx}` + `android/src/lib/monitor-probe/{index.ts, monitor-types.ts, mock-monitor-probe.ts}`
- **宿主装配层（`client.app_shell`）**：
  - `android/src/ModularShellHost.tsx`
  - `android/src/LiveTuiRuntimeAdapter.tsx`
  - `android/src/main.tsx`（支持 URL `?shell=modular` 或 `localStorage['zterm.v1.shell_mode'] === 'modular'`，旧界面右下角有悬浮按钮切换）
- **门禁测试**：
  - `android/src/lib/domain-zero-coupling-truth.test.ts`
  - `android/src/lib/shell-skeleton/shell-skeleton.test.ts`
  - `android/src/lib/shell-skeleton/UnifiedFourCornerShell.test.tsx`
  - `android/src/lib/shell-skeleton/LiveTuiRuntimeAdapter.e2e.test.tsx`
  - `android/src/lib/monitor-probe/monitor-probe.test.ts`

### 3.2 当前用户浏览器实测失败的精确根因（P0 首要修复项）

用户在 Chrome / Ego Browser 打开 `http://localhost:5179/?shell=modular` 点击连接 `Mac Studio` 后，画面中央持续报错：
> `Mac Studio · Mac Studio`
> `状态: reconnecting (open) · mux channel channel:session-1795954609137-1k7kdx04 is not open`

对比正常工作的旧主线 `android/src/App.tsx` 后，确认根因并非底层 `SessionContext`，而是 **`android/src/LiveTuiRuntimeAdapter.tsx` 绕过了 v1 标准会话打开与持久化恢复编排层**：

1. **根因 A — 空 `sessionName` 未走远端 tmux 目录协商（直接导致 `Mac Studio · Mac Studio`）**：
   - `projectHomeSavedConnections(hosts, bridgeSettings, relayDevices)` 生成的在线 Relay 主机或 Bridge 服务器预设，其 `host.sessionName` 为空字符串 `""`。
   - 在旧主线 `useSessionOpenActions.ts#handleOpenSavedConnection`（第 536–683 行）中：当 `host.sessionName.trim() === ""` 时，客户端**绝不会**直接调用 `createSession(host)`，而是先调用 `fetchTmuxSessionCatalog(target, bridgeSettings)` / `manageTmuxSessionsForTarget({ type: 'list-sessions' })` 拉取远端真实 tmux 会话列表，优先选中历史会话 / `ceo` 会话 / 首个远端会话，若远端无会话则先发 `tmux-create-session` 创建合法会话名，最后通过 `buildDraftFromTmuxSession` 打开并写入 `OPEN_TABS`。
   - 而 `LiveTuiRuntimeAdapter.tsx` 第 184–189 行的 `connectHost` 直接执行了 `createSession(host, { connect: true })`。由于 `host.sessionName` 为空，`getResolvedSessionName(host)` 回退成了主机显示名 `"Mac Studio"`（含空格且远端无此会话或 attach 失败），服务端拒绝/关闭该 mux channel 后，后续重连或控制消息打到未打开的 `channel:session-...`，产生 `mux channel ... is not open` 死循环。
2. **根因 B — 冷启动恢复跳过了 `useOpenTabRestoreRuntimeSync` 的远端可恢复性过滤**：
   - 旧主线通过 `useOpenTabRuntime` -> `useOpenTabRestoreRuntimeSync` 调用 `resolveRemoteRestorableOpenTabState`，在冷启动时先向远端核实持久化标签页是否仍然存活，自动剔除失效/损坏的旧标签页。
   - `LiveTuiRuntimeAdapter.tsx` 第 84–127 行手写的恢复逻辑直接读取 `localStorage` 中的 `OPEN_TABS` 盲目建连，导致浏览器 `localStorage` 一旦写入了上述损坏的 `"Mac Studio"` 标签页，每次刷新页面都会重现同一错误。
3. **根因 C — 多窗分屏时 `liveSessionIds` 未按可见 TUI 窗格集合聚合**：
   - `LiveTuiRuntimeAdapter.tsx` 第 80–83 行只把单个 `activeSessionId` 塞进了 `setLiveSessionIds`，若平板分屏同时打开两个 TUI 窗格，非焦点窗格会被停止订阅正文流。

## 4. 逐阶段详细实现设计规格（P0 → P3）

### Phase 0（P0）：彻底重构 `LiveTuiRuntimeAdapter` 并完成 M2 全功能真实闭环

#### 4.1.1 直接复用 v1 标准会话编排 Hooks（禁止手写建连流程）
在 `android/src/LiveTuiRuntimeAdapter.tsx`（归属 `client.app_shell`）中接入完整 v1 Hooks 链：
- `useHostStorage()`：`hosts, isLoaded: hostsLoaded, addHost, upsertHost, updateHost, deleteHost`
- `useRelayDeviceStream({ bridgeSettings, setBridgeSettings })`：`relayDevices, refreshControlDirectory`
- `useSessionHistoryStorage(relayDevices)`：`sessionGroups, setSessionGroupSelection, markSessionGroupEntered, deleteSessionGroup, pruneSessionGroupSelectionToRemoteTruth`
- `useSessionDraftStorage()`：`drafts, setDraft, clearDraft, pruneDrafts`
- `useQuickActionStorage()` & `useShortcutActionStorage()` & `useShortcutFrequencyStorage()`
- `useOpenTabRuntime({...})`：接管冷启动恢复（含 `resolveRemoteRestorableOpenTabState` 远端校验）、前后台切换、会话重命名/关闭与 `terminalSessions` / `terminalActiveSession`。
- `useSessionOpenActions({...})`：
  - `connectHost(hostId)` 直接调用 `handleOpenSavedConnection(host)`；
  - 新增 `openTmuxPicker(hostId?)` 调用 `handleOpenQuickTabPicker` 或打开 `TmuxSessionPickerSheet`；
  - 支持路由切换动作（Auto / 直连 WebSocket / 强制 Relay WebRTC）。
- `useTerminalShellActions({...})`：直接复用 `handleTerminalInput`、`handleTerminalViewportChange`、`handleTerminalResize`、`handleTerminalWidthModeChange`、`sessionRenderBufferStore`。

#### 4.1.2 扩展 `TuiRuntimePort` 接口（`android/src/modules/tui/tui-runtime-port.ts`）
在不引入任何外部业务模块类型的前提下，将 `TuiRuntimePort` 补齐以下纯数据契约：

```ts
export interface TuiShortcutItem {
  readonly id: string;
  readonly label: string;
  readonly sequence: string;
}

export interface TuiRuntimePort {
  getSnapshot(): TuiRuntimeSnapshot;
  subscribe(listener: () => void): () => void;
  connectHost(hostId: string): void;
  openSessionPicker?(hostId?: string): void;
  quickConnect?(input: TuiQuickConnectInput): void;
  selectSession(sessionId: string, windowId?: string): void;
  closeSession(sessionId: string): void;
  reconnectSession(sessionId: string): void;
  sendInput(sessionId: string, sequence: string): void;
  getDraft?(sessionId: string): string;
  setDraft?(sessionId: string, draft: string): void;
  executeTool?(sessionId: string, toolId: TuiToolActionId): void;
  setImeVisible?(sessionId: string, visible: boolean): void;
  setVisibleLiveSessionIds?(sessionIds: readonly string[]): void;
  renderStage(props: {
    readonly windowId: string;
    readonly sessionId: string;
    readonly focused: boolean;
    readonly showLineNumbers: boolean;
    readonly copyMode: boolean;
    readonly showDebugStatus: boolean;
  }): ReactElement;
}

export type TuiToolActionId =
  | 'scroll-up'
  | 'scroll-down'
  | 'file-transfer'
  | 'image-paste'
  | 'buffer-sync'
  | 'remote-screenshot'
  | 'schedule'
  | 'shortcut-editor';
```

#### 4.1.3 挂载 v1 真实附属抽屉与原生软键盘（在 `ModularShellHost.tsx` / `LiveTuiRuntimeAdapter.tsx`）
- **会话选择器**：渲染现有 `<TmuxSessionPickerSheet />`（复用 `App.tsx` 第 966–998 行同款 Props），在 `TR` 抽屉提供「浏览/新建远端 tmux 会话」按钮。
- **左下角 `BL` 工具动作全真化**：
  - `file-transfer` → 挂载现有 `<FileTransferSheet />`（通过 `useFileBrowserSessionPortOwner` 绑定当前活跃 `sessionId`）；
  - `image-paste` → 触发隐藏 `<input type="file" accept="image/*" />`，选图后调用 `sessionCtx.sendImagePaste(sessionId, file)`；
  - `remote-screenshot` → 调用 `sessionCtx.requestRemoteScreenshot(sessionId)` 并弹出预览弹窗；
  - `schedule` → 挂载现有 `<SessionScheduleSheet />`（对接 `requestScheduleList / upsertScheduleJob / deleteScheduleJob / toggleScheduleJob / runScheduleJobNow`）；
  - `buffer-sync` → 调用 `sessionCtx.resumeActiveSessionTransport(sessionId)` 强制拉取最新终端尾帧；
  - `showDebugStatus` → 叠加现有调试指标（RTT、revision、route 路径 `getSessionDebugMetrics` & `getSessionTraversalDiagnostics`）。
- **配置中心双向绑定真实 `BridgeSettings`**：
  - 在 `ShellConfigSheet.tsx` 中移除本地孤立的 `useState(DEFAULT_CONFIG)` 假状态，扩展 `ShellConfigBinding` Props，使字号（`TERMINAL_FONT_SIZE_OPTIONS`）、终端配色（`terminalThemeId`）、外壳皮肤（`terminalShellSkin`）、列宽模式（`terminalWidthMode`）、方向锁、OTA 检查更新（`useAppUpdate`）和配置导入导出（`useConfigExport`）全部实时读写 `BridgeSettings`。
- **多窗口独立会话绑定**：
  - 在 `TuiWindowState` 中支持每个 `windowId` 绑定各自选中的 `boundLiveSessionId`；当平板 `2x1` 打开两个 TUI 窗格时，汇总所有可见 TUI 窗格的 `sessionId` 传入 `setVisibleLiveSessionIds`，确保双窗同时实时刷新。

### Phase 1（P1）：M3 串流模块（`client.domain_stream`）剥离与真实 WebRTC 落地

#### 4.2.1 新增零耦合端口 `android/src/modules/stream/stream-runtime-port.ts`
- 在 `src/modules/stream/` 内定义纯接口 `StreamRuntimePort`（不引用任何 TUI 或 `SessionContext` 类型）：
  - `getSnapshot(): StreamRuntimeSnapshot`（包含 `availableTargets: readonly StreamTargetItem[]`、`activeStreamByWindow: Readonly<Record<string, ActiveStreamSession>>`、`connectionReady: boolean`）
  - `refreshTargets(): Promise<void>`
  - `startWindowStream(windowId: string, targetId: string, preset: StreamQualityPreset): Promise<void>`
  - `stopWindowStream(windowId: string): Promise<void>`
  - `setStreamQuality(windowId: string, preset: StreamQualityPreset): Promise<void>`
  - `sendTouchEvent(windowId: string, payload: StreamTouchPayload): void`
  - `sendKeyInput(windowId: string, textOrKey: string): void`
  - `resizeTarget(windowId: string, width: number, height: number): void`
  - `renderStage(props: { windowId: string; focused: boolean; touchMode: StreamTouchRoutingMode; zoomScale: number }): ReactElement`
- 更新 `android/docs/module-registry.json` 中 `client.domain_stream.owned_paths` 加入 `src/modules/stream/stream-runtime-port.ts`（或保持通配检查通过）。

#### 4.2.2 实现宿主适配器 `android/src/LiveStreamRuntimeAdapter.tsx`（归属 `client.app_shell`）
- 直接对接 `SessionContext` 已有的远端窗口方法族：
  - `requestRemoteWindowTargets(anchorSessionId)`
  - `requestRemoteWindowStreamStart(anchorSessionId, target, streamId, { videoProfile })`
  - `updateRemoteWindowStreamQuality(anchorSessionId, payload)`
  - `stopRemoteWindowStream(anchorSessionId, streamId)` / `closeRemoteWindowStream`
  - `sendRemoteWindowInput(anchorSessionId, payload)`
  - `resizeRemoteWindowTarget(anchorSessionId, payload)`
  - `onRemoteWindowMessage` / `onRemoteWindowInputOutcome`
- **画布与手势复用**：
  - 在 `renderStage` 中复用现有 WebRTC `<video>` 绑定与 `src/lib/remote-window-touch-action-runtime.ts`（保留 1x Direct Touch 直触点击/拖拽、双指同向滚轮、双指反向缩放、`scale > 1.01` 本地平移契约）以及 `src/lib/remote-window-input-mapping.ts` 键鼠映射。
- **生命周期节流**：
  - 监听 `eventBus` 的 `workspace/layout-changed` 与窗格销毁事件：当某个 `stream` 窗格从可见列表移除时，自动调用 `stopRemoteWindowStream` 释放 WebRTC 解码器与带宽；同时注意在纯串流全屏且无可见 TUI 窗格时调用 `setActiveBodySubscriptionSuppressed(true)` 节省终端正文流量，有可见 TUI 窗格时保持 `false`。
- 更新 `android/docs/module-registry.json` 将 `src/LiveStreamRuntimeAdapter.tsx` 登记到 `client.app_shell.owned_paths`（并检查 `edge-registry.json` 中 `client.app_shell` 到对应 `remote_window` 模块的边是否已存在，缺失则补齐）。

### Phase 2（P2）：M4 监控模块（`client.domain_monitor`）真实探针与 WebUI 实装

#### 4.3.1 持久化监控配置（`BridgeSettings` 扩展）
- 在 `android/src/lib/bridge-settings.ts` 中新增可选的 `monitorSettings` 字段（向后兼容旧存档默认值）：
  - `rccHealthUrl?: string`
  - `routerNodes?: Array<{ id: string; name: string; metricsUrl?: string; webUiUrl?: string }>`
  - `vpsNodes?: Array<{ id: string; name: string; metricsUrl?: string; webUiUrl?: string }>`
  - `enableCrossModuleAlertBadge: boolean`（默认 `true`）
  - `pollIntervalSec: 0 | 5 | 15 | 30`（默认 `15`）

#### 4.3.2 实现 `LiveMonitorProbeAdapter`（`android/src/lib/monitor-probe/live-monitor-probe.ts`）
- 实现 `MonitorProbePort` 接口（见 `src/lib/monitor-probe/monitor-types.ts`）：
  1. **RCC / Relay 实时真值**：直接结合当前已连接的 Relay 控制面快照（在线设备数、隧道状态、WebSocket/WebRTC RTT）与配置的 `rccHealthUrl` HTTP 探针生成 `rccNodes[]`。
  2. **OpenWrt 路由器与 VPS 探针**：对已配置的 HTTP 健康端点发起带超时的 `fetch` 采样（记录响应耗时作为延迟指标，解析 JSON 负载水位；若端点未配置或跨域受限，清晰标记节点状态为 `unconfigured` 或 `unreachable` 并保留可切换的演示基线，绝不静默假造绿灯）。
  3. **跨模块告警推送**：当节点掉线、CPU/内存超阈值（如 `> 90%`）且未被静音时，产出 `alerts[]`，由 `MonitorContractOperator` 发布 `monitor/alert-raised` 到 `TypedEventBus`，驱动左上角 `TL` 胶囊显示红色角标。
- **受控 WebUI 视图实装**：
  - 在 `MockMonitorViews.tsx`（可重命名为 `MonitorViews.tsx`，同步更新 `module-registry.json`）的 `webui-embed` 模式中，当所选路由器/RCC/VPS 配置了真实 `http(s)://` `webUiUrl` 时，渲染带沙箱属性与加载状态栏的 `<iframe src={webUiUrl} />` 及「在新标签页/外部打开」兜底按钮。

### Phase 3（P3）：M5 默认壳切换、旧耦合页退役与 Release 验收

1. **默认壳切换**：
   - 在 `android/src/main.tsx` 中将 `resolveInitialShellMode()` 的默认值改为 `'modular'`（保留 `?shell=legacy` 参数供紧急回退观察一个 RC 周期，确认无死角后物理移除）。
2. **旧巨型组件清理与注册表收口**：
   - 下线旧耦合壳层（执行前必须逐一更新 `module-registry.json`、`resource-registry.json`、`edge-registry.json`、`function-map.md`、`feature-gates.md` 及关联旧测试，确保 `pending_removal` 只减不增）。
3. **构建与真机发版**：
   - 运行 `pnpm --dir android run build:android` 产出正常升级 APK + 防故障回滚 APK + OTA `latest.json`。

## 5. 强制自检与门禁验证清单（Checklist）

在每一个 Phase 提交前，接手 Agent 必须按顺序跑通以下两类检查：

### 5.1 `ego-browser` 真实浏览器端到端检查（必做）
1. 确保工作区 Vite 运行在 `5179` 端口：
   ```bash
   cd /Volumes/extension/code/zterm/playground/v1-refactor-modular-shell
   pnpm --dir android exec vite --port 5179 --strictPort
   ```
2. 阅读 `ego-browser` skill 文档，调用其 API 打开 `http://localhost:5179/?shell=modular`：
   - **检查项 1（无报错建连）**：点击右上角 `TR` 选择真实主机（如 `Mac Studio`），确认正确列出/附着远端 tmux 会话，左上角变为绿灯 `TUI · 实时`，主舞台 `.wterm` 显示真实终端提示符，页面无 `mux channel ... is not open` 横幅，Console 零未捕获异常。
   - **检查项 2（真实命令往返）**：点击右下角 `BR` 输入 `echo zterm_modular_ok && pwd` 并点「发送执行」，浮层自动收起，且主舞台 `.wterm` 真实渲染出输出文本。
   - **检查项 3（快捷键盘与瞬态消隐）**：点击左下角 `BL` 打开快捷键盘，验证方向键/CTRL 有效，点右上 `收起 ▾`、点空白遮罩、按 `Esc` 三种方式均能干净收拢，收拢后主舞台 100% 占满视口。
   - **检查项 4（配置中心实时持久化）**：从左上角 `TL -> 配置菜单` 切换字号、列宽模式与主题，刷新页面后配置保持生效且会话自动正常恢复（无报错重连循环）。
   - **检查项 5（平板多窗零耦合联动）**：在 `1280×800` 视口下从 `TL` 切换 `2x1` / `1+2` 分屏，同屏展示 `TUI` + `串流` + `监控`，点击不同窗格验证四角按钮文案与弹出面板随焦点无缝切换。

### 5.2 自动化代码与架构门禁（必全绿）
```bash
cd /Volumes/extension/code/zterm/playground/v1-refactor-modular-shell
pnpm --dir android run type-check
pnpm --dir android run test:v1-modular-shell
pnpm --dir android run test:terminal:frame-assembly
pnpm --dir android run test:redline:fast
pnpm --dir android exec vite build
pnpm run verify:ci
```
