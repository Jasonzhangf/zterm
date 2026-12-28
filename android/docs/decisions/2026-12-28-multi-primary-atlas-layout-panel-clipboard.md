# Multi-Primary Atlas, LAN/Relay Auto Strategy, Layout Grouping Editor, and Per-Panel Screenshot Clipboard

- Date: 2026-12-28
- Status: Accepted (aligned via `/grill-me`)
- Branch: `fix/win-chord-and-floating-orb-20261226`
- Scope: `rust/crates/zterm-network`, `rust/bins/zterm-media-rs`, `packages/shared`, `android`, `harmony`, `mac`, `win`

## 1. Problem Statement

1. Multi-primary sharpness: When wide-screen Android tablets (e.g., Galaxy Tab S9 Ultra) show 2 or 3 main panes side-by-side from a single merged host Atlas, `primary-quarter` only allows 1 primary tile at full resolution and crushes the 2nd and 3rd main panes to 1/4 area.
2. LAN vs Relay bandwidth strategy: Under LAN direct connections, secondary rail tiles should stay crisp instead of being crushed to 1/4 area, while wide-screen devices use large-screen multi-pane ergonomics. Under WAN/Relay, bandwidth should automatically fall back to multi-primary `K大+M小` (`K` crisp main panes + scaled/throttled secondary rail tiles).
3. Layout editor visibility and editing: `WorkspaceLayoutEditor` previously showed only a flat slot list with a single `主位` badge. Users could not see which slots belong to the same host stream group, could not assign multiple main panes (`主位 1/2/3`), could not distinguish `大窗` vs `侧栏小窗`, and could not toggle merged vs solo streaming per slot or override LAN/WAN policy.
4. Per-panel micro-actions and screenshot-to-global-clipboard: Each panel needs compact inline controls, including a one-tap silent screenshot button that copies the panel image to both local clipboard and global `ClipboardHub` so it can be pasted directly into any terminal or remote-window panel.

## 2. Architecture & Contracts

### 2.1 Multi-Primary Atlas (`K大+M小`)

- Primary owners:
  - `rust/crates/zterm-network/src/atlas_bandwidth_policy.rs` (+ declared/generated tables)
  - `rust/bins/zterm-media-rs/src/workspace_atlas_chips.rs` (`// @chip:circuit-pure`)
  - `rust/bins/zterm-media-rs/src/workspace_atlas_policy.rs`
  - `rust/bins/zterm-media-rs/src/workspace_atlas.rs`
  - `rust/bins/zterm-media-rs/src/stream_start.rs`
  - `rust/bins/zterm-media-rs/src/main.rs`
  - `rust/bins/zterm-media-rs/src/host_stream_control.rs`
- Packing semantics:
  - Single Atlas group supports `2..=9` members inside the `4096×2304` (`MAX_ATLAS_AXIS=4096`, `MAX_ATLAS_PIXELS=4096*2304`) envelope.
  - Supports `K ∈ {1, 2, 3}` primary panes at full native resolution plus `M` secondary rail panes at 1/2 edge (1/4 area) with throttled FPS (e.g., `1+4`, `2+4`, `2+6`, `3+6`).
  - Overflow beyond 9 members on the same host splits automatically into a second Atlas group.
  - Persisted shared-group and host-suggested group caps expand from 5 to 9.
