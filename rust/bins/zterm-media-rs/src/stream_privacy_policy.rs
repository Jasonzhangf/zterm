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
#[path = "stream_privacy_policy_tests_test.rs"]
mod tests;
