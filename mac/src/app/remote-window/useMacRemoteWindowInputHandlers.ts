import {
  useCallback,
  useEffect,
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
  resolveRemoteWindowDisplaySourceSize,
  resolveRemoteWindowNormalizedPoint,
  resolveRemoteWindowSourceRect,
  resolveRenderedMediaContentRect,
  resolveZoomedContentRect,
  type RemoteWindowDisplayMode,
  type RemoteWindowStreamTargetManifest,
} from '@zterm/shared';
import type { MacRemoteWindowClient } from './MacRemoteWindowClient';

export interface UseMacRemoteWindowInputHandlersOptions {
  phase: string;
  activeTarget: RemoteWindowStreamTargetManifest | null;
  displayMode: RemoteWindowDisplayMode;
  centeredVideo?: boolean;
  disabled?: boolean;
  clientRef: MutableRefObject<MacRemoteWindowClient | null>;
  surfaceRef: RefObject<HTMLDivElement | null>;
  videoRef: RefObject<HTMLVideoElement | null>;
  imeInputRef: RefObject<HTMLTextAreaElement | null>;
  onStageFocusedChange: (focused: boolean) => void;
}

/**
 * Single owner for Mac remote-window pointer coordinate projection, pointer/wheel/key
 * dispatch, IME hidden-textarea composition, and modifier release on blur/visibilitychange.
 */
