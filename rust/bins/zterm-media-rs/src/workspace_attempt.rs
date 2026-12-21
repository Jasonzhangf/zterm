use crate::encoder_pool::{release_stream_owner, AppState};
use crate::virtual_stage::WorkspacePlacement;
use serde_json::{json, Value};
use std::sync::Arc;

// Separate from app-page (-1), ordinary groups (-2..-10) and fixed atlases (-11).
pub(crate) const WINDOW_PID: i32 = -12;

/// Attached to the live stream, so every exit drops an uncommitted placement.
pub(crate) struct Attempt {
    id: String,
    start: String,
    placement: Option<WorkspacePlacement>,
    committed: bool,
    pub(crate) connected: bool,
}

impl Attempt {
    pub(crate) fn new(id: &str, start: &str, placement: Option<WorkspacePlacement>) -> Self {
        Self {
            id: id.into(),
            start: start.into(),
            placement,
            committed: false,
            connected: false,
        }
    }
    pub(crate) fn pending(&self) -> bool {
        !self.committed
    }
    fn commit(&mut self) -> Result<(), &'static str> {
        if let Some(placement) = &mut self.placement {
            placement.commit()?;
        }
        self.placement = None;
        self.committed = true;
        Ok(())
    }
    fn cancel(&mut self) -> Result<(), &'static str> {
        if let Some(placement) = &mut self.placement {
            placement.rollback()?;
        }
        self.placement = None;
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Action {
    Commit,
    Cancel,
    Committed,
    Absent,
}

// (action, pending on this connection, epoch supplied, current transport, plan).
// Cancellation may precede the offer, but must always match the start request.
const DECISIONS: &[(&str, Option<bool>, bool, Option<bool>, Action)] = &[
    ("commit", Some(true), true, Some(true), Action::Commit),
    ("commit", Some(false), true, None, Action::Committed),
    ("cancel", Some(true), true, None, Action::Cancel),
    ("cancel", Some(true), false, None, Action::Cancel),
    ("cancel", None, true, None, Action::Absent),
    ("cancel", None, false, None, Action::Absent),
];

fn plan(
    payload: &Value,
    conn: u64,
    active: Option<(u64, u64, &Attempt)>,
) -> Result<Action, &'static str> {
    let field = |name: &str| {
        payload[name]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .ok_or("invalid_workspace_request")
    };
    field("requestId")?;
    let id = field("streamId")?;
    let start = field("workspaceRequestId")?;
    let action = field("workspaceAction")?;
    if field("workspaceAttemptId")? != id || field("streamGroupId")? != id {
        return Err("workspace_id_mismatch");
    }
    let epoch = payload
        .get("workspaceEpoch")
        .map(|_| field("workspaceEpoch"))
        .transpose()?;
    if let Some((owner, generation, attempt)) = active {
        if owner != conn
            || attempt.id != id
            || attempt.start != start
            || epoch.is_some_and(|value| value != generation.to_string())
        {
            return Err("workspace_instance_mismatch");
        }
    }
    let pending = active.map(|(_, _, attempt)| attempt.pending());
    let connected = active.map(|(_, _, attempt)| attempt.connected);
    appsdk_table_engine::find_rule(DECISIONS, |rule| {
        (rule.0, rule.1, rule.2) == (action, pending, epoch.is_some())
            && (rule.3.is_none() || rule.3 == connected)
    })?
    .map(|rule| rule.4)
    .ok_or("workspace_decision_not_allowed")
}

#[cfg(target_os = "macos")]
fn with_live_capture(
    source: &std::sync::Weak<zterm_capture_vt::LatestFrameSlot>,
    apply: impl FnOnce() -> Result<(), &'static str>,
) -> Result<(), &'static str> {
    source.upgrade().and_then(|slot| slot.while_open(apply))
        .ok_or("workspace_capture_stopped")?
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum WorkspaceCommitFocusDisposition {
    Commit,
    CommitWithWarn,
    RejectCaptureStopped,
}

#[derive(Clone, Copy)]
struct WorkspaceCommitFocusRule {
    has_window_target: bool,
    focus_ok: Option<bool>,
    capture_live: Option<bool>,
    disposition: WorkspaceCommitFocusDisposition,
}

