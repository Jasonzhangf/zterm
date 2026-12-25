//! Pure encoder admission/tier/lane/priority/client-class policy tables.

use crate::encoder_pool::{
    EncoderKey, EncoderNetworkClass, EncoderQualityLane, EncodingTier, SharedEncoderLeaderMode,
    SubscriberClientClass,
};

#[derive(Clone, Copy)]
pub(crate) struct EncoderRule<F, O> {
    pub(crate) state: bool,
    pub(crate) fact: F,
    pub(crate) op: O,
}
pub(crate) type AdmissionRule = EncoderRule<bool, bool>;
// (key already active, capacity available) -> admit
// @table:decisions object=EncoderAdmission module=encoder_pool
pub(crate) const ADMISSION: &[AdmissionRule] = &[
    AdmissionRule { state: true, fact: true, op: true },
    AdmissionRule { state: true, fact: false, op: true },
    AdmissionRule { state: false, fact: true, op: true },
    AdmissionRule { state: false, fact: false, op: false },
];

pub(crate) fn can_admit_encoder(
    rules: &[AdmissionRule],
    active_keys: &[EncoderKey],
    requested: EncoderKey,
    max_encoders: usize,
) -> Result<bool, &'static str> {
    let facts = (active_keys.contains(&requested), active_keys.len() < max_encoders.max(1));
    appsdk_table_engine::decide(
        rules,
        appsdk_table_engine::Mode::Unique,
        |row| (row.state, row.fact) == facts,
        |row| Ok(row.op),
    ).map(|plan| plan[0])
}

pub(crate) type TierRule = EncoderRule<std::ops::RangeInclusive<u32>, EncodingTier>;
// (relay only, requested bits per second) -> encoder tier
// @table:decisions object=EncodingTier module=encoder_pool
pub(crate) const TIERS: &[TierRule] = &[
    TierRule { state: true, fact: 0..=u32::MAX, op: EncodingTier::Low },
    TierRule { state: false, fact: 0..=3_000_000, op: EncodingTier::Low },
    TierRule { state: false, fact: 3_000_001..=8_000_000, op: EncodingTier::Mid },
    TierRule { state: false, fact: 8_000_001..=u32::MAX, op: EncodingTier::High },
];

pub(crate) fn classify_encoding_tier(bitrate_bps: u32, relay_only: bool) -> EncodingTier {
    classify_with(TIERS, bitrate_bps, relay_only).expect("one tier per route and bitrate")
}

pub(crate) fn classify_with(rules: &[TierRule], bitrate_bps: u32, relay_only: bool) -> Result<EncodingTier, &'static str> {
    appsdk_table_engine::decide(
        rules,
        appsdk_table_engine::Mode::Unique,
        |row| row.state == relay_only && row.fact.contains(&bitrate_bps),
        |row| Ok(row.op),
    ).map(|plan| plan[0])
}

#[derive(Clone)]
pub(crate) struct QualityLaneRule {
    relay_only: Option<bool>,
    is_smooth: Option<bool>,
    bitrate_range: Option<std::ops::RangeInclusive<u32>>,
    lane: EncoderQualityLane,
}

// @table:decisions id=encoder_pool.encoder_quality_lane_rules object=HardwareEncoder module=encoder_pool
pub(crate) const ENCODER_QUALITY_LANE_RULES: &[QualityLaneRule] = &[
    QualityLaneRule {
        relay_only: Some(true),
        is_smooth: None,
        bitrate_range: None,
        lane: EncoderQualityLane::Smooth,
    },
    QualityLaneRule {
        relay_only: Some(false),
        is_smooth: Some(true),
        bitrate_range: None,
        lane: EncoderQualityLane::Smooth,
    },
    QualityLaneRule {
        relay_only: Some(false),
        is_smooth: Some(false),
        bitrate_range: Some(18_000_000..=u32::MAX),
        lane: EncoderQualityLane::Sharp,
    },
    QualityLaneRule {
        relay_only: Some(false),
        is_smooth: Some(false),
        bitrate_range: Some(0..=17_999_999),
        lane: EncoderQualityLane::Balanced,
    },
];

