// @chip:circuit-pure
//! Table-driven Opus audio profile policy (`net.audio.opus_profile`).
//!
//! Single PDP for host-to-client WebRTC RTP Opus encoding tiers. Zero
//! handwritten `if` / `match` branches in policy evaluation: callers supply
//! `(NetworkPathClass, game_mode, high_loss)` and `appsdk_table_engine::find_rule`
//! selects the matching declarative row from `AUDIO_OPUS_PROFILE_RULES`.

use crate::scenario::NetworkPathClass;
use appsdk_table_engine as table_engine;
use serde::{Deserialize, Serialize};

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

// @table:decisions object=AudioOpusProfilePolicy module=audio_policy
// Mutually disjoint rules covering every (NetworkPathClass, game_mode, high_loss) tuple.
pub const AUDIO_OPUS_PROFILE_RULES: &[AudioOpusProfileRule] = &[
    // High loss always wins and engages 64 kbps + FEC + DTX.
    AudioOpusProfileRule {
        path: None,
        game_mode: None,
        high_loss: Some(true),
        spec: AUDIO_PROFILE_RELAY_FEC,
    },
    // Relay with low loss still uses 64 kbps + FEC + DTX.
    AudioOpusProfileRule {
        path: Some(NetworkPathClass::Relay),
        game_mode: None,
        high_loss: Some(false),
        spec: AUDIO_PROFILE_RELAY_FEC,
    },
    // LAN with low loss selects 10 ms 128 kbps low-delay Opus.
    AudioOpusProfileRule {
        path: Some(NetworkPathClass::LanDirect),
        game_mode: None,
        high_loss: Some(false),
        spec: AUDIO_PROFILE_LAN_LOW_DELAY,
    },
    // WAN direct with game mode and low loss selects 10 ms 128 kbps low-delay Opus.
    AudioOpusProfileRule {
        path: Some(NetworkPathClass::WanDirect),
        game_mode: Some(true),
        high_loss: Some(false),
        spec: AUDIO_PROFILE_LAN_LOW_DELAY,
    },
    // Default WAN direct path uses 20 ms 96 kbps stereo + In-Band FEC.
    AudioOpusProfileRule {
        path: Some(NetworkPathClass::WanDirect),
        game_mode: Some(false),
        high_loss: Some(false),
        spec: AUDIO_PROFILE_WAN_FEC,
    },
];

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

// @table:decisions object=AudioLossHysteresis module=audio_policy
pub const AUDIO_LOSS_HYSTERESIS_RULES: &[AudioLossHysteresisRule] = &[
    AudioLossHysteresisRule {
        currently_high_loss: false,
        min_fraction_lost_pct: 5,
        max_fraction_lost_pct: 100,
        next_high_loss: true,
    },
    AudioLossHysteresisRule {
        currently_high_loss: false,
        min_fraction_lost_pct: 0,
        max_fraction_lost_pct: 4,
        next_high_loss: false,
    },
    AudioLossHysteresisRule {
        currently_high_loss: true,
        min_fraction_lost_pct: 2,
        max_fraction_lost_pct: 100,
        next_high_loss: true,
    },
    AudioLossHysteresisRule {
        currently_high_loss: true,
        min_fraction_lost_pct: 0,
        max_fraction_lost_pct: 1,
        next_high_loss: false,
    },
];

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
}
