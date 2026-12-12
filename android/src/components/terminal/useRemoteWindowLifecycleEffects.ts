import { createDeadlineLeaseTable } from '@zterm/shared';
import { useCallback, useEffect, useRef } from 'react';
import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from 'react';
import {
  failRemoteWindowStream,
  type RemoteWindowOverlayState,
} from '../../lib/remote-window-overlay-runtime';
import type {
  RemoteWindowBrowserUserAgent,
  RemoteWindowCanvasLayoutV1,
  RemoteWindowInputEventPayload,
  RemoteWindowStreamCapabilityTelemetry,
  RemoteWindowStreamTargetManifest,
} from '../../lib/types';
import type { RemoteWindowReceiverStartupTelemetry } from '../../lib/remote-window-receiver-runtime';
import {
  isDesktopDisplayTarget,
  isRemoteWindowChromeTarget,
  triggerAutoMobileBrowserUa,
} from './remote-window-overlay-helpers';
import {
  resolveUnifiedStreamCanvasProfile,
  type RemoteWindowFontScalePreset,
} from './remote-window-canvas-profile';

export interface UseRemoteWindowLifecycleEffectsParams<TInputContext = unknown> {
  activeSessionId?: string | null;
  appForegroundActive?: boolean;
  pipActive: boolean;
  state: RemoteWindowOverlayState;
  setState: Dispatch<SetStateAction<RemoteWindowOverlayState>>;
  lockedStreamStatus: string | null;
  currentLockedStreamId: string | null;
  streamInvalidation?: { streamId: string; message?: string } | null;
  stopStream?: (sessionId: string, streamId: string) => unknown;
  resizeTargetWindow?: (sessionId: string, payload: Omit<RemoteWindowInputEventPayload, 'requestId'>) => unknown;
  handleClose: (closeEmbedded?: boolean) => void;
  handleRetryFailedStream: (userInitiated: boolean) => void;
  rearmBoundVideoPlayback: () => void;
  resetFullscreenViewport: () => void;
  resetQualityApplyState: () => void;
  clearSurfacePointerState: () => void;
  receiverMediaStream: MediaStream | null;
  setReceiverMediaStream: Dispatch<SetStateAction<MediaStream | null>>;
  setOverviewMediaStream: Dispatch<SetStateAction<MediaStream | null>>;
  setReceiverStartupTelemetry: Dispatch<SetStateAction<RemoteWindowReceiverStartupTelemetry | null>>;
  setStreamCapability: Dispatch<SetStateAction<RemoteWindowStreamCapabilityTelemetry | null>>;
  canvasLayout?: RemoteWindowCanvasLayoutV1 | null;
  setCanvasLayout: Dispatch<SetStateAction<RemoteWindowCanvasLayoutV1 | null>>;
  daemonStaticStageActiveRef?: MutableRefObject<boolean>;
  videoElementRef: RefObject<HTMLVideoElement | null>;
  fullscreenViewportRef: MutableRefObject<{ scale: number; panX: number; panY: number }>;
  activeStreamIdRef: MutableRefObject<string | null>;
  activeCanvasStreamIdRef: MutableRefObject<string | null>;
  activeFocusStreamIdRef: MutableRefObject<string | null>;
  pendingFocusStreamIdRef: MutableRefObject<string | null>;
  collectStreamStatsRef: MutableRefObject<(() => Promise<unknown>) | null>;
  activeHandoffRef: MutableRefObject<{ previousStreamId: string } | null>;
  handoffPreviousInvalidatedRef: MutableRefObject<string | null>;
  suppressBackgroundCloseUntilRef: MutableRefObject<number>;
  lastAutoResizedKeyRef: MutableRefObject<string | null>;
  ephemeralRecoverySmoothRef: MutableRefObject<boolean>;
  fontScalePreset: RemoteWindowFontScalePreset;
  fontScalePresetRef: MutableRefObject<RemoteWindowFontScalePreset>;
  baseSurfaceSize: { width: number; height: number } | null;
  imeOpenForAspectResize: boolean;
  bottomInsetPx: number;
  resizePolicy: 'resize-remote' | 'resize-remote-ppi' | 'preserve-remote';
  quickBarSuppressed: boolean;
  bodySubscriptionSuppressed: boolean;
  inputContext: TInputContext | null;
  inputContextKey: string | null;
  lastReportedQuickBarSuppressionRef: MutableRefObject<boolean | null>;
  lastReportedBodySuppressionRef: MutableRefObject<boolean | null>;
  lastReportedInputContextKeyRef: MutableRefObject<string | null>;
  onOpenStateChange?: (open: boolean) => void;
  onBodySubscriptionSuppressedChange?: (suppressed: boolean) => void;
  onInputContextChange?: (context: TInputContext | null) => void;
  updateReceiverVideoVisibility: (visible: boolean) => void;
  lastAutoBrowserUaStreamIdRef: MutableRefObject<string | null>;
  setBrowserUserAgentRequest?: (sessionId: string, target: RemoteWindowStreamTargetManifest, ua: RemoteWindowBrowserUserAgent) => Promise<unknown>;
  setBrowserUserAgent: Dispatch<SetStateAction<RemoteWindowBrowserUserAgent>>;
  setBrowserUserAgentStatus: Dispatch<SetStateAction<'idle' | 'pending' | 'applied' | 'rejected'>>;
  setBrowserUserAgentError: Dispatch<SetStateAction<string | null>>;
}

