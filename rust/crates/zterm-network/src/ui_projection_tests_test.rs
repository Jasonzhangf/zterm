
    use super::*;

    fn op(name: &str, enabled: bool) -> UiProjectionEnabledOpInput {
        UiProjectionEnabledOpInput {
            op: name.to_string(),
            enabled,
        }
    }

    #[test]
    fn projects_ota_button_label_tone_and_enabled_action() {
        let initial = UiProjectionOtaButtonRequest {
            state: "IDLE".to_string(),
            current_version: "0.1.0.51".to_string(),
            available_version: None,
            download_percent: 0.0,
            error_message: None,
            progress_label: None,
            ops: vec![op("check", true)],
        };
        let view = ui_projection_ota_button_chips()
            .run(&DEFAULT_UI_PROJECTION_COLD_POLICY, initial)
            .unwrap();
        assert_eq!(view.label, "检查更新 v0.1.0.51");
        assert_eq!(view.action, "check");
        assert_eq!(view.tone, "neutral");
        assert!(!view.disabled);

        let available = UiProjectionOtaButtonRequest {
            state: "UPDATE_AVAILABLE".to_string(),
            current_version: "0.1.0.51".to_string(),
            available_version: Some("0.1.0.52".to_string()),
            download_percent: 0.0,
            error_message: None,
            progress_label: None,
            ops: vec![op("downloadAndInstall", true)],
        };
        let update = ui_projection_ota_button_chips()
            .run(&DEFAULT_UI_PROJECTION_COLD_POLICY, available)
            .unwrap();
        assert_eq!(update.label, "⬆ 升级 0.1.0.52");
        assert_eq!(update.action, "downloadAndInstall");
        assert_eq!(update.tone, "info");

        let checking = UiProjectionOtaButtonRequest {
            state: "CHECKING".to_string(),
            current_version: "0.1.0.51".to_string(),
            available_version: None,
            download_percent: 0.0,
            error_message: None,
            progress_label: None,
            ops: vec![op("check", true)],
        };
        let busy = ui_projection_ota_button_chips()
            .run(&DEFAULT_UI_PROJECTION_COLD_POLICY, checking)
            .unwrap();
        assert_eq!(busy.label, "检查中…");
        assert!(busy.disabled);
        assert_eq!(busy.action, "none");
    }

    #[test]
    fn projects_route_stream_viewport_and_file_transfer_views() {
        let route = ui_projection_network_route_chips()
            .run(
                &DEFAULT_UI_PROJECTION_COLD_POLICY,
                UiProjectionNetworkRouteRequest {
                    state: "FALLBACK_RELAY".to_string(),
                },
            )
            .unwrap();
        assert!(route.is_fallback_relay);
        assert_eq!(route.badge_label, "Relay 兜底（30s 自动回切）");

        let stream = ui_projection_stream_lifecycle_chips()
            .run(
                &DEFAULT_UI_PROJECTION_COLD_POLICY,
                UiProjectionStreamLifecycleRequest {
                    state: "OCCUPIED".to_string(),
                    error_message: Some("busy".to_string()),
                    ops: vec![op("takeover", true), op("retry", false)],
                },
            )
            .unwrap();
        assert_eq!(stream.status_label, "busy");
        assert!(stream.show_takeover_button);
        assert!(!stream.show_retry_button);

        let viewport = ui_projection_viewport_zoom_chips()
            .run(
                &DEFAULT_UI_PROJECTION_COLD_POLICY,
                UiProjectionViewportZoomRequest {
                    state: "ZOOMED_INTERACTIVE".to_string(),
                    ops: vec![op("pan", true), op("resetZoom", true)],
                },
            )
            .unwrap();
        assert_eq!(viewport.mode_label, "缩放浏览");
        assert!(viewport.can_pan);
        assert!(viewport.can_reset_zoom);
        assert!(!viewport.can_switch_mode);

        let transfer = ui_projection_file_transfer_chips()
            .run(
                &DEFAULT_UI_PROJECTION_COLD_POLICY,
                UiProjectionFileTransferRequest {
                    state: "PAUSED".to_string(),
                    ops: vec![op("resume", true)],
                },
            )
            .unwrap();
        assert_eq!(transfer.status_label, "已暂停");
        assert_eq!(transfer.tone, "warning");
        assert!(transfer.can_resume);
        assert!(!transfer.can_retry);
    }

    #[test]
    fn projects_transport_status_and_session_runtime_capabilities() {
        let status = ui_projection_transport_session_status_chips()
            .run(
                &DEFAULT_UI_PROJECTION_COLD_POLICY,
                UiProjectionTransportSessionStatusRequest {
                    status: "connected".to_string(),
                },
            )
            .unwrap();
        assert_eq!(status.label, "connected");
        assert_eq!(status.tone, "success");

        let connected = ui_projection_session_runtime_capability_chips()
            .run(
                &DEFAULT_UI_PROJECTION_COLD_POLICY,
                UiProjectionSessionRuntimeCapabilityRequest {
                    state: Some("connected".to_string()),
                },
            )
            .unwrap();
        assert!(connected.can_sync_buffer_over_transport);
        assert!(connected.is_open_entry);
        assert!(connected.can_send_connected_control);
        assert_eq!(connected.tui_connection_state, "connected");

        let missing = ui_projection_session_runtime_capability_chips()
            .run(
                &DEFAULT_UI_PROJECTION_COLD_POLICY,
                UiProjectionSessionRuntimeCapabilityRequest { state: None },
            )
            .unwrap();
        assert!(!missing.can_sync_buffer_over_transport);
        assert!(!missing.is_open_entry);
        assert!(!missing.can_send_connected_control);
        assert_eq!(missing.tui_connection_state, "disconnected");
    }