// @table:decisions object=WorkspaceAction module=workspace_attempt
const WORKSPACE_COMMIT_FOCUS_RULES: &[WorkspaceCommitFocusRule] = &[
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

fn resolve_workspace_commit_focus(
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

pub(crate) async fn focus_window(pid: i32, wid: u32) -> Result<(), &'static str> {
    tokio::task::spawn_blocking(move || zterm_input::focus_specific_window(pid, wid))
        .await
        .map_err(|_| "workspace_focus_failed")?
        .then_some(())
        .ok_or("workspace_focus_failed")
}

#[cfg(target_os = "macos")]
#[tokio::test]
async fn failed_native_focus_cannot_confirm_a_workspace_switch() {
    // Invalid PID returns before calling the system accessibility API.
    assert_eq!(focus_window(0, 23).await, Err("workspace_focus_failed"));
}

async fn execute(
    state: &Arc<AppState>,
    conn: u64,
    payload: &Value,
) -> Result<&'static str, &'static str> {
    let _transition = state.stage_transition.lock().await;
    let mut streams = state.active_streams.lock().await;
    let id = payload["streamId"]
        .as_str()
        .ok_or("workspace_stream_missing")?;
    let live = streams
        .get(id)
        .map(|owner| {
            if payload["targetId"] != owner.target_id {
                return Err("workspace_target_mismatch");
            }
            owner
                .workspace_attempt
                .as_ref()
                .map(|a| (owner.owner_conn_id, owner.epoch, a))
                .ok_or("not_workspace_candidate")
        })
        .transpose()?;
    match plan(payload, conn, live)? {
        Action::Absent => {
            Ok("inactive")
        }
        Action::Committed => {
            #[cfg(target_os = "macos")]
            with_live_capture(&streams.get(id).ok_or("workspace_stream_missing")?.source_slot, || Ok(()))?;
            Ok("committed")
        }
        Action::Commit => {
            let (pid, wid, capture_live) = {
                let owner = streams.get(id).ok_or("workspace_stream_missing")?;
                crate::workspace_access::authorize_commit(conn, owner)?;
                #[cfg(target_os = "macos")]
                let live = with_live_capture(&owner.source_slot, || Ok(())).is_ok();
                #[cfg(not(target_os = "macos"))]
                let live = true;
                if !live {
                    return Err("workspace_capture_stopped");
                }
                (owner.focused_pid, owner.focused_window_id, live)
            };
            let has_window_target = pid > 0 && wid > 0;
            let focus_ok = if has_window_target {
                if crate::ontology::decide_host_os_focus(
                    crate::ontology::HostOsFocusTrigger::WorkspaceCommit,
                ) == crate::ontology::HostOsFocusDecision::FocusInteractedWindow
                {
                    focus_window(pid, wid).await.is_ok()
                } else {
                    tokio::task::spawn_blocking(move || {
                        zterm_input::ensure_window_capturable(pid, wid).is_some()
                            || zterm_input::is_window_alive(wid)
                    })
                    .await
                    .unwrap_or(false)
                }
            } else {
                true
            };
            match resolve_workspace_commit_focus(has_window_target, focus_ok, capture_live) {
                WorkspaceCommitFocusDisposition::Commit => {}
                WorkspaceCommitFocusDisposition::CommitWithWarn => {
                    tracing::warn!(stream_id = %id, pid, wid, "workspace focus unavailable; committing live capture anyway");
                }
                WorkspaceCommitFocusDisposition::RejectCaptureStopped => {
                    return Err("workspace_focus_failed");
                }
            }
            let owner = streams.get_mut(id).ok_or("workspace_stream_missing")?;
            let attempt = owner
                .workspace_attempt
                .as_mut()
                .ok_or("not_workspace_candidate")?;
            // A secondary SCStream can stop while the OS raises the primary.
            // Serialize the final placement write with the source-stop callback.
            #[cfg(target_os = "macos")]
            with_live_capture(&owner.source_slot, || attempt.commit())?;
            #[cfg(not(target_os = "macos"))]
            attempt.commit()?;
            for (stream_id, active) in streams.iter_mut() {
                if active.owner_conn_id == conn {
                    active.is_focused = stream_id == id;
                }
            }
            drop(streams);
            crate::encoder_pool::reconcile_all_encoders(state).await;
            Ok("committed")
        }
        Action::Cancel => {
            let owner = streams.get_mut(id).ok_or("workspace_stream_missing")?;
            owner
                .workspace_attempt
                .as_mut()
                .ok_or("not_workspace_candidate")?
                .cancel()?;
            let removed = streams.remove(id).ok_or("workspace_stream_missing")?;
            drop(streams);
            drop(_transition);
            release_stream_owner(removed, state).await;
            Ok("cancelled")
        }
    }
}

pub(crate) async fn resolve(state: &Arc<AppState>, conn: u64, payload: &Value) -> Value {
    let result = execute(state, conn, payload).await;
    decision_reply(payload, result)
}

pub(crate) fn decision_reply(payload: &Value, result: Result<&str, &str>) -> Value {
    let mut reply = json!({"type":"remote-window-stream-quality-result","payload":{
        "accepted":result.is_ok(), "status":if result.is_ok() {"applied"} else {"rejected"},
        "requestedVideoProfile":payload["videoProfile"],
    }});
    for key in [
        "requestId",
        "streamId",
        "streamGroupId",
        "mediaPlan",
        "mediaPlanVersion",
        "revision",
        "targetId",
        "workspaceAction",
        "workspaceRequestId",
        "workspaceAttemptId",
        "workspaceEpoch",
    ] {
        if let Some(value) = payload.get(key) {
            reply["payload"][key] = value.clone();
        }
    }
    match result {
        Ok(reason) => reply["payload"]["reason"] = json!(reason),
        Err(reason) => {
            reply["payload"]["reason"] = json!(reason);
            let message = "主机未确认本次布局操作。";
            reply["payload"]["error"] = json!({"code":reason,"message":message});
        }
    }
    reply
}

#[cfg(test)]
mod tests {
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
}
