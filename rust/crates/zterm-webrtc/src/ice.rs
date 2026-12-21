//! ICE candidate classification, Tailscale/LAN priority scheduling and SDP rewriting.
//!
//! `webrtc.ice.candidate_schedule` (`#[compile_chips(typed)]`): classify `(typ, address)` via
//! `ICE_TYP_CLASS_RULES` + `ICE_CANDIDATE_KIND_RULES`, then schedule priority override and
//! stagger delay via `ICE_CANDIDATE_SCHEDULE_RULES`. Only SDP token splitting/rewriting stays here.
use appsdk_chip_compiler::compile_chips;
use appsdk_table_engine as table_engine;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, Inspection, StaticChain};
use std::collections::HashSet;

pub(crate) fn is_tailscale_cgnat_ip(ip: &str) -> bool {
    let Ok(addr) = ip.parse::<std::net::Ipv4Addr>() else {
        return false;
    };
    let octets = addr.octets();
    octets[0] == 100 && (64..=127).contains(&octets[1])
}

pub(crate) fn parse_private_lan_ipv4(ip: &str) -> Option<[u8; 4]> {
    let addr = ip.parse::<std::net::Ipv4Addr>().ok()?;
    let o = addr.octets();
    let is_lan = o[0] == 10 || (o[0] == 172 && (16..=31).contains(&o[1])) || (o[0] == 192 && o[1] == 168);
    is_lan.then_some(o)
}

