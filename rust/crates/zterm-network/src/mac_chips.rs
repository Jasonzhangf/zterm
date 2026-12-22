// @chip:circuit-pure
//! Pure macOS operator decision circuits.
//!
//! Migrated from the eleven `mac/src/operators/*-chips.ts` / policy files.
//! Cold tables or policy objects flow through requests; production code uses
//! zero handwritten conditional branching.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::{cmp, logic, lut};
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, Copy, Default)]
pub struct MacColdPolicy;

pub const DEFAULT_MAC_COLD_POLICY: MacColdPolicy = MacColdPolicy;

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MacValueRequest {
    #[serde(default)]
    pub table: Value,
    #[serde(default)]
    pub input: Value,
}

fn jb(v: &Value, k: &str) -> bool { v.get(k).and_then(Value::as_bool).unwrap_or(false) }
fn ji(v: &Value, k: &str) -> i64 { v.get(k).and_then(Value::as_f64).unwrap_or(0.0).floor() as i64 }
fn jf(v: &Value, k: &str) -> f64 { v.get(k).and_then(Value::as_f64).unwrap_or(0.0) }
fn of(v: &Value, k: &str) -> Option<f64> { v.get(k).and_then(Value::as_f64) }
fn js(v: &Value, k: &str) -> String { v.get(k).and_then(Value::as_str).unwrap_or("").to_string() }
fn os(v: &Value, k: &str) -> Option<String> { v.get(k).and_then(Value::as_str).map(str::to_string) }
fn table_of(f: &Value) -> Vec<Value> { f.get("table").and_then(Value::as_array).cloned().unwrap_or_default() }
fn rules_of(v: &Value) -> Vec<Value> { v.get("rules").and_then(Value::as_array).cloned().unwrap_or_default() }
fn nonempty(s: &str) -> bool { !s.is_empty() }
fn js_round(v: f64) -> f64 { (v + 0.5).floor() }
fn js_num(v: f64) -> String {
    (v == 0.0).then_some("0".to_string()).unwrap_or_else(|| format!("{}", v))
}
fn pick_facts(table: &[Value], facts: &Value) -> Result<Value, String> {
    let entries: Vec<(String, Value)> = facts
        .as_object()
        .map(|m| m.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
        .unwrap_or_default();
    let pred = |row: &Value| {
        entries
            .iter()
            .all(|(k, v)| row.get(k).map_or(true, |rv| rv == v))
    };
    lut::lookup_unique(table, pred).cloned().map_err(|e| e.to_string())
}

// --- bridge envelope ---
fn classify_bridge_envelope(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let raw_type = i.get("type").and_then(Value::as_str).unwrap_or("").trim();
    let t = raw_type.trim();
    nonempty(t).then_some(()).ok_or_else(|| js(&r.table, "emptyTypeErrorCode"))?;
    Ok(json!({"table": r.table, "type": t, "rawPayload": i.get("payload").cloned().unwrap_or(Value::Null)}))
}
fn decide_bridge_envelope(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let raw = f.get("rawPayload").cloned().unwrap_or(Value::Null);
    let is_plain = raw.is_object();
    let allow = jb(&f["table"], "allowEmptyObjectFallback");
    (is_plain || allow).then_some(()).ok_or_else(|| "MAC_BRIDGE_PAYLOAD_OBJECT_REQUIRED".to_string())?;
    let payload = raw.is_object().then_some(raw).unwrap_or_else(|| json!({}));
    Ok(json!({"type": f["type"], "payload": payload}))
}

// --- settings menu ---
fn classify_file_hub_view(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let count = ji(&i, "storageDeviceCount");
    let bucket = (count == 0).then_some("zero").or_else(|| (count == 1).then_some("one")).unwrap_or("multi");
    Ok(json!({"table": r.table, "storageCountBucket": bucket, "hasRegisterableHosts": ji(&i, "registerableHostCount") > 0, "registerOpen": jb(&i, "registerOpen")}))
}
fn decide_file_hub_view(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({"storageCountBucket": f["storageCountBucket"], "hasRegisterableHosts": f["hasRegisterableHosts"], "registerOpen": f["registerOpen"]}))?;
    Ok(json!({"mode": row["mode"], "showRegisterToggle": row["showRegisterToggle"], "showRegisterForm": row["showRegisterForm"], "registerToggleLabel": row["registerToggleLabel"]}))
}
fn classify_profile_sync_view(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let uname = os(&i, "relayUsername").filter(|s| nonempty(s));
    let signed = uname.is_some();
    Ok(json!({"table": r.table, "signedIn": signed, "hasCloudLayouts": ji(&i, "cloudLayoutCount") > 0, "relayUsername": uname}))
}
fn decide_profile_sync_view(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({"signedIn": f["signedIn"], "hasCloudLayouts": f["hasCloudLayouts"]}))?;
    let uname = f.get("relayUsername").and_then(Value::as_str).filter(|s| nonempty(s));
    let subtitle = uname.map(|n| format!("已登录：{}", n)).unwrap_or_else(|| "未登录，登录后自动同步全部设备".to_string());
    Ok(json!({"signedIn": f["signedIn"], "accountSubtitle": subtitle, "accountButtonClass": row["accountButtonClass"], "accountButtonLabel": row["accountButtonLabel"], "cloudListState": row["listState"], "cloudEmptyMessage": row["emptyMessage"]}))
}

// --- quickbar ---
fn classify_shortcut_route(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let has_seq = os(&i, "sequence").map_or(false, |s| nonempty(&s));
    let has_mod = jb(&i, "ctrlKey") || jb(&i, "metaKey") || jb(&i, "altKey") || jb(&i, "shiftKey");
    Ok(json!({"table": r.table, "hasSequence": has_seq, "hasModifier": has_mod}))
}
fn decide_shortcut_route(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({"hasSequence": f["hasSequence"], "hasModifier": f["hasModifier"]}))?;
    Ok(json!({"shortcutKind": row["shortcutKind"], "rowBucket": row["rowBucket"], "dispatchKind": row["dispatchKind"], "repeatIntervalMs": row["repeatIntervalMs"]}))
}
fn decide_button_action_row(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let rows = r.table.as_array().cloned().unwrap_or_default();
    pick_facts(rows.as_slice(), &json!({"keysEnabled": jb(&i, "keysEnabled"), "longPressTriggered": jb(&i, "longPressTriggered"), "isRepeating": jb(&i, "isRepeating")}))
}
fn project_button_action(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let action = f.get("action").cloned().unwrap_or(Value::Null);
    let clear = action.as_str() == Some("consume-long-press");
    Ok(json!({"action": action, "clearsLongPressFlag": clear}))
}
fn classify_drag(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let threshold = jf(&r.table, "dragThresholdPx");
    let dx = jf(&i, "dx");
    let dy = jf(&i, "dy");
    let crossed = (dx * dx + dy * dy).sqrt() >= threshold;
    let phase = js(&i, "phase");
    let moved_after = (phase == "move").then(|| jb(&i, "alreadyMoved") || crossed).unwrap_or_else(|| jb(&i, "alreadyMoved"));
    let nx = js_round(jf(&i, "originX") + dx);
    let ny = js_round(jf(&i, "originY") + dy);
    Ok(json!({"rules": r.table["rules"], "phase": phase, "pointerMatches": jb(&i, "pointerMatches"), "movedAfterEval": moved_after, "nextOffset": {"x": nx, "y": ny}}))
}
fn decide_drag_outcome(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&rules_of(&f), &json!({"phase": f["phase"], "pointerMatches": f["pointerMatches"], "movedAfterEval": f["movedAfterEval"]}))?;
    let outcome = row.get("outcome").cloned().unwrap_or(Value::Null);
    let emits = outcome.as_str() == Some("update-offset") || outcome.as_str() == Some("commit-offset-and-suppress-click");
    Ok(json!({"outcome": outcome, "moved": f["movedAfterEval"], "nextOffset": emits.then(|| f["nextOffset"].clone()).unwrap_or(Value::Null)}))
}

// --- app shell ---
fn classify_ota_progress(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let pct = of(&i, "percent");
    let has_pct = pct.is_some();
    let recv = of(&i, "receivedBytes").unwrap_or(0.0);
    let has_bytes = recv > 0.0;
    let mb = has_bytes.then(|| format!("{:.1}", recv / 1_048_576.0)).unwrap_or_else(|| "0.0".to_string());
    Ok(json!({"table": r.table, "phase": i["phase"], "hasNumericPercent": has_pct, "hasPositiveBytes": has_bytes, "percentValue": pct, "receivedMegabytesText": mb}))
}
fn decide_ota_progress(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({"phase": f["phase"], "hasNumericPercent": f["hasNumericPercent"], "hasPositiveBytes": f["hasPositiveBytes"]}))?;
    let label = row["labelFormat"].as_str().unwrap_or("");
    let pv = f.get("percentValue").and_then(Value::as_f64);
    let label_text = (label == "downloading-percent").then(|| format!("下载中 {}%", pv.map(js_num).unwrap_or_else(|| "null".to_string())))
        .or_else(|| (label == "downloading-megabytes").then(|| format!("下载中 {}MB", js(&f, "receivedMegabytesText"))))
        .unwrap_or_else(|| js(&row, "staticLabel"));
    let percent = (row["fsmEventKind"].as_str() == Some("DOWNLOAD_PROGRESS")).then(|| f["percentValue"].clone()).unwrap_or(Value::Null);
    Ok(json!({"label": label_text, "fsmEventKind": row["fsmEventKind"], "percent": percent}))
}
fn classify_ota_check(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let status = js(&i, "status");
    Ok(json!({"table": r.table, "isUpdateAvailableWithPackage": status == "update-available" && jb(&i, "hasLatestPackage"), "manual": jb(&i, "manual"), "isErrorStatus": status == "error"}))
}
fn decide_ota_check(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({"isUpdateAvailableWithPackage": f["isUpdateAvailableWithPackage"], "manual": f["manual"], "isErrorStatus": f["isErrorStatus"]}))?;
    Ok(row["action"].clone())
}
fn classify_restore(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    Ok(json!({"table": r.table, "hasRestorableItems": ji(&i, "restorableCount") > 0, "shouldPrompt": jb(&i, "shouldPrompt"), "isManualRestoreMode": os(&i, "startupRestoreMode").as_deref() == Some("manual")}))
}
fn decide_restore(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({"hasRestorableItems": f["hasRestorableItems"], "shouldPrompt": f["shouldPrompt"], "isManualRestoreMode": f["isManualRestoreMode"]}))?;
    Ok(row["disposition"].clone())
}
fn classify_draft_save(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let host = js(&i, "bridgeHost").trim().to_string();
    let sess = js(&i, "sessionName").trim().to_string();
    let editing = os(&i, "editingHostId").map(|s| nonempty(s.trim())).unwrap_or(false);
    Ok(json!({"table": r.table, "hasRequiredEndpointAndSession": nonempty(&host) && nonempty(&sess), "isEditingExistingHost": editing, "connectAfterSave": jb(&i, "connectAfterSave")}))
}
fn decide_draft_save(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({"hasRequiredEndpointAndSession": f["hasRequiredEndpointAndSession"], "isEditingExistingHost": f["isEditingExistingHost"], "connectAfterSave": f["connectAfterSave"]}))?;
    Ok(row["action"].clone())
}
fn classify_tab_runtime_ensure(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let kind = js(&i, "tabKind");
    let cat = ["local-tmux", "remote-stream", "connection"].iter().find(|k| **k == kind).copied().unwrap_or("other");
    let payload = (cat == "local-tmux").then(|| jb(&i, "hasLocalTmuxSession")).unwrap_or_else(|| jb(&i, "hasRemoteTarget"));
    let should_connect = (!jb(&i, "activeTabPaused") && jb(&i, "isActiveTarget")) || jb(&i, "isVisibleStream");
    Ok(json!({"table": r.table, "hasRuntimeKey": jb(&i, "hasRuntimeKey"), "tabKindCategory": cat, "hasTargetPayload": payload, "shouldConnect": should_connect}))
}
fn decide_tab_runtime_ensure(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({"hasRuntimeKey": f["hasRuntimeKey"], "tabKindCategory": f["tabKindCategory"], "hasTargetPayload": f["hasTargetPayload"]}))?;
    Ok(json!({"action": row["action"], "connectionPlane": row["connectionPlane"], "shouldConnect": f["shouldConnect"]}))
}
fn classify_shared_workspace(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    Ok(json!({"table": r.table, "hasStorage": jb(&i, "hasStorage"), "isSaveAction": js(&i, "action") == "save", "hasSavedProfile": jb(&i, "hasSavedProfile")}))
}
fn decide_shared_workspace(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({"hasStorage": f["hasStorage"], "isSaveAction": f["isSaveAction"], "hasSavedProfile": f["hasSavedProfile"]}))?;
    Ok(json!({"routeAction": row["routeAction"], "statusMessage": row["statusMessage"]}))
}

// --- remote window client ---
fn second_octet_in(ip: &str, first: &str, lo: u32, hi: u32) -> bool {
    let mut it = ip.split('.');
    let a = it.next().unwrap_or("");
    let b = it.next().and_then(|s| s.parse::<u32>().ok());
    let has_third = it.next().is_some();
    a == first && has_third && b.map_or(false, |n| (lo..=hi).contains(&n))
}
fn is_tailscale_ipv4(ip: &str) -> bool { second_octet_in(ip, "100", 64, 127) }
fn is_private_172(ip: &str) -> bool { second_octet_in(ip, "172", 16, 31) }

