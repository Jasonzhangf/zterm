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
    <AmbientButton
      tabIndex={-1}
      disabled={disabled}
      onPointerDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
        blurCurrentTarget(event.currentTarget);
        if (disabled) {
          return;
        }
        if (triggerCopyModeFromPressStart(action)) {
          return;
        }
        if (action.id !== 'keyboard') {
          if (!repeatable) {
            return;
          }
          clearRepeatLongPressTimer();
          pressedRepeatableActionIdRef.current = action.id;
          repeatLongPressTimerRef.current = window.setTimeout(() => {
            repeatLongPressTimerRef.current = null;
            if (pressedRepeatableActionIdRef.current !== action.id) {
              return;
            }
            startRepeatingAction(action);
          }, REPEATABLE_ACTION_LONG_PRESS_MS);
          return;
        }
        suppressKeyboardClickRef.current = true;
        onToggleKeyboard?.();
        window.setTimeout(() => {
          suppressKeyboardClickRef.current = false;
        }, 220);
      }}
      onPointerUp={() => {
        clearRepeatLongPressTimer();
        pressedRepeatableActionIdRef.current = null;
        if (action.id === 'tmux-copy') {
          finishCopyModePress(action);
        }
      }}
      onPointerCancel={() => {
        clearRepeatLongPressTimer();
        pressedRepeatableActionIdRef.current = null;
        if (action.id === 'tmux-copy') {
          tmuxCopyPressActiveRef.current = false;
        }
      }}
      onPointerLeave={() => {
        clearRepeatLongPressTimer();
        pressedRepeatableActionIdRef.current = null;
        if (action.id === 'tmux-copy') {
          tmuxCopyPressActiveRef.current = false;
        }
      }}
      onTouchStart={(event) => {
        if (action.id !== 'tmux-copy') {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        blurCurrentTarget(event.currentTarget);
        triggerCopyModeFromPressStart(action);
      }}
      onTouchEnd={(event) => {
        if (action.id !== 'tmux-copy') {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        blurCurrentTarget(event.currentTarget);
        finishCopyModePress(action);
      }}
      onTouchCancel={() => {
        if (action.id === 'tmux-copy') {
          tmuxCopyPressActiveRef.current = false;
        }
      }}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        blurCurrentTarget(event.currentTarget);
        if (disabled) {
          return;
        }
        if (repeatActive) {
          stopRepeatingAction();
          suppressActionClickRef.current = null;
          return;
        }
        if (suppressActionClickRef.current === action.id) {
          suppressActionClickRef.current = null;
          return;
        }
        if (action.id === 'tmux-copy' && tmuxCopySuppressClickRef.current) {
          tmuxCopyPressActiveRef.current = false;
          tmuxCopySuppressClickRef.current = false;
          return;
        }
        if (action.id === 'keyboard') {
          if (suppressKeyboardClickRef.current) {
            return;
          }
        }
        if (repeatingActionId) {
          stopRepeatingAction();
        }
        triggerActionSequence(action);
      }}
      onFocus={(event) => event.currentTarget.blur()}
      aria-label={ariaLabel ?? action.label}
      aria-pressed={repeatActive || (action.id === 'tmux-copy' && copyModeActive)}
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
        border: 'none',
        outline: 'none',
        borderRadius: '10px',
        backgroundColor: repeatActive
          ? 'color-mix(in srgb, var(--amb-panel-accent) 28%, transparent)'
          : disabled
            ? 'var(--amb-panel-surface)'
            : action.id === 'keyboard' && keyboardVisible
              ? 'color-mix(in srgb, var(--amb-panel-accent) 18%, transparent)'
              : action.id === 'tmux-copy' && copyModeActive
                ? 'color-mix(in srgb, var(--amb-panel-accent) 28%, transparent)'
                : action.id === 'debug-overlay' && debugOverlayVisible
                  ? 'color-mix(in srgb, var(--amb-panel-accent) 18%, transparent)'
                  : action.id === 'line-numbers' && absoluteLineNumbersVisible
                    ? 'color-mix(in srgb, var(--amb-panel-accent) 18%, transparent)'
                    : action.id === 'virtual-mic' && (virtualMicActive || virtualMicPending)
                      ? 'color-mix(in srgb, #22c55e 24%, transparent)'
                      : action.id === 'virtual-mic' && !disabled
                        ? 'color-mix(in srgb, #ef4444 22%, transparent)'
                        : action.id === 'remote-screenshot' && remoteScreenshotStatus !== 'idle'
                          ? 'color-mix(in srgb, var(--amb-panel-accent) 18%, transparent)'
                          : fixed
                            ? 'var(--amb-panel-surface)'
                            : 'var(--amb-panel-bg)',
        color: repeatActive
          ? 'var(--amb-panel-accent)'
          : disabled
            ? 'var(--amb-panel-muted)'
            : action.id === 'keyboard' && keyboardVisible
              ? 'var(--amb-panel-accent)'
              : action.id === 'tmux-copy' && copyModeActive
                ? 'var(--amb-panel-accent)'
                : action.id === 'debug-overlay' && debugOverlayVisible
                  ? 'var(--amb-panel-accent)'
                  : action.id === 'line-numbers' && absoluteLineNumbersVisible
                    ? 'var(--amb-panel-accent)'
                    : action.id === 'virtual-mic' && (virtualMicActive || virtualMicPending)
                      ? '#22c55e'
                      : action.id === 'virtual-mic' && !disabled
                        ? '#ef4444'
                        : action.id === 'remote-screenshot' && remoteScreenshotStatus !== 'idle'
                          ? 'var(--amb-panel-accent)'
                          : 'var(--amb-panel-text)',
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
        opacity: disabled ? 0.58 : 1,
        boxShadow: disabled
          ? 'none'
          : repeatActive
            ? 'inset 0 0 0 1px color-mix(in srgb, var(--amb-panel-accent) 55%, transparent)'
            : action.id === 'remote-screenshot' && remoteScreenshotStatus !== 'idle'
              ? 'inset 0 0 0 1px color-mix(in srgb, var(--amb-panel-accent) 42%, transparent)'
              : 'none',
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
    <AmbientButton
      tabIndex={-1}
      disabled={disabled}
      onPointerDown={(event) => {
        event.stopPropagation();
        blurCurrentTarget(event.currentTarget);
      }}
      onClick={(event) => {
        event.stopPropagation();
        blurCurrentTarget(event.currentTarget);
        if (disabled) {
          return;
        }
        action.onClick();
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
        border: '1px solid var(--amb-panel-border)',
        borderRadius: '12px',
        backgroundColor: disabled
          ? 'var(--amb-panel-bg)'
          : 'var(--amb-panel-surface)',
        color: disabled ? 'var(--amb-panel-muted)' : 'var(--amb-panel-text)',
        fontSize: compact ? '12px' : '13px',
        fontWeight: 800,
        cursor: disabled ? 'not-allowed' : 'pointer',
        touchAction: 'manipulation',
        flexShrink: 0,
        padding: actionDisplayLabel.length > 1 ? '0 10px' : '0',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        opacity: disabled ? 0.58 : 1,
      }}
    >
      {actionDisplayLabel}
    </AmbientButton>
  );
}
