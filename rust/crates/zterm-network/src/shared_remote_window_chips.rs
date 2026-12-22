// @chip:circuit-pure
//! Pure shared remote-window table-policy circuits.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::lut;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, Copy, Default)]
pub struct SharedRemoteWindowColdPolicy;

pub const DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY: SharedRemoteWindowColdPolicy = SharedRemoteWindowColdPolicy;

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SharedRemoteWindowValueRequest {
    #[serde(default)]
    pub table: Value,
    #[serde(default)]
    pub input: Value,
}

fn jb(v: &Value, k: &str) -> bool { v.get(k).and_then(Value::as_bool).unwrap_or(false) }
fn jf(v: &Value, k: &str) -> f64 { v.get(k).and_then(Value::as_f64).unwrap_or(0.0) }
fn of(v: &Value, k: &str) -> Option<f64> { v.get(k).and_then(Value::as_f64) }
fn js(v: &Value, k: &str) -> String { v.get(k).and_then(Value::as_str).unwrap_or("").to_string() }
fn arr(v: &Value, k: &str) -> Vec<Value> { v.get(k).and_then(Value::as_array).cloned().unwrap_or_default() }
fn rows(v: &Value) -> Vec<Value> { v.as_array().cloned().unwrap_or_default() }
fn sel<T>(c: bool, a: T, b: T) -> T { c.then_some(a).unwrap_or(b) }
fn round_js(x: f64) -> f64 { (x + 0.5).floor() }
fn clamp(v: f64, lo: f64, hi: f64) -> f64 { v.max(lo).min(hi) }
fn finite_pos(x: f64) -> bool { x.is_finite() && x > 0.0 }
fn is_int(x: f64) -> bool { x.is_finite() && x.fract() == 0.0 }

fn row_matches(row: &Value, facts: &Value) -> bool {
    facts.as_object().map_or(false, |m| {
        m.iter().all(|(k, v)| {
            row.get(k).map_or(true, |rv| rv.is_null() || rv == &json!("*") || rv == v)
        })
    })
}
fn lookup(table: &Value, facts: &Value) -> Result<Value, String> {
    let rs = rows(table);
    lut::lookup_unique(&rs, |row| row_matches(row, facts)).cloned().map_err(|e| e.to_string())
}

// --- app stream routing ---
fn classify_app_stream_routing(_: &SharedRemoteWindowColdPolicy, r: SharedRemoteWindowValueRequest) -> Result<Value, String> {
    let i = r.input;
    let facts = json!({
        "targetKind": js(&i, "targetKind"),
        "hasExistingApps": jf(&i, "existingHostAppCount") >= 1.0,
        "hostSupportsVirtualDisplay": jb(&i, "hostSupportsVirtualDisplay"),
        "hostVirtualDisplayInUse": jb(&i, "hostVirtualDisplayInUse"),
        "userChoice": js(&i, "userChoice"),
    });
    let row = lookup(&r.table, &facts)?;
    Ok(json!({"action": row["action"]}))
}
fn decide_app_stream_routing(_: &SharedRemoteWindowColdPolicy, f: Value) -> Result<Value, String> { Ok(json!({"action": f["action"]})) }

// --- display app mover ---
fn classify_display_app_mover(_: &SharedRemoteWindowColdPolicy, r: SharedRemoteWindowValueRequest) -> Result<Value, String> {
    let facts = json!({"isDisplay": jb(&r.input, "isDisplay"), "isVirtual": jb(&r.input, "isVirtual")});
    let row = lookup(&r.table, &facts)?;
    Ok(json!({
        "visible": row["visible"],
        "mode": row["mode"],
        "defaultFullscreen": row["defaultFullscreen"],
        "buttonLabel": row["buttonLabel"],
        "panelTitle": row["panelTitle"],
        "itemActionLabel": row["itemActionLabel"],
    }))
}
fn decide_display_app_mover(_: &SharedRemoteWindowColdPolicy, f: Value) -> Result<Value, String> { Ok(f) }

// --- focus canvas backend / atlas crop ---
fn classify_focus_backend(_: &SharedRemoteWindowColdPolicy, r: SharedRemoteWindowValueRequest) -> Result<Value, String> {
    let facts = json!({
        "contextLost": jb(&r.input, "contextLost"),
        "webgl2Available": jb(&r.input, "webgl2Available"),
        "webgl1Available": jb(&r.input, "webgl1Available"),
    });
    let row = lookup(&r.table, &facts)?;
    Ok(json!({"backend": row["backend"]}))
}
fn decide_focus_backend(_: &SharedRemoteWindowColdPolicy, f: Value) -> Result<Value, String> { Ok(json!({"backend": f["backend"]})) }

fn classify_atlas_focus_uv_crop(_: &SharedRemoteWindowColdPolicy, r: SharedRemoteWindowValueRequest) -> Result<Value, String> {
    let i = r.input;
    let video_w = of(&i, "videoWidth");
    let video_h = of(&i, "videoHeight");
    let crop_x = of(&i, "cropX");
    let crop_y = of(&i, "cropY");
    let crop_w = of(&i, "cropW");
    let crop_h = of(&i, "cropH");
    let has_video = video_w.is_some_and(finite_pos) && video_h.is_some_and(finite_pos);
    let has_crop = crop_x.is_some_and(f64::is_finite) && crop_y.is_some_and(f64::is_finite)
        && crop_w.is_some_and(|v| v.is_finite() && v > 0.0)
        && crop_h.is_some_and(|v| v.is_finite() && v > 0.0);
    let video_w = video_w.unwrap_or(0.0);
    let video_h = video_h.unwrap_or(0.0);
    let crop_x = crop_x.unwrap_or(0.0);
    let crop_y = crop_y.unwrap_or(0.0);
    let crop_w = crop_w.unwrap_or(0.0);
    let crop_h = crop_h.unwrap_or(0.0);
    let row = lookup(&r.table, &json!({"hasValidVideo": has_video, "hasValidCrop": has_crop}))?;
    let full = js(&row, "mode") == "full-frame";
    let vw = sel(full, 1.0, video_w);
    let vh = sel(full, 1.0, video_h);
    let u0 = sel(full, 0.0, clamp(crop_x / vw, 0.0, 1.0));
    let v0 = sel(full, 0.0, clamp(crop_y / vh, 0.0, 1.0));
    let u1 = sel(full, 1.0, clamp((crop_x + crop_w) / vw, u0, 1.0));
    let v1 = sel(full, 1.0, clamp((crop_y + crop_h) / vh, v0, 1.0));
    Ok(json!({"u0": u0, "v0": v0, "u1": u1, "v1": v1}))
}
fn decide_atlas_focus_uv_crop(_: &SharedRemoteWindowColdPolicy, f: Value) -> Result<Value, String> { Ok(f) }

