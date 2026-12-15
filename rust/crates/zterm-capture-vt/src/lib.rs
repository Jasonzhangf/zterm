pub mod virtual_display;
#[cfg(target_os = "macos")]
mod atlas_budget;
pub use virtual_display::{VirtualDisplay, VirtualDisplayBounds};

use bytes::Bytes;
use std::collections::VecDeque;
#[cfg(target_os = "macos")]
use std::ffi::{c_void, CStr};
#[cfg(target_os = "macos")]
use std::os::raw::c_char;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VideoCodec {
    H264,
    Hevc,
}

pub type AudioPcmCallback = Arc<dyn Fn(&[i16], u32) + Send + Sync>;

#[derive(Clone)]
pub struct CaptureConfig {
    pub codec: VideoCodec,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub bitrate_bps: u32,
    pub keyframe_interval_sec: u32,
    pub target_pid: i32,
    pub target_window_id: u32,
    pub target_display_id: u32,
    pub crop_x: f64,
    pub crop_y: f64,
    pub crop_w: f64,
    pub crop_h: f64,
    pub shows_cursor: bool,
    pub on_audio: Option<AudioPcmCallback>,
}

impl std::fmt::Debug for CaptureConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CaptureConfig")
            .field("codec", &self.codec)
            .field("width", &self.width)
            .field("height", &self.height)
            .field("fps", &self.fps)
            .field("bitrate_bps", &self.bitrate_bps)
            .finish()
    }
}

