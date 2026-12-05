# zterm Agent Rules

## Scope
- 本仓库是 **app-level repo**，当前主线是 `android/`
- `packages/cli/` 是独立 `zterm` remote CLI 表面；其 Windows、macOS、Linux 验收按 CLI 正式入口执行
- `../wterm` 是 fork runtime repo；移动端只依赖其发布后的 npm 包，不把 runtime 源码混入本仓库

## Truth Sources
- `android/docs/decisions/2026-10-24-cli-daemon-release-process.md`：CLI/daemon 发布单元、跨平台验收、next/latest 提升与回滚；执行状态见 `android/docs/goals/cli-daemon-release-plan.md`
- `packages/cli/README.md`：`zterm` 命令、共享配置、本地 tarball 安装和 CLI 当前验收状态
- `android/docs/decisions/2026-10-20-remote-cli.md`：remote CLI 架构、命令边界和平台阶段真源
- `android/docs/wiki/cli.md`：CLI、daemon launcher 与三 payload 分发的 worker-readable 入口
- `android/docs/spec.md`：产品范围与验收
- `android/docs/architecture.md`：模块边界、数据流、ownership
- `scripts/setup/ensure-tmux-session-path.sh`：宿主机 tmux session 标准路径（`~/.tmux/run`，即 `TMUX_TMPDIR`）的唯一配置脚本 owner；缺则声明、有则指向标准位置，不启动或关闭 tmux server
- `android/docs/audits/2026-07-02-architecture-boundary-remediation.md`：架构边界整改表；定义功能块 owner、允许/禁止职责、移除/分离/保留决策、防复发 gate
- `android/docs/decisions/2026-04-23-terminal-head-buffer-render-truth.md`：terminal server / buffer manager / renderer / UI shell 唯一真源
- `android/docs/decisions/2026-09-05-runtime-memory-truth.md`：代码核实的当前实现、用户确认的目标架构及待迁移差距；禁止把目标态冒充当前实现
- `android/docs/decisions/2026-08-07-opencode-transcript-mirror-truth.md`：opencode transcript 数据导出 / daemon 只读服务 / client 历史投影边界（独立于 mirror store；数据与控制分离；不写入 mirror/sparse buffer）
- `android/docs/dagpipe/README.md` 与 `android/docs/dagpipe/*.graph.json`：当前业务/执行 DAG 真源；feature/debug 先核图，再改实现
- `android/docs/dev-workflow.md`：执行顺序、验证门禁、证据要求
- `android/docs/loops/LOOP.md`：项目 recurring loop 治理入口；当前只启用 L1 report-only 初始化，不启用自动修复
- `android/docs/ui-slices.md`：页面级切片与文件 ownership
- `android/docs/daemon-mirror-test-plan.md`：daemon/tmux mirror 本地验证顺序（当前先 TUI `top` / `vim`，再手机）
- `.agents/skills/terminal-buffer-truth/SKILL.md`：terminal buffer/render/daemon mirror 门禁
- `android/docs/decisions/2026-10-30-android-rtc-send-flow-truth.md`：Android rtc-direct 本端发送队列投影、拥塞分类与文件下载 pacing 真源
- `android/task.md`：当前任务板
- `android/CACHE.md`：短期上下文
- `android/MEMORY.md`：长期经验
- `android/memory/index.md`：分层记忆索引；先读相关条目，再核对其 source_refs，L3/unreviewed 不等于运行态证明
- `android/note.md`：单 owner 项目探索与交接；并发探索使用任务独占 run notes。长期记忆与规则写入按全局授权和唯一 owner 执行
- `android/evidence/`：截图 / 命令输出 / APK / logcat

## Workspace Layout
- `android/`：当前 Android 客户端
- `mac/`：macOS Electron 客户端壳；当前可用切片与未完成能力见 `mac/docs/spec.md`
- `win/`：Windows remote-access 客户端 alpha；DAGPipe 真源为 `android/docs/dagpipe/windows-remote-access-client.graph.json`

