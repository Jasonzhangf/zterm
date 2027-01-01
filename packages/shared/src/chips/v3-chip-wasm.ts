/**
 * Synchronous, zero-host-import WASM bridge to `v3/chips/abi-wasm` (`appsdk-chip-wasm/v1`).
 *
 * Works identically across Node, Electron, Android WebView, HarmonyOS WebView, and
 * browsers with zero async initialization hazards and zero JavaScript fallback.
 */

import { v3ChipWasmBase64 } from './v3-chip-wasm.generated.js';

interface V3ChipWasmExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  chip_abi_version(): number;
  zterm_v3_protocol_major(): number;
  zterm_v3_rex_api_revision(): number;
  chip_alloc(len: number): number;
  chip_dealloc(ptr: number, len: number): void;
  zterm_v3_cold_dispatch(opCode: number, reqPtr: number, reqLen: number, outPtr: number, outCap: number): bigint;
}

export const V3_CHIP_COLD_OPS = {
  handshake: 1,
  workspace_frame: 2,
  scroll_step: 3,
  width_lease: 4,
  file_window: 5,
  remote_touch: 6,
  schedule_next: 7,
  route_select: 8,
  external_drop_outcome: 9,
  remote_file_open_disposition: 10,
  collision_free_file_name: 11,
  file_hub_audience_indices: 12,
  file_hub_sort_rule: 13,
  file_entry_open_intent: 14,
  file_verification_fast_path: 15,
  remote_panel_state: 16,
  local_panel_state: 17,
  download_start_admission: 18,
  preview_chunk_admission: 19,
  download_chunk_admission: 20,
  download_completion_policy: 21,
  app_update_ota_state_resolve: 22,
  app_update_candidate_priority: 23,
  app_update_route_manifest: 24,
  app_update_check_projection: 25,
  tailscale_liveness_verdict: 26,
  route_commit_preference: 27,
  traversal_rtc_disconnected_grace: 28,
  traversal_reconnect_delay: 29,
  traversal_candidate_timeout: 30,
  traversal_initial_failure_classify: 31,
  traversal_ice_candidate_eval: 32,
  traversal_strip_rtc_direct_sdp: 33,
  foreground_resume_step: 34,
  terminal_layout_profile_resolve: 35,
  terminal_quickbar_mic_label: 36,
  tmux_picker_policy_eval: 37,
  live_tui_runtime_policy_eval: 38,
  virtual_controls_eval: 39,
  host_stream_control_eval: 40,
  webrtc_diagnostics_eval: 41,
  remote_window_stage_misc_eval: 42,
  remote_window_overlay_geometry_eval: 43,
  remote_window_bottom_docks_eval: 44,
  remote_window_overlay_helpers_eval: 45,
  remote_window_message_misc_eval: 46,
  remote_audio_eval: 47,
  atlas_view_eval: 48,
  touch_host_controls_eval: 49,
  video_quality_eval: 50,
  workspace_split_eval: 51,
  workspace_stream_target_eval: 52,
  connections_home_eval: 53,
  preview_rail_eval: 54,
  diagnostics_session_eval: 55,
  session_stores_eval: 56,
  rw_semantics_misc_eval: 57,
  rw_touch_gestures_eval: 58,
  superhub_drop_eval: 59,
  config_form_eval: 60,
  cli_policy_eval: 61,
  desktop_gateway_policy_eval: 62,
  ios_win_policy_eval: 63,
  mac_workspace_eval: 64,
  mac_ops_eval: 65,
} as const;

export type V3ChipColdOp = keyof typeof V3_CHIP_COLD_OPS;

export interface V3ChipWasmDiagnostics {
  readonly abiVersion: number;
  readonly importCount: number;
  readonly callCount: number;
  readonly lastOp: string | null;
  readonly protocolMajor: number;
  readonly rexApiRevision: number;
}

