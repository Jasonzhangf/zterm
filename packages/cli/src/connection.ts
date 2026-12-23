// @policy-table
import type {
  AttemptFailure,
  AttemptId,
  InitialAttemptEvent,
  InitialAttemptPort,
  TraversalDiagnostics,
  TraversalTimerHandle,
} from '../../shared/src/connection/traversal/types.js';
import {
  buildTerminalMuxChannelBinary,
  buildTerminalMuxChannelMessage,
  buildTerminalMuxChannelOpen,
  buildTerminalMuxHello,
  buildTerminalMuxTargetMessage,
  classifyTerminalMuxClientFrameLane,
  isTerminalMuxServerFrame,
  type TerminalBackendKind,
  type TerminalMuxChannelClientMessage,
  type TerminalMuxClientFrame,
  type TerminalMuxServerFrame,
  type TerminalMuxTargetClientMessage,
  type TerminalSessionCapabilitiesPayload,
  type TerminalSnapshotRequestPayload,
  type TerminalSnapshotResultPayload,
} from '../../shared/src/connection/protocol.js';

export {
  SessionConnectionError,
  type SessionConnectionErrorCode,
  type SessionConnectionEvent,
  type SessionConnectionFrame,
  type SessionConnectionOptions,
  type SessionConnectionRouteContext,
  type SessionConnectionRouteOptions,
  type SessionConnectionServer,
  type SessionConnectionStage,
  type SessionConnectionState,
  type SessionConnectionTimerPort,
  type SessionConnectionTraversalFactory,
  type SessionConnectionTraversalOptions,
  type SessionConnectionTraversalSocket,
  type SessionChannel,
  type SessionListResult,
  type SessionOpenExistingInput,
  type SessionSnapshotInput,
} from './connection-types.js';
export { buildSessionConnectionRouteContext } from './connection-route.js';
export {
  CLI_ATTEMPT_FAILURE_ERROR_TABLE,
  CLI_CHANNEL_OPENED_ADMISSION_CHIPS,
  CLI_MUX_ERROR_DISPOSITION_CHIPS,
  CLI_MUX_READY_ADMISSION_CHIPS,
  CLI_TARGET_RESPONSE_SETTLE_CHIPS,
} from './operators/cli-connection-chips.js';
import {
  asNonEmptyString,
  SessionConnectionError,
  type PendingChannelOpen,
  type PendingTargetRequest,
  type SessionChannel,
  type SessionConnectionEvent,
  type SessionConnectionOptions,
  type SessionConnectionRouteContext,
  type SessionConnectionStage,
  type SessionConnectionState,
  type SessionConnectionTimerPort,
  type SessionConnectionTraversalFactory,
  type SessionConnectionTraversalSocket,
  type SessionListResult,
  type SessionOpenExistingInput,
  type SessionSnapshotInput,
} from './connection-types.js';
import {
  buildSessionConnectionRouteContext,
  decodeMessageData,
  defaultTimers,
  isSnapshotInput,
  requirePositiveTimeout,
} from './connection-route.js';
import {
  CLI_ATTEMPT_FAILURE_ERROR_TABLE,
  CLI_CHANNEL_OPENED_ADMISSION_CHIPS,
  CLI_CHANNEL_OPENED_ADMISSION_TABLE,
  CLI_MUX_ERROR_DISPOSITION_CHIPS,
  CLI_MUX_ERROR_DISPOSITION_TABLE,
  CLI_MUX_READY_ADMISSION_CHIPS,
  CLI_MUX_READY_ADMISSION_TABLE,
  CLI_TARGET_RESPONSE_SETTLE_CHIPS,
  CLI_TARGET_RESPONSE_COLD_SLOT,
  type CliAttemptFailureMapping,
} from './operators/cli-connection-chips.js';

const TERMINAL_CONNECTION_STATE_SET: ReadonlySet<SessionConnectionState> = new Set([
  'closing',
  'closed',
  'failed',
]);

export class SessionConnection {
  private readonly context: SessionConnectionRouteContext;
  private readonly traversalFactory: SessionConnectionTraversalFactory;
  private readonly clientInstanceId: string;
  private readonly requestTimeoutMs: number;
  private readonly handshakeTimeoutMs: number;
  private readonly timers: SessionConnectionTimerPort;
  private readonly eventListeners = new Set<(event: SessionConnectionEvent) => void>();
  private readonly pendingRequests = new Map<string, PendingTargetRequest>();
  private readonly pendingChannelOpens = new Map<string, PendingChannelOpen>();
  private readonly channelMap = new Map<string, SessionChannel>();
  private readonly initialAttemptPort: InitialAttemptPort;
  private readonly initialAttemptEventTable: {
    readonly [K in InitialAttemptEvent['type']]: (
      event: Extract<InitialAttemptEvent, { type: K }>,
    ) => void;
  };
  private readonly muxServerFrameTable: {
    readonly [K in TerminalMuxServerFrame['type']]: (
      attemptId: AttemptId,
      frame: Extract<TerminalMuxServerFrame, { type: K }>,
    ) => void;
  };

  private socket: SessionConnectionTraversalSocket | null = null;
  private requestSequence = 0;
  private channelSequence = 0;
  private handshakeTimer: TraversalTimerHandle | null = null;
  private currentAttemptId: AttemptId | null = null;
  private helloSendInFlight = false;
  private readyCommitted = false;
  private terminalError: SessionConnectionError | null = null;
  private readyPromise: Promise<void>;
  private resolveReady!: () => void;
  private rejectReady!: (error: SessionConnectionError) => void;
  private _state: SessionConnectionState = 'idle';

