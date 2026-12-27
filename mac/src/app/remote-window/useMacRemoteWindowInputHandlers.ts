import { MAC_REMOTE_KEY_DOWN_RULES } from './useMacRemoteWindowInputHandlers.tables.generated';
// @policy-pep
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type CompositionEvent as ReactCompositionEvent,
  type FocusEvent as ReactFocusEvent,
  type FormEvent as ReactFormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import {
  isAndroidRemoteTarget,
  readRemoteWindowGameMode,
  resolveRemoteWindowDisplaySourceSize,
  resolveRemoteWindowNormalizedPoint,
  resolveRemoteWindowSourceRect,
  resolveRenderedMediaContentRect,
  resolveZoomedContentRect,
  type RemoteWindowDisplayMode,
  type RemoteWindowKeyboardMode,
  type RemoteWindowStreamTargetManifest,
} from '@zterm/shared';
import { decideWorkspaceOrdered } from '@zterm/shared/workspace/workspace-policy-wasm';
import type { MacRemoteWindowClient, MacRemoteWindowTransportPort } from './MacRemoteWindowClient';
import {
  isPointInsideRect,
  resolveMacStageContextMenuAction,
  resolveStageRenderedMediaRect,
} from './mac-stage-context-menu-policy';
import {
  decideMacTouchLongPress,
  decideMacTouchMove,
  decideMacTouchPointerDown,
  decideMacTouchSettle,
  isPointBlockedByCroppedBox,
  resolvePanelVideoAtPoint,
} from './mac-touch-gesture-policy';

type InputPoint = NonNullable<ReturnType<typeof resolveRemoteWindowNormalizedPoint>>;
type InputOwner = { client: MacRemoteWindowClient; streamId: string; targetId: string };

function isCurrentInputOwner(owner: InputOwner): boolean {
  const { streamId, activeTarget } = owner.client.getSnapshot();
  return owner.streamId === streamId && owner.targetId === activeTarget?.streamTargetId;
}

const BARE_MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock']);
const IME_VERIFICATION_ECHO_MS = 1500;
const TOUCH_SCROLL_SLOP_PX = 8;
const TOUCH_LONG_PRESS_MS = 500;

type ActiveTouchGesture =
  | {
      mode: 'pending';
      pointerId: number;
      startClientX: number;
      startClientY: number;
      lastClientX: number;
      lastClientY: number;
      startPoint: InputPoint;
      timer: number | null;
      owner: InputOwner;
    }
  | {
      mode: 'scroll';
      pointerId: number;
      gestureId: string;
      lastClientX: number;
      lastClientY: number;
      lastPoint: InputPoint;
      owner: InputOwner;
    }
  | {
      mode: 'drag';
      pointerId: number;
      lastPoint: InputPoint;
      owner: InputOwner;
    };

function emitMacInputDiag(entry: {
  src: string;
  phase?: string;
  code?: string;
  metaKey?: boolean;
  inputType?: string;
  textLen?: number;
  isComposing?: boolean;
  action?: string;
  active?: boolean;
}): void {
  const logger = (typeof window !== 'undefined'
    ? (window as unknown as { ztermMac?: { remoteWindow?: { logInputDiag?: (e: typeof entry) => void } } }).ztermMac?.remoteWindow?.logInputDiag
    : undefined);
  logger?.(entry);
}

export type MacRemoteKeyDownAction =
  | 'ignore'
  | 'pass-to-ime'
  | 'refocus-ime-and-pass'
  | 'refocus-ime-and-send-text'
  | 'send-key-without-prevent'
  | 'prevent-and-send-key';

export type MacRemoteKeyDownRule = {
  readonly isComposing?: boolean;
  readonly isPlainPrintable?: boolean;
  readonly hardwarePassthrough?: boolean;
  readonly isImeInputFocused?: boolean;
  readonly isBareModifier?: boolean;
  readonly isRepeat?: boolean;
  readonly action: MacRemoteKeyDownAction;
};


export function resolveMacRemoteKeyDownAction(input: {
  isComposing: boolean;
  isPlainPrintable: boolean;
  hardwarePassthrough: boolean;
  isImeInputFocused: boolean;
  isBareModifier?: boolean;
  isRepeat?: boolean;
}): MacRemoteKeyDownAction {
  const normalized = {
    isComposing: input.isComposing,
    isPlainPrintable: input.isPlainPrintable,
    hardwarePassthrough: input.hardwarePassthrough,
    isImeInputFocused: input.isImeInputFocused,
    isBareModifier: Boolean(input.isBareModifier),
    isRepeat: Boolean(input.isRepeat),
  };
  return decideWorkspaceOrdered(MAC_REMOTE_KEY_DOWN_RULES, normalized).action;
}

