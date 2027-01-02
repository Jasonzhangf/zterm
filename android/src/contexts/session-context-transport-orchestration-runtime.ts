import { sendTerminalMuxClientFrame, sessionStatusSignalChannel } from '@zterm/shared';
import type { Host, ServerMessage, Session, SessionBufferState, SessionScheduleState, TerminalWidthMode } from '../lib/types';
import type { SessionTransportHost, SessionTransportResource } from '../lib/session-transport-runtime';
import type { BridgeTransportSocket } from '../lib/traversal/types';
import type { SessionHeartbeatStore } from '../lib/session-heartbeat-store';
import type { SessionReconnectStore } from '../lib/session-reconnect-store';
import type { ClientDaemonConnection } from '../lib/client-daemon-connection';
import { createClientDaemonConnection } from '../lib/client-daemon-connection';
import { getResolvedSessionName } from '../lib/connection-target';
import type {
  QueueSessionTransportOpenIntentOptions,
} from './session-context-core';
import type {
  PendingSessionTransportOpenIntent,
} from './session-transport-open-helpers';
import {
  buildTargetTransportHeartbeatKey,
} from './session-context-socket-runtime';
import {
  cleanupControlSocketOrchestrationRuntime,
  bindSessionTransportSocketLifecycleOrchestrationRuntime,
  primeSessionTransportSocketRuntime,
  sendTerminalResizeRuntime,
} from './session-context-transport-lifecycle-runtime';
import {
  bindTargetMuxTransportSocketLifecycleRuntime,
  handleTargetMuxServerFrameRuntime,
  type InvalidSessionMuxOpenIntent,
} from './session-context-transport-runtime';
import {
  buildTerminalMuxPing,
  type TerminalMuxCapabilities,
  type TerminalMuxTargetServerMessage,
} from '@zterm/shared/protocol';
import type {
  SessionTargetNetworkProbeFailure,
  SessionTargetNetworkProbeRuntime,
  SessionTargetNetworkProbeResult,
  SessionTargetNetworkSignal,
} from './session-context-target-network-probe-runtime';
import {
  applyTransportOpenConnectedEffectsRuntime,
  applyTransportOpenLiveFailureEffectsRuntime,
  buildConnectTransportOpenIntentOptionsRuntime,
  buildReconnectTransportOpenIntentOptionsRuntime,
  cleanupSocketRuntime,
  clearReconnectForSessionRuntime,
  clearSupersededSocketsRuntime,
  handleReconnectBeforeConnectSendRuntime,
  handleReconnectHandshakeFailureRuntime,
  openSessionMuxChannelByIntentRuntime,
  queueSessionTransportOpenIntentRuntime,
  queueTransportOpenIntentRuntime,
} from './session-context-transport-open-runtime';
import {
  computeReconnectDelay,
} from './session-context-core';
import {
  hasSessionLocalWindow,
} from './session-buffer-planner-helpers';
import {
  shouldAutoReconnectSession,
} from '../lib/session-reconnect-helpers';
import {
  scheduleReconnectRuntime,
  startReconnectAttemptRuntime,
} from './session-context-session-runtime';
import {
  deletePendingSessionTransportOpenIntent,
  getPendingSessionTransportOpenIntent,
} from './session-context-open-intent-store';
import {
  manageTmuxSessionsOnOpenTransportRuntime,
  type SessionTmuxTargetRequestStore,
} from './session-context-tmux-management-runtime';
import {
  executeHandleTargetMuxTransportFailure,
  executeResolveMuxChannelClosedWithControlStatus,
  executeRetireRejectedExactChannel,
  executeRouteTargetSocketFailure,
  type HandleTargetMuxTransportFailureOptions,
  type NetworkProbeTargetRuntimeView,
  type ResolveMuxChannelClosedOptions,
  type RetireRejectedExactChannelOptions,
  type RouteTargetSocketFailureOptions,
} from './session-transport-failure-chips';
import {
  markForegroundResumeStart,
  markForegroundResumeWsSettled,
  markForegroundResumeWsState,
} from '../lib/foreground-resume-telemetry';
import { recordClientFailureTelemetry } from '../lib/client-failure-telemetry';
import {
  SESSION_LIVE_BUFFER_ADMISSION_CHIPS,
  SESSION_LIVE_BUFFER_ADMISSION_TABLE,
  TARGET_NETWORK_PROBE_ADMISSION_CHIPS,
  TARGET_NETWORK_PROBE_ADMISSION_TABLE,
  TARGET_NETWORK_PROBE_FAILURE_ROUTE_CHIPS,
  TARGET_NETWORK_PROBE_FAILURE_ROUTE_TABLE,
  TARGET_NETWORK_SIGNAL_SWEEP_CHIPS,
  TARGET_NETWORK_SIGNAL_SWEEP_TABLE,
} from './session-transport-orchestration-chips';

interface MutableRefObject<T> {
  current: T;
}

export function reportTargetNetworkProbeErrorRuntime(options: {
  failure: SessionTargetNetworkProbeFailure;
  daemonConnection: Pick<ClientDaemonConnection, 'reportTargetNetworkProbeError'>;
  runtimeDebug: (event: string, payload?: Record<string, unknown>) => void;
}) {
if ((!options.daemonConnection.reportTargetNetworkProbeError)) throw new Error('client.daemon_connection native snapshot error owner is unavailable');
options.daemonConnection.reportTargetNetworkProbeError(options.failure);
options.runtimeDebug('session.mux.target-network-probe.error-chain', {
    errorType: options.failure.type,
    message: options.failure.type === 'TargetNetworkProbeError04NativeSnapshot'
      ? options.failure.message
      : undefined,
  });
return undefined;
}

export function resolveMuxChannelClosedWithControlStatusRuntime(
  options: ResolveMuxChannelClosedOptions,
) {
  return executeResolveMuxChannelClosedWithControlStatus(options);
}

export function retireRejectedExactChannelRuntime(options: RetireRejectedExactChannelOptions) {
  executeRetireRejectedExactChannel(options);
}

export function handleTargetMuxTransportFailureRuntime(
  options: HandleTargetMuxTransportFailureOptions,
) {
  executeHandleTargetMuxTransportFailure(options);
}

export function routeTargetSocketFailureRuntime(options: RouteTargetSocketFailureOptions) {
  return executeRouteTargetSocketFailure(options);
}

type NetworkProbeTargetRuntime = NetworkProbeTargetRuntimeView;

export interface TargetNetworkProbeOutcome {
  targetKey: string;
  result: SessionTargetNetworkProbeResult;
}

export const TARGET_NETWORK_PROBE_FAILURE_MESSAGE_TABLE: {
  readonly [K in SessionTargetNetworkProbeFailure['type']]: (
    failure: Extract<SessionTargetNetworkProbeFailure, { type: K }>,
  ) => string;
} = {
  TargetNetworkProbeError01GenerationTimeout: () => 'network generation target probe timeout',
  TargetNetworkProbeError02SendFailure: () => 'network generation target probe send failed',
  TargetNetworkProbeError03TerminalSocketState: (f) =>
    `network generation target transport terminal state ${f.readyState}`,
  TargetNetworkProbeError04NativeSnapshot: (f) =>
    `native network identity snapshot failed: ${f.message}`,
};

