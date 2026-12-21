//! Table-driven ICE candidate classification, Tailscale/LAN priority scheduling,
//! and SDP rewriting (`net.ice.schedule`). Reads configurable delays/priorities from
//! `active_network_policy().profile.ice`.

use crate::config::{active_network_policy, IcePolicyConfig};
use appsdk_chip_compiler::compile_chips;
use appsdk_table_engine as table_engine;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, Inspection, StaticChain};
use std::collections::HashSet;

pub fn is_tailscale_cgnat_ip(ip: &str) -> bool {
    let Ok(addr) = ip.parse::<std::net::Ipv4Addr>() else {
        return false;
    };
    let octets = addr.octets();
    octets[0] == 100 && (64..=127).contains(&octets[1])
}

pub fn parse_private_lan_ipv4(ip: &str) -> Option<[u8; 4]> {
    let addr = ip.parse::<std::net::Ipv4Addr>().ok()?;
    let o = addr.octets();
    let is_lan =
        o[0] == 10 || (o[0] == 172 && (16..=31).contains(&o[1])) || (o[0] == 192 && o[1] == 168);
    is_lan.then_some(o)
}

pub fn extract_host_private_lan_prefix(candidate: &str) -> Option<[u8; 3]> {
    let body = candidate.trim().strip_prefix("a=").unwrap_or(candidate.trim());
    let parts: Vec<&str> = body.split_whitespace().collect();
    if parts.len() < 8 || !parts[0].starts_with("candidate:") {
        return None;
    }
    if parts.get(6) != Some(&"typ") || parts.get(7) != Some(&"host") {
        return None;
    }
    let o = parse_private_lan_ipv4(parts[4])?;
    Some([o[0], o[1], o[2]])
}

pub fn extract_pair_endpoint_ip(side: &str) -> Option<&str> {
    if side.contains(" relay ") {
        return None;
    }
    for token in side.split_whitespace().rev() {
        let clean = token.trim_matches(|c| c == '(' || c == ')' || c == ',');
        if let Some((ip_part, _port)) = clean.rsplit_once(':') {
            if ip_part.parse::<std::net::Ipv4Addr>().is_ok() {
                return Some(ip_part);
            }
        }
    }
    None
}

pub fn is_relay_pair_str(pair_text: &str) -> bool {
    pair_text.contains(" relay ")
}

