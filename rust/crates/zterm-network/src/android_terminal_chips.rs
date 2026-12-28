// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure Android terminal / remote-window frontend decision circuits.
//!
//! Migrated from the eleven Android terminal and remote-window operator files.
//! Cold tables flow through requests; production code uses zero handwritten
//! conditional branching.

use zterm_chip_wrapper::zterm_chips_linear;
use crate::chip_decide::classify_value;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::lut;
use pipeline_runtime::operators::mux;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, Copy, Default)]
pub struct AndroidTerminalColdPolicy;

pub const DEFAULT_ANDROID_TERMINAL_COLD_POLICY: AndroidTerminalColdPolicy = AndroidTerminalColdPolicy;

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TerminalValueRequest {
    #[serde(default)]
    pub table: Value,
    #[serde(default)]
    pub input: Value,
}

fn jb(v: &Value, k: &str) -> bool { v.get(k).and_then(Value::as_bool).unwrap_or(false) }
fn ob(v: &Value, k: &str) -> Option<bool> { v.get(k).and_then(Value::as_bool) }
fn ji(v: &Value, k: &str) -> i64 { v.get(k).and_then(Value::as_f64).unwrap_or(0.0).floor() as i64 }
fn oi(v: &Value, k: &str) -> Option<i64> { v.get(k).and_then(Value::as_f64).map(|x| x.floor() as i64) }
fn jf(v: &Value, k: &str) -> f64 { v.get(k).and_then(Value::as_f64).unwrap_or(0.0) }
fn of(v: &Value, k: &str) -> Option<f64> { v.get(k).and_then(Value::as_f64) }
fn js(v: &Value, k: &str) -> String { v.get(k).and_then(Value::as_str).unwrap_or("").to_string() }
fn os(v: &Value, k: &str) -> Option<String> { v.get(k).and_then(Value::as_str).map(str::to_string) }
fn arr<'a>(v: &'a Value, k: &str) -> &'a [Value] { v.get(k).and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]) }
fn table_of(f: &Value) -> Vec<Value> { f.get("table").and_then(Value::as_array).cloned().unwrap_or_default() }
fn pick_facts(table: &[Value], facts: &Value) -> Result<Value, String> {
    let entries: Vec<(String, Value)> = facts
        .as_object()
        .map(|m| m.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
        .unwrap_or_default();
    let pred = |row: &Value| entries.iter().all(|(k, v)| row.get(k).map_or(true, |rv| rv == v));
    lut::lookup_unique(table, pred).cloned().map_err(|e| e.to_string())
}
fn key_object(f: &Value, keys: &[&str]) -> Value {
    Value::Object(keys.iter().map(|k| ((*k).to_string(), f.get(*k).cloned().unwrap_or(Value::Null))).collect())
}
fn pick_fields(f: &Value, keys: &[&str]) -> Result<Value, String> {
    pick_facts(&table_of(f), &key_object(f, keys))
}
fn pick_ctx_fields(f: &Value, keys: &[&str]) -> Result<Value, String> {
    pick_facts(&ctx_rows(&f["table"]), &key_object(f, keys))
}
fn pick_rules_fields(f: &Value, keys: &[&str]) -> Result<Value, String> {
    let rules = f["table"].get("rules").and_then(Value::as_array).cloned().unwrap_or_default();
    pick_facts(&rules, &key_object(f, keys))
}
macro_rules! terminal_decide_field {
    ($name:ident, $field:literal, [$($key:literal),* $(,)?]) => {
        fn $name(_: &AndroidTerminalColdPolicy, f: Value) -> Result<Value, String> {
            let row = pick_fields(&f, &[$($key),*])?;
            Ok(row[$field].clone())
        }
    };
}
macro_rules! terminal_decide_ctx_field {
    ($name:ident, $field:literal, [$($key:literal),* $(,)?]) => {
        fn $name(_: &AndroidTerminalColdPolicy, f: Value) -> Result<Value, String> {
            let row = pick_ctx_fields(&f, &[$($key),*])?;
            Ok(row[$field].clone())
        }
    };
}
macro_rules! terminal_decide_rules_field {
    ($name:ident, $field:literal, [$($key:literal),* $(,)?]) => {
        fn $name(_: &AndroidTerminalColdPolicy, f: Value) -> Result<Value, String> {
            let row = pick_rules_fields(&f, &[$($key),*])?;
            Ok(row[$field].clone())
        }
    };
}
macro_rules! terminal_decide_with {
    ($name:ident, [$($key:literal),* $(,)?], $compute:ident) => {
        fn $name(_: &AndroidTerminalColdPolicy, f: Value) -> Result<Value, String> {
            let row = pick_fields(&f, &[$($key),*])?;
            Ok($compute(&row, &f))
        }
    };
}
macro_rules! terminal_decide_projection {
    ($name:ident, [$($key:literal),* $(,)?], [$($row_key:literal),* $(,)?], [$($input_key:literal),* $(,)?]) => {
        fn $name(_: &AndroidTerminalColdPolicy, f: Value) -> Result<Value, String> {
            let row = pick_fields(&f, &[$($key),*])?;
            let mut out = serde_json::Map::new();
            $(out.insert($row_key.to_string(), row[$row_key].clone());)*
            $(out.insert($input_key.to_string(), f[$input_key].clone());)*
            Ok(Value::Object(out))
        }
    };
}
macro_rules! terminal_decide_rules_projection {
    ($name:ident, [$($key:literal),* $(,)?], [$($row_key:literal),* $(,)?], [$($input_key:literal),* $(,)?]) => {
        fn $name(_: &AndroidTerminalColdPolicy, f: Value) -> Result<Value, String> {
            let row = pick_rules_fields(&f, &[$($key),*])?;
            let mut out = serde_json::Map::new();
            $(out.insert($row_key.to_string(), row[$row_key].clone());)*
            $(out.insert($input_key.to_string(), f[$input_key].clone());)*
            Ok(Value::Object(out))
        }
    };
}
fn js_round(v: f64) -> f64 { (v + 0.5).floor() }
fn sel<T>(c: bool, a: T, b: T) -> T { c.then_some(a).unwrap_or(b) }
fn sel_lazy<T>(c: bool, a: impl FnOnce() -> T, b: impl FnOnce() -> T) -> T { mux::mux2_lazy(c, (), |_| a(), |_| b()) }
fn num_css(v: f64) -> String { sel(v.fract() == 0.0, format!("{}", v as i64), format!("{}", v)) }
fn num_label(n: f64) -> String { num_css(n) }
fn nonempty(s: &str) -> bool { !s.is_empty() }

// --- terminal_keyboard_viewport_policy ---
classify_value!(
    AndroidTerminalColdPolicy,
    classify_shell_height,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        Ok(json!({
            "table": r.table,
            "isAndroid": jb(&i, "isAndroid"),
            "hasImeActivity": jb(&i, "terminalKeyboardRequested") || jf(&i, "keyboardInset") > 0.0,
            "keyboardViewportAlreadyResized": jb(&i, "keyboardViewportAlreadyResized"),
            "hasPositiveRawHeight": jf(&i, "rawShellHeight") > 0.0,
            "rawShellHeight": jf(&i, "rawShellHeight"),
            "stableLayoutViewportHeight": jf(&i, "stableLayoutViewportHeight"),
            "currentLayoutViewportHeight": jf(&i, "currentLayoutViewportHeight"),
        }))
    },
);

fn decide_shell_height(_: &AndroidTerminalColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_fields(&f, &["isAndroid", "hasImeActivity", "keyboardViewportAlreadyResized", "hasPositiveRawHeight"])?;
    let source = js(&row, "heightSource");
    let layout = sel(source == "stable-pre-ime", jf(&f, "stableLayoutViewportHeight"), jf(&f, "currentLayoutViewportHeight"));
    let shell = jf(&f, "rawShellHeight").max(layout);
    Ok(json!({
        "keepPreImeHeight": row["keepPreImeHeight"],
        "heightSource": row["heightSource"],
        "shellHeight": shell,
        "syncStableHeight": row["syncStableHeight"],
    }))
}

classify_value!(
    AndroidTerminalColdPolicy,
    classify_keyboard_toggle,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        Ok(json!({
            "table": r.table,
            "isAndroid": jb(&i, "isAndroid"),
            "androidKeyboardVisible": jb(&i, "androidKeyboardVisible"),
            "nonAndroidKeyboardActive": jb(&i, "terminalKeyboardRequested") || jf(&i, "keyboardInset") > 0.0,
            "quickBarEditorFocused": jb(&i, "quickBarEditorFocused"),
        }))
    },
);

fn keyboard_toggle_output(row: &Value, f: &Value) -> Value {
    let focused = jb(f, "quickBarEditorFocused");
    json!({
        "action": row["action"],
        "nextRequested": row["nextRequested"],
        "blurQuickBarFirst": focused,
        "clearAndroidEditorActive": focused && jb(f, "isAndroid"),
    })
}
terminal_decide_with!(decide_keyboard_toggle, ["isAndroid", "androidKeyboardVisible", "nonAndroidKeyboardActive"], keyboard_toggle_output);

classify_value!(
    AndroidTerminalColdPolicy,
    classify_ime_emit,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        Ok(json!({
            "table": r.table,
            "hasActiveSession": jb(&i, "hasActiveSession"),
            "hasNonEmptyData": jf(&i, "payloadByteCount") > 0.0,
            "quickBarEditorFocused": jb(&i, "quickBarEditorFocused"),
        }))
    },
);

terminal_decide_projection!(decide_ime_emit, ["hasActiveSession", "hasNonEmptyData", "quickBarEditorFocused"], ["shouldEmit", "dropReason"], []);

classify_value!(
    AndroidTerminalColdPolicy,
    classify_ime_key_route,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        Ok(json!({
            "table": r.table,
            "sessionEligible": !jb(&i, "disposed") && !jb(&i, "quickBarEditorFocused") && (jb(&i, "hasActiveSession") || jb(&i, "hasRemoteWindowInputContext")),
            "hasRemoteWindowInputContext": jb(&i, "hasRemoteWindowInputContext"),
            "metaKey": jb(&i, "metaKey"),
            "hasCtrlChord": jb(&i, "hasCtrlChord"),
            "hasTerminalKeySequence": jb(&i, "hasTerminalKeySequence"),
        }))
    },
);

terminal_decide_field!(decide_ime_key_route, "action", ["sessionEligible", "hasRemoteWindowInputContext", "metaKey", "hasCtrlChord", "hasTerminalKeySequence"]);


// --- terminal_quickbar_policy ---
classify_value!(
    AndroidTerminalColdPolicy,
    classify_quickbar_surface,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let mode = js(&i, "shellMode");
        let shell_collapsed = !jb(&i, "cornerDocked")
            && (mode == "floating-collapsed" || jb(&i, "collapsed"))
            && !jb(&i, "floatingMenuOpen") && !jb(&i, "editorOpen") && !jb(&i, "shortcutEditorOpen");
        Ok(json!({
            "table": r.table,
            "remoteWindowMode": jb(&i, "remoteWindowMode"),
            "isInlineMode": mode == "inline",
            "shellCollapsed": shell_collapsed,
            "floatingMenuOpen": jb(&i, "floatingMenuOpen"),
        }))
    },
);

fn decide_quickbar_surface(_: &AndroidTerminalColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_fields(&f, &["remoteWindowMode", "isInlineMode", "shellCollapsed", "floatingMenuOpen"])?;
    let collapsed = jb(&f, "shellCollapsed");
    let floating = jb(&f, "floatingMenuOpen");
    Ok(json!({
        "mode": row["mode"],
        "shellCollapsed": collapsed,
        "surfaceAttr": sel(collapsed || floating, "transparent", "expanded"),
        "showInlineRows": row["showInlineRows"],
        "showCollapsedReveal": row["showCollapsedReveal"],
    }))
}

classify_value!(
    AndroidTerminalColdPolicy,
    classify_quickbar_draft,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let prev = i.get("previousSessionId").cloned().unwrap_or(Value::Null);
        let next = i.get("nextSessionId").cloned().unwrap_or(Value::Null);
        let persisted_eq = os(&i, "nextPersistedValue").unwrap_or_default() == os(&i, "currentRefValue").unwrap_or_default();
        Ok(json!({
            "table": r.table,
            "sessionChanged": prev != next,
            "preserveDirtyFocusedDraft": jb(&i, "quickInputFocused") && jb(&i, "quickInputDirty") && !persisted_eq,
            "persistedEqualsCurrentRef": persisted_eq,
        }))
    },
);

terminal_decide_field!(decide_quickbar_draft, "action", ["sessionChanged", "preserveDirtyFocusedDraft", "persistedEqualsCurrentRef"]);

classify_value!(
    AndroidTerminalColdPolicy,
    classify_quickbar_split,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let mut counts: Vec<f64> = Vec::new();
        arr(&i, "splitCountOptions").iter().filter_map(Value::as_f64).for_each(|n| {
            mux::mux2_lazy((n.is_finite() && n >= 1.0 && !counts.iter().any(|x| *x == n)), (), |_| Some( counts.push(n)), |_| None);
        });
        counts.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        Ok(json!({
            "table": r.table,
            "cornerDocked": jb(&i, "cornerDocked"),
            "splitAvailable": jb(&i, "splitAvailable"),
            "splitVisible": jb(&i, "splitVisible"),
            "currentSplitCount": jf(&i, "currentSplitCount"),
            "normalizedCounts": counts,
        }))
    },
);

