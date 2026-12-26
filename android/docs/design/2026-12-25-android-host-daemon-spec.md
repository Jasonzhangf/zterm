# Android 被控端与 Android Daemon 设计规范（Spec）

> 文档状态：**目标设计规范（Target Specification）**，非当前已实现能力。
> 当前实现与目标架构分离真源见 [2026-09-05-runtime-memory-truth.md](../decisions/2026-09-05-runtime-memory-truth.md)。
> 创建日期：2026-12-25。

---

## 1. 文档定位与基线真源

### 1.1 Current Baseline（当前已实现基线）

以下资产经仓库源码核查确认已存在，本规范在此基础上做最小必要增量扩展，不另造第二套 Daemon 或协议：

- Android 客户端（`android/`，`com.zterm.android`）：
  - 基于 Capacitor 封装，Gradle 配置为 `minSdkVersion = 24`、`compileSdkVersion = 36`、`targetSdkVersion = 36`（见 [variables.gradle](../../native/android/variables.gradle)）。
  - 已内置原生 WebRTC SDK：`io.github.webrtc-sdk:android:150.7871.01` 与 `com.squareup.okhttp3:okhttp:4.12.0`（见 [build.gradle](../../native/android/app/build.gradle)）。
  - 已具备 `arm64-v8a` Rust JNI 动态库打包链：`android/native/android/app/src/main/jniLibs/arm64-v8a/libzterm_dagpipe.so`。
  - 已存在前台服务 `AndroidConnectionService`（`specialUse`）与 `VirtualMicForegroundService`（`microphone`），见 [AndroidManifest.xml](../../native/android/app/src/main/AndroidManifest.xml)。
  - 控制端已具备远程窗口解锁卡片 `RemoteWindowHostUnlockCard.tsx` 及 `requestHostUnlock` 接口。
- Rust Daemon 核心（`packages/daemon-lite/`，`zterm-daemon-lite` v0.1.6）：
  - 基于 `axum`、`str0m`、`portable-pty`、`tokio-tungstenite`、`table_engine`、`pipeline_runtime`。
  - 已实现 Relay 目录注册与信令（[relay.rs](../../../packages/daemon-lite/src/skeleton/relay.rs)）、mux 帧路由（[ws.rs](../../../packages/daemon-lite/src/skeleton/ws.rs)）、PTY 会话（[pty.rs](../../../packages/daemon-lite/src/operators/pty.rs)）、File Hub（`file_hub.rs`）、Clipboard Hub（`clipboard_hub.rs`）、Delivery Outbox（`delivery.rs`）。
  - 已实现媒体 IPC 桥接 [media_bridge.rs](../../../packages/daemon-lite/src/operators/media_bridge.rs)，覆盖 `remote-window-*`、`remote-clipboard-*`、`virtual-mic-*`、`remote-audio-*`、`remote-window-host-privacy-*` 及 `remote-cu-*`（Computer Use）消息。
  - 已实现远程解锁协议路由 [windows_unlock_policy.rs](../../../packages/daemon-lite/src/operators/windows_unlock_policy.rs) 与 [windows_unlock.rs](../../../packages/daemon-lite/src/operators/windows_unlock.rs)。
- 共享协议真源：
  - `packages/shared/src/connection/relay-directory.ts`、`remote-window-protocol.ts`、`protocol.ts`、`mux-framing.ts`。
  - `rust/crates/zterm-protocol/src/lib.rs`。
  - `android/docs/decisions/chips-truth-index.md`（纯策略芯片索引）。

### 1.2 Target Design（本规范目标态，尚未实现）

本规范定义如何将现有 `com.zterm.android` 扩展为同时具备“主控端 + Android 被控端（Android Host / Android Daemon）”能力的统一 App，复用 `zterm-daemon-lite` 协议与核心能力，按三档权限模型支持 Non-Root 标准档、Shizuku/无线 ADB 增强档与 Root 完整档（含锁屏抓屏、远程解锁、可选 Magisk/KernelSU 模块）。

### 1.3 已收敛决策摘要（Q1–Q11）

