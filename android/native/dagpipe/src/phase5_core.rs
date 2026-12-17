//! DAGpipe Phase 5 compile-time 4-slot `#[compile_chips(typed)]` circuits for
//! Android session shell lifecycle and preview lattice projection.
//! Zero dynamic JSON-DOM `Runtime::new` / `Registry` interpretation.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, Inspection, StaticChain};
use pipeline_runtime::CompileError;
use serde_json::{json, Map, Value};

pub const SHELL_LIFECYCLE_GRAPH_ID: &str = "android.session_shell_lifecycle";
pub const PREVIEW_LATTICE_GRAPH_ID: &str = "android.session_preview_lattice";
pub const PHASE5_GRAPH_VERSION: &str = "0.1";

// ---------------------------------------------------------------------------
// 1. Session Shell Lifecycle (`android.session_shell_lifecycle.chips`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct ShellLifecycleColdPolicy {
    pub default_visible: bool,
    pub default_body_subscribed: bool,
    pub default_target_match: bool,
    pub subscribed_state: &'static str,
    pub projected_state: &'static str,
    pub missing_session_id_err: &'static str,
}

pub const DEFAULT_SHELL_LIFECYCLE_COLD_POLICY: ShellLifecycleColdPolicy =
    ShellLifecycleColdPolicy {
        default_visible: true,
        default_body_subscribed: true,
        default_target_match: true,
        subscribed_state: "subscribed",
        projected_state: "projected",
        missing_session_id_err: "open tab requires sessionId",
    };

#[derive(Debug, Clone)]
pub struct ShellLifecycleHotInput {
    pub session_id: String,
    pub visible: Option<bool>,
    pub requested_reattach: bool,
    pub body_subscribed: Option<bool>,
    pub generation: Option<String>,
    pub target_match: Option<bool>,
}

