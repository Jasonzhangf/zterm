// @policy-table
import { evalNetworkWasm } from '@zterm/shared';

interface WasmSessionChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}
import type { TerminalMuxClientFrame } from '@zterm/shared/protocol';
import type { Session } from '../lib/types';
import type { BridgeTransportSocket } from '../lib/traversal/types';
import {
  buildSessionClosedUpdates,
  buildSessionIdleAfterReconnectBlockedUpdates,
  buildSessionReconnectingFailureUpdates,
  type PendingSessionTransportOpenIntent,
} from './session-transport-open-helpers';
import { buildTargetTransportHeartbeatKey } from './session-context-socket-runtime';
import type { SessionMuxOpenIntentError } from './session-context-transport-runtime';
import {
  deletePendingSessionTransportOpenIntent,
  getPendingSessionTransportOpenIntent,
} from './session-context-open-intent-store';

interface MutableRefObject<T> {
  current: T;
}

export interface NetworkProbeTargetRuntimeView {
  key: string;
  sessionIds: string[];
  terminalTransport: BridgeTransportSocket | null;
}

// ---------------------------------------------------------------------------
// 1. Mux Channel Close Disposition (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type MuxChannelCloseAction =
  | 'stale-ignore'
  | 'idle-no-body-demand'
  | 'exact-reconnect'
  | 'exact-idle'
  | 'query-control-sessions';

export type MuxChannelCloseDispositionRow = {
  readonly channelCurrent: boolean;
  readonly isNoBodyDemand: boolean | undefined;
  readonly hasExpectedIdentity: boolean | undefined;
  readonly shouldReconnectNow: boolean | undefined;
  readonly action: MuxChannelCloseAction;
};

// @table:decisions module=session_transport_failure_chips object=MuxChannelCloseDisposition
export const MUX_CHANNEL_CLOSE_DISPOSITION_TABLE: readonly MuxChannelCloseDispositionRow[] = Object.freeze([
  {
    channelCurrent: false,
    isNoBodyDemand: true,
    hasExpectedIdentity: undefined,
    shouldReconnectNow: undefined,
    action: 'stale-ignore',
  },
  {
    channelCurrent: false,
    isNoBodyDemand: false,
    hasExpectedIdentity: true,
    shouldReconnectNow: undefined,
    action: 'stale-ignore',
  },
  {
    channelCurrent: true,
    isNoBodyDemand: true,
    hasExpectedIdentity: undefined,
    shouldReconnectNow: undefined,
    action: 'idle-no-body-demand',
  },
  {
    channelCurrent: true,
    isNoBodyDemand: false,
    hasExpectedIdentity: true,
    shouldReconnectNow: true,
    action: 'exact-reconnect',
  },
  {
    channelCurrent: true,
    isNoBodyDemand: false,
    hasExpectedIdentity: true,
    shouldReconnectNow: false,
    action: 'exact-idle',
  },
  {
    channelCurrent: false,
    isNoBodyDemand: false,
    hasExpectedIdentity: false,
    shouldReconnectNow: undefined,
    action: 'query-control-sessions',
  },
  {
    channelCurrent: true,
    isNoBodyDemand: false,
    hasExpectedIdentity: false,
    shouldReconnectNow: undefined,
    action: 'query-control-sessions',
  },]);

export interface MuxChannelCloseChipInput {
  readonly channelCurrent: boolean;
  readonly code?: string;
  readonly expectedSessionIdentity?: string;
  readonly shouldReconnectNow: boolean;
}

export interface MuxChannelCloseChipOutput {
  readonly action: MuxChannelCloseAction;
  readonly trimmedExpectedIdentity: string;
  readonly triggerTeardown: boolean;
  readonly markIdleBeforeControlQuery: boolean;
}



export const MUX_CHANNEL_CLOSE_CHIPS: WasmSessionChip<typeof MUX_CHANNEL_CLOSE_DISPOSITION_TABLE, MuxChannelCloseChipInput, MuxChannelCloseChipOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof MUX_CHANNEL_CLOSE_DISPOSITION_TABLE; input: MuxChannelCloseChipInput }, MuxChannelCloseChipOutput>('android_session_mux_channel_close', { table, input });
  },
};

// ---------------------------------------------------------------------------
// 2. Mux Channel Control-Status Outcome (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type MuxChannelControlStatusAction =
  | 'stale-ignore'
  | 'unavailable-reconnect'
  | 'unavailable-noop'
  | 'close-missing-session'
  | 'present-reconnect'
  | 'present-noop';

