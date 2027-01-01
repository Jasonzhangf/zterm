//! Remote Window catalog, safe synthetic PNG preview, stream FSM, and normalized touch mapping.
//!
//! Strictly avoids fullscreen capture — serves a dedicated synthetic test target with live bounds
//! and delegates lifecycle, lease fencing, and touch projection to `zterm-v3-l1-remote-window`.

use std::sync::Mutex;

use pipeline_runtime::operators::geometry::RectI32;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use zterm_v3_l1_remote_window::{
    guard_input_target_lease, map_viewport_touch, step_stream_lifecycle, InputTargetLeaseIn,
    StreamEvent, StreamLifecycleIn, StreamPhase, ViewportTouchIn, DEFAULT_INPUT_LEASE_POLICY,
    DEFAULT_STREAM_LIFECYCLE_POLICY, DEFAULT_VIEWPORT_GEOMETRY_POLICY,
};

use crate::observability::EventRingBuffer;
use crate::store::{base64_encode, monotonic_ms};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowBounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StreamControlRequest {
    window_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RemoteTouchRequest {
    window_id: String,
    generation: u64,
    norm_x: u32,
    norm_y: u32,
    #[serde(default = "default_true")]
    live_bounds_fresh: bool,
    #[serde(default)]
    ime_visible: bool,
    #[serde(default)]
    prev_ime_inset_px: u32,
    #[serde(default)]
    next_ime_inset_px: u32,
    #[serde(default)]
    outer_padding_bottom_px: u32,
    #[serde(default)]
    base_pan_y_px: i32,
}

fn default_true() -> bool {
    true
}

struct WindowEntry {
    window_id: &'static str,
    title: &'static str,
    bounds: WindowBounds,
    phase: StreamPhase,
    generation: u64,
    granted_at_ms: u64,
}

pub struct RemoteWindowState {
    targets: Mutex<Vec<WindowEntry>>,
}

impl Default for RemoteWindowState {
    fn default() -> Self {
        Self::new()
    }
}

impl RemoteWindowState {
    pub fn new() -> Self {
        let now = monotonic_ms();
        Self {
            targets: Mutex::new(vec![WindowEntry {
                window_id: "win-synthetic-test",
                title: "zterm v3 Dedicated Test Window",
                bounds: WindowBounds {
                    x: 120,
                    y: 80,
                    width: 640,
                    height: 360,
                },
                phase: StreamPhase::Idle,
                generation: 1,
                granted_at_ms: now,
            }]),
        }
    }

    pub fn catalog(&self) -> (u16, &'static str, Value) {
        let guard = match self.targets.lock() {
            Ok(g) => g,
            Err(err) => {
                return (
                    500,
                    "Internal Server Error",
                    json!({ "error": "REMOTE_WINDOW_LOCK_POISONED", "message": err.to_string() }),
                );
            }
        };
        let items: Vec<Value> = guard
            .iter()
            .map(|w| {
                json!({
                    "windowId": w.window_id,
                    "title": w.title,
                    "windowBounds": w.bounds,
                    "phase": format!("{:?}", w.phase),
                    "generation": w.generation,
                    "dedicatedTestTarget": true,
                })
            })
            .collect();
        (200, "OK", json!({ "ok": true, "targets": items }))
    }

    pub fn screenshot(&self, window_id: &str) -> (u16, &'static str, Value) {
        let guard = match self.targets.lock() {
            Ok(g) => g,
            Err(err) => {
                return (
                    500,
                    "Internal Server Error",
                    json!({ "error": "REMOTE_WINDOW_LOCK_POISONED", "message": err.to_string() }),
                );
            }
        };
        let target_id = if window_id.trim().is_empty() {
            "win-synthetic-test"
        } else {
            window_id.trim()
        };
        let Some(win) = guard.iter().find(|w| w.window_id == target_id) else {
            return (404, "Not Found", json!({ "error": "WINDOW_NOT_FOUND", "windowId": target_id }));
        };
        let png_bytes = generate_synthetic_png(64, 36);
        (
            200,
            "OK",
            json!({
                "ok": true,
                "windowId": win.window_id,
                "windowBounds": win.bounds,
                "generation": win.generation,
                "capturedAtMs": monotonic_ms(),
                "mimeType": "image/png",
                "pngBase64": base64_encode(&png_bytes),
            }),
        )
    }

    pub fn stream_start(&self, body: &[u8], events: &EventRingBuffer) -> (u16, &'static str, Value) {
        let req: StreamControlRequest = match serde_json::from_slice(body) {
            Ok(v) => v,
            Err(err) => {
                return (
                    400,
                    "Bad Request",
                    json!({ "error": "INVALID_STREAM_REQUEST", "message": err.to_string() }),
                );
            }
        };
        let mut guard = match self.targets.lock() {
            Ok(g) => g,
            Err(err) => {
                return (
                    500,
                    "Internal Server Error",
                    json!({ "error": "REMOTE_WINDOW_LOCK_POISONED", "message": err.to_string() }),
                );
            }
        };
        let Some(win) = guard.iter_mut().find(|w| w.window_id == req.window_id) else {
            return (404, "Not Found", json!({ "error": "WINDOW_NOT_FOUND", "windowId": req.window_id }));
        };
        // Step Idle/Closed -> Negotiating -> Capturing -> Streaming via L1 FSM.
        let mut phase = if win.phase == StreamPhase::Closed {
            StreamPhase::Idle
        } else {
            win.phase
        };
        let mut seq = win.generation;
        let mut last_state = phase as u16;
        let slot_facts = [phase != StreamPhase::Idle, true, true, true, false, false, false, false];
        for (target_phase, ev) in [
            (StreamPhase::Idle, StreamEvent::Start),
            (StreamPhase::Negotiating, StreamEvent::Negotiated),
            (StreamPhase::Capturing, StreamEvent::FirstFrame),
        ] {
            if phase == target_phase {
                if let Ok(step) = step_stream_lifecycle(
                    &DEFAULT_STREAM_LIFECYCLE_POLICY,
                    StreamLifecycleIn {
                        phase: phase as u16,
                        event: ev as u16,
                        seq,
                        slot_facts,
                        stream_token: win.generation,
                        allow_step: true,
                    },
                ) {
                    seq = step.next_seq;
                    last_state = step.next_phase;
                    phase = match step.next_phase {
                        1 => StreamPhase::Negotiating,
                        2 => StreamPhase::Capturing,
                        3 => StreamPhase::Streaming,
                        _ => phase,
                    };
                }
            }
        }
        win.phase = phase;
        win.generation = win.generation.saturating_add(1);
        win.granted_at_ms = monotonic_ms();
        events.record(
            "remote_window.stream_start",
            "remote-window",
            json!({ "windowId": win.window_id, "generation": win.generation, "phase": format!("{:?}", win.phase), "stateCode": last_state }),
        );
        (
            200,
            "OK",
            json!({
                "ok": true,
                "windowId": win.window_id,
                "phase": format!("{:?}", win.phase),
                "generation": win.generation,
                "windowBounds": win.bounds,
            }),
        )
    }

    pub fn stream_stop(&self, body: &[u8], events: &EventRingBuffer) -> (u16, &'static str, Value) {
        let req: StreamControlRequest = match serde_json::from_slice(body) {
            Ok(v) => v,
            Err(err) => {
                return (
                    400,
                    "Bad Request",
                    json!({ "error": "INVALID_STREAM_REQUEST", "message": err.to_string() }),
                );
            }
        };
        let mut guard = match self.targets.lock() {
            Ok(g) => g,
            Err(err) => {
                return (
                    500,
                    "Internal Server Error",
                    json!({ "error": "REMOTE_WINDOW_LOCK_POISONED", "message": err.to_string() }),
                );
            }
        };
        let Some(win) = guard.iter_mut().find(|w| w.window_id == req.window_id) else {
            return (404, "Not Found", json!({ "error": "WINDOW_NOT_FOUND", "windowId": req.window_id }));
        };
        let stepped = step_stream_lifecycle(
            &DEFAULT_STREAM_LIFECYCLE_POLICY,
            StreamLifecycleIn {
                phase: win.phase as u16,
                event: StreamEvent::Close as u16,
                seq: win.generation,
                slot_facts: [false, false, false, true, false, false, false, false],
                stream_token: win.generation,
                allow_step: true,
            },
        );
        win.phase = StreamPhase::Closed;
        let next_state = stepped.map(|s| s.next_phase).unwrap_or(StreamPhase::Closed as u16);
        events.record(
            "remote_window.stream_stop",
            "remote-window",
            json!({ "windowId": win.window_id, "nextState": next_state }),
        );
        (
            200,
            "OK",
            json!({
                "ok": true,
                "windowId": win.window_id,
                "phase": "Closed",
                "stateCode": next_state,
                "generation": win.generation,
            }),
        )
    }

    pub fn send_input(&self, body: &[u8], events: &EventRingBuffer) -> (u16, &'static str, Value) {
        let req: RemoteTouchRequest = match serde_json::from_slice(body) {
            Ok(v) => v,
            Err(err) => {
                return (
                    400,
                    "Bad Request",
                    json!({ "error": "INVALID_TOUCH_REQUEST", "message": err.to_string() }),
                );
            }
        };
        if req.norm_x > 10_000 || req.norm_y > 10_000 {
            return (
                400,
                "Bad Request",
                json!({ "error": "NORM_COORD_OUT_OF_RANGE", "message": "normX/normY must be in [0, 10000]" }),
            );
        }
        let guard = match self.targets.lock() {
            Ok(g) => g,
            Err(err) => {
                return (
                    500,
                    "Internal Server Error",
                    json!({ "error": "REMOTE_WINDOW_LOCK_POISONED", "message": err.to_string() }),
                );
            }
        };
        let Some(win) = guard.iter().find(|w| w.window_id == req.window_id) else {
            return (404, "Not Found", json!({ "error": "WINDOW_NOT_FOUND", "windowId": req.window_id }));
        };
        let now_ms = monotonic_ms();
        let lease = guard_input_target_lease(
            &DEFAULT_INPUT_LEASE_POLICY,
            InputTargetLeaseIn {
                now_mono_ms: now_ms,
                granted_at_ms: now_ms,
                last_beat_ms: now_ms,
                active_generation: win.generation,
                caller_generation: req.generation,
                target_window_id: 1,
                miss_streak: 0,
                active: win.phase != StreamPhase::Closed,
                has_live_bounds: req.live_bounds_fresh,
            },
        );
        if !lease.bounds_fresh {
            return (
                409,
                "Conflict",
                json!({ "error": "STALE_WINDOW_BOUNDS", "message": "live window bounds required" }),
            );
        }
        if !lease.admitted {
            return (
                409,
                "Conflict",
                json!({
                    "error": "STALE_INPUT_LEASE",
                    "expectedGeneration": win.generation,
                    "actualGeneration": req.generation,
                }),
            );
        }
        let touch_x_px = i32::try_from((u64::from(req.norm_x) * 640) / 10_000).unwrap_or(0);
        let touch_y_px = i32::try_from((u64::from(req.norm_y) * 360) / 10_000).unwrap_or(0);
        let mapped = match map_viewport_touch(
            &DEFAULT_VIEWPORT_GEOMETRY_POLICY,
            ViewportTouchIn {
                visible_media_rect: RectI32 { x: 0, y: 0, w: 640, h: 360 },
                live_window_bounds: RectI32 {
                    x: win.bounds.x,
                    y: win.bounds.y,
                    w: win.bounds.width,
                    h: win.bounds.height,
                },
                source_w: win.bounds.width,
                source_h: win.bounds.height,
                touch_x_px,
                touch_y_px,
                base_pan_y_px: req.base_pan_y_px,
                prev_ime_inset_px: req.prev_ime_inset_px,
                next_ime_inset_px: req.next_ime_inset_px,
                outer_padding_bottom_px: req.outer_padding_bottom_px,
                ime_visible: req.ime_visible,
                live_bounds_fresh: req.live_bounds_fresh,
            },
        ) {
            Ok(out) => out,
            Err(err) => {
                return (409, "Conflict", json!({ "error": err, "message": "viewport touch rejected" }));
            }
        };
        events.record(
            "remote_window.input",
            "remote-window",
            json!({ "windowId": win.window_id, "hostX": mapped.host_x_px, "hostY": mapped.host_y_px, "generation": win.generation }),
        );
        (
            200,
            "OK",
            json!({
                "ok": true,
                "windowId": win.window_id,
                "generation": win.generation,
                "hostX": mapped.host_x_px,
                "hostY": mapped.host_y_px,
                "normX": mapped.norm_x_bp,
                "normY": mapped.norm_y_bp,
                "stablePaddingBottomPx": mapped.stable_padding_bottom_px,
                "nextPanYPx": mapped.next_pan_y_px,
                "touchMapped": mapped.touch_mapped,
            }),
        )
    }
}

/// Minimal dependency-free valid PNG encoder (uncompressed zlib store block + IEEE CRC32).
fn crc32(data: &[u8]) -> u32 {
    let mut crc: u32 = 0xffff_ffff;
    for &byte in data {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg() & 0xedb8_8320;
            crc = (crc >> 1) ^ mask;
        }
    }
    !crc
}

