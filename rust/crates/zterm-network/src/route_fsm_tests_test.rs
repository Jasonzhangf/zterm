
    use super::*;

    #[test]
    fn route_ranks_follow_lan_p2p_tailscale_relay_order() {
        assert!(route_candidate_rank(NetworkRoutePathKind::Lan) < route_candidate_rank(NetworkRoutePathKind::P2p));
        assert!(route_candidate_rank(NetworkRoutePathKind::P2p) < route_candidate_rank(NetworkRoutePathKind::Tailscale));
        assert!(route_candidate_rank(NetworkRoutePathKind::Tailscale) < route_candidate_rank(NetworkRoutePathKind::Relay));
    }

    #[test]
    fn route_fsm_transitions_direct_fallback_verify_and_rollback() {
        let start = evaluate_route_transition(NetworkRouteHotInput {
            from_state: NetworkRouteState::Idle,
            event: NetworkRouteEvent::UserStart,
            user_policy: NetworkRouteUserPolicy::Auto,
            relay_available: true,
        })
        .unwrap();
        assert_eq!(start.next_state, NetworkRouteState::ProbingDirectFirst);

        let fb = evaluate_route_transition(NetworkRouteHotInput {
            from_state: start.next_state,
            event: NetworkRouteEvent::IceFailed,
            user_policy: NetworkRouteUserPolicy::Auto,
            relay_available: true,
        })
        .unwrap();
        assert_eq!(fb.next_state, NetworkRouteState::FallbackRelay);
        assert!(fb.ice_transport_relay_only);

        let verify = evaluate_route_transition(NetworkRouteHotInput {
            from_state: fb.next_state,
            event: NetworkRouteEvent::RecoveryProbeSucceeded,
            user_policy: NetworkRouteUserPolicy::Auto,
            relay_available: true,
        })
        .unwrap();
        assert_eq!(verify.next_state, NetworkRouteState::PostSwitchVerify);

        let rollback = evaluate_route_transition(NetworkRouteHotInput {
            from_state: verify.next_state,
            event: NetworkRouteEvent::PostSwitchFailed,
            user_policy: NetworkRouteUserPolicy::Auto,
            relay_available: true,
        })
        .unwrap();
        assert_eq!(rollback.next_state, NetworkRouteState::FallbackRelay);

        let commit = evaluate_route_transition(NetworkRouteHotInput {
            from_state: verify.next_state,
            event: NetworkRouteEvent::PostSwitchPassed,
            user_policy: NetworkRouteUserPolicy::Auto,
            relay_available: true,
        })
        .unwrap();
        assert_eq!(commit.next_state, NetworkRouteState::ConnectedDirect);
    }

