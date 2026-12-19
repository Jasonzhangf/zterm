import {
  buildEmptyScheduleState,
  classifyDirectTraversalHostPath,
  extractNormalizedEndpointHost,
  isBridgeAuthFailure,
  isTailscaleEndpointHost,
  formatBridgeEndpoint,
  getResolvedSessionName,
  openBridgeConnection,
  rankTraversalCandidates,
  type BridgeServerMessage,
  type BufferSyncRequestPayload,
  type PasteImagePayload,
  type RankableTraversalCandidate,
  type ScheduleJobDraft,
  type SessionScheduleState,
  type EditableHost,
  type Host,
  type HostConfigMessage,
  type BridgeTarget,
} from '@zterm/shared';
import type {
  BridgeTransportSocket,
  TraversalTargetSource,
} from '@zterm/shared/connection/traversal';
import {
  buildMacTraversalSettingsFromRelayAccount,
  readMacRelayAccount,
} from '../app/server-directory/MacRelayAccount';
import { macDiagnosticsStore } from '../app/remote-window/MacNetworkDiagnostics';
import {
  BRIDGE_DIAG_DIRECT_ENDPOINT_KIND_SET,
  dispatchMacBridgeServerMessage,
  findMatchingSiblingBridgeServer,
  isBridgeFileTransferMessageType,
  resolveMacBridgeErrorRecoveryAction,
  resolveMacBridgeHeartbeatAction,
  resolveMacBridgeInputAction,
  type PendingRemoteScreenshotRecord,
} from './bridge-transport-table';

const CLIENT_PING_INTERVAL_MS = 10000;
const CLIENT_PONG_TIMEOUT_MS = 25000;
const RECONNECT_BACKOFF_BASE_MS = 1000;
const RECONNECT_BACKOFF_MAX_MS = 15000;
const MAX_INITIAL_CONNECT_RETRIES = 1;
const MAX_RECONNECT_ATTEMPTS = 6;
const REMOTE_SCREENSHOT_TIMEOUT_MS = 30000;

const isAuthCloseFailure = isBridgeAuthFailure;
type PendingRemoteScreenshot = PendingRemoteScreenshotRecord;

export interface RemoteScreenshotRequestOptions {
  requestId: string;
  onStatus: (status: { phase: string; fileName?: string; totalBytes?: number; errorMessage?: string }) => void;
  onChunk: (chunk: { requestId: string; fileName?: string; chunkIndex: number; dataBase64: string; totalChunks: number }) => void;
  onComplete: (result: { requestId: string; fileName: string; totalBytes: number; dataBase64Parts: string[] }) => void;
  onError: (error: Error) => void;
}
export interface ActiveBridgeTargetState {
  name: string;
  bridgeHost: string;
  bridgePort: number;
  sessionName: string;
  authToken?: string;
  autoCommand?: string;
}

export interface TerminalConnectionState {
  status: 'idle' | 'connecting' | 'connected' | 'error';
  error: string;
  connectedSessionId: string;
  title: string;
  activeTarget: ActiveBridgeTargetState | null;
}

export type BridgeStreamMode = 'active' | 'idle';
export type BridgeConnectionPlaneMode = 'terminal' | 'control-only';

export interface BridgeTransportConnectOptions {
  mode?: BridgeConnectionPlaneMode;
}

export interface BridgeTransportController {
  getState: () => TerminalConnectionState;
  getScheduleState: () => SessionScheduleState;
  subscribe: (listener: () => void) => () => void;
  connect: (
    host: EditableHost | Host,
    handlers?: { onServerMessage?: (message: BridgeServerMessage) => void },
    options?: BridgeTransportConnectOptions,
  ) => void;
  disconnect: () => void;
  setActivityMode: (mode: BridgeStreamMode) => void;
  requestBufferHead: () => void;
  requestBufferSync: (payload: BufferSyncRequestPayload) => void;
  requestScheduleList: (sessionName: string) => void;
  upsertScheduleJob: (job: ScheduleJobDraft) => void;
  deleteScheduleJob: (jobId: string) => void;
  toggleScheduleJob: (jobId: string, enabled: boolean) => void;
  runScheduleJobNow: (jobId: string) => void;
  sendInput: (data: string) => void;
  pasteImage: (payload: PasteImagePayload) => boolean;
  resizeTerminal: (cols: number, rows: number) => void;
  dispose: () => void;
  requestRemoteScreenshot: (opts: RemoteScreenshotRequestOptions) => boolean;
  sendRawJson: (message: unknown) => boolean;
  onFileTransferMessage: (handler: (msg: unknown) => void) => () => void;
  onServerMessage: (handler: (msg: BridgeServerMessage) => void) => () => void;
}

