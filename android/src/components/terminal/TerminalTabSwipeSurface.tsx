// @policy-table
import { memo, useCallback, useRef, type ReactNode } from 'react';
import { TERMINAL_DRAWER_EDGE_SWIPE_START_PX } from '@zterm/shared';
import {
  beginTerminalTabSwipeGesture,
  createTerminalTabSwipeGestureState,
  resolveTerminalTabSwipeDirection,
  updateTerminalTabSwipeGesture,
} from '../../lib/terminal-tab-swipe-gesture';

export const TerminalTabSwipeSurface = memo(function TerminalTabSwipeSurface({
  sessionId,
  active,
  enabled,
  allowedStartEdge = 'both',
  allowedDirections = 'both',
  onSwipeTab,
  children,
}: {
  sessionId: string;
  active: boolean;
  enabled: boolean;
  allowedStartEdge?: 'both' | 'left';
  allowedDirections?: 'both' | 'previous' | 'next';
  onSwipeTab?: ((sessionId: string, direction: 'previous' | 'next') => void) | null;
  children: ReactNode;
}) {
  const gestureRef = useRef(createTerminalTabSwipeGestureState());

  const resetGesture = useCallback(() => {
    gestureRef.current = createTerminalTabSwipeGestureState();
  }, []);

  const swipeEnabled = active && enabled && Boolean(onSwipeTab);
  const isEdgeSwipeStart = (clientX: number) => {
return (typeof window === 'undefined') ? (() => {
      return clientX <= TERMINAL_DRAWER_EDGE_SWIPE_START_PX;
    })() : (() => {
const viewportWidth = window.visualViewport?.width || window.innerWidth || 0;
return (clientX <= TERMINAL_DRAWER_EDGE_SWIPE_START_PX) ? (() => {
      return true;
    })() : (() => {
return (
      allowedStartEdge === 'both' &&
      viewportWidth > 0 &&
      clientX >= viewportWidth - TERMINAL_DRAWER_EDGE_SWIPE_START_PX
    );
})();
})();
};

  return (
    <div
      data-testid={`terminal-swipe-surface-${sessionId}`}
      data-swipe-enabled={swipeEnabled ? 'true' : 'false'}
      onTouchStart={(event) => {
return (!swipeEnabled || event.touches.length !== 1) ? (() => {
          resetGesture();
          return;
        })() : (() => {
const touch = event.touches[0];
return (!isEdgeSwipeStart(touch.clientX)) ? (() => {
          resetGesture();
          return;
        })() : (() => {
gestureRef.current = beginTerminalTabSwipeGesture(touch.clientX, touch.clientY);
})();
})();
}}
      onTouchMove={(event) => {
return (!swipeEnabled || event.touches.length !== 1) ? (() => {
          return;
        })() : (() => {
gestureRef.current = updateTerminalTabSwipeGesture(
          gestureRef.current,
          event.touches[0].clientX,
          event.touches[0].clientY,
        );
((gestureRef.current.axis === 'horizontal') ? (() => {
          event.preventDefault();
        })() : undefined);
})();
}}
      onTouchEnd={() => {
const direction = swipeEnabled ? resolveTerminalTabSwipeDirection(gestureRef.current) : null;
resetGesture();
return (!direction) ? (() => {
          return;
        })() : (allowedDirections !== 'both' && direction !== allowedDirections) ? (() => {
          return;
        })() : (() => {
onSwipeTab?.(sessionId, direction);
})();
}}
      onTouchCancel={resetGesture}
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        width: '100%',
        height: '100%',
        minHeight: 0,
        position: 'relative',
        touchAction: swipeEnabled ? 'pan-y' : 'pan-x pan-y',
      }}
    >
      {children}
    </div>
  );
});
