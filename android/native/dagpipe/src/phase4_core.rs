//! DAGpipe Phase 4 compile-time 4-slot `#[compile_chips(typed)]` circuit for
//! remote-window stream admission, overlay projection, and touch injection.
//! Zero dynamic JSON-DOM `Runtime::new` / `Registry` interpretation.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, Inspection, StaticChain};
use pipeline_runtime::CompileError;
use serde_json::{json, Map, Value};

pub const REMOTE_WINDOW_GRAPH_ID: &str = "remote.window_stream_overlay";
pub const PHASE4_GRAPH_VERSION: &str = "0.1";

#[derive(Debug, Clone, Copy)]
pub struct RemoteWindowOverlayColdPolicy {
    pub default_fps: u32,
    pub directory_ready_state: &'static str,
    pub overlay_projected_state: &'static str,
    pub input_injected_state: &'static str,
}

pub const DEFAULT_REMOTE_WINDOW_OVERLAY_COLD_POLICY: RemoteWindowOverlayColdPolicy =
    RemoteWindowOverlayColdPolicy {
        default_fps: 30,
        directory_ready_state: "ready",
        overlay_projected_state: "projected",
        input_injected_state: "injected",
    };

#[derive(Debug, Clone)]
pub struct RemoteWindowOverlayHotInput {
    pub catalog_request_id: String,
    pub known_window_ids: Vec<String>,
    pub has_catalog_windows: bool,
    pub stream_request_id: String,
    pub target_id: String,
    pub quality_mode: String,
    pub allow_stream: bool,
    pub allow_quality: bool,
    pub fps: Option<u32>,
    pub touch_kind: String,
}

#[derive(Debug, Clone)]
pub struct ValidatedOverlayDirectory {
    pub catalog_request_id: String,
    pub known_window_ids: Vec<String>,
    pub stream_request_id: String,
    pub target_id: String,
    pub quality_mode: String,
    pub allow_stream: bool,
    pub allow_quality: bool,
    pub fps: u32,
    pub touch_kind: String,
}

#[derive(Debug, Clone)]
pub struct AuthorizedOverlayCapture {
    pub catalog_request_id: String,
    pub target_id: String,
    pub fps: u32,
    pub touch_kind: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteWindowOverlayReceipt {
    pub catalog_request_id: String,
    pub target_id: String,
    pub fps: u32,
    pub touch_kind: String,
    pub directory_state: &'static str,
    pub projection_state: &'static str,
    pub input_state: &'static str,
}

fn chip_validate_overlay_catalog(
    cold: &RemoteWindowOverlayColdPolicy,
    hot: RemoteWindowOverlayHotInput,
) -> Result<ValidatedOverlayDirectory, String> {
    if hot.catalog_request_id.is_empty() {
        return Err("remote window catalog request requires requestId".into());
    }
    if !hot.has_catalog_windows {
        return Err("remote window catalog has no windows".into());
    }
    Ok(ValidatedOverlayDirectory {
        catalog_request_id: hot.catalog_request_id,
        known_window_ids: hot.known_window_ids,
        stream_request_id: hot.stream_request_id,
        target_id: hot.target_id,
        quality_mode: hot.quality_mode,
        allow_stream: hot.allow_stream,
        allow_quality: hot.allow_quality,
        fps: hot.fps.unwrap_or(cold.default_fps),
        touch_kind: hot.touch_kind,
    })
}

fn chip_authorize_stream_and_quality(
    _cold: &RemoteWindowOverlayColdPolicy,
    dir: ValidatedOverlayDirectory,
) -> Result<AuthorizedOverlayCapture, String> {
    let _ = (&dir.stream_request_id, &dir.quality_mode);
    if dir.target_id.is_empty() {
        return Err("stream start intent requires targetId".into());
    }
    if !dir.allow_stream {
        return Err("remote window stream denied by policy".into());
    }
    if !dir.known_window_ids.iter().any(|id| id == &dir.target_id) {
        return Err("stream target is not in overlay directory".into());
    }
    if !dir.allow_quality {
        return Err("remote window quality denied by policy".into());
    }
    Ok(AuthorizedOverlayCapture {
        catalog_request_id: dir.catalog_request_id,
        target_id: dir.target_id,
        fps: dir.fps,
        touch_kind: dir.touch_kind,
    })
}

fn chip_project_overlay_and_inject_touch(
    cold: &RemoteWindowOverlayColdPolicy,
    capture: AuthorizedOverlayCapture,
) -> Result<RemoteWindowOverlayReceipt, String> {
    if capture.touch_kind.is_empty() {
        return Err("remote window touch action requires kind".into());
    }
    Ok(RemoteWindowOverlayReceipt {
        catalog_request_id: capture.catalog_request_id,
        target_id: capture.target_id,
        fps: capture.fps,
        touch_kind: capture.touch_kind,
        directory_state: cold.directory_ready_state,
        projection_state: cold.overlay_projected_state,
        input_state: cold.input_injected_state,
    })
}

#[compile_chips(typed)]
pub fn remote_window_overlay_chips() -> impl CompositeChip<
    RemoteWindowOverlayColdPolicy,
    RemoteWindowOverlayHotInput,
    RemoteWindowOverlayReceipt,
> {
    StaticChain::bind_chips(
        "remote.window_stream_overlay.chips",
        "overlay_request",
        "overlay_receipt",
        [
            Chip::new(
                "validate_overlay_catalog",
                "overlay_request",
                "validated_directory",
                Effect::Pure,
                chip_validate_overlay_catalog,
            ),
            Chip::new(
                "authorize_stream_and_quality",
                "validated_directory",
                "authorized_capture",
                Effect::Pure,
                chip_authorize_stream_and_quality,
            ),
            Chip::new(
                "project_overlay_and_inject_touch",
                "authorized_capture",
                "overlay_receipt",
                Effect::Pure,
                chip_project_overlay_and_inject_touch,
            ),
        ],
    )
}

pub fn inspect_phase4_chips() -> [Inspection; 1] {
    [remote_window_overlay_chips().inspect()]
}

pub fn compile_phase4_graphs() -> Result<Vec<String>, CompileError> {
    let _ = inspect_phase4_chips();
    Ok(vec![format!(
        "{REMOTE_WINDOW_GRAPH_ID}@{PHASE4_GRAPH_VERSION}"
    )])
}

fn get_obj<'a>(parent: &'a Map<String, Value>, key: &str) -> Option<&'a Map<String, Value>> {
    parent.get(key).and_then(Value::as_object)
}

