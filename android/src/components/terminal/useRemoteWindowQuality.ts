// @policy-table
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import {
  readClientTargetDisplayPixels,
  readRemoteWindowGameMode,
  remoteGameModeSignalChannel,
  resolveGameModeCaptureBounds,
  resolveGameModeCapturePolicy,
  resolveGameModePolicy,
  type StreamVisibilityPolicyDecision,
} from '@zterm/shared';
import type {
  RemoteWindowStreamQualityRequestPayload,
  RemoteWindowStreamQualityResultPayload,
  RemoteWindowVideoPreference,
  RemoteWindowVideoProfile,
  RemoteWindowStreamTargetManifest,
} from '../../lib/types';
import {
  acceptRemoteWindowQualityResult,
  beginRemoteWindowQualityRequest,
  createRemoteWindowQualityApplyState,
  hasRemoteWindowQualityKey,
  rejectRemoteWindowQualityRequest,
  type RemoteWindowQualityApplyState,
} from '../../lib/remote-window-quality-controller';
import {
  applyRemoteWindowMaxFrameRate,
  applyRemoteWindowZoomCaptureProfile,
  clearRemoteWindowVideoObservationWindow,
  createRemoteWindowVideoAdaptiveState,
  getRemoteWindowSourceRect,
  resolveRemoteWindowAreaScaledProfile,
  resolveWorkspaceVideoProfile,
  resolveRemoteWindowVideoAdaptiveDecision,
  resolveInitialRemoteWindowVideoProfile,
  resolveRemoteWindowZoomCaptureFactor,
  type RemoteWindowBitrateTier,
  type RemoteWindowQualityMaxFrameRate,
  type RemoteWindowNetworkQualityInput,
  type RemoteWindowResolutionScale,
  type RemoteWindowVideoAdaptiveState,
  type RemoteWindowVideoPressureCause,
  type RemoteWindowVideoStatsSample,
} from '../../lib/remote-window-video-quality';
import { readStoredNetworkPolicy } from '../../lib/mobile-ui';
import { subscribeNativeForegroundResume } from '../../lib/native-lifecycle-channel';
import {
  getRemoteWindowNetworkConnection,
  readRemoteWindowNetworkQuality,
} from './remote-window-overlay-helpers';

export type RemoteWindowQualityUpdater = (
  sessionId: string,
  payload: Omit<RemoteWindowStreamQualityRequestPayload, 'requestId'>,
) => Promise<RemoteWindowStreamQualityResultPayload>;

export interface UseRemoteWindowQualityOptions {
  activeSessionId: string | null | undefined;
  streamId: string | null;
  targetId: string | null;
  mediaPlan: RemoteWindowStreamQualityRequestPayload['mediaPlan'] | null;
  streamReady: boolean;
  sessionTransportReady?: boolean;
  // The stream id sent to the daemon is the one that owns quality. Readiness
  // of that exact stream is enough; comparing it to a secondary focus ref made
  // the first/active stream unable to accept quality changes.
  qualityStreamActive: boolean;
  videoPreference: RemoteWindowVideoPreference;
  bitrateTier?: RemoteWindowBitrateTier;
  resolutionScale?: RemoteWindowResolutionScale;
  maxBitrateCapBps?: number | null;
  maxFrameRateFps?: RemoteWindowQualityMaxFrameRate;
  /**
   * True when host Rust VideoQosController owns real-time ABR over RTCP so
   * client-side polling only projects adaptiveCause telemetry without
   * issuing competing manual/auto quality writes.
   */
  serverManagedAdaptive?: boolean;
  audioEnabled?: boolean;
  visibilityPolicy?: StreamVisibilityPolicyDecision;
  /**
   * Live projection zoom. >= 2 engages a raised capture ceiling; below the
   * release threshold it returns to the base resolution. The sticky factor
   * lives in the pure `resolveRemoteWindowZoomCaptureFactor` owner.
   */
  zoomScale?: number;
  target?: RemoteWindowStreamTargetManifest | null;
  workspaceAtlasTargets?: readonly RemoteWindowStreamTargetManifest[];
  updateStreamQuality?: RemoteWindowQualityUpdater;
  /** Bumped only when the user explicitly selects a quality option; never set on initial mount. */
  userQualityEpoch?: number;
  collectStatsRef: RefObject<(() => Promise<RemoteWindowVideoStatsSample | null>) | null>;
}

