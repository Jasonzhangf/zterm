import { useCallback, useEffect, useRef, useState } from 'react';
import {
  applyNetworkRouteEvent,
  createInitialNetworkRouteMemory,
  deriveIceTransportPolicy,
  type NetworkRouteMemory,
} from '@zterm/shared';
import type { RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';
import { subscribeNativeForegroundResume } from '../../lib/native-lifecycle-channel';
import {
  reduceRemoteWindowRecoveryDecision,
} from './remote-window-recovery-state';

export interface UseRemoteWindowAutoReconnectOptions {
  state: RemoteWindowOverlayState;
  activeSessionId?: string | null;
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
  const nativeResumeAttemptKeyRef = useRef<string | null>(null);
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
  ) => {
    if (state.phase !== 'targetLocked' || !activeSessionId?.trim()) {
      return;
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

  useEffect(() => {
    if (state.phase !== 'targetLocked' || state.streamStatus !== 'error' || state.streamHandoff !== null) {
      nativeResumeAttemptKeyRef.current = null;
      return;
    }
    const episodeKey = `${activeSessionId || ''}:${state.target.streamTargetId}:${state.streamId || ''}`;
    return subscribeNativeForegroundResume(() => {
      if (
        nativeResumeAttemptKeyRef.current === episodeKey
        || autoReconnectSuppressed
        || state.streamHandoff !== null
        || !activeSessionId?.trim()
        || !sessionTransportReady
        || (receiverAttached && videoHasPlayed)
      ) return;
      const decision = reduceRemoteWindowRecoveryDecision({
        type: 'foreground-resume',
        locked: true,
        streamStatus: state.streamStatus,
        hasSession: Boolean(activeSessionId?.trim()),
        transportReady: sessionTransportReady,
      });
      if (!decision.retryNow) return;
      nativeResumeAttemptKeyRef.current = episodeKey;
      clearReconnectTimer();
      if (decision.resetAttempt) {
        setReconnectAttempt(0);
        routeMemoryRef.current = createInitialNetworkRouteMemory('auto', Date.now());
      }
      handleRetryFailedStream(decision.fallbackToSmooth);
    });
  }, [activeSessionId, autoReconnectSuppressed, clearReconnectTimer, handleRetryFailedStream, receiverAttached, sessionTransportReady, state, videoHasPlayed]);

  useEffect(() => {
    clearReconnectTimer();
    if (autoReconnectSuppressed || (state.phase === 'targetLocked' && state.streamHandoff !== null)) {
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
      );
    }, delayMs);
    return () => clearReconnectTimer();
  }, [activeSessionId, autoReconnectSuppressed, clearReconnectTimer, handleRetryFailedStream, reconnectAttempt, sessionTransportReady, state]);
  useEffect(() => {
    const becameReady = sessionTransportReady && !prevTransportReadyRef.current;
    prevTransportReadyRef.current = sessionTransportReady;
    if (!becameReady || autoReconnectSuppressed) return;
    const decision = reduceRemoteWindowRecoveryDecision({
      type: 'transport-ready',
      locked: state.phase === 'targetLocked',
      streamStatus: state.phase === 'targetLocked' ? state.streamStatus : null,
      hasSession: Boolean(activeSessionId?.trim()),
      transportReady: sessionTransportReady,
    });
    if (!decision.retryNow) return;
    setWaitingForNetworkOnline(false);
    if (decision.resetAttempt) {
      setReconnectAttempt(0);
    }
    handleRetryFailedStream(decision.fallbackToSmooth);
  }, [activeSessionId, autoReconnectSuppressed, handleRetryFailedStream, sessionTransportReady, state]);

  useEffect(() => {
    const onOnline = () => {
      if (autoReconnectSuppressed) {
        return;
      }
      // Keep-alive first: if the WebRTC stream is already 'streaming', do not tear it down
      // on transient browser `online` events (e.g. Wi-Fi/5G/VPN handoff).
      const decision = reduceRemoteWindowRecoveryDecision({
        type: 'online',
        locked: state.phase === 'targetLocked',
        streamStatus: state.phase === 'targetLocked' ? state.streamStatus : null,
        hasSession: Boolean(activeSessionId?.trim()),
        transportReady: sessionTransportReady,
      });
      if (!decision.retryNow) {
        return;
      }
      setWaitingForNetworkOnline(false);
      if (decision.resetAttempt) {
        setReconnectAttempt(0);
      }
      handleRetryFailedStream(decision.fallbackToSmooth);
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [activeSessionId, autoReconnectSuppressed, handleRetryFailedStream, sessionTransportReady, state]);

  // Keep auto-reconnect silent so no blocking manual reconnect prompt pops up after 10s;
  // user can always exit via the fixed top-right close button.
  const silentRetryActive = isErrorOrWaiting;

  const reconnectStatusText = isErrorOrWaiting
    ? waitingForNetworkOnline
      ? '网络已断开，等待网络恢复后自动重连...'
      : `正在自动重连 (${reconnectAttempt + 1})...`
    : null;

  return {
    handleRetryFailedStream,
    reconnectStatusText,
    silentRetryActive,
  };
}