pub fn run_phase4_remote_window_json(input_json: String) -> serde_json::Result<Value> {
    let request: Value = serde_json::from_str(&input_json)?;
    let empty = Map::new();
    let inputs = request
        .get("inputs")
        .and_then(Value::as_object)
        .unwrap_or(&empty);
    let catalog_req = get_obj(inputs, "arc.catalog_request").unwrap_or(&empty);
    let stream_intent = get_obj(inputs, "arc.stream_start_intent").unwrap_or(&empty);
    let quality_intent = get_obj(inputs, "arc.quality_intent").unwrap_or(&empty);
    let stream_policy = get_obj(inputs, "arc.stream_policy").unwrap_or(&empty);
    let touch_action = get_obj(inputs, "arc.touch_action").unwrap_or(&empty);

    let raw_windows = catalog_req
        .get("windows")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let known_window_ids = raw_windows
        .iter()
        .filter_map(|item| {
            item.as_str()
                .or_else(|| item.get("id").and_then(Value::as_str))
                .map(str::to_string)
        })
        .collect::<Vec<_>>();

    let hot = RemoteWindowOverlayHotInput {
        catalog_request_id: catalog_req
            .get("requestId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        known_window_ids,
        has_catalog_windows: !raw_windows.is_empty(),
        stream_request_id: stream_intent
            .get("requestId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        target_id: stream_intent
            .get("targetId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        quality_mode: quality_intent
            .get("mode")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        allow_stream: stream_policy
            .get("allowStream")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        allow_quality: stream_policy
            .get("allowQuality")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        fps: stream_policy
            .get("fps")
            .and_then(Value::as_u64)
            .map(|v| v as u32),
        touch_kind: touch_action
            .get("kind")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
    };

    Ok(
        match remote_window_overlay_chips().run(&DEFAULT_REMOTE_WINDOW_OVERLAY_COLD_POLICY, hot) {
            Ok(receipt) => json!({
                "ok": true,
                "outputs": {
                    "arc.overlay_directory": {
                        "requestId": receipt.catalog_request_id,
                        "windows": raw_windows,
                        "state": receipt.directory_state,
                    },
                    "arc.overlay_projection": {
                        "targetId": receipt.target_id,
                        "frames": [],
                        "state": receipt.projection_state,
                    },
                    "arc.input_result": {
                        "targetId": receipt.target_id,
                        "kind": receipt.touch_kind,
                        "injected": true,
                        "state": receipt.input_state,
                    }
                }
            }),
            Err(error) => json!({ "ok": false, "error": error }),
        },
    )
}
