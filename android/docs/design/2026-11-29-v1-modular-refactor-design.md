# zterm v1 模块化重构详细设计方案（Android 端先行）

- **状态**：Draft（待按阶段逐层实施验证，不代表目标运行态已交付）
- **目标分支**：`refactor/v1-modular-shell`（基于 `main` 基线，与同仓独立产品线 `v2/` 完全正交，专用于当前 v1 客户端的架构演进与标准化 Release）
- **交互原型参考**：`docs/design/zterm-v1-refactor-ui-prototype.html`

---

## 1. 重构背景与核心目标

### 1.1 现状痛点（基于 `android/src/` 审计）

1. **巨型页面耦合了多个业务域**：`android/src/pages/TerminalPage.tsx`（约 179 KB）同时混合了 TUI 终端舞台、远端窗口 WebRTC 串流（`RemoteWindowOverlay` + 输入劫持 `emitRemoteWindowInputEvents`）、底部常驻快捷栏（`TerminalQuickBar`，约 154 KB）、资源抽屉（`ResourceBottomSheet`）、连接状态条与 Android IME 键盘抬升逻辑。修改串流手势或快捷栏均会波及终端主渲染树。
2. **常驻 Chrome 侵占移动端可视空间**：竖屏/横屏下顶部连接栏（`TerminalHeader` / `StatusStrip`）与底部快捷栏长期占据宝贵高度，未做到“平时零占用、用完即走”。
3. **新增入口模块缺少统一插件骨架**：即将引入的 **监控模块（RCC / 路由器 / VPS 健康监控 WebUI）** 与 **TUI**、**串流** 是平级的三大顶层业务入口，若继续沿用 `App.tsx` 硬编码 `pageState.kind` 分支与巨型 Props 透传，会导致跨模块耦合继续膨胀。

### 1.2 核心设计原则

1. **三大入口模块物理隔离、零直接耦合**：`TUI`、`串流 (Streaming)`、`监控 (Monitoring)` 作为三个平级业务包，禁止彼此直接 `import` 任何私有实现或共享可变状态；模块切换与多窗同屏仅通过中层统一编排骨架完成。
2. **最大化复用 v1 已验证核心资产，严守后端与协议红线**：
   - `daemon` 侧（`daemon.mirror_store`、`daemon.buffer_publisher`、`daemon.remote_window_stream`）与 `@zterm/shared` wire 协议保持零改动，`daemon` 继续严守“无客户端状态机心智”不变量。
   - 客户端完整复用已打磨成熟的 `AndroidConnectionService`（原生连接/RTC/流控）、`SparseBuffer` + `FrameAssembly`、`TerminalView`、`ImeAnchorPlugin`、`RemoteWindowReceiverRuntime`、`packages/kernel` 与 `packages/ui-react`。
3. **三层架构（原子能力 → 事件编排 Operator → 统一四角 UI 壳）**：采用 **统一骨架（Skeleton）+ 算子（Operator）+ 声明式配置（Config）**，控制流与高频数据流物理分离。
4. **手机与平板竖/横屏统一设计语言**：全屏沉浸中央画布 + 四角悬浮胶囊入口 + 点击空白消失的瞬态浮窗/抽屉；平板在相同语言下自然扩展为多窗口分屏编排。

---

## 2. 总体三层架构设计

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ Layer 3: 统一 UI 呈现层 (Unified Four-Corner Shell) — 纯投影 + 意图派发     │
│  ┌──────────────────┐  ┌─────────────────────────┐  ┌───────────────────┐  │
│  │ CornerTrigger ×4 │  │ CenterStage (1~3 Panes) │  │ EphemeralOverlay  │  │
│  │ TL / TR / BL / BR│  │ Phone单窗 / Tablet多窗口 │  │ 抽屉/浮窗 点击空白消│  │
│  └────────┬─────────┘  └────────────▲────────────┘  └─────────▲─────────┘  │
└───────────┼─────────────────────────┼─────────────────────────┼────────────┘
            │ UiIntent                │ useSyncExternalStore    │ OverlayProjection
            ▼                         │ (Immutable Projection)  │
