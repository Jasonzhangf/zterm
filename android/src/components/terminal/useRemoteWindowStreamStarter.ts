import { projectTiledLayoutToCanvasLayout } from '@zterm/shared';
import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { RemoteWindowQualityPreset } from '@zterm/shared';
import type {
  RemoteWindowCanvasLayoutV1,
  RemoteWindowInputEventPayload,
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
  RemoteWindowReceiverStartResult,
  RemoteWindowReceiverStartupTelemetry,
} from '../../lib/remote-window-receiver-runtime';
import {
  attachRemoteWindowStreamReceiver,
  attachSameAppCompositeWindows,
  beginRemoteWindowStreamHandoff,
  beginRemoteWindowStreamSetup,
  commitRemoteWindowStreamHandoff,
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
  isDesktopDisplayTarget,
  resolveStartedCaptureFrameSize,
  writeRememberedRemoteWindowTarget,
  type SurfaceSize,
} from './remote-window-overlay-helpers';
import {
  resolveUnifiedStreamCanvasProfile,
  type RemoteWindowFontScalePreset,
} from './remote-window-canvas-profile';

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
  setPlayoutPreset?: (preset: RemoteWindowQualityPreset) => void;
}

export interface UseRemoteWindowStreamStarterOptions {
  activeSessionId?: string | null;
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
  daemonStaticStageActiveRef?: MutableRefObject<boolean>;
  pendingTakeoverRef: MutableRefObject<boolean>;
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
  collectStreamStatsRef: MutableRefObject<(() => Promise<RemoteWindowVideoStatsSample | null>) | null>;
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
    },
  ) => Promise<RemoteWindowStreamStartResult>;
  stopStream?: (sessionId: string, streamId: string) => unknown;
  updateFocus?: (
    sessionId: string,
    streamId: string,
    target: RemoteWindowStreamTargetManifest,
    revision?: number,
  ) => void;
  resizeTargetWindow?: (sessionId: string, payload: Omit<RemoteWindowInputEventPayload, 'requestId'>) => string;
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
}

/**
 * Single owner for starting or handing off a selected remote-window stream,
 * including same-app unified-canvas hot-swap, initial video profile sizing,
 * handoff commit/rollback, stale stream cleanup, and stream-occupied takeover.
 */
export function useRemoteWindowStreamStarter({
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
}: UseRemoteWindowStreamStarterOptions) {
  const startSelectedTarget = useCallback((
    target: RemoteWindowStreamTargetManifest,
    catalogTargets: RemoteWindowStreamTargetManifest[],
    streamRequestEpoch: number,
  ) => {
    const takeover = pendingTakeoverRef.current;
    pendingTakeoverRef.current = false;
    const requestedIceTransportPolicy = pendingIceTransportPolicyRef?.current;
    if (pendingIceTransportPolicyRef) {
      pendingIceTransportPolicyRef.current = undefined;
    }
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
      current,
      effectiveTarget,
      catalogTargets,
      embedded && !embeddedFullscreen ? 'floating' : 'fullscreen',
    );
    const targetSessionId = activeSessionId?.trim() || '';

    // Main-desktop 2-row tiled stage hot-swap fast path: switching between ANY two
    // non-desktop app windows updates SCStreamConfiguration.sourceRect + focus on the
    // existing WebRTC PeerConnection (~15ms) without tearing down ICE/DTLS.
    const appWindowSwitch =
      state.phase === 'targetLocked'
      && !isDesktopDisplayTarget(state.target)
      && !isDesktopDisplayTarget(effectiveTarget);
    if (
      previousStreamId
      && updateFocus
      && targetSessionId
      && !sameTargetRetry
      && !takeover
      && previousVideoWasVisible
      && appWindowSwitch
      && state.phase === 'targetLocked'
      && state.streamStatus === 'streaming'
    ) {
      setAppSwitchOpen(false);
      resetCatalog();
      resetScreenshot();
      resetFullscreenViewport();
      activeStreamIdRef.current = previousStreamId;
      activeFocusStreamIdRef.current = previousStreamId;
      updateFocus(targetSessionId, previousStreamId, effectiveTarget);
      const isStaticOrCompositeStage = Boolean(
        daemonStaticStageActiveRef?.current
        || (effectiveTarget.compositeWindows && effectiveTarget.compositeWindows.length > 0),
      );
      if (resizeTargetWindow && !isDesktopDisplayTarget(effectiveTarget) && !isStaticOrCompositeStage) {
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
      resetScreenshot();
      if (!sameTargetRetry) {
        resetFullscreenViewport();
      }
      setReceiverMediaStream(null);
      setOverviewMediaStream(null);
      if (!sameTargetRetry) setReceiverFrameSize(null);
      setReceiverStartupTelemetry(null);
      setStreamCapability(null);
    }
    // Always persist the last explicitly locked non-desktop window so background/foreground
    // or cold-start auto-restore returns to the same window instead of falling back to desktop.
    if (!isDesktopDisplayTarget(target)) {
      writeRememberedRemoteWindowTarget(target);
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
      ...(requestedIceTransportPolicy ? { iceTransportPolicy: requestedIceTransportPolicy } : {}),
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
          resetScreenshot();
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
          const startedTiledLayout = (committedResult.started as { tiledLayout?: import('@zterm/shared').RemoteWindowTiledLayout } | undefined)?.tiledLayout;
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
                activePid: target.videoTarget.pid > 0 ? target.videoTarget.pid : null,
              },
            );
          setCanvasLayout(initialCanvasLayout);
          collectStreamStatsRef.current = typeof committedResult.collectStats === 'function' ? committedResult.collectStats : null;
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
            if (previousWasInvalidated || sameTargetRetry) {
              // The server already closed previousStreamId for this slot_key, or this was
              // a same-target recovery retry (not a cross-window switch): do not surface a
              // misleading "窗口切换失败" handoff toast or leave a dead stream in 'streaming'.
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
        if (error instanceof Error && error.name === 'remote_window_stream_occupied' && !takeover) {
          pendingTakeoverRef.current = true;
          window.setTimeout(() => startSelectedTarget(effectiveTarget, catalogTargets, streamRequestEpoch), 250);
          return;
        }
        setState((current) => failRemoteWindowStream(startingState(current), focusStreamId, error));
      });
  }, [
    activeCanvasStreamIdRef,
    activeFocusStreamIdRef,
    activeHandoffRef,
    activeSessionId,
    activeStreamIdRef,
    baseSurfaceSize,
    bitrateTier,
    bottomDockOcclusionPx,
    browserPickerOpen,
    collectStreamStatsRef,
    embedded,
    embeddedFullscreen,
    ephemeralRecoverySmoothRef,
    fontScalePresetRef,
    handoffEpochRef,
    handoffPreviousInvalidatedRef,
    handoffVideoVisibilityRef,
    invalidatePlayback,
    networkQuality,
    pendingFocusStreamIdRef,
    pendingTakeoverRef,
    qualitySettings,
    quickBarExpanded,
    resetCatalog,
    resetFullscreenViewport,
    resetQualityApplyState,
    resetScreenshot,
    resizeTargetWindow,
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