fn adler32(data: &[u8]) -> u32 {
    let mut a: u32 = 1;
    let mut b: u32 = 0;
    for &byte in data {
        a = (a + u32::from(byte)) % 65_521;
        b = (b + a) % 65_521;
    }
    (b << 16) | a
}

fn png_chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    let mut crc_buf = Vec::with_capacity(4 + data.len());
    crc_buf.extend_from_slice(kind);
    crc_buf.extend_from_slice(data);
    out.extend_from_slice(&crc32(&crc_buf).to_be_bytes());
}

fn generate_synthetic_png(width: u32, height: u32) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]);

    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&width.to_be_bytes());
    ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.extend_from_slice(&[8, 2, 0, 0, 0]); // 8-bit RGB
    png_chunk(&mut out, b"IHDR", &ihdr);

    let row_bytes = (width as usize) * 3;
    let mut raw = Vec::with_capacity((row_bytes + 1) * (height as usize));
    for y in 0..height {
        raw.push(0); // filter: none
        for x in 0..width {
            let border = x == 0 || y == 0 || x + 1 == width || y + 1 == height;
            let (r, g, b) = if border { (0x45, 0x52, 0x5c) } else { (0x14, 0x17, 0x1a) };
            raw.extend_from_slice(&[r, g, b]);
        }
    }

    // Wrap raw scanlines in a valid uncompressed zlib stream (RFC 1950 + RFC 1951).
    let mut zlib = Vec::with_capacity(raw.len() + 16);
    zlib.extend_from_slice(&[0x78, 0x01]);
    let len = raw.len() as u16;
    let nlen = !len;
    zlib.push(0x01); // BFINAL=1, BTYPE=00 (stored)
    zlib.extend_from_slice(&len.to_le_bytes());
    zlib.extend_from_slice(&nlen.to_le_bytes());
    zlib.extend_from_slice(&raw);
    zlib.extend_from_slice(&adler32(&raw).to_be_bytes());
    png_chunk(&mut out, b"IDAT", &zlib);
    png_chunk(&mut out, b"IEND", &[]);
    out
}