// --- game mode policy ---
fn classify_game_mode_profile(_: &SharedRemoteWindowColdPolicy, r: SharedRemoteWindowValueRequest) -> Result<Value, String> {
    let path_kind = r.input.get("pathKind").and_then(Value::as_str).filter(|s| !s.is_empty()).unwrap_or("unknown").to_string();
    let row = lookup(&r.table, &json!({"gameMode": jb(&r.input, "gameMode"), "pathKind": path_kind}))?;
    Ok(json!({"decision": row["decision"]}))
}
fn decide_game_mode_profile(_: &SharedRemoteWindowColdPolicy, f: Value) -> Result<Value, String> { Ok(f["decision"].clone()) }

fn classify_game_mode_capture_policy(_: &SharedRemoteWindowColdPolicy, r: SharedRemoteWindowValueRequest) -> Result<Value, String> {
    let row = lookup(&r.table, &json!({"gameMode": jb(&r.input, "gameMode")}))?;
    Ok(json!({"policy": row["policy"]}))
}
fn decide_game_mode_capture_policy(_: &SharedRemoteWindowColdPolicy, f: Value) -> Result<Value, String> { Ok(f["policy"].clone()) }

fn classify_game_mode_capture_bounds(_: &SharedRemoteWindowColdPolicy, r: SharedRemoteWindowValueRequest) -> Result<Value, String> {
    let i = r.input;
    let req_w = round_js(jf(&i, "requestedWidth")).max(2.0);
    let req_h = round_js(jf(&i, "requestedHeight")).max(2.0);
    let row = lookup(&r.table, &json!({"gameMode": jb(&i, "gameMode")}))?;
    let cap = row["policy"].get("capToTargetDisplay").and_then(Value::as_bool).unwrap_or(false);
    let dw = of(&i, "targetDisplayWidthPx");
    let dh = of(&i, "targetDisplayHeightPx");
    let valid_display = dw.map_or(false, finite_pos) && dh.map_or(false, finite_pos);
    let use_cap = cap && valid_display;
    let disp_w = sel(use_cap, dw.unwrap_or(1.0), 1.0);
    let disp_h = sel(use_cap, dh.unwrap_or(1.0), 1.0);
    let req_land = req_w >= req_h;
    let disp_land = disp_w >= disp_h;
    let same = req_land == disp_land;
    let box_w = sel(same, disp_w, disp_h);
    let box_h = sel(same, disp_h, disp_w);
    let scale = 1.0_f64.min(box_w / req_w).min(box_h / req_h);
    let scaled_w = (round_js(req_w * scale) as i64 & !1).max(320);
    let scaled_h = (round_js(req_h * scale) as i64 & !1).max(240);
    Ok(json!({
        "width": sel(use_cap, scaled_w, req_w as i64),
        "height": sel(use_cap, scaled_h, req_h as i64),
    }))
}
fn decide_game_mode_capture_bounds(_: &SharedRemoteWindowColdPolicy, f: Value) -> Result<Value, String> { Ok(f) }

// --- gamepad projection ---
fn norm_axis(value: Option<f64>, invert_y: bool, deadzone: f64) -> i64 {
    let raw = value.filter(|v| v.is_finite());
    let clamped = raw.map_or(0.0, |v| clamp(v, -1.0, 1.0));
    let keep = clamped.abs() >= deadzone;
    let sign = sel(clamped >= 0.0, 1.0, -1.0);
    let rescaled = sel(keep, ((clamped.abs() - deadzone) / (1.0 - deadzone)) * sign, 0.0);
    let oriented = sel(invert_y, -rescaled, rescaled);
    sel(oriented >= 0.0, round_js(oriented * 32767.0).min(32767.0) as i64, round_js(oriented * 32768.0).max(-32768.0) as i64)
}
fn norm_trigger(btn: &Value) -> i64 {
    let pressed = jb(btn, "pressed");
    let value = of(btn, "value").filter(|v| v.is_finite());
    let raw = value.unwrap_or(sel(pressed, 1.0, 0.0));
    round_js(clamp(clamp(raw, 0.0, 1.0) * 255.0, 0.0, 255.0)) as i64
}
fn classify_gamepad_projection(_: &SharedRemoteWindowColdPolicy, r: SharedRemoteWindowValueRequest) -> Result<Value, String> {
    let i = r.input;
    let gamepad = &i["gamepad"];
    let map_rows = rows(&r.table);
    let buttons_arr = arr(gamepad, "buttons");
    let mut mask: i64 = 0;
    for entry in map_rows {
        let idx = jf(&entry, "index") as usize;
        let btn = buttons_arr.get(idx).cloned().unwrap_or(Value::Null);
        let value_on = of(&btn, "value").map_or(false, |v| v > 0.5);
        let on = jb(&btn, "pressed") || value_on;
        mask |= sel(on, jf(&entry, "mask") as i64, 0);
    }
    let override_idx = of(&i, "padIndexOverride");
    let gp_idx = of(gamepad, "index").unwrap_or(0.0);
    let raw_idx = override_idx.unwrap_or(gp_idx);
    let pad_index = clamp(raw_idx.trunc(), 0.0, 3.0) as i64;
    let connected = gamepad.get("connected").and_then(Value::as_bool).unwrap_or(true);
    let axes = arr(gamepad, "axes");
    let axis = |n: usize| axes.get(n).and_then(Value::as_f64);
    let lt = buttons_arr.get(6).cloned().unwrap_or(Value::Null);
    let rt = buttons_arr.get(7).cloned().unwrap_or(Value::Null);
    Ok(json!({
        "kind": "gamepad",
        "padIndex": pad_index,
        "connected": connected,
        "buttons": mask,
        "leftTrigger": norm_trigger(&lt),
        "rightTrigger": norm_trigger(&rt),
        "thumbLx": norm_axis(axis(0), false, 0.08),
        "thumbLy": norm_axis(axis(1), true, 0.08),
        "thumbRx": norm_axis(axis(2), false, 0.08),
        "thumbRy": norm_axis(axis(3), true, 0.08),
    }))
}
fn decide_gamepad_projection(_: &SharedRemoteWindowColdPolicy, f: Value) -> Result<Value, String> { Ok(f) }

