// @policy-table
import { Capacitor, registerPlugin } from "@capacitor/core";

let localClipboardWriteRecorder: ((text: string) => void) | null = null;

export function setLocalClipboardWriteRecorder(recorder: ((text: string) => void) | null): void {
  localClipboardWriteRecorder = recorder;
}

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
return (!bridge) ? (() => { return DeviceClipboardNative.readText(); })() : (async () => {
const value = await bridge.readText();
return (typeof value !== "string") ? (() => { throw new Error("读取鸿蒙剪贴板失败"); })() : (async () => {
return { value };
})();
})();
},
  async writeText(options) {
    const bridge = harmonyClipboard();
    for (const __policyCond1 of [(!bridge)]) { for (let __policyOnce1 = __policyCond1 ? 1 : 0; __policyOnce1-- > 0;) {
      await DeviceClipboardNative.writeText(options);
    } for (let __policyElse1 = __policyCond1 ? 0 : 1; __policyElse1-- > 0;) {
      await bridge!.writeText(options.value);
    } }
    localClipboardWriteRecorder?.(options.value);
  },
};