  constructor(private readonly options: SessionConnectionOptions) {
    this.clientInstanceId = asNonEmptyString(options.clientInstanceId);
    ((!this.clientInstanceId) ? (() => {
      throw new SessionConnectionError('clientInstanceId is required', {
        stage: 'socket-connect',
        code: 'invalid_context',
      });
    })() : undefined);
    this.context = buildSessionConnectionRouteContext(
      options.account,
      options.server,
      options.routeHealthScope,
      this.clientInstanceId,
      {
        rtcIceTransportPolicy: options.rtcIceTransportPolicy,
      },
    );
    this.traversalFactory = options.traversalFactory;
    this.requestTimeoutMs = requirePositiveTimeout(options.requestTimeoutMs, 10_000);
    this.handshakeTimeoutMs = requirePositiveTimeout(options.handshakeTimeoutMs, 5_000);
    this.timers = options.timers || defaultTimers;

    this.initialAttemptEventTable = {
      begin: (event) => this.handleAttemptBegin(event.attemptId),
      invalidated: (event) => this.handleAttemptInvalidated(event),
      message: (event) => this.handleAttemptMessage(event.attemptId, event.data),
      terminal: (event) => this.handleAttemptTerminal(event),
    };

    this.muxServerFrameTable = {
      'mux-ready': (attemptId, frame) => this.handleMuxReady(attemptId, frame),
      'mux-target-message': (_attemptId, frame) => this.handleTargetMessage(frame),
      'mux-channel-opened': (_attemptId, frame) => this.handleChannelOpened(frame),
      'mux-channel-message': (_attemptId, frame) => this.handleChannelMessage(frame),
      'mux-channel-closed': (_attemptId, frame) => this.handleChannelClosed(frame),
      'mux-error': (attemptId, frame) => this.handleMuxError(attemptId, frame),
      'mux-pong': () => undefined,
    };

    this.readyPromise = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    void this.readyPromise.catch(() => undefined);
    this.initialAttemptPort = {
      onEvent: (event) => this.handleInitialAttemptEvent(event),
    };
    this.start();
  }

  public get state() {
    return this._state;
  }

  public get channels(): ReadonlyMap<string, SessionChannel> {
    return this.channelMap;
  }

  public ready() {
    return this.readyPromise;
  }

