// @policy-table
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import {
  VIRTUAL_CONTROL_LAYOUT_PROFILE_TABLE,
  VIRTUAL_CONTROL_MODIFIER_KEY_TABLE,
  VIRTUAL_CONTROL_OPACITY_TABLE,
  VIRTUAL_MOUSE_IDLE_SHRINK_MS,
  applyVirtualControlLayoutProfile,
  moveVirtualControlWidget,
  readRemoteWindowGameMode,
  readRemoteWindowKeyboardMode,
  readSharedVirtualControlsState,
  remoteVirtualControlsCommandChannel,
  remoteVirtualControlsEditingSignalChannel,
  remoteVirtualControlsSignalChannel,
  removeVirtualControlWidget,
  resetDefaultVirtualControls,
  resolveVirtualControlDragMode,
  resolveVirtualControlModifier,
  resolveVirtualControlTapAction,
  setVirtualControlsOpacityMode,
  setVirtualControlsVisible,
  toggleVirtualControlCollapsed,
  virtualControlsNeedCursor,
  writeSharedVirtualControlsState,
  type VirtualControlKeySpec,
  type VirtualControlModifierKind,
  type VirtualControlOpacityMode,
  type VirtualControlWidget,
  type VirtualControlsMenuCommand,
  type VirtualControlsState,
} from '@zterm/shared';
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';
import {
  buildRemoteWindowKeyInputEventsFromSequence,
  buildRemoteWindowTextInputEvents,
} from '../../lib/remote-window-input-mapping';
import {
  REMOTE_WINDOW_LONG_PRESS_MS,
  REMOTE_WINDOW_TOUCH_DRAG_HOLD_MS,
  type RemoteWindowTouchSurfaceGeometry,
} from '../../lib/remote-window-touch-action-runtime';
import type { RemoteWindowInputEventPayload } from '../../lib/types';
import { RemoteWindowVirtualControlPickerModal } from './RemoteWindowVirtualControlPickerModal';
import {
  RemoteWindowVirtualControlWidgetItem,
  type LatchedModifiers,
} from './RemoteWindowVirtualControlWidgets';
import {
  alignVirtualCursorNearMouse,
  buildVirtualMouseClickEvent,
  buildVirtualMouseMoveEvent,
  buildVirtualMousePointerEvent,
  buildVirtualMouseScrollEvent,
  type VirtualMousePosition,
} from './remote-window-virtual-mouse';

export interface RemoteWindowVirtualControlsOverlayProps {
  /** Whether a remote window stream currently allows the virtual space layer. */
  active?: boolean;
  virtualMousePosRef: MutableRefObject<VirtualMousePosition>;
  setVirtualMousePos: (pos: VirtualMousePosition) => void;
  resolveSurfaceInputGeometry: () => RemoteWindowTouchSurfaceGeometry | null;
  emitRemoteWindowActionInput: (
    event: RemoteWindowInputEventPayload['event'],
    lane?: 'reliable' | 'continuous',
  ) => void;
  publishRemoteWindowInputContext: () => void;
  /** Optional key that triggers re-anchoring the expanded virtual mouse tip when zoom/pan/target changes. */
  viewportSyncKey?: string;
  /** Current manual upward canvas lift offset in px (0 when at rest). */
  canvasLiftPx?: number;
  /** Adjusts fullscreen canvas panY incrementally (negative lifts canvas upward). */
  onLiftCanvasBy?: (deltaPanY: number) => void;
  /** Commits any queued incremental canvas lift adjustment. */
  onCommitCanvasLift?: () => void;
  /** Toggles manual upward canvas lift on/off. */
  onToggleCanvasLift?: () => void;
  /** Optional portal target; defaults to document.body for independent top-level layering.
   * Pass null to render inline as an absolute layer inside the nearest positioned container. */
  portalContainer?: HTMLElement | null;
}

const LONG_PRESS_MOVE_MS = 420;
const SHORT_DRAG_THRESHOLD_PX = 6;
const LONG_PRESS_CANCEL_PX = 8;

export type VirtualControlsCommandAction =
  | 'hide-overlay'
  | 'show-overlay'
  | 'show-and-enter-edit'
  | 'toggle-edit'
  | 'open-picker'
  | 'toggle-opacity';

interface VirtualControlsCommandRow {
  readonly command: VirtualControlsMenuCommand;
  readonly currentlyVisible: boolean | undefined;
  readonly action: VirtualControlsCommandAction;
  readonly ensureVisible: boolean;
  readonly forceEdit: boolean | undefined;
  readonly forcePicker: boolean | undefined;
  readonly clearEditingWidgetId: boolean;
}

// @table:objects module=remote_window_virtual_controls_overlay
export const VIRTUAL_CONTROLS_COMMAND_OBJECTS = Object.freeze([
  { object: 'VirtualControlsCommandPolicy', idField: 'command', authorityStore: 'RemoteWindowVirtualControlsOverlay', derivedViews: 'virtualControlsState', owner: 'remote_window_virtual_controls_overlay', stateful: false },
]);

// @table:decisions id=remote_window_virtual_controls_overlay.virtual_controls_command_table module=remote_window_virtual_controls_overlay object=VirtualControlsCommandPolicy
export const VIRTUAL_CONTROLS_COMMAND_TABLE: readonly VirtualControlsCommandRow[] = Object.freeze([
  { command: 'toggle-visible', currentlyVisible: true, action: 'hide-overlay', ensureVisible: false, forceEdit: false, forcePicker: false, clearEditingWidgetId: false },
  { command: 'toggle-visible', currentlyVisible: false, action: 'show-overlay', ensureVisible: true, forceEdit: undefined, forcePicker: undefined, clearEditingWidgetId: false },
  { command: 'toggle-edit', currentlyVisible: false, action: 'show-and-enter-edit', ensureVisible: true, forceEdit: true, forcePicker: undefined, clearEditingWidgetId: false },
  { command: 'toggle-edit', currentlyVisible: true, action: 'toggle-edit', ensureVisible: false, forceEdit: undefined, forcePicker: undefined, clearEditingWidgetId: false },
  { command: 'open-picker', currentlyVisible: false, action: 'open-picker', ensureVisible: true, forceEdit: true, forcePicker: true, clearEditingWidgetId: true },
  { command: 'open-picker', currentlyVisible: true, action: 'open-picker', ensureVisible: false, forceEdit: true, forcePicker: true, clearEditingWidgetId: true },
  { command: 'toggle-opacity', currentlyVisible: undefined, action: 'toggle-opacity', ensureVisible: false, forceEdit: undefined, forcePicker: undefined, clearEditingWidgetId: false },
]);

export function decideVirtualControlsCommand(input: {
  readonly command: VirtualControlsMenuCommand;
  readonly currentlyVisible: boolean;
  readonly opacityMode: VirtualControlOpacityMode;
}): {
  readonly action: VirtualControlsCommandAction;
  readonly ensureVisible: boolean;
  readonly forceEdit: boolean | undefined;
  readonly forcePicker: boolean | undefined;
  readonly clearEditingWidgetId: boolean;
  readonly nextVisible: boolean | undefined;
  readonly nextOpacityMode: VirtualControlOpacityMode | undefined;
} {
  const row = decideWorkspaceExact(VIRTUAL_CONTROLS_COMMAND_TABLE, {
    command: input.command,
    currentlyVisible: input.currentlyVisible,
  });
  return {
    action: row.action,
    ensureVisible: row.ensureVisible,
    forceEdit: row.forceEdit,
    forcePicker: row.forcePicker,
    clearEditingWidgetId: row.clearEditingWidgetId,
    nextVisible:
      row.action === 'hide-overlay'
        ? false
        : row.ensureVisible
          ? true
          : undefined,
    nextOpacityMode:
      row.action === 'toggle-opacity'
        ? (input.opacityMode === 'standard' ? 'translucent' : 'standard')
        : undefined,
  };
}

