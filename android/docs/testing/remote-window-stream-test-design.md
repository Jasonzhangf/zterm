# Remote Window Stream Test Design

## Scope

Feature id: `desktop.remote_window_stream`

This gate covers remote app/window and iTerm2 pane video streaming from a daemon host to Android, plus the future input-return contract. The stream is a desktop media resource, not terminal buffer truth.

This scope is independent of the terminal buffer/render/daemon-mirror
truth chain. Changes limited to the remote-window decoded-frame projection
therefore do not require terminal-buffer L5 or daemon mirror close-loop gates.
Applicable incremental evidence for this slice is the focused remote-window
RVFC/composite tests, Android type-check and feature/UI gates, the WebRTC
loopback gate, and an install/launch smoke check on an available Android
device. These do not replace the feature-completion gates listed below:
installed-WebView rendered-pixel proof and live iTerm2-pane pixel proof remain
required before `desktop.remote_window_stream` is complete.

## Current Implementation Status

The implemented Android/catalog slice started narrower than feature completion:

1. `TerminalPage` renders the remote-window floating entry and passes only the active session id plus the SessionContext catalog request callback.
2. The picker requests the daemon `RemoteWindowStreamTargetManifest[]` catalog, collapses same-app app-window rows into one app row, keeps iTerm2 pane rows collapsed behind an explicit group until expansion, and surfaces explicit partial/top-level errors. Same-app child windows are not shown as small picker tiles; after one concrete target is opened, sibling windows are switchable inside the active video container through a primary-plus-children layout.
3. Selecting one manifest locks a floating overlay shell to that target; the floating video surface sizes from the selected manifest crop aspect ratio before stream start and from daemon `started.capture.frameWidth/frameHeight` after stream start, same-app sibling windows render as three child tiles in a horizontally scrollable top rail above the large primary video inside the same locked video container, each non-active child shows a screenshot thumbnail so the user can identify the window before switching, toolbar drag repositions only the floating projection, resize keeps the toolbar reachable, the explicit fullscreen button or double tap/double click on the video surface enters fullscreen for standalone overlays; an embedded resource-drawer half-sheet is passive and only its drawer grip enters embedded fullscreen, Back/minimize returns to floating, and close invalidates the UI state. Fullscreen defaults to sending the remote target fill resize request while local drawing/input projection remains aspect-fit and may zoom in, but it must never shrink below fit; there is no minimap/viewport overlay. The manual "fill" action reissues the same daemon `window-resize` owner request for the selected remote target.
   - When the overlay is embedded in `ResourceBottomSheet`, the close button must close both the overlay stream and the owning resource sheet through `onCloseEmbedded`; the sheet must not remain open or reopen the picker after the overlay reaches `closed`.
4. While the picker is open, `TerminalPage` suppresses the terminal quickbar/input shell and asks the existing IME owner to hide the system keyboard. Once a remote-window stream is target-locked, floating and fullscreen modes keep the QuickBar available above the overlay; the whole locked video container consumes the TerminalPage-measured QuickBar chrome plus IME bottom inset so sibling tiles and the primary video move together instead of being covered. QuickBar keyboard/text/paste/arrow actions and Android IME committed text/backspace/key events route to `remote-window-input` only for supported app-window OS-event targets; current `tmux-input` / `iterm2-api` routes are projected as read-only and must not publish an input context or send unsupported events.
5. Before stream start the shell displays an honest setup/waiting state. It does not claim that capture started and does not use terminal mirror, sparse buffer, renderer rows, screenshot runtime, or any synthetic frame source as video.

The current real-video implementation slice now additionally binds:

1. `remote-window-stream-start-request` / ICE / status / stop protocol over the existing active session transport.
2. Android `createRemoteWindowReceiverRuntime()` WebRTC recvonly setup and `<video data-testid="remote-window-video">` receiver surface.
3. Daemon `startStream()` / `addIceCandidate()` / `stopStream()` lifecycle in `src/server/remote-window-stream-daemon.ts`.
4. Daemon `startScreenCaptureKitFrameSource()` real macOS ScreenCaptureKit process source, RGBA-to-I420 conversion, `RTCVideoSource` feeding, and exactly-once cleanup.
5. Mac local live proof for a generic app-window marker: temporary native AppKit window -> catalog target -> ScreenCaptureKit capture -> WebRTC receiver -> pixel oracle. This does not replace the required Android rendered-pixel gate.
6. Android overlay maps video-surface input/key/scroll events through separate deterministic Direct Touch and Mouse Emulation sequences. Touch tap emits one click; single-finger touch movement emits realtime scroll with `moveCursor=false`; two-finger scroll/pinch locks after commit; Mouse Emulation emits real pointer down/move/up. The overlay is the only long-press timer owner. Composite coordinate events carry the daemon layout generation; daemon rejects missing/stale generations and points outside the published layout, then maps through the same source/canvas rectangles used by capture. Keyboard/text/paste remain layout-independent. Screenshot is separate and emits no focus/input.
7. Remote-window QuickBar input is projection-only: terminal/tmux/iTerm-specific actions such as tmux copy are disabled/grey while generic key, text, paste, arrows, image paste, and keyboard invocation remain available. Android IME committed text and native key/backspace events route to the active remote-window stream while the context is active. QuickBar image paste uses `pasteTarget.kind=remote-window` only while the active focus context is the remote window; terminal surface focus clears that context and returns the same image action to the terminal Ctrl+V paste path.
8. Video quality is one stream-group profile transaction. `smooth` is the default preference and `quality` is selectable; one typed profile carries bitrate, capture dimensions, cadence, maximum frame age, interaction state, and overview budget. Receiver/host telemetry classifies network, host capture/encode, Android decode/render, and latency-only pressure separately; two matching samples step down one level, severe pressure may step down one level immediately, and a 12-second stable window restores one level. Updates are single-flight/latest-wins `desired -> inFlight -> applied | rejected`, matched by request id, stream group, and revision. Daemon reserves overview inside one total budget, protects focus first, preserves sender encoding structure, updates the existing `SCStream` in place, and rolls every mutated lane back on failure. No ACK means no applied UI truth; no update rebuilds stream, receiver, capture, transport, or layout.

Still pending for feature completion:

