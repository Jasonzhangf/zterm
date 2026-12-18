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

#[cfg(test)]
mod tests {
    use super::*;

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
