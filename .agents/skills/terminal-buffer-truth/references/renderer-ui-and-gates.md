# Renderer, UI Shell, Performance, Field Diagnosis & Verification Gates

Detailed L2 reference for `terminal-buffer-truth` covering `CQRS Projection`, `Level-Based Reconciliation`, `Backpressure`, anti-patterns, diagnosis, and closeout lessons.

## 1. Renderer Window & DOM Renderer (`CQRS Projection`)

- `client.renderer_window` owns `follow / reading / renderBottomIndex / visible range / immutable render snapshot / next-RAF commit`; `renderTopIndex` is derived from `renderBottomIndex - viewportRows`.
- `client.dom_renderer` owns `TerminalView` / `VisibleRow` / `TerminalPreviewRow` / `mirror-fixed` zoom-pan / shared cell render / theme DOM projection. It never requests transport, mutates sparse truth, or owns mode state.
- Monotonic render store: reject any render snapshot with `revision < publishedRevision` (`session.render-store.revision-regression-drop`); reset revision only on explicit session destruction/rebuild. Commit compares immutable snapshot content (never object reference equality) to avoid short-circuiting mutated live buffers.
- Block/shade/quadrant glyphs (`U+2580..U+259F`): render via JS-computed RGB fill/gradient/pattern (no `color-mix(...)` dependency in Android WebView). Default color sentinel is `256/256` (`bg=256` paints `theme.background`, never `transparent`).
- Normalize extended-color ANSI colon syntax (`38:2::r:g:b`, `48:2::r:g:b`, `38:5:n`, `48:5:n`) to semicolon syntax before parsing.
- Cell width comes from measured client pixel width (rejecting anomalous full-screen glyph probe measurements); double-width cells use `2 * measuredCellWidthPx`. Never trust `1ch / 2ch`.
- Pinch zoom uses CSS `zoom` on an independent canvas layer (never `.term-grid`), deriving `viewportRows = ceil(clientHeight / (physicalRowHeight * visualScale))` in the shared renderer geometry entry in the same pass (never dividing padding twice in DOM projection).
- Follow mode aligns `renderBottomIndex` to latest tail via rAF coalescing (no per-packet network debounce) and renders gaps as blank placeholders without prefetching. Reading mode starts only on user scroll gesture (never programmatic scroll, live tail refresh, or IME/relayout). Exit reading only on: re-entry, scrolling to bottom, or user input.
- Hidden/non-visible tabs must not remain mounted in DOM (`renderer scope === visible pane`).
- High-pane blank tail: when cursor is visible above an all-blank tail window, initial follow anchor may land on `cursorRowIndex + 1`; cursor metadata still never triggers body repaint.
- Reading shift re-anchor: remap native scroll to `effectiveRenderBottomIndex` only when previous frame padding delta exceeds viewport height.

## 2. UI Shell, QuickBar, IME & Session Preview Truth

- UI shell owns container position, clipping, and keyboard lift only. IME/keyboard never enters buffer/render truth or triggers upstream `onResize` / tmux row changes.
- Consume `keyboardInsetPx` exactly once: `terminalStageBottomPx = measuredQuickBarHeight + safeOffset + terminalImeLiftPx`, `quickBarShell.bottom = safeOffset + terminalImeLiftPx`. `TerminalQuickBar.onMeasuredHeightChange` reports true chrome height without subtracting `keyboardInsetPx`. Stage wrapper holding `PaneStage` must use `display:flex; flex-direction:column; min-height:0`.
- QuickBar 3-column layout: left 6 fixed keys (`状态 / ↑ / 键盘` and `← / ↓ / →`), middle 2 scrolling shortcut rows, right tool strip (`文件 / 图片 / 同步 / 截图`). Non-interactive shell clicks must never leak to terminal/`ImeAnchor`.
- `ImeAnchor`: keep `editable / composing / selection` as single truth (`commitText / finishComposingText` call `super`). Only explicit keyboard action shows IME. Plain letters use editable/IME text; Ctrl/Alt/arrows/Esc use hardware key path even when `allowDomFocus=false`. Normalize CR/LF in committed text to spaces solely inside `terminal.keyboard_ime`.
- Gesture arbitration under `mirror-fixed`: if horizontal offset `> 0`, right swipe belongs to `TerminalView` crop pan and calls `stopPropagation()`. Only when offset is already `0` and touch starts in left 64 CSS px edge hot zone (`x=56` drawer, `x=88` crop pan) may drawer take over. If no horizontal pan chain exists, keep tab swipe available.
- `ACTIVE_SESSION` is the sole persisted active tab truth; `ACTIVE_PAGE.focusSessionId` must not override it.
- Remote screenshot shell states: `capturing -> transferring -> preview-ready` with explicit failure boundaries and user-triggered `save / discard` (never auto-save and claim success).
- Session preview (`JunctionPreviewLatticeV1`, `junction-preview-layout.ts`): read-only shared `TerminalView` (`active=false`, `live=true`, `mirror-fixed`, `allowDomFocus=false`), full-size coordinate-keyed cells with crop/translate (no `scale`), edge tap shifts focus only, stale cell shows `+`, legacy `zterm:session-preview-selection:v1` neither migrated nor read/written. Only visible occupied cells join live body subscription while preview is open; backgrounding returns to baseline. Native `BackgroundService` holds bounded `PARTIAL_WAKE_LOCK` only while `sessionCount > 0` without owning sockets/routes/session truth. Preview activation puts target into focused slot and switches active session via the single page owner; close/right-swipe/Back restores captured `{ activeSessionId, slotIds, focusSlot }`.

