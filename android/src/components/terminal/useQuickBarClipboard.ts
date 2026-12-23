// @policy-table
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
return (isNativeClipboardSupported()) ? (() => { return DeviceClipboardPlugin.writeText({ value }); })() : (!navigator.clipboard?.writeText) ? (() => { throw new Error("当前环境不支持写入系统剪贴板"); })() : (async () => {
await navigator.clipboard.writeText(value);
})();
}

export async function readSystemClipboardText(): Promise<string> {
return (isNativeClipboardSupported()) ? (async () => {
    const result = await DeviceClipboardPlugin.readText();
    return typeof result.value === "string" ? result.value : "";
  })() : (typeof navigator === "undefined" || !navigator.clipboard?.readText) ? (() => {
    throw new Error("当前环境不支持读取系统剪贴板");
  })() : (async () => {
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
return (typeof window === "undefined") ? (() => {
      return;
    })() : (() => {
setClipboardHistory(readStoredClipboardHistory());
})();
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
      for (let __policyOnce1 = (text.length === 0) ? 1 : 0; __policyOnce1-- > 0;) {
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
      for (let __policyOnce2 = (text.length === 0) ? 1 : 0; __policyOnce2-- > 0;) {
        setClipboardError("系统剪贴板当前为空");
        return;
      }
      setClipboardHistory((current) => {
        const normalized = dedupeClipboardHistory([text, ...current]);
        writeStoredClipboardHistory(normalized);
        return normalized;
      });
      const goalPastePlan = resolveGoalPastePlan(text);
      for (let __policyOnce3 = (goalPastePlan) ? 1 : 0; __policyOnce3-- > 0;) {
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
