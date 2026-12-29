---
name: remote-window-streaming-operators
description: 跨平台远程窗口串流唯一算子契约（@zterm/shared + zterm-media-rs）。开发 Mac、Android、Windows、Web 或下一新平台的远程串流功能前必读，禁止在平台层重复实现码率折算、ABR、基线 RTT 拥塞检测、播放缓冲、编解码排序或双轨兼容逻辑。
---

# Remote Window Streaming Operators（跨平台唯一算子真源）

## 适用范围与硬性约束

开发或维护任意平台（Android / Mac / Windows / Web / iPad / V2）的远程窗口串流时，必须直接消费 `@zterm/shared` 消融后的纯算子与 `zterm-media-rs` 单轨契约，禁止在平台客户端目录中复制第二套实现：

1. **禁止双实现**：码率折算、playout buffer、基线 RTT 拥塞检测、动态 GOP、ABR 状态机、视频编解码优先级排序只允许存在于 `packages/shared/src/remote-window/`。
2. **薄平台适配**：新平台（如 `win/`）只负责把平台 transport、`<video>` 节点和本地指针/键盘事件接到 `@zterm/shared` 算子，不重写策略数学。
3. **禁止 UI 巨石化**：串流画布、控制中心、实时网络统计卡片、快捷栏必须按「骨架 + 纯状态算子 + 声明式子面板」拆分；禁止将两份相同的控制面板或统计卡片复制粘贴在嵌入式与全屏分支中。

## 唯一算子清单（`@zterm/shared`）

| 能力 | 唯一 Owner | 核心 API |
| --- | --- | --- |
| 分辨率与帧率折算码率（4K@30 = 22 Mbps 基准） | `packages/shared/src/remote-window/remote-window-semantics.ts` | `computeResolutionScaledBitrateBps(preset, width, height, fps)`、`resolveRemoteWindowVideoProfile(...)` |
| 最小播放缓冲（流畅 0ms / 均衡 20ms / 原画 40ms） | `packages/shared/src/remote-window/remote-window-semantics.ts` | `applyVideoReceiverPlayoutBuffer(receiver, preset)` |
| 相对基线 RTT 拥塞判定与动态 GOP / ABR 状态机 | `packages/shared/src/remote-window/remote-window-abr.ts` | `updateBaselineRttMs`、`isBaselineRelativeRttSpike`、`isBaselineRelativeRttHealthy`、`createRemoteWindowAbrState`、`stepRemoteWindowAbr` |
| 视频编解码器优先级排序 | `packages/shared/src/remote-window/remote-window-abr.ts` | `resolvePreferredVideoCodecOrder`、`applyPreferredVideoCodecOrder` |
| 目标默认选择与坐标映射 | `packages/shared/src/remote-window/remote-window-semantics.ts` | `resolveDefaultRemoteWindowTarget`、`resolveRenderedMediaContentRect`、`mapRenderedMediaPointToSource` |
| 跨端 Render Port 生命周期（编码 ⊥ 解码 ⊥ 渲染 ⊥ 容器位置） | `packages/shared/src/remote-window/render-port-registry.ts` | `createRenderPortRegistry`、`globalRenderPortRegistry`（`attachPort` / `detachPort` / `movePort` / `retainScope` / `unretainScope` / `isScopeRetained`） |

## 服务端媒体引擎契约（`rust/`）