fn decide_quickbar_split(_: &AndroidTerminalColdPolicy, f: Value) -> Result<Value, String> {
    let counts = f["normalizedCounts"].as_array().cloned().unwrap_or_default();
    let row = pick_facts(&table_of(&f), &json!({
        "cornerDocked": f["cornerDocked"],
        "splitAvailable": f["splitAvailable"],
        "hasCountOptions": !counts.is_empty(),
    }))?;
    let mode = js(&row, "mode");
    let current = jf(&f, "currentSplitCount");
    let actions: Vec<Value> = sel_lazy(mode == "multi-count-pills", || {
        counts.iter().map(|v| {
            let n = v.as_f64().unwrap_or(0.0);
            let label = sel(n == current, format!("{} 分屏 ✓", num_label(n)), format!("{} 分屏", num_label(n)));
            json!({"id": format!("split-count-{}", num_label(n)), "label": label, "sequence": ""})
        }).collect()
    }, || sel(mode == "binary-split-toggle",
        vec![json!({"id": "split-toggle", "label": sel(jb(&f, "splitVisible"), "关闭分屏", "开启分屏"), "sequence": ""})],
        Vec::new()));
    Ok(json!({"mode": row["mode"], "normalizedCounts": counts, "actions": actions}))
}

classify_value!(
    AndroidTerminalColdPolicy,
    classify_quickbar_attach,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let sid = os(&i, "activeSessionId").unwrap_or_default();
        Ok(json!({
            "table": r.table,
            "hasFile": jb(&i, "hasFile"),
            "hasTargetSession": !sid.is_empty(),
            "isDownloadsReveal": js(&i, "pendingMode") == "downloads-reveal",
        }))
    },
);

terminal_decide_field!(decide_quickbar_attach, "action", ["hasFile", "hasTargetSession", "isDownloadsReveal"]);

classify_value!(
    AndroidTerminalColdPolicy,
    classify_quickbar_orientation,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        Ok(json!({"table": r.table, "landscape": jb(&i, "landscape"), "cornerDocked": jb(&i, "cornerDocked")}))
    },
);

terminal_decide_projection!(decide_quickbar_row_layout, ["landscape", "cornerDocked"], ["mode", "useMergedTopScroll", "showBothTopEditors", "embedToolsInSecondRow", "compactToolRow", "hideTopKeyboard"], []);


// --- terminal_page_policy ---
fn str_truthy(v: &Value) -> bool { v.as_str().map_or(false, |s| !s.is_empty()) }
fn norm_session_ids(i: &Value) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let ids = i.get("intent").and_then(|x| x.get("sessionIds")).and_then(Value::as_array).cloned().unwrap_or_default();
    ids.iter().filter_map(Value::as_str).for_each(|raw| {
        let t = raw.trim().to_string();
        mux::mux2_lazy((!t.is_empty() && !out.contains(&t)), (), |_| Some( out.push(t)), |_| None);
    });
    out
}
classify_value!(
    AndroidTerminalColdPolicy,
    classify_pane_attach,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let ids = norm_session_ids(&i);
        let pane = i.get("intent").and_then(|x| x.get("paneId")).and_then(Value::as_str).unwrap_or("").trim().to_string();
        let nonce = i.get("intent").and_then(|x| x.get("nonce")).and_then(Value::as_f64).map(|x| x as i64);
        let applied = i.get("appliedNonce").and_then(Value::as_f64).map(|x| x as i64);
        let known: Vec<String> = arr(&i, "knownSessionIds").iter().filter_map(|v| v.as_str().map(str::to_string)).collect();
        let panes: Vec<String> = arr(&i, "workspacePaneIds").iter().filter_map(|v| v.as_str().map(str::to_string)).collect();
        Ok(json!({
            "table": r.table,
            "alreadyApplied": applied.is_some() && applied == nonce,
            "normalizedSessionIds": ids,
            "normalizedPaneId": pane,
            "validPayload": !ids.is_empty() && !pane.is_empty(),
            "paneExists": panes.iter().any(|p| *p == pane),
            "allSessionsPresent": ids.iter().all(|id| known.iter().any(|k| k == id)),
        }))
    },
);

fn pane_attach_output(row: &Value, f: &Value) -> Value {
    let disp = js(row, "disposition");
    json!({
        "disposition": row["disposition"],
        "normalizedSessionIds": f["normalizedSessionIds"],
        "normalizedPaneId": f["normalizedPaneId"],
        "markNonceApplied": disp == "reject-invalid" || disp == "reject-missing-pane" || disp == "attach",
    })
}
terminal_decide_with!(decide_pane_attach, ["alreadyApplied", "validPayload", "paneExists", "allSessionsPresent"], pane_attach_output);

classify_value!(
    AndroidTerminalColdPolicy,
    classify_tab_swipe,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let direction = js(&i, "direction");
        let open_drawer = jb(&i, "sessionDrawerGestureEnabled") && direction == "previous";
        let all: Vec<Value> = arr(&i, "allSessions").to_vec();
        let active_entries: Vec<Value> = arr(&i, "activePaneSessionIds").iter().filter_map(|idv| {
            let id = idv.as_str()?;
            all.iter().find(|s| s.get("id").and_then(Value::as_str) == Some(id)).cloned()
        }).collect();
        let scoped: Vec<Value> = sel(jb(&i, "splitActive"), active_entries, all);
        let sid = js(&i, "sessionId");
        let cur = scoped.iter().position(|s| s.get("id").and_then(Value::as_str) == Some(sid.as_str()));
        let step = sel(direction == "previous", -1i64, 1i64);
        let target: Option<String> = mux::mux2_lazy((!open_drawer), (), |_| Some( cur.and_then(|idx| {
            let next = idx as i64 + step;
            mux::mux2_lazy((next >= 0 && (next as usize) < scoped.len()), (), |_| Some( scoped[next as usize].get("id").and_then(Value::as_str).map(str::to_string)), |_| None).flatten()
        }).filter(|id| *id != sid)), |_| None).flatten();
        Ok(json!({"table": r.table, "openDrawerOnPrevious": open_drawer, "targetSessionId": target}))
    },
);

fn decide_tab_swipe(_: &AndroidTerminalColdPolicy, f: Value) -> Result<Value, String> {
    let target = f.get("targetSessionId").cloned().unwrap_or(Value::Null);
    let has_target = target.as_str().map_or(false, |s| !s.is_empty());
    let row = pick_facts(&table_of(&f), &json!({
        "openDrawerOnPrevious": f["openDrawerOnPrevious"],
        "hasTargetSession": has_target,
    }))?;
    let action = js(&row, "action");
    Ok(json!({"action": row["action"], "targetSessionId": sel(action == "switch-pane-tab", target, Value::Null)}))
}

fn split_leaves(node: &Value) -> Vec<Value> {
    let is_leaf = node.get("type").and_then(Value::as_str) == Some("leaf");
    mux::mux_opt_lazy(mux::mux2_lazy(is_leaf, (), |_| Some( vec![node.clone()]), |_| None), |value| value, || {
        let mut out = Vec::new();
        node.get("first").map(|first| out.extend(split_leaves(first)));
        node.get("second").map(|second| out.extend(split_leaves(second)));
        out
    })
}
fn split_leaf_pane_id(node: &Value) -> Option<&str> { node.get("pane")?.get("id")?.as_str() }
fn close_split_node(node: &Value, pane_id: &str) -> (Option<Value>, bool) {
    let is_leaf = node.get("type").and_then(Value::as_str) == Some("leaf");
    let leaf_result: (Option<Value>, bool) = sel(split_leaf_pane_id(node) == Some(pane_id), (None, true), (Some(node.clone()), false));
    mux::mux_opt_lazy(is_leaf.then_some(leaf_result), |value| value, || {
        let first = node.get("first").cloned().unwrap_or(Value::Null);
        let (nf, rf) = close_split_node(&first, pane_id);
        mux::mux_opt_lazy(mux::mux2_lazy(rf, (), |_| Some( {
            let modified = nf.map(|v| { let mut n = node.clone(); n["first"] = v; n });
            (modified.or(node.get("second").cloned()), true)
        }), |_| None), |value| value, || {
            let second = node.get("second").cloned().unwrap_or(Value::Null);
            let (ns, rs) = close_split_node(&second, pane_id);
            let modified = ns.map(|v| { let mut n = node.clone(); n["second"] = v; n });
            mux::mux2_lazy(rs, (), |_| (modified.or(node.get("first").cloned()), true), |_| (Some(node.clone()), false))
        })
    })
}
fn split_node_at(node: &Value, pane_id: &str, new_pane: &Value, counter: &mut i64) -> (Value, bool) {
    let is_leaf = node.get("type").and_then(Value::as_str) == Some("leaf");
    mux::mux_opt_lazy(mux::mux2_lazy(is_leaf, (), |_| Some( {
        sel_lazy(split_leaf_pane_id(node) == Some(pane_id), || {
            *counter += 1;
            let leaf = json!({"id": format!("leaf-{}", new_pane.get("id").and_then(Value::as_str).unwrap_or("pane")), "type": "leaf", "pane": new_pane});
            let split = json!({"id": format!("split-{}", counter), "type": "split", "direction": "row", "ratio": 0.5, "first": node, "second": leaf});
            (split, true)
        }, || (node.clone(), false))
    }), |_| None), |value| value, || {
        let first = node.get("first").cloned().unwrap_or(Value::Null);
        let (nf, changed) = split_node_at(&first, pane_id, new_pane, counter);
        mux::mux_opt_lazy(mux::mux2_lazy(changed, (), |_| Some( { let mut n = node.clone(); n["first"] = nf; (n, true) }), |_| None), |value| value, || {
            let second = node.get("second").cloned().unwrap_or(Value::Null);
            let (ns, c2) = split_node_at(&second, pane_id, new_pane, counter);
            mux::mux2_lazy(c2, (), |_| { let mut n = node.clone(); n["second"] = ns; (n, true) }, |_| (node.clone(), false))
        })
    })
}
fn project_tree(node: &Value, panes: &[Value]) -> Value {
    let is_leaf = node.get("type").and_then(Value::as_str) == Some("leaf");
    mux::mux_opt_lazy(mux::mux2_lazy(is_leaf, (), |_| Some( {
        let id = node.get("pane").and_then(|p| p.get("id")).and_then(Value::as_str).unwrap_or("");
        let pane = panes.iter().find(|p| p.get("id").and_then(Value::as_str) == Some(id)).cloned().unwrap_or(Value::Null);
        let mut n = node.clone(); n["pane"] = pane; n
    }), |_| None), |value| value, || {
        let mut n = node.clone();
        n["first"] = project_tree(&node["first"], panes);
        n["second"] = project_tree(&node["second"], panes);
        n
    })
}
fn reconcile_quad(next: &Value) -> Value {
    let panes = next["panes"].as_array().cloned().unwrap_or_default();
    let preferred = js(next, "activePaneId");
    let occupied: Vec<Value> = panes.iter().filter(|p| p.get("tabs").and_then(Value::as_array).map_or(false, |a| !a.is_empty())).cloned().collect();
    let (mut kept, active) = mux::mux_opt_lazy(mux::mux2_lazy((!occupied.is_empty()), (), |_| Some( {
        let active = sel(occupied.iter().any(|p| p.get("id").and_then(Value::as_str) == Some(preferred.as_str())), preferred.clone(), js(&occupied[0], "id"));
        (occupied, active)
    }), |_| None), |value| value, || {
        let single = panes.iter().find(|p| p.get("id").and_then(Value::as_str) == Some(preferred.as_str())).cloned().unwrap_or(panes[0].clone());
        let id = js(&single, "id");
        (vec![single], id)
    });
    let size = 1.0 / kept.len() as f64;
    kept.iter_mut().for_each(|p| { p["size"] = json!(size); });
    json!({"quadLayout": next["quadLayout"], "panes": kept, "activePaneId": active})
}
fn reconcile_workspace(next: Value) -> Value {
    let is_quad = next.get("quadLayout").map_or(false, |v| !v.is_null() && v != &Value::Bool(false));
    mux::mux_opt_lazy(mux::mux2_lazy(is_quad, (), |_| Some( reconcile_quad(&next)), |_| None), |value| value, || {
        let panes = next["panes"].as_array().cloned().unwrap_or_default();
        mux::mux_opt_lazy(mux::mux2_lazy(panes.is_empty(), (), |_| Some( next.clone()), |_| None), |value| value, || {
            let mut tree = next.get("splitTree").filter(|v| !v.is_null()).cloned();
            split_leaves(tree.as_ref().unwrap_or(&Value::Null)).iter().for_each(|leaf| {
                let id = split_leaf_pane_id(leaf).unwrap_or("").to_string();
                let present = panes.iter().any(|p| p.get("id").and_then(Value::as_str) == Some(id.as_str()));
                mux::mux2_lazy((!present && tree.is_some()), (), |_| Some( {
                    let (nt, removed) = close_split_node(tree.as_ref().unwrap(), &id);
                    mux::mux2_lazy(removed, (), |_| Some( { tree = nt; }), |_| None);
                }), |_| None);
            });
            let mut tree_val = tree.unwrap_or(json!({"id": format!("leaf-{}", js(&panes[0], "id")), "type": "leaf", "pane": panes[0]}));
            let mut counter = 0i64;
            panes.iter().for_each(|pane| {
                let id = js(pane, "id");
                let present = split_leaves(&tree_val).iter().any(|l| split_leaf_pane_id(l) == Some(id.as_str()));
                mux::mux2_lazy((!present), (), |_| Some( {
                    split_leaves(&tree_val).last().cloned().map(|target| {
                        let target_id = split_leaf_pane_id(&target).unwrap_or("").to_string();
                        let first_tab = pane.get("tabs").and_then(Value::as_array).and_then(|a| a.first()).cloned().unwrap_or(Value::Null);
                        let tabs = sel(first_tab.is_null(), json!([]), json!([first_tab]));
                        let active_tab_id = pane.get("tabs").and_then(Value::as_array).and_then(|a| a.first()).and_then(|t| t.get("id")).and_then(Value::as_str).unwrap_or("");
                        let new_pane = json!({"id": id, "tabs": tabs, "activeTabId": active_tab_id});
                        let (nt, changed) = split_node_at(&tree_val, &target_id, &new_pane, &mut counter);
                        mux::mux2_lazy(changed, (), |_| Some( { tree_val = nt; }), |_| None);
                    });
                }), |_| None);
            });
            let projected = project_tree(&tree_val, &panes);
            let out_panes: Vec<Value> = split_leaves(&projected).iter().map(|leaf| {
                let mut p = leaf.get("pane").cloned().unwrap_or(Value::Null);
                let id = p.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                panes.iter().find(|x| x.get("id").and_then(Value::as_str) == Some(id.as_str()))
                    .map(|orig| { p["size"] = orig.get("size").cloned().unwrap_or(json!(1)); });
                p
            }).collect();
            let mut out = next.clone();
            out["splitTree"] = projected;
            out["panes"] = json!(out_panes);
            out
        })
    })
}
fn close_quad_pane(ws: &Value, pane_id: &str) -> Value {
    let panes = ws["panes"].as_array().cloned().unwrap_or_default();
    let closed_idx = panes.iter().position(|p| p.get("id").and_then(Value::as_str) == Some(pane_id));
    let has_quad = ws.get("quadLayout").map_or(false, |v| !v.is_null() && v != &Value::Bool(false));
    mux::mux2_lazy((has_quad && closed_idx.is_some()), (), |_| {
        let closed = panes[closed_idx.unwrap()].clone();
        let remaining: Vec<Value> = panes.iter().filter(|p| p.get("id").and_then(Value::as_str) != Some(pane_id) && p.get("tabs").and_then(Value::as_array).map_or(false, |a| !a.is_empty())).cloned().collect();
        sel_lazy(remaining.is_empty(), || {
            let empty = json!({"id": closed["id"], "size": 1, "tabs": [], "activeTabId": ""});
            json!({"panes": [empty.clone()], "activePaneId": empty["id"]})
        }, || sel_lazy(remaining.len() == 1, || {
            let mut only = remaining[0].clone(); only["size"] = json!(1);
            json!({"panes": [only], "activePaneId": remaining[0].get("id").cloned().unwrap_or(Value::Null)})
        }, || {
            let size = 1.0 / remaining.len() as f64;
            let mut out_panes = remaining.clone();
            out_panes.iter_mut().for_each(|p| { p["size"] = json!(size); });
            let active_old = js(ws, "activePaneId");
            let active_id = sel(out_panes.iter().any(|p| p.get("id").and_then(Value::as_str) == Some(active_old.as_str())),
                active_old,
                { let idx = closed_idx.unwrap_or(0).min(out_panes.len() - 1); js(&out_panes[idx], "id") });
            let mut out = ws.clone();
            out["panes"] = json!(out_panes);
            out["activePaneId"] = json!(active_id);
            out
        }))
    }, |_| ws.clone())
}
fn tab_switch_target(ws: &Value, active_session_id: &Value, sessions: &[Value]) -> Value {
    let panes = ws["panes"].as_array().cloned().unwrap_or_default();
    let active_pane_id = js(ws, "activePaneId");
    let next = panes.iter().find(|p| p.get("id").and_then(Value::as_str) == Some(active_pane_id.as_str())).cloned().unwrap_or(panes[0].clone());
    let tabs = next.get("tabs").and_then(Value::as_array).cloned().unwrap_or_default();
    let active_tab_id = js(&next, "activeTabId");
    tabs.iter().find(|t| t.get("id").and_then(Value::as_str) == Some(active_tab_id.as_str()))
        .filter(|tab| {
            let content_ok = tab.get("content").map_or(true, |c| c.is_null() || c.get("kind").and_then(Value::as_str) == Some("tui"));
            let sid = tab.get("sessionId").cloned().unwrap_or(Value::Null);
            content_ok && &sid != active_session_id && sessions.iter().any(|s| s.get("id") == Some(&sid))
        })
        .and_then(|tab| tab.get("sessionId").cloned())
        .unwrap_or(Value::Null)
}
classify_value!(
    AndroidTerminalColdPolicy,
    classify_pane_close,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let ws = i.get("workspace").cloned().unwrap_or(json!({}));
        let panes = ws["panes"].as_array().map_or(0, |a| a.len());
        let has_quad = ws.get("quadLayout").map_or(false, |v| !v.is_null() && v != &Value::Bool(false));
        let strategy = sel(has_quad, "quad-close", sel(panes == 1, "clear-single-pane", "prune-and-focus-retained"));
        Ok(json!({"table": r.table, "input": i, "strategy": strategy}))
    },
);

