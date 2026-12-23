// @policy-table
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';
import {
  SHARED_DRAG_SUPPRESS_CLICK_MS,
  useIndependentFloatingEntryPosition,
  useSharedDraggableDrag,
} from './draggable-bubble-shared';
import {
  FLOATING_ENTRY_TOP_MARGIN_PX,
  FLOATING_ENTRY_VIEWPORT_MARGIN_PX,
  FLOATING_OVERLAY_MAX_WIDTH_PX,
  FLOATING_OVERLAY_MIN_WIDTH_PX,
  FLOATING_OVERLAY_TOOLBAR_ESTIMATE_PX,
  FLOATING_OVERLAY_TOP_SAFE_MARGIN_PX,
  FLOATING_OVERLAY_VIEWPORT_MARGIN_PX,
  REMOTE_WINDOW_FLOATING_BOTTOM_BASE_PX,
  type FloatingResizeAnchor,
} from './remote-window-overlay-constants';
import {
  readStoredBrowserEntryPosition,
  readStoredEntryPosition,
  writeStoredBrowserEntryPosition,
  writeStoredEntryPosition,
  type FloatingEntryPosition,
} from './remote-window-overlay-storage';
import {
  clampFloatingOffset,
  clampNumber,
  resolveFloatingOverlayClampBounds,
  resolveRemoteWindowDisplaySourceSize,
  type FloatingOverlayOffset,
  type FloatingOverlayResize,
  type SurfaceSize,
} from './remote-window-overlay-helpers';

export interface UseRemoteWindowFloatingGeometryOptions {
  state: RemoteWindowOverlayState;
  bottomInsetPx: number;
  receiverFrameSize: SurfaceSize | null;
  focusedWindowSlotRef: MutableRefObject<Parameters<typeof resolveRemoteWindowDisplaySourceSize>[2]>;
  pipActive?: boolean;
}