export type MuxChannelControlStatusRow = {
  readonly channelCurrent: boolean;
  readonly queryUnavailable: boolean | undefined;
  readonly sessionMissing: boolean | undefined;
  readonly shouldReconnectNow: boolean | undefined;
  readonly outcome: MuxChannelControlStatusAction;
};

// @table:decisions module=session_transport_failure_chips object=MuxChannelControlStatusOutcome
export const MUX_CHANNEL_CONTROL_STATUS_TABLE: readonly MuxChannelControlStatusRow[] = Object.freeze([
  {
    channelCurrent: false,
    queryUnavailable: undefined,
    sessionMissing: undefined,
    shouldReconnectNow: undefined,
    outcome: 'stale-ignore',
  },
  {
    channelCurrent: true,
    queryUnavailable: true,
    sessionMissing: undefined,
    shouldReconnectNow: true,
    outcome: 'unavailable-reconnect',
  },
  {
    channelCurrent: true,
    queryUnavailable: true,
    sessionMissing: undefined,
    shouldReconnectNow: false,
    outcome: 'unavailable-noop',
  },
  {
    channelCurrent: true,
    queryUnavailable: false,
    sessionMissing: true,
    shouldReconnectNow: undefined,
    outcome: 'close-missing-session',
  },
  {
    channelCurrent: true,
    queryUnavailable: false,
    sessionMissing: false,
    shouldReconnectNow: true,
    outcome: 'present-reconnect',
  },
  {
    channelCurrent: true,
    queryUnavailable: false,
    sessionMissing: false,
    shouldReconnectNow: false,
    outcome: 'present-noop',
  },]);

export interface MuxChannelControlStatusInput {
  readonly channelCurrent: boolean;
  readonly sessionNames: readonly string[] | null;
  readonly currentSessionName: string;
  readonly shouldReconnectNow: boolean;
}

export const MUX_CHANNEL_CONTROL_STATUS_CHIPS: WasmSessionChip<typeof MUX_CHANNEL_CONTROL_STATUS_TABLE, MuxChannelControlStatusInput, MuxChannelControlStatusAction> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof MUX_CHANNEL_CONTROL_STATUS_TABLE; input: MuxChannelControlStatusInput }, MuxChannelControlStatusAction>('android_session_mux_channel_control_status', { table, input });
  },
};

// ---------------------------------------------------------------------------
// 3. Target Socket Failure Route & Per-Channel Replay Plan (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type TargetSocketFailureRouteResult = 'stale' | 'anchored' | 'idle-retired';

export type TargetSocketFailureRouteRow = {
  readonly exactSocketMatch: boolean;
  readonly hasAnchorSession: boolean | undefined;
  readonly route: TargetSocketFailureRouteResult;
};

// @table:decisions module=session_transport_failure_chips object=TargetSocketFailureRoute
export const TARGET_SOCKET_FAILURE_ROUTE_TABLE: readonly TargetSocketFailureRouteRow[] = Object.freeze([
  { exactSocketMatch: false, hasAnchorSession: undefined, route: 'stale' },
  { exactSocketMatch: true, hasAnchorSession: true, route: 'anchored' },
  { exactSocketMatch: true, hasAnchorSession: false, route: 'idle-retired' },]);

export interface TargetSocketFailureChipInput {
  readonly targetRuntime: NetworkProbeTargetRuntimeView | null;
  readonly failedSocket: BridgeTransportSocket;
}

export interface TargetSocketFailureChipOutput {
  readonly route: TargetSocketFailureRouteResult;
  readonly anchorSessionId: string | null;
}

export const TARGET_SOCKET_FAILURE_ROUTE_CHIPS: WasmSessionChip<typeof TARGET_SOCKET_FAILURE_ROUTE_TABLE, TargetSocketFailureChipInput, TargetSocketFailureChipOutput> = {
  run(table, input) {
    return evalNetworkWasm<
      {
        table: typeof TARGET_SOCKET_FAILURE_ROUTE_TABLE;
        input: { exactSocketMatch: boolean; sessionIds: readonly string[] };
      },
      TargetSocketFailureChipOutput
    >('android_session_target_socket_failure_route', {
      table,
      input: {
        exactSocketMatch: Boolean(
          input.targetRuntime && input.targetRuntime.terminalTransport === input.failedSocket,
        ),
        sessionIds: input.targetRuntime?.sessionIds ?? [],
      },
    });
  },
};

