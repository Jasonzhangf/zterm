/**
 * Sandboxed macOS Electron preload bridge for zterm v3.
 *
 * Exposes only typed intent subscriptions without leaking Node APIs,
 * raw `ipcRenderer`, or DOM `CustomEvent` bypasses.
 */

import { contextBridge, ipcRenderer } from "electron";

const INTENT_CHANNEL = "zterm:mac-intent";

contextBridge.exposeInMainWorld(
  "ztermMacHost",
  Object.freeze({
    platform: "mac",
    shellKind: "electron",
    onIntent(listener) {
      if (typeof listener !== "function") {
        throw new TypeError("onIntent listener must be a function");
      }
      const handler = (_event, payload) => {
        listener(Object.freeze({ ...payload }));
      };
      ipcRenderer.on(INTENT_CHANNEL, handler);
      return () => {
        ipcRenderer.removeListener(INTENT_CHANNEL, handler);
      };
    },
  }),
);
