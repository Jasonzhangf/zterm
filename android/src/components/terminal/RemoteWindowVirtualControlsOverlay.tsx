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
  VIRTUAL_CONTROL_PRESET_TABLE,
  VIRTUAL_MOUSE_IDLE_SHRINK_MS,
  addCustomVirtualKeyWidget,
  addVirtualControlWidget,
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
  setVirtualControlsOpacityMode,
  setVirtualControlsVisible,
  toggleVirtualControlCollapsed,
  virtualControlsNeedCursor,
  writeSharedVirtualControlsState,
  type VirtualControlKeySpec,
  type VirtualControlModifierKind,
  type VirtualControlWidget,
  type VirtualControlsState,
} from '@zterm/shared';
import type { RemoteWindowTouchSurfaceGeometry } from '../../lib/remote-window-touch-action-runtime';
import type { RemoteWindowInputEventPayload } from '../../lib/types';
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
  stepVirtualMousePosition,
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
  /** Optional portal target; defaults to document.body for independent top-level layering. */
  portalContainer?: HTMLElement | null;
}

const CUSTOM_KEY_CHOICES: Array<{ label: string; spec: VirtualControlKeySpec }> = [
  { label: 'Esc', spec: { key: 'Escape', code: 'Escape' } },
  { label: 'Tab', spec: { key: 'Tab', code: 'Tab' } },
  { label: 'Enter', spec: { key: 'Enter', code: 'Enter' } },
  { label: 'Space', spec: { key: ' ', code: 'Space' } },
  { label: 'Backspace', spec: { key: 'Backspace', code: 'Backspace' } },
  { label: 'Delete', spec: { key: 'Delete', code: 'Delete' } },
  { label: 'Home', spec: { key: 'Home', code: 'Home' } },
  { label: 'End', spec: { key: 'End', code: 'End' } },
  { label: 'PageUp', spec: { key: 'PageUp', code: 'PageUp' } },
  { label: 'PageDown', spec: { key: 'PageDown', code: 'PageDown' } },
  { label: 'F5', spec: { key: 'F5', code: 'F5' } },
  { label: 'F11', spec: { key: 'F11', code: 'F11' } },
  { label: 'F12', spec: { key: 'F12', code: 'F12' } },
  { label: 'A', spec: { key: 'a', code: 'KeyA' } },
  { label: 'C', spec: { key: 'c', code: 'KeyC' } },
  { label: 'V', spec: { key: 'v', code: 'KeyV' } },
  { label: 'Z', spec: { key: 'z', code: 'KeyZ' } },
  { label: 'W', spec: { key: 'w', code: 'KeyW' } },
  { label: 'S', spec: { key: 's', code: 'KeyS' } },
  { label: 'D', spec: { key: 'd', code: 'KeyD' } },
  { label: 'Q', spec: { key: 'q', code: 'KeyQ' } },
  { label: 'E', spec: { key: 'e', code: 'KeyE' } },
  { label: 'R', spec: { key: 'r', code: 'KeyR' } },
  { label: 'F', spec: { key: 'f', code: 'KeyF' } },
];

const PICKER_CATEGORIES: ReadonlyArray<{
  category: 'mouse' | 'dpad' | 'key';
  title: string;
}> = Object.freeze([
  { category: 'mouse', title: '鼠标与滚轮' },
  { category: 'dpad', title: '方向轮盘' },
  { category: 'key', title: '常用按键与快捷组合' },
]);

const LONG_PRESS_MOVE_MS = 420;
const SHORT_DRAG_THRESHOLD_PX = 6;
const LONG_PRESS_CANCEL_PX = 8;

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

/** Floating zoom-reset pill shown while fullscreen pinch-zoom is active above 1.01x. */
export function RemoteWindowZoomResetPill({ scale, onReset }: { scale: number; onReset: () => void }) {
  if (scale <= 1.01) return null;
  return (
    <button
      type="button"
      data-testid="remote-window-zoom-reset-pill"
      aria-label="重置画面缩放"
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
      {`${scale.toFixed(1)}× · 复位`}
    </button>
  );
}