fn classify_ice_candidate(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let raw = js(&i, "candidateStr");
    let trimmed = raw.trim();
    let req_policy = js(&i, "routePolicy");
    let known = ["auto", "webrtc-udp-ipv4", "webrtc-udp-ipv6", "direct-only", "relay-only"];
    let policy = known.iter().find(|p| **p == req_policy).copied().unwrap_or("auto");
    let empty = !nonempty(trimmed);
    let parts: Vec<&str> = trimmed.split_whitespace().collect();
    let proto = parts.get(2).copied().unwrap_or("").to_lowercase();
    let ip = parts.get(4).copied().unwrap_or("");
    let is_ipv6 = ip.contains(':');
    let is_relay = trimmed.contains(" typ relay");
    let is_ts = is_tailscale_ipv4(ip);
    let plain_v4 = !empty && proto == "udp" && !is_ipv6 && !is_relay && !is_ts;
    let direct_v6 = !empty && proto == "udp" && is_ipv6 && !is_relay;
    let direct_v4 = !empty && !is_relay && !is_ipv6;
    let relay = !empty && is_relay;
    let v6 = !empty && is_ipv6;
    Ok(json!({"table": r.table, "isEmpty": empty, "routePolicy": policy, "isPlainUdpIpv4NonTailscale": plain_v4, "isDirectUdpIpv6": direct_v6, "isDirectIpv4": direct_v4, "isRelay": relay, "isIpv6": v6}))
}
fn decide_ice_candidate(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({
        "isEmpty": f["isEmpty"], "routePolicy": f["routePolicy"],
        "isPlainUdpIpv4NonTailscale": f["isPlainUdpIpv4NonTailscale"],
        "isDirectUdpIpv6": f["isDirectUdpIpv6"], "isDirectIpv4": f["isDirectIpv4"],
        "isRelay": f["isRelay"], "isIpv6": f["isIpv6"]
    }))?;
    Ok(row["allowed"].clone())
}
fn classify_ice_path(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let ctype = os(&i, "candidateType");
    let rtype = os(&i, "remoteCandidateType");
    let relay = ctype.as_deref() == Some("relay") || rtype.as_deref() == Some("relay");
    let ip = os(&i, "remoteIp").filter(|s| nonempty(s))
        .or_else(|| os(&i, "localIp").filter(|s| nonempty(s)))
        .unwrap_or_default().trim().to_lowercase();
    let has_ip = nonempty(&ip);
    let class = (!has_ip).then_some("public-ipv4")
        .or_else(|| (ip.starts_with("fd7a:115c:a1e0:") || ip.starts_with("fd7a:")).then_some("tailscale-ipv6"))
        .or_else(|| is_tailscale_ipv4(&ip).then_some("tailscale-ipv4"))
        .or_else(|| (ip.starts_with("192.168.") || ip.starts_with("10.") || is_private_172(&ip)).then_some("private-lan"))
        .or_else(|| ip.contains(':').then_some("generic-ipv6"))
        .unwrap_or("public-ipv4");
    let fallback = ctype.filter(|s| nonempty(s));
    Ok(json!({"table": r.table, "isRelayCandidate": relay, "hasIpAddress": has_ip, "ipClass": class, "fallbackCandidateType": fallback}))
}
fn decide_ice_path(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({"isRelayCandidate": f["isRelayCandidate"], "hasIpAddress": f["hasIpAddress"], "ipClass": f["ipClass"]}))?;
    let use_fb = jb(&row, "useFallbackCandidateType");
    Ok(use_fb.then(|| f["fallbackCandidateType"].clone()).unwrap_or_else(|| row["staticLabel"].clone()))
}
fn classify_transport_recovery(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let next = os(&i, "nextStatus");
    let status = (next.as_deref() == Some("connected")).then_some("connected")
        .or_else(|| (next.as_deref() == Some("error")).then_some("error")).unwrap_or("other");
    let peer_state = os(&i, "peerConnectionState");
    let ice_state = os(&i, "peerIceConnectionState");
    let dead_states = ["failed", "closed"];
    let peer_dead = !jb(&i, "hasPeerConnection")
        || peer_state.as_deref().map_or(false, |s| dead_states.contains(&s))
        || ice_state.as_deref().map_or(false, |s| dead_states.contains(&s));
    let phase = js(&i, "phase");
    let has_active = jb(&i, "hasActiveTarget");
    let reload = phase == "loading-targets" || (phase == "error" && !has_active);
    let dead_restart = has_active && ["error", "connecting", "streaming"].contains(&phase.as_str()) && peer_dead;
    let surface = !jb(&i, "hasPeerConnection") && phase != "streaming";
    let route_state = js(&i, "routeState");
    let reset_eligible = ["IDLE", "FAILED_EXHAUSTED", "FALLBACK_RELAY"].contains(&route_state.as_str());
    Ok(json!({"table": r.table, "statusClass": status, "userStopped": jb(&i, "userStopped"), "needsTargetCatalogReload": reload, "needsDeadStreamRestart": dead_restart, "canSurfaceTransportError": surface, "routeMemoryResetEligible": reset_eligible}))
}
fn decide_transport_recovery(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({"statusClass": f["statusClass"], "userStopped": f["userStopped"], "needsTargetCatalogReload": f["needsTargetCatalogReload"], "needsDeadStreamRestart": f["needsDeadStreamRestart"], "canSurfaceTransportError": f["canSurfaceTransportError"]}))?;
    Ok(json!({"action": row["action"], "resetRouteMemory": jb(&row, "allowRouteMemoryReset") && jb(&f, "routeMemoryResetEligible")}))
}
fn classify_stream_start_mode(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let live = !jb(&i, "takeover") && js(&i, "phase") == "streaming" && jb(&i, "hasStreamId") && jb(&i, "hasPeerConnection");
    let local = live && !jb(&i, "targetIsDesktopDisplay") && ji(&i, "effectiveSelectedCount") <= 1 && jb(&i, "targetInTiledSlots");
    let hot = live && !jb(&i, "isAppStream") && !jb(&i, "wantFullscreenApp")
        && ji(&i, "snapshotSelectedCount") == 0 && jb(&i, "hasPrevTarget") && jb(&i, "targetChangedFromPrev")
        && jb(&i, "targetIsDesktopDisplay") && !jb(&i, "targetWindowIsDisplayPrefix") && !jb(&i, "prevWindowIsDisplayPrefix");
    Ok(json!({"table": r.table, "opPermitted": jb(&i, "opPermitted"), "canLocalAtlasCropSwitch": local, "canHotSwitchDesktop": hot}))
}
fn decide_stream_start_mode(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({"opPermitted": f["opPermitted"], "canLocalAtlasCropSwitch": f["canLocalAtlasCropSwitch"], "canHotSwitchDesktop": f["canHotSwitchDesktop"]}))?;
    Ok(row["mode"].clone())
}
fn classify_silent_recovery(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let conn = os(&i, "connStatus");
    let control_disc = conn.as_deref().map_or(false, |s| nonempty(s) && s != "connected");
    let connecting = conn.as_deref() == Some("connecting");
    let route_next = os(&i, "routeNextState");
    let can_restart = jb(&i, "hasActiveTarget") && route_next.as_deref().map_or(false, |s| nonempty(s) && s != "FAILED_EXHAUSTED" && jb(&i, "routeRestartStream"));
    let reconnect = (jb(&i, "forceTransportReconnect") || jb(&i, "routeReconnectControl")) && jb(&i, "hasReconnectFn");
    Ok(json!({"rules": r.table["rules"], "minTransportReconnectDelayMs": r.table["minTransportReconnectDelayMs"], "userStopped": jb(&i, "userStopped"), "controlDisconnected": control_disc, "connIsConnecting": connecting, "canRestartRoute": can_restart, "shouldReconnectTransport": reconnect, "rawRetryDelayMs": jf(&i, "routeRetryDelayMs"), "hasReconnectFn": jb(&i, "hasReconnectFn")}))
}
fn decide_silent_recovery(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&rules_of(&f), &json!({"userStopped": f["userStopped"], "controlDisconnected": f["controlDisconnected"], "canRestartRoute": f["canRestartRoute"], "shouldReconnectTransport": f["shouldReconnectTransport"]}))?;
    let action = js(&row, "action");
    let raw = jf(&f, "rawRetryDelayMs");
    let min_delay = jf(&f, "minTransportReconnectDelayMs");
    let delay = (action == "reconnect-transport-and-retry").then(|| min_delay.max(raw)).unwrap_or(raw);
    let trigger = action == "reconnect-transport-and-retry" || (action == "await-control-reconnect" && !jb(&f, "connIsConnecting") && jb(&f, "hasReconnectFn"));
    Ok(json!({"action": action, "retryDelayMs": delay, "triggerTransportReconnect": trigger}))
}
fn classify_targets_catalog(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    Ok(json!({"table": r.table, "isEmptyCatalog": ji(&i, "targetCount") == 0, "hasLiveStream": jb(&i, "hasStreamId"), "explicitlyStopped": js(&i, "phase") == "stopped", "hasResolvedTarget": jb(&i, "hasResolvedTarget")}))
}
fn decide_targets_catalog(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({"isEmptyCatalog": f["isEmptyCatalog"], "hasLiveStream": f["hasLiveStream"], "explicitlyStopped": f["explicitlyStopped"], "hasResolvedTarget": f["hasResolvedTarget"]}))?;
    Ok(row["disposition"].clone())
}
fn classify_stop_settlement(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let status = js(&i, "status");
    let terminal = ["stopping", "cleanup-pending", "released", "absent", "stopped"].contains(&status.as_str());
    Ok(json!({"table": r.table, "isTerminalStopStatus": terminal, "localStopPending": jb(&i, "localStopPending"), "canSilentRecover": jb(&i, "hasActiveTarget") && !jb(&i, "disposed")}))
}
fn decide_stop_settlement(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({"isTerminalStopStatus": f["isTerminalStopStatus"], "localStopPending": f["localStopPending"], "canSilentRecover": f["canSilentRecover"]}))?;
    Ok(json!({"action": row["action"], "isTerminalStopStatus": f["isTerminalStopStatus"]}))
}

// --- remote window stage ---
fn non_null(v: &Value, k: &str) -> bool { v.get(k).map_or(false, |x| !x.is_null()) }
fn crop_style(c: &Value) -> Value {
    let nx = jf(c, "nx"); let ny = jf(c, "ny"); let nw = jf(c, "nw"); let nh = jf(c, "nh");
    json!({
        "position": "absolute",
        "left": format!("{}%", js_num((-nx / nw) * 100.0)),
        "top": format!("{}%", js_num((-ny / nh) * 100.0)),
        "width": format!("{}%", js_num(100.0 / nw)),
        "height": format!("{}%", js_num(100.0 / nh)),
    })
}
fn decide_stage_viewport_mode(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let needs_picker = jb(&i, "hasSourcePersistKey") && !jb(&i, "hasSlotCropProp");
    let facts = json!({"needsInPanelPicker": needs_picker, "isLayoutPreview": jb(&i, "isLayoutPreview"), "hasViewerCrop": non_null(&i, "viewerCropRect"), "isActual1to1": jb(&i, "isActual1to1")});
    let row = pick_facts(&rules_of(&r.table), &facts)?;
    Ok(json!({"policy": r.table, "input": i, "mode": row["mode"]}))
}
fn compute_stage_viewport_metrics(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let cold = &f["policy"];
    let i = &f["input"];
    let mode = js(&f, "mode");
    let dpr = of(i, "dpr").filter(|x| *x > 0.0).unwrap_or_else(|| jf(cold, "defaultDpr"));
    let pick_pos = |k: &str, d: &str| { let v = jf(i, k); (v != 0.0).then_some(v).unwrap_or_else(|| jf(cold, d)) };
    let preview_w = pick_pos("previewOrigWidth", "defaultPreviewWidth");
    let preview_h = pick_pos("previewOrigHeight", "defaultPreviewHeight");
    let vp_pad = jf(cold, "previewPaddingPx");
    let min_surface = jf(cold, "minSurfaceForPaddingPx");
    let avail_w = (jf(i, "surfaceWidth") > min_surface).then(|| jf(i, "surfaceWidth") - vp_pad).unwrap_or(preview_w);
    let avail_h = (jf(i, "surfaceHeight") > min_surface).then(|| jf(i, "surfaceHeight") - vp_pad).unwrap_or(preview_h);
    let raw_scale = (avail_w / preview_w).min(avail_h / preview_h);
    let layout_scale = (js(i, "appScaleMode") == "actual").then(|| 1.0_f64.min(raw_scale)).unwrap_or(raw_scale);
    let layout_w = jf(cold, "minPreviewWidthPx").max(js_round(preview_w * layout_scale));
    let layout_h = jf(cold, "minPreviewHeightPx").max(js_round(preview_h * layout_scale));
    let crop = i.get("viewerCropRect").filter(|c| !c.is_null());
    let has_crop = crop.is_some();
    let cropped_branch = (mode == "cropped-aspect-box" && has_crop).then(|| {
        let c = crop.unwrap();
        let nw = jf(c, "nw"); let nh = jf(c, "nh");
        let vw = jf(i, "videoWidth"); let vh = jf(i, "videoHeight");
        let active_w = jf(i, "activeSlotOrigWidth"); let active_h = jf(i, "activeSlotOrigHeight");
        let rw = (vw > 0.0).then(|| js_round((vw * nw) / dpr)).unwrap_or(0.0);
        let rh = (vh > 0.0).then(|| js_round((vh * nh) / dpr)).unwrap_or(0.0);
        let orig_w = (rw != 0.0).then_some(rw).or_else(|| (active_w != 0.0).then_some(active_w)).unwrap_or_else(|| jf(cold, "defaultCropWidth"));
        let orig_h = (rh != 0.0).then_some(rh).or_else(|| (active_h != 0.0).then_some(active_h)).unwrap_or_else(|| jf(cold, "defaultCropHeight"));
        let sw = jf(i, "surfaceWidth"); let sh = jf(i, "surfaceHeight");
        let raw_crop = ((sw > 0.0).then_some(sw).unwrap_or(orig_w) / orig_w).min((sh > 0.0).then_some(sh).unwrap_or(orig_h) / orig_h);
        let s = jb(i, "isActual1to1").then(|| 1.0_f64.min(raw_crop)).unwrap_or(raw_crop);
        (1.0_f64.max(js_round(orig_w * s)), 1.0_f64.max(js_round(orig_h * s)), s)
    });
    let is_layout = mode == "layout-preview";
    let box_w = is_layout.then_some(layout_w).or_else(|| cropped_branch.map(|b| b.0)).unwrap_or(preview_w);
    let box_h = is_layout.then_some(layout_h).or_else(|| cropped_branch.map(|b| b.1)).unwrap_or(preview_h);
    let scale = is_layout.then_some(layout_scale).or_else(|| cropped_branch.map(|b| b.2)).unwrap_or(1.0);
    let cropped_style = crop.map(|c| {
        let mut st = crop_style(c);
        st["objectFit"] = json!("fill");
        st
    }).unwrap_or_else(|| json!({"objectFit": "fill"}));
    let vw = jf(i, "videoWidth"); let vh = jf(i, "videoHeight");
    let aw = jf(i, "activeWindowWidth"); let ah = jf(i, "activeWindowHeight");
    let logical_w = (vw > 0.0).then(|| js_round(vw / dpr)).or_else(|| (aw > 0.0).then(|| js_round(aw))).filter(|w| *w != 0.0);
    let logical_h = (vh > 0.0).then(|| js_round(vh / dpr)).or_else(|| (ah > 0.0).then(|| js_round(ah))).filter(|h| *h != 0.0);
    let uncropped = jb(i, "isActual1to1").then(|| json!({
        "width": logical_w.map(|w| format!("{}px", js_num(w))).unwrap_or_else(|| "auto".to_string()),
        "height": logical_h.map(|h| format!("{}px", js_num(h))).unwrap_or_else(|| "auto".to_string()),
        "maxWidth": "100%", "maxHeight": "100%", "objectFit": "contain", "objectPosition": "center center",
    })).unwrap_or_else(|| json!({
        "width": "100%", "height": "100%",
        "objectFit": (js(i, "displayMode") == "fill").then_some("cover").unwrap_or("contain"),
        "objectPosition": "center center",
    }));
    let mask = i.get("fallbackMaskCropRect").filter(|c| !c.is_null()).map(|c| {
        let mut st = crop_style(c);
        st["pointerEvents"] = json!("none");
        st["zIndex"] = json!(2);
        st
    }).unwrap_or_else(|| json!({"position": "absolute", "inset": 0, "pointerEvents": "none", "zIndex": 2}));
    let fit = has_crop.then_some("fill")
        .or_else(|| (!jb(i, "isActual1to1") && js(i, "displayMode") == "fill").then_some("cover"))
        .unwrap_or("contain");
    Ok(json!({
        "mode": mode, "previewOrigW": preview_w, "previewOrigH": preview_h,
        "boxW": box_w, "boxH": box_h, "scale": scale,
        "croppedVideoStyle": cropped_style, "uncroppedVideoStyle": uncropped,
        "maskOverlayStyle": mask, "screenshotFit": fit,
    }))
}
fn classify_intercepted_key(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let lower = js(&i, "key").to_lowercase();
    let phase = js(&i, "phase");
    let cmd_v = jb(&i, "metaKey") && !jb(&i, "ctrlKey") && !jb(&i, "altKey") && !jb(&i, "shiftKey")
        && (js(&i, "code") == "KeyV" || lower == "v");
    let can_paste = jb(&i, "autoSyncClipboard") && jb(&i, "hasTransport") && jb(&i, "hasClipboardText") && jb(&i, "clipboardDiffersFromLastSig");
    let copy_cut = phase == "up" && jb(&i, "metaKey") && (lower == "c" || lower == "x");
    Ok(json!({"table": r.table, "isCmdV": cmd_v, "phase": phase, "canPasteChangedClipboard": can_paste, "suppressedCmdVUp": jb(&i, "suppressedCmdVUp"), "isCmdCopyOrCutUp": copy_cut}))
}
fn decide_intercepted_key(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({"isCmdV": f["isCmdV"], "phase": f["phase"], "canPasteChangedClipboard": f["canPasteChangedClipboard"], "suppressedCmdVUp": f["suppressedCmdVUp"], "isCmdCopyOrCutUp": f["isCmdCopyOrCutUp"]}))?;
    Ok(row["action"].clone())
}
fn resolve_menu_anchor_mode(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let has_rail = non_null(&i, "railAnchorRect");
    let row = pick_facts(&rules_of(&r.table), &json!({"hasRailAnchor": has_rail}))?;
    Ok(json!({"policy": r.table, "input": i, "mode": row["positionMode"]}))
}
fn compute_clamped_menu_styles(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let cold = &f["policy"];
    let i = &f["input"];
    let mode = js(&f, "mode");
    let vw0 = jf(i, "viewportWidth"); let vh0 = jf(i, "viewportHeight");
    let vw = (vw0 > 0.0).then_some(vw0).unwrap_or(1200.0);
    let vh = (vh0 > 0.0).then_some(vh0).unwrap_or(800.0);
    let rail = i.get("railAnchorRect").filter(|x| !x.is_null());
    let fixed = mode == "fixed-rail" && rail.is_some();
    let edge = jf(cold, "edgeMarginPx");
    let rail_right_min = jf(cold, "railRightMinPx");
    let rail_gap = jf(cold, "railGapPx");
    let rail_left = rail.map(|r| jf(r, "left")).unwrap_or(0.0);
    let rail_top = rail.map(|r| jf(r, "top")).unwrap_or(0.0);
    let rail_bottom = rail.map(|r| jf(r, "bottom")).unwrap_or(0.0);
    let right = rail_right_min.max(vw - rail_left + rail_gap);
    let net_fixed = json!({"position": "fixed", "right": right, "top": 12.0_f64.max(rail_top.min(vh - jf(cold, "netStatsReserveHeightPx"))), "zIndex": 1380});
    let net_default = json!({"position": "absolute", "top": "100%", "right": 120, "marginTop": 6, "zIndex": 1360});
    let cc_fixed = json!({"position": "fixed", "right": right, "top": 12.0_f64.max((rail_top - jf(cold, "controlCenterTopOffsetPx")).min(vh - jf(cold, "controlCenterReserveHeightPx"))), "zIndex": 1380});
    let cc_default = json!({"position": "absolute", "top": "100%", "right": 12, "marginTop": 6, "zIndex": 1350});
    let tp = i.get("targetMenuPosition").filter(|x| !x.is_null());
    let tp_num = |k: &str| tp.and_then(|t| t.get(k)).and_then(Value::as_f64);
    let left_fallback = rail.map(|_| edge.max(rail_left.min(vw - (jf(cold, "targetMaxWidthPx") + edge)))).unwrap_or(edge);
    let top_fallback = rail.map(|_| edge.max((rail_bottom + rail_gap).min(vh - 428.0))).unwrap_or(56.0);
    let width_num = tp_num("width");
    let max_width = width_num.map(|w| json!(w)).unwrap_or_else(|| json!(format!("calc(100vw - {}px)", js_num(edge * 2.0))));
    let max_height = tp_num("maxHeight").map(|h| json!(h)).unwrap_or_else(|| json!(format!("{}vh", js_round(jf(cold, "targetMaxViewportHeightRatio") * 100.0))));
    let apps = json!({
        "position": "fixed",
        "left": tp_num("left").unwrap_or(left_fallback),
        "top": tp_num("top").unwrap_or(top_fallback),
        "width": width_num.unwrap_or_else(|| jf(cold, "targetMaxWidthPx")),
        "maxWidth": max_width, "maxHeight": max_height,
    });
    Ok(json!({
        "netStatsStyle": fixed.then_some(net_fixed).unwrap_or(net_default),
        "controlCenterStyle": fixed.then_some(cc_fixed).unwrap_or(cc_default),
        "appsMenuPositionStyle": apps,
    }))
}
fn classify_slot_crop(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let raw = ["propCrop", "liveCrop", "targetCrop"].iter().find_map(|k| i.get(*k).filter(|x| !x.is_null()).cloned());
    let thr = jf(&r.table, "fullFrameThreshold");
    let is_full = raw.as_ref().map_or(false, |c| jf(c, "nw") >= thr && jf(c, "nh") >= thr);
    Ok(json!({"rules": r.table["rules"], "raw": raw, "isFullFrame": is_full, "hasPropCrop": non_null(&i, "propCrop"), "hasLiveCrop": non_null(&i, "liveCrop"), "hasTargetCrop": non_null(&i, "targetCrop")}))
}
fn decide_slot_crop(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&rules_of(&f), &json!({"hasPropCrop": f["hasPropCrop"], "hasLiveCrop": f["hasLiveCrop"], "hasTargetCrop": f["hasTargetCrop"], "isFullFrame": f["isFullFrame"]}))?;
    Ok(json!({"activeCrop": (js(&row, "source") != "none").then(|| f["raw"].clone()).unwrap_or(Value::Null), "source": row["source"]}))
}

