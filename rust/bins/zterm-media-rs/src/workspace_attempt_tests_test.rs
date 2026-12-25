
    use super::*;

    #[cfg(target_os = "macos")]
    #[test]
    fn stopped_group_cannot_commit_while_transport_and_other_group_are_live() {
        use zterm_capture_vt::LatestFrameSlot;
        let first = LatestFrameSlot::new();
        let second = LatestFrameSlot::new();
        let source = Arc::downgrade(&first);
        let mut attempt = Attempt::new("a", "start-a", None);
        attempt.connected = true;
        let wire = json!({"requestId":"r","streamId":"a","streamGroupId":"a",
            "workspaceAttemptId":"a","workspaceRequestId":"start-a","workspaceAction":"commit",
            "workspaceEpoch":"5"});
        assert_eq!(plan(&wire, 7, Some((7, 5, &attempt))), Ok(Action::Commit));
        with_live_capture(&source, || Ok(())).unwrap();
        first.close();
        with_live_capture(&Arc::downgrade(&second), || Ok(())).unwrap();
        assert_eq!(with_live_capture(&source, || attempt.commit()), Err("workspace_capture_stopped"));
        assert!(attempt.connected && attempt.pending());
        drop(first);
        assert_eq!(with_live_capture(&source, || attempt.commit()), Err("workspace_capture_stopped"));
        assert!(attempt.pending());
    }

    #[test]
    fn a_rejected_or_late_decision_cannot_discard_the_pending_undo_record() {
        use crate::virtual_stage::{compute_stage_layout, DesktopStageManager};
        let layout = compute_stage_layout(0., 0., 3840., 2160., 900., 1000.);
        let stage = Arc::new(std::sync::Mutex::new(
            DesktopStageManager::with_test_layout(layout, Default::default()),
        ));
        for action in ["commit", "cancel"] {
            let mut attempt = Attempt::new(
                "c",
                "start-c",
                Some(WorkspacePlacement::begin(&stage).unwrap()),
            );
            attempt.connected = true;
            let mut wire = json!({"requestId":"rpc","streamId":"c","streamGroupId":"c",
                "workspaceAttemptId":"c","workspaceRequestId":"start-c","workspaceAction":action,
                "workspaceEpoch":"31"});
            assert!(plan(&wire, 7, Some((7, 32, &attempt))).is_err());
            assert!(stage.lock().unwrap().has_pending_workspace());
            wire["workspaceEpoch"] = json!("32");
            match plan(&wire, 7, Some((7, 32, &attempt))).unwrap() {
                Action::Commit => attempt.commit().unwrap(),
                Action::Cancel => attempt.cancel().unwrap(),
                _ => panic!("first decision must resolve the active attempt"),
            }
            assert!(!stage.lock().unwrap().has_pending_workspace());
        }
    }

    #[test]
    fn only_the_same_connection_and_stream_instance_can_commit_or_cancel() {
        let mut request = json!({"requestId":"rpc1","streamId":"b","streamGroupId":"b",
            "workspaceAttemptId":"b","workspaceRequestId":"start-b","workspaceAction":"commit",
            "workspaceEpoch":"27"});
        let mut attempt = Attempt::new("b", "start-b", None);
        assert!(plan(&request, 7, Some((7, 27, &attempt))).is_err());
        attempt.connected = true;
        let decide = |payload: &Value| plan(payload, 7, Some((7, 27, &attempt)));
        assert_eq!(decide(&request), Ok(Action::Commit));
        assert!(plan(&request, 8, Some((7, 27, &attempt))).is_err());
        assert!(plan(&request, 7, None).is_err());
        for (field, value) in [
            ("workspaceRequestId", "earlier"),
            ("workspaceAttemptId", "a"),
            ("workspaceEpoch", "1"),
            ("streamGroupId", "old"),
            ("workspaceAction", "other"),
        ] {
            let mut wrong = request.clone();
            wrong[field] = json!(value);
            assert!(decide(&wrong).is_err());
        }
        request.as_object_mut().unwrap().remove("workspaceEpoch");
        assert!(decide(&request).is_err());
        request["workspaceAction"] = json!("cancel");
        assert_eq!(decide(&request), Ok(Action::Cancel));
        assert_eq!(plan(&request, 7, None), Ok(Action::Absent));
        let mut finished = Attempt::new("b", "start-b", None);
        finished.commit().unwrap();
        assert!(plan(&request, 7, Some((7, 27, &finished))).is_err());
        request["workspaceAction"] = json!("commit");
        request["workspaceEpoch"] = json!("27");
        assert_eq!(
            plan(&request, 7, Some((7, 27, &finished))),
            Ok(Action::Committed)
        );
    }

    #[test]
    fn workspace_commit_focus_table_permits_live_capture_when_focus_fails() {
        assert_eq!(
            resolve_workspace_commit_focus(false, false, true),
            WorkspaceCommitFocusDisposition::Commit
        );
        assert_eq!(
            resolve_workspace_commit_focus(true, true, true),
            WorkspaceCommitFocusDisposition::Commit
        );
        assert_eq!(
            resolve_workspace_commit_focus(true, false, true),
            WorkspaceCommitFocusDisposition::CommitWithWarn
        );
        assert_eq!(
            resolve_workspace_commit_focus(true, false, false),
            WorkspaceCommitFocusDisposition::RejectCaptureStopped
        );
    }

