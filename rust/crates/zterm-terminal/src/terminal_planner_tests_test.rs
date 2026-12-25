
    use super::*;
    use pipeline_runtime::ontology::CompositeChip;

    fn eval<I, O>(chip: &impl CompositeChip<TerminalColdPolicy, I, O>, input: I) -> O {
        chip.run(&DEFAULT_TERMINAL_COLD_POLICY, input)
            .unwrap_or_else(|e| panic!("circuit failed: {e}"))
    }

    #[test]
    fn merge_gap_ranges_merges_overlap_and_preserves_single_passthrough() {
        let merged = eval(
            &gap_merge_ranges_chips(),
            GapRangesRequest {
                ranges: vec![
                    TerminalGapRange { start_index: 10.0, end_index: 15.0 },
                    TerminalGapRange { start_index: 12.0, end_index: 18.0 },
                    TerminalGapRange { start_index: 30.0, end_index: 35.0 },
                ],
            },
        );
        assert_eq!(
            merged,
            vec![
                TerminalGapRange { start_index: 10.0, end_index: 18.0 },
                TerminalGapRange { start_index: 30.0, end_index: 35.0 },
            ]
        );
        let single = eval(
            &gap_merge_ranges_chips(),
            GapRangesRequest {
                ranges: vec![TerminalGapRange { start_index: 7.5, end_index: 9.5 }],
            },
        );
        assert_eq!(single, vec![TerminalGapRange { start_index: 7.5, end_index: 9.5 }]);
    }

    #[test]
    fn tail_refresh_window_selects_visible_window_for_same_end_refresh() {
        let window = eval(
            &request_tail_window_chips(),
            ResolveTailRefreshWindowParams {
                authoritative_head_start_index: 0.0,
                viewport_end_index: 100.0,
                viewport_rows: 24.0,
                cache_lines: 120.0,
                local_has_window: true,
                distance_to_head: 0.0,
                same_end_revision_advanced: true,
                same_end_window_has_local_gaps: false,
                invalid_local_window: false,
                force_same_end_refresh: Some(true),
                same_end_refresh_mode: None,
                request_window_override: None,
            },
        );
        assert_eq!(window, ResolvedWindow { request_start_index: 76.0, request_end_index: 100.0 });
    }

    #[test]
    fn repair_signature_formats_integer_ranges() {
        let signature = eval(
            &pull_repair_signature_chips(),
            RepairSignatureRequest {
                missing_ranges: Some(vec![
                    RepairSignatureInputRange { start_index: Some(10.9), end_index: Some(20.1) },
                ]),
            },
        );
        assert_eq!(signature, "[{\"startIndex\":10,\"endIndex\":20}]");
        let empty = eval(
            &pull_repair_signature_chips(),
            RepairSignatureRequest { missing_ranges: None },
        );
        assert_eq!(empty, "");
    }

    #[test]
    fn foreground_resume_flag_table_orders_skip_reasons() {
        let debounced = eval(
            &foreground_resume_chips(),
            ForegroundResumeRequest {
                now: 500.0,
                last_resume_at: 400.0,
                debounce_ms: Some(800.0),
                was_hidden: true,
                has_sessions: true,
                has_active_session: true,
            },
        );
        assert_eq!(
            debounced,
            ForegroundResumeDecision {
                should_resume: false,
                skip_reason: Some("debounced"),
            }
        );
        let allowed = eval(
            &foreground_resume_chips(),
            ForegroundResumeRequest {
                now: 1000.0,
                last_resume_at: 100.0,
                debounce_ms: Some(800.0),
                was_hidden: true,
                has_sessions: true,
                has_active_session: true,
            },
        );
        assert_eq!(
            allowed,
            ForegroundResumeDecision {
                should_resume: true,
                skip_reason: None,
            }
        );
    }

    #[test]
    fn head_inspect_and_authoritative_end_prefer_head_bounds() {
        let outcome = eval(
            &head_inspect_chips(),
            HeadInspectRequest {
                head: Some(HeadStateInput {
                    revision: Some(10.0),
                    latest_end_index: Some(200.0),
                    available_start_index: Some(4.0),
                    available_end_index: Some(500.0),
                    seen_at: Some(1.0),
                }),
                buffer: BufferBoundsInput {
                    start_index: Some(0.0),
                    end_index: Some(100.0),
                    revision: Some(1.0),
                },
            },
        );
        assert_eq!(
            outcome,
            HeadInspectOutcome {
                available_start_index: Some(4.0),
                available_end_index: Some(500.0),
                impossible: false,
            }
        );
        let authoritative = eval(
            &head_authoritative_end_chips(),
            AuthoritativeEndRequest {
                head_available_end_index: None,
                head_latest_end_index: Some(200.0),
                daemon_head_revision: Some(3.0),
                daemon_head_end_index: Some(250.0),
                buffer_tail_end_index: Some(150.0),
                buffer_end_index: Some(100.0),
            },
        );
        assert_eq!(authoritative.0, Some(200.0));
    }