// --- remote audio command ---
fn classify_remote_audio_command(_: &SharedRemoteWindowColdPolicy, r: SharedRemoteWindowValueRequest) -> Result<Value, String> {
    let row = lookup(&r.table, &json!({
        "streaming": jb(&r.input, "streaming"),
        "desiredEnabled": jb(&r.input, "desiredEnabled"),
        "active": jb(&r.input, "active"),
    }))?;
    Ok(json!({"command": row["command"]}))
}
fn decide_remote_audio_command(_: &SharedRemoteWindowColdPolicy, f: Value) -> Result<Value, String> { Ok(json!({"command": f["command"]})) }

// --- source picker ---
fn classify_source_picker_visible_kinds(_: &SharedRemoteWindowColdPolicy, r: SharedRemoteWindowValueRequest) -> Result<Value, String> {
    let row = lookup(&r.table, &json!({
        "supportsStream": jb(&r.input, "supportsStream"),
        "hasBrowserCapability": jb(&r.input, "hasBrowserCapability"),
    }))?;
    Ok(json!({"kinds": row["kinds"]}))
}
fn decide_source_picker_visible_kinds(_: &SharedRemoteWindowColdPolicy, f: Value) -> Result<Value, String> { Ok(json!({"kinds": f["kinds"]})) }

fn classify_source_picker_shared_group(_: &SharedRemoteWindowColdPolicy, r: SharedRemoteWindowValueRequest) -> Result<Value, String> {
    let row = lookup(&r.table, &json!({
        "supportsStream": jb(&r.input, "supportsStream"),
        "groupStatus": js(&r.input, "groupStatus"),
    }))?;
    Ok(json!({"showInSharedSection": row["showInSharedSection"]}))
}
fn decide_source_picker_shared_group(_: &SharedRemoteWindowColdPolicy, f: Value) -> Result<Value, String> { Ok(json!({"showInSharedSection": f["showInSharedSection"]})) }

fn classify_source_picker_launcher(_: &SharedRemoteWindowColdPolicy, r: SharedRemoteWindowValueRequest) -> Result<Value, String> {
    let row = lookup(&r.table, &json!({
        "supportsStream": jb(&r.input, "supportsStream"),
        "hasLiveOrSavedGroup": jb(&r.input, "hasLiveOrSavedGroup"),
        "hasBrowserCapability": jb(&r.input, "hasBrowserCapability"),
    }))?;
    Ok(json!({"actions": row["actions"]}))
}
fn decide_source_picker_launcher(_: &SharedRemoteWindowColdPolicy, f: Value) -> Result<Value, String> { Ok(json!({"actions": f["actions"]})) }

// --- stage side gutter ---
fn classify_stage_side_gutter(_: &SharedRemoteWindowColdPolicy, r: SharedRemoteWindowValueRequest) -> Result<Value, String> {
    let i = r.input;
    let stage_w = jf(&i, "stageWidth");
    let stage_h = jf(&i, "stageHeight");
    let rect = &i["contentRect"];
    let has_rect = rect.is_object();
    let blocked = jb(&i, "pipActive") || jb(&i, "immersiveFullscreen")
        || !i.get("controlsVisible").and_then(Value::as_bool).unwrap_or(true)
        || !has_rect || stage_w <= 0.0 || stage_h < 280.0;
    let left_g = sel(has_rect, jf(rect, "left").floor().max(0.0), 0.0);
    let right_raw = stage_w - (jf(rect, "left") + jf(rect, "width"));
    let right_g = sel(has_rect, right_raw.floor().max(0.0), 0.0);
    let has_room = left_g >= 76.0 && right_g >= 76.0;
    let row = lookup(&r.table, &json!({"blocked": blocked, "hasSideRoom": has_room}))?;
    let rails = js(&row, "mode") == "side-rails";
    let left_rail = sel(rails, clamp(left_g - 12.0, 64.0, 112.0), 0.0);
    let right_rail = sel(rails, clamp(right_g - 12.0, 64.0, 112.0), 0.0);
    Ok(json!({
        "mode": sel(rails, "side-rails", "corner-dock"),
        "leftGutterPx": left_g,
        "rightGutterPx": right_g,
        "leftRailWidth": left_rail,
        "rightRailWidth": right_rail,
    }))
}
fn decide_stage_side_gutter(_: &SharedRemoteWindowColdPolicy, f: Value) -> Result<Value, String> { Ok(f) }

// --- atlas bandwidth strategy ---
fn normalize_strategy(table: &Value, raw: &Value, fallback_scaling: Option<bool>) -> String {
    let candidate = raw.as_str().map(|s| s.trim().to_lowercase());
    let aliases = table.get("aliases").cloned().unwrap_or_else(|| json!({}));
    let matched = candidate.and_then(|c| aliases.get(&c).and_then(Value::as_str).map(str::to_string));
    matched.unwrap_or_else(|| {
        fallback_scaling.map_or("primary-high-fps".to_string(), |b| sel(b, "primary-quarter", "primary-high-fps").to_string())
    })
}
fn strategy_spec(table: &Value, strategy: &Value, fallback_scaling: Option<bool>) -> Value {
    let normalized = normalize_strategy(table, strategy, fallback_scaling);
    let rules = table.get("rules").cloned().unwrap_or_else(|| json!([]));
    let rs = rows(&rules);
    rs.iter().find(|row| js(row, "strategy") == normalized).cloned()
        .unwrap_or_else(|| rs.first().cloned().unwrap_or_else(|| json!({"strategy": "primary-high-fps"})))
}
fn classify_atlas_normalize(_: &SharedRemoteWindowColdPolicy, r: SharedRemoteWindowValueRequest) -> Result<Value, String> {
    Ok(json!({"strategy": normalize_strategy(&r.table, &r.input["strategy"], r.input.get("fallbackScalingBool").and_then(Value::as_bool))}))
}
fn decide_atlas_normalize(_: &SharedRemoteWindowColdPolicy, f: Value) -> Result<Value, String> { Ok(json!({"strategy": f["strategy"]})) }

fn classify_atlas_spec(_: &SharedRemoteWindowColdPolicy, r: SharedRemoteWindowValueRequest) -> Result<Value, String> {
    let spec = strategy_spec(&r.table, &r.input["strategy"], r.input.get("fallbackScalingBool").and_then(Value::as_bool));
    Ok(json!({"spec": spec}))
}
fn decide_atlas_spec(_: &SharedRemoteWindowColdPolicy, f: Value) -> Result<Value, String> { Ok(f["spec"].clone()) }

