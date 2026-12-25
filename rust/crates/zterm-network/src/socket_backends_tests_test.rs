
    use super::*;

    fn ready_table() -> Vec<WebRtcReadyStateRow> {
        vec![
            WebRtcReadyStateRow { is_disposed: true, is_published_and_channel_open: None, is_channel_closing: None, is_channel_closed: None, is_signal_closing: None, ready_state: 3 },
            WebRtcReadyStateRow { is_disposed: false, is_published_and_channel_open: Some(true), is_channel_closing: None, is_channel_closed: None, is_signal_closing: None, ready_state: 1 },
            WebRtcReadyStateRow { is_disposed: false, is_published_and_channel_open: Some(false), is_channel_closing: Some(true), is_channel_closed: None, is_signal_closing: None, ready_state: 2 },
            WebRtcReadyStateRow { is_disposed: false, is_published_and_channel_open: Some(false), is_channel_closing: Some(false), is_channel_closed: Some(true), is_signal_closing: None, ready_state: 3 },
            WebRtcReadyStateRow { is_disposed: false, is_published_and_channel_open: Some(false), is_channel_closing: Some(false), is_channel_closed: Some(false), is_signal_closing: Some(true), ready_state: 2 },
            WebRtcReadyStateRow { is_disposed: false, is_published_and_channel_open: Some(false), is_channel_closing: Some(false), is_channel_closed: Some(false), is_signal_closing: Some(false), ready_state: 0 },
        ]
    }

    #[test]
    fn ready_state_projection_and_table_swap() {
        let run = |table| {
            socket_backends_webrtc_ready_state_chips()
                .run(
                    &DEFAULT_SOCKET_BACKENDS_COLD_POLICY,
                    WebRtcReadyStateRequest {
                        table,
                        input: WebRtcReadyStateHotInput {
                            disposed: false,
                            open_published: false,
                            data_channel_ready_state: Some("open".into()),
                            signal_socket_ready_state: Some(1),
                        },
                    },
                )
                .unwrap()
                .ready_state
        };
        assert_eq!(run(ready_table()), 0);
        let mut swapped = ready_table();
        swapped[5].ready_state = 1;
        assert_eq!(run(swapped), 1);
    }

    #[test]
    fn route_detect_promotes_turn_pair_and_respects_table_swap() {
        let run = |table| {
            socket_backends_webrtc_route_detect_chips()
                .run(
                    &DEFAULT_SOCKET_BACKENDS_COLD_POLICY,
                    WebRtcResolvedRouteRequest {
                        table,
                        input: WebRtcResolvedRouteHotInput {
                            has_peer_connection: true,
                            stats_succeeded: true,
                            has_selected_pair: true,
                            local_candidate_type: Some("host".into()),
                            remote_candidate_type: Some("relay".into()),
                            candidate_path: "rtc-direct".into(),
                            current_resolved_path: "rtc-direct".into(),
                            current_resolved_relay_transport: None,
                        },
                    },
                )
                .unwrap()
        };
        let table = vec![
            WebRtcResolvedRouteRow { has_peer_connection: false, has_nominated_pair: None, uses_turn_candidate: None, candidate_path_is_relay: None, promote_to_rtc_relay: false, relay_transport_update: "preserve".into(), emit_selected_pair: false },
            WebRtcResolvedRouteRow { has_peer_connection: true, has_nominated_pair: Some(false), uses_turn_candidate: None, candidate_path_is_relay: Some(true), promote_to_rtc_relay: true, relay_transport_update: "preserve".into(), emit_selected_pair: false },
            WebRtcResolvedRouteRow { has_peer_connection: true, has_nominated_pair: Some(false), uses_turn_candidate: None, candidate_path_is_relay: Some(false), promote_to_rtc_relay: false, relay_transport_update: "preserve".into(), emit_selected_pair: false },
            WebRtcResolvedRouteRow { has_peer_connection: true, has_nominated_pair: Some(true), uses_turn_candidate: Some(true), candidate_path_is_relay: None, promote_to_rtc_relay: true, relay_transport_update: "turn".into(), emit_selected_pair: true },
            WebRtcResolvedRouteRow { has_peer_connection: true, has_nominated_pair: Some(true), uses_turn_candidate: Some(false), candidate_path_is_relay: Some(true), promote_to_rtc_relay: true, relay_transport_update: "direct".into(), emit_selected_pair: true },
            WebRtcResolvedRouteRow { has_peer_connection: true, has_nominated_pair: Some(true), uses_turn_candidate: Some(false), candidate_path_is_relay: Some(false), promote_to_rtc_relay: false, relay_transport_update: "direct".into(), emit_selected_pair: true },
        ];
        let default = run(table.clone());
        assert_eq!(default.next_path, "rtc-relay");
        assert_eq!(default.next_relay_transport.as_deref(), Some("turn"));
        assert!(default.emit_selected_pair);
        let mut swapped = table;
        swapped[3].promote_to_rtc_relay = false;
        let swapped_out = run(swapped);
        assert_eq!(swapped_out.next_path, "rtc-direct");
        assert_eq!(swapped_out.next_relay_transport.as_deref(), Some("turn"));
    }

    #[test]
    fn connection_state_maps_known_buckets_and_swaps_table() {
        let table = vec![
            WebRtcConnectionStateRow { state_bucket: "failed".into(), action: "dispose-and-fail-rtc-state".into(), close_code: Some(1006) },
            WebRtcConnectionStateRow { state_bucket: "closed".into(), action: "dispose-and-fail-closed".into(), close_code: Some(1000) },
            WebRtcConnectionStateRow { state_bucket: "disconnected".into(), action: "schedule-disconnected-grace".into(), close_code: None },
            WebRtcConnectionStateRow { state_bucket: "connected".into(), action: "clear-grace-and-refresh-route".into(), close_code: None },
            WebRtcConnectionStateRow { state_bucket: "other".into(), action: "noop".into(), close_code: None },
        ];
        let run = |table| {
            socket_backends_webrtc_connection_state_chips()
                .run(
                    &DEFAULT_SOCKET_BACKENDS_COLD_POLICY,
                    WebRtcConnectionStateRequest {
                        table,
                        input: WebRtcConnectionStateHotInput {
                            connection_state: Some("disconnected".into()),
                        },
                    },
                )
                .unwrap()
        };
        assert_eq!(run(table.clone()).action, "schedule-disconnected-grace");
        let mut swapped = table;
        swapped[2].action = "dispose-and-fail-rtc-state".into();
        swapped[2].close_code = Some(1006);
        assert_eq!(run(swapped).action, "dispose-and-fail-rtc-state");
    }

    #[test]
    fn signal_frame_handles_ice_queue_full_and_table_swap() {
        let table = vec![
            WebRtcSignalFrameRow { frame_kind: "rtc-error".into(), has_peer_connection: None, is_eligible_ice_candidate: None, has_remote_description: None, pending_queue_is_full: None, action: "reject-rtc-error".into() },
            WebRtcSignalFrameRow { frame_kind: "rtc-answer".into(), has_peer_connection: Some(false), is_eligible_ice_candidate: None, has_remote_description: None, pending_queue_is_full: None, action: "reject-answer-before-init".into() },
            WebRtcSignalFrameRow { frame_kind: "rtc-answer".into(), has_peer_connection: Some(true), is_eligible_ice_candidate: None, has_remote_description: None, pending_queue_is_full: None, action: "apply-remote-answer".into() },
            WebRtcSignalFrameRow { frame_kind: "rtc-candidate".into(), has_peer_connection: None, is_eligible_ice_candidate: Some(false), has_remote_description: None, pending_queue_is_full: None, action: "ignore-frame".into() },
            WebRtcSignalFrameRow { frame_kind: "rtc-candidate".into(), has_peer_connection: None, is_eligible_ice_candidate: Some(true), has_remote_description: Some(false), pending_queue_is_full: Some(true), action: "throw-ice-queue-full".into() },
            WebRtcSignalFrameRow { frame_kind: "rtc-candidate".into(), has_peer_connection: None, is_eligible_ice_candidate: Some(true), has_remote_description: Some(false), pending_queue_is_full: Some(false), action: "enqueue-pending-ice".into() },
            WebRtcSignalFrameRow { frame_kind: "rtc-candidate".into(), has_peer_connection: None, is_eligible_ice_candidate: Some(true), has_remote_description: Some(true), pending_queue_is_full: None, action: "apply-live-ice".into() },
            WebRtcSignalFrameRow { frame_kind: "other".into(), has_peer_connection: None, is_eligible_ice_candidate: None, has_remote_description: None, pending_queue_is_full: None, action: "ignore-frame".into() },
        ];
        let run = |table| {
            socket_backends_webrtc_signal_frame_chips()
                .run(
                    &DEFAULT_SOCKET_BACKENDS_COLD_POLICY,
                    WebRtcSignalFrameRequest {
                        table,
                        input: WebRtcSignalFrameHotInput {
                            message_type: Some("rtc-candidate".into()),
                            has_peer_connection: true,
                            has_candidate_payload: true,
                            candidate_accepted_by_policy: true,
                            has_remote_description: false,
                            pending_ice_count: 64,
                            max_pending_ice_count: 64,
                        },
                    },
                )
                .unwrap()
                .action
        };
        assert_eq!(run(table.clone()), "throw-ice-queue-full");
        let mut swapped = table;
        swapped[4].action = "ignore-frame".into();
        assert_eq!(run(swapped), "ignore-frame");
    }

