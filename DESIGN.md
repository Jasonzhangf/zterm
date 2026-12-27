# zterm Design

> 本文是 zterm 的项目级 UI 规范，**从属于**全局基线 `~/.agents/DESIGN.md`。项目只能补充 token 角色、组件细则与落地方式，不得放宽全局底线（纯平面、中性选中、无 glow、字号下限 11px 等）；冲突处以全局为准。
>
> 机器可读的真源是 [`packages/shared/src/react/design-tokens.ts`](packages/shared/src/react/design-tokens.ts)（`DESIGN_TOKENS`）；本文件的第 3 节 token 表由单元测试 `design-tokens.test.ts` 与它双向校验，任何一边改动不一致都会失败。

## 1. 适用范围与文件地图

| 界面 | 入口 | 说明 |
| --- | --- | --- |
| mac | `mac/src` + `mac/src/styles.css` | Electron 主窗口、悬浮面板、服务目录、文件浏览器；Wave 4 已清零设计门禁违例 |
| win | `win/src` + `win/src/styles.css` | Electron 主窗口（紧凑模式复用于小窗）；Wave 4 已清零设计门禁违例 |
| android | `android/src` | Capacitor WebView；`ios/`、`harmony/` 复用同一套 Web 资源；Wave 3 已清零设计门禁违例 |

| 职责 | 文件 | 状态 |
| --- | --- | --- |
| 基线角色 token（唯一真源） | `packages/shared/src/react/design-tokens.ts` → CSS 变量 `--design-*` | 已建立，运行期在三端写入 |
| 壳层角色（兼容别名） | `packages/shared/src/react/shell-palette.ts` → `--shell-*` | 已由 `DESIGN_TOKENS` 派生（`SHELL_ROLE_TO_DESIGN_ROLE`） |
| Android 设置皮肤（兼容别名） | `android/src/lib/mobile-ui.ts` → `--zterm-settings-*` | 已由 `DESIGN_TOKENS` 派生写入；保留旧变量名作兼容别名 |
| Android 扁平控件 | `android/src/zterm-controls.css` | 已替换原 `android/src/ambient.css` 的立体/渐变样式（Wave 3） |
| 设计门禁 | `scripts/check-ui-design.mjs` + `scripts/ui-design-baseline.json` | 只降不升的棘轮基线，CI 阻断 |

终端渲染区（ANSI 16 色、光标、选区）由 `wterm` 渲染器与用户主题拥有，不归本规范约束；远程视频画面同理。

## 2. 字体与排版

- 字体栈：`-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Segoe UI", sans-serif`。不再指定 `Inter`、`Michroma` 等自备字体，Windows 也保留完整回退链。
- 字号刻度（px）：`11 / 11.5 / 12.5 / 13.5 / 14.5 / 15 / 20`。任何功能性可见文字 **≥ 11px**，不保留 9px / 10px / 10.5px。
- 字重：只用 `400 / 500 / 600 / 650–680`；不使用 `700 / 800 / 900 / bold`。
- 行高：正文 1.4–1.5；11px 辅助文字 1.35–1.45。

## 3. 颜色角色

徽标色只出现在状态点、状态文字、焦点环、链接与主操作；选中态、悬停态一律用中性叠加（`selection` / `text` 7–10% 透明混合），禁止 accent 填充整行、禁止彩色左边条。

### 3.1 暗色（dark）

| 角色 | 值 | 用途 |
| --- | --- | --- |
| `primary` | `#eceef0` | 主按钮底色（反色按钮） |
| `onPrimary` | `#0d0f11` | 主按钮文字 |
| `background` | `#0d0f11` | 页面/主视口底色 |
| `surface` | `#14171a` | 卡片、侧栏、工具条表面 |
| `surfaceRaised` | `#1b1f24` | 浮层、菜单、输入框表面 |
| `outline` | `#252a30` | 1px 边框/分隔线 |
| `outlineStrong` | `#3b434c` | 强调边框、拖拽把手 |
| `text` | `#eceef0` | 主文字 |
| `textMuted` | `#9aa1aa` | 次要文字、标签 |
| `selection` | `#25282b` | 行悬停/选中的中性叠加底色 |
| `selectedStrong` | `#2c3034` | 强烈的选中态（当前标签、当前项） |
| `accent` | `#7fa8cc` | 链接、信息强调、次要强调（不做大块填充） |
| `focus` | `#9ec0df` | 键盘焦点环（2px outline） |
| `success` | `#63c79b` | 成功状态 |
| `warning` | `#e0b35e` | 警告状态 |
| `danger` | `#ee8178` | 错误、删除、危险操作 |
| `info` | `#86b8dc` | 信息/提示状态 |
| `waiting` | `#c0a2e6` | 等待、排队、进行中 |
| `neutral` | `#858d96` | 禁用、中性状态点 |

### 3.2 浅色（light）

