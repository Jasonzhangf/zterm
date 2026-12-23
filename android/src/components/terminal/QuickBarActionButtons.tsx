// @policy-table
import type { MutableRefObject } from 'react';
import { AmbientButton } from '../ambient';
import {
  REPEATABLE_ACTION_LONG_PRESS_MS,
  blurCurrentTarget,
  isSpaceShortcutLabel,
  renderShortcutVisualNode,
  resolveShortcutVisualLabel,
} from './terminal-quickbar-helpers';
import type { QuickBarActionItem } from './useQuickBarActionDispatcher';

export interface QuickBarBaseActionButtonProps {
  action: QuickBarActionItem;
  fixed?: boolean;
  compact?: boolean;
  ariaLabel?: string;
  repeatingActionId: string | null;
  remoteScreenshotSupported: boolean;
  remoteScreenshotStatus: string;
  virtualMicSupported: boolean;
  virtualMicActive: boolean;
  virtualMicPending: boolean;
  keyboardVisible: boolean;
  copyModeActive: boolean;
  debugOverlayVisible: boolean;
  absoluteLineNumbersVisible: boolean;
  isRemoteWindowTerminalOnlyAction: (actionId: string) => boolean;
  isRepeatableAction: (action: QuickBarActionItem) => boolean;
  triggerCopyModeFromPressStart: (action: QuickBarActionItem) => boolean;
  finishCopyModePress: (action: QuickBarActionItem) => boolean;
  clearRepeatLongPressTimer: () => void;
  startRepeatingAction: (action: QuickBarActionItem) => void;
  stopRepeatingAction: () => void;
  triggerActionSequence: (action: QuickBarActionItem) => void;
  onToggleKeyboard?: () => void;
  suppressKeyboardClickRef: MutableRefObject<boolean>;
  suppressActionClickRef: MutableRefObject<string | null>;
  tmuxCopyPressActiveRef: MutableRefObject<boolean>;
  tmuxCopySuppressClickRef: MutableRefObject<boolean>;
  repeatLongPressTimerRef: MutableRefObject<number | null>;
  pressedRepeatableActionIdRef: MutableRefObject<string | null>;
}

/**
 * Presentation button for standard TerminalQuickBar actions with repeatable
 * long-press, keyboard toggle deduplication, and tmux copy-mode press handling.
 */
