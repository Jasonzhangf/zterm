// @policy-table
import { useCallback, useEffect, useRef, useState } from 'react';
import { REPEATABLE_ACTION_REPEAT_MS } from './terminal-quickbar-helpers';

export interface QuickBarActionItem {
  id: string;
  label: string;
  sequence: string;
}

export interface UseQuickBarActionDispatcherOptions {
  activeSessionId?: string | null;
  remoteWindowInputActive?: boolean;
  remoteScreenshotSupported?: boolean;
  virtualMicSupported?: boolean;
  onToggleKeyboard?: () => void;
  onToggleCopyMode?: () => void;
  onToggleDebugOverlay?: () => void;
  onToggleAbsoluteLineNumbers?: () => void;
  onOpenAttachment?: () => void;
  onSetSplitCount?: (count: number) => void;
  onToggleSplitLayout?: () => void;
  onToggleVirtualMic?: () => void;
  onRequestRemoteScreenshot?: (sessionId: string) => Promise<unknown> | void;
  onSendSequence?: (sequence: string) => void;
  onShortcutUse?: (id: string) => void;
  handleClipboardPaste: () => Promise<void> | void;
  openShortcutEditor: () => void;
  showToast: (message: string) => void;
}

/**
 * Single owner for TerminalQuickBar action sequence dispatch, repeatable key
 * long-press intervals, and tmux copy-mode press/click deduplication.
 */
