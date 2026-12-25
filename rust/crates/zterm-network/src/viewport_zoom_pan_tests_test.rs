
    use super::*;

    fn initial(now_ms: f64) -> ViewportZoomPanMemory {
        ViewportZoomPanMemory {
            state: STATE_FIT_WIDTH_CENTERED.to_string(),
            display_mode: "fit".to_string(),
            scale: 1.0,
            min_scale: 1.0,
            max_scale: 4.0,
            pan_x: 0.0,
            pan_y: 0.0,
            ime_lift_px: 0.0,
            entered_state_at_ms: now_ms,
        }
    }

    fn run(
        memory: ViewportZoomPanMemory,
        event: ViewportZoomPanEventInput,
        now_ms: f64,
    ) -> ViewportZoomPanTransitionOutcome {
        viewport_zoom_pan_transition_chips()
            .run(
                &DEFAULT_VIEWPORT_ZOOM_PAN_COLD_POLICY,
                ViewportZoomPanTransitionRequest {
                    memory,
                    event,
                    ctx: ViewportZoomPanEvalContext { now_ms },
                },
            )
            .unwrap()
    }

    fn event(event_type: &str) -> ViewportZoomPanEventInput {
        ViewportZoomPanEventInput {
            event_type: event_type.to_string(),
            mode: None,
            scale: None,
            pan_x: None,
            pan_y: None,
            delta_x: None,
            delta_y: None,
            max_pan_x: None,
            max_pan_y: None,
            ime_lift_px: None,
            active: None,
        }
    }

    #[test]
    fn enabled_ops_match_baseline_zoom_and_pip_guards() {
        let mut memory = initial(100.0);
        let base = viewport_zoom_pan_enabled_ops_chips()
            .run(
                &DEFAULT_VIEWPORT_ZOOM_PAN_COLD_POLICY,
                ViewportZoomPanEnabledOpsRequest { memory: memory.clone() },
            )
            .unwrap();
        let find = |ops: &ViewportZoomPanEnabledOpsOutcome, op: &str| {
            ops.operations.iter().find(|entry| entry.op == op).unwrap().clone()
        };
        assert!(find(&base, "zoomIn").enabled);
        assert_eq!(find(&base, "zoomOut").reason.as_deref(), Some("at minScale"));
        assert_eq!(find(&base, "pan").reason.as_deref(), Some("viewport fits without pan"));
        assert_eq!(find(&base, "resetZoom").reason.as_deref(), Some("already at baseline viewport"));

        memory.scale = 2.0;
        memory.state = STATE_ZOOMED_INTERACTIVE.to_string();
        let zoomed = viewport_zoom_pan_enabled_ops_chips()
            .run(
                &DEFAULT_VIEWPORT_ZOOM_PAN_COLD_POLICY,
                ViewportZoomPanEnabledOpsRequest { memory: memory.clone() },
            )
            .unwrap();
        assert!(find(&zoomed, "pan").enabled);
        assert!(find(&zoomed, "zoomOut").enabled);
        assert!(find(&zoomed, "resetZoom").enabled);

        memory.state = STATE_PIP_LOCKED.to_string();
        let pip = viewport_zoom_pan_enabled_ops_chips()
            .run(
                &DEFAULT_VIEWPORT_ZOOM_PAN_COLD_POLICY,
                ViewportZoomPanEnabledOpsRequest { memory },
            )
            .unwrap();
        assert_eq!(find(&pip, "zoomIn").reason.as_deref(), Some("locked in PiP"));
        assert_eq!(find(&pip, "switchDisplayMode").reason.as_deref(), Some("locked in PiP"));
    }

    #[test]
    fn zoom_pan_ime_display_mode_and_pip_transitions_match_ts_contract() {
        let mut zoom = event("ZOOM_TO");
        zoom.scale = Some(10.0);
        let out = run(initial(100.0), zoom, 200.0);
        let memory = out.memory;
        assert_eq!(out.refused_reason, None);
        assert_eq!(memory.scale, 4.0);
        assert_eq!(memory.state, STATE_ZOOMED_INTERACTIVE);
        assert_eq!(memory.entered_state_at_ms, 200.0);

        let mut pan = event("PAN_BY");
        pan.delta_x = Some(500.0);
        pan.delta_y = Some(-500.0);
        pan.max_pan_x = Some(120.0);
        pan.max_pan_y = Some(80.0);
        let panned = run(memory.clone(), pan, 300.0);
        assert_eq!(panned.memory.pan_x, 120.0);
        assert_eq!(panned.memory.pan_y, -80.0);
        assert_eq!(panned.memory.entered_state_at_ms, 200.0);

        let mut lift = event("IME_LIFT_CHANGED");
        lift.ime_lift_px = Some(42.6);
        let lifted = run(panned.memory.clone(), lift, 400.0);
        assert_eq!(lifted.memory.ime_lift_px, 43.0);
        assert_eq!(lifted.memory.state, STATE_IME_LIFTED);

        let mut mode = event("SET_DISPLAY_MODE");
        mode.mode = Some(DISPLAY_MODE_FILL.to_string());
        let fill = run(lifted.memory.clone(), mode, 500.0);
        assert_eq!(fill.memory.display_mode, DISPLAY_MODE_FILL);
        assert_eq!(fill.memory.scale, 1.0);
        assert_eq!(fill.memory.pan_x, 0.0);
        assert_eq!(fill.memory.state, STATE_IME_LIFTED);

        let reset = run(fill.memory.clone(), event("RESET_VIEWPORT"), 600.0);
        assert_eq!(reset.memory.scale, 1.0);
        assert_eq!(reset.memory.state, STATE_IME_LIFTED);

        let mut pip_on = event("SET_PIP");
        pip_on.active = Some(true);
        let pip = run(reset.memory.clone(), pip_on, 700.0);
        assert_eq!(pip.memory.state, STATE_PIP_LOCKED);
        assert_eq!(pip.memory.scale, 1.0);

        let mut blocked_zoom = event("ZOOM_TO");
        blocked_zoom.scale = Some(3.0);
        let blocked = run(pip.memory.clone(), blocked_zoom, 800.0);
        assert_eq!(blocked.refused_reason.as_deref(), Some("viewport locked in PiP"));
        assert_eq!(blocked.memory, pip.memory);

        let mut pip_off = event("SET_PIP");
        pip_off.active = Some(false);
        let restored = run(pip.memory.clone(), pip_off, 900.0);
        assert_eq!(restored.memory.state, STATE_IME_LIFTED);
        assert_eq!(restored.memory.entered_state_at_ms, 900.0);
    }

    #[test]
    fn pan_refused_at_baseline_fit_and_unknown_event_refused_without_mutation() {
        let mut pan = event("PAN_BY");
        pan.delta_x = Some(10.0);
        pan.delta_y = Some(10.0);
        pan.max_pan_x = Some(100.0);
        pan.max_pan_y = Some(100.0);
        let refused = run(initial(100.0), pan, 200.0);
        assert_eq!(refused.refused_reason.as_deref(), Some("pan disabled at baseline fit"));
        assert_eq!(refused.memory, initial(100.0));

        let unknown = run(initial(100.0), event("RESET_VIEWPORT_MISSING"), 200.0);
        assert_eq!(
            unknown.refused_reason.as_deref(),
            Some("event RESET_VIEWPORT_MISSING refused in state FIT_WIDTH_CENTERED")
        );
        assert_eq!(unknown.memory, initial(100.0));
    }

