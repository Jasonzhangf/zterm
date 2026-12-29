use crate::encoder_pool::AppState;
use crate::workspace_access::{Action, Resource, Session};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::sync::mpsc;
use zterm_protocol::RemoteWindowInputEventPayload;

static LAST_FOCUS_CACHE: OnceLock<Mutex<(i32, u32, Instant)>> = OnceLock::new();
static WINDOW_BOUNDS_CACHE: OnceLock<Mutex<HashMap<u32, ((f64, f64, f64, f64), Instant)>>> = OnceLock::new();
static DISPLAY_BOUNDS_CACHE: OnceLock<Mutex<HashMap<u32, ((f64, f64, f64, f64), Instant)>>> = OnceLock::new();
static UNOCCLUDED_SCROLL_CACHE: OnceLock<Mutex<HashMap<u32, Instant>>> = OnceLock::new();
const UNOCCLUDED_SCROLL_TTL: Duration = Duration::from_millis(250);

fn is_scroll_point_occluded_by_foreign_app(target_pid: i32, hit: Option<(i32, u32)>) -> bool {
    hit.is_some_and(|(hit_pid, _)| hit_pid != target_pid)
}
type InputKey = (u64, String, Option<u64>, String); // connection, stream, epoch, sequence
struct InputReceipt {
    completed: Instant,
    target_id: String,
    accepted: bool,
}
type ReceiptCell = Arc<tokio::sync::OnceCell<InputReceipt>>;
static INPUT_RECEIPTS: OnceLock<Mutex<HashMap<InputKey, ReceiptCell>>> = OnceLock::new();

const INPUT_DEDUP_TTL: Duration = Duration::from_secs(60);
const INPUT_DEDUP_MAX_ENTRIES: usize = 2048;

fn receipt_cell(map: &mut HashMap<InputKey, ReceiptCell>, key: InputKey, now: Instant) -> Option<ReceiptCell> {
    let live = |cell: &ReceiptCell| cell.get().is_none_or(|r| now.saturating_duration_since(r.completed) < INPUT_DEDUP_TTL);
    if let Some(cell) = map.get(&key).filter(|cell| live(cell)) {
        return Some(Arc::clone(cell));
    }
    if map.len() >= INPUT_DEDUP_MAX_ENTRIES {
        map.retain(|_, cell| live(cell));
        if map.len() >= INPUT_DEDUP_MAX_ENTRIES {
            // A pending cell is never evictable, even under a burst of retries.
            let oldest = map.iter().filter_map(|(id, cell)| Some((id, cell.get()?.completed)))
                .min_by_key(|(_, at)| *at)?.0.clone();
            map.remove(&oldest);
        }
    }
    let cell = ReceiptCell::default();
    map.insert(key, Arc::clone(&cell));
    Some(cell)
}

async fn input_once(key: InputKey, target_id: &str, dispatch: impl std::future::Future<Output = bool>) -> (bool, bool) {
    let cache = INPUT_RECEIPTS.get_or_init(|| Mutex::new(HashMap::new()));
    let cell = cache.lock().ok().and_then(|mut map| receipt_cell(&mut map, key, Instant::now()));
    let Some(cell) = cell else { return (false, false); };
    let mut duplicate = true;
    let receipt = cell.get_or_init(|| async {
        duplicate = false;
        let accepted = dispatch.await;
        InputReceipt { completed: Instant::now(), target_id: target_id.to_owned(), accepted }
    }).await;
    (receipt.accepted && receipt.target_id == target_id, duplicate)
}

async fn ordered_input(stage: &tokio::sync::Mutex<()>, ordered: bool, dispatch: impl std::future::Future<Output = bool>) -> bool {
    let _transition = if ordered { Some(stage.lock().await) } else { None };
    dispatch.await
}

pub(crate) fn invalidate_window_bounds_cache(window_id: u32) {
    if let Some(cache) = WINDOW_BOUNDS_CACHE.get() {
        if let Ok(mut guard) = cache.lock() {
            guard.remove(&window_id);
        }
    }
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

async fn get_display_bounds_cached(display_id: u32) -> Option<(f64, f64, f64, f64)> {
    (display_id > 0).then_some(display_id)?;
    let cache = DISPLAY_BOUNDS_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let cached = cache
        .lock()
        .ok()
        .and_then(|guard| guard.get(&display_id).copied())
        .filter(|(_, at)| at.elapsed() < Duration::from_millis(250))
        .map(|(bounds, _)| bounds);
    let fresh = futures_util::future::OptionFuture::from(cached.is_none().then(|| async move {
        tokio::task::spawn_blocking(move || zterm_capture_vt::capture_display_bounds(display_id))
            .await
            .ok()
            .flatten()
            .map(|bounds| {
                cache
                    .lock()
                    .ok()
                    .map(|mut guard| guard.insert(display_id, (bounds, Instant::now())));
                bounds
            })
    }))
    .await
    .flatten();
    cached.or(fresh)
}

fn map_display_normalized_point(
    nx: f64,
    ny: f64,
    live_bounds: Option<(f64, f64, f64, f64)>,
    live_canvas: Option<(u32, u32)>,
    fallback_bounds: Option<(f64, f64, f64, f64)>,
    fallback_canvas: (u32, u32),
) -> Option<(f64, f64)> {
    let (sx, sy, sw, sh) = live_bounds.or(fallback_bounds)?;
    let (cw, ch) = live_canvas
        .filter(|&(w, h)| w > 0 && h > 0)
        .unwrap_or(fallback_canvas);
    let (eff_nx, eff_ny) = unletterbox_normalized(nx, ny, cw as f64, ch as f64, sw, sh);
    Some((sx + eff_nx * sw, sy + eff_ny * sh))
}

#[derive(Default)]
struct TransientFocusLeaseState {
    generation: u64,
    leased_target: Option<(i32, u32)>,
    restore_target: Option<(i32, u32)>,
}

static TRANSIENT_FOCUS_LEASE: OnceLock<Mutex<TransientFocusLeaseState>> = OnceLock::new();

fn transient_focus_lease_lock() -> &'static Mutex<TransientFocusLeaseState> {
    TRANSIENT_FOCUS_LEASE.get_or_init(|| Mutex::new(TransientFocusLeaseState::default()))
}

fn is_competing_user_restore_target(
    target_pid: i32,
    previous: Option<(i32, u32)>,
    prev_process_path: Option<&str>,
    prev_has_visible_bounds: bool,
) -> bool {
    let Some((prev_pid, prev_wid)) = previous else {
        return false;
    };
    if prev_pid <= 0 || prev_pid == target_pid || prev_wid == 0 || !prev_has_visible_bounds {
        return false;
    }
    !prev_process_path.is_some_and(crate::ontology::is_non_competing_shell_process_path)
}

fn fold_acquire_transient_focus(
    state: &mut TransientFocusLeaseState,
    target_pid: i32,
    target_window_id: u32,
    previous: Option<(i32, u32)>,
    allow_transient_release: bool,
    previous_is_competing: bool,
) -> (crate::ontology::TransientFocusLeaseAcquireAction, Option<u64>) {
    let target = (target_pid, target_window_id);
    let is_app_window = target_pid > 0;
    let has_active_lease_for_target = is_app_window && state.leased_target == Some(target);
    let action = crate::ontology::decide_app_stream_focus_lease_acquire(
        is_app_window,
        allow_transient_release,
        has_active_lease_for_target,
        previous_is_competing,
    );
    match action {
        crate::ontology::TransientFocusLeaseAcquireAction::NoLeaseDesktopStream
        | crate::ontology::TransientFocusLeaseAcquireAction::NoLeaseTargetAlreadyFrontmost => (action, None),
        crate::ontology::TransientFocusLeaseAcquireAction::NoLeaseKeepFocus => {
            state.leased_target = None;
            state.restore_target = None;
            state.generation = state.generation.wrapping_add(1).max(1);
            (action, None)
        }
        crate::ontology::TransientFocusLeaseAcquireAction::ExtendActiveLease => {
            state.generation = state.generation.wrapping_add(1).max(1);
            (action, Some(state.generation))
        }
        crate::ontology::TransientFocusLeaseAcquireAction::AcquireAndScheduleRelease => {
            state.generation = state.generation.wrapping_add(1).max(1);
            state.leased_target = Some(target);
            state.restore_target = previous;
            (action, Some(state.generation))
        }
    }
}

