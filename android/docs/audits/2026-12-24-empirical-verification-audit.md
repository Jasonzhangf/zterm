# Empirical Verification 审计与收尾（2026-12-24）

## 结论

- **能力层**：`.agents/skills/verify-zterm/` harness 已提供真实 `daemon-lite` + 隔离 tmux socket 的 L2 实证（`pnpm run verify:empirical`），并在上游 `b3a6be7a` 中补强了 proof schema、cleanup 残留校验与 CI 静态门禁。
- **流程层（审计发现）**：CI/nightly/发布门禁原先不跑实证；blackbox 证据写往 `/tmp`；legacy mirror 测试链在 #244 退役 Node daemon 后残留且不可运行；`terminal-buffer-replay.evidence.test.ts` 永久静默 skip；L5 真机/打包证据没有 fail-closed 校验。
- **本轮收尾**：nightly 与 feature gate 接线、L5 fail-closed 门禁、legacy 链路清理、Android L5 脚本重写并产出 emulator 证据、Mac packaged gate 修复并产出全 case 证据、Windows 打包校验脚本补写 evidence summary；随后通过 zTerm 在真实 Windows 主机 `jason-hw-desktop` 上打包临时测试版 `ZTerm.exe` 并跑通 packaged GUI source-to-DOM L5 证据（真 daemon + PowerShell PTY + DOM 双向闭环 + 本地文件浏览器）。**Android（emulator）/Mac/Windows 本地 L5 实证均已通过。**

## 已落地改动

| 层 | 改动 |
| --- | --- |
| 证据目录 | `.appsdk/project.json`、`packages/daemon-lite/.appsdk/project.json` 的 blackbox 证据目录从 `/tmp` 改为 `android/evidence/verify-zterm-blackbox-*`。 |
| 命令 | 根 `package.json` 增加 `verify:l5`、`test:verify-l5`，并把 `test:verify-l5` 接入 `verify:local` 末尾；保留上游 `verify:empirical`（`--checkout`）与 `test:empirical-verification`。 |
| Nightly | 新增 `.github/workflows/empirical-nightly.yml`（UTC 09:17 + `workflow_dispatch`）：`daemon-empirical` + `client-empirical`（WebRTC loopback、Relay peer lease）。CI 的 `empirical-verification` job 沿用上游实现。 |
| Feature gates | `feature-registry.json` 为 `daemon.runtime_entry`、`terminal.transport_lifecycle`、`terminal.buffer_render`、`daemon.attachment_delivery`、`relay.account_directory` 挂 empirical `required_gates`；`feature-gates.md` 新增章节；Android L5 描述更新为 isolated daemon-lite + isolated tmux socket + workspace UI navigation + tmux/DOM round-trip。 |
| Legacy 退役 | 删除 `daemon-mirror-close-loop.ts`、`daemon-mirror-strict-audit.ts`（依赖已删除的 `daemon-mirror-lab.ts`）及 `terminal-buffer-replay.evidence.test.ts`；清理 `run-terminal-contracts.mjs`、`android/package.json`、feature registry、function map、redline 文档及 `terminal-buffer-truth` skill 引用。 |
| L5 门禁 | 新增 `scripts/check-empirical-evidence.mjs` + 单测：按平台要求 `evidence/**/summary.json` 且 `ok:true`、mtime 不早于最新非测试源码 commit；`android/scripts/build-android-debug.sh` 在 `ZTERM_PUBLISH_RELAY=true` 发布前强制执行 `--platform android`。 |
| Android L5 重写 | `terminal-real-device-evidence.ts` 改为启动隔离 `daemon-lite`（verify-zterm launch）+ `/v1/terminal/sessions` 创建专属 tmux session，强制重装 APK 并写入 bridge settings，自动走当前多主机/工作区 UI，tmux→device→DOM 与 device→tmux→DOM 双向断言，输出 `summary.json` + artifacts。`android-apk-smoke.ts` 改为参数规范化 wrapper 转发该脚本。 |
| Mac packaged gate | `terminal-buffer-blackbox-gate.mjs`：兼容新 launcher 按钮、标准 tmux socket、CDP/waitForCdp 超时上调、截图超时降级并记录、TUI case 等待 `ZTERM_TUI_BOTTOM` 就绪、large-reading 记录 scroll 诊断（`large-reading-before-scroll.json`）、补 `exec tail -f /dev/null` 夹具收尾。 |
| Windows 打包校验 | `win/scripts/verify-windows-package.mjs` 修复 Windows 路径解析（`fileURLToPath`），在打包校验成功后写入 `win/evidence/<UTC timestamp>/{verification,summary}.json`（`ok:true` + `proofKind: windows-package-integrity`）；`win/package.json` 修正 `build` 顺序（先 `build:main` 构建 `packages/runtime-contracts`，再 `build:renderer`），保证干净 Windows 主机可直接 `package`。 |
| Windows GUI L5 | 新增 `win/scripts/windows-packaged-gui-evidence.mjs`（`pnpm --dir win run evidence:gui`）：以隔离 `user-data-dir` 启动打包版 `ZTerm.exe` 并通过 CDP 驱动，校验 sandboxed preload bridge 且 `window.ztermMac` 不存在；连接本地真实 daemon 专属 session，验证 daemon→DOM marker、GUI 键盘输入→daemon 侧写文件→命令输出回 DOM；打开真实 Windows fixture 目录验证 Markdown source-to-DOM、二进制预览禁用、大文本确认后预览；关闭文件面板连接保持、关闭 app 后 daemon session 仍在；按 sessionName 清理。成功写入 `proofKind: windows-packaged-gui` 的 `summary.json` + 截图。`check-empirical-evidence.mjs` 对 Windows 强制要求该 `proofKind`，较新的 package-integrity summary 不能冒充 GUI L5 证据。 |
| CI 基线 | 为 CI / CLI Platform / nightly 的 `pnpm install` 统一预置 pinned AppSDK/DAGPipe SDK（`.github/actions/dagpipe-sdk`）并在安装后构建 `packages/runtime-contracts`，修复 `packages/shared prepare` 的 vendored SDK 缺失；移除 Android job 已退役的 `deps:check-wterm-published` 步骤，并修正 nightly client job 的 Rust `wasm32-unknown-unknown` target。 |