// --- ui hierarchy ---
fn clip_text(raw: &str, max_chars: usize) -> String {
    let t = raw.trim();
    (t.chars().count() <= max_chars).then(|| t.to_string())
        .unwrap_or_else(|| format!("{}…", t.chars().take(4.max(max_chars.saturating_sub(1))).collect::<String>()))
}
fn strip_title_prefix(raw: &str, server: &str) -> String {
    raw.strip_prefix(server).and_then(|rest| rest.trim_start().strip_prefix('·').map(|r| r.trim_start().to_string()))
        .unwrap_or_else(|| raw.to_string())
}
fn classify_pane_micro_header(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let cold = &r.table;
    let kind = os(&i, "kind").unwrap_or_else(|| "empty".to_string());
    let raw_status = js(&i, "connectionStatus").to_lowercase();
    let conn = ["connected", "ready"].contains(&raw_status.as_str()).then_some("connected")
        .or_else(|| ["connecting", "reconnecting"].contains(&raw_status.as_str()).then_some("connecting"))
        .or_else(|| ["error", "failed"].contains(&raw_status.as_str()).then_some("error"))
        .unwrap_or("idle");
    let raw_host = js(&i, "hostName").trim().to_string();
    let raw_target = js(&i, "sessionOrTargetLabel").trim().to_string();
    let raw_title = js(&i, "fallbackTitle").trim().to_string();
    let pane_idx = ji(&i, "paneIndex");
    let split = raw_title.contains(" · ").then(|| {
        let mut it = raw_title.splitn(2, " · ");
        (it.next().unwrap_or("").trim().to_string(), it.next().unwrap_or("").trim().to_string())
    });
    let mut server = raw_host.clone();
    let mut target = raw_target.clone();
    let need_split_server = nonempty(&server) == false;
    let apply_split = need_split_server && split.is_some();
    let (s2, t2) = split.clone().unwrap_or_else(|| (String::new(), String::new()));
    server = apply_split.then(|| s2.clone()).unwrap_or(server);
    target = (nonempty(&target) == false && apply_split).then(|| t2.clone()).unwrap_or(target);
    let kind_default_server = [("local-tmux", "本机"), ("web", "Web")].iter().find(|(k, _)| *k == kind).map(|(_, v)| v.to_string())
        .or_else(|| (kind == "empty").then(|| format!("P{}", pane_idx)))
        .unwrap_or_else(|| nonempty(&raw_title).then(|| raw_title.clone()).unwrap_or_else(|| format!("P{}", pane_idx)));
    let server_final = nonempty(&server).then(|| server.clone()).unwrap_or(kind_default_server);
    let kind_default_target = [("remote-stream", "桌面/窗口"), ("connection", "main"), ("local-tmux", "tmux"), ("web", "浏览器")]
        .iter().find(|(k, _)| *k == kind).map(|(_, v)| v.to_string()).unwrap_or_else(|| "选择服务器或应用".to_string());
    let target_from_title = strip_title_prefix(&raw_title, &server_final);
    let target_final = nonempty(&target).then(|| target.clone())
        .or_else(|| (nonempty(&raw_title) && raw_title != server_final).then(|| target_from_title.clone()))
        .unwrap_or(kind_default_target);
    let max_seg = ji(cold, "maxSegmentChars").max(0) as usize;
    Ok(json!({
        "rules": cold["rules"],
        "kind": kind, "isPaused": jb(&i, "isPaused"), "connClass": conn,
        "hasMultipleTabs": ji(&i, "tabCount") > 1,
        "extraTabCount": (ji(&i, "tabCount") - 1).max(0),
        "serverLabel": clip_text(&server_final, max_seg),
        "targetLabel": clip_text(&target_final, max_seg),
    }))
}
fn decide_pane_micro_header(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&rules_of(&f), &json!({"kind": f["kind"], "isPaused": f["isPaused"], "connClass": f["connClass"], "hasMultipleTabs": f["hasMultipleTabs"]}))?;
    Ok(json!({
        "statusTone": row["statusTone"], "modeBadge": row["modeBadge"],
        "serverLabel": f["serverLabel"], "targetLabel": f["targetLabel"],
        "extraTabCount": f["extraTabCount"],
        "collapseInnerTabStrip": row["collapseInnerTabStrip"],
        "canOpenDualSwitcher": row["canOpenDualSwitcher"],
    }))
}
fn classify_dual_switcher(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let can = jb(&i, "sameServerAsActivePane") && jb(&i, "activePaneIsRemoteStream") && jb(&i, "hasLiveTargetMenuController");
    Ok(json!({"table": r.table, "placement": i["placement"], "itemKind": i["itemKind"], "canUseLiveStreamMenu": can, "mergeAppIntoGroup": jb(&i, "mergeAppIntoGroup")}))
}
fn decide_dual_switcher(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({"placement": f["placement"], "itemKind": f["itemKind"], "canUseLiveStreamMenu": f["canUseLiveStreamMenu"], "mergeAppIntoGroup": f["mergeAppIntoGroup"]}))?;
    Ok(row["action"].clone())
}
fn resolve_active_stage_corner(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let current = i.get("currentOpenCorner").cloned().unwrap_or(Value::Null);
    let clicked = i.get("clickedCorner").cloned().unwrap_or(Value::Null);
    let next = clicked.is_null().then(|| current.clone())
        .or_else(|| (current == clicked).then(|| Value::Null))
        .unwrap_or(clicked);
    let cw = jf(&i, "containerWidth"); let ch = jf(&i, "containerHeight");
    Ok(json!({"policy": r.table, "activeCorner": next, "containerWidth": (cw > 0.0).then_some(cw).unwrap_or(960.0), "containerHeight": (ch > 0.0).then_some(ch).unwrap_or(640.0)}))
}
fn compute_inward_corner_popover(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let cold = &f["policy"];
    let active = f.get("activeCorner").filter(|x| !x.is_null());
    let closed = json!({"nextOpenCorner": null, "dismissOuterPanels": true, "popoverStyle": null});
    let opened = active.map(|a| {
        let spec = pick_facts(&cold["specs"].as_array().cloned().unwrap_or_default(), &json!({"cornerId": a}));
        let spec = spec.unwrap_or(Value::Null);
        let cw = jf(&f, "containerWidth"); let ch = jf(&f, "containerHeight");
        let inset = jf(cold, "edgeInsetPx");
        let cap = jf(cold, "capsuleHeightPx");
        let gap = jf(cold, "menuGapPx");
        let avail_w = jf(cold, "minMenuWidthPx").max(cw - inset * 2.0);
        let avail_h = jf(cold, "minMenuHeightPx").max(ch - (inset * 2.0 + cap + gap));
        let width = jf(&spec, "preferredWidthPx").min(avail_w);
        let max_height = jf(&spec, "preferredMaxHeightPx").min(avail_h);
        let vertical = (js(&spec, "verticalEdge") == "top").then(|| json!({"top": cap + gap})).unwrap_or_else(|| json!({"bottom": cap + gap}));
        let horizontal = (js(&spec, "horizontalEdge") == "left").then(|| json!({"left": 0})).unwrap_or_else(|| json!({"right": 0}));
        let mut st = serde_json::Map::new();
        st.insert("position".into(), json!("absolute"));
        vertical.as_object().iter().flat_map(|m| m.iter()).for_each(|(k, v)| { st.insert(k.clone(), v.clone()); });
        horizontal.as_object().iter().flat_map(|m| m.iter()).for_each(|(k, v)| { st.insert(k.clone(), v.clone()); });
        st.insert("width".into(), json!(width));
        st.insert("maxWidth".into(), json!(avail_w));
        st.insert("maxHeight".into(), json!(max_height));
        st.insert("overflowY".into(), json!("auto"));
        st.insert("overflowX".into(), json!("hidden"));
        st.insert("boxSizing".into(), json!("border-box"));
        st.insert("zIndex".into(), json!(48));
        json!({"nextOpenCorner": a, "dismissOuterPanels": true, "popoverStyle": Value::Object(st)})
    });
    Ok(opened.unwrap_or(closed))
}
fn normalize_input_corner_tab(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    Ok(json!({"table": r.table, "requestedTab": i["requestedTab"], "hasTransport": jb(&i, "hasTransport")}))
}
fn decide_input_corner_tab(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({"requestedTab": f["requestedTab"], "hasTransport": f["hasTransport"]}))?;
    Ok(json!({"activeTab": row["activeTab"], "allowRemotePasteAndUpload": row["allowRemotePasteAndUpload"]}))
}