function projectTargetNetworkProbeFailureMessage(failure: SessionTargetNetworkProbeFailure): string {
  const projector = TARGET_NETWORK_PROBE_FAILURE_MESSAGE_TABLE[failure.type] as (
    f: SessionTargetNetworkProbeFailure,
  ) => string;
  return projector(failure);
}

const STALE_FOREGROUND_CONNECTING_MS = 4_500;
const connectingSinceBySocket = new WeakMap<BridgeTransportSocket, number>();
const connectingWatchdogBySocket = new WeakMap<BridgeTransportSocket, ReturnType<typeof setTimeout>>();

function clearConnectingWatchdog(socket: BridgeTransportSocket) {
  const existing = connectingWatchdogBySocket.get(socket);
  if (existing !== undefined) {
    clearTimeout(existing);
    connectingWatchdogBySocket.delete(socket);
  }
}

export function notifyTargetNetworkSignalRuntime(options: {
  signal: SessionTargetNetworkSignal;
  targetRuntimes: NetworkProbeTargetRuntime[];
  targetNetworkProbeRuntime: SessionTargetNetworkProbeRuntime;
  sendTargetProbe: (
    targetKey: string,
    socket: BridgeTransportSocket,
    sentAt: number,
  ) => void;
  submitTargetSocketFailure: (
    targetKey: string,
    socket: BridgeTransportSocket,
    message: string,
    retryable?: boolean,
    reconnectOptions?: { immediate?: boolean; resetAttempt?: boolean },
  ) => void;
  submitTargetNetworkProbeError: (failure: SessionTargetNetworkProbeFailure) => void;
  wakeScheduledReconnects?: () => void;
  runtimeDebug: (event: string, payload?: Record<string, unknown>) => void;
}) {
const outcomes: TargetNetworkProbeOutcome[] = [];
const isForegroundSignal = options.signal.source === 'foreground-resume';
const shouldWakeReconnects = 'connected' in options.signal && options.signal.connected === true;
const sweepPlan = TARGET_NETWORK_SIGNAL_SWEEP_CHIPS.run(TARGET_NETWORK_SIGNAL_SWEEP_TABLE, {
    source: isForegroundSignal ? 'foreground-resume' : options.signal.source,
    connected: shouldWakeReconnects,
    fingerprintChanged: 'fingerprintChanged' in options.signal ? options.signal.fingerprintChanged : undefined,
    networkGeneration: 'networkGeneration' in options.signal ? options.signal.networkGeneration : undefined,
  });
const { foreground } = sweepPlan;
if ((foreground)) markForegroundResumeStart(options.signal.source);
if ((sweepPlan.shouldWakeReconnects)) options.wakeScheduledReconnects?.();
if ((sweepPlan.mode === 'generation-changed-fail-sweep')) {
const message = sweepPlan.generationFailureMessage;
__policyT1: for (const targetRuntime of options.targetRuntimes) {
  const socket = targetRuntime.terminalTransport;
  if ((!socket || socket.transportOwnership === 'service')) continue __policyT1;
  options.submitTargetSocketFailure(targetRuntime.key, socket!, message, true, {
    immediate: true,
    resetAttempt: true,
  });
  outcomes.push({ targetKey: targetRuntime.key, result: 'generation-changed' });
  options.runtimeDebug('session.mux.target-network-generation-changed', {
    targetKey: targetRuntime.key,
    source: options.signal.source,
    networkGeneration: 'networkGeneration' in options.signal ? options.signal.networkGeneration : undefined,
  });
}
return outcomes;
}
__policyT2: for (const targetRuntime of options.targetRuntimes) {
    const socket = targetRuntime.terminalTransport;
    let isStaleConnecting = false;
        if ((socket && socket.readyState === WebSocket.CONNECTING)) {
      const nowMs = Date.now();
      const firstSeen = connectingSinceBySocket.get(socket);
            if ((firstSeen === undefined)) {
              connectingSinceBySocket.set(socket, nowMs);
              if (foreground) {
                const liveSocket = socket;
                clearConnectingWatchdog(liveSocket);
                const watchdog = setTimeout(() => {
                  connectingWatchdogBySocket.delete(liveSocket);
                  if (liveSocket.readyState !== WebSocket.CONNECTING) {
                    connectingSinceBySocket.delete(liveSocket);
                    return;
                  }
                  connectingSinceBySocket.delete(liveSocket);
                  markForegroundResumeWsSettled({ ok: false, wsReadyState: liveSocket.readyState, reason: 'stale-connecting-watchdog' });
                  recordClientFailureTelemetry({
                    trigger: 'foreground-resume-timeout',
                    reason: 'stale connecting transport on foreground resume',
                    traversalDiagnostics: liveSocket.getDiagnostics?.(),
                    extra: { targetKey: targetRuntime.key, viaWatchdog: true },
                  });
                  options.submitTargetSocketFailure(
                    targetRuntime.key,
                    liveSocket,
                    'stale connecting transport on foreground resume',
                    true,
                    { immediate: true, resetAttempt: true },
                  );
                  options.runtimeDebug('session.mux.target-stale-connecting-retired', {
                    targetKey: targetRuntime.key,
                    source: options.signal.source,
                    viaWatchdog: true,
                  });
                }, STALE_FOREGROUND_CONNECTING_MS);
                connectingWatchdogBySocket.set(liveSocket, watchdog);
              }
            }
      else if ((nowMs - firstSeen >= STALE_FOREGROUND_CONNECTING_MS)) {
        clearConnectingWatchdog(socket);
        isStaleConnecting = true;
      }
    }
    else if ((socket)) {
      clearConnectingWatchdog(socket);
      connectingSinceBySocket.delete(socket);
    }
    const admission = TARGET_NETWORK_PROBE_ADMISSION_CHIPS.run(TARGET_NETWORK_PROBE_ADMISSION_TABLE, {
      hasSocket: Boolean(socket),
      isServiceOwned: socket?.transportOwnership === 'service',
      foreground,
      isStaleConnecting,
      readyState: socket?.readyState ?? -1,
      connectingStateValue: WebSocket.CONNECTING,
      openStateValue: WebSocket.OPEN,
    });
    if ((!socket
      || admission === 'skip-missing-or-service-socket'
      || admission === 'skip-foreground-connecting')) {
            if ((foreground && socket && admission === 'skip-foreground-connecting')) markForegroundResumeWsState(socket.readyState, { reconnecting: true, reason: 'connecting' });
      continue __policyT2;
    }
    if ((admission === 'retire-stale-foreground-connecting')) {
      const liveSocket = socket!;
      clearConnectingWatchdog(liveSocket);
      connectingSinceBySocket.delete(liveSocket);
      markForegroundResumeWsSettled({ ok: false, wsReadyState: liveSocket.readyState, reason: 'stale-connecting' });
      recordClientFailureTelemetry({
        trigger: 'foreground-resume-timeout',
        reason: 'stale connecting transport on foreground resume',
        traversalDiagnostics: liveSocket.getDiagnostics?.(),
        extra: { targetKey: targetRuntime.key, viaWatchdog: false },
      });
      options.submitTargetSocketFailure(
        targetRuntime.key,
        liveSocket,
        'stale connecting transport on foreground resume',
        true,
        { immediate: true, resetAttempt: true },
      );
      outcomes.push({ targetKey: targetRuntime.key, result: 'terminal-socket' });
      options.runtimeDebug('session.mux.target-stale-connecting-retired', {
        targetKey: targetRuntime.key,
        source: options.signal.source,
      });
      continue __policyT2;
    }
        if ((admission === 'probe-foreground-open')) {
      const liveProbeSocket = socket!;
      liveProbeSocket.probeStandbyPaths?.();
      markForegroundResumeWsState(liveProbeSocket.readyState, { reason: 'probing-open-ws' });
    }
    const result = options.targetNetworkProbeRuntime.probe({
      foreground,
      targetKey: targetRuntime.key,
      socket: socket!,
      sendProbe: (probeSocket, sentAt) => {
        options.sendTargetProbe(targetRuntime.key, probeSocket, sentAt);
      },
      onFailure: (failure) => {
if ((foreground && failure.type !== 'TargetNetworkProbeError04NativeSnapshot')) markForegroundResumeWsSettled({
    ok: false,
    wsReadyState: failure.socket.readyState,
    reason: failure.type,
  });
const failureRoute = TARGET_NETWORK_PROBE_FAILURE_ROUTE_CHIPS.run(TARGET_NETWORK_PROBE_FAILURE_ROUTE_TABLE, {
          foreground,
          failureType: failure.type,
        });
if ((failure.type === 'TargetNetworkProbeError04NativeSnapshot')) {
if ((failureRoute === 'submit-native-snapshot-probe-error')) options.submitTargetNetworkProbeError(failure);
return;
}
if ((failureRoute === 'log-inconclusive-background-timeout')) {
options.runtimeDebug('session.mux.target-network-probe.inconclusive', {
  targetKey: failure.targetKey,
  source: options.signal.source,
  readyState: failure.socket.readyState,
});
return;
}
options.submitTargetSocketFailure(
          failure.targetKey,
          failure.socket,
          projectTargetNetworkProbeFailureMessage(failure),
          true,
          foreground ? { immediate: true, resetAttempt: true } : undefined,
        );
return undefined;
},
    });
    const outcome: TargetNetworkProbeOutcome = {
      targetKey: targetRuntime.key,
      result,
    };
    outcomes.push(outcome);
    const signalMetadata = {
      source: options.signal.source,
      ...('connected' in options.signal ? {
        connected: options.signal.connected,
        connectionType: options.signal.connectionType,
      } : {}),
    };
    options.runtimeDebug('session.target-network-probe.signal', {
      ...outcome,
      ...signalMetadata,
    });
  }
return outcomes;
}