fn decide_pane_close(_: &AndroidTerminalColdPolicy, f: Value) -> Result<Value, String> {
    let input = f["input"].clone();
    let pane_id = js(&input, "paneId");
    let ws = input.get("workspace").cloned().unwrap_or(json!({}));
    let sessions = arr(&input, "sessions").to_vec();
    let active = input.get("activeSessionId").cloned().unwrap_or(Value::Null);
    let strategy = js(&f, "strategy");
    let next_workspace = sel_lazy(strategy == "quad-close",
        || reconcile_workspace(close_quad_pane(&ws, &pane_id)),
        || {
            let panes = ws["panes"].as_array().cloned().unwrap_or_default();
            let processed: Vec<Value> = sel_lazy(strategy == "clear-single-pane", || {
                panes.iter().cloned().map(|mut p| { p["tabs"] = json!([]); p["activeTabId"] = json!(""); p }).collect()
            }, || panes.iter().filter(|p| p.get("id").and_then(Value::as_str) != Some(pane_id.as_str())).cloned().collect());
            let old_active = js(&ws, "activePaneId");
            let next = processed.iter().find(|p| p.get("id").and_then(Value::as_str) == Some(old_active.as_str())).cloned().unwrap_or(processed[0].clone());
            let next_id = js(&next, "id");
            let single = processed.len() == 1;
            let retained: Vec<Value> = sel_lazy(single, || {
                let mut p = next.clone(); p["size"] = json!(1); vec![p]
            }, || processed.clone());
            let mut ws2 = ws.clone();
            ws2["panes"] = json!(retained);
            ws2["activePaneId"] = json!(next_id);
            reconcile_workspace(ws2)
        });
    let switch_id = tab_switch_target(&next_workspace, &active, &sessions);
    Ok(json!({"strategy": strategy, "nextWorkspace": next_workspace, "switchToTuiSessionId": switch_id}))
}

classify_value!(
    AndroidTerminalColdPolicy,
    classify_workspace_restore,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let wsid = os(&i, "workspaceId").unwrap_or_default();
        let active_pane = i.get("activePaneSessionId").cloned().unwrap_or(Value::Null);
        let interactive = i.get("interactiveSessionId").cloned().unwrap_or(Value::Null);
        let active = i.get("activeSessionId").cloned().unwrap_or(Value::Null);
        let editing = jb(&i, "workspaceEditing");
        let snap = i.get("restoredSnapshot").filter(|v| !v.is_null());
        let already = snap.map_or(false, |s| js(s, "workspaceId") == wsid && s.get("sessionId") == Some(&active_pane));
        let waiting = str_truthy(&active_pane) && !str_truthy(&interactive);
        let needs = str_truthy(&interactive) && active != interactive;
        Ok(json!({
            "table": r.table,
            "workspaceId": wsid,
            "activePaneSessionId": active_pane,
            "interactiveSessionId": interactive,
            "eligibleWorkspace": !wsid.is_empty() && !editing,
            "alreadyRestored": already,
            "waitingInteractive": waiting,
            "needsActiveSwitch": needs,
        }))
    },
);

fn decide_workspace_restore(_: &AndroidTerminalColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_fields(&f, &["eligibleWorkspace", "alreadyRestored", "waitingInteractive", "needsActiveSwitch"])?;
    let action = js(&row, "action");
    let commit = row.get("commitSnapshot").and_then(Value::as_bool).unwrap_or(false);
    Ok(json!({
        "action": row["action"],
        "nextSnapshot": sel(commit, json!({"workspaceId": f["workspaceId"], "sessionId": f["activePaneSessionId"]}), Value::Null),
        "switchSessionId": sel(action == "commit-and-switch", f["interactiveSessionId"].clone(), Value::Null),
    }))
}


// --- remote_window_overlay_chips ---
classify_value!(
    AndroidTerminalColdPolicy,
    classify_video_primary,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let is_err = js(&i, "streamStatus") == "error";
        let frozen = jb(&i, "frozenFrameAvailable");
        Ok(json!({
            "table": r.table,
            "isDetachedIdle": !jb(&i, "streamStarted") && !frozen && !is_err,
            "isUnbufferedError": is_err && !frozen,
            "overviewCropVisible": jb(&i, "overviewCropVisible"),
            "hasDecodedFrame": jb(&i, "hasDecodedFrame"),
            "frozenFrameAvailable": frozen,
        }))
    },
);

terminal_decide_projection!(decide_video_primary, ["isDetachedIdle", "isUnbufferedError", "overviewCropVisible", "hasDecodedFrame", "frozenFrameAvailable"], ["primaryMode", "activeStep"], []);

classify_value!(
    AndroidTerminalColdPolicy,
    classify_target_select,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let phase = js(&i, "phase");
        let found = jb(&i, "targetFound");
        let kind = js(&i, "targetKind");
        let bundle = os(&i, "targetAppBundleId").unwrap_or_default().trim().to_string();
        let non_composite = js(&i, "nonCompositeBundleId");
        Ok(json!({
            "table": r.table,
            "isSelectablePhase": phase == "pickerOpen" || phase == "targetLocked",
            "isLockedPhase": phase == "targetLocked",
            "targetFound": found,
            "shouldAutoComposite": found && (kind != "app-window" || bundle != non_composite),
        }))
    },
);

terminal_decide_projection!(decide_target_select, ["isSelectablePhase", "targetFound", "isLockedPhase"], ["disposition", "missingMessage"], ["shouldAutoComposite"]);

classify_value!(
    AndroidTerminalColdPolicy,
    classify_fresh_target,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let bundle = os(&i, "appBundleId").unwrap_or_default();
        let pid_truthy = of(&i, "pid").map_or(false, |x| x != 0.0 && !x.is_nan());
        Ok(json!({
            "table": r.table,
            "hasExactTargetIdMatch": jb(&i, "hasExactTargetIdMatch"),
            "hasUniqueWindowMatch": jf(&i, "exactWindowMatchCount") == 1.0,
            "eligibleForAppPidFallback": js(&i, "selectedKind") == "app-window" && !bundle.trim().is_empty() && pid_truthy,
            "hasUniqueAppPidMatch": jf(&i, "appPidMatchCount") == 1.0,
        }))
    },
);

terminal_decide_field!(decide_fresh_target, "matchSource", ["hasExactTargetIdMatch", "hasUniqueWindowMatch", "eligibleForAppPidFallback", "hasUniqueAppPidMatch"]);

classify_value!(
    AndroidTerminalColdPolicy,
    classify_stream_setup,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let normalized = js(&i, "rawStreamId").trim().to_string();
        let duplicate = !normalized.is_empty()
            && os(&i, "currentStreamId").unwrap_or_default() == normalized
            && os(&i, "currentStreamStatus").unwrap_or_default() != "error";
        Ok(json!({
            "table": r.table,
            "isTargetLocked": js(&i, "phase") == "targetLocked",
            "normalizedStreamId": normalized,
            "hasStreamId": !normalized.is_empty(),
            "isDuplicateActiveStream": duplicate,
        }))
    },
);

terminal_decide_projection!(decide_stream_setup, ["isTargetLocked", "hasStreamId", "isDuplicateActiveStream"], ["action", "errorMessage"], ["normalizedStreamId"]);


// --- remote_window_stream_starter_chips ---
classify_value!(
    AndroidTerminalColdPolicy,
    classify_stream_start_admission,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let prev = jb(&i, "isTargetLocked") && jb(&i, "streamStarted") && jb(&i, "hasStreamId");
        let switch_pending = jb(&i, "directLaunch") && jb(&i, "isTargetLocked") && jb(&i, "isConnectingFsm") && !jb(&i, "sameTargetId");
        Ok(json!({
            "table": r.table,
            "useSwitchTargetEvent": (prev || switch_pending) && !jb(&i, "takeover"),
            "previousHadStream": prev,
            "sameTargetRetry": jb(&i, "isTargetLocked") && jb(&i, "sameTargetId"),
            "canAutoCompositeSameApp": jb(&i, "canAutoCompositeSameApp"),
            "useFloatingPresentation": jb(&i, "embedded") && !jb(&i, "embeddedFullscreen"),
        }))
    },
);

fn decide_stream_start_admission(_: &AndroidTerminalColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_fields(&f, &["useSwitchTargetEvent", "previousHadStream", "sameTargetRetry"])?;
    Ok(json!({
        "admissionEventKind": row["admissionEventKind"],
        "previousHadStream": f["previousHadStream"],
        "sameTargetRetry": f["sameTargetRetry"],
        "clearUntrackedState": row["clearUntrackedState"],
        "resetUntrackedViewport": row["resetUntrackedViewport"],
        "autoCompositeSameApp": f["canAutoCompositeSameApp"],
        "selectionPresentationMode": sel(jb(&f, "useFloatingPresentation"), "floating", "fullscreen"),
    }))
}

classify_value!(
    AndroidTerminalColdPolicy,
    classify_stream_video_profile,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        Ok(json!({
            "table": r.table,
            "hasWorkspaceAtlasTargets": jb(&i, "hasWorkspaceAtlasTargets"),
            "resolutionScaleIsNative": jb(&i, "resolutionScaleIsNative"),
            "hasMaxBitrateCap": jb(&i, "hasMaxBitrateCap"),
            "ephemeralRecoverySmooth": jb(&i, "ephemeralRecoverySmooth"),
        }))
    },
);

