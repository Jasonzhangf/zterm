// @chip:circuit-pure
//! Pure visible non-gap repair ledger FSM, sparse buffer store commit/equality
//! helpers, and session history storage merge/admission/prune policy chips.
//! Zero I/O, zero platform names, zero handwritten control flow outside `#[cfg(test)]`.

use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, FlagRowPolicy, ANY, IS, NOT},
    fsm::TransitionRow,
    logic, mux,
};
use zterm_v3_l0::{decide_flag_priority, step_fsm, FsmPolicyTable};

pub const SESSION_STORES_CHIP_ID: &str = "l1.terminal_buffer.session_stores";

// -----------------------------------------------------------------------------
// 1. Visible Non-Gap Repair Ledger FSM (session-tail-refresh-store.ts)
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VisibleNonGapRepairStatus {
    Pending,
    Dispatched,
    Fulfilled,
    Superseded,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VisibleNonGapRepairOp {
    RecordDispatch,
    MarkPending,
    MarkFulfilled,
    Supersede,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VisibleNonGapDispatchDecision {
    SuppressDuplicateDispatch,
    AllowDispatch,
}

// @table:transitions id=zterm_v3_l1_terminal_buffer.visible_non_gap_repair_transitions
pub const VISIBLE_NON_GAP_REPAIR_TRANSITIONS: &[TransitionRow<
    VisibleNonGapRepairStatus,
    VisibleNonGapRepairOp,
    (),
>] = &[
    TransitionRow { from: VisibleNonGapRepairStatus::Pending, on: VisibleNonGapRepairOp::RecordDispatch, to: VisibleNonGapRepairStatus::Dispatched, action: () },
    TransitionRow { from: VisibleNonGapRepairStatus::Dispatched, on: VisibleNonGapRepairOp::RecordDispatch, to: VisibleNonGapRepairStatus::Dispatched, action: () },
    TransitionRow { from: VisibleNonGapRepairStatus::Superseded, on: VisibleNonGapRepairOp::RecordDispatch, to: VisibleNonGapRepairStatus::Dispatched, action: () },
    TransitionRow { from: VisibleNonGapRepairStatus::Fulfilled, on: VisibleNonGapRepairOp::RecordDispatch, to: VisibleNonGapRepairStatus::Dispatched, action: () },
    TransitionRow { from: VisibleNonGapRepairStatus::Pending, on: VisibleNonGapRepairOp::MarkPending, to: VisibleNonGapRepairStatus::Pending, action: () },
    TransitionRow { from: VisibleNonGapRepairStatus::Dispatched, on: VisibleNonGapRepairOp::MarkPending, to: VisibleNonGapRepairStatus::Pending, action: () },
    TransitionRow { from: VisibleNonGapRepairStatus::Superseded, on: VisibleNonGapRepairOp::MarkPending, to: VisibleNonGapRepairStatus::Pending, action: () },
    TransitionRow { from: VisibleNonGapRepairStatus::Fulfilled, on: VisibleNonGapRepairOp::MarkPending, to: VisibleNonGapRepairStatus::Pending, action: () },
    TransitionRow { from: VisibleNonGapRepairStatus::Pending, on: VisibleNonGapRepairOp::MarkFulfilled, to: VisibleNonGapRepairStatus::Fulfilled, action: () },
    TransitionRow { from: VisibleNonGapRepairStatus::Dispatched, on: VisibleNonGapRepairOp::MarkFulfilled, to: VisibleNonGapRepairStatus::Fulfilled, action: () },
    TransitionRow { from: VisibleNonGapRepairStatus::Superseded, on: VisibleNonGapRepairOp::MarkFulfilled, to: VisibleNonGapRepairStatus::Fulfilled, action: () },
    TransitionRow { from: VisibleNonGapRepairStatus::Fulfilled, on: VisibleNonGapRepairOp::MarkFulfilled, to: VisibleNonGapRepairStatus::Fulfilled, action: () },
    TransitionRow { from: VisibleNonGapRepairStatus::Pending, on: VisibleNonGapRepairOp::Supersede, to: VisibleNonGapRepairStatus::Superseded, action: () },
    TransitionRow { from: VisibleNonGapRepairStatus::Dispatched, on: VisibleNonGapRepairOp::Supersede, to: VisibleNonGapRepairStatus::Superseded, action: () },
    TransitionRow { from: VisibleNonGapRepairStatus::Fulfilled, on: VisibleNonGapRepairOp::Supersede, to: VisibleNonGapRepairStatus::Fulfilled, action: () },
    TransitionRow { from: VisibleNonGapRepairStatus::Superseded, on: VisibleNonGapRepairOp::Supersede, to: VisibleNonGapRepairStatus::Superseded, action: () },
];

pub const DEFAULT_REPAIR_LEDGER_FSM_POLICY: FsmPolicyTable<
    'static,
    VisibleNonGapRepairStatus,
    VisibleNonGapRepairOp,
    (),
    (),
> = FsmPolicyTable {
    transitions: VISIBLE_NON_GAP_REPAIR_TRANSITIONS,
    ops: &[],
    halt_state: VisibleNonGapRepairStatus::Fulfilled,
    block_from_halt: false,
};

// Facts: [is_dispatched, within_fresh_dispatch_window]
// @table:decisions id=zterm_v3_l1_terminal_buffer.visible_non_gap_repair_dispatch_rules hit=ordered
pub const VISIBLE_NON_GAP_DISPATCH_RULES: &[FlagRow<VisibleNonGapDispatchDecision, 2>] = &[
    FlagRow { when: [IS, IS], out: VisibleNonGapDispatchDecision::SuppressDuplicateDispatch },
    FlagRow { when: [ANY, ANY], out: VisibleNonGapDispatchDecision::AllowDispatch },
];

// -----------------------------------------------------------------------------
// 2. Session History Storage Policies (session-history-storage-chips.ts)
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionHistoryCollabMergeAction {
    ClearAuthoritativeEmpty,
    EmitMergedCollab,
    OmitEmptyCollab,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionHistoryGroupIdSource {
    None,
    ComputedServerKey,
    PreserveCandidateId,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionHistoryLastOpenedPick {
    Primary,
    Fallback,
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionHistoryRemotePruneAction {
    KeepUnmatchedGroup,
    DropEmptyRemoteGroup,
    KeepSyncedGroup,
    RewritePrunedGroup,
    SkipTailCreate,
    CreateCatalogGroup,
}

// Facts: [is_explicitly_cleared, has_canonical_collab_map, has_merged_entries]
// @table:decisions id=zterm_v3_l1_terminal_buffer.history_collab_merge_rules hit=ordered
pub const HISTORY_COLLAB_MERGE_RULES: &[FlagRow<SessionHistoryCollabMergeAction, 3>] = &[
    FlagRow { when: [IS, NOT, ANY], out: SessionHistoryCollabMergeAction::ClearAuthoritativeEmpty },
    FlagRow { when: [IS, IS, IS], out: SessionHistoryCollabMergeAction::EmitMergedCollab },
    FlagRow { when: [IS, IS, NOT], out: SessionHistoryCollabMergeAction::OmitEmptyCollab },
    FlagRow { when: [NOT, ANY, IS], out: SessionHistoryCollabMergeAction::EmitMergedCollab },
    FlagRow { when: [NOT, ANY, NOT], out: SessionHistoryCollabMergeAction::OmitEmptyCollab },
];

// Facts: [has_owner_endpoint_or_daemon, has_sessions, has_candidate_id, daemon_host_canonicalized]
// @table:decisions id=zterm_v3_l1_terminal_buffer.history_group_admission_rules hit=ordered
pub const HISTORY_GROUP_ADMISSION_RULES: &[FlagRow<(bool, SessionHistoryGroupIdSource), 4>] = &[
    FlagRow { when: [NOT, ANY, ANY, ANY], out: (false, SessionHistoryGroupIdSource::None) },
    FlagRow { when: [IS, NOT, ANY, ANY], out: (false, SessionHistoryGroupIdSource::None) },
    FlagRow { when: [IS, IS, NOT, ANY], out: (true, SessionHistoryGroupIdSource::ComputedServerKey) },
    FlagRow { when: [IS, IS, IS, IS], out: (true, SessionHistoryGroupIdSource::ComputedServerKey) },
    FlagRow { when: [IS, IS, IS, NOT], out: (true, SessionHistoryGroupIdSource::PreserveCandidateId) },
];

// Facts: [is_primary_eligible, is_fallback_eligible]
// @table:decisions id=zterm_v3_l1_terminal_buffer.history_last_opened_rules hit=ordered
pub const HISTORY_LAST_OPENED_RULES: &[FlagRow<SessionHistoryLastOpenedPick, 2>] = &[
    FlagRow { when: [IS, ANY], out: SessionHistoryLastOpenedPick::Primary },
    FlagRow { when: [NOT, IS], out: SessionHistoryLastOpenedPick::Fallback },
    FlagRow { when: [NOT, NOT], out: SessionHistoryLastOpenedPick::None },
];

// Facts: [is_unmatched_tail, owner_matches, has_remote_sessions, projection_unchanged, matched_any_group, has_authoritative_catalog]
// @table:decisions id=zterm_v3_l1_terminal_buffer.history_remote_prune_rules hit=ordered
pub const HISTORY_REMOTE_PRUNE_RULES: &[FlagRow<(SessionHistoryRemotePruneAction, bool), 6>] = &[
    FlagRow { when: [NOT, NOT, ANY, ANY, ANY, ANY], out: (SessionHistoryRemotePruneAction::KeepUnmatchedGroup, false) },
    FlagRow { when: [NOT, IS, NOT, ANY, ANY, ANY], out: (SessionHistoryRemotePruneAction::DropEmptyRemoteGroup, true) },
    FlagRow { when: [NOT, IS, IS, IS, ANY, ANY], out: (SessionHistoryRemotePruneAction::KeepSyncedGroup, false) },
    FlagRow { when: [NOT, IS, IS, NOT, ANY, ANY], out: (SessionHistoryRemotePruneAction::RewritePrunedGroup, true) },
    FlagRow { when: [IS, ANY, ANY, ANY, IS, ANY], out: (SessionHistoryRemotePruneAction::SkipTailCreate, false) },
    FlagRow { when: [IS, ANY, ANY, ANY, NOT, NOT], out: (SessionHistoryRemotePruneAction::SkipTailCreate, false) },
    FlagRow { when: [IS, ANY, NOT, ANY, NOT, IS], out: (SessionHistoryRemotePruneAction::SkipTailCreate, false) },
    FlagRow { when: [IS, ANY, IS, ANY, NOT, IS], out: (SessionHistoryRemotePruneAction::CreateCatalogGroup, true) },
];

#[derive(Debug, Clone, Copy)]
pub struct SessionStoresPolicy<'a> {
    pub repair_fsm: FsmPolicyTable<'a, VisibleNonGapRepairStatus, VisibleNonGapRepairOp, (), ()>,
    pub dispatch_rules: &'a [FlagRow<VisibleNonGapDispatchDecision, 2>],
    pub collab_merge_rules: &'a [FlagRow<SessionHistoryCollabMergeAction, 3>],
    pub group_admission_rules: &'a [FlagRow<(bool, SessionHistoryGroupIdSource), 4>],
    pub last_opened_rules: &'a [FlagRow<SessionHistoryLastOpenedPick, 2>],
    pub remote_prune_rules: &'a [FlagRow<(SessionHistoryRemotePruneAction, bool), 6>],
}

pub const DEFAULT_SESSION_STORES_POLICY: SessionStoresPolicy<'static> = SessionStoresPolicy {
    repair_fsm: DEFAULT_REPAIR_LEDGER_FSM_POLICY,
    dispatch_rules: VISIBLE_NON_GAP_DISPATCH_RULES,
    collab_merge_rules: HISTORY_COLLAB_MERGE_RULES,
    group_admission_rules: HISTORY_GROUP_ADMISSION_RULES,
    last_opened_rules: HISTORY_LAST_OPENED_RULES,
    remote_prune_rules: HISTORY_REMOTE_PRUNE_RULES,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RepairWindowKey {
    pub request_start_index: u64,
    pub request_end_index: u64,
    pub tail_end_index: u64,
    pub target_revision: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BufferCommitDecision {
    pub should_commit: bool,
    pub next_revision: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GroupAdmissionOut {
    pub admit: bool,
    pub id_source: SessionHistoryGroupIdSource,
    pub resolved_group_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LastOpenedOut {
    pub pick: SessionHistoryLastOpenedPick,
    pub last_opened_session_name: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RemotePruneOut {
    pub action: SessionHistoryRemotePruneAction,
    pub marks_changed: bool,
}

const _: () = assert!(core::mem::size_of::<RepairWindowKey>() <= 128);
const _: () = assert!(core::mem::size_of::<BufferCommitDecision>() <= 128);
const _: () = assert!(core::mem::size_of::<GroupAdmissionOut>() <= 128);
const _: () = assert!(core::mem::size_of::<LastOpenedOut>() <= 128);
const _: () = assert!(core::mem::size_of::<RemotePruneOut>() <= 128);

// -----------------------------------------------------------------------------
// Pure Chip Functions
// -----------------------------------------------------------------------------

pub fn step_visible_non_gap_repair_status(
    policy: &SessionStoresPolicy<'_>,
    status: VisibleNonGapRepairStatus,
    op: VisibleNonGapRepairOp,
) -> Result<VisibleNonGapRepairStatus, &'static str> {
    step_fsm(&policy.repair_fsm, status, op).map(|tx| tx.to)
}

pub fn is_visible_non_gap_repair_in_flight(
    policy: &SessionStoresPolicy<'_>,
    has_entry: bool,
    status: VisibleNonGapRepairStatus,
    last_dispatch_at_ms: i64,
    now_ms: i64,
    stale_ms: i64,
) -> Result<bool, &'static str> {
    let clamped_dispatch = last_dispatch_at_ms.max(0);
    let age_ms = now_ms.saturating_sub(clamped_dispatch);
    let is_dispatched = logic::and(
        has_entry,
        cmp::eq(status, VisibleNonGapRepairStatus::Dispatched),
    );
    let within_window = logic::and(age_ms >= 0, age_ms < stale_ms);
    let decision = decide_flag_priority(
        &FlagRowPolicy {
            rules: policy.dispatch_rules,
        },
        [is_dispatched, within_window],
    )?;
    Ok(logic::and(
        has_entry,
        cmp::eq(
            decision,
            VisibleNonGapDispatchDecision::SuppressDuplicateDispatch,
        ),
    ))
}

pub fn can_fulfill_visible_non_gap_repair(
    policy: &SessionStoresPolicy<'_>,
    status: VisibleNonGapRepairStatus,
) -> Result<bool, &'static str> {
    let next = step_visible_non_gap_repair_status(
        policy,
        status,
        VisibleNonGapRepairOp::MarkFulfilled,
    )?;
    Ok(cmp::ne(next, status))
}

pub fn normalize_repair_window_key(
    request_start_index: i64,
    request_end_index: i64,
    tail_end_index: i64,
    target_revision: i64,
) -> RepairWindowKey {
    let start = request_start_index.max(0) as u64;
    let end = (request_end_index.max(0) as u64).max(start);
    let tail = tail_end_index.max(0) as u64;
    let rev = target_revision.max(0) as u64;
    RepairWindowKey {
        request_start_index: start,
        request_end_index: end,
        tail_end_index: tail,
        target_revision: rev,
    }
}

pub fn plan_visible_non_gap_repair_eviction(
    is_terminal: &[bool],
    requested_at_ms: &[u64],
    max_entries: usize,
) -> Vec<usize> {
    let count = is_terminal.len().min(requested_at_ms.len());
    let excess = count.saturating_sub(max_entries);
    let mut ranked: Vec<(bool, u64, usize)> = (0..count)
        .map(|idx| (logic::not(is_terminal[idx]), requested_at_ms[idx], idx))
        .collect();
    ranked.sort_by_key(|&(non_term, ts, idx)| (non_term, ts, idx));
    ranked
        .into_iter()
        .take(excess)
        .map(|(_, _, idx)| idx)
        .collect()
}

pub fn eval_buffer_commit_decision(
    skip_equal_check: bool,
    has_previous: bool,
    buffers_equal: bool,
    previous_revision: u64,
) -> BufferCommitDecision {
    let should_skip = logic::and3(logic::not(skip_equal_check), has_previous, buffers_equal);
    let should_commit = logic::not(should_skip);
    let next_revision = mux::mux2(
        should_commit,
        previous_revision.saturating_add(1),
        previous_revision,
    );
    BufferCommitDecision {
        should_commit,
        next_revision,
    }
}

pub fn are_gap_ranges_equal(left: &[(i64, i64)], right: &[(i64, i64)]) -> bool {
    logic::and(
        cmp::eq(left.len() as u64, right.len() as u64),
        left.iter()
            .zip(right.iter())
            .all(|(l, r)| logic::and(cmp::eq(l.0, r.0), cmp::eq(l.1, r.1))),
    )
}

pub fn are_cursors_equal(
    left: Option<(i64, i64, bool)>,
    right: Option<(i64, i64, bool)>,
) -> bool {
    cmp::eq(left, right)
}

pub fn eval_session_history_collab_merge(
    policy: &SessionStoresPolicy<'_>,
    is_explicitly_cleared: bool,
    has_canonical_collab_map: bool,
    merged_entry_count: usize,
) -> Result<SessionHistoryCollabMergeAction, &'static str> {
    decide_flag_priority(
        &FlagRowPolicy {
            rules: policy.collab_merge_rules,
        },
        [
            is_explicitly_cleared,
            has_canonical_collab_map,
            cmp::gt(merged_entry_count as u64, 0),
        ],
    )
}

pub fn eval_session_history_group_admission(
    policy: &SessionStoresPolicy<'_>,
    bridge_host: &str,
    raw_daemon_host_id: Option<&str>,
    canonical_daemon_host_id: Option<&str>,
    candidate_id: Option<&str>,
    computed_server_group_key: &str,
    session_count: usize,
) -> Result<GroupAdmissionOut, &'static str> {
    let raw_candidate = candidate_id.unwrap_or("");
    let has_owner = logic::or(
        logic::not(bridge_host.trim().is_empty()),
        raw_daemon_host_id
            .map(|s| logic::not(s.trim().is_empty()))
            .unwrap_or(false),
    );
    let has_sessions = cmp::gt(session_count as u64, 0);
    let has_candidate = logic::not(raw_candidate.trim().is_empty());
    let daemon_canonicalized = cmp::ne(canonical_daemon_host_id, raw_daemon_host_id);

    let (admit, id_source) = decide_flag_priority(
        &FlagRowPolicy {
            rules: policy.group_admission_rules,
        },
        [has_owner, has_sessions, has_candidate, daemon_canonicalized],
    )?;
    let resolved_group_id = mux::mux2_owned(
        cmp::eq(id_source, SessionHistoryGroupIdSource::PreserveCandidateId),
        raw_candidate.to_owned(),
        mux::mux2_owned(
            cmp::eq(id_source, SessionHistoryGroupIdSource::ComputedServerKey),
            computed_server_group_key.to_owned(),
            String::new(),
        ),
    );
    Ok(GroupAdmissionOut {
        admit,
        id_source,
        resolved_group_id,
    })
}

pub fn eval_session_history_last_opened(
    policy: &SessionStoresPolicy<'_>,
    primary_name: Option<&str>,
    primary_in_list: bool,
    primary_is_missing: bool,
    fallback_name: Option<&str>,
    fallback_in_list: bool,
    fallback_is_missing: bool,
) -> Result<LastOpenedOut, &'static str> {
    let p_trimmed = primary_name.unwrap_or("").trim();
    let f_trimmed = fallback_name.unwrap_or("").trim();
    let p_eligible = logic::and3(
        logic::not(p_trimmed.is_empty()),
        primary_in_list,
        logic::not(primary_is_missing),
    );
    let f_eligible = logic::and3(
        logic::not(f_trimmed.is_empty()),
        fallback_in_list,
        logic::not(fallback_is_missing),
    );
    let pick = decide_flag_priority(
        &FlagRowPolicy {
            rules: policy.last_opened_rules,
        },
        [p_eligible, f_eligible],
    )?;
    let last_opened_session_name = mux::mux2_owned(
        cmp::eq(pick, SessionHistoryLastOpenedPick::Primary),
        logic::not(p_trimmed.is_empty()).then(|| p_trimmed.to_owned()),
        mux::mux2_owned(
            cmp::eq(pick, SessionHistoryLastOpenedPick::Fallback),
            logic::not(f_trimmed.is_empty()).then(|| f_trimmed.to_owned()),
            None,
        ),
    );
    Ok(LastOpenedOut {
        pick,
        last_opened_session_name,
    })
}

pub fn eval_session_history_remote_prune(
    policy: &SessionStoresPolicy<'_>,
    is_unmatched_tail: bool,
    owner_matches: bool,
    remote_session_count: usize,
    projection_unchanged: bool,
    matched_any_group: bool,
    has_authoritative_catalog: bool,
) -> Result<RemotePruneOut, &'static str> {
    let (action, marks_changed) = decide_flag_priority(
        &FlagRowPolicy {
            rules: policy.remote_prune_rules,
        },
        [
            is_unmatched_tail,
            owner_matches,
            cmp::gt(remote_session_count as u64, 0),
            projection_unchanged,
            matched_any_group,
            has_authoritative_catalog,
        ],
    )?;
    Ok(RemotePruneOut {
        action,
        marks_changed,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn visible_non_gap_repair_ledger_fsm_and_in_flight_check() {
        let p = &DEFAULT_SESSION_STORES_POLICY;
        assert_eq!(
            step_visible_non_gap_repair_status(
                p,
                VisibleNonGapRepairStatus::Pending,
                VisibleNonGapRepairOp::RecordDispatch,
            )
            .unwrap(),
            VisibleNonGapRepairStatus::Dispatched
        );
        assert_eq!(
            step_visible_non_gap_repair_status(
                p,
                VisibleNonGapRepairStatus::Fulfilled,
                VisibleNonGapRepairOp::Supersede,
            )
            .unwrap(),
            VisibleNonGapRepairStatus::Fulfilled
        );
        assert!(is_visible_non_gap_repair_in_flight(
            p,
            true,
            VisibleNonGapRepairStatus::Dispatched,
            1_000,
            1_400,
            1_000,
        )
        .unwrap());
        assert!(!is_visible_non_gap_repair_in_flight(
            p,
            true,
            VisibleNonGapRepairStatus::Dispatched,
            1_000,
            2_000,
            1_000,
        )
        .unwrap());
        assert!(can_fulfill_visible_non_gap_repair(p, VisibleNonGapRepairStatus::Dispatched).unwrap());
        assert!(!can_fulfill_visible_non_gap_repair(p, VisibleNonGapRepairStatus::Fulfilled).unwrap());

        assert_eq!(
            plan_visible_non_gap_repair_eviction(
                &[false, true, true, false],
                &[10, 50, 20, 5],
                2,
            ),
            vec![2, 1]
        );
        let key = normalize_repair_window_key(-5, 3, -1, 7);
        assert_eq!((key.request_start_index, key.request_end_index, key.tail_end_index, key.target_revision), (0, 3, 0, 7));
    }

    #[test]
    fn buffer_store_commit_and_equality_helpers_work() {
        assert_eq!(
            eval_buffer_commit_decision(false, true, true, 5),
            BufferCommitDecision { should_commit: false, next_revision: 5 }
        );
        assert_eq!(
            eval_buffer_commit_decision(true, true, true, 5),
            BufferCommitDecision { should_commit: true, next_revision: 6 }
        );
        assert!(are_gap_ranges_equal(&[(0, 4), (8, 12)], &[(0, 4), (8, 12)]));
        assert!(!are_gap_ranges_equal(&[(0, 4)], &[(0, 5)]));
        assert!(are_cursors_equal(Some((2, 3, true)), Some((2, 3, true))));
        assert!(!are_cursors_equal(Some((2, 3, true)), None));
    }

    #[test]
    fn session_history_storage_policies_match_all_tables() {
        let p = &DEFAULT_SESSION_STORES_POLICY;
        assert_eq!(
            eval_session_history_collab_merge(p, true, false, 0).unwrap(),
            SessionHistoryCollabMergeAction::ClearAuthoritativeEmpty
        );
        assert_eq!(
            eval_session_history_collab_merge(p, false, false, 2).unwrap(),
            SessionHistoryCollabMergeAction::EmitMergedCollab
        );

        let adm = eval_session_history_group_admission(
            p,
            "100.77.11.8",
            Some("raw-id"),
            Some("raw-id"),
            Some("cand-1"),
            "computed-key",
            2,
        )
        .unwrap();
        assert_eq!((adm.admit, adm.id_source, adm.resolved_group_id.as_str()), (true, SessionHistoryGroupIdSource::PreserveCandidateId, "cand-1"));

        let last = eval_session_history_last_opened(
            p,
            Some("old"),
            false,
            false,
            Some(" main "),
            true,
            false,
        )
        .unwrap();
        assert_eq!((last.pick, last.last_opened_session_name.as_deref()), (SessionHistoryLastOpenedPick::Fallback, Some("main")));

        let prune = eval_session_history_remote_prune(p, true, false, 3, false, false, true).unwrap();
        assert_eq!((prune.action, prune.marks_changed), (SessionHistoryRemotePruneAction::CreateCatalogGroup, true));
    }

    #[test]
    fn table_swap_mutates_dispatch_and_history_policies() {
        const ALT_DISPATCH: &[FlagRow<VisibleNonGapDispatchDecision, 2>] = &[
            FlagRow { when: [ANY, ANY], out: VisibleNonGapDispatchDecision::AllowDispatch },
        ];
        const ALT_COLLAB: &[FlagRow<SessionHistoryCollabMergeAction, 3>] = &[
            FlagRow { when: [ANY, ANY, ANY], out: SessionHistoryCollabMergeAction::OmitEmptyCollab },
        ];
        let alt = SessionStoresPolicy {
            dispatch_rules: ALT_DISPATCH,
            collab_merge_rules: ALT_COLLAB,
            ..DEFAULT_SESSION_STORES_POLICY
        };
        assert!(!is_visible_non_gap_repair_in_flight(
            &alt,
            true,
            VisibleNonGapRepairStatus::Dispatched,
            1_000,
            1_100,
            1_000,
        )
        .unwrap());
        assert_eq!(
            eval_session_history_collab_merge(&alt, true, false, 5).unwrap(),
            SessionHistoryCollabMergeAction::OmitEmptyCollab
        );
    }
}