- **唯一生产媒体引擎**：`rust/bins/zterm-media-rs`（拆分为 `main.rs` WS/HTTP 路由、`stream_start.rs` 建流生命周期、`encoder_pool.rs` 共享编码器池与多端需求聚合、`input_dispatch.rs` 输入与窗口缩放分发）+ 6 个职责单一 crate（`zterm-protocol`、`zterm-capture-vt`、`zterm-webrtc`、`zterm-input`、`zterm-clipboard`、`zterm-virtual-mic`）。
- **单轨降级真相**：`zterm-media-rs` 始终如实回报 `mediaPlan: "single-focus"`；客户端即使为多窗口 App 附带了 `compositeWindows`，收到服务端 `single-focus` 降级时也应平滑切入单轨 `focus` 播放，不得因缺 `overview` 轨报错回退。
- **多端并发共享编码器聚合**：`zterm-media-rs` 按 `EncoderKey`（`pid + window_id + codec + tier + relay_only`）隔离中继流与直连流，跟踪每个活跃订阅端的 `EncodingDemand`（`bitrate_bps / fps / gop / shows_cursor`），统一取最大码率、最大帧率、最小 GOP；共享编码器（`subscriber_count() > 1`）时单个拥塞订阅者只调自身 `pacer_bps`，严禁调用 `apply_congestion_bitrate` 拖低同编码器的其他设备。
- **窗口缩放刷新**：窗口执行 `WindowResize` 后必须调用平台 `refresh_capture_region()`（macOS 走 `zterm_vt_refresh_capture` + `scalesToFit = true`，Linux 重启 `x11grab` 区域）并强制关键帧，保证画幅与输入坐标 1:1 对齐。
- **DTLS 曲线兼容**：`rust/patches/webrtc-dtls` 修复了 `webrtc-dtls 0.11.0` 盲取 `supported_groups[0]` 导致 Chromium 131+（`X25519MLKEM768`）握手 `ErrInvalidNamedCurve` 失败的问题；升级上游 `webrtc-dtls` 前保留该 patch。

## 下一平台（Windows / Web / iPad）接入检查表

1. 串流参数计算直接调用 `computeResolutionScaledBitrateBps` 与 `resolveRemoteWindowVideoProfile`，不手写固定码率表。
2. `ontrack` 与切换画质档位时直接调用 `applyVideoReceiverPlayoutBuffer(receiver, preset)`，不手写大缓冲。
3. 拥塞检测必须通过 `stepRemoteWindowAbr` 或 `updateBaselineRttMs + isBaselineRelativeRttSpike`，禁止用绝对 RTT 阈值（会误杀跨洋 280–350ms 零丢包链路）。
4. 弹窗/Portal 外部点击关闭逻辑必须豁免全部实际 `data-testid` portal 容器，并在单测中覆盖“点击 portal 内选项触发 `onSelectTarget`”。
5. 全屏串流画面与底部 Dock（快捷栏/输入框）并存时，严格遵守「容器避让 / 视频渲染 / 触控坐标映射」三层解耦红线：
   - 外层容器只负责为快捷栏/输入框预留物理 `paddingBottom`（并在 IME 弹起期间保持该 `paddingBottom` 不变，禁止把 `paddingBottom` 在弹键盘时切回 `0px` 导致容器高度跳变与缩放漂移）；
   - 视频渲染层 `panY` 只在 IME 弹起时按净键盘高度做平移，禁止把已由 `paddingBottom` 扣除的快捷栏高度再减一次；
   - 触控坐标映射层只读取当前可见 `<canvas>`/`<video>` 的真实 DOM `getBoundingClientRect()` 计算归一化坐标 `(normalizedX, normalizedY)`，宿主端 `zterm-media-rs` 对 `app-window` 流按实时窗口边界 `get_window_bounds(window_id)` 还原屏幕坐标，确保外层容器移动、IME 弹收或窗口自动缩放后点击坐标永远 1:1 精确。
6. 参考已拆分的模块化标杆结构：Mac 侧 `MacRemoteWindowStage.tsx` + `MacRemoteWindowControlCenter.tsx` + `MacRemoteWindowNetStatsCard.tsx` + `mac-remote-window-stage-helpers.ts`；Android 侧 `RemoteWindowOverlayController.tsx` + `useRemoteWindowSurfaceInput.ts` + `RemoteWindowQuickBarBody.tsx`。

## 实战验证的硬性红线（2026-12-08 线上闭环沉淀）

以下条款均来自真机（多台 Android 手机 + MacBook Pro + Mac Studio）高并发实测根因，修改串流/连接链路时必须遵守：

