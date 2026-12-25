
    use super::*;
    use serde_json::json;

    #[test]
    fn filters_and_stably_sorts_share_actions() {
        let outcome = connection_share_normalize_actions_chips()
            .run(
                &DEFAULT_CONNECTION_SHARE_COLD_POLICY,
                ConnectionShareNormalizeActionsRequest {
                    quick_actions: json!([
                        { "id": "qa-2", "label": " pwd ", "sequence": "pwd\r", "order": 1 },
                        { "id": "", "label": "skip", "sequence": "", "order": 0 },
                        { "id": "qa-1", "label": "ls", "sequence": "ls\r", "order": 0 },
                        { "id": "qa-3", "label": "same", "sequence": "", "order": 1 },
                        { "id": "qa-bad", "label": "bad", "sequence": "", "order": "nope" }
                    ]),
                    shortcut_actions: json!([
                        { "id": "sc-2", "label": "Enter", "sequence": "\r", "order": 2, "row": "top-scroll" },
                        { "id": "sc-bad", "label": "Bad", "sequence": "", "order": 1, "row": "middle" },
                        { "id": "sc-1", "label": "Ctrl+C", "sequence": "\u{0003}", "order": 1, "row": "bottom-scroll" }
                    ]),
                },
            )
            .unwrap();
        assert_eq!(
            outcome.quick_actions,
            vec![
                ConnectionShareQuickAction { id: "qa-1".into(), label: "ls".into(), sequence: "ls\r".into(), order: 0.0 },
                ConnectionShareQuickAction { id: "qa-2".into(), label: "pwd".into(), sequence: "pwd\r".into(), order: 1.0 },
                ConnectionShareQuickAction { id: "qa-3".into(), label: "same".into(), sequence: "".into(), order: 1.0 },
            ]
        );
        assert_eq!(outcome.shortcut_actions.len(), 2);
        assert_eq!(outcome.shortcut_actions[0].id, "sc-1");
        assert_eq!(outcome.shortcut_actions[1].id, "sc-2");
    }

    #[test]
    fn normalizes_host_fields_and_drops_sensitive_fields() {
        let outcome = connection_share_normalize_host_chips()
            .run(
                &DEFAULT_CONNECTION_SHARE_COLD_POLICY,
                ConnectionShareNormalizeHostRequest {
                    candidate: json!({
                        "name": " Mac Studio ",
                        "bridgeHost": "ignored",
                        "bridgePort": 1,
                        "relayHostId": " daemon-a ",
                        "relayDeviceId": " device-a ",
                        "tailscaleHost": " mac.tailnet.ts.net ",
                        "sessionName": " main ",
                        "authToken": " token-a ",
                        "transportMode": "webrtc",
                        "authType": "key",
                        "password": "must-not-export",
                        "privateKey": "must-not-export",
                        "tags": [" work ", "", 12],
                        "pinned": true,
                        "autoCommand": " tmux attach -t main ",
                        "lastConnected": 123
                    }),
                    bridge_host: "100.127.23.27".into(),
                    bridge_port: 40807,
                },
            )
            .unwrap();
        assert!(outcome.valid);
        let host = outcome.host.unwrap();
        assert_eq!(host.name, "Mac Studio");
        assert_eq!(host.bridge_host, "100.127.23.27");
        assert_eq!(host.bridge_port, 40807);
        assert_eq!(host.daemon_host_id.as_deref(), Some("daemon-a"));
        assert_eq!(host.relay_device_id.as_deref(), Some("device-a"));
        assert_eq!(host.tags, vec!["work".to_string()]);
        assert_eq!(host.transport_mode, "webrtc");
        assert_eq!(host.auth_type, "password");
        assert!(host.pinned);
    }

    #[test]
    fn rejects_host_without_required_identity() {
        let outcome = connection_share_normalize_host_chips()
            .run(
                &DEFAULT_CONNECTION_SHARE_COLD_POLICY,
                ConnectionShareNormalizeHostRequest {
                    candidate: json!({ "name": "", "bridgeHost": "" }),
                    bridge_host: "".into(),
                    bridge_port: 3333,
                },
            )
            .unwrap();
        assert!(!outcome.valid);
        assert!(outcome.host.is_none());
    }

