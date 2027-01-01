// @policy-table
import { evalNetworkWasm, networkWasmChip } from '@zterm/shared';
import { makeV3Chip } from '@zterm/shared/chips/v3-chip-wasm';
import type { TerminalMuxClientFrame } from '@zterm/shared/protocol';
import type { BridgeTransportSocket } from '../lib/traversal/types';
import type { Session } from '../lib/types';
import {
  deletePendingSessionTransportOpenIntent,
  getPendingSessionTransportOpenIntent,
} from './session-context-open-intent-store';
import { buildTargetTransportHeartbeatKey } from './session-context-socket-runtime';
import type { SessionMuxOpenIntentError } from './session-context-transport-runtime';
import {
  MUX_CHANNEL_CLOSE_DISPOSITION_TABLE,
  MUX_CHANNEL_CONTROL_STATUS_TABLE,
  TARGET_MUX_CHANNEL_FAILURE_TABLE,
  TARGET_SOCKET_FAILURE_ROUTE_TABLE,
} from './session-transport-failure-chips.tables.generated';
import {
  buildSessionClosedUpdates,
  buildSessionIdleAfterReconnectBlockedUpdates,
  buildSessionReconnectingFailureUpdates,
  type PendingSessionTransportOpenIntent,
} from './session-transport-open-helpers';

const evalDiagSession = makeV3Chip<Record<string, unknown>, Record<string, unknown>>(
  'diagnostics_session_eval',
);

function pickBool<T>(flag: boolean, whenTrue: T, whenFalse: T): T {
  const table: Record<'true' | 'false', T> = { true: whenTrue, false: whenFalse };
  return table[String(flag) as 'true' | 'false'];
}

function callBool<T>(flag: boolean, whenTrue: { (): T }, whenFalse: { (): T }): T {
  return pickBool(flag, whenTrue, whenFalse)();
}

function formatErr(error: unknown): string {
  return callBool(
    error instanceof Error,
    function fromErr() { return (error as Error).message; },
    function fromOther() { return String(error); },
  );
}

interface WasmSessionChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}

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

export const MUX_CHANNEL_CLOSE_CHIPS = networkWasmChip<typeof MUX_CHANNEL_CLOSE_DISPOSITION_TABLE, MuxChannelCloseChipInput, MuxChannelCloseChipOutput>('android_session_mux_channel_close');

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

export interface MuxChannelControlStatusInput {
  readonly channelCurrent: boolean;
  readonly sessionNames: readonly string[] | null;
  readonly currentSessionName: string;
  readonly shouldReconnectNow: boolean;
}

export const MUX_CHANNEL_CONTROL_STATUS_CHIPS = networkWasmChip<typeof MUX_CHANNEL_CONTROL_STATUS_TABLE, MuxChannelControlStatusInput, MuxChannelControlStatusAction>('android_session_mux_channel_control_status');

// ---------------------------------------------------------------------------
// 3. Target Socket Failure Route & Per-Channel Replay Plan (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type TargetSocketFailureRouteResult = 'stale' | 'anchored' | 'idle-retired';

export type TargetSocketFailureRouteRow = {
  readonly exactSocketMatch: boolean;
  readonly hasAnchorSession: boolean | undefined;
  readonly route: TargetSocketFailureRouteResult;
};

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

export interface TargetMuxChannelFailureChipInput {
  readonly channelState: 'opening' | 'open' | 'closing' | 'closed' | null;
  readonly retryable: boolean;
}

export const TARGET_MUX_CHANNEL_FAILURE_CHIPS = networkWasmChip<typeof TARGET_MUX_CHANNEL_FAILURE_TABLE, TargetMuxChannelFailureChipInput, TargetMuxChannelFailurePlanKind>('android_session_target_mux_channel_failure');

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
  queryTargetSessions: { (): Promise<string[] | null> };
  routeTargetControlUnavailable?: { (sessionId: string, message: string): void };
  readSessionTerminalChannel: {
    (sessionId: string): {
      channelId: string;
      sessionName: string;
      state: 'opening' | 'open' | 'closing' | 'closed';
    } | null;
  };
  onTransportTeardown?: { (sessionId: string, reason: string): void };
  scheduleReconnect: { (sessionId: string, message: string, retryable?: boolean): void };
  updateSessionSync: { (id: string, updates: Partial<Session>): void };
  emitSessionStatus: { (sessionId: string, type: 'closed' | 'error', message?: string): void };
  runtimeDebug: { (event: string, payload?: Record<string, unknown>): void };
}