function stopBubble(event: ReactPointerEvent<HTMLElement>) {
  event.stopPropagation();
}

function buildPanelGlass(panelAlpha: number): CSSProperties {
  return {
    background: `rgba(21, 28, 40, ${panelAlpha})`,
    border: '1px solid color-mix(in srgb, var(--zterm-panel-text, #f1f5f9) 24%, transparent)',
    color: 'var(--zterm-panel-text, #f1f5f9)',
    boxShadow: '0 6px 20px rgba(0, 0, 0, 0.35)',
  };
}

/** Internal state hook owned by the independent virtual space layer. */
export function useRemoteWindowVirtualControls() {
  const [state, setState] = useState<VirtualControlsState>(() => readSharedVirtualControlsState());
  useEffect(() => remoteVirtualControlsSignalChannel.subscribe(setState), []);
  const updateState = useCallback((next: VirtualControlsState) => {
    const written = writeSharedVirtualControlsState(next);
    setState(written);
  }, []);
  return {
    state,
    updateState,
    needsCursor: state.visible && virtualControlsNeedCursor(state),
  };
}

/** Read-only cursor requirement projection for the remote video stage. */
export function useVirtualControlsNeedsCursor(): boolean {
  const [needsCursor, setNeedsCursor] = useState<boolean>(() => {
    const initial = readSharedVirtualControlsState();
    return initial.visible && virtualControlsNeedCursor(initial);
  });
  useEffect(() => {
    return remoteVirtualControlsSignalChannel.subscribe((next) => {
      setNeedsCursor(next.visible && virtualControlsNeedCursor(next));
    });
  }, []);
  return needsCursor;
}

export type VirtualMouseEdgeLiftAction = 'lift-canvas-up' | 'lower-canvas-down' | 'none';

interface VirtualMouseEdgeLiftRow {
  readonly atBottomEdge: boolean;
  readonly atTopEdge: boolean;
  readonly stepDirection: 'down' | 'up' | 'idle';
  readonly isCanvasLifted: boolean | undefined;
  readonly action: VirtualMouseEdgeLiftAction;
}

// @table:decisions id=remote_window_virtual_controls_overlay.virtual_mouse_edge_lift_table module=remote_window_virtual_controls_overlay object=VirtualControlsCommandPolicy
export const VIRTUAL_MOUSE_EDGE_LIFT_TABLE: readonly VirtualMouseEdgeLiftRow[] = Object.freeze([
  { atBottomEdge: true, atTopEdge: false, stepDirection: 'down', isCanvasLifted: undefined, action: 'lift-canvas-up' },
  { atBottomEdge: false, atTopEdge: true, stepDirection: 'up', isCanvasLifted: true, action: 'lower-canvas-down' },
  { atBottomEdge: false, atTopEdge: true, stepDirection: 'up', isCanvasLifted: false, action: 'none' },
  { atBottomEdge: true, atTopEdge: false, stepDirection: 'up', isCanvasLifted: undefined, action: 'none' },
  { atBottomEdge: true, atTopEdge: false, stepDirection: 'idle', isCanvasLifted: undefined, action: 'none' },
  { atBottomEdge: false, atTopEdge: true, stepDirection: 'down', isCanvasLifted: undefined, action: 'none' },
  { atBottomEdge: false, atTopEdge: true, stepDirection: 'idle', isCanvasLifted: undefined, action: 'none' },
  { atBottomEdge: false, atTopEdge: false, stepDirection: 'down', isCanvasLifted: undefined, action: 'none' },
  { atBottomEdge: false, atTopEdge: false, stepDirection: 'up', isCanvasLifted: undefined, action: 'none' },
  { atBottomEdge: false, atTopEdge: false, stepDirection: 'idle', isCanvasLifted: undefined, action: 'none' },
]);

export function decideVirtualMouseEdgeLift(input: {
  readonly atBottomEdge: boolean;
  readonly atTopEdge: boolean;
  readonly stepDy: number;
  readonly isCanvasLifted: boolean;
}): VirtualMouseEdgeLiftAction {
  const stepDirection = input.stepDy > 0.5 ? 'down' : input.stepDy < -0.5 ? 'up' : 'idle';
  return decideWorkspaceExact(VIRTUAL_MOUSE_EDGE_LIFT_TABLE, {
    atBottomEdge: input.atBottomEdge,
    atTopEdge: input.atTopEdge,
    stepDirection,
    isCanvasLifted: input.isCanvasLifted,
  }).action;
}

/** Floating zoom/lift reset pill shown while fullscreen pinch-zoom or manual upward lift is active. */
export function RemoteWindowZoomResetPill({
  scale,
  manualLiftPx = 0,
  onReset,
}: {
  scale: number;
  manualLiftPx?: number;
  onReset: () => void;
}) {
const zoomed = scale > 1.01;
const lifted = manualLiftPx > 1;
return (!zoomed && !lifted) ? (() => { return null; })() : (() => {
return (
    <button
      type="button"
      data-testid="remote-window-zoom-reset-pill"
      aria-label={zoomed ? '重置画面缩放' : '复位画面上抬'}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={onReset}
      style={{
        position: 'absolute',
        top: 56,
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 135,
        padding: '5px 12px',
        borderRadius: 999,
        border: '1px solid var(--zterm-panel-border, rgba(255,255,255,0.22))',
        background: 'rgba(21, 28, 40, 0.9)',
        color: 'var(--zterm-panel-text, #f3f6fb)',
        fontSize: 12,
        fontWeight: 600,
        cursor: 'pointer',
        touchAction: 'manipulation',
      }}
    >
      {zoomed ? `${scale.toFixed(1)}× · 复位` : '画面已上抬 · 复位'}
    </button>
  );
})();
}