impl Default for CaptureConfig {
    fn default() -> Self {
        Self {
            codec: VideoCodec::H264,
            width: 3840,
            height: 2160,
            fps: 30,
            bitrate_bps: 16_000_000,
            keyframe_interval_sec: 6,
            target_pid: 0,
            target_window_id: 0,
            target_display_id: 0,
            crop_x: 0.0,
            crop_y: 0.0,
            crop_w: 0.0,
            crop_h: 0.0,
            shows_cursor: false,
            on_audio: None,
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct MacDisplayWakeDecisionSpecRow {
    pub when: fn(&MacDisplayWakeDecisionFacts) -> bool,
    pub op: MacDisplayWakeApprovedAction,
}

// @table:decisions object=MacDisplayCaptureWakePolicy module=zterm-capture-vt
pub const MAC_DISPLAY_CAPTURE_WAKE_DECISION_SPEC: &[MacDisplayWakeDecisionSpecRow] = &[
    MacDisplayWakeDecisionSpecRow {
        when: |f| !f.needs_window_only && f.display_present_and_awake,
        op: MacDisplayWakeApprovedAction::OpenDisplayFilter,
    },
    MacDisplayWakeDecisionSpecRow {
        when: |f| f.needs_window_only && f.window_present && f.host_display_awake,
        op: MacDisplayWakeApprovedAction::OpenWindowFilter,
    },
    MacDisplayWakeDecisionSpecRow {
        when: |f| f.attempt < f.max_wake_attempts,
        op: MacDisplayWakeApprovedAction::WakeAndRetryShareableContent,
    },
    MacDisplayWakeDecisionSpecRow {
        when: |f| !f.needs_explicit_display && f.window_present,
        op: MacDisplayWakeApprovedAction::OpenHeadlessWindowFilter,
    },
    MacDisplayWakeDecisionSpecRow {
        when: |_| true,
        op: MacDisplayWakeApprovedAction::RejectUnavailableSource,
    },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MacDisplayWakeDecisionFacts {
    pub needs_explicit_display: bool,
    pub has_crop_stage: bool,
    pub needs_window_only: bool,
    pub display_present_and_awake: bool,
    pub window_present: bool,
    pub host_display_awake: bool,
    pub attempt: u32,
    pub max_wake_attempts: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum MacDisplayWakeApprovedAction {
    OpenDisplayFilter = 1,
    OpenWindowFilter = 2,
    WakeAndRetryShareableContent = 3,
    OpenHeadlessWindowFilter = 4,
    RejectUnavailableSource = 5,
}

/// Native capture reports one ScreenCaptureKit sample per attempt.
#[no_mangle]
pub extern "C" fn zterm_capture_wake_plan(
    explicit_display: bool, crop: bool, window_requested: bool,
    display_ready: bool, window_present: bool, host_awake: bool, attempt: u32,
) -> MacDisplayWakeApprovedAction {
    resolve_mac_display_wake_decision(MacDisplayWakeDecisionFacts {
        needs_explicit_display: explicit_display,
        has_crop_stage: crop,
        needs_window_only: !explicit_display && !crop && window_requested,
        display_present_and_awake: display_ready,
        window_present,
        host_display_awake: host_awake,
        attempt,
        max_wake_attempts: 12,
    })
}

pub fn resolve_mac_display_wake_decision(
    facts: MacDisplayWakeDecisionFacts,
) -> MacDisplayWakeApprovedAction {
    resolve_wake_with(MAC_DISPLAY_CAPTURE_WAKE_DECISION_SPEC, facts)
        .expect("wake policy ends with an unconditional rejection")
}

fn resolve_wake_with(
    rules: &[MacDisplayWakeDecisionSpecRow],
    facts: MacDisplayWakeDecisionFacts,
) -> Result<MacDisplayWakeApprovedAction, &'static str> {
    appsdk_table_engine::decide(
        rules,
        appsdk_table_engine::Mode::Ordered,
        |row| (row.when)(&facts),
        |row| Ok(row.op),
    ).map(|plan| plan[0])
}

pub const REMOTE_ACTIVITY_WAKE_COOLDOWN_MS: u64 = 2000;
static LAST_REMOTE_WAKE_EPOCH_MS: AtomicU64 = AtomicU64::new(0);

pub(crate) fn should_emit_throttled_wake(
    last_wake_ms: &AtomicU64,
    now_ms: u64,
    cooldown_ms: u64,
) -> bool {
    if now_ms == 0 {
        return true;
    }
    loop {
        let prev = last_wake_ms.load(Ordering::Relaxed);
        if prev != 0 && now_ms.saturating_sub(prev) < cooldown_ms {
            return false;
        }
        if last_wake_ms
            .compare_exchange_weak(prev, now_ms, Ordering::Relaxed, Ordering::Relaxed)
            .is_ok()
        {
            return true;
        }
    }
}

#[cfg(target_os = "macos")]
extern "C" {
    fn zterm_list_window_targets_json() -> *mut c_char;
    fn zterm_free_cstring(ptr: *mut c_char);
    fn zterm_capture_display_bounds(display_id: u32, bounds: *mut f64) -> bool;
    fn zterm_power_prevent_idle_system_sleep() -> u32;
    fn zterm_power_release_assertion(assertion_id: u32);
    fn zterm_power_wake_display_user_activity() -> u32;
    fn zterm_power_is_display_asleep(display_id: u32) -> bool;
}

/// RAII guard holding an IOKit `PreventUserIdleSystemSleep` assertion on macOS so
/// the controlled host stays reachable over Tailscale/Relay after initial unlock
/// while still allowing physical displays to enter idle display sleep.
pub struct MacIdleSystemSleepGuard {
    assertion_id: u32,
}

impl MacIdleSystemSleepGuard {
    pub fn acquire() -> Self {
        #[cfg(target_os = "macos")]
        let assertion_id = unsafe { zterm_power_prevent_idle_system_sleep() };
        #[cfg(not(target_os = "macos"))]
        let assertion_id = 0;
        Self { assertion_id }
    }

    pub fn is_active(&self) -> bool {
        self.assertion_id != 0
    }
}

impl Drop for MacIdleSystemSleepGuard {
    fn drop(&mut self) {
        #[cfg(target_os = "macos")]
        if self.assertion_id != 0 {
            unsafe {
                zterm_power_release_assertion(self.assertion_id);
            }
            self.assertion_id = 0;
        }
    }
}

pub fn is_display_asleep(display_id: u32) -> bool {
    #[cfg(target_os = "macos")]
    {
        unsafe { zterm_power_is_display_asleep(display_id) }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = display_id;
        false
    }
}

pub fn wake_display_now() -> bool {
    #[cfg(target_os = "macos")]
    {
        unsafe { zterm_power_wake_display_user_activity() != 0 }
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

pub fn wake_display_for_remote_activity() -> bool {
    #[cfg(target_os = "macos")]
    {
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        if !should_emit_throttled_wake(
            &LAST_REMOTE_WAKE_EPOCH_MS,
            now_ms,
            REMOTE_ACTIVITY_WAKE_COOLDOWN_MS,
        ) {
            return false;
        }
        wake_display_now()
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

#[cfg(target_os = "macos")]
pub fn capture_display_bounds(display_id: u32) -> Option<(f64, f64, f64, f64)> {
    let mut bounds = [0.0; 4];
    unsafe { zterm_capture_display_bounds(display_id, bounds.as_mut_ptr()) }
        .then_some((bounds[0], bounds[1], bounds[2], bounds[3]))
}

#[cfg(target_os = "windows")]
pub fn capture_display_bounds(display_id: u32) -> Option<(f64, f64, f64, f64)> {
    windows::capture_display_bounds(display_id)
}

#[cfg(target_os = "linux")]
pub fn capture_display_bounds(display_id: u32) -> Option<(f64, f64, f64, f64)> {
    linux::capture_display_bounds(display_id)
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
pub fn capture_display_bounds(_display_id: u32) -> Option<(f64, f64, f64, f64)> {
    None
}

#[cfg(target_os = "macos")]
pub fn list_window_targets_json() -> String {
    unsafe {
        let ptr = zterm_list_window_targets_json();
        if ptr.is_null() {
            return r#"{"windows":[]}"#.to_string();
        }
        let s = CStr::from_ptr(ptr).to_string_lossy().into_owned();
        zterm_free_cstring(ptr);
        s
    }
}

#[cfg(target_os = "windows")]
pub fn list_window_targets_json() -> String {
    windows::list_window_targets_json()
}

#[cfg(target_os = "linux")]
pub fn list_window_targets_json() -> String {
    linux::list_window_targets_json()
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
pub fn list_window_targets_json() -> String {
    r#"{"windows":[]}"#.to_string()
}

#[derive(Debug, Clone)]
pub struct EncodedFrame {
    pub data: Bytes,
    pub pts_us: i64,
    pub is_keyframe: bool,
    pub width: u32,
    pub height: u32,
}

struct FrameQueueState {
    queue: VecDeque<EncodedFrame>,
    /// True after a P-frame overflow drop; all subsequent P-frames are discarded until
    /// a fresh IDR keyframe arrives so the decoder NEVER sees a broken reference chain.
    awaiting_keyframe: bool,
}

/// Reference-integrity encoded video queue:
/// - NEVER drops or overwrites an IDR keyframe with a P-frame.
/// - Preserves strict FIFO P-frame order across normal bursts.
/// - On genuine backpressure overflow, drops stale P-frames, gates further P-frames
///   until a fresh IDR arrives. Wake the consumer even if the queue is empty.
pub struct LatestFrameSlot {
    inner: Mutex<FrameQueueState>,
    cv: Condvar,
    dropped_frames: AtomicU64,
    keyframe_serial: AtomicU64,
    closed: Mutex<bool>,
}

impl LatestFrameSlot {
    // 18-frame (~600ms at 30fps) smoothing buffer so pacing a 4K IDR keyframe
    // never triggers false queue-overflow -> forced-IDR stutter spirals.
    const MAX_QUEUED_FRAMES: usize = 18;

    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            inner: Mutex::new(FrameQueueState {
                queue: VecDeque::with_capacity(Self::MAX_QUEUED_FRAMES),
                awaiting_keyframe: false,
            }),
            cv: Condvar::new(),
            dropped_frames: AtomicU64::new(0),
            keyframe_serial: AtomicU64::new(0),
            closed: Mutex::new(false),
        })
    }

    pub fn push(&self, frame: EncodedFrame) {
        let mut guard = self.inner.lock().unwrap();
        if *self.closed.lock().unwrap() { return; }
        if frame.is_keyframe {
            self.keyframe_serial.fetch_add(1, Ordering::Release);
            // A fresh IDR is self-contained: supersede any stale queued frames cleanly
            // without breaking the H.264/HEVC reference chain.
            if !guard.queue.is_empty() {
                self.dropped_frames
                    .fetch_add(guard.queue.len() as u64, Ordering::Relaxed);
                guard.queue.clear();
            }
            guard.awaiting_keyframe = false;
            guard.queue.push_back(frame);
            self.cv.notify_one();
            return;
        }

        if guard.awaiting_keyframe {
            // Never emit orphaned P-frames after a drop; wait for the requested IDR.
            self.dropped_frames.fetch_add(1, Ordering::Relaxed);
            return;
        }

        if guard.queue.len() < Self::MAX_QUEUED_FRAMES {
            guard.queue.push_back(frame);
            self.cv.notify_one();
            return;
        }

        // Queue overflow on a P-frame: NEVER evict a queued IDR keyframe!
        // Keep any queued IDR at the front, drop trailing P-frames, gate further
        // P-frames until a fresh IDR arrives.
        let has_front_idr = guard.queue.front().map_or(false, |f| f.is_keyframe);
        if has_front_idr {
            let removed = guard.queue.len().saturating_sub(1);
            guard.queue.truncate(1);
            self.dropped_frames
                .fetch_add((removed + 1) as u64, Ordering::Relaxed);
        } else {
            let removed = guard.queue.len();
            guard.queue.clear();
            self.dropped_frames
                .fetch_add((removed + 1) as u64, Ordering::Relaxed);
        }
        guard.awaiting_keyframe = true;
        self.cv.notify_one();
    }

    pub fn take_blocking(&self) -> Option<EncodedFrame> {
        self.take_next(None)
    }

    pub fn take_with_recovery(&self, mut recover: impl FnMut() -> std::time::Duration) -> Option<EncodedFrame> {
        self.take_next(Some(&mut recover))
    }

    fn take_next(&self, mut recover: Option<&mut dyn FnMut() -> std::time::Duration>) -> Option<EncodedFrame> {
        let mut guard = self.inner.lock().unwrap();
        loop {
            if let Some(frame) = guard.queue.pop_front() {
                return Some(frame);
            }
            if *self.closed.lock().unwrap() {
                return None;
            }
            if guard.awaiting_keyframe {
                if let Some(request) = recover.as_mut() {
                    // A capture callback may synchronously push an IDR. Never hold
                    // the queue lock across the encoder call or miss its wakeup.
                    drop(guard);
                    let wait = request();
                    guard = self.cv.wait_timeout_while(self.inner.lock().unwrap(), wait, |q| {
                        q.awaiting_keyframe && !*self.closed.lock().unwrap()
                    }).unwrap().0;
                    continue;
                }
            }
            guard = self.cv.wait(guard).unwrap();
        }
    }

    pub fn awaiting_keyframe(&self) -> bool {
        self.inner.lock().unwrap().awaiting_keyframe
    }

    pub fn keyframe_serial(&self) -> u64 {
        self.keyframe_serial.load(Ordering::Acquire)
    }

    pub fn close(&self) {
        // Synchronize the close notification with take_blocking's wait.
        let _queue = self.inner.lock().unwrap();
        *self.closed.lock().unwrap() = true;
        self.cv.notify_all();
    }

    #[cfg(target_os = "macos")]
    fn invalidate_source(&self) {
        let mut queue = self.inner.lock().unwrap();
        *self.closed.lock().unwrap() = true;
        queue.queue.clear();
        self.cv.notify_all();
    }

    /// A terminal source callback and a final placement commit must serialize.
    /// The operation must not access this frame queue recursively.
    pub fn while_open<T>(&self, operation: impl FnOnce() -> T) -> Option<T> {
        let closed = self.closed.lock().ok()?;
        (!*closed).then(operation)
    }

    pub fn dropped_count(&self) -> u64 {
        self.dropped_frames.load(Ordering::Relaxed)
    }
}

#[cfg(test)]
mod slot_tests {
    use super::*;

    fn mk_frame(pts: i64, is_keyframe: bool) -> EncodedFrame {
        EncodedFrame {
            data: Bytes::from_static(b"nal"),
            pts_us: pts,
            is_keyframe,
            width: 1920,
            height: 1080,
        }
    }

    #[test]
    fn empty_overflow_recovers_without_another_producer_frame() {
        let slot = LatestFrameSlot::new();
        for i in 0..=LatestFrameSlot::MAX_QUEUED_FRAMES {
            slot.push(mk_frame(i as i64, false));
        }
        let mut calls = 0;
        let frame = slot.take_with_recovery(|| {
            calls += 1;
            slot.push(mk_frame(88, false));
            slot.push(mk_frame(89, true));
            std::time::Duration::from_secs(1)
        }).unwrap();
        assert_eq!((calls, frame.pts_us, frame.is_keyframe), (1, 89, true));
        slot.close();
        assert!(slot.take_with_recovery(|| panic!("closed")).is_none());
    }

    #[test]
    fn p_frames_never_overwrite_queued_idr_keyframe() {
        let slot = LatestFrameSlot::new();
        slot.push(mk_frame(1, true));
        for i in 2..=(LatestFrameSlot::MAX_QUEUED_FRAMES as i64 + 4) {
            slot.push(mk_frame(i, false));
        }
        // First frame out MUST still be the IDR keyframe, never overwritten by P-frames!
        let first = slot.take_blocking().unwrap();
        assert!(first.is_keyframe);
        assert_eq!(first.pts_us, 1);
        assert!(slot.awaiting_keyframe());
    }

    #[test]
    fn overflow_gates_orphaned_p_frames_until_fresh_idr_arrives() {
        let slot = LatestFrameSlot::new();
        let overflow_count = LatestFrameSlot::MAX_QUEUED_FRAMES as i64 + 1;
        for i in 1..=overflow_count {
            slot.push(mk_frame(i, false));
        }
        assert!(slot.awaiting_keyframe());
        // Subsequent orphaned P-frame must be rejected.
        slot.push(mk_frame(overflow_count + 1, false));
        // Fresh IDR clears gate and is delivered immediately.
        slot.push(mk_frame(overflow_count + 2, true));
        let frame = slot.take_blocking().unwrap();
        assert!(frame.is_keyframe);
        assert_eq!(frame.pts_us, overflow_count + 2);
    }
}

#[cfg(target_os = "macos")]
type NaluCb = extern "C" fn(*mut c_void, *const u8, usize, i64, bool, u32, u32);
#[cfg(target_os = "macos")]
type ErrCb = extern "C" fn(*mut c_void, *const c_char, bool);
#[cfg(target_os = "macos")]
type AudioCb = extern "C" fn(*mut c_void, *const i16, usize, u32);

// Linux x11grab uses root-window coordinates. Enable app-window capture once
// the Linux adapter can isolate the selected drawable from the desktop.
pub const APP_WINDOW_CAPTURE_AVAILABLE: bool = !cfg!(target_os = "linux");

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
pub use linux::CaptureVtSession;

#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
pub use windows::CaptureVtSession;

pub fn fit_canvas(budget: (u32, u32), w: f64, h: f64) -> (u32, u32) {
    if !(w.is_finite() && h.is_finite() && w > 0.0 && h > 0.0) {
        return (budget.0 & !1, budget.1 & !1);
    }
    let scale = (budget.0 as f64 / w).min(budget.1 as f64 / h);
    let even = |v: f64| ((v * scale).round() as u32).max(2) & !1;
    (even(w), even(h))
}

#[cfg(target_os = "macos")]
mod macos {
use super::*;

// Weak path, focused member -> [capture FPS ceiling, preview divisor].
type AtlasRule = (bool, bool, [u32; 2]);
// @table:decisions object=AtlasQuality module=zterm-capture-vt
const ATLAS_QUALITY: &[AtlasRule] = &[
    (false, false, [u32::MAX, 1]),
    (false, true, [u32::MAX, 1]),
    (true, false, [3, 2]),
    (true, true, [u32::MAX, 1]),
];

fn atlas_quality(rules: &[AtlasRule], tiles: &[[u32; 6]], window: u32, weak: bool)
    -> Result<Vec<[u32; 2]>, &'static str>
{
    appsdk_table_engine::find_rule(tiles, |tile| tile[1] == window)?
        .ok_or("atlas_focus_not_found")?;
    tiles.iter().map(|tile| {
        appsdk_table_engine::find_rule(rules, |row| (row.0, row.1) == (weak, tile[1] == window))?
            .map(|row| row.2).ok_or("atlas_quality_missing")
    }).collect()
}

#[test]
fn atlas_quality_preserves_source_geometry_and_follows_focus() {
    let tiles = [[9, 11, 0, 0, 801, 1199], [9, 12, 802, 0, 1280, 720]];
    let full = [u32::MAX, 1];
    let background = [3, 2];
    assert_eq!(atlas_quality(ATLAS_QUALITY, &tiles, 11, false).unwrap(), vec![full, full]);
    assert_eq!(atlas_quality(ATLAS_QUALITY, &tiles, 11, true).unwrap(), vec![full, background]);
    assert_eq!(atlas_quality(ATLAS_QUALITY, &tiles, 12, true).unwrap(), vec![background, full]);
    assert_eq!(atlas_quality(ATLAS_QUALITY, &tiles, 12, false).unwrap(), vec![full, full]);
    assert!(atlas_quality(ATLAS_QUALITY, &tiles, 99, true).is_err());
    assert!(atlas_quality(ATLAS_QUALITY, &[], 11, false).is_err());
    let mut rules = ATLAS_QUALITY.to_vec();
    rules.push(rules[0]);
    assert_eq!(atlas_quality(&rules, &tiles, 11, false), Err("TABLE_RULE_AMBIGUOUS"));
}

extern "C" {
    fn zterm_vt_start(
        ctx: *mut c_void,
        on_nalu: NaluCb,
        on_error: Option<ErrCb>,
        use_hevc: bool,
        width: u32,
        height: u32,
        fps: u32,
        bitrate_bps: u32,
        keyframe_interval_sec: u32,
        target_pid: i32,
        target_window_id: u32,
        target_display_id: u32,
        crop_x: f64,
        crop_y: f64,
        crop_w: f64,
        crop_h: f64,
        shows_cursor: bool,
        on_audio: Option<AudioCb>,
        atlas: *const u32,
        tile_count: u32,
    ) -> *mut c_void;

    fn zterm_vt_update(
        handle: *mut c_void,
        bitrate_bps: u32,
        fps: u32,
        keyframe_interval_sec: u32,
        shows_cursor: bool,
    );

    fn zterm_vt_force_keyframe(handle: *mut c_void);
    fn zterm_vt_set_atlas_focus(
        handle: *mut c_void, window: u32, quality: *const u32, count: u32,
    ) -> bool;
    fn zterm_vt_set_source_rect(
        handle: *mut c_void, x: f64, y: f64, w: f64, h: f64, width: u32, height: u32,
    );
    fn zterm_vt_refresh_capture(handle: *mut c_void);
    fn zterm_vt_switch_target(handle: *mut c_void, target_pid: i32, target_window_id: u32);
    fn zterm_vt_wait_for_startup(handle: *mut c_void, timeout_milliseconds: u32) -> bool;
    fn zterm_vt_stop(handle: *mut c_void);
}

struct CallbackState {
    slot: Arc<LatestFrameSlot>,
    subscribers: Arc<Mutex<Vec<Arc<LatestFrameSlot>>>>,
    last_keyframe: Mutex<Option<EncodedFrame>>,
    last_error: Mutex<Option<String>>,
    on_audio: Option<AudioPcmCallback>,
}

impl CallbackState {
    fn replay_if_still(&self, sub: &Arc<LatestFrameSlot>, serial: u64) {
        // Serialize with on_nalu_trampoline, including the serial check.
        let cached = self.last_keyframe.lock().unwrap();
        if sub.keyframe_serial() == serial {
            if let Some(kf) = cached.as_ref() {
                sub.push(kf.clone());
            }
        }
    }
}

extern "C" fn on_audio_trampoline(ctx: *mut c_void, ptr: *const i16, len: usize, sample_rate: u32) {
    if ctx.is_null() || ptr.is_null() || len == 0 {
        return;
    }
    let state = unsafe { &*(ctx as *const CallbackState) };
    if let Some(cb) = &state.on_audio {
        let slice = unsafe { std::slice::from_raw_parts(ptr, len) };
        cb(slice, sample_rate);
    }
}

extern "C" fn on_nalu_trampoline(
    ctx: *mut c_void,
    ptr: *const u8,
    len: usize,
    pts_us: i64,
    is_keyframe: bool,
    width: u32,
    height: u32,
) {
    if ctx.is_null() || ptr.is_null() || len == 0 {
        return;
    }
    let state = unsafe { &*(ctx as *const CallbackState) };
    let slice = unsafe { std::slice::from_raw_parts(ptr, len) };
    let frame = EncodedFrame {
        data: Bytes::copy_from_slice(slice),
        pts_us,
        is_keyframe,
        width,
        height,
    };
    let mut cached = state.last_keyframe.lock().unwrap();
    if state.slot.while_open(|| ()).is_none() { return; }
    if is_keyframe {
        *cached = Some(frame.clone());
    }
    let subs = state.subscribers.lock().unwrap();
    if subs.is_empty() {
        state.slot.push(frame);
    } else {
        for sub in subs.iter() {
            sub.push(frame.clone());
        }
    }
}

extern "C" fn on_error_trampoline(ctx: *mut c_void, err: *const c_char, source_stopped: bool) {
    if ctx.is_null() || err.is_null() {
        return;
    }
    let state = unsafe { &*(ctx as *const CallbackState) };
    if source_stopped {
        let mut cached = state.last_keyframe.lock().unwrap();
        state.slot.invalidate_source();
        *cached = None;
        for sub in state.subscribers.lock().unwrap().iter() {
            sub.invalidate_source();
        }
    }
    let msg = unsafe { CStr::from_ptr(err) }.to_string_lossy().into_owned();
    tracing::error!(%msg, "zterm-capture-vt native error");
    *state.last_error.lock().unwrap() = Some(msg);
}

pub struct CaptureVtSession {
    tiles: Vec<[u32; 6]>,
    atlas_budget: Mutex<atlas_budget::AtlasBudget>,
    handle: *mut c_void,
    state: Box<CallbackState>,
    canvas_budget: (u32, u32),
    canvas: Mutex<(u32, u32)>,
    encoding_params: Mutex<(u32, u32, u32, bool)>,
}

unsafe impl Send for CaptureVtSession {}
unsafe impl Sync for CaptureVtSession {}

impl CaptureVtSession {
    pub fn source_slot(&self) -> std::sync::Weak<LatestFrameSlot> {
        Arc::downgrade(&self.state.slot)
    }

    pub fn start(cfg: CaptureConfig) -> anyhow::Result<(Self, Arc<LatestFrameSlot>)> {
        let budget = (cfg.width, cfg.height);
        Self::start_with_budget(cfg, budget)
    }

    pub fn start_with_budget(
        cfg: CaptureConfig,
        budget: (u32, u32),
    ) -> anyhow::Result<(Self, Arc<LatestFrameSlot>)> {
        Self::start_with_tiles(cfg, budget, &[])
    }

    pub fn matches_tiles(&self, tiles: &[[u32; 6]]) -> bool {
        self.tiles == tiles
    }

    pub fn set_atlas_focus(&self, window_id: u32, weak_network: bool) -> bool {
        let Ok(plan) = atlas_quality(ATLAS_QUALITY, &self.tiles, window_id, weak_network) else {
            return false;
        };
        // Swift copies the per-source plan before returning.
        unsafe { zterm_vt_set_atlas_focus(self.handle, window_id, plan.as_ptr().cast(), plan.len() as u32) }
    }

    /// Each tile is pid, CGWindowID, x, y, width, height in encoded pixels.
    pub fn start_with_tiles(
        cfg: CaptureConfig,
        budget: (u32, u32),
        tiles: &[[u32; 6]],
    ) -> anyhow::Result<(Self, Arc<LatestFrameSlot>)> {
        let slot = LatestFrameSlot::new();
        let has_audio = cfg.on_audio.is_some();
        let subscribers = Arc::new(Mutex::new(Vec::new()));
        let state = Box::new(CallbackState {
            slot: Arc::clone(&slot),
            subscribers,
            last_keyframe: Mutex::new(None),
            last_error: Mutex::new(None),
            on_audio: cfg.on_audio,
        });
        let ctx_ptr = (&*state as *const CallbackState) as *mut c_void;
        let handle = unsafe {
            zterm_vt_start(
                ctx_ptr,
                on_nalu_trampoline,
                Some(on_error_trampoline),
                cfg.codec == VideoCodec::Hevc,
                cfg.width,
                cfg.height,
                cfg.fps,
                cfg.bitrate_bps,
                cfg.keyframe_interval_sec,
                cfg.target_pid,
                cfg.target_window_id,
                cfg.target_display_id,
                cfg.crop_x,
                cfg.crop_y,
                cfg.crop_w,
                cfg.crop_h,
                cfg.shows_cursor,
                if has_audio { Some(on_audio_trampoline) } else { None },
                tiles.as_ptr().cast(),
                tiles.len() as u32,
            )
        };
        if handle.is_null() {
            anyhow::bail!("zterm_vt_start returned null handle");
        }
        Ok((
            Self {
                tiles: tiles.to_vec(),
                atlas_budget: Mutex::new(atlas_budget::AtlasBudget::new(cfg.bitrate_bps, cfg.fps)),
                handle,
                state,
                canvas_budget: budget,
                canvas: Mutex::new((cfg.width & !1, cfg.height & !1)),
                encoding_params: Mutex::new((
                    cfg.bitrate_bps,
                    cfg.fps,
                    cfg.keyframe_interval_sec,
                    cfg.shows_cursor,
                )),
            },
            slot,
        ))
    }

    pub fn dimensions(&self) -> (u32, u32) {
        *self.canvas.lock().unwrap()
    }

    pub fn wait_for_startup(&self, timeout_milliseconds: u32) -> anyhow::Result<()> {
        if !unsafe { zterm_vt_wait_for_startup(self.handle, timeout_milliseconds) } {
            anyhow::bail!("ScreenCaptureKit did not open the source before the startup deadline");
        }
        if let Some(message) = self.last_error() {
            anyhow::bail!(message);
        }
        Ok(())
    }

    fn update_atlas(&self, update: impl FnOnce(&mut atlas_budget::AtlasBudget) -> Option<(u32, bool)>) {
        if self.tiles.is_empty() { return; }
        let mut budget = self.atlas_budget.lock().unwrap();
        if let Some((window, weak)) = update(&mut budget) {
            if !self.set_atlas_focus(window, weak) {
                budget.invalidate();
                tracing::error!("native atlas focus update rejected");
            }
        }
    }

    pub fn set_atlas_primary(&self, window: u32, exclusive: bool) {
        self.update_atlas(|state| state.primary(window, exclusive));
    }

    pub fn update_encoding(&self, bitrate_bps: u32, fps: u32, keyframe_interval_sec: u32, shows_cursor: bool) {
        if let Ok(mut params) = self.encoding_params.lock() {
            *params = (bitrate_bps, fps, keyframe_interval_sec, shows_cursor);
        }
        unsafe {
            zterm_vt_update(self.handle, bitrate_bps, fps, keyframe_interval_sec, shows_cursor);
        }
        self.update_atlas(|state| state.rate(bitrate_bps, bitrate_bps, fps));
    }

    pub fn max_bitrate_bps(&self) -> u32 {
        self.encoding_params
            .lock()
            .map(|p| p.0)
            .unwrap_or(8_000_000)
    }

    pub fn max_fps(&self) -> u32 {
        self.encoding_params
            .lock()
            .map(|p| p.1)
            .unwrap_or(30)
    }

    pub fn apply_congestion_bitrate(&self, target_bitrate_bps: u32) {
        let (max_bps, fps, kf, shows_cursor) = self
            .encoding_params
            .lock()
            .map(|p| *p)
            .unwrap_or((8_000_000, 30, 6, true));
        let clamped = target_bitrate_bps.clamp(400_000, max_bps.max(400_000));
        unsafe {
            zterm_vt_update(self.handle, clamped, fps, kf, shows_cursor);
        }
        self.update_atlas(|state| state.rate(clamped, max_bps, fps));
    }

    pub fn apply_congestion_encoding(&self, target_bitrate_bps: u32, target_fps: u32) {
        let (max_bps, max_fps, kf, shows_cursor) = self
            .encoding_params
            .lock()
            .map(|p| *p)
            .unwrap_or((8_000_000, 30, 6, true));
        let clamped_bps = target_bitrate_bps.clamp(400_000, max_bps.max(400_000));
        let clamped_fps = target_fps.clamp(5, max_fps.max(5));
        unsafe {
            zterm_vt_update(self.handle, clamped_bps, clamped_fps, kf, shows_cursor);
        }
        self.update_atlas(|state| state.rate(clamped_bps, max_bps, clamped_fps));
    }

    pub fn force_keyframe(&self) {
        unsafe {
            zterm_vt_force_keyframe(self.handle);
        }
    }

    pub fn refresh_capture_region(&self) {
        unsafe {
            zterm_vt_refresh_capture(self.handle);
        }
    }

    pub fn switch_target(&self, target_pid: i32, target_window_id: u32) {
        self.state.last_keyframe.lock().unwrap().take();
        unsafe {
            zterm_vt_switch_target(self.handle, target_pid, target_window_id);
        }
    }

    pub fn set_source_rect(&self, x: f64, y: f64, w: f64, h: f64) {
        self.state.last_keyframe.lock().unwrap().take();
        let mut canvas = self.canvas.lock().unwrap();
        *canvas = fit_canvas(self.canvas_budget, w, h);
        unsafe {
            zterm_vt_set_source_rect(self.handle, x, y, w, h, canvas.0, canvas.1);
        }
    }

    pub fn replay_if_still(&self, sub: &Arc<LatestFrameSlot>, serial: u64) {
        self.state.replay_if_still(sub, serial);
    }

    pub fn subscribe(&self) -> Arc<LatestFrameSlot> {
        let sub = LatestFrameSlot::new();
        let mut subs = self.state.subscribers.lock().unwrap();
        if self.state.slot.while_open(|| ()).is_none() {
            sub.close();
            return sub;
        }
        subs.push(Arc::clone(&sub));
        drop(subs);
        self.force_keyframe();
        sub
    }

    pub fn unsubscribe(&self, sub: &Arc<LatestFrameSlot>) {
        sub.close();
        let mut subs = self.state.subscribers.lock().unwrap();
        subs.retain(|s| !Arc::ptr_eq(s, sub));
    }

    pub fn subscriber_count(&self) -> usize {
        self.state.subscribers.lock().unwrap().len()
    }

    pub fn last_error(&self) -> Option<String> {
        self.state.last_error.lock().unwrap().clone()
    }
}

impl Drop for CaptureVtSession {
    fn drop(&mut self) {
        self.state.slot.close();
        if !self.handle.is_null() {
            unsafe {
                zterm_vt_stop(self.handle);
            }
            self.handle = std::ptr::null_mut();
        }
    }
}

#[test]
fn static_replay_only_reaches_stalled_subscriber_and_never_replaces_fresh_idr() {
    let a = LatestFrameSlot::new();
    let b = LatestFrameSlot::new();
    let state = Box::new(CallbackState {
        slot: LatestFrameSlot::new(),
        subscribers: Arc::new(Mutex::new(vec![a.clone(), b.clone()])),
        last_keyframe: Mutex::new(None),
        last_error: Mutex::new(None),
        on_audio: None,
    });
    let ctx = (&*state as *const CallbackState) as *mut c_void;
    let frame = [1u8, 2, 3];
    let deliver = |pts| on_nalu_trampoline(ctx, frame.as_ptr(), frame.len(), pts, true, 64, 64);
    deliver(100);
    assert_eq!(a.take_blocking().unwrap().pts_us, 100);
    let serial = a.keyframe_serial();
    state.replay_if_still(&a, serial);
    assert_eq!(a.keyframe_serial(), serial + 1);
    assert_eq!(b.keyframe_serial(), serial);
    let next = a.keyframe_serial();
    deliver(200);
    state.replay_if_still(&a, next);
    assert_eq!(a.keyframe_serial(), next + 1);
    assert_eq!(a.take_blocking().unwrap().pts_us, 200);
}

#[test]
fn stopped_secondary_invalidates_cached_idr_and_late_frames() {
    let subscriber = LatestFrameSlot::new();
    let state = Box::new(CallbackState {
        slot: LatestFrameSlot::new(),
        subscribers: Arc::new(Mutex::new(vec![Arc::clone(&subscriber)])),
        last_keyframe: Mutex::new(None),
        last_error: Mutex::new(None),
        on_audio: None,
    });
    let ctx = (&*state as *const CallbackState) as *mut c_void;
    let frame = [1u8, 2, 3];
    let deliver = || on_nalu_trampoline(ctx, frame.as_ptr(), frame.len(), 100, true, 64, 64);
    deliver();
    assert!(subscriber.take_blocking().unwrap().is_keyframe);
    deliver();
    let error = std::ffi::CString::new("secondary stopped").unwrap();
    on_error_trampoline(ctx, error.as_ptr(), true);
    deliver();
    assert!(state.last_keyframe.lock().unwrap().is_none());
    assert!(subscriber.take_blocking().is_none());
    assert!(state.slot.while_open(|| panic!("replayed dead capture")).is_none());
}
}

#[cfg(target_os = "macos")]
pub use macos::CaptureVtSession;

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    #[test]
    fn transfer_canvas_uses_original_budget_across_repeated_rotations() {
        let budget = (1920, 1080);
        assert_eq!(fit_canvas(budget, 390., 844.), (498, 1080));
        assert_eq!(fit_canvas(budget, 1280., 800.), (1728, 1080));
        assert_eq!(fit_canvas(budget, 1920., 1080.), budget);
        assert_eq!(fit_canvas(budget, 0., 0.), budget);
    }

    #[test]
    fn mac_display_wake_policy_uses_declared_priority() {
        let facts = MacDisplayWakeDecisionFacts {
            needs_explicit_display: false,
            has_crop_stage: true,
            needs_window_only: false,
            display_present_and_awake: false,
            window_present: true,
            host_display_awake: false,
            attempt: 11,
            max_wake_attempts: 12,
        };
        assert_eq!(resolve_mac_display_wake_decision(facts),
            MacDisplayWakeApprovedAction::WakeAndRetryShareableContent);
        let mut rows = MAC_DISPLAY_CAPTURE_WAKE_DECISION_SPEC.to_vec();
        rows.swap(2, 3);
        assert_eq!(resolve_wake_with(&rows, facts),
            Ok(MacDisplayWakeApprovedAction::OpenHeadlessWindowFilter));
        assert_eq!(resolve_wake_with(&[], facts), Err("TABLE_NO_MATCH"));
    }

    #[test]
    fn mac_display_wake_policy_wakes_sleeping_display_and_preserves_explicit_display_identity() {
        assert_eq!(
            resolve_mac_display_wake_decision(MacDisplayWakeDecisionFacts {
                needs_explicit_display: true,
                has_crop_stage: false,
                needs_window_only: false,
                display_present_and_awake: true,
                window_present: false,
                host_display_awake: true,
                attempt: 0,
                max_wake_attempts: 12,
            }),
            MacDisplayWakeApprovedAction::OpenDisplayFilter
        );
        assert_eq!(
            resolve_mac_display_wake_decision(MacDisplayWakeDecisionFacts {
                needs_explicit_display: true,
                has_crop_stage: false,
                needs_window_only: false,
                display_present_and_awake: false,
                window_present: true,
                host_display_awake: false,
                attempt: 3,
                max_wake_attempts: 12,
            }),
            MacDisplayWakeApprovedAction::WakeAndRetryShareableContent
        );
        // Explicit display must reject (never substitute another display/window) if absent after wake budget
        assert_eq!(
            resolve_mac_display_wake_decision(MacDisplayWakeDecisionFacts {
                needs_explicit_display: true,
                has_crop_stage: false,
                needs_window_only: false,
                display_present_and_awake: false,
                window_present: true,
                host_display_awake: false,
                attempt: 12,
                max_wake_attempts: 12,
            }),
            MacDisplayWakeApprovedAction::RejectUnavailableSource
        );
        // Cropped app-window stream falls back to headless window filter only when no physical display exists after wake budget
        assert_eq!(
            resolve_mac_display_wake_decision(MacDisplayWakeDecisionFacts {
                needs_explicit_display: false,
                has_crop_stage: true,
                needs_window_only: false,
                display_present_and_awake: false,
                window_present: true,
                host_display_awake: false,
                attempt: 12,
                max_wake_attempts: 12,
            }),
            MacDisplayWakeApprovedAction::OpenHeadlessWindowFilter
        );
        assert_eq!(
            resolve_mac_display_wake_decision(MacDisplayWakeDecisionFacts {
                needs_explicit_display: false,
                has_crop_stage: false,
                needs_window_only: true,
                display_present_and_awake: false,
                window_present: true,
                host_display_awake: true,
                attempt: 0,
                max_wake_attempts: 12,
            }),
            MacDisplayWakeApprovedAction::OpenWindowFilter
        );
    }

    #[test]
    fn remote_activity_wake_cooldown_throttles_bursts() {
        let atom = AtomicU64::new(0);
        assert!(should_emit_throttled_wake(&atom, 10_000, 2000));
        assert!(!should_emit_throttled_wake(&atom, 10_500, 2000));
        assert!(!should_emit_throttled_wake(&atom, 11_999, 2000));
        assert!(should_emit_throttled_wake(&atom, 12_000, 2000));
    }

    #[test]
    fn latest_frame_slot_preserves_idr_and_p_frame_order_without_dropping_idr() {
        let slot = LatestFrameSlot::new();
        slot.push(EncodedFrame {
            data: Bytes::from_static(b"idr"),
            pts_us: 1,
            is_keyframe: true,
            width: 100,
            height: 100,
        });
        slot.push(EncodedFrame {
            data: Bytes::from_static(b"p1"),
            pts_us: 2,
            is_keyframe: false,
            width: 100,
            height: 100,
        });
        assert_eq!(slot.dropped_count(), 0);
        let first = slot.take_blocking().unwrap();
        assert_eq!(first.pts_us, 1);
        assert!(first.is_keyframe);
        let second = slot.take_blocking().unwrap();
        assert_eq!(second.pts_us, 2);
        assert!(!second.is_keyframe);
    }

    #[test]
    #[ignore = "requires interactive macOS Screen Recording permission"]
    fn captures_and_encodes_4k_h264_hardware() {
        let (session, slot) = CaptureVtSession::start(CaptureConfig {
            codec: VideoCodec::H264,
            width: 3840,
            height: 2160,
            fps: 30,
            bitrate_bps: 16_000_000,
            keyframe_interval_sec: 4,
            target_pid: 0,
            target_window_id: 0,
            target_display_id: 0,
            crop_x: 0.0,
            crop_y: 0.0,
            crop_w: 0.0,
            crop_h: 0.0,
            shows_cursor: false,
            on_audio: None,
        })
        .unwrap();

        let deadline = Instant::now() + Duration::from_secs(3);
        let mut frames = 0usize;
        let mut keyframes = 0usize;
        let mut total_bytes = 0usize;
        while Instant::now() < deadline && frames < 30 {
            if let Some(f) = slot.take_blocking() {
                frames += 1;
                if f.is_keyframe {
                    keyframes += 1;
                }
                total_bytes += f.data.len();
                assert!(f.data.starts_with(&[0, 0, 0, 1]));
                if frames == 5 {
                    session.update_encoding(8_000_000, 60, 2, true);
                }
            }
        }
        assert!(frames > 0, "expected encoded frames, err={:?}", session.last_error());
        assert!(keyframes >= 1);
        println!("4K H264 VT encoded {frames} frames ({keyframes} keyframes), avg {} KB/frame", total_bytes / frames / 1024);
    }

    fn extract_swift_func_body<'a>(source: &'a str, signature_prefix: &str) -> &'a str {
        let start = source
            .find(signature_prefix)
            .unwrap_or_else(|| panic!("missing Swift function `{signature_prefix}`"));
        let rest = &source[start..];
        let open = rest
            .find('{')
            .unwrap_or_else(|| panic!("missing opening brace for `{signature_prefix}`"));
        let bytes = rest.as_bytes();
        let mut depth = 0i32;
        let mut end = rest.len();
        for (idx, &b) in bytes.iter().enumerate().skip(open) {
            if b == b'{' {
                depth += 1;
            } else if b == b'}' {
                depth -= 1;
                if depth == 0 {
                    end = idx + 1;
                    break;
                }
            }
        }
        &rest[open..end]
    }

    fn assert_no_vt_calls_while_holding_lock(func_name: &str, body: &str) -> Result<(), String> {
        let forbidden = [
            "applyEncoderProperties(",
            "VTSessionSetProperty(",
            "VTCompressionSessionEncodeFrame(",
            "VTCompressionSessionCompleteFrames(",
            "VTCompressionSessionInvalidate(",
        ];
        let mut held = false;
        for (line_no, raw_line) in body.lines().enumerate() {
            let line = raw_line.split("//").next().unwrap_or("").trim();
            if line.is_empty() {
                continue;
            }
            if line.contains("lock.lock()") {
                held = true;
                continue;
            }
            if line.contains("lock.unlock()") {
                held = false;
                continue;
            }
            if held {
                for call in forbidden {
                    if line.contains(call) {
                        return Err(format!(
                            "{func_name} line {}: forbidden VideoToolbox call `{call}` while holding NSLock (`{line}`)",
                            line_no + 1
                        ));
                    }
                }
            }
        }
        Ok(())
    }

    #[test]
    fn gate_capture_vt_never_calls_videotoolbox_under_nslock() {
        // Negative self-test: proves the gate catches the 2026-12-03 AB-BA deadlock pattern.
        let buggy_update = r#"{
            lock.lock()
            if let vt = self.session {
                applyEncoderProperties(vt)
            }
            lock.unlock()
        }"#;
        assert!(
            assert_no_vt_calls_while_holding_lock("buggy_update", buggy_update).is_err(),
            "gate must reject VideoToolbox property updates while holding NSLock"
        );

        let swift = include_str!("../native/capture_vt.swift");

        let update_body = extract_swift_func_body(swift, "func update(");
        assert_no_vt_calls_while_holding_lock("update", update_body)
            .expect("capture_vt.swift update() must never call VideoToolbox under self.lock");
        assert!(
            update_body.contains("sampleQueue.async"),
            "capture_vt.swift update() must serialize applyEncoderProperties onto sampleQueue"
        );

        let stop_body = extract_swift_func_body(swift, "func stop()");
        assert_no_vt_calls_while_holding_lock("stop", stop_body)
            .expect("capture_vt.swift stop() must unlock self.lock before completing/invalidating VT");

        let sample_body = extract_swift_func_body(swift, "func stream(_ stream: SCStream, didOutputSampleBuffer");
        assert_no_vt_calls_while_holding_lock("didOutputSampleBuffer", sample_body)
            .expect("capture_vt.swift didOutputSampleBuffer must unlock self.lock before VTCompressionSessionEncodeFrame");
    }
}
