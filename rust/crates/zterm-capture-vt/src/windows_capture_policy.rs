//! Table-driven Windows capture input & low-latency game-mode policy.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowsCaptureInputKind {
    RawPipeBgra,
    DdaGrab,
    GdiGrab,
}

#[derive(Debug, Clone, Copy)]
pub struct WindowsCaptureInputFacts {
    pub has_tiles: bool,
    pub has_target_window: bool,
    pub high_fps_or_game: bool,
    pub dda_failed: bool,
}

#[derive(Clone, Copy)]
pub struct WindowsCaptureInputRule {
    pub has_tiles_or_window: Option<bool>,
    pub high_fps_or_game: Option<bool>,
    pub dda_failed: Option<bool>,
    pub kind: WindowsCaptureInputKind,
}

// @table:decisions object=WindowsCaptureInputPolicy module=zterm_capture_vt
pub const WINDOWS_CAPTURE_INPUT_RULES: &[WindowsCaptureInputRule] = &[
    WindowsCaptureInputRule {
        has_tiles_or_window: Some(true),
        high_fps_or_game: None,
        dda_failed: None,
        kind: WindowsCaptureInputKind::RawPipeBgra,
    },
    WindowsCaptureInputRule {
        has_tiles_or_window: Some(false),
        high_fps_or_game: Some(true),
        dda_failed: Some(false),
        kind: WindowsCaptureInputKind::DdaGrab,
    },
    WindowsCaptureInputRule {
        has_tiles_or_window: Some(false),
        high_fps_or_game: Some(true),
        dda_failed: Some(true),
        kind: WindowsCaptureInputKind::GdiGrab,
    },
    WindowsCaptureInputRule {
        has_tiles_or_window: Some(false),
        high_fps_or_game: Some(false),
        dda_failed: None,
        kind: WindowsCaptureInputKind::GdiGrab,
    },
];

pub fn decide_windows_capture_input(facts: WindowsCaptureInputFacts) -> WindowsCaptureInputKind {
    let tiles_or_window = facts.has_tiles || facts.has_target_window;
    appsdk_table_engine::decide(
        WINDOWS_CAPTURE_INPUT_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.has_tiles_or_window.is_none_or(|v| v == tiles_or_window)
                && row.high_fps_or_game.is_none_or(|v| v == facts.high_fps_or_game)
                && row.dda_failed.is_none_or(|v| v == facts.dda_failed)
        },
        |row| Ok(row.kind),
    )
    .map(|plan| plan[0])
    .unwrap_or(WindowsCaptureInputKind::GdiGrab)
}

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

// @table:decisions object=WindowsCaptureInputPolicy module=zterm_capture_vt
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowsDdaPipelineMode {
    GpuZeroCopyD3d11,
    CpuHwDownload,
}

#[derive(Debug, Clone, Copy)]
pub struct WindowsDdaPipelineFacts {
    pub is_nvenc: bool,
    pub needs_crop: bool,
    pub dda_gpu_zerocopy_failed: bool,
}

#[derive(Clone, Copy)]
pub struct WindowsDdaPipelineRule {
    pub is_nvenc: Option<bool>,
    pub needs_crop: Option<bool>,
    pub dda_gpu_zerocopy_failed: Option<bool>,
    pub mode: WindowsDdaPipelineMode,
}

// @table:decisions object=WindowsCaptureInputPolicy module=zterm_capture_vt
pub const WINDOWS_DDA_PIPELINE_RULES: &[WindowsDdaPipelineRule] = &[
    WindowsDdaPipelineRule {
        is_nvenc: Some(true),
        needs_crop: Some(false),
        dda_gpu_zerocopy_failed: Some(false),
        mode: WindowsDdaPipelineMode::GpuZeroCopyD3d11,
    },
    WindowsDdaPipelineRule {
        is_nvenc: Some(true),
        needs_crop: Some(false),
        dda_gpu_zerocopy_failed: Some(true),
        mode: WindowsDdaPipelineMode::CpuHwDownload,
    },
    WindowsDdaPipelineRule {
        is_nvenc: Some(true),
        needs_crop: Some(true),
        dda_gpu_zerocopy_failed: None,
        mode: WindowsDdaPipelineMode::CpuHwDownload,
    },
    WindowsDdaPipelineRule {
        is_nvenc: Some(false),
        needs_crop: None,
        dda_gpu_zerocopy_failed: None,
        mode: WindowsDdaPipelineMode::CpuHwDownload,
    },
];

pub fn decide_windows_dda_pipeline(facts: WindowsDdaPipelineFacts) -> WindowsDdaPipelineMode {
    appsdk_table_engine::decide(
        WINDOWS_DDA_PIPELINE_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.is_nvenc.is_none_or(|v| v == facts.is_nvenc)
                && row.needs_crop.is_none_or(|v| v == facts.needs_crop)
                && row
                    .dda_gpu_zerocopy_failed
                    .is_none_or(|v| v == facts.dda_gpu_zerocopy_failed)
        },
        |row| Ok(row.mode),
    )
    .map(|plan| plan[0])
    .unwrap_or(WindowsDdaPipelineMode::CpuHwDownload)
}

