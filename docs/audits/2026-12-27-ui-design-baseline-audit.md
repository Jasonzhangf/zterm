# zterm UI 设计基线审计（2026-12-27）

- 对照规范：全局基线 `~/.agents/DESIGN.md` + 项目级补充 [`DESIGN.md`](../../DESIGN.md)
- 代码基线：`origin/main` `c72f101b1`（worktree `ui-design-baseline-20261227`）
- 方法：三端（mac / win / android，含被 iOS、harmony 复用的 Web 资源）样式文件与 TSX/TS 内联 style 的全量静态扫描 + 主题注入代码路径核对 + 仓库内 win 实机截图（2026-12-24）。未重新启动三端做逐像素走查。
- 机器计数：`pnpm run test:ui-design`（`scripts/ui-design-baseline.json`，共 15 条规则、**1183** 条既有违例）。

## 一、结论概览

三端都没有项目级 `DESIGN.md`。`win` 的 workspace chrome 已基本迁到 `--shell-*` 中性角色上，`android` 默认 `flat` 但保留了立体皮肤系统与内联样式，`mac` 则基本停留在旧的蓝灰色体系。

| 端 | 主要样式源 | 阴影 / 毛玻璃 / 渐变 | 蓝色调或彩色选中 | <11px 字号 | 700+ 字重 | 12–99px 圆角 |
| --- | --- | --- | --- | --- | --- | --- |
| mac | `styles.css` 3751 行 + 1046 处内联 style | CSS 25 / 8 / 9 + 1 brightness；内联 31 / 7 / 1 | hover、当前 tab、焦点环、主按钮均为蓝色系 | CSS 4 + 内联 91 | CSS 27 + 内联 20 | CSS 25 + 内联 17 |
| win | `styles.css` 650 行（已 token 化） | 2 处投影 | `--accent: #5e8ed7` 用于选中边框、焦点边框、radio | 1 | 1 | 0 |
| android | 7 个 CSS 约 2466 行 + 66KB `ambient.css` + 1713 处内联 style | CSS 62 / 12 / 26 + 4；内联 99 / 19 / 6 | `accent-soft` 31 处、回退色 `#60a5fa`、四角外壳 `#38d47d` | CSS 18 + 内联 33 | CSS 8 + 内联 301 | CSS 22 + 内联 248 |
| shared | `terminal-tab-wizard.css` + `packages/shared/src` 组件 | 内联 6 / 1 / 6 | — | 内联 7 | 内联 9 | 内联 5 |

## 二、核心问题

### 1. 纯平面（P0）

- **mac**：`.shell-topbar` 为 `backdrop-filter: blur(18px)` + 12px 圆角 + 半透明底（`mac/src/styles.css:44-54`），另有 7 处毛玻璃（534/2005/3069/3105/3127/3169/3742）；主按钮为蓝色渐变 `linear-gradient(180deg, …)`（124、2549）并带 `filter: brightness(1.04)`；`.shell-pane.move-target-hover` 三层发光阴影；焦点环为 `box-shadow: 0 0 0 3px rgba(126,160,219,.14)`。
- **android**：`index.css` 把渐变写进 `--zterm-neo-header-bg` / `--zterm-neo-raised-bg` 等 token；`unified-four-corner-shell.css` 有 7 处 `backdrop-filter: blur(2–24px)`；`remote-window-overlay-styles.ts` 用 accent 径向渐变与 `backdropFilter: blur(2px)`；`useAppThemeCssVars.ts:48,124` 无条件写入 `--zterm-settings-shadow`，flat 层的 `box-shadow: none !important` 选择器覆盖不到 32 处内联 `boxShadow: 'var(--zterm-settings-shadow)'`。`ambient.css`（66KB）是 vendored 立体材质库，含 `.scene` 演示样式、`body{font-family:Michroma;background:#000}` 等全局泄漏与 grain/conic 纹理。
- **win**：`styles.css:340,372` 的 `.windows-pane-context-menu` / `.connection-panel` 仍有投影。

### 2. 颜色与选中态（P0）

- **mac**：hover 用 `rgba(132,163,214,.12)` + 蓝色描边（111-112，全文件同类约 20 处）；当前 tab 用 `rgba(95,128,190,.18)`；焦点态是蓝色描边 + 辉光。全部违反「选中/悬停一律中性叠加、禁止 accent 填充整行、禁止 glow」。
- **android**：选中/激活大量用 `--zterm-settings-accent` 或 `color-mix(accent 12–32%)` 作为整块背景（31 处 `accent-soft`），回退色是亮蓝 `#60a5fa`；四角外壳独立使用 `--zshell-accent: #38d47d` 作为状态色。
- **win**：`--accent: #5e8ed7`（`:22`）用于 `.profile-row.active` 边框、`:focus` 边框与 `input[type=radio]` 的 `accent-color`。
- **调色板漂移**：`SHELL_PALETTE`（`#f6f8fa/#eef1f4/#1f2328/#57606a` 与 `#12151a/#191d24/#eef2f7/#9aa3b1/#232832`）与基线暗色 `#0d0f11/#14171a/#eceef0/#9aa1aa/#25282b` 不一致；Android `SETTINGS_THEME_PRESET_TABLE`（`#16191f/#20252d/#f2f5fa/#a7afbc`、`#f0f2f4/#62676f`）另成一套；success 绿在仓库中出现 `#1f9d5d / #1fd67a / #22c55e / #34d399 / #38d47d / #46b978 / #4ade80` 共 7 种。