export function executeResolveMuxChannelClosedWithControlStatus(
  options: ResolveMuxChannelClosedOptions,
) {
  function readCurrentClosedChannel() {
    const channel = options.readSessionTerminalChannel(options.sessionId);
    return callBool(
      Boolean(channel && channel.channelId === options.channelId && channel.state === 'closed'),
      function current() { return channel; },
      function stale() {
        options.runtimeDebug('session.mux.channel-closed.control-status.stale', {
          sessionId: options.sessionId,
          channelId: options.channelId,
        });
        return null;
      },
    );
  }

  const currentClosedChannel = readCurrentClosedChannel();
  const disposition = MUX_CHANNEL_CLOSE_CHIPS.run(MUX_CHANNEL_CLOSE_DISPOSITION_TABLE, {
    channelCurrent: Boolean(currentClosedChannel),
    code: options.code,
    expectedSessionIdentity: options.expectedSessionIdentity,
    shouldReconnectNow: options.shouldReconnectNow,
  });

  void (disposition.triggerTeardown && options.onTransportTeardown?.(options.sessionId, options.reason));
  return dispatchMuxChannelClosedDisposition(options, readCurrentClosedChannel, disposition);
}

function handleMuxControlStatusOutcome(
  options: ResolveMuxChannelClosedOptions,
  currentSessionName: string,
  outcome: ReturnType<typeof MUX_CHANNEL_CONTROL_STATUS_CHIPS.run>,
): void {
  const flags = evalDiagSession({
    op: 'mux-channel-control-status',
    channelCurrent: outcome !== 'stale-ignore',
    queryUnavailable: outcome === 'unavailable-reconnect' || outcome === 'unavailable-noop',
    sessionMissing: outcome === 'close-missing-session',
    shouldReconnectNow: outcome === 'unavailable-reconnect' || outcome === 'present-reconnect',
  }) as {
    unavailable: boolean;
    missing: boolean;
    present: boolean;
    shouldReconnect: boolean;
  };
  void (flags.shouldReconnect && options.scheduleReconnect(options.sessionId, options.reason, true));
  void (flags.unavailable && options.runtimeDebug('session.mux.channel-closed.control-status.unavailable', {
    sessionId: options.sessionId,
    sessionName: options.sessionName,
    reconnectNow: options.shouldReconnectNow,
  }));
  void (flags.missing && options.updateSessionSync(options.sessionId, buildSessionClosedUpdates(options.reason)));
  void (flags.missing && options.emitSessionStatus(options.sessionId, 'closed', options.reason));
  void (flags.missing && options.runtimeDebug('session.mux.channel-closed.control-status.session-missing', {
    sessionId: options.sessionId,
    sessionName: currentSessionName,
  }));
  void (flags.present && options.runtimeDebug('session.mux.channel-closed.control-status.session-present', {
    sessionId: options.sessionId,
    sessionName: options.sessionName,
    controlStatus: 'session-present',
    reconnectNow: options.shouldReconnectNow,
  }));
}

async function queryMuxControlStatus(
  options: ResolveMuxChannelClosedOptions,
  readCurrentClosedChannel: { (): { sessionName?: string } | null },
): Promise<void> {
  let sessionNames: string[] | null;
  try {
    sessionNames = await options.queryTargetSessions();
  } catch (error) {
    sessionNames = null;
    options.runtimeDebug('session.mux.channel-closed.control-status.failed', {
      sessionId: options.sessionId,
      error: formatErr(error),
    });
  }
  const latestClosed = readCurrentClosedChannel();
  const currentSessionName = latestClosed?.sessionName || options.sessionName;
  const outcome = MUX_CHANNEL_CONTROL_STATUS_CHIPS.run(MUX_CHANNEL_CONTROL_STATUS_TABLE, {
    channelCurrent: Boolean(latestClosed),
    sessionNames,
    currentSessionName,
    shouldReconnectNow: options.shouldReconnectNow,
  });
  handleMuxControlStatusOutcome(options, currentSessionName, outcome);
}