| 编号 | 决策主题 | 已确认决策 |
| --- | --- | --- |
| Q1 | 术语与产物形态 | 内置到现有 `com.zterm.android` App，提供可开关的“本机被控 / Android Daemon 模式”，复用 Relay 登录、OTA 与现有 WebRTC SDK；Root 能力以可选提权/模块承载 |
| Q2 | 被控端能力范围 | 全覆盖：实时屏幕推流（WebRTC）、触控/导航键/文字输入、远程唤醒与解锁、Relay 注册/多路径直连/File Hub/剪贴板、远程 Shell、Agent Computer Use（`remote-cu-*`）、远端音频回传 |
| Q3 | 权限分级模型 | 三档渐进：Tier 0 Non-Root 标准档（`MediaProjection` + `AccessibilityService`）、Tier 1 Non-Root 增强档（Shizuku / 无线 ADB 启动 `app_process`）、Tier 2 Root 完整档（`su` / Magisk-KernelSU） |
| Q4 | Daemon 运行架构 | 交叉编译 Rust `zterm-daemon-lite` 为 `libzterm_daemon_lite.so` 打入 APK `jniLibs/arm64-v8a/`；Android 原生侧仅实现 `AndroidMediaHost` 通过现有 `media_bridge` 本地 IPC 对接，协议 100% 复用 |
| Q5 | 远程解锁安全模型 | 扩展现有 `remote-window-unlock-*` 支持 `pin` / `password` / `pattern` / `swipe`；默认按次输入不落盘，显式开启“记住凭据”时使用 Android Keystore 加密存储，强制连续失败熔断；Root 档支持熄屏唤醒与锁屏画面直出 |
| Q6 | Root 接入与常驻 | 双轨支持：默认 App 内请求 `su` 即时拉起 Root Worker（随 App OTA 升级）；设置页可选导出 Magisk / KernelSU 模块包以实现开机自启与后台强保活 |
| Q7 | 控制端交互体验 | 复用现有 `RemoteWindowOverlay`，按宿主 `platform=android` 自动适配竖横屏、手机快捷条（返回/主页/多任务/电源锁屏/音量/通知栏/解锁卡片）、拖拽滑动、虚拟双指缩放，并在 ADB/Root 档支持本地熄屏防窥远控 |
| Q8 | 系统版本基线 | Android 10+（API 29+）为被控端正式支持基线；API 24–28 仅作为主控端并显式提示；内置国产 ROM 后台保活与权限自检清单 |
| Q9 | 授权与多端仲裁 | 同账号默认允许无人值守直连（可切换为每次本机确认）；多控制端共享编码器只读观看，输入控制权走单写者租约（`Lease & Fencing Token`，支持 `takeover`）；本机物理触控/通知栏急停可随时中断远控 |
| Q10 | Shell 与文件边界 | Non-Root 默认提供沙箱 `/system/bin/sh`（可选桥接 Termux），File Hub 覆盖共享存储；Root 档提供完整 `su` Shell（可选挂载 busybox/tmux）与受设置开关门控的全路径文件访问 |
| Q11 | 里程碑与交付 | 分 4 阶段渐进里程碑（M1 -> M2 -> M3 -> M4），本文档作为正式设计 Spec 落库 |

---

## 2. 总体架构与三档权限能力模型

### 2.1 架构边界与 Ubiquitous Language

本规范严格遵守仓库六条架构红线：

- `Control Plane / Data Plane Separation`（控制面与数据面分离）：Relay 目录注册、ICE 候选、心跳、租约与解锁策略走控制面；屏幕视频帧、触控流、音频与文件块走数据面。控制面重连不得断开健康的数据面连接。
- `Stream Multiplexing & HoL-Blocking Isolation`（流多路复用与队头阻塞隔离）：`mux-hello` 之后物理传输仅允许 `TerminalMuxServerFrame` / `TerminalMuxClientFrame`；目标控制事实走 `mux-target-message`，业务通道走 `mux-channel-message` / `mux-channel-binary`。
- `Single-Writer Authority & CQRS Projection`（单写者权威真源与读投影分离）：`zterm-daemon-lite` 只维护物理传输、媒体桥接、PTY/文件与解锁状态机真源，不持有客户端 UI 状态（如 `active tab` / `viewport`）。
- `Single PDP / PEP Separation`（策略决策点与策略执行点分离）：权限档位判定、解锁尝试熔断、输入租约仲裁、Shell/文件路径准入全部收编为声明式静态表 + 纯 Rust 策略芯片；Android Java/Kotlin Service、AccessibilityService、Worker 均仅作哑 PEP。
- `Lease & Fencing Token`（租约与栅栏令牌）与 `Monotonic Clock & Causal Ordering`（单调时钟租约与因果排序）：输入控制权与解锁失败冷却基于本地单调时钟与递增栅栏令牌。
- `Backpressure & Credit-Based Flow Control`（背压与基于信用的有界流控）：多观看者共享同一 `MediaCodec` 硬件编码器池，按订阅者独立 pacing。

### 2.2 架构拓扑图