浅色的状态色是 zterm 对全局基线（只给出中性色与 accent/focus）的扩展，取值与既有对比度测试保持一致。

| 角色 | 值 | 用途 |
| --- | --- | --- |
| `primary` | `#1a1c1e` | 主按钮底色（反色按钮） |
| `onPrimary` | `#ffffff` | 主按钮文字 |
| `background` | `#f5f5f2` | 页面/主视口底色 |
| `surface` | `#ffffff` | 卡片、侧栏、工具条表面 |
| `surfaceRaised` | `#ffffff` | 浮层、菜单、输入框表面 |
| `outline` | `#e2e2dc` | 1px 边框/分隔线 |
| `outlineStrong` | `#c8c8c0` | 强调边框、拖拽把手 |
| `text` | `#1a1c1e` | 主文字 |
| `textMuted` | `#656b72` | 次要文字、标签 |
| `selection` | `#e3e4e0` | 行悬停/选中的中性叠加底色 |
| `selectedStrong` | `#d8dad4` | 强烈的选中态（当前标签、当前项） |
| `accent` | `#3f6f95` | 链接、信息强调、次要强调（不做大块填充） |
| `focus` | `#3f6f95` | 键盘焦点环（2px outline） |
| `success` | `#116337` | 成功状态 |
| `warning` | `#784b00` | 警告状态 |
| `danger` | `#b4233a` | 错误、删除、危险操作 |
| `info` | `#3f6f95` | 信息/提示状态 |
| `waiting` | `#5f4b93` | 等待、排队、进行中 |
| `neutral` | `#656b72` | 禁用、中性状态点 |

### 3.3 对比度约束（`design-tokens.test.ts` 强制）

- `text` 对 `background` / `surface` / `selection` / `selectedStrong` ≥ 7:1。
- `textMuted` 对 `background` / `surface` ≥ 4.5:1。
- `primary` 对 `onPrimary` ≥ 4.5:1；`accent`、`focus`、`success`、`warning`、`danger`、`info`、`waiting`、`neutral` 对 `background` ≥ 4.5:1。
- `background` 与 `selection` 的对比度 ≥ 1.15:1（保证选中叠加可见）。

### 3.4 组件角色映射

| 组件状态 | 背景 | 文字 | 边框/环 |
| --- | --- | --- | --- |
| 主按钮 | `primary` | `onPrimary` | 无 |
| 次按钮 / 小按钮 / 工具条按钮 | 透明 | `text` | 1px `outline` |
| 行悬停 | `color-mix(in srgb, text 7%, transparent)` | `text` | 不变 |
| 行选中 | `selection` | `text` | 1px `outline` |
| 当前标签 / 当前项 | `selectedStrong` | `text` | 无 |
| 输入框 | `surfaceRaised` | `text` | 1px `outline`；聚焦 1px `focus` + 2px `focus` outline |
| 焦点环 | — | — | `outline: 2px solid focus; outline-offset: 1px` |
| 浮层 / 菜单 / 抽屉 | `surfaceRaised` | `text` | 1px `outline`；遮罩 `rgb(0 0 0 / 35%)` |
| 状态文字 / 状态点 | — | `success` / `warning` / `danger` / `info` / `waiting` / `neutral` | — |

## 4. 形状、尺寸与间距

- 圆角：`control = 6px`（按钮、行、输入框）、`card = 8px`、`menu = 8px`、`overlay = 10px`（对话框、抽屉）、`sheet-top = 14px`（仅底部抽屉的上沿）；胶囊用 `999px`。不使用 12 / 16 / 18 / 20 / 24px 圆角。
- 控件高度：桌面常规按钮/输入 30px，紧凑图标按钮 ≥ 26px；顶栏、工具栏 44px；Android 所有可点控件 ≥ 32px。
- 间距 / 内边距：4 / 6 / 8 / 10 / 12 / 16 / 20 / 24。
- 布局：桌面侧栏 260px；顶栏 44px；状态栏 26px。

## 5. 动效

- 过渡时长 120–180ms（`ease-out`），只过渡 `background-color` / `border-color` / `color` / `opacity`。
- 不做 hover/active 位移、缩放回弹、无限脉冲动画；`win` 端也必须提供 `prefers-reduced-motion` 回退。
- 浮层出现用透明度过渡或直接显隐，不做弹跳。

## 6. 各端现状与迁移清单

