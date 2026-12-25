
    use super::*;
    use pipeline_runtime::ontology::CompositeChip;

    fn eval<I, O>(chip: &impl CompositeChip<AndroidTraversalRelayColdPolicy, I, O>, input: I) -> O {
        chip.run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, input)
            .unwrap_or_else(|error| panic!("circuit failed: {error}"))
    }

    #[test]
    fn relay_server_circuits_route_tables() {
        let auth = eval(
            &android_relay_http_auth_gate_chips(),
            RelayValueRequest {
                table: vec![json!({"isOptionsPreflight": true, "action": "respond-options-204"})],
                input: json!({"method": "OPTIONS", "matchedAuthMode": null, "hasBodySchema": false}),
            },
        );
        assert_eq!(auth, json!("respond-options-204"));

        let range = eval(
            &android_relay_update_static_serve_chips(),
            RelayValueRequest {
                table: vec![json!({"fileExists": true, "hasApplicableRange": true, "rangeValid": true, "action": "serve-partial-206", "statusCode": 206})],
                input: json!({"method": "GET", "fileExists": true, "totalSize": 100, "rangeHeader": "bytes=10-19"}),
            },
        );
        assert_eq!(range["statusCode"], json!(206));
        assert_eq!(range["rangeStart"], json!(10));

        let signal = eval(
            &android_relay_client_signal_forward_chips(),
            RelayValueRequest {
                table: vec![json!({"isCloseSignal": true, "isHostSocketOpen": true, "action": "forward-and-close-peer", "forwardToHost": true, "closePeerAfterForward": true})],
                input: json!({"messageType": "rtc-close", "isHostSocketOpen": true}),
            },
        );
        assert_eq!(signal["action"], json!("forward-and-close-peer"));
    }

    #[test]
    fn relay_store_circuits_route_tables() {
        let challenge = eval(
            &android_relay_store_challenge_consume_chips(),
            RelayValueRequest {
                table: vec![json!({"challengeExists": true, "isExpired": true, "disposition": "reject-expired", "deleteStoredChallenge": true, "errorStatus": 410, "errorCode": "challenge_expired", "errorMessage": "machine challenge has expired"})],
                input: json!({"storedChallenge": {"challenge": "abc", "expiresAt": "2026-01-01T00:00:00.000Z"}, "providedChallengeValue": "abc", "nowMs": 1767225600001i64}),
            },
        );
        assert_eq!(challenge["disposition"], json!("reject-expired"));

        let retention = eval(
            &android_relay_store_token_retention_chips(),
            RelayValueRequest {
                table: vec![json!({"quotaPositive": true, "exceedsQuota": true, "action": "prune-oldest-to-quota"})],
                input: json!({"bucketLength": 5, "maxPerUser": 3}),
            },
        );
        assert_eq!(retention, json!({"action": "prune-oldest-to-quota", "retainCount": 3}));
    }