  public onEvent(listener: (event: SessionConnectionEvent) => void) {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  public getDiagnostics(): TraversalDiagnostics | null {
    return this.socket?.getDiagnostics() ?? null;
  }

  public async listSessions(
    options: { backend?: TerminalBackendKind } = {},
    signal?: AbortSignal,
  ): Promise<SessionListResult> {
    await this.waitForReady('list-sessions', signal);
    const message = {
      type: 'list-sessions',
      ...(options.backend
        ? { payload: { terminalBackend: options.backend } }
        : {}),
    } as const;
    return await this.requestTarget(
      'list-sessions',
      message,
      { stage: 'list-sessions', signal },
    ) as SessionListResult;
  }

  public async createSession(
    input: { sessionName: string; cwd?: string; ttlMs?: number },
    signal?: AbortSignal,
  ): Promise<SessionListResult> {
const sessionName = asNonEmptyString(input.sessionName);
return (!sessionName) ? (() => {
      throw new SessionConnectionError('sessionName is required', {
        stage: 'create-session',
        code: 'invalid_input',
      });
    })() : (async () => {
await this.waitForReady('create-session', signal);
const message = {
      type: 'tmux-create-session' as const,
      payload: {
        sessionName,
        ...(input.cwd ? { cwd: input.cwd } : {}),
        ...(input.ttlMs !== undefined ? { ttlMs: input.ttlMs } : {}),
      },
    };
return await this.requestTarget(
      'create-session',
      message,
      { stage: 'create-session', signal },
    ) as SessionListResult;
})();
}

  public async updateSessionTtl(
    input: { sessionName: string; ttlMs?: number },
    signal?: AbortSignal,
  ): Promise<SessionListResult> {
const sessionName = asNonEmptyString(input.sessionName);
return (!sessionName) ? (() => {
      throw new SessionConnectionError('sessionName is required', {
        stage: 'update-session-ttl',
        code: 'invalid_input',
      });
    })() : (async () => {
await this.waitForReady('update-session-ttl', signal);
const message = {
      type: 'tmux-update-session-ttl' as const,
      payload: {
        sessionName,
        ...(input.ttlMs !== undefined ? { ttlMs: input.ttlMs } : {}),
      },
    };
return await this.requestTarget(
      'update-session-ttl',
      message,
      { stage: 'update-session-ttl', signal },
    ) as SessionListResult;
})();
}

  public async renameSession(
    input: { sessionName: string; nextSessionName: string },
    signal?: AbortSignal,
  ): Promise<SessionListResult> {
const sessionName = asNonEmptyString(input.sessionName);
const nextSessionName = asNonEmptyString(input.nextSessionName);
return (!sessionName || !nextSessionName) ? (() => {
      throw new SessionConnectionError('sessionName and nextSessionName are required', {
        stage: 'rename-session',
        code: 'invalid_input',
      });
    })() : (async () => {
await this.waitForReady('rename-session', signal);
const message = {
      type: 'tmux-rename-session' as const,
      payload: { sessionName, nextSessionName },
    };
return await this.requestTarget(
      'rename-session',
      message,
      { stage: 'rename-session', signal },
    ) as SessionListResult;
})();
}

  public async killSession(
    input: { sessionName: string },
    signal?: AbortSignal,
  ): Promise<SessionListResult> {
const sessionName = asNonEmptyString(input.sessionName);
return (!sessionName) ? (() => {
      throw new SessionConnectionError('sessionName is required', {
        stage: 'kill-session',
        code: 'invalid_input',
      });
    })() : (async () => {
await this.waitForReady('kill-session', signal);
const message = {
      type: 'tmux-kill-session' as const,
      payload: { sessionName },
    };
return await this.requestTarget(
      'kill-session',
      message,
      { stage: 'kill-session', signal },
    ) as SessionListResult;
})();
}

  public async readSnapshot(
    input: SessionSnapshotInput,
    signal?: AbortSignal,
  ): Promise<TerminalSnapshotResultPayload> {
return (!isSnapshotInput(input)) ? (() => {
      throw new SessionConnectionError('snapshot input is invalid', {
        stage: 'snapshot',
        code: 'invalid_input',
      });
    })() : (async () => {
await this.waitForReady('snapshot', signal);
const request: TerminalSnapshotRequestPayload = {
      version: 1,
      backend: input.backend,
      stableId: input.stableId,
      maxLines: input.maxLines,
    };
const message = {
      type: 'terminal-snapshot-request',
      payload: request,
    } as const;
return await this.requestTarget(
      'snapshot',
      message,
      {
        stage: 'snapshot',
        signal,
        expectedStableId: input.stableId,
        expectedBackend: input.backend,
      },
    ) as TerminalSnapshotResultPayload;
})();
}

  public async openExisting(
    input: SessionOpenExistingInput,
    signal?: AbortSignal,
  ): Promise<SessionChannel> {
const sessionName = asNonEmptyString(input.sessionName);
const stableId = asNonEmptyString(input.stableId);
return (!sessionName || !stableId || (input.backend !== 'tmux' && input.backend !== 'herdr')) ? (() => {
      throw new SessionConnectionError('exact existing session identity is required', {
        stage: 'channel-open',
        code: 'invalid_input',
      });
    })() : (async () => {
await this.waitForReady('channel-open', signal);
const channelId = this.nextChannelId();
const frame = buildTerminalMuxChannelOpen({
      channelId,
      sessionName,
      backend: input.backend,
      expectedSessionIdentity: stableId,
      existingOnly: true,
      cols: input.cols,
      rows: input.rows,
      widthMode: input.widthMode,
      autoCommand: input.autoCommand,
      bodySubscribed: input.bodySubscribed,
    });
const channelPromise = new Promise<SessionChannel>((resolve, reject) => {
      const pending: PendingChannelOpen = {
        channelId,
        sessionName,
        expectedStableId: stableId,
        timer: this.timers.setTimeout(() => {
          this.rejectChannelOpen(
            channelId,
            new SessionConnectionError('channel open timed out', {
              stage: 'channel-open',
              code: 'timeout',
              channelId,
            }),
            'channel_open_timeout',
          );
        }, this.requestTimeoutMs),
        signal,
        resolve,
        reject,
      };
      this.pendingChannelOpens.set(channelId, pending);
      this.attachAbort(pending.signal, () => {
        this.rejectChannelOpen(
          channelId,
          new SessionConnectionError('channel open was cancelled', {
            stage: 'channel-open',
            code: 'cancelled',
            channelId,
          }),
          'channel_open_cancelled',
        );
      }, pending);
    });
try {
      this.sendFrame(frame);
    } catch (error) {
      const pending = this.pendingChannelOpens.get(channelId);
      ((pending) ? (() => {
        this.cleanupPendingChannelOpen(channelId, pending);
        pending.reject(new SessionConnectionError('channel open send failed', {
          stage: 'channel-open',
          code: 'send_failed',
          channelId,
          cause: error,
        }));
      })() : undefined);
    }
return await channelPromise;
})();
}

  public close(reason = 'client_close') {
return (this._state === 'closed') ? (() => {
      return;
    })() : (() => {
const closeReason = asNonEmptyString(reason) || 'client_close';
this.setState('closing');
this.clearHandshakeTimer();
this.currentAttemptId = null;
const closedError = new SessionConnectionError('connection closed by client', {
      stage: 'closed',
      code: 'closed',
    });
for (const [requestId, pending] of this.pendingRequests) {
      this.cleanupPendingRequest(requestId, pending);
      pending.reject(new SessionConnectionError('connection closed by client', {
        stage: pending.stage,
        code: 'closed',
        requestId,
      }));
    }
for (const [channelId, pending] of this.pendingChannelOpens) {
      this.cleanupPendingChannelOpen(channelId, pending);
      pending.reject(new SessionConnectionError('connection closed by client', {
        stage: 'channel-open',
        code: 'closed',
        channelId,
      }));
    }
for (const channel of [...this.channelMap.values()]) {
      this.writeChannelClose(channel.id, closeReason);
      this.removeChannel(channel.id, closeReason, 'client_close');
    }
this.terminalError = closedError;
this.rejectReady(closedError);
const socket = this.socket;
this.socket = null;
((socket) ? (() => {
      socket.onclose = null;
      try {
        socket.close(1000, closeReason);
      } catch {
        // The socket may already be closed.
      }
    })() : undefined);
this.setState('closed');
this.emit({ type: 'closed', reason: closeReason });
this.eventListeners.clear();
})();
}

  private start() {
    this.setState('socket-connecting');
    let socket: SessionConnectionTraversalSocket;
    try {
      socket = this.traversalFactory.createSocket(
        this.context.target,
        this.context.settings,
        {
          autoReconnect: false,
          requireOpenConfirmation: true,
          routeHealthScope: this.context.routeHealthScope,
          candidateScope: 'bound-initial',
          initialAttemptPort: this.initialAttemptPort,
        },
      );
    } catch (error) {
      this.failConnection(new SessionConnectionError('socket creation failed', {
        stage: 'socket-connect',
        code: 'socket_error',
        cause: error,
      }), false);
      return;
    }
    this.socket = socket;
    socket.onclose = (event) => {
return (!this.readyCommitted || this._state !== 'ready') ? (() => {
        return;
      })() : (() => {
this.failConnection(new SessionConnectionError(
        'socket closed after mux readiness',
        {
          stage: 'closed',
          code: 'socket_closed',
          cause: event,
        },
      ), false);
})();
};
  }

  private handleInitialAttemptEvent(event: InitialAttemptEvent) {
return (TERMINAL_CONNECTION_STATE_SET.has(this._state)) ? (() => {
      return;
    })() : (() => {
const handler = this.initialAttemptEventTable[event.type] as (
      payload: InitialAttemptEvent,
    ) => void;
handler(event);
})();
}

  private handleAttemptBegin(attemptId: AttemptId) {
return (this.readyCommitted) ? (() => {
      return;
    })() : (() => {
this.clearHandshakeTimer();
this.currentAttemptId = attemptId;
this.setState('mux-hello');
const socket = this.socket;
return (!socket) ? (() => {
      return;
    })() : (() => {
let sent = false;
this.helloSendInFlight = true;
try {
      sent = socket.sendForAttempt(attemptId, JSON.stringify(buildTerminalMuxHello(
        this.clientInstanceId,
        this.context.device.deviceId,
      )));
    } catch (error) {
      socket.failAttempt(attemptId, {
        stage: 'mux',
        kind: 'unknown',
        cause: error,
      });
      return;
    } finally {
      this.helloSendInFlight = false;
    }
return (!sent
      || this.currentAttemptId !== attemptId
      || this.readyCommitted
      || this._state !== 'mux-hello') ? (() => {
      return;
    })() : (() => {
this.setState('awaiting-mux-ready');
this.handshakeTimer = this.timers.setTimeout(() => {
return (this.currentAttemptId !== attemptId
        || this.readyCommitted
        || this._state !== 'awaiting-mux-ready') ? (() => {
        return;
      })() : (() => {
this.handshakeTimer = null;
socket.failAttempt(attemptId, {
        stage: 'mux',
        kind: 'timeout',
        timer: 'hello',
      });
})();
}, this.handshakeTimeoutMs);
})();
})();
})();
}

  private handleAttemptInvalidated(
    event: Extract<InitialAttemptEvent, { type: 'invalidated' }>,
  ) {
return (event.attemptId !== this.currentAttemptId) ? (() => {
      return;
    })() : (() => {
const wasReady = this.readyCommitted;
this.clearHandshakeTimer();
this.currentAttemptId = null;
return (TERMINAL_CONNECTION_STATE_SET.has(this._state)) ? (() => {
      return;
    })() : (wasReady) ? (() => {
      this.failConnection(this.attemptFailureError(event.failure || {
        stage: 'mux',
        kind: 'unknown',
      }), false);
      return;
    })() : (() => {
this.setState('socket-connecting');
})();
})();
}

  private handleAttemptMessage(attemptId: AttemptId, data: string | ArrayBuffer) {
return (attemptId !== this.currentAttemptId) ? (() => {
      return;
    })() : (() => {
this.handleSocketMessage(attemptId, data);
})();
}

  private handleAttemptTerminal(
    event: Extract<InitialAttemptEvent, { type: 'terminal' }>,
  ) {
return (event.attemptId !== undefined
      && this.currentAttemptId !== null
      && event.attemptId !== this.currentAttemptId) ? (() => {
      return;
    })() : (this.readyCommitted
      && event.attemptId !== undefined
      && event.attemptId !== this.currentAttemptId) ? (() => {
      return;
    })() : (() => {
this.clearHandshakeTimer();
this.currentAttemptId = null;
this.failConnection(this.attemptFailureError(event.failure), false);
})();
}

  private handleSocketMessage(attemptId: AttemptId, data: string | ArrayBuffer) {
let value: unknown;
try {
      value = JSON.parse(decodeMessageData(data)) as unknown;
    } catch (error) {
      this.handleAttemptFailure(attemptId, {
        stage: 'mux',
        kind: 'protocol',
        code: 'invalid-json',
        cause: error,
      });
      return;
    }
return (!isTerminalMuxServerFrame(value)) ? (() => {
      this.handleAttemptFailure(attemptId, {
        stage: 'mux',
        kind: 'protocol',
        code: 'invalid-mux',
      });
      return;
    })() : (() => {
const handler = this.muxServerFrameTable[value.type] as (
      id: AttemptId,
      frame: TerminalMuxServerFrame,
    ) => void;
handler(attemptId, value);
})();
}

  private handleAttemptFailure(attemptId: AttemptId, failure: AttemptFailure) {
return (this._state === 'ready') ? (() => {
      this.failConnection(this.attemptFailureError(failure), true);
      return;
    })() : (() => {
this.socket?.failAttempt(attemptId, failure);
})();
}

  private handleMuxReady(
    attemptId: AttemptId,
    frame: Extract<TerminalMuxServerFrame, { type: 'mux-ready' }>,
  ) {
const admission = CLI_MUX_READY_ADMISSION_CHIPS.run(CLI_MUX_READY_ADMISSION_TABLE, {
      attemptId,
      currentAttemptId: this.currentAttemptId,
      readyCommitted: this.readyCommitted,
      state: this._state,
      helloSendInFlight: this.helloSendInFlight,
      expectedDaemonHostId: this.context.daemon.hostId,
      actualDaemonHostId: frame.payload.daemonHostId,
    });
return (admission === 'fail-unexpected-mux-ready') ? (() => {
      this.failConnection(new SessionConnectionError('unexpected mux-ready frame', {
        stage: this.stageForCurrentState(),
        code: 'protocol_error',
        cause: {
          stage: 'mux',
          kind: 'protocol',
          code: 'unexpected-frame',
          cause: frame,
        } satisfies AttemptFailure,
      }), true);
      return;
    })() : (admission === 'fail-daemon-binding-mismatch') ? (() => {
      this.handleAttemptFailure(attemptId, {
        stage: 'mux',
        kind: 'binding',
        expectedDaemonHostId: this.context.daemon.hostId,
        actualDaemonHostId: frame.payload.daemonHostId || '',
        cause: frame,
      });
      return;
    })() : (() => {
const socket = this.socket;
return (!socket) ? (() => {
      return;
    })() : (() => {
let confirmed = false;
try {
      confirmed = socket.confirmAttempt(attemptId);
    } catch (error) {
      socket.failAttempt(attemptId, {
        stage: 'mux',
        kind: 'unknown',
        cause: error,
      });
      return;
    }
return (!confirmed || attemptId !== this.currentAttemptId || this.readyCommitted) ? (() => {
      return;
    })() : (() => {
this.clearHandshakeTimer();
this.readyCommitted = true;
this.setState('ready');
((frame.payload.capabilities.bulkChannel) ? (() => {
      try {
        socket.enableBulkChannel?.();
      } catch (error) {
        console.warn('[SessionConnection] failed to enable zterm-bulk lane:', error);
      }
    })() : undefined);
this.resolveReady();
this.emit({
      type: 'ready',
      daemonHostId: frame.payload.daemonHostId,
      capabilities: frame.payload.capabilities,
    });
})();
})();
})();
}

  private handleTargetMessage(
    frame: Extract<TerminalMuxServerFrame, { type: 'mux-target-message' }>,
  ) {
    const requestId = asNonEmptyString(frame.payload.requestId);
    const pending = requestId ? this.pendingRequests.get(requestId) : undefined;
    for (let __policyOnce1 = (pending) ? 1 : 0; __policyOnce1-- > 0;) {
      const livePending = pending!;
      const { message } = frame.payload;
      const settlementAction = CLI_TARGET_RESPONSE_SETTLE_CHIPS.run(CLI_TARGET_RESPONSE_COLD_SLOT, {
        requestKind: livePending.kind,
        expectedStableId: livePending.expectedStableId,
        expectedBackend: livePending.expectedBackend,
        message,
      });
      this.settlePendingRequest(requestId, livePending);
      __policyT1: __policySw1: {
const __policyDisc1 = (settlementAction);
let __policyActive1 = false;
__policyActive1 = __policyActive1 || __policyDisc1 === ('reject-server-error');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
{
          ((message.type === 'error') ? (() => {
            livePending.reject(new SessionConnectionError(
              message.payload.message || 'target request failed',
              { stage: livePending.stage, code: 'server_error', requestId },
            ));
          })() : undefined);
          break __policyT1;
        }
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('resolve-catalog-sessions');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
{
          ((message.type === 'sessions') ? (() => {
            livePending.resolve(message.payload);
          })() : undefined);
          break __policyT1;
        }
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('reject-snapshot-identity-mismatch');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
{
          livePending.reject(new SessionConnectionError(
            'snapshot identity differs from the request',
            { stage: livePending.stage, code: 'identity_mismatch', requestId },
          ));
          break __policyT1;
        }
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('resolve-snapshot-result');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
{
          ((message.type === 'terminal-snapshot-result') ? (() => {
            livePending.resolve(message.payload);
          })() : undefined);
          break __policyT1;
        }
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('reject-protocol-mismatch');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
{
          livePending.reject(new SessionConnectionError(
            'target response type does not match the request',
            { stage: livePending.stage, code: 'protocol_error', requestId },
          ));
          break __policyT1;
        }
}
}
    }
    this.emit({
      type: 'target-message',
      requestId: requestId || undefined,
      message: frame.payload.message,
    });
  }