export type TargetMuxChannelFailurePlanKind =
  | 'cleanup-pending-only'
  | 'non-retryable-fail'
  | 'mark-reconnecting-replay';

export type TargetMuxChannelFailureRow = {
  readonly channelActive: boolean;
  readonly retryable: boolean | undefined;
  readonly plan: TargetMuxChannelFailurePlanKind;
};

// @table:decisions module=session_transport_failure_chips object=TargetMuxChannelFailurePlan
export const TARGET_MUX_CHANNEL_FAILURE_TABLE: readonly TargetMuxChannelFailureRow[] = Object.freeze([
  { channelActive: false, retryable: undefined, plan: 'cleanup-pending-only' },
  { channelActive: true, retryable: false, plan: 'non-retryable-fail' },
  { channelActive: true, retryable: true, plan: 'mark-reconnecting-replay' },]);

export interface TargetMuxChannelFailureChipInput {
  readonly channelState: 'opening' | 'open' | 'closing' | 'closed' | null;
  readonly retryable: boolean;
}

export const TARGET_MUX_CHANNEL_FAILURE_CHIPS: WasmSessionChip<typeof TARGET_MUX_CHANNEL_FAILURE_TABLE, TargetMuxChannelFailureChipInput, TargetMuxChannelFailurePlanKind> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof TARGET_MUX_CHANNEL_FAILURE_TABLE; input: TargetMuxChannelFailureChipInput }, TargetMuxChannelFailurePlanKind>('android_session_target_mux_channel_failure', { table, input });
  },
};

// ---------------------------------------------------------------------------
// Runtime Executors Backed by Compiled CompositeChips
// ---------------------------------------------------------------------------

export interface ResolveMuxChannelClosedOptions {
  sessionId: string;
  sessionName: string;
  channelId: string;
  reason: string;
  code?: string;
  expectedSessionIdentity?: string;
  shouldReconnectNow: boolean;
  queryTargetSessions: () => Promise<string[] | null>;
  routeTargetControlUnavailable?: (sessionId: string, message: string) => void;
  readSessionTerminalChannel: (sessionId: string) => {
    channelId: string;
    sessionName: string;
    state: 'opening' | 'open' | 'closing' | 'closed';
  } | null;
  onTransportTeardown?: (sessionId: string, reason: string) => void;
  scheduleReconnect: (sessionId: string, message: string, retryable?: boolean) => void;
  updateSessionSync: (id: string, updates: Partial<Session>) => void;
  emitSessionStatus: (sessionId: string, type: 'closed' | 'error', message?: string) => void;
  runtimeDebug: (event: string, payload?: Record<string, unknown>) => void;
}