- Wire contract (backward-compatible):
  - `primaryTargetIds?: string[]` (ordered unique primary target IDs; falls back to `[targetId]` when omitted).
  - `atlasPolicyOverride?: 'auto' | 'uniform-native' | 'multi-primary-quarter'`.
  - When multiple clients subscribe concurrently to the same host Atlas, the encoder uses the union of all active unpaused subscribers' primary sets:
    - Union size `<= 3` with scaling allowed -> multi-primary `K大+M小` (`PrimaryPlusQuarter`).
    - Union size `> 3` -> `UniformNative` (never crush any active client's focused main window).

### 2.2 LAN Direct vs Relay/WAN Auto Strategy

- Effective mode resolution is table-driven (Single PDP):
  - Explicit `atlasPolicyOverride === 'uniform-native'` -> `UniformNative`.
  - Explicit `atlasPolicyOverride === 'multi-primary-quarter'` -> `PrimaryPlusQuarter` (multi-primary `K大+M小`).
  - `atlasPolicyOverride === 'auto'` (default):
    - LAN direct route -> `UniformNative` (all panes crisp native resolution; wide screens default to 2-column split, up to 3 on ultra-wide, without overriding a user's active layout choice).
    - Relay/WAN route -> `PrimaryPlusQuarter` (multi-primary `K大+M小`: all `K` main panes crisp, secondary rail panes 1/2 edge + throttled FPS).
- Per-subscriber lane isolation: network classification tracks LAN vs WAN per subscriber so a weak WAN phone does not downgrade a concurrent LAN tablet's quality lane.
- Manual override toggle is exposed in both the workspace top bar (`WorkspaceTabStrip`) and `WorkspaceLayoutEditor`.

### 2.3 Layout Editor Visualization, Editing & Persistence

- Primary owners:
  - `packages/shared/src/react/quad-main-split-policy.ts`
  - `packages/shared/src/remote-window/stage-layout-config.ts`
  - `android/src/lib/types.ts`
  - `android/src/lib/workspace-persistence.ts`
  - `android/src/pages/WorkspaceLayoutEditor.tsx` & `WorkspaceLayoutEditor.css`
- Persisted `AndroidWorkspaceState` fields:
  - `quadMainColumns?: 1 | 2 | 3`
  - `quadMainPaneIds?: string[]`
  - `atlasPolicyOverride?: 'auto' | 'uniform-native' | 'multi-primary-quarter'`
  - Existing per-tab `streamIsolation?: 'solo'`
- Narrow-screen safety: opening a wide-screen 2/3-column layout on a narrow phone degrades only the visible column projection (`resolveEffectiveQuadMainColumns`) without mutating persisted `quadMainColumns` or `quadMainPaneIds`.
- `WorkspaceLayoutEditor` displays and edits:
  1. Display roles: `主位 1 / 2 / 3（大窗）` vs `侧栏小窗`, promote/demote, reorder, and 1/2/3 column selector.
  2. Stream groups by host: clear group header summarizing active mode (e.g., `合并同流 · 2大+4小`, `局域网高清 · 6原画`, or `独立流`), per-slot merge/solo toggle via `toggleSlotMergeIsolation`, and layout-level `auto / uniform-native / multi-primary-quarter` policy override.

### 2.4 Per-Panel Micro-Actions, Silent Screenshot & Cross-Terminal Paste

- Primary owners:
  - `android/src/lib/panel-screenshot-clipboard.ts` (new helper + unit tests)
  - `android/src/pages/TerminalWorkspaceStageProjection.tsx`
  - `android/src/pages/workspace.css`
  - `android/src/pages/TerminalPage.tsx`
  - `android/src/components/terminal/RemoteWindowOverlayController.tsx`
  - `android/src/pages/WorkspaceTabStrip.tsx`
- Button density (compact semi-transparent controls, zero clutter on 2/3-column tablets):
  - Main panel top-right: 3 icons (`截屏拷贝`, `独立浮窗` for stream panes, `更多 ⋯`).
  - `更多 ⋯` popover: resolution/scale toggle, merge/solo toggle, refresh/reconnect, replace, close.
  - Side-rail small tiles: `截屏` + `关闭` only.
- Silent 1-tap screenshot pipeline:
  - Stream panes: grab current rendered frame instantaneously (video/focus canvas crop -> PNG blob/base64); fall back to host native `screencapture` only when live frame is unavailable.
  - TUI panes: capture terminal canvas/DOM projection to PNG.
  - Write PNG to local device clipboard (when supported) and global `ClipboardHub` via `appendLocalClipboardStack` + `publishClipboardHubItem`.
  - Show a lightweight non-blocking toast confirming copy; do not open a blocking preview modal.
- Cross-terminal and remote-window paste:
  - When pasting (toolbar button or `Ctrl+V` / `Cmd+V`) into any TUI terminal or remote-window panel and the latest global clipboard item is a screenshot image, upload/sync PNG to the target host via the existing `paste-image` / clipboard transfer pipeline and trigger paste (`paste-image` for TUI; host clipboard + `Cmd+V`/`Ctrl+V` for remote GUI windows).

## 3. Verification & Delivery Gates

1. Zero handwritten policy compliance (`test:zero-handwritten-policy`), UI design check (`test:ui-design`), `test:v1-appsdk-governance`, `test:repo-appsdk-governance`, and `test:feature-registry`.
2. Rust unit tests + release build: `cargo test --manifest-path rust/Cargo.toml -p zterm-network -p zterm-media-rs` and `cargo build --manifest-path rust/Cargo.toml --release -p zterm-media-rs`.
3. Shared + Android + Mac typecheck and targeted vitest suites.
4. Isolated L5 empirical gate on `emulator-5554` (`terminal-real-device-evidence.ts`) + `check-empirical-evidence.mjs --platform android`.
5. Tab S9 Ultra (`100.68.203.50:36651`) in-place `adb install -r` (preserving dataDir/firstInstallTime) + visual screenshot verification.
6. Rollout: Android Relay OTA, HarmonyOS Web-OTA, host `zterm-media-rs` deployment (Mac + Windows `jason-hw-desktop` with `.bak`), and Mac OTA / Windows desktop build.