## 已取得的本地证据

- **Android L5（emulator-5554）**：`android/evidence/real-device/2026-12-24-004728/summary.json`，`ok:true`，checks 全部为 true：`apkInstalled`、`appStarted`、`bridgeConfigured`、`terminalPageVisible`、`daemonTmuxSessionCreated`、`daemonToDeviceRendered`、`clientInputSend`、`daemonInputWritten`、`renderCommitAfterInput`、`noLocalTruthAnomaly`。`verify:l5 --platform android` 返回 fresh-evidence。
- **Mac packaged（ZTerm.app）**：`mac/evidence/2026-12-24-terminal-buffer-blackbox/summary.json`，`ok:true`，`sequence`、`tui`、`large-reading` 三个 case 全部通过，附 `sequence.png` / `tui.png` / `large-reading.png` 与 tmux/DOM comparison。`verify:l5 --platform mac` 返回 fresh-evidence。
- **Windows packaged GUI（真实 Windows 主机 `jason-hw-desktop`，通过 zTerm 访问）**：`win/evidence/2026-12-24T14-29-17-345Z/summary.json`，`proofKind: windows-packaged-gui`，`ok:true`，17 项 checks 全部 true：packaged app 启动、preload bridge 加载、`window.ztermMac` 不存在、profile 列出、连接无 error、daemon marker 渲染、GUI 输入在 daemon 侧写文件成功、命令输出回渲染、fixture 目录列出、Markdown source-to-DOM、binary preview disabled、large text confirmation + preview、关闭 Files 面板连接保持、daemon session 数不变、关闭 app 后 session 仍在（含 `terminal-connected.png` / `file-browser-preview.png`）。同主机 `win/evidence/2026-12-24T14-28-48-379Z/summary.json`（`proofKind: windows-package-integrity`）证明 installer/alpha.yml hash 与 asar 依赖入口一致。该 `ZTerm.exe` 是临时验证运行时（非签名发布物、非 OTA），验证后已删除专属 daemon session。

