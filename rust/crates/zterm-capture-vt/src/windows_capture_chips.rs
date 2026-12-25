//! Compile-time `#[compile_chips(typed)]` (`StaticChain::bind_chips`) circuits for Windows
//! capture: encoder selection, capture input routing, display input pipeline (ddagrab /
//! gdigrab), ffmpeg argument emission, and zero-frame failure recovery.
//!
//! AppSDK Chip Spec §2.1, §3 & §4.1:
//! - Cold slot (`&C`): `XxxColdPolicy` holding the frozen `@table:decisions` rows from
//!   `windows_capture_policy` plus numeric thresholds (no `()` cold slots).
//! - Hot slot (`I`): compact `Copy` fact structs; every port is size-locked to `<= 128` bytes.
//! - Rules are evaluated only through `appsdk_table_engine::find_rule`.
//!
//! IO stays outside: ffmpeg probing, display enumeration and process spawn live in `windows.rs`
//! and feed their results into these pure circuits as hot facts.
use zterm_chip_wrapper::zterm_chips_typed;
use crate::windows_capture_policy::{
    WindowsCaptureFailureDecision, WindowsCaptureFailureFacts, WindowsCaptureFailureRule,
    WindowsCaptureFallbackAction, WindowsCaptureInputKind, WindowsCaptureInputRule,
    WindowsDisplayInputMode, WindowsDisplayInputRule, WindowsEncoderArgEmitter,
    WindowsEncoderBackend, WindowsEncoderProfile, WindowsEncoderSelectRule, WindowsEncoderSource,
    WindowsNvencPresetRule, WINDOWS_CAPTURE_FAILURE_RECOVERY_RULES,
    WINDOWS_CAPTURE_FALLBACK_ACTIONS, WINDOWS_CAPTURE_INPUT_RULES, WINDOWS_DISPLAY_INPUT_RULES,
    WINDOWS_ENCODER_PROFILE_TABLE, WINDOWS_ENCODER_SELECT_RULES, WINDOWS_NVENC_PRESET_RULES,
};
use appsdk_chip_compiler::compile_chips;
use appsdk_table_engine as table_engine;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};

/// Index lookup of one encoder profile row by backend.
fn lookup_encoder_profile(
    profiles: &'static [WindowsEncoderProfile],
    backend: WindowsEncoderBackend,
) -> Result<&'static WindowsEncoderProfile, String> {
    table_engine::find_rule(profiles, |p| p.backend == backend)
        .map_err(str::to_string)?
        .ok_or_else(|| "WINDOWS_ENCODER_PROFILE_NO_MATCH".to_string())
}

/// Resolves a `ZTERM_WIN_ENCODER` value against the profile table codec names.
pub fn parse_windows_encoder_override(
    profiles: &'static [WindowsEncoderProfile],
    name: &str,
) -> Result<Option<WindowsEncoderBackend>, String> {
    let lower = name.trim().to_ascii_lowercase();
    Ok(table_engine::find_rule(profiles, |p| p.codec_name == lower)
        .map_err(str::to_string)?
        .map(|p| p.backend))
}

// =============================================================================================
// Circuit 1: encoder selection  (classify -> decide source -> resolve profile)
// =============================================================================================

#[derive(Debug, Clone, Copy)]
pub struct WindowsEncoderSelectColdPolicy {
    pub rules: &'static [WindowsEncoderSelectRule],
    pub profiles: &'static [WindowsEncoderProfile],
}
pub const DEFAULT_WINDOWS_ENCODER_SELECT_COLD_POLICY: WindowsEncoderSelectColdPolicy =
    WindowsEncoderSelectColdPolicy { rules: WINDOWS_ENCODER_SELECT_RULES, profiles: WINDOWS_ENCODER_PROFILE_TABLE };

