# zterm UI 设计基线审计 — Wave 3 Android 落地记录

日期：2026-12-27
基线提交：`a8da142ee`（PR #931 合入后的 `origin/main`）
规范真源：全局 `~/.agents/DESIGN.md` + 根 `DESIGN.md`

Wave 1–2（PR #931）建立了 `DESIGN.md`、`packages/shared/src/react/design-tokens.ts`、`scripts/check-ui-design.mjs` 与 1183 条违例基线。本记录对应 Wave 3：把 Android 端从"旧蓝灰 + 立体材质库"迁到 DESIGN.md 扁平基线。

## 1. 完成内容

### 1.1 删除立体皮肤与材质库
- 删除 `android/src/ambient.css`（约 66 KB 的 vendored 立体材质库与演示样式），新增 `android/src/zterm-controls.css` 扁平控件样式（1px 边框、纯色填充、6/8px 圆角、`min-height: 32px` 触控底线、键盘 modality 焦点环、无阴影/渐变/毛玻璃）。
- `android/src/index.css` 移除 `@layer control-depth` 与 `html[data-control-depth="raised"]` 立体规则；`data-control-depth` 属性不再写入。
- 删除 `raisedControls` 持久化设置：`packages/shared/src/connection/bridge-settings.ts`、`android/src/lib/terminal-shell-skin.ts`（`CONTROL_DEPTH_OPTIONS`）、`SettingsPage.tsx`（"界面风格" 设置段）、`App.tsx` 与 `useAppThemeCssVars`。
- 共享控件 `AmbientButton / AmbientInput / AmbientSelect / AmbientTextarea` 改为扁平样式：`var(--zterm-settings-surface|field|border|text|accent|accent-text)`，accent 变体为 `--zterm-settings-accent` 主色填充 + `--zterm-settings-accent-text`，可选中控件使用 `--zterm-settings-accent-soft`（中性文字 8% 选区混合），无 `boxShadow` / `textShadow` / `backdropFilter` / 渐变；字重上限 650、圆角 8px、`terminal-route-badge` 字号 9→11px 且触控高度 18→32px。
- `index.css` 中 `--zterm-skeu-*` 角色改为扁平等价别名（surface / panel-active / transparent / none），`--zterm-neo-header-bg` 与 `--zterm-neo-raised-bg` 由渐变改为纯色 `var(--zterm-panel-surface)`。

### 1.2 单一 token 真源
- `packages/shared/src/react/shell-palette.ts`：`SHELL_PALETTE` 不再手写 hex，改为由 `SHELL_ROLE_TO_DESIGN_ROLE` + `DESIGN_TOKENS` 派生（light / black 均如此）。
- `android/src/lib/mobile-ui.ts`：`SETTINGS_THEME_PRESET_TABLE` 改为 `SETTINGS_THEME_ROLE_TABLE` 从 `DESIGN_TOKENS.dark/light` 派生；`shadow: 'none'`；`mobileTheme.radius` 收紧到 8/10，`mobileTheme.shadow` 归零，颜色 fallback 改为浅色基线值。
- `android/src/pages/useAppThemeCssVars.ts`：`--zterm-settings-*` / `--zterm-dialog-*` 全部从 `DESIGN_TOKENS` 构造（状态色 `success/warning/danger` 及 rgba soft/border、info 用 accent、selection 用 `color-mix(text 8%)`）；`--zterm-settings-shadow: none`、`--zterm-settings-accent-border: outlineStrong`、`--zterm-settings-video-bg: #000000`。
- `android/src/index.css` 皮肤块：light 使用 `#f5f5f2 / #ffffff / #e3e4e0 / #1a1c1e / #d8dad4` 等 §3.2 基线，black 采用 `#07080a(Shell) → #0a0c0e(Stage) → #0d0f11(Panel) → #14171a(Surface) → #25282b(Active)` 分层石墨 ramp；`--zterm-panel-accent` 为中性（`#1a1c1e` / `#eceef0`），danger / 状态色对齐基线。

### 1.3 Android CSS 与内联样式清零
- `index.css`、`workspace.css`、`unified-four-corner-shell.css`、`WorkspaceLayoutEditor.css`、`WorkspaceLayoutLibrary.css`、`RemoteWindowDeck.css`：删除全部 `box-shadow` / `text-shadow` / `backdrop-filter` / blur 滤镜声明，圆角 ≥12px 收紧到 10px，<11px 字号提升到 11px，700+ 字重降到 600，最后一处径向高光渐变换成纯色底。
- Android TS/TSX 内联样式：`fontWeight 700/800/900` → 600/650、`fontSize < 11` → 11、`borderRadius 12–15` → 8、`16–99` → 10、删除内联 `boxShadow` / `textShadow` / `backdropFilter`；6 处渐变（远程窗口角落光晕、重连提示、Relay 控制台、Workspace 角标、主题 auto 色块）改为纯色/透明。
- 清理了 `mobileTheme.shadow` 与 `--zterm-settings-shadow` 调用链，所有阴影实际渲染值均为 `none` / `transparent`。