#[derive(Clone, Copy)]
pub struct WindowsGameInitialFpsRule {
    pub game_mode: Option<bool>,
    pub is_4k_or_larger: Option<bool>,
    pub max_initial_fps: u32,
}

// @table:decisions object=WindowsCaptureInputPolicy module=zterm_capture_vt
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

#[derive(Clone, Copy)]
pub struct WindowsNvencPresetRule {
    pub game_mode: Option<bool>,
    pub high_fps_over_60: Option<bool>,
    pub preset: &'static str,
}

// @table:decisions object=WindowsCaptureInputPolicy module=zterm_capture_vt
pub const WINDOWS_NVENC_PRESET_RULES: &[WindowsNvencPresetRule] = &[
    WindowsNvencPresetRule {
        game_mode: Some(true),
        high_fps_over_60: Some(true),
        preset: "p3",
    },
    WindowsNvencPresetRule {
        game_mode: Some(true),
        high_fps_over_60: Some(false),
        preset: "p4",
    },
    WindowsNvencPresetRule {
        game_mode: Some(false),
        high_fps_over_60: None,
        preset: "p4",
    },
];

pub fn decide_windows_nvenc_preset(game_mode: bool, fps: u32) -> &'static str {
    let high_fps_over_60 = fps > 60;
    appsdk_table_engine::decide(
        WINDOWS_NVENC_PRESET_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.game_mode.is_none_or(|v| v == game_mode)
                && row.high_fps_over_60.is_none_or(|v| v == high_fps_over_60)
        },
        |row| Ok(row.preset),
    )
    .map(|plan| plan[0])
    .unwrap_or("p4")
}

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

#[derive(Clone, Copy)]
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

// @table:decisions object=WindowsCaptureInputPolicy module=zterm_capture_vt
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

