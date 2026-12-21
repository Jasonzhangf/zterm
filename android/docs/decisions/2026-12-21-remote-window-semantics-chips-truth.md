# Remote-window semantics / geometry / stream budget chips truth (`zterm-network`)

日期：2026-12-21
状态：active

## 结论

`rust/crates/zterm-network/src/remote_window_semantics.rs` 是远程窗口目标语义、布局几何、
串流码率预算、playout delay 与 ICE direct-tier 分类的唯一真源，共 14 条 2-chip 电路
经零 import `network_wasm` 导出：
`window.semantics_target`、`window.semantics_groups`、`window.semantics_default_target`、
`window.display_source_size`、`window.media_content_rect`、`window.aspect_rect`、
`window.zoomed_content_rect`、`window.canvas_pixel_size`、`window.normalized_point`、
`window.tiled_viewer_crop`、`window.preview_slots`、`window.stream_bitrate`、
`window.playout_delay`、`window.ice_direct_tier`。
`packages/shared/src/remote-window/remote-window-semantics.ts` 只保留类型/质量预设、WebRTC
receiver mutation、视频 profile 组合（依赖 game-mode/ABR 已迁移算子）和中文展示格式；
目标分组、布局换算、点映射、裁切、预览格、码率/延迟/ICE 判定全部走 wasm 薄壳。

- AppSDK 复用：像素预算 preset 选择、playout delay 精确/balanced 回落与 ICE direct tier 裁决
  改用 `pipeline_runtime::operators::lut::ordered_rule_decide`，保留原默认表兜底与优先级。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/remote_window_semantics.rs`
  （`// @chip:circuit-pure`，零 `if`/`match`；冷表 `PIXEL_BUDGET_PRESET_TABLE`、
  `PLAYOUT_DELAY_RULES`、`ICE_DIRECT_TIER_RULES` 以 `@table:decisions` 声明并在
  `rust/bins/zterm-media-rs/src/ontology.rs` 注册对象与 ChipRegistryRow）。
- TS 薄壳：`workspaceWindowPixelSize`、`computeResolutionScaledBitrateBps`、
  `computePixelBudgetBitrateBps`、`classifyIceCandidateDirectTier`、
  `applyVideoReceiverPlayoutBuffer`（仅保留 receiver 写入）、`isDesktopDisplayTarget`、
  `remoteWindowTargetArea`、`resolveRemoteWindowAppName`、`getRemoteWindowAppGroupId`、
  `buildRemoteWindowAppTargetGroups`、`resolveDefaultRemoteWindowTarget`、
  `resolveRemoteWindowSourceRect`、`resolveRemoteWindowDisplaySourceSize`、
  `resolveRenderedMediaContentRect`、`resolveAspectRect`、`resolveRemoteWindowCanvasPixelSize`、
  `resolveZoomedContentRect`、`resolveRemoteWindowNormalizedPoint`、
  `resolveRemoteTiledViewerCropRect`、`buildRemoteWindowPreviewSlots` 调用 wasm。

## 验证门禁

- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`：406 circuits / 854 chips / 21 circuit-pure files / 0 errors
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `cargo test --manifest-path rust/Cargo.toml -p zterm-network`
- `pnpm --dir packages/shared exec vitest run src/remote-window src/fsm src/workspace`
- `packages/shared` build type-check
