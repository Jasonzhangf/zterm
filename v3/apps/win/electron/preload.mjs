/**
 * Sandboxed Windows Electron preload bridge for zterm v3.
 *
 * Exposes only allowlisted WezTerm/Win32 bridge invocations and live window
 * bounds queries without leaking Node APIs or raw `ipcRenderer`.
 */

import { contextBridge, ipcRenderer } from "electron";

const BRIDGE_CHANNEL = "zterm:win-bridge";
const LIVE_BOUNDS_CHANNEL = "zterm:win-live-bounds";

contextBridge.exposeInMainWorld(
  "ztermWinHost",
  Object.freeze({
    platform: "win",
    shellKind: "electron",
    getLiveWindowBounds() {
      return ipcRenderer.invoke(LIVE_BOUNDS_CHANNEL);
    },
    invokeBridge(payload) {
      return ipcRenderer.invoke(BRIDGE_CHANNEL, payload);
    },
  }),
);
