// @policy-table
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

type InputPoint = NonNullable<ReturnType<typeof resolveRemoteWindowNormalizedPoint>>;
type InputOwner = { client: MacRemoteWindowClient; streamId: string; targetId: string };

function isCurrentInputOwner(owner: InputOwner): boolean {
  const { streamId, activeTarget } = owner.client.getSnapshot();
  return owner.streamId === streamId && owner.targetId === activeTarget?.streamTargetId;
}

const BARE_MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock']);
const IME_VERIFICATION_ECHO_MS = 1500;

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
  | 'pass-to-ime'
  | 'refocus-ime-and-pass'
  | 'refocus-ime-and-send-text'
  | 'send-key-without-prevent'
  | 'prevent-and-send-key';

type MacRemoteKeyDownRule = {
  readonly isComposing?: boolean;
  readonly isPlainPrintable?: boolean;
  readonly hardwarePassthrough?: boolean;
  readonly isImeInputFocused?: boolean;
  readonly isBareModifier?: boolean;
  readonly action: MacRemoteKeyDownAction;
};

// @table:decisions module=use_mac_remote_window_input_handlers object=MacRemoteWindowStage
const MAC_REMOTE_KEY_DOWN_RULES: readonly MacRemoteKeyDownRule[] = [
  { isComposing: true, isImeInputFocused: true, action: 'pass-to-ime' },
  { isComposing: true, isImeInputFocused: false, action: 'refocus-ime-and-pass' },
  { hardwarePassthrough: true, action: 'prevent-and-send-key' },
  { isPlainPrintable: true, isImeInputFocused: true, action: 'pass-to-ime' },
  { isPlainPrintable: true, isImeInputFocused: false, action: 'refocus-ime-and-send-text' },
  { isBareModifier: true, isImeInputFocused: true, action: 'send-key-without-prevent' },
  { action: 'prevent-and-send-key' },
];

