/**
 * Thin Electron host shell contract for Windows (`@zterm/v3-app-win`).
 *
 * Isolates Electron window/tray metadata and WezTerm/Win32 native bridge validation:
 * - Allowlisted native bridge channels with generation fencing and live window bounds.
 * - Rejects stale `windowBoundsTopLeftPx` payloads fail-closed.
 * - Delegates UI slots to `@zterm/v3-ui-kit` and state/WASM to `@zterm/v3-runtime`.
 */

import * as defaultRuntime from "../../../packages/runtime/src/index.mjs";
import * as defaultUiKit from "../../../packages/ui-kit/src/index.mjs";

export const WIN_PIPE_PREFIX = "\\\\.\\pipe\\";

export const WIN_WINDOW_SPEC = Object.freeze({
  minWidthPx: 390,
  defaultWidthPx: 1200,
  defaultHeightPx: 780,
  frame: false,
  backgroundColor: defaultUiKit.resolveThemeTokens("dark").colors.background,
  hasShadow: false,
});

export const WIN_TRAY_ITEMS = Object.freeze([
  Object.freeze({ id: "win.tray.open", intent: "WINDOW_FOCUS" }),
  Object.freeze({ id: "win.tray.terminals", intent: "SESSION_LIST_FOCUS" }),
  Object.freeze({ id: "win.tray.exit", intent: "APP_QUIT" }),
]);

export const WIN_BRIDGE_CHANNELS = Object.freeze({
  "wezterm-mux-pipe": Object.freeze({ requiresBounds: false, side: "data-plane" }),
  "win32-window-bounds": Object.freeze({ requiresBounds: true, side: "input-mapping" }),
  "win32-hotkey-register": Object.freeze({ requiresBounds: false, side: "shell" }),
  "win32-clipboard-sync": Object.freeze({ requiresBounds: false, side: "shell" }),
  "win32-tray-action": Object.freeze({ requiresBounds: false, side: "shell" }),
});

function hasValidLiveBounds(bounds) {
  return (
    bounds !== null &&
    typeof bounds === "object" &&
    Number.isFinite(bounds.x) &&
    Number.isFinite(bounds.y) &&
    Number.isFinite(bounds.width) &&
    bounds.width > 0 &&
    Number.isFinite(bounds.height) &&
    bounds.height > 0
  );
}

/**
 * Validate an outbound Windows/WezTerm native bridge invocation fail-closed.
 */
export function validateWinBridgeInvocation(payload) {
  if (!payload || typeof payload !== "object") {
    throw new TypeError("Windows bridge invocation must be an object");
  }
  if ("windowBoundsTopLeftPx" in payload) {
    throw new Error("stale windowBoundsTopLeftPx is forbidden; send live windowBounds");
  }
  const spec = Object.hasOwn(WIN_BRIDGE_CHANNELS, payload.channel)
    ? WIN_BRIDGE_CHANNELS[payload.channel]
    : null;
  if (spec === null) {
    throw new RangeError(`unknown Windows bridge channel: ${String(payload.channel)}`);
  }
  if (!Number.isSafeInteger(payload.transportGeneration) || payload.transportGeneration < 0) {
    throw new RangeError("transportGeneration must be a non-negative safe integer");
  }
  if (spec.requiresBounds && !hasValidLiveBounds(payload.windowBounds)) {
    throw new RangeError(`channel ${payload.channel} requires positive live windowBounds`);
  }
  return Object.freeze({
    channel: payload.channel,
    side: spec.side,
    transportGeneration: payload.transportGeneration,
    windowBounds: spec.requiresBounds ? Object.freeze({ ...payload.windowBounds }) : null,
  });
}

/**
 * Build the immutable Windows Electron + WezTerm bridge contract.
 */
export function registerWinHostShell(options = {}) {
  const pipeName = options.weztermPipeName;
  if (typeof pipeName !== "string" || !pipeName.startsWith(WIN_PIPE_PREFIX) || pipeName.length <= WIN_PIPE_PREFIX.length) {
    throw new Error(`weztermPipeName must start with ${WIN_PIPE_PREFIX}`);
  }
  const runtime = options.runtime ?? defaultRuntime;
  if (typeof runtime?.createFrameAssembler !== "function") {
    throw new TypeError("Windows shell requires @zterm/v3-runtime createFrameAssembler");
  }
  const uiKit = options.uiKit ?? defaultUiKit;
  if (!uiKit || typeof uiKit.createTypedIntent !== "function" || typeof uiKit.createWorkspaceProjector !== "function") {
    throw new TypeError("Windows shell requires @zterm/v3-ui-kit exports (createTypedIntent, createWorkspaceProjector)");
  }
  return Object.freeze({
    platform: "win",
    shellKind: "electron",
    weztermPipeName: pipeName,
    window: WIN_WINDOW_SPEC,
    tray: WIN_TRAY_ITEMS,
    channels: WIN_BRIDGE_CHANNELS,
    runtimePackage: "@zterm/v3-runtime",
    uiKitPackage: "@zterm/v3-ui-kit",
    runtime,
    uiKit,
  });
}