┌────────────────────────────────────────────────────────────────────────────┐
│ Layer 2: 中层编排层 (Skeleton + Event-Driven Operators + Module Config)    │
│  ┌──────────────────────────────────────────────────────────────────────┐  │
│  │ TypedEventBus (控制事件与生命周期通知；严禁承载高频终端行/视频帧载荷)   │  │
│  └──────┬───────────────────────┬────────────────────────┬──────────────┘  │
│         ▼                       ▼                        ▼                 │
│  ┌────────────────┐   ┌──────────────────┐   ┌──────────────────────────┐  │
│  │ WorkspaceOp    │   │ ShellOverlayOp   │   │ Module Operators (按配置)│  │
│  │ 焦点窗格/分屏网格│   │ 四角打开/空白关闭 │   │ • TuiModuleOperator      │  │
│  │ 横竖屏Profile  │   │ Back键拦截结算   │   │ • StreamModuleOperator   │  │
│  └────────────────┘   └──────────────────┘   │ • MonitorModuleOperator  │  │
│                                              └──────┬─────────┬─────────┘  │
└─────────────────────────────────────────────────────┼─────────┼────────────┘
                                                      │         │ Port / Capability
                                                      ▼         ▼
┌────────────────────────────────────────────────────────────────────────────┐
│ Layer 1: 底层原子能力层 (Atomic Capabilities) — 独立纯功能模块，无 UI 依赖  │
│  ┌────────────────────────┐ ┌──────────────────────┐ ┌──────────────────┐  │
│  │ TUI 原子能力族          │ │ 串流原子能力族        │ │ 监控原子能力族   │  │
│  │ • DaemonConnection/Mux │ │ • WebRtcReceiver     │ │ • HealthProbePort│  │
│  │ • FrameAssembly/Buffer │ │ • QualityController  │ │   (Mock -> Live) │  │
│  │ • RendererWindow       │ │ • DirectTouchMapper  │ │ • RccRouterVps   │  │
│  │ • ReliableInput / IME  │ │ • StreamCatalogClient│ │   SnapshotStore  │  │
│  │ • FileTransfer / Shot  │ │                      │ │ • WebUiBridge    │  │
│  └────────────────────────┘ └──────────────────────┘ └──────────────────┘  │
└────────────────────────────────────────────────────────────────────────────┘
```

### 2.1 控制面事件总线与高频数据面双轨隔离（关键性能约束）

为确保重构后不破坏 v1 终端的跟手延迟与串流 60fps 帧率，架构严格区分两条通道：

- **控制与编排通道（走 `TypedEventBus` + `Operator`）**：模块切换、分屏数量变更、焦点窗格切换、四角浮窗开关、会话选择、串流画质档位切换、监控节点筛选、错误/告警提示。
- **高频媒体与正文直通通道（Bypass EventBus，点对点只读 Store 订阅）**：
  - **TUI 正文渲染**：沿用 `daemon.buffer_publisher -> client.buffer_frame_assembly -> client.sparse_buffer -> SessionRenderBufferStore -> TerminalView` 唯一 `buffer-sync apply` 渲染门禁，绝不把终端行数据塞进全局 EventBus。
  - **WebRTC 视频帧渲染**：沿用 `RemoteWindowReceiverRuntime -> HTMLVideoElement / CompositeCanvas` 解码帧时钟直绘，不触发 React 顶层 Shell 重渲染。

---

## 3. 骨架化 + Operator + 声明式配置规范

### 3.1 统一核心接口定义（位于 `@zterm/shared` / `client.shell_skeleton`）

```ts
export type DomainModuleId = 'tui' | 'stream' | 'monitor';
export type CornerSlotId = 'tl' | 'tr' | 'bl' | 'br';
export type OverlayKind = 'popover' | 'drawer-left' | 'drawer-right' | 'sheet-bottom' | 'floating-bar';

/** 四角按钮的静态配置与动态徽标投影 */
export interface CornerSlotConfig<TContext = unknown> {
  readonly slot: CornerSlotId;
  readonly overlayKind: OverlayKind;
  /** 操作完成后是否默认自动收起浮窗（用完即走） */
  readonly autoDismissOnCommit: boolean;
  /** 根据当前焦点模块运行态投影角落胶囊文案与状态点 */
  readonly projectTrigger: (ctx: Readonly<TContext>) => {
    readonly label: string;
    readonly icon?: string;
    readonly statusTone?: 'neutral' | 'ok' | 'active' | 'warn' | 'danger';
    readonly badgeCount?: number;
    readonly visible: boolean;
  };
}

/** 业务模块向统一骨架注册的声明式配置清单 */
export interface ShellModuleConfig<TState = unknown, TIntent = unknown, TProjection = unknown> {
  readonly moduleId: DomainModuleId;
  readonly displayName: string;
  readonly requiredCapabilities: readonly string[];
  readonly corners: Readonly<Record<CornerSlotId, CornerSlotConfig<TProjection>>>;
  readonly createOperator: (deps: OperatorRuntimeContext) => ModuleOperator<TState, TIntent, TProjection>;
  readonly StageComponent: React.ComponentType<{
    readonly windowId: string;
    readonly focused: boolean;
    readonly projection: Readonly<TProjection>;
    readonly dispatch: (intent: TIntent) => void;
  }>;
  readonly CornerPanelComponent: React.ComponentType<{
    readonly corner: CornerSlotId;
    readonly windowId: string;
    readonly projection: Readonly<TProjection>;
    readonly dispatch: (intent: TIntent) => void;
    readonly requestDismiss: () => void;
  }>;
}

