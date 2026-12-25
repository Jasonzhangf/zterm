
    use super::*;

    fn initial(now_ms: f64) -> VideoRenderPipelineMemory {
        initial_video_render_pipeline_memory(now_ms)
    }

    fn event(event_type: &str) -> VideoRenderPipelineEventInput {
        VideoRenderPipelineEventInput {
            event_type: event_type.to_string(),
            has_frozen_frame: None,
            width: None,
            height: None,
            presented_frames: None,
            message: None,
        }
    }

    fn run(
        memory: VideoRenderPipelineMemory,
        event: VideoRenderPipelineEventInput,
        now_ms: f64,
    ) -> VideoRenderPipelineTransitionOutcome {
        video_render_pipeline_transition_chips()
            .run(
                &DEFAULT_VIDEO_RENDER_PIPELINE_COLD_POLICY,
                VideoRenderPipelineTransitionRequest {
                    memory,
                    event,
                    ctx: VideoRenderPipelineEvalContext { now_ms },
                },
            )
            .unwrap()
    }

    #[test]
    fn enabled_ops_project_live_focus_overview_frozen_and_clear_surface() {
        let idle = initial(100.0);
        let ops = video_render_pipeline_enabled_ops_chips()
            .run(
                &DEFAULT_VIDEO_RENDER_PIPELINE_COLD_POLICY,
                VideoRenderPipelineEnabledOpsRequest { memory: idle },
            )
            .unwrap();
        let find = |entries: &VideoRenderPipelineEnabledOpsOutcome, op: &str| {
            entries.operations.iter().find(|entry| entry.op == op).unwrap().clone()
        };
        assert_eq!(
            find(&ops, "paintLiveFocus").reason.as_deref(),
            Some("live focus inactive in IDLE")
        );
        assert_eq!(
            find(&ops, "clearSurface").reason.as_deref(),
            Some("already IDLE")
        );

        let mut frozen = initial(100.0);
        frozen.state = STATE_RENDERING_FROZEN_PLACEHOLDER.to_string();
        frozen.has_frozen_frame = false;
        let frozen_ops = video_render_pipeline_enabled_ops_chips()
            .run(
                &DEFAULT_VIDEO_RENDER_PIPELINE_COLD_POLICY,
                VideoRenderPipelineEnabledOpsRequest { memory: frozen.clone() },
            )
            .unwrap();
        assert_eq!(
            find(&frozen_ops, "showFrozenPlaceholder").reason.as_deref(),
            Some("frozen frame unavailable in RENDERING_FROZEN_PLACEHOLDER")
        );
        assert!(find(&frozen_ops, "clearSurface").enabled);

        frozen.has_frozen_frame = true;
        let frozen_ready = video_render_pipeline_enabled_ops_chips()
            .run(
                &DEFAULT_VIDEO_RENDER_PIPELINE_COLD_POLICY,
                VideoRenderPipelineEnabledOpsRequest { memory: frozen },
            )
            .unwrap();
        assert!(find(&frozen_ready, "showFrozenPlaceholder").enabled);
    }

    #[test]
    fn transitions_cover_attach_decode_reconnect_fail_and_detach() {
        let idle = initial(100.0);
        let mut attach = event("ATTACH_STREAM");
        attach.has_frozen_frame = Some(false);
        let awaiting = run(idle.clone(), attach.clone(), 200.0);
        assert_eq!(awaiting.memory.state, STATE_AWAITING_FIRST_FRAME);
        assert_eq!(awaiting.memory.entered_state_at_ms, 200.0);
        assert_eq!(awaiting.refused_reason, None);

        let mut invalid = event("LIVE_FRAME_DECODED");
        invalid.width = Some(0.0);
        invalid.height = Some(20.0);
        invalid.presented_frames = Some(1.0);
        let refused = run(awaiting.memory.clone(), invalid, 300.0);
        assert_eq!(
            refused.refused_reason.as_deref(),
            Some("invalid decoded frame dimensions")
        );
        assert_eq!(refused.memory, awaiting.memory);

        let mut valid = event("LIVE_FRAME_DECODED");
        valid.width = Some(1504.0);
        valid.height = Some(1670.0);
        valid.presented_frames = Some(1.0);
        let live = run(awaiting.memory.clone(), valid, 310.0);
        assert_eq!(live.memory.state, STATE_RENDERING_LIVE_FOCUS);
        assert_eq!(live.memory.decoded_width, 1504.0);
        assert_eq!(live.memory.decoded_height, 1670.0);
        assert!(live.memory.has_frozen_frame);
        assert_eq!(live.memory.entered_state_at_ms, 310.0);

        let mut valid_again = event("LIVE_FRAME_DECODED");
        valid_again.width = Some(100.0);
        valid_again.height = Some(100.0);
        valid_again.presented_frames = Some(2.0);
        let live_same_state = run(live.memory.clone(), valid_again, 400.0);
        assert_eq!(live_same_state.memory.state, STATE_RENDERING_LIVE_FOCUS);
        assert_eq!(live_same_state.memory.entered_state_at_ms, 310.0);

        let reconnecting = run(live.memory.clone(), event("STREAM_RECONNECTING"), 500.0);
        assert_eq!(reconnecting.memory.state, STATE_RENDERING_FROZEN_PLACEHOLDER);
        assert_eq!(reconnecting.memory.entered_state_at_ms, 500.0);

        let mut failed = event("RENDER_FAILED");
        failed.message = Some("decode failure".to_string());
        let error = run(reconnecting.memory.clone(), failed, 600.0);
        assert_eq!(error.memory.state, STATE_RENDER_ERROR);
        assert_eq!(error.memory.last_error.as_deref(), Some("decode failure"));

        let mut attach_frozen = event("ATTACH_STREAM");
        attach_frozen.has_frozen_frame = Some(true);
        let reattached = run(error.memory.clone(), attach_frozen, 650.0);
        assert_eq!(reattached.memory.state, STATE_RENDERING_FROZEN_PLACEHOLDER);
        assert_eq!(reattached.memory.last_error, None);

        let detached = run(reattached.memory.clone(), event("DETACH_STREAM"), 700.0);
        assert_eq!(detached.memory.state, STATE_IDLE);
        assert_eq!(detached.memory.decoded_width, 0.0);
        assert!(!detached.memory.has_frozen_frame);
        assert_eq!(detached.memory.entered_state_at_ms, 700.0);
    }

    #[test]
    fn refuses_enter_overview_and_reconnect_from_idle() {
        let idle = initial(100.0);
        let overview = run(idle.clone(), event("ENTER_OVERVIEW_CROP"), 200.0);
        assert_eq!(
            overview.refused_reason.as_deref(),
            Some("cannot enter overview crop in IDLE")
        );
        assert_eq!(overview.memory, idle);
        let reconnect = run(idle.clone(), event("STREAM_RECONNECTING"), 300.0);
        assert_eq!(reconnect.refused_reason.as_deref(), Some("already IDLE"));
        assert_eq!(reconnect.memory, idle);
    }

    #[test]
    fn derive_state_matches_ts_priority_order() {
        let derive = |request: VideoRenderPipelineDeriveStateRequest| {
            video_render_pipeline_derive_state_chips()
                .run(&DEFAULT_VIDEO_RENDER_PIPELINE_COLD_POLICY, request)
                .unwrap()
                .state
        };
        let base = |status: &str| VideoRenderPipelineDeriveStateRequest {
            stream_started: true,
            receiver_attached: true,
            stream_status: status.to_string(),
            overview_crop_visible: false,
            has_decoded_frame: false,
            frozen_frame_available: false,
        };
        assert_eq!(derive(base("error")), STATE_RENDER_ERROR);
        let mut with_frozen = base("error");
        with_frozen.frozen_frame_available = true;
        assert_eq!(derive(with_frozen), STATE_RENDERING_FROZEN_PLACEHOLDER);
        let mut not_started = base("connected");
        not_started.stream_started = false;
        assert_eq!(derive(not_started.clone()), STATE_IDLE);
        not_started.frozen_frame_available = true;
        assert_eq!(derive(not_started), STATE_RENDERING_FROZEN_PLACEHOLDER);
        let mut overview = base("connected");
        overview.overview_crop_visible = true;
        assert_eq!(derive(overview), STATE_RENDERING_OVERVIEW_CROP);
        let mut decoded = base("connected");
        decoded.has_decoded_frame = true;
        assert_eq!(derive(decoded), STATE_RENDERING_LIVE_FOCUS);
        assert_eq!(derive(base("connected")), STATE_AWAITING_FIRST_FRAME);
        let mut detached = base("connected");
        detached.receiver_attached = false;
        assert_eq!(derive(detached), STATE_IDLE);
    }

