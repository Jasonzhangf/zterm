# 2026-12-08 RustDesk 对齐方案：连接选路、控制信令、输入输出串流、多设备复用与网络调优

## 1. 背景与设计原则

本方案将 zterm 的连接选路、重连、控制信令、输入输出串流、多设备复用与网络调优全面对齐 RustDesk 的成熟工业架构（`hbbs` + `hbbr` + `rendezvous_mediator` + `input_service` + `video_service` + `video_qos`），停止在客户端自创脆弱的多层状态机和过短超时。

核心原则：
- 骨架 + 算子 + 配置：每个平面只留唯一 owner 与单一入口，禁止越层穿透和重复实现。
- 原子语义重构与全局唯一实现（严禁两套实现）：
  - 每一个功能全局唯一，入口与出口唯一。
  - 重构同一轮物理删除旧实现、旧兼容分支、旧状态机和重复包装层，不保留新旧并存或双轨实现。
  - 每个 Phase 验收必须附带「物理删除的旧实现清单」，未删除旧实现不得宣称该 Phase 完成。
- 物理连接与业务状态彻底分离：物理通道只负责通断、保活与收发帧；UI、终端 TUI、串流、文件传输均不持有物理连接生命周期。
- 兜底链路必须极简：控制面与保底数据面不强依赖沉重的 WebRTC TURN/DTLS 握手。
- 真实入口验收：每个阶段以真实设备/真实入口黑盒行为验收，不以空骨架或单测数量替代。

---

## 2. 连接、选路与重连架构（对齐 `hbbs` + `hbbr` + `rendezvous_mediator`）

### 2.1 三端职责分工

| 角色 | RustDesk 对应组件 | zterm 唯一 Owner | 职责边界 |
| --- | --- | --- | --- |
| 被控端 Daemon | Host (`server`) | `packages/daemon-lite/src/{ws,relay,webrtc}.rs` | 本地固定监听单端口 `*:3333`（LAN/Tailscale/IPv4/IPv6 复用同一 WS 入口）；维持一条到 Relay 的固定出站 WS 长连接（75s `last_rx` watchdog），周期上报最新 IP 列表与在线状态；不持有客户端状态机。 |
| 中继与信令服务器 | `hbbs`（信令目录）+ `hbbr`（字节流中继） | Relay Server + `packages/daemon-lite/src/relay.rs` | `hbbs` 职责：设备注册、在线状态、端点列表下发、ping 探活与信令转发。`hbbr` 职责：当直连不通时，为双方提供轻量出站 WebSocket 字节流中继（`ws-relay`），1–2 RTT 秒连。 |
| 客户端选路与保活 | `src/rendezvous_mediator.rs` | `AndroidConnectionService.java`（拆分出 `RouteDecisionEngine` + `RouteProfileStore`）及 `packages/shared/src/connection/` | 聚合「Relay 下发的 Daemon 地址列表 + 本机网卡/网络状态 + 缓存路由画像」，按统一优先级做纯决策连接、低频保活与重连。 |

### 2.2 路由优先级与超时基准

统一优先级（跨 Android / Mac / CLI）：
1. `lan`（同网段局域网直连 WS）：超时 `2500ms`，重试下限 `1200ms`（覆盖手机 WiFi 省电唤醒与 VPN 抖动，废除 `900ms`/`350ms`）。
2. `ipv6` / `ipv4`（公网直连 WS）：超时 `2500ms`。
3. `tailscale` 与 `rtc-direct`（同级直连，RTT 优势 >= 20ms 择优）：Tailscale 超时 `3000ms`，RTC-Direct 超时 `4500ms`。
4. `ws-relay`（新增，对齐 RustDesk `hbbr` 的轻量出站 WS 中继兜底）：超时 `5000ms`，用于控制面与保底数据面秒连。
5. `rtc-relay`（WebRTC TURN 中继）：超时 `12000ms`（覆盖 ICE + DTLS + SCTP 完整握手），仅在需要 TURN 承载 UDP 媒体流或 `ws-relay` 不可用时使用。

### 2.3 路由画像缓存与 Relay Ping 重连定界

1. 路由画像持久化（`RouteProfileStore`）：
   - 每次连接成功后缓存 `{ targetKey, lastGoodPath, lastEndpoint, lastRttMs, localNetworkFingerprint, daemonEndpoints, verifiedAt }`。
   - 网络指纹未变化时，重连直接优先尝试 `lastGoodPath`，不重新从零跑全量 tier 轮询。
2. 重连前置定界（对齐 `hbbs` 心跳查询）：
   - 物理链路断开后，先对 Relay 做一次轻量 ping / 状态查询：
     - Relay 不可达：判定本机断网，挂起等待系统 `ConnectivityManager` 网络恢复回调，不做无意义退避重试。
     - Relay 可达但目标 Daemon 离线：直接呈现主机离线，等待 Relay 目录推送上线事件。
     - Relay 可达且 Daemon 在线：拉取最新 `endpoints`，结合本机网卡状态与缓存画像，立即按优先级发起连接。
