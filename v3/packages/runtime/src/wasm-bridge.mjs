/**
 * Zero-fallback WASM bridge for `zterm_v3_abi_wasm.wasm`.
 *
 * Strictly acts as a dumb PEP boundary:
 * - Zero JS policy fallback if the WASM artifact is missing or malformed.
 * - Enforces zero host imports (`WebAssembly.Module.imports(mod).length === 0`).
 * - Cold path (`zterm_v3_cold_dispatch`): structured JSON dispatch with RAII buffer release.
 * - Hot path (`zterm_v3_hot_region_*`): binary linear-memory slice handles (`region_id + offset + len + generation`).
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder("utf-8", { fatal: true });

export const EXPECTED_WASM_ABI_VERSION = 1;
export const COLD_OP_HANDSHAKE = 1;
export const COLD_OP_WORKSPACE_FRAME = 2;
export const HOT_HEADER_BYTES = 12;

const INITIAL_COLD_OUT_BYTES = 4096;
const MAX_COLD_OUT_BYTES = 1024 * 1024;
const MAX_U32 = 0xffffffff;
const MAX_U64 = 0xffffffffffffffffn;

const DEFAULT_WASM_CANDIDATES = Object.freeze([
  "/Volumes/Intel/cargo-target/wasm32-unknown-unknown/release/zterm_v3_abi_wasm.wasm",
  resolve(MODULE_DIR, "../../../target/wasm32-unknown-unknown/release/zterm_v3_abi_wasm.wasm"),
]);

export const WASM_ERROR_CODES = Object.freeze({
  "-1": "ERR_INVALID_PTR",
  "-2": "ERR_BAD_INPUT",
  "-3": "ERR_STALE_GENERATION",
  "-4": "ERR_OUT_BUF_SMALL",
  "-5": "ERR_UNKNOWN_OP",
  "-6": "ERR_REGION_TABLE_FULL",
  "-7": "ERR_REGION_NOT_FOUND",
});

const REQUIRED_EXPORTS = Object.freeze([
  "memory",
  "chip_abi_version",
  "zterm_v3_protocol_major",
  "zterm_v3_rex_api_revision",
  "chip_alloc",
  "chip_dealloc",
  "zterm_v3_hot_arena_ensure",
  "zterm_v3_hot_region_eval",
  "zterm_v3_hot_region_release",
  "zterm_v3_cold_dispatch",
]);

export class WasmBridgeError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {{ wasmCode?: number, detail?: unknown }} [meta]
   */
  constructor(code, message, meta = {}) {
    super(message);
    this.name = "WasmBridgeError";
    this.code = code;
    this.wasmCode = meta.wasmCode ?? null;
    this.detail = meta.detail ?? null;
  }
}

function mapNegativeWasmCode(wasmCode, context) {
  const key = String(wasmCode);
  const symbol = WASM_ERROR_CODES[key] ?? "ERR_WASM_UNKNOWN";
  return new WasmBridgeError(symbol, `${context} failed with ${symbol} (${wasmCode})`, {
    wasmCode,
  });
}

function assertUint32(value, fieldName) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > MAX_U32) {
    throw new WasmBridgeError(
      "INVALID_HOT_HANDLE",
      `hot handle field ${fieldName} must be an integer u32`,
      { detail: { fieldName, value } },
    );
  }
  return value;
}

function parseGenerationU64(value) {
  if (typeof value === "bigint") {
    if (value < 0n || value > MAX_U64) {
      throw new WasmBridgeError(
        "INVALID_HOT_HANDLE",
        "hot handle field generation must fit in u64",
        { detail: { fieldName: "generation", value: String(value) } },
      );
    }
    return value;
  }
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return BigInt(value);
  }
  throw new WasmBridgeError(
    "INVALID_HOT_HANDLE",
    "hot handle field generation must be a non-negative u64 bigint or safe integer",
    { detail: { fieldName: "generation", value } },
  );
}

/**
 * Resolve the path to `zterm_v3_abi_wasm.wasm` fail-closed.
 * When an explicit path or `ZTERM_V3_WASM_PATH` env var is supplied, it is never bypassed.
 *
 * @param {string} [explicitPath]
 * @returns {string}
 */