  private handleChannelOpened(
    frame: Extract<TerminalMuxServerFrame, { type: 'mux-channel-opened' }>,
  ) {
const channelId = frame.payload.channelId;
const pending = this.pendingChannelOpens.get(channelId);
const admission = CLI_CHANNEL_OPENED_ADMISSION_CHIPS.run(CLI_CHANNEL_OPENED_ADMISSION_TABLE, {
      hasPendingOpen: Boolean(pending),
      expectedSessionName: pending?.sessionName,
      expectedStableId: pending?.expectedStableId,
      actualSessionName: frame.payload.sessionName,
      actualStableId: frame.payload.stableId,
    });
return (admission === 'close-unexpected-channel' || !pending) ? (() => {
      this.writeChannelClose(channelId, 'unexpected_channel_opened');
      return;
    })() : (admission === 'reject-identity-mismatch') ? (() => {
      this.rejectChannelOpen(channelId, new SessionConnectionError(
        'opened channel identity differs from the request',
        {
          stage: 'channel-open',
          code: 'identity_mismatch',
          channelId,
        },
      ), 'session_identity_mismatch');
      return;
    })() : (() => {
this.cleanupPendingChannelOpen(channelId, pending);
const channel = this.createChannel({
      id: channelId,
      sessionName: pending.sessionName,
      stableId: pending.expectedStableId,
      capabilities: frame.payload.capabilities,
    });
this.channelMap.set(channelId, channel);
pending.resolve(channel);
this.emit({
      type: 'channel-opened',
      channelId,
      sessionName: channel.sessionName,
      stableId: channel.stableId,
      capabilities: channel.capabilities,
    });
})();
}