3. 低功耗后台保活与静默选优：
   - 保持现有前台 `10s` / 后台 `25s` 控制面心跳与短脉冲 WakeLock（最长 `3500ms`，收到 `mux-pong` 立即释放）。
   - 前台 `45s` / 后台 `120s` 或网络切换时触发一次后台路径探测；仅探测优先级更高或同级候选，跳过近期失败的直连候选；仅当新路径连续验证成功且满足优先级或 RTT 优势（>= 20ms）才热切换。

---

## 3. 五层彻底解耦与控制/输入/输出隔离（对齐 `BytesCodec` + `input_service` + `video_service`）

### 3.1 五层唯一 Owner 与通道隔离

| 层级 | 职责 | 通道与载体 | 唯一 Owner |
| --- | --- | --- | --- |
| L1 物理传输层 | 建连、选路、心跳、断线恢复、收发帧 | WS / WebRTC Peer / `ws-relay` | `AndroidConnectionService.java`、`daemon-lite/src/{ws,webrtc,relay}.rs` |
| L2 基础控制信令面 | 认证、窗口目录、串流启停、质量协商、可靠输入（键盘/点击/文本） | `mux-target-message`（可靠有序，独立高优先队列） | `client-control-plane-transport.ts`、`daemon-lite/src/public_v1.rs` |
| L3 业务操作面 | 文件传输、剪贴板、通知、虚拟麦克风控制 | `zterm-bulk`（独立流控，128KiB/64KiB 水位） | `daemon-lite/src/transfer/`、`AndroidConnectionService.java` |
| L4 音视频串流面 | 屏幕/窗口采集、硬编、RTP 传输、解码渲染、高频非可靠指针事件 | 独立媒体通道（RTP + latest-only 队列） | `rust/crates/zterm-capture-vt`、`zterm-webrtc`、`zterm-media-rs` |
| L5 终端 TUI 面 | PTY / tmux mirror / 终端渲染 | `mux-channel-message` | `daemon-lite/src/{pty,tmux}.rs`、客户端 terminal buffer/renderer |

### 3.2 输入输出零耦合约束

- 残余耦合清除：移除 `android/src/lib/client-daemon-connection.ts` 中 `readOpenSessionSocket` 对终端 TUI `channel.state` 的检查；串流与控制面只检查 L1 物理连接与 L2 控制面就绪状态。
- 发送端零排队：
  - 可靠按键、鼠标点击、文本粘贴全部走 L2 控制面，不与视频帧或大文件共用通道。
  - `remote-window-message-runtime.ts` 保持无锁持续 flush，禁止单包等待阻塞后续输入。
  - 高频鼠标移动在媒体通道可用时走非可靠通道或按渲染帧率合并采样，不积压旧坐标。
- 服务端非阻塞注入（对齐 `input_service.rs`）：
  - `zterm-input` 独立非阻塞 worker 消费输入事件，保持 2s 窗口焦点缓存，禁止在热路径 `sleep` 或同步等待采集线程。

---

## 4. 多设备（Device）与多会话复用（对齐 RustDesk 共享编码管线 + 独立会话）

### 4.1 物理连接与设备复用

- 多客户端并存：同一 Daemon 的 `*:3333` WS 与 Relay 入口支持多台设备（手机、Mac、CLI）同时连接；每个连接持有独立的物理 subscriber，互不干扰。
- 唯一连接实例身份：每次尝试建连携带唯一 `attemptDeviceId`（`<relayDeviceId>-<8hex>`），服务端保留 1.5s 过期 `relay-peer-close` 保护，避免旧尝试清理误杀新连接。
- 零订阅者自动释放：仅当某资源（mirror 或窗口采集）的最后一个物理 subscriber 断开时释放对应采集/编码资源；不触碰 `tmux` 生命周期。

### 4.2 多查看者（Multi-Viewer）共享采集与编码管线

对齐 RustDesk `video_service.rs` 的编码器共享机制：
- 同一 `(windowId/displayId, codecProfile)` 仅启动一套采集与硬件编码管线，编码后的帧扇出广播给所有订阅该窗口的客户端，避免多设备同时查看同一窗口时重复占用 VideoToolbox / NVENC / MediaFoundation 硬件编码槽。
- 每个 viewer 持有独立的有界发送队列（容量 1–2 帧，latest-only 覆盖旧帧），单个慢客户端只丢自己的旧帧，不反压采集线程，也不拖垮其他局域网高速客户端。
- 新 viewer 加入已运行的共享管线时，立即向编码器请求一次 IDR 关键帧，保证首帧秒出。

---

## 5. 网络调优与视频串流 QoS（对齐 `video_qos.rs` + VBR + AIMD）

### 5.1 编码器配置（VBR + 长 GOP + 原位调参）

