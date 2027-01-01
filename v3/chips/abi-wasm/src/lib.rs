//! Unified zero-import WASM ABI surface (`appsdk-chip-wasm/v1` compatible).
//!
//! Two strict lanes:
//! - Cold path (`zterm_v3_cold_dispatch`): structured JSON dispatch for low-frequency
//!   policy calls (handshake negotiation, workspace shell frame projection).
//! - Hot path (`zterm_v3_hot_*`): linear-memory slice handles (`region_id + offset +
//!   len + generation`) operating directly on raw bytes with zero JSON roundtrip.
//!
//! Pure Rust with zero `wasm-bindgen`, zero WASI, and zero host JS imports.

use std::sync::{Mutex, OnceLock};
use zterm_v3_l1_workspace_projection::{NavEvent, WorkspacePage};
use zterm_v3_l2::{
    run_workspace_projection_circuit, WorkspaceProjectionCircuitPolicy, WorkspaceProjectionRequest,
};
use zterm_v3_protocol::{
    negotiate_handshake, HandshakeHello, HandshakeOutcome, PROTOCOL_MAJOR_VERSION,
    REQUIRED_V3_CAPABILITIES, REX_API_REVISION, WIRE_MAGIC,
};

pub const WASM_ABI_VERSION: u32 = 1;

pub const ERR_INVALID_PTR: i32 = -1;
pub const ERR_BAD_INPUT: i32 = -2;
pub const ERR_STALE_GENERATION: i32 = -3;
pub const ERR_OUT_BUF_SMALL: i32 = -4;
pub const ERR_UNKNOWN_OP: i32 = -5;
pub const ERR_REGION_TABLE_FULL: i32 = -6;
pub const ERR_REGION_NOT_FOUND: i32 = -7;

pub const COLD_OP_HANDSHAKE: u32 = 1;
pub const COLD_OP_WORKSPACE_FRAME: u32 = 2;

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

/// Structured cold-path dispatch returning bytes written (`>= 0`) or negative error code.
pub fn cold_dispatch_bytes(op_code: u32, req_bytes: &[u8]) -> Result<Vec<u8>, i32> {
    match op_code {
        COLD_OP_HANDSHAKE => {
            let hello: HandshakeHello =
                serde_json::from_slice(req_bytes).map_err(|_| ERR_BAD_INPUT)?;
            let outcome: HandshakeOutcome = negotiate_handshake(
                &hello,
                "v3-wasm-host",
                REQUIRED_V3_CAPABILITIES,
                REQUIRED_V3_CAPABILITIES,
            );
            serde_json::to_vec(&outcome).map_err(|_| ERR_BAD_INPUT)
        }
        COLD_OP_WORKSPACE_FRAME => {
            #[derive(serde::Deserialize)]
            struct FrameReq {
                viewport_w: u32,
                viewport_h: u32,
                col: u16,
                row: u16,
                has_session: bool,
                stale: bool,
                edge_tap: bool,
            }
            #[derive(serde::Serialize)]
            struct FrameResp {
                active_cols: u32,
                compact_profile: bool,
                glyph_mode: u8,
                next_focus_col: u16,
                next_focus_row: u16,
                shift_focus_only: bool,
                open_session: bool,
            }
            let req: FrameReq = serde_json::from_slice(req_bytes).map_err(|_| ERR_BAD_INPUT)?;
            let policy = WorkspaceProjectionCircuitPolicy::default();
            let out = run_workspace_projection_circuit(
                &policy,
                &WorkspaceProjectionRequest {
                    panel_facts: [false; 8],
                    seq: 1,
                    viewport_w: req.viewport_w,
                    viewport_h: req.viewport_h,
                    current_page: WorkspacePage::Sessions as u16,
                    nav_event: NavEvent::OpenAtlas as u16,
                    col: req.col,
                    row: req.row,
                    focus_col: 0,
                    focus_row: 0,
                    has_session: req.has_session,
                    stale: req.stale,
                    edge_tap: req.edge_tap,
                },
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            let resp = FrameResp {
                active_cols: out.active_cols,
                compact_profile: out.compact_profile,
                glyph_mode: out.glyph_mode,
                next_focus_col: out.next_focus_col,
                next_focus_row: out.next_focus_row,
                shift_focus_only: out.shift_focus_only,
                open_session: out.open_session,
            };
            serde_json::to_vec(&resp).map_err(|_| ERR_BAD_INPUT)
        }
        _ => Err(ERR_UNKNOWN_OP),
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
        let ok_req = br#"{"protocolMajor":3,"rexApiRevision":24,"clientInstanceId":"c1","capabilities":["mux-v3","typed-errors","control-data-split"]}"#;
        let ok_resp = cold_dispatch_bytes(COLD_OP_HANDSHAKE, ok_req).unwrap();
        let ok_text = String::from_utf8(ok_resp).unwrap();
        assert!(ok_text.contains("\"outcome\":\"accept\""));

        let legacy_req = br#"{"protocolMajor":3,"rexApiRevision":24,"clientInstanceId":"c1","capabilities":["mux-v3"],"legacyCompat":true}"#;
        assert_eq!(cold_dispatch_bytes(COLD_OP_HANDSHAKE, legacy_req), Err(ERR_BAD_INPUT));

        let ws_req = br#"{"viewport_w":390,"viewport_h":844,"col":1,"row":2,"has_session":true,"stale":true,"edge_tap":false}"#;
        let ws_resp = cold_dispatch_bytes(COLD_OP_WORKSPACE_FRAME, ws_req).unwrap();
        let ws_json: serde_json::Value = serde_json::from_slice(&ws_resp).unwrap();
        assert_eq!(ws_json["compact_profile"], true);
        assert_eq!(ws_json["glyph_mode"], 2);

        assert_eq!(cold_dispatch_bytes(99, b"{}"), Err(ERR_UNKNOWN_OP));
    }
}