// --- workbench model ---
fn classify_workbench_tab_close(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    Ok(json!({"table": r.table, "paneFound": jb(&i, "paneFound"), "isOnlyTabInPane": ji(&i, "paneTabCount") == 1, "isOnlyPaneInWorkspace": ji(&i, "workspacePaneCount") == 1, "hasPaneTreeRoot": jb(&i, "hasPaneTreeRoot"), "closingActiveTab": jb(&i, "closingActiveTab")}))
}
fn decide_workbench_tab_close(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({"paneFound": f["paneFound"], "isOnlyTabInPane": f["isOnlyTabInPane"], "isOnlyPaneInWorkspace": f["isOnlyPaneInWorkspace"], "hasPaneTreeRoot": f["hasPaneTreeRoot"], "closingActiveTab": f["closingActiveTab"]}))?;
    Ok(row["action"].clone())
}
fn classify_workbench_conn_open(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    Ok(json!({"table": r.table, "forceAppend": jb(&i, "forceAppend"), "hasExistingMatchingConnectionTab": jb(&i, "hasExistingMatchingConnectionTab"), "hasPendingReplacement": jb(&i, "hasPendingReplacement"), "pendingReplacementValid": jb(&i, "pendingReplacementValid"), "hasTargetPane": jb(&i, "hasTargetPane"), "activeTabIsEmpty": js(&i, "activeTabKind") == "empty"}))
}
fn decide_workbench_conn_open(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({"forceAppend": f["forceAppend"], "hasExistingMatchingConnectionTab": f["hasExistingMatchingConnectionTab"], "hasPendingReplacement": f["hasPendingReplacement"], "pendingReplacementValid": f["pendingReplacementValid"], "hasTargetPane": f["hasTargetPane"], "activeTabIsEmpty": f["activeTabIsEmpty"]}))?;
    Ok(row["action"].clone())
}
fn classify_workbench_tiled_sync(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    Ok(json!({
        "table": r.table,
        "hasSourcePaneAndTab": jb(&i, "hasSourcePaneAndTab"),
        "isMultiSlotLayout": ji(&i, "slotCount") >= 2,
        "hasAnySlotOrFollowersToClear": jb(&i, "sourceHasSlot") || ji(&i, "existingFollowerCount") > 0,
        "allFollowerIdsMatch": jb(&i, "allFollowerIdsMatch"),
        "hasExistingSplitLayout": jb(&i, "hasExistingSplitLayout")
    }))
}
fn decide_workbench_tiled_sync(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(
        &table_of(&f),
        &json!({
            "hasSourcePaneAndTab": f["hasSourcePaneAndTab"],
            "isMultiSlotLayout": f["isMultiSlotLayout"],
            "hasAnySlotOrFollowersToClear": f["hasAnySlotOrFollowersToClear"],
            "allFollowerIdsMatch": f["allFollowerIdsMatch"],
            "hasExistingSplitLayout": f["hasExistingSplitLayout"]
        }),
    )?;
    Ok(row["action"].clone())
}
fn classify_workbench_target_resolve(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let kind = js(&i, "tabKind");
    Ok(json!({"table": r.table, "isRemoteTargetTabKind": kind == "connection" || kind == "remote-stream", "canResolvePersistedHost": jb(&i, "hasPersistedHostId") && jb(&i, "persistedHostFound"), "hasDraftTarget": jb(&i, "hasDraftTarget")}))
}
fn decide_workbench_target_resolve(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({"isRemoteTargetTabKind": f["isRemoteTargetTabKind"], "canResolvePersistedHost": f["canResolvePersistedHost"], "hasDraftTarget": f["hasDraftTarget"]}))?;
    Ok(row["source"].clone())
}
fn classify_app_tab_lifecycle(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let tidx = ji(&i, "targetIndex");
    let cnt = ji(&i, "appTabCount");
    let neighbor = tidx.min((cnt - 2).max(0)).max(0);
    Ok(json!({"table": r.table, "op": i["op"], "targetFound": tidx >= 0, "isAlreadyActive": jb(&i, "isAlreadyActive"), "isSingleAppTab": cnt <= 1, "neighborIndex": neighbor}))
}
fn decide_app_tab_lifecycle(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({"op": f["op"], "targetFound": f["targetFound"], "isAlreadyActive": f["isAlreadyActive"], "isSingleAppTab": f["isSingleAppTab"]}))?;
    Ok(json!({"action": row["action"], "neighborIndex": f["neighborIndex"]}))
}
fn classify_pane_mutation(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    Ok(json!({"table": r.table, "op": i["op"], "paneFound": jb(&i, "paneFound"), "activeTabIsEmpty": js(&i, "activeTabKind") == "empty", "isOnlyPane": ji(&i, "workspacePaneCount") <= 1, "hasPaneTreeRoot": jb(&i, "hasPaneTreeRoot")}))
}
fn decide_pane_mutation(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({"paneFound": f["paneFound"], "op": f["op"], "activeTabIsEmpty": f["activeTabIsEmpty"], "isOnlyPane": f["isOnlyPane"], "hasPaneTreeRoot": f["hasPaneTreeRoot"]}))?;
    Ok(row["action"].clone())
}
fn classify_pane_split(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let dir = js(&i, "direction");
    let right = dir == "left" || dir == "right";
    let max_panes = jf(&r.table, "maxWorkspacePanes") as i64;
    Ok(json!({"rules": r.table["rules"], "targetFound": jb(&i, "targetFound"), "exceedsLimit": !jb(&i, "allowExceedMaxPanes") && ji(&i, "paneCount") >= max_panes, "prependInSplitNode": dir == "left" || dir == "up", "baseDirection": right.then_some("right").unwrap_or("down")}))
}
fn decide_pane_split(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&rules_of(&f), &json!({"targetFound": f["targetFound"], "exceedsLimit": f["exceedsLimit"], "prependInSplitNode": f["prependInSplitNode"]}))?;
    Ok(json!({"action": row["action"], "baseDirection": f["baseDirection"]}))
}
fn classify_tab_move(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let kind_ok = i.get("tabKind").map_or(true, |v| !v.is_null()) && js(&i, "tabKind") != "empty";
    let valid = !jb(&i, "samePane") && jb(&i, "hasSourceAndTargetPane") && kind_ok;
    Ok(json!({"table": r.table, "validMove": valid, "sourceBecomesEmpty": ji(&i, "sourceTabCount") <= 1, "targetHasSingleEmptyTab": jb(&i, "targetHasSingleEmptyTab")}))
}
fn decide_tab_move(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({"validMove": f["validMove"], "sourceBecomesEmpty": f["sourceBecomesEmpty"], "targetHasSingleEmptyTab": f["targetHasSingleEmptyTab"]}))?;
    Ok(json!({"action": row["action"], "refillSourceWithEmpty": row["refillSourceWithEmpty"], "replaceTargetEmpty": row["replaceTargetEmpty"]}))
}

// --- workspace store ---
fn classify_workspace_tree_upgrade(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let active = jb(&i, "hasActivePaneIdOverride").then_some("override")
        .or_else(|| jb(&i, "workspaceActivePanePresent").then_some("workspace-active"))
        .unwrap_or("first-pane-fallback");
    Ok(json!({"table": r.table, "hasPanes": ji(&i, "paneCount") > 0, "canReusePreviousTree": jb(&i, "hasPreviousTree") && jb(&i, "previousTreeLeafIdsMatchPanes"), "retainLastSplitBreadcrumb": jb(&i, "hasPreviousLastSplit") && jb(&i, "previousLastSplitNewPanePresent"), "activePaneSource": active}))
}
fn decide_workspace_tree_upgrade(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({"hasPanes": f["hasPanes"], "canReusePreviousTree": f["canReusePreviousTree"]}))?;
    Ok(json!({"treeResolution": row["treeResolution"], "retainLastSplitBreadcrumb": f["retainLastSplitBreadcrumb"], "activePaneSource": f["activePaneSource"]}))
}
fn classify_workspace_tab_creation(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let mode = js(&i, "mode");
    let stream = mode == "remote" && js(&i, "requestedRemoteKind") == "remote-stream";
    Ok(json!({"table": r.table, "mode": mode, "isRemoteStreamKind": stream, "hasExplicitTitle": ji(&i, "trimmedTitleLength") > 0, "hasSessionName": ji(&i, "trimmedSessionNameLength") > 0, "hasServerId": ji(&i, "trimmedServerIdLength") > 0}))
}
fn decide_workspace_tab_creation(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({"mode": f["mode"], "hasExplicitTitle": f["hasExplicitTitle"], "hasSessionName": f["hasSessionName"], "hasServerId": f["hasServerId"]}))?;
    let mode = js(&f, "mode");
    let kind = (mode == "local-tmux").then_some("local-tmux")
        .or_else(|| jb(&f, "isRemoteStreamKind").then_some("remote-stream")).unwrap_or("remote");
    Ok(json!({"resolvedKind": kind, "titleSource": row["titleSource"], "defaultFallbackTitle": row["defaultFallbackTitle"]}))
}
fn classify_workspace_tab_open(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    Ok(json!({"table": r.table, "requestedPaneFound": jb(&i, "requestedPaneFound"), "hasFallbackFirstPane": ji(&i, "workspacePaneCount") > 0, "canReplaceSingleEmptyTab": !jb(&i, "appendRequested") && ji(&i, "targetPaneTabCount") == 1 && os(&i, "firstTabKind").as_deref() == Some("empty")}))
}
fn decide_workspace_tab_open(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({"requestedPaneFound": f["requestedPaneFound"], "hasFallbackFirstPane": f["hasFallbackFirstPane"], "canReplaceSingleEmptyTab": f["canReplaceSingleEmptyTab"]}))?;
    Ok(json!({"paneSource": row["paneSource"], "openAction": row["openAction"]}))
}
fn classify_workspace_tab_close(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    Ok(json!({"table": r.table, "paneFound": jb(&i, "paneFound"), "isLastTabInPane": ji(&i, "paneTabCount") == 1, "isLastPaneInWorkspace": ji(&i, "workspacePaneCount") == 1, "closingActiveTab": jb(&i, "closingActiveTab")}))
}
fn decide_workspace_tab_close(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({"paneFound": f["paneFound"], "isLastTabInPane": f["isLastTabInPane"], "isLastPaneInWorkspace": f["isLastPaneInWorkspace"], "closingActiveTab": f["closingActiveTab"]}))?;
    Ok(row["closeAction"].clone())
}

// --- network diagnostics ---
fn classify_diag_self_test(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    Ok(json!({"table": r.table, "probeKind": i["probeKind"], "hasPrerequisiteConfig": jb(&i, "hasPrerequisiteConfig"), "hasRuntimeError": jb(&i, "hasRuntimeError"), "targetConfirmed": jb(&i, "targetConfirmed")}))
}
fn decide_diag_self_test(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({"probeKind": f["probeKind"], "hasPrerequisiteConfig": f["hasPrerequisiteConfig"], "hasRuntimeError": f["hasRuntimeError"], "targetConfirmed": f["targetConfirmed"]}))?;
    Ok(json!({"ok": row["ok"], "includeRtt": row["includeRtt"], "detailMode": row["detailMode"]}))
}
fn classify_diag_target_identity(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    Ok(json!({"table": r.table, "input": i}))
}
fn decide_diag_target_identity(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let i = &f["input"];
    let daemon = js(i, "mode") == "daemon-host-id";
    let facts = daemon.then(|| json!({
        "mode": "daemon-host-id",
        "hasPrimaryMatch": jb(i, "hasMatchedServerDaemonHostId"),
        "hasSecondaryMatch": jb(i, "hasMatchedServerRelayHostId"),
        "hasTertiaryMatch": jb(i, "hasRawTargetHost") && !jb(i, "isRawIpHost"),
        "hasQuaternaryMatch": false,
    })).unwrap_or_else(|| json!({
        "mode": "target-label",
        "hasPrimaryMatch": jb(i, "hasMatchedServerName"),
        "hasSecondaryMatch": jb(i, "hasNonDesktopActiveTargetTitle"),
        "hasTertiaryMatch": jb(i, "hasDaemonBaseEndpoint"),
        "hasQuaternaryMatch": jb(i, "hasRelayBaseEndpoint"),
    }));
    let row = pick_facts(&table_of(&f), &facts)?;
    Ok(row["source"].clone())
}
fn classify_diag_upload_route(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    Ok(json!({"table": r.table, "input": i}))
}
fn decide_diag_upload_route(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let i = &f["input"];
    let row = pick_facts(&table_of(&f), &json!({
        "hasProvenReportEndpoint": jb(i, "hasProvenReportEndpoint"),
        "hasDaemonCandidateEndpoint": jb(i, "hasDaemonCandidateEndpoint"),
        "hasRelayBaseEndpoint": jb(i, "hasRelayBaseEndpoint"),
        "selectedEndpointMatchesRelayBase": jb(i, "selectedEndpointMatchesRelayBase"),
    }))?;
    Ok(json!({
        "endpointSource": row["endpointSource"], "authTokenOrder": row["authTokenOrder"],
        "enableRelayWsFallback": jb(i, "hasRelayWsEndpoint") && jb(i, "hasRelayAccessToken"),
    }))
}
fn classify_diag_store_policy(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let fresh = of(&i, "reportAgeMs").map_or(false, |x| x <= 300_000.0);
    let upsert = !jb(&i, "hasExistingHostEntry") || (!jb(&i, "existingHostOk") && jb(&i, "candidateCheckOk"));
    Ok(json!({
        "table": r.table, "mode": i["mode"],
        "shouldFlushImmediately": jb(&i, "immediateFlushRequested") || jf(&i, "elapsedSinceLastFlushMs") >= 8000.0,
        "hasPendingFlushTimer": jb(&i, "hasPendingFlushTimer"),
        "reportFreshWithin5Min": fresh,
        "isValidDaemonHostCheck": jb(&i, "isDaemonCheckId") && jb(&i, "hasParsedHost"),
        "shouldUpsertHostReachability": upsert,
    }))
}
fn decide_diag_store_policy(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({
        "mode": f["mode"], "shouldFlushImmediately": f["shouldFlushImmediately"],
        "hasPendingFlushTimer": f["hasPendingFlushTimer"],
        "reportFreshWithin5Min": f["reportFreshWithin5Min"],
        "isValidDaemonHostCheck": f["isValidDaemonHostCheck"],
        "shouldUpsertHostReachability": f["shouldUpsertHostReachability"],
    }))?;
    Ok(row["action"].clone())
}