1. Android real-device rendered-pixel proof through the installed WebView receiver.
2. Live iTerm2-pane stream pixel proof through the same ScreenCaptureKit/WebRTC path.
3. iTerm2/tmux-specific input-return proof.
4. OTA/Relay publish for this interaction slice. Local debug APK build and
   install/launch smoke evidence are recorded on the candidate commit message.

Current executable gates:

- `src/lib/remote-window-message-runtime.test.ts`
- `src/lib/remote-window-overlay-runtime.test.ts`
- `src/lib/remote-window-touch-action-runtime.test.ts`
- `src/components/terminal/RemoteWindowOverlay.test.tsx`
- `src/lib/remote-window-receiver-runtime.test.ts`
- `src/pages/TerminalPage.remote-window-overlay.test.tsx`
- `src/contexts/session-context-remote-window-runtime.test.ts`
- `src/contexts/session-context-socket-message-runtime.test.ts`
- `src/server/remote-window-stream-daemon.test.ts`
- `src/server/terminal-message-runtime.test.ts`
- `src/lib/remote-window-input-mapping.test.ts`
- `src/lib/remote-window-video-quality.test.ts`

## White-Box Gates

1. Resource/function/mainline gates
   - `src/lib/resource-registry-truth.test.ts`
   - `src/lib/function-map-resource-truth.test.ts`
   - `src/lib/mainline-resource-call-map.test.ts`
   - `src/lib/function-wiki-truth.test.ts`
   - `src/lib/feature-registry-truth.test.ts`

2. Coordinate normalization
   - Enumerate generic macOS app windows through daemon-side window catalog truth and produce `app-window` manifests.
   - Convert macOS window frame and flattened iTerm2 pane frames into one top-left pixel coordinate space.
   - Red-test inverted-y math after split-tree flattening; `pane.y` must not be inverted again once it is content top-left.
   - Cover Retina scale, multi-display origin, title/tab/content inset, pane split divider, and rect-out-of-bounds rejection.

3. iTerm2 split tree flatten
   - Flatten nested vertical/horizontal split tree into leaf pane rectangles.
   - Preserve session id, tab id, tty, grid size, and title metadata.
   - Reject missing or ambiguous pane targets.

4. tmux reverse lookup
   - Map `iTerm2 session tty` to `tmux list-clients #{client_tty}`.
   - Return tmux session/window/pane ids when present.
   - Preserve non-tmux iTerm2 panes as explicit `iterm2-pane` targets without fake tmux ids.
   - Non-tmux panes must remain selectable; tmux metadata is enrichment, not a selection precondition.

5. Multi-source catalog errors
   - If generic app-window enumeration succeeds and iTerm2 API fails, return selectable app-window targets with an explicit iTerm2 catalog error.
   - If a requested catalog source fully fails and no targets remain, return a top-level explicit error.
   - Do not silently hide source errors as a fallback success.

6. Overlay state machine
   - Current minimal slice: `targetLocked/fullscreen + Back -> targetLocked/floating`
   - Current minimal slice: `targetLocked/fullscreen + minimize -> targetLocked/floating`
   - Current minimal slice: late catalog responses from an older request epoch cannot overwrite the current picker/closed state.
   - Current minimal slice: a catalog request that never settles must leave loading and show an explicit UI timeout within the bounded watchdog window; the picker cannot remain indefinitely at `读取中`.
   - Current minimal slice: `close -> closed`, with no frame source fabricated.
   - Current slice: `pickerOpen/fullscreen` reports shell suppression to `TerminalPage`; floating video reports suppression false so QuickBar returns while the stream remains open.
   - Current slice: `pickerOpen` suppresses QuickBar; target-locked fullscreen still suppresses terminal body subscription but keeps QuickBar visible above the overlay for remote-window input.
   - Current minimal slice: toolbar pointer drag captures the pointer, updates the floating projection from toolbar-local pointer moves as well as window moves, releases capture on end/cancel, remains bounded to the viewport, and is disabled in fullscreen; video/input surface gestures remain separate.
   - Current slice: the floating preview shell derives its initial video aspect ratio from the selected `windowBoundsTopLeftPx` / `cropRectTopLeftPx`, not from a fixed 16:10 preview frame; after `remote-window-stream-started`, the receiver projection uses daemon `capture.frameWidth/frameHeight` as the display aspect while preserving manifest crop coordinates for input.
   - Current slice: a floating preview can be resized from its bottom-left and bottom-right corners; the resized video surface keeps the selected source aspect ratio, left/right anchoring follows the grabbed corner, resize caps growth before the toolbar crosses the top viewport margin, and the overlay remains movable through the toolbar after resizing.
   - Current slice: a target-locked floating preview consumes TerminalPage-measured `bottomInsetPx` that includes QuickBar chrome and IME lift; an IME inset of `320` lifts the preview from its `118` base to `438px`, and a visible QuickBar also contributes to that bottom avoidance. Same-app child windows remain inside the same lifted video container, not in a bottom overlay strip. Fullscreen remains governed by safe-area layout plus overlay padding instead of changing page layout height.
   - Current slice: target-locked fullscreen consumes `bottomInsetPx` as overlay padding, not page layout height. While the keyboard is open, `bottomChromeInsetPx` may auto-lift the projection by the measured QuickBar chrome so the initial state is not covered. At 1x, one-finger movement belongs to realtime remote scroll unless the 250 ms hold has committed reliable remote drag. At scale > 1.01 one finger pans the local projection and emits no remote action; zoomed two-finger same-direction movement remains remote scroll. Mode/fit-fill/orientation/IME/surface changes only reproject locally with no automatic remote resize/start/stop. Exact-fill surfaces must keep the projection stable at scale one and must not use the IME inset as a reason to steal remote input.
   - Current slice: fullscreen entry only reprojects the local viewport; it does not send an automatic remote target `window-resize` fill request and must not restart capture, rebuild transport, or fake a local cover/crop as "fill". An explicit user remote resize is a separate operation that keeps local drawing/input mapping aspect-fit until the daemon returns updated target/capture truth.
   - Current slice: pinch zoom can only enlarge above fit; zoomed coherent two-finger same-direction movement emits realtime remote scroll without restarting the stream, scale > 1.01 single-finger movement pans the local projection with zero remote action, and there is no minimap/viewport overlay.
   - Current slice: QuickBar sequences map to remote-window key/text events for the active stream and do not call terminal input while a supported remote-window input context exists.
   - Current slice: unsupported iTerm2 pane `tmux-input` / `iterm2-api` targets are selectable for video but read-only for input; they do not publish `RemoteWindowInputContext`, do not send pointer/scroll/key payloads, and leave QuickBar routing on the terminal path.
   - Current slice: ImeAnchor input/backspace/key events route to remote-window input context while active; committed CJK, special symbols, and newlines are preserved exactly and do not leak into the terminal session under the video overlay.
   - Current slice: QuickBar image paste sends a remote-window paste target while the remote-window focus context is active, and after terminal surface focus activation the same image button calls the terminal paste path without a paste target.
   - Current slice: bitrate presets are remembered per selected desktop window identity, floating preview effective stream bitrate remains separate and always requests `2mbps`, untouched defaults remain `2mbps`, and entering Android phone fullscreen does not upgrade bitrate by itself. User selector changes update the active stream quality exactly once and do not call stream start again.
   - Current slice: backgrounding the app while a remote-window stream is active closes the overlay and stops the stream exactly once instead of letting ScreenCaptureKit/WebRTC continue offscreen.
   - Full stream slice: `fullscreenStream + Back -> floatingStream`
   - Full stream slice: `fullscreenStream + minimize -> floatingStream`
   - `close -> closed`
   - Back/minimize must not tear down capture, encoder, or WebRTC sender.
   - Close must release all stream resources exactly once.

