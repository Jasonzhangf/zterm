// @chip:circuit-pure
//! Table-driven Opus audio profile policy (`net.audio.opus_profile`) and
//! host audio route-mode policy (`net.audio.route_mode`).
//!
//! Single PDP for host-to-client WebRTC RTP Opus encoding tiers and audio
//! route control commands. Zero handwritten `if` / `match` branches in policy
//! evaluation: callers supply typed facts and `zterm_chips_chain!` /
//! `appsdk_table_engine::find_rule` select the matching declarative row.

use crate::scenario::NetworkPathClass;
use appsdk_chip_compiler::compile_chips;
use appsdk_table_engine as table_engine;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, Inspection, StaticChain};
use pipeline_runtime::operators::cmp;
use serde::{Deserialize, Serialize};
use zterm_chip_wrapper::zterm_chips_chain;

include!("generated/audio_policy_tables.rs");

pub const AUDIO_OPUS_SAMPLE_RATE_HZ: u32 = 48_000;
pub const AUDIO_OPUS_CHANNELS: u16 = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[repr(u8)]
pub enum AudioOpusProfileKey {
    LanLowDelay,
    WanFec,
    RelayFec,
}

impl AudioOpusProfileKey {
    pub fn as_str(self) -> &'static str {
        const NAMES: [&str; 3] = ["lan_low_delay", "wan_fec", "relay_fec"];
        NAMES[self as usize]
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[repr(u8)]
pub enum AudioOpusApplication {
    RestrictedLowDelay,
    Audio,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct AudioOpusProfileSpec {
    pub key: AudioOpusProfileKey,
    pub sample_rate_hz: u32,
    pub channels: u16,
    pub frame_ms: u32,
    pub bitrate_bps: u32,
    pub application: AudioOpusApplication,
    pub inband_fec: bool,
    pub expected_loss_pct: u8,
    pub dtx: bool,
}

impl AudioOpusProfileSpec {
    pub const fn frame_samples_per_channel(self) -> usize {
        (self.sample_rate_hz as usize * self.frame_ms as usize) / 1000
    }

