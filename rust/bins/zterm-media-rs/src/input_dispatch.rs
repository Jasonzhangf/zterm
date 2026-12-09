use crate::encoder_pool::AppState;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::sync::mpsc;
use zterm_protocol::RemoteWindowInputEventPayload;

static LAST_FOCUS_CACHE: OnceLock<Mutex<(i32, u32, Instant)>> = OnceLock::new();
static WINDOW_BOUNDS_CACHE: OnceLock<Mutex<HashMap<u32, ((f64, f64, f64, f64), Instant)>>> = OnceLock::new();
static RECENT_INPUT_SEQUENCES: OnceLock<Mutex<HashMap<(String, String), Instant>>> = OnceLock::new();

const INPUT_DEDUP_TTL: Duration = Duration::from_secs(60);
const INPUT_DEDUP_MAX_ENTRIES: usize = 2048;

/// Records `(stream_id, sequence)` in a bounded TTL cache and returns `true`
/// if this sequence was already executed within `INPUT_DEDUP_TTL`.
pub(crate) fn check_and_record_input_sequence_in(
    map: &mut HashMap<(String, String), Instant>,
    stream_id: &str,
    sequence: &str,
    now: Instant,
) -> bool {
    let key = (stream_id.to_string(), sequence.to_string());
    if let Some(prev) = map.get(&key) {
        if now.saturating_duration_since(*prev) < INPUT_DEDUP_TTL {
            return true;
        }
    }
    if map.len() >= INPUT_DEDUP_MAX_ENTRIES {
        map.retain(|_, ts| now.saturating_duration_since(*ts) < INPUT_DEDUP_TTL);
        if map.len() >= INPUT_DEDUP_MAX_ENTRIES {
            map.clear();
        }
    }
    map.insert(key, now);
    false
}

fn is_duplicate_input_sequence(stream_id: &str, sequence: &str) -> bool {
    let cache = RECENT_INPUT_SEQUENCES.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(mut guard) = cache.lock() {
        return check_and_record_input_sequence_in(&mut guard, stream_id, sequence, Instant::now());
    }
    false
}

async fn get_window_bounds_cached(window_id: u32) -> Option<(f64, f64, f64, f64)> {
    let cache = WINDOW_BOUNDS_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some((bounds, at)) = guard.get(&window_id) {
            if at.elapsed() < Duration::from_millis(250) {
                return Some(*bounds);
            }
        }
    }
    let fresh = tokio::task::spawn_blocking(move || zterm_input::get_window_bounds(window_id))
        .await
        .ok()
        .flatten();
    if let Some(bounds) = fresh {
        if let Ok(mut guard) = cache.lock() {
            guard.insert(window_id, (bounds, Instant::now()));
        }
    }
    fresh
}

fn should_refresh_window_focus(pid: i32, wid: u32) -> bool {
    let lock = LAST_FOCUS_CACHE.get_or_init(|| {
        Mutex::new((0, 0, Instant::now() - Duration::from_secs(10)))
    });
    if let Ok(mut guard) = lock.lock() {
        let now = Instant::now();
        if guard.0 == pid && guard.1 == wid && now.duration_since(guard.2) < Duration::from_millis(2000) {
            return false;
        }
        *guard = (pid, wid, now);
    }
    true
}

pub(crate) fn make_ptt_key_event(
    phase: &str,
    key: String,
    code: String,
) -> zterm_protocol::RemoteWindowInputEvent {
    zterm_protocol::RemoteWindowInputEvent::Key {
        phase: phase.to_string(),
        key,
        code,
        text: None,
        repeat: None,
        alt_key: Some(false),
        ctrl_key: Some(false),
        meta_key: Some(false),
        shift_key: Some(false),
    }
}

pub(crate) fn map_ptt_key(ptt_key: &str) -> (String, String) {
    match ptt_key {
        "right-command" => ("Meta".to_string(), "MetaRight".to_string()),
        "left-command" => ("Meta".to_string(), "MetaLeft".to_string()),
        "right-control" => ("Control".to_string(), "ControlRight".to_string()),
        "left-control" => ("Control".to_string(), "ControlLeft".to_string()),
        "left-option" => ("Alt".to_string(), "AltLeft".to_string()),
        "f18" => ("F18".to_string(), "F18".to_string()),
        "fn" => ("Fn".to_string(), "Fn".to_string()),
        _ => ("Alt".to_string(), "AltRight".to_string()),
    }
}