## 仍存在的 Gap

1. **Android 证据来自 emulator，不是物理真机**：`emulator-5554` 的 L5 证据已覆盖真实 APK 安装/启动/WebView UI/宿主 daemon/tmux 双向闭环，但项目 L5 红线的物理设备覆盖仍需在真机上补跑同一脚本。
2. **Windows 证据来自临时测试包，不是签名发布包**：本轮在 Windows 主机打包的 `ZTerm.exe` 仅用于 L5 验证（未签名、不交付、不发布 OTA）；Windows 发布/OTA 仍必须按签名红线接入有效 Authenticode 证书并对签名后的安装包复跑同一 gate。
3. **Windows 多窗格/多 session packaged proof 未自动化**：当前 Windows GUI L5 gate 覆盖单 session terminal source-to-DOM、文件浏览器、状态栏与关闭清理；`zterm-windows-dev` 要求的双 pane 独立 marker、focus switch 不增 transport、关闭一个 tab 后 sibling 继续更新仍需补脚本。
4. **`verify:local` 既有无关失败**：`test:repo-layout` 在本机工作区因已有多余目录 `v2`、`packages/stream-boundary` 失败（pre-existing，与本轮无关；干净 worktree 中通过）。
5. **证据目录未入库**：`android/evidence`、`mac/evidence`、`win/evidence` 按仓库约定保持 gitignored，门禁依赖本地/CI 重新产出的 fresh proof；CI 需由后续 job 或 artifact 恢复提供证据。

> CI 状态：Nightly 已在 GitHub Actions 手动触发验证通过（run `51585259324`，`Daemon empirical smoke` 与 `Client loopback and relay empirical gates` 均 success）；`DAGpipe native and phase1 gates` 的既有 rustfmt 漂移已在 #872 修复并通过 `cargo fmt --check` / `clippy -D warnings` / `cargo test`。

## 复现命令

```bash
# L2 实证（daemon-lite + 隔离 tmux）
pnpm run verify:empirical

# L5 fail-closed 检查（三平台本地证据齐备时通过）
pnpm run verify:l5
node scripts/check-empirical-evidence.mjs --platform android
node scripts/check-empirical-evidence.mjs --platform mac
node scripts/check-empirical-evidence.mjs --platform win

# Android L5（使用已安装 debug APK，不重建）
cd android && pnpm exec tsx scripts/terminal-real-device-evidence.ts --serial emulator-5554

# Android L5 wrapper（默认构建后重装）
cd android && pnpm exec tsx scripts/android-apk-smoke.ts --serial=emulator-5554

# Mac packaged L5（低负载主机）
cd mac && node scripts/terminal-buffer-blackbox-gate.mjs --case=all --cleanup-sessions

# Windows packaged GUI L5（在 Windows 主机仓库根目录，临时验证包，不交付/不发布）
pnpm --dir win run package
pnpm --dir win run package:verify
pnpm --dir win run evidence:gui

# 手动触发 nightly empirical workflow
gh workflow run empirical-nightly.yml --ref main
```

## 后续建议（按优先级）

1. 在物理 Android 真机复跑 `terminal-real-device-evidence.ts`，留存真机证据。
2. Windows 发布路径接入有效 Authenticode 签名证书，在签名后的安装包上复跑 `evidence:gui`，并将签名校验纳入发布门禁。
3. 补 Windows 双 pane/多 session packaged proof（focus switch 不增 transport、关闭 tab 后 sibling 仍更新），纳入同一 `win/evidence` summary。
4. 把 `verify:l5` 的证据恢复/产出接入 CI 发布路径（artifact 上传/下载或 Windows runner），避免仅依赖本地 gitignored 证据。