  private handleChannelMessage(
    frame: Extract<TerminalMuxServerFrame, { type: 'mux-channel-message' }>,
  ) {
const channelId = frame.payload.channelId;
return (!this.channelMap.has(channelId)) ? (() => {
      return;
    })() : (() => {
this.emit({
      type: 'channel-message',
      channelId,
      message: frame.payload.message,
    });
((frame.payload.message.type === 'input-ack') ? (() => {
      this.emit({
        type: 'input-ack',
        channelId,
        payload: frame.payload.message.payload,
      });
    })() : undefined);
})();
}

  private handleChannelClosed(
    frame: Extract<TerminalMuxServerFrame, { type: 'mux-channel-closed' }>,
  ) {
const channelId = frame.payload.channelId;
const pending = this.pendingChannelOpens.get(channelId);
return (pending) ? (() => {
      this.cleanupPendingChannelOpen(channelId, pending);
      pending.reject(new SessionConnectionError(frame.payload.reason, {
        stage: 'channel-open',
        code: 'channel_closed',
        serverCode: frame.payload.code,
        channelId,
      }));
      return;
    })() : (() => {
((this.channelMap.has(channelId)) ? (() => {
      this.removeChannel(channelId, frame.payload.reason, frame.payload.code);
    })() : undefined);
})();
}

