// @policy-pep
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
if ((!bridge)) return DeviceClipboardNative.readText();
return (async () => {
const value = await bridge.readText();
if ((typeof value !== "string")) throw new Error("读取鸿蒙剪贴板失败");
return (async () => {
return { value };
})();
})();
},
  async writeText(options) {
    const bridge = harmonyClipboard();
        if ((!bridge)) {
      await DeviceClipboardNative.writeText(options);
    } else {
      await bridge!.writeText(options.value);
    }
    localClipboardWriteRecorder?.(options.value);
  },
};
