import {
  memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type PointerEvent as ReactPointerEvent, type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useIndependentFloatingEntryPosition, useSharedDraggableDrag, SHARED_DRAG_SUPPRESS_CLICK_MS } from './draggable-bubble-shared';
import type {
  RemoteWindowCanvasLayoutV1, RemoteWindowStreamCapabilityTelemetry, RemoteWindowInputEventPayload,
  RemoteWindowStreamQualityRequestPayload, RemoteWindowStreamQualityResultPayload, RemoteWindowStreamStartedPayload,
  RemoteWindowStreamStartedOfferV2Payload, RemoteWindowCloseResultPayload, RemoteWindowStreamPurpose,
  RemoteWindowStreamTargetManifest, RemoteWindowStreamTargetsResponsePayload, RemoteWindowBrowserUserAgent,
  RemoteWindowVideoProfile,
} from '../../lib/types';
import type { RemoteWindowControlMessage } from '../../lib/remote-window-message-runtime';
import { ZtermDialog } from './ZtermDialog';
import type { DecodedFrameCommit, RemoteWindowPlaybackBinding, RemoteWindowReceiverStartResult, RemoteWindowReceiverStartupTelemetry } from '../../lib/remote-window-receiver-runtime';
import {
  acceptRemoteWindowFocusReady, commitRemoteWindowFocusProjection, failRemoteWindowDualStreamSwitch,
  markRemoteWindowFocusUpdating, resetRemoteWindowDualStreamSwitch, type RemoteWindowDualStreamState,
} from '../../lib/remote-window-dual-stream-runtime';
import {
  applyRemoteWindowInputResultTarget,
  attachSameAppCompositeWindows,
  attachRemoteWindowStreamReceiver,
  applyRemoteWindowCaptureStarted,
  applyRemoteWindowFirstDecodedFrame,
  beginRemoteWindowStreamHandoff,
  beginRemoteWindowStreamSetup,
  closeRemoteWindowOverlay,
  commitRemoteWindowStreamHandoff,
  enterRemoteWindowFullscreen,
  failRemoteWindowStreamCleanup,
  failRemoteWindowStreamHandoff,
  failRemoteWindowStream,
  initialRemoteWindowOverlayState,
  selectRemoteWindowTargetFromCatalog,
  shouldAutoCompositeRemoteWindowTarget,
  shrinkRemoteWindowOverlay,
  type RemoteWindowStreamHandoffState,
  type RemoteWindowOverlayState,
} from '../../lib/remote-window-overlay-runtime';
import {
  applyRemoteWindowMaxFrameRate, formatRemoteWindowCaptureSummary,
  mapRemoteWindowBitrateTierToQualityPreset, resolveInitialRemoteWindowVideoProfile, resolveRemoteWindowVideoCapBps,
  readRemoteWindowResolutionScale, writeRemoteWindowResolutionScale, readRemoteWindowBitrateTier,
  writeRemoteWindowBitrateTier, resolveRemoteWindowAreaScaledProfile, readRemoteWindowVideoCodec, writeRemoteWindowVideoCodec,
  type RemoteWindowResolutionScale, type RemoteWindowBitrateTier, type RemoteWindowVideoStatsSample, type RemoteWindowVideoCodecPreference,
} from '../../lib/remote-window-video-quality';
import type { RemoteWindowQualityPreset } from '@zterm/shared';
import {
  dispatchRemoteWindowTouchInputActionsRuntime,
  type RemoteWindowTouchInputDebugEvent,
} from '../../lib/remote-window-touch-action-runtime';
import { WindowGroupLayout } from './WindowGroupLayout';
import {
  FLOATING_ENTRY_TOP_MARGIN_PX,
  FLOATING_ENTRY_VIEWPORT_MARGIN_PX,
  FLOATING_OVERLAY_MAX_WIDTH_PX,
  FLOATING_OVERLAY_MIN_WIDTH_PX,
  FLOATING_OVERLAY_TOOLBAR_ESTIMATE_PX,
  FLOATING_OVERLAY_TOP_SAFE_MARGIN_PX,
  FLOATING_OVERLAY_VIEWPORT_MARGIN_PX,
  REMOTE_WINDOW_DUAL_STREAM_SWITCH_TIMEOUT_MS,
  REMOTE_WINDOW_FLOATING_BOTTOM_BASE_PX,
  type FloatingResizeAnchor,
  type RemoteWindowInputMode,
} from './remote-window-overlay-constants';
import {
  applyNetworkPolicyToVideoProfile,
  readStoredNetworkPolicy,
} from '../../lib/mobile-ui';
import {
  readRemoteWindowInputMode,
  readRemoteWindowTouchScrollFraction,
  readRemoteWindowTouchScrollInverted,
  readRemoteWindowVideoQualitySettings,
  readStoredBrowserEntryPosition,
  readStoredEntryPosition,
  writeRemoteWindowInputMode,
  writeStoredBrowserEntryPosition,
  writeStoredEntryPosition, readRemoteWindowNetworkHudOpen, writeRemoteWindowNetworkHudOpen,
  type FloatingEntryPosition,
  type RemoteWindowTouchScrollFraction,
} from './remote-window-overlay-storage';
import { RemoteWindowDesktopCandidateLayer, RemoteWindowDesktopCandidatePill, useRemoteWindowDesktopCandidate } from './RemoteWindowDesktopCandidateLayer';
import { RemoteWindowFrozenFrameBuffer } from '../../lib/remote-window-frozen-frame-buffer';
import {
  SurfaceSize, SurfacePointerPosition, SurfacePointerGesture, FloatingOverlayResize, FloatingOverlayOffset,
  initialFullscreenDisplayMode, clampFloatingOffset, clampNumber,
  resolveFloatingOverlayClampBounds, resolveAspectRect, resolveDecoupledDisplayLayerStyles,
  resolveZoomedContentRect, resolveFloatingOverlaySizing,
  resolveStartedCaptureFrameSize, resolveRemoteWindowDisplaySourceSize, formatTargetKind,
  isDesktopDisplayTarget, isRemoteWindowInputSupported,
  getRemoteWindowAppGroupId,
  buildRemoteWindowAppTargetGroups,
  isRemoteWindowChromeTarget,
  resolveRemoteWindowCloseResult,
  resolveRemoteWindowCloseDialogProjection,
  formatRemoteWindowStageLabel,
  formatRemoteWindowRouteLatency, formatRemoteWindowSenderDegradedSuffix,
  type RemoteWindowRouteLatencyFacts, type RemoteWindowOrientationPolicy, type RemoteWindowClosePhase, type RemoteWindowPasteShortcut,
  readRemoteWindowPasteShortcut, writeRemoteWindowPasteShortcut, dispatchRemoteWindowAspectResize, triggerAutoMobileBrowserUa,
} from './remote-window-overlay-helpers';
import { styles } from './remote-window-overlay-styles';
import { AmbientButton } from '../ambient';
import { RemoteWindowDeveloperDiagnostics } from './RemoteWindowDeveloperDiagnostics';
import {
  readRemoteWindowFontScalePreset,
  resolveUnifiedStreamCanvasProfile,
  writeRemoteWindowFontScalePreset,
  type RemoteWindowFontScalePreset,
} from './remote-window-canvas-profile';
import { RemoteWindowLockedToolbar } from './RemoteWindowLockedToolbar';
import {
  RemoteWindowCompositeStrip,
  findCompositeStripTarget,
  resolveCompositeStripWindowIds,
} from './RemoteWindowCompositeStrip';
import { RemoteWindowTargetPicker } from './RemoteWindowTargetPicker';
import { RemoteWindowAppSwitch } from './RemoteWindowAppSwitch';
import { RemoteWindowBottomDocks } from './RemoteWindowBottomDocks';
import { RemoteWindowMorePanel } from './RemoteWindowMorePanel'; import { RemoteWindowNetworkHud } from './RemoteWindowNetworkHud';
import { VirtualMouseCursor, type VirtualMousePosition, type VirtualMouseTouchGesture } from './remote-window-virtual-mouse';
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
    options: { videoProfile: RemoteWindowVideoProfile; purpose?: RemoteWindowStreamPurpose; takeover?: boolean },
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
  resizeTargetWindow?: (sessionId: string, payload: Omit<RemoteWindowInputEventPayload, 'requestId'>) => string;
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
interface RemoteWindowStreamStartResult {
  streamId: string;
  purpose?: RemoteWindowStreamPurpose;
  mediaStream?: MediaStream | null;
  overviewMediaStream?: MediaStream | null;
  /** Legacy test doubles may omit V2 playback methods; real receiver V2 results always provide them. */
  bindings?: readonly RemoteWindowPlaybackBinding[];
  commitDecodedFrame?: (commit: DecodedFrameCommit) => boolean;
  replaceLaneBinding?: RemoteWindowReceiverStartResult['replaceLaneBinding'];
  started?: RemoteWindowStreamStartedPayload | RemoteWindowStreamStartedOfferV2Payload;
  startupTelemetry?: RemoteWindowReceiverStartupTelemetry;
  collectStats?: () => Promise<RemoteWindowVideoStatsSample | null>;
  setPlayoutPreset?: (preset: RemoteWindowQualityPreset) => void;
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
  const [state, setState] = useState<RemoteWindowOverlayState>(initialRemoteWindowOverlayState);
  const [floatingOffset, setFloatingOffsetState] = useState<FloatingOverlayOffset>({ x: 0, y: 0 });
  const suppressBackgroundCloseUntilRef = useRef(0);
  const [pasteShortcut, setPasteShortcut] = useState<RemoteWindowPasteShortcut>(() => readRemoteWindowPasteShortcut());
  const [resolutionScale, setResolutionScale] = useState<RemoteWindowResolutionScale>(() => readRemoteWindowResolutionScale());
  const [bitrateTier, setBitrateTier] = useState<RemoteWindowBitrateTier>(() => readRemoteWindowBitrateTier());
  const [fontScalePreset, setFontScalePreset] = useState<RemoteWindowFontScalePreset>(() => readRemoteWindowFontScalePreset());
  const fontScalePresetRef = useRef<RemoteWindowFontScalePreset>(fontScalePreset);
  const [videoCodec, setVideoCodec] = useState<RemoteWindowVideoCodecPreference>(() => readRemoteWindowVideoCodec());
  const [networkHudOpen, setNetworkHudOpen] = useState<boolean>(() => readRemoteWindowNetworkHudOpen());
  const [remoteTextInputFocusNonce, setRemoteTextInputFocusNonce] = useState(0);
  const [pipActive, setPipActive] = useState<boolean>(() => typeof window !== 'undefined' && Boolean((window as unknown as { __ztermPipActive?: boolean }).__ztermPipActive));
  const [floatingOverlayWidthPx, setFloatingOverlayWidthPxState] = useState<number | null>(null);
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
  const focusedWindowSlot = compositeLayout
    ? (compositeLayout.windows.find((w) => w.windowId === focusedWindowId) ?? compositeLayout.windows[0] ?? null)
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
  const [remoteCloseState, setRemoteCloseState] = useState<RemoteWindowClosePhase>({ phase: 'idle' });
  const remoteCloseBusyRef = useRef(false);
  const screenshotController = useRemoteWindowScreenshot({
    activeSessionId,
    requestScreenshot,
  });
  const screenshotFeedback = screenshotController.feedback;
  const screenshotBusy = screenshotController.busy;
  const [entryOffset, setEntryOffsetState] = useState<FloatingEntryPosition>(() => readStoredEntryPosition());
  const quickBarDockRef = useRef<HTMLDivElement | null>(null);
  const [bottomDockOcclusionPx, setBottomDockOcclusionPx] = useState(0);
  const pendingTakeoverRef = useRef(false);
  const floatingOffsetRef = useRef(floatingOffset);
  const floatingOverlayWidthPxRef = useRef(floatingOverlayWidthPx);
  const touchScrollFractionRef = useRef<RemoteWindowTouchScrollFraction>(touchScrollFraction);
  const touchScrollInvertedRef = useRef(touchScrollInverted);
  const entryOffsetRef = useRef(entryOffset);
  const suppressEntryClickRef = useRef(false);
  const suppressBrowserEntryClickRef = useRef(false);
  const entryButtonRef = useRef<HTMLButtonElement | null>(null);
  const floatingOverlayRef = useRef<HTMLDivElement | null>(null);
  const lockedToolbarRef = useRef<HTMLDivElement | null>(null);
  const floatingResizeRef = useRef<FloatingOverlayResize | null>(null);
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
  const quickBarSuppressed = !embedded && !pipActive && (state.phase === 'targetEnumerating' || state.phase === 'pickerOpen' || (state.phase === 'targetLocked' && state.mode === 'fullscreen'));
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
        targetTitle: input.target.videoTarget.title || input.target.videoTarget.appBundleId || null,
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
  const [quickBarExpanded, setQuickBarExpanded] = useState(true);
  const suppressQuickBarPillClickRef = useRef(false);
  const [quickBarPillOffset, setQuickBarPillOffset] = useState<FloatingEntryPosition>({ x: 14, y: 12 });
  const quickBarPill = useIndependentFloatingEntryPosition(quickBarPillOffset, setQuickBarPillOffset, () => { suppressQuickBarPillClickRef.current = true; }, () => { suppressQuickBarPillClickRef.current = true; window.setTimeout(() => { suppressQuickBarPillClickRef.current = false; }, SHARED_DRAG_SUPPRESS_CLICK_MS); });
  const browserEntry = useIndependentFloatingEntryPosition(readStoredBrowserEntryPosition(), writeStoredBrowserEntryPosition, () => { suppressBrowserEntryClickRef.current = true; }, () => { suppressBrowserEntryClickRef.current = true; window.setTimeout(() => { suppressBrowserEntryClickRef.current = false; }, SHARED_DRAG_SUPPRESS_CLICK_MS); });
  const browserEntryOffset = browserEntry.position, browserEntryButtonRef = browserEntry.buttonRef, browserEntryDragHandlers = browserEntry.handlers;
  // 浮层手柄拖拽：与文件 bubble / 浮钮同一套共享拖拽逻辑（pointer+touch 双套）
  const floatingDragInitialRef = useRef<{ left: number; top: number } | null>(null);
  const floatingDragHandlers = useSharedDraggableDrag({
    getRect: () => {
      if (state.phase !== 'targetLocked' || state.mode !== 'floating') {
        return null;
      }
      const overlay = floatingOverlayRef.current;
      if (!overlay) {
        return null;
      }
      const rect = overlay.getBoundingClientRect();
      const offset = floatingOffsetRef.current;
      floatingDragInitialRef.current = { left: rect.left - offset.x, top: rect.top - offset.y };
      return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    },
    clampPosition: (x, y, width, height) => {
      const initial = floatingDragInitialRef.current;
      if (!initial) {
        return { x: floatingOffsetRef.current.x, y: floatingOffsetRef.current.y };
      }
      const bounds = resolveFloatingOverlayClampBounds({
        viewportFallback: { width: window.innerWidth || 0, height: window.innerHeight || 0 },
        container: floatingOverlayRef.current?.parentElement?.getBoundingClientRect(),
        overlay: { width, height },
        margin: FLOATING_OVERLAY_VIEWPORT_MARGIN_PX,
        topSafeMargin: FLOATING_OVERLAY_TOP_SAFE_MARGIN_PX,
      });
      return { x: clampFloatingOffset(x, bounds.minLeft, bounds.maxLeft) - initial.left, y: clampFloatingOffset(y, bounds.minTop, bounds.maxTop) - initial.top };
    },
    onPositionChange: (position) => setFloatingOffset(position),
    onDragActive: () => {},
    onDragFinished: () => {},
  });

