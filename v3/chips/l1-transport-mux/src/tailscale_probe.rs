// @chip:circuit-pure
//! Pure Tailscale liveness verdict and WebRTC-priority route commit preference chips.
//! Zero I/O, zero platform names, zero handwritten control flow outside `#[cfg(test)]`.

use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, FlagRowPolicy, ANY, IS, NOT},
    lut, mux,
};
use zterm_v3_l0::decide_flag_priority;

pub const TAILSCALE_PROBE_CHIP_ID: &str = "l1.transport_mux.tailscale_probe";

pub const TAILSCALE_LIVENESS_TIMEOUT_MS: u64 = 1_500;
pub const WEBRTC_PRIORITY_HOLD_MS: u64 = 1_200;

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TailscaleProbeAction {
    NoTailscaleCandidate = 0,
    FallbackToWebrtc = 1,
    DeferForWebrtc = 2,
    UseTailscale = 3,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RouteCommitAction {
    CommitNow = 0,
    HoldForHigherRank = 1,
}

// Facts: [has_tailscale_ip, probe_responded, rtt_within_timeout, webrtc_available]
// @table:decisions id=zterm_v3_l1_transport_mux.tailscale_liveness_rules hit=ordered
pub const TAILSCALE_LIVENESS_RULES: &[FlagRow<u16, 4>] = &[
    FlagRow { when: [NOT, ANY, ANY, ANY], out: TailscaleProbeAction::NoTailscaleCandidate as u16 },
    FlagRow { when: [IS, NOT, ANY, ANY], out: TailscaleProbeAction::FallbackToWebrtc as u16 },
    FlagRow { when: [IS, IS, NOT, ANY], out: TailscaleProbeAction::FallbackToWebrtc as u16 },
    FlagRow { when: [IS, IS, IS, IS], out: TailscaleProbeAction::DeferForWebrtc as u16 },
    FlagRow { when: [IS, IS, IS, NOT], out: TailscaleProbeAction::UseTailscale as u16 },
];

// (action_code, (action, tailscale_usable, record_failure))
const TAILSCALE_OUTCOME_DECODE: &[(u16, (TailscaleProbeAction, bool, bool))] = &[
    (0, (TailscaleProbeAction::NoTailscaleCandidate, false, false)),
    (1, (TailscaleProbeAction::FallbackToWebrtc, false, true)),
    (2, (TailscaleProbeAction::DeferForWebrtc, true, false)),
    (3, (TailscaleProbeAction::UseTailscale, true, false)),
];

// Facts: [webrtc_in_flight, higher_rank_in_flight, within_hold_window]
// @table:decisions id=zterm_v3_l1_transport_mux.route_commit_preference_rules hit=ordered
pub const ROUTE_COMMIT_PREFERENCE_RULES: &[FlagRow<RouteCommitAction, 3>] = &[
    FlagRow { when: [IS, IS, IS], out: RouteCommitAction::HoldForHigherRank },
    FlagRow { when: [NOT, ANY, ANY], out: RouteCommitAction::CommitNow },
    FlagRow { when: [IS, NOT, ANY], out: RouteCommitAction::CommitNow },
    FlagRow { when: [IS, IS, NOT], out: RouteCommitAction::CommitNow },
];

#[derive(Debug, Clone, Copy)]
pub struct TailscaleProbePolicy<'a> {
    pub liveness_rules: &'a [FlagRow<u16, 4>],
    pub commit_rules: &'a [FlagRow<RouteCommitAction, 3>],
    pub default_timeout_ms: u64,
    pub priority_hold_ms: u64,
}

