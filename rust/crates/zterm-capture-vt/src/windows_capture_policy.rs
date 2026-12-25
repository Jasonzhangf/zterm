//! Table-driven Windows capture policy: the single source of truth for every Windows capture
//! decision table (encoder profile/selection, capture input routing, display input pipeline,
//! NVENC preset, failure recovery, ffmpeg reconfigure, initial fps).
//!
//! The encoder/capture/args/recovery tables are evaluated only by the
//! `#[compile_chips(typed)]` circuits in `windows_capture_chips`; each circuit receives its
//! table through a `XxxColdPolicy` cold slot so a single row change alters the public result.

use crate::windows_capture_chips::{
    emit_amf_args, emit_libx264_args, emit_mf_args, emit_nvenc_args, emit_qsv_args,
    WindowsEncoderArgContext,
};

// ---------------------------------------------------------------------------------------------
// Encoder profiles (probe order, codec identity, input pixel format, 4K fps cap, ffmpeg args).
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowsEncoderBackend {
    Nvenc,
    Qsv,
    Amf,
    MediaFoundation,
    Libx264,
}

/// Appends the encoder-specific ffmpeg arguments for one profile row.
pub type WindowsEncoderArgEmitter = fn(&WindowsEncoderArgContext, &mut Vec<String>);

#[derive(Debug, Clone, Copy)]
pub struct WindowsEncoderProfile {
    pub backend: WindowsEncoderBackend,
    /// ffmpeg codec name; also the accepted `ZTERM_WIN_ENCODER` override value.
    pub codec_name: &'static str,
    /// Arguments used by the one-frame startup probe. Table order is probe order.
    pub probe_args: &'static [&'static str],
    /// Encoder needs an explicit `format=nv12` conversion on CPU input paths.
    pub input_needs_nv12: bool,
    /// Max fps at any resolution.
    pub max_fps: u32,
    /// Max fps at 3840x2160 or larger.
    pub max_fps_at_4k: u32,
    /// Max bitrate ceiling in kbps.
    pub max_kbps: u32,
    /// Encoder can consume ddagrab D3D11 frames without hwdownload.
    pub d3d11_zerocopy: bool,
    /// Software encoder: no further encoder fallback exists.
    pub software: bool,
    pub emit_args: WindowsEncoderArgEmitter,
}

// @table:decisions id=zterm_capture_vt.windows_encoder_profile_table object=WindowsCaptureInputPolicy module=zterm_capture_vt
pub const WINDOWS_ENCODER_PROFILE_TABLE: &[WindowsEncoderProfile] = &[
    WindowsEncoderProfile {
        backend: WindowsEncoderBackend::Nvenc,
        codec_name: "h264_nvenc",
        probe_args: &["-c:v", "h264_nvenc", "-preset", "p1", "-tune", "ull", "-rc", "cbr", "-zerolatency", "1"],
        input_needs_nv12: false,
        max_fps: 144,
        max_fps_at_4k: 144,
        max_kbps: 80_000,
        d3d11_zerocopy: true,
        software: false,
        emit_args: emit_nvenc_args,
    },
    WindowsEncoderProfile {
        backend: WindowsEncoderBackend::Qsv,
        codec_name: "h264_qsv",
        probe_args: &[
            "-vf", "format=nv12",
            "-c:v", "h264_qsv",
            "-preset", "fast",
            "-async_depth", "1",
            "-look_ahead", "0",
            "-profile:v", "main",
            "-forced_idr", "1",
            "-aud", "1",
        ],
        input_needs_nv12: true,
        max_fps: 60,
        max_fps_at_4k: 60,
        max_kbps: 20_000,
        d3d11_zerocopy: false,
        software: false,
        emit_args: emit_qsv_args,
    },
    WindowsEncoderProfile {
        backend: WindowsEncoderBackend::Amf,
        codec_name: "h264_amf",
        probe_args: &["-c:v", "h264_amf", "-usage", "ultralowlatency"],
        input_needs_nv12: false,
        max_fps: 60,
        max_fps_at_4k: 60,
        max_kbps: 24_000,
        d3d11_zerocopy: false,
        software: false,
        emit_args: emit_amf_args,
    },
    WindowsEncoderProfile {
        backend: WindowsEncoderBackend::MediaFoundation,
        codec_name: "h264_mf",
        probe_args: &["-vf", "format=nv12", "-c:v", "h264_mf", "-hw_encoding", "1"],
        input_needs_nv12: true,
        max_fps: 60,
        max_fps_at_4k: 60,
        max_kbps: 20_000,
        d3d11_zerocopy: false,
        software: false,
        emit_args: emit_mf_args,
    },
    WindowsEncoderProfile {
        backend: WindowsEncoderBackend::Libx264,
        codec_name: "libx264",
        probe_args: &["-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency"],
        input_needs_nv12: false,
        max_fps: 60,
        max_fps_at_4k: 30,
        max_kbps: 16_000,
        d3d11_zerocopy: false,
        software: true,
        emit_args: emit_libx264_args,
    },
];