export function useRemoteWindowFloatingGeometry({
  state,
  bottomInsetPx,
  receiverFrameSize,
  focusedWindowSlotRef,
  pipActive = false,
}: UseRemoteWindowFloatingGeometryOptions) {
  const pipActiveRef = useRef(pipActive);
  pipActiveRef.current = pipActive;
  const isPipWindowActive = useCallback(
    () => pipActiveRef.current || (typeof window !== 'undefined' && Boolean((window as unknown as { __ztermPipActive?: boolean }).__ztermPipActive)),
    [],
  );
  const [floatingOffset, setFloatingOffsetState] = useState<FloatingOverlayOffset>({ x: 0, y: 0 });
  const [floatingOverlayWidthPx, setFloatingOverlayWidthPxState] = useState<number | null>(null);
  const [entryOffset, setEntryOffsetState] = useState<FloatingEntryPosition>(() => readStoredEntryPosition());
  const floatingOffsetRef = useRef(floatingOffset);
  const floatingOverlayWidthPxRef = useRef(floatingOverlayWidthPx);
  const entryOffsetRef = useRef(entryOffset);
  const suppressEntryClickRef = useRef(false);
  const suppressBrowserEntryClickRef = useRef(false);
  const entryButtonRef = useRef<HTMLButtonElement | null>(null);
  const floatingOverlayRef = useRef<HTMLDivElement | null>(null);
  const floatingResizeRef = useRef<FloatingOverlayResize | null>(null);

  const setFloatingOffset = useCallback((next: FloatingOverlayOffset) => {
    floatingOffsetRef.current = next;
    setFloatingOffsetState(next);
  }, []);

  const setFloatingOverlayWidthPx = useCallback((next: number | null) => {
    floatingOverlayWidthPxRef.current = next;
    setFloatingOverlayWidthPxState(next);
  }, []);

  const setEntryOffset = useCallback((next: FloatingEntryPosition) => {
    entryOffsetRef.current = next;
    setEntryOffsetState(next);
    writeStoredEntryPosition(next);
  }, []);

  const clearFloatingResize = useCallback(() => {
    floatingResizeRef.current = null;
  }, []);

  const [quickBarExpanded, setQuickBarExpanded] = useState(true);
  const suppressQuickBarPillClickRef = useRef(false);
  const [quickBarPillOffset, setQuickBarPillOffset] = useState<FloatingEntryPosition>({ x: 14, y: 12 });
  const quickBarPill = useIndependentFloatingEntryPosition(
    quickBarPillOffset,
    setQuickBarPillOffset,
    () => {
      suppressQuickBarPillClickRef.current = true;
    },
    () => {
      suppressQuickBarPillClickRef.current = true;
      window.setTimeout(() => {
        suppressQuickBarPillClickRef.current = false;
      }, SHARED_DRAG_SUPPRESS_CLICK_MS);
    },
  );
  const browserEntry = useIndependentFloatingEntryPosition(
    readStoredBrowserEntryPosition(),
    writeStoredBrowserEntryPosition,
    () => {
      suppressBrowserEntryClickRef.current = true;
    },
    () => {
      suppressBrowserEntryClickRef.current = true;
      window.setTimeout(() => {
        suppressBrowserEntryClickRef.current = false;
      }, SHARED_DRAG_SUPPRESS_CLICK_MS);
    },
  );
  const browserEntryOffset = browserEntry.position;
  const browserEntryButtonRef = browserEntry.buttonRef;
  const browserEntryDragHandlers = browserEntry.handlers;

  const floatingDragInitialRef = useRef<{ left: number; top: number } | null>(null);
  const floatingDragHandlers = useSharedDraggableDrag({
    getRect: () => {
return (state.phase !== 'targetLocked' || state.mode !== 'floating') ? (() => {
        return null;
      })() : (() => {
const overlay = floatingOverlayRef.current;
return (!overlay) ? (() => {
        return null;
      })() : (() => {
const rect = overlay.getBoundingClientRect();
const offset = floatingOffsetRef.current;
floatingDragInitialRef.current = { left: rect.left - offset.x, top: rect.top - offset.y };
return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
})();
})();
},
    clampPosition: (x, y, width, height) => {
const initial = floatingDragInitialRef.current;
return (!initial) ? (() => {
        return { x: floatingOffsetRef.current.x, y: floatingOffsetRef.current.y };
      })() : (() => {
const bounds = resolveFloatingOverlayClampBounds({
        viewportFallback: { width: window.innerWidth || 0, height: window.innerHeight || 0 },
        container: floatingOverlayRef.current?.parentElement?.getBoundingClientRect(),
        overlay: { width, height },
        margin: FLOATING_OVERLAY_VIEWPORT_MARGIN_PX,
        topSafeMargin: FLOATING_OVERLAY_TOP_SAFE_MARGIN_PX,
      });
return {
        x: clampFloatingOffset(x, bounds.minLeft, bounds.maxLeft) - initial.left,
        y: clampFloatingOffset(y, bounds.minTop, bounds.maxTop) - initial.top,
      };
})();
},
    onPositionChange: (position) => setFloatingOffset(position),
    onDragActive: () => {},
    onDragFinished: () => {},
  });

  const entryDragHandlers = useSharedDraggableDrag({
    getRect: () => {
const button = entryButtonRef.current;
return (!button) ? (() => {
        return null;
      })() : (() => {
const rect = button.getBoundingClientRect();
return { left: rect.left, top: rect.top, width: rect.width || 44, height: rect.height || 44 };
})();
},
    clampPosition: (x, y, width, height) => {
      const viewportWidth = Math.max(
        width + FLOATING_ENTRY_VIEWPORT_MARGIN_PX * 2,
        Math.round(window.visualViewport?.width || window.innerWidth || 0),
      );
      const viewportHeight = Math.max(
        height + FLOATING_ENTRY_VIEWPORT_MARGIN_PX * 2,
        Math.round(window.visualViewport?.height || window.innerHeight || 0),
      );
      return {
        x: clampFloatingOffset(
          x,
          FLOATING_ENTRY_VIEWPORT_MARGIN_PX,
          Math.max(FLOATING_ENTRY_VIEWPORT_MARGIN_PX, viewportWidth - width - FLOATING_ENTRY_VIEWPORT_MARGIN_PX),
        ),
        y: clampFloatingOffset(
          y,
          FLOATING_ENTRY_TOP_MARGIN_PX,
          Math.max(FLOATING_ENTRY_TOP_MARGIN_PX, viewportHeight - height - FLOATING_ENTRY_TOP_MARGIN_PX),
        ),
      };
    },
    onPositionChange: (position) => setEntryOffset(position),
    onDragActive: () => {
      suppressEntryClickRef.current = true;
    },
    onDragFinished: () => {
      suppressEntryClickRef.current = true;
      window.setTimeout(() => {
        suppressEntryClickRef.current = false;
      }, SHARED_DRAG_SUPPRESS_CLICK_MS);
    },
  });

  useEffect(() => {
return (typeof window === 'undefined') ? (() => {
      return;
    })() : (() => {
const rescueEntryPosition = () => {
return (isPipWindowActive()) ? (() => {
        return;
      })() : (() => {
const current = entryOffsetRef.current;
return (current.x === null || current.y === null) ? (() => {
        return;
      })() : (() => {
const width = 44;
const height = 44;
const viewportWidth = Math.max(
        width + FLOATING_ENTRY_VIEWPORT_MARGIN_PX * 2,
        Math.round(window.visualViewport?.width || window.innerWidth || 0),
      );
const viewportHeight = Math.max(
        height + FLOATING_ENTRY_VIEWPORT_MARGIN_PX * 2,
        Math.round(window.visualViewport?.height || window.innerHeight || 0),
      );
const clamped = {
        x: clampFloatingOffset(
          current.x,
          FLOATING_ENTRY_VIEWPORT_MARGIN_PX,
          Math.max(FLOATING_ENTRY_VIEWPORT_MARGIN_PX, viewportWidth - width - FLOATING_ENTRY_VIEWPORT_MARGIN_PX),
        ),
        y: clampFloatingOffset(
          current.y,
          FLOATING_ENTRY_TOP_MARGIN_PX,
          Math.max(FLOATING_ENTRY_TOP_MARGIN_PX, viewportHeight - height - FLOATING_ENTRY_TOP_MARGIN_PX),
        ),
      };
((clamped.x !== current.x || clamped.y !== current.y) ? (() => {
        setEntryOffset(clamped);
      })() : undefined);
})();
})();
};
window.addEventListener('resize', rescueEntryPosition);
window.addEventListener('orientationchange', rescueEntryPosition);
return () => {
      window.removeEventListener('resize', rescueEntryPosition);
      window.removeEventListener('orientationchange', rescueEntryPosition);
    };
})();
}, [setEntryOffset]);

  const resolveFloatingOverlayResizeBounds = useCallback(
    (
      rect: { left: number; right: number; bottom: number; width: number },
      source: { width: number; height: number },
      anchor: FloatingResizeAnchor,
    ) => {
      const viewportWidth = Math.round(window.visualViewport?.width || window.innerWidth || 0);
      const viewportHeight = Math.round(window.visualViewport?.height || window.innerHeight || 0);
      const bottomReserve = REMOTE_WINDOW_FLOATING_BOTTOM_BASE_PX + Math.max(0, bottomInsetPx);
      const aspectRatio = Math.max(0.2, Math.min(5, source.width / Math.max(1, source.height)));
      const maxByHorizontalPosition = anchor === 'right-bottom'
        ? viewportWidth - FLOATING_OVERLAY_VIEWPORT_MARGIN_PX - rect.left
        : rect.right - FLOATING_OVERLAY_VIEWPORT_MARGIN_PX;
      const maxByWidth = Math.max(
        FLOATING_OVERLAY_MIN_WIDTH_PX,
        Math.min(
          viewportWidth - FLOATING_OVERLAY_VIEWPORT_MARGIN_PX * 2,
          maxByHorizontalPosition,
        ),
      );
      const maxByHeight = Math.max(
        FLOATING_OVERLAY_MIN_WIDTH_PX,
        (viewportHeight - bottomReserve - FLOATING_OVERLAY_VIEWPORT_MARGIN_PX - FLOATING_OVERLAY_TOOLBAR_ESTIMATE_PX) * aspectRatio,
      );
      const maxByReachableToolbar = Math.max(
        FLOATING_OVERLAY_MIN_WIDTH_PX,
        (rect.bottom - FLOATING_OVERLAY_VIEWPORT_MARGIN_PX - FLOATING_OVERLAY_TOOLBAR_ESTIMATE_PX) * aspectRatio,
      );
      const maxWidth = Math.max(
        FLOATING_OVERLAY_MIN_WIDTH_PX,
        Math.min(FLOATING_OVERLAY_MAX_WIDTH_PX, maxByWidth, maxByHeight, maxByReachableToolbar),
      );
      return {
        aspectRatio,
        minWidth: Math.min(maxWidth, FLOATING_OVERLAY_MIN_WIDTH_PX),
        maxWidth,
      };
    },
    [bottomInsetPx],
  );

  const clampFloatingOverlayOffsetToViewport = useCallback(() => {
return (isPipWindowActive()) ? (() => {
      return;
    })() : (() => {
const overlay = floatingOverlayRef.current;
return (!overlay) ? (() => {
      return;
    })() : (() => {
const rect = overlay.getBoundingClientRect();
return (rect.width <= 0 || rect.height <= 0) ? (() => {
      return;
    })() : (() => {
const bounds = resolveFloatingOverlayClampBounds({
      viewportFallback: { width: window.innerWidth || rect.width, height: window.innerHeight || rect.height },
      container: overlay.parentElement?.getBoundingClientRect(),
      overlay: { width: rect.width, height: rect.height },
      margin: FLOATING_OVERLAY_VIEWPORT_MARGIN_PX,
      topSafeMargin: FLOATING_OVERLAY_TOP_SAFE_MARGIN_PX,
    });
const clampedLeft = clampFloatingOffset(rect.left, bounds.minLeft, bounds.maxLeft);
const clampedTop = clampFloatingOffset(rect.top, bounds.minTop, bounds.maxTop);
return (Math.abs(clampedLeft - rect.left) < 0.5 && Math.abs(clampedTop - rect.top) < 0.5) ? (() => {
      return;
    })() : (() => {
setFloatingOffset({
      x: floatingOffsetRef.current.x + clampedLeft - rect.left,
      y: floatingOffsetRef.current.y + clampedTop - rect.top,
    });
})();
})();
})();
})();
}, [setFloatingOffset]);

  useLayoutEffect(() => {
return (pipActive || state.phase !== 'targetLocked' || state.mode !== 'floating') ? (() => {
      return;
    })() : (() => {
clampFloatingOverlayOffsetToViewport();
})();
}, [
    bottomInsetPx,
    clampFloatingOverlayOffsetToViewport,
    floatingOverlayWidthPx,
    pipActive,
    receiverFrameSize,
    state,
  ]);

  const wasPipActiveRef = useRef(pipActive);
  const lockedModeForPip = state.phase === 'targetLocked' ? state.mode : null;
  useEffect(() => {
const exitedPip = wasPipActiveRef.current && !pipActive;
wasPipActiveRef.current = pipActive;
return (!exitedPip || typeof window === 'undefined') ? (() => {
      return undefined;
    })() : (() => {
const rafId = window.requestAnimationFrame(() => {
      ((state.phase === 'targetLocked' && lockedModeForPip === 'floating') ? (() => {
        clampFloatingOverlayOffsetToViewport();
      })() : undefined);
    });
const timerId = window.setTimeout(() => {
      ((state.phase === 'targetLocked' && lockedModeForPip === 'floating') ? (() => {
        clampFloatingOverlayOffsetToViewport();
      })() : undefined);
    }, 180);
return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(timerId);
    };
})();
}, [clampFloatingOverlayOffsetToViewport, lockedModeForPip, pipActive, state.phase]);

  const updateFloatingResizeFromPointer = useCallback(
    (pointerId: number, clientX: number, clientY: number) => {
const resize = floatingResizeRef.current;
return (!resize || resize.pointerId !== pointerId) ? (() => {
        return false;
      })() : (() => {
const horizontalDelta = resize.anchor === 'right-bottom'
        ? clientX - resize.startClientX
        : resize.startClientX - clientX;
const verticalDelta = (clientY - resize.startClientY) * resize.aspectRatio;
const widthDelta = Math.abs(verticalDelta) > Math.abs(horizontalDelta)
        ? verticalDelta
        : horizontalDelta;
const nextWidth = Math.round(
        clampNumber(resize.startWidth + widthDelta, resize.minWidth, resize.maxWidth),
      );
setFloatingOverlayWidthPx(nextWidth);
((resize.anchor === 'right-bottom') ? (() => {
        setFloatingOffset({
          ...resize.startOffset,
          x: resize.startOffset.x + nextWidth - resize.startWidth,
        });
      })() : undefined);
return true;
})();
},
    [setFloatingOffset, setFloatingOverlayWidthPx],
  );

  const finishFloatingResize = useCallback((pointerId: number) => {
const resize = floatingResizeRef.current;
return (!resize || resize.pointerId !== pointerId) ? (() => {
      return false;
    })() : (() => {
floatingResizeRef.current = null;
try {
      resize.captureElement?.releasePointerCapture?.(pointerId);
    } catch (error) {
      console.warn('[RemoteWindowOverlay] remote window overlay resize pointer release failed:', error);
    }
return true;
})();
}, []);

  const handleFloatingResizeStart = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, anchor: FloatingResizeAnchor) => {
return (state.phase !== 'targetLocked'
        || state.mode !== 'floating'
        || (event.pointerType === 'mouse' && event.button !== 0)) ? (() => {
        return;
      })() : (() => {
const overlay = floatingOverlayRef.current;
return (!overlay) ? (() => {
        return;
      })() : (() => {
const rect = overlay.getBoundingClientRect();
const displaySourceSize = resolveRemoteWindowDisplaySourceSize(
        state.target,
        receiverFrameSize,
        focusedWindowSlotRef.current,
      );
const currentWidth = Math.max(
        FLOATING_OVERLAY_MIN_WIDTH_PX,
        Math.round(floatingOverlayWidthPxRef.current || rect.width || FLOATING_OVERLAY_MIN_WIDTH_PX),
      );
const resizeBounds = resolveFloatingOverlayResizeBounds(rect, displaySourceSize, anchor);
try {
        event.currentTarget.setPointerCapture?.(event.pointerId);
      } catch (error) {
        console.warn('[RemoteWindowOverlay] remote window overlay resize pointer capture failed:', error);
      }
floatingResizeRef.current = {
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startWidth: clampNumber(currentWidth, resizeBounds.minWidth, resizeBounds.maxWidth),
        startOffset: floatingOffsetRef.current,
        minWidth: resizeBounds.minWidth,
        maxWidth: resizeBounds.maxWidth,
        aspectRatio: resizeBounds.aspectRatio,
        anchor,
        captureElement: event.currentTarget,
      };
event.preventDefault();
event.stopPropagation();
})();
})();
},
    [focusedWindowSlotRef, receiverFrameSize, resolveFloatingOverlayResizeBounds, state],
  );

  const handleFloatingResizeMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
