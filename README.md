# zterm

zterm 是一个持久化跨机智能体运行时（Persistent Multi-Machine Agent Runtime）与跨平台远程终端、远程窗口/桌面串流工作台。它通过统一的 Relay 控制面、多路径直连/穿透数据面，以及纯 Rust 编写的轻量守护进程（`zterm-daemon-lite`）与媒体引擎（`zterm-media-rs`），把 Android、macOS、Windows、HarmonyOS、iOS、Linux 服务器和命令行 AI Agent 连接到同一个持久工作空间。

> 架构边界说明：终端核心运行时源码位于独立的纯 Rust 仓库 `../wterm`，本仓库不复制也不内嵌其源码。各端客户端直接消费 `TerminalRenderBufferProjection`，不再依赖 `@jsonstudio/wtermmod-*` npm 包。

---

## 整体架构概览

```text
  Android / macOS / Windows / HarmonyOS / iOS (早期骨架) / zterm CLI
        │                                               │
        │  控制面（登录、目录、ICE 候选、心跳、租约）     │  数据面（终端行流、H.264 视频、RTP Opus 音频、文件块）
        ▼                                               ▼
  Relay / Signaling ─────────────────────────►  LAN -> UDP direct -> rtc-direct -> Tailscale -> rtc-relay
                                                        │
                                                        ▼
                                     Rust zterm-daemon-lite  (+ zterm-media-rs)
                                                        │
                                                        ▼
                                tmux / PTY / WezTerm / Herdr / Desktop / Android Host
```

---

## 核心功能（What It Does）

### 1. 持久化多主机终端工作台
- 多主机管理、多 Tab 并发、自适应单栏/多栏（Single / Multi-pane）工作区布局与自由面板拖拽。
- 基于 `TerminalRenderBufferProjection` 的稀疏滚动缓冲区（Sparse Rolling Buffer）与可见区缺口修补（Gap Repair），断线重连保留有效历史缓存，不清空本地状态。
- 后台离线定时发送（Schedule）：任务由 daemon 持久化并在客户端离线期间按 `nextFireAt` 准时向指定 `tmux` 会话发送指令。
- 移动端增强交互：折叠快捷条（方向键、Esc、Tab、Ctrl、系统键盘切换）、悬浮球快捷文本列表（添加/排序/编辑一键注入）以及多端共享布局（详见 [`docs/goals/shared-pane-workspace.md`](docs/goals/shared-pane-workspace.md)）。

### 2. 低延迟远程窗口与桌面串流
- WebRTC H.264 远程画面串流（Baseline CBR 低延迟路径、60fps 能力、自适应 QoS 与零黑屏恢复）。
- 归一化触控/鼠标/键盘坐标映射：外层容器在输入法弹起时保持稳定高度，不产生跳变或缩放漂移；`zterm-media-rs` 依据宿主实时窗口边界还原点击坐标。
- 画中画（PiP）与跨 Tab 悬浮预览小窗，支持远程唤醒与远程解锁协议（`remote-window-unlock-*`）。
- 双向音频链路：宿主到客户端通过 WebRTC RTP Opus（`HostAudioHub`）传输远端音频；客户端到宿主通过 `zterm-virtual-mic` 透传语音输入。

### 3. 内置 Android 被控端（Android Host / Android Daemon）
- `com.zterm.android` 内置交叉编译的 Rust `libzterm_daemon_lite.so`，无需额外服务器即可作为被控端运行（设计规范见 [`android/docs/design/2026-12-25-android-host-daemon-spec.md`](android/docs/design/2026-12-25-android-host-daemon-spec.md)）。
- 三档权限模型：
  - Tier 0 标准档：`MediaProjection` + `AccessibilityService`（自动辅助/解锁支持）。
  - Tier 1 增强档：原生 `Shizuku` UserService / 无线 ADB `app_process`。
  - Tier 2 Root 完整档：`su` 即时拉起与全系统能力（熄屏唤醒、锁屏画面与受开关门控的文件访问）。

### 4. 跨机 File Hub 与 Clipboard Hub
- 支持断点续传与 SHA-256 校验的文件传输：控制协议锁定 16 KiB 分片与 8 分片累积 ACK 滑动窗口；桌面端文件中心支持原始 HTTP 二进制分块流式传输。
- 图片直发会话：移动端选择图片后传输到目标 daemon，统一转为 PNG 写入宿主剪贴板，并在目标会话执行 `Ctrl+V`。
- 统一 File Hub 列表、排序、编辑与批量清理，支持经 Relay 或直连在手机、桌面、服务器与 Agent 间中继文件。

