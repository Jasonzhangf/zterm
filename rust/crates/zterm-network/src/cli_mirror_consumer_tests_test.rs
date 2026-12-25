
    use super::*;

    fn bounds_rows() -> Vec<CliMirrorEffectiveBoundsRow> {
        vec![
            CliMirrorEffectiveBoundsRow { has_head: true, head_not_behind_current_body: Some(true), body_matches_session_epoch: None, source: "use-head-bounds".into() },
            CliMirrorEffectiveBoundsRow { has_head: true, head_not_behind_current_body: Some(false), body_matches_session_epoch: None, source: "use-current-body-bounds".into() },
            CliMirrorEffectiveBoundsRow { has_head: false, head_not_behind_current_body: None, body_matches_session_epoch: Some(true), source: "use-current-body-bounds".into() },
            CliMirrorEffectiveBoundsRow { has_head: false, head_not_behind_current_body: None, body_matches_session_epoch: Some(false), source: "no-bounds-available".into() },
        ]
    }

    #[test]
    fn decides_effective_bounds_matrix() {
        let run = |has_head: bool, head_revision: i64, body_matches: bool, body_revision: i64| {
            cli_mirror_effective_bounds_chips()
                .run(
                    &DEFAULT_CLI_MIRROR_CONSUMER_COLD_POLICY,
                    CliMirrorEffectiveBoundsRequest {
                        table: bounds_rows(),
                        input: CliMirrorEffectiveBoundsHotInput {
                            has_head,
                            head_revision,
                            body_matches_session_epoch: body_matches,
                            body_revision,
                        },
                    },
                )
                .unwrap()
        };
        assert_eq!(run(true, 20, true, 15), "use-head-bounds");
        assert_eq!(run(true, 12, true, 15), "use-current-body-bounds");
        assert_eq!(run(true, 12, false, 15), "use-head-bounds");
        assert_eq!(run(false, 0, true, 15), "use-current-body-bounds");
        assert_eq!(run(false, 0, false, 15), "no-bounds-available");
    }

    fn visible_rows() -> Vec<CliMirrorVisibleRequestRow> {
        vec![
            CliMirrorVisibleRequestRow { has_visible_demand: false, has_head: None, needs_tail_refresh: None, route: "noop-no-demand".into() },
            CliMirrorVisibleRequestRow { has_visible_demand: true, has_head: Some(false), needs_tail_refresh: None, route: "request-debounced-head".into() },
            CliMirrorVisibleRequestRow { has_visible_demand: true, has_head: Some(true), needs_tail_refresh: Some(true), route: "request-tail-refresh".into() },
            CliMirrorVisibleRequestRow { has_visible_demand: true, has_head: Some(true), needs_tail_refresh: Some(false), route: "request-reading-gap-repair".into() },
        ]
    }

    #[test]
    fn decides_visible_route_matrix() {
        let run = |demand: bool, has_head: bool, body_matches: bool, pull_tail: bool| {
            cli_mirror_visible_request_chips()
                .run(
                    &DEFAULT_CLI_MIRROR_CONSUMER_COLD_POLICY,
                    CliMirrorVisibleRequestRequest {
                        table: visible_rows(),
                        input: CliMirrorVisibleRequestHotInput {
                            has_visible_demand: demand,
                            has_head,
                            body_matches_session_epoch: body_matches,
                            should_pull_follow_tail: pull_tail,
                        },
                    },
                )
                .unwrap()
        };
        assert_eq!(run(false, true, true, false), "noop-no-demand");
        assert_eq!(run(true, false, true, false), "request-debounced-head");
        assert_eq!(run(true, true, true, true), "request-tail-refresh");
        assert_eq!(run(true, true, false, false), "request-tail-refresh");
        assert_eq!(run(true, true, true, false), "request-reading-gap-repair");
    }

    fn epoch_rows() -> Vec<CliMirrorHeadEpochRow> {
        vec![
            CliMirrorHeadEpochRow { starts_new_epoch: true, has_positive_ceiling: Some(true), clears_rejected_ceiling: None, action: "reset-epoch-with-ceiling".into() },
            CliMirrorHeadEpochRow { starts_new_epoch: true, has_positive_ceiling: Some(false), clears_rejected_ceiling: None, action: "reset-epoch-without-ceiling".into() },
            CliMirrorHeadEpochRow { starts_new_epoch: false, has_positive_ceiling: None, clears_rejected_ceiling: Some(true), action: "advance-head-and-clear-ceiling".into() },
            CliMirrorHeadEpochRow { starts_new_epoch: false, has_positive_ceiling: None, clears_rejected_ceiling: Some(false), action: "advance-head-keep-epoch".into() },
        ]
    }

    #[test]
    fn decides_head_epoch_matrix() {
        let run = |next_rev: i64, boundary: i64, max_known: i64, ceiling: Option<i64>| {
            cli_mirror_head_epoch_chips()
                .run(
                    &DEFAULT_CLI_MIRROR_CONSUMER_COLD_POLICY,
                    CliMirrorHeadEpochRequest {
                        table: epoch_rows(),
                        input: CliMirrorHeadEpochHotInput {
                            next_head_revision: next_rev,
                            reset_boundary_revision: boundary,
                            max_known_revision: max_known,
                            rejected_epoch_revision_ceiling: ceiling,
                        },
                    },
                )
                .unwrap()
        };
        let reset = run(3, 40, 42, None);
        assert_eq!(reset.action, "reset-epoch-with-ceiling");
        assert_eq!(reset.starts_new_epoch, true);
        assert_eq!(reset.next_rejected_ceiling, Some(42));
        let reset_no_ceiling = run(3, 40, 0, None);
        assert_eq!(reset_no_ceiling.action, "reset-epoch-without-ceiling");
        assert_eq!(reset_no_ceiling.next_rejected_ceiling, None);
        let advance_clear = run(50, 40, 42, Some(45));
        assert_eq!(advance_clear.action, "advance-head-and-clear-ceiling");
        assert_eq!(advance_clear.next_rejected_ceiling, None);
        let advance_keep = run(50, 40, 42, Some(60));
        assert_eq!(advance_keep.action, "advance-head-keep-epoch");
        assert_eq!(advance_keep.next_rejected_ceiling, None);
    }

    fn rejection_rows() -> Vec<CliMirrorFrameRejectionRow> {
        vec![
            CliMirrorFrameRejectionRow { is_stale_frame: true, is_older_than_recorded_error: None, has_repair_range: None, already_dispatched_for_target: None, disposition: "keep-pending-only".into(), repair_status: None },
            CliMirrorFrameRejectionRow { is_stale_frame: false, is_older_than_recorded_error: Some(true), has_repair_range: None, already_dispatched_for_target: None, disposition: "keep-pending-only".into(), repair_status: None },
            CliMirrorFrameRejectionRow { is_stale_frame: false, is_older_than_recorded_error: Some(false), has_repair_range: Some(false), already_dispatched_for_target: None, disposition: "record-error-unavailable".into(), repair_status: Some("unavailable".into()) },
            CliMirrorFrameRejectionRow { is_stale_frame: false, is_older_than_recorded_error: Some(false), has_repair_range: Some(true), already_dispatched_for_target: Some(true), disposition: "record-error-already-dispatched".into(), repair_status: Some("dispatched".into()) },
            CliMirrorFrameRejectionRow { is_stale_frame: false, is_older_than_recorded_error: Some(false), has_repair_range: Some(true), already_dispatched_for_target: Some(false), disposition: "record-error-and-dispatch-repair".into(), repair_status: Some("pending".into()) },
        ]
    }

    #[test]
    fn decides_frame_rejection_matrix() {
        let run = |error: &str, current_error: Option<i64>, repair_rev: Option<i64>, head: Option<i64>, has_range: bool, dispatched: Vec<i64>| {
            cli_mirror_frame_rejection_chips()
                .run(
                    &DEFAULT_CLI_MIRROR_CONSUMER_COLD_POLICY,
                    CliMirrorFrameRejectionRequest {
                        table: rejection_rows(),
                        input: CliMirrorFrameRejectionHotInput {
                            rejection_error: error.into(),
                            current_error_revision: current_error,
                            rejection_repair_revision: repair_rev,
                            head_revision: head,
                            has_repair_range: has_range,
                            dispatched_revisions: dispatched,
                        },
                    },
                )
                .unwrap()
        };
        let stale = run("stale-frame", None, Some(25), Some(25), true, vec![]);
        assert_eq!(stale.disposition, "keep-pending-only");
        assert_eq!(stale.target_revision, Some(25));
        assert_eq!(stale.repair_status, None);
        let older = run("non-contiguous-frame", Some(30), Some(25), Some(25), true, vec![]);
        assert_eq!(older.disposition, "keep-pending-only");
        let unavailable = run("non-contiguous-frame", None, Some(25), Some(25), false, vec![]);
        assert_eq!(unavailable.disposition, "record-error-unavailable");
        assert_eq!(unavailable.repair_status.as_deref(), Some("unavailable"));
        let dispatched = run("non-contiguous-frame", None, Some(25), Some(25), true, vec![25]);
        assert_eq!(dispatched.disposition, "record-error-already-dispatched");
        assert_eq!(dispatched.repair_status.as_deref(), Some("dispatched"));
        let pending = run("non-contiguous-frame", None, Some(25), Some(25), true, vec![21, 23]);
        assert_eq!(pending.disposition, "record-error-and-dispatch-repair");
        assert_eq!(pending.target_revision, Some(25));
        assert_eq!(pending.repair_status.as_deref(), Some("pending"));
        let head_fallback = run("non-contiguous-frame", None, None, Some(7), true, vec![]);
        assert_eq!(head_fallback.target_revision, Some(7));
    }