7. Catalog transport readiness
   - Current minimal slice: target catalog requests use the existing open session transport only.
   - A session whose UI/runtime state is still `connecting` but whose physical session socket is already `OPEN` must be able to send exactly one `remote-window-targets-request`.
   - Catalog readiness must not reuse image/file paste readiness, because paste requires heavier terminal-session connected semantics.
   - If no open physical session socket exists, the picker must surface an explicit remote-window catalog transport error and must not wait for the paste timeout or emit `Active session is not ready yet`.
   - A background-service reentry may report the active session mux channel as `closed` before reopening it. Catalog readiness must wait within the bounded catalog-open budget for that same session to transition through `opening` to `open`; a stale physical socket bound to the closed channel must never be reused, and a channel that stays closed must fail with the explicit transport error at timeout.
   - If `requestTargets()` never resolves or rejects, the overlay's local watchdog must surface `远程窗口列表读取超时` and move to an error state without starting screenshot/video/terminal-buffer fallback.
   - The overlay catalog watchdog must be longer than the daemon app-window catalog timeout, and live catalog probes must wait longer than that daemon timeout; otherwise the client/test times out before the unique daemon catalog owner can return its explicit error.
   - The negative gate must prove catalog failure does not start screenshot, terminal buffer render, hidden video, or transport rebuild fallback.
   - The client holds no catalog projection cache. Opening the picker, re-reading admission, or entering an active stream each sends one `remote-window-targets-request` that reads the daemon-owned snapshot, so a newer daemon refresh is never masked by a client TTL. A closed physical transport must still return an explicit transport error even when a previous snapshot exists.
   - Daemon runtime startup warms one canonical full app-window+iTerm2 snapshot and the catalog runtime keeps it current with its own refresh loop. A client request must not trigger a trusted live enumeration; it projects the resident snapshot by requested source set and surfaces the owner's real result/error instead of substituting an empty catalog. A read before the first snapshot completes must wait for that daemon-owned refresh or fail with explicit `remote_window_catalog_not_ready`.
   - Snapshot responses must rewrite the top-level and nested error `requestId` to the current request so concurrent or later callers cannot receive another request's identity.
   - Overlay projection keeps the last successful catalog for the current active session and renders those rows immediately on picker reopen or manual refresh, while still re-reading the daemon snapshot in the background. The first uncached open may show a compact loading row; a reopen must not blank the target list.
   - While picker state suppresses the QuickBar, `TerminalPage` stage bottom reserve must be `0`; target-locked floating/fullscreen modes restore the normal QuickBar/IME chrome projection.

