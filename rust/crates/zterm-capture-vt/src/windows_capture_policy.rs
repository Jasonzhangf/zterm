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
pub enum WindowsCaptureFailureDecision {
    NoFallback,
    FallbackToGdiGrab,
    FallbackToSoftwareEncoder,
}

#[derive(Debug, Clone, Copy)]
pub struct WindowsCaptureFailureFacts {
    pub intentional_restart: bool,
    pub emitted_any_frame: bool,
    pub used_dda: bool,
    pub already_forced_gdi: bool,
    pub is_software_encoder: bool,
}

#[derive(Clone, Copy)]
pub struct WindowsCaptureFailureRule {
    pub intentional_restart: Option<bool>,
    pub emitted_any_frame: Option<bool>,
    pub used_dda: Option<bool>,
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
        already_forced_gdi: None,
        is_software_encoder: None,
        decision: WindowsCaptureFailureDecision::NoFallback,
    },
    WindowsCaptureFailureRule {
        intentional_restart: Some(false),
        emitted_any_frame: Some(true),
        used_dda: None,
        already_forced_gdi: None,
        is_software_encoder: None,
        decision: WindowsCaptureFailureDecision::NoFallback,
    },
    WindowsCaptureFailureRule {
        intentional_restart: Some(false),
        emitted_any_frame: Some(false),
        used_dda: Some(true),
        already_forced_gdi: Some(false),
        is_software_encoder: None,
        decision: WindowsCaptureFailureDecision::FallbackToGdiGrab,
    },
    WindowsCaptureFailureRule {
        intentional_restart: Some(false),
        emitted_any_frame: Some(false),
        used_dda: Some(true),
        already_forced_gdi: Some(true),
        is_software_encoder: Some(false),
        decision: WindowsCaptureFailureDecision::FallbackToSoftwareEncoder,
    },
    WindowsCaptureFailureRule {
        intentional_restart: Some(false),
        emitted_any_frame: Some(false),
        used_dda: Some(false),
        already_forced_gdi: None,
        is_software_encoder: Some(false),
        decision: WindowsCaptureFailureDecision::FallbackToSoftwareEncoder,
    },
    WindowsCaptureFailureRule {
        intentional_restart: Some(false),
        emitted_any_frame: Some(false),
        used_dda: Some(true),
        already_forced_gdi: Some(true),
        is_software_encoder: Some(true),
        decision: WindowsCaptureFailureDecision::NoFallback,
    },
    WindowsCaptureFailureRule {
        intentional_restart: Some(false),
        emitted_any_frame: Some(false),
        used_dda: Some(false),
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
    fn windows_capture_failure_recovery_routes_ddagrab_to_gdigrab_then_software() {
        assert_eq!(
            decide_windows_capture_failure(WindowsCaptureFailureFacts {
                intentional_restart: true,
                emitted_any_frame: false,
                used_dda: true,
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
