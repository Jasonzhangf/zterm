/**
 * Thin Capacitor host shell contract for Android (`@zterm/v3-app-android`).
 *
 * Keeps zero business logic, zero duplicate pages, and zero policy branches:
 * - Loads native send flow watermarks exclusively from `v3/config/contracts/file-transfer-throughput.json`.
 * - Enforces single-owner `AndroidConnectionService` generation fencing metadata.
 * - Projects safe-area / IME insets without letting `mirror-fixed` resize tmux directly.
 * - Delegates UI slots to `@zterm/v3-ui-kit` and WASM/frame assembly to `@zterm/v3-runtime`.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as defaultRuntime from "../../../packages/runtime/src/index.mjs";
import * as defaultUiKit from "../../../packages/ui-kit/src/index.mjs";

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
export const ANDROID_FLOW_OWNER = "AndroidConnectionService";
export const THROUGHPUT_CONTRACT_PATH = resolve(
  MODULE_DIR,
  "../../../config/contracts/file-transfer-throughput.json",
);

const ALLOWED_WIDTH_MODES = new Set(["mirror-fixed", "adaptive-phone"]);

function requirePositiveInt(value, fieldName) {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new RangeError(`throughput contract field ${fieldName} must be a positive integer`);
  }
  return value;
}

function requireFinitePx(value, fieldName) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`inset metric ${fieldName} must be a non-negative finite number`);
  }
  return value;
}

/**
 * Load single-source AndroidConnectionService watermark and chunk budgets from JSON contract.
 *
 * @param {string} [contractPath]
 */
export function readAndroidThroughputContract(contractPath = THROUGHPUT_CONTRACT_PATH) {
  const raw = JSON.parse(readFileSync(contractPath, "utf8"));
  if (!raw || typeof raw !== "object" || raw.schema_version !== 1) {
    throw new Error("unsupported throughput contract schema_version");
  }
  const highWatermarkBytes = requirePositiveInt(
    raw.android_send_high_watermark_bytes,
    "android_send_high_watermark_bytes",
  );
  const lowWatermarkBytes = requirePositiveInt(
    raw.android_send_low_watermark_bytes,
    "android_send_low_watermark_bytes",
  );
  if (highWatermarkBytes <= lowWatermarkBytes) {
    throw new RangeError("android_send_high_watermark_bytes must exceed low watermark");
  }
  return Object.freeze({
    owner: ANDROID_FLOW_OWNER,
    schemaVersion: raw.schema_version,
    wireChunkBytes: requirePositiveInt(raw.wire_chunk_bytes, "wire_chunk_bytes"),
    uploadWindowChunks: requirePositiveInt(raw.upload_window_chunks, "upload_window_chunks"),
    nativeWriteBatchChunks: requirePositiveInt(
      raw.native_write_batch_chunks,
      "native_write_batch_chunks",
    ),
    sendHighWatermarkBytes: highWatermarkBytes,
    sendLowWatermarkBytes: lowWatermarkBytes,
  });
}

/**
 * Project native send-buffer pressure against the authoritative AndroidConnectionService contract.
 * OPEN congestion pauses writes via hysteresis; it never signals a transport reconnect.
 */
export function evaluateTransportFlowSnapshot(contract, flowState) {
  const nativeBufferedBytes = requireFinitePx(
    flowState?.nativeBufferedBytes ?? 0,
    "nativeBufferedBytes",
  );
  const serviceQueuedBytes = requireFinitePx(
    flowState?.serviceQueuedBytes ?? 0,
    "serviceQueuedBytes",
  );
  const totalQueuedBytes = nativeBufferedBytes + serviceQueuedBytes;
  const previouslyBackpressured = flowState?.backpressured === true;
  const shouldPause =
    totalQueuedBytes >= contract.sendHighWatermarkBytes ||
    (previouslyBackpressured && totalQueuedBytes > contract.sendLowWatermarkBytes);

  return Object.freeze({
    owner: contract.owner,
    nativeBufferedBytes,
    serviceQueuedBytes,
    totalQueuedBytes,
    backpressured: shouldPause,
    triggersReconnect: false,
  });
}

/**
 * Monotonic generation fence preventing stale transport callbacks from mutating newer connections.
 */
export function createGenerationFence(initialGeneration = 0) {
  if (!Number.isSafeInteger(initialGeneration) || initialGeneration < 0) {
    throw new RangeError("initialGeneration must be a non-negative safe integer");
  }
  let active = initialGeneration;
  return Object.freeze({
    current: () => active,
    next: () => {
      active += 1;
      return active;
    },
    accepts: (candidate) => Number.isSafeInteger(candidate) && candidate === active,
  });
}

/**
 * Project safe-area and IME insets for Capacitor layout without mutating tmux geometry directly.
 */
export function projectSafeAreaAndIme(metrics) {
  const widthMode = metrics?.widthMode;
  if (!ALLOWED_WIDTH_MODES.has(widthMode)) {
    throw new RangeError(`invalid widthMode: ${String(widthMode)}`);
  }
  const topInsetPx = requireFinitePx(metrics.topInsetPx, "topInsetPx");
  const bottomInsetPx = requireFinitePx(metrics.bottomInsetPx, "bottomInsetPx");
  const imeHeightPx = requireFinitePx(metrics.imeHeightPx, "imeHeightPx");
  const prevImeHeightPx = requireFinitePx(metrics.prevImeHeightPx ?? 0, "prevImeHeightPx");
  return Object.freeze({
    widthMode,
    paddingTopPx: topInsetPx,
    paddingBottomPx: Math.max(bottomInsetPx, imeHeightPx),
    netImeDeltaPx: imeHeightPx - prevImeHeightPx,
    mutatesTmuxGeometryDirectly: false,
    canRequestAdaptiveWidthLease: widthMode === "adaptive-phone",
  });
}

/**
 * Build the immutable Android host descriptor delegating UI to ui-kit and state/WASM to runtime.
 */
export function buildAndroidHostContract(options = {}) {
  const contract = readAndroidThroughputContract(options.contractPath);
  const runtime = options.runtime ?? defaultRuntime;
  if (typeof runtime?.loadWasmBridge !== "function" || typeof runtime?.createFrameAssembler !== "function") {
    throw new TypeError("Android shell requires @zterm/v3-runtime exports (loadWasmBridge, createFrameAssembler)");
  }
  const uiKit = options.uiKit ?? defaultUiKit;
  if (
    !uiKit ||
    !Array.isArray(uiKit.CANONICAL_SLOT_IDS) ||
    typeof uiKit.createCanonicalSlotRegistry !== "function"
  ) {
    throw new TypeError("Android shell requires @zterm/v3-ui-kit exports (CANONICAL_SLOT_IDS, createCanonicalSlotRegistry)");
  }
  return Object.freeze({
    platform: "android",
    shellKind: "capacitor",
    flowContract: contract,
    fence: createGenerationFence(options.initialGeneration ?? 0),
    slotIds: uiKit.CANONICAL_SLOT_IDS,
    runtimePackage: "@zterm/v3-runtime",
    uiKitPackage: "@zterm/v3-ui-kit",
    runtime,
    uiKit,
  });
}