```mermaid
flowchart TD
    CTRL["Remote Controllers (Mac / Win / Android / Harmony / CLI)"]
    ROUTE["ICE & Multi-Path NAT Traversal (LAN -> UDP direct -> rtc-direct -> Tailscale -> rtc-relay)"]
    DAEMON["AndroidDaemonHostService -> libzterm_daemon_lite.so (arm64-v8a W^X nativeLibraryDir)"]
    IPC["Local Loopback WebSocket IPC (media_bridge.rs contract)"]
    MEDIA["AndroidMediaHost (Java/Kotlin + io.github.webrtc-sdk:android MediaCodec)"]
    POLICY["Pure Rust Policy Chips (Tier / Unlock / Lease / Shell-FS)"]
    T0["Tier 0 PEP: Standard (MediaProjection + AudioPlaybackCapture + AccessibilityService)"]
    T1["Tier 1 PEP: Shizuku / Wireless ADB app_process (UID 2000 shell)"]
    T2["Tier 2 PEP: Root Worker (in-App su OR Magisk / KernelSU module)"]
    CORE["Daemon Operators (pty.rs / file_hub.rs / clipboard_hub.rs / delivery.rs / host_unlock)"]

    CTRL --> ROUTE
    ROUTE --> DAEMON
    DAEMON --> CORE
    DAEMON --> POLICY
    DAEMON --> IPC
    IPC --> MEDIA
    MEDIA --> T0
    MEDIA --> T1
    MEDIA --> T2
    CORE --> T0
    CORE --> T2
```

> 备注：Android 10+（API 29+）对可写应用数据目录强制 W^X 执行限制，因此 Rust `zterm-daemon-lite` 必须以共享库命名 `libzterm_daemon_lite.so` 打包进 `jniLibs/arm64-v8a/`，从只读 `applicationInfo.nativeLibraryDir` 拉起（与现有 `libzterm_dagpipe.so` 一致）。

### 2.3 三档权限执行适配器（哑 PEP）

1. **Tier 0 — Non-Root 标准档（`standard`）**
   - 采集：`MediaProjection` + `VirtualDisplay` -> `MediaCodec` 硬件编码（H.264/H.265/VP8 按协商选择）。
   - 音频：`AudioPlaybackCapture`（API 29+，受目标 App `allowAudioPlaybackCapture` 策略约束）与可选麦克风回传。
   - 输入与 CU：`AccessibilityService`（`dispatchGesture`、`performGlobalAction`、`getRootInActiveWindow`）。
   - Shell / 文件：App 沙箱 `/system/bin/sh`（可选桥接 Termux）；File Hub 走 `MANAGE_EXTERNAL_STORAGE` 共享存储。
   - 明确 OS 限制：Android 14+ 每次启动 `MediaProjection` 需本机弹窗确认（可配合前台服务保活会话）；`FLAG_SECURE` 受保护页面输出黑屏；系统锁屏界面受无障碍屏蔽，无法可靠截图或自动解锁。

2. **Tier 1 — Non-Root 增强档（`shizuku-adb`）**
   - 启动：通过 Shizuku 授权或无线调试 ADB 拉起 `app_process` 独立 Worker（UID 2000 `shell`）。
   - 采集：`SurfaceControl` / `DisplayManager` 静默抓屏（无录屏弹窗）。
   - 输入与防窥：`InputManager.injectInputEvent` 注入触控/多指/按键/文本；`SurfaceControl.setDisplayPowerMode` 支持本地熄屏防窥远控（屏幕背光关闭但采集继续）。
   - CU 与 Shell：`uiautomator` / 窗口节点树导出；更完整的 `shell` 环境（仍受 UID 2000 权限边界限制）。
   - 明确限制：手机重启后 UID 2000 Worker 失效，需重新激活 Shizuku 或无线 ADB；部分受保护系统界面或 Keyguard 在部分 ROM 上仍可能屏蔽 `shell` 注入。

3. **Tier 2 — Root 完整档（`root`）**
   - 双轨启动：
     - **即时轨（默认）**：App 内通过 `su` 拉起 Root Worker，零刷机门槛，随 App OTA 同步升级。
     - **常驻轨（可选）**：设置页导出 Magisk / KernelSU 模块包（`/data/adb/modules/zterm-android-daemon`），利用 `service.sh` 实现开机自启与守护进程强保活。
   - 能力：绕过录屏弹窗、锁屏及部分 `FLAG_SECURE` 画面限制，支持 `uinput` / `InputManager` 硬件级触控与键盘注入、熄屏唤醒 + 锁屏画面直出、完整远程解锁、熄屏防窥、完整 `su` Shell（可选挂 busybox/tmux）及受设置页显式开关门控的全路径 File Hub。

### 2.4 三档能力对比矩阵