export function useQuickBarActionDispatcher({
  activeSessionId,
  remoteWindowInputActive = false,
  remoteScreenshotSupported = false,
  virtualMicSupported = false,
  onToggleKeyboard,
  onToggleCopyMode,
  onToggleDebugOverlay,
  onToggleAbsoluteLineNumbers,
  onOpenAttachment,
  onSetSplitCount,
  onToggleSplitLayout,
  onToggleVirtualMic,
  onRequestRemoteScreenshot,
  onSendSequence,
  onShortcutUse,
  handleClipboardPaste,
  openShortcutEditor,
  showToast,
}: UseQuickBarActionDispatcherOptions) {
  const [repeatingActionId, setRepeatingActionId] = useState<string | null>(null);
  const suppressKeyboardClickRef = useRef(false);
  const suppressActionClickRef = useRef<string | null>(null);
  const tmuxCopyPressActiveRef = useRef(false);
  const tmuxCopySuppressClickRef = useRef(false);
  const repeatLongPressTimerRef = useRef<number | null>(null);
  const repeatIntervalTimerRef = useRef<number | null>(null);
  const pressedRepeatableActionIdRef = useRef<string | null>(null);

  const clearRepeatLongPressTimer = useCallback(() => {
    ((repeatLongPressTimerRef.current !== null) ? (() => {
      window.clearTimeout(repeatLongPressTimerRef.current);
      repeatLongPressTimerRef.current = null;
    })() : undefined);
  }, []);

  const stopRepeatingAction = useCallback(() => {
    clearRepeatLongPressTimer();
    pressedRepeatableActionIdRef.current = null;
    ((repeatIntervalTimerRef.current !== null) ? (() => {
      window.clearInterval(repeatIntervalTimerRef.current);
      repeatIntervalTimerRef.current = null;
    })() : undefined);
    setRepeatingActionId(null);
  }, [clearRepeatLongPressTimer]);

  const isRemoteWindowTerminalOnlyAction = useCallback(
    (actionId: string) => {
return (!remoteWindowInputActive) ? (() => {
        return false;
      })() : (() => {
return (
        actionId === 'tmux-copy' ||
        actionId === 'split-toggle' ||
        actionId.startsWith('split-count-')
      );
})();
},
    [remoteWindowInputActive],
  );

  const triggerActionSequence = useCallback(
    (action: QuickBarActionItem) => {
return (isRemoteWindowTerminalOnlyAction(action.id)) ? (() => {
        return;
      })() : (action.id === 'keyboard') ? (() => {
        onToggleKeyboard?.();
        return;
      })() : (action.id === 'tmux-copy') ? (() => {
        onToggleCopyMode?.();
        return;
      })() : (action.id === 'debug-overlay') ? (() => {
        onToggleDebugOverlay?.();
        return;
      })() : (action.id === 'line-numbers') ? (() => {
        onToggleAbsoluteLineNumbers?.();
        return;
      })() : (action.id === 'attachment-drawer') ? (() => {
        onOpenAttachment?.();
        return;
      })() : (action.id.startsWith('split-count-')) ? (() => {
        const count = Number.parseInt(action.id.slice('split-count-'.length), 10);
        ((Number.isFinite(count)) ? (() => {
          onSetSplitCount?.(count);
        })() : undefined);
        return;
      })() : (action.id === 'split-toggle') ? (() => {
        onToggleSplitLayout?.();
        return;
      })() : (action.id === 'virtual-mic') ? (() => {
return (!virtualMicSupported) ? (() => {
          showToast('当前连接的 daemon 未启用虚拟麦克风');
          return;
        })() : (() => {
onToggleVirtualMic?.();
return;
})();
})() : (action.id === 'remote-screenshot') ? (() => {
return (!remoteScreenshotSupported) ? (() => {
          return;
        })() : (!activeSessionId) ? (() => {
          showToast('当前没有可用的目标 session');
          return;
        })() : (() => {
void Promise.resolve(onRequestRemoteScreenshot?.(activeSessionId)).catch((error) => {
          showToast(error instanceof Error ? `远程截图失败：${error.message}` : '远程截图失败');
        });
return;
})();
})() : (action.id === 'paste' ||
        (action.label === 'Paste' && action.sequence === '\x16')) ? (() => {
        void handleClipboardPaste();
        return;
      })() : (action.id.startsWith('shortcut-editor')) ? (() => {
        openShortcutEditor();
        return;
      })() : (() => {
onSendSequence?.(action.sequence);
onShortcutUse?.(action.id);
})();
},
    [
      activeSessionId,
      handleClipboardPaste,
      isRemoteWindowTerminalOnlyAction,
      onOpenAttachment,
      onRequestRemoteScreenshot,
      onSendSequence,
      onSetSplitCount,
      onShortcutUse,
      onToggleAbsoluteLineNumbers,
      onToggleCopyMode,
      onToggleDebugOverlay,
      onToggleKeyboard,
      onToggleSplitLayout,
      onToggleVirtualMic,
      openShortcutEditor,
      remoteScreenshotSupported,
      showToast,
      virtualMicSupported,
    ],
  );

  const isRepeatableAction = useCallback((action: QuickBarActionItem) => {
return (!action.sequence) ? (() => {
      return false;
    })() : (action.id === 'keyboard' ||
      action.id === 'remote-screenshot' ||
      action.id === 'debug-overlay' ||
      action.id === 'tmux-copy' ||
      action.id === 'paste') ? (() => {
      return false;
    })() : (action.id.startsWith('shortcut-editor')) ? (() => {
      return false;
    })() : (() => {
return true;
})();
}, []);

  const triggerCopyModeFromPressStart = useCallback(
    (action: QuickBarActionItem) => {
return (isRemoteWindowTerminalOnlyAction(action.id)) ? (() => {
        return true;
      })() : (action.id !== 'tmux-copy') ? (() => {
        return false;
      })() : (tmuxCopyPressActiveRef.current) ? (() => {
        tmuxCopySuppressClickRef.current = true;
        suppressActionClickRef.current = action.id;
        return true;
      })() : (() => {
tmuxCopyPressActiveRef.current = true;
tmuxCopySuppressClickRef.current = true;
suppressActionClickRef.current = action.id;
((repeatingActionId) ? (() => {
        stopRepeatingAction();
      })() : undefined);
triggerActionSequence(action);
return true;
})();
},
    [isRemoteWindowTerminalOnlyAction, repeatingActionId, stopRepeatingAction, triggerActionSequence],
  );

  const finishCopyModePress = useCallback((action: QuickBarActionItem) => {
return (action.id !== 'tmux-copy') ? (() => {
      return false;
    })() : (() => {
tmuxCopyPressActiveRef.current = false;
suppressActionClickRef.current = action.id;
return true;
})();
}, []);

  const startRepeatingAction = useCallback(
    (action: QuickBarActionItem) => {
      stopRepeatingAction();
      suppressActionClickRef.current = action.id;
      setRepeatingActionId(action.id);
      triggerActionSequence(action);
      repeatIntervalTimerRef.current = window.setInterval(() => {
        triggerActionSequence(action);
      }, REPEATABLE_ACTION_REPEAT_MS);
    },
    [stopRepeatingAction, triggerActionSequence],
  );

  useEffect(
    () => () => {
      stopRepeatingAction();
      suppressActionClickRef.current = null;
      tmuxCopyPressActiveRef.current = false;
      tmuxCopySuppressClickRef.current = false;
    },
    [stopRepeatingAction],
  );

  return {
    repeatingActionId,
    suppressKeyboardClickRef,
    suppressActionClickRef,
    tmuxCopyPressActiveRef,
    tmuxCopySuppressClickRef,
    repeatLongPressTimerRef,
    pressedRepeatableActionIdRef,
    clearRepeatLongPressTimer,
    stopRepeatingAction,
    isRemoteWindowTerminalOnlyAction,
    triggerActionSequence,
    isRepeatableAction,
    triggerCopyModeFromPressStart,
    finishCopyModePress,
    startRepeatingAction,
  };
}
