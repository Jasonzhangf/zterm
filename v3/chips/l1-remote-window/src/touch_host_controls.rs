// @chip:circuit-pure
//! Pure platform-neutral touch-screen host control, launch policy, aspect ratio,
//! and synthetic pointer sequence chips.
//! Zero I/O, zero platform names, zero handwritten control flow outside `#[cfg(test)]`.

use pipeline_runtime::operators::{
    flag_lut::{FlagRow, ANY, IS, NOT},
    logic, mux,
};

use crate::virtual_controls::eval_rw_flag_decode;

pub const TOUCH_HOST_CONTROLS_CHIP_ID: &str = "l1.remote_window.touch_host_controls";

pub const DEFAULT_TOUCH_FLOATING_ASPECT_RATIO: f64 = 9.0 / 19.5;
pub const DEFAULT_DESKTOP_FLOATING_ASPECT_RATIO: f64 = 16.0 / 10.0;
pub const DEFAULT_MOBILE_ASPECT_RATIO: f64 = 9.0 / 16.0;

pub const DEFAULT_MOBILE_TARGET_KINDS: &[&str] = &["mobile-display"];
pub const DEFAULT_MOBILE_COORD_SPACES: &[&str] = &["mobile-display-px"];
pub const DEFAULT_TOUCH_CAPABILITIES: &[&str] = &["touch-host"];

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TouchStreamLaunchMode {
    Tab = 0,
    FloatingWindow = 1,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TouchFullscreenChromeMode {
    None = 0,
    ImmersiveThreeButton = 1,
    StandardQuickbar = 2,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VirtualPointerPhase {
    Down = 0,
    Move = 1,
    Up = 2,
}

// Facts: [is_touch_target]
// @table:decisions id=zterm_v3_l1_remote_window.touch_launch_policy hit=unique
pub const TOUCH_STREAM_LAUNCH_POLICY_ROWS: &[FlagRow<u16, 1>] = &[
    FlagRow { when: [IS], out: TouchStreamLaunchMode::FloatingWindow as u16 },
    FlagRow { when: [NOT], out: TouchStreamLaunchMode::Tab as u16 },
];

const LAUNCH_MODE_DECODE: &[(u16, TouchStreamLaunchMode)] = &[
    (TouchStreamLaunchMode::Tab as u16, TouchStreamLaunchMode::Tab),
    (TouchStreamLaunchMode::FloatingWindow as u16, TouchStreamLaunchMode::FloatingWindow),
];

// Facts: [is_mobile_target, pip_active, immersive_fullscreen]
// @table:decisions id=zterm_v3_l1_remote_window.touch_chrome_mode hit=unique
pub const TOUCH_FULLSCREEN_CHROME_MODE_ROWS: &[FlagRow<u16, 3>] = &[
    FlagRow { when: [NOT, ANY, ANY], out: TouchFullscreenChromeMode::None as u16 },
    FlagRow { when: [IS, IS, ANY], out: TouchFullscreenChromeMode::None as u16 },
    FlagRow { when: [IS, NOT, IS], out: TouchFullscreenChromeMode::ImmersiveThreeButton as u16 },
    FlagRow { when: [IS, NOT, NOT], out: TouchFullscreenChromeMode::StandardQuickbar as u16 },
];

const CHROME_MODE_DECODE: &[(u16, TouchFullscreenChromeMode)] = &[
    (TouchFullscreenChromeMode::None as u16, TouchFullscreenChromeMode::None),
    (TouchFullscreenChromeMode::ImmersiveThreeButton as u16, TouchFullscreenChromeMode::ImmersiveThreeButton),
    (TouchFullscreenChromeMode::StandardQuickbar as u16, TouchFullscreenChromeMode::StandardQuickbar),
];

#[derive(Debug, Clone, Copy)]
pub struct TouchHostControlsPolicy<'a> {
    pub mobile_target_kinds: &'a [&'a str],
    pub mobile_coord_spaces: &'a [&'a str],
    pub touch_capabilities: &'a [&'a str],
    pub launch_rows: &'a [FlagRow<u16, 1>],
    pub chrome_rows: &'a [FlagRow<u16, 3>],
    pub touch_aspect_ratio: f64,
    pub desktop_aspect_ratio: f64,
}

