/**
 * Browser/WebView/Electron zero-import WASM loader for `zterm_v3_abi_wasm.wasm`.
 *
 * Uses pure Web APIs only (zero Node builtins).
 * Strictly fail-closed: rejects missing artifacts, non-zero imports, or ABI mismatches.
 * Zero JS policy fallback.
 */

const WEB_ENCODER = new TextEncoder();
const WEB_DECODER = new TextDecoder("utf-8", { fatal: true });

export const WEB_WASM_ABI_VERSION = 1;
export const WEB_COLD_OP_HANDSHAKE = 1;
export const WEB_COLD_OP_WORKSPACE_FRAME = 2;
export const WEB_COLD_OP_SCROLL_STEP = 3;
export const WEB_COLD_OP_WIDTH_LEASE = 4;
export const WEB_COLD_OP_FILE_WINDOW = 5;
export const WEB_COLD_OP_REMOTE_TOUCH = 6;
export const WEB_COLD_OP_SCHEDULE_NEXT = 7;
export const WEB_COLD_OP_ROUTE_SELECT = 8;

const START_OUT_CAP = 4096;
const LIMIT_OUT_CAP = 512 * 1024;

export class WebWasmError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {unknown} [detail]
   */
  constructor(code, message, detail = null) {
    super(message);
    this.name = "WebWasmError";
    this.code = code;
    this.detail = detail;
  }
}

const REQUIRED_WEB_EXPORTS = Object.freeze([
  "memory",
  "chip_abi_version",
  "zterm_v3_protocol_major",
  "zterm_v3_rex_api_revision",
  "chip_alloc",
  "chip_dealloc",
  "zterm_v3_cold_dispatch",
]);

/**
 * Instantiate zero-import `zterm_v3_abi_wasm.wasm` directly from raw bytes.
 *
 * @param {ArrayBuffer | Uint8Array} rawBytes
 * @param {string} [sourceLabel="<memory>"]
 */
export function instantiateWebWasmBytes(rawBytes, sourceLabel = "<memory>") {
  const mod = new WebAssembly.Module(rawBytes);
  const imports = WebAssembly.Module.imports(mod);
  if (imports.length > 0) {
    throw new WebWasmError(
      "WASM_IMPORTS_FORBIDDEN",
      `refusing WASM module with ${imports.length} host import(s)`,
      { imports },
    );
  }

  const instance = new WebAssembly.Instance(mod, {});
  const exportsObj = instance.exports;
  const missing = REQUIRED_WEB_EXPORTS.filter((name) => !(name in exportsObj));
  if (missing.length > 0) {
    throw new WebWasmError(
      "WASM_EXPORTS_MISSING",
      `missing required WASM export(s): ${missing.join(", ")}`,
      { missing },
    );
  }

  const abiVersion = exportsObj.chip_abi_version();
  if (abiVersion !== WEB_WASM_ABI_VERSION) {
    throw new WebWasmError(
      "WASM_ABI_MISMATCH",
      `expected ABI v${WEB_WASM_ABI_VERSION}, got v${abiVersion}`,
      { expected: WEB_WASM_ABI_VERSION, actual: abiVersion },
    );
  }

  function runCold(opCode, payload) {
    const reqBytes = WEB_ENCODER.encode(JSON.stringify(payload));
    const reqPtr = exportsObj.chip_alloc(reqBytes.byteLength);
    if (reqPtr === 0) {
      throw new WebWasmError("WASM_ALLOC_FAILED", "chip_alloc failed for request buffer");
    }
    try {
      new Uint8Array(exportsObj.memory.buffer, reqPtr, reqBytes.byteLength).set(reqBytes);
      let cap = START_OUT_CAP;
      while (cap <= LIMIT_OUT_CAP) {
        const outPtr = exportsObj.chip_alloc(cap);
        if (outPtr === 0) {
          throw new WebWasmError("WASM_ALLOC_FAILED", "chip_alloc failed for output buffer");
        }
        try {
          const rc = Number(
            exportsObj.zterm_v3_cold_dispatch(opCode, reqPtr, reqBytes.byteLength, outPtr, cap),
          );
          if (rc === -4) {
            cap *= 2;
            continue;
          }
          if (rc < 0) {
            throw new WebWasmError("WASM_DISPATCH_FAILED", `cold dispatch op=${opCode} rc=${rc}`, {
              opCode,
              rc,
            });
          }
          const copy = new Uint8Array(exportsObj.memory.buffer, outPtr, rc).slice();
          return JSON.parse(WEB_DECODER.decode(copy));
        } finally {
          exportsObj.chip_dealloc(outPtr, cap);
        }
      }
      throw new WebWasmError("WASM_OUT_TOO_LARGE", `cold dispatch op=${opCode} exceeded ${LIMIT_OUT_CAP}B`);
    } finally {
      exportsObj.chip_dealloc(reqPtr, reqBytes.byteLength);
    }
  }

  return Object.freeze({
    sourceLabel,
    importsCount: imports.length,
    abiVersion,
    protocolMajor: exportsObj.zterm_v3_protocol_major(),
    rexApiRevision: exportsObj.zterm_v3_rex_api_revision(),
    negotiateHandshake: (hello) => runCold(WEB_COLD_OP_HANDSHAKE, hello),
    projectWorkspaceFrame: (frameReq) => runCold(WEB_COLD_OP_WORKSPACE_FRAME, frameReq),
    stepScroll: (req) => runCold(WEB_COLD_OP_SCROLL_STEP, req),
    evalWidthLease: (req) => runCold(WEB_COLD_OP_WIDTH_LEASE, req),
    stepFileWindow: (req) => runCold(WEB_COLD_OP_FILE_WINDOW, req),
    mapRemoteTouch: (req) => runCold(WEB_COLD_OP_REMOTE_TOUCH, req),
    recomputeNextFireMs: (req) => runCold(WEB_COLD_OP_SCHEDULE_NEXT, req),
    selectBestIceRoute: (req) => runCold(WEB_COLD_OP_ROUTE_SELECT, req),
  });
}

/**
 * Fetch and instantiate `./zterm_v3_abi_wasm.wasm` with `{}` imports.
 *
 * @param {string} [wasmUrl="./zterm_v3_abi_wasm.wasm"]
 */
export async function loadWebWasmBridge(wasmUrl = "./zterm_v3_abi_wasm.wasm") {
  let response;
  try {
    response = await fetch(wasmUrl);
  } catch (err) {
    throw new WebWasmError("WASM_FETCH_FAILED", `failed to fetch ${wasmUrl}: ${String(err)}`, {
      wasmUrl,
      cause: String(err),
    });
  }
  if (!response.ok) {
    throw new WebWasmError(
      "WASM_HTTP_ERROR",
      `failed to fetch ${wasmUrl}: HTTP ${response.status}`,
      { wasmUrl, status: response.status },
    );
  }
  const bytes = await response.arrayBuffer();
  return instantiateWebWasmBytes(bytes, wasmUrl);
}