1. **零花屏与参考链完整（`zterm-capture-vt` + `zterm-webrtc`）**：
   - 编码帧队列必须使用 `>= 16` 帧参考链完整 FIFO（`LatestFrameSlot::MAX_QUEUED_FRAMES = 16`），严禁砍成 4 帧或 1-slot 覆盖丢弃 IDR 关键帧；背压溢出时丢弃陈旧 P 帧、置 `awaiting_keyframe` 门控并立即补发 IDR。
   - RTP `sample.duration` 必须按硬件采集 `frame.pts_us` 差值计算，禁止用出队墙钟差值（否则引发 500ms+ jitter buffer 漂移）。
   - 收到 RTCP PLI/FIR 时必须先 `replay_last_keyframe_to(&slot)` 回放缓存 IDR 再置位 `force_keyframe()`，防止 macOS `SCStream` 桌面静止无回调时 PLI 空转卡死。
   - 每条 `WebRtcStreamSession` 必须持有独立的 `PacerBucket` 与 `pacer_bps`（Relay 下限 `650 kbps` / burst `16 KB`，WAN 直连下限 `1 Mbps` / burst `32 KB`，`< 3 ms` 缺口不休眠，无静态低上限封顶），禁止全局共享 pacer。
2. **单主码率控制（零双控制打架）**：
   - 仅由服务端 `zterm-webrtc::VideoQosController` 按真实 RTCP `fraction_lost` 驱动 VBR 升降码率；禁止用 VFR 静态画面 `jitter_ms` 触发降码率；禁止在 VideoToolbox 同时设置 `kVTCompressionPropertyKey_Quality` 与 `AverageBitRate`/`DataRateLimits`。
   - 客户端起播直接传完整目标上限 `maxBitrateBps`，禁止在客户端叠第二套 3 Mbps 慢启动或 20 秒定时 ABR 下发 `remote-window-stream-quality-request` 反压服务端。
3. **多设备窗口坐标对齐与非阻塞输入（`zterm-media-rs`）**：
   - 同一应用窗口已有活跃订阅者时，新订阅者禁止再次 `ensure_stage` / 改写宿主机窗口尺寸，必须继承活跃采集流的 `(crop_rect, staged_slots)` 与画布尺寸；显式 `WindowResize` 必须同步更新该窗口所有订阅者的 `crop_rect` 与采集 `sourceRect`。
   - 单应用窗口调用 `set_window_bounds` 后必须回读 macOS 实际 `get_window_bounds` 作为 `sourceRect`，防止窗口被系统夹紧时把上方桌面壁纸和小组件截进画面；竖屏手机按统一高度基准算宽度，避免宽屏/折叠屏手机反而越宽越矮。
   - 输入分发严禁在 Tokio 异步工作线程同步调用 WindowServer/AX IPC：`get_window_bounds` 走 250ms 缓存 + `spawn_blocking`，全屏桌面流（`target_pid == 0`）跳过 Accessibility 输入框探测。
   - APP 模式切换 APP（`remote-window-stream-update-focus`）属于显式用户输入：`StreamViewFocusUpdate` 需聚焦目标宿主窗口，并通过 AX `ensure_editable_input_box_focused` 发现并聚焦（点击中心点）主可编辑输入框，让快捷短语无需手点输入框、不触发手机输入法；找不到可编辑输入框时保持窗口焦点即可，不得阻塞切换。
4. **局域网 ICE 优先、无粘性 Relay 与前台探活**：
   - `zterm-webrtc` 的 `ICE_CANDIDATE_SCHEDULE_RULES` 须保持局域网 host 优先、`PublicP2p` 与 `TailscaleHost`（`100.64.0.0/10`，`1850000000`）均 `0 ms` 即时释放且 `PUBLIC_P2P_PRIORITY (1960000000) > TAILSCALE_HOST_PRIORITY (1850000000)`、`Relay` `900 ms` 延后释放，保证局域网与公网 P2P 优先且不拖慢 Tailscale 连接。
   - Mac 客户端 `autoRouteOverride` 必须在传输重连、用户停止与新起流时清零，且中继会话禁止污染 `localStorage` 中的 `learnedCeilingBps`。
   - Android `MainActivity.onResume()` 必须通知 `AndroidConnectionService.notifyForegroundResume()` 执行 1.2s `mux-ping` 探活，对无底层传输或过期 `networkEpoch` 的僵尸 `mux-ready` 立即失败重连；显式重试 `handlePrepareStreamHost` 对所有非 `connected`（含卡在 `connecting`）会话必须执行 `reconnectSession`。
   - 部署 macOS `/Applications/ZTerm Daemon.app` 时，必须把新版 `zterm-daemon-lite` 同时覆盖 `ZTerm Daemon` 与 `zterm-daemon-lite` 两个二进制（launchd 实际启动前者），并用本机 Keychain 持久证书 `--deep --strict` 签名验证。
   - 完整 Ontology 与 DAGPipe 真源见 `android/docs/decisions/2026-12-08-multi-client-online-stream-input-truth.md` 与 `android/docs/dagpipe/multi-client-online-stream-input.graph.json`。