  private handleMuxError(
    attemptId: AttemptId,
    frame: Extract<TerminalMuxServerFrame, { type: 'mux-error' }>,
  ) {
    const channelId = asNonEmptyString(frame.payload.channelId);
    const pending = channelId ? this.pendingChannelOpens.get(channelId) : undefined;
    const disposition = CLI_MUX_ERROR_DISPOSITION_CHIPS.run(CLI_MUX_ERROR_DISPOSITION_TABLE, {
      hasPendingChannelOpenForId: Boolean(pending),
      state: this._state,
    });

    __policySw2: {
const __policyDisc2 = (disposition);
let __policyActive2 = false;
__policyActive2 = __policyActive2 || __policyDisc2 === ('reject-pending-channel-open');
for (let __policyRun2 = __policyActive2 ? 1 : 0; __policyRun2-- > 0;) {
{
        ((channelId && pending) ? (() => {
          this.cleanupPendingChannelOpen(channelId, pending);
          pending.reject(new SessionConnectionError(frame.payload.message, {
            stage: 'channel-open',
            code: 'server_error',
            channelId,
          }));
        })() : undefined);
        return;
      }
}
__policyActive2 = __policyActive2 || __policyDisc2 === ('fail-initial-mux-attempt');
for (let __policyRun2 = __policyActive2 ? 1 : 0; __policyRun2-- > 0;) {
{
        this.handleAttemptFailure(attemptId, {
          stage: 'mux',
          kind: 'mux-rejection',
          code: asNonEmptyString(frame.payload.code) || undefined,
          cause: frame,
        });
        return;
      }
}
__policyActive2 = __policyActive2 || __policyDisc2 === ('fail-ready-connection');
for (let __policyRun2 = __policyActive2 ? 1 : 0; __policyRun2-- > 0;) {
{
        this.failConnection(new SessionConnectionError(frame.payload.message, {
          stage: this.stageForCurrentState(),
          code: 'server_error',
          serverCode: frame.payload.code,
          channelId: channelId || undefined,
        }), true);
        return;
      }
}
}
  }

  sendTargetMessage(message: TerminalMuxTargetClientMessage, requestId?: string): void {
return (this._state !== 'ready') ? (() => {
      throw this.terminalError || new SessionConnectionError('connection is not ready', {
        stage: this.stageForCurrentState(),
        code: 'closed',
      });
    })() : (() => {
this.sendFrame(buildTerminalMuxTargetMessage(message, requestId));
})();
}

