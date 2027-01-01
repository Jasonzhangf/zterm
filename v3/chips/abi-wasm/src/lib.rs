//! Unified zero-import WASM ABI surface (`appsdk-chip-wasm/v1` compatible).
//!
//! Two strict lanes:
//! - Cold path (`zterm_v3_cold_dispatch`): structured JSON dispatch for low-frequency
//!   policy calls (handshake, workspace projection, scroll FSM, width lease, file window,
//!   remote touch geometry, schedule recompute, ICE route selection).
//! - Hot path (`zterm_v3_hot_*`): linear-memory slice handles (`region_id + offset +
//!   len + generation`) operating directly on raw bytes with zero JSON roundtrip.
//!
//! Pure Rust with zero `wasm-bindgen`, zero WASI, and zero host JS imports.

mod cold_ops;
mod domain_file_ops;
mod domain_rw_controls_ops;
mod domain_rw_ops;
mod domain_rw_wave4_ops;
mod domain_terminal_ops;
mod domain_transport_ops;
mod domain_update_ops;
mod domain_wave5_io_ops;
mod domain_wave5_rw_ops;
mod domain_wave6_ops;
mod domain_wave7_ops;
mod domain_workspace_ops;

use std::sync::{Mutex, OnceLock};
use zterm_v3_protocol::{PROTOCOL_MAJOR_VERSION, REX_API_REVISION, WIRE_MAGIC};

pub use cold_ops::{
    cold_dispatch_bytes, COLD_OP_FILE_WINDOW, COLD_OP_HANDSHAKE, COLD_OP_REMOTE_TOUCH,
    COLD_OP_ROUTE_SELECT, COLD_OP_SCHEDULE_NEXT, COLD_OP_SCROLL_STEP, COLD_OP_WIDTH_LEASE,
    COLD_OP_WORKSPACE_FRAME, ERR_BAD_INPUT, ERR_UNKNOWN_OP,
};
pub use domain_file_ops::{
    COLD_OP_COLLISION_FREE_FILE_NAME, COLD_OP_DOWNLOAD_CHUNK_ADMISSION,
    COLD_OP_DOWNLOAD_COMPLETION_POLICY, COLD_OP_DOWNLOAD_START_ADMISSION,
    COLD_OP_EXTERNAL_DROP_OUTCOME, COLD_OP_FILE_ENTRY_OPEN_INTENT,
    COLD_OP_FILE_HUB_AUDIENCE_INDICES, COLD_OP_FILE_HUB_SORT_RULE,
    COLD_OP_FILE_VERIFICATION_FAST_PATH, COLD_OP_LOCAL_PANEL_STATE,
    COLD_OP_PREVIEW_CHUNK_ADMISSION, COLD_OP_REMOTE_FILE_OPEN_DISPOSITION,
    COLD_OP_REMOTE_PANEL_STATE,
};
pub use domain_update_ops::{
    COLD_OP_APP_UPDATE_CANDIDATE_PRIORITY, COLD_OP_APP_UPDATE_CHECK_PROJECTION,
    COLD_OP_APP_UPDATE_OTA_STATE_RESOLVE, COLD_OP_APP_UPDATE_ROUTE_MANIFEST,
};
pub use domain_transport_ops::{
    COLD_OP_FOREGROUND_RESUME_STEP, COLD_OP_ROUTE_COMMIT_PREFERENCE,
    COLD_OP_TAILSCALE_LIVENESS_VERDICT, COLD_OP_TRAVERSAL_CANDIDATE_TIMEOUT,
    COLD_OP_TRAVERSAL_ICE_CANDIDATE_EVAL, COLD_OP_TRAVERSAL_INITIAL_FAILURE_CLASSIFY,
    COLD_OP_TRAVERSAL_RECONNECT_DELAY, COLD_OP_TRAVERSAL_RTC_DISCONNECTED_GRACE,
    COLD_OP_TRAVERSAL_STRIP_RTC_DIRECT_SDP,
};
pub use domain_terminal_ops::{
    COLD_OP_LIVE_TUI_RUNTIME_POLICY_EVAL, COLD_OP_TERMINAL_LAYOUT_PROFILE_RESOLVE,
    COLD_OP_TERMINAL_QUICKBAR_MIC_LABEL, COLD_OP_TMUX_PICKER_POLICY_EVAL,
};
pub use domain_rw_controls_ops::COLD_OP_VIRTUAL_CONTROLS_EVAL;
pub use domain_rw_ops::{
    COLD_OP_HOST_STREAM_CONTROL_EVAL, COLD_OP_REMOTE_WINDOW_BOTTOM_DOCKS_EVAL,
    COLD_OP_REMOTE_WINDOW_MESSAGE_MISC_EVAL, COLD_OP_REMOTE_WINDOW_OVERLAY_GEOMETRY_EVAL,
    COLD_OP_REMOTE_WINDOW_OVERLAY_HELPERS_EVAL, COLD_OP_REMOTE_WINDOW_STAGE_MISC_EVAL,
    COLD_OP_WEBRTC_DIAGNOSTICS_EVAL,
};
pub use domain_rw_wave4_ops::{
    COLD_OP_ATLAS_VIEW_EVAL, COLD_OP_REMOTE_AUDIO_EVAL, COLD_OP_TOUCH_HOST_CONTROLS_EVAL,
    COLD_OP_VIDEO_QUALITY_EVAL,
};
pub use domain_workspace_ops::{
    COLD_OP_CONNECTIONS_HOME_EVAL, COLD_OP_PREVIEW_RAIL_EVAL, COLD_OP_WORKSPACE_SPLIT_EVAL,
    COLD_OP_WORKSPACE_STREAM_TARGET_EVAL,
};
pub use domain_wave5_io_ops::{
    COLD_OP_DIAGNOSTICS_AND_SESSION_EVAL, COLD_OP_SESSION_STORES_EVAL,
};
pub use domain_wave5_rw_ops::{
    COLD_OP_CONFIG_FORM_EVAL, COLD_OP_SEMANTICS_MISC_EVAL, COLD_OP_SUPERHUB_DROP_EVAL,
    COLD_OP_TOUCH_GESTURES_EVAL,
};
pub use domain_wave6_ops::{
    COLD_OP_CLI_POLICY_EVAL, COLD_OP_DESKTOP_GATEWAY_POLICY_EVAL, COLD_OP_IOS_WIN_POLICY_EVAL,
};
pub use domain_wave7_ops::{COLD_OP_MAC_OPS_EVAL, COLD_OP_MAC_WORKSPACE_EVAL};

