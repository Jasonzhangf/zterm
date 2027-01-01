// @chip:circuit-pure
//! Pure remote audio playback command, route-mode normalization, and RTP summary
//! formatting chips mirroring `remote-audio-playback.ts`.
//! Zero I/O, zero platform names, zero handwritten control flow outside `#[cfg(test)]`.

use pipeline_runtime::operators::{
    flag_lut::{FlagRow, ANY, IS, NOT},
    logic, lut, mux,
};

use crate::virtual_controls::eval_rw_flag_decode;

pub const REMOTE_AUDIO_CHIP_ID: &str = "l1.remote_window.remote_audio";

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RemoteAudioCommand {
    None = 0,
    Start = 1,
    Stop = 2,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RemoteAudioRouteMode {
    RemoteMuteHost = 0,
    Both = 1,
    HostOnly = 2,
}

// Facts: [streaming, desired_enabled, active, route_changed, needs_initial_stop]
// @table:decisions id=zterm_v3_l1_remote_window.remote_audio_command hit=unique
pub const REMOTE_AUDIO_COMMAND_ROWS: &[FlagRow<u16, 5>] = &[
    FlagRow { when: [NOT, ANY, IS, ANY, ANY], out: RemoteAudioCommand::Stop as u16 },
    FlagRow { when: [NOT, ANY, NOT, ANY, ANY], out: RemoteAudioCommand::None as u16 },
    FlagRow { when: [IS, IS, NOT, ANY, ANY], out: RemoteAudioCommand::Start as u16 },
    FlagRow { when: [IS, IS, IS, IS, ANY], out: RemoteAudioCommand::Start as u16 },
    FlagRow { when: [IS, IS, IS, NOT, ANY], out: RemoteAudioCommand::None as u16 },
    FlagRow { when: [IS, NOT, IS, ANY, ANY], out: RemoteAudioCommand::Stop as u16 },
    FlagRow { when: [IS, NOT, NOT, ANY, IS], out: RemoteAudioCommand::Stop as u16 },
    FlagRow { when: [IS, NOT, NOT, ANY, NOT], out: RemoteAudioCommand::None as u16 },
];

const AUDIO_COMMAND_DECODE: &[(u16, RemoteAudioCommand)] = &[
    (RemoteAudioCommand::None as u16, RemoteAudioCommand::None),
    (RemoteAudioCommand::Start as u16, RemoteAudioCommand::Start),
    (RemoteAudioCommand::Stop as u16, RemoteAudioCommand::Stop),
];

// @table:protocols id=zterm_v3_l1_remote_window.remote_audio_route_modes direction=req_in
pub const REMOTE_AUDIO_ROUTE_MODES: &[(&str, RemoteAudioRouteMode)] = &[
    ("remote-mute-host", RemoteAudioRouteMode::RemoteMuteHost),
    ("both", RemoteAudioRouteMode::Both),
    ("host-only", RemoteAudioRouteMode::HostOnly),
];

#[derive(Debug, Clone, Copy)]
pub struct RemoteAudioPolicy<'a> {
    pub command_rows: &'a [FlagRow<u16, 5>],
    pub route_modes: &'a [(&'a str, RemoteAudioRouteMode)],
    pub default_mode: RemoteAudioRouteMode,
}

pub const DEFAULT_REMOTE_AUDIO_POLICY: RemoteAudioPolicy<'static> = RemoteAudioPolicy {
    command_rows: REMOTE_AUDIO_COMMAND_ROWS,
    route_modes: REMOTE_AUDIO_ROUTE_MODES,
    default_mode: RemoteAudioRouteMode::RemoteMuteHost,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RemoteAudioCommandIn {
    pub streaming: bool,
    pub desired_enabled: bool,
    pub active: bool,
    pub route_changed: bool,
    pub needs_initial_stop: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RemoteAudioStatsIn<'a> {
    pub codec: Option<&'a str>,
    pub bitrate_kbps: Option<f64>,
    pub jitter_buffer_delay_ms: Option<f64>,
    pub packets_lost: i64,
    pub packets_received: i64,
}

const _: () = assert!(core::mem::size_of::<RemoteAudioCommandIn>() <= 128);
const _: () = assert!(core::mem::size_of::<RemoteAudioStatsIn<'_>>() <= 128);

pub fn resolve_remote_audio_command(
    policy: &RemoteAudioPolicy<'_>,
    input: RemoteAudioCommandIn,
) -> Result<RemoteAudioCommand, &'static str> {
    eval_rw_flag_decode(
        policy.command_rows,
        [
            input.streaming,
            input.desired_enabled,
            input.active,
            input.route_changed,
            input.needs_initial_stop,
        ],
        AUDIO_COMMAND_DECODE,
        "REMOTE_AUDIO_COMMAND_ERROR",
        "UNKNOWN_REMOTE_AUDIO_COMMAND",
    )
}