pub(crate) async fn handle_remote_input_envelope(
    state: &Arc<AppState>,
    out_tx: &mpsc::UnboundedSender<Value>,
    input_payload: RemoteWindowInputEventPayload,
    ack_sequence: Option<String>,
) {
    if let Some(ref seq) = ack_sequence {
        if !seq.is_empty() && is_duplicate_input_sequence(&input_payload.stream_id, seq) {
            let now_ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            let _ = out_tx.send(json!({
                "type": "remote-window-input-ack",
                "control": {
                    "version": 1,
                    "sequence": seq,
                    "accepted": true,
                    "retryable": false,
                    "duplicate": true,
                    "receivedAtMs": now_ms,
                },
                "payload": {
                    "streamId": input_payload.stream_id,
                    "targetId": input_payload.target_id,
                },
            }));
            return;
        }
    }
    if let zterm_protocol::RemoteWindowInputEvent::WindowResize { width, height } =
        input_payload.event
    {
        let (pid, wid, has_crop_stage, is_multi_tiled, encoder_key) = {
            let guard = state.active_streams.lock().await;
            guard
                .get(&input_payload.stream_id)
                .map(|s| {
                    (
                        s.focused_pid,
                        s.focused_window_id,
                        s.crop_rect.is_some(),
                        s.staged_slots.len() > 1,
                        Some(s.encoder_key),
                    )
                })
                .unwrap_or((0, 0, false, false, None))
        };
        if pid > 0 && has_crop_stage && !is_multi_tiled {
            // Single-app staged stream (e.g. Android adaptive/fill/preserve resize):
            // resize through the single DesktopStageManager owner and update sourceRect immediately.
            let state_for_stage = Arc::clone(state);
            let stream_id_owned = input_payload.stream_id.clone();
            tokio::spawn(async move {
                let updated_slot = state_for_stage
                    .desktop_stage
                    .lock()
                    .ok()
                    .and_then(|mut stage| stage.resize_staged_window(pid, wid, width, height));
                if let Some(slot) = updated_slot {
                    // Wait for Electron/macOS window resize to settle (up to 360ms) so
                    // sourceRect and multi-client crop_rect match the final settled bounds.
                    let mut last_bounds: Option<(f64, f64, f64, f64)> = None;
                    let mut settled: Option<(f64, f64, f64, f64)> = None;
                    for step in 0..6 {
                        tokio::time::sleep(std::time::Duration::from_millis(60)).await;
                        if let Some(cur) = tokio::task::spawn_blocking(move || zterm_input::get_window_bounds(wid))
                            .await
                            .ok()
                            .flatten()
                        {
                            if let Some(prev) = last_bounds {
                                let stable = (cur.0 - prev.0).abs() <= 1.0
                                    && (cur.1 - prev.1).abs() <= 1.0
                                    && (cur.2 - prev.2).abs() <= 1.0
                                    && (cur.3 - prev.3).abs() <= 1.0;
                                let matches_target = (cur.2 - slot.w).abs() <= 8.0
                                    && (cur.3 - slot.h).abs() <= 8.0;
                                if stable && (matches_target || step >= 3) {
                                    settled = Some(cur);
                                    break;
                                }
                            }
                            last_bounds = Some(cur);
                            settled = Some(cur);
                        }
                    }
                    let (rx, ry, rw, rh) = settled.unwrap_or((slot.x, slot.y, slot.w, slot.h));
                    {
                        let mut guard = state_for_stage.active_streams.lock().await;
                        for (sid, s) in guard.iter_mut() {
                            if sid == &stream_id_owned
                                || (s.encoder_key.target_pid == pid && s.encoder_key.target_window_id == wid)
                            {
                                s.crop_rect = Some((rx, ry, rw, rh));
                                if s.staged_slots.len() == 1 {
                                    s.staged_slots[0].x = rx;
                                    s.staged_slots[0].y = ry;
                                    s.staged_slots[0].w = rw;
                                    s.staged_slots[0].h = rh;
                                }
                            }
                        }
                    }
                    let matching_caps: Vec<_> = {
                        let encoders = state_for_stage.shared_encoders.lock().await;
                        encoders
                            .iter()
                            .filter(|(k, _)| {
                                encoder_key == Some(**k)
                                    || (k.target_pid == pid && k.target_window_id == wid)
                            })
                            .map(|(_, c)| Arc::clone(c))
                            .collect()
                    };
                    for cap in matching_caps {
                        cap.set_source_rect(rx, ry, rw, rh);
                    }
                    tracing::info!(
                        pid,
                        wid,
                        req_w = width,
                        req_h = height,
                        settled_x = rx,
                        settled_y = ry,
                        settled_w = rw,
                        settled_h = rh,
                        "applied WindowResize to staged window and synced sourceRect across subscribers"
                    );
                }
            });
        } else if pid > 0 && !has_crop_stage {
            let state_for_resize = Arc::clone(state);
            tokio::spawn(async move {
                // Record the original host window size before the first remote resize
                // so it can be restored cleanly when the mobile client disconnects or backgrounds.
                if let Some(key) = encoder_key {
                    if key.target_window_id > 0 {
                        let win_key = (pid, key.target_window_id);
                        let already_saved = state_for_resize
                            .original_window_bounds
                            .lock()
                            .await
                            .contains_key(&win_key);
                        if !already_saved {
                            let wid = key.target_window_id;
                            let current_bounds = tokio::task::spawn_blocking(move || {
                                zterm_input::get_window_bounds(wid)
                            })
                            .await
                            .ok()
                            .flatten();
                            if let Some((_, _, orig_w, orig_h)) = current_bounds {
                                state_for_resize
                                    .original_window_bounds
                                    .lock()
                                    .await
                                    .entry(win_key)
                                    .or_insert((orig_w, orig_h));
                            }
                        }
                    }
                }
                let resized = tokio::task::spawn_blocking(move || {
                    zterm_input::resize_app_window(pid, width, height)
                })
                .await
                .unwrap_or(false);
                if resized {
                    if let Some(key) = encoder_key {
                        // Allow WindowServer and Electron/Chromium apps to settle new bounds before refreshing capture.
                        for delay_ms in [220u64, 450u64] {
                            tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
                            let cap = state_for_resize
                                .shared_encoders
                                .lock()
                                .await
                                .get(&key)
                                .cloned();
                            if let Some(cap) = cap {
                                cap.refresh_capture_region();
                            }
                        }
                    }
                }
            });
        }
    } else {
        let mut event = input_payload.event;
        // For app-window streams, resolve live host window bounds from normalized
        // coordinates so clicks/scrolls stay 1:1 accurate even after auto-resize
        // or moving the window on the host without waiting for catalog refresh.
        let (crop_rect, mut target_pid, mut target_window_id, canvas_w, canvas_h, staged_slots) = {
            let guard = state.active_streams.lock().await;
            guard
                .get(&input_payload.stream_id)
                .map(|s| {
                    (
                        s.crop_rect,
                        s.focused_pid,
                        s.focused_window_id,
                        s.canvas_width,
                        s.canvas_height,
                        s.staged_slots.clone(),
                    )
                })
                .unwrap_or((None, 0, 0, 0, 0, Vec::new()))
        };
        if target_pid > 0 && should_refresh_window_focus(target_pid, target_window_id) {
            match &event {
                zterm_protocol::RemoteWindowInputEvent::Key { phase, text, .. } if phase == "down" => {
                    if text.as_ref().is_some_and(|t| !t.is_empty()) {
                        let _ = tokio::task::spawn_blocking(move || {
                            zterm_input::ensure_text_input_focused(target_pid, target_window_id);
                        }).await;
                        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                    } else {
                        let _ = tokio::task::spawn_blocking(move || {
                            zterm_input::focus_app_window(target_pid);
                        }).await;
                    }
                }
                zterm_protocol::RemoteWindowInputEvent::Click { .. } => {
                    let _ = tokio::task::spawn_blocking(move || {
                        zterm_input::focus_app_window(target_pid);
                    }).await;
                }
                zterm_protocol::RemoteWindowInputEvent::Pointer { phase, .. } if phase == "down" => {
                    let _ = tokio::task::spawn_blocking(move || {
                        zterm_input::focus_app_window(target_pid);
                    }).await;
                }
                zterm_protocol::RemoteWindowInputEvent::Scroll { phase, .. } if phase.as_deref() == Some("start") => {
                    let _ = tokio::task::spawn_blocking(move || {
                        zterm_input::focus_app_window(target_pid);
                    }).await;
                }
                _ => {}
            }
        }
        let mut clicked_screen_pt: Option<(f64, f64)> = None;
        if crop_rect.is_some() || target_window_id > 0 {
            let stage_bounds = crop_rect;
            match &mut event {
                zterm_protocol::RemoteWindowInputEvent::Click {
                    x,
                    y,
                    normalized_x,
                    normalized_y,
                    ..
                }
                | zterm_protocol::RemoteWindowInputEvent::Pointer {
                    x,
                    y,
                    normalized_x,
                    normalized_y,
                    ..
                }
                | zterm_protocol::RemoteWindowInputEvent::Scroll {
                    x,
                    y,
                    normalized_x,
                    normalized_y,
                    ..
                } if normalized_x.is_finite()
                    && normalized_y.is_finite()
                    && *normalized_x >= 0.0
                    && *normalized_x <= 1.0
                    && *normalized_y >= 0.0
                    && *normalized_y <= 1.0 =>
                {
                    if let Some((sx, sy, sw, sh)) = stage_bounds {
                        let (eff_nx, eff_ny) = unletterbox_normalized(
                            *normalized_x,
                            *normalized_y,
                            canvas_w as f64,
                            canvas_h as f64,
                            sw,
                            sh,
                        );
                        *x = sx + eff_nx * sw;
                        *y = sy + eff_ny * sh;
                    } else if let Some((wx, wy, ww, wh)) =
                        get_window_bounds_cached(target_window_id).await
                    {
                        let (eff_nx, eff_ny) = unletterbox_normalized(
                            *normalized_x,
                            *normalized_y,
                            canvas_w as f64,
                            canvas_h as f64,
                            ww,
                            wh,
                        );
                        *x = wx + eff_nx * ww;
                        *y = wy + eff_ny * wh;
                    }
                }
                _ => {}
            }
        }
        let mut should_probe_ime_box = false;
        match &event {
            zterm_protocol::RemoteWindowInputEvent::Click { x, y, .. } => {
                clicked_screen_pt = Some((*x, *y));
                should_probe_ime_box = true;
            }
            zterm_protocol::RemoteWindowInputEvent::Pointer { phase, x, y, .. }
                if phase == "down" || phase == "up" =>
            {
                clicked_screen_pt = Some((*x, *y));
                if phase == "up" {
                    should_probe_ime_box = true;
                }
            }
            _ => {}
        }
        // In Multi-App Tiled mode, clicking/pressing inside another tiled app's slot
        // automatically switches keyboard/IME focus to that app before injecting input.
        if let Some((cx, cy)) = clicked_screen_pt {
            if staged_slots.len() > 1 {
                if let Some(hit) = staged_slots.iter().find(|s| {
                    cx >= s.x && cx <= s.x + s.w && cy >= s.y && cy <= s.y + s.h
                }) {
                    if hit.pid != target_pid || hit.window_id != target_window_id {
                        target_pid = hit.pid;
                        target_window_id = hit.window_id;
                        {
                            let mut guard = state.active_streams.lock().await;
                            if let Some(active) = guard.get_mut(&input_payload.stream_id) {
                                active.focused_pid = hit.pid;
                                active.focused_window_id = hit.window_id;
                                active.target_id = hit.target_id.clone();
                            }
                        }
                        let focus_pid = hit.pid;
                        let _ = tokio::task::spawn_blocking(move || {
                            zterm_input::focus_app_window(focus_pid);
                        })
                        .await;
                    }
                }
            }
        }
        state.input.inject(event);
        if should_probe_ime_box && target_pid > 0 {
            if let Some((cx, cy)) = clicked_screen_pt {
                let out_for_ime = out_tx.clone();
                let stream_id_for_ime = input_payload.stream_id.clone();
                let target_id_for_ime = input_payload.target_id.clone();
                tokio::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(70)).await;
                    let is_input = tokio::task::spawn_blocking(move || {
                        zterm_input::remember_clicked_input_box(target_pid, target_window_id, cx, cy)
                    })
                    .await
                    .unwrap_or(false);
                    if is_input {
                        let now_ms = std::time::SystemTime::now()
                            .duration_since(std::time::UNIX_EPOCH)
                            .map(|d| d.as_millis() as u64)
                            .unwrap_or(0);
                        let _ = out_for_ime.send(json!({
                            "type": "remote-window-input-ack",
                            "control": {
                                "version": 1,
                                "sequence": format!("ime-focus-{now_ms}"),
                                "accepted": true,
                                "retryable": false,
                                "duplicate": false,
                                "receivedAtMs": now_ms,
                            },
                            "payload": {
                                "streamId": stream_id_for_ime,
                                "targetId": target_id_for_ime,
                                "textInputFocused": true,
                            },
                        }));
                    }
                });
            }
        }
    }
    let is_continuous_sample = input_payload.delivery_kind.as_deref() == Some("sample");
    if !is_continuous_sample {
        if let Some(seq) = ack_sequence {
            let now_ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            let _ = out_tx.send(json!({
                "type": "remote-window-input-ack",
                "control": {
                    "version": 1,
                    "sequence": seq,
                    "accepted": true,
                    "retryable": false,
                    "duplicate": false,
                    "receivedAtMs": now_ms,
                },
                "payload": {
                    "streamId": input_payload.stream_id,
                    "targetId": input_payload.target_id,
                },
            }));
        }
    }
}