pub const WASM_ABI_VERSION: u32 = 1;

pub const ERR_INVALID_PTR: i32 = -1;
pub const ERR_STALE_GENERATION: i32 = -3;
pub const ERR_OUT_BUF_SMALL: i32 = -4;
pub const ERR_REGION_TABLE_FULL: i32 = -6;
pub const ERR_REGION_NOT_FOUND: i32 = -7;

const MAX_HOT_REGIONS: usize = 32;
const HOT_HEADER_BYTES: usize = 12;

/// Linear-memory slice handle (`region_id + offset + len + generation`).
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HotSliceHandle {
    pub region_id: u32,
    pub offset: u32,
    pub len: u32,
    pub generation: u64,
}

#[derive(Debug, Clone, Copy)]
struct HotRegionSlot {
    active: bool,
    offset: u32,
    len: u32,
    generation: u64,
}

impl HotRegionSlot {
    const EMPTY: Self = Self {
        active: false,
        offset: 0,
        len: 0,
        generation: 0,
    };
}

struct HotArenaState {
    bytes: Vec<u8>,
    slots: [HotRegionSlot; MAX_HOT_REGIONS],
}

fn hot_arena() -> &'static Mutex<HotArenaState> {
    static ARENA: OnceLock<Mutex<HotArenaState>> = OnceLock::new();
    ARENA.get_or_init(|| {
        Mutex::new(HotArenaState {
            bytes: Vec::with_capacity(64 * 1024),
            slots: [HotRegionSlot::EMPTY; MAX_HOT_REGIONS],
        })
    })
}

/// Returns the immutable WASM ABI version (`1` for `appsdk-chip-wasm/v1`).
#[no_mangle]
pub extern "C" fn chip_abi_version() -> u32 {
    WASM_ABI_VERSION
}

/// Returns the authoritative v3 wire protocol major version.
#[no_mangle]
pub extern "C" fn zterm_v3_protocol_major() -> u32 {
    u32::from(PROTOCOL_MAJOR_VERSION)
}

/// Returns the authoritative Rex API revision.
#[no_mangle]
pub extern "C" fn zterm_v3_rex_api_revision() -> u32 {
    REX_API_REVISION
}

/// Allocates a linear-memory byte buffer owned by the host until `chip_dealloc`.
#[no_mangle]
pub extern "C" fn chip_alloc(len: u32) -> u32 {
    let cap = len as usize;
    if cap == 0 {
        return 0;
    }
    let mut buf = Vec::<u8>::with_capacity(cap);
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr as usize as u32
}

/// Releases a buffer previously allocated by `chip_alloc`.
///
/// # Safety
/// `ptr` and `len` must exactly match a live allocation returned by `chip_alloc`.
#[no_mangle]
pub unsafe extern "C" fn chip_dealloc(ptr: u32, len: u32) {
    if ptr == 0 || len == 0 {
        return;
    }
    let cap = len as usize;
    unsafe {
        drop(Vec::from_raw_parts(ptr as usize as *mut u8, 0, cap));
    }
}

/// Ensures the hot-path arena has at least `min_bytes` bytes and returns its size.
#[no_mangle]
pub extern "C" fn zterm_v3_hot_arena_ensure(min_bytes: u32) -> u32 {
    let Ok(mut arena) = hot_arena().lock() else {
        return 0;
    };
    let target = min_bytes as usize;
    if arena.bytes.len() < target {
        arena.bytes.resize(target, 0);
    }
    arena.bytes.len() as u32
}

/// Registers a hot-path slice handle inside the shared arena with monotonic generation fencing.
pub fn hot_region_register(data: &[u8], generation: u64) -> Result<HotSliceHandle, i32> {
    let mut arena = hot_arena().lock().map_err(|_| ERR_BAD_INPUT)?;
    let Some(idx) = arena.slots.iter().position(|s| !s.active) else {
        return Err(ERR_REGION_TABLE_FULL);
    };
    let offset = arena.bytes.len() as u32;
    arena.bytes.extend_from_slice(data);
    let len = data.len() as u32;
    arena.slots[idx] = HotRegionSlot {
        active: true,
        offset,
        len,
        generation,
    };
    Ok(HotSliceHandle {
        region_id: idx as u32,
        offset,
        len,
        generation,
    })
}

