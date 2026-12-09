import type {
  RemoteWindowStreamIceCandidate,
  RemoteWindowInputEventPayload,
  RemoteWindowStreamStatusPayload,
  RemoteWindowStreamQualityRequestPayload,
  RemoteWindowStreamQualityResultPayload,
  RemoteWindowStreamStartedPayload,
  RemoteWindowStreamStartedOfferV2Payload,
  RemoteWindowStreamAnswerV2Payload,
  RemoteWindowStreamPurpose,
  RemoteWindowStreamTargetManifest,
  RemoteWindowVideoProfile,
  Session,
  RemoteWindowStreamTargetsResponsePayload,
  RemoteWindowBrowserUserAgent,
  RemoteWindowBrowserUserAgentResultPayload,
  RemoteWindowCloseResultPayload,
  RemoteWindowStopOutcome,
} from '../lib/types';
import type { BridgeTransportSocket } from '../lib/traversal/types';
import type { BridgeSettings } from '../lib/bridge-settings';
import { buildTraversalPlan } from '../lib/traversal/config';
import type { RemoteWindowReceiverStartResult } from '../lib/remote-window-receiver-runtime';
import type { ClientDaemonConnection } from '../lib/client-daemon-connection';
import { projectRemoteWindowCleanupResult } from '../lib/remote-window-message-runtime';

interface RemoteWindowCatalogMessageRuntimeLike {
  requestTargets: (
    sessionId: string,
    options: {
      ws: BridgeTransportSocket;
      request?: { includeAppWindows?: boolean; includeIterm2?: boolean };
      sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
    },
  ) => Promise<RemoteWindowStreamTargetsResponsePayload>;
}

interface RemoteWindowStreamMessageRuntimeLike extends RemoteWindowCatalogMessageRuntimeLike {
  requestStreamStart: (...args: any[]) => Promise<RemoteWindowStreamStartedPayload | RemoteWindowStreamStartedOfferV2Payload>;
  sendStreamAnswerV2?: (
    sessionId: string,
    options: {
      ws: BridgeTransportSocket;
      payload: RemoteWindowStreamAnswerV2Payload;
      sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
    },
  ) => void;
  sendStreamQuality: (
    sessionId: string,
    options: {
      ws: BridgeTransportSocket;
      payload: Omit<RemoteWindowStreamQualityRequestPayload, 'requestId'>;
      sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
    },
  ) => Promise<RemoteWindowStreamQualityResultPayload>;
  sendStreamUpdateFocus: (
    sessionId: string,
    options: {
      ws: BridgeTransportSocket;
      streamId: string;
      revision?: number;
      target: RemoteWindowStreamTargetManifest;
      sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
    },
  ) => void;
  sendStreamIceCandidate: (
    sessionId: string,
    options: {
      ws: BridgeTransportSocket;
      streamId: string;
      requestId?: string;
      purpose?: RemoteWindowStreamPurpose;
      candidate: RemoteWindowStreamIceCandidate;
      sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
    },
  ) => void;
  stopStream: (
    sessionId: string,
    options: {
      ws: BridgeTransportSocket;
      streamId: string;
      purpose?: RemoteWindowStreamPurpose;
      sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
    },
  ) => Promise<RemoteWindowStreamStatusPayload>;
  requestStreamClose: (
    sessionId: string,
    options: {
      ws: BridgeTransportSocket;
      streamId: string;
      targetId: string;
      sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
    },
  ) => Promise<RemoteWindowCloseResultPayload>;
  sendInputEvent: (
    sessionId: string,
    options: {
      ws: BridgeTransportSocket;
      payload: Omit<RemoteWindowInputEventPayload, 'requestId'>;
      sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
    },
  ) => string;
  sendBrowserUserAgent?: (
    sessionId: string,
    options: {
      ws: BridgeTransportSocket;
      target: RemoteWindowStreamTargetManifest;
      userAgent: RemoteWindowBrowserUserAgent;
      sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
    },
  ) => Promise<RemoteWindowBrowserUserAgentResultPayload>;
  sendWindowResizeEvent?: (
    sessionId: string,
    options: {
      ws: BridgeTransportSocket;
      payload: Omit<RemoteWindowInputEventPayload, 'requestId'>;
      sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
    },
  ) => string;
}