8. Input return policy
   - Android input/key events are sent only as explicit `remote-window-input` over an existing stream transport.
   - Client touch/input must pass through `remote-window-touch-action-runtime`: the overlay may classify hit-test coordinates and emit an action, but only the input-delivery boundary may report whether the action was admitted. `RW事件 SEND Y` is not sufficient E2E evidence unless the same test also observes the physical `WebSocket.send` / `RTCDataChannel.send` frame or the downstream typed ACK/NACK / `remote-window-error`.
   - Operation-scoped focus is daemon-owned: selecting a target, stream start, receiver attach, fullscreen entry, IME lift, pinch zoom, and local zoom-pan must not send focus intents. Every actual remote click/gesture/wheel/key/QuickBar/IME event must cause the daemon helper to check whether the selected app/window is already frontmost/focused; if not, it brings that app/window frontmost before injection. Client `focus` messages are accepted only as explicit/compatibility bring-front intents and must not be required for real input correctness; Android action paths must not prefix real input with focus.
   - Screenshot is a non-input operation: floating/fullscreen screenshot button must send no `focus`, must call the existing remote screenshot request owner with `target.kind=remote-window`, must save the returned original-resolution PNG on Android, and daemon must reject invalid target rect/window ids instead of falling back to full-screen capture.
   - Screenshot feedback is part of the black-box gate: click must immediately show a non-layout-changing overlay animation/progress state, completion must show an original-screenshot saved prompt, and tests must prove no local video/canvas screenshot path is used.
   - Same-app sibling window switching is a transactional stream handoff: the currently visible stream and complete projection must remain alive while the next concrete target stream starts, and only after the new receiver attaches may the old stream be stopped. The overlay state must carry pending handoff epoch plus previous/pending stream ids; stale start results must be stopped, handoff failure must show an explicit handoff error while preserving the current stream, and old-stream cleanup failure must show a separate cleanup error. The same-app window group and thumbnails must refresh from catalog/screenshot truth, but these refreshes are lightweight projection work: the client reads the daemon-owned resident catalog snapshot once on active-stream entry and retries only bounded read failures (the daemon owns the refresh loop), thumbnail screenshot refresh is single in-flight globally, missing thumbnails load before ready thumbnails are refreshed, and effect rebuilds must not duplicate in-flight screenshots or drop resolved thumbnail results. Floating/fullscreen default bounds plus secondary tile close controls must keep close affordances reachable. Thumbnail/screenshot failures remain explicit thumbnail status and must not clear stream truth.
   - Android video-surface pointer coordinates must resolve to daemon manifest global macOS top-left coordinates (`crop/window x + normalized * width`); DOM-relative or app-local coordinates are not accepted as a pass. After a fill request, normalization still uses the actual aspect-fit projected content rect until the daemon returns updated capture/manifest truth for the resized target.
   - Page-level phone logic gate: render real `TerminalPage`, open the remote-window picker, select an interactive app-window, replay touch pointer tap plus 1x touch movement and zoomed touch movement on `remote-window-video-surface`, and assert one `click` for the 1x tap, bounded `scroll` actions during 1x pointer move, and zoomed single-finger local pan with local projection movement, zero remote action, no release-time swipe, and no focus prelude. A separate 250 ms hold-drag gate asserts reliable pointer `down -> move* -> up` at 1x. The same gate must assert terminal input is not called, so QuickBar/terminal focus routing cannot hide a swallowed video-surface touch path.
   - Installed-phone L5 gate: when WebView DevTools is available, hook `WebSocket.prototype.send` and `RTCDataChannel.prototype.send` before the touch replay and assert at least one outgoing `mux-channel-message` contains `message.type === "remote-window-input"` for each action. If no frame appears, the failure is in client touch/action dispatch, not daemon AX/Quartz injection.
   - Touch tap must not be represented as pointer down/up; at release it emits one Android app-window `kind=click` action with mapped coordinates when unzoomed. At scale > 1.01, one finger pans the local projection and emits no remote action; a zoomed single-finger pointer-down does not invent a remote tap, hold, or drag. Two-finger coherent vertical motion emits remote scroll at every zoom level; a committed pinch remains local and cannot switch to scroll, and a committed scroll cannot switch to pinch. Pointer cancel after a remote down emits a reliable release. Mouse Emulation drag emits pointer `down -> move* -> up`. Negative gates prove no zoomed single-finger remote scroll/click/drag/double-tap, no scroll cursor movement, no gesture-mode switch after commit, no half-pinch stray scroll/click, and no duplicated long-press recognition.
   - Daemon-only legacy `gesture/swipe` compatibility may remain decodable for old clients, but it is not emitted by the current Direct Touch mainline and cannot satisfy realtime-scroll, reliable-drag, coalescing, or live-phone gates.
   - DOM positive-down/right scroll deltas remain the wire contract. The daemon must negate them exactly once when constructing macOS `CGEvent` wheel values.
   - The daemon macOS input schema must match the protocol union: legacy pointer/key events require `phase`; click and scroll events do not carry `phase` and must still decode and inject.
   - The daemon owns one persistent Swift input helper for a selected stream/runtime. Interactive app-window stream start must warm and readiness-check the helper without emitting focus/input, so helper cold start is not charged to the first realtime user operation. Click, pointer, scroll, daemon-only legacy gesture, and key sequences must not compile a fresh `swift -e` process per event. Each real input action first checks live frontmost PID plus matched AX focused window and only focuses/raises when needed. Explicit `focus` remains a separate compatibility operation, but Android real input must not enqueue focus before click/pointer/scroll/key. Continuous move/scroll older than the active profile's daemon-local age budget is dropped using its original receive time; reliable click/down/up/key/barrier is never discarded by that continuous stale policy.
   - Cross-device `clientSentAt` is debug metadata only. Daemon continuous stale/drop decisions use daemon-local receive/enqueue time, not Android/Mac wall-clock comparison. Red/green must prove missing, old, and future `clientSentAt` payloads can still be accepted when daemon receive time is fresh, an over-age continuous action is rejected before helper injection, and a five-second reliable drag still delivers its release.
   - Local action loopback is the required bridge before Android real-device proof: the live probe launches a temporary AppKit `.app`, starts a real app-window stream, maps local actions `click`, realtime `scroll`, reliable pointer `down/move/up`, and `key` into remote-window input payloads, and asserts AppKit stdout sees mouse down/up plus scroll and key markers. The same probe must run raw WebSocket and mux-channel paths with `ZTERM_REMOTE_WINDOW_PROBE_CLIENT_CLOCK_OFFSET_MS=-60000` so phone/Mac clock skew cannot be hidden by same-host tests, and with a 120 Hz continuous burst plus reliable barriers so phone/WebView coalescing, stable-sequence ACK, and ordering cannot be hidden by a serial probe.
   - Remote-window image paste must use the same paste-image upload owner but with an explicit remote-window target, causing daemon clipboard write plus Command+V injection for the selected stream. Terminal focus must remove that target and keep the existing terminal Ctrl+V path.
   - QuickBar key/text/IME input must use the same active stream id and target id as the visible overlay; stale stream ids after close/shrink/reselect are a failure.
   - The real `<video>` receiver is pointer-transparent; fullscreen and floating hit tests belong to the overlay video surface so user taps are not swallowed by media playback.
   - `bring-to-focus + os-event` matches the target AX window by manifest bounds, activates/raises it, and focuses target before forwarding mouse/keyboard/scroll.
   - `no-focus-steal + os-event` rejects generic app input explicitly.
   - `no-focus-steal + iterm2-api` and `no-focus-steal + tmux-input` may pass only for declared terminal-specific targets.

9. Catalog bandwidth isolation
   - With runtime debug disabled, queued `terminal.performance.trace` metadata must not be exported to the daemon through the session WebSocket; runtime debug export uses the dedicated HTTP observability channel.
   - Enabling runtime debug is temporary and expires, so a stale client setting cannot keep uploading diagnostics before remote-window video starts.

10. Stream protocol and lifecycle
   - `remote-window-stream-start-request` carries one selected daemon manifest plus a WebRTC receive offer over the existing session transport.
   - Android derives the remote-window video ICE servers from the current session traversal route: `rtc-direct` uses STUN-only direct ICE, `rtc-relay` uses TURN relay ICE, and direct WebSocket/Tailscale paths do not fabricate relay ICE.
   - `remote-window-stream-started` carries the answer, stream id, target id, and capture metadata; route/ICE diagnostics remain metadata and do not prove video success.
   - `remote-window-stream-ice-candidate` is tied to a stream id and cannot create or select a target by itself.
   - `remote-window-stream-status` can report `starting`, `streaming`, and `stopped`, but `streaming` requires real capture/media readiness from the daemon stream owner.
   - `remote-window-stream-stop-request` releases capture/media/timers exactly once.
   - `remote-window-error` for stream start/capture/media must not be converted into an empty catalog, waiting state, screenshot success, or terminal-buffer preview.
   - Backgrounding the app while a remote-window stream is active must call the stop owner exactly once, clear the overlay, and restore body/quickbar suppression baseline.

