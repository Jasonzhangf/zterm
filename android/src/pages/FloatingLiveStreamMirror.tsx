// @policy-pep
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from 'react';
import { Capacitor } from '@capacitor/core';
import { Keyboard } from '@capacitor/keyboard';
import { getFloatingLiveSurface, subscribeFloatingLiveSurface } from '../lib/floating-live-surface-registry';
import type { RemoteWindowOverlayProps } from '../lib/plugin-remote-window/remote-window-contract';
import {
  REMOTE_WINDOW_FOUR_CORNER_CONFIG,
  dispatchRemoteWindowStandaloneEnter,
  dispatchRemoteWindowStandaloneText,
} from '../components/terminal/remote-window-overlay-helpers';
import {
  classifyHarmonyImeText,
  isMobileImeEnterBeforeInput,
} from '../components/terminal/remote-window-bottom-docks-policy';
import {
  REMOTE_WINDOW_LONG_PRESS_MS,
  createRemoteWindowTouchPointerState,
  resolveRemoteWindowTouchLongPressRuntime,
  resolveRemoteWindowTouchPointerCancelRuntime,
  resolveRemoteWindowTouchPointerDownRuntime,
  resolveRemoteWindowTouchPointerMoveRuntime,
  resolveRemoteWindowTouchPointerUpRuntime,
  type RemoteWindowTouchPointerSample,
  type RemoteWindowTouchPointerState,
  type RemoteWindowTouchSurfaceGeometry,
} from '../lib/remote-window-touch-action-runtime';
import {
  readRemoteWindowTouchScrollFraction,
  readRemoteWindowTouchScrollInverted,
} from '../components/terminal/remote-window-overlay-storage';
import type { RemoteWindowInputEventPayload } from '../lib/types';
import type { BusinessFloatingMode } from './WorkspaceFloatingWindowOverlay';
import { RemoteWindowVirtualControlsOverlay } from '../components/terminal/RemoteWindowVirtualControlsOverlay';
import { VirtualMouseCursor, resolveVirtualCursorStageStyle, type VirtualMousePosition } from '../components/terminal/remote-window-virtual-mouse';
import { decideFloatingMirrorRender } from './floating-live-mirror-policy';

export interface FloatingLiveStreamMirrorProps {
  readonly paneKey: string;
  readonly mode: Exclude<BusinessFloatingMode, 'closed'>;
  readonly title: string;
  readonly onActiveWorkspace: boolean;
  readonly connectingLiveHost?: boolean;
  readonly onJumpToWorkspace?: () => void;
  readonly onRetryFloating?: () => void;
  readonly onCloseFloating?: () => void;
  readonly onMeasuredAspect?: (aspect: number) => void;
  readonly sendInput?: (sessionId: string, payload: RemoteWindowInputEventPayload) => unknown;
  readonly onRemoteWindowMessage?: RemoteWindowOverlayProps['onRemoteWindowMessage'];
  readonly keyboardInsetPx?: number;
}

type FloatingHarmonyKeyboardBridge = {
  show(): void;
  hide?(): void;
  showRemoteIme?(): void;
};

type FloatingHarmonyImeHandler = {
  onText(text: string): void;
  onDelete(length: number): void;
  onEnter(): void;
};

type FloatingHarmonyWindow = Window & {
  ZTermHarmonyKeyboard?: FloatingHarmonyKeyboardBridge;
  ZTermHarmonyIme?: FloatingHarmonyImeHandler;
  __ZTERM_HARMONY_KEYBOARD_INSET_PX?: number;
};

const FLOATING_AUTO_ENTER_FALLBACK_MS = 1600;
const FLOATING_SUBMIT_DEDUPE_MS = 80;

function getFloatingHarmonyKeyboardBridge(): FloatingHarmonyKeyboardBridge | undefined {
  return typeof window === 'undefined' ? undefined : (window as FloatingHarmonyWindow).ZTermHarmonyKeyboard;
}

interface DrawableSource {
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
  readonly destW: number;
  readonly destH: number;
  readonly aspect: number;
}

function parseCanvasContentRect(canvas: HTMLCanvasElement): { sx: number; sy: number; sw: number; sh: number } | null {
  const raw = canvas.dataset?.paneContentRect;
  const parts = raw ? raw.split(',').map((item) => Number(item)) : [];
  const valid = parts.length === 4 && parts.every((n) => Number.isFinite(n)) && parts[2]! > 0 && parts[3]! > 0;
    if (!valid) return null;
  {
    const sx = Math.max(0, Math.min(canvas.width, parts[0]!));
    const sy = Math.max(0, Math.min(canvas.height, parts[1]!));
    const sw = Math.max(1, Math.min(canvas.width - sx, parts[2]!));
    const sh = Math.max(1, Math.min(canvas.height - sy, parts[3]!));
    return { sx, sy, sw, sh };
  }
}