fn classify_atlas_decompose(_: &SharedRemoteWindowColdPolicy, r: SharedRemoteWindowValueRequest) -> Result<Value, String> {
    let spec = strategy_spec(&r.table, &r.input["strategy"], r.input.get("fallbackScalingBool").and_then(Value::as_bool));
    Ok(json!({
        "secondaryQuarterScale": jb(&spec, "primarySecondaryScaling"),
        "secondaryLowFps": jb(&spec, "secondaryFpsThrottle"),
        "dynamicWeakNetScale": jb(&spec, "allowDynamicResolutionScale"),
    }))
}
fn decide_atlas_decompose(_: &SharedRemoteWindowColdPolicy, f: Value) -> Result<Value, String> { Ok(f) }

fn classify_atlas_from_axes(_: &SharedRemoteWindowColdPolicy, r: SharedRemoteWindowValueRequest) -> Result<Value, String> {
    let i = r.input;
    let axes = json!({
        "secondaryQuarterScale": jb(&i, "secondaryQuarterScale"),
        "secondaryLowFps": jb(&i, "secondaryLowFps"),
        "dynamicWeakNetScale": jb(&i, "dynamicWeakNetScale"),
    });
    let rs = r.table.get("axes").and_then(Value::as_array).cloned().unwrap_or_default();
    let row = rs.iter().find(|row| row_matches(row, &axes));
    let strategy = row.map_or("uniform-native".to_string(), |r| js(r, "strategy"));
    Ok(json!({"strategy": strategy}))
}
fn decide_atlas_from_axes(_: &SharedRemoteWindowColdPolicy, f: Value) -> Result<Value, String> { Ok(json!({"strategy": f["strategy"]})) }

// --- stream visibility ---
fn classify_stream_visibility(_: &SharedRemoteWindowColdPolicy, r: SharedRemoteWindowValueRequest) -> Result<Value, String> {
    let row = lookup(&r.table, &json!({
        "appForeground": jb(&r.input, "appForeground"),
        "isFocused": jb(&r.input, "isFocused"),
        "isVisibleInPreview": jb(&r.input, "isVisibleInPreview"),
        "isAtlas": jb(&r.input, "isAtlas"),
    }))?;
    Ok(json!({"decision": row["decision"]}))
}
fn decide_stream_visibility(_: &SharedRemoteWindowColdPolicy, f: Value) -> Result<Value, String> { Ok(f["decision"].clone()) }

// --- thumbnail canvas projection ---
fn classify_thumbnail_projection(_: &SharedRemoteWindowColdPolicy, r: SharedRemoteWindowValueRequest) -> Result<Value, String> {
    let i = r.input;
    let vw = jf(&i, "videoWidth");
    let vh = jf(&i, "videoHeight");
    let lw = jf(&i, "layoutWidth");
    let lh = jf(&i, "layoutHeight");
    let ox = jf(&i, "slotOffsetX");
    let oy = jf(&i, "slotOffsetY");
    let sw_in = jf(&i, "slotWidth");
    let sh_in = jf(&i, "slotHeight");
    let cw = jf(&i, "containerWidth");
    let ch = jf(&i, "containerHeight");
    let has_source = finite_pos(vw) && finite_pos(vh) && finite_pos(lw) && finite_pos(lh) && finite_pos(sw_in) && finite_pos(sh_in);
    let has_container = finite_pos(cw) && finite_pos(ch);
    let within = has_source && ox >= 0.0 && oy >= 0.0 && ox + sw_in <= lw + 1.0 && oy + sh_in <= lh + 1.0;
    let row = lookup(&r.table, &json!({
        "hasValidSource": has_source,
        "hasValidContainer": has_container,
        "slotWithinLayout": within,
        "isAtlas": jb(&i, "isAtlas"),
    }))?;
    let skip = js(&row, "action") == "skip";
    let scale_x = vw / lw;
    let scale_y = vh / lh;
    let max_x = (vw.floor() - 1.0).max(0.0);
    let max_y = (vh.floor() - 1.0).max(0.0);
    let sx = clamp((ox * scale_x).floor(), 0.0, max_x);
    let sy = clamp((oy * scale_y).floor(), 0.0, max_y);
    let sw = clamp(round_js(sw_in * scale_x), 1.0, (vw.floor() - sx).max(1.0));
    let sh = clamp(round_js(sh_in * scale_y), 1.0, (vh.floor() - sy).max(1.0));
    let dpr_raw = of(&i, "devicePixelRatio").filter(|v| v.is_finite()).unwrap_or(1.0);
    let dpr = clamp(dpr_raw, 1.0, 2.0);
    let canvas_w = clamp(round_js(cw * dpr), 1.0, 640.0);
    let canvas_h = clamp(round_js(ch * dpr), 1.0, 640.0);
    let source_aspect = sw / sh.max(1.0);
    let container_aspect = canvas_w / canvas_h.max(1.0);
    let aspect_delta = (source_aspect - container_aspect).abs() / source_aspect.max(container_aspect);
    let fit = (canvas_w / sw).min(canvas_h / sh);
    let dw = round_js(sw * fit).max(1.0);
    let dh = round_js(sh * fit).max(1.0);
    let dx = round_js((canvas_w - dw) / 2.0);
    let dy = round_js((canvas_h - dh) / 2.0);
    let fits = aspect_delta <= 0.08;
    Ok(sel(skip, json!({"action": "skip"}), json!({
        "action": "draw-contain-cleared",
        "canvasWidth": canvas_w,
        "canvasHeight": canvas_h,
        "sx": sx, "sy": sy, "sw": sw, "sh": sh,
        "dx": sel(fits, 0.0, dx), "dy": sel(fits, 0.0, dy),
        "dw": sel(fits, canvas_w, dw), "dh": sel(fits, canvas_h, dh),
    })))
}
fn decide_thumbnail_projection(_: &SharedRemoteWindowColdPolicy, f: Value) -> Result<Value, String> { Ok(f) }

// --- virtual controls tap / drag ---
fn is_modifier_key_spec(spec: &Value) -> bool {
    let key = js(spec, "key");
    let code = js(spec, "code");
    ["Control", "Alt", "Shift", "Meta"].contains(&key.as_str())
        || ["ControlLeft", "ControlRight", "AltLeft", "AltRight", "ShiftLeft", "ShiftRight", "MetaLeft", "MetaRight"].contains(&code.as_str())
}
fn tap_rule_matches(rule_id: &str, widget: &Value) -> bool {
    let key_seq_len = arr(widget, "keySequence").len();
    let text_seq = js(widget, "textSequence");
    let spec = &widget["keySpec"];
    let is_modifier = is_modifier_key_spec(spec) && key_seq_len == 0 && text_seq.is_empty();
    let single_key = !js(spec, "key").is_empty() && !js(spec, "code").is_empty();
    (rule_id == "latched-modifier" && is_modifier)
        || (rule_id == "key-sequence-macro" && key_seq_len > 0)
        || (rule_id == "text-sequence-command" && !text_seq.is_empty())
        || (rule_id == "single-key-spec" && single_key)
        || rule_id == "no-op"
}
fn classify_virtual_control_tap(_: &SharedRemoteWindowColdPolicy, r: SharedRemoteWindowValueRequest) -> Result<Value, String> {
    let rs = rows(&r.table);
    let widget = r.input;
    let action = rs.iter()
        .find(|row| tap_rule_matches(&js(row, "ruleId"), &widget))
        .map_or("none".to_string(), |row| js(row, "action"));
    Ok(json!({"action": action}))
}
fn decide_virtual_control_tap(_: &SharedRemoteWindowColdPolicy, f: Value) -> Result<Value, String> { Ok(json!({"action": f["action"]})) }