fn fold_release_transient_focus(
    state: &mut TransientFocusLeaseState,
    expected_gen: u64,
    current_frontmost: Option<(i32, u32)>,
) -> (crate::ontology::TransientFocusLeaseReleaseAction, Option<(i32, u32)>) {
    let gen_matches = state.generation == expected_gen && state.leased_target.is_some();
    let current_matches_leased = state
        .leased_target
        .is_some_and(|(lp, _)| current_frontmost.is_some_and(|(cp, _)| cp == lp));
    let action = crate::ontology::decide_app_stream_focus_lease_release(
        gen_matches,
        current_matches_leased,
    );
    match action {
        crate::ontology::TransientFocusLeaseReleaseAction::SkipStaleGeneration => (action, None),
        crate::ontology::TransientFocusLeaseReleaseAction::DropLeaseUserChangedFocus => {
            state.leased_target = None;
            state.restore_target = None;
            (action, None)
        }
        crate::ontology::TransientFocusLeaseReleaseAction::RestorePreviousWindow => {
            let restore = state.restore_target.take();
            state.leased_target = None;
            (action, restore)
        }
    }
}

pub(crate) fn acquire_transient_app_focus_blocking(
    target_pid: i32,
    target_window_id: u32,
    prefer_text_input: bool,
    allow_transient_release: bool,
) -> (Option<u64>, bool) {
    if target_pid <= 0 {
        return (None, false);
    }
    let previous = zterm_input::frontmost_focused_window();
    let previous_is_competing = if allow_transient_release {
        match previous {
            Some((prev_pid, prev_wid)) if prev_pid > 0 && prev_pid != target_pid && prev_wid > 0 => {
                #[cfg(target_os = "macos")]
                let prev_path = zterm_input::process_path_for_pid(prev_pid);
                #[cfg(not(target_os = "macos"))]
                let prev_path: Option<String> = None;
                let prev_has_visible_bounds = zterm_input::get_window_bounds(prev_wid).is_some();
                is_competing_user_restore_target(
                    target_pid,
                    previous,
                    prev_path.as_deref(),
                    prev_has_visible_bounds,
                )
            }
            _ => false,
        }
    } else {
        false
    };
    let (action, lease_gen) = {
        let Ok(mut state) = transient_focus_lease_lock().lock() else {
            return (None, false);
        };
        fold_acquire_transient_focus(
            &mut state,
            target_pid,
            target_window_id,
            previous,
            allow_transient_release,
            previous_is_competing,
        )
    };
    let refocused = match action {
        crate::ontology::TransientFocusLeaseAcquireAction::NoLeaseDesktopStream => false,
        crate::ontology::TransientFocusLeaseAcquireAction::AcquireAndScheduleRelease => {
            if prefer_text_input {
                zterm_input::ensure_text_input_focused(target_pid, target_window_id)
            } else {
                zterm_input::focus_specific_window(target_pid, target_window_id)
            }
        }
        crate::ontology::TransientFocusLeaseAcquireAction::NoLeaseKeepFocus
        | crate::ontology::TransientFocusLeaseAcquireAction::ExtendActiveLease
        | crate::ontology::TransientFocusLeaseAcquireAction::NoLeaseTargetAlreadyFrontmost => {
            if zterm_input::is_window_already_focused(target_pid, target_window_id) {
                false
            } else if prefer_text_input {
                zterm_input::ensure_text_input_focused(target_pid, target_window_id)
            } else {
                zterm_input::focus_specific_window(target_pid, target_window_id)
            }
        }
    };
    (lease_gen, refocused)
}

pub(crate) fn extend_active_focus_lease(target_pid: i32, target_window_id: u32) -> Option<u64> {
    if target_pid <= 0 {
        return None;
    }
    let Ok(mut state) = transient_focus_lease_lock().lock() else {
        return None;
    };
    if state.leased_target == Some((target_pid, target_window_id)) {
        state.generation = state.generation.wrapping_add(1).max(1);
        Some(state.generation)
    } else {
        None
    }
}

pub(crate) fn schedule_transient_app_focus_release_on(
    handle: &tokio::runtime::Handle,
    lease_gen: Option<u64>,
    kind: crate::ontology::TransientFocusReleaseKind,
) {
    let Some(expected_gen) = lease_gen else {
        return;
    };
    let delay_ms = crate::ontology::resolve_transient_focus_release_delay_ms(kind);
    handle.spawn(async move {
        if delay_ms > 0 {
            tokio::time::sleep(Duration::from_millis(delay_ms)).await;
        }
        let _ = tokio::task::spawn_blocking(move || {
            let current = zterm_input::frontmost_focused_window();
            let (action, restore) = {
                let Ok(mut state) = transient_focus_lease_lock().lock() else {
                    return;
                };
                fold_release_transient_focus(&mut state, expected_gen, current)
            };
            match action {
                crate::ontology::TransientFocusLeaseReleaseAction::SkipStaleGeneration => {}
                crate::ontology::TransientFocusLeaseReleaseAction::DropLeaseUserChangedFocus => {
                    clear_last_focus_cache();
                }
                crate::ontology::TransientFocusLeaseReleaseAction::RestorePreviousWindow => {
                    clear_last_focus_cache();
                    if let Some((prev_pid, prev_wid)) = restore {
                        if prev_pid > 0 {
                            let _ = zterm_input::focus_specific_window(prev_pid, prev_wid);
                        }
                    }
                }
            }
        })
        .await;
    });
}

pub(crate) fn clear_last_focus_cache() {
    if let Some(lock) = LAST_FOCUS_CACHE.get() {
        if let Ok(mut guard) = lock.lock() {
            *guard = (0, 0, Instant::now() - Duration::from_secs(10));
        }
    }
    if let Some(cache) = UNOCCLUDED_SCROLL_CACHE.get() {
        if let Ok(mut guard) = cache.lock() {
            guard.clear();
        }
    }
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
        hardware_keycode: None,
        repeat: None,
        alt_key: Some(false),
        ctrl_key: Some(false),
        meta_key: Some(false),
        shift_key: Some(false),
    }
}

pub(crate) use crate::input_dispatch_policy::*;

pub(crate) async fn handle_remote_input_envelope(
    conn_id: u64,
    source_epoch: Option<u64>,
    state: &Arc<AppState>,
    out_tx: &crate::encoder_pool::OutboundWsTx,
    input_payload: RemoteWindowInputEventPayload,
    ack_sequence: Option<String>,
) {
    state.computer_use.record_remote_human_input();
    let (epoch, atlas) = {
        let streams = state.active_streams.lock().await;
        let stream = streams.get(&input_payload.stream_id);
        (source_epoch.or_else(|| stream.map(|s| s.epoch)), stream.is_some_and(|s| s.workspace_atlas.is_some()))
    };
    let resize = matches!(input_payload.event, zterm_protocol::RemoteWindowInputEvent::WindowResize { .. });
    let is_gamepad = matches!(input_payload.event, zterm_protocol::RemoteWindowInputEvent::Gamepad { .. });
    let dispatch = ordered_input(&state.stage_transition, !is_gamepad && (atlas || resize),
        dispatch_input(conn_id, epoch, state, out_tx, &input_payload));
    dispatch_with_receipt(conn_id, epoch, out_tx, &input_payload, ack_sequence, dispatch).await;
}