export function resolveMacRemoteKeyDownAction(input: {
  isComposing: boolean;
  isPlainPrintable: boolean;
  hardwarePassthrough: boolean;
  isImeInputFocused: boolean;
  isBareModifier?: boolean;
}): MacRemoteKeyDownAction {
  const normalized = {
    isComposing: input.isComposing,
    isPlainPrintable: input.isPlainPrintable,
    hardwarePassthrough: input.hardwarePassthrough,
    isImeInputFocused: input.isImeInputFocused,
    isBareModifier: Boolean(input.isBareModifier),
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
    pointerId: number;
    button: 'left' | 'middle' | 'right';
    point: InputPoint;
    owner: InputOwner;
  } | null>(null);
  const wheelGestureRef = useRef<{ id: string; timer: number; point: InputPoint; owner: InputOwner } | null>(null);
  const targetId = activeTarget?.streamTargetId;

  const getInputOwner = useCallback((): InputOwner | null => {
const client = clientRef.current;
return (!client || !streamId || !targetId || disabled || phase !== 'streaming') ? (() => { return null; })() : (() => {
const owner = { client, streamId, targetId };
return isCurrentInputOwner(owner) ? owner : null;
})();
}, [clientRef, disabled, phase, streamId, targetId]);

  const forceReleaseStalePointer = useCallback(() => {
const stale = activeRemotePointerRef.current;
return (!stale) ? (() => { return; })() : (() => {
activeRemotePointerRef.current = null;
return (!isCurrentInputOwner(stale.owner)) ? (() => { return; })() : (() => {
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
})();
})();
}, []);

  const finishWheelGesture = useCallback(() => {
const wheel = wheelGestureRef.current;
return (!wheel) ? (() => { return; })() : (() => {
wheelGestureRef.current = null;
window.clearTimeout(wheel.timer);
return (!isCurrentInputOwner(wheel.owner)) ? (() => { return; })() : (() => {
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
})();
})();
}, []);

  // Settle the old binding before the stage's passive transport cleanup swaps clients.
  useLayoutEffect(() => {
    return () => {
      forceReleaseStalePointer();
      finishWheelGesture();
      ((echoClearTimerRef.current !== null) ? (() => {
        window.clearTimeout(echoClearTimerRef.current!);
        echoClearTimerRef.current = null;
      })() : undefined);
      echoedImeValueRef.current = '';
      isComposingRef.current = false;
      lastCompositionCommitRef.current = { text: '', at: 0 };
      sentKeyDownCodesRef.current.clear();
      lastPointerMoveSentRef.current = -Infinity;
    };
  }, [disabled, finishWheelGesture, forceReleaseStalePointer, phase, streamId, targetId, transport]);

  const isHardwareKeycode = keyboardMode === 'hardware' || readRemoteWindowGameMode();
  const focusImeInput = useCallback(() => {
    imeInputRef.current?.focus({ preventScroll: true });
  }, [imeInputRef]);

  const clearImeVerificationEcho = useCallback(() => {
    ((echoClearTimerRef.current !== null) ? (() => {
      window.clearTimeout(echoClearTimerRef.current!);
      echoClearTimerRef.current = null;
    })() : undefined);
    echoedImeValueRef.current = '';
    ((!isComposingRef.current && imeInputRef.current) ? (() => {
      imeInputRef.current!.value = '';
    })() : undefined);
  }, [imeInputRef]);

  const recordImeVerificationEcho = useCallback((text: string) => {
    ((echoClearTimerRef.current !== null) ? (() => {
      window.clearTimeout(echoClearTimerRef.current!);
      echoClearTimerRef.current = null;
    })() : undefined);
    return (!text) ? (() => {
      echoedImeValueRef.current = '';
      return;
    })() : (() => {
      echoedImeValueRef.current = text;
      const el = imeInputRef.current;
      ((el && !isComposingRef.current) ? (() => {
        el.value = text;
        el.setSelectionRange?.(text.length, text.length);
      })() : undefined);
      echoClearTimerRef.current = window.setTimeout(() => {
        echoClearTimerRef.current = null;
        ((echoedImeValueRef.current === text && !isComposingRef.current) ? (() => {
          echoedImeValueRef.current = '';
          ((imeInputRef.current) ? (() => {
            imeInputRef.current!.value = '';
          })() : undefined);
        })() : undefined);
      }, IME_VERIFICATION_ECHO_MS);
    })();
  }, [imeInputRef]);

  const sendImeText = useCallback((text: string) => {
return (!text) ? (() => { return; })() : (() => {
clientRef.current?.sendInput({
      kind: 'key',
      phase: 'down',
      key: text,
      code: '',
      text,
      ...(isHardwareKeycode ? { hardwareKeycode: true } : {}),
    }, 'reliable');
})();
}, [clientRef, isHardwareKeycode]);

  const releaseAllRemoteModifiers = useCallback(() => {
    forceReleaseStalePointer();
    finishWheelGesture();
    ((echoClearTimerRef.current !== null) ? (() => {
      window.clearTimeout(echoClearTimerRef.current!);
      echoClearTimerRef.current = null;
    })() : undefined);
    echoedImeValueRef.current = '';
    const pendingImeText = isComposingRef.current ? (imeInputRef.current?.value || '') : '';
    ((pendingImeText && imeInputRef.current) ? (() => {
      imeInputRef.current!.value = '';
    })() : undefined);
    isComposingRef.current = false;
    ((pendingImeText && active && !disabled) ? (() => {
      lastCompositionCommitRef.current = { text: pendingImeText, at: performance.now() };
      sendImeText(pendingImeText);
    })() : undefined);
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
  }, [active, clientRef, disabled, finishWheelGesture, forceReleaseStalePointer, imeInputRef, sendImeText]);

  useEffect(() => {
    ((!active) ? (() => {
      releaseAllRemoteModifiers();
    })() : undefined);
  }, [active, releaseAllRemoteModifiers]);

  useEffect(() => {
    const onWinBlur = () => releaseAllRemoteModifiers();
    const onVisChange = () => {
      ((document.hidden) ? (() => { releaseAllRemoteModifiers(); })() : undefined);
    };
    window.addEventListener('blur', onWinBlur);
    document.addEventListener('visibilitychange', onVisChange);
    return () => {
      window.removeEventListener('blur', onWinBlur);
      document.removeEventListener('visibilitychange', onVisChange);
    };
  }, [releaseAllRemoteModifiers]);

  const mapPointerPoint = useCallback((clientX: number, clientY: number) => {
return (disabled) ? (() => {
      return null;
    })() : (() => {
const surface = surfaceRef.current;
return (!surface || !activeTarget) ? (() => {
      return null;
    })() : (() => {
const surfaceRect = surface.getBoundingClientRect();
let video = videoRef.current;
const panelVideos = surface.querySelectorAll?.('video[data-panel-video]') as NodeListOf<HTMLVideoElement> | undefined;
for (let __policyOnce1 = (panelVideos && panelVideos.length > 0) ? 1 : 0; __policyOnce1-- > 0;) {
      __policyT1: for (const pv of Array.from(panelVideos!)) {
        const host = pv.parentElement;
        for (let __policyOnce3 = (!host) ? 1 : 0; __policyOnce3-- > 0;) { continue __policyT1; }
        const r = host!.getBoundingClientRect();
        for (let __policyOnce4 = (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) ? 1 : 0; __policyOnce4-- > 0;) {
          video = pv;
          break __policyT1;
        }
      }
    }
for (let __policyOnce2 = (video && video.dataset?.panelCropped === 'true') ? 1 : 0; __policyOnce2-- > 0;) {
      const boxRect = croppedBoxRef?.current?.getBoundingClientRect();
      for (let __policyOnce5 = (boxRect && boxRect.width > 0 && boxRect.height > 0 && !isPointInsideRect(clientX, clientY, boxRect)) ? 1 : 0; __policyOnce5-- > 0;) {
        return null;
      }
      const vRect = video!.getBoundingClientRect();
      for (let __policyOnce6 = (vRect.width > 0 && vRect.height > 0) ? 1 : 0; __policyOnce6-- > 0;) {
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
})();
})();
}, [activeTarget, centeredVideo, disabled, displayMode, surfaceRef, videoRef]);

  const releaseRemotePointer = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
const pointer = activeRemotePointerRef.current;
return (!pointer || pointer.pointerId !== event.pointerId) ? (() => { return; })() : (() => {
activeRemotePointerRef.current = null;
((isCurrentInputOwner(pointer.owner)) ? (() => {
      pointer.owner.client.sendInput({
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
    })() : undefined);
((event.currentTarget.hasPointerCapture?.(event.pointerId)) ? (() => {
      event.currentTarget.releasePointerCapture(event.pointerId);
    })() : undefined);
})();
}, [mapPointerPoint]);

  const handleSurfaceFocus = useCallback((e: ReactFocusEvent<HTMLDivElement>) => {
    onStageFocusedChange(true);
    ((e.target === surfaceRef.current) ? (() => {
      focusImeInput();
    })() : undefined);
  }, [focusImeInput, onStageFocusedChange, surfaceRef]);

  const handleSurfaceBlur = useCallback((e: ReactFocusEvent<HTMLDivElement>) => {
    ((!e.currentTarget.contains(e.relatedTarget as Node | null)) ? (() => {
      onStageFocusedChange(false);
      releaseAllRemoteModifiers();
    })() : undefined);
  }, [onStageFocusedChange, releaseAllRemoteModifiers]);

  const handlePointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
e.preventDefault();
const rect = e.currentTarget.getBoundingClientRect();
const anchorLeft = Math.max(8, Math.min(Math.max(8, rect.width - 24), Math.round(e.clientX - rect.left)));
const anchorTop = Math.max(8, Math.min(Math.max(8, rect.height - 24), Math.round(e.clientY - rect.top)));
((imeInputRef.current) ? (() => {
      imeInputRef.current.style.left = `${anchorLeft}px`;
      imeInputRef.current.style.top = `${anchorTop}px`;
    })() : undefined);
focusImeInput();
const owner = getInputOwner();
return (!owner) ? (() => { return; })() : (() => {
((activeRemotePointerRef.current) ? (() => {
      // Never lock out future clicks if a prior pointerup was missed (e.g. off-window drag or blur).
      forceReleaseStalePointer();
    })() : undefined);
isComposingRef.current = false;
const pt = mapPointerPoint(e.clientX, e.clientY);
return (!pt) ? (() => { return; })() : (() => {
const button = e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left';
activeRemotePointerRef.current = { pointerId: e.pointerId, button, point: pt, owner };
try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
((!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) ? (() => {
      for (const modCode of ['ControlLeft', 'ControlRight', 'MetaLeft', 'MetaRight', 'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight']) {
        sentKeyDownCodesRef.current.delete(modCode);
      }
    })() : undefined);
owner.client.sendInput({
      kind: 'pointer',
      phase: 'down',
      pointerId: e.pointerId || 1,
      button,
      buttons: e.buttons || (e.button === 2 ? 2 : e.button === 1 ? 4 : 1),
      shiftKey: e.shiftKey,
      altKey: e.altKey,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      ...pt,
    }, 'reliable');
})();
})();
}, [forceReleaseStalePointer, getInputOwner, imeInputRef, mapPointerPoint]);

  const handlePointerMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
const owner = getInputOwner();
return (!owner) ? (() => { return; })() : (() => {
const active = activeRemotePointerRef.current;
return (e.buttons && (active?.pointerId !== e.pointerId || !isCurrentInputOwner(active.owner))) ? (() => { return; })() : (() => {
const now = performance.now();
return (now - lastPointerMoveSentRef.current < 16) ? (() => { return; })() : (() => {
const pt = mapPointerPoint(e.clientX, e.clientY);
return (!pt) ? (() => { return; })() : (() => {
((active?.pointerId === e.pointerId) ? (() => { active.point = pt; })() : undefined);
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
})();
})();
})();
})();
}, [getInputOwner, mapPointerPoint]);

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
return (action === 'ignore') ? (() => {
      return;
    })() : (action === 'remote-passthrough') ? (() => {
      e.preventDefault();
      e.stopPropagation();
      return;
    })() : (() => {
e.preventDefault();
e.stopPropagation();
onNonRenderedContextMenu?.({ left: e.clientX, top: e.clientY });
})();
}, [croppedBoxRef, onNonRenderedContextMenu, stageMode, surfaceRef, videoRef]);

  const handleWheel = useCallback((e: ReactWheelEvent<HTMLDivElement>) => {
const owner = getInputOwner();
return (!owner) ? (() => { return; })() : (() => {
const pt = mapPointerPoint(e.clientX, e.clientY);
return (!pt) ? (() => { return; })() : (() => {
const previous = wheelGestureRef.current;
const gestureId = previous?.id ?? `mac-wheel-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
((previous) ? (() => { window.clearTimeout(previous.timer); })() : undefined);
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
})();
})();
}, [finishWheelGesture, getInputOwner, mapPointerPoint]);

  const handleKeyDown = useCallback((e: ReactKeyboardEvent<HTMLDivElement>) => {
return (!active || disabled) ? (() => { return; })() : (() => {
const isComposing = Boolean(
      e.nativeEvent.isComposing || isComposingRef.current || e.key === 'Process' || e.keyCode === 229,
    );
const isBareModifier = BARE_MODIFIER_KEYS.has(e.key);
((!isComposing && !isBareModifier && echoedImeValueRef.current) ? (() => {
  clearImeVerificationEcho();
})() : undefined);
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
    });
return (action === 'pass-to-ime') ? (() => {
      return;
    })() : (action === 'refocus-ime-and-pass') ? (() => {
      focusImeInput();
      return;
    })() : (action === 'refocus-ime-and-send-text') ? (() => {
      e.preventDefault();
      focusImeInput();
      sendImeText(e.key);
      return;
    })() : (() => {
((action !== 'send-key-without-prevent') ? (() => {
      e.preventDefault();
    })() : undefined);
((!isImeInputFocused) ? (() => {
      focusImeInput();
    })() : undefined);
sentKeyDownCodesRef.current.add(e.code || e.key);
clientRef.current?.sendInput({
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
})();
})();
}, [active, clearImeVerificationEcho, clientRef, disabled, focusImeInput, imeInputRef, isHardwareKeycode, sendImeText]);

  const handleKeyUp = useCallback((e: ReactKeyboardEvent<HTMLDivElement>) => {
const keyToken = e.code || e.key;
return (!sentKeyDownCodesRef.current.has(keyToken)) ? (() => {
      return;
    })() : (() => {
sentKeyDownCodesRef.current.delete(keyToken);
return (e.nativeEvent.isComposing || isComposingRef.current || e.key === 'Process' || e.keyCode === 229) ? (() => {
      return;
    })() : (() => {
const isPlainPrintable = e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey;
return (isPlainPrintable && !(isHardwareKeycode && Boolean(e.code))) ? (() => {
      return;
    })() : (() => {
((!BARE_MODIFIER_KEYS.has(e.key)) ? (() => {
      e.preventDefault();
    })() : undefined);
clientRef.current?.sendInput({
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
})();
})();
})();
}, [clientRef, isHardwareKeycode]);

  const handleImePaste = useCallback((e: ReactClipboardEvent<HTMLTextAreaElement>) => {
return (!active || disabled) ? (() => { return; })() : (() => {
const hasImageFile = Array.from(e.clipboardData?.items ?? []).some(
      (item) => item.kind === 'file' && item.type.toLowerCase().startsWith('image/'),
    );
return (hasImageFile) ? (() => {
      return;
    })() : (() => {
const text = e.clipboardData?.getData('text/plain');
emitMacInputDiag({ src: 'ime-paste', textLen: text ? text.length : 0, active, isComposing: isComposingRef.current });
((text) ? (() => {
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
    })() : undefined);
})();
})();
}, [active, clientRef, disabled, isHardwareKeycode, recordImeVerificationEcho]);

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
return (!active || disabled || shouldDefer) ? (() => { return; })() : (isDeleteInput) ? (() => {
  clearImeVerificationEcho();
  return;
})() : (() => {
isComposingRef.current = false;
const el = e.currentTarget;
const prevEcho = echoedImeValueRef.current;
const rawVal = el.value;
const text = prevEcho && rawVal.startsWith(prevEcho)
  ? rawVal.slice(prevEcho.length)
  : (rawVal || nativeEvt?.data || '');
return (!text || (text === lastCompositionCommitRef.current.text
      && performance.now() - lastCompositionCommitRef.current.at < 80)) ? (() => {
      ((!text && !rawVal) ? (() => {
        clearImeVerificationEcho();
      })() : undefined);
      return;
    })() : (() => {
lastCompositionCommitRef.current = { text, at: performance.now() };
sendImeText(text);
recordImeVerificationEcho(text);
})();
})();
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
return (!active || disabled) ? (() => {
  e.currentTarget.value = '';
  clearImeVerificationEcho();
  return;
})() : (!text) ? (() => {
  e.currentTarget.value = '';
  clearImeVerificationEcho();
  return;
})() : (text === lastCompositionCommitRef.current.text
      && performance.now() - lastCompositionCommitRef.current.at < 80) ? (() => {
      return;
    })() : (() => {
lastCompositionCommitRef.current = { text, at: performance.now() };
sendImeText(text);
recordImeVerificationEcho(text);
})();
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