// ---------------------------------------------------------------------------------------------
// Encoder selection (forced software / env override / probe hit / no probe hit).
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowsEncoderSource {
    pub fixed: Option<WindowsEncoderBackend>,
    pub use_override: bool,
    pub use_probe: bool,
}

impl WindowsEncoderSource {
    pub const fn fixed(backend: WindowsEncoderBackend) -> Self {
        Self { fixed: Some(backend), use_override: false, use_probe: false }
    }

    pub const fn env_override() -> Self {
        Self { fixed: None, use_override: true, use_probe: false }
    }

    pub const fn probe_hit() -> Self {
        Self { fixed: None, use_override: false, use_probe: true }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct WindowsEncoderSelectRule {
    pub force_software: Option<bool>,
    pub has_override: Option<bool>,
    pub has_probe_hit: Option<bool>,
    pub source: WindowsEncoderSource,
}

// @table:decisions id=zterm_capture_vt.windows_encoder_select_rules object=WindowsCaptureInputPolicy module=zterm_capture_vt
pub const WINDOWS_ENCODER_SELECT_RULES: &[WindowsEncoderSelectRule] = &[
    WindowsEncoderSelectRule {
        force_software: Some(true),
        has_override: None,
        has_probe_hit: None,
        source: WindowsEncoderSource::fixed(WindowsEncoderBackend::Libx264),
    },
    WindowsEncoderSelectRule {
        force_software: Some(false),
        has_override: Some(true),
        has_probe_hit: None,
        source: WindowsEncoderSource::env_override(),
    },
    WindowsEncoderSelectRule {
        force_software: Some(false),
        has_override: Some(false),
        has_probe_hit: Some(true),
        source: WindowsEncoderSource::probe_hit(),
    },
    WindowsEncoderSelectRule {
        force_software: Some(false),
        has_override: Some(false),
        has_probe_hit: Some(false),
        source: WindowsEncoderSource::fixed(WindowsEncoderBackend::Libx264),
    },
];

// ---------------------------------------------------------------------------------------------
// Capture input routing (WGC D3D11 NV12 / atlas pipe / window pipe / ddagrab / gdigrab).
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowsCaptureInputKind {
    /// Multi-window atlas captured via WGC + D3D11 NV12 + in-process MF H.264.
    WgcD3d11Atlas,
    /// Multi-window atlas composed by the feeder and piped as raw BGRA.
    RawPipeAtlas,
    /// Single target window captured via WGC + D3D11 NV12 + in-process MF H.264.
    WgcD3d11Window,
    /// Single target window captured by the feeder and piped as raw BGRA.
    RawPipeWindow,
    DdaGrab,
    GdiGrab,
}

#[derive(Debug, Clone, Copy)]
pub struct WindowsCaptureInputRule {
    pub has_tiles: Option<bool>,
    pub has_target_window: Option<bool>,
    pub high_fps_or_game: Option<bool>,
    pub wgc_failed: Option<bool>,
    pub dda_failed: Option<bool>,
    pub kind: WindowsCaptureInputKind,
}

// @table:decisions id=zterm_capture_vt.windows_capture_input_rules object=WindowsCaptureInputPolicy module=zterm_capture_vt
pub const WINDOWS_CAPTURE_INPUT_RULES: &[WindowsCaptureInputRule] = &[
    WindowsCaptureInputRule {
        has_tiles: Some(true),
        has_target_window: None,
        high_fps_or_game: None,
        wgc_failed: Some(false),
        dda_failed: None,
        kind: WindowsCaptureInputKind::WgcD3d11Atlas,
    },
    WindowsCaptureInputRule {
        has_tiles: Some(true),
        has_target_window: None,
        high_fps_or_game: None,
        wgc_failed: Some(true),
        dda_failed: None,
        kind: WindowsCaptureInputKind::RawPipeAtlas,
    },
    WindowsCaptureInputRule {
        has_tiles: Some(false),
        has_target_window: Some(true),
        high_fps_or_game: None,
        wgc_failed: Some(false),
        dda_failed: None,
        kind: WindowsCaptureInputKind::WgcD3d11Window,
    },
    WindowsCaptureInputRule {
        has_tiles: Some(false),
        has_target_window: Some(true),
        high_fps_or_game: None,
        wgc_failed: Some(true),
        dda_failed: None,
        kind: WindowsCaptureInputKind::RawPipeWindow,
    },
    WindowsCaptureInputRule {
        has_tiles: Some(false),
        has_target_window: Some(false),
        high_fps_or_game: Some(true),
        wgc_failed: None,
        dda_failed: Some(false),
        kind: WindowsCaptureInputKind::DdaGrab,
    },
    WindowsCaptureInputRule {
        has_tiles: Some(false),
        has_target_window: Some(false),
        high_fps_or_game: Some(true),
        wgc_failed: None,
        dda_failed: Some(true),
        kind: WindowsCaptureInputKind::GdiGrab,
    },
    WindowsCaptureInputRule {
        has_tiles: Some(false),
        has_target_window: Some(false),
        high_fps_or_game: Some(false),
        wgc_failed: None,
        dda_failed: None,
        kind: WindowsCaptureInputKind::GdiGrab,
    },
];

// ---------------------------------------------------------------------------------------------
// Display input pipeline (gdigrab / ddagrab D3D11 zero-copy / ddagrab hwdownload).
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowsDisplayInputMode {
    GdiGrab,
    DdaGpuZeroCopyD3d11,
    DdaCpuHwDownload,
}

#[derive(Debug, Clone, Copy)]
pub struct WindowsDisplayInputRule {
    pub dda_requested: Option<bool>,
    pub display_found: Option<bool>,
    pub encoder_d3d11_zerocopy: Option<bool>,
    pub needs_crop: Option<bool>,
    pub gpu_zerocopy_failed: Option<bool>,
    pub mode: WindowsDisplayInputMode,
}

// @table:decisions id=zterm_capture_vt.windows_display_input_rules object=WindowsCaptureInputPolicy module=zterm_capture_vt
pub const WINDOWS_DISPLAY_INPUT_RULES: &[WindowsDisplayInputRule] = &[
    WindowsDisplayInputRule {
        dda_requested: Some(false),
        display_found: None,
        encoder_d3d11_zerocopy: None,
        needs_crop: None,
        gpu_zerocopy_failed: None,
        mode: WindowsDisplayInputMode::GdiGrab,
    },
    WindowsDisplayInputRule {
        dda_requested: Some(true),
        display_found: Some(false),
        encoder_d3d11_zerocopy: None,
        needs_crop: None,
        gpu_zerocopy_failed: None,
        mode: WindowsDisplayInputMode::GdiGrab,
    },
    WindowsDisplayInputRule {
        dda_requested: Some(true),
        display_found: Some(true),
        encoder_d3d11_zerocopy: Some(true),
        needs_crop: Some(false),
        gpu_zerocopy_failed: Some(false),
        mode: WindowsDisplayInputMode::DdaGpuZeroCopyD3d11,
    },
    WindowsDisplayInputRule {
        dda_requested: Some(true),
        display_found: Some(true),
        encoder_d3d11_zerocopy: Some(true),
        needs_crop: Some(false),
        gpu_zerocopy_failed: Some(true),
        mode: WindowsDisplayInputMode::DdaCpuHwDownload,
    },
    WindowsDisplayInputRule {
        dda_requested: Some(true),
        display_found: Some(true),
        encoder_d3d11_zerocopy: Some(true),
        needs_crop: Some(true),
        gpu_zerocopy_failed: None,
        mode: WindowsDisplayInputMode::DdaCpuHwDownload,
    },
    WindowsDisplayInputRule {
        dda_requested: Some(true),
        display_found: Some(true),
        encoder_d3d11_zerocopy: Some(false),
        needs_crop: None,
        gpu_zerocopy_failed: None,
        mode: WindowsDisplayInputMode::DdaCpuHwDownload,
    },
];

// ---------------------------------------------------------------------------------------------
// NVENC preset.
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct WindowsNvencPresetRule {
    pub game_mode: Option<bool>,
    pub high_fps: Option<bool>,
    pub preset: &'static str,
}

// @table:decisions id=zterm_capture_vt.windows_nvenc_preset_rules object=WindowsCaptureInputPolicy module=zterm_capture_vt
pub const WINDOWS_NVENC_PRESET_RULES: &[WindowsNvencPresetRule] = &[
    WindowsNvencPresetRule { game_mode: Some(true), high_fps: Some(true), preset: "p3" },
    WindowsNvencPresetRule { game_mode: Some(true), high_fps: Some(false), preset: "p4" },
    WindowsNvencPresetRule { game_mode: Some(false), high_fps: None, preset: "p4" },
];

// ---------------------------------------------------------------------------------------------
// Capture failure recovery (zero-frame exit -> hwdownload -> gdigrab -> libx264).
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowsCaptureFailureDecision {
    NoFallback,
    FallbackToCpuDownload,
    FallbackToGdiGrab,
    FallbackToSoftwareEncoder,
}

#[derive(Debug, Clone, Copy)]
pub struct WindowsCaptureFailureFacts {
    pub intentional_restart: bool,
    pub emitted_any_frame: bool,
    pub used_dda: bool,
    pub used_dda_gpu_zerocopy: bool,
    pub already_forced_cpu_download: bool,
    pub already_forced_gdi: bool,
    pub is_software_encoder: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct WindowsCaptureFailureRule {
    pub intentional_restart: Option<bool>,
    pub emitted_any_frame: Option<bool>,
    pub used_dda: Option<bool>,
    pub used_dda_gpu_zerocopy: Option<bool>,
    pub already_forced_cpu_download: Option<bool>,
    pub already_forced_gdi: Option<bool>,
    pub is_software_encoder: Option<bool>,
    pub decision: WindowsCaptureFailureDecision,
}

// @table:decisions id=zterm_capture_vt.windows_capture_failure_recovery_rules object=WindowsCaptureInputPolicy module=zterm_capture_vt
pub const WINDOWS_CAPTURE_FAILURE_RECOVERY_RULES: &[WindowsCaptureFailureRule] = &[
    WindowsCaptureFailureRule {
        intentional_restart: Some(true),
        emitted_any_frame: None,
        used_dda: None,
        used_dda_gpu_zerocopy: None,
        already_forced_cpu_download: None,
        already_forced_gdi: None,
        is_software_encoder: None,
        decision: WindowsCaptureFailureDecision::NoFallback,
    },
    WindowsCaptureFailureRule {
        intentional_restart: Some(false),
        emitted_any_frame: Some(true),
        used_dda: None,
        used_dda_gpu_zerocopy: None,
        already_forced_cpu_download: None,
        already_forced_gdi: None,
        is_software_encoder: None,
        decision: WindowsCaptureFailureDecision::NoFallback,
    },
    WindowsCaptureFailureRule {
        intentional_restart: Some(false),
        emitted_any_frame: Some(false),
        used_dda: Some(true),
        used_dda_gpu_zerocopy: Some(true),
        already_forced_cpu_download: Some(false),
        already_forced_gdi: None,
        is_software_encoder: None,
        decision: WindowsCaptureFailureDecision::FallbackToCpuDownload,
    },
    WindowsCaptureFailureRule {
        intentional_restart: Some(false),
        emitted_any_frame: Some(false),
        used_dda: Some(true),
        used_dda_gpu_zerocopy: Some(true),
        already_forced_cpu_download: Some(true),
        already_forced_gdi: Some(false),
        is_software_encoder: None,
        decision: WindowsCaptureFailureDecision::FallbackToGdiGrab,
    },
    WindowsCaptureFailureRule {
        intentional_restart: Some(false),
        emitted_any_frame: Some(false),
        used_dda: Some(true),
        used_dda_gpu_zerocopy: Some(false),
        already_forced_cpu_download: None,
        already_forced_gdi: Some(false),
        is_software_encoder: None,
        decision: WindowsCaptureFailureDecision::FallbackToGdiGrab,
    },
    WindowsCaptureFailureRule {
        intentional_restart: Some(false),
        emitted_any_frame: Some(false),
        used_dda: Some(true),
        used_dda_gpu_zerocopy: Some(true),
        already_forced_cpu_download: Some(true),
        already_forced_gdi: Some(true),
        is_software_encoder: Some(false),
        decision: WindowsCaptureFailureDecision::FallbackToSoftwareEncoder,
    },
    WindowsCaptureFailureRule {
        intentional_restart: Some(false),
        emitted_any_frame: Some(false),
        used_dda: Some(true),
        used_dda_gpu_zerocopy: Some(false),
        already_forced_cpu_download: None,
        already_forced_gdi: Some(true),
        is_software_encoder: Some(false),
        decision: WindowsCaptureFailureDecision::FallbackToSoftwareEncoder,
    },
    WindowsCaptureFailureRule {
        intentional_restart: Some(false),
        emitted_any_frame: Some(false),
        used_dda: Some(false),
        used_dda_gpu_zerocopy: None,
        already_forced_cpu_download: None,
        already_forced_gdi: None,
        is_software_encoder: Some(false),
        decision: WindowsCaptureFailureDecision::FallbackToSoftwareEncoder,
    },
    WindowsCaptureFailureRule {
        intentional_restart: Some(false),
        emitted_any_frame: Some(false),
        used_dda: Some(true),
        used_dda_gpu_zerocopy: Some(true),
        already_forced_cpu_download: Some(true),
        already_forced_gdi: Some(true),
        is_software_encoder: Some(true),
        decision: WindowsCaptureFailureDecision::NoFallback,
    },
    WindowsCaptureFailureRule {
        intentional_restart: Some(false),
        emitted_any_frame: Some(false),
        used_dda: Some(true),
        used_dda_gpu_zerocopy: Some(false),
        already_forced_cpu_download: None,
        already_forced_gdi: Some(true),
        is_software_encoder: Some(true),
        decision: WindowsCaptureFailureDecision::NoFallback,
    },
    WindowsCaptureFailureRule {
        intentional_restart: Some(false),
        emitted_any_frame: Some(false),
        used_dda: Some(false),
        used_dda_gpu_zerocopy: None,
        already_forced_cpu_download: None,
        already_forced_gdi: None,
        is_software_encoder: Some(true),
        decision: WindowsCaptureFailureDecision::NoFallback,
    },
];

/// What each recovery decision changes in the capture loop's fallback state.
#[derive(Debug, Clone, Copy)]
pub struct WindowsCaptureFallbackAction {
    pub decision: WindowsCaptureFailureDecision,
    pub set_force_cpu_download: bool,
    pub set_force_gdi: bool,
    pub set_force_software: bool,
    pub warn: Option<&'static str>,
}

// @table:decisions id=zterm_capture_vt.windows_capture_fallback_actions object=WindowsCaptureInputPolicy module=zterm_capture_vt
pub const WINDOWS_CAPTURE_FALLBACK_ACTIONS: &[WindowsCaptureFallbackAction] = &[
    WindowsCaptureFallbackAction {
        decision: WindowsCaptureFailureDecision::NoFallback,
        set_force_cpu_download: false,
        set_force_gdi: false,
        set_force_software: false,
        warn: None,
    },
    WindowsCaptureFallbackAction {
        decision: WindowsCaptureFailureDecision::FallbackToCpuDownload,
        set_force_cpu_download: true,
        set_force_gdi: false,
        set_force_software: false,
        warn: Some("ddagrab zero-copy scale_d3d11 exited without emitting frames; falling back to hwdownload"),
    },
    WindowsCaptureFallbackAction {
        decision: WindowsCaptureFailureDecision::FallbackToGdiGrab,
        set_force_cpu_download: false,
        set_force_gdi: true,
        set_force_software: false,
        warn: Some("ddagrab exited without emitting frames; falling back to gdigrab"),
    },
    WindowsCaptureFallbackAction {
        decision: WindowsCaptureFailureDecision::FallbackToSoftwareEncoder,
        set_force_cpu_download: false,
        set_force_gdi: false,
        set_force_software: true,
        warn: Some("hardware encoder exited without emitting frames; falling back to libx264"),
    },
];

// ---------------------------------------------------------------------------------------------
// ffmpeg reconfigure on congestion (separate decision path: runtime encoding updates).
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowsFfmpegReconfigureDecision {
    RestartFfmpeg,
    KeepRunning,
}

#[derive(Debug, Clone, Copy)]
pub struct WindowsFfmpegReconfigureFacts {
    pub cooldown_elapsed: bool,
    pub scale_changed: bool,
    pub severe_drop: bool,
    pub large_recovery: bool,
}

#[derive(Clone, Copy)]
pub struct WindowsFfmpegReconfigureRule {
    pub cooldown_elapsed: Option<bool>,
    pub scale_changed: Option<bool>,
    pub severe_drop: Option<bool>,
    pub large_recovery: Option<bool>,
    pub decision: WindowsFfmpegReconfigureDecision,
}

// @table:decisions id=zterm_capture_vt.windows_ffmpeg_reconfigure_rules object=WindowsCaptureInputPolicy module=zterm_capture_vt
pub const WINDOWS_FFMPEG_RECONFIGURE_RULES: &[WindowsFfmpegReconfigureRule] = &[
    WindowsFfmpegReconfigureRule {
        cooldown_elapsed: Some(false),
        scale_changed: None,
        severe_drop: None,
        large_recovery: None,
        decision: WindowsFfmpegReconfigureDecision::KeepRunning,
    },
    WindowsFfmpegReconfigureRule {
        cooldown_elapsed: Some(true),
        scale_changed: Some(true),
        severe_drop: None,
        large_recovery: None,
        decision: WindowsFfmpegReconfigureDecision::RestartFfmpeg,
    },
    WindowsFfmpegReconfigureRule {
        cooldown_elapsed: Some(true),
        scale_changed: Some(false),
        severe_drop: Some(true),
        large_recovery: None,
        decision: WindowsFfmpegReconfigureDecision::RestartFfmpeg,
    },
    WindowsFfmpegReconfigureRule {
        cooldown_elapsed: Some(true),
        scale_changed: Some(false),
        severe_drop: Some(false),
        large_recovery: Some(true),
        decision: WindowsFfmpegReconfigureDecision::RestartFfmpeg,
    },
    WindowsFfmpegReconfigureRule {
        cooldown_elapsed: Some(true),
        scale_changed: Some(false),
        severe_drop: Some(false),
        large_recovery: Some(false),
        decision: WindowsFfmpegReconfigureDecision::KeepRunning,
    },
];

pub fn decide_windows_ffmpeg_reconfigure(
    facts: WindowsFfmpegReconfigureFacts,
) -> WindowsFfmpegReconfigureDecision {
    appsdk_table_engine::decide(
        WINDOWS_FFMPEG_RECONFIGURE_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.cooldown_elapsed.is_none_or(|v| v == facts.cooldown_elapsed)
                && row.scale_changed.is_none_or(|v| v == facts.scale_changed)
                && row.severe_drop.is_none_or(|v| v == facts.severe_drop)
                && row.large_recovery.is_none_or(|v| v == facts.large_recovery)
        },
        |row| Ok(row.decision),
    )
    .map(|plan| plan[0])
    .unwrap_or(WindowsFfmpegReconfigureDecision::KeepRunning)
}

// ---------------------------------------------------------------------------------------------
// Initial fps cap (separate decision path: session start / profile update).
// ---------------------------------------------------------------------------------------------

#[derive(Clone, Copy)]
pub struct WindowsGameInitialFpsRule {
    pub game_mode: Option<bool>,
    pub is_4k_or_larger: Option<bool>,
    pub max_initial_fps: u32,
}

// @table:decisions id=zterm_capture_vt.windows_game_initial_fps_rules object=WindowsCaptureInputPolicy module=zterm_capture_vt
pub const WINDOWS_GAME_INITIAL_FPS_RULES: &[WindowsGameInitialFpsRule] = &[
    WindowsGameInitialFpsRule {
        game_mode: Some(true),
        is_4k_or_larger: Some(false),
        max_initial_fps: 120,
    },
    WindowsGameInitialFpsRule {
        game_mode: Some(true),
        is_4k_or_larger: Some(true),
        max_initial_fps: 60,
    },
    WindowsGameInitialFpsRule {
        game_mode: Some(false),
        is_4k_or_larger: None,
        max_initial_fps: 144,
    },
];

pub fn decide_windows_initial_fps(game_mode: bool, is_4k_or_larger: bool, ceiling_fps: u32) -> u32 {
    let cap = appsdk_table_engine::decide(
        WINDOWS_GAME_INITIAL_FPS_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.game_mode.is_none_or(|v| v == game_mode)
                && row.is_4k_or_larger.is_none_or(|v| v == is_4k_or_larger)
        },
        |row| Ok(row.max_initial_fps),
    )
    .map(|plan| plan[0])
    .unwrap_or(60);
    ceiling_fps.clamp(5, 144).min(cap)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_initial_fps_table_caps_game_mode_by_resolution() {
        assert_eq!(decide_windows_initial_fps(true, false, 144), 120);
        assert_eq!(decide_windows_initial_fps(true, false, 90), 90);
        assert_eq!(decide_windows_initial_fps(true, true, 144), 60);
        assert_eq!(decide_windows_initial_fps(false, true, 144), 144);
    }

    #[test]
    fn windows_ffmpeg_reconfigure_policy_suppresses_cooldown_and_minor_steps() {
        let decide = |cooldown_elapsed, scale_changed, severe_drop, large_recovery| {
            decide_windows_ffmpeg_reconfigure(WindowsFfmpegReconfigureFacts {
                cooldown_elapsed,
                scale_changed,
                severe_drop,
                large_recovery,
            })
        };
        assert_eq!(decide(false, true, true, true), WindowsFfmpegReconfigureDecision::KeepRunning);
        assert_eq!(decide(true, false, false, false), WindowsFfmpegReconfigureDecision::KeepRunning);
        assert_eq!(decide(true, true, false, false), WindowsFfmpegReconfigureDecision::RestartFfmpeg);
        assert_eq!(decide(true, false, true, false), WindowsFfmpegReconfigureDecision::RestartFfmpeg);
        assert_eq!(decide(true, false, false, true), WindowsFfmpegReconfigureDecision::RestartFfmpeg);
    }

    #[test]
    fn windows_encoder_profile_table_has_unique_backends_and_codec_names() {
        for (i, a) in WINDOWS_ENCODER_PROFILE_TABLE.iter().enumerate() {
            for b in &WINDOWS_ENCODER_PROFILE_TABLE[i + 1..] {
                assert_ne!(a.backend, b.backend);
                assert_ne!(a.codec_name, b.codec_name);
            }
            assert!(a.probe_args.windows(2).any(|w| w == ["-c:v", a.codec_name]));
        }
        // h264_mf must require hardware encoding so CPU software MFT is never selected silently.
        let mf = WINDOWS_ENCODER_PROFILE_TABLE
            .iter()
            .find(|p| p.backend == WindowsEncoderBackend::MediaFoundation)
            .expect("mf profile present");
        assert!(mf.probe_args.windows(2).any(|w| w == ["-hw_encoding", "1"]));
    }
}