export function resolveWasmArtifactPath(explicitPath) {
  const envPath = process.env.ZTERM_V3_WASM_PATH;
  const pinned = explicitPath ?? (envPath && envPath.length > 0 ? envPath : undefined);
  if (pinned !== undefined) {
    const resolved = resolve(pinned);
    if (!existsSync(resolved)) {
      throw new WasmBridgeError(
        "WASM_ARTIFACT_MISSING",
        `configured WASM artifact not found: ${resolved}`,
        { detail: { path: resolved } },
      );
    }
    return resolved;
  }
  const found = DEFAULT_WASM_CANDIDATES.find((candidate) => existsSync(candidate));
  if (!found) {
    throw new WasmBridgeError(
      "WASM_ARTIFACT_MISSING",
      `zterm_v3_abi_wasm.wasm not found in default paths: ${DEFAULT_WASM_CANDIDATES.join(", ")}`,
      { detail: { candidates: [...DEFAULT_WASM_CANDIDATES] } },
    );
  }
  return found;
}

function validateZeroImportModule(bytes) {
  const mod = new WebAssembly.Module(bytes);
  const imports = WebAssembly.Module.imports(mod);
  if (imports.length > 0) {
    throw new WasmBridgeError(
      "WASM_IMPORTS_FORBIDDEN",
      `expected zero-import WASM module, got ${imports.length} import(s)`,
      { detail: { imports } },
    );
  }
  return mod;
}

function verifyExports(instance) {
  const missing = REQUIRED_EXPORTS.filter((name) => !(name in instance.exports));
  if (missing.length > 0) {
    throw new WasmBridgeError(
      "WASM_EXPORTS_MISSING",
      `WASM module missing required export(s): ${missing.join(", ")}`,
      { detail: { missing } },
    );
  }
}

function allocRegion(exportsObj, size) {
  const ptr = exportsObj.chip_alloc(size);
  if (ptr === 0) {
    throw new WasmBridgeError("WASM_ALLOC_FAILED", `chip_alloc(${size}) returned null pointer`);
  }
  return ptr;
}

function invokeColdWithCap(exportsObj, opCode, reqBytes, outCap) {
  const reqPtr = allocRegion(exportsObj, reqBytes.byteLength);
  let outPtr = 0;
  try {
    new Uint8Array(exportsObj.memory.buffer, reqPtr, reqBytes.byteLength).set(reqBytes);
    outPtr = allocRegion(exportsObj, outCap);
    const writtenBig = exportsObj.zterm_v3_cold_dispatch(
      opCode,
      reqPtr,
      reqBytes.byteLength,
      outPtr,
      outCap,
    );
    const written = Number(writtenBig);
    if (written === -4) {
      return { retry: true, bytes: null };
    }
    if (written < 0) {
      throw mapNegativeWasmCode(written, `zterm_v3_cold_dispatch(op=${opCode})`);
    }
    const copy = new Uint8Array(exportsObj.memory.buffer, outPtr, written).slice();
    return { retry: false, bytes: copy };
  } finally {
    if (outPtr !== 0) {
      exportsObj.chip_dealloc(outPtr, outCap);
    }
    exportsObj.chip_dealloc(reqPtr, reqBytes.byteLength);
  }
}

/**
 * Load and instantiate the zero-import v3 WASM chip ABI.
 *
 * @param {{ wasmPath?: string, wasmBytes?: Uint8Array }} [options]
 */
