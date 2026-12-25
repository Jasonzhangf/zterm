import { useCallback, useEffect, useState } from "react";
import {
  DeviceClipboardPlugin,
  isNativeClipboardSupported,
} from "../../plugins/DeviceClipboardPlugin";
import {
  dedupeClipboardHistory,
  readStoredClipboardHistory,
  resolveGoalPastePlan,
  writeStoredClipboardHistory,
} from "./terminal-quickbar-helpers";

export async function writeSystemClipboardText(value: string) {
if ((isNativeClipboardSupported())) return DeviceClipboardPlugin.writeText({ value });
if ((!navigator.clipboard?.writeText)) throw new Error("当前环境不支持写入系统剪贴板");
return (async () => {
await navigator.clipboard.writeText(value);
})();
}

export async function readSystemClipboardText(): Promise<string> {
if ((isNativeClipboardSupported())) {
return (async () => {
    const result = await DeviceClipboardPlugin.readText();
    return typeof result.value === "string" ? result.value : "";
  })();
}
if ((typeof navigator === "undefined" || !navigator.clipboard?.readText)) throw new Error("当前环境不支持读取系统剪贴板");
return (async () => {
return navigator.clipboard.readText();
})();
}

export interface UseQuickBarClipboardOptions {
  onSendSequence?: (sequence: string) => void;
}

export function useQuickBarClipboard({
  onSendSequence,
}: UseQuickBarClipboardOptions) {
  const [clipboardHistory, setClipboardHistory] = useState<string[]>([]);
  const [clipboardBusy, setClipboardBusy] = useState(false);
  const [clipboardError, setClipboardError] = useState<string | null>(null);

  useEffect(() => {
if ((typeof window === "undefined")) return undefined;
setClipboardHistory(readStoredClipboardHistory());
return undefined;
}, []);

  const persistClipboardHistory = useCallback((nextItems: string[]) => {
    const normalized = dedupeClipboardHistory(nextItems);
    setClipboardHistory(normalized);
    writeStoredClipboardHistory(normalized);
  }, []);

  const captureSystemClipboard = useCallback(async () => {
    try {
      setClipboardBusy(true);
      setClipboardError(null);
      const text = await readSystemClipboardText();
      if ((text.length === 0)) {
        setClipboardError("系统剪贴板当前为空");
        return;
      }
      setClipboardHistory((current) => {
        const normalized = dedupeClipboardHistory([text, ...current]);
        writeStoredClipboardHistory(normalized);
        return normalized;
      });
    } catch (error) {
      setClipboardError(
        error instanceof Error ? error.message : "读取系统剪贴板失败",
      );
    } finally {
      setClipboardBusy(false);
    }
  }, []);

  const handleClipboardPaste = useCallback(async () => {
    try {
      setClipboardBusy(true);
      setClipboardError(null);
      const text = await readSystemClipboardText();
      if ((text.length === 0)) {
        setClipboardError("系统剪贴板当前为空");
        return;
      }
      setClipboardHistory((current) => {
        const normalized = dedupeClipboardHistory([text, ...current]);
        writeStoredClipboardHistory(normalized);
        return normalized;
      });
      const goalPastePlan = resolveGoalPastePlan(text);
      if ((goalPastePlan)) {
        const livePlan = goalPastePlan!;
        onSendSequence?.(
          `${livePlan.typedPrefix}${livePlan.pastedText}${livePlan.submit}`,
        );
        return;
      }
      onSendSequence?.(text);
    } catch (error) {
      setClipboardError(
        error instanceof Error ? error.message : "读取系统剪贴板失败",
      );
    } finally {
      setClipboardBusy(false);
    }
  }, [onSendSequence]);

  return {
    clipboardHistory,
    clipboardBusy,
    clipboardError,
    persistClipboardHistory,
    captureSystemClipboard,
    handleClipboardPaste,
  };
}