export function useRemoteWindowLifecycleEffects<TInputContext = unknown>(
  params: UseRemoteWindowLifecycleEffectsParams<TInputContext>,
): {
  handleCanvasProjectionError: (message: string) => void;
  handleBrowserUserAgentChange: (next: RemoteWindowBrowserUserAgent) => void;
} {
  const {
    activeSessionId,
    appForegroundActive,
    pipActive,
    state,
    setState,
    lockedStreamStatus,
    currentLockedStreamId,
    streamInvalidation,
    stopStream,
    resizeTargetWindow,
    handleClose,
    handleRetryFailedStream,
    rearmBoundVideoPlayback,
    resetFullscreenViewport,
    resetQualityApplyState,
    clearSurfacePointerState,
    receiverMediaStream,
    setReceiverMediaStream,
    setOverviewMediaStream,
    setReceiverStartupTelemetry,
    setStreamCapability,
    canvasLayout,
    setCanvasLayout,
    daemonStaticStageActiveRef,
    videoElementRef,
    fullscreenViewportRef,
    activeStreamIdRef,
    activeCanvasStreamIdRef,
    activeFocusStreamIdRef,
    pendingFocusStreamIdRef,
    collectStreamStatsRef,
    activeHandoffRef,
    handoffPreviousInvalidatedRef,
    suppressBackgroundCloseUntilRef,
    lastAutoResizedKeyRef,
    ephemeralRecoverySmoothRef,
    fontScalePreset,
    fontScalePresetRef,
    baseSurfaceSize,
    imeOpenForAspectResize,
    bottomInsetPx,
    resizePolicy,
    quickBarSuppressed,
    bodySubscriptionSuppressed,
    inputContext,
    inputContextKey,
    lastReportedQuickBarSuppressionRef,
    lastReportedBodySuppressionRef,
    lastReportedInputContextKeyRef,
    onOpenStateChange,
    onBodySubscriptionSuppressedChange,
    onInputContextChange,
    updateReceiverVideoVisibility,
    lastAutoBrowserUaStreamIdRef,
    setBrowserUserAgentRequest,
    setBrowserUserAgent,
    setBrowserUserAgentStatus,
    setBrowserUserAgentError,
  } = params;

  const wasBackgroundedForSuppressRef = useRef(false);
  const settledBackgroundStreamIdsRef = useRef<Set<string>>(new Set());
  const backgroundLeaseTableRef = useRef<ReturnType<typeof createDeadlineLeaseTable<'background-stream-idle' | 'suppress-grace'>> | null>(null);
  if (!backgroundLeaseTableRef.current) {
    backgroundLeaseTableRef.current = createDeadlineLeaseTable([
      { key: 'background-stream-idle', durationMs: 300_000, mode: 'idempotent-per-identity' },
      { key: 'suppress-grace', durationMs: 3_000, mode: 'sliding' },
    ]);
  }
  useEffect(() => () => backgroundLeaseTableRef.current?.cancelAll(), []);

  const settleStreamLocalTeardown = useCallback((targetStreamId: string, failureError?: Error) => {
    settledBackgroundStreamIdsRef.current.add(targetStreamId);
    if (activeStreamIdRef.current === targetStreamId) activeStreamIdRef.current = null;
    if (activeCanvasStreamIdRef.current === targetStreamId) activeCanvasStreamIdRef.current = null;
    if (activeFocusStreamIdRef.current === targetStreamId) activeFocusStreamIdRef.current = null;
    if (pendingFocusStreamIdRef.current === targetStreamId) pendingFocusStreamIdRef.current = null;
    collectStreamStatsRef.current = null;
    lastAutoResizedKeyRef.current = null;
    ephemeralRecoverySmoothRef.current = false;
    resetQualityApplyState();
    clearSurfacePointerState();
    setReceiverMediaStream(null);
    setOverviewMediaStream(null);
    setReceiverStartupTelemetry(null);
    setStreamCapability(null);
    setCanvasLayout(null);
    if (failureError) {
      setState((current) => failRemoteWindowStream(current, targetStreamId, failureError));
    }
  }, [
    activeCanvasStreamIdRef,
    activeFocusStreamIdRef,
    activeStreamIdRef,
    clearSurfacePointerState,
    collectStreamStatsRef,
    ephemeralRecoverySmoothRef,
    lastAutoResizedKeyRef,
    pendingFocusStreamIdRef,
    resetQualityApplyState,
    setCanvasLayout,
    setOverviewMediaStream,
    setReceiverMediaStream,
    setReceiverStartupTelemetry,
    setState,
    setStreamCapability,
  ]);

  const settleStreamOnce = useCallback((sid: string | null | undefined, targetStreamId: string, failureError?: Error) => {
    if (settledBackgroundStreamIdsRef.current.has(targetStreamId)) return;
    settledBackgroundStreamIdsRef.current.add(targetStreamId);
    if (sid && stopStream) void Promise.resolve(stopStream(sid, targetStreamId)).catch(() => undefined);
    settleStreamLocalTeardown(targetStreamId, failureError);
  }, [settleStreamLocalTeardown, stopStream]);

  useEffect(() => {
    const leases = backgroundLeaseTableRef.current!;
    if (appForegroundActive !== false) {
      leases.cancel('background-stream-idle');
      if (wasBackgroundedForSuppressRef.current && suppressBackgroundCloseUntilRef.current > 0) {
        wasBackgroundedForSuppressRef.current = false;
        leases.arm('suppress-grace', 'foreground-return', () => {
          suppressBackgroundCloseUntilRef.current = 0;
        });
      }
      return undefined;
    }
    wasBackgroundedForSuppressRef.current = true;
    if (Date.now() < suppressBackgroundCloseUntilRef.current) return undefined;
    if (state.phase === 'targetLocked') {
      if (!pipActive && activeSessionId && state.streamId && !settledBackgroundStreamIdsRef.current.has(state.streamId)) {
        videoElementRef.current?.pause?.();
        const sid = activeSessionId;
        const stId = state.streamId;
        leases.arm('background-stream-idle', `${sid}:${stId}`, () => {
          if (activeStreamIdRef.current !== stId) return;
          settleStreamOnce(sid, stId, new Error('远程窗口在后台空闲超时已释放'));
        });
      } else {
        leases.cancel('background-stream-idle');
      }
      return undefined;
    }
    leases.cancel('background-stream-idle');
    if (state.phase === 'closed') return undefined;
    lastReportedBodySuppressionRef.current = false;
    onBodySubscriptionSuppressedChange?.(false);
    handleClose();
    return undefined;
  }, [
    activeSessionId,
    activeStreamIdRef,
    appForegroundActive,
    handleClose,
    lastReportedBodySuppressionRef,
    onBodySubscriptionSuppressedChange,
    pipActive,
    settleStreamLocalTeardown,
    state,
    stopStream,
    suppressBackgroundCloseUntilRef,
    videoElementRef,
  ]);

  useEffect(() => {
    if (!streamInvalidation || state.phase !== 'targetLocked' || !currentLockedStreamId || currentLockedStreamId !== streamInvalidation.streamId) return;
    const activeHandoff = activeHandoffRef.current;
    if (
      (activeHandoff && activeHandoff.previousStreamId === streamInvalidation.streamId)
      || (state.streamHandoff && state.streamHandoff.previousStreamId === streamInvalidation.streamId)
    ) {
      // Server closes the outgoing stream on the same slot_key when starting the
      // replacement stream; never treat that expected close as a failure while
      // the target-switch handoff is still in flight.
      handoffPreviousInvalidatedRef.current = streamInvalidation.streamId;
      return;
    }
    backgroundLeaseTableRef.current?.cancel('background-stream-idle');
    settleStreamOnce(
      activeSessionId,
      streamInvalidation.streamId,
      new Error(streamInvalidation.message || 'remote window stream is no longer active'),
    );
  }, [
    activeCanvasStreamIdRef,
    activeFocusStreamIdRef,
    activeHandoffRef,
    activeSessionId,
    activeStreamIdRef,
    clearSurfacePointerState,
    collectStreamStatsRef,
    currentLockedStreamId,
    handoffPreviousInvalidatedRef,
    lastAutoResizedKeyRef,
    pendingFocusStreamIdRef,
    resetQualityApplyState,
    setCanvasLayout,
    setOverviewMediaStream,
    setReceiverMediaStream,
    setReceiverStartupTelemetry,
    setState,
    setStreamCapability,
    state.phase,
    state.phase === 'targetLocked' ? state.streamHandoff : null,
    stopStream,
    streamInvalidation,
  ]);

  const wasFgOrPipRef = useRef({ fg: appForegroundActive !== false, pip: pipActive });
  useEffect(() => {
    const fg = appForegroundActive !== false;
    const becameFg = fg && !wasFgOrPipRef.current.fg;
    const exitedPip = !pipActive && wasFgOrPipRef.current.pip;
    wasFgOrPipRef.current = { fg, pip: pipActive };
    if ((!becameFg && !exitedPip) || state.phase !== 'targetLocked') return;
    // Always clear transient smooth downgrade, stale auto-resize key, and stale zoom/pan
    // on foreground/PiP return so aspect ratio and resolution recover cleanly.
    ephemeralRecoverySmoothRef.current = false;
    lastAutoResizedKeyRef.current = null;
    resetFullscreenViewport();
    const videoEnded = !receiverMediaStream || (typeof receiverMediaStream.getVideoTracks === 'function' && receiverMediaStream.getVideoTracks().every((t) => t.readyState === 'ended'));
    const pickerOverlayResume = Date.now() < suppressBackgroundCloseUntilRef.current;
    // Normal `becameFg` recovery is owned by `useRemoteWindowAutoReconnect` (single deduplicated restart).
    // Never re-arm the pre-background MediaStream on `becameFg` because that races with
    // `invalidatePlayback()` from the foreground restart and revives a dead black video surface.
    if ((exitedPip || (becameFg && videoEnded && !pickerOverlayResume)) && (lockedStreamStatus === 'error' || videoEnded) && !state.streamErrorMessage?.includes('其他设备')) {
      handleRetryFailedStream(false);
    } else if (exitedPip && lockedStreamStatus === 'streaming' && !videoEnded) {
      rearmBoundVideoPlayback();
      void videoElementRef.current?.play?.().catch(() => {});
    }
  }, [
    appForegroundActive,
    ephemeralRecoverySmoothRef,
    handleRetryFailedStream,
    lastAutoResizedKeyRef,
    lockedStreamStatus,
    pipActive,
    rearmBoundVideoPlayback,
    receiverMediaStream,
    resetFullscreenViewport,
    state.phase,
    state.phase === 'targetLocked' ? state.streamErrorMessage : null,
    suppressBackgroundCloseUntilRef,
    videoElementRef,
  ]);

  const streamDisconnectedForResize = state.phase !== 'targetLocked' || !state.streamStarted || state.streamStatus === 'error' || state.streamStatus === 'idle';
  useEffect(() => {
    if (state.phase !== 'targetLocked' || !state.streamId) lastAutoResizedKeyRef.current = null;
  }, [lastAutoResizedKeyRef, state.phase, state.phase === 'targetLocked' ? state.streamId : null]);

  const aspectResizeKey = state.phase === 'targetLocked' && state.streamStarted && state.mode === 'fullscreen' && !streamDisconnectedForResize
    ? `${state.streamId}:${state.mode}:${state.target.streamTargetId}:font-${fontScalePreset}`
    : '';

  useEffect(() => {
    if (pipActive || !aspectResizeKey || !baseSurfaceSize || imeOpenForAspectResize || resizePolicy === 'preserve-remote') {
      return undefined;
    }
    if (state.phase !== 'targetLocked' || !state.streamId || !activeSessionId || !resizeTargetWindow) {
      return undefined;
    }
    if (state.target.videoTarget.kind !== 'app-window' || isDesktopDisplayTarget(state.target)) {
      return undefined;
    }
    if (
      daemonStaticStageActiveRef?.current
      || canvasLayout != null
      || (state.target.compositeWindows?.length ?? 0) > 0
    ) {
      return undefined;
    }
    if (lastAutoResizedKeyRef.current === aspectResizeKey) {
      return undefined;
    }
    const t = window.setTimeout(() => {
      if (lastAutoResizedKeyRef.current === aspectResizeKey) return;
      const profile = resolveUnifiedStreamCanvasProfile({
        viewportWidthCss: baseSurfaceSize.width,
        viewportHeightCss: baseSurfaceSize.height,
        preset: fontScalePresetRef.current,
        displayBounds: state.target.capture?.displayBoundsTopLeftPx ?? null,
      });
      lastAutoResizedKeyRef.current = aspectResizeKey;
      resizeTargetWindow(activeSessionId, {
        streamId: state.streamId!,
        targetId: state.target.streamTargetId,
        event: {
          kind: 'window-resize',
          width: profile.logicalWindowWidth,
          height: profile.logicalWindowHeight,
        },
      });
    }, 220);
    return () => window.clearTimeout(t);
  }, [
    activeSessionId,
    aspectResizeKey,
    baseSurfaceSize,
    fontScalePreset,
    fontScalePresetRef,
    imeOpenForAspectResize,
    lastAutoResizedKeyRef,
    pipActive,
    resizePolicy,
    resizeTargetWindow,
    state,
  ]);

  useEffect(() => {
    if (lastReportedQuickBarSuppressionRef.current === quickBarSuppressed) {
      return;
    }
    lastReportedQuickBarSuppressionRef.current = quickBarSuppressed;
    onOpenStateChange?.(quickBarSuppressed);
  }, [lastReportedQuickBarSuppressionRef, onOpenStateChange, quickBarSuppressed]);

  useEffect(() => {
    if (lastReportedBodySuppressionRef.current === bodySubscriptionSuppressed) {
      return;
    }
    lastReportedBodySuppressionRef.current = bodySubscriptionSuppressed;
    onBodySubscriptionSuppressedChange?.(bodySubscriptionSuppressed);
  }, [bodySubscriptionSuppressed, lastReportedBodySuppressionRef, onBodySubscriptionSuppressedChange]);

  useEffect(() => {
    if (lastReportedInputContextKeyRef.current === inputContextKey) {
      return;
    }
    lastReportedInputContextKeyRef.current = inputContextKey;
    onInputContextChange?.(inputContext);
  }, [inputContext, inputContextKey, lastReportedInputContextKeyRef, onInputContextChange]);

  const unmountCallbacksRef = useRef({
    onOpenStateChange,
    onBodySubscriptionSuppressedChange,
    onInputContextChange,
  });
  unmountCallbacksRef.current = {
    onOpenStateChange,
    onBodySubscriptionSuppressedChange,
    onInputContextChange,
  };
  useEffect(() => () => {
    lastReportedQuickBarSuppressionRef.current = false;
    lastReportedBodySuppressionRef.current = false;
    lastReportedInputContextKeyRef.current = null;
    unmountCallbacksRef.current.onOpenStateChange?.(false);
    unmountCallbacksRef.current.onBodySubscriptionSuppressedChange?.(false);
    unmountCallbacksRef.current.onInputContextChange?.(null);
  }, [lastReportedBodySuppressionRef, lastReportedInputContextKeyRef, lastReportedQuickBarSuppressionRef]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const resetPageScroll = () => {
      if (
        window.scrollY > 0
        || window.scrollX > 0
        || document.documentElement.scrollTop > 0
        || document.documentElement.scrollLeft > 0
        || document.body.scrollTop > 0
        || document.body.scrollLeft > 0
      ) {
        window.scrollTo(0, 0);
        document.documentElement.scrollTop = 0;
        document.documentElement.scrollLeft = 0;
        document.body.scrollTop = 0;
        document.body.scrollLeft = 0;
      }
    };
    resetPageScroll();
    const t1 = window.setTimeout(resetPageScroll, 120);
    const t2 = window.setTimeout(resetPageScroll, 320);
    if (
      !imeOpenForAspectResize
      && fullscreenViewportRef.current.scale <= 1.01
      && (Math.abs(fullscreenViewportRef.current.panY) > 1 || Math.abs(fullscreenViewportRef.current.panX) > 1)
    ) {
      resetFullscreenViewport();
    }
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [bottomInsetPx, fullscreenViewportRef, imeOpenForAspectResize, resetFullscreenViewport]);

  const handleCanvasProjectionError = useCallback((message: string) => {
    const streamId = activeStreamIdRef.current;
    if (!streamId) return;
    activeStreamIdRef.current = null;
    activeCanvasStreamIdRef.current = null;
    activeFocusStreamIdRef.current = null;
    pendingFocusStreamIdRef.current = null;
    collectStreamStatsRef.current = null;
    lastAutoResizedKeyRef.current = null;
    resetQualityApplyState();
    setReceiverMediaStream(null);
    setOverviewMediaStream(null);
    setReceiverStartupTelemetry(null);
    setStreamCapability(null);
    setCanvasLayout(null);
    updateReceiverVideoVisibility(false);
    setState((current) => failRemoteWindowStream(current, streamId, new Error(message)));
    const targetSessionId = activeSessionId?.trim() || '';
    if (!targetSessionId || !stopStream) {
      return;
    }
    void Promise.resolve(stopStream(targetSessionId, streamId)).catch((error) => {
      const cleanupMessage = error instanceof Error ? error.message : String(error);
      setState((current) => failRemoteWindowStream(
        current,
        streamId,
        new Error(`${message}; stream cleanup failed: ${cleanupMessage}`),
      ));
    });
  }, [
    activeCanvasStreamIdRef,
    activeFocusStreamIdRef,
    activeSessionId,
    activeStreamIdRef,
    collectStreamStatsRef,
    lastAutoResizedKeyRef,
    pendingFocusStreamIdRef,
    resetQualityApplyState,
    setCanvasLayout,
    setOverviewMediaStream,
    setReceiverMediaStream,
    setReceiverStartupTelemetry,
    setState,
    setStreamCapability,
    stopStream,
    updateReceiverVideoVisibility,
  ]);

  useEffect(() => {
    triggerAutoMobileBrowserUa({
      activeSessionId,
      state,
      lastStreamIdRef: lastAutoBrowserUaStreamIdRef,
      setBrowserUserAgentRequest,
      setBrowserUserAgent,
      setBrowserUserAgentStatus,
      setBrowserUserAgentError,
    });
  }, [
    activeSessionId,
    lastAutoBrowserUaStreamIdRef,
    setBrowserUserAgent,
    setBrowserUserAgentError,
    setBrowserUserAgentRequest,
    setBrowserUserAgentStatus,
    state,
  ]);

  const handleBrowserUserAgentChange = useCallback((next: RemoteWindowBrowserUserAgent) => {
    if (!activeSessionId || state.phase !== 'targetLocked' || !isRemoteWindowChromeTarget(state.target)) {
      return;
    }
    if (!setBrowserUserAgentRequest) {
      setBrowserUserAgentStatus('rejected');
      setBrowserUserAgentError('当前连接不支持浏览器 UA 控制');
      return;
    }
    const target = state.target;
    setBrowserUserAgent(next);
    setBrowserUserAgentStatus('pending');
    setBrowserUserAgentError(null);
    void setBrowserUserAgentRequest(activeSessionId, target, next).then(() => {
      setBrowserUserAgentStatus('applied');
    }).catch((error: unknown) => {
      setBrowserUserAgentStatus('rejected');
      setBrowserUserAgentError(error instanceof Error ? error.message : String(error));
    });
  }, [
    activeSessionId,
    setBrowserUserAgent,
    setBrowserUserAgentError,
    setBrowserUserAgentRequest,
    setBrowserUserAgentStatus,
    state,
  ]);

  return { handleCanvasProjectionError, handleBrowserUserAgentChange };
}