fn stream_video_profile_output(row: &Value, f: &Value) -> Value {
    let smooth = f.get("ephemeralRecoverySmooth").cloned().unwrap_or(Value::Null);
    let mut out = serde_json::Map::new();
    out.insert("resolverKind".to_string(), row["resolverKind"].clone());
    out.insert("computeAreaScaledProfile".to_string(), row["computeAreaScaledProfile"].clone());
    out.insert("applyAreaScaledBitrate".to_string(), row["applyAreaScaledBitrate"].clone());
    out.insert("useNativeCaptureDimensions".to_string(), row["useNativeCaptureDimensions"].clone());
    out.insert("forceSmoothPreference".to_string(), smooth);
    Value::Object(out)
}
terminal_decide_with!(decide_stream_video_profile, ["hasWorkspaceAtlasTargets", "resolutionScaleIsNative", "hasMaxBitrateCap"], stream_video_profile_output);

classify_value!(
    AndroidTerminalColdPolicy,
    classify_stream_launch,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        Ok(json!({
            "table": r.table,
            "hasStartStreamCallback": jb(&i, "hasStartStreamCallback"),
            "hasTargetSessionId": jf(&i, "trimmedTargetSessionIdLength") > 0.0,
            "hasPreviousStreamId": jb(&i, "hasPreviousStreamId"),
        }))
    },
);

terminal_decide_field!(decide_stream_launch, "dispatchAction", ["hasStartStreamCallback", "hasTargetSessionId", "hasPreviousStreamId"]);

classify_value!(
    AndroidTerminalColdPolicy,
    classify_stream_settlement,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        Ok(json!({
            "table": r.table,
            "outcomeKind": js(&i, "outcomeKind"),
            "requestStillOwned": jb(&i, "requestEpochMatches") && jb(&i, "pendingFocusStreamMatches"),
            "hasHandoff": jb(&i, "hasHandoff"),
            "activeHandoffMatches": jb(&i, "activeHandoffMatches"),
            "downgradeHandoffFailureToDirect": jb(&i, "previousWasInvalidated") || jb(&i, "sameTargetRetry"),
        }))
    },
);

terminal_decide_field!(decide_stream_settlement, "settlementAction", ["outcomeKind", "requestStillOwned", "hasHandoff", "activeHandoffMatches", "downgradeHandoffFailureToDirect"]);


// --- terminal_view_policy ---
classify_value!(
    AndroidTerminalColdPolicy,
    classify_mirror_bounds,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let vp = jf(&i, "viewportClientWidthPx");
        let logical = jf(&i, "logicalWidthPx");
        let positive = vp > 0.0 && logical > 0.0;
        Ok(json!({
            "table": r.table,
            "isMirrorFixed": js(&i, "widthMode") == "mirror-fixed",
            "hasPositiveGeometry": positive,
            "ratio": sel(positive, vp / logical, 1.0),
            "viewportClientWidthPx": vp,
            "logicalWidthPx": logical,
        }))
    },
);

fn decide_mirror_bounds(_: &AndroidTerminalColdPolicy, f: Value) -> Result<Value, String> {
    let ratio = jf(&f, "ratio");
    let row = pick_facts(&table_of(&f), &json!({
        "isMirrorFixed": f["isMirrorFixed"],
        "hasPositiveGeometry": f["hasPositiveGeometry"],
        "ratioLessThanOne": ratio < 1.0,
    }))?;
    let mode = js(&row, "mode");
    let auto_fit = sel(mode == "non-mirror-fixed-identity" || mode == "unmeasured-surface-identity", 1.0, ratio.max(1.0).min(2.0));
    let min_scale = sel(mode == "wide-grid-ratio-min-scale", ratio, sel(mode == "narrow-grid-autofit-clamped-min-scale", 0.4 / auto_fit, 1.0));
    let max_offset = js_round(jf(&f, "logicalWidthPx") - jf(&f, "viewportClientWidthPx") / auto_fit.max(0.01)).max(0.0);
    Ok(json!({"mode": row["mode"], "autoFitScale": auto_fit, "minScale": min_scale, "maxHorizontalOffsetPx": max_offset}))
}

classify_value!(
    AndroidTerminalColdPolicy,
    classify_follow_guard,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let guard = jb(&i, "hasPendingDriftGuard");
        let bottom_target = i.get("pendingBottomTarget").filter(|v| !v.is_null());
        let drift_target = guard && bottom_target.is_some();
        let early = jb(&i, "isReadingMode") || jb(&i, "hasRecentLayoutChange") || drift_target || jb(&i, "hasPendingViewportRealign") || guard;
        let ignored = !early && jb(&i, "ignoredProgrammaticScroll");
        let host = jf(&i, "hostScrollTop");
        let settled = jf(&i, "lastSettledScrollTop");
        let upward = host.max(0.0) < settled - 1.0;
        Ok(json!({
            "table": r.table,
            "isReadingMode": jb(&i, "isReadingMode"),
            "hasRecentLayoutChange": jb(&i, "hasRecentLayoutChange"),
            "hasPendingDriftWithTarget": drift_target,
            "hasPendingViewportRealign": jb(&i, "hasPendingViewportRealign"),
            "hasPendingDriftGuard": guard,
            "scrollTopUnchanged": (host - settled).abs() <= 1.0,
            "ignoredProgrammaticScroll": ignored,
            "shouldRealignOffBottomNonUpward": !upward && !jb(&i, "isStillAtBottom"),
            "pendingBottomTarget": bottom_target.cloned().unwrap_or(Value::Null),
        }))
    },
);

terminal_decide_projection!(decide_follow_guard, ["isReadingMode", "hasRecentLayoutChange", "hasPendingDriftWithTarget", "hasPendingViewportRealign", "hasPendingDriftGuard", "scrollTopUnchanged", "ignoredProgrammaticScroll", "shouldRealignOffBottomNonUpward"], ["action", "handled"], ["pendingBottomTarget"]);

classify_value!(
    AndroidTerminalColdPolicy,
    classify_surface_layer,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        Ok(json!({
            "table": r.table,
            "isMirrorFixed": js(&i, "widthMode") == "mirror-fixed",
            "copyModeActive": jb(&i, "copyModeActive"),
            "visualScaleValue": jf(&i, "visualScaleValue"),
            "horizontalShiftPx": jf(&i, "horizontalShiftPx"),
        }))
    },
);

fn decide_surface_layer(_: &AndroidTerminalColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_fields(&f, &["isMirrorFixed", "copyModeActive"])?;
    let mirror = jb(&f, "isMirrorFixed");
    let scaled = mirror && (jf(&f, "visualScaleValue") - 1.0).abs() > 0.001;
    let shifted = mirror && jf(&f, "horizontalShiftPx") != 0.0;
    let mut out = serde_json::Map::new();
    out.insert("mode".to_string(), row["mode"].clone());
    out.insert("touchAction".to_string(), row["touchAction"].clone());
    out.insert("zoomCssValue".to_string(), json!(sel(scaled, num_css(jf(&f, "visualScaleValue")), "1".to_string())));
    mux::mux2_lazy(scaled, (), |_| Some( { out.insert("zoomWillChange".to_string(), json!("transform")); }), |_| None);
    mux::mux2_lazy(shifted, (), |_| Some( {
        out.insert("gridTransform".to_string(), json!(format!("translateX(-{}px)", num_css(jf(&f, "horizontalShiftPx")))));
        out.insert("gridWillChange".to_string(), json!("transform"));
    }), |_| None);
    Ok(Value::Object(out))
}

classify_value!(
    AndroidTerminalColdPolicy,
    classify_follow_target,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let table = r.table.as_array().cloned().unwrap_or_default();
        let threshold = table.first().and_then(|row| row.get("zoomScaleThreshold")).and_then(Value::as_f64).unwrap_or(1.0);
        Ok(json!({
            "table": r.table,
            "hasHost": jb(&i, "hasHost"),
            "isMirrorFixedZoomed": js(&i, "widthMode") == "mirror-fixed" && jf(&i, "mirrorFixedVisualScale") > threshold,
            "domBottomScrollTop": (jf(&i, "domScrollHeight") - jf(&i, "domClientHeight")).max(0.0),
            "logicalScrollTop": jf(&i, "logicalScrollTop"),
        }))
    },
);

fn decide_follow_target(_: &AndroidTerminalColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_fields(&f, &["hasHost", "isMirrorFixedZoomed"])?;
    let mode = js(&row, "targetMode");
    let resolved = sel(mode == "dom-scroll-bottom", jf(&f, "domBottomScrollTop"), sel(mode == "logical-render-bottom", jf(&f, "logicalScrollTop"), 0.0));
    Ok(json!({"targetMode": row["targetMode"], "resolvedScrollTop": resolved}))
}


// --- remote_window_overlay_projection_policy ---
classify_value!(
    AndroidTerminalColdPolicy,
    classify_close_dialog,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let raw = os(&i, "rawPhaseOrStatus").unwrap_or_default();
        let known = ["closed", "idle", "confirming", "closing", "unsupported", "not_closed", "failed", "unverified"];
        Ok(json!({
            "table": r.table,
            "phaseKind": sel(known.contains(&raw.as_str()), raw, "unverified".to_string()),
            "stateOrPayloadMessage": i.get("stateOrPayloadMessage").filter(|v| v.is_string()).cloned().unwrap_or(Value::Null),
        }))
    },
);

fn decide_close_dialog(_: &AndroidTerminalColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_fields(&f, &["phaseKind"])?;
    let mut out = serde_json::Map::new();
    out.insert("phaseKind".to_string(), row["phaseKind"].clone());
    out.insert("isClosedOutcome".to_string(), row["isClosedOutcome"].clone());
    out.insert("open".to_string(), row["open"].clone());
    out.insert("tone".to_string(), row["tone"].clone());
    out.insert("title".to_string(), row["title"].clone());
    let fixed = row.get("fixedDialogMessage").filter(|v| v.is_string());
    let open = row.get("open").and_then(Value::as_bool).unwrap_or(false);
    let msg = f.get("stateOrPayloadMessage").filter(|v| v.is_string());
    let dialog = fixed.or(open.then_some(msg).flatten());
    dialog.map(|v| { out.insert("dialogMessage".to_string(), v.clone()); });
    row.get("confirmLabel").filter(|v| v.is_string()).map(|v| { out.insert("confirmLabel".to_string(), v.clone()); });
    row.get("cancelLabel").filter(|v| v.is_string()).map(|v| { out.insert("cancelLabel".to_string(), v.clone()); });
    out.insert("busy".to_string(), row["busy"].clone());
    out.insert("showCancel".to_string(), row["showCancel"].clone());
    out.insert("cancelSlot".to_string(), row["cancelSlot"].clone());
    out.insert("confirmSlot".to_string(), row["confirmSlot"].clone());
    let prefer = row.get("preferPayloadErrorOnResult").and_then(Value::as_bool).unwrap_or(false);
    let truthy_msg = msg.filter(|v| v.as_str().map_or(false, |s| !s.is_empty()));
    let resolved = sel(prefer, truthy_msg.cloned().unwrap_or(row["fallbackResultMessage"].clone()), row["fallbackResultMessage"].clone());
    out.insert("resolvedResultMessage".to_string(), resolved);
    Ok(Value::Object(out))
}

classify_value!(
    AndroidTerminalColdPolicy,
    classify_aspect_resize,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let policy = js(&i, "resizePolicy");
        Ok(json!({
            "table": r.table,
            "eligibleToResize": policy != "preserve-remote" && jb(&i, "targetEligibleForAdapt") && jb(&i, "hasValidSurfaceSize") && jb(&i, "aspectDeltaExceedsThresholdOrForced"),
            "isPpiMode": policy == "resize-remote-ppi",
            "isNarrowSurface": jf(&i, "surfaceWidthPx") < 520.0,
            "isBrowserTarget": jb(&i, "isBrowserTarget"),
        }))
    },
);

terminal_decide_projection!(decide_aspect_resize, ["eligibleToResize", "isPpiMode", "isNarrowSurface", "isBrowserTarget"], ["resizeMode", "ppiScale", "minWidthPx", "maxWidthPx"], []);

classify_value!(
    AndroidTerminalColdPolicy,
    classify_controller_disposition,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let mut ids: Vec<String> = Vec::new();
        mux::mux2_lazy(jb(&i, "canStopStreams"), (), |_| Some( {
            ["lockedStreamId", "canvasStreamId", "focusStreamId", "pendingFocusStreamId"].iter().for_each(|k| {
                os(&i, k).filter(|s| !s.is_empty() && !ids.contains(s)).map(|s| ids.push(s));
            });
        }), |_| None);
        Ok(json!({
            "table": r.table,
            "browserRestrictedReject": jb(&i, "browserOnly") && !jb(&i, "isBrowserTarget"),
            "hasWorkspaceAtlas": jb(&i, "hasWorkspaceAtlas"),
            "embeddedExplicitClose": jb(&i, "closeEmbedded") && jb(&i, "embedded"),
            "streamIdsToStop": ids,
        }))
    },
);

fn decide_controller_disposition(_: &AndroidTerminalColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_fields(&f, &["browserRestrictedReject", "hasWorkspaceAtlas"])?;
    Ok(json!({
        "pickRoute": row["pickRoute"],
        "suppressEmbeddedReopen": f["embeddedExplicitClose"],
        "notifyCloseEmbedded": f["embeddedExplicitClose"],
        "streamIdsToStop": f["streamIdsToStop"],
    }))
}


