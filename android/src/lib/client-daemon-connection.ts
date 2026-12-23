// @policy-table
import type { BridgeSettings } from './bridge-settings';
import { setConnectionTaskRequired } from './connection-task';
import type { ClientMessage, Host } from './types';
import {
  classifyTerminalMuxClientMessage,
  type TerminalMuxTargetClientMessage,
  type TerminalSessionCatalog,
} from '@zterm/shared/protocol';
import type { SessionTransportResource } from './session-transport-runtime';
import { TraversalSocket } from './traversal/socket';
import type { BridgeTransportSocket, TraversalTargetSource } from './traversal/types';
import type { TraversalRouteHealthScope } from './traversal/route-health-cache';
import type { SessionTargetNetworkProbeFailure } from '../contexts/session-context-target-network-probe-runtime';

export interface ClientDaemonConnectionSocketFactoryOptions {
  overrideUrl?: string;
  autoReconnect?: boolean;
  /** Defer route-health success until the upper layer confirms mux-ready. */
  requireMuxReadyConfirmation?: boolean;
  monitorStandby?: boolean;
  /** Route-health isolation scope. Passing the client network generation here
   *  keeps WiFi/cellular/Tailscale route truth in separate buckets. */
  routeHealthScope?: TraversalRouteHealthScope;
}

export type SharedTmuxControlExecutor = (
  target: TraversalTargetSource,
  message: TerminalMuxTargetClientMessage,
) => Promise<TerminalSessionCatalog | null>;

let sharedTmuxControlExecutor: SharedTmuxControlExecutor | null = null;

export function registerSharedTmuxControlExecutor(executor: SharedTmuxControlExecutor | null) {
  sharedTmuxControlExecutor = executor;
}

export function getSharedTmuxControlExecutor(): SharedTmuxControlExecutor | null {
  return sharedTmuxControlExecutor;
}

export function createClientDaemonTraversalSocket(
  target: TraversalTargetSource,
  settings: Pick<BridgeSettings, 'signalUrl' | 'turnServerUrl' | 'turnUsername' | 'turnCredential' | 'transportMode' | 'traversalRelay'>,
  options: ClientDaemonConnectionSocketFactoryOptions = {},
) {
  return new TraversalSocket(target, settings, {
    overrideUrl: options.overrideUrl,
    autoReconnect: options.autoReconnect === true,
    requireOpenConfirmation: options.requireMuxReadyConfirmation === true,
    monitorStandby: options.monitorStandby,
    onConnectionLifetime: options.monitorStandby ? setConnectionTaskRequired : undefined,
    routeHealthScope: options.routeHealthScope,
  });
}

export interface ClientDaemonConnection {
  readSessionResource(sessionId: string): SessionTransportResource;
  readSessionSocket(sessionId: string): BridgeTransportSocket | null;
  readSessionTargetSocket?: (sessionId: string) => BridgeTransportSocket | null;
  readOpenTargetSocket(sessionId: string, purpose: string): BridgeTransportSocket;
  readOpenSessionSocket(sessionId: string, purpose: string): BridgeTransportSocket;
  isTargetTransportProbePending?: (sessionId: string, socket?: BridgeTransportSocket | null) => boolean;
  openSessionTargetTransport?: (options: ClientDaemonConnectionOpenTargetTransportOptions) => BridgeTransportSocket;
  sendSessionMessage(sessionId: string, message: ClientMessage): boolean;
  sendSessionRaw(sessionId: string, message: unknown): boolean;
  reportTargetNetworkProbeError?: (failure: SessionTargetNetworkProbeFailure) => void;
  readTargetNetworkProbeError?: () => SessionTargetNetworkProbeFailure | null;
  acknowledgeTargetNetworkProbeError?: (failure?: SessionTargetNetworkProbeFailure) => boolean;
}

export interface ClientDaemonConnectionOpenTargetTransportOptions {
  sessionId: string;
  host: Host;
  debugScope: 'connect' | 'reconnect';
  finalizeFailure: (message: string, retryable: boolean) => void;
}

export const SOCKET_READY_STATE_LABEL_TABLE: Readonly<Record<number, string>> = Object.freeze({
  0: 'connecting',
  1: 'open',
  2: 'closing',
  3: 'closed',
});

function formatSocketReadyState(ws: BridgeTransportSocket | null) {
return (!ws) ? (() => { return 'missing'; })() : (() => {
return Object.prototype.hasOwnProperty.call(SOCKET_READY_STATE_LABEL_TABLE, ws.readyState)
    ? SOCKET_READY_STATE_LABEL_TABLE[ws.readyState]!
    : `unknown:${ws.readyState}`;
})();
}

function isConnectingOrOpenSocket(ws: BridgeTransportSocket | null | undefined): ws is BridgeTransportSocket {
  return Boolean(ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING));
}

