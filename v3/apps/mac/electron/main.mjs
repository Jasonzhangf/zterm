/**
 * Ultra-thin macOS Electron main entrypoint for zterm v3.
 *
 * Loads the shared `@zterm/v3-ui-kit` web bundle directly with zero duplicate
 * business pages, flat DESIGN.md window styling (`hasShadow: false`), strict
 * sandbox isolation, and typed menu shortcut intents.
 */

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BrowserWindow, Menu, Tray, app, nativeImage } from "electron";
import {
  MAC_MENU_SHORTCUTS,
  MAC_TRAY_ENTRIES,
  MAC_WINDOW_PROFILE,
} from "../src/shell-contract.mjs";

const ELECTRON_DIR = dirname(fileURLToPath(import.meta.url));
const SHARED_UI_INDEX = resolve(ELECTRON_DIR, "../../../packages/ui-kit/index.html");
const PRELOAD_PATH = resolve(ELECTRON_DIR, "./preload.mjs");
const INTENT_CHANNEL = "zterm:mac-intent";

function dispatchIntent(getWindow, intent, source) {
  if (intent === "APP_QUIT") {
    app.quit();
    return;
  }
  const win = getWindow();
  if (!win || win.isDestroyed()) {
    return;
  }
  if (intent === "WINDOW_FOCUS") {
    if (win.isMinimized()) {
      win.restore();
    }
    win.show();
    win.focus();
    return;
  }
  win.webContents.send(INTENT_CHANNEL, Object.freeze({ intent, source }));
}

function buildMacMenu(getWindow) {
  const shortcutItems = MAC_MENU_SHORTCUTS.map((entry) => ({
    label: entry.id,
    accelerator: entry.accelerator,
    click: () => dispatchIntent(getWindow, entry.intent, "mac-menu"),
  }));
  return Menu.buildFromTemplate([
    { role: "appMenu" },
    { role: "editMenu" },
    { label: "Workspace", submenu: shortcutItems },
    { role: "windowMenu" },
  ]);
}

function buildMacTray(getWindow) {
  const tray = new Tray(nativeImage.createEmpty());
  tray.setToolTip("ZTerm v3");
  const template = MAC_TRAY_ENTRIES.map((entry) => ({
    label: entry.id,
    click: () => dispatchIntent(getWindow, entry.intent, "mac-tray"),
  }));
  tray.setContextMenu(Menu.buildFromTemplate(template));
  return tray;
}

function createMainWindow() {
  const win = new BrowserWindow({
    width: MAC_WINDOW_PROFILE.defaultWidthPx,
    height: MAC_WINDOW_PROFILE.defaultHeightPx,
    minWidth: MAC_WINDOW_PROFILE.minWidthPx,
    backgroundColor: MAC_WINDOW_PROFILE.backgroundColor,
    titleBarStyle: MAC_WINDOW_PROFILE.titleBarStyle,
    hasShadow: MAC_WINDOW_PROFILE.hasShadow,
    vibrancy: MAC_WINDOW_PROFILE.vibrancy ?? undefined,
    show: false,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, targetUrl) => {
    if (!targetUrl.startsWith("file://")) {
      event.preventDefault();
    }
  });
  win.once("ready-to-show", () => {
    win.show();
  });
  win.loadFile(SHARED_UI_INDEX);
  return win;
}

let mainWindow = null;
let trayRef = null;
const getWindow = () => mainWindow;

app.whenReady().then(() => {
  Menu.setApplicationMenu(buildMacMenu(getWindow));
  mainWindow = createMainWindow();
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
  trayRef = buildMacTray(getWindow);
});

app.on("activate", () => {
  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = createMainWindow();
    mainWindow.on("closed", () => {
      mainWindow = null;
    });
  }
});

app.on("before-quit", () => {
  if (trayRef) {
    trayRef.destroy();
    trayRef = null;
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
