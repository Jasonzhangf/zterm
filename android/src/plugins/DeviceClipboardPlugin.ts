import { Capacitor, registerPlugin } from "@capacitor/core";

export interface DeviceClipboardPlugin {
  readText(): Promise<{ value: string }>;
  writeText(options: { value: string }): Promise<void>;
}

const DeviceClipboardNative =
  registerPlugin<DeviceClipboardPlugin>("DeviceClipboard");

interface HarmonyClipboard {
  readText(): Promise<string>;
  writeText(value: string): Promise<void>;
}

function harmonyClipboard() {
  return (globalThis as typeof globalThis & { ZTermHarmonyClipboard?: HarmonyClipboard }).ZTermHarmonyClipboard;
}

export function isNativeClipboardSupported() {
  return Boolean(harmonyClipboard()) || Capacitor.getPlatform() === "android";
}

export const DeviceClipboardPlugin: DeviceClipboardPlugin = {
  async readText() {
    const bridge = harmonyClipboard();
    if (!bridge) return DeviceClipboardNative.readText();
    const value = await bridge.readText();
    if (typeof value !== "string") throw new Error("读取鸿蒙剪贴板失败");
    return { value };
  },
  async writeText(options) {
    const bridge = harmonyClipboard();
    if (!bridge) return DeviceClipboardNative.writeText(options);
    await bridge.writeText(options.value);
  },
};