export function executeResolveMuxChannelClosedWithControlStatus(
  options: ResolveMuxChannelClosedOptions,
) {
  const readCurrentClosedChannel = () => {
    const channel = options.readSessionTerminalChannel(options.sessionId);
    return channel && channel.channelId === options.channelId && channel.state === 'closed'
      ? channel
      : (() => {
        options.runtimeDebug('session.mux.channel-closed.control-status.stale', {
          sessionId: options.sessionId,
          channelId: options.channelId,
        });
        return null;
      })();
  };

  const currentClosedChannel = readCurrentClosedChannel();
  const disposition = MUX_CHANNEL_CLOSE_CHIPS.run(MUX_CHANNEL_CLOSE_DISPOSITION_TABLE, {
    channelCurrent: Boolean(currentClosedChannel),
    code: options.code,
    expectedSessionIdentity: options.expectedSessionIdentity,
    shouldReconnectNow: options.shouldReconnectNow,
  });

  disposition.triggerTeardown
    ? options.onTransportTeardown?.(options.sessionId, options.reason)
    : undefined;
  return disposition.action === 'stale-ignore'
    ? undefined
    : disposition.action === 'idle-no-body-demand'
      ? (() => {
        options.updateSessionSync(
          options.sessionId,
          buildSessionIdleAfterReconnectBlockedUpdates(options.reason),
        );
        options.runtimeDebug('session.mux.channel-closed.no-body-demand', {
          sessionId: options.sessionId,
          channelId: options.channelId,
          reason: options.reason,
        });
      })()
      : disposition.action === 'exact-reconnect' || disposition.action === 'exact-idle'
        ? (() => {
          disposition.action === 'exact-reconnect'
            ? options.scheduleReconnect(options.sessionId, options.reason, true)
            : options.updateSessionSync(
              options.sessionId,
              buildSessionIdleAfterReconnectBlockedUpdates(options.reason),
            );
          options.runtimeDebug('session.mux.channel-closed.exact', {
            sessionId: options.sessionId,
            channelId: options.channelId,
            expectedSessionIdentity: disposition.trimmedExpectedIdentity,
            reconnectNow: options.shouldReconnectNow,
          });
        })()
        : (() => {
          disposition.markIdleBeforeControlQuery
            ? options.updateSessionSync(
              options.sessionId,
              buildSessionIdleAfterReconnectBlockedUpdates(options.reason),
            )
            : undefined;
          void options.queryTargetSessions()
            .then((sessionNames) => {
              const latestClosed = readCurrentClosedChannel();
              const currentSessionName = latestClosed?.sessionName || options.sessionName;
              const outcome = MUX_CHANNEL_CONTROL_STATUS_CHIPS.run(MUX_CHANNEL_CONTROL_STATUS_TABLE, {
                channelCurrent: Boolean(latestClosed),
                sessionNames,
                currentSessionName,
                shouldReconnectNow: options.shouldReconnectNow,
              });
              outcome === 'stale-ignore'
                ? undefined
                : outcome === 'unavailable-reconnect' || outcome === 'unavailable-noop'
                  ? (() => {
                    outcome === 'unavailable-reconnect'
                      ? options.scheduleReconnect(options.sessionId, options.reason, true)
                      : undefined;
                    options.runtimeDebug('session.mux.channel-closed.control-status.unavailable', {
                      sessionId: options.sessionId,
                      sessionName: options.sessionName,
                      reconnectNow: options.shouldReconnectNow,
                    });
                  })()
                  : outcome === 'close-missing-session'
                    ? (() => {
                      options.updateSessionSync(options.sessionId, buildSessionClosedUpdates(options.reason));
                      options.emitSessionStatus(options.sessionId, 'closed', options.reason);
                      options.runtimeDebug('session.mux.channel-closed.control-status.session-missing', {
                        sessionId: options.sessionId,
                        sessionName: currentSessionName,
                      });
                    })()
                    : (() => {
                      outcome === 'present-reconnect'
                        ? options.scheduleReconnect(options.sessionId, options.reason, true)
                        : undefined;
                      options.runtimeDebug('session.mux.channel-closed.control-status.session-present', {
                        sessionId: options.sessionId,
                        sessionName: options.sessionName,
                        controlStatus: 'session-present',
                        reconnectNow: options.shouldReconnectNow,
                      });
                    })();
            })
            .catch((error) => {
              !readCurrentClosedChannel() ? undefined : (() => {
                const message = error instanceof Error ? error.message : String(error);
                options.runtimeDebug('session.mux.channel-closed.control-status.failed', {
                  sessionId: options.sessionId,
                  error: message,
                });
                options.shouldReconnectNow
                  ? options.scheduleReconnect(options.sessionId, options.reason, true)
                  : undefined;
              })();
            });
        })();
}

export interface RetireRejectedExactChannelOptions {
  sessionId: string;
  channelId: string;
  sessionName?: string;
  expectedSessionIdentity?: string;
  invalidIntent?: SessionMuxOpenIntentError;
  replySessionIdentity?: string;
  ws: BridgeTransportSocket;
  readSessionTerminalChannel: (sessionId: string) => {
    channelId: string;
    state: 'opening' | 'open' | 'closing' | 'closed';
  } | null;
  writeSessionTerminalChannelState: (
    sessionId: string,
    state: 'opening' | 'open' | 'closing' | 'closed',
  ) => unknown;
  pendingSessionTransportOpenIntentsRef: MutableRefObject<
    Map<string, PendingSessionTransportOpenIntent>
  >;
  clearSessionHandshakeTimeout: (sessionId: string) => void;
  sendSocketPayload: (
    sessionId: string,
    ws: BridgeTransportSocket,
    data: string | ArrayBuffer,
  ) => void;
  onSessionTransportTeardown?: (sessionId: string, reason?: string) => void;
  updateSessionSync: (id: string, updates: Partial<Session>) => void;
  emitSessionStatus: (sessionId: string, type: 'closed' | 'error', message?: string) => void;
  runtimeDebug: (event: string, payload?: Record<string, unknown>) => void;
}