pub(crate) fn classify_encoder_quality_lane(
    relay_only: bool,
    is_smooth: bool,
    bitrate_bps: u32,
) -> EncoderQualityLane {
    appsdk_table_engine::find_rule(ENCODER_QUALITY_LANE_RULES, |row| {
        row.relay_only.is_none_or(|v| v == relay_only)
            && row.is_smooth.is_none_or(|v| v == is_smooth)
            && row
                .bitrate_range
                .as_ref()
                .is_none_or(|range| range.contains(&bitrate_bps))
    })
    .expect("unique quality lane rules")
    .expect("complete quality lane rules")
    .lane
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct SharedEncoderLeaderRule {
    has_active_user_leader: Option<bool>,
    primary_network: Option<EncoderNetworkClass>,
    has_explicit_primary: Option<bool>,
    mode: SharedEncoderLeaderMode,
}

// (has_active_user_leader, has_explicit_primary, primary_network) -> shared encoder leader mode
// User's explicit quality selection always wins ("用户的操作为主").
// @table:decisions id=encoder_pool.shared_encoder_priority_leader_rules object=HardwareEncoder module=encoder_pool
pub(crate) const SHARED_ENCODER_PRIORITY_LEADER_RULES: &[SharedEncoderLeaderRule] = &[
    SharedEncoderLeaderRule { has_active_user_leader: Some(true), has_explicit_primary: None, primary_network: None, mode: SharedEncoderLeaderMode::UserQualityLeader },
    SharedEncoderLeaderRule { has_active_user_leader: Some(false), has_explicit_primary: Some(true), primary_network: Some(EncoderNetworkClass::Wan), mode: SharedEncoderLeaderMode::WanPrimary },
    SharedEncoderLeaderRule { has_active_user_leader: Some(false), has_explicit_primary: Some(true), primary_network: Some(EncoderNetworkClass::Lan), mode: SharedEncoderLeaderMode::LanPrimary },
    SharedEncoderLeaderRule { has_active_user_leader: Some(false), has_explicit_primary: Some(false), primary_network: None, mode: SharedEncoderLeaderMode::DefaultCohort },
];

pub(crate) fn resolve_shared_encoder_leader_mode(
    has_active_user_leader: bool,
    primary_network: Option<EncoderNetworkClass>,
) -> SharedEncoderLeaderMode {
    let has_explicit_primary = primary_network.is_some();
    appsdk_table_engine::decide(
        SHARED_ENCODER_PRIORITY_LEADER_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.has_active_user_leader.is_none_or(|v| v == has_active_user_leader)
                && row.has_explicit_primary.is_none_or(|v| v == has_explicit_primary)
                && row.primary_network.is_none_or(|v| Some(v) == primary_network)
        },
        |row| Ok(row.mode),
    )
    .expect("complete disjoint SHARED_ENCODER_PRIORITY_LEADER_RULES")[0]
}

// (has_active_lan, has_active_wan) -> retain_explicit_primary
// Explicit per-encoder LAN/WAN preference stays active while ANY subscriber remains on that EncoderKey.
// @table:decisions id=encoder_pool.encoder_priority_lifecycle_rules object=HardwareEncoder module=encoder_pool
pub(crate) const ENCODER_PRIORITY_LIFECYCLE_RULES: &[(bool, bool, bool)] = &[
    (true, true, true),
    (true, false, true),
    (false, true, true),
    (false, false, false),
];

pub(crate) fn should_retain_encoder_priority(has_active_lan: bool, has_active_wan: bool) -> bool {
    appsdk_table_engine::find_rule(ENCODER_PRIORITY_LIFECYCLE_RULES, |r| {
        r.0 == has_active_lan && r.1 == has_active_wan
    })
    .ok()
    .flatten()
    .is_some_and(|r| r.2)
}