| 能力项 | Tier 0（`standard`） | Tier 1（`shizuku-adb`） | Tier 2（`root`） |
| --- | --- | --- | --- |
| 屏幕采集方式 | `MediaProjection` | `SurfaceControl` / `DisplayManager` | `SurfaceControl` / Root Framebuffer |
| 首次/会话录屏弹窗 | 有（Android 14+ 按会话确认） | 无 | 无 |
| `FLAG_SECURE` 画面 | 黑屏（系统拦截） | 视 ROM/API 而定（多为黑屏） | 支持（受控于内核/SurfaceFlinger） |
| 锁屏画面直出 | 不支持 | 受 ROM 限制 | 支持 |
| 远程唤醒与解锁 | 仅唤醒 + 有限滑动（无障碍） | 唤醒 + `input`（受 ROM 限制） | 完整支持（PIN/密码/图案/滑动） |
| 触控 / 导航 / 多指缩放 | `AccessibilityService` | `InputManager`（低延迟） | `uinput` / `InputManager`（硬件级） |
| 本地熄屏防窥远控 | 不支持 | 支持（`setDisplayPowerMode`） | 支持（`setDisplayPowerMode`） |
| 音频回传 | `AudioPlaybackCapture`（API 29+） | `AudioPlaybackCapture` + 系统回采扩展 | 系统内录全支持（视 ROM） |
| 远程 Shell | 沙箱 `/system/bin/sh`（可选 Termux） | UID 2000 `shell` | 完整 `su` Shell（可选 busybox/tmux） |
| File Hub 范围 | 共享存储（`MANAGE_EXTERNAL_STORAGE`） | 共享存储 + `shell` 可达路径 | 共享存储（默认）；全路径需显式开关 |
| Computer Use（`remote-cu-*`） | 无障碍节点树 + 截屏 | `uiautomator` 节点树 + 静默截屏 | 完整节点树 + 锁屏/全场景截屏 |
| 重启后自动恢复 | 需保活+重授权 `MediaProjection` | 需重连 Shizuku / 无线 ADB | Magisk/KernelSU 模块支持开机常驻 |

---

## 3. 协议扩展与向后兼容契约

遵循 `Protocol Schema Evolution & Capability Negotiation`（异构版本共存与能力协商）：所有变更仅以向后兼容的可选字段与新增枚举值冻结在 `packages/shared/src/connection/` 与 `rust/crates/zterm-protocol/src/lib.rs`，不得破坏 macOS / Windows 既有通信。

### 3.1 Relay 目录通告（`RelayDirectoryDevice`）

- `platform` 固定为 `"android"`。
- 在 `daemon.apps` 注册能力条目（例如 `appId: "zterm-android-host"`），通过 `capabilities` 与 `metadata` 显式通告：
  - `hostTier`: `"standard" | "shizuku-adb" | "root"`
  - `apiLevel`: Android SDK 版本号
  - `unlockSupported`: boolean
  - `privacyScreenOffSupported`: boolean
  - `rootModuleInstalled`: boolean
  - `shellBackends`: `string[]`（如 `["sh", "termux", "su", "tmux"]`）
  - `fullFsEnabled`: boolean

控制端根据该能力快照渲染界面按钮，缺能力时 `Fail-Closed` 禁用并给出原因，绝不猜测或伪造可用状态。

### 3.2 视频目标清单（`RemoteWindowStreamTargetManifest`）

- 扩展 `videoTarget.kind`：新增 `'android-display'`。
- 扩展 `capture.source`：新增 `'AndroidMediaProjection' | 'AndroidSurfaceControl'`。
- 扩展 `capture.coordinateSpace`：新增 `'android-display-px'`。
- 新增可选字段：
  - `displayRotationDeg?: 0 | 90 | 180 | 270`（控制端用于实时对齐竖横屏画布比例与输入归一化坐标）。
  - `secureSurfaceBlocked?: boolean`（当前帧被 `FLAG_SECURE` 拦截时如实上报，避免误判为编码卡死）。

### 3.3 输入事件（`RemoteWindowInputEvent`）

- 复用现有 `Pointer`、`Click`、`Scroll`、`Key` 事件；严格保留 `pointerId` 字段，以支撑真实多指触控与虚拟双指缩放手势。
- `normalizedX` / `normalizedY` 基于当前可见 `<video>`/`<canvas>` 内容矩形归一化，由 Android 宿主结合实时 `displayRotationDeg` 与物理分辨率还原屏幕坐标（遵循三层触控/IME 解耦规范）。
- 新增枚举变体 `AndroidAction`：
  - `action`: `'back' | 'home' | 'recents' | 'notifications' | 'quick-settings' | 'power' | 'lock' | 'volume-up' | 'volume-down' | 'rotate'`。

### 3.4 远程解锁协议（`remote-window-unlock-*`）

将现有 `packages/daemon-lite/src/operators/windows_unlock_policy.rs` 泛化为 `host_unlock_policy.rs`，保留全部现有字段以兼容 Windows 解锁流程，并向后兼容地扩展以下可选字段：