### 1.4 真值测试与门禁
- 重写 `android/src/components/ambient/ambient-controls-truth.test.ts`：从"断言 skeu 材质与 ambient.css"改为"扁平 token 契约、无升层设置、控件 owner 复用、键盘焦点环、石墨 ramp、从 DESIGN_TOKENS 派生"。
- 更新 `ambient-controls-render.test.tsx`、`SettingsPage.contrast.test.tsx`、`SettingsPage.theme.test.tsx`、`terminal-shell-skin.test.ts` 以匹配新基线；对比度测试（dark/light 文本、状态色 soft 背景、选中动作）全部通过。
- `node scripts/check-ui-design.mjs --write-baseline`：基线由 1183 条收紧到 **306 条**，其中 Android 由 807 条降为 **0 条**；剩余 306 条全部在 mac / win / shared（Wave 4–5）。

## 2. 验证

| 项目 | 结果 |
| --- | --- |
| `pnpm --dir android run type-check` | 通过 |
| `pnpm --dir packages/shared exec vitest run src/react/` | 72 passed |
| Android 主题/控件目标测试（ambient / contrast / theme / shell-skin） | 68 passed |
| `pnpm --dir android exec vitest run` | 4270 passed / 3 failed；3 个失败均为未改动文件（`remote-window-receiver-runtime.test.ts` 时序、`tabular-architecture-truth.test.ts` 指向未改动的 `network-target.ts`），在基线提交即存在 |
| `pnpm run verify:ci` | EXIT=0（含 zero-handwritten-policy、repo/appsdk 治理、UI 设计门禁及协议测试、feature-registry 110 tests） |
| 设计门禁 | Android 0 违例（基线已收紧） |
| APK 构建 / L5 | 见下方「L5 与交付」 |

## 3. L5 与交付

- 按 `zterm-mobile-dev` 技能，本轮属于 UI 行为改动，需构建可升级 APK 并在在线设备（`emulator-5554`）用 `adb install -r` 保留数据安装后做启动 / 截图 / logcat smoke。
- 构建命令：`pnpm --dir android run build:android`（不带 `ZTERM_PUBLISH_RELAY`，不触发 OTA）。构建产出与设备验证结果记录在本文件末尾「L5 回填」一节。

### L5 回填（构建/安装/截图/日志）

- 构建命令：`ANDROID_HOME=~/Library/Android/sdk bash ./scripts/build-android-debug.sh --resume-build 3816`（首次直接 `pnpm --dir android run build:android` 因新 worktree 缺 `local.properties` 在 prebuild gradle 步失败，已写本机 `sdk.dir` 后按 3816 续建；`.build-meta.json` = 3816，与 APK manifest 一致）。
- APK：`android/native/android/app/build/outputs/apk/debug/app-debug.apk`
  - `versionName=0.1.6.3816`，`versionCode=1100038160`
  - sha256 = `9c8e21e304cef24e88e9f3953e9641f627f4b1ae972b62e3c6b28d335b3d3267`
- 设备：`emulator-5554`（1080×2400，Android API 36），`adb -s emulator-5554 install -r` 覆盖安装成功。
  - 数据保护：`dataDir=/data/user/0/com.zterm.android`、`firstInstallTime=2026-12-23 20:19:56` 安装后不变；`versionName` 由 0.1.6.3815 升到 0.1.6.3816；设置页仍显示「1 台服务器」配置保留。
- 运行态 smoke（截图保存在本机 `android/evidence/ui-wave3-l5-20261227/`，不进 Git）：
  - `zterm-home.png`：权限检查弹窗（见下方遗留发现）。
  - `zterm-main.png`：主界面浅色扁平风格 — 低噪声浅灰壳、白色 1px 边框按钮、无阴影；顶部「工作区」标签与底部「工具 / 输入」均为平面块。
  - `zterm-menu.png`：「...」更多菜单 — 选中项为中性深色填充（无高亮彩色描边/阴影），未选中项浅色面。
  - `zterm-settings.png` / `zterm-settings-appearance.png`：设置页扁平卡片 + 中性「保存」主按钮；「终端与外观」展开后已无「界面风格 / raised」行，仅保留终端配色、字号、外壳外观（自动/全白底/全黑底）、宽度模式。
  - `am start -W` 冷启动 `Status: ok`（3592 ms），`logcat` 无 `AndroidRuntime:E` / `chromium:E`。
- Relay OTA：未发布（未设置 `ZTERM_PUBLISH_RELAY=true`），仅本机 `android/update-dist` 与 `~/.zterm/updates` 生成 0.1.6.3816 升级包。

### 遗留发现（转下一波）

- L5 截图显示首启权限弹窗仍为旧蓝/绿 Tailwind 配色（`#3b82f6` / `#22c55e` / 14px 圆角 / 700 字重）。该组件是 `packages/shared/src/ui/PermissionChecklistModal.tsx`，属于共享层（计入 306 条基线），不在 Wave 3 Android 范围；应在 Wave 4（shared / mac / win）改为引用 `DESIGN_TOKENS` 与中性选区，并同步基线。