pub(crate) fn extract_host_private_lan_prefix(candidate: &str) -> Option<[u8; 3]> {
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

pub(crate) fn extract_pair_endpoint_ip(side: &str) -> Option<&str> {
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

pub(crate) fn is_relay_pair_str(pair_text: &str) -> bool {
    pair_text.contains(" relay ")
}

pub(crate) fn is_lan_direct_pair_str(pair_text: &str) -> bool {
    let Some((left, right)) = pair_text.split_once("<->") else {
        return false;
    };
    let (Some(lip), Some(rip)) = (extract_pair_endpoint_ip(left), extract_pair_endpoint_ip(right)) else {
        return false;
    };
    parse_private_lan_ipv4(lip).is_some() && parse_private_lan_ipv4(rip).is_some()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum IceCandidateKind {
    SameSubnetLanHost,
    OtherLanHost,
    PublicPeerReflexive,
    TailscaleHost,
    Relay,
    Other,
}

/// Candidate `typ` folded to a closed class (string parsing stays in the classifier chip).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum IceTypClass {
    Relay,
    Reflexive,
    Host,
    Other,
}

/// Candidate address folded to a closed class.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum IceAddrClass {
    SameSubnetLan,
    OtherLan,
    TailscaleCgnat,
    Other,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct IceTypRule {
    pub(crate) typ: &'static str,
    pub(crate) class: IceTypClass,
}

// lower-cased SDP `typ` token -> typ class (unlisted tokens are `Other`)
// @table:decisions object=VideoQos module=zterm_webrtc
pub(crate) const ICE_TYP_CLASS_RULES: &[IceTypRule] = &[
    IceTypRule { typ: "relay", class: IceTypClass::Relay },
    IceTypRule { typ: "srflx", class: IceTypClass::Reflexive },
    IceTypRule { typ: "prflx", class: IceTypClass::Reflexive },
    IceTypRule { typ: "host", class: IceTypClass::Host },
];

#[derive(Debug, Clone, Copy)]
pub(crate) struct IceCandidateKindRule {
    pub(crate) typ: IceTypClass,
    pub(crate) addr: Option<IceAddrClass>,
    pub(crate) kind: IceCandidateKind,
}

// (typ_class, addr_class) -> candidate kind
// @table:decisions object=VideoQos module=zterm_webrtc
pub(crate) const ICE_CANDIDATE_KIND_RULES: &[IceCandidateKindRule] = &[
    IceCandidateKindRule { typ: IceTypClass::Relay, addr: None, kind: IceCandidateKind::Relay },
    IceCandidateKindRule { typ: IceTypClass::Reflexive, addr: None, kind: IceCandidateKind::PublicPeerReflexive },
    IceCandidateKindRule { typ: IceTypClass::Host, addr: Some(IceAddrClass::SameSubnetLan), kind: IceCandidateKind::SameSubnetLanHost },
    IceCandidateKindRule { typ: IceTypClass::Host, addr: Some(IceAddrClass::OtherLan), kind: IceCandidateKind::OtherLanHost },
    IceCandidateKindRule { typ: IceTypClass::Host, addr: Some(IceAddrClass::TailscaleCgnat), kind: IceCandidateKind::TailscaleHost },
    IceCandidateKindRule { typ: IceTypClass::Host, addr: Some(IceAddrClass::Other), kind: IceCandidateKind::Other },
    IceCandidateKindRule { typ: IceTypClass::Other, addr: None, kind: IceCandidateKind::Other },
];

#[derive(Debug, Clone, Copy)]
pub(crate) struct IceCandidateScheduleRule {
    pub(crate) kind: IceCandidateKind,
    pub(crate) relay_only: Option<bool>,
    pub(crate) has_local_lan: Option<bool>,
    pub(crate) override_priority: Option<u64>,
    pub(crate) delay_ms: u64,
}

pub(crate) const SAME_SUBNET_LAN_PRIORITY: u64 = 2_130_706_431;
pub(crate) const OTHER_LAN_PRIORITY: u64 = 2_050_000_000;
pub(crate) const PUBLIC_P2P_PRIORITY: u64 = 1_960_000_000;
pub(crate) const TAILSCALE_HOST_PRIORITY: u64 = 1_850_000_000;

// (kind, relay_only, has_local_lan) -> ICE priority override and stagger delay (ms)
// @table:decisions object=VideoQos module=zterm_webrtc
pub(crate) const ICE_CANDIDATE_SCHEDULE_RULES: &[IceCandidateScheduleRule] = &[
    IceCandidateScheduleRule {
        kind: IceCandidateKind::SameSubnetLanHost,
        relay_only: None,
        has_local_lan: None,
        override_priority: Some(SAME_SUBNET_LAN_PRIORITY),
        delay_ms: 0,
    },
    IceCandidateScheduleRule {
        kind: IceCandidateKind::OtherLanHost,
        relay_only: None,
        has_local_lan: Some(true),
        override_priority: Some(OTHER_LAN_PRIORITY),
        delay_ms: 50,
    },
    IceCandidateScheduleRule {
        kind: IceCandidateKind::OtherLanHost,
        relay_only: None,
        has_local_lan: Some(false),
        override_priority: None,
        delay_ms: 0,
    },
    IceCandidateScheduleRule {
        kind: IceCandidateKind::PublicPeerReflexive,
        relay_only: Some(true),
        has_local_lan: None,
        override_priority: Some(PUBLIC_P2P_PRIORITY),
        delay_ms: 0,
    },
    IceCandidateScheduleRule {
        kind: IceCandidateKind::PublicPeerReflexive,
        relay_only: Some(false),
        has_local_lan: None,
        override_priority: Some(PUBLIC_P2P_PRIORITY),
        delay_ms: 0,
    },
    IceCandidateScheduleRule {
        kind: IceCandidateKind::TailscaleHost,
        relay_only: None,
        has_local_lan: None,
        override_priority: Some(TAILSCALE_HOST_PRIORITY),
        delay_ms: 800,
    },
    IceCandidateScheduleRule {
        kind: IceCandidateKind::Relay,
        relay_only: Some(true),
        has_local_lan: None,
        override_priority: None,
        delay_ms: 0,
    },
    IceCandidateScheduleRule {
        kind: IceCandidateKind::Relay,
        relay_only: Some(false),
        has_local_lan: None,
        override_priority: None,
        delay_ms: 1400,
    },
    IceCandidateScheduleRule {
        kind: IceCandidateKind::Other,
        relay_only: None,
        has_local_lan: None,
        override_priority: None,
        delay_ms: 0,
    },
];

#[derive(Debug, Clone, Copy)]
pub(crate) struct IceScheduleColdPolicy {
    pub(crate) typ_rules: &'static [IceTypRule],
    pub(crate) kind_rules: &'static [IceCandidateKindRule],
    pub(crate) schedule_rules: &'static [IceCandidateScheduleRule],
}

pub(crate) const DEFAULT_ICE_SCHEDULE_COLD_POLICY: IceScheduleColdPolicy = IceScheduleColdPolicy {
    typ_rules: ICE_TYP_CLASS_RULES,
    kind_rules: ICE_CANDIDATE_KIND_RULES,
    schedule_rules: ICE_CANDIDATE_SCHEDULE_RULES,
};

/// Hot port borrows the already-split SDP tokens and the session's local LAN prefixes (zero-copy).
#[derive(Debug, Clone, Copy)]
pub(crate) struct IceCandidateHotInput<'a> {
    pub(crate) typ: &'a str,
    pub(crate) ip: &'a str,
    pub(crate) local_lan_prefixes: &'a HashSet<[u8; 3]>,
    pub(crate) relay_only: bool,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct ClassifiedIceCandidate {
    pub(crate) kind: IceCandidateKind,
    pub(crate) relay_only: bool,
    pub(crate) has_local_lan: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct IceCandidatePlan {
    pub(crate) override_priority: Option<u64>,
    pub(crate) delay_ms: u64,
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
    let kind = table_engine::find_rule(cold.kind_rules, |r| r.typ == typ && r.addr.is_none_or(|v| v == addr))
        .map_err(str::to_string)?
        .ok_or_else(|| "ICE_CANDIDATE_KIND_NO_MATCH".to_string())?
        .kind;
    Ok(ClassifiedIceCandidate { kind, relay_only: hot.relay_only, has_local_lan: !hot.local_lan_prefixes.is_empty() })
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
    Ok(IceCandidatePlan { override_priority: row.override_priority, delay_ms: row.delay_ms })
}

#[compile_chips(typed)]
pub(crate) fn ice_candidate_schedule_chips<'a>(
) -> impl CompositeChip<IceScheduleColdPolicy, IceCandidateHotInput<'a>, IceCandidatePlan> {
    const { assert!(std::mem::size_of::<IceCandidateHotInput<'static>>() <= 128) };
    const { assert!(std::mem::size_of::<ClassifiedIceCandidate>() <= 128) };
    const { assert!(std::mem::size_of::<IceCandidatePlan>() <= 128) };
    StaticChain::bind_chips(
        "webrtc.ice.candidate_schedule",
        "ice_candidate",
        "ice_candidate_plan",
        [
            Chip::new("classify_ice_candidate", "ice_candidate", "ice_candidate_kind", Effect::Pure, chip_classify_ice_candidate),
            Chip::new("schedule_ice_candidate", "ice_candidate_kind", "ice_candidate_plan", Effect::Pure, chip_schedule_ice_candidate),
        ],
    )
}

pub(crate) fn inspect_ice_chips() -> Inspection {
    ice_candidate_schedule_chips::<'static>().inspect()
}

pub(crate) fn summarize_ice_candidate_for_log(candidate: &str) -> (String, String) {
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

/// Declarative ICE priority + staggered-release scheduling (`ICE_CANDIDATE_SCHEDULE_RULES`):
/// 1. Same-/24 private LAN `typ host` (`2_130_706_431`, 0ms)
/// 2. Other RFC1918 private LAN `typ host` (`2_050_000_000`, 50ms when host has local LAN)
/// 3. Direct public UDP `srflx` / `prflx` (`1_960_000_000`, 0ms immediate)
/// 4. Tailscale CGNAT `100.64.0.0/10` `typ host` (`1_850_000_000`, 800ms delay so public P2P wins over DERP)
/// 5. `relay` (1400ms unless `relay_only`, giving direct P2P & Tailscale a head start)
pub(crate) fn prioritize_and_classify_ice_candidate(
    candidate: &str,
    local_lan_prefixes: &HashSet<[u8; 3]>,
    relay_only: bool,
) -> (String, u64) {
    prioritize_ice_candidate_with_policy(&DEFAULT_ICE_SCHEDULE_COLD_POLICY, candidate, local_lan_prefixes, relay_only)
}

fn prioritize_ice_candidate_with_policy(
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
    let hot = IceCandidateHotInput { typ, ip: parts[4], local_lan_prefixes, relay_only };
    let plan = match ice_candidate_schedule_chips().run(cold, hot) {
        Ok(plan) => plan,
        Err(reason) => {
            tracing::error!(reason, candidate = body, "ICE candidate schedule rejected; forwarding unchanged");
            return (candidate.to_string(), 0);
        }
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

pub(crate) fn split_and_prioritize_sdp_candidates(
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

pub(crate) fn allow_ipv6_ice() -> bool {
    std::env::var("ZTERM_WEBRTC_ALLOW_IPV6").ok().as_deref() == Some("1")
}

pub(crate) fn is_ipv6_ice_candidate(candidate: &str) -> bool {
    // SDP candidate format:
    // "candidate:<foundation> <component> <proto> <priority> <ip> <port> typ <type> ..."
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

#[cfg(test)]
mod tests {
    use super::*;

    const TS_CANDIDATE: &str = "candidate:1 1 udp 2122260223 100.86.84.63 52272 typ host generation 0";

    #[test]
    fn public_p2p_is_released_immediately_and_outranks_delayed_tailscale_host() {
        let lan: HashSet<[u8; 3]> = [[192, 168, 99]].into_iter().collect();
        let (ts, ts_delay) = prioritize_and_classify_ice_candidate(TS_CANDIDATE, &lan, false);
        assert!(ts.contains(" 1850000000 100.86.84.63 "));
        assert_eq!(ts_delay, 800);
        let (srflx, srflx_delay) = prioritize_and_classify_ice_candidate(
            "candidate:4 1 udp 1686052607 120.229.5.224 54321 typ srflx raddr 192.168.99.14 rport 50000",
            &lan,
            false,
        );
        assert!(srflx.contains(&format!(" {PUBLIC_P2P_PRIORITY} ")));
        assert_eq!(srflx_delay, 0);
        let (same, _) = prioritize_and_classify_ice_candidate(
            "candidate:2 1 udp 2122260223 192.168.99.14 50000 typ host",
            &lan,
            false,
        );
        assert!(same.contains(&format!(" {SAME_SUBNET_LAN_PRIORITY} ")));
        assert!(TAILSCALE_HOST_PRIORITY < PUBLIC_P2P_PRIORITY);
        assert!(PUBLIC_P2P_PRIORITY < OTHER_LAN_PRIORITY && OTHER_LAN_PRIORITY < SAME_SUBNET_LAN_PRIORITY);
    }

    #[test]
    fn ice_schedule_row_override_changes_tailscale_priority_and_delay() {
        static TS_DEMOTED: &[IceCandidateScheduleRule] = &[IceCandidateScheduleRule {
            kind: IceCandidateKind::TailscaleHost,
            relay_only: None,
            has_local_lan: None,
            override_priority: Some(1_700_000_000),
            delay_ms: 300,
        }];
        let cold = IceScheduleColdPolicy { schedule_rules: TS_DEMOTED, ..DEFAULT_ICE_SCHEDULE_COLD_POLICY };
        let (ts, delay) = prioritize_ice_candidate_with_policy(&cold, TS_CANDIDATE, &HashSet::new(), false);
        assert!(ts.contains(" 1700000000 100.86.84.63 "));
        assert_eq!(delay, 300);
    }

    #[test]
    fn ice_kind_row_override_reclassifies_tailscale_as_other() {
        static NO_TAILSCALE_KIND: &[IceCandidateKindRule] = &[IceCandidateKindRule {
            typ: IceTypClass::Host,
            addr: None,
            kind: IceCandidateKind::Other,
        }];
        let cold = IceScheduleColdPolicy { kind_rules: NO_TAILSCALE_KIND, ..DEFAULT_ICE_SCHEDULE_COLD_POLICY };
        let (ts, delay) = prioritize_ice_candidate_with_policy(&cold, TS_CANDIDATE, &HashSet::new(), false);
        assert!(ts.contains(" 2122260223 100.86.84.63 "));
        assert_eq!(delay, 0);
    }

    #[test]
    fn ice_typ_row_override_changes_relay_stagger() {
        let relay = "candidate:3 1 udp 16777215 159.75.134.56 3478 typ relay raddr 0.0.0.0 rport 0";
        assert_eq!(prioritize_and_classify_ice_candidate(relay, &HashSet::new(), false).1, 1400);
        static RELAY_AS_OTHER: &[IceTypRule] = &[IceTypRule { typ: "host", class: IceTypClass::Host }];
        let cold = IceScheduleColdPolicy { typ_rules: RELAY_AS_OTHER, ..DEFAULT_ICE_SCHEDULE_COLD_POLICY };
        assert_eq!(prioritize_ice_candidate_with_policy(&cold, relay, &HashSet::new(), false).1, 0);
        assert_eq!(inspect_ice_chips().graph.id, "webrtc.ice.candidate_schedule");
    }
}