#[derive(Clone, Copy)]
pub(crate) struct SubscriberClientClassRule {
    prefix: Option<&'static str>,
    preserve_geometry: Option<bool>,
    class: SubscriberClientClass,
}

// @table:decisions id=encoder_pool.subscriber_client_class_rules object=HardwareEncoder module=encoder_pool
pub(crate) const SUBSCRIBER_CLIENT_CLASS_RULES: &[SubscriberClientClassRule] = &[
    SubscriberClientClassRule { prefix: Some("mac-"), preserve_geometry: None, class: SubscriberClientClass::Desktop },
    SubscriberClientClassRule { prefix: Some("win-"), preserve_geometry: None, class: SubscriberClientClass::Desktop },
    SubscriberClientClassRule { prefix: Some("desktop-"), preserve_geometry: None, class: SubscriberClientClass::Desktop },
    SubscriberClientClassRule { prefix: Some("android-"), preserve_geometry: None, class: SubscriberClientClass::Mobile },
    SubscriberClientClassRule { prefix: Some("ios-"), preserve_geometry: None, class: SubscriberClientClass::Mobile },
    SubscriberClientClassRule { prefix: Some("mobile-"), preserve_geometry: None, class: SubscriberClientClass::Mobile },
    SubscriberClientClassRule { prefix: Some("phone-"), preserve_geometry: None, class: SubscriberClientClass::Mobile },
    SubscriberClientClassRule { prefix: Some("harmony-"), preserve_geometry: None, class: SubscriberClientClass::Mobile },
    SubscriberClientClassRule { prefix: None, preserve_geometry: Some(true), class: SubscriberClientClass::Desktop },
    SubscriberClientClassRule { prefix: None, preserve_geometry: Some(false), class: SubscriberClientClass::Mobile },
];

pub(crate) fn classify_subscriber_client_class(
    client_instance_id: Option<&str>,
    geometry_policy: Option<&str>,
) -> SubscriberClientClass {
    let cid = client_instance_id
        .map(str::trim)
        .unwrap_or("")
        .to_ascii_lowercase();
    let preserve_geo = geometry_policy
        .map(str::trim)
        .is_some_and(|p| p.eq_ignore_ascii_case("preserve"));
    let prefix_rule = appsdk_table_engine::find_rule(SUBSCRIBER_CLIENT_CLASS_RULES, |r| {
        r.prefix.is_some_and(|prefix| cid.starts_with(prefix))
    })
    .ok()
    .flatten();
    let geometry_rule = appsdk_table_engine::find_rule(SUBSCRIBER_CLIENT_CLASS_RULES, |r| {
        r.prefix.is_none() && r.preserve_geometry == Some(preserve_geo)
    })
    .ok()
    .flatten();
    prefix_rule
        .or(geometry_rule)
        .map(|r| r.class)
        .unwrap_or(SubscriberClientClass::Mobile)
}

// (relay_only, is_smooth_lane, uplink_over_budget) -> network_constrained
// @table:decisions id=encoder_pool.stream_network_constrained_rules object=HardwareEncoder module=encoder_pool
pub(crate) const STREAM_NETWORK_CONSTRAINED_RULES: &[(bool, bool, bool, bool)] = &[
    (false, false, false, false),
    (false, false, true, true),
    (false, true, false, true),
    (false, true, true, true),
    (true, false, false, true),
    (true, false, true, true),
    (true, true, false, true),
    (true, true, true, true),
];

pub(crate) fn is_stream_network_constrained(
    relay_only: bool,
    is_smooth_lane: bool,
    uplink_over_budget: bool,
) -> Result<bool, &'static str> {
    appsdk_table_engine::decide(
        STREAM_NETWORK_CONSTRAINED_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| (row.0, row.1, row.2) == (relay_only, is_smooth_lane, uplink_over_budget),
        |row| Ok(row.3),
    )
    .map(|plan| plan[0])
}
