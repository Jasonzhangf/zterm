// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure connection config share normalization policy (`connection_share.*`).
//!
//! Migrated from `packages/shared/src/connection/connection-config-share.ts`.
//! URL/base64/text codecs, bridge endpoint URL parsing and link I/O stay in
//! the TS shell; field validation, action filtering/sorting and host payload
//! normalization live in these zero-import WASM circuits.

use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{cmp, logic};
use pipeline_runtime::operators::mux;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Debug, Clone, Copy, Default)]
pub struct ConnectionShareColdPolicy;

pub const DEFAULT_CONNECTION_SHARE_COLD_POLICY: ConnectionShareColdPolicy = ConnectionShareColdPolicy;

fn trimmed_field(object: &Map<String, Value>, key: &str) -> String {
    object
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string()
}

fn raw_string_field(object: &Map<String, Value>, key: &str) -> String {
    object
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn finite_number_field(object: &Map<String, Value>, key: &str) -> Option<f64> {
    object
        .get(key)
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite())
}

fn tags_field(object: &Map<String, Value>) -> Vec<String> {
    object
        .get("tags")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|tag| !tag.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn optional_nonempty(value: String) -> Option<String> {
    (!value.is_empty()).then_some(value)
}

// ---------------------------------------------------------------------------
// 1. Quick action / shortcut action normalization
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionShareQuickAction {
    pub id: String,
    pub label: String,
    pub sequence: String,
    pub order: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionShareShortcutAction {
    pub id: String,
    pub label: String,
    pub sequence: String,
    pub order: f64,
    pub row: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionShareNormalizeActionsRequest {
    #[serde(default)]
    pub quick_actions: Value,
    #[serde(default)]
    pub shortcut_actions: Value,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionShareNormalizeActionsOutcome {
    pub quick_actions: Vec<ConnectionShareQuickAction>,
    pub shortcut_actions: Vec<ConnectionShareShortcutAction>,
}

fn parse_quick_action(item: &Value) -> Option<ConnectionShareQuickAction> {
    let object = item.as_object()?;
    let id = trimmed_field(object, "id");
    let label = trimmed_field(object, "label");
    let sequence = raw_string_field(object, "sequence");
    let order = finite_number_field(object, "order")?;
    mux::mux2_lazy(logic::and(!id.is_empty(), !label.is_empty()), (), |_| Some( ConnectionShareQuickAction {
        id,
        label,
        sequence,
        order,
    }), |_| None)
}

fn parse_shortcut_action(item: &Value) -> Option<ConnectionShareShortcutAction> {
    let object = item.as_object()?;
    let id = trimmed_field(object, "id");
    let label = trimmed_field(object, "label");
    let sequence = raw_string_field(object, "sequence");
    let order = finite_number_field(object, "order")?;
    let row = object.get("row").and_then(Value::as_str);
    let row_is_valid = row.map_or(false, |value| {
        logic::or(cmp::eq(value, "top-scroll"), cmp::eq(value, "bottom-scroll"))
    });
    let valid_row = row.filter(|_| row_is_valid)?.to_string();
    mux::mux2_lazy(logic::and(!id.is_empty(), !label.is_empty()), (), |_| Some( ConnectionShareShortcutAction {
        id,
        label,
        sequence,
        order,
        row: valid_row,
    }), |_| None)
}

#[derive(Debug, Clone)]
struct ParsedShareActions {
    quick_actions: Vec<ConnectionShareQuickAction>,
    shortcut_actions: Vec<ConnectionShareShortcutAction>,
}

fn chip_extract_share_actions(
    _: &ConnectionShareColdPolicy,
    input: ConnectionShareNormalizeActionsRequest,
) -> Result<ParsedShareActions, String> {
    let quick_actions = input
        .quick_actions
        .as_array()
        .map(|items| items.iter().filter_map(parse_quick_action).collect())
        .unwrap_or_default();
    let shortcut_actions = input
        .shortcut_actions
        .as_array()
        .map(|items| items.iter().filter_map(parse_shortcut_action).collect())
        .unwrap_or_default();
    Ok(ParsedShareActions {
        quick_actions,
        shortcut_actions,
    })
}

fn chip_sort_share_actions(
    _: &ConnectionShareColdPolicy,
    mut facts: ParsedShareActions,
) -> Result<ConnectionShareNormalizeActionsOutcome, String> {
    facts
        .quick_actions
        .sort_by(|left, right| left.order.total_cmp(&right.order));
    facts
        .shortcut_actions
        .sort_by(|left, right| left.order.total_cmp(&right.order));
    Ok(ConnectionShareNormalizeActionsOutcome {
        quick_actions: facts.quick_actions,
        shortcut_actions: facts.shortcut_actions,
    })
}

zterm_chips_typed!(
    pub connection_share_normalize_actions_chips,
    CompositeChip< ConnectionShareColdPolicy, ConnectionShareNormalizeActionsRequest, ConnectionShareNormalizeActionsOutcome, >,
    StaticChain::bind_chips(
        "connection_share.normalize_actions",
        "connection_share_actions_request",
        "connection_share_actions_outcome",
        [
            Chip::new(
                "extract_connection_share_actions",
                "connection_share_actions_request",
                "connection_share_action_facts",
                Effect::Pure,
                chip_extract_share_actions,
            ),
            Chip::new(
                "sort_connection_share_actions",
                "connection_share_action_facts",
                "connection_share_actions_outcome",
                Effect::Pure,
                chip_sort_share_actions,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 2. Shared host payload field normalization
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionShareNormalizeHostRequest {
    #[serde(default)]
    pub candidate: Value,
    #[serde(default)]
    pub bridge_host: String,
    #[serde(default)]
    pub bridge_port: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionShareNormalizedHost {
    pub name: String,
    pub bridge_host: String,
    pub bridge_port: i64,
    pub daemon_host_id: Option<String>,
    pub session_name: String,
    pub auth_token: String,
    pub relay_host_id: Option<String>,
    pub relay_device_id: Option<String>,
    pub tailscale_host: Option<String>,
    pub ipv6_host: Option<String>,
    pub ipv4_host: Option<String>,
    pub signal_url: Option<String>,
    pub transport_mode: String,
    pub auth_type: String,
    pub tags: Vec<String>,
    pub pinned: bool,
    pub auto_command: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionShareNormalizeHostOutcome {
    pub valid: bool,
    pub host: Option<ConnectionShareNormalizedHost>,
}

#[derive(Debug, Clone)]
struct ShareHostFacts {
    valid: bool,
    candidate: Option<Map<String, Value>>,
    bridge_host: String,
    bridge_port: i64,
    name: String,
}

fn chip_classify_share_host(
    _: &ConnectionShareColdPolicy,
    input: ConnectionShareNormalizeHostRequest,
) -> Result<ShareHostFacts, String> {
    let candidate = input.candidate.as_object().cloned();
    let name = candidate
        .as_ref()
        .map(|object| trimmed_field(object, "name"))
        .unwrap_or_default();
    let valid = logic::and(
        candidate.is_some(),
        logic::and(!name.is_empty(), !input.bridge_host.is_empty()),
    );
    Ok(ShareHostFacts {
        valid,
        candidate,
        bridge_host: input.bridge_host,
        bridge_port: input.bridge_port,
        name,
    })
}

fn chip_build_share_host(
    _: &ConnectionShareColdPolicy,
    facts: ShareHostFacts,
) -> Result<ConnectionShareNormalizeHostOutcome, String> {
    let host = facts.candidate.as_ref().and_then(|object| {
        mux::mux2_lazy(facts.valid, (), |_| Some( {
            let relay_host_id = trimmed_field(object, "relayHostId");
            let daemon_candidate = trimmed_field(object, "daemonHostId");
            let daemon_host_id = (!daemon_candidate.is_empty())
                .then_some(daemon_candidate)
                .or(optional_nonempty(relay_host_id.clone()));
            let transport_mode = object
                .get("transportMode")
                .and_then(Value::as_str)
                .filter(|mode| {
                    logic::or(cmp::eq(*mode, "websocket"), cmp::eq(*mode, "webrtc"))
                })
                .unwrap_or("auto")
                .to_string();
            ConnectionShareNormalizedHost {
                name: facts.name.clone(),
                bridge_host: facts.bridge_host.clone(),
                bridge_port: facts.bridge_port,
                daemon_host_id,
                session_name: trimmed_field(object, "sessionName"),
                auth_token: trimmed_field(object, "authToken"),
                relay_host_id: optional_nonempty(relay_host_id),
                relay_device_id: optional_nonempty(trimmed_field(object, "relayDeviceId")),
                tailscale_host: optional_nonempty(trimmed_field(object, "tailscaleHost")),
                ipv6_host: optional_nonempty(trimmed_field(object, "ipv6Host")),
                ipv4_host: optional_nonempty(trimmed_field(object, "ipv4Host")),
                signal_url: optional_nonempty(trimmed_field(object, "signalUrl")),
                transport_mode,
                auth_type: "password".to_string(),
                tags: tags_field(object),
                pinned: object
                    .get("pinned")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                auto_command: trimmed_field(object, "autoCommand"),
            }
        }), |_| None)
    });
    Ok(ConnectionShareNormalizeHostOutcome {
        valid: facts.valid,
        host,
    })
}

zterm_chips_typed!(
    pub connection_share_normalize_host_chips,
    CompositeChip< ConnectionShareColdPolicy, ConnectionShareNormalizeHostRequest, ConnectionShareNormalizeHostOutcome, >,
    StaticChain::bind_chips(
        "connection_share.normalize_host",
        "connection_share_host_request",
        "connection_share_host_outcome",
        [
            Chip::new(
                "classify_connection_share_host_facts",
                "connection_share_host_request",
                "connection_share_host_facts",
                Effect::Pure,
                chip_classify_share_host,
            ),
            Chip::new(
                "build_connection_share_host_payload",
                "connection_share_host_facts",
                "connection_share_host_outcome",
                Effect::Pure,
                chip_build_share_host,
            ),
        ],
    )
);

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn filters_and_stably_sorts_share_actions() {
        let outcome = connection_share_normalize_actions_chips()
            .run(
                &DEFAULT_CONNECTION_SHARE_COLD_POLICY,
                ConnectionShareNormalizeActionsRequest {
                    quick_actions: json!([
                        { "id": "qa-2", "label": " pwd ", "sequence": "pwd\r", "order": 1 },
                        { "id": "", "label": "skip", "sequence": "", "order": 0 },
                        { "id": "qa-1", "label": "ls", "sequence": "ls\r", "order": 0 },
                        { "id": "qa-3", "label": "same", "sequence": "", "order": 1 },
                        { "id": "qa-bad", "label": "bad", "sequence": "", "order": "nope" }
                    ]),
                    shortcut_actions: json!([
                        { "id": "sc-2", "label": "Enter", "sequence": "\r", "order": 2, "row": "top-scroll" },
                        { "id": "sc-bad", "label": "Bad", "sequence": "", "order": 1, "row": "middle" },
                        { "id": "sc-1", "label": "Ctrl+C", "sequence": "\u{0003}", "order": 1, "row": "bottom-scroll" }
                    ]),
                },
            )
            .unwrap();
        assert_eq!(
            outcome.quick_actions,
            vec![
                ConnectionShareQuickAction { id: "qa-1".into(), label: "ls".into(), sequence: "ls\r".into(), order: 0.0 },
                ConnectionShareQuickAction { id: "qa-2".into(), label: "pwd".into(), sequence: "pwd\r".into(), order: 1.0 },
                ConnectionShareQuickAction { id: "qa-3".into(), label: "same".into(), sequence: "".into(), order: 1.0 },
            ]
        );
        assert_eq!(outcome.shortcut_actions.len(), 2);
        assert_eq!(outcome.shortcut_actions[0].id, "sc-1");
        assert_eq!(outcome.shortcut_actions[1].id, "sc-2");
    }

    #[test]
    fn normalizes_host_fields_and_drops_sensitive_fields() {
        let outcome = connection_share_normalize_host_chips()
            .run(
                &DEFAULT_CONNECTION_SHARE_COLD_POLICY,
                ConnectionShareNormalizeHostRequest {
                    candidate: json!({
                        "name": " Mac Studio ",
                        "bridgeHost": "ignored",
                        "bridgePort": 1,
                        "relayHostId": " daemon-a ",
                        "relayDeviceId": " device-a ",
                        "tailscaleHost": " mac.tailnet.ts.net ",
                        "sessionName": " main ",
                        "authToken": " token-a ",
                        "transportMode": "webrtc",
                        "authType": "key",
                        "password": "must-not-export",
                        "privateKey": "must-not-export",
                        "tags": [" work ", "", 12],
                        "pinned": true,
                        "autoCommand": " tmux attach -t main ",
                        "lastConnected": 123
                    }),
                    bridge_host: "100.127.23.27".into(),
                    bridge_port: 40807,
                },
            )
            .unwrap();
        assert!(outcome.valid);
        let host = outcome.host.unwrap();
        assert_eq!(host.name, "Mac Studio");
        assert_eq!(host.bridge_host, "100.127.23.27");
        assert_eq!(host.bridge_port, 40807);
        assert_eq!(host.daemon_host_id.as_deref(), Some("daemon-a"));
        assert_eq!(host.relay_device_id.as_deref(), Some("device-a"));
        assert_eq!(host.tags, vec!["work".to_string()]);
        assert_eq!(host.transport_mode, "webrtc");
        assert_eq!(host.auth_type, "password");
        assert!(host.pinned);
    }

    #[test]
    fn rejects_host_without_required_identity() {
        let outcome = connection_share_normalize_host_chips()
            .run(
                &DEFAULT_CONNECTION_SHARE_COLD_POLICY,
                ConnectionShareNormalizeHostRequest {
                    candidate: json!({ "name": "", "bridgeHost": "" }),
                    bridge_host: "".into(),
                    bridge_port: 3333,
                },
            )
            .unwrap();
        assert!(!outcome.valid);
        assert!(outcome.host.is_none());
    }
}