- `RemoteWindowUnlockStatusResponsePayload` 新增：
  - `lockState?: 'unlocked' | 'locked-afu' | 'locked-bfu' | 'screen-off'`
  - `unlockMethodsSupported?: Array<'pin' | 'password' | 'pattern' | 'swipe'>`
  - `consecutiveFailures?: number`
  - `maxAttemptsBeforeCircuitBreak?: number`
  - `cooldownUntilMs?: number`
  - `circuitBroken?: boolean`
- `RemoteWindowUnlockRequestPayload` 新增：
  - `unlockMethod?: 'pin' | 'password' | 'pattern' | 'swipe'`
  - `patternPath?: number[]`（九宫格节点序列，如 `[0, 1, 2, 5, 8]`，仅在 `unlockMethod === 'pattern'` 时有效）
  - `wakeScreenOnly?: boolean`

### 3.5 熄屏防窥、音频与 Computer Use

- **熄屏防窥**：直接复用现有 `remote-window-host-privacy-set` 与 `remote-window-host-privacy-state`。Tier 1 / Tier 2 下切换主屏背光/电源模式并保持编码流存活；Tier 0 返回明确不支持错误码。
- **音频回传**：复用 `remote-audio-start` / `remote-audio-stop` / `remote-audio-state` 控制面信令，通过 WebRTC RTP `audio/opus` 音轨（48 kHz 立体声）传输下行音频，上行虚拟麦克风复用 `virtual-mic-*` 与 `zterm-audio` DataChannel（`ZVM1`）。
- **Agent Computer Use**：复用 `remote-cu-*` 全套消息：
  - `remote-cu-screenshot-request` -> 当前档位抓屏帧（如实携带 `secureSurfaceBlocked`）。
  - `remote-cu-tree-request` -> Accessibility 节点树或 `uiautomator` JSON 树。
  - `remote-cu-act-request` -> 统一经 `InputControlLease` 仲裁后下发执行，与人类控制端共享单写者栅栏令牌。

---

## 4. 远程解锁安全模型与 BFU/AFU 边界

### 4.1 BFU 与 AFU 状态语义

Android 文件级加密（FBE）下锁屏状态分为两类，协议与 UI 必须如实区分：

- **AFU（After First Unlock）**：开机后用户至少解锁过一次，Keystore 密钥可用，App 数据目录可读写。常规远程解锁与可选“记住凭据”均工作在此状态。
- **BFU（Before First Unlock / Direct Boot）**：设备刚重启尚未首次解锁，加密用户分区（CE）不可访问，常规 App 进程与普通 Keystore 凭据未就绪。此状态下仅在安装 Magisk / KernelSU 模块且明确处于 DE（Device Encrypted）可启动范围时才可能通告设备在线；UI 必须标明 `locked-bfu`，且不自动读取未解密的 CE 凭据。

### 4.2 凭据存储与脱敏红线

- **默认零落盘**：远程解锁请求默认按次从控制端传入内存，提交执行后立即清零，不写入任何文件、日志或调试快照。
- **可选记住凭据**：仅当用户显式开启“记住凭据 / 允许自动解锁”时，使用硬件级 `AndroidKeyStore` AES-GCM 密钥加密保存，绑定当前账号的 Daemon 设备身份。
- **远程可清除**：支持通过 `clearSaved: true` 立即销毁本机已保存凭据与对应 Keystore 别名。
- **日志禁泄密**：PIN、密码、图案序列严禁出现在 `logcat`、Daemon audit、crash 报告或证据文件中。

### 4.3 连续失败熔断（`Supervision Tree & Restart Intensity`）

为彻底避免远程误操作或暴力尝试触发 Android 系统级锁定或抹除数据，强制在纯策略表 `host_unlock_policy` 中实施熔断：

- 持久化失败计数器 `consecutiveFailures`（写入原子状态文件）并配合本地单调时钟记录冷却时间 `cooldownUntilMs`。
- 默认阈值：`maxAttemptsBeforeCircuitBreak = 3`（允许用户配置更严格值，如 1 或 2）。
- 达到阈值后进入 `circuitBroken = true` 熔断态：拒绝一切后续远程解锁请求，必须由本机物理成功解锁后自动清零恢复。
- 解锁结果须以系统 `KeyguardManager.isKeyguardLocked()` 实际读回值为唯一真源，严禁盲猜成功。

### 4.4 各档位解锁行为边界

