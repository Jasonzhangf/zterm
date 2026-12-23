// @policy-table
import {
  useCallback,
  useRef,
  type PointerEvent,
  type SyntheticEvent,
  type TouchEvent,
} from 'react';
import {
  COPY_LONG_PRESS_DELAY_MS,
  hasCopyLongPressMovedTooFar,
} from './terminal-copy-gesture';

export interface UseTerminalCopyLongPressOptions {
  sessionId: string | null;
  copyModeActive: boolean;
  copyStartRowIndex: number | null;
  copyEndRowIndex: number | null;
  copyPreviewRowIndex: number | null;
  onLongPressRow?: (sessionId: string, rowIndex: number, clientX: number, clientY: number) => void;
  onCopySelectionDismiss?: () => void;
}

/**
 * Single owner for terminal copy-mode long-press pointer/touch gesture detection
 * and native browser copy menu suppression.
 */
export function useTerminalCopyLongPress({
  sessionId,
  copyModeActive,
  copyStartRowIndex,
  copyEndRowIndex,
  copyPreviewRowIndex,
  onLongPressRow,
  onCopySelectionDismiss,
}: UseTerminalCopyLongPressOptions) {
  const longPressTimerRef = useRef<number | null>(null);
  const longPressStartRef = useRef<{
    x: number;
    y: number;
    rowIndex: number;
  } | null>(null);

  const cancelCopyLongPress = useCallback(() => {
    ((longPressTimerRef.current !== null) ? (() => {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    })() : undefined);
    longPressStartRef.current = null;
  }, []);

  const startCopyLongPress = useCallback(
    (event: PointerEvent<HTMLDivElement>, rowIndex: number) => {
return (!copyModeActive || !sessionId || !onLongPressRow) ? (() => {
        return;
      })() : (() => {
cancelCopyLongPress();
longPressStartRef.current = {
        x: event.clientX,
        y: event.clientY,
        rowIndex,
      };
longPressTimerRef.current = window.setTimeout(() => {
longPressTimerRef.current = null;
const start = longPressStartRef.current;
longPressStartRef.current = null;
return (!start) ? (() => {
          return;
        })() : (() => {
onLongPressRow(sessionId, start.rowIndex, start.x, start.y);
})();
}, COPY_LONG_PRESS_DELAY_MS);
})();
},
    [cancelCopyLongPress, copyModeActive, onLongPressRow, sessionId],
  );

  const handleCopyLongPressMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
const start = longPressStartRef.current;
return (!start) ? (() => {
        return;
      })() : (() => {
((hasCopyLongPressMovedTooFar(start, event.clientX, event.clientY)) ? (() => {
        cancelCopyLongPress();
      })() : undefined);
})();
},
    [cancelCopyLongPress],
  );

  const startCopyLongPressTouch = useCallback(
    (event: TouchEvent<HTMLDivElement>, rowIndex: number) => {
return (!copyModeActive || !sessionId || !onLongPressRow) ? (() => {
        return;
      })() : (() => {
cancelCopyLongPress();
const touch = event.touches[0] ?? event.changedTouches[0];
return (!touch) ? (() => {
        return;
      })() : (() => {
longPressStartRef.current = {
        x: touch.clientX,
        y: touch.clientY,
        rowIndex,
      };
longPressTimerRef.current = window.setTimeout(() => {
longPressTimerRef.current = null;
const start = longPressStartRef.current;
longPressStartRef.current = null;
return (!start) ? (() => {
          return;
        })() : (() => {
onLongPressRow(sessionId, start.rowIndex, start.x, start.y);
})();
}, COPY_LONG_PRESS_DELAY_MS);
})();
})();
},
    [cancelCopyLongPress, copyModeActive, onLongPressRow, sessionId],
  );

  const handleCopyLongPressTouchMove = useCallback(
    (event: TouchEvent<HTMLDivElement>) => {
const start = longPressStartRef.current;
const touch = event.touches[0];
return (!start || !touch) ? (() => {
        return;
      })() : (() => {
((hasCopyLongPressMovedTooFar(start, touch.clientX, touch.clientY)) ? (() => {
        cancelCopyLongPress();
      })() : undefined);
})();
},
    [cancelCopyLongPress],
  );

  /**
   * pointerup/touchend 短按取消：若本次按下未达长按阈值（timer 仍活跃）且
   * 当前已有选择高亮或菜单弹出，则取消整个 copy selection（含菜单）。
   * 长按（timer 已触发并清空）不取消——弹菜单/重新选择语义不变。
   */
  const handleCopyRowPointerUp = useCallback(() => {
    const timerWasActive = longPressTimerRef.current !== null;
    cancelCopyLongPress();
    ((timerWasActive &&
      (copyStartRowIndex !== null || copyEndRowIndex !== null || copyPreviewRowIndex !== null) &&
      onCopySelectionDismiss) ? (() => {
      onCopySelectionDismiss();
    })() : undefined);
  }, [
    cancelCopyLongPress,
    copyEndRowIndex,
    copyPreviewRowIndex,
    copyStartRowIndex,
    onCopySelectionDismiss,
  ]);

  const suppressNativeCopyMenu = useCallback((event: SyntheticEvent<HTMLElement>) => {
return (!copyModeActive) ? (() => {
      return;
    })() : (() => {
event.preventDefault();
event.stopPropagation();
})();
}, [copyModeActive]);

  return {
    cancelCopyLongPress,
    startCopyLongPress,
    handleCopyLongPressMove,
    startCopyLongPressTouch,
    handleCopyLongPressTouchMove,
    handleCopyRowPointerUp,
    suppressNativeCopyMenu,
  };
}