function dispatchMuxChannelClosedDisposition(
  options: ResolveMuxChannelClosedOptions,
  readCurrentClosedChannel: { (): { sessionName?: string } | null },
  disposition: ReturnType<typeof MUX_CHANNEL_CLOSE_CHIPS.run>,
): void | Promise<void> {
  const byAction: Record<MuxChannelCloseAction, { (): void | Promise<void> }> = {
    'stale-ignore': function onStale() { return undefined; },
    'idle-no-body-demand': function onIdle() {
      options.updateSessionSync(
        options.sessionId,
        buildSessionIdleAfterReconnectBlockedUpdates(options.reason),
      );
      options.runtimeDebug('session.mux.channel-closed.no-body-demand', {
        sessionId: options.sessionId,
        channelId: options.channelId,
        reason: options.reason,
      });
      return undefined;
    },
    'exact-reconnect': function onExactReconnect() {
      options.scheduleReconnect(options.sessionId, options.reason, true);
      options.runtimeDebug('session.mux.channel-closed.exact', {
        sessionId: options.sessionId,
        channelId: options.channelId,
        expectedSessionIdentity: disposition.trimmedExpectedIdentity,
        reconnectNow: options.shouldReconnectNow,
      });
      return undefined;
    },
    'exact-idle': function onExactIdle() {
      options.updateSessionSync(
        options.sessionId,
        buildSessionIdleAfterReconnectBlockedUpdates(options.reason),
      );
      options.runtimeDebug('session.mux.channel-closed.exact', {
        sessionId: options.sessionId,
        channelId: options.channelId,
        expectedSessionIdentity: disposition.trimmedExpectedIdentity,
        reconnectNow: options.shouldReconnectNow,
      });
      return undefined;
    },
    'query-control-sessions': function onQuery() {
      void (disposition.markIdleBeforeControlQuery && options.updateSessionSync(
        options.sessionId,
        buildSessionIdleAfterReconnectBlockedUpdates(options.reason),
      ));
      return queryMuxControlStatus(options, readCurrentClosedChannel);
    },
  };
  return byAction[disposition.action]();
}

export interface RetireRejectedExactChannelOptions {
  sessionId: string;
  channelId: string;
  sessionName?: string;
  expectedSessionIdentity?: string;
  invalidIntent?: SessionMuxOpenIntentError;
  replySessionIdentity?: string;
  ws: BridgeTransportSocket;
  readSessionTerminalChannel: {
    (sessionId: string): {
      channelId: string;
      state: 'opening' | 'open' | 'closing' | 'closed';
    } | null;
  };
  writeSessionTerminalChannelState: {
    (sessionId: string, state: 'opening' | 'open' | 'closing' | 'closed'): unknown;
  };
  pendingSessionTransportOpenIntentsRef: MutableRefObject<
    Map<string, PendingSessionTransportOpenIntent>
  >;
  clearSessionHandshakeTimeout: { (sessionId: string): void };
  sendSocketPayload: {
    (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer): void;
  };
  onSessionTransportTeardown?: { (sessionId: string, reason?: string): void };
  updateSessionSync: { (id: string, updates: Partial<Session>): void };
  emitSessionStatus: { (sessionId: string, type: 'closed' | 'error', message?: string): void };
  runtimeDebug: { (event: string, payload?: Record<string, unknown>): void };
}

function sendExactIdentityRejectedClose(options: RetireRejectedExactChannelOptions): void {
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
      error: formatErr(error),
    });
  }
}

function retireRejectedExactChannelActive(
  options: RetireRejectedExactChannelOptions,
): void {
  options.writeSessionTerminalChannelState(options.sessionId, 'closed');
  options.clearSessionHandshakeTimeout(options.sessionId);
  deletePendingSessionTransportOpenIntent(
    options.pendingSessionTransportOpenIntentsRef.current,
    options.sessionId,
  );
  const message = evalDiagSession({
    op: 'exact-identity-rejection-message',
    invalidIntentMessage: options.invalidIntent?.message ?? null,
    replySessionIdentity: options.replySessionIdentity ?? null,
  }).message as string;
  options.onSessionTransportTeardown?.(
    options.sessionId,
    pickBool(Boolean(options.invalidIntent), message, 'terminal mux exact identity rejected'),
  );
  void (!options.invalidIntent && sendExactIdentityRejectedClose(options));
  options.updateSessionSync(options.sessionId, buildSessionClosedUpdates(message));
  options.emitSessionStatus(options.sessionId, 'closed', message);
  options.runtimeDebug('session.mux.channel-opened.exact-identity-rejected', {
    sessionId: options.sessionId,
    channelId: options.channelId,
    sessionName: options.sessionName,
    expectedSessionIdentity: options.expectedSessionIdentity,
    replySessionIdentity: options.replySessionIdentity || null,
  });
}

