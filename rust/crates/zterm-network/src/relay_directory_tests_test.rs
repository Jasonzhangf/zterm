
    use super::*;
    use serde_json::json;

    fn policy() -> &'static RelayDirectoryColdPolicy {
        &DEFAULT_RELAY_DIRECTORY_COLD_POLICY
    }

    #[test]
    fn validates_update_payload_and_reports_exact_errors() {
        let ok = validate_relay_directory_update_outcome(&json!({
            "endpoints": [{
                "id": "lan:192.168.1.20:3333",
                "kind": "lan",
                "host": "192.168.1.20",
                "port": 3333,
                "authRequired": true,
                "lastSeenAt": "2026-07-28T07:00:00.000Z"
            }],
            "publishedAt": "2026-07-28T07:00:00.000Z"
        }));
        assert!(ok.ok);
        assert_eq!(ok.error, None);

        let unknown = validate_relay_directory_update_outcome(&json!({
            "bufferSync": { "sessionId": "main" }
        }));
        assert!(!unknown.ok);
        assert_eq!(unknown.error.as_deref(), Some("unknown control field: bufferSync"));

        let bad_port = validate_relay_directory_update_outcome(&json!({
            "endpoints": [{
                "id": "lan:1",
                "kind": "lan",
                "port": 70_000,
                "authRequired": true,
                "lastSeenAt": "now"
            }]
        }));
        assert_eq!(bad_port.error.as_deref(), Some("endpoint candidate port is invalid"));

        let bad_kind = validate_relay_directory_update_outcome(&json!({
            "endpoints": [{ "id": "x", "kind": "carrier-pigeon", "authRequired": true, "lastSeenAt": "now" }]
        }));
        assert_eq!(
            bad_kind.error.as_deref(),
            Some("unsupported endpoint candidate kind: carrier-pigeon")
        );

        let not_object = validate_relay_directory_update_outcome(&json!([]));
        assert_eq!(not_object.error.as_deref(), Some("relay directory update must be an object"));
    }

    #[test]
    fn normalizes_endpoints_with_fallbacks_and_dedupe() {
        let out = relay_endpoint_candidates(
            policy(),
            &json!([
                { "kind": "unknown", "host": "h" },
                { "id": " lan:1 ", "kind": "lan", "host": " 192.168.1.2 ", "port": 3333.9, "authRequired": false },
                { "id": "lan:1", "kind": "lan", "host": "duplicate" },
                { "kind": "relay-rtc", "wsUrl": " wss://relay ", "port": 0.5 }
            ]),
            "now",
        );
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].id, "lan:1");
        assert_eq!(out[0].port, Some(3333));
        assert_eq!(out[0].host.as_deref(), Some("192.168.1.2"));
        assert!(!out[0].auth_required);
        assert_eq!(out[0].last_seen_at, "now");
        assert_eq!(out[1].id, "relay-rtc:wss://relay");
        assert_eq!(out[1].port, None);
        assert!(out[1].auth_required);
    }

    #[test]
    fn normalizes_sessions_and_apps() {
        let sessions = relay_session_snapshots(
            policy(),
            &json!([
                { "name": " main ", "cwd": "/repo", "updatedAt": "t1" },
                { "name": "main", "title": "dup" },
                { "name": "worker", "collab": { "role": "worker", "displayName": " Bob ", "agentState": " idle " } }
            ]),
            "fallback",
        );
        assert_eq!(sessions.len(), 2);
        assert_eq!(sessions[0].name, "main");
        assert_eq!(sessions[1].collab.as_ref().map(|c| c.display_name.as_str()), Some("Bob"));
        assert_eq!(sessions[1].updated_at, "fallback");

        let apps = relay_registered_apps(
            policy(),
            &json!([
                { "appId": "com.zterm", "instanceId": "i1" },
                { "appId": "com.zterm", "instanceId": "i1", "version": "9.9.9" },
                {
                    "appId": " com.zterm ",
                    "instanceId": " i2 ",
                    "version": " 1.2.3 ",
                    "protocolVersion": 2.7,
                    "status": "busy",
                    "capabilities": [" a ", "a", "", "b"],
                    "metadata": { "build": 7 }
                }
            ]),
            "now",
        );
        assert_eq!(apps.len(), 2);
        assert_eq!(apps[0].version, "0.0.0");
        assert_eq!(apps[0].protocol_version, 1);
        assert_eq!(apps[0].status, "online");
        assert_eq!(apps[1].protocol_version, 2);
        assert_eq!(apps[1].capabilities, vec!["a".to_string(), "b".to_string()]);
        assert!(apps[1].metadata.is_some());
    }

    #[test]
    fn filters_directory_by_app_id() {
        let directory = json!({
            "schemaVersion": 1,
            "user": { "id": "u1", "username": "fan" },
            "devices": [
                {
                    "deviceId": "d1",
                    "daemon": {
                        "hostId": "h1",
                        "apps": [
                            { "appId": "com.zterm", "instanceId": "a" },
                            { "appId": "other", "instanceId": "b" }
                        ]
                    }
                },
                { "deviceId": "d2", "daemon": null }
            ],
            "updatedAt": "now"
        });
        let filtered = relay_filtered_directory(policy(), &directory, Some(&json!(" com.zterm ")));
        let devices = filtered["devices"].as_array().expect("devices");
        assert_eq!(devices.len(), 1);
        assert_eq!(devices[0]["deviceId"], json!("d1"));
        assert_eq!(devices[0]["daemon"]["apps"].as_array().map(Vec::len), Some(1));
        assert_eq!(devices[0]["daemon"]["hostId"], json!("h1"));

        let echoed = relay_filtered_directory(policy(), &directory, Some(&json!("  ")));
        assert_eq!(echoed, directory);
    }

