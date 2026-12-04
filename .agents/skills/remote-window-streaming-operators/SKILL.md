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

## 服务端媒体引擎契约（`rust/`）

- **唯一生产媒体引擎**：`rust/bins/zterm-media-rs`（拆分为 `main.rs` WS/HTTP 路由、`stream_start.rs` 建流生命周期、`encoder_pool.rs` 共享编码器池与多端需求聚合、`input_dispatch.rs` 输入与窗口缩放分发）+ 6 个职责单一 crate（`zterm-protocol`、`zterm-capture-vt`、`zterm-webrtc`、`zterm-input`、`zterm-clipboard`、`zterm-virtual-mic`）。
- **单轨降级真相**：`zterm-media-rs` 始终如实回报 `mediaPlan: "single-focus"`；客户端即使为多窗口 App 附带了 `compositeWindows`，收到服务端 `single-focus` 降级时也应平滑切入单轨 `focus` 播放，不得因缺 `overview` 轨报错回退。
- **多端并发共享编码器聚合**：`zterm-media-rs` 按 `EncoderKey`（`pid + window_id + codec`）跟踪每个活跃订阅端的 `EncodingDemand`（`bitrate_bps / fps / gop / shows_cursor`），统一取最大码率、最大帧率、最小 GOP；低码率手机端加入或降档不得拖低或打断桌面端。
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
