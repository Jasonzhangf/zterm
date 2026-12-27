# UI 设计基线 Wave 4：shared / mac / win 归零记录（2026-12-27）

## 范围与起点

- 依据：全局 `~/.agents/DESIGN.md` 与项目 `DESIGN.md`（§7 门禁规则）。
- 起点：`origin/main` = `ac5e21d11`（PR #932 合并后），`scripts/ui-design-baseline.json` 剩余 **306 条**违例。
- 终点：全平台、15 条规则均为 **0**，基线收紧为全 0；后续新增违例直接使 `pnpm run test:ui-design` 失败。

### 起点分布（306 条）

| 规则 | 合计 | mac | shared | win |
| --- | ---: | ---: | ---: | ---: |
| `css-box-shadow` | 27 | 25 | — | 2 |
| `css-text-shadow` | 0 | — | — | — |
| `css-backdrop-filter` | 8 | 8 | — | — |
| `css-gradient` | 9 | 9 | — | — |
| `css-filter-blur` | 1 | 1 | — | — |
| `css-font-size-small` | 5 | 4 | — | 1 |
| `css-font-weight-heavy` | 28 | 27 | — | 1 |
| `css-radius-large` | 25 | 25 | — | — |
| `inline-box-shadow` | 37 | 31 | 6 | — |
| `inline-text-shadow` | 2 | 2 | — | — |
| `inline-backdrop` | 8 | 7 | 1 | — |
| `inline-gradient` | 7 | 1 | 6 | — |
| `inline-font-size-small` | 98 | 91 | 7 | — |
| `inline-font-weight-heavy` | 29 | 20 | 9 | — |
| `inline-radius-large` | 22 | 17 | 5 | — |
| **合计** | **306** | **268** | **34** | **4** |

Android 在 Wave 3 已清零，本轮未改动 Android 源码。

## 改动内容

### 1. CSS：去投影 / 毛玻璃 / 渐变 / 重字重 / 小字号 / 大圆角

- `mac/src/styles.css`、`win/src/styles.css`、`mac/src/app/mac-panel-screenshot.css`：
  - 删除全部 `box-shadow` / `text-shadow` / `backdrop-filter` / `filter: brightness()/blur()` 声明。
  - `font-weight: 700/800/bold` → `600`；`font-size` 小于 11px → `11px`；`border-radius: 12–99px` → `10px`（胶囊保持 `999px`）。
  - 渐变背景改纯色：主按钮 `rgba(97,131,193,0.96)`、空面板 `#080b11`、浮层 `rgba(12,17,26,0.98)`、`mac-empty-stage` `rgba(7,10,16,0.88)`、蓝色按钮 `rgba(72,122,230,0.92)`、底部面板 `#0a0e15`。
  - 截屏选区 `.mac-shot-selection` 的 9999px 遮罩由 `box-shadow` 改为 `outline: 9999px solid rgb(2 6 23 / 44%)`，保留遮罩效果且符合无投影规则。
  - 删除已无效果的 `.primary-button:hover, .shell-primary-button:hover` 空规则。

### 2. shared 内联样式

- `packages/shared/src/react/pane-tabs.tsx`：字号 9/10 → 11，字重 700/900 → 600，删除 `boxShadow: 'none'`。
- `packages/shared/src/react/pane-column-grid.tsx`：渐变 → 纯色 `rgba(12,16,26,0.98)`，字号/字重收敛，圆角 14 → 10。
- `packages/shared/src/react/pane-stage-tree.tsx`：焦点/拖拽 `boxShadow` 改 `outline`；选中 overlay 改 `border` + `boxSizing: 'border-box'`；字号 10 → 11。
- `packages/shared/src/react/pane-stage.tsx`：active inset `boxShadow` 改 1px `border`；保留 `outline: 'none'` 以满足 `MacPaneWorkbench.split.test.tsx` 断言。
- `packages/shared/src/ui/PermissionChecklistModal.tsx`：整体重写为扁平 `--design-*` token（`primary/onPrimary`、`surface/surface-raised`、`text/text-muted`、`outline/outline-strong` 及语义色 `color-mix` 软底）；去掉 `backdropFilter` / `boxShadow`；圆角 20 → 10 / 8；字重 700 → 600。修复 Wave 3 L5 发现的旧蓝绿弹窗残留。

### 3. mac 内联 TSX（19 个文件）