## 3. Performance Repair Boundary

- `resource.renderer_window` may hand an explicitly immutable snapshot to `resource.client_sparse_buffer`'s render-store projection edge after renderer equality checks.
- Performance traces are bounded metadata-only O(1) rings keyed by `traceId + mirrorRevision + subscriberId` (`capture -> canonicalize -> mirror commit -> send -> client rx -> buffer apply -> RAF -> render commit`). Never log terminal rows/cells to trace or stdout/stderr (`mirror.flush.inspect` / `changedLinePreview` banned in `terminal-mirror-runtime.ts`).
- Weak-network tests use an out-of-band transparent TCP byte proxy verifying byte equivalence without parsing payloads.

## 4. Anti-Patterns (Always Reject)

- Snapshot / stream-mode / second planner / viewport prefetch pipelines.
- Daemon triggering tmux capture on `head/range` requests, mutating mirror state from client status, tearing down sibling mirrors on single subscriber detach, or calling `tmux kill-session` on mirror release.
- Treating `ws.OPEN`, `mux-ping`, `pong`, `title`, `input-ack`, or `latestEndIndex` as terminal row freshness truth (only `buffer-head` / `buffer-sync` update `lastTerminalActivityAt`; only row-level source/payload/sparse/DOM parity proves freshness).
- Clearing local buffer on `local window invalid`, `anchor mismatch`, or `head mismatch`.
- Renderer requesting buffer directly, buffer manager mutating `follow/reading`, or UI/chrome compensating for missing body truth.
- `ws.close()` / `reconnectSession()` / `force-replace` inside input runtime, drawer, or foreground callbacks.

## 5. Mandatory Close-Loop & Field Diagnosis

Minimum close-loop matrix: initial connect, cold-start single active tab paint, tab switch paint, background resume, ASCII/space/Enter input parity (no local echo), reading scroll up, input exits reading, daemon restart recovery, prompt/input row style parity (`char / fg / bg / flags` + independent cursor metadata), same-session retry, inactive tab stops polling without closing transport, multi-session isolation on same target, foreground resume reuses transport.

| Symptom | First Layer to Check |
| --- | --- |
| Slow tail catch-up or huge initial frames | daemon staged runtime (`compact i/t/w/s` vs legacy `cells[]`) & client buffer manager jump/split |
| Input sent, no refresh for seconds | `lastTerminalActivityAt`, pending `tail-refresh`, `buffer-sync -> apply -> RAF` chain, dead active transport |
| Reading snaps back to bottom | renderer mode latch / programmatic scroll misclassified as user gesture |
| Blank/flash on chunked refresh | wire normalizer dropping frame identity or `client_buffer_frame_assembly` partial publish |
| Brief wrong frame then normal | mutable live buffer reference passed to render store |
| Voice/CJK commit needs extra char | same-end new revision blocked by in-flight guard or dropped `buffer-head.cursor` |
| Long input drops bytes or executes newlines | `terminal.keyboard_ime` CR/LF normalization & byte-exact SHA-256 source/target test (with `stty -echo` prelude) |
| High latency / stale row after sparse patch | `visible repair ledger` + source/payload/sparse/DOM parity gate |
| `ws=null + reconnecting + no pending intent` | stale reconnect bookkeeping blocking explicit resume |
| `mux-channel-open timeout` | daemon release artifact stale relative to client mux protocol (`daemon:prepare-release` -> install -> restart -> `/health` PID/uptime) |
| Container shrink goes black | `TerminalStageShell` column-flex `min-height:0`, shell memo comparator omitting measured insets |
| Copy-mode long-press menu missing | native `setLongClickable(false)` + `setOnLongClickListener(v -> true)` before DOM touch chain |

## 6. Key Historical Closeout Baselines

- **Mac packaged app launch**: sign with persistent Keychain identity (`ZTERM_MAC_SIGN_IDENTITY` -> `Apple Development:` -> `ZTerm Local Code Signing`; never ad-hoc or `open -n`), execute binary directly with `--remote-debugging-port=<port> --user-data-dir=<evidence>/user-data --no-sandbox`, kill stale PIDs before launch, verify `/json/version` + `/json/list`.
- **Multi-pane split truth (2026-06-01)**: split tree (leaf pane + row/column split node + ratio), not flat columns; test nested drag resize in packaged smoke.
- **Layout ownership (2026-07-12)**: tmux/mirror capture owns geometry; never put `viewportCols` / `widthMode` in render geometry revision key or synthesize 80 cols.
- **Android upgrade stale screen (2026-08)**: verify `dumpsys package`, `pidof`, and `am force-stop` cold start before touching storage; fix process handoff in native updater, never wipe WebView data.
- **Testing isolation**: keep `resetClientDebugSnapshotForTests` and `cleanup` at file scope so `DebugRegistry` fail-fast duplicate checks pass.
- **Isolated port**: `verify-zterm.sh` must use an isolated test port, never live service port `3333` (the legacy `daemon:mirror:close-loop` loop was retired after its Node daemon lab was deleted).
- **Canonical plans**: `android/docs/daemon-mirror-test-plan.md`, `android/docs/terminal-test-loop-checklist.md`.
