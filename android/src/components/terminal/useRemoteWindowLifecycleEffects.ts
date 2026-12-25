// @policy-table
import { createDeadlineLeaseTable } from '@zterm/shared';
import { useCallback, useEffect, useRef } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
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
  isRemoteWindowChromeTarget,
  triggerAutoMobileBrowserUa,
} from './remote-window-overlay-helpers';
import type { RemoteWindowFontScalePreset } from './remote-window-canvas-profile';
import { dispatchRemoteWindowAspectResize } from './remote-window-overlay-projection';

export interface UseRemoteWindowLifecycleEffectsParams<TInputContext = unknown> {
  activeSessionId?: string | null;
  appForegroundActive?: boolean;
  pipActive: boolean;
  state: RemoteWindowOverlayState;
  setState: Dispatch<SetStateAction<RemoteWindowOverlayState>>;
  currentLockedStreamId: string | null;
  streamInvalidation?: { streamId: string; message?: string } | null;
  stopStream?: (sessionId: string, streamId: string) => unknown;
  resizeTargetWindow?: (sessionId: string, payload: Omit<RemoteWindowInputEventPayload, 'requestId'>) => unknown;
  handleClose: (closeEmbedded?: boolean) => void;
  rearmBoundVideoPlayback: () => void;
  resetFullscreenViewport: () => void;
  resetQualityApplyState: () => void;
  clearSurfacePointerState: () => void;
  setReceiverMediaStream: Dispatch<SetStateAction<MediaStream | null>>;
  setOverviewMediaStream: Dispatch<SetStateAction<MediaStream | null>>;
  setReceiverStartupTelemetry: Dispatch<SetStateAction<RemoteWindowReceiverStartupTelemetry | null>>;
  setStreamCapability: Dispatch<SetStateAction<RemoteWindowStreamCapabilityTelemetry | null>>;
  canvasLayout?: RemoteWindowCanvasLayoutV1 | null;
  setCanvasLayout: Dispatch<SetStateAction<RemoteWindowCanvasLayoutV1 | null>>;
  daemonStaticStageActiveRef?: MutableRefObject<boolean>;
  fullscreenViewportRef: MutableRefObject<{ scale: number; panX: number; panY: number }>;
  activeStreamIdRef: MutableRefObject<string | null>;
  activeCanvasStreamIdRef: MutableRefObject<string | null>;
  activeFocusStreamIdRef: MutableRefObject<string | null>;
  pendingFocusStreamIdRef: MutableRefObject<string | null>;
  collectStreamStatsRef: MutableRefObject<(() => Promise<unknown>) | null>;
  readMediaActivityRef?: MutableRefObject<(() => Promise<unknown>) | null>;
  activeHandoffRef: MutableRefObject<{ previousStreamId: string } | null>;
  handoffPreviousInvalidatedRef: MutableRefObject<string | null>;
  suppressBackgroundCloseUntilRef: MutableRefObject<number>;
  lastAutoResizedKeyRef: MutableRefObject<string | null>;
  ephemeralRecoverySmoothRef: MutableRefObject<boolean>;
  fontScalePreset: RemoteWindowFontScalePreset;
  fontScalePresetRef: MutableRefObject<RemoteWindowFontScalePreset>;
  baseSurfaceSize: { width: number; height: number } | null;
  imeOpenForAspectResize: boolean;
  bottomOcclusionActive?: boolean;
  bottomInsetPx: number;
  resizePolicy: 'resize-remote' | 'resize-remote-ppi' | 'preserve-remote';
  fullscreenDisplayMode: 'fit' | 'fill';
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
  liveStreamSessionContext?: { sessionId: string; streamId: string; targetId: string; pasteShortcut: 'cmd+v' | 'ctrl+v' } | null;
  liveStreamSessionContextKey?: string;
  onStreamSessionContextChange?: (context: { sessionId: string; streamId: string; targetId: string; pasteShortcut: 'cmd+v' | 'ctrl+v' } | null) => void;
  updateReceiverVideoVisibility: (visible: boolean) => void;
  lastAutoBrowserUaStreamIdRef: MutableRefObject<string | null>;
  setBrowserUserAgentRequest?: (sessionId: string, target: RemoteWindowStreamTargetManifest, ua: RemoteWindowBrowserUserAgent) => Promise<unknown>;
  setBrowserUserAgent: Dispatch<SetStateAction<RemoteWindowBrowserUserAgent>>;
  setBrowserUserAgentStatus: Dispatch<SetStateAction<'idle' | 'pending' | 'applied' | 'rejected'>>;
  setBrowserUserAgentError: Dispatch<SetStateAction<string | null>>;
  captureFrozenFrameNow?: () => boolean;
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
    currentLockedStreamId,
    streamInvalidation,
    stopStream,
    resizeTargetWindow,
    handleClose,
    rearmBoundVideoPlayback,
    resetFullscreenViewport,
    resetQualityApplyState,
    clearSurfacePointerState,
    setReceiverMediaStream,
    setOverviewMediaStream,
    setReceiverStartupTelemetry,
    setStreamCapability,
    canvasLayout,
    setCanvasLayout,
    fullscreenViewportRef,
    activeStreamIdRef,
    activeCanvasStreamIdRef,
    activeFocusStreamIdRef,
    pendingFocusStreamIdRef,
    collectStreamStatsRef,
    readMediaActivityRef,
    activeHandoffRef,
    handoffPreviousInvalidatedRef,
    suppressBackgroundCloseUntilRef,
    lastAutoResizedKeyRef,
    ephemeralRecoverySmoothRef,
    fontScalePreset,
    fontScalePresetRef,
    baseSurfaceSize,
    imeOpenForAspectResize,
    bottomOcclusionActive = false,
    bottomInsetPx,
    resizePolicy,
    fullscreenDisplayMode,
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
    liveStreamSessionContext = null,
    liveStreamSessionContextKey = '',
    onStreamSessionContextChange,
    updateReceiverVideoVisibility,
    lastAutoBrowserUaStreamIdRef,
    setBrowserUserAgentRequest,
    setBrowserUserAgent,
    setBrowserUserAgentStatus,
    setBrowserUserAgentError,
    captureFrozenFrameNow,
  } = params;

  const wasBackgroundedForSuppressRef = useRef(false);
  const settledBackgroundStreamIdsRef = useRef<Set<string>>(new Set());
  const backgroundLeaseTableRef = useRef<ReturnType<typeof createDeadlineLeaseTable<'suppress-grace'>> | null>(null);
  ((!backgroundLeaseTableRef.current) ? (() => {
    backgroundLeaseTableRef.current = createDeadlineLeaseTable([
      { key: 'suppress-grace', durationMs: 3_000, mode: 'sliding' },
    ]);
  })() : undefined);
  useEffect(() => () => backgroundLeaseTableRef.current?.cancelAll(), []);

  const settleStreamLocalTeardown = useCallback((targetStreamId: string, failureError?: Error) => {
    const frozenCaptured = captureFrozenFrameNow?.() ?? false;
    settledBackgroundStreamIdsRef.current.add(targetStreamId);
    ((activeStreamIdRef.current === targetStreamId) ? (() => { activeStreamIdRef.current = null; })() : undefined);
    ((activeCanvasStreamIdRef.current === targetStreamId) ? (() => { activeCanvasStreamIdRef.current = null; })() : undefined);
    ((activeFocusStreamIdRef.current === targetStreamId) ? (() => { activeFocusStreamIdRef.current = null; })() : undefined);
    ((pendingFocusStreamIdRef.current === targetStreamId) ? (() => { pendingFocusStreamIdRef.current = null; })() : undefined);
    collectStreamStatsRef.current = null;
    ((readMediaActivityRef) ? (() => { readMediaActivityRef.current = null; })() : undefined);
    lastAutoResizedKeyRef.current = null;
    ephemeralRecoverySmoothRef.current = false;
    resetQualityApplyState();
    clearSurfacePointerState();
    ((frozenCaptured) ? (() => { setReceiverMediaStream(null); })() : undefined);
    setOverviewMediaStream(null);
    setReceiverStartupTelemetry(null);
    setStreamCapability(null);
    setCanvasLayout(null);
    ((failureError) ? (() => {
      setState((current) => failRemoteWindowStream(current, targetStreamId, failureError));
    })() : undefined);
  }, [
    activeCanvasStreamIdRef,
    activeFocusStreamIdRef,
    activeStreamIdRef,
    clearSurfacePointerState,
    collectStreamStatsRef,
    readMediaActivityRef,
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
return (settledBackgroundStreamIdsRef.current.has(targetStreamId)) ? (() => { return; })() : (() => {
settledBackgroundStreamIdsRef.current.add(targetStreamId);
((sid && stopStream) ? (() => { void Promise.resolve(stopStream(sid, targetStreamId)).catch(() => undefined); })() : undefined);
settleStreamLocalTeardown(targetStreamId, failureError);
})();
}, [settleStreamLocalTeardown, stopStream]);

  useEffect(() => {
const leases = backgroundLeaseTableRef.current!;
return (appForegroundActive !== false) ? (() => {
      ((wasBackgroundedForSuppressRef.current && suppressBackgroundCloseUntilRef.current > 0) ? (() => {
        wasBackgroundedForSuppressRef.current = false;
        leases.arm('suppress-grace', 'foreground-return', () => {
          suppressBackgroundCloseUntilRef.current = 0;
        });
      })() : undefined);
      return undefined;
    })() : (() => {
wasBackgroundedForSuppressRef.current = true;
return (Date.now() < suppressBackgroundCloseUntilRef.current) ? (() => { return undefined; })() : (state.phase === 'targetLocked') ? (() => { return; })() : (state.phase === 'closed') ? (() => { return undefined; })() : (() => {
lastReportedBodySuppressionRef.current = false;
onBodySubscriptionSuppressedChange?.(false);
handleClose();
return undefined;
})();
})();
}, [
    appForegroundActive,
    handleClose,
    lastReportedBodySuppressionRef,
    onBodySubscriptionSuppressedChange,
    state,
    suppressBackgroundCloseUntilRef,
  ]);

  useEffect(() => {
return (!streamInvalidation || state.phase !== 'targetLocked' || !currentLockedStreamId || currentLockedStreamId !== streamInvalidation.streamId) ? (() => { return; })() : (() => {
const activeHandoff = activeHandoffRef.current;
return ((activeHandoff && activeHandoff.previousStreamId === streamInvalidation.streamId)
      || (state.streamHandoff && state.streamHandoff.previousStreamId === streamInvalidation.streamId)) ? (() => {
      // Server closes the outgoing stream on the same slot_key when starting the
      // replacement stream; never treat that expected close as a failure while
      // the target-switch handoff is still in flight.
      handoffPreviousInvalidatedRef.current = streamInvalidation.streamId;
      return;
    })() : (() => {
settleStreamOnce(
      activeSessionId,
      streamInvalidation.streamId,
      new Error(streamInvalidation.message || 'remote window stream is no longer active'),
    );
})();
})();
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

  // The service owns both pending and established connections. Only rebind the view.
  const visible = appForegroundActive !== false || pipActive;
  const wasVisible = useRef(visible);
  useEffect(() => {
    const returning = visible && !wasVisible.current;
    wasVisible.current = visible;
    ((returning && state.phase === 'targetLocked') ? (() => { rearmBoundVideoPlayback(); })() : undefined);
  }, [visible, state.phase, rearmBoundVideoPlayback]);

  const streamDisconnectedForResize = state.phase !== 'targetLocked' || !state.streamStarted || state.streamStatus === 'error' || state.streamStatus === 'idle';
  useEffect(() => {
    ((state.phase !== 'targetLocked' || !state.streamId) ? (() => { lastAutoResizedKeyRef.current = null; })() : undefined);
  }, [lastAutoResizedKeyRef, state.phase, state.phase === 'targetLocked' ? state.streamId : null]);

  const aspectResizeKey = state.phase === 'targetLocked' && state.streamStarted && state.mode === 'fullscreen' && !streamDisconnectedForResize
    ? `${state.streamId}:${state.mode}:${state.target.streamTargetId}:font-${fontScalePreset}`
    : '';

  const previousSurfaceRef = useRef<{ key: string; width: number; height: number } | null>(null);
  useEffect(() => {
return (pipActive || !aspectResizeKey || !baseSurfaceSize || imeOpenForAspectResize || bottomOcclusionActive || resizePolicy === 'preserve-remote') ? (() => {
      return undefined;
    })() : (state.phase !== 'targetLocked' || !state.streamId || !activeSessionId || !resizeTargetWindow) ? (() => {
      return undefined;
    })() : (canvasLayout && (canvasLayout.windows.length !== 1
      || canvasLayout.focusTargetId !== state.target.streamTargetId
      || (canvasLayout.windows[0].windowId !== state.target.streamTargetId
        && canvasLayout.windows[0].windowId !== state.target.videoTarget.windowId))) ? (() => {
      return undefined;
    })() : (() => {
const previous = previousSurfaceRef.current;
const surface = { key: aspectResizeKey, ...baseSurfaceSize };
return (fullscreenDisplayMode === 'fit' && (previous?.key !== aspectResizeKey
      || (previous.width === surface.width && previous.height === surface.height))) ? (() => {
      previousSurfaceRef.current = surface;
      return undefined;
    })() : (() => {
const t = window.setTimeout(() => {
      previousSurfaceRef.current = surface;
      dispatchRemoteWindowAspectResize({
        state, activeSessionId, surfaceSize: baseSurfaceSize, force: true,
        resizePolicy, lastKeyRef: lastAutoResizedKeyRef, resizeTargetWindow,
      });
    }, 220);
return () => window.clearTimeout(t);
})();
})();
}, [
    activeSessionId,
    aspectResizeKey,
    baseSurfaceSize,
    canvasLayout,
    fontScalePreset,
    fontScalePresetRef,
    imeOpenForAspectResize,
    bottomOcclusionActive,
    lastAutoResizedKeyRef,
    pipActive,
    resizePolicy,
    fullscreenDisplayMode,
    resizeTargetWindow,
    state,
  ]);

  useEffect(() => {
return (!onOpenStateChange) ? (() => {
      lastReportedQuickBarSuppressionRef.current = null;
      return;
    })() : (lastReportedQuickBarSuppressionRef.current === quickBarSuppressed) ? (() => {
      return;
    })() : (() => {
lastReportedQuickBarSuppressionRef.current = quickBarSuppressed;
onOpenStateChange?.(quickBarSuppressed);
})();
}, [lastReportedQuickBarSuppressionRef, onOpenStateChange, quickBarSuppressed]);

  useEffect(() => {
return (!onBodySubscriptionSuppressedChange) ? (() => {
      lastReportedBodySuppressionRef.current = null;
      return;
    })() : (lastReportedBodySuppressionRef.current === bodySubscriptionSuppressed) ? (() => {
      return;
    })() : (() => {
lastReportedBodySuppressionRef.current = bodySubscriptionSuppressed;
onBodySubscriptionSuppressedChange?.(bodySubscriptionSuppressed);
})();
}, [bodySubscriptionSuppressed, lastReportedBodySuppressionRef, onBodySubscriptionSuppressedChange]);

  useEffect(() => {
return (!onInputContextChange) ? (() => {
      lastReportedInputContextKeyRef.current = null;
      return;
    })() : (lastReportedInputContextKeyRef.current === inputContextKey) ? (() => {
      return;
    })() : (() => {
lastReportedInputContextKeyRef.current = inputContextKey;
onInputContextChange?.(inputContext);
})();
}, [inputContext, inputContextKey, lastReportedInputContextKeyRef, onInputContextChange]);

  useEffect(() => {
    return (!onStreamSessionContextChange)
      ? undefined
      : (() => {
          onStreamSessionContextChange(liveStreamSessionContext);
        })();
  }, [liveStreamSessionContextKey, onStreamSessionContextChange]);

  const unmountCallbacksRef = useRef({
    onOpenStateChange,
    onBodySubscriptionSuppressedChange,
    onInputContextChange,
    onStreamSessionContextChange,
  });
  unmountCallbacksRef.current = {
    onOpenStateChange,
    onBodySubscriptionSuppressedChange,
    onInputContextChange,
    onStreamSessionContextChange,
  };
  useEffect(() => () => {
    lastReportedQuickBarSuppressionRef.current = false;
    lastReportedBodySuppressionRef.current = false;
    lastReportedInputContextKeyRef.current = null;
    unmountCallbacksRef.current.onOpenStateChange?.(false);
    unmountCallbacksRef.current.onBodySubscriptionSuppressedChange?.(false);
    unmountCallbacksRef.current.onInputContextChange?.(null);
    unmountCallbacksRef.current.onStreamSessionContextChange?.(null);
  }, [lastReportedBodySuppressionRef, lastReportedInputContextKeyRef, lastReportedQuickBarSuppressionRef]);

  useEffect(() => {
return (typeof window === 'undefined') ? (() => { return undefined; })() : (() => {
const resetPageScroll = () => {
      ((window.scrollY > 0
        || window.scrollX > 0
        || document.documentElement.scrollTop > 0
        || document.documentElement.scrollLeft > 0
        || document.body.scrollTop > 0
        || document.body.scrollLeft > 0) ? (() => {
        window.scrollTo(0, 0);
        document.documentElement.scrollTop = 0;
        document.documentElement.scrollLeft = 0;
        document.body.scrollTop = 0;
        document.body.scrollLeft = 0;
      })() : undefined);
    };
resetPageScroll();
const t1 = window.setTimeout(resetPageScroll, 120);
const t2 = window.setTimeout(resetPageScroll, 320);
((!imeOpenForAspectResize
      && !bottomOcclusionActive
      && fullscreenViewportRef.current.scale <= 1.01
      && (Math.abs(fullscreenViewportRef.current.panY) > 1 || Math.abs(fullscreenViewportRef.current.panX) > 1)) ? (() => {
      resetFullscreenViewport();
    })() : undefined);
return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
})();
}, [bottomInsetPx, bottomOcclusionActive, fullscreenViewportRef, imeOpenForAspectResize, resetFullscreenViewport]);

  const handleCanvasProjectionError = useCallback((message: string) => {
const streamId = activeStreamIdRef.current;
return (!streamId) ? (() => { return; })() : (() => {
activeStreamIdRef.current = null;
activeCanvasStreamIdRef.current = null;
activeFocusStreamIdRef.current = null;
pendingFocusStreamIdRef.current = null;
collectStreamStatsRef.current = null;
((readMediaActivityRef) ? (() => { readMediaActivityRef.current = null; })() : undefined);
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
return (!targetSessionId || !stopStream) ? (() => {
      return;
    })() : (() => {
void Promise.resolve(stopStream(targetSessionId, streamId)).catch((error) => {
      const cleanupMessage = error instanceof Error ? error.message : String(error);
      setState((current) => failRemoteWindowStream(
        current,
        streamId,
        new Error(`${message}; stream cleanup failed: ${cleanupMessage}`),
      ));
    });
})();
})();
}, [
    activeCanvasStreamIdRef,
    activeFocusStreamIdRef,
    activeSessionId,
    activeStreamIdRef,
    collectStreamStatsRef,
    readMediaActivityRef,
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
return (!activeSessionId || state.phase !== 'targetLocked' || !isRemoteWindowChromeTarget(state.target)) ? (() => {
      return;
    })() : (!setBrowserUserAgentRequest) ? (() => {
      setBrowserUserAgentStatus('rejected');
      setBrowserUserAgentError('当前连接不支持浏览器 UA 控制');
      return;
    })() : (() => {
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
})();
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
