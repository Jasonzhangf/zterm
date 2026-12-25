
    use super::*;
    use pipeline_runtime::ontology::CompositeChip;

    fn eval<I, O>(chip: &impl CompositeChip<CliAccountClientColdPolicy, I, O>, input: I) -> O {
        chip.run(&DEFAULT_CLI_ACCOUNT_CLIENT_COLD_POLICY, input)
            .unwrap_or_else(|error| panic!("circuit failed: {error}"))
    }

    #[test]
    fn slot_server_error_and_http_action_match_cold_tables() {
        let server = eval(
            &cli_account_client_slot_server_error_chips(),
            CliAccountSlotServerErrorRequest {
                table: vec![
                    CliAccountSlotServerErrorRow {
                        envelope_eligible: true,
                        matched_pair_key: Some("device_cleanup_rejected:409".into()),
                        definitive_rejection: true,
                        resolved_code: Some("device_cleanup_rejected".into()),
                    },
                    CliAccountSlotServerErrorRow {
                        envelope_eligible: true,
                        matched_pair_key: Some("unmatched".into()),
                        definitive_rejection: false,
                        resolved_code: None,
                    },
                ],
                input: CliAccountSlotServerErrorHotInput {
                    is_json_content_type: true,
                    is_error_envelope: true,
                    raw_server_code: Some("device_cleanup_rejected".into()),
                    http_status: 409,
                },
            },
        );
        assert!(server.definitive_rejection);
        assert_eq!(server.resolved_code.as_deref(), Some("device_cleanup_rejected"));

        let action = eval(
            &cli_account_client_slot_http_action_chips(),
            CliAccountSlotHttpActionRequest {
                table: vec![CliAccountSlotHttpActionRow {
                    is_uncertain_slot_write: true,
                    status_bucket: None,
                    action_text: "retry pull".into(),
                }],
                input: CliAccountSlotHttpActionHotInput {
                    stage: "slot-write".into(),
                    http_status: 503,
                    definitive_rejection: false,
                },
            },
        );
        assert_eq!(action, "retry pull");
    }

    #[test]
    fn response_gate_and_relay_url_validation_route_by_table() {
        let action = eval(
            &cli_account_client_http_response_gate_chips(),
            CliAccountHttpResponseGateRequest {
                table: vec![CliAccountHttpResponseGateRow {
                    is_non_slot_auth_status: false,
                    is_slot_not_found_status: Some(true),
                    action: "throw-cloud-sync-unsupported".into(),
                    ..Default::default()
                }],
                input: CliAccountHttpResponseGateHotInput {
                    stage: "slot-read".into(),
                    http_status: 404,
                    response_ok: false,
                },
            },
        );
        assert_eq!(action, "throw-cloud-sync-unsupported");

        let url_out = eval(
            &cli_account_client_relay_url_validate_chips(),
            CliAccountRelayUrlValidateRequest {
                table: vec![CliAccountRelayUrlValidateRow {
                    has_non_empty_string: true,
                    is_parseable_url: Some(false),
                    action: "reject-malformed-url".into(),
                    error_message: Some("bad url".into()),
                    ..Default::default()
                }],
                input: CliAccountRelayUrlValidateHotInput {
                    has_non_empty_string: true,
                    is_parseable_url: false,
                    is_http_or_https_protocol: false,
                    has_no_query_or_hash: false,
                    normalized_url: String::new(),
                },
            },
        );
        assert_eq!(url_out.action, "reject-malformed-url");
        assert_eq!(url_out.error_message.as_deref(), Some("bad url"));
    }

