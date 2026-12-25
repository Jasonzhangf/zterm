
    use super::*;

    const HIGH_WATER: f64 = 16_384.0;

    fn initial(now_ms: f64) -> NetworkTransportPlaneMemory {
        initial_plane_memory(now_ms, HIGH_WATER)
    }

    fn run(
        memory: NetworkTransportPlaneMemory,
        event: NetworkTransportPlaneEventInput,
        now_ms: f64,
    ) -> NetworkTransportPlaneTransitionOutcome {
        network_transport_plane_transition_chips()
            .run(
                &DEFAULT_NETWORK_TRANSPORT_PLANE_COLD_POLICY,
                NetworkTransportPlaneTransitionRequest {
                    memory,
                    event,
                    ctx: NetworkTransportPlaneEvalContext { now_ms },
                },
            )
            .unwrap()
    }

    fn event(event_type: &str, buffered_bytes: Option<f64>) -> NetworkTransportPlaneEventInput {
        NetworkTransportPlaneEventInput {
            event_type: event_type.to_string(),
            buffered_bytes,
        }
    }

    #[test]
    fn enabled_ops_track_control_ws_dc_and_backpressure() {
        let initial_memory = initial(100.0);
        let outcome = network_transport_plane_enabled_ops_chips()
            .run(
                &DEFAULT_NETWORK_TRANSPORT_PLANE_COLD_POLICY,
                NetworkTransportPlaneEnabledOpsRequest { memory: initial_memory },
            )
            .unwrap();
        let find = |ops: &NetworkTransportPlaneEnabledOpsOutcome, op: &str| {
            ops.operations.iter().find(|entry| entry.op == op).unwrap().clone()
        };
        assert_eq!(
            find(&outcome, "sendSmallPacketFast").reason.as_deref(),
            Some("fast DC not ready (DISCONNECTED)")
        );
        assert_eq!(
            find(&outcome, "sendControlWs").reason.as_deref(),
            Some("control WS closed")
        );
        assert_eq!(find(&outcome, "resetPlane").reason.as_deref(), Some("already DISCONNECTED"));

        let mut open = initial(100.0);
        open.state = STATE_FAST_DATACHANNEL_OPEN.to_string();
        open.control_ws_open = true;
        open.fast_data_channel_open = true;
        let open_ops = network_transport_plane_enabled_ops_chips()
            .run(
                &DEFAULT_NETWORK_TRANSPORT_PLANE_COLD_POLICY,
                NetworkTransportPlaneEnabledOpsRequest { memory: open },
            )
            .unwrap();
        assert!(find(&open_ops, "sendSmallPacketFast").enabled);
        assert!(find(&open_ops, "sendControlWs").enabled);
        assert_eq!(
            find(&open_ops, "upgradeToDataChannel").reason.as_deref(),
            Some("already on DC or control WS closed")
        );
    }

    #[test]
    fn derives_open_backpressured_degraded_and_reset_plane_states() {
        let ws = run(initial(100.0), event("CONTROL_WS_OPENED", None), 200.0);
        assert_eq!(ws.memory.state, STATE_CONTROL_WS_ONLY);
        assert_eq!(ws.active_lane, "control-ws");
        assert_eq!(ws.memory.entered_state_at_ms, 200.0);

        let fast = run(ws.memory.clone(), event("FAST_DC_OPENED", None), 300.0);
        assert_eq!(fast.memory.state, STATE_FAST_DATACHANNEL_OPEN);
        assert_eq!(fast.memory.buffered_bytes, 0.0);
        assert_eq!(fast.active_lane, "fast-dc");

        let pressured = run(
            fast.memory.clone(),
            event("BUFFERED_BYTES_UPDATED", Some(16_384.0)),
            400.0,
        );
        assert_eq!(pressured.memory.state, STATE_FAST_DATACHANNEL_BACKPRESSURED);
        assert_eq!(
            pressured.memory.last_transition_reason.as_deref(),
            Some("小包通道触及 16KiB 背压水位")
        );
        assert_eq!(pressured.active_lane, "control-ws");

        let cleared = run(
            pressured.memory.clone(),
            event("BUFFERED_BYTES_UPDATED", Some(-50.0)),
            500.0,
        );
        assert_eq!(cleared.memory.state, STATE_FAST_DATACHANNEL_OPEN);
        assert_eq!(cleared.memory.buffered_bytes, 0.0);
        assert_eq!(
            cleared.memory.last_transition_reason.as_deref(),
            Some("小包通道背压解除")
        );

        let closed_dc = run(cleared.memory.clone(), event("DC_CLOSED", None), 600.0);
        assert_eq!(closed_dc.memory.state, STATE_DEGRADED_WS_FALLBACK);
        assert_eq!(closed_dc.active_lane, "control-ws");
        assert_eq!(closed_dc.memory.fast_data_channel_open, false);

        let reset = run(closed_dc.memory.clone(), event("RESET", None), 700.0);
        assert_eq!(reset.memory.state, STATE_DISCONNECTED);
        assert_eq!(reset.memory.high_water_bytes, HIGH_WATER);
        assert_eq!(reset.memory.entered_state_at_ms, 700.0);
        assert_eq!(reset.memory.last_transition_reason, None);
        assert_eq!(reset.active_lane, "none");
    }

    #[test]
    fn reliable_dc_projects_reliable_lane_and_unknown_event_preserves_memory() {
        let ws = run(initial(100.0), event("CONTROL_WS_OPENED", None), 200.0);
        let reliable = run(ws.memory.clone(), event("RELIABLE_DC_OPENED", None), 300.0);
        assert_eq!(reliable.memory.state, STATE_FAST_DATACHANNEL_OPEN);
        assert_eq!(reliable.active_lane, "reliable-dc");

        let mut reliable_only = reliable.memory.clone();
        reliable_only.fast_data_channel_open = false;
        reliable_only.state = STATE_FAST_DATACHANNEL_OPEN.to_string();
        let ensured = network_transport_plane_transition_chips()
            .run(
                &DEFAULT_NETWORK_TRANSPORT_PLANE_COLD_POLICY,
                NetworkTransportPlaneTransitionRequest {
                    memory: reliable_only.clone(),
                    event: event("BUFFERED_BYTES_UPDATED", Some(1.0)),
                    ctx: NetworkTransportPlaneEvalContext { now_ms: 400.0 },
                },
            )
            .unwrap();
        assert_eq!(ensured.active_lane, "reliable-dc");

        let unknown = run(ws.memory.clone(), event("UNKNOWN_PLANE_EVENT", None), 500.0);
        assert_eq!(unknown.memory, ws.memory);
        assert_eq!(unknown.active_lane, "control-ws");
    }