pub fn decide_windows_capture_failure(
    facts: WindowsCaptureFailureFacts,
) -> WindowsCaptureFailureDecision {
    appsdk_table_engine::decide(
        WINDOWS_CAPTURE_FAILURE_RECOVERY_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.intentional_restart.is_none_or(|v| v == facts.intentional_restart)
                && row.emitted_any_frame.is_none_or(|v| v == facts.emitted_any_frame)
                && row.used_dda.is_none_or(|v| v == facts.used_dda)
                && row
                    .used_dda_gpu_zerocopy
                    .is_none_or(|v| v == facts.used_dda_gpu_zerocopy)
                && row
                    .already_forced_cpu_download
                    .is_none_or(|v| v == facts.already_forced_cpu_download)
                && row.already_forced_gdi.is_none_or(|v| v == facts.already_forced_gdi)
                && row.is_software_encoder.is_none_or(|v| v == facts.is_software_encoder)
        },
        |row| Ok(row.decision),
    )
    .map(|plan| plan[0])
    .unwrap_or(WindowsCaptureFailureDecision::NoFallback)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_dda_pipeline_and_game_tuning_tables_route_cleanly() {
        assert_eq!(
            decide_windows_dda_pipeline(WindowsDdaPipelineFacts {
                is_nvenc: true,
                needs_crop: false,
                dda_gpu_zerocopy_failed: false,
            }),
            WindowsDdaPipelineMode::GpuZeroCopyD3d11
        );
        assert_eq!(
            decide_windows_dda_pipeline(WindowsDdaPipelineFacts {
                is_nvenc: true,
                needs_crop: false,
                dda_gpu_zerocopy_failed: true,
            }),
            WindowsDdaPipelineMode::CpuHwDownload
        );
        assert_eq!(
            decide_windows_dda_pipeline(WindowsDdaPipelineFacts {
                is_nvenc: true,
                needs_crop: true,
                dda_gpu_zerocopy_failed: false,
            }),
            WindowsDdaPipelineMode::CpuHwDownload
        );
        assert_eq!(
            decide_windows_dda_pipeline(WindowsDdaPipelineFacts {
                is_nvenc: false,
                needs_crop: false,
                dda_gpu_zerocopy_failed: false,
            }),
            WindowsDdaPipelineMode::CpuHwDownload
        );

        assert_eq!(decide_windows_initial_fps(true, false, 144), 120);
        assert_eq!(decide_windows_initial_fps(true, false, 90), 90);
        assert_eq!(decide_windows_initial_fps(true, true, 144), 60);
        assert_eq!(decide_windows_initial_fps(false, true, 144), 144);

        assert_eq!(decide_windows_nvenc_preset(true, 120), "p3");
        assert_eq!(decide_windows_nvenc_preset(true, 60), "p4");
        assert_eq!(decide_windows_nvenc_preset(false, 120), "p4");
    }

    #[test]
    fn windows_capture_failure_recovery_routes_gpu_zerocopy_to_cpu_then_gdigrab_then_software() {
        assert_eq!(
            decide_windows_capture_failure(WindowsCaptureFailureFacts {
                intentional_restart: true,
                emitted_any_frame: false,
                used_dda: true,
                used_dda_gpu_zerocopy: true,
                already_forced_cpu_download: false,
                already_forced_gdi: false,
                is_software_encoder: false,
            }),
            WindowsCaptureFailureDecision::NoFallback
        );
        assert_eq!(
            decide_windows_capture_failure(WindowsCaptureFailureFacts {
                intentional_restart: false,
                emitted_any_frame: true,
                used_dda: true,
                used_dda_gpu_zerocopy: true,
                already_forced_cpu_download: false,
                already_forced_gdi: false,
                is_software_encoder: false,
            }),
            WindowsCaptureFailureDecision::NoFallback
        );
        assert_eq!(
            decide_windows_capture_failure(WindowsCaptureFailureFacts {
                intentional_restart: false,
                emitted_any_frame: false,
                used_dda: true,
                used_dda_gpu_zerocopy: true,
                already_forced_cpu_download: false,
                already_forced_gdi: false,
                is_software_encoder: false,
            }),
            WindowsCaptureFailureDecision::FallbackToCpuDownload
        );
        assert_eq!(
            decide_windows_capture_failure(WindowsCaptureFailureFacts {
                intentional_restart: false,
                emitted_any_frame: false,
                used_dda: true,
                used_dda_gpu_zerocopy: false,
                already_forced_cpu_download: true,
                already_forced_gdi: false,
                is_software_encoder: false,
            }),
            WindowsCaptureFailureDecision::FallbackToGdiGrab
        );
        assert_eq!(
            decide_windows_capture_failure(WindowsCaptureFailureFacts {
                intentional_restart: false,
                emitted_any_frame: false,
                used_dda: false,
                used_dda_gpu_zerocopy: false,
                already_forced_cpu_download: true,
                already_forced_gdi: true,
                is_software_encoder: false,
            }),
            WindowsCaptureFailureDecision::FallbackToSoftwareEncoder
        );
        assert_eq!(
            decide_windows_capture_failure(WindowsCaptureFailureFacts {
                intentional_restart: false,
                emitted_any_frame: false,
                used_dda: false,
                used_dda_gpu_zerocopy: false,
                already_forced_cpu_download: true,
                already_forced_gdi: true,
                is_software_encoder: true,
            }),
            WindowsCaptureFailureDecision::NoFallback
        );
    }

    #[test]
    fn windows_ffmpeg_reconfigure_policy_suppresses_cooldown_and_minor_steps() {
        assert_eq!(
            decide_windows_ffmpeg_reconfigure(WindowsFfmpegReconfigureFacts {
                cooldown_elapsed: false,
                scale_changed: true,
                severe_drop: true,
                large_recovery: true,
            }),
            WindowsFfmpegReconfigureDecision::KeepRunning
        );
        assert_eq!(
            decide_windows_ffmpeg_reconfigure(WindowsFfmpegReconfigureFacts {
                cooldown_elapsed: true,
                scale_changed: false,
                severe_drop: false,
                large_recovery: false,
            }),
            WindowsFfmpegReconfigureDecision::KeepRunning
        );
        assert_eq!(
            decide_windows_ffmpeg_reconfigure(WindowsFfmpegReconfigureFacts {
                cooldown_elapsed: true,
                scale_changed: true,
                severe_drop: false,
                large_recovery: false,
            }),
            WindowsFfmpegReconfigureDecision::RestartFfmpeg
        );
        assert_eq!(
            decide_windows_ffmpeg_reconfigure(WindowsFfmpegReconfigureFacts {
                cooldown_elapsed: true,
                scale_changed: false,
                severe_drop: true,
                large_recovery: false,
            }),
            WindowsFfmpegReconfigureDecision::RestartFfmpeg
        );
        assert_eq!(
            decide_windows_ffmpeg_reconfigure(WindowsFfmpegReconfigureFacts {
                cooldown_elapsed: true,
                scale_changed: false,
                severe_drop: false,
                large_recovery: true,
            }),
            WindowsFfmpegReconfigureDecision::RestartFfmpeg
        );
    }

    #[test]
    fn windows_capture_input_policy_routes_game_desktop_to_ddagrab_and_falls_back_cleanly() {
        assert_eq!(
            decide_windows_capture_input(WindowsCaptureInputFacts {
                has_tiles: false,
                has_target_window: false,
                high_fps_or_game: true,
                dda_failed: false,
            }),
            WindowsCaptureInputKind::DdaGrab
        );
        assert_eq!(
            decide_windows_capture_input(WindowsCaptureInputFacts {
                has_tiles: false,
                has_target_window: false,
                high_fps_or_game: true,
                dda_failed: true,
            }),
            WindowsCaptureInputKind::GdiGrab
        );
        assert_eq!(
            decide_windows_capture_input(WindowsCaptureInputFacts {
                has_tiles: true,
                has_target_window: false,
                high_fps_or_game: true,
                dda_failed: false,
            }),
            WindowsCaptureInputKind::RawPipeBgra
        );
        assert_eq!(
            decide_windows_capture_input(WindowsCaptureInputFacts {
                has_tiles: false,
                has_target_window: false,
                high_fps_or_game: false,
                dda_failed: false,
            }),
            WindowsCaptureInputKind::GdiGrab
        );
    }
}
