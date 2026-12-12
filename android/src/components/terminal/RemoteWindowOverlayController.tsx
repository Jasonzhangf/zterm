import {
  memo, useCallback, useEffect, useMemo, useRef, useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useRemoteWindowFloatingGeometry } from './useRemoteWindowFloatingGeometry';
import { useRemoteWindowCloseFlow } from './useRemoteWindowCloseFlow';
import { useRemoteWindowPipSync } from './useRemoteWindowPipSync';
import { useRemoteWindowControlMessages } from './useRemoteWindowControlMessages';
import { useRemoteWindowStreamStarter, type RemoteWindowStreamStartResult } from './useRemoteWindowStreamStarter';
import { useRemoteWindowLifecycleEffects } from './useRemoteWindowLifecycleEffects';
import {
  RemoteWindowConnectingOverlay,
  RemoteWindowFloatingEntryButtons,
} from './RemoteWindowFloatingEntryButtons';
import { RemoteWindowLockedVideoStage } from './RemoteWindowLockedVideoStage';
import type {
  RemoteWindowCanvasLayoutV1, RemoteWindowStreamCapabilityTelemetry, RemoteWindowInputEventPayload,
  RemoteWindowStreamQualityRequestPayload, RemoteWindowStreamQualityResultPayload,
  RemoteWindowCloseResultPayload, RemoteWindowStreamPurpose,
  RemoteWindowStreamTargetManifest, RemoteWindowStreamTargetsResponsePayload, RemoteWindowBrowserUserAgent,
  RemoteWindowVideoProfile,
} from '../../lib/types';
import type { RemoteWindowControlMessage } from '../../lib/remote-window-message-runtime';
import { ZtermDialog } from './ZtermDialog';
import { RemoteWindowEncoderEvictDialog } from './RemoteWindowEncoderEvictDialog';
import type { DecodedFrameCommit, RemoteWindowPlaybackBinding, RemoteWindowReceiverStartupTelemetry } from '../../lib/remote-window-receiver-runtime';
import {
  resetRemoteWindowDualStreamSwitch, type RemoteWindowDualStreamState,
} from '../../lib/remote-window-dual-stream-runtime';
import {
  applyRemoteWindowFirstDecodedFrame,
  applyRemoteWindowTargetCatalog,
  beginRemoteWindowTargetEnumeration,
  closeRemoteWindowOverlay,
  enterRemoteWindowFullscreen,
  initialRemoteWindowOverlayState,
  selectRemoteWindowTarget,
  shrinkRemoteWindowOverlay,
  type RemoteWindowStreamHandoffState,
  type RemoteWindowOverlayState,
} from '../../lib/remote-window-overlay-runtime';
import {
  formatRemoteWindowCaptureSummary,
  mapRemoteWindowBitrateTierToQualityPreset,
  readRemoteWindowResolutionScale, writeRemoteWindowResolutionScale, readRemoteWindowBitrateTier,
  writeRemoteWindowBitrateTier, readRemoteWindowVideoCodec, writeRemoteWindowVideoCodec,
  type RemoteWindowResolutionScale, type RemoteWindowBitrateTier, type RemoteWindowVideoStatsSample, type RemoteWindowVideoCodecPreference,
} from '../../lib/remote-window-video-quality';
import type { RemoteWindowQualityPreset } from '@zterm/shared';
import {
  dispatchRemoteWindowTouchInputActionsRuntime,
  type RemoteWindowTouchInputDebugEvent,
} from '../../lib/remote-window-touch-action-runtime';
import {
  REMOTE_WINDOW_DUAL_STREAM_SWITCH_TIMEOUT_MS,
  REMOTE_WINDOW_FLOATING_BOTTOM_BASE_PX,
  type RemoteWindowInputMode,
} from './remote-window-overlay-constants';
import {
  readRemoteWindowInputMode,
  readRemoteWindowTouchScrollFraction,
  readRemoteWindowTouchScrollInverted,
  writeRemoteWindowInputMode,
  readRemoteWindowNetworkHudOpen, writeRemoteWindowNetworkHudOpen,
  type RemoteWindowTouchScrollFraction,
} from './remote-window-overlay-storage';
import { RemoteWindowDesktopCandidatePill, useRemoteWindowDesktopCandidate } from './RemoteWindowDesktopCandidateLayer';
import { RemoteWindowFrozenFrameBuffer } from '../../lib/remote-window-frozen-frame-buffer';
import {
  SurfaceSize, SurfacePointerPosition, SurfacePointerGesture,
  initialFullscreenDisplayMode,
  resolveAspectRect,
  resolveZoomedContentRect, resolveFloatingOverlaySizing,
  resolveRemoteWindowDisplaySourceSize, formatRemoteWindowAppName, formatTargetKind,
  isDesktopDisplayTarget, isRemoteWindowInputSupported,
  getRemoteWindowAppGroupId,
  buildRemoteWindowAppTargetGroups,
  isRemoteWindowChromeTarget,
  resolveRemoteWindowCloseDialogProjection,
  formatRemoteWindowStageLabel,
  formatRemoteWindowRouteLatency, formatRemoteWindowSenderDegradedSuffix,
  type RemoteWindowRouteLatencyFacts, type RemoteWindowOrientationPolicy, type RemoteWindowPasteShortcut,
  readRemoteWindowPasteShortcut, writeRemoteWindowPasteShortcut, dispatchRemoteWindowAspectResize,
  resolveRemoteWindowGeometrySnapshot,
  resolveRemoteWindowFocusedVideoStyle,
  resolveRemoteWindowRenderProjection,
} from './remote-window-overlay-helpers';
import { styles } from './remote-window-overlay-styles';
import { RemoteWindowDeveloperDiagnostics } from './RemoteWindowDeveloperDiagnostics';
import {
  readRemoteWindowFontScalePreset,
  writeRemoteWindowFontScalePreset,
  type RemoteWindowFontScalePreset,
} from './remote-window-canvas-profile';
import { RemoteWindowLockedToolbar } from './RemoteWindowLockedToolbar';
import { RemoteWindowTargetPicker } from './RemoteWindowTargetPicker';
import { RemoteWindowAppSwitch } from './RemoteWindowAppSwitch';
import { RemoteWindowBottomDocks } from './RemoteWindowBottomDocks';
import { RemoteWindowMorePanel } from './RemoteWindowMorePanel'; import { RemoteWindowNetworkHud } from './RemoteWindowNetworkHud';
import type { VirtualMousePosition, VirtualMouseTouchGesture } from './remote-window-virtual-mouse';
import { useRemoteWindowQuality } from './useRemoteWindowQuality'; import { useRemoteWindowForegroundReentry } from './useRemoteWindowForegroundReentry';
import { useRemoteWindowDisplayQualityControls } from './useRemoteWindowDisplayQualityControls';
import { useRemoteWindowPlayback, type RemoteWindowVideoDebugSnapshot } from './useRemoteWindowPlayback';
import { useRemoteWindowCompositeCanvas } from './useRemoteWindowCompositeCanvas';
import { RemoteWindowVideoContent } from './RemoteWindowVideoContent';
import { useRemoteWindowCatalog } from './useRemoteWindowCatalog';
import { useRemoteWindowLockedPortal } from './useRemoteWindowLockedPortal';
import { useRemoteWindowViewport } from './useRemoteWindowViewport';
import { useRemoteWindowAutoReconnect } from './useRemoteWindowAutoReconnect';
import { useRemoteWindowFocusSwitch } from './useRemoteWindowFocusSwitch';
import { useRemoteWindowSelectionAdmission } from './useRemoteWindowSelectionAdmission';
import { useRemoteWindowSurfaceInput } from './useRemoteWindowSurfaceInput';
import { useRemoteWindowAutoRestore, useRemoteWindowBackNavigation, writeLastActiveRemoteStream } from './useRemoteWindowBackNavigation';
export type { RemoteWindowViewportDebugSnapshot } from './useRemoteWindowViewport';
export type {
  RemoteWindowLiveDiagnostics,
  RemoteWindowVideoDebugSnapshot,
} from './useRemoteWindowPlayback';
import { useRemoteWindowScreenshot } from './useRemoteWindowScreenshot';
import type { RemoteWindowScreenshotSaveResult } from './useRemoteWindowScreenshot';

function formatRemoteWindowQualityProfile(profile: {
  maxBitrateBps: number;
  maxFrameRateFps: number;
} | null) {
  return profile
    ? `${profile.maxBitrateBps / 1_000_000} Mbps / ${profile.maxFrameRateFps} FPS`
    : '尚未确认';
}