export function RemoteWindowVirtualControlsOverlay({
  active = true,
  virtualMousePosRef,
  setVirtualMousePos,
  resolveSurfaceInputGeometry,
  emitRemoteWindowActionInput,
  publishRemoteWindowInputContext,
  viewportSyncKey,
  canvasLiftPx = 0,
  onLiftCanvasBy,
  onCommitCanvasLift,
  onToggleCanvasLift,
  portalContainer,
}: RemoteWindowVirtualControlsOverlayProps) {
const { state, updateState } = useRemoteWindowVirtualControls();
const stateRef = useRef(state);
stateRef.current = state;
const canvasLiftPxRef = useRef(canvasLiftPx);
canvasLiftPxRef.current = canvasLiftPx;
const onLiftCanvasByRef = useRef(onLiftCanvasBy);
onLiftCanvasByRef.current = onLiftCanvasBy;
const onCommitCanvasLiftRef = useRef(onCommitCanvasLift);
onCommitCanvasLiftRef.current = onCommitCanvasLift;
const onToggleCanvasLiftRef = useRef(onToggleCanvasLift);
onToggleCanvasLiftRef.current = onToggleCanvasLift;
const [editing, setEditing] = useState(false);
const [activeDragWidgetId, setActiveDragWidgetId] = useState<string | null>(null);
const [quickActionWidgetId, setQuickActionWidgetId] = useState<string | null>(null);
const [mouseActivityNonce, setMouseActivityNonce] = useState(0);
const [pickerOpen, setPickerOpen] = useState(false);
const [editingWidgetId, setEditingWidgetId] = useState<string | null>(null);
const [dragLockActive, setDragLockActive] = useState(false);
const [longPressDragActive, setLongPressDragActive] = useState(false);
const dragLockActiveRef = useRef(dragLockActive);
dragLockActiveRef.current = dragLockActive;
const [latchedModifiers, setLatchedModifiers] = useState<LatchedModifiers>({
    ctrl: false,
    alt: false,
    shift: false,
    meta: false,
  });
const containerRef = useRef<HTMLDivElement | null>(null);
const suppressedTapUntilRef = useRef<Map<string, number>>(new Map());
const handledGestureNativeEventsRef = useRef<WeakSet<Event>>(new WeakSet());
const windowGestureCleanupRef = useRef<(() => void) | null>(null);
const widgetGestureRef = useRef<{
    pointerId: number;
    widgetId: string;
    dragMode: 'immediate-drag' | 'long-press-drag';
    isCollapsedMouseBall: boolean;
    isVirtualMouse: boolean;
    syncCursorWithMouse: boolean;
    allowLongPressDragSelection: boolean;
    longPressDragSelection: boolean;
    startAtMs: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    startCenterX: number | null;
    startCenterY: number | null;
    widgetXPct: number;
    widgetYPct: number;
    dragging: boolean;
    cancelledByMove: boolean;
    timerId: number | null;
    mouseDragHoldTimerId: number | null;
    wrapperEl: HTMLDivElement;
    rect: DOMRect | null;
  } | null>(null);
const resolveExpandedVirtualMouseCursorPos = useCallback((
    widget: VirtualControlWidget | null | undefined,
    geometry: RemoteWindowTouchSurfaceGeometry | null,
  ): VirtualMousePosition | null => {
return (!widget || widget.kind !== 'virtual-mouse' || widget.collapsed || !geometry) ? (() => {
      return null;
    })() : (() => {
const rect = containerRef.current?.getBoundingClientRect() ?? null;
return (!rect || rect.width <= 0 || rect.height <= 0) ? (() => {
      return null;
    })() : (() => {
return alignVirtualCursorNearMouse(
      rect.left + widget.xPct * rect.width,
      rect.top + widget.yPct * rect.height,
      geometry,
    );
})();
})();
}, []);
const syncCursorToExpandedMouse = useCallback((
    widget: VirtualControlWidget | null | undefined,
    emitMove = false,
    buttons = 0,
  ): VirtualMousePosition | null => {
const geometry = resolveSurfaceInputGeometry();
const nextPos = resolveExpandedVirtualMouseCursorPos(widget, geometry);
return (!nextPos || !geometry) ? (() => {
      return null;
    })() : (() => {
const prev = virtualMousePosRef.current;
((prev.normX !== nextPos.normX || prev.normY !== nextPos.normY) ? (() => {
      virtualMousePosRef.current = nextPos;
      setVirtualMousePos(nextPos);
    })() : undefined);
((emitMove) ? (() => {
      publishRemoteWindowInputContext();
      emitRemoteWindowActionInput(buildVirtualMouseMoveEvent(nextPos, geometry, buttons), 'continuous');
    })() : undefined);
return nextPos;
})();
}, [
    emitRemoteWindowActionInput,
    publishRemoteWindowInputContext,
    resolveExpandedVirtualMouseCursorPos,
    resolveSurfaceInputGeometry,
    setVirtualMousePos,
    virtualMousePosRef,
  ]);
const releaseLongPressMouseDragIfActive = useCallback((g: NonNullable<typeof widgetGestureRef.current>) => {
return (!g.longPressDragSelection) ? (() => { return; })() : (() => {
g.longPressDragSelection = false;
setLongPressDragActive(false);
const geometry = resolveSurfaceInputGeometry();
return (!geometry) ? (() => { return; })() : (() => {
const expandedWidget = stateRef.current.widgets.find((item) => item.id === g.widgetId && !item.collapsed) ?? null;
const pos = resolveExpandedVirtualMouseCursorPos(expandedWidget, geometry) ?? virtualMousePosRef.current;
virtualMousePosRef.current = pos;
setVirtualMousePos(pos);
emitRemoteWindowActionInput(buildVirtualMousePointerEvent(pos, geometry, 'up', 'left', 0), 'reliable');
})();
})();
}, [
    emitRemoteWindowActionInput,
    resolveExpandedVirtualMouseCursorPos,
    resolveSurfaceInputGeometry,
    setVirtualMousePos,
    virtualMousePosRef,
  ]);
const clearWidgetGesture = useCallback((releaseSelection = true) => {
    windowGestureCleanupRef.current?.();
    windowGestureCleanupRef.current = null;
    const g = widgetGestureRef.current;
    ((g?.timerId !== null && g?.timerId !== undefined) ? (() => {
      window.clearTimeout(g.timerId);
    })() : undefined);
    ((g?.mouseDragHoldTimerId !== null && g?.mouseDragHoldTimerId !== undefined) ? (() => {
      window.clearTimeout(g.mouseDragHoldTimerId);
    })() : undefined);
    widgetGestureRef.current = null;
    ((g && releaseSelection) ? (() => {
      releaseLongPressMouseDragIfActive(g);
    })() : undefined);
    setActiveDragWidgetId(null);
  }, [releaseLongPressMouseDragIfActive]);
const clearWidgetGestureRef = useRef(clearWidgetGesture);
clearWidgetGestureRef.current = clearWidgetGesture;
useEffect(() => () => clearWidgetGestureRef.current(), []);
const cancelLongPressDrag = useCallback(() => {
const g = widgetGestureRef.current;
return (!g) ? (() => { return; })() : (() => {
((g.mouseDragHoldTimerId !== null) ? (() => {
      window.clearTimeout(g.mouseDragHoldTimerId);
      g.mouseDragHoldTimerId = null;
    })() : undefined);
return (g.dragMode !== 'long-press-drag' || g.dragging) ? (() => { return; })() : (() => {
((g.timerId !== null) ? (() => {
      window.clearTimeout(g.timerId);
      g.timerId = null;
    })() : undefined);
g.cancelledByMove = true;
})();
})();
}, []);
const isTapSuppressed = useCallback((widgetId: string) => {
    const until = suppressedTapUntilRef.current.get(widgetId);
    return typeof until === 'number' && Date.now() < until;
  }, []);
const markVirtualMouseActivity = useCallback(() => {
    setMouseActivityNonce((n) => n + 1);
  }, []);
const expandedVirtualMouseWidget =
    state.widgets.find((w) => w.kind === 'virtual-mouse' && !w.collapsed) ?? null;
const expandedVirtualMouseId = expandedVirtualMouseWidget?.id ?? null;
const expandedVirtualMouseXPct = expandedVirtualMouseWidget?.xPct ?? null;
const expandedVirtualMouseYPct = expandedVirtualMouseWidget?.yPct ?? null;
const syncCursorToExpandedMouseRef = useRef(syncCursorToExpandedMouse);
syncCursorToExpandedMouseRef.current = syncCursorToExpandedMouse;
useEffect(() => {
return (!active || !state.visible || editing || !expandedVirtualMouseId) ? (() => {
      return;
    })() : (() => {
const sync = () => {
      const widget = stateRef.current.widgets.find((w) => w.id === expandedVirtualMouseId && !w.collapsed);
      ((widget) ? (() => {
        syncCursorToExpandedMouseRef.current(widget, false);
      })() : undefined);
    };
sync();
return (typeof window === 'undefined') ? (() => { return undefined; })() : (() => {
window.addEventListener('resize', sync);
return () => window.removeEventListener('resize', sync);
})();
})();
}, [
    active,
    editing,
    expandedVirtualMouseId,
    expandedVirtualMouseXPct,
    expandedVirtualMouseYPct,
    state.visible,
    viewportSyncKey,
  ]);
useEffect(() => {
return (!active || !state.visible || !expandedVirtualMouseId || editing || dragLockActive || activeDragWidgetId) ? (() => {
      return;
    })() : (() => {
const timer = window.setTimeout(() => {
const current = stateRef.current;
return (!current.widgets.some((w) => w.id === expandedVirtualMouseId && !w.collapsed)) ? (() => {
        return;
      })() : (() => {
updateState(toggleVirtualControlCollapsed(current, expandedVirtualMouseId));
})();
}, VIRTUAL_MOUSE_IDLE_SHRINK_MS);
return () => window.clearTimeout(timer);
})();
}, [
    active,
    activeDragWidgetId,
    dragLockActive,
    editing,
    expandedVirtualMouseId,
    mouseActivityNonce,
    state.visible,
    updateState,
  ]);
useEffect(() => {
return (!active || !quickActionWidgetId || activeDragWidgetId === quickActionWidgetId) ? (() => {
      return;
    })() : (() => {
const timer = window.setTimeout(() => {
      setQuickActionWidgetId(null);
    }, 4000);
const handleWindowPointerDown = (event: PointerEvent) => {
const targetEl = event.target as HTMLElement | null;
return (targetEl?.closest(`[data-testid="virtual-widget-${quickActionWidgetId}"]`)) ? (() => {
        return;
      })() : (() => {
setQuickActionWidgetId(null);
})();
};
window.addEventListener('pointerdown', handleWindowPointerDown, true);
return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointerdown', handleWindowPointerDown, true);
    };
})();
}, [active, activeDragWidgetId, quickActionWidgetId]);
useEffect(() => {
    ((!active) ? (() => {
      clearWidgetGestureRef.current();
      setEditing(false);
      setQuickActionWidgetId(null);
      setPickerOpen(false);
      setEditingWidgetId(null);
    })() : undefined);
  }, [active]);