#[derive(Debug, Clone)]
pub struct OpenedShellSession {
    pub session_id: String,
    pub visible: bool,
    pub requested_reattach: bool,
    pub body_subscribed: bool,
    pub generation: Option<String>,
    pub target_match: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReattachedShellSession {
    pub session_id: String,
    pub visible: bool,
    pub mode: &'static str,
    pub action: &'static str,
    pub generation: Option<String>,
    pub body_subscribed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShellLifecycleReceipt {
    pub session_id: String,
    pub visible: bool,
    pub mode: &'static str,
    pub action: &'static str,
    pub generation: Option<String>,
    pub body_subscribed: bool,
    pub subscribed_state: &'static str,
    pub projected_state: &'static str,
}

fn chip_open_and_activate_tab(
    cold: &ShellLifecycleColdPolicy,
    hot: ShellLifecycleHotInput,
) -> Result<OpenedShellSession, String> {
    if hot.session_id.is_empty() {
        return Err(cold.missing_session_id_err.into());
    }
    Ok(OpenedShellSession {
        session_id: hot.session_id,
        visible: hot.visible.unwrap_or(cold.default_visible),
        requested_reattach: hot.requested_reattach,
        body_subscribed: hot.body_subscribed.unwrap_or(cold.default_body_subscribed),
        generation: hot.generation,
        target_match: hot.target_match.unwrap_or(cold.default_target_match),
    })
}

fn chip_reattach_and_subscribe_session(
    _cold: &ShellLifecycleColdPolicy,
    opened: OpenedShellSession,
) -> Result<ReattachedShellSession, String> {
    let mode = if opened.requested_reattach {
        "reattach"
    } else {
        "bind"
    };
    let action = if opened.requested_reattach && opened.target_match {
        "reattach"
    } else {
        "bind"
    };
    Ok(ReattachedShellSession {
        session_id: opened.session_id,
        visible: opened.visible,
        mode,
        action,
        generation: opened.generation,
        body_subscribed: opened.body_subscribed,
    })
}

fn chip_project_shell_surfaces(
    cold: &ShellLifecycleColdPolicy,
    reattached: ReattachedShellSession,
) -> Result<ShellLifecycleReceipt, String> {
    Ok(ShellLifecycleReceipt {
        session_id: reattached.session_id,
        visible: reattached.visible,
        mode: reattached.mode,
        action: reattached.action,
        generation: reattached.generation,
        body_subscribed: reattached.body_subscribed,
        subscribed_state: cold.subscribed_state,
        projected_state: cold.projected_state,
    })
}

#[compile_chips(typed)]
pub fn session_shell_lifecycle_chips() -> impl CompositeChip<
    ShellLifecycleColdPolicy,
    ShellLifecycleHotInput,
    ShellLifecycleReceipt,
> {
    StaticChain::bind_chips(
        "android.session_shell_lifecycle.chips",
        "shell_request",
        "shell_receipt",
        [
            Chip::new(
                "open_and_activate_tab",
                "shell_request",
                "opened_session",
                Effect::Pure,
                chip_open_and_activate_tab,
            ),
            Chip::new(
                "reattach_and_subscribe_session",
                "opened_session",
                "reattached_session",
                Effect::Pure,
                chip_reattach_and_subscribe_session,
            ),
            Chip::new(
                "project_shell_surfaces",
                "reattached_session",
                "shell_receipt",
                Effect::Pure,
                chip_project_shell_surfaces,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// 2. Session Preview Lattice (`android.session_preview_lattice.chips`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct PreviewLatticeColdPolicy {
    pub applied_state: &'static str,
    pub skipped_state: &'static str,
    pub missing_session_id_err: &'static str,
}

pub const DEFAULT_PREVIEW_LATTICE_COLD_POLICY: PreviewLatticeColdPolicy =
    PreviewLatticeColdPolicy {
        applied_state: "applied",
        skipped_state: "skipped",
        missing_session_id_err: "preview open requires sessionId",
    };

#[derive(Debug, Clone)]
pub struct PreviewLatticeHotInput {
    pub session_id: String,
    pub cell_count: usize,
    pub selected_cell_id: String,
    pub pan_direction: String,
}

#[derive(Debug, Clone)]
pub struct OpenedPreviewLattice {
    pub session_id: String,
    pub selected_cell_id: String,
    pub pan_direction: String,
}

#[derive(Debug, Clone)]
pub struct EvaluatedPreviewFocus {
    pub session_id: String,
    pub selected_cell_id: String,
    pub has_selection: bool,
    pub pan_direction: String,
    pub has_pan: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreviewLatticeReceipt {
    pub session_id: String,
    pub selected_cell_id: String,
    pub selection_state: &'static str,
    pub pan_direction: String,
    pub pan_state: &'static str,
}

fn chip_open_preview_lattice(
    cold: &PreviewLatticeColdPolicy,
    hot: PreviewLatticeHotInput,
) -> Result<OpenedPreviewLattice, String> {
    let _ = hot.cell_count;
    if hot.session_id.is_empty() {
        return Err(cold.missing_session_id_err.into());
    }
    Ok(OpenedPreviewLattice {
        session_id: hot.session_id,
        selected_cell_id: hot.selected_cell_id,
        pan_direction: hot.pan_direction,
    })
}

fn chip_evaluate_select_and_pan(
    _cold: &PreviewLatticeColdPolicy,
    opened: OpenedPreviewLattice,
) -> Result<EvaluatedPreviewFocus, String> {
    let has_selection = !opened.selected_cell_id.is_empty();
    let has_pan = !opened.pan_direction.is_empty();
    Ok(EvaluatedPreviewFocus {
        session_id: opened.session_id,
        selected_cell_id: opened.selected_cell_id,
        has_selection,
        pan_direction: opened.pan_direction,
        has_pan,
    })
}

fn chip_apply_preview_focus(
    cold: &PreviewLatticeColdPolicy,
    evaluated: EvaluatedPreviewFocus,
) -> Result<PreviewLatticeReceipt, String> {
    Ok(PreviewLatticeReceipt {
        session_id: evaluated.session_id,
        selected_cell_id: evaluated.selected_cell_id,
        selection_state: if evaluated.has_selection {
            cold.applied_state
        } else {
            cold.skipped_state
        },
        pan_direction: evaluated.pan_direction,
        pan_state: if evaluated.has_pan {
            cold.applied_state
        } else {
            cold.skipped_state
        },
    })
}

#[compile_chips(typed)]
pub fn session_preview_lattice_chips() -> impl CompositeChip<
    PreviewLatticeColdPolicy,
    PreviewLatticeHotInput,
    PreviewLatticeReceipt,
> {
    StaticChain::bind_chips(
        "android.session_preview_lattice.chips",
        "preview_request",
        "preview_receipt",
        [
            Chip::new(
                "open_preview_lattice",
                "preview_request",
                "opened_lattice",
                Effect::Pure,
                chip_open_preview_lattice,
            ),
            Chip::new(
                "evaluate_select_and_pan",
                "opened_lattice",
                "evaluated_focus",
                Effect::Pure,
                chip_evaluate_select_and_pan,
            ),
            Chip::new(
                "apply_preview_focus",
                "evaluated_focus",
                "preview_receipt",
                Effect::Pure,
                chip_apply_preview_focus,
            ),
        ],
    )
}

pub fn inspect_phase5_chips() -> [Inspection; 2] {
    [
        session_shell_lifecycle_chips().inspect(),
        session_preview_lattice_chips().inspect(),
    ]
}

pub fn compile_phase5_graphs() -> Result<Vec<String>, CompileError> {
    let _ = inspect_phase5_chips();
    Ok(vec![
        format!("{SHELL_LIFECYCLE_GRAPH_ID}@{PHASE5_GRAPH_VERSION}"),
        format!("{PREVIEW_LATTICE_GRAPH_ID}@{PHASE5_GRAPH_VERSION}"),
    ])
}

fn get_obj<'a>(parent: &'a Map<String, Value>, key: &str) -> Option<&'a Map<String, Value>> {
    parent.get(key).and_then(Value::as_object)
}

pub fn run_phase5_shell_lifecycle_json(input_json: String) -> serde_json::Result<Value> {
    let request: Value = serde_json::from_str(&input_json)?;
    let empty = Map::new();
    let inputs = request
        .get("inputs")
        .and_then(Value::as_object)
        .unwrap_or(&empty);
    let open_intent = get_obj(inputs, "arc.open_tab_intent").unwrap_or(&empty);
    let shell_state = get_obj(inputs, "arc.shell_state").unwrap_or(&empty);
    let lifecycle_demand = get_obj(inputs, "arc.lifecycle_demand").unwrap_or(&empty);
    let transport_proj = get_obj(inputs, "arc.native_transport_projection").unwrap_or(&empty);

    let hot = ShellLifecycleHotInput {
        session_id: open_intent
            .get("sessionId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        visible: shell_state.get("visible").and_then(Value::as_bool),
        requested_reattach: lifecycle_demand.get("mode").and_then(Value::as_str)
            == Some("reattach"),
        body_subscribed: lifecycle_demand
            .get("bodySubscribed")
            .and_then(Value::as_bool),
        generation: transport_proj
            .get("generation")
            .and_then(Value::as_str)
            .map(str::to_string),
        target_match: transport_proj.get("targetMatch").and_then(Value::as_bool),
    };

    Ok(
        match session_shell_lifecycle_chips().run(&DEFAULT_SHELL_LIFECYCLE_COLD_POLICY, hot) {
            Ok(receipt) => json!({
                "ok": true,
                "outputs": {
                    "arc.body_subscription": {
                        "sessionId": receipt.session_id,
                        "bodySubscribed": receipt.body_subscribed,
                        "state": receipt.subscribed_state,
                    },
                    "arc.shell_projection": {
                        "sessionId": receipt.session_id,
                        "visible": receipt.visible,
                        "state": receipt.projected_state,
                    },
                    "arc.quickbar_projection": {
                        "sessionId": receipt.session_id,
                        "state": receipt.projected_state,
                    },
                    "arc.copy_projection": {
                        "sessionId": receipt.session_id,
                        "state": receipt.projected_state,
                    },
                    "arc.keyboard_lift": {
                        "sessionId": receipt.session_id,
                        "state": receipt.projected_state,
                    }
                }
            }),
            Err(error) => json!({ "ok": false, "error": error }),
        },
    )
}

pub fn run_phase5_preview_lattice_json(input_json: String) -> serde_json::Result<Value> {
    let request: Value = serde_json::from_str(&input_json)?;
    let empty = Map::new();
    let inputs = request
        .get("inputs")
        .and_then(Value::as_object)
        .unwrap_or(&empty);
    let preview_open = get_obj(inputs, "arc.preview_open_intent").unwrap_or(&empty);
    let preview_select = get_obj(inputs, "arc.preview_select").unwrap_or(&empty);
    let focus_pan = get_obj(inputs, "arc.focus_pan").unwrap_or(&empty);

    let hot = PreviewLatticeHotInput {
        session_id: preview_open
            .get("sessionId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        cell_count: preview_open
            .get("cells")
            .and_then(Value::as_array)
            .map_or(0, Vec::len),
        selected_cell_id: preview_select
            .get("cellId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        pan_direction: focus_pan
            .get("direction")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
    };

    Ok(
        match session_preview_lattice_chips().run(&DEFAULT_PREVIEW_LATTICE_COLD_POLICY, hot) {
            Ok(receipt) => json!({
                "ok": true,
                "outputs": {
                    "arc.focus_selection": {
                        "sessionId": receipt.session_id,
                        "cellId": receipt.selected_cell_id,
                        "state": receipt.selection_state,
                    },
                    "arc.focus_panned": {
                        "sessionId": receipt.session_id,
                        "direction": receipt.pan_direction,
                        "state": receipt.pan_state,
                    }
                }
            }),
            Err(error) => json!({ "ok": false, "error": error }),
        },
    )
}

#[cfg(test)]
mod chip_tests {
    use super::*;

    #[test]
    fn reattach_with_matching_target_reuses_generation_and_cold_swap_flips_visibility() {
        let receipt = session_shell_lifecycle_chips()
            .run(
                &DEFAULT_SHELL_LIFECYCLE_COLD_POLICY,
                ShellLifecycleHotInput {
                    session_id: "s1".into(),
                    visible: None,
                    requested_reattach: true,
                    body_subscribed: None,
                    generation: Some("gen-live".into()),
                    target_match: Some(true),
                },
            )
            .unwrap();
        assert_eq!(receipt.mode, "reattach");
        assert_eq!(receipt.action, "reattach");
        assert_eq!(receipt.generation.as_deref(), Some("gen-live"));
        assert!(receipt.visible);

        // Cold-Slot swap flips default visibility without changing Chip code
        let hidden_cold = ShellLifecycleColdPolicy {
            default_visible: false,
            ..DEFAULT_SHELL_LIFECYCLE_COLD_POLICY
        };
        let hidden = session_shell_lifecycle_chips()
            .run(
                &hidden_cold,
                ShellLifecycleHotInput {
                    session_id: "s1".into(),
                    visible: None,
                    requested_reattach: true,
                    body_subscribed: None,
                    generation: Some("gen-live".into()),
                    target_match: Some(false),
                },
            )
            .unwrap();
        assert_eq!(hidden.action, "bind");
        assert!(!hidden.visible);
    }

    #[test]
    fn reattach_requires_session_id() {
        let err = session_shell_lifecycle_chips()
            .run(
                &DEFAULT_SHELL_LIFECYCLE_COLD_POLICY,
                ShellLifecycleHotInput {
                    session_id: String::new(),
                    visible: None,
                    requested_reattach: false,
                    body_subscribed: None,
                    generation: None,
                    target_match: None,
                },
            )
            .unwrap_err();
        assert!(err.contains("sessionId"));
    }
}