export function RemoteWindowVirtualControlsOverlay({
  active = true,
  virtualMousePosRef,
  setVirtualMousePos,
  resolveSurfaceInputGeometry,
  emitRemoteWindowActionInput,
  publishRemoteWindowInputContext,
  portalContainer,
}: RemoteWindowVirtualControlsOverlayProps) {
  const { state, updateState } = useRemoteWindowVirtualControls();
  const stateRef = useRef(state);
  stateRef.current = state;
  const [editing, setEditing] = useState(false);
  const [activeDragWidgetId, setActiveDragWidgetId] = useState<string | null>(null);
  const [quickActionWidgetId, setQuickActionWidgetId] = useState<string | null>(null);
  const [mouseActivityNonce, setMouseActivityNonce] = useState(0);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [dragLockActive, setDragLockActive] = useState(false);
  const [latchedModifiers, setLatchedModifiers] = useState<LatchedModifiers>({
    ctrl: false,
    alt: false,
    shift: false,
    meta: false,
  });
  const [customLabel, setCustomLabel] = useState('Ctrl+S');
  const [customKeyIndex, setCustomKeyIndex] = useState(19);
  const [customCtrl, setCustomCtrl] = useState(true);
  const [customAlt, setCustomAlt] = useState(false);
  const [customShift, setCustomShift] = useState(false);
  const [customMeta, setCustomMeta] = useState(false);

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
    wrapperEl: HTMLDivElement;
    rect: DOMRect | null;
  } | null>(null);

  const clearWidgetGesture = useCallback(() => {
    windowGestureCleanupRef.current?.();
    windowGestureCleanupRef.current = null;
    const g = widgetGestureRef.current;
    if (g?.timerId !== null && g?.timerId !== undefined) {
      window.clearTimeout(g.timerId);
    }
    widgetGestureRef.current = null;
    setActiveDragWidgetId(null);
  }, []);

  useEffect(() => clearWidgetGesture, [clearWidgetGesture]);

  const cancelLongPressDrag = useCallback(() => {
    const g = widgetGestureRef.current;
    if (!g || g.dragMode !== 'long-press-drag' || g.dragging) return;
    if (g.timerId !== null) {
      window.clearTimeout(g.timerId);
      g.timerId = null;
    }
    g.cancelledByMove = true;
  }, []);

  const isTapSuppressed = useCallback((widgetId: string) => {
    const until = suppressedTapUntilRef.current.get(widgetId);
    return typeof until === 'number' && Date.now() < until;
  }, []);

  const markVirtualMouseActivity = useCallback(() => {
    setMouseActivityNonce((n) => n + 1);
  }, []);

  const expandedVirtualMouseId =
    state.widgets.find((w) => w.kind === 'virtual-mouse' && !w.collapsed)?.id ?? null;

  useEffect(() => {
    if (!active || !state.visible || !expandedVirtualMouseId || editing || dragLockActive || activeDragWidgetId) {
      return;
    }
    const timer = window.setTimeout(() => {
      const current = stateRef.current;
      if (!current.widgets.some((w) => w.id === expandedVirtualMouseId && !w.collapsed)) {
        return;
      }
      updateState(toggleVirtualControlCollapsed(current, expandedVirtualMouseId));
    }, VIRTUAL_MOUSE_IDLE_SHRINK_MS);
    return () => window.clearTimeout(timer);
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
    if (!active || !quickActionWidgetId || activeDragWidgetId === quickActionWidgetId) {
      return;
    }
    const timer = window.setTimeout(() => {
      setQuickActionWidgetId(null);
    }, 4000);
    const handleWindowPointerDown = (event: PointerEvent) => {
      const targetEl = event.target as HTMLElement | null;
      if (targetEl?.closest(`[data-testid="virtual-widget-${quickActionWidgetId}"]`)) {
        return;
      }
      setQuickActionWidgetId(null);
    };
    window.addEventListener('pointerdown', handleWindowPointerDown, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointerdown', handleWindowPointerDown, true);
    };
  }, [active, activeDragWidgetId, quickActionWidgetId]);

  useEffect(() => {
    if (!active) {
      clearWidgetGesture();
      setEditing(false);
      setQuickActionWidgetId(null);
      setPickerOpen(false);
    }
  }, [active, clearWidgetGesture]);

  useEffect(() => {
    remoteVirtualControlsEditingSignalChannel.publish(active && editing);
    return () => {
      remoteVirtualControlsEditingSignalChannel.publish(false);
    };
  }, [active, editing]);

  useEffect(() => {
    if (!active) {
      return undefined;
    }
    return remoteVirtualControlsCommandChannel.subscribe((command) => {
      suppressedTapUntilRef.current.clear();
      setQuickActionWidgetId(null);
      if (command === 'toggle-visible') {
        const nextVisible = !stateRef.current.visible;
        updateState(setVirtualControlsVisible(stateRef.current, nextVisible));
        if (!nextVisible) {
          setEditing(false);
          setPickerOpen(false);
        }
        return;
      }
      if (command === 'toggle-edit') {
        if (!stateRef.current.visible) {
          updateState(setVirtualControlsVisible(stateRef.current, true));
          setEditing(true);
          return;
        }
        setEditing((prev) => {
          const next = !prev;
          if (!next) setPickerOpen(false);
          return next;
        });
        return;
      }
      if (command === 'open-picker') {
        if (!stateRef.current.visible) {
          updateState(setVirtualControlsVisible(stateRef.current, true));
        }
        setEditing(true);
        setPickerOpen(true);
        return;
      }
      if (command === 'toggle-opacity') {
        updateState(
          setVirtualControlsOpacityMode(
            stateRef.current,
            stateRef.current.opacityMode === 'standard' ? 'translucent' : 'standard',
          ),
        );
      }
    });
  }, [active, updateState]);

  if (!active) {
    return null;
  }

  const opacitySpec = VIRTUAL_CONTROL_OPACITY_TABLE[state.opacityMode];
  const shellGlass = buildPanelGlass(opacitySpec.panelAlpha);

  const activeLatchedModifierList = (): VirtualControlModifierKind[] =>
    VIRTUAL_CONTROL_MODIFIER_KEY_TABLE
      .filter((row) => latchedModifiers[row.modifier])
      .map((row) => row.modifier);

  const emitLatchedModifierChord = (phase: 'down' | 'up', activeMods: VirtualControlModifierKind[]) => {
    if (activeMods.length === 0) return;
    const hw = readRemoteWindowKeyboardMode() === 'hardware' || readRemoteWindowGameMode();
    for (const mod of activeMods) {
      const row = VIRTUAL_CONTROL_MODIFIER_KEY_TABLE.find((entry) => entry.modifier === mod);
      if (!row) continue;
      emitRemoteWindowActionInput(
        {
          kind: 'key',
          phase,
          key: row.key,
          code: row.codes[0]!,
          ctrlKey: mod === 'ctrl' || latchedModifiers.ctrl,
          altKey: mod === 'alt' || latchedModifiers.alt,
          shiftKey: mod === 'shift' || latchedModifiers.shift,
          metaKey: mod === 'meta' || latchedModifiers.meta,
          ...(hw ? { hardwareKeycode: true } : {}),
        },
        'reliable',
      );
    }
  };

  const moveCursorByDelta = (dx: number, dy: number, sensitivity?: number) => {
    const geometry = resolveSurfaceInputGeometry();
    if (!geometry) return;
    publishRemoteWindowInputContext();
    const nextPos = stepVirtualMousePosition(virtualMousePosRef.current, dx, dy, geometry, sensitivity);
    virtualMousePosRef.current = nextPos;
    setVirtualMousePos(nextPos);
    emitRemoteWindowActionInput(buildVirtualMouseMoveEvent(nextPos, geometry), 'continuous');
  };

  const syncCursorNearMouseWidget = (widget: VirtualControlWidget) => {
    const rect = containerRef.current?.getBoundingClientRect() ?? null;
    const geometry = resolveSurfaceInputGeometry();
    if (!rect || rect.width <= 0 || rect.height <= 0 || !geometry) return;
    const nextPos = alignVirtualCursorNearMouse(
      rect.left + widget.xPct * rect.width,
      rect.top + widget.yPct * rect.height,
      geometry,
    );
    virtualMousePosRef.current = nextPos;
    setVirtualMousePos(nextPos);
    publishRemoteWindowInputContext();
    emitRemoteWindowActionInput(buildVirtualMouseMoveEvent(nextPos, geometry), 'continuous');
  };

  const fireMouseClick = (button: 'left' | 'right' | 'middle') => {
    const geometry = resolveSurfaceInputGeometry();
    if (!geometry) return;
    publishRemoteWindowInputContext();
    if (button === 'left' && dragLockActive) {
      emitRemoteWindowActionInput(
        buildVirtualMousePointerEvent(virtualMousePosRef.current, geometry, 'up', 'left', 0),
        'reliable',
      );
      setDragLockActive(false);
      return;
    }
    const activeMods = activeLatchedModifierList();
    emitLatchedModifierChord('down', activeMods);
    emitRemoteWindowActionInput(buildVirtualMouseClickEvent(virtualMousePosRef.current, geometry, button), 'reliable');
    emitLatchedModifierChord('up', activeMods);
  };

  const toggleMouseDragLock = () => {
    const geometry = resolveSurfaceInputGeometry();
    if (!geometry) return;
    publishRemoteWindowInputContext();
    const next = !dragLockActive;
    emitRemoteWindowActionInput(
      buildVirtualMousePointerEvent(
        virtualMousePosRef.current,
        geometry,
        next ? 'down' : 'up',
        'left',
        next ? 1 : 0,
      ),
      'reliable',
    );
    setDragLockActive(next);
  };

  const fireMouseWheel = (deltaY: number) => {
    const geometry = resolveSurfaceInputGeometry();
    if (!geometry) return;
    publishRemoteWindowInputContext();
    emitRemoteWindowActionInput(buildVirtualMouseScrollEvent(virtualMousePosRef.current, geometry, deltaY), 'continuous');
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
    if (mod) {
      setLatchedModifiers((prev) => ({ ...prev, [mod]: !prev[mod] }));
      return;
    }
    emitKeyTap(spec);
  };

  const applyWidgetReposition = (
    g: NonNullable<typeof widgetGestureRef.current>,
    clientX: number,
    clientY: number,
  ) => {
    const rect = g.rect && g.rect.width > 0 && g.rect.height > 0
      ? g.rect
      : containerRef.current?.getBoundingClientRect() ?? null;
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    g.rect = rect;
    if (g.startCenterX === null || g.startCenterY === null) {
      g.startCenterX = g.widgetXPct * rect.width;
      g.startCenterY = g.widgetYPct * rect.height;
    }
    const xPct = (g.startCenterX + (clientX - g.startX)) / rect.width;
    const yPct = (g.startCenterY + (clientY - g.startY)) / rect.height;
    updateState(moveVirtualControlWidget(stateRef.current, g.widgetId, xPct, yPct));
  };

  const processWidgetPointerMove = (
    pointerId: number,
    clientX: number,
    clientY: number,
    rawEvent?: { preventDefault?: () => void; stopPropagation?: () => void },
  ) => {
    const g = widgetGestureRef.current;
    if (!g || g.pointerId !== pointerId) return;
    const dist = Math.hypot(clientX - g.startX, clientY - g.startY);

    if (g.dragMode === 'immediate-drag') {
      if (!g.dragging && dist <= SHORT_DRAG_THRESHOLD_PX) return;
      if (!g.dragging) {
        g.dragging = true;
        suppressedTapUntilRef.current.set(g.widgetId, Date.now() + 500);
        try {
          g.wrapperEl.setPointerCapture?.(g.pointerId);
        } catch {
          // Ignore pointer capture errors when pointer originates outside ArkWeb frame.
        }
        setActiveDragWidgetId(g.widgetId);
      }
      rawEvent?.preventDefault?.();
      rawEvent?.stopPropagation?.();
      applyWidgetReposition(g, clientX, clientY);
      if (g.syncCursorWithMouse) {
        const stepDx = clientX - g.lastX;
        const stepDy = clientY - g.lastY;
        g.lastX = clientX;
        g.lastY = clientY;
        if (stepDx !== 0 || stepDy !== 0) {
          moveCursorByDelta(stepDx, stepDy, 1.0);
        }
      }
      if (g.isVirtualMouse) {
        markVirtualMouseActivity();
      }
      return;
    }

    if (!g.dragging) {
      if (!g.cancelledByMove && dist > LONG_PRESS_CANCEL_PX) {
        if (g.timerId !== null) {
          window.clearTimeout(g.timerId);
          g.timerId = null;
        }
        g.cancelledByMove = true;
      }
      return;
    }

    rawEvent?.preventDefault?.();
    rawEvent?.stopPropagation?.();
    applyWidgetReposition(g, clientX, clientY);
  };

  const processWidgetPointerUp = (
    pointerId: number,
    rawEvent?: { stopPropagation?: () => void },
  ) => {
    const g = widgetGestureRef.current;
    if (!g || g.pointerId !== pointerId) return;
    const wasDragging = g.dragging;
    const wasCollapsedBallTap = g.isCollapsedMouseBall && !editing && !wasDragging;
    const wasVirtualMouse = g.isVirtualMouse;
    const widgetId = g.widgetId;
    clearWidgetGesture();
    rawEvent?.stopPropagation?.();
    if (wasDragging) {
      suppressedTapUntilRef.current.set(widgetId, Date.now() + 400);
      if (wasVirtualMouse) {
        markVirtualMouseActivity();
      }
      return;
    }
    if (wasCollapsedBallTap) {
      const nextState = toggleVirtualControlCollapsed(stateRef.current, widgetId);
      updateState(nextState);
      const expandedWidget = nextState.widgets.find((item) => item.id === widgetId);
      if (expandedWidget) {
        syncCursorNearMouseWidget(expandedWidget);
      }
      markVirtualMouseActivity();
    }
  };

  const processWidgetPointerCancel = (pointerId: number) => {
    const g = widgetGestureRef.current;
    if (!g || g.pointerId !== pointerId) return;
    clearWidgetGesture();
  };

  const attachWindowGestureListeners = () => {
    if (typeof window === 'undefined') return;
    windowGestureCleanupRef.current?.();
    const onWindowMove = (ev: PointerEvent) => {
      if (handledGestureNativeEventsRef.current.has(ev)) return;
      handledGestureNativeEventsRef.current.add(ev);
      processWidgetPointerMove(ev.pointerId, ev.clientX, ev.clientY, ev);
    };
    const onWindowUp = (ev: PointerEvent) => {
      if (handledGestureNativeEventsRef.current.has(ev)) return;
      handledGestureNativeEventsRef.current.add(ev);
      processWidgetPointerUp(ev.pointerId, ev);
    };
    const onWindowCancel = (ev: PointerEvent) => {
      if (handledGestureNativeEventsRef.current.has(ev)) return;
      handledGestureNativeEventsRef.current.add(ev);
      processWidgetPointerCancel(ev.pointerId);
    };
    window.addEventListener('pointermove', onWindowMove);
    window.addEventListener('pointerup', onWindowUp);
    window.addEventListener('pointercancel', onWindowCancel);
    windowGestureCleanupRef.current = () => {
      window.removeEventListener('pointermove', onWindowMove);
      window.removeEventListener('pointerup', onWindowUp);
      window.removeEventListener('pointercancel', onWindowCancel);
    };
  };

  const handleWidgetPointerDown = (event: ReactPointerEvent<HTMLDivElement>, widget: VirtualControlWidget) => {
    const targetEl = event.target as HTMLElement | null;
    if (targetEl?.closest('[data-virtual-remove-btn="true"]')) {
      return;
    }
    event.stopPropagation();
    suppressedTapUntilRef.current.delete(widget.id);
    if (quickActionWidgetId && quickActionWidgetId !== widget.id) {
      setQuickActionWidgetId(null);
    }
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
    if (dragMode === 'widget-local') {
      return;
    }
    clearWidgetGesture();
    const rect = containerRef.current?.getBoundingClientRect() ?? null;
    const validRect = rect && rect.width > 0 && rect.height > 0 ? rect : null;
    const wrapperEl = event.currentTarget;
    const startCenterX = validRect ? widget.xPct * validRect.width : null;
    const startCenterY = validRect ? widget.yPct * validRect.height : null;
    const syncCursorWithMouse = !editing && isVirtualMouse && !widget.collapsed && !isDragHandle;

    if (dragMode === 'immediate-drag') {
      const startDraggingImmediately = editing && !isVirtualMouse;
      widgetGestureRef.current = {
        pointerId: event.pointerId,
        widgetId: widget.id,
        dragMode,
        isCollapsedMouseBall,
        isVirtualMouse,
        syncCursorWithMouse,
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
        wrapperEl,
        rect: validRect,
      };
      attachWindowGestureListeners();
      if (startDraggingImmediately) {
        try {
          wrapperEl.setPointerCapture?.(event.pointerId);
        } catch {
          // Ignore pointer capture errors when target is synthetic.
        }
        setActiveDragWidgetId(widget.id);
      }
      return;
    }

    const timerId = window.setTimeout(() => {
      const activeGesture = widgetGestureRef.current;
      if (
        !activeGesture
        || activeGesture.pointerId !== event.pointerId
        || activeGesture.widgetId !== widget.id
        || activeGesture.cancelledByMove
      ) {
        return;
      }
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
    }, LONG_PRESS_MOVE_MS);

    widgetGestureRef.current = {
      pointerId: event.pointerId,
      widgetId: widget.id,
      dragMode,
      isCollapsedMouseBall,
      isVirtualMouse,
      syncCursorWithMouse,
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
      wrapperEl,
      rect: validRect,
    };
    attachWindowGestureListeners();
  };

  const handleWidgetPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const nativeEv = event.nativeEvent;
    if (nativeEv) {
      if (handledGestureNativeEventsRef.current.has(nativeEv)) return;
      handledGestureNativeEventsRef.current.add(nativeEv);
    }
    processWidgetPointerMove(event.pointerId, event.clientX, event.clientY, event);
  };

  const handleWidgetPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const nativeEv = event.nativeEvent;
    if (nativeEv) {
      if (handledGestureNativeEventsRef.current.has(nativeEv)) return;
      handledGestureNativeEventsRef.current.add(nativeEv);
    }
    processWidgetPointerUp(event.pointerId, event);
  };

  const handleWidgetPointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    const nativeEv = event.nativeEvent;
    if (nativeEv) {
      if (handledGestureNativeEventsRef.current.has(nativeEv)) return;
      handledGestureNativeEventsRef.current.add(nativeEv);
    }
    processWidgetPointerCancel(event.pointerId);
  };

  const toggleEditorMode = () => {
    suppressedTapUntilRef.current.clear();
    setQuickActionWidgetId(null);
    if (!stateRef.current.visible) {
      updateState(setVirtualControlsVisible(stateRef.current, true));
      setEditing(true);
      return;
    }
    setEditing((prev) => {
      const next = !prev;
      if (!next) setPickerOpen(false);
      return next;
    });
  };

  const layerNode = (
    <div
      ref={containerRef}
      data-testid="remote-window-virtual-space-layer"
      data-layer="independent"
      onContextMenu={(event) => event.preventDefault()}
      style={{
        position: 'fixed',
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
                  onClick={() => setPickerOpen(true)}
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
                onContextMenu={(event) => event.preventDefault()}
                onPointerDown={(event) => handleWidgetPointerDown(event, widget)}
                onPointerMove={handleWidgetPointerMove}
                onPointerUp={handleWidgetPointerUp}
                onPointerCancel={handleWidgetPointerCancel}
                style={{
                  position: 'absolute',
                  left: `${widget.xPct * 100}%`,
                  top: `${widget.yPct * 100}%`,
                  transform: isDraggingThis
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

                <RemoteWindowVirtualControlWidgetItem
                  widget={widget}
                  editing={editing}
                  dragging={isDraggingThis}
                  panelAlpha={opacitySpec.panelAlpha}
                  dragLockActive={dragLockActive}
                  latchedModifiers={latchedModifiers}
                  isTapSuppressed={isTapSuppressed}
                  onCancelLongPressDrag={cancelLongPressDrag}
                  onFireMouseClick={fireMouseClick}
                  onToggleMouseDragLock={toggleMouseDragLock}
                  onFireMouseWheel={fireMouseWheel}
                  onPressVirtualKey={pressVirtualKey}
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

      {/* Built-in Preset & Custom Key Picker */}
      {editing && pickerOpen && (
        <div
          data-testid="virtual-controls-picker"
          onPointerDown={stopBubble}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 440,
            background: 'rgba(6, 10, 18, 0.56)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
            pointerEvents: 'auto',
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setPickerOpen(false);
          }}
        >
          <div
            style={{
              width: 'min(440px, 100%)',
              maxHeight: '80dvh',
              overflow: 'auto',
              borderRadius: 16,
              padding: 14,
              background: 'var(--zterm-panel-bg, #151c28)',
              border: '1px solid var(--zterm-panel-border, rgba(255,255,255,0.16))',
              color: 'var(--zterm-panel-text, #f1f5f9)',
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <strong style={{ fontSize: 14 }}>添加虚拟键鼠与快捷键</strong>
              <button type="button" onClick={() => setPickerOpen(false)} style={editBarBtnStyle}>关闭</button>
            </div>

            {PICKER_CATEGORIES.map((group) => (
              <div key={group.category} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={{ fontSize: 11, opacity: 0.72 }}>{group.title}</span>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {VIRTUAL_CONTROL_PRESET_TABLE
                    .filter((preset) => preset.category === group.category)
                    .map((preset) => {
                      const added = state.widgets.some((w) => w.id === preset.presetId);
                      return (
                        <button
                          key={preset.presetId}
                          type="button"
                          data-testid={`virtual-preset-${preset.presetId}`}
                          onClick={() => {
                            updateState(
                              added
                                ? removeVirtualControlWidget(state, preset.presetId)
                                : addVirtualControlWidget(state, preset.presetId),
                            );
                          }}
                          style={{
                            padding: '6px 10px',
                            borderRadius: 10,
                            border: '1px solid var(--zterm-panel-border, rgba(255,255,255,0.2))',
                            background: added ? 'var(--zterm-settings-accent, #60a5fa)' : 'transparent',
                            color: added ? 'var(--zterm-settings-accent-text, #0f172a)' : 'inherit',
                            fontSize: 12,
                            cursor: 'pointer',
                          }}
                          title={preset.description}
                        >
                          {added ? `✓ ${preset.label}` : `+ ${preset.label}`}
                        </button>
                      );
                    })}
                </div>
              </div>
            ))}

            <div
              style={{
                borderTop: '1px solid var(--zterm-panel-border, rgba(255,255,255,0.12))',
                paddingTop: 10,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <strong style={{ fontSize: 12 }}>自定义虚拟按键</strong>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <input
                  type="text"
                  aria-label="自定义按键名称"
                  value={customLabel}
                  onChange={(e) => setCustomLabel(e.currentTarget.value)}
                  placeholder="显示名称"
                  style={{
                    width: 92,
                    padding: '5px 8px',
                    borderRadius: 8,
                    border: '1px solid var(--zterm-panel-border)',
                    background: 'transparent',
                    color: 'inherit',
                    fontSize: 12,
                  }}
                />
                <select
                  aria-label="自定义按键键值"
                  value={customKeyIndex}
                  onChange={(e) => setCustomKeyIndex(Number(e.currentTarget.value))}
                  style={{
                    padding: '5px 8px',
                    borderRadius: 8,
                    border: '1px solid var(--zterm-panel-border)',
                    background: '#182230',
                    color: '#f3f6fb',
                    fontSize: 12,
                  }}
                >
                  {CUSTOM_KEY_CHOICES.map((c, idx) => (
                    <option key={c.spec.code} value={idx}>{c.label}</option>
                  ))}
                </select>
                <label style={{ fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                  <input type="checkbox" checked={customCtrl} onChange={(e) => setCustomCtrl(e.currentTarget.checked)} /> Ctrl
                </label>
                <label style={{ fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                  <input type="checkbox" checked={customAlt} onChange={(e) => setCustomAlt(e.currentTarget.checked)} /> Alt
                </label>
                <label style={{ fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                  <input type="checkbox" checked={customShift} onChange={(e) => setCustomShift(e.currentTarget.checked)} /> Shift
                </label>
                <label style={{ fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                  <input type="checkbox" checked={customMeta} onChange={(e) => setCustomMeta(e.currentTarget.checked)} /> Win
                </label>
                <button
                  type="button"
                  data-testid="virtual-custom-key-add"
                  onClick={() => {
                    const chosen = CUSTOM_KEY_CHOICES[customKeyIndex];
                    if (!chosen) return;
                    updateState(
                      addCustomVirtualKeyWidget(state, {
                        label: customLabel || chosen.label,
                        keySpec: {
                          ...chosen.spec,
                          ...(customCtrl ? { ctrlKey: true } : {}),
                          ...(customAlt ? { altKey: true } : {}),
                          ...(customShift ? { shiftKey: true } : {}),
                          ...(customMeta ? { metaKey: true } : {}),
                        },
                      }),
                    );
                  }}
                  style={editBarBtnAccentStyle}
                >
                  添加
                </button>
              </div>
            </div>
          </div>
        </div>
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