- 默认约束 VBR：
  - macOS VideoToolbox：`Quality=0.72`、`AllowTemporalCompression=true`、`DataRateLimits = 1.5x / 1.0s`。
  - Windows / Linux 硬件编码器统一启用 VBR 模式并暴露 `apply_congestion_bitrate` 原位调参接口。
- 长 GOP 策略（对齐 RustDesk `DEFAULT_GOP = i32::MAX`）：
  - 实时串流不按固定短周期强插录像式关键帧；仅在首帧、分辨率变化、新 viewer 加入或收到 PLI/FIR 时插 IDR。
- 零重启调参：码率与帧率调整全部在编码器原位生效，绝不重启采集会话或重建 PeerConnection。

### 5.2 拥塞控制与自适应码率（ABR）

在现有 `zterm-webrtc` RTCP ReceiverReport AIMD + RTP Pacer 基础上，补齐 RustDesk `video_qos.rs` 的四项关键机制：
1. 延迟基线剥离（Delay-above-Baseline）：
   - 持续维护最小 RTT 基线 `min_rtt_baseline`，拥塞判定基于排队延迟 `queue_delay = rtt - min_rtt_baseline`（阈值 `150ms`），避免将跨网高 RTT 正常链路误判为拥塞。
2. 二次确认防抖（Confirmation Window）：
   - 单次延迟尖峰或瞬时丢包不触发降档；连续 2 个采样周期确认拥塞（`consecutive_bad_samples >= 2`）或探测停滞（`stall_ticks >= 2`）才执行单步降档。
3. 降码率优先于降帧率：
   - 带宽受限时优先下调码率保持操作跟手度；仅当码率已触及下限且拥塞持续时才下调目标 FPS。
   - 恢复阶段采用小步长渐进恢复，并保留 `restore_guard` 窗口；若恢复后立即再次拥塞，快速回退至稳定档位防止震荡。
4. 端到端 Latest-Only 与快速恢复：
   - 发送端按当前目标码率执行动态 RTP pacing，防突发微突发丢包。
   - 接收端/解码渲染端只保留最新帧，超龄旧帧直接丢弃，消除 bufferbloat。
   - 首帧 `900ms` 超时自动触发 PLI，丢包破坏参考帧时即时请求 IDR。

---

## 6. 分阶段执行计划（Action Items）

| 阶段 | 目标与交付物 | 涉及唯一 Owner 文件 | 验收标准（真实入口） |
| --- | --- | --- | --- |
| Phase 0（P0 立即止血） | 修复 LAN 与 RTC-Relay 过短超时，恢复手机局域网与 Relay 秒连 | `android/native/android/app/src/main/java/com/zterm/android/AndroidConnectionService.java`、`AndroidConnectionServiceTransportTest.java` | Gradle 89/89 全绿；合并 `main`；发布 Android OTA `0.1.6.3552`；手机局域网直连 Mac Studio 不再超时。 |
| Phase 1（清除残余 TUI 耦合） | 串流与控制面入口不再检查终端 TUI `channel.state` | `android/src/lib/client-daemon-connection.ts` 及对应单测 | 无 TUI 会话时可直接打开控制面与远程窗口串流；相关前端单测与真机验证通过。 |
| Phase 2（路由缓存 + Relay Ping 定界） | 拆分 `RouteDecisionEngine` 与 `RouteProfileStore`，重连前先经 Relay 探活定界 | `AndroidConnectionService.java`（拆出纯决策与缓存类）、`packages/shared/src/connection/` | 断网/切 WiFi/开 VPN/后台唤醒 4 场景下，先定界再按缓存直连，无盲目死循环重试；单测 + 真机实测留证。 |
| Phase 3（轻量 `ws-relay` 兜底，对齐 `hbbr`） | Relay 与 Daemon/客户端支持出站 WS 字节流中继兜底 | Relay Server、`packages/daemon-lite/src/relay.rs`、`AndroidConnectionService.java`、`packages/shared/src/connection/` | 禁用直连与 TURN 场景下，控制面与终端经 `ws-relay` 2 秒内建连成功；CLI + Mac + Android 三端实测通过。 |
| Phase 4（多设备共享编码 + `video_qos` 基线完善） | 共享采集/编码扇出多 viewer；补齐 `min_rtt_baseline` 与二次确认 ABR | `rust/crates/zterm-webrtc/src/lib.rs`、`rust/crates/zterm-capture-vt/`、`packages/daemon-lite/src/media_bridge.rs` | 双客户端同时观看同一窗口仅 1 路硬编；弱网限速模拟下只降码率不卡输入、不震荡、恢复平滑。 |

---

## 7. 不做的事项（反模式红线）

- 不在 Daemon 内部引入任何客户端状态机（active tab、foreground/background、viewport 等）。
- 不为控制面引入多套并行的连接管理入口（UI 层只消费 `AndroidConnectionService` 快照与发 typed intent）。
- 不在生产冷启动路径注入诊断或测试代码；所有验收均在独立测试套件或真实设备入口完成。