export function executeRetireRejectedExactChannel(options: RetireRejectedExactChannelOptions) {
  const current = options.readSessionTerminalChannel(options.sessionId);
  const isStale = !current || current.channelId !== options.channelId || current.state !== 'opening';
  callBool(
    isStale,
    function logStale() {
      options.runtimeDebug('session.mux.channel-opened.exact-identity-rejection-stale', {
        sessionId: options.sessionId,
        channelId: options.channelId,
        channelState: current?.state || null,
      });
    },
    function retire() { retireRejectedExactChannelActive(options); },
  );
}

export interface HandleTargetMuxTransportFailureOptions {
  anchorSessionId: string;
  message: string;
  retryable?: boolean;
  reconnectOptions?: { immediate?: boolean; resetAttempt?: boolean };
  failedSocket: BridgeTransportSocket;
  readSessionTargetRuntime: { (sessionId: string): { key?: string; sessionIds: string[] } | null };
  readSessionTerminalChannel: {
    (sessionId: string): { state: 'opening' | 'open' | 'closing' | 'closed' } | null;
  };
  writeSessionTerminalChannelState: {
    (sessionId: string, state: 'opening' | 'open' | 'closing' | 'closed'): unknown;
  };
  writeSessionTargetTerminalSocket: {
    (sessionId: string, socket: BridgeTransportSocket | null): unknown;
  };
  writeSessionTargetTerminalMuxReady: { (sessionId: string, ready: boolean): unknown };
  clearHeartbeat?: { (sessionId: string, heartbeatOptions?: { heartbeatKey?: string }): void };
  clearSessionHandshakeTimeout: { (sessionId: string): void };
  pendingSessionTransportOpenIntentsRef: MutableRefObject<
    Map<string, PendingSessionTransportOpenIntent>
  >;
  updateSessionSync: { (id: string, updates: Partial<Session>): void };
  scheduleReconnect: {
    (
      sessionId: string,
      message: string,
      retryable?: boolean,
      reconnectOptions?: { immediate?: boolean; resetAttempt?: boolean; force?: boolean },
    ): void;
  };
  onSessionTransportTeardown?: { (sessionId: string, reason?: string): void };
  runtimeDebug: { (event: string, payload?: Record<string, unknown>): void };
}