  // 浮钮拖拽：同一套共享逻辑
  const entryDragHandlers = useSharedDraggableDrag({
    getRect: () => {
      const button = entryButtonRef.current;
      if (!button) {
        return null;
      }
      const rect = button.getBoundingClientRect();
      return { left: rect.left, top: rect.top, width: rect.width || 44, height: rect.height || 44 };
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

  // 与文件 bubble 一致：viewport 变化时纠正浮钮位置，避免拖动后的固定 left/top 越界
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const rescueEntryPosition = () => {
      const current = entryOffsetRef.current;
      if (current.x === null || current.y === null) {
        return;
      }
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
      if (clamped.x !== current.x || clamped.y !== current.y) {
        setEntryOffset(clamped);
      }
    };
    window.addEventListener('resize', rescueEntryPosition);
    window.addEventListener('orientationchange', rescueEntryPosition);
    return () => {
      window.removeEventListener('resize', rescueEntryPosition);
      window.removeEventListener('orientationchange', rescueEntryPosition);
    };
  }, [setEntryOffset]);

  const resolveFloatingOverlayResizeBounds = useCallback((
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
  }, [bottomInsetPx]);

  const clampFloatingOverlayOffsetToViewport = useCallback(() => {
    const overlay = floatingOverlayRef.current;
    if (!overlay) {
      return;
    }
    const rect = overlay.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return;
    }
    const bounds = resolveFloatingOverlayClampBounds({
      viewportFallback: { width: window.innerWidth || rect.width, height: window.innerHeight || rect.height },
      container: overlay.parentElement?.getBoundingClientRect(),
      overlay: { width: rect.width, height: rect.height },
      margin: FLOATING_OVERLAY_VIEWPORT_MARGIN_PX,
      topSafeMargin: FLOATING_OVERLAY_TOP_SAFE_MARGIN_PX,
    });
    const clampedLeft = clampFloatingOffset(rect.left, bounds.minLeft, bounds.maxLeft);
    const clampedTop = clampFloatingOffset(rect.top, bounds.minTop, bounds.maxTop);
    if (Math.abs(clampedLeft - rect.left) < 0.5 && Math.abs(clampedTop - rect.top) < 0.5) {
      return;
    }
    setFloatingOffset({
      x: floatingOffsetRef.current.x + clampedLeft - rect.left,
      y: floatingOffsetRef.current.y + clampedTop - rect.top,
    });
  }, [setFloatingOffset]);

  useLayoutEffect(() => {
    if (state.phase !== 'targetLocked' || state.mode !== 'floating') {
      return;
    }
    clampFloatingOverlayOffsetToViewport();
  }, [
    bottomInsetPx,
    clampFloatingOverlayOffsetToViewport,
    floatingOverlayWidthPx,
    receiverFrameSize,
    state,
  ]);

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
    setRemoteCloseState({ phase: 'idle' });
    floatingResizeRef.current = null;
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
  const wasBackgroundedForSuppressRef = useRef(false);
  useEffect(() => {
    if (appForegroundActive !== false) {
      if (wasBackgroundedForSuppressRef.current && suppressBackgroundCloseUntilRef.current > 0) {
        wasBackgroundedForSuppressRef.current = false;
        const t = window.setTimeout(() => { suppressBackgroundCloseUntilRef.current = 0; }, 3000);
        return () => window.clearTimeout(t);
      }
      return undefined;
    }
    wasBackgroundedForSuppressRef.current = true;
    if (Date.now() < suppressBackgroundCloseUntilRef.current) return undefined;
    if (state.phase === 'targetLocked') {
      // Release the remote stream immediately on background (unless PiP is active)
      // so the host restores the auto-resized app window back to its original size.
      // Returning to foreground auto-recreates the stream via useRemoteWindowAutoReconnect.
      if (!pipActive && activeSessionId && state.streamId) {
        stopStream?.(activeSessionId, state.streamId);
      }
      return undefined;
    }
    if (state.phase === 'closed') return undefined;
    lastReportedBodySuppressionRef.current = false; onBodySubscriptionSuppressedChange?.(false); handleClose();
    return undefined;
  }, [activeSessionId, appForegroundActive, handleClose, onBodySubscriptionSuppressedChange, pipActive, state, stopStream]);

