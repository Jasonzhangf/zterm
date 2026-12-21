// @chip:circuit-pure
//! Daemon transfer paste-image target classification and policy decision chips.
//!
//! Zero handwritten `if` / `match`: paste target classification and the
//! `DaemonPasteImagePolicy` decision table evaluate through the shared
//! `pipeline_runtime::operators` base operator library (`logic`, `lut`).

use pipeline_runtime::operators::{logic, lut};
use serde_json::Value;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PasteDecisionSpecRow {
    pub state: &'static str,
    pub fact: &'static str,
    pub op: &'static str,
}

// @table:decisions object=DaemonPasteImagePolicy module=daemon-transfer
pub const PASTE_IMAGE_DECISION_SPEC: &[PasteDecisionSpecRow] = &[
    PasteDecisionSpecRow {
        state: "validated_upload",
        fact: "clipboard_only",
        op: "copy_clipboard_only",
    },
    PasteDecisionSpecRow {
        state: "validated_upload",
        fact: "unsupported_paste_target",
        op: "reject_unsupported_paste_target",
    },
    PasteDecisionSpecRow {
        state: "validated_upload",
        fact: "remote_window_missing_target",
        op: "reject_missing_remote_target",
    },
    PasteDecisionSpecRow {
        state: "validated_upload",
        fact: "remote_window_media_unavailable",
        op: "reject_media_unavailable",
    },
    PasteDecisionSpecRow {
        state: "validated_upload",
        fact: "remote_window_ready",
        op: "paste_remote_window",
    },
    PasteDecisionSpecRow {
        state: "validated_upload",
        fact: "terminal_missing_session",
        op: "reject_missing_session",
    },
    PasteDecisionSpecRow {
        state: "validated_upload",
        fact: "terminal_unknown_session",
        op: "reject_unknown_session",
    },
    PasteDecisionSpecRow {
        state: "validated_upload",
        fact: "terminal_session_ready",
        op: "paste_terminal_session",
    },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PasteImageDecisionFacts {
    pub clipboard_only: bool,
    pub has_unsupported_target_kind: bool,
    pub is_remote_window: bool,
    pub has_remote_window_target: bool,
    pub media_available: bool,
    pub has_session_name: bool,
    pub session_exists: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PasteImageApprovedAction {
    CopyClipboardOnly,
    PasteToRemoteWindow,
    PasteToTerminalSession,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PasteTargetClassification<'a> {
    pub kind: Option<&'a str>,
    pub has_unsupported_target_kind: bool,
    pub is_remote_window: bool,
    pub has_remote_window_target: bool,
    pub stream_id: &'a str,
    pub target_id: &'a str,
    pub paste_shortcut: Option<&'a str>,
}

pub fn classify_paste_target(paste_target: Option<&Value>) -> PasteTargetClassification<'_> {
    paste_target
        .filter(|value| !value.is_null())
        .map(classify_present_paste_target)
        .unwrap_or(PasteTargetClassification {
            kind: None,
            has_unsupported_target_kind: false,
            is_remote_window: false,
            has_remote_window_target: false,
            stream_id: "",
            target_id: "",
            paste_shortcut: None,
        })
}

fn classify_present_paste_target(target: &Value) -> PasteTargetClassification<'_> {
    let kind = target.get("kind").and_then(Value::as_str).map(str::trim);
    let stream_id = target
        .get("streamId")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let target_id = target
        .get("targetId")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let paste_shortcut = target
        .get("pasteShortcut")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let has_window_field = logic::or3(
        target.get("streamId").is_some(),
        target.get("targetId").is_some(),
        target.get("pasteShortcut").is_some(),
    );
    let is_remote_window = logic::or(
        kind == Some("remote-window"),
        logic::and(kind.is_none(), has_window_field),
    );
    let supported_kind = logic::or3(
        kind.is_none(),
        kind == Some("remote-window"),
        kind == Some("terminal"),
    );
    PasteTargetClassification {
        kind,
        has_unsupported_target_kind: logic::not(supported_kind),
        is_remote_window,
        has_remote_window_target: logic::and(!stream_id.is_empty(), !target_id.is_empty()),
        stream_id,
        target_id,
        paste_shortcut,
    }
}

pub fn resolve_paste_image_decision(
    rules: &[PasteDecisionSpecRow],
    facts: PasteImageDecisionFacts,
) -> Result<PasteImageApprovedAction, String> {
    let matched_op = lut::pla_unique(
        rules,
        |row| {
            logic::and(
                row.state == "validated_upload",
                paste_rule_holds(row.fact, facts),
            )
        },
        |row| Ok(row.op),
    )
    .map_err(str::to_string)?;
    let mapped = lut::map_key_or(
        &[
            (
                "copy_clipboard_only",
                Ok(PasteImageApprovedAction::CopyClipboardOnly),
            ),
            (
                "paste_remote_window",
                Ok(PasteImageApprovedAction::PasteToRemoteWindow),
            ),
            (
                "paste_terminal_session",
                Ok(PasteImageApprovedAction::PasteToTerminalSession),
            ),
            (
                "reject_unsupported_paste_target",
                Err("unsupported pasteTarget kind"),
            ),
            (
                "reject_missing_remote_target",
                Err("remote-window paste requires both streamId and targetId"),
            ),
            (
                "reject_media_unavailable",
                Err("media service is unavailable for remote-window paste"),
            ),
            (
                "reject_missing_session",
                Err("terminal paste requires an explicit target sessionName"),
            ),
            (
                "reject_unknown_session",
                Err("target terminal session not found"),
            ),
        ],
        &matched_op,
        Err("unsupported paste target"),
    )
    .unwrap_or(Err("unsupported paste target"));
    mapped.map_err(str::to_string)
}

pub(crate) fn paste_rule_holds(fact: &str, facts: PasteImageDecisionFacts) -> bool {
    let after_clipboard = logic::not(facts.clipboard_only);
    let after_target_kind = logic::and(after_clipboard, logic::not(facts.has_unsupported_target_kind));
    let terminal_target = logic::and(after_target_kind, logic::not(facts.is_remote_window));
    let rows = [
        ("clipboard_only", facts.clipboard_only),
        (
            "unsupported_paste_target",
            logic::and(after_clipboard, facts.has_unsupported_target_kind),
        ),
        (
            "remote_window_missing_target",
            logic::and3(
                after_target_kind,
                facts.is_remote_window,
                logic::not(facts.has_remote_window_target),
            ),
        ),
        (
            "remote_window_media_unavailable",
            logic::and4(
                after_target_kind,
                facts.is_remote_window,
                facts.has_remote_window_target,
                logic::not(facts.media_available),
            ),
        ),
        (
            "remote_window_ready",
            logic::and4(
                after_target_kind,
                facts.is_remote_window,
                facts.has_remote_window_target,
                facts.media_available,
            ),
        ),
        (
            "terminal_missing_session",
            logic::and(terminal_target, logic::not(facts.has_session_name)),
        ),
        (
            "terminal_unknown_session",
            logic::and3(
                terminal_target,
                facts.has_session_name,
                logic::not(facts.session_exists),
            ),
        ),
        (
            "terminal_session_ready",
            logic::and3(
                terminal_target,
                facts.has_session_name,
                facts.session_exists,
            ),
        ),
    ];
    lut::map_key_or(&rows, &fact, false).unwrap_or(false)
}

#[cfg(test)]
mod tests {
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
}