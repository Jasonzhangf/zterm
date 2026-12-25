
    use super::*;

    #[test]
    fn transient_focus_lease_tables_are_exhaustive() {
        for is_app_window in [false, true] {
            for allow_transient_release in [false, true] {
                for has_active_lease in [false, true] {
                    for prev_competing in [false, true] {
                        let action = decide_app_stream_focus_lease_acquire(
                            is_app_window,
                            allow_transient_release,
                            has_active_lease,
                            prev_competing,
                        );
                        if !is_app_window {
                            assert_eq!(action, TransientFocusLeaseAcquireAction::NoLeaseDesktopStream);
                        } else if !allow_transient_release {
                            assert_eq!(action, TransientFocusLeaseAcquireAction::NoLeaseKeepFocus);
                        } else if has_active_lease {
                            assert_eq!(action, TransientFocusLeaseAcquireAction::ExtendActiveLease);
                        } else if prev_competing {
                            assert_eq!(action, TransientFocusLeaseAcquireAction::AcquireAndScheduleRelease);
                        } else {
                            assert_eq!(action, TransientFocusLeaseAcquireAction::NoLeaseTargetAlreadyFrontmost);
                        }
                    }
                }
            }
        }
        assert!(is_non_competing_shell_process_path("/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder"));
        assert!(is_non_competing_shell_process_path("/Applications/ZTerm Daemon.app/Contents/MacOS/ZTerm Daemon"));
        assert!(is_non_competing_shell_process_path("/usr/local/bin/zterm-media-rs"));
        assert!(!is_non_competing_shell_process_path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"));
        assert!(!is_non_competing_shell_process_path("/Applications/Antigravity.app/Contents/MacOS/Antigravity"));
        assert_eq!(decide_app_stream_focus_lease_release(false, false), TransientFocusLeaseReleaseAction::SkipStaleGeneration);
        assert_eq!(decide_app_stream_focus_lease_release(false, true), TransientFocusLeaseReleaseAction::SkipStaleGeneration);
        assert_eq!(decide_app_stream_focus_lease_release(true, true), TransientFocusLeaseReleaseAction::RestorePreviousWindow);
        assert_eq!(decide_app_stream_focus_lease_release(true, false), TransientFocusLeaseReleaseAction::DropLeaseUserChangedFocus);
        assert_eq!(resolve_transient_focus_release_delay_ms(TransientFocusReleaseKind::ImmediateErrorCleanup), 0);
        assert!(resolve_transient_focus_release_delay_ms(TransientFocusReleaseKind::KeyOrText) > 0);
        assert!(resolve_transient_focus_release_delay_ms(TransientFocusReleaseKind::ClickOrPointerUp) > 0);
        assert!(resolve_transient_focus_release_delay_ms(TransientFocusReleaseKind::PointerDownHold) >= 1000);
        assert_eq!(resolve_transient_focus_release_delay_ms(TransientFocusReleaseKind::ScrollGesture), 450);
        assert!(resolve_transient_focus_release_delay_ms(TransientFocusReleaseKind::ExplicitPaste) > 0);
    }

    #[test]
    fn server_encoder_reuse_evicts_wedged_encoder_and_is_exhaustive() {
        let mut seen = 0;
        for has_existing_encoder in [false, true] {
            for subscriber_count_zero in [false, true] {
                for encoder_wedged in [false, true] {
                    for workspace_matches in [false, true] {
                        for route_compatible in [false, true] {
                            let decision = decide_server_encoder_reuse(ServerEncoderReuseFacts {
                                has_existing_encoder,
                                subscriber_count_zero,
                                encoder_wedged,
                                workspace_matches,
                                route_compatible,
                            });
                            seen += 1;
                            if has_existing_encoder && !subscriber_count_zero && encoder_wedged {
                                assert_eq!(
                                    decision,
                                    ServerEncoderReuseDecision::EvictStaleAndCreateFresh
                                );
                            }
                            if has_existing_encoder
                                && !subscriber_count_zero
                                && !encoder_wedged
                                && (!workspace_matches || !route_compatible)
                            {
                                assert_eq!(
                                    decision,
                                    ServerEncoderReuseDecision::CreateDistinctEncoder
                                );
                            }
                            if has_existing_encoder
                                && !subscriber_count_zero
                                && !encoder_wedged
                                && workspace_matches
                                && route_compatible
                            {
                                assert_eq!(decision, ServerEncoderReuseDecision::ReuseExisting);
                            }
                        }
                    }
                }
            }
        }
        assert_eq!(seen, 32);
    }

    #[test]
    fn host_os_focus_table_only_allows_explicit_user_input_triggers() {
        for trigger in [
            HostOsFocusTrigger::StreamStart,
            HostOsFocusTrigger::StagePlacement,
            HostOsFocusTrigger::WorkspaceCommit,
            HostOsFocusTrigger::StreamViewFocusUpdate,
            HostOsFocusTrigger::StreamHotSwitch,
            HostOsFocusTrigger::VirtualDisplayPlacement,
            HostOsFocusTrigger::PassiveScroll,
        ] {
            assert_eq!(
                decide_host_os_focus(trigger),
                HostOsFocusDecision::PreserveCurrentOsFocus
            );
        }
        for trigger in [
            HostOsFocusTrigger::OccludedScroll,
            HostOsFocusTrigger::UserClickOrPointerDown,
            HostOsFocusTrigger::UserKeyDown,
            HostOsFocusTrigger::UserGamepadButton,
            HostOsFocusTrigger::UserExplicitPaste,
        ] {
            assert_eq!(
                decide_host_os_focus(trigger),
                HostOsFocusDecision::FocusInteractedWindow
            );
        }
        assert_eq!(decide_scroll_host_os_focus(false), HostOsFocusTrigger::PassiveScroll);
        assert_eq!(decide_scroll_host_os_focus(true), HostOsFocusTrigger::OccludedScroll);
    }

    #[test]
    fn media_ontology_and_10_compiled_chips_enforce_bounds_permissions_and_cold_swap() {
        let inspected = inspect_media_dagpipe().expect("inspect media dagpipe");
        assert_eq!(inspected["objects"].as_array().unwrap().len(), OBJECTS.len());
        assert_eq!(inspected["relations"].as_array().unwrap().len(), RELATIONS.len());
        assert_eq!(inspected["graphs"].as_array().unwrap().len(), 12);
        assert_eq!(
            inspected["execution"]["media.stream.admit"]
                .as_array()
                .unwrap()
                .len(),
            3
        );

        let binding = stream_binding().expect("stream binding");
        assert_eq!(
            binding
                .subscription_ownership
                .keys(&json!({ "hostId": "macbookair", "streamId": "rw-1" })),
            Ok(("macbookair", "rw-1"))
        );
        assert!(binding.encoder_population.check_count(8).is_ok());
        assert_eq!(
            binding.encoder_population.check_count(9),
            Err("ONTOLOGY_CARDINALITY_MISMATCH")
        );

        let ok = admit_stream_start(&StreamAdmissionInput {
            has_composite_virtual_display: false,
            virtual_admission_error: None,
            requires_window_capture: true,
            window_capture_available: true,
            relay_only: true,
            has_udp_turn: true,
            next_subscription_count: 32,
        })
        .expect("32 subscriptions allowed");
        assert_eq!(ok.next_subscription_count, 32);

        // Cold-Table swap proof on stream_admit_pipeline
        let relay_no_turn = StreamAdmissionInput {
            has_composite_virtual_display: false,
            virtual_admission_error: None,
            requires_window_capture: false,
            window_capture_available: true,
            relay_only: true,
            has_udp_turn: false,
            next_subscription_count: 1,
        };
        assert!(stream_admit_pipeline()
            .run(&DEFAULT_STREAM_ADMISSION_COLD_POLICY, relay_no_turn)
            .is_err());
        static ALLOW_TCP_TURN_RULES: &[StreamAdmissionRule] = &[StreamAdmissionRule {
            has_composite_virtual_display: None,
            requires_window_capture: None,
            window_capture_available: None,
            relay_only: None,
            has_udp_turn: None,
            rejection: None,
        }];
        let swapped_policy = StreamAdmissionColdPolicy {
            rules: ALLOW_TCP_TURN_RULES,
            ..DEFAULT_STREAM_ADMISSION_COLD_POLICY
        };
        assert!(stream_admit_pipeline()
            .run(&swapped_policy, relay_no_turn)
            .is_ok());

        let over = admit_stream_start(&StreamAdmissionInput {
            has_composite_virtual_display: false,
            virtual_admission_error: None,
            requires_window_capture: false,
            window_capture_available: true,
            relay_only: false,
            has_udp_turn: false,
            next_subscription_count: 33,
        })
        .expect_err("33rd subscription must be refused");
        assert!(over.starts_with("CAPACITY:"));

        assert_eq!(authorize_ws_upgrade(false, true), Ok(()));
        assert_eq!(
            authorize_ws_upgrade(true, true),
            Err(WsAuthError::ForbiddenOrigin)
        );
        assert_eq!(
            authorize_ws_upgrade(false, false),
            Err(WsAuthError::UnauthorizedToken)
        );
    }

