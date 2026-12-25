//! Pure workspace commit focus policy table.

include!("generated/workspace_attempt_policy_tables.rs");
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum WorkspaceCommitFocusDisposition {
    Commit,
    CommitWithWarn,
    RejectCaptureStopped,
}

#[derive(Clone, Copy)]
pub(crate) struct WorkspaceCommitFocusRule {
    pub(crate) has_window_target: bool,
    pub(crate) focus_ok: Option<bool>,
    pub(crate) capture_live: Option<bool>,
    pub(crate) disposition: WorkspaceCommitFocusDisposition,
}


pub(crate) fn resolve_workspace_commit_focus(
    has_window_target: bool,
    focus_ok: bool,
    capture_live: bool,
) -> WorkspaceCommitFocusDisposition {
    appsdk_table_engine::find_rule(WORKSPACE_COMMIT_FOCUS_RULES, |r| {
        r.has_window_target == has_window_target
            && r.focus_ok.is_none_or(|v| v == focus_ok)
            && r.capture_live.is_none_or(|v| v == capture_live)
    })
    .ok()
    .flatten()
    .map(|r| r.disposition)
    .unwrap_or(WorkspaceCommitFocusDisposition::RejectCaptureStopped)
}