export function loadWasmBridge(options = {}) {
  const artifactPath = options.wasmBytes ? "<in-memory>" : resolveWasmArtifactPath(options.wasmPath);
  const bytes = options.wasmBytes ?? readFileSync(artifactPath);
  const mod = validateZeroImportModule(bytes);
  const instance = new WebAssembly.Instance(mod, {});
  verifyExports(instance);

  const exportsObj = instance.exports;
  const abiVersion = exportsObj.chip_abi_version();
  if (abiVersion !== EXPECTED_WASM_ABI_VERSION) {
    throw new WasmBridgeError(
      "WASM_ABI_MISMATCH",
      `expected ABI version ${EXPECTED_WASM_ABI_VERSION}, got ${abiVersion}`,
      { detail: { expected: EXPECTED_WASM_ABI_VERSION, actual: abiVersion } },
    );
  }

  const protocolMajor = exportsObj.zterm_v3_protocol_major();
  const rexApiRevision = exportsObj.zterm_v3_rex_api_revision();

  function coldDispatch(opCode, requestPayload) {
    const reqBytes = TEXT_ENCODER.encode(JSON.stringify(requestPayload));
    let outCap = INITIAL_COLD_OUT_BYTES;
    while (outCap <= MAX_COLD_OUT_BYTES) {
      const attempt = invokeColdWithCap(exportsObj, opCode, reqBytes, outCap);
      if (!attempt.retry) {
        return JSON.parse(TEXT_DECODER.decode(attempt.bytes));
      }
      outCap *= 2;
    }
    throw new WasmBridgeError(
      "ERR_OUT_BUF_SMALL",
      `cold dispatch response exceeded maximum buffer budget (${MAX_COLD_OUT_BYTES} bytes)`,
      { wasmCode: -4 },
    );
  }

  function negotiateHandshake(hello) {
    return coldDispatch(COLD_OP_HANDSHAKE, hello);
  }

  function projectWorkspaceFrame(frameRequest) {
    return coldDispatch(COLD_OP_WORKSPACE_FRAME, frameRequest);
  }

  function ensureHotArena(minBytes) {
    const checked = assertUint32(minBytes, "minBytes");
    return exportsObj.zterm_v3_hot_arena_ensure(checked);
  }

  /**
   * Evaluate a hot-path linear-memory slice handle directly into a 12-byte binary header.
   * Zero JSON serialization crosses this boundary.
   *
   * @param {{ regionId: number, offset: number, len: number, generation: bigint | number }} handle
   */
  function evalHotSlice(handle) {
    if (!handle || typeof handle !== "object") {
      throw new WasmBridgeError("INVALID_HOT_HANDLE", "hot slice handle must be an object");
    }
    const regionId = assertUint32(handle.regionId, "regionId");
    const offset = assertUint32(handle.offset, "offset");
    const len = assertUint32(handle.len, "len");
    const generation = parseGenerationU64(handle.generation);

    const outPtr = allocRegion(exportsObj, HOT_HEADER_BYTES);
    try {
      const written = exportsObj.zterm_v3_hot_region_eval(
        regionId,
        generation,
        outPtr,
        HOT_HEADER_BYTES,
      );
      if (written < 0) {
        throw mapNegativeWasmCode(written, `zterm_v3_hot_region_eval(region=${regionId})`);
      }
      const view = new DataView(exportsObj.memory.buffer, outPtr, HOT_HEADER_BYTES);
      return Object.freeze({
        regionId,
        offset,
        len,
        generation,
        magicValid: view.getUint32(0, true) === 1,
        sliceLen: view.getUint32(4, true),
        generationLow32: view.getUint32(8, true),
      });
    } finally {
      exportsObj.chip_dealloc(outPtr, HOT_HEADER_BYTES);
    }
  }

  /**
   * Low-level raw-pointer call to verify null-pointer fail-closed ABI behavior.
   *
   * @param {number} regionId
   * @param {bigint | number} generation
   * @param {number} outPtr
   * @param {number} outCap
   */
  function evalHotRawPtr(regionId, generation, outPtr, outCap) {
    const rid = assertUint32(regionId, "regionId");
    const gen = parseGenerationU64(generation);
    const ptr = assertUint32(outPtr, "outPtr");
    const cap = assertUint32(outCap, "outCap");
    const rc = exportsObj.zterm_v3_hot_region_eval(rid, gen, ptr, cap);
    if (rc < 0) {
      throw mapNegativeWasmCode(rc, `zterm_v3_hot_region_eval(raw outPtr=${ptr})`);
    }
    return rc;
  }

  function releaseHotSlice(regionId, generation) {
    const rid = assertUint32(regionId, "regionId");
    const gen = parseGenerationU64(generation);
    const rc = exportsObj.zterm_v3_hot_region_release(rid, gen);
    if (rc < 0) {
      throw mapNegativeWasmCode(rc, `zterm_v3_hot_region_release(region=${rid})`);
    }
    return Object.freeze({ released: true, regionId: rid, generation: gen });
  }

  return Object.freeze({
    artifactPath,
    abiVersion,
    protocolMajor,
    rexApiRevision,
    coldDispatch,
    negotiateHandshake,
    projectWorkspaceFrame,
    ensureHotArena,
    evalHotSlice,
    evalHotRawPtr,
    releaseHotSlice,
  });
}
