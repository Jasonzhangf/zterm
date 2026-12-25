
    use super::*;

    #[test]
    fn ime_feedback_follows_last_click_on_same_stream_instance_including_desktop() {
        let (tx_raw, mut rx) = mpsc::unbounded_channel();
        let tx = crate::encoder_pool::OutboundWsTx::new(tx_raw);
        let target = "display:1";
        let probe = ImeProbe { conn: 1, epoch: 3, revision: 4, target };
        for stale in [
            ImeProbe { conn: 2, ..probe },
            ImeProbe { epoch: 4, ..probe },
            ImeProbe { revision: 5, ..probe },
            ImeProbe { target: "app-window:1:2", ..probe },
        ] {
            probe.publish(stale, &tx, "stream", true);
        }
        assert!(rx.try_recv().is_err());
        for hit in [true, false] {
            probe.publish(probe, &tx, "stream", hit);
            let msg = match rx.try_recv().unwrap() {
                crate::encoder_pool::OutboundMessage::Json(val) => val,
                crate::encoder_pool::OutboundMessage::PreSerialized(raw) => serde_json::from_str(&raw).unwrap(),
            };
            assert_eq!(msg["type"], "remote-window-input-ack");
            assert_eq!(msg["payload"]["textInputFocused"], hit);
            assert_eq!(msg["payload"]["targetId"], target);
            assert_eq!(msg["payload"]["streamId"], "stream");
        }
    }

    #[test]
    fn ime_probe_runs_only_for_primary_click_and_pointer_up() {
        let left_click = zterm_protocol::RemoteWindowInputEvent::Click {
            pointer_id: 1,
            x: 10.0,
            y: 20.0,
            normalized_x: 0.1,
            normalized_y: 0.2,
            button: "left".to_string(),
            click_count: Some(1),
            move_cursor: Some(false),
        };
        let right_click = zterm_protocol::RemoteWindowInputEvent::Click {
            pointer_id: 1,
            x: 10.0,
            y: 20.0,
            normalized_x: 0.1,
            normalized_y: 0.2,
            button: "right".to_string(),
            click_count: Some(1),
            move_cursor: Some(false),
        };
        let middle_click = zterm_protocol::RemoteWindowInputEvent::Click {
            pointer_id: 1,
            x: 10.0,
            y: 20.0,
            normalized_x: 0.1,
            normalized_y: 0.2,
            button: "middle".to_string(),
            click_count: Some(1),
            move_cursor: Some(false),
        };
        let left_up = zterm_protocol::RemoteWindowInputEvent::Pointer {
            phase: "up".to_string(),
            pointer_id: 1,
            x: 10.0,
            y: 20.0,
            normalized_x: 0.1,
            normalized_y: 0.2,
            button: "left".to_string(),
            buttons: 0,
            shift_key: None,
            alt_key: None,
            ctrl_key: None,
            meta_key: None,
        };
        let right_up = zterm_protocol::RemoteWindowInputEvent::Pointer {
            phase: "up".to_string(),
            pointer_id: 1,
            x: 10.0,
            y: 20.0,
            normalized_x: 0.1,
            normalized_y: 0.2,
            button: "right".to_string(),
            buttons: 0,
            shift_key: None,
            alt_key: None,
            ctrl_key: None,
            meta_key: None,
        };
        let left_down = zterm_protocol::RemoteWindowInputEvent::Pointer {
            phase: "down".to_string(),
            pointer_id: 1,
            x: 10.0,
            y: 20.0,
            normalized_x: 0.1,
            normalized_y: 0.2,
            button: "left".to_string(),
            buttons: 1,
            shift_key: None,
            alt_key: None,
            ctrl_key: None,
            meta_key: None,
        };
        assert!(event_triggers_ime_probe(&left_click));
        assert!(!event_triggers_ime_probe(&right_click));
        assert!(!event_triggers_ime_probe(&middle_click));
        assert!(event_triggers_ime_probe(&left_up));
        assert!(!event_triggers_ime_probe(&right_up));
        assert!(!event_triggers_ime_probe(&left_down));
    }

    #[test]
    fn desktop_click_focus_table_activates_only_when_hit_differs_from_frontmost() {
        assert_eq!(
            decide_desktop_click_focus(false, true, true),
            DesktopClickFocusAction::KeepCurrent
        );
        assert_eq!(
            decide_desktop_click_focus(true, false, true),
            DesktopClickFocusAction::KeepCurrent
        );
        assert_eq!(
            decide_desktop_click_focus(true, true, false),
            DesktopClickFocusAction::ClearCacheAndFocusDesktopOnly
        );
        assert_eq!(
            decide_desktop_click_focus(true, true, true),
            DesktopClickFocusAction::ActivateHitWindow
        );
    }

    #[test]
    fn grants_require_exact_owner_epoch_target_and_atlas_focus() {
        let focused = InputFacts { owner: true, epoch: true, target: true, atlas_focus: Some(true) };
        assert!(authorize_input(INPUT_GRANTS, focused).is_ok());
        assert!(authorize_input(INPUT_GRANTS, InputFacts { atlas_focus: None, ..focused }).is_ok());
        for denied in [
            InputFacts { owner: false, ..focused },
            InputFacts { epoch: false, ..focused },
            InputFacts { target: false, ..focused },
            InputFacts { atlas_focus: Some(false), ..focused },
        ] {
            assert!(authorize_input(INPUT_GRANTS, denied).is_err());
        }
        assert!(authorize_input(&INPUT_GRANTS[..1], focused).is_err());
        assert_eq!(authorize_input(&[focused, focused], focused), Err("TABLE_RULE_AMBIGUOUS"));
    }

    #[test]
    fn receipt_expires_only_after_completion() {
        let mut map = HashMap::new();
        let key = (1, "s".into(), Some(1), "seq".into());
        let start = Instant::now();
        let cell = receipt_cell(&mut map, key.clone(), start).unwrap();
        let completed = start + INPUT_DEDUP_TTL;
        assert!(Arc::ptr_eq(&cell, &receipt_cell(&mut map, key.clone(), completed).unwrap()));
        assert!(cell.set(InputReceipt { completed, target_id: "A".into(), accepted: false }).is_ok());
        let expires = completed + INPUT_DEDUP_TTL;
        assert!(Arc::ptr_eq(&cell, &receipt_cell(&mut map, key.clone(), expires - Duration::from_millis(1)).unwrap()));
        assert!(!Arc::ptr_eq(&cell, &receipt_cell(&mut map, key, expires).unwrap()));
    }

    #[tokio::test]
    async fn rejected_retry_emits_negative_ack_and_samples_emit_none() {
        let (tx_raw, mut rx) = mpsc::unbounded_channel();
        let tx = crate::encoder_pool::OutboundWsTx::new(tx_raw);
        let mut payload = RemoteWindowInputEventPayload {
            stream_id: "ack-stream".into(), target_id: "A".into(),
            delivery_kind: None, sampled_at_ms: None, deadline_ms: None,
            event: make_ptt_key_event("up", "Alt".into(), "AltRight".into()),
        };
        for duplicate in [false, true] {
            dispatch_with_receipt(99, Some(1), &tx, &payload, Some("one".into()), async {
                assert!(!duplicate);
                false
            }).await;
            let ack = match rx.try_recv().unwrap() {
                crate::encoder_pool::OutboundMessage::Json(val) => val,
                crate::encoder_pool::OutboundMessage::PreSerialized(raw) => serde_json::from_str(&raw).unwrap(),
            };
            assert_eq!(ack["type"], "remote-window-input-ack");
            assert_eq!(ack["control"]["sequence"], "one");
            assert_eq!(ack["control"]["accepted"], false);
            assert_eq!(ack["control"]["duplicate"], duplicate);
            assert_eq!(ack["payload"], json!({"streamId":"ack-stream","targetId":"A"}));
        }
        payload.delivery_kind = Some("sample".into());
        dispatch_with_receipt(99, Some(1), &tx, &payload, Some("two".into()), async { true }).await;
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn unletterboxes_clicks_inside_locked_canvas() {
        // 800x800 square window fitted inside 1000x2000 portrait canvas:
        // content occupies y in [500..1500] (normalized 0.25..0.75).
        let (x, y) = unletterbox_normalized(0.5, 0.5, 1000.0, 2000.0, 800.0, 800.0);
        assert!((x - 0.5).abs() < 1e-6);
        assert!((y - 0.5).abs() < 1e-6);

        let (_, top_y) = unletterbox_normalized(0.5, 0.25, 1000.0, 2000.0, 800.0, 800.0);
        assert!(top_y.abs() < 1e-6);

        let (_, bot_y) = unletterbox_normalized(0.5, 0.75, 1000.0, 2000.0, 800.0, 800.0);
        assert!((bot_y - 1.0).abs() < 1e-6);
    }

    #[tokio::test]
    async fn concurrent_retry_waits_for_the_original_refusal_and_preserves_identity() {
        let key = (100, "s1".to_owned(), Some(9), "draft-1".to_owned());
        let (finish, delayed) = tokio::sync::oneshot::channel();
        let original = input_once(key.clone(), "A", async { delayed.await.unwrap() });
        let retry = input_once(key.clone(), "A", async { panic!("replayed input") });
        tokio::pin!(original, retry);
        assert!(futures_util::poll!(&mut original).is_pending());
        assert!(futures_util::poll!(&mut retry).is_pending());
        finish.send(false).unwrap();
        assert_eq!(original.await, (false, false));
        assert_eq!(retry.await, (false, true));
        assert_eq!(input_once(key.clone(), "A", async { true }).await, (false, true));
        let (conn, stream, epoch, seq) = key;
        for next in [
            (conn + 1, stream.clone(), epoch, seq.clone()),
            (conn, stream.clone(), Some(10), seq.clone()),
            (conn, "s2".into(), epoch, seq.clone()),
            (conn, stream, epoch, "draft-2".into()),
        ] {
            assert_eq!(input_once(next.clone(), "A", async { true }).await, (true, false));
            assert_eq!(input_once(next.clone(), "A", async { false }).await, (true, true));
            assert_eq!(input_once(next, "B", async { true }).await, (false, true));
        }
    }

    #[tokio::test]
    async fn delayed_atlas_input_finishes_before_a_b_a_and_normal_streams_remain_independent() {
        let stage = tokio::sync::Mutex::new(());
        let (release, delayed) = tokio::sync::oneshot::channel();
        let input = ordered_input(&stage, true, async { delayed.await.is_ok() });
        let switch_b = stage.lock();
        let switch_a = stage.lock();
        tokio::pin!(input, switch_b, switch_a);
        assert!(futures_util::poll!(&mut input).is_pending());
        assert!(futures_util::poll!(&mut switch_b).is_pending());
        assert!(futures_util::poll!(&mut switch_a).is_pending());
        assert!(ordered_input(&stage, false, async { true }).await);
        release.send(()).unwrap();
        assert!(input.await);
        drop(switch_b.await);
        drop(switch_a.await);
    }

    #[test]
    fn transient_focus_lease_preserves_restore_target_and_respects_user_focus_switch() {
        let mut lease = TransientFocusLeaseState::default();
        let (a1, g1) = fold_acquire_transient_focus(&mut lease, 200, 20, Some((100, 10)), true, true);
        assert_eq!(a1, crate::ontology::TransientFocusLeaseAcquireAction::AcquireAndScheduleRelease);
        assert_eq!(g1, Some(1));
        assert_eq!(lease.restore_target, Some((100, 10)));

        // Extending during a burst keeps original restore target and bumps generation
        let (a2, g2) = fold_acquire_transient_focus(&mut lease, 200, 20, Some((200, 20)), true, false);
        assert_eq!(a2, crate::ontology::TransientFocusLeaseAcquireAction::ExtendActiveLease);
        assert_eq!(g2, Some(2));
        assert_eq!(lease.restore_target, Some((100, 10)));

        // Stale timer release is ignored
        let (r_stale, restore_stale) = fold_release_transient_focus(&mut lease, 1, Some((200, 20)));
        assert_eq!(r_stale, crate::ontology::TransientFocusLeaseReleaseAction::SkipStaleGeneration);
        assert_eq!(restore_stale, None);

        // Current generation restores previous window when leased target still frontmost
        let (r_ok, restore_ok) = fold_release_transient_focus(&mut lease, 2, Some((200, 20)));
        assert_eq!(r_ok, crate::ontology::TransientFocusLeaseReleaseAction::RestorePreviousWindow);
        assert_eq!(restore_ok, Some((100, 10)));
        assert_eq!(lease.leased_target, None);

        // If local user switched to a third app, release drops lease without stealing focus back
        let (_, g3) = fold_acquire_transient_focus(&mut lease, 200, 20, Some((100, 10)), true, true);
        let (r_drop, restore_drop) = fold_release_transient_focus(&mut lease, g3.unwrap(), Some((300, 30)));
        assert_eq!(r_drop, crate::ontology::TransientFocusLeaseReleaseAction::DropLeaseUserChangedFocus);
        assert_eq!(restore_drop, None);
        assert_eq!(lease.leased_target, None);

        // Explicit click cancels any active transient lease and never schedules focus snap-back
        let (_, g4) = fold_acquire_transient_focus(&mut lease, 200, 20, Some((100, 10)), true, true);
        let (a_click, g_click) = fold_acquire_transient_focus(&mut lease, 200, 20, Some((100, 10)), false, true);
        assert_eq!(a_click, crate::ontology::TransientFocusLeaseAcquireAction::NoLeaseKeepFocus);
        assert_eq!(g_click, None);
        assert_eq!(lease.leased_target, None);
        assert_eq!(lease.restore_target, None);
        let (r_cancelled, restore_cancelled) = fold_release_transient_focus(&mut lease, g4.unwrap(), Some((200, 20)));
        assert_eq!(r_cancelled, crate::ontology::TransientFocusLeaseReleaseAction::SkipStaleGeneration);
        assert_eq!(restore_cancelled, None);

        // Shell / ZTerm / invisible / windowless previous targets never trigger competing restore
        assert!(!is_competing_user_restore_target(200, Some((100, 10)), Some("/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder"), true));
        assert!(!is_competing_user_restore_target(200, Some((100, 10)), Some("/Applications/ZTerm.app/Contents/MacOS/ZTerm"), true));
        assert!(!is_competing_user_restore_target(200, Some((100, 0)), Some("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"), true));
        assert!(!is_competing_user_restore_target(200, Some((100, 10)), Some("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"), false));
        assert!(is_competing_user_restore_target(200, Some((100, 10)), Some("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"), true));
    }

    #[test]
    fn scroll_point_occlusion_distinguishes_foreign_window_from_same_pid_sibling() {
        assert!(!is_scroll_point_occluded_by_foreign_app(485, None));
        assert!(!is_scroll_point_occluded_by_foreign_app(485, Some((485, 86))));
        assert!(!is_scroll_point_occluded_by_foreign_app(485, Some((485, 24810))));
        assert!(is_scroll_point_occluded_by_foreign_app(485, Some((55661, 24520))));
    }

    #[test]
    fn occluded_scroll_acquires_transient_focus_lease_and_extends_on_follow_up() {
        let mut lease = TransientFocusLeaseState::default();
        let trigger = crate::ontology::decide_scroll_host_os_focus(true);
        assert_eq!(trigger, crate::ontology::HostOsFocusTrigger::OccludedScroll);
        assert_eq!(
            crate::ontology::decide_host_os_focus(trigger),
            crate::ontology::HostOsFocusDecision::FocusInteractedWindow
        );
        let (acquire_action, gen1) =
            fold_acquire_transient_focus(&mut lease, 485, 86, Some((4064, 9617)), true, true);
        assert_eq!(
            acquire_action,
            crate::ontology::TransientFocusLeaseAcquireAction::AcquireAndScheduleRelease
        );
        assert_eq!(gen1, Some(1));
        assert_eq!(lease.restore_target, Some((4064, 9617)));

        let (extend_action, gen2) =
            fold_acquire_transient_focus(&mut lease, 485, 86, Some((485, 86)), true, false);
        assert_eq!(
            extend_action,
            crate::ontology::TransientFocusLeaseAcquireAction::ExtendActiveLease
        );
        assert_eq!(gen2, Some(2));
        assert_eq!(lease.restore_target, Some((4064, 9617)));
        assert_eq!(
            crate::ontology::resolve_transient_focus_release_delay_ms(
                crate::ontology::TransientFocusReleaseKind::ScrollGesture
            ),
            450
        );
    }

