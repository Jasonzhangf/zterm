pub mod virtual_display;
#[cfg(any(target_os = "windows", test))]
mod windows_identity;
#[cfg(any(target_os = "linux", test))]
mod linux_capture_plan;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub mod windows_capture_policy;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
mod windows_capture_chips;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
mod windows_wgc_nv12;
#[cfg(target_os = "macos")]
mod atlas_budget;
pub mod capture_policy_chips;
pub use virtual_display::{VirtualDisplay, VirtualDisplayBounds};

use bytes::{Bytes, BytesMut};
use pipeline_runtime::ontology::CompositeChip;
use std::collections::VecDeque;
#[cfg(target_os = "macos")]
use std::ffi::{c_void, CStr};
#[cfg(target_os = "macos")]
use std::os::raw::c_char;
use std::sync::atomic::{AtomicU32, AtomicU64, AtomicUsize, Ordering};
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
    pub game_mode: bool,
    pub audio_enabled: bool,
    pub is_lan_direct: bool,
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
            keyframe_interval_sec: 20,
            target_pid: 0,
            target_window_id: 0,
            target_display_id: 0,
            crop_x: 0.0,
            crop_y: 0.0,
            crop_w: 0.0,
            crop_h: 0.0,
            shows_cursor: false,
            game_mode: false,
            audio_enabled: false,
            is_lan_direct: true,
            on_audio: None,
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct VtRateControlRuleRow {
    pub is_lan_direct: bool,
    pub min_bitrate_bps: u32,
    pub max_bitrate_bps: Option<u32>,
    pub game_mode: Option<bool>,
    pub burst_multiplier_pct: u32,
    pub max_qp: u32,
    pub max_burst_bytes: u32,
    pub op: &'static str,
}

// Explicit LAN vs Non-LAN rate-control table (0.25s VideoToolbox DataRateLimits window):
// - LAN (`is_lan_direct: true`): crisp low QP (28..38) and generous 250ms burst headroom.
// - Non-LAN (`is_lan_direct: false`): strict 250ms anti-spike window + max_qp=51 so VideoToolbox
//   never accumulates a 1.0s bit reservoir and dumps 160-208KB single frames onto WAN/Relay links.
// @table:decisions object=VideoToolboxRateControlPolicy module=zterm-capture-vt
pub const VT_RATE_CONTROL_RULES: &[VtRateControlRuleRow] = &[
    // --- LAN Direct ---
    VtRateControlRuleRow { is_lan_direct: true, min_bitrate_bps: 30_000_000, max_bitrate_bps: None, game_mode: Some(true), burst_multiplier_pct: 160, max_qp: 28, max_burst_bytes: 4_000_000, op: "vt_rate_lan_ultra_game" },
    VtRateControlRuleRow { is_lan_direct: true, min_bitrate_bps: 30_000_000, max_bitrate_bps: None, game_mode: Some(false), burst_multiplier_pct: 150, max_qp: 28, max_burst_bytes: 4_000_000, op: "vt_rate_lan_ultra_standard" },
    VtRateControlRuleRow { is_lan_direct: true, min_bitrate_bps: 15_000_000, max_bitrate_bps: Some(30_000_000), game_mode: Some(true), burst_multiplier_pct: 155, max_qp: 32, max_burst_bytes: 2_000_000, op: "vt_rate_lan_high_game" },
    VtRateControlRuleRow { is_lan_direct: true, min_bitrate_bps: 15_000_000, max_bitrate_bps: Some(30_000_000), game_mode: Some(false), burst_multiplier_pct: 145, max_qp: 32, max_burst_bytes: 2_000_000, op: "vt_rate_lan_high_standard" },
    VtRateControlRuleRow { is_lan_direct: true, min_bitrate_bps: 8_000_000, max_bitrate_bps: Some(15_000_000), game_mode: Some(true), burst_multiplier_pct: 150, max_qp: 34, max_burst_bytes: 1_000_000, op: "vt_rate_lan_mid_high_game" },
    VtRateControlRuleRow { is_lan_direct: true, min_bitrate_bps: 8_000_000, max_bitrate_bps: Some(15_000_000), game_mode: Some(false), burst_multiplier_pct: 140, max_qp: 34, max_burst_bytes: 1_000_000, op: "vt_rate_lan_mid_high_standard" },
    VtRateControlRuleRow { is_lan_direct: true, min_bitrate_bps: 3_500_000, max_bitrate_bps: Some(8_000_000), game_mode: Some(true), burst_multiplier_pct: 145, max_qp: 36, max_burst_bytes: 550_000, op: "vt_rate_lan_mid_game" },
    VtRateControlRuleRow { is_lan_direct: true, min_bitrate_bps: 3_500_000, max_bitrate_bps: Some(8_000_000), game_mode: Some(false), burst_multiplier_pct: 135, max_qp: 36, max_burst_bytes: 550_000, op: "vt_rate_lan_mid_standard" },
    VtRateControlRuleRow { is_lan_direct: true, min_bitrate_bps: 0, max_bitrate_bps: Some(3_500_000), game_mode: None, burst_multiplier_pct: 135, max_qp: 38, max_burst_bytes: 200_000, op: "vt_rate_lan_low" },
    // --- Non-LAN (WAN / Tailscale / Relay) ---
    // 0.25s DataRateLimits window + max_qp=51 prevents reservoir frame spikes on WAN/Relay links.
    VtRateControlRuleRow { is_lan_direct: false, min_bitrate_bps: 15_000_000, max_bitrate_bps: None, game_mode: Some(true), burst_multiplier_pct: 115, max_qp: 51, max_burst_bytes: 2_500_000, op: "vt_rate_wan_high_game" },
    VtRateControlRuleRow { is_lan_direct: false, min_bitrate_bps: 15_000_000, max_bitrate_bps: None, game_mode: Some(false), burst_multiplier_pct: 110, max_qp: 51, max_burst_bytes: 2_500_000, op: "vt_rate_wan_high_standard" },
    VtRateControlRuleRow { is_lan_direct: false, min_bitrate_bps: 8_000_000, max_bitrate_bps: Some(15_000_000), game_mode: Some(true), burst_multiplier_pct: 115, max_qp: 51, max_burst_bytes: 520_000, op: "vt_rate_wan_mid_high_game" },
    VtRateControlRuleRow { is_lan_direct: false, min_bitrate_bps: 8_000_000, max_bitrate_bps: Some(15_000_000), game_mode: Some(false), burst_multiplier_pct: 110, max_qp: 51, max_burst_bytes: 520_000, op: "vt_rate_wan_mid_high_standard" },
    VtRateControlRuleRow { is_lan_direct: false, min_bitrate_bps: 3_500_000, max_bitrate_bps: Some(8_000_000), game_mode: Some(true), burst_multiplier_pct: 115, max_qp: 51, max_burst_bytes: 260_000, op: "vt_rate_wan_mid_game" },
    VtRateControlRuleRow { is_lan_direct: false, min_bitrate_bps: 3_500_000, max_bitrate_bps: Some(8_000_000), game_mode: Some(false), burst_multiplier_pct: 110, max_qp: 51, max_burst_bytes: 260_000, op: "vt_rate_wan_mid_standard" },
    VtRateControlRuleRow { is_lan_direct: false, min_bitrate_bps: 1_500_000, max_bitrate_bps: Some(3_500_000), game_mode: None, burst_multiplier_pct: 110, max_qp: 51, max_burst_bytes: 120_000, op: "vt_rate_wan_low" },
    VtRateControlRuleRow { is_lan_direct: false, min_bitrate_bps: 0, max_bitrate_bps: Some(1_500_000), game_mode: None, burst_multiplier_pct: 110, max_qp: 51, max_burst_bytes: 55_000, op: "vt_rate_wan_floor" },
];

