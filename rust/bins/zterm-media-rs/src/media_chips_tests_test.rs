
    use super::*;

    #[test]
    fn media_chips_enforce_compact_hot_ports_and_cold_table_swap() {
        assert!(std::mem::size_of::<CandidatePreflightHotInput>() <= 32);
        assert!(std::mem::size_of::<CaptureSourceAdmissionHotInput>() <= 32);
        assert!(std::mem::size_of::<InitialBudgetHotInput>() <= 32);
        assert!(std::mem::size_of::<EncoderUplinkHotInput>() <= 32);
        assert!(std::mem::size_of::<NearSquareGridHotInput>() <= 32);
        assert!(std::mem::size_of::<RegisteredBoundsConfirmHotInput>() <= 16);
        assert!(std::mem::size_of::<StageGridGeometryHotInput>() <= 32);
        assert!(std::mem::size_of::<UsableStageCanvas>() <= 32);
        assert!(std::mem::size_of::<ScaledStageSlot>() <= 32);
        assert!(std::mem::size_of::<SwitchTargetHotInput>() <= 16);
        assert!(std::mem::size_of::<SwitchTargetFacts>() <= 16);
        assert!(std::mem::size_of::<ClipboardPasteHotInput>() <= 32);
        assert!(std::mem::size_of::<ClassifiedPasteFacts>() <= 32);
        assert!(std::mem::size_of::<StreamCaptureProfileHotInput>() <= 32);
        assert!(std::mem::size_of::<ClassifiedCaptureProfileFacts>() <= 32);
        assert!(std::mem::size_of::<ClipboardReadEchoHotInput>() <= 16);
        let cap_hot = StreamCaptureProfileHotInput { raw_width: 2560, raw_height: 1440, requested_fps: 60, requested_gop: 6, relay_only: true, is_smooth: true, cursor_visible: true };
        assert_eq!(stream_capture_profile_chips().run(&DEFAULT_STREAM_CAPTURE_PROFILE_COLD_POLICY, cap_hot).unwrap().capture_width, 1920);
        static UNLOCKED_RELAY_PROFILE_RULES: &[StreamCaptureProfileRule] = &[StreamCaptureProfileRule { relay_only: true, is_smooth: true, exceeds_relay_cap: None, resolution_mode: CaptureResolutionLockMode::KeepClampedRequest, cap_non_smooth_relay_fps: false, use_relay_bitrate_cap: false }];
        assert_eq!(stream_capture_profile_chips().run(&StreamCaptureProfileColdPolicy { rules: UNLOCKED_RELAY_PROFILE_RULES, ..DEFAULT_STREAM_CAPTURE_PROFILE_COLD_POLICY }, cap_hot).unwrap().capture_width, 2560);
        let echo_hot = ClipboardReadEchoHotInput { is_transient_paste: false, explicit_text: false, same_written_change_count: false, has_payload: true, sig_matches_known: true };
        assert_eq!(clipboard_read_echo_chips().run(&DEFAULT_CLIPBOARD_READ_ECHO_COLD_POLICY, echo_hot).unwrap(), ClipboardReadEchoDisposition::EmitSignatureUnchanged);
        static FORCE_FULL_CLIP_RULES: &[ClipboardReadEchoRule] = &[ClipboardReadEchoRule { is_transient_paste: false, explicit_text: None, same_written_change_count: None, has_payload: None, sig_matches_known: None, disposition: ClipboardReadEchoDisposition::EmitFullPayload }];
        assert_eq!(clipboard_read_echo_chips().run(&ClipboardReadEchoColdPolicy { rules: FORCE_FULL_CLIP_RULES }, echo_hot).unwrap(), ClipboardReadEchoDisposition::EmitFullPayload);

        // Cold-Table swap on near_square_grid_chips flips 4-window layout from (2,2) to (4,1)
        let hot_grid = NearSquareGridHotInput { window_count: 4, cell_w: 900.0, cell_h: 1080.0 };
        assert_eq!(near_square_grid_chips().run(&DEFAULT_NEAR_SQUARE_GRID_COLD_POLICY, hot_grid).unwrap(), (2, 2));
        static HORIZONTAL_RIBBON_RULES: &[SquarePackRule] = &[SquarePackRule { window_count: 4, cols: 4, rows: 1 }];
        let ribbon_cold = NearSquareGridColdPolicy { rules: HORIZONTAL_RIBBON_RULES, ..DEFAULT_NEAR_SQUARE_GRID_COLD_POLICY };
        assert_eq!(near_square_grid_chips().run(&ribbon_cold, hot_grid).unwrap(), (4, 1));

        // Cold-Table swap on registered_bounds_confirm_chips flips unselected drift disposition
        let drift_hot = RegisteredBoundsConfirmHotInput { fits_cell: false, is_selected: false };
        assert_eq!(
            registered_bounds_confirm_chips().run(&DEFAULT_REGISTERED_BOUNDS_CONFIRM_COLD_POLICY, drift_hot).unwrap(),
            RegisteredBoundsDisposition::RejectPlacement
        );
        static STRICT_RESTORE_ALL_RULES: &[RegisteredBoundsConfirmRule] = &[
            RegisteredBoundsConfirmRule { fits_cell: false, is_selected: false, disposition: RegisteredBoundsDisposition::RestoreOnceAndVerify },
        ];
        assert_eq!(
            registered_bounds_confirm_chips().run(&RegisteredBoundsConfirmColdPolicy { rules: STRICT_RESTORE_ALL_RULES }, drift_hot).unwrap(),
            RegisteredBoundsDisposition::RestoreOnceAndVerify
        );

        // Cold-Table swap on stage_grid_geometry_chips flips grid capacity via tile_gap
        let stage_hot = StageGridGeometryHotInput { main_w: 1808.0, main_h: 1042.0, desired_w: 900.0, desired_h: 1000.0 };
        assert_eq!(stage_grid_geometry_chips().run(&DEFAULT_STAGE_GEOMETRY_COLD_POLICY, stage_hot).unwrap().cols_per_row, 2);
        let wide_gap_cold = StageGeometryColdPolicy { tile_gap: 64.0, ..DEFAULT_STAGE_GEOMETRY_COLD_POLICY };
        assert_eq!(stage_grid_geometry_chips().run(&wide_gap_cold, stage_hot).unwrap().cols_per_row, 1);

        // Cold-Table swap on stream_switch_target_chips flips stage switch to direct filter switch
        let switch_hot = SwitchTargetHotInput {
            is_update_focus: false,
            already_in_capture: false,
            pending_workspace: false,
            window_capture_available: true,
            target_has_window_id: true,
            has_valid_window_target: true,
            is_full_desktop_target: false,
            old_is_display: false,
            new_is_display: false,
            old_is_workspace_or_attempt: false,
            desktop_stage_enabled: true,
        };
        assert_eq!(
            stream_switch_target_chips().run(&DEFAULT_SWITCH_TARGET_COLD_POLICY, switch_hot).unwrap(),
            SwitchTargetPlan::DesktopStageSourceRect
        );
        static FORCE_DIRECT_FILTER_RULES: &[SwitchTargetRule] = &[
            SwitchTargetRule { pending_workspace: None, missing_window_capture: None, display_boundary: None, can_roi_focus: None, old_is_workspace_or_attempt: None, can_stage_rect: None, is_full_desktop_target: None, plan: SwitchTargetPlan::DirectWindowFilterSwitch },
        ];
        assert_eq!(
            stream_switch_target_chips().run(&SwitchTargetColdPolicy { rules: FORCE_DIRECT_FILTER_RULES }, switch_hot).unwrap(),
            SwitchTargetPlan::DirectWindowFilterSwitch
        );

        // Cold-Table swap on clipboard_paste_target_chips flips stale-stream parsed fallback to rejection
        let paste_hot = ClipboardPasteHotInput {
            active_candidate: (0, 0),
            parsed_candidate: (42, 100),
            has_stream_id: true,
            stream_found: false,
            has_target_id: true,
            target_is_desktop: false,
            desktop_eligible: false,
        };
        assert_eq!(
            clipboard_paste_target_chips().run(&DEFAULT_CLIPBOARD_PASTE_COLD_POLICY, paste_hot).unwrap(),
            PasteRouteOutcome::AppWindow { pid: 42, window_id: 100, verify_os_window: true }
        );
        static STRICT_ACTIVE_STREAM_ONLY_RULES: &[ClipboardPasteTargetRule] = &[
            ClipboardPasteTargetRule { has_stream_id: true, stream_found: false, has_target_id: None, target_is_desktop: None, desktop_eligible: None, has_active_window: None, has_parsed_window: None, action: PasteRouteAction::RejectStreamNotActive },
        ];
        assert_eq!(
            clipboard_paste_target_chips().run(&ClipboardPasteColdPolicy { rules: STRICT_ACTIVE_STREAM_ONLY_RULES }, paste_hot).unwrap(),
            PasteRouteOutcome::Rejected(PasteRouteAction::RejectStreamNotActive)
        );
    }

    #[test]
    fn wave1_circuits_expose_eight_multi_step_graphs() {
        let graphs = inspect_wave1_media_chips();
        assert_eq!(graphs.len(), 8);
        for insp in &graphs {
            assert!(insp.graph.nodes.len() >= 2, "{} must not be a 1-chip shell", insp.graph.id);
        }
        let ids: Vec<&str> = graphs.iter().map(|i| i.graph.id.as_str()).collect();
        assert_eq!(
            ids,
            vec![
                "media.encoder_pool.demand_aggregate",
                "media.encoder_pool.subscriber_tally",
                "media.encoder_pool.focus_cohort",
                "media.encoder_pool.subscriber_demand",
                "media.stream_start.focus_claim",
                "media.stream_start.virtual_admission",
                "media.stream_start.standalone_subsume",
                "media.stream_start.stage_fallback",
            ]
        );
    }

    #[test]
    fn wave1_cold_table_overrides_change_observable_decisions() {
        // 1. Demand aggregation: flip GOP fold from Min to Max
        let d1 = EncodingDemand { bitrate_bps: 10_000_000, fps: 60, gop: 2, shows_cursor: true, game_mode: false };
        let d2 = EncodingDemand { bitrate_bps: 4_000_000, fps: 30, gop: 8, shows_cursor: false, game_mode: true };
        let demands = [d1, d2];
        assert_eq!(demand_aggregate_chips().run(&DEFAULT_DEMAND_AGGREGATE_COLD_POLICY, &demands).unwrap().unwrap().gop, 2);
        static MAX_GOP_RULES: &[LaneFoldRule] = &[
            LaneFoldRule { lane: 0, fold: LaneFold::Max },
            LaneFoldRule { lane: 1, fold: LaneFold::Max },
            LaneFoldRule { lane: 2, fold: LaneFold::Max },
            LaneFoldRule { lane: 3, fold: LaneFold::Max },
            LaneFoldRule { lane: 4, fold: LaneFold::Max },
        ];
        assert_eq!(
            demand_aggregate_chips().run(&DemandAggregateColdPolicy { rules: MAX_GOP_RULES }, &demands).unwrap().unwrap().gop,
            8
        );

        // 2. Subscriber tally: flip paused subscriber row to count as active constrained
        let paused_sub = SubscriberTallyHotInput {
            video_paused: true,
            is_focused: true,
            network_tier: SubscriberNetworkTier::LanDirect,
            quality_lane: EncoderQualityLane::Sharp,
        };
        assert_eq!(subscriber_tally_chips().run(&DEFAULT_SUBSCRIBER_TALLY_COLD_POLICY, paused_sub).unwrap().value.lanes, [0, 0, 0, 0]);
        static COUNT_PAUSED_CONSTRAINED: &[FlagRow<CohortTally, 4>] = &[
            FlagRow { when: [IS, ANY, ANY, ANY], out: CohortTally { lanes: [0, 0, 0, 1] } },
        ];
        assert_eq!(
            subscriber_tally_chips().run(&FlagRowPolicy { rules: COUNT_PAUSED_CONSTRAINED }, paused_sub).unwrap().value.lanes,
            [0, 0, 0, 1]
        );

        // 3. Focus cohort: flip active-LAN priority to constrained cohort
        let tallies = [CohortTally { lanes: [1, 1, 1, 0] }, CohortTally { lanes: [0, 0, 0, 1] }];
        assert!(!focus_cohort_chips().run(&DEFAULT_FOCUS_COHORT_COLD_POLICY, &tallies).unwrap().path_constrained);
        static CONSTRAINED_WINS_RULES: &[FlagRow<CohortPlan, 3>] = &[
            FlagRow { when: [IS, IS, ANY], out: CohortPlan { lan_filter: NOT, focus_filter: IS, protect_lane: None, path_constrained: true } },
        ];
        let alt_cohort = FocusCohortColdPolicy { rules: CONSTRAINED_WINS_RULES, ..DEFAULT_FOCUS_COHORT_COLD_POLICY };
        assert!(focus_cohort_chips().run(&alt_cohort, &tallies).unwrap().path_constrained);

        // 4. Subscriber demand: flip paused row from PausedFloor to excluded
        let demand_hot = SubscriberDemandHotInput {
            demand: d1,
            lan_filter: IS,
            focus_filter: IS,
            video_paused: true,
            is_focused: false,
            network_tier: SubscriberNetworkTier::LanDirect,
            quality_lane: EncoderQualityLane::Sharp,
        };
        assert!(subscriber_demand_chips().run(&DEFAULT_SUBSCRIBER_DEMAND_COLD_POLICY, demand_hot).unwrap().is_some());
        static DROP_PAUSED_RULES: &[FlagRow<SubscriberDemandPlan, 3>] = &[
            FlagRow { when: [IS, ANY, ANY], out: SubscriberDemandPlan { include: false, shape: DemandShape::PausedFloor } },
        ];
        let alt_demand = SubscriberDemandColdPolicy { rules: DROP_PAUSED_RULES, ..DEFAULT_SUBSCRIBER_DEMAND_COLD_POLICY };
        assert!(subscriber_demand_chips().run(&alt_demand, demand_hot).unwrap().is_none());

        // 5. Focus claim: flip candidate stream row to claim subscriber focus
        let focus_hot = FocusClaimHotInput {
            candidate: true,
            overview: false,
            has_other_focused_slot: false,
            host_focus_enabled: true,
            target_pid: 10,
            target_window_id: 20,
        };
        assert!(!focus_claim_chips().run(&DEFAULT_FOCUS_CLAIM_COLD_POLICY, focus_hot).unwrap().value.claim_subscriber_focus);
        static CLAIM_CANDIDATE_RULES: &[FlagRow<FocusClaimPlan, 5>] = &[
            FlagRow { when: [IS, ANY, ANY, ANY, ANY], out: FocusClaimPlan { claim_subscriber_focus: true, focus_host_window: false } },
        ];
        assert!(focus_claim_chips().run(&FlagRowPolicy { rules: CLAIM_CANDIDATE_RULES }, focus_hot).unwrap().value.claim_subscriber_focus);

        // 6. Virtual admission: flip pure virtual display row to rejection
        let virt_hot = VirtualAdmissionHotInput {
            source: Some(CaptureSource::VirtualDisplay(1280, 800)),
            selected_count: 0,
            first_selected: None,
        };
        assert_eq!(virtual_admission_chips().run(&DEFAULT_VIRTUAL_ADMISSION_COLD_POLICY, virt_hot).unwrap(), Ok(None));
        static REJECT_PURE_VIRTUAL: &[FlagRow<VirtualAdmissionPlan, 4>] = &[
            FlagRow { when: [IS, IS, IS, ANY], out: VirtualAdmissionPlan::reject("blocked") },
        ];
        assert_eq!(
            virtual_admission_chips().run(&FlagRowPolicy { rules: REJECT_PURE_VIRTUAL }, virt_hot).unwrap(),
            Err("blocked")
        );

        // 7. Standalone subsume: flip matching group start row to false
        let sub_hot = StandaloneSubsumeHotInput {
            is_group_start: true,
            same_conn: true,
            slot_differs: true,
            stream_differs: true,
            active_overview: false,
            active_has_atlas: false,
            active_display_id: 0,
            active_requested_count: 1,
            active_focused_window_id: 7,
            member_overlap: true,
        };
        assert!(standalone_subsume_chips().run(&DEFAULT_STANDALONE_SUBSUME_COLD_POLICY, sub_hot).unwrap().value);
        static NEVER_SUBSUME_RULES: &[FlagRow<bool, 10>] = &[
            FlagRow { when: [IS, IS, IS, IS, NOT, NOT, NOT, IS, IS, IS], out: false },
        ];
        assert!(!standalone_subsume_chips().run(&FlagRowPolicy { rules: NEVER_SUBSUME_RULES }, sub_hot).unwrap().value);

        // 8. Stage fallback: flip atlas live-bounds fallback row to RejectUnavailable
        let fb_hot = StageFallbackHotInput {
            stage_ok: false,
            has_live_bounds: true,
            has_atlas_plan: true,
            target_pid: 10,
            target_window_id: 20,
            window_capture_available: true,
        };
        assert_eq!(
            stage_fallback_chips().run(&DEFAULT_STAGE_FALLBACK_COLD_POLICY, fb_hot).unwrap().value,
            StageFallbackAction::CaptureAtlasLiveBounds
        );
        static NO_ATLAS_FALLBACK_RULES: &[FlagRow<StageFallbackAction, 5>] = &[
            FlagRow { when: [NOT, IS, IS, ANY, ANY], out: StageFallbackAction::RejectUnavailable },
        ];
        assert_eq!(
            stage_fallback_chips().run(&FlagRowPolicy { rules: NO_ATLAS_FALLBACK_RULES }, fb_hot).unwrap().value,
            StageFallbackAction::RejectUnavailable
        );
    }

    #[test]
    fn codec_negotiation_chips_exhaustive_truth_table() {
        let mut count = 0;
        for existing in [ExistingGroupCodec::None, ExistingGroupCodec::H264, ExistingGroupCodec::Hevc] {
            for host_supports_hevc in [false, true] {
                for client_initiated_hevc in [false, true] {
                    for client_supports_hevc in [false, true] {
                        let action = codec_negotiation_chips()
                            .run(
                                &DEFAULT_CODEC_NEGOTIATION_COLD_POLICY,
                                CodecNegotiationHotInput {
                                    host_supports_hevc,
                                    client_initiated_hevc,
                                    client_supports_hevc,
                                    existing_group_codec: existing,
                                },
                            )
                            .unwrap();
                        count += 1;
                        let effective_supports = client_supports_hevc || client_initiated_hevc;
                        match existing {
                            ExistingGroupCodec::None => {
                                if host_supports_hevc && client_initiated_hevc {
                                    assert_eq!(action, CodecNegotiationAction::StartFreshHevc);
                                } else {
                                    assert_eq!(action, CodecNegotiationAction::StartFreshH264);
                                }
                            }
                            ExistingGroupCodec::H264 => {
                                // Never upgrade an active H.264 shared group to HEVC.
                                assert_eq!(action, CodecNegotiationAction::ReuseExistingH264);
                            }
                            ExistingGroupCodec::Hevc => {
                                if effective_supports {
                                    assert_eq!(action, CodecNegotiationAction::ReuseExistingHevc);
                                } else {
                                    // Shared conflict with non-H265 / legacy HarmonyOS client -> fall back to H.264.
                                    assert_eq!(action, CodecNegotiationAction::FallbackSharedGroupToH264);
                                }
                            }
                        }
                    }
                }
            }
        }
        assert_eq!(count, 24);
        assert_eq!(classify_client_codec_capabilities(None, None), (false, false));
        assert_eq!(classify_client_codec_capabilities(Some("auto"), None), (false, false));
        assert_eq!(classify_client_codec_capabilities(Some("h264"), None), (false, false));
        assert_eq!(classify_client_codec_capabilities(Some("hevc"), None), (true, true));
        assert_eq!(
            classify_client_codec_capabilities(Some("h264"), Some(&["hevc".to_string(), "h264".to_string()])),
            (false, true)
        );
    }

    #[test]
    fn desktop_or_display_target_prefix_table_and_stale_stream_recovery() {
        for id in [
            "desktop:main",
            "display:1",
            "display:virtual:800x1000",
            "app-window:0:display:1",
            "app-window:0:display:virtual:800x1000",
        ] {
            assert!(is_desktop_or_display_target_id(id), "expected display/desktop target: {id}");
        }
        for id in ["app-window:42:100", "unknown-slot", ""] {
            assert!(!is_desktop_or_display_target_id(id), "expected non-display target: {id}");
        }
        assert_eq!(
            clipboard_paste_target_chips()
                .run(
                    &DEFAULT_CLIPBOARD_PASTE_COLD_POLICY,
                    ClipboardPasteHotInput {
                        active_candidate: (0, 0),
                        parsed_candidate: (0, 0),
                        has_stream_id: true,
                        stream_found: false,
                        has_target_id: true,
                        target_is_desktop: true,
                        desktop_eligible: true,
                    },
                )
                .unwrap(),
            PasteRouteOutcome::DesktopOrCurrentFocus
        );
        assert_eq!(
            clipboard_paste_target_chips()
                .run(
                    &DEFAULT_CLIPBOARD_PASTE_COLD_POLICY,
                    ClipboardPasteHotInput {
                        active_candidate: (57776, 1836840),
                        parsed_candidate: (0, 0),
                        has_stream_id: true,
                        stream_found: true,
                        has_target_id: true,
                        target_is_desktop: true,
                        desktop_eligible: true,
                    },
                )
                .unwrap(),
            PasteRouteOutcome::AppWindow { pid: 57776, window_id: 1836840, verify_os_window: false }
        );
        assert_eq!(
            clipboard_paste_target_chips()
                .run(
                    &DEFAULT_CLIPBOARD_PASTE_COLD_POLICY,
                    ClipboardPasteHotInput {
                        active_candidate: (57776, 1836840),
                        parsed_candidate: (0, 0),
                        has_stream_id: true,
                        stream_found: false,
                        has_target_id: true,
                        target_is_desktop: true,
                        desktop_eligible: true,
                    },
                )
                .unwrap(),
            PasteRouteOutcome::AppWindow { pid: 57776, window_id: 1836840, verify_os_window: false }
        );
        assert_eq!(
            clipboard_paste_target_chips()
                .run(
                    &DEFAULT_CLIPBOARD_PASTE_COLD_POLICY,
                    ClipboardPasteHotInput {
                        active_candidate: (57776, 1836840),
                        parsed_candidate: (0, 0),
                        has_stream_id: false,
                        stream_found: false,
                        has_target_id: true,
                        target_is_desktop: true,
                        desktop_eligible: true,
                    },
                )
                .unwrap(),
            PasteRouteOutcome::AppWindow { pid: 57776, window_id: 1836840, verify_os_window: false }
        );
        assert_eq!(
            clipboard_paste_target_chips()
                .run(
                    &DEFAULT_CLIPBOARD_PASTE_COLD_POLICY,
                    ClipboardPasteHotInput {
                        active_candidate: (0, 0),
                        parsed_candidate: (0, 0),
                        has_stream_id: true,
                        stream_found: false,
                        has_target_id: true,
                        target_is_desktop: true,
                        desktop_eligible: false,
                    },
                )
                .unwrap(),
            PasteRouteOutcome::Rejected(PasteRouteAction::RejectStreamNotActive)
        );
        // Untargeted paste (stream_id=None, target_id=None) must never hijack focus to an arbitrary active app stream.
        assert_eq!(
            clipboard_paste_target_chips()
                .run(
                    &DEFAULT_CLIPBOARD_PASTE_COLD_POLICY,
                    ClipboardPasteHotInput {
                        active_candidate: (4064, 9617),
                        parsed_candidate: (0, 0),
                        has_stream_id: false,
                        stream_found: false,
                        has_target_id: false,
                        target_is_desktop: false,
                        desktop_eligible: false,
                    },
                )
                .unwrap(),
            PasteRouteOutcome::DesktopOrCurrentFocus
        );
    }

