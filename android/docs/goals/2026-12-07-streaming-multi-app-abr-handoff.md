# ZTerm 远程串流多应用拼图、单编码矩形共享与自适应带宽诊断交接文档

更新时间：2026-12-07
工作区（独占 worktree）：`/Volumes/extension/playground/zterm/virtual-mic-20261128`
当前分支：`feat/mac-multi-app-tiled-stream`（基于 `origin/main` `a56895a0`）

## 1. 用户核心需求总结

1. 客户端网络协议自检与静默诊断（已完成并合并 PR #328，`a8a56e9c`）
   - Mac 客户端内置 4 项协议自检（Relay HTTPS、WebRTC IPv4 STUN、WebRTC IPv6 UDP、Relay TURN 分配）及连接历史记录。
   - 静默落盘到客户端本机 `~/.zterm/mac-client-diagnostics.json`，远端可直接静默读取。
   - 实测结论（MacBook Air `100.86.84.63`）：4 项探针全部通过（TURN 分配 `159.75.134.56`，79ms，串流 RTT 23–24ms）；先前卡顿根因是起播直接请求 8.2–10 Mbps，超过当前链路约 3 Mbps 实际承载上限，导致起播前 20–30 秒出现 60%–79% 丢包和 700–947ms 缓冲膨胀，降到 3.0 Mbps 后瞬时丢包即回落到 0%。

2. 慢启动起播与温和上探（已完成并合并 PR #329，`a56895a0`）
   - 共享 ABR 算子新增 3.0 Mbps 慢启动上限（`REMOTE_WINDOW_SLOW_START_BITRATE_CAP_BPS`），非原画/非手动锁定码率时从 3.0 Mbps 起播，链路稳定后再温和上探。

3. Mac 单应用模式、多应用并列拼图与行优先单矩形编码（当前分支已实现并双端部署，待提交合并与真机联调验收）
   - 宿主机默认分辨率（如 3840x2265 / 3840x2160）下，待串流应用按第一排优先顺序摆放（第一排摆满再摆第二排）。
   - 每次编码只捕获包含已选应用的最小外接矩形（`SCStreamConfiguration.sourceRect`）：
     - 仅单端看 1 个应用时，只编码该应用的最小矩形。
     - 选多个应用（最多 6 个）时，把它们并列拼在一起通过同一路视频流传输，布局内未选中的空位用纯黑遮罩填充，其余区域不传。
     - 点击画面中不同应用区域时，宿主机 `input_dispatch.rs` 自动切换键盘/输入法焦点到被点击的应用。
   - 应用级全屏记忆：针对 Rex、Tmux、iTerm2 等需要全屏操作的应用，用户点击该应用的「全屏」按钮后，客户端通过 `localStorage`（`zterm:mac-rw-fullscreen-apps:v1`）记住该应用名称，下次选中该应用时自动按全屏可用桌面尺寸串流，断开后仍自动恢复窗口原位置与尺寸。
   - 多端共享单编码矩形（后续演进目标）：当手机与电脑同时连接串流时，宿主机编码覆盖两端并集的最小大矩形，两端各自只裁剪/渲染自己需要看的小区域，手机在其中切换焦点。

4. 自协商、链路带宽上限学习与优先级丢包归因（当前分支已实现核心算子与诊断上报，待完善前端展示与自动选路闭环）
   - 不能只笼统显示丢包，诊断必须按优先级排除根因：
     1. `bitrate-overshoot`：策略请求码率超过链路实测上限（如实测上限 3 Mbps 却请求 8–20 Mbps 引发缓冲膨胀）。
     2. `route-degraded`：当前路由（如 Tailscale DERP）在低码率下仍存在高基线延迟或抖动。
     3. `network-loss`：低码率且 RTT 平稳情况下的底层网络随机丢包。
     4. `healthy`：链路健康，展示当前码率与实测上限。
   - ABR 学习并记忆链路实测带宽上限（`estimatedCeilingBps` / `measuredCleanBitrateBps`），防止自动恢复反复冲破上限造成锯齿丢包。
   - 自动模式（Auto）最终目标：自动找到最合适的线路、带宽上限、分辨率与帧率组合，即使在画质优先或自动协商下也不应盲目超出链路实测上限。

## 2. 当前分支未提交改动与部署状态

分支：`feat/mac-multi-app-tiled-stream`（全部改动均在 `/Volumes/extension/playground/zterm/virtual-mic-20261128`）

