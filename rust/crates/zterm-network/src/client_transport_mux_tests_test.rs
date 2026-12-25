
    use super::*;

    fn initial(now_ms: f64) -> ClientTransportMuxMemory {
        ClientTransportMuxMemory {
            transport_state: STATE_DISCONNECTED.to_string(),
            generation: 0.0,
            channels: BTreeMap::new(),
            entered_state_at_ms: now_ms,
            last_error: None,
        }
    }

    fn event(event_type: &str) -> ClientTransportMuxEventInput {
        ClientTransportMuxEventInput {
            event_type: event_type.to_string(),
            generation: None,
            channel_id: None,
            reason: None,
        }
    }

    fn ctx(now_ms: f64, channel_id: Option<&str>) -> ClientTransportMuxEvalContext {
        ClientTransportMuxEvalContext {
            now_ms,
            channel_id: channel_id.map(str::to_string),
        }
    }

    fn run(
        memory: ClientTransportMuxMemory,
        event: ClientTransportMuxEventInput,
        ctx: ClientTransportMuxEvalContext,
    ) -> ClientTransportMuxTransitionOutcome {
        client_transport_mux_transition_chips()
            .run(
                &DEFAULT_CLIENT_TRANSPORT_MUX_COLD_POLICY,
                ClientTransportMuxTransitionRequest {
                    memory,
                    event,
                    ctx,
                },
            )
            .unwrap()
    }

    #[test]
    fn enabled_ops_gate_connect_open_send_close_and_disconnect() {
        let memory = initial(100.0);
        let ops = client_transport_mux_enabled_ops_chips()
            .run(
                &DEFAULT_CLIENT_TRANSPORT_MUX_COLD_POLICY,
                ClientTransportMuxEnabledOpsRequest {
                    memory: memory.clone(),
                    ctx: ctx(110.0, Some("ch-1")),
                },
            )
            .unwrap();
        let find = |entries: &ClientTransportMuxEnabledOpsOutcome, op: &str| {
            entries.operations.iter().find(|entry| entry.op == op).unwrap().clone()
        };
        assert!(find(&ops, "connect").enabled);
        assert_eq!(find(&ops, "disconnect").reason.as_deref(), Some("already DISCONNECTED"));
        assert_eq!(find(&ops, "closeChannel").reason.as_deref(), Some("channel not open"));

        let mut open = memory;
        open.transport_state = STATE_OPEN.to_string();
        open.generation = 1.0;
        open.channels.insert("ch-1".to_string(), CHANNEL_OPEN.to_string());
        let open_ops = client_transport_mux_enabled_ops_chips()
            .run(
                &DEFAULT_CLIENT_TRANSPORT_MUX_COLD_POLICY,
                ClientTransportMuxEnabledOpsRequest {
                    memory: open.clone(),
                    ctx: ctx(120.0, Some("ch-1")),
                },
            )
            .unwrap();
        assert!(find(&open_ops, "sendFrame").enabled);
        assert!(find(&open_ops, "closeChannel").enabled);
        assert_eq!(
            find(&open_ops, "openChannel").reason.as_deref(),
            Some("cannot open channel in transport=OPEN, channel=OPEN")
        );

        open.transport_state = STATE_BACKPRESSURED.to_string();
        let pressured_ops = client_transport_mux_enabled_ops_chips()
            .run(
                &DEFAULT_CLIENT_TRANSPORT_MUX_COLD_POLICY,
                ClientTransportMuxEnabledOpsRequest {
                    memory: open.clone(),
                    ctx: ctx(130.0, Some("ch-1")),
                },
            )
            .unwrap();
        assert_eq!(
            find(&pressured_ops, "sendFrame").reason.as_deref(),
            Some("transport backpressured")
        );
        let new_channel_ops = client_transport_mux_enabled_ops_chips()
            .run(
                &DEFAULT_CLIENT_TRANSPORT_MUX_COLD_POLICY,
                ClientTransportMuxEnabledOpsRequest {
                    memory: open,
                    ctx: ctx(135.0, Some("ch-2")),
                },
            )
            .unwrap();
        assert!(find(&new_channel_ops, "openChannel").enabled);
    }

    #[test]
    fn enforces_generation_isolation_backpressure_and_atomic_channel_cleanup() {
        let connected = run(initial(100.0), event("CONNECT"), ctx(200.0, None));
        assert!(connected.ok);
        let plan = connected.plan.unwrap();
        assert_eq!(plan.next_transport_state, STATE_CONNECTING);
        assert!(plan.should_reset_all_channels);
        assert_eq!(plan.next_memory.generation, 1.0);

        let mut opened_event = event("TRANSPORT_OPENED");
        opened_event.generation = Some(1.0);
        let opened = run(plan.next_memory, opened_event.clone(), ctx(250.0, None));
        assert!(opened.ok);
        assert_eq!(opened.plan.as_ref().unwrap().next_transport_state, STATE_OPEN);

        let mut stale_event = event("TRANSPORT_CLOSED");
        stale_event.generation = Some(0.0);
        stale_event.reason = Some("old socket".to_string());
        let stale = run(opened.plan.unwrap().next_memory.clone(), stale_event, ctx(260.0, None));
        assert!(!stale.ok);
        assert_eq!(
            stale.reason.as_deref(),
            Some("stale generation 0 ignored (active generation 1)")
        );

        let mut start_event = event("CHANNEL_OPEN_START");
        start_event.channel_id = Some("ch-1".to_string());
        let started = run(
            run(initial(100.0), event("CONNECT"), ctx(200.0, None)).plan.unwrap().next_memory,
            {
                let mut open_event = event("TRANSPORT_OPENED");
                open_event.generation = Some(1.0);
                open_event
            },
            ctx(250.0, None),
        );
        let started_memory = started.plan.unwrap().next_memory;
        let opening = run(started_memory, start_event, ctx(300.0, Some("ch-1")));
        assert_eq!(
            opening.plan.as_ref().unwrap().next_memory.channels.get("ch-1").map(String::as_str),
            Some(CHANNEL_OPENING)
        );
        let mut fail_event = event("CHANNEL_OPEN_FAILED");
        fail_event.generation = Some(1.0);
        fail_event.channel_id = Some("ch-1".to_string());
        fail_event.reason = Some("target missing".to_string());
        let failed = run(opening.plan.unwrap().next_memory, fail_event, ctx(320.0, Some("ch-1")));
        let failed_plan = failed.plan.unwrap();
        assert_eq!(failed_plan.should_drop_phantom_channel_id.as_deref(), Some("ch-1"));
        assert!(!failed_plan.next_memory.channels.contains_key("ch-1"));
        assert_eq!(failed_plan.next_memory.last_error.as_deref(), Some("target missing"));
    }

