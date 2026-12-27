# zterm Design

> 本文是 zterm 的项目级 UI 规范，**从属于**全局基线 `~/.agents/DESIGN.md`。项目只能补充 token 角色、组件细则与落地方式，不得放宽全局底线（纯平面、中性选中、无 glow、字号下限 11px 等）；冲突处以全局为准。
>
> 机器可读的真源是 [`packages/shared/src/react/design-tokens.ts`](packages/shared/src/react/design-tokens.ts)（`DESIGN_TOKENS`）；本文件的第 3 节 token 表由单元测试 `design-tokens.test.ts` 与它双向校验，任何一边改动不一致都会失败。

## 1. 适用范围与文件地图

| 界面 | 入口 | 说明 |
| --- | --- | --- |
| mac | `mac/src` + `mac/src/styles.css` | Electron 主窗口、悬浮面板、服务目录、文件浏览器 |
| win | `win/src` + `win/src/styles.css` | Electron 主窗口（紧凑模式复用于小窗） |
| android | 已完成（Wave 3）：`applyShellPalette` / `SHELL_PALETTE`、`SETTINGS_THEME_PRESET_TABLE`、`useAppThemeCssVars` 全部从 `DESIGN_TOKENS` 派生并写 `--design-*`；`raisedControls` 已删除、`ambient.css` 已替换为 `src/zterm-controls.css` 扁平样式；`--zterm-settings-shadow: none`；Android 设计门禁违例 0 | 保持 0 违例（门禁只允许收紧）；后续可把 `--zterm-skeu-*` 别名改名为中性 token | 完成 |
| 全部 | 收紧后基线 306 条（mac / win / shared 剩余；android 0） | 随 Wave 4–5 归零 | Wave 4–5 |

迁移规则：先把对应端组件迁到 `--design-*` 并删除旧字面量，再 `node scripts/check-ui-design.mjs --write-baseline` 收紧基线；只允许收紧，不允许放宽。涉及真机/打包行为的波次按 `.agents/skills/zterm-mobile-dev`（Android L5）与 Mac/Windows 打包应用验证完成。Wave 3 实施记录见 `docs/audits/2026-12-27-ui-design-wave3-android.md`。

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