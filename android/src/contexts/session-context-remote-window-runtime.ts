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
  RemoteWindowLaunchRequestPayload,
  RemoteWindowLaunchResultPayload,
  RemoteWindowUnlockRequestPayload,
  RemoteWindowUnlockResponsePayload,
  RemoteWindowStopOutcome,
} from '../lib/types';
import type { BridgeTransportSocket } from '../lib/traversal/types';
import type { BridgeSettings } from '../lib/bridge-settings';
import { buildDirectIceServers, buildTurnIceServers } from '../lib/traversal/config';
import type { RemoteWindowReceiverStartResult } from '../lib/remote-window-receiver-runtime';
import type { ClientDaemonConnection } from '../lib/client-daemon-connection';
import { projectRemoteWindowCleanupResult, type WorkspacePreparation } from '../lib/remote-window-message-runtime';
import {
  REMOTE_WINDOW_MEDIA_ICE_ROUTE_CHIPS,
  REMOTE_WINDOW_MEDIA_ICE_ROUTE_TABLE,
  REMOTE_WINDOW_PAYLOAD_ENVELOPE_CHIPS,
  REMOTE_WINDOW_PAYLOAD_ENVELOPE_TABLE,
  REMOTE_WINDOW_STREAM_START_PREFLIGHT_CHIPS,
  REMOTE_WINDOW_STREAM_START_PREFLIGHT_TABLE,
  REMOTE_WINDOW_TRANSPORT_POLL_CHIPS,
  REMOTE_WINDOW_TRANSPORT_POLL_TABLE,
} from './session-remote-window-chips';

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
      confirmWorkspaceFocus?: boolean;
      revision?: number;
      target: RemoteWindowStreamTargetManifest;
      primaryTargetIds?: string[];
      atlasPolicyOverride?: import('@zterm/shared').AtlasPolicyOverride;
      sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
    },
  ) => void | Promise<void>;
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
      sendDataChannelInput?: (
        streamId: string,
        envelope: unknown,
        lane: 'reliable' | 'continuous',
      ) => boolean;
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
    sessionId?: string;
    purpose?: RemoteWindowStreamPurpose;
    target: RemoteWindowStreamTargetManifest;
    iceServers?: RTCIceServer[];
    iceTransportPolicy?: 'all' | 'relay';
    sendIceCandidate: (candidate: RemoteWindowStreamIceCandidate, requestId?: string) => void;
    startRemote: (offer: { type: 'offer'; sdp: string }) => Promise<RemoteWindowStreamStartedPayload | RemoteWindowStreamStartedOfferV2Payload>;
    protocolVersion?: 1 | 2;
    sendAnswer?: (answer: RemoteWindowStreamAnswerV2Payload) => void | Promise<void>;
    stopRemote?: (streamId: string) => Promise<void>;
  }) => Promise<RemoteWindowReceiverStartResult>;
  stopStream: (streamId: string) => boolean;
  recordInput?: (streamId: string) => boolean;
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
let parsedMessage: { type?: string } | null = null;
if ((typeof data === 'string')) try {
    const candidate = JSON.parse(data) as { type?: string };
        if ((candidate && typeof candidate === 'object')) parsedMessage = candidate;
  } catch {
    parsedMessage = null;
  }
const envelopeAction = REMOTE_WINDOW_PAYLOAD_ENVELOPE_CHIPS.run(
      REMOTE_WINDOW_PAYLOAD_ENVELOPE_TABLE,
      {
        isStringPayload: typeof data === 'string',
        parsedJsonType:
          typeof parsedMessage?.type === 'string' ? parsedMessage.type : null,
      },
    );