- **Tier 0**：尝试唤醒屏幕与有限滑动（若 ROM 允许无障碍操作）；面对系统受保护 PIN/密码/图案键盘，返回诚实的 `unsupported / keyguard_blocked` 状态。
- **Tier 1**：通过 UID 2000 `shell` 唤醒并调用 `input keyevent` / `input text` / `input swipe`；若 ROM 拦截非特权输入至锁屏层，同样返回明确受限原因。
- **Tier 2**：Root Worker 唤醒屏幕、直出锁屏画面，并通过 `uinput` / `InputManager` 执行 PIN、密码、九宫格图案滑动或普通上滑解锁，回读 Keyguard 状态确认解锁闭环。

---

## 5. 授权、多控制端共享与人机冲突仲裁

### 5.1 接入授权策略

- 默认策略：**同账号无人值守直连**（复用现有账号级 Relay 鉴权 token 体系与 daemon `authToken` 域隔离红线，Relay `signalToken` 永不与 daemon `authToken` 混用）。
- 设置页提供显式开关：**“每次远程接入需本机确认”**。开启后，控制端发起串流或输入接管时，本机弹出确认卡片/通知，超时未同意按 `Fail-Closed` 拒绝。

### 5.2 多控制端共享观看与低延迟底线

- `AndroidMediaHost` 维护单一硬件编码器池，键为 `(displayId, codec, tier, relay_only)`，聚合活跃订阅者 demand。
- 多控制端可同时只读观看同一条编码流；遵循 `remote-window-streaming-operators` 生产红线：
  - 每订阅者独立 `PacerBucket` 与 `pacer_bps`，单个拥塞观看者不得拖垮其余健康观看者。
  - 编码 FIFO 队列 `LatestFrameSlot::MAX_QUEUED_FRAMES >= 16`，溢出丢弃旧 P 帧、置 `awaiting_keyframe` 并立即触发 IDR。
  - 收到 RTCP PLI/FIR 时先回放最近关键帧再请求 `force_keyframe()`，防止静态画面停帧。
  - 保持单一码率控制器，避免客户端二次慢启动环路。

### 5.3 单写者输入租约（`InputControlLease`）

- 人类控制端与 `remote-cu-*` AI Agent 共用同一输入仲裁器，状态结构为：
  - `holderClientId`（控制端实例 ID 或 Agent 会话 ID）
  - `fencingToken`（单调递增整数）
  - `leaseExpiresAtMonoMs`（基于本地单调时钟的 TTL）
- 无租约或过期 `fencingToken` 的输入包直接拒绝并返回明确 `lease_expired / lease_held_by_other` 错误。
- 支持显式 `takeover: true` 抢占控制权（受授权开关与本机急停锁约束），抢占时递增 `fencingToken`，使旧持有者瞬时失效。

### 5.4 本机物理优先与急停机制

- 远控活跃期间，强制展示常驻前台服务通知：**“正在被远程控制 — 点击暂停/断开”**。
- 本机用户物理触控屏幕或按电源键（可配置宽限策略）时，可即时暂停远端输入并保护现场；通知栏点击“断开”立即吊销当前全部输入租约并停止采集推流。

---

## 6. 远程 Shell、File Hub 与剪贴板边界

直接复用 `zterm-daemon-lite` 的 `pty.rs`、`file_hub.rs`、`clipboard_hub.rs`、`delivery.rs`，仅按 Android 权限档位通过策略芯片裁剪能力边界：

- **远程 Shell**：
  - Non-Root（Tier 0）：默认启动 App 沙箱 `/system/bin/sh` PTY；若本机安装 Termux 且用户授权 bridge，则作为可选 `termux` backend 暴露。
  - Shizuku / ADB（Tier 1）：暴露 UID 2000 `shell` backend。
  - Root（Tier 2）：暴露完整 `su` backend；若检测到/安装了 `busybox` 或 `tmux`，按实际探测结果通告并支持持久化会话。
- **File Hub**：
  - 默认范围：共享存储（`MANAGE_EXTERNAL_STORAGE` 授权后的外部存储目录）及 App 自身允许访问路径。
  - Root 全路径开关：仅 Tier 2 可见，**默认关闭**；显式开启后才允许浏览/读写系统全路径，并在控制端 UI 标记高风险提示。
- **剪贴板（Clipboard Hub）**：
  - 针对 Android 10+ 后台剪贴板读取限制，按当前档位依次通过前台窗口、无障碍/IME 辅助、Shizuku 或 Root 适配器读写；受系统拦截时返回显式降级状态，绝不伪造空成功。

---

## 7. 控制端与被控端 UI/UX 规划

### 7.1 控制端（复用 `RemoteWindowOverlay`）

Mac / Windows / Android 主控端不新建独立远控页，直接复用现有 `RemoteWindowOverlay` 与 `@zterm/shared/src/remote-window/` 纯算子：