// --- remote rail ---
fn classify_rail_source(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let label = js(&i, "activeSourceLabel").trim().to_string();
    let count = ji(&i, "selectedAppCount");
    let bucket = (count >= 2).then_some("multi").or_else(|| (count == 1).then_some("one")).unwrap_or("zero");
    let layout = js(&i, "layout");
    let menu = jb(&i, "appsMenuOpen");
    let active = (layout == "corner").then(|| menu).unwrap_or(menu || count > 0);
    Ok(json!({"table": r.table, "hasExplicitLabel": nonempty(&label), "trimmedLabel": label, "selectedAppCount": count, "appCountBucket": bucket, "layout": layout, "active": active}))
}
fn project_rail_source(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({"hasExplicitLabel": f["hasExplicitLabel"], "appCountBucket": f["appCountBucket"], "layout": f["layout"]}))?;
    let kind = js(&row, "labelKind");
    let count = ji(&f, "selectedAppCount");
    let text = (kind == "explicit").then(|| js(&f, "trimmedLabel"))
        .or_else(|| (kind == "multi-app").then(|| format!("拼图·{}", count)))
        .or_else(|| (kind == "single-app").then(|| "单应用".to_string()))
        .or_else(|| (kind == "corner-default").then(|| "目标".to_string()))
        .unwrap_or_else(|| "选择来源".to_string());
    Ok(json!({"text": text, "active": f["active"]}))
}
fn decide_rail_action_row(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let rows = r.table.as_array().cloned().unwrap_or_default();
    let row = pick_facts(rows.as_slice(), &json!({"actionId": i["actionId"]}))?;
    Ok(json!({"row": row, "hasAnchorRect": jb(&i, "hasAnchorRect")}))
}
fn materialize_rail_action_plan(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let row = &f["row"];
    Ok(json!({
        "actionId": row["actionId"],
        "shouldUpdateAnchor": jb(row, "updateAnchor") && jb(&f, "hasAnchorRect"),
        "shouldCloseRailPanel": row["closeRailPanel"],
        "shouldDismissOuterMenus": row["dismissOuterMenus"],
        "togglePanel": row["togglePanel"],
    }))
}
fn classify_rail_status(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let policy = &r.table;
    let rtt = of(&i, "netStatsRttMs");
    let good = jf(policy, "goodMaxRttMs");
    let fair = jf(policy, "fairMaxRttMs");
    let band = rtt.map_or("unknown", |x| (x <= good).then_some("good").or_else(|| (x <= fair).then_some("fair")).unwrap_or("poor"));
    let req_route = js(&i, "routePolicy");
    let route_key = ["direct-only", "relay-only"].iter().find(|x| **x == req_route).copied().unwrap_or("auto");
    Ok(json!({
        "policy": policy, "rttBand": band,
        "rttLabel": rtt.map(|x| format!("{}ms", js_num(x))).unwrap_or_else(|| "网络".to_string()),
        "routePolicy": route_key, "isNonAutoRoutePolicy": req_route != "auto",
        "routeMenuOpen": jb(&i, "routeMenuOpen"),
        "keyboardModeKey": (js(&i, "keyboardMode") == "hardware").then_some("hardware").unwrap_or("auto"),
        "layout": i["layout"],
    }))
}
fn project_rail_status(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let p = &f["policy"];
    let rtt_row = pick_facts(p["rttTones"].as_array().map(Vec::as_slice).unwrap_or(&[]), &json!({"rttBand": f["rttBand"]}))?;
    let route_row = pick_facts(p["routeMeta"].as_array().map(Vec::as_slice).unwrap_or(&[]), &json!({"policy": f["routePolicy"]}))?;
    let kb_row = pick_facts(p["keyboardMeta"].as_array().map(Vec::as_slice).unwrap_or(&[]), &json!({"mode": f["keyboardModeKey"]}))?;
    let corner = js(&f, "layout") == "corner";
    Ok(json!({
        "rttColor": rtt_row["color"], "rttLabel": f["rttLabel"],
        "routeIconName": route_row["iconName"], "routeShortLabel": route_row["shortLabel"],
        "routeSidebarActive": jb(&f, "routeMenuOpen") || jb(&f, "isNonAutoRoutePolicy"),
        "keyboardLabel": kb_row["label"],
        "keyboardTitle": corner.then(|| kb_row["cornerTitle"].clone()).unwrap_or_else(|| kb_row["sidebarTitle"].clone()),
        "keyboardActive": kb_row["active"],
    }))
}
fn decide_rail_video_option_row(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let i = r.input;
    let row = pick_facts(&rules_of(&r.table), &json!({"kind": i["kind"]}))?;
    Ok(json!({"row": row, "input": i, "gameModeMaxFps": r.table["gameModeMaxFps"]}))
}
fn build_rail_video_option_patch(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let i = &f["input"];
    let kind = js(i, "kind");
    let preset_fps = 60.0_f64;
    let patch = (kind == "quality-preset").then(|| json!({
        "qualityPreset": i["presetKey"], "maxBitrateBps": null, "keyframeIntervalSec": null,
        "preferredCodec": null, "maxFrameRateFps": preset_fps,
    })).or_else(|| (kind == "resolution-mode").then(|| json!({"resolutionMode": i["resolutionMode"]})))
    .or_else(|| (kind == "bitrate-cap").then(|| json!({"maxBitrateBps": (jf(i, "bps") > 0.0).then(|| i["bps"].clone()).unwrap_or(Value::Null)})))
    .or_else(|| (kind == "frame-rate").then(|| json!({"maxFrameRateFps": i["fps"]})))
    .or_else(|| (kind == "toggle-game-mode").then(|| {
        let next = !jb(i, "currentGameMode");
        let fps = next.then(|| f["gameModeMaxFps"].clone()).unwrap_or(json!(preset_fps));
        json!({"gameMode": next, "maxFrameRateFps": fps})
    }));
    Ok(patch.unwrap_or(Value::Null))
}

// --- residual Mac table helpers ---
fn opt_number(v: &Value, k: &str) -> Option<f64> { v.get(k).and_then(Value::as_f64) }
fn row_matches_strict_null(row: &Value, facts: &Value) -> bool {
    facts.as_object().map_or(true, |m| {
        m.iter().all(|(k, v)| row.get(k).map_or(true, |rv| rv == v))
    })
}
fn decide_mac_exact_strict_null(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let rows = table_of(&f);
    let facts = f.get("input").cloned().unwrap_or(Value::Null);
    lut::lookup_unique(&rows, |row| row_matches_strict_null(row, &facts))
        .cloned()
        .map_err(|err| err.to_string())
}
fn row_matches_numeric_range(row: &Value, value: f64) -> bool {
    opt_number(row, "minInclusive").map_or(true, |b| value >= b)
        && opt_number(row, "minExclusive").map_or(true, |b| value > b)
        && opt_number(row, "maxInclusive").map_or(true, |b| value <= b)
        && opt_number(row, "maxExclusive").map_or(true, |b| value < b)
}
fn decide_mac_numeric_range(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let rows = table_of(&f);
    let input = f.get("input").cloned().unwrap_or(Value::Null);
    let value = jf(&input, "value");
    lut::lookup_unique(&rows, |row| row_matches_numeric_range(row, value))
        .cloned()
        .map_err(|err| err.to_string())
}

// --- Mac pure window / layout operators ---
fn recommend_layout_for(display: &Value) -> &'static str {
    let wa = display.get("workArea").cloned().unwrap_or(Value::Null);
    let w = jf(&wa, "width");
    let h = jf(&wa, "height");
    let pw = jf(display, "physicalWidth");
    let ph = jf(display, "physicalHeight");
    let portrait = h > w || ph > pw;
    let wide = !portrait && (w >= 2560.0 || (pw >= 3440.0 && w >= 1920.0));
    portrait.then_some("split-vertical")
        .or_else(|| wide.then_some("split-horizontal"))
        .unwrap_or("single")
}
fn parse_display_preset(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let input = f.get("input").cloned().unwrap_or(Value::Null);
    let trimmed = input.get("raw").and_then(Value::as_str).map(str::trim).unwrap_or("");
    let valid = ["single", "split-horizontal", "split-vertical", "grid-2x2"].contains(&trimmed);
    Ok(valid.then(|| json!(trimmed)).unwrap_or(Value::Null))
}
fn recommend_display_pane_layout(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let input = f.get("input").cloned().unwrap_or(Value::Null);
    Ok(json!(recommend_layout_for(&input)))
}
fn build_display_projection_plan(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let input = f.get("input").cloned().unwrap_or(Value::Null);
    let displays = input.get("displays").and_then(Value::as_array).cloned().unwrap_or_default();
    let selected: Vec<f64> = input.get("selectedDisplayIds").and_then(Value::as_array).cloned().unwrap_or_default()
        .iter().filter_map(Value::as_f64).collect();
    let overrides = input.get("layoutOverrides").cloned().unwrap_or_else(|| json!({}));
    let entries: Vec<Value> = displays.iter().filter_map(|display| {
        let id = jf(display, "displayId");
        let wanted = selected.iter().any(|s| *s == id);
        wanted.then(|| {
            let override_preset = overrides.get(format!("{}", id)).and_then(Value::as_str).filter(|s| nonempty(s));
            let recommended = display.get("recommendedLayout").and_then(Value::as_str).filter(|s| nonempty(s));
            let layout = override_preset.or(recommended).unwrap_or_else(|| recommend_layout_for(display));
            let projected = display.get("projectedWindowId").and_then(Value::as_str).filter(|s| nonempty(s))
                .map(str::to_string)
                .unwrap_or_else(|| format!("display-proj-{}", id.trunc() as i64));
            json!({
                "displayId": display["displayId"],
                "windowId": projected,
                "title": format!("ZTerm · {}", js(display, "label")),
                "bounds": display["workArea"],
                "layoutPreset": layout,
            })
        })
    }).collect();
    Ok(Value::Array(entries))
}
fn resolve_display_window_action(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let input = f.get("input").cloned().unwrap_or(Value::Null);
    let current = input.get("current").cloned().unwrap_or(Value::Null);
    let collapsed = jb(&current, "collapsed");
    let fullscreen = jb(&current, "fullScreen");
    let floating = jb(&current, "floating");
    let action = js(&input, "action");
    let canonical = (action == "toggle-collapse").then(|| collapsed.then_some("expand").unwrap_or("collapse"))
        .or_else(|| (action == "toggle-fullscreen").then(|| fullscreen.then_some("exit-fullscreen").unwrap_or("enter-fullscreen")))
        .or_else(|| (action == "toggle-floating").then(|| floating.then_some("exit-floating").unwrap_or("enter-floating")))
        .unwrap_or_else(|| action.as_str());
    let rules = json!([
        {"on": "collapse", "nextCollapsed": true, "nextFullScreen": false, "fit": "never"},
        {"on": "expand", "nextCollapsed": false, "nextFullScreen": false, "fit": "always"},
        {"on": "fit-display", "nextCollapsed": false, "nextFullScreen": false, "fit": "always"},
        {"on": "enter-fullscreen", "nextCollapsed": false, "nextFullScreen": true, "fit": "when-collapsed"},
        {"on": "exit-fullscreen", "nextCollapsed": false, "nextFullScreen": false, "fit": "always"},
        {"on": "enter-floating", "nextCollapsed": false, "nextFullScreen": false, "fit": "never"},
        {"on": "exit-floating", "nextCollapsed": false, "nextFullScreen": false, "fit": "never"},
    ]);
    let rows = rules.as_array().cloned().unwrap_or_default();
    let matched = lut::lookup_unique(&rows, |row| js(row, "on") == canonical).ok();
    let next = matched.cloned().unwrap_or_else(|| json!({
        "nextCollapsed": collapsed, "nextFullScreen": fullscreen, "fit": "never"
    }));
    let fit_kind = js(&next, "fit");
    let fit = fit_kind == "always" || (fit_kind == "when-collapsed" && collapsed);
    Ok(json!({
        "nextCollapsed": next["nextCollapsed"],
        "nextFullScreen": next["nextFullScreen"],
        "fitToDisplay": fit,
    }))
}
fn compute_collapsed_pill_bounds(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let input = f.get("input").cloned().unwrap_or(Value::Null);
    let wa = input.get("workArea").cloned().unwrap_or(Value::Null);
    let x = jf(&wa, "x");
    let y = jf(&wa, "y");
    let w = jf(&wa, "width");
    let width = 212.0_f64.min(180.0_f64.max(js_round(w)));
    Ok(json!({
        "x": js_round(x + (w - width - 16.0).max(0.0)),
        "y": js_round(y + 12.0),
        "width": width,
        "height": 44,
    }))
}

fn resolve_pane_drop_zone(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let input = f.get("input").cloned().unwrap_or(Value::Null);
    let rect = input.get("rect").cloned().unwrap_or(Value::Null);
    let width = jf(&rect, "width");
    let height = jf(&rect, "height");
    let valid = width > 0.0 && height > 0.0;
    let nx = (jf(&input, "clientX") - jf(&rect, "left")) / width;
    let ny = (jf(&input, "clientY") - jf(&rect, "top")) / height;
    let t = of(&input, "edgeThreshold").unwrap_or(0.34);
    let zone = valid.then(|| {
        (nx < t).then_some("left")
            .or_else(|| (nx > 1.0 - t).then_some("right"))
            .or_else(|| (ny < t).then_some("up"))
            .or_else(|| (ny > 1.0 - t).then_some("down"))
            .unwrap_or("center")
    }).unwrap_or("center");
    Ok(json!(zone))
}
fn resolve_pane_drop_preview(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let input = f.get("input").cloned().unwrap_or(Value::Null);
    let table = input.get("table").cloned().unwrap_or_else(|| json!({}));
    let zone = js(&input, "zone");
    let picked = table.get(&zone).filter(|v| !v.is_null())
        .or_else(|| table.get("center"))
        .cloned()
        .unwrap_or_else(|| json!({}));
    Ok(picked)
}

fn pane_active_title(panes: &[Value], pane_id: &str) -> String {
    let pane = panes.iter().find(|p| js(p, "id") == pane_id).cloned().unwrap_or(Value::Null);
    let tabs = pane.get("tabs").and_then(Value::as_array).cloned().unwrap_or_default();
    let active_id = js(&pane, "activeTabId");
    let active = tabs.iter().find(|t| js(t, "id") == active_id).cloned()
        .or_else(|| tabs.first().cloned())
        .unwrap_or(Value::Null);
    let slot_title = active.get("remoteStreamSlot").and_then(|s| s.get("title")).and_then(Value::as_str).unwrap_or("");
    let title = active.get("title").and_then(Value::as_str).unwrap_or("");
    nonempty(slot_title).then(|| slot_title.to_string())
        .or_else(|| nonempty(title).then(|| title.to_string()))
        .unwrap_or_else(|| "Panel".to_string())
}
fn pane_has_moved_tab(panes: &[Value], pane_id: &str, moved: Option<&str>) -> bool {
    let pane = panes.iter().find(|p| js(p, "id") == pane_id).cloned().unwrap_or(Value::Null);
    moved.map_or(false, |mid| {
        pane.get("tabs").and_then(Value::as_array).map_or(false, |tabs| tabs.iter().any(|t| js(t, "id") == mid))
    })
}
fn walk_pane_tree(node: &Value, left: f64, top: f64, width: f64, height: f64, panes: &[Value], moved: Option<&str>, out: &mut Vec<Value>) {
    let leaf = js(node, "type") == "leaf";
    leaf.then(|| {
        let pid = node.get("pane").map(|p| js(p, "id")).unwrap_or_default();
        out.push(json!({
            "paneId": pid,
            "title": pane_active_title(panes, &pid),
            "left": left,
            "top": top,
            "width": width,
            "height": height,
            "isMovedTarget": pane_has_moved_tab(panes, &pid, moved),
        }));
    }).unwrap_or_else(|| {
        let ratio = jf(node, "ratio").clamp(0.1, 0.9);
        let first = node.get("first").cloned().unwrap_or(Value::Null);
        let second = node.get("second").cloned().unwrap_or(Value::Null);
        (js(node, "direction") == "row").then(|| {
            let w1 = width * ratio;
            walk_pane_tree(&first, left, top, w1, height, panes, moved, out);
            walk_pane_tree(&second, left + w1, top, width - w1, height, panes, moved, out);
        }).unwrap_or_else(|| {
            let h1 = height * ratio;
            walk_pane_tree(&first, left, top, width, h1, panes, moved, out);
            walk_pane_tree(&second, left, top + h1, width, height - h1, panes, moved, out);
        });
    });
}
fn compute_pane_layout_rects(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let input = f.get("input").cloned().unwrap_or(Value::Null);
    let state = input.get("state").cloned().unwrap_or_else(|| json!({}));
    let panes = state.pointer("/workspace/panes").and_then(Value::as_array).cloned().unwrap_or_default();
    let moved = input.get("movedTabId").and_then(Value::as_str).map(str::to_string).filter(|s| nonempty(s));
    let root = state.get("paneTreeRoot").cloned().unwrap_or(Value::Null);
    let has_root = root.is_object();
    let mut results: Vec<Value> = Vec::new();
    has_root.then(|| {
        walk_pane_tree(&root, 0.0, 0.0, 1.0, 1.0, &panes, moved.as_deref(), &mut results);
    }).unwrap_or_else(|| {
        let pane_size = |p: &Value| of(p, "size").filter(|s| *s > 0.0).unwrap_or(1.0);
        let total_raw: f64 = panes.iter().map(pane_size).sum();
        let total = (total_raw > 0.0).then_some(total_raw).unwrap_or(1.0);
        let (_, acc) = panes.iter().fold((0.0_f64, Vec::<Value>::new()), |(cursor, mut acc), pane| {
            let w = pane_size(pane) / total;
            let pid = js(pane, "id");
            acc.push(json!({
                "paneId": pid,
                "title": pane_active_title(&panes, &pid),
                "left": cursor,
                "top": 0.0,
                "width": w,
                "height": 1.0,
                "isMovedTarget": pane_has_moved_tab(&panes, &pid, moved.as_deref()),
            }));
            (cursor + w, acc)
        });
        results.extend(acc);
    });
    Ok(Value::Array(results))
}

