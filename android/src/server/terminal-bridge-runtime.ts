import type { IncomingMessage } from 'http';
import type { Duplex } from 'stream';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { createRtcBridgeServer, type RtcServerTransport, type SignalMessage } from './rtc-bridge';
import type { TerminalTransportSubscriber } from './terminal-runtime';
import type { DaemonTransportConnection } from './terminal-transport-runtime';
import {
  markTransportConnectionInboundActivity,
  markTransportConnectionPong,
} from './terminal-transport-runtime';

export interface TerminalBridgeRuntimeDeps {
  requiredAuthToken: string;
  sessions: Map<string, TerminalTransportSubscriber>;
  connections: Map<string, DaemonTransportConnection>;
  wss: WebSocketServer;
  logTimePrefix: () => string;
  extractAuthToken: (rawUrl?: string) => string;
  resolveRequestOrigin: (request: IncomingMessage) => string;
  createWebSocketSessionTransport: (ws: WebSocket) => DaemonTransportConnection['transport'];
  createRtcSessionTransport: (transport: RtcServerTransport) => DaemonTransportConnection['transport'];
  createTransportConnection: (
    transport: DaemonTransportConnection['transport'],
    requestOrigin: string,
  ) => DaemonTransportConnection;
  detachSubscriberTransportOnly: (subscriber: TerminalTransportSubscriber, reason: string, transportId?: string) => void;
  refreshAdaptiveWidthLeaseHeartbeat: (subscriber: TerminalTransportSubscriber) => void;
  listMuxChannelSubscriberIds: (connection: DaemonTransportConnection) => string[];
  releaseAllMuxChannelSubscribers: (connection: DaemonTransportConnection) => string[];
  handleMessage: (connection: DaemonTransportConnection, rawData: RawData, isBinary?: boolean) => Promise<void>;
  /** 传输断开（WS close/rtc 错误/超时）时回调：停掉该连接发起的 remote-window 流 */
  handleTransportClosed?: (connection: DaemonTransportConnection) => void | Promise<void>;
}

export interface TerminalBridgeRuntime {
  rtcBridgeServer: ReturnType<typeof createRtcBridgeServer>;
  handleWebSocketConnection: (ws: WebSocket, request: IncomingMessage) => void;
  handleServerUpgrade: (request: IncomingMessage, socket: Duplex, head: Buffer) => void;
  handleRelaySignal: (
    peerId: string,
    message: SignalMessage,
    emitSignal: (message: SignalMessage) => void,
  ) => Promise<void>;
  closeRelayPeer: (peerId: string, reason: string) => void;
}