/** 标准事件驱动 Operator 契约 */
export interface ModuleOperator<TState, TIntent, TProjection> {
  readonly operatorId: string;
  start(): void | Promise<void>;
  handleIntent(windowId: string, intent: TIntent): void | Promise<void>;
  getProjection(windowId: string): Readonly<TProjection>;
  subscribe(listener: () => void): () => void;
  dispose(reason: string): void | Promise<void>;
}
```

### 3.2 三大独立模块的四角配置映射表

手机与平板共享同一套四角心智模型；当平板处于多窗口模式时，点击任意窗格即切换 `focusedWindowId`，**四个角按钮的文案、状态点与弹出的抽屉内容立即无缝绑定到当前焦点窗格所属模块**：

| 角落位置 | 核心交互职责 | `TUI` 模块配置 | `串流 (Stream)` 模块配置 | `监控 (Monitor)` 模块配置 |
| :--- | :--- | :--- | :--- | :--- |
| **左上 `TL`** | **模块切换 & 多窗口编排**<br>（框架级统一入口 + 模块状态灯） | 显示 `● TUI`；点击弹出模块切换器（TUI/串流/监控）、连接中心/设置入口，以及平板 `1 / 2 / 3 窗` 布局切换。 | 显示 `● 串流`（蓝灯）；同左，支持将当前窗格切换为其他模块或新建并排 TUI 窗格。 | 显示 `● 监控`（绿/黄/红健康灯）；同左，支持在平板分屏中常驻一格监控面板。 |
| **右上 `TR`** | **上下文与目标目录抽屉**<br>（选谁呈现到中央画布） | **会话/主机抽屉**：整合现有 `ConnectionsPage` 服务器行 + `TerminalSessionDrawer` + `TmuxSessionPicker`，选定后自动关闭抽屉。 | **远端窗口 Picker & 画质**：枚举 macOS App / iTerm2 pane 目标，切换 `Smooth / Quality` 档位。 | **节点拓扑选择器**：过滤全部节点 / `RCC 网关` / `OpenWrt 路由器` / `VPS 集群` 视图。 |
| **左下 `BL`** | **辅助工具与动作面板**<br>（低频/增强能力，点完即收） | **终端工具箱**：高频快捷键簇（`ESC/TAB/Ctrl+C/方向`）、Snippet 注入、文件传输（`FileBrowser`）、远程截图、定时发送、复制模式。 | **串流触控与辅助**：`Direct Touch 1x` / `缩放平移锁定` 切换、远端窗口自适应 Resize、剪贴板同步、窗口截图。 | **监控诊断工具箱**：一键全链路 Ping/MTR 探测、导出健康诊断 JSON 快照、告警静默（Mute）。 |
| **右下 `BR`** | **主输入 / 主控触发器**<br>（拇指黄金热区） | **键盘与草稿入口**：轻触直接唤起/收起 Android 原生 `ImeAnchor` 软键盘；上滑/展开可呼出多行命令草稿输入条，发送即收起。 | **远端键鼠透传**：唤起软键盘向远端焦点窗口发送键鼠事件、快捷组合键（`⌘V` / `⌘C` / `⌘Tab`）或一键停止串流。 | **巡检刷新控制**：立即触发实时采样刷新、切换自动轮询间隔（`5s / 15s / 60s`）或打开嵌入式 WebUI 原生控制台。 |

### 3.3 “用完即走、点击空白消失”的状态机不变量

`ShellOverlayOperator` 统一管理所有四角激活态，任何业务模块不得私自挂载全局 Modal：

1. **常态零占用**：`activeCorner === null` 时，不渲染任何顶栏、底栏或侧栏 DOM 容器，中央 `CenterStage` 占满 `100%` 安全区视口，四角仅保留半透明轻量胶囊按钮（空闲 3 秒后可降低透明度至 `0.65`，触碰恢复 `1.0`）。
2. **互斥单浮层**：同一时刻最多激活一个角的 `EphemeralOverlay`；点击另一角直接原子切换对应浮层。
3. **三路确定性消隐**：
   - 点击浮层外的透明/微暗空白遮罩（`Backdrop`）→ 立即关闭浮层，事件不穿透误触底层终端或串流画面；
   - 按下 Android 系统物理/手势 `Back` 键 → 优先关闭当前展开的角落浮层（复用 `CapacitorApp.addListener('backButton')` 单一栈路由）；
   - 在 `autoDismissOnCommit: true` 的面板中完成选择（如切换 tmux 会话、注入快捷命令、切换串流窗口）→ 动作派发后立即自动收起浮层。

---

## 4. 手机与平板竖屏 / 横屏响应式布局设计

扩展现有 `@zterm/shared/src/react/pane-profile.ts` 为统一的 `ShellViewportProfile` 解析器（组件内部禁止散落 `window.innerWidth` 硬编码）：

| 设备与朝向 Profile | 判定基准（短边 & 宽高比） | 中央舞台窗口能力 | 四角面板呈现形态 |
| :--- | :--- | :--- | :--- |
| `phone-portrait`<br>（手机竖屏） | 短边 `< 600px`，`height >= width` | 单窗口全屏（`1×1`） | `TL/TR` 顶部悬浮卡片；`BL/BR` 底部紧凑抽屉（`max-height: 55dvh`），自动避让底部手势条与软键盘 `keyboardLiftPx`。 |
| `phone-landscape`<br>（手机横屏） | 短边 `< 600px`，`width > height` | 单窗口全屏（可选开启紧凑双列预览） | 面板采用靠角侧滑紧凑浮窗（宽度 `min(320px, 48vw)`），不遮挡横屏中央核心视野。 |
| `tablet-portrait`<br>（平板/折叠展开竖屏） | 短边 `>= 600px`，`height > width` | 支持 `1×1` 单窗 或 `1×2` **上下双窗分屏**（例如上方监控/串流、下方 TUI） | 角落锚定气球浮窗（Anchored Popover，`width: 340px`），点击空白即收。 |
| `tablet-landscape`<br>（平板横屏） | 短边 `>= 600px`，`width >= height` | 支持 `1×1` 单窗、`2×1` **左右双窗**、或 `1+2` **三窗同屏**（例如左侧主 TUI，右上串流，右下监控） | 角落锚定气球浮窗（Anchored Popover，`width: 360px`），支持拖拽分隔条调整窗格比例。 |

### 多窗口焦点与生命周期规则

- 每个窗格实例为 `{ windowId, moduleId, targetBinding }`，由 `WorkspaceOperator` 唯一持有。
- 平板同屏展示不同模块（如窗格 1 为 `TUI`，窗格 2 为 `串流`，窗格 3 为 `监控`）时，各模块通过各自的 `ModuleOperator` 独立订阅各自数据源，**彼此无任何代码引用或状态依赖**。
- 当某窗格从可见分屏切回隐藏或销毁时，`WorkspaceOperator` 通过 `EventBus` 发送 `workspace.window.visibility_changed`，对应 `TUI` 自动更新 `liveSessionIds`（复用现有 `body-subscription` 节流机制），`串流` 自动暂停或释放对应 receiver，避免后台耗电与带宽风暴。

---

## 5. 现有 v1 代码资产映射与拆解对照表

本次重构**不推倒重写底层核心链路**，而是对现有模块做清晰的“下沉复用 + 页面壳替换”：

| 现有 v1 模块 / 文件 (`android/src/...`) | 重构策略 | 目标归属层级与新模块 ID |
| :--- | :--- | :--- |
| `client.connection_service` (`AndroidConnectionService.java` + TS bridge) | **100% 原样保留复用** | Layer 1 原子能力（物理连接/RTC/流控共享底座） |
| `client.daemon_connection` & `client.terminal_channel_mux` | **100% 原样保留复用** | Layer 1 — TUI 原子能力 |
| `client.buffer_frame_assembly` / `client.sparse_buffer` / `client.buffer_store` | **100% 原样保留复用** | Layer 1 — TUI 原子能力 |
| `client.renderer_window` & `client.dom_renderer` (`TerminalView.tsx`) | **100% 原样保留复用** | Layer 1/3 — TUI 纯画布渲染核心 |
| `client.reliable_input` & `client.input_normalizer` & `ImeAnchorPlugin` | **保留核心，解耦远程窗口分流** | Layer 1 — 原生输入通道底座（由当前焦点模块 Operator 订阅，不再在 `TerminalPage` 里用 `if (remoteWindowContext)` 硬编码拦截） |
| `client.file_browser` (`FileTransferSheet` / `file-transfer-session-runtime`) | **保留运行态，UI 挂入 TUI `BL` 工具抽屉** | Layer 1 — TUI 原子能力 + TUI `BL` 瞬态面板 |
| `client.remote_window_overlay` (`remote-window-receiver-runtime` / `quality` / `touch-action`) | **剥离出 `TerminalPage`**，升级为独立顶层入口 | Layer 1 串流原子能力 + Layer 2 `client.domain_stream` |
| `ConnectionsPage.tsx` + `TerminalSessionDrawer` + `TmuxSessionPickerSheet` | **收敛整合为 TUI `TR` 上下文抽屉与 `TL` 连接管理浮层** | Layer 3 — `client.domain_tui` 上下文面板 |
| `TerminalPage.tsx` (179KB) + `TerminalQuickBar.tsx` (154KB) + `TerminalHeader.tsx` | **分阶段退役（先双轨开关并存，验收通过后物理移除）** | 拆解为精简的 `UnifiedShell`（`< 300 行`）+ `TuiStage` + `TuiCornerPanels` |
| `packages/kernel` + `packages/ui-contract` + `packages/ui-react` | **直接启用作为骨架底座** | Layer 2 — `client.shell_skeleton`（承载 Operator 生命周期与 Projection 订阅） |
| 新增 `src/modules/monitor/*` | **全新模块（Phase 1-3 Mock 驱动，Phase 4 实装）** | Layer 1 `client.monitor_probe` + Layer 2/3 `client.domain_monitor` |

---

## 6. 监控模块（RCC / 路由器 / VPS WebUI）专项设计

为保证监控模块从第一天起具备清晰边界并支持“先 Mock 占位、后平滑实装”：

1. **底层探针端口契约（`MonitorProbePort`）**：
   - 定义标准健康快照模型 `InfraHealthSnapshot`：
     - `rccNodes[]`：Relay/RCC 控制面在线率、活跃隧道数、端到端握手 RTT、证书/鉴权状态；
     - `routers[]`：OpenWrt/主路由 CPU、内存、温度、WAN 上下行实时吞吐、WireGuard/Tailscale 接口状态；
     - `vpsNodes[]`：各地域 VPS 负载（Load 1/5/15）、内存水位、磁盘占用、公网丢包率与 TCP/UDP 探针延迟；
     - `alerts[]`：分级事件流（`info | warning | critical`）与时间戳。
   - 同时支持两种渲染载体：
     - **原生轻量监控卡片网格**（基于快照数据流直接渲染，秒开、适配手机小屏与平板分屏小窗）；
     - **受控 WebUI 容器视图**（当节点提供完整自托管监控面板 URL 或通过 daemon HTTP 反向代理暴露 RCC/Grafana/LuCI 面板时，在监控模块 `CenterStage` 内安全沙箱加载）。
2. **Mock 先行机制**：
   - Phase 1–3 注入 `MockMonitorProbeAdapter`，内置可交互模拟数据（支持在 `BL` 诊断面板中手动触发模拟高负载告警、模拟断连恢复、Ping 测速动画），使 UI 布局、四角抽屉、平板三窗同屏和告警状态灯在无后端依赖下 100% 可见、可测。
   - Phase 4 仅需在 `CompositionRoot` 中将 `monitor:probe-port` 绑定切换为 `LiveWebUiMonitorProbeAdapter`，上层 `MonitorModuleOperator` 与 UI 组件零改动。

---

## 7. 模块注册表与门禁合规设计（Governance & Gates）

按照 `android/docs/dev-workflow.md` 强制门禁，任何新模块落地前先更新 `docs/resource-registry.json`、`docs/module-registry.json` 与 `docs/edge-registry.json`：

- **新增模块 ID 规划**：
  - `client.shell_skeleton`：拥有四角统一外壳、空白遮罩状态机、多窗网格编排与 `TypedEventBus`；**严禁**出现在任何底层原子模块的 `import` 列表中。
  - `client.domain_tui`：只允许消费 `client.shell_skeleton` 契约与 TUI 原子能力模块；**禁止** import `client.domain_stream` 或 `client.domain_monitor`。
  - `client.domain_stream`：只允许消费 `client.shell_skeleton` 契约与串流原子能力模块；**禁止** import `client.domain_tui`（包括 `mirror_store` / `sparse_buffer`）或 `client.domain_monitor`。
  - `client.domain_monitor`：只允许消费 `client.shell_skeleton` 契约与 `client.monitor_probe`；**禁止** import 任何 TUI 或串流模块。
- **静态跨模块零耦合机器门禁**：
  - 在 `src/lib/module-import-graph-truth.test.ts` 与新增的 `src/lib/domain-zero-coupling-truth.test.ts` 中锁定：`tui`、`stream`、`monitor` 三个目录之间任何直接或间接源码 `import` 立即触发 `test:feature-registry` 和 CI 红灯阻断。