- 检测到宿主 `platform === 'android'` 时，自动按 `displayRotationDeg` 与分辨率适配竖屏/横屏比例。
- 自动展示手机专属快捷工具条（`AndroidHostQuickBar`）：
  - 返回、主页、多任务、下拉通知栏、快捷设置。
  - 电源/锁屏、音量加/减、屏幕旋转切换。
  - 熄屏防窥开关（仅 `privacyScreenOffSupported === true` 可用）。
  - 解锁卡片入口（复用并扩展 `RemoteWindowHostUnlockCard.tsx`，按 `unlockMethodsSupported` 展示 PIN/密码/九宫格图案/滑动控件及熔断提示）。
- 手势映射：
  - 鼠标左键拖拽 -> 单指滑动（`pointer down -> move -> up`）。
  - 修饰键（如 `Ctrl/Alt`）+ 拖拽或滚轮 -> 合成双指捏合缩放（保持对称 `pointerId`）。

### 7.2 被控端设置页（内置于 `com.zterm.android` Settings）

- **总开关**：“启用 Android 被控端 / Daemon 模式”（默认关闭，开启后拉起前台服务并注册 Relay）。
- **权限档位徽章与升级向导**：实时显示当前档位（`Tier 0 标准` / `Tier 1 Shizuku-ADB` / `Tier 2 Root`），一键引导开启无障碍、配对 Shizuku/无线调试、或测试 `su` 授权。
- **Magisk / KernelSU 模块导出器**（仅 Tier 2）：一键导出可刷入模块 `.zip`（含安装脚本与版本匹配校验），并提示当前是否已安装开机常驻模块。
- **安全与权限开关**：
  - 无人值守直连 vs 每次本机确认。
  - 远程解锁开关、允许的解锁方式、最大失败熔断次数、“清除已保存凭据”。
  - Root 全路径 File Hub 开关（默认关闭）与远程 Shell 开关。
- **国产 ROM 后台保活与权限自检清单**：
  - Android 版本检查（API 29+ 通过 / API 24–28 提示仅主控）。
  - 通知权限、忽略电池优化白名单、自启动、后台弹出界面、无障碍服务保活、悬浮窗/存储权限逐项绿/黄/红检查与一键跳转系统设置。

---

## 8. Android OS 基线、构建管线与 AppSDK 治理映射

### 8.1 系统版本基线与 Manifest 变更

- **正式支持基线**：Android 10+（API 29+）。
- **API 24–28 行为**：App 仍可作为主控端正常安装与使用；进入“被控端”设置页时显式禁用总开关并说明最低要求 API 29。
- 后续实施时需在 `AndroidManifest.xml` 增量声明：
  - 权限：`FOREGROUND_SERVICE_MEDIA_PROJECTION`、`FOREGROUND_SERVICE_DATA_SYNC`、`RECEIVE_BOOT_COMPLETED`（以及可选 Shizuku 权限声明）。
  - 服务：`AndroidDaemonHostService`（`dataSync|specialUse`）、`AndroidMediaHostService`（`mediaProjection`）、`AndroidControlAccessibilityService`（绑定 `BIND_ACCESSIBILITY_SERVICE` 与配置文件）。
  - 广播接收器：`BootCompletedReceiver`（用于已授权自启/模块协同检测，禁止向冷启动注入测试钩子）。

### 8.2 Rust 交叉编译与 APK 集成

- 目标 ABI：首发锁定 `arm64-v8a`（与现有 `build.gradle` `configuredAbiFilters` 及 `libzterm_dagpipe.so` 一致）。
- 交叉编译 `packages/daemon-lite`（`aarch64-linux-android`）输出为：
  - `android/native/android/app/src/main/jniLibs/arm64-v8a/libzterm_daemon_lite.so`
- 由 `AndroidDaemonHostService` 从 `applicationInfo.nativeLibraryDir` 独立子进程拉起，配置专属数据目录与环境变量（如 `~/.zterm` 映射到 App `filesDir/zterm-daemon`），崩溃由监督逻辑带退避上限重启，并在服务停止时严格回收 PID 与本地 IPC socket。

### 8.3 AppSDK 纯策略芯片与治理注册表

遵循 `Single PDP / PEP Separation`，新增策略一律先写纯 Rust 静态规则表与零 I/O 电路（严禁手写离散 `if/else`/`switch`/`for` 策略分支），并为每颗芯片配套 table-swap（改表即改行为）单测：