pub fn is_lan_direct_pair_str(pair_text: &str) -> bool {
    let Some((left, right)) = pair_text.split_once("<->") else {
        return false;
    };
    let (Some(lip), Some(rip)) = (extract_pair_endpoint_ip(left), extract_pair_endpoint_ip(right))
    else {
        return false;
    };
    parse_private_lan_ipv4(lip).is_some() && parse_private_lan_ipv4(rip).is_some()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IceCandidateKind {
    SameSubnetLanHost,
    OtherLanHost,
    PublicPeerReflexive,
    TailscaleHost,
    Relay,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IceTypClass {
    Relay,
    Reflexive,
    Host,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IceAddrClass {
    SameSubnetLan,
    OtherLan,
    TailscaleCgnat,
    Other,
}

#[derive(Debug, Clone, Copy)]
pub struct IceTypRule {
    pub typ: &'static str,
    pub class: IceTypClass,
}

// lower-cased SDP `typ` token -> typ class (unlisted tokens are `Other`)
// @table:decisions object=NetworkIcePolicy module=zterm_network
pub const ICE_TYP_CLASS_RULES: &[IceTypRule] = &[
    IceTypRule {
        typ: "relay",
        class: IceTypClass::Relay,
    },
    IceTypRule {
        typ: "srflx",
        class: IceTypClass::Reflexive,
    },
    IceTypRule {
        typ: "prflx",
        class: IceTypClass::Reflexive,
    },
    IceTypRule {
        typ: "host",
        class: IceTypClass::Host,
    },
];

#[derive(Debug, Clone, Copy)]
pub struct IceCandidateKindRule {
    pub typ: IceTypClass,
    pub addr: Option<IceAddrClass>,
    pub kind: IceCandidateKind,
}

// (typ_class, addr_class) -> candidate kind
// @table:decisions object=NetworkIcePolicy module=zterm_network
pub const ICE_CANDIDATE_KIND_RULES: &[IceCandidateKindRule] = &[
    IceCandidateKindRule {
        typ: IceTypClass::Relay,
        addr: None,
        kind: IceCandidateKind::Relay,
    },
    IceCandidateKindRule {
        typ: IceTypClass::Reflexive,
        addr: None,
        kind: IceCandidateKind::PublicPeerReflexive,
    },
    IceCandidateKindRule {
        typ: IceTypClass::Host,
        addr: Some(IceAddrClass::SameSubnetLan),
        kind: IceCandidateKind::SameSubnetLanHost,
    },
    IceCandidateKindRule {
        typ: IceTypClass::Host,
        addr: Some(IceAddrClass::OtherLan),
        kind: IceCandidateKind::OtherLanHost,
    },
    IceCandidateKindRule {
        typ: IceTypClass::Host,
        addr: Some(IceAddrClass::TailscaleCgnat),
        kind: IceCandidateKind::TailscaleHost,
    },
    IceCandidateKindRule {
        typ: IceTypClass::Host,
        addr: Some(IceAddrClass::Other),
        kind: IceCandidateKind::Other,
    },
    IceCandidateKindRule {
        typ: IceTypClass::Other,
        addr: None,
        kind: IceCandidateKind::Other,
    },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IceScheduleSlot {
    SameSubnetLan,
    OtherLanWithLocalLan,
    OtherLanNoLocalLan,
    PublicP2p,
    TailscaleImmediate,
    RelayImmediate,
    RelayStaggered,
    Unchanged,
}

#[derive(Debug, Clone, Copy)]
pub struct IceCandidateScheduleRule {
    pub kind: IceCandidateKind,
    pub relay_only: Option<bool>,
    pub has_local_lan: Option<bool>,
    pub slot: IceScheduleSlot,
}

// (kind, relay_only, has_local_lan) -> schedule slot resolved against locked IcePolicyConfig
// @table:decisions object=NetworkIcePolicy module=zterm_network
pub const ICE_CANDIDATE_SCHEDULE_RULES: &[IceCandidateScheduleRule] = &[
    IceCandidateScheduleRule {
        kind: IceCandidateKind::SameSubnetLanHost,
        relay_only: None,
        has_local_lan: None,
        slot: IceScheduleSlot::SameSubnetLan,
    },
    IceCandidateScheduleRule {
        kind: IceCandidateKind::OtherLanHost,
        relay_only: None,
        has_local_lan: Some(true),
        slot: IceScheduleSlot::OtherLanWithLocalLan,
    },
    IceCandidateScheduleRule {
        kind: IceCandidateKind::OtherLanHost,
        relay_only: None,
        has_local_lan: Some(false),
        slot: IceScheduleSlot::OtherLanNoLocalLan,
    },
    IceCandidateScheduleRule {
        kind: IceCandidateKind::PublicPeerReflexive,
        relay_only: None,
        has_local_lan: None,
        slot: IceScheduleSlot::PublicP2p,
    },
    IceCandidateScheduleRule {
        kind: IceCandidateKind::TailscaleHost,
        relay_only: None,
        has_local_lan: None,
        slot: IceScheduleSlot::TailscaleImmediate,
    },
    IceCandidateScheduleRule {
        kind: IceCandidateKind::Relay,
        relay_only: Some(true),
        has_local_lan: None,
        slot: IceScheduleSlot::RelayImmediate,
    },
    IceCandidateScheduleRule {
        kind: IceCandidateKind::Relay,
        relay_only: Some(false),
        has_local_lan: None,
        slot: IceScheduleSlot::RelayStaggered,
    },
    IceCandidateScheduleRule {
        kind: IceCandidateKind::Other,
        relay_only: None,
        has_local_lan: None,
        slot: IceScheduleSlot::Unchanged,
    },
];

#[derive(Debug, Clone, Copy)]
pub struct IceScheduleColdPolicy {
    pub typ_rules: &'static [IceTypRule],
    pub kind_rules: &'static [IceCandidateKindRule],
    pub schedule_rules: &'static [IceCandidateScheduleRule],
    pub config: IcePolicyConfig,
}

pub fn default_ice_schedule_cold_policy() -> IceScheduleColdPolicy {
    IceScheduleColdPolicy {
        typ_rules: ICE_TYP_CLASS_RULES,
        kind_rules: ICE_CANDIDATE_KIND_RULES,
        schedule_rules: ICE_CANDIDATE_SCHEDULE_RULES,
        config: active_network_policy().profile.ice,
    }
}

#[derive(Debug, Clone, Copy)]
pub struct IceCandidateHotInput<'a> {
    pub typ: &'a str,
    pub ip: &'a str,
    pub local_lan_prefixes: &'a HashSet<[u8; 3]>,
    pub relay_only: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct ClassifiedIceCandidate {
    pub kind: IceCandidateKind,
    pub relay_only: bool,
    pub has_local_lan: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IceCandidatePlan {
    pub override_priority: Option<u64>,
    pub delay_ms: u64,
}

fn classify_ice_addr(ip: &str, local_lan_prefixes: &HashSet<[u8; 3]>) -> IceAddrClass {
    match parse_private_lan_ipv4(ip) {
        Some(o) if local_lan_prefixes.contains(&[o[0], o[1], o[2]]) => IceAddrClass::SameSubnetLan,
        Some(_) => IceAddrClass::OtherLan,
        None if is_tailscale_cgnat_ip(ip) => IceAddrClass::TailscaleCgnat,
        None => IceAddrClass::Other,
    }
}

fn chip_classify_ice_candidate(
    cold: &IceScheduleColdPolicy,
    hot: IceCandidateHotInput<'_>,
) -> Result<ClassifiedIceCandidate, String> {
    let typ = table_engine::find_rule(cold.typ_rules, |r| hot.typ.eq_ignore_ascii_case(r.typ))
        .map_err(str::to_string)?
        .map_or(IceTypClass::Other, |r| r.class);
    let addr = classify_ice_addr(hot.ip, hot.local_lan_prefixes);
    let kind = table_engine::find_rule(cold.kind_rules, |r| {
        r.typ == typ && r.addr.is_none_or(|v| v == addr)
    })
    .map_err(str::to_string)?
    .ok_or_else(|| "ICE_CANDIDATE_KIND_NO_MATCH".to_string())?
    .kind;
    Ok(ClassifiedIceCandidate {
        kind,
        relay_only: hot.relay_only,
        has_local_lan: !hot.local_lan_prefixes.is_empty(),
    })
}

fn chip_schedule_ice_candidate(
    cold: &IceScheduleColdPolicy,
    c: ClassifiedIceCandidate,
) -> Result<IceCandidatePlan, String> {
    let row = table_engine::find_rule(cold.schedule_rules, |r| {
        r.kind == c.kind
            && r.relay_only.is_none_or(|v| v == c.relay_only)
            && r.has_local_lan.is_none_or(|v| v == c.has_local_lan)
    })
    .map_err(str::to_string)?
    .ok_or_else(|| "ICE_CANDIDATE_SCHEDULE_NO_MATCH".to_string())?;
    let cfg = cold.config;
    let plan = match row.slot {
        IceScheduleSlot::SameSubnetLan => IceCandidatePlan {
            override_priority: Some(cfg.same_subnet_lan_priority),
            delay_ms: 0,
        },
        IceScheduleSlot::OtherLanWithLocalLan => IceCandidatePlan {
            override_priority: Some(cfg.other_lan_priority),
            delay_ms: cfg.other_lan_delay_ms,
        },
        IceScheduleSlot::OtherLanNoLocalLan => IceCandidatePlan {
            override_priority: None,
            delay_ms: 0,
        },
        IceScheduleSlot::PublicP2p => IceCandidatePlan {
            override_priority: Some(cfg.public_p2p_priority),
            delay_ms: cfg.public_p2p_delay_ms,
        },
        IceScheduleSlot::TailscaleImmediate => IceCandidatePlan {
            override_priority: Some(cfg.tailscale_host_priority),
            delay_ms: cfg.tailscale_delay_ms,
        },
        IceScheduleSlot::RelayImmediate => IceCandidatePlan {
            override_priority: None,
            delay_ms: 0,
        },
        IceScheduleSlot::RelayStaggered => IceCandidatePlan {
            override_priority: None,
            delay_ms: cfg.relay_delay_ms,
        },
        IceScheduleSlot::Unchanged => IceCandidatePlan {
            override_priority: None,
            delay_ms: 0,
        },
    };
    Ok(plan)
}

#[compile_chips(typed)]
pub fn ice_candidate_schedule_chips<'a>(
) -> impl CompositeChip<IceScheduleColdPolicy, IceCandidateHotInput<'a>, IceCandidatePlan> {
    const { assert!(std::mem::size_of::<IceCandidateHotInput<'static>>() <= 128) };
    const { assert!(std::mem::size_of::<ClassifiedIceCandidate>() <= 128) };
    const { assert!(std::mem::size_of::<IceCandidatePlan>() <= 128) };
    StaticChain::bind_chips(
        "net.ice.schedule",
        "ice_candidate",
        "ice_candidate_plan",
        [
            Chip::new(
                "classify_ice_candidate",
                "ice_candidate",
                "ice_candidate_kind",
                Effect::Pure,
                chip_classify_ice_candidate,
            ),
            Chip::new(
                "schedule_ice_candidate",
                "ice_candidate_kind",
                "ice_candidate_plan",
                Effect::Pure,
                chip_schedule_ice_candidate,
            ),
        ],
    )
}

pub fn inspect_ice_chips() -> Inspection {
    ice_candidate_schedule_chips::<'static>().inspect()
}

pub fn summarize_ice_candidate_for_log(candidate: &str) -> (String, String) {
    let body = candidate.trim().strip_prefix("a=").unwrap_or(candidate.trim());
    let parts: Vec<&str> = body.split_whitespace().collect();
    let ip = parts.get(4).copied().unwrap_or("unknown").to_string();
    let typ = parts
        .iter()
        .position(|p| *p == "typ")
        .and_then(|idx| parts.get(idx + 1))
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_else(|| "unknown".to_string());
    (typ, ip)
}

pub fn prioritize_and_classify_ice_candidate(
    candidate: &str,
    local_lan_prefixes: &HashSet<[u8; 3]>,
    relay_only: bool,
) -> (String, u64) {
    let cold = default_ice_schedule_cold_policy();
    prioritize_ice_candidate_with_policy(&cold, candidate, local_lan_prefixes, relay_only)
}

pub fn prioritize_ice_candidate_with_policy(
    cold: &IceScheduleColdPolicy,
    candidate: &str,
    local_lan_prefixes: &HashSet<[u8; 3]>,
    relay_only: bool,
) -> (String, u64) {
    let trimmed = candidate.trim();
    let has_attr_prefix = trimmed.starts_with("a=");
    let body = trimmed.strip_prefix("a=").unwrap_or(trimmed);
    let mut parts: Vec<&str> = body.split_whitespace().collect();
    if parts.len() < 8 || !parts[0].starts_with("candidate:") {
        return (candidate.to_string(), 0);
    }
    let typ = parts
        .iter()
        .position(|p| *p == "typ")
        .and_then(|idx| parts.get(idx + 1))
        .copied()
        .unwrap_or("");
    let hot = IceCandidateHotInput {
        typ,
        ip: parts[4],
        local_lan_prefixes,
        relay_only,
    };
    let Ok(plan) = ice_candidate_schedule_chips().run(cold, hot) else {
        return (candidate.to_string(), 0);
    };
    let priority_text;
    if let Some(new_prio) = plan.override_priority {
        priority_text = new_prio.to_string();
        parts[3] = &priority_text;
    }
    let rewritten = if has_attr_prefix {
        format!("a={}", parts.join(" "))
    } else {
        parts.join(" ")
    };
    (rewritten, plan.delay_ms)
}

pub fn split_and_prioritize_sdp_candidates(
    sdp: &str,
    local_lan_prefixes: &HashSet<[u8; 3]>,
    relay_only: bool,
) -> (String, Vec<(String, Option<String>, u64)>) {
    let mut out = String::with_capacity(sdp.len());
    let mut deferred = Vec::new();
    let mut current_mid: Option<String> = None;
    for line in sdp.split_inclusive('\n') {
        let stripped = line.trim_end_matches(&['\r', '\n'][..]);
        if let Some(mid) = stripped.strip_prefix("a=mid:") {
            current_mid = Some(mid.trim().to_string());
        }
        if stripped.starts_with("a=candidate:") {
            if !allow_ipv6_ice() && is_ipv6_ice_candidate(stripped) {
                continue;
            }
            let ending = &line[stripped.len()..];
            let (rewritten, delay_ms) =
                prioritize_and_classify_ice_candidate(stripped, local_lan_prefixes, relay_only);
            if delay_ms > 0 {
                let raw_cand = rewritten.strip_prefix("a=").unwrap_or(&rewritten).to_string();
                deferred.push((raw_cand, current_mid.clone(), delay_ms));
            } else {
                out.push_str(&rewritten);
                out.push_str(ending);
            }
        } else {
            out.push_str(line);
        }
    }
    (out, deferred)
}

pub fn allow_ipv6_ice() -> bool {
    std::env::var("ZTERM_WEBRTC_ALLOW_IPV6").ok().as_deref() == Some("1")
}

pub fn is_ipv6_ice_candidate(candidate: &str) -> bool {
    let mut parts = candidate.split_whitespace();
    let _foundation = parts.next();
    let _component = parts.next();
    let _proto = parts.next();
    let _priority = parts.next();
    if let Some(ip) = parts.next() {
        return ip.contains(':');
    }
    false
}
