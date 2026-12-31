// @chip:circuit-pure
//! Pure `HostAudioHub` capture reconcile and frame acceptance policy tables.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum HostAudioCaptureAction {
    StartCapture,
    StopCapture,
    Noop,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct HostAudioCaptureRule {
    pub want_capture: bool,
    pub has_capture: bool,
    pub action: HostAudioCaptureAction,
}

// @table:decisions id=zterm_media_rs.host_audio_capture_reconcile_rules object=RemoteWindowStream module=zterm_media_rs
pub(crate) const HOST_AUDIO_CAPTURE_RECONCILE_RULES: &[HostAudioCaptureRule] = &[
    HostAudioCaptureRule {
        want_capture: true,
        has_capture: false,
        action: HostAudioCaptureAction::StartCapture,
    },
    HostAudioCaptureRule {
        want_capture: true,
        has_capture: true,
        action: HostAudioCaptureAction::Noop,
    },
    HostAudioCaptureRule {
        want_capture: false,
        has_capture: true,
        action: HostAudioCaptureAction::StopCapture,
    },
    HostAudioCaptureRule {
        want_capture: false,
        has_capture: false,
        action: HostAudioCaptureAction::Noop,
    },
];

pub(crate) fn decide_host_audio_capture_action_with_rules(
    rules: &[HostAudioCaptureRule],
    want_capture: bool,
    has_capture: bool,
) -> HostAudioCaptureAction {
    appsdk_table_engine::decide(
        rules,
        appsdk_table_engine::Mode::Unique,
        |row| row.want_capture == want_capture && row.has_capture == has_capture,
        |row| Ok(row.action),
    )
    .expect("complete disjoint MediaHost audio capture reconcile rules")[0]
}

pub(crate) fn decide_host_audio_capture_action(
    want_capture: bool,
    has_capture: bool,
) -> HostAudioCaptureAction {
    decide_host_audio_capture_action_with_rules(
        HOST_AUDIO_CAPTURE_RECONCILE_RULES,
        want_capture,
        has_capture,
    )
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct HostAudioFrameAcceptRule {
    pub has_samples: bool,
    pub rate_ok: Option<bool>,
    pub channels_ok: Option<bool>,
    pub accept: bool,
}

// @table:decisions id=zterm_media_rs.host_audio_frame_accept_rules object=RemoteWindowStream module=zterm_media_rs
pub(crate) const HOST_AUDIO_FRAME_ACCEPT_RULES: &[HostAudioFrameAcceptRule] = &[
    HostAudioFrameAcceptRule {
        has_samples: true,
        rate_ok: Some(true),
        channels_ok: Some(true),
        accept: true,
    },
    HostAudioFrameAcceptRule {
        has_samples: true,
        rate_ok: Some(true),
        channels_ok: Some(false),
        accept: false,
    },
    HostAudioFrameAcceptRule {
        has_samples: true,
        rate_ok: Some(false),
        channels_ok: None,
        accept: false,
    },
    HostAudioFrameAcceptRule {
        has_samples: false,
        rate_ok: None,
        channels_ok: None,
        accept: false,
    },
];

impl HostAudioFrameAcceptRule {
    pub(crate) fn matches(self, has_samples: bool, rate_ok: bool, channels_ok: bool) -> bool {
        self.has_samples == has_samples
            && self.rate_ok.is_none_or(|v| v == rate_ok)
            && self.channels_ok.is_none_or(|v| v == channels_ok)
    }
}

pub(crate) fn decide_host_audio_frame_accepted_with_rules(
    rules: &[HostAudioFrameAcceptRule],
    has_samples: bool,
    rate_ok: bool,
    channels_ok: bool,
) -> bool {
    appsdk_table_engine::decide(
        rules,
        appsdk_table_engine::Mode::Unique,
        |row| row.matches(has_samples, rate_ok, channels_ok),
        |row| Ok(row.accept),
    )
    .expect("complete disjoint MediaHost audio frame accept rules")[0]
}

pub(crate) fn decide_host_audio_frame_accepted(
    sample_len: usize,
    sample_rate: u32,
    channels: u16,
) -> bool {
    decide_host_audio_frame_accepted_with_rules(
        HOST_AUDIO_FRAME_ACCEPT_RULES,
        sample_len > 0,
        sample_rate == 48_000,
        channels == 2,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capture_reconcile_table_and_swap() {
        assert_eq!(
            decide_host_audio_capture_action(true, false),
            HostAudioCaptureAction::StartCapture
        );
        assert_eq!(
            decide_host_audio_capture_action(true, true),
            HostAudioCaptureAction::Noop
        );
        assert_eq!(
            decide_host_audio_capture_action(false, true),
            HostAudioCaptureAction::StopCapture
        );
        assert_eq!(
            decide_host_audio_capture_action(false, false),
            HostAudioCaptureAction::Noop
        );

        let swapped: Vec<HostAudioCaptureRule> = HOST_AUDIO_CAPTURE_RECONCILE_RULES
            .iter()
            .copied()
            .map(|row| HostAudioCaptureRule {
                action: match (row.want_capture, row.has_capture) {
                    (true, false) => HostAudioCaptureAction::Noop,
                    _ => row.action,
                },
                ..row
            })
            .collect();
        assert_eq!(
            decide_host_audio_capture_action_with_rules(&swapped, true, false),
            HostAudioCaptureAction::Noop
        );
    }

    #[test]
    fn frame_accept_table_and_swap() {
        assert!(decide_host_audio_frame_accepted(960, 48_000, 2));
        assert!(!decide_host_audio_frame_accepted(0, 48_000, 2));
        assert!(!decide_host_audio_frame_accepted(960, 44_100, 2));
        assert!(!decide_host_audio_frame_accepted(960, 48_000, 1));

        let swapped: Vec<HostAudioFrameAcceptRule> = HOST_AUDIO_FRAME_ACCEPT_RULES
            .iter()
            .copied()
            .map(|row| HostAudioFrameAcceptRule {
                accept: !row.accept,
                ..row
            })
            .collect();
        assert!(!decide_host_audio_frame_accepted_with_rules(&swapped, true, true, true));
        assert!(decide_host_audio_frame_accepted_with_rules(&swapped, false, false, false));
    }
}