interface RemoteWindowQueuedQuality {
  sessionId: string;
  streamId: string;
  targetId: string;
  qualityKey: string;
  videoProfile: RemoteWindowVideoProfile;
  /**
   * Client-local request origin. `manual` follows the user's desired profile
   * and latest-wins queue; `adaptive` is produced by the pure policy and never
   * queues or overwrites a pending manual intent. Never sent on the wire.
   */
  origin: 'manual' | 'adaptive';
  userInitiated?: boolean;
  /**
   * Adaptive requests only: the candidate state returned by the same pure
   * policy call. It is carried inside this request closure and committed only
   * when the matching applied ACK settles; reject/throw/timeout/stale
   * generation discard it and keep the last applied level.
   */
  adaptiveState?: RemoteWindowVideoAdaptiveState | null;
}

interface RemoteWindowActiveQualityRequest {
  generation: number;
  revision: number;
}

function buildQualityKey(options: {
  sessionId: string;
  streamId: string;
  targetId: string;
  videoProfile: RemoteWindowVideoProfile;
}) {
  return `${options.sessionId}|${options.streamId}|${options.targetId}|${JSON.stringify(options.videoProfile)}`;
}

// The receiver binds lane/mediaEpoch/trackId to the stream identity. A sample
// without a confirmable media identity, or one whose identity changed, cannot
// establish credible health; it is treated as unknown instead of inventing a
// second epoch source.
function resolveRemoteWindowStatsIdentity(sample: RemoteWindowVideoStatsSample): string | null {
const mediaEpoch = typeof sample.mediaEpoch === 'number' && Number.isFinite(sample.mediaEpoch)
    ? sample.mediaEpoch
    : null;
const trackId = typeof sample.trackId === 'string' && sample.trackId.length > 0 ? sample.trackId : null;
return (mediaEpoch === null || trackId === null) ? (() => {
    return null;
  })() : (() => {
return `${mediaEpoch}|${trackId}`;
})();
}

