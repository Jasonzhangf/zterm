
    use super::*;

    #[test]
    fn ws_transport_decision_tables_and_circuits_cover_every_row() {
        assert_eq!(ws_auth_inspection().graph.id, "daemon.ws.auth_and_route");
        assert_eq!(ws_dispatch_inbound_inspection().graph.id, "daemon.ws.dispatch_inbound");

        for row in WS_AUTH_DECISION_RULES {
            let expected_token = if row.expected_empty == Some(true) { "" } else { "secret" };
            let auth_header = if row.bearer_matches == Some(true) { Some("Bearer secret") } else { None };
            let query_token = if row.query_matches == Some(true) { Some("secret") } else { None };
            let decision = ws_auth_pipeline()
                .run(
                    &DEFAULT_WS_TRANSPORT_POLICY,
                    WsAuthInput { auth_header, query_token, expected_token },
                )
                .unwrap();
            assert_eq!(decision, row.decision);
        }

        let cases = [
            ("remote-window-targets-request", WsInnerDispatchRoute::CatalogTargets),
            ("remote-window-unlock-status-request", WsInnerDispatchRoute::Unlock),
            ("remote-window-unlock-request", WsInnerDispatchRoute::Unlock),
            ("diagnostics-report-upload", WsInnerDispatchRoute::DiagnosticsUpload),
            ("pending-attachments-query", WsInnerDispatchRoute::Delivery),
            ("file-upload-start", WsInnerDispatchRoute::Transfer),
            ("unknown-custom", WsInnerDispatchRoute::MuxCore),
        ];
        for (inner_type, expected) in cases {
            let actual = ws_dispatch_inbound_pipeline()
                .run(&DEFAULT_WS_TRANSPORT_POLICY, WsInboundInput { inner_type })
                .unwrap();
            assert_eq!(actual, expected, "unexpected route for {inner_type}");
        }

        assert_eq!(resolve_update_content_type("latest.json"), "application/json; charset=utf-8");
        assert_eq!(resolve_update_content_type("app.apk"), "application/vnd.android.package-archive");
        assert_eq!(resolve_update_content_type("blob.bin"), "application/octet-stream");

        for row in HTTP_RANGE_RESPONSE_RULES {
            assert_eq!(resolve_http_range_plan(row.has_range_header, row.range_parsed.unwrap_or(false)), row.plan);
        }

        let target_wrapped = wrap_media_reply(&MuxReplyLane::Target, json!({ "type": "remote-window-answer" }));
        assert_eq!(target_wrapped["type"], "mux-target-message");
        let ch_wrapped = wrap_media_reply(&MuxReplyLane::Channel("c1".into()), json!({ "type": "remote-window-answer" }));
        assert_eq!(ch_wrapped["type"], "mux-channel-message");
        assert_eq!(ch_wrapped["payload"]["channelId"], "c1");
        let atlas_wrapped = wrap_media_reply(
            &MuxReplyLane::Channel("c1".into()),
            json!({ "type": "remote-window-atlas-layout", "payload": { "streamId": "s1" } }),
        );
        assert_eq!(atlas_wrapped["type"], "mux-target-message");
    }

    #[tokio::test]
    async fn handle_updates_file_streams_200_206_and_416() {
        let dir = std::env::temp_dir().join(format!("zterm-ws-updates-{}", uuid::Uuid::new_v4()));
        tokio::fs::create_dir_all(&dir).await.expect("mkdir");
        // Larger than HTTP_STREAM_READ_BYTES (64 KiB) to exercise multi-chunk streaming.
        let mut payload = Vec::with_capacity(150_000);
        for i in 0..150_000usize {
            payload.push((i % 251) as u8);
        }
        let file_path = dir.join("release.apk");
        tokio::fs::write(&file_path, &payload).await.expect("write fixture");

        // 200 Full stream
        let resp_200 = serve_update_file(&dir, "release.apk", &HeaderMap::new()).await;
        assert_eq!(resp_200.status(), StatusCode::OK);
        assert_eq!(
            resp_200.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()),
            Some("application/vnd.android.package-archive")
        );
        assert_eq!(
            resp_200.headers().get(header::ACCEPT_RANGES).and_then(|v| v.to_str().ok()),
            Some("bytes")
        );
        assert_eq!(
            resp_200.headers().get(header::CONTENT_LENGTH).and_then(|v| v.to_str().ok()),
            Some(payload.len().to_string()).as_deref()
        );
        let body_200 = axum::body::to_bytes(resp_200.into_body(), usize::MAX)
            .await
            .expect("collect 200 body");
        assert_eq!(body_200.as_ref(), payload.as_slice());

        // 206 Partial stream across chunk boundary
        let mut range_headers = HeaderMap::new();
        range_headers.insert(header::RANGE, "bytes=1000-70000".parse().unwrap());
        let resp_206 = serve_update_file(&dir, "release.apk", &range_headers).await;
        assert_eq!(resp_206.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            resp_206.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()),
            Some("application/vnd.android.package-archive")
        );
        assert_eq!(
            resp_206.headers().get(header::ACCEPT_RANGES).and_then(|v| v.to_str().ok()),
            Some("bytes")
        );
        assert_eq!(
            resp_206.headers().get(header::CONTENT_RANGE).and_then(|v| v.to_str().ok()),
            Some(format!("bytes 1000-70000/{}", payload.len())).as_deref()
        );
        assert_eq!(
            resp_206.headers().get(header::CONTENT_LENGTH).and_then(|v| v.to_str().ok()),
            Some("69001")
        );
        let body_206 = axum::body::to_bytes(resp_206.into_body(), usize::MAX)
            .await
            .expect("collect 206 body");
        assert_eq!(body_206.as_ref(), &payload[1000..=70000]);

        // 416 Unsatisfiable range
        let mut bad_headers = HeaderMap::new();
        bad_headers.insert(header::RANGE, format!("bytes={}-", payload.len() + 10).parse().unwrap());
        let resp_416 = serve_update_file(&dir, "release.apk", &bad_headers).await;
        assert_eq!(resp_416.status(), StatusCode::RANGE_NOT_SATISFIABLE);
        assert_eq!(
            resp_416.headers().get(header::CONTENT_RANGE).and_then(|v| v.to_str().ok()),
            Some(format!("bytes */{}", payload.len())).as_deref()
        );

        let _ = tokio::fs::remove_dir_all(&dir).await;
    }

    #[tokio::test]
    async fn diagnostics_probe_burst_emits_bounded_zprb_frames() {
        let (pkt, kbps, dur, planned) = clamp_probe_params(Some(99999), Some(999999), Some(10));
        assert_eq!(pkt, 1400);
        assert_eq!(kbps, 20_000);
        assert_eq!(dur, 300);
        assert!(planned >= 1);

        let frame = build_zprb_frame(0x1234_5678, 7, 999, 256);
        assert_eq!(frame.len(), 256);
        assert_eq!(&frame[0..4], b"ZPRB");
        assert_eq!(u32::from_be_bytes([frame[4], frame[5], frame[6], frame[7]]), 0x1234_5678);
        assert_eq!(u32::from_be_bytes([frame[8], frame[9], frame[10], frame[11]]), 7);
        assert_eq!(u64::from_be_bytes([frame[12], frame[13], frame[14], frame[15], frame[16], frame[17], frame[18], frame[19]]), 999);

        let resp = handle_diagnostics_probe_burst_get(Query(ProbeBurstQuery {
            packet_bytes: Some(256),
            target_kbps: Some(1000),
            duration_ms: Some(300),
            probe_id: Some("unit-test".to_string()),
        }))
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers().get("x-zterm-packet-bytes").and_then(|v| v.to_str().ok()),
            Some("256")
        );
        let body = axum::body::to_bytes(resp.into_body(), usize::MAX).await.expect("probe body");
        assert!(body.len() >= 256 && body.len() % 256 == 0);
        assert_eq!(&body[0..4], b"ZPRB");
    }