/// Evaluates a hot-path linear-memory frame handle directly into `out_buf` (zero JSON).
///
/// Output layout (12-byte little-endian binary header):
/// - `[0..4]`: `u32` magic valid flag (`1` if frame begins with `ZTV3`, else `0`)
/// - `[4..8]`: `u32` slice byte length
/// - `[8..12]`: `u32` low 32 bits of fencing generation
pub fn hot_region_inspect_binary(
    region_id: u32,
    generation: u64,
    out_buf: &mut [u8],
) -> Result<usize, i32> {
    if out_buf.len() < HOT_HEADER_BYTES {
        return Err(ERR_OUT_BUF_SMALL);
    }
    let arena = hot_arena().lock().map_err(|_| ERR_BAD_INPUT)?;
    let Some(slot) = arena.slots.get(region_id as usize) else {
        return Err(ERR_REGION_NOT_FOUND);
    };
    if !slot.active {
        return Err(ERR_REGION_NOT_FOUND);
    }
    if slot.generation != generation {
        return Err(ERR_STALE_GENERATION);
    }
    let start = slot.offset as usize;
    let end = start.saturating_add(slot.len as usize);
    let Some(slice) = arena.bytes.get(start..end) else {
        return Err(ERR_INVALID_PTR);
    };
    let magic_ok = u32::from(slice.starts_with(WIRE_MAGIC));
    out_buf[0..4].copy_from_slice(&magic_ok.to_le_bytes());
    out_buf[4..8].copy_from_slice(&slot.len.to_le_bytes());
    out_buf[8..12].copy_from_slice(&(slot.generation as u32).to_le_bytes());
    Ok(HOT_HEADER_BYTES)
}

/// Releases a registered hot-path slice handle if and only if its fencing generation matches.
#[no_mangle]
pub extern "C" fn zterm_v3_hot_region_release(region_id: u32, generation: u64) -> i32 {
    let Ok(mut arena) = hot_arena().lock() else {
        return ERR_BAD_INPUT;
    };
    let Some(slot) = arena.slots.get_mut(region_id as usize) else {
        return ERR_REGION_NOT_FOUND;
    };
    if !slot.active {
        return ERR_REGION_NOT_FOUND;
    }
    if slot.generation != generation {
        return ERR_STALE_GENERATION;
    }
    *slot = HotRegionSlot::EMPTY;
    0
}

/// C-ABI hot-path handle evaluator writing the 12-byte binary header into `out_ptr`.
///
/// # Safety
/// `out_ptr` must be valid for writes of `out_cap` bytes when non-null.
#[no_mangle]
pub unsafe extern "C" fn zterm_v3_hot_region_eval(
    region_id: u32,
    generation: u64,
    out_ptr: u32,
    out_cap: u32,
) -> i32 {
    if out_ptr == 0 {
        return ERR_INVALID_PTR;
    }
    let out_buf =
        unsafe { std::slice::from_raw_parts_mut(out_ptr as usize as *mut u8, out_cap as usize) };
    match hot_region_inspect_binary(region_id, generation, out_buf) {
        Ok(written) => written as i32,
        Err(code) => code,
    }
}

/// C-ABI cold-path structured dispatch over shared WASM linear memory.
///
/// # Safety
/// Input/output pointers must be valid for `req_len` reads and `out_cap` writes respectively.
#[no_mangle]
pub unsafe extern "C" fn zterm_v3_cold_dispatch(
    op_code: u32,
    req_ptr: u32,
    req_len: u32,
    out_ptr: u32,
    out_cap: u32,
) -> i64 {
    if req_ptr == 0 || out_ptr == 0 {
        return i64::from(ERR_INVALID_PTR);
    }
    let req = unsafe { std::slice::from_raw_parts(req_ptr as usize as *const u8, req_len as usize) };
    let out =
        unsafe { std::slice::from_raw_parts_mut(out_ptr as usize as *mut u8, out_cap as usize) };
    let payload = match cold_dispatch_bytes(op_code, req) {
        Ok(bytes) => bytes,
        Err(code) => return i64::from(code),
    };
    if payload.len() > out.len() {
        return i64::from(ERR_OUT_BUF_SMALL);
    }
    out[..payload.len()].copy_from_slice(&payload);
    payload.len() as i64
}

#[cfg(test)]
mod tests {
    use super::*;

    fn call_json(op: u32, body: &str) -> serde_json::Value {
        let resp = cold_dispatch_bytes(op, body.as_bytes()).unwrap();
        serde_json::from_slice(&resp).unwrap()
    }

    #[test]
    fn abi_reports_authoritative_versions() {
        assert_eq!(chip_abi_version(), 1);
        assert_eq!(zterm_v3_protocol_major(), u32::from(PROTOCOL_MAJOR_VERSION));
        assert_eq!(zterm_v3_rex_api_revision(), REX_API_REVISION);
    }

    #[test]
    fn hot_path_binary_handle_enforces_generation_fencing_without_json() {
        let handle = hot_region_register(b"ZTV3raw-terminal-row-bytes", 42).unwrap();
        assert_eq!(handle.len, 26);
        assert_eq!(handle.generation, 42);

        let mut small = [0u8; 4];
        assert_eq!(
            hot_region_inspect_binary(handle.region_id, 42, &mut small),
            Err(ERR_OUT_BUF_SMALL)
        );

        let mut out = [0u8; HOT_HEADER_BYTES];
        assert_eq!(
            hot_region_inspect_binary(handle.region_id, 41, &mut out),
            Err(ERR_STALE_GENERATION)
        );

        let written = hot_region_inspect_binary(handle.region_id, 42, &mut out).unwrap();
        assert_eq!(written, HOT_HEADER_BYTES);
        assert_eq!(u32::from_le_bytes(out[0..4].try_into().unwrap()), 1);
        assert_eq!(u32::from_le_bytes(out[4..8].try_into().unwrap()), 26);
        assert_eq!(u32::from_le_bytes(out[8..12].try_into().unwrap()), 42);

        assert_eq!(zterm_v3_hot_region_release(handle.region_id, 41), ERR_STALE_GENERATION);
        assert_eq!(zterm_v3_hot_region_release(handle.region_id, 42), 0);
        assert_eq!(zterm_v3_hot_region_release(handle.region_id, 42), ERR_REGION_NOT_FOUND);
    }