export function executeRetireRejectedExactChannel(options: RetireRejectedExactChannelOptions) {
  const current = options.readSessionTerminalChannel(options.sessionId);
  return !current || current.channelId !== options.channelId || current.state !== 'opening'
    ? (() => {
      options.runtimeDebug('session.mux.channel-opened.exact-identity-rejection-stale', {
        sessionId: options.sessionId,
        channelId: options.channelId,
        channelState: current?.state || null,
      });
    })()
    : (() => {
      options.writeSessionTerminalChannelState(options.sessionId, 'closed');
      options.clearSessionHandshakeTimeout(options.sessionId);
      deletePendingSessionTransportOpenIntent(
        options.pendingSessionTransportOpenIntentsRef.current,
        options.sessionId,
      );
      const message =
        options.invalidIntent?.message
        || (options.replySessionIdentity
          ? 'terminal mux exact session identity mismatch'
          : 'terminal mux exact session identity missing');
      options.onSessionTransportTeardown?.(
        options.sessionId,
        options.invalidIntent ? message : 'terminal mux exact identity rejected',
      );
      options.invalidIntent
        ? undefined
        : (() => {
          try {
            options.sendSocketPayload(
              options.sessionId,
              options.ws,
              JSON.stringify({
                type: 'mux-channel-close',
                payload: {
                  channelId: options.channelId,
                  reason: 'terminal mux exact identity rejected',
                },
              } satisfies TerminalMuxClientFrame),
            );
          } catch (error) {
            options.runtimeDebug('session.mux.channel-opened.exact-close-send-failed', {
              sessionId: options.sessionId,
              channelId: options.channelId,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        })();

      options.updateSessionSync(options.sessionId, buildSessionClosedUpdates(message));
      options.emitSessionStatus(options.sessionId, 'closed', message);
      options.runtimeDebug('session.mux.channel-opened.exact-identity-rejected', {
        sessionId: options.sessionId,
        channelId: options.channelId,
        sessionName: options.sessionName,
        expectedSessionIdentity: options.expectedSessionIdentity,
        replySessionIdentity: options.replySessionIdentity || null,
      });
    })();
}

export interface HandleTargetMuxTransportFailureOptions {
  anchorSessionId: string;
  message: string;
  retryable?: boolean;
  reconnectOptions?: { immediate?: boolean; resetAttempt?: boolean };
  failedSocket: BridgeTransportSocket;
  readSessionTargetRuntime: (sessionId: string) => { key?: string; sessionIds: string[] } | null;
  readSessionTerminalChannel: (sessionId: string) => {
    state: 'opening' | 'open' | 'closing' | 'closed';
  } | null;
  writeSessionTerminalChannelState: (
    sessionId: string,
    state: 'opening' | 'open' | 'closing' | 'closed',
  ) => unknown;
  writeSessionTargetTerminalSocket: (
    sessionId: string,
    socket: BridgeTransportSocket | null,
  ) => unknown;
  writeSessionTargetTerminalMuxReady: (sessionId: string, ready: boolean) => unknown;
  clearHeartbeat?: (sessionId: string, heartbeatOptions?: { heartbeatKey?: string }) => void;
  clearSessionHandshakeTimeout: (sessionId: string) => void;
  pendingSessionTransportOpenIntentsRef: MutableRefObject<
    Map<string, PendingSessionTransportOpenIntent>
  >;
  updateSessionSync: (id: string, updates: Partial<Session>) => void;
  scheduleReconnect: (
    sessionId: string,
    message: string,
    retryable?: boolean,
    reconnectOptions?: { immediate?: boolean; resetAttempt?: boolean; force?: boolean },
  ) => void;
  onSessionTransportTeardown?: (sessionId: string, reason?: string) => void;
  runtimeDebug: (event: string, payload?: Record<string, unknown>) => void;
}

export function executeHandleTargetMuxTransportFailure(
  options: HandleTargetMuxTransportFailureOptions,
) {
  const targetRuntime = options.readSessionTargetRuntime(options.anchorSessionId);
  const targetSessionIds = targetRuntime?.sessionIds?.length
    ? targetRuntime.sessionIds
    : [options.anchorSessionId];

  options.failedSocket.reportFailure(options.message);
  options.writeSessionTargetTerminalMuxReady(options.anchorSessionId, false);
  options.writeSessionTargetTerminalSocket(options.anchorSessionId, null);
  const targetKey = typeof targetRuntime?.key === 'string' ? targetRuntime.key : '';
  targetKey && options.clearHeartbeat
    ? options.clearHeartbeat(options.anchorSessionId, {
      heartbeatKey: buildTargetTransportHeartbeatKey(targetKey),
    })
    : undefined;
  options.failedSocket.readyState < WebSocket.CLOSING
    ? options.failedSocket.close(4000, 'terminal mux target failed')
    : undefined;

  const replaySessionIds: string[] = [];
  for (const sessionId of targetSessionIds) {
    const channel = options.readSessionTerminalChannel(sessionId);
    const pending = getPendingSessionTransportOpenIntent(
      options.pendingSessionTransportOpenIntentsRef.current,
      sessionId,
    );
    const plan = TARGET_MUX_CHANNEL_FAILURE_CHIPS.run(TARGET_MUX_CHANNEL_FAILURE_TABLE, {
      channelState: channel?.state ?? null,
      retryable: options.retryable !== false,
    });
    pending
      ? (() => {
        options.clearSessionHandshakeTimeout(sessionId);
        deletePendingSessionTransportOpenIntent(
          options.pendingSessionTransportOpenIntentsRef.current,
          sessionId,
        );
      })()
      : undefined;
    options.onSessionTransportTeardown?.(sessionId, options.message);
    plan === 'cleanup-pending-only'
      ? undefined
      : (() => {
        options.writeSessionTerminalChannelState(sessionId, 'closed');
        plan === 'non-retryable-fail'
          ? options.scheduleReconnect(sessionId, options.message, false)
          : (() => {
            options.updateSessionSync(
              sessionId,
              buildSessionReconnectingFailureUpdates(options.message, 0),
            );
            options.writeSessionTerminalChannelState(sessionId, 'opening');
            replaySessionIds.push(sessionId);
          })();
      })();
  }

  replaySessionIds.length > 0
    ? (() => {
      const replayAnchorSessionId = replaySessionIds.includes(options.anchorSessionId)
        ? options.anchorSessionId
        : replaySessionIds[0]!;
      options.scheduleReconnect(replayAnchorSessionId, options.message, true, {
        immediate: options.reconnectOptions?.immediate === true,
        resetAttempt: options.reconnectOptions?.resetAttempt === true,
        force: true,
      });
    })()
    : undefined;

  options.runtimeDebug('session.mux.target-transport-failed', {
    anchorSessionId: options.anchorSessionId,
    message: options.message,
    affectedSessionCount: replaySessionIds.length,
    replaySessionIds,
  });
}

export interface RouteTargetSocketFailureOptions {
  targetKey: string;
  failedSocket: BridgeTransportSocket;
  message: string;
  readTargetTransportRuntime: (targetKey: string) => NetworkProbeTargetRuntimeView | null;
  writeTargetTerminalSocket: (targetKey: string, socket: BridgeTransportSocket | null) => unknown;
  writeTargetTerminalMuxReady: (targetKey: string, ready: boolean) => unknown;
  clearHeartbeat: (sessionId: string, heartbeatOptions?: { heartbeatKey?: string }) => void;
  handleAnchoredFailure: (anchorSessionId: string) => void;
  runtimeDebug: (event: string, payload?: Record<string, unknown>) => void;
}

export function executeRouteTargetSocketFailure(
  options: RouteTargetSocketFailureOptions,
): TargetSocketFailureRouteResult {
  const decision = TARGET_SOCKET_FAILURE_ROUTE_CHIPS.run(TARGET_SOCKET_FAILURE_ROUTE_TABLE, {
    targetRuntime: options.readTargetTransportRuntime(options.targetKey),
    failedSocket: options.failedSocket,
  });
  return decision.route === 'stale'
    ? (() => {
      options.runtimeDebug('session.mux.target-transport-failure.stale-generation', {
        targetKey: options.targetKey,
        message: options.message,
      });
      return 'stale' as TargetSocketFailureRouteResult;
    })()
    : decision.route === 'anchored' && decision.anchorSessionId
      ? (() => {
        options.handleAnchoredFailure(decision.anchorSessionId!);
        return 'anchored' as TargetSocketFailureRouteResult;
      })()
      : (() => {
        options.failedSocket.reportFailure(options.message);
        options.writeTargetTerminalMuxReady(options.targetKey, false);
        options.writeTargetTerminalSocket(options.targetKey, null);
        options.clearHeartbeat(options.targetKey, {
          heartbeatKey: buildTargetTransportHeartbeatKey(options.targetKey),
        });
        options.failedSocket.readyState < WebSocket.CLOSING
          ? options.failedSocket.close(4000, 'terminal mux target failed')
          : undefined;
        options.runtimeDebug('session.mux.target-transport-failed', {
          targetKey: options.targetKey,
          message: options.message,
          affectedSessionCount: 0,
          replaySessionIds: [],
        });
        return 'idle-retired' as TargetSocketFailureRouteResult;
      })();
}