export function QuickBarBaseActionButton({
  action,
  fixed = false,
  compact = false,
  ariaLabel,
  repeatingActionId,
  remoteScreenshotSupported,
  remoteScreenshotStatus,
  virtualMicSupported,
  virtualMicActive,
  virtualMicPending,
  keyboardVisible,
  copyModeActive,
  debugOverlayVisible,
  absoluteLineNumbersVisible,
  isRemoteWindowTerminalOnlyAction,
  isRepeatableAction,
  triggerCopyModeFromPressStart,
  finishCopyModePress,
  clearRepeatLongPressTimer,
  startRepeatingAction,
  stopRepeatingAction,
  triggerActionSequence,
  onToggleKeyboard,
  suppressKeyboardClickRef,
  suppressActionClickRef,
  tmuxCopyPressActiveRef,
  tmuxCopySuppressClickRef,
  repeatLongPressTimerRef,
  pressedRepeatableActionIdRef,
}: QuickBarBaseActionButtonProps) {
  const repeatable = isRepeatableAction(action);
  const repeatActive = repeatingActionId === action.id;
  const disabled =
    isRemoteWindowTerminalOnlyAction(action.id)
    || (!remoteScreenshotSupported && action.id === 'remote-screenshot')
    || (!virtualMicSupported && (action.id === 'virtual-mic' || action.id === 'virtual-mic-ptt'));
  const actionDisplayLabel = resolveShortcutVisualLabel(action.label);
  const actionUsesSpaceBarVisual = isSpaceShortcutLabel(action.label);

  return (
    <AmbientButton variant="quickbar"
      tabIndex={-1}
      disabled={disabled}
      onPointerDown={(event) => {
event.preventDefault();
event.stopPropagation();
blurCurrentTarget(event.currentTarget);
return (disabled) ? (() => {
          return;
        })() : (triggerCopyModeFromPressStart(action)) ? (() => {
          return;
        })() : (action.id !== 'keyboard') ? (() => {
return (!repeatable) ? (() => {
            return;
          })() : (() => {
clearRepeatLongPressTimer();
pressedRepeatableActionIdRef.current = action.id;
repeatLongPressTimerRef.current = window.setTimeout(() => {
repeatLongPressTimerRef.current = null;
return (pressedRepeatableActionIdRef.current !== action.id) ? (() => {
              return;
            })() : (() => {
startRepeatingAction(action);
})();
}, REPEATABLE_ACTION_LONG_PRESS_MS);
return;
})();
})() : (() => {
suppressKeyboardClickRef.current = true;
onToggleKeyboard?.();
window.setTimeout(() => {
          suppressKeyboardClickRef.current = false;
        }, 220);
})();
}}
      onPointerUp={() => {
        clearRepeatLongPressTimer();
        pressedRepeatableActionIdRef.current = null;
        ((action.id === 'tmux-copy') ? (() => {
          finishCopyModePress(action);
        })() : undefined);
      }}
      onPointerCancel={() => {
        clearRepeatLongPressTimer();
        pressedRepeatableActionIdRef.current = null;
        ((action.id === 'tmux-copy') ? (() => {
          tmuxCopyPressActiveRef.current = false;
        })() : undefined);
      }}
      onPointerLeave={() => {
        clearRepeatLongPressTimer();
        pressedRepeatableActionIdRef.current = null;
        ((action.id === 'tmux-copy') ? (() => {
          tmuxCopyPressActiveRef.current = false;
        })() : undefined);
      }}
      onTouchStart={(event) => {
return (action.id !== 'tmux-copy') ? (() => {
          return;
        })() : (() => {
event.preventDefault();
event.stopPropagation();
blurCurrentTarget(event.currentTarget);
triggerCopyModeFromPressStart(action);
})();
}}
      onTouchEnd={(event) => {
return (action.id !== 'tmux-copy') ? (() => {
          return;
        })() : (() => {
event.preventDefault();
event.stopPropagation();
blurCurrentTarget(event.currentTarget);
finishCopyModePress(action);
})();
}}
      onTouchCancel={() => {
        ((action.id === 'tmux-copy') ? (() => {
          tmuxCopyPressActiveRef.current = false;
        })() : undefined);
      }}
      onClick={(event) => {
event.preventDefault();
event.stopPropagation();
blurCurrentTarget(event.currentTarget);
return (disabled) ? (() => {
          return;
        })() : (repeatActive) ? (() => {
          stopRepeatingAction();
          suppressActionClickRef.current = null;
          return;
        })() : (suppressActionClickRef.current === action.id) ? (() => {
          suppressActionClickRef.current = null;
          return;
        })() : (action.id === 'tmux-copy' && tmuxCopySuppressClickRef.current) ? (() => {
          tmuxCopyPressActiveRef.current = false;
          tmuxCopySuppressClickRef.current = false;
          return;
        })() : (() => {
for (let __policyOnce1 = (action.id === 'keyboard') ? 1 : 0; __policyOnce1-- > 0;) {
          for (let __policyOnce5 = (suppressKeyboardClickRef.current) ? 1 : 0; __policyOnce5-- > 0;) {
            return;
          }
        }
((repeatingActionId) ? (() => {
          stopRepeatingAction();
        })() : undefined);
triggerActionSequence(action);
})();
}}
      onFocus={(event) => event.currentTarget.blur()}
      aria-label={ariaLabel ?? action.label}
      aria-pressed={repeatActive || ({
        'tmux-copy': copyModeActive,
        keyboard: keyboardVisible,
        'debug-overlay': debugOverlayVisible,
        'line-numbers': absoluteLineNumbersVisible,
        'virtual-mic': virtualMicActive || virtualMicPending,
        'remote-screenshot': remoteScreenshotStatus !== 'idle',
      }[action.id] ?? false)}
      aria-disabled={disabled}
      style={{
        minHeight: compact ? '32px' : '34px',
        width: fixed ? '100%' : undefined,
        minWidth: actionUsesSpaceBarVisual
          ? '58px'
          : actionDisplayLabel.length > 3
            ? '58px'
            : actionDisplayLabel.length > 1
              ? '48px'
              : '34px',
        padding: fixed ? '0 6px' : '0 10px',
        fontSize: fixed
          ? '13px'
          : action.id === 'continue'
            ? '11px'
            : actionDisplayLabel.length > 3
              ? '11px'
              : '14px',
        fontWeight: 700,
        cursor: disabled ? 'not-allowed' : 'pointer',
        flexShrink: 0,
        appearance: 'none',
        WebkitTapHighlightColor: 'transparent',
        touchAction: 'manipulation',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      }}
    >
      {renderShortcutVisualNode(action.label, 'button')}
    </AmbientButton>
  );
}

export interface QuickBarTransferToolButtonProps {
  action: { id: string; label: string; onClick: () => void; supported?: boolean };
  compact?: boolean;
}

export function QuickBarTransferToolButton({
  action,
  compact = false,
}: QuickBarTransferToolButtonProps) {
  const actionDisplayLabel = resolveShortcutVisualLabel(action.label);
  const disabled = action.supported === false;
  return (
    <AmbientButton variant="quickbar"
      tabIndex={-1}
      disabled={disabled}
      onPointerDown={(event) => {
        event.stopPropagation();
        blurCurrentTarget(event.currentTarget);
      }}
      onClick={(event) => {
event.stopPropagation();
blurCurrentTarget(event.currentTarget);
return (disabled) ? (() => {
          return;
        })() : (() => {
action.onClick();
})();
}}
      onFocus={(event) => event.currentTarget.blur()}
      aria-label={action.label}
      aria-disabled={disabled}
      data-transfer-tool-button={action.id}
      style={{
        minHeight: compact ? '32px' : '34px',
        minWidth:
          actionDisplayLabel.length > 3
            ? '58px'
            : actionDisplayLabel.length > 1
              ? '48px'
              : '34px',
        fontSize: compact ? '12px' : '13px',
        fontWeight: 800,
        cursor: disabled ? 'not-allowed' : 'pointer',
        touchAction: 'manipulation',
        flexShrink: 0,
        padding: actionDisplayLabel.length > 1 ? '0 10px' : '0',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {actionDisplayLabel}
    </AmbientButton>
  );
}