interface RemoteWindowReceiverRuntimeLike {
  startStream: (options: {
    streamId: string;
    purpose?: RemoteWindowStreamPurpose;
    target: RemoteWindowStreamTargetManifest;
    iceServers?: RTCIceServer[];
    iceTransportPolicy?: 'all' | 'relay';
    sendIceCandidate: (candidate: RemoteWindowStreamIceCandidate, requestId?: string) => void;
    startRemote: (offer: { type: 'offer'; sdp: string }) => Promise<RemoteWindowStreamStartedPayload | RemoteWindowStreamStartedOfferV2Payload>;
    protocolVersion?: 1 | 2;
    sendAnswer?: (answer: RemoteWindowStreamAnswerV2Payload) => void | Promise<void>;
  }) => Promise<RemoteWindowReceiverStartResult>;
  stopStream: (streamId: string) => boolean;
  sendStreamInput?: (
    streamId: string,
    envelope: unknown,
    lane?: 'reliable' | 'continuous',
  ) => boolean;
}

// Catalog transport readiness: the daemon may have already accepted the
// physical mux channel request (`channel.state === 'opening'`) before the
// picker issues its `remote-window-targets-request`. Rather than failing the
// catalog call with `socket=missing` and forcing the picker to wait for the
// paste-style timeout, the runtime waits for the channel + mux ready owner to
// publish an open session socket within a bounded budget. The picker still
// surfaces the explicit `requires an open daemon connection` error if the
// transport cannot become ready in time.
export const REMOTE_WINDOW_CATALOG_OPEN_WAIT_TIMEOUT_MS = 8_000;
export const REMOTE_WINDOW_CATALOG_OPEN_WAIT_INTERVAL_MS = 50;
export const REMOTE_WINDOW_STREAM_OPEN_WAIT_TIMEOUT_MS = 10_000;

function wrapRemoteWindowTargetPayload(
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void,
) {
  return (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => {
    if (typeof data === 'string') {
      try {
        const parsed = JSON.parse(data) as { type?: string };
        if (parsed && typeof parsed.type === 'string' && !parsed.type.startsWith('mux-')) {
          sendSocketPayload(
            sessionId,
            ws,
            JSON.stringify({
              type: 'mux-target-message',
              payload: { message: parsed },
            }),
          );
          return;
        }
      } catch {
        // Fall through to raw send if payload is not JSON.
      }
    }
    sendSocketPayload(sessionId, ws, data);
  };
}

function resolveRemoteWindowTransport(options: {
  sessionId: string;
  sessions: Session[];
  daemonConnection: ClientDaemonConnection;
  operationLabel: 'catalog' | 'stream';
}) {
  const targetSessionId = options.sessionId.trim();
  const session = options.sessions.find((item) => item.id === targetSessionId) || null;
  if (!session) {
    throw new Error(`Remote window ${options.operationLabel} session no longer exists`);
  }
  return options.daemonConnection.readOpenTargetSocket(
    targetSessionId,
    `Remote window ${options.operationLabel}`,
  );
}

function isRemoteWindowCatalogTransportAwaitable(
  resource: ReturnType<ClientDaemonConnection['readSessionResource']> | null | undefined,
): boolean {
  if (!resource) {
    return false;
  }
  if (resource.terminalSocket) {
    return resource.terminalSocket.readyState === 0;
  }
  return Boolean(resource.socket && resource.socket.readyState === 0);
}

function defaultRemoteWindowCatalogSleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    globalThis.setTimeout(resolve, ms);
  });
}

