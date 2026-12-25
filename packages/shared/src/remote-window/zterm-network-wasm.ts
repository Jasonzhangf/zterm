// @policy-pep
/**
 * Synchronous, zero-host-import WASM runtime bridge to the single authoritative
 * Rust `zterm-network` gate-level & table-driven chip crate.
 *
 * Works identically across Node, Electron (Mac/Windows), Android WebView,
 * HarmonyOS WebView, and browsers with zero async initialization hazards and
 * zero JavaScript fallback.
 */

import { networkWasmBase64 } from './zterm-network-wasm.generated.js';

interface NetworkWasmExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  abi_version(): number;
  alloc(len: number): number;
  dealloc(ptr: number, len: number): void;
  result_ptr(): number;
  result_len(): number;
  eval_json(opPtr: number, opLen: number, reqPtr: number, reqLen: number): number;
}

export interface NetworkChipsWasmDiagnostics {
  readonly abiVersion: number;
  readonly instantiationCount: number;
  readonly importCount: number;
  readonly callCount: number;
  readonly lastOp: string | null;
}

export interface LockedNetworkPolicyInfo {
  readonly schemaVersion: number;
  readonly policyVersion: string;
  readonly baselineCommit: string;
  readonly lockStatus: string;
  readonly baselineSha256: string;
  readonly activeSha256: string;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

let wasmModule: WebAssembly.Module | undefined;
let wasmExports: NetworkWasmExports | undefined;
let wasmInstantiationCount = 0;
let wasmImportCount = -1;
let wasmCallCount = 0;
let wasmLastOp: string | null = null;

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function ensureExports(): NetworkWasmExports {
if ((wasmExports)) return wasmExports;
{
    if ((!wasmModule)) {
  wasmModule = new WebAssembly.Module(decodeBase64(networkWasmBase64));
  wasmImportCount = WebAssembly.Module.imports(wasmModule).length;
    if ((wasmImportCount !== 0)) {
  throw new Error(`ZTERM_NETWORK_WASM_UNEXPECTED_HOST_IMPORTS:${wasmImportCount}`);
  }
  }
  const instance = new WebAssembly.Instance(wasmModule, {});
  wasmInstantiationCount += 1;
  const exports = instance.exports as NetworkWasmExports;
    if ((exports.abi_version() !== 1)) throw new Error(`ZTERM_NETWORK_WASM_ABI_MISMATCH:${exports.abi_version()}`);
  wasmExports = exports;
  return exports;
}
}

export function getNetworkChipsWasmDiagnostics(): NetworkChipsWasmDiagnostics {
  const exports = ensureExports();
  return {
    abiVersion: exports.abi_version(),
    instantiationCount: wasmInstantiationCount,
    importCount: wasmImportCount,
    callCount: wasmCallCount,
    lastOp: wasmLastOp,
  };
}

export interface NetworkWasmChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}

export function networkWasmChip<TTable, THotInput, TOutput>(op: string): NetworkWasmChip<TTable, THotInput, TOutput> {
  return {
    run: (table, input) => evalNetworkWasm<{ table: TTable; input: THotInput }, TOutput>(op, { table, input }),
  };
}

export function evalNetworkWasm<TReq, TRes>(op: string, req: TReq): TRes {
  const exports = ensureExports();
  const opBytes = textEncoder.encode(op);
  const reqBytes = textEncoder.encode(JSON.stringify(req));
  let opPtr = 0;
  let reqPtr = 0;
  try {
    opPtr = exports.alloc(opBytes.length);
    reqPtr = exports.alloc(reqBytes.length);
    new Uint8Array(exports.memory.buffer, opPtr, opBytes.length).set(opBytes);
    new Uint8Array(exports.memory.buffer, reqPtr, reqBytes.length).set(reqBytes);
    const status = exports.eval_json(opPtr, opBytes.length, reqPtr, reqBytes.length);
    const resPtr = exports.result_ptr();
    const resLen = exports.result_len();
    const outText = textDecoder.decode(new Uint8Array(exports.memory.buffer, resPtr, resLen));
    wasmCallCount += 1;
    wasmLastOp = op;
        if ((status !== 0)) {
    throw new Error(`ZTERM_NETWORK_WASM_ERROR(${op}): ${outText}`);
    }
    return JSON.parse(outText) as TRes;
  } catch (error) {
        if ((error instanceof WebAssembly.RuntimeError)) {
    wasmExports = undefined;
    }
    throw error;
  } finally {
        if ((reqPtr !== 0)) {
    exports.dealloc(reqPtr, reqBytes.length);
    }
        if ((opPtr !== 0)) {
    exports.dealloc(opPtr, opBytes.length);
    }
  }
}

export function getLockedNetworkPolicyInfo(): LockedNetworkPolicyInfo {
  return evalNetworkWasm<Record<string, never>, LockedNetworkPolicyInfo>('policy_info', {});
}