fn drag_rule_matches(rule_id: &str, facts: &Value) -> bool {
    let editing = jb(facts, "editing");
    let kind = js(facts, "kind");
    let collapsed = jb(facts, "collapsed");
    let scroll_zone = jb(facts, "isScrollZone");
    (rule_id == "editing-immediate-drag" && editing)
        || (rule_id == "collapsed-virtual-mouse-short-drag" && !editing && kind == "virtual-mouse" && collapsed)
        || (rule_id == "expanded-mouse-wheel-local" && !editing && kind == "virtual-mouse" && !collapsed && scroll_zone)
        || (rule_id == "expanded-mouse-body-short-drag" && !editing && kind == "virtual-mouse" && !collapsed)
        || rule_id == "fixed-widget-long-press-drag"
}
fn classify_virtual_control_drag(_: &SharedRemoteWindowColdPolicy, r: SharedRemoteWindowValueRequest) -> Result<Value, String> {
    let rs = rows(&r.table);
    let facts = r.input;
    let mode = rs.iter()
        .find(|row| drag_rule_matches(&js(row, "ruleId"), &facts))
        .map_or("long-press-drag".to_string(), |row| js(row, "mode"));
    Ok(json!({"mode": mode}))
}
fn decide_virtual_control_drag(_: &SharedRemoteWindowColdPolicy, f: Value) -> Result<Value, String> { Ok(json!({"mode": f["mode"]})) }