#[derive(Debug, Clone, Copy)]
pub struct WindowsEncoderSelectHotInput {
    pub force_software: bool,
    pub override_backend: Option<WindowsEncoderBackend>,
    pub probe_hit: Option<WindowsEncoderBackend>,
}
#[derive(Debug, Clone, Copy)]
pub struct WindowsEncoderSelectFacts {
    pub force_software: bool,
    pub has_override: bool,
    pub has_probe_hit: bool,
    pub override_backend: Option<WindowsEncoderBackend>,
    pub probe_hit: Option<WindowsEncoderBackend>,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowsEncoderChoice {
    pub backend: WindowsEncoderBackend,
}
#[derive(Debug, Clone, Copy)]
pub struct WindowsEncoderPlan {
    pub backend: WindowsEncoderBackend,
    pub profile: &'static WindowsEncoderProfile,
}

fn chip_classify_encoder_select(
    _cold: &WindowsEncoderSelectColdPolicy,
    hot: WindowsEncoderSelectHotInput,
) -> Result<WindowsEncoderSelectFacts, String> {
    Ok(WindowsEncoderSelectFacts {
        force_software: hot.force_software,
        has_override: hot.override_backend.is_some(),
        has_probe_hit: hot.probe_hit.is_some(),
        override_backend: hot.override_backend,
        probe_hit: hot.probe_hit,
    })
}
fn chip_decide_encoder_source(
    cold: &WindowsEncoderSelectColdPolicy,
    facts: WindowsEncoderSelectFacts,
) -> Result<WindowsEncoderChoice, String> {
    let row = table_engine::find_rule(cold.rules, |r| {
        r.force_software.is_none_or(|v| v == facts.force_software)
            && r.has_override.is_none_or(|v| v == facts.has_override)
            && r.has_probe_hit.is_none_or(|v| v == facts.has_probe_hit)
    })
    .map_err(str::to_string)?
    .ok_or_else(|| "WINDOWS_ENCODER_SELECT_NO_MATCH".to_string())?;
    let backend = row
        .source
        .fixed
        .or([None, facts.override_backend][row.source.use_override as usize])
        .or([None, facts.probe_hit][row.source.use_probe as usize]);
    Ok(WindowsEncoderChoice { backend: backend.ok_or_else(|| "WINDOWS_ENCODER_SOURCE_EMPTY".to_string())? })
}
fn chip_resolve_encoder_profile(
    cold: &WindowsEncoderSelectColdPolicy,
    choice: WindowsEncoderChoice,
) -> Result<WindowsEncoderPlan, String> {
    Ok(WindowsEncoderPlan { backend: choice.backend, profile: lookup_encoder_profile(cold.profiles, choice.backend)? })
}

zterm_chips_typed!(
    pub windows_encoder_select_chips,
    CompositeChip<
    WindowsEncoderSelectColdPolicy,
    WindowsEncoderSelectHotInput,
    WindowsEncoderPlan,
>,
    pre {
const { assert!(std::mem::size_of::<WindowsEncoderSelectHotInput>() <= 128); }
    const { assert!(std::mem::size_of::<WindowsEncoderSelectFacts>() <= 128); }
    const { assert!(std::mem::size_of::<WindowsEncoderChoice>() <= 128); }
    const { assert!(std::mem::size_of::<WindowsEncoderPlan>() <= 128); }
    },
    StaticChain::bind_chips(
        "capture.windows.encoder_select",
        "encoder_select_input",
        "encoder_plan",
        [
            Chip::new("classify_encoder_select", "encoder_select_input", "encoder_select_facts", Effect::Pure, chip_classify_encoder_select),
            Chip::new("decide_encoder_source", "encoder_select_facts", "encoder_choice", Effect::Pure, chip_decide_encoder_source),
            Chip::new("resolve_encoder_profile", "encoder_choice", "encoder_plan", Effect::Pure, chip_resolve_encoder_profile),
        ],
    )
);

// =============================================================================================
// Circuit 2: capture input routing  (classify -> decide route)
// =============================================================================================

#[derive(Debug, Clone, Copy)]
pub struct WindowsCaptureInputColdPolicy {
    pub rules: &'static [WindowsCaptureInputRule],
    /// fps strictly above this counts as high-fps (ddagrab candidate).
    pub high_fps_threshold: u32,
}
pub const DEFAULT_WINDOWS_CAPTURE_INPUT_COLD_POLICY: WindowsCaptureInputColdPolicy =
    WindowsCaptureInputColdPolicy { rules: WINDOWS_CAPTURE_INPUT_RULES, high_fps_threshold: 59 };

#[derive(Debug, Clone, Copy)]
pub struct WindowsCaptureInputHotInput {
    pub has_tiles: bool,
    pub has_target_window: bool,
    pub game_mode: bool,
    pub fps: u32,
    pub wgc_failed: bool,
    pub dda_failed: bool,
}
#[derive(Debug, Clone, Copy)]
pub struct WindowsCaptureInputFacts {
    pub has_tiles: bool,
    pub has_target_window: bool,
    pub high_fps_or_game: bool,
    pub wgc_failed: bool,
    pub dda_failed: bool,
}

fn chip_classify_capture_input(
    cold: &WindowsCaptureInputColdPolicy,
    hot: WindowsCaptureInputHotInput,
) -> Result<WindowsCaptureInputFacts, String> {
    Ok(WindowsCaptureInputFacts {
        has_tiles: hot.has_tiles,
        has_target_window: hot.has_target_window,
        high_fps_or_game: hot.game_mode || hot.fps > cold.high_fps_threshold,
        wgc_failed: hot.wgc_failed,
        dda_failed: hot.dda_failed,
    })
}
fn chip_decide_capture_input(
    cold: &WindowsCaptureInputColdPolicy,
    facts: WindowsCaptureInputFacts,
) -> Result<WindowsCaptureInputKind, String> {
    let row = table_engine::find_rule(cold.rules, |r| {
        r.has_tiles.is_none_or(|v| v == facts.has_tiles)
            && r.has_target_window.is_none_or(|v| v == facts.has_target_window)
            && r.high_fps_or_game.is_none_or(|v| v == facts.high_fps_or_game)
            && r.wgc_failed.is_none_or(|v| v == facts.wgc_failed)
            && r.dda_failed.is_none_or(|v| v == facts.dda_failed)
    })
    .map_err(str::to_string)?
    .ok_or_else(|| "WINDOWS_CAPTURE_INPUT_NO_MATCH".to_string())?;
    Ok(row.kind)
}

zterm_chips_typed!(
    pub windows_capture_input_chips,
    CompositeChip<
    WindowsCaptureInputColdPolicy,
    WindowsCaptureInputHotInput,
    WindowsCaptureInputKind,
>,
    pre {
const { assert!(std::mem::size_of::<WindowsCaptureInputHotInput>() <= 128); }
    const { assert!(std::mem::size_of::<WindowsCaptureInputFacts>() <= 128); }
    const { assert!(std::mem::size_of::<WindowsCaptureInputKind>() <= 128); }
    },
    StaticChain::bind_chips(
        "capture.windows.capture_input",
        "capture_input_request",
        "capture_input_kind",
        [
            Chip::new("classify_capture_input", "capture_input_request", "capture_input_facts", Effect::Pure, chip_classify_capture_input),
            Chip::new("decide_capture_input", "capture_input_facts", "capture_input_kind", Effect::Pure, chip_decide_capture_input),
        ],
    )
);

// =============================================================================================
// Circuit 3: display input pipeline  (classify geometry -> decide mode -> build input spec)
// =============================================================================================

#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FfmpegInputKind {
    GdiGrab = 0,
    DdaGrab = 1,
    RawPipeBgra = 2,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FfmpegInputSpec {
    pub kind: FfmpegInputKind,
    pub cap_w: u32,
    pub cap_h: u32,
    pub x: i32,
    pub y: i32,
    pub shows_cursor: bool,
    pub output_idx: u32,
    pub crop_rel_x: i32,
    pub crop_rel_y: i32,
    pub display_w: u32,
    pub display_h: u32,
    pub gpu_zerocopy: bool,
}

impl FfmpegInputSpec {
    pub const fn gdi_grab(cap_w: u32, cap_h: u32, x: i32, y: i32, shows_cursor: bool) -> Self {
        Self {
            kind: FfmpegInputKind::GdiGrab,
            cap_w,
            cap_h,
            x,
            y,
            shows_cursor,
            output_idx: 0,
            crop_rel_x: 0,
            crop_rel_y: 0,
            display_w: 0,
            display_h: 0,
            gpu_zerocopy: false,
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub const fn dda_grab(
        output_idx: u32,
        cap_w: u32,
        cap_h: u32,
        crop_rel_x: i32,
        crop_rel_y: i32,
        display_w: u32,
        display_h: u32,
        shows_cursor: bool,
        gpu_zerocopy: bool,
    ) -> Self {
        Self {
            kind: FfmpegInputKind::DdaGrab,
            cap_w,
            cap_h,
            x: 0,
            y: 0,
            shows_cursor,
            output_idx,
            crop_rel_x,
            crop_rel_y,
            display_w,
            display_h,
            gpu_zerocopy,
        }
    }

    pub const fn raw_pipe_bgra(cap_w: u32, cap_h: u32) -> Self {
        Self {
            kind: FfmpegInputKind::RawPipeBgra,
            cap_w,
            cap_h,
            x: 0,
            y: 0,
            shows_cursor: false,
            output_idx: 0,
            crop_rel_x: 0,
            crop_rel_y: 0,
            display_w: 0,
            display_h: 0,
            gpu_zerocopy: false,
        }
    }
}

/// One attached monitor as seen by ddagrab (`output_idx` = enumeration order).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowsDdaDisplay {
    pub output_idx: u32,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Copy)]
pub struct WindowsDisplayInputColdPolicy {
    pub rules: &'static [WindowsDisplayInputRule],
}
pub const DEFAULT_WINDOWS_DISPLAY_INPUT_COLD_POLICY: WindowsDisplayInputColdPolicy =
    WindowsDisplayInputColdPolicy { rules: WINDOWS_DISPLAY_INPUT_RULES };

#[derive(Debug, Clone, Copy)]
pub struct WindowsDisplayInputHotInput {
    pub dda_requested: bool,
    pub encoder_d3d11_zerocopy: bool,
    pub gpu_zerocopy_failed: bool,
    pub shows_cursor: bool,
    pub cap_w: u32,
    pub cap_h: u32,
    pub x: i32,
    pub y: i32,
    pub display: Option<WindowsDdaDisplay>,
}
#[derive(Debug, Clone, Copy)]
pub struct WindowsDdaGeometry {
    pub output_idx: u32,
    pub cap_w: u32,
    pub cap_h: u32,
    pub rel_x: i32,
    pub rel_y: i32,
    pub display_w: u32,
    pub display_h: u32,
    pub needs_crop: bool,
}
#[derive(Debug, Clone, Copy)]
pub struct WindowsDisplayInputFacts {
    pub dda_requested: bool,
    pub encoder_d3d11_zerocopy: bool,
    pub gpu_zerocopy_failed: bool,
    pub shows_cursor: bool,
    pub cap_w: u32,
    pub cap_h: u32,
    pub x: i32,
    pub y: i32,
    pub dda: Option<WindowsDdaGeometry>,
}
#[derive(Debug, Clone, Copy)]
pub struct WindowsDisplayInputDecision {
    pub mode: WindowsDisplayInputMode,
    pub facts: WindowsDisplayInputFacts,
}

fn chip_classify_display_geometry(
    _cold: &WindowsDisplayInputColdPolicy,
    hot: WindowsDisplayInputHotInput,
) -> Result<WindowsDisplayInputFacts, String> {
    let dda = hot.display.map(|d| {
        let display_w = (d.width.max(2) as u32) & !1;
        let display_h = (d.height.max(2) as u32) & !1;
        let rel_x = (hot.x - d.x).clamp(0, d.width.saturating_sub(2));
        let rel_y = (hot.y - d.y).clamp(0, d.height.saturating_sub(2));
        let cap_w = hot.cap_w.min(display_w);
        let cap_h = hot.cap_h.min(display_h);
        WindowsDdaGeometry {
            output_idx: d.output_idx,
            cap_w,
            cap_h,
            rel_x,
            rel_y,
            display_w,
            display_h,
            needs_crop: cap_w < display_w || cap_h < display_h || rel_x != 0 || rel_y != 0,
        }
    });
    Ok(WindowsDisplayInputFacts {
        dda_requested: hot.dda_requested,
        encoder_d3d11_zerocopy: hot.encoder_d3d11_zerocopy,
        gpu_zerocopy_failed: hot.gpu_zerocopy_failed,
        shows_cursor: hot.shows_cursor,
        cap_w: hot.cap_w,
        cap_h: hot.cap_h,
        x: hot.x,
        y: hot.y,
        dda,
    })
}
fn chip_decide_display_input_mode(
    cold: &WindowsDisplayInputColdPolicy,
    facts: WindowsDisplayInputFacts,
) -> Result<WindowsDisplayInputDecision, String> {
    let display_found = facts.dda.is_some();
    let needs_crop = facts.dda.is_some_and(|g| g.needs_crop);
    let row = table_engine::find_rule(cold.rules, |r| {
        r.dda_requested.is_none_or(|v| v == facts.dda_requested)
            && r.display_found.is_none_or(|v| v == display_found)
            && r.encoder_d3d11_zerocopy.is_none_or(|v| v == facts.encoder_d3d11_zerocopy)
            && r.needs_crop.is_none_or(|v| v == needs_crop)
            && r.gpu_zerocopy_failed.is_none_or(|v| v == facts.gpu_zerocopy_failed)
    })
    .map_err(str::to_string)?
    .ok_or_else(|| "WINDOWS_DISPLAY_INPUT_NO_MATCH".to_string())?;
    Ok(WindowsDisplayInputDecision { mode: row.mode, facts })
}
fn chip_build_display_input_spec(
    _cold: &WindowsDisplayInputColdPolicy,
    decision: WindowsDisplayInputDecision,
) -> Result<FfmpegInputSpec, String> {
    let f = decision.facts;
    let is_gdi = decision.mode == WindowsDisplayInputMode::GdiGrab;
    let gdi = FfmpegInputSpec::gdi_grab(
        f.cap_w,
        f.cap_h,
        f.x,
        f.y,
        f.shows_cursor,
    );
    let dda = f
        .dda
        .ok_or_else(|| "WINDOWS_DDA_GEOMETRY_MISSING".to_string())
        .map(|g| {
            FfmpegInputSpec::dda_grab(
                g.output_idx,
                g.cap_w,
                g.cap_h,
                g.rel_x,
                g.rel_y,
                g.display_w,
                g.display_h,
                f.shows_cursor,
                decision.mode == WindowsDisplayInputMode::DdaGpuZeroCopyD3d11,
            )
        });
    [dda, Ok(gdi)][is_gdi as usize].clone()
}

zterm_chips_typed!(
    pub windows_display_input_chips,
    CompositeChip<
    WindowsDisplayInputColdPolicy,
    WindowsDisplayInputHotInput,
    FfmpegInputSpec,
>,
    pre {
const { assert!(std::mem::size_of::<WindowsDisplayInputHotInput>() <= 128); }
    const { assert!(std::mem::size_of::<WindowsDisplayInputFacts>() <= 128); }
    const { assert!(std::mem::size_of::<WindowsDisplayInputDecision>() <= 128); }
    const { assert!(std::mem::size_of::<FfmpegInputSpec>() <= 128); }
    },
    StaticChain::bind_chips(
        "capture.windows.display_input",
        "display_input_request",
        "ffmpeg_input_spec",
        [
            Chip::new("classify_display_geometry", "display_input_request", "display_input_facts", Effect::Pure, chip_classify_display_geometry),
            Chip::new("decide_display_input_mode", "display_input_facts", "display_input_decision", Effect::Pure, chip_decide_display_input_mode),
            Chip::new("build_display_input_spec", "display_input_decision", "ffmpeg_input_spec", Effect::Pure, chip_build_display_input_spec),
        ],
    )
);

// =============================================================================================
// Circuit 4: ffmpeg args  (resolve rate plan -> emit input args -> emit encoder args)
// =============================================================================================

#[derive(Debug, Clone, Copy)]
pub struct WindowsFfmpegArgsColdPolicy {
    pub profiles: &'static [WindowsEncoderProfile],
    pub nvenc_preset_rules: &'static [WindowsNvencPresetRule],
    pub min_fps: u32,
    pub max_fps: u32,
    /// Output pixel count at or above which `max_fps_at_4k` applies.
    pub uhd_pixels: u64,
    /// fps strictly above this selects the high-fps NVENC preset row.
    pub nvenc_high_fps_threshold: u32,
    /// Bitrate below this (or game mode) uses `short_gop_sec`.
    pub short_gop_below_bps: u32,
    pub short_gop_sec: u32,
    pub max_gop_sec: u32,
}
pub const DEFAULT_WINDOWS_FFMPEG_ARGS_COLD_POLICY: WindowsFfmpegArgsColdPolicy = WindowsFfmpegArgsColdPolicy {
    profiles: WINDOWS_ENCODER_PROFILE_TABLE,
    nvenc_preset_rules: WINDOWS_NVENC_PRESET_RULES,
    min_fps: 5,
    max_fps: 144,
    uhd_pixels: 3840 * 2160,
    nvenc_high_fps_threshold: 60,
    short_gop_below_bps: 6_000_000,
    short_gop_sec: 6,
    max_gop_sec: 10,
};

#[derive(Debug, Clone, Copy)]
pub struct WindowsFfmpegArgsHotInput {
    pub backend: WindowsEncoderBackend,
    pub input: FfmpegInputSpec,
    pub final_w: u32,
    pub final_h: u32,
    pub fps: u32,
    pub bitrate_bps: u32,
    pub keyframe_interval_sec: u32,
    pub game_mode: bool,
}

/// Resolved encoder rate/GOP parameters handed to the profile's arg emitter.
#[derive(Debug, Clone, Copy)]
pub struct WindowsEncoderArgContext {
    pub fps: u32,
    pub gop: u32,
    pub kbps: u32,
    pub buf_kbps: u32,
    pub bitrate_bps: u32,
    pub game_mode: bool,
    pub dda_gpu_zerocopy_input: bool,
    pub nvenc_preset: &'static str,
    pub emit: WindowsEncoderArgEmitter,
}
#[derive(Debug, Clone, Copy)]
pub struct WindowsFfmpegArgsPlan {
    pub input: FfmpegInputSpec,
    pub final_w: u32,
    pub final_h: u32,
    pub input_needs_nv12: bool,
    pub ctx: WindowsEncoderArgContext,
}
#[derive(Debug, Clone)]
pub struct WindowsFfmpegArgsDraft {
    pub args: Vec<String>,
    pub ctx: WindowsEncoderArgContext,
}

fn chip_resolve_encoder_rate_plan(
    cold: &WindowsFfmpegArgsColdPolicy,
    hot: WindowsFfmpegArgsHotInput,
) -> Result<WindowsFfmpegArgsPlan, String> {
    let profile = lookup_encoder_profile(cold.profiles, hot.backend)?;
    let clamped = hot.fps.clamp(cold.min_fps, cold.max_fps).min(profile.max_fps);
    let pixels = u64::from(hot.final_w) * u64::from(hot.final_h);
    let is_uhd = pixels >= cold.uhd_pixels;
    let fps = [clamped, clamped.min(profile.max_fps_at_4k)][is_uhd as usize];
    let gop_sec = hot.keyframe_interval_sec.clamp(1, 2);
    let gop = (fps * gop_sec).max(fps);
    let area_max_kbps = [profile.max_kbps, profile.max_kbps.min(12_000)][(pixels <= 1_000_000) as usize];
    let kbps = (hot.bitrate_bps / 1000).clamp(400, area_max_kbps);
    let clamped_bitrate_bps = kbps.saturating_mul(1000);
    // Tighten VBV window in game mode to ~2 frames (clamped 800–4000 kbit) so
    // rapid scene changes avoid bursts while keeping crisp motion quality at high bitrate.
    let frame_kbit = (kbps / fps.max(30)).max(1);
    let buf_kbps = [(kbps / 4).max(800), (frame_kbit * 2).clamp(800, 4000)][hot.game_mode as usize];
    let high_fps = fps > cold.nvenc_high_fps_threshold;
    let nvenc_preset = table_engine::find_rule(cold.nvenc_preset_rules, |r| {
        r.game_mode.is_none_or(|v| v == hot.game_mode) && r.high_fps.is_none_or(|v| v == high_fps)
    })
    .map_err(str::to_string)?
    .ok_or_else(|| "WINDOWS_NVENC_PRESET_NO_MATCH".to_string())?
    .preset;
    Ok(WindowsFfmpegArgsPlan {
        input: hot.input,
        final_w: hot.final_w,
        final_h: hot.final_h,
        input_needs_nv12: profile.input_needs_nv12,
        ctx: WindowsEncoderArgContext {
            fps,
            gop,
            kbps,
            buf_kbps,
            bitrate_bps: clamped_bitrate_bps,
            game_mode: hot.game_mode,
            dda_gpu_zerocopy_input: hot.input.kind == FfmpegInputKind::DdaGrab && hot.input.gpu_zerocopy,
            nvenc_preset,
            emit: profile.emit_args,
        },
    })
}

fn cpu_filter_args(needs_scale: bool, needs_nv12: bool, final_w: u32, final_h: u32) -> Vec<String> {
    let parts: Vec<String> = [
        (needs_scale, format!("scale={final_w}:{final_h}")),
        (needs_nv12, "format=nv12".to_string()),
    ]
    .into_iter()
    .filter(|(enabled, _)| *enabled)
    .map(|(_, part)| part)
    .collect();
    let has_parts = !parts.is_empty();
    [Vec::new(), vec!["-vf".to_string(), parts.join(",")]][has_parts as usize].clone()
}

fn gdi_input_args(
    plan: &WindowsFfmpegArgsPlan,
    cap_w: u32,
    cap_h: u32,
    fps_str: &str,
    needs_scale: bool,
    needs_nv12: bool,
) -> Vec<String> {
    let spec = plan.input;
    let mut args = vec![
        "-rtbufsize".to_string(),
        ["4M", "2M"][plan.ctx.game_mode as usize].to_string(),
        "-f".to_string(),
        "gdigrab".to_string(),
        "-framerate".to_string(),
        fps_str.to_string(),
        "-draw_mouse".to_string(),
        ["0", "1"][spec.shows_cursor as usize].to_string(),
        "-offset_x".to_string(),
        spec.x.to_string(),
        "-offset_y".to_string(),
        spec.y.to_string(),
        "-video_size".to_string(),
        format!("{cap_w}x{cap_h}"),
        "-i".to_string(),
        "desktop".to_string(),
    ];
    args.extend(cpu_filter_args(needs_scale, needs_nv12, plan.final_w, plan.final_h));
    args
}

fn dda_input_args(
    plan: &WindowsFfmpegArgsPlan,
    cap_w: u32,
    cap_h: u32,
    fps_str: &str,
    needs_scale: bool,
    needs_nv12: bool,
) -> Vec<String> {
    let spec = plan.input;
    let base = format!(
        "ddagrab=output_idx={}:framerate={fps_str}:draw_mouse={}:allow_fallback=1",
        spec.output_idx,
        ["0", "1"][spec.shows_cursor as usize],
    );
    let gpu_chain = format!(
        "{base},scale_d3d11=width={}:height={}:format=nv12",
        plan.final_w, plan.final_h
    );
    let crop_enabled = cap_w < spec.display_w
        || cap_h < spec.display_h
        || spec.crop_rel_x != 0
        || spec.crop_rel_y != 0;
    let crop = [
        String::new(),
        format!(
            ",crop={cap_w}:{cap_h}:{}:{}",
            spec.crop_rel_x.max(0),
            spec.crop_rel_y.max(0)
        ),
    ][crop_enabled as usize]
        .clone();
    let scale = [String::new(), format!(",scale={}:{}", plan.final_w, plan.final_h)][needs_scale as usize].clone();
    let nv12 = [String::new(), ",format=nv12".to_string()][needs_nv12 as usize].clone();
    let cpu_chain = format!("{base},hwdownload,format=bgra{crop}{scale}{nv12}");
    let chain = [cpu_chain, gpu_chain][spec.gpu_zerocopy as usize].clone();
    vec!["-filter_complex".to_string(), chain]
}

fn raw_pipe_input_args(
    plan: &WindowsFfmpegArgsPlan,
    cap_w: u32,
    cap_h: u32,
    fps_str: &str,
    needs_scale: bool,
    needs_nv12: bool,
) -> Vec<String> {
    let mut args = vec![
        "-f".to_string(),
        "rawvideo".to_string(),
        "-pix_fmt".to_string(),
        "bgra".to_string(),
        "-video_size".to_string(),
        format!("{cap_w}x{cap_h}"),
        "-framerate".to_string(),
        fps_str.to_string(),
        "-i".to_string(),
        "pipe:0".to_string(),
    ];
    args.extend(cpu_filter_args(needs_scale, needs_nv12, plan.final_w, plan.final_h));
    args
}

fn chip_emit_input_args(
    _cold: &WindowsFfmpegArgsColdPolicy,
    plan: WindowsFfmpegArgsPlan,
) -> Result<WindowsFfmpegArgsDraft, String> {
    let (final_w, final_h, needs_nv12) = (plan.final_w, plan.final_h, plan.input_needs_nv12);
    let fps_str = plan.ctx.fps.to_string();
    let (cap_w, cap_h) = (plan.input.cap_w, plan.input.cap_h);
    let needs_scale = (final_w, final_h) != (cap_w, cap_h);
    let mut args: Vec<String> = vec![
        "-loglevel".into(), "error".into(),
        "-probesize".into(), "32".into(),
        "-analyzeduration".into(), "0".into(),
        "-fflags".into(), "+nobuffer+discardcorrupt".into(),
        "-flags".into(), "low_delay".into(),
        "-sws_flags".into(), "fast_bilinear".into(),
    ];
    let builders: [fn(&WindowsFfmpegArgsPlan, u32, u32, &str, bool, bool) -> Vec<String>; 3] = [
        gdi_input_args,
        dda_input_args,
        raw_pipe_input_args,
    ];
    args.extend(builders[plan.input.kind as usize](
        &plan,
        cap_w,
        cap_h,
        &fps_str,
        needs_scale,
        needs_nv12,
    ));
    Ok(WindowsFfmpegArgsDraft { args, ctx: plan.ctx })
}

fn chip_emit_encoder_args(
    _cold: &WindowsFfmpegArgsColdPolicy,
    draft: WindowsFfmpegArgsDraft,
) -> Result<Vec<String>, String> {
    let WindowsFfmpegArgsDraft { mut args, ctx } = draft;
    (ctx.emit)(&ctx, &mut args);
    args.extend([
        "-avioflags".into(), "direct".into(),
        "-flush_packets".into(), "1".into(),
        "-max_delay".into(), "0".into(),
        "-flvflags".into(), "no_duration_filesize".into(),
        "-f".into(), "flv".into(),
        "pipe:1".into(),
    ]);
    Ok(args)
}

zterm_chips_typed!(
    pub windows_ffmpeg_args_chips,
    CompositeChip<
    WindowsFfmpegArgsColdPolicy,
    WindowsFfmpegArgsHotInput,
    Vec<String>,
>,
    pre {
const { assert!(std::mem::size_of::<WindowsFfmpegArgsHotInput>() <= 128); }
    const { assert!(std::mem::size_of::<WindowsFfmpegArgsPlan>() <= 128); }
    const { assert!(std::mem::size_of::<WindowsFfmpegArgsDraft>() <= 128); }
    const { assert!(std::mem::size_of::<Vec<String>>() <= 128); }
    },
    StaticChain::bind_chips(
        "capture.windows.ffmpeg_args",
        "ffmpeg_args_request",
        "ffmpeg_args",
        [
            Chip::new("resolve_encoder_rate_plan", "ffmpeg_args_request", "ffmpeg_args_plan", Effect::Pure, chip_resolve_encoder_rate_plan),
            Chip::new("emit_input_args", "ffmpeg_args_plan", "ffmpeg_args_draft", Effect::Pure, chip_emit_input_args),
            Chip::new("emit_encoder_args", "ffmpeg_args_draft", "ffmpeg_args", Effect::Pure, chip_emit_encoder_args),
        ],
    )
);

// ---- Per-profile encoder arg emitters (referenced by `WINDOWS_ENCODER_PROFILE_TABLE.emit_args`).

pub fn emit_nvenc_args(ctx: &WindowsEncoderArgContext, args: &mut Vec<String>) {
    let rate_str = format!("{}k", ctx.kbps);
    args.extend([
        "-c:v".into(), "h264_nvenc".into(),
        "-preset".into(), ctx.nvenc_preset.into(),
        "-tune".into(), "ull".into(),
        "-profile:v".into(), "high".into(),
        "-rc".into(), "cbr".into(),
        "-multipass".into(), "qres".into(),
        "-strict_gop".into(), "1".into(),
        "-ldkfs".into(), "1".into(),
        "-zerolatency".into(), "1".into(),
        "-bf".into(), "0".into(),
        "-no-scenecut".into(), "1".into(),
        "-rc-lookahead".into(), "0".into(),
        "-spatial-aq".into(), "1".into(),
        "-aq-strength".into(), "8".into(),
        "-temporal-aq".into(), "0".into(),
        "-forced-idr".into(), "1".into(),
    ]);
    args.extend([
        vec!["-pix_fmt".to_string(), "yuv420p".to_string()],
        Vec::new(),
    ][ctx.dda_gpu_zerocopy_input as usize].clone());
    args.extend([
        "-g".into(), ctx.gop.to_string(),
        "-b:v".into(), rate_str.clone(),
        "-maxrate".into(), rate_str,
        "-bufsize".into(), format!("{}k", ctx.buf_kbps),
        "-delay".into(), "0".into(),
    ]);
}

pub fn emit_qsv_args(ctx: &WindowsEncoderArgContext, args: &mut Vec<String>) {
    let rate_str = format!("{}k", ctx.kbps);
    args.extend([
        "-c:v".into(), "h264_qsv".into(),
        "-preset".into(), "veryfast".into(),
        "-async_depth".into(), "1".into(),
        "-extbrc".into(), "0".into(),
        "-bf".into(), "0".into(),
        "-look_ahead".into(), "0".into(),
        "-profile:v".into(), ["main", "high"][ctx.game_mode as usize].into(),
        "-forced_idr".into(), "1".into(),
        "-idr_interval".into(), "0".into(),
        "-aud".into(), "1".into(),
    ]);
    let fps_u64 = u64::from(ctx.fps.max(30));
    let max_p_bytes = ((u64::from(ctx.bitrate_bps) / (8 * fps_u64)) * 2).clamp(24_000, 140_000);
    let max_i_bytes = ((u64::from(ctx.bitrate_bps) / (8 * fps_u64)) * 3).clamp(48_000, 200_000);
    args.extend([
        Vec::new(),
        vec![
            "-mbbrc".to_string(), "1".to_string(),
            "-max_frame_size_p".to_string(), max_p_bytes.to_string(),
            "-max_frame_size_i".to_string(), max_i_bytes.to_string(),
        ],
    ][ctx.game_mode as usize].clone());
    args.extend([
        "-g".into(), ctx.gop.to_string(),
        "-b:v".into(), rate_str.clone(),
        "-maxrate".into(), rate_str,
        "-bufsize".into(), format!("{}k", ctx.buf_kbps),
    ]);
}

pub fn emit_amf_args(ctx: &WindowsEncoderArgContext, args: &mut Vec<String>) {
    let rate_str = format!("{}k", ctx.kbps);
    args.extend([
        "-c:v".into(), "h264_amf".into(),
        "-usage".into(), "ultralowlatency".into(),
        "-quality".into(), "speed".into(),
        "-profile:v".into(), "high".into(),
        "-vbaq".into(), "1".into(),
        "-rc".into(), "cbr".into(),
        "-enforce_hrd".into(), "1".into(),
        "-filler_data".into(), "0".into(),
        "-bf".into(), "0".into(),
        "-pix_fmt".into(), "yuv420p".into(),
        "-g".into(), ctx.gop.to_string(),
        "-b:v".into(), rate_str.clone(),
        "-maxrate".into(), rate_str,
        "-bufsize".into(), format!("{}k", ctx.buf_kbps),
    ]);
}

pub fn emit_mf_args(ctx: &WindowsEncoderArgContext, args: &mut Vec<String>) {
    let rate_str = format!("{}k", ctx.kbps);
    args.extend([
        "-c:v".into(), "h264_mf".into(),
        "-hw_encoding".into(), "1".into(),
        "-rate_control".into(), "cbr".into(),
        "-scenario".into(), "display_remoting".into(),
        "-quality".into(), "70".into(),
        "-g".into(), ctx.gop.to_string(),
        "-b:v".into(), rate_str.clone(),
        "-maxrate".into(), rate_str,
        "-bufsize".into(), format!("{}k", ctx.buf_kbps),
    ]);
}

pub fn emit_libx264_args(ctx: &WindowsEncoderArgContext, args: &mut Vec<String>) {
    let (kbps, buf_kbps) = (ctx.kbps, ctx.buf_kbps);
    let rate_str = format!("{kbps}k");
    let gop_str = ctx.gop.to_string();
    let extra_game = ["", ":aq-mode=2:aq-strength=1.0:ratetol=0.1"][ctx.game_mode as usize];
    let preset = ["ultrafast", "superfast"][ctx.game_mode as usize];
    let profile = ["baseline", "high"][ctx.game_mode as usize];
    let cbr_params = format!(
        "sliced-threads=0:slices=1:repeat-headers=1:rc-lookahead=0:sync-lookahead=0:bframes=0:scenecut=0:vbv-maxrate={kbps}:vbv-bufsize={buf_kbps}{extra_game}",
    );
    args.extend([
        "-c:v".into(), "libx264".into(),
        "-preset".into(), preset.into(),
        "-tune".into(), "zerolatency".into(),
        "-profile:v".into(), profile.into(),
        "-threads".into(), "4".into(),
        "-pix_fmt".into(), "yuv420p".into(),
        "-x264-params".into(), cbr_params,
        "-g".into(), gop_str.clone(),
        "-keyint_min".into(), gop_str,
        "-b:v".into(), rate_str.clone(),
        "-maxrate".into(), rate_str,
        "-bufsize".into(), format!("{buf_kbps}k"),
    ]);
}

// =============================================================================================
// Circuit 5: zero-frame failure recovery  (classify -> decide -> apply fallback action)
// =============================================================================================

#[derive(Debug, Clone, Copy)]
pub struct WindowsCaptureRecoveryColdPolicy {
    pub rules: &'static [WindowsCaptureFailureRule],
    pub actions: &'static [WindowsCaptureFallbackAction],
    pub profiles: &'static [WindowsEncoderProfile],
}
pub const DEFAULT_WINDOWS_CAPTURE_RECOVERY_COLD_POLICY: WindowsCaptureRecoveryColdPolicy = WindowsCaptureRecoveryColdPolicy {
    rules: WINDOWS_CAPTURE_FAILURE_RECOVERY_RULES,
    actions: WINDOWS_CAPTURE_FALLBACK_ACTIONS,
    profiles: WINDOWS_ENCODER_PROFILE_TABLE,
};

/// Fallback flags carried across capture restarts by the capture loop.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct WindowsCaptureFallbackState {
    pub force_software: bool,
    pub force_gdi: bool,
    pub force_cpu_download: bool,
    pub wgc_failed: bool,
}
#[derive(Debug, Clone, Copy)]
pub struct WindowsCaptureRecoveryHotInput {
    pub intentional_restart: bool,
    pub emitted_any_frame: bool,
    pub used_dda: bool,
    pub used_dda_gpu_zerocopy: bool,
    pub backend: WindowsEncoderBackend,
    pub fallback: WindowsCaptureFallbackState,
}
#[derive(Debug, Clone, Copy)]
pub struct WindowsCaptureFailureClassified {
    pub facts: WindowsCaptureFailureFacts,
    pub fallback: WindowsCaptureFallbackState,
}
#[derive(Debug, Clone, Copy)]
pub struct WindowsCaptureFailureVerdict {
    pub decision: WindowsCaptureFailureDecision,
    pub fallback: WindowsCaptureFallbackState,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowsCaptureRecovery {
    pub decision: WindowsCaptureFailureDecision,
    pub next: WindowsCaptureFallbackState,
    pub warn: Option<&'static str>,
}

fn chip_classify_capture_failure(
    cold: &WindowsCaptureRecoveryColdPolicy,
    hot: WindowsCaptureRecoveryHotInput,
) -> Result<WindowsCaptureFailureClassified, String> {
    let profile = lookup_encoder_profile(cold.profiles, hot.backend)?;
    Ok(WindowsCaptureFailureClassified {
        facts: WindowsCaptureFailureFacts {
            intentional_restart: hot.intentional_restart,
            emitted_any_frame: hot.emitted_any_frame,
            used_dda: hot.used_dda,
            used_dda_gpu_zerocopy: hot.used_dda_gpu_zerocopy,
            already_forced_cpu_download: hot.fallback.force_cpu_download,
            already_forced_gdi: hot.fallback.force_gdi,
            is_software_encoder: profile.software,
        },
        fallback: hot.fallback,
    })
}
fn chip_decide_capture_failure(
    cold: &WindowsCaptureRecoveryColdPolicy,
    classified: WindowsCaptureFailureClassified,
) -> Result<WindowsCaptureFailureVerdict, String> {
    let f = classified.facts;
    let row = table_engine::find_rule(cold.rules, |r| {
        r.intentional_restart.is_none_or(|v| v == f.intentional_restart)
            && r.emitted_any_frame.is_none_or(|v| v == f.emitted_any_frame)
            && r.used_dda.is_none_or(|v| v == f.used_dda)
            && r.used_dda_gpu_zerocopy.is_none_or(|v| v == f.used_dda_gpu_zerocopy)
            && r.already_forced_cpu_download.is_none_or(|v| v == f.already_forced_cpu_download)
            && r.already_forced_gdi.is_none_or(|v| v == f.already_forced_gdi)
            && r.is_software_encoder.is_none_or(|v| v == f.is_software_encoder)
    })
    .map_err(str::to_string)?
    .ok_or_else(|| "WINDOWS_CAPTURE_FAILURE_NO_MATCH".to_string())?;
    Ok(WindowsCaptureFailureVerdict { decision: row.decision, fallback: classified.fallback })
}
fn chip_apply_capture_fallback(
    cold: &WindowsCaptureRecoveryColdPolicy,
    verdict: WindowsCaptureFailureVerdict,
) -> Result<WindowsCaptureRecovery, String> {
    let action = table_engine::find_rule(cold.actions, |a| a.decision == verdict.decision)
        .map_err(str::to_string)?
        .ok_or_else(|| "WINDOWS_CAPTURE_FALLBACK_ACTION_NO_MATCH".to_string())?;
    let prev = verdict.fallback;
    Ok(WindowsCaptureRecovery {
        decision: verdict.decision,
        next: WindowsCaptureFallbackState {
            force_software: prev.force_software || action.set_force_software,
            force_gdi: prev.force_gdi || action.set_force_gdi,
            force_cpu_download: prev.force_cpu_download || action.set_force_cpu_download,
            wgc_failed: prev.wgc_failed,
        },
        warn: action.warn,
    })
}

zterm_chips_typed!(
    pub windows_capture_recovery_chips,
    CompositeChip<
    WindowsCaptureRecoveryColdPolicy,
    WindowsCaptureRecoveryHotInput,
    WindowsCaptureRecovery,
>,
    pre {
const { assert!(std::mem::size_of::<WindowsCaptureRecoveryHotInput>() <= 128); }
    const { assert!(std::mem::size_of::<WindowsCaptureFailureClassified>() <= 128); }
    const { assert!(std::mem::size_of::<WindowsCaptureFailureVerdict>() <= 128); }
    const { assert!(std::mem::size_of::<WindowsCaptureRecovery>() <= 128); }
    },
    StaticChain::bind_chips(
        "capture.windows.failure_recovery",
        "capture_exit_observation",
        "capture_recovery",
        [
            Chip::new("classify_capture_failure", "capture_exit_observation", "capture_failure_classified", Effect::Pure, chip_classify_capture_failure),
            Chip::new("decide_capture_failure", "capture_failure_classified", "capture_failure_verdict", Effect::Pure, chip_decide_capture_failure),
            Chip::new("apply_capture_fallback", "capture_failure_verdict", "capture_recovery", Effect::Pure, chip_apply_capture_fallback),
        ],
    )
);

#[cfg(test)]
#[path = "windows_capture_chips_tests.rs"]
mod tests;