11. Android receiver state
   - Selecting a manifest starts media negotiation and moves from `targetLocked` to an honest stream setup state.
   - Receiver attach binds a stream id and media stream to the selected target.
   - Late started/status/candidate messages for a stale or closed stream cannot revive the overlay.
   - Back/minimize keep the same stream id; close sends stop.
   - The video surface must render a real `<video>`/receiver-backed surface or an explicit setup/error state. It must not read `TerminalView`, `sessionBufferStore`, sparse rows, screenshot preview state, or mocked frame data as the business source.

12. Daemon stream owner
   - Capture starts only from the selected target manifest and rejects missing targets, missing/invalid crop rects, permission failures, and media setup failures explicitly.
   - The two daemon permission gates have different jobs. The install-time `--permission-probe` must REQUEST the grant: it calls `CGPreflightScreenCaptureAccess()` once, then `CGRequestScreenCaptureAccess()` exactly once when permission is missing, then waits for macOS to apply the grant under one bounded deadline before re-checking once. A probe that only preflights makes macOS never prompt, so the Privacy list never gains a zterm entry and the first user must find the panel and pick the capture binary by hand. The runtime `remote-window-capture` child stays preflight-only: it evaluates `CGPreflightScreenCaptureAccess()` once and exits with code 5 before capture allocation, because the grant belongs to the install step and a running stream must never block on a dialog. Neither path may reset TCC state or change the TCC executable identity.
   - A startup timeout must stay attributable. When the capture child built its SCStream but delivered no frame, it prints a start line and no error, so the timeout message must carry the child's collected stderr and must name the zero-frame case apart from a generic timeout. The focus capture lane reports that case as `failureStage: focus-capture-first-frame`; every other capture-start rejection keeps `focus-capture-start`, so the two silent states stay distinguishable in the client error.
   - The session stage is a chain of real events, not a clock: `signaling -> negotiating-media -> awaiting-first-data -> awaiting-first-frame -> streaming`. `awaiting-first-data` opens on the real receiver attach, `awaiting-first-frame` opens only on the daemon's `capture-started` status, and `streaming` opens only on the first genuinely decoded frame. Stage transitions ignore events carrying another stream id, and neither post-connect stage may be advanced by a UI timer.
   - Capture frames must originate from ScreenCaptureKit/window capture and be fed into the WebRTC video sender; unit tests may inject a fake frame source only to lock lifecycle and cleanup.
   - A capture frame that arrives before `setLocalDescription` is not counted as sent and must not emit `streaming`; the daemon stores only the latest pending frame, flushes it once after the sender local description is ready, and drops it on stop/cleanup.
   - Continuous video refresh is a required live gate, not an optional quality check: the AppKit live probe must animate the selected app-window and assert `stopped.framesSent >= 3` on raw WebSocket, mux-channel, and Tailscale mux paths. A one-frame `trackSeen=true` / `framesSent=1` result is a red gate for “connected but frozen video”.
   - ScreenCaptureKit frame queue depth must remain bounded but not single-buffered. The daemon currently uses `queueDepth=3`; lowering it back to `1` can stall continuous app-window capture after the first frame when the sample callback synchronously converts/writes large RGBA frames.
   - Stream start must use a sender path that negotiates an actual `sendonly` video track. In the current `@roamhq/wrtc` runtime, `addTransceiver(videoTrack, { sendEncodings })` can produce an `inactive` answer even after ScreenCaptureKit sends frames; this is a red gate because Android waits for `ontrack`.
   - Bitrate apply preserves the sender's existing `RTCRtpSendParameters.encodings` count/order and changes only `maxBitrate`. The positive gate proves existing encodings are updated after a sendonly-safe sender is attached; the negative gate starts with `encodings=[]`, proves `setParameters()` is not called and video start still returns an answer without `capture.maxBitrateBps`, then proves a live quality update returns `remote_window_stream_quality_failed`.
   - Close, media failure, capture process exit, and transport failure must share one exactly-once cleanup path.
   - Frame success is not complete until a live pixel oracle matches a source marker to receiver pixels.
   - Android stream-start request timeout must be longer than the daemon ScreenCaptureKit startup timeout plus relay/control-plane budget, so daemon-owned capture failures return as explicit `remote-window-error` instead of a client-side request timeout.
   - Android receiver track timeout is armed only after `remote-window-stream-started` is received and the answer is applied. Since the daemon does not return the WebRTC answer until capture produces the first frame or fails explicitly, arming the receiver timeout before the answer incorrectly spends receiver budget on daemon capture startup and can turn a healthy slow start into a misleading client receiver error.
   - The pending/unplayed video wallpaper must use an alpha-capable engraved logo asset. CSS blend mode over an opaque RGB app logo is not sufficient proof on Android WebView because the source square can still render as a card.
   - Android must keep the native `<video>` hidden while media readiness is unconfirmed. `loadedmetadata`, `loadeddata`, `canplay`, readyState, and bounded polling may retry `play()` and publish debug, but must not remove the engraved wallpaper or reveal the WebView/native play placeholder. Reveal requires `play()` resolution, `playing`, or `requestVideoFrameCallback` frame evidence.

## Black-Box Mac Gates

1. iTerm2 coordinate crop proof
   - Reuse existing iTerm2 instance when possible.
   - If a test window is required, create one marked with `ZTERM_ITERM_COORD_TEST_<run_id>`.
   - Create two or more colored panes with unique markers.
   - Read app/window top-left frame through Accessibility/System Events.
   - Read pane relative frames through iTerm2 Python API.
   - Flatten nested splitter offsets before computing pane crop rects.
   - Crop each pane and assert own-color pixels exceed threshold while wrong-color pixels remain below threshold.
   - Assert an inverted-y crop formula fails against the same marker oracle.
   - Move/resize the window and repeat.
   - Close the marked test window and clean temp files in `finally`.

