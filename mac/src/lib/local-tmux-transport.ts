// @policy-table
import type {
  BridgeServerMessage,
  BufferHeadPayload,
  BufferSyncRequestPayload,
  PasteImagePayload,
  TerminalBufferPayload,
} from '@zterm/shared';

export interface LocalTmuxConnectionState {
  status: 'idle' | 'connecting' | 'connected' | 'error';
  error: string;
  connectedSessionId: string;
  title: string;
  activeTarget: { sessionName: string; title?: string } | null;
}

export type LocalTmuxActivityMode = 'active' | 'idle';

export interface LocalTmuxTransportController {
  getState: () => LocalTmuxConnectionState;
  subscribe: (listener: () => void) => () => void;
  connect: (
    target: { sessionName: string; title?: string },
    handlers?: { onServerMessage?: (message: BridgeServerMessage) => void },
  ) => void;
  disconnect: () => void;
  setActivityMode: (mode: LocalTmuxActivityMode) => void;
  requestBufferHead: () => void;
  requestBufferSync: (_payload: BufferSyncRequestPayload) => void;
  sendInput: (data: string) => void;
  pasteImage: (_payload: PasteImagePayload) => boolean;
  resizeTerminal: (cols: number, rows: number) => void;
  dispose: () => void;
}

const EMPTY_STATE: LocalTmuxConnectionState = {
  status: 'idle',
  error: '',
  connectedSessionId: '',
  title: '',
  activeTarget: null,
};

type HandledLocalTmuxServerMessageType = 'connected' | 'title' | 'closed' | 'error';

type LocalTmuxServerMessageReducerTable = {
  readonly [K in HandledLocalTmuxServerMessageType]: (
    current: LocalTmuxConnectionState,
    message: Extract<BridgeServerMessage, { type: K }>,
  ) => LocalTmuxConnectionState;
};

const RAW_LOCAL_TMUX_SERVER_MESSAGE_REDUCER_TABLE: LocalTmuxServerMessageReducerTable = {
  connected: (current, message) => ({
    ...current,
    status: 'connected',
    error: '',
    connectedSessionId: message.payload.sessionId,
  }),
  title: (current, message) => ({ ...current, title: message.payload }),
  closed: (current, message) => ({
    ...current,
    status: 'error',
    error: message.payload.reason || 'Local tmux transport closed',
  }),
  error: (current, message) => ({
    ...current,
    status: 'error',
    error: message.payload.message,
  }),
};

export const LOCAL_TMUX_SERVER_MESSAGE_REDUCER_TABLE: LocalTmuxServerMessageReducerTable = Object.freeze(
  RAW_LOCAL_TMUX_SERVER_MESSAGE_REDUCER_TABLE,
);

