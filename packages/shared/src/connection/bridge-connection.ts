import { buildBridgeUrlFromTarget } from './bridge-url';
import {
  buildMuxChannelOpenFrame,
  buildMuxHelloFrame,
  unwrapMuxServerFrame,
  wrapMuxOutboundJson,
} from './mux-framing';
import { buildTerminalMuxTargetMessage, isTerminalBackendKind, type HostConfigMessage, type BridgeServerMessage } from './protocol';
import type { TerminalSessionBackendKind } from './terminal-session-protocol';
import type { BridgeTarget } from './tmux-sessions';
import { createBrowserTraversalPlatform } from './traversal/browser-platform';
import { TraversalSocket } from './traversal/socket';
import type {
  BridgeTransportSocket,
  TraversalSettingsSource,
  TraversalTargetSource,
} from './traversal/types';

export interface BridgeConnectionHandlers {
  onOpen?: () => void;
  onConnected?: (payload: { sessionId: string; daemonHostId?: string }) => void;
  onError?: (message: string, code?: string) => void;
  onTitle?: (title: string) => void;
  onClosed?: (reason: string, code?: number) => void;
  onMessage?: (message: BridgeServerMessage) => void;
}

export interface BridgeConnectionOptions {
  /**
   * Connection plane mode:
   * - `'terminal'` (default): negotiates transport (`mux-hello`/`mux-ready`) and opens a TUI channel (`mux-channel-open`).
   * - `'control-only'`: negotiates transport (`mux-hello`/`mux-ready`) only; emits `onConnected` immediately
   *   for host control plane, remote streaming, and operations without touching tmux or TUI channels.
   */
  mode?: 'terminal' | 'control-only';
  existingSession?: {
    identity?: BridgeSessionIdentity;
    onResolved?: (identity: BridgeSessionIdentity) => void;
  };
  traversal?: {
    target: TraversalTargetSource;
    settings: TraversalSettingsSource;
  };
}

export interface BridgeSessionIdentity {
  backend: TerminalSessionBackendKind;
  stableId: string;
}

function isAuthErrorMessage(reason: string, code?: string): boolean {
  const lower = `${reason} ${code ?? ''}`.toLowerCase();
  return lower.includes('unauthorized')
    || lower.includes('forbidden')
    || lower.includes('invalid token')
    || lower.includes('4001')
    || lower.includes('4401');
}

function shouldUseTraversalSocket(options: BridgeConnectionOptions): boolean {
  const traversal = options.traversal;
  if (!traversal) return false;
  const { target, settings } = traversal;
  return Boolean(
    (target.relayEndpointCandidates && target.relayEndpointCandidates.length > 0)
    || target.relayHostId
    || target.daemonHostId
    || target.tailscaleHost
    || target.ipv6Host
    || target.ipv4Host
    || target.signalUrl
    || settings.signalUrl
    || settings.traversalRelay?.wsClientUrl
    || settings.traversalRelay?.relayBaseUrl,
  );
}

/**
 * Open a bridge connection to the daemon using the unified v1 mux protocol:
 *   1. On socket open -> send `mux-hello`
 *   2. On receiving `mux-ready` -> confirm the route and open the channel,
 *      resolving the existing session on this transport when requested.
 *   3. Outbound business JSON sent via `ws.send` is wrapped automatically into
 *      `mux-ping`, `mux-target-message`, or `mux-channel-message`.
 */
