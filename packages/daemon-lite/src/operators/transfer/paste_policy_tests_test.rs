
    use super::*;

    #[test]
    fn paste_policy_classifies_and_decides_without_panics() {
        let absent = classify_paste_target(None);
        assert!(!absent.is_remote_window);
        assert!(!absent.has_unsupported_target_kind);
        let remote_target = serde_json::json!({
            "kind": "remote-window",
            "streamId": "rw-1",
            "targetId": "win-1"
        });
        let remote = classify_paste_target(Some(&remote_target));
        assert!(remote.is_remote_window);
        assert!(remote.has_remote_window_target);
        let unsupported_target = serde_json::json!({"kind": "bogus"});
        let unsupported = classify_paste_target(Some(&unsupported_target));
        assert!(unsupported.has_unsupported_target_kind);
        let facts = PasteImageDecisionFacts {
            clipboard_only: false,
            has_unsupported_target_kind: false,
            is_remote_window: true,
            has_remote_window_target: true,
            media_available: true,
            has_session_name: false,
            session_exists: false,
        };
        assert_eq!(
            resolve_paste_image_decision(PASTE_IMAGE_DECISION_SPEC, facts),
            Ok(PasteImageApprovedAction::PasteToRemoteWindow)
        );
        assert!(resolve_paste_image_decision(&[], facts)
            .unwrap_err()
            .contains("TABLE_NO_MATCH"));
    }