  private async requestTarget(
    kind: PendingTargetRequest['kind'],
    message: TerminalMuxTargetClientMessage,
    options: {
      stage: PendingTargetRequest['stage'];
      signal?: AbortSignal;
      expectedStableId?: string;
      expectedBackend?: TerminalBackendKind;
    },
  ): Promise<SessionListResult | TerminalSnapshotResultPayload> {
return (this._state !== 'ready') ? (() => {
      throw this.terminalError || new SessionConnectionError('connection is not ready', {
        stage: options.stage,
        code: 'closed',
      });
    })() : (async () => {
const requestId = this.nextRequestId();
const frame = buildTerminalMuxTargetMessage(message, requestId);
return await new Promise<SessionListResult | TerminalSnapshotResultPayload>((resolve, reject) => {
      const pending: PendingTargetRequest = {
        kind,
        stage: options.stage,
        expectedStableId: options.expectedStableId,
        expectedBackend: options.expectedBackend,
        timer: this.timers.setTimeout(() => {
          this.rejectPendingRequest(requestId, new SessionConnectionError('target request timed out', {
            stage: options.stage,
            code: 'timeout',
            requestId,
          }));
        }, this.requestTimeoutMs),
        signal: options.signal,
        resolve,
        reject,
      };
      this.pendingRequests.set(requestId, pending);
      this.attachAbort(options.signal, () => {
        this.rejectPendingRequest(requestId, new SessionConnectionError('target request was cancelled', {
          stage: options.stage,
          code: 'cancelled',
          requestId,
        }));
      }, pending);
      try {
        this.sendFrame(frame);
      } catch (error) {
        this.settlePendingRequest(requestId, pending);
        pending.reject(new SessionConnectionError('target request send failed', {
          stage: options.stage,
          code: 'send_failed',
          requestId,
          cause: error,
        }));
      }
    });
})();
}

  private waitForReady(stage: SessionConnectionStage, signal?: AbortSignal) {
return (this._state === 'ready') ? (() => {
      return Promise.resolve();
    })() : (this.terminalError && (this._state === 'failed' || this._state === 'closed')) ? (() => {
      return Promise.reject(this.terminalError);
    })() : (() => {
return new Promise<void>((resolve, reject) => {
let settled = false;
const finish = (callback: () => void) => {
return (settled) ? (() => {
          return;
        })() : (() => {
settled = true;
signal?.removeEventListener('abort', onAbort);
callback();
})();
};
const onAbort = () => {
        finish(() => reject(new SessionConnectionError('operation cancelled before readiness', {
          stage,
          code: 'cancelled',
        })));
      };
return (signal?.aborted) ? (() => {
        onAbort();
        return;
      })() : (() => {
signal?.addEventListener('abort', onAbort, { once: true });
this.readyPromise.then(
        () => finish(resolve),
        (error: unknown) => finish(() => reject(error)),
      );
})();
});
})();
}

  private createChannel(input: {
    id: string;
    sessionName: string;
    stableId: string;
    capabilities?: TerminalSessionCapabilitiesPayload;
  }): SessionChannel {
    return {
      id: input.id,
      sessionName: input.sessionName,
      stableId: input.stableId,
      capabilities: input.capabilities,
      send: (message) => this.sendChannelMessage(input.id, message),
      sendBinary: (dataBase64) => this.sendChannelBinary(input.id, dataBase64),
      close: (reason = 'client_close') => {
return (!this.channelMap.has(input.id)) ? (() => {
          return;
        })() : (() => {
this.writeChannelClose(input.id, reason);
this.removeChannel(input.id, reason, 'client_close');
})();
},
    };
  }

  private sendChannelMessage(channelId: string, message: TerminalMuxChannelClientMessage) {
return (!this.channelMap.has(channelId)) ? (() => {
      throw new SessionConnectionError('channel is not open', {
        stage: 'channel-send',
        code: 'channel_closed',
        channelId,
      });
    })() : (() => {
let frame: TerminalMuxClientFrame;
try {
      frame = buildTerminalMuxChannelMessage(channelId, message);
    } catch (error) {
      throw new SessionConnectionError('channel message is not a session-bound message', {
        stage: 'channel-send',
        code: 'invalid_input',
        channelId,
        cause: error,
      });
    }
this.sendFrame(frame);
})();
}

  private sendChannelBinary(channelId: string, dataBase64: string) {
return (!this.channelMap.has(channelId)) ? (() => {
      throw new SessionConnectionError('channel is not open', {
        stage: 'channel-send',
        code: 'channel_closed',
        channelId,
      });
    })() : (() => {
this.sendFrame(buildTerminalMuxChannelBinary(channelId, dataBase64));
})();
}

  private sendFrame(frame: TerminalMuxClientFrame) {
const stage: SessionConnectionStage =
      frame.type === 'mux-channel-message' || frame.type === 'mux-channel-binary'
        ? 'channel-send'
        : 'socket-connect';
return (!this.socket || this._state === 'closed' || this._state === 'closing') ? (() => {
      throw new SessionConnectionError('transport is not writable', {
        stage,
        code: 'send_failed',
      });
    })() : (() => {
try {
      this.socket.send(JSON.stringify(frame), classifyTerminalMuxClientFrameLane(frame));
    } catch (error) {
      throw new SessionConnectionError('transport write failed', {
        stage,
        code: 'send_failed',
        cause: error,
      });
    }
})();
}

  private writeChannelClose(channelId: string, reason: string) {
return (!this.socket || this._state === 'closed') ? (() => {
      return;
    })() : (() => {
try {
      this.socket.send(JSON.stringify({
        type: 'mux-channel-close',
        payload: { channelId, reason },
      } satisfies TerminalMuxClientFrame));
    } catch {
      // Channel release continues even if the physical socket already closed.
    }
})();
}

