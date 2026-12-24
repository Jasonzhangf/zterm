// @policy-table
import { useCallback, useEffect, useRef, useState } from 'react';
import type { MacRemoteWindowTransportPort } from './MacRemoteWindowClient';
import type { ClipboardHistoryItem } from './MacFloatingQuickBar';
import {
  dispatchClipboardGetOp,
  dispatchClipboardSetImageOp,
  dispatchClipboardSetTextOp,
} from './remote-operations';
import {
  buildClipboardImageSignature,
  buildClipboardTextSignature,
  isUrlLikeText,
  readClipboardSyncEnabled,
  writeClipboardSyncEnabled,
} from './mac-remote-window-stage-helpers';

interface MacNativeClipboard {
  readText?: () => Promise<string>;
  writeText?: (text: string) => Promise<void>;
  readImagePngBase64?: () => Promise<string | null>;
  writeImagePngBase64?: (base64: string) => Promise<void>;
}

function getMacNativeClipboard(): MacNativeClipboard | undefined {
  return (window as unknown as { ztermMac?: { clipboard?: MacNativeClipboard } }).ztermMac?.clipboard;
}

export interface UseMacRemoteClipboardSyncOptions {
  open: boolean;
  streaming: boolean;
  transport: MacRemoteWindowTransportPort | null;
  hasClient: () => boolean;
  onClipboardSignatureUpdated?: (sig: string, source: 'local' | 'remote') => void;
}

