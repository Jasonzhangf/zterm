
    use super::*;

    #[test]
    fn handles_mux_hello_and_ping_and_list_sessions() {
        let pty = Arc::new(PtyManager::new().expect("pty"));
        let mut mux = MuxConnectionState::new("test-host".to_string(), pty);

        let ready = mux.handle_text(r#"{"type":"mux-hello","payload":{"version":1,"clientInstanceId":"c1"}}"#);
        assert_eq!(ready.len(), 1);
        assert!(ready[0].text.contains("mux-ready"));
        assert!(ready[0].text.contains("test-host"));

        let pong = mux.handle_text(r#"{"type":"mux-ping","payload":{"sentAt":123}}"#);
        assert_eq!(pong.len(), 1);
        assert!(pong[0].text.contains("mux-pong"));

        let sessions = mux.handle_text(r#"{"type":"mux-target-message","payload":{"requestId":"r1","message":{"type":"list-sessions"}}}"#);
        assert_eq!(sessions.len(), 2);
        assert!(sessions[0].text.contains("main"));

        let opened = mux.handle_text(r#"{"type":"mux-channel-open","payload":{"channelId":"c1","sessionName":"main","cols":52,"rows":24,"widthMode":"adaptive-phone","bodySubscribed":true}}"#);
        assert!(opened.iter().any(|f| f.text.contains("mux-channel-opened")));
        let resized = mux.handle_text(r#"{"type":"mux-channel-message","payload":{"channelId":"c1","message":{"type":"resize","payload":{"cols":60,"rows":30,"widthMode":"adaptive-phone"}}}}"#);
        assert!(resized.is_empty());
        let released = mux.handle_text(r#"{"type":"mux-channel-message","payload":{"channelId":"c1","message":{"type":"resize","payload":{"widthMode":"mirror-fixed"}}}}"#);
        assert!(released.is_empty());
        let paused = mux.handle_text(r#"{"type":"mux-channel-message","payload":{"channelId":"c1","message":{"type":"body-subscription","payload":{"subscribed":false}}}}"#);
        assert!(paused.is_empty());
    }

    #[test]
    fn splits_oversized_buffer_sync_into_contiguous_48k_chunks() {
        let pty = Arc::new(PtyManager::new().expect("pty"));
        let mux = MuxConnectionState::new("test-host".to_string(), pty);
        let lines = (0..180usize)
            .map(|idx| crate::operators::pty::CompactIndexedLine {
                i: idx,
                t: "中".repeat(250),
                w: vec![2; 250],
                s: vec![(0, 500, crate::operators::ansi::encode_truecolor(120, 180, 240), 256, 1)],
            })
            .collect();
        let snap = crate::operators::pty::BufferSnapshot {
            revision: 7,
            start_index: 0,
            end_index: 180,
            available_start_index: 0,
            available_end_index: 180,
            cols: 500,
            rows: 40,
            cursor_keys_app: false,
            cursor: crate::operators::pty::CursorState {
                row_index: 39,
                col: 0,
                visible: true,
            },
            lines,
        };
        let frames = mux.build_buffer_sync_frames("c1", &snap);
        assert!(frames.len() > 2, "expected > 2 chunks, got {}", frames.len());
        let mut covered_start = 0usize;
        for (idx, frame) in frames.iter().enumerate() {
            assert!(frame.text.len() <= MAX_BUFFER_SYNC_BYTES + 1024);
            let parsed: Value = serde_json::from_str(&frame.text).unwrap();
            let payload = &parsed["payload"]["message"]["payload"];
            assert_eq!(payload["frameChunkIndex"].as_u64(), Some(idx as u64));
            assert_eq!(payload["frameChunkCount"].as_u64(), Some(frames.len() as u64));
            assert_eq!(payload["startIndex"].as_u64(), Some(covered_start as u64));
            covered_start = payload["endIndex"].as_u64().unwrap() as usize;
        }
        assert_eq!(covered_start, 180);
    }

    #[test]
    fn outbound_frame_clone_shares_arc_and_handle_value_matches_handle_text() {
        let f1 = OutboundFrame::new(false, r#"{"type":"mux-pong"}"#);
        let f2 = f1.clone();
        assert!(Arc::ptr_eq(&f1.text, &f2.text));

        let pty = Arc::new(PtyManager::new().expect("pty"));
        let mut mux_text = MuxConnectionState::new("host-a".to_string(), Arc::clone(&pty));
        let mut mux_val = MuxConnectionState::new("host-a".to_string(), pty);
        let raw = r#"{"type":"mux-hello","payload":{"version":1,"clientInstanceId":"c1"}}"#;
        let parsed: Value = serde_json::from_str(raw).unwrap();
        let r1 = mux_text.handle_text(raw);
        let r2 = mux_val.handle_value(&parsed);
        assert_eq!(r1.len(), r2.len());
        assert_eq!(r1[0].text.as_ref(), r2[0].text.as_ref());
    }

    #[test]
    fn protocol_decision_tables_and_circuits_cover_every_row() {
        let route_insp = route_frame_inspection();
        assert_eq!(route_insp.graph.id, "daemon.protocol.route_frame");
        let width_insp = adaptive_width_inspection();
        assert_eq!(width_insp.graph.id, "daemon.protocol.adaptive_width_plan");

        for row in MUX_OUTER_FRAME_RULES {
            let resolved = route_mux_frame_pipeline()
                .run(
                    &DEFAULT_MUX_PROTOCOL_POLICY,
                    MuxRouteInput {
                        outer_type: row.0,
                        inner_type: "",
                    },
                )
                .unwrap();
            match row.1 {
                MuxOuterFrameKind::TargetMessage | MuxOuterFrameKind::ChannelMessage => {
                    assert_eq!(resolved, MuxResolvedRoute::Ignore);
                }
                other => assert_eq!(resolved, MuxResolvedRoute::Outer(other)),
            }
        }
        for row in MUX_TARGET_MESSAGE_RULES {
            let resolved = route_mux_frame_pipeline()
                .run(
                    &DEFAULT_MUX_PROTOCOL_POLICY,
                    MuxRouteInput {
                        outer_type: "mux-target-message",
                        inner_type: row.inner_type,
                    },
                )
                .unwrap();
            assert_eq!(
                resolved,
                MuxResolvedRoute::Target {
                    kind: row.kind,
                    error_code: row.error_code,
                    bulk: row.bulk,
                }
            );
        }
        for row in MUX_CHANNEL_MESSAGE_RULES {
            let resolved = route_mux_frame_pipeline()
                .run(
                    &DEFAULT_MUX_PROTOCOL_POLICY,
                    MuxRouteInput {
                        outer_type: "mux-channel-message",
                        inner_type: row.0,
                    },
                )
                .unwrap();
            assert_eq!(resolved, MuxResolvedRoute::Channel(row.1));
        }
        assert_eq!(
            adaptive_width_pipeline()
                .run(
                    &DEFAULT_MUX_PROTOCOL_POLICY,
                    AdaptiveWidthInput {
                        width_mode: "adaptive-phone",
                        body_subscribed: true,
                        cols: Some(80),
                    }
                )
                .unwrap(),
            AdaptiveWidthPlan { action: AdaptiveWidthAction::Acquire, cols: Some(80) }
        );
        assert_eq!(
            adaptive_width_pipeline()
                .run(
                    &DEFAULT_MUX_PROTOCOL_POLICY,
                    AdaptiveWidthInput {
                        width_mode: "adaptive-phone",
                        body_subscribed: true,
                        cols: Some(12),
                    }
                )
                .unwrap(),
            AdaptiveWidthPlan { action: AdaptiveWidthAction::Noop, cols: None }
        );
        assert_eq!(
            adaptive_width_pipeline()
                .run(
                    &DEFAULT_MUX_PROTOCOL_POLICY,
                    AdaptiveWidthInput {
                        width_mode: "mirror-fixed",
                        body_subscribed: true,
                        cols: Some(80),
                    }
                )
                .unwrap()
                .action,
            AdaptiveWidthAction::Release
        );
        assert_eq!(
            adaptive_width_pipeline()
                .run(
                    &DEFAULT_MUX_PROTOCOL_POLICY,
                    AdaptiveWidthInput {
                        width_mode: "adaptive-phone",
                        body_subscribed: false,
                        cols: Some(80),
                    }
                )
                .unwrap()
                .action,
            AdaptiveWidthAction::Release
        );

        assert_eq!(decide_channel_open_outcome(true, false, true), ChannelOpenOutcome::RejectIdentityMismatch);
        assert_eq!(decide_channel_open_outcome(false, false, false), ChannelOpenOutcome::RejectSessionNotFound);
        assert_eq!(decide_channel_open_outcome(false, false, true), ChannelOpenOutcome::OpenSession);

        let wrapped_ch = wrap_mux_envelope(Some("ch-1"), json!({ "type": "ping" }));
        let (lane, inner) = unwrap_mux_envelope(&wrapped_ch);
        assert_eq!(lane, MuxReplyLane::Channel("ch-1".into()));
        assert_eq!(inner.unwrap()["type"], "ping");
        let wrapped_tg = wrap_mux_envelope(None, json!({ "type": "pong" }));
        let (lane, inner) = unwrap_mux_envelope(&wrapped_tg);
        assert_eq!(lane, MuxReplyLane::Target);
        assert_eq!(inner.unwrap()["type"], "pong");
    }