已修改文件（均已通过编译与单测，尚未 commit/push）：
- `rust/crates/zterm-protocol/src/lib.rs`：新增 `selected_targets`、`fullscreen_app` 与 `RemoteWindowTiledLayout`。
- `rust/bins/zterm-media-rs/src/virtual_stage.rs`：改为行优先（row-first）摆放，新增 `stage_multiple_windows`、`stage_fullscreen_window` 与单元测试。
- `rust/bins/zterm-media-rs/src/encoder_pool.rs`：`ActiveStreamOwner` 新增 `staged_slots`。
- `rust/bins/zterm-media-rs/src/stream_start.rs`：支持多应用并集 `sourceRect`、全屏应用模式与防冲突 `EncoderKey` 哈希。
- `rust/bins/zterm-media-rs/src/input_dispatch.rs`：多应用模式下点击不同槽位自动切换 `focused_pid`/`focused_window_id` 并聚焦窗口。
- `packages/shared/src/connection/remote-window-protocol.ts`：同步 TypeScript 协议类型。
- `packages/shared/src/remote-window/remote-window-abr.ts` & `remote-window-abr.test.ts`：新增 `classifyLossAttribution`、`estimatedCeilingBps`、`measuredCleanBitrateBps` 与单测。
- `mac/src/app/remote-window/MacRemoteWindowClient.ts`：新增 `selectStreamTargets`、`toggleAppFullscreenPreference`（`localStorage` 持久化）、`tiledLayout` 接收与诊断字段上报。
- `mac/src/app/remote-window/MacRemoteRightUtilityRail.tsx` & `MacRemoteWindowStage.tsx`：新增右侧栏「视图」入口、桌面/单应用/多应用勾选与单应用「全屏」记忆弹窗、以及空位纯黑遮罩。

已完成的本地验证与部署：
- Rust 单测：`cargo test -p zterm-protocol -p zterm-media-rs`（7/7 通过）。
- TypeScript 单测：`packages/shared` ABR 单测（5/5 通过），`mac` 远程窗口单测（9/9 通过）。
- Mac Studio 宿主机：已编译 release 版 `zterm-media-rs` 并用 Keychain 证书签名部署到 `/Applications/ZTerm Daemon.app` 且已重启。
- MacBook Air（`100.86.84.63`）：已打包 Keychain 签名版 `ZTerm.app` 并部署到 `/Applications/ZTerm.app` 且已重启，`~/.zterm/mac-client-diagnostics.json` 正常更新。

注意：工作区内有未跟踪目录 `packages/cli/docs/`，不要提交它。

## 3. 下一位 Agent 接手后的具体行动项

1. 核对并提交合并当前分支 `feat/mac-multi-app-tiled-stream`：
   - 复跑受影响单测与 `git diff` 核对（不要提交 `packages/cli/docs/`）。
   - 提交、push、创建 PR 并合并至 `origin/main`。
2. 拉取 MacBook Air 实时诊断数据（`ssh 100.86.84.63 'cat ~/.zterm/mac-client-diagnostics.json'`），核验：
   - 慢启动起播（3.0 Mbps）是否消除了起播前 20 秒的爆丢包与 RTT 飙升。
   - `estimatedCeilingBps` 与 `lossAttribution` / `diagnosis` 字段是否准确区分「策略码率超上限」与「线路/网络丢包」。
3. 补齐剩余需求闭环：
   - 在 Mac 客户端网络状态卡片/控制中心中直观展示实测带宽上限与优先级丢包归因诊断结论（当前已写入 `snapshotStats` 和 `mac-client-diagnostics.json`，需在 `MacRemoteWindowNetStatsCard.tsx` / `MacRemoteWindowControlCenter.tsx` 显式渲染）。
   - 完善自动模式（Auto）链路与码率/帧率/分辨率联动自协商：当检测到 `route-degraded` 或实测上限远低于目标时，结合协议探针优先选最优线路（如 Relay TURN 24ms 优于 Tailscale DERP 700ms），并按实测上限自动匹配最合适的码率、帧率与分辨率。
   - 实现手机 + 电脑双端同时串流时的「单大矩形共享编码 + 各自局部裁剪渲染」（宿主机合并两端已选应用集合为单一最小外接矩形编码，客户端按 `tiledLayout.slots` 仅渲染自己关注的槽位）。
4. 遵守项目硬底线：
   - 所有 macOS `.app` 必须使用 Keychain 证书签名（`Apple Development: 2094423@qq.com (KP5U6FRSFY)`），严禁 ad-hoc 签名。
   - 严禁使用 `pkill`、`killall`、`kill $(...)`、`tmux kill-server` 或修改主目录 `/Volumes/extension/code/zterm`。