2. tmux reverse lookup proof
   - Enumerate iTerm2 sessions and tty values.
   - Compare each tmux-backed pane with `tmux list-clients`.
   - Assert iTerm2 grid size and tmux client grid agree.
   - Do not write to user tmux sessions. Use read-only enumeration unless a marked test session is explicitly created.

3. Generic app-window catalog proof
   - Enumerate real non-iTerm2 app windows through the daemon catalog.
   - Assert at least one non-iTerm2 `app-window` manifest has bundle id, pid, window id, title, top-left bounds, crop rect, `focusPolicy=bring-to-focus`, and `inputRoute=os-event`.
   - Assert iTerm2 pane rows are still present when the iTerm2 API is available.

4. ScreenCaptureKit stream proof
   - Start capture on a selected iTerm2 pane.
   - Start capture on a selected non-iTerm2 app window.
   - Receive real frames through the WebRTC sender path.
   - Pixel-check the Android/Web receiver frame against the selected marker.
   - Verify covered desktop windows do not produce false success. If window capture is occlusion-independent, record the capture source metadata.

5. Lifecycle cleanup proof
   - Before test: list existing iTerm2 windows, tmux sessions, daemon PIDs, WebRTC ports, temp dirs.
   - After test: verify no unmarked iTerm2 test window, tmux session, pipe-pane, debug port, venv, or temp dir remains.
   - Fixed reusable resources must have a marker and owner/case note.

6. Generic app focus and scroll proof
   - Require `AXIsProcessTrusted() == true`; missing Accessibility permission is an explicit failure.
   - Create a marked AppKit target window and a separate covering window whose bounds overlap the target center.
   - Verify posting pixel scroll to the target point while covered does not move the target.
   - Match the target AX window by its `CGWindowList` bounds, activate the app, `AXRaise` that window, and verify it becomes frontmost and key/focused before returning accepted input.
   - Verify Android sends no remote `focus` input intent when a supported app-window stream is selected, started, attached, expanded fullscreen, shrunk, closed, or screenshotted. Video-surface click, gesture, wheel, key, QuickBar, and IME paths must send only the user action record; any preceding `focus` intent is a failure. Read-only iTerm pane targets must emit none of these intents.
   - Post pixel scroll through `CGEvent.post(tap: .cghidEventTap)` using the `CGWindowList` top-left target point directly; no AppKit bottom-left conversion is allowed for daemon manifest coordinates.
   - Use a flipped document view so increasing content `y` has unambiguous down-scroll semantics.
   - Through the live daemon WebSocket protocol, start a real app-window stream against a marked AppKit probe window, send click, realtime pixel scroll, reliable pointer down/move/up, and key down/up over the typed remote-window input-delivery envelope, and assert both ACK/result truth and probe stdout events are observed. Use `pnpm --dir android exec tsx scripts/remote-window-live-input-probe.ts`; the probe must launch a temporary `.app` bundle so the daemon tests normal macOS app focus semantics rather than an unbundled Swift script. The Android touch gate must assert pointer-move-phase scroll, five-second drag release, cancel release, 120 Hz coalescing, and no release-time swipe.
   - For WeChat or another ordinary app, first activate a different app, then send a harmless click or explicit focus intent over the live daemon stream and assert `System Events` frontmost app changes to the selected target app. This is the black-box guard for AX window matching + `AXRaise`.
   - Assert negative macOS `wheel1` moves content down and positive `wheel1` moves it back up. This locks the one-time DOM-to-CGEvent sign conversion.
   - Close the marked window and leave no test process or temporary file.

## Black-Box Android Gates

The picker and target-locked overlay shell are covered now. Gates that require a real frame or remote input remain pending until the ScreenCaptureKit/WebRTC receiver and input-return slices exist.

1. Floating entry
   - Tapping the floating entry opens the remote window picker.
   - Dragging the floating entry moves only that entry and suppresses the synthetic click from the same pointer sequence.
   - The entry and other floating command bubbles must be clamped below the Android status-bar guard so they cannot sit on top of system icons.

2. Picker
   - App/window list renders daemon catalog rows.
   - iTerm2 pane rows are collapsed by default and expand only after explicit group activation.
   - iTerm2 pane rows show tmux reverse lookup metadata when available.
   - Missing permission/catalog failures surface explicit errors.

3. Overlay
   - Current minimal slice: selecting a pane locks the floating overlay shell to the exact manifest and displays an honest waiting state.
   - Current minimal slice: dragging the floating toolbar moves the overlay without entering fullscreen or closing it; the regression must assert `setPointerCapture/releasePointerCapture` so Android WebView does not lose the drag when `window.pointermove` is unreliable.
   - Full stream slice: selecting a pane starts the floating stream overlay and binds a real stream id.
   - Double tap enters fullscreen with aspect-fit letterbox as the default.
   - Explicit fullscreen button enters fullscreen.
   - The fullscreen fill control sends one remote target `window-resize` request for the current phone surface and leaves local drawing/input mapping in aspect-fit until the daemon reports updated target/capture truth.
   - Pinch zoom enlarges the fullscreen video, coherent two-finger same-direction movement emits realtime remote scroll while zoomed, scale > 1.01 single-finger movement pans the local projection with zero remote action, fullscreen never shrinks below fit, and no minimap/viewport overlay is rendered.
   - Fullscreen overlay top chrome must respect Android safe-area/status-bar inset and must not overlap system status icons.
   - Opening the IME while the floating stream is target-locked moves the preview above the QuickBar/keyboard rather than leaving it under the keyboard.
   - Opening the IME in fullscreen keeps zoomed two-finger remote scroll available even when the selected source exactly fills the video surface; scale > 1.01 one-finger movement stays a local pan and the IME lift must not resize the page shell or steal the gesture owner.
   - Current minimal slice: Back/minimize shrinks to the same target-locked floating shell.
   - Full stream slice: Back/minimize keeps the same stream id.
   - Current minimal slice: close removes the overlay and invalidates outstanding catalog response epochs.
   - Full stream slice: close tears down the stream and removes overlay.