export interface RemoteWindowOverlayProps {
  browserOnly?: boolean; browserEntryEnabled?: boolean;
  activeSessionId?: string | null;
  sessionTransportReady?: boolean;
  appForegroundActive?: boolean;
  /**
   * A-2 route and latency facts. The producer is the session transport owner;
   * this component only renders them. Null or absent means unknown, and the
   * status line then keeps its stage wording instead of inventing numbers.
   */
  routeLatencyFacts?: RemoteWindowRouteLatencyFacts | null;
  streamInvalidation?: {
    streamId: string;
    message: string;
    nonce: number;
  } | null;
  requestTargets?: (
    sessionId: string,
  ) => Promise<RemoteWindowStreamTargetsResponsePayload>;
  startStream?: (
    sessionId: string,
    target: RemoteWindowStreamTargetManifest,
    streamId: string,
    options: {
      videoProfile: RemoteWindowVideoProfile;
      purpose?: RemoteWindowStreamPurpose;
      takeover?: boolean;
      iceTransportPolicy?: 'all' | 'relay';
    },
  ) => Promise<RemoteWindowStreamStartResult>;
  updateStreamQuality?: (
    sessionId: string,
    payload: Omit<RemoteWindowStreamQualityRequestPayload, 'requestId'>,
  ) => Promise<RemoteWindowStreamQualityResultPayload>;
  setBrowserUserAgentRequest?: (
    sessionId: string,
    target: RemoteWindowStreamTargetManifest,
    userAgent: RemoteWindowBrowserUserAgent,
  ) => Promise<unknown>;
  updateFocus?: (
    sessionId: string,
    streamId: string,
    target: RemoteWindowStreamTargetManifest,
    revision?: number,
  ) => void;
  stopStream?: (sessionId: string, streamId: string) => unknown;
  closeRemoteWindowStream?: (sessionId: string, streamId: string, targetId: string) => Promise<RemoteWindowCloseResultPayload> | unknown;
  requestScreenshot?: (
    sessionId: string,
    target: RemoteWindowStreamTargetManifest,
    options?: { persist?: boolean },
  ) => Promise<RemoteWindowScreenshotSaveResult>;
  sendInput?: (
    sessionId: string,
    payload: Omit<RemoteWindowInputEventPayload, 'requestId'>,
  ) => void;
  resizeTargetWindow?: (sessionId: string, payload: Omit<RemoteWindowInputEventPayload, 'requestId'>) => string; sendStageControl?: (sessionId: string, type: 'remote-window-stage-relayout-request' | 'remote-window-stage-font-scale-request', payload: Record<string, unknown>) => void;
  onInputDebug?: (event: RemoteWindowTouchInputDebugEvent) => void;
  bottomInsetPx?: number; bottomChromeInsetPx?: number; embedded?: boolean; embeddedFullscreen?: boolean; onExitEmbeddedFullscreen?: () => void; onCloseEmbedded?: () => void;
  onOpenResourceDrawer?: (tab: 'web' | 'stream') => void;
  onOpenStateChange?: (open: boolean) => void;
  onExplicitClose?: () => void;
  onBodySubscriptionSuppressedChange?: (suppressed: boolean) => void;
  onInputContextChange?: (context: RemoteWindowInputContext | null) => void;
  onRequestKeyboard?: () => void;
  onVideoDebug?: (snapshot: RemoteWindowVideoDebugSnapshot) => void;
  onRemoteWindowMessage?: (handler: (msg: RemoteWindowControlMessage) => void) => () => void;
  onImagePaste?: (sessionId: string, file: File, options?: { pasteTarget?: { kind: 'remote-window'; streamId: string; targetId: string; pasteShortcut?: 'cmd+v' | 'ctrl+v' }; clipboardOnly?: boolean }) => Promise<void> | void;
  onFileAttach?: (sessionId: string, file: File, options?: { pasteTarget?: { kind: 'remote-window'; streamId: string; targetId: string } | { kind: 'downloads-reveal' } }) => Promise<void> | void;
  virtualMicActive?: boolean;
  virtualMicPending?: boolean;
  onToggleVirtualMic?: () => void;
  pendingStreamLaunchIntent?: { nonce: number; sessionId: string; target: RemoteWindowStreamTargetManifest } | null; onStreamLaunchIntentConsumed?: (nonce: number) => void; renderStreamQuickBar?: (props: { activeSessionId?: string | null; keyboardVisible: boolean; keyboardInsetPx: number; onToggleKeyboard: () => void; pcKeyboardOpen?: boolean; onTogglePcKeyboard?: () => void; onImagePaste: (sessionId: string, file: File, options?: { clipboardOnly?: boolean }) => Promise<void> | void; onFileAttach: (sessionId: string, file: File, options?: { pasteTarget?: { kind: 'downloads-reveal' } }) => Promise<void> | void }) => ReactNode;
}
export interface RemoteWindowInputContext {
  sessionId: string;
  streamId: string;
  targetId: string;
  targetKind: RemoteWindowStreamTargetManifest['videoTarget']['kind'];
  inputTargetKind: RemoteWindowStreamTargetManifest['inputTarget']['kind'];
  focusPolicy: RemoteWindowStreamTargetManifest['focusPolicy'];
  inputRoute: RemoteWindowStreamTargetManifest['inputRoute'];
  pasteShortcut?: RemoteWindowPasteShortcut;
}
export const RemoteWindowOverlayController = memo(function RemoteWindowOverlayController({
  activeSessionId,
  sessionTransportReady = true,
  appForegroundActive = true,
  streamInvalidation = null,
  routeLatencyFacts = null,
  requestTargets,
  startStream,
  updateStreamQuality,
  setBrowserUserAgentRequest,
  updateFocus,
  stopStream,
  closeRemoteWindowStream,
  requestScreenshot,
  sendInput,
  resizeTargetWindow,
  sendStageControl,
  onInputDebug,
  bottomInsetPx = 0, bottomChromeInsetPx = 0, embedded = false, embeddedFullscreen = false, onExitEmbeddedFullscreen, onCloseEmbedded,
  onOpenResourceDrawer,
  onOpenStateChange,
  onExplicitClose,
  onBodySubscriptionSuppressedChange,
  onInputContextChange,
  onRequestKeyboard,
  onVideoDebug,
  onRemoteWindowMessage,
  onImagePaste,
  onFileAttach,
  virtualMicActive = false,
  virtualMicPending = false,
  onToggleVirtualMic,
  renderStreamQuickBar, pendingStreamLaunchIntent = null, onStreamLaunchIntentConsumed,
  browserEntryEnabled = true, browserOnly = false,
}: RemoteWindowOverlayProps) {
  const [state, setState] = useState<RemoteWindowOverlayState>(() => {
    if (pendingStreamLaunchIntent && pendingStreamLaunchIntent.sessionId === activeSessionId) {
      const started = beginRemoteWindowTargetEnumeration(initialRemoteWindowOverlayState);
      const picker = applyRemoteWindowTargetCatalog(started.state, started.requestEpoch, {
        requestId: `direct-launch-${pendingStreamLaunchIntent.nonce}`,
        targets: [pendingStreamLaunchIntent.target],
      });
      const locked = selectRemoteWindowTarget(picker, pendingStreamLaunchIntent.target.streamTargetId);
      return enterRemoteWindowFullscreen(locked);
    }
    return initialRemoteWindowOverlayState;
  });
  const suppressBackgroundCloseUntilRef = useRef(0);
  const [pasteShortcut, setPasteShortcut] = useState<RemoteWindowPasteShortcut>(() => readRemoteWindowPasteShortcut());
  const [resolutionScale, setResolutionScale] = useState<RemoteWindowResolutionScale>(() => readRemoteWindowResolutionScale());
  const [bitrateTier, setBitrateTier] = useState<RemoteWindowBitrateTier>(() => readRemoteWindowBitrateTier());
  const [fontScalePreset, setFontScalePreset] = useState<RemoteWindowFontScalePreset>(() => readRemoteWindowFontScalePreset());
  const fontScalePresetRef = useRef<RemoteWindowFontScalePreset>(fontScalePreset);
  const [videoCodec, setVideoCodec] = useState<RemoteWindowVideoCodecPreference>(() => readRemoteWindowVideoCodec());
  const [networkHudOpen, setNetworkHudOpen] = useState<boolean>(() => readRemoteWindowNetworkHudOpen());
  const [remoteTextInputFocusNonce, setRemoteTextInputFocusNonce] = useState(0);
  const [remoteTextInputBlurNonce, setRemoteTextInputBlurNonce] = useState(0);
  const { pipActive, syncPipEligibility } = useRemoteWindowPipSync();
  const { displayOrientation, resizePolicy, setResizePolicy, audioEnabled, setAudioEnabled, qualitySettings, maxBitrateCapBps, setDisplayOrientation, commitQualitySettings } = useRemoteWindowDisplayQualityControls({ target: state.phase === 'targetLocked' ? state.target : null });
  const [virtualMousePos, setVirtualMousePos] = useState<VirtualMousePosition>({ normX: 0.5, normY: 0.5 });
  const virtualMousePosRef = useRef<VirtualMousePosition>(virtualMousePos);
  const virtualMouseGestureRef = useRef<VirtualMouseTouchGesture | null>(null);
  const [touchScrollFraction] = useState<RemoteWindowTouchScrollFraction>(() => readRemoteWindowTouchScrollFraction());
  const [touchScrollInverted] = useState(() => readRemoteWindowTouchScrollInverted());
  const [inputMode, setInputMode] = useState<RemoteWindowInputMode>(() => readRemoteWindowInputMode());
  const inputModeRef = useRef(inputMode);
  const [focusedWindowId, setFocusedWindowId] = useState<string | null>(null);
  const [canvasLayout, setCanvasLayout] = useState<RemoteWindowCanvasLayoutV1 | null>(null);
  const daemonStaticStageActiveRef = useRef<boolean>(false);
  const [dualStreamSwitch, setDualStreamSwitch] = useState<RemoteWindowDualStreamState>({
    phase: 'focus-committed',
    revision: 0,
    activeTargetId: null,
    pendingTargetId: null,
    focusStreamId: null,
    overviewCropTargetId: null,
    error: null,
  });
  const compositeOverviewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const focusDisplayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const compositeThumbCanvasRefs = useRef<Map<string, HTMLCanvasElement | null>>(new Map());
  const clearCompositeThumbCanvases = useCallback(() => {
    compositeThumbCanvasRefs.current.clear();
  }, []);
  // 未收到当前 revision 的 focus-result 时显式结束 crop 状态，避免无限期隐藏主视频。
  useEffect(() => {
    if (dualStreamSwitch.phase !== 'overview-crop-visible') {
      return;
    }
    const timer = window.setTimeout(() => {
      setDualStreamSwitch((current) => {
        if (current.phase !== 'overview-crop-visible') {
          return current;
        }
        return resetRemoteWindowDualStreamSwitch(current);
      });
    }, REMOTE_WINDOW_DUAL_STREAM_SWITCH_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [dualStreamSwitch.phase]);
  // Daemon layout is the only canvas truth. This projection only renames
  // published rectangle fields for the existing canvas drawing surface.
  const compositeLayout = state.phase === 'targetLocked' && canvasLayout
    ? {
        windows: canvasLayout.windows.map((window) => ({
          windowId: window.windowId,
          offsetX: window.canvasRectPx.x,
          offsetY: window.canvasRectPx.y,
          width: window.canvasRectPx.width,
          height: window.canvasRectPx.height,
        })),
        canvasWidth: canvasLayout.canvasSize.width,
        canvasHeight: canvasLayout.canvasSize.height,
      }
    : null;
  const effectiveFocusedId = focusedWindowId ?? (state.phase === 'targetLocked' ? state.target.streamTargetId : null);
  const focusedWindowSlot = compositeLayout
    ? (compositeLayout.windows.find((w) => {
        if (!effectiveFocusedId) return false;
        if (w.windowId === effectiveFocusedId) return true;
        if (w.windowId.endsWith(`:${effectiveFocusedId}`)) return true;
        if (state.phase === 'targetLocked') {
          const matchedTarget = state.targets.find((t) => t.streamTargetId === w.windowId);
          if (matchedTarget && matchedTarget.videoTarget.windowId === effectiveFocusedId) return true;
        }
        return false;
      }) ?? compositeLayout.windows[0] ?? null)
    : null;
  const focusedWindowSlotRef = useRef(focusedWindowSlot);
  focusedWindowSlotRef.current = focusedWindowSlot;
  const lastTapRef = useRef<{
    atMs: number;
    clientX: number;
    clientY: number;
  } | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const clearLongPressTimer = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);
  const [receiverMediaStream, setReceiverMediaStream] = useState<MediaStream | null>(null);
  const [overviewMediaStream, setOverviewMediaStream] = useState<MediaStream | null>(null);
  const [playbackBindingsByLane, setPlaybackBindingsByLane] = useState<ReadonlyMap<'focus' | 'overview', RemoteWindowPlaybackBinding>>(() => new Map());
  const [receiverDecodedCommit, setReceiverDecodedCommit] = useState<((commit: DecodedFrameCommit) => boolean) | null>(null);
  const [receiverFrameSize, setReceiverFrameSizeRaw] = useState<SurfaceSize | null>(null);
  const setReceiverFrameSize = useCallback((next: SurfaceSize | null) => {
    setReceiverFrameSizeRaw((current) => {
      if (current === next) return current;
      if (current && next && current.width === next.width && current.height === next.height) {
        return current;
      }
      return next;
    });
  }, []);
  const [receiverStartupTelemetry, setReceiverStartupTelemetry] = useState<RemoteWindowReceiverStartupTelemetry | null>(null);
  const [streamCapability, setStreamCapability] = useState<RemoteWindowStreamCapabilityTelemetry | null>(null);
  const [itermPaneTargetsExpanded, setItermPaneTargetsExpanded] = useState(false);
  const [browserPickerOpen, setBrowserPickerOpen] = useState(false);
  const [browserUserAgent, setBrowserUserAgent] = useState<RemoteWindowBrowserUserAgent>('desktop');
  const [browserUserAgentStatus, setBrowserUserAgentStatus] = useState<'idle' | 'pending' | 'applied' | 'rejected'>('idle');
  const [browserUserAgentError, setBrowserUserAgentError] = useState<string | null>(null);
  const lastAutoBrowserUaStreamIdRef = useRef<string | null>(null);
  const [appSwitchOpen, setAppSwitchOpen] = useState(false);
  const [streamStatusOpen, setStreamStatusOpen] = useState(false);
  const resetRemoteCloseStateRef = useRef<() => void>(() => {});
  const screenshotController = useRemoteWindowScreenshot({
    activeSessionId,
    requestScreenshot,
  });
  const screenshotFeedback = screenshotController.feedback;
  const screenshotBusy = screenshotController.busy;
  const {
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
  } = useRemoteWindowFloatingGeometry({
    state,
    bottomInsetPx,
    receiverFrameSize,
    focusedWindowSlotRef,
    pipActive,
  });
  const quickBarDockRef = useRef<HTMLDivElement | null>(null);
  const [bottomDockOcclusionPx, setBottomDockOcclusionPx] = useState(0);
  const pendingTakeoverRef = useRef(false);
  const touchScrollFractionRef = useRef<RemoteWindowTouchScrollFraction>(touchScrollFraction);
  const touchScrollInvertedRef = useRef(touchScrollInverted);
  const lockedToolbarRef = useRef<HTMLDivElement | null>(null);
  const videoSurfaceRef = useRef<HTMLDivElement | null>(null);
  const videoElementRef = useRef<HTMLVideoElement | null>(null);
  const overviewVideoElementRef = useRef<HTMLVideoElement | null>(null);
  const activeStreamIdRef = useRef<string | null>(null);
  const activeCanvasStreamIdRef = useRef<string | null>(null);
  const activeFocusStreamIdRef = useRef<string | null>(null);
  const pendingFocusStreamIdRef = useRef<string | null>(null);
  const suppressEmbeddedReopenRef = useRef(false);
  const embeddedFullscreenRef = useRef(false);
  const embeddedFullscreenPromotionPendingRef = useRef(false);
  const suppressEmbeddedFullscreenPromotionRef = useRef(false);
  const streamRequestEpochRef = useRef(0);
  const handoffEpochRef = useRef(0);
  const activeHandoffRef = useRef<RemoteWindowStreamHandoffState | null>(null);
  const handoffVideoVisibilityRef = useRef<boolean | null>(null);
  const collectStreamStatsRef = useRef<(() => Promise<RemoteWindowVideoStatsSample | null>) | null>(null);
  const setPlayoutPresetRef = useRef<((preset: RemoteWindowQualityPreset) => void) | null>(null);
  const handleCanvasProjectionErrorRef = useRef<(message: string) => void>(() => {});
  const handlePlaybackProjectionError = useCallback(
    (message: string) => handleCanvasProjectionErrorRef.current(message), []);
  // Stable identity: useRemoteWindowPlayback lists this in a useCallback dep
  // list, so an inline lambda would re-create the playback request each render.
  const handleFirstDecodedFrame = useCallback(({ streamId }: { streamId: string }) => {
    if (!streamId) {
      return;
    }
    setState((current) => applyRemoteWindowFirstDecodedFrame(current, streamId));
  }, []);
  const activeSessionIdRef = useRef(activeSessionId); const stopStreamRef = useRef(stopStream);
  activeSessionIdRef.current = activeSessionId; stopStreamRef.current = stopStream;
  useEffect(() => () => {
    const sessionId = activeSessionIdRef.current?.trim() || ''; const stop = stopStreamRef.current;
    if (!sessionId || !stop) return;
    new Set<string>([activeStreamIdRef.current, activeCanvasStreamIdRef.current, activeFocusStreamIdRef.current, pendingFocusStreamIdRef.current].filter((value): value is string => Boolean(value))).forEach((streamId) => void Promise.resolve(stop(sessionId, streamId)).catch((error) => console.error('[RemoteWindowOverlay] unmount stream stop failed:', error)));
    activeStreamIdRef.current = null; activeCanvasStreamIdRef.current = null; activeFocusStreamIdRef.current = null; pendingFocusStreamIdRef.current = null;
    setPlaybackBindingsByLane(new Map());
    setReceiverDecodedCommit(null);
  }, []);
  const qualityStreamId = state.phase === 'targetLocked' ? state.streamId ?? null : null;
  const qualityTargetId = state.phase === 'targetLocked' ? state.target.streamTargetId : null;
  const {
    hasDecodedFrame,
    invalidatePlayback,
    liveDiagnostics: liveDiag,
    publishDebugSnapshot: publishVideoDebugSnapshot, rearmBoundPlayback: rearmBoundVideoPlayback,
    requestBoundPlayback: requestBoundVideoPlayback,
    restoreRetainedPlayback: restoreRetainedReceiverPlayback,
    subscribeDecodedFrame,
    updateVisibility: updateReceiverVideoVisibility,
    videoDebugSnapshot,
    videoHasPlayed,
    videoHasPlayedRef,
  } = useRemoteWindowPlayback({
    receiverMediaStream,
    overviewMediaStream,
    streamStatus: state.phase === 'targetLocked' ? state.streamStatus : null,
    streamId: state.phase === 'targetLocked' ? state.streamId ?? null : null,
    videoElementRef,
    overviewVideoElementRef,
    onVideoDebug,
    onDecodedFrameSize: setReceiverFrameSize,
    onFirstDecodedFrame: handleFirstDecodedFrame,
    onProjectionError: handlePlaybackProjectionError,
    receiverPlaybackBinding: playbackBindingsByLane.get('focus') ?? null,
    overviewPlaybackBinding: playbackBindingsByLane.get('overview') ?? null,
    commitDecodedFrame: receiverDecodedCommit ?? undefined,
  });
  const {
    activeCatalogSyncError,
    catalogRefreshing,
    openPicker: handleOpenPicker,
    requestFreshTargets,
    refreshActiveCatalog,
    rememberTarget: rememberRemoteWindowCatalogTarget,
    resetCatalog,
  } = useRemoteWindowCatalog({
    activeSessionId,
    state,
    setState,
    requestTargets,
    activeStreamReady: state.phase === 'targetLocked' && Boolean(state.streamStarted && state.streamId),
    suspendActiveRefresh: state.phase === 'targetLocked'
      && state.streamId === activeCanvasStreamIdRef.current
      && pendingFocusStreamIdRef.current !== null,
    onOpenPicker: () => {
      setItermPaneTargetsExpanded(false);
      setAppSwitchOpen(false);
      setReceiverFrameSize(null);
      setReceiverStartupTelemetry(null);
      setStreamCapability(null);
    },
  });

  useRemoteWindowForegroundReentry({ appForegroundActive, state, onReopenPicker: handleOpenPicker });
  const handleOpenBrowserPicker = useCallback(() => {
    suppressEmbeddedReopenRef.current = false;
    setBrowserPickerOpen(true);
    handleOpenPicker();
  }, [handleOpenPicker]);
  const handleResourceEntry = useCallback((tab: 'web' | 'stream', fallback: () => void) => onOpenResourceDrawer ? onOpenResourceDrawer(tab) : fallback(), [onOpenResourceDrawer]);
  const handleOpenEmbeddedPicker = useCallback(() => { suppressEmbeddedReopenRef.current = false; setBrowserPickerOpen(browserOnly); handleOpenPicker(); }, [browserOnly, handleOpenPicker]);
  useEffect(() => {
    if (
      embedded
      && appForegroundActive !== false
      && state.phase === 'closed'
      && !suppressEmbeddedReopenRef.current
    ) {
      setBrowserPickerOpen(browserOnly);
      handleOpenPicker();
    }
  }, [appForegroundActive, browserOnly, embedded, handleOpenPicker, state.phase]);
  const surfacePointersRef = useRef<Map<number, SurfacePointerPosition>>(new Map());
  const surfaceGestureRef = useRef<SurfacePointerGesture | null>(null);
  const surfaceLocalPanStartRef = useRef<{
    pointerId: number;
    startPanX: number;
    startPanY: number;
    moved: boolean;
  } | null>(null);
  const surfacePinchStartRef = useRef<{
    pointerId: number;
    startScale: number;
  } | null>(null);
  // The drawer owns embedded floating expansion. Only standalone floating and
  // embedded fullscreen run the remote-window input gesture arena.
  const remoteWindowInteractionEnabled = !embedded
    || state.phase === 'targetLocked';
  const remoteWindowPublishesInput = !embedded
    || (state.phase === 'targetLocked' && state.mode === 'fullscreen');
  const showEmbeddedLockedToolbar = embedded
    && state.phase === 'targetLocked'
    && state.mode === 'floating';
  const lastReportedQuickBarSuppressionRef = useRef<boolean | null>(null);
  const lastReportedBodySuppressionRef = useRef<boolean | null>(null);
  const lastReportedInputContextKeyRef = useRef<string | null>(null);
  const [embeddedLockedPortalAnchorRef, embeddedLockedPortalHost] =
    useRemoteWindowLockedPortal(embedded, state.phase === 'targetLocked', state.phase === 'targetLocked' && state.mode === 'fullscreen', rearmBoundVideoPlayback);
  const clearSurfacePointerState = useCallback(() => { clearLongPressTimer(); surfacePointersRef.current.clear(); surfaceGestureRef.current = null; surfaceLocalPanStartRef.current = null; surfacePinchStartRef.current = null; virtualMouseGestureRef.current = null; }, [clearLongPressTimer]);
  const resetSurfaceGestures = clearSurfacePointerState;
  // Mode/Back/shrink/blur/lostpointercapture all settle through the one gesture
  // owner first, then clear pointer obligations. settleGestureSequenceRef holds
  // the runtime-backed implementation defined later in this component.
  const settleGestureSequenceRef = useRef<() => void>(() => {});
  const settleGestureSequence = useCallback(() => {
    settleGestureSequenceRef.current();
  }, []);

  useEffect(() => {
    if (!remoteWindowInteractionEnabled) settleGestureSequence();
  }, [remoteWindowInteractionEnabled, settleGestureSequence]);
  const {
    commitFullscreenViewport,
    fullscreenDisplayMode,
    fullscreenDisplayModeRef,
    fullscreenViewport,
    fullscreenViewportRef,
    handleDoubleTapZoom,
    resetFullscreenViewport,
    setFullscreenDisplayMode,
    setFullscreenViewport,
    baseSurfaceSize,
    surfaceSize,
    viewportDebugSnapshot,
  } = useRemoteWindowViewport({
    state,
    receiverFrameSize,
    focusedWindowSlotRef,
    videoSurfaceRef,
    floatingOverlayRef,
    bottomInsetPx,
    bottomChromeInsetPx,
    quickBarDockRef,
    extraBottomDockHeightPx: Math.max(0, Math.round(bottomInsetPx)) > Math.max(0, Math.round(bottomChromeInsetPx)) ? bottomDockOcclusionPx : 0,
    preImePaddingBottomPx: bottomDockOcclusionPx,
    pipActive,
    onResetGestures: resetSurfaceGestures,
  });
  const {
    lastAck, qualityStatus, failureMessage, adaptiveCause, senderParametersDegraded,
    networkQuality,
    lastStatsSample, resetQualityState: resetQualityApplyState,
  } = useRemoteWindowQuality({
    activeSessionId,
    streamId: qualityStreamId,
    targetId: qualityTargetId,
    mediaPlan: streamCapability?.mediaPlan ?? null,
    streamReady: state.phase === 'targetLocked' && Boolean(state.streamStarted),
    // state.streamId is the active stream that receives input/resize/status.
    // The old strict focus-ref equality dropped quality updates for the first
    // stream whenever focus projection lagged the committed active stream.
    qualityStreamActive: state.phase === 'targetLocked' && Boolean(qualityStreamId && state.streamStarted),
    videoPreference: qualitySettings.preference, bitrateTier, resolutionScale, maxBitrateCapBps,
    maxFrameRateFps: qualitySettings.maxFrameRateFps,
    audioEnabled,
    zoomScale: state.phase === 'targetLocked' ? fullscreenViewportRef.current.scale : 1,
    target: state.phase === 'targetLocked' ? state.target : null,
    updateStreamQuality,
    collectStatsRef: collectStreamStatsRef,
  });
  const switchRemoteWindowFocus = useRemoteWindowFocusSwitch({
    activeSessionId,
    activeStreamIdRef,
    activeFocusStreamIdRef,
    dualStreamState: dualStreamSwitch,
    setDualStreamState: setDualStreamSwitch,
    setFocusedWindowId,
    updateFocus,
  });
  const quickBarSuppressed = pipActive || (!embedded && (state.phase === 'targetEnumerating' || state.phase === 'pickerOpen' || (state.phase === 'targetLocked' && state.mode === 'fullscreen')));
  const bodySubscriptionSuppressed = state.phase === 'targetEnumerating' || state.phase === 'pickerOpen' || (state.phase === 'targetLocked' && state.mode === 'fullscreen');
  // The embedded half-sheet preview is passive: it must never advertise a
  // remote-window paste/input target while it is still floating.
  const inputContext = remoteWindowPublishesInput
    && state.phase === 'targetLocked'
    && state.streamId
    && state.streamStatus !== 'error'
    && isRemoteWindowInputSupported(state.target)
    && activeSessionId
    ? {
        sessionId: activeSessionId,
        streamId: state.streamId,
        targetId: state.target.streamTargetId,
        targetKind: state.target.videoTarget.kind,
        inputTargetKind: state.target.inputTarget.kind,
        focusPolicy: state.target.focusPolicy,
        inputRoute: state.target.inputRoute,
        pasteShortcut,
      }
    : null;
  const inputContextKey = inputContext
    ? [inputContext.sessionId, inputContext.streamId, inputContext.targetId, inputContext.targetKind, inputContext.inputTargetKind, inputContext.focusPolicy, inputContext.inputRoute, inputContext.pasteShortcut ?? 'cmd+v'].join('|')
    : '';
  const currentLockedStreamId = state.phase === 'targetLocked' ? state.streamId || null : null;
  const currentLockedTarget = state.phase === 'targetLocked' ? state.target : null;
  const currentLockedTargetRef = useRef<RemoteWindowStreamTargetManifest | null>(currentLockedTarget);
  currentLockedTargetRef.current = currentLockedTarget;
  const lockedAppWindowGroup = useMemo(() => {
    if (state.phase !== 'targetLocked') {
      return null;
    }
    const groupId = getRemoteWindowAppGroupId(state.target);
    if (!groupId) {
      return null;
    }
    const group = buildRemoteWindowAppTargetGroups(state.targets)
      .find((item) => item.groupId === groupId) || null;
    return group && group.targets.length > 1 ? group : null;
  }, [state]);
  const sendRemoteWindowInputEventsForTarget = useCallback((
    input: {
      sessionId: string | null;
      streamId: string | null;
      target: RemoteWindowStreamTargetManifest;
      events: Array<RemoteWindowInputEventPayload['event']>;
    },
  ) => {
    if (
      !input.sessionId
      || !input.streamId
      || !isRemoteWindowInputSupported(input.target)
    ) {
      return false;
    }
    try {
      const result = dispatchRemoteWindowTouchInputActionsRuntime({
        source: 'overlay',
        sessionId: input.sessionId,
        streamId: input.streamId,
        target: input.target,
        layoutGeneration: canvasLayout?.layoutGeneration,
        events: input.events,
        sendInput,
        onDebug: onInputDebug,
      });
      return result.failedCount === 0 && result.sentCount === input.events.length;
    } catch (error) {
      console.warn('[RemoteWindowOverlay] remote input send failed:', error);
      onInputDebug?.({
        source: 'overlay',
        sent: false,
        sessionId: input.sessionId,
        streamId: input.streamId,
        targetId: input.target.streamTargetId || null,
        targetTitle: formatRemoteWindowAppName(input.target),
        event: input.events[0] || { kind: 'focus' },
      });
      return false;
    }
  }, [canvasLayout?.layoutGeneration, onInputDebug, sendInput]);
  const desktopCandidateTapRef = useRef<((x: number, y: number) => void) | null>(null);
  const dispatchRemoteWindowInputEvents = useCallback((
    events: Array<RemoteWindowInputEventPayload['event']>,
  ) => {
    if (state.phase !== 'targetLocked' || !state.streamId || !activeSessionId || !currentLockedTarget) return false;
    const tapEvt = desktopCandidateTapRef.current && isDesktopDisplayTarget(currentLockedTarget) ? (events as Array<{ kind: string; phase?: string; x?: number; y?: number; normalizedX?: number; normalizedY?: number }>).find((e) => e.kind === 'pointer' && (e.phase === 'down' || e.phase === 'up') && typeof (e.normalizedX ?? e.x) === 'number' && typeof (e.normalizedY ?? e.y) === 'number') : null;
    if (tapEvt) desktopCandidateTapRef.current?.((tapEvt.normalizedX ?? tapEvt.x)!, (tapEvt.normalizedY ?? tapEvt.y)!);
    return sendRemoteWindowInputEventsForTarget({
      sessionId: activeSessionId,
      streamId: currentLockedStreamId,
      target: currentLockedTarget,
      events,
    });
  }, [activeSessionId, currentLockedStreamId, currentLockedTarget, sendRemoteWindowInputEventsForTarget, state.phase]);
  // closeEmbedded=true 用户关窗口并抑制自动重开；false 后台停流保留重开行为。
  const handleClose = useCallback((closeEmbedded = false) => {
    if (closeEmbedded && embedded) {
      suppressEmbeddedReopenRef.current = true;
    }
    setBrowserPickerOpen(false);
    setBrowserUserAgent('desktop');
    setBrowserUserAgentStatus('idle');
    setBrowserUserAgentError(null);
    resetCatalog();
    setItermPaneTargetsExpanded(false);
    setAppSwitchOpen(false);
    setStreamStatusOpen(false);
    resetRemoteCloseStateRef.current();
    clearFloatingResize();
    settleGestureSequence();
    screenshotController.reset();
    activeHandoffRef.current = null;
    handoffVideoVisibilityRef.current = null;
    streamRequestEpochRef.current += 1;
    if (activeSessionId && stopStream) {
      const streamIdsToStop = new Set<string>();
      if (state.phase === 'targetLocked' && state.streamId) {
        streamIdsToStop.add(state.streamId);
      }
      if (activeCanvasStreamIdRef.current) {
        streamIdsToStop.add(activeCanvasStreamIdRef.current);
      }
      if (activeFocusStreamIdRef.current) {
        streamIdsToStop.add(activeFocusStreamIdRef.current);
      }
      if (pendingFocusStreamIdRef.current) {
        streamIdsToStop.add(pendingFocusStreamIdRef.current);
      }
      streamIdsToStop.forEach((streamId) => {
        void Promise.resolve(stopStream(activeSessionId, streamId)).catch((error) => {
          console.error('[RemoteWindowOverlay] remote stream stop failed:', error);
        });
      });
    }
    activeStreamIdRef.current = null;
    activeCanvasStreamIdRef.current = null;
    activeFocusStreamIdRef.current = null;
    pendingFocusStreamIdRef.current = null;
    collectStreamStatsRef.current = null;
    lastAutoResizedKeyRef.current = null;
    frozenFrameBufferRef.current.clearAll();
    ephemeralRecoverySmoothRef.current = false;
    resetQualityApplyState();
    setReceiverMediaStream(null);
    setOverviewMediaStream(null);
    setReceiverFrameSize(null);
    setReceiverStartupTelemetry(null);
    setStreamCapability(null);
    setCanvasLayout(null);
    daemonStaticStageActiveRef.current = false;
    clearCompositeThumbCanvases();
    collectStreamStatsRef.current = null;
    setFloatingOffset({ x: 0, y: 0 });
    setFloatingOverlayWidthPx(null);
    resetFullscreenViewport();
    // Keep persisted fullscreenDisplayMode across close/reopen instead of resetting to initialFullscreenDisplayMode.
    // daemon stream may outlive the overlay; keep focusRevision across close so the next switch isn't rejected as stale.
    setDualStreamSwitch((current) => ({
      ...resetRemoteWindowDualStreamSwitch(current),
      activeTargetId: null,
      pendingTargetId: null,
      focusStreamId: null,
      overviewCropTargetId: null,
      error: null,
    }));
    setState((current) => closeRemoteWindowOverlay(current));
    if (closeEmbedded && embedded) onCloseEmbedded?.();
  }, [
    activeSessionId,
    settleGestureSequence,
    resetCatalog,
    resetFullscreenViewport,
    setFloatingOffset,
    setFloatingOverlayWidthPx,
    setFullscreenDisplayMode,
    state,
    stopStream,
    clearCompositeThumbCanvases,
    resetQualityApplyState,
    onCloseEmbedded,
  ]);

  const lockedStreamStatus = state.phase === 'targetLocked' ? state.streamStatus : null;
  const handoffPreviousInvalidatedRef = useRef<string | null>(null);
  const frozenFrameBufferRef = useRef<RemoteWindowFrozenFrameBuffer>(new RemoteWindowFrozenFrameBuffer());
  const ephemeralRecoverySmoothRef = useRef(false);
  const pendingIceTransportPolicyRef = useRef<'all' | 'relay' | undefined>(undefined);
  const startSelectedTargetRef = useRef<((target: RemoteWindowStreamTargetManifest, catalogTargets: RemoteWindowStreamTargetManifest[], streamRequestEpoch: number) => void) | null>(null);
  const { handleRetryFailedStream, reconnectStatusText, silentRetryActive, recoveringForeground } = useRemoteWindowAutoReconnect({
    state, activeSessionId, sessionTransportReady, appForegroundActive: appForegroundActive !== false || pipActive,
    videoHasPlayed: hasDecodedFrame,
    suppressForegroundRestartUntilRef: suppressBackgroundCloseUntilRef,
    onRetryTarget: (target, targets, opts) => {
      ephemeralRecoverySmoothRef.current = Boolean(opts?.ephemeralSmoothFallback);
      pendingIceTransportPolicyRef.current = opts?.iceTransportPolicy;
      startSelectedTargetRef.current?.(target, targets, ++streamRequestEpochRef.current);
    },
  });
  const publishRemoteWindowInputContext = useCallback(() => {
    if (!inputContext) {
      return;
    }
    lastReportedInputContextKeyRef.current = inputContextKey;
    onInputContextChange?.(inputContext);
  }, [inputContext, inputContextKey, onInputContextChange]);
  const handleFullscreen = useCallback(() => { settleGestureSequence(); publishRemoteWindowInputContext(); resetFullscreenViewport(); setStreamStatusOpen(false); setState((current) => enterRemoteWindowFullscreen(current)); }, [publishRemoteWindowInputContext, resetFullscreenViewport, settleGestureSequence]);
  const handleShrink = useCallback(() => {
    settleGestureSequence();
    publishRemoteWindowInputContext();
    resetFullscreenViewport();
    // The More sheet is portalled to the body and re-measured against the
    // toolbar anchor; leaving it open across a mode transition would let the
    // floating sheet survive (and re-anchor) into fullscreen or shrink.
    setStreamStatusOpen(false);
    if (embedded) {
      embeddedFullscreenPromotionPendingRef.current = false;
      suppressEmbeddedFullscreenPromotionRef.current = true;
    }
    // 缩回浮窗时强制退出双流切流，防止浮窗残留「video 隐藏 + canvas 无内容」的黑屏状态。
    setDualStreamSwitch((current) => resetRemoteWindowDualStreamSwitch(current));
    setState((current) => shrinkRemoteWindowOverlay(current));
    if (embedded) onExitEmbeddedFullscreen?.();
  }, [embedded, onExitEmbeddedFullscreen, resetFullscreenViewport, setDualStreamSwitch, settleGestureSequence]);
  const handleExplicitClose = useCallback(() => {
    writeLastActiveRemoteStream(activeSessionId, false);
    handleClose(true);
    onExplicitClose?.();
  }, [activeSessionId, handleClose, onExplicitClose]);
  useRemoteWindowAutoRestore({ activeSessionId, phase: state.phase, streamStarted: state.phase === 'targetLocked' && state.streamStarted, embedded, onAutoRestore: handleOpenPicker });
  const {
    remoteCloseState,
    resetRemoteCloseState,
    openRemoteCloseConfirm,
    cancelRemoteClose,
    exitFromRemoteCloseOutcome,
    confirmRemoteClose,
  } = useRemoteWindowCloseFlow({
    phase: state.phase,
    activeSessionId,
    currentLockedStreamId,
    currentLockedTarget,
    closeRemoteWindowStream,
    onExplicitClose: handleExplicitClose,
  });
  resetRemoteCloseStateRef.current = resetRemoteCloseState;
  useRemoteWindowBackNavigation({
    active: state.phase === 'targetLocked' || state.phase === 'pickerOpen' || state.phase === 'targetEnumerating',
    lockedToolbarRef,
    streamStatusOpen,
    appSwitchOpen,
    fullscreen: state.phase === 'targetLocked' && state.mode === 'fullscreen',
    closeStreamStatus: () => setStreamStatusOpen(false),
    closeAppSwitch: () => setAppSwitchOpen(false),
    shrinkFullscreen: handleShrink,
    exitLocalStream: handleExplicitClose,
  });
  const handleDisplayOrientationChange = useCallback((orientation: RemoteWindowOrientationPolicy) => {
    setDisplayOrientation(orientation);
    if (state.phase === 'targetLocked' && state.mode === 'fullscreen') { const lockApi = (window.screen?.orientation as { lock?: (mode: string) => Promise<void>; unlock?: () => void } | undefined); if (orientation === 'landscape' || orientation === 'portrait') { void lockApi?.lock?.(orientation).catch(() => {}); } else { try { lockApi?.unlock?.(); } catch {} } }
    dispatchRemoteWindowAspectResize({ state, activeSessionId, surfaceSize, force: true, displayOrientation: orientation, lastKeyRef: lastAutoResizedKeyRef, resizeTargetWindow });
  }, [activeSessionId, resizeTargetWindow, setDisplayOrientation, state, surfaceSize]);
  useEffect(() => {
    if (!embeddedFullscreen) { embeddedFullscreenRef.current = false; embeddedFullscreenPromotionPendingRef.current = false; suppressEmbeddedFullscreenPromotionRef.current = false; return; }
    if (!embeddedFullscreenRef.current) { embeddedFullscreenRef.current = true; embeddedFullscreenPromotionPendingRef.current = true; suppressEmbeddedFullscreenPromotionRef.current = false; }
    if (embeddedFullscreenPromotionPendingRef.current && !suppressEmbeddedFullscreenPromotionRef.current && state.phase === 'targetLocked' && state.mode === 'floating') { embeddedFullscreenPromotionPendingRef.current = false; handleFullscreen(); }
  }, [embeddedFullscreen, handleFullscreen, state]);
  const handleRequestKeyboard = useCallback(() => {
    publishRemoteWindowInputContext();
    onRequestKeyboard?.();
  }, [onRequestKeyboard, publishRemoteWindowInputContext]);

  const lastAutoResizedKeyRef = useRef<string | null>(null);
  const imeOpenForAspectResize = Math.max(0, Math.round(bottomInsetPx)) > Math.max(0, Math.round(bottomChromeInsetPx));
  const unkeyboardedFullscreenHeightRef = useRef<number | null>(null);
  if (!pipActive && state.phase === 'targetLocked' && state.mode === 'fullscreen' && !imeOpenForAspectResize && typeof window !== 'undefined' && window.innerHeight > 0) {
    unkeyboardedFullscreenHeightRef.current = window.innerHeight;
  }
  const { handleCanvasProjectionError, handleBrowserUserAgentChange } = useRemoteWindowLifecycleEffects({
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
  });
  const handleResizePolicyChange = useCallback((policy: 'resize-remote' | 'resize-remote-ppi' | 'preserve-remote') => { setResizePolicy(policy); if (policy === 'preserve-remote' && state.phase === 'targetLocked' && state.streamStarted && state.streamId && activeSessionId && resizeTargetWindow && state.target.videoTarget.kind === 'app-window') { const b = state.target.videoTarget.windowBoundsTopLeftPx; resizeTargetWindow(activeSessionId, { streamId: state.streamId, targetId: state.target.streamTargetId, event: { kind: 'window-resize', x: b.x, y: b.y, width: b.width, height: b.height } }); lastAutoResizedKeyRef.current = null; } else if (policy !== 'preserve-remote') { dispatchRemoteWindowAspectResize({ state, activeSessionId, surfaceSize, force: true, displayOrientation, resizePolicy: policy, lastKeyRef: lastAutoResizedKeyRef, resizeTargetWindow }); } }, [activeSessionId, displayOrientation, resizeTargetWindow, setResizePolicy, state, surfaceSize]);
  const handleDisplayModeChange = useCallback((mode: 'fit' | 'fill') => {
    settleGestureSequence(); resetFullscreenViewport(); setFullscreenDisplayMode(mode);
    if (mode === 'fill' && resizePolicy !== 'preserve-remote') dispatchRemoteWindowAspectResize({ state, activeSessionId, surfaceSize: baseSurfaceSize ?? surfaceSize, force: true, displayOrientation, resizePolicy, lastKeyRef: lastAutoResizedKeyRef, resizeTargetWindow });
  }, [activeSessionId, baseSurfaceSize, displayOrientation, resetFullscreenViewport, resizePolicy, resizeTargetWindow, setFullscreenDisplayMode, settleGestureSequence, state, surfaceSize]);
  const handleToggleFullscreenDisplayMode = useCallback(() => {
    const nextMode = fullscreenDisplayModeRef.current === 'fill' ? 'fit' : 'fill';
    handleDisplayModeChange(nextMode);
  }, [fullscreenDisplayModeRef, handleDisplayModeChange]);

  const handleToggleInputMode = useCallback(() => {
    if (!remoteWindowInteractionEnabled) return;
    setInputMode((current) => {
      const next: RemoteWindowInputMode = current === 'touch' ? 'mouse' : 'touch';
      inputModeRef.current = next;
      writeRemoteWindowInputMode(next);
      return next;
    });
  }, [remoteWindowInteractionEnabled]);
  handleCanvasProjectionErrorRef.current = handleCanvasProjectionError;

  useRemoteWindowCompositeCanvas({
    layout: compositeLayout,
    focusedWindow: focusedWindowSlot,
    overviewCropVisible: dualStreamSwitch.phase === 'overview-crop-visible',
    receiverMediaStream,
    overviewMediaStream,
    videoElementRef,
    overviewVideoElementRef,
    overviewCanvasRef: compositeOverviewCanvasRef,
    focusDisplayCanvasRef,
    pipActive,
    thumbnailCanvasRefs: compositeThumbCanvasRefs,
    subscribeDecodedFrame,
    onProjectionError: handleCanvasProjectionError,
  });

  useRemoteWindowControlMessages({
    activeSessionId,
    onRemoteWindowMessage,
    activeStreamIdRef,
    activeCanvasStreamIdRef,
    activeFocusStreamIdRef,
    pendingFocusStreamIdRef,
    collectStreamStatsRef,
    resetQualityApplyState,
    clearSurfacePointerState,
    rememberRemoteWindowCatalogTarget,
    setDualStreamSwitch,
    setReceiverMediaStream,
    setOverviewMediaStream,
    setReceiverFrameSize,
    setReceiverStartupTelemetry,
    setStreamCapability,
    setCanvasLayout,
    daemonStaticStageActiveRef,
    currentLockedTargetRef,
    setState,
    setRemoteTextInputFocusNonce,
    setRemoteTextInputBlurNonce,
  });

  const startSelectedTarget = useRemoteWindowStreamStarter({
    activeSessionId,
    embedded,
    embeddedFullscreen,
    browserPickerOpen,
    quickBarExpanded,
    bottomDockOcclusionPx,
    baseSurfaceSize,
    state,
    setState,
    networkQuality,
    qualitySettings,
    resolutionScale,
    bitrateTier,
    fontScalePresetRef,
    daemonStaticStageActiveRef,
    pendingTakeoverRef,
    handoffVideoVisibilityRef,
    videoHasPlayedRef,
    activeStreamIdRef,
    activeCanvasStreamIdRef,
    activeFocusStreamIdRef,
    pendingFocusStreamIdRef,
    streamRequestEpochRef,
    handoffEpochRef,
    activeHandoffRef,
    handoffPreviousInvalidatedRef,
    ephemeralRecoverySmoothRef,
    pendingIceTransportPolicyRef,
    collectStreamStatsRef,
    setPlayoutPresetRef,
    startStream,
    stopStream,
    updateFocus,
    resizeTargetWindow,
    invalidatePlayback,
    restoreRetainedReceiverPlayback,
    updateReceiverVideoVisibility,
    resetCatalog,
    resetQualityApplyState,
    resetScreenshot: screenshotController.reset,
    resetFullscreenViewport,
    setAppSwitchOpen,
    setFloatingOffset,
    setFloatingOverlayWidthPx,
    setFullscreenDisplayMode,
    setReceiverMediaStream,
    setOverviewMediaStream,
    setPlaybackBindingsByLane,
    setReceiverDecodedCommit,
    setReceiverFrameSize,
    setReceiverStartupTelemetry,
    setStreamCapability,
    setCanvasLayout,
  });
  startSelectedTargetRef.current = startSelectedTarget;

  const handleSelectTarget = useRemoteWindowSelectionAdmission({
    activeSessionId, state, setState, requestFreshTargets, streamEnabled: Boolean(startStream),
    streamRequestEpochRef, onAdmitted: startSelectedTarget,
  });
  const desktopCandidate = useRemoteWindowDesktopCandidate({ state, browserOnly, onSelectTarget: handleSelectTarget, onRequestRefresh: () => { if (activeSessionId) void refreshActiveCatalog(activeSessionId); } });
  desktopCandidateTapRef.current = desktopCandidate.handleDesktopNormalizedTap;
  useEffect(() => { if (!pendingStreamLaunchIntent || pendingStreamLaunchIntent.sessionId !== activeSessionId) return; setState((current) => (current.phase === 'closed' ? { phase: 'pickerOpen', requestEpoch: current.requestEpoch + 1, targets: [pendingStreamLaunchIntent.target], errors: [] } : current)); handleSelectTarget(pendingStreamLaunchIntent.target); onStreamLaunchIntentConsumed?.(pendingStreamLaunchIntent.nonce); }, [activeSessionId, handleSelectTarget, onStreamLaunchIntentConsumed, pendingStreamLaunchIntent]);

  const handleRemoteWindowScreenshot = useCallback(() => {
    if (state.phase !== 'targetLocked') {
      return;
    }
    void screenshotController.capture(state.target);
  }, [screenshotController, state]);

  const {
    handleVideoSurfacePointerDown,
    handleVideoSurfacePointerMove,
    handleVideoSurfacePointerUp,
    handleVideoSurfacePointerCancel,
    handleVideoSurfaceLostPointerCapture,
    handleVideoSurfaceWheel,
    handleVideoSurfaceKey,
  } = useRemoteWindowSurfaceInput({
    state,
    remoteWindowInteractionEnabled,
    compositeLayout,
    focusedWindowSlot,
    focusedWindowSlotRef,
    overviewMediaStream,
    receiverFrameSize,
    baseSurfaceSize,
    bottomInsetPx,
    videoSurfaceRef,
    focusDisplayCanvasRef,
    fullscreenViewportRef,
    fullscreenDisplayModeRef,
    inputModeRef,
    touchScrollFractionRef,
    touchScrollInvertedRef,
    surfacePointersRef,
    surfaceGestureRef,
    surfaceLocalPanStartRef,
    surfacePinchStartRef,
    virtualMousePosRef,
    virtualMouseGestureRef,
    lastTapRef,
    longPressTimerRef,
    settleGestureSequenceRef,
    setVirtualMousePos,
    setFullscreenViewport,
    commitFullscreenViewport,
    clearLongPressTimer,
    clearSurfacePointerState,
    settleGestureSequence,
    dispatchRemoteWindowInputEvents,
    publishRemoteWindowInputContext,
    requestBoundVideoPlayback,
    handleDoubleTapZoom,
  });

  const pickerContent = (state.phase === 'targetEnumerating' || state.phase === 'pickerOpen') ? (
    state.phase === 'pickerOpen' && !state.errorMessage && state.targets.length > 0 && !state.targets.some(isDesktopDisplayTarget) ? (
      <RemoteWindowTargetPicker
        phase={state.phase} targets={state.targets} errors={state.errors} errorMessage={state.errorMessage ?? null}
        catalogRefreshing={catalogRefreshing} itermPaneTargetsExpanded={itermPaneTargetsExpanded}
        onToggleItermPaneTargets={() => setItermPaneTargetsExpanded((current) => !current)}
        onSelectTarget={handleSelectTarget} onRefresh={handleOpenPicker} onClose={handleExplicitClose}
        browserOnly={browserPickerOpen} embedded={embedded}
      />
    ) : (
      <RemoteWindowConnectingOverlay
        phase={state.phase}
        errorMessage={state.phase === 'pickerOpen' ? state.errorMessage : null}
        onRetry={handleOpenPicker}
        onClose={handleExplicitClose}
      />
    )
  ) : null;

  const lockedBaseSurface = baseSurfaceSize ?? surfaceSize;
  const lockedDisplaySource = state.phase === 'targetLocked'
    ? resolveRemoteWindowDisplaySourceSize(state.target, receiverFrameSize, compositeLayout ? focusedWindowSlot : null)
    : null;
  const lockedDisplayMode = state.phase === 'targetLocked' && state.mode === 'fullscreen' ? fullscreenDisplayMode : initialFullscreenDisplayMode;
  const lockedBaseRect = useMemo(() => (
    state.phase === 'targetLocked' && lockedBaseSurface && lockedDisplaySource
      ? resolveAspectRect(lockedBaseSurface, lockedDisplaySource, lockedDisplayMode)
      : null
  ), [lockedBaseSurface, lockedDisplayMode, lockedDisplaySource, state.phase]);
  const lockedSurfaceLayout = useMemo(() => (
    state.phase === 'targetLocked' && lockedBaseSurface && lockedDisplaySource
      ? resolveZoomedContentRect(lockedBaseSurface, lockedDisplaySource, fullscreenViewport, lockedDisplayMode)
      : null
  ), [fullscreenViewport, lockedBaseSurface, lockedDisplayMode, lockedDisplaySource, state.phase]);
  const lockedDisplaySourceSize = state.phase === 'targetLocked'
    ? resolveRemoteWindowDisplaySourceSize(state.target, receiverFrameSize, focusedWindowSlotRef.current)
    : null;
  const floatingVideoHeightPx = lockedDisplaySourceSize && floatingOverlayWidthPx
    ? Math.round(floatingOverlayWidthPx / Math.max(0.2, Math.min(5, lockedDisplaySourceSize.width / Math.max(1, lockedDisplaySourceSize.height))))
    : null;
  const geometrySnapshot = resolveRemoteWindowGeometrySnapshot({
    locked: state.phase === 'targetLocked',
    mode: state.phase === 'targetLocked' ? state.mode : 'floating',
    pipActive,
    embedded,
    receiverFrameSize,
    displaySourceSize: lockedDisplaySourceSize,
    baseRect: lockedBaseRect,
    surfaceLayout: lockedSurfaceLayout,
    viewport: fullscreenViewport,
    floatingVideoHeightPx,
    bottomInsetPx,
    placeholderStyle: styles.videoPlaceholder,
    fallbackStyle: styles.videoContentFallback,
    frameStyle: styles.videoContentFrame,
  });
  const effectiveEmbeddedProjectionStyle = geometrySnapshot.embeddedProjectionStyle;
  const effectivePanLayerStyle = geometrySnapshot.panLayerStyle;
  const effectiveZoomLayerStyle = geometrySnapshot.zoomLayerStyle;
  const effectiveVideoContentStyle = geometrySnapshot.videoContentStyle;

  const focusedVideoStyle = resolveRemoteWindowFocusedVideoStyle({
    compositeLayout,
    focusedWindowSlot,
    lockedSurfaceLayout,
    hasOverviewMediaStream: Boolean(overviewMediaStream),
  });
  const overviewCropVisible = Boolean(
    overviewMediaStream
    && compositeLayout
    && focusedWindowSlot
    && dualStreamSwitch.phase === 'overview-crop-visible',
  );

  const frozenTargetKey = state.phase === 'targetLocked' ? state.target.streamTargetId : '';
  useEffect(() => {
    if (!frozenTargetKey || !focusDisplayCanvasRef.current || !receiverFrameSize || !hasDecodedFrame) {
      return undefined;
    }
    const captureFresh = () => {
      if (focusDisplayCanvasRef.current && receiverFrameSize) {
        frozenFrameBufferRef.current.captureFromCanvas(
          frozenTargetKey,
          focusDisplayCanvasRef.current,
          receiverFrameSize.width,
          receiverFrameSize.height,
        );
      }
    };
    captureFresh();
    if (lockedStreamStatus !== 'streaming') {
      return undefined;
    }
    const timer = window.setInterval(captureFresh, 1500);
    return () => window.clearInterval(timer);
  }, [frozenTargetKey, hasDecodedFrame, lockedStreamStatus, receiverFrameSize]);
  const frozenFrameAvailable = Boolean(frozenTargetKey && frozenFrameBufferRef.current.hasFrame(frozenTargetKey));
  useEffect(() => {
    if (frozenFrameAvailable && focusDisplayCanvasRef.current && !hasDecodedFrame) frozenFrameBufferRef.current.paintToCanvas(frozenTargetKey, focusDisplayCanvasRef.current);
  }, [frozenFrameAvailable, frozenTargetKey, hasDecodedFrame]);
  const lockedVideoContent = state.phase === 'targetLocked' ? (
    <RemoteWindowVideoContent
      streamStarted={state.streamStarted} streamStatus={state.streamStatus} streamErrorMessage={state.streamErrorMessage}
      reconnectStatusText={reconnectStatusText} frozenFrameAvailable={frozenFrameAvailable} silentRetryActive={silentRetryActive} recoveringForeground={recoveringForeground}
      onRetryStream={() => handleRetryFailedStream(true)}
      atlasCompositeLayout={compositeLayout} atlasTargets={state.targets} atlasActiveWindowId={focusedWindowSlot?.windowId ?? effectiveFocusedId} onSelectAtlasWindow={(selectedId) => {
        setFocusedWindowId(selectedId);
        if (state.phase === 'targetLocked' && activeSessionId && state.streamId && updateFocus) {
          const matched = state.targets.find(
            (t) => t.streamTargetId === selectedId || t.videoTarget.windowId === selectedId,
          );
          if (matched) {
            updateFocus(activeSessionId, state.streamId, matched);
          }
        }
      }}
      target={state.target}
      receiverAttached={Boolean(receiverMediaStream)}
      audioEnabled={audioEnabled}
      overviewCropVisible={overviewCropVisible}
      videoHasPlayed={videoHasPlayed}
      hasDecodedFrame={hasDecodedFrame}
      focusedVideoStyle={focusedVideoStyle}
      overviewCanvasRef={compositeOverviewCanvasRef}
      videoElementRef={videoElementRef}
      overviewVideoElementRef={overviewVideoElementRef}
      focusDisplayCanvasRef={focusDisplayCanvasRef}
      onVideoLifecycle={(event) => {
        publishVideoDebugSnapshot(event);
        requestBoundVideoPlayback();
      }}
    />
  ) : null;

  useEffect(() => {
    syncPipEligibility({
      streamActive: state.phase === 'targetLocked' && state.streamStarted,
      width: geometrySnapshot.pipAspectSize.width,
      height: geometrySnapshot.pipAspectSize.height,
    });
  }, [
    geometrySnapshot.pipAspectSize.height,
    geometrySnapshot.pipAspectSize.width,
    state.phase,
    state.phase === 'targetLocked' ? state.streamStarted : false,
    syncPipEligibility,
  ]);
  const lockedSwitchTargets = useMemo(() => {
    if (state.phase !== 'targetLocked') {
      return [] as RemoteWindowStreamTargetManifest[];
    }
    return state.targets.some((target) => target.streamTargetId === state.target.streamTargetId)
      ? state.targets
      : [state.target, ...state.targets];
  }, [state]);

  const floatingOverlayStyle = state.phase === 'targetLocked' && state.mode === 'floating' && lockedDisplaySourceSize
    ? {
        ...styles.floatingOverlay,
        ...resolveFloatingOverlaySizing(lockedDisplaySourceSize),
        ...(floatingOverlayWidthPx
          ? { width: `${floatingOverlayWidthPx}px`, maxWidth: 'calc(100vw - 16px)' }
          : {}),
        bottom: REMOTE_WINDOW_FLOATING_BOTTOM_BASE_PX + Math.max(0, bottomInsetPx),
        transform: `translate(${floatingOffset.x}px, ${floatingOffset.y}px)`,
      }
    : {
        ...styles.floatingOverlay,
        ...(floatingOverlayWidthPx
          ? { width: `${floatingOverlayWidthPx}px`, maxWidth: 'calc(100vw - 16px)' }
          : {}),
        bottom: REMOTE_WINDOW_FLOATING_BOTTOM_BASE_PX + Math.max(0, bottomInsetPx),
        transform: `translate(${floatingOffset.x}px, ${floatingOffset.y}px)`,
      };
  const embeddedOverlayStyle = { ...styles.floatingOverlay,
    position: 'relative' as const, inset: 'auto', right: 'auto', bottom: 'auto', width: '100%', maxWidth: 'none', maxHeight: 'none', height: '100%', flex: '1 1 auto', border: 0, borderRadius: 0, boxShadow: 'none', zIndex: 'auto' };
  const overlayPaddingBottomPx = bottomDockOcclusionPx > 0 ? bottomDockOcclusionPx : 0;
  const fullscreenOverlayStyle = imeOpenForAspectResize && unkeyboardedFullscreenHeightRef.current
    ? { ...styles.fullscreenOverlay, top: 0, bottom: 'auto', height: `${unkeyboardedFullscreenHeightRef.current}px`, paddingBottom: `${overlayPaddingBottomPx}px` }
    : { ...styles.fullscreenOverlay, paddingBottom: `${overlayPaddingBottomPx}px` };
  const renderProjection = resolveRemoteWindowRenderProjection({
    phase: state.phase,
    mode: state.phase === 'targetLocked' ? state.mode : 'floating',
    pipActive,
    embedded,
    embeddedFullscreen,
    showEmbeddedLockedToolbar,
    hasRenderStreamQuickBar: Boolean(renderStreamQuickBar),
    isDesktopTarget: state.phase === 'targetLocked' && isDesktopDisplayTarget(state.target),
    networkHudOpen,
    hasCompositeLayout: Boolean(compositeLayout),
    hasLockedAppWindowGroup: Boolean(lockedAppWindowGroup),
    inputMode,
    fullscreenOverlayStyle,
    floatingOverlayStyle,
    embeddedOverlayStyle,
    baseFullscreenOverlayStyle: styles.fullscreenOverlay,
  });
  const videoSurfaceStyle = geometrySnapshot.videoSurfaceStyle;
  const screenshotButtonStyle = screenshotBusy ? { ...styles.headerIconButton, ...styles.headerIconButtonBusy } : styles.headerIconButton;
  const streamFeedback = state.phase === 'targetLocked'
    ? state.streamCleanupErrorMessage
      ? { testId: 'remote-window-stream-cleanup-error', title: '旧窗口流清理失败', detail: state.streamCleanupErrorMessage }
      : state.streamHandoffErrorMessage
        ? { testId: 'remote-window-stream-handoff-error', title: '窗口切换失败', detail: state.streamHandoffErrorMessage }
        : null
    : null;
  const lockedVideoGroupContent = state.phase === 'targetLocked' ? (
    <RemoteWindowLockedVideoStage
      mode={state.mode}
      embedded={embedded}
      target={state.target}
      targets={state.targets}
      videoSurfaceRef={videoSurfaceRef}
      videoSurfaceStyle={videoSurfaceStyle}
      effectiveEmbeddedProjectionStyle={effectiveEmbeddedProjectionStyle}
      effectivePanLayerStyle={effectivePanLayerStyle}
      effectiveZoomLayerStyle={effectiveZoomLayerStyle}
      effectiveVideoContentStyle={effectiveVideoContentStyle}
      lockedVideoContent={lockedVideoContent}
      showDesktopCandidateLayer={renderProjection.showDesktopCandidateLayer}
      desktopCandidateTarget={desktopCandidate.candidateTarget}
      desktopCandidatePreviewAll={desktopCandidate.previewAll}
      onSelectDesktopCandidate={desktopCandidate.handleSelectWithRemember}
      onDismissDesktopCandidate={() => desktopCandidate.setCandidateTarget(null)}
      showVirtualMouseCursor={renderProjection.showVirtualMouseCursor}
      virtualMousePos={virtualMousePos}
      showCompositeStrip={renderProjection.showCompositeStrip}
      compositeLayout={compositeLayout}
      focusedWindowId={focusedWindowSlot?.windowId ?? null}
      compositeThumbCanvasRefs={compositeThumbCanvasRefs}
      onSwitchFocusWindow={switchRemoteWindowFocus}
      screenshotFeedback={screenshotFeedback}
      streamFeedback={streamFeedback}
      showWindowGroupRail={renderProjection.showWindowGroupRail}
      lockedAppWindowGroup={lockedAppWindowGroup}
      floatingVideoHeightPx={floatingVideoHeightPx}
      onDoubleClickFullscreen={handleFullscreen}
      onPointerDown={handleVideoSurfacePointerDown}
      onPointerMove={handleVideoSurfacePointerMove}
      onPointerUp={handleVideoSurfacePointerUp}
      onPointerCancel={handleVideoSurfacePointerCancel}
      onLostPointerCapture={handleVideoSurfaceLostPointerCapture}
      onWheel={handleVideoSurfaceWheel}
      onKeyDown={(event) => handleVideoSurfaceKey(event, 'down')}
      onKeyUp={(event) => handleVideoSurfaceKey(event, 'up')}
    />
  ) : null;
  const lockedAppSwitchContent = state.phase === 'targetLocked' ? (
    <RemoteWindowAppSwitch
      targets={lockedSwitchTargets}
      activeTargetId={state.target.streamTargetId}
      catalogSyncError={activeCatalogSyncError}
      onSelectTarget={handleSelectTarget}
      onDismiss={() => setAppSwitchOpen(false)}
    />
  ) : null;

  const lockedMoreContent = state.phase === 'targetLocked' ? (
    <RemoteWindowMorePanel
      fullscreen={state.mode === 'fullscreen'}
      displayOrientation={displayOrientation}
      onDisplayOrientationChange={handleDisplayOrientationChange}
      resizePolicy={resizePolicy}
      onResizePolicyChange={handleResizePolicyChange} audioEnabled={audioEnabled} onAudioEnabledChange={setAudioEnabled}
      qualitySettings={qualitySettings} onQualityApply={(settings) => { commitQualitySettings(settings); }}
      streamStatusText={`串流：${state.streamStatus === 'streaming' ? '已连接' : formatRemoteWindowStageLabel(state.streamStatus)} · ${qualityStatus}${formatRemoteWindowRouteLatency(routeLatencyFacts) ? ` · ${formatRemoteWindowRouteLatency(routeLatencyFacts)}` : ''}${lastAck ? ` · 已确认：${formatRemoteWindowQualityProfile(lastAck.profile)}` : ''}${failureMessage ? ` · ${failureMessage}` : ''}${formatRemoteWindowSenderDegradedSuffix(senderParametersDegraded)}`}
      networkStatusText={`压力：${adaptiveCause === 'none' ? '无' : adaptiveCause} · 网络：${networkQuality?.effectiveType || '未知'}${networkQuality?.rttMs ? ` · RTT ${networkQuality.rttMs}ms` : ''}`}
      onDismiss={() => setStreamStatusOpen(false)} onRemoteClose={openRemoteCloseConfirm}
      browserMode={state.phase === 'targetLocked' && isRemoteWindowChromeTarget(state.target)}
      browserUserAgent={browserUserAgent} browserUserAgentStatus={browserUserAgentStatus} browserUserAgentError={browserUserAgentError} onBrowserUserAgentChange={handleBrowserUserAgentChange}
      fullscreenDisplayMode={fullscreenDisplayMode} onFullscreenDisplayModeChange={handleDisplayModeChange} onToggleFullscreenDisplayMode={handleToggleFullscreenDisplayMode}
      pasteShortcut={pasteShortcut}
      onPasteShortcutChange={(next) => { setPasteShortcut(next); writeRemoteWindowPasteShortcut(next); }}
      resolutionScale={resolutionScale}
      onResolutionScaleChange={(next) => {
        setResolutionScale(next); writeRemoteWindowResolutionScale(next);
        commitQualitySettings({ preference: next === 'half' ? 'smooth' : 'quality', maxBitrateCapMbps: qualitySettings.maxBitrateCapMbps, maxFrameRateFps: qualitySettings.maxFrameRateFps });
      }}
      bitrateTier={bitrateTier}
      onBitrateTierChange={(next) => { setBitrateTier(next); writeRemoteWindowBitrateTier(next); setPlayoutPresetRef.current?.(mapRemoteWindowBitrateTierToQualityPreset(next)); commitQualitySettings({ preference: next === 'smooth' ? 'smooth' : 'quality', maxBitrateCapMbps: null, maxFrameRateFps: qualitySettings.maxFrameRateFps }); }}
      computedCaptureSummary={formatRemoteWindowCaptureSummary({ target: state.target, resolutionScale, bitrateTier, maxBitrateCapMbps: qualitySettings.maxBitrateCapMbps, maxFrameRateFps: qualitySettings.maxFrameRateFps })} networkHudOpen={networkHudOpen} onNetworkHudOpenChange={(open) => { setNetworkHudOpen(open); writeRemoteWindowNetworkHudOpen(open); }} videoCodec={videoCodec} onVideoCodecChange={(c) => { setVideoCodec(c); writeRemoteWindowVideoCodec(c); }} onStageRelayout={activeSessionId && sendStageControl ? () => sendStageControl(activeSessionId, 'remote-window-stage-relayout-request', { requestId: `android-stage-relayout-${Date.now()}` }) : undefined} onStageFontScaleChange={activeSessionId && sendStageControl ? (tier, tiers) => sendStageControl(activeSessionId, 'remote-window-stage-font-scale-request', { requestId: `android-stage-font-${Date.now()}`, tier, tiers }) : undefined}
      developerDiagnostics={<RemoteWindowDeveloperDiagnostics activeSessionId={activeSessionId} appForegroundActive={appForegroundActive !== false} canvasLayout={canvasLayout} liveDiagnostics={liveDiag} receiverAttached={Boolean(receiverMediaStream)} receiverFrameSize={receiverFrameSize} state={state} videoDebugSnapshot={videoDebugSnapshot} videoHasPlayed={videoHasPlayed} viewportDebugSnapshot={viewportDebugSnapshot} startupTelemetry={receiverStartupTelemetry} streamCapability={streamCapability} />}
    />
  ) : null;

  const lockedContent = state.phase === 'targetLocked' ? (
    <div
      ref={floatingOverlayRef}
      data-testid="remote-window-locked-overlay"
      data-mode={state.mode}
      data-dual-stream-phase={dualStreamSwitch.phase}
      data-display-mode={state.mode === 'fullscreen' ? fullscreenDisplayMode : initialFullscreenDisplayMode}
      data-surface-mode={renderProjection.surfaceMode}
      style={renderProjection.overlayContainerStyle}
    >
      {renderProjection.showLockedToolbar ? <RemoteWindowLockedToolbar
          ref={lockedToolbarRef}
          activeTitle={formatRemoteWindowAppName(state.target)}
          appSwitchContent={lockedAppSwitchContent}
          appSwitchOpen={appSwitchOpen}
          dragHandleProps={{ onPointerDown: floatingDragHandlers.onPointerDown, onPointerMove: floatingDragHandlers.onPointerMove, onPointerUp: floatingDragHandlers.onPointerUp, onPointerCancel: floatingDragHandlers.onPointerCancel, onTouchStart: floatingDragHandlers.onTouchStart, onTouchMove: floatingDragHandlers.onTouchMove, onTouchEnd: floatingDragHandlers.onTouchEnd, onTouchCancel: floatingDragHandlers.onTouchCancel, style: { ...styles.lockedTopBar, cursor: state.mode === 'floating' ? 'move' : 'default', touchAction: 'none', userSelect: 'none' } }}
          gestureGuide={inputMode === 'touch' ? '触控：拖动滚动，双指滚动或缩放' : '鼠标：移动指针，按住拖拽'}
          inputMode={inputMode}
          inputSupported={isRemoteWindowInputSupported(state.target)}
          mode={state.mode}
          moreContent={lockedMoreContent}
          moreOpen={streamStatusOpen}
          screenshotBusy={screenshotBusy}
          screenshotButtonStyle={screenshotButtonStyle}
          streamStatusText={`串流：${state.streamStatus === 'streaming' ? '已连接' : formatRemoteWindowStageLabel(state.streamStatus)} · ${qualityStatus}${formatRemoteWindowRouteLatency(routeLatencyFacts) ? ` · ${formatRemoteWindowRouteLatency(routeLatencyFacts)}` : ''}${lastAck ? ` · 已确认：${formatRemoteWindowQualityProfile(lastAck.profile)}` : ''}${failureMessage ? ` · ${failureMessage}` : ''}${formatRemoteWindowSenderDegradedSuffix(senderParametersDegraded)}`}
          targetKindLabel={formatTargetKind(state.target)}
           passivePreview={embedded && state.mode === 'floating'}
          onClose={handleExplicitClose}
          onFullscreen={handleFullscreen}
          onRequestKeyboard={handleRequestKeyboard}
          onScreenshot={handleRemoteWindowScreenshot}
          onShrink={handleShrink}
          onToggleAppSwitch={() => setAppSwitchOpen((current) => !current)}
          onToggleInputMode={handleToggleInputMode}
          isDesktopTarget={isDesktopDisplayTarget(state.target)}
          windowPreviewActive={Boolean(desktopCandidate.candidateTarget) || desktopCandidate.previewAll}
          displayOrientation={displayOrientation}
          onToggleWindowPreview={() => {
            const focusedTarget = desktopCandidate.getPreferredCandidateTarget();
            desktopCandidate.setPreviewAll(false);
            desktopCandidate.setCandidateTarget((current) => { if (!current && activeSessionId) void refreshActiveCatalog(activeSessionId); return current ? null : focusedTarget; });
          }}
          onLongPressWindowPreview={() => {
            const focusedTarget = desktopCandidate.getPreferredCandidateTarget();
            if (focusedTarget) desktopCandidate.handleSelectWithRemember(focusedTarget);
          }}
          onSwitchToDesktop={state.targets.some((t) => isDesktopDisplayTarget(t)) ? desktopCandidate.handleSwitchToDesktop : undefined}
          onToggleOrientation={() => handleDisplayOrientationChange(displayOrientation === 'portrait' ? 'landscape' : displayOrientation === 'landscape' ? 'follow-device' : 'portrait')} fullscreenDisplayMode={fullscreenDisplayMode} onToggleDisplayMode={handleToggleFullscreenDisplayMode} onSelectDisplayMode={handleDisplayModeChange} resizePolicy={resizePolicy} onSelectResizePolicy={handleResizePolicyChange} onSelectInputMode={(nextMode) => { setInputMode(nextMode); inputModeRef.current = nextMode; writeRemoteWindowInputMode(nextMode); }}
          bitrateTier={bitrateTier}
          fontScalePreset={fontScalePreset}
          onSelectFontScalePreset={(next) => { setFontScalePreset(next); fontScalePresetRef.current = next; writeRemoteWindowFontScalePreset(next); if (activeSessionId && sendStageControl) { const raw = String(next); sendStageControl(activeSessionId, 'remote-window-stage-font-scale-request', { requestId: `android-stage-font-${Date.now()}`, tier: raw === 'extra-large' || raw === 'xlarge' ? 'xlarge' : raw === 'large' ? 'large' : 'standard' }); } }}
          virtualMicActive={virtualMicActive}
          virtualMicPending={virtualMicPending}
          onToggleVirtualMic={onToggleVirtualMic}
          zoomScale={fullscreenViewport.scale} onToggleZoom={() => {
            if (fullscreenViewportRef.current.scale > 1.01) { settleGestureSequence(); resetFullscreenViewport(); return; }
            const rect = videoSurfaceRef.current?.getBoundingClientRect();
            handleDoubleTapZoom(rect ? rect.left + rect.width / 2 : (typeof window !== 'undefined' ? window.innerWidth / 2 : 0), rect ? rect.top + rect.height / 2 : (typeof window !== 'undefined' ? window.innerHeight / 2 : 0));
          }}
          onSelectQualityDirection={(next) => { setBitrateTier(next); writeRemoteWindowBitrateTier(next); setPlayoutPresetRef.current?.(mapRemoteWindowBitrateTierToQualityPreset(next)); commitQualitySettings({ preference: next === 'smooth' ? 'smooth' : 'quality', maxBitrateCapMbps: null, maxFrameRateFps: qualitySettings.maxFrameRateFps }); }}
          onToggleMore={() => setStreamStatusOpen((current) => !current)}
          streamDebugInfo={state.mode === 'fullscreen' ? { frameSize: receiverFrameSize, videoSize: liveDiag && liveDiag.videoWidth > 0 && liveDiag.videoHeight > 0 ? { width: liveDiag.videoWidth, height: liveDiag.videoHeight } : null, fps: lastStatsSample?.framesPerSecond ?? null, uplinkBps: null, downlinkBps: lastStatsSample?.receivedBitrateBps ?? null, targetBps: lastAck?.profile.maxBitrateBps ?? null, sample: lastStatsSample } : null}
        /> : null}
      {lockedVideoGroupContent}
      {renderProjection.showDesktopCandidatePill ? <RemoteWindowDesktopCandidatePill candidateTarget={desktopCandidate.candidateTarget} bottomPx={state.mode === 'fullscreen' ? Math.max(116, (quickBarDockRef.current?.getBoundingClientRect().height || 0) + 12) : 14} onSelectWindow={desktopCandidate.handleSelectWithRemember} onDismissCandidate={() => desktopCandidate.setCandidateTarget(null)} /> : null}
      {renderProjection.showNetworkHud ? <RemoteWindowNetworkHud transportLabel={formatRemoteWindowRouteLatency(routeLatencyFacts) || (networkQuality?.effectiveType ?? '连接监控')} streamStatusText={state.streamStatus === 'streaming' ? '已连接' : formatRemoteWindowStageLabel(state.streamStatus)} sample={lastStatsSample} targetBitrateBps={lastAck?.profile.maxBitrateBps ?? null} onClose={() => { setNetworkHudOpen(false); writeRemoteWindowNetworkHudOpen(false); }} /> : null}
      {renderProjection.showFloatingResizeHandles ? (
        <>
          <div data-testid="remote-window-resize-handle" data-no-drag="true" onPointerDown={(e) => handleFloatingResizeStart(e, 'left-bottom')} onPointerMove={handleFloatingResizeMove} onPointerUp={handleFloatingResizeEnd} onPointerCancel={handleFloatingResizeEnd} style={styles.floatingResizeHandleLeft} />
          <div data-testid="remote-window-resize-handle-right" data-no-drag="true" onPointerDown={(e) => handleFloatingResizeStart(e, 'right-bottom')} onPointerMove={handleFloatingResizeMove} onPointerUp={handleFloatingResizeEnd} onPointerCancel={handleFloatingResizeEnd} style={styles.floatingResizeHandleRight} />
        </>
      ) : null}
      {renderProjection.showBottomDock && renderStreamQuickBar ? (
        <RemoteWindowBottomDocks
          activeSessionId={activeSessionId} streamId={state.streamId} activeTarget={state.target} targets={lockedSwitchTargets}
          imeOpen={imeOpenForAspectResize} bottomInsetPx={bottomInsetPx} bottomChromeInsetPx={bottomChromeInsetPx} pasteShortcut={pasteShortcut}
          quickBarExpanded={quickBarExpanded} onToggleQuickBar={() => setQuickBarExpanded((v) => !v)}
          quickBarPillButtonRef={quickBarPill.buttonRef} quickBarPillHandlers={quickBarPill.handlers}
          suppressQuickBarPillClickRef={suppressQuickBarPillClickRef} quickBarDockRef={quickBarDockRef}
          suppressBackgroundCloseUntilRef={suppressBackgroundCloseUntilRef} onRequestKeyboard={handleRequestKeyboard}
          remoteTextInputFocusNonce={remoteTextInputFocusNonce}
          remoteTextInputBlurNonce={remoteTextInputBlurNonce}
          onSelectTarget={handleSelectTarget} onBottomOcclusionChange={setBottomDockOcclusionPx} streamDebugInfo={{ frameSize: receiverFrameSize, fps: lastStatsSample?.framesPerSecond ?? null, uplinkBps: null, downlinkBps: lastStatsSample?.receivedBitrateBps ?? null, sample: lastStatsSample }} sendInput={sendInput} onImagePaste={onImagePaste} onFileAttach={onFileAttach}
          renderStreamQuickBar={renderStreamQuickBar}
        />
      ) : null}
    </div>
  ) : null;
  const lockedContentProjection = embedded && pipActive && typeof document !== 'undefined' && document.body
    ? createPortal(lockedContent, document.body)
    : embedded && embeddedLockedPortalHost
      ? createPortal(lockedContent, embeddedLockedPortalHost)
      : lockedContent;
  // The remote close round-trip is a typed control flow: confirm first, then show the exact typed outcome. Cancel and
  // any non-`closed` outcome keep the overlay and local stream alive.
  const remoteCloseDialog = resolveRemoteWindowCloseDialogProjection(remoteCloseState, {
    onCancelConfirm: cancelRemoteClose,
    onConfirm: confirmRemoteClose,
    onExitLocal: exitFromRemoteCloseOutcome,
  });

  return (
    <>
      <RemoteWindowFloatingEntryButtons
        embedded={embedded}
        browserEntryEnabled={browserEntryEnabled}
        phase={state.phase}
        bottomInsetPx={bottomInsetPx}
        entryButtonRef={entryButtonRef}
        entryDragHandlers={entryDragHandlers}
        entryOffset={entryOffset}
        suppressEntryClickRef={suppressEntryClickRef}
        browserEntryButtonRef={browserEntryButtonRef}
        browserEntryDragHandlers={browserEntryDragHandlers}
        browserEntryOffset={browserEntryOffset}
        suppressBrowserEntryClickRef={suppressBrowserEntryClickRef}
        onOpenStreamEntry={() => handleResourceEntry('stream', handleOpenEmbeddedPicker)}
        onOpenBrowserEntry={() => handleResourceEntry('web', handleOpenBrowserPicker)}
        onExplicitClose={handleExplicitClose}
      />
      {pickerContent}
      {embedded && state.phase === 'targetLocked' ? (
        <div
          ref={embeddedLockedPortalAnchorRef}
          data-testid="remote-window-locked-portal-anchor"
          style={{ width: '100%', height: '100%', minHeight: 0 }}
        />
      ) : null}
      {lockedContentProjection}
      <ZtermDialog open={remoteCloseDialog.open} tone={remoteCloseDialog.tone} title={remoteCloseDialog.title} message={remoteCloseDialog.message} confirmLabel={remoteCloseDialog.confirmLabel} cancelLabel={remoteCloseDialog.cancelLabel} busy={remoteCloseDialog.busy} showCancel={remoteCloseDialog.showCancel} onCancel={remoteCloseDialog.onCancel} onConfirm={remoteCloseDialog.onConfirm} />
      <RemoteWindowEncoderEvictDialog onRetryAfterEvict={() => handleRetryFailedStream(false)} />
      <style>{`[data-testid="remote-window-control-strip"]::-webkit-scrollbar{display:none}@keyframes zterm-remote-window-shot-spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}@keyframes zterm-remote-window-shot-pop{from{transform:translate(-50%,-6px) scale(.96);opacity:0}to{transform:translate(-50%,0) scale(1);opacity:1}}@keyframes zterm-remote-window-shot-pulse{0%{box-shadow:0 0 0 0 color-mix(in srgb,var(--zterm-panel-accent) 28%,transparent)}70%{box-shadow:0 0 0 10px transparent}100%{box-shadow:0 0 0 0 transparent}}`}</style>
    </>
  );
});
