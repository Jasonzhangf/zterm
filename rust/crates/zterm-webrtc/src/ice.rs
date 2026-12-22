//! Thin re-export adapter delegating ICE candidate classification, Tailscale/LAN
//! priority scheduling, and SDP rewriting to the standalone `zterm-network` crate.

use pipeline_runtime::ontology::Inspection;
pub(crate) use zterm_network::ice_policy::{
    allow_ipv6_ice, extract_host_private_lan_prefix, is_ipv6_ice_candidate,
    is_lan_direct_pair_str, is_relay_pair_str, prioritize_and_classify_ice_candidate,
    split_and_prioritize_sdp_candidates, summarize_ice_candidate_for_log,
};

pub(crate) fn inspect_ice_chips() -> Inspection {
    zterm_network::ice_policy::inspect_ice_chips()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;
    use zterm_network::ice_policy::{
        prioritize_ice_candidate_with_policy, IceCandidateKind, IceCandidateKindRule,
        IceCandidateScheduleRule, IceScheduleColdPolicy, IceScheduleSlot, IceTypClass,
        IceTypRule,
    };

    const TS_CANDIDATE: &str = "candidate:1 1 udp 2122260223 100.86.84.63 52272 typ host generation 0";

    #[test]
    fn public_p2p_releases_before_delayed_tailscale_and_relay() {
        let cfg = zterm_network::active_network_policy().profile.ice;
        let lan: HashSet<[u8; 3]> = [[192, 168, 99]].into_iter().collect();
        let (ts, ts_delay) = prioritize_and_classify_ice_candidate(TS_CANDIDATE, &lan, false);
        assert!(ts.contains(&format!(" {} 100.86.84.63 ", cfg.tailscale_host_priority)));
        assert_eq!(ts_delay, cfg.tailscale_delay_ms);
        assert_eq!(ts_delay, 600);
        let (srflx, srflx_delay) = prioritize_and_classify_ice_candidate(
            "candidate:4 1 udp 1686052607 120.229.5.224 54321 typ srflx raddr 192.168.99.14 rport 50000",
            &lan,
            false,
        );
        assert!(srflx.contains(&format!(" {} ", cfg.public_p2p_priority)));
        assert_eq!(srflx_delay, cfg.public_p2p_delay_ms);
        assert_eq!(srflx_delay, 0);
        let (same, _) = prioritize_and_classify_ice_candidate(
            "candidate:2 1 udp 2122260223 192.168.99.14 50000 typ host",
            &lan,
            false,
        );
        assert!(same.contains(&format!(" {} ", cfg.same_subnet_lan_priority)));
        assert!(cfg.tailscale_host_priority < cfg.public_p2p_priority);
        assert!(cfg.public_p2p_delay_ms < cfg.tailscale_delay_ms && cfg.tailscale_delay_ms < cfg.relay_delay_ms);
        assert!(cfg.public_p2p_priority < cfg.other_lan_priority && cfg.other_lan_priority < cfg.same_subnet_lan_priority);
    }

    #[test]
    fn ice_schedule_row_override_changes_tailscale_delay_and_priority() {
        static TS_AS_OTHER_LAN: &[IceCandidateScheduleRule] = &[IceCandidateScheduleRule {
            kind: IceCandidateKind::TailscaleHost,
            relay_only: None,
            has_local_lan: None,
            slot: IceScheduleSlot::OtherLanWithLocalLan,
        }];
        let cold = IceScheduleColdPolicy {
            schedule_rules: TS_AS_OTHER_LAN,
            ..zterm_network::ice_policy::default_ice_schedule_cold_policy()
        };
        let (ts, delay) = prioritize_ice_candidate_with_policy(&cold, TS_CANDIDATE, &HashSet::new(), false);
        assert!(ts.contains(" 2050000000 100.86.84.63 "));
        assert_eq!(delay, 50);
    }

    #[test]
    fn ice_kind_row_override_reclassifies_tailscale_as_other() {
        static NO_TAILSCALE_KIND: &[IceCandidateKindRule] = &[IceCandidateKindRule {
            typ: IceTypClass::Host,
            addr: None,
            kind: IceCandidateKind::Other,
        }];
        let cold = IceScheduleColdPolicy {
            kind_rules: NO_TAILSCALE_KIND,
            ..zterm_network::ice_policy::default_ice_schedule_cold_policy()
        };
        let (ts, delay) = prioritize_ice_candidate_with_policy(&cold, TS_CANDIDATE, &HashSet::new(), false);
        assert!(ts.contains(" 2122260223 100.86.84.63 "));
        assert_eq!(delay, 0);
    }

    #[test]
    fn ice_typ_row_override_changes_relay_stagger() {
        let relay = "candidate:3 1 udp 16777215 159.75.134.56 3478 typ relay raddr 0.0.0.0 rport 0";
        assert_eq!(prioritize_and_classify_ice_candidate(relay, &HashSet::new(), false).1, 1500);
        static RELAY_AS_OTHER: &[IceTypRule] = &[IceTypRule { typ: "host", class: IceTypClass::Host }];
        let cold = IceScheduleColdPolicy {
            typ_rules: RELAY_AS_OTHER,
            ..zterm_network::ice_policy::default_ice_schedule_cold_policy()
        };
        assert_eq!(prioritize_ice_candidate_with_policy(&cold, relay, &HashSet::new(), false).1, 0);
        assert_eq!(inspect_ice_chips().graph.id, "net.ice.schedule");
    }
}