| 平台 | 现状 | 目标 | 波次 |
| --- | --- | --- | --- |
| mac | Wave 4 + 合规修复完成：`styles.css` 与 19 个 TSX 清除全部投影 / 毛玻璃 / 渐变 / 重字重 / <11px 字号 / ≥12px 圆角（主按钮、空面板、浮层改为纯色，拖拽指示改用 outline，截屏选择遮罩改用 outline）；主按钮与选中态已改用中性 `--shell-*` 角色，残留蓝色填充清零；`mac/electron` 悬浮窗去掉渐变；门禁 0 违例 | 保持中性选中态与 0 违例（门禁允许收紧） | 完成（Wave 5） |
| win | Wave 4 + 合规修复完成：`styles.css` 已消费 `--shell-*`，清除投影、700 字重与小字号；`--accent` 已移除，选中态改用中性 `--selection-border`，焦点统一为 `--focus`；门禁 0 违例 | 保持中性选中态与 0 违例（门禁允许收紧） | 完成（Wave 5） |
| android | Wave 3 + 合规修复完成：`SHELL_PALETTE` / `SETTINGS_THEME_PRESET_TABLE` / `useAppThemeCssVars` 从 `DESIGN_TOKENS` 派生并写 `--design-*`；`raisedControls` 已删除，`ambient.css` 替换为 `zterm-controls.css` 扁平样式；`--zterm-settings-shadow: none`；远程窗口/工作区选中态由 accent 蓝色填充改为 `--zterm-panel-active` 中性底色，CSS-in-TS 投影/重字重/大圆角清零；门禁 0 违例 | 保持 0 违例（门禁只允许收紧） | 完成（Wave 5） |
| 全部 | Wave 4 完成：门禁基线从 306 收紧到 0（mac / win / android / shared 全清零）；`packages/shared/src/ui/PermissionChecklistModal.tsx` 改为 `--design-*` 扁平样式；`packages/shared/src/terminal/cell-render.ts` 属终端字形光栅化原语，由 `FUNCTIONAL_RENDERER_FILES` 显式豁免 | 棘轮锁定 0，新增违例直接 CI 失败 | 完成（Wave 4） |

迁移规则：先把对应端组件迁到 `--design-*` 并删除旧字面量，再 `node scripts/check-ui-design.mjs --write-baseline` 收紧基线；只允许收紧，不允许放宽。涉及真机/打包行为的波次按 `.agents/skills/zterm-mobile-dev`（Android L5）与 Mac/Windows 打包应用验证完成。Wave 3 实施记录见 `docs/audits/2026-12-27-ui-design-wave3-android.md`；Wave 4 实施记录见 `docs/audits/2026-12-27-ui-design-wave4-shared-mac-win.md`。

## 7. 设计门禁

`pnpm run test:ui-design`（`scripts/check-ui-design.mjs`）扫描 `mac/src`、`mac/electron`、`win/src`、`android/src`、`packages/shared/src`、`harmony` 的非测试源码（含 `.css`、`.ts`、`.tsx`、`.ets` 及 TS/TSX/ETS 内嵌 CSS 模板字符串），统计以下违例并与 `scripts/ui-design-baseline.json` 比较：

| 规则 id | 匹配 | 说明 |
| --- | --- | --- |
| `css-box-shadow` / `inline-box-shadow` | `box-shadow` / `boxShadow:` | 禁止投影（用 1px outline 分层） |
| `css-text-shadow` / `inline-text-shadow` | `text-shadow` / `textShadow:` | 禁止文字阴影 |
| `css-backdrop-filter` / `inline-backdrop` | `backdrop-filter:` / `backdropFilter` | 禁止毛玻璃 |
| `css-gradient` / `inline-gradient` | `linear/radial/conic-gradient(` | 禁止渐变背景与装饰 |
| `css-filter-blur` | `filter: … blur()/brightness()` | 禁止滤镜修饰 |
| `css-font-size-small` / `inline-font-size-small` | `font-size` / `fontSize` < 11px | 字号下限 |
| `css-font-weight-heavy` / `inline-font-weight-heavy` | `font-weight` / `fontWeight` ≥ 700 或 `bold/bolder` | 字重上限 |
| `css-radius-large` / `inline-radius-large` | `border-radius` / `borderRadius` 12–99px | 圆角上限（≥100px 视作胶囊，不算违例） |

- CI 行为：当前计数 > 基线计数即失败（阻断新增违例）；当前计数 < 基线计数时提示收紧基线；用 `--write-baseline` 更新基线并随清理 PR 一起提交。当前基线已收紧为 **0**。
- 功能渲染豁免：`packages/shared/src/terminal/cell-render.ts` 使用 CSS 渐变作为 Unicode 块元素（U+2580..U+259F）的像素/象限光栅化原语，不属于装饰性 UI 样式，由 `FUNCTIONAL_RENDERER_FILES` 显式排除（协议测试覆盖）。
- 协议测试：`pnpm run test:ui-design-protocol`（`scripts/check-ui-design.test.mjs`）用测试夹具验证每条规则的识别、棘轮方向与基线写读。

## 8. 修改流程

1. 先改本文件与 `design-tokens.ts`（必要时同步 `design-tokens.test.ts`）。
2. 再改组件样式，优先消费 `var(--design-*)`。
3. 运行 `pnpm run test:ui-design-protocol && pnpm run test:ui-design` 与受影响的端测试。
4. UI 行为改动按端补验证：Android 走 L5 真机/模拟器与升级包；Mac/Windows 用真实打包应用验证。