pub const DEFAULT_TOUCH_HOST_CONTROLS_POLICY: TouchHostControlsPolicy<'static> =
    TouchHostControlsPolicy {
        mobile_target_kinds: DEFAULT_MOBILE_TARGET_KINDS,
        mobile_coord_spaces: DEFAULT_MOBILE_COORD_SPACES,
        touch_capabilities: DEFAULT_TOUCH_CAPABILITIES,
        launch_rows: TOUCH_STREAM_LAUNCH_POLICY_ROWS,
        chrome_rows: TOUCH_FULLSCREEN_CHROME_MODE_ROWS,
        touch_aspect_ratio: DEFAULT_TOUCH_FLOATING_ASPECT_RATIO,
        desktop_aspect_ratio: DEFAULT_DESKTOP_FLOATING_ASPECT_RATIO,
    };

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TouchStreamLaunchPolicyOut {
    pub show_floating_option: bool,
    pub recommended_launch_mode: TouchStreamLaunchMode,
    pub default_aspect_ratio: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct VirtualPinchParamsIn {
    pub center_norm_x: f64,
    pub center_norm_y: f64,
    pub start_spread: f64,
    pub end_spread: f64,
    pub steps: Option<i64>,
    pub base_pointer_id: Option<i64>,
    pub viewport_width: Option<f64>,
    pub viewport_height: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DragSwipeParamsIn {
    pub start_norm_x: f64,
    pub start_norm_y: f64,
    pub end_norm_x: f64,
    pub end_norm_y: f64,
    pub steps: Option<i64>,
    pub pointer_id: Option<i64>,
    pub viewport_width: Option<f64>,
    pub viewport_height: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct VirtualPointerEventOut {
    pub phase: VirtualPointerPhase,
    pub pointer_id: i64,
    pub button_left: bool,
    pub buttons: u8,
    pub x: f64,
    pub y: f64,
    pub normalized_x: f64,
    pub normalized_y: f64,
}

const _: () = assert!(core::mem::size_of::<TouchStreamLaunchPolicyOut>() <= 128);
const _: () = assert!(core::mem::size_of::<VirtualPinchParamsIn>() <= 128);
const _: () = assert!(core::mem::size_of::<DragSwipeParamsIn>() <= 128);
const _: () = assert!(core::mem::size_of::<VirtualPointerEventOut>() <= 128);

fn clamp_unit(v: f64) -> f64 {
    mux::mux2(v.is_finite(), v.clamp(0.0, 1.0), 0.0)
}

fn positive_or(v: Option<f64>, fallback: f64) -> f64 {
    v.filter(|n| logic::and(n.is_finite(), *n > 0.0)).unwrap_or(fallback)
}

fn norm_steps(steps: Option<i64>, fallback: usize) -> usize {
    steps.map(|s| s.max(1) as usize).unwrap_or(fallback).max(1)
}

fn build_pointer_event(
    phase: VirtualPointerPhase,
    pointer_id: i64,
    norm_x: f64,
    norm_y: f64,
    vp_w: f64,
    vp_h: f64,
) -> VirtualPointerEventOut {
    let nx = clamp_unit(norm_x);
    let ny = clamp_unit(norm_y);
    let active = phase != VirtualPointerPhase::Up;
    VirtualPointerEventOut {
        phase,
        pointer_id,
        button_left: active,
        buttons: mux::mux2(active, 1u8, 0u8),
        x: nx * vp_w,
        y: ny * vp_h,
        normalized_x: nx,
        normalized_y: ny,
    }
}

pub fn is_mobile_remote_target(
    policy: &TouchHostControlsPolicy<'_>,
    video_kind: Option<&str>,
    coord_space: Option<&str>,
) -> bool {
    let kind_hit = video_kind
        .map(|k| policy.mobile_target_kinds.iter().any(|cand| cand.eq_ignore_ascii_case(k.trim())))
        .unwrap_or(false);
    let space_hit = coord_space
        .map(|s| policy.mobile_coord_spaces.iter().any(|cand| cand.eq_ignore_ascii_case(s.trim())))
        .unwrap_or(false);
    logic::or(kind_hit, space_hit)
}

pub fn is_touch_screen_host_or_target(
    policy: &TouchHostControlsPolicy<'_>,
    host_capabilities: &[&str],
    video_kind: Option<&str>,
    coord_space: Option<&str>,
) -> bool {
    let cap_hit = host_capabilities.iter().any(|cap| {
        let trimmed = cap.trim();
        policy.touch_capabilities.iter().any(|cand| cand.eq_ignore_ascii_case(trimmed))
    });
    logic::or(cap_hit, is_mobile_remote_target(policy, video_kind, coord_space))
}

pub fn resolve_touch_stream_launch_policy(
    policy: &TouchHostControlsPolicy<'_>,
    is_touch_target: bool,
) -> Result<TouchStreamLaunchPolicyOut, &'static str> {
    let mode = eval_rw_flag_decode(
        policy.launch_rows,
        [is_touch_target],
        LAUNCH_MODE_DECODE,
        "TOUCH_LAUNCH_POLICY_ERROR",
        "UNKNOWN_TOUCH_LAUNCH_MODE",
    )?;
    let is_floating = mode == TouchStreamLaunchMode::FloatingWindow;
    Ok(TouchStreamLaunchPolicyOut {
        show_floating_option: is_floating,
        recommended_launch_mode: mode,
        default_aspect_ratio: mux::mux2(is_floating, policy.touch_aspect_ratio, policy.desktop_aspect_ratio),
    })
}

pub fn resolve_touch_fullscreen_chrome_mode(
    policy: &TouchHostControlsPolicy<'_>,
    is_mobile_target: bool,
    pip_active: bool,
    immersive_fullscreen: bool,
) -> Result<TouchFullscreenChromeMode, &'static str> {
    eval_rw_flag_decode(
        policy.chrome_rows,
        [is_mobile_target, pip_active, immersive_fullscreen],
        CHROME_MODE_DECODE,
        "TOUCH_CHROME_MODE_ERROR",
        "UNKNOWN_TOUCH_CHROME_MODE",
    )
}

pub fn resolve_mobile_stage_aspect_ratio(
    source_pixel_width: Option<f64>,
    source_pixel_height: Option<f64>,
    bound_width: Option<f64>,
    bound_height: Option<f64>,
    rotation_deg: u16,
) -> f64 {
    let src_w = positive_or(source_pixel_width, 0.0);
    let src_h = positive_or(source_pixel_height, 0.0);
    let b_w = positive_or(bound_width, 0.0);
    let b_h = positive_or(bound_height, 0.0);
    let use_src = logic::and(src_w > 0.0, src_h > 0.0);
    let raw_w = mux::mux2(use_src, src_w, b_w);
    let raw_h = mux::mux2(use_src, src_h, b_h);
    let has_dims = logic::and(raw_w > 0.0, raw_h > 0.0);
    let swap_axes = logic::or(rotation_deg == 90, rotation_deg == 270);
    let width = mux::mux2(has_dims, mux::mux2(swap_axes, raw_h, raw_w), mux::mux2(swap_axes, 16.0, 9.0));
    let height = mux::mux2(has_dims, mux::mux2(swap_axes, raw_w, raw_h), mux::mux2(swap_axes, 9.0, 16.0));
    let ratio = width / height.max(1.0);
    mux::mux2(logic::and(ratio.is_finite(), ratio > 0.0), ratio, DEFAULT_MOBILE_ASPECT_RATIO)
}

pub fn build_virtual_pinch_pointer_events(params: VirtualPinchParamsIn) -> Vec<VirtualPointerEventOut> {
    let steps = norm_steps(params.steps, 6);
    let base_id = params.base_pointer_id.unwrap_or(10);
    let vp_w = positive_or(params.viewport_width, 1.0);
    let vp_h = positive_or(params.viewport_height, 1.0);
    let cx = clamp_unit(params.center_norm_x);
    let cy = clamp_unit(params.center_norm_y);
    let start_half = mux::mux2(params.start_spread.is_finite(), params.start_spread.max(0.0), 0.0) * 0.5;
    let end_half = mux::mux2(params.end_spread.is_finite(), params.end_spread.max(0.0), 0.0) * 0.5;
    let push_pair = |phase: VirtualPointerPhase, half: f64| {
        [
            build_pointer_event(phase, base_id, cx - half, cy, vp_w, vp_h),
            build_pointer_event(phase, base_id.saturating_add(1), cx + half, cy, vp_w, vp_h),
        ]
    };
    let mut events = Vec::with_capacity((steps + 2) * 2);
    events.extend(push_pair(VirtualPointerPhase::Down, start_half));
    events.extend(
        (1..=steps).flat_map(|idx| {
            let t = (idx as f64) / (steps as f64);
            let spread = start_half + (end_half - start_half) * t;
            push_pair(VirtualPointerPhase::Move, spread)
        }),
    );
    events.extend(push_pair(VirtualPointerPhase::Up, end_half));
    events
}

pub fn build_drag_swipe_pointer_events(params: DragSwipeParamsIn) -> Vec<VirtualPointerEventOut> {
    let steps = norm_steps(params.steps, 6);
    let pointer_id = params.pointer_id.unwrap_or(1);
    let vp_w = positive_or(params.viewport_width, 1.0);
    let vp_h = positive_or(params.viewport_height, 1.0);
    let sx = clamp_unit(params.start_norm_x);
    let sy = clamp_unit(params.start_norm_y);
    let ex = clamp_unit(params.end_norm_x);
    let ey = clamp_unit(params.end_norm_y);
    let mut events = Vec::with_capacity(steps + 2);
    events.push(build_pointer_event(VirtualPointerPhase::Down, pointer_id, sx, sy, vp_w, vp_h));
    events.extend((1..=steps).map(|idx| {
        let t = (idx as f64) / (steps as f64);
        build_pointer_event(
            VirtualPointerPhase::Move,
            pointer_id,
            sx + (ex - sx) * t,
            sy + (ey - sy) * t,
            vp_w,
            vp_h,
        )
    }));
    events.push(build_pointer_event(VirtualPointerPhase::Up, pointer_id, ex, ey, vp_w, vp_h));
    events
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn target_detection_aspect_ratio_and_launch_policy() {
        let p = &DEFAULT_TOUCH_HOST_CONTROLS_POLICY;
        assert!(is_mobile_remote_target(p, Some("mobile-display"), None));
        assert!(is_mobile_remote_target(p, None, Some("mobile-display-px")));
        assert!(!is_mobile_remote_target(p, Some("app-window"), Some("desktop-px")));
        assert!(is_touch_screen_host_or_target(p, &["TOUCH-HOST"], None, None));
        assert!(!is_touch_screen_host_or_target(p, &["codec:h264"], Some("display"), None));

        assert!((resolve_mobile_stage_aspect_ratio(Some(1080.0), Some(2400.0), None, None, 0) - 1080.0 / 2400.0).abs() < 1e-6);
        assert!((resolve_mobile_stage_aspect_ratio(Some(1080.0), Some(2400.0), None, None, 90) - 2400.0 / 1080.0).abs() < 1e-6);
        assert!((resolve_mobile_stage_aspect_ratio(None, None, None, None, 90) - 16.0 / 9.0).abs() < 1e-6);

        let touch = resolve_touch_stream_launch_policy(p, true).unwrap();
        assert!(touch.show_floating_option);
        assert_eq!(touch.recommended_launch_mode, TouchStreamLaunchMode::FloatingWindow);
        let desktop = resolve_touch_stream_launch_policy(p, false).unwrap();
        assert!(!desktop.show_floating_option);
        assert_eq!(desktop.recommended_launch_mode, TouchStreamLaunchMode::Tab);

        assert_eq!(resolve_touch_fullscreen_chrome_mode(p, true, false, true).unwrap(), TouchFullscreenChromeMode::ImmersiveThreeButton);
        assert_eq!(resolve_touch_fullscreen_chrome_mode(p, true, true, true).unwrap(), TouchFullscreenChromeMode::None);
    }

    #[test]
    fn pointer_sequences_and_table_swap() {
        let pinch = build_virtual_pinch_pointer_events(VirtualPinchParamsIn {
            center_norm_x: 0.5, center_norm_y: 0.5, start_spread: 0.2, end_spread: 1.4,
            steps: Some(3), base_pointer_id: Some(20), viewport_width: None, viewport_height: None,
        });
        assert_eq!(pinch.len(), 10);
        assert_eq!((pinch[0].pointer_id, pinch[1].pointer_id, pinch[8].normalized_x, pinch[9].normalized_x), (20, 21, 0.0, 1.0));

        let swipe = build_drag_swipe_pointer_events(DragSwipeParamsIn {
            start_norm_x: 0.5, start_norm_y: 1.2, end_norm_x: 0.5, end_norm_y: -0.1,
            steps: Some(4), pointer_id: Some(7), viewport_width: Some(1000.0), viewport_height: Some(2000.0),
        });
        assert_eq!(swipe.len(), 6);
        assert_eq!((swipe[0].y, swipe[5].y, swipe[0].buttons, swipe[5].buttons), (2000.0, 0.0, 1, 0));

        const ALT_LAUNCH: &[FlagRow<u16, 1>] = &[
            FlagRow { when: [NOT], out: TouchStreamLaunchMode::FloatingWindow as u16 },
        ];
        let alt = TouchHostControlsPolicy { launch_rows: ALT_LAUNCH, touch_aspect_ratio: 4.0 / 3.0, ..DEFAULT_TOUCH_HOST_CONTROLS_POLICY };
        let res = resolve_touch_stream_launch_policy(&alt, false).unwrap();
        assert!(res.show_floating_option);
        assert!((res.default_aspect_ratio - 4.0 / 3.0).abs() < 1e-6);
    }
}
