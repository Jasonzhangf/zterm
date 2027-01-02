import { isRemoteWindowVideoStatsSampleAlive, probeRemoteWindowStatsSampleWithTimeout, projectRemoteWindowLockedSlice, resolveRemoteWindowPersistentBottomDockReservePx } from './remote-window-overlay-projection';
import { REMOTE_WINDOW_CONTROLLER_DISPOSITION_CHIPS, REMOTE_WINDOW_CONTROLLER_DISPOSITION_TABLE } from './remote-window-overlay-projection-policy';
import { ATLAS_FRAME_COMMIT_GATE_SAFETY_TIMEOUT_MS, haveGroupMembersChanged, isAtlasSlotQuarterScaled, isRemoteWindowBrowserTarget, readRemoteWindowGameMode, readRemoteWindowPinchToFullscreenMode, remoteGameModeSignalChannel, remotePinchToFullscreenSignalChannel, resolveStreamVisibilityPolicy, resolveVirtualControlLayerActive, type AtlasPolicyOverride, type RemoteWindowActiveEncoderGroup, type RemoteWindowActiveEncoderGroupMember, type RemoteWindowQualityPreset, type RemoteWindowTapAnchor } from '@zterm/shared';
import { useRemoteWindowHostAudio } from './useRemoteWindowHostAudio'; import { useAndroidHostOverlayControls } from './AndroidHostQuickBar';
import { useRemoteWindowGamepad } from './useRemoteWindowGamepad';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useRemoteWindowFloatingGeometry } from './useRemoteWindowFloatingGeometry';
import { stopRemoteWindowOverlayStreams, useRemoteWindowCloseFlow, type UseRemoteWindowCloseFlowOptions } from './useRemoteWindowCloseFlow';
import { useRemoteWindowPipSync } from './useRemoteWindowPipSync';
import { useRemoteWindowControlMessages, useRemoteWindowInputFeedback, type RemoteWindowInputContext, type SendDockInput } from './useRemoteWindowControlMessages';
import { useRemoteWindowStreamStarter, type UseRemoteWindowStreamStarterOptions } from './useRemoteWindowStreamStarter';
import { useRemoteWindowLifecycleEffects } from './useRemoteWindowLifecycleEffects';
import { RemoteWindowConnectingOverlay, RemoteWindowFloatingEntryButtons } from './RemoteWindowFloatingEntryButtons';
import { RemoteWindowRuntimeStatusOverlays, useRemoteWindowRuntimeStatus } from './RemoteWindowRuntimeStatusOverlays';
import { RemoteWindowLockedVideoStage } from './RemoteWindowLockedVideoStage';
import type { RemoteWindowCanvasLayoutV1, RemoteWindowStreamCapabilityTelemetry, RemoteWindowInputEventPayload, RemoteWindowStreamTargetManifest, RemoteWindowBrowserUserAgent, RemoteWindowUnlockRequestPayload, RemoteWindowUnlockResponsePayload, RemoteWindowPipSurface } from '../../lib/types';
import { useRemoteWindowHostUnlock } from './RemoteWindowHostUnlockCard';
import type { RemoteWindowControlMessage } from '../../lib/remote-window-message-runtime';
import { ZtermDialog } from './ZtermDialog';
import { RemoteWindowEncoderEvictDialog } from './RemoteWindowEncoderEvictDialog';
import type { DecodedFrameCommit, RemoteWindowMediaActivitySample, RemoteWindowPlaybackBinding, RemoteWindowReceiverStartupTelemetry } from '../../lib/remote-window-receiver-runtime';
import { resetRemoteWindowDualStreamSwitch, type RemoteWindowDualStreamState } from '../../lib/remote-window-dual-stream-runtime';
import { applyRemoteWindowFirstDecodedFrame, applyRemoteWindowTargetCatalog, beginRemoteWindowTargetEnumeration, createRemoteWindowAtlasViewTracker, enterRemoteWindowFullscreen, initialRemoteWindowOverlayState, projectRemoteWindowOverlayStreamView, selectRemoteWindowTarget, shrinkRemoteWindowOverlay, type RemoteWindowStreamHandoffState, type RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';
import { formatRemoteWindowCaptureSummary, mapRemoteWindowBitrateTierToQualityPreset, readRemoteWindowResolutionScale, writeRemoteWindowResolutionScale, remoteWindowResolutionScaleSignalChannel, readRemoteWindowBitrateTier, writeRemoteWindowBitrateTier, readRemoteWindowVideoCodec, writeRemoteWindowVideoCodec, type RemoteWindowResolutionScale, type RemoteWindowBitrateTier, type RemoteWindowVideoStatsSample, type RemoteWindowVideoCodecPreference } from '../../lib/remote-window-video-quality';
import type { RemoteWindowTouchInputDebugEvent } from '../../lib/remote-window-touch-action-runtime';
import { useRemoteWindowOverlayInput } from './useRemoteWindowOverlayInput';
import { REMOTE_WINDOW_FLOATING_BOTTOM_BASE_PX, type RemoteWindowInputMode } from './remote-window-overlay-constants';
import { readRemoteWindowInputMode, readRemoteWindowTouchScrollFraction, readRemoteWindowTouchScrollInverted, writeRemoteWindowInputMode, type RemoteWindowTouchScrollFraction } from './remote-window-overlay-storage';
import { RemoteWindowDesktopCandidatePill, useRemoteWindowDesktopCandidate } from './RemoteWindowDesktopCandidateLayer';
import { useRemoteWindowFrozenFrame } from './useRemoteWindowFrozenFrame';
import {
  SurfaceSize, SurfacePointerPosition, SurfacePointerGesture,
  initialFullscreenDisplayMode,
  resolveAspectRect,
  resolveZoomedContentRect, resolveFloatingOverlaySizing,
  formatRemoteWindowAppName, formatTargetKind,
  isDesktopDisplayTarget, isRemoteWindowInputSupported,
  isRemoteWindowChromeTarget,
  resolveRemoteWindowCloseDialogProjection,
  formatRemoteWindowStageLabel,
  formatRemoteWindowRouteLatency, formatRemoteWindowSenderDegradedSuffix,
  type RemoteWindowRouteLatencyFacts, type RemoteWindowOrientationPolicy, type RemoteWindowPasteShortcut,
  readRemoteWindowPasteShortcut, writeRemoteWindowPasteShortcut,
  resolveRemoteWindowGeometrySnapshot,
  resolveRemoteWindowFocusedVideoStyle,
  resolveRemoteWindowRenderProjection,
  formatRemoteWindowQualityProfile,
  isRemoteWindowLockedInFloating,
  isRemoteWindowLockedInFullscreen,
  projectRemoteWindowCompositeFocus,
} from './remote-window-overlay-helpers';
import { styles } from './remote-window-overlay-styles';
import { RemoteWindowDeveloperDiagnostics } from './RemoteWindowDeveloperDiagnostics';
import {
  readRemoteWindowFontScalePreset,
  writeRemoteWindowFontScalePreset,
  type RemoteWindowFontScalePreset,
} from './remote-window-canvas-profile';
import { RemoteWindowLockedToolbar, type RemoteWindowLockedToolbarProps } from './RemoteWindowLockedToolbar';
import { RemoteWindowDeck, useDeckWindows } from './RemoteWindowDeck';
import { RemoteWindowTargetPicker } from './RemoteWindowTargetPicker';
import { RemoteWindowAppSwitchPanel } from './RemoteWindowAppSwitch';
import { RemoteWindowBottomDocks } from './RemoteWindowBottomDocks'; import { resolveRemoteWindowEffectivePasteShortcut } from './remote-window-bottom-docks-policy';
import { RemoteWindowSideGutterRails, useRemoteWindowSideGutterLayout, useSettledDisplaySourceLatch, useSoloRailPreviewMirror } from './RemoteWindowSideGutterRails';
import { FloatingDockBinding, WorkspaceDockBinding, WorkspaceToolbarBinding, useWorkspaceFocus, useWorkspaceNavigation } from './WorkspaceControls';
import { RemoteWindowMorePanel, type RemoteWindowNetworkRouteControls } from './RemoteWindowMorePanel'; import { RemoteWindowNetworkHud, useRemoteWindowNetworkHud } from './RemoteWindowNetworkHud';
import { RemoteWindowVirtualControlsOverlay, RemoteWindowZoomResetPill, useVirtualControlsNeedsCursor } from './RemoteWindowVirtualControlsOverlay';
import { RemoteWindowImmersiveExitPill, useRemoteWindowImmersiveFullscreen } from './RemoteWindowImmersiveControls';
import { resolveVirtualCursorStageStyle, type VirtualMousePosition, type VirtualMouseTouchGesture } from './remote-window-virtual-mouse';
import { useRemoteWindowQuality, type RemoteWindowQualityUpdater } from './useRemoteWindowQuality';
import { useRemoteWindowForegroundReentry } from './useRemoteWindowForegroundReentry';
import { useRemoteWindowDisplayQualityControls } from './useRemoteWindowDisplayQualityControls';
import { useRemoteWindowPlayback, type RemoteWindowVideoDebugSnapshot } from './useRemoteWindowPlayback';
import { useRemoteWindowCompositeCanvas } from './useRemoteWindowCompositeCanvas';
import { RemoteWindowVideoContent } from './RemoteWindowVideoContent';
import { useRemoteWindowCatalog, type UseRemoteWindowCatalogOptions } from './useRemoteWindowCatalog';
import { useRemoteWindowLockedPortal } from './useRemoteWindowLockedPortal';
import { useRemoteWindowViewport, type UseRemoteWindowViewportOptions } from './useRemoteWindowViewport';
import { useRemoteWindowAutoReconnect } from './useRemoteWindowAutoReconnect';
import { useRemoteWindowFocusSwitch } from './useRemoteWindowFocusSwitch';
import { useRemoteWindowSelectionAdmission } from './useRemoteWindowSelectionAdmission';
import { useRemoteWindowSurfaceInput } from './useRemoteWindowSurfaceInput';
import { useRemoteWindowTouchMode } from './useRemoteWindowTouchMode';
import { useHostControlProjection } from './useHostControlProjection';
import { useRemoteWindowAutoRestore, useRemoteWindowBackNavigation, writeLastActiveRemoteStream } from './useRemoteWindowBackNavigation';
import { applyDisplayOrientation } from '../../plugins/ScreenOrientationPlugin';
export type { RemoteWindowViewportDebugSnapshot } from './useRemoteWindowViewport';
export type { RemoteWindowLiveDiagnostics, RemoteWindowVideoDebugSnapshot } from './useRemoteWindowPlayback';
import { useRemoteWindowScreenshot, type UseRemoteWindowScreenshotOptions } from './useRemoteWindowScreenshot';
import { publishDecodedOverlaySources } from '../../lib/floating-live-surface-registry';

const EMPTY_STREAM_QUICK_BAR = () => null;

export interface RemoteWindowOverlayProps extends
  Pick<UseRemoteWindowStreamStarterOptions, 'startStream' | 'stopStream' | 'updateFocus'>,
  Pick<UseRemoteWindowCatalogOptions, 'requestTargets'>,
  Pick<UseRemoteWindowCloseFlowOptions, 'closeRemoteWindowStream'>,
  Pick<UseRemoteWindowViewportOptions, 'workspaceSplit' | 'workspaceQuad' | 'workspacePaneZoomed' | 'actualLayoutShrinkPx' | 'orientationLandscape'>,
  Pick<UseRemoteWindowScreenshotOptions, 'requestScreenshot'> {
  workspaceSplit?: boolean; workspaceQuad?: boolean; workspacePaneZoomed?: boolean; workspacePreviewTile?: boolean;
  workspaceCompactDock?: boolean;
  workspaceAtlasTargets?: RemoteWindowStreamTargetManifest[]; workspaceAtlasFocus?: string;
  workspaceAtlasPrimaryTargetIds?: string[]; atlasPolicyOverride?: AtlasPolicyOverride;
  workspaceAtlasSelect?: (id: string) => void; workspaceAtlasPreviews?: Pick<Map<string, HTMLCanvasElement>, 'get'>;
  soloRailPreviewCanvasMap?: Pick<Map<string, HTMLCanvasElement>, 'get'>;
  soloRailPreviewTargetRef?: string;
  workspaceCandidate?: boolean; workspaceSlotId?: string; floatingInputOwner?: boolean; floatingInputTargetRef?: string;
  onWorkspaceFailure?: (message: string) => void; onWorkspaceRetry?: () => void; onWorkspaceEscalateRecovery?: (attempt: number) => boolean | void;
  onAcceptSupportedGroup?: (group: RemoteWindowActiveEncoderGroup, targets: readonly RemoteWindowStreamTargetManifest[]) => void;
  onSharedGroupMembersChanged?: (members: readonly RemoteWindowActiveEncoderGroupMember[], targets: readonly RemoteWindowStreamTargetManifest[]) => void;
  workspaceFocused?: boolean; workspacePreviewVisible?: boolean; onSetWorkspacePaneZoomed?: (zoomed: boolean) => void; onRevealWorkspaceAddBar?: () => void;
  resolveLaunchTarget?: (selected: RemoteWindowStreamTargetManifest, targets: RemoteWindowStreamTargetManifest[]) => RemoteWindowStreamTargetManifest | null;
  onStreamPlaying?: (sessionId: string, target: RemoteWindowStreamTargetManifest) => void;
  browserOnly?: boolean; browserEntryEnabled?: boolean;
  workspaceTabs?: ReactNode; workspacePane?: boolean;
  activeSessionId?: string | null;
  /** Stable host identity supplied by the session owner; never a transport/session ID. */
  hostId?: string | null;
  sessionTransportReady?: boolean;
  appForegroundActive?: boolean;
  /** The session transport owns latency facts. Null means no measurement. */
  routeLatencyFacts?: RemoteWindowRouteLatencyFacts | null;
  streamInvalidation?: { streamId: string; message: string; nonce: number } | null;
  updateStreamQuality?: RemoteWindowQualityUpdater;
  setBrowserUserAgentRequest?: (
    sessionId: string,
    target: RemoteWindowStreamTargetManifest,
    userAgent: RemoteWindowBrowserUserAgent,
  ) => Promise<unknown>;
  unlockRemoteHost?: (
    sessionId: string,
    request: Omit<RemoteWindowUnlockRequestPayload, 'requestId'>,
  ) => Promise<RemoteWindowUnlockResponsePayload>;
  sendInput?: SendDockInput;
  resizeTargetWindow?: (sessionId: string, payload: Omit<RemoteWindowInputEventPayload, 'requestId'>) => string;
  sendStageControl?: (
    sessionId: string,
    type:
      | 'remote-window-stage-relayout-request'
      | 'remote-window-stage-font-scale-request'
      | 'remote-window-atlas-bandwidth-set'
      | 'remote-window-move-app-to-display-request'
      | 'remote-window-stream-heartbeat'
      | 'remote-window-encoder-priority-request'
      | 'remote-audio-start'
      | 'remote-audio-stop' | 'remote-window-host-privacy-set',
    payload: Record<string, unknown>,
  ) => boolean | void;
  onInputDebug?: (event: RemoteWindowTouchInputDebugEvent) => void;
  bottomInsetPx?: number; bottomChromeInsetPx?: number; keyboardOcclusionPx?: number; embedded?: boolean; embeddedFullscreen?: boolean; onExitEmbeddedFullscreen?: () => void; onCloseEmbedded?: () => void;
  onOpenResourceDrawer?: (tab: 'web' | 'stream') => void;
  onOpenStateChange?: (open: boolean) => void;
  onExplicitClose?: () => void;
  onPipSurfaceChange?: (surface: RemoteWindowPipSurface) => void;
  onBodySubscriptionSuppressedChange?: (suppressed: boolean) => void;
  onInputContextChange?: (context: RemoteWindowInputContext | null) => void;
  onStreamSessionContextChange?: (context: { sessionId: string; streamId: string; targetId: string; pasteShortcut: 'cmd+v' | 'ctrl+v' } | null) => void;
  onRequestKeyboard?: (owner?: 'composer') => void;
  onVideoDebug?: (snapshot: RemoteWindowVideoDebugSnapshot) => void;
  onRemoteWindowMessage?: (handler: (msg: RemoteWindowControlMessage) => void) => () => void;
  onImagePaste?: (sessionId: string, file: File, options?: { pasteTarget?: { kind: 'remote-window'; streamId: string; targetId: string; pasteShortcut?: 'cmd+v' | 'ctrl+v' }; clipboardOnly?: boolean }) => Promise<void> | void;
  onFileAttach?: (sessionId: string, file: File, options?: { pasteTarget?: { kind: 'remote-window'; streamId: string; targetId: string } | { kind: 'downloads-reveal' } }) => Promise<void> | void;
  virtualMicActive?: boolean;
  virtualMicPending?: boolean;
  onToggleVirtualMic?: () => void;
  onChangeHostOrTarget?: () => void;
  onOpenAppSettings?: (section?: 'all' | 'connection') => void;
  workspaceMenuActions?: ReactNode;
  networkRouteControls?: RemoteWindowNetworkRouteControls;
  pendingStreamLaunchIntent?: { nonce: number; sessionId: string; target: RemoteWindowStreamTargetManifest } | null; onStreamLaunchIntentConsumed?: (nonce: number) => void; renderStreamQuickBar?: (props: { activeSessionId?: string | null; keyboardVisible: boolean; keyboardInsetPx: number; onToggleKeyboard: () => void; pcKeyboardOpen?: boolean; onTogglePcKeyboard?: () => void; onStageRelayout?: () => void; onImagePaste: (sessionId: string, file: File, options?: { clipboardOnly?: boolean }) => Promise<void> | void; onFileAttach: (sessionId: string, file: File, options?: { pasteTarget?: { kind: 'downloads-reveal' } }) => Promise<void> | void }) => ReactNode;
}
export type { RemoteWindowInputContext };
export const RemoteWindowOverlayController = memo(function RemoteWindowOverlayController({
  workspaceTabs, workspacePane = false, workspaceSplit = false, workspaceQuad = false, workspacePaneZoomed = false, workspacePreviewTile = false,
  workspaceCompactDock = false,
  workspaceAtlasTargets, workspaceAtlasFocus, workspaceAtlasPrimaryTargetIds, atlasPolicyOverride, workspaceAtlasSelect, workspaceAtlasPreviews,
  soloRailPreviewCanvasMap, soloRailPreviewTargetRef,
  workspaceCandidate = false, workspaceSlotId, floatingInputOwner = false, floatingInputTargetRef, onWorkspaceFailure, onWorkspaceRetry, onWorkspaceEscalateRecovery, onAcceptSupportedGroup, onSharedGroupMembersChanged, workspaceFocused = true, workspacePreviewVisible = true, onSetWorkspacePaneZoomed, onRevealWorkspaceAddBar,
  resolveLaunchTarget, activeSessionId, hostId, sessionTransportReady = true, appForegroundActive = true, streamInvalidation = null, routeLatencyFacts = null,
  requestTargets, startStream, updateStreamQuality, setBrowserUserAgentRequest, updateFocus, stopStream, closeRemoteWindowStream, unlockRemoteHost, requestScreenshot,
  sendInput: sendConfirmedInput, resizeTargetWindow, sendStageControl, onInputDebug,
  bottomInsetPx = 0, bottomChromeInsetPx = 0, keyboardOcclusionPx = 0, actualLayoutShrinkPx = 0, orientationLandscape, embedded = false, embeddedFullscreen = false, onExitEmbeddedFullscreen, onCloseEmbedded,
  onOpenResourceDrawer, onOpenStateChange, onExplicitClose, onPipSurfaceChange, onBodySubscriptionSuppressedChange, onInputContextChange, onStreamSessionContextChange, onRequestKeyboard,
  onVideoDebug, onRemoteWindowMessage, onImagePaste, onFileAttach,
  virtualMicActive = false, virtualMicPending = false, onToggleVirtualMic, onChangeHostOrTarget, onOpenAppSettings, workspaceMenuActions, networkRouteControls,
  renderStreamQuickBar, pendingStreamLaunchIntent = null, onStreamLaunchIntentConsumed, onStreamPlaying,
  browserEntryEnabled = true, browserOnly = false,
}: RemoteWindowOverlayProps) {
  const navigation = useWorkspaceNavigation();
  const useFloatingDockBinding = Boolean(workspacePane && floatingInputOwner);
  const NormalDock = workspacePane ? WorkspaceDockBinding : RemoteWindowBottomDocks;
  const [state, setState] = useState<RemoteWindowOverlayState>(() => {
if ((pendingStreamLaunchIntent && pendingStreamLaunchIntent.sessionId === activeSessionId)) {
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
  const effectivePasteShortcut = resolveRemoteWindowEffectivePasteShortcut({ coordinateSpace: state.phase === 'targetLocked' ? state.target.capture.coordinateSpace : null, preferredShortcut: pasteShortcut });
  const [resolutionScale, setResolutionScale] = useState<RemoteWindowResolutionScale>(() => readRemoteWindowResolutionScale());
  const [bitrateTier, setBitrateTier] = useState<RemoteWindowBitrateTier>(() => readRemoteWindowBitrateTier());
  const [fontScalePreset, setFontScalePreset] = useState<RemoteWindowFontScalePreset>(() => readRemoteWindowFontScalePreset());
  const fontScalePresetRef = useRef<RemoteWindowFontScalePreset>(fontScalePreset);
  const [videoCodec, setVideoCodec] = useState<RemoteWindowVideoCodecPreference>(() => readRemoteWindowVideoCodec());
  const [networkHudOpen, setNetworkHudOpen] = useRemoteWindowNetworkHud();
  const [gameMode, setGameMode] = useState<boolean>(() => readRemoteWindowGameMode());
  const [pinchToFullscreenMode, setPinchToFullscreenMode] = useState<boolean>(() => readRemoteWindowPinchToFullscreenMode());
  const [immersiveFullscreen, setImmersiveFullscreen] = useState(false);
  const exitImmersive = useCallback(() => setImmersiveFullscreen(false), []);
  const androidBackHandlerRef = useRef<(() => void) | null>(null);
  const onRemoteAndroidBack = useCallback(() => { androidBackHandlerRef.current?.(); }, []);
  const pipActive = useRemoteWindowPipSync();
  const isLockedAndroidTarget = state.phase === 'targetLocked' && (
    state.target.videoTarget.kind === 'android-display'
    || state.target.capture.coordinateSpace === 'android-display-px'
  );
  useRemoteWindowImmersiveFullscreen(immersiveFullscreen, exitImmersive, {
    isAndroidRemoteTarget: isLockedAndroidTarget,
    androidGestureCaptureActive: isLockedAndroidTarget && !pipActive && !workspaceSplit,
    onRemoteAndroidBack,
  });
  useEffect(() => { const a = remoteGameModeSignalChannel.subscribe(setGameMode); const b = remotePinchToFullscreenSignalChannel.subscribe(setPinchToFullscreenMode); return () => { a(); b(); }; }, []);
  const virtualControlsCursorActive = useVirtualControlsNeedsCursor();
  const hostControlProjection = useHostControlProjection(onRemoteWindowMessage);
  useEffect(() => { setFontScalePreset(hostControlProjection.stageFontTier); fontScalePresetRef.current = hostControlProjection.stageFontTier; }, [hostControlProjection.stageFontTier]);
  const [remoteTextInputFocusNonce, setRemoteTextInputFocusNonce] = useState(0);
  const [remoteTextInputBlurNonce, setRemoteTextInputBlurNonce] = useState(0);
  const [userQualityEpoch, setUserQualityEpoch] = useState(0);
  const pendingNetworkPriorityPreferenceRef = useRef<{ targetId: string; preference: 'lan' | 'wan' } | null>(null);
  const { displayOrientation, resizePolicy, setResizePolicy, audioEnabled, setAudioEnabled, qualitySettings, maxBitrateCapBps, setDisplayOrientation, commitQualitySettings: commitQualitySettingsBase } = useRemoteWindowDisplayQualityControls({ target: state.phase === 'targetLocked' ? state.target : null });
  const commitQualitySettings = useCallback((settings: Parameters<typeof commitQualitySettingsBase>[0]) => {
    setUserQualityEpoch((n) => n + 1);
    commitQualitySettingsBase(settings);
  }, [commitQualitySettingsBase]);
  useEffect(() => remoteWindowResolutionScaleSignalChannel.subscribe((next) => { setResolutionScale(next); commitQualitySettings({ preference: next === 'half' ? 'smooth' : 'quality', maxBitrateCapMbps: qualitySettings.maxBitrateCapMbps, maxFrameRateFps: qualitySettings.maxFrameRateFps }); }), [commitQualitySettings, qualitySettings.maxBitrateCapMbps, qualitySettings.maxFrameRateFps]);
  const [virtualMousePos, setVirtualMousePos] = useState<VirtualMousePosition>({ normX: 0.5, normY: 0.5 });
  const virtualMousePosRef = useRef<VirtualMousePosition>(virtualMousePos);
  const virtualMouseGestureRef = useRef<VirtualMouseTouchGesture | null>(null);
  const [touchScrollFraction] = useState<RemoteWindowTouchScrollFraction>(() => readRemoteWindowTouchScrollFraction());
  const [touchScrollInverted] = useState(() => readRemoteWindowTouchScrollInverted());
  const [inputMode, setInputMode] = useState<RemoteWindowInputMode>(() => readRemoteWindowInputMode());
  const inputModeRef = useRef(inputMode);
  const touch = useRemoteWindowTouchMode(inputMode, isRemoteWindowLockedInFullscreen(state),
    state.phase === 'targetLocked' ? state.streamId ?? null : null);
  const [focusedWindowId, setFocusedWindowId] = useState<string | null>(null);
  const [canvasLayout, setCanvasLayout] = useState<RemoteWindowCanvasLayoutV1 | null>(null);
  const [atlasTransitionPending, setAtlasTransitionPending] = useState(false), [atlasCanvasHolding, setAtlasCanvasHolding] = useState(false);
  useEffect(() => { if (!atlasTransitionPending) return undefined; const t = window.setTimeout(() => setAtlasTransitionPending(false), ATLAS_FRAME_COMMIT_GATE_SAFETY_TIMEOUT_MS); return () => window.clearTimeout(t); }, [atlasTransitionPending]);
  const atlasTrackerRef = useRef<ReturnType<typeof createRemoteWindowAtlasViewTracker> | null>(null);
    if ((!atlasTrackerRef.current)) atlasTrackerRef.current = createRemoteWindowAtlasViewTracker();
  const daemonStaticStageActiveRef = useRef<boolean>(false);
  const [dualStreamSwitch, setDualStreamSwitch] = useState<RemoteWindowDualStreamState>({
    phase: workspacePane ? 'idle' : 'focus-committed',
    revision: 0,
    activeTargetId: null,
    pendingTargetId: null,
    focusStreamId: null,
    overviewCropTargetId: null,
    error: null,
  });
  const compositeOverviewCanvasRef = useRef<HTMLCanvasElement | null>(null), frozenDisplayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const focusDisplayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const compositeThumbCanvasRefs = useRef<Map<string, HTMLCanvasElement | null>>(new Map());
  const clearCompositeThumbCanvases = useCallback(() => {
    compositeThumbCanvasRefs.current.clear();
  }, []);
  const workspaceAtlasTargetIds = useMemo(() => workspaceAtlasTargets?.map(t => t.streamTargetId), [workspaceAtlasTargets]);
  const atlasTarget = workspaceAtlasTargets?.find(t => t.streamTargetId === workspaceAtlasFocus);
  const { compositeLayout, focusedWindowSlot: projectedSlot } = projectRemoteWindowCompositeFocus(state, canvasLayout, focusedWindowId);
  const focusedWindowSlot = workspaceAtlasTargets
    ? compositeLayout?.windows.find(slot => slot.windowId === atlasTarget?.streamTargetId) ?? null
    : projectedSlot;
  const atlasSlotReady = Boolean(atlasTarget && focusedWindowSlot);
  const focusedWindowSlotRef = useRef(focusedWindowSlot);
  focusedWindowSlotRef.current = focusedWindowSlot;
  const lastTapRef = useRef<{ atMs: number; clientX: number; clientY: number } | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const clearLongPressTimer = useCallback(() => {   if ((longPressTimerRef.current !== null)) {
    clearTimeout(longPressTimerRef.current);
    longPressTimerRef.current = null;
  } }, []);
  const [receiverMediaStream, setReceiverMediaStream] = useState<MediaStream | null>(null);
  const remoteAudioElementRef = useRef<HTMLAudioElement | null>(null);
  const [overviewMediaStream, setOverviewMediaStream] = useState<MediaStream | null>(null);
  const [playbackBindingsByLane, setPlaybackBindingsByLane] = useState<ReadonlyMap<'focus' | 'overview', RemoteWindowPlaybackBinding>>(() => new Map());
  const [receiverDecodedCommit, setReceiverDecodedCommit] = useState<((commit: DecodedFrameCommit) => boolean) | null>(null);
  const [receiverFrameSize, setReceiverFrameSizeRaw] = useState<SurfaceSize | null>(null);
  const setReceiverFrameSize = useCallback((next: SurfaceSize | null) => {
    setReceiverFrameSizeRaw((current) => (current === next) ? (current) : (current && next && current.width === next.width && current.height === next.height) ? (current) : (next));
  }, []);
  const [receiverStartupTelemetry, setReceiverStartupTelemetry] = useState<RemoteWindowReceiverStartupTelemetry | null>(null);
  const [streamCapability, setStreamCapability] = useState<RemoteWindowStreamCapabilityTelemetry | null>(null);
  const [itermPaneTargetsExpanded, setItermPaneTargetsExpanded] = useState(false);
  const [browserPickerOpen, setBrowserPickerOpen] = useState(false);
  const [browserUserAgent, setBrowserUserAgent] = useState<RemoteWindowBrowserUserAgent>('desktop');
  const [browserUserAgentStatus, setBrowserUserAgentStatus] = useState<'idle' | 'pending' | 'applied' | 'rejected'>('idle');
  const [browserUserAgentError, setBrowserUserAgentError] = useState<string | null>(null);
  const lastAutoBrowserUaStreamIdRef = useRef<string | null>(null);
  const browserPage = browserOnly && state.phase === 'targetLocked' && (isRemoteWindowBrowserTarget(state.target) || Boolean(state.target.adaptedAppTarget && isRemoteWindowBrowserTarget(state.target.adaptedAppTarget)));
  const browserPageZoomEnabled = browserPage && state.target.capture.source === 'ScreenCaptureKit'
    && state.target.capture.coordinateSpace === 'macos-top-left-px';
  const resetRemoteCloseStateRef = useRef<() => void>(() => {});
  const recoveredFocusStreamRef = useRef<string | null>(null);
  const screenshotController = useRemoteWindowScreenshot({
    activeSessionId,
    requestScreenshot,
  });
  const { feedback: screenshotFeedback, busy: screenshotBusy } = screenshotController;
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
  const [startRefusedReason, setStartRefusedReason] = useState<string | null>(null);
  const {
    hostUnlockPrompt, handleUnlockRequired, clearHostUnlockPrompt, unlockOverlayProps,
  } = useRemoteWindowHostUnlock({
    activeSessionId, phase: state.phase, unlockRemoteHost,
    onRetryFailedStream: () => handleRetryFailedStream(true), onReopenPicker: () => handleOpenPicker(),
  });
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
  const readMediaActivityRef = useRef<(() => Promise<RemoteWindowMediaActivitySample | null>) | null>(null);
  const setPlayoutPresetRef = useRef<((preset: RemoteWindowQualityPreset) => void) | null>(null);
  const handleCanvasProjectionErrorRef = useRef<(message: string) => void>(() => {});
  const handlePlaybackProjectionError = useCallback(
    (message: string) => handleCanvasProjectionErrorRef.current(message), []);
  // Stable identity: useRemoteWindowPlayback lists this in a useCallback dep
  // list, so an inline lambda would re-create the playback request each render.
  const handleFirstDecodedFrame = useCallback(({ streamId }: { streamId: string }) => {
if ((!streamId)) return undefined;
clearHostUnlockPrompt();
setState((current) => applyRemoteWindowFirstDecodedFrame(current, streamId));
return undefined;
}, [clearHostUnlockPrompt]);
  const activeSessionIdRef = useRef(activeSessionId); const stopStreamRef = useRef(stopStream);
  activeSessionIdRef.current = activeSessionId; stopStreamRef.current = stopStream;
  useEffect(() => () => {
streamRequestEpochRef.current += 1;
const sessionId = activeSessionIdRef.current?.trim() || '';
const stop = stopStreamRef.current;
if ((!sessionId || !stop)) return undefined;
new Set<string>([activeStreamIdRef.current, activeCanvasStreamIdRef.current, activeFocusStreamIdRef.current, pendingFocusStreamIdRef.current].filter((value): value is string => Boolean(value))).forEach((streamId) => void Promise.resolve(stop(sessionId, streamId)).catch((error) => console.error('[RemoteWindowOverlay] unmount stream stop failed:', error)));
activeStreamIdRef.current = null;
activeCanvasStreamIdRef.current = null;
activeFocusStreamIdRef.current = null;
pendingFocusStreamIdRef.current = null;
setPlaybackBindingsByLane(new Map());
setReceiverDecodedCommit(null);
return undefined;
}, []);
  const lockedSlice = projectRemoteWindowLockedSlice(state, dualStreamSwitch.phase);
  const visibilityPolicy = useMemo(() => resolveStreamVisibilityPolicy({
    appForeground: appForegroundActive,
    isFocused: Boolean(workspaceFocused || !workspacePane),
    isVisibleInPreview: workspacePreviewVisible,
    isAtlas: Boolean(workspaceAtlasTargets),
  }), [appForegroundActive, workspaceAtlasTargets, workspaceFocused, workspacePane, workspacePreviewVisible]);
  const qualityStreamId = lockedSlice.streamId;
  const qualityTargetId = lockedSlice.streamTargetId;
  const {
    hasDecodedFrame,
    invalidatePlayback,
    liveDiagnostics: liveDiag,
    publishDebugSnapshot: publishVideoDebugSnapshot, rearmBoundPlayback: rearmBoundVideoPlayback,
    renderedFps,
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
    streamStatus: lockedSlice.streamStatus,
    streamId: lockedSlice.streamId,
    videoPaused: visibilityPolicy.videoPaused,
    isCandidate: workspaceCandidate,
    videoElementRef,
    overviewVideoElementRef,
    onVideoDebug,
    onDecodedFrameSize: setReceiverFrameSize,
    onFirstDecodedFrame: handleFirstDecodedFrame,
    onProjectionError: handlePlaybackProjectionError,
    receiverPlaybackBinding: playbackBindingsByLane.get('focus') ?? null,
    overviewPlaybackBinding: playbackBindingsByLane.get('overview') ?? null,
    commitDecodedFrame: receiverDecodedCommit ?? undefined,
    readMediaActivityRef,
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
    activeStreamReady: lockedSlice.activeStreamReady,
    suspendActiveRefresh: lockedSlice.isLocked
      && lockedSlice.streamId === activeCanvasStreamIdRef.current
      && pendingFocusStreamIdRef.current !== null,
    onOpenPicker: () => {
      setItermPaneTargetsExpanded(false);
      closeCorner();
      setReceiverFrameSize(null);
      setReceiverStartupTelemetry(null);
      setStreamCapability(null);
    },
    onUnlockRequired: handleUnlockRequired,
    onCatalogReady: clearHostUnlockPrompt,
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
        if ((embedded
      && appForegroundActive !== false
      && state.phase === 'closed'
      && !suppressEmbeddedReopenRef.current)) {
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
  const surfacePinchStartRef = useRef<{ pointerId: number; startScale: number; stageTransitionHandled?: boolean } | null>(null);
  // The drawer owns embedded floating expansion. Only standalone floating and
  // embedded fullscreen run the remote-window input gesture arena.
  const authority = useWorkspaceFocus({
    split: workspaceSplit, decoded: hasDecodedFrame, update: updateFocus, atlasTarget, setFocus: setDualStreamSwitch, atlasPrimaryTargetIds: workspaceAtlasPrimaryTargetIds, atlasPolicyOverride,
    workspace: workspacePane, workspaceSlotId, candidate: workspaceCandidate, focused: workspaceFocused, blocked: navigation?.blocked,
    session: activeSessionId, state, focus: dualStreamSwitch, atlas: workspaceAtlasTargetIds, requested: workspaceAtlasFocus, slot: focusedWindowSlot?.windowId, transportReady: sessionTransportReady, appForegroundActive,
    onRecoverStream: (deadId, target) => {
if ((recoveredFocusStreamRef.current === deadId || state.phase !== 'targetLocked' || state.streamId !== deadId || state.streamHandoff !== null)) return false;
recoveredFocusStreamRef.current = deadId;
runtimeStatus.scheduleBackgroundReconnectMessage('网络重连中…');
startSelectedTargetRef.current?.(target, state.targets, streamRequestEpochRef.current);
return true;
},
  });
  const focusPending = authority.pending;
  const workspaceInteractionEnabled = authority.interact;
  const sendInput = authority.input ? sendConfirmedInput : undefined;
  const remoteWindowInteractionEnabled = workspaceInteractionEnabled && (!embedded || isRemoteWindowLockedInFullscreen(state));
  const showEmbeddedLockedToolbar = embedded
    && state.phase === 'targetLocked'
    && state.mode === 'floating';
  const lastReportedQuickBarSuppressionRef = useRef<boolean | null>(null);
  const lastReportedBodySuppressionRef = useRef<boolean | null>(null);
  const lastReportedInputContextKeyRef = useRef<string | null>(null);
  const [embeddedLockedPortalAnchorRef, embeddedLockedPortalHost] =
    useRemoteWindowLockedPortal(embedded, state.phase === 'targetLocked', isRemoteWindowLockedInFullscreen(state), rearmBoundVideoPlayback);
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
        if ((!remoteWindowInteractionEnabled)) settleGestureSequence();
  }, [remoteWindowInteractionEnabled, settleGestureSequence]);
  const lastTappedNormalizedYRef = useRef<RemoteWindowTapAnchor>(null);
  const androidMinimalChrome = isLockedAndroidTarget && !pipActive && !workspaceSplit;
  const earlyShowBottomDock = !pipActive && state.phase === 'targetLocked' && state.mode === 'fullscreen' && (!embedded || embeddedFullscreen);
  const persistentBottomDockReservePx = resolveRemoteWindowPersistentBottomDockReservePx({ phase: state.phase, mode: state.phase === 'targetLocked' ? state.mode : 'floating', showBottomDock: earlyShowBottomDock, pipActive, androidMinimalChrome, immersiveFullscreen, landscapeFullscreen: false, sideRailsActive: false, workspaceSplit, workspaceQuad, workspacePaneZoomed, workspacePreviewTile });
  const {
    commitFullscreenViewport,
    fullscreenDisplayMode,
    fullscreenDisplayModeRef,
    fullscreenViewport,
    fullscreenViewportRef,
    handleDoubleTapZoom, liftFullscreenViewportBy, manualLiftPx,
    resetFullscreenViewport,
    setFullscreenDisplayMode,
    setFullscreenViewport, toggleFullscreenManualLift,
    baseSurfaceSize, imeActive: imeOpenForAspectResize, landscapeFullscreen, verticalAlign, surfaceSize, viewportDebugSnapshot,
  } = useRemoteWindowViewport({
    workspaceSplit, workspaceQuad, workspacePaneZoomed,
    gameMode,
    state, receiverFrameSize, focusedWindowSlotRef, videoSurfaceRef, floatingOverlayRef,
    bottomInsetPx, bottomChromeInsetPx, keyboardOcclusionPx, actualLayoutShrinkPx, orientationLandscape, focusedWindowSlotSize: focusedWindowSlot ? { width: focusedWindowSlot.width, height: focusedWindowSlot.height } : null, lastTappedNormalizedYRef, quickBarDockRef,
    extraBottomDockHeightPx: bottomDockOcclusionPx, persistentBottomDockReservePx,
    pipActive, onResetGestures: resetSurfaceGestures,
  });
  const {
    lastAck, qualityStatus, failureMessage, adaptiveCause, senderParametersDegraded,
    networkQuality,
    lastStatsSample, resetQualityState: resetQualityApplyState,
  } = useRemoteWindowQuality({
    workspaceAtlasTargets,
    activeSessionId,
    streamId: qualityStreamId,
    targetId: qualityTargetId,
    mediaPlan: streamCapability?.mediaPlan ?? null,
    streamReady: lockedSlice.streamStarted,
    sessionTransportReady,
    // state.streamId is the active stream that receives input/resize/status.
    // The old strict focus-ref equality dropped quality updates for the first
    // stream whenever focus projection lagged the committed active stream.
    qualityStreamActive: lockedSlice.activeStreamReady,
    videoPreference: qualitySettings.preference, bitrateTier, resolutionScale, maxBitrateCapBps,
    maxFrameRateFps: qualitySettings.maxFrameRateFps,
    audioEnabled,
    visibilityPolicy,
    userQualityEpoch,
    zoomScale: lockedSlice.isLocked && !gameMode ? fullscreenViewportRef.current.scale : 1,
    target: lockedSlice.target,
    updateStreamQuality,
    collectStatsRef: collectStreamStatsRef,
    serverManagedAdaptive: true,
  });
  const switchRemoteWindowFocus = useRemoteWindowFocusSwitch({
    activeSessionId,
    activeStreamIdRef,
    activeFocusStreamIdRef,
    dualStreamState: dualStreamSwitch,
    setDualStreamState: setDualStreamSwitch,
    setFocusedWindowId,
    updateFocus, atlasPrimaryTargetIds: workspaceAtlasPrimaryTargetIds, atlasPolicyOverride,
  });
  const bodySubscriptionSuppressed = lockedSlice.isPickerOrEnumerating || lockedSlice.isFullscreen;
  const quickBarSuppressed = pipActive || (!embedded && bodySubscriptionSuppressed);
  // The embedded half-sheet preview is passive: it must never advertise a
  // remote-window paste/input target while it is still floating.
  const inputContext = remoteWindowInteractionEnabled && authority.input
    && state.phase === 'targetLocked'
    && state.streamId
    && activeSessionId
    ? {
        sessionId: activeSessionId,
        streamId: state.streamId,
        targetId: state.target.streamTargetId,
        targetKind: state.target.videoTarget.kind,
        inputTargetKind: state.target.inputTarget.kind,
        focusPolicy: state.target.focusPolicy,
        inputRoute: state.target.inputRoute,
        pasteShortcut: effectivePasteShortcut,
      }
    : null;
  const inputContextKey = inputContext
    ? [inputContext.sessionId, inputContext.streamId, inputContext.targetId, inputContext.targetKind, inputContext.inputTargetKind, inputContext.focusPolicy, inputContext.inputRoute, inputContext.pasteShortcut ?? 'cmd+v'].join('|')
    : '';
  const liveStreamSessionContext = state.phase === 'targetLocked' && state.streamId && activeSessionId ? { sessionId: activeSessionId, streamId: state.streamId, targetId: state.target.streamTargetId, pasteShortcut: effectivePasteShortcut } : null;
  const liveStreamSessionContextKey = liveStreamSessionContext ? `${liveStreamSessionContext.sessionId}|${liveStreamSessionContext.streamId}|${liveStreamSessionContext.targetId}|${liveStreamSessionContext.pasteShortcut}` : '';
  const currentLockedStreamId = lockedSlice.streamId;
  const currentLockedTarget = lockedSlice.target;
  const currentLockedTargetRef = useRef<RemoteWindowStreamTargetManifest | null>(currentLockedTarget);
  currentLockedTargetRef.current = currentLockedTarget;
  const focusedTargetIdRef = useRef<string | null>(null);
  focusedTargetIdRef.current = atlasTarget?.streamTargetId
    ?? dualStreamSwitch.activeTargetId
    ?? currentLockedTarget?.streamTargetId
    ?? null;
  const dockSendInputTarget = authority.input || useFloatingDockBinding ? sendConfirmedInput : undefined;
  const { inputError: deliveryError, setInputError, sendDockInput } = useRemoteWindowInputFeedback(
    activeSessionId, currentLockedStreamId, floatingInputTargetRef ?? currentLockedTarget?.streamTargetId, dockSendInputTarget);
  const inputError = authority.error ?? deliveryError;
  const deckWindows = useDeckWindows(state, setState, dualStreamSwitch, videoSurfaceRef, setFocusedWindowId, workspaceAtlasTargets);
  const siblings = workspaceAtlasTargets ? undefined : deckWindows;
  const lastAtlasFocus = useRef<{ streamId: string; targetId: string } | null>(null);
  useLayoutEffect(() => {
if ((!atlasTarget || state.phase !== 'targetLocked' || !state.streamId || !authority.request)) {
lastAtlasFocus.current = null;
return;
}
const previous = lastAtlasFocus.current;
const targetId = atlasTarget.streamTargetId;
const resetWithoutCommit = dualStreamSwitch.phase === 'focus-committed'
      && !dualStreamSwitch.pendingTargetId
      && dualStreamSwitch.focusStreamId === state.streamId
      && dualStreamSwitch.activeTargetId !== targetId;
if ((!resetWithoutCommit && previous?.streamId === state.streamId && previous.targetId === targetId)) return undefined;
lastAtlasFocus.current = { streamId: state.streamId, targetId };
switchRemoteWindowFocus({ target: atlasTarget, targetId, windowId: atlasTarget.videoTarget.windowId });
return undefined;
}, [atlasTarget, authority.request, dualStreamSwitch, state, switchRemoteWindowFocus]);
  const { dispatchRemoteWindowInputEvents, desktopCandidateTapRef } = useRemoteWindowOverlayInput({
    sessionId: activeSessionId, streamId: currentLockedStreamId, target: currentLockedTarget,
    layoutGeneration: canvasLayout?.layoutGeneration, sendInput, onDebug: onInputDebug, lastTappedNormalizedYRef,
  });
  const { connectedGamepads } = useRemoteWindowGamepad({
    active: Boolean(lockedSlice.activeStreamReady && authority.input), appForegroundActive, dispatchEvents: dispatchRemoteWindowInputEvents,
  });
  // closeEmbedded=true 用户关窗口并抑制自动重开；false 后台停流保留重开行为。
  const handleClose = useCallback((closeEmbedded = false) => {
    const closePlan = REMOTE_WINDOW_CONTROLLER_DISPOSITION_CHIPS.run(REMOTE_WINDOW_CONTROLLER_DISPOSITION_TABLE, {
      browserOnly, isBrowserTarget: true, hasWorkspaceAtlas: Boolean(workspaceAtlasTargets),
      closeEmbedded, embedded, canStopStreams: Boolean(activeSessionId && stopStream),
      lockedStreamId: state.phase === 'targetLocked' ? state.streamId : null,
      canvasStreamId: activeCanvasStreamIdRef.current,
      focusStreamId: activeFocusStreamIdRef.current,
      pendingFocusStreamId: pendingFocusStreamIdRef.current,
    });
        if ((closePlan.suppressEmbeddedReopen)) suppressEmbeddedReopenRef.current = true;
    setBrowserPickerOpen(false);
    setBrowserUserAgent('desktop');
    setBrowserUserAgentStatus('idle');
    setBrowserUserAgentError(null);
    resetCatalog();
    setItermPaneTargetsExpanded(false);
    closeCorner();
    resetRemoteCloseStateRef.current();
    clearFloatingResize();
    settleGestureSequence();
    screenshotController.reset();
    activeHandoffRef.current = null;
    handoffVideoVisibilityRef.current = null;
    streamRequestEpochRef.current += 1;
    stopRemoteWindowOverlayStreams(state, setState, activeSessionId, new Set(closePlan.streamIdsToStop), stopStream);
    activeStreamIdRef.current = null;
    activeCanvasStreamIdRef.current = null;
    activeFocusStreamIdRef.current = null;
    pendingFocusStreamIdRef.current = null;
    collectStreamStatsRef.current = null;
    readMediaActivityRef.current = null;
    lastAutoResizedKeyRef.current = null;
        if ((state.phase === 'targetLocked')) frozenFrameBuffer.clear(state.target.streamTargetId);
    ephemeralRecoverySmoothRef.current = false;
    resetQualityApplyState();
    setReceiverMediaStream(null);
    setOverviewMediaStream(null);
    setReceiverFrameSize(null);
    setReceiverStartupTelemetry(null);
    setStreamCapability(null);
    setCanvasLayout(null);
    setAtlasTransitionPending(false); setAtlasCanvasHolding(false);
    daemonStaticStageActiveRef.current = false;
    clearCompositeThumbCanvases();
    setFloatingOffset({ x: 0, y: 0 });
    setFloatingOverlayWidthPx(null);
    resetFullscreenViewport();
    // Keep persisted fullscreenDisplayMode across close/reopen instead of resetting to initialFullscreenDisplayMode.
    // daemon stream may outlive the overlay; keep focusRevision across close so the next switch isn't rejected as stale.
    setDualStreamSwitch((current) => ({
      ...resetRemoteWindowDualStreamSwitch({ ...current, unresolvedAcceptance: false }),
      activeTargetId: null,
      pendingTargetId: null,
      focusStreamId: null,
      overviewCropTargetId: null,
      error: null,
    }));
        if ((closePlan.notifyCloseEmbedded)) onCloseEmbedded?.();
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

  const lockedStreamStatus = lockedSlice.streamStatus;
  const handoffPreviousInvalidatedRef = useRef<string | null>(null);
  const ephemeralRecoverySmoothRef = useRef(false);
  const pendingIceTransportPolicyRef = useRef<'all' | 'relay' | undefined>(undefined);
  const startSelectedTargetRef = useRef<((target: RemoteWindowStreamTargetManifest, catalogTargets: RemoteWindowStreamTargetManifest[], streamRequestEpoch: number, intent?: 'direct-launch' | 'takeover') => void) | null>(null);
  const [videoRouteMode, setVideoRouteMode] = useState<'auto' | 'relay'>('auto');
  const probeActiveStreamLiveness = useCallback(async (): Promise<boolean> => {
const collectStats = collectStreamStatsRef.current;
return (!collectStats) ? (true) : probeRemoteWindowStatsSampleWithTimeout(collectStats, isRemoteWindowVideoStatsSampleAlive);
}, []);
  const { handleRetryFailedStream, reconnectStatusText, silentRetryActive } = useRemoteWindowAutoReconnect({
    state, activeSessionId, appForegroundActive, sessionTransportReady,
    suppressAutoReconnect: Boolean(hostUnlockPrompt),
    receiverAttached: Boolean(receiverMediaStream), videoHasPlayed,
    activeRoutePathLabel: routeLatencyFacts?.routeLabel ?? null,
    onProbeActiveStreamLiveness: probeActiveStreamLiveness, onEscalateRecovery: onWorkspaceEscalateRecovery,
    onRetryTarget: (target, targets, opts) => {
      ephemeralRecoverySmoothRef.current = Boolean(opts?.ephemeralSmoothFallback);
      pendingIceTransportPolicyRef.current = opts?.iceTransportPolicy;
      startSelectedTargetRef.current?.(target, targets, streamRequestEpochRef.current);
    },
  });
  const workspaceFailure = workspacePane && state.phase === 'targetLocked'
    && (workspaceCandidate || !silentRetryActive) ? startRefusedReason || state.streamErrorMessage
      || (dualStreamSwitch.error?.code === 'workspace-stream-mismatch' ? dualStreamSwitch.error.message : null) : null;
  const reportedFailure = useRef<string | null>(null);
  useEffect(() => {
        if ((!workspaceFailure)) reportedFailure.current = null;
    else if ((onWorkspaceFailure && reportedFailure.current !== workspaceFailure)) {
        reportedFailure.current = workspaceFailure;
        onWorkspaceFailure(workspaceFailure);
      }
  }, [workspaceFailure, onWorkspaceFailure]);
  const publishRemoteWindowInputContext = useCallback(() => {
if ((!inputContext)) return undefined;
lastReportedInputContextKeyRef.current = inputContextKey;
onInputContextChange?.(inputContext);
return undefined;
}, [inputContext, inputContextKey, onInputContextChange]);
  const handleFullscreen = useCallback(() => {
    settleGestureSequence();
    publishRemoteWindowInputContext();
    resetFullscreenViewport();
    closeCorner();
    setState((current) => enterRemoteWindowFullscreen(current));
  }, [publishRemoteWindowInputContext, resetFullscreenViewport, settleGestureSequence]);
  const handleShrink = useCallback(() => {
    settleGestureSequence();
    publishRemoteWindowInputContext();
    resetFullscreenViewport();
    closeCorner();
        if ((embedded)) {
      embeddedFullscreenPromotionPendingRef.current = false;
      suppressEmbeddedFullscreenPromotionRef.current = true;
    }
    // 缩回浮窗时强制退出双流切流，防止浮窗残留「video 隐藏 + canvas 无内容」的黑屏状态。
    setImmersiveFullscreen(false);
    setDualStreamSwitch((current) => current.phase === 'focus-updating' ? current : resetRemoteWindowDualStreamSwitch(current));
    setState((current) => shrinkRemoteWindowOverlay(current));
        if ((embedded)) onExitEmbeddedFullscreen?.();
  }, [embedded, onExitEmbeddedFullscreen, resetFullscreenViewport, setDualStreamSwitch, settleGestureSequence]);
  const handleExplicitClose = useCallback(() => {
    writeLastActiveRemoteStream(activeSessionId, false, hostId);
    handleClose(true);
        if ((state.phase === 'targetLocked' && (workspacePane || !browserOnly))) onExplicitClose?.();
  }, [activeSessionId, hostId, handleClose, onExplicitClose, state.phase, browserOnly, workspacePane]);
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
  const cornerNavigation = useRemoteWindowBackNavigation({
    active: (workspaceInteractionEnabled || useFloatingDockBinding) && (state.phase === 'targetLocked' || state.phase === 'pickerOpen' || state.phase === 'targetEnumerating'), ownedByWorkspaceBack: workspacePane,
    workspaceCorner: workspacePane && (authority.controls || useFloatingDockBinding) ? navigation?.corner : undefined,
    lockedToolbarRef,
    fullscreen: isRemoteWindowLockedInFullscreen(state),
    shrinkFullscreen: handleShrink,
    exitLocalStream: handleExplicitClose,
  });
  const { openCorner, streamStatusOpen, toggleCorner, openCornerPanel, closeCorner, closeStreamStatus, toggleStreamStatus } = cornerNavigation;
  const handleDisplayOrientationChange = useCallback((orientation: RemoteWindowOrientationPolicy) => {
    setDisplayOrientation(orientation);
        if ((isRemoteWindowLockedInFullscreen(state))) void applyDisplayOrientation(orientation);
  }, [setDisplayOrientation, state]);
  useEffect(() => {
if ((!embeddedFullscreen)) {
embeddedFullscreenRef.current = false;
embeddedFullscreenPromotionPendingRef.current = false;
suppressEmbeddedFullscreenPromotionRef.current = false;
return;
}
if ((!embeddedFullscreenRef.current)) {
  embeddedFullscreenRef.current = true;
  embeddedFullscreenPromotionPendingRef.current = true;
  suppressEmbeddedFullscreenPromotionRef.current = false;
}
if ((embeddedFullscreenPromotionPendingRef.current && !suppressEmbeddedFullscreenPromotionRef.current && isRemoteWindowLockedInFloating(state))) {
  embeddedFullscreenPromotionPendingRef.current = false;
  handleFullscreen();
}
return undefined;
}, [embeddedFullscreen, handleFullscreen, state]);
  const handleRequestKeyboard = useCallback((owner?: 'composer') => {
if ((workspacePane && !authority.input && !floatingInputOwner)) return undefined;
lastTappedNormalizedYRef.current = null;
publishRemoteWindowInputContext();
onRequestKeyboard?.(owner);
return undefined;
}, [onRequestKeyboard, publishRemoteWindowInputContext, authority.input, floatingInputOwner, workspacePane]);

  const lastAutoResizedKeyRef = useRef<string | null>(null);
  const captureFrozenFrameNowRef = useRef<(() => boolean) | null>(null); const captureFrozenFrameNow = useCallback(() => captureFrozenFrameNowRef.current?.() ?? false, []);
  useEffect(() => { lastTappedNormalizedYRef.current = (imeOpenForAspectResize && openCorner !== 'input') ? lastTappedNormalizedYRef.current : null; }, [imeOpenForAspectResize, openCorner]);
  useEffect(() => { lastTappedNormalizedYRef.current = null; }, [currentLockedTarget?.streamTargetId]);
  const unkeyboardedFullscreenHeightRef = useRef<number | null>(null);
  if (!pipActive && (isRemoteWindowLockedInFullscreen(state) || immersiveFullscreen) && !imeOpenForAspectResize && typeof window !== 'undefined' && window.innerHeight > 0) unkeyboardedFullscreenHeightRef.current = window.innerHeight;
  const { handleCanvasProjectionError, handleBrowserUserAgentChange } = useRemoteWindowLifecycleEffects({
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
    daemonStaticStageActiveRef,
    fullscreenViewportRef,
    activeStreamIdRef,
    activeCanvasStreamIdRef,
    activeFocusStreamIdRef,
    pendingFocusStreamIdRef,
    collectStreamStatsRef, readMediaActivityRef,
    activeHandoffRef,
    handoffPreviousInvalidatedRef,
    suppressBackgroundCloseUntilRef,
    lastAutoResizedKeyRef,
    ephemeralRecoverySmoothRef,
    fontScalePreset,
    fontScalePresetRef,
    baseSurfaceSize,
    imeOpenForAspectResize, bottomOcclusionActive: bottomDockOcclusionPx > 0,
    bottomInsetPx,
    resizePolicy: workspaceSplit ? 'preserve-remote' : resizePolicy,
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
    liveStreamSessionContext, liveStreamSessionContextKey, onStreamSessionContextChange,
    updateReceiverVideoVisibility,
    lastAutoBrowserUaStreamIdRef,
    setBrowserUserAgentRequest,
    setBrowserUserAgent,
    setBrowserUserAgentStatus, setBrowserUserAgentError, captureFrozenFrameNow,
  });
  const handleResizePolicyChange = setResizePolicy;
  const handleDisplayModeChange = useCallback((mode: 'fit' | 'fill') => {
    settleGestureSequence(); setFullscreenDisplayMode(mode);
  }, [setFullscreenDisplayMode, settleGestureSequence]);
  const handleToggleFullscreenDisplayMode = useCallback(() => {
    handleDisplayModeChange(fullscreenDisplayModeRef.current === 'fill' ? 'fit' : 'fill');
  }, [fullscreenDisplayModeRef, handleDisplayModeChange]);
  const handleSelectInputMode = (next: RemoteWindowInputMode) => {
if ((!remoteWindowInteractionEnabled)) return undefined;
settleGestureSequence();
touch.setPicture('operate');
inputModeRef.current = next;
setInputMode(next);
writeRemoteWindowInputMode(next);
return undefined;
};
  handleCanvasProjectionErrorRef.current = handleCanvasProjectionError;
  const targetSlotQuarterScaled = Boolean(compositeLayout && isAtlasSlotQuarterScaled(compositeLayout.windows, focusedWindowSlot));
  const atlasSwitchHoldPending = Boolean(workspaceAtlasTargets && (atlasTransitionPending || (focusPending && targetSlotQuarterScaled)));
  useRemoteWindowCompositeCanvas({
    layout: compositeLayout, focusedWindow: focusedWindowSlot,
    overviewCropVisible: lockedSlice.overviewCropVisible, receiverMediaStream, overviewMediaStream,
    videoElementRef, overviewVideoElementRef, overviewCanvasRef: compositeOverviewCanvasRef,
    focusDisplayCanvasRef, pipActive,
    preserveSourceResolution: Boolean(workspaceAtlasTargets) || resolutionScale === 'native',
    switchPending: atlasSwitchHoldPending, onHoldStateChange: setAtlasCanvasHolding,
    thumbnailCanvasRefs: compositeThumbCanvasRefs,
    workspaceAtlasPreviews: workspaceAtlasTargets ? workspaceAtlasPreviews : undefined,
    subscribeDecodedFrame, onProjectionError: handleCanvasProjectionError,
  });
  useSoloRailPreviewMirror({ canvasMap: soloRailPreviewCanvasMap, targetRef: soloRailPreviewTargetRef, receiverMediaStream, isAtlas: Boolean(workspaceAtlasTargets), subscribeDecodedFrame });
  useEffect(() => publishDecodedOverlaySources({ hostKey: hostId || activeSessionId || '', streamId: lockedSlice.streamId, targetId: lockedSlice.streamTargetId, sessionId: activeSessionId, pasteShortcut: effectivePasteShortcut, videoElementRef, canvasLayout: compositeLayout, subscribeDecodedFrame }), [activeSessionId, compositeLayout, effectivePasteShortcut, hostId, lockedSlice.streamId, lockedSlice.streamTargetId, subscribeDecodedFrame]);
  useRemoteWindowHostAudio({
    activeStreamReady: lockedSlice.activeStreamReady,
    inputAuthorized: authority.input,
    activeSessionId,
    mediaStream: receiverMediaStream,
    audioElementRef: remoteAudioElementRef,
    sendStageControl,
  });
  const latestTargetsRef = useRef<readonly RemoteWindowStreamTargetManifest[]>([]);
  latestTargetsRef.current = state.phase === 'targetLocked' || state.phase === 'pickerOpen' ? state.targets : [];
  const handleSharedGroupMembersChanged = useCallback((members: readonly RemoteWindowActiveEncoderGroupMember[]) => { onSharedGroupMembersChanged?.(members, latestTargetsRef.current); }, [onSharedGroupMembersChanged]);
  const runtimeStatus = useRemoteWindowRuntimeStatus({
    activeSessionId, state, hasDecodedFrame, sendStageControl,
    startSelectedTargetRef, streamRequestEpochRef, pendingNetworkPriorityPreferenceRef,
  });
  useRemoteWindowControlMessages({
    inputActive: Boolean(authority.input || floatingInputOwner),
    workspaceAtlasTargetIds,
    activeSessionId,
    onRemoteWindowMessage,
    activeStreamIdRef,
    activeCanvasStreamIdRef,
    activeFocusStreamIdRef,
    pendingFocusStreamIdRef,
    activeHandoffRef,
    handoffPreviousInvalidatedRef,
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
    setAtlasTransitionPending,
    atlasTrackerRef,
    daemonStaticStageActiveRef,
    currentLockedTargetRef,
    focusedTargetIdRef,
    setState,
    setRemoteTextInputFocusNonce,
    setRemoteTextInputBlurNonce,
    setInputError,
    onUnlockRequired: handleUnlockRequired,
    onNetworkPriorityPrompt: runtimeStatus.setNetworkPriorityPrompt, onNetworkPriorityUpdated: runtimeStatus.applyNetworkPriorityLww,
    onBackgroundReconnect: runtimeStatus.handleBackgroundReconnect,
    onSharedGroupMembersChanged: onSharedGroupMembersChanged ? handleSharedGroupMembersChanged : undefined,
  });
  const startSelectedTarget = useRemoteWindowStreamStarter({
    workspaceAtlasTargets,
    workspaceSlotId, setDualStreamSwitch,
    workspaceAtlasTargetIds,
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
    atlasTrackerRef,
    daemonStaticStageActiveRef,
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
    pendingNetworkPriorityPreferenceRef,
    collectStreamStatsRef, readMediaActivityRef,
    setPlayoutPresetRef,
    startStream,
    stopStream,
    updateFocus,
    invalidatePlayback,
    restoreRetainedReceiverPlayback,
    updateReceiverVideoVisibility,
    resetCatalog,
    resetQualityApplyState,
    resetScreenshot: screenshotController.reset,
    resetFullscreenViewport,
    setAppSwitchOpen: (open) => open ? openCornerPanel('target') : closeCorner(),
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
    setCanvasLayout, captureFrozenFrameNow, onUnlockRequired: handleUnlockRequired,
  });
  const requestSelectedTarget = useCallback((target: RemoteWindowStreamTargetManifest, targets: RemoteWindowStreamTargetManifest[], epoch: number, intent?: 'direct-launch' | 'takeover') => {
    const result = startSelectedTarget(target, targets, epoch, intent === 'takeover', intent === 'direct-launch');
    setStartRefusedReason(result?.refusedReason ?? null);
  }, [startSelectedTarget]);
  startSelectedTargetRef.current = requestSelectedTarget;
  const handleSelectTarget = useRemoteWindowSelectionAdmission({
    activeSessionId, state, setState, requestFreshTargets, streamEnabled: Boolean(startStream),
    streamRequestEpochRef, onAdmitted: requestSelectedTarget, resolveLaunchTarget,
    pendingStreamLaunchIntent, onStreamLaunchIntentConsumed,
    onStreamPlaying: workspacePane && (!hasDecodedFrame || workspaceFailure || (workspaceAtlasTargets && !atlasSlotReady)) ? undefined : onStreamPlaying,
  });
  const browserSafeSelectTarget = useCallback((target: RemoteWindowStreamTargetManifest) => {
const pickPlan = REMOTE_WINDOW_CONTROLLER_DISPOSITION_CHIPS.run(REMOTE_WINDOW_CONTROLLER_DISPOSITION_TABLE, {
      browserOnly,
      isBrowserTarget: isRemoteWindowBrowserTarget(target) || Boolean(target.adaptedAppTarget && isRemoteWindowBrowserTarget(target.adaptedAppTarget)),
      hasWorkspaceAtlas: Boolean(workspaceAtlasTargets),
      closeEmbedded: false, embedded, canStopStreams: false,
      lockedStreamId: null, canvasStreamId: null, focusStreamId: null, pendingFocusStreamId: null,
    });
if ((pickPlan.pickRoute === 'reject-non-browser')) return undefined;
if ((pickPlan.pickRoute === 'route-workspace-atlas')) {
workspaceAtlasSelect?.(target.streamTargetId);
return;
}
handleSelectTarget(target);
return undefined;
}, [browserOnly, embedded, handleSelectTarget, workspaceAtlasSelect, workspaceAtlasTargets]);
  useEffect(() => {
if ((!workspacePane || workspaceFocused || useFloatingDockBinding)) return undefined;
settleGestureSequence();
closeCorner();
return undefined;
}, [workspacePane, workspaceFocused, useFloatingDockBinding, settleGestureSequence, closeCorner]);
  useRemoteWindowAutoRestore({
    activeSessionId, hostId, state, phase: state.phase,
    embedded: embedded || browserOnly || workspacePane,
    explicitSelection: Boolean(pendingStreamLaunchIntent),
    onAutoRestore: handleOpenPicker, onRestoreTarget: browserSafeSelectTarget,
  });
  const desktopCandidate = useRemoteWindowDesktopCandidate({ state, allowLegacyAutoPick: !hostId && !browserOnly, onSelectTarget: handleSelectTarget, onRequestRefresh: () => {   if ((activeSessionId)) void refreshActiveCatalog(activeSessionId); } });
  desktopCandidateTapRef.current = desktopCandidate.handleDesktopNormalizedTap;
  const handleRemoteWindowScreenshot = useCallback(() => {
if ((state.phase !== 'targetLocked')) return undefined;
void screenshotController.capture(state.target);
return undefined;
}, [screenshotController, state]);
  const {
    resolveSurfaceInputGeometry,
    emitRemoteWindowActionInput,
    handleVideoSurfacePointerDown,
    handleVideoSurfacePointerMove,
    handleVideoSurfacePointerUp,
    handleVideoSurfacePointerCancel,
    handleVideoSurfaceLostPointerCapture,
    handleVideoSurfaceWheel,
    handleVideoSurfaceKey,
  } = useRemoteWindowSurfaceInput({
    state,
    browserPageZoomEnabled,
    webpageZoomUnavailable: browserPage && !browserPageZoomEnabled,
    remoteWindowInteractionEnabled,
    touchMode: touch.mode,
    touchReady: touch.device !== 'pending' && touch.device !== 'error',
    setPicture: touch.setPicture,
    compositeLayout,
    focusedWindowSlot,
    focusedWindowSlotRef,
    overviewMediaStream,
    receiverFrameSize,
    baseSurfaceSize, verticalAlign,
    bottomInsetPx,
    videoSurfaceRef,
    focusDisplayCanvasRef,
    videoElementRef,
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
    workspacePaneZoomed,
    onSetWorkspacePaneZoomed,
    onRevealWorkspaceAddBar,
    pinchToFullscreenEnabled: pinchToFullscreenMode, gameMode, immersiveFullscreen,
    onEnterFullscreen: handleFullscreen, onEnterImmersiveFullscreen: () => setImmersiveFullscreen(true),
    onExitImmersiveFullscreen: exitImmersive, onSetFullscreenDisplayMode: handleDisplayModeChange,
  });
  const lockedBaseSurface = baseSurfaceSize ?? surfaceSize;
  const atlasFreezeActive = Boolean(atlasSwitchHoldPending || (workspaceAtlasTargets && atlasCanvasHolding));
  const lockedDisplaySource = useSettledDisplaySourceLatch({ target: state.phase === 'targetLocked' ? state.target : null, receiverFrameSize, focusedWindowSlot: compositeLayout ? focusedWindowSlot : null, hasCompositeExpectation: Boolean(workspaceAtlasTargets || (state.phase === 'targetLocked' && state.target.compositeWindows?.length)), hasDecodedFrame, holdFrozen: atlasFreezeActive });
  const lockedDisplayMode = isRemoteWindowLockedInFullscreen(state) ? fullscreenDisplayMode : initialFullscreenDisplayMode;
  const lockedBaseRect = useMemo(() => (state.phase === 'targetLocked' && lockedBaseSurface && lockedDisplaySource ? resolveAspectRect(lockedBaseSurface, lockedDisplaySource, lockedDisplayMode, verticalAlign) : null), [lockedBaseSurface, lockedDisplayMode, lockedDisplaySource, state.phase, verticalAlign]);
  const lockedSurfaceLayout = useMemo(() => (state.phase === 'targetLocked' && lockedBaseSurface && lockedDisplaySource ? resolveZoomedContentRect(lockedBaseSurface, lockedDisplaySource, fullscreenViewport, lockedDisplayMode, verticalAlign) : null), [fullscreenViewport, lockedBaseSurface, lockedDisplayMode, lockedDisplaySource, state.phase, verticalAlign]);
  const lockedDisplaySourceSize = lockedDisplaySource;
  const stageGutterLayout = useRemoteWindowSideGutterLayout({ stageWidth: lockedBaseSurface?.width ?? 0, stageHeight: lockedBaseSurface?.height ?? 0, contentRect: lockedBaseRect ? { left: lockedBaseRect.left, width: lockedBaseRect.width } : null, pipActive, immersiveFullscreen, imeOpen: imeOpenForAspectResize, disableSideRails: true, controlsVisible: Boolean(!workspaceCompactDock && state.phase === 'targetLocked' && authority.controls && (workspacePane || state.mode === 'fullscreen')) });
  const floatingVideoHeightPx = lockedDisplaySourceSize && floatingOverlayWidthPx
    ? Math.round(floatingOverlayWidthPx / Math.max(0.2, Math.min(5, lockedDisplaySourceSize.width / Math.max(1, lockedDisplaySourceSize.height))))
    : null;
  const geometrySnapshot = resolveRemoteWindowGeometrySnapshot({
    locked: lockedSlice.isLocked,
    mode: lockedSlice.mode,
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
  const compositeSource = Boolean(compositeLayout && !overviewMediaStream);
  const { buffer: frozenFrameBuffer, available: frozenFrameAvailable, captureNow: captureFrozenFrameNowImpl } = useRemoteWindowFrozenFrame({ canvasRef: frozenDisplayCanvasRef, sourceCanvasRef: focusDisplayCanvasRef, previewCanvasMap: workspaceAtlasPreviews, videoRef: videoElementRef, frameSize: receiverFrameSize, decoded: hasDecodedFrame, targetKey: state.phase === 'targetLocked' ? state.target.streamTargetId : '', cropped: compositeSource, atlasLayout: compositeSource ? compositeLayout : null, focusedSlot: compositeSource ? focusedWindowSlot : null, streaming: lockedStreamStatus === 'streaming', appForegroundActive });
  captureFrozenFrameNowRef.current = captureFrozenFrameNowImpl;
  const overviewCropVisible = Boolean(
    overviewMediaStream
    && compositeLayout
    && focusedWindowSlot
    && dualStreamSwitch.phase === 'overview-crop-visible'
    && !frozenFrameAvailable,
  );
  const lockedVideoContent = state.phase === 'targetLocked' ? (
    <RemoteWindowVideoContent
      streamStarted={state.streamStarted} streamStatus={state.streamStatus} streamErrorMessage={state.streamErrorMessage}
      reconnectStatusText={reconnectStatusText || runtimeStatus.backgroundReconnectMessage} {...unlockOverlayProps}
      frozenFrameAvailable={frozenFrameAvailable} silentRetryActive={silentRetryActive}
      onRetryStream={onWorkspaceRetry ?? (() => handleRetryFailedStream(true))}
      onTakeoverStream={projectRemoteWindowOverlayStreamView(state).showTakeoverButton ? () => {
        requestSelectedTarget(state.target, state.targets, streamRequestEpochRef.current, 'takeover');
      } : undefined}
      target={state.target}
      receiverAttached={Boolean(receiverMediaStream)}
      audioEnabled={audioEnabled}
      overviewCropVisible={overviewCropVisible}
      compositeSource={compositeSource}
      videoHasPlayed={videoHasPlayed}
      hasDecodedFrame={hasDecodedFrame}
      focusedVideoStyle={focusedVideoStyle}
      overviewCanvasRef={compositeOverviewCanvasRef}
      videoElementRef={videoElementRef}
      overviewVideoElementRef={overviewVideoElementRef}
      audioElementRef={remoteAudioElementRef}
      focusDisplayCanvasRef={focusDisplayCanvasRef}
      frozenDisplayCanvasRef={frozenDisplayCanvasRef}
      onVideoLifecycle={(event) => {
        publishVideoDebugSnapshot(event);
        requestBoundVideoPlayback();
      }}
    />
  ) : null;
  const playing = state.phase === 'targetLocked' && state.streamStatus === 'streaming'
    && !browserOnly && !streamStatusOpen && !openCorner && remoteCloseState.phase === 'idle';
  const { width: pipWidth, height: pipHeight } = geometrySnapshot.pipAspectSize;
  useLayoutEffect(() => {
    onPipSurfaceChange?.(!workspaceInteractionEnabled || state.phase === 'closed' ? 'closed'
      : playing ? { width: pipWidth, height: pipHeight } : 'blocked');
  }, [onPipSurfaceChange, state.phase, playing, pipWidth, pipHeight, workspaceInteractionEnabled]);
  useLayoutEffect(() => () => onPipSurfaceChange?.('closed'), [onPipSurfaceChange, workspaceFocused]);
  const lockedSwitchTargets = useMemo(() => {
if ((workspaceAtlasTargets)) return workspaceAtlasTargets;
if ((state.phase !== 'targetLocked')) return [] as RemoteWindowStreamTargetManifest[];
const candidates = state.targets.some((target) => target.streamTargetId === state.target.streamTargetId)
      ? state.targets
      : [state.target, ...state.targets];
return browserOnly ? candidates.filter(isRemoteWindowBrowserTarget) : candidates;
}, [state, browserOnly, workspaceAtlasTargets]);
  const floatingOverlayStyle = { ...styles.floatingOverlay, ...(isRemoteWindowLockedInFloating(state) && lockedDisplaySourceSize ? resolveFloatingOverlaySizing(lockedDisplaySourceSize) : {}), ...(floatingOverlayWidthPx ? { width: `${floatingOverlayWidthPx}px`, maxWidth: 'calc(100vw - 16px)' } : {}), bottom: REMOTE_WINDOW_FLOATING_BOTTOM_BASE_PX + Math.max(0, bottomInsetPx), transform: `translate(${floatingOffset.x}px, ${floatingOffset.y}px)` };
  const embeddedOverlayStyle = { ...styles.floatingOverlay,
    position: 'relative' as const, inset: 'auto', right: 'auto', bottom: 'auto', width: '100%', maxWidth: 'none', maxHeight: 'none', height: '100%', flex: '1 1 auto', border: 0, borderRadius: 0, zIndex: 'auto' };
  const fullscreenOverlayStyle = imeOpenForAspectResize && unkeyboardedFullscreenHeightRef.current
    ? { ...styles.fullscreenOverlay, top: 0, bottom: 'auto', height: `${unkeyboardedFullscreenHeightRef.current}px`, paddingBottom: 0 }
    : { ...styles.fullscreenOverlay, paddingBottom: 0 };
  const renderProjection = resolveRemoteWindowRenderProjection({
    phase: state.phase, mode: state.phase === 'targetLocked' ? state.mode : 'floating',
    pipActive, landscapeFullscreen, embedded, embeddedFullscreen, showEmbeddedLockedToolbar,
    hasRenderStreamQuickBar: Boolean(renderStreamQuickBar),
    isDesktopTarget: state.phase === 'targetLocked' && isDesktopDisplayTarget(state.target),
    networkHudOpen, hasCompositeLayout: Boolean(compositeLayout), hasLockedAppWindowGroup: Boolean(siblings),
    inputMode, fullscreenOverlayStyle, floatingOverlayStyle, embeddedOverlayStyle,
    baseFullscreenOverlayStyle: styles.fullscreenOverlay,
  });
  const videoSurfaceStyle = geometrySnapshot.videoSurfaceStyle;
  const screenshotButtonStyle = screenshotBusy ? { ...styles.headerIconButton, ...styles.headerIconButtonBusy } : styles.headerIconButton;
  const streamFeedback = state.phase === 'targetLocked'
    ? state.streamCleanupErrorMessage
      ? { testId: 'remote-window-stream-cleanup-error', title: '旧窗口流清理失败', detail: state.streamCleanupErrorMessage }
      : state.streamHandoffErrorMessage
        ? { testId: 'remote-window-stream-handoff-error', title: '窗口切换失败', detail: state.streamHandoffErrorMessage }
        : workspaceAtlasTargets && dualStreamSwitch.error
          ? { testId: 'remote-window-atlas-focus-error', title: '窗口切换失败', detail: dualStreamSwitch.error.message }
          : null
    : null;
  const androidHost = useAndroidHostOverlayControls({ target: state.phase === 'targetLocked' ? state.target : null, streamId: currentLockedStreamId, sessionId: activeSessionId, stageSurfaceSize: baseSurfaceSize, interactionEnabled: remoteWindowInteractionEnabled, inputAuthorized: authority.input, pipActive, minimalChrome: androidMinimalChrome, immersiveFullscreen, remoteTextInputFocusNonce, remoteTextInputBlurNonce, onToggleAppSwitch: () => toggleCorner('target'), onToggleNetworkHud: () => setNetworkHudOpen(!networkHudOpen), onToggleMore: toggleStreamStatus, onScreenshot: handleRemoteWindowScreenshot, onShrink: handleShrink, onClose: workspacePane && onExplicitClose ? onExplicitClose : handleExplicitClose, onExitFullscreen: exitImmersive, dispatchEvents: dispatchRemoteWindowInputEvents, sendStageControl, onOpenUnlock: handleUnlockRequired, onFallbackWheel: handleVideoSurfaceWheel });
  androidBackHandlerRef.current = () => androidHost.handleSendAndroidAction('back');
  const virtualControlLayerActive = resolveVirtualControlLayerActive({ phase: state.phase, mode: state.phase === 'targetLocked' ? state.mode : 'floating', interactionEnabled: remoteWindowInteractionEnabled, hasInputAuthority: authority.input, pipActive, isAndroidTarget: isLockedAndroidTarget });
  const virtualCursorStageStyle = resolveVirtualCursorStageStyle(lockedBaseRect ?? lockedBaseSurface, !compositeLayout ? (receiverFrameSize ?? lockedDisplaySourceSize) : null);
  const lockedVideoGroupContent = state.phase === 'targetLocked' ? (
    <RemoteWindowLockedVideoStage
      workspaceSplit={workspaceSplit} mode={state.mode} embedded={embedded} target={state.target} targets={state.targets}
      videoSurfaceRef={videoSurfaceRef} videoSurfaceStyle={videoSurfaceStyle}
      effectiveEmbeddedProjectionStyle={effectiveEmbeddedProjectionStyle} effectivePanLayerStyle={effectivePanLayerStyle}
      effectiveZoomLayerStyle={effectiveZoomLayerStyle} effectiveVideoContentStyle={effectiveVideoContentStyle}
      lockedVideoContent={lockedVideoContent} showDesktopCandidateLayer={renderProjection.showDesktopCandidateLayer}
      desktopCandidateTarget={desktopCandidate.candidateTarget} desktopCandidatePreviewAll={desktopCandidate.previewAll}
      onSelectDesktopCandidate={desktopCandidate.handleSelectWithRemember} onDismissDesktopCandidate={() => desktopCandidate.setCandidateTarget(null)}
      showVirtualMouseCursor={remoteWindowInteractionEnabled && authority.input && !pipActive && touch.mode !== 'adjust' && (renderProjection.showVirtualMouseCursor || (virtualControlLayerActive && virtualControlsCursorActive))}
      virtualMousePos={virtualMousePos} virtualCursorStageStyle={virtualCursorStageStyle} showCompositeStrip={!workspaceAtlasTargets && renderProjection.showCompositeStrip}
      compositeLayout={compositeLayout} focusedWindowId={focusedWindowSlot?.windowId ?? null} compositeThumbCanvasRefs={compositeThumbCanvasRefs}
      onSwitchFocusWindow={switchRemoteWindowFocus} screenshotFeedback={screenshotFeedback} streamFeedback={streamFeedback}
      onDoubleClickFullscreen={handleFullscreen} onPointerDown={handleVideoSurfacePointerDown} onPointerMove={handleVideoSurfacePointerMove}
      onPointerUp={handleVideoSurfacePointerUp} onPointerCancel={handleVideoSurfacePointerCancel}
      onLostPointerCapture={handleVideoSurfaceLostPointerCapture} onWheel={androidHost.handleWheel}
      onKeyDown={(event) => handleVideoSurfaceKey(event, 'down')} onKeyUp={(event) => handleVideoSurfaceKey(event, 'up')}
    />
  ) : null;
  const selectSibling = (target: RemoteWindowStreamTargetManifest) => switchRemoteWindowFocus({ target, targetId: target.streamTargetId, windowId: target.videoTarget.windowId });
  const activeWindow = (!currentLockedStreamId && siblings?.find(item => item.videoTarget.windowId === focusedWindowId)) || currentLockedTarget;
  const windowIndex = siblings?.findIndex((target) => target.streamTargetId === activeWindow?.streamTargetId) ?? -1;
  const lockedAppSwitchContent = (
    <RemoteWindowAppSwitchPanel
      visible={state.phase === 'targetLocked'} targets={lockedSwitchTargets} siblings={siblings}
      currentTarget={activeWindow} catalogSyncError={activeCatalogSyncError}
      onSwitchFocus={selectSibling} onSelectTarget={browserSafeSelectTarget}
      onDismiss={closeCorner} onChangeHostOrTarget={onChangeHostOrTarget}
      onCloseStream={workspacePane && onExplicitClose ? onExplicitClose : handleExplicitClose}
    />
  );
  const handleStageRelayout = useMemo(
    () => (activeSessionId && sendStageControl
      ? () => sendStageControl(activeSessionId, 'remote-window-stage-relayout-request', { requestId: `android-stage-relayout-${Date.now()}` })
      : undefined),
    [activeSessionId, sendStageControl],
  );
  const lockedMoreContent = (tools: ReactNode) => state.phase === 'targetLocked' ? (
    <RemoteWindowMorePanel
      quickTools={tools} fullscreen={state.mode === 'fullscreen'}
      displayOrientation={displayOrientation} onDisplayOrientationChange={handleDisplayOrientationChange}
      resizePolicy={resizePolicy} onResizePolicyChange={handleResizePolicyChange} audioEnabled={audioEnabled} onAudioEnabledChange={setAudioEnabled}
      qualitySettings={qualitySettings} onQualityApply={(settings) => { commitQualitySettings(settings); }}
      streamStatusText={`串流：${state.streamStatus === 'streaming' ? '已连接' : formatRemoteWindowStageLabel(state.streamStatus)} · ${qualityStatus}${formatRemoteWindowRouteLatency(routeLatencyFacts) ? ` · ${formatRemoteWindowRouteLatency(routeLatencyFacts)}` : ''}${lastAck ? ` · 已确认：${formatRemoteWindowQualityProfile(lastAck.profile)}` : ''}${failureMessage ? ` · ${failureMessage}` : ''}${formatRemoteWindowSenderDegradedSuffix(senderParametersDegraded)}`}
      networkStatusText={`压力：${adaptiveCause === 'none' ? '无' : adaptiveCause} · 网络：${networkQuality?.effectiveType || '未知'}${networkQuality?.rttMs ? ` · RTT ${networkQuality.rttMs}ms` : ''}`}
      onDismiss={closeStreamStatus} onRemoteClose={openRemoteCloseConfirm}
      networkRouteControls={networkRouteControls} workspaceMenuActions={workspaceMenuActions}
      onOpenAppSettings={onOpenAppSettings}
      browserMode={state.phase === 'targetLocked' && isRemoteWindowChromeTarget(state.target)}
      browserUserAgent={browserUserAgent} browserUserAgentStatus={browserUserAgentStatus} browserUserAgentError={browserUserAgentError} onBrowserUserAgentChange={handleBrowserUserAgentChange}
      fullscreenDisplayMode={fullscreenDisplayMode} onFullscreenDisplayModeChange={handleDisplayModeChange} onToggleFullscreenDisplayMode={handleToggleFullscreenDisplayMode}
      pasteShortcut={effectivePasteShortcut} onPasteShortcutChange={(next) => { setPasteShortcut(next); writeRemoteWindowPasteShortcut(next); }}
      resolutionScale={resolutionScale}
      onResolutionScaleChange={(next) => {
        setResolutionScale(next); writeRemoteWindowResolutionScale(next);
        commitQualitySettings({ preference: next === 'half' ? 'smooth' : 'quality', maxBitrateCapMbps: qualitySettings.maxBitrateCapMbps, maxFrameRateFps: qualitySettings.maxFrameRateFps });
      }}
      bitrateTier={bitrateTier}
      onBitrateTierChange={(next) => { setBitrateTier(next); writeRemoteWindowBitrateTier(next); setPlayoutPresetRef.current?.(mapRemoteWindowBitrateTierToQualityPreset(next)); commitQualitySettings({ preference: next === 'smooth' ? 'smooth' : 'quality', maxBitrateCapMbps: null, maxFrameRateFps: qualitySettings.maxFrameRateFps }); }}
      computedCaptureSummary={formatRemoteWindowCaptureSummary({ target: state.target, resolutionScale, bitrateTier, maxBitrateCapMbps: qualitySettings.maxBitrateCapMbps, maxFrameRateFps: qualitySettings.maxFrameRateFps })} networkHudOpen={networkHudOpen} onNetworkHudOpenChange={setNetworkHudOpen}
      videoCodec={videoCodec} onVideoCodecChange={(c) => { setVideoCodec(c); writeRemoteWindowVideoCodec(c); }} connectedGamepads={connectedGamepads} onGameModeChange={() => { setPlayoutPresetRef.current?.(mapRemoteWindowBitrateTierToQualityPreset(bitrateTier)); }} onStageRelayout={handleStageRelayout} onStageFontScaleChange={activeSessionId && sendStageControl ? (tier, tiers) => sendStageControl(activeSessionId, 'remote-window-stage-font-scale-request', { requestId: `android-stage-font-${Date.now()}`, tier, tiers }) : undefined} onAtlasBandwidthChange={activeSessionId && sendStageControl ? (atlasBandwidthStrategy, nextOverride) => sendStageControl(activeSessionId, 'remote-window-atlas-bandwidth-set', { requestId: `android-atlas-bw-${Date.now()}`, atlasBandwidthStrategy, ...(nextOverride ?? atlasPolicyOverride ? { atlasPolicyOverride: nextOverride ?? atlasPolicyOverride } : {}) }) : undefined} hostStageFontTier={hostControlProjection.stageFontTier} hostStageTiers={hostControlProjection.stageTiers} hostAtlasBandwidthStrategy={hostControlProjection.atlasBandwidthStrategy} hostPrivacyScreen={hostControlProjection.hostPrivacyScreen} hostMuteLocalAudio={hostControlProjection.hostMuteLocalAudio} onHostPrivacyChange={activeSessionId && sendStageControl ? (patch) => sendStageControl(activeSessionId, 'remote-window-host-privacy-set', patch) : undefined}
      developerDiagnostics={<RemoteWindowDeveloperDiagnostics activeSessionId={activeSessionId} appForegroundActive={appForegroundActive !== false} canvasLayout={canvasLayout} liveDiagnostics={liveDiag} receiverAttached={Boolean(receiverMediaStream)} receiverFrameSize={receiverFrameSize} state={state} videoDebugSnapshot={videoDebugSnapshot} videoHasPlayed={videoHasPlayed} viewportDebugSnapshot={viewportDebugSnapshot} startupTelemetry={receiverStartupTelemetry} streamCapability={streamCapability} audioStats={lastStatsSample?.audio ?? null} />}
    />
  ) : null;
  const toolbarProps: RemoteWindowLockedToolbarProps | null = state.phase === 'targetLocked'
    && renderProjection.showLockedToolbar && authority.controls ? {
    activeTitle: formatRemoteWindowAppName(state.target),
    windowCountLabel: siblings && windowIndex >= 0 ? `${windowIndex + 1}/${siblings.length}` : undefined,
    appSwitchContent: lockedAppSwitchContent, appSwitchOpen: openCorner === 'target',
    openCorner, onToggleCorner: toggleCorner,
    dragHandleProps: {
      ...floatingDragHandlers,
      style: { ...styles.lockedTopBar, cursor: state.mode === 'floating' ? 'move' : 'default', touchAction: 'none', userSelect: 'none' },
    },
    gestureGuide: touch.mode === 'direct'
      ? '触控：单击左键，双击左键，长按拖选，拖动滚动，双指轻点右键，双指缩放'
      : inputMode === 'touch'
        ? '触控：单击左键，双击左键，长按拖选，快滑滚轮，双指轻点右键，双指缩放'
        : '鼠标：拖动移动指针，单击左键，长按拖选，双指轻点右键，双指滚动',
    picture: touch.tablet ? touch.picture : undefined, deviceError: touch.device === 'error',
    onPictureAction: action => {
closeCorner();
settleGestureSequence();
if ((action === 'reset')) {
setFullscreenDisplayMode('fit');
resetFullscreenViewport();
return;
}
commitFullscreenViewport();
touch.setPicture(action);
return undefined;
},
    inputMode, inputSupported: isRemoteWindowInputSupported(state.target), mode: state.mode,
    moreContent: lockedMoreContent, moreOpen: streamStatusOpen,
    networkHudOpen, onToggleNetworkHud: () => setNetworkHudOpen(!networkHudOpen),
    screenshotBusy, screenshotButtonStyle,
    streamStatusText: `串流：${state.streamStatus === 'streaming' ? '已连接' : formatRemoteWindowStageLabel(state.streamStatus)} · ${qualityStatus}${formatRemoteWindowRouteLatency(routeLatencyFacts) ? ` · ${formatRemoteWindowRouteLatency(routeLatencyFacts)}` : ''}${lastAck ? ` · 已确认：${formatRemoteWindowQualityProfile(lastAck.profile)}` : ''}${failureMessage ? ` · ${failureMessage}` : ''}${formatRemoteWindowSenderDegradedSuffix(senderParametersDegraded)}`,
    targetKindLabel: formatTargetKind(state.target), workspaceTabs: workspaceFocused ? workspaceTabs : undefined,
    webpageZoomEnabled: browserPageZoomEnabled, passivePreview: embedded && state.mode === 'floating',
    onClose: workspacePane && onExplicitClose ? onExplicitClose : handleExplicitClose,
    onFullscreen: handleFullscreen, onRequestKeyboard: handleRequestKeyboard, onScreenshot: handleRemoteWindowScreenshot,
    onShrink: handleShrink, onToggleAppSwitch: () => toggleCorner('target'),
    onToggleInputMode: () => handleSelectInputMode(inputMode === 'touch' ? 'mouse' : 'touch'),
    isDesktopTarget: isDesktopDisplayTarget(state.target), displayOrientation,
    windowPreviewActive: Boolean(desktopCandidate.candidateTarget) || desktopCandidate.previewAll,
    onToggleWindowPreview: () => {
      const focusedTarget = desktopCandidate.getPreferredCandidateTarget();
      desktopCandidate.setPreviewAll(false);
      desktopCandidate.setCandidateTarget(current => {       if ((!current && activeSessionId)) void refreshActiveCatalog(activeSessionId); return current ? null : focusedTarget; });
    },
    onLongPressWindowPreview: () => {
      const focusedTarget = desktopCandidate.getPreferredCandidateTarget();
            if ((focusedTarget)) desktopCandidate.handleSelectWithRemember(focusedTarget);
    },
    onSwitchToDesktop: state.targets.some(t => isDesktopDisplayTarget(t)) ? desktopCandidate.handleSwitchToDesktop : undefined,
    onToggleOrientation: () => {
      const currentlyLandscape = displayOrientation === 'landscape'
        || (displayOrientation === 'follow-device' && typeof window !== 'undefined' && window.innerWidth > window.innerHeight);
      handleDisplayOrientationChange(currentlyLandscape ? 'portrait' : 'landscape');
    },
    fullscreenDisplayMode, onToggleDisplayMode: handleToggleFullscreenDisplayMode, onSelectDisplayMode: handleDisplayModeChange,
    resizePolicy, onSelectResizePolicy: handleResizePolicyChange, onSelectInputMode: handleSelectInputMode, bitrateTier, fontScalePreset,
    onSelectFontScalePreset: next => {
      setFontScalePreset(next); fontScalePresetRef.current = next; writeRemoteWindowFontScalePreset(next);
            if ((activeSessionId && sendStageControl)) {
        const raw = String(next);
        sendStageControl(activeSessionId, 'remote-window-stage-font-scale-request', { requestId: `android-stage-font-${Date.now()}`, tier: raw === 'extra-large' || raw === 'xlarge' || raw === 'large' ? 'large' : raw === 'medium' ? 'medium' : 'small' });
      }
    },
    virtualMicActive, virtualMicPending, onToggleVirtualMic, zoomScale: fullscreenViewport.scale,
    onSelectQualityDirection: next => { setBitrateTier(next); writeRemoteWindowBitrateTier(next); setPlayoutPresetRef.current?.(mapRemoteWindowBitrateTierToQualityPreset(next)); commitQualitySettings({ preference: next === 'smooth' ? 'smooth' : 'quality', maxBitrateCapMbps: null, maxFrameRateFps: qualitySettings.maxFrameRateFps }); },
    onToggleMore: toggleStreamStatus,
    streamDebugInfo: state.mode === 'fullscreen' ? { frameSize: receiverFrameSize, videoSize: liveDiag && liveDiag.videoWidth > 0 && liveDiag.videoHeight > 0 ? { width: liveDiag.videoWidth, height: liveDiag.videoHeight } : null, fps: lastStatsSample?.framesPerSecond ?? null, uplinkBps: null, downlinkBps: lastStatsSample?.receivedBitrateBps ?? null, targetBps: lastAck?.profile.maxBitrateBps ?? null, sample: lastStatsSample } : null,
  } : null;
  const floatingDockTarget = state.phase === 'targetLocked' && useFloatingDockBinding && floatingInputTargetRef ? (state.targets.find((t) => t.streamTargetId === floatingInputTargetRef) ?? state.target) : (state.phase === 'targetLocked' ? state.target : null);
  const showNormalDock = !androidMinimalChrome && (renderProjection.showBottomDock || immersiveFullscreen) && authority.controls && (!useFloatingDockBinding || Boolean(floatingInputTargetRef));
  const baseDockProps = state.phase === 'targetLocked' ? {
    suppressCornerTriggers: stageGutterLayout.mode === 'side-rails', leftRailInsetPx: stageGutterLayout.mode === 'side-rails' ? stageGutterLayout.leftRailWidth + 12 : 0, rightRailInsetPx: stageGutterLayout.mode === 'side-rails' ? stageGutterLayout.rightRailWidth + 12 : 0,
    stageWidthPx: lockedBaseSurface?.width ?? 0, stageHeightPx: lockedBaseSurface?.height ?? 0, bottomBlankPx: lockedBaseSurface && lockedBaseRect ? Math.max(0, Math.round(lockedBaseSurface.height - (lockedBaseRect.top + lockedBaseRect.height))) : undefined,
    openCorner, onInputExpandedChange: cornerNavigation.setInputExpanded, onToggleCorner: toggleCorner, moreOpen: streamStatusOpen, onScreenshot: handleRemoteWindowScreenshot, screenshotBusy, onToggleMore: toggleStreamStatus,
    displayOrientation, onToggleOrientation: toolbarProps?.onToggleOrientation, landscapeFloating: landscapeFullscreen, activeSessionId, streamId: state.streamId, activeTarget: state.target, targets: lockedSwitchTargets, browserOnly,
    imeOpen: imeOpenForAspectResize, bottomInsetPx, bottomChromeInsetPx, pasteShortcut: effectivePasteShortcut, quickBarExpanded, onToggleQuickBar: () => setQuickBarExpanded((v) => !v),
    quickBarPillButtonRef: quickBarPill.buttonRef, quickBarPillHandlers: quickBarPill.handlers, suppressQuickBarPillClickRef, quickBarDockRef, suppressBackgroundCloseUntilRef, onRequestKeyboard: handleRequestKeyboard,
    remoteTextInputFocusNonce, remoteTextInputBlurNonce,
    onStageRelayout: handleStageRelayout,
    onMoveAppToDisplay: activeSessionId && sendStageControl ? (target: RemoteWindowStreamTargetManifest, fullscreen: boolean) => sendStageControl(activeSessionId, 'remote-window-move-app-to-display-request', { requestId: `move-app-${Date.now()}`, streamId: state.streamId, targetPid: target.videoTarget.pid, targetWindowId: Number(target.videoTarget.windowId), fullscreen }) : undefined,
    onRefreshTargets: activeSessionId ? () => { void refreshActiveCatalog(activeSessionId); } : undefined, onSelectTarget: browserSafeSelectTarget, onBottomOcclusionChange: setBottomDockOcclusionPx,
    streamDebugInfo: { frameSize: receiverFrameSize, fps: lastStatsSample?.framesPerSecond ?? null, uplinkBps: null, downlinkBps: lastStatsSample?.receivedBitrateBps ?? null, sample: lastStatsSample },
    sendInput: authority.input ? sendDockInput : undefined, inputBlocked: Boolean(navigation?.blocked), onImagePaste: authority.input ? onImagePaste : undefined, onFileAttach: authority.input ? onFileAttach : undefined, renderStreamQuickBar: renderStreamQuickBar ?? EMPTY_STREAM_QUICK_BAR,
  } : null;
  const lockedContent = state.phase === 'targetLocked' ? (
    <div
      ref={floatingOverlayRef}
      data-testid="remote-window-locked-overlay"
      data-mode={state.mode}
      data-workspace-focused={workspaceFocused ? 'true' : 'false'}
      data-dual-stream-phase={dualStreamSwitch.phase}
      data-display-mode={state.mode === 'fullscreen' ? fullscreenDisplayMode : initialFullscreenDisplayMode}
      data-surface-mode={renderProjection.surfaceMode}
      style={pipActive ? renderProjection.overlayContainerStyle : androidMinimalChrome ? { ...renderProjection.overlayContainerStyle, position: 'fixed', inset: 0, width: '100vw', height: '100dvh', zIndex: 9990, paddingTop: 'env(safe-area-inset-top, 0px)', paddingBottom: 0, borderRadius: 0, display: 'flex', flexDirection: 'column', background: '#000' } : immersiveFullscreen ? { ...renderProjection.overlayContainerStyle, position: 'fixed', top: 0, left: 0, right: 0, bottom: imeOpenForAspectResize && unkeyboardedFullscreenHeightRef.current ? 'auto' : 0, width: '100vw', height: imeOpenForAspectResize && unkeyboardedFullscreenHeightRef.current ? `${unkeyboardedFullscreenHeightRef.current}px` : '100vh', zIndex: 9999, paddingTop: 0, paddingBottom: 0, borderRadius: 0 } : workspacePane ? { ...renderProjection.overlayContainerStyle, position: 'absolute', inset: 0, width: '100%', height: '100%', paddingTop: 0, paddingBottom: 0, borderRadius: 0 } : renderProjection.overlayContainerStyle}
    >
      {immersiveFullscreen && !isLockedAndroidTarget ? <RemoteWindowImmersiveExitPill onExit={exitImmersive} /> : null}
      {immersiveFullscreen && !pipActive && !androidMinimalChrome && streamStatusOpen ? (
        <div data-testid="remote-window-immersive-more-anchor" style={{ position: 'fixed', top: 0, left: 0, right: 0, height: 'max(48px, calc(env(safe-area-inset-top, 0px) + 44px))', zIndex: 10010, pointerEvents: 'none' }}>
          <div style={{ position: 'relative', width: '100%', height: '100%', pointerEvents: 'auto' }}>{lockedMoreContent(null)}</div>
        </div>
      ) : null}
      {inputError ? <div role="alert" data-testid="remote-window-input-error" style={{ position: 'absolute', top: 48, left: 12, right: 12, zIndex: 120, padding: 10, background: 'var(--zterm-panel-bg)', color: 'var(--zterm-panel-text)' }}>输入失败：{inputError}</div> : null}
      {!pipActive && !immersiveFullscreen && !androidMinimalChrome && toolbarProps && (workspacePane
        ? <WorkspaceToolbarBinding {...toolbarProps} ref={lockedToolbarRef} />
        : <RemoteWindowLockedToolbar {...toolbarProps} ref={lockedToolbarRef} />)}
      <div className="rw-deck-plane" style={pipActive ? { width: '100%', height: '100%', position: 'relative', flex: '1 1 auto' } : androidMinimalChrome ? { width: '100%', minHeight: 0, position: 'relative', flex: '1 1 0', overflow: 'hidden' } : landscapeFullscreen && !workspacePane && !immersiveFullscreen ? { marginTop: styles.fullscreenOverlay.paddingTop } : undefined}>
      {!immersiveFullscreen && !androidMinimalChrome && renderProjection.showLockedToolbar && remoteWindowInteractionEnabled && <RemoteWindowDeck
        active={state.target} atlas={Boolean(workspaceAtlasTargets)} siblings={siblings} select={selectSibling} thumbnails={compositeThumbCanvasRefs}
        pending={focusPending ? state.targets.find(t => t.streamTargetId === dualStreamSwitch.pendingTargetId) ?? null : undefined}
        concealed={Boolean(openCorner || streamStatusOpen)}
        bottom={state.mode === 'fullscreen' ? Math.max(8, Math.max(64, bottomDockOcclusionPx) - persistentBottomDockReservePx) : 16} />}
      {lockedVideoGroupContent}
      </div>
      {persistentBottomDockReservePx > 0 ? <div data-testid="remote-window-bottom-dock-reserve" aria-hidden="true" style={{ flex: '0 0 auto', height: persistentBottomDockReservePx, width: '100%', pointerEvents: 'none', background: 'var(--zterm-stage-bg, #05090f)' }} /> : null}
      {androidHost.renderQuickBar({ content: openCorner === 'target' ? lockedAppSwitchContent : streamStatusOpen ? lockedMoreContent(null) : undefined, title: openCorner === 'target' ? '切换标签' : streamStatusOpen ? '画质与设置' : undefined, onDismiss: openCorner === 'target' ? closeCorner : closeStreamStatus })}
      {!androidMinimalChrome && renderProjection.showDesktopCandidatePill ? <RemoteWindowDesktopCandidatePill candidateTarget={desktopCandidate.candidateTarget} bottomPx={state.mode === 'fullscreen' ? Math.max(116, (quickBarDockRef.current?.getBoundingClientRect().height || 0) + 12) : 14} onSelectWindow={desktopCandidate.handleSelectWithRemember} onDismissCandidate={() => desktopCandidate.setCandidateTarget(null)} /> : null}
      {!pipActive && !androidMinimalChrome && state.phase === 'targetLocked' && state.mode === 'fullscreen' ? <RemoteWindowZoomResetPill scale={fullscreenViewport.scale} manualLiftPx={manualLiftPx} onReset={resetFullscreenViewport} /> : null}
      <RemoteWindowVirtualControlsOverlay active={virtualControlLayerActive} virtualMousePosRef={virtualMousePosRef} setVirtualMousePos={setVirtualMousePos} resolveSurfaceInputGeometry={resolveSurfaceInputGeometry} emitRemoteWindowActionInput={emitRemoteWindowActionInput} publishRemoteWindowInputContext={publishRemoteWindowInputContext} viewportSyncKey={`${fullscreenViewport.scale.toFixed(3)}:${fullscreenViewport.panX.toFixed(1)}:${fullscreenViewport.panY.toFixed(1)}:${receiverFrameSize?.width ?? 0}x${receiverFrameSize?.height ?? 0}:${lockedBaseSurface?.width ?? 0}x${lockedBaseSurface?.height ?? 0}:${state.phase === 'targetLocked' ? state.target.streamTargetId : ''}`} canvasLiftPx={manualLiftPx} onLiftCanvasBy={liftFullscreenViewportBy} onCommitCanvasLift={commitFullscreenViewport} onToggleCanvasLift={toggleFullscreenManualLift} />
      {renderProjection.showNetworkHud ? <RemoteWindowNetworkHud
        transportLabel={formatRemoteWindowRouteLatency(routeLatencyFacts) || (networkQuality?.effectiveType ?? '连接监控')}
        streamStatusText={state.streamStatus === 'streaming' ? '已连接' : silentRetryActive ? '正在自动重连…' : formatRemoteWindowStageLabel(state.streamStatus)}
        sample={state.streamStatus === 'error' && !receiverMediaStream ? null : lastStatsSample} renderedFps={renderedFps} frameSize={receiverFrameSize} targetBitrateBps={lastAck?.profile.maxBitrateBps ?? null}
        preference={qualitySettings.preference} onPreferenceChange={(next) => commitQualitySettings({ preference: next, maxBitrateCapMbps: qualitySettings.maxBitrateCapMbps, maxFrameRateFps: qualitySettings.maxFrameRateFps })}
        bitrateTier={bitrateTier} onBitrateTierChange={toolbarProps?.onSelectQualityDirection}
        networkRouteControls={networkRouteControls} videoRouteMode={videoRouteMode} activeNetworkPriority={runtimeStatus.activeNetworkPriority} onSelectNetworkPriority={runtimeStatus.handleChooseNetworkPriority}
        onVideoRouteModeChange={(nextMode) => { setVideoRouteMode(nextMode); pendingIceTransportPolicyRef.current = nextMode === 'relay' ? 'relay' : 'all';         if ((state.phase === 'targetLocked')) startSelectedTargetRef.current?.(state.target, state.targets, ++streamRequestEpochRef.current); }}
        onOpenSettings={() => { setNetworkHudOpen(false); if (onOpenAppSettings) { onOpenAppSettings('all'); return; } if ((!streamStatusOpen)) toggleStreamStatus(); }} onClose={() => setNetworkHudOpen(false)} /> : null}
      {renderProjection.showFloatingResizeHandles ? (
        <>
          <div data-testid="remote-window-resize-handle" data-no-drag="true" onPointerDown={(e) => handleFloatingResizeStart(e, 'left-bottom')} onPointerMove={handleFloatingResizeMove} onPointerUp={handleFloatingResizeEnd} onPointerCancel={handleFloatingResizeEnd} style={styles.floatingResizeHandleLeft} />
          <div data-testid="remote-window-resize-handle-right" data-no-drag="true" onPointerDown={(e) => handleFloatingResizeStart(e, 'right-bottom')} onPointerMove={handleFloatingResizeMove} onPointerUp={handleFloatingResizeEnd} onPointerCancel={handleFloatingResizeEnd} style={styles.floatingResizeHandleRight} />
        </>
      ) : null}
      {!immersiveFullscreen && !androidMinimalChrome && renderProjection.showBottomDock && authority.controls && stageGutterLayout.mode === 'side-rails' && (
        <RemoteWindowSideGutterRails layout={stageGutterLayout} inputMode={inputMode} inputSupported={isRemoteWindowInputSupported(state.target)} networkHudOpen={networkHudOpen} moreOpen={streamStatusOpen} openCorner={openCorner} screenshotBusy={screenshotBusy} onScreenshot={handleRemoteWindowScreenshot} onToggleInputMode={() => handleSelectInputMode(inputMode === 'touch' ? 'mouse' : 'touch')} onToggleNetworkHud={() => setNetworkHudOpen(!networkHudOpen)} onToggleCorner={toggleCorner} onToggleMore={toggleStreamStatus} onRequestKeyboard={handleRequestKeyboard} onQuickKey={authority.input && activeSessionId && currentLockedStreamId && currentLockedTarget ? (events) => { void dispatchRemoteWindowInputEvents([...events]); } : undefined} sessionId={activeSessionId} streamId={state.streamId} canImagePaste={Boolean(authority.input && onImagePaste && !navigation?.blocked)} canFileAttach={Boolean(authority.input && onFileAttach && !navigation?.blocked)} pasteShortcut={effectivePasteShortcut} coordinateSpace={state.target.capture.coordinateSpace} onStageRelayout={handleStageRelayout} />
      )}
      {!pipActive && baseDockProps && showNormalDock ? <NormalDock {...baseDockProps} /> : null}
      {!pipActive && baseDockProps && useFloatingDockBinding && floatingDockTarget ? <FloatingDockBinding {...baseDockProps} activeTarget={floatingDockTarget} suppressCornerTriggers={false} leftRailInsetPx={0} rightRailInsetPx={0} stageWidthPx={typeof window !== 'undefined' ? window.innerWidth : (lockedBaseSurface?.width ?? 0)} stageHeightPx={typeof window !== 'undefined' ? window.innerHeight : (lockedBaseSurface?.height ?? 0)} bottomBlankPx={0} sendInput={sendDockInput} inputBlocked={false} onImagePaste={onImagePaste} onFileAttach={onFileAttach} /> : null}
    </div>
  ) : null;
  const lockedContentProjection = (pipActive || immersiveFullscreen) && (embedded || workspacePane || immersiveFullscreen) && typeof document !== 'undefined' && document.body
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
      {startRefusedReason ? <div role="alert" data-testid="remote-window-start-refused" style={{ position: 'fixed', top: 60, left: 16, right: 16, zIndex: 10000, background: '#182230', color: '#fff', padding: 12 }}>{startRefusedReason}</div> : null}
      <RemoteWindowRuntimeStatusOverlays
        backgroundReconnectMessage={runtimeStatus.backgroundReconnectMessage} showReconnectingBadge={false}
        networkPriorityPrompt={runtimeStatus.networkPriorityPrompt} onChooseNetworkPriority={runtimeStatus.handleChooseNetworkPriority}
      />
      <RemoteWindowFloatingEntryButtons
        embedded={embedded || workspacePane} browserEntryEnabled={browserEntryEnabled} phase={state.phase} bottomInsetPx={bottomInsetPx}
        entryButtonRef={entryButtonRef} entryDragHandlers={entryDragHandlers} entryOffset={entryOffset} suppressEntryClickRef={suppressEntryClickRef}
        browserEntryButtonRef={browserEntryButtonRef} browserEntryDragHandlers={browserEntryDragHandlers} browserEntryOffset={browserEntryOffset} suppressBrowserEntryClickRef={suppressBrowserEntryClickRef}
        onOpenStreamEntry={() => handleResourceEntry('stream', handleOpenEmbeddedPicker)} onOpenBrowserEntry={() => handleResourceEntry('web', handleOpenBrowserPicker)} onExplicitClose={handleExplicitClose}
      />
      {(state.phase === 'targetEnumerating' || state.phase === 'pickerOpen') && (
        state.phase === 'pickerOpen' && !state.errorMessage && state.targets.length > 0 && (hostId || !state.targets.some(isDesktopDisplayTarget)) ? (
          <RemoteWindowTargetPicker phase={state.phase} targets={state.targets} errors={state.errors} errorMessage={state.errorMessage ?? null} catalogRefreshing={catalogRefreshing} itermPaneTargetsExpanded={itermPaneTargetsExpanded} onToggleItermPaneTargets={() => setItermPaneTargetsExpanded((current) => !current)} onSelectTarget={browserSafeSelectTarget} onRefresh={handleOpenPicker} onClose={handleExplicitClose} browserOnly={browserOnly || browserPickerOpen} embedded={embedded} />
        ) : (
          <RemoteWindowConnectingOverlay phase={state.phase} errorMessage={state.phase === 'pickerOpen' ? state.errorMessage : null} {...(state.phase === 'pickerOpen' ? unlockOverlayProps : {})} onRetry={handleOpenPicker} onClose={handleExplicitClose} />
        )
      )}
      {embedded && state.phase === 'targetLocked' ? <div ref={embeddedLockedPortalAnchorRef} data-testid="remote-window-locked-portal-anchor" style={{ width: '100%', height: '100%', minHeight: 0 }} /> : null}
      {lockedContentProjection}
      <ZtermDialog open={remoteCloseDialog.open} tone={remoteCloseDialog.tone} title={remoteCloseDialog.title} message={remoteCloseDialog.message} confirmLabel={remoteCloseDialog.confirmLabel} cancelLabel={remoteCloseDialog.cancelLabel} busy={remoteCloseDialog.busy} showCancel={remoteCloseDialog.showCancel} onCancel={remoteCloseDialog.onCancel} onConfirm={remoteCloseDialog.onConfirm} />
      <RemoteWindowEncoderEvictDialog
        pendingStreamId={pendingFocusStreamIdRef}
        failedStreamId={workspaceInteractionEnabled && state.phase === 'targetLocked' && state.streamStatus === 'error' ? state.streamId ?? null : null}
        onAcceptSupportedGroup={onAcceptSupportedGroup ? (failedId, group) => {
if ((state.phase !== 'targetLocked' || state.streamStatus !== 'error' || state.streamId !== failedId)) return undefined;
const membersChanged = haveGroupMembersChanged(workspaceAtlasTargetIds ?? [state.target.streamTargetId], group.members);
onAcceptSupportedGroup(group, state.targets);
if ((!membersChanged)) setStartRefusedReason(startSelectedTarget(state.target, state.targets, ++streamRequestEpochRef.current, false, false, undefined, group.suggested ? undefined : group.groupId)?.refusedReason ?? null);
return undefined;
} : undefined}
        onRetryAfterEvict={(failedId, evictId, joinGroupId) => {
if ((state.phase !== 'targetLocked' || state.streamStatus !== 'error' || state.streamId !== failedId)) return undefined;
const result = startSelectedTarget(state.target, state.targets, ++streamRequestEpochRef.current, false, false, evictId || undefined, joinGroupId);
setStartRefusedReason(result?.refusedReason ?? null);
return undefined;
}}
      />
      <style>{`[data-testid="remote-window-control-strip"]::-webkit-scrollbar{display:none}@keyframes zterm-remote-window-shot-spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}@keyframes zterm-remote-window-shot-pop{from{transform:translate(-50%,-6px) scale(.96);opacity:0}to{transform:translate(-50%,0) scale(1);opacity:1}}@keyframes zterm-remote-window-shot-pulse{0%{opacity:1}50%{opacity:.72}100%{opacity:1}}`}</style>
    </>
  );
});