### 5. 跨机 CLI 与 AI Agent 运行时（`@jsonstudio/zterm-cli`）
- `zterm exec`：无交互远程命令执行，透传真实 `stdout` 与退出码。
- `zterm slot`：不限数量的持久化槽位绑定（`device + daemonHostId + session`），断线与重启后保持稳定逻辑身份。
- `zterm session`：远程 `tmux` 会话 CRUD（list / create / rename / delete）。
- `zterm app`：跨机消息与文件投递（基于 `/app` 网关与多端点回退），配合持久化发件箱（Transactional Outbox）与明确回执状态。
- `zterm skill install`：一键安装随 CLI 分发的 Agent Skill。
- `remote-cu-*`：为远程桌面/移动宿主暴露 Agent Computer Use 控制协议。

### 6. 多平台 OTA 更新与回滚
- Android：`latest.json` 清单 + 主 APK + 预置回滚包（`zterm-<version>.1.apk`），按单调 `versionCode` 契约校验 SHA-256 与大小。
- macOS：`mac-latest.json` + Keychain 签名的 `zterm-mac-<version>-arm64.tar.gz`，自动保持版本单调递增。
- HarmonyOS：`harmony-web-latest.json` + `zterm-harmony-web-<version>.zip` 自动 Web-OTA 更新，带 SHA-256 校验与启动崩溃自动回滚。

---

## 重点架构特点（Key Highlights）

1. **控制面与数据面分离（Control Plane / Data Plane Separation）**
   身份认证、Relay 目录、ICE 候选、心跳与策略裁决走控制面；终端行流、视频帧、音频包与文件块走数据面。控制面重连不会中断健康的数据面连接。
2. **五级多路径穿透与凭据域隔离（ICE & Multi-Path NAT Traversal）**
   严格按 `LAN -> UDP direct -> rtc-direct -> Tailscale -> rtc-relay` 优先级选择传输路径；Relay `signalToken` 与 daemon `authToken` 严格隔离，避免凭据混用与重放风险。
3. **流多路复用与队头阻塞隔离（Stream Multiplexing & HoL-Blocking Isolation）**
   握手 `mux-hello` 完成后，物理连接仅允许承载 `TerminalMuxServerFrame` / `TerminalMuxClientFrame`，区分整条连接断开（`TRANSPORT_CLOSED`）与单通道关闭（`TERMINAL_CHANNEL_CLOSED`）。
4. **单写者权威真源与 CQRS 读投影（Single-Writer Authority & CQRS Projection）**
   严格单向数据流：`tmux -> daemon.mirror_writer -> daemon.mirror_store -> daemon.buffer_publisher -> client_buffer_frame_assembly -> client_sparse_buffer -> renderer_window -> DOM renderer -> UI shell`。daemon 不持有客户端 tab、前后台、视口或宽度模式状态。
5. **租约与栅栏令牌（Lease & Fencing Token）**
   所有排他跨机资源（`adaptive-phone` 宽度控制、`remote-window` 输入控制权、活跃传输 generation、`AppLeaseEntry`）均基于本地单调时钟 TTL 与递增 generation 栅栏，旧持有者无法覆盖新状态。
6. **有界背压与流控（Backpressure & Credit-Based Flow Control）**
   `daemon.buffer_publisher` 独占每订阅者 `pending-latest`、范围折叠、背压迟滞与超大帧拆分；Android 原生 `AndroidConnectionService.java` 独占 128KiB/64KiB 水位线，避免拥塞触发误重连。
7. **纯 Rust Daemon 与声明式策略分离（Single PDP / PEP Separation）**
   核心策略与状态迁移收敛到 `zterm-network`、`zterm-terminal` 与 `packages/daemon-lite`（由 AppSDK Table Engine 与 `pipeline_runtime` 治理），各端 UI、handler 与执行器仅作为哑 PEP 消费决策结果。

---

## 各平台现状说明（Platform Matrix）

下表区分“已可构建发布能力”与“Alpha / 骨架阶段”，避免把目标设计误读为已发布功能：

