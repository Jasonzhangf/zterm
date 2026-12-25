// @chip:circuit-pure
//! Pure policy circuit for default privacy screen curtain and host local speaker mute
//! while any remote stream is active.

include!("generated/stream_privacy_policy_tables.rs");
use pipeline_runtime::operators::{cmp, mux};

pub const DEFAULT_PRIVACY_SCREEN_ENABLED: bool = true;
pub const DEFAULT_MUTE_LOCAL_AUDIO_ENABLED: bool = true;
pub const DEFAULT_REMOTE_AUDIO_ENABLED: bool = false;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StreamPrivacyControlWord {
    pub privacy_curtain_active: bool,
    pub local_audio_muted: bool,
}


/// Pure decision function indexed by manual active stream count.
/// Only explicit manual user-initiated streams may engage privacy curtain or host local audio mute.
pub fn decide_stream_privacy_control_with_table(
    manual_stream_count: usize,
    privacy_pref: bool,
    mute_local_audio_pref: bool,
    has_physical_display: bool,
    table: &[StreamPrivacyControlWord; 16],
) -> StreamPrivacyControlWord {
    let b0 = mux::mux2(cmp::gt(manual_stream_count, 0usize), 8usize, 0usize);
    let b1 = mux::mux2(privacy_pref, 4usize, 0usize);
    let b2 = mux::mux2(mute_local_audio_pref, 2usize, 0usize);
    let b3 = mux::mux2(has_physical_display, 1usize, 0usize);
    table[b0 | b1 | b2 | b3]
}

pub fn decide_stream_privacy_control(
    manual_stream_count: usize,
    privacy_pref: bool,
    mute_local_audio_pref: bool,
    has_physical_display: bool,
) -> StreamPrivacyControlWord {
    decide_stream_privacy_control_with_table(
        manual_stream_count,
        privacy_pref,
        mute_local_audio_pref,
        has_physical_display,
        &STREAM_PRIVACY_CONTROL_TABLE,
    )
}

pub fn resolve_default_remote_audio_enabled(requested: Option<bool>) -> bool {
    requested.unwrap_or(DEFAULT_REMOTE_AUDIO_ENABLED)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn evaluates_all_16_truth_table_rows() {
        for active in [0usize, 1usize, 3usize] {
            for privacy in [false, true] {
                for mute in [false, true] {
                    for physical in [false, true] {
                        let out = decide_stream_privacy_control(active, privacy, mute, physical);
                        let has_stream = active > 0;
                        assert_eq!(out.privacy_curtain_active, has_stream && privacy && physical);
                        assert_eq!(out.local_audio_muted, has_stream && mute);
                    }
                }
            }
        }
    }

    #[test]
    fn table_override_changes_behavior_directly() {
        let mut custom = STREAM_PRIVACY_CONTROL_TABLE;
        custom[0b1111] = StreamPrivacyControlWord {
            privacy_curtain_active: false,
            local_audio_muted: false,
        };
        let out = decide_stream_privacy_control_with_table(1, true, true, true, &custom);
        assert!(!out.privacy_curtain_active);
        assert!(!out.local_audio_muted);
    }

    #[test]
    fn defaults_keep_privacy_mute_and_remote_audio_off_by_default() {
        assert!(DEFAULT_PRIVACY_SCREEN_ENABLED);
        assert!(DEFAULT_MUTE_LOCAL_AUDIO_ENABLED);
        assert!(!DEFAULT_REMOTE_AUDIO_ENABLED);
        assert!(!resolve_default_remote_audio_enabled(None));
        assert!(!resolve_default_remote_audio_enabled(Some(false)));
        assert!(resolve_default_remote_audio_enabled(Some(true)));
        let non_manual = decide_stream_privacy_control(0, true, true, true);
        assert!(!non_manual.privacy_curtain_active);
        assert!(!non_manual.local_audio_muted);
        let manual = decide_stream_privacy_control(1, true, true, true);
        assert!(manual.privacy_curtain_active);
        assert!(manual.local_audio_muted);
    }
}