export function createTerminalBridgeRuntime(
  deps: TerminalBridgeRuntimeDeps,
): TerminalBridgeRuntime {
  const connectionAttachChains = new Map<string, Promise<void>>();
  const connectionInputChains = new Map<string, Promise<void>>();
  const connectionMessageChains = new Map<string, Promise<void>>();

  function decodeRawText(rawData: RawData) {
    return typeof rawData === 'string'
      ? rawData
      : Buffer.isBuffer(rawData)
        ? rawData.toString('utf8')
        : Array.isArray(rawData)
          ? Buffer.concat(rawData).toString('utf8')
          : Buffer.from(rawData as ArrayBuffer).toString('utf8');
  }

  function resolveMessageLane(rawData: RawData, isBinary?: boolean): 'attach' | 'input' | 'message' {
    if (isBinary) {
      return 'message';
    }
    const text = decodeRawText(rawData);
    try {
      const parsed = JSON.parse(text) as { type?: unknown };
      if (parsed.type === 'input') {
        return 'input';
      }
      if (parsed.type === 'mux-channel-message' && typeof (parsed as {
        payload?: { message?: { type?: unknown } };
      }).payload?.message?.type === 'string') {
        return (parsed as { payload: { message: { type: string } } }).payload.message.type === 'input'
          ? 'input'
          : 'message';
      }
      if (parsed.type === 'session-open' || parsed.type === 'connect' || parsed.type === 'close') {
        return 'attach';
      }
      if (parsed.type === 'mux-channel-open' || parsed.type === 'mux-channel-close') {
        return 'attach';
      }
      if (parsed.type === 'mux-channel-binary') {
        return 'message';
      }
      return 'message';
    } catch {
      return 'input';
    }
  }

  function settleConnectionChain(
    chains: Map<string, Promise<void>>,
    connectionId: string,
    chain: Promise<void>,
  ) {
    chains.set(connectionId, chain);
    chain.finally(() => {
      if (chains.get(connectionId) === chain) {
        chains.delete(connectionId);
      }
    });
  }

  function enqueueConnectionMessage(connection: DaemonTransportConnection, rawData: RawData, isBinary?: boolean) {
    const attachPrevious = connectionAttachChains.get(connection.id) || Promise.resolve();
    const inputPrevious = connectionInputChains.get(connection.id) || Promise.resolve();
    const messagePrevious = connectionMessageChains.get(connection.id) || Promise.resolve();
    const lane = resolveMessageLane(rawData, isBinary);
    const previous = lane === 'attach'
      ? Promise.all([attachPrevious, inputPrevious, messagePrevious]).then(() => undefined)
      : lane === 'input'
        ? Promise.all([attachPrevious]).then(() => undefined)
        : Promise.all([attachPrevious, messagePrevious]).then(() => undefined);
    const next = previous
      .catch(() => undefined)
      .then(() => {
        if (connection.closed) {
          return;
        }
        return deps.handleMessage(connection, rawData, isBinary);
      })
      .catch((error) => {
        console.error(
          `[${deps.logTimePrefix()}] transport ${connection.id} message handling failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
    if (lane === 'attach') {
      settleConnectionChain(connectionAttachChains, connection.id, next);
      return;
    }
    if (lane === 'input') {
      const aggregate = Promise.all([
        inputPrevious.catch(() => undefined),
        next.catch(() => undefined),
      ]).then(() => undefined);
      settleConnectionChain(connectionInputChains, connection.id, aggregate);
      return;
    }
    settleConnectionChain(connectionMessageChains, connection.id, next);
  }

  function refreshBoundAdaptiveLease(connection: DaemonTransportConnection) {
    const subscriberIds = new Set<string>();
    if (connection.boundSubscriberId) {
      subscriberIds.add(connection.boundSubscriberId);
    }
    for (const subscriberId of deps.listMuxChannelSubscriberIds(connection)) {
      subscriberIds.add(subscriberId);
    }
    for (const subscriberId of subscriberIds) {
      const subscriber = deps.sessions.get(subscriberId) || null;
      if (!subscriber) {
        continue;
      }
      deps.refreshAdaptiveWidthLeaseHeartbeat(subscriber);
    }
  }

  function detachConnectionSubscribers(connection: DaemonTransportConnection, reason: string) {
    connection.closed = true;
    const subscriberIds = new Set<string>();
    if (connection.boundSubscriberId) {
      subscriberIds.add(connection.boundSubscriberId);
    }
    for (const subscriberId of deps.listMuxChannelSubscriberIds(connection)) {
      subscriberIds.add(subscriberId);
    }
    for (const subscriberId of subscriberIds) {
      const subscriber = deps.sessions.get(subscriberId) || null;
      if (!subscriber) {
        continue;
      }
      deps.detachSubscriberTransportOnly(subscriber, reason, connection.transportId);
    }
    deps.releaseAllMuxChannelSubscribers(connection);
    let closedResult: unknown;
    try {
      closedResult = deps.handleTransportClosed?.(connection);
    } catch (error) {
      console.error(
        `[${deps.logTimePrefix()}] transport ${connection.id} cleanup failed after detach: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    if (closedResult && typeof (closedResult as Promise<void>).then === 'function') {
      void (closedResult as Promise<void>).catch((error) => {
        console.error(
          `[${deps.logTimePrefix()}] transport ${connection.id} cleanup failed after detach: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
    }
  }

  const rtcBridgeServer = createRtcBridgeServer({
    onTransportOpen: (transport) => {
      const connection = deps.createTransportConnection(
        deps.createRtcSessionTransport(transport),
        transport.requestOrigin,
      );
      console.log(`[${deps.logTimePrefix()}] rtc transport ${connection.id} created`);
      return {
        onMessage: (_transportId, data, isBinary) => {
          // mux-ping is the background keepalive: it renews physical transport
          // liveness only. It must not refresh the adaptive width lease or the
          // session attach lease, so a backgrounded client keeps its link but
          // releases every tmux mirror.
          if (!isBinary) {
            try {
              if ((JSON.parse(decodeRawText(data)) as { type?: string }).type === 'mux-ping') {
                markTransportConnectionInboundActivity(connection);
                enqueueConnectionMessage(connection, data, isBinary);
                return;
              }
            } catch {}
          }
          markTransportConnectionInboundActivity(connection);
          refreshBoundAdaptiveLease(connection);
          enqueueConnectionMessage(connection, data, isBinary);
        },
        onClose: (_transportId, reason) => {
          console.log(`[${deps.logTimePrefix()}] rtc transport ${connection.id} closed: ${reason}`);
          detachConnectionSubscribers(connection, reason);
          deps.connections.delete(connection.id);
        },
        onError: (_transportId, message) => {
          console.error(`[${deps.logTimePrefix()}] rtc transport ${connection.id} error: ${message}`);
          detachConnectionSubscribers(connection, `rtc error: ${message}`);
          deps.connections.delete(connection.id);
        },
      };
    },
  });

  function handleWebSocketConnection(ws: WebSocket, request: IncomingMessage) {
    const providedToken = deps.extractAuthToken(request.url);
    if (deps.requiredAuthToken && providedToken !== deps.requiredAuthToken) {
      ws.send(JSON.stringify({ type: 'error', payload: { message: 'Unauthorized bridge token', code: 'unauthorized' } }));
      ws.close(4001, 'unauthorized');
      console.warn(`[${deps.logTimePrefix()}] unauthorized websocket from ${request.socket.remoteAddress || 'unknown'} hasToken=${Boolean(providedToken)} tokenLen=${providedToken?.length ?? 0} path=${request.url?.split('?')[0] ?? '/'}`);
      return;
    }

    const connection = deps.createTransportConnection(
      deps.createWebSocketSessionTransport(ws),
      deps.resolveRequestOrigin(request),
    );
    console.log(
      `[${deps.logTimePrefix()}] websocket transport ${connection.id} created origin=${connection.requestOrigin} role=${connection.role}`,
    );

    ws.on('pong', () => {
      markTransportConnectionPong(connection);
    });

    ws.on('message', (rawData, isBinary) => {
      // mux-ping is the background keepalive: it renews physical transport
      // liveness only. It must not refresh the adaptive width lease or the
      // session attach lease, so a backgrounded client keeps its link but
      // releases every tmux mirror.
      if (!isBinary) {
        try {
          if ((JSON.parse(decodeRawText(rawData)) as { type?: string }).type === 'mux-ping') {
            markTransportConnectionInboundActivity(connection);
            enqueueConnectionMessage(connection, rawData, isBinary);
            return;
          }
        } catch {}
      }
      markTransportConnectionInboundActivity(connection);
      refreshBoundAdaptiveLease(connection);
      enqueueConnectionMessage(connection, rawData, isBinary);
    });

    ws.on('close', (code, rawReason) => {
      const reason = Buffer.isBuffer(rawReason) ? rawReason.toString('utf8') : String(rawReason || '');
      console.log(
        `[${deps.logTimePrefix()}] websocket transport ${connection.id} closed code=${code} reason=${reason || 'n/a'} role=${connection.role} bound=${connection.boundSubscriberId || 'none'}`,
      );
      detachConnectionSubscribers(connection, 'websocket closed');
      deps.connections.delete(connection.id);
    });

    ws.on('error', (error) => {
      console.error(`[${deps.logTimePrefix()}] websocket transport ${connection.id} error: ${error.message}`);
      detachConnectionSubscribers(connection, `websocket error: ${error.message}`);
      deps.connections.delete(connection.id);
    });
  }

  function handleServerUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
    const origin = deps.resolveRequestOrigin(request);
    const pathname = new URL(request.url || '/', origin).pathname;

    if (pathname === '/signal') {
      deps.wss.handleUpgrade(request, socket, head, (ws) => {
        const providedToken = deps.extractAuthToken(request.url);
        if (deps.requiredAuthToken && providedToken !== deps.requiredAuthToken) {
          ws.send(JSON.stringify({ type: 'rtc-error', payload: { message: 'Unauthorized bridge token' } }));
          ws.close(4001, 'unauthorized');
          return;
        }
        rtcBridgeServer.handleSignalConnection(ws, origin);
      });
      return;
    }

    if (pathname !== '/' && pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }

    deps.wss.handleUpgrade(request, socket, head, (ws) => {
      deps.wss.emit('connection', ws, request);
    });
  }

  async function handleRelaySignal(
    peerId: string,
    message: SignalMessage,
    emitSignal: (message: SignalMessage) => void,
  ) {
    await rtcBridgeServer.handleRelaySignal(peerId, 'relay-host', message, emitSignal);
  }

  function closeRelayPeer(peerId: string, reason: string) {
    rtcBridgeServer.closeRelayPeer(peerId, reason);
  }

  return {
    rtcBridgeServer,
    handleWebSocketConnection,
    handleServerUpgrade,
    handleRelaySignal,
    closeRelayPeer,
  };
}