if ((envelopeAction === 'wrap-mux-target-message' && parsedMessage)) {
sendSocketPayload(
  sessionId,
  ws,
  JSON.stringify({
    type: 'mux-target-message',
    payload: { message: parsedMessage },
  }),
);
return;
}
sendSocketPayload(sessionId, ws, data);
return undefined;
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
if ((!session)) throw new Error(`Remote window ${options.operationLabel} session no longer exists`);
return options.daemonConnection.readOpenTargetSocket(
    targetSessionId,
    `Remote window ${options.operationLabel}`,
  );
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
if ((!targetSessionId)) throw new Error(`No target session for remote window ${options.operationLabel}`);
return (async () => {
const session = options.sessions.find((item) => item.id === targetSessionId) || null;
if ((!session)) throw new Error(`Remote window ${options.operationLabel} session no longer exists`);
return (async () => {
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
__policyT1: while (true) try {
      const candidate = options.daemonConnection.readOpenTargetSocket(
        targetSessionId,
        `Remote window ${options.operationLabel}`,
      );
      if ((!options.daemonConnection.isTargetTransportProbePending?.(targetSessionId, candidate))) return candidate;
      const probePollPlan = REMOTE_WINDOW_TRANSPORT_POLL_CHIPS.run(
        REMOTE_WINDOW_TRANSPORT_POLL_TABLE,
        {
          hasOpenSocket: true,
          probePending: true,
          hasResource: true,
          hasTerminalSocket: true,
          terminalSocketReadyState: candidate.readyState,
          hasTargetSocket: true,
          targetSocketReadyState: candidate.readyState,
          currentMs: now(),
          deadlineMs: deadline,
          pollIntervalMs,
        },
      );
            if ((probePollPlan.action !== 'sleep-and-retry')) throw new Error(`Remote window ${options.operationLabel} transport probe timed out`);
      await sleep(probePollPlan.sleepMs);
      continue __policyT1;
    } catch (error) {
            if ((error instanceof Error && error.message === `Remote window ${options.operationLabel} transport probe timed out`)) throw error;
      const resource = options.daemonConnection.readSessionResource?.(targetSessionId);
      const pollPlan = REMOTE_WINDOW_TRANSPORT_POLL_CHIPS.run(
        REMOTE_WINDOW_TRANSPORT_POLL_TABLE,
        {
          hasOpenSocket: false,
          hasResource: Boolean(resource),
          hasTerminalSocket: Boolean(resource?.terminalSocket),
          terminalSocketReadyState: resource?.terminalSocket?.readyState ?? null,
          hasTargetSocket: Boolean(resource?.socket),
          targetSocketReadyState: resource?.socket?.readyState ?? null,
          currentMs: now(),
          deadlineMs: deadline,
          pollIntervalMs,
        },
      );
            if ((pollPlan.action !== 'sleep-and-retry')) throw error;
      await sleep(pollPlan.sleepMs);
    }
})();
})();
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

const MEDIA_ICE_SOURCES = {
  host: { policy: 'all', sources: [] },
  direct: { policy: 'all', sources: [buildDirectIceServers, buildTurnIceServers] },
  all: { policy: 'all', sources: [buildDirectIceServers, buildTurnIceServers] },
  relay: { policy: 'relay', sources: [buildTurnIceServers] },
} as const;

type RemoteWindowMediaIceOptions = {
  session: Session;
  ws?: BridgeTransportSocket | null;
  bridgeSettings?: BridgeSettings | null;
  iceTransportPolicy?: RTCIceTransportPolicy;
};

function resolveRemoteWindowMediaIceRoute(options: RemoteWindowMediaIceOptions) {
  let wsDiagnosticPath: string | null = null;
  try {
    wsDiagnosticPath = options.ws?.getDiagnostics?.().resolvedPath || null;
  } catch {
    wsDiagnosticPath = null;
  }
  const routeKey = REMOTE_WINDOW_MEDIA_ICE_ROUTE_CHIPS.run(
    REMOTE_WINDOW_MEDIA_ICE_ROUTE_TABLE,
    {
      requestedIcePolicy: options.iceTransportPolicy ?? null,
      wsDiagnosticPath,
      sessionResolvedPath: options.session.resolvedPath ?? null,
    },
  );
  return MEDIA_ICE_SOURCES[routeKey];
}

export function resolveRemoteWindowStreamIceServers(options: RemoteWindowMediaIceOptions): RTCIceServer[] | undefined {
  return buildMediaIceServers(resolveRemoteWindowMediaIceRoute(options), options.bridgeSettings);
}