fn clamp_floating_ratio(raw: f64) -> f64 {
    (raw.is_finite() && raw > 0.0).then(|| 4.0_f64.min(0.25_f64.max(raw))).unwrap_or(1.6)
}
fn floating_orientation_prefix(ratio: f64) -> (&'static str, &'static str) {
    (ratio < 0.95).then_some(("portrait", "竖屏"))
        .or_else(|| (ratio > 1.05).then_some(("landscape", "横屏")))
        .unwrap_or(("square", "方屏"))
}
fn gcd_js(a: f64, b: f64) -> i64 {
    fn recurse(x: i64, y: i64) -> i64 {
        (y != 0).then(|| recurse(y, x % y)).unwrap_or(x.max(1))
    }
    recurse(a.round().abs() as i64, b.round().abs() as i64)
}
fn format_floating_label(width: f64, height: f64, ratio: f64) -> String {
    let (_, prefix) = floating_orientation_prefix(ratio);
    let w = 1.0_f64.max(width.round());
    let h = 1.0_f64.max(height.round());
    let d = gcd_js(w, h) as f64;
    let rw = (w / d).round();
    let rh = (h / d).round();
    let reduced_ok = rw <= 32.0 && rh <= 32.0;
    let normalized = reduced_ok.then(|| format!("{}:{}", rw as i64, rh as i64)).unwrap_or_else(|| {
        (ratio < 1.0).then(|| {
            let norm_h = js_round((10.0 / ratio) * 10.0) / 10.0;
            let text = (norm_h.fract() == 0.0).then(|| format!("{}", norm_h as i64)).unwrap_or_else(|| format!("{:.1}", norm_h));
            format!("10:{}", text)
        }).unwrap_or_else(|| {
            let norm_w = js_round(ratio * 10.0 * 10.0) / 10.0;
            let text = (norm_w.fract() == 0.0).then(|| format!("{}", norm_w as i64)).unwrap_or_else(|| format!("{:.1}", norm_w));
            format!("{}:10", text)
        })
    });
    format!("{} {}", prefix, normalized)
}
fn classify_floating_orientation_chip(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let input = f.get("input").cloned().unwrap_or(Value::Null);
    let ratio = clamp_floating_ratio(jf(&input, "aspectRatio"));
    let (orientation, prefix) = floating_orientation_prefix(ratio);
    Ok(json!({"orientation": orientation, "labelPrefix": prefix}))
}
fn format_floating_label_chip(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let input = f.get("input").cloned().unwrap_or(Value::Null);
    Ok(json!(format_floating_label(jf(&input, "width"), jf(&input, "height"), jf(&input, "aspectRatio"))))
}
fn positive_pair(input: &Value, wk: &str, hk: &str, min: f64) -> Option<(f64, f64)> {
    let w = of(input, wk).filter(|v| v.is_finite() && *v > min)?;
    let h = of(input, hk).filter(|v| v.is_finite() && *v > min)?;
    Some((w, h))
}
fn resolve_floating_aspect_chip(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    let input = f.get("input").cloned().unwrap_or(Value::Null);
    let picked = positive_pair(&input, "slotWidth", "slotHeight", 0.0)
        .map(|(w, h)| ("slot", w, h))
        .or_else(|| positive_pair(&input, "videoWidth", "videoHeight", 0.0).map(|(w, h)| ("video", w, h)))
        .or_else(|| positive_pair(&input, "targetWidth", "targetHeight", 0.0).map(|(w, h)| ("target-bounds", w, h)))
        .or_else(|| positive_pair(&input, "domWidth", "domHeight", 40.0).map(|(w, h)| ("dom-rect", w, h)))
        .unwrap_or(("default", 800.0, 500.0));
    let (source, width, height) = picked;
    let raw = width / height;
    let ratio = clamp_floating_ratio(raw);
    let (orientation, _) = floating_orientation_prefix(ratio);
    Ok(json!({
        "aspectRatio": ratio,
        "orientation": orientation,
        "source": source,
        "contentWidth": width.round(),
        "contentHeight": height.round(),
        "label": format_floating_label(width, height, ratio),
    }))
}

