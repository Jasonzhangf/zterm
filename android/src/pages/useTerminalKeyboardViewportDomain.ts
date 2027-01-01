import { nativeImeInsetsChangeSignalChannel, nativeSafeAreaChangeSignalChannel } from '@zterm/shared';
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { Keyboard } from '@capacitor/keyboard';
import { Capacitor } from '@capacitor/core';
import {
  resolveTerminalCtrlChord,
  resolveTerminalKeyboardInput,
} from '@zterm/shared/terminal/renderer';
import type { SessionRenderBufferStore } from '../lib/session-render-buffer-store';
import type { RemoteWindowInputContext } from '../lib/plugin-remote-window/remote-window-contract';
import type { RemoteWindowInputEventPayload } from '../lib/types';
import { ImeAnchor } from '../plugins/ImeAnchorPlugin';
import { DebugInput, isDebugInputSupported } from '../plugins/DebugInputPlugin';
import { runtimeDebug } from '../lib/runtime-debug';
import { normalizeTerminalCommittedText } from '../lib/terminal-input-normalization';
import {
  buildRemoteWindowBackspaceInputEvents,
  buildRemoteWindowKeyboardInputEvents,
  buildRemoteWindowTextInputEvents,
} from '../lib/remote-window-input-mapping';
import { createDirectImeStabilizerRuntime } from '../components/terminal/remote-window-direct-ime-runtime';
import {
  resolveCurrentLayoutViewportHeight,
  resolveLayoutViewportHeight,
  resolveTerminalHeaderTopInsetPx,
  resolveWindowKeyboardViewportProjection,
  resolveWindowWidth,
} from './terminal-keyboard-lift';
import {
  decideTerminalImeKeyRoute,
  TERMINAL_IME_KEY_ROUTE_TABLE,
  decideTerminalImeSessionEmit,
  TERMINAL_IME_SESSION_EMIT_TABLE,
  decideTerminalKeyboardToggle,
  TERMINAL_KEYBOARD_TOGGLE_TABLE,
  decideRemoteWindowKeyboardRequest,
} from './terminal-keyboard-viewport-policy';
import type { RemoteWindowInputDebugSource } from './terminal-page-debug-helpers';

type VirtualKeyboardApi = {
  overlaysContent: boolean;
  boundingRect: DOMRectReadOnly;
  addEventListener: (type: 'geometrychange', listener: EventListenerOrEventListenerObject) => void;
  removeEventListener: (type: 'geometrychange', listener: EventListenerOrEventListenerObject) => void;
};

function logAsyncCleanupFailure(scope: string, error: unknown) {
  console.warn(`[TerminalPage] ${scope} failed:`, error);
}

function querySessionInput(sessionId: string | null | undefined) {
return (!sessionId || typeof document === 'undefined') ? (null) : (document.querySelector(
    `textarea[data-wterm-input="true"][data-terminal-input-session-id="${sessionId}"]`,
  ) as HTMLTextAreaElement | null);
}

export interface TerminalKeyboardViewportBridge {
  terminalActionSessionId: string | null;
  activeSessionId: string | null;
  splitVisible: boolean;
  activePaneId: string | null;
  remoteWindowInputContext: RemoteWindowInputContext | null;
  sessionBufferStore?: SessionRenderBufferStore | null;
  onTerminalInput?: (sessionId: string, data: string) => void;
  emitRemoteWindowInputEvents: (
    events: Array<RemoteWindowInputEventPayload['event']>,
    source: Exclude<RemoteWindowInputDebugSource, 'overlay'>,
  ) => boolean;
}

export interface UseTerminalKeyboardViewportDomainOptions {
  isAndroid: boolean;
  bridgeRef: MutableRefObject<TerminalKeyboardViewportBridge>;
}

