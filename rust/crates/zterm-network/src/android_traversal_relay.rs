// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure Android traversal-relay server and store decision circuits.
//!
//! Migrated from `android/src/traversal-relay/relay-server-chips.ts` and
//! `android/src/traversal-relay/relay-store-chips.ts`. Cold tables travel with
//! the request; production code has zero handwritten `if` / `match`.

use zterm_chip_wrapper::zterm_chips_typed;
use crate::chip_decide::classify_value;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::lut;
use pipeline_runtime::operators::mux;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, Copy, Default)]
pub struct AndroidTraversalRelayColdPolicy;

pub const DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY: AndroidTraversalRelayColdPolicy =
    AndroidTraversalRelayColdPolicy;

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RelayValueRequest {
    #[serde(default)]
    pub table: Vec<Value>,
    #[serde(default)]
    pub input: Value,
}

fn bool_at(value: &Value, key: &str) -> bool {
    value.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn opt_bool_at(value: &Value, key: &str) -> Option<bool> {
    value.get(key).and_then(Value::as_bool)
}

fn str_at(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn int_at(value: &Value, key: &str) -> i64 {
    value.get(key).and_then(Value::as_i64).unwrap_or(0)
}

fn row_bool(row: &Value, key: &str, fact: bool) -> bool {
    opt_bool_at(row, key).map_or(true, |value| value == fact)
}

fn row_str(row: &Value, key: &str, fact: &str) -> bool {
    row.get(key)
        .and_then(Value::as_str)
        .map_or(true, |value| value == fact)
}

fn pick(
    table: &[Value],
    pred: impl Fn(&Value) -> bool,
    map: impl Fn(&Value) -> Value,
) -> Result<Value, String> {
    crate::chip_decide::pick_row(table, pred).map(|row| map(&row))
}


macro_rules! relay_decide {
    ($name:ident, |$facts:ident| $body:block) => {
        fn $name(_: &AndroidTraversalRelayColdPolicy, $facts: Value) -> Result<Value, String> $body
    };
}

// ---------------------------------------------------------------------------
// Relay server circuits (7)
// ---------------------------------------------------------------------------

classify_value!(
    AndroidTraversalRelayColdPolicy,
    classify_http_auth_gate,
    RelayValueRequest,
    |request| {
        let input = request.input;
        let matched = input.get("matchedAuthMode").and_then(Value::as_str).map(str::to_string);
        Ok(json!({
            "table": request.table,
            "isOptionsPreflight": str_at(&input, "method") == "OPTIONS",
            "hasMatchedRoute": matched.is_some(),
            "authMode": matched,
            "requiresBodySchema": bool_at(&input, "hasBodySchema"),
        }))
    },
);


fn decide_http_auth_gate(_: &AndroidTraversalRelayColdPolicy, facts: Value) -> Result<Value, String> {
    let table = facts["table"].as_array().cloned().unwrap_or_default();
    let is_options = bool_at(&facts, "isOptionsPreflight");
    let has_route = bool_at(&facts, "hasMatchedRoute");
    let auth_mode = facts.get("authMode").and_then(Value::as_str).unwrap_or("");
    let requires_body = bool_at(&facts, "requiresBodySchema");
    pick(
        &table,
        |row| {
            bool_at(row, "isOptionsPreflight") == is_options
                && row_bool(row, "hasMatchedRoute", has_route)
                && row_str(row, "authMode", auth_mode)
                && row_bool(row, "requiresBodySchema", requires_body)
        },
        |row| row.get("action").cloned().unwrap_or(Value::Null),
    )
}

zterm_chips_typed!(
    pub android_relay_http_auth_gate_chips,
    CompositeChip< AndroidTraversalRelayColdPolicy, RelayValueRequest, Value, >,
    StaticChain::bind_chips(
        "relay.http_auth_gate",
        "relay_http_route_match_context",
        "relay_http_auth_gate_action",
        [
            Chip::new(
                "normalize_http_route_auth_context",
                "relay_http_route_match_context",
                "relay_normalized_http_auth_context",
                Effect::Pure,
                classify_http_auth_gate,
            ),
            Chip::new(
                "decide_http_auth_gate_action",
                "relay_normalized_http_auth_context",
                "relay_http_auth_gate_action",
                Effect::Pure,
                decide_http_auth_gate,
            ),
        ],
    )
);

classify_value!(
    AndroidTraversalRelayColdPolicy,
    classify_host_registration,
    RelayValueRequest,
    |request| {
        let input = request.input;
        Ok(json!({
            "table": request.table,
            "validRegistration": bool_at(&input, "isAuthenticated")
                && !str_at(&input, "hostId").trim().is_empty()
                && !str_at(&input, "deviceId").trim().is_empty(),
            "hasExistingHost": bool_at(&input, "hasExistingHost"),
        }))
    },
);


relay_decide!(decide_host_registration, |facts| {
        let table = facts["table"].as_array().cloned().unwrap_or_default();
        let valid = bool_at(&facts, "validRegistration");
        let exists = bool_at(&facts, "hasExistingHost");
        pick(
            &table,
            |row| {
                bool_at(row, "validRegistration") == valid
                    && row_bool(row, "hasExistingHost", exists)
            },
            |row| row.get("action").cloned().unwrap_or(Value::Null),
        )
});

zterm_chips_typed!(
    pub android_relay_host_registration_chips,
    CompositeChip< AndroidTraversalRelayColdPolicy, RelayValueRequest, Value, >,
    StaticChain::bind_chips(
        "relay.host_registration_admit",
        "relay_host_ws_registration_request",
        "relay_host_ws_registration_action",
        [
            Chip::new(
                "validate_host_registration_identity",
                "relay_host_ws_registration_request",
                "relay_validated_host_registration",
                Effect::Pure,
                classify_host_registration,
            ),
            Chip::new(
                "decide_host_registration_action",
                "relay_validated_host_registration",
                "relay_host_ws_registration_action",
                Effect::Pure,
                decide_host_registration,
            ),
        ],
    )
);

classify_value!(
    AndroidTraversalRelayColdPolicy,
    classify_client_peer,
    RelayValueRequest,
    |request| {
        let input = request.input;
        let trimmed = str_at(&input, "hostId").trim().to_string();
        Ok(json!({
            "table": request.table,
            "isAuthenticated": bool_at(&input, "isAuthenticated"),
            "trimmedHostId": trimmed,
            "hasHostId": !trimmed.is_empty(),
            "hasDeviceId": !str_at(&input, "deviceId").trim().is_empty(),
            "isTargetHostOnline": bool_at(&input, "isTargetHostOnline"),
            "hasActiveLeasePeer": bool_at(&input, "hasActiveLeasePeer"),
            "hasResumableIdlePeer": bool_at(&input, "hasResumableIdlePeer"),
        }))
    },
);


fn decide_client_peer(_: &AndroidTraversalRelayColdPolicy, facts: Value) -> Result<Value, String> {
    let table = facts["table"].as_array().cloned().unwrap_or_default();
    let authed = bool_at(&facts, "isAuthenticated");
    let has_host = bool_at(&facts, "hasHostId");
    let has_device = bool_at(&facts, "hasDeviceId");
    let online = bool_at(&facts, "isTargetHostOnline");
    let active = bool_at(&facts, "hasActiveLeasePeer");
    let idle = bool_at(&facts, "hasResumableIdlePeer");
    let host = str_at(&facts, "trimmedHostId");
    pick(
        &table,
        |row| {
            bool_at(row, "isAuthenticated") == authed
                && row_bool(row, "hasHostId", has_host)
                && row_bool(row, "hasDeviceId", has_device)
                && row_bool(row, "isTargetHostOnline", online)
                && row_bool(row, "hasActiveLeasePeer", active)
                && row_bool(row, "hasResumableIdlePeer", idle)
        },
        |row| {
            let action = str_at(row, "action");
            let err = mux::mux_opt_lazy((action == "reject-unauthorized-client")
                .then_some("unauthorized relay client".to_string())
                .or((action == "reject-missing-host-id").then_some("hostId is required".to_string()))
                .or((action == "reject-missing-device-id").then_some("deviceId is required".to_string())), |value| Some(value), || {
                    mux::mux2_lazy((action == "reject-host-offline"), (), |_| Some( format!("host {host} is offline")), |_| None)
                });
            let close_reason = mux::mux2_lazy((action == "reject-host-offline"), (), |_| Some( "host offline".to_string()), |_| None)
                .or(err.clone());
            json!({
                "action": action,
                "rejectCloseCode": row.get("rejectCloseCode").cloned().unwrap_or(Value::Null),
                "rejectErrorMessage": err,
                "rejectCloseReason": close_reason,
            })
        },
    )
}

zterm_chips_typed!(
    pub android_relay_client_peer_admit_chips,
    CompositeChip< AndroidTraversalRelayColdPolicy, RelayValueRequest, Value, >,
    StaticChain::bind_chips(
        "relay.client_peer_admit",
        "relay_client_peer_ws_request",
        "relay_client_peer_lease_decision",
        [
            Chip::new(
                "inspect_client_peer_credentials_and_lease",
                "relay_client_peer_ws_request",
                "relay_normalized_client_peer_facts",
                Effect::Pure,
                classify_client_peer,
            ),
            Chip::new(
                "decide_client_peer_lease_admission",
                "relay_normalized_client_peer_facts",
                "relay_client_peer_lease_decision",
                Effect::Pure,
                decide_client_peer,
            ),
        ],
    )
);

classify_value!(
    AndroidTraversalRelayColdPolicy,
    classify_host_envelope,
    RelayValueRequest,
    |request| {
        let input = request.input;
        let envelope_type = str_at(&input, "envelopeType");
        Ok(json!({
            "table": request.table,
            "isCurrentHostSocket": bool_at(&input, "isCurrentHostSocket"),
            "isDirectoryUpdate": envelope_type == "directory-update",
            "hasTargetPeerClient": bool_at(&input, "hasPeerId") && bool_at(&input, "hasTargetPeerClient"),
            "isPeerClose": envelope_type == "relay-peer-close",
            "isForwardableOpenSignal": envelope_type == "relay-signal"
                && bool_at(&input, "hasSignalMessage")
                && bool_at(&input, "isTargetPeerSocketOpen"),
        }))
    },
);


fn decide_host_envelope(_: &AndroidTraversalRelayColdPolicy, facts: Value) -> Result<Value, String> {
    let table = facts["table"].as_array().cloned().unwrap_or_default();
    let current = bool_at(&facts, "isCurrentHostSocket");
    let directory = bool_at(&facts, "isDirectoryUpdate");
    let peer = bool_at(&facts, "hasTargetPeerClient");
    let close = bool_at(&facts, "isPeerClose");
    let signal = bool_at(&facts, "isForwardableOpenSignal");
    pick(
        &table,
        |row| {
            bool_at(row, "isCurrentHostSocket") == current
                && row_bool(row, "isDirectoryUpdate", directory)
                && row_bool(row, "hasTargetPeerClient", peer)
                && row_bool(row, "isPeerClose", close)
                && row_bool(row, "isForwardableOpenSignal", signal)
        },
        |row| row.get("action").cloned().unwrap_or(Value::Null),
    )
}

zterm_chips_typed!(
    pub android_relay_host_envelope_route_chips,
    CompositeChip< AndroidTraversalRelayColdPolicy, RelayValueRequest, Value, >,
    StaticChain::bind_chips(
        "relay.host_envelope_route",
        "relay_host_ws_envelope",
        "relay_host_envelope_route_action",
        [
            Chip::new(
                "classify_host_ws_envelope",
                "relay_host_ws_envelope",
                "relay_classified_host_envelope",
                Effect::Pure,
                classify_host_envelope,
            ),
            Chip::new(
                "decide_host_envelope_route",
                "relay_classified_host_envelope",
                "relay_host_envelope_route_action",
                Effect::Pure,
                decide_host_envelope,
            ),
        ],
    )
);

fn parse_range_bounds(header: &str, total_size: i64) -> Option<(i64, i64)> {
    let spec = header.trim().strip_prefix("bytes=")?;
    let (start_raw, end_raw) = spec.split_once('-')?;
    let start_ok = !start_raw.is_empty() && start_raw.chars().all(|c| c.is_ascii_digit());
    let end_ok = end_raw.is_empty() || end_raw.chars().all(|c| c.is_ascii_digit());
    let start = start_raw.parse::<i64>().ok();
    let end = end_raw.parse::<i64>().ok();
    let resolved_end = end_raw.is_empty().then_some(total_size - 1).or(end);
    (start_ok && end_ok).then_some(()).and_then(|_| Some((start?, resolved_end?)))
}

classify_value!(
    AndroidTraversalRelayColdPolicy,
    classify_update_static,
    RelayValueRequest,
    |request| {
        let input = request.input;
        let file_exists = bool_at(&input, "fileExists");
        let total = int_at(&input, "totalSize");
        let method = str_at(&input, "method");
        let range_header = str_at(&input, "rangeHeader");
        let parsed = parse_range_bounds(&range_header, total);
        let has_range = file_exists && parsed.is_some() && total > 0;
        let (range_start, range_end, range_valid) = parsed
            .filter(|_| has_range)
            .map(|(start, end)| {
                let bounded_end = end.min(total - 1);
                (
                    start,
                    bounded_end,
                    start >= 0 && start <= bounded_end && start < total,
                )
            })
            .unwrap_or((0, (total - 1).max(0), false));
        Ok(json!({
            "table": request.table,
            "fileExists": file_exists,
            "hasApplicableRange": has_range,
            "rangeValid": range_valid,
            "omitBody": method == "HEAD",
            "rangeStart": range_start,
            "rangeEnd": range_end,
        }))
    },
);


relay_decide!(decide_update_static, |facts| {
        let table = facts["table"].as_array().cloned().unwrap_or_default();
        let file_exists = bool_at(&facts, "fileExists");
        let has_range = bool_at(&facts, "hasApplicableRange");
        let range_valid = bool_at(&facts, "rangeValid");
        pick(
            &table,
            |row| {
                bool_at(row, "fileExists") == file_exists
                    && row_bool(row, "hasApplicableRange", has_range)
                    && row_bool(row, "rangeValid", range_valid)
            },
            |row| {
                json!({
                    "action": row.get("action").cloned().unwrap_or(Value::Null),
                    "statusCode": row.get("statusCode").cloned().unwrap_or(Value::Null),
                    "omitBody": bool_at(&facts, "omitBody"),
                    "rangeStart": facts.get("rangeStart").cloned().unwrap_or(json!(0)),
                    "rangeEnd": facts.get("rangeEnd").cloned().unwrap_or(json!(0)),
                })
            },
        )
});

zterm_chips_typed!(
    pub android_relay_update_static_serve_chips,
    CompositeChip< AndroidTraversalRelayColdPolicy, RelayValueRequest, Value, >,
    StaticChain::bind_chips(
        "relay.update_static_serve",
        "relay_update_static_request",
        "relay_update_static_serve_plan",
        [
            Chip::new(
                "parse_update_static_range_request",
                "relay_update_static_request",
                "relay_normalized_update_static_facts",
                Effect::Pure,
                classify_update_static,
            ),
            Chip::new(
                "decide_update_static_serve_plan",
                "relay_normalized_update_static_facts",
                "relay_update_static_serve_plan",
                Effect::Pure,
                decide_update_static,
            ),
        ],
    )
);

classify_value!(
    AndroidTraversalRelayColdPolicy,
    classify_device_stream_frame,
    RelayValueRequest,
    |request| {
        let input = request.input;
        let frame_type = str_at(&input, "frameType");
        let connection_id = str_at(&input, "connectionDeviceId").trim().to_string();
        let payload_id = str_at(&input, "payloadDeviceId").trim().to_string();
        let effective = mux::mux2_lazy((frame_type == "device-meta"), (), |_| mux::mux2_lazy((!payload_id.is_empty()), (), |_| payload_id.clone(), |_| connection_id.clone()), |_| connection_id.clone());
        let payload_matches = payload_id.is_empty() || payload_id == connection_id;
        Ok(json!({
            "table": request.table,
            "frameType": frame_type,
            "hasEffectiveDeviceId": !effective.is_empty(),
            "payloadMatchesConnection": payload_matches,
            "effectiveDeviceId": effective,
            "shouldBindConnectionDeviceId": frame_type == "device-meta"
                && connection_id.is_empty()
                && !effective.is_empty(),
        }))
    },
);


relay_decide!(decide_device_stream_frame, |facts| {
        let table = facts["table"].as_array().cloned().unwrap_or_default();
        let frame_type = str_at(&facts, "frameType");
        let has_id = bool_at(&facts, "hasEffectiveDeviceId");
        let payload_matches = bool_at(&facts, "payloadMatchesConnection");
        pick(
            &table,
            |row| {
                str_at(row, "frameType") == frame_type
                    && row_bool(row, "hasEffectiveDeviceId", has_id)
                    && row_bool(row, "payloadMatchesConnection", payload_matches)
            },
            |row| {
                json!({
                    "action": row.get("action").cloned().unwrap_or(Value::Null),
                    "errorKind": row.get("errorKind").cloned().unwrap_or(Value::Null),
                    "effectiveDeviceId": facts.get("effectiveDeviceId").cloned().unwrap_or(json!("")),
                    "shouldBindConnectionDeviceId": bool_at(&facts, "shouldBindConnectionDeviceId"),
                })
            },
        )
});

zterm_chips_typed!(
    pub android_relay_device_stream_frame_chips,
    CompositeChip< AndroidTraversalRelayColdPolicy, RelayValueRequest, Value, >,
    StaticChain::bind_chips(
        "relay.device_stream_frame_policy",
        "relay_device_stream_frame_request",
        "relay_device_stream_frame_decision",
        [
            Chip::new(
                "inspect_device_stream_frame_identity",
                "relay_device_stream_frame_request",
                "relay_normalized_device_stream_frame_facts",
                Effect::Pure,
                classify_device_stream_frame,
            ),
            Chip::new(
                "decide_device_stream_frame_action",
                "relay_normalized_device_stream_frame_facts",
                "relay_device_stream_frame_decision",
                Effect::Pure,
                decide_device_stream_frame,
            ),
        ],
    )
);

classify_value!(
    AndroidTraversalRelayColdPolicy,
    classify_client_signal_forward,
    RelayValueRequest,
    |request| {
        let input = request.input;
        Ok(json!({
            "table": request.table,
            "isCloseSignal": str_at(&input, "messageType") == "rtc-close",
            "isHostSocketOpen": bool_at(&input, "isHostSocketOpen"),
        }))
    },
);


relay_decide!(decide_client_signal_forward, |facts| {
        let table = facts["table"].as_array().cloned().unwrap_or_default();
        let close = bool_at(&facts, "isCloseSignal");
        let open = bool_at(&facts, "isHostSocketOpen");
        pick(
            &table,
            |row| {
                bool_at(row, "isCloseSignal") == close
                    && bool_at(row, "isHostSocketOpen") == open
            },
            |row| crate::chip_decide::out(row, &["action", "forwardToHost", "closePeerAfterForward"]),
        )
});

zterm_chips_typed!(
    pub android_relay_client_signal_forward_chips,
    CompositeChip< AndroidTraversalRelayColdPolicy, RelayValueRequest, Value, >,
    StaticChain::bind_chips(
        "relay.client_signal_forward",
        "relay_client_signal_forward_request",
        "relay_client_signal_forward_plan",
        [
            Chip::new(
                "classify_client_signal_forward",
                "relay_client_signal_forward_request",
                "relay_classified_client_signal_forward",
                Effect::Pure,
                classify_client_signal_forward,
            ),
            Chip::new(
                "decide_client_signal_forward_plan",
                "relay_classified_client_signal_forward",
                "relay_client_signal_forward_plan",
                Effect::Pure,
                decide_client_signal_forward,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// Relay store circuits (8)
// ---------------------------------------------------------------------------

fn parse_iso_ms(value: &str) -> Option<i64> {
    let bytes = value.as_bytes();
    let year = value.get(0..4)?.parse::<i64>().ok()?;
    let month = value.get(5..7)?.parse::<i64>().ok()?;
    let day = value.get(8..10)?.parse::<i64>().ok()?;
    let hour = value.get(11..13)?.parse::<i64>().ok()?;
    let minute = value.get(14..16)?.parse::<i64>().ok()?;
    let second = value.get(17..19)?.parse::<i64>().ok()?;
    let millis = value
        .get(19..)
        .and_then(|rest| rest.strip_prefix('.'))
        .and_then(|rest| rest.get(0..3))
        .and_then(|ms| ms.parse::<i64>().ok())
        .unwrap_or(0);
    let y = year - (month <= 2).then_some(1).unwrap_or(0);
    let era = (y >= 0).then_some(y).unwrap_or(y - 399) / 400;
    let yoe = y - era * 400;
    let mp = month + if_month_offset(month);
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    let _ = bytes;
    Some(days * 86_400_000 + hour * 3_600_000 + minute * 60_000 + second * 1000 + millis)
}

fn if_month_offset(month: i64) -> i64 {
    (month <= 2).then_some(9).unwrap_or(-3)
}

classify_value!(
    AndroidTraversalRelayColdPolicy,
    classify_challenge_consume,
    RelayValueRequest,
    |request| {
        let input = request.input;
        let stored = input.get("storedChallenge").filter(|v| !v.is_null());
        let expires_at = stored.and_then(|v| v.get("expiresAt")).and_then(Value::as_str);
        let challenge = stored.and_then(|v| v.get("challenge")).and_then(Value::as_str);
        let now = int_at(&input, "nowMs");
        Ok(json!({
            "table": request.table,
            "challengeExists": stored.is_some(),
            "isExpired": expires_at.and_then(parse_iso_ms).map_or(false, |ms| ms <= now),
            "proofMatches": challenge.map_or(false, |c| c == str_at(&input, "providedChallengeValue")),
        }))
    },
);


relay_decide!(decide_challenge_consume, |facts| {
        let table = facts["table"].as_array().cloned().unwrap_or_default();
        let exists = bool_at(&facts, "challengeExists");
        let expired = bool_at(&facts, "isExpired");
        let matches = bool_at(&facts, "proofMatches");
        pick(
            &table,
            |row| {
                bool_at(row, "challengeExists") == exists
                    && row_bool(row, "isExpired", expired)
                    && row_bool(row, "proofMatches", matches)
            },
            |row| {
                crate::chip_decide::out(
                    row,
                    &[
                        "disposition",
                        "deleteStoredChallenge",
                        "errorStatus",
                        "errorCode",
                        "errorMessage",
                    ],
                )
            },
        )
});

zterm_chips_typed!(
    pub android_relay_store_challenge_consume_chips,
    CompositeChip< AndroidTraversalRelayColdPolicy, RelayValueRequest, Value, >,
    StaticChain::bind_chips(
        "relay_store.challenge_consume",
        "relay_machine_challenge_attempt",
        "relay_machine_challenge_disposition",
        [
            Chip::new(
                "inspect_relay_machine_challenge_attempt",
                "relay_machine_challenge_attempt",
                "relay_normalized_relay_challenge_facts",
                Effect::Pure,
                classify_challenge_consume,
            ),
            Chip::new(
                "decide_relay_machine_challenge_disposition",
                "relay_normalized_relay_challenge_facts",
                "relay_machine_challenge_disposition",
                Effect::Pure,
                decide_challenge_consume,
            ),
        ],
    )
);

classify_value!(
    AndroidTraversalRelayColdPolicy,
    classify_offline_cleanup,
    RelayValueRequest,
    |request| {
        let input = request.input;
        let rows = input["ownedRows"].as_array().cloned().unwrap_or_default();
        let has_owned = !rows.is_empty();
        let stored_flag = has_owned
            && rows
                .iter()
                .any(|r| bool_at(r, "clientConnected") || bool_at(r, "daemonConnected"));
        let all_daemon = has_owned
            && !stored_flag
            && rows.iter().all(|r| !str_at(r, "daemonHostId").is_empty());
        let physical = has_owned
            && !stored_flag
            && all_daemon
            && bool_at(&input, "hasPhysicalSocketConnection");
        Ok(json!({
            "table": request.table,
            "hasOwnedRows": has_owned,
            "ownedByForeignAccount": bool_at(&input, "ownedByForeignAccount"),
            "hasStoredConnectionFlag": stored_flag,
            "allRowsHaveDaemonHostId": all_daemon,
            "hasPhysicalSocketConnection": physical,
        }))
    },
);


fn decide_offline_cleanup(_: &AndroidTraversalRelayColdPolicy, facts: Value) -> Result<Value, String> {
    let table = facts["table"].as_array().cloned().unwrap_or_default();
    let owned = bool_at(&facts, "hasOwnedRows");
    let foreign = bool_at(&facts, "ownedByForeignAccount");
    let stored = bool_at(&facts, "hasStoredConnectionFlag");
    let daemon = bool_at(&facts, "allRowsHaveDaemonHostId");
    let physical = bool_at(&facts, "hasPhysicalSocketConnection");
    pick(
        &table,
        |row| {
            bool_at(row, "hasOwnedRows") == owned
                && row_bool(row, "ownedByForeignAccount", foreign)
                && row_bool(row, "hasStoredConnectionFlag", stored)
                && row_bool(row, "allRowsHaveDaemonHostId", daemon)
                && row_bool(row, "hasPhysicalSocketConnection", physical)
        },
        |row| crate::chip_decide::out(row, &["disposition", "rejectReason"]),
    )
}

zterm_chips_typed!(
    pub android_relay_store_offline_device_cleanup_chips,
    CompositeChip< AndroidTraversalRelayColdPolicy, RelayValueRequest, Value, >,
    StaticChain::bind_chips(
        "relay_store.offline_device_cleanup",
        "relay_device_cleanup_candidate",
        "relay_device_cleanup_disposition",
        [
            Chip::new(
                "inspect_relay_device_cleanup_eligibility",
                "relay_device_cleanup_candidate",
                "relay_normalized_relay_device_cleanup_facts",
                Effect::Pure,
                classify_offline_cleanup,
            ),
            Chip::new(
                "decide_relay_device_cleanup_disposition",
                "relay_normalized_relay_device_cleanup_facts",
                "relay_device_cleanup_disposition",
                Effect::Pure,
                decide_offline_cleanup,
            ),
        ],
    )
);

classify_value!(
    AndroidTraversalRelayColdPolicy,
    classify_machine_enroll,
    RelayValueRequest,
    |request| {
        let input = request.input;
        let proof = input.get("existingByProof").filter(|v| !v.is_null());
        Ok(json!({
            "table": request.table,
            "hasExistingProofMatch": proof.is_some(),
            "proofOwnedByCaller": proof.map_or(false, |p| str_at(p, "ownerAccountId") == str_at(&input, "callerUserId")),
            "proofMachineActive": proof.map_or(false, |p| str_at(p, "status") == "active"),
            "proofBoundToSameDevice": proof.map_or(false, |p| str_at(p, "deviceId") == str_at(&input, "targetDeviceId")),
            "callerAlreadyHasDeviceEnrolled": bool_at(&input, "hasExistingAccountDeviceBinding"),
        }))
    },
);


fn decide_machine_enroll(_: &AndroidTraversalRelayColdPolicy, facts: Value) -> Result<Value, String> {
    let table = facts["table"].as_array().cloned().unwrap_or_default();
    let proof = bool_at(&facts, "hasExistingProofMatch");
    let owner = bool_at(&facts, "proofOwnedByCaller");
    let active = bool_at(&facts, "proofMachineActive");
    let same = bool_at(&facts, "proofBoundToSameDevice");
    let enrolled = bool_at(&facts, "callerAlreadyHasDeviceEnrolled");
    pick(
        &table,
        |row| {
            bool_at(row, "hasExistingProofMatch") == proof
                && row_bool(row, "proofOwnedByCaller", owner)
                && row_bool(row, "proofMachineActive", active)
                && row_bool(row, "proofBoundToSameDevice", same)
                && row_bool(row, "callerAlreadyHasDeviceEnrolled", enrolled)
        },
        |row| crate::chip_decide::out(row, &["disposition", "errorStatus", "errorCode", "errorMessage"]),
    )
}

zterm_chips_typed!(
    pub android_relay_store_machine_enroll_chips,
    CompositeChip< AndroidTraversalRelayColdPolicy, RelayValueRequest, Value, >,
    StaticChain::bind_chips(
        "relay_store.machine_enroll",
        "relay_machine_enroll_context",
        "relay_machine_enroll_disposition",
        [
            Chip::new(
                "inspect_relay_machine_enroll_conflicts",
                "relay_machine_enroll_context",
                "relay_normalized_relay_machine_enroll_facts",
                Effect::Pure,
                classify_machine_enroll,
            ),
            Chip::new(
                "decide_relay_machine_enroll_disposition",
                "relay_normalized_relay_machine_enroll_facts",
                "relay_machine_enroll_disposition",
                Effect::Pure,
                decide_machine_enroll,
            ),
        ],
    )
);

classify_value!(
    AndroidTraversalRelayColdPolicy,
    classify_machine_access,
    RelayValueRequest,
    |request| {
        let input = request.input;
        let machine = input.get("machine").filter(|v| !v.is_null());
        let provided = input.get("providedTokenHash").and_then(Value::as_str);
        Ok(json!({
            "table": request.table,
            "machineExists": machine.is_some(),
            "ownedByCaller": machine.map_or(false, |m| str_at(m, "ownerAccountId") == str_at(&input, "callerUserId")),
            "operation": str_at(&input, "operation"),
            "isActive": machine.map_or(false, |m| str_at(m, "status") == "active"),
            "tokenHashMatches": machine.zip(provided).map_or(false, |(m, token)| str_at(m, "deviceTokenHash") == token),
        }))
    },
);


fn decide_machine_access(_: &AndroidTraversalRelayColdPolicy, facts: Value) -> Result<Value, String> {
    let table = facts["table"].as_array().cloned().unwrap_or_default();
    let exists = bool_at(&facts, "machineExists");
    let owned = bool_at(&facts, "ownedByCaller");
    let operation = str_at(&facts, "operation");
    let active = bool_at(&facts, "isActive");
    let matches = bool_at(&facts, "tokenHashMatches");
    pick(
        &table,
        |row| {
            bool_at(row, "machineExists") == exists
                && row_bool(row, "ownedByCaller", owned)
                && row_str(row, "operation", &operation)
                && row_bool(row, "isActive", active)
                && row_bool(row, "tokenHashMatches", matches)
        },
        |row| crate::chip_decide::out(row, &["disposition", "errorStatus", "errorCode", "errorMessage"]),
    )
}

zterm_chips_typed!(
    pub android_relay_store_machine_access_chips,
    CompositeChip< AndroidTraversalRelayColdPolicy, RelayValueRequest, Value, >,
    StaticChain::bind_chips(
        "relay_store.machine_access_gate",
        "relay_machine_access_request",
        "relay_machine_access_disposition",
        [
            Chip::new(
                "inspect_relay_machine_ownership_and_proof",
                "relay_machine_access_request",
                "relay_normalized_relay_machine_access_facts",
                Effect::Pure,
                classify_machine_access,
            ),
            Chip::new(
                "decide_relay_machine_access_disposition",
                "relay_normalized_relay_machine_access_facts",
                "relay_machine_access_disposition",
                Effect::Pure,
                decide_machine_access,
            ),
        ],
    )
);

classify_value!(
    AndroidTraversalRelayColdPolicy,
    classify_account_auth,
    RelayValueRequest,
    |request| {
        let input = request.input;
        Ok(json!({
            "table": request.table,
            "operation": str_at(&input, "operation"),
            "hasUsername": !str_at(&input, "username").trim().is_empty(),
            "hasPassword": !str_at(&input, "password").trim().is_empty(),
            "usernameExists": bool_at(&input, "usernameExists"),
            "passwordMatches": bool_at(&input, "passwordMatches"),
        }))
    },
);


fn decide_account_auth(_: &AndroidTraversalRelayColdPolicy, facts: Value) -> Result<Value, String> {
    let table = facts["table"].as_array().cloned().unwrap_or_default();
    let op = str_at(&facts, "operation");
    let user = bool_at(&facts, "hasUsername");
    let pass = bool_at(&facts, "hasPassword");
    let exists = bool_at(&facts, "usernameExists");
    let matches = bool_at(&facts, "passwordMatches");
    pick(
        &table,
        |row| {
            str_at(row, "operation") == op
                && row_bool(row, "hasUsername", user)
                && row_bool(row, "hasPassword", pass)
                && row_bool(row, "usernameExists", exists)
                && row_bool(row, "passwordMatches", matches)
        },
        |row| crate::chip_decide::out(row, &["disposition", "errorMessage"]),
    )
}

zterm_chips_typed!(
    pub android_relay_store_account_auth_chips,
    CompositeChip< AndroidTraversalRelayColdPolicy, RelayValueRequest, Value, >,
    StaticChain::bind_chips(
        "relay_store.account_auth",
        "relay_account_auth_request",
        "relay_account_auth_disposition",
        [
            Chip::new(
                "inspect_relay_account_auth_credentials",
                "relay_account_auth_request",
                "relay_normalized_relay_account_auth_facts",
                Effect::Pure,
                classify_account_auth,
            ),
            Chip::new(
                "decide_relay_account_auth_disposition",
                "relay_normalized_relay_account_auth_facts",
                "relay_account_auth_disposition",
                Effect::Pure,
                decide_account_auth,
            ),
        ],
    )
);

classify_value!(
    AndroidTraversalRelayColdPolicy,
    classify_token_lifecycle,
    RelayValueRequest,
    |request| {
        let input = request.input;
        Ok(json!({
            "table": request.table,
            "operation": str_at(&input, "operation"),
            "hasToken": !str_at(&input, "rawToken").trim().is_empty(),
            "tokenExists": bool_at(&input, "tokenExists"),
            "isRevoked": bool_at(&input, "isRevoked"),
            "userExists": bool_at(&input, "userExists"),
        }))
    },
);


fn decide_token_lifecycle(_: &AndroidTraversalRelayColdPolicy, facts: Value) -> Result<Value, String> {
    let table = facts["table"].as_array().cloned().unwrap_or_default();
    let op = str_at(&facts, "operation");
    let has = bool_at(&facts, "hasToken");
    let exists = bool_at(&facts, "tokenExists");
    let revoked = bool_at(&facts, "isRevoked");
    let user = bool_at(&facts, "userExists");
    pick(
        &table,
        |row| {
            str_at(row, "operation") == op
                && bool_at(row, "hasToken") == has
                && row_bool(row, "tokenExists", exists)
                && row_bool(row, "isRevoked", revoked)
                && row_bool(row, "userExists", user)
        },
        |row| crate::chip_decide::out(row, &["disposition", "commitMutation", "errorMessage"]),
    )
}

zterm_chips_typed!(
    pub android_relay_store_token_lifecycle_chips,
    CompositeChip< AndroidTraversalRelayColdPolicy, RelayValueRequest, Value, >,
    StaticChain::bind_chips(
        "relay_store.token_lifecycle",
        "relay_token_lifecycle_request",
        "relay_token_lifecycle_disposition",
        [
            Chip::new(
                "inspect_relay_token_lifecycle_facts",
                "relay_token_lifecycle_request",
                "relay_normalized_relay_token_lifecycle_facts",
                Effect::Pure,
                classify_token_lifecycle,
            ),
            Chip::new(
                "decide_relay_token_lifecycle_disposition",
                "relay_normalized_relay_token_lifecycle_facts",
                "relay_token_lifecycle_disposition",
                Effect::Pure,
                decide_token_lifecycle,
            ),
        ],
    )
);

classify_value!(
    AndroidTraversalRelayColdPolicy,
    classify_token_retention,
    RelayValueRequest,
    |request| {
        let input = request.input;
        let bucket = int_at(&input, "bucketLength");
        let max = int_at(&input, "maxPerUser");
        Ok(json!({
            "table": request.table,
            "quotaPositive": max > 0,
            "exceedsQuota": bucket > max,
            "bucketLength": bucket,
            "maxPerUser": max,
        }))
    },
);


fn decide_token_retention(_: &AndroidTraversalRelayColdPolicy, facts: Value) -> Result<Value, String> {
    let table = facts["table"].as_array().cloned().unwrap_or_default();
    let positive = bool_at(&facts, "quotaPositive");
    let exceeds = bool_at(&facts, "exceedsQuota");
    pick(
        &table,
        |row| {
            bool_at(row, "quotaPositive") == positive && row_bool(row, "exceedsQuota", exceeds)
        },
        |row| {
            let action = str_at(row, "action");
            let retain = (action == "drop-invalid-bucket")
                .then_some(0)
                .or(mux::mux2_lazy((action == "prune-oldest-to-quota"), (), |_| Some( int_at(&facts, "maxPerUser")), |_| None))
                .unwrap_or(int_at(&facts, "bucketLength"));
            json!({ "action": action, "retainCount": retain })
        },
    )
}

zterm_chips_typed!(
    pub android_relay_store_token_retention_chips,
    CompositeChip< AndroidTraversalRelayColdPolicy, RelayValueRequest, Value, >,
    StaticChain::bind_chips(
        "relay_store.token_retention",
        "relay_token_retention_bucket",
        "relay_token_retention_plan",
        [
            Chip::new(
                "inspect_relay_token_retention_bucket",
                "relay_token_retention_bucket",
                "relay_normalized_relay_token_retention_facts",
                Effect::Pure,
                classify_token_retention,
            ),
            Chip::new(
                "decide_relay_token_retention_plan",
                "relay_normalized_relay_token_retention_facts",
                "relay_token_retention_plan",
                Effect::Pure,
                decide_token_retention,
            ),
        ],
    )
);

classify_value!(
    AndroidTraversalRelayColdPolicy,
    classify_daemon_directory,
    RelayValueRequest,
    |request| {
        let input = request.input;
        Ok(json!({
            "table": request.table,
            "hasDaemonHostId": !str_at(&input, "daemonHostId").trim().is_empty(),
            "daemonConnected": bool_at(&input, "daemonConnected"),
            "hasApps": int_at(&input, "appCount") > 0,
        }))
    },
);


relay_decide!(decide_daemon_directory, |facts| {
        let table = facts["table"].as_array().cloned().unwrap_or_default();
        let host = bool_at(&facts, "hasDaemonHostId");
        let connected = bool_at(&facts, "daemonConnected");
        let apps = bool_at(&facts, "hasApps");
        pick(
            &table,
            |row| {
                bool_at(row, "hasDaemonHostId") == host
                    && row_bool(row, "daemonConnected", connected)
                    && row_bool(row, "hasApps", apps)
            },
            |row| crate::chip_decide::out(row, &["mode", "includeEndpoints", "includeSessions", "includeApps"]),
        )
});

zterm_chips_typed!(
    pub android_relay_store_daemon_directory_chips,
    CompositeChip< AndroidTraversalRelayColdPolicy, RelayValueRequest, Value, >,
    StaticChain::bind_chips(
        "relay_store.daemon_directory_projection",
        "relay_daemon_directory_state",
        "relay_daemon_directory_projection",
        [
            Chip::new(
                "inspect_relay_daemon_directory_state",
                "relay_daemon_directory_state",
                "relay_normalized_relay_daemon_directory_facts",
                Effect::Pure,
                classify_daemon_directory,
            ),
            Chip::new(
                "decide_relay_daemon_directory_projection",
                "relay_normalized_relay_daemon_directory_facts",
                "relay_daemon_directory_projection",
                Effect::Pure,
                decide_daemon_directory,
            ),
        ],
    )
);

#[cfg(test)]
mod tests {
    use super::*;
    use pipeline_runtime::ontology::CompositeChip;

    fn eval<I, O>(chip: &impl CompositeChip<AndroidTraversalRelayColdPolicy, I, O>, input: I) -> O {
        chip.run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, input)
            .unwrap_or_else(|error| panic!("circuit failed: {error}"))
    }

    #[test]
    fn relay_server_circuits_route_tables() {
        let auth = eval(
            &android_relay_http_auth_gate_chips(),
            RelayValueRequest {
                table: vec![json!({"isOptionsPreflight": true, "action": "respond-options-204"})],
                input: json!({"method": "OPTIONS", "matchedAuthMode": null, "hasBodySchema": false}),
            },
        );
        assert_eq!(auth, json!("respond-options-204"));

        let range = eval(
            &android_relay_update_static_serve_chips(),
            RelayValueRequest {
                table: vec![json!({"fileExists": true, "hasApplicableRange": true, "rangeValid": true, "action": "serve-partial-206", "statusCode": 206})],
                input: json!({"method": "GET", "fileExists": true, "totalSize": 100, "rangeHeader": "bytes=10-19"}),
            },
        );
        assert_eq!(range["statusCode"], json!(206));
        assert_eq!(range["rangeStart"], json!(10));

        let signal = eval(
            &android_relay_client_signal_forward_chips(),
            RelayValueRequest {
                table: vec![json!({"isCloseSignal": true, "isHostSocketOpen": true, "action": "forward-and-close-peer", "forwardToHost": true, "closePeerAfterForward": true})],
                input: json!({"messageType": "rtc-close", "isHostSocketOpen": true}),
            },
        );
        assert_eq!(signal["action"], json!("forward-and-close-peer"));
    }

    #[test]
    fn relay_store_circuits_route_tables() {
        let challenge = eval(
            &android_relay_store_challenge_consume_chips(),
            RelayValueRequest {
                table: vec![json!({"challengeExists": true, "isExpired": true, "disposition": "reject-expired", "deleteStoredChallenge": true, "errorStatus": 410, "errorCode": "challenge_expired", "errorMessage": "machine challenge has expired"})],
                input: json!({"storedChallenge": {"challenge": "abc", "expiresAt": "2026-01-01T00:00:00.000Z"}, "providedChallengeValue": "abc", "nowMs": 1767225600001i64}),
            },
        );
        assert_eq!(challenge["disposition"], json!("reject-expired"));

        let retention = eval(
            &android_relay_store_token_retention_chips(),
            RelayValueRequest {
                table: vec![json!({"quotaPositive": true, "exceedsQuota": true, "action": "prune-oldest-to-quota"})],
                input: json!({"bucketLength": 5, "maxPerUser": 3}),
            },
        );
        assert_eq!(retention, json!({"action": "prune-oldest-to-quota", "retainCount": 3}));
    }
}
