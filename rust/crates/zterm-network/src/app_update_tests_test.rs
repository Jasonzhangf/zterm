
    use super::*;

    fn initial() -> AppUpdateOtaMemory {
        AppUpdateOtaMemory {
            state: "IDLE".to_string(),
            current_version: "0.1.0".to_string(),
            available_version: None,
            available_version_code: None,
            package_url: None,
            download_percent: 0.0,
            entered_state_at_ms: 0.0,
            error_message: None,
            last_transition_reason: None,
        }
    }

    #[test]
    fn delivery_and_download_completion_decide_through_tables() {
        let request = AppUpdateDeliveryRequest {
            trigger: "startup".to_string(),
            suppressed: false,
            has_staged_ready_package: false,
            update_available: true,
            already_downloading: false,
            table: None,
        };
        let out = app_update_delivery_chips()
            .run(&DEFAULT_APP_UPDATE_COLD_POLICY, request)
            .unwrap();
        assert_eq!(out.action, "silent-background-download");
        let completion = app_update_download_completion_chips()
            .run(
                &DEFAULT_APP_UPDATE_COLD_POLICY,
                AppUpdateDownloadCompletionRequest {
                    initiated_silently: true,
                    table: None,
                },
            )
            .unwrap();
        assert_eq!(completion.action, "stage-for-next-startup");
    }

    #[test]
    fn ota_transition_reports_reason_and_guards_invalid_events() {
        let req = AppUpdateOtaTransitionRequest {
            memory: initial(),
            event: AppUpdateOtaEventInput {
                event_type: "CHECK_START".to_string(),
                version_name: None,
                version_code: None,
                package_url: None,
                percent: None,
                message: None,
            },
            ctx: AppUpdateOtaEvalContext { now_ms: 50.0 },
        };
        let out = app_update_ota_transition_chips()
            .run(&DEFAULT_APP_UPDATE_COLD_POLICY, req)
            .unwrap();
        assert!(out.ok);
        assert_eq!(out.reason, "检查最新版本中");
        let refused = app_update_ota_transition_chips()
            .run(
                &DEFAULT_APP_UPDATE_COLD_POLICY,
                AppUpdateOtaTransitionRequest {
                    memory: initial(),
                    event: AppUpdateOtaEventInput {
                        event_type: "DOWNLOAD_START".to_string(),
                        version_name: None,
                        version_code: None,
                        package_url: None,
                        percent: None,
                        message: None,
                    },
                    ctx: AppUpdateOtaEvalContext { now_ms: 60.0 },
                },
            )
            .unwrap();
        assert!(!refused.ok);
    }