| 平台 / 组件 | 角色 | 当前阶段 | 技术栈 | 标准发布产物 | 更新方式 | 构建入口 |
| --- | --- | --- | --- | --- | --- | --- |
| Android (`android/`) | 主控端 + 被控端 | 主线（Primary） | Capacitor + React + Java + `libzterm_daemon_lite.so` | `zterm-<ver>.apk`、`latest.json`、`zterm-<ver>.1.apk` | APK OTA + 回滚包 | `android/scripts/build-android-debug.sh` |
| macOS (`mac/`) | 主控端 + 被控端（搭配 daemon/media） | 可用（Desktop） | Electron + React + Rust `zterm-hotkey-tap` | `zterm-mac-<ver>-arm64.tar.gz`、`mac-latest.json` | Keychain 签名包 + OTA | `mac/scripts/publish-mac-update.sh` / `scripts/release.sh` |
| Windows (`win/`) | 主控端 | Alpha | Electron + React + `@zterm/desktop-gateway` | `ZTerm-<ver>-x64.exe`（NSIS） | 安装包覆盖升级 | `pnpm --dir win run package:installer` |
| HarmonyOS (`harmony/`) | 主控端 | 可用（需 DevEco 签名 HAP） | ArkUI Stage + ArkWeb（复用 React/终端逻辑） | `zterm-harmony-web-<ver>.zip`、`harmony-web-latest.json`（及可选 `.hap`） | Web-OTA 自动更新（HAP 需独立签名安装） | `harmony/scripts/build-hap.sh`、`harmony/scripts/publish-web-ota.mjs` |
| iOS (`ios/`) | 主控端 | 早期骨架（Skeleton） | Capacitor + Swift + `@zterm/ios-host` | 暂无标准发行包 | 规划中 | `pnpm --dir ios run type-check` |
| Daemon (`packages/daemon-lite/`, `rust/bins/zterm-media-rs/`) | 跨机服务端 / 媒体引擎 | 主线（Pure Rust） | Rust（Tokio + WebRTC + PTY + Media） | `zterm-daemon-<ver>-darwin-arm64.tar.gz`、`linux-x64.tar.gz`、`win32-x64.zip` | 独立归档升级（macOS 经 `scripts/deploy-mac-daemon.sh`） | `scripts/release.sh build --targets daemon-*` |
| CLI (`packages/cli/`) | 命令行 & Agent 入口 | 主线（Public npm） | TypeScript / Node.js >=22 | `jsonstudio-zterm-cli-<ver>.tgz`（`@jsonstudio/zterm-cli`） | npm / `zterm upgrade` | `pnpm --dir packages/cli run pack:release` |

各平台补充说明：

- **Android**：仓库主力客户端，覆盖 6 种连接路径、终端渲染、远程窗口/音频、File Hub、定时任务以及内置三档权限 Android 被控端。影响设备行为的改动需通过真机或模拟器验收（参见 `.agents/skills/zterm-mobile-dev/SKILL.md`）。
- **macOS**：桌面端 Electron 应用与原生 `zterm-hotkey-tap` 辅助程序；所有可分发 `.app` 与 daemon 二进制必须使用真实 Keychain 证书签名（`Developer ID Application` -> `Apple Development` -> `ZTerm Local Code Signing`），严禁 ad-hoc 签名。
- **Windows**：目前为 `0.1.0-alpha.1` 远程访问客户端 Alpha，提供 NSIS 安装包构建与校验脚本（`win/scripts/verify-windows-package.mjs`）。Windows 被控端能力由 `zterm-daemon-lite.exe` 与 `zterm-media-rs.exe` 承载。
- **HarmonyOS**：与 Android 共享同一套 React 终端逻辑和版本号（通过 `harmony/scripts/sync-version.mjs` 同步）。原生外壳 HAP 需在 DevEco Studio 6.1.1（API 24）中签名构建；日常前端与逻辑升级通过 `harmony-web-latest.json` Web-OTA 自动完成，带 SHA-256 校验与崩溃回滚。
- **iOS**：目前仅包含基础 Capacitor 工程壳、原生桥接契约与测试，尚未纳入标准 GitHub Release 产物矩阵。
- **Daemon（历史说明）**：早期 Node.js npm 版 `@jsonstudio/zterm-daemon`（含 Node 22 / ABI 127 原生依赖）曾发布在历史 release（如 `v0.1.3.3232`）中；当前源码主线已演进为纯 Rust `zterm-daemon-lite` 与 `zterm-media-rs`，无需目标机器预装 Node 22 ABI 127 运行时。

---

## 快速开始与安装

完整零基础多平台安装与兼容说明见 [`docs/install-from-zero.md`](docs/install-from-zero.md)。

### 安装 CLI（npm 公共源或 Release 归档）

要求 Node.js >=22：

```bash
npm install -g @jsonstudio/zterm-cli
zterm --version
zterm skill install
zterm login
zterm list
```

常用操作：