// --- remote_window_message_chips ---
fn ctx_rows(ctx: &Value) -> Vec<Value> { ctx.get("table").and_then(Value::as_array).cloned().unwrap_or_default() }
fn opt_f(v: &Value, k: &str) -> Option<f64> { v.get(k).and_then(Value::as_f64) }
fn js_string(v: &Value) -> String {
    v.as_str().map(str::to_string)
        .or(v.as_f64().map(num_css))
        .or(v.as_bool().map(|b| b.to_string()))
        .unwrap_or(sel(v.is_null(), "null".to_string(), String::new()))
}
fn join_item(v: Option<&Value>) -> String {
    v.and_then(|x| x.as_str().map(str::to_string).or(x.as_f64().map(num_css)).or(x.as_bool().map(|b| b.to_string())))
        .unwrap_or_default()
}
classify_value!(
    AndroidTerminalColdPolicy,
    classify_input_enqueue,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let payload = i.get("payload").cloned().unwrap_or(json!({}));
        let event = payload.get("event").cloned().unwrap_or(json!({}));
        let kind = js(&event, "kind");
        let is_continuous = kind == "scroll" || (kind == "pointer" && js(&event, "phase") == "move") || (kind == "gamepad" && jb(&event, "connected"));
        let now = jf(&i, "nowMs");
        let sampled = opt_f(&payload, "sampledAtMs").unwrap_or(now);
        let action_deadline = jf(&r.table, "actionDeadlineMs");
        let mut base = payload.clone();
        base["deliveryKind"] = json!(sel(is_continuous, "sample", "action"));
        base["sampledAtMs"] = json!(sampled);
        mux::mux2_lazy((!is_continuous), (), |_| Some( {
            let deadline = opt_f(&payload, "deadlineMs").unwrap_or(sampled + action_deadline);
            base["deadlineMs"] = json!(deadline);
        }), |_| None);
        let explicit = os(&payload, "requestId").unwrap_or_default().trim().to_string();
        let seq = sel(!explicit.is_empty(), explicit, js(&i, "generatedSequence"));
        let control = json!({
            "version": 1,
            "sequence": seq,
            "lane": sel(is_continuous, "continuous", "reliable"),
            "attempt": 1,
            "sentAtMs": now,
        });
        let mut parts: Vec<String> = vec![
            js(&i, "sessionId"),
            js(&payload, "streamId"),
            js(&payload, "targetId"),
            join_item(payload.get("layoutGeneration")),
            join_item(event.get("kind")),
        ];
        mux::mux2_lazy((kind == "gamepad"), (), |_| Some( parts.push(js_string(event.get("padIndex").unwrap_or(&Value::Null)))), |_| None);
        let continuous_key = parts.join("|");
        let existing_kind = i.get("existingContinuousPayload").and_then(|v| v.get("event")).map(|e| js(e, "kind")).unwrap_or_default();
        let can_coalesce = is_continuous && kind == "scroll" && existing_kind == "scroll";
        Ok(json!({
            "table": r.table,
            "isContinuous": is_continuous,
            "canCoalesceScroll": can_coalesce,
            "continuousKey": continuous_key,
            "basePayload": base,
            "existingContinuousPayload": i.get("existingContinuousPayload").cloned().unwrap_or(Value::Null),
            "control": control,
        }))
    },
);

fn decide_input_enqueue(_: &AndroidTerminalColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_ctx_fields(&f, &["isContinuous", "canCoalesceScroll"])?;
    let action = js(&row, "action");
    let base = f["basePayload"].clone();
    let existing = f.get("existingContinuousPayload").cloned().unwrap_or(Value::Null);
    let base_kind = base.get("event").map(|e| js(e, "kind")).unwrap_or_default();
    let exist_kind = existing.get("event").map(|e| js(e, "kind")).unwrap_or_default();
    let mut normalized = base.clone();
    mux::mux2_lazy((action == "coalesce-continuous-scroll" && base_kind == "scroll" && exist_kind == "scroll"), (), |_| Some( {
        let mut ev = base.get("event").cloned().unwrap_or(json!({}));
        let old_x = existing.get("event").and_then(|e| opt_f(e, "deltaX")).unwrap_or(0.0);
        let new_x = base.get("event").and_then(|e| opt_f(e, "deltaX")).unwrap_or(0.0);
        let old_y = existing.get("event").and_then(|e| opt_f(e, "deltaY")).unwrap_or(0.0);
        let new_y = base.get("event").and_then(|e| opt_f(e, "deltaY")).unwrap_or(0.0);
        ev["deltaX"] = json!(old_x + new_x);
        ev["deltaY"] = json!(old_y + new_y);
        normalized["event"] = ev;
    }), |_| None);
    Ok(json!({"action": row["action"], "continuousKey": f["continuousKey"], "normalizedPayload": normalized, "control": f["control"]}))
}

classify_value!(
    AndroidTerminalColdPolicy,
    classify_input_ack,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let ctx = r.table;
        let in_flight = i.get("inFlight").filter(|v| !v.is_null());
        let seq_match = in_flight.map_or(false, |fl| js(fl, "sequence") == js(&i, "ackSequence"));
        let matched = seq_match.then_some(in_flight.cloned()).flatten();
        matched.map_or_else(|| Ok(json!({
            "table": ctx,
            "sequenceMatchesInFlight": false,
            "payloadValid": false,
            "accepted": false,
            "canRetry": false,
            "notDispatchedNack": false,
        })), |fl| {
            let manifest = os(&i, "ackTargetManifestId").unwrap_or_default();
            let valid = js(&i, "ackStreamId") == js(&fl, "streamId")
                && js(&i, "ackTargetId") == js(&fl, "targetId")
                && (!jb(&i, "carriesGeometry") || js(&fl, "eventKind") == "window-resize")
                && (manifest.is_empty() || manifest == js(&fl, "targetId"));
            let max_attempts = opt_f(&i, "maxAttempts").unwrap_or(jf(&ctx, "maxReliableAttempts"));
            let attempt = jf(&fl, "attempt");
            let accepted = jb(&i, "ackAccepted");
            let can_retry = !accepted && jb(&i, "ackRetryable") && attempt < max_attempts;
            let code = os(&i, "ackErrorCode").unwrap_or_default();
            let code_known = arr(&ctx, "notDispatchedNackCodes").iter().filter_map(Value::as_str).any(|c| c == code);
            let nack = !accepted && !code.is_empty() && code_known;
            Ok(json!({
                "table": ctx,
                "sequenceMatchesInFlight": true,
                "payloadValid": valid,
                "accepted": accepted,
                "canRetry": can_retry,
                "notDispatchedNack": nack,
            }))
        })
    },
);


terminal_decide_ctx_field!(decide_input_ack, "action", ["sequenceMatchesInFlight", "payloadValid", "accepted", "canRetry", "notDispatchedNack"]);

fn json_to_num(v: Option<&Value>) -> Option<f64> {
    v.and_then(|x| x.as_f64()
        .or(x.as_str().and_then(|s| s.trim().parse::<f64>().ok()))
        .or(x.as_bool().map(|b| sel(b, 1.0, 0.0)))
        .or(x.is_null().then_some(0.0)))
        .or(v.is_none().then_some(0.0))
}
fn val_eq_num(a: Option<&Value>, b: Option<&Value>) -> bool {
    json_to_num(a).zip(json_to_num(b)).map_or(false, |(x, y)| x == y)
}
fn tile_matches_member(tile: &Value, member: &Value) -> bool {
    let target_id = tile.get("targetId").and_then(Value::as_str).filter(|s| !s.is_empty());
    let member_target = member.get("streamTargetId").and_then(Value::as_str).filter(|s| !s.is_empty());
    let target_ok = target_id.zip(member_target).is_some_and(|(a, b)| a == b);
    let pid_ok = val_eq_num(tile.get("pid"), member.get("videoTarget").and_then(|vt| vt.get("pid")));
    let wid_ok = val_eq_num(tile.get("windowId"), member.get("videoTarget").and_then(|vt| vt.get("windowId")));
    target_ok && pid_ok && wid_ok
}

classify_value!(
    AndroidTerminalColdPolicy,
    classify_atlas_verify,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let reply = i.get("reply").cloned().unwrap_or(json!({}));
        let stream_id = js(&i, "streamId");
        let raw_epoch = reply.get("workspaceEpoch").and_then(Value::as_str).unwrap_or("");
        let reply_epoch: Option<String> = mux::mux2_lazy((reply.get("workspaceAttemptId").and_then(Value::as_str) == Some(stream_id.as_str()) && !raw_epoch.trim().is_empty()), (), |_| Some( raw_epoch.to_string()), |_| None);
        let requested = i.get("selectedTargets").and_then(Value::as_array);
        let slot_list = reply.get("tiledLayout").filter(|v| v.is_object()).and_then(|lay| lay.get("slots")).and_then(Value::as_array);
        let workspace_atlas = jb(&i, "workspaceAtlas");
        let topology = !workspace_atlas || requested.zip(slot_list).is_some_and(|(req, slots)| {
            !req.is_empty() && !slots.is_empty()
                && req.iter().all(|member| slots.iter().any(|tile| tile_matches_member(tile, member)))
        });
        let mut facts = json!({
            "table": r.table,
            "hasWorkspacePreparation": jb(&i, "hasWorkspacePreparation"),
            "isCancelled": jb(&i, "isCancelled"),
            "hasValidEpoch": reply_epoch.is_some(),
            "requiresAtlasVerify": workspace_atlas,
            "atlasTopologyMatches": topology,
        });
        reply_epoch.map(|ep| { facts["workspaceEpoch"] = json!(ep); });
        Ok(facts)
    },
);

fn decide_atlas_verify(_: &AndroidTerminalColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_fields(&f, &["hasWorkspacePreparation", "isCancelled", "hasValidEpoch", "requiresAtlasVerify", "atlasTopologyMatches"])?;
    let outcome = js(&row, "outcome");
    let error = sel(outcome == "reject-preparation-cancelled", Some("候选分区已取消"),
        sel(outcome == "reject-missing-epoch", Some("主机未返回本次候选分区的确认版本"),
            sel(outcome == "reject-atlas-mismatch", Some("主机返回的画面未包含全部请求的窗口"), None)));
    let mut out = serde_json::Map::new();
    out.insert("outcome".to_string(), row["outcome"].clone());
    f.get("workspaceEpoch").filter(|v| v.is_string()).map(|ep| { out.insert("workspaceEpoch".to_string(), ep.clone()); });
    out.insert("errorMessage".to_string(), error.map(|m| json!(m)).unwrap_or(Value::Null));
    Ok(Value::Object(out))
}

classify_value!(
    AndroidTerminalColdPolicy,
    classify_quality_settle,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let status = js(&i, "status");
        Ok(json!({"table": r.table, "isApplied": status == "applied", "isDegradedUnknownBitrate": status == "degraded-unknown-bitrate"}))
    },
);

terminal_decide_field!(decide_quality_settle, "outcome", ["isApplied", "isDegradedUnknownBitrate"]);


// --- remote_window_video_quality_chips ---
fn finite_pos(v: &Value, k: &str) -> Option<f64> { of(v, k).filter(|x| x.is_finite() && *x > 0.0) }
fn finite_opt(v: &Value, k: &str) -> Option<f64> { of(v, k).filter(|x| x.is_finite()) }
fn truthy(v: &Value) -> bool {
    v.as_bool()
        .or(v.as_str().map(|s| !s.is_empty()))
        .or(v.as_f64().map(|x| x != 0.0 && !x.is_nan()))
        .or(v.as_array().map(|a| !a.is_empty()))
        .unwrap_or(v.is_object())
}
classify_value!(
    AndroidTerminalColdPolicy,
    classify_zoom_capture,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let scale = finite_opt(&i, "zoomScale").unwrap_or(1.0);
        let prev = finite_opt(&i, "previousFactor");
        let engage = jf(&r.table, "engageScale");
        let release = jf(&r.table, "releaseScale");
        let min_sticky = jf(&r.table, "minStickyFactor");
        Ok(json!({
            "table": r.table,
            "scale": scale,
            "previousFactor": prev,
            "crossesEngageThreshold": scale >= engage,
            "belowReleaseThreshold": scale < release,
            "hasStickyPrevious": prev.map_or(false, |p| p >= min_sticky),
        }))
    },
);

fn decide_zoom_capture(_: &AndroidTerminalColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_ctx_fields(&f, &["crossesEngageThreshold", "belowReleaseThreshold", "hasStickyPrevious"])?;
    let mode = js(&row, "mode");
    let ctx = &f["table"];
    let max_factor = jf(ctx, "maxFactor");
    let min_sticky = jf(ctx, "minStickyFactor");
    let factor = sel(mode == "engage-zoom-factor", jf(&f, "scale").floor().max(1.0).min(max_factor),
        sel(mode == "retain-sticky-zoom", jf(&f, "previousFactor").max(min_sticky).min(max_factor), 1.0));
    Ok(json!({"mode": row["mode"], "factor": factor}))
}

classify_value!(
    AndroidTerminalColdPolicy,
    classify_video_pressure,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let sample = i.get("sample").cloned().unwrap_or(json!({}));
        let ctx = &r.table;
        let loss = finite_opt(&sample, "receivedPacketLossRatio");
        let dropped = finite_opt(&sample, "framesDropped");
        let freeze = finite_opt(&sample, "freezeCount");
        let jitter = finite_opt(&sample, "jitterBufferDelayMs");
        let rtt = finite_opt(&sample, "rttMs");
        let baseline = finite_opt(&i, "baselineRttMs");
        let has_loss = loss.map_or(false, |x| x >= jf(ctx, "minLossRatio"));
        let has_render = dropped.map_or(false, |x| x >= jf(ctx, "minDroppedFrames")) || freeze.map_or(false, |x| x > 0.0);
        let severe = dropped.map_or(false, |x| x >= jf(ctx, "severeDroppedFrames")) || freeze.map_or(false, |x| x >= jf(ctx, "severeFreezeCount"));
        let rtt_spike = crate::client_abr::is_baseline_relative_rtt_spike(rtt, baseline);
        let has_latency = rtt_spike || jitter.map_or(false, |x| x >= jf(ctx, "maxJitterDelayMs"));
        Ok(json!({
            "table": r.table,
            "hasPacketLossPressure": has_loss,
            "hasRenderPressure": has_render,
            "hasSevereRender": severe,
            "hasLatencyPressure": has_latency,
        }))
    },
);

fn decide_video_pressure(_: &AndroidTerminalColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_ctx_fields(&f, &["hasPacketLossPressure", "hasRenderPressure", "hasLatencyPressure"])?;
    let forward = jb(&row, "forwardSevereRender");
    Ok(json!({"cause": row["cause"], "severe": forward && jb(&f, "hasSevereRender")}))
}