#[compile_chips(typed)]
pub fn mac_mac_bridge_envelope_admit_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac.bridge_envelope.admit", "raw_frame", "admitted_frame", [
        Chip::new("classify_mac_bridge_envelope_admit", "raw_frame", "classified_mac_bridge_envelope_admit", Effect::Pure, classify_bridge_envelope),
        Chip::new("decide_mac_bridge_envelope_admit", "classified_mac_bridge_envelope_admit", "admitted_frame", Effect::Pure, decide_bridge_envelope),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_app_shell_ota_progress_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_app_shell.ota_progress.chips", "ota_progress_input", "ota_progress_projection", [
        Chip::new("classify_mac_app_shell_ota_progress", "ota_progress_input", "classified_mac_app_shell_ota_progress", Effect::Pure, classify_ota_progress),
        Chip::new("decide_mac_app_shell_ota_progress", "classified_mac_app_shell_ota_progress", "ota_progress_projection", Effect::Pure, decide_ota_progress),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_app_shell_ota_check_outcome_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_app_shell.ota_check_outcome.chips", "ota_check_input", "ota_check_action", [
        Chip::new("classify_mac_app_shell_ota_check_outcome", "ota_check_input", "classified_mac_app_shell_ota_check_outcome", Effect::Pure, classify_ota_check),
        Chip::new("decide_mac_app_shell_ota_check_outcome", "classified_mac_app_shell_ota_check_outcome", "ota_check_action", Effect::Pure, decide_ota_check),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_app_shell_restore_disposition_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_app_shell.restore_disposition.chips", "restore_disposition_input", "restore_disposition_plan", [
        Chip::new("classify_mac_app_shell_restore_disposition", "restore_disposition_input", "classified_mac_app_shell_restore_disposition", Effect::Pure, classify_restore),
        Chip::new("decide_mac_app_shell_restore_disposition", "classified_mac_app_shell_restore_disposition", "restore_disposition_plan", Effect::Pure, decide_restore),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_app_shell_draft_save_route_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_app_shell.draft_save_route.chips", "draft_save_input", "draft_save_action", [
        Chip::new("classify_mac_app_shell_draft_save_route", "draft_save_input", "classified_mac_app_shell_draft_save_route", Effect::Pure, classify_draft_save),
        Chip::new("decide_mac_app_shell_draft_save_route", "classified_mac_app_shell_draft_save_route", "draft_save_action", Effect::Pure, decide_draft_save),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_app_shell_tab_runtime_ensure_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_app_shell.tab_runtime_ensure.chips", "tab_runtime_ensure_input", "tab_runtime_ensure_plan", [
        Chip::new("classify_mac_app_shell_tab_runtime_ensure", "tab_runtime_ensure_input", "classified_mac_app_shell_tab_runtime_ensure", Effect::Pure, classify_tab_runtime_ensure),
        Chip::new("decide_mac_app_shell_tab_runtime_ensure", "classified_mac_app_shell_tab_runtime_ensure", "tab_runtime_ensure_plan", Effect::Pure, decide_tab_runtime_ensure),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_app_shell_shared_workspace_route_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_app_shell.shared_workspace_route.chips", "shared_workspace_input", "shared_workspace_plan", [
        Chip::new("classify_mac_app_shell_shared_workspace_route", "shared_workspace_input", "classified_mac_app_shell_shared_workspace_route", Effect::Pure, classify_shared_workspace),
        Chip::new("decide_mac_app_shell_shared_workspace_route", "classified_mac_app_shell_shared_workspace_route", "shared_workspace_plan", Effect::Pure, decide_shared_workspace),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_network_diagnostics_self_test_verdict_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_network_diagnostics.self_test_verdict.chips", "mac_diag_self_test_probe_facts", "mac_diag_self_test_probe_verdict", [
        Chip::new("classify_mac_network_diagnostics_self_test_verdict", "mac_diag_self_test_probe_facts", "classified_mac_network_diagnostics_self_test_verdict", Effect::Pure, classify_diag_self_test),
        Chip::new("decide_mac_network_diagnostics_self_test_verdict", "classified_mac_network_diagnostics_self_test_verdict", "mac_diag_self_test_probe_verdict", Effect::Pure, decide_diag_self_test),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_network_diagnostics_target_identity_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_network_diagnostics.target_identity.chips", "mac_diag_target_identity_facts", "mac_diag_target_identity_source", [
        Chip::new("classify_mac_network_diagnostics_target_identity", "mac_diag_target_identity_facts", "classified_mac_network_diagnostics_target_identity", Effect::Pure, classify_diag_target_identity),
        Chip::new("decide_mac_network_diagnostics_target_identity", "classified_mac_network_diagnostics_target_identity", "mac_diag_target_identity_source", Effect::Pure, decide_diag_target_identity),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_network_diagnostics_upload_route_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_network_diagnostics.upload_route.chips", "mac_diag_upload_route_facts", "mac_diag_upload_route_plan", [
        Chip::new("classify_mac_network_diagnostics_upload_route", "mac_diag_upload_route_facts", "classified_mac_network_diagnostics_upload_route", Effect::Pure, classify_diag_upload_route),
        Chip::new("decide_mac_network_diagnostics_upload_route", "classified_mac_network_diagnostics_upload_route", "mac_diag_upload_route_plan", Effect::Pure, decide_diag_upload_route),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_network_diagnostics_store_flush_and_cache_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_network_diagnostics.store_flush_and_cache.chips", "mac_diag_store_policy_facts", "mac_diag_store_policy_action", [
        Chip::new("classify_mac_network_diagnostics_store_flush_and_cache", "mac_diag_store_policy_facts", "classified_mac_network_diagnostics_store_flush_and_cache", Effect::Pure, classify_diag_store_policy),
        Chip::new("decide_mac_network_diagnostics_store_flush_and_cache", "classified_mac_network_diagnostics_store_flush_and_cache", "mac_diag_store_policy_action", Effect::Pure, decide_diag_store_policy),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_quickbar_shortcut_route_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_quickbar.shortcut_route.chips", "quickbar_shortcut_descriptor", "quickbar_shortcut_route_plan", [
        Chip::new("classify_mac_quickbar_shortcut_route", "quickbar_shortcut_descriptor", "classified_mac_quickbar_shortcut_route", Effect::Pure, classify_shortcut_route),
        Chip::new("decide_mac_quickbar_shortcut_route", "classified_mac_quickbar_shortcut_route", "quickbar_shortcut_route_plan", Effect::Pure, decide_shortcut_route),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_quickbar_button_action_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_quickbar.button_action.chips", "quickbar_button_action_input", "quickbar_button_action_output", [
        Chip::new("classify_mac_quickbar_button_action", "quickbar_button_action_input", "classified_mac_quickbar_button_action", Effect::Pure, decide_button_action_row),
        Chip::new("decide_mac_quickbar_button_action", "classified_mac_quickbar_button_action", "quickbar_button_action_output", Effect::Pure, project_button_action),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_quickbar_drag_commit_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_quickbar.drag_commit.chips", "quickbar_drag_input", "quickbar_drag_output", [
        Chip::new("classify_mac_quickbar_drag_commit", "quickbar_drag_input", "classified_mac_quickbar_drag_commit", Effect::Pure, classify_drag),
        Chip::new("decide_mac_quickbar_drag_commit", "classified_mac_quickbar_drag_commit", "quickbar_drag_output", Effect::Pure, decide_drag_outcome),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_remote_rail_source_label_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_remote_rail.source_label.chips", "rail_source_label_input", "rail_source_label_projection", [
        Chip::new("classify_mac_remote_rail_source_label", "rail_source_label_input", "classified_mac_remote_rail_source_label", Effect::Pure, classify_rail_source),
        Chip::new("decide_mac_remote_rail_source_label", "classified_mac_remote_rail_source_label", "rail_source_label_projection", Effect::Pure, project_rail_source),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_remote_rail_action_route_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_remote_rail.action_route.chips", "rail_action_route_input", "rail_action_route_plan", [
        Chip::new("classify_mac_remote_rail_action_route", "rail_action_route_input", "classified_mac_remote_rail_action_route", Effect::Pure, decide_rail_action_row),
        Chip::new("decide_mac_remote_rail_action_route", "classified_mac_remote_rail_action_route", "rail_action_route_plan", Effect::Pure, materialize_rail_action_plan),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_remote_rail_status_tone_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_remote_rail.status_tone.chips", "rail_status_tone_input", "rail_status_tone_projection", [
        Chip::new("classify_mac_remote_rail_status_tone", "rail_status_tone_input", "classified_mac_remote_rail_status_tone", Effect::Pure, classify_rail_status),
        Chip::new("decide_mac_remote_rail_status_tone", "classified_mac_remote_rail_status_tone", "rail_status_tone_projection", Effect::Pure, project_rail_status),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_remote_rail_video_option_update_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_remote_rail.video_option_update.chips", "rail_video_option_input", "rail_video_option_patch", [
        Chip::new("classify_mac_remote_rail_video_option_update", "rail_video_option_input", "classified_mac_remote_rail_video_option_update", Effect::Pure, decide_rail_video_option_row),
        Chip::new("decide_mac_remote_rail_video_option_update", "classified_mac_remote_rail_video_option_update", "rail_video_option_patch", Effect::Pure, build_rail_video_option_patch),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_remote_window_ice_candidate_policy_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_remote_window.ice_candidate_policy.chips", "ice_candidate_route_facts", "ice_candidate_allowed", [
        Chip::new("classify_mac_remote_window_ice_candidate_policy", "ice_candidate_route_facts", "classified_mac_remote_window_ice_candidate_policy", Effect::Pure, classify_ice_candidate),
        Chip::new("decide_mac_remote_window_ice_candidate_policy", "classified_mac_remote_window_ice_candidate_policy", "ice_candidate_allowed", Effect::Pure, decide_ice_candidate),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_remote_window_ice_path_label_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_remote_window.ice_path_label.chips", "ice_pair_address_facts", "ice_pair_path_label", [
        Chip::new("classify_mac_remote_window_ice_path_label", "ice_pair_address_facts", "classified_mac_remote_window_ice_path_label", Effect::Pure, classify_ice_path),
        Chip::new("decide_mac_remote_window_ice_path_label", "classified_mac_remote_window_ice_path_label", "ice_pair_path_label", Effect::Pure, decide_ice_path),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_remote_window_transport_recovery_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_remote_window.transport_recovery.chips", "transport_status_transition_facts", "transport_recovery_plan", [
        Chip::new("classify_mac_remote_window_transport_recovery", "transport_status_transition_facts", "classified_mac_remote_window_transport_recovery", Effect::Pure, classify_transport_recovery),
        Chip::new("decide_mac_remote_window_transport_recovery", "classified_mac_remote_window_transport_recovery", "transport_recovery_plan", Effect::Pure, decide_transport_recovery),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_remote_window_stream_start_mode_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_remote_window.stream_start_mode.chips", "stream_start_transition_facts", "stream_start_execution_mode", [
        Chip::new("classify_mac_remote_window_stream_start_mode", "stream_start_transition_facts", "classified_mac_remote_window_stream_start_mode", Effect::Pure, classify_stream_start_mode),
        Chip::new("decide_mac_remote_window_stream_start_mode", "classified_mac_remote_window_stream_start_mode", "stream_start_execution_mode", Effect::Pure, decide_stream_start_mode),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_remote_window_silent_recovery_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_remote_window.silent_recovery.chips", "silent_recovery_facts", "silent_recovery_plan", [
        Chip::new("classify_mac_remote_window_silent_recovery", "silent_recovery_facts", "classified_mac_remote_window_silent_recovery", Effect::Pure, classify_silent_recovery),
        Chip::new("decide_mac_remote_window_silent_recovery", "classified_mac_remote_window_silent_recovery", "silent_recovery_plan", Effect::Pure, decide_silent_recovery),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_remote_window_targets_catalog_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_remote_window.targets_catalog.chips", "targets_catalog_facts", "targets_catalog_disposition", [
        Chip::new("classify_mac_remote_window_targets_catalog", "targets_catalog_facts", "classified_mac_remote_window_targets_catalog", Effect::Pure, classify_targets_catalog),
        Chip::new("decide_mac_remote_window_targets_catalog", "classified_mac_remote_window_targets_catalog", "targets_catalog_disposition", Effect::Pure, decide_targets_catalog),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_remote_window_stop_settlement_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_remote_window.stop_settlement.chips", "stream_stop_facts", "stream_stop_settlement", [
        Chip::new("classify_mac_remote_window_stop_settlement", "stream_stop_facts", "classified_mac_remote_window_stop_settlement", Effect::Pure, classify_stop_settlement),
        Chip::new("decide_mac_remote_window_stop_settlement", "classified_mac_remote_window_stop_settlement", "stream_stop_settlement", Effect::Pure, decide_stop_settlement),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_remote_window_stage_viewport_geometry_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_remote_window.stage_viewport_geometry.chips", "stage_viewport_facts", "stage_viewport_geometry", [
        Chip::new("classify_mac_remote_window_stage_viewport_geometry", "stage_viewport_facts", "classified_mac_remote_window_stage_viewport_geometry", Effect::Pure, decide_stage_viewport_mode),
        Chip::new("decide_mac_remote_window_stage_viewport_geometry", "classified_mac_remote_window_stage_viewport_geometry", "stage_viewport_geometry", Effect::Pure, compute_stage_viewport_metrics),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_remote_window_stage_intercepted_key_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_remote_window.stage_intercepted_key.chips", "intercepted_key_event", "intercepted_key_action", [
        Chip::new("classify_mac_remote_window_stage_intercepted_key", "intercepted_key_event", "classified_mac_remote_window_stage_intercepted_key", Effect::Pure, classify_intercepted_key),
        Chip::new("decide_mac_remote_window_stage_intercepted_key", "classified_mac_remote_window_stage_intercepted_key", "intercepted_key_action", Effect::Pure, decide_intercepted_key),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_remote_window_stage_menu_anchor_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_remote_window.stage_menu_anchor.chips", "menu_anchor_facts", "menu_anchor_styles", [
        Chip::new("classify_mac_remote_window_stage_menu_anchor", "menu_anchor_facts", "classified_mac_remote_window_stage_menu_anchor", Effect::Pure, resolve_menu_anchor_mode),
        Chip::new("decide_mac_remote_window_stage_menu_anchor", "classified_mac_remote_window_stage_menu_anchor", "menu_anchor_styles", Effect::Pure, compute_clamped_menu_styles),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_remote_window_stage_slot_crop_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_remote_window.stage_slot_crop.chips", "slot_crop_candidates", "resolved_slot_crop", [
        Chip::new("classify_mac_remote_window_stage_slot_crop", "slot_crop_candidates", "classified_mac_remote_window_stage_slot_crop", Effect::Pure, classify_slot_crop),
        Chip::new("decide_mac_remote_window_stage_slot_crop", "classified_mac_remote_window_stage_slot_crop", "resolved_slot_crop", Effect::Pure, decide_slot_crop),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_settings_menu_file_hub_view_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_settings_menu.file_hub_view.chips", "settings_file_hub_view_input", "settings_file_hub_view_projection", [
        Chip::new("classify_mac_settings_menu_file_hub_view", "settings_file_hub_view_input", "classified_mac_settings_menu_file_hub_view", Effect::Pure, classify_file_hub_view),
        Chip::new("decide_mac_settings_menu_file_hub_view", "classified_mac_settings_menu_file_hub_view", "settings_file_hub_view_projection", Effect::Pure, decide_file_hub_view),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_settings_menu_profile_sync_view_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_settings_menu.profile_sync_view.chips", "settings_profile_sync_input", "settings_profile_sync_projection", [
        Chip::new("classify_mac_settings_menu_profile_sync_view", "settings_profile_sync_input", "classified_mac_settings_menu_profile_sync_view", Effect::Pure, classify_profile_sync_view),
        Chip::new("decide_mac_settings_menu_profile_sync_view", "classified_mac_settings_menu_profile_sync_view", "settings_profile_sync_projection", Effect::Pure, decide_profile_sync_view),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_ui_hierarchy_pane_micro_header_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_ui_hierarchy.pane_micro_header.chips", "pane_micro_header_facts", "pane_micro_header_projection", [
        Chip::new("classify_mac_ui_hierarchy_pane_micro_header", "pane_micro_header_facts", "classified_mac_ui_hierarchy_pane_micro_header", Effect::Pure, classify_pane_micro_header),
        Chip::new("decide_mac_ui_hierarchy_pane_micro_header", "classified_mac_ui_hierarchy_pane_micro_header", "pane_micro_header_projection", Effect::Pure, decide_pane_micro_header),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_ui_hierarchy_dual_switcher_route_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_ui_hierarchy.dual_switcher_route.chips", "dual_switcher_selection_facts", "dual_switcher_route_action", [
        Chip::new("classify_mac_ui_hierarchy_dual_switcher_route", "dual_switcher_selection_facts", "classified_mac_ui_hierarchy_dual_switcher_route", Effect::Pure, classify_dual_switcher),
        Chip::new("decide_mac_ui_hierarchy_dual_switcher_route", "classified_mac_ui_hierarchy_dual_switcher_route", "dual_switcher_route_action", Effect::Pure, decide_dual_switcher),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_ui_hierarchy_four_corner_capsule_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_ui_hierarchy.four_corner_capsule.chips", "stage_corner_interaction", "stage_corner_layout_plan", [
        Chip::new("classify_mac_ui_hierarchy_four_corner_capsule", "stage_corner_interaction", "classified_mac_ui_hierarchy_four_corner_capsule", Effect::Pure, resolve_active_stage_corner),
        Chip::new("decide_mac_ui_hierarchy_four_corner_capsule", "classified_mac_ui_hierarchy_four_corner_capsule", "stage_corner_layout_plan", Effect::Pure, compute_inward_corner_popover),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_ui_hierarchy_input_corner_tab_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_ui_hierarchy.input_corner_tab.chips", "input_corner_tab_request", "input_corner_tab_plan", [
        Chip::new("classify_mac_ui_hierarchy_input_corner_tab", "input_corner_tab_request", "classified_mac_ui_hierarchy_input_corner_tab", Effect::Pure, normalize_input_corner_tab),
        Chip::new("decide_mac_ui_hierarchy_input_corner_tab", "classified_mac_ui_hierarchy_input_corner_tab", "input_corner_tab_plan", Effect::Pure, decide_input_corner_tab),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_workbench_tab_close_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_workbench.tab_close.chips", "workbench_tab_close_facts", "workbench_tab_close_action", [
        Chip::new("classify_mac_workbench_tab_close", "workbench_tab_close_facts", "classified_mac_workbench_tab_close", Effect::Pure, classify_workbench_tab_close),
        Chip::new("decide_mac_workbench_tab_close", "classified_mac_workbench_tab_close", "workbench_tab_close_action", Effect::Pure, decide_workbench_tab_close),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_workbench_connection_open_route_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_workbench.connection_open_route.chips", "workbench_connection_open_facts", "workbench_connection_open_action", [
        Chip::new("classify_mac_workbench_connection_open_route", "workbench_connection_open_facts", "classified_mac_workbench_connection_open_route", Effect::Pure, classify_workbench_conn_open),
        Chip::new("decide_mac_workbench_connection_open_route", "classified_mac_workbench_connection_open_route", "workbench_connection_open_action", Effect::Pure, decide_workbench_conn_open),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_workbench_tiled_sync_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_workbench.tiled_sync.chips", "workbench_tiled_sync_facts", "workbench_tiled_sync_action", [
        Chip::new("classify_mac_workbench_tiled_sync", "workbench_tiled_sync_facts", "classified_mac_workbench_tiled_sync", Effect::Pure, classify_workbench_tiled_sync),
        Chip::new("decide_mac_workbench_tiled_sync", "classified_mac_workbench_tiled_sync", "workbench_tiled_sync_action", Effect::Pure, decide_workbench_tiled_sync),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_workbench_target_resolve_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_workbench.target_resolve.chips", "workbench_tab_target_facts", "workbench_tab_target_source", [
        Chip::new("classify_mac_workbench_target_resolve", "workbench_tab_target_facts", "classified_mac_workbench_target_resolve", Effect::Pure, classify_workbench_target_resolve),
        Chip::new("decide_mac_workbench_target_resolve", "classified_mac_workbench_target_resolve", "workbench_tab_target_source", Effect::Pure, decide_workbench_target_resolve),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_workbench_app_tab_lifecycle_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_workbench.app_tab_lifecycle.chips", "app_tab_lifecycle_facts", "app_tab_lifecycle_plan", [
        Chip::new("classify_mac_workbench_app_tab_lifecycle", "app_tab_lifecycle_facts", "classified_mac_workbench_app_tab_lifecycle", Effect::Pure, classify_app_tab_lifecycle),
        Chip::new("decide_mac_workbench_app_tab_lifecycle", "classified_mac_workbench_app_tab_lifecycle", "app_tab_lifecycle_plan", Effect::Pure, decide_app_tab_lifecycle),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_workbench_pane_mutation_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_workbench.pane_mutation.chips", "pane_mutation_facts", "pane_mutation_action", [
        Chip::new("classify_mac_workbench_pane_mutation", "pane_mutation_facts", "classified_mac_workbench_pane_mutation", Effect::Pure, classify_pane_mutation),
        Chip::new("decide_mac_workbench_pane_mutation", "classified_mac_workbench_pane_mutation", "pane_mutation_action", Effect::Pure, decide_pane_mutation),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_workbench_pane_split_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_workbench.pane_split.chips", "pane_split_facts", "pane_split_plan", [
        Chip::new("classify_mac_workbench_pane_split", "pane_split_facts", "classified_mac_workbench_pane_split", Effect::Pure, classify_pane_split),
        Chip::new("decide_mac_workbench_pane_split", "classified_mac_workbench_pane_split", "pane_split_plan", Effect::Pure, decide_pane_split),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_workbench_tab_move_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_workbench.tab_move.chips", "tab_move_facts", "tab_move_plan", [
        Chip::new("classify_mac_workbench_tab_move", "tab_move_facts", "classified_mac_workbench_tab_move", Effect::Pure, classify_tab_move),
        Chip::new("decide_mac_workbench_tab_move", "classified_mac_workbench_tab_move", "tab_move_plan", Effect::Pure, decide_tab_move),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_workspace_store_tree_upgrade_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_workspace_store.tree_upgrade.chips", "mac_workspace_tree_upgrade_facts", "mac_workspace_tree_upgrade_plan", [
        Chip::new("classify_mac_workspace_store_tree_upgrade", "mac_workspace_tree_upgrade_facts", "classified_mac_workspace_store_tree_upgrade", Effect::Pure, classify_workspace_tree_upgrade),
        Chip::new("decide_mac_workspace_store_tree_upgrade", "classified_mac_workspace_store_tree_upgrade", "mac_workspace_tree_upgrade_plan", Effect::Pure, decide_workspace_tree_upgrade),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_workspace_store_tab_creation_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_workspace_store.tab_creation.chips", "mac_workspace_tab_creation_facts", "mac_workspace_tab_creation_plan", [
        Chip::new("classify_mac_workspace_store_tab_creation", "mac_workspace_tab_creation_facts", "classified_mac_workspace_store_tab_creation", Effect::Pure, classify_workspace_tab_creation),
        Chip::new("decide_mac_workspace_store_tab_creation", "classified_mac_workspace_store_tab_creation", "mac_workspace_tab_creation_plan", Effect::Pure, decide_workspace_tab_creation),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_workspace_store_tab_open_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_workspace_store.tab_open.chips", "mac_workspace_tab_open_facts", "mac_workspace_tab_open_plan", [
        Chip::new("classify_mac_workspace_store_tab_open", "mac_workspace_tab_open_facts", "classified_mac_workspace_store_tab_open", Effect::Pure, classify_workspace_tab_open),
        Chip::new("decide_mac_workspace_store_tab_open", "classified_mac_workspace_store_tab_open", "mac_workspace_tab_open_plan", Effect::Pure, decide_workspace_tab_open),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_workspace_store_tab_close_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_workspace_store.tab_close.chips", "mac_workspace_store_tab_close_facts", "mac_workspace_store_tab_close_action", [
        Chip::new("classify_mac_workspace_store_tab_close", "mac_workspace_store_tab_close_facts", "classified_mac_workspace_store_tab_close", Effect::Pure, classify_workspace_tab_close),
        Chip::new("decide_mac_workspace_store_tab_close", "classified_mac_workspace_store_tab_close", "mac_workspace_store_tab_close_action", Effect::Pure, decide_workspace_tab_close),
    ])
}