pub fn resolve_vt_rate_control_plan(
    bitrate_bps: u32,
    is_atlas: bool,
    game_mode: bool,
    is_lan_direct: bool,
) -> (u32, u32) {
    let cold = capture_policy_chips::active_vt_rate_control_cold_policy();
    let plan = capture_policy_chips::vt_rate_control_chips()
        .run(
            &cold,
            capture_policy_chips::VtRateControlHotInput {
                bitrate_bps,
                is_atlas,
                game_mode,
                is_lan_direct,
            },
        )
        .expect("VT_RATE_CONTROL_RULES must cover all bitrate_bps, game_mode, and is_lan_direct combinations");
    (plan.burst_bytes, plan.max_qp)
}

#[no_mangle]
pub extern "C" fn zterm_vt_window_ms(is_lan_direct: bool) -> u32 {
    zterm_network::active_network_policy()
        .profile
        .vt_rate
        .window_ms(is_lan_direct)
}

#[no_mangle]
pub extern "C" fn zterm_vt_compact_idr_plan(
    requested_bps: u32,
    out_avg_bps: *mut u32,
    out_window_bytes: *mut u32,
    out_window_ms: *mut u32,
    out_max_qp: *mut u32,
) {
    let plan = zterm_network::active_network_policy()
        .profile
        .vt_rate
        .compute_compact_idr_plan(requested_bps);
    if !out_avg_bps.is_null() {
        unsafe { *out_avg_bps = plan.avg_bps };
    }
    if !out_window_bytes.is_null() {
        unsafe { *out_window_bytes = plan.window_bytes };
    }
    if !out_window_ms.is_null() {
        unsafe { *out_window_ms = plan.window_ms };
    }
    if !out_max_qp.is_null() {
        unsafe { *out_max_qp = plan.max_qp };
    }
}