/// Maps a normalized (0..1) coordinate in the locked `scalesToFit` canvas frame back into
/// a normalized (0..1) coordinate within the actual target window content rectangle.
pub(crate) fn unletterbox_normalized(
    nx: f64,
    ny: f64,
    canvas_w: f64,
    canvas_h: f64,
    win_w: f64,
    win_h: f64,
) -> (f64, f64) {
    let clamped_x = nx.clamp(0.0, 1.0);
    let clamped_y = ny.clamp(0.0, 1.0);
    if canvas_w <= 0.0 || canvas_h <= 0.0 || win_w <= 0.0 || win_h <= 0.0 {
        return (clamped_x, clamped_y);
    }
    let scale = (canvas_w / win_w).min(canvas_h / win_h);
    let content_w = win_w * scale;
    let content_h = win_h * scale;
    let pad_x = (canvas_w - content_w) * 0.5;
    let pad_y = (canvas_h - content_h) * 0.5;
    let px = clamped_x * canvas_w;
    let py = clamped_y * canvas_h;
    let out_x = if content_w > 1.0 {
        ((px - pad_x) / content_w).clamp(0.0, 1.0)
    } else {
        clamped_x
    };
    let out_y = if content_h > 1.0 {
        ((py - pad_y) / content_h).clamp(0.0, 1.0)
    } else {
        clamped_y
    };
    (out_x, out_y)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unletterboxes_clicks_inside_locked_canvas() {
        // 800x800 square window fitted inside 1000x2000 portrait canvas:
        // content occupies y in [500..1500] (normalized 0.25..0.75).
        let (x, y) = unletterbox_normalized(0.5, 0.5, 1000.0, 2000.0, 800.0, 800.0);
        assert!((x - 0.5).abs() < 1e-6);
        assert!((y - 0.5).abs() < 1e-6);

        let (_, top_y) = unletterbox_normalized(0.5, 0.25, 1000.0, 2000.0, 800.0, 800.0);
        assert!(top_y.abs() < 1e-6);

        let (_, bot_y) = unletterbox_normalized(0.5, 0.75, 1000.0, 2000.0, 800.0, 800.0);
        assert!((bot_y - 1.0).abs() < 1e-6);
    }

    #[test]
    fn deduplicates_retransmitted_input_sequence_within_ttl() {
        let mut cache = HashMap::new();
        let t0 = Instant::now();
        assert!(!check_and_record_input_sequence_in(&mut cache, "s1", "draft-1", t0));
        assert!(check_and_record_input_sequence_in(&mut cache, "s1", "draft-1", t0 + Duration::from_secs(5)));
        assert!(!check_and_record_input_sequence_in(&mut cache, "s1", "draft-2", t0 + Duration::from_secs(5)));
        assert!(!check_and_record_input_sequence_in(&mut cache, "s2", "draft-1", t0 + Duration::from_secs(5)));
        assert!(!check_and_record_input_sequence_in(&mut cache, "s1", "draft-1", t0 + Duration::from_secs(61)));
    }
}
