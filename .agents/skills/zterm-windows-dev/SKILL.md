---
name: zterm-windows-dev
description: zterm Windows Electron 客户端与 WezTerm daemon 开发闭环，覆盖共享核心边界、packaged preload、真实 Windows CDP/source-to-DOM gate 和精确资源清理。
---

# zterm Windows Dev

## 真源与必读

节点笔记、证据复用和状态机推进按全局 `coding-principals`；本节只列 Windows 项目真源，不重复维护通用流程。

```
0. 任务独占 run notes        → 先按全局 coding-principals 审计当前状态与已有证据
1. `~/.agents/AGENTS.md`
2. `~/.agents/skills/coding-principals/SKILL.md`
3. `win/docs/architecture.md`
4. `android/docs/dagpipe/windows-remote-access-client.graph.json`
5. `android/docs/dagpipe/README.md`
6. `win/docs/testing/windows-desktop-shell-test-design.md`
7. `win/MEMORY.md`
```

只读受影响真源；证据失效与重读边界按全局 `coding-principals`。

## 边界

- `win/` 只拥有 Electron 窗口、preload、Windows 平台适配、iTerm2 风格 sidebar/workspace/statusbar 目标 UI、桌面组合和打包。
- 复用 shared transport、sparse buffer、renderer；禁止复制 daemon、mirror、renderer、Mac IPC 或 local tmux。
- 涉及远程窗口串流时必读 `.agents/skills/remote-window-streaming-operators/SKILL.md`，直接消费 `@zterm/shared` 的码率折算、ABR/基线 RTT、playout buffer 与编解码排序算子，禁止在 `win/` 中重写第三套串流策略。
- daemon backend 变更仍由 `daemon.windows_wezterm_backend` owner 处理。
- DAGPipe 当前真源是 `android/docs/dagpipe/windows-remote-access-client.graph.json`；旧 Windows function map / mainline map / shell manifest 已删除，不再作为 owner 真源。

## Packaged 门禁

- Sandbox preload 源用 `.cts`，main 只加载生成的 `preload.cjs`。typecheck/build 不能证明 packaged preload 可加载。
- `connected` 不等于 mirror ready。首个 `buffer-sync` revision 前禁止发 visible-range request，否则 daemon 会显式报 mirror not ready。
- 完成必须在真实 Windows packaged app 上自动证明：bridge 存在、连接无 error、输入唯一 marker、DOM rows 匹配命令和输出。
- Smoke 使用固定专用 session 或唯一明确 sessionName；结束按 sessionName 清理。App/helper、CDP tunnel、SSH holder 只按明确 PID/session 关闭，禁止 broad kill。
- Session discovery/create/close UI must call shared daemon control helpers. Do not fork control wire semantics in Windows UI; verify UI list and daemon final list agree after close.
- Desktop pane/tab composition must use shared `PaneStage`, `PaneTabs`, and workspace-model operations. Keep one stable runtime per tab id; focus switches must not reconnect. Packaged proof records daemon attached/ready counts before and after focus switch, isolated markers in each pane, then closes one tab and proves the sibling still receives a new marker.
- Windows file browser must keep provider IO in `win/electron/windows-file-system.ts`, UI projection in `win/src/WindowsFileBrowserPanel.tsx`, and preview/path policy in shared `FileBrowserCore`. Packaged proof opens a real Windows fixture, compares Markdown source-to-DOM, proves binary disabled, and confirms daemon session counts stay unchanged.
- 生成物 `win/dist/`、`win/dist-electron/`、`win/out/`、evidence 不进 git/MemPalace。

## 按变更选择验证

```bash
pnpm --dir win run type-check
pnpm --dir win test -- --reporter dot
pnpm --dir win run build
pnpm --dir win run package
```

这些是可用入口，不是每次修改都全跑的固定序列。纯文档/Skill 修改只做针对性检查；源码运行时变更跑受影响测试和类型检查。影响 Electron main/preload、启动、打包或已安装行为时，构建并部署真实 Windows 包，运行对应 source-to-DOM gate；只完成本地命令不得宣称 packaged app 可用。

## iTerm2-style Remote Access Gate

- 先更新 `android/docs/dagpipe/windows-remote-access-client.graph.json`，确认 host/profile、session catalog、sidebar projection、workspace projection、shared terminal rendering、statusbar projection 的入口、依赖、success/failure/cleanup 终点。
- 当前静态 DAG 已通过 Phase 0；它只证明 Windows remote-access composition 的形状，不证明 profile/sidebar/statusbar 已实现，也不证明 shared renderer 内部 graph。
- 再改 `win/src` / `win/electron` / `win/docs`。禁止在 Windows UI fork daemon session truth、transport、buffer、renderer、mirror 或 file preview policy。
- 完整 remote-access 功能交付的 packaged smoke 覆盖 sidebar、workspace、terminal、statusbar、file browser 和 session cleanup；局部修复只重验受影响行为，复用其余有效结果。