// --- virtual display validation ---
fn classify_virtual_display_validation(_: &SharedRemoteWindowColdPolicy, r: SharedRemoteWindowValueRequest) -> Result<Value, String> {
    let w = jf(&r.input, "width");
    let h = jf(&r.input, "height");
    let even_range = is_int(w) && is_int(h) && w >= 320.0 && w <= 4096.0 && h >= 320.0 && h <= 4096.0
        && w % 2.0 == 0.0 && h % 2.0 == 0.0;
    let within = even_range && w * h <= 8_388_608.0;
    let row = lookup(&r.table, &json!({"evenInRange": even_range, "withinArea": within}))?;
    Ok(json!({"error": row["error"]}))
}
fn decide_virtual_display_validation(_: &SharedRemoteWindowColdPolicy, f: Value) -> Result<Value, String> { Ok(json!({"error": f["error"]})) }
#[compile_chips(typed)]
pub fn shared_remote_window_app_stream_routing_chips() -> impl CompositeChip<SharedRemoteWindowColdPolicy, SharedRemoteWindowValueRequest, Value> {
    StaticChain::bind_chips("app_stream_routing.decide.chips", "app_stream_routing_facts", "app_stream_routing_action", [
        Chip::new("classify_app_stream_routing", "app_stream_routing_facts", "classified_app_stream_routing", Effect::Pure, classify_app_stream_routing),
        Chip::new("decide_app_stream_routing", "classified_app_stream_routing", "app_stream_routing_action", Effect::Pure, decide_app_stream_routing),
    ])
}
#[compile_chips(typed)]
pub fn shared_remote_window_display_app_mover_chips() -> impl CompositeChip<SharedRemoteWindowColdPolicy, SharedRemoteWindowValueRequest, Value> {
    StaticChain::bind_chips("display_app_mover.resolve.chips", "display_app_mover_facts", "display_app_mover_mode", [
        Chip::new("classify_display_app_mover", "display_app_mover_facts", "classified_display_app_mover", Effect::Pure, classify_display_app_mover),
        Chip::new("decide_display_app_mover", "classified_display_app_mover", "display_app_mover_mode", Effect::Pure, decide_display_app_mover),
    ])
}
#[compile_chips(typed)]
pub fn shared_remote_window_focus_canvas_backend_chips() -> impl CompositeChip<SharedRemoteWindowColdPolicy, SharedRemoteWindowValueRequest, Value> {
    StaticChain::bind_chips("focus_canvas.backend.chips", "focus_canvas_backend_facts", "focus_canvas_backend", [
        Chip::new("classify_focus_canvas_backend", "focus_canvas_backend_facts", "classified_focus_canvas_backend", Effect::Pure, classify_focus_backend),
        Chip::new("decide_focus_canvas_backend", "classified_focus_canvas_backend", "focus_canvas_backend", Effect::Pure, decide_focus_backend),
    ])
}
#[compile_chips(typed)]
pub fn shared_remote_window_atlas_focus_uv_crop_chips() -> impl CompositeChip<SharedRemoteWindowColdPolicy, SharedRemoteWindowValueRequest, Value> {
    StaticChain::bind_chips("focus_canvas.atlas_uv_crop.chips", "atlas_focus_uv_crop_params", "atlas_focus_uv_crop", [
        Chip::new("classify_atlas_focus_uv_crop", "atlas_focus_uv_crop_params", "classified_atlas_focus_uv_crop", Effect::Pure, classify_atlas_focus_uv_crop),
        Chip::new("decide_atlas_focus_uv_crop", "classified_atlas_focus_uv_crop", "atlas_focus_uv_crop", Effect::Pure, decide_atlas_focus_uv_crop),
    ])
}
#[compile_chips(typed)]
pub fn shared_remote_window_game_mode_profile_chips() -> impl CompositeChip<SharedRemoteWindowColdPolicy, SharedRemoteWindowValueRequest, Value> {
    StaticChain::bind_chips("game_mode.profile.chips", "game_mode_profile_facts", "game_mode_profile_decision", [
        Chip::new("classify_game_mode_profile", "game_mode_profile_facts", "classified_game_mode_profile", Effect::Pure, classify_game_mode_profile),
        Chip::new("decide_game_mode_profile", "classified_game_mode_profile", "game_mode_profile_decision", Effect::Pure, decide_game_mode_profile),
    ])
}
#[compile_chips(typed)]
pub fn shared_remote_window_game_mode_capture_policy_chips() -> impl CompositeChip<SharedRemoteWindowColdPolicy, SharedRemoteWindowValueRequest, Value> {
    StaticChain::bind_chips("game_mode.capture_policy.chips", "game_mode_capture_facts", "game_mode_capture_policy", [
        Chip::new("classify_game_mode_capture_policy", "game_mode_capture_facts", "classified_game_mode_capture_policy", Effect::Pure, classify_game_mode_capture_policy),
        Chip::new("decide_game_mode_capture_policy", "classified_game_mode_capture_policy", "game_mode_capture_policy", Effect::Pure, decide_game_mode_capture_policy),
    ])
}
#[compile_chips(typed)]
pub fn shared_remote_window_game_mode_capture_bounds_chips() -> impl CompositeChip<SharedRemoteWindowColdPolicy, SharedRemoteWindowValueRequest, Value> {
    StaticChain::bind_chips("game_mode.capture_bounds.chips", "game_mode_capture_bounds_facts", "game_mode_capture_bounds", [
        Chip::new("classify_game_mode_capture_bounds", "game_mode_capture_bounds_facts", "classified_game_mode_capture_bounds", Effect::Pure, classify_game_mode_capture_bounds),
        Chip::new("decide_game_mode_capture_bounds", "classified_game_mode_capture_bounds", "game_mode_capture_bounds", Effect::Pure, decide_game_mode_capture_bounds),
    ])
}
#[compile_chips(typed)]
pub fn shared_remote_window_gamepad_projection_chips() -> impl CompositeChip<SharedRemoteWindowColdPolicy, SharedRemoteWindowValueRequest, Value> {
    StaticChain::bind_chips("gamepad.input_projection.chips", "gamepad_raw_state", "gamepad_input_event", [
        Chip::new("classify_gamepad_projection", "gamepad_raw_state", "classified_gamepad_projection", Effect::Pure, classify_gamepad_projection),
        Chip::new("decide_gamepad_projection", "classified_gamepad_projection", "gamepad_input_event", Effect::Pure, decide_gamepad_projection),
    ])
}
#[compile_chips(typed)]
pub fn shared_remote_window_remote_audio_command_chips() -> impl CompositeChip<SharedRemoteWindowColdPolicy, SharedRemoteWindowValueRequest, Value> {
    StaticChain::bind_chips("remote_audio.command.chips", "remote_audio_command_facts", "remote_audio_command", [
        Chip::new("classify_remote_audio_command", "remote_audio_command_facts", "classified_remote_audio_command", Effect::Pure, classify_remote_audio_command),
        Chip::new("decide_remote_audio_command", "classified_remote_audio_command", "remote_audio_command", Effect::Pure, decide_remote_audio_command),
    ])
}
#[compile_chips(typed)]
pub fn shared_remote_window_source_picker_visible_kinds_chips() -> impl CompositeChip<SharedRemoteWindowColdPolicy, SharedRemoteWindowValueRequest, Value> {
    StaticChain::bind_chips("source_picker.visible_kinds.chips", "source_picker_visible_kinds_facts", "source_picker_visible_kinds", [
        Chip::new("classify_source_picker_visible_kinds", "source_picker_visible_kinds_facts", "classified_source_picker_visible_kinds", Effect::Pure, classify_source_picker_visible_kinds),
        Chip::new("decide_source_picker_visible_kinds", "classified_source_picker_visible_kinds", "source_picker_visible_kinds", Effect::Pure, decide_source_picker_visible_kinds),
    ])
}
#[compile_chips(typed)]
pub fn shared_remote_window_source_picker_shared_group_chips() -> impl CompositeChip<SharedRemoteWindowColdPolicy, SharedRemoteWindowValueRequest, Value> {
    StaticChain::bind_chips("source_picker.shared_group_visibility.chips", "source_picker_shared_group_facts", "source_picker_shared_group_visibility", [
        Chip::new("classify_source_picker_shared_group", "source_picker_shared_group_facts", "classified_source_picker_shared_group", Effect::Pure, classify_source_picker_shared_group),
        Chip::new("decide_source_picker_shared_group", "classified_source_picker_shared_group", "source_picker_shared_group_visibility", Effect::Pure, decide_source_picker_shared_group),
    ])
}
#[compile_chips(typed)]
pub fn shared_remote_window_source_picker_launcher_chips() -> impl CompositeChip<SharedRemoteWindowColdPolicy, SharedRemoteWindowValueRequest, Value> {
    StaticChain::bind_chips("source_picker.launcher_actions.chips", "source_picker_launcher_facts", "source_picker_launcher_actions", [
        Chip::new("classify_source_picker_launcher", "source_picker_launcher_facts", "classified_source_picker_launcher", Effect::Pure, classify_source_picker_launcher),
        Chip::new("decide_source_picker_launcher", "classified_source_picker_launcher", "source_picker_launcher_actions", Effect::Pure, decide_source_picker_launcher),
    ])
}
#[compile_chips(typed)]
pub fn shared_remote_window_stage_side_gutter_chips() -> impl CompositeChip<SharedRemoteWindowColdPolicy, SharedRemoteWindowValueRequest, Value> {
    StaticChain::bind_chips("stage.side_gutter.chips", "stage_side_gutter_facts", "stage_side_gutter_layout", [
        Chip::new("classify_stage_side_gutter", "stage_side_gutter_facts", "classified_stage_side_gutter", Effect::Pure, classify_stage_side_gutter),
        Chip::new("decide_stage_side_gutter", "classified_stage_side_gutter", "stage_side_gutter_layout", Effect::Pure, decide_stage_side_gutter),
    ])
}
#[compile_chips(typed)]
pub fn shared_remote_window_atlas_normalize_strategy_chips() -> impl CompositeChip<SharedRemoteWindowColdPolicy, SharedRemoteWindowValueRequest, Value> {
    StaticChain::bind_chips("atlas_strategy.normalize.chips", "atlas_strategy_raw", "atlas_strategy_normalized", [
        Chip::new("classify_atlas_normalize_strategy", "atlas_strategy_raw", "classified_atlas_normalize_strategy", Effect::Pure, classify_atlas_normalize),
        Chip::new("decide_atlas_normalize_strategy", "classified_atlas_normalize_strategy", "atlas_strategy_normalized", Effect::Pure, decide_atlas_normalize),
    ])
}
#[compile_chips(typed)]
pub fn shared_remote_window_atlas_strategy_spec_chips() -> impl CompositeChip<SharedRemoteWindowColdPolicy, SharedRemoteWindowValueRequest, Value> {
    StaticChain::bind_chips("atlas_strategy.spec.chips", "atlas_strategy_request", "atlas_strategy_spec", [
        Chip::new("classify_atlas_strategy_spec", "atlas_strategy_request", "classified_atlas_strategy_spec", Effect::Pure, classify_atlas_spec),
        Chip::new("decide_atlas_strategy_spec", "classified_atlas_strategy_spec", "atlas_strategy_spec", Effect::Pure, decide_atlas_spec),
    ])
}
#[compile_chips(typed)]
pub fn shared_remote_window_atlas_decompose_strategy_chips() -> impl CompositeChip<SharedRemoteWindowColdPolicy, SharedRemoteWindowValueRequest, Value> {
    StaticChain::bind_chips("atlas_strategy.decompose.chips", "atlas_strategy_axes_request", "atlas_strategy_axes", [
        Chip::new("classify_atlas_decompose_strategy", "atlas_strategy_axes_request", "classified_atlas_decompose_strategy", Effect::Pure, classify_atlas_decompose),
        Chip::new("decide_atlas_decompose_strategy", "classified_atlas_decompose_strategy", "atlas_strategy_axes", Effect::Pure, decide_atlas_decompose),
    ])
}
#[compile_chips(typed)]
pub fn shared_remote_window_atlas_from_axes_chips() -> impl CompositeChip<SharedRemoteWindowColdPolicy, SharedRemoteWindowValueRequest, Value> {
    StaticChain::bind_chips("atlas_strategy.from_axes.chips", "atlas_strategy_axes_facts", "atlas_strategy_from_axes", [
        Chip::new("classify_atlas_from_axes", "atlas_strategy_axes_facts", "classified_atlas_from_axes", Effect::Pure, classify_atlas_from_axes),
        Chip::new("decide_atlas_from_axes", "classified_atlas_from_axes", "atlas_strategy_from_axes", Effect::Pure, decide_atlas_from_axes),
    ])
}
#[compile_chips(typed)]
pub fn shared_remote_window_stream_visibility_chips() -> impl CompositeChip<SharedRemoteWindowColdPolicy, SharedRemoteWindowValueRequest, Value> {
    StaticChain::bind_chips("stream.visibility.chips", "stream_visibility_facts", "stream_visibility_decision", [
        Chip::new("classify_stream_visibility", "stream_visibility_facts", "classified_stream_visibility", Effect::Pure, classify_stream_visibility),
        Chip::new("decide_stream_visibility", "classified_stream_visibility", "stream_visibility_decision", Effect::Pure, decide_stream_visibility),
    ])
}
#[compile_chips(typed)]
pub fn shared_remote_window_thumbnail_projection_chips() -> impl CompositeChip<SharedRemoteWindowColdPolicy, SharedRemoteWindowValueRequest, Value> {
    StaticChain::bind_chips("thumbnail.canvas_projection.chips", "thumbnail_projection_facts", "thumbnail_draw_plan", [
        Chip::new("classify_thumbnail_projection", "thumbnail_projection_facts", "classified_thumbnail_projection", Effect::Pure, classify_thumbnail_projection),
        Chip::new("decide_thumbnail_projection", "classified_thumbnail_projection", "thumbnail_draw_plan", Effect::Pure, decide_thumbnail_projection),
    ])
}
#[compile_chips(typed)]
pub fn shared_remote_window_virtual_control_tap_action_chips() -> impl CompositeChip<SharedRemoteWindowColdPolicy, SharedRemoteWindowValueRequest, Value> {
    StaticChain::bind_chips("virtual_controls.tap_action.chips", "virtual_control_tap_widget", "virtual_control_tap_action", [
        Chip::new("classify_virtual_control_tap_action", "virtual_control_tap_widget", "classified_virtual_control_tap_action", Effect::Pure, classify_virtual_control_tap),
        Chip::new("decide_virtual_control_tap_action", "classified_virtual_control_tap_action", "virtual_control_tap_action", Effect::Pure, decide_virtual_control_tap),
    ])
}
#[compile_chips(typed)]
pub fn shared_remote_window_virtual_control_drag_mode_chips() -> impl CompositeChip<SharedRemoteWindowColdPolicy, SharedRemoteWindowValueRequest, Value> {
    StaticChain::bind_chips("virtual_controls.drag_mode.chips", "virtual_control_drag_facts", "virtual_control_drag_mode", [
        Chip::new("classify_virtual_control_drag_mode", "virtual_control_drag_facts", "classified_virtual_control_drag_mode", Effect::Pure, classify_virtual_control_drag),
        Chip::new("decide_virtual_control_drag_mode", "classified_virtual_control_drag_mode", "virtual_control_drag_mode", Effect::Pure, decide_virtual_control_drag),
    ])
}
#[compile_chips(typed)]
pub fn shared_remote_window_virtual_display_validation_chips() -> impl CompositeChip<SharedRemoteWindowColdPolicy, SharedRemoteWindowValueRequest, Value> {
    StaticChain::bind_chips("virtual_display.size_validation.chips", "virtual_display_dimensions", "virtual_display_validation_error", [
        Chip::new("classify_virtual_display_validation", "virtual_display_dimensions", "classified_virtual_display_validation", Effect::Pure, classify_virtual_display_validation),
        Chip::new("decide_virtual_display_validation", "classified_virtual_display_validation", "virtual_display_validation_error", Effect::Pure, decide_virtual_display_validation),
    ])
}

