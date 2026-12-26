# Host-to-Client High-Quality Low-Latency Audio Pipeline (WebRTC RTP Opus + HostAudioHub)

Date: 2026-12-25
Status: Accepted (Implementation in progress on `feat/audio-opus-rtp-20261225`)

## Context & Root Cause Audit of Legacy Pipeline

The legacy Host-to-Client audio pipeline had structural bottlenecks across capture, encoding/transport, and client playback:

1. **Capture layer (low quality, aliasing, queue contention, encoder coupling)**
   - **macOS** (`rust/crates/zterm-capture-vt/native/capture_vt.swift`): ScreenCaptureKit was hardcoded to `24 kHz` mono inside video `CaptureVtContext`, sharing `sampleQueue` with video compositing. Multiple concurrent video encoders duplicated audio broadcasts into the global subscriber registry.
   - **Windows** (`rust/crates/zterm-capture-vt/src/windows.rs`): WASAPI Process Loopback already provided 48 kHz stereo Float32, but `downmix_resample_to_24k_mono` applied unfiltered linear interpolation down to 24 kHz mono (introducing aliasing). Capture used a 100 ms buffer with 10 ms polling `sleep` instead of event-driven capture, and dropped silent/zero buffers (breaking continuous clock cadence).
   - **Linux** (`rust/crates/zterm-capture-vt/src/linux.rs`): Host audio capture is not implemented.

2. **Transport & encoding layer (uncompressed PCM, no loss recovery, control-plane fallback)**
   - `zterm-webrtc` sent raw uncompressed PCM16LE (`ZAU1`) over an unordered, zero-retransmit WebRTC DataChannel (`zterm-audio`).
   - Uncompressed 24 kHz mono consumed ~384 kbps (48 kHz stereo would consume ~1.54 Mbps), with no RTP sequence numbers, timestamps, jitter buffer, In-Band FEC, PLC, or RTCP Lip-Sync.
   - When the DataChannel was unavailable or full, `zterm-media-rs` encoded uncompressed PCM into Base64 JSON (`remote-audio-data`) and pushed it over the control-plane WebSocket (33% inflation, TCP HoL blocking, violating `Control Plane / Data Plane Separation`).

3. **Client playback layer (main-thread scheduling, high jitter ceiling)**
   - `packages/shared/src/remote-window/remote-audio-playback.ts` allocated a new `AudioBuffer` and `AudioBufferSourceNode` on the JS main thread for every incoming packet, risking GC pauses and UI-thread stalls.
   - `nextPlayTime` allowed latency drift up to 350 ms before hard-resetting to `now + 20 ms`, with no clock drift compensation or packet-loss concealment.

## Architectural Decisions

1. **Standard WebRTC RTP `audio/opus` Track (`TrackLocalStaticSample`)**
   - Register `audio/opus` (48 kHz, 2 channels, payload type `111`, `minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1`).
   - Share `stream_id = "zterm-remote-window"` with the video track so Chromium / Electron / Android WebView enable native RTCP SR Lip-Sync.
   - Client audio decoding, adaptive jitter buffering, In-Band FEC, PLC, and clock-drift compensation run inside the native C++ NetEq pipeline off the JS main thread.
   - `libopus` is linked statically into `zterm-media-rs` (zero external `libopus.dylib` runtime dependency).

2. **Declarative Table-Driven Opus Profile Policy (`zterm-network::audio_policy`)**
   - Pure policy table (`AUDIO_OPUS_PROFILE_RULES`) following `Single PDP / PEP Separation` selects one of three 48 kHz stereo profiles:
     - `LanLowDelay` (`lan` or `game_mode` without high loss): 10 ms frame (480 samples/ch), 128 kbps, `OPUS_APPLICATION_RESTRICTED_LOWDELAY`, FEC off, DTX off.
     - `WanFec` (`wan` direct, non-game, low loss): 20 ms frame (960 samples/ch), 96 kbps, `OPUS_APPLICATION_AUDIO`, In-Band FEC on (`packet_loss_perc = 10`), DTX off.
     - `RelayFec` (`relay`, or high RTCP loss >= 5% with hysteresis recovery < 2%): 20 ms frame (960 samples/ch), 64 kbps, `OPUS_APPLICATION_AUDIO`, In-Band FEC on (`packet_loss_perc = 15`), DTX on.
   - Per-profile Opus encoding is performed once per active `AudioOpusProfileKey` and fanned out to matching subscribers via cheap `Bytes` refcount clones.

3. **Decoupled Single-Writer `HostAudioHub` (`zterm-media-rs` + `zterm-capture-vt`)**
   - Host audio capture is decoupled from video `CaptureVtSession` and owned exclusively by `HostAudioHub`.
   - At most one host-wide 48 kHz stereo system-audio capture (excluding zterm's own process) runs lazily: started on `0 -> 1` enabled subscriber transition and stopped immediately on `1 -> 0`. Window switches, resizes, and video encoder restarts never interrupt audio.
   - **macOS**: Dedicated audio-only `SCStream` (`48 kHz`, `2 ch`, `excludesCurrentProcessAudio = true`) on a `.userInteractive` serial queue, preserving planar/interleaved stereo Float32. Reuses existing Screen Recording permission.
   - **Windows**: Dedicated WASAPI Process Loopback thread (`20 ms` buffer, event-driven `AUDCLNT_STREAMFLAGS_EVENTCALLBACK` with sleep fallback) passing native 48 kHz stereo Float32 directly without downsampling. Device-loopback fallback resamples with anti-aliasing filtering to 48 kHz stereo. Silent/zero buffers emit explicit zeroed frames to keep the continuous 48 kHz clock (letting Opus DTX compress silence cleanly).
   - **Linux**: Explicitly unsupported in this round (`HOST_AUDIO_UNSUPPORTED_ON_LINUX`, fail-closed).

4. **Legacy Cleanup, Upstream Virtual Mic Boundary & Fail-Closed Negotiation**
   - Physically remove WebSocket Base64 `remote-audio-data` control-plane fallback (from `zterm-media-rs`, `daemon-lite/src/operators/media_bridge.rs`, Android, Mac, and shared).
   - Physically remove legacy `ZAU1` downstream PCM DataChannel framing and JS `RemoteAudioPlaybackController` (`AudioBufferSourceNode`).
   - Retain `zterm-audio` DataChannel exclusively for upstream virtual mic (`ZVM1`). Keeping client WebRTC audio `recvonly` avoids triggering Android Bluetooth HFP call-mode degradation on A2DP headsets.
   - Fail-closed SDP negotiation: parse remote answer SDP to confirm `m=audio` is accepted (port != 0 and active); never transmit audio or fall back to legacy PCM if rejected.

5. **Client Playback & RTCP Observability**
   - Clients mount a dedicated `<audio autoPlay playsInline>` element bound to the negotiated WebRTC audio track while `<video>` remains `muted` (preventing autoplay from blocking first video frame).
   - Audio `RTCRtpReceiver` applies preset `playoutDelayHint` / `jitterBufferTarget` (`smooth`/game 0 ms, `balanced` 20 ms, `sharp` 40 ms) via `createReceiverPlayoutController` (dynamic video-freeze inflation remains video-only).
   - Network HUD surfaces audio `inbound-rtp` metrics: codec, bitrate (kbps), NetEq jitter buffer delay (ms), packet loss, and concealed sample ratio.