4. Input
   - Android overlay maps pointer coordinates from the actual aspect-fit or zoomed content rect to the selected target crop.
   - A single-finger movement on 1x floating/fullscreen video emits bounded realtime pixel scroll during pointer move; pointer up emits no swipe. A 250 ms hold followed by movement emits reliable remote drag at 1x. At scale > 1.01 one finger pans the local projection and emits no remote action; two-finger same-direction scroll and anti-parallel pinch remain active.
   - Android IME CJK/special-character/newline committed text reaches the selected app unchanged and does not enter the terminal session.
   - With `bring-to-focus`, a click/key event raises/focuses the selected target window and reaches it even when another window previously covered the target point.
   - With `no-focus-steal`, generic app OS input returns an explicit policy error.
   - With `tmux-input`, a terminal key marker appears in the selected tmux pane only.

## Completion Rule

This feature is not closed by static docs, one-shot screenshots, terminal buffer comparisons, or a mock receiver. Completion requires real iTerm2 coordinate proof, real ScreenCaptureKit/WebRTC frame delivery, Android overlay behavior, and cleanup evidence.

## 2026-08-19 remediation gates

Positive gates prove one daemon layout generation drives Android projection and proportional macOS input mapping; exact quality ACK commits; focus/overview allocations sum to one total; bitrate-only changes sender only while cadence/dimensions update the existing `SCStream`; cause-specific pressure moves one level and stable samples restore one level; touch scroll does not move cursor; Mouse Emulation emits down/move/up; primary controls are at least 48x48 CSS pixels.

Negative gates prove invalid SDP is not rewritten; stale/missing layout generation and outside-layout input reject; stale/wrong-group/rejected/timeout quality never commits; partial quality mutation rolls back; quality changes never stop/restart capture; committed gestures cannot switch mode; zoomed single-finger input never becomes remote input and locally pans instead of no-op; pair-to-single does not emit an accidental tap; nested interactive controls and child-tile close actions are absent; developer diagnostics remain collapsed behind user status.

Required files: `src/server/remote-window-canvas-layout.test.ts`, `src/server/remote-window-quality.test.ts`, `src/lib/remote-window-quality-controller.test.ts`, `src/lib/remote-window-message-runtime.test.ts`, `src/lib/remote-window-video-quality.test.ts`, `src/lib/remote-window-touch-action-runtime.test.ts`, `src/components/terminal/RemoteWindowOverlay.test.tsx`, `src/server/remote-window-stream-daemon.test.ts`, plus resource/module/edge/function/mainline/import gates, typecheck, Android build, installed daemon/APK identity, live Android/AppKit input, controlled cause-specific pressure traces, exact cleanup, and AGY Review.

## 2026-08-22 startup-contract remediation gates

- A single target, including a generic `app-window`, publishes `mediaPlan=single-focus`, creates one recvonly transceiver, and requires only the focus track.
- The shared version-1 media-plan registry is the only lane-role/start-requirement definition: `single-focus` contains one required focus lane; `overview-plus-focus` contains required focus and overview lanes. Receiver transceiver allocation and daemon overview allocation consume this registry rather than maintaining separate lane-count branches.
- Receiver timeout ownership follows the required lane roles: attaching focus in a composite plan must leave the timeout armed while overview is missing, and expiry must name the missing lane before exactly-once receiver cleanup; a single-focus expiry names focus.
- Each required lane owns an independent timeout handle. Attaching a lane clears only that lane's handle; expiry rejects with code `remote_window_receiver_lane_timeout`, typed `failureStage=track-attach`, the exact missing lane, and elapsed milliseconds. A cleared/already-attached lane callback is non-terminal and cannot fail another lane.
- Only a target with real `compositeWindows` publishes `mediaPlan=overview-plus-focus`, creates exactly two recvonly transceivers, and waits for both focus and overview tracks.
- `mediaPlan` and `mediaPlanVersion=1` are mandatory on both start and started payloads. Daemon derives the same plan from the selected manifest, rejects a missing/mismatched plan or version through `remote-window-error` before allocating peer/capture resources, starts one or two senders/captures accordingly, and echoes the accepted plan id/version in `remote-window-stream-started`; receiver rejects either returned mismatch.
- Every quality request/result carries the same media plan id/version as its active stream group. The daemon rejects a quality transaction whose plan differs before sender/capture mutation, and the client quality owner does not issue a transaction until daemon capability status has supplied the accepted plan; no target-kind fallback may synthesize it.
- Receiver rejects a missing or mismatched started plan; no timeout, screenshot, terminal buffer, old media, or fabricated track may satisfy startup.
- Local ICE gathered while the offer is being created is held until the start request has synchronously entered the transport, then flushed in arrival order. Remote ICE received before `setRemoteDescription(answer)` is queued by the receiver owner; daemon ICE received before stream registration or offer application is bounded and queued by the daemon stream owner. Both sides flush only after their remote description is applied, while closed/stale stream candidates remain ignored.
- Daemon candidate admission is explicit: duplicate candidates reject with `remote_window_stream_candidate_duplicate`, closed-stream candidates reject with `remote_window_stream_candidate_closed`, and a full bounded queue rejects with `remote_window_stream_candidate_queue_full`. The terminal message owner preserves these typed codes on `remote-window-error`; it must not silently coerce rejection to `false` or discard overflow.
- Typed status telemetry reports `capture-started` separately for `focus` and `overview`. Receiver startup telemetry reports capture confirmation, answer application, and each required track attachment separately; playback telemetry independently records track binding, decoded first frame, and playing evidence.
- Native WebRTC is split from deterministic daemon unit tests: `remote-window-stream-daemon.test.ts` mocks the addon and injects all media owners, while `pnpm --dir android run test:remote-window-webrtc-loopback` runs the real addon in a dedicated process, negotiates one track for `single-focus` and focus+overview for `overview-plus-focus`, queues ICE until the corresponding remote description and proves application order, receives at least three real sink frames per required lane, stops every sink/track, closes both peers, and must exit zero without SIGSEGV.

## 2026-08-30 quality/gesture/input/frame-control amendment gates

Lifecycle under test:

```text
preference/stats/interaction
  -> desired profile
  -> one in-flight quality revision + latest queued desired
  -> daemon exact group diff
  -> sender-only or existing-SCStream in-place mutation or full no-op
  -> matching applied/rejected result + cooldown

surface pointer sequence
  -> one latched gesture decision
  -> reliable ordered or continuous coalesced delivery control
  -> daemon dedupe/age/depth admission
  -> persistent helper OS injection
  -> ACK/NACK/action result

decoded/captured frame
  -> decoded-frame draw clock or per-lane latest admission
  -> one current draw/conversion
  -> bounded paint/frame-age/drop fact
```

