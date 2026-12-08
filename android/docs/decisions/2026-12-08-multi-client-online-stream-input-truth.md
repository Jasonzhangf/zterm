# Multi-Client Online Connection, Concurrent Stream & Input Truth (2026-12-08)

## Purpose
Define the single-owner ontology, isolation invariants, and execution DAG for multiple clients (multiple Android phones + multiple macOS/Windows clients) connecting to the same host daemon (`ZTerm Daemon` + `zterm-media-rs`), streaming simultaneously, and injecting concurrent input without cross-client interference or zombie-connection lockups.

## Ontology (Entities, Identity Keys, Single Owners)

| Entity | Identity Key | Single Owner | Isolation / Non-Contamination Invariant |
| --- | --- | --- | --- |
| `PhysicalTransport` | `(clientDevice, daemonHostId)` | `AndroidConnectionService` (Android), `MacRemoteWindowTransportPort` (Mac), `ws.rs` / `relay.rs` (Daemon) | Daemon holds zero client state machine. On Android, `MainActivity.onResume()` -> `AndroidConnectionService.notifyForegroundResume()` -> `probeOnBindOrResume()` is the sole foreground liveness entry; a `MUX_READY` state with missing socket or stale `networkEpoch` immediately fails and reconnects. |
| `ClientStreamRetry` | `(hostKey, sessionId)` | `useSessionOpenActions.handlePrepareStreamHost` (Android), `MacRemoteWindowClient.startStream` (Mac) | Explicit user retry MUST always trigger `reconnectSession` when `state !== 'connected'` (including stuck `connecting`). On Mac, `autoRouteOverride` is cleared on fresh start, stop, or transport reconnect so transient failures never trap LAN clients on TURN. |
| `HardwareEncoder` | `EncoderKey { target_pid, target_window_id, codec_id, tier, relay_only }` | `zterm-media-rs::encoder_pool` | `relay_only=true` streams NEVER share a hardware encoder with direct/LAN streams. Shared encoder bitrate is reconciled from declared demands (`reconcile_all_encoders`), never crushed by one congested subscriber. |
| `MediaStreamSubscriber` | `(conn_id, stream_id)` | `zterm-webrtc::WebRtcStreamSession` | Each subscriber owns an isolated `PacerBucket`, `VideoQosController`, and 6-frame zero-IDR-drop reference-integrity FIFO (`LatestFrameSlot`). When `subscriber_count() > 1`, RTCP `VideoQoS` adjusts only the subscriber's own `pacer_bps` and MUST NOT call `apply_congestion_bitrate` on the shared `CaptureVtSession`. |
| `HostInputSink` | `(host)` | `zterm-media-rs::input_dispatch` + `zterm-input::InputExecutor` | All OS input injection serializes on the dedicated non-blocking `InputExecutor` OS thread (with pointer-move coalescing). Window bounds lookup uses a 250ms per-window cache + `spawn_blocking`; desktop streams (`target_pid == 0`) perform zero Accessibility IPC (`remember_clicked_input_box` runs only on app-window click/pointer-up). Tokio async workers driving WebRTC RTP/RTCP for other clients are NEVER blocked by synchronous WindowServer/AX IPC. |

## Failure Modes Closed by This Truth
1. **Some phones connect while others fail (`zombie mux-ready` + no-op retry)**:
   - Previously, a phone backgrounded across a daemon restart resumed with `LAST_SNAPSHOTS[target].state == MUX_READY` while its underlying socket was dead, `MainActivity.onResume()` did not trigger `probeOnBindOrResume()`, and `handlePrepareStreamHost` skipped `reconnectSession` when `existing.state === 'connecting'`.
   - Closed by wiring `MainActivity.onResume()` -> `AndroidConnectionService.notifyForegroundResume()` -> `probeOnBindOrResume()` (failing stale epoch / missing transport immediately) and making `handlePrepareStreamHost` always reconnect non-connected sessions.
2. **One client on TURN or slow link crushes all other clients**:
   - Previously, `EncoderKey` omitted `relay_only`, allowing a LAN client in slow-start (`<=3 Mbps`) to share `Tier::Low` with a `relay_only` TURN client, and `zterm-webrtc` called `cap_for_rtcp.apply_congestion_bitrate()` directly on the shared encoder.
   - Closed by adding `relay_only` to `EncoderKey` and gating `apply_congestion_bitrate` to exclusive encoders (`subscriber_count() <= 1`).
3. **One client typing/clicking stalls other clients' video**:
   - Previously, `input_dispatch.rs` called `zterm_input::get_window_bounds()` synchronously on the Tokio worker thread on every pointer/scroll/click event and spawned Accessibility IPC (`remember_clicked_input_box`) on both pointer down and up even for full-screen desktop (`target_pid == 0`).
   - Closed by caching window bounds (250ms TTL) + `spawn_blocking` and restricting AX input-box lookup to app-window (`target_pid > 0`) `Click` / `Pointer up` events only.
4. **Two phones watching the same staged app window get mismatched click coordinates**:
   - Previously, when Phone 2 connected to an already-staged app window `(pid, win)`, `stream_start.rs` re-ran `desktop_stage.ensure_stage(w2, h2)` + `stage_multiple_windows()`, resizing the host window behind Phone 1's back and storing Phone 2's new `crop_rect` while reusing Phone 1's `CaptureVtSession` (whose `sourceRect` and `canvas` still matched Phone 1).
   - Closed by inheriting the live staged `(crop_rect, staged_slots)` whenever another active subscriber is already staging `(enc_pid, enc_wid)`, and synchronizing `crop_rect` + `set_source_rect` across all subscribers of `(pid, wid)` on explicit `WindowResize`.

## DAGPipe Graph Reference
- Graph: [multi-client-online-stream-input.graph.json](../dagpipe/multi-client-online-stream-input.graph.json)
- Topology: SESE (`arc.client_event` -> transport liveness gate -> isolated encoder/subscriber fan-out + non-blocking serialized input sink -> `arc.multi_client_outcome`).