const EMPTY_CONNECTION_STATE: TerminalConnectionState = {
  status: 'idle',
  error: '',
  connectedSessionId: '',
  title: '',
  activeTarget: null,
};

function normalizeTarget(host: EditableHost | Host): ActiveBridgeTargetState {
  return {
    name: host.name.trim(),
    bridgeHost: host.bridgeHost.trim(),
    bridgePort: host.bridgePort,
    sessionName: getResolvedSessionName(host),
    authToken: host.authToken?.trim() || undefined,
    autoCommand: host.autoCommand?.trim() || undefined,
  };
}

function generateOpenRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `open-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

function buildHostConfig(host: EditableHost | Host, cols = 80, rows = 24): HostConfigMessage {
  const target = normalizeTarget(host);
  return {
    openRequestId: generateOpenRequestId(),
    clientSessionId: buildBridgeTargetKey(target),
    sessionName: target.sessionName,
    cols,
    rows,
    autoCommand: target.autoCommand,
  };
}

export function buildBridgeTargetKey(host: Pick<ActiveBridgeTargetState, 'bridgeHost' | 'bridgePort' | 'sessionName' | 'name'>) {
  return [
    formatBridgeEndpoint({ bridgeHost: host.bridgeHost, bridgePort: host.bridgePort }).toLowerCase(),
    (host.sessionName?.trim() || host.name?.trim() || '').toLowerCase(),
  ].join('::');
}

export function createIdleConnectionState(): TerminalConnectionState {
  return { ...EMPTY_CONNECTION_STATE };
}

export function createBridgeTransportController(): BridgeTransportController {
  const listeners = new Set<() => void>();
  let state: TerminalConnectionState = createIdleConnectionState();
  let scheduleState: SessionScheduleState = buildEmptyScheduleState('');
  let ws: BridgeTransportSocket | null = null;
  let connectionToken = 0;
  let heartbeatId: number | null = null;
  let reconnectTimerId: number | null = null;
  let reconnectAttempts = 0;
  let hasConnectedOnce = false;
  let lastErrorNonRetryable = false;
  let isManualDisconnect = false;
  let lastConnectArgs: {
    host: EditableHost | Host;
    handlers?: { onServerMessage?: (message: BridgeServerMessage) => void };
    options?: BridgeTransportConnectOptions;
  } | null = null;
  let lastPongAt = 0;
  let viewport = { cols: 80, rows: 24 };
  let activityMode: BridgeStreamMode = 'active';
  const pendingRemoteScreenshots = new Map<string, PendingRemoteScreenshot>();
  const fileTransferHandlers = new Set<(message: BridgeServerMessage) => void>();
  const emit = () => {
    listeners.forEach((listener) => listener());
  };

  const clearRemoteScreenshotTimeout = (pending: PendingRemoteScreenshot) => {
    if (pending.timeoutId) {
      clearTimeout(pending.timeoutId);
      pending.timeoutId = null;
    }
  };

  const armRemoteScreenshotTimeout = (requestId: string) => {
    const pending = pendingRemoteScreenshots.get(requestId);
    if (!pending) return;
    clearRemoteScreenshotTimeout(pending);
    pending.timeoutId = setTimeout(() => {
      pendingRemoteScreenshots.delete(requestId);
      pending.onError(new Error('Remote screenshot timed out'));
    }, REMOTE_SCREENSHOT_TIMEOUT_MS);
  };

  const setState = (nextState: TerminalConnectionState | ((current: TerminalConnectionState) => TerminalConnectionState)) => {
    state = typeof nextState === 'function' ? nextState(state) : nextState;
    emit();
  };

  const setScheduleState = (
    nextState:
      | SessionScheduleState
      | ((current: SessionScheduleState) => SessionScheduleState),
  ) => {
    scheduleState = typeof nextState === 'function' ? nextState(scheduleState) : nextState;
    emit();
  };

  const clearHeartbeat = () => {
    if (heartbeatId) {
      window.clearInterval(heartbeatId);
      heartbeatId = null;
    }
  };

  const clearReconnectTimer = () => {
    if (reconnectTimerId) {
      window.clearTimeout(reconnectTimerId);
      reconnectTimerId = null;
    }
  };

  const closeSocket = (incrementToken = false) => {
    clearHeartbeat();
    clearReconnectTimer();
    if (incrementToken) {
      connectionToken += 1;
    }
    const socket = ws;
    ws = null;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      if (socket.readyState < WebSocket.CLOSING) {
        socket.close();
      }
    }
  };

  const detachAndCloseStaleSocket = () => {
    const socket = ws;
    ws = null;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      if (socket.readyState < WebSocket.CLOSING) {
        socket.close();
      }
    }
  };

  const sendMessage = (message: unknown) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    ws.send(JSON.stringify(message));
    return true;
  };

  const disconnect = () => {
    isManualDisconnect = true;
    lastErrorNonRetryable = false;
    lastConnectArgs = null;
    reconnectAttempts = 0;
    hasConnectedOnce = false;
    closeSocket(true);
    setScheduleState(buildEmptyScheduleState(''));
    setState(createIdleConnectionState());
  };

  const setActivityMode = (mode: BridgeStreamMode) => {
    activityMode = mode;
  };

  const connectInternal = (
    host: EditableHost | Host,
    handlers: { onServerMessage?: (message: BridgeServerMessage) => void } | undefined,
    isReconnect: boolean,
    options?: BridgeTransportConnectOptions,
  ) => {
      const planeMode: BridgeConnectionPlaneMode = options?.mode ?? 'terminal';
      const normalizedTarget = normalizeTarget(host);
      const hasRelayIdentity = Boolean(
        host.relayHostId
        || host.daemonHostId
        || (host.relayEndpointCandidates && host.relayEndpointCandidates.length > 0),
      );
      if (!normalizedTarget.bridgeHost && !hasRelayIdentity) {
        setState((current) => ({ ...current, status: 'error', error: '先填写 bridge host 再连接。' }));
        return;
      }
      if (planeMode === 'terminal' && !normalizedTarget.sessionName) {
        setState((current) => ({ ...current, status: 'error', error: '先选择一个 session 再连接。' }));
        return;
      }

      isManualDisconnect = false;
      lastErrorNonRetryable = false;
      lastConnectArgs = { host, handlers, options };
      if (!isReconnect) {
        reconnectAttempts = 0;
        hasConnectedOnce = false;
      }
      closeSocket(true);
      const token = connectionToken;

      const scheduleReconnect = (
        reason: string,
        reconnectOptions?: { immediate?: boolean; resetAttempt?: boolean },
      ) => {
        if (isManualDisconnect || lastErrorNonRetryable || !lastConnectArgs) {
          return false;
        }
        const args = lastConnectArgs;
        if (reconnectOptions?.immediate) {
          clearReconnectTimer();
          if (reconnectOptions.resetAttempt) {
            reconnectAttempts = 0;
          }
          connectInternal(args.host, args.handlers, true, args.options);
          return true;
        }
        if (reconnectTimerId !== null) {
          return false;
        }
        if (reconnectOptions?.resetAttempt) {
          reconnectAttempts = 0;
        }
        const maxAttempts = hasConnectedOnce ? MAX_RECONNECT_ATTEMPTS : MAX_INITIAL_CONNECT_RETRIES;
        if (reconnectAttempts >= maxAttempts) {
          return false;
        }
        const delay = Math.min(
          RECONNECT_BACKOFF_BASE_MS * (1 << reconnectAttempts),
          RECONNECT_BACKOFF_MAX_MS,
        );
        reconnectAttempts += 1;
        void reason;
        reconnectTimerId = window.setTimeout(() => {
          reconnectTimerId = null;
          if (token !== connectionToken || isManualDisconnect || lastErrorNonRetryable || !lastConnectArgs) {
            return;
          }
          connectInternal(args.host, args.handlers, true, args.options);
        }, delay);
        return true;
      };
      const hostConfig = buildHostConfig(host, viewport.cols, viewport.rows);
      const relayAccount = readMacRelayAccount();
      const traversalSettings = buildMacTraversalSettingsFromRelayAccount(relayAccount);
      const reachability = macDiagnosticsStore.getReachabilityByHost();
      const topology = macDiagnosticsStore.getLastFourLayerTopology();
      const diagDaemonHostId = topology?.daemonNode?.relayOnline && topology.daemonNode.hostId
        ? topology.daemonNode.hostId
        : undefined;
      const diagEndpoints = topology?.daemonNode?.advertisedEndpoints ?? [];
      const parseEndpointAddressHost = (address: string | undefined): string | undefined => {
        const normalized = extractNormalizedEndpointHost(address, false);
        return normalized || undefined;
      };
      const diagTailscaleHost = parseEndpointAddressHost(
        diagEndpoints.find((ep) => ep.kind === 'tailscale')?.address,
      );
      const savedServers = macDiagnosticsStore.getBridgeSettings()?.servers ?? [];
      const hostNameLower = (host.name ?? '').trim().toLowerCase();
      const siblingServer = findMatchingSiblingBridgeServer(savedServers, {
        daemonHostId: host.daemonHostId,
        relayHostId: host.relayHostId,
        bridgeHost: normalizedTarget.bridgeHost,
        hostNameLower,
      });
      const siblingTailscaleServer = !host.tailscaleHost && hostNameLower
        ? savedServers.find((s) =>
            s.name.trim().toLowerCase() === hostNameLower
            && isTailscaleEndpointHost(s.targetHost),
          )
        : undefined;

      const effectiveTailscaleHost =
        host.tailscaleHost
        || siblingTailscaleServer?.targetHost
        || diagTailscaleHost;
      const effectiveRelayHostId =
        host.relayHostId
        || host.daemonHostId
        || siblingServer?.relayHostId
        || diagDaemonHostId;
      const effectiveDaemonHostId =
        host.daemonHostId
        || host.relayHostId
        || siblingServer?.relayHostId
        || diagDaemonHostId;

      const directPool: Array<RankableTraversalCandidate & { host: string }> = [];
      const pushPool = (rawHost: string | undefined, path: RankableTraversalCandidate['path']) => {
        const trimmed = rawHost?.trim();
        if (!trimmed || directPool.some((c) => c.host === trimmed)) return;
        const obs = reachability.get(trimmed.toLowerCase());
        directPool.push({
          id: `${path}:${trimmed}`,
          path,
          host: trimmed,
          reachability: obs ? (obs.ok ? 'reachable' : 'unreachable') : 'unknown',
          rttMs: obs?.rttMs ?? null,
        });
      };
      if (normalizedTarget.bridgeHost) {
        pushPool(normalizedTarget.bridgeHost, classifyDirectTraversalHostPath(normalizedTarget.bridgeHost));
      }
      if (effectiveTailscaleHost) {
        pushPool(effectiveTailscaleHost, 'tailscale');
      }
      for (const ep of diagEndpoints) {
        const epHost = parseEndpointAddressHost(ep.address);
        if (epHost && BRIDGE_DIAG_DIRECT_ENDPOINT_KIND_SET.has(ep.kind)) {
          pushPool(epHost, ep.kind as RankableTraversalCandidate['path']);
        }
      }
      const rankedDirect = rankTraversalCandidates(directPool);
      const bestDirectHost = rankedDirect[0]?.host || normalizedTarget.bridgeHost;

      const bridgeTarget: BridgeTarget = {
        bridgeHost: bestDirectHost,
        bridgePort: normalizedTarget.bridgePort,
        authToken: normalizedTarget.authToken,
      };

      const traversalTarget: TraversalTargetSource = {
        bridgeHost: bestDirectHost,
        bridgePort: normalizedTarget.bridgePort,
        authToken: normalizedTarget.authToken,
        relayHostId: effectiveRelayHostId,
        daemonHostId: effectiveDaemonHostId,
        tailscaleHost: effectiveTailscaleHost,
        ipv6Host: host.ipv6Host,
        ipv4Host: host.ipv4Host,
        relayEndpointCandidates: host.relayEndpointCandidates,
        signalUrl: host.signalUrl,
        transportMode: host.transportMode || 'auto',
      };
      const useTraversal = Boolean(
        hasRelayIdentity
        || effectiveRelayHostId
        || traversalSettings
        || effectiveTailscaleHost
        || host.ipv6Host
        || host.ipv4Host
        || host.signalUrl,
      );

      setState({
        status: 'connecting',
        error: '',
        connectedSessionId: '',
        title: normalizedTarget.sessionName,
        activeTarget: normalizedTarget,
      });
      setScheduleState({
        sessionName: normalizedTarget.sessionName,
        jobs: [],
        loading: true,
      });

      ws = openBridgeConnection(bridgeTarget, hostConfig, {
        onOpen: () => {
          if (token !== connectionToken) {
            return;
          }
          clearHeartbeat();
          lastPongAt = Date.now();
          heartbeatId = window.setInterval(() => {
            if (token !== connectionToken) {
              clearHeartbeat();
              return;
            }
            const heartbeatAction = resolveMacBridgeHeartbeatAction({
              socketOpen: Boolean(ws && ws.readyState === WebSocket.OPEN),
              nowMs: Date.now(),
              lastPongAtMs: lastPongAt,
              pongTimeoutMs: CLIENT_PONG_TIMEOUT_MS,
            });
            if (heartbeatAction === 'noop') {
              return;
            }
            if (heartbeatAction === 'timeout-reconnect') {
              const timeoutReason = 'Bridge heartbeat timed out';
              clearHeartbeat();
              setScheduleState((current) => ({
                ...current,
                loading: false,
                error: timeoutReason,
              }));
              setState((current) => ({
                ...current,
                status: 'error',
                error: timeoutReason,
              }));
              detachAndCloseStaleSocket();
              scheduleReconnect(timeoutReason);
              return;
            }
            ws?.send(JSON.stringify({ type: 'ping' }));
          }, CLIENT_PING_INTERVAL_MS);
        },
        onConnected: ({ sessionId }) => {
          if (token !== connectionToken) {
            return;
          }
          hasConnectedOnce = true;
          reconnectAttempts = 0;
          lastErrorNonRetryable = false;
          lastPongAt = Date.now();
          clearReconnectTimer();
          setState((current) => ({
            ...current,
            status: 'connected',
            error: '',
            connectedSessionId: sessionId,
          }));
          if (planeMode === 'terminal') {
            sendMessage({ type: 'schedule-list', payload: { sessionName: normalizedTarget.sessionName } });
          }
        },
        onError: (message, code) => {
          if (token !== connectionToken) {
            return;
          }
          const recovery = resolveMacBridgeErrorRecoveryAction({ message, code });
          if (recovery.disposition === 'business-error') {
            return;
          }
          clearHeartbeat();
          setScheduleState((current) => ({
            ...current,
            loading: false,
            error: message,
          }));
          setState((current) => ({ ...current, status: 'error', error: message }));
          if (recovery.disposition === 'fatal-error') {
            lastErrorNonRetryable = true;
            clearReconnectTimer();
            if (recovery.closeSocket) {
              detachAndCloseStaleSocket();
            }
            return;
          }
          if (recovery.closeSocket) {
            detachAndCloseStaleSocket();
          }
          if (recovery.scheduleReconnect) {
            scheduleReconnect(message);
          }
        },
        onTitle: (title) => {
          if (token !== connectionToken) {
            return;
          }
          setState((current) => ({ ...current, title }));
        },
        onClosed: (reason, code) => {
          if (token !== connectionToken) {
            return;
          }
          clearHeartbeat();
          const closeReason = reason || 'Bridge connection closed';
          setScheduleState((current) => ({
            ...current,
            loading: false,
            error: closeReason,
          }));
          setState((current) => {
            if (current.status === 'error') {
              return current;
            }
            return {
              ...current,
              status: 'error',
              error: closeReason,
            };
          });
          if (isAuthCloseFailure(closeReason, code)) {
            lastErrorNonRetryable = true;
            clearReconnectTimer();
            return;
          }
          scheduleReconnect(closeReason);
        },
        onMessage: (message) => {
          if (token !== connectionToken) {
            return;
          }
          lastPongAt = Date.now();
          dispatchMacBridgeServerMessage(message, {
            markPongNow: () => { lastPongAt = Date.now(); },
            getScheduleState: () => scheduleState,
            setScheduleState,
            pendingRemoteScreenshots,
            armRemoteScreenshotTimeout,
            clearRemoteScreenshotTimeout,
          });
          handlers?.onServerMessage?.(message);
          for (const ftHandler of fileTransferHandlers) {
            ftHandler(message);
          }
        },
      }, {
        mode: planeMode,
        ...(useTraversal ? {
          traversal: {
            target: traversalTarget,
            settings: traversalSettings ?? { transportMode: 'auto' },
          },
        } : {}),
      });
  };

  return {
    getState: () => state,
    getScheduleState: () => scheduleState,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    connect: (host, handlers, options) => {
      connectInternal(host, handlers, false, options);
    },
    disconnect,
    setActivityMode,
    requestBufferHead: () => {
      void sendMessage({ type: 'buffer-head-request' });
    },
    requestBufferSync: (payload) => {
      void sendMessage({ type: 'buffer-sync-request', payload });
    },
    requestScheduleList: (sessionName) => {
      setScheduleState((current) => ({
        ...current,
        sessionName,
        loading: true,
        error: '',
      }));
      void sendMessage({ type: 'schedule-list', payload: { sessionName } });
    },
    upsertScheduleJob: (job) => {
      setScheduleState((current) => ({ ...current, loading: true, error: '' }));
      void sendMessage({ type: 'schedule-upsert', payload: { job } });
    },
    deleteScheduleJob: (jobId) => {
      setScheduleState((current) => ({ ...current, loading: true, error: '' }));
      void sendMessage({ type: 'schedule-delete', payload: { jobId } });
    },
    toggleScheduleJob: (jobId, enabled) => {
      setScheduleState((current) => ({ ...current, loading: true, error: '' }));
      void sendMessage({ type: 'schedule-toggle', payload: { jobId, enabled } });
    },
    runScheduleJobNow: (jobId) => {
      setScheduleState((current) => ({ ...current, loading: true, error: '' }));
      void sendMessage({ type: 'schedule-run-now', payload: { jobId } });
    },
    sendInput: (data) => {
      const action = resolveMacBridgeInputAction({
        status: state.status,
        socketOpen: Boolean(ws && ws.readyState === WebSocket.OPEN),
        hasLastConnectArgs: Boolean(lastConnectArgs),
        isNonRetryableError: lastErrorNonRetryable,
        reconnectPending: reconnectTimerId !== null,
      });
      if (action === 'send') {
        void sendMessage({ type: 'input', payload: data });
        return;
      }
      if (action === 'reconnect-now' && lastConnectArgs && !isManualDisconnect && !lastErrorNonRetryable) {
        const args = lastConnectArgs;
        clearReconnectTimer();
        reconnectAttempts = 0;
        connectInternal(args.host, args.handlers, true, args.options);
      }
    },
    pasteImage: (payload) => sendMessage({ type: 'paste-image', payload }),
    resizeTerminal: (cols, rows) => {
      if (!Number.isFinite(cols) || !Number.isFinite(rows) || cols <= 0 || rows <= 0) {
        return;
      }
      const nextViewport = { cols: Math.floor(cols), rows: Math.floor(rows) };
      if (viewport.cols === nextViewport.cols && viewport.rows === nextViewport.rows) {
        return;
      }
      viewport = nextViewport;
      void sendMessage({ type: 'resize', payload: nextViewport });
    },
    requestRemoteScreenshot: (opts) => {
      const { requestId, onStatus, onChunk, onComplete, onError } = opts;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        onError(new Error('Not connected'));
        return false;
      }
      pendingRemoteScreenshots.set(requestId, {
        fileName: `remote-screenshot-${Date.now()}.png`,
        chunks: new Map(),
        totalBytes: 0,
        phase: 'request-sent',
        timeoutId: null,
        onStatus,
        onChunk,
        onComplete,
        onError,
      });
      armRemoteScreenshotTimeout(requestId);
      onStatus({ phase: 'request-sent' });
      return sendMessage({ type: 'remote-screenshot-request', payload: { requestId } });
    },
    sendRawJson: (message: unknown) => sendMessage(message),
    onFileTransferMessage: (handler: (msg: unknown) => void) => {
      const wrappedHandler = (message: BridgeServerMessage) => {
        const t = (message as { type: string }).type;
        if (isBridgeFileTransferMessageType(t)) {
          handler(message);
        }
      };
      // Store for later use via onServerMessage
      fileTransferHandlers.add(wrappedHandler);
      return () => { fileTransferHandlers.delete(wrappedHandler); };
    },
    onServerMessage: (handler: (msg: BridgeServerMessage) => void) => {
      fileTransferHandlers.add(handler);
      return () => { fileTransferHandlers.delete(handler); };
    },
    dispose: () => {
      pendingRemoteScreenshots.forEach((pending) => {
        clearRemoteScreenshotTimeout(pending);
        pending.onError(new Error('Transport disposed'));
      });
      pendingRemoteScreenshots.clear();
      closeSocket(true);
      listeners.clear();
    },
  };
}