### White-box paired quality cases

- Positive: bitrate-only changes existing sender encodings and returns applied;
  negative: capture configuration/filter/start/stop are not called.
- Positive: cadence and dimensions use the existing `SCStream` configuration;
  negative: `startCapture`, `stopCapture`, peer, receiver, and transport remain
  untouched.
- Positive: an identical profile advances/acknowledges the matching revision as
  an applied no-op; negative: sender and capture mutation counts are zero.
- Positive: group failure restores every already-applied lane to its exact old
  values; negative: partial applied truth is never returned. Rollback failure
  becomes terminal stream error and exactly-once cleanup.
- Positive: while one request is in flight, changed desired profiles overwrite
  one queued latest value and the final latest value is applied once; negative:
  no concurrent daemon busy storm and no stale result overwrites applied truth.
- Positive: rejected, busy, and timeout all leave requested state and preserve
  a valid latest desired retry decision; negative: no permanent `requested`.
- Positive: two post-apply samples are skipped and later real constrained
  samples still adjust; negative: transition noise cannot immediately trigger
  a second degradation.
- Positive: network, host CPU/capture, Android decode/render, and latency-only
  inputs select their documented first adjustment; negative: non-network facts
  do not become network weak and cumulative counters are not used as deltas.

### White-box paired gesture and delivery cases

- Positive: 1x one-finger movement emits bounded pixel scroll during
  pointer-move; negative: pointer-up emits no release-time swipe and zoomed
  single-finger down/move/up emits no remote action (it pans locally).
- Positive: movement after the 250 ms hold emits reliable down, bounded moves,
  and one up after five seconds; negative: ordinary scroll emits no down and
  gesture duration never drops release.
- Positive: stationary 500 ms hold emits one right click; negative: release
  emits no left click or second right click.
- Positive: zoomed coherent two-finger movement sends only remote scroll; 1x
  coherent movement sends only remote scroll; anti-parallel movement changes
  only local scale; negative: committed modes never oscillate or dual-dispatch.
- Positive: pointer-cancel after remote down produces a reliable release;
  negative: no stuck remote button and no stale policy can discard release.
- Positive: surface points inside 1x/2x/max-pan geometry map within two source
  pixels or 0.5%; negative: letterbox points return null rather than clamp.
- Positive: a 120 Hz replay produces no more than 45 continuous frames/second
  in smooth or 30 in quality, scroll deltas sum, and move keeps latest position;
  negative: reliable barriers are never merged, reordered, or dropped.
- Positive: ACK timeout or route-generation change retries the same sequence at
  most the bounded count; negative: retry creates no new sequence or duplicate
  text/click. Daemon duplicate sequence returns the previous ACK/result without
  reinjection.
- Positive: daemon continuous depth is at most two and old scroll expires from
  its original receive timestamp; negative: successful focus/action never
  refreshes later continuous age and no post-stop scroll tail replays.

### White-box paired render/capture cases

- Positive: each distinct decoded frame id causes at most one focus
  `drawImage`; negative: display rAF ticks without a new decoded frame draw
  nothing and no production rAF fallback is retained.
- Positive: overview/thumbnail draws only on decoded callbacks within profile
  cadence and interaction can reduce it to 0-1 FPS; negative: overview cannot
  consume a fixed minimum budget while focus is active.
- Positive: focus and overview conversion each retain at most one pending latest
  frame and replace an older pending frame; negative: no FIFO of historical
  frames and queue depth cannot be increased to pass.
- Positive: capture timestamps older than active maximum frame age are dropped
  before conversion/media; negative: no over-age frame is presented after user
  input stops.
- Positive: invalid dimensions, callback unavailability, conversion failure,
  stream stop, capture exit, and transport failure produce explicit error or
  exactly-once cleanup as specified; negative: no screenshot/terminal/old-video
  success substitution and no retained second production media path.

### Module black-box and project black-box

- Raw and mux AppKit probes prove pointer-move-phase scrolling, five-second
  drag/cancel release, sequence dedupe, 120 Hz coalescing, zero quality capture
  restart, frame-age, and exact cleanup against the installed daemon.
- Installed Android proves 1x/2x/max-pan input, smooth/quality selection,
  decoded-frame draw cadence, foreground resume, active route identity, and
  real visible marker video. Mock canvas, ontrack alone, capture-started alone,
  or route metadata alone is insufficient.
- Controlled direct/LAN A/B target is smooth 1280-long-edge@45 with p95
  presented frame age <=100 ms and quality 1920-long-edge@30 with p95 <=180 ms.
  If either fails after bounded latest-frame work, the only completion path is
  one native media path plus physical removal of production RGBA stdout.

Known gap at Phase 0: every new resource and mainline edge is `design` or
`binding pending`; runtime tests must initially fail. They become active only
after the corresponding symbols, paired gates, installed/live evidence, and
registry bindings pass together.
- Before peer/capture allocation, the daemon rejects unsupported Darwin ABI or missing native wrtc constructors/video conversion capability, then publishes one typed `capability-verified` status with the accepted media plan, exact maximum video-lane count, and a preflight matrix. The matrix must mark Screen Recording permission, capture, and sender negotiation as `pending` until their real lifecycle stages prove them; it is not rendered-frame proof and not a VideoToolbox/ROI claim.
- Every rejected startup carries a typed `failureStage` owned by the daemon lifecycle (`request-validation`, `platform-capability`, `stream-lifecycle`, `media-plan-validation`, offer/capture/input-helper/answer stages). The message runtime must preserve that field on the rejected Error and the overlay may only project it; timeout or error-string parsing must not synthesize a stage.
- Positive tests cover one-lane and two-lane capability facts plus focus/overview `capture-started`; negative tests cover request validation, media-plan mismatch, offer application, and focus capture failure stages. Status/error facts stay on the control side-channel and never enter SDP, track metadata, or media frames.
## V1 four-corner stream input

On a packaged client, click the center of a decoded stream whose host window origin is nonzero. The AppKit fixture must receive mouseDown and mouseUp for that exact window. Click a letterboxed area and verify that it emits no remote input. Mac and Android share rendered-video normalization. The Rust media engine resolves normalized coordinates against the current host window.
