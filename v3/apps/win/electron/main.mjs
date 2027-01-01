/**
 * Ultra-thin Windows Electron main entrypoint for zterm v3.
 *
 * Loads the shared `@zterm/v3-ui-kit` web bundle directly with zero duplicate
 * business pages, flat DESIGN.md window styling (`hasShadow: false`), strict
 * sandbox isolation, and validated WezTerm/Win32 IPC channels rejecting stale
 * `windowBoundsTopLeftPx` payloads.
 */

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BrowserWindow, app, ipcMain } from "electron";
import {
  WIN_PIPE_PREFIX,
  WIN_WINDOW_SPEC,
  validateWinBridgeInvocation,
} from "../src/shell-contract.mjs";

const ELECTRON_DIR = dirname(fileURLToPath(import.meta.url));
const SHARED_UI_INDEX = resolve(ELECTRON_DIR, "../../../packages/ui-kit/index.html");
const PRELOAD_PATH = resolve(ELECTRON_DIR, "./preload.mjs");
const BRIDGE_CHANNEL = "zterm:win-bridge";
const LIVE_BOUNDS_CHANNEL = "zterm:win-live-bounds";

const WIN_WINDOW_OPTIONS = Object.freeze({
  width: WIN_WINDOW_SPEC.defaultWidthPx,
  height: WIN_WINDOW_SPEC.defaultHeightPx,
  minWidth: WIN_WINDOW_SPEC.minWidthPx,
  frame: WIN_WINDOW_SPEC.frame,
  backgroundColor: WIN_WINDOW_SPEC.backgroundColor,
  hasShadow: WIN_WINDOW_SPEC.hasShadow,
  autoHideMenuBar: true,
  show: false,
  webPreferences: Object.freeze({
    preload: PRELOAD_PATH,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
  }),
});

let mainWindow = null;

function readLiveBounds() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    throw new Error("Windows main window is not available for live bounds query");
  }
  const { x, y, width, height } = mainWindow.getBounds();
  return Object.freeze({ x, y, width, height });
}

function handleWinBridgeInvoke(_event, payload) {
  const needsBounds =
    payload &&
    typeof payload === "object" &&
    payload.channel === "win32-window-bounds" &&
    !("windowBoundsTopLeftPx" in payload);
  const candidate = needsBounds
    ? { ...payload, windowBounds: payload.windowBounds ?? readLiveBounds() }
    : payload;
  const validated = validateWinBridgeInvocation(candidate);
  return Object.freeze({
    accepted: true,
    pipePrefix: WIN_PIPE_PREFIX,
    ...validated,
  });
}

function enforceFileOnlyNavigation(event, targetUrl) {
  if (!targetUrl.startsWith("file://")) {
    event.preventDefault();
  }
}

app.whenReady().then(() => {
  ipcMain.handle(LIVE_BOUNDS_CHANNEL, readLiveBounds);
  ipcMain.handle(BRIDGE_CHANNEL, handleWinBridgeInvoke);

  mainWindow = new BrowserWindow({ ...WIN_WINDOW_OPTIONS });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", enforceFileOnlyNavigation);
  mainWindow.once("ready-to-show", () => mainWindow?.show());
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
  mainWindow.loadFile(SHARED_UI_INDEX);
});

app.on("window-all-closed", () => {
  app.quit();
});
