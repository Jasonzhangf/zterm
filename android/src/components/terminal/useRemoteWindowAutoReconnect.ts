// @policy-table
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  NETWORK_ROUTE_CONSTANTS,
  applyNetworkRouteEvent,
  classifyPathKindFromLabel,
  createInitialNetworkRouteMemory,
  deriveIceTransportPolicy,
  type NetworkRouteMemory,
} from '@zterm/shared';
import type { RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';
import { subscribeNativeForegroundResume, subscribeNativeNetworkChange } from '../../lib/native-lifecycle-channel';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';
import {
  reduceRemoteWindowRecoveryDecision,
  resolveRemoteWindowLivenessProbeDelayMs,
} from './remote-window-recovery-state';

export interface UseRemoteWindowAutoReconnectOptions {
  state: RemoteWindowOverlayState;
  activeSessionId?: string | null;
  appForegroundActive?: boolean;
  sessionTransportReady?: boolean;
  suppressAutoReconnect?: boolean;
  receiverAttached?: boolean;
  videoHasPlayed?: boolean;
  activeRoutePathLabel?: string | null;
  onProbeActiveStreamLiveness?: () => Promise<boolean>;
  onEscalateRecovery?: (attempt: number) => boolean | void;
  onRetryTarget: (
    target: RemoteWindowStreamTargetManifest,
    targets: RemoteWindowStreamTargetManifest[],
    options?: { ephemeralSmoothFallback?: boolean; iceTransportPolicy?: 'all' | 'relay' },
  ) => void;
}

export function useRemoteWindowAutoReconnect({
  state,
  activeSessionId,
  appForegroundActive = true,
  sessionTransportReady = true,
  suppressAutoReconnect = false,
  receiverAttached = true,
  videoHasPlayed = true,
  activeRoutePathLabel = null,
  onProbeActiveStreamLiveness,
  onEscalateRecovery,
  onRetryTarget,
}: UseRemoteWindowAutoReconnectOptions) {
  void receiverAttached;
  void videoHasPlayed;
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const [waitingForNetworkOnline, setWaitingForNetworkOnline] = useState(false);
  const reconnectTimerRef = useRef<number | null>(null);
  const livenessProbeTimerRef = useRef<number | null>(null);
  const pendingResumeTimerRef = useRef<number | null>(null);
  const latestStateRef = useRef(state);
  latestStateRef.current = state;
  const routeMemoryRef = useRef<NetworkRouteMemory>(createInitialNetworkRouteMemory('auto'));
  const prevTransportReadyRef = useRef(sessionTransportReady);
  const prevAppForegroundActiveRef = useRef(appForegroundActive);
  const resumedFailureRef = useRef<{ state: RemoteWindowOverlayState; attempt?: number } | null>(null);
  const onRetryTargetRef = useRef(onRetryTarget);
  onRetryTargetRef.current = onRetryTarget;
  const onProbeActiveStreamLivenessRef = useRef(onProbeActiveStreamLiveness);
  onProbeActiveStreamLivenessRef.current = onProbeActiveStreamLiveness;
  const onEscalateRecoveryRef = useRef(onEscalateRecovery);
  onEscalateRecoveryRef.current = onEscalateRecovery;

  const clearReconnectTimer = useCallback(() => {
    ((reconnectTimerRef.current !== null) ? (() => {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    })() : undefined);
  }, []);

  const clearLivenessProbeTimer = useCallback(() => {
    ((livenessProbeTimerRef.current !== null) ? (() => {
      window.clearTimeout(livenessProbeTimerRef.current);
      livenessProbeTimerRef.current = null;
    })() : undefined);
  }, []);

  const clearPendingResumeTimer = useCallback(() => {
    ((pendingResumeTimerRef.current !== null) ? (() => {
      window.clearTimeout(pendingResumeTimerRef.current);
      pendingResumeTimerRef.current = null;
    })() : undefined);
  }, []);

  const handleRetryFailedStream = useCallback((
    fallbackToSmooth = false,
    iceTransportPolicy?: 'all' | 'relay',
    scheduledAttempt?: number,
  ) => {
return (state.phase !== 'targetLocked' || !activeSessionId?.trim()) ? (() => {
      return;
    })() : (() => {
((state.streamStatus === 'error') ? (() => {
      resumedFailureRef.current = { state, attempt: scheduledAttempt };
    })() : undefined);
clearReconnectTimer();
setWaitingForNetworkOnline(false);
onRetryTargetRef.current(state.target, state.targets, {
      ephemeralSmoothFallback: fallbackToSmooth,
      ...(iceTransportPolicy ? { iceTransportPolicy } : {}),
    });
})();
}, [activeSessionId, clearReconnectTimer, state]);

  const autoReconnectSuppressed = suppressAutoReconnect
    || (state.phase === 'targetLocked'
    && state.streamStatus === 'error'
    && Boolean(
      state.streamErrorMessage?.includes('已被其他设备')
      || state.streamErrorMessage?.includes('正在被其他设备')
      || state.streamErrorMessage?.includes('remote_window_stream_occupied')
      || state.streamErrorMessage?.includes('remote_window_takeover')
      || state.streamErrorMessage?.includes('编码资源已满')
      || state.streamErrorMessage?.includes('remote_window_encoder_budget_exceeded')
      || state.streamErrorMessage?.includes('已锁屏'),
    ));
  const isErrorOrWaiting = state.phase === 'targetLocked' && state.streamStatus === 'error' && !autoReconnectSuppressed;
  const recoveryDecision = reduceRemoteWindowRecoveryDecision({
    type: 'sync',
    locked: state.phase === 'targetLocked',
    streamStatus: state.phase === 'targetLocked' ? state.streamStatus : null,
    hasSession: Boolean(activeSessionId?.trim()),
    transportReady: sessionTransportReady,
    online: typeof navigator === 'undefined' || navigator.onLine !== false,
    attempt: reconnectAttempt,
  });
  const retryExhausted = isErrorOrWaiting && recoveryDecision.phase === 'exhausted';

  const resumeFailedTarget = useCallback((type: 'foreground-resume' | 'transport-ready' | 'online' = 'foreground-resume') => {
return (resumedFailureRef.current?.state === state
      || autoReconnectSuppressed
      || state.phase !== 'targetLocked'
      || state.streamStatus !== 'error'
      || state.streamHandoff !== null
      || !activeSessionId?.trim()
      || !sessionTransportReady) ? (() => { return; })() : (() => {
const decision = reduceRemoteWindowRecoveryDecision({
      type,
      locked: true,
      streamStatus: state.streamStatus,
      hasSession: Boolean(activeSessionId?.trim()),
      transportReady: sessionTransportReady,
    });
return (!decision.retryNow) ? (() => { return; })() : (() => {
clearReconnectTimer();
((decision.resetAttempt) ? (() => {
      setReconnectAttempt(0);
      ((state.phase !== 'targetLocked') ? (() => {
        routeMemoryRef.current = createInitialNetworkRouteMemory('auto', Date.now());
      })() : undefined);
    })() : undefined);
handleRetryFailedStream(decision.fallbackToSmooth);
})();
})();
}, [activeSessionId, autoReconnectSuppressed, clearReconnectTimer, handleRetryFailedStream, sessionTransportReady, state]);

  const scheduleActiveStreamLivenessCheck = useCallback((delayMs: number) => {
return (state.phase !== 'targetLocked'
      || state.streamStatus !== 'streaming'
      || autoReconnectSuppressed
      || state.streamHandoff !== null
      || !activeSessionId?.trim()
      || !onProbeActiveStreamLivenessRef.current) ? (() => {
      return;
    })() : (() => {
clearLivenessProbeTimer();
livenessProbeTimerRef.current = window.setTimeout(() => {
livenessProbeTimerRef.current = null;
const probe = onProbeActiveStreamLivenessRef.current;
return (!probe) ? (() => { return; })() : (() => {
void probe().then((alive) => {
        ((!alive && state.phase === 'targetLocked' && state.streamStatus === 'streaming') ? (() => {
          handleRetryFailedStream(false, 'all');
        })() : undefined);
      }).catch(() => undefined);
})();
}, delayMs);
})();
}, [activeSessionId, autoReconnectSuppressed, clearLivenessProbeTimer, handleRetryFailedStream, state]);

  const schedulePendingResumeRecovery = useCallback(() => {
    const isPending = state.phase === 'targetLocked'
      && (state.streamStatus === 'starting'
        || state.streamStatus === 'awaiting-first-data'
        || state.streamStatus === 'awaiting-first-frame');
    return (!isPending
      || autoReconnectSuppressed
      || !activeSessionId?.trim()
      || !sessionTransportReady
      || (state.phase === 'targetLocked' && state.streamHandoff !== null)) ? (() => {
      return;
    })() : (() => {
      clearPendingResumeTimer();
      pendingResumeTimerRef.current = window.setTimeout(() => {
        pendingResumeTimerRef.current = null;
        const latest = latestStateRef.current;
        const stillPending = latest.phase === 'targetLocked'
          && (latest.streamStatus === 'starting'
            || latest.streamStatus === 'awaiting-first-data'
            || latest.streamStatus === 'awaiting-first-frame')
          && latest.streamHandoff === null;
        ((stillPending) ? (() => {
          handleRetryFailedStream(false, 'all');
        })() : undefined);
      }, resolveRemoteWindowLivenessProbeDelayMs('foreground-resume-pending'));
    })();
  }, [activeSessionId, autoReconnectSuppressed, clearPendingResumeTimer, handleRetryFailedStream, sessionTransportReady, state]);

  useEffect(() => {
    const returning = appForegroundActive && !prevAppForegroundActiveRef.current;
    prevAppForegroundActiveRef.current = appForegroundActive;
    ((!isErrorOrWaiting || !appForegroundActive || (resumedFailureRef.current?.attempt ?? 0) < reconnectAttempt) ? (() => {
      resumedFailureRef.current = null;
    })() : undefined);
    const isPending = state.phase === 'targetLocked'
      && (state.streamStatus === 'starting'
        || state.streamStatus === 'awaiting-first-data'
        || state.streamStatus === 'awaiting-first-frame');
    ((!isPending) ? (() => { clearPendingResumeTimer(); })() : undefined);
    const handleForegroundResume = () => {
      ((isErrorOrWaiting) ? (() => {
        resumeFailedTarget('foreground-resume');
      })() : (isPending) ? (() => {
        schedulePendingResumeRecovery();
      })() : (() => {
        scheduleActiveStreamLivenessCheck(resolveRemoteWindowLivenessProbeDelayMs('foreground-resume'));
      })());
    };
    ((returning) ? (() => { handleForegroundResume(); })() : undefined);
    // ArkWeb can resume without ever reporting a DOM visibility transition.
    const unsubscribe = subscribeNativeForegroundResume(handleForegroundResume);
    return () => {
      unsubscribe();
      clearPendingResumeTimer();
    };
  }, [appForegroundActive, clearPendingResumeTimer, isErrorOrWaiting, reconnectAttempt, resumeFailedTarget, scheduleActiveStreamLivenessCheck, schedulePendingResumeRecovery, state]);

  useEffect(() => {
clearReconnectTimer();
return (resumedFailureRef.current?.state === state || autoReconnectSuppressed || (state.phase === 'targetLocked' && state.streamHandoff !== null)) ? (() => {
      setWaitingForNetworkOnline(false);
      return undefined;
    })() : (() => {
const decision = reduceRemoteWindowRecoveryDecision({
      type: 'sync',
      locked: state.phase === 'targetLocked',
      streamStatus: state.phase === 'targetLocked' ? state.streamStatus : null,
      hasSession: Boolean(activeSessionId?.trim()),
      transportReady: sessionTransportReady,
      online: typeof navigator === 'undefined' || navigator.onLine !== false,
      attempt: reconnectAttempt,
    });
((decision.resetAttempt) ? (() => {
      setReconnectAttempt(0);
      ((state.phase !== 'targetLocked') ? (() => {
        routeMemoryRef.current = createInitialNetworkRouteMemory('auto', Date.now());
      })() : undefined);
    })() : undefined);
setWaitingForNetworkOnline(decision.phase === 'awaiting-online');
const delayMs = decision.delayMs;
return (delayMs === null) ? (() => {
      return;
    })() : (() => {
reconnectTimerRef.current = window.setTimeout(() => {
      reconnectTimerRef.current = null;
      const nowMs = Date.now();
      const nextAttempt = reconnectAttempt + 1;
      ((routeMemoryRef.current.state === 'IDLE') ? (() => {
        routeMemoryRef.current = applyNetworkRouteEvent(
          routeMemoryRef.current,
          { type: 'USER_START', policy: 'auto' },
          { nowMs },
        ).memory;
      })() : undefined);
      const event = !sessionTransportReady
        ? ({ type: 'CONTROL_DROP', reason: 'transport not ready' } as const)
        : ({ type: 'ICE_FAILED', reason: 'stream error' } as const);
      const folded = applyNetworkRouteEvent(routeMemoryRef.current, event, { nowMs });
      routeMemoryRef.current = folded.memory;
      const nextIcePolicy = deriveIceTransportPolicy(routeMemoryRef.current);
      const shouldEscalate = sessionTransportReady
        && Boolean(onEscalateRecoveryRef.current)
        && (reconnectAttempt === 2 || reconnectAttempt === 5);
      const escalated = shouldEscalate ? onEscalateRecoveryRef.current?.(reconnectAttempt) === true : false;
      setReconnectAttempt(nextAttempt);
      const recordEscalated = () => {
        const isLockedError = state.phase === 'targetLocked' && state.streamStatus === 'error';
        isLockedError && (resumedFailureRef.current = { state, attempt: reconnectAttempt });
      };
      return escalated
        ? recordEscalated()
        : handleRetryFailedStream(
            decision.fallbackToSmooth || decision.phase === 'exhausted',
            nextIcePolicy,
            reconnectAttempt,
          );
    }, delayMs);
return () => clearReconnectTimer();
})();
})();
}, [activeSessionId, autoReconnectSuppressed, clearReconnectTimer, handleRetryFailedStream, reconnectAttempt, sessionTransportReady, state]);
  useEffect(() => {
    const becameReady = sessionTransportReady && !prevTransportReadyRef.current;
    prevTransportReadyRef.current = sessionTransportReady;
    ((becameReady) ? (() => { resumeFailedTarget('transport-ready'); })() : undefined);
  }, [resumeFailedTarget, sessionTransportReady]);

  // Feed ICE_CONNECTED into routeMemoryRef when streaming starts or active path changes,
  // and run a 30s Relay recovery check while on FALLBACK_RELAY so streams can return to LAN/direct.
  useEffect(() => {
return (state.phase !== 'targetLocked' || state.streamStatus !== 'streaming' || !activeSessionId?.trim()) ? (() => {
      return undefined;
    })() : (() => {
const nowMs = Date.now();
((routeMemoryRef.current.state === 'IDLE') ? (() => {
      routeMemoryRef.current = applyNetworkRouteEvent(
        routeMemoryRef.current,
        { type: 'USER_START', policy: 'auto' },
        { nowMs },
      ).memory;
    })() : undefined);
const pathKind = classifyPathKindFromLabel(activeRoutePathLabel);
const shouldFeedConnected =
      routeMemoryRef.current.activePath?.kind !== pathKind
      || (routeMemoryRef.current.state !== 'CONNECTED_DIRECT' && routeMemoryRef.current.state !== 'FALLBACK_RELAY');
((shouldFeedConnected) ? (() => {
      routeMemoryRef.current = applyNetworkRouteEvent(
        routeMemoryRef.current,
        {
          type: 'ICE_CONNECTED',
          path: {
            kind: pathKind,
            label: activeRoutePathLabel || (pathKind === 'relay' ? 'Relay' : 'Direct'),
          },
        },
        { nowMs },
      ).memory;
    })() : undefined);
return (routeMemoryRef.current.state !== 'FALLBACK_RELAY') ? (() => {
      return undefined;
    })() : (() => {
const probeTimer = window.setInterval(() => {
return (routeMemoryRef.current.state !== 'FALLBACK_RELAY'
        || state.streamHandoff !== null
        || autoReconnectSuppressed) ? (() => {
        return;
      })() : (() => {
const res = applyNetworkRouteEvent(
        routeMemoryRef.current,
        { type: 'TELEMETRY_SAMPLE', rttMs: null, lossPct: 0, bandwidthBps: 0, routeDegraded: false, mediaStalled: false },
        { nowMs: Date.now() },
      );
routeMemoryRef.current = res.memory;
((res.plan?.restartStream) ? (() => {
        handleRetryFailedStream(false, deriveIceTransportPolicy(routeMemoryRef.current));
      })() : undefined);
})();
}, NETWORK_ROUTE_CONSTANTS.RELAY_RECOVERY_INTERVAL_MS);
return () => window.clearInterval(probeTimer);
})();
})();
}, [activeRoutePathLabel, activeSessionId, autoReconnectSuppressed, handleRetryFailedStream, state]);

  useEffect(() => {
    const handleNetworkChange = () => {
const folded = applyNetworkRouteEvent(
        routeMemoryRef.current,
        { type: 'NETWORK_CHANGED', reason: 'network-change' },
        { nowMs: Date.now() },
      );
((folded.plan) ? (() => {
        routeMemoryRef.current = folded.memory;
      })() : undefined);
return (folded.plan?.restartStream
        && state.phase === 'targetLocked'
        && state.streamStatus === 'streaming'
        && !autoReconnectSuppressed) ? (() => {
        handleRetryFailedStream(false, deriveIceTransportPolicy(routeMemoryRef.current));
        return;
      })() : (() => {
resumeFailedTarget('online');
scheduleActiveStreamLivenessCheck(resolveRemoteWindowLivenessProbeDelayMs('network-change'));
})();
};
    window.addEventListener('online', handleNetworkChange);
    const unsubscribeNativeNetwork = subscribeNativeNetworkChange(handleNetworkChange);
    return () => {
      window.removeEventListener('online', handleNetworkChange);
      unsubscribeNativeNetwork();
      clearLivenessProbeTimer();
    };
  }, [autoReconnectSuppressed, clearLivenessProbeTimer, handleRetryFailedStream, resumeFailedTarget, scheduleActiveStreamLivenessCheck, state]);

  // Reveal the manual action once automatic attempts are exhausted.
  const silentRetryActive = isErrorOrWaiting && !retryExhausted;

  const browserOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const reconnectStatusText = isErrorOrWaiting
    ? retryExhausted
      ? '自动重连已停止，可手动重试'
      : waitingForNetworkOnline
        ? browserOffline
          ? '网络已断开，等待网络恢复后自动重连...'
          : '正在恢复主机连接...'
        : `正在自动重连 (${reconnectAttempt + 1})...`
    : null;

  return {
    handleRetryFailedStream,
    reconnectStatusText,
    silentRetryActive,
  };
}