- `fontWeight` 700/800/900/bold → 600；`fontSize` < 11 → 11；`borderRadius` 12–99 → 10。
- 删除全部 `boxShadow` / `textShadow` / `backdropFilter` 属性与内联片段；`MacServerDirectoryRail.tsx` 选中态 inset shadow 与缩略图渐变改为纯色 `rgba(20,27,40,0.92)`。
- 涉及：`MacAppShell`、`MacPaneWorkbench`、`MacTerminalPane`、remote-window（`MacAndroidHostQuickBar`、`MacFloatingQuickBar`、`MacRemoteRightUtilityRail`、`MacRemoteWindowControlCenter`、`MacRemoteWindowNetStatsCard`、`MacRemoteWindowStage`）、server-directory（`MacRelayLoginModal`、`MacServerDirectoryRail`）、window（`MacDisplayProjectionPopover`、`MacLocalConnectionHubPopover`）、workspace（`MacSettingsMenu`、`MacStartupRestoreModal`）、components（`FileTransferSheet`、`QuickDropActionPopover`、`TargetDeviceCapsuleBar`、`UnifiedTransferHubDrawer`）。

### 4. 门禁与基线

- 新增 `FUNCTIONAL_RENDERER_FILES` 豁免集合（`scripts/check-ui-design.mjs`），显式排除 `packages/shared/src/terminal/cell-render.ts`。该文件的 5 处 `linear-gradient` 用于终端 Unicode 块元素（U+2580..U+259F）的字形光栅化，属于功能渲染原语而非装饰性 UI 样式，无法改纯色。
- `scripts/check-ui-design.test.mjs` 新增协议测试，验证豁免只跳过功能渲染文件、仍统计 UI 文件。
- `DESIGN.md §7` 记录当前基线 0 与功能渲染豁免。
- `node scripts/check-ui-design.mjs --write-baseline` 写入 `scripts/ui-design-baseline.json`：15 条规则均为 0，`byPlatform` 为空对象。

### 5. 文档修复

- Wave 3 合并的 `ed0619cb9` 意外截断了 `DESIGN.md`（119 行，缺失 §2–§6 与 token 表），导致 `design-tokens.test.ts` 的「DESIGN.md token tables in sync」失败。本轮从 `a8da142ee:DESIGN.md` 恢复完整版本（155 行），并更新 §1 文件地图、§6 各端现状与 §7 门禁说明为 Wave 3/Wave 4 实际状态；§3.1/§3.2 token 表保持原值未变。

## 验证结果

| 检查 | 结果 |
| --- | --- |
| `node scripts/check-ui-design.mjs` | 0 条违例 / 15 条规则 |
| `pnpm run test:ui-design` | 通过（基线 0） |
| `pnpm run test:ui-design-protocol`（`scripts/check-ui-design.test.mjs`） | 6 tests passed |
| `pnpm --dir mac run type-check` | 通过 |
| `pnpm --dir win run type-check` | 通过 |
| `pnpm --dir packages/shared exec vitest run` | 826 passed（含恢复后的 `design-tokens.test.ts`） |
| `pnpm --dir mac exec vitest run` | 556 passed |
| `pnpm --dir win exec vitest run` | 84 passed |
| `pnpm --dir mac run build` / `pnpm --dir win run build` | 均成功（仅作静态构建校验，构建产物 `mac/dist-electron`、`win/dist-electron` 已在提交前移除） |
| `pnpm run verify:ci` | 通过（首次因构建产物 `mac/dist-electron`、`win/dist-electron` 被 `appsdk verify` 扫描为重复骨架/表而失败；移除这两个未跟踪构建产物后通过） |

## 说明与后续

- 本轮是纯 CSS 与 TSX 样式清理，未改动打包配置、签名或 IPC 行为，因此未构建 `.app` / Windows 安装包，也未做 packaged app smoke；已按 mac/win 最低静态门槛完成 type-check 与 build 校验。
- 本轮未做可选的后续收敛：mac 剩余硬编码 hex/蓝色系、win `--accent` 蓝色选中/焦点与字体栈对齐。它们不计入门禁违例，已在 `DESIGN.md §6` 标注为后续可选。
- 基线已锁定为 0，后续任何新增投影、毛玻璃、渐变、小字号、重字重或大圆角都会在 CI 被 `test:ui-design` 阻断。