classify_value!(
    AndroidTerminalColdPolicy,
    classify_adaptive_step,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        Ok(json!({
            "table": r.table,
            "hasKnownCaps": jb(&i, "hasKnownCaps"),
            "hasSample": jb(&i, "hasSample"),
            "hasPressure": js(&i, "pressureCause") != "none",
            "shouldDowngrade": jb(&i, "shouldDowngrade"),
            "aboveBaselineLevel": jf(&i, "previousLevel") > 0.0,
            "hasEstablishedMetrics": jb(&i, "hasEstablishedMetrics"),
            "restoreWindowElapsed": jb(&i, "restoreWindowElapsed"),
        }))
    },
);

terminal_decide_field!(decide_adaptive_step, "outcome", ["hasKnownCaps", "hasSample", "hasPressure", "shouldDowngrade", "aboveBaselineLevel", "hasEstablishedMetrics", "restoreWindowElapsed"]);

classify_value!(
    AndroidTerminalColdPolicy,
    classify_initial_network,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let present = i.is_object();
        let obj = sel(present, i.clone(), json!({}));
        let raw_eff = obj.get("effectiveType").filter(|v| truthy(v)).map(js_string).unwrap_or_default();
        let eff = raw_eff.to_lowercase();
        let downlink = finite_pos(&obj, "downlinkMbps");
        let has_net = present;
        let severe = has_net && (truthy(obj.get("saveData").unwrap_or(&Value::Null))
            || eff == "slow-2g" || eff == "2g" || downlink.map_or(false, |x| x < 2.0));
        let moderate = has_net && (eff == "3g" || downlink.map_or(false, |x| x < 5.0));
        let rtt = finite_opt(&obj, "rttMs").unwrap_or(0.0);
        Ok(json!({
            "table": r.table,
            "hasNetwork": has_net,
            "isSevereConstrained": severe,
            "isModerateConstrained": moderate,
            "isHighLatency": has_net && rtt >= 500.0,
        }))
    },
);

terminal_decide_projection!(decide_initial_network, ["hasNetwork", "isSevereConstrained", "isModerateConstrained", "isHighLatency"], ["cause", "level"], []);


// --- remote_window_surface_input_policy ---
fn rect_obj(v: &Value) -> Value { json!({"x": jf(v, "x"), "y": jf(v, "y"), "width": jf(v, "width"), "height": jf(v, "height")}) }
classify_value!(
    AndroidTerminalColdPolicy,
    classify_surface_source,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let target = i.get("target").cloned().unwrap_or(json!({}));
        let vt = target.get("videoTarget").cloned().unwrap_or(json!({}));
        let crop = vt.get("cropRectTopLeftPx").filter(|v| truthy(v));
        let base = rect_obj(crop.unwrap_or(vt.get("windowBoundsTopLeftPx").unwrap_or(&Value::Null)));
        let layout = i.get("compositeLayout").filter(|v| !v.is_null());
        let slot = i.get("focusedWindowSlot").filter(|v| !v.is_null());
        let overview = jb(&i, "hasOverviewMediaStream");
        let dual = mux::mux2_lazy((layout.is_some() && slot.is_some() && overview), (), |_| Some( {
            let slot_id = js(slot.unwrap(), "windowId");
            let cw = arr(&target, "compositeWindows").iter().find(|item| js(item, "windowId") == slot_id);
            let wr_from_cw = cw.and_then(|c| c.get("windowBoundsTopLeftPx")).filter(|v| truthy(v));
            let same = slot_id == js(&vt, "windowId");
            let wr = wr_from_cw.or(mux::mux2_lazy(same, (), |_| Some( vt.get("windowBoundsTopLeftPx")), |_| None).flatten().filter(|v| truthy(v)));
            wr.map(rect_obj)
        }), |_| None).flatten();
        Ok(json!({
            "table": r.table,
            "base": base,
            "compositeLayout": i.get("compositeLayout").cloned().unwrap_or(Value::Null),
            "focusedWindowSlot": i.get("focusedWindowSlot").cloned().unwrap_or(Value::Null),
            "hasOverviewMediaStream": overview,
            "dualStreamWindowRect": dual.unwrap_or(Value::Null),
            "displaySourceSize": i.get("displaySourceSize").cloned().unwrap_or(Value::Null),
        }))
    },
);

fn decide_surface_source(_: &AndroidTerminalColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_facts(&table_of(&f), &json!({
        "hasCompositeLayout": !f["compositeLayout"].is_null(),
        "hasFocusedSlot": !f["focusedWindowSlot"].is_null(),
        "hasDualStreamWindowRect": !f["dualStreamWindowRect"].is_null(),
    }))?;
    let mode = js(&row, "mode");
    let base = f["base"].clone();
    let slot = &f["focusedWindowSlot"];
    let rect = sel(mode == "dual-stream-focus-window-bounds" && !f["dualStreamWindowRect"].is_null(),
        f["dualStreamWindowRect"].clone(),
        sel(mode == "single-stream-atlas-focus-slot" && !slot.is_null(),
            json!({"x": jf(&base, "x") + jf(slot, "offsetX"), "y": jf(&base, "y") + jf(slot, "offsetY"), "width": jf(slot, "width"), "height": jf(slot, "height")}),
            sel(mode == "composite-overview-canvas",
                json!({"x": jf(&base, "x"), "y": jf(&base, "y"), "width": jf(&f["displaySourceSize"], "width"), "height": jf(&f["displaySourceSize"], "height")}),
                rect_obj(&base))));
    let l = &f["compositeLayout"];
    let crop = mux::mux2_lazy((!l.is_null() && !slot.is_null() && !jb(&f, "hasOverviewMediaStream") && jf(l, "canvasWidth") > 0.0 && jf(l, "canvasHeight") > 0.0), (), |_| Some( json!({"nx": jf(slot, "offsetX") / jf(l, "canvasWidth"), "ny": jf(slot, "offsetY") / jf(l, "canvasHeight"), "nw": jf(slot, "width") / jf(l, "canvasWidth"), "nh": jf(slot, "height") / jf(l, "canvasHeight")})), |_| None);
    Ok(json!({"mode": row["mode"], "sourceRect": rect, "atlasNormCrop": crop.unwrap_or(Value::Null)}))
}

classify_value!(
    AndroidTerminalColdPolicy,
    classify_pinch_move,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        Ok(json!({
            "table": r.table,
            "hasTwoPointers": jf(&i, "activePointerCount") >= 2.0,
            "canAnchorViewport": jb(&i, "isTargetLocked") && jb(&i, "remoteWindowInteractionEnabled") && jb(&i, "hasPositiveSurfaceRect"),
        }))
    },
);

terminal_decide_field!(decide_pinch_move, "disposition", ["hasTwoPointers", "canAnchorViewport"]);

classify_value!(
    AndroidTerminalColdPolicy,
    classify_double_tap,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let eligible = jb(&i, "isLeftClick") && jb(&i, "isTargetLocked") && js(&i, "touchMode") == "classic" && js(&i, "pointerType") == "touch";
        let last = i.get("lastTap").filter(|v| !v.is_null());
        let within = eligible && last.map_or(false, |tap| {
            let dt = jf(&i, "nowMs") - jf(tap, "atMs");
            let dx = jf(&i, "clientX") - jf(tap, "clientX");
            let dy = jf(&i, "clientY") - jf(tap, "clientY");
            dt <= jf(&r.table, "doubleTapMs") && (dx * dx + dy * dy).sqrt() <= jf(&r.table, "doubleTapSlopPx")
        });
        Ok(json!({"table": r.table, "eligibleClassicTouchClick": eligible, "withinDoubleTapWindow": within, "isFullscreenMode": jb(&i, "isFullscreenMode")}))
    },
);

terminal_decide_rules_field!(decide_double_tap, "action", ["eligibleClassicTouchClick", "withinDoubleTapWindow", "isFullscreenMode"]);

classify_value!(
    AndroidTerminalColdPolicy,
    classify_surface_wheel,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let has_split = of(&i, "splitClipHeight").is_some();
        let delta_mode = jf(&i, "deltaMode");
        let unit = sel(delta_mode == 2.0 && has_split, jf(&i, "splitClipHeight"),
            sel(delta_mode == 1.0, jf(&r.table, "lineDeltaUnitPx"), 1.0));
        Ok(json!({
            "table": r.table,
            "activeForWheel": jb(&i, "remoteWindowInteractionEnabled") && !jb(&i, "adjusting"),
            "isCtrlPinchWheel": jb(&i, "ctrlKey"),
            "shouldPanSplitSurface": has_split && jf(&i, "deltaY") != 0.0 && !jb(&i, "ctrlKey"),
            "splitPanDeltaY": jf(&i, "deltaY") * unit,
        }))
    },
);

terminal_decide_rules_projection!(decide_surface_wheel, ["activeForWheel", "isCtrlPinchWheel", "shouldPanSplitSurface"], ["action"], ["splitPanDeltaY"]);

fn pinch_direction(ratio: f64) -> &'static str { sel(ratio > 1.0, "expand", sel(ratio < 1.0, "shrink", "neutral")) }
fn pinch_crossed(dir: &str, ratio: f64) -> bool { (dir == "expand" && ratio >= 1.15) || (dir == "shrink" && ratio <= 0.85) }

classify_value!(
    AndroidTerminalColdPolicy,
    classify_workspace_pinch,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let ratio = jf(&i, "scaleRatio");
        let dir = pinch_direction(ratio);
        Ok(json!({
            "table": r.table,
            "eligible": jb(&i, "eligible"),
            "stageTransitionHandled": jb(&i, "stageTransitionHandled"),
            "workspacePaneZoomed": jb(&i, "workspacePaneZoomed"),
            "atBaseScale": jf(&i, "startScale") <= 1.02 && jf(&i, "currentScale") <= 1.02,
            "direction": dir,
            "crossedThreshold": pinch_crossed(dir, ratio),
        }))
    },
);

terminal_decide_field!(decide_workspace_pinch, "action", ["eligible", "stageTransitionHandled", "workspacePaneZoomed", "atBaseScale", "direction", "crossedThreshold"]);

classify_value!(
    AndroidTerminalColdPolicy,
    classify_pinch_fullscreen,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let ratio = jf(&i, "scaleRatio");
        let dir = pinch_direction(ratio);
        Ok(json!({
            "table": r.table,
            "gameMode": jb(&i, "gameMode"),
            "eligible": jb(&i, "eligible"),
            "stageTransitionHandled": jb(&i, "stageTransitionHandled"),
            "isFloating": jb(&i, "isFloating"),
            "atBaseScale": jf(&i, "startScale") <= 1.02 && jf(&i, "currentScale") <= 1.02,
            "immersiveFullscreen": jb(&i, "immersiveFullscreen"),
            "direction": dir,
            "crossedThreshold": pinch_crossed(dir, ratio),
        }))
    },
);

terminal_decide_field!(decide_pinch_fullscreen, "action", ["gameMode", "eligible", "stageTransitionHandled", "isFloating", "atBaseScale", "immersiveFullscreen", "direction", "crossedThreshold"]);

classify_value!(
    AndroidTerminalColdPolicy,
    classify_long_press,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        Ok(json!({
            "table": r.table,
            "blocked": jb(&i, "adjusting") || jf(&i, "activePointerCount") > 1.0,
            "inputMode": js(&i, "inputMode"),
            "eligibleTouchPending": js(&i, "gestureMode") == "actionPending" && !jb(&i, "suppressTap"),
            "eligibleTouchPan": js(&i, "gestureMode") == "pan" && !jb(&i, "panMoved"),
            "eligibleVirtualMouse": jb(&i, "hasVirtualMouseGesture") && !jb(&i, "virtualMouseMoved") && !jb(&i, "virtualMouseDraggingSelection"),
        }))
    },
);

terminal_decide_field!(decide_long_press, "action", ["blocked", "inputMode", "eligibleTouchPending", "eligibleTouchPan", "eligibleVirtualMouse"]);


// --- remote_window_bottom_docks_policy ---
classify_value!(
    AndroidTerminalColdPolicy,
    classify_composer_ime,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        Ok(json!({"table": r.table, "editable": !jb(&i, "readOnly"), "harmony": jb(&i, "hasHarmonyShowBridge")}))
    },
);

terminal_decide_field!(decide_composer_ime, "action", ["editable", "harmony"]);

classify_value!(
    AndroidTerminalColdPolicy,
    classify_draft_ack,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let pending = i.get("pending").filter(|v| !v.is_null());
        let ack_seq = os(&i, "ackSequence").unwrap_or_default();
        let seq_matched = pending.map_or(false, |p| !ack_seq.is_empty() && ack_seq == js(p, "sequence"));
        let workspace_ok = !jb(&i, "workspace") || {
            let ack_stream = i.get("ackStreamId").cloned().unwrap_or(Value::Null);
            let active_stream = i.get("activeStreamId").cloned().unwrap_or(Value::Null);
            let ack_target = i.get("ackTargetId").cloned().unwrap_or(Value::Null);
            let pending_target = pending.and_then(|p| p.get("targetId")).cloned().unwrap_or(Value::Null);
            ack_stream == active_stream && ack_target == pending_target
        };
        let text = pending.and_then(|p| p.get("text")).and_then(Value::as_str).unwrap_or("");
        Ok(json!({
            "table": r.table,
            "matchesPendingAck": pending.is_some() && seq_matched && workspace_ok,
            "currentDraftMatchesPending": pending.map_or(false, |p| js(&i, "currentDraftText") == js(p, "text")),
            "needsTrailingAutoEnter": pending.is_some() && !text.ends_with('\r') && !text.ends_with('\n'),
        }))
    },
);

terminal_decide_projection!(decide_draft_ack, ["matchesPendingAck", "currentDraftMatchesPending", "needsTrailingAutoEnter"], ["action", "shouldClearDraft", "shouldScheduleAutoEnter"], []);