## 低延迟不可回退底线（2026-12-21 实测固化，基线 59658b28 / PR #649）

所有后续串流优化必须以 `59658b28`（PR #649）为最低底线往上演进，上线前须在真实日志中确认端到端延迟不回退、0 次 `encoded queue overflow` 死循环且无 `>= 100 KB` P 帧尖峰：

1. 发送队列：`LatestFrameSlot::MAX_QUEUED_FRAMES >= 16`（`rust/crates/zterm-capture-vt/src/lib.rs`），严禁砍到 4 帧。
2. VideoToolbox 短窗口：常规帧 `DataRateLimits` 保持 `0.25s`（`window_divisor = 4`，`min_floor_wan_standard = 32 KB`、`min_floor_wan_atlas = 44 KB`），紧凑恢复 IDR 保持 `0.20s` 且封顶 `2 Mbps` / `28–85 KB` / `max_qp = 51`，严禁拉长到 `1.0s` 或 `120–180 KB` 下限。
3. Pacer 下限与休眠粒度：`RELAY_PACER_FLOOR_BPS = 650_000`、`WAN_DIRECT_PACER_FLOOR_BPS = 1_000_000`、`WAN_DIRECT_PACER_MAX_BURST_BYTES = 32_000`、`MIN_PACER_SLEEP_MS = 3`（`rust/crates/zterm-webrtc/src/pacer.rs`），严禁抬高 Relay 下限压爆低码率手机流或对 `< 3 ms` 缺口逐包休眠。
4. 零丢包爬升节奏：`QOS_ADAPTIVE_CEILING_PROBE_RULES`（`rust/crates/zterm-webrtc/src/qos_policy.rs`）保持保守起步（WAN 4 Mbps / Relay 1.5 Mbps）与温和探测（WAN `clean_ticks_required = 6` / `+12%`，Relay `8` / `+10%`），严禁锁死在 20–30 tick（+5%）。
5. ICE 释放延迟：`PublicP2p` 与 `TailscaleHost` 均 `0 ms` 即时释放（`PUBLIC_P2P_PRIORITY > TAILSCALE_HOST_PRIORITY`），`Relay` `900 ms`（`rust/crates/zterm-webrtc/src/ice.rs`），严禁拖延到 800 ms / 1400 ms。

## Host→Client 音频架构契约（WebRTC RTP Opus + `HostAudioHub`，2026-12-25）

完整决策见 `android/docs/decisions/2026-12-25-host-audio-opus-rtp-truth.md`：