    #[test]
    fn cold_dispatch_handles_handshake_and_workspace_frame() {
        let ok_json = call_json(
            COLD_OP_HANDSHAKE,
            r#"{"protocolMajor":3,"rexApiRevision":24,"clientInstanceId":"c1","capabilities":["mux-v3","typed-errors","control-data-split"]}"#,
        );
        assert_eq!(ok_json["outcome"], "accept");

        let legacy_req = br#"{"protocolMajor":3,"rexApiRevision":24,"clientInstanceId":"c1","capabilities":["mux-v3"],"legacyCompat":true}"#;
        assert_eq!(cold_dispatch_bytes(COLD_OP_HANDSHAKE, legacy_req), Err(ERR_BAD_INPUT));

        let ws_json = call_json(
            COLD_OP_WORKSPACE_FRAME,
            r#"{"viewport_w":390,"viewport_h":844,"col":1,"row":2,"has_session":true,"stale":true,"edge_tap":false}"#,
        );
        assert_eq!(ws_json["compact_profile"], true);
        assert_eq!(ws_json["glyph_mode"], 2);

        assert_eq!(cold_dispatch_bytes(99, b"{}"), Err(ERR_UNKNOWN_OP));
    }

    #[test]
    fn cold_scroll_step_locks_reading_and_restores_follow() {
        let reading = call_json(
            COLD_OP_SCROLL_STEP,
            r#"{"current_mode":"follow","event":"user-scroll-up","total_lines":200,"visible_rows":24,"current_bottom_index":200,"reading_anchor_index":140}"#,
        );
        assert_eq!(reading["next_mode"], "reading");
        assert_eq!(reading["render_bottom_index"], 140);
        assert_eq!(reading["follow_snapped"], false);

        let snapped = call_json(
            COLD_OP_SCROLL_STEP,
            r#"{"current_mode":"reading","event":"user-jump-bottom","total_lines":200,"visible_rows":24,"current_bottom_index":140,"reading_anchor_index":140}"#,
        );
        assert_eq!(snapped["next_mode"], "follow");
        assert_eq!(snapped["render_bottom_index"], 200);
        assert_eq!(snapped["follow_snapped"], true);
    }

    #[test]
    fn cold_width_lease_keeps_mirror_fixed_read_only() {
        let fixed = call_json(
            COLD_OP_WIDTH_LEASE,
            r#"{"mode":"mirror-fixed","now_mono_ms":1000,"granted_at_ms":500,"last_beat_ms":900,"active_generation":1,"caller_generation":1,"viewport_w":390,"viewport_h":844,"requested_cols":52,"peer_narrowest_cols":60,"baseline_cols":120,"remaining_holders":1}"#,
        );
        assert_eq!(fixed["action"], "crop-pan-only");
        assert_eq!(fixed["should_resize_backend"], false);

        let adaptive = call_json(
            COLD_OP_WIDTH_LEASE,
            r#"{"mode":"adaptive-phone","now_mono_ms":1000,"granted_at_ms":500,"last_beat_ms":900,"active_generation":2,"caller_generation":2,"viewport_w":390,"viewport_h":844,"requested_cols":52,"peer_narrowest_cols":60,"baseline_cols":120,"remaining_holders":2}"#,
        );
        assert_eq!(adaptive["action"], "resize-to-narrowest");
        assert_eq!(adaptive["should_resize_backend"], true);
        assert_eq!(adaptive["target_backend_cols"], 52);
    }

    #[test]
    fn cold_file_window_respects_gaps_and_watermarks() {
        let gapped = call_json(
            COLD_OP_FILE_WINDOW,
            r#"{"queued_bytes":131072,"inflight_chunks":2,"total_chunks":8,"received_chunks":[[0,2],[4,6]]}"#,
        );
        assert_eq!(gapped["cumulative_ack_end"], 2);
        assert_eq!(gapped["complete"], false);
        assert_eq!(gapped["paused"], true);

        let done = call_json(
            COLD_OP_FILE_WINDOW,
            r#"{"queued_bytes":0,"inflight_chunks":0,"total_chunks":4,"received_chunks":[[0,4]]}"#,
        );
        assert_eq!(done["cumulative_ack_end"], 4);
        assert_eq!(done["complete"], true);
        assert_eq!(done["flush_batch_ready"], true);
    }

    #[test]
    fn cold_remote_touch_maps_live_bounds_and_rejects_stale() {
        let ok = call_json(
            COLD_OP_REMOTE_TOUCH,
            r#"{"media_w":640,"media_h":360,"window_x":100,"window_y":50,"window_w":1280,"window_h":720,"touch_x_px":320,"touch_y_px":180,"prev_ime_inset_px":100,"next_ime_inset_px":180,"outer_padding_bottom_px":34,"ime_visible":true,"live_bounds_fresh":true}"#,
        );
        assert_eq!(ok["touch_mapped"], true);
        assert_eq!(ok["stable_padding_bottom_px"], 34);
        assert_eq!(ok["net_ime_delta_px"], 80);

        let stale = cold_dispatch_bytes(
            COLD_OP_REMOTE_TOUCH,
            br#"{"media_w":640,"media_h":360,"window_w":1280,"window_h":720,"touch_x_px":10,"touch_y_px":10,"live_bounds_fresh":false}"#,
        );
        assert_eq!(stale, Err(ERR_BAD_INPUT));
    }