export interface UseMacRemoteWindowInputHandlersOptions {
  phase: string;
  active?: boolean;
  streamId: string | null;
  transport: MacRemoteWindowTransportPort | null;
  activeTarget: RemoteWindowStreamTargetManifest | null;
  displayMode: RemoteWindowDisplayMode;
  keyboardMode?: RemoteWindowKeyboardMode;
  centeredVideo?: boolean;
  disabled?: boolean;
  clientRef: MutableRefObject<MacRemoteWindowClient | null>;
  surfaceRef: RefObject<HTMLDivElement | null>;
  videoRef: RefObject<HTMLVideoElement | null>;
  croppedBoxRef?: RefObject<HTMLDivElement | null>;
  stageMode?: string;
  imeInputRef: RefObject<HTMLTextAreaElement | null>;
  onStageFocusedChange: (focused: boolean) => void;
  onNonRenderedContextMenu?: (anchor: { left: number; top: number }) => void;
}

/**
 * Single owner for Mac remote-window pointer coordinate projection, pointer/wheel/key
 * dispatch, IME hidden-textarea composition, and modifier release on blur/visibilitychange.
 */
export function useMacRemoteWindowInputHandlers({
  phase,
  active = true,
  streamId,
  transport,
  activeTarget,
  displayMode,
  keyboardMode = 'auto',
  centeredVideo = false,
  disabled = false,
  clientRef,
  surfaceRef,
  videoRef,
  croppedBoxRef,
  stageMode,
  imeInputRef,
  onStageFocusedChange,
  onNonRenderedContextMenu,
}: UseMacRemoteWindowInputHandlersOptions) {
  const isComposingRef = useRef(false);
  const lastCompositionCommitRef = useRef<{ text: string; at: number }>({ text: '', at: 0 });
  const echoedImeValueRef = useRef('');
  const echoClearTimerRef = useRef<number | null>(null);
  const sentKeyDownCodesRef = useRef<Set<string>>(new Set());
  const [imeAnchor] = useState<{ left: number; top: number }>({ left: 24, top: 24 });
  const lastPointerMoveSentRef = useRef(0);
  const activeRemotePointerRef = useRef<{
    domPointerId: number;
    pointerId: number;
    button: 'left' | 'middle' | 'right';
    point: InputPoint;
    owner: InputOwner;
  } | null>(null);
  const activeTouchGestureRef = useRef<ActiveTouchGesture | null>(null);
  const wheelGestureRef = useRef<{ id: string; timer: number; point: InputPoint; owner: InputOwner } | null>(null);
  const targetId = activeTarget?.streamTargetId;

  const getInputOwner = useCallback((): InputOwner | null => {
const client = clientRef.current;
if ((!client || !streamId || disabled || phase !== 'streaming')) return null;
const snap = client.getSnapshot();
const liveTargetId = snap.activeTarget?.streamTargetId ?? targetId;
return liveTargetId && snap.streamId === streamId
  ? { client, streamId: snap.streamId, targetId: liveTargetId }
  : null;
}, [clientRef, disabled, phase, streamId, targetId]);

  const forceReleaseStalePointer = useCallback(() => {
const stale = activeRemotePointerRef.current;
if ((!stale)) return;
activeRemotePointerRef.current = null;
if ((!isCurrentInputOwner(stale.owner))) return;
stale.owner.client.sendInput({
      kind: 'pointer',
      phase: 'up',
      pointerId: stale.pointerId,
      button: stale.button,
      buttons: 0,
      shiftKey: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      ...stale.point,
    }, 'reliable');
}, []);

  const settleTouchGesture = useCallback((mode: 'cancel' | 'up', pointOverride?: InputPoint) => {
    const touch = activeTouchGestureRef.current;
    const ownerCurrent = touch ? isCurrentInputOwner(touch.owner) : false;
    const decision = decideMacTouchSettle({
      hasTouch: Boolean(touch),
      touchMode: touch ? touch.mode : 'none',
      isCurrentOwner: ownerCurrent,
      settleMode: mode,
    });
    activeTouchGestureRef.current = null;
    if (touch && decision.clearTimer && touch.mode === 'pending' && touch.timer !== null) {
      window.clearTimeout(touch.timer);
      touch.timer = null;
    }
    if (!touch || decision.action === 'noop') return;
    const pt = pointOverride ?? (touch.mode === 'pending' ? touch.startPoint : touch.lastPoint);
    const dispatchByAction: Record<'click' | 'scroll-end' | 'pointer-up', () => void> = {
      click: () => touch.owner.client.sendInput({
        kind: 'click',
        pointerId: touch.pointerId || 1,
        button: 'left',
        clickCount: 1,
        moveCursor: false,
        ...pt,
      }, 'reliable'),
      'scroll-end': () => touch.owner.client.sendInput({
        kind: 'scroll',
        phase: 'end',
        gestureId: touch.mode === 'scroll' ? touch.gestureId : '',
        unit: 'pixel',
        deltaX: 0,
        deltaY: 0,
        moveCursor: false,
        ...pt,
      }, 'continuous'),
      'pointer-up': () => touch.owner.client.sendInput({
        kind: 'pointer',
        phase: 'up',
        pointerId: touch.pointerId || 1,
        button: 'left',
        buttons: 0,
        shiftKey: false,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        ...pt,
      }, 'reliable'),
    };
    dispatchByAction[decision.action]();
  }, []);

  const finishWheelGesture = useCallback(() => {
const wheel = wheelGestureRef.current;
if ((!wheel)) return;
wheelGestureRef.current = null;
window.clearTimeout(wheel.timer);
if ((!isCurrentInputOwner(wheel.owner))) return;
wheel.owner.client.sendInput({
      kind: 'scroll',
      phase: 'end',
      gestureId: wheel.id,
      unit: 'pixel',
      deltaX: 0,
      deltaY: 0,
      moveCursor: false,
      ...wheel.point,
    }, 'continuous');
}, []);

  // Settle the old binding before the stage's passive transport cleanup swaps clients.
  useLayoutEffect(() => () => {
      forceReleaseStalePointer();
      settleTouchGesture('cancel');
      finishWheelGesture();
            if ((echoClearTimerRef.current !== null)) {
      window.clearTimeout(echoClearTimerRef.current!);
      echoClearTimerRef.current = null;
      }
      echoedImeValueRef.current = '';
      isComposingRef.current = false;
      lastCompositionCommitRef.current = { text: '', at: 0 };
      sentKeyDownCodesRef.current.clear();
      lastPointerMoveSentRef.current = -Infinity;
    }, [disabled, finishWheelGesture, forceReleaseStalePointer, phase, settleTouchGesture, streamId, targetId, transport]);

  const isHardwareKeycode = keyboardMode === 'hardware' || readRemoteWindowGameMode();
  const focusImeInput = useCallback(() => {
    imeInputRef.current?.focus({ preventScroll: true });
  }, [imeInputRef]);

  const clearImeVerificationEcho = useCallback(() => {
        if ((echoClearTimerRef.current !== null)) {
    window.clearTimeout(echoClearTimerRef.current!);
    echoClearTimerRef.current = null;
    }
    echoedImeValueRef.current = '';
        if ((!isComposingRef.current && imeInputRef.current)) imeInputRef.current!.value = '';
  }, [imeInputRef]);

  const recordImeVerificationEcho = useCallback((text: string) => {
        if ((echoClearTimerRef.current !== null)) {
    window.clearTimeout(echoClearTimerRef.current!);
    echoClearTimerRef.current = null;
    }
        if ((!text)) {
      echoedImeValueRef.current = '';
      return;
    }
    {
      echoedImeValueRef.current = text;
      const el = imeInputRef.current;
            if ((el && !isComposingRef.current)) {
      el.value = text;
      el.setSelectionRange?.(text.length, text.length);
      }
      echoClearTimerRef.current = window.setTimeout(() => {
        echoClearTimerRef.current = null;
                if ((echoedImeValueRef.current === text && !isComposingRef.current)) {
        echoedImeValueRef.current = '';
                if ((imeInputRef.current)) imeInputRef.current!.value = '';
        }
      }, IME_VERIFICATION_ECHO_MS);
    }
  }, [imeInputRef]);

  const sendImeText = useCallback((text: string) => (!text) ? undefined : (() => {
clientRef.current?.sendInput({
      kind: 'key',
      phase: 'down',
      key: text,
      code: '',
      text,
      ...(isHardwareKeycode ? { hardwareKeycode: true } : {}),
    }, 'reliable');
})(), [clientRef, isHardwareKeycode]);

  const releaseAllRemoteModifiers = useCallback(() => {
    forceReleaseStalePointer();
    settleTouchGesture('cancel');
    finishWheelGesture();
        if ((echoClearTimerRef.current !== null)) {
    window.clearTimeout(echoClearTimerRef.current!);
    echoClearTimerRef.current = null;
    }
    echoedImeValueRef.current = '';
    const pendingImeText = isComposingRef.current ? (imeInputRef.current?.value || '') : '';
        if ((pendingImeText && imeInputRef.current)) imeInputRef.current!.value = '';
    isComposingRef.current = false;
        if ((pendingImeText && active && !disabled)) {
    lastCompositionCommitRef.current = { text: pendingImeText, at: performance.now() };
    sendImeText(pendingImeText);
    }
    sentKeyDownCodesRef.current.clear();
    clientRef.current?.sendInput({
      kind: 'key',
      phase: 'up',
      key: 'ReleaseAll',
      code: 'ReleaseAll',
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
    }, 'reliable');
  }, [active, clientRef, disabled, finishWheelGesture, forceReleaseStalePointer, imeInputRef, sendImeText, settleTouchGesture]);

  useEffect(() => {
        if ((!active)) releaseAllRemoteModifiers();
  }, [active, releaseAllRemoteModifiers]);

  useEffect(() => {
    const onWinBlur = () => releaseAllRemoteModifiers();
    const onVisChange = () => {
      if ((document.hidden)) { releaseAllRemoteModifiers(); }
    };
    window.addEventListener('blur', onWinBlur);
    document.addEventListener('visibilitychange', onVisChange);
    return () => {
      window.removeEventListener('blur', onWinBlur);
      document.removeEventListener('visibilitychange', onVisChange);
    };
  }, [releaseAllRemoteModifiers]);

  const mapPointerPoint = useCallback((clientX: number, clientY: number) => (disabled) ? (null) : (() => {
const surface = surfaceRef.current;
if ((!surface || !activeTarget)) return null;
{
  const surfaceRect = surface.getBoundingClientRect();
  const panelVideos = surface.querySelectorAll?.('video[data-panel-video]') as NodeListOf<HTMLVideoElement> | undefined;
  const video = resolvePanelVideoAtPoint(panelVideos, clientX, clientY, videoRef.current);
  if ((video && video.dataset?.panelCropped === 'true')) {
    const boxRect = croppedBoxRef?.current?.getBoundingClientRect();
    if (isPointBlockedByCroppedBox(clientX, clientY, boxRect)) return null;
    const vRect = video!.getBoundingClientRect();
        if ((vRect.width > 0 && vRect.height > 0)) {
      const contentRect = {
        left: vRect.left - surfaceRect.left,
        top: vRect.top - surfaceRect.top,
        width: vRect.width,
        height: vRect.height,
      };
      return resolveRemoteWindowNormalizedPoint(
        { left: surfaceRect.left, top: surfaceRect.top, width: surfaceRect.width, height: surfaceRect.height },
        contentRect,
        resolveRemoteWindowSourceRect(activeTarget),
        clientX,
        clientY,
      );
    }
  }
  const intrinsicWidth = video?.videoWidth || 0;
  const intrinsicHeight = video?.videoHeight || 0;
  const sourceSize = resolveRemoteWindowDisplaySourceSize(
        activeTarget,
        intrinsicWidth > 0 && intrinsicHeight > 0 ? { width: intrinsicWidth, height: intrinsicHeight } : null,
      );
  const rendered = video
        ? resolveRenderedMediaContentRect(surfaceRect, video.getBoundingClientRect(), sourceSize.width, sourceSize.height)
        : null;
  const baseRect = rendered ?? resolveZoomedContentRect(
        { width: surfaceRect.width, height: surfaceRect.height },
        sourceSize,
        { scale: 1, panX: 0, panY: 0 },
        displayMode,
      ).content;
  const contentRect = baseRect;
  return resolveRemoteWindowNormalizedPoint(
        { left: surfaceRect.left, top: surfaceRect.top, width: surfaceRect.width, height: surfaceRect.height },
        contentRect,
        resolveRemoteWindowSourceRect(activeTarget),
        clientX,
        clientY,
      );
}
})(), [activeTarget, centeredVideo, disabled, displayMode, surfaceRef, videoRef]);

  const releaseRemotePointer = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
const touch = activeTouchGestureRef.current;
if (touch && touch.pointerId === event.pointerId) {
  const pt = event.type === 'pointerup' ? mapPointerPoint(event.clientX, event.clientY) ?? undefined : undefined;
  settleTouchGesture(event.type === 'pointerup' ? 'up' : 'cancel', pt);
  if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  return;
}
const pointer = activeRemotePointerRef.current;
if ((!pointer || pointer.domPointerId !== event.pointerId)) return;
activeRemotePointerRef.current = null;
if ((isCurrentInputOwner(pointer.owner))) pointer.owner.client.sendInput({
    kind: 'pointer',
    phase: 'up',
    pointerId: pointer.pointerId,
    button: pointer.button,
    buttons: 0,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    ...(event.type === 'pointerup' ? mapPointerPoint(event.clientX, event.clientY) ?? pointer.point : pointer.point),
  }, 'reliable');
if ((event.currentTarget.hasPointerCapture?.(pointer.domPointerId))) event.currentTarget.releasePointerCapture(pointer.domPointerId);
}, [mapPointerPoint, settleTouchGesture]);

  const handleSurfaceFocus = useCallback((e: ReactFocusEvent<HTMLDivElement>) => {
    onStageFocusedChange(true);
        if ((e.target === surfaceRef.current)) focusImeInput();
  }, [focusImeInput, onStageFocusedChange, surfaceRef]);

  const handleSurfaceBlur = useCallback((e: ReactFocusEvent<HTMLDivElement>) => {
        if ((!e.currentTarget.contains(e.relatedTarget as Node | null))) {
    onStageFocusedChange(false);
    releaseAllRemoteModifiers();
    }
  }, [onStageFocusedChange, releaseAllRemoteModifiers]);

  const handlePointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