1. **标准 RTP Opus 音轨**：服务端通过 `TrackLocalStaticSample` 发送 `audio/opus`（`48 kHz`、立体声 `2 ch`、PT `111`、`minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1`），与视频轨共享 `stream_id = "zterm-remote-window"` 开启原生 RTCP SR Lip-Sync；静态链接 `opus2`（`static` + `bundled`），零运行时 `libopus.dylib` 依赖。
2. **表驱动档位策略（`zterm-network::audio_policy`）**：`AUDIO_OPUS_PROFILE_RULES` 按 `(NetworkPathClass, game_mode, high_loss)` 唯一命中：`LanLowDelay`（`10 ms` / `128 kbps` / `RestrictedLowDelay`）、`WanFec`（`20 ms` / `96 kbps` / In-Band FEC）、`RelayFec`（`20 ms` / `64 kbps` / FEC + DTX），RTCP `fraction_lost` 经 `AUDIO_LOSS_HYSTERESIS_RULES`（`>= 5%` 升档，`< 2%` 恢复）驱动。
3. **单写者 `HostAudioHub`（与视频解耦）**：`HostAudioCaptureSession` 独立于 `CaptureVtSession`，按订阅数 `0->1` / `1->0` 懒启停（macOS 独立 48 kHz 立体声 `SCStream` `queueDepth = 2` + `excludesCurrentProcessAudio = true`；Windows 事件驱动 20 ms WASAPI Process Loopback 原生 48 kHz 立体声 Float32 直通，静音帧显式补零保连续时钟；Linux 显式 `HOST_AUDIO_UNSUPPORTED_ON_LINUX`）。同档位仅编码一次并零拷贝扇出。
4. **物理清理与 `ZVM1` 边界**：严禁恢复 WebSocket Base64 `remote-audio-data` 回退、`ZAU1` 下行 PCM 或 JS `AudioBufferSourceNode` 调度；`zterm-audio` DataChannel 仅保留给上行虚拟麦克风 `ZVM1`（保持 Android WebView 蓝牙媒体声道为 A2DP）。远端 SDP Answer 未接受 `m=audio` 时 Fail-Closed 静音。
5. **客户端播放与观测**：客户端通过独立 `<audio autoPlay playsInline>`（`bindRemoteAudioElement`）播放音频轨，`<video>` 保持 `muted` 防首帧 autoplay 拦截；`createReceiverPlayoutController` 同步给音视频 receiver 应用预设 `playoutDelayHint`（动态卡顿膨胀仅作用视频）；Network HUD 通过 `formatRemoteAudioStatsSummary` 展示 `opus / kbps / NetEq ms / 丢包 %`。

## 死锁、断流风暴与内存泄漏不可回退红线（2026-12-29 线上事故固化）

以下条款源于 2026-12-29 `mac-studio` `zterm-media-rs` 监听队列打满（`128/0/128`）、非 RunLoop 线程 `autoreleasepool` 泄漏（`124,000 CFData` / `19,685 NSRunningApplication`）以及客户端 `WorkspaceStreamPane` 断流风暴事故：

1. **媒体目录错误禁触发全连接强重连**：daemon 可达并返回媒体目录错误（`无法读取主机的串流窗口列表`、`remote_window_catalog_unavailable`、`remote_window_catalog_invalid`、`WINDOWS_INTERACTIVE_DISPLAY_UNAVAILABLE` 等，统一登记在 `WorkspaceStreamPane.tsx` 的 `NON_TRANSPORT_CATALOG_ERROR_MARKERS`）时，严禁调用 `forceReconnect: true` 拆掉共享宿主控制链路与全部终端会话；`initialTargetsRecoveryAttemptRef` 禁止在 `connectedId` 抖动时清零，`STUCK_CONNECTING_FORCE_RECOVER_MS` 重试必须受上限约束。
2. **macOS 非 RunLoop FFI 必包 `autoreleasepool`**：所有由 Rust/Tokio 工作线程调用的 Swift `@_cdecl` 入口（`capture_vt.swift` 中的 `zterm_list_window_targets_json`、`zterm_cu_capture_screenshot_json`、`zterm_vt_start/stop/refresh_capture/switch_target/switch_display`、`zterm_capture_display_bounds`、`zterm_vt_set_privacy_screen_active/local_audio_muted`）必须包裹在 `autoreleasepool { ... }` 内；Rust 直调 ObjC/AppKit（如 `ax_window.rs` 的 `activate_running_app`）必须用 `objc_autoreleasePoolPush`/`objc_autoreleasePoolPop` 的 RAII `Drop` 守卫包裹。
3. **`MediaBridge` 必须监督 HTTP 活性而不仅是 `try_wait()`**：`packages/daemon-lite/src/operators/media_bridge.rs` 必须维护 `consecutive_catalog_failures` 与 `last_unhealthy_restart_ms`；连续 `3` 次目录请求失败且 `/api/health` 不可达时，按 `30s` 冷却上限终止并重启自有子进程 `zterm-media-rs`，禁止仅靠 `try_wait()` 判定“进程仍存活”。
4. **防回归红测门禁**：`android/src/lib/architecture-boundary-truth.test.ts`、`android/src/pages/WorkspaceStreamPane.test.tsx`、`rust/crates/zterm-capture-vt/src/lib.rs`、`rust/crates/zterm-input/src/macos/ax_window.rs`、`packages/daemon-lite/src/operators/media_bridge.rs` 与 `remote_window_catalog.rs` 中的红测必须在每次改动后通过。
