
    use super::*;
    use pipeline_runtime::ontology::CompositeChip;

    fn eval<I, O>(chip: &impl CompositeChip<CliAppMessagingColdPolicy, I, O>, input: I) -> O {
        chip.run(&DEFAULT_CLI_APP_MESSAGING_COLD_POLICY, input)
            .unwrap_or_else(|error| panic!("circuit failed: {error}"))
    }

    #[test]
    fn error_code_and_exit_code_map_through_cold_tables() {
        let mapped = eval(
            &cli_app_messaging_cli_error_code_chips(),
            CliAppCliErrorCodeRequest {
                table: vec![CliAppCliErrorCodeRow {
                    is_known_cli_code: true,
                    normalized_code: "peer_not_found".into(),
                    app_error_code: "not_found".into(),
                }],
                input: CliAppCliErrorCodeHotInput {
                    raw_cli_code: "peer_not_found".into(),
                },
            },
        );
        assert_eq!(mapped, "not_found");

        let exit_code = eval(
            &cli_app_messaging_frame_exit_code_chips(),
            CliAppFrameExitCodeRequest {
                table: vec![CliAppFrameExitCodeRow {
                    frame_category: "app-send-result".into(),
                    is_result_unknown_error: false,
                    send_status_bucket: "unknown".into(),
                    exit_code: 3,
                }],
                input: CliAppFrameExitCodeHotInput {
                    frame_type: "app-send-result".into(),
                    send_status: Some("resultUnknown".into()),
                    error_code: None,
                },
            },
        );
        assert_eq!(exit_code, 3);
    }

    #[test]
    fn file_start_and_chunk_step_route_by_facts() {
        let start = eval(
            &cli_app_messaging_file_start_continuation_chips(),
            CliAppFileStartContinuationRequest {
                table: vec![CliAppFileStartContinuationRow {
                    start_frame_kind: "app-send-result".into(),
                    is_receiving_status: Some(false),
                    is_offset_within_bounds: None,
                    action: "passthrough-start-frame".into(),
                    error_code: None,
                }],
                input: CliAppFileStartContinuationHotInput {
                    start_frame_type: "app-send-result".into(),
                    start_status: Some("received".into()),
                    persisted_offset: Some(0.0),
                    total_bytes: 1024.0,
                },
            },
        );
        assert_eq!(start.action, "passthrough-start-frame");
        assert_eq!(start.initial_offset, 0.0);

        let chunk = eval(
            &cli_app_messaging_file_chunk_step_chips(),
            CliAppFileChunkStepRequest {
                table: vec![CliAppFileChunkStepRow {
                    phase: "post-send".into(),
                    response_frame_kind: Some("app-send-result".into()),
                    is_result_unknown_status: Some(true),
                    action: "passthrough-chunk-frame".into(),
                    ..Default::default()
                }],
                input: CliAppFileChunkStepHotInput {
                    phase: "post-send".into(),
                    offset: 0.0,
                    chunk_bytes: 16384.0,
                    total_bytes: 32768.0,
                    expected_length: 16384.0,
                    response_frame_type: Some("app-send-result".into()),
                    response_status: Some("resultUnknown".into()),
                    ..Default::default()
                },
            },
        );
        assert_eq!(chunk.action, "passthrough-chunk-frame");
        assert_eq!(chunk.next_offset, 16384.0);
    }

