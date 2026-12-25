
    use super::*;
    use pipeline_runtime::ontology::CompositeChip;
    fn eval(c: &impl CompositeChip<AndroidSessionColdPolicy, SessionValueRequest, Value>, table: Value, input: Value) -> Value {
        c.run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, SessionValueRequest { table, input }).unwrap_or_else(|e| panic!("{e}"))
    }
    #[test]
    fn session_chips_match_basic_tables() {
        let out = eval(&android_session_session_live_buffer_admission_chips(), json!([{"isActiveOrLive": true, "sessionExists": true, "hasLocalWindow": true, "action": "admit", "accepted": true}]), json!({"isActiveOrLive": true, "sessionExists": true, "hasLocalWindow": true}));
        assert_eq!(out["accepted"], json!(true));
        let out = eval(&android_session_remote_window_media_ice_route_chips(), json!([{"isExplicitRelayPolicy": true, "isRtcDirectPath": false, "isExplicitAllPolicy": false, "isRtcRelayPath": false, "routeKey": "relay"}]), json!({"requestedIcePolicy": "relay"}));
        assert_eq!(out, json!("relay"));
    }