function readDrawableSource(
  drawable: HTMLVideoElement | HTMLCanvasElement | null,
): DrawableSource | null {
    if (!drawable) return null;
  if (drawable instanceof HTMLVideoElement) return drawable.readyState >= 2 && drawable.videoWidth > 0 && drawable.videoHeight > 0
          ? {
              sx: 0,
              sy: 0,
              sw: drawable.videoWidth,
              sh: drawable.videoHeight,
              destW: drawable.videoWidth,
              destH: drawable.videoHeight,
              aspect: drawable.videoWidth / drawable.videoHeight,
            }
          : null;
  if (drawable.width > 0 && drawable.height > 0
          && (drawable.dataset?.previewCanvas !== 'true'
            || drawable.hasAttribute('data-preview-ready')
            || Boolean(drawable.dataset?.paneSourceAspect))) {
    const crop = parseCanvasContentRect(drawable);
    const sx = crop ? crop.sx : 0;
    const sy = crop ? crop.sy : 0;
    const sw = crop ? crop.sw : drawable.width;
    const sh = crop ? crop.sh : drawable.height;
    const destW = Math.max(1, Math.round(sw));
    const destH = Math.max(1, Math.round(sh));
    const parsedAspect = Number(drawable.dataset?.paneSourceAspect);
    const aspect = Number.isFinite(parsedAspect) && parsedAspect > 0
      ? parsedAspect
      : destW / Math.max(1, destH);
    return { sx, sy, sw, sh, destW, destH, aspect };
  }
  return null;
}

function computeContainedNormalizedPoint(
  canvas: HTMLCanvasElement,
  clientX: number,
  clientY: number,
): { x: number; y: number } | null {
  const rect = canvas.getBoundingClientRect();
    if ((rect.width <= 0 || rect.height <= 0)) return null;
  {
    const srcW = canvas.width > 0 ? canvas.width : rect.width;
    const srcH = canvas.height > 0 ? canvas.height : rect.height;
    const scale = Math.min(rect.width / srcW, rect.height / srcH);
    const drawW = srcW * scale;
    const drawH = srcH * scale;
    const offsetX = rect.left + (rect.width - drawW) / 2;
    const offsetY = rect.top + (rect.height - drawH) / 2;
    const rawX = (clientX - offsetX) / Math.max(1, drawW);
    const rawY = (clientY - offsetY) / Math.max(1, drawH);
    return {
      x: Math.min(1, Math.max(0, rawX)),
      y: Math.min(1, Math.max(0, rawY)),
    };
  }
}