classify_value!(
    AndroidTerminalColdPolicy,
    classify_dock_occlusion,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let measured = jf(&i, "pcMeasuredHeightPx");
        let has_measured = measured > 0.0;
        Ok(json!({
            "table": r.table,
            "landscapeFloating": jb(&i, "landscapeFloating"),
            "pcKeyboardOpen": jb(&i, "pcKeyboardOpen"),
            "pcKeyboardFloating": jb(&i, "pcKeyboardFloating"),
            "hasMeasuredPcHeight": has_measured,
            "baseOcclusionPx": jf(&i, "baseOcclusionPx").max(0.0),
            "ceilPcHeightPx": sel(has_measured, measured.ceil(), 0.0),
        }))
    },
);

fn decide_dock_occlusion(_: &AndroidTerminalColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_rules_fields(&f, &["landscapeFloating", "pcKeyboardOpen", "pcKeyboardFloating", "hasMeasuredPcHeight"])?;
    let mode = js(&row, "mode");
    let base = jf(&f, "baseOcclusionPx");
    let fallback = jf(&f["table"], "fallbackPcHeightPx");
    let occ = sel(mode == "zero-landscape-floating", 0.0,
        sel(mode == "pc-keyboard-measured-dominant", base.max(jf(&f, "ceilPcHeightPx")),
            sel(mode == "pc-keyboard-fallback-dominant", base.max(fallback), base)));
    Ok(json!({"mode": row["mode"], "occlusionPx": occ}))
}

classify_value!(
    AndroidTerminalColdPolicy,
    classify_pc_key,
    TerminalValueRequest,
    |r| {
        let i = r.input;
        let ex = i.get("explicitMods").filter(|v| truthy(v));
        let sticky = i.get("stickyMods").cloned().unwrap_or(json!({}));
        let has_sticky = jb(&sticky, "ctrl") || jb(&sticky, "shift") || jb(&sticky, "alt") || jb(&sticky, "meta");
        let pick_mod = |k: &str| -> bool {
            ex.map_or_else(|| jb(&sticky, k), |e| jb(e, k))
        };
        let elapsed = jf(&i, "elapsedSinceSwipeMs");
        Ok(json!({
            "table": r.table,
            "suppressedBySwipe": elapsed >= 0.0 && elapsed < jf(&r.table, "swipeSuppressWindowMs"),
            "canSendInput": jb(&i, "canSendInput"),
            "shouldClearStickyMods": ex.is_none() && !jb(&i, "pcComboMode") && has_sticky,
            "ctrlKey": pick_mod("ctrl"),
            "shiftKey": pick_mod("shift"),
            "altKey": pick_mod("alt"),
            "metaKey": pick_mod("meta"),
        }))
    },
);

fn decide_pc_key(_: &AndroidTerminalColdPolicy, f: Value) -> Result<Value, String> {
    let row = pick_rules_fields(&f, &["suppressedBySwipe", "canSendInput", "shouldClearStickyMods"])?;
    let action = js(&row, "action");
    Ok(json!({
        "action": row["action"],
        "ctrlKey": f["ctrlKey"], "shiftKey": f["shiftKey"], "altKey": f["altKey"], "metaKey": f["metaKey"],
        "shouldDispatch": action == "dispatch-and-clear-sticky-mods" || action == "dispatch-keep-mods",
        "resetStickyMods": action == "dispatch-and-clear-sticky-mods",
    }))
}

// --- generated compile-time chains ---
zterm_chips_linear!(
    pub android_terminal_terminal_keyboard_shell_height_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "terminal_keyboard.shell_height.chips", "shell_height_facts", "classified_terminal_keyboard.shell_height.chips", "shell_height_plan",
    ("classify_terminal_keyboard.shell_height.chips", classify_shell_height), ("decide_terminal_keyboard.shell_height.chips", decide_shell_height),
);
zterm_chips_linear!(
    pub android_terminal_terminal_keyboard_toggle_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "terminal_keyboard.toggle.chips", "keyboard_toggle_facts", "classified_terminal_keyboard.toggle.chips", "keyboard_toggle_plan",
    ("classify_terminal_keyboard.toggle.chips", classify_keyboard_toggle), ("decide_terminal_keyboard.toggle.chips", decide_keyboard_toggle),
);
zterm_chips_linear!(
    pub android_terminal_terminal_keyboard_ime_emit_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "terminal_keyboard.ime_emit.chips", "ime_emit_facts", "classified_terminal_keyboard.ime_emit.chips", "ime_emit_gate",
    ("classify_terminal_keyboard.ime_emit.chips", classify_ime_emit), ("decide_terminal_keyboard.ime_emit.chips", decide_ime_emit),
);
zterm_chips_linear!(
    pub android_terminal_terminal_keyboard_ime_key_route_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "terminal_keyboard.ime_key_route.chips", "ime_key_facts", "classified_terminal_keyboard.ime_key_route.chips", "ime_key_action",
    ("classify_terminal_keyboard.ime_key_route.chips", classify_ime_key_route), ("decide_terminal_keyboard.ime_key_route.chips", decide_ime_key_route),
);

zterm_chips_linear!(
    pub android_terminal_terminal_quickbar_shell_surface_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "terminal_quickbar.shell_surface.chips", "quickbar_surface_facts", "classified_terminal_quickbar.shell_surface.chips", "quickbar_surface_state",
    ("classify_terminal_quickbar.shell_surface.chips", classify_quickbar_surface), ("decide_terminal_quickbar.shell_surface.chips", decide_quickbar_surface),
);
zterm_chips_linear!(
    pub android_terminal_terminal_quickbar_draft_sync_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "terminal_quickbar.draft_sync.chips", "quickbar_draft_facts", "classified_terminal_quickbar.draft_sync.chips", "quickbar_draft_action",
    ("classify_terminal_quickbar.draft_sync.chips", classify_quickbar_draft), ("decide_terminal_quickbar.draft_sync.chips", decide_quickbar_draft),
);
zterm_chips_linear!(
    pub android_terminal_terminal_quickbar_split_tool_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "terminal_quickbar.split_tool.chips", "quickbar_split_facts", "classified_terminal_quickbar.split_tool.chips", "quickbar_split_plan",
    ("classify_terminal_quickbar.split_tool.chips", classify_quickbar_split), ("decide_terminal_quickbar.split_tool.chips", decide_quickbar_split),
);
zterm_chips_linear!(
    pub android_terminal_terminal_quickbar_file_attach_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "terminal_quickbar.file_attach.chips", "quickbar_attach_facts", "classified_terminal_quickbar.file_attach.chips", "quickbar_attach_action",
    ("classify_terminal_quickbar.file_attach.chips", classify_quickbar_attach), ("decide_terminal_quickbar.file_attach.chips", decide_quickbar_attach),
);
zterm_chips_linear!(
    pub android_terminal_terminal_quickbar_row_layout_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "terminal_quickbar.row_layout.chips", "quickbar_orientation_facts", "classified_terminal_quickbar.row_layout.chips", "quickbar_row_layout_plan",
    ("classify_terminal_quickbar.row_layout.chips", classify_quickbar_orientation), ("decide_terminal_quickbar.row_layout.chips", decide_quickbar_row_layout),
);

zterm_chips_linear!(
    pub android_terminal_terminal_page_pane_attach_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "terminal_page.pane_attach_admission.chips", "pane_attach_input", "classified_terminal_page.pane_attach_admission.chips", "pane_attach_plan",
    ("classify_terminal_page.pane_attach_admission.chips", classify_pane_attach), ("decide_terminal_page.pane_attach_admission.chips", decide_pane_attach),
);
zterm_chips_linear!(
    pub android_terminal_terminal_page_tab_swipe_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "terminal_page.tab_swipe.chips", "tab_swipe_input", "classified_terminal_page.tab_swipe.chips", "tab_swipe_plan",
    ("classify_terminal_page.tab_swipe.chips", classify_tab_swipe), ("decide_terminal_page.tab_swipe.chips", decide_tab_swipe),
);
zterm_chips_linear!(
    pub android_terminal_terminal_page_workspace_pane_close_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "terminal_page.workspace_pane_close.chips", "pane_close_input", "classified_terminal_page.workspace_pane_close.chips", "pane_close_plan",
    ("classify_terminal_page.workspace_pane_close.chips", classify_pane_close), ("decide_terminal_page.workspace_pane_close.chips", decide_pane_close),
);
zterm_chips_linear!(
    pub android_terminal_terminal_page_workspace_restore_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "terminal_page.workspace_restore.chips", "workspace_restore_input", "classified_terminal_page.workspace_restore.chips", "workspace_restore_plan",
    ("classify_terminal_page.workspace_restore.chips", classify_workspace_restore), ("decide_terminal_page.workspace_restore.chips", decide_workspace_restore),
);

zterm_chips_linear!(
    pub android_terminal_remote_window_overlay_video_primary_mode_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "remote_window_overlay.video_primary_mode.chips", "video_render_hot_facts", "classified_remote_window_overlay.video_primary_mode.chips", "video_render_mode_plan",
    ("classify_remote_window_overlay.video_primary_mode.chips", classify_video_primary), ("decide_remote_window_overlay.video_primary_mode.chips", decide_video_primary),
);
zterm_chips_linear!(
    pub android_terminal_remote_window_overlay_target_select_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "remote_window_overlay.target_select.chips", "overlay_target_select_facts", "classified_remote_window_overlay.target_select.chips", "overlay_target_select_plan",
    ("classify_remote_window_overlay.target_select.chips", classify_target_select), ("decide_remote_window_overlay.target_select.chips", decide_target_select),
);
zterm_chips_linear!(
    pub android_terminal_remote_window_overlay_fresh_target_match_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "remote_window_overlay.fresh_target_match.chips", "fresh_target_candidate_counts", "classified_remote_window_overlay.fresh_target_match.chips", "fresh_target_match_source",
    ("classify_remote_window_overlay.fresh_target_match.chips", classify_fresh_target), ("decide_remote_window_overlay.fresh_target_match.chips", decide_fresh_target),
);
zterm_chips_linear!(
    pub android_terminal_remote_window_overlay_stream_setup_admit_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "remote_window_overlay.stream_setup_admit.chips", "stream_setup_request_facts", "classified_remote_window_overlay.stream_setup_admit.chips", "stream_setup_admission_plan",
    ("classify_remote_window_overlay.stream_setup_admit.chips", classify_stream_setup), ("decide_remote_window_overlay.stream_setup_admit.chips", decide_stream_setup),
);

zterm_chips_linear!(
    pub android_terminal_remote_window_stream_starter_admission_intent_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "remote_window_stream_starter.admission_intent.chips", "stream_start_admission_facts", "classified_remote_window_stream_starter.admission_intent.chips", "stream_start_admission_intent",
    ("classify_remote_window_stream_starter.admission_intent.chips", classify_stream_start_admission), ("decide_remote_window_stream_starter.admission_intent.chips", decide_stream_start_admission),
);
zterm_chips_linear!(
    pub android_terminal_remote_window_stream_starter_video_profile_mode_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "remote_window_stream_starter.video_profile_mode.chips", "stream_start_video_profile_facts", "classified_remote_window_stream_starter.video_profile_mode.chips", "stream_start_video_profile_mode",
    ("classify_remote_window_stream_starter.video_profile_mode.chips", classify_stream_video_profile), ("decide_remote_window_stream_starter.video_profile_mode.chips", decide_stream_video_profile),
);
zterm_chips_linear!(
    pub android_terminal_remote_window_stream_starter_launch_dispatch_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "remote_window_stream_starter.launch_dispatch.chips", "stream_start_launch_facts", "classified_remote_window_stream_starter.launch_dispatch.chips", "stream_start_launch_action",
    ("classify_remote_window_stream_starter.launch_dispatch.chips", classify_stream_launch), ("decide_remote_window_stream_starter.launch_dispatch.chips", decide_stream_launch),
);
zterm_chips_linear!(
    pub android_terminal_remote_window_stream_starter_settlement_policy_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "remote_window_stream_starter.settlement_policy.chips", "stream_start_settlement_facts", "classified_remote_window_stream_starter.settlement_policy.chips", "stream_start_settlement_action",
    ("classify_remote_window_stream_starter.settlement_policy.chips", classify_stream_settlement), ("decide_remote_window_stream_starter.settlement_policy.chips", decide_stream_settlement),
);

zterm_chips_linear!(
    pub android_terminal_terminal_view_mirror_fixed_bounds_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "terminal_view.mirror_fixed_bounds.chips", "mirror_fixed_bounds_input", "classified_terminal_view.mirror_fixed_bounds.chips", "mirror_fixed_bounds_plan",
    ("classify_terminal_view.mirror_fixed_bounds.chips", classify_mirror_bounds), ("decide_terminal_view.mirror_fixed_bounds.chips", decide_mirror_bounds),
);
zterm_chips_linear!(
    pub android_terminal_terminal_view_follow_scroll_guard_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "terminal_view.follow_scroll_guard.chips", "follow_scroll_guard_input", "classified_terminal_view.follow_scroll_guard.chips", "follow_scroll_guard_plan",
    ("classify_terminal_view.follow_scroll_guard.chips", classify_follow_guard), ("decide_terminal_view.follow_scroll_guard.chips", decide_follow_guard),
);
zterm_chips_linear!(
    pub android_terminal_terminal_view_surface_layer_style_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "terminal_view.surface_layer_style.chips", "surface_layer_style_input", "classified_terminal_view.surface_layer_style.chips", "surface_layer_style_plan",
    ("classify_terminal_view.surface_layer_style.chips", classify_surface_layer), ("decide_terminal_view.surface_layer_style.chips", decide_surface_layer),
);
zterm_chips_linear!(
    pub android_terminal_terminal_view_follow_scroll_target_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "terminal_view.follow_scroll_target.chips", "follow_scroll_target_input", "classified_terminal_view.follow_scroll_target.chips", "follow_scroll_target_plan",
    ("classify_terminal_view.follow_scroll_target.chips", classify_follow_target), ("decide_terminal_view.follow_scroll_target.chips", decide_follow_target),
);