### 3. Token 真源分裂（P0）

- Android 同时存在 4 套配色：`SHELL_PALETTE`（经 `--light-*`/`--black-*` 注入）、`SETTINGS_THEME_PRESET_TABLE`（`--zterm-settings-*`）、`--zshell-*`、`--amb-*`。
- mac 正文样式以字面量为主（94 个 hex / 215 处 rgba），只有 130 处 `var(--shell-*)`，浅色主题下大量深色字面量仍然生效。
- win 单文件两层规则靠顺序覆盖，旧层残留蓝色。

### 4. 字体与字号（P1）

- <11px：mac 内联 91 处 + CSS 4 处；android 内联 33 处 + CSS 18 处；win 1 处；shared 内联 7 处。
- 字体栈：mac 首选 `Inter`（未随包加载），win 仅 `"Segoe UI"`，android 仅 `'PingFang SC', system-ui`，`ambient.css` 还注入了 `Michroma`。
- 字重：mac CSS 27 处、android 内联 301 处、shared 内联 9 处使用 700+ / `bold`。
- mac 缺少 20px 标题档，13/14/15px 混用；android 12/12.5/13px 散布，未落成离散刻度。

### 5. 圆角 / 尺寸 / 动效（P1–P2）

- 圆角 12–99px：android 内联 248 处（`'12px'` 47、`'14px'` 49、`12` 23、`'18px'` 18、`'16px'` 16 等）+ CSS 22 处；mac 42 处；shared 5 处。
- 尺寸：mac 顶栏 38px（基线 44px）、多处按钮 `min-height: 22–28px`（基线 30px）；android `minHeight/height` 20–31px 的触控控件仍存在；win `--bar: 48px`。
- 动效：过渡时长整体 120–150ms 合规；违例为 mac `zterm-panel-drop-pulse` 1.35s 无限脉冲、android `.zterm-neo-header button:active { translateY(1px) }`、`ambient.css` 的 `amb-bounce-elevation 2s infinite`；`win` 缺少 `prefers-reduced-motion`。

### 6. 文案与卫生（P2）

- win 侧栏/菜单中英混排（`Files`、`Layout`、`Right/Left/Down/Up` 与中文同屏）。
- android `index.css` 有 146 处 `!important`（主要为 flat 层与立体皮肤的权重对抗）。
- `ambient.css` 含完整演示页样式与全局 `html{scroll-behavior:smooth}`。

## 三、合规项（保留并推广）

- `win/src/styles.css` 文末已把 `windows-shell` 映射到 `--shell-*`，选中用 `--shell-panelActive` 中性叠加、焦点用 `outline: 2px solid`，是另外两端的参照模板。
- `packages/shared/src/react/shell-palette.ts` 的 `applyShellPalette` / `followSystemShellPalette` 已是三端共用的注入点（本次在其上增量输出 `--design-*`）。
- `android` 的 `@layer control-depth` 与 `data-control-depth="flat"` 默认值方向正确，问题在覆盖不全。
- `MinimalIcon` 默认 18px / 1.6 线宽符合基线。

## 四、落地进展（本次 PR）

| 项 | 状态 |
| --- | --- |
| 审计报告 `docs/audits/2026-12-27-ui-design-baseline-audit.md` | 本次新增 |
| 项目级 `DESIGN.md`（token 角色表、组件映射、形状/字号/动效、门禁说明） | 本次新增 |
| 基线 token 唯一真源 `packages/shared/src/react/design-tokens.ts`（`DESIGN_TOKENS` + `applyDesignTokens` + `SHELL_ROLE_TO_DESIGN_ROLE`） | 本次新增 |
| 运行期 `--design-*` 变量：`applyShellPalette`（mac/win）与 `useAppThemeCssVars`（android）写入；不改变现有配色 | 本次接入 |
| 设计门禁 `scripts/check-ui-design.mjs` + 基线 `scripts/ui-design-baseline.json`（1183 条）+ 协议测试 `scripts/check-ui-design.test.mjs`，接入 `verify:local` → CI `verify:ci` | 本次新增 |
| 把 `SHELL_PALETTE` / `SETTINGS_THEME_PRESET_TABLE` 的值切换到基线、删除 raised 皮肤与 `ambient.css`、三端视觉改版 | 后续 Wave 3–5（见 `DESIGN.md` §6）；会改变可见 UI，需随各端 L5/打包验证一起做 |

## 五、后续波次建议

1. **Wave 3（android）**：删除 `raisedControls` 立体皮肤与 `ambient.css`；flat 下把 shadow token 置 `none`；`SETTINGS_THEME_PRESET_TABLE` 合并到 `--design-*`；去渐变、去 blur、去 accent 整行填充；触控控件统一 ≥32px。完成后 `--write-baseline` 收紧。
2. **Wave 4（mac）**：`styles.css` 字面量迁到 `--design-*` / `--shell-*`；主按钮改 `primary`/`onPrimary`；hover / 当前 tab / 焦点环改中性 + `focus` outline；去毛玻璃、渐变、脉冲动画；顶栏 44px。
3. **Wave 5（win）**：`--accent` 蓝色退出选中/焦点；字体栈对齐；去 2 处投影；补 `prefers-reduced-motion`；英文标签改中文。

每波完成后运行 `node scripts/check-ui-design.mjs --write-baseline` 收紧基线并提交。