function createClientId() {
return (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') ? (() => {
    return `local-${crypto.randomUUID()}`;
  })() : (() => {
return `local-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
})();
}

function emitServerHead(handler: ((message: BridgeServerMessage) => void) | undefined, payload: BufferHeadPayload | null) {
  ((handler && payload) ? (() => {
    handler({ type: 'buffer-head', payload });
  })() : undefined);
}

export function createLocalTmuxTransportController(): LocalTmuxTransportController {
  const listeners = new Set<() => void>();
  let state: LocalTmuxConnectionState = { ...EMPTY_STATE };
  const clientId = createClientId();
  let viewport = { cols: 80, rows: 24 };
  let activityMode: LocalTmuxActivityMode = 'active';
  let unsubscribe: (() => void) | null = null;
  let serverMessageHandler: ((message: BridgeServerMessage) => void) | undefined;
  let lastTarget: { sessionName: string; title?: string } | null = null;
  let lastHandlers: { onServerMessage?: (message: BridgeServerMessage) => void } | undefined;

  const recordAlphaP0LocalTmuxClient = (sessionName: string) => {
const smoke = (globalThis as { __ztermAlphaSmoke?: { localTmuxClients?: unknown[] } }).__ztermAlphaSmoke;
return (!smoke || typeof smoke !== 'object') ? (() => { return; })() : (() => {
const clients = Array.isArray(smoke.localTmuxClients) ? smoke.localTmuxClients : [];
clients.push({ at: Date.now(), clientId, sessionName });
smoke.localTmuxClients = clients;
})();
};

  const emit = () => {
    listeners.forEach((listener) => listener());
  };

  const setState = (nextState: LocalTmuxConnectionState | ((current: LocalTmuxConnectionState) => LocalTmuxConnectionState)) => {
    state = typeof nextState === 'function' ? nextState(state) : nextState;
    emit();
  };

  const setErrorFromUnknown = (error: unknown) => {
    setState((current) => ({
      ...current,
      status: 'error',
      error: error instanceof Error ? error.message : String(error),
    }));
  };

  const close = () => {
    ((unsubscribe) ? (() => {
      unsubscribe();
      unsubscribe = null;
    })() : undefined);
  };

  const disconnect = () => {
    lastTarget = null;
    lastHandlers = undefined;
    close();
    void window.ztermMac.localTmux.disconnect(clientId);
    setState({ ...EMPTY_STATE });
  };

  const setActivityMode = (mode: LocalTmuxActivityMode) => {
return (activityMode === mode) ? (() => { return; })() : (() => {
activityMode = mode;
void window.ztermMac.localTmux.setActivityMode(clientId, mode);
})();
};

  const requestBufferHead = () => {
    void window.ztermMac.localTmux.requestBufferHead(clientId)
      .then((payload) => emitServerHead(serverMessageHandler, payload))
      .catch(setErrorFromUnknown);
  };

  const connectInternal = (
    target: { sessionName: string; title?: string },
    handlers?: { onServerMessage?: (message: BridgeServerMessage) => void },
  ) => {
    close();
    lastTarget = target;
    lastHandlers = handlers;
    serverMessageHandler = handlers?.onServerMessage;
    recordAlphaP0LocalTmuxClient(target.sessionName);
    setState({
      status: 'connecting',
      error: '',
      connectedSessionId: '',
      title: target.title || target.sessionName,
      activeTarget: target,
    });

    unsubscribe = window.ztermMac.localTmux.subscribe((payload) => {
return (payload.clientId !== clientId) ? (() => { return; })() : (() => {
const message = payload.message as BridgeServerMessage;
((Object.prototype.hasOwnProperty.call(LOCAL_TMUX_SERVER_MESSAGE_REDUCER_TABLE, message.type)) ? (() => {
        const reduce = LOCAL_TMUX_SERVER_MESSAGE_REDUCER_TABLE[message.type as HandledLocalTmuxServerMessageType] as (
          s: LocalTmuxConnectionState,
          m: BridgeServerMessage,
        ) => LocalTmuxConnectionState;
        setState((current) => reduce(current, message));
      })() : undefined);
serverMessageHandler?.(message);
})();
});

    void window.ztermMac.localTmux.connect({
      clientId,
      sessionName: target.sessionName,
      cols: viewport.cols,
      rows: viewport.rows,
      mode: activityMode,
    }).catch(setErrorFromUnknown);
    void window.ztermMac.localTmux.setActivityMode(clientId, activityMode);
  };

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    connect: connectInternal,
    disconnect,
    setActivityMode,
    requestBufferHead,
    requestBufferSync: (payload) => {
      void window.ztermMac.localTmux.requestBufferSync(clientId, payload)
        .then((response) => {
          ((response) ? (() => {
            serverMessageHandler?.({ type: 'buffer-sync', payload: response as TerminalBufferPayload });
          })() : undefined);
        })
        .catch(setErrorFromUnknown);
    },
    sendInput: (data) => {
return (state.status === 'error' && lastTarget) ? (() => {
        connectInternal(lastTarget, lastHandlers);
        return;
      })() : (() => {
void window.ztermMac.localTmux.sendInput(clientId, data);
})();
},
    pasteImage: () => false,
    resizeTerminal: (cols, rows) => {
return (!Number.isFinite(cols) || !Number.isFinite(rows) || cols <= 0 || rows <= 0) ? (() => { return; })() : (() => {
viewport = { cols: Math.floor(cols), rows: Math.floor(rows) };
void window.ztermMac.localTmux.resize(clientId, viewport.cols, viewport.rows);
})();
},
    dispose: () => {
      disconnect();
      listeners.clear();
    },
  };
}