## Hard Rules
- 不在本仓库复制或内嵌 runtime 源码
- runtime 问题改 `../wterm`，app 问题改 `zterm`
- 先审计节点笔记，再验证；无证据不宣称完成。有效证据直接复用，不重复确认/验证；只有代码、输入、配置、依赖、产物或必要环境变化，或证据缺失/冲突/过期，才重查受影响节点。
- 任务记录沿全局 `coding-principals`，复用现有 run notes；保留关键结果、原错和下一动作，不在项目 Skill 和文档中复制记录模板。
- 下游执行、重试、恢复、交接先读相关节点笔记与证据，不凭聊天上下文重建事实。
- Android APK / terminal / renderer / IME / session transport / OTA 任一影响真机行为的改动，必须先跑 `.agents/skills/zterm-mobile-dev/SKILL.md` 的 Android L5 真机硬门禁；单测、`vitest`、`tsc`、`daemon:mirror:close-loop`、本机 `dev` 浏览器或 local daemon preview 都不能冒充真机交付。缺 emulator/15T 截图、logcat、buildNumber 或 OTA/安装态证据时，按 `UNVERIFIED`/`INCOMPLETE` 处理。
- Windows、macOS、Linux 的 `packages/cli` 验收分别使用安装后正式 `zterm` 入口；Android L5 不是 CLI 的前置，CLI 通过也不能替代 Android 产品真机验收。
- 功能交付必须有对应产品的真实入口证据。Android 真机行为按 mobile skill 完成 emulator/真机验收；Mac/Windows GUI 用对应真实客户端；CLI 用安装后的 `zterm`。白盒、mock、编译和静态图不能替代适用的黑盒验收。纯文档或未被调用代码的移除若不改变产品行为，只做针对性检查，不制造设备交付。
- 每次开发 / 修复 / 重构先审计本任务节点笔记；已记录且未失效的事实不重复读取/推导，再读受影响架构真源，再读代码：
  - 先读 `android/docs/architecture.md`
  - 再读 `android/docs/audits/2026-07-02-architecture-boundary-remediation.md`
  - 再按任务域读对应 decision / DAGPipe graph / skill
  - 然后才读代码定位实现点
- 改代码前必须写清楚“本次方法如何对应架构”：
  - 属于哪条 DAGPipe 业务/执行图
  - 唯一 owner 节点/owner 是谁
  - 当前缺口是 **补链 / 修图 / 物理移除 / 显式兼容保留** 哪一类
  - 必跑 gate 是什么