pub const DEFAULT_TAILSCALE_PROBE_POLICY: TailscaleProbePolicy<'static> = TailscaleProbePolicy {
    liveness_rules: TAILSCALE_LIVENESS_RULES,
    commit_rules: ROUTE_COMMIT_PREFERENCE_RULES,
    default_timeout_ms: TAILSCALE_LIVENESS_TIMEOUT_MS,
    priority_hold_ms: WEBRTC_PRIORITY_HOLD_MS,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TailscaleLivenessIn {
    pub has_tailscale_ip: bool,
    pub probe_responded: bool,
    pub probe_rtt_ms: Option<u64>,
    pub probe_timeout_ms: u64,
    pub webrtc_available: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TailscaleLivenessOut {
    pub tailscale_usable: bool,
    pub action: TailscaleProbeAction,
    pub record_failure: bool,
    pub effective_timeout_ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RouteCommitPreferenceIn {
    pub candidate_rank: u8,
    pub highest_in_flight_rank: u8,
    pub webrtc_in_flight: bool,
    pub hold_elapsed_ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RouteCommitPreferenceOut {
    pub action: RouteCommitAction,
    pub hold_ms: u64,
}

const _: () = assert!(core::mem::size_of::<TailscaleLivenessIn>() <= 128);
const _: () = assert!(core::mem::size_of::<TailscaleLivenessOut>() <= 128);
const _: () = assert!(core::mem::size_of::<RouteCommitPreferenceIn>() <= 128);
const _: () = assert!(core::mem::size_of::<RouteCommitPreferenceOut>() <= 128);

pub fn eval_tailscale_liveness_verdict(
    policy: &TailscaleProbePolicy<'_>,
    input: TailscaleLivenessIn,
) -> Result<TailscaleLivenessOut, &'static str> {
    let effective_timeout_ms = mux::mux2(
        cmp::gt(input.probe_timeout_ms, 0),
        input.probe_timeout_ms,
        policy.default_timeout_ms,
    );
    let rtt_within_timeout = mux::mux_opt_lazy(
        input.probe_rtt_ms,
        |rtt| cmp::le(rtt, effective_timeout_ms),
        || false,
    );
    let code = decide_flag_priority(
        &FlagRowPolicy {
            rules: policy.liveness_rules,
        },
        [
            input.has_tailscale_ip,
            input.probe_responded,
            rtt_within_timeout,
            input.webrtc_available,
        ],
    )?;
    let (action, tailscale_usable, record_failure) =
        lut::lookup_value(TAILSCALE_OUTCOME_DECODE, &code)?
            .ok_or("TAILSCALE_PROBE_ACTION_UNKNOWN")?;
    Ok(TailscaleLivenessOut {
        tailscale_usable,
        action,
        record_failure,
        effective_timeout_ms,
    })
}

pub fn eval_route_commit_preference(
    policy: &TailscaleProbePolicy<'_>,
    input: RouteCommitPreferenceIn,
) -> Result<RouteCommitPreferenceOut, &'static str> {
    let higher_rank_in_flight = cmp::gt(input.highest_in_flight_rank, input.candidate_rank);
    let within_hold_window = cmp::lt(input.hold_elapsed_ms, policy.priority_hold_ms);
    let action = decide_flag_priority(
        &FlagRowPolicy {
            rules: policy.commit_rules,
        },
        [input.webrtc_in_flight, higher_rank_in_flight, within_hold_window],
    )?;
    let hold_ms = mux::mux2(
        cmp::eq(action, RouteCommitAction::HoldForHigherRank),
        policy.priority_hold_ms.saturating_sub(input.hold_elapsed_ms),
        0,
    );
    Ok(RouteCommitPreferenceOut { action, hold_ms })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tailscale_liveness_verdict_covers_all_four_outcomes() {
        let p = &DEFAULT_TAILSCALE_PROBE_POLICY;
        let none = eval_tailscale_liveness_verdict(
            p,
            TailscaleLivenessIn {
                has_tailscale_ip: false,
                probe_responded: false,
                probe_rtt_ms: None,
                probe_timeout_ms: 0,
                webrtc_available: true,
            },
        )
        .unwrap();
        assert_eq!(none.action, TailscaleProbeAction::NoTailscaleCandidate);
        assert!(!none.tailscale_usable && !none.record_failure);
        assert_eq!(none.effective_timeout_ms, TAILSCALE_LIVENESS_TIMEOUT_MS);

        let unresponsive = eval_tailscale_liveness_verdict(
            p,
            TailscaleLivenessIn {
                has_tailscale_ip: true,
                probe_responded: false,
                probe_rtt_ms: None,
                probe_timeout_ms: 0,
                webrtc_available: true,
            },
        )
        .unwrap();
        assert_eq!(unresponsive.action, TailscaleProbeAction::FallbackToWebrtc);
        assert!(!unresponsive.tailscale_usable && unresponsive.record_failure);

        let slow = eval_tailscale_liveness_verdict(
            p,
            TailscaleLivenessIn {
                has_tailscale_ip: true,
                probe_responded: true,
                probe_rtt_ms: Some(1_501),
                probe_timeout_ms: 1_500,
                webrtc_available: false,
            },
        )
        .unwrap();
        assert_eq!(slow.action, TailscaleProbeAction::FallbackToWebrtc);
        assert!(slow.record_failure);

        let defer = eval_tailscale_liveness_verdict(
            p,
            TailscaleLivenessIn {
                has_tailscale_ip: true,
                probe_responded: true,
                probe_rtt_ms: Some(250),
                probe_timeout_ms: 1_500,
                webrtc_available: true,
            },
        )
        .unwrap();
        assert_eq!(defer.action, TailscaleProbeAction::DeferForWebrtc);
        assert!(defer.tailscale_usable && !defer.record_failure);

        let use_ts = eval_tailscale_liveness_verdict(
            p,
            TailscaleLivenessIn {
                has_tailscale_ip: true,
                probe_responded: true,
                probe_rtt_ms: Some(1_500),
                probe_timeout_ms: 1_500,
                webrtc_available: false,
            },
        )
        .unwrap();
        assert_eq!(use_ts.action, TailscaleProbeAction::UseTailscale);
        assert!(use_ts.tailscale_usable && !use_ts.record_failure);
    }

    #[test]
    fn route_commit_preference_holds_lower_rank_within_window() {
        let p = &DEFAULT_TAILSCALE_PROBE_POLICY;
        let hold = eval_route_commit_preference(
            p,
            RouteCommitPreferenceIn {
                candidate_rank: 3,
                highest_in_flight_rank: 4,
                webrtc_in_flight: true,
                hold_elapsed_ms: 350,
            },
        )
        .unwrap();
        assert_eq!(hold.action, RouteCommitAction::HoldForHigherRank);
        assert_eq!(hold.hold_ms, 850);

        let expired = eval_route_commit_preference(
            p,
            RouteCommitPreferenceIn {
                candidate_rank: 3,
                highest_in_flight_rank: 4,
                webrtc_in_flight: true,
                hold_elapsed_ms: 1_200,
            },
        )
        .unwrap();
        assert_eq!(expired.action, RouteCommitAction::CommitNow);
        assert_eq!(expired.hold_ms, 0);

        let no_webrtc = eval_route_commit_preference(
            p,
            RouteCommitPreferenceIn {
                candidate_rank: 3,
                highest_in_flight_rank: 4,
                webrtc_in_flight: false,
                hold_elapsed_ms: 0,
            },
        )
        .unwrap();
        assert_eq!(no_webrtc.action, RouteCommitAction::CommitNow);

        let already_higher = eval_route_commit_preference(
            p,
            RouteCommitPreferenceIn {
                candidate_rank: 4,
                highest_in_flight_rank: 4,
                webrtc_in_flight: true,
                hold_elapsed_ms: 0,
            },
        )
        .unwrap();
        assert_eq!(already_higher.action, RouteCommitAction::CommitNow);
    }

    #[test]
    fn table_swap_mutates_liveness_and_commit_verdicts() {
        const ALT_LIVENESS: &[FlagRow<u16, 4>] = &[
            FlagRow { when: [ANY, ANY, ANY, ANY], out: TailscaleProbeAction::UseTailscale as u16 },
        ];
        const ALT_COMMIT: &[FlagRow<RouteCommitAction, 3>] = &[
            FlagRow { when: [ANY, ANY, ANY], out: RouteCommitAction::CommitNow },
        ];
        let alt = TailscaleProbePolicy {
            liveness_rules: ALT_LIVENESS,
            commit_rules: ALT_COMMIT,
            default_timeout_ms: 900,
            priority_hold_ms: 600,
        };
        let lv = eval_tailscale_liveness_verdict(
            &alt,
            TailscaleLivenessIn {
                has_tailscale_ip: true,
                probe_responded: false,
                probe_rtt_ms: None,
                probe_timeout_ms: 0,
                webrtc_available: true,
            },
        )
        .unwrap();
        assert_eq!(lv.action, TailscaleProbeAction::UseTailscale);
        assert_eq!(lv.effective_timeout_ms, 900);

        let cm = eval_route_commit_preference(
            &alt,
            RouteCommitPreferenceIn {
                candidate_rank: 3,
                highest_in_flight_rank: 4,
                webrtc_in_flight: true,
                hold_elapsed_ms: 100,
            },
        )
        .unwrap();
        assert_eq!(cm.action, RouteCommitAction::CommitNow);
        assert_eq!(cm.hold_ms, 0);
    }
}