export function useRemoteWindowQuality({
  workspaceAtlasTargets,
  activeSessionId,
  streamId,
  targetId,
  mediaPlan,
  streamReady,
  sessionTransportReady = true,
  qualityStreamActive,
  videoPreference,
  bitrateTier,
  resolutionScale = 'native',
  maxBitrateCapBps,
  maxFrameRateFps = 60,
  serverManagedAdaptive = false,
  audioEnabled,
  visibilityPolicy,
  zoomScale,
  target,
  updateStreamQuality,
  userQualityEpoch = 0,
  collectStatsRef,
}: UseRemoteWindowQualityOptions) {
  const [networkQuality, setNetworkQuality] = useState<RemoteWindowNetworkQualityInput | null>(
    () => readRemoteWindowNetworkQuality(),
  );
  const [qualityApplyState, setQualityApplyState] = useState<RemoteWindowQualityApplyState>(
    () => createRemoteWindowQualityApplyState(),
  );
  const [adaptiveCause, setAdaptiveCause] = useState<RemoteWindowVideoPressureCause>('none');
  const [lastStatsSample, setLastStatsSample] = useState<RemoteWindowVideoStatsSample | null>(null);
  const [gameMode, setGameMode] = useState<boolean>(() => readRemoteWindowGameMode());
  useEffect(() => remoteGameModeSignalChannel.subscribe(setGameMode), []);
  const qualityApplyStateRef = useRef(qualityApplyState);
  const queuedLatestQualityRef = useRef<RemoteWindowQueuedQuality | null>(null);
  const requestQualityRef = useRef<((options: RemoteWindowQueuedQuality) => void) | null>(null);
  const requestGenerationRef = useRef(0);
  const activeRequestRef = useRef<RemoteWindowActiveQualityRequest | null>(null);
  const mountedRef = useRef(false);
  // Applied adaptive level/pressureCause plus the current observation window.
  // This is client-local adaptive state, distinct from the quality
  // transaction state above; candidate tiers are never written here.
  const adaptiveStateRef = useRef<RemoteWindowVideoAdaptiveState | null>(null);
  // Fresh valid samples to observe (without deciding) after a matching applied
  // request. Unknown ticks do not consume these slots.
  const adaptiveSkipSamplesRef = useRef(0);
  const adaptiveIdentityRef = useRef<string | null>(null);
  qualityApplyStateRef.current = qualityApplyState;

  const baseDesiredProfile = useMemo(() => {
return (workspaceAtlasTargets && target && bitrateTier) ? (() => {
      return resolveWorkspaceVideoProfile({
        targets: workspaceAtlasTargets, target, bitrateTier, preference: videoPreference,
        network: networkQuality, policy: readStoredNetworkPolicy(), maxFrameRateFps, maxBitrateCapBps,
      });
    })() : (() => {
const effectiveTier: RemoteWindowBitrateTier | undefined = bitrateTier
      ? (videoPreference === 'smooth' ? 'smooth' : bitrateTier)
      : undefined;
const areaScaled = effectiveTier && target
      ? resolveRemoteWindowAreaScaledProfile({
          target,
          resolutionScale,
          bitrateTier: effectiveTier,
          maxFrameRateFps,
        })
      : null;
const profile = resolveInitialRemoteWindowVideoProfile(
      areaScaled ? areaScaled.preference : videoPreference,
      null,
      false,
      {
        ...(target ? { target } : {}),
        ...(resolutionScale ? { resolutionScale } : {}),
        ...(typeof maxBitrateCapBps === 'number' ? { maxBitrateCapBps } : {}),
      },
    );
const fpsBound = applyRemoteWindowMaxFrameRate(profile, maxFrameRateFps);
return (areaScaled) ? (() => {
      const hasManualCap = typeof maxBitrateCapBps === 'number' && Number.isFinite(maxBitrateCapBps);
      return {
        ...fpsBound,
        maxCaptureWidth: areaScaled.maxCaptureWidth,
        maxCaptureHeight: areaScaled.maxCaptureHeight,
        maxBitrateBps: hasManualCap ? Math.min(areaScaled.maxBitrateBps, maxBitrateCapBps) : areaScaled.maxBitrateBps,
      };
    })() : (() => {
return {
      ...fpsBound,
    };
})();
})();
}, [bitrateTier, maxBitrateCapBps, maxFrameRateFps, resolutionScale, target, videoPreference, workspaceAtlasTargets, networkQuality]);

  // B-2 zoom-aware capture ceiling. The factor is sticky across the release
  // threshold, so only a real change of zoom band produces a new profile (and
  // therefore a new quality request).
  const zoomCaptureFactorRef = useRef(1);
  const effectiveZoomScale = Number.isFinite(zoomScale) ? Number(zoomScale) : 1;
  const zoomCaptureFactor = resolveRemoteWindowZoomCaptureFactor(
    zoomCaptureFactorRef.current,
    effectiveZoomScale,
  );
  zoomCaptureFactorRef.current = zoomCaptureFactor;
  const desiredProfile = useMemo(() => {
const gamePolicy = resolveGameModeCapturePolicy(gameMode);
const zoomAdjusted = workspaceAtlasTargets || !gamePolicy.allowZoomAmplification
      ? baseDesiredProfile
      : applyRemoteWindowZoomCaptureProfile(baseDesiredProfile, {
          factor: zoomCaptureFactor,
          source: target ? getRemoteWindowSourceRect(target) : null,
          maxBitrateCapBps,
        });
const modeAdjusted = gameMode
      ? (() => {
          const clientDisplayPx = readClientTargetDisplayPixels();
          const capped = resolveGameModeCaptureBounds({
            gameMode: true,
            requestedWidth: zoomAdjusted.maxCaptureWidth,
            requestedHeight: zoomAdjusted.maxCaptureHeight,
            targetDisplayWidthPx: clientDisplayPx?.widthPx ?? null,
            targetDisplayHeightPx: clientDisplayPx?.heightPx ?? null,
          });
          return {
            ...zoomAdjusted,
            gameMode: true,
            maxCaptureWidth: capped.width,
            maxCaptureHeight: capped.height,
            maxBitrateBps: maxBitrateCapBps == null
              ? Math.max(zoomAdjusted.maxBitrateBps, resolveGameModePolicy(true, 'lan').minLanBitrateBps)
              : zoomAdjusted.maxBitrateBps,
            maxFrameRateFps: Math.max(zoomAdjusted.maxFrameRateFps, 60),
            maxFrameAgeMs: Math.min(zoomAdjusted.maxFrameAgeMs, 24),
            keyframeIntervalSec: Math.max(zoomAdjusted.keyframeIntervalSec ?? 12, 12),
          };
        })()
      : zoomAdjusted;
return (!visibilityPolicy || visibilityPolicy.deliveryMode === 'active') ? (() => {
      return modeAdjusted.videoPaused ? { ...modeAdjusted, videoPaused: false } : modeAdjusted;
    })() : (() => {
return {
      ...modeAdjusted,
      maxFrameRateFps: visibilityPolicy.maxFrameRateCap !== null
        ? Math.min(modeAdjusted.maxFrameRateFps, visibilityPolicy.maxFrameRateCap)
        : modeAdjusted.maxFrameRateFps,
      maxBitrateBps: visibilityPolicy.maxBitrateCapBps !== null
        ? Math.min(modeAdjusted.maxBitrateBps, visibilityPolicy.maxBitrateCapBps)
        : modeAdjusted.maxBitrateBps,
      videoPaused: visibilityPolicy.videoPaused,
    };
})();
}, [baseDesiredProfile, gameMode, maxBitrateCapBps, target, zoomCaptureFactor, workspaceAtlasTargets, visibilityPolicy]);
  const desiredProfileRef = useRef(desiredProfile);
  const maxFrameRateFpsRef = useRef(maxFrameRateFps);
  desiredProfileRef.current = desiredProfile;
  maxFrameRateFpsRef.current = maxFrameRateFps;

  useEffect(() => {
const connection = getRemoteWindowNetworkConnection();
return (!connection || typeof connection.addEventListener !== 'function') ? (() => {
      return;
    })() : (() => {
const handleNetworkChange = () => setNetworkQuality(readRemoteWindowNetworkQuality());
connection.addEventListener('change', handleNetworkChange);
return () => connection.removeEventListener('change', handleNetworkChange);
})();
}, []);

  // Unknown/indecisive or non-applied outcomes must drop the in-progress
  // observation window (consecutive pressure / stable-since / last sample)
  // while retaining the applied level and its cause. A healthy window can
  // therefore never accumulate across a gap.
  const clearAdaptiveObservation = useCallback(() => {
    const previous = adaptiveStateRef.current;
    ((previous) ? (() => {
      const cleared = clearRemoteWindowVideoObservationWindow(previous);
      adaptiveStateRef.current = cleared;
      setAdaptiveCause(cleared.pressureCause);
    })() : undefined);
  }, []);

  // The single adaptive commit point. It runs only from the request closure
  // after a matching applied ACK. Manual/adaptive both arm skip=2; a manual
  // applied baseline clears the adaptive state, while an adaptive applied
  // adopts the candidate tier carried by that exact closure.
  const commitAppliedAdaptiveQuality = useCallback((options: RemoteWindowQueuedQuality) => {
adaptiveSkipSamplesRef.current = 2;
return (options.origin === 'manual') ? (() => {
      const baseline = createRemoteWindowVideoAdaptiveState();
      adaptiveStateRef.current = baseline;
      setAdaptiveCause(baseline.pressureCause);
      return;
    })() : (() => {
const candidate = options.adaptiveState;
return (!candidate) ? (() => {
      return;
    })() : (() => {
const committed: RemoteWindowVideoAdaptiveState = {
      pressureCause: candidate.pressureCause,
      level: candidate.level,
      consecutivePressureSamples: 0,
      stableSinceMs: null,
      lastAdjustmentAtMs: Date.now(),
      lastSample: null,
      baselineRttMs: candidate.baselineRttMs ?? adaptiveStateRef.current?.baselineRttMs ?? null,
    };
adaptiveStateRef.current = committed;
setAdaptiveCause(committed.pressureCause);
})();
})();
}, []);

  // A tick that cannot establish a usable observation (missing/rejected read,
  // absent media identity) is finalized by the pure policy's unknown branch
  // exactly once: the returned observation window is committed, the applied
  // level/cause are retained, no quality request is dispatched, and the fresh
  // sample slots are left untouched. This runs before any manual-in-flight
  // early return so an in-flight request cannot mask a broken observation.
  const observeUnknownAdaptiveSample = useCallback((generation: number) => {
return (requestGenerationRef.current !== generation) ? (() => {
      return;
    })() : (() => {
const decision = resolveRemoteWindowVideoAdaptiveDecision({
      preference: videoPreference,
      target: target ?? undefined,
      resolutionScale,
      previous: adaptiveStateRef.current,
      sample: null,
      userMaxBitrateBps: desiredProfileRef.current.maxBitrateBps,
      lastAcknowledgedMaxBitrateBps: qualityApplyStateRef.current.acknowledged?.profile.maxBitrateBps ?? null,
    });
adaptiveStateRef.current = decision.state;
setAdaptiveCause(decision.cause);
})();
}, [resolutionScale, target, videoPreference]);

  // One serial media tick. The policy runs over the applied adaptive state and
  // the same real sample the receiver just produced; only a matching applied
  // ACK later commits a candidate tier. Auto never queues and never overwrites
  // a pending manual intent, and manual in-flight/skip>0 suppress the dispatch.
  const runAdaptiveQualityTick = useCallback((generation: number, sample: RemoteWindowVideoStatsSample) => {
return (requestGenerationRef.current !== generation) ? (() => {
      return;
    })() : (adaptiveSkipSamplesRef.current > 0) ? (() => {
      adaptiveSkipSamplesRef.current -= 1;
      return;
    })() : (() => {
const decision = resolveRemoteWindowVideoAdaptiveDecision({
      preference: videoPreference,
      target: target ?? undefined,
      resolutionScale,
      previous: adaptiveStateRef.current,
      sample,
      workspaceProfile: workspaceAtlasTargets ? desiredProfileRef.current : undefined,
      userMaxBitrateBps: desiredProfileRef.current.maxBitrateBps,
      lastAcknowledgedMaxBitrateBps: qualityApplyStateRef.current.acknowledged?.profile.maxBitrateBps ?? null,
    });
setAdaptiveCause(decision.cause);
return (serverManagedAdaptive) ? (() => {
      adaptiveStateRef.current = decision.state;
      return;
    })() : (decision.unknown || decision.reason === 'hold' || decision.reason === 'baseline') ? (() => {
      adaptiveStateRef.current = decision.state;
      return;
    })() : (qualityApplyStateRef.current.phase === 'requested'
      || queuedLatestQualityRef.current !== null) ? (() => {
      return;
    })() : (qualityApplyStateRef.current.phase === 'rejected' && qualityApplyStateRef.current.unsupported) ? (() => {
      return;
    })() : (() => {
const acknowledgedFocusProfile = qualityApplyStateRef.current.acknowledged?.profile;
const senderDegradedOnFocus = qualityApplyStateRef.current.acknowledged?.senderParametersDegraded
      .some((lane) => lane.lane === 'focus');
const autoProfile = workspaceAtlasTargets ? decision.profile : applyRemoteWindowZoomCaptureProfile(
      applyRemoteWindowMaxFrameRate(decision.profile, maxFrameRateFpsRef.current),
      {
        factor: zoomCaptureFactorRef.current,
        source: target ? getRemoteWindowSourceRect(target) : null,
        maxBitrateCapBps,
      },
    );
return (senderDegradedOnFocus
      && acknowledgedFocusProfile
      && autoProfile.maxFrameRateFps === acknowledgedFocusProfile.maxFrameRateFps
      && autoProfile.maxCaptureWidth === acknowledgedFocusProfile.maxCaptureWidth
      && autoProfile.maxCaptureHeight === acknowledgedFocusProfile.maxCaptureHeight) ? (() => {
      return;
    })() : (qualityApplyStateRef.current.acknowledged === null) ? (() => {
      return;
    })() : (() => {
requestQualityRef.current?.({
      sessionId: activeSessionId ?? '',
      streamId: streamId ?? '',
      targetId: targetId ?? '',
      qualityKey: buildQualityKey({
        sessionId: activeSessionId ?? '',
        streamId: streamId ?? '',
        targetId: targetId ?? '',
        videoProfile: autoProfile,
      }),
      videoProfile: autoProfile,
      origin: 'adaptive',
      adaptiveState: decision.state,
    });
})();
})();
})();
}, [activeSessionId, maxBitrateCapBps, serverManagedAdaptive, streamId, target, targetId, videoPreference, resolutionScale, workspaceAtlasTargets]);

  const requestAcknowledgedQuality = useCallback((options: RemoteWindowQueuedQuality) => {
return (!updateStreamQuality || !mediaPlan) ? (() => {
      return;
    })() : (() => {
const current = qualityApplyStateRef.current;
return (current.phase === 'requested') ? (() => {
return (options.origin === 'adaptive') ? (() => {
        return;
      })() : (() => {
((current.qualityKey !== options.qualityKey) ? (() => {
        queuedLatestQualityRef.current = options;
      })() : undefined);
return;
})();
})() : (hasRemoteWindowQualityKey(current, options.qualityKey)) ? (() => {
      return;
    })() : (() => {
const pending = beginRemoteWindowQualityRequest({
      state: current,
      qualityKey: options.qualityKey,
      requested: options.videoProfile,
    });
qualityApplyStateRef.current = pending.state;
setQualityApplyState(pending.state);
let settled = false;
const generation = requestGenerationRef.current;
const continueWithQueuedLatest = () => {
      const queued = queuedLatestQualityRef.current;
      queuedLatestQualityRef.current = null;
      ((queued) ? (() => {
        queueMicrotask(() => requestQualityRef.current?.(queued));
      })() : undefined);
    };
activeRequestRef.current = {
      generation,
      revision: pending.revision,
    };
void updateStreamQuality(options.sessionId, {
      streamId: options.streamId,
      streamGroupId: options.streamId,
      mediaPlan,
      mediaPlanVersion: 2,
      revision: pending.revision,
      targetId: options.targetId,
      videoProfile: options.userInitiated
        ? { ...options.videoProfile, userInitiated: true }
        : options.videoProfile,
      ...(typeof audioEnabled === 'boolean' ? { audioEnabled } : {}),
    }).then((result) => {
return (settled || !mountedRef.current || requestGenerationRef.current !== generation) ? (() => {
        return;
      })() : (() => {
settled = true;
activeRequestRef.current = null;
const next = acceptRemoteWindowQualityResult(qualityApplyStateRef.current, result);
qualityApplyStateRef.current = next;
setQualityApplyState(next);
((next.phase === 'applied') ? (() => {
        commitAppliedAdaptiveQuality(options);
      })() : (() => { ((next.phase === 'rejected') ? (() => {
        clearAdaptiveObservation();
      })() : undefined); })());
const queued = queuedLatestQualityRef.current;
return (queued && next.phase === 'applied' && next.qualityKey === queued.qualityKey) ? (() => {
        queuedLatestQualityRef.current = null;
        return;
      })() : (() => {
continueWithQueuedLatest();
})();
})();
}).catch((error) => {
return (settled || !mountedRef.current || requestGenerationRef.current !== generation) ? (() => {
        return;
      })() : (() => {
settled = true;
activeRequestRef.current = null;
const next = rejectRemoteWindowQualityRequest({
        state: qualityApplyStateRef.current,
        revision: pending.revision,
        code: error instanceof Error ? error.name : undefined,
        message: error instanceof Error ? error.message : String(error),
      });
qualityApplyStateRef.current = next;
setQualityApplyState(next);
clearAdaptiveObservation();
continueWithQueuedLatest();
})();
});
})();
})();
}, [clearAdaptiveObservation, commitAppliedAdaptiveQuality, mediaPlan, updateStreamQuality]);
  requestQualityRef.current = requestAcknowledgedQuality;

  // The acknowledged record is bound to the stream/group identity that applied
  // it. Changing streams tears down the previous record instead of carrying a
  // foreign ACK forward as if it were this stream's last applied profile.
  const streamIdentity = `${activeSessionId || ''}|${streamId || ''}|${targetId || ''}`;
  const previousStreamIdentityRef = useRef(streamIdentity);
  useEffect(() => {
return (previousStreamIdentityRef.current === streamIdentity) ? (() => {
      return;
    })() : (() => {
previousStreamIdentityRef.current = streamIdentity;
requestGenerationRef.current += 1;
((activeRequestRef.current) ? (() => {
      activeRequestRef.current = null;
    })() : undefined);
queuedLatestQualityRef.current = null;
setAdaptiveCause('none');
adaptiveStateRef.current = null;
adaptiveSkipSamplesRef.current = 0;
adaptiveIdentityRef.current = null;
const next = createRemoteWindowQualityApplyState();
qualityApplyStateRef.current = next;
setQualityApplyState(next);
})();
}, [streamIdentity]);

  const resetQualityState = useCallback(() => {
    requestGenerationRef.current += 1;
    ((activeRequestRef.current) ? (() => {
      activeRequestRef.current = null;
    })() : undefined);
    queuedLatestQualityRef.current = null;
    setAdaptiveCause('none');
    adaptiveStateRef.current = null;
    adaptiveSkipSamplesRef.current = 0;
    adaptiveIdentityRef.current = null;
    const next = createRemoteWindowQualityApplyState();
    qualityApplyStateRef.current = next;
    setQualityApplyState(next);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activeRequestRef.current = null;
      adaptiveStateRef.current = null;
      adaptiveSkipSamplesRef.current = 0;
      adaptiveIdentityRef.current = null;
    };
  }, []);

  const lastAppliedUserQualityEpochRef = useRef(0);
  const prevTransportReadyRef = useRef(sessionTransportReady);
  const [resumeRetryEpoch, setResumeRetryEpoch] = useState(0);
  const rearmRejectedQuality = useCallback(() => {
    const current = qualityApplyStateRef.current;
    ((current.phase === 'rejected' || current.phase === 'idle') ? (() => {
      const next = createRemoteWindowQualityApplyState();
      qualityApplyStateRef.current = next;
      setQualityApplyState(next);
      setResumeRetryEpoch((prev) => prev + 1);
    })() : (() => { ((visibilityPolicy?.videoPaused === false && current.acknowledged?.profile?.videoPaused === true) ? (() => {
      setResumeRetryEpoch((prev) => prev + 1);
    })() : undefined); })());
  }, [visibilityPolicy?.videoPaused]);
  useEffect(() => {
    const becameReady = sessionTransportReady && !prevTransportReadyRef.current;
    prevTransportReadyRef.current = sessionTransportReady;
    ((becameReady) ? (() => { rearmRejectedQuality(); })() : undefined);
  }, [rearmRejectedQuality, sessionTransportReady]);
  useEffect(() => subscribeNativeForegroundResume(() => {
    ((sessionTransportReady) ? (() => { rearmRejectedQuality(); })() : undefined);
  }), [rearmRejectedQuality, sessionTransportReady]);
  useEffect(() => {
return (!streamReady || !qualityStreamActive || !sessionTransportReady || !activeSessionId || !streamId || !targetId) ? (() => {
      return;
    })() : (() => {
const userInitiated = userQualityEpoch > 0 && userQualityEpoch !== lastAppliedUserQualityEpochRef.current;
((userInitiated) ? (() => {
      lastAppliedUserQualityEpochRef.current = userQualityEpoch;
    })() : undefined);
requestAcknowledgedQuality({
      sessionId: activeSessionId,
      streamId,
      targetId,
      qualityKey: `${buildQualityKey({ sessionId: activeSessionId, streamId, targetId, videoProfile: desiredProfile })}:audio=${Boolean(audioEnabled)}`,
      videoProfile: desiredProfile,
      origin: 'manual',
      userInitiated,
    });
})();
}, [activeSessionId, audioEnabled, desiredProfile, qualityStreamActive, requestAcknowledgedQuality, resumeRetryEpoch, sessionTransportReady, streamId, streamReady, targetId, userQualityEpoch]);

  useEffect(() => {
return (!streamReady || !qualityStreamActive || !activeSessionId || !streamId || !targetId) ? (() => {
      return;
    })() : (() => {
let stopped = false;
let inFlight = false;
const tick = async () => {
const generation = requestGenerationRef.current;
return (inFlight || stopped) ? (() => {
        return;
      })() : (async () => {
const collectStats = collectStatsRef.current;
return (!collectStats) ? (() => {
        observeUnknownAdaptiveSample(generation);
        return;
      })() : (async () => {
inFlight = true;
try {
        const sample = await collectStats();
        for (let __policyOnce8 = (stopped || requestGenerationRef.current !== generation) ? 1 : 0; __policyOnce8-- > 0;) {
          return;
        }
        for (let __policyOnce9 = (!sample) ? 1 : 0; __policyOnce9-- > 0;) {
          observeUnknownAdaptiveSample(generation);
          return;
        }
        const liveSample = sample!;
        setLastStatsSample(liveSample);
        const identity = resolveRemoteWindowStatsIdentity(liveSample);
        for (let __policyOnce10 = (identity === null) ? 1 : 0; __policyOnce10-- > 0;) {
          // An unconfirmable identity clears the observation window through the
          // policy unknown branch and never dispatches.
          observeUnknownAdaptiveSample(generation);
          return;
        }
        for (let __policyOnce11 = (adaptiveIdentityRef.current !== null && adaptiveIdentityRef.current !== identity) ? 1 : 0; __policyOnce11-- > 0;) {
          // A lane/track identity change admitted by the receiver. Hold this
          // tick as unknown so no sample crosses identities, then advance the
          // observed identity so the next tick can rebuild a baseline. The old
          // identity is never left latched, otherwise adaptive downgrade and
          // restore would stop for the rest of the stream.
          adaptiveIdentityRef.current = identity;
          observeUnknownAdaptiveSample(generation);
          return;
        }
        adaptiveIdentityRef.current = identity;
        runAdaptiveQualityTick(generation, liveSample);
      } catch (error) {
        for (let __policyOnce12 = (stopped || requestGenerationRef.current !== generation) ? 1 : 0; __policyOnce12-- > 0;) {
          return;
        }
        // A rejected read keeps its original diagnostic and is fed into the
        // same policy unknown branch; it is never synthesized into a healthy
        // sample and never dispatches a quality request.
        console.warn('[useRemoteWindowQuality] remote window stats quality update failed:', error);
        observeUnknownAdaptiveSample(generation);
      } finally {
        // Release only this tick's admission; a later generation owns its own.
        inFlight = false;
      }
})();
})();
};
const timer = window.setInterval(() => void tick(), 2000);
void tick();
return () => {
      stopped = true;
      window.clearInterval(timer);
    };
})();
}, [activeSessionId, collectStatsRef, observeUnknownAdaptiveSample, qualityStreamActive, runAdaptiveQualityTick, streamId, streamReady, targetId, visibilityPolicy?.videoPaused]);

  return {
    activeProfile: qualityApplyState.acknowledged?.profile ?? null,
    adaptiveCause,
    qualityStatus: qualityApplyState.phase === 'applied'
      ? 'applied' as const
      : qualityApplyState.phase === 'requested'
        ? 'requested' as const
        : qualityApplyState.phase === 'rejected'
          ? qualityApplyState.unsupported ? 'unsupported' as const : 'rejected' as const
          : 'idle' as const,
    lastAck: qualityApplyState.acknowledged,
    senderParametersDegraded: qualityApplyState.acknowledged?.senderParametersDegraded ?? [],
    failureMessage: qualityApplyState.phase === 'rejected' ? qualityApplyState.message : null,
    failureCode: qualityApplyState.phase === 'rejected' ? qualityApplyState.code : null,
    networkQuality,
    qualityApplyState,
    lastStatsSample,
    resetQualityState,
  };
}