```bash
# 绑定持久化槽位
zterm slot set 1 --device <device-id> --session main

# 无交互执行远程命令并保留真实退出码
zterm exec 1 -- uname -a

# 管理远程 tmux 会话
zterm session list --device <device-id>
zterm session create --device <device-id> work --cwd ~/code
```

### 统一配置与 tmux Socket 约定

所有客户端 CLI 与 daemon 共享配置文件：

```text
~/.zterm/config.json
```

推荐在 macOS/Linux 上统一 `tmux` socket 目录，确保 daemon 与终端工具看到同一组会话：

```bash
mkdir -p "$HOME/.tmux/run"
chmod 700 "$HOME/.tmux/run"
export TMUX_TMPDIR="$HOME/.tmux/run"
```

### 从 GitHub Release 安装各端产物

下载对应平台的标准归档与 `SHA256SUMS.txt` 后，先校验完整性：

```bash
sha256sum -c SHA256SUMS.txt --ignore-missing
```

```bash
# macOS ARM64 独立 Rust daemon
tar -xzf zterm-daemon-<ver>-darwin-arm64.tar.gz

# Linux x64 独立 Rust daemon
tar -xzf zterm-daemon-<ver>-linux-x64.tar.gz

# Windows x64 独立 Rust daemon (PowerShell)
Expand-Archive -Path zterm-daemon-<ver>-win32-x64.zip -DestinationPath .\zterm-daemon

# Android APK
adb install -r zterm-<ver>.apk
```

---

## 标准 Release 流程与产物规范

本仓库通过 [`scripts/release.sh`](scripts/release.sh)（底层入口 [`scripts/release/release.mjs`](scripts/release/release.mjs) 与声明式契约 [`scripts/release/release-contract.mjs`](scripts/release/release-contract.mjs)）和统一的 GitHub Actions 工作流 [`.github/workflows/release.yml`](.github/workflows/release.yml) 固化每次发版的标准产物与校验闭环。

> 历史工作流 `.github/workflows/android-release.yml` 已标记为 Legacy，仅供兼容性保留，新发版请统一使用 `.github/workflows/release.yml` 与 `scripts/release.sh`。

### 标准产物清单

每次标准 Release 自动生成并校验以下文件（均记录在 `release-manifest.json` 与 `SHA256SUMS.txt` 中）：

- `jsonstudio-zterm-cli-<cliVersion>.tgz`
- `zterm-daemon-<daemonVersion>-darwin-arm64.tar.gz`（含 `zterm-daemon-lite`、`zterm-media-rs`、`daemon-release-meta.json`）
- `zterm-daemon-<daemonVersion>-linux-x64.tar.gz`（含 `zterm-daemon-lite`、`daemon-release-meta.json`）
- `zterm-daemon-<daemonVersion>-win32-x64.zip`（含 `zterm-daemon-lite.exe`、`zterm-media-rs.exe`、`daemon-release-meta.json`）
- `zterm-<androidVersionName>.apk`、`latest.json`（及可选回滚包 `zterm-<androidVersionName>.1.apk`）
- `zterm-mac-<macVersionName>-arm64.tar.gz`、`mac-latest.json`（必须真实 Keychain 签名）
- `ZTerm-<winVersion>-x64.exe`
- `zterm-harmony-web-<androidVersionName>.zip`、`harmony-web-latest.json`（及可选已签名 `.hap`）
- `release-manifest.json`（schema: `zterm.release-manifest/v1`）
- `SHA256SUMS.txt`

### 本地命令行入口

```bash
# 1. 发版前检查（版本对齐、工具链、git 工作树、Keychain 签名证书、gh 登录态、tag 冲突）
pnpm run release:preflight -- --json

# 2. 按 profile 或指定 target 构建并暂存（自动输出 release-manifest.json / SHA256SUMS.txt / release-notes.md）
./scripts/release.sh build --profile local-mac --out dist-release/mac
# 可选 profile: full | local-mac | ci-common | ci-linux | ci-darwin | ci-win

# 3. 合并多平台构建产物（发现同名不同 SHA-256 自动 Fail-Closed 阻断）
./scripts/release.sh merge --in dist-release/common --in dist-release/linux --in dist-release/win --in dist-release/mac --out dist-release/merged

# 4. 校验完整性、SHA-256、OTA 清单交叉一致性和归档内部必要文件
pnpm run release:verify -- --dir dist-release/merged --profile full

# 5. 先 dry-run 核对上传清单，再发布草稿（默认 --draft，只有显式传 --publish-live 才会公开）
pnpm run release:publish -- --dir dist-release/merged --tag v0.1.6.3796 --dry-run
pnpm run release:publish -- --dir dist-release/merged --tag v0.1.6.3796 --draft
```

