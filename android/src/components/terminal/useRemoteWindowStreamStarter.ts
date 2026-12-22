import {
  projectTiledLayoutToCanvasLayout,
  readClientTargetDisplayPixels,
  readRemoteWindowGameMode,
  resolveGameModeCaptureBounds,
  resolveGameModeCapturePolicy,
  resolveGameModePolicy,
} from '@zterm/shared';
import { acceptWorkspaceStreamFocus, type RemoteWindowDualStreamState } from '../../lib/remote-window-dual-stream-runtime';
import { markForegroundResumeWebRtcStart } from '../../lib/foreground-resume-telemetry';
import { useCallback, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { RemoteWindowQualityPreset } from '@zterm/shared';
import type {
  RemoteWindowCanvasLayoutV1,
  RemoteWindowStreamCapabilityTelemetry,
  RemoteWindowStreamPurpose,
  RemoteWindowStreamStartedOfferV2Payload,
  RemoteWindowStreamStartedPayload,
  RemoteWindowStreamTargetManifest,
  RemoteWindowVideoProfile,
} from '../../lib/types';
import type {
  DecodedFrameCommit,
  RemoteWindowPlaybackBinding,
  RemoteWindowMediaActivitySample,
  RemoteWindowReceiverStartResult,
  RemoteWindowReceiverStartupTelemetry,
} from '../../lib/remote-window-receiver-runtime';
import {
  attachRemoteWindowStreamReceiver,
  admitRemoteWindowStreamStart,
  attachSameAppCompositeWindows,
  beginRemoteWindowStreamHandoff,
  beginRemoteWindowStreamSetup,
  commitRemoteWindowStreamHandoff,
  createRemoteWindowAtlasViewTracker,
  failRemoteWindowStream,
  failRemoteWindowStreamCleanup,
  failRemoteWindowStreamHandoff,
  selectRemoteWindowTargetFromCatalog,
  shouldAutoCompositeRemoteWindowTarget,
  type RemoteWindowOverlayState,
  type RemoteWindowStreamHandoffState,
} from '../../lib/remote-window-overlay-runtime';
import {
  applyRemoteWindowMaxFrameRate,
  resolveInitialRemoteWindowVideoProfile,
  resolveRemoteWindowAreaScaledProfile,
  resolveWorkspaceVideoProfile,
  resolveRemoteWindowVideoCapBps,
  type RemoteWindowBitrateTier,
  type RemoteWindowResolutionScale,
  type RemoteWindowVideoQualitySettings,
  type RemoteWindowVideoStatsSample,
} from '../../lib/remote-window-video-quality';
import {
  applyNetworkPolicyToVideoProfile,
  readStoredNetworkPolicy,
} from '../../lib/mobile-ui';
import {
  readRemoteWindowVideoQualitySettings,
} from './remote-window-overlay-storage';
import {
  resolveStartedCaptureFrameSize,
  type SurfaceSize,
} from './remote-window-overlay-helpers';
import {
  extractRemoteWindowUnlockPromptFromError,
  type RemoteWindowHostUnlockState,
} from './RemoteWindowHostUnlockCard';
import {
  resolveUnifiedStreamCanvasProfile,
  type RemoteWindowFontScalePreset,
} from './remote-window-canvas-profile';
import {
  STREAM_START_ADMISSION_INTENT_CHIPS,
  STREAM_START_ADMISSION_INTENT_TABLE,
  STREAM_START_LAUNCH_DISPATCH_CHIPS,
  STREAM_START_LAUNCH_DISPATCH_TABLE,
  STREAM_START_SETTLEMENT_POLICY_CHIPS,
  STREAM_START_SETTLEMENT_POLICY_TABLE,
  STREAM_START_VIDEO_PROFILE_MODE_CHIPS,
  STREAM_START_VIDEO_PROFILE_MODE_TABLE,
} from './remote-window-stream-starter-chips';

export interface RemoteWindowStreamStartResult {
  streamId: string;
  purpose?: RemoteWindowStreamPurpose;
  mediaStream?: MediaStream | null;
  overviewMediaStream?: MediaStream | null;
  bindings?: readonly RemoteWindowPlaybackBinding[];
  commitDecodedFrame?: (commit: DecodedFrameCommit) => boolean;
  replaceLaneBinding?: RemoteWindowReceiverStartResult['replaceLaneBinding'];
  started?: RemoteWindowStreamStartedPayload | RemoteWindowStreamStartedOfferV2Payload;
  startupTelemetry?: RemoteWindowReceiverStartupTelemetry;
  collectStats?: () => Promise<RemoteWindowVideoStatsSample | null>;
  readMediaActivity?: () => Promise<RemoteWindowMediaActivitySample | null>;
  setPlayoutPreset?: (preset: RemoteWindowQualityPreset) => void;
}

export interface UseRemoteWindowStreamStarterOptions {
  activeSessionId?: string | null;
  workspaceAtlasTargetIds?: readonly string[];
  workspaceAtlasTargets?: readonly RemoteWindowStreamTargetManifest[];
  workspaceSlotId?: string;
  setDualStreamSwitch?: Dispatch<SetStateAction<RemoteWindowDualStreamState>>;
  embedded: boolean;
  embeddedFullscreen: boolean;
  browserPickerOpen: boolean;
  quickBarExpanded: boolean;
  bottomDockOcclusionPx: number;
  baseSurfaceSize: SurfaceSize | null;
  state: RemoteWindowOverlayState;
  setState: Dispatch<SetStateAction<RemoteWindowOverlayState>>;
  networkQuality: Parameters<typeof resolveInitialRemoteWindowVideoProfile>[1];
  qualitySettings: RemoteWindowVideoQualitySettings;
  resolutionScale: RemoteWindowResolutionScale;
  bitrateTier: RemoteWindowBitrateTier;
  fontScalePresetRef: MutableRefObject<RemoteWindowFontScalePreset>;
  atlasTrackerRef?: MutableRefObject<ReturnType<typeof createRemoteWindowAtlasViewTracker> | null>;
  daemonStaticStageActiveRef?: MutableRefObject<boolean>;
  handoffVideoVisibilityRef: MutableRefObject<boolean | null>;
  videoHasPlayedRef: MutableRefObject<boolean>;
  activeStreamIdRef: MutableRefObject<string | null>;
  activeCanvasStreamIdRef: MutableRefObject<string | null>;
  activeFocusStreamIdRef: MutableRefObject<string | null>;
  pendingFocusStreamIdRef: MutableRefObject<string | null>;
  streamRequestEpochRef: MutableRefObject<number>;
  handoffEpochRef: MutableRefObject<number>;
  activeHandoffRef: MutableRefObject<RemoteWindowStreamHandoffState | null>;
  handoffPreviousInvalidatedRef: MutableRefObject<string | null>;
  ephemeralRecoverySmoothRef: MutableRefObject<boolean>;
  pendingIceTransportPolicyRef?: MutableRefObject<'all' | 'relay' | undefined>;
  pendingNetworkPriorityPreferenceRef?: MutableRefObject<{ targetId: string; preference: 'lan' | 'wan' } | null>;
  collectStreamStatsRef: MutableRefObject<(() => Promise<RemoteWindowVideoStatsSample | null>) | null>;
  readMediaActivityRef?: MutableRefObject<(() => Promise<RemoteWindowMediaActivitySample | null>) | null>;
  setPlayoutPresetRef: MutableRefObject<((preset: RemoteWindowQualityPreset) => void) | null>;
  startStream?: (
    sessionId: string,
    target: RemoteWindowStreamTargetManifest,
    streamId: string,
    options: {
      videoProfile: RemoteWindowVideoProfile;
      purpose?: RemoteWindowStreamPurpose;
      takeover?: boolean;
      iceTransportPolicy?: 'all' | 'relay';
      networkPathHint?: 'lan' | 'wan';
      networkPriorityPreference?: 'lan' | 'wan';
      workspaceSlotId?: string;
      evictStreamId?: string;
      joinGroupId?: string;
    },
  ) => Promise<RemoteWindowStreamStartResult>;
  stopStream?: (sessionId: string, streamId: string) => unknown;
  updateFocus?: (
    sessionId: string,
    streamId: string,
    target: RemoteWindowStreamTargetManifest,
    revision?: number,
    confirmWorkspaceFocus?: boolean,
  ) => void | Promise<void>;
  invalidatePlayback: () => void;
  restoreRetainedReceiverPlayback: (wasVisible: boolean) => void;
  updateReceiverVideoVisibility: (visible: boolean) => void;
  resetCatalog: () => void;
  resetQualityApplyState: () => void;
  resetScreenshot: () => void;
  resetFullscreenViewport: () => void;
  setAppSwitchOpen: Dispatch<SetStateAction<boolean>>;
  setFloatingOffset: (next: { x: number; y: number }) => void;
  setFloatingOverlayWidthPx: (next: number | null) => void;
  setFullscreenDisplayMode: (next: 'fit' | 'fill') => void;
  setReceiverMediaStream: Dispatch<SetStateAction<MediaStream | null>>;
  setOverviewMediaStream: Dispatch<SetStateAction<MediaStream | null>>;
  setPlaybackBindingsByLane: Dispatch<SetStateAction<ReadonlyMap<'focus' | 'overview', RemoteWindowPlaybackBinding>>>;
  setReceiverDecodedCommit: Dispatch<SetStateAction<((commit: DecodedFrameCommit) => boolean) | null>>;
  setReceiverFrameSize: (next: SurfaceSize | null) => void;
  setReceiverStartupTelemetry: Dispatch<SetStateAction<RemoteWindowReceiverStartupTelemetry | null>>;
  setStreamCapability: Dispatch<SetStateAction<RemoteWindowStreamCapabilityTelemetry | null>>;
  setCanvasLayout: Dispatch<SetStateAction<RemoteWindowCanvasLayoutV1 | null>>;
  onUnlockRequired?: (prompt: Omit<RemoteWindowHostUnlockState, 'pending' | 'feedback'>) => void;
}

/**
 * Single owner for starting or handing off a selected remote-window stream,
 * including same-app unified-canvas hot-swap, initial video profile sizing,
 * handoff commit/rollback and stale stream cleanup after shared admission.
 */
export function useRemoteWindowStreamStarter({
  activeSessionId,
  workspaceAtlasTargets,
  workspaceAtlasTargetIds,
  workspaceSlotId,
  setDualStreamSwitch,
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
  collectStreamStatsRef,
  readMediaActivityRef,
  setPlayoutPresetRef,
  startStream,
  stopStream,
  updateFocus,
  invalidatePlayback,
  restoreRetainedReceiverPlayback,
  updateReceiverVideoVisibility,
  resetCatalog,
  resetQualityApplyState,
  resetScreenshot,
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
  onUnlockRequired,
}: UseRemoteWindowStreamStarterOptions) {
  const stateRef = useRef(state);
  stateRef.current = state;
  const startSelectedTarget = useCallback((
    target: RemoteWindowStreamTargetManifest,
    catalogTargets: RemoteWindowStreamTargetManifest[],
    _selectionRequestEpoch: number,
    takeover = false,
    directLaunch = false,
    evictStreamId?: string,
    joinGroupId?: string,
  ) => {
    const state = stateRef.current;
    const focusStreamId = `rw-stream-focus-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const isTargetLocked = state.phase === 'targetLocked';
    const admissionIntent = STREAM_START_ADMISSION_INTENT_CHIPS.run(
      STREAM_START_ADMISSION_INTENT_TABLE,
      {
        isTargetLocked,
        streamStarted: isTargetLocked ? state.streamStarted : false,
        hasStreamId: isTargetLocked ? Boolean(state.streamId) : false,
        directLaunch,
        isConnectingFsm: isTargetLocked && state.streamFsm?.state === 'CONNECTING',
        sameTargetId: isTargetLocked && state.target.streamTargetId === target.streamTargetId,
        takeover,
        canAutoCompositeSameApp:
          !workspaceSlotId
          && !workspaceAtlasTargetIds
          && Boolean(updateFocus)
          && shouldAutoCompositeRemoteWindowTarget(target),
        embedded,
        embeddedFullscreen,
      },
    );
    const retryStuckCleanup =
      directLaunch
      && !takeover
      && admissionIntent.admissionEventKind !== 'SWITCH_TARGET'
      && isTargetLocked
      && Boolean(state.streamFsm)
      && (state.streamFsm!.state === 'STOPPING' || state.streamFsm!.state === 'CLEANUP_PENDING');
    const admission = admitRemoteWindowStreamStart(
      state,
      admissionIntent.admissionEventKind === 'SWITCH_TARGET'
        ? { type: 'SWITCH_TARGET', targetId: target.streamTargetId, streamId: focusStreamId }
        : retryStuckCleanup
          ? { type: 'RETRY', targetId: target.streamTargetId, streamId: focusStreamId }
          : { type: 'START_STREAM', targetId: target.streamTargetId, streamId: focusStreamId, takeover },
    );
    if (admission.refusedReason) return { refusedReason: admission.refusedReason };
    // Only shared admission transfers ownership of in-flight stream settlement.
    const streamRequestEpoch = ++streamRequestEpochRef.current;
    stateRef.current = { ...state, streamFsm: admission.memory };
    const requestedIceTransportPolicy = pendingIceTransportPolicyRef?.current;
    if (pendingIceTransportPolicyRef) {
      pendingIceTransportPolicyRef.current = undefined;
    }
    const effectiveTarget = admissionIntent.autoCompositeSameApp
      ? attachSameAppCompositeWindows(target, catalogTargets)
      : target;
    const previousStreamId = isTargetLocked && state.streamStarted ? state.streamId || null : null;
    const previousVideoWasVisible = admissionIntent.previousHadStream
      ? handoffVideoVisibilityRef.current ?? videoHasPlayedRef.current
      : videoHasPlayedRef.current;
    const sameTargetRetry = admissionIntent.sameTargetRetry;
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
      current,
      effectiveTarget,
      catalogTargets,
      admissionIntent.selectionPresentationMode,
    );
    const targetSessionId = activeSessionId?.trim() || '';

    // All window changes wait for the receiving stream's own decoded frame.
    invalidatePlayback();
    setAppSwitchOpen(false);
    resetCatalog();
    if (admissionIntent.clearUntrackedState) {
      setFloatingOffset({ x: 0, y: 0 });
      setFloatingOverlayWidthPx(null);
      resetQualityApplyState();
      resetScreenshot();
      if (admissionIntent.resetUntrackedViewport) {
        resetFullscreenViewport();
      }
      setReceiverMediaStream(null);
      setOverviewMediaStream(null);
      setPlaybackBindingsByLane(new Map());
      setReceiverDecodedCommit(null);
      if (admissionIntent.resetUntrackedViewport && !sameTargetRetry) setReceiverFrameSize(null);
      setReceiverStartupTelemetry(null);
      setStreamCapability(null);
    }
    // Keep the browser video placeholder hidden until this receiver has a real frame.
    updateReceiverVideoVisibility(false);
    const selectedSettings = readRemoteWindowVideoQualitySettings(target);
    const profileMode = STREAM_START_VIDEO_PROFILE_MODE_CHIPS.run(
      STREAM_START_VIDEO_PROFILE_MODE_TABLE,
      {
        hasWorkspaceAtlasTargets: Boolean(workspaceAtlasTargets),
        resolutionScaleIsNative: resolutionScale === 'native',
        hasMaxBitrateCap: selectedSettings.maxBitrateCapMbps !== null,
        ephemeralRecoverySmooth: ephemeralRecoverySmoothRef.current,
      },
    );
    const effectivePreference = profileMode.forceSmoothPreference ? 'smooth' : selectedSettings.preference;
    const selectedCaptureProfile = profileMode.computeAreaScaledProfile
      ? resolveRemoteWindowAreaScaledProfile({ target: effectiveTarget, resolutionScale, bitrateTier, maxFrameRateFps: selectedSettings.maxFrameRateFps })
      : null;
    const areaScaled = profileMode.applyAreaScaledBitrate ? selectedCaptureProfile : null;
    const baseVideoProfile = applyRemoteWindowMaxFrameRate(
      resolveInitialRemoteWindowVideoProfile(
        profileMode.forceSmoothPreference ? 'smooth' : (areaScaled ? areaScaled.preference : effectivePreference),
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
    const gameMode = readRemoteWindowGameMode();
    const gamePolicy = resolveGameModeCapturePolicy(gameMode);
    const clientDisplayPx = gamePolicy.capToTargetDisplay ? readClientTargetDisplayPixels() : null;
    const rawVideoProfile = profileMode.resolverKind === 'workspace-atlas' && workspaceAtlasTargets
      ? resolveWorkspaceVideoProfile({
          targets: workspaceAtlasTargets, target: effectiveTarget, bitrateTier,
          preference: effectivePreference, network: networkQuality, policy: readStoredNetworkPolicy(),
          maxFrameRateFps: selectedSettings.maxFrameRateFps,
          maxBitrateCapBps: resolveRemoteWindowVideoCapBps(selectedSettings.maxBitrateCapMbps),
        })
      : applyNetworkPolicyToVideoProfile({
          ...(areaScaled ? { ...baseVideoProfile, maxBitrateBps: areaScaled.maxBitrateBps } : baseVideoProfile),
          maxCaptureWidth: profileMode.useNativeCaptureDimensions
            ? (selectedCaptureProfile?.maxCaptureWidth ?? unifiedCanvas.canvasWidth)
            : unifiedCanvas.canvasWidth,
          maxCaptureHeight: profileMode.useNativeCaptureDimensions
            ? (selectedCaptureProfile?.maxCaptureHeight ?? unifiedCanvas.canvasHeight)
            : unifiedCanvas.canvasHeight,
        }, readStoredNetworkPolicy());
    const videoProfile = gameMode
      ? (() => {
          const capped = resolveGameModeCaptureBounds({
            gameMode: true,
            requestedWidth: rawVideoProfile.maxCaptureWidth,
            requestedHeight: rawVideoProfile.maxCaptureHeight,
            targetDisplayWidthPx: clientDisplayPx?.widthPx ?? null,
            targetDisplayHeightPx: clientDisplayPx?.heightPx ?? null,
          });
          return {
            ...rawVideoProfile,
            gameMode: true,
            maxCaptureWidth: capped.width,
            maxCaptureHeight: capped.height,
            maxBitrateBps: selectedSettings.maxBitrateCapMbps === null
              ? Math.max(rawVideoProfile.maxBitrateBps, resolveGameModePolicy(true, 'lan').minLanBitrateBps)
              : rawVideoProfile.maxBitrateBps,
            maxFrameRateFps: Math.max(rawVideoProfile.maxFrameRateFps, 60),
            maxFrameAgeMs: Math.min(rawVideoProfile.maxFrameAgeMs, 24),
            keyframeIntervalSec: Math.max(rawVideoProfile.keyframeIntervalSec ?? 12, 12),
          };
        })()
      : rawVideoProfile;

    const launchDispatch = STREAM_START_LAUNCH_DISPATCH_CHIPS.run(
      STREAM_START_LAUNCH_DISPATCH_TABLE,
      {
        hasStartStreamCallback: Boolean(startStream),
        trimmedTargetSessionIdLength: targetSessionId.length,
        hasPreviousStreamId: Boolean(previousStreamId),
      },
    );

    if (launchDispatch === 'select-only-without-starter' || !startStream) {
      setState(selectEffectiveTarget);
      return;
    }

    pendingFocusStreamIdRef.current = focusStreamId;
    const previousCanvasStreamId = activeCanvasStreamIdRef.current;
    const previousFocusStreamId = activeFocusStreamIdRef.current;
    const startingState = (current: RemoteWindowOverlayState): RemoteWindowOverlayState => ({
      ...beginRemoteWindowStreamSetup(selectEffectiveTarget(current), focusStreamId, false, admission.memory),
      streamFsm: admission.memory,
    });
    const stopStaleStream = (
      streamIdToStop: string,
      replacementStreamId: string,
      options?: { silent?: boolean },
    ) => {
      if (!stopStream || !streamIdToStop || streamIdToStop === replacementStreamId) {
        return;
      }
      void Promise.resolve(stopStream(targetSessionId, streamIdToStop)).catch((error) => {
        if (options?.silent) {
          return;
        }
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

    if (launchDispatch === 'fail-missing-session-handoff' || launchDispatch === 'fail-missing-session-direct') {
      if (pendingFocusStreamIdRef.current === focusStreamId) {
        pendingFocusStreamIdRef.current = null;
      }
      const error = new Error('当前没有可用的 daemon session');
      if (launchDispatch === 'fail-missing-session-handoff' && previousStreamId) {
        const handoff: RemoteWindowStreamHandoffState = {
          epoch: ++handoffEpochRef.current,
          previousStreamId,
          pendingStreamId: focusStreamId,
          acceptedStreamIds: [focusStreamId],
          targetId: target.streamTargetId,
          status: 'starting',
        };
        setState((current) => failRemoteWindowStreamHandoff(
          beginRemoteWindowStreamHandoff(current, handoff, admission.memory),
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

    const handoff = launchDispatch === 'begin-handoff-and-start' && previousStreamId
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
      setState((current) => beginRemoteWindowStreamHandoff(current, handoff, admission.memory));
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
    // Keep the previous receiver and its frame validator together until the handoff settles.
    markForegroundResumeWebRtcStart('stream-start');
    void startStream(targetSessionId, effectiveTarget, focusStreamId, {
      videoProfile,
      purpose: 'focus',
      ...(takeover ? { takeover: true } : {}),
      ...(requestedIceTransportPolicy ? { iceTransportPolicy: requestedIceTransportPolicy } : {}),
      ...(evictStreamId ? { evictStreamId } : {}),
      ...(joinGroupId ? { joinGroupId } : {}),
      networkPathHint: requestedIceTransportPolicy === 'relay' ? 'wan' : 'lan',
      ...(() => {
        const pending = pendingNetworkPriorityPreferenceRef?.current;
        if (pending && pending.targetId === effectiveTarget.streamTargetId) {
          pendingNetworkPriorityPreferenceRef.current = null;
          return { networkPriorityPreference: pending.preference };
        }
        return {};
      })(),
    })
      .then((focusResult) => {
        const committedResult = focusResult;
        const committedStreamId = focusResult?.streamId ?? '';
        const settlementAction = STREAM_START_SETTLEMENT_POLICY_CHIPS.run(
          STREAM_START_SETTLEMENT_POLICY_TABLE,
          {
            outcomeKind: 'resolved',
            requestEpochMatches: streamRequestEpochRef.current === streamRequestEpoch,
            pendingFocusStreamMatches: pendingFocusStreamIdRef.current === focusStreamId,
            hasHandoff: Boolean(handoff),
            activeHandoffMatches: Boolean(
              handoff
              && activeHandoffRef.current?.epoch === handoff.epoch
              && activeHandoffRef.current.pendingStreamId === handoff.pendingStreamId,
            ),
            previousWasInvalidated: false,
            sameTargetRetry,
          },
        );
        if (settlementAction === 'abort-stop-inactive') {
          if (
            streamRequestEpochRef.current === streamRequestEpoch
            && pendingFocusStreamIdRef.current === focusStreamId
          ) {
            pendingFocusStreamIdRef.current = null;
          }
          if (focusResult) stopInactiveStartedStream(focusResult.streamId);
          return;
        }
        if (pendingFocusStreamIdRef.current === focusStreamId) {
          pendingFocusStreamIdRef.current = null;
        }
        if (settlementAction === 'commit-handoff' && handoff) {
          activeHandoffRef.current = null;
          handoffVideoVisibilityRef.current = null;
          activeStreamIdRef.current = committedStreamId;
          activeCanvasStreamIdRef.current = null;
          activeFocusStreamIdRef.current = focusResult?.streamId || null;
          resetQualityApplyState();
          resetScreenshot();
          resetFullscreenViewport();
          const committedHandoff = { ...handoff, acceptedStreamIds: [...handoff.acceptedStreamIds, committedStreamId] };
          setState((current) => commitRemoteWindowStreamHandoff(current, committedHandoff, committedStreamId, effectiveTarget, catalogTargets, admission.memory));
        } else {
          activeStreamIdRef.current = committedStreamId;
          activeCanvasStreamIdRef.current = null;
          activeFocusStreamIdRef.current = focusResult?.streamId || null;
          resetQualityApplyState();
          setState((current) => {
            if (current.phase !== 'targetLocked' || current.streamId !== focusStreamId) return current;
            return attachRemoteWindowStreamReceiver({
              ...current,
              streamId: committedStreamId,
              streamFsm: { ...admission.memory, streamId: committedStreamId },
            }, committedStreamId);
          });
        }
        if (activeStreamIdRef.current === committedStreamId) {
          if (workspaceSlotId) {
            setDualStreamSwitch?.(current => acceptWorkspaceStreamFocus(current, {
              slotId: workspaceSlotId, sessionId: targetSessionId, streamId: focusStreamId, targetId: effectiveTarget.streamTargetId,
              returnedStreamId: committedStreamId, returnedTargetId: committedResult.started?.targetId,
              returnedOfferStreamId: committedResult.started?.streamId,
              atlas: Boolean(workspaceAtlasTargetIds), receiverAttached: Boolean(committedResult.mediaStream),
            }));
          }
          // Only hide video when switching without a retained frame; during Make-Before-Break
          // handoff keep the last frozen frame visible until the new stream decodes frame #1.
          if (!handoff) {
            updateReceiverVideoVisibility(false);
          }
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
          const captureSize = resolveStartedCaptureFrameSize(committedResult.started);
          setReceiverStartupTelemetry(committedResult.startupTelemetry ?? null);
          const startedTiledLayout = (committedResult.started as { tiledLayout?: import('@zterm/shared').RemoteWindowTiledLayout } | undefined)?.tiledLayout;
          atlasTrackerRef?.current?.dispatch({
            type: 'STREAM_STARTED',
            layout: startedTiledLayout ?? null,
            layoutRev: 0,
            activeTargetId: target.streamTargetId,
          });
          if (daemonStaticStageActiveRef) {
            daemonStaticStageActiveRef.current = Boolean(
              committedResult.started?.canvasLayout
              || (startedTiledLayout && Array.isArray(startedTiledLayout.slots) && startedTiledLayout.slots.length > 0),
            );
          }
          const initialCanvasLayout = committedResult.started?.canvasLayout
            ?? projectTiledLayoutToCanvasLayout(
              startedTiledLayout,
              {
                focusTargetId: target.streamTargetId,
                allowedTargetIds: workspaceAtlasTargetIds,
                atlasBounds: workspaceAtlasTargetIds && captureSize ? { w: captureSize.width, h: captureSize.height } : undefined,
                activePid: target.videoTarget.pid > 0 ? target.videoTarget.pid : null,
              },
            );
          setCanvasLayout(initialCanvasLayout);
          if (workspaceAtlasTargetIds && initialCanvasLayout) {
            const focusedSlot = initialCanvasLayout.windows.find(
              (win) => win.windowId === target.streamTargetId || win.windowId === target.videoTarget.windowId,
            );
            setReceiverFrameSize(
              focusedSlot && focusedSlot.sourceRectTopLeftPx.width > 0 && focusedSlot.sourceRectTopLeftPx.height > 0
                ? { width: focusedSlot.sourceRectTopLeftPx.width, height: focusedSlot.sourceRectTopLeftPx.height }
                : null,
            );
          } else {
            setReceiverFrameSize(captureSize);
          }
          collectStreamStatsRef.current = typeof committedResult.collectStats === 'function' ? committedResult.collectStats : null;
          if (readMediaActivityRef) {
            readMediaActivityRef.current = typeof committedResult.readMediaActivity === 'function' ? committedResult.readMediaActivity : null;
          }
          setPlayoutPresetRef.current = typeof committedResult.setPlayoutPreset === 'function' ? committedResult.setPlayoutPreset : null;
        }
        if (handoff) {
          const staleIds = new Set<string>();
          if (handoff.previousStreamId) staleIds.add(handoff.previousStreamId);
          if (previousCanvasStreamId) staleIds.add(previousCanvasStreamId);
          if (previousFocusStreamId) staleIds.add(previousFocusStreamId);
          for (const staleId of staleIds) {
            stopStaleStream(staleId, committedStreamId, { silent: sameTargetRetry });
          }
        }
      })
      .catch((error) => {
        const previousWasInvalidated = Boolean(
          handoff && handoffPreviousInvalidatedRef.current === handoff.previousStreamId,
        );
        const settlementAction = STREAM_START_SETTLEMENT_POLICY_CHIPS.run(
          STREAM_START_SETTLEMENT_POLICY_TABLE,
          {
            outcomeKind: 'rejected',
            requestEpochMatches: streamRequestEpochRef.current === streamRequestEpoch,
            pendingFocusStreamMatches: pendingFocusStreamIdRef.current === focusStreamId,
            hasHandoff: Boolean(handoff),
            activeHandoffMatches: Boolean(
              handoff
              && activeHandoffRef.current?.epoch === handoff.epoch
              && activeHandoffRef.current.pendingStreamId === handoff.pendingStreamId,
            ),
            previousWasInvalidated,
            sameTargetRetry,
          },
        );
        if (settlementAction === 'ignore-stale-rejection') {
          return;
        }
        const unlockPrompt = extractRemoteWindowUnlockPromptFromError(error);
        if (unlockPrompt) {
          onUnlockRequired?.(unlockPrompt);
        }
        if (handoff && (
          settlementAction === 'downgrade-handoff-to-direct-failure'
          || settlementAction === 'rollback-handoff-to-previous'
        )) {
          activeHandoffRef.current = null;
          handoffVideoVisibilityRef.current = null;
          if (pendingFocusStreamIdRef.current === focusStreamId) {
            pendingFocusStreamIdRef.current = null;
          }
          handoffPreviousInvalidatedRef.current = null;
          if (settlementAction === 'downgrade-handoff-to-direct-failure') {
            // The server already closed previousStreamId for this slot_key, or this was
            // a same-target recovery retry (not a cross-window switch): do not surface a
            // misleading "窗口切换失败" handoff toast or leave a dead stream in 'streaming'.
            activeStreamIdRef.current = focusStreamId;
            activeCanvasStreamIdRef.current = null;
            activeFocusStreamIdRef.current = null;
            setReceiverMediaStream(null);
            setOverviewMediaStream(null);
            setPlaybackBindingsByLane(new Map());
            setReceiverDecodedCommit(null);
            updateReceiverVideoVisibility(false);
            collectStreamStatsRef.current = null;
            if (readMediaActivityRef) readMediaActivityRef.current = null;
            resetQualityApplyState();
            setState((current) => failRemoteWindowStream(
              beginRemoteWindowStreamSetup(
                selectEffectiveTarget(current),
                focusStreamId,
                false,
                admission.memory,
              ),
              focusStreamId,
              error,
            ));
          } else {
            activeStreamIdRef.current = handoff.previousStreamId;
            restoreRetainedReceiverPlayback(previousVideoWasVisible);
            setState((current) => failRemoteWindowStreamHandoff(current, handoff, error));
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
        if (readMediaActivityRef) readMediaActivityRef.current = null;
        setPlayoutPresetRef.current = null;
        resetQualityApplyState();
        activeCanvasStreamIdRef.current = null;
        activeFocusStreamIdRef.current = null;
        if (pendingFocusStreamIdRef.current === focusStreamId) {
          pendingFocusStreamIdRef.current = null;
        }
        setState((current) => failRemoteWindowStream(current, focusStreamId, error));
      });
  }, [
    activeCanvasStreamIdRef,
    activeFocusStreamIdRef,
    activeHandoffRef,
    activeSessionId,
    workspaceAtlasTargets,
    workspaceAtlasTargetIds,
    workspaceSlotId,
    setDualStreamSwitch,
    activeStreamIdRef,
    baseSurfaceSize,
    bitrateTier,
    bottomDockOcclusionPx,
    browserPickerOpen,
    collectStreamStatsRef,
    readMediaActivityRef,
    embedded,
    embeddedFullscreen,
    ephemeralRecoverySmoothRef,
    fontScalePresetRef,
    atlasTrackerRef,
    handoffEpochRef,
    handoffPreviousInvalidatedRef,
    handoffVideoVisibilityRef,
    invalidatePlayback,
    networkQuality,
    pendingFocusStreamIdRef,
    qualitySettings,
    quickBarExpanded,
    resetCatalog,
    resetFullscreenViewport,
    resetQualityApplyState,
    resetScreenshot,
    resolutionScale,
    restoreRetainedReceiverPlayback,
    setAppSwitchOpen,
    setCanvasLayout,
    setFloatingOffset,
    setFloatingOverlayWidthPx,
    setFullscreenDisplayMode,
    setOverviewMediaStream,
    setPlaybackBindingsByLane,
    setPlayoutPresetRef,
    setReceiverDecodedCommit,
    setReceiverFrameSize,
    setReceiverMediaStream,
    setReceiverStartupTelemetry,
    setState,
    setStreamCapability,
    startStream,
    state,
    stopStream,
    streamRequestEpochRef,
    updateFocus,
    updateReceiverVideoVisibility,
    videoHasPlayedRef,
  ]);

  return startSelectedTarget;
}