async fn dispatch_with_receipt(
    conn_id: u64,
    epoch: Option<u64>,
    out_tx: &crate::encoder_pool::OutboundWsTx,
    input_payload: &RemoteWindowInputEventPayload,
    ack_sequence: Option<String>,
    dispatch: impl std::future::Future<Output = bool>,
) {
    let (accepted, duplicate) = match ack_sequence.as_deref() {
        Some(seq) if !seq.is_empty() => input_once(
            (conn_id, input_payload.stream_id.clone(), epoch, seq.to_owned()),
            &input_payload.target_id, dispatch,
        ).await,
        _ => (dispatch.await, false),
    };
    if input_payload.delivery_kind.as_deref() != Some("sample") {
        if let Some(seq) = ack_sequence {
            let now_ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            let _ = out_tx.send(json!({
                "type": "remote-window-input-ack",
                "control": {
                    "version": 1, "sequence": seq, "accepted": accepted,
                    "retryable": false, "duplicate": duplicate, "receivedAtMs": now_ms,
                },
                "payload": { "streamId": input_payload.stream_id, "targetId": input_payload.target_id },
            }));
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
struct ImeProbe<'a> {
    conn: u64,
    epoch: u64,
    revision: u64,
    target: &'a str,
}

pub(crate) fn classify_remote_input_for_virtual_display(
    event: &zterm_protocol::RemoteWindowInputEvent,
) -> crate::virtual_display_policy::VirtualDisplayInteractionFacts {
    use crate::virtual_display_policy::VirtualDisplayInteractionFacts;
    match event {
        zterm_protocol::RemoteWindowInputEvent::Click { .. } => VirtualDisplayInteractionFacts {
            is_click: true,
            ..Default::default()
        },
        zterm_protocol::RemoteWindowInputEvent::Pointer { phase, buttons, .. } => {
            VirtualDisplayInteractionFacts {
                is_pointer_down: phase == "down",
                is_pointer_drag: phase == "move" && *buttons != 0,
                ..Default::default()
            }
        }
        zterm_protocol::RemoteWindowInputEvent::Scroll { .. } => VirtualDisplayInteractionFacts {
            is_scroll: true,
            ..Default::default()
        },
        zterm_protocol::RemoteWindowInputEvent::Key { phase, text, .. } => {
            VirtualDisplayInteractionFacts {
                is_key_down: phase == "down",
                is_text_or_paste: text.as_ref().is_some_and(|t| !t.is_empty()),
                ..Default::default()
            }
        }
        zterm_protocol::RemoteWindowInputEvent::Gamepad { connected, buttons, .. } => {
            VirtualDisplayInteractionFacts {
                is_gamepad_button: *connected && *buttons != 0,
                ..Default::default()
            }
        }
        zterm_protocol::RemoteWindowInputEvent::Focus
        | zterm_protocol::RemoteWindowInputEvent::WindowResize { .. }
        | zterm_protocol::RemoteWindowInputEvent::AndroidAction { .. } => {
            VirtualDisplayInteractionFacts::default()
        }
    }
}

fn event_triggers_ime_probe(event: &zterm_protocol::RemoteWindowInputEvent) -> bool {
    match event {
        zterm_protocol::RemoteWindowInputEvent::Click { button, .. } => {
            !matches!(button.as_str(), "right" | "middle")
        }
        zterm_protocol::RemoteWindowInputEvent::Pointer { phase, button, .. } => {
            phase == "up" && !matches!(button.as_str(), "right" | "middle")
        }
        _ => false,
    }
}

impl ImeProbe<'_> {
    fn publish(self, current: Self, tx: &crate::encoder_pool::OutboundWsTx, stream_id: &str, hit: bool) {
        if self != current { return; }
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64).unwrap_or(0);
        let _ = tx.send(json!({
            "type": "remote-window-input-ack",
            "control": {
                "version": 1, "sequence": format!("ime-focus-{now}-{}", self.revision),
                "accepted": true, "retryable": false, "duplicate": false, "receivedAtMs": now,
            },
            "payload": { "streamId": stream_id, "targetId": self.target, "textInputFocused": hit },
        }));
    }
}