1. `android_host_tier_policy`：根据 `{ apiLevel, accessibilityReady, shizukuReady, adbWorkerReady, rootReady, moduleInstalled }` 裁决当前可用档位、降级原因与能力集合。
2. `host_unlock_policy`（由现有 `windows_unlock_policy.rs` 泛化而来）：统一路由解锁消息，裁决 `{ lockState, method, hasSavedCredential, consecutiveFailures, maxAttempts, inCooldown }` -> `Attempt | DenyCircuitBroken | DenyCooldown | DenyUnsupported | DenyBfu`。
3. `android_input_lease_policy`：裁决 `{ currentHolder, fencingToken, incomingToken, leaseExpired, takeoverRequested, localPauseActive }` -> `Grant | Renew | Takeover | Reject`。
4. `android_shell_file_scope_policy`：裁决 `{ hostTier, fullFsToggle, requestedBackend, requestedPath }` -> `Allow | DenyScope | DenyTier`。

动工写生产代码前，需按项目规范同步更新以下真源注册表与 DAGPipe 图：

- `android/docs/module-registry.json`
- `android/docs/resource-registry.json`
- `android/docs/edge-registry.json`
- `android/docs/feature-registry.json`
- `android/docs/dagpipe/android-host-daemon.graph.json`（新建）

---

## 9. 四阶段交付里程碑与实证验收门禁

### 9.1 里程碑计划（M1 -> M4）

| 阶段 | 目标 | 核心交付物 | 退出条件 |
| --- | --- | --- | --- |
| M1 | Android Daemon 基础上线 | `libzterm_daemon_lite.so` 交叉编译链、`AndroidDaemonHostService`、`android_host_tier_policy`、Relay `platform=android` 注册、LAN/Tailscale/RTC mux 连通、共享存储 File Hub、Clipboard Hub、Non-Root PTY、ROM 保活自检页 | 真机运行被控端后，Mac/Windows/另一台手机可从 Relay 列表看到该 Android 设备，并成功完成终端交互与双向文件传输 |
| M2 | Non-Root 标准被控端闭环（Tier 0） | `AndroidMediaHost` + `media_bridge` IPC、`MediaProjection` + `MediaCodec` 推流、`AccessibilityService` 触控/导航/文本注入、`AudioPlaybackCapture`、`remote-cu-*`（截图/节点树/动作）、共享编码器 + `InputControlLease` + 本机急停通知 | 双物理设备完成低延迟投屏、触控、文字输入、音频回传、AI `remote-cu-*` 调取节点树并点击、多观看者并发及通知栏急停断连 |
| M3 | Shizuku/无线 ADB 增强档（Tier 1）+ 控制端手机交互 | `app_process` Worker（UID 2000）、静默 `SurfaceControl` 抓屏、`InputManager` 注入、熄屏防窥；`RemoteWindowOverlay` 手机专属快捷条、竖横屏自适应、拖拽滑动与虚拟双指缩放 | 无录屏弹窗静默开流，熄屏防窥生效且远端画面正常，Mac/Android 控制端完成导航键、旋转切换与虚拟双指缩放 |
| M4 | Root 完整档（Tier 2）、远程解锁与模块导出 | App 内 `su` Worker、Magisk/KernelSU 模块 `.zip` 导出、锁屏/`FLAG_SECURE` 抓屏、`uinput` 注入、Keystore 加密远程解锁（`pin/password/pattern/swipe` + 失败熔断 + BFU/AFU 通告）、完整 `su` Shell 与门控全路径 File Hub | Root 真机熄屏状态下由控制端唤醒 -> 看到锁屏 -> 远程输入 PIN/图案解锁成功；连续失败 3 次准确熔断；刷入模块重启后可自动上线 |

### 9.2 实证验收门禁（Empirical Verification Gates）

严格遵守 `AGENTS.md` 与 `.agents/skills/verify-zterm/SKILL.md`、`.agents/skills/zterm-mobile-dev/SKILL.md`：

1. **禁止自连接（硬红线）**：远控验证必须在两台独立物理设备之间执行（例如 Mac / PC / 手机 A 控制被控手机 B），连接前核验双方设备身份。
2. **闭环验证（`Launch -> Doctor -> Drive -> Evidence -> Cleanup`）**：每次里程碑验收先执行只读 `Doctor`，真实入口驱动，证据落盘于临时目录之外确保跨清理存活，退出/失败/超时路径均确定性回收子进程、测试窗口、临时 socket 与端口（零 `ppid=1` 孤儿进程）。
3. **治理与策略门禁**：执行 `appsdk verify` 零违规；每颗新增策略芯片具备 table-swap 行为测试，证明“改表即改行为”。
4. **L5 真机证据与性能底线**：提交真实截图、`logcat`、APK `buildNumber`、安装/OTA 状态；投屏验证须核查无持续 `encoded queue overflow` 循环、无异常关键帧风暴，未达 ≥5 次 A/B 交替区间实测的性能对比结论一律标记 `inconclusive`。
5. **非目标与发布红线**：纯文档改动不递增版本号、不构建 APK；macOS 签名与 Android OTA 发布均沿仓库固定流程执行，严禁向生产冷启动入口注入测试钩子。