    #[test]
    fn cold_schedule_next_and_route_select_delegate_to_l1() {
        let sched = call_json(
            COLD_OP_SCHEDULE_NEXT,
            r#"{"last_fire_mono_ms":1000,"interval_ms":5000,"now_mono_ms":2000}"#,
        );
        assert_eq!(sched["next_fire_mono_ms"], 6000);

        let overdue = call_json(
            COLD_OP_SCHEDULE_NEXT,
            r#"{"last_fire_mono_ms":1000,"interval_ms":5000,"now_mono_ms":9000}"#,
        );
        assert_eq!(overdue["next_fire_mono_ms"], 14000);

        let route = call_json(
            COLD_OP_ROUTE_SELECT,
            r#"{"endpoint_url":"ice://100.64.0.10:443","candidates":[{"prev_cost":120,"sample_cost":120,"candidate_id":5,"tier_order":5},{"prev_cost":12,"sample_cost":12,"candidate_id":1,"tier_order":1}]}"#,
        );
        assert_eq!(route["selected_tier"], "lan");
        assert_eq!(route["selected_id"], 1);
        assert_eq!(route["found"], true);
        assert_eq!(route["endpoint_is_cidr"], true);
    }

    #[test]
    fn cold_domain1_file_hub_ops_roundtrip() {
        let drop_out = call_json(
            COLD_OP_EXTERNAL_DROP_OUTCOME,
            r#"{"has_active_remote_panel":true,"choice":"paste-path-remote"}"#,
        );
        assert_eq!(drop_out["outcome"], "upload-and-paste-path");

        let open_disp = call_json(COLD_OP_REMOTE_FILE_OPEN_DISPOSITION, r#"{"file_name":"run.sh"}"#);
        assert_eq!(open_disp["disposition"], "reveal-in-manager");
        assert_eq!(open_disp["is_executable"], true);

        let renamed = call_json(
            COLD_OP_COLLISION_FREE_FILE_NAME,
            r#"{"existing_names":["a.tar.gz"],"file_name":"a.tar.gz"}"#,
        );
        assert_eq!(renamed["file_name"], "a (2).tar.gz");

        let audience = call_json(
            COLD_OP_FILE_HUB_AUDIENCE_INDICES,
            r#"{"item_targets":[["d1"],["d2"],[]],"current_device_keys":["d1"],"show_all":false}"#,
        );
        assert_eq!(audience["indices"], serde_json::json!([0, 2]));

        let sort_rule = call_json(COLD_OP_FILE_HUB_SORT_RULE, r#"{"field":"name","direction":"desc"}"#);
        assert_eq!(sort_rule["primary"], "name");
        assert_eq!(sort_rule["sign"], -1);

        let entry_intent = call_json(
            COLD_OP_FILE_ENTRY_OPEN_INTENT,
            r#"{"is_directory":false,"can_preview_text":true,"browser_mode":true}"#,
        );
        assert_eq!(entry_intent["intent"], "preview-text");

        let fast_path = call_json(
            COLD_OP_FILE_VERIFICATION_FAST_PATH,
            r#"{"open":true,"fast_path_target":{"remote_path":"/tmp/x","file_name":"a.txt","size":12},"daemon_file_scope_id":"s1","current_remote_path":"/tmp/x","remote_entries":[]}"#,
        );
        assert_eq!(fast_path["action"], "download-with-explicit-size");
        assert_eq!(fast_path["download_spec"]["size"], 12);

        let remote_panel = call_json(
            COLD_OP_REMOTE_PANEL_STATE,
            r#"{"remote_loading":false,"remote_error":"boom","visible_entry_count":0}"#,
        );
        assert_eq!(remote_panel["view_state"], "error");
        assert_eq!(remote_panel["error_text"], "远程目录读取失败：boom");

        let local_panel = call_json(
            COLD_OP_LOCAL_PANEL_STATE,
            r#"{"local_loading":false,"local_permission_granted":false,"local_permission_error":"denied","visible_entry_count":0}"#,
        );
        assert_eq!(local_panel["view_state"], "permission-denied");

        let start = call_json(
            COLD_OP_DOWNLOAD_START_ADMISSION,
            r#"{"disposed":false,"probe_generation":1,"open_download_generation":1,"intent_scope_id":"s","session_scope_id":"s","has_resolved_destination":true,"binary_download_enabled":true,"has_fetch_binary_file":true}"#,
        );
        assert_eq!(start["action"], "start-binary-fast-path");

        let preview = call_json(
            COLD_OP_PREVIEW_CHUNK_ADMISSION,
            r#"{"chunk_index":0,"total_chunks":1,"data_base64":"aGVsbG8="}"#,
        );
        assert_eq!(preview["action"], "accept-preview-chunk");
        assert_eq!(preview["chunk_byte_length"], 5);

        let chunk = call_json(
            COLD_OP_DOWNLOAD_CHUNK_ADMISSION,
            r#"{"has_active_assembly":true,"chunk_index":0,"total_chunks":1,"data_base64":"aGVsbG8=","expected_chunks":1,"existing_chunk_data":"aGVsbG8="}"#,
        );
        assert_eq!(chunk["action"], "dedup-identical");

        let complete = call_json(
            COLD_OP_DOWNLOAD_COMPLETION_POLICY,
            r#"{"expected_chunks":2,"ordered_chunks":["YQ==",null],"tracked_total_bytes":2,"tracked_received_bytes":1,"reported_total_bytes":2}"#,
        );
        assert_eq!(complete["outcome"], "fail-missing-chunks");
    }

    #[test]
    fn cold_domain6_app_update_ops_roundtrip() {
        let state = call_json(
            COLD_OP_APP_UPDATE_OTA_STATE_RESOLVE,
            r#"{"stage_ota_state":"IDLE","installing":false,"checking":false,"has_available_manifest":true}"#,
        );
        assert_eq!(state["source"], "idle-available-manifest");
        assert_eq!(state["ota_state"], "UPDATE_AVAILABLE");

        let prio = call_json(
            COLD_OP_APP_UPDATE_CANDIDATE_PRIORITY,
            r#"{"manifest_url":"http://100.88.12.9:43120/latest.json","manifest_source":"server-connected"}"#,
        );
        assert_eq!(prio["network_class"], "tailscale-priority");
        assert_eq!(prio["rank"], 1);

        let manifest = call_json(
            COLD_OP_APP_UPDATE_ROUTE_MANIFEST,
            r#"{"persisted_url":"http://persisted/latest.json","manifest_source":"server-connected","route_resolved_path":"tailscale","tailscale_candidate_url":"http://100.64.0.1/latest.json","relay_candidate_url":"","exact_endpoint_candidate_url":"","explicitly_selected":false,"has_active_route":true,"has_candidates":true}"#,
        );
        assert_eq!(manifest["source"], "tailscale-route-candidate-url");
        assert_eq!(manifest["resolved_url"], "http://100.64.0.1/latest.json");

        let proj = call_json(
            COLD_OP_APP_UPDATE_CHECK_PROJECTION,
            r#"{"suppressed_reason":"none","manifest_version_code":3861,"runtime_version_code":3860,"rollback_source_version_code":3860,"manual_check":false}"#,
        );
        assert_eq!(proj["available_disposition"], "expose-resolved-manifest");
        assert_eq!(proj["update_available"], true);
        assert_eq!(proj["expose_rollback_to_previous"], true);
    }

    #[test]
    fn cold_wave_a2_transport_and_terminal_ops_roundtrip() {
        let ts = call_json(
            COLD_OP_TAILSCALE_LIVENESS_VERDICT,
            r#"{"hasTailscaleIp":true,"probeResponded":true,"probeRttMs":180,"probeTimeoutMs":1500,"webrtcAvailable":true}"#,
        );
        assert_eq!(ts["action"], "defer-for-webrtc");
        assert_eq!(ts["tailscaleUsable"], true);
        assert_eq!(ts["recordFailure"], false);

        let commit = call_json(
            COLD_OP_ROUTE_COMMIT_PREFERENCE,
            r#"{"candidateRank":3,"highestInFlightRank":4,"webrtcInFlight":true,"holdElapsedMs":200}"#,
        );
        assert_eq!(commit["action"], "hold-for-higher-rank");
        assert_eq!(commit["holdMs"], 1000);

        let grace = call_json(COLD_OP_TRAVERSAL_RTC_DISCONNECTED_GRACE, r#"{"signalOpen":true}"#);
        assert_eq!(grace["graceMs"], 2500);

        let delay = call_json(COLD_OP_TRAVERSAL_RECONNECT_DELAY, r#"{"attempt":2}"#);
        assert_eq!(delay["delayMs"], 1200);

        let timeout = call_json(
            COLD_OP_TRAVERSAL_CANDIDATE_TIMEOUT,
            r#"{"kind":"ws","path":"tailscale"}"#,
        );
        assert_eq!(timeout["timeoutMs"], 1500);

        let failure = call_json(
            COLD_OP_TRAVERSAL_INITIAL_FAILURE_CLASSIFY,
            r#"{"kind":"ws-close","numericCode":4001}"#,
        );
        assert_eq!(failure["action"], "terminate");
        assert_eq!(failure["category"], "auth");

        let cand = call_json(
            COLD_OP_TRAVERSAL_ICE_CANDIDATE_EVAL,
            r#"{"candidate":"candidate:1 1 UDP 2122260223 192.168.1.5 54321 typ host","address":"192.168.1.5"}"#,
        );
        assert_eq!(cand["allowed"], true);
        assert_eq!(cand["candidateType"], "host");

        let sdp = call_json(
            COLD_OP_TRAVERSAL_STRIP_RTC_DIRECT_SDP,
            r#"{"sdp":"v=0\r\na=candidate:1 1 UDP 1 100.64.0.5 9 typ host\r\na=candidate:2 1 UDP 1 192.168.1.5 9 typ host\r\n"}"#,
        );
        assert!(!sdp["sdp"].as_str().unwrap().contains("100.64.0.5"));
        assert!(sdp["sdp"].as_str().unwrap().contains("192.168.1.5"));

        let resume = call_json(
            COLD_OP_FOREGROUND_RESUME_STEP,
            r#"{"snapshot":{"phase":"idle"},"eventKind":"start","nowMs":1000}"#,
        );
        assert_eq!(resume["snapshot"]["phase"], "probing-ws");
        assert_eq!(resume["applied"], true);

        let layout = call_json(
            COLD_OP_TERMINAL_LAYOUT_PROFILE_RESOLVE,
            r#"{"viewportWidth":390,"viewportHeight":844,"rawMode":"auto","splitVisible":false,"sessionGroupVisible":true}"#,
        );
        assert_eq!(layout["mode"], "auto");

        let mic = call_json(
            COLD_OP_TERMINAL_QUICKBAR_MIC_LABEL,
            r#"{"virtualMicActive":true,"virtualMicPending":false}"#,
        );
        assert_eq!(mic["label"], "麦·开");

        let picker = call_json(
            COLD_OP_TMUX_PICKER_POLICY_EVAL,
            r#"{"op":"row-view","remotePresent":true,"hasOpenTab":false}"#,
        );
        assert_eq!(picker["op"], "row-view");
        assert_eq!(picker["showCheckbox"], true);

        let live = call_json(
            COLD_OP_LIVE_TUI_RUNTIME_POLICY_EVAL,
            r#"{"op":"tool-action-route","primary":"scroll-up"}"#,
        );
        assert_eq!(live["op"], "tool-action-route");
        assert_eq!(live["ansiSequence"], "\u{001b}[5~");
    }

    #[test]
    fn cold_wave_a3_remote_window_ops_roundtrip() {
        let vc = call_json(
            COLD_OP_VIRTUAL_CONTROLS_EVAL,
            r#"{"op":"parse-key-expression","raw":"Ctrl+Shift+C"}"#,
        );
        assert_eq!(vc["spec"]["ctrlKey"], true);
        assert_eq!(vc["spec"]["shiftKey"], true);

        let vc_state = call_json(COLD_OP_VIRTUAL_CONTROLS_EVAL, r#"{"op":"default-state"}"#);
        assert!(vc_state["state"]["widgets"].is_array());

        let hsc = call_json(
            COLD_OP_HOST_STREAM_CONTROL_EVAL,
            r#"{"op":"resolve","liveControl":null,"relayHostControl":null}"#,
        );
        assert_eq!(hsc["source"], "none");

        let dc = call_json(
            COLD_OP_WEBRTC_DIAGNOSTICS_EVAL,
            r#"{"op":"peer-state-action","connectionState":"disconnected"}"#,
        );
        assert_eq!(dc["action"], "start-grace");

        let sm = call_json(
            COLD_OP_REMOTE_WINDOW_STAGE_MISC_EVAL,
            r#"{"op":"compute-display-pixels","screenW":390,"screenH":844,"devicePixelRatio":2}"#,
        );
        assert_eq!(sm["pixels"]["width"], 780);

        let og = call_json(
            COLD_OP_REMOTE_WINDOW_OVERLAY_GEOMETRY_EVAL,
            r#"{"op":"clamp-float","value":15.0,"min":0.0,"max":10.0}"#,
        );
        assert_eq!(og["value"], 10.0);

        let bd = call_json(
            COLD_OP_REMOTE_WINDOW_BOTTOM_DOCKS_EVAL,
            r#"{"op":"quick-strip-order","imeOpen":true}"#,
        );
        assert_eq!(bd["order"], "user-first");

        let oh = call_json(
            COLD_OP_REMOTE_WINDOW_OVERLAY_HELPERS_EVAL,
            r#"{"op":"locked-mode","phase":"targetLocked","mode":"floating"}"#,
        );
        assert_eq!(oh["mode"], "locked-floating");

        let mm = call_json(
            COLD_OP_REMOTE_WINDOW_MESSAGE_MISC_EVAL,
            r#"{"op":"can-pipeline-reliable-input","inFlightKinds":["key"],"nextKind":"key","sameScope":true}"#,
        );
        assert_eq!(mm["allowed"], true);
        let mm_text = call_json(
            COLD_OP_REMOTE_WINDOW_MESSAGE_MISC_EVAL,
            r#"{"op":"can-pipeline-reliable-input","inFlightKinds":["key","text"],"nextKind":"text","sameScope":true}"#,
        );
        assert_eq!(mm_text["allowed"], true);
        let mm_click = call_json(
            COLD_OP_REMOTE_WINDOW_MESSAGE_MISC_EVAL,
            r#"{"op":"can-pipeline-reliable-input","inFlightKinds":["text"],"nextKind":"click","sameScope":true}"#,
        );
        assert_eq!(mm_click["allowed"], false);
    }

    #[test]
    fn cold_wave_a4_remote_window_and_workspace_ops_roundtrip() {
        let audio = call_json(
            COLD_OP_REMOTE_AUDIO_EVAL,
            r#"{"op":"command","streaming":true,"desiredEnabled":true,"active":false,"routeChanged":false,"needsInitialStop":false}"#,
        );
        assert_eq!(audio["command"], "start");

        let atlas = call_json(
            COLD_OP_ATLAS_VIEW_EVAL,
            r#"{"op":"near-square-grid","windowCount":4,"cellW":10,"cellH":12}"#,
        );
        assert_eq!(atlas["cols"], 2);
        assert_eq!(atlas["rows"], 2);

        let touch = call_json(
            COLD_OP_TOUCH_HOST_CONTROLS_EVAL,
            r#"{"op":"is-target","videoKind":"android-display"}"#,
        );
        assert_eq!(touch["isTarget"], true);
        let touch_cap = call_json(
            COLD_OP_TOUCH_HOST_CONTROLS_EVAL,
            r#"{"op":"is-touch-host-or-target","hostCapabilities":["android-host"]}"#,
        );
        assert_eq!(touch_cap["isTouch"], true);

        let vq = call_json(
            COLD_OP_VIDEO_QUALITY_EVAL,
            r#"{"op":"resolve-cap-bps","mbps":8.0}"#,
        );
        assert_eq!(vq["capBps"], 8_000_000);

        let split = call_json(
            COLD_OP_WORKSPACE_SPLIT_EVAL,
            r#"{"op":"set-quad-layout","panes":[{"id":"p1","tabCount":1},{"id":"p2","tabCount":0}],"preferredActiveId":"p2"}"#,
        );
        assert_eq!(split["plan"]["activePaneId"], "p1");
        assert_eq!(split["plan"]["paneIds"], serde_json::json!(["p1"]));

        let st = call_json(
            COLD_OP_WORKSPACE_STREAM_TARGET_EVAL,
            r#"{"op":"resolve-target","exactCount":1,"exactOffScreen":true,"canonicalAvailable":true}"#,
        );
        assert_eq!(st["action"], "rebind");

        let ch = call_json(
            COLD_OP_CONNECTIONS_HOME_EVAL,
            r#"{"op":"host-badge","hasRelayRtcCandidate":false,"tagsLower":"","endpoint":"100.66.1.82:3333"}"#,
        );
        assert_eq!(ch["badge"], "Tailscale 线路");

        let pr = call_json(
            COLD_OP_PREVIEW_RAIL_EVAL,
            r#"{"op":"clipboard-idempotent-sync","contentHash":"abc","lastAppliedFromHubHash":"abc"}"#,
        );
        assert_eq!(pr["action"], "ignore-hub-echo");
    }

    #[test]
    fn cold_wave_a5_ops_roundtrip() {
        let diag = call_json(
            COLD_OP_DIAGNOSTICS_AND_SESSION_EVAL,
            r#"{"op":"is-ip-literal","host":"100.77.11.8"}"#,
        );
        assert_eq!(diag["isIpLiteral"], true);

        let ss = call_json(
            COLD_OP_SESSION_STORES_EVAL,
            r#"{"op":"repair-step","status":"pending","repairOp":"record-dispatch"}"#,
        );
        assert_eq!(ss["status"], "dispatched");

        let sm = call_json(
            COLD_OP_SEMANTICS_MISC_EVAL,
            r#"{"op":"receiver-peer-health","connectionState":"connected","iceConnectionState":"failed"}"#,
        );
        assert_eq!(sm["health"], "dead");

        let tg = call_json(
            COLD_OP_TOUCH_GESTURES_EVAL,
            r#"{"op":"batch-download-action","hasOriginalUrl":false,"canFetch":true}"#,
        );
        assert_eq!(tg["action"], "fetch-original");

        let sh = call_json(
            COLD_OP_SUPERHUB_DROP_EVAL,
            r#"{"op":"route","hasActiveRemoteWindow":true,"choice":"direct-remote"}"#,
        );
        assert_eq!(sh["outcome"], "dispatch-remote-paste");

        let cf = call_json(
            COLD_OP_CONFIG_FORM_EVAL,
            r#"{"op":"clamp-number","rawInput":"  450px","fallback":1000,"min":200,"max":3000}"#,
        );
        assert_eq!(cf["value"], 450);
    }

    #[test]
    fn cold_wave_a6_ops_roundtrip() {
        let cli = call_json(
            COLD_OP_CLI_POLICY_EVAL,
            r#"{"op":"account-slot-server-error","isJsonContentType":true,"isErrorEnvelope":true,"rawServerCode":"auth_invalid","httpStatus":401}"#,
        );
        assert_eq!(cli["definitiveRejection"], true);
        assert_eq!(cli["resolvedCode"], "auth_invalid");

        let gw = call_json(
            COLD_OP_DESKTOP_GATEWAY_POLICY_EVAL,
            r#"{"op":"command-admission","wireValid":true,"commandType":"session.open","commandId":"c1","generation":2,"generationIsSafeInt":true,"currentGeneration":1,"hasExecutor":true}"#,
        );
        assert_eq!(gw["kind"], "admit");
        assert_eq!(gw["admitted"], true);

        let iw = call_json(
            COLD_OP_IOS_WIN_POLICY_EVAL,
            r#"{"op":"admit-native-bridges","hasBridge":true,"hasTransport":true,"hasLifecycle":true,"hasPermissions":true,"hasIme":true}"#,
        );
        assert_eq!(iw["verdict"], "admitted");
    }

    #[test]
    fn cold_wave_a7_ops_roundtrip() {
        let mw = call_json(
            COLD_OP_MAC_WORKSPACE_EVAL,
            r#"{"op":"classify-target-kind","isEmpty":false,"isRemoteStream":true,"isDisplayTarget":true}"#,
        );
        assert_eq!(mw["kind"], "remote-display");

        let shot = call_json(
            COLD_OP_MAC_WORKSPACE_EVAL,
            r#"{"op":"step-panel-screenshot","phase":"idle","shotOp":"edit"}"#,
        );
        assert_eq!(shot["nextPhase"], "edit");

        let mo = call_json(
            COLD_OP_MAC_OPS_EVAL,
            r#"{"op":"bridge-error-recovery","code":"unauthorized","isAuthFailureHint":false}"#,
        );
        assert_eq!(mo["disposition"], "fatal-error");
        assert_eq!(mo["closeSocket"], true);

        let cm = call_json(
            COLD_OP_MAC_OPS_EVAL,
            r#"{"op":"stage-context-menu-action","isOverlayTarget":false,"isShiftKey":false,"hasRenderedMediaRect":true,"isInsideRenderedMedia":true}"#,
        );
        assert_eq!(cm["action"], "remote-passthrough");
    }
}