const ERR_OUT_BUF_SMALL = -4;
const INITIAL_OUT_CAPACITY = 16 * 1024;
const MAX_OUT_CAPACITY = 4 * 1024 * 1024;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

let wasmModule: WebAssembly.Module | undefined;
let wasmExports: V3ChipWasmExports | undefined;
let wasmImportCount = -1;
let wasmCallCount = 0;
let wasmLastOp: string | null = null;

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
}

function ensureExports(): V3ChipWasmExports {
  if (wasmExports) return wasmExports;
  if (!wasmModule) {
    wasmModule = new WebAssembly.Module(decodeBase64(v3ChipWasmBase64));
    wasmImportCount = WebAssembly.Module.imports(wasmModule).length;
    if (wasmImportCount !== 0) {
      throw new Error(`ZTERM_V3_CHIP_WASM_UNEXPECTED_HOST_IMPORTS:${wasmImportCount}`);
    }
  }
  const instance = new WebAssembly.Instance(wasmModule, {});
  const exports = instance.exports as V3ChipWasmExports;
  if (exports.chip_abi_version() !== 1) {
    throw new Error(`ZTERM_V3_CHIP_WASM_ABI_MISMATCH:${exports.chip_abi_version()}`);
  }
  wasmExports = exports;
  return exports;
}

export function getV3ChipWasmDiagnostics(): V3ChipWasmDiagnostics {
  const exports = ensureExports();
  return {
    abiVersion: exports.chip_abi_version(),
    importCount: wasmImportCount,
    callCount: wasmCallCount,
    lastOp: wasmLastOp,
    protocolMajor: exports.zterm_v3_protocol_major(),
    rexApiRevision: exports.zterm_v3_rex_api_revision(),
  };
}

export function makeV3Chip<TReq, TRes>(op: V3ChipColdOp): (req: TReq) => TRes {
  return (req: TReq) => evalV3ChipCold<TReq, TRes>(op, req);
}

export function evalV3ChipCold<TReq, TRes>(op: V3ChipColdOp, req: TReq): TRes {
  const opCode = Object.prototype.hasOwnProperty.call(V3_CHIP_COLD_OPS, op)
    ? V3_CHIP_COLD_OPS[op]
    : undefined;
  if (opCode === undefined) {
    throw new Error(`ZTERM_V3_CHIP_WASM_UNKNOWN_OP:${String(op)}`);
  }
  const exports = ensureExports();
  const reqBytes = textEncoder.encode(JSON.stringify(req));
  let reqPtr = 0;
  try {
    reqPtr = exports.chip_alloc(reqBytes.length);
    if (reqBytes.length > 0) {
      new Uint8Array(exports.memory.buffer, reqPtr, reqBytes.length).set(reqBytes);
    }
    let outCap = INITIAL_OUT_CAPACITY;
    while (outCap <= MAX_OUT_CAPACITY) {
      let outPtr = 0;
      try {
        outPtr = exports.chip_alloc(outCap);
        const written = Number(
          exports.zterm_v3_cold_dispatch(opCode, reqPtr, reqBytes.length, outPtr, outCap),
        );
        if (written === ERR_OUT_BUF_SMALL) {
          outCap *= 2;
          continue;
        }
        wasmCallCount += 1;
        wasmLastOp = op;
        if (written < 0) {
          throw new Error(`ZTERM_V3_CHIP_WASM_ERROR(${op}):${written}`);
        }
        const outText = textDecoder.decode(new Uint8Array(exports.memory.buffer, outPtr, written));
        return JSON.parse(outText) as TRes;
      } finally {
        if (outPtr !== 0) exports.chip_dealloc(outPtr, outCap);
      }
    }
    throw new Error(`ZTERM_V3_CHIP_WASM_OUT_TOO_LARGE(${op})`);
  } catch (error) {
    if (error instanceof WebAssembly.RuntimeError) wasmExports = undefined;
    throw error;
  } finally {
    if (reqPtr !== 0) exports.chip_dealloc(reqPtr, reqBytes.length);
  }
}
