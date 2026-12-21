// @chip:circuit-pure
//! Pure relay-directory control-plane policy (`net.relay_dir.*`), migrated from
//! `packages/shared/src/connection/relay-directory.ts`.
//!
//! Zero IO: JSON transport, storage and HTTP route handling stay in the
//! TypeScript/Android shells; payload validation, candidate/session/app
//! normalization and app-id directory filtering all evaluate through
//! `pipeline_runtime::operators` tables and chips exported via `network_wasm`.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::{cmp, logic, lut};
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum RelayEndpointKind {
    Lan,
    RtcDirect,
    Tailscale,
    Ipv6,
    Ipv4,
    RelayRtc,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RelayEndpointKindRule {
    pub kind: RelayEndpointKind,
    pub wire: &'static str,
}

// @table:decisions object=RelayEndpointKindRule module=zterm_network
pub const RELAY_ENDPOINT_KIND_RULES: &[RelayEndpointKindRule] = &[
    RelayEndpointKindRule { kind: RelayEndpointKind::Lan, wire: "lan" },
    RelayEndpointKindRule { kind: RelayEndpointKind::RtcDirect, wire: "rtc-direct" },
    RelayEndpointKindRule { kind: RelayEndpointKind::Tailscale, wire: "tailscale" },
    RelayEndpointKindRule { kind: RelayEndpointKind::Ipv6, wire: "ipv6" },
    RelayEndpointKindRule { kind: RelayEndpointKind::Ipv4, wire: "ipv4" },
    RelayEndpointKindRule { kind: RelayEndpointKind::RelayRtc, wire: "relay-rtc" },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RelayWireTokenRule {
    pub token: &'static str,
}

// @table:decisions object=RelayWireTokenRule module=zterm_network
pub const RELAY_COLLAB_ROLE_RULES: &[RelayWireTokenRule] = &[
    RelayWireTokenRule { token: "ceo" },
    RelayWireTokenRule { token: "master" },
    RelayWireTokenRule { token: "worker" },
];

// @table:decisions object=RelayWireTokenRule module=zterm_network
pub const RELAY_REGISTERED_APP_STATUS_RULES: &[RelayWireTokenRule] = &[
    RelayWireTokenRule { token: "online" },
    RelayWireTokenRule { token: "busy" },
    RelayWireTokenRule { token: "degraded" },
    RelayWireTokenRule { token: "offline" },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RelayAllowedFieldRule {
    pub scope: &'static str,
    pub field: &'static str,
}

// @table:decisions object=RelayAllowedFieldRule module=zterm_network
pub const RELAY_ALLOWED_FIELD_RULES: &[RelayAllowedFieldRule] = &[
    RelayAllowedFieldRule { scope: "relay-update", field: "endpoints" },
    RelayAllowedFieldRule { scope: "relay-update", field: "sessions" },
    RelayAllowedFieldRule { scope: "relay-update", field: "apps" },
    RelayAllowedFieldRule { scope: "relay-update", field: "publishedAt" },
    RelayAllowedFieldRule { scope: "endpoint", field: "id" },
    RelayAllowedFieldRule { scope: "endpoint", field: "kind" },
    RelayAllowedFieldRule { scope: "endpoint", field: "host" },
    RelayAllowedFieldRule { scope: "endpoint", field: "port" },
    RelayAllowedFieldRule { scope: "endpoint", field: "wsUrl" },
    RelayAllowedFieldRule { scope: "endpoint", field: "relayHostId" },
    RelayAllowedFieldRule { scope: "endpoint", field: "authToken" },
    RelayAllowedFieldRule { scope: "endpoint", field: "authRequired" },
    RelayAllowedFieldRule { scope: "endpoint", field: "lastSeenAt" },
    RelayAllowedFieldRule { scope: "session-collab", field: "role" },
    RelayAllowedFieldRule { scope: "session-collab", field: "displayName" },
    RelayAllowedFieldRule { scope: "session-collab", field: "agentState" },
    RelayAllowedFieldRule { scope: "session", field: "name" },
    RelayAllowedFieldRule { scope: "session", field: "cwd" },
    RelayAllowedFieldRule { scope: "session", field: "title" },
    RelayAllowedFieldRule { scope: "session", field: "collab" },
    RelayAllowedFieldRule { scope: "session", field: "updatedAt" },
    RelayAllowedFieldRule { scope: "registered-app", field: "appId" },
    RelayAllowedFieldRule { scope: "registered-app", field: "instanceId" },
    RelayAllowedFieldRule { scope: "registered-app", field: "version" },
    RelayAllowedFieldRule { scope: "registered-app", field: "protocolVersion" },
    RelayAllowedFieldRule { scope: "registered-app", field: "status" },
    RelayAllowedFieldRule { scope: "registered-app", field: "capabilities" },
    RelayAllowedFieldRule { scope: "registered-app", field: "metadata" },
    RelayAllowedFieldRule { scope: "registered-app", field: "updatedAt" },
];

#[derive(Debug, Clone, Copy)]
pub struct RelayDirectoryColdPolicy {
    pub endpoint_kinds: &'static [RelayEndpointKindRule],
    pub collab_roles: &'static [RelayWireTokenRule],
    pub app_statuses: &'static [RelayWireTokenRule],
    pub allowed_fields: &'static [RelayAllowedFieldRule],
}

pub const DEFAULT_RELAY_DIRECTORY_COLD_POLICY: RelayDirectoryColdPolicy = RelayDirectoryColdPolicy {
    endpoint_kinds: RELAY_ENDPOINT_KIND_RULES,
    collab_roles: RELAY_COLLAB_ROLE_RULES,
    app_statuses: RELAY_REGISTERED_APP_STATUS_RULES,
    allowed_fields: RELAY_ALLOWED_FIELD_RULES,
};

// ---------------------------------------------------------------------------
// JS value semantics helpers (asString / asBoolean / asPositiveInteger)
// ---------------------------------------------------------------------------

fn trim_js(value: &str) -> &str {
    value.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
}

fn as_string(value: Option<&Value>) -> String {
    value
        .and_then(Value::as_str)
        .map(|s| trim_js(s).to_string())
        .unwrap_or_default()
}

fn value_as_string(value: &Value) -> String {
    as_string(Some(value))
}

fn non_empty(value: String) -> Option<String> {
    (!value.is_empty()).then_some(value)
}

fn or_now(value: String, now: &str) -> String {
    non_empty(value).unwrap_or_else(|| now.to_string())
}

fn as_boolean(value: Option<&Value>, fallback: bool) -> bool {
    value.and_then(Value::as_bool).unwrap_or(fallback)
}

fn as_positive_integer(value: Option<&Value>) -> Option<u64> {
    value
        .and_then(Value::as_f64)
        .filter(|n| logic::and(n.is_finite(), *n > 0.0))
        .map(|n| n.floor() as u64)
}

fn js_number_string(n: f64) -> String {
    let integral = logic::and(n.is_finite(), logic::and(n.fract() == 0.0, n.abs() < 1e15));
    integral
        .then(|| format!("{}", n as i64))
        .unwrap_or_else(|| format!("{n}"))
}

fn js_string_value(value: &Value) -> String {
    value
        .as_str()
        .map(str::to_string)
        .or_else(|| value.as_bool().map(|b| (b.then_some("true").unwrap_or("false")).to_string()))
        .or_else(|| value.as_f64().map(js_number_string))
        .or_else(|| {
            value
                .as_array()
                .map(|items| items.iter().map(|item| item.take_or_empty()).collect::<Vec<_>>().join(","))
        })
        .unwrap_or_else(|| {
            value
                .is_null()
                .then_some("null".to_string())
                .unwrap_or_else(|| "[object Object]".to_string())
        })
}

trait JsArrayItemString {
    fn take_or_empty(&self) -> String;
}

impl JsArrayItemString for Value {
    fn take_or_empty(&self) -> String {
        self.is_null()
            .then(String::new)
            .unwrap_or_else(|| js_string_value(self))
    }
}

/// JS `String(value || '')` used in validation error messages.
fn js_truthy_string(value: Option<&Value>) -> String {
    let Some(v) = value else {
        return String::new();
    };
    let falsy = logic::or4(
        v.is_null(),
        *v == Value::Bool(false),
        v.as_str() == Some(""),
        v.as_f64() == Some(0.0),
    );
    falsy
        .then(String::new)
        .unwrap_or_else(|| js_string_value(v))
}

fn endpoint_kind_of(cold: &RelayDirectoryColdPolicy, value: Option<&Value>) -> Option<RelayEndpointKind> {
    value
        .and_then(Value::as_str)
        .and_then(|raw| {
            lut::lookup_unique(cold.endpoint_kinds, |r| cmp::eq(r.wire, raw))
                .ok()
                .map(|r| r.kind)
        })
}

fn endpoint_kind_wire(cold: &RelayDirectoryColdPolicy, kind: RelayEndpointKind) -> &'static str {
    lut::lookup_unique(cold.endpoint_kinds, |r| cmp::eq(r.kind, kind))
        .map(|r| r.wire)
        .unwrap_or("lan")
}

fn token_in(rows: &[RelayWireTokenRule], token: &str) -> bool {
    lut::lookup_unique(rows, |r| cmp::eq(r.token, token)).is_ok()
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

fn require_object<'a>(value: &'a Value, label: &str) -> Result<&'a Map<String, Value>, String> {
    value
        .as_object()
        .ok_or_else(|| format!("{label} must be an object"))
}

fn reject_unknown_fields(
    cold: &RelayDirectoryColdPolicy,
    object: &Map<String, Value>,
    scope: &str,
    label: &str,
) -> Result<(), String> {
    let unknown = object.keys().find(|key| {
        !cold
            .allowed_fields
            .iter()
            .any(|rule| logic::and(cmp::eq(rule.scope, scope), cmp::eq(rule.field, key.as_str())))
    });
    unknown.map_or(Ok(()), |key| {
        Err(format!("unknown {label}control field: {key}"))
    })
}

fn require_non_empty_string(object: &Map<String, Value>, field: &str, message: &str) -> Result<(), String> {
    let ok = !as_string(object.get(field)).is_empty();
    ok.then_some(())
        .ok_or_else(|| message.to_string())
}

fn optional_string_field(object: &Map<String, Value>, field: &str, message: String) -> Result<(), String> {
    let ok = object.get(field).map_or(true, Value::is_string);
    ok.then_some(()).ok_or(message)
}

fn validate_endpoint_candidate(cold: &RelayDirectoryColdPolicy, value: &Value) -> Result<(), String> {
    let endpoint = require_object(value, "endpoint candidate")?;
    reject_unknown_fields(cold, endpoint, "endpoint", "endpoint ")?;
    require_non_empty_string(endpoint, "id", "endpoint candidate id is required")?;
    let kind_ok = endpoint_kind_of(cold, endpoint.get("kind")).is_some();
    kind_ok.then_some(()).ok_or_else(|| {
        format!(
            "unsupported endpoint candidate kind: {}",
            js_truthy_string(endpoint.get("kind"))
        )
    })?;
    let auth_bool = endpoint
        .get("authRequired")
        .and_then(Value::as_bool)
        .is_some();
    auth_bool
        .then_some(())
        .ok_or_else(|| "endpoint candidate authRequired must be boolean".to_string())?;
    require_non_empty_string(
        endpoint,
        "lastSeenAt",
        "endpoint candidate lastSeenAt is required",
    )?;
    for field in ["host", "wsUrl", "relayHostId", "authToken"] {
        optional_string_field(
            endpoint,
            field,
            format!("endpoint candidate {field} must be string"),
        )?;
    }
    endpoint
        .get("port")
        .map_or(Ok(()), |port| {
            let ok = port.as_f64().map_or(false, |n| {
                logic::and4(
                    n.is_finite(),
                    n.fract() == 0.0,
                    n >= 1.0,
                    n <= 65_535.0,
                )
            });
            ok.then_some(())
                .ok_or_else(|| "endpoint candidate port is invalid".to_string())
        })
}

fn validate_session_collab(cold: &RelayDirectoryColdPolicy, value: &Value) -> Result<(), String> {
    let collab = require_object(value, "session collab")?;
    reject_unknown_fields(cold, collab, "session-collab", "session collab ")?;
    let role_ok = collab
        .get("role")
        .and_then(Value::as_str)
        .map(|role| token_in(cold.collab_roles, role))
        .unwrap_or(false);
    role_ok.then_some(()).ok_or_else(|| {
        format!(
            "unsupported session collab role: {}",
            js_truthy_string(collab.get("role"))
        )
    })?;
    require_non_empty_string(collab, "displayName", "session collab displayName is required")?;
    optional_string_field(
        collab,
        "agentState",
        "session collab agentState must be string".to_string(),
    )
}

fn validate_session_snapshot(cold: &RelayDirectoryColdPolicy, value: &Value) -> Result<(), String> {
    let session = require_object(value, "session snapshot")?;
    reject_unknown_fields(cold, session, "session", "session ")?;
    require_non_empty_string(session, "name", "session snapshot name is required")?;
    require_non_empty_string(session, "updatedAt", "session snapshot updatedAt is required")?;
    for field in ["cwd", "title"] {
        optional_string_field(
            session,
            field,
            format!("session snapshot {field} must be string"),
        )?;
    }
    session
        .get("collab")
        .map_or(Ok(()), |collab| validate_session_collab(cold, collab))
}

fn validate_registered_app(cold: &RelayDirectoryColdPolicy, value: &Value) -> Result<(), String> {
    let app = require_object(value, "registered app")?;
    reject_unknown_fields(cold, app, "registered-app", "registered app ")?;
    require_non_empty_string(app, "appId", "registered app appId is required")?;
    require_non_empty_string(app, "instanceId", "registered app instanceId is required")?;
    require_non_empty_string(app, "version", "registered app version is required")?;
    let protocol_ok = app.get("protocolVersion").and_then(Value::as_f64).map_or(false, |n| {
        logic::and(n.is_finite(), logic::and(n.fract() == 0.0, n >= 1.0))
    });
    protocol_ok
        .then_some(())
        .ok_or_else(|| "registered app protocolVersion must be a positive integer".to_string())?;
    let status_ok = app
        .get("status")
        .and_then(Value::as_str)
        .map(|status| token_in(cold.app_statuses, status))
        .unwrap_or(false);
    status_ok.then_some(()).ok_or_else(|| {
        format!(
            "unsupported registered app status: {}",
            js_truthy_string(app.get("status"))
        )
    })?;
    let caps_ok = app
        .get("capabilities")
        .and_then(Value::as_array)
        .map(|items| items.iter().all(Value::is_string))
        .unwrap_or(false);
    caps_ok
        .then_some(())
        .ok_or_else(|| "registered app capabilities must be a string array".to_string())?;
    app.get("metadata").map_or(Ok(()), |metadata| {
        metadata
            .as_object()
            .is_some()
            .then_some(())
            .ok_or_else(|| "registered app metadata must be an object".to_string())
    })?;
    require_non_empty_string(app, "updatedAt", "registered app updatedAt is required")
}

fn validate_list_field<F>(
    cold: &RelayDirectoryColdPolicy,
    object: &Map<String, Value>,
    field: &str,
    array_error: &str,
    validate_item: F,
) -> Result<(), String>
where
    F: Fn(&RelayDirectoryColdPolicy, &Value) -> Result<(), String>,
{
    object.get(field).map_or(Ok(()), |value| {
        let items = value
            .as_array()
            .ok_or_else(|| array_error.to_string())?;
        items.iter().try_for_each(|item| validate_item(cold, item))
    })
}

pub fn validate_relay_directory_update_payload(
    cold: &RelayDirectoryColdPolicy,
    value: &Value,
) -> Result<(), String> {
    let payload = require_object(value, "relay directory update")?;
    reject_unknown_fields(cold, payload, "relay-update", "")?;
    validate_list_field(
        cold,
        payload,
        "endpoints",
        "relay directory endpoints must be an array",
        validate_endpoint_candidate,
    )?;
    validate_list_field(
        cold,
        payload,
        "sessions",
        "relay directory sessions must be an array",
        validate_session_snapshot,
    )?;
    validate_list_field(
        cold,
        payload,
        "apps",
        "relay directory apps must be an array",
        validate_registered_app,
    )?;
    payload.get("publishedAt").map_or(Ok(()), |published| {
        let ok = published
            .as_str()
            .map(|s| !trim_js(s).is_empty())
            .unwrap_or(false);
        ok.then_some(()).ok_or_else(|| {
            "relay directory publishedAt must be a non-empty string".to_string()
        })
    })
}

#[derive(Debug, Clone, Deserialize)]
pub struct RelayUpdateValidationRequest {
    #[serde(default)]
    pub value: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayUpdateValidationOutcome {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl RelayUpdateValidationOutcome {
    pub fn from_result(result: Result<(), String>) -> Self {
        result.map_or_else(
            |error| Self {
                ok: false,
                error: Some(error),
            },
            |()| Self {
                ok: true,
                error: None,
            },
        )
    }
}

#[derive(Debug, Clone)]
pub struct RelayUpdateValidationFacts {
    pub early_error: Option<String>,
    pub endpoints: Option<Value>,
    pub sessions: Option<Value>,
    pub apps: Option<Value>,
    pub published_at: Option<Value>,
}

fn chip_classify_relay_update(
    cold: &RelayDirectoryColdPolicy,
    request: RelayUpdateValidationRequest,
) -> Result<RelayUpdateValidationFacts, String> {
    let envelope = request.value.as_object();
    let structural = envelope
        .ok_or_else(|| "relay directory update must be an object".to_string())
        .and_then(|payload| reject_unknown_fields(cold, payload, "relay-update", ""));
    let get = |field: &str| envelope.and_then(|payload| payload.get(field).cloned());
    Ok(RelayUpdateValidationFacts {
        early_error: structural.err(),
        endpoints: get("endpoints"),
        sessions: get("sessions"),
        apps: get("apps"),
        published_at: get("publishedAt"),
    })
}

fn chip_decide_relay_update(
    cold: &RelayDirectoryColdPolicy,
    facts: RelayUpdateValidationFacts,
) -> Result<RelayUpdateValidationOutcome, String> {
    let result = facts.early_error.map_or_else(
        || {
            validate_update_items(
                cold,
                facts.endpoints.as_ref(),
                "relay directory endpoints must be an array",
                validate_endpoint_candidate,
            )
            .and_then(|()| {
                validate_update_items(
                    cold,
                    facts.sessions.as_ref(),
                    "relay directory sessions must be an array",
                    validate_session_snapshot,
                )
            })
            .and_then(|()| {
                validate_update_items(
                    cold,
                    facts.apps.as_ref(),
                    "relay directory apps must be an array",
                    validate_registered_app,
                )
            })
            .and_then(|()| {
                facts.published_at.as_ref().map_or(Ok(()), |published| {
                    let ok = published
                        .as_str()
                        .map(|s| !trim_js(s).is_empty())
                        .unwrap_or(false);
                    ok.then_some(()).ok_or_else(|| {
                        "relay directory publishedAt must be a non-empty string".to_string()
                    })
                })
            })
        },
        Err,
    );
    Ok(RelayUpdateValidationOutcome::from_result(result))
}

#[compile_chips(typed)]
pub fn relay_update_validation_chips(
) -> impl CompositeChip<RelayDirectoryColdPolicy, RelayUpdateValidationRequest, RelayUpdateValidationOutcome> {
    StaticChain::bind_chips(
        "net.relay_dir.validate_update",
        "relay_update_request",
        "relay_update_outcome",
        [
            Chip::new(
                "classify_relay_update",
                "relay_update_request",
                "relay_update_facts",
                Effect::Pure,
                chip_classify_relay_update,
            ),
            Chip::new(
                "decide_relay_update",
                "relay_update_facts",
                "relay_update_outcome",
                Effect::Pure,
                chip_decide_relay_update,
            ),
        ],
    )
}

fn validate_update_items(
    cold: &RelayDirectoryColdPolicy,
    value: Option<&Value>,
    array_error: &str,
    validate_item: fn(&RelayDirectoryColdPolicy, &Value) -> Result<(), String>,
) -> Result<(), String> {
    value.map_or(Ok(()), |raw| {
        let items = raw.as_array().ok_or_else(|| array_error.to_string())?;
        items.iter().try_for_each(|item| validate_item(cold, item))
    })
}

pub fn validate_relay_directory_update_outcome(value: &Value) -> RelayUpdateValidationOutcome {
    RelayUpdateValidationOutcome::from_result(validate_relay_directory_update_payload(
        &DEFAULT_RELAY_DIRECTORY_COLD_POLICY,
        value,
    ))
}

// ---------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayEndpointCandidate {
    pub id: String,
    pub kind: RelayEndpointKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub port: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ws_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relay_host_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auth_token: Option<String>,
    pub auth_required: bool,
    pub last_seen_at: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RelayNormalizeRequest {
    #[serde(default)]
    pub input: Value,
    pub now: String,
}

#[derive(Debug, Clone)]
struct RawEndpointRow {
    kind: RelayEndpointKind,
    id: String,
    host: String,
    port: Option<Value>,
    ws_url: String,
    relay_host_id: String,
    auth_token: String,
    auth_required: Option<Value>,
    last_seen_at: String,
}

#[derive(Debug, Clone)]
pub struct RelayEndpointNormalizeFacts {
    pub now: String,
    rows: Vec<RawEndpointRow>,
}

#[compile_chips(typed)]
pub fn relay_endpoint_normalization_chips(
) -> impl CompositeChip<RelayDirectoryColdPolicy, RelayNormalizeRequest, Vec<RelayEndpointCandidate>> {
    StaticChain::bind_chips(
        "net.relay_dir.normalize_endpoints",
        "relay_normalize_request",
        "relay_endpoint_candidates",
        [
            Chip::new(
                "classify_relay_endpoints",
                "relay_normalize_request",
                "relay_endpoint_facts",
                Effect::Pure,
                chip_classify_relay_endpoints,
            ),
            Chip::new(
                "project_relay_endpoints",
                "relay_endpoint_facts",
                "relay_endpoint_candidates",
                Effect::Pure,
                chip_project_relay_endpoints,
            ),
        ],
    )
}

fn chip_classify_relay_endpoints(
    cold: &RelayDirectoryColdPolicy,
    request: RelayNormalizeRequest,
) -> Result<RelayEndpointNormalizeFacts, String> {
    let items = request.input.as_array().cloned().unwrap_or_default();
    let mut rows = Vec::new();
    for item in &items {
        let Some(candidate) = item.as_object() else {
            continue;
        };
        let Some(kind) = endpoint_kind_of(cold, candidate.get("kind")) else {
            continue;
        };
        rows.push(RawEndpointRow {
            kind,
            id: as_string(candidate.get("id")),
            host: as_string(candidate.get("host")),
            port: candidate.get("port").cloned(),
            ws_url: as_string(candidate.get("wsUrl")),
            relay_host_id: as_string(candidate.get("relayHostId")),
            auth_token: as_string(candidate.get("authToken")),
            auth_required: candidate.get("authRequired").cloned(),
            last_seen_at: as_string(candidate.get("lastSeenAt")),
        });
    }
    Ok(RelayEndpointNormalizeFacts {
        now: request.now,
        rows,
    })
}

fn chip_project_relay_endpoints(
    cold: &RelayDirectoryColdPolicy,
    facts: RelayEndpointNormalizeFacts,
) -> Result<Vec<RelayEndpointCandidate>, String> {
    let now = facts.now.clone();
    let mut seen: Vec<String> = Vec::new();
    let mut endpoints = Vec::new();
    for row in facts.rows {
        let fallback_target = [&row.host, &row.ws_url, &row.relay_host_id]
            .iter()
            .find(|value| !value.is_empty())
            .map(|value| value.as_str())
            .unwrap_or("");
        let id = non_empty(row.id.clone()).unwrap_or_else(|| {
            format!("{}:{fallback_target}", endpoint_kind_wire(cold, row.kind))
        });
        let fresh = logic::and(!id.is_empty(), !seen.contains(&id));
        let Some(()) = fresh.then_some(()) else {
            continue;
        };
        seen.push(id.clone());
        endpoints.push(RelayEndpointCandidate {
            id,
            kind: row.kind,
            host: non_empty(row.host),
            port: as_positive_integer(row.port.as_ref()).filter(|port| *port > 0),
            ws_url: non_empty(row.ws_url),
            relay_host_id: non_empty(row.relay_host_id),
            auth_token: non_empty(row.auth_token),
            auth_required: as_boolean(row.auth_required.as_ref(), true),
            last_seen_at: or_now(row.last_seen_at, &now),
        });
    }
    Ok(endpoints)
}

fn normalize_relay_endpoint_candidates_with(
    cold: &RelayDirectoryColdPolicy,
    input: &Value,
    now: &str,
) -> Vec<RelayEndpointCandidate> {
    let items = input.as_array().cloned().unwrap_or_default();
    let mut seen: Vec<String> = Vec::new();
    let mut endpoints = Vec::new();
    for item in &items {
        let Some(candidate) = item.as_object() else {
            continue;
        };
        let Some(kind) = endpoint_kind_of(cold, candidate.get("kind")) else {
            continue;
        };
        let host = as_string(candidate.get("host"));
        let ws_url = as_string(candidate.get("wsUrl"));
        let relay_host_id = as_string(candidate.get("relayHostId"));
        let fallback_target = [&host, &ws_url, &relay_host_id]
            .iter()
            .find(|value| !value.is_empty())
            .map(|value| value.as_str())
            .unwrap_or("");
        let id = non_empty(as_string(candidate.get("id")))
            .unwrap_or_else(|| format!("{}:{fallback_target}", endpoint_kind_wire(cold, kind)));
        let fresh = logic::and(!id.is_empty(), !seen.contains(&id));
        let Some(()) = fresh.then_some(()) else {
            continue;
        };
        seen.push(id.clone());
        endpoints.push(RelayEndpointCandidate {
            id,
            kind,
            host: non_empty(host),
            port: as_positive_integer(candidate.get("port")).filter(|port| *port > 0),
            ws_url: non_empty(ws_url),
            relay_host_id: non_empty(relay_host_id),
            auth_token: non_empty(as_string(candidate.get("authToken"))),
            auth_required: as_boolean(candidate.get("authRequired"), true),
            last_seen_at: or_now(as_string(candidate.get("lastSeenAt")), now),
        });
    }
    endpoints
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelaySessionCollab {
    pub role: String,
    pub display_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_state: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayTmuxSessionSnapshot {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub collab: Option<RelaySessionCollab>,
    pub updated_at: String,
}

#[derive(Debug, Clone)]
struct RawSessionRow {
    name: String,
    cwd: String,
    title: String,
    collab: Option<Value>,
    updated_at: String,
}

#[derive(Debug, Clone)]
pub struct RelaySessionNormalizeFacts {
    pub now: String,
    rows: Vec<RawSessionRow>,
}

#[compile_chips(typed)]
pub fn relay_session_normalization_chips(
) -> impl CompositeChip<RelayDirectoryColdPolicy, RelayNormalizeRequest, Vec<RelayTmuxSessionSnapshot>> {
    StaticChain::bind_chips(
        "net.relay_dir.normalize_sessions",
        "relay_normalize_request",
        "relay_session_snapshots",
        [
            Chip::new(
                "classify_relay_sessions",
                "relay_normalize_request",
                "relay_session_facts",
                Effect::Pure,
                chip_classify_relay_sessions,
            ),
            Chip::new(
                "project_relay_sessions",
                "relay_session_facts",
                "relay_session_snapshots",
                Effect::Pure,
                chip_project_relay_sessions,
            ),
        ],
    )
}

fn chip_classify_relay_sessions(
    _cold: &RelayDirectoryColdPolicy,
    request: RelayNormalizeRequest,
) -> Result<RelaySessionNormalizeFacts, String> {
    let items = request.input.as_array().cloned().unwrap_or_default();
    let rows = items
        .iter()
        .filter_map(|item| item.as_object())
        .map(|candidate| RawSessionRow {
            name: as_string(candidate.get("name")),
            cwd: as_string(candidate.get("cwd")),
            title: as_string(candidate.get("title")),
            collab: candidate.get("collab").cloned(),
            updated_at: as_string(candidate.get("updatedAt")),
        })
        .collect();
    Ok(RelaySessionNormalizeFacts {
        now: request.now,
        rows,
    })
}

fn resolve_session_collab(cold: &RelayDirectoryColdPolicy, raw: Option<&Value>) -> Option<RelaySessionCollab> {
    let collab = raw.and_then(Value::as_object)?;
    let role = collab
        .get("role")
        .and_then(Value::as_str)
        .filter(|role| token_in(cold.collab_roles, role))?
        .to_string();
    let display_name = as_string(collab.get("displayName"));
    let Some(()) = (!display_name.is_empty()).then_some(()) else {
        return None;
    };
    Some(RelaySessionCollab {
        role,
        display_name,
        agent_state: non_empty(as_string(collab.get("agentState"))),
    })
}

fn chip_project_relay_sessions(
    cold: &RelayDirectoryColdPolicy,
    facts: RelaySessionNormalizeFacts,
) -> Result<Vec<RelayTmuxSessionSnapshot>, String> {
    let mut seen: Vec<String> = Vec::new();
    let mut sessions = Vec::new();
    for row in facts.rows {
        let fresh = logic::and(!row.name.is_empty(), !seen.contains(&row.name));
        let Some(()) = fresh.then_some(()) else {
            continue;
        };
        seen.push(row.name.clone());
        sessions.push(RelayTmuxSessionSnapshot {
            name: row.name,
            cwd: non_empty(row.cwd),
            title: non_empty(row.title),
            collab: resolve_session_collab(cold, row.collab.as_ref()),
            updated_at: or_now(row.updated_at, &facts.now),
        });
    }
    Ok(sessions)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayRegisteredApp {
    pub app_id: String,
    pub instance_id: String,
    pub version: String,
    pub protocol_version: u64,
    pub status: String,
    pub capabilities: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metadata: Option<Map<String, Value>>,
    pub updated_at: String,
}

#[derive(Debug, Clone)]
struct RawAppRow {
    app_id: String,
    instance_id: String,
    version: String,
    protocol_version: Option<Value>,
    status: Option<String>,
    capabilities: Option<Vec<Value>>,
    metadata: Option<Map<String, Value>>,
    updated_at: String,
}

#[derive(Debug, Clone)]
pub struct RelayAppNormalizeFacts {
    pub now: String,
    rows: Vec<RawAppRow>,
}

#[compile_chips(typed)]
pub fn relay_app_normalization_chips(
) -> impl CompositeChip<RelayDirectoryColdPolicy, RelayNormalizeRequest, Vec<RelayRegisteredApp>> {
    StaticChain::bind_chips(
        "net.relay_dir.normalize_apps",
        "relay_normalize_request",
        "relay_registered_apps",
        [
            Chip::new(
                "classify_relay_apps",
                "relay_normalize_request",
                "relay_app_facts",
                Effect::Pure,
                chip_classify_relay_apps,
            ),
            Chip::new(
                "project_relay_apps",
                "relay_app_facts",
                "relay_registered_apps",
                Effect::Pure,
                chip_project_relay_apps,
            ),
        ],
    )
}

fn chip_classify_relay_apps(
    _cold: &RelayDirectoryColdPolicy,
    request: RelayNormalizeRequest,
) -> Result<RelayAppNormalizeFacts, String> {
    let items = request.input.as_array().cloned().unwrap_or_default();
    let rows = items
        .iter()
        .filter_map(|item| item.as_object())
        .map(|candidate| RawAppRow {
            app_id: as_string(candidate.get("appId")),
            instance_id: as_string(candidate.get("instanceId")),
            version: as_string(candidate.get("version")),
            protocol_version: candidate.get("protocolVersion").cloned(),
            status: candidate.get("status").and_then(Value::as_str).map(str::to_string),
            capabilities: candidate.get("capabilities").and_then(Value::as_array).cloned(),
            metadata: candidate.get("metadata").and_then(Value::as_object).cloned(),
            updated_at: as_string(candidate.get("updatedAt")),
        })
        .collect();
    Ok(RelayAppNormalizeFacts {
        now: request.now,
        rows,
    })
}

fn chip_project_relay_apps(
    cold: &RelayDirectoryColdPolicy,
    facts: RelayAppNormalizeFacts,
) -> Result<Vec<RelayRegisteredApp>, String> {
    let mut seen: Vec<String> = Vec::new();
    let mut apps = Vec::new();
    for row in facts.rows {
        let key = format!("{}:{}", row.app_id, row.instance_id);
        let fresh = logic::and3(
            !row.app_id.is_empty(),
            !row.instance_id.is_empty(),
            !seen.contains(&key),
        );
        let Some(()) = fresh.then_some(()) else {
            continue;
        };
        seen.push(key);
        let status = row
            .status
            .clone()
            .filter(|status| token_in(cold.app_statuses, status))
            .unwrap_or_else(|| "online".to_string());
        let mut capabilities: Vec<String> = Vec::new();
        for raw_cap in row.capabilities.as_deref().unwrap_or(&[]) {
            let cap = value_as_string(raw_cap);
            let keep = logic::and(!cap.is_empty(), !capabilities.contains(&cap));
            let Some(()) = keep.then_some(()) else {
                continue;
            };
            capabilities.push(cap);
        }
        apps.push(RelayRegisteredApp {
            app_id: row.app_id,
            instance_id: row.instance_id,
            version: non_empty(row.version).unwrap_or_else(|| "0.0.0".to_string()),
            protocol_version: as_positive_integer(row.protocol_version.as_ref()).unwrap_or(1),
            status,
            capabilities,
            metadata: row.metadata,
            updated_at: or_now(row.updated_at, &facts.now),
        });
    }
    Ok(apps)
}

// ---------------------------------------------------------------------------
// App-id directory filter
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayDirectoryFilterRequest {
    #[serde(default)]
    pub directory: Value,
    #[serde(default)]
    pub app_id: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayDirectoryFilterOutcome {
    pub directory: Value,
}

#[derive(Debug, Clone)]
pub struct RelayDirectoryFilterFacts {
    pub app_id: String,
    pub directory: Value,
    pub devices: Vec<Value>,
}

#[compile_chips(typed)]
pub fn relay_directory_filter_chips(
) -> impl CompositeChip<RelayDirectoryColdPolicy, RelayDirectoryFilterRequest, RelayDirectoryFilterOutcome> {
    StaticChain::bind_chips(
        "net.relay_dir.filter_by_app_id",
        "relay_filter_request",
        "relay_filter_directory",
        [
            Chip::new(
                "classify_relay_filter",
                "relay_filter_request",
                "relay_filter_facts",
                Effect::Pure,
                chip_classify_relay_filter,
            ),
            Chip::new(
                "project_relay_filter",
                "relay_filter_facts",
                "relay_filter_directory",
                Effect::Pure,
                chip_project_relay_filter,
            ),
        ],
    )
}

fn chip_classify_relay_filter(
    _cold: &RelayDirectoryColdPolicy,
    request: RelayDirectoryFilterRequest,
) -> Result<RelayDirectoryFilterFacts, String> {
    let app_id = request.app_id.as_ref().map(value_as_string).unwrap_or_default();
    let devices = request
        .directory
        .get("devices")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    Ok(RelayDirectoryFilterFacts {
        app_id,
        directory: request.directory,
        devices,
    })
}

fn chip_project_relay_filter(
    _cold: &RelayDirectoryColdPolicy,
    facts: RelayDirectoryFilterFacts,
) -> Result<RelayDirectoryFilterOutcome, String> {
    let Some(directory_object) = facts.directory.as_object() else {
        return Ok(RelayDirectoryFilterOutcome {
            directory: facts.directory,
        });
    };
    let Some(()) = (!facts.app_id.is_empty()).then_some(()) else {
        return Ok(RelayDirectoryFilterOutcome {
            directory: facts.directory,
        });
    };
    let mut filtered: Vec<Value> = Vec::new();
    for device in &facts.devices {
        let Some(device_object) = device.as_object() else {
            continue;
        };
        let Some(daemon_object) = device_object.get("daemon").and_then(Value::as_object) else {
            continue;
        };
        let matching: Vec<Value> = daemon_object
            .get("apps")
            .and_then(Value::as_array)
            .map(|apps| {
                apps.iter()
                    .filter(|app| {
                        cmp::eq(
                            app.get("appId").and_then(Value::as_str),
                            Some(facts.app_id.as_str()),
                        )
                    })
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        let Some(()) = (!matching.is_empty()).then_some(()) else {
            continue;
        };
        let mut next_daemon = daemon_object.clone();
        next_daemon.insert("apps".to_string(), Value::Array(matching));
        let mut next_device = device_object.clone();
        next_device.insert("daemon".to_string(), Value::Object(next_daemon));
        filtered.push(Value::Object(next_device));
    }
    let mut next_directory = directory_object.clone();
    next_directory.insert("devices".to_string(), Value::Array(filtered));
    Ok(RelayDirectoryFilterOutcome {
        directory: Value::Object(next_directory),
    })
}

pub fn relay_endpoint_candidates(
    cold: &RelayDirectoryColdPolicy,
    input: &Value,
    now: &str,
) -> Vec<RelayEndpointCandidate> {
    normalize_relay_endpoint_candidates_with(cold, input, now)
}

pub fn relay_session_snapshots(cold: &RelayDirectoryColdPolicy, input: &Value, now: &str) -> Vec<RelayTmuxSessionSnapshot> {
    let facts = chip_classify_relay_sessions(
        cold,
        RelayNormalizeRequest {
            input: input.clone(),
            now: now.to_string(),
        },
    )
    .expect("classify_relay_sessions is total");
    chip_project_relay_sessions(cold, facts).expect("project_relay_sessions is total")
}

pub fn relay_registered_apps(cold: &RelayDirectoryColdPolicy, input: &Value, now: &str) -> Vec<RelayRegisteredApp> {
    let facts = chip_classify_relay_apps(
        cold,
        RelayNormalizeRequest {
            input: input.clone(),
            now: now.to_string(),
        },
    )
    .expect("classify_relay_apps is total");
    chip_project_relay_apps(cold, facts).expect("project_relay_apps is total")
}

pub fn relay_filtered_directory(
    cold: &RelayDirectoryColdPolicy,
    directory: &Value,
    app_id: Option<&Value>,
) -> Value {
    let facts = chip_classify_relay_filter(
        cold,
        RelayDirectoryFilterRequest {
            directory: directory.clone(),
            app_id: app_id.cloned(),
        },
    )
    .expect("classify_relay_filter is total");
    chip_project_relay_filter(cold, facts)
        .map(|outcome| outcome.directory)
        .unwrap_or_else(|_| directory.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn policy() -> &'static RelayDirectoryColdPolicy {
        &DEFAULT_RELAY_DIRECTORY_COLD_POLICY
    }

    #[test]
    fn validates_update_payload_and_reports_exact_errors() {
        let ok = validate_relay_directory_update_outcome(&json!({
            "endpoints": [{
                "id": "lan:192.168.1.20:3333",
                "kind": "lan",
                "host": "192.168.1.20",
                "port": 3333,
                "authRequired": true,
                "lastSeenAt": "2026-07-28T07:00:00.000Z"
            }],
            "publishedAt": "2026-07-28T07:00:00.000Z"
        }));
        assert!(ok.ok);
        assert_eq!(ok.error, None);

        let unknown = validate_relay_directory_update_outcome(&json!({
            "bufferSync": { "sessionId": "main" }
        }));
        assert!(!unknown.ok);
        assert_eq!(unknown.error.as_deref(), Some("unknown control field: bufferSync"));

        let bad_port = validate_relay_directory_update_outcome(&json!({
            "endpoints": [{
                "id": "lan:1",
                "kind": "lan",
                "port": 70_000,
                "authRequired": true,
                "lastSeenAt": "now"
            }]
        }));
        assert_eq!(bad_port.error.as_deref(), Some("endpoint candidate port is invalid"));

        let bad_kind = validate_relay_directory_update_outcome(&json!({
            "endpoints": [{ "id": "x", "kind": "carrier-pigeon", "authRequired": true, "lastSeenAt": "now" }]
        }));
        assert_eq!(
            bad_kind.error.as_deref(),
            Some("unsupported endpoint candidate kind: carrier-pigeon")
        );

        let not_object = validate_relay_directory_update_outcome(&json!([]));
        assert_eq!(not_object.error.as_deref(), Some("relay directory update must be an object"));
    }

    #[test]
    fn normalizes_endpoints_with_fallbacks_and_dedupe() {
        let out = relay_endpoint_candidates(
            policy(),
            &json!([
                { "kind": "unknown", "host": "h" },
                { "id": " lan:1 ", "kind": "lan", "host": " 192.168.1.2 ", "port": 3333.9, "authRequired": false },
                { "id": "lan:1", "kind": "lan", "host": "duplicate" },
                { "kind": "relay-rtc", "wsUrl": " wss://relay ", "port": 0.5 }
            ]),
            "now",
        );
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].id, "lan:1");
        assert_eq!(out[0].port, Some(3333));
        assert_eq!(out[0].host.as_deref(), Some("192.168.1.2"));
        assert!(!out[0].auth_required);
        assert_eq!(out[0].last_seen_at, "now");
        assert_eq!(out[1].id, "relay-rtc:wss://relay");
        assert_eq!(out[1].port, None);
        assert!(out[1].auth_required);
    }

    #[test]
    fn normalizes_sessions_and_apps() {
        let sessions = relay_session_snapshots(
            policy(),
            &json!([
                { "name": " main ", "cwd": "/repo", "updatedAt": "t1" },
                { "name": "main", "title": "dup" },
                { "name": "worker", "collab": { "role": "worker", "displayName": " Bob ", "agentState": " idle " } }
            ]),
            "fallback",
        );
        assert_eq!(sessions.len(), 2);
        assert_eq!(sessions[0].name, "main");
        assert_eq!(sessions[1].collab.as_ref().map(|c| c.display_name.as_str()), Some("Bob"));
        assert_eq!(sessions[1].updated_at, "fallback");

        let apps = relay_registered_apps(
            policy(),
            &json!([
                { "appId": "com.zterm", "instanceId": "i1" },
                { "appId": "com.zterm", "instanceId": "i1", "version": "9.9.9" },
                {
                    "appId": " com.zterm ",
                    "instanceId": " i2 ",
                    "version": " 1.2.3 ",
                    "protocolVersion": 2.7,
                    "status": "busy",
                    "capabilities": [" a ", "a", "", "b"],
                    "metadata": { "build": 7 }
                }
            ]),
            "now",
        );
        assert_eq!(apps.len(), 2);
        assert_eq!(apps[0].version, "0.0.0");
        assert_eq!(apps[0].protocol_version, 1);
        assert_eq!(apps[0].status, "online");
        assert_eq!(apps[1].protocol_version, 2);
        assert_eq!(apps[1].capabilities, vec!["a".to_string(), "b".to_string()]);
        assert!(apps[1].metadata.is_some());
    }

    #[test]
    fn filters_directory_by_app_id() {
        let directory = json!({
            "schemaVersion": 1,
            "user": { "id": "u1", "username": "fan" },
            "devices": [
                {
                    "deviceId": "d1",
                    "daemon": {
                        "hostId": "h1",
                        "apps": [
                            { "appId": "com.zterm", "instanceId": "a" },
                            { "appId": "other", "instanceId": "b" }
                        ]
                    }
                },
                { "deviceId": "d2", "daemon": null }
            ],
            "updatedAt": "now"
        });
        let filtered = relay_filtered_directory(policy(), &directory, Some(&json!(" com.zterm ")));
        let devices = filtered["devices"].as_array().expect("devices");
        assert_eq!(devices.len(), 1);
        assert_eq!(devices[0]["deviceId"], json!("d1"));
        assert_eq!(devices[0]["daemon"]["apps"].as_array().map(Vec::len), Some(1));
        assert_eq!(devices[0]["daemon"]["hostId"], json!("h1"));

        let echoed = relay_filtered_directory(policy(), &directory, Some(&json!("  ")));
        assert_eq!(echoed, directory);
    }
}
