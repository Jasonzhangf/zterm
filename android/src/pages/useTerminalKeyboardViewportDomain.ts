// @policy-table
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
import {
  isKeyboardViewportAlreadyResized,
  resolveCurrentLayoutViewportHeight,
  resolveLayoutViewportHeight,
  resolveTerminalHeaderTopInsetPx,
  resolveWindowWidth,
} from './terminal-keyboard-lift';
import {
  decideTerminalImeKeyRoute,
  TERMINAL_IME_KEY_ROUTE_TABLE,
  decideTerminalImeSessionEmit,
  TERMINAL_IME_SESSION_EMIT_TABLE,
  decideTerminalKeyboardShellHeight,
  TERMINAL_KEYBOARD_SHELL_HEIGHT_TABLE,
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
return (!sessionId || typeof document === 'undefined') ? (() => {
    return null;
  })() : (() => {
return document.querySelector(
    `textarea[data-wterm-input="true"][data-terminal-input-session-id="${sessionId}"]`,
  ) as HTMLTextAreaElement | null;
})();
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

  useEffect(() => {
    quickBarEditorFocusedRef.current = quickBarEditorFocused;
  }, [quickBarEditorFocused]);

  const captureStableLayoutViewportHeight = useCallback(() => {
return (!isAndroid) ? (() => {
      return;
    })() : (() => {
const layoutHeight = resolveLayoutViewportHeight();
((layoutHeight > 0) ? (() => {
      stableLayoutViewportHeightRef.current = Math.max(
        stableLayoutViewportHeightRef.current,
        layoutHeight,
      );
    })() : undefined);
})();
}, [isAndroid]);

  const rawShellHeight = resolveLayoutViewportHeight();
  const keyboardViewportAlreadyResized =
    isAndroid &&
    keyboardInset > 0 &&
    isKeyboardViewportAlreadyResized(
      keyboardInset,
      stableLayoutViewportHeightRef.current,
    );
  const shellHeightPlan = decideTerminalKeyboardShellHeight(TERMINAL_KEYBOARD_SHELL_HEIGHT_TABLE,
    {
      isAndroid,
      terminalKeyboardRequested,
      keyboardInset,
      keyboardViewportAlreadyResized,
      rawShellHeight,
      stableLayoutViewportHeight: stableLayoutViewportHeightRef.current,
      currentLayoutViewportHeight: resolveCurrentLayoutViewportHeight(),
    },
  );
  const shellHeight = shellHeightPlan.shellHeight;

  useEffect(() => {
    ((shellHeightPlan.syncStableHeight) ? (() => {
      stableLayoutViewportHeightRef.current = rawShellHeight;
    })() : undefined);
  }, [rawShellHeight, shellHeightPlan.syncStableHeight]);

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
return (typeof window === 'undefined') ? (() => {
      return;
    })() : (viewportMetricsFrameRef.current !== null) ? (() => {
      return;
    })() : (() => {
viewportMetricsFrameRef.current = window.requestAnimationFrame(() => {
      viewportMetricsFrameRef.current = null;
      updateViewportMetrics();
    });
})();
}, [updateViewportMetrics]);

  useEffect(() => {
return (typeof window === 'undefined') ? (() => {
      return;
    })() : (() => {
const visualViewport = window.visualViewport;
const handleOrientationChange = () => {
      scheduleViewportMetricsSync();
      window.requestAnimationFrame(scheduleViewportMetricsSync);
    };
updateViewportMetrics();
window.addEventListener('resize', scheduleViewportMetricsSync);
window.addEventListener('zterm-safe-area-change', scheduleViewportMetricsSync);
window.addEventListener('orientationchange', handleOrientationChange);
visualViewport?.addEventListener('resize', scheduleViewportMetricsSync);
((!isAndroid) ? (() => {
      visualViewport?.addEventListener('scroll', scheduleViewportMetricsSync);
    })() : undefined);
return () => {
      window.removeEventListener('resize', scheduleViewportMetricsSync);
      window.removeEventListener('zterm-safe-area-change', scheduleViewportMetricsSync);
      window.removeEventListener('orientationchange', handleOrientationChange);
      visualViewport?.removeEventListener('resize', scheduleViewportMetricsSync);
      ((!isAndroid) ? (() => {
        visualViewport?.removeEventListener('scroll', scheduleViewportMetricsSync);
      })() : undefined);
      ((viewportMetricsFrameRef.current !== null) ? (() => {
        window.cancelAnimationFrame(viewportMetricsFrameRef.current);
        viewportMetricsFrameRef.current = null;
      })() : undefined);
    };
})();
}, [isAndroid, scheduleViewportMetricsSync, updateViewportMetrics]);

  const focusTerminalInput = useCallback(() => {
setFocusNonce((value) => value + 1);
const input = querySessionInput(bridgeRef.current.terminalActionSessionId);
return (!input) ? (() => {
      return;
    })() : (() => {
input.focus({ preventScroll: true });
const end = input.value.length;
input.setSelectionRange(end, end);
})();
}, [bridgeRef]);

  const alignActiveTerminalToFollowForInput = useCallback(() => {
return (!bridgeRef.current.terminalActionSessionId) ? (() => {
      return;
    })() : (() => {
setInputIntentFollowResetEpoch((value) => value + 1);
})();
}, [bridgeRef]);

  const alignActiveTerminalToFollowForInputRef = useRef(
    alignActiveTerminalToFollowForInput,
  );
  useEffect(() => {
    alignActiveTerminalToFollowForInputRef.current =
      alignActiveTerminalToFollowForInput;
  }, [alignActiveTerminalToFollowForInput]);

  const clearPendingAndroidImeFocus = useCallback(() => {
return (pendingAndroidImeFocusTimerRef.current === null) ? (() => {
      return;
    })() : (() => {
window.clearTimeout(pendingAndroidImeFocusTimerRef.current);
pendingAndroidImeFocusTimerRef.current = null;
})();
}, []);

  const clearTerminalFocusRetries = useCallback(() => {
return (terminalFocusRetryTimeoutsRef.current.length === 0) ? (() => {
      return;
    })() : (() => {
terminalFocusRetryTimeoutsRef.current.forEach((timerId) => {
      window.clearTimeout(timerId);
    });
terminalFocusRetryTimeoutsRef.current = [];
})();
}, []);

  const scheduleTerminalFocusRetries = useCallback(
    (options?: { delaysMs?: number[]; includeKeyboardShow?: boolean }) => {
      const delaysMs = options?.delaysMs || [0, 32, 120];
      const includeKeyboardShow = Boolean(options?.includeKeyboardShow);
      clearTerminalFocusRetries();
      terminalFocusRetryTimeoutsRef.current = delaysMs.map((delayMs) =>
        window.setTimeout(() => {
          focusTerminalInput();
          ((includeKeyboardShow) ? (() => {
            void Keyboard.show().catch((error) => {
              logAsyncCleanupFailure(`Keyboard.show retry(${delayMs}ms)`, error);
            });
          })() : undefined);
        }, delayMs),
      );
    },
    [clearTerminalFocusRetries, focusTerminalInput],
  );

  const setAndroidEditorActive = useCallback(
    (active: boolean) => {
return (!isAndroid) ? (() => {
        return;
      })() : (() => {
void ImeAnchor.setEditorActive({ active }).catch((error) => {
        console.warn(
          `[TerminalPage] ImeAnchor.setEditorActive(${active ? 'true' : 'false'}) failed:`,
          error,
        );
      });
})();
},
    [isAndroid],
  );

  const requestAndroidImeFocus = useCallback(
    (options?: { force?: boolean; delayMs?: number }) => {
return (!isAndroid || quickBarEditorFocusedRef.current) ? (() => {
        return;
      })() : (() => {
captureStableLayoutViewportHeight();
const routeKey = bridgeRef.current.terminalActionSessionId || '__no-session__';
return (!options?.force && androidImeFocusRouteKeyRef.current === routeKey) ? (() => {
        return;
      })() : (() => {
androidImeFocusRouteKeyRef.current = routeKey;
clearPendingAndroidImeFocus();
const delayMs = Math.max(0, Math.round(options?.delayMs || 0));
pendingAndroidImeFocusTimerRef.current = window.setTimeout(() => {
pendingAndroidImeFocusTimerRef.current = null;
return (quickBarEditorFocusedRef.current) ? (() => {
          return;
        })() : (() => {
((typeof document !== 'undefined') ? (() => {
          const activeElement = document.activeElement;
          ((activeElement instanceof HTMLElement) ? (() => {
            activeElement.blur();
          })() : undefined);
        })() : undefined);
void ImeAnchor.show().catch((error) => {
          console.warn('[TerminalPage] ImeAnchor.show() failed:', error);
        });
})();
}, delayMs);
})();
})();
},
    [bridgeRef, captureStableLayoutViewportHeight, clearPendingAndroidImeFocus, isAndroid],
  );

  const keepTerminalInputFocused = useCallback(() => {
return (quickBarEditorFocused) ? (() => {
      clearTerminalFocusRetries();
      return;
    })() : (isAndroid) ? (() => {
      return;
    })() : (() => {
scheduleTerminalFocusRetries();
})();
}, [clearTerminalFocusRetries, isAndroid, quickBarEditorFocused, scheduleTerminalFocusRetries]);

  const keepTerminalInputFocusedRef = useRef(keepTerminalInputFocused);
  useEffect(() => {
    keepTerminalInputFocusedRef.current = keepTerminalInputFocused;
  }, [keepTerminalInputFocused]);

  const handleToggleKeyboard = useCallback(async () => {
let androidKeyboardVisible = androidImeVisibleRef.current;
for (let __policyOnce2 = (isAndroid) ? 1 : 0; __policyOnce2-- > 0;) {
      try {
        const state = await ImeAnchor.getState();
        androidKeyboardVisible = Boolean(
          (state as { keyboardVisible?: unknown }).keyboardVisible,
        );
        updateAndroidImeVisible(androidKeyboardVisible);
        const stateKeyboardHeight = Number(
          (state as { keyboardHeight?: unknown }).keyboardHeight || 0,
        );
        ((Number.isFinite(stateKeyboardHeight)) ? (() => {
          updateKeyboardInset(stateKeyboardHeight);
        })() : undefined);
      } catch (error) {
        console.warn('[TerminalPage] ImeAnchor.getState() failed:', error);
      }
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
((togglePlan.blurQuickBarFirst && typeof document !== 'undefined') ? (() => {
      const activeElement = document.activeElement;
      ((activeElement instanceof HTMLElement) ? (() => {
        activeElement.blur();
      })() : undefined);
      quickBarEditorFocusedRef.current = false;
      setQuickBarEditorFocused(false);
      ((togglePlan.clearAndroidEditorActive) ? (() => {
        setAndroidEditorActive(false);
      })() : undefined);
    })() : undefined);
updateTerminalKeyboardRequested(togglePlan.nextRequested);
return (togglePlan.action === 'hide-android-ime'
      || togglePlan.action === 'hide-native-keyboard') ? (async () => {
      clearPendingAndroidImeFocus();
      clearTerminalFocusRetries();
      androidImeFocusRouteKeyRef.current = null;
      for (const __policyCond11 of [(togglePlan.action === 'hide-android-ime')]) { for (let __policyOnce11 = __policyCond11 ? 1 : 0; __policyOnce11-- > 0;) {
        try {
          await ImeAnchor.hide();
          updateAndroidImeVisible(false);
        } catch (error) {
          console.warn('[TerminalPage] ImeAnchor.hide() failed:', error);
        }
      } for (let __policyElse11 = __policyCond11 ? 0 : 1; __policyElse11-- > 0;) {
        try {
          await Keyboard.hide();
        } catch (error) {
          console.warn('[TerminalPage] Keyboard.hide() failed:', error);
        }
      } }
      const input = querySessionInput(bridgeRef.current.terminalActionSessionId);
      input?.blur();
      return;
    })() : (async () => {
alignActiveTerminalToFollowForInput();
return (togglePlan.action === 'show-android-ime') ? (() => {
      requestAndroidImeFocus({ force: true, delayMs: 48 });
      return;
    })() : (() => {
focusTerminalInput();
try {
      void Keyboard.show();
    } catch (error) {
      console.warn('[TerminalPage] Keyboard.show() failed:', error);
    }
scheduleTerminalFocusRetries({ delaysMs: [32, 120], includeKeyboardShow: true });
})();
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
return (action === 'noop') ? (() => { return; })() : (() => {
((quickBarEditorFocusedRef.current && typeof document !== 'undefined') ? (() => {
      const activeElement = document.activeElement;
      ((activeElement instanceof HTMLElement) ? (() => {
        activeElement.blur();
      })() : undefined);
      quickBarEditorFocusedRef.current = false;
      setQuickBarEditorFocused(false);
      ((isAndroid) ? (() => {
        setAndroidEditorActive(false);
      })() : undefined);
    })() : undefined);
updateTerminalKeyboardRequested(true);
return (action === 'android-ime-anchor') ? (() => {
      requestAndroidImeFocus({ force: true, delayMs: 48 });
      return;
    })() : (action === 'harmony-native-remote-ime') ? (() => {
      // Never focus the hidden terminal textarea or schedule 32ms/120ms retries on HarmonyOS:
      // ArkWeb would steal/detach IMF from KeyboardBridge.showRemoteIme() and swallow direct-IME input.
      clearTerminalFocusRetries();
      const input = querySessionInput(bridgeRef.current.terminalActionSessionId);
      ((input && typeof document !== 'undefined' && document.activeElement === input) ? (() => {
        input.blur();
      })() : undefined);
      return;
    })() : (() => {
focusTerminalInput();
try {
      void Keyboard.show();
    } catch (error) {
      console.warn('[TerminalPage] Keyboard.show() failed for remote window:', error);
    }
scheduleTerminalFocusRetries({ delaysMs: [32, 120], includeKeyboardShow: true });
})();
})();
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
((quickBarEditorFocusedRef.current && typeof document !== 'undefined') ? (() => {
      const activeElement = document.activeElement;
      ((activeElement instanceof HTMLElement) ? (() => {
        activeElement.blur();
      })() : undefined);
      quickBarEditorFocusedRef.current = false;
      setQuickBarEditorFocused(false);
      ((isAndroid) ? (() => {
        setAndroidEditorActive(false);
      })() : undefined);
    })() : undefined);
updateTerminalKeyboardRequested(false);
clearPendingAndroidImeFocus();
clearTerminalFocusRetries();
androidImeFocusRouteKeyRef.current = null;
const input = querySessionInput(bridgeRef.current.terminalActionSessionId);
input?.blur();
return (isAndroid) ? (() => {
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
    })() : (() => {
void Keyboard.hide()
      .then(() => updateKeyboardInset(0))
      .catch((error) => {
        console.warn(
          '[TerminalPage] Keyboard.hide() failed while opening remote window:',
          error,
        );
      });
})();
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
((active) ? (() => {
        clearTerminalFocusRetries();
        androidImeFocusRouteKeyRef.current = null;
      })() : undefined);
return (active || !isAndroid) ? (() => {
        return;
      })() : (() => {
})();
},
    [clearTerminalFocusRetries, isAndroid, setAndroidEditorActive],
  );

  const resetKeyboardForSessionChange = useCallback(
    (sessionId: string | null) => {
updateTerminalKeyboardRequested(false);
setQuickBarEditorFocused(false);
return (isAndroid) ? (() => {
        return;
      })() : (() => {
clearPendingAndroidImeFocus();
clearTerminalFocusRetries();
const input = querySessionInput(sessionId);
input?.blur();
})();
},
    [
      clearPendingAndroidImeFocus,
      clearTerminalFocusRetries,
      isAndroid,
      updateTerminalKeyboardRequested,
    ],
  );

  useEffect(() => {
return (!isAndroid) ? (() => {
      return;
    })() : (() => {
let disposed = false;
let inputListener: { remove: () => Promise<void> } | null = null;
let backspaceListener: { remove: () => Promise<void> } | null = null;
let keyListener: { remove: () => Promise<void> } | null = null;
let keyboardStateListener: { remove: () => Promise<void> } | null = null;
let debugInputListener: { remove: () => Promise<void> } | null = null;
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
return (!emitDecision.shouldEmit || !sessionId) ? (() => {
        runtimeDebug(`terminal.${source}.drop`, {
          why: emitDecision.dropReason ?? 'missing-active-session',
          ...(sessionId ? { sessionId } : {}),
          ...(emitDecision.dropReason !== 'empty-input' ? { size: data.length } : {}),
          splitVisible: splitVisibleAtEmit,
          activePaneId: activePaneIdAtEmit,
        });
        return;
      })() : (() => {
runtimeDebug(`terminal.${source}.emit`, {
        sessionId,
        size: data.length,
        splitVisible: splitVisibleAtEmit,
        activePaneId: activePaneIdAtEmit,
      });
bridge.onTerminalInput?.(sessionId, data);
})();
};
const attachListeners = async () => {
      try {
        inputListener = await ImeAnchor.addListener('input', (event) => {
const rawText = event.text || '';
const dispatched = bridgeRef.current.emitRemoteWindowInputEvents(
            buildRemoteWindowTextInputEvents(rawText),
            'ime-input',
          );
return (dispatched) ? (() => {
            return;
          })() : (() => {
const text = normalizeTerminalCommittedText(rawText);
return (!text) ? (() => {
            return;
          })() : (text.length <= 16) ? (() => {
            emitToActiveSession(text, 'ime-input');
            return;
          })() : (() => {
const bridge = bridgeRef.current;
const sessionIdAtEmit = bridge.activeSessionId;
const splitVisibleAtEmit = bridge.splitVisible;
const activePaneIdAtEmit = bridge.activePaneId;
const quickBarFocusedAtEmit = quickBarEditorFocusedRef.current;
queueMicrotask(() => {
return (disposed) ? (() => {
              return;
            })() : (() => {
emitToActiveSession(text, 'ime-input', {
              sessionId: sessionIdAtEmit,
              splitVisible: splitVisibleAtEmit,
              activePaneId: activePaneIdAtEmit,
              quickBarEditorFocused: quickBarFocusedAtEmit,
            });
})();
});
})();
})();
});
        for (let __policyOnce18 = (disposed) ? 1 : 0; __policyOnce18-- > 0;) {
          void inputListener.remove().catch((error) => {
            logAsyncCleanupFailure('ImeAnchor input listener remove after dispose', error);
          });
          inputListener = null;
          return;
        }
        backspaceListener = await ImeAnchor.addListener('backspace', (event) => {
const count = Math.max(1, Math.round(event.count || 1));
return (bridgeRef.current.emitRemoteWindowInputEvents(
              buildRemoteWindowBackspaceInputEvents(count),
              'ime-backspace',
            )) ? (() => {
            return;
          })() : (() => {
emitToActiveSession('\x7f'.repeat(count), 'ime-backspace');
})();
});
        for (let __policyOnce19 = (disposed) ? 1 : 0; __policyOnce19-- > 0;) {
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
((sessionEligible && !hasRemoteWindowContext && !event.metaKey) ? (() => {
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
            ((!ctrlChord && sessionId) ? (() => {
              const cursorKeysApp = Boolean(
                bridge.sessionBufferStore?.getSnapshot(sessionId).buffer.cursorKeysApp,
              );
              keyboardInput = resolveTerminalKeyboardInput(
                keyboardEvent,
                cursorKeysApp,
              );
            })() : undefined);
          })() : undefined);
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
return (routeAction === 'forward-remote-window-key') ? (() => {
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
          })() : (routeAction === 'emit-ctrl-chord' && ctrlChord) ? (() => {
            emitToActiveSession(ctrlChord, 'ime-key');
            return;
          })() : (() => {
((routeAction === 'emit-terminal-key' && keyboardInput) ? (() => {
            emitToActiveSession(keyboardInput, 'ime-key');
          })() : undefined);
})();
});
        for (let __policyOnce22 = (disposed) ? 1 : 0; __policyOnce22-- > 0;) {
          void keyListener.remove().catch((error) => {
            logAsyncCleanupFailure('ImeAnchor key listener remove after dispose', error);
          });
          keyListener = null;
          return;
        }
        keyboardStateListener = await ImeAnchor.addListener('keyboardState', (event) => {
          const visible = Boolean(event.visible);
          const height = Math.max(0, Math.round(event.height || 0));
          ((visible && isAndroid) ? (() => {
            captureStableLayoutViewportHeight();
          })() : undefined);
          updateKeyboardInset(height);
          updateAndroidImeVisible(visible);
          ((visible &&
            isAndroid &&
            terminalKeyboardRequestedRef.current &&
            !quickBarEditorFocusedRef.current) ? (() => {
            alignActiveTerminalToFollowForInputRef.current();
          })() : undefined);
          ((!quickBarEditorFocusedRef.current) ? (() => {
            updateTerminalKeyboardRequested(visible);
          })() : undefined);
          ((!visible && isAndroid) ? (() => {
            window.setTimeout(() => {
              captureStableLayoutViewportHeight();
            }, 0);
          })() : undefined);
        });
        for (let __policyOnce27 = (disposed) ? 1 : 0; __policyOnce27-- > 0;) {
          void keyboardStateListener.remove().catch((error) => {
            logAsyncCleanupFailure('ImeAnchor keyboardState listener remove after dispose', error);
          });
          keyboardStateListener = null;
          return;
        }
        for (let __policyOnce7 = (isDebugInputSupported()) ? 1 : 0; __policyOnce7-- > 0;) {
          debugInputListener = await DebugInput.addListener('debug-input', (event) => {
const payload = `${event.text || ''}${event.newline || ''}`;
return (bridgeRef.current.emitRemoteWindowInputEvents(
                buildRemoteWindowTextInputEvents(
                  normalizeTerminalCommittedText(payload),
                ),
                'debug-input',
              )) ? (() => {
              return;
            })() : (() => {
emitToActiveSession(payload, 'debug-input');
})();
});
          ((disposed) ? (() => {
            void debugInputListener.remove().catch((error) => {
              logAsyncCleanupFailure('DebugInput listener remove after dispose', error);
            });
            debugInputListener = null;
          })() : undefined);
        }
      } catch (error) {
        console.warn('[TerminalPage] Failed to attach ImeAnchor listeners:', error);
      }
    };
void attachListeners();
return () => {
      disposed = true;
      ((inputListener) ? (() => {
        void inputListener.remove().catch((error) => {
          logAsyncCleanupFailure('ImeAnchor input listener remove', error);
        });
      })() : undefined);
      ((backspaceListener) ? (() => {
        void backspaceListener.remove().catch((error) => {
          logAsyncCleanupFailure('ImeAnchor backspace listener remove', error);
        });
      })() : undefined);
      ((keyListener) ? (() => {
        void keyListener.remove().catch((error) => {
          logAsyncCleanupFailure('ImeAnchor key listener remove', error);
        });
      })() : undefined);
      ((keyboardStateListener) ? (() => {
        void keyboardStateListener.remove().catch((error) => {
          logAsyncCleanupFailure('ImeAnchor keyboardState listener remove', error);
        });
      })() : undefined);
      ((debugInputListener) ? (() => {
        void debugInputListener.remove().catch((error) => {
          logAsyncCleanupFailure('DebugInput listener remove', error);
        });
      })() : undefined);
    };
})();
}, [
    bridgeRef,
    captureStableLayoutViewportHeight,
    isAndroid,
    updateAndroidImeVisible,
    updateKeyboardInset,
    updateTerminalKeyboardRequested,
  ]);

  useEffect(() => {
return (!isAndroid || !quickBarEditorFocused) ? (() => {
      return;
    })() : (() => {
updateTerminalKeyboardRequested(false);
clearPendingAndroidImeFocus();
void ImeAnchor.blur().catch((error) => {
      console.warn('[TerminalPage] ImeAnchor.blur() failed:', error);
    });
})();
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
      ((hideTimer !== null) ? (() => {
        window.clearTimeout(hideTimer);
        hideTimer = null;
      })() : undefined);
    };
return (!Capacitor.isNativePlatform()) ? (() => {
      return;
    })() : (() => {
const showListenerPromise = Keyboard.addListener('keyboardDidShow', (info) => {
      ((!disposed) ? (() => {
        cancelPendingHide();
        updateKeyboardInset(info.keyboardHeight || 0);
        ((isAndroid) ? (() => {
          updateAndroidImeVisible(true);
        })() : undefined);
        ((isAndroid && !quickBarEditorFocusedRef.current) ? (() => {
          updateTerminalKeyboardRequested(true);
        })() : undefined);
      })() : undefined);
    });
const hideListenerPromise = Keyboard.addListener('keyboardDidHide', () => {
      ((!disposed) ? (() => {
        ((isAndroid) ? (() => {
          cancelPendingHide();
          hideTimer = window.setTimeout(() => {
            hideTimer = null;
            ((!disposed) ? (() => {
              updateTerminalKeyboardRequested(false);
              updateAndroidImeVisible(false);
              updateKeyboardInset(0);
            })() : undefined);
          }, 400);
        })() : (() => {
          updateTerminalKeyboardRequested(false);
          updateKeyboardInset(0);
        })());
      })() : undefined);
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
})();
}, [
    isAndroid,
    updateAndroidImeVisible,
    updateKeyboardInset,
    updateTerminalKeyboardRequested,
  ]);

  useEffect(() => {
return (typeof navigator === 'undefined') ? (() => {
      return;
    })() : (() => {
const virtualKeyboard = (
      navigator as Navigator & { virtualKeyboard?: VirtualKeyboardApi }
    ).virtualKeyboard;
return (!virtualKeyboard) ? (() => {
      return;
    })() : (() => {
virtualKeyboard.overlaysContent = true;
const syncKeyboardInset = () => {
      const nextInset = Math.max(
        0,
        Math.round(virtualKeyboard.boundingRect?.height || 0),
      );
      updateKeyboardInset(nextInset);
    };
syncKeyboardInset();
virtualKeyboard.addEventListener('geometrychange', syncKeyboardInset);
return () => {
      virtualKeyboard.removeEventListener('geometrychange', syncKeyboardInset);
    };
})();
})();
}, [updateKeyboardInset]);

  return {
    focusNonce,
    inputIntentFollowResetEpoch,
    terminalKeyboardRequested,
    terminalKeyboardRequestedRef,
    androidImeVisible,
    keyboardInset,
    quickBarEditorFocused,
    viewportWidth,
    currentLayoutViewportHeight,
    headerTopInsetPx,
    rawShellHeight,
    shellHeight,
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