export function useMacRemoteClipboardSync({
  open,
  streaming,
  transport,
  hasClient,
  onClipboardSignatureUpdated,
}: UseMacRemoteClipboardSyncOptions) {
  const lastSyncedClipboardSigRef = useRef<string>('');
  const suppressRemotePullUntilRef = useRef<number>(0);
  const syncInFlightRef = useRef<boolean>(false);
  const lastSyncAttemptAtRef = useRef<number>(0);
  const feedbackTimerRef = useRef<number | null>(null);
  const hasClientRef = useRef(hasClient);
  hasClientRef.current = hasClient;
  const onClipboardSignatureUpdatedRef = useRef(onClipboardSignatureUpdated);
  onClipboardSignatureUpdatedRef.current = onClipboardSignatureUpdated;
  const [autoSyncClipboard, setAutoSyncClipboard] = useState<boolean>(() => readClipboardSyncEnabled());
  const [clipboardFeedback, setClipboardFeedback] = useState('');
  const [clipboardHistory, setClipboardHistory] = useState<ClipboardHistoryItem[]>([]);

  const showFeedback = useCallback((message: string) => {
    setClipboardFeedback(message);
    ((feedbackTimerRef.current !== null) ? (() => {
      window.clearTimeout(feedbackTimerRef.current);
    })() : undefined);
    feedbackTimerRef.current = window.setTimeout(() => {
      feedbackTimerRef.current = null;
      setClipboardFeedback('');
    }, 2000);
  }, []);

  useEffect(() => () => {
    ((feedbackTimerRef.current !== null) ? (() => {
      window.clearTimeout(feedbackTimerRef.current);
      feedbackTimerRef.current = null;
    })() : undefined);
  }, []);

  const recordClipboardHistory = useCallback((item: Omit<ClipboardHistoryItem, 'id' | 'createdAt'>) => {
    setClipboardHistory((prev) => {
return (prev[0]?.signature === item.signature) ? (() => {
        return prev;
      })() : (() => {
const filtered = prev.filter((x) => x.signature !== item.signature);
return [
        { ...item, id: `clip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, createdAt: Date.now() },
        ...filtered,
      ].slice(0, 20);
})();
});
  }, []);

  const syncLocalClipboardOnce = useCallback(async (force = false) => {
return (!hasClientRef.current() || !transport || !streaming || syncInFlightRef.current) ? (() => {
      return;
    })() : (async () => {
const now = Date.now();
return (!force && now - lastSyncAttemptAtRef.current < 1200) ? (() => {
      return;
    })() : (async () => {
lastSyncAttemptAtRef.current = now;
syncInFlightRef.current = true;
try {
      const macClip = getMacNativeClipboard();

      for (let __policyOnce1 = (macClip?.readImagePngBase64) ? 1 : 0; __policyOnce1-- > 0;) {
        const pngBase64 = await macClip!.readImagePngBase64!();
        for (let __policyOnce1 = (pngBase64 && pngBase64.length > 0) ? 1 : 0; __policyOnce1-- > 0;) {
          const livePngBase64 = pngBase64!;
          const sig = buildClipboardImageSignature(livePngBase64);
          for (let __policyOnce3 = (!force && lastSyncedClipboardSigRef.current === sig) ? 1 : 0; __policyOnce3-- > 0;) { return; }
          lastSyncedClipboardSigRef.current = sig;
          onClipboardSignatureUpdatedRef.current?.(sig, 'local');
          suppressRemotePullUntilRef.current = Date.now() + 4000;
          dispatchClipboardSetImageOp(transport, livePngBase64);
          recordClipboardHistory({ signature: sig, kind: 'image', source: 'local', imagePngBase64: livePngBase64 });
          showFeedback('已同步图片到远端剪贴板');
          return;
        }
      }
      const text = macClip?.readText
        ? await macClip.readText()
        : (await navigator.clipboard?.readText?.()) || '';
      for (let __policyOnce2 = (text) ? 1 : 0; __policyOnce2-- > 0;) {
        const sig = buildClipboardTextSignature(text);
        for (let __policyOnce4 = (!force && lastSyncedClipboardSigRef.current === sig) ? 1 : 0; __policyOnce4-- > 0;) { return; }
        lastSyncedClipboardSigRef.current = sig;
        onClipboardSignatureUpdatedRef.current?.(sig, 'local');
        suppressRemotePullUntilRef.current = Date.now() + 4000;
        dispatchClipboardSetTextOp(transport, text);
        recordClipboardHistory({
          signature: sig,
          kind: isUrlLikeText(text) ? 'link' : 'text',
          source: 'local',
          text,
        });
        showFeedback(`已同步剪贴板 (${text.length} 字)`);
      }
    } catch {
      // ignore transient clipboard read errors
    } finally {
      syncInFlightRef.current = false;
    }
})();
})();
}, [recordClipboardHistory, showFeedback, streaming, transport]);

  const pullRemoteClipboardOnce = useCallback(() => {
return (!transport || !streaming) ? (() => { return; })() : (Date.now() < suppressRemotePullUntilRef.current) ? (() => { return; })() : (() => {
dispatchClipboardGetOp(
      transport,
      `mac-clip-get-${Date.now()}`,
      lastSyncedClipboardSigRef.current || undefined,
    );
})();
}, [streaming, transport]);

  useEffect(() => {
return (!open || !transport || !autoSyncClipboard) ? (() => { return; })() : (() => {
const unsub = transport.onServerMessage?.((msg) => {
const typed = msg as {
        type: string;
        payload?: { signature?: string; text?: string; imagePngBase64?: string; unchanged?: boolean };
      };
return (typed.type !== 'remote-clipboard-data' || !typed.payload || typed.payload.unchanged) ? (() => {
        return;
      })() : (Date.now() < suppressRemotePullUntilRef.current) ? (() => {
        return;
      })() : (() => {
const { signature, text, imagePngBase64 } = typed.payload;
return (!signature || signature === lastSyncedClipboardSigRef.current) ? (() => {
        return;
      })() : (() => {
const macClip = getMacNativeClipboard();
return (imagePngBase64) ? (() => {
        lastSyncedClipboardSigRef.current = signature;
        onClipboardSignatureUpdatedRef.current?.(signature, 'remote');
        ((macClip?.writeImagePngBase64) ? (() => {
          void macClip.writeImagePngBase64(imagePngBase64);
        })() : undefined);
        recordClipboardHistory({ signature, kind: 'image', source: 'remote', imagePngBase64 });
        showFeedback('已从远端同步图片剪贴板');
        return;
      })() : (!text) ? (() => { return; })() : (() => {
lastSyncedClipboardSigRef.current = signature;
onClipboardSignatureUpdatedRef.current?.(signature, 'remote');
((macClip?.writeText) ? (() => {
        void macClip.writeText(text);
      })() : (() => {
        void navigator.clipboard?.writeText?.(text).catch(() => {});
      })());
recordClipboardHistory({
        signature,
        kind: isUrlLikeText(text) ? 'link' : 'text',
        source: 'remote',
        text,
      });
showFeedback(`已从远端同步剪贴板 (${text.length} 字)`);
})();
})();
})();
});
return () => { unsub?.(); };
})();
}, [autoSyncClipboard, open, recordClipboardHistory, showFeedback, transport]);

  useEffect(() => {
return (!open || !autoSyncClipboard || !streaming) ? (() => {
      return;
    })() : (() => {
const onFocus = () => {
      void syncLocalClipboardOnce(false);
    };
window.addEventListener('focus', onFocus);
void syncLocalClipboardOnce(false);
const timer = window.setInterval(() => {
      ((document.hasFocus()) ? (() => {
        void syncLocalClipboardOnce(false);
        pullRemoteClipboardOnce();
      })() : undefined);
    }, 2500);
return () => {
      window.removeEventListener('focus', onFocus);
      window.clearInterval(timer);
    };
})();
}, [autoSyncClipboard, open, pullRemoteClipboardOnce, streaming, syncLocalClipboardOnce]);

  const toggleClipboardSync = useCallback(() => {
    setAutoSyncClipboard((prev) => {
      const next = !prev;
      writeClipboardSyncEnabled(next);
      return next;
    });
  }, []);

  return {
    autoSyncClipboard,
    toggleClipboardSync,
    clipboardFeedback,
    setClipboardFeedback,
    clipboardHistory,
    setClipboardHistory,
    lastSyncedClipboardSigRef,
    suppressRemotePullUntilRef,
    recordClipboardHistory,
    syncLocalClipboardOnce,
    pullRemoteClipboardOnce,
  };
}