export function createClientDaemonConnection(options: {
  readSessionTransportResource: (sessionId: string) => SessionTransportResource;
  readTargetTerminalSocket?: (targetKey: string) => BridgeTransportSocket | null;
  isTargetTransportProbePending?: (targetKey: string, socket?: BridgeTransportSocket | null) => boolean;
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
  openSessionTargetTransport?: (options: ClientDaemonConnectionOpenTargetTransportOptions) => BridgeTransportSocket;
  onTargetNetworkProbeError?: (failure: SessionTargetNetworkProbeFailure) => void;
}): ClientDaemonConnection {
  let targetNetworkProbeError: SessionTargetNetworkProbeFailure | null = null;
  const readSessionResource = (sessionId: string) => options.readSessionTransportResource(sessionId);
  const readSessionSocket = (sessionId: string) => readSessionResource(sessionId).socket || null;
  const readSessionTargetSocket = (sessionId: string) => readSessionResource(sessionId).terminalSocket || null;

  const readOpenTargetSocket = (sessionId: string, purpose: string) => {
const resource = readSessionResource(sessionId);
const candidate = resource.terminalSocket
      || (resource.targetKey ? options.readTargetTerminalSocket?.(resource.targetKey) || null : null);
return (candidate && candidate.readyState === WebSocket.OPEN) ? (() => {
      return candidate;
    })() : (() => {
throw new Error(`${purpose} requires an open daemon connection (socket=${formatSocketReadyState(candidate)}, target=${resource.targetKey || 'missing'})`);
})();
};

  const readOpenSessionSocket = (sessionId: string, purpose: string) => {
const resource = readSessionResource(sessionId);
const channelState = resource.channel?.state;
const ws = channelState
      ? channelState === 'open'
        ? resource.socket
        : channelState === 'opening'
          ? resource.terminalSocket
          : null
      : resource.socket;
return (ws && ws.readyState === WebSocket.OPEN) ? (() => {
return (resource.terminalSocket && resource.terminalSocket === ws && channelState !== 'open' && channelState !== 'opening') ? (() => {
        throw new Error(`${purpose} requires an open terminal mux channel (socket=${formatSocketReadyState(ws)}, target=${resource.targetKey || 'missing'}, channel=${channelState || 'missing'})`);
      })() : (() => {
return ws;
})();
})() : (() => {
throw new Error(`${purpose} requires an open daemon connection (socket=${formatSocketReadyState(ws)}, target=${resource.targetKey || 'missing'}, channel=${channelState || 'missing'})`);
})();
};

  const sendSessionRaw = (sessionId: string, message: unknown) => {
const resource = readSessionResource(sessionId);
const msgType = typeof message === 'object' && message !== null && 'type' in message
      ? (message as { type?: unknown }).type
      : undefined;
const isTargetLane = typeof msgType === 'string'
      && classifyTerminalMuxClientMessage({ type: msgType as ClientMessage['type'] }) === 'target';
const targetCandidate = isTargetLane
      ? (
        (resource.terminalSocket && resource.terminalSocket.readyState === WebSocket.OPEN ? resource.terminalSocket : null)
        || (resource.targetKey ? options.readTargetTerminalSocket?.(resource.targetKey) || null : null)
      )
      : null;
const ws = (targetCandidate && targetCandidate.readyState === WebSocket.OPEN ? targetCandidate : null)
      || readSessionSocket(sessionId);
return (!ws || ws.readyState !== WebSocket.OPEN) ? (() => {
      return false;
    })() : (() => {
options.sendSocketPayload(sessionId, ws, JSON.stringify(message));
return true;
})();
};

  return {
    readSessionResource,
    readSessionSocket,
    readSessionTargetSocket,
    readOpenTargetSocket,
    readOpenSessionSocket,
    isTargetTransportProbePending: (sessionId, socket) => {
      const resource = readSessionResource(sessionId);
      return Boolean(
        resource.targetKey && options.isTargetTransportProbePending?.(resource.targetKey, socket),
      );
    },
    openSessionTargetTransport: (openOptions) => {
return (!options.openSessionTargetTransport) ? (() => {
        throw new Error('client.daemon_connection target transport opener is unavailable');
      })() : (() => {
const currentTargetSocket = readSessionTargetSocket(openOptions.sessionId);
return (isConnectingOrOpenSocket(currentTargetSocket)) ? (() => {
        return currentTargetSocket;
      })() : (() => {
const targetKey = readSessionResource(openOptions.sessionId).targetKey;
const targetSocket = targetKey ? options.readTargetTerminalSocket?.(targetKey) || null : null;
return (isConnectingOrOpenSocket(targetSocket)) ? (() => {
        return targetSocket;
      })() : (() => {
return options.openSessionTargetTransport(openOptions);
})();
})();
})();
},
    sendSessionRaw,
    sendSessionMessage: sendSessionRaw as ClientDaemonConnection['sendSessionMessage'],
    reportTargetNetworkProbeError: (failure) => {
      targetNetworkProbeError = failure;
      options.onTargetNetworkProbeError?.(failure);
    },
    readTargetNetworkProbeError: () => targetNetworkProbeError,
    acknowledgeTargetNetworkProbeError: (failure) => {
return (!targetNetworkProbeError || (failure && failure !== targetNetworkProbeError)) ? (() => {
        return false;
      })() : (() => {
targetNetworkProbeError = null;
return true;
})();
},
  };
}