  const handoffPreviousInvalidatedRef = useRef<string | null>(null);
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
    activeStreamIdRef.current = null;
    if (streamInvalidation.streamId === activeCanvasStreamIdRef.current) activeCanvasStreamIdRef.current = null;
    if (streamInvalidation.streamId === activeFocusStreamIdRef.current) activeFocusStreamIdRef.current = null;
    if (streamInvalidation.streamId === pendingFocusStreamIdRef.current) pendingFocusStreamIdRef.current = null;
    collectStreamStatsRef.current = null;
    lastAutoResizedKeyRef.current = null;
    if (activeSessionId && stopStream) void Promise.resolve(stopStream(activeSessionId, streamInvalidation.streamId)).catch(() => undefined);
    resetQualityApplyState(); clearSurfacePointerState();
    setReceiverMediaStream(null); setOverviewMediaStream(null);
    setReceiverStartupTelemetry(null); setStreamCapability(null); setCanvasLayout(null);
    setState((current) => failRemoteWindowStream(current, streamInvalidation.streamId, new Error(streamInvalidation.message || 'remote window stream is no longer active')));
  }, [activeSessionId, clearSurfacePointerState, currentLockedStreamId, resetQualityApplyState, state.phase, stopStream, streamInvalidation]);

  const frozenFrameBufferRef = useRef<RemoteWindowFrozenFrameBuffer>(new RemoteWindowFrozenFrameBuffer());
  const ephemeralRecoverySmoothRef = useRef(false);
  const startSelectedTargetRef = useRef<((target: RemoteWindowStreamTargetManifest, catalogTargets: RemoteWindowStreamTargetManifest[], streamRequestEpoch: number) => void) | null>(null);
  const { handleRetryFailedStream, reconnectStatusText, silentRetryActive } = useRemoteWindowAutoReconnect({
    state, activeSessionId, sessionTransportReady, appForegroundActive: appForegroundActive !== false || pipActive,
    suppressForegroundRestartUntilRef: suppressBackgroundCloseUntilRef,
    onRetryTarget: (target, targets, opts) => { ephemeralRecoverySmoothRef.current = Boolean(opts?.ephemeralSmoothFallback); startSelectedTargetRef.current?.(target, targets, ++streamRequestEpochRef.current); },
  });
  const wasFgOrPipRef = useRef({ fg: appForegroundActive !== false, pip: pipActive });
  useEffect(() => {
    const fg = appForegroundActive !== false;
    const becameFg = fg && !wasFgOrPipRef.current.fg;
    const exitedPip = !pipActive && wasFgOrPipRef.current.pip;
    wasFgOrPipRef.current = { fg, pip: pipActive };
    if ((!becameFg && !exitedPip) || state.phase !== 'targetLocked') return;
    const videoEnded = !receiverMediaStream || (typeof receiverMediaStream.getVideoTracks === 'function' && receiverMediaStream.getVideoTracks().every((t) => t.readyState === 'ended'));
    const pickerOverlayResume = Date.now() < suppressBackgroundCloseUntilRef.current;
    if ((lockedStreamStatus === 'error' || videoEnded) && !state.streamErrorMessage?.includes('其他设备')) handleRetryFailedStream(false);
    else if (lockedStreamStatus === 'streaming') {
      if (!pickerOverlayResume) {
        rearmBoundVideoPlayback();
      }
      void videoElementRef.current?.play?.().catch(() => {});
    }
  }, [appForegroundActive, handleRetryFailedStream, lockedStreamStatus, pipActive, rearmBoundVideoPlayback, receiverMediaStream, state.phase]);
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
  // Remote destructive close is a typed control round-trip. The overlay never injects a close-window input and never
  // tears the overlay down on click; only a correlated `closed` result triggers the final local exit.
  const openRemoteCloseConfirm = useCallback(() => {
    if (state.phase !== 'targetLocked' || !currentLockedTarget) {
      return;
    }
    setRemoteCloseState({ phase: 'confirming' });
  }, [currentLockedTarget, state.phase]);
  const cancelRemoteClose = useCallback(() => {
    setRemoteCloseState((current) => (current.phase === 'closing' ? current : { phase: 'idle' }));
  }, []);
  // A non-`closed` remote outcome keeps the overlay usable: the user can retry the remote close, or take the explicit
  // local exit. Local exit stays the only path that tears the local overlay/stream down.
  const exitFromRemoteCloseOutcome = useCallback(() => {
    setRemoteCloseState({ phase: 'idle' });
    handleExplicitClose();
  }, [handleExplicitClose]);
  const confirmRemoteClose = useCallback(() => {
    if (remoteCloseBusyRef.current) {
      return;
    }
    if (state.phase !== 'targetLocked' || !currentLockedTarget || !currentLockedStreamId || !activeSessionId) {
      return;
    }
    if (!closeRemoteWindowStream) {
      setRemoteCloseState({
        phase: 'unsupported',
        message: '当前客户端未接通远端关闭通道，请使用本地退出。',
      });
      return;
    }
    remoteCloseBusyRef.current = true;
    setRemoteCloseState({ phase: 'closing' });
    const targetId = currentLockedTarget.streamTargetId;
    void Promise.resolve(closeRemoteWindowStream(activeSessionId, currentLockedStreamId, targetId))
      .then((result) => {
        const resolution = resolveRemoteWindowCloseResult(result);
        if (resolution.kind === 'closed') {
          setRemoteCloseState({ phase: 'idle' });
          handleExplicitClose();
          return;
        }
        setRemoteCloseState({ phase: resolution.phase, message: resolution.message });
      })
      .catch((error) => {
        setRemoteCloseState({
          phase: 'failed',
          message: error instanceof Error ? error.message : '远端关闭请求失败。',
        });
      })
      .finally(() => {
        remoteCloseBusyRef.current = false;
      });
  }, [
    activeSessionId,
    closeRemoteWindowStream,
    currentLockedStreamId,
    currentLockedTarget,
    handleExplicitClose,
    state.phase,
  ]);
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
  const streamDisconnectedForResize = state.phase !== 'targetLocked' || !state.streamStarted || state.streamStatus === 'error' || state.streamStatus === 'idle';
  useEffect(() => { if (state.phase !== 'targetLocked' || !state.streamId) lastAutoResizedKeyRef.current = null; }, [state.phase, state.phase === 'targetLocked' ? state.streamId : null]);
  const aspectResizeKey = state.phase === 'targetLocked' && state.streamStarted && state.mode === 'fullscreen' && !streamDisconnectedForResize ? `${state.streamId}:${state.mode}:${state.target.streamTargetId}:font-${fontScalePreset}` : '';
  const imeOpenForAspectResize = Math.max(0, Math.round(bottomInsetPx)) > Math.max(0, Math.round(bottomChromeInsetPx));
  const unkeyboardedFullscreenHeightRef = useRef<number | null>(null);
  if (state.phase === 'targetLocked' && state.mode === 'fullscreen' && !imeOpenForAspectResize && typeof window !== 'undefined' && window.innerHeight > 0) {
    unkeyboardedFullscreenHeightRef.current = window.innerHeight;
  }
  useEffect(() => {
    if (!aspectResizeKey || !baseSurfaceSize || imeOpenForAspectResize || resizePolicy === 'preserve-remote') {
      return undefined;
    }
    if (state.phase !== 'targetLocked' || !state.streamId || !activeSessionId || !resizeTargetWindow) {
      return undefined;
    }
    if (state.target.videoTarget.kind !== 'app-window' || isDesktopDisplayTarget(state.target)) {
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
  }, [activeSessionId, aspectResizeKey, baseSurfaceSize, fontScalePreset, imeOpenForAspectResize, resizePolicy, resizeTargetWindow, state]);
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

  const updateFloatingResizeFromPointer = useCallback((pointerId: number, clientX: number, clientY: number) => {
    const resize = floatingResizeRef.current;
    if (!resize || resize.pointerId !== pointerId) {
      return false;
    }
    const horizontalDelta = resize.anchor === 'right-bottom'
      ? clientX - resize.startClientX
      : resize.startClientX - clientX;
    const verticalDelta = (clientY - resize.startClientY) * resize.aspectRatio;
    const widthDelta = Math.abs(verticalDelta) > Math.abs(horizontalDelta)
      ? verticalDelta
      : horizontalDelta;
    const nextWidth = Math.round(clampNumber(
      resize.startWidth + widthDelta,
      resize.minWidth,
      resize.maxWidth,
    ));
    setFloatingOverlayWidthPx(nextWidth);
    if (resize.anchor === 'right-bottom') {
      setFloatingOffset({
        ...resize.startOffset,
        x: resize.startOffset.x + nextWidth - resize.startWidth,
      });
    }
    return true;
  }, [setFloatingOffset, setFloatingOverlayWidthPx]);

  const finishFloatingResize = useCallback((pointerId: number) => {
    const resize = floatingResizeRef.current;
    if (!resize || resize.pointerId !== pointerId) {
      return false;
    }
    floatingResizeRef.current = null;
    try {
      resize.captureElement?.releasePointerCapture?.(pointerId);
    } catch (error) {
      console.warn('[RemoteWindowOverlay] remote window overlay resize pointer release failed:', error);
    }
    return true;
  }, []);

  const handleFloatingResizeStart = useCallback((event: ReactPointerEvent<HTMLDivElement>, anchor: FloatingResizeAnchor) => {
    if (
      state.phase !== 'targetLocked'
      || state.mode !== 'floating'
      || (event.pointerType === 'mouse' && event.button !== 0)
    ) {
      return;
    }
    const overlay = floatingOverlayRef.current;
    if (!overlay) {
      return;
    }
    const rect = overlay.getBoundingClientRect();
    const displaySourceSize = resolveRemoteWindowDisplaySourceSize(state.target, receiverFrameSize, focusedWindowSlotRef.current);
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
  }, [receiverFrameSize, resolveFloatingOverlayResizeBounds, state]);

  const handleFloatingResizeMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!updateFloatingResizeFromPointer(event.pointerId, event.clientX, event.clientY)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }, [updateFloatingResizeFromPointer]);

  const handleFloatingResizeEnd = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!finishFloatingResize(event.pointerId)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }, [finishFloatingResize]);

  useEffect(() => {
    const handlePointerMove = (event: PointerEvent) => {
      if (updateFloatingResizeFromPointer(event.pointerId, event.clientX, event.clientY)) {
        event.preventDefault();
      }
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
  }, [
    finishFloatingResize,
    updateFloatingResizeFromPointer,
  ]);
  const handleCanvasProjectionError = useCallback((message: string) => {
    const streamId = activeStreamIdRef.current;
    if (!streamId) return;
    activeStreamIdRef.current = null; activeCanvasStreamIdRef.current = null;
    activeFocusStreamIdRef.current = null; pendingFocusStreamIdRef.current = null;
    collectStreamStatsRef.current = null; lastAutoResizedKeyRef.current = null;
    resetQualityApplyState();
    setReceiverMediaStream(null); setOverviewMediaStream(null);
    setReceiverStartupTelemetry(null); setStreamCapability(null); setCanvasLayout(null);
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
    activeSessionId,
    resetQualityApplyState,
    stopStream,
    updateReceiverVideoVisibility,
  ]);
  handleCanvasProjectionErrorRef.current = handleCanvasProjectionError;
  useEffect(() => {
    if (lastReportedQuickBarSuppressionRef.current === quickBarSuppressed) {
      return;
    }
    lastReportedQuickBarSuppressionRef.current = quickBarSuppressed;
    onOpenStateChange?.(quickBarSuppressed);
  }, [onOpenStateChange, quickBarSuppressed]);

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
    thumbnailCanvasRefs: compositeThumbCanvasRefs,
    subscribeDecodedFrame,
    onProjectionError: handleCanvasProjectionError,
  });

  useEffect(() => {
    if (lastReportedBodySuppressionRef.current === bodySubscriptionSuppressed) {
      return;
    }
    lastReportedBodySuppressionRef.current = bodySubscriptionSuppressed;
    onBodySubscriptionSuppressedChange?.(bodySubscriptionSuppressed);
  }, [bodySubscriptionSuppressed, onBodySubscriptionSuppressedChange]);

  useEffect(() => {
    if (lastReportedInputContextKeyRef.current === inputContextKey) {
      return;
    }
    lastReportedInputContextKeyRef.current = inputContextKey;
    onInputContextChange?.(inputContext);
  }, [inputContext, inputContextKey, onInputContextChange]);

  useEffect(() => {
    if (!onRemoteWindowMessage) {
      return undefined;
    }
    return onRemoteWindowMessage((msg) => {
      if (msg.type === 'remote-window-error') {
        // Daemon focus-update rejection (stale / invalid / unsupported) must
        // explicitly end the in-flight switch instead of waiting for the 3s
        // timeout; otherwise the overlay hangs in focus-updating.
        if (msg.payload?.streamId && msg.payload.streamId !== activeStreamIdRef.current) {
          return;
        }
        setDualStreamSwitch((current) => {
          if (current.phase === 'idle' || current.phase === 'focus-committed') {
            return current;
          }
          return failRemoteWindowDualStreamSwitch(
            current,
            msg.payload?.message || 'Remote window focus update rejected',
          );
        });
        return;
      }
      if (msg.type === 'remote-window-stream-focus-result') {
        if (msg.payload.streamId !== activeStreamIdRef.current) {
          return;
        }
        setDualStreamSwitch((current) => {
          const matchesCurrentSwitch = msg.payload.revision === current.revision
            && msg.payload.targetId === current.pendingTargetId
            && msg.payload.streamId === current.focusStreamId;
          if (!matchesCurrentSwitch) {
            return current;
          }
          if (msg.payload.phase === 'accepted') {
            return markRemoteWindowFocusUpdating(current);
          }
          if (msg.payload.phase === 'error') {
            return failRemoteWindowDualStreamSwitch(
              current,
              msg.payload.message || 'Remote window focus update failed',
            );
          }
          if (msg.payload.phase === 'ready') {
            return commitRemoteWindowFocusProjection(
              acceptRemoteWindowFocusReady(current, msg.payload),
            );
          }
          return current;
        });
        return;
      }
      if (msg.type === 'remote-window-stream-status') {
        if (msg.payload.streamId !== activeStreamIdRef.current) {
          return;
        }
        if (msg.payload.phase === 'stopped') {
          const stoppedStreamId = activeStreamIdRef.current;
          if (!stoppedStreamId) {
            return;
          }
          activeStreamIdRef.current = null;
          if (stoppedStreamId === activeCanvasStreamIdRef.current) {
            activeCanvasStreamIdRef.current = null;
          }
          if (stoppedStreamId === activeFocusStreamIdRef.current) {
            activeFocusStreamIdRef.current = null;
          }
          if (stoppedStreamId === pendingFocusStreamIdRef.current) {
            pendingFocusStreamIdRef.current = null;
          }
          collectStreamStatsRef.current = null;
          resetQualityApplyState();
          clearSurfacePointerState();
          setReceiverMediaStream(null);
          setOverviewMediaStream(null);
          setReceiverFrameSize(null);
          setReceiverStartupTelemetry(null);
          setStreamCapability(null);
          setCanvasLayout(null);
          setState((current) => failRemoteWindowStream(current, stoppedStreamId, new Error(msg.payload.message?.includes('remote_window_takeover') ? '当前远程窗口已被其他设备接替' : (msg.payload.message || 'remote window stream stopped'))));
          return;
        }
        if (msg.payload.stage === 'capability-verified' && msg.payload.capability) {
          setStreamCapability(msg.payload.capability);
        }
        // The daemon's capture-started event is the only truth for "data is
        // flowing on the wire". A UI timer must not infer this stage.
        if (msg.payload.stage === 'capture-started') {
          setState((current) => applyRemoteWindowCaptureStarted(
            current,
            msg.payload.streamId,
          ));
        }
        if (msg.payload.canvasLayout) {
          setCanvasLayout((current) => (
            !current || msg.payload.canvasLayout!.layoutGeneration > current.layoutGeneration
              ? msg.payload.canvasLayout!
              : current
          ));
        }
        return;
      }
      if (msg.type !== 'remote-window-input-ack' || msg.control.accepted !== true) {
        return;
      }
      if (msg.payload.streamId !== activeStreamIdRef.current) {
        return;
      }
      if (msg.payload.textInputFocused === true) {
        setRemoteTextInputFocusNonce((n) => n + 1);
      }
      if (msg.payload.capture) {
        setReceiverFrameSize({
          width: msg.payload.capture.frameWidth,
          height: msg.payload.capture.frameHeight,
        });
        // A remote window resize changes source geometry, not the user's
        // local zoom intent. The viewport owner clamps the existing scale
        // against the new frame on the next layout pass; resetting here
        // snaps an active zoom gesture back to fill.
      }
      if (msg.payload.target) {
        const targetSessionId = activeSessionId?.trim() || '';
        if (targetSessionId) {
          rememberRemoteWindowCatalogTarget(
            targetSessionId,
            msg.payload.target as RemoteWindowStreamTargetManifest,
          );
        }
        setState((current) => applyRemoteWindowInputResultTarget(
          current,
          msg.payload.streamId,
          msg.payload.targetId,
          msg.payload.target as RemoteWindowStreamTargetManifest,
        ));
      }
    });
  }, [activeSessionId, clearSurfacePointerState, onRemoteWindowMessage, rememberRemoteWindowCatalogTarget]);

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
  }, []);

  useEffect(() => { triggerAutoMobileBrowserUa({ activeSessionId, state, lastStreamIdRef: lastAutoBrowserUaStreamIdRef, setBrowserUserAgentRequest, setBrowserUserAgent, setBrowserUserAgentStatus, setBrowserUserAgentError }); }, [activeSessionId, setBrowserUserAgentRequest, state]);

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
  }, [activeSessionId, setBrowserUserAgentRequest, state]);

  const startSelectedTarget = useCallback((target: RemoteWindowStreamTargetManifest, catalogTargets: RemoteWindowStreamTargetManifest[], streamRequestEpoch: number) => {
    const takeover = pendingTakeoverRef.current;
    pendingTakeoverRef.current = false;
    const effectiveTarget = updateFocus && shouldAutoCompositeRemoteWindowTarget(target)
      ? attachSameAppCompositeWindows(target, catalogTargets)
      : target;
    const previousStreamId = state.phase === 'targetLocked' && state.streamStarted ? state.streamId || null : null;
    const previousHadStream = Boolean(previousStreamId);
    const previousVideoWasVisible = previousHadStream
      ? handoffVideoVisibilityRef.current ?? videoHasPlayedRef.current
      : videoHasPlayedRef.current;
    const sameTargetRetry = state.phase === 'targetLocked' && state.target.streamTargetId === target.streamTargetId;
    const visibleViewportW = baseSurfaceSize && baseSurfaceSize.width > 120
      ? baseSurfaceSize.width
      : (typeof window !== 'undefined' ? window.innerWidth : 412);
    const estimatedBottomChromePx = bottomDockOcclusionPx > 0
      ? bottomDockOcclusionPx
      : (quickBarExpanded ? 168 : 48);
    const visibleViewportH = baseSurfaceSize && baseSurfaceSize.height > 120
      ? baseSurfaceSize.height
      : Math.max(320, (typeof window !== 'undefined' ? window.innerHeight : 860) - 56 - estimatedBottomChromePx);
    const unifiedCanvas = resolveUnifiedStreamCanvasProfile({
      viewportWidthCss: visibleViewportW,
      viewportHeightCss: visibleViewportH,
      preset: fontScalePresetRef.current,
      displayBounds: effectiveTarget.capture?.displayBoundsTopLeftPx ?? null,
    });
    const selectEffectiveTarget = (current: RemoteWindowOverlayState) => selectRemoteWindowTargetFromCatalog(
      current, effectiveTarget, catalogTargets, embedded && !embeddedFullscreen ? 'floating' : 'fullscreen',
    );
    const targetSessionId = activeSessionId?.trim() || '';

    // Unified-canvas hot-swap fast path: only for switching windows within the same
    // app (same bundle ID, never crossing desktop <-> app or across different apps where
    // SCStream filter kind or shared desktop encoder ownership differs).
    const sameAppWindowSwitch =
      state.phase === 'targetLocked'
      && !isDesktopDisplayTarget(state.target)
      && !isDesktopDisplayTarget(effectiveTarget)
      && Boolean(state.target.videoTarget.appBundleId?.trim())
      && state.target.videoTarget.appBundleId === effectiveTarget.videoTarget.appBundleId;
    if (
      previousStreamId
      && updateFocus
      && targetSessionId
      && !sameTargetRetry
      && !takeover
      && previousVideoWasVisible
      && sameAppWindowSwitch
      && state.phase === 'targetLocked'
      && state.streamStatus === 'streaming'
    ) {
      setAppSwitchOpen(false);
      resetCatalog();
      screenshotController.reset();
      resetFullscreenViewport();
      activeStreamIdRef.current = previousStreamId;
      activeFocusStreamIdRef.current = previousStreamId;
      updateFocus(targetSessionId, previousStreamId, effectiveTarget);
      if (resizeTargetWindow && !isDesktopDisplayTarget(effectiveTarget)) {
        try {
          resizeTargetWindow(targetSessionId, {
            streamId: previousStreamId,
            targetId: effectiveTarget.streamTargetId,
            event: {
              kind: 'window-resize',
              width: unifiedCanvas.logicalWindowWidth,
              height: unifiedCanvas.logicalWindowHeight,
            },
          });
        } catch {
          // Best-effort logical aspect resize; capture filter still fits locked canvas.
        }
      }
      setState((current) => {
        const next = selectEffectiveTarget(current);
        if (next.phase !== 'targetLocked') return next;
        return {
          ...next,
          streamId: previousStreamId,
          streamStarted: true,
          streamStatus: 'streaming',
          streamError: null,
        };
      });
      return;
    }

    invalidatePlayback();
    setAppSwitchOpen(false);
    resetCatalog();
    if (!previousHadStream) {
      setFloatingOffset({ x: 0, y: 0 });
      setFloatingOverlayWidthPx(null);
      resetQualityApplyState();
      screenshotController.reset();
      if (!sameTargetRetry) {
        resetFullscreenViewport();
      }
      setReceiverMediaStream(null);
      setOverviewMediaStream(null);
      if (!sameTargetRetry) setReceiverFrameSize(null);
      setReceiverStartupTelemetry(null);
      setStreamCapability(null);
    }
    // Keep the browser video placeholder hidden until this receiver has a real frame.
    updateReceiverVideoVisibility(false);
    const selectedSettings = readRemoteWindowVideoQualitySettings(target);
    const effectivePreference = ephemeralRecoverySmoothRef.current ? 'smooth' : selectedSettings.preference;
    const areaScaled = selectedSettings.maxBitrateCapMbps === null
      ? resolveRemoteWindowAreaScaledProfile({ target: effectiveTarget, resolutionScale, bitrateTier, maxFrameRateFps: selectedSettings.maxFrameRateFps })
      : null;
    const baseVideoProfile = applyRemoteWindowMaxFrameRate(
      resolveInitialRemoteWindowVideoProfile(
        ephemeralRecoverySmoothRef.current ? 'smooth' : (areaScaled ? areaScaled.preference : effectivePreference),
        networkQuality,
        false,
        {
          target: effectiveTarget,
          ...(selectedSettings.maxBitrateCapMbps === null
            ? {}
            : { maxBitrateCapBps: resolveRemoteWindowVideoCapBps(selectedSettings.maxBitrateCapMbps) ?? undefined }),
        },
      ),
      selectedSettings.maxFrameRateFps,
    );
    const videoProfile = applyNetworkPolicyToVideoProfile({
      ...(areaScaled ? { ...baseVideoProfile, maxBitrateBps: areaScaled.maxBitrateBps } : baseVideoProfile),
      maxCaptureWidth: unifiedCanvas.canvasWidth,
      maxCaptureHeight: unifiedCanvas.canvasHeight,
    }, readStoredNetworkPolicy());

    if (!startStream) {
      setState(selectEffectiveTarget);
      return;
    }

    const requestSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const focusStreamId = `rw-stream-focus-${requestSuffix}`;
    pendingFocusStreamIdRef.current = focusStreamId;
    const previousCanvasStreamId = activeCanvasStreamIdRef.current;
    const previousFocusStreamId = activeFocusStreamIdRef.current;
    const startingState = (current: RemoteWindowOverlayState) => beginRemoteWindowStreamSetup(
      selectEffectiveTarget(current),
      focusStreamId,
    );
    const stopStaleStream = (streamIdToStop: string, replacementStreamId: string) => {
      if (!stopStream || streamIdToStop === replacementStreamId) {
        return;
      }
      void Promise.resolve(stopStream(targetSessionId, streamIdToStop)).catch((error) => {
        setState((current) => failRemoteWindowStreamCleanup(
          current,
          streamIdToStop,
          replacementStreamId,
          error,
        ));
      });
    };
    const stopInactiveStartedStream = (streamIdToStop: string) => {
      stopStaleStream(streamIdToStop, activeStreamIdRef.current || '');
    };

    if (!targetSessionId) {
      if (pendingFocusStreamIdRef.current === focusStreamId) {
        pendingFocusStreamIdRef.current = null;
      }
      const error = new Error('当前没有可用的 daemon session');
      if (previousStreamId) {
        const handoff: RemoteWindowStreamHandoffState = {
          epoch: ++handoffEpochRef.current,
          previousStreamId,
          pendingStreamId: focusStreamId,
          acceptedStreamIds: [focusStreamId],
          targetId: target.streamTargetId,
          status: 'starting',
        };
        setState((current) => failRemoteWindowStreamHandoff(
          beginRemoteWindowStreamHandoff(current, handoff),
          handoff,
          error,
        ));
        restoreRetainedReceiverPlayback(previousVideoWasVisible);
        handoffVideoVisibilityRef.current = null;
      } else {
        activeStreamIdRef.current = focusStreamId;
        setState((current) => failRemoteWindowStream(startingState(current), focusStreamId, error));
      }
      return;
    }

    const handoff = previousStreamId
      ? {
          epoch: ++handoffEpochRef.current,
          previousStreamId,
          pendingStreamId: focusStreamId,
          acceptedStreamIds: [focusStreamId],
          targetId: target.streamTargetId,
          status: 'starting' as const,
        }
      : null;
    if (handoff) {
      handoffPreviousInvalidatedRef.current = null;
      handoffVideoVisibilityRef.current = previousVideoWasVisible;
      activeHandoffRef.current = handoff;
      setState((current) => beginRemoteWindowStreamHandoff(current, handoff));
    } else {
      activeStreamIdRef.current = focusStreamId;
      activeCanvasStreamIdRef.current = null;
      activeFocusStreamIdRef.current = null;
      resetQualityApplyState();
      setState(startingState);
    }
    // 单连接双 transceiver：receiver/runtime 在 target.compositeWindows 非空时
    // 自动在同一 peerConnection 加第二个 video transceiver（stream id='overview'），
    // daemon 看到 composite target 会同步开 overview capture。overviewMediaStream 用于
    // 缩略图 drawImage + 切换瞬间主画面低清占位（同连接双流不进 canvas 预览流饿死 focus 路径）。
    setPlaybackBindingsByLane(new Map());
    setReceiverDecodedCommit(null);
    void startStream(targetSessionId, effectiveTarget, focusStreamId, {
      videoProfile,
      purpose: 'focus',
      ...(takeover ? { takeover: true } : {}),
    })
      .then((focusResult) => {
        const committedResult = focusResult;
        const committedStreamId = focusResult?.streamId ?? '';
        if (pendingFocusStreamIdRef.current === focusStreamId) {
          pendingFocusStreamIdRef.current = null;
        }
        if (handoff) {
          if (
            activeHandoffRef.current?.epoch !== handoff.epoch
            || activeHandoffRef.current.pendingStreamId !== handoff.pendingStreamId
          ) {
            if (focusResult) {
              stopInactiveStartedStream(focusResult.streamId);
            }
            return;
          }
          activeHandoffRef.current = null;
          handoffVideoVisibilityRef.current = null;
          activeStreamIdRef.current = committedStreamId;
          activeCanvasStreamIdRef.current = null;
          activeFocusStreamIdRef.current = focusResult?.streamId || null;
          resetQualityApplyState();
          screenshotController.reset();
          resetFullscreenViewport();
          setState((current) => commitRemoteWindowStreamHandoff(current, handoff, committedStreamId, effectiveTarget, catalogTargets));
        } else {
          if (
            streamRequestEpochRef.current !== streamRequestEpoch
            || (
              focusResult
              && pendingFocusStreamIdRef.current !== null
              && pendingFocusStreamIdRef.current !== focusResult.streamId
            )
          ) {
            if (focusResult) {
              stopInactiveStartedStream(focusResult.streamId);
            }
            return;
          }
          activeStreamIdRef.current = committedStreamId;
          activeCanvasStreamIdRef.current = null;
          activeFocusStreamIdRef.current = focusResult?.streamId || null;
          resetQualityApplyState();
          setState((current) => attachRemoteWindowStreamReceiver(
            beginRemoteWindowStreamSetup(current, focusResult.streamId),
            focusResult.streamId,
          ));
        }
        if (activeStreamIdRef.current === committedStreamId) {
          // 同一批次同步隐藏 video：srcObject 切换瞬间 video 内容会清空，
          // 不等 useEffect 再隐藏（否则有一帧 video 空白露出来 = 黑屏闪一下）
          updateReceiverVideoVisibility(false);
          setReceiverMediaStream(committedResult.mediaStream || null);
          setOverviewMediaStream(committedResult.overviewMediaStream || null);
          const playbackBindings = Array.isArray(committedResult.bindings) ? committedResult.bindings : [];
          setPlaybackBindingsByLane(new Map(playbackBindings
            .filter((binding) => binding.mediaStream === committedResult.mediaStream || binding.mediaStream === committedResult.overviewMediaStream)
            .map((binding) => [binding.lane, binding] as const)));
          // React setState(fn) is an updater: passing commitDecodedFrame directly
          // calls it with previous state (null) -> TypeError reading 'frameId'.
          setReceiverDecodedCommit(() => (
            typeof committedResult.commitDecodedFrame === 'function'
              ? committedResult.commitDecodedFrame
              : null
          ));
          setReceiverFrameSize(resolveStartedCaptureFrameSize(committedResult.started));
          setReceiverStartupTelemetry(committedResult.startupTelemetry ?? null);
          setCanvasLayout(committedResult.started?.canvasLayout ?? null);
          collectStreamStatsRef.current = typeof committedResult.collectStats === 'function' ? committedResult.collectStats : null;
          setPlayoutPresetRef.current = typeof committedResult.setPlayoutPreset === 'function' ? committedResult.setPlayoutPreset : null;
        }
        if (handoff) {
          stopStaleStream(handoff.previousStreamId, committedStreamId);
          if (previousCanvasStreamId) {
            stopStaleStream(previousCanvasStreamId, committedStreamId);
          }
          if (previousFocusStreamId) {
            stopStaleStream(previousFocusStreamId, committedStreamId);
          }
        }
      })
      .catch((error) => {
        if (handoff) {
          if (
            activeHandoffRef.current?.epoch === handoff.epoch
            && activeHandoffRef.current.pendingStreamId === handoff.pendingStreamId
          ) {
            activeHandoffRef.current = null;
            handoffVideoVisibilityRef.current = null;
            if (pendingFocusStreamIdRef.current === focusStreamId) {
              pendingFocusStreamIdRef.current = null;
            }
            const previousWasInvalidated = handoffPreviousInvalidatedRef.current === handoff.previousStreamId;
            handoffPreviousInvalidatedRef.current = null;
            if (previousWasInvalidated) {
              // The server already closed previousStreamId for this slot_key;
              // do not restore a dead previous stream or the overlay gets stuck at 0.00M.
              activeStreamIdRef.current = focusStreamId;
              activeCanvasStreamIdRef.current = null;
              activeFocusStreamIdRef.current = null;
              setReceiverMediaStream(null);
              setOverviewMediaStream(null);
              updateReceiverVideoVisibility(false);
              collectStreamStatsRef.current = null;
              resetQualityApplyState();
              setState((current) => failRemoteWindowStream(
                beginRemoteWindowStreamSetup(
                  selectEffectiveTarget(current),
                  focusStreamId,
                ),
                focusStreamId,
                error,
              ));
            } else {
              activeStreamIdRef.current = handoff.previousStreamId;
              restoreRetainedReceiverPlayback(previousVideoWasVisible);
              setState((current) => failRemoteWindowStreamHandoff(current, handoff, error));
            }
          }
          return;
        }
        setReceiverMediaStream(null);
        setOverviewMediaStream(null);
        setReceiverFrameSize(null);
        setReceiverStartupTelemetry(null);
        setStreamCapability(null);
        updateReceiverVideoVisibility(false);
        collectStreamStatsRef.current = null;
        setPlayoutPresetRef.current = null;
        resetQualityApplyState();
        activeCanvasStreamIdRef.current = null;
        activeFocusStreamIdRef.current = null;
        if (pendingFocusStreamIdRef.current === focusStreamId) {
          pendingFocusStreamIdRef.current = null;
        }
        if (error instanceof Error && error.name === 'remote_window_stream_occupied' && !takeover) { pendingTakeoverRef.current = true; window.setTimeout(() => startSelectedTarget(effectiveTarget, catalogTargets, streamRequestEpoch), 250); return; }
        setState((current) => failRemoteWindowStream(startingState(current), focusStreamId, error));
      });
  }, [
    activeSessionId,
    browserPickerOpen,
    invalidatePlayback,
    networkQuality,
    qualitySettings,
    resetCatalog,
    resetQualityApplyState,
    resetFullscreenViewport,
    setFloatingOffset,
    setFloatingOverlayWidthPx,
    setFullscreenDisplayMode,
    startStream,
    state,
    stopStream,
    restoreRetainedReceiverPlayback,
    updateReceiverVideoVisibility,
  ]);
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
      <div data-testid="remote-window-connecting-overlay" style={{ position: 'fixed', inset: 0, zIndex: 92, display: 'grid', placeItems: 'center', background: 'rgba(5, 9, 15, 0.88)', color: '#f3f6fb', padding: 20 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'center', maxWidth: 320, textAlign: 'center' }}>
          <div data-testid={state.phase === 'targetEnumerating' ? 'remote-window-picker-loading' : 'remote-window-picker-error'} style={{ fontSize: 15, fontWeight: 700 }}>{state.phase === 'targetEnumerating' ? '正在连接桌面串流…' : state.errorMessage || '暂无可用桌面目标'}</div>
          <div style={{ display: 'flex', gap: 10 }}>
            {state.phase === 'pickerOpen' ? <AmbientButton type="button" onClick={handleOpenPicker} style={styles.headerButton}>重试</AmbientButton> : null}
            <AmbientButton type="button" aria-label="关闭远程窗口选择" onClick={handleExplicitClose} style={styles.headerButton}>关闭</AmbientButton>
          </div>
        </div>
      </div>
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
  const embeddedFloatingProjection = embedded && state.phase === 'targetLocked' && state.mode === 'floating';
  const embeddedProjectionStyle = embeddedFloatingProjection && lockedSurfaceLayout
    ? { position: 'absolute' as const, left: lockedSurfaceLayout.content.left, top: lockedSurfaceLayout.content.top, width: lockedSurfaceLayout.content.width, height: lockedSurfaceLayout.content.height }
    : null;
  const { panLayerStyle, zoomLayerStyle, videoContentStyle } = resolveDecoupledDisplayLayerStyles({
    fullscreenActive: state.phase === 'targetLocked' && state.mode === 'fullscreen',
    embeddedFloatingProjection,
    baseRect: lockedBaseRect,
    viewport: fullscreenViewport,
    fallbackStyle: styles.videoContentFallback,
    frameStyle: styles.videoContentFrame,
  });

  // 组合推流：焦点窗口（主画面裁切放大）。双流（有 overview）时主画面直接显示
  // focus 流（高码率单窗口全分辨率），不做画布 CSS 裁切
  const focusedVideoStyle = compositeLayout && focusedWindowSlot && lockedSurfaceLayout && !overviewMediaStream
    ? (() => {
        const scale = Math.min(
          Math.max(1, lockedSurfaceLayout.content.width) / Math.max(1, focusedWindowSlot.width),
          Math.max(1, lockedSurfaceLayout.content.height) / Math.max(1, focusedWindowSlot.height),
        );
        // 绝对定位：video 元素（画布×scale）相对 content 容器偏移，让焦点窗口区域
        // 精确对齐容器左/上边缘（grid 居中 + margin 会导致焦点窗口区域偏移造成留白）
        return {
          position: 'absolute' as const,
          left: -focusedWindowSlot.offsetX * scale,
          top: -focusedWindowSlot.offsetY * scale,
          width: compositeLayout.canvasWidth * scale,
          height: compositeLayout.canvasHeight * scale,
          maxWidth: 'none',
          maxHeight: 'none',
        };
      })()
    : null;
  const overviewCropVisible = Boolean(
    overviewMediaStream
    && compositeLayout
    && focusedWindowSlot
    && dualStreamSwitch.phase === 'overview-crop-visible',
  );

  const frozenTargetKey = state.phase === 'targetLocked' ? state.target.streamTargetId : '';
  useEffect(() => {
    if (frozenTargetKey && focusDisplayCanvasRef.current && receiverFrameSize && videoHasPlayed) frozenFrameBufferRef.current.captureFromCanvas(frozenTargetKey, focusDisplayCanvasRef.current, receiverFrameSize.width, receiverFrameSize.height);
  }, [frozenTargetKey, receiverFrameSize, videoHasPlayed]);
  const frozenFrameAvailable = Boolean(frozenTargetKey && frozenFrameBufferRef.current.hasFrame(frozenTargetKey));
  useEffect(() => {
    if (frozenFrameAvailable && focusDisplayCanvasRef.current && !videoHasPlayed) frozenFrameBufferRef.current.paintToCanvas(frozenTargetKey, focusDisplayCanvasRef.current);
  }, [frozenFrameAvailable, frozenTargetKey, videoHasPlayed]);
  const lockedVideoContent = state.phase === 'targetLocked' ? (
    <RemoteWindowVideoContent
      streamStarted={state.streamStarted} streamStatus={state.streamStatus} streamErrorMessage={state.streamErrorMessage}
      reconnectStatusText={reconnectStatusText} frozenFrameAvailable={frozenFrameAvailable} silentRetryActive={silentRetryActive}
      onRetryStream={() => handleRetryFailedStream(true)}
      target={state.target}
      receiverAttached={Boolean(receiverMediaStream)}
      audioEnabled={audioEnabled}
      overviewCropVisible={overviewCropVisible}
      videoHasPlayed={videoHasPlayed}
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

  const lockedDisplaySourceSize = state.phase === 'targetLocked'
    ? resolveRemoteWindowDisplaySourceSize(state.target, receiverFrameSize, focusedWindowSlotRef.current)
    : null;
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onPipChange = (e: Event) => setPipActive(Boolean((e as CustomEvent<{ active?: boolean }>).detail?.active));
    window.addEventListener('zterm-pip-change', onPipChange);
    return () => window.removeEventListener('zterm-pip-change', onPipChange);
  }, []);
  useEffect(() => {
    const pip = (window as unknown as { Capacitor?: { Plugins?: { RemoteWindowPip?: { setPipEligible?: (o: { enabled: boolean; width?: number; height?: number }) => Promise<void> } } } }).Capacitor?.Plugins?.RemoteWindowPip;
    if (pip?.setPipEligible) void pip.setPipEligible({ enabled: state.phase === 'targetLocked' && state.streamStarted, width: lockedDisplaySourceSize?.width ?? 16, height: lockedDisplaySourceSize?.height ?? 9 }).catch(() => {});
  }, [lockedDisplaySourceSize?.height, lockedDisplaySourceSize?.width, state.phase, state.phase === 'targetLocked' ? state.streamStarted : false]);
  const lockedSwitchTargets = useMemo(() => {
    if (state.phase !== 'targetLocked') {
      return [] as RemoteWindowStreamTargetManifest[];
    }
    return state.targets.some((target) => target.streamTargetId === state.target.streamTargetId)
      ? state.targets
      : [state.target, ...state.targets];
  }, [state]);

  const floatingVideoHeightPx = lockedDisplaySourceSize && floatingOverlayWidthPx
    ? Math.round(floatingOverlayWidthPx / Math.max(0.2, Math.min(5, lockedDisplaySourceSize.width / Math.max(1, lockedDisplaySourceSize.height))))
    : null;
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
  }, [imeOpenForAspectResize, bottomInsetPx, resetFullscreenViewport]);
  const fullscreenOverlayStyle = imeOpenForAspectResize && unkeyboardedFullscreenHeightRef.current
    ? { ...styles.fullscreenOverlay, top: 0, bottom: 'auto', height: `${unkeyboardedFullscreenHeightRef.current}px`, paddingBottom: `${overlayPaddingBottomPx}px` }
    : { ...styles.fullscreenOverlay, paddingBottom: `${overlayPaddingBottomPx}px` };
  const floatingAspectRatio = (() => {
    const srcW = Math.max(1, Math.round(lockedDisplaySourceSize?.width ?? 16));
    const srcH = Math.max(1, Math.round(lockedDisplaySourceSize?.height ?? 10));
    if (srcW / srcH < 0.5) {
      return `${srcW} / ${Math.max(1, Math.round(srcW / 0.5))}`;
    }
    return `${srcW} / ${srcH}`;
  })();
  const floatingMaxHeightExpr = bottomInsetPx > 0
    ? `min(52vh, max(160px, calc(100vh - ${Math.round(bottomInsetPx + 140)}px)))`
    : 'min(52vh, 420px)';
  const videoSurfaceStyle = state.phase === 'targetLocked' && state.mode === 'floating' && !embedded && lockedDisplaySourceSize
    ? {
        ...styles.videoPlaceholder,
        flex: '1 1 auto',
        aspectRatio: floatingAspectRatio,
        ...(floatingVideoHeightPx
          ? { height: `${floatingVideoHeightPx}px`, maxHeight: floatingMaxHeightExpr }
          : { maxHeight: floatingMaxHeightExpr }),
      }
	    : embeddedFloatingProjection
	      ? { ...styles.videoPlaceholder, width: '100%', height: '100%', minHeight: 0, flex: '1 1 auto' }
      : styles.videoPlaceholder;
  const screenshotButtonStyle = screenshotBusy ? { ...styles.headerIconButton, ...styles.headerIconButtonBusy } : styles.headerIconButton;
  const screenshotToastToneStyle = screenshotFeedback?.tone === 'success'
    ? styles.screenshotToastSuccess
    : screenshotFeedback?.tone === 'error' ? styles.screenshotToastError : styles.screenshotToastProgress;
  const streamFeedback = state.phase === 'targetLocked'
    ? state.streamCleanupErrorMessage
      ? { testId: 'remote-window-stream-cleanup-error', title: '旧窗口流清理失败', detail: state.streamCleanupErrorMessage }
      : state.streamHandoffErrorMessage
        ? { testId: 'remote-window-stream-handoff-error', title: '窗口切换失败', detail: state.streamHandoffErrorMessage }
        : null
    : null;
  const lockedVideoSurfaceNode = state.phase === 'targetLocked' ? (
    <div data-testid="remote-window-video-surface" ref={videoSurfaceRef} tabIndex={0} onDoubleClick={state.mode === 'floating' && !embedded ? handleFullscreen : undefined} onPointerDown={handleVideoSurfacePointerDown} onPointerMove={handleVideoSurfacePointerMove} onPointerUp={handleVideoSurfacePointerUp} onPointerCancel={handleVideoSurfacePointerCancel} onLostPointerCapture={handleVideoSurfaceLostPointerCapture} onWheel={handleVideoSurfaceWheel} onKeyDown={(event) => handleVideoSurfaceKey(event, 'down')} onKeyUp={(event) => handleVideoSurfaceKey(event, 'up')} style={videoSurfaceStyle}>
      <div data-testid={embeddedProjectionStyle ? 'remote-window-video-projection' : undefined} style={embeddedProjectionStyle ?? { position: 'absolute', inset: 0 }}>
        <div data-testid="remote-window-pan-layer" style={panLayerStyle}>
          <div data-testid="remote-window-zoom-layer" style={zoomLayerStyle}>
            <div data-testid="remote-window-video-content" style={videoContentStyle}>
              {lockedVideoContent}
              {state.phase === 'targetLocked' && isDesktopDisplayTarget(state.target) ? <RemoteWindowDesktopCandidateLayer desktopTarget={state.target} allTargets={state.targets} candidateTarget={desktopCandidate.candidateTarget} previewAll={desktopCandidate.previewAll} showPill={false} onSelectWindow={desktopCandidate.handleSelectWithRemember} onDismissCandidate={() => desktopCandidate.setCandidateTarget(null)} /> : null}
              {inputMode === 'mouse' ? <VirtualMouseCursor pos={virtualMousePos} /> : null}
            </div>
          </div>
        </div>
      </div>
      {compositeLayout && !lockedAppWindowGroup ? (
        <RemoteWindowCompositeStrip
          windowIds={resolveCompositeStripWindowIds(compositeLayout.windows)}
          activeWindowId={state.target.videoTarget.windowId}
          focusedWindowId={focusedWindowSlot?.windowId ?? null}
          canvasRefs={compositeThumbCanvasRefs}
          onFocusWindow={(windowId) => {
            const focusTarget = findCompositeStripTarget(state.targets, windowId);
            switchRemoteWindowFocus({
              target: focusTarget,
              targetId: focusTarget?.streamTargetId || windowId,
              windowId,
            });
          }}
        />
      ) : null}
      {screenshotFeedback ? (
        <div
          data-testid="remote-window-screenshot-status"
          data-phase={screenshotFeedback.phase}
          role={screenshotFeedback.phase === 'failed' ? 'alert' : 'status'}
          aria-live={screenshotFeedback.phase === 'failed' ? 'assertive' : 'polite'}
          style={{
            ...styles.screenshotToast,
            ...screenshotToastToneStyle,
          }}
        >
          {screenshotFeedback.phase === 'capturing' ? (
            <span
              data-testid="remote-window-screenshot-spinner"
              aria-hidden="true"
              style={styles.screenshotSpinner}
            />
          ) : (
            <span
              data-testid={screenshotFeedback.phase === 'saved'
                ? 'remote-window-screenshot-saved-icon'
                : 'remote-window-screenshot-failed-icon'}
              aria-hidden="true"
              style={{
                ...styles.screenshotResultIcon,
                ...(screenshotFeedback.phase === 'failed' ? styles.screenshotResultIconError : {}),
              }}
            >
              {screenshotFeedback.phase === 'saved' ? 'OK' : '!'}
            </span>
          )}
          <span style={styles.screenshotToastText}>
            <span style={styles.screenshotToastTitle}>{screenshotFeedback.title}</span>
            <span style={styles.screenshotToastDetail}>{screenshotFeedback.detail}</span>
          </span>
        </div>
      ) : null}
      {streamFeedback ? (
        <div
          data-testid={streamFeedback.testId}
          role={streamFeedback.testId.endsWith('error') ? 'alert' : 'status'}
          aria-live={streamFeedback.testId.endsWith('error') ? 'assertive' : 'polite'}
          style={styles.streamFeedbackToast}
        >
          <span style={styles.screenshotToastTitle}>{streamFeedback.title}</span>
          <span style={styles.screenshotToastDetail}>{streamFeedback.detail}</span>
        </div>
      ) : null}
    </div>
  ) : null;
  const lockedVideoGroupContent = state.phase === 'targetLocked' && lockedVideoSurfaceNode ? (() => {
    if (!lockedAppWindowGroup) {
      return lockedVideoSurfaceNode;
    }
    const items = lockedAppWindowGroup.targets.map((target) => {
      const active = target.streamTargetId === state.target.streamTargetId;
      const title = target.videoTarget.title || target.videoTarget.windowId || target.streamTargetId;
      return {
        id: target.streamTargetId,
        testId: `remote-window-video-window-option-${target.streamTargetId}`,
        roleLabel: `切换远程窗口 ${title}`,
        onPress: active ? undefined : () => {
          switchRemoteWindowFocus({
            target,
            targetId: target.streamTargetId,
            windowId: target.videoTarget.windowId,
          });
        },
        node: active ? lockedVideoSurfaceNode : (() => {
          return (
            <div
              data-remote-window-child-tile="true"
              style={styles.videoWindowGroupTile}
            >
              <div style={styles.videoWindowGroupThumb}>
                <canvas
                  ref={(node) => {
                    // The daemon canvas owner keys thumbnails by window id, so a
                    // stream-target key here left every sibling tile blank.
                    compositeThumbCanvasRefs.current.set(target.videoTarget.windowId, node);
                  }}
                  data-testid={`remote-window-video-window-thumbnail-${target.streamTargetId}`}
                  data-window-id={target.videoTarget.windowId}
                  width={160}
                  height={120}
                  style={styles.videoWindowGroupThumbImage}
                />
              </div>
            </div>
          );
        })(),
      };
    });
    const groupStyle = state.mode === 'fullscreen'
      ? styles.videoWindowGroupFullscreen
      : {
          ...styles.videoWindowGroupFloating,
          ...(floatingVideoHeightPx ? { height: `${floatingVideoHeightPx}px` } : {}),
        };
    return (
      <WindowGroupLayout
        items={items}
        landscape={false}
        primaryItemId={state.target.streamTargetId}
        secondaryPlacement="before"
        secondaryWrap="nowrap"
        secondaryItemFlex="0 0 min(28%, 112px)"
        secondaryRailSize="0 0 104px"
        secondaryOverflowX="auto"
        testId="remote-window-video-window-switcher"
        style={groupStyle}
      />
    );
  })() : null;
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
      computedCaptureSummary={formatRemoteWindowCaptureSummary({ target: state.target, resolutionScale, bitrateTier, maxBitrateCapMbps: qualitySettings.maxBitrateCapMbps, maxFrameRateFps: qualitySettings.maxFrameRateFps })} networkHudOpen={networkHudOpen} onNetworkHudOpenChange={(open) => { setNetworkHudOpen(open); writeRemoteWindowNetworkHudOpen(open); }} videoCodec={videoCodec} onVideoCodecChange={(c) => { setVideoCodec(c); writeRemoteWindowVideoCodec(c); }}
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
      style={pipActive
        ? { ...styles.fullscreenOverlay, inset: 0, padding: 0 }
        : state.mode === 'fullscreen'
          ? fullscreenOverlayStyle
          : embedded ? embeddedOverlayStyle : floatingOverlayStyle}
    >
      {(!pipActive && (!embedded || state.mode === 'fullscreen' || showEmbeddedLockedToolbar)) ? <RemoteWindowLockedToolbar
          ref={lockedToolbarRef}
          activeTitle={state.target.videoTarget.title || state.target.videoTarget.appBundleId}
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
          onSelectFontScalePreset={(next) => {
            setFontScalePreset(next);
            fontScalePresetRef.current = next;
            writeRemoteWindowFontScalePreset(next);
            if (state.phase === 'targetLocked' && state.streamStarted) {
              const nextEpoch = ++streamRequestEpochRef.current;
              startSelectedTarget(state.target, state.targets, nextEpoch);
            }
          }}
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
      {state.phase === 'targetLocked' && isDesktopDisplayTarget(state.target) && !pipActive ? <RemoteWindowDesktopCandidatePill candidateTarget={desktopCandidate.candidateTarget} bottomPx={state.mode === 'fullscreen' ? Math.max(116, (quickBarDockRef.current?.getBoundingClientRect().height || 0) + 12) : 14} onSelectWindow={desktopCandidate.handleSelectWithRemember} onDismissCandidate={() => desktopCandidate.setCandidateTarget(null)} /> : null}
      {networkHudOpen && !pipActive ? <RemoteWindowNetworkHud transportLabel={formatRemoteWindowRouteLatency(routeLatencyFacts) || (networkQuality?.effectiveType ?? '连接监控')} streamStatusText={state.streamStatus === 'streaming' ? '已连接' : formatRemoteWindowStageLabel(state.streamStatus)} sample={lastStatsSample} targetBitrateBps={lastAck?.profile.maxBitrateBps ?? null} onClose={() => { setNetworkHudOpen(false); writeRemoteWindowNetworkHudOpen(false); }} /> : null}
      {!pipActive && state.mode === 'floating' ? (
        <>
          <div data-testid="remote-window-resize-handle" data-no-drag="true" onPointerDown={(e) => handleFloatingResizeStart(e, 'left-bottom')} onPointerMove={handleFloatingResizeMove} onPointerUp={handleFloatingResizeEnd} onPointerCancel={handleFloatingResizeEnd} style={styles.floatingResizeHandleLeft} />
          <div data-testid="remote-window-resize-handle-right" data-no-drag="true" onPointerDown={(e) => handleFloatingResizeStart(e, 'right-bottom')} onPointerMove={handleFloatingResizeMove} onPointerUp={handleFloatingResizeEnd} onPointerCancel={handleFloatingResizeEnd} style={styles.floatingResizeHandleRight} />
        </>
      ) : null}
      {!pipActive && state.mode === 'fullscreen' && (!embedded || embeddedFullscreen) && renderStreamQuickBar ? (
        <RemoteWindowBottomDocks
          activeSessionId={activeSessionId} streamId={state.streamId} activeTarget={state.target} targets={lockedSwitchTargets}
          imeOpen={imeOpenForAspectResize} bottomInsetPx={bottomInsetPx} bottomChromeInsetPx={bottomChromeInsetPx} pasteShortcut={pasteShortcut}
          quickBarExpanded={quickBarExpanded} onToggleQuickBar={() => setQuickBarExpanded((v) => !v)}
          quickBarPillButtonRef={quickBarPill.buttonRef} quickBarPillHandlers={quickBarPill.handlers}
          suppressQuickBarPillClickRef={suppressQuickBarPillClickRef} quickBarDockRef={quickBarDockRef}
          suppressBackgroundCloseUntilRef={suppressBackgroundCloseUntilRef} onRequestKeyboard={handleRequestKeyboard}
          remoteTextInputFocusNonce={remoteTextInputFocusNonce}
          onSelectTarget={handleSelectTarget} onBottomOcclusionChange={setBottomDockOcclusionPx} streamDebugInfo={{ frameSize: receiverFrameSize, fps: lastStatsSample?.framesPerSecond ?? null, uplinkBps: null, downlinkBps: lastStatsSample?.receivedBitrateBps ?? null, sample: lastStatsSample }} sendInput={sendInput} onImagePaste={onImagePaste} onFileAttach={onFileAttach}
          renderStreamQuickBar={renderStreamQuickBar}
        />
      ) : null}
    </div>
  ) : null;
  const lockedContentProjection = embedded && embeddedLockedPortalHost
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
      {!embedded && (state.phase === 'closed' || state.phase === 'targetEnumerating' || state.phase === 'pickerOpen') ? (
        <AmbientButton
          ref={entryButtonRef}
          type="button"
          data-testid="remote-window-entry"
          aria-label="打开远程窗口"
          onPointerDown={entryDragHandlers.onPointerDown}
          onPointerMove={entryDragHandlers.onPointerMove}
          onPointerUp={entryDragHandlers.onPointerUp}
          onPointerCancel={entryDragHandlers.onPointerCancel}
          onTouchStart={entryDragHandlers.onTouchStart}
          onTouchMove={entryDragHandlers.onTouchMove}
          onTouchEnd={entryDragHandlers.onTouchEnd}
          onTouchCancel={entryDragHandlers.onTouchCancel}
          onClick={() => {
            if (suppressEntryClickRef.current) {
              return;
            }
            if (state.phase === 'closed') {
              handleResourceEntry('stream', handleOpenEmbeddedPicker);
              return;
            }
            handleExplicitClose();
          }}
          style={{
            ...styles.entryButton,
            right: entryOffset.x === null ? 14 : 'auto',
            bottom: entryOffset.y === null ? `${92 + Math.max(0, bottomInsetPx)}px` : 'auto',
            left: entryOffset.x === null ? 'auto' : `${entryOffset.x}px`,
            top: entryOffset.y === null ? 'auto' : `${entryOffset.y}px`,
          }}
        >
          窗
        </AmbientButton>
      ) : null}
      {!embedded && browserEntryEnabled && (state.phase === 'closed' || state.phase === 'targetEnumerating' || state.phase === 'pickerOpen') ? (
        <AmbientButton
          ref={browserEntryButtonRef} type="button" data-testid="browser-window-entry" aria-label="打开浏览器窗口"
          onPointerDown={browserEntryDragHandlers.onPointerDown} onPointerMove={browserEntryDragHandlers.onPointerMove} onPointerUp={browserEntryDragHandlers.onPointerUp} onPointerCancel={browserEntryDragHandlers.onPointerCancel}
          onTouchStart={browserEntryDragHandlers.onTouchStart} onTouchMove={browserEntryDragHandlers.onTouchMove} onTouchEnd={browserEntryDragHandlers.onTouchEnd} onTouchCancel={browserEntryDragHandlers.onTouchCancel}
          onClick={() => {
            if (suppressBrowserEntryClickRef.current) {
              return;
            }
            if (state.phase === 'closed') {
              handleResourceEntry('web', handleOpenBrowserPicker);
              return;
            }
            handleExplicitClose();
          }}
          style={{
            ...styles.entryButton,
            ...styles.browserEntryButton,
            right: browserEntryOffset.x === null ? 70 : 'auto', bottom: browserEntryOffset.y === null ? `${92 + Math.max(0, bottomInsetPx)}px` : 'auto',
            left: browserEntryOffset.x === null ? 'auto' : `${browserEntryOffset.x}px`, top: browserEntryOffset.y === null ? 'auto' : `${browserEntryOffset.y}px`,
          }}
        >
          Web
        </AmbientButton>
      ) : null}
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
      <style>{`[data-testid="remote-window-control-strip"]::-webkit-scrollbar{display:none}@keyframes zterm-remote-window-shot-spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}@keyframes zterm-remote-window-shot-pop{from{transform:translate(-50%,-6px) scale(.96);opacity:0}to{transform:translate(-50%,0) scale(1);opacity:1}}@keyframes zterm-remote-window-shot-pulse{0%{box-shadow:0 0 0 0 color-mix(in srgb,var(--zterm-panel-accent) 28%,transparent)}70%{box-shadow:0 0 0 10px transparent}100%{box-shadow:0 0 0 0 transparent}}`}</style>
    </>
  );
});