export function useMacRemoteWindowInputHandlers({
  phase,
  activeTarget,
  displayMode,
  centeredVideo = false,
  disabled = false,
  clientRef,
  surfaceRef,
  videoRef,
  imeInputRef,
  onStageFocusedChange,
}: UseMacRemoteWindowInputHandlersOptions) {
  const isComposingRef = useRef(false);
  const lastCompositionCommitRef = useRef<{ text: string; at: number }>({ text: '', at: 0 });
  const sentKeyDownCodesRef = useRef<Set<string>>(new Set());
  const [imeAnchor, setImeAnchor] = useState<{ left: number; top: number }>({ left: 24, top: 24 });
  const lastPointerMoveSentRef = useRef(0);
  const activeRemotePointerRef = useRef<{
    pointerId: number;
    button: 'left' | 'middle' | 'right';
    point: NonNullable<ReturnType<typeof resolveRemoteWindowNormalizedPoint>>;
  } | null>(null);
  const wheelGestureRef = useRef<{ id: string; timer: number | null }>({ id: '', timer: null });

  const forceReleaseStalePointer = useCallback(() => {
    const stale = activeRemotePointerRef.current;
    if (!stale) return;
    activeRemotePointerRef.current = null;
    clientRef.current?.sendInput({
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
  }, [clientRef]);

  useEffect(() => {
    if (phase !== 'streaming' || disabled) {
      forceReleaseStalePointer();
      isComposingRef.current = false;
    }
  }, [disabled, forceReleaseStalePointer, phase]);

  const releaseAllRemoteModifiers = useCallback(() => {
    forceReleaseStalePointer();
    isComposingRef.current = false;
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
  }, [clientRef, forceReleaseStalePointer]);

  useEffect(() => {
    const onWinBlur = () => releaseAllRemoteModifiers();
    const onVisChange = () => {
      if (document.hidden) releaseAllRemoteModifiers();
    };
    window.addEventListener('blur', onWinBlur);
    document.addEventListener('visibilitychange', onVisChange);
    return () => {
      window.removeEventListener('blur', onWinBlur);
      document.removeEventListener('visibilitychange', onVisChange);
    };
  }, [releaseAllRemoteModifiers]);

  const sendImeText = useCallback((text: string) => {
    if (!text) return;
    clientRef.current?.sendInput({
      kind: 'key',
      phase: 'down',
      key: text,
      code: '',
      text,
    }, 'reliable');
  }, [clientRef]);

  const mapPointerPoint = useCallback((clientX: number, clientY: number) => {
    if (disabled) {
      return null;
    }
    const surface = surfaceRef.current;
    if (!surface || !activeTarget) {
      return null;
    }
    const surfaceRect = surface.getBoundingClientRect();
    let video = videoRef.current;
    const panelVideos = surface.querySelectorAll?.('video[data-panel-video]') as NodeListOf<HTMLVideoElement> | undefined;
    if (panelVideos && panelVideos.length > 0) {
      for (const pv of Array.from(panelVideos)) {
        const host = pv.parentElement;
        if (!host) continue;
        const r = host.getBoundingClientRect();
        if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) {
          video = pv;
          break;
        }
      }
    }
    if (video && video.dataset?.panelCropped === 'true') {
      const vRect = video.getBoundingClientRect();
      if (vRect.width > 0 && vRect.height > 0) {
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
    // Video uses objectPosition: 'left center' in fit mode (not when centered 1:1).
    const contentRect = !centeredVideo && displayMode === 'fit' && baseRect.width < surfaceRect.width
      ? { ...baseRect, left: 0 }
      : baseRect;
    return resolveRemoteWindowNormalizedPoint(
      { left: surfaceRect.left, top: surfaceRect.top, width: surfaceRect.width, height: surfaceRect.height },
      contentRect,
      resolveRemoteWindowSourceRect(activeTarget),
      clientX,
      clientY,
    );
  }, [activeTarget, centeredVideo, disabled, displayMode, surfaceRef, videoRef]);

  const releaseRemotePointer = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const pointer = activeRemotePointerRef.current;
    if (!pointer || pointer.pointerId !== event.pointerId) return;
    activeRemotePointerRef.current = null;
    clientRef.current?.sendInput({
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
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }, [clientRef, mapPointerPoint]);

  const handleSurfaceFocus = useCallback((e: ReactFocusEvent<HTMLDivElement>) => {
    onStageFocusedChange(true);
    if (e.target === surfaceRef.current) {
      imeInputRef.current?.focus({ preventScroll: true });
    }
  }, [imeInputRef, onStageFocusedChange, surfaceRef]);

  const handleSurfaceBlur = useCallback((e: ReactFocusEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      onStageFocusedChange(false);
      releaseAllRemoteModifiers();
    }
  }, [onStageFocusedChange, releaseAllRemoteModifiers]);

  const handlePointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (phase !== 'streaming' || disabled) return;
    if (activeRemotePointerRef.current) {
      // Never lock out future clicks if a prior pointerup was missed (e.g. off-window drag or blur).
      forceReleaseStalePointer();
    }
    isComposingRef.current = false;
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const anchorLeft = Math.max(8, Math.min(Math.max(8, rect.width - 24), Math.round(e.clientX - rect.left)));
    const anchorTop = Math.max(8, Math.min(Math.max(8, rect.height - 24), Math.round(e.clientY - rect.top)));
    setImeAnchor({ left: anchorLeft, top: anchorTop });
    if (imeInputRef.current) {
      imeInputRef.current.style.left = `${anchorLeft}px`;
      imeInputRef.current.style.top = `${anchorTop}px`;
    }
    imeInputRef.current?.focus({ preventScroll: true });
    const pt = mapPointerPoint(e.clientX, e.clientY);
    if (!pt) return;
    const button = e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left';
    activeRemotePointerRef.current = { pointerId: e.pointerId, button, point: pt };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
      for (const modCode of ['ControlLeft', 'ControlRight', 'MetaLeft', 'MetaRight', 'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight']) {
        sentKeyDownCodesRef.current.delete(modCode);
      }
    }
    clientRef.current?.sendInput({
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
  }, [clientRef, disabled, forceReleaseStalePointer, imeInputRef, mapPointerPoint, phase]);

  const handlePointerMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (phase !== 'streaming') return;
    const now = performance.now();
    if (now - lastPointerMoveSentRef.current < 16) return;
    const pt = mapPointerPoint(e.clientX, e.clientY);
    if (!pt) return;
    const active = activeRemotePointerRef.current;
    if (active?.pointerId === e.pointerId) active.point = pt;
    lastPointerMoveSentRef.current = now;
    const button = (e.buttons & 2) ? 'right' : (e.buttons & 4) ? 'middle' : 'left';
    clientRef.current?.sendInput({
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
  }, [clientRef, mapPointerPoint, phase]);

  const handleContextMenu = useCallback((e: ReactMouseEvent<HTMLDivElement>) => {
    if (e.shiftKey) {
      return;
    }
    const surface = surfaceRef.current;
    const video = videoRef.current;
    if (surface && video && video.videoWidth > 0 && video.videoHeight > 0) {
      const contentRect = resolveRenderedMediaContentRect(
        surface.getBoundingClientRect(),
        video.getBoundingClientRect(),
        video.videoWidth,
        video.videoHeight,
      );
      if (contentRect) {
        const insideVideo = (
          e.clientX >= contentRect.left
          && e.clientX <= contentRect.left + contentRect.width
          && e.clientY >= contentRect.top
          && e.clientY <= contentRect.top + contentRect.height
        );
        if (!insideVideo) {
          return;
        }
      }
    }
    e.preventDefault();
  }, [surfaceRef, videoRef]);

  const handleWheel = useCallback((e: ReactWheelEvent<HTMLDivElement>) => {
    if (phase !== 'streaming') return;
    const pt = mapPointerPoint(e.clientX, e.clientY);
    if (!pt) return;
    let gestureId = wheelGestureRef.current.id;
    let wheelPhase: 'start' | 'update' = 'update';
    if (!gestureId) {
      gestureId = `mac-wheel-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      wheelGestureRef.current.id = gestureId;
      wheelPhase = 'start';
    }
    if (wheelGestureRef.current.timer !== null) {
      window.clearTimeout(wheelGestureRef.current.timer);
    }
    wheelGestureRef.current.timer = window.setTimeout(() => {
      const activeId = wheelGestureRef.current.id;
      wheelGestureRef.current.id = '';
      wheelGestureRef.current.timer = null;
      if (activeId) {
        clientRef.current?.sendInput({
          kind: 'scroll',
          phase: 'end',
          gestureId: activeId,
          unit: 'pixel',
          deltaX: 0,
          deltaY: 0,
          moveCursor: false,
          ...pt,
        }, 'continuous');
      }
    }, 180);
    clientRef.current?.sendInput({
      kind: 'scroll',
      phase: wheelPhase,
      gestureId,
      unit: 'pixel',
      deltaX: e.deltaX,
      deltaY: e.deltaY,
      moveCursor: true,
      ...pt,
    }, 'continuous');
  }, [clientRef, mapPointerPoint, phase]);

  const handleKeyDown = useCallback((e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    if (e.nativeEvent.isComposing || isComposingRef.current || e.key === 'Process' || e.keyCode === 229) {
      return;
    }
    // Let plain printable characters flow into the hidden <textarea> so
    // macOS IME, dead keys, reflow re-editing, and Voice Input work natively.
    const isPlainPrintable = e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey;
    if (isPlainPrintable) {
      return;
    }
    e.preventDefault();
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
    }, 'reliable');
  }, [clientRef, disabled]);

  const handleKeyUp = useCallback((e: ReactKeyboardEvent<HTMLDivElement>) => {
    const keyToken = e.code || e.key;
    if (!sentKeyDownCodesRef.current.has(keyToken)) {
      return;
    }
    sentKeyDownCodesRef.current.delete(keyToken);
    if (e.nativeEvent.isComposing || isComposingRef.current || e.key === 'Process' || e.keyCode === 229) {
      return;
    }
    const isPlainPrintable = e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey;
    if (isPlainPrintable) {
      return;
    }
    e.preventDefault();
    clientRef.current?.sendInput({
      kind: 'key',
      phase: 'up',
      key: e.key,
      code: e.code,
      metaKey: e.metaKey,
      ctrlKey: e.ctrlKey,
      altKey: e.altKey,
      shiftKey: e.shiftKey,
    }, 'reliable');
  }, [clientRef]);

  const handleImePaste = useCallback((e: ReactClipboardEvent<HTMLTextAreaElement>) => {
    const text = e.clipboardData?.getData('text/plain');
    if (text) {
      e.preventDefault();
      clientRef.current?.sendInput({
        kind: 'key',
        phase: 'down',
        key: text,
        code: '',
        text,
      }, 'reliable');
      clientRef.current?.sendInput({
        kind: 'key',
        phase: 'up',
        key: text,
        code: '',
        text,
      }, 'reliable');
    }
  }, [clientRef]);

  const handleImeInput = useCallback((e: ReactFormEvent<HTMLTextAreaElement>) => {
    if (disabled || isComposingRef.current) return;
    const inputType = (e.nativeEvent as InputEvent | undefined)?.inputType || '';
    if (inputType === 'insertFromComposition' || inputType === 'insertCompositionText') {
      return;
    }
    const el = e.currentTarget;
    const text = el.value;
    el.value = '';
    if (
      text
      && text === lastCompositionCommitRef.current.text
      && performance.now() - lastCompositionCommitRef.current.at < 80
    ) {
      return;
    }
    sendImeText(text);
  }, [disabled, sendImeText]);

  const handleImeCompositionStart = useCallback((e: ReactCompositionEvent<HTMLTextAreaElement>) => {
    isComposingRef.current = true;
    e.currentTarget.value = '';
  }, []);

  const handleImeCompositionEnd = useCallback((e: ReactCompositionEvent<HTMLTextAreaElement>) => {
    isComposingRef.current = false;
    const text = e.data || e.currentTarget.value || '';
    e.currentTarget.value = '';
    if (text) {
      lastCompositionCommitRef.current = { text, at: performance.now() };
    }
    sendImeText(text);
  }, [disabled, sendImeText]);

  return {
    imeAnchor,
    sendImeText,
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
      onInput: handleImeInput,
      onCompositionStart: handleImeCompositionStart,
      onCompositionEnd: handleImeCompositionEnd,
    },
  };
}