export function createSessionTransportOrchestrationRuntime(options: {
  stateRef: MutableRefObject<{ sessions: Session[]; activeSessionId: string | null; liveSessionIds?: string[] }>;
  readSessionBufferSnapshot: (sessionId: string) => SessionBufferState;
  runtimeDebug: (event: string, payload?: Record<string, unknown>) => void;
  sessionHandshakeTimeoutMs: number;
  sessionTerminalReadyTimeoutMs?: number;
  clientDeviceId?: string;
  onSessionTransportTeardown?: (sessionId: string, reason?: string) => void;
  refs: {
    pendingSessionTransportOpenIntentsRef: MutableRefObject<Map<string, PendingSessionTransportOpenIntent>>;
    reconnectStore: SessionReconnectStore;
    heartbeatStore: SessionHeartbeatStore;
    targetNetworkProbeRuntime: SessionTargetNetworkProbeRuntime;
    tmuxTargetRequestsRef: MutableRefObject<SessionTmuxTargetRequestStore>;
    sessionDebugMetricsStoreRef: MutableRefObject<{
      recordRxBytes: (sessionId: string, data: string | ArrayBuffer) => void;
    }>;
    handleSocketServerMessageRef: MutableRefObject<((params: {
      sessionId: string;
      host: Host;
      ws: BridgeTransportSocket;
      debugScope: 'connect' | 'reconnect';
      rawFrameBytes?: number;
      onConnected: () => void;
      onFailure: (message: string, retryable: boolean) => void;
      onClosed: (reason?: string, code?: string) => void;
    }, msg: ServerMessage) => void) | null>;
    handleSocketConnectedBaselineRef: MutableRefObject<((options: {
      sessionId: string;
      sessionName: string;
      ws: BridgeTransportSocket;
    }) => void) | null>;
    finalizeSocketFailureBaselineRef: MutableRefObject<((options: {
      sessionId: string;
      message: string;
      markCompleted: () => boolean;
    }) => { shouldContinue: boolean; manualClosed: boolean }) | null>;
  };
  readTargetTransportRuntimes: () => NetworkProbeTargetRuntime[];
  readTargetTransportRuntime: (targetKey: string) => NetworkProbeTargetRuntime | null;
  readTargetTerminalSocket: (targetKey: string) => BridgeTransportSocket | null;
  readSessionTargetControlSocket: (sessionId: string) => BridgeTransportSocket | null;
  readSessionTargetTerminalSocket: (sessionId: string) => BridgeTransportSocket | null;
  readSessionTargetTerminalMuxReady: (sessionId: string) => boolean;
  readSessionTargetRuntime: (sessionId: string) => { key?: string; sessionIds: string[] } | null;
  readSessionTargetKey: (sessionId: string) => string | null;
  readSessionTerminalChannel: (sessionId: string) => {
    channelId: string;
    sessionId: string;
    sessionName: string;
    targetKey: string;
    state: 'opening' | 'open' | 'closing' | 'closed';
    bodySubscribed: boolean;
    openedAt: number;
    closedAt: number | null;
  } | null;
  readSessionIdForTerminalChannel: (anchorSessionId: string, channelId: string) => string | null;
  readTargetSessionIdForTerminalChannel: (targetKey: string, channelId: string) => string | null;
  readOpeningSessionTerminalChannelsForTarget: (anchorSessionId: string) => Array<{
    channelId: string;
    sessionId: string;
    sessionName: string;
    targetKey: string;
    state: 'opening' | 'open' | 'closing' | 'closed';
    bodySubscribed: boolean;
    openedAt: number;
    closedAt: number | null;
  }>;
  readOpeningTerminalChannelsForTarget: (targetKey: string, prioritySessionId?: string | null) => Array<{
    channelId: string;
    sessionId: string;
    sessionName: string;
    targetKey: string;
    state: 'opening' | 'open' | 'closing' | 'closed';
    bodySubscribed: boolean;
    openedAt: number;
    closedAt: number | null;
  }>;
  readSessionTransportSocket: (sessionId: string) => BridgeTransportSocket | null;
  readSessionTransportResource: (sessionId: string) => SessionTransportResource;
  readSessionTransportToken: (sessionId: string) => string | null;
  readSessionTransportHost: (sessionId: string) => SessionTransportHost | null;
  writeSessionTransportToken: (sessionId: string, token: string | null) => string | null;
  writeSessionTransportHost: (sessionId: string, host: SessionTransportHost) => unknown;
  writeSessionTargetControlSocket: (sessionId: string, socket: BridgeTransportSocket | null) => unknown;
  writeSessionTargetTerminalSocket: (sessionId: string, socket: BridgeTransportSocket | null) => unknown;
  writeSessionTargetTerminalMuxReady: (sessionId: string, ready: boolean) => unknown;
  writeTargetTerminalSocket: (targetKey: string, socket: BridgeTransportSocket | null) => unknown;
  writeTargetTerminalMuxReady: (targetKey: string, ready: boolean) => unknown;
  writeSessionTransportSocket: (sessionId: string, socket: BridgeTransportSocket | null) => unknown;
  probeReconnectHost?: (bridgeHost: string, bridgePort: number) => Promise<boolean>;
  refreshHostForReconnect?: (host: SessionTransportHost) => SessionTransportHost;
  ensureSessionTerminalChannel: (sessionId: string, options?: { channelId?: string; now?: number; bodySubscribed?: boolean }) => {
    channelId: string;
    sessionId: string;
    sessionName: string;
    targetKey: string;
    state: 'opening' | 'open' | 'closing' | 'closed';
    bodySubscribed: boolean;
    openedAt: number;
    closedAt: number | null;
  } | null;
  writeSessionTerminalChannelState: (sessionId: string, state: 'opening' | 'open' | 'closing' | 'closed') => {
    channelId: string;
    sessionId: string;
    sessionName: string;
    targetKey: string;
    state: 'opening' | 'open' | 'closing' | 'closed';
    bodySubscribed: boolean;
    openedAt: number;
    closedAt: number | null;
  } | null;
  moveSessionTransportSocketAside: (sessionId: string) => BridgeTransportSocket | null;
  drainSessionSupersededSockets: (sessionId: string) => BridgeTransportSocket[];
  updateSessionSync: (id: string, updates: Partial<Session>) => void;
  clearHeartbeat: (sessionId: string, heartbeatOptions?: { heartbeatKey?: string }) => void;
  clearSessionHandshakeTimeout: (sessionId: string) => void;
  setSessionHandshakeTimeout: (sessionId: string, callback: () => void, delayMs: number) => number;
  clearTailRefreshRuntime: (sessionId: string) => void;
  clearSessionPullState: (sessionId: string) => void;
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
  openDaemonTargetTransportSocket: (
    host: Host,
    openOptions?: { mode?: 'bind' | 'reattach' },
  ) => BridgeTransportSocket;
  applyTransportDiagnostics: (sessionId: string, socket: BridgeTransportSocket) => void;
  recordControlTransportRxBytes: (sessionId: string, data: string | ArrayBuffer) => void;
  recordSessionRx: (sessionId: string, data: string | ArrayBuffer) => void;
  flushRuntimeDebugLogs: () => void;
  startSocketHeartbeat: (
    sessionId: string,
    ws: BridgeTransportSocket,
    finalizeFailure: (message: string, retryable: boolean) => void,
    heartbeatOptions?: { heartbeatKey?: string },
  ) => void;
  setScheduleStateForSession: (
    sessionId: string,
    nextState: SessionScheduleState | ((current: SessionScheduleState) => SessionScheduleState),
  ) => void;
  readRequestedTerminalGeometry: (sessionId: string) => { cols?: number | null; rows?: number | null; widthMode?: TerminalWidthMode } | null;
  writeSessionRequestedTerminalGeometry: (sessionId: string, geometry: { cols?: number | null; rows?: number | null; widthMode?: TerminalWidthMode } | null) => unknown;
  onMuxReadyCapabilities?: (capabilities: TerminalMuxCapabilities) => void;
  handleTargetMuxMessage?: (payload: { requestId?: string; message: TerminalMuxTargetServerMessage }, ws: BridgeTransportSocket) => boolean;
}) {
  const cleanupControlSocket = (sessionId: string, shouldClose = false) => {
    cleanupControlSocketOrchestrationRuntime({
      sessionId,
      shouldClose,
      readSessionTargetControlSocket: options.readSessionTargetControlSocket,
      writeSessionTargetControlSocket: options.writeSessionTargetControlSocket,
    });
  };

  const primeSessionTransportSocket = (sessionId: string, ws: BridgeTransportSocket) => {
    primeSessionTransportSocketRuntime({
      sessionId,
      ws,
      writeSessionTransportSocket: options.writeSessionTransportSocket,
      updateSessionSync: options.updateSessionSync,
      heartbeatStore: options.refs.heartbeatStore,
    });
  };

  const primeTargetTerminalTransportSocket = (sessionId: string, ws: BridgeTransportSocket) => {
    options.writeSessionTargetTerminalSocket(sessionId, ws);
    options.writeSessionTargetTerminalMuxReady(sessionId, false);
    options.updateSessionSync(sessionId, { ws: null });
    const targetKey = options.readSessionTargetKey(sessionId);
        if ((targetKey)) options.refs.heartbeatStore.recordPong(
        buildTargetTransportHeartbeatKey(targetKey),
        Date.now(),
      );
  };

  const clearReconnectForSession = (sessionId: string) => {
    clearReconnectForSessionRuntime({
      sessionId,
      reconnectStore: options.refs.reconnectStore,
    });
  };

  const clearSupersededSockets = (sessionId: string, shouldClose = true) => {
    clearSupersededSocketsRuntime({
      sessionId,
      shouldClose,
      drainSessionSupersededSockets: options.drainSessionSupersededSockets,
    });
  };

  const cleanupSocket = (sessionId: string, shouldClose = false) => {
    cleanupSocketRuntime({
      sessionId,
      shouldClose,
      readSessionTransportSocket: options.readSessionTransportSocket,
      moveSessionTransportSocketAside: options.moveSessionTransportSocketAside,
      writeSessionTransportSocket: options.writeSessionTransportSocket,
      clearSupersededSockets,
      clearHeartbeat: options.clearHeartbeat,
      clearSessionHandshakeTimeout: options.clearSessionHandshakeTimeout,
      clearTailRefreshRuntime: options.clearTailRefreshRuntime,
      clearSessionPullState: options.clearSessionPullState,
      reconnectStore: options.refs.reconnectStore,
    });
  };

  const bindSessionTransportSocketLifecycle = (bindOptions: {
    sessionId: string;
    openRequestId: string;
    host: Host;
    ws: BridgeTransportSocket;
    debugScope: 'connect' | 'reconnect';
    finalizeFailure: (message: string, retryable: boolean) => void;
    onBeforeConnectSend?: (ctx: { sessionName: string }) => void;
    onConnected: () => void;
    onClosed?: (reason?: string, code?: string) => void;
  }) => {
    bindSessionTransportSocketLifecycleOrchestrationRuntime({
      sessionId: bindOptions.sessionId,
      openRequestId: bindOptions.openRequestId,
      host: bindOptions.host,
      resolvedSessionName: getResolvedSessionName(bindOptions.host),
      ws: bindOptions.ws,
      debugScope: bindOptions.debugScope,
      readActiveSessionId: () => options.stateRef.current.activeSessionId,
      readSessionTransportSocket: options.readSessionTransportSocket,
      readSessionTransportToken: options.readSessionTransportToken,
      sendSocketPayload: options.sendSocketPayload,
      runtimeDebug: options.runtimeDebug,
      flushRuntimeDebugLogs: options.flushRuntimeDebugLogs,
      startSocketHeartbeat: options.startSocketHeartbeat,
      applyTransportDiagnostics: options.applyTransportDiagnostics,
      clearSessionHandshakeTimeout: options.clearSessionHandshakeTimeout,
      setSessionHandshakeTimeout: options.setSessionHandshakeTimeout,
      recordSessionRx: (sessionId: string, data: string | ArrayBuffer) => {
        if ((typeof data === 'string')) {
          try {
            const parsed = JSON.parse(data as string) as ServerMessage;
            if ((parsed.type === 'pong')) {
              options.refs.sessionDebugMetricsStoreRef.current.recordRxBytes(sessionId, data);
              return;
            }
          } catch {
            // fall through to normal rx accounting
          }
        }
        options.recordSessionRx(sessionId, data);
      },
      isSessionTransportActive: (sessionId: string) => (
        options.stateRef.current.activeSessionId === sessionId
        || Boolean(options.stateRef.current.liveSessionIds?.includes(sessionId))
      ),
      shouldAcceptSessionLiveBuffer: (sessionId: string) => {
        const isActiveOrLive =
          options.stateRef.current.activeSessionId === sessionId
          || Boolean(options.stateRef.current.liveSessionIds?.includes(sessionId));
        const sessionExists = options.stateRef.current.sessions.some(
          (candidate) => candidate.id === sessionId,
        );
        return SESSION_LIVE_BUFFER_ADMISSION_CHIPS.run(SESSION_LIVE_BUFFER_ADMISSION_TABLE, {
          isActiveOrLive,
          sessionExists,
          hasLocalWindow:
            !isActiveOrLive && sessionExists
              ? hasSessionLocalWindow(options.readSessionBufferSnapshot(sessionId))
              : false,
        }).accepted;
      },
      handleSocketServerMessage: (params, msg) => {
        options.refs.handleSocketServerMessageRef.current?.(params, msg);
      },
      finalizeFailure: bindOptions.finalizeFailure,
      onBeforeConnectSend: bindOptions.onBeforeConnectSend,
      onConnected: bindOptions.onConnected,
      onClosed: bindOptions.onClosed,
      sessionHandshakeTimeoutMs: options.sessionHandshakeTimeoutMs,
      readRequestedTerminalGeometry: options.readRequestedTerminalGeometry,
    });
  };
  void bindSessionTransportSocketLifecycle;

  const buildMuxChannelCallbacks = (sessionId: string, ws: BridgeTransportSocket) => {
    const pending = getPendingSessionTransportOpenIntent(
      options.refs.pendingSessionTransportOpenIntentsRef.current,
      sessionId,
    );
    return {
      onChannelAllocated: () => {
        pending?.onChannelAllocated?.();
      },
      onConnected: () => {
if ((pending)) {
deletePendingSessionTransportOpenIntent(options.refs.pendingSessionTransportOpenIntentsRef.current, sessionId);
pending.onConnected(ws);
return;
}
const host = options.readSessionTransportHost(sessionId);
options.refs.handleSocketConnectedBaselineRef.current?.({
          sessionId,
          sessionName: host ? getResolvedSessionName(host) : sessionId,
          ws,
        });
return undefined;
},
      onFailure: (message: string, retryable: boolean) => {
if ((pending)) {
pending.finalizeFailure(message, retryable);
return;
}
scheduleReconnect(sessionId, message, retryable);
return undefined;
},
      onClosed: (reason?: string, code?: string) => {
if ((pending)) {
deletePendingSessionTransportOpenIntent(options.refs.pendingSessionTransportOpenIntentsRef.current, sessionId);
pending.onClosed?.(reason, code);
return;
}
if ((reason)) {
  const channel = options.readSessionTerminalChannel(sessionId);
  const host = options.readSessionTransportHost(sessionId);
  resolveMuxChannelClosedWithControlStatusRuntime({
    sessionId,
    sessionName: channel?.sessionName || host?.sessionName || host?.name || sessionId,
    channelId: channel?.channelId || '',
    reason,
    code,
    expectedSessionIdentity: host?.terminalBackend
      ? host.expectedSessionIdentity
      : undefined,
    onTransportTeardown: options.onSessionTransportTeardown,
    shouldReconnectNow: (
      options.stateRef.current.activeSessionId === sessionId
      || Boolean(options.stateRef.current.liveSessionIds?.includes(sessionId))
    ),
    queryTargetSessions: () => manageTmuxSessionsOnOpenTransportRuntime({
      sessionId,
      message: { type: 'list-sessions' },
      pendingRequestsRef: options.refs.tmuxTargetRequestsRef,
      readSessionTransportResource: options.readSessionTransportResource,
      daemonConnection,
      sendSocketPayload: options.sendSocketPayload,
      runtimeDebug: options.runtimeDebug,
    }),
    readSessionTerminalChannel: options.readSessionTerminalChannel,
    scheduleReconnect,
    updateSessionSync: options.updateSessionSync,
    emitSessionStatus,
    runtimeDebug: options.runtimeDebug,
  });
}
return undefined;
},
    };
  };

  const submitTargetSocketFailure = (
    targetKey: string,
    failedSocket: BridgeTransportSocket,
    message: string,
    retryable?: boolean,
    reconnectOptions?: { immediate?: boolean; resetAttempt?: boolean },
  ) => {
    const isTimeout = /timeout|timed out/i.test(message);
    const sampleSessionId = options.readTargetTransportRuntime(targetKey)?.sessionIds?.[0];
    const sampleHost = sampleSessionId ? options.readSessionTransportHost(sampleSessionId) : null;
    recordClientFailureTelemetry({
      trigger: isTimeout ? 'connect-timeout' : 'network-unreachable',
      targetHostId: sampleHost?.relayHostId || sampleHost?.daemonHostId,
      targetHostName: sampleHost?.name,
      reason: message,
      traversalDiagnostics: failedSocket.getDiagnostics?.(),
      extra: { targetKey, retryable: retryable !== false },
    });
    routeTargetSocketFailureRuntime({
      targetKey,
      failedSocket,
      message,
      readTargetTransportRuntime: options.readTargetTransportRuntime,
      writeTargetTerminalSocket: options.writeTargetTerminalSocket,
      writeTargetTerminalMuxReady: options.writeTargetTerminalMuxReady,
      clearHeartbeat: options.clearHeartbeat,
      runtimeDebug: options.runtimeDebug,
      handleAnchoredFailure: (anchorSessionId) => handleTargetMuxTransportFailureRuntime({
        anchorSessionId,
        message,
        retryable,
        reconnectOptions,
        failedSocket,
        readSessionTargetRuntime: options.readSessionTargetRuntime,
        readSessionTerminalChannel: options.readSessionTerminalChannel,
        writeSessionTerminalChannelState: options.writeSessionTerminalChannelState,
        writeSessionTargetTerminalSocket: options.writeSessionTargetTerminalSocket,
        writeSessionTargetTerminalMuxReady: options.writeSessionTargetTerminalMuxReady,
        clearHeartbeat: options.clearHeartbeat,
        clearSessionHandshakeTimeout: options.clearSessionHandshakeTimeout,
        pendingSessionTransportOpenIntentsRef: options.refs.pendingSessionTransportOpenIntentsRef,
        updateSessionSync: options.updateSessionSync,
        scheduleReconnect,
        onSessionTransportTeardown: options.onSessionTransportTeardown,
        runtimeDebug: options.runtimeDebug,
      }),
    });
  };

  const submitTargetNetworkProbeError = (failure: SessionTargetNetworkProbeFailure) => {
    reportTargetNetworkProbeErrorRuntime({
      failure,
      daemonConnection,
      runtimeDebug: options.runtimeDebug,
    });
  };

  const bindTargetMuxTransportSocketLifecycle = (bindOptions: {
    sessionId: string;
    host: Host;
    ws: BridgeTransportSocket;
    debugScope: 'connect' | 'reconnect';
    finalizeFailure: (message: string, retryable: boolean) => void;
  }) => {
    const targetKey = options.readSessionTargetKey(bindOptions.sessionId) || '';
    const targetHeartbeatKey = targetKey ? buildTargetTransportHeartbeatKey(targetKey) : '';
    bindTargetMuxTransportSocketLifecycleRuntime({
      sessionId: bindOptions.sessionId,
      targetKey,
      targetHeartbeatKey,
      host: bindOptions.host,
      ws: bindOptions.ws,
      debugScope: bindOptions.debugScope,
      clientDeviceId: options.clientDeviceId,
      readTargetTerminalSocket: options.readTargetTerminalSocket,
      readRequestedTerminalGeometry: options.readRequestedTerminalGeometry,
      getOpeningTerminalChannelsForTarget: options.readOpeningTerminalChannelsForTarget,
      readSessionTransportHost: options.readSessionTransportHost,
      readPrioritySessionId: () => options.stateRef.current.activeSessionId || bindOptions.sessionId,
      setTargetMuxReady: options.writeTargetTerminalMuxReady,
      sendSocketPayload: options.sendSocketPayload,
      readSessionTerminalChannel: options.readSessionTerminalChannel,
      writeSessionTerminalChannelState: options.writeSessionTerminalChannelState,
      onInvalidOpenIntent: settleInvalidOpenIntent,
      applyTransportDiagnostics: options.applyTransportDiagnostics,
      startSocketHeartbeat: options.startSocketHeartbeat,
      recordTargetServerActivity: (heartbeatKey) => {
        options.refs.heartbeatStore.recordServerActivity(heartbeatKey, Date.now());
                if ((targetKey)) options.refs.targetNetworkProbeRuntime.recordTargetActivity(targetKey, bindOptions.ws);
      },
      recordTargetPong: (heartbeatKey) => {
        options.refs.heartbeatStore.recordPong(heartbeatKey, Date.now());
      },
      startMuxHandshakeTimeout: startMuxHandshakeTimeoutForSession,
      onMuxReadyCapabilities: options.onMuxReadyCapabilities,
      onControlOnlySessionReady: (readySessionId) => {
        options.clearSessionHandshakeTimeout(readySessionId);
        options.updateSessionSync(readySessionId, { state: 'connected' });
      },
      runtimeDebug: options.runtimeDebug,
      finalizeFailure: (message, retryable) => {
        submitTargetSocketFailure(targetKey, bindOptions.ws, message, retryable);
      },
      handleTargetMuxServerFrame: (frame, rawFrameBytes, rawFrameData) => {
        handleTargetMuxServerFrameRuntime({
          anchorSessionId: bindOptions.sessionId,
          host: bindOptions.host,
          ws: bindOptions.ws,
          debugScope: bindOptions.debugScope,
          rawFrameBytes,
          rawFrameData,
          frame,
          resolveSessionIdForChannel: (channelId) => options.readTargetSessionIdForTerminalChannel(targetKey, channelId),
          readSessionTransportHost: options.readSessionTransportHost,
          readSessionTerminalChannel: options.readSessionTerminalChannel,
          readSessionTerminalChannelBodySubscribed: (sessionId) => (
            options.readSessionTerminalChannel(sessionId)?.bodySubscribed ?? null
          ),
          readRequestedTerminalGeometry: options.readRequestedTerminalGeometry,
          updateSessionTerminalChannelState: options.writeSessionTerminalChannelState,
          sendSocketPayload: options.sendSocketPayload,
          handleSocketServerMessage: (params, msg) => {
            options.refs.handleSocketServerMessageRef.current?.(params, msg);
          },
          buildChannelCallbacks: (sessionId) => buildMuxChannelCallbacks(sessionId, bindOptions.ws),
          onExactChannelRejected: (rejection) => {
            retireRejectedExactChannelRuntime({
              ...rejection,
              ws: bindOptions.ws,
              readSessionTerminalChannel: options.readSessionTerminalChannel,
              writeSessionTerminalChannelState: options.writeSessionTerminalChannelState,
              pendingSessionTransportOpenIntentsRef: options.refs.pendingSessionTransportOpenIntentsRef,
              clearSessionHandshakeTimeout: options.clearSessionHandshakeTimeout,
              sendSocketPayload: options.sendSocketPayload,
              onSessionTransportTeardown: options.onSessionTransportTeardown,
              updateSessionSync: options.updateSessionSync,
              emitSessionStatus,
              runtimeDebug: options.runtimeDebug,
            });
          },
          handleTargetMuxMessage: options.handleTargetMuxMessage,
          recordSessionRx: options.recordSessionRx,
          runtimeDebug: options.runtimeDebug,
        });
      },
    });
  };

  const daemonConnection = createClientDaemonConnection({
    readSessionTransportResource: options.readSessionTransportResource,
    readTargetTerminalSocket: options.readTargetTerminalSocket,
    isTargetTransportProbePending: (targetKey, socket) => (
      options.refs.targetNetworkProbeRuntime.hasPendingForegroundProbe(targetKey, socket)
    ),
    sendSocketPayload: options.sendSocketPayload,
    onTargetNetworkProbeError: (failure) => {
      options.runtimeDebug('session.mux.target-network-probe.error-consumed', {
        errorType: failure.type,
        message: failure.type === 'TargetNetworkProbeError04NativeSnapshot' ? failure.message : undefined,
      });
    },
    openSessionTargetTransport: ({ sessionId, host, debugScope, finalizeFailure }) => {
      const ws = options.openDaemonTargetTransportSocket(host, {
        mode: debugScope === 'connect' ? 'bind' : 'reattach',
      });
      options.applyTransportDiagnostics(sessionId, ws);
      primeTargetTerminalTransportSocket(sessionId, ws);
      bindTargetMuxTransportSocketLifecycle({
        sessionId,
        host,
        ws,
        debugScope,
        finalizeFailure,
      });
      return ws;
    },
  });

  const notifyTargetNetworkSignal = (signal: SessionTargetNetworkSignal) => (
    notifyTargetNetworkSignalRuntime({
      signal,
      targetRuntimes: options.readTargetTransportRuntimes(),
      targetNetworkProbeRuntime: options.refs.targetNetworkProbeRuntime,
      wakeScheduledReconnects: () => {
        __policyT3: for (const sessionId of options.refs.reconnectStore.sessionIds()) {
          const reconnectRuntime = options.refs.reconnectStore.read(sessionId);
          if ((reconnectRuntime?.phase !== 'scheduled')) continue __policyT3;
          scheduleReconnect(sessionId, 'network recovered', true, {
            immediate: true,
            force: true,
          });
          options.runtimeDebug('session.reconnect.network-recovery-wake', {
            sessionId,
            source: signal.source,
            attempt: reconnectRuntime!.attempt,
          });
        }
        __policyT4: for (const targetRuntime of options.readTargetTransportRuntimes()) {
          if ((targetRuntime.terminalTransport && targetRuntime.terminalTransport.readyState === WebSocket.OPEN)) continue __policyT4;
          __policyT5: for (const sessionId of targetRuntime.sessionIds) {
            if ((options.refs.reconnectStore.isManualClosed(sessionId))) continue __policyT5;
            if ((options.refs.reconnectStore.read(sessionId))) continue __policyT5;
            if ((!options.readSessionTransportHost(sessionId))) continue __policyT5;
            scheduleReconnect(sessionId, 'network recovered', true, {
              immediate: true,
              resetAttempt: true,
              force: true,
            });
            options.runtimeDebug('session.reconnect.network-recovery-revive-error', {
              sessionId,
              source: signal.source,
            });
          }
        }
      },
      sendTargetProbe: (_targetKey, probeSocket, sentAt) => {
        sendTerminalMuxClientFrame(probeSocket, buildTerminalMuxPing(sentAt));
      },
      submitTargetSocketFailure,
      submitTargetNetworkProbeError,
      runtimeDebug: options.runtimeDebug,
    })
  );

  const startMuxHandshakeTimeoutForSession = (sessionId: string) => {
    options.setSessionHandshakeTimeout(sessionId, () => {
      const pending = getPendingSessionTransportOpenIntent(
        options.refs.pendingSessionTransportOpenIntentsRef.current,
        sessionId,
      );
      const host = options.readSessionTransportHost(sessionId);
      recordClientFailureTelemetry({
        trigger: 'connect-timeout',
        targetHostId: host?.relayHostId || host?.daemonHostId,
        targetHostName: host?.name,
        reason: 'terminal mux channel open timeout',
        traversalDiagnostics: options.readSessionTargetTerminalSocket(sessionId)?.getDiagnostics?.(),
      });
      pending?.finalizeFailure('terminal mux channel open timeout', true);
    }, options.sessionHandshakeTimeoutMs);
  };

  function settleInvalidOpenIntent(details: InvalidSessionMuxOpenIntent) {
    retireRejectedExactChannelRuntime({
      ...details,
      readSessionTerminalChannel: options.readSessionTerminalChannel,
      writeSessionTerminalChannelState: options.writeSessionTerminalChannelState,
      pendingSessionTransportOpenIntentsRef: options.refs.pendingSessionTransportOpenIntentsRef,
      clearSessionHandshakeTimeout: options.clearSessionHandshakeTimeout,
      sendSocketPayload: options.sendSocketPayload,
      onSessionTransportTeardown: options.onSessionTransportTeardown,
      updateSessionSync: options.updateSessionSync,
      emitSessionStatus,
      runtimeDebug: options.runtimeDebug,
    });
  }

  function openSessionMuxChannelByIntent(intent: PendingSessionTransportOpenIntent) {
    options.clearSessionHandshakeTimeout(intent.sessionId);
    openSessionMuxChannelByIntentRuntime({
      intent,
      onInvalidOpenIntent: settleInvalidOpenIntent,
      readSessionTargetTerminalSocket: options.readSessionTargetTerminalSocket,
      isSessionTargetMuxReady: options.readSessionTargetTerminalMuxReady,
      ensureSessionTerminalChannel: options.ensureSessionTerminalChannel,
      isSessionBodySubscribed: (sessionId) => {
        const liveSessionIds = new Set(options.stateRef.current.liveSessionIds || []);
        return options.stateRef.current.activeSessionId === sessionId || liveSessionIds.has(sessionId);
      },
      updateSessionTerminalChannelState: options.writeSessionTerminalChannelState,
      readRequestedTerminalGeometry: options.readRequestedTerminalGeometry,
      sendSocketPayload: options.sendSocketPayload,
      startHandshakeTimeout: () => startMuxHandshakeTimeoutForSession(intent.sessionId),
      daemonConnection,
      runtimeDebug: options.runtimeDebug,
    });
  }

  const startReconnectAttempt = (sessionId: string) => {
    startReconnectAttemptRuntime({
      sessionId,
      refs: {
        reconnectStore: options.refs.reconnectStore,
      },
      readSessionTransportHost: options.readSessionTransportHost,
      computeReconnectDelay,
      updateSessionSync: options.updateSessionSync,
      writeSessionTransportToken: options.writeSessionTransportToken,
      writeSessionTransportHost: options.writeSessionTransportHost,
      queueReconnectTransportOpenIntent,
      probeReconnectHost: options.probeReconnectHost,
      recordReconnectHostProbe: (result) => {
        options.runtimeDebug('session.reconnect.http-probe', {
          sessionId: result.sessionId,
          candidates: result.candidates,
        });
      },
      refreshHostForReconnect: options.refreshHostForReconnect,
    });
  };

  const scheduleReconnect = (
    sessionId: string,
    message: string,
    retryable = true,
    reconnectOptions?: { immediate?: boolean; resetAttempt?: boolean; force?: boolean },
  ) => {
    scheduleReconnectRuntime({
      sessionId,
      message,
      retryable,
      reconnectOptions,
      refs: {
        reconnectStore: options.refs.reconnectStore,
        stateRef: options.stateRef as MutableRefObject<{ sessions: Session[]; activeSessionId: string | null; liveSessionIds?: string[] }>,
      },
      readSessionTransportHost: options.readSessionTransportHost,
      shouldAutoReconnectSessionFn: shouldAutoReconnectSession,
      updateSessionSync: options.updateSessionSync,
      emitSessionStatus,
      startReconnectAttempt,
    });
  };

  const queueSessionTransportOpenIntent = (intentOptions: QueueSessionTransportOpenIntentOptions) => {
    const terminalReadyTimeoutMs = options.sessionTerminalReadyTimeoutMs ?? options.sessionHandshakeTimeoutMs;
    queueSessionTransportOpenIntentRuntime({
      intentOptions: {
        ...intentOptions,
        onChannelAllocated: () => {
          intentOptions.onChannelAllocated?.();
          options.setSessionHandshakeTimeout(intentOptions.sessionId, () => {
            const pending = getPendingSessionTransportOpenIntent(
              options.refs.pendingSessionTransportOpenIntentsRef.current,
              intentOptions.sessionId,
            );
            const host = options.readSessionTransportHost(intentOptions.sessionId);
            recordClientFailureTelemetry({
              trigger: 'connect-timeout',
              targetHostId: host?.relayHostId || host?.daemonHostId,
              targetHostName: host?.name,
              reason: 'terminal mux channel ready timeout',
              traversalDiagnostics: options.readSessionTargetTerminalSocket(intentOptions.sessionId)?.getDiagnostics?.(),
            });
            pending?.finalizeFailure('terminal mux channel ready timeout', true);
          }, terminalReadyTimeoutMs);
        },
      },
      clearSessionHandshakeTimeout: options.clearSessionHandshakeTimeout,
      finalizeSocketFailureBaseline: (baselineOptions) => {
const result = options.refs.finalizeSocketFailureBaselineRef.current?.(baselineOptions);
if ((!result)) throw new Error('finalizeSocketFailureBaseline handler unavailable');
return result;
},
      pendingSessionTransportOpenIntentsRef: options.refs.pendingSessionTransportOpenIntentsRef,
      openSessionMuxChannelByIntent,
    });
  };

  const applyTransportOpenConnectedEffects = (connectedOptions: {
    sessionId: string;
    debugScope: 'connect' | 'reconnect';
    sessionName: string;
    ws: BridgeTransportSocket;
  }) => {
    applyTransportOpenConnectedEffectsRuntime({
      ...connectedOptions,
      runtimeDebug: options.runtimeDebug,
      activeSessionId: options.stateRef.current.activeSessionId,
      clearSupersededSockets,
      handleSocketConnectedBaseline: (connectedOptions) => {
        options.refs.handleSocketConnectedBaselineRef.current?.(connectedOptions);
      },
    });
  };

  const applyTransportOpenLiveFailureEffects = (failureOptions: {
    sessionId: string;
    debugScope: 'connect' | 'reconnect';
    message: string;
    retryable: boolean;
  }) => {
    applyTransportOpenLiveFailureEffectsRuntime({
      ...failureOptions,
      cleanupSocket,
      pendingSessionTransportOpenIntentsRef: options.refs.pendingSessionTransportOpenIntentsRef,
      writeSessionTransportToken: options.writeSessionTransportToken,
      clearSupersededSockets,
      setScheduleStateForSession: options.setScheduleStateForSession,
      scheduleReconnect,
    });
  };

  const handleReconnectBeforeConnectSend = (sessionId: string, sessionName: string) => {
    handleReconnectBeforeConnectSendRuntime({
      sessionId,
      sessionName,
      updateSessionSync: options.updateSessionSync,
      setScheduleStateForSession: options.setScheduleStateForSession,
    });
  };

  const handleReconnectHandshakeFailure = (failureOptions: {
    sessionId: string;
    message: string;
    retryable: boolean;
  }) => {
    handleReconnectHandshakeFailureRuntime({
      ...failureOptions,
      reconnectStore: options.refs.reconnectStore,
      clearSupersededSockets,
      updateSessionSync: options.updateSessionSync,
      emitSessionStatus,
      shouldContinueRetryableReconnect: (sessionId) => shouldAutoReconnectSession({
        sessionId,
        activeSessionId: options.stateRef.current.activeSessionId,
        liveSessionIds: options.stateRef.current.liveSessionIds,
      }),
      scheduleReconnect,
    });
  };

  const buildReconnectTransportOpenIntentOptions = (
    sessionId: string,
    host: Host,
  ): QueueSessionTransportOpenIntentOptions => (
    buildReconnectTransportOpenIntentOptionsRuntime({
      sessionId,
      host,
      handleReconnectBeforeConnectSend,
      handleReconnectHandshakeFailure,
      applyTransportOpenLiveFailureEffects,
      reconnectStore: options.refs.reconnectStore,
      applyTransportOpenConnectedEffects,
      emitSessionStatus,
      onSessionTransportTeardown: options.onSessionTransportTeardown,
      updateSessionSync: (_id, updates) => {
        options.updateSessionSync(_id, updates);
      },
    })
  );

  const buildConnectTransportOpenIntentOptions = (
    sessionId: string,
    host: Host,
  ): QueueSessionTransportOpenIntentOptions => (
    buildConnectTransportOpenIntentOptionsRuntime({
      sessionId,
      host,
      applyTransportOpenLiveFailureEffects,
      scheduleReconnect,
      applyTransportOpenConnectedEffects,
      emitSessionStatus,
      onSessionTransportTeardown: options.onSessionTransportTeardown,
      updateSessionSync: (_id, updates) => {
        options.updateSessionSync(_id, updates);
      },
    })
  );

  function queueReconnectTransportOpenIntent(sessionId: string, host: Host) {
    queueTransportOpenIntentRuntime({
      sessionId,
      host,
      mode: 'reconnect',
      queueSessionTransportOpenIntent,
      buildReconnectTransportOpenIntentOptions,
      buildConnectTransportOpenIntentOptions,
    });
  }

  const queueConnectTransportOpenIntent = (sessionId: string, host: Host) => {
    queueTransportOpenIntentRuntime({
      sessionId,
      host,
      mode: 'connect',
      queueSessionTransportOpenIntent,
      buildReconnectTransportOpenIntentOptions,
      buildConnectTransportOpenIntentOptions,
    });
  };

  const sendTerminalResize = (sessionId: string, cols?: number | null, rows?: number | null, widthMode?: TerminalWidthMode) => (
    sendTerminalResizeRuntime({
      sessionId,
      ws: daemonConnection.readSessionSocket(sessionId),
      sendSocketPayload: options.sendSocketPayload,
      writeRequestedTerminalGeometry: options.writeSessionRequestedTerminalGeometry,
      cols,
      rows,
      widthMode,
    })
  );

  return {
    cleanupControlSocket,
    primeSessionTransportSocket,
    clearReconnectForSession,
    clearSupersededSockets,
    cleanupSocket,
    scheduleReconnect,
    queueConnectTransportOpenIntent,
    notifyTargetNetworkSignal,
    reportTargetNetworkProbeError: submitTargetNetworkProbeError,
    sendTerminalResize,
  };
}

function emitSessionStatus(sessionId: string, type: 'closed' | 'error', message?: string) {
  sessionStatusSignalChannel.publish({ sessionId, type, message });
}