fn mac_request_to_value(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    Ok(json!({"table": r.table, "input": r.input}))
}
#[compile_chips(typed)]
pub fn mac_mac_rule_exact_strict_null_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_rule.exact_strict_null.chips", "mac_rule_exact_strict_null_request", "mac_rule_exact_strict_null_row", [
        Chip::new("to_value_decide_mac_rule_exact_strict_null", "mac_rule_exact_strict_null_request", "mac_rule_exact_strict_null_request_value", Effect::Pure, mac_request_to_value),
        Chip::new("decide_mac_rule_exact_strict_null", "mac_rule_exact_strict_null_request_value", "mac_rule_exact_strict_null_row", Effect::Pure, decide_mac_exact_strict_null),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_rule_numeric_range_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_rule.numeric_range.chips", "mac_rule_numeric_range_request", "mac_rule_numeric_range_row", [
        Chip::new("to_value_decide_mac_rule_numeric_range", "mac_rule_numeric_range_request", "mac_rule_numeric_range_request_value", Effect::Pure, mac_request_to_value),
        Chip::new("decide_mac_rule_numeric_range", "mac_rule_numeric_range_request_value", "mac_rule_numeric_range_row", Effect::Pure, decide_mac_numeric_range),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_display_preset_parse_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_display.preset_parse.chips", "mac_display_preset_parse_request", "mac_display_preset_parse_result", [
        Chip::new("to_value_parse_mac_display_preset", "mac_display_preset_parse_request", "mac_display_preset_parse_request_value", Effect::Pure, mac_request_to_value),
        Chip::new("parse_mac_display_preset", "mac_display_preset_parse_request_value", "mac_display_preset_parse_result", Effect::Pure, parse_display_preset),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_display_recommend_layout_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_display.recommend_layout.chips", "mac_display_recommend_layout_request", "mac_display_recommend_layout_result", [
        Chip::new("to_value_recommend_mac_display_layout", "mac_display_recommend_layout_request", "mac_display_recommend_layout_request_value", Effect::Pure, mac_request_to_value),
        Chip::new("recommend_mac_display_layout", "mac_display_recommend_layout_request_value", "mac_display_recommend_layout_result", Effect::Pure, recommend_display_pane_layout),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_display_projection_plan_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_display.projection_plan.chips", "mac_display_projection_plan_request", "mac_display_projection_plan_result", [
        Chip::new("to_value_build_mac_display_projection_plan", "mac_display_projection_plan_request", "mac_display_projection_plan_request_value", Effect::Pure, mac_request_to_value),
        Chip::new("build_mac_display_projection_plan", "mac_display_projection_plan_request_value", "mac_display_projection_plan_result", Effect::Pure, build_display_projection_plan),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_display_window_action_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_display.window_action.chips", "mac_display_window_action_request", "mac_display_window_action_result", [
        Chip::new("to_value_resolve_mac_display_window_action", "mac_display_window_action_request", "mac_display_window_action_request_value", Effect::Pure, mac_request_to_value),
        Chip::new("resolve_mac_display_window_action", "mac_display_window_action_request_value", "mac_display_window_action_result", Effect::Pure, resolve_display_window_action),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_display_collapsed_pill_bounds_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_display.collapsed_pill_bounds.chips", "mac_display_collapsed_pill_bounds_request", "mac_display_collapsed_pill_bounds_result", [
        Chip::new("to_value_compute_mac_collapsed_pill_bounds", "mac_display_collapsed_pill_bounds_request", "mac_display_collapsed_pill_bounds_request_value", Effect::Pure, mac_request_to_value),
        Chip::new("compute_mac_collapsed_pill_bounds", "mac_display_collapsed_pill_bounds_request_value", "mac_display_collapsed_pill_bounds_result", Effect::Pure, compute_collapsed_pill_bounds),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_pane_drop_zone_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_pane.drop_zone.chips", "mac_pane_drop_zone_request", "mac_pane_drop_zone_result", [
        Chip::new("to_value_resolve_mac_pane_drop_zone", "mac_pane_drop_zone_request", "mac_pane_drop_zone_request_value", Effect::Pure, mac_request_to_value),
        Chip::new("resolve_mac_pane_drop_zone", "mac_pane_drop_zone_request_value", "mac_pane_drop_zone_result", Effect::Pure, resolve_pane_drop_zone),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_pane_drop_preview_style_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_pane.drop_preview_style.chips", "mac_pane_drop_preview_style_request", "mac_pane_drop_preview_style_result", [
        Chip::new("to_value_resolve_mac_pane_drop_preview_style", "mac_pane_drop_preview_style_request", "mac_pane_drop_preview_style_request_value", Effect::Pure, mac_request_to_value),
        Chip::new("resolve_mac_pane_drop_preview_style", "mac_pane_drop_preview_style_request_value", "mac_pane_drop_preview_style_result", Effect::Pure, resolve_pane_drop_preview),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_pane_layout_rects_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_pane.layout_rects.chips", "mac_pane_layout_rects_request", "mac_pane_layout_rects_result", [
        Chip::new("to_value_compute_mac_pane_layout_rects", "mac_pane_layout_rects_request", "mac_pane_layout_rects_request_value", Effect::Pure, mac_request_to_value),
        Chip::new("compute_mac_pane_layout_rects", "mac_pane_layout_rects_request_value", "mac_pane_layout_rects_result", Effect::Pure, compute_pane_layout_rects),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_floating_orientation_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_floating.orientation.chips", "mac_floating_orientation_request", "mac_floating_orientation_result", [
        Chip::new("to_value_classify_mac_floating_orientation", "mac_floating_orientation_request", "mac_floating_orientation_request_value", Effect::Pure, mac_request_to_value),
        Chip::new("classify_mac_floating_orientation", "mac_floating_orientation_request_value", "mac_floating_orientation_result", Effect::Pure, classify_floating_orientation_chip),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_floating_format_label_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_floating.format_label.chips", "mac_floating_format_label_request", "mac_floating_format_label_result", [
        Chip::new("to_value_format_mac_floating_label", "mac_floating_format_label_request", "mac_floating_format_label_request_value", Effect::Pure, mac_request_to_value),
        Chip::new("format_mac_floating_label", "mac_floating_format_label_request_value", "mac_floating_format_label_result", Effect::Pure, format_floating_label_chip),
    ])
}
#[compile_chips(typed)]
pub fn mac_mac_floating_aspect_resolve_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_floating.aspect_resolve.chips", "mac_floating_aspect_resolve_request", "mac_floating_aspect_resolve_result", [
        Chip::new("to_value_resolve_mac_floating_aspect", "mac_floating_aspect_resolve_request", "mac_floating_aspect_resolve_request_value", Effect::Pure, mac_request_to_value),
        Chip::new("resolve_mac_floating_aspect", "mac_floating_aspect_resolve_request_value", "mac_floating_aspect_resolve_result", Effect::Pure, resolve_floating_aspect_chip),
    ])
}

fn prepare_mac_panel_screenshot_transition(_: &MacColdPolicy, r: MacValueRequest) -> Result<Value, String> {
    let state = js(&r.input, "state");
    let action = js(&r.input, "action");
    let rows = r.table.as_array().cloned().unwrap_or_default();
    let matched = rows.iter().find(|row| {
        logic::and(cmp::eq(js(row, "from").as_str(), state.as_str()), cmp::eq(js(row, "on").as_str(), action.as_str()))
    });
    let next_state = matched.map(|row| js(row, "to").to_string());
    Ok(json!({"table": r.table, "matched": next_state.is_some(), "state": next_state}))
}
fn finalize_mac_panel_screenshot_transition(_: &MacColdPolicy, f: Value) -> Result<Value, String> {
    Ok(json!({"matched": f["matched"], "state": f["state"]}))
}

#[compile_chips(typed)]
pub fn mac_panel_screenshot_transition_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_panel_screenshot.transition", "mac_panel_screenshot_request", "mac_panel_screenshot_state", [
        Chip::new("select_mac_panel_screenshot_transition", "mac_panel_screenshot_request", "mac_panel_screenshot_row", Effect::Pure, prepare_mac_panel_screenshot_transition),
        Chip::new("resolve_mac_panel_screenshot_state", "mac_panel_screenshot_row", "mac_panel_screenshot_state", Effect::Pure, finalize_mac_panel_screenshot_transition),
    ])
}

fn mac_app_mode_obj(state: &Value) -> serde_json::Map<String, Value> {
    let mut out = state.as_object().cloned().unwrap_or_default();
    out.remove("state");
    out
}

fn mac_app_mode_result(out: serde_json::Map<String, Value>, matched: bool) -> Value {
    json!({"matched": matched, "next": Value::Object(out)})
}

fn mac_app_mode_reset(mode: &str) -> Value {
    json!({
        "mode": mode,
        "draftAppIds": [],
        "previewTargets": [],
        "previewSlots": [],
        "returnState": {"mode": mode, "slots": []},
    })
}

fn mac_app_mode_transition(request: Value) -> Value {
    let state = request.get("state").cloned().unwrap_or(Value::Null);
    let action = request.get("action").cloned().unwrap_or(Value::Null);
    let mode = js(&state, "mode");
    let at = js(&action, "type");
    let mut out = mac_app_mode_obj(&state);
    let open = (at == "OPEN_PICKER").then(|| {
        let from_layout = mode == "LayoutPreview";
        let return_state = from_layout.then(|| state.get("returnState").cloned().unwrap_or(Value::Null))
            .unwrap_or_else(|| json!({"mode": js(&action, "currentMode"), "slots": action.get("currentSlots").cloned().unwrap_or(json!([]))}));
        let preview_targets = state.get("previewTargets").and_then(Value::as_array).cloned().unwrap_or_default();
        let draft = (from_layout && !preview_targets.is_empty()).then(|| {
            Value::Array(preview_targets.iter().map(|t| json!(js(t, "streamTargetId"))).collect())
        }).unwrap_or_else(|| {
            let selected = action.get("currentSelectedIds").and_then(Value::as_array).cloned().unwrap_or_default();
            Value::Array(selected.into_iter().take(8).collect())
        });
        out.insert("mode".into(), json!("AppPickerOpen"));
        out.insert("draftAppIds".into(), draft);
        out.insert("returnState".into(), return_state);
        mac_app_mode_result(out.clone(), true)
    });
    let toggle = (at == "TOGGLE_DRAFT_APP" && mode == "AppPickerOpen").then(|| {
        let target = js(&action, "targetId").to_string();
        let draft = out.get("draftAppIds").and_then(Value::as_array).cloned().unwrap_or_default();
        let exists = draft.iter().any(|v| v.as_str() == Some(target.as_str()));
        let next = exists.then(|| draft.iter().filter(|v| v.as_str() != Some(target.as_str())).cloned().collect::<Vec<_>>())
            .unwrap_or_else(|| {
                let mut items = draft.clone();
                items.push(json!(target));
                items.into_iter().take(8).collect()
            });
        out.insert("draftAppIds".into(), Value::Array(next));
        mac_app_mode_result(out.clone(), true)
    });
    let close = (at == "CANCEL_PICKER" && mode == "AppPickerOpen" || at == "EXIT_LAYOUT_PREVIEW" && mode == "LayoutPreview").then(|| {
        let to = state.get("returnState").and_then(|r| r.get("mode")).and_then(Value::as_str).unwrap_or("DesktopStreaming").to_string();
        let return_state = state.get("returnState").cloned().unwrap_or(Value::Null);
        let mut next = serde_json::Map::new();
        next.insert("mode".into(), json!(to));
        next.insert("draftAppIds".into(), json!([]));
        next.insert("previewTargets".into(), json!([]));
        next.insert("previewSlots".into(), json!([]));
        next.insert("returnState".into(), return_state);
        mac_app_mode_result(next, true)
    });
    let layout = (at == "ENTER_LAYOUT_PREVIEW").then(|| {
        let targets = action.get("targets").and_then(Value::as_array).cloned().unwrap_or_default();
        let has_targets = !targets.is_empty();
        out.insert("mode".into(), json!("LayoutPreview"));
        out.insert("draftAppIds".into(), Value::Array(targets.iter().map(|t| json!(js(t, "streamTargetId"))).collect()));
        out.insert("previewTargets".into(), Value::Array(targets));
        out.insert("previewSlots".into(), action.get("slots").cloned().unwrap_or(json!([])));
        mac_app_mode_result(out.clone(), has_targets)
    });
    let commit = (at == "COMMIT_APP_STREAM").then(|| mac_app_mode_result(mac_app_mode_reset("AppStreaming").as_object().cloned().unwrap_or_default(), true));
    let desktop = (at == "SWITCH_TO_DESKTOP").then(|| mac_app_mode_result(mac_app_mode_reset("DesktopStreaming").as_object().cloned().unwrap_or_default(), true));
    let enter_adjust = (at == "ENTER_PANEL_ADJUST" && mode == "AppStreaming").then(|| {
        out.insert("mode".into(), json!("PanelAdjust"));
        mac_app_mode_result(out.clone(), true)
    });
    let exit_adjust = (at == "EXIT_PANEL_ADJUST" && mode == "PanelAdjust").then(|| {
        out.insert("mode".into(), json!("AppStreaming"));
        mac_app_mode_result(out.clone(), true)
    });
    let sync = (at == "SYNC_EXTERNAL_MODE" && (mode == "DesktopStreaming" || mode == "AppStreaming")).then(|| {
        let target = jb(&action, "isAppMode").then_some("AppStreaming").unwrap_or("DesktopStreaming");
        let changed = mode != target;
        out.insert("mode".into(), json!(target));
        out.insert("returnState".into(), json!({"mode": target, "slots": []}));
        mac_app_mode_result(out.clone(), changed)
    });
    layout.or(commit).or(desktop).or(open).or(toggle).or(close).or(enter_adjust).or(exit_adjust).or(sync)
        .unwrap_or_else(|| mac_app_mode_result(mac_app_mode_obj(&state), false))
}

fn mac_app_mode_enabled_ops(request: Value) -> Value {
    let table = request.get("table").and_then(Value::as_array).cloned().unwrap_or_default();
    let state = request.get("state").cloned().unwrap_or(Value::Null);
    let mode = js(&state, "mode");
    Value::Array(table.iter().map(|row| {
        let allowed = row.get("allowedStates").cloned().unwrap_or(Value::Null);
        let allowed_ok = allowed.as_str().map(|s| s == "*").unwrap_or(false)
            || allowed.as_array().map(|items| items.iter().any(|v| v.as_str() == Some(mode.as_str()))).unwrap_or(false);
        allowed_ok.then(|| json!({"op": js(row, "op"), "enabled": true}))
            .unwrap_or_else(|| json!({"op": js(row, "op"), "enabled": false, "reason": js(row, "disabledReason")}))
    }).collect())
}

#[compile_chips(typed)]
pub fn mac_app_stream_mode_transition_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_app_stream_mode.transition.chips", "mac_app_stream_mode_request", "mac_app_stream_mode_state", [
        Chip::new("mac_app_stream_mode.classify", "mac_app_stream_mode_request", "mac_app_stream_mode_classified", Effect::Pure, |_: &MacColdPolicy, r: MacValueRequest| Ok(r)),
        Chip::new("mac_app_stream_mode.decide", "mac_app_stream_mode_classified", "mac_app_stream_mode_state", Effect::Pure, |_: &MacColdPolicy, r: MacValueRequest| Ok(mac_app_mode_transition(r.input))),
    ])
}

#[compile_chips(typed)]
pub fn mac_app_stream_mode_enabled_ops_chips() -> impl CompositeChip<MacColdPolicy, MacValueRequest, Value> {
    StaticChain::bind_chips("mac_app_stream_mode.enabled_ops.chips", "mac_app_stream_mode_ops_request", "mac_app_stream_mode_ops", [
        Chip::new("mac_app_stream_mode_ops.classify", "mac_app_stream_mode_ops_request", "mac_app_stream_mode_ops_classified", Effect::Pure, |_: &MacColdPolicy, r: MacValueRequest| Ok(r)),
        Chip::new("mac_app_stream_mode_ops.decide", "mac_app_stream_mode_ops_classified", "mac_app_stream_mode_ops", Effect::Pure, |_: &MacColdPolicy, r: MacValueRequest| Ok(mac_app_mode_enabled_ops(r.input))),
    ])
}
