// @chip:circuit-pure
//! Pure two-finger touch pair gesture state machine and image-viewer touch /
//! attachment batch-download policy chips.
//! Zero I/O, zero platform names, zero handwritten control flow outside `#[cfg(test)]`.

use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, ANY, IS, NOT},
    logic, mux,
};

use crate::virtual_controls::{eval_rw_flag_decode, FLAG_BOOL_DECODE};

pub const TOUCH_GESTURES_CHIP_ID: &str = "l1.remote_window.touch_gestures";

pub const TWO_FINGER_TAP_MAX_MS: f64 = 380.0;
pub const TWO_FINGER_TAP_MAX_DRIFT_PX: f64 = 14.0;
pub const TWO_FINGER_TAP_MAX_SCALE_DELTA: f64 = 0.08;
pub const TWO_FINGER_SCROLL_DEADZONE_PX: f64 = 4.0;
pub const TWO_FINGER_OBSERVE_MS: f64 = 120.0;
pub const TWO_FINGER_OBSERVE_MOVES: u32 = 1;
pub const TWO_FINGER_PINCH_MIN_SCALE_RATIO: f64 = 0.08;
pub const TWO_FINGER_PINCH_MIN_DIFF_TO_COMMON_RATIO: f64 = 1.0;
pub const TWO_FINGER_SCROLL_MIN_MIDPOINT_PX: f64 = 8.0;
pub const TOUCH_SCROLL_DEFAULT_FRACTION: f64 = 0.25;
pub const TOUCH_SCROLL_MIN_FRACTION: f64 = 0.125;
pub const TOUCH_SCROLL_MAX_FRACTION: f64 = 1.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TouchPoint2D {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TouchPairSample {
    pub pointer_id: i32,
    pub is_touch: bool,
    pub x: f64,
    pub y: f64,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TwoFingerTapAction {
    None = 0,
    EmitRightClick = 1,
}

// Facts: [is_candidate_mode, upgraded_from_local_pan, right_click_enabled, within_duration, within_drift]
// @table:decisions id=zterm_v3_l1_remote_window.two_finger_tap_right_click hit=unique
pub const TWO_FINGER_TAP_RIGHT_CLICK_ROWS: &[FlagRow<u16, 5>] = &[
    FlagRow { when: [NOT, ANY, ANY, ANY, ANY], out: TwoFingerTapAction::None as u16 },
    FlagRow { when: [IS, IS, ANY, ANY, ANY], out: TwoFingerTapAction::None as u16 },
    FlagRow { when: [IS, NOT, NOT, ANY, ANY], out: TwoFingerTapAction::None as u16 },
    FlagRow { when: [IS, NOT, IS, NOT, ANY], out: TwoFingerTapAction::None as u16 },
    FlagRow { when: [IS, NOT, IS, IS, NOT], out: TwoFingerTapAction::None as u16 },
    FlagRow { when: [IS, NOT, IS, IS, IS], out: TwoFingerTapAction::EmitRightClick as u16 },
];

const TWO_FINGER_TAP_DECODE: &[(u16, TwoFingerTapAction)] = &[
    (TwoFingerTapAction::None as u16, TwoFingerTapAction::None),
    (TwoFingerTapAction::EmitRightClick as u16, TwoFingerTapAction::EmitRightClick),
];

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TouchPairMode {
    Idle = 0,
    ActionPending = 1,
    LocalPan = 2,
    TwoFingerCandidate = 3,
    TwoFingerScroll = 4,
    TwoFingerPan = 5,
    Pinch = 6,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TouchPairLocalEffectKind {
    None = 0,
    LocalPanStart = 1,
    LocalPanMove = 2,
    LocalPanEnd = 3,
    TwoFingerScrollStart = 4,
    TwoFingerScrollMove = 5,
    TwoFingerScrollEnd = 6,
    PinchMove = 7,
    PinchEnd = 8,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TouchScrollPhase {
    None = 0,
    Start = 1,
    Update = 2,
}

// Facts: [pinch_enabled, scroll_enabled]
// @table:decisions id=zterm_v3_l1_remote_window.touch_pair_down hit=unique
pub const TOUCH_PAIR_DOWN_ROWS: &[FlagRow<u16, 2>] = &[
    FlagRow { when: [NOT, NOT], out: 0 },
    FlagRow { when: [IS, ANY], out: 1 },
    FlagRow { when: [NOT, IS], out: 1 },
];

// Facts: [pinch_ready, commit_pan, commit_scroll]
// @table:decisions id=zterm_v3_l1_remote_window.touch_pair_candidate_commit hit=unique
pub const TOUCH_PAIR_CANDIDATE_COMMIT_ROWS: &[FlagRow<u16, 3>] = &[
    FlagRow { when: [IS, ANY, ANY], out: TouchPairMode::Pinch as u16 },
    FlagRow { when: [NOT, IS, ANY], out: TouchPairMode::TwoFingerPan as u16 },
    FlagRow { when: [NOT, NOT, IS], out: TouchPairMode::TwoFingerScroll as u16 },
    FlagRow { when: [NOT, NOT, NOT], out: TouchPairMode::TwoFingerCandidate as u16 },
];

const CANDIDATE_COMMIT_DECODE: &[(u16, TouchPairMode)] = &[
    (TouchPairMode::Pinch as u16, TouchPairMode::Pinch),
    (TouchPairMode::TwoFingerPan as u16, TouchPairMode::TwoFingerPan),
    (TouchPairMode::TwoFingerScroll as u16, TouchPairMode::TwoFingerScroll),
    (TouchPairMode::TwoFingerCandidate as u16, TouchPairMode::TwoFingerCandidate),
];

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TouchPairState {
    pub mode: TouchPairMode,
    pub first_pointer_id: i32,
    pub second_pointer_id: i32,
    pub first_start_x: f64,
    pub first_start_y: f64,
    pub second_start_x: f64,
    pub second_start_y: f64,
    pub start_distance: f64,
    pub start_mid_x: f64,
    pub start_mid_y: f64,
    pub last_mid_x: f64,
    pub last_mid_y: f64,
    pub last_scale_ratio: f64,
    pub started_at_ms: f64,
    pub move_count: u32,
    pub upgraded_from_local_pan: bool,
    pub committed: bool,
}

impl TouchPairState {
    pub const fn idle() -> Self {
        Self {
            mode: TouchPairMode::Idle,
            first_pointer_id: 0,
            second_pointer_id: 0,
            first_start_x: 0.0,
            first_start_y: 0.0,
            second_start_x: 0.0,
            second_start_y: 0.0,
            start_distance: 1.0,
            start_mid_x: 0.0,
            start_mid_y: 0.0,
            last_mid_x: 0.0,
            last_mid_y: 0.0,
            last_scale_ratio: 1.0,
            started_at_ms: 0.0,
            move_count: 0,
            upgraded_from_local_pan: false,
            committed: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TwoFingerTapFactsIn {
    pub is_candidate_mode: bool,
    pub upgraded_from_local_pan: bool,
    pub right_click_enabled: bool,
    pub within_duration: bool,
    pub within_drift: bool,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TouchPairDownIn {
    pub first: TouchPairSample,
    pub second: TouchPairSample,
    pub time_ms: f64,
    pub pinch_enabled: bool,
    pub scroll_enabled: bool,
    pub skip_observe: bool,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TouchPairMoveIn {
    pub state: TouchPairState,
    pub first: TouchPairSample,
    pub second: TouchPairSample,
    pub time_ms: f64,
    pub surface_width: f64,
    pub surface_height: f64,
    pub source_width: f64,
    pub source_height: f64,
    pub scroll_fraction: f64,
    pub invert_direction: bool,
    pub pinch_enabled: bool,
    pub scroll_enabled: bool,
    pub pan_enabled: bool,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TouchPairMoveOut {
    pub next_state: TouchPairState,
    pub consumed: bool,
    pub effect_kind: TouchPairLocalEffectKind,
    pub effect_pointer_id: i32,
    pub delta_x: f64,
    pub delta_y: f64,
    pub scale_ratio: f64,
    pub anchor_x: f64,
    pub anchor_y: f64,
    pub commit: bool,
    pub scroll_phase: TouchScrollPhase,
    pub scroll_mid_x: f64,
    pub scroll_mid_y: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TouchPairUpIn {
    pub state: TouchPairState,
    pub first: TouchPairSample,
    pub second: TouchPairSample,
    pub remaining: Option<TouchPairSample>,
    pub time_ms: f64,
    pub remaining_local_pan: bool,
    pub right_click_enabled: bool,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TouchPairUpOut {
    pub next_state: TouchPairState,
    pub consumed: bool,
    pub effect_kind: TouchPairLocalEffectKind,
    pub effect_pointer_id: i32,
    pub scale_ratio: f64,
    pub emit_right_click: bool,
    pub tap_mid_x: f64,
    pub tap_mid_y: f64,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImageViewerTouchMode {
    None = 0,
    Pinch = 1,
    Pan = 2,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ImageViewerTouchSession {
    pub mode: ImageViewerTouchMode,
    pub start_dist: f64,
    pub start_scale: f64,
    pub start_x: f64,
    pub start_y: f64,
    pub start_pan_x: f64,
    pub start_pan_y: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum ImageViewerTouchMoveEffect {
    None,
    Zoom { raw_scale: f64 },
    Pan { next_pan_x: f64, next_pan_y: f64, scale: f64 },
}

// Facts: [has_two_plus, has_one, allow_pan]
// @table:decisions id=zterm_v3_l1_remote_window.image_viewer_touch_start hit=unique
pub const IMAGE_VIEWER_TOUCH_START_ROWS: &[FlagRow<u16, 3>] = &[
    FlagRow { when: [IS, ANY, ANY], out: ImageViewerTouchMode::Pinch as u16 },
    FlagRow { when: [NOT, IS, IS], out: ImageViewerTouchMode::Pan as u16 },
    FlagRow { when: [NOT, IS, NOT], out: ImageViewerTouchMode::None as u16 },
    FlagRow { when: [NOT, NOT, ANY], out: ImageViewerTouchMode::None as u16 },
];

const IMAGE_VIEWER_START_DECODE: &[(u16, ImageViewerTouchMode)] = &[
    (ImageViewerTouchMode::None as u16, ImageViewerTouchMode::None),
    (ImageViewerTouchMode::Pinch as u16, ImageViewerTouchMode::Pinch),
    (ImageViewerTouchMode::Pan as u16, ImageViewerTouchMode::Pan),
];

// Facts: [is_pinch, has_two_plus, start_dist_pos, is_pan_single, can_pan]
// @table:decisions id=zterm_v3_l1_remote_window.image_viewer_touch_move hit=unique
pub const IMAGE_VIEWER_TOUCH_MOVE_ROWS: &[FlagRow<u16, 5>] = &[
    FlagRow { when: [IS, IS, IS, ANY, ANY], out: ImageViewerTouchMode::Pinch as u16 },
    FlagRow { when: [NOT, ANY, ANY, IS, IS], out: ImageViewerTouchMode::Pan as u16 },
    FlagRow { when: [IS, NOT, ANY, ANY, ANY], out: ImageViewerTouchMode::None as u16 },
    FlagRow { when: [IS, IS, NOT, ANY, ANY], out: ImageViewerTouchMode::None as u16 },
    FlagRow { when: [NOT, ANY, ANY, NOT, ANY], out: ImageViewerTouchMode::None as u16 },
    FlagRow { when: [NOT, ANY, ANY, IS, NOT], out: ImageViewerTouchMode::None as u16 },
];

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AttachmentBatchDownloadAction {
    SaveReady = 0,
    FetchOriginal = 1,
    Skip = 2,
}

// Facts: [has_original_url, can_fetch]
// @table:decisions id=zterm_v3_l1_remote_window.attachment_batch_download_action hit=unique
pub const ATTACHMENT_BATCH_DOWNLOAD_ACTION_ROWS: &[FlagRow<u16, 2>] = &[
    FlagRow { when: [IS, ANY], out: AttachmentBatchDownloadAction::SaveReady as u16 },
    FlagRow { when: [NOT, IS], out: AttachmentBatchDownloadAction::FetchOriginal as u16 },
    FlagRow { when: [NOT, NOT], out: AttachmentBatchDownloadAction::Skip as u16 },
];

const BATCH_DOWNLOAD_DECODE: &[(u16, AttachmentBatchDownloadAction)] = &[
    (AttachmentBatchDownloadAction::SaveReady as u16, AttachmentBatchDownloadAction::SaveReady),
    (
        AttachmentBatchDownloadAction::FetchOriginal as u16,
        AttachmentBatchDownloadAction::FetchOriginal,
    ),
    (AttachmentBatchDownloadAction::Skip as u16, AttachmentBatchDownloadAction::Skip),
];

#[derive(Debug, Clone, Copy)]
pub struct TouchGesturesPolicy<'a> {
    pub tap_rows: &'a [FlagRow<u16, 5>],
    pub pair_down_rows: &'a [FlagRow<u16, 2>],
    pub candidate_commit_rows: &'a [FlagRow<u16, 3>],
    pub viewer_start_rows: &'a [FlagRow<u16, 3>],
    pub viewer_move_rows: &'a [FlagRow<u16, 5>],
    pub batch_download_rows: &'a [FlagRow<u16, 2>],
}

pub const DEFAULT_TOUCH_GESTURES_POLICY: TouchGesturesPolicy<'static> = TouchGesturesPolicy {
    tap_rows: TWO_FINGER_TAP_RIGHT_CLICK_ROWS,
    pair_down_rows: TOUCH_PAIR_DOWN_ROWS,
    candidate_commit_rows: TOUCH_PAIR_CANDIDATE_COMMIT_ROWS,
    viewer_start_rows: IMAGE_VIEWER_TOUCH_START_ROWS,
    viewer_move_rows: IMAGE_VIEWER_TOUCH_MOVE_ROWS,
    batch_download_rows: ATTACHMENT_BATCH_DOWNLOAD_ACTION_ROWS,
};

const _: () = assert!(core::mem::size_of::<TouchPairState>() <= 128);
const _: () = assert!(core::mem::size_of::<TouchPairDownIn>() <= 128);
const _: () = assert!(core::mem::size_of::<ImageViewerTouchSession>() <= 128);
const _: () = assert!(core::mem::size_of::<ImageViewerTouchMoveEffect>() <= 128);

fn is_two_finger_mode(mode: TouchPairMode) -> bool {
    logic::or(
        logic::or(
            cmp::eq(mode, TouchPairMode::TwoFingerCandidate),
            cmp::eq(mode, TouchPairMode::TwoFingerScroll),
        ),
        logic::or(
            cmp::eq(mode, TouchPairMode::TwoFingerPan),
            cmp::eq(mode, TouchPairMode::Pinch),
        ),
    )
}

pub fn measure_two_finger_span(t0: TouchPoint2D, t1: TouchPoint2D) -> f64 {
    (t1.x - t0.x).hypot(t1.y - t0.y)
}

pub fn resolve_pointer_projection_ratio(
    start: TouchPoint2D,
    current: TouchPoint2D,
    axis_start: TouchPoint2D,
    axis_end: TouchPoint2D,
) -> f64 {
    let ax = axis_end.x - axis_start.x;
    let ay = axis_end.y - axis_start.y;
    let axis_len = ax.hypot(ay).max(1.0);
    ((current.x - start.x) * ax + (current.y - start.y) * ay) / axis_len
}

pub fn is_pinch_intent_pair(
    first_start: TouchPoint2D,
    first_current: TouchPoint2D,
    second_start: TouchPoint2D,
    second_current: TouchPoint2D,
    scale_ratio: f64,
) -> bool {
    let p1 = resolve_pointer_projection_ratio(first_start, first_current, first_start, second_start);
    let p2 = resolve_pointer_projection_ratio(second_start, second_current, first_start, second_start);
    let opposite = logic::or(
        logic::and(p1 > 0.0, p2 < 0.0),
        logic::and(p1 < 0.0, p2 > 0.0),
    );
    logic::and(
        logic::and(
            (scale_ratio - 1.0).abs() >= TWO_FINGER_PINCH_MIN_SCALE_RATIO,
            p1.abs() >= TWO_FINGER_SCROLL_MIN_MIDPOINT_PX,
        ),
        logic::and(p2.abs() >= TWO_FINGER_SCROLL_MIN_MIDPOINT_PX, opposite),
    )
}

pub fn has_coherent_two_finger_motion_intent(
    first_start: TouchPoint2D,
    first_current: TouchPoint2D,
    second_start: TouchPoint2D,
    second_current: TouchPoint2D,
) -> bool {
    let dx1 = first_current.x - first_start.x;
    let dy1 = first_current.y - first_start.y;
    let dx2 = second_current.x - second_start.x;
    let dy2 = second_current.y - second_start.y;
    let far_enough = logic::and(
        dx1.hypot(dy1) >= TWO_FINGER_SCROLL_DEADZONE_PX,
        dx2.hypot(dy2) >= TWO_FINGER_SCROLL_DEADZONE_PX,
    );
    logic::and(far_enough, (dx1 * dx2 + dy1 * dy2) > 0.0)
}

pub fn has_dominant_pinch_differential_motion(
    start_mid: TouchPoint2D,
    current_mid: TouchPoint2D,
    start_distance: f64,
    current_distance: f64,
) -> bool {
    let common = (current_mid.x - start_mid.x).hypot(current_mid.y - start_mid.y);
    let diff = (current_distance - start_distance).abs();
    diff >= common * TWO_FINGER_PINCH_MIN_DIFF_TO_COMMON_RATIO
}

pub fn resolve_touch_wheel_delta(
    source_delta: f64,
    surface_size_px: f64,
    visible_size_px: f64,
    scroll_fraction: f64,
    inverted: bool,
) -> f64 {
    let valid = logic::and(
        logic::and(source_delta.is_finite(), source_delta != 0.0),
        logic::and(
            logic::and(surface_size_px.is_finite(), surface_size_px > 0.0),
            logic::and(visible_size_px.is_finite(), visible_size_px > 0.0),
        ),
    );
    let frac = mux::mux2(
        scroll_fraction.is_finite(),
        scroll_fraction.clamp(TOUCH_SCROLL_MIN_FRACTION, TOUCH_SCROLL_MAX_FRACTION),
        TOUCH_SCROLL_DEFAULT_FRACTION,
    );
    let dir = mux::mux2(inverted, -1.0, 1.0);
    let max_delta = visible_size_px * frac;
    let safe_max = mux::mux2(max_delta.is_finite(), max_delta.abs(), 0.0);
    let proportional = (source_delta / surface_size_px.max(1.0)) * visible_size_px * dir;
    mux::mux2(valid, proportional.max(-safe_max).min(safe_max), 0.0)
}

pub fn decide_two_finger_tap_action(
    policy: &TouchGesturesPolicy<'_>,
    facts: TwoFingerTapFactsIn,
) -> Result<TwoFingerTapAction, &'static str> {
    eval_rw_flag_decode(
        policy.tap_rows,
        [
            facts.is_candidate_mode,
            facts.upgraded_from_local_pan,
            facts.right_click_enabled,
            facts.within_duration,
            facts.within_drift,
        ],
        TWO_FINGER_TAP_DECODE,
        "TWO_FINGER_TAP_RULE_ERROR",
        "UNKNOWN_TWO_FINGER_TAP_ACTION",
    )
}

pub fn resolve_touch_pair_pointer_down(
    policy: &TouchGesturesPolicy<'_>,
    input: TouchPairDownIn,
) -> Result<TouchPairMoveOut, &'static str> {
    let active = eval_rw_flag_decode(
        policy.pair_down_rows,
        [input.pinch_enabled, input.scroll_enabled],
        FLAG_BOOL_DECODE,
        "TOUCH_PAIR_DOWN_RULE_ERROR",
        "UNKNOWN_TOUCH_PAIR_DOWN_FLAG",
    )?;
    let mid_x = (input.first.x + input.second.x) * 0.5;
    let mid_y = (input.first.y + input.second.y) * 0.5;
    let dist = (input.first.x - input.second.x).hypot(input.first.y - input.second.y).max(1.0);
    let next_state = mux::mux2(
        active,
        TouchPairState {
            mode: TouchPairMode::TwoFingerCandidate,
            first_pointer_id: input.first.pointer_id,
            second_pointer_id: input.second.pointer_id,
            first_start_x: input.first.x,
            first_start_y: input.first.y,
            second_start_x: input.second.x,
            second_start_y: input.second.y,
            start_distance: dist,
            start_mid_x: mid_x,
            start_mid_y: mid_y,
            last_mid_x: mid_x,
            last_mid_y: mid_y,
            last_scale_ratio: 1.0,
            started_at_ms: input.time_ms,
            move_count: mux::mux2(input.skip_observe, TWO_FINGER_OBSERVE_MOVES, 0),
            upgraded_from_local_pan: input.skip_observe,
            committed: false,
        },
        TouchPairState::idle(),
    );
    Ok(TouchPairMoveOut {
        next_state,
        consumed: active,
        effect_kind: TouchPairLocalEffectKind::None,
        effect_pointer_id: input.first.pointer_id,
        delta_x: 0.0,
        delta_y: 0.0,
        scale_ratio: 1.0,
        anchor_x: mid_x,
        anchor_y: mid_y,
        commit: false,
        scroll_phase: TouchScrollPhase::None,
        scroll_mid_x: mid_x,
        scroll_mid_y: mid_y,
    })
}

fn empty_move_out(next_state: TouchPairState, consumed: bool) -> TouchPairMoveOut {
    TouchPairMoveOut {
        next_state,
        consumed,
        effect_kind: TouchPairLocalEffectKind::None,
        effect_pointer_id: next_state.first_pointer_id,
        delta_x: 0.0,
        delta_y: 0.0,
        scale_ratio: 1.0,
        anchor_x: next_state.last_mid_x,
        anchor_y: next_state.last_mid_y,
        commit: false,
        scroll_phase: TouchScrollPhase::None,
        scroll_mid_x: next_state.last_mid_x,
        scroll_mid_y: next_state.last_mid_y,
    }
}

fn check_local_pan_scroll_upgrade(
    state: TouchPairState,
    first: TouchPoint2D,
    second: TouchPoint2D,
    cumulative_mid_shift: f64,
) -> bool {
    let f_start = TouchPoint2D { x: state.first_start_x, y: state.first_start_y };
    let s_start = TouchPoint2D { x: state.second_start_x, y: state.second_start_y };
    let f_moved = (first.x - f_start.x).hypot(first.y - f_start.y) >= TWO_FINGER_SCROLL_DEADZONE_PX;
    let s_moved = (second.x - s_start.x).hypot(second.y - s_start.y) >= TWO_FINGER_SCROLL_DEADZONE_PX;
    let m_start = mux::mux2(f_moved, f_start, s_start);
    let m_curr = mux::mux2(f_moved, first, second);
    let ax = s_start.x - f_start.x;
    let ay = s_start.y - f_start.y;
    let axis_len = ax.hypot(ay).max(1.0);
    let mdx = m_curr.x - m_start.x;
    let mdy = m_curr.y - m_start.y;
    let parallel = (mdx * ax + mdy * ay).abs() / axis_len;
    let perp = (mdx * ay - mdy * ax).abs() / axis_len;
    logic::and(
        logic::and(state.upgraded_from_local_pan, f_moved != s_moved),
        logic::and(
            cumulative_mid_shift >= TWO_FINGER_SCROLL_MIN_MIDPOINT_PX,
            perp > parallel,
        ),
    )
}

pub fn resolve_touch_pair_pointer_move(
    policy: &TouchGesturesPolicy<'_>,
    input: TouchPairMoveIn,
) -> Result<TouchPairMoveOut, &'static str> {
    let s = input.state;
    let two_finger = is_two_finger_mode(s.mode);
    let ids_match = logic::and(
        cmp::eq(input.first.pointer_id, s.first_pointer_id),
        cmp::eq(input.second.pointer_id, s.second_pointer_id),
    );
    let first = TouchPoint2D { x: input.first.x, y: input.first.y };
    let second = TouchPoint2D { x: input.second.x, y: input.second.y };
    let f_start = TouchPoint2D { x: s.first_start_x, y: s.first_start_y };
    let s_start = TouchPoint2D { x: s.second_start_x, y: s.second_start_y };
    let mid = TouchPoint2D { x: (first.x + second.x) * 0.5, y: (first.y + second.y) * 0.5 };
    let dist = measure_two_finger_span(first, second).max(1.0);
    let scale_ratio = dist / s.start_distance.max(1.0);
    let mid_dx = mid.x - s.last_mid_x;
    let mid_dy = mid.y - s.last_mid_y;
    let mid_shift = mid_dx.hypot(mid_dy);
    let cum_mid_dx = mid.x - s.start_mid_x;
    let cum_mid_dy = mid.y - s.start_mid_y;
    let cum_mid_shift = cum_mid_dx.hypot(cum_mid_dy);
    let is_cand = cmp::eq(s.mode, TouchPairMode::TwoFingerCandidate);
    let should_observe = logic::and(
        logic::and(is_cand, !s.upgraded_from_local_pan),
        logic::and(
            (input.time_ms - s.started_at_ms) < TWO_FINGER_OBSERVE_MS,
            cmp::lt(s.move_count as u64, TWO_FINGER_OBSERVE_MOVES as u64),
        ),
    );
    let start_dx = resolve_touch_wheel_delta(
        cum_mid_dx,
        input.surface_width,
        input.source_width,
        input.scroll_fraction,
        input.invert_direction,
    );
    let start_dy = resolve_touch_wheel_delta(
        cum_mid_dy,
        input.surface_height,
        input.source_height,
        input.scroll_fraction,
        input.invert_direction,
    );
    let start_has_scroll = logic::or(start_dx != 0.0, start_dy != 0.0);
    let upgraded = logic::and(
        is_cand,
        logic::and(check_local_pan_scroll_upgrade(s, first, second, cum_mid_shift), start_has_scroll),
    );
    let pinch_ready = logic::and(
        input.pinch_enabled,
        logic::and(
            has_dominant_pinch_differential_motion(
                TouchPoint2D { x: s.start_mid_x, y: s.start_mid_y },
                mid,
                s.start_distance,
                dist,
            ),
            is_pinch_intent_pair(f_start, first, s_start, second, scale_ratio),
        ),
    );
    let coherent = has_coherent_two_finger_motion_intent(f_start, first, s_start, second);
    let enough_mid = cum_mid_shift >= TWO_FINGER_SCROLL_MIN_MIDPOINT_PX;
    let commit_pan = logic::and(enough_mid, logic::and(input.pan_enabled, coherent));
    let commit_scroll = logic::and(
        enough_mid,
        logic::and(logic::and(input.scroll_enabled, !input.pan_enabled), coherent),
    );
    let cand_mode = eval_rw_flag_decode(
        policy.candidate_commit_rows,
        [pinch_ready, commit_pan, commit_scroll],
        CANDIDATE_COMMIT_DECODE,
        "TOUCH_CANDIDATE_RULE_ERROR",
        "UNKNOWN_TOUCH_CANDIDATE_MODE",
    )?;
    let upd_dx = resolve_touch_wheel_delta(
        mid_dx,
        input.surface_width,
        input.source_width,
        input.scroll_fraction,
        input.invert_direction,
    );
    let upd_dy = resolve_touch_wheel_delta(
        mid_dy,
        input.surface_height,
        input.source_height,
        input.scroll_fraction,
        input.invert_direction,
    );
    let scroll_deadzone = logic::and(
        mid_shift < TWO_FINGER_SCROLL_DEADZONE_PX,
        (scale_ratio - 1.0).abs() < TWO_FINGER_PINCH_MIN_SCALE_RATIO,
    );
    let scroll_has_delta = logic::and(!scroll_deadzone, logic::or(upd_dx != 0.0, upd_dy != 0.0));
    let started_scroll_out = TouchPairMoveOut {
        next_state: TouchPairState {
            mode: TouchPairMode::TwoFingerScroll,
            last_mid_x: mid.x,
            last_mid_y: mid.y,
            committed: true,
            ..s
        },
        consumed: true,
        effect_kind: TouchPairLocalEffectKind::TwoFingerScrollStart,
        effect_pointer_id: s.first_pointer_id,
        delta_x: start_dx,
        delta_y: start_dy,
        scale_ratio: 1.0,
        anchor_x: mid.x,
        anchor_y: mid.y,
        commit: true,
        scroll_phase: TouchScrollPhase::Start,
        scroll_mid_x: mid.x,
        scroll_mid_y: mid.y,
    };
    let scroll_update_out = mux::mux2(
        scroll_deadzone,
        empty_move_out(s, true),
        TouchPairMoveOut {
            next_state: TouchPairState { last_mid_x: mid.x, last_mid_y: mid.y, ..s },
            consumed: true,
            effect_kind: mux::mux2(
                scroll_has_delta,
                TouchPairLocalEffectKind::TwoFingerScrollMove,
                TouchPairLocalEffectKind::None,
            ),
            effect_pointer_id: s.first_pointer_id,
            delta_x: upd_dx,
            delta_y: upd_dy,
            scale_ratio: 1.0,
            anchor_x: mid.x,
            anchor_y: mid.y,
            commit: false,
            scroll_phase: mux::mux2(scroll_has_delta, TouchScrollPhase::Update, TouchScrollPhase::None),
            scroll_mid_x: mid.x,
            scroll_mid_y: mid.y,
        },
    );
    let cand_out = mux::mux2(
        cmp::eq(cand_mode, TouchPairMode::Pinch),
        TouchPairMoveOut {
            next_state: TouchPairState {
                mode: TouchPairMode::Pinch,
                last_mid_x: mid.x,
                last_mid_y: mid.y,
                last_scale_ratio: scale_ratio,
                committed: true,
                ..s
            },
            consumed: true,
            effect_kind: TouchPairLocalEffectKind::PinchMove,
            effect_pointer_id: s.first_pointer_id,
            delta_x: 0.0,
            delta_y: 0.0,
            scale_ratio,
            anchor_x: mid.x,
            anchor_y: mid.y,
            commit: true,
            scroll_phase: TouchScrollPhase::None,
            scroll_mid_x: mid.x,
            scroll_mid_y: mid.y,
        },
        mux::mux2(
            cmp::eq(cand_mode, TouchPairMode::TwoFingerPan),
            TouchPairMoveOut {
                next_state: TouchPairState {
                    mode: TouchPairMode::TwoFingerPan,
                    last_mid_x: mid.x,
                    last_mid_y: mid.y,
                    committed: true,
                    ..s
                },
                consumed: true,
                effect_kind: TouchPairLocalEffectKind::LocalPanStart,
                effect_pointer_id: s.first_pointer_id,
                delta_x: 0.0,
                delta_y: 0.0,
                scale_ratio: 1.0,
                anchor_x: mid.x,
                anchor_y: mid.y,
                commit: true,
                scroll_phase: TouchScrollPhase::None,
                scroll_mid_x: mid.x,
                scroll_mid_y: mid.y,
            },
            mux::mux2(
                cmp::eq(cand_mode, TouchPairMode::TwoFingerScroll),
                started_scroll_out,
                empty_move_out(TouchPairState { last_mid_x: mid.x, last_mid_y: mid.y, ..s }, true),
            ),
        ),
    );
    let active_out = mux::mux2(
        should_observe,
        empty_move_out(
            TouchPairState {
                last_mid_x: mid.x,
                last_mid_y: mid.y,
                move_count: s.move_count.saturating_add(1),
                ..s
            },
            true,
        ),
        mux::mux2(
            upgraded,
            started_scroll_out,
            mux::mux2(
                cmp::eq(s.mode, TouchPairMode::TwoFingerScroll),
                scroll_update_out,
                mux::mux2(
                    cmp::eq(s.mode, TouchPairMode::TwoFingerPan),
                    TouchPairMoveOut {
                        next_state: TouchPairState { last_mid_x: mid.x, last_mid_y: mid.y, ..s },
                        consumed: true,
                        effect_kind: TouchPairLocalEffectKind::LocalPanMove,
                        effect_pointer_id: s.first_pointer_id,
                        delta_x: cum_mid_dx,
                        delta_y: cum_mid_dy,
                        scale_ratio: 1.0,
                        anchor_x: mid.x,
                        anchor_y: mid.y,
                        commit: false,
                        scroll_phase: TouchScrollPhase::None,
                        scroll_mid_x: mid.x,
                        scroll_mid_y: mid.y,
                    },
                    mux::mux2(
                        cmp::eq(s.mode, TouchPairMode::Pinch),
                        TouchPairMoveOut {
                            next_state: TouchPairState { last_scale_ratio: scale_ratio, ..s },
                            consumed: true,
                            effect_kind: TouchPairLocalEffectKind::PinchMove,
                            effect_pointer_id: s.first_pointer_id,
                            delta_x: 0.0,
                            delta_y: 0.0,
                            scale_ratio,
                            anchor_x: mid.x,
                            anchor_y: mid.y,
                            commit: false,
                            scroll_phase: TouchScrollPhase::None,
                            scroll_mid_x: mid.x,
                            scroll_mid_y: mid.y,
                        },
                        cand_out,
                    ),
                ),
            ),
        ),
    );
    Ok(mux::mux2(
        !two_finger,
        empty_move_out(s, false),
        mux::mux2(!ids_match, empty_move_out(TouchPairState::idle(), true), active_out),
    ))
}

pub fn resolve_touch_pair_pointer_up(
    policy: &TouchGesturesPolicy<'_>,
    input: TouchPairUpIn,
) -> Result<TouchPairUpOut, &'static str> {
    let s = input.state;
    let two_finger = is_two_finger_mode(s.mode);
    let lifted_ok = logic::or(
        cmp::eq(input.first.pointer_id, s.first_pointer_id),
        cmp::eq(input.second.pointer_id, s.second_pointer_id),
    );
    let f_drift = (input.first.x - s.first_start_x).hypot(input.first.y - s.first_start_y);
    let s_drift = (input.second.x - s.second_start_x).hypot(input.second.y - s.second_start_y);
    let mid_x = (input.first.x + input.second.x) * 0.5;
    let mid_y = (input.first.y + input.second.y) * 0.5;
    let mid_drift = (mid_x - s.start_mid_x).hypot(mid_y - s.start_mid_y);
    let curr_dist = (input.first.x - input.second.x).hypot(input.first.y - input.second.y).max(1.0);
    let scale_delta = (curr_dist / s.start_distance.max(1.0) - 1.0).abs();
    let within_drift = logic::and(
        logic::and(f_drift <= TWO_FINGER_TAP_MAX_DRIFT_PX, s_drift <= TWO_FINGER_TAP_MAX_DRIFT_PX),
        logic::and(
            mid_drift <= TWO_FINGER_TAP_MAX_DRIFT_PX,
            scale_delta <= TWO_FINGER_TAP_MAX_SCALE_DELTA,
        ),
    );
    let elapsed_ms = (input.time_ms - s.started_at_ms).max(0.0);
    let tap_action = decide_two_finger_tap_action(
        policy,
        TwoFingerTapFactsIn {
            is_candidate_mode: cmp::eq(s.mode, TouchPairMode::TwoFingerCandidate),
            upgraded_from_local_pan: s.upgraded_from_local_pan,
            right_click_enabled: input.right_click_enabled,
            within_duration: elapsed_ms <= TWO_FINGER_TAP_MAX_MS,
            within_drift,
        },
    )?;
    let emit_right_click = logic::and(
        lifted_ok,
        cmp::eq(tap_action, TwoFingerTapAction::EmitRightClick),
    );
    let effect_kind = mux::mux2(
        cmp::eq(s.mode, TouchPairMode::TwoFingerScroll),
        TouchPairLocalEffectKind::TwoFingerScrollEnd,
        mux::mux2(
            cmp::eq(s.mode, TouchPairMode::TwoFingerPan),
            TouchPairLocalEffectKind::LocalPanEnd,
            mux::mux2(
                cmp::eq(s.mode, TouchPairMode::Pinch),
                TouchPairLocalEffectKind::PinchEnd,
                TouchPairLocalEffectKind::None,
            ),
        ),
    );
    let next_state = mux::mux_opt_lazy(
        input.remaining,
        |rem| {
            let next_mode = mux::mux2(
                !rem.is_touch,
                TouchPairMode::Idle,
                mux::mux2(
                    input.remaining_local_pan,
                    TouchPairMode::LocalPan,
                    TouchPairMode::ActionPending,
                ),
            );
            TouchPairState {
                mode: next_mode,
                first_pointer_id: rem.pointer_id,
                first_start_x: rem.x,
                first_start_y: rem.y,
                last_mid_x: rem.x,
                last_mid_y: rem.y,
                started_at_ms: input.time_ms,
                committed: false,
                ..TouchPairState::idle()
            }
        },
        TouchPairState::idle,
    );
    Ok(mux::mux2(
        !two_finger,
        TouchPairUpOut {
            next_state: TouchPairState::idle(),
            consumed: false,
            effect_kind: TouchPairLocalEffectKind::None,
            effect_pointer_id: s.first_pointer_id,
            scale_ratio: 1.0,
            emit_right_click: false,
            tap_mid_x: s.start_mid_x,
            tap_mid_y: s.start_mid_y,
        },
        TouchPairUpOut {
            next_state: mux::mux2(lifted_ok, next_state, TouchPairState::idle()),
            consumed: true,
            effect_kind: mux::mux2(lifted_ok, effect_kind, TouchPairLocalEffectKind::None),
            effect_pointer_id: s.first_pointer_id,
            scale_ratio: s.last_scale_ratio,
            emit_right_click,
            tap_mid_x: s.start_mid_x,
            tap_mid_y: s.start_mid_y,
        },
    ))
}

pub fn resolve_image_viewer_touch_start(
    policy: &TouchGesturesPolicy<'_>,
    touches: &[TouchPoint2D],
    scale: f64,
    pan_x: f64,
    pan_y: f64,
    allow_single_finger_pan: bool,
) -> Result<Option<ImageViewerTouchSession>, &'static str> {
    let mode = eval_rw_flag_decode(
        policy.viewer_start_rows,
        [
            cmp::ge(touches.len() as u64, 2),
            cmp::eq(touches.len() as u64, 1),
            allow_single_finger_pan,
        ],
        IMAGE_VIEWER_START_DECODE,
        "IMAGE_VIEWER_START_RULE_ERROR",
        "UNKNOWN_IMAGE_VIEWER_START_MODE",
    )?;
    let t0 = touches.first().copied().unwrap_or(TouchPoint2D { x: 0.0, y: 0.0 });
    let t1 = touches.get(1).copied().unwrap_or(t0);
    Ok(mux::mux2(
        cmp::eq(mode, ImageViewerTouchMode::Pinch),
        Some(ImageViewerTouchSession {
            mode: ImageViewerTouchMode::Pinch,
            start_dist: measure_two_finger_span(t0, t1),
            start_scale: scale,
            start_x: (t0.x + t1.x) * 0.5,
            start_y: (t0.y + t1.y) * 0.5,
            start_pan_x: pan_x,
            start_pan_y: pan_y,
        }),
        mux::mux2(
            cmp::eq(mode, ImageViewerTouchMode::Pan),
            Some(ImageViewerTouchSession {
                mode: ImageViewerTouchMode::Pan,
                start_dist: 0.0,
                start_scale: scale,
                start_x: t0.x,
                start_y: t0.y,
                start_pan_x: pan_x,
                start_pan_y: pan_y,
            }),
            None,
        ),
    ))
}

pub fn resolve_image_viewer_touch_move(
    policy: &TouchGesturesPolicy<'_>,
    session: Option<ImageViewerTouchSession>,
    touches: &[TouchPoint2D],
    can_pan: bool,
) -> Result<ImageViewerTouchMoveEffect, &'static str> {
    mux::mux_opt_lazy(
        session,
        |sess| {
            let mode = eval_rw_flag_decode(
                policy.viewer_move_rows,
                [
                    cmp::eq(sess.mode, ImageViewerTouchMode::Pinch),
                    cmp::ge(touches.len() as u64, 2),
                    sess.start_dist > 0.0,
                    logic::and(
                        cmp::eq(sess.mode, ImageViewerTouchMode::Pan),
                        cmp::eq(touches.len() as u64, 1),
                    ),
                    can_pan,
                ],
                IMAGE_VIEWER_START_DECODE,
                "IMAGE_VIEWER_MOVE_RULE_ERROR",
                "UNKNOWN_IMAGE_VIEWER_MOVE_MODE",
            )?;
            let t0 = touches.first().copied().unwrap_or(TouchPoint2D { x: 0.0, y: 0.0 });
            let t1 = touches.get(1).copied().unwrap_or(t0);
            let dist = measure_two_finger_span(t0, t1);
            let zoom_effect = mux::mux2(
                dist > 0.0,
                ImageViewerTouchMoveEffect::Zoom {
                    raw_scale: sess.start_scale * (dist / sess.start_dist.max(f64::MIN_POSITIVE)),
                },
                ImageViewerTouchMoveEffect::None,
            );
            let pan_effect = ImageViewerTouchMoveEffect::Pan {
                next_pan_x: sess.start_pan_x + (t0.x - sess.start_x),
                next_pan_y: sess.start_pan_y + (t0.y - sess.start_y),
                scale: sess.start_scale,
            };
            Ok(mux::mux2(
                cmp::eq(mode, ImageViewerTouchMode::Pinch),
                zoom_effect,
                mux::mux2(
                    cmp::eq(mode, ImageViewerTouchMode::Pan),
                    pan_effect,
                    ImageViewerTouchMoveEffect::None,
                ),
            ))
        },
        || Ok(ImageViewerTouchMoveEffect::None),
    )
}

pub fn resolve_attachment_batch_download_action(
    policy: &TouchGesturesPolicy<'_>,
    has_original_url: bool,
    can_fetch: bool,
) -> Result<AttachmentBatchDownloadAction, &'static str> {
    eval_rw_flag_decode(
        policy.batch_download_rows,
        [has_original_url, can_fetch],
        BATCH_DOWNLOAD_DECODE,
        "ATTACHMENT_BATCH_DOWNLOAD_RULE_ERROR",
        "UNKNOWN_BATCH_DOWNLOAD_ACTION",
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(id: i32, x: f64, y: f64) -> TouchPairSample {
        TouchPairSample { pointer_id: id, is_touch: true, x, y }
    }

    #[test]
    fn two_finger_tap_and_table_swap() {
        let base = TwoFingerTapFactsIn {
            is_candidate_mode: true,
            upgraded_from_local_pan: false,
            right_click_enabled: true,
            within_duration: true,
            within_drift: true,
        };
        assert_eq!(
            decide_two_finger_tap_action(&DEFAULT_TOUCH_GESTURES_POLICY, base).unwrap(),
            TwoFingerTapAction::EmitRightClick
        );
        assert_eq!(
            decide_two_finger_tap_action(
                &DEFAULT_TOUCH_GESTURES_POLICY,
                TwoFingerTapFactsIn { within_drift: false, ..base },
            )
            .unwrap(),
            TwoFingerTapAction::None
        );
        const SWAPPED: &[FlagRow<u16, 5>] = &[
            FlagRow { when: [NOT, ANY, ANY, ANY, ANY], out: TwoFingerTapAction::None as u16 },
            FlagRow { when: [IS, IS, ANY, ANY, ANY], out: TwoFingerTapAction::None as u16 },
            FlagRow { when: [IS, NOT, NOT, ANY, ANY], out: TwoFingerTapAction::None as u16 },
            FlagRow { when: [IS, NOT, IS, NOT, ANY], out: TwoFingerTapAction::None as u16 },
            FlagRow { when: [IS, NOT, IS, IS, NOT], out: TwoFingerTapAction::None as u16 },
            FlagRow { when: [IS, NOT, IS, IS, IS], out: TwoFingerTapAction::None as u16 },
        ];
        let mut pol = DEFAULT_TOUCH_GESTURES_POLICY;
        pol.tap_rows = SWAPPED;
        assert_eq!(decide_two_finger_tap_action(&pol, base).unwrap(), TwoFingerTapAction::None);
    }

    #[test]
    fn touch_pair_down_pinch_and_tap_up_flow() {
        let down = resolve_touch_pair_pointer_down(
            &DEFAULT_TOUCH_GESTURES_POLICY,
            TouchPairDownIn {
                first: sample(1, 100.0, 100.0),
                second: sample(2, 200.0, 100.0),
                time_ms: 0.0,
                pinch_enabled: true,
                scroll_enabled: true,
                skip_observe: false,
            },
        )
        .unwrap();
        assert!(down.consumed);
        assert_eq!(down.next_state.mode, TouchPairMode::TwoFingerCandidate);

        // Quick tap up emits right click.
        let up = resolve_touch_pair_pointer_up(
            &DEFAULT_TOUCH_GESTURES_POLICY,
            TouchPairUpIn {
                state: down.next_state,
                first: sample(1, 102.0, 101.0),
                second: sample(2, 199.0, 100.0),
                remaining: None,
                time_ms: 120.0,
                remaining_local_pan: false,
                right_click_enabled: true,
            },
        )
        .unwrap();
        assert!(up.emit_right_click);
        assert_eq!(up.next_state.mode, TouchPairMode::Idle);

        // First move within observe window stays candidate.
        let obs = resolve_touch_pair_pointer_move(
            &DEFAULT_TOUCH_GESTURES_POLICY,
            TouchPairMoveIn {
                state: down.next_state,
                first: sample(1, 90.0, 100.0),
                second: sample(2, 210.0, 100.0),
                time_ms: 40.0,
                surface_width: 400.0,
                surface_height: 800.0,
                source_width: 1200.0,
                source_height: 2400.0,
                scroll_fraction: 0.25,
                invert_direction: false,
                pinch_enabled: true,
                scroll_enabled: true,
                pan_enabled: false,
            },
        )
        .unwrap();
        assert_eq!(obs.next_state.mode, TouchPairMode::TwoFingerCandidate);
        assert_eq!(obs.next_state.move_count, 1);

        // Second anti-parallel move commits pinch.
        let pinch = resolve_touch_pair_pointer_move(
            &DEFAULT_TOUCH_GESTURES_POLICY,
            TouchPairMoveIn {
                state: obs.next_state,
                first: sample(1, 60.0, 100.0),
                second: sample(2, 240.0, 100.0),
                time_ms: 80.0,
                surface_width: 400.0,
                surface_height: 800.0,
                source_width: 1200.0,
                source_height: 2400.0,
                scroll_fraction: 0.25,
                invert_direction: false,
                pinch_enabled: true,
                scroll_enabled: true,
                pan_enabled: false,
            },
        )
        .unwrap();
        assert_eq!(pinch.next_state.mode, TouchPairMode::Pinch);
        assert_eq!(pinch.effect_kind, TouchPairLocalEffectKind::PinchMove);
        assert!(pinch.commit);
    }

    #[test]
    fn touch_wheel_delta_handles_non_positive_and_nan_visible_size_without_panic() {
        assert_eq!(resolve_touch_wheel_delta(24.0, 400.0, 0.0, 0.5, false), 0.0);
        assert_eq!(resolve_touch_wheel_delta(24.0, 400.0, -10.0, 0.5, false), 0.0);
        assert_eq!(resolve_touch_wheel_delta(24.0, 400.0, f64::NAN, 0.5, false), 0.0);
        assert_eq!(resolve_touch_wheel_delta(f64::NAN, 400.0, 800.0, 0.5, false), 0.0);
    }

    #[test]
    fn image_viewer_touch_and_batch_download() {
        let two = [TouchPoint2D { x: 0.0, y: 0.0 }, TouchPoint2D { x: 3.0, y: 4.0 }];
        assert!((measure_two_finger_span(two[0], two[1]) - 5.0).abs() < 1e-9);

        let sess = resolve_image_viewer_touch_start(
            &DEFAULT_TOUCH_GESTURES_POLICY,
            &two,
            2.0,
            10.0,
            20.0,
            true,
        )
        .unwrap()
        .unwrap();
        assert_eq!(sess.mode, ImageViewerTouchMode::Pinch);

        let zoomed = resolve_image_viewer_touch_move(
            &DEFAULT_TOUCH_GESTURES_POLICY,
            Some(sess),
            &[TouchPoint2D { x: 0.0, y: 0.0 }, TouchPoint2D { x: 6.0, y: 8.0 }],
            true,
        )
        .unwrap();
        assert_eq!(zoomed, ImageViewerTouchMoveEffect::Zoom { raw_scale: 4.0 });

        let pan_sess = resolve_image_viewer_touch_start(
            &DEFAULT_TOUCH_GESTURES_POLICY,
            &[TouchPoint2D { x: 10.0, y: 20.0 }],
            1.5,
            5.0,
            6.0,
            true,
        )
        .unwrap()
        .unwrap();
        let panned = resolve_image_viewer_touch_move(
            &DEFAULT_TOUCH_GESTURES_POLICY,
            Some(pan_sess),
            &[TouchPoint2D { x: 15.0, y: 28.0 }],
            true,
        )
        .unwrap();
        assert_eq!(
            panned,
            ImageViewerTouchMoveEffect::Pan { next_pan_x: 10.0, next_pan_y: 14.0, scale: 1.5 }
        );

        assert_eq!(
            resolve_attachment_batch_download_action(&DEFAULT_TOUCH_GESTURES_POLICY, true, false).unwrap(),
            AttachmentBatchDownloadAction::SaveReady
        );
        assert_eq!(
            resolve_attachment_batch_download_action(&DEFAULT_TOUCH_GESTURES_POLICY, false, true).unwrap(),
            AttachmentBatchDownloadAction::FetchOriginal
        );
        assert_eq!(
            resolve_attachment_batch_download_action(&DEFAULT_TOUCH_GESTURES_POLICY, false, false).unwrap(),
            AttachmentBatchDownloadAction::Skip
        );
    }
}