fn atlas_target_in_layout(layout: Option<&Value>, target: &str) -> bool {
    !target.is_empty() && layout
        .and_then(|l| l.get("slots"))
        .and_then(Value::as_array)
        .map(|slots| slots.iter().any(|s| js(s, "targetId") == target))
        .unwrap_or(false)
}

fn atlas_refused(memory: &Value) -> Value {
    json!({"memory": memory, "actions": [], "refusedReason": "no-transition"})
}

fn atlas_state_of(memory: &Value) -> String { js(memory, "state") }

fn atlas_apply_transition(memory: &Value, event: &Value) -> Value {
    let et = js(event, "type");
    let state = atlas_state_of(memory);
    let mut mem = memory.as_object().cloned().unwrap_or_default();
    let stopped = (et == "STREAM_STOPPED").then(|| {
        json!({"memory": {
            "state": "Unbound", "layoutRev": 0, "pendingLayoutRev": null, "activeTargetId": null,
            "pendingTargetId": null, "atlasLayout": null, "inputProjectionPaused": false,
        }, "actions": []})
    });
    let started = (et == "STREAM_STARTED").then(|| {
        let active = js(event, "activeTargetId");
        let layout = event.get("layout").cloned().unwrap_or(Value::Null);
        let in_layout = atlas_target_in_layout(Some(&layout), &active);
        let to = sel(in_layout, "CroppedAppView", "FullAtlasGridView");
        let actions = sel(
            in_layout,
            json!([{ "kind": "commit-layout-crop", "layoutRev": jf(event, "layoutRev"), "targetId": active }]),
            json!([{ "kind": "clear-crop-grid" }]),
        );
        mem.insert("state".into(), json!(to));
        mem.insert("layoutRev".into(), json!(jf(event, "layoutRev")));
        mem.insert("pendingLayoutRev".into(), Value::Null);
        mem.insert("activeTargetId".into(), event.get("activeTargetId").cloned().unwrap_or(Value::Null));
        mem.insert("pendingTargetId".into(), Value::Null);
        mem.insert("atlasLayout".into(), layout);
        mem.insert("inputProjectionPaused".into(), json!(false));
        json!({"memory": Value::Object(mem.clone()), "actions": actions})
    });
    let select_app = (et == "SELECT_APP").then(|| {
        let target = js(event, "targetId");
        let layout = memory.get("atlasLayout").cloned().unwrap_or(Value::Null);
        let in_layout = atlas_target_in_layout(Some(&layout), &target);
        let can_switch = state == "CroppedAppView" || state == "FullAtlasGridView" || state == "AwaitingSlotSwap";
        let can_swap = state == "CroppedAppView" || state == "FullAtlasGridView";
        let matched = (in_layout && can_switch) || (!in_layout && can_swap);
        matched.then(|| {
            in_layout.then(|| {
                let to = "CroppedAppView";
                mem.insert("state".into(), json!(to));
                mem.insert("activeTargetId".into(), json!(target));
                mem.insert("pendingTargetId".into(), Value::Null);
                mem.insert("inputProjectionPaused".into(), json!(false));
                json!({"memory": Value::Object(mem.clone()), "actions": [{"kind": "local-crop-switch", "targetId": target}]})
            }).unwrap_or_else(|| {
                mem.insert("state".into(), json!("AwaitingSlotSwap"));
                mem.insert("pendingTargetId".into(), json!(target));
                json!({"memory": Value::Object(mem.clone()), "actions": [{"kind": "request-slot-swap", "targetId": target}]})
            })
        })
    }).flatten();
    let expanding = (et == "ATLAS_EXPANDING").then(|| {
        mem.insert("state".into(), json!("ReauthorizingPrimary"));
        mem.insert("pendingLayoutRev".into(), event.get("nextLayoutRev").cloned().unwrap_or(Value::Null));
        mem.insert("inputProjectionPaused".into(), json!(true));
        json!({"memory": Value::Object(mem.clone()), "actions": [{"kind": "hold-primary-frame", "nextLayoutRev": jf(event, "nextLayoutRev")}]})
    });
    let committed = (et == "ATLAS_LAYOUT_COMMITTED" && jf(event, "layoutRev") >= jf(memory, "layoutRev")).then(|| {
        let layout = event.get("layout").cloned().unwrap_or(Value::Null);
        let pending = memory.get("pendingTargetId").and_then(Value::as_str).unwrap_or("").to_string();
        let active_old = memory.get("activeTargetId").cloned().unwrap_or(Value::Null);
        let active_str = active_old.as_str().unwrap_or("").to_string();
        let commit_target = sel(!pending.is_empty(), pending.clone(), active_str.clone());
        let has_target = atlas_target_in_layout(Some(&layout), &commit_target);
        let to = sel(has_target, "CroppedAppView", "FullAtlasGridView");
        let next_target = sel(atlas_target_in_layout(Some(&layout), &pending), json!(pending), active_old.clone());
        let action_target_after = sel(to == "CroppedAppView", next_target.clone(), Value::Null);
        mem.clear();
        mem.insert("state".into(), json!(to));
        mem.insert("layoutRev".into(), json!(jf(event, "layoutRev")));
        mem.insert("pendingLayoutRev".into(), Value::Null);
        mem.insert("activeTargetId".into(), next_target);
        mem.insert("pendingTargetId".into(), Value::Null);
        mem.insert("atlasLayout".into(), layout);
        mem.insert("inputProjectionPaused".into(), json!(false));
        json!({"memory": Value::Object(mem.clone()), "actions": [{"kind": "commit-layout-crop", "layoutRev": jf(event, "layoutRev"), "targetId": action_target_after}]})
    });
    let multi = (et == "SELECT_MULTI_APP" && (state == "CroppedAppView" || state == "AwaitingSlotSwap")).then(|| {
        mem.insert("state".into(), json!("FullAtlasGridView"));
        mem.insert("pendingTargetId".into(), Value::Null);
        mem.insert("inputProjectionPaused".into(), json!(false));
        json!({"memory": Value::Object(mem.clone()), "actions": [{"kind": "clear-crop-grid"}]})
    });
    let swap_fail = (et == "SWAP_TIMEOUT_OR_ERROR" && (state == "AwaitingSlotSwap" || state == "ReauthorizingPrimary")).then(|| {
        mem.insert("state".into(), json!("CroppedAppView"));
        mem.insert("pendingTargetId".into(), Value::Null);
        mem.insert("pendingLayoutRev".into(), Value::Null);
        mem.insert("inputProjectionPaused".into(), json!(false));
        json!({"memory": Value::Object(mem.clone()), "actions": []})
    });
    stopped.or(started).or(select_app).or(expanding).or(committed).or(multi).or(swap_fail)
        .unwrap_or_else(|| atlas_refused(memory))
}

fn decide_atlas_view_switch(_: &SharedRemoteWindowColdPolicy, request: SharedRemoteWindowValueRequest) -> Result<Value, String> {
    let memory = request.input.get("memory").cloned().unwrap_or(Value::Null);
    let event = request.input.get("event").cloned().unwrap_or(Value::Null);
    Ok(atlas_apply_transition(&memory, &event))
}

#[compile_chips(typed)]
pub fn shared_remote_window_atlas_view_switch_chips() -> impl CompositeChip<SharedRemoteWindowColdPolicy, SharedRemoteWindowValueRequest, Value> {
    StaticChain::bind_chips("shared_remote_window_atlas_view_switch.chips", "atlas_view_switch_request", "atlas_view_switch_result", [
        Chip::new("shared_remote_window_atlas_view_switch.classify", "atlas_view_switch_request", "atlas_view_switch_classified", Effect::Pure, |_: &SharedRemoteWindowColdPolicy, r: SharedRemoteWindowValueRequest| Ok(r)),
        Chip::new("shared_remote_window_atlas_view_switch.decide", "atlas_view_switch_classified", "atlas_view_switch_result", Effect::Pure, decide_atlas_view_switch),
    ])
}