zterm_chips_linear!(
    pub android_terminal_remote_window_overlay_projection_close_dialog_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "remote_window_overlay.close_dialog.chips", "close_dialog_facts", "classified_remote_window_overlay.close_dialog.chips", "close_dialog_projection",
    ("classify_remote_window_overlay.close_dialog.chips", classify_close_dialog), ("decide_remote_window_overlay.close_dialog.chips", decide_close_dialog),
);
zterm_chips_linear!(
    pub android_terminal_remote_window_overlay_projection_aspect_resize_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "remote_window_overlay.aspect_resize.chips", "aspect_resize_facts", "classified_remote_window_overlay.aspect_resize.chips", "aspect_resize_plan",
    ("classify_remote_window_overlay.aspect_resize.chips", classify_aspect_resize), ("decide_remote_window_overlay.aspect_resize.chips", decide_aspect_resize),
);
zterm_chips_linear!(
    pub android_terminal_remote_window_overlay_projection_controller_disposition_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "remote_window_overlay.controller_disposition.chips", "controller_disposition_facts", "classified_remote_window_overlay.controller_disposition.chips", "controller_disposition_plan",
    ("classify_remote_window_overlay.controller_disposition.chips", classify_controller_disposition), ("decide_remote_window_overlay.controller_disposition.chips", decide_controller_disposition),
);

zterm_chips_linear!(
    pub android_terminal_remote_window_message_input_enqueue_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "remote_window.input_enqueue_plan.chips", "raw_remote_window_input", "classified_remote_window.input_enqueue_plan.chips", "remote_window_input_enqueue_plan",
    ("classify_remote_window.input_enqueue_plan.chips", classify_input_enqueue), ("decide_remote_window.input_enqueue_plan.chips", decide_input_enqueue),
);
zterm_chips_linear!(
    pub android_terminal_remote_window_message_input_ack_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "remote_window.input_ack_disposition.chips", "remote_window_input_ack_frame", "classified_remote_window.input_ack_disposition.chips", "remote_window_input_ack_action",
    ("classify_remote_window.input_ack_disposition.chips", classify_input_ack), ("decide_remote_window.input_ack_disposition.chips", decide_input_ack),
);
zterm_chips_linear!(
    pub android_terminal_remote_window_message_atlas_verify_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "remote_window.workspace_atlas_verify.chips", "stream_start_reply_context", "classified_remote_window.workspace_atlas_verify.chips", "workspace_atlas_verification",
    ("classify_remote_window.workspace_atlas_verify.chips", classify_atlas_verify), ("decide_remote_window.workspace_atlas_verify.chips", decide_atlas_verify),
);
zterm_chips_linear!(
    pub android_terminal_remote_window_message_quality_settle_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "remote_window.quality_settle_outcome.chips", "stream_quality_result_status", "classified_remote_window.quality_settle_outcome.chips", "stream_quality_settle_outcome",
    ("classify_remote_window.quality_settle_outcome.chips", classify_quality_settle), ("decide_remote_window.quality_settle_outcome.chips", decide_quality_settle),
);

zterm_chips_linear!(
    pub android_terminal_remote_window_video_quality_zoom_capture_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "remote_window.zoom_capture_factor.chips", "zoom_scale_observation", "classified_remote_window.zoom_capture_factor.chips", "zoom_capture_factor_decision",
    ("classify_remote_window.zoom_capture_factor.chips", classify_zoom_capture), ("decide_remote_window.zoom_capture_factor.chips", decide_zoom_capture),
);
zterm_chips_linear!(
    pub android_terminal_remote_window_video_quality_pressure_classify_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "remote_window.video_pressure_classify.chips", "receiver_stats_sample", "classified_remote_window.video_pressure_classify.chips", "classified_video_pressure",
    ("classify_remote_window.video_pressure_classify.chips", classify_video_pressure), ("decide_remote_window.video_pressure_classify.chips", decide_video_pressure),
);
zterm_chips_linear!(
    pub android_terminal_remote_window_video_quality_adaptive_step_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "remote_window.video_adaptive_step.chips", "adaptive_step_facts", "classified_remote_window.video_adaptive_step.chips", "adaptive_step_outcome",
    ("classify_remote_window.video_adaptive_step.chips", classify_adaptive_step), ("decide_remote_window.video_adaptive_step.chips", decide_adaptive_step),
);
zterm_chips_linear!(
    pub android_terminal_remote_window_video_quality_initial_network_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "remote_window.initial_network_profile.chips", "network_quality_hint", "classified_remote_window.initial_network_profile.chips", "initial_network_tier",
    ("classify_remote_window.initial_network_profile.chips", classify_initial_network), ("decide_remote_window.initial_network_profile.chips", decide_initial_network),
);

zterm_chips_linear!(
    pub android_terminal_remote_window_surface_source_rect_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "remote_window_surface.source_rect.chips", "surface_source_facts", "classified_remote_window_surface.source_rect.chips", "surface_source_projection",
    ("classify_remote_window_surface.source_rect.chips", classify_surface_source), ("decide_remote_window_surface.source_rect.chips", decide_surface_source),
);
zterm_chips_linear!(
    pub android_terminal_remote_window_surface_pinch_disposition_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "remote_window_surface.pinch_disposition.chips", "pinch_facts", "classified_remote_window_surface.pinch_disposition.chips", "pinch_disposition",
    ("classify_remote_window_surface.pinch_disposition.chips", classify_pinch_move), ("decide_remote_window_surface.pinch_disposition.chips", decide_pinch_move),
);
zterm_chips_linear!(
    pub android_terminal_remote_window_surface_classic_double_tap_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "remote_window_surface.classic_double_tap.chips", "double_tap_facts", "classified_remote_window_surface.classic_double_tap.chips", "double_tap_action",
    ("classify_remote_window_surface.classic_double_tap.chips", classify_double_tap), ("decide_remote_window_surface.classic_double_tap.chips", decide_double_tap),
);
zterm_chips_linear!(
    pub android_terminal_remote_window_surface_wheel_route_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "remote_window_surface.wheel_route.chips", "wheel_facts", "classified_remote_window_surface.wheel_route.chips", "wheel_route",
    ("classify_remote_window_surface.wheel_route.chips", classify_surface_wheel), ("decide_remote_window_surface.wheel_route.chips", decide_surface_wheel),
);
zterm_chips_linear!(
    pub android_terminal_remote_window_surface_workspace_pinch_stage_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "remote_window_surface.workspace_pinch_stage.chips", "workspace_pinch_facts", "classified_remote_window_surface.workspace_pinch_stage.chips", "workspace_pinch_stage_action",
    ("classify_remote_window_surface.workspace_pinch_stage.chips", classify_workspace_pinch), ("decide_remote_window_surface.workspace_pinch_stage.chips", decide_workspace_pinch),
);
zterm_chips_linear!(
    pub android_terminal_remote_window_surface_pinch_fullscreen_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "remote_window_surface.pinch_fullscreen_mode.chips", "pinch_fullscreen_facts", "classified_remote_window_surface.pinch_fullscreen_mode.chips", "pinch_fullscreen_action",
    ("classify_remote_window_surface.pinch_fullscreen_mode.chips", classify_pinch_fullscreen), ("decide_remote_window_surface.pinch_fullscreen_mode.chips", decide_pinch_fullscreen),
);
zterm_chips_linear!(
    pub android_terminal_remote_window_surface_long_press_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "remote_window_surface.long_press_action.chips", "surface_long_press_facts", "classified_remote_window_surface.long_press_action.chips", "surface_long_press_action",
    ("classify_remote_window_surface.long_press_action.chips", classify_long_press), ("decide_remote_window_surface.long_press_action.chips", decide_long_press),
);

zterm_chips_linear!(
    pub android_terminal_remote_window_docks_composer_ime_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "remote_window_docks.composer_ime.chips", "composer_ime_facts", "classified_remote_window_docks.composer_ime.chips", "composer_ime_action",
    ("classify_remote_window_docks.composer_ime.chips", classify_composer_ime), ("decide_remote_window_docks.composer_ime.chips", decide_composer_ime),
);
zterm_chips_linear!(
    pub android_terminal_remote_window_docks_draft_ack_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "remote_window_docks.draft_ack.chips", "draft_ack_facts", "classified_remote_window_docks.draft_ack.chips", "draft_ack_settlement",
    ("classify_remote_window_docks.draft_ack.chips", classify_draft_ack), ("decide_remote_window_docks.draft_ack.chips", decide_draft_ack),
);
zterm_chips_linear!(
    pub android_terminal_remote_window_docks_occlusion_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "remote_window_docks.occlusion.chips", "dock_occlusion_facts", "classified_remote_window_docks.occlusion.chips", "dock_occlusion_plan",
    ("classify_remote_window_docks.occlusion.chips", classify_dock_occlusion), ("decide_remote_window_docks.occlusion.chips", decide_dock_occlusion),
);
zterm_chips_linear!(
    pub android_terminal_remote_window_docks_pc_key_dispatch_chips, CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>,
    "remote_window_docks.pc_key_dispatch.chips", "pc_key_facts", "classified_remote_window_docks.pc_key_dispatch.chips", "pc_key_plan",
    ("classify_remote_window_docks.pc_key_dispatch.chips", classify_pc_key), ("decide_remote_window_docks.pc_key_dispatch.chips", decide_pc_key),
);

#[cfg(test)]
mod tests {
    use super::*;
    use pipeline_runtime::ontology::CompositeChip;
    fn eval(c: &impl CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>, table: Value, input: Value) -> Value {
        c.run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, TerminalValueRequest { table, input }).unwrap_or_else(|e| panic!("{e}"))
    }
    #[test]
    fn keyboard_chips_match_tables() {
        let out = eval(&android_terminal_terminal_keyboard_shell_height_chips(), json!([
            {"isAndroid": true, "hasImeActivity": true, "keyboardViewportAlreadyResized": false, "keepPreImeHeight": true, "heightSource": "stable-pre-ime", "syncStableHeight": false}
        ]), json!({"isAndroid": true, "terminalKeyboardRequested": true, "rawShellHeight": 100, "stableLayoutViewportHeight": 640, "currentLayoutViewportHeight": 400}));
        assert_eq!(out["shellHeight"], json!(640.0));
        let out = eval(&android_terminal_terminal_keyboard_ime_key_route_chips(), json!([
            {"sessionEligible": true, "hasRemoteWindowInputContext": true, "action": "forward-remote-window-key"}
        ]), json!({"hasActiveSession": false, "hasRemoteWindowInputContext": true}));
        assert_eq!(out, json!("forward-remote-window-key"));
    }

    #[test]
    fn atlas_verify_matches_by_window_coverage_not_slot_order_or_grid() {
        let table = json!([
            {"hasWorkspacePreparation": false, "requiresAtlasVerify": true, "atlasTopologyMatches": false, "outcome": "reject-atlas-mismatch"},
            {"hasWorkspacePreparation": false, "requiresAtlasVerify": true, "atlasTopologyMatches": true, "outcome": "accept-verified-atlas"}
        ]);
        let selected = json!([
            {"streamTargetId": "app-window:101:102", "videoTarget": {"pid": 101, "windowId": "102"}},
            {"streamTargetId": "app-window:201:202", "videoTarget": {"pid": 201, "windowId": "202"}}
        ]);
        let chip = android_terminal_remote_window_message_atlas_verify_chips();

        for reply in [
            json!({
                "tiledLayout": {
                    "cols": 4,
                    "rows": 2,
                    "slots": [
                        {"targetId": "app-window:999:998", "pid": 999, "windowId": 998},
                        {"targetId": "app-window:201:202", "pid": 201, "windowId": 202},
                        {"targetId": "app-window:101:102", "pid": 101, "windowId": 102}
                    ]
                }
            }),
            json!({
                "workspaceAtlasSlots": [5, 3],
                "tiledLayout": {
                    "cols": 3,
                    "rows": 2,
                    "slots": [
                        {"targetId": "app-window:101:102", "pid": 101, "windowId": 102},
                        {"targetId": "app-window:201:202", "pid": 201, "windowId": 202}
                    ]
                }
            }),
        ] {
            let out = eval(&chip, table.clone(), json!({
                "streamId": "g",
                "hasWorkspacePreparation": false,
                "isCancelled": false,
                "workspaceAtlas": true,
                "selectedTargets": selected,
                "workspaceAtlasSlots": [1, 2],
                "reply": reply
            }));
            assert_eq!(out["outcome"], json!("accept-verified-atlas"));
            assert!(out["errorMessage"].is_null());
        }

        for bad_reply in [
            json!({}),
            json!({"tiledLayout": {"cols": 2, "rows": 2, "slots": []}}),
            json!({"tiledLayout": {"cols": 2, "rows": 2, "slots": [
                {"targetId": "app-window:101:102", "pid": 101, "windowId": 102}
            ]}}),
            json!({"tiledLayout": {"cols": 2, "rows": 2, "slots": [
                {"targetId": "app-window:101:102", "pid": 101, "windowId": 999},
                {"targetId": "app-window:201:202", "pid": 201, "windowId": 202}
            ]}}),
            json!({"tiledLayout": {"cols": 2, "rows": 2, "slots": [
                {"targetId": "app-window:101:102", "pid": 777, "windowId": 102},
                {"targetId": "app-window:201:202", "pid": 201, "windowId": 202}
            ]}}),
        ] {
            let out = eval(&chip, table.clone(), json!({
                "streamId": "g",
                "hasWorkspacePreparation": false,
                "isCancelled": false,
                "workspaceAtlas": true,
                "selectedTargets": selected,
                "workspaceAtlasSlots": [1, 2],
                "reply": bad_reply
            }));
            assert_eq!(out["outcome"], json!("reject-atlas-mismatch"));
            assert_eq!(out["errorMessage"], json!("主机返回的画面未包含全部请求的窗口"));
        }
    }
}
