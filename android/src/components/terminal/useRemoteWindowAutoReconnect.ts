import { useCallback, useEffect, useRef, useState } from 'react';
import {
  applyNetworkRouteEvent,
  createInitialNetworkRouteMemory,
  deriveIceTransportPolicy,
  type NetworkRouteMemory,
} from '@zterm/shared';
import type { RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';
import { subscribeNativeForegroundResume } from '../../lib/native-lifecycle-channel';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';
import {
  reduceRemoteWindowRecoveryDecision,
} from './remote-window-recovery-state';

export interface UseRemoteWindowAutoReconnectOptions {
  state: RemoteWindowOverlayState;
  activeSessionId?: string | null;
  appForegroundActive?: boolean;
  sessionTransportReady?: boolean;
  receiverAttached?: boolean;
  videoHasPlayed?: boolean;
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
  receiverAttached = true,
  videoHasPlayed = true,
  onRetryTarget,
}: UseRemoteWindowAutoReconnectOptions) {
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const [waitingForNetworkOnline, setWaitingForNetworkOnline] = useState(false);
  const reconnectTimerRef = useRef<number | null>(null);
  const routeMemoryRef = useRef<NetworkRouteMemory>(createInitialNetworkRouteMemory('auto'));
  const prevTransportReadyRef = useRef(sessionTransportReady);
  const prevAppForegroundActiveRef = useRef(appForegroundActive);
  const resumedFailureRef = useRef<{ state: RemoteWindowOverlayState; attempt?: number } | null>(null);
  const onRetryTargetRef = useRef(onRetryTarget);
  onRetryTargetRef.current = onRetryTarget;

  const clearReconnectTimer = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const handleRetryFailedStream = useCallback((
    fallbackToSmooth = false,
    iceTransportPolicy?: 'all' | 'relay',
    scheduledAttempt?: number,
  ) => {
    if (state.phase !== 'targetLocked' || !activeSessionId?.trim()) {
      return;
    }
    // A suspended backoff may fire before ArkWeb delivers its resume event.
    // Claim this turn synchronously, before the starter changes its FSM.
    if (state.streamStatus === 'error') {
      resumedFailureRef.current = { state, attempt: scheduledAttempt };
    }
    clearReconnectTimer();
    setWaitingForNetworkOnline(false);
    onRetryTargetRef.current(state.target, state.targets, {
      ephemeralSmoothFallback: fallbackToSmooth,
      ...(iceTransportPolicy ? { iceTransportPolicy } : {}),
    });
  }, [activeSessionId, clearReconnectTimer, state]);

  const autoReconnectSuppressed = state.phase === 'targetLocked'
    && state.streamStatus === 'error'
    && Boolean(
      state.streamErrorMessage?.includes('已被其他设备')
      || state.streamErrorMessage?.includes('正在被其他设备')
      || state.streamErrorMessage?.includes('remote_window_stream_occupied')
      || state.streamErrorMessage?.includes('remote_window_takeover')
      || state.streamErrorMessage?.includes('编码资源已满')
      || state.streamErrorMessage?.includes('remote_window_encoder_budget_exceeded'),
    );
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
    if (
      resumedFailureRef.current?.state === state
      || autoReconnectSuppressed
      || state.phase !== 'targetLocked'
      || state.streamStatus !== 'error'
      || state.streamHandoff !== null
      || !activeSessionId?.trim()
      || !sessionTransportReady
      || (type === 'foreground-resume' && receiverAttached && videoHasPlayed)
    ) return;
    const decision = reduceRemoteWindowRecoveryDecision({
      type,
      locked: true,
      streamStatus: state.streamStatus,
      hasSession: Boolean(activeSessionId?.trim()),
      transportReady: sessionTransportReady,
    });
    if (!decision.retryNow) return;
    clearReconnectTimer();
    if (decision.resetAttempt) {
      setReconnectAttempt(0);
      routeMemoryRef.current = createInitialNetworkRouteMemory('auto', Date.now());
    }
    handleRetryFailedStream(decision.fallbackToSmooth);
  }, [activeSessionId, autoReconnectSuppressed, clearReconnectTimer, handleRetryFailedStream, receiverAttached, sessionTransportReady, state, videoHasPlayed]);

  useEffect(() => {
    const returning = appForegroundActive && !prevAppForegroundActiveRef.current;
    prevAppForegroundActiveRef.current = appForegroundActive;
    if (!isErrorOrWaiting || !appForegroundActive || (resumedFailureRef.current?.attempt ?? 0) < reconnectAttempt) {
      resumedFailureRef.current = null;
    }
    if (!isErrorOrWaiting) return;
    if (returning) resumeFailedTarget();
    // ArkWeb can resume without ever reporting a DOM visibility transition.
    return subscribeNativeForegroundResume(resumeFailedTarget);
  }, [appForegroundActive, isErrorOrWaiting, reconnectAttempt, resumeFailedTarget]);

  useEffect(() => {
    clearReconnectTimer();
    if (resumedFailureRef.current?.state === state || autoReconnectSuppressed || (state.phase === 'targetLocked' && state.streamHandoff !== null)) {
      setWaitingForNetworkOnline(false);
      return undefined;
    }
    const decision = reduceRemoteWindowRecoveryDecision({
      type: 'sync',
      locked: state.phase === 'targetLocked',
      streamStatus: state.phase === 'targetLocked' ? state.streamStatus : null,
      hasSession: Boolean(activeSessionId?.trim()),
      transportReady: sessionTransportReady,
      online: typeof navigator === 'undefined' || navigator.onLine !== false,
      attempt: reconnectAttempt,
    });
    if (decision.resetAttempt) {
      setReconnectAttempt(0);
      routeMemoryRef.current = createInitialNetworkRouteMemory('auto', Date.now());
    }
    setWaitingForNetworkOnline(decision.phase === 'awaiting-online');
    const delayMs = decision.delayMs;
    if (delayMs === null) {
      return;
    }
    reconnectTimerRef.current = window.setTimeout(() => {
      reconnectTimerRef.current = null;
      const nowMs = Date.now();
      const nextAttempt = reconnectAttempt + 1;
      if (routeMemoryRef.current.state === 'IDLE') {
        routeMemoryRef.current = applyNetworkRouteEvent(
          routeMemoryRef.current,
          { type: 'USER_START', policy: 'auto' },
          { nowMs },
        ).memory;
      }
      const event = !sessionTransportReady
        ? ({ type: 'CONTROL_DROP', reason: 'transport not ready' } as const)
        : ({ type: 'ICE_FAILED', reason: 'stream error' } as const);
      const folded = applyNetworkRouteEvent(routeMemoryRef.current, event, { nowMs });
      routeMemoryRef.current = folded.memory;
      const nextIcePolicy = deriveIceTransportPolicy(routeMemoryRef.current);
      setReconnectAttempt(nextAttempt);
      handleRetryFailedStream(
        decision.fallbackToSmooth || decision.phase === 'exhausted',
        nextIcePolicy,
        reconnectAttempt,
      );
    }, delayMs);
    return () => clearReconnectTimer();
  }, [activeSessionId, autoReconnectSuppressed, clearReconnectTimer, handleRetryFailedStream, reconnectAttempt, sessionTransportReady, state]);
  useEffect(() => {
    const becameReady = sessionTransportReady && !prevTransportReadyRef.current;
    prevTransportReadyRef.current = sessionTransportReady;
    if (becameReady) resumeFailedTarget('transport-ready');
  }, [resumeFailedTarget, sessionTransportReady]);

  useEffect(() => {
    const onOnline = () => resumeFailedTarget('online');
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [resumeFailedTarget]);

  // Reveal the manual action once automatic attempts are exhausted.
  const silentRetryActive = isErrorOrWaiting && !retryExhausted;

  const reconnectStatusText = isErrorOrWaiting
    ? retryExhausted
      ? '自动重连已停止，可手动重试'
      : waitingForNetworkOnline
      ? '网络已断开，等待网络恢复后自动重连...'
      : `正在自动重连 (${reconnectAttempt + 1})...`
    : null;

  return {
    handleRetryFailedStream,
    reconnectStatusText,
    silentRetryActive,
  };
}