export function executeHandleTargetMuxTransportFailure(
  options: HandleTargetMuxTransportFailureOptions,
) {
  const targetRuntime = options.readSessionTargetRuntime(options.anchorSessionId);
  const targetSessionIds = pickBool(
    Boolean(targetRuntime?.sessionIds?.length),
    targetRuntime?.sessionIds ?? [options.anchorSessionId],
    [options.anchorSessionId],
  );

  options.failedSocket.reportFailure(options.message);
  options.writeSessionTargetTerminalMuxReady(options.anchorSessionId, false);
  options.writeSessionTargetTerminalSocket(options.anchorSessionId, null);
  const targetKey = pickBool(typeof targetRuntime?.key === 'string', targetRuntime?.key ?? '', '');
  void (targetKey && options.clearHeartbeat && options.clearHeartbeat(options.anchorSessionId, {
    heartbeatKey: buildTargetTransportHeartbeatKey(targetKey),
  }));
  void (options.failedSocket.readyState < WebSocket.CLOSING && options.failedSocket.close(4000, 'terminal mux target failed'));

  const replaySessionIds: string[] = [];
  function processSession(sessionId: string): void {
    const channel = options.readSessionTerminalChannel(sessionId);
    const pending = getPendingSessionTransportOpenIntent(
      options.pendingSessionTransportOpenIntentsRef.current,
      sessionId,
    );
    const plan = TARGET_MUX_CHANNEL_FAILURE_CHIPS.run(TARGET_MUX_CHANNEL_FAILURE_TABLE, {
      channelState: channel?.state ?? null,
      retryable: options.retryable !== false,
    });
    const flags = evalDiagSession({
      op: 'target-mux-channel-failure-plan',
      channelActive: plan !== 'cleanup-pending-only',
      retryable: plan === 'mark-reconnecting-replay',
    }) as { shouldClose: boolean; isNonRetryable: boolean; shouldReplay: boolean };
    void (pending && options.clearSessionHandshakeTimeout(sessionId));
    void (pending && deletePendingSessionTransportOpenIntent(
      options.pendingSessionTransportOpenIntentsRef.current,
      sessionId,
    ));
    options.onSessionTransportTeardown?.(sessionId, options.message);
    void (flags.shouldClose && options.writeSessionTerminalChannelState(sessionId, 'closed'));
    void (flags.isNonRetryable && options.scheduleReconnect(sessionId, options.message, false));
    void (flags.shouldReplay && options.updateSessionSync(
      sessionId,
      buildSessionReconnectingFailureUpdates(options.message, 0),
    ));
    void (flags.shouldReplay && options.writeSessionTerminalChannelState(sessionId, 'opening'));
    void (flags.shouldReplay && replaySessionIds.push(sessionId));
  }
  targetSessionIds.forEach(processSession);

  const replayAnchorSessionId = callBool<string | null>(
    replaySessionIds.length > 0,
    function pickAnchor() {
      return pickBool(
        replaySessionIds.includes(options.anchorSessionId),
        options.anchorSessionId,
        replaySessionIds[0]!,
      );
    },
    function none() { return null; },
  );
  void (replayAnchorSessionId && options.scheduleReconnect(replayAnchorSessionId, options.message, true, {
    immediate: options.reconnectOptions?.immediate === true,
    resetAttempt: options.reconnectOptions?.resetAttempt === true,
    force: true,
  }));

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
  readTargetTransportRuntime: { (targetKey: string): NetworkProbeTargetRuntimeView | null };
  writeTargetTerminalSocket: { (targetKey: string, socket: BridgeTransportSocket | null): unknown };
  writeTargetTerminalMuxReady: { (targetKey: string, ready: boolean): unknown };
  clearHeartbeat: { (sessionId: string, heartbeatOptions?: { heartbeatKey?: string }): void };
  handleAnchoredFailure: { (anchorSessionId: string): void };
  runtimeDebug: { (event: string, payload?: Record<string, unknown>): void };
}

function retireIdleTargetSocket(options: RouteTargetSocketFailureOptions): TargetSocketFailureRouteResult {
  options.failedSocket.reportFailure(options.message);
  options.writeTargetTerminalMuxReady(options.targetKey, false);
  options.writeTargetTerminalSocket(options.targetKey, null);
  options.clearHeartbeat(options.targetKey, {
    heartbeatKey: buildTargetTransportHeartbeatKey(options.targetKey),
  });
  void (options.failedSocket.readyState < WebSocket.CLOSING
    && options.failedSocket.close(4000, 'terminal mux target failed'));
  options.runtimeDebug('session.mux.target-transport-failed', {
    targetKey: options.targetKey,
    message: options.message,
    affectedSessionCount: 0,
    replaySessionIds: [],
  });
  return 'idle-retired';
}

export function executeRouteTargetSocketFailure(
  options: RouteTargetSocketFailureOptions,
): TargetSocketFailureRouteResult {
  const decision = TARGET_SOCKET_FAILURE_ROUTE_CHIPS.run(TARGET_SOCKET_FAILURE_ROUTE_TABLE, {
    targetRuntime: options.readTargetTransportRuntime(options.targetKey),
    failedSocket: options.failedSocket,
  });
  const route = evalDiagSession({
    op: 'target-socket-failure-route',
    exactSocketMatch: decision.route !== 'stale',
    hasAnchorSession: decision.route === 'anchored' && Boolean(decision.anchorSessionId),
  }).route as TargetSocketFailureRouteResult;
  const handlers: Record<TargetSocketFailureRouteResult, { (): TargetSocketFailureRouteResult }> = {
    stale: function onStale() {
      options.runtimeDebug('session.mux.target-transport-failure.stale-generation', {
        targetKey: options.targetKey,
        message: options.message,
      });
      return 'stale';
    },
    anchored: function onAnchored() {
      options.handleAnchoredFailure(decision.anchorSessionId!);
      return 'anchored';
    },
    'idle-retired': function onIdle() { return retireIdleTargetSocket(options); },
  };
  return handlers[route]();
}

export {
  MUX_CHANNEL_CLOSE_DISPOSITION_TABLE,
  MUX_CHANNEL_CONTROL_STATUS_TABLE,
  TARGET_MUX_CHANNEL_FAILURE_TABLE,
  TARGET_SOCKET_FAILURE_ROUTE_TABLE,
};
