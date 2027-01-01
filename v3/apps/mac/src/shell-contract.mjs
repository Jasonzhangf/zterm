/**
 * Thin Electron host shell contract for macOS (`@zterm/v3-app-mac`).
 *
 * Exposes only desktop host integration metadata and signing fail-closed guards:
 * - Persistent Keychain identity precedence (`ZTERM_MAC_SIGN_IDENTITY` -> `Apple Development:` -> `ZTerm Local Code Signing`).
 * - Declarative Electron window, menu shortcut, tray, and helper binary tables.
 * - Delegates UI rendering slots to `@zterm/v3-ui-kit` and state/WASM to `@zterm/v3-runtime`.
 */

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as defaultRuntime from "../../../packages/runtime/src/index.mjs";
import * as defaultUiKit from "../../../packages/ui-kit/src/index.mjs";

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));

export const MAC_SIGN_RESOLVER_PATH = resolve(MODULE_DIR, "../scripts/resolve-sign-identity.sh");

export const MAC_SIGN_PRECEDENCE = Object.freeze([
  "ZTERM_MAC_SIGN_IDENTITY",
  "Apple Development:",
  "ZTerm Local Code Signing",
]);

export const MAC_WINDOW_PROFILE = Object.freeze({
  minWidthPx: 390,
  defaultWidthPx: 1180,
  defaultHeightPx: 760,
  titleBarStyle: "hiddenInset",
  backgroundColor: defaultUiKit.resolveThemeTokens("dark").colors.background,
  hasShadow: false,
  vibrancy: null,
});

export const MAC_MENU_SHORTCUTS = Object.freeze([
  Object.freeze({ id: "session.new", accelerator: "CommandOrControl+T", intent: "SESSION_CREATE" }),
  Object.freeze({ id: "session.close", accelerator: "CommandOrControl+W", intent: "TAB_CLOSE" }),
  Object.freeze({ id: "workspace.search", accelerator: "CommandOrControl+K", intent: "COMMAND_PALETTE_OPEN" }),
  Object.freeze({ id: "app.settings", accelerator: "CommandOrControl+,", intent: "SETTINGS_OPEN" }),
]);

export const MAC_TRAY_ENTRIES = Object.freeze([
  Object.freeze({ id: "tray.focus", intent: "WINDOW_FOCUS" }),
  Object.freeze({ id: "tray.new-session", intent: "SESSION_CREATE" }),
  Object.freeze({ id: "tray.quit", intent: "APP_QUIT" }),
]);

export const MAC_NATIVE_HELPERS = Object.freeze([
  "zterm-hotkey-tap",
  "zterm-screenshot-helper",
]);

const FORBIDDEN_ADHOC_TOKENS = new Set(["-", "adhoc", "ad-hoc"]);

/**
 * Reject missing or ad-hoc macOS code-signing identities fail-closed.
 */
export function assertPersistentMacIdentity(identity) {
  if (typeof identity !== "string") {
    throw new TypeError("macOS signing identity must be a non-empty string");
  }
  const normalized = identity.trim();
  if (normalized.length === 0) {
    throw new Error("macOS signing identity cannot be empty");
  }
  if (FORBIDDEN_ADHOC_TOKENS.has(normalized.toLowerCase())) {
    throw new Error(`ad-hoc macOS signing identity is forbidden: ${normalized}`);
  }
  return normalized;
}

/**
 * Assemble the immutable Electron host plan for macOS.
 */
export function createMacHostPlan(options = {}) {
  const verifiedIdentity = assertPersistentMacIdentity(options.signIdentity);
  const runtime = options.runtime ?? defaultRuntime;
  if (typeof runtime?.loadWasmBridge !== "function") {
    throw new TypeError("macOS shell requires @zterm/v3-runtime loadWasmBridge");
  }
  const uiKit = options.uiKit ?? defaultUiKit;
  if (!uiKit || typeof uiKit.resolveThemeTokens !== "function" || typeof uiKit.createTypedIntent !== "function") {
    throw new TypeError("macOS shell requires @zterm/v3-ui-kit exports (resolveThemeTokens, createTypedIntent)");
  }
  return Object.freeze({
    platform: "mac",
    shellKind: "electron",
    signing: Object.freeze({
      identity: verifiedIdentity,
      allowAdhoc: false,
      precedence: MAC_SIGN_PRECEDENCE,
      resolverScript: MAC_SIGN_RESOLVER_PATH,
    }),
    window: MAC_WINDOW_PROFILE,
    shortcuts: MAC_MENU_SHORTCUTS,
    tray: MAC_TRAY_ENTRIES,
    helpers: MAC_NATIVE_HELPERS,
    runtimePackage: "@zterm/v3-runtime",
    uiKitPackage: "@zterm/v3-ui-kit",
    runtime,
    uiKit,
  });
}