### GitHub Actions 一键发版与必需 Secrets

触发 `.github/workflows/release.yml`（`workflow_dispatch` 或推送 `v*` tag；推送 tag 默认创建 Draft Release 供人工核验后公开）：

- 并行构建 CLI + HarmonyOS Web-OTA、Linux x64 daemon、Windows x64 daemon & NSIS 安装包、Android APK、以及经 Keychain 签名的 macOS 产物。
- 汇总合并、运行 `release.mjs verify`、上传 `zterm-release-bundle-<tag>` workflow artifact 并发布 GitHub Release。
- macOS 签名（`daemon-darwin-arm64` 与 `ZTerm.app`）强制 Fail-Closed，需在 GitHub 仓库 Secrets 中配置：
  - `MAC_SIGN_P12_BASE64`：签名证书 `.p12` 的 Base64 内容
  - `MAC_SIGN_P12_PASSWORD`：`.p12` 导出密码
  - `MAC_SIGN_IDENTITY`（可选）：显式指定证书名称

---

## 仓库目录结构

```text
zterm/
├── android/                  # Android 客户端（主力）与构建/OTA/历史发布脚本
├── mac/                      # macOS Electron 客户端与 Keychain 签名打包脚本
├── win/                      # Windows Electron Alpha 客户端与 NSIS 打包脚本
├── harmony/                  # HarmonyOS Stage/ArkWeb 客户端、HAP 与 Web-OTA 脚本
├── ios/                      # iOS Capacitor 早期骨架工程
├── packages/
│   ├── cli/                  # @jsonstudio/zterm-cli 跨平台命令行与 Agent 入口
│   ├── daemon-lite/          # Rust zterm-daemon-lite 守护进程（AppSDK 治理）
│   ├── desktop-gateway/      # 桌面端共享网关契约与实现
│   ├── ios-host/             # iOS 宿主契约包
│   ├── runtime-contracts/    # 跨端运行时契约
│   └── shared/               # @zterm/shared 共享投影、协议与纯算子
├── rust/
│   ├── crates/               # zterm-network、zterm-terminal、zterm-webrtc、zterm-protocol 等
│   └── bins/                 # zterm-media-rs、zterm-hotkey-tap
├── docs/                     # 跨平台设计、安装指南与目标规划
├── scripts/
│   ├── release.sh            # 标准 Release 统一 CLI 入口
│   ├── release/              # 发布契约、编排器与隔离单测
│   └── check-*.mjs           # 仓库布局、策略与实证治理门禁
├── .agents/                  # 项目级 Agent Skill（verify-zterm、zterm-* 等）
├── .github/                  # CI、CLI 平台矩阵、Empirical Nightly 与统一 Release 工作流
├── AGENTS.md                 # 仓库架构红线与协作规范
├── package.json              # 根工作区与发布命令入口
└── pnpm-workspace.yaml
```

---

## 开发与验证命令

安装依赖（需预先安装 Rust 与 `wasm32-unknown-unknown` target：`rustup target add wasm32-unknown-unknown`）：

```bash
pnpm install
```

常用验证：

```bash
pnpm run verify:local                  # 治理、布局、零手写策略与发布契约单测
pnpm run test:repo-layout              # 仓库目录边界门禁
pnpm run test:release-contract         # 标准发布脚本与清单校验单测
pnpm --dir android run type-check
pnpm --dir mac run type-check
pnpm --dir win run type-check
pnpm --dir packages/cli test
```

---

## 真源索引（Source Of Truth）

- [`AGENTS.md`](AGENTS.md)：仓库 6 条架构红线、工作流与安全底线
- [`android/docs/architecture.md`](android/docs/architecture.md)：模块、资源边界与单向数据流
- [`android/docs/decisions/2026-09-05-runtime-memory-truth.md`](android/docs/decisions/2026-09-05-runtime-memory-truth.md)：当前实现与目标架构真相分离
- [`android/docs/decisions/2026-10-24-cli-daemon-release-process.md`](android/docs/decisions/2026-10-24-cli-daemon-release-process.md)：CLI 与 npm daemon 独立发布规范
- [`android/docs/decisions/chips-truth-index.md`](android/docs/decisions/chips-truth-index.md)：策略芯片真相索引
- [`docs/install-from-zero.md`](docs/install-from-zero.md)：零基础多平台安装指南
- [`docs/goals/shared-pane-workspace.md`](docs/goals/shared-pane-workspace.md)：跨平台多窗格工作空间规划