useEffect(() => {
    remoteVirtualControlsEditingSignalChannel.publish(active && editing);
    return () => {
      remoteVirtualControlsEditingSignalChannel.publish(false);
    };
  }, [active, editing]);
useEffect(() => {
return (!active) ? (() => {
      return undefined;
    })() : (() => {
return remoteVirtualControlsCommandChannel.subscribe((command) => {
suppressedTapUntilRef.current.clear();
setQuickActionWidgetId(null);
const plan = decideVirtualControlsCommand({
        command,
        currentlyVisible: stateRef.current.visible,
        opacityMode: stateRef.current.opacityMode,
      });
((plan.nextOpacityMode !== undefined) ? (() => {
        updateState(setVirtualControlsOpacityMode(stateRef.current, plan.nextOpacityMode));
      })() : (() => { ((plan.nextVisible !== undefined) ? (() => {
        updateState(setVirtualControlsVisible(stateRef.current, plan.nextVisible));
      })() : undefined); })());
return (plan.action === 'toggle-edit') ? (() => {
        setEditing((prev) => {
          const next = !prev;
          ((!next) ? (() => {
            setPickerOpen(false);
            setEditingWidgetId(null);
          })() : undefined);
          return next;
        });
        return;
      })() : (() => {
((plan.forceEdit !== undefined) ? (() => {
        setEditing(plan.forceEdit);
      })() : undefined);
((plan.clearEditingWidgetId) ? (() => {
        setEditingWidgetId(null);
      })() : undefined);
((plan.forcePicker !== undefined) ? (() => {
        setPickerOpen(plan.forcePicker);
      })() : undefined);
})();
});
})();
}, [active, updateState]);
return (!active) ? (() => {
    return null;
  })() : (() => {
const opacitySpec = VIRTUAL_CONTROL_OPACITY_TABLE[state.opacityMode];
const shellGlass = buildPanelGlass(opacitySpec.panelAlpha);
const activeLatchedModifierList = (): VirtualControlModifierKind[] =>
    VIRTUAL_CONTROL_MODIFIER_KEY_TABLE
      .filter((row) => latchedModifiers[row.modifier])
      .map((row) => row.modifier);
const emitLatchedModifierChord = (phase: 'down' | 'up', activeMods: VirtualControlModifierKind[]) => {
return (activeMods.length === 0) ? (() => { return; })() : (() => {
const hw = readRemoteWindowKeyboardMode() === 'hardware' || readRemoteWindowGameMode();
__policyT1: for (const mod of activeMods) {
      const row = VIRTUAL_CONTROL_MODIFIER_KEY_TABLE.find((entry) => entry.modifier === mod);
      for (let __policyOnce15 = (!row) ? 1 : 0; __policyOnce15-- > 0;) { continue __policyT1; }
      emitRemoteWindowActionInput(
        {
          kind: 'key',
          phase,
          key: row!.key,
          code: row!.codes[0]!,
          ctrlKey: mod === 'ctrl' || latchedModifiers.ctrl,
          altKey: mod === 'alt' || latchedModifiers.alt,
          shiftKey: mod === 'shift' || latchedModifiers.shift,
          metaKey: mod === 'meta' || latchedModifiers.meta,
          ...(hw ? { hardwareKeycode: true } : {}),
        },
        'reliable',
      );
    }
})();
};
const ensureCurrentMouseCursorPos = (geometry: RemoteWindowTouchSurfaceGeometry): VirtualMousePosition => {
const widget = stateRef.current.widgets.find((item) => item.kind === 'virtual-mouse' && !item.collapsed) ?? null;
const pinned = resolveExpandedVirtualMouseCursorPos(widget, geometry);
return (pinned) ? (() => {
      const prev = virtualMousePosRef.current;
      ((prev.normX !== pinned.normX || prev.normY !== pinned.normY) ? (() => {
        virtualMousePosRef.current = pinned;
        setVirtualMousePos(pinned);
      })() : undefined);
      return pinned;
    })() : (() => {
return virtualMousePosRef.current;
})();
};
const fireMouseClick = (button: 'left' | 'right' | 'middle') => {
const geometry = resolveSurfaceInputGeometry();
return (!geometry) ? (() => { return; })() : (() => {
const cursorPos = ensureCurrentMouseCursorPos(geometry);
publishRemoteWindowInputContext();
return (button === 'left' && dragLockActiveRef.current) ? (() => {
      emitRemoteWindowActionInput(
        buildVirtualMousePointerEvent(cursorPos, geometry, 'up', 'left', 0),
        'reliable',
      );
      setDragLockActive(false);
      return;
    })() : (() => {
const activeMods = activeLatchedModifierList();
emitLatchedModifierChord('down', activeMods);
emitRemoteWindowActionInput(buildVirtualMouseClickEvent(cursorPos, geometry, button), 'reliable');
emitLatchedModifierChord('up', activeMods);
})();
})();
};
const toggleMouseDragLock = () => {
const geometry = resolveSurfaceInputGeometry();
return (!geometry) ? (() => { return; })() : (() => {
const cursorPos = ensureCurrentMouseCursorPos(geometry);
publishRemoteWindowInputContext();
const next = !dragLockActiveRef.current;
emitRemoteWindowActionInput(
      buildVirtualMousePointerEvent(
        cursorPos,
        geometry,
        next ? 'down' : 'up',
        'left',
        next ? 1 : 0,
      ),
      'reliable',
    );
setDragLockActive(next);
})();
};
const fireMouseWheel = (deltaY: number) => {
const geometry = resolveSurfaceInputGeometry();
return (!geometry) ? (() => { return; })() : (() => {
const cursorPos = ensureCurrentMouseCursorPos(geometry);
publishRemoteWindowInputContext();
emitRemoteWindowActionInput(buildVirtualMouseScrollEvent(cursorPos, geometry, deltaY), 'continuous');
})();
};
const emitKeyTap = (spec: VirtualControlKeySpec) => {
    publishRemoteWindowInputContext();
    const hw = readRemoteWindowKeyboardMode() === 'hardware' || readRemoteWindowGameMode();
    const ctrlKey = Boolean(spec.ctrlKey || latchedModifiers.ctrl);
    const altKey = Boolean(spec.altKey || latchedModifiers.alt);
    const shiftKey = Boolean(spec.shiftKey || latchedModifiers.shift);
    const metaKey = Boolean(spec.metaKey || latchedModifiers.meta);
    const text = spec.key.length === 1 && !ctrlKey && !altKey && !metaKey ? spec.key : undefined;
    const base = {
      key: spec.key,
      code: spec.code,
      ctrlKey,
      altKey,
      shiftKey,
      metaKey,
      ...(hw ? { hardwareKeycode: true } : {}),
    };
    emitRemoteWindowActionInput({ kind: 'key', phase: 'down', ...(text ? { text } : {}), ...base }, 'reliable');
    emitRemoteWindowActionInput({ kind: 'key', phase: 'up', ...base }, 'reliable');
  };
const pressVirtualKey = (spec: VirtualControlKeySpec) => {
const mod = resolveVirtualControlModifier(spec);
return (mod) ? (() => {
      setLatchedModifiers((prev) => ({ ...prev, [mod]: !prev[mod] }));
      return;
    })() : (() => {
emitKeyTap(spec);
})();
};
const activateVirtualWidget = (widget: VirtualControlWidget) => {
const action = resolveVirtualControlTapAction(widget);
return (action === 'latched-modifier' && widget.keySpec) ? (() => {
      pressVirtualKey(widget.keySpec);
      return;
    })() : (action === 'key-sequence' && widget.keySequence) ? (() => {
      for (const step of widget.keySequence) {
        emitKeyTap(step);
      }
      return;
    })() : (action === 'text-sequence' && widget.textSequence) ? (() => {
      publishRemoteWindowInputContext();
      const hw = readRemoteWindowKeyboardMode() === 'hardware' || readRemoteWindowGameMode();
      const seqEvents = buildRemoteWindowKeyInputEventsFromSequence(widget.textSequence);
      const events = seqEvents.length > 0 ? seqEvents : buildRemoteWindowTextInputEvents(widget.textSequence);
      for (const ev of events) {
        emitRemoteWindowActionInput(
          hw ? { ...ev, hardwareKeycode: true } : ev,
          'reliable',
        );
      }
      return;
    })() : (() => {
((action === 'single-key' && widget.keySpec) ? (() => {
      emitKeyTap(widget.keySpec);
    })() : undefined);
})();
};
const applyWidgetReposition = (
    g: NonNullable<typeof widgetGestureRef.current>,
    clientX: number,
    clientY: number,
  ): VirtualControlWidget | null => {
const rect = g.rect && g.rect.width > 0 && g.rect.height > 0
      ? g.rect
      : containerRef.current?.getBoundingClientRect() ?? null;
return (!rect || rect.width <= 0 || rect.height <= 0) ? (() => { return null; })() : (() => {
g.rect = rect;
((g.startCenterX === null || g.startCenterY === null) ? (() => {
      g.startCenterX = g.widgetXPct * rect.width;
      g.startCenterY = g.widgetYPct * rect.height;
    })() : undefined);
const xPct = (g.startCenterX + (clientX - g.startX)) / rect.width;
const rawYPct = (g.startCenterY + (clientY - g.startY)) / rect.height;
((g.syncCursorWithMouse) ? (() => {
      const stepDy = clientY - g.lastY;
      ((rawYPct > 0.90) ? (() => {
        g.startCenterY = 0.90 * rect.height - (clientY - g.startY);
      })() : (() => { ((rawYPct < 0.10) ? (() => {
        g.startCenterY = 0.10 * rect.height - (clientY - g.startY);
      })() : undefined); })());
      const edgeAction = decideVirtualMouseEdgeLift({
        atBottomEdge: rawYPct >= 0.899,
        atTopEdge: rawYPct <= 0.101,
        stepDy,
        isCanvasLifted: canvasLiftPxRef.current > 1,
      });
      ((edgeAction === 'lift-canvas-up' || edgeAction === 'lower-canvas-down') ? (() => {
        onLiftCanvasByRef.current?.(-stepDy);
      })() : undefined);
    })() : undefined);
const nextState = moveVirtualControlWidget(stateRef.current, g.widgetId, xPct, rawYPct);
stateRef.current = nextState;
updateState(nextState);
return nextState.widgets.find((item) => item.id === g.widgetId) ?? null;
})();
};
const engageVirtualMouseLongPressDrag = (g: NonNullable<typeof widgetGestureRef.current>) => {
return (!g.allowLongPressDragSelection || g.longPressDragSelection || dragLockActiveRef.current) ? (() => { return; })() : (() => {
((g.mouseDragHoldTimerId !== null) ? (() => {
      window.clearTimeout(g.mouseDragHoldTimerId);
      g.mouseDragHoldTimerId = null;
    })() : undefined);
const geometry = resolveSurfaceInputGeometry();
return (!geometry) ? (() => { return; })() : (() => {
const widget = stateRef.current.widgets.find((item) => item.id === g.widgetId && !item.collapsed) ?? null;
const pos = resolveExpandedVirtualMouseCursorPos(widget, geometry) ?? virtualMousePosRef.current;
virtualMousePosRef.current = pos;
setVirtualMousePos(pos);
g.longPressDragSelection = true;
g.dragging = true;
suppressedTapUntilRef.current.set(g.widgetId, Date.now() + 800);
try {
      g.wrapperEl.setPointerCapture?.(g.pointerId);
    } catch {
      // Ignore pointer capture errors when pointer originates outside ArkWeb frame.
    }
setActiveDragWidgetId(g.widgetId);
setLongPressDragActive(true);
publishRemoteWindowInputContext();
emitRemoteWindowActionInput(buildVirtualMousePointerEvent(pos, geometry, 'down', 'left', 1), 'reliable');
markVirtualMouseActivity();
})();
})();
};
const processWidgetPointerMove = (
    pointerId: number,
    clientX: number,
    clientY: number,
    rawEvent?: { preventDefault?: () => void; stopPropagation?: () => void },
  ) => {
const g = widgetGestureRef.current;
return (!g || g.pointerId !== pointerId) ? (() => { return; })() : (() => {
const dist = Math.hypot(clientX - g.startX, clientY - g.startY);
return (g.dragMode === 'immediate-drag') ? (() => {
return (!g.dragging && dist <= SHORT_DRAG_THRESHOLD_PX) ? (() => { return; })() : (() => {
((!g.dragging) ? (() => {
        ((g.mouseDragHoldTimerId !== null) ? (() => {
          window.clearTimeout(g.mouseDragHoldTimerId);
          g.mouseDragHoldTimerId = null;
        })() : undefined);
        ((g.allowLongPressDragSelection
          && !dragLockActiveRef.current
          && Date.now() - g.startAtMs >= REMOTE_WINDOW_TOUCH_DRAG_HOLD_MS) ? (() => {
          engageVirtualMouseLongPressDrag(g);
        })() : (() => {
          g.dragging = true;
          suppressedTapUntilRef.current.set(g.widgetId, Date.now() + 500);
          try {
            g.wrapperEl.setPointerCapture?.(g.pointerId);
          } catch {
            // Ignore pointer capture errors when pointer originates outside ArkWeb frame.
          }
          setActiveDragWidgetId(g.widgetId);
        })());
      })() : undefined);
rawEvent?.preventDefault?.();
rawEvent?.stopPropagation?.();
const movedWidget = applyWidgetReposition(g, clientX, clientY);
g.lastX = clientX;
g.lastY = clientY;
((g.syncCursorWithMouse && movedWidget) ? (() => {
        const dragButtons = dragLockActiveRef.current || g.longPressDragSelection ? 1 : 0;
        syncCursorToExpandedMouse(movedWidget, true, dragButtons);
      })() : undefined);
((g.isVirtualMouse) ? (() => {
        markVirtualMouseActivity();
      })() : undefined);
return;
})();
})() : (!g.dragging) ? (() => {
      ((!g.cancelledByMove && dist > LONG_PRESS_CANCEL_PX) ? (() => {
        ((g.timerId !== null) ? (() => {
          window.clearTimeout(g.timerId);
          g.timerId = null;
        })() : undefined);
        g.cancelledByMove = true;
      })() : undefined);
      return;
    })() : (() => {
rawEvent?.preventDefault?.();
rawEvent?.stopPropagation?.();
applyWidgetReposition(g, clientX, clientY);
})();
})();
};
const processWidgetPointerUp = (
    pointerId: number,
    rawEvent?: { stopPropagation?: () => void },
  ) => {
const g = widgetGestureRef.current;
return (!g || g.pointerId !== pointerId) ? (() => { return; })() : (() => {
const wasDragging = g.dragging;
const wasCollapsedBallTap = g.isCollapsedMouseBall && !editing && !wasDragging;
const wasVirtualMouse = g.isVirtualMouse;
const shouldCommitCanvasLift = g.syncCursorWithMouse && wasDragging;
const widgetId = g.widgetId;
clearWidgetGesture();
rawEvent?.stopPropagation?.();
((shouldCommitCanvasLift) ? (() => {
      onCommitCanvasLiftRef.current?.();
    })() : undefined);
return (wasDragging) ? (() => {
      suppressedTapUntilRef.current.set(widgetId, Date.now() + 400);
      ((wasVirtualMouse) ? (() => {
        markVirtualMouseActivity();
      })() : undefined);
      return;
    })() : (() => {
((wasCollapsedBallTap) ? (() => {
      const nextState = toggleVirtualControlCollapsed(stateRef.current, widgetId);
      updateState(nextState);
      const expandedWidget = nextState.widgets.find((item) => item.id === widgetId);
      ((expandedWidget) ? (() => {
        syncCursorToExpandedMouse(expandedWidget, true, 0);
      })() : undefined);
      markVirtualMouseActivity();
    })() : undefined);
})();
})();
};
const processWidgetPointerCancel = (pointerId: number) => {
const g = widgetGestureRef.current;
return (!g || g.pointerId !== pointerId) ? (() => { return; })() : (() => {
const shouldCommitCanvasLift = g.syncCursorWithMouse && g.dragging;
clearWidgetGesture();
((shouldCommitCanvasLift) ? (() => {
      onCommitCanvasLiftRef.current?.();
    })() : undefined);
})();
};
const attachWindowGestureListeners = () => {
return (typeof window === 'undefined') ? (() => { return; })() : (() => {
windowGestureCleanupRef.current?.();
const onWindowMove = (ev: PointerEvent) => {
return (handledGestureNativeEventsRef.current.has(ev)) ? (() => { return; })() : (() => {
handledGestureNativeEventsRef.current.add(ev);
processWidgetPointerMove(ev.pointerId, ev.clientX, ev.clientY, ev);
})();
};
const onWindowUp = (ev: PointerEvent) => {
return (handledGestureNativeEventsRef.current.has(ev)) ? (() => { return; })() : (() => {
handledGestureNativeEventsRef.current.add(ev);
processWidgetPointerUp(ev.pointerId, ev);
})();
};
const onWindowCancel = (ev: PointerEvent) => {
return (handledGestureNativeEventsRef.current.has(ev)) ? (() => { return; })() : (() => {
handledGestureNativeEventsRef.current.add(ev);
processWidgetPointerCancel(ev.pointerId);
})();
};
const onWindowTouchMove = (ev: TouchEvent) => {
const g = widgetGestureRef.current;
return (!g) ? (() => { return; })() : (() => {
const touch = ev.touches[0];
return (!touch) ? (() => { return; })() : (() => {
ev.preventDefault();
processWidgetPointerMove(g.pointerId, touch.clientX, touch.clientY, ev);
})();
})();
};
const onWindowTouchEnd = (ev: TouchEvent) => {
const g = widgetGestureRef.current;
return (!g) ? (() => { return; })() : (() => {
processWidgetPointerUp(g.pointerId, ev);
})();
};
const onWindowTouchCancel = () => {
const g = widgetGestureRef.current;
return (!g) ? (() => { return; })() : (() => {
processWidgetPointerCancel(g.pointerId);
})();
};
window.addEventListener('pointermove', onWindowMove, { passive: false });
window.addEventListener('pointerup', onWindowUp);
window.addEventListener('pointercancel', onWindowCancel);
window.addEventListener('touchmove', onWindowTouchMove, { passive: false });
window.addEventListener('touchend', onWindowTouchEnd);
window.addEventListener('touchcancel', onWindowTouchCancel);
windowGestureCleanupRef.current = () => {
      window.removeEventListener('pointermove', onWindowMove);
      window.removeEventListener('pointerup', onWindowUp);
      window.removeEventListener('pointercancel', onWindowCancel);
      window.removeEventListener('touchmove', onWindowTouchMove);
      window.removeEventListener('touchend', onWindowTouchEnd);
      window.removeEventListener('touchcancel', onWindowTouchCancel);
    };
})();
};
const handleWidgetPointerDown = (event: ReactPointerEvent<HTMLDivElement>, widget: VirtualControlWidget) => {
const targetEl = event.target as HTMLElement | null;
return (targetEl?.closest('[data-virtual-remove-btn="true"]') || targetEl?.closest('[data-virtual-edit-btn="true"]')) ? (() => {
      return;
    })() : (() => {
event.stopPropagation();
suppressedTapUntilRef.current.delete(widget.id);
((quickActionWidgetId && quickActionWidgetId !== widget.id) ? (() => {
      setQuickActionWidgetId(null);
    })() : undefined);
const isDragHandle = Boolean(targetEl?.closest('[data-virtual-drag-handle="true"]'));
const isScrollZone = Boolean(targetEl?.closest('[data-virtual-scroll-zone="true"]'));
const isVirtualMouse = widget.kind === 'virtual-mouse';
const isCollapsedMouseBall = isVirtualMouse && Boolean(widget.collapsed);
const dragMode = resolveVirtualControlDragMode({
      kind: widget.kind,
      collapsed: Boolean(widget.collapsed),
      editing,
      isDragHandle,
      isScrollZone,
    });
return (dragMode === 'widget-local') ? (() => {
      return;
    })() : (() => {
clearWidgetGesture();
const rect = containerRef.current?.getBoundingClientRect() ?? null;
const validRect = rect && rect.width > 0 && rect.height > 0 ? rect : null;
const wrapperEl = event.currentTarget;
const startCenterX = validRect ? widget.xPct * validRect.width : null;
const startCenterY = validRect ? widget.yPct * validRect.height : null;
const syncCursorWithMouse = !editing && isVirtualMouse && !widget.collapsed;
const allowLongPressDragSelection = !editing && isVirtualMouse && !widget.collapsed && !isDragHandle;
const startAtMs = Date.now();
return (dragMode === 'immediate-drag') ? (() => {
      const startDraggingImmediately = editing && !isVirtualMouse;
      const captureOnPointerDown = editing || isCollapsedMouseBall || isDragHandle;
      ((captureOnPointerDown) ? (() => {
        event.preventDefault();
        try {
          wrapperEl.setPointerCapture?.(event.pointerId);
        } catch {
          // Ignore pointer capture errors when target is synthetic.
        }
      })() : undefined);
      const mouseDragHoldTimerId = allowLongPressDragSelection && !dragLockActiveRef.current
        ? window.setTimeout(() => {
const activeGesture = widgetGestureRef.current;
return (!activeGesture || activeGesture.pointerId !== event.pointerId || activeGesture.widgetId !== widget.id || activeGesture.dragging) ? (() => {
              return;
            })() : (() => {
engageVirtualMouseLongPressDrag(activeGesture);
})();
}, REMOTE_WINDOW_LONG_PRESS_MS)
        : null;
      widgetGestureRef.current = {
        pointerId: event.pointerId,
        widgetId: widget.id,
        dragMode,
        isCollapsedMouseBall,
        isVirtualMouse,
        syncCursorWithMouse,
        allowLongPressDragSelection,
        longPressDragSelection: false,
        startAtMs,
        startX: event.clientX,
        startY: event.clientY,
        lastX: event.clientX,
        lastY: event.clientY,
        startCenterX,
        startCenterY,
        widgetXPct: widget.xPct,
        widgetYPct: widget.yPct,
        dragging: startDraggingImmediately,
        cancelledByMove: false,
        timerId: null,
        mouseDragHoldTimerId,
        wrapperEl,
        rect: validRect,
      };
      attachWindowGestureListeners();
      ((startDraggingImmediately) ? (() => {
        setActiveDragWidgetId(widget.id);
      })() : undefined);
      return;
    })() : (() => {
const timerId = window.setTimeout(() => {
const activeGesture = widgetGestureRef.current;
return (!activeGesture
        || activeGesture.pointerId !== event.pointerId
        || activeGesture.widgetId !== widget.id
        || activeGesture.cancelledByMove) ? (() => {
        return;
      })() : (() => {
activeGesture.dragging = true;
activeGesture.timerId = null;
suppressedTapUntilRef.current.set(widget.id, Date.now() + 800);
try {
        activeGesture.wrapperEl.setPointerCapture?.(activeGesture.pointerId);
      } catch {
        // Ignore capture errors when pointer originates outside frame.
      }
setActiveDragWidgetId(widget.id);
setQuickActionWidgetId(widget.id);
})();
}, LONG_PRESS_MOVE_MS);
widgetGestureRef.current = {
      pointerId: event.pointerId,
      widgetId: widget.id,
      dragMode,
      isCollapsedMouseBall,
      isVirtualMouse,
      syncCursorWithMouse,
      allowLongPressDragSelection: false,
      longPressDragSelection: false,
      startAtMs,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      startCenterX,
      startCenterY,
      widgetXPct: widget.xPct,
      widgetYPct: widget.yPct,
      dragging: false,
      cancelledByMove: false,
      timerId,
      mouseDragHoldTimerId: null,
      wrapperEl,
      rect: validRect,
    };
attachWindowGestureListeners();
})();
})();
})();
};
const handleWidgetPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const nativeEv = event.nativeEvent;
    for (let __policyOnce6 = (nativeEv) ? 1 : 0; __policyOnce6-- > 0;) {
      for (let __policyOnce34 = (handledGestureNativeEventsRef.current.has(nativeEv)) ? 1 : 0; __policyOnce34-- > 0;) { return; }
      handledGestureNativeEventsRef.current.add(nativeEv);
    }
    processWidgetPointerMove(event.pointerId, event.clientX, event.clientY, event);
  };
const handleWidgetPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const nativeEv = event.nativeEvent;
    for (let __policyOnce7 = (nativeEv) ? 1 : 0; __policyOnce7-- > 0;) {
      for (let __policyOnce35 = (handledGestureNativeEventsRef.current.has(nativeEv)) ? 1 : 0; __policyOnce35-- > 0;) { return; }
      handledGestureNativeEventsRef.current.add(nativeEv);
    }
    processWidgetPointerUp(event.pointerId, event);
  };
const handleWidgetPointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    const nativeEv = event.nativeEvent;
    for (let __policyOnce8 = (nativeEv) ? 1 : 0; __policyOnce8-- > 0;) {
      for (let __policyOnce36 = (handledGestureNativeEventsRef.current.has(nativeEv)) ? 1 : 0; __policyOnce36-- > 0;) { return; }
      handledGestureNativeEventsRef.current.add(nativeEv);
    }
    processWidgetPointerCancel(event.pointerId);
  };
const toggleEditorMode = () => {
suppressedTapUntilRef.current.clear();
setQuickActionWidgetId(null);
return (!stateRef.current.visible) ? (() => {
      updateState(setVirtualControlsVisible(stateRef.current, true));
      setEditing(true);
      return;
    })() : (() => {
setEditing((prev) => {
      const next = !prev;
      ((!next) ? (() => {
        setPickerOpen(false);
        setEditingWidgetId(null);
      })() : undefined);
      return next;
    });
})();
};
const layerNode = (
    <div
      ref={containerRef}
      data-testid="remote-window-virtual-space-layer"
      data-layer="independent"
      onContextMenu={(event) => event.preventDefault()}
      style={{
        position: portalContainer !== undefined ? 'absolute' : 'fixed',
        inset: 0,
        zIndex: 160,
        isolation: 'isolate',
        pointerEvents: editing ? 'auto' : 'none',
        touchAction: 'none',
        userSelect: 'none',
        WebkitUserSelect: 'none',
        WebkitTouchCallout: 'none',
      }}
      onPointerDown={editing ? stopBubble : undefined}
    >
      {/* Independent Virtual Widgets Canvas */}
      {state.visible && (
        <div
          data-testid="remote-window-virtual-controls-overlay"
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            opacity: opacitySpec.widgetOpacity,
          }}
        >
          {editing && (
            <div
              data-testid="virtual-controls-edit-bar"
              onPointerDown={stopBubble}
              style={{
                position: 'absolute',
                top: 62,
                left: '50%',
                transform: 'translateX(-50%)',
                zIndex: 25,
                maxWidth: 'calc(100vw - 24px)',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 6,
                padding: '8px 12px',
                borderRadius: 18,
                ...shellGlass,
                pointerEvents: 'auto',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
                <span style={{ fontSize: 12, opacity: 0.88 }}>编辑模式：添加键位或拖动摆位</span>
                <button
                  type="button"
                  data-testid="virtual-controls-add-button"
                  onClick={() => {
                    setEditingWidgetId(null);
                    setPickerOpen(true);
                  }}
                  style={editBarBtnAccentStyle}
                >
                  + 添加键位
                </button>
                <button
                  type="button"
                  data-testid="virtual-controls-reset-button"
                  onClick={() => updateState(resetDefaultVirtualControls(true))}
                  style={editBarBtnStyle}
                >
                  重置
                </button>
                <button
                  type="button"
                  data-testid="virtual-controls-hide-button"
                  onClick={() => {
                    setEditing(false);
                    setPickerOpen(false);
                    updateState(setVirtualControlsVisible(state, false));
                  }}
                  style={editBarBtnStyle}
                >
                  隐藏
                </button>
                <button
                  type="button"
                  data-testid="virtual-controls-done-button"
                  onClick={() => {
                    suppressedTapUntilRef.current.clear();
                    setEditing(false);
                    setPickerOpen(false);
                  }}
                  style={editBarBtnAccentStyle}
                >
                  完成编辑
                </button>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', justifyContent: 'center' }}>
                {VIRTUAL_CONTROL_LAYOUT_PROFILE_TABLE.map((profile) => {
                  const selected = state.profileId === profile.profileId;
                  return (
                    <button
                      key={profile.profileId}
                      type="button"
                      data-testid={`virtual-profile-${profile.profileId}`}
                      onClick={() => updateState(applyVirtualControlLayoutProfile(state, profile.profileId))}
                      style={selected ? editBarBtnAccentStyle : editBarBtnStyle}
                      title={profile.description}
                    >
                      {profile.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {state.widgets.map((widget) => {
            const isDraggingThis = activeDragWidgetId === widget.id;
            const showCloseBadge = editing || quickActionWidgetId === widget.id;
            return (
              <div
                key={widget.id}
                data-testid={`virtual-widget-${widget.id}`}
                data-widget-kind={widget.kind}
                data-dragging={isDraggingThis ? 'true' : 'false'}
                draggable={false}
                onDragStart={(event) => event.preventDefault()}
                onContextMenu={(event) => event.preventDefault()}
                onPointerDown={(event) => handleWidgetPointerDown(event, widget)}
                onPointerMove={handleWidgetPointerMove}
                onPointerUp={handleWidgetPointerUp}
                onPointerCancel={handleWidgetPointerCancel}
                style={{
                  position: 'absolute',
                  left: `${widget.xPct * 100}%`,
                  top: `${widget.yPct * 100}%`,
                  transform: isDraggingThis && (editing || widget.kind !== 'virtual-mouse' || widget.collapsed)
                    ? 'translate(-50%, -50%) scale(1.06)'
                    : 'translate(-50%, -50%)',
                  pointerEvents: 'auto',
                  touchAction: 'none',
                  userSelect: 'none',
                  WebkitUserSelect: 'none',
                  WebkitTouchCallout: 'none',
                  zIndex: isDraggingThis ? 35 : showCloseBadge ? 25 : 10,
                  ...(editing || showCloseBadge
                    ? {
                        outline: isDraggingThis
                          ? '2px solid var(--zterm-settings-accent, #60a5fa)'
                          : '1.5px dashed var(--zterm-settings-accent, #60a5fa)',
                        outlineOffset: 3,
                        borderRadius: 18,
                      }
                    : {}),
                }}
              >
                {isDraggingThis && (
                  <span
                    data-testid={`virtual-widget-drag-badge-${widget.id}`}
                    style={{
                      position: 'absolute',
                      top: -22,
                      left: '50%',
                      transform: 'translateX(-50%)',
                      padding: '1px 6px',
                      borderRadius: 999,
                      fontSize: 10,
                      fontWeight: 600,
                      whiteSpace: 'nowrap',
                      background: 'var(--zterm-settings-accent, #60a5fa)',
                      color: 'var(--zterm-settings-accent-text, #0f172a)',
                      pointerEvents: 'none',
                    }}
                  >
                    拖动移动
                  </span>
                )}
                {showCloseBadge && (
                  <button
                    type="button"
                    data-testid={`virtual-widget-remove-${widget.id}`}
                    data-virtual-remove-btn="true"
                    aria-label={`移除 ${widget.label}`}
                    onPointerDown={stopBubble}
                    onClick={(event) => {
                      event.stopPropagation();
                      clearWidgetGesture();
                      setQuickActionWidgetId(null);
                      updateState(removeVirtualControlWidget(stateRef.current, widget.id));
                    }}
                    style={{
                      position: 'absolute',
                      top: -8,
                      right: -8,
                      zIndex: 5,
                      width: 22,
                      height: 22,
                      borderRadius: 999,
                      border: '1px solid rgba(255,255,255,0.45)',
                      background: '#dc2626',
                      color: '#fff',
                      fontSize: 12,
                      lineHeight: 1,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    ×
                  </button>
                )}

                {editing && widget.kind === 'virtual-key' && (
                  <button
                    type="button"
                    data-testid={`virtual-widget-edit-${widget.id}`}
                    data-virtual-edit-btn="true"
                    aria-label={`编辑 ${widget.label}`}
                    onPointerDown={stopBubble}
                    onClick={(event) => {
                      event.stopPropagation();
                      clearWidgetGesture();
                      setQuickActionWidgetId(null);
                      setEditingWidgetId(widget.id);
                      setPickerOpen(true);
                    }}
                    style={{
                      position: 'absolute',
                      top: -8,
                      left: -8,
                      zIndex: 5,
                      width: 22,
                      height: 22,
                      borderRadius: 999,
                      border: '1px solid rgba(255,255,255,0.45)',
                      background: 'var(--zterm-settings-accent, #60a5fa)',
                      color: 'var(--zterm-settings-accent-text, #0f172a)',
                      fontSize: 11,
                      lineHeight: 1,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    ✎
                  </button>
                )}

                <RemoteWindowVirtualControlWidgetItem
                  widget={widget}
                  editing={editing}
                  dragging={isDraggingThis}
                  panelAlpha={opacitySpec.panelAlpha}
                  dragLockActive={dragLockActive}
                  longPressDragActive={widget.kind === 'virtual-mouse' && longPressDragActive}
                  latchedModifiers={latchedModifiers}
                  isTapSuppressed={isTapSuppressed}
                  onCancelLongPressDrag={cancelLongPressDrag}
                  onFireMouseClick={fireMouseClick}
                  onToggleMouseDragLock={toggleMouseDragLock}
                  onFireMouseWheel={fireMouseWheel}
                  canvasLiftPx={canvasLiftPx}
                  onLiftCanvasBy={onLiftCanvasBy}
                  onCommitCanvasLift={onCommitCanvasLift}
                  onToggleCanvasLift={onToggleCanvasLift}
                  onPressVirtualKey={pressVirtualKey}
                  onActivateVirtualWidget={activateVirtualWidget}
                  onToggleCollapsed={(widgetId) => {
                    updateState(toggleVirtualControlCollapsed(stateRef.current, widgetId));
                    markVirtualMouseActivity();
                  }}
                  onToggleEditor={toggleEditorMode}
                  onVirtualMouseActivity={markVirtualMouseActivity}
                />
              </div>
            );
          })}
        </div>
      )}

      {/* Built-in Preset & Universal Custom Key/Macro/Text Picker */}
      {editing && pickerOpen && (
        <RemoteWindowVirtualControlPickerModal
          state={state}
          editingWidget={editingWidgetId ? state.widgets.find((w) => w.id === editingWidgetId) ?? null : null}
          onUpdateState={updateState}
          onClose={() => {
            setPickerOpen(false);
            setEditingWidgetId(null);
          }}
        />
      )}
    </div>
  );
const resolvedPortalTarget =
    portalContainer !== undefined
      ? portalContainer
      : typeof document !== 'undefined'
        ? document.body
        : null;
return resolvedPortalTarget ? createPortal(layerNode, resolvedPortalTarget) : layerNode;
})();
}

export const RemoteWindowVirtualSpaceLayer = RemoteWindowVirtualControlsOverlay;

const editBarBtnStyle: CSSProperties = {
  padding: '4px 10px',
  borderRadius: 999,
  border: '1px solid color-mix(in srgb, currentColor 24%, transparent)',
  background: 'transparent',
  color: 'inherit',
  fontSize: 12,
  cursor: 'pointer',
};

const editBarBtnAccentStyle: CSSProperties = {
  padding: '4px 10px',
  borderRadius: 999,
  border: 'none',
  background: 'var(--zterm-settings-accent, #60a5fa)',
  color: 'var(--zterm-settings-accent-text, #0f172a)',
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
};