return (!updateFloatingResizeFromPointer(event.pointerId, event.clientX, event.clientY)) ? (() => {
        return;
      })() : (() => {
event.preventDefault();
event.stopPropagation();
})();
},
    [updateFloatingResizeFromPointer],
  );

  const handleFloatingResizeEnd = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
return (!finishFloatingResize(event.pointerId)) ? (() => {
        return;
      })() : (() => {
event.preventDefault();
event.stopPropagation();
})();
},
    [finishFloatingResize],
  );

  useEffect(() => {
    const handlePointerMove = (event: PointerEvent) => {
      ((updateFloatingResizeFromPointer(event.pointerId, event.clientX, event.clientY)) ? (() => {
        event.preventDefault();
      })() : undefined);
    };
    const handlePointerEnd = (event: PointerEvent) => {
      finishFloatingResize(event.pointerId);
    };
    window.addEventListener('pointermove', handlePointerMove, { passive: false });
    window.addEventListener('pointerup', handlePointerEnd);
    window.addEventListener('pointercancel', handlePointerEnd);
    return () => {
      floatingResizeRef.current = null;
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerEnd);
      window.removeEventListener('pointercancel', handlePointerEnd);
    };
  }, [finishFloatingResize, updateFloatingResizeFromPointer]);

  return {
    floatingOffset,
    setFloatingOffset,
    floatingOverlayWidthPx,
    setFloatingOverlayWidthPx,
    entryOffset,
    suppressEntryClickRef,
    suppressBrowserEntryClickRef,
    entryButtonRef,
    floatingOverlayRef,
    quickBarExpanded,
    setQuickBarExpanded,
    suppressQuickBarPillClickRef,
    quickBarPill,
    browserEntryOffset,
    browserEntryButtonRef,
    browserEntryDragHandlers,
    floatingDragHandlers,
    entryDragHandlers,
    clearFloatingResize,
    handleFloatingResizeStart,
    handleFloatingResizeMove,
    handleFloatingResizeEnd,
  };
}