export function useTerminalKeyboardViewportDomain({
  isAndroid,
  bridgeRef,
}: UseTerminalKeyboardViewportDomainOptions) {
  const [focusNonce, setFocusNonce] = useState(0);
  const [inputIntentFollowResetEpoch, setInputIntentFollowResetEpoch] = useState(0);
  const [terminalKeyboardRequested, setTerminalKeyboardRequested] = useState(false);
  const terminalKeyboardRequestedRef = useRef(false);
  const [androidImeVisible, setAndroidImeVisible] = useState(false);
  const [keyboardInset, setKeyboardInset] = useState(0);
  const [quickBarEditorFocused, setQuickBarEditorFocused] = useState(false);
  const [viewportWidth, setViewportWidth] = useState(() => resolveWindowWidth());
  const [currentLayoutViewportHeight, setCurrentLayoutViewportHeight] = useState(
    () => resolveCurrentLayoutViewportHeight(),
  );
  const [headerTopInsetPx, setHeaderTopInsetPx] = useState(() =>
    resolveTerminalHeaderTopInsetPx(isAndroid),
  );

  const viewportMetricsFrameRef = useRef<number | null>(null);
  const quickBarEditorFocusedRef = useRef(quickBarEditorFocused);
  const androidImeVisibleRef = useRef(false);
  const pendingAndroidImeFocusTimerRef = useRef<number | null>(null);
  const androidImeFocusRouteKeyRef = useRef<string | null>(null);
  const terminalFocusRetryTimeoutsRef = useRef<number[]>([]);
  const stableLayoutViewportHeightRef = useRef(resolveLayoutViewportHeight());
  const keyboardInsetRef = useRef(keyboardInset);
  keyboardInsetRef.current = keyboardInset;

  useEffect(() => {
    quickBarEditorFocusedRef.current = quickBarEditorFocused;
  }, [quickBarEditorFocused]);

  const captureStableLayoutViewportHeight = useCallback(() => {
const layoutHeight = resolveLayoutViewportHeight();
if ((layoutHeight > 0)) {
  stableLayoutViewportHeightRef.current = keyboardInsetRef.current === 0
    ? layoutHeight
    : Math.max(stableLayoutViewportHeightRef.current, layoutHeight);
}
return undefined;
}, []);

  const rawShellHeight = resolveLayoutViewportHeight();
  const keyboardViewportProjection = resolveWindowKeyboardViewportProjection({
    reportedKeyboardInsetPx: keyboardInset,
    stableLayoutViewportHeightOverride: stableLayoutViewportHeightRef.current,
    rawShellHeight,
    isAndroid,
    terminalKeyboardRequested,
  });
  const keyboardViewportAlreadyResized = keyboardViewportProjection.viewportAlreadyResized;
  const shellHeight = keyboardViewportProjection.shellHeight;
  const keyboardOcclusionPx = keyboardViewportProjection.keyboardOcclusionPx;
  const keyboardLiftPx = keyboardViewportProjection.keyboardLiftPx;

  useEffect(() => {
    if (keyboardViewportProjection.syncStableHeight && keyboardInset === 0 && rawShellHeight > 0) {
      stableLayoutViewportHeightRef.current = rawShellHeight;
    }
  }, [keyboardInset, keyboardViewportProjection.syncStableHeight, rawShellHeight]);

  const updateTerminalKeyboardRequested = useCallback((next: boolean) => {
    terminalKeyboardRequestedRef.current = next;
    setTerminalKeyboardRequested((current) => (current === next ? current : next));
  }, []);

  const updateAndroidImeVisible = useCallback((next: boolean) => {
    androidImeVisibleRef.current = next;
    setAndroidImeVisible((current) => (current === next ? current : next));
  }, []);

  const updateKeyboardInset = useCallback((next: number) => {
    const safeNext = Math.max(0, Math.round(next || 0));
    setKeyboardInset((current) => (current === safeNext ? current : safeNext));
  }, []);

  const updateViewportMetrics = useCallback(() => {
    const nextWidth = resolveWindowWidth();
    const nextCurrentLayoutViewportHeight = resolveCurrentLayoutViewportHeight();
    const nextTopInset = resolveTerminalHeaderTopInsetPx(isAndroid);
    setViewportWidth((current) => (current === nextWidth ? current : nextWidth));
    setCurrentLayoutViewportHeight((current) =>
      current === nextCurrentLayoutViewportHeight
        ? current
        : nextCurrentLayoutViewportHeight,
    );
    setHeaderTopInsetPx((current) =>
      current === nextTopInset ? current : nextTopInset,
    );
  }, [isAndroid]);

  const scheduleViewportMetricsSync = useCallback(() => {
if ((typeof window === 'undefined')) return undefined;
if ((viewportMetricsFrameRef.current !== null)) return undefined;
viewportMetricsFrameRef.current = window.requestAnimationFrame(() => {
      viewportMetricsFrameRef.current = null;
      updateViewportMetrics();
    });
return undefined;
}, [updateViewportMetrics]);

  useEffect(() => {
if ((typeof window === 'undefined')) return undefined;
const visualViewport = window.visualViewport;
const handleOrientationChange = () => {
      scheduleViewportMetricsSync();
      window.requestAnimationFrame(scheduleViewportMetricsSync);
    };
updateViewportMetrics();
window.addEventListener('resize', scheduleViewportMetricsSync);
const unsubscribeSafeArea = nativeSafeAreaChangeSignalChannel.subscribe(scheduleViewportMetricsSync);
window.addEventListener('orientationchange', handleOrientationChange);
visualViewport?.addEventListener('resize', scheduleViewportMetricsSync);
if ((!isAndroid)) visualViewport?.addEventListener('scroll', scheduleViewportMetricsSync);
return () => {
      window.removeEventListener('resize', scheduleViewportMetricsSync);
      unsubscribeSafeArea();
      window.removeEventListener('orientationchange', handleOrientationChange);
      visualViewport?.removeEventListener('resize', scheduleViewportMetricsSync);
            if ((!isAndroid)) visualViewport?.removeEventListener('scroll', scheduleViewportMetricsSync);
            if ((viewportMetricsFrameRef.current !== null)) {
        window.cancelAnimationFrame(viewportMetricsFrameRef.current);
        viewportMetricsFrameRef.current = null;
      }
    };
}, [isAndroid, scheduleViewportMetricsSync, updateViewportMetrics]);

  const focusTerminalInput = useCallback(() => {
setFocusNonce((value) => value + 1);
const input = querySessionInput(bridgeRef.current.terminalActionSessionId);
if ((!input)) return undefined;
input.focus({ preventScroll: true });
const end = input.value.length;
input.setSelectionRange(end, end);
return undefined;
}, [bridgeRef]);

  const alignActiveTerminalToFollowForInput = useCallback(() => {
if ((!bridgeRef.current.terminalActionSessionId)) return undefined;
setInputIntentFollowResetEpoch((value) => value + 1);
return undefined;
}, [bridgeRef]);

  const alignActiveTerminalToFollowForInputRef = useRef(
    alignActiveTerminalToFollowForInput,
  );
  useEffect(() => {
    alignActiveTerminalToFollowForInputRef.current =
      alignActiveTerminalToFollowForInput;
  }, [alignActiveTerminalToFollowForInput]);

  const clearPendingAndroidImeFocus = useCallback(() => {
if ((pendingAndroidImeFocusTimerRef.current === null)) return undefined;
window.clearTimeout(pendingAndroidImeFocusTimerRef.current);
pendingAndroidImeFocusTimerRef.current = null;
return undefined;
}, []);

  const clearTerminalFocusRetries = useCallback(() => {
if ((terminalFocusRetryTimeoutsRef.current.length === 0)) return undefined;
terminalFocusRetryTimeoutsRef.current.forEach((timerId) => {
      window.clearTimeout(timerId);
    });
terminalFocusRetryTimeoutsRef.current = [];
return undefined;
}, []);

  const scheduleTerminalFocusRetries = useCallback(
    (options?: { delaysMs?: number[]; includeKeyboardShow?: boolean }) => {
      const delaysMs = options?.delaysMs || [0, 32, 120];
      const includeKeyboardShow = Boolean(options?.includeKeyboardShow);
      clearTerminalFocusRetries();
      terminalFocusRetryTimeoutsRef.current = delaysMs.map((delayMs) =>
        window.setTimeout(() => {
          focusTerminalInput();
                    if ((includeKeyboardShow)) void Keyboard.show().catch((error) => {
              logAsyncCleanupFailure(`Keyboard.show retry(${delayMs}ms)`, error);
            });
        }, delayMs),
      );
    },
    [clearTerminalFocusRetries, focusTerminalInput],
  );

  const setAndroidEditorActive = useCallback(
    (active: boolean) => {
if ((!isAndroid)) return undefined;
void ImeAnchor.setEditorActive({ active }).catch((error) => {
        console.warn(
          `[TerminalPage] ImeAnchor.setEditorActive(${active ? 'true' : 'false'}) failed:`,
          error,
        );
      });
return undefined;
},
    [isAndroid],
  );

  const requestAndroidImeFocus = useCallback(
    (options?: { force?: boolean; delayMs?: number }) => {
if ((!isAndroid || quickBarEditorFocusedRef.current)) return undefined;
captureStableLayoutViewportHeight();
const routeKey = bridgeRef.current.terminalActionSessionId || '__no-session__';
if ((!options?.force && androidImeFocusRouteKeyRef.current === routeKey)) return undefined;
androidImeFocusRouteKeyRef.current = routeKey;
clearPendingAndroidImeFocus();
const delayMs = Math.max(0, Math.round(options?.delayMs || 0));
pendingAndroidImeFocusTimerRef.current = window.setTimeout(() => {
pendingAndroidImeFocusTimerRef.current = null;
if ((quickBarEditorFocusedRef.current)) return undefined;
if ((typeof document !== 'undefined')) {
  const activeElement = document.activeElement;
    if ((activeElement instanceof HTMLElement)) activeElement.blur();
}
void ImeAnchor.show().catch((error) => {
          console.warn('[TerminalPage] ImeAnchor.show() failed:', error);
        });
return undefined;
}, delayMs);
return undefined;
},
    [bridgeRef, captureStableLayoutViewportHeight, clearPendingAndroidImeFocus, isAndroid],
  );

  const keepTerminalInputFocused = useCallback(() => {
if ((quickBarEditorFocused)) {
clearTerminalFocusRetries();
return;
}
if ((isAndroid)) return undefined;
scheduleTerminalFocusRetries();
return undefined;
}, [clearTerminalFocusRetries, isAndroid, quickBarEditorFocused, scheduleTerminalFocusRetries]);

  const keepTerminalInputFocusedRef = useRef(keepTerminalInputFocused);
  useEffect(() => {
    keepTerminalInputFocusedRef.current = keepTerminalInputFocused;
  }, [keepTerminalInputFocused]);

  const handleToggleKeyboard = useCallback(async () => {
let androidKeyboardVisible = androidImeVisibleRef.current;
if ((isAndroid)) try {
        const state = await ImeAnchor.getState();
        androidKeyboardVisible = Boolean(
          (state as { keyboardVisible?: unknown }).keyboardVisible,
        );
        updateAndroidImeVisible(androidKeyboardVisible);
        const stateKeyboardHeight = Number(
          (state as { keyboardHeight?: unknown }).keyboardHeight || 0,
        );
                if ((Number.isFinite(stateKeyboardHeight))) updateKeyboardInset(stateKeyboardHeight);
      } catch (error) {
        console.warn('[TerminalPage] ImeAnchor.getState() failed:', error);
      }
const togglePlan = decideTerminalKeyboardToggle(TERMINAL_KEYBOARD_TOGGLE_TABLE,
      {
        isAndroid,
        androidKeyboardVisible,
        terminalKeyboardRequested,
        keyboardInset,
        quickBarEditorFocused,
      },
    );
if ((togglePlan.blurQuickBarFirst && typeof document !== 'undefined')) {
  const activeElement = document.activeElement;
    if ((activeElement instanceof HTMLElement)) activeElement.blur();
  quickBarEditorFocusedRef.current = false;
  setQuickBarEditorFocused(false);
    if ((togglePlan.clearAndroidEditorActive)) setAndroidEditorActive(false);
}
updateTerminalKeyboardRequested(togglePlan.nextRequested);
return (togglePlan.action === 'hide-android-ime'
      || togglePlan.action === 'hide-native-keyboard') ? (async () => {
      clearPendingAndroidImeFocus();
      clearTerminalFocusRetries();
      androidImeFocusRouteKeyRef.current = null;
      for (const __policyCond11 of [(togglePlan.action === 'hide-android-ime')]) { if (__policyCond11) try {
          await ImeAnchor.hide();
          updateAndroidImeVisible(false);
        } catch (error) {
          console.warn('[TerminalPage] ImeAnchor.hide() failed:', error);
        } for (let __policyElse11 = __policyCond11 ? 0 : 1; __policyElse11-- > 0;) try {
          await Keyboard.hide();
        } catch (error) {
          console.warn('[TerminalPage] Keyboard.hide() failed:', error);
        } }
      const input = querySessionInput(bridgeRef.current.terminalActionSessionId);
      input?.blur();
      return;
    })() : (async () => {
alignActiveTerminalToFollowForInput();
if ((togglePlan.action === 'show-android-ime')) {
requestAndroidImeFocus({ force: true, delayMs: 48 });
return;
}
focusTerminalInput();
try {
      void Keyboard.show();
    } catch (error) {
      console.warn('[TerminalPage] Keyboard.show() failed:', error);
    }
scheduleTerminalFocusRetries({ delaysMs: [32, 120], includeKeyboardShow: true });
return undefined;
})();
}, [
    alignActiveTerminalToFollowForInput,
    bridgeRef,
    clearPendingAndroidImeFocus,
    clearTerminalFocusRetries,
    focusTerminalInput,
    isAndroid,
    keyboardInset,
    quickBarEditorFocused,
    requestAndroidImeFocus,
    scheduleTerminalFocusRetries,
    setAndroidEditorActive,
    terminalKeyboardRequested,
    updateAndroidImeVisible,
    updateKeyboardInset,
    updateTerminalKeyboardRequested,
  ]);

  const handleRemoteWindowRequestKeyboard = useCallback((owner?: 'composer') => {
const hasHarmonyRemoteIme = typeof window !== 'undefined'
      && typeof (window as Window & { ZTermHarmonyKeyboard?: { showRemoteIme?: unknown } }).ZTermHarmonyKeyboard?.showRemoteIme === 'function';
const action = decideRemoteWindowKeyboardRequest({
      isComposerOwner: owner === 'composer',
      isAndroid,
      hasHarmonyRemoteIme,
    });
if ((action === 'noop')) return undefined;
if ((quickBarEditorFocusedRef.current && typeof document !== 'undefined')) {
  const activeElement = document.activeElement;
    if ((activeElement instanceof HTMLElement)) activeElement.blur();
  quickBarEditorFocusedRef.current = false;
  setQuickBarEditorFocused(false);
    if ((isAndroid)) setAndroidEditorActive(false);
}
updateTerminalKeyboardRequested(true);
if ((action === 'android-ime-anchor')) {
requestAndroidImeFocus({ force: true, delayMs: 48 });
return;
}
if ((action === 'harmony-native-remote-ime')) {
// Never focus the hidden terminal textarea or schedule 32ms/120ms retries on HarmonyOS:
// ArkWeb would steal/detach IMF from KeyboardBridge.showRemoteIme() and swallow direct-IME input.
clearTerminalFocusRetries();
const input = querySessionInput(bridgeRef.current.terminalActionSessionId);
if ((input && typeof document !== 'undefined' && document.activeElement === input)) input.blur();
return;
}
focusTerminalInput();
try {
      void Keyboard.show();
    } catch (error) {
      console.warn('[TerminalPage] Keyboard.show() failed for remote window:', error);
    }
scheduleTerminalFocusRetries({ delaysMs: [32, 120], includeKeyboardShow: true });
return undefined;
}, [
    bridgeRef,
    clearTerminalFocusRetries,
    focusTerminalInput,
    isAndroid,
    requestAndroidImeFocus,
    scheduleTerminalFocusRetries,
    setAndroidEditorActive,
    updateTerminalKeyboardRequested,
  ]);

  const hideTerminalInputForRemoteWindow = useCallback(() => {
if ((quickBarEditorFocusedRef.current && typeof document !== 'undefined')) {
  const activeElement = document.activeElement;
    if ((activeElement instanceof HTMLElement)) activeElement.blur();
  quickBarEditorFocusedRef.current = false;
  setQuickBarEditorFocused(false);
    if ((isAndroid)) setAndroidEditorActive(false);
}
updateTerminalKeyboardRequested(false);
clearPendingAndroidImeFocus();
clearTerminalFocusRetries();
androidImeFocusRouteKeyRef.current = null;
const input = querySessionInput(bridgeRef.current.terminalActionSessionId);
input?.blur();
if ((isAndroid)) {
void ImeAnchor.hide()
  .then(() => {
    updateAndroidImeVisible(false);
    updateKeyboardInset(0);
  })
  .catch((error) => {
    console.warn(
      '[TerminalPage] ImeAnchor.hide() failed while opening remote window:',
      error,
    );
  });
return;
}
void Keyboard.hide()
      .then(() => updateKeyboardInset(0))
      .catch((error) => {
        console.warn(
          '[TerminalPage] Keyboard.hide() failed while opening remote window:',
          error,
        );
      });
return undefined;
}, [
    bridgeRef,
    clearPendingAndroidImeFocus,
    clearTerminalFocusRetries,
    isAndroid,
    setAndroidEditorActive,
    updateAndroidImeVisible,
    updateKeyboardInset,
    updateTerminalKeyboardRequested,
  ]);

  const handleQuickBarEditorDomFocusChange = useCallback(
    (active: boolean) => {
quickBarEditorFocusedRef.current = active;
setQuickBarEditorFocused(active);
setAndroidEditorActive(active);
if ((active)) {
  clearTerminalFocusRetries();
  androidImeFocusRouteKeyRef.current = null;
}
if ((active || !isAndroid)) return undefined;
return undefined;
},
    [clearTerminalFocusRetries, isAndroid, setAndroidEditorActive],
  );

  const resetKeyboardForSessionChange = useCallback(
    (sessionId: string | null) => {
updateTerminalKeyboardRequested(false);
setQuickBarEditorFocused(false);
if ((isAndroid)) return undefined;
clearPendingAndroidImeFocus();
clearTerminalFocusRetries();
const input = querySessionInput(sessionId);
input?.blur();
return undefined;
},
    [
      clearPendingAndroidImeFocus,
      clearTerminalFocusRetries,
      isAndroid,
      updateTerminalKeyboardRequested,
    ],
  );

  useEffect(() => {
if ((!isAndroid)) return undefined;
let disposed = false;
let inputListener: { remove: () => Promise<void> } | null = null;
let backspaceListener: { remove: () => Promise<void> } | null = null;
let keyListener: { remove: () => Promise<void> } | null = null;
let keyboardStateListener: { remove: () => Promise<void> } | null = null;
let debugInputListener: { remove: () => Promise<void> } | null = null;
let lastRemoteTargetKey = '';
const androidImeStabilizer = createDirectImeStabilizerRuntime({
  ownerId: 'android-ime-anchor',
  onCommit: ({ deleteCount, insertText, appendEnter }) => {
    const events: Array<RemoteWindowInputEventPayload['event']> = [];
    if (deleteCount > 0) {
      events.push(...buildRemoteWindowBackspaceInputEvents(deleteCount));
    }
    if (insertText.length > 0) {
      events.push(...buildRemoteWindowTextInputEvents(insertText));
    }
    if (appendEnter) {
      events.push(...buildRemoteWindowKeyboardInputEvents({ key: 'Enter', code: 'Enter' }));
    }
    if (events.length === 0) return;
    bridgeRef.current.emitRemoteWindowInputEvents(
      events,
      insertText.length > 0 || appendEnter ? 'ime-input' : 'ime-backspace',
    );
  },
});
const syncRemoteTargetKey = () => {
  const ctx = bridgeRef.current.remoteWindowInputContext;
  const nextKey = ctx ? `${ctx.streamId}:${ctx.targetId}` : '';
  if (nextKey !== lastRemoteTargetKey) {
    lastRemoteTargetKey = nextKey;
    androidImeStabilizer.resetAll(false);
  }
  return Boolean(ctx);
};
const emitToActiveSession = (
      data: string,
      source: 'ime-input' | 'ime-backspace' | 'ime-key' | 'debug-input',
      capture?: {
        sessionId?: string | null;
        splitVisible?: boolean;
        activePaneId?: string | null;
        quickBarEditorFocused?: boolean;
      },
    ) => {
const bridge = bridgeRef.current;
const sessionId =
        capture?.sessionId !== undefined ? capture.sessionId : bridge.activeSessionId;
const quickBarFocused =
        capture?.quickBarEditorFocused !== undefined
          ? capture.quickBarEditorFocused
          : quickBarEditorFocusedRef.current;
const splitVisibleAtEmit =
        capture?.splitVisible !== undefined ? capture.splitVisible : bridge.splitVisible;
const activePaneIdAtEmit =
        capture?.activePaneId !== undefined ? capture.activePaneId : bridge.activePaneId;
runtimeDebug(`terminal.${source}.received`, {
        sessionId,
        size: data.length,
        splitVisible: splitVisibleAtEmit,
        activePaneId: activePaneIdAtEmit,
        quickBarEditorFocused: quickBarFocused,
      });
const emitDecision = decideTerminalImeSessionEmit(TERMINAL_IME_SESSION_EMIT_TABLE,
        {
          hasActiveSession: Boolean(sessionId),
          payloadByteCount: data.length,
          quickBarEditorFocused: quickBarFocused,
        },
      );
if ((!emitDecision.shouldEmit || !sessionId)) {
runtimeDebug(`terminal.${source}.drop`, {
  why: emitDecision.dropReason ?? 'missing-active-session',
  ...(sessionId ? { sessionId } : {}),
  ...(emitDecision.dropReason !== 'empty-input' ? { size: data.length } : {}),
  splitVisible: splitVisibleAtEmit,
  activePaneId: activePaneIdAtEmit,
});
return;
}
runtimeDebug(`terminal.${source}.emit`, {
        sessionId,
        size: data.length,
        splitVisible: splitVisibleAtEmit,
        activePaneId: activePaneIdAtEmit,
      });
bridge.onTerminalInput?.(sessionId, data);
return undefined;
};
const attachListeners = async () => {
      try {
        inputListener = await ImeAnchor.addListener('input', (event) => {
const rawText = event.text || '';
if (syncRemoteTargetKey()) {
  if (!rawText) return undefined;
  androidImeStabilizer.ingestEdit({
    deleteCount: 0,
    insertText: rawText,
    hasTrailingEnter: /[\r\n]$/.test(rawText),
    source: 'android-ime',
  });
  return undefined;
}
const text = normalizeTerminalCommittedText(rawText);
if ((!text)) return undefined;
if ((text.length <= 16)) {
emitToActiveSession(text, 'ime-input');
return;
}
const bridge = bridgeRef.current;
const sessionIdAtEmit = bridge.activeSessionId;
const splitVisibleAtEmit = bridge.splitVisible;
const activePaneIdAtEmit = bridge.activePaneId;
const quickBarFocusedAtEmit = quickBarEditorFocusedRef.current;
queueMicrotask(() => {
if ((disposed)) return undefined;
emitToActiveSession(text, 'ime-input', {
              sessionId: sessionIdAtEmit,
              splitVisible: splitVisibleAtEmit,
              activePaneId: activePaneIdAtEmit,
              quickBarEditorFocused: quickBarFocusedAtEmit,
            });
return undefined;
});
return undefined;
});
        if ((disposed)) {
          void inputListener.remove().catch((error) => {
            logAsyncCleanupFailure('ImeAnchor input listener remove after dispose', error);
          });
          inputListener = null;
          return;
        }
        backspaceListener = await ImeAnchor.addListener('backspace', (event) => {
const count = Math.max(1, Math.round(event.count || 1));
if (syncRemoteTargetKey()) {
  androidImeStabilizer.ingestEdit({
    deleteCount: count,
    insertText: '',
    hasTrailingEnter: false,
    source: 'android-ime',
  });
  return undefined;
}
emitToActiveSession('\x7f'.repeat(count), 'ime-backspace');
return undefined;
});
        if ((disposed)) {
          void backspaceListener.remove().catch((error) => {
            logAsyncCleanupFailure('ImeAnchor backspace listener remove after dispose', error);
          });
          backspaceListener = null;
          return;
        }
        keyListener = await ImeAnchor.addListener('key', (event) => {
const bridge = bridgeRef.current;
const sessionId = bridge.activeSessionId;
const hasRemoteWindowContext = Boolean(bridge.remoteWindowInputContext);
const sessionEligible =
            !disposed && Boolean(sessionId) && !quickBarEditorFocusedRef.current;
let ctrlChord: string | null = null;
let keyboardInput: string | null = null;
if ((sessionEligible && !hasRemoteWindowContext && !event.metaKey)) {
  const keyboardEvent = new KeyboardEvent('keydown', {
    key: event.key || '',
    code: event.code || '',
    ctrlKey: Boolean(event.ctrlKey),
    altKey: Boolean(event.altKey),
    metaKey: Boolean(event.metaKey),
    shiftKey: Boolean(event.shiftKey),
    bubbles: true,
    cancelable: true,
  });
  ctrlChord = resolveTerminalCtrlChord(keyboardEvent);
    if ((!ctrlChord && sessionId)) {
    const cursorKeysApp = Boolean(
      bridge.sessionBufferStore?.getSnapshot(sessionId).buffer.cursorKeysApp,
    );
    keyboardInput = resolveTerminalKeyboardInput(
      keyboardEvent,
      cursorKeysApp,
    );
  }
}
const routeAction = decideTerminalImeKeyRoute(TERMINAL_IME_KEY_ROUTE_TABLE,
            {
              disposed,
              hasActiveSession: Boolean(sessionId),
              quickBarEditorFocused: quickBarEditorFocusedRef.current,
              hasRemoteWindowInputContext: hasRemoteWindowContext,
              metaKey: Boolean(event.metaKey),
              hasCtrlChord: Boolean(ctrlChord),
              hasTerminalKeySequence: Boolean(keyboardInput),
            },
          );
if ((routeAction === 'forward-remote-window-key')) {
syncRemoteTargetKey();
if (event.key === 'Enter' && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) {
  androidImeStabilizer.flushNow(false);
}
bridge.emitRemoteWindowInputEvents(
  buildRemoteWindowKeyboardInputEvents({
    key: event.key || '',
    code: event.code || '',
    ctrlKey: Boolean(event.ctrlKey),
    altKey: Boolean(event.altKey),
    metaKey: Boolean(event.metaKey),
    shiftKey: Boolean(event.shiftKey),
  }),
  'ime-key',
);
return;
}
if ((routeAction === 'emit-ctrl-chord' && ctrlChord)) {
emitToActiveSession(ctrlChord, 'ime-key');
return;
}
if ((routeAction === 'emit-terminal-key' && keyboardInput)) emitToActiveSession(keyboardInput, 'ime-key');
return undefined;
});
        if ((disposed)) {
          void keyListener.remove().catch((error) => {
            logAsyncCleanupFailure('ImeAnchor key listener remove after dispose', error);
          });
          keyListener = null;
          return;
        }
        keyboardStateListener = await ImeAnchor.addListener('keyboardState', (event) => {
          const visible = Boolean(event.visible);
          const height = Math.max(0, Math.round(event.height || 0));
                    if ((visible && isAndroid)) captureStableLayoutViewportHeight();
          updateKeyboardInset(height);
          updateAndroidImeVisible(visible);
                    if ((visible &&
            isAndroid &&
            terminalKeyboardRequestedRef.current &&
            !quickBarEditorFocusedRef.current)) alignActiveTerminalToFollowForInputRef.current();
                    if ((!quickBarEditorFocusedRef.current)) updateTerminalKeyboardRequested(visible);
                    if ((!visible)) androidImeStabilizer.flushNow(false);
                    if ((!visible && isAndroid)) window.setTimeout(() => {
              captureStableLayoutViewportHeight();
            }, 0);
        });
        if ((disposed)) {
          void keyboardStateListener.remove().catch((error) => {
            logAsyncCleanupFailure('ImeAnchor keyboardState listener remove after dispose', error);
          });
          keyboardStateListener = null;
          return;
        }
        if ((isDebugInputSupported())) {
          debugInputListener = await DebugInput.addListener('debug-input', (event) => {
const payload = `${event.text || ''}${event.newline || ''}`;
if ((bridgeRef.current.emitRemoteWindowInputEvents(
                buildRemoteWindowTextInputEvents(
                  normalizeTerminalCommittedText(payload),
                ),
                'debug-input',
              ))) return undefined;
emitToActiveSession(payload, 'debug-input');
return undefined;
});
                    if ((disposed)) {
            void debugInputListener.remove().catch((error) => {
              logAsyncCleanupFailure('DebugInput listener remove after dispose', error);
            });
            debugInputListener = null;
          }
        }
      } catch (error) {
        console.warn('[TerminalPage] Failed to attach ImeAnchor listeners:', error);
      }
    };
void attachListeners();
return () => {
      disposed = true;
      androidImeStabilizer.dispose();
            if ((inputListener)) void inputListener.remove().catch((error) => {
          logAsyncCleanupFailure('ImeAnchor input listener remove', error);
        });
            if ((backspaceListener)) void backspaceListener.remove().catch((error) => {
          logAsyncCleanupFailure('ImeAnchor backspace listener remove', error);
        });
            if ((keyListener)) void keyListener.remove().catch((error) => {
          logAsyncCleanupFailure('ImeAnchor key listener remove', error);
        });
            if ((keyboardStateListener)) void keyboardStateListener.remove().catch((error) => {
          logAsyncCleanupFailure('ImeAnchor keyboardState listener remove', error);
        });
            if ((debugInputListener)) void debugInputListener.remove().catch((error) => {
          logAsyncCleanupFailure('DebugInput listener remove', error);
        });
    };
}, [
    bridgeRef,
    captureStableLayoutViewportHeight,
    isAndroid,
    updateAndroidImeVisible,
    updateKeyboardInset,
    updateTerminalKeyboardRequested,
  ]);

  useEffect(() => {
if ((!isAndroid || !quickBarEditorFocused)) return undefined;
updateTerminalKeyboardRequested(false);
clearPendingAndroidImeFocus();
void ImeAnchor.blur().catch((error) => {
      console.warn('[TerminalPage] ImeAnchor.blur() failed:', error);
    });
return undefined;
}, [
    clearPendingAndroidImeFocus,
    isAndroid,
    quickBarEditorFocused,
    updateTerminalKeyboardRequested,
  ]);

  useEffect(
    () => () => {
      clearPendingAndroidImeFocus();
      clearTerminalFocusRetries();
    },
    [clearPendingAndroidImeFocus, clearTerminalFocusRetries],
  );

  useEffect(() => {
let disposed = false;
let hideTimer: number | null = null;
const cancelPendingHide = () => {
            if ((hideTimer !== null)) {
        window.clearTimeout(hideTimer);
        hideTimer = null;
      }
    };
if ((!Capacitor.isNativePlatform())) return undefined;
const showListenerPromise = Keyboard.addListener('keyboardDidShow', (info) => {
            if ((!disposed)) {
        cancelPendingHide();
        updateKeyboardInset(info.keyboardHeight || 0);
                if ((isAndroid)) updateAndroidImeVisible(true);
                if ((isAndroid && !quickBarEditorFocusedRef.current)) updateTerminalKeyboardRequested(true);
      }
    });
const hideListenerPromise = Keyboard.addListener('keyboardDidHide', () => {
            if ((!disposed)) if ((isAndroid)) {
          cancelPendingHide();
          hideTimer = window.setTimeout(() => {
            hideTimer = null;
                        if ((!disposed)) {
              updateTerminalKeyboardRequested(false);
              updateAndroidImeVisible(false);
              updateKeyboardInset(0);
            }
          }, 400);
        }
        else {
          updateTerminalKeyboardRequested(false);
          updateKeyboardInset(0);
        }
    });
return () => {
      disposed = true;
      cancelPendingHide();
      void showListenerPromise
        .then((listener) => listener.remove())
        .catch((error) => {
          logAsyncCleanupFailure('keyboardDidShow listener remove', error);
        });
      void hideListenerPromise
        .then((listener) => listener.remove())
        .catch((error) => {
          logAsyncCleanupFailure('keyboardDidHide listener remove', error);
        });
    };
}, [
    isAndroid,
    updateAndroidImeVisible,
    updateKeyboardInset,
    updateTerminalKeyboardRequested,
  ]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const harmonyWin = window as Window & { __ZTERM_HARMONY_KEYBOARD_INSET_PX?: number };
    const applyHarmonyInset = (rawHeight: unknown) => {
      const height = Math.max(0, Math.round(Number(rawHeight) || 0));
      updateKeyboardInset(height);
      if (!quickBarEditorFocusedRef.current) updateTerminalKeyboardRequested(height > 0);
    };
    if (typeof harmonyWin.__ZTERM_HARMONY_KEYBOARD_INSET_PX === 'number' && harmonyWin.__ZTERM_HARMONY_KEYBOARD_INSET_PX > 0) {
      applyHarmonyInset(harmonyWin.__ZTERM_HARMONY_KEYBOARD_INSET_PX);
    }
    const unsubscribeImeInsets = nativeImeInsetsChangeSignalChannel.subscribe(({ bottomPx, source }) => {
      if (source === 'harmony') {
        applyHarmonyInset(bottomPx);
        return;
      }
      if (!isAndroid) return;
      if (bottomPx > 0) {
        updateKeyboardInset(bottomPx);
      } else if (!androidImeVisibleRef.current) {
        updateKeyboardInset(0);
      }
    });
    const visualViewport = !isAndroid && !Capacitor.isNativePlatform() ? window.visualViewport : null;
    const syncVisualViewportFallback = () => {
      if (!visualViewport || typeof harmonyWin.__ZTERM_HARMONY_KEYBOARD_INSET_PX === 'number') return;
      const occluded = Math.max(
        0,
        Math.round((window.innerHeight || 0) - ((visualViewport.height || 0) + (visualViewport.offsetTop || 0))),
      );
      if (occluded > 80) {
        updateKeyboardInset(occluded);
      } else if (occluded <= 20) {
        updateKeyboardInset(0);
      }
    };
    const syncHarmonyGlobalOnResize = () => {
      if (typeof harmonyWin.__ZTERM_HARMONY_KEYBOARD_INSET_PX === 'number' && Number.isFinite(harmonyWin.__ZTERM_HARMONY_KEYBOARD_INSET_PX)) {
        applyHarmonyInset(harmonyWin.__ZTERM_HARMONY_KEYBOARD_INSET_PX);
      }
    };
    window.addEventListener('resize', syncHarmonyGlobalOnResize);
    visualViewport?.addEventListener('resize', syncVisualViewportFallback);
    return () => {
      unsubscribeImeInsets();
      window.removeEventListener('resize', syncHarmonyGlobalOnResize);
      visualViewport?.removeEventListener('resize', syncVisualViewportFallback);
    };
  }, [isAndroid, updateKeyboardInset, updateTerminalKeyboardRequested]);

  useEffect(() => {
if ((typeof navigator === 'undefined')) return undefined;
const virtualKeyboard = (
      navigator as Navigator & { virtualKeyboard?: VirtualKeyboardApi }
    ).virtualKeyboard;
if ((!virtualKeyboard)) return undefined;
const harmonyWin = typeof window !== 'undefined'
  ? (window as Window & {
      ZTermHarmonyKeyboard?: unknown;
      __ZTERM_HARMONY_KEYBOARD_INSET_PX?: number;
      __ztermNativeImeBottomPx?: number;
    })
  : null;
const hasNativeHarmonyBridge = Boolean(
  harmonyWin && (
    typeof harmonyWin.ZTermHarmonyKeyboard !== 'undefined'
    || typeof harmonyWin.__ZTERM_HARMONY_KEYBOARD_INSET_PX === 'number'
  ),
);
const hasNativeAndroidBridge = Boolean(isAndroid || Capacitor.isNativePlatform());
!hasNativeHarmonyBridge && !hasNativeAndroidBridge && (virtualKeyboard.overlaysContent = true);
const syncKeyboardInset = () => {
      const nextInset = Math.max(
        0,
        Math.round(virtualKeyboard.boundingRect?.height || 0),
      );
      const nativeInsetActive = (
        hasNativeHarmonyBridge && Number(harmonyWin?.__ZTERM_HARMONY_KEYBOARD_INSET_PX || 0) > 0
      ) || (
        hasNativeAndroidBridge && (
          androidImeVisibleRef.current
          || Number(harmonyWin?.__ztermNativeImeBottomPx || 0) > 0
        )
      );
      (nextInset > 0 || !nativeInsetActive) && updateKeyboardInset(nextInset);
    };
syncKeyboardInset();
virtualKeyboard.addEventListener('geometrychange', syncKeyboardInset);
return () => {
      virtualKeyboard.removeEventListener('geometrychange', syncKeyboardInset);
    };
}, [isAndroid, updateKeyboardInset]);

  return {
    focusNonce,
    inputIntentFollowResetEpoch,
    terminalKeyboardRequested,
    terminalKeyboardRequestedRef,
    androidImeVisible,
    keyboardInset,
    keyboardOcclusionPx,
    keyboardLiftPx,
    quickBarEditorFocused,
    viewportWidth,
    currentLayoutViewportHeight,
    headerTopInsetPx,
    rawShellHeight,
    shellHeight,
    orientationViewportHeight: keyboardViewportProjection.orientationViewportHeight,
    isLandscape: keyboardViewportProjection.isLandscape,
    actualLayoutShrinkPx: keyboardViewportProjection.actualLayoutShrinkPx,
    stableLayoutViewportHeight: stableLayoutViewportHeightRef.current,
    keyboardViewportAlreadyResized,
    keepTerminalInputFocusedRef,
    alignActiveTerminalToFollowForInput,
    keepTerminalInputFocused,
    handleToggleKeyboard,
    handleRemoteWindowRequestKeyboard,
    hideTerminalInputForRemoteWindow,
    handleQuickBarEditorDomFocusChange,
    resetKeyboardForSessionChange,
  };
}