    pub const fn interleaved_frame_samples(self) -> usize {
        self.frame_samples_per_channel() * (self.channels as usize)
    }
}

pub const AUDIO_PROFILE_LAN_LOW_DELAY: AudioOpusProfileSpec = AudioOpusProfileSpec {
    key: AudioOpusProfileKey::LanLowDelay,
    sample_rate_hz: AUDIO_OPUS_SAMPLE_RATE_HZ,
    channels: AUDIO_OPUS_CHANNELS,
    frame_ms: 10,
    bitrate_bps: 128_000,
    application: AudioOpusApplication::RestrictedLowDelay,
    inband_fec: false,
    expected_loss_pct: 0,
    dtx: false,
};

pub const AUDIO_PROFILE_WAN_FEC: AudioOpusProfileSpec = AudioOpusProfileSpec {
    key: AudioOpusProfileKey::WanFec,
    sample_rate_hz: AUDIO_OPUS_SAMPLE_RATE_HZ,
    channels: AUDIO_OPUS_CHANNELS,
    frame_ms: 20,
    bitrate_bps: 96_000,
    application: AudioOpusApplication::Audio,
    inband_fec: true,
    expected_loss_pct: 10,
    dtx: false,
};

pub const AUDIO_PROFILE_RELAY_FEC: AudioOpusProfileSpec = AudioOpusProfileSpec {
    key: AudioOpusProfileKey::RelayFec,
    sample_rate_hz: AUDIO_OPUS_SAMPLE_RATE_HZ,
    channels: AUDIO_OPUS_CHANNELS,
    frame_ms: 20,
    bitrate_bps: 64_000,
    application: AudioOpusApplication::Audio,
    inband_fec: true,
    expected_loss_pct: 15,
    dtx: true,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AudioOpusProfileRule {
    pub path: Option<NetworkPathClass>,
    pub game_mode: Option<bool>,
    pub high_loss: Option<bool>,
    pub spec: AudioOpusProfileSpec,
}

impl AudioOpusProfileRule {
    pub fn matches(&self, path: NetworkPathClass, game_mode: bool, high_loss: bool) -> bool {
        self.path.is_none_or(|p| p == path)
            && self.game_mode.is_none_or(|g| g == game_mode)
            && self.high_loss.is_none_or(|h| h == high_loss)
    }
}

pub fn resolve_audio_opus_profile_with_table(
    path: NetworkPathClass,
    game_mode: bool,
    high_loss: bool,
    table: &[AudioOpusProfileRule],
) -> AudioOpusProfileSpec {
    table_engine::find_rule(table, |rule| rule.matches(path, game_mode, high_loss))
        .ok()
        .flatten()
        .map_or(AUDIO_PROFILE_RELAY_FEC, |rule| rule.spec)
}

pub fn resolve_audio_opus_profile(
    path: NetworkPathClass,
    game_mode: bool,
    high_loss: bool,
) -> AudioOpusProfileSpec {
    resolve_audio_opus_profile_with_table(path, game_mode, high_loss, AUDIO_OPUS_PROFILE_RULES)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AudioLossHysteresisRule {
    pub currently_high_loss: bool,
    pub min_fraction_lost_pct: u8,
    pub max_fraction_lost_pct: u8,
    pub next_high_loss: bool,
}

pub fn step_audio_loss_hysteresis_with_table(
    currently_high_loss: bool,
    fraction_lost_pct: u8,
    table: &[AudioLossHysteresisRule],
) -> bool {
    let clamped = fraction_lost_pct.min(100);
    table_engine::find_rule(table, |rule| {
        rule.currently_high_loss == currently_high_loss
            && clamped >= rule.min_fraction_lost_pct
            && clamped <= rule.max_fraction_lost_pct
    })
    .ok()
    .flatten()
    .map(|rule| rule.next_high_loss)
    .unwrap_or(currently_high_loss)
}

pub fn step_audio_loss_hysteresis(currently_high_loss: bool, fraction_lost_pct: u8) -> bool {
    step_audio_loss_hysteresis_with_table(
        currently_high_loss,
        fraction_lost_pct,
        AUDIO_LOSS_HYSTERESIS_RULES,
    )
}

pub fn resolve_audio_opus_profile_spec_by_key(key: AudioOpusProfileKey) -> AudioOpusProfileSpec {
    const SPECS: [AudioOpusProfileSpec; 3] = [
        AUDIO_PROFILE_LAN_LOW_DELAY,
        AUDIO_PROFILE_WAN_FEC,
        AUDIO_PROFILE_RELAY_FEC,
    ];
    SPECS[key as usize]
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
#[repr(u8)]
pub enum AudioRouteMode {
    RemoteMuteHost,
    Both,
    HostOnly,
}

impl AudioRouteMode {
    pub const fn as_str(self) -> &'static str {
        const NAMES: [&str; 3] = ["remote-mute-host", "both", "host-only"];
        NAMES[self as usize]
    }

    pub fn parse_str(raw: &str) -> Option<Self> {
        const ENTRIES: [(&str, AudioRouteMode); 3] = [
            ("remote-mute-host", AudioRouteMode::RemoteMuteHost),
            ("both", AudioRouteMode::Both),
            ("host-only", AudioRouteMode::HostOnly),
        ];
        let normalized = raw.trim().to_ascii_lowercase();
        table_engine::find_rule(&ENTRIES, |entry| cmp::eq(entry.0, normalized.as_str()))
            .ok()
            .flatten()
            .map(|entry| entry.1)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[repr(u8)]
pub enum AudioRouteCommandKind {
    Start,
    Stop,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct AudioRouteModeDecision {
    pub route_mode: AudioRouteMode,
    pub remote_audio_enabled: bool,
    pub mute_override: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AudioRouteModeRule {
    pub command: AudioRouteCommandKind,
    pub requested_mode: Option<AudioRouteMode>,
    pub mute_host: Option<bool>,
    pub decision: AudioRouteModeDecision,
}

impl AudioRouteModeRule {
    pub fn matches(
        &self,
        command: AudioRouteCommandKind,
        requested_mode: Option<AudioRouteMode>,
        mute_host: Option<bool>,
    ) -> bool {
        let mode_matches = self
            .requested_mode
            .map_or(requested_mode.is_none(), |expected| requested_mode == Some(expected));
        let mute_matches = self.requested_mode.map_or(
            mute_host == self.mute_host,
            |_| self.mute_host.is_none_or(|expected| mute_host == Some(expected)),
        );
        cmp::eq(self.command, command) && mode_matches && mute_matches
    }
}

const DEFAULT_AUDIO_ROUTE_STOP_DECISION: AudioRouteModeDecision = AudioRouteModeDecision {
    route_mode: AudioRouteMode::HostOnly,
    remote_audio_enabled: false,
    mute_override: Some(false),
};

pub fn resolve_audio_route_mode_decision_with_table(
    command: AudioRouteCommandKind,
    requested_mode: Option<AudioRouteMode>,
    mute_host: Option<bool>,
    table: &[AudioRouteModeRule],
) -> AudioRouteModeDecision {
    table_engine::find_rule(table, |rule| {
        rule.matches(command, requested_mode, mute_host)
    })
    .ok()
    .flatten()
    .map_or(DEFAULT_AUDIO_ROUTE_STOP_DECISION, |rule| rule.decision)
}

pub fn resolve_audio_route_mode_decision(
    command: AudioRouteCommandKind,
    requested_mode: Option<AudioRouteMode>,
    mute_host: Option<bool>,
) -> AudioRouteModeDecision {
    let cold = AudioRouteModeColdPolicy {
        rules: AUDIO_ROUTE_MODE_RULES,
    };
    network_audio_route_mode_chips()
        .run(
            &cold,
            AudioRouteModeHotInput {
                command,
                requested_mode,
                mute_host,
            },
        )
        .expect("complete AUDIO_ROUTE_MODE_RULES")
}

#[derive(Debug, Clone, Copy)]
pub struct AudioOpusProfileColdPolicy {
    pub rules: &'static [AudioOpusProfileRule],
}

#[derive(Debug, Clone, Copy)]
pub struct AudioOpusProfileHotInput {
    pub path: NetworkPathClass,
    pub game_mode: bool,
    pub high_loss: bool,
}

fn chip_match_audio_opus_profile_rule(
    cold: &AudioOpusProfileColdPolicy,
    input: AudioOpusProfileHotInput,
) -> Result<Option<AudioOpusProfileRule>, String> {
    let matched = table_engine::find_rule(cold.rules, |rule| {
        rule.matches(input.path, input.game_mode, input.high_loss)
    })
    .map_err(str::to_string)?;
    Ok(matched.copied())
}

fn chip_project_audio_opus_profile_spec(
    _cold: &AudioOpusProfileColdPolicy,
    matched: Option<AudioOpusProfileRule>,
) -> Result<AudioOpusProfileSpec, String> {
    Ok(matched.map_or(AUDIO_PROFILE_RELAY_FEC, |rule| rule.spec))
}

zterm_chips_chain!(
    pub network_audio_opus_profile_chips, CompositeChip<AudioOpusProfileColdPolicy, AudioOpusProfileHotInput, AudioOpusProfileSpec>,
    pre {
        const { assert!(std::mem::size_of::<AudioOpusProfileHotInput>() <= 128) };
        const { assert!(std::mem::size_of::<AudioOpusProfileSpec>() <= 128) };
    },
    chain "net.audio.opus_profile", "audio_opus_request", "audio_opus_spec",
    stages [
        ("match_audio_opus_profile_rule", "audio_opus_request", "matched_opus_rule", chip_match_audio_opus_profile_rule),
        ("project_audio_opus_profile_spec", "matched_opus_rule", "audio_opus_spec", chip_project_audio_opus_profile_spec),
    ],
);

pub fn inspect_audio_opus_profile_chips() -> Inspection {
    network_audio_opus_profile_chips().inspect()
}

#[derive(Debug, Clone, Copy)]
pub struct AudioRouteModeColdPolicy {
    pub rules: &'static [AudioRouteModeRule],
}

#[derive(Debug, Clone, Copy)]
pub struct AudioRouteModeHotInput {
    pub command: AudioRouteCommandKind,
    pub requested_mode: Option<AudioRouteMode>,
    pub mute_host: Option<bool>,
}

#[derive(Debug, Clone, Copy)]
struct MatchedAudioRouteMode {
    decision: AudioRouteModeDecision,
}

fn chip_match_audio_route_mode_rule(
    cold: &AudioRouteModeColdPolicy,
    input: AudioRouteModeHotInput,
) -> Result<MatchedAudioRouteMode, String> {
    let decision = table_engine::find_rule(cold.rules, |rule| {
        rule.matches(input.command, input.requested_mode, input.mute_host)
    })
    .ok()
    .flatten()
    .map_or(DEFAULT_AUDIO_ROUTE_STOP_DECISION, |rule| rule.decision);
    Ok(MatchedAudioRouteMode { decision })
}

fn chip_project_audio_route_mode_decision(
    _cold: &AudioRouteModeColdPolicy,
    matched: MatchedAudioRouteMode,
) -> Result<AudioRouteModeDecision, String> {
    Ok(matched.decision)
}

zterm_chips_chain!(
    pub network_audio_route_mode_chips, CompositeChip<AudioRouteModeColdPolicy, AudioRouteModeHotInput, AudioRouteModeDecision>,
    pre {
        const { assert!(std::mem::size_of::<AudioRouteModeHotInput>() <= 128) };
        const { assert!(std::mem::size_of::<AudioRouteModeDecision>() <= 128) };
    },
    chain "net.audio.route_mode", "audio_route_request", "audio_route_decision",
    stages [
        ("match_audio_route_mode_rule", "audio_route_request", "matched_route_rule", chip_match_audio_route_mode_rule),
        ("project_audio_route_mode_decision", "matched_route_rule", "audio_route_decision", chip_project_audio_route_mode_decision),
    ],
);

pub fn inspect_audio_route_mode_chips() -> Inspection {
    network_audio_route_mode_chips().inspect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_table_selects_expected_opus_profiles() {
        let lan = resolve_audio_opus_profile(NetworkPathClass::LanDirect, false, false);
        assert_eq!(lan.key, AudioOpusProfileKey::LanLowDelay);
        assert_eq!(lan.sample_rate_hz, 48_000);
        assert_eq!(lan.channels, 2);
        assert_eq!(lan.frame_ms, 10);
        assert_eq!(lan.bitrate_bps, 128_000);
        assert_eq!(lan.application, AudioOpusApplication::RestrictedLowDelay);
        assert!(!lan.inband_fec);
        assert!(!lan.dtx);
        assert_eq!(lan.interleaved_frame_samples(), 960);

        let wan_game = resolve_audio_opus_profile(NetworkPathClass::WanDirect, true, false);
        assert_eq!(wan_game.key, AudioOpusProfileKey::LanLowDelay);

        let wan = resolve_audio_opus_profile(NetworkPathClass::WanDirect, false, false);
        assert_eq!(wan.key, AudioOpusProfileKey::WanFec);
        assert_eq!(wan.frame_ms, 20);
        assert_eq!(wan.bitrate_bps, 96_000);
        assert!(wan.inband_fec);
        assert_eq!(wan.expected_loss_pct, 10);
        assert!(!wan.dtx);
        assert_eq!(wan.interleaved_frame_samples(), 1920);

        let relay = resolve_audio_opus_profile(NetworkPathClass::Relay, true, false);
        assert_eq!(relay.key, AudioOpusProfileKey::RelayFec);
        assert_eq!(relay.bitrate_bps, 64_000);
        assert!(relay.inband_fec);
        assert_eq!(relay.expected_loss_pct, 15);
        assert!(relay.dtx);

        let lan_loss = resolve_audio_opus_profile(NetworkPathClass::LanDirect, true, true);
        assert_eq!(lan_loss.key, AudioOpusProfileKey::RelayFec);
    }

    #[test]
    fn table_swap_changes_resolved_audio_profile_behavior() {
        let custom_table = [
            AudioOpusProfileRule {
                path: Some(NetworkPathClass::LanDirect),
                game_mode: Some(false),
                high_loss: Some(false),
                spec: AUDIO_PROFILE_WAN_FEC,
            },
            AudioOpusProfileRule {
                path: Some(NetworkPathClass::Relay),
                game_mode: Some(false),
                high_loss: Some(true),
                spec: AUDIO_PROFILE_LAN_LOW_DELAY,
            },
        ];
        assert_eq!(
            resolve_audio_opus_profile_with_table(
                NetworkPathClass::LanDirect,
                false,
                false,
                &custom_table
            )
            .key,
            AudioOpusProfileKey::WanFec
        );
        assert_eq!(
            resolve_audio_opus_profile_with_table(
                NetworkPathClass::Relay,
                false,
                true,
                &custom_table
            )
            .key,
            AudioOpusProfileKey::LanLowDelay
        );
    }

    #[test]
    fn loss_hysteresis_uses_declarative_thresholds_and_swaps_with_table() {
        assert!(!step_audio_loss_hysteresis(false, 4));
        assert!(step_audio_loss_hysteresis(false, 5));
        assert!(step_audio_loss_hysteresis(true, 2));
        assert!(!step_audio_loss_hysteresis(true, 1));

        let custom = [
            AudioLossHysteresisRule {
                currently_high_loss: false,
                min_fraction_lost_pct: 10,
                max_fraction_lost_pct: 100,
                next_high_loss: true,
            },
            AudioLossHysteresisRule {
                currently_high_loss: false,
                min_fraction_lost_pct: 0,
                max_fraction_lost_pct: 9,
                next_high_loss: false,
            },
        ];
        assert!(!step_audio_loss_hysteresis_with_table(false, 5, &custom));
        assert!(step_audio_loss_hysteresis_with_table(false, 10, &custom));
    }

    #[test]
    fn audio_route_mode_table_and_chips_resolve_and_swap() {
        assert_eq!(AudioRouteMode::parse_str(" remote-mute-host "), Some(AudioRouteMode::RemoteMuteHost));
        assert_eq!(AudioRouteMode::parse_str("BOTH"), Some(AudioRouteMode::Both));
        assert_eq!(AudioRouteMode::parse_str("host-only"), Some(AudioRouteMode::HostOnly));
        assert_eq!(AudioRouteMode::parse_str("invalid"), None);

        let start_both = resolve_audio_route_mode_decision(
            AudioRouteCommandKind::Start,
            Some(AudioRouteMode::Both),
            Some(true),
        );
        assert_eq!(start_both.route_mode, AudioRouteMode::Both);
        assert!(start_both.remote_audio_enabled);
        assert_eq!(start_both.mute_override, Some(false));

        let start_legacy_mute = resolve_audio_route_mode_decision(
            AudioRouteCommandKind::Start,
            None,
            Some(true),
        );
        assert_eq!(start_legacy_mute.route_mode, AudioRouteMode::RemoteMuteHost);
        assert_eq!(start_legacy_mute.mute_override, Some(true));

        let stop_both = resolve_audio_route_mode_decision(
            AudioRouteCommandKind::Stop,
            Some(AudioRouteMode::Both),
            None,
        );
        assert!(!stop_both.remote_audio_enabled);
        assert_eq!(stop_both.mute_override, None);

        let stop_host_only = resolve_audio_route_mode_decision(
            AudioRouteCommandKind::Stop,
            Some(AudioRouteMode::HostOnly),
            None,
        );
        assert_eq!(stop_host_only.mute_override, Some(false));

        let custom = [AudioRouteModeRule {
            command: AudioRouteCommandKind::Start,
            requested_mode: Some(AudioRouteMode::Both),
            mute_host: None,
            decision: AudioRouteModeDecision {
                route_mode: AudioRouteMode::RemoteMuteHost,
                remote_audio_enabled: true,
                mute_override: Some(true),
            },
        }];
        assert_eq!(
            resolve_audio_route_mode_decision_with_table(
                AudioRouteCommandKind::Start,
                Some(AudioRouteMode::Both),
                None,
                &custom,
            )
            .mute_override,
            Some(true)
        );
        assert!(format!("{:?}", inspect_audio_opus_profile_chips().graph).contains("net.audio.opus_profile"));
        assert!(format!("{:?}", inspect_audio_route_mode_chips().graph).contains("net.audio.route_mode"));
    }
}