- 未完成上述架构映射前，不得直接改实现代码；禁止靠 grep 命中点直接补 patch。
- 排障、审计或追踪 TS/JS 调用关系时，从已知函数继续找被调用方优先用全局 `nn-code` skill（`nn-code calls` 一次取 `nodes/edges/unresolvedCallsites`），不默认多轮 rg/sed 逐层展开；再按返回的 `declSpan`/`callsiteSpan` 精读必要源码。优化衡量覆盖整个模型调用过程（组织命令、等待结果、下一轮推理），不只比较命令耗时；`unresolvedCallsites` 不猜成已解析，能力缺口沿该 skill 报告。
- 客户端目标及迁移状态以 `android/docs/decisions/2026-09-05-runtime-memory-truth.md` 为准；旧架构文档中的 implemented/active 只描述原切片，不证明新目标完成。
- UI 解耦验收必须追踪 slot 下游实现：页面/视图只投影 snapshot 与发出 typed intent；route、session、文件 I/O、media lifecycle 由对应业务 owner 持有。单纯移除组件 import 或增加 render callback 不算业务解耦。
- terminal 链路必须先更新 docs / AGENTS / skill，再补测试，再改代码
- terminal 链路必须保持 `server / buffer manager / renderer / UI shell` 独立，禁止越层漂移
- daemon / buffer manager / renderer 都必须遵守 **读写解耦**：写侧只维护本层真相，读侧只读取当前真相；**请求不得触发上游同步策略**
- daemon 只关心 `tmux -> mirror store`，**不关心也不能关心任何客户端逻辑/状态**；client buffer manager 只关心 `daemon -> local sparse buffer + visible-range gap repair`，**不持有 renderer follow/reading/renderBottomIndex**
- 窄例外：显式 `terminal-snapshot-request` 预览可对精确 `{ backend, stableId }` 做一次请求局部的一次性源捕获，读取前后校验同一 native target，结果进入 detached 状态并交给 snapshot serializer；现有或缺失 live mirror 都返回新帧。该路径不得改写 live mirror，也不得 attach、input、resize、createSession、启动 capture timer 或取 lease。其他 buffer 读取保持只读，连续同步调度不变。
- daemon mirror 与正文发布分离：`daemon.mirror_store` 只维护 canonical mirror truth；per-subscriber `buffer-sync` pending/backpressure/head/frame-split 唯一 owner 是 `daemon.buffer_publisher`，mirror runtime 不得重放发布语义
- Herdr adapter 是唯一显式 history/live 分层例外：history tail truth 来自官方 `pane read --source recent --lines N`，canonical frame 只做 live visible tail overlay；该合并只能在 `herdr-backend-runtime` adapter 内完成，mirror store 不得再拆第二语义，不得把 1000 行 history 放进 33ms capture loop
- renderer 是唯一可见窗口真相：只负责 `follow / reading / renderBottomIndex / visible range`；有 gap 先画空白，占位后等 buffer patch 按行/区间重刷
- 一个带 `frameChunkCount > 1` 的 `buffer-sync` 是一个不可分割的 authoritative frame；`resource.client_buffer_frame_assembly` 是独立于 `resource.client_sparse_buffer` 的必需 per-session resource，先按 frame identity 暂存并验证 `[frameStartIndex, frameEndIndex)` 完整连续覆盖，再经唯一注册 edge 一次性 apply 和触发一次 renderer commit。frame rejection 必须保存 exact frame repair range；只有 repair 请求实际写入 wire 才把 `pending` 改为 `dispatched`，每个 revision 最多 dispatch 一次。禁止把 assembly resource 设为 optional，禁止逐 chunk 发布新旧混合 body、禁止缺 chunk 时提升 local revision、禁止旧/冲突 frame 覆盖已发布 truth
- terminal transport/session 也必须解耦：**client session / active tab / foreground-background / viewport / reconnect 心智只属于客户端**；daemon 只允许持有物理 transport、自身 mirror、自身 tmux truth；inactive tab 只停取数，不得关闭客户端 session / transport 真相；foreground/background/tab switch 不得 fresh recreate transport
- Android 原生发送流控：`transportFlow` 是 typed flow observation（`nativeBufferedBytes + serviceQueuedBytes + backpressured`）；高低水位 128KiB/64KiB 只写在 `AndroidConnectionService.java`；OPEN 拥塞不重连，真正断连才交 recovery owner；旧 generation callback 不得更新新连接；JS `bufferedAmount` 是异步投影，不是硬流控；文件下载每次 dispatch 前检查 transport identity 和背压，`sendChunk` 须 await；详见 `android/docs/decisions/2026-10-30-android-rtc-send-flow-truth.md`
- daemon transport detach/close 只释放对应 physical subscriber；最后一个 subscriber 消失时，terminal runtime 必须释放该 mirror 的 daemon-owned buffer/input/timer 资源，但不得调用 `tmux kill-session`。同一 tmux target 仍有其他 attach 时必须保留 mirror 与其他 subscriber；`bodySubscribed=false` 仍是物理连接，不触发 zero-subscriber release。
- mux 物理 transport 完成 `mux-hello` 后只允许 `TerminalMuxServerFrame` / `TerminalMuxClientFrame`：target 控制事实只能走 `mux-target-message`，session 业务只能走 `mux-channel-message` / `mux-channel-binary`。禁止任何 owner 向已协商 mux 的物理 transport 裸发 `BridgeServerMessage`；物理 sender 类型必须显式接受协议 wire-frame union，禁止 `as unknown as` 绕过类型锁。
- mux channel open 必须原子：target 控制事实发布失败时，mux lifecycle owner 必须删除 channel registry、关闭 subscriber、发送显式 `mux-channel-closed` error，并禁止进入 attach。禁止空 catch、保留未 attach 的 phantom channel、或让业务 channel 错误污染控制线。
- Android 原生 mux 通道重开后的快照归属见 [DAGPipe Android client boundaries](android/docs/dagpipe/README.md)。
- terminal transport close 必须保留 typed 区分：whole-transport shutdown（物理 V1 mux/WS 终止）向 active subscriber 传播 terminal-owned `TRANSPORT_CLOSED`，peer `mux-channel-closed` 仍保持 `TERMINAL_CHANNEL_CLOSED`；同一 subscriber 只接收一次终态错误，禁止把 transport 终止降级成 reason 字符串后由下游重建 code。
- daemon/server 禁止持有任何客户端状态机或客户端身份真相：
  - 禁止 `logical client session`
  - 禁止 `clientSessionId` 成为 daemon 内部真源
  - 禁止 `readyTransportId / session transport token / attach-resume state machine`
  - 禁止 `active tab / foreground / background / viewport / width mode / pane` 进入 daemon 真相
  - 若 wire 上暂时存在相关字段，只允许作为**兼容入参/透传字段**，不得在 daemon 内部成为状态 owner
- 多客户端必须以 daemon 无客户端心智为前提：
  - 多个客户端/多个 transport 可以并行订阅同一 tmux mirror
  - daemon 不负责协调哪个客户端 active、不负责客户端去重、不负责客户端恢复策略
  - daemon 只维护 tmux truth、mirror truth、物理连接与基础读写接口
- terminal 宽度模式必须显式区分：
  - `adaptive-phone`
  - `mirror-fixed`