async fn dispatch_input(
    conn_id: u64,
    epoch: Option<u64>,
    state: &Arc<AppState>,
    out_tx: &crate::encoder_pool::OutboundWsTx,
    input_payload: &RemoteWindowInputEventPayload,
) -> bool {
    let mut accepted = true;
    if let zterm_protocol::RemoteWindowInputEvent::WindowResize { width, height } =
        input_payload.event
    {
        if state.desktop_stage.lock().map_or(true, |stage| stage.has_pending_workspace()) {
            return false;
        }
        let (pid, wid, allowed) = {
            let guard = state.active_streams.lock().await;
            guard
                .get(&input_payload.stream_id)
                .map(|s| {
                    (
                        s.focused_pid,
                        s.focused_window_id,
                        Session::active(conn_id, s).check(Action::Place,
                            Resource::Window(s.focused_pid, s.focused_window_id)).is_ok() && transfer_allowed(
                            s.adapt_geometry && s.crop_rect.is_some(),
                            s.owner_conn_id == conn_id && Some(s.epoch) == epoch && s.target_id == input_payload.target_id
                                && s.focused_window_id > 0 && s.requested_windows.len() == 1
                                && s.staged_slots.iter().any(|slot| slot.anchor
                                    && slot.pid == s.focused_pid && slot.window_id == s.focused_window_id),
                            s.staged_slots.iter().all(|slot| slot.pid == s.focused_pid)
                                && !guard.values().any(|other| !std::ptr::eq(s, other)
                                    && (other.encoder_key == s.encoder_key
                                        || other.staged_slots.iter().any(|slot| slot.pid == s.focused_pid))),
                        ),
                    )
                })
                .unwrap_or((0, 0, false))
        };
        {
            accepted = false;
            if decide_registered_window_resize(true)
                == RegisteredWindowResizeDecision::RefusePreserveStageCell
            {
                tracing::info!(
                    pid,
                    wid,
                    width,
                    height,
                    "refused remote window-resize to preserve desktop stage cell geometry"
                );
            } else {
                #[cfg(target_os = "macos")]
                if allowed {
                    let stage = Arc::clone(&state.desktop_stage);
                    let result = tokio::task::spawn_blocking(move || {
                        let raw = zterm_capture_vt::list_window_targets_json();
                        let catalog = crate::with_virtual_display_target(serde_json::from_str(&raw).ok()?);
                        catalog["windows"].as_array()?.iter().find(|row| {
                            row["pid"] == pid && row["windowId"].as_str().and_then(|value| value.parse().ok()) == Some(wid)
                                && row["geometryPolicy"] == "adapt"
                        })?;
                        stage.lock().ok()?.resize_registered((pid, wid), width, height)
                    }).await;
                    if let Ok(Some((x, y, w, h))) = result {
                        if let Some(cache) = WINDOW_BOUNDS_CACHE.get() {
                            if let Ok(mut entries) = cache.lock() {
                                entries.remove(&wid);
                            }
                        }
                        crate::sync_stage_bounds_to_active_streams(state, &[(pid, wid, x, y, w, h)]).await;
                        accepted = true;
                    }
                }
                if !accepted {
                    tracing::warn!(pid, wid, allowed, width, height, "registered window resize refused");
                }
            }
        }
    } else {
        'dispatch: {
        let mut event = input_payload.event.clone();
        // For app-window streams, resolve live host window bounds from normalized
        // coordinates so clicks/scrolls stay 1:1 accurate even after auto-resize
        // or moving the window on the host without waiting for catalog refresh.
        let (
            crop_rect,
            display_bounds,
            live_display_id,
            encoder_key,
            mut target_pid,
            mut target_window_id,
            canvas_w,
            canvas_h,
            staged_slots,
            atlas,
        ) = {
            let guard = state.active_streams.lock().await;
            let Some(s) = guard.get(&input_payload.stream_id) else { return false; };
            let resource = if s.focused_pid == 0 && s.focused_window_id == 0 {
                Resource::Display
            } else {
                Resource::Window(s.focused_pid, s.focused_window_id)
            };
            if let Err(reason) = Session::active(conn_id, s).check(Action::Input, resource) {
                tracing::warn!(
                    reason,
                    conn_id,
                    owner_conn_id = s.owner_conn_id,
                    pending = s.workspace_attempt.as_ref().is_some_and(|a| a.pending()),
                    overview = s.overview,
                    stream_id = %input_payload.stream_id,
                    "session input refused"
                );
                return false;
            }
            let slot = s.workspace_atlas.as_ref().and_then(|layout| layout.slots.iter().find(|slot|
                slot.pid == s.focused_pid && slot.window_id == s.focused_window_id
                    && slot.target_id == input_payload.target_id));
            let facts = InputFacts {
                owner: s.owner_conn_id == conn_id,
                epoch: Some(s.epoch) == epoch,
                target: s.target_id == input_payload.target_id,
                atlas_focus: s.workspace_atlas.as_ref().map(|_| s.is_focused && slot.is_some()),
            };
            if let Err(reason) = authorize_input(INPUT_GRANTS, facts) {
                tracing::warn!(reason, "window input refused");
                return false;
            }
            let display_id = s
                ._virtual_display
                .as_ref()
                .map(|v| v.display_id())
                .unwrap_or(s.target_display_id);
            (
                s.crop_rect,
                s.display_bounds,
                display_id,
                s.encoder_key,
                s.focused_pid,
                s.focused_window_id,
                s.canvas_width,
                s.canvas_height,
                s.staged_slots.clone(),
                slot.cloned(),
            )
        };
        let claims_virtual_op = crate::virtual_display_policy::should_claim_virtual_display_user_operation(
            classify_remote_input_for_virtual_display(&event),
        );
        crate::virtual_display::record_virtual_display_user_interaction(
            state,
            conn_id,
            &input_payload.stream_id,
            claims_virtual_op,
        )
        .await;
        let source_bounds = crop_rect.or(display_bounds);
        if let Some(ref slot) = atlas {
            use zterm_protocol::RemoteWindowInputEvent::{Click, Pointer, Scroll};
            match &mut event {
                Click { x, y, normalized_x, normalized_y, .. }
                | Pointer { x, y, normalized_x, normalized_y, .. }
                | Scroll { x, y, normalized_x, normalized_y, .. } => {
                    let Some((nx,ny)) = crate::workspace_atlas::local_point(slot, *normalized_x, *normalized_y) else {
                        tracing::debug!(
                            stream_id = %input_payload.stream_id,
                            target_id = %input_payload.target_id,
                            normalized_x = *normalized_x,
                            normalized_y = *normalized_y,
                            "atlas input rejected outside focused slot"
                        );
                        accepted = false;
                        break 'dispatch;
                    };
                    let Some((wx,wy,ww,wh)) = get_window_bounds_cached(target_window_id).await else {
                        accepted = false;
                        break 'dispatch;
                    };
                    *x = wx + nx * ww;
                    *y = wy + ny * wh;
                }
                _ => {}
            }
        }
        if atlas.is_none() && (source_bounds.is_some() || target_window_id > 0) {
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
                    let (nx_val, ny_val) = (*normalized_x, *normalized_y);
                    let live_display_pt = (crop_rect.is_none() && live_display_id > 0)
                        .then_some(live_display_id);
                    let live_mapped = futures_util::future::OptionFuture::from(
                        live_display_pt.map(|did| async move {
                            let live_bounds = get_display_bounds_cached(did).await;
                            let live_canvas = {
                                let encoders = state.shared_encoders.lock().await;
                                encoders.get(&encoder_key).map(|c| c.dimensions())
                            };
                            map_display_normalized_point(
                                nx_val,
                                ny_val,
                                live_bounds,
                                live_canvas,
                                display_bounds,
                                (canvas_w, canvas_h),
                            )
                        }),
                    )
                    .await
                    .flatten();
                    let applied_live = live_mapped
                        .map(|(mx, my)| {
                            *x = mx;
                            *y = my;
                        })
                        .is_some();
                    if !applied_live && source_bounds.is_some() {
                        let (sx, sy, sw, sh) = source_bounds.unwrap();
                        let (eff_nx, eff_ny) = unletterbox_normalized(
                            nx_val,
                            ny_val,
                            canvas_w as f64,
                            canvas_h as f64,
                            sw,
                            sh,
                        );
                        *x = sx + eff_nx * sw;
                        *y = sy + eff_ny * sh;
                    } else if !applied_live && source_bounds.is_none() {
                        get_window_bounds_cached(target_window_id)
                            .await
                            .map(|(wx, wy, ww, wh)| {
                                let (eff_nx, eff_ny) = unletterbox_normalized(
                                    nx_val,
                                    ny_val,
                                    canvas_w as f64,
                                    canvas_h as f64,
                                    ww,
                                    wh,
                                );
                                *x = wx + eff_nx * ww;
                                *y = wy + eff_ny * wh;
                            });
                    }
                }
                _ => {}
            }
        }
        zterm_capture_vt::wake_display_for_remote_activity();
        if let zterm_protocol::RemoteWindowInputEvent::Gamepad { pad_index, connected, buttons, .. } = &event {
            static LOGGED_FIRST_GAMEPAD: std::sync::atomic::AtomicBool =
                std::sync::atomic::AtomicBool::new(false);
            if !LOGGED_FIRST_GAMEPAD.swap(true, std::sync::atomic::Ordering::Relaxed) {
                tracing::info!(
                    stream_id = %input_payload.stream_id,
                    pad_index,
                    connected,
                    buttons,
                    "received first remote gamepad input event"
                );
            } else {
                tracing::debug!(
                    stream_id = %input_payload.stream_id,
                    pad_index,
                    connected,
                    buttons,
                    "received remote gamepad input event"
                );
            }
            let mut lease_gen: Option<u64> = None;
            if target_pid > 0
                && (*connected && *buttons != 0)
                && crate::ontology::decide_host_os_focus(
                    crate::ontology::HostOsFocusTrigger::UserGamepadButton,
                ) == crate::ontology::HostOsFocusDecision::FocusInteractedWindow
            {
                let (lg, _) = tokio::task::spawn_blocking(move || {
                    acquire_transient_app_focus_blocking(target_pid, target_window_id, false, false)
                })
                .await
                .unwrap_or((None, false));
                lease_gen = lg;
            }
            if let Some(lg) = lease_gen {
                let rt_handle = tokio::runtime::Handle::current();
                state.input.inject_ordered(event, move || {
                    schedule_transient_app_focus_release_on(
                        &rt_handle,
                        Some(lg),
                        crate::ontology::TransientFocusReleaseKind::KeyOrText,
                    );
                });
            } else {
                state.input.inject(event);
            }
            return accepted;
        }
        let mut transient_lease_gen: Option<u64> = None;
        let mut transient_release_kind = crate::ontology::TransientFocusReleaseKind::KeyOrText;
        if target_pid > 0 {
            match &event {
                zterm_protocol::RemoteWindowInputEvent::Key { phase, .. } if phase == "up" => {
                    transient_lease_gen = extend_active_focus_lease(target_pid, target_window_id);
                    transient_release_kind = crate::ontology::TransientFocusReleaseKind::KeyOrText;
                }
                zterm_protocol::RemoteWindowInputEvent::Pointer { phase, .. } if phase == "up" => {
                    transient_lease_gen = extend_active_focus_lease(target_pid, target_window_id);
                    transient_release_kind = crate::ontology::TransientFocusReleaseKind::ClickOrPointerUp;
                }
                zterm_protocol::RemoteWindowInputEvent::Pointer { phase, buttons, .. } if phase == "move" && *buttons > 0 => {
                    transient_lease_gen = extend_active_focus_lease(target_pid, target_window_id);
                    transient_release_kind = crate::ontology::TransientFocusReleaseKind::PointerDownHold;
                }
                zterm_protocol::RemoteWindowInputEvent::Scroll { .. } => {
                    transient_lease_gen = extend_active_focus_lease(target_pid, target_window_id);
                    transient_release_kind = crate::ontology::TransientFocusReleaseKind::ScrollGesture;
                }
                _ => {}
            }
            let scroll_occluded = match &event {
                zterm_protocol::RemoteWindowInputEvent::Scroll { x, y, phase, .. } => {
                    if transient_lease_gen.is_some() && phase.as_deref() == Some("move") {
                        false
                    } else {
                        let cached_unoccluded = phase.as_deref() != Some("start")
                            && UNOCCLUDED_SCROLL_CACHE
                                .get()
                                .and_then(|cache| cache.lock().ok())
                                .and_then(|guard| guard.get(&target_window_id).copied())
                                .is_some_and(|at| at.elapsed() < UNOCCLUDED_SCROLL_TTL);
                        if cached_unoccluded {
                            false
                        } else if x.is_finite() && y.is_finite() {
                            #[cfg(target_os = "macos")]
                            let occluded = {
                                let (sx, sy) = (*x, *y);
                                let hit = tokio::task::spawn_blocking(move || {
                                    zterm_input::window_at_point(sx, sy)
                                })
                                .await
                                .ok()
                                .flatten();
                                is_scroll_point_occluded_by_foreign_app(target_pid, hit)
                            };
                            #[cfg(not(target_os = "macos"))]
                            let occluded = false;
                            let cache = UNOCCLUDED_SCROLL_CACHE
                                .get_or_init(|| Mutex::new(HashMap::new()));
                            if let Ok(mut guard) = cache.lock() {
                                if occluded {
                                    guard.remove(&target_window_id);
                                } else {
                                    guard.insert(target_window_id, Instant::now());
                                }
                            }
                            occluded
                        } else {
                            false
                        }
                    }
                }
                _ => false,
            };
            let focus_trigger = match &event {
                zterm_protocol::RemoteWindowInputEvent::Key { phase, .. } if phase == "down" => {
                    Some(crate::ontology::HostOsFocusTrigger::UserKeyDown)
                }
                zterm_protocol::RemoteWindowInputEvent::Click { .. } => {
                    Some(crate::ontology::HostOsFocusTrigger::UserClickOrPointerDown)
                }
                zterm_protocol::RemoteWindowInputEvent::Pointer { phase, .. } if phase == "down" => {
                    Some(crate::ontology::HostOsFocusTrigger::UserClickOrPointerDown)
                }
                zterm_protocol::RemoteWindowInputEvent::Scroll { .. } => {
                    Some(crate::ontology::decide_scroll_host_os_focus(scroll_occluded))
                }
                _ => None,
            };
            if focus_trigger.is_some_and(|trigger| {
                crate::ontology::decide_host_os_focus(trigger)
                    == crate::ontology::HostOsFocusDecision::FocusInteractedWindow
            }) {
                match &event {
                    zterm_protocol::RemoteWindowInputEvent::Key {
                        phase,
                        key,
                        code,
                        text,
                        hardware_keycode,
                        ctrl_key,
                        meta_key,
                        ..
                    } if phase == "down" => {
                        let is_hardware_vm = hardware_keycode.unwrap_or(false)
                            || zterm_input::is_pid_hardware_keycode_vm(target_pid);
                        let is_paste_shortcut = (meta_key.unwrap_or(false) || ctrl_key.unwrap_or(false))
                            && (key.eq_ignore_ascii_case("v") || code == "KeyV");
                        let char_count = text.as_deref().map(|t| t.chars().count()).unwrap_or(0);
                        let focus_action = decide_key_input_box_focus(
                            is_hardware_vm,
                            is_paste_shortcut,
                            char_count > 1,
                            char_count == 1,
                        );
                        let prefer_text = focus_action != KeyInputBoxFocusAction::WindowFocusOnly;
                        let force_ax_discovery = focus_action == KeyInputBoxFocusAction::EnsureInputBoxWithAxDiscovery;
                        let (lg, refocused) = tokio::task::spawn_blocking(move || {
                            let (lg, base_refocused) = acquire_transient_app_focus_blocking(
                                target_pid,
                                target_window_id,
                                prefer_text,
                                true,
                            );
                            let discovered = if force_ax_discovery {
                                zterm_input::ensure_editable_input_box_focused(
                                    target_pid,
                                    target_window_id,
                                    true,
                                )
                            } else {
                                false
                            };
                            (lg, base_refocused || discovered)
                        }).await.unwrap_or((None, false));
                        transient_lease_gen = lg;
                        transient_release_kind = crate::ontology::TransientFocusReleaseKind::KeyOrText;
                        if force_ax_discovery && refocused {
                            tokio::time::sleep(std::time::Duration::from_millis(15)).await;
                        } else if prefer_text && refocused {
                            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                        }
                    }
                    zterm_protocol::RemoteWindowInputEvent::Click { .. } => {
                        let (lg, _) = tokio::task::spawn_blocking(move || {
                            acquire_transient_app_focus_blocking(target_pid, target_window_id, false, false)
                        }).await.unwrap_or((None, false));
                        transient_lease_gen = lg;
                        transient_release_kind = crate::ontology::TransientFocusReleaseKind::ClickOrPointerUp;
                    }
                    zterm_protocol::RemoteWindowInputEvent::Pointer { phase, .. } if phase == "down" => {
                        let (lg, _) = tokio::task::spawn_blocking(move || {
                            acquire_transient_app_focus_blocking(target_pid, target_window_id, false, false)
                        }).await.unwrap_or((None, false));
                        transient_lease_gen = lg;
                        transient_release_kind = crate::ontology::TransientFocusReleaseKind::PointerDownHold;
                    }
                    zterm_protocol::RemoteWindowInputEvent::Scroll { .. } => {
                        let (lg, _) = tokio::task::spawn_blocking(move || {
                            acquire_transient_app_focus_blocking(target_pid, target_window_id, false, true)
                        }).await.unwrap_or((None, false));
                        transient_lease_gen = lg;
                        transient_release_kind = crate::ontology::TransientFocusReleaseKind::ScrollGesture;
                    }
                    _ => {}
                }
            }
        }
        let mut clicked_screen_pt: Option<(f64, f64)> = None;
        let mut should_probe_ime_box = false;
        match &event {
            zterm_protocol::RemoteWindowInputEvent::Click { x, y, .. } => {
                clicked_screen_pt = Some((*x, *y));
                should_probe_ime_box = event_triggers_ime_probe(&event);
            }
            zterm_protocol::RemoteWindowInputEvent::Pointer { phase, x, y, .. }
                if phase == "down" || phase == "up" =>
            {
                clicked_screen_pt = Some((*x, *y));
                should_probe_ime_box = event_triggers_ime_probe(&event);
            }
            _ => {}
        }
        // In Multi-App Tiled mode, clicking/pressing inside another tiled app's slot
        // automatically switches keyboard/IME focus to that app before injecting input.
        if let Some((cx, cy)) = clicked_screen_pt {
            let is_primary_down_or_click = matches!(
                &event,
                zterm_protocol::RemoteWindowInputEvent::Click { .. }
            ) || matches!(
                &event,
                zterm_protocol::RemoteWindowInputEvent::Pointer { phase, .. } if phase == "down"
            );
            if target_pid == 0 && is_primary_down_or_click {
                let (hit, frontmost) = tokio::task::spawn_blocking(move || {
                    (
                        zterm_input::window_at_point(cx, cy),
                        zterm_input::frontmost_app_pid(),
                    )
                })
                .await
                .unwrap_or((None, None));
                let hit_differs = hit.is_some_and(|(hp, _)| Some(hp) != frontmost);
                match decide_desktop_click_focus(true, true, hit_differs) {
                    DesktopClickFocusAction::KeepCurrent => {}
                    DesktopClickFocusAction::ClearCacheAndFocusDesktopOnly
                    | DesktopClickFocusAction::ActivateHitWindow => {
                        clear_last_focus_cache();
                        let mut focused_key = None;
                        let now_ms = std::time::SystemTime::now()
                            .duration_since(std::time::UNIX_EPOCH)
                            .map(|d| d.as_millis() as u64)
                            .unwrap_or(0);
                        {
                            let mut guard = state.active_streams.lock().await;
                            for (sid, active) in guard.iter_mut() {
                                if active.owner_conn_id == conn_id {
                                    let is_target = sid == &input_payload.stream_id;
                                    active.is_focused = is_target;
                                    if is_target {
                                        active.last_active_ms = now_ms;
                                        active.last_heartbeat_at_ms.store(now_ms, std::sync::atomic::Ordering::Relaxed);
                                        focused_key = Some(active.encoder_key);
                                    }
                                }
                            }
                        }
                        if let Some(key) = focused_key {
                            crate::encoder_pool::reconcile_shared_encoder(key, state).await;
                        }
                        if let Some((hp, hw)) = hit.filter(|_| hit_differs) {
                            let focused = tokio::task::spawn_blocking(move || {
                                zterm_input::focus_specific_window(hp, hw)
                            })
                            .await
                            .unwrap_or(false);
                            if focused {
                                tokio::time::sleep(Duration::from_millis(15)).await;
                            }
                        }
                    }
                }
            }
            if atlas.is_none() && staged_slots.len() > 1 {
                let focused_slot_contains_pt = staged_slots.iter().any(|s| {
                    s.pid == target_pid
                        && s.window_id == target_window_id
                        && cx >= s.x
                        && cx <= s.x + s.w
                        && cy >= s.y
                        && cy <= s.y + s.h
                });
                if !focused_slot_contains_pt {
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
                            let focus_wid = hit.window_id;
                            let (lg, _) = tokio::task::spawn_blocking(move || {
                                acquire_transient_app_focus_blocking(focus_pid, focus_wid, false, false)
                            })
                            .await
                            .unwrap_or((None, false));
                            if lg.is_some() {
                                transient_lease_gen = lg;
                            }
                        }
                    }
                }
            }
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        let needs_ordered_sync = should_probe_ime_box
            || (atlas.is_some() && !matches!(event, zterm_protocol::RemoteWindowInputEvent::Key { .. }));
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        if needs_ordered_sync {
            // Wait until pointer/focus events finish posting before starting the
            // host IME focus probe window; ordinary key/text events enqueue straight
            // into the FIFO input worker so they ACK without blocking behind clipboard sleeps.
            let (done, applied) = tokio::sync::oneshot::channel();
            let rt_handle = tokio::runtime::Handle::current();
            let lg = transient_lease_gen;
            state.input.inject_ordered(event, move || {
                schedule_transient_app_focus_release_on(&rt_handle, lg, transient_release_kind);
                let _ = done.send(());
            });
            if applied.await.is_err() { return false; }
        } else if let Some(lg) = transient_lease_gen {
            let rt_handle = tokio::runtime::Handle::current();
            state.input.inject_ordered(event, move || {
                schedule_transient_app_focus_release_on(&rt_handle, Some(lg), transient_release_kind);
            });
        } else {
            state.input.inject(event);
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        state.input.inject(event);
        // Desktop and physical display streams have pid=0. Host adapters resolve
        // the frontmost application after the click posts.
        if should_probe_ime_box && cfg!(any(target_os = "macos", target_os = "windows")) {
            if let Some((cx, cy)) = clicked_screen_pt {
                let mut streams = state.active_streams.lock().await;
                let Some(active) = streams.get_mut(&input_payload.stream_id).filter(|s|
                    s.owner_conn_id == conn_id && Some(s.epoch) == epoch
                    && s.focused_pid == target_pid && s.focused_window_id == target_window_id
                ) else { return accepted; };
                active.ime_click_revision = active.ime_click_revision.wrapping_add(1);
                let revision = active.ime_click_revision;
                let epoch = active.epoch;
                let target = active.target_id.clone();
                drop(streams);
                let weak_state = Arc::downgrade(state);
                let out_for_ime = out_tx.clone();
                let stream_id_for_ime = input_payload.stream_id.clone();
                tokio::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(70)).await;
                    let Some(state) = weak_state.upgrade() else { return; };
                    let probe = ImeProbe { conn: conn_id, epoch, revision, target: &target };
                    if !state.active_streams.lock().await.get(&stream_id_for_ime)
                        .is_some_and(|s| s.epoch == epoch && s.ime_click_revision == revision && s.target_id == target) {
                        return;
                    }
                    let Ok(mut hit) = tokio::task::spawn_blocking(move || {
                        zterm_input::remember_clicked_input_box(target_pid, target_window_id, cx, cy)
                    }).await else {
                        tracing::warn!("remote editable hit test task failed");
                        return;
                    };
                    if !hit {
                        tokio::time::sleep(std::time::Duration::from_millis(110)).await;
                        if !state.active_streams.lock().await.get(&stream_id_for_ime)
                            .is_some_and(|s| s.epoch == epoch && s.ime_click_revision == revision && s.target_id == target) {
                            return;
                        }
                        if let Ok(second_hit) = tokio::task::spawn_blocking(move || {
                            zterm_input::remember_clicked_input_box(target_pid, target_window_id, cx, cy)
                        }).await {
                            hit = second_hit;
                        }
                    }
                    tracing::info!(
                        stream_id = %stream_id_for_ime,
                        target_id = %target,
                        pid = target_pid,
                        wid = target_window_id,
                        x = cx,
                        y = cy,
                        hit,
                        "remote editable hit probe"
                    );
                    let streams = state.active_streams.lock().await;
                    if let Some(active) = streams.get(&stream_id_for_ime) {
                        probe.publish(ImeProbe {
                            conn: active.owner_conn_id, epoch: active.epoch,
                            revision: active.ime_click_revision, target: &active.target_id,
                        }, &out_for_ime, &stream_id_for_ime, hit);
                    }
                });
            }
        }
    }
    }
    accepted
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
    fn ime_feedback_follows_last_click_on_same_stream_instance_including_desktop() {
        let (tx_raw, mut rx) = mpsc::unbounded_channel();
        let tx = crate::encoder_pool::OutboundWsTx::new(tx_raw);
        let target = "display:1";
        let probe = ImeProbe { conn: 1, epoch: 3, revision: 4, target };
        for stale in [
            ImeProbe { conn: 2, ..probe },
            ImeProbe { epoch: 4, ..probe },
            ImeProbe { revision: 5, ..probe },
            ImeProbe { target: "app-window:1:2", ..probe },
        ] {
            probe.publish(stale, &tx, "stream", true);
        }
        assert!(rx.try_recv().is_err());
        for hit in [true, false] {
            probe.publish(probe, &tx, "stream", hit);
            let msg = match rx.try_recv().unwrap() {
                crate::encoder_pool::OutboundMessage::Json(val) => val,
                crate::encoder_pool::OutboundMessage::PreSerialized(raw) => serde_json::from_str(&raw).unwrap(),
            };
            assert_eq!(msg["type"], "remote-window-input-ack");
            assert_eq!(msg["payload"]["textInputFocused"], hit);
            assert_eq!(msg["payload"]["targetId"], target);
            assert_eq!(msg["payload"]["streamId"], "stream");
        }
    }

    #[test]
    fn ime_probe_runs_only_for_primary_click_and_pointer_up() {
        let left_click = zterm_protocol::RemoteWindowInputEvent::Click {
            pointer_id: 1,
            x: 10.0,
            y: 20.0,
            normalized_x: 0.1,
            normalized_y: 0.2,
            button: "left".to_string(),
            click_count: Some(1),
            move_cursor: Some(false),
        };
        let right_click = zterm_protocol::RemoteWindowInputEvent::Click {
            pointer_id: 1,
            x: 10.0,
            y: 20.0,
            normalized_x: 0.1,
            normalized_y: 0.2,
            button: "right".to_string(),
            click_count: Some(1),
            move_cursor: Some(false),
        };
        let middle_click = zterm_protocol::RemoteWindowInputEvent::Click {
            pointer_id: 1,
            x: 10.0,
            y: 20.0,
            normalized_x: 0.1,
            normalized_y: 0.2,
            button: "middle".to_string(),
            click_count: Some(1),
            move_cursor: Some(false),
        };
        let left_up = zterm_protocol::RemoteWindowInputEvent::Pointer {
            phase: "up".to_string(),
            pointer_id: 1,
            x: 10.0,
            y: 20.0,
            normalized_x: 0.1,
            normalized_y: 0.2,
            button: "left".to_string(),
            buttons: 0,
            shift_key: None,
            alt_key: None,
            ctrl_key: None,
            meta_key: None,
        };
        let right_up = zterm_protocol::RemoteWindowInputEvent::Pointer {
            phase: "up".to_string(),
            pointer_id: 1,
            x: 10.0,
            y: 20.0,
            normalized_x: 0.1,
            normalized_y: 0.2,
            button: "right".to_string(),
            buttons: 0,
            shift_key: None,
            alt_key: None,
            ctrl_key: None,
            meta_key: None,
        };
        let left_down = zterm_protocol::RemoteWindowInputEvent::Pointer {
            phase: "down".to_string(),
            pointer_id: 1,
            x: 10.0,
            y: 20.0,
            normalized_x: 0.1,
            normalized_y: 0.2,
            button: "left".to_string(),
            buttons: 1,
            shift_key: None,
            alt_key: None,
            ctrl_key: None,
            meta_key: None,
        };
        assert!(event_triggers_ime_probe(&left_click));
        assert!(!event_triggers_ime_probe(&right_click));
        assert!(!event_triggers_ime_probe(&middle_click));
        assert!(event_triggers_ime_probe(&left_up));
        assert!(!event_triggers_ime_probe(&right_up));
        assert!(!event_triggers_ime_probe(&left_down));
    }

    #[test]
    fn desktop_click_focus_table_activates_only_when_hit_differs_from_frontmost() {
        assert_eq!(
            decide_desktop_click_focus(false, true, true),
            DesktopClickFocusAction::KeepCurrent
        );
        assert_eq!(
            decide_desktop_click_focus(true, false, true),
            DesktopClickFocusAction::KeepCurrent
        );
        assert_eq!(
            decide_desktop_click_focus(true, true, false),
            DesktopClickFocusAction::ClearCacheAndFocusDesktopOnly
        );
        assert_eq!(
            decide_desktop_click_focus(true, true, true),
            DesktopClickFocusAction::ActivateHitWindow
        );
    }

    #[test]
    fn grants_require_exact_owner_epoch_target_and_atlas_focus() {
        let focused = InputFacts { owner: true, epoch: true, target: true, atlas_focus: Some(true) };
        assert!(authorize_input(INPUT_GRANTS, focused).is_ok());
        assert!(authorize_input(INPUT_GRANTS, InputFacts { atlas_focus: None, ..focused }).is_ok());
        for denied in [
            InputFacts { owner: false, ..focused },
            InputFacts { epoch: false, ..focused },
            InputFacts { target: false, ..focused },
            InputFacts { atlas_focus: Some(false), ..focused },
        ] {
            assert!(authorize_input(INPUT_GRANTS, denied).is_err());
        }
        assert!(authorize_input(&INPUT_GRANTS[..1], focused).is_err());
        assert_eq!(authorize_input(&[focused, focused], focused), Err("TABLE_RULE_AMBIGUOUS"));
    }

    #[test]
    fn receipt_expires_only_after_completion() {
        let mut map = HashMap::new();
        let key = (1, "s".into(), Some(1), "seq".into());
        let start = Instant::now();
        let cell = receipt_cell(&mut map, key.clone(), start).unwrap();
        let completed = start + INPUT_DEDUP_TTL;
        assert!(Arc::ptr_eq(&cell, &receipt_cell(&mut map, key.clone(), completed).unwrap()));
        assert!(cell.set(InputReceipt { completed, target_id: "A".into(), accepted: false }).is_ok());
        let expires = completed + INPUT_DEDUP_TTL;
        assert!(Arc::ptr_eq(&cell, &receipt_cell(&mut map, key.clone(), expires - Duration::from_millis(1)).unwrap()));
        assert!(!Arc::ptr_eq(&cell, &receipt_cell(&mut map, key, expires).unwrap()));
    }

    #[tokio::test]
    async fn rejected_retry_emits_negative_ack_and_samples_emit_none() {
        let (tx_raw, mut rx) = mpsc::unbounded_channel();
        let tx = crate::encoder_pool::OutboundWsTx::new(tx_raw);
        let mut payload = RemoteWindowInputEventPayload {
            stream_id: "ack-stream".into(), target_id: "A".into(),
            delivery_kind: None, sampled_at_ms: None, deadline_ms: None,
            event: make_ptt_key_event("up", "Alt".into(), "AltRight".into()),
        };
        for duplicate in [false, true] {
            dispatch_with_receipt(99, Some(1), &tx, &payload, Some("one".into()), async {
                assert!(!duplicate);
                false
            }).await;
            let ack = match rx.try_recv().unwrap() {
                crate::encoder_pool::OutboundMessage::Json(val) => val,
                crate::encoder_pool::OutboundMessage::PreSerialized(raw) => serde_json::from_str(&raw).unwrap(),
            };
            assert_eq!(ack["type"], "remote-window-input-ack");
            assert_eq!(ack["control"]["sequence"], "one");
            assert_eq!(ack["control"]["accepted"], false);
            assert_eq!(ack["control"]["duplicate"], duplicate);
            assert_eq!(ack["payload"], json!({"streamId":"ack-stream","targetId":"A"}));
        }
        payload.delivery_kind = Some("sample".into());
        dispatch_with_receipt(99, Some(1), &tx, &payload, Some("two".into()), async { true }).await;
        assert!(rx.try_recv().is_err());
    }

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

    #[tokio::test]
    async fn concurrent_retry_waits_for_the_original_refusal_and_preserves_identity() {
        let key = (100, "s1".to_owned(), Some(9), "draft-1".to_owned());
        let (finish, delayed) = tokio::sync::oneshot::channel();
        let original = input_once(key.clone(), "A", async { delayed.await.unwrap() });
        let retry = input_once(key.clone(), "A", async { panic!("replayed input") });
        tokio::pin!(original, retry);
        assert!(futures_util::poll!(&mut original).is_pending());
        assert!(futures_util::poll!(&mut retry).is_pending());
        finish.send(false).unwrap();
        assert_eq!(original.await, (false, false));
        assert_eq!(retry.await, (false, true));
        assert_eq!(input_once(key.clone(), "A", async { true }).await, (false, true));
        let (conn, stream, epoch, seq) = key;
        for next in [
            (conn + 1, stream.clone(), epoch, seq.clone()),
            (conn, stream.clone(), Some(10), seq.clone()),
            (conn, "s2".into(), epoch, seq.clone()),
            (conn, stream, epoch, "draft-2".into()),
        ] {
            assert_eq!(input_once(next.clone(), "A", async { true }).await, (true, false));
            assert_eq!(input_once(next.clone(), "A", async { false }).await, (true, true));
            assert_eq!(input_once(next, "B", async { true }).await, (false, true));
        }
    }

    #[tokio::test]
    async fn delayed_atlas_input_finishes_before_a_b_a_and_normal_streams_remain_independent() {
        let stage = tokio::sync::Mutex::new(());
        let (release, delayed) = tokio::sync::oneshot::channel();
        let input = ordered_input(&stage, true, async { delayed.await.is_ok() });
        let switch_b = stage.lock();
        let switch_a = stage.lock();
        tokio::pin!(input, switch_b, switch_a);
        assert!(futures_util::poll!(&mut input).is_pending());
        assert!(futures_util::poll!(&mut switch_b).is_pending());
        assert!(futures_util::poll!(&mut switch_a).is_pending());
        assert!(ordered_input(&stage, false, async { true }).await);
        release.send(()).unwrap();
        assert!(input.await);
        drop(switch_b.await);
        drop(switch_a.await);
    }

    #[test]
    fn transient_focus_lease_preserves_restore_target_and_respects_user_focus_switch() {
        let mut lease = TransientFocusLeaseState::default();
        let (a1, g1) = fold_acquire_transient_focus(&mut lease, 200, 20, Some((100, 10)), true, true);
        assert_eq!(a1, crate::ontology::TransientFocusLeaseAcquireAction::AcquireAndScheduleRelease);
        assert_eq!(g1, Some(1));
        assert_eq!(lease.restore_target, Some((100, 10)));

        // Extending during a burst keeps original restore target and bumps generation
        let (a2, g2) = fold_acquire_transient_focus(&mut lease, 200, 20, Some((200, 20)), true, false);
        assert_eq!(a2, crate::ontology::TransientFocusLeaseAcquireAction::ExtendActiveLease);
        assert_eq!(g2, Some(2));
        assert_eq!(lease.restore_target, Some((100, 10)));

        // Stale timer release is ignored
        let (r_stale, restore_stale) = fold_release_transient_focus(&mut lease, 1, Some((200, 20)));
        assert_eq!(r_stale, crate::ontology::TransientFocusLeaseReleaseAction::SkipStaleGeneration);
        assert_eq!(restore_stale, None);

        // Current generation restores previous window when leased target still frontmost
        let (r_ok, restore_ok) = fold_release_transient_focus(&mut lease, 2, Some((200, 20)));
        assert_eq!(r_ok, crate::ontology::TransientFocusLeaseReleaseAction::RestorePreviousWindow);
        assert_eq!(restore_ok, Some((100, 10)));
        assert_eq!(lease.leased_target, None);

        // If local user switched to a third app, release drops lease without stealing focus back
        let (_, g3) = fold_acquire_transient_focus(&mut lease, 200, 20, Some((100, 10)), true, true);
        let (r_drop, restore_drop) = fold_release_transient_focus(&mut lease, g3.unwrap(), Some((300, 30)));
        assert_eq!(r_drop, crate::ontology::TransientFocusLeaseReleaseAction::DropLeaseUserChangedFocus);
        assert_eq!(restore_drop, None);
        assert_eq!(lease.leased_target, None);

        // Explicit click cancels any active transient lease and never schedules focus snap-back
        let (_, g4) = fold_acquire_transient_focus(&mut lease, 200, 20, Some((100, 10)), true, true);
        let (a_click, g_click) = fold_acquire_transient_focus(&mut lease, 200, 20, Some((100, 10)), false, true);
        assert_eq!(a_click, crate::ontology::TransientFocusLeaseAcquireAction::NoLeaseKeepFocus);
        assert_eq!(g_click, None);
        assert_eq!(lease.leased_target, None);
        assert_eq!(lease.restore_target, None);
        let (r_cancelled, restore_cancelled) = fold_release_transient_focus(&mut lease, g4.unwrap(), Some((200, 20)));
        assert_eq!(r_cancelled, crate::ontology::TransientFocusLeaseReleaseAction::SkipStaleGeneration);
        assert_eq!(restore_cancelled, None);

        // Shell / ZTerm / invisible / windowless previous targets never trigger competing restore
        assert!(!is_competing_user_restore_target(200, Some((100, 10)), Some("/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder"), true));
        assert!(!is_competing_user_restore_target(200, Some((100, 10)), Some("/Applications/ZTerm.app/Contents/MacOS/ZTerm"), true));
        assert!(!is_competing_user_restore_target(200, Some((100, 0)), Some("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"), true));
        assert!(!is_competing_user_restore_target(200, Some((100, 10)), Some("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"), false));
        assert!(is_competing_user_restore_target(200, Some((100, 10)), Some("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"), true));
    }

    #[test]
    fn scroll_point_occlusion_distinguishes_foreign_window_from_same_pid_sibling() {
        assert!(!is_scroll_point_occluded_by_foreign_app(485, None));
        assert!(!is_scroll_point_occluded_by_foreign_app(485, Some((485, 86))));
        assert!(!is_scroll_point_occluded_by_foreign_app(485, Some((485, 24810))));
        assert!(is_scroll_point_occluded_by_foreign_app(485, Some((55661, 24520))));
    }

    #[test]
    fn occluded_scroll_acquires_transient_focus_lease_and_extends_on_follow_up() {
        let mut lease = TransientFocusLeaseState::default();
        let trigger = crate::ontology::decide_scroll_host_os_focus(true);
        assert_eq!(trigger, crate::ontology::HostOsFocusTrigger::OccludedScroll);
        assert_eq!(
            crate::ontology::decide_host_os_focus(trigger),
            crate::ontology::HostOsFocusDecision::FocusInteractedWindow
        );
        let (acquire_action, gen1) =
            fold_acquire_transient_focus(&mut lease, 485, 86, Some((4064, 9617)), true, true);
        assert_eq!(
            acquire_action,
            crate::ontology::TransientFocusLeaseAcquireAction::AcquireAndScheduleRelease
        );
        assert_eq!(gen1, Some(1));
        assert_eq!(lease.restore_target, Some((4064, 9617)));

        let (extend_action, gen2) =
            fold_acquire_transient_focus(&mut lease, 485, 86, Some((485, 86)), true, false);
        assert_eq!(
            extend_action,
            crate::ontology::TransientFocusLeaseAcquireAction::ExtendActiveLease
        );
        assert_eq!(gen2, Some(2));
        assert_eq!(lease.restore_target, Some((4064, 9617)));
        assert_eq!(
            crate::ontology::resolve_transient_focus_release_delay_ms(
                crate::ontology::TransientFocusReleaseKind::ScrollGesture
            ),
            450
        );
    }

    #[test]
    fn display_pointer_mapping_uses_live_bounds_and_live_canvas_over_stale_requested_size() {
        // When the virtual display actually changed to 3840x2160 while stale metadata stayed 1080x1440,
        // pointer coordinates map across the full live 3840x2160 display instead of clamping to 1080x1440.
        let pt_4k = map_display_normalized_point(
            0.75,
            0.5,
            Some((0.0, 0.0, 3840.0, 2160.0)),
            Some((3840, 2160)),
            Some((0.0, 0.0, 1080.0, 1440.0)),
            (1080, 1440),
        );
        assert_eq!(pt_4k, Some((2880.0, 1080.0)));

        // When virtual display is genuinely 1080x1440, pointer maps 1:1 to 1080x1440.
        let pt_34 = map_display_normalized_point(
            0.5,
            0.75,
            Some((0.0, 0.0, 1080.0, 1440.0)),
            Some((1080, 1440)),
            Some((0.0, 0.0, 1080.0, 1440.0)),
            (1080, 1440),
        );
        assert_eq!(pt_34, Some((540.0, 1080.0)));

        // If live bounds or live canvas are unavailable, fall back cleanly to stored bounds/canvas.
        let pt_fallback = map_display_normalized_point(
            0.5,
            0.5,
            None,
            Some((0, 0)),
            Some((100.0, 200.0, 1080.0, 1440.0)),
            (1080, 1440),
        );
        assert_eq!(pt_fallback, Some((640.0, 920.0)));
    }
}