function buildMediaIceServers(
  route: (typeof MEDIA_ICE_SOURCES)[keyof typeof MEDIA_ICE_SOURCES],
  settings?: BridgeSettings | null,
) {
  return settings
    ? normalizeRemoteWindowIceServers(route.sources.flatMap((source) => source(settings)))
    : undefined;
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

export async function requestRemoteClipboardTextRuntime(options: {
  sessionId: string;
  sessions: Session[];
  daemonConnection: ClientDaemonConnection;
  remoteWindowMessageRuntime: Pick<import('../lib/remote-window-message-runtime').RemoteWindowMessageRuntime, 'requestClipboardText'>;
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
}) {
const ws = resolveRemoteWindowStreamTransport(options);
const text = await options.remoteWindowMessageRuntime.requestClipboardText(options.sessionId, {
    ws, sendSocketPayload: wrapRemoteWindowTargetPayload(options.sendSocketPayload),
  });
if ((resolveRemoteWindowStreamTransport(options) !== ws)) throw new Error('主机连接已变化，请重新取回');
return (async () => text)();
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
if ((!targetSessionId)) throw new Error('No target session for remote window catalog');
return (async () => {
const session = options.sessions.find((item) => item.id === targetSessionId) || null;
if ((!session)) throw new Error('Remote window catalog session no longer exists');
return (async () => {
const ws = await awaitRemoteWindowCatalogTransport({
    sessionId: targetSessionId,
    sessions: options.sessions,
    daemonConnection: options.daemonConnection,
    timeoutMs: options.catalogOpenTimeoutMs,
    pollIntervalMs: options.catalogOpenPollIntervalMs,
    now: options.now,
    sleep: options.sleep,
  });
const sendTargetPayload = wrapRemoteWindowTargetPayload(options.sendSocketPayload);
const response = await options.remoteWindowMessageRuntime.requestTargets(targetSessionId, {
    ws,
    sendSocketPayload: sendTargetPayload,
  });
if ((options.daemonConnection.readOpenTargetSocket(targetSessionId, 'Remote window catalog') !== ws)) throw new Error('Remote window catalog transport changed while reading targets');
return (async () => response)();
})();
})();
}

const MEDIA_NETWORK_PATH_HINT_TABLE: Readonly<Record<string, 'lan' | 'wan'>> = {
  lan: 'lan',
  tailscale: 'wan',
  ipv4: 'wan',
  ipv6: 'wan',
  'rtc-direct': 'wan',
  'rtc-relay': 'wan',
};

function resolveEffectiveNetworkPathHint(options: {
  explicitHint?: 'lan' | 'wan';
  iceTransportPolicy?: RTCIceTransportPolicy;
  ws?: BridgeTransportSocket | null;
  session: Session;
}): 'lan' | 'wan' | undefined {
  let wsPath = '';
  try {
    wsPath = options.ws?.getDiagnostics?.().resolvedPath || '';
  } catch {
    wsPath = '';
  }
  const detected = MEDIA_NETWORK_PATH_HINT_TABLE[wsPath]
    ?? MEDIA_NETWORK_PATH_HINT_TABLE[options.session.resolvedPath ?? ''];
  return options.explicitHint === 'wan' || options.iceTransportPolicy === 'relay'
    ? 'wan'
    : (detected ?? options.explicitHint);
}

export async function requestRemoteWindowStreamStartRuntime(options: {
  sessionId: string;
  streamId: string;
  workspaceSlotId?: string;
  selectedTargets?: RemoteWindowStreamTargetManifest[];
  workspaceAtlasSlots?: number[];
  primaryTargetIds?: string[];
  atlasPolicyOverride?: import('@zterm/shared').AtlasPolicyOverride;
  workspacePreparation?: WorkspacePreparation;
  evictStreamId?: string;
  joinGroupId?: string;
  networkPathHint?: 'lan' | 'wan';
  networkPriorityPreference?: 'lan' | 'wan';
  takeover?: boolean;
  manualConnect?: boolean;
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
const idPreflight = REMOTE_WINDOW_STREAM_START_PREFLIGHT_CHIPS.run(
    REMOTE_WINDOW_STREAM_START_PREFLIGHT_TABLE,
    {
      rawSessionId: options.sessionId,
      rawStreamId: options.streamId,
      effectiveIcePolicy: 'all',
      hasTurnServerUrl: true,
      compositeWindowCount: 0,
    },
  );
if ((idPreflight.action === 'reject-missing-ids')) throw new Error(
  idPreflight.errorMessage || 'Remote window stream start requires sessionId and streamId',
);
return (async () => {
const { targetSessionId, streamId } = idPreflight;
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
const mediaIceRoute = resolveRemoteWindowMediaIceRoute({
    session, ws, iceTransportPolicy: options.iceTransportPolicy,
  });
const { policy: iceTransportPolicy } = mediaIceRoute;
const iceServers = options.iceServers
    ?? buildMediaIceServers(mediaIceRoute, options.bridgeSettings);
const hasTurnServerUrl = Boolean(
    iceServers?.some((server) =>
      [server.urls].flat().some((url) => /^turns?:/i.test(url.trim())),
    ),
  );
const preflight = REMOTE_WINDOW_STREAM_START_PREFLIGHT_CHIPS.run(
    REMOTE_WINDOW_STREAM_START_PREFLIGHT_TABLE,
    {
      rawSessionId: targetSessionId,
      rawStreamId: streamId,
      effectiveIcePolicy: iceTransportPolicy,
      hasTurnServerUrl,
      compositeWindowCount: (options.target.compositeWindows ?? []).length,
    },
  );
if ((preflight.action !== 'admit-stream-start')) throw new Error(preflight.errorMessage || '仅中继串流需要配置 TURN 服务器');
return (async () => {
const { mediaPlan } = preflight;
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
    sessionId: targetSessionId,
    purpose: options.purpose,
    target: options.target,
    iceServers,
    iceTransportPolicy,
    protocolVersion: 2,
    stopRemote: async (failedStreamId) => {
      await options.remoteWindowMessageRuntime.stopStream(targetSessionId, {
        ws: readLiveWs(), streamId: failedStreamId, purpose: options.purpose, sendSocketPayload: sendTargetPayload,
      });
    },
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
      clientInstanceId: options.workspaceSlotId
        ? `android-${targetSessionId}-${options.purpose}-${options.workspaceSlotId}`
        : `android-${targetSessionId}-${options.purpose}`,
      ...(options.takeover ? { takeover: true } : {}),
      ...(options.manualConnect ? { manualConnect: true } : {}),
      purpose: options.purpose,
      mediaPlan,
      mediaPlanVersion: 2,
      target: options.target,
      ...(options.selectedTargets
        ? {
            selectedTargets: options.selectedTargets,
            ...(options.workspaceAtlasSlots?.length
              ? { workspaceAtlas: true, workspaceAtlasSlots: options.workspaceAtlasSlots }
              : {}),
          }
        : {}),
      ...(options.primaryTargetIds?.length ? { primaryTargetIds: options.primaryTargetIds } : {}),
      ...(options.atlasPolicyOverride ? { atlasPolicyOverride: options.atlasPolicyOverride } : {}),
      ...(options.workspacePreparation ? { workspacePreparation: options.workspacePreparation, workspaceSocket: readLiveWs } : {}),
      iceServers: iceServers?.map((server) => ({ ...server })) as Array<Record<string, unknown>> | undefined,
      iceTransportPolicy,
      videoProfile: options.videoProfile,
      evictStreamId: options.evictStreamId,
      joinGroupId: options.joinGroupId,
      networkPathHint: resolveEffectiveNetworkPathHint({
        explicitHint: options.networkPathHint,
        iceTransportPolicy: options.iceTransportPolicy,
        ws,
        session,
      }),
      networkPriorityPreference: options.networkPriorityPreference,
      sendSocketPayload: sendTargetPayload,
    }),
    sendAnswer: (answer) => {
if ((!options.remoteWindowMessageRuntime.sendStreamAnswerV2)) throw new Error('Remote window v2 answer sender is unavailable');
options.remoteWindowMessageRuntime.sendStreamAnswerV2(targetSessionId, {
        ws: readLiveWs(),
        payload: answer,
        sendSocketPayload: sendTargetPayload,
      });
return undefined;
},
  });
})();
})();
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
if ((!targetSessionId)) throw new Error('No target session for remote window stream quality');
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
  confirmWorkspaceFocus?: boolean;
  revision?: number;
  target: RemoteWindowStreamTargetManifest;
  primaryTargetIds?: string[];
  atlasPolicyOverride?: import('@zterm/shared').AtlasPolicyOverride;
  sessions: Session[];
  daemonConnection: ClientDaemonConnection;
  remoteWindowMessageRuntime: RemoteWindowStreamMessageRuntimeLike;
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
}) {
const targetSessionId = options.sessionId.trim();
const streamId = options.streamId.trim();
if ((!targetSessionId || !streamId)) throw new Error('Remote window stream update focus requires sessionId and streamId');
const ws = resolveRemoteWindowStreamTransport({
    sessionId: targetSessionId,
    sessions: options.sessions,
    daemonConnection: options.daemonConnection,
  });
return options.remoteWindowMessageRuntime.sendStreamUpdateFocus(targetSessionId, {
    ws,
    streamId,
    ...(options.confirmWorkspaceFocus ? { confirmWorkspaceFocus: true } : {}),
    revision: options.revision ?? 1,
    target: options.target,
    ...(options.primaryTargetIds?.length ? { primaryTargetIds: options.primaryTargetIds } : {}),
    ...(options.atlasPolicyOverride ? { atlasPolicyOverride: options.atlasPolicyOverride } : {}),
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
if ((!targetSessionId || !streamId)) throw new Error('Remote window stream stop requires sessionId and streamId');
return (async () => {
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
})();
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
if ((!targetSessionId || !streamId || !targetId)) return Promise.reject(new Error('Remote window close requires sessionId, streamId, and targetId'));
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

export function launchRemoteWindowTargetRuntime(options: {
  sessionId: string;
  request: Omit<RemoteWindowLaunchRequestPayload, 'requestId' | 'sessionId'>;
  sessions: Session[];
  daemonConnection: ClientDaemonConnection;
  remoteWindowMessageRuntime: Pick<import('../lib/remote-window-message-runtime').RemoteWindowMessageRuntime, 'requestStreamLaunch'>;
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
}): Promise<RemoteWindowLaunchResultPayload> {
const targetSessionId = options.sessionId.trim();
if ((!targetSessionId)) return Promise.reject(new Error('Remote window launch requires sessionId'));
const ws = resolveRemoteWindowStreamTransport({
    sessionId: targetSessionId,
    sessions: options.sessions,
    daemonConnection: options.daemonConnection,
  });
return options.remoteWindowMessageRuntime.requestStreamLaunch(targetSessionId, {
    ws,
    request: options.request,
    sendSocketPayload: wrapRemoteWindowTargetPayload(options.sendSocketPayload),
  });
}

export async function requestRemoteWindowHostUnlockRuntime(options: {
  sessionId: string;
  request: Omit<RemoteWindowUnlockRequestPayload, 'requestId'>;
  sessions: Session[];
  daemonConnection: ClientDaemonConnection;
  remoteWindowMessageRuntime: Pick<import('../lib/remote-window-message-runtime').RemoteWindowMessageRuntime, 'requestHostUnlock'>;
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
}): Promise<RemoteWindowUnlockResponsePayload> {
const targetSessionId = options.sessionId.trim();
if ((!targetSessionId)) throw new Error('Remote window host unlock requires sessionId');
return (async () => {
const ws = await awaitRemoteWindowCatalogTransport({
    sessionId: targetSessionId,
    sessions: options.sessions,
    daemonConnection: options.daemonConnection,
  });
return options.remoteWindowMessageRuntime.requestHostUnlock(targetSessionId, {
    ws,
    request: options.request,
    sendSocketPayload: wrapRemoteWindowTargetPayload(options.sendSocketPayload),
  });
})();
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
if ((!targetSessionId)) throw new Error('Remote window input requires sessionId');
const ws = resolveRemoteWindowStreamTransport({
    sessionId: targetSessionId,
    sessions: options.sessions,
    daemonConnection: options.daemonConnection,
  });
const sendDataChannelInput = options.remoteWindowReceiverRuntime?.sendStreamInput
  ? (streamId: string, envelope: unknown, lane: 'reliable' | 'continuous') =>
      options.remoteWindowReceiverRuntime!.sendStreamInput!(streamId, envelope, lane)
  : undefined;
options.remoteWindowReceiverRuntime?.recordInput?.(options.payload.streamId);
return options.remoteWindowMessageRuntime.sendInputEvent(targetSessionId, {
    ws,
    payload: options.payload,
    sendSocketPayload: wrapRemoteWindowTargetPayload(options.sendSocketPayload),
    ...(sendDataChannelInput ? { sendDataChannelInput } : {}),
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
if ((!targetSessionId)) throw new Error('Browser user-agent requires sessionId');
const ws = resolveRemoteWindowStreamTransport({
    sessionId: targetSessionId,
    sessions: options.sessions,
    daemonConnection: options.daemonConnection,
  });
if ((!options.remoteWindowMessageRuntime.sendBrowserUserAgent)) throw new Error('Browser user-agent control is unavailable');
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
if ((!targetSessionId || options.payload.event.kind !== 'window-resize')) throw new Error('Remote window target resize requires sessionId and window-resize event');
const ws = resolveRemoteWindowStreamTransport({
    sessionId: targetSessionId,
    sessions: options.sessions,
    daemonConnection: options.daemonConnection,
  });
const sendWindowResizeEvent = options.remoteWindowMessageRuntime.sendWindowResizeEvent;
if ((!sendWindowResizeEvent)) throw new Error('Remote window resize dispatcher is unavailable');
return sendWindowResizeEvent(targetSessionId, {
    ws,
    payload: options.payload,
    sendSocketPayload: wrapRemoteWindowTargetPayload(options.sendSocketPayload),
  });
}