e.preventDefault();
const rect = e.currentTarget.getBoundingClientRect();
const anchorLeft = Math.max(8, Math.min(Math.max(8, rect.width - 24), Math.round(e.clientX - rect.left)));
const anchorTop = Math.max(8, Math.min(Math.max(8, rect.height - 24), Math.round(e.clientY - rect.top)));
if ((imeInputRef.current)) {
  imeInputRef.current.style.left = `${anchorLeft}px`;
  imeInputRef.current.style.top = `${anchorTop}px`;
}
focusImeInput();
const owner = getInputOwner();
if ((!owner)) return;
{
  const pointerDownAction = decideMacTouchPointerDown({
    isTouchPointer: e.pointerType === 'touch',
    isAndroidTarget: isAndroidRemoteTarget(activeTarget),
  });
  if (pointerDownAction === 'touch-gesture') {
    if (activeTouchGestureRef.current) settleTouchGesture('cancel');
    isComposingRef.current = false;
    const pt = mapPointerPoint(e.clientX, e.clientY);
    if (!pt) return;
    const pointerId = e.pointerId || 1;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    const pending: ActiveTouchGesture = {
      mode: 'pending',
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      lastClientX: e.clientX,
      lastClientY: e.clientY,
      startPoint: pt,
      timer: null,
      owner,
    };
    pending.timer = window.setTimeout(() => {
      const current = activeTouchGestureRef.current;
      const matchesPending = Boolean(
        current && current.mode === 'pending' && current.pointerId === pending.pointerId,
      );
      const longPressAction = decideMacTouchLongPress({
        matchesPendingPointer: matchesPending,
        isCurrentOwner: matchesPending && current ? isCurrentInputOwner(current.owner) : false,
      });
      if (longPressAction === 'noop' || !current || current.mode !== 'pending') return;
      current.timer = null;
      if (longPressAction === 'clear-stale') {
        activeTouchGestureRef.current = null;
        return;
      }
      activeTouchGestureRef.current = {
        mode: 'drag',
        pointerId: current.pointerId,
        lastPoint: current.startPoint,
        owner: current.owner,
      };
      current.owner.client.sendInput({
        kind: 'pointer',
        phase: 'down',
        pointerId,
        button: 'left',
        buttons: 1,
        shiftKey: false,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        ...current.startPoint,
      }, 'reliable');
    }, TOUCH_LONG_PRESS_MS);
    activeTouchGestureRef.current = pending;
    return;
  }
  if ((activeRemotePointerRef.current)) {
  // Never lock out future clicks if a prior pointerup was missed (e.g. off-window drag or blur).
  forceReleaseStalePointer();
  }
  isComposingRef.current = false;
  const pt = mapPointerPoint(e.clientX, e.clientY);
    if ((!pt)) return;
  {
    const button = e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left';
    const wirePointerId = e.pointerId || 1;
    activeRemotePointerRef.current = { domPointerId: e.pointerId, pointerId: wirePointerId, button, point: pt, owner };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
        if ((!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey)) for (const modCode of ['ControlLeft', 'ControlRight', 'MetaLeft', 'MetaRight', 'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight']) sentKeyDownCodesRef.current.delete(modCode);
    owner.client.sendInput({
          kind: 'pointer',
          phase: 'down',
          pointerId: wirePointerId,
          button,
          buttons: e.buttons || (e.button === 2 ? 2 : e.button === 1 ? 4 : 1),
          shiftKey: e.shiftKey,
          altKey: e.altKey,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          ...pt,
        }, 'reliable');
  }
}
}, [activeTarget, forceReleaseStalePointer, getInputOwner, imeInputRef, mapPointerPoint, settleTouchGesture]);

  const handlePointerMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
