import { useCallback, useEffect, useRef, useState } from 'react';
import {
  applyNetworkRouteEvent,
  createInitialNetworkRouteMemory,
  deriveIceTransportPolicy,
  NETWORK_ROUTE_CONSTANTS,
  type NetworkRouteMemory,
} from '@zterm/shared';
import type { RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';
import {
  reduceRemoteWindowRecoveryDecision,
} from './remote-window-recovery-state';

export interface UseRemoteWindowAutoReconnectOptions {
  state: RemoteWindowOverlayState;
  activeSessionId?: string | null;
  sessionTransportReady?: boolean;
  appForegroundActive?: boolean;
  videoHasPlayed?: boolean;
  suppressForegroundRestartUntilRef?: { current: number };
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
  appForegroundActive,
  videoHasPlayed = false,
  suppressForegroundRestartUntilRef,
  onRetryTarget,
}: UseRemoteWindowAutoReconnectOptions) {
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const [waitingForNetworkOnline, setWaitingForNetworkOnline] = useState(false);
  const [recoveringForeground, setRecoveringForeground] = useState(false);
  const [recoveryOverlayVisible, setRecoveryOverlayVisible] = useState(false);
  const reconnectTimerRef = useRef<number | null>(null);
  const routeMemoryRef = useRef<NetworkRouteMemory>(createInitialNetworkRouteMemory('auto'));
  const prevTransportReadyRef = useRef(sessionTransportReady);
  const prevForegroundActiveRef = useRef(appForegroundActive !== false);
  const backgroundedAtRef = useRef<number | null>(null);
  const pendingForegroundRestartRef = useRef(false);
  const lastForegroundRestartAtRef = useRef(0);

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
    onRetryTarget(state.target, state.targets, {
      ephemeralSmoothFallback: fallbackToSmooth,
      ...(iceTransportPolicy ? { iceTransportPolicy } : {}),
    });
  }, [activeSessionId, clearReconnectTimer, onRetryTarget, state]);

  const triggerSingleForegroundRestart = useCallback(() => {
    const now = Date.now();
    if (now - lastForegroundRestartAtRef.current < 800) {
      return;
    }
    lastForegroundRestartAtRef.current = now;
    pendingForegroundRestartRef.current = false;
    // Keep recoveringForeground visible until the replacement stream decodes its first real frame.
    setRecoveringForeground(true);
    setReconnectAttempt(0);
    handleRetryFailedStream(false);
  }, [handleRetryFailedStream]);

  useEffect(() => {
    if (!recoveringForeground) {
      return;
    }
    if (videoHasPlayed || state.phase !== 'targetLocked' || state.streamStatus === 'error') {
      setRecoveringForeground(false);
    }
  }, [recoveringForeground, state.phase, state.phase === 'targetLocked' ? state.streamStatus : null, videoHasPlayed]);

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
    clearReconnectTimer();
    if (autoReconnectSuppressed || (state.phase === 'targetLocked' && state.streamHandoff !== null)) {
      setWaitingForNetworkOnline(false);
      return undefined;
    }
    const decision = reduceRemoteWindowRecoveryDecision({
      type: 'sync',
      locked: state.phase === 'targetLocked',
      streamStatus: state.phase === 'targetLocked' ? state.streamStatus : null,
      foregroundActive: appForegroundActive !== false,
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
    const delayMs = decision.delayMs ?? (decision.phase === 'exhausted' ? 5_000 : null);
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
  }, [activeSessionId, appForegroundActive, autoReconnectSuppressed, clearReconnectTimer, handleRetryFailedStream, reconnectAttempt, sessionTransportReady, state]);

  useEffect(() => {
    const isForeground = appForegroundActive !== false;
    const wasForeground = prevForegroundActiveRef.current;
    prevForegroundActiveRef.current = isForeground;
    if (!isForeground && wasForeground) {
      backgroundedAtRef.current = Date.now();
      return;
    }
    if (isForeground && !wasForeground) {
      const awayMs = backgroundedAtRef.current !== null ? Date.now() - backgroundedAtRef.current : 0;
      backgroundedAtRef.current = null;
      const pickerSuppressed = Date.now() < (suppressForegroundRestartUntilRef?.current ?? 0);
      // After any real backgrounding (>=200ms) on Android, WebView suspends WebRTC ICE
      // and wipes the hardware video surface while UI state still reports 'streaming'.
      // Always trigger a single clean foreground restart once transport is ready.
      if (pickerSuppressed) {
        return;
      }
      if (awayMs >= 200 && state.phase === 'targetLocked' && !autoReconnectSuppressed && activeSessionId?.trim()) {
        if (sessionTransportReady) {
          triggerSingleForegroundRestart();
        } else {
          // Wait for sessionTransportReady to flip true, then immediately recreate stream.
          pendingForegroundRestartRef.current = true;
          setRecoveringForeground(true);
        }
      }
    }
  }, [activeSessionId, appForegroundActive, autoReconnectSuppressed, sessionTransportReady, state, triggerSingleForegroundRestart]);

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        if (backgroundedAtRef.current === null) {
          backgroundedAtRef.current = Date.now();
        }
        return;
      }
      if (document.visibilityState === 'visible' && backgroundedAtRef.current !== null) {
        const awayMs = Date.now() - backgroundedAtRef.current;
        backgroundedAtRef.current = null;
        const pickerSuppressed = Date.now() < (suppressForegroundRestartUntilRef?.current ?? 0);
        if (pickerSuppressed) {
          return;
        }
        if (awayMs >= 200 && state.phase === 'targetLocked' && !autoReconnectSuppressed && activeSessionId?.trim()) {
          if (sessionTransportReady) {
            triggerSingleForegroundRestart();
          } else {
            pendingForegroundRestartRef.current = true;
            setRecoveringForeground(true);
          }
        }
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [activeSessionId, autoReconnectSuppressed, sessionTransportReady, state, suppressForegroundRestartUntilRef, triggerSingleForegroundRestart]);

  useEffect(() => {
    const becameReady = sessionTransportReady && !prevTransportReadyRef.current;
    prevTransportReadyRef.current = sessionTransportReady;
    if (!becameReady || autoReconnectSuppressed) return;
    const pickerSuppressed = Date.now() < (suppressForegroundRestartUntilRef?.current ?? 0);
    if (pickerSuppressed && state.phase === 'targetLocked' && state.streamStatus === 'streaming') {
      pendingForegroundRestartRef.current = false;
      return;
    }
    if (
      state.phase === 'targetLocked'
      && appForegroundActive !== false
      && activeSessionId?.trim()
      && pendingForegroundRestartRef.current
    ) {
      // Only tear down and recreate WebRTC when returning from a real background pause;
      // keep-alive first: a brief control WebSocket blip must NOT kill a live moving stream.
      pendingForegroundRestartRef.current = false;
      setRecoveringForeground(true);
      setWaitingForNetworkOnline(false);
      setReconnectAttempt(0);
      handleRetryFailedStream(false);
      return;
    }
    const decision = reduceRemoteWindowRecoveryDecision({
      type: 'transport-ready',
      locked: state.phase === 'targetLocked',
      streamStatus: state.phase === 'targetLocked' ? state.streamStatus : null,
      foregroundActive: appForegroundActive !== false,
      hasSession: Boolean(activeSessionId?.trim()),
      transportReady: sessionTransportReady,
    });
    if (!decision.retryNow) return;
    setWaitingForNetworkOnline(false);
    if (decision.resetAttempt) {
      setReconnectAttempt(0);
    }
    handleRetryFailedStream(decision.fallbackToSmooth);
  }, [activeSessionId, appForegroundActive, autoReconnectSuppressed, handleRetryFailedStream, sessionTransportReady, state]);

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
        foregroundActive: appForegroundActive !== false,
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
  }, [activeSessionId, appForegroundActive, autoReconnectSuppressed, handleRetryFailedStream, sessionTransportReady, state]);

  // Keep auto-reconnect silent so no blocking manual reconnect prompt pops up after 10s;
  // user can always exit via the fixed top-right close button.
  const silentRetryActive = isErrorOrWaiting;

  const reconnectStatusText = isErrorOrWaiting
    ? waitingForNetworkOnline
      ? '网络已断开，等待网络恢复后自动重连...'
      : `正在自动重连 (${reconnectAttempt + 1})...`
    : null;

  const rawRecoveringForeground = state.phase === 'targetLocked'
    && (recoveringForeground || !sessionTransportReady);

  useEffect(() => {
    if (!rawRecoveringForeground) {
      setRecoveryOverlayVisible(false);
      return undefined;
    }
    const timer = window.setTimeout(() => {
      setRecoveryOverlayVisible(true);
    }, NETWORK_ROUTE_CONSTANTS.RECOVERY_OVERLAY_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [rawRecoveringForeground]);

  return {
    handleRetryFailedStream,
    reconnectStatusText,
    silentRetryActive,
    recoveringForeground: recoveryOverlayVisible,
  };
}
