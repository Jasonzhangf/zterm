
    use super::*;

    #[tokio::test]
    async fn unlock_manager_rejects_empty_request_and_clears_metadata() {
        let dir = std::env::temp_dir().join(format!("zterm-unlock-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let mgr = WindowsUnlockManager::new(&dir, 0);

        let st = mgr.status().await;
        assert_eq!(st.supported, cfg!(windows));
        assert!(!st.has_saved_credential);
        assert!(!st.auto_unlock_enabled);

        let res = mgr.handle_unlock_request(UnlockRequest::default()).await;
        assert!(!res.ok);
        if cfg!(windows) {
            assert!(res.message.contains("密码"));
        }

        mgr.write_meta(&UnlockMeta {
            has_saved_credential: true,
            auto_unlock_enabled: true,
            username: "huawei".into(),
        });
        std::fs::write(dir.join(UNLOCK_CRED_FILE), b"dummy").unwrap();
        let st2 = mgr.status().await;
        assert!(st2.has_saved_credential);
        assert!(st2.auto_unlock_enabled);

        let cleared = mgr
            .handle_unlock_request(UnlockRequest {
                clear_saved: Some(true),
                ..Default::default()
            })
            .await;
        assert!(cleared.ok);
        assert!(!cleared.has_saved_credential);
        assert!(!dir.join(UNLOCK_CRED_FILE).exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn unlock_decision_tables_and_circuit_cover_every_row() {
        let insp = evaluate_unlock_request_inspection();
        assert_eq!(insp.graph.id, "daemon.unlock.evaluate_request");

        for row in UNLOCK_MESSAGE_ROUTE_RULES {
            assert!(is_unlock_message(row.wire_type));
            assert_eq!(resolve_unlock_message_route(row.wire_type).unwrap().kind, row.kind);
        }
        assert!(!is_unlock_message("other-message"));

        for row in UNLOCK_AUTO_ATTEMPT_RULES {
            let actual = decide_auto_unlock_attempt(
                row.is_windows.unwrap_or(true),
                row.has_saved_credential.unwrap_or(true),
                row.auto_unlock_enabled.unwrap_or(true),
                row.cred_file_exists.unwrap_or(true),
                row.in_cooldown.unwrap_or(false),
            );
            assert_eq!(actual, row.decision);
        }

        for row in UNLOCK_OUTCOME_MESSAGE_RULES {
            let resolved = resolve_unlock_outcome_message(
                row.outcome,
                row.auto_unlock_enabled.unwrap_or(false),
            );
            assert_eq!(resolved.ok, row.ok);
            assert_eq!(resolved.unlocked, row.unlocked);
            assert_eq!(resolved.message, row.message);
        }

        for row in UNLOCK_REQUEST_DECISION_RULES {
            let plan = evaluate_unlock_request_pipeline()
                .run(
                    &DEFAULT_UNLOCK_POLICY_TABLE,
                    UnlockRequestFacts {
                        clear_saved: row.clear_saved.unwrap_or(false),
                        is_windows: row.is_windows.unwrap_or(true),
                        has_password: row.has_password.unwrap_or(false),
                        password_non_empty: row.password_non_empty.unwrap_or(false),
                        has_saved_credential: row.has_saved_credential.unwrap_or(false),
                        cred_file_exists: row.cred_file_exists.unwrap_or(false),
                        remember_opt: Some(true),
                        auto_unlock_opt: Some(true),
                    },
                )
                .unwrap();
            assert_eq!(plan.action, row.action);
            assert_eq!(plan.persist_mode, CredentialPersistMode::PersistentWithAutologon);
        }

        let once = evaluate_unlock_request_pipeline()
            .run(
                &DEFAULT_UNLOCK_POLICY_TABLE,
                UnlockRequestFacts {
                    clear_saved: false,
                    is_windows: true,
                    has_password: true,
                    password_non_empty: true,
                    has_saved_credential: false,
                    cred_file_exists: false,
                    remember_opt: Some(false),
                    auto_unlock_opt: Some(true),
                },
            )
            .unwrap();
        assert_eq!(once.persist_mode, CredentialPersistMode::OnceOnly);
        assert!(!once.auto_unlock);

        let manual = evaluate_unlock_request_pipeline()
            .run(
                &DEFAULT_UNLOCK_POLICY_TABLE,
                UnlockRequestFacts {
                    clear_saved: false,
                    is_windows: true,
                    has_password: true,
                    password_non_empty: true,
                    has_saved_credential: false,
                    cred_file_exists: false,
                    remember_opt: Some(true),
                    auto_unlock_opt: Some(false),
                },
            )
            .unwrap();
        assert_eq!(manual.persist_mode, CredentialPersistMode::PersistentManual);
    }

