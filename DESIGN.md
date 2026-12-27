# zterm Design

> 本文是 zterm 的项目级 UI 规范，**从属于**全局基线 `~/.agents/DESIGN.md`。项目只能补充 token 角色、组件细则与落地方式，不得放宽全局底线（纯平面、中性选中、无 glow、字号下限 11px 等）；冲突处以全局为准。
>
> 机器可读的真源是 [`packages/shared/src/react/design-tokens.ts`](packages/shared/src/react/design-tokens.ts)（`DESIGN_TOKENS`）；本文件的第 3 节 token 表由单元测试 `design-tokens.test.ts` 与它双向校验，任何一边改动不一致都会失败。

## 1. 适用范围与文件地图

| 界面 | 入口 | 说明 |
| --- | --- | --- |
| mac | `mac/src` + `mac/src/styles.css` | Electron 主窗口、悬浮面板、服务目录、文件浏览器 |
| win | `win/src` + `win/src/styles.css` | Electron 主窗口（紧凑模式复用于小窗） |
| android | `android/src` | Capacitor WebView；`ios/`、`harmony/` 复用同一套 Web 资源 |

| 职责 | 文件 | 状态 |
| --- | --- | --- |
| 基线角色 token（唯一真源） | `packages/shared/src/react/design-tokens.ts` → CSS 变量 `--design-*` | 已建立，运行期在三端写入 |
| 壳层角色（迁移中） | `packages/shared/src/react/shell-palette.ts` → `--shell-*` | 值待迁移到第 3 节基线（见第 6 节） |
| Android 设置皮肤（迁移中） | `android/src/lib/mobile-ui.ts` → `--zterm-settings-*` | 待迁移并合并进 `--design-*` |
| Android 立体材质（待移除） | `android/src/ambient.css`、`android/src/index.css` 的 `skeu/neo/amb` 段 | 仅 `flat` 模式符合基线，见第 6 节 |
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
| mac | `applyShellPalette` 写入 `--shell-*` 与 `--design-*`；`styles.css` 仍有 94 个 hex / 215 处 rgba、25 处 box-shadow、8 处毛玻璃、9 处渐变、27 处 700/800 字重、25 处 ≥12px 圆角；hover / 选中 / 焦点环为蓝色系 | 组件全部消费 `--design-*`，删除字面量与蓝色系、渐变主按钮、glow 焦点环 | Wave 4 |
| win | `styles.css` 已基本消费 `--shell-*`；`--accent: #5e8ed7`（蓝）仍用于选中边框、焦点边框、radio；`Segoe UI` 字体栈、700 字重、2 处投影 | 选中/焦点改 `selection` / `focus`；字体栈对齐；去投影 | Wave 5 |
| android | `useAppThemeCssVars` 写 `--light-*` / `--black-*`（来自 `SHELL_PALETTE`）、`--zterm-settings-*` 与 `--design-*`；`default flat`，但 `raisedControls` 立体皮肤与 `ambient.css`（66KB 含演示样式）仍在；flat 覆盖不到 30+ 处内联 `--zterm-settings-shadow` | 删除 raised 皮肤与 `ambient.css`；shadow token 在 flat 下置 `none`；`SETTINGS_THEME_PRESET_TABLE` 合并进 `--design-*`；去渐变换底色、去 accent 整行填充 | Wave 3 |
| 全部 | 内联样式：9–11px 字号共 117+ 处、700+ 字重 320+ 处、≥12px 圆角 76+ 处 | 随波次归零 | Wave 3–5 |

迁移规则：先把对应端组件迁到 `--design-*` 并删除旧字面量，再 `node scripts/check-ui-design.mjs --write-baseline` 收紧基线；只允许收紧，不允许放宽。涉及真机/打包行为的波次按 `.agents/skills/zterm-mobile-dev`（Android L5）与 Mac/Windows 打包应用验证完成。

## 7. 设计门禁

`pnpm run test:ui-design`（`scripts/check-ui-design.mjs`）扫描 `mac/src`、`win/src`、`android/src`、`packages/shared/src` 的非测试源码，统计以下违例并与 `scripts/ui-design-baseline.json` 比较：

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

- CI 行为：当前计数 > 基线计数即失败（阻断新增违例）；当前计数 < 基线计数时提示收紧基线；用 `--write-baseline` 更新基线并随清理 PR 一起提交。
- 协议测试：`pnpm run test:ui-design-protocol`（`scripts/check-ui-design.test.mjs`）用测试夹具验证每条规则的识别、棘轮方向与基线写读。

## 8. 修改流程

1. 先改本文件与 `design-tokens.ts`（必要时同步 `design-tokens.test.ts`）。
2. 再改组件样式，优先消费 `var(--design-*)`。
3. 运行 `pnpm run test:ui-design-protocol && pnpm run test:ui-design` 与受影响的端测试。
4. UI 行为改动按端补验证：Android 走 L5 真机/模拟器与升级包；Mac/Windows 用真实打包应用验证。