export function FloatingLiveStreamMirror({
  paneKey,
  mode,
  title,
  onActiveWorkspace,
  connectingLiveHost = false,
  onJumpToWorkspace,
  onRetryFloating,
  onCloseFloating,
  onMeasuredAspect,
  sendInput,
  onRemoteWindowMessage,
}: FloatingLiveStreamMirrorProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const virtualMousePosRef = useRef<VirtualMousePosition>({ normX: 0.5, normY: 0.5 });
  const [virtualMousePos, setVirtualMousePos] = useState<VirtualMousePosition>({ normX: 0.5, normY: 0.5 });
  const [floatingCursorNeeded, setFloatingCursorNeeded] = useState(false);
  const activePointerIdRef = useRef<number | null>(null);
  const touchGestureRef = useRef<RemoteWindowTouchPointerState>(createRemoteWindowTouchPointerState());
  const touchLongPressTimerRef = useRef<number | null>(null);
  const harmonyRetryTimerRef = useRef<number | null>(null);
  const autoEnterTimerRef = useRef<number | null>(null);
  const pendingAutoEnterRef = useRef<{
    sequence: string;
    sessionId: string;
    streamId: string;
    targetId: string;
    fallbackTimerId: number | null;
  } | null>(null);
  const focusRemoteTriggeredRef = useRef(false);
  const lastSubmitAtRef = useRef(0);
  const lastReportedAspectRef = useRef<number | null>(null);
  const onMeasuredAspectRef = useRef(onMeasuredAspect);
  onMeasuredAspectRef.current = onMeasuredAspect;
  const sendInputRef = useRef(sendInput);
  sendInputRef.current = sendInput;
  const [inputOpen, setInputOpen] = useState(false);
  const inputOpenRef = useRef(inputOpen);
  inputOpenRef.current = inputOpen;
  const [draft, setDraft] = useState('');
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [hasDrawable, setHasDrawable] = useState<boolean>(() =>
    Boolean(readDrawableSource(getFloatingLiveSurface(paneKey)?.getDrawable() ?? null)),
  );
  const renderDecision = decideFloatingMirrorRender({
    mode,
    hasDrawable,
    onActiveWorkspace,
  });
  const interactiveRef = useRef(renderDecision.interactive);
  interactiveRef.current = renderDecision.interactive;

  const clearTouchLongPressTimer = useCallback(() => {
    (touchLongPressTimerRef.current !== null)
      && (window.clearTimeout(touchLongPressTimerRef.current), (touchLongPressTimerRef.current = null));
  }, []);

  const clearFloatingImeTimers = useCallback(() => {
    (harmonyRetryTimerRef.current !== null)
      && (window.clearTimeout(harmonyRetryTimerRef.current), (harmonyRetryTimerRef.current = null));
    (autoEnterTimerRef.current !== null)
      && (window.clearTimeout(autoEnterTimerRef.current), (autoEnterTimerRef.current = null));
    const pending = pendingAutoEnterRef.current;
    (pending?.fallbackTimerId != null) && window.clearTimeout(pending.fallbackTimerId);
    pendingAutoEnterRef.current = null;
  }, []);

  const summonFloatingKeyboard = useCallback((remoteTriggered: boolean) => {
    (harmonyRetryTimerRef.current !== null)
      && (window.clearTimeout(harmonyRetryTimerRef.current), (harmonyRetryTimerRef.current = null));
    const bridge = getFloatingHarmonyKeyboardBridge();
    const useRemoteIme = Boolean(remoteTriggered && typeof bridge?.showRemoteIme === 'function');
    const summonRemoteWithRetry = () => {
      bridge!.showRemoteIme!();
      harmonyRetryTimerRef.current = typeof window === 'undefined' ? null : window.setTimeout(() => {
        harmonyRetryTimerRef.current = null;
        const win = window as FloatingHarmonyWindow;
        const inset = Number(win.__ZTERM_HARMONY_KEYBOARD_INSET_PX || 0);
        const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
        Boolean(inputRef.current) && activeEl === inputRef.current && inset <= 0 && bridge?.showRemoteIme?.();
      }, 140);
    };
    useRemoteIme
      ? summonRemoteWithRetry()
      : (typeof bridge?.show === 'function')
        ? bridge.show()
        : Capacitor.isNativePlatform()
          ? void Keyboard.show().catch(() => undefined)
          : undefined;
  }, []);

  const hideFloatingKeyboard = useCallback(() => {
    (harmonyRetryTimerRef.current !== null)
      && (window.clearTimeout(harmonyRetryTimerRef.current), (harmonyRetryTimerRef.current = null));
    const bridge = getFloatingHarmonyKeyboardBridge();
    (typeof bridge?.hide === 'function')
      ? bridge.hide()
      : Capacitor.isNativePlatform()
        ? void Keyboard.hide().catch(() => undefined)
        : undefined;
  }, []);

  const scheduleTrailingAutoEnter = useCallback((ctx: { sessionId: string; streamId: string; targetId: string }) => {
    (autoEnterTimerRef.current !== null)
      && (window.clearTimeout(autoEnterTimerRef.current), (autoEnterTimerRef.current = null));
    autoEnterTimerRef.current = typeof window === 'undefined' ? null : window.setTimeout(() => {
      autoEnterTimerRef.current = null;
      const curSend = sendInputRef.current;
      Boolean(curSend && interactiveRef.current) && dispatchRemoteWindowStandaloneEnter({
        activeSessionId: ctx.sessionId,
        streamId: ctx.streamId,
        targetId: ctx.targetId,
        sendInput: curSend,
      });
    }, REMOTE_WINDOW_FOUR_CORNER_CONFIG.bottomDocks.autoEnterDelayMs);
  }, []);

  useEffect(() => {
    lastReportedAspectRef.current = null;
    activePointerIdRef.current = null;
    clearTouchLongPressTimer();
    clearFloatingImeTimers();
    touchGestureRef.current = createRemoteWindowTouchPointerState();
    return () => {
      clearTouchLongPressTimer();
      clearFloatingImeTimers();
    };
  }, [clearFloatingImeTimers, clearTouchLongPressTimer, paneKey]);

  useLayoutEffect(() => {
    const shouldFocus = inputOpen && renderDecision.interactive;
    const remoteTriggered = focusRemoteTriggeredRef.current;
    const runFocus = () => {
      focusRemoteTriggeredRef.current = false;
      inputRef.current?.focus({ preventScroll: true });
      summonFloatingKeyboard(remoteTriggered);
    };
    shouldFocus && runFocus();
  }, [inputOpen, renderDecision.interactive, summonFloatingKeyboard]);

  useEffect(() => {
    const syncDrawableFlag = () => {
      const provider = getFloatingLiveSurface(paneKey);
      const source = readDrawableSource(provider?.getDrawable() ?? null);
      const nextAspect = source?.aspect ?? provider?.getSourceAspect?.() ?? null;
      setHasDrawable((prev) => (prev === Boolean(source) ? prev : Boolean(source)));
            if ((typeof nextAspect === 'number' && Number.isFinite(nextAspect) && nextAspect > 0 && onMeasuredAspectRef.current)) {
      const prevAspect = lastReportedAspectRef.current;
            if ((prevAspect === null || Math.abs(prevAspect - nextAspect) > 0.01)) {
      lastReportedAspectRef.current = nextAspect;
      onMeasuredAspectRef.current?.(nextAspect);
      }
      }
    };
    syncDrawableFlag();
    const unsubRegistry = subscribeFloatingLiveSurface(paneKey, syncDrawableFlag);
    const pollId = !renderDecision.runRafBlit && (mode === 'window' || mode === 'expanded')
      ? window.setInterval(syncDrawableFlag, 250)
      : null;
    if (!renderDecision.runRafBlit) {
      return () => {
        unsubRegistry();
        if (pollId !== null) window.clearInterval(pollId);
      };
    }
    {
      let rafId: number | null = null;
      let cancelled = false;
      const blitFrame = () => {
                if (cancelled) return undefined;
        {
          const canvas = canvasRef.current;
          const provider = getFloatingLiveSurface(paneKey);
          const drawable = provider?.getDrawable() ?? null;
          const source = readDrawableSource(drawable);
          const nextAspect = source?.aspect ?? provider?.getSourceAspect?.() ?? null;
          setHasDrawable((prev) => (prev === Boolean(source) ? prev : Boolean(source)));
                    if ((typeof nextAspect === 'number' && Number.isFinite(nextAspect) && nextAspect > 0 && onMeasuredAspectRef.current)) {
          const prevAspect = lastReportedAspectRef.current;
                    if ((prevAspect === null || Math.abs(prevAspect - nextAspect) > 0.01)) {
          lastReportedAspectRef.current = nextAspect;
          onMeasuredAspectRef.current?.(nextAspect);
          }
          }
                    if ((canvas && drawable && source)) {
                    if ((canvas.width !== source.destW || canvas.height !== source.destH)) {
          canvas.width = source.destW;
          canvas.height = source.destH;
          }
          const ctx = canvas.getContext('2d');
                    if ((ctx)) {
          try {
            ctx.drawImage(
              drawable,
              source.sx,
              source.sy,
              source.sw,
              source.sh,
              0,
              0,
              canvas.width,
              canvas.height,
            );
          } catch {
            // Hold previous painted frame on transient read error; never clear to black.
          }
          }
          }
          rafId = window.requestAnimationFrame(blitFrame);
        }
      };
      rafId = window.requestAnimationFrame(blitFrame);
      return () => {
        cancelled = true;
        unsubRegistry();
        if (pollId !== null) window.clearInterval(pollId);
        if (rafId !== null) window.cancelAnimationFrame(rafId);
      };
    }
  }, [mode, paneKey, renderDecision.runRafBlit]);

  const resolveFloatingSurfaceGeometry = useCallback((): RemoteWindowTouchSurfaceGeometry | null => {
    const canvas = canvasRef.current;
    const rect = canvas ? canvas.getBoundingClientRect() : null;
    const provider = getFloatingLiveSurface(paneKey);
    const source = readDrawableSource(provider?.getDrawable() ?? null);
    const srcW = source?.destW ?? (canvas && canvas.width > 0 ? canvas.width : rect?.width ?? 0);
    const srcH = source?.destH ?? (canvas && canvas.height > 0 ? canvas.height : rect?.height ?? 0);
        if ((!rect || rect.width <= 0 || rect.height <= 0 || srcW <= 0 || srcH <= 0)) return null;
    {
      const scale = Math.min(rect.width / srcW, rect.height / srcH);
      const drawW = srcW * scale;
      const drawH = srcH * scale;
      return {
        surfaceRect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
        contentRect: {
          left: (rect.width - drawW) / 2,
          top: (rect.height - drawH) / 2,
          width: drawW,
          height: drawH,
        },
        sourceRect: { x: 0, y: 0, width: srcW, height: srcH },
        atlasNormCrop: null,
      };
    }
  }, [paneKey]);

  const emitFloatingActionInput = useCallback((
    event: RemoteWindowInputEventPayload['event'],
    _lane?: 'reliable' | 'continuous',
  ) => {
    const sessionCtx = getFloatingLiveSurface(paneKey)?.getSessionContext() ?? null;
        if ((!renderDecision.interactive || !sendInput || !sessionCtx)) return undefined;
    sendInput(sessionCtx.sessionId, {
      streamId: sessionCtx.streamId,
      targetId: sessionCtx.targetId,
      event,
    });
  }, [paneKey, renderDecision.interactive, sendInput]);

  const publishFloatingInputContext = useCallback(() => {}, []);

  const sendKeyToFloating = (key: string, code: string) => {
    const sessionCtx = getFloatingLiveSurface(paneKey)?.getSessionContext() ?? null;
        if ((!renderDecision.interactive || !sendInput || !sessionCtx)) return undefined;
    sendInput(sessionCtx.sessionId, {
      streamId: sessionCtx.streamId,
      targetId: sessionCtx.targetId,
      event: { kind: 'key', phase: 'down', key, code },
    });
    sendInput(sessionCtx.sessionId, {
      streamId: sessionCtx.streamId,
      targetId: sessionCtx.targetId,
      event: { kind: 'key', phase: 'up', key, code },
    });
  };

  const submitFloatingDraft = () => {
    const sessionCtx = getFloatingLiveSurface(paneKey)?.getSessionContext() ?? null;
    const now = Date.now();
    const blocked = !renderDecision.interactive
      || !sendInput
      || !sessionCtx
      || (now - lastSubmitAtRef.current < FLOATING_SUBMIT_DEDUPE_MS);
    const performSubmit = () => {
      lastSubmitAtRef.current = now;
      const text = draftRef.current;
      const ctx = {
        sessionId: sessionCtx!.sessionId,
        streamId: sessionCtx!.streamId,
        targetId: sessionCtx!.targetId,
      };
      const scheduleAfterSend = (dispatchedSeq: string) => {
        const prevPending = pendingAutoEnterRef.current;
        (prevPending?.fallbackTimerId != null) && window.clearTimeout(prevPending.fallbackTimerId);
        pendingAutoEnterRef.current = null;
        (autoEnterTimerRef.current !== null)
          && (window.clearTimeout(autoEnterTimerRef.current), (autoEnterTimerRef.current = null));
        const registerFallback = () => {
          const fallbackTimerId = typeof window === 'undefined' ? null : window.setTimeout(() => {
            const cur = pendingAutoEnterRef.current;
            const runFallback = () => {
              pendingAutoEnterRef.current = null;
              const curSend = sendInputRef.current;
              Boolean(curSend && interactiveRef.current) && dispatchRemoteWindowStandaloneEnter({
                activeSessionId: ctx.sessionId,
                streamId: ctx.streamId,
                targetId: ctx.targetId,
                sendInput: curSend,
              });
            };
            cur && cur.sequence === dispatchedSeq && runFallback();
          }, FLOATING_AUTO_ENTER_FALLBACK_MS);
          pendingAutoEnterRef.current = {
            sequence: dispatchedSeq,
            ...ctx,
            fallbackTimerId,
          };
        };
        onRemoteWindowMessage ? registerFallback() : scheduleTrailingAutoEnter(ctx);
      };
      const submitNonEmptyText = () => {
        const idempotencyKey = `float-draft-${now}-${Math.random().toString(36).slice(2, 8)}`;
        const dispatchedSeq = dispatchRemoteWindowStandaloneText({
          activeSessionId: ctx.sessionId,
          streamId: ctx.streamId,
          targetId: ctx.targetId,
          text,
          idempotencyKey,
          sendInput,
        });
        draftRef.current = '';
        setDraft('');
        Boolean(dispatchedSeq && !text.endsWith('\r') && !text.endsWith('\n')) && scheduleAfterSend(dispatchedSeq!);
      };
      return text.length === 0
        ? dispatchRemoteWindowStandaloneEnter({
            activeSessionId: ctx.sessionId,
            streamId: ctx.streamId,
            targetId: ctx.targetId,
            sendInput,
          })
        : submitNonEmptyText();
    };
    return blocked ? undefined : performSubmit();
  };
  const submitFloatingDraftRef = useRef(submitFloatingDraft);
  submitFloatingDraftRef.current = submitFloatingDraft;

  useEffect(() => {
    const subscribe = () => onRemoteWindowMessage!((msg) => {
      const sessionCtx = getFloatingLiveSurface(paneKey)?.getSessionContext() ?? null;
      const matchedAck = msg.type === 'remote-window-input-ack'
        && Boolean(sessionCtx)
        && msg.payload.streamId === sessionCtx!.streamId
        && msg.payload.targetId === sessionCtx!.targetId;
      const processAck = (ack: Extract<typeof msg, { type: 'remote-window-input-ack' }>) => {
        const pending = pendingAutoEnterRef.current;
        const pendingMatched = Boolean(
          pending
          && pending.sequence === ack.control.sequence
          && pending.streamId === ack.payload.streamId
          && pending.targetId === ack.payload.targetId,
        );
        const cancelPending = () => {
          (pending?.fallbackTimerId != null) && window.clearTimeout(pending.fallbackTimerId);
          pendingAutoEnterRef.current = null;
        };
        const confirmPending = () => {
          cancelPending();
          pending && scheduleTrailingAutoEnter({
            sessionId: pending.sessionId,
            streamId: pending.streamId,
            targetId: pending.targetId,
          });
        };
        const focusInputNow = () => {
          focusRemoteTriggeredRef.current = false;
          inputRef.current?.focus({ preventScroll: true });
          summonFloatingKeyboard(true);
        };
        const handleFocusedTrue = () => {
          focusRemoteTriggeredRef.current = true;
          inputOpenRef.current ? focusInputNow() : setInputOpen(true);
        };
        const handleFocusedFalse = () => {
          inputRef.current?.blur();
          hideFloatingKeyboard();
          setInputOpen(false);
        };
        const handleAccepted = () => {
          pendingMatched && confirmPending();
          ack.payload.textInputFocused === true
            ? handleFocusedTrue()
            : ack.payload.textInputFocused === false && draftRef.current.trim().length === 0
              ? handleFocusedFalse()
              : undefined;
        };
        ack.control.accepted ? handleAccepted() : pendingMatched && cancelPending();
      };
      matchedAck && msg.type === 'remote-window-input-ack' && processAck(msg);
    });
    return !onRemoteWindowMessage || !renderDecision.interactive ? undefined : subscribe();
  }, [hideFloatingKeyboard, onRemoteWindowMessage, paneKey, renderDecision.interactive, scheduleTrailingAutoEnter, summonFloatingKeyboard]);

  useEffect(() => {
    const attach = (editor: HTMLInputElement) => {
      const onBeforeInput = (event: InputEvent) => {
        !event.isComposing
          && isMobileImeEnterBeforeInput(event.inputType, event.data)
          && (event.preventDefault(), submitFloatingDraftRef.current());
      };
      editor.addEventListener('beforeinput', onBeforeInput);
      return () => editor.removeEventListener('beforeinput', onBeforeInput);
    };
    const editor = inputOpen && renderDecision.interactive ? inputRef.current : null;
    return editor ? attach(editor) : undefined;
  }, [inputOpen, renderDecision.interactive]);

  useEffect(() => {
    const register = () => {
      const imeWin = window as FloatingHarmonyWindow;
      const prevHandler = imeWin.ZTermHarmonyIme;
      const handler: FloatingHarmonyImeHandler = {
        onText(text: string) {
          const textKind = classifyHarmonyImeText(text);
          const appendAndSet = (chunk: string) => {
            const next = `${draftRef.current}${chunk}`;
            draftRef.current = next;
            setDraft(next);
          };
          const handleTrailingEnter = () => {
            const body = text.replace(/[\r\n]+$/, '');
            body && appendAndSet(body);
            submitFloatingDraftRef.current();
          };
          textKind === 'enter-only'
            ? submitFloatingDraftRef.current()
            : textKind === 'text-with-trailing-enter'
              ? handleTrailingEnter()
              : appendAndSet(text);
        },
        onDelete(length: number) {
          const count = Math.max(1, Math.min(256, Math.trunc(length) || 1));
          const next = draftRef.current.slice(0, Math.max(0, draftRef.current.length - count));
          draftRef.current = next;
          setDraft(next);
        },
        onEnter() {
          submitFloatingDraftRef.current();
        },
      };
      imeWin.ZTermHarmonyIme = handler;
      return () => {
        imeWin.ZTermHarmonyIme === handler && (
          prevHandler !== undefined
            ? (imeWin.ZTermHarmonyIme = prevHandler)
            : delete imeWin.ZTermHarmonyIme
        );
      };
    };
    return typeof window === 'undefined' || !inputOpen || !renderDecision.interactive ? undefined : register();
  }, [inputOpen, renderDecision.interactive]);

  const isTouchGestureMode = (event: ReactPointerEvent<HTMLCanvasElement>): boolean => {
    const targetId = getFloatingLiveSurface(paneKey)?.getSessionContext()?.targetId ?? '';
    return event.pointerType === 'touch' && !targetId.startsWith('android-display:');
  };

  const toTouchSample = (event: ReactPointerEvent<HTMLCanvasElement>): RemoteWindowTouchPointerSample => ({
    pointerId: event.pointerId,
    pointerType: event.pointerType || 'touch',
    clientX: event.clientX,
    clientY: event.clientY,
    button: event.button,
    buttons: event.buttons,
    timeMs: Date.now(),
  });

  const dispatchTouchPointer = (
    event: ReactPointerEvent<HTMLCanvasElement>,
    phase: 'down' | 'move' | 'up' | 'cancel',
  ) => {
    event.stopPropagation();
    const geometry = resolveFloatingSurfaceGeometry();
    if (!geometry) return;
    const sample = toTouchSample(event);
    const scrollFraction = readRemoteWindowTouchScrollFraction();
    const invertGestureDirection = readRemoteWindowTouchScrollInverted();

    if (phase === 'down') {
      event.preventDefault();
      event.currentTarget.setPointerCapture?.(event.pointerId);
      const result = resolveRemoteWindowTouchPointerDownRuntime({
        state: touchGestureRef.current,
        pointer: sample,
        geometry,
        zoomedProjection: false,
        touchMode: true,
      });
      touchGestureRef.current = result.nextState;
      for (const remoteEvent of result.remoteEvents) emitFloatingActionInput(remoteEvent, 'reliable');
      clearTouchLongPressTimer();
      touchLongPressTimerRef.current = window.setTimeout(() => {
        touchLongPressTimerRef.current = null;
        const current = touchGestureRef.current;
        if (current.mode !== 'actionPending' || current.pointerId !== sample.pointerId) return;
        const liveGeometry = resolveFloatingSurfaceGeometry();
        if (!liveGeometry) return;
        const held = resolveRemoteWindowTouchLongPressRuntime({ state: current, geometry: liveGeometry });
        touchGestureRef.current = held.nextState;
        for (const remoteEvent of held.remoteEvents) emitFloatingActionInput(remoteEvent, 'reliable');
      }, REMOTE_WINDOW_LONG_PRESS_MS);
      return;
    }

    if (phase === 'move') {
      const current = touchGestureRef.current;
      if (current.mode === 'idle') return;
      const result = resolveRemoteWindowTouchPointerMoveRuntime({
        state: current,
        pointer: sample,
        geometry,
        touchMode: true,
        scrollFraction,
        invertGestureDirection,
      });
      if (result.nextState.mode !== 'actionPending') clearTouchLongPressTimer();
      touchGestureRef.current = result.nextState;
      if (result.consumed) event.preventDefault();
      for (const remoteEvent of result.remoteEvents) {
        emitFloatingActionInput(remoteEvent, remoteEvent.kind === 'scroll' ? 'continuous' : 'reliable');
      }
      return;
    }

    clearTouchLongPressTimer();
    const current = touchGestureRef.current;
    const result = phase === 'cancel'
      ? resolveRemoteWindowTouchPointerCancelRuntime({ state: current, pointer: sample, geometry })
      : resolveRemoteWindowTouchPointerUpRuntime({
          state: current,
          pointer: { ...sample, buttons: 0 },
          geometry,
          scrollFraction,
          invertGestureDirection,
          touchMode: true,
        });
    touchGestureRef.current = result.nextState;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    for (const remoteEvent of result.remoteEvents) emitFloatingActionInput(remoteEvent, 'reliable');
  };

  const dispatchPointer = (
    event: ReactPointerEvent<HTMLCanvasElement>,
    phase: 'down' | 'move' | 'up',
  ) => {
    event.stopPropagation();
    const canvas = canvasRef.current;
    const provider = getFloatingLiveSurface(paneKey);
    const sessionCtx = provider?.getSessionContext() ?? null;
    const point = canvas ? computeContainedNormalizedPoint(canvas, event.clientX, event.clientY) : null;
    const mappedButton: 'left' | 'middle' | 'right' = event.button === 2
      ? 'right'
      : event.button === 1
        ? 'middle'
        : 'left';
    const pressedMask = phase === 'up'
      ? 0
      : mappedButton === 'right'
        ? 2
        : mappedButton === 'middle'
          ? 4
          : 1;
    ((phase === 'down')
      ? (() => {
          activePointerIdRef.current = event.pointerId;
          event.currentTarget.setPointerCapture?.(event.pointerId);
        })()
      : (phase === 'up' && activePointerIdRef.current === event.pointerId)
        ? (() => {
            activePointerIdRef.current = null;
            event.currentTarget.releasePointerCapture?.(event.pointerId);
          })()
        : undefined);
    const allowMove = phase !== 'move' || activePointerIdRef.current === event.pointerId;
        if ((!allowMove || !renderDecision.interactive || !sendInput || !sessionCtx || !point)) return undefined;
    sendInput(sessionCtx.sessionId, {
      streamId: sessionCtx.streamId,
      targetId: sessionCtx.targetId,
      event: {
        kind: 'pointer',
        phase,
        pointerId: event.pointerId,
        button: mappedButton,
        buttons: pressedMask,
        x: Math.round(event.clientX),
        y: Math.round(event.clientY),
        normalizedX: point.x,
        normalizedY: point.y,
      },
    });
  };

  const handleWheel = (event: ReactWheelEvent<HTMLCanvasElement>) => {
    event.stopPropagation();
    const canvas = canvasRef.current;
    const provider = getFloatingLiveSurface(paneKey);
    const sessionCtx = provider?.getSessionContext() ?? null;
    const point = canvas ? computeContainedNormalizedPoint(canvas, event.clientX, event.clientY) : null;
        if ((!renderDecision.interactive || !sendInput || !sessionCtx || !point)) return undefined;
    sendInput(sessionCtx.sessionId, {
      streamId: sessionCtx.streamId,
      targetId: sessionCtx.targetId,
      event: {
        kind: 'scroll',
        unit: 'pixel',
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        x: Math.round(event.clientX),
        y: Math.round(event.clientY),
        normalizedX: point.x,
        normalizedY: point.y,
      },
    });
  };

  const floatingBtnStyle = {
    height: 26,
    padding: '0 7px',
    borderRadius: 6,
    border: '1px solid rgba(148, 163, 184, 0.35)',
    background: 'rgba(15, 23, 42, 0.92)',
    color: '#e2e8f0',
    fontSize: 11,
    fontWeight: 600,
    flexShrink: 0,
    cursor: 'pointer',
  } as const;

  return (
    <div
      data-testid="floating-live-mirror"
      onKeyDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      style={{
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        height: '100%',
        background: '#020617',
        overflow: 'hidden',
      }}
    >
      <div
        data-testid="floating-live-mirror-stage"
        style={{
          position: 'relative',
          flex: 1,
          minHeight: 0,
          width: '100%',
          overflow: 'hidden',
        }}
      >
        <canvas
          ref={canvasRef}
          data-testid="floating-live-mirror-canvas"
          aria-label={title}
          onPointerDown={(e) => isTouchGestureMode(e) ? dispatchTouchPointer(e, 'down') : dispatchPointer(e, 'down')}
          onPointerMove={(e) => isTouchGestureMode(e) ? dispatchTouchPointer(e, 'move') : dispatchPointer(e, 'move')}
          onPointerUp={(e) => isTouchGestureMode(e) ? dispatchTouchPointer(e, 'up') : dispatchPointer(e, 'up')}
          onPointerCancel={(e) => isTouchGestureMode(e) ? dispatchTouchPointer(e, 'cancel') : dispatchPointer(e, 'up')}
          onWheel={handleWheel}
          style={{
            display: 'block',
            width: '100%',
            height: '100%',
            objectFit: 'contain',
            touchAction: 'none',
          }}
        />
        <RemoteWindowVirtualControlsOverlay
          active={renderDecision.interactive && !Boolean(getFloatingLiveSurface(paneKey)?.getSessionContext()?.targetId?.startsWith('android-display:'))}
          isolated
          onCursorNeededChange={setFloatingCursorNeeded}
          virtualMousePosRef={virtualMousePosRef}
          setVirtualMousePos={setVirtualMousePos}
          resolveSurfaceInputGeometry={resolveFloatingSurfaceGeometry}
          emitRemoteWindowActionInput={emitFloatingActionInput}
          publishRemoteWindowInputContext={publishFloatingInputContext}
          portalContainer={null}
        />
        {renderDecision.interactive && floatingCursorNeeded ? (
          <div
            data-testid="floating-mirror-virtual-mouse-stage"
            style={resolveVirtualCursorStageStyle(
              canvasRef.current?.getBoundingClientRect() ?? null,
              canvasRef.current && canvasRef.current.width > 0 && canvasRef.current.height > 0
                ? { width: canvasRef.current.width, height: canvasRef.current.height }
                : null,
            )}
          >
            <VirtualMouseCursor pos={virtualMousePos} />
          </div>
        ) : null}
        {renderDecision.interactive && !inputOpen ? (
          <button
            type="button"
            data-testid="floating-mirror-input-toggle"
            aria-label="输入到浮窗"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              setInputOpen(true);
            }}
            style={{
              position: 'absolute',
              left: 8,
              bottom: 8,
              height: 28,
              padding: '0 10px',
              borderRadius: 999,
              border: '1px solid rgba(56, 189, 248, 0.5)',
              background: 'rgba(15, 23, 42, 0.88)',
              color: '#e0f2fe',
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer',
              zIndex: 5,
            }}
          >
            输入
          </button>
        ) : null}
        {renderDecision.showFallbackBanner ? (
          <div
            data-testid="floating-live-mirror-fallback"
            style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 10,
              padding: 12,
              background: 'rgba(2, 6, 23, 0.82)',
              color: '#e2e8f0',
              textAlign: 'center',
              fontSize: 12,
            }}
          >
            <span>{connectingLiveHost ? `${title} 正在连接浮窗画面…` : `${title} 在其他工作区标签中`}</span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'center' }}>
              {onJumpToWorkspace ? (
                <button
                  type="button"
                  data-testid="floating-live-mirror-jump-btn"
                  onClick={onJumpToWorkspace}
                  style={{
                    height: 32,
                    padding: '0 12px',
                    borderRadius: 8,
                    border: '1px solid rgba(148, 163, 184, 0.45)',
                    background: '#1e293b',
                    color: '#f8fafc',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  切回原标签继续查看
                </button>
              ) : null}
              {onRetryFloating ? (
                <button
                  type="button"
                  data-testid="floating-live-mirror-retry-btn"
                  onClick={onRetryFloating}
                  style={{
                    height: 32,
                    padding: '0 12px',
                    borderRadius: 8,
                    border: '1px solid rgba(56, 189, 248, 0.55)',
                    background: 'rgba(14, 165, 233, 0.22)',
                    color: '#bae6fd',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  重试
                </button>
              ) : null}
              {onCloseFloating ? (
                <button
                  type="button"
                  data-testid="floating-live-mirror-close-btn"
                  onClick={onCloseFloating}
                  style={{
                    height: 32,
                    padding: '0 12px',
                    borderRadius: 8,
                    border: '1px solid rgba(248, 113, 113, 0.55)',
                    background: 'rgba(239, 68, 68, 0.22)',
                    color: '#fecaca',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  关闭浮窗
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
      {renderDecision.interactive && inputOpen ? (
        <div
          data-testid="floating-mirror-input-bar"
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          style={{
            flexShrink: 0,
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            padding: mode === 'expanded' ? '4px 6px' : '4px 30px 4px 6px',
            borderTop: '1px solid rgba(148, 163, 184, 0.25)',
            background: 'rgba(15, 23, 42, 0.96)',
            zIndex: 6,
            overflowX: 'auto',
          }}
        >
          <input
            ref={inputRef}
            data-testid="floating-mirror-text-input"
            aria-label="输入到浮窗"
            placeholder="输入到浮窗..."
            value={draft}
            onChange={(e) => {
              draftRef.current = e.target.value;
              setDraft(e.target.value);
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              ((e.key === 'Enter')
                ? (() => {
                    e.preventDefault();
                    submitFloatingDraft();
                  })()
                : (e.key === 'Escape')
                  ? (() => {
                      e.preventDefault();
                      sendKeyToFloating('Escape', 'Escape');
                    })()
                  : undefined);
            }}
            style={{
              flex: 1,
              minWidth: 72,
              height: 26,
              padding: '0 8px',
              borderRadius: 6,
              border: '1px solid rgba(148, 163, 184, 0.35)',
              background: '#0f172a',
              color: '#f8fafc',
              fontSize: 12,
              outline: 'none',
            }}
          />
          <button
            type="button"
            data-testid="floating-mirror-send-btn"
            aria-label="发送到浮窗"
            onPointerDown={(e) => e.preventDefault()}
            onClick={submitFloatingDraft}
            style={{ ...floatingBtnStyle, borderColor: 'rgba(56, 189, 248, 0.55)', color: '#bae6fd' }}
          >
            发送
          </button>
          <button
            type="button"
            data-testid="floating-mirror-enter-btn"
            aria-label="浮窗回车"
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => sendKeyToFloating('Enter', 'Enter')}
            style={floatingBtnStyle}
          >
            回车
          </button>
          <button
            type="button"
            data-testid="floating-mirror-bksp-btn"
            aria-label="浮窗退格"
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => sendKeyToFloating('Backspace', 'Backspace')}
            style={floatingBtnStyle}
          >
            退格
          </button>
          <button
            type="button"
            data-testid="floating-mirror-esc-btn"
            aria-label="浮窗Esc"
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => sendKeyToFloating('Escape', 'Escape')}
            style={floatingBtnStyle}
          >
            Esc
          </button>
          <button
            type="button"
            data-testid="floating-mirror-input-close"
            aria-label="收起浮窗输入"
            onClick={() => {
              hideFloatingKeyboard();
              setInputOpen(false);
            }}
            style={floatingBtnStyle}
          >
            收起
          </button>
        </div>
      ) : null}
    </div>
  );
}