const owner = getInputOwner();
if ((!owner)) return;
{
  const touch = activeTouchGestureRef.current;
  if (touch && touch.pointerId === e.pointerId) {
    const now = performance.now();
    const deltaX = touch.mode === 'drag' ? 0 : -(e.clientX - touch.lastClientX);
    const deltaY = touch.mode === 'drag' ? 0 : -(e.clientY - touch.lastClientY);
    const exceededSlop = touch.mode === 'pending'
      && Math.hypot(e.clientX - touch.startClientX, e.clientY - touch.startClientY) >= TOUCH_SCROLL_SLOP_PX;
    const moveAction = decideMacTouchMove({
      isCurrentOwner: isCurrentInputOwner(touch.owner),
      touchMode: touch.mode,
      exceededSlop,
      hasDelta: deltaX !== 0 || deltaY !== 0,
      throttled: now - lastPointerMoveSentRef.current < 16,
    });
    const moveHandlers: Record<typeof moveAction, () => void> = {
      'cancel-stale-owner': () => settleTouchGesture('cancel'),
      'ignore-slop': () => undefined,
      'ignore-zero-scroll': () => undefined,
      'throttle-drag': () => undefined,
      'start-scroll': () => {
        if (touch.mode !== 'pending') return;
        if (touch.timer !== null) {
          window.clearTimeout(touch.timer);
          touch.timer = null;
        }
        const pt = mapPointerPoint(e.clientX, e.clientY) ?? touch.startPoint;
        const gestureId = `mac-touch-scroll-${e.pointerId}-${Date.now()}`;
        activeTouchGestureRef.current = {
          mode: 'scroll',
          pointerId: e.pointerId,
          gestureId,
          lastClientX: e.clientX,
          lastClientY: e.clientY,
          lastPoint: pt,
          owner: touch.owner,
        };
        if (deltaX !== 0 || deltaY !== 0) {
          touch.owner.client.sendInput({
            kind: 'scroll',
            phase: 'start',
            gestureId,
            unit: 'pixel',
            deltaX,
            deltaY,
            moveCursor: false,
            ...pt,
          }, 'continuous');
        }
      },
      'update-scroll': () => {
        if (touch.mode !== 'scroll') return;
        const pt = mapPointerPoint(e.clientX, e.clientY) ?? touch.lastPoint;
        touch.lastClientX = e.clientX;
        touch.lastClientY = e.clientY;
        touch.lastPoint = pt;
        touch.owner.client.sendInput({
          kind: 'scroll',
          phase: 'update',
          gestureId: touch.gestureId,
          unit: 'pixel',
          deltaX,
          deltaY,
          moveCursor: false,
          ...pt,
        }, 'continuous');
      },
      'move-drag': () => {
        if (touch.mode !== 'drag') return;
        const pt = mapPointerPoint(e.clientX, e.clientY);
        if (!pt) return;
        touch.lastPoint = pt;
        lastPointerMoveSentRef.current = now;
        touch.owner.client.sendInput({
          kind: 'pointer',
          phase: 'move',
          pointerId: e.pointerId || 1,
          button: 'left',
          buttons: 1,
          shiftKey: e.shiftKey,
          altKey: e.altKey,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          ...pt,
        }, 'continuous');
      },
    };
    moveHandlers[moveAction]();
    return;
  }
  const active = activeRemotePointerRef.current;
    if ((e.buttons && (active?.domPointerId !== e.pointerId || !isCurrentInputOwner(active.owner)))) return;
  {
    const now = performance.now();
        if ((now - lastPointerMoveSentRef.current < 16)) return;
    {
      const pt = mapPointerPoint(e.clientX, e.clientY);
            if ((!pt)) return;
      {
        if ((active?.domPointerId === e.pointerId)) { active.point = pt; }
        lastPointerMoveSentRef.current = now;
        const button = (e.buttons & 2) ? 'right' : (e.buttons & 4) ? 'middle' : 'left';
        owner.client.sendInput({
              kind: 'pointer',
              phase: 'move',
              pointerId: e.pointerId || 1,
              button,
              buttons: e.buttons,
              shiftKey: e.shiftKey,
              altKey: e.altKey,
              ctrlKey: e.ctrlKey,
              metaKey: e.metaKey,
              ...pt,
            }, 'continuous');
      }
    }
  }
}
}, [getInputOwner, mapPointerPoint, settleTouchGesture]);

  const handleContextMenu = useCallback((e: ReactMouseEvent<HTMLDivElement>) => {
const targetEl = e.target as HTMLElement | null;
const isOverlayTarget = Boolean(
      targetEl?.closest?.('[data-mac-stage-popover-root="true"], button, input, textarea, [role="menu"], [role="dialog"]'),
    );
const surface = surfaceRef.current;
const video = videoRef.current;
const renderedRect = resolveStageRenderedMediaRect({
      stageMode,
      surfaceRect: surface ? surface.getBoundingClientRect() : null,
      croppedBoxRect: croppedBoxRef?.current ? croppedBoxRef.current.getBoundingClientRect() : null,
      videoRect: video ? video.getBoundingClientRect() : null,
      videoWidth: video?.videoWidth ?? 0,
      videoHeight: video?.videoHeight ?? 0,
    });
const action = resolveMacStageContextMenuAction({
      isOverlayTarget,
      isShiftKey: e.shiftKey,
      hasRenderedMediaRect: Boolean(renderedRect),
      isInsideRenderedMedia: Boolean(renderedRect && isPointInsideRect(e.clientX, e.clientY, renderedRect)),
    });
if ((action === 'ignore')) return;
if ((action === 'remote-passthrough')) {
  e.preventDefault();
  e.stopPropagation();
  return;
}
e.preventDefault();
e.stopPropagation();
onNonRenderedContextMenu?.({ left: e.clientX, top: e.clientY });
}, [croppedBoxRef, onNonRenderedContextMenu, stageMode, surfaceRef, videoRef]);

  const handleWheel = useCallback((e: ReactWheelEvent<HTMLDivElement>) => {
const owner = getInputOwner();
if ((!owner)) return;
{
  const pt = mapPointerPoint(e.clientX, e.clientY);
    if ((!pt)) return;
  {
    const previous = wheelGestureRef.current;
    const gestureId = previous?.id ?? `mac-wheel-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    if ((previous)) { window.clearTimeout(previous.timer); }
    wheelGestureRef.current = { id: gestureId, timer: window.setTimeout(finishWheelGesture, 180), point: pt, owner };
    owner.client.sendInput({
          kind: 'scroll',
          phase: previous ? 'update' : 'start',
          gestureId,
          unit: 'pixel',
          deltaX: e.deltaX,
          deltaY: e.deltaY,
          moveCursor: true,
          ...pt,
        }, 'continuous');
  }
}
}, [finishWheelGesture, getInputOwner, mapPointerPoint]);

  const handleKeyDown = useCallback((e: ReactKeyboardEvent<HTMLDivElement>) => (!active || disabled) ? undefined : (() => {
const isComposing = Boolean(
      e.nativeEvent.isComposing || isComposingRef.current || e.key === 'Process' || e.keyCode === 229,
    );
const isBareModifier = BARE_MODIFIER_KEYS.has(e.key);
if ((!isComposing && !isBareModifier && echoedImeValueRef.current)) clearImeVerificationEcho();
const isPlainPrintable = e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey;
const hardwarePassthrough = isHardwareKeycode && Boolean(e.code);
const isImeInputFocused = Boolean(
      imeInputRef.current && (e.target === imeInputRef.current || document.activeElement === imeInputRef.current),
    );
const action = resolveMacRemoteKeyDownAction({
      isComposing,
      isPlainPrintable,
      hardwarePassthrough,
      isImeInputFocused,
      isBareModifier,
      isRepeat: Boolean(e.repeat),
    });
if ((action === 'ignore')) return;
if ((action === 'pass-to-ime')) return;
if ((action === 'refocus-ime-and-pass')) {
  focusImeInput();
  return;
}
if ((action === 'refocus-ime-and-send-text')) {
  e.preventDefault();
  focusImeInput();
  sendImeText(e.key);
  return;
}
if ((action !== 'send-key-without-prevent')) e.preventDefault();
if ((!isImeInputFocused)) focusImeInput();
sentKeyDownCodesRef.current.add(e.code || e.key);
clientRef.current?.sendKeyboardInput({
      kind: 'key',
      phase: 'down',
      key: e.key,
      code: e.code,
      metaKey: e.metaKey,
      ctrlKey: e.ctrlKey,
      altKey: e.altKey,
      shiftKey: e.shiftKey,
      ...(isHardwareKeycode ? { hardwareKeycode: true } : {}),
    }, 'reliable');
})(), [active, clearImeVerificationEcho, clientRef, disabled, focusImeInput, imeInputRef, isHardwareKeycode, sendImeText]);

  const handleKeyUp = useCallback((e: ReactKeyboardEvent<HTMLDivElement>) => {
const keyToken = e.code || e.key;
if ((!sentKeyDownCodesRef.current.has(keyToken))) return;
sentKeyDownCodesRef.current.delete(keyToken);
if ((e.nativeEvent.isComposing || isComposingRef.current || e.key === 'Process' || e.keyCode === 229)) return;
{
  const isPlainPrintable = e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey;
    if ((isPlainPrintable && !(isHardwareKeycode && Boolean(e.code)))) return;
    if ((!BARE_MODIFIER_KEYS.has(e.key))) e.preventDefault();
  clientRef.current?.sendKeyboardInput({
        kind: 'key',
        phase: 'up',
        key: e.key,
        code: e.code,
        metaKey: e.metaKey,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        ...(isHardwareKeycode ? { hardwareKeycode: true } : {}),
      }, 'reliable');
}
}, [clientRef, isHardwareKeycode]);

  const handleImePaste = useCallback((e: ReactClipboardEvent<HTMLTextAreaElement>) => (!active || disabled) ? undefined : (() => {
const hasImageFile = Array.from(e.clipboardData?.items ?? []).some(
      (item) => item.kind === 'file' && item.type.toLowerCase().startsWith('image/'),
    );
if ((hasImageFile)) return;
{
  const text = e.clipboardData?.getData('text/plain');
  emitMacInputDiag({ src: 'ime-paste', textLen: text ? text.length : 0, active, isComposing: isComposingRef.current });
    if ((text)) {
  e.preventDefault();
  clientRef.current?.sendInput({
    kind: 'key',
    phase: 'down',
    key: text,
    code: '',
    text,
    ...(isHardwareKeycode ? { hardwareKeycode: true } : {}),
  }, 'reliable');
  clientRef.current?.sendInput({
    kind: 'key',
    phase: 'up',
    key: text,
    code: '',
    text,
    ...(isHardwareKeycode ? { hardwareKeycode: true } : {}),
  }, 'reliable');
  recordImeVerificationEcho(text);
  }
}
})(), [active, clientRef, disabled, isHardwareKeycode, recordImeVerificationEcho]);

  const handleImeBeforeInput = useCallback((e: ReactFormEvent<HTMLTextAreaElement>) => {
    const nativeEvt = e.nativeEvent as InputEvent | undefined;
    emitMacInputDiag({
      src: 'ime-beforeinput',
      inputType: nativeEvt?.inputType || '',
      textLen: nativeEvt?.data ? nativeEvt.data.length : 0,
      isComposing: Boolean(nativeEvt?.isComposing || isComposingRef.current),
      active,
    });
  }, [active]);

  const handleImeInput = useCallback((e: ReactFormEvent<HTMLTextAreaElement>) => {
const nativeEvt = e.nativeEvent as InputEvent | undefined;
const inputType = nativeEvt?.inputType || '';
const nativeIsComposing = Boolean(nativeEvt?.isComposing);
const isDeleteInput = inputType.startsWith('delete');
const isExplicitCompositionCommit = inputType === 'insertFromComposition';
const shouldDefer = !isExplicitCompositionCommit
  && (inputType === 'insertCompositionText' || isComposingRef.current || nativeIsComposing);
emitMacInputDiag({
  src: 'ime-input',
  inputType,
  textLen: e.currentTarget.value.length || (nativeEvt?.data ? nativeEvt.data.length : 0),
  isComposing: Boolean(nativeIsComposing || isComposingRef.current),
  action: shouldDefer ? 'defer' : isDeleteInput ? 'delete' : 'process',
  active,
});
if ((!active || disabled || shouldDefer)) return;
if ((isDeleteInput)) {
  clearImeVerificationEcho();
  return;
}
{
  isComposingRef.current = false;
  const el = e.currentTarget;
  const prevEcho = echoedImeValueRef.current;
  const rawVal = el.value;
  const text = prevEcho && rawVal.startsWith(prevEcho)
    ? rawVal.slice(prevEcho.length)
    : (rawVal || nativeEvt?.data || '');
    if ((!text || (text === lastCompositionCommitRef.current.text
        && performance.now() - lastCompositionCommitRef.current.at < 80))) {
        if ((!text && !rawVal)) clearImeVerificationEcho();
    return;
  }
  lastCompositionCommitRef.current = { text, at: performance.now() };
  sendImeText(text);
  recordImeVerificationEcho(text);
}
}, [active, clearImeVerificationEcho, disabled, recordImeVerificationEcho, sendImeText]);

  const handleImeCompositionStart = useCallback((_e: ReactCompositionEvent<HTMLTextAreaElement>) => {
    clearImeVerificationEcho();
    lastCompositionCommitRef.current = { text: '', at: 0 };
    isComposingRef.current = true;
    emitMacInputDiag({ src: 'ime-comp-start', isComposing: true, active });
  }, [active, clearImeVerificationEcho]);

  const handleImeCompositionEnd = useCallback((e: ReactCompositionEvent<HTMLTextAreaElement>) => {
isComposingRef.current = false;
const prevEcho = echoedImeValueRef.current;
const raw = e.data || e.currentTarget.value || '';
const text = !e.data && prevEcho && raw.startsWith(prevEcho)
  ? raw.slice(prevEcho.length)
  : raw;
emitMacInputDiag({ src: 'ime-comp-end', textLen: text.length, isComposing: false, active });
if ((!active || disabled)) {
  e.currentTarget.value = '';
  clearImeVerificationEcho();
  return;
}
if ((!text)) {
  e.currentTarget.value = '';
  clearImeVerificationEcho();
  return;
}
if ((text === lastCompositionCommitRef.current.text
      && performance.now() - lastCompositionCommitRef.current.at < 80)) return;
lastCompositionCommitRef.current = { text, at: performance.now() };
sendImeText(text);
recordImeVerificationEcho(text);
}, [active, clearImeVerificationEcho, disabled, recordImeVerificationEcho, sendImeText]);

  return {
    imeAnchor,
    focusImeInput,
    sendImeText,
    recordImeVerificationEcho,
    surfaceHandlers: {
      onFocus: handleSurfaceFocus,
      onBlur: handleSurfaceBlur,
      onPointerDown: handlePointerDown,
      onPointerMove: handlePointerMove,
      onPointerUp: releaseRemotePointer,
      onPointerCancel: releaseRemotePointer,
      onLostPointerCapture: releaseRemotePointer,
      onContextMenu: handleContextMenu,
      onWheel: handleWheel,
      onKeyDown: handleKeyDown,
      onKeyUp: handleKeyUp,
    },
    imeHandlers: {
      onPaste: handleImePaste,
      onBeforeInput: handleImeBeforeInput,
      onInput: handleImeInput,
      onCompositionStart: handleImeCompositionStart,
      onCompositionEnd: handleImeCompositionEnd,
    },
  };
}

export { MAC_REMOTE_KEY_DOWN_RULES };
