//! Pure workspace commit focus policy table.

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

// @table:decisions object=WorkspaceAction module=workspace_attempt
pub(crate) const WORKSPACE_COMMIT_FOCUS_RULES: &[WorkspaceCommitFocusRule] = &[
    WorkspaceCommitFocusRule {
        has_window_target: false,
        focus_ok: None,
        capture_live: None,
        disposition: WorkspaceCommitFocusDisposition::Commit,
    },
    WorkspaceCommitFocusRule {
        has_window_target: true,
        focus_ok: Some(true),
        capture_live: None,
        disposition: WorkspaceCommitFocusDisposition::Commit,
    },
    WorkspaceCommitFocusRule {
        has_window_target: true,
        focus_ok: Some(false),
        capture_live: Some(true),
        disposition: WorkspaceCommitFocusDisposition::CommitWithWarn,
    },
    WorkspaceCommitFocusRule {
        has_window_target: true,
        focus_ok: Some(false),
        capture_live: Some(false),
        disposition: WorkspaceCommitFocusDisposition::RejectCaptureStopped,
    },
];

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