- `adaptive-phone` 必须由 daemon 唯一 adaptive width lease owner 处理：记录客户端 `{ cols, heartbeatAt }`，按 active adaptive holders 聚合最窄 cols，并只在该 owner 内执行 `resize-window -x <cols>` 让 tmux 真实重排
- adaptive lease owner 之外不得执行 `resize-window`、读写 `window-size`、写 `@zterm_adaptive_width_*`、修改 tmux option、或根据 foreground/background/viewport/UI 状态恢复/改写 tmux geometry；最后一个 adaptive holder 消失时，lease owner 必须恢复/释放本轮 tmux width ownership
- daemon 请求 tmux 重排后不得自写 mirror truth；`mirror.rows/cols/bufferStartIndex/bufferLines/cursor` 仍只能来自 tmux capture/readback
- `mirror-fixed` 下，client viewport / IME / 容器宽度变化**不得**改写 daemon mirror / tmux 宽度；renderer 只能裁切和横向平移
- `mirror-fixed` 的手势归属按 terminal decision 与 `terminal-buffer-truth`：横向 pan 生效时不得与 tab swipe 争用；没有 pan 链时不得仅因模式名禁用唯一横向交互出口
- 远程窗口串流必须严格遵守「容器避让 / 视频渲染 / 触控坐标映射」三层解耦（详见 `.agents/skills/remote-window-streaming-operators/SKILL.md`）：外层容器只管底部 Dock 的 `paddingBottom` 且在 IME 弹收期间保持稳定，不得改变视频容器高度触发缩放漂移；`panY` 仅在 IME 弹起时按净键盘增量平移，不得重复扣减 `paddingBottom`；触控坐标映射只基于可见媒体节点实时 DOM 矩形输出归一化坐标，宿主端 `zterm-media-rs` 对 `app-window` 按实时窗口边界还原点击坐标，严禁依赖客户端缩放前的陈旧 `windowBoundsTopLeftPx`
- Session preview 唯一真源是 `android/docs/goals/multiscreen-junction-preview-plan.md`：全尺寸窗格组成 coordinate-keyed lattice，手机屏幕是取景框；点击边缘格只平移 focus，不移动 session，不切 active shell。抽屉在 preview open 时只替换 focus cell，空格/stale 显示 `+`，长按只改该格，旧 `zterm:session-preview-selection:v1` 不迁移也不读写。竖屏/横屏/宽屏由 `junction-preview-layout.ts` 单一 owner 推导；preview 只能订阅当前可见且有 session 的格，禁止 scale、第二解析器、transport/resize/reconnect/buffer side effect。
- macOS `ZTerm Daemon.app` 与 `ZTerm.app` 构建与安装签名硬底线：严禁使用临时签名（`codesign --sign -` / ad-hoc）或临时绕过规则构建、签名或安装 daemon 与 Mac app。所有 macOS `.app` 签名必须使用本机 Keychain 持久化签名证书（按 `ZTERM_MAC_SIGN_IDENTITY` → `Apple Development: ...` → `ZTerm Local Code Signing` 顺序解析），缺失有效证书时立即报错停止，严禁回退到 ad-hoc 签名；签完后须用 `codesign --verify --deep --strict` 且确认 `codesign -dv` 不含 `Signature=adhoc`。
- 不提交大批 evidence / 构建物 / node_modules
- MemPalace / 本地搜索只允许代码、文档、项目记忆、local skill 等源文件；`wing=zterm` 必须通过 `scripts/mempalace-mine-zterm.sh` 生成安全语料后再 mine，禁止直接索引仓库根目录；生成物、构建物、release/update 包、evidence、缓存目录、依赖目录不得进入搜索语料或本地搜索结果

## Build Defaults
- 根目录命令应代理到 `android/`
- Android 原生工程路径：`android/native/android`
- npm 依赖真源：发布后的 `@jsonstudio/wtermmod-*`
- 新 APK 交付必须同步 OTA。构建/发布流程唯一执行入口为 `pnpm --dir android run build:android`；具体步骤、授权范围及包身份验证见 mobile skill。该入口会分配 buildNumber、构建 normal/rollback APK，并写入本地 OTA；不能把它当只读 build 检查。
- 纯审计/文档修复不 bump、不构建 APK、不发布。已授权的新版本交付需同时证明包、安装态与适用 OTA 通道；没有发布授权时先完成可审阅变更与适用检查，再报告发布缺口，不能宣称已交付。
- 设备端 OTA 检查的是 daemon 的 `~/.zterm/updates/latest.json`（及公网 Relay `latest.json`）；手工 `adb install` 只影响单台设备，不替代 OTA 发布
- **发布 OTA 不等批准**：Android 代码/构建改动在通过适用门禁与验证后，直接执行本机及 Relay 公网 OTA 发布（`ZTERM_PUBLISH_RELAY=true`），无需再次向用户请求发布确认
- Android 真机交付口径按 `.agents/skills/zterm-mobile-dev/SKILL.md` 执行；没有 online ADB 真机或 Android Emulator 的 L5 smoke、截图与 logcat 落点，不能报告“已修复/已交付”。