  private removeChannel(channelId: string, reason: string, code?: string) {
return (!this.channelMap.delete(channelId)) ? (() => {
      return;
    })() : (() => {
this.emit({ type: 'channel-closed', channelId, reason, code });
})();
}

  private rejectPendingRequest(requestId: string, error: SessionConnectionError) {
const pending = this.pendingRequests.get(requestId);
return (!pending) ? (() => {
      return;
    })() : (() => {
this.settlePendingRequest(requestId, pending);
pending.reject(error);
})();
}

  private settlePendingRequest(requestId: string, pending: PendingTargetRequest) {
    this.cleanupPendingRequest(requestId, pending);
  }

  private cleanupPendingRequest(requestId: string, pending: PendingTargetRequest) {
    this.pendingRequests.delete(requestId);
    this.timers.clearTimeout(pending.timer);
    this.detachAbort(pending.signal, pending.abortListener);
  }

  private rejectChannelOpen(channelId: string, error: SessionConnectionError, closeReason: string) {
const pending = this.pendingChannelOpens.get(channelId);
return (!pending) ? (() => {
      return;
    })() : (() => {
this.cleanupPendingChannelOpen(channelId, pending);
this.writeChannelClose(channelId, closeReason);
pending.reject(error);
})();
}

  private cleanupPendingChannelOpen(channelId: string, pending: PendingChannelOpen) {
    this.pendingChannelOpens.delete(channelId);
    this.timers.clearTimeout(pending.timer);
    this.detachAbort(pending.signal, pending.abortListener);
  }

  private attachAbort<T extends PendingTargetRequest | PendingChannelOpen>(
    signal: AbortSignal | undefined,
    listener: () => void,
    pending: T,
  ) {
return (!signal) ? (() => {
      return;
    })() : (signal.aborted) ? (() => {
      listener();
      return;
    })() : (() => {
const abortListener = () => listener();
pending.abortListener = abortListener;
signal.addEventListener('abort', abortListener, { once: true });
})();
}

  private detachAbort(signal: AbortSignal | undefined, listener: (() => void) | undefined) {
    ((signal && listener) ? (() => {
      signal.removeEventListener('abort', listener);
    })() : undefined);
  }

  private attemptFailureError(failure: AttemptFailure) {
    const stage: SessionConnectionStage = this._state === 'ready'
      ? 'closed'
      : failure.stage === 'mux'
        ? 'mux-ready'
        : 'socket-connect';
    const resolver = CLI_ATTEMPT_FAILURE_ERROR_TABLE[failure.kind] as (
      payload: AttemptFailure,
    ) => CliAttemptFailureMapping;
    const { code, serverCode } = resolver(failure);
    return new SessionConnectionError('initial traversal attempt failed', {
      stage,
      code,
      serverCode,
      cause: failure,
    });
  }

  private failConnection(error: SessionConnectionError, closeSocket: boolean) {
return (this._state === 'closed' || this._state === 'failed') ? (() => {
      return;
    })() : (() => {
this.clearHandshakeTimer();
this.terminalError = error;
this.setState('failed');
for (const [requestId, pending] of this.pendingRequests) {
      this.cleanupPendingRequest(requestId, pending);
      pending.reject(new SessionConnectionError('connection failed', {
        stage: pending.stage,
        code: error.code,
        serverCode: error.serverCode,
        requestId,
        cause: error,
      }));
    }
for (const [channelId, pending] of this.pendingChannelOpens) {
      this.cleanupPendingChannelOpen(channelId, pending);
      pending.reject(new SessionConnectionError('connection failed during channel open', {
        stage: 'channel-open',
        code: error.code,
        serverCode: error.serverCode,
        channelId,
        cause: error,
      }));
    }
for (const channelId of [...this.channelMap.keys()]) {
      this.removeChannel(channelId, error.message, error.code);
    }
this.rejectReady(error);
this.emit({ type: 'error', error });
((closeSocket) ? (() => {
      const socket = this.socket;
      this.socket = null;
      ((socket) ? (() => {
        socket.onclose = null;
      })() : undefined);
      try {
        socket?.close(1000, error.code);
      } catch {
        // Preserve the first protocol or transport error.
      }
    })() : undefined);
})();
}

  private stageForCurrentState(): SessionConnectionStage {
return (this._state === 'ready') ? (() => {
      return 'closed' as SessionConnectionStage;
    })() : (this._state === 'awaiting-mux-ready' || this._state === 'mux-hello') ? (() => {
      return 'mux-ready' as SessionConnectionStage;
    })() : (() => {
return 'socket-connect' as SessionConnectionStage;
})();
}

  private clearHandshakeTimer() {
return (this.handshakeTimer === null) ? (() => {
      return;
    })() : (() => {
this.timers.clearTimeout(this.handshakeTimer);
this.handshakeTimer = null;
})();
}

  private nextRequestId() {
    this.requestSequence += 1;
    return `cli-${this.clientInstanceId}-request-${this.requestSequence}`;
  }

  private nextChannelId() {
    this.channelSequence += 1;
    return `cli-${this.clientInstanceId}-channel-${this.channelSequence}`;
  }

  private setState(state: SessionConnectionState) {
return (this._state === state) ? (() => {
      return;
    })() : (() => {
this._state = state;
this.emit({ type: 'state', state });
})();
}

  private emit(event: SessionConnectionEvent) {
    for (const listener of [...this.eventListeners]) {
      listener(event);
    }
  }
}