async function awaitRemoteWindowTransport(options: {
  sessionId: string;
  sessions: Session[];
  daemonConnection: ClientDaemonConnection;
  operationLabel: 'catalog' | 'stream';
  timeoutMs?: number;
  pollIntervalMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<BridgeTransportSocket> {
  const targetSessionId = options.sessionId.trim();
  if (!targetSessionId) {
    throw new Error(`No target session for remote window ${options.operationLabel}`);
  }
  const session = options.sessions.find((item) => item.id === targetSessionId) || null;
  if (!session) {
    throw new Error(`Remote window ${options.operationLabel} session no longer exists`);
  }
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? defaultRemoteWindowCatalogSleep;
  const defaultTimeout = options.operationLabel === 'stream'
    ? REMOTE_WINDOW_STREAM_OPEN_WAIT_TIMEOUT_MS
    : REMOTE_WINDOW_CATALOG_OPEN_WAIT_TIMEOUT_MS;
  const timeoutMs = Math.max(0, options.timeoutMs ?? defaultTimeout);
  const pollIntervalMs = Math.max(
    1,
    Math.floor(options.pollIntervalMs ?? REMOTE_WINDOW_CATALOG_OPEN_WAIT_INTERVAL_MS),
  );
  const deadline = now() + timeoutMs;
  while (true) {
    try {
      return options.daemonConnection.readOpenTargetSocket(
        targetSessionId,
        `Remote window ${options.operationLabel}`,
      );
    } catch (error) {
      const resource = options.daemonConnection.readSessionResource?.(targetSessionId);
      if (!isRemoteWindowCatalogTransportAwaitable(resource)) {
        throw error;
      }
      const current = now();
      if (current >= deadline) {
        throw error;
      }
      const remaining = deadline - current;
      await sleep(Math.min(pollIntervalMs, Math.max(1, Math.floor(remaining))));
    }
  }
}

export async function awaitRemoteWindowCatalogTransport(options: {
  sessionId: string;
  sessions: Session[];
  daemonConnection: ClientDaemonConnection;
  timeoutMs?: number;
  pollIntervalMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<BridgeTransportSocket> {
  return awaitRemoteWindowTransport({
    ...options,
    operationLabel: 'catalog',
  });
}

export async function awaitRemoteWindowStreamTransport(options: {
  sessionId: string;
  sessions: Session[];
  daemonConnection: ClientDaemonConnection;
  timeoutMs?: number;
  pollIntervalMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<BridgeTransportSocket> {
  return awaitRemoteWindowTransport({
    ...options,
    operationLabel: 'stream',
  });
}

function normalizeRemoteWindowIceServers(
  iceServers: Array<{ urls: string | string[]; username?: string; credential?: string }>,
): RTCIceServer[] | undefined {
  const normalized = iceServers
    .map((server) => ({
      urls: server.urls,
      ...(server.username ? { username: server.username } : {}),
      ...(server.credential ? { credential: server.credential } : {}),
    }))
    .filter((server) => (
      typeof server.urls === 'string'
        ? server.urls.trim().length > 0
        : Array.isArray(server.urls) && server.urls.some((url) => url.trim().length > 0)
    ));
  return normalized.length > 0 ? normalized : undefined;
}

export function resolveRemoteWindowStreamIceServers(options: {
  session: Session;
  ws?: BridgeTransportSocket | null;
  bridgeSettings?: BridgeSettings | null;
}): RTCIceServer[] | undefined {
  const resolvedPath = (() => {
    try {
      return options.ws?.getDiagnostics?.().resolvedPath || options.session.resolvedPath;
    } catch {
      return options.session.resolvedPath;
    }
  })();
  if (!options.bridgeSettings) {
    return undefined;
  }
  try {
    const plan = buildTraversalPlan({
      bridgeHost: options.session.bridgeHost || '',
      bridgePort: options.session.bridgePort || 0,
      authToken: options.session.authToken,
      daemonHostId: options.session.daemonHostId,
      relayHostId: options.session.daemonHostId,
      transportMode: 'webrtc',
    }, options.bridgeSettings);
    // When already on rtc-relay, return its exact TURN-only iceServers.
    // Otherwise (ws-relay / tailscale / lan / rtc-direct), merge BOTH rtc-direct STUN
    // and rtc-relay TURN servers so symmetric-CGNAT cellular phones always have TURN.
    if (resolvedPath === 'rtc-relay') {
      const relayCandidate = plan.candidates.find((item) => item.kind === 'rtc' && item.path === 'rtc-relay');
      if (relayCandidate && relayCandidate.kind === 'rtc') {
        return normalizeRemoteWindowIceServers(relayCandidate.iceServers);
      }
    }
    const mergedIceServers: Array<{ urls: string | string[]; username?: string; credential?: string }> = [];
    const seenUrls = new Set<string>();
    const rtcCandidates = plan.candidates
      .filter((item): item is Extract<(typeof plan.candidates)[number], { kind: 'rtc' }> => item.kind === 'rtc');
    for (const candidate of rtcCandidates) {
      for (const server of candidate.iceServers) {
        const key = `${Array.isArray(server.urls) ? server.urls.join(',') : server.urls}|${server.username ?? ''}`;
        if (!seenUrls.has(key)) {
          seenUrls.add(key);
          mergedIceServers.push(server);
        }
      }
    }
    return normalizeRemoteWindowIceServers(mergedIceServers);
  } catch {
    return undefined;
  }
}

export function resolveRemoteWindowCatalogTransport(options: {
  sessionId: string;
  sessions: Session[];
  daemonConnection: ClientDaemonConnection;
}) {
  return resolveRemoteWindowTransport({
    ...options,
    operationLabel: 'catalog',
  });
}

export function resolveRemoteWindowStreamTransport(options: {
  sessionId: string;
  sessions: Session[];
  daemonConnection: ClientDaemonConnection;
}) {
  return resolveRemoteWindowTransport({
    ...options,
    operationLabel: 'stream',
  });
}

export async function requestRemoteWindowTargetsRuntime(options: {
  sessionId: string;
  sessions: Session[];
  daemonConnection: ClientDaemonConnection;
  remoteWindowMessageRuntime: RemoteWindowCatalogMessageRuntimeLike;
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  catalogOpenTimeoutMs?: number;
  catalogOpenPollIntervalMs?: number;
}) {
  const targetSessionId = options.sessionId.trim();
  if (!targetSessionId) {
    throw new Error('No target session for remote window catalog');
  }

  const session = options.sessions.find((item) => item.id === targetSessionId) || null;
  if (!session) {
    throw new Error('Remote window catalog session no longer exists');
  }
  const ws = await awaitRemoteWindowCatalogTransport({
    sessionId: targetSessionId,
    sessions: options.sessions,
    daemonConnection: options.daemonConnection,
    timeoutMs: options.catalogOpenTimeoutMs,
    pollIntervalMs: options.catalogOpenPollIntervalMs,
    now: options.now,
    sleep: options.sleep,
  });
  // The daemon owns the catalog snapshot and refreshes it on its own cadence.
  // The client reads that snapshot on every open; it keeps no projection cache
  // and never drives a trusted enumeration.
  const sendTargetPayload = wrapRemoteWindowTargetPayload(options.sendSocketPayload);
  return options.remoteWindowMessageRuntime.requestTargets(targetSessionId, {
    ws,
    sendSocketPayload: sendTargetPayload,
  });
}

export async function requestRemoteWindowStreamStartRuntime(options: {
  sessionId: string;
  streamId: string;
  takeover?: boolean;
  purpose?: RemoteWindowStreamPurpose;
  target: RemoteWindowStreamTargetManifest;
  videoProfile: RemoteWindowVideoProfile;
  iceServers?: RTCIceServer[];
  iceTransportPolicy?: 'all' | 'relay';
  bridgeSettings?: BridgeSettings | null;
  sessions: Session[];
  daemonConnection: ClientDaemonConnection;
  remoteWindowMessageRuntime: RemoteWindowStreamMessageRuntimeLike;
  remoteWindowReceiverRuntime: RemoteWindowReceiverRuntimeLike;
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  streamOpenTimeoutMs?: number;
  streamOpenPollIntervalMs?: number;
}): Promise<RemoteWindowReceiverStartResult> {
  const targetSessionId = options.sessionId.trim();
  const streamId = options.streamId.trim();
  if (!targetSessionId || !streamId) {
    throw new Error('Remote window stream start requires sessionId and streamId');
  }

  // Bottom-up layered recovery: verify/await Layer 1+2 physical daemon transport
  // before dispatching Layer 3 WebRTC stream start.
  const ws = await awaitRemoteWindowStreamTransport({
    sessionId: targetSessionId,
    sessions: options.sessions,
    daemonConnection: options.daemonConnection,
    timeoutMs: options.streamOpenTimeoutMs,
    pollIntervalMs: options.streamOpenPollIntervalMs,
    now: options.now,
    sleep: options.sleep,
  });
  const session = options.sessions.find((item) => item.id === targetSessionId)!;
  const iceServers = options.iceServers
    ?? resolveRemoteWindowStreamIceServers({
      session,
      ws,
      bridgeSettings: options.bridgeSettings,
    });
  const mediaPlan = (options.target.compositeWindows ?? []).length > 0
    ? 'overview-plus-focus' as const
    : 'single-focus' as const;
  const sendTargetPayload = wrapRemoteWindowTargetPayload(options.sendSocketPayload);
  const readLiveWs = () => {
    try {
      return options.daemonConnection.readOpenTargetSocket(targetSessionId, 'remote-window-stream');
    } catch {
      return ws;
    }
  };
  return options.remoteWindowReceiverRuntime.startStream({
    streamId,
    purpose: options.purpose,
    target: options.target,
    iceServers,
    ...(options.iceTransportPolicy ? { iceTransportPolicy: options.iceTransportPolicy } : {}),
    protocolVersion: 2,
    sendIceCandidate: (candidate, requestId) => {
      options.remoteWindowMessageRuntime.sendStreamIceCandidate(targetSessionId, {
        ws: readLiveWs(),
        streamId,
        purpose: options.purpose,
        requestId,
        candidate,
        sendSocketPayload: sendTargetPayload,
      });
    },
    startRemote: () => options.remoteWindowMessageRuntime.requestStreamStart(targetSessionId, {
      ws: readLiveWs(),
      streamId,
      clientInstanceId: `android-${targetSessionId}-${options.purpose}`,
      ...(options.takeover ? { takeover: true } : {}),
      purpose: options.purpose,
      mediaPlan,
      mediaPlanVersion: 2,
      target: options.target,
      iceServers: iceServers?.map((server) => ({ ...server })) as Array<Record<string, unknown>> | undefined,
      ...(options.iceTransportPolicy ? { iceTransportPolicy: options.iceTransportPolicy } : {}),
      videoProfile: options.videoProfile,
      sendSocketPayload: sendTargetPayload,
    }),
    sendAnswer: (answer) => {
      if (!options.remoteWindowMessageRuntime.sendStreamAnswerV2) {
        throw new Error('Remote window v2 answer sender is unavailable');
      }
      options.remoteWindowMessageRuntime.sendStreamAnswerV2(targetSessionId, {
        ws: readLiveWs(),
        payload: answer,
        sendSocketPayload: sendTargetPayload,
      });
    },
  });
}

export function updateRemoteWindowStreamQualityRuntime(options: {
  sessionId: string;
  payload: Omit<RemoteWindowStreamQualityRequestPayload, 'requestId'>;
  sessions: Session[];
  daemonConnection: ClientDaemonConnection;
  remoteWindowMessageRuntime: RemoteWindowStreamMessageRuntimeLike;
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
}) {
  const targetSessionId = options.sessionId.trim();
  if (!targetSessionId) {
    throw new Error('No target session for remote window stream quality');
  }
  const ws = resolveRemoteWindowStreamTransport({
    sessionId: targetSessionId,
    sessions: options.sessions,
    daemonConnection: options.daemonConnection,
  });
  return options.remoteWindowMessageRuntime.sendStreamQuality(targetSessionId, {
    ws,
    payload: options.payload,
    sendSocketPayload: wrapRemoteWindowTargetPayload(options.sendSocketPayload),
  });
}

export function updateRemoteWindowFocusRuntime(options: {
  sessionId: string;
  streamId: string;
  revision?: number;
  target: RemoteWindowStreamTargetManifest;
  sessions: Session[];
  daemonConnection: ClientDaemonConnection;
  remoteWindowMessageRuntime: RemoteWindowStreamMessageRuntimeLike;
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
}) {
  const targetSessionId = options.sessionId.trim();
  const streamId = options.streamId.trim();
  if (!targetSessionId || !streamId) {
    throw new Error('Remote window stream update focus requires sessionId and streamId');
  }
  const ws = resolveRemoteWindowStreamTransport({
    sessionId: targetSessionId,
    sessions: options.sessions,
    daemonConnection: options.daemonConnection,
  });
  options.remoteWindowMessageRuntime.sendStreamUpdateFocus(targetSessionId, {
    ws,
    streamId,
    revision: options.revision ?? 1,
    target: options.target,
    sendSocketPayload: wrapRemoteWindowTargetPayload(options.sendSocketPayload),
  });
}

export async function stopRemoteWindowStreamRuntime(options: {
  sessionId: string;
  streamId: string;
  purpose?: RemoteWindowStreamPurpose;
  sessions: Session[];
  daemonConnection: ClientDaemonConnection;
  remoteWindowMessageRuntime: RemoteWindowStreamMessageRuntimeLike;
  remoteWindowReceiverRuntime: RemoteWindowReceiverRuntimeLike;
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
}) {
  const targetSessionId = options.sessionId.trim();
  const streamId = options.streamId.trim();
  if (!targetSessionId || !streamId) {
    throw new Error('Remote window stream stop requires sessionId and streamId');
  }
  const localStopped = options.remoteWindowReceiverRuntime.stopStream(streamId);
  const ws = resolveRemoteWindowStreamTransport({
    sessionId: targetSessionId,
    sessions: options.sessions,
    daemonConnection: options.daemonConnection,
  });
  const status = await options.remoteWindowMessageRuntime.stopStream(targetSessionId, {
    ws,
    streamId,
    purpose: options.purpose,
    sendSocketPayload: wrapRemoteWindowTargetPayload(options.sendSocketPayload),
  });
  return {
    localStopped,
    cleanup: projectRemoteWindowCleanupResult(status),
  } satisfies RemoteWindowStopOutcome;
}

export function closeRemoteWindowStreamRuntime(options: {
  sessionId: string;
  streamId: string;
  targetId: string;
  sessions: Session[];
  daemonConnection: ClientDaemonConnection;
  remoteWindowMessageRuntime: RemoteWindowStreamMessageRuntimeLike;
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
}): Promise<RemoteWindowCloseResultPayload> {
  const targetSessionId = options.sessionId.trim();
  const streamId = options.streamId.trim();
  const targetId = options.targetId.trim();
  if (!targetSessionId || !streamId || !targetId) {
    return Promise.reject(new Error('Remote window close requires sessionId, streamId, and targetId'));
  }
  const ws = resolveRemoteWindowStreamTransport({
    sessionId: targetSessionId,
    sessions: options.sessions,
    daemonConnection: options.daemonConnection,
  });
  return options.remoteWindowMessageRuntime.requestStreamClose(targetSessionId, {
    ws,
    streamId,
    targetId,
    sendSocketPayload: wrapRemoteWindowTargetPayload(options.sendSocketPayload),
  });
}

function classifyRemoteWindowInputLane(
  payload: Omit<RemoteWindowInputEventPayload, 'requestId'>,
): 'reliable' | 'continuous' {
  const { event, deliveryKind } = payload;
  if (event.kind === 'pointer' && event.phase === 'move') {
    return 'continuous';
  }
  if (event.kind === 'scroll' && deliveryKind !== 'action') {
    return 'continuous';
  }
  return 'reliable';
}

export function sendRemoteWindowInputRuntime(options: {
  sessionId: string;
  payload: Omit<RemoteWindowInputEventPayload, 'requestId'>;
  sessions: Session[];
  daemonConnection: ClientDaemonConnection;
  remoteWindowMessageRuntime: RemoteWindowStreamMessageRuntimeLike;
  remoteWindowReceiverRuntime?: RemoteWindowReceiverRuntimeLike;
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
}): string {
  const targetSessionId = options.sessionId.trim();
  if (!targetSessionId) {
    throw new Error('Remote window input requires sessionId');
  }
  const lane = classifyRemoteWindowInputLane(options.payload);
  const streamId = options.payload.streamId?.trim();
  // Decouple reliable input/control (keys, clicks, actions) from the video stream's
  // WebRTC PeerConnection so video IDR bursts or stream congestion never stall typing
  // or clicks. Only best-effort continuous pointer/scroll samples use the unordered
  // fast DataChannel; reliable actions always travel on the independent control plane.
  if (
    lane === 'continuous'
    && streamId
    && options.remoteWindowReceiverRuntime?.sendStreamInput?.(streamId, options.payload, lane)
  ) {
    return `dc-${streamId}-${Date.now()}`;
  }
  const ws = resolveRemoteWindowStreamTransport({
    sessionId: targetSessionId,
    sessions: options.sessions,
    daemonConnection: options.daemonConnection,
  });
  return options.remoteWindowMessageRuntime.sendInputEvent(targetSessionId, {
    ws,
    payload: options.payload,
    sendSocketPayload: wrapRemoteWindowTargetPayload(options.sendSocketPayload),
  });
}

export function setRemoteWindowBrowserUserAgentRuntime(options: {
  sessionId: string;
  target: RemoteWindowStreamTargetManifest;
  userAgent: RemoteWindowBrowserUserAgent;
  sessions: Session[];
  daemonConnection: ClientDaemonConnection;
  remoteWindowMessageRuntime: RemoteWindowStreamMessageRuntimeLike;
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
}) {
  const targetSessionId = options.sessionId.trim();
  if (!targetSessionId) throw new Error('Browser user-agent requires sessionId');
  const ws = resolveRemoteWindowStreamTransport({
    sessionId: targetSessionId,
    sessions: options.sessions,
    daemonConnection: options.daemonConnection,
  });
  if (!options.remoteWindowMessageRuntime.sendBrowserUserAgent) {
    throw new Error('Browser user-agent control is unavailable');
  }
  return options.remoteWindowMessageRuntime.sendBrowserUserAgent(targetSessionId, {
    ws,
    target: options.target,
    userAgent: options.userAgent,
    sendSocketPayload: wrapRemoteWindowTargetPayload(options.sendSocketPayload),
  });
}

export function resizeRemoteWindowTargetRuntime(options: {
  sessionId: string;
  payload: Omit<RemoteWindowInputEventPayload, 'requestId'>;
  sessions: Session[];
  daemonConnection: ClientDaemonConnection;
  remoteWindowMessageRuntime: RemoteWindowStreamMessageRuntimeLike;
  remoteWindowReceiverRuntime?: RemoteWindowReceiverRuntimeLike;
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
}): string {
  const targetSessionId = options.sessionId.trim();
  if (!targetSessionId || options.payload.event.kind !== 'window-resize') {
    throw new Error('Remote window target resize requires sessionId and window-resize event');
  }
  const ws = resolveRemoteWindowStreamTransport({
    sessionId: targetSessionId,
    sessions: options.sessions,
    daemonConnection: options.daemonConnection,
  });
  const sendWindowResizeEvent = options.remoteWindowMessageRuntime.sendWindowResizeEvent;
  if (!sendWindowResizeEvent) {
    throw new Error('Remote window resize dispatcher is unavailable');
  }
  return sendWindowResizeEvent(targetSessionId, {
    ws,
    payload: options.payload,
    sendSocketPayload: wrapRemoteWindowTargetPayload(options.sendSocketPayload),
  });
}