pub fn normalize_remote_audio_route_mode(
    policy: &RemoteAudioPolicy<'_>,
    raw_mode: Option<&str>,
    auto_enabled: Option<bool>,
) -> RemoteAudioRouteMode {
    let parsed = raw_mode
        .map(str::trim)
        .filter(|s| logic::not(s.is_empty()))
        .and_then(|s| lut::lookup_value(policy.route_modes, &s).ok().flatten())
        .unwrap_or(policy.default_mode);
    let enabled = auto_enabled.unwrap_or(true);
    let is_host_only = parsed == RemoteAudioRouteMode::HostOnly;
    mux::mux2(
        logic::not(enabled),
        RemoteAudioRouteMode::HostOnly,
        mux::mux2(is_host_only, policy.default_mode, parsed),
    )
}

fn strip_audio_mime_prefix(codec: &str) -> &str {
    let lower_matches = codec
        .get(..6)
        .map(|head| head.eq_ignore_ascii_case("audio/"))
        .unwrap_or(false);
    mux::mux2(
        lower_matches,
        codec.get(6..).unwrap_or(codec),
        codec,
    )
}

pub fn format_remote_audio_stats_summary(audio: Option<&RemoteAudioStatsIn<'_>>) -> String {
    mux::mux_opt_lazy(
        audio.filter(|a| a.packets_received > 0),
        |a| {
            let codec_raw = a.codec.filter(|s| logic::not(s.is_empty())).unwrap_or("opus");
            let codec = strip_audio_mime_prefix(codec_raw).to_owned();
            let bitrate = a
                .bitrate_kbps
                .filter(|v| logic::and(v.is_finite(), *v > 0.0))
                .map(|v| format!("{} kbps", v.round() as i64))
                .unwrap_or_default();
            let neteq = a
                .jitter_buffer_delay_ms
                .filter(|v| v.is_finite())
                .map(|v| format!("NetEq {} ms", v.round() as i64))
                .unwrap_or_default();
            let lost = a.packets_lost.max(0);
            let total_pkts = a.packets_received.saturating_add(lost);
            let loss_pct = mux::mux2(
                total_pkts > 0,
                (lost as f64 / total_pkts.max(1) as f64) * 100.0,
                0.0,
            );
            let loss_str = mux::mux2_owned(
                total_pkts > 0,
                mux::mux2_owned(
                    loss_pct < 1.0,
                    format!("丢包 {loss_pct:.1}%"),
                    format!("丢包 {loss_pct:.0}%"),
                ),
                String::new(),
            );
            [codec, bitrate, neteq, loss_str]
                .into_iter()
                .filter(|part| logic::not(part.is_empty()))
                .collect::<Vec<String>>()
                .join(" · ")
        },
        String::new,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_all_audio_command_combinations() {
        let p = &DEFAULT_REMOTE_AUDIO_POLICY;
        let check = |streaming, desired_enabled, active, route_changed, needs_initial_stop| {
            resolve_remote_audio_command(
                p,
                RemoteAudioCommandIn { streaming, desired_enabled, active, route_changed, needs_initial_stop },
            )
            .unwrap()
        };
        assert_eq!(check(false, true, false, false, false), RemoteAudioCommand::None);
        assert_eq!(check(false, true, true, false, false), RemoteAudioCommand::Stop);
        assert_eq!(check(true, true, false, false, false), RemoteAudioCommand::Start);
        assert_eq!(check(true, true, true, false, false), RemoteAudioCommand::None);
        assert_eq!(check(true, true, true, true, false), RemoteAudioCommand::Start);
        assert_eq!(check(true, false, true, false, false), RemoteAudioCommand::Stop);
        assert_eq!(check(true, false, false, false, true), RemoteAudioCommand::Stop);
        assert_eq!(check(true, false, false, false, false), RemoteAudioCommand::None);
    }

    #[test]
    fn normalizes_route_mode_formats_stats_and_swaps_table() {
        let p = &DEFAULT_REMOTE_AUDIO_POLICY;
        assert_eq!(normalize_remote_audio_route_mode(p, None, None), RemoteAudioRouteMode::RemoteMuteHost);
        assert_eq!(normalize_remote_audio_route_mode(p, Some("both"), Some(true)), RemoteAudioRouteMode::Both);
        assert_eq!(normalize_remote_audio_route_mode(p, Some("both"), Some(false)), RemoteAudioRouteMode::HostOnly);
        assert_eq!(normalize_remote_audio_route_mode(p, Some("host-only"), Some(true)), RemoteAudioRouteMode::RemoteMuteHost);

        assert_eq!(format_remote_audio_stats_summary(None), "");
        assert_eq!(
            format_remote_audio_stats_summary(Some(&RemoteAudioStatsIn {
                codec: Some("audio/opus"),
                bitrate_kbps: Some(127.6),
                jitter_buffer_delay_ms: Some(14.4),
                packets_lost: 1,
                packets_received: 99,
            })),
            "opus · 128 kbps · NetEq 14 ms · 丢包 1%"
        );

        const ALT_CMD: &[FlagRow<u16, 5>] = &[
            FlagRow { when: [IS, IS, NOT, ANY, ANY], out: RemoteAudioCommand::None as u16 },
        ];
        let alt = RemoteAudioPolicy { command_rows: ALT_CMD, ..DEFAULT_REMOTE_AUDIO_POLICY };
        assert_eq!(
            resolve_remote_audio_command(
                &alt,
                RemoteAudioCommandIn { streaming: true, desired_enabled: true, active: false, route_changed: false, needs_initial_stop: false },
            )
            .unwrap(),
            RemoteAudioCommand::None
        );
    }
}