export function openBridgeConnection(
  target: BridgeTarget,
  hostConfig: HostConfigMessage,
  handlers: BridgeConnectionHandlers = {},
  options: BridgeConnectionOptions = {},
  overrideUrl?: string,
): BridgeTransportSocket {
  const useTraversal = shouldUseTraversalSocket(options);
  const traversalSocket = useTraversal && options.traversal
    ? new TraversalSocket(options.traversal.target, options.traversal.settings, {
        platform: createBrowserTraversalPlatform(),
        overrideUrl,
        autoReconnect: false,
        requireOpenConfirmation: true,
      })
    : null;
  const ws: BridgeTransportSocket = traversalSocket
    ?? (new WebSocket(buildBridgeUrlFromTarget(target, overrideUrl)) as unknown as BridgeTransportSocket);
  const channelId = `mac-ch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const rawSend = ws.send.bind(ws);
  const sessionName = hostConfig.sessionName || 'main';
  const existingSession = options.existingSession;
  const catalogRequestId = `${channelId}:catalog`;
  let catalogTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingIdentity: string | undefined;
  let ready = false;

  const openChannel = (backend?: TerminalSessionBackendKind, stableId?: string) => {
    pendingIdentity = stableId;
    rawSend(buildMuxChannelOpenFrame({
      channelId,
      sessionName,
      backend,
      expectedSessionIdentity: stableId,
      existingOnly: existingSession ? true : undefined,
      cols: hostConfig.cols || 80,
      rows: hostConfig.rows || 24,
      widthMode: hostConfig.widthMode || 'mirror-fixed',
      bodySubscribed: true,
    }));
  };
  const clearCatalogWait = () => {
    clearTimeout(catalogTimer);
    catalogTimer = undefined;
  };
  const rejectBinding = (message: string, code = 'session_catalog_failed') => {
    clearCatalogWait();
    handlers.onError?.(message, code);
    if (ws.readyState < WebSocket.CLOSING) ws.close(1000, 'Session binding failed');
  };
  const rejectUnconfirmedIdentity = () => {
    rejectBinding(`The daemon did not confirm the original session: ${sessionName}`, 'session_identity_mismatch');
  };
  const openFromCatalog = (message: BridgeServerMessage) => {
    clearCatalogWait();
    if (message.type === 'error') {
      rejectBinding(message.payload.message);
      return;
    }
    if (message.type !== 'sessions' || !message.payload) {
      rejectBinding('Invalid daemon session catalog response');
      return;
    }
    const { sessions, sessionCatalog } = message.payload;
    if (sessionCatalog === undefined) {
      if (Array.isArray(sessions) && sessions.includes(sessionName)) openChannel();
      else rejectBinding(`Session not found: ${sessionName}`);
      return;
    }
    if (!Array.isArray(sessionCatalog)) {
      rejectBinding('Invalid daemon session catalog response');
      return;
    }
    const matches = sessionCatalog.filter((entry) => entry?.name === sessionName);
    const [entry] = matches;
    if (!entry || matches.length !== 1) {
      rejectBinding(entry ? `Ambiguous session: ${sessionName}` : `Session not found: ${sessionName}`);
      return;
    }
    const stableId = typeof entry.stableId === 'string' ? entry.stableId.trim() : '';
    if (!stableId || !isTerminalBackendKind(entry.backend)) {
      rejectBinding(`Incomplete session identity: ${sessionName}`);
      return;
    }
    existingSession?.onResolved?.({ backend: entry.backend, stableId });
    openChannel(entry.backend, stableId);
  };

  ws.send = ((data: string | ArrayBuffer) => {
    if (typeof data === 'string') {
      rawSend(wrapMuxOutboundJson(data, channelId));
      return;
    }
    rawSend(data);
  }) as BridgeTransportSocket['send'];

  const dispatchInner = (message: BridgeServerMessage) => {
    handlers.onMessage?.(message);
    switch (message.type) {
      case 'connected':
        handlers.onConnected?.((message as { type: 'connected'; payload: { sessionId: string; daemonHostId?: string } }).payload);
        break;
      case 'error': {
        const errPayload = (message as { type: 'error'; payload: { message: string; code?: string } }).payload;
        if (traversalSocket && isAuthErrorMessage(errPayload.message, errPayload.code)) {
          traversalSocket.reportFailure(errPayload.message, { authFailure: true });
        }
        handlers.onError?.(errPayload.message, errPayload.code);
        break;
      }
      case 'title':
        handlers.onTitle?.((message as { type: 'title'; payload: string }).payload);
        break;
      case 'closed':
        handlers.onClosed?.((message as { type: 'closed'; payload: { reason: string } }).payload.reason);
        break;
      default:
        break;
    }
  };

  ws.onopen = () => {
    handlers.onOpen?.();
    rawSend(buildMuxHelloFrame(`mac-${Date.now()}`));
  };

  ws.onmessage = (event) => {
    if (existingSession && ws.readyState >= WebSocket.CLOSING) return;
    const frame = unwrapMuxServerFrame(String(event.data));
    switch (frame.kind) {
      case 'ready':
        if (ready) break;
        ready = true;
        traversalSocket?.confirmTransportReady();
        if (options.mode === 'control-only') {
          handlers.onConnected?.({
            sessionId: 'control',
            ...(frame.daemonHostId ? { daemonHostId: frame.daemonHostId } : {}),
          });
          break;
        }
        if (existingSession && !existingSession.identity) {
          try {
            catalogTimer = setTimeout(() => rejectBinding('Timed out waiting for the daemon session catalog'), 10_000);
            rawSend(JSON.stringify(buildTerminalMuxTargetMessage({ type: 'list-sessions' }, catalogRequestId)));
          } catch (error) {
            rejectBinding(error instanceof Error ? error.message : String(error), 'websocket_connection_error');
          }
        } else {
          openChannel(existingSession?.identity?.backend, existingSession?.identity?.stableId);
        }
        break;
      case 'pong':
        handlers.onMessage?.({ type: 'pong', payload: frame.payload } as unknown as BridgeServerMessage);
        break;
      case 'opened':
        if (frame.channelId === channelId && pendingIdentity !== undefined) {
          if (frame.stableId === pendingIdentity) pendingIdentity = undefined;
          else rejectUnconfirmedIdentity();
        }
        break;
      case 'message':
        if (catalogTimer !== undefined) {
          if (frame.requestId === catalogRequestId) openFromCatalog(frame.message);
        } else if (pendingIdentity !== undefined) {
          if (frame.message.type === 'connected') rejectUnconfirmedIdentity();
        } else {
          dispatchInner(frame.message);
        }
        break;
      case 'error':
        if (existingSession && frame.code === 'session_identity_mismatch') {
          rejectBinding(frame.reason, frame.code);
          break;
        }
        if (traversalSocket && isAuthErrorMessage(frame.reason, frame.code)) {
          traversalSocket.reportFailure(frame.reason, { authFailure: true });
        }
        handlers.onError?.(frame.reason, frame.code);
        break;
      case 'ignore':
        break;
    }
  };

  ws.onerror = () => {
    if (catalogTimer !== undefined) {
      rejectBinding('WebSocket error while resolving the daemon session catalog', 'websocket_connection_error');
    } else {
      handlers.onError?.('WebSocket error while connecting');
    }
  };

  ws.onclose = (event) => {
    clearCatalogWait();
    handlers.onClosed?.(event?.reason || 'Bridge connection closed', event?.code);
  };

  return ws;
}