#[no_mangle]
pub extern "C" fn zterm_vt_rate_control_plan(
    bitrate_bps: u32,
    is_atlas: bool,
    game_mode: bool,
    is_lan_direct: bool,
    out_burst_bytes: *mut u32,
    out_max_qp: *mut u32,
) {
    let (burst_bytes, max_qp) =
        resolve_vt_rate_control_plan(bitrate_bps, is_atlas, game_mode, is_lan_direct);
    if !out_burst_bytes.is_null() {
        unsafe { *out_burst_bytes = burst_bytes };
    }
    if !out_max_qp.is_null() {
        unsafe { *out_max_qp = max_qp };
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VtFpsCompensationAction {
    PassThrough,
}

#[derive(Debug, Clone, Copy)]
pub struct VtFpsCompensationRule {
    pub valid_fps: bool,
    pub target_below_ceiling: Option<bool>,
    pub action: VtFpsCompensationAction,
}

// (valid_fps, target_below_ceiling) -> VTCompressionSessionEncodeFrame already receives real PTS/duration,
// so AverageBitRate must NEVER be inflated above the QoS bitrate budget.
// @table:decisions object=VideoToolboxRateControlPolicy module=zterm-capture-vt
pub const VT_FPS_COMPENSATION_RULES: &[VtFpsCompensationRule] = &[
    VtFpsCompensationRule {
        valid_fps: false,
        target_below_ceiling: None,
        action: VtFpsCompensationAction::PassThrough,
    },
    VtFpsCompensationRule {
        valid_fps: true,
        target_below_ceiling: Some(false),
        action: VtFpsCompensationAction::PassThrough,
    },
    VtFpsCompensationRule {
        valid_fps: true,
        target_below_ceiling: Some(true),
        action: VtFpsCompensationAction::PassThrough,
    },
];

/// Resolves VideoToolbox `AverageBitRate` without inflating it above the QoS target budget,
/// because `VTCompressionSessionEncodeFrame` already supplies exact presentation timestamps and durations.
pub fn resolve_vt_effective_average_bitrate_bps(
    bitrate_bps: u32,
    target_fps: u32,
    ceiling_fps: u32,
) -> u32 {
    let valid_fps = target_fps > 0 && ceiling_fps > 0;
    let target_below_ceiling = target_fps < ceiling_fps;
    let action = appsdk_table_engine::decide(
        VT_FPS_COMPENSATION_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.valid_fps == valid_fps
                && row.target_below_ceiling.is_none_or(|v| v == target_below_ceiling)
        },
        |row| Ok(row.action),
    )
    .expect("complete disjoint VT_FPS_COMPENSATION_RULES")[0];
    match action {
        VtFpsCompensationAction::PassThrough => bitrate_bps,
    }
}

#[no_mangle]
pub extern "C" fn zterm_vt_effective_average_bitrate_bps(
    bitrate_bps: u32,
    target_fps: u32,
    ceiling_fps: u32,
) -> u32 {
    resolve_vt_effective_average_bitrate_bps(bitrate_bps, target_fps, ceiling_fps)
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
    capture_policy_chips::mac_display_wake_chips()
        .run(&capture_policy_chips::DEFAULT_MAC_DISPLAY_WAKE_COLD_POLICY, facts)
        .expect("wake policy ends with an unconditional rejection")
}

#[cfg(test)]
fn resolve_wake_with(
    rules: &'static [MacDisplayWakeDecisionSpecRow],
    facts: MacDisplayWakeDecisionFacts,
) -> Result<MacDisplayWakeApprovedAction, String> {
    capture_policy_chips::mac_display_wake_chips().run(
        &capture_policy_chips::MacDisplayWakeColdPolicy {
            rules,
            default_max_wake_attempts: 12,
        },
        facts,
    )
}

#[derive(Debug, Clone, Copy)]
pub struct MacWindowCaptureFilterDecisionSpecRow {
    pub when: fn(&MacWindowCaptureFilterFacts) -> bool,
    pub op: MacWindowCaptureFilterMode,
}

// @table:decisions object=MacWindowCaptureFilterPolicy module=zterm-capture-vt
pub const MAC_WINDOW_CAPTURE_FILTER_DECISION_SPEC: &[MacWindowCaptureFilterDecisionSpecRow] = &[
    MacWindowCaptureFilterDecisionSpecRow {
        when: |f| {
            f.window_on_screen
                && f.display_available
                && f.window_within_display
                && f.display_awake
        },
        op: MacWindowCaptureFilterMode::DisplayIncludingWindow,
    },
    MacWindowCaptureFilterDecisionSpecRow {
        when: |_| true,
        op: MacWindowCaptureFilterMode::DesktopIndependentWindow,
    },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MacWindowCaptureFilterFacts {
    pub window_on_screen: bool,
    pub display_available: bool,
    pub window_within_display: bool,
    pub display_awake: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum MacWindowCaptureFilterMode {
    DisplayIncludingWindow = 1,
    DesktopIndependentWindow = 2,
}

/// Resolves whether macOS window capture uses display-including isolation (avoiding
/// desktopIndependentWindow vibrancy flicker) or desktopIndependentWindow fallback.
#[no_mangle]
pub extern "C" fn zterm_window_capture_filter_mode(
    window_on_screen: bool,
    display_available: bool,
    window_within_display: bool,
    display_awake: bool,
) -> MacWindowCaptureFilterMode {
    resolve_mac_window_capture_filter(MacWindowCaptureFilterFacts {
        window_on_screen,
        display_available,
        window_within_display,
        display_awake,
    })
}

pub fn resolve_mac_window_capture_filter(
    facts: MacWindowCaptureFilterFacts,
) -> MacWindowCaptureFilterMode {
    capture_policy_chips::mac_window_filter_chips()
        .run(&capture_policy_chips::DEFAULT_MAC_WINDOW_FILTER_COLD_POLICY, facts)
        .expect("window filter policy ends with an unconditional fallback")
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

pub fn list_attached_display_bounds() -> Vec<VirtualDisplayBounds> {
    #[cfg(target_os = "windows")]
    {
        windows::list_attached_display_bounds()
    }
    #[cfg(not(target_os = "windows"))]
    {
        capture_display_bounds(0)
            .map(|(x, y, width, height)| vec![VirtualDisplayBounds { x, y, width, height }])
            .unwrap_or_default()
    }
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
    request_keyframe: bool,
}

/// Reference-integrity encoded video queue:
/// - NEVER drops or overwrites an IDR keyframe with a P-frame.
/// - Preserves strict FIFO P-frame order across normal bursts.
/// - On genuine backpressure overflow, drops stale P-frames, gates further P-frames
///   until a fresh IDR arrives, and wakes the pump even if the queue is empty.
pub struct LatestFrameSlot {
    inner: Mutex<FrameQueueState>,
    cv: Condvar,
    dropped_frames: AtomicU64,
    closed: Mutex<bool>,
}

impl LatestFrameSlot {
    // Floor-locked >= 16-frame buffer (~533ms @ 30fps) sourced from zterm-network policy.
    const MAX_QUEUED_FRAMES: usize = 16;

    pub fn effective_max_queued_frames() -> usize {
        zterm_network::active_network_policy()
            .profile
            .queue
            .max_queued_frames
            .max(Self::MAX_QUEUED_FRAMES)
    }

    pub fn new() -> Arc<Self> {
        let cap = Self::effective_max_queued_frames();
        Arc::new(Self {
            inner: Mutex::new(FrameQueueState {
                queue: VecDeque::with_capacity(cap),
                awaiting_keyframe: false,
                request_keyframe: false,
            }),
            cv: Condvar::new(),
            dropped_frames: AtomicU64::new(0),
            closed: Mutex::new(false),
        })
    }

    pub fn push(&self, frame: EncodedFrame) {
        let mut guard = self.inner.lock().unwrap();
        if *self.closed.lock().unwrap() { return; }
        if frame.is_keyframe {
            // A fresh IDR is self-contained: supersede any stale queued frames cleanly
            // without breaking the H.264/HEVC reference chain.
            if !guard.queue.is_empty() {
                self.dropped_frames
                    .fetch_add(guard.queue.len() as u64, Ordering::Relaxed);
                guard.queue.clear();
            }
            guard.awaiting_keyframe = false;
            guard.request_keyframe = false;
            guard.queue.push_back(frame);
            self.cv.notify_one();
            return;
        }

        if guard.awaiting_keyframe {
            // Never emit orphaned P-frames after a drop; wait for the requested IDR.
            self.dropped_frames.fetch_add(1, Ordering::Relaxed);
            return;
        }

        if guard.queue.len() < Self::effective_max_queued_frames() {
            guard.queue.push_back(frame);
            self.cv.notify_one();
            return;
        }

        // Queue overflow on a P-frame: NEVER evict a queued IDR keyframe!
        // Keep any queued IDR at the front, drop trailing P-frames, gate further
        // P-frames until a fresh IDR arrives, and request an immediate IDR.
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
        guard.request_keyframe = true;
        self.cv.notify_one();
    }

    pub fn take_blocking(&self, mut request_keyframe: impl FnMut()) -> Option<EncodedFrame> {
        let mut guard = self.inner.lock().unwrap();
        loop {
            if let Some(frame) = guard.queue.pop_front() {
                return Some(frame);
            }
            if *self.closed.lock().unwrap() {
                return None;
            }
            // An overflow can leave no frame to dequeue. Consume the wakeup
            // exactly once and release the mutex before calling the encoder.
            if std::mem::take(&mut guard.request_keyframe) {
                drop(guard);
                request_keyframe();
                guard = self.inner.lock().unwrap();
                continue;
            }
            guard = self.cv.wait(guard).unwrap();
        }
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

    pub fn has_pending_keyframe(&self) -> bool {
        self.inner
            .lock()
            .map(|guard| guard.queue.iter().any(|frame| frame.is_keyframe))
            .unwrap_or(false)
    }

    /// Drops any pre-connect/stale queued frames (such as an oversized pre-connect IDR)
    /// and gates P-frames until the next fresh keyframe arrives.
    pub fn clear_and_await_keyframe(&self) {
        let mut guard = self.inner.lock().unwrap();
        guard.queue.clear();
        guard.awaiting_keyframe = true;
        guard.request_keyframe = false;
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
    fn pump_requests_recovery_even_when_overflow_emptied_the_queue() {
        let slot = LatestFrameSlot::new();
        for pts in 0..=LatestFrameSlot::MAX_QUEUED_FRAMES {
            slot.push(mk_frame(pts as i64, false));
        }
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        let consumer = Arc::clone(&slot);
        let reader = std::thread::spawn(move || {
            consumer.take_blocking(|| tx.try_send(()).unwrap())
        });
        let requested = rx.recv_timeout(std::time::Duration::from_secs(1));
        slot.push(mk_frame(101, false));
        slot.push(mk_frame(102, true));
        slot.close();
        let frame = reader.join().unwrap().unwrap();
        assert!(requested.is_ok(), "pump waited for the very IDR it must request");
        assert!(frame.is_keyframe);
        assert_eq!(frame.pts_us, 102);
    }

    #[test]
    fn p_frames_never_overwrite_queued_idr_keyframe() {
        let slot = LatestFrameSlot::new();
        slot.push(mk_frame(1, true));
        for i in 2..=(LatestFrameSlot::MAX_QUEUED_FRAMES as i64 + 4) {
            slot.push(mk_frame(i, false));
        }
        // First frame out MUST still be the IDR keyframe, never overwritten by P-frames!
        let first = slot.take_blocking(|| panic!("deliver retained keyframe first")).unwrap();
        assert!(first.is_keyframe);
        assert_eq!(first.pts_us, 1);
        let next = slot.take_blocking(|| slot.push(mk_frame(100, true))).unwrap();
        assert_eq!(next.pts_us, 100);
    }

    #[test]
    fn clear_and_await_keyframe_drops_stale_idr_and_waits_for_fresh_keyframe() {
        let slot = LatestFrameSlot::new();
        slot.push(mk_frame(1, true));
        slot.push(mk_frame(2, false));
        assert!(slot.has_pending_keyframe());
        slot.clear_and_await_keyframe();
        assert!(!slot.has_pending_keyframe());
        slot.push(mk_frame(3, false));
        assert!(!slot.has_pending_keyframe());
        slot.push(mk_frame(4, true));
        assert!(slot.has_pending_keyframe());
        let first = slot.take_blocking(|| panic!("should receive fresh keyframe")).unwrap();
        assert!(first.is_keyframe);
        assert_eq!(first.pts_us, 4);
    }

    #[test]
    fn overflow_gates_orphaned_p_frames_until_fresh_idr_arrives() {
        let slot = LatestFrameSlot::new();
        let overflow_count = LatestFrameSlot::MAX_QUEUED_FRAMES as i64 + 1;
        for i in 1..=overflow_count {
            slot.push(mk_frame(i, false));
        }
        assert!(slot.inner.lock().unwrap().request_keyframe);
        // Subsequent orphaned P-frame must be rejected.
        slot.push(mk_frame(overflow_count + 1, false));
        // Fresh IDR clears gate and is delivered immediately.
        slot.push(mk_frame(overflow_count + 2, true));
        let frame = slot.take_blocking(|| panic!("fresh IDR already arrived")).unwrap();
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
pub use linux::{ensure_live_x11_display, try_reclaim_stale_x11_slot, CaptureVtSession};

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

use capture_policy_chips::{AtlasQualityColdPolicy, AtlasQualityHotInput, AtlasQualityRule, ATLAS_QUALITY_RULES as ATLAS_QUALITY};

fn atlas_quality(rules: &'static [AtlasQualityRule], tiles: &[[u32; 6]], window: u32, weak: bool)
    -> Result<Vec<[u32; 2]>, String>
{
    appsdk_table_engine::find_rule(tiles, |tile| tile[1] == window)
        .map_err(str::to_string)?
        .ok_or_else(|| "atlas_focus_not_found".to_string())?;
    let cold = AtlasQualityColdPolicy { rules };
    let circuit = capture_policy_chips::atlas_quality_chips();
    tiles
        .iter()
        .map(|tile| {
            circuit
                .run(
                    &cold,
                    AtlasQualityHotInput {
                        tile_window_id: tile[1],
                        focus_window_id: window,
                        weak_network: weak,
                    },
                )
                .map(|plan| [plan.fps_ceiling, plan.preview_divisor])
        })
        .collect()
}

#[test]
fn atlas_quality_preserves_source_geometry_and_follows_focus() {
    let tiles = [[9, 11, 0, 0, 801, 1199], [9, 12, 802, 0, 1280, 720]];
    let full = [u32::MAX, 1];
    let lan_bg = [15, 1];
    let wan_bg = [2, 1];
    assert_eq!(atlas_quality(ATLAS_QUALITY, &tiles, 11, false).unwrap(), vec![full, lan_bg]);
    assert_eq!(atlas_quality(ATLAS_QUALITY, &tiles, 11, true).unwrap(), vec![full, wan_bg]);
    assert_eq!(atlas_quality(ATLAS_QUALITY, &tiles, 12, true).unwrap(), vec![wan_bg, full]);
    assert_eq!(atlas_quality(ATLAS_QUALITY, &tiles, 12, false).unwrap(), vec![lan_bg, full]);
    assert!(atlas_quality(ATLAS_QUALITY, &tiles, 99, true).is_err());
    assert!(atlas_quality(ATLAS_QUALITY, &[], 11, false).is_err());
    const DUP_RULES: &[AtlasQualityRule] = &[
        (false, true, [u32::MAX, 1]),
        (false, true, [u32::MAX, 1]),
    ];
    assert_eq!(atlas_quality(DUP_RULES, &tiles, 11, false).unwrap_err(), "TABLE_RULE_AMBIGUOUS");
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
        audio_enabled: bool,
        atlas: *const u32,
        tile_count: u32,
        is_lan_direct: bool,
    ) -> *mut c_void;

    fn zterm_vt_update(
        handle: *mut c_void,
        bitrate_bps: u32,
        fps: u32,
        keyframe_interval_sec: u32,
        shows_cursor: bool,
    );

    fn zterm_vt_update_sampling_scale(handle: *mut c_void, scale_pct: u32);
    fn zterm_vt_set_game_mode(handle: *mut c_void, game_mode: bool);
    fn zterm_vt_set_lan_direct(handle: *mut c_void, is_lan_direct: bool);

    fn zterm_vt_set_audio_capture_enabled(handle: *mut c_void, enabled: bool);

    fn zterm_vt_force_keyframe(handle: *mut c_void);
    fn zterm_vt_request_recovery_keyframe(handle: *mut c_void, recovery_bitrate_bps: u32);
    fn zterm_vt_set_atlas_focus(
        handle: *mut c_void, window: u32, quality: *const u32, count: u32,
    ) -> bool;
    fn zterm_vt_update_atlas_tiles(
        handle: *mut c_void, atlas: *const u32, tile_count: u32,
    ) -> bool;
    fn zterm_vt_set_source_rect(
        handle: *mut c_void, x: f64, y: f64, w: f64, h: f64, width: u32, height: u32,
    );
    fn zterm_vt_refresh_capture(handle: *mut c_void);
    fn zterm_vt_switch_target(handle: *mut c_void, target_pid: i32, target_window_id: u32);
    fn zterm_vt_switch_display(handle: *mut c_void, target_display_id: u32, width: u32, height: u32);
    fn zterm_vt_wait_for_startup(handle: *mut c_void, timeout_milliseconds: u32) -> bool;
    fn zterm_vt_stop(handle: *mut c_void);
    fn zterm_vt_run_macos_main_loop();
    fn zterm_vt_stop_macos_main_loop();
    fn zterm_vt_set_privacy_screen_active(active: bool);
    fn zterm_vt_set_local_audio_muted(muted: bool);
}

pub fn run_macos_main_loop() {
    unsafe { zterm_vt_run_macos_main_loop() }
}

pub fn stop_macos_main_loop() {
    unsafe { zterm_vt_stop_macos_main_loop() }
}

pub fn set_privacy_screen_active(active: bool) {
    unsafe { zterm_vt_set_privacy_screen_active(active) }
}

pub fn set_local_audio_muted(muted: bool) {
    unsafe { zterm_vt_set_local_audio_muted(muted) }
}

const ENCODER_WEDGE_TIMEOUT_MS: u64 = 5_000;

fn unix_now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(1)
        .max(1)
}

fn is_pending_keyframe_wedged(pending_since_ms: u64, now_ms: u64) -> bool {
    pending_since_ms > 0 && now_ms.saturating_sub(pending_since_ms) >= ENCODER_WEDGE_TIMEOUT_MS
}

struct CallbackState {
    slot: Arc<LatestFrameSlot>,
    subscribers: Arc<Mutex<Vec<Arc<LatestFrameSlot>>>>,
    last_keyframe: Mutex<Option<EncodedFrame>>,
    last_error: Mutex<Option<String>>,
    on_audio: Option<AudioPcmCallback>,
    last_encoded_frame_ms: AtomicU64,
    pending_keyframe_since_ms: AtomicU64,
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

fn publish_encoded_frame(state: &CallbackState, frame: EncodedFrame) {
    let is_keyframe = frame.is_keyframe;
    let mut cached = state.last_keyframe.lock().unwrap();
    if state.slot.while_open(|| ()).is_none() {
        return;
    }
    state.last_encoded_frame_ms.store(unix_now_ms(), Ordering::Release);
    state.pending_keyframe_since_ms.store(0, Ordering::Release);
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

#[no_mangle]
pub extern "C" fn zterm_vt_frame_buf_alloc(capacity: usize, out_ptr: *mut *mut u8) -> *mut c_void {
    if capacity == 0 || out_ptr.is_null() {
        return std::ptr::null_mut();
    }
    let mut buf = Box::new(BytesMut::with_capacity(capacity));
    let ptr = buf.as_mut_ptr();
    unsafe {
        *out_ptr = ptr;
    }
    Box::into_raw(buf).cast::<c_void>()
}

#[no_mangle]
pub extern "C" fn zterm_vt_frame_buf_abort(buf_handle: *mut c_void) {
    if buf_handle.is_null() {
        return;
    }
    unsafe {
        drop(Box::from_raw(buf_handle.cast::<BytesMut>()));
    }
}

#[no_mangle]
pub extern "C" fn zterm_vt_frame_buf_commit(
    ctx: *mut c_void,
    buf_handle: *mut c_void,
    len: usize,
    pts_us: i64,
    is_keyframe: bool,
    width: u32,
    height: u32,
) {
    if buf_handle.is_null() {
        return;
    }
    let mut buf = unsafe { Box::from_raw(buf_handle.cast::<BytesMut>()) };
    if ctx.is_null() || len == 0 || len > buf.capacity() {
        return;
    }
    unsafe {
        buf.set_len(len);
    }
    let frame = EncodedFrame {
        data: buf.freeze(),
        pts_us,
        is_keyframe,
        width,
        height,
    };
    let state = unsafe { &*(ctx as *const CallbackState) };
    publish_encoded_frame(state, frame);
}

#[cfg(test)]
mod frame_buf_ffi_tests {
    use super::*;

    #[test]
    fn frame_buf_ffi_transfers_ownership_without_copy_and_shares_on_clone() {
        let slot1 = LatestFrameSlot::new();
        let slot2 = LatestFrameSlot::new();
        let state = CallbackState {
            slot: Arc::clone(&slot1),
            subscribers: Arc::new(Mutex::new(vec![Arc::clone(&slot1), Arc::clone(&slot2)])),
            last_keyframe: Mutex::new(None),
            last_error: Mutex::new(None),
            on_audio: None,
            last_encoded_frame_ms: AtomicU64::new(0),
            pending_keyframe_since_ms: AtomicU64::new(0),
        };
        let payload = b"\x00\x00\x00\x01\x65hello-zero-copy";
        let mut write_ptr: *mut u8 = std::ptr::null_mut();
        let handle = zterm_vt_frame_buf_alloc(payload.len() + 8, &mut write_ptr);
        assert!(!handle.is_null());
        assert!(!write_ptr.is_null());
        let expected_ptr = write_ptr as usize;
        unsafe {
            std::ptr::copy_nonoverlapping(payload.as_ptr(), write_ptr, payload.len());
        }
        zterm_vt_frame_buf_commit(
            (&state as *const CallbackState).cast_mut().cast::<c_void>(),
            handle,
            payload.len(),
            123_456,
            true,
            1920,
            1080,
        );
        let f1 = slot1.take_blocking(|| panic!("expected frame")).unwrap();
        let f2 = slot2.take_blocking(|| panic!("expected frame")).unwrap();
        assert_eq!(f1.data.as_ptr() as usize, expected_ptr);
        assert_eq!(f2.data.as_ptr() as usize, expected_ptr);
        assert_eq!(&f1.data[..], payload);
        assert_eq!(state.last_keyframe.lock().unwrap().as_ref().unwrap().data.as_ptr() as usize, expected_ptr);

        // Abort path safely drops without publishing.
        let abort_handle = zterm_vt_frame_buf_alloc(16, &mut write_ptr);
        assert!(!abort_handle.is_null());
        zterm_vt_frame_buf_abort(abort_handle);
        assert!(zterm_vt_frame_buf_alloc(0, &mut write_ptr).is_null());
    }
}

// Retained only to preserve the `zterm_vt_start` C ABI callback signature.
// Swift's `vtOutputCallback` exclusively uses the zero-copy
// `zterm_vt_frame_buf_alloc` / `zterm_vt_frame_buf_commit` path.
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
    publish_encoded_frame(state, frame);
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
    live_tiles: Mutex<Vec<[u32; 6]>>,
    is_fullscreen_display: bool,
    atlas_budget: Mutex<atlas_budget::AtlasBudget>,
    handle: *mut c_void,
    state: Box<CallbackState>,
    canvas_budget: Mutex<(u32, u32)>,
    crop_rect: Mutex<(f64, f64, f64, f64)>,
    canvas: Mutex<(u32, u32)>,
    encoding_params: Mutex<(u32, u32, u32, bool)>,
    lan_subscribers: AtomicUsize,
    encoder_priority_mode: std::sync::atomic::AtomicU8,
    atlas_strategy_code: std::sync::atomic::AtomicU8,
    atlas_secondary_fps_divisor: AtomicU32,
    atlas_allow_dynamic_scale: std::sync::atomic::AtomicBool,
    applied_bitrate_bps: AtomicU32,
    applied_fps: AtomicU32,
    applied_sampling_scale_pct: AtomicU32,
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
        *self.live_tiles.lock().unwrap() == tiles
    }

    pub fn tiles(&self) -> Vec<[u32; 6]> {
        self.live_tiles.lock().unwrap().clone()
    }

    pub fn update_atlas_tiles(&self, new_tiles: &[[u32; 6]]) -> bool {
        if self.tiles.is_empty() || new_tiles.len() != self.tiles.len() {
            return false;
        }
        let ok = unsafe {
            zterm_vt_update_atlas_tiles(self.handle, new_tiles.as_ptr().cast(), new_tiles.len() as u32)
        };
        if ok {
            *self.live_tiles.lock().unwrap() = new_tiles.to_vec();
        }
        ok
    }

    pub fn covers_same_windows(&self, tiles: &[[u32; 6]]) -> bool {
        covers_same_window_set(&self.tiles, tiles)
    }

    pub fn covers_all_windows(&self, tiles: &[[u32; 6]]) -> bool {
        covers_superset_window_set(&self.tiles, tiles)
    }

    pub fn covers_window_pairs(&self, windows: &[(i32, u32)]) -> bool {
        covers_superset_window_pairs(&self.tiles, windows)
    }

    pub fn tiles_cover_window_pairs(tiles: &[[u32; 6]], windows: &[(i32, u32)]) -> bool {
        covers_superset_window_pairs(tiles, windows)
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
            last_encoded_frame_ms: AtomicU64::new(0),
            pending_keyframe_since_ms: AtomicU64::new(0),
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
                cfg.audio_enabled && has_audio,
                tiles.as_ptr().cast(),
                tiles.len() as u32,
                cfg.is_lan_direct,
            )
        };
        if handle.is_null() {
            anyhow::bail!("zterm_vt_start returned null handle");
        }
        if cfg.game_mode {
            unsafe {
                zterm_vt_set_game_mode(handle, true);
            }
        }
        Ok((
            Self {
                tiles: tiles.to_vec(),
                live_tiles: Mutex::new(tiles.to_vec()),
                is_fullscreen_display: cfg.target_window_id == 0 && tiles.is_empty(),
                atlas_budget: Mutex::new(atlas_budget::AtlasBudget::new(cfg.bitrate_bps, cfg.fps)),
                handle,
                state,
                canvas_budget: Mutex::new(budget),
                crop_rect: Mutex::new((cfg.crop_x, cfg.crop_y, cfg.crop_w, cfg.crop_h)),
                canvas: Mutex::new((cfg.width & !1, cfg.height & !1)),
                encoding_params: Mutex::new((
                    cfg.bitrate_bps,
                    cfg.fps,
                    cfg.keyframe_interval_sec,
                    cfg.shows_cursor,
                )),
                lan_subscribers: AtomicUsize::new(0),
                encoder_priority_mode: std::sync::atomic::AtomicU8::new(0),
                atlas_strategy_code: std::sync::atomic::AtomicU8::new(0),
                atlas_secondary_fps_divisor: AtomicU32::new(1),
                atlas_allow_dynamic_scale: std::sync::atomic::AtomicBool::new(false),
                applied_bitrate_bps: AtomicU32::new(cfg.bitrate_bps),
                applied_fps: AtomicU32::new(cfg.fps),
                applied_sampling_scale_pct: AtomicU32::new(100),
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

    pub fn set_atlas_primary(&self, window: u32, exclusive: bool, path_constrained: bool) {
        self.update_atlas(|state| state.primary(window, exclusive, path_constrained));
    }

    pub fn set_atlas_strategy(&self, strategy_code: u8, secondary_fps_divisor: u32, allow_dynamic_scale: bool) {
        let divisor = secondary_fps_divisor.max(1);
        self.atlas_strategy_code.store(strategy_code, Ordering::Release);
        self.atlas_secondary_fps_divisor.store(divisor, Ordering::Release);
        self.atlas_allow_dynamic_scale.store(allow_dynamic_scale, Ordering::Release);
        self.update_atlas(|state| state.set_strategy(strategy_code, divisor, allow_dynamic_scale));
    }

    pub fn inc_lan_subscribers(&self) -> usize {
        self.lan_subscribers.fetch_add(1, Ordering::AcqRel) + 1
    }

    pub fn dec_lan_subscribers(&self) -> usize {
        let mut cur = self.lan_subscribers.load(Ordering::Acquire);
        loop {
            if cur == 0 {
                return 0;
            }
            match self.lan_subscribers.compare_exchange_weak(
                cur,
                cur - 1,
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => return cur - 1,
                Err(actual) => cur = actual,
            }
        }
    }

    pub fn lan_subscriber_count(&self) -> usize {
        self.lan_subscribers.load(Ordering::Acquire)
    }

    pub fn set_lan_subscribers(&self, count: usize) {
        self.lan_subscribers.store(count, Ordering::Release);
    }

    /// Priority mode for shared encoders: `0 = Auto`, `1 = PrimaryLan`, `2 = PrimaryWan`.
    pub fn set_encoder_priority_mode(&self, mode: u8) {
        self.encoder_priority_mode.store(mode, Ordering::Release);
    }

    pub fn encoder_priority_mode(&self) -> u8 {
        self.encoder_priority_mode.load(Ordering::Acquire)
    }

    pub fn supports_live_bitrate_reconfigure(&self) -> bool {
        true
    }

    pub fn applied_encoding(&self) -> (u32, u32, u32) {
        (
            self.applied_bitrate_bps.load(Ordering::Acquire),
            self.applied_fps.load(Ordering::Acquire),
            self.applied_sampling_scale_pct.load(Ordering::Acquire),
        )
    }

    pub fn update_encoding(&self, bitrate_bps: u32, fps: u32, keyframe_interval_sec: u32, shows_cursor: bool) {
        if let Ok(mut params) = self.encoding_params.lock() {
            *params = (bitrate_bps, fps, keyframe_interval_sec, shows_cursor);
        }
        // Update ceiling/metadata only; NEVER smash an active QoS-governed live rate upward.
        let cur_bps = self.applied_bitrate_bps.load(Ordering::Acquire);
        let cur_fps = self.applied_fps.load(Ordering::Acquire);
        let live_bps = if cur_bps > 0 { cur_bps.min(bitrate_bps) } else { bitrate_bps };
        let live_fps = if cur_fps > 0 { cur_fps.min(fps) } else { fps };
        self.applied_bitrate_bps.store(live_bps, Ordering::Release);
        self.applied_fps.store(live_fps, Ordering::Release);
        unsafe {
            zterm_vt_update(self.handle, live_bps, live_fps, keyframe_interval_sec, shows_cursor);
        }
        self.update_atlas(|state| state.rate(live_bps, live_bps, live_fps));
    }

    pub fn update_encoding_profile(
        &self,
        bitrate_bps: u32,
        fps: u32,
        keyframe_interval_sec: u32,
        shows_cursor: bool,
        game_mode: bool,
    ) {
        unsafe {
            zterm_vt_set_game_mode(self.handle, game_mode);
        }
        self.update_encoding(bitrate_bps, fps, keyframe_interval_sec, shows_cursor);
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

    pub fn is_atlas(&self) -> bool {
        self.tiles.len() > 1
    }

    pub fn is_fullscreen_display(&self) -> bool {
        self.is_fullscreen_display
    }

    pub fn set_lan_direct(&self, is_lan_direct: bool) {
        unsafe {
            zterm_vt_set_lan_direct(self.handle, is_lan_direct);
        }
    }

    pub fn apply_congestion_bitrate(&self, target_bitrate_bps: u32) {
        let (max_bps, fps, kf, shows_cursor) = self
            .encoding_params
            .lock()
            .map(|p| *p)
            .unwrap_or((8_000_000, 30, 6, true));
        let clamped = target_bitrate_bps.clamp(400_000, max_bps.max(target_bitrate_bps).min(80_000_000));
        self.applied_bitrate_bps.store(clamped, Ordering::Release);
        self.applied_fps.store(fps, Ordering::Release);
        unsafe {
            zterm_vt_update(self.handle, clamped, fps, kf, shows_cursor);
        }
        self.update_atlas(|state| state.rate(clamped, max_bps.max(clamped), fps));
    }

    pub fn apply_congestion_encoding(&self, target_bitrate_bps: u32, target_fps: u32) {
        let (max_bps, max_fps, kf, shows_cursor) = self
            .encoding_params
            .lock()
            .map(|p| *p)
            .unwrap_or((8_000_000, 30, 6, true));
        let clamped_bps = target_bitrate_bps.clamp(400_000, max_bps.max(target_bitrate_bps).min(80_000_000));
        let fps_floor = max_fps.clamp(5, 10);
        let clamped_fps = target_fps.clamp(fps_floor, max_fps.max(target_fps).min(144));
        self.applied_bitrate_bps.store(clamped_bps, Ordering::Release);
        self.applied_fps.store(clamped_fps, Ordering::Release);
        unsafe {
            zterm_vt_update(self.handle, clamped_bps, clamped_fps, kf, shows_cursor);
        }
        self.update_atlas(|state| state.rate(clamped_bps, max_bps.max(clamped_bps), clamped_fps));
    }

    pub fn apply_congestion_encoding_with_scale(
        &self,
        target_bitrate_bps: u32,
        target_fps: u32,
        sampling_scale_pct: u32,
    ) {
        let next_scale = sampling_scale_pct.clamp(50, 100);
        self.applied_sampling_scale_pct.store(next_scale, Ordering::Release);
        unsafe {
            zterm_vt_update_sampling_scale(self.handle, next_scale);
        }
        self.apply_congestion_encoding(target_bitrate_bps, target_fps);
    }

    fn mark_keyframe_requested(&self) {
        let _ = self.state.pending_keyframe_since_ms.compare_exchange(
            0,
            unix_now_ms(),
            Ordering::AcqRel,
            Ordering::Acquire,
        );
    }

    /// Returns true when a keyframe request has received zero encoded NALUs for at least 5 seconds.
    pub fn is_encoder_wedged(&self) -> bool {
        let pending_since = self.state.pending_keyframe_since_ms.load(Ordering::Acquire);
        is_pending_keyframe_wedged(pending_since, unix_now_ms())
    }

    pub fn force_keyframe(&self) {
        self.mark_keyframe_requested();
        unsafe {
            zterm_vt_force_keyframe(self.handle);
        }
    }

    pub fn force_recovery_keyframe(&self, recovery_bitrate_bps: u32) {
        self.mark_keyframe_requested();
        unsafe {
            zterm_vt_request_recovery_keyframe(self.handle, recovery_bitrate_bps);
        }
    }

    pub fn set_audio_capture_enabled(&self, enabled: bool) {
        unsafe {
            zterm_vt_set_audio_capture_enabled(self.handle, enabled);
        }
    }

    pub fn refresh_capture_region(&self) {
        unsafe {
            zterm_vt_refresh_capture(self.handle);
        }
    }

    pub fn switch_target(&self, target_pid: i32, target_window_id: u32) {
        unsafe {
            zterm_vt_switch_target(self.handle, target_pid, target_window_id);
        }
    }

    pub fn switch_display(&self, display_id: u32, width: u32, height: u32) {
        let next = ((width & !1).clamp(320, 3840), (height & !1).clamp(240, 2160));
        *self.canvas_budget.lock().unwrap() = next;
        *self.canvas.lock().unwrap() = next;
        *self.crop_rect.lock().unwrap() = (0.0, 0.0, 0.0, 0.0);
        unsafe {
            zterm_vt_switch_display(self.handle, display_id, next.0, next.1);
        }
    }

    pub fn set_source_rect(&self, x: f64, y: f64, w: f64, h: f64) {
        *self.crop_rect.lock().unwrap() = (x, y, w, h);
        let budget = *self.canvas_budget.lock().unwrap();
        let mut canvas = self.canvas.lock().unwrap();
        *canvas = fit_canvas(budget, w, h);
        unsafe {
            zterm_vt_set_source_rect(self.handle, x, y, w, h, canvas.0, canvas.1);
        }
    }

    pub fn update_capture_dimensions(&self, width: u32, height: u32) -> bool {
        if !self.tiles.is_empty() {
            return false;
        }
        let target_budget = ((width & !1).clamp(320, 3840), (height & !1).clamp(240, 2160));
        *self.canvas_budget.lock().unwrap() = target_budget;
        let (cx, cy, cw, ch) = *self.crop_rect.lock().unwrap();
        let next_canvas = if cw > 0.0 && ch > 0.0 {
            fit_canvas(target_budget, cw, ch)
        } else {
            target_budget
        };
        let mut canvas = self.canvas.lock().unwrap();
        if *canvas == next_canvas {
            return false;
        }
        *canvas = next_canvas;
        unsafe {
            zterm_vt_set_source_rect(self.handle, cx, cy, cw, ch, next_canvas.0, next_canvas.1);
        }
        true
    }

    pub fn last_keyframe_len(&self) -> Option<usize> {
        self.state.last_keyframe.lock().unwrap().as_ref().map(|f| f.data.len())
    }

    pub fn replay_last_keyframe_to(&self, sub: &Arc<LatestFrameSlot>) {
        if let Some(kf) = self.state.last_keyframe.lock().unwrap().clone() {
            sub.push(kf);
        }
        self.force_keyframe();
    }

    pub fn push_cached_keyframe_or_force(&self, sub: &Arc<LatestFrameSlot>) {
        let cached = self.state.last_keyframe.lock().unwrap().clone();
        if let Some(kf) = cached {
            sub.push(kf);
        } else {
            self.force_keyframe();
        }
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
fn stopped_secondary_invalidates_cached_idr_and_late_frames() {
    let subscriber = LatestFrameSlot::new();
    let state = Box::new(CallbackState {
        slot: LatestFrameSlot::new(),
        subscribers: Arc::new(Mutex::new(vec![Arc::clone(&subscriber)])),
        last_keyframe: Mutex::new(None),
        last_error: Mutex::new(None),
        on_audio: None,
        last_encoded_frame_ms: AtomicU64::new(0),
        pending_keyframe_since_ms: AtomicU64::new(0),
    });
    let ctx = (&*state as *const CallbackState) as *mut c_void;
    let frame = [1u8, 2, 3];
    let deliver = || {
        let mut write_ptr: *mut u8 = std::ptr::null_mut();
        let handle = zterm_vt_frame_buf_alloc(frame.len(), &mut write_ptr);
        assert!(!handle.is_null() && !write_ptr.is_null());
        unsafe {
            std::ptr::copy_nonoverlapping(frame.as_ptr(), write_ptr, frame.len());
        }
        zterm_vt_frame_buf_commit(ctx, handle, frame.len(), 100, true, 64, 64);
    };
    deliver();
    assert!(subscriber.take_blocking(|| unreachable!()).unwrap().is_keyframe);
    deliver();
    let error = std::ffi::CString::new("secondary stopped").unwrap();
    on_error_trampoline(ctx, error.as_ptr(), true);
    deliver();
    assert!(state.last_keyframe.lock().unwrap().is_none());
    assert!(subscriber.take_blocking(|| unreachable!()).is_none());
    assert!(state.slot.while_open(|| panic!("replayed dead capture")).is_none());
}

#[test]
fn nalu_delivery_clears_wedged_pending_keyframe_timestamp() {
    let subscriber = LatestFrameSlot::new();
    let now_ms = unix_now_ms();
    let state = Box::new(CallbackState {
        slot: LatestFrameSlot::new(),
        subscribers: Arc::new(Mutex::new(vec![Arc::clone(&subscriber)])),
        last_keyframe: Mutex::new(None),
        last_error: Mutex::new(None),
        on_audio: None,
        last_encoded_frame_ms: AtomicU64::new(0),
        pending_keyframe_since_ms: AtomicU64::new(now_ms.saturating_sub(6_000)),
    });
    assert!(is_pending_keyframe_wedged(
        state.pending_keyframe_since_ms.load(Ordering::Acquire),
        now_ms,
    ));
    assert!(!is_pending_keyframe_wedged(now_ms.saturating_sub(1_000), now_ms));

    let ctx = (&*state as *const CallbackState) as *mut c_void;
    let frame = [1u8, 2, 3];
    let mut write_ptr: *mut u8 = std::ptr::null_mut();
    let handle = zterm_vt_frame_buf_alloc(frame.len(), &mut write_ptr);
    assert!(!handle.is_null() && !write_ptr.is_null());
    unsafe {
        std::ptr::copy_nonoverlapping(frame.as_ptr(), write_ptr, frame.len());
    }
    zterm_vt_frame_buf_commit(ctx, handle, frame.len(), 200, false, 64, 64);

    assert_eq!(state.pending_keyframe_since_ms.load(Ordering::Acquire), 0);
    assert!(state.last_encoded_frame_ms.load(Ordering::Acquire) > 0);
    assert!(!is_pending_keyframe_wedged(
        state.pending_keyframe_since_ms.load(Ordering::Acquire),
        unix_now_ms(),
    ));
}
}

pub(crate) fn covers_same_window_set(current: &[[u32; 6]], requested: &[[u32; 6]]) -> bool {
    if current.len() != requested.len() {
        return false;
    }
    let mut current_keys: Vec<(u32, u32)> = current.iter().map(|t| (t[0], t[1])).collect();
    let mut requested_keys: Vec<(u32, u32)> = requested.iter().map(|t| (t[0], t[1])).collect();
    current_keys.sort_unstable();
    requested_keys.sort_unstable();
    current_keys == requested_keys
}

pub(crate) fn covers_superset_window_set(current: &[[u32; 6]], requested: &[[u32; 6]]) -> bool {
    if requested.is_empty() || current.len() < requested.len() {
        return false;
    }
    requested
        .iter()
        .all(|req| current.iter().any(|cur| cur[0] == req[0] && cur[1] == req[1]))
}

pub(crate) fn covers_superset_window_pairs(current: &[[u32; 6]], windows: &[(i32, u32)]) -> bool {
    if windows.is_empty() || current.len() < windows.len() {
        return false;
    }
    windows.iter().all(|&(pid, wid)| {
        pid > 0
            && wid > 0
            && current
                .iter()
                .any(|cur| cur[0] == pid as u32 && cur[1] == wid)
    })
}

#[cfg(target_os = "macos")]
pub use macos::{
    run_macos_main_loop, set_local_audio_muted, set_privacy_screen_active, stop_macos_main_loop,
    CaptureVtSession,
};

#[cfg(not(target_os = "macos"))]
pub fn run_macos_main_loop() {}

#[cfg(not(target_os = "macos"))]
pub fn stop_macos_main_loop() {}

#[cfg(target_os = "windows")]
pub fn set_privacy_screen_active(active: bool) {
    windows::set_privacy_screen_active(active);
}

#[cfg(target_os = "linux")]
pub fn set_privacy_screen_active(active: bool) {
    linux::set_privacy_screen_active(active);
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
pub fn set_privacy_screen_active(_active: bool) {}

#[cfg(target_os = "windows")]
pub fn set_local_audio_muted(muted: bool) {
    windows::set_local_audio_muted(muted);
}

#[cfg(target_os = "linux")]
pub fn set_local_audio_muted(muted: bool) {
    linux::set_local_audio_muted(muted);
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
pub fn set_local_audio_muted(_muted: bool) {}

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
    fn covers_same_window_set_matches_regardless_of_geometry_or_order() {
        let existing = [[10, 100, 0, 0, 600, 800], [20, 200, 600, 0, 600, 800]];
        let reordered_resized = [[20, 200, 0, 0, 500, 700], [10, 100, 500, 0, 500, 700]];
        let different_window = [[10, 100, 0, 0, 600, 800], [20, 201, 600, 0, 600, 800]];
        let subset = [[10, 100, 0, 0, 600, 800]];
        assert!(covers_same_window_set(&existing, &reordered_resized));
        assert!(!covers_same_window_set(&existing, &different_window));
        assert!(!covers_same_window_set(&existing, &subset));
    }

    #[test]
    fn covers_superset_window_set_allows_subsets_and_rejects_missing_members() {
        let existing = [
            [10, 100, 0, 0, 600, 800],
            [20, 200, 600, 0, 600, 800],
            [30, 300, 0, 800, 600, 800],
            [40, 400, 600, 800, 600, 800],
        ];
        assert!(covers_superset_window_set(&existing, &existing));
        assert!(covers_superset_window_set(
            &existing,
            &[[30, 300, 0, 0, 500, 500], [10, 100, 500, 0, 500, 500]]
        ));
        assert!(!covers_superset_window_set(
            &existing,
            &[[10, 100, 0, 0, 600, 800], [99, 999, 600, 0, 600, 800]]
        ));
        assert!(!covers_superset_window_set(&existing, &[]));
        assert!(covers_superset_window_pairs(&existing, &[(10, 100), (40, 400)]));
        assert!(!covers_superset_window_pairs(&existing, &[(10, 100), (50, 500)]));
        assert!(!covers_superset_window_pairs(&existing, &[]));
    }

    #[test]
    fn mac_capture_vt_never_sets_queue_depth_one() {
        let swift = include_str!("../native/capture_vt.swift");
        assert!(
            !swift.contains("cfg.queueDepth = 1"),
            "SCStreamConfiguration.queueDepth = 1 starves the IOSurface pool whenever lastSingleFrame/frames[i] retains a CVPixelBuffer"
        );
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
        const SWAPPED_WAKE_RULES: &[MacDisplayWakeDecisionSpecRow] = &[
            MAC_DISPLAY_CAPTURE_WAKE_DECISION_SPEC[0],
            MAC_DISPLAY_CAPTURE_WAKE_DECISION_SPEC[1],
            MAC_DISPLAY_CAPTURE_WAKE_DECISION_SPEC[3],
            MAC_DISPLAY_CAPTURE_WAKE_DECISION_SPEC[2],
            MAC_DISPLAY_CAPTURE_WAKE_DECISION_SPEC[4],
        ];
        assert_eq!(resolve_wake_with(SWAPPED_WAKE_RULES, facts),
            Ok(MacDisplayWakeApprovedAction::OpenHeadlessWindowFilter));
        assert_eq!(resolve_wake_with(&[], facts), Err("TABLE_NO_MATCH".to_string()));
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
    fn mac_window_capture_filter_policy_requires_on_screen_contained_awake_display() {
        assert_eq!(
            resolve_mac_window_capture_filter(MacWindowCaptureFilterFacts {
                window_on_screen: true,
                display_available: true,
                window_within_display: true,
                display_awake: true,
            }),
            MacWindowCaptureFilterMode::DisplayIncludingWindow
        );
        assert_eq!(
            zterm_window_capture_filter_mode(true, true, true, true),
            MacWindowCaptureFilterMode::DisplayIncludingWindow
        );
        for (facts, label) in [
            (
                MacWindowCaptureFilterFacts {
                    window_on_screen: false,
                    display_available: true,
                    window_within_display: true,
                    display_awake: true,
                },
                "off-screen window",
            ),
            (
                MacWindowCaptureFilterFacts {
                    window_on_screen: true,
                    display_available: false,
                    window_within_display: true,
                    display_awake: true,
                },
                "missing display",
            ),
            (
                MacWindowCaptureFilterFacts {
                    window_on_screen: true,
                    display_available: true,
                    window_within_display: false,
                    display_awake: true,
                },
                "window spans outside display",
            ),
            (
                MacWindowCaptureFilterFacts {
                    window_on_screen: true,
                    display_available: true,
                    window_within_display: true,
                    display_awake: false,
                },
                "asleep display",
            ),
        ] {
            assert_eq!(
                resolve_mac_window_capture_filter(facts),
                MacWindowCaptureFilterMode::DesktopIndependentWindow,
                "expected fallback for {label}"
            );
        }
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
        let first = slot.take_blocking(|| unreachable!()).unwrap();
        assert_eq!(first.pts_us, 1);
        assert!(first.is_keyframe);
        let second = slot.take_blocking(|| unreachable!()).unwrap();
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
            game_mode: false,
            audio_enabled: false,
            is_lan_direct: true,
            on_audio: None,
        })
        .unwrap();

        let deadline = Instant::now() + Duration::from_secs(3);
        let mut frames = 0usize;
        let mut keyframes = 0usize;
        let mut total_bytes = 0usize;
        while Instant::now() < deadline && frames < 30 {
            if let Some(f) = slot.take_blocking(|| session.force_keyframe()) {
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

    #[test]
    fn latest_frame_slot_absorbs_10_frame_burst_without_overflow_and_gates_on_overflow() {
        let slot = LatestFrameSlot::new();
        let make = |kf: bool, pts: i64| EncodedFrame {
            data: Bytes::from_static(b"nal"),
            pts_us: pts,
            is_keyframe: kf,
            width: 1920,
            height: 1080,
        };
        slot.push(make(true, 0));
        for i in 1..LatestFrameSlot::MAX_QUEUED_FRAMES as i64 {
            slot.push(make(false, i * 33_000));
        }
        assert_eq!(slot.dropped_count(), 0);
        for i in (LatestFrameSlot::MAX_QUEUED_FRAMES as i64)..(LatestFrameSlot::MAX_QUEUED_FRAMES as i64 + 4) {
            slot.push(make(false, i * 33_000));
        }
        assert!(slot.dropped_count() > 0);
        let mut requested = 0usize;
        let first = slot.take_blocking(|| requested += 1).unwrap();
        assert!(first.is_keyframe, "queued IDR at front must never be evicted on overflow");
        slot.push(make(true, 999_000));
        let fresh = slot.take_blocking(|| requested += 1).unwrap();
        assert!(fresh.is_keyframe);
        assert_eq!(fresh.pts_us, 999_000);
        let _ = requested;
    }

    #[test]
    fn vt_rate_control_plan_separates_lan_crisp_from_wan_smooth() {
        let (lan_burst_40m_std, lan_qp_40m_std) =
            resolve_vt_rate_control_plan(40_000_000, false, false, true);
        let (lan_burst_40m_game, lan_qp_40m_game) =
            resolve_vt_rate_control_plan(40_000_000, false, true, true);
        assert_eq!(lan_qp_40m_std, 28);
        assert_eq!(lan_qp_40m_game, 28);
        assert!(lan_burst_40m_std > 1_500_000 && lan_burst_40m_std <= 4_000_000);
        assert!(lan_burst_40m_game > lan_burst_40m_std);

        let (lan_burst_1m, lan_qp_1m) = resolve_vt_rate_control_plan(1_000_000, false, false, true);
        assert_eq!(lan_qp_1m, 38);
        assert!(lan_burst_1m >= 64_000 && lan_burst_1m <= 200_000);

        let (wan_burst_1m, wan_qp_1m) = resolve_vt_rate_control_plan(1_000_000, false, false, false);
        assert_eq!(wan_qp_1m, 51);
        assert!(wan_burst_1m >= 32_000 && wan_burst_1m <= 45_000);

        let (wan_burst_4m, wan_qp_4m) = resolve_vt_rate_control_plan(4_000_000, false, false, false);
        assert_eq!(wan_qp_4m, 51);
        assert!(wan_burst_4m <= 140_000);

        let (wan_burst_10m, wan_qp_10m) =
            resolve_vt_rate_control_plan(10_000_000, false, false, false);
        assert_eq!(wan_qp_10m, 51);
        assert!(wan_burst_10m > 250_000 && wan_burst_10m <= 520_000);

        let (wan_burst_40m, wan_qp_40m) =
            resolve_vt_rate_control_plan(40_000_000, false, false, false);
        assert_eq!(wan_qp_40m, 51);
        assert!(wan_burst_40m >= 1_200_000 && wan_burst_40m <= 2_500_000);
        assert!(wan_burst_40m < lan_burst_40m_std);
    }

    #[test]
    fn vt_effective_average_bitrate_never_inflates_above_qos_budget() {
        assert_eq!(resolve_vt_effective_average_bitrate_bps(1_200_000, 15, 15), 1_200_000);
        assert_eq!(resolve_vt_effective_average_bitrate_bps(1_200_000, 10, 15), 1_200_000);
        assert_eq!(resolve_vt_effective_average_bitrate_bps(800_000, 10, 60), 800_000);
        assert_eq!(resolve_vt_effective_average_bitrate_bps(1_200_000, 0, 15), 1_200_000);
        assert_eq!(resolve_vt_effective_average_bitrate_bps(1_200_000, 30, 15), 1_200_000);
    }
}
