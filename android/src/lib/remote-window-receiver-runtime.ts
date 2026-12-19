import { lookupRow } from '@zterm/shared';
import { setConnectionTaskRequired } from './connection-task';
import type {
  RemoteWindowStreamIceCandidatePayload,
  RemoteWindowStreamPurpose,
  RemoteWindowStreamRtcDescription,
  RemoteWindowStreamStartedPayload,
  RemoteWindowStreamStartedOfferV2Payload,
  RemoteWindowStreamAnswerV2Payload,
  RemoteWindowStreamTargetManifest,
} from './types';
import {
  getRemoteWindowMediaPlanContract,
  getRemoteWindowMediaPlanV2Contract,
  type RemoteWindowStreamMediaBinding,
} from '@zterm/shared/protocol';
import {
  applyVideoReceiverPlayoutBuffer,
  classifyIceCandidateDirectTier,
  classifyPathKindFromLabel,
  extractWebRtcStatsSnapshot,
  negotiateRemoteWindowReceiverOffer,
  readRemoteWindowGameMode,
  resolveActiveWebRtcCandidatePair,
  resolveWebRtcDataChannelRole,
  resolveWebRtcPeerConnectionStateAction,
  WEBRTC_DISCONNECTED_GRACE_MS,
  type RemoteWindowPlayoutPathKind,
  type RemoteWindowQualityPreset,
} from '@zterm/shared';
import {
  mapRemoteWindowBitrateTierToQualityPreset,
  readRemoteWindowBitrateTier,
  readRemoteWindowVideoCodec,
  type RemoteWindowVideoStatsSample,
} from './remote-window-video-quality';

export interface RemoteWindowReceiverStartResult {
  streamId: string;
  purpose?: RemoteWindowStreamPurpose;
  mediaStream: MediaStream;
  overviewMediaStream?: MediaStream;
  bindings: readonly RemoteWindowPlaybackBinding[];
  commitDecodedFrame: (commit: DecodedFrameCommit) => boolean;
  replaceLaneBinding: (
    binding: RemoteWindowStreamMediaBinding,
    offer: RemoteWindowStreamRtcDescription,
    sendAnswer: (answer: RemoteWindowStreamAnswerV2Payload) => void | Promise<void>,
  ) => Promise<boolean>;
  started: RemoteWindowStreamStartedPayload | RemoteWindowStreamStartedOfferV2Payload;
  startupTelemetry?: RemoteWindowReceiverStartupTelemetry;
  collectStats?: () => Promise<RemoteWindowVideoStatsSample | null>;
  readMediaActivity?: () => Promise<RemoteWindowMediaActivitySample | null>;
  sendDataChannelInput?: (payload: unknown, lane?: 'reliable' | 'continuous') => boolean;
  setPlayoutPreset?: (preset: RemoteWindowQualityPreset) => void;
}

export interface RemoteWindowMediaActivitySample {
  streamId: string;
  lane: 'focus';
  mediaEpoch: number;
  trackId: string;
  bytesReceived: number | null;
  framesDecoded?: number;
  framesSent?: number;
  packetsSent?: number;
  peerProbeReplies?: number;
  peerChannelClosed?: boolean;
  peerDisconnected?: boolean;
  requestKeyframe?: () => boolean | void;
  sampledAtMs: number;
}

export interface RemoteWindowPlaybackBinding {
  streamId: string;
  mediaPlanVersion: number;
  lane: 'focus' | 'overview';
  mediaEpoch: number;
  mediaStream: MediaStream;
  trackId: string;
}

export interface DecodedFrameCommit {
  streamId: string;
  mediaPlanVersion: number;
  lane: 'focus' | 'overview';
  mediaEpoch: number;
  trackId: string;
  frameId: number;
  width: number;
  height: number;
}

export interface RemoteWindowReceiverStartupTelemetry {
  captureStartedAt: number;
  answerAppliedAt: number;
  focusTrackAttachedAt: number;
  overviewTrackAttachedAt?: number;
}

export const REMOTE_WINDOW_RECEIVER_TRACK_TIMEOUT_MS = 25_000;
const RTC_NEGOTIATION_STEP_TIMEOUT_MS = 5_000;

type RemoteWindowVideoLane = 'focus' | 'overview';

interface RemoteWindowVideoStatsBaseline {
  bytesReceived: number | null;
  framesReceived: number | null;
  framesDecoded: number | null;
  decodeStallIntervals: number;
  decodeStallStartedAtMs: number | null;
  mediaStallReported: boolean;
  packetsReceived: number | null;
  packetsLost: number | null;
  sampledAtMs: number;
  framesDropped: number | null;
  freezeCount: number | null;
  jitterBufferDelay: number | null;
  jitterBufferEmittedCount: number | null;
  identity: {
    mediaEpoch: number;
    trackId: string;
    ssrc: number | null;
    mid: string | null;
  };
}

const DATA_CHANNEL_BUFFERED_LIMIT_BYTES = 64 * 1024;

interface ActiveRemoteWindowReceiverStream {
  streamId: string;
  sessionId?: string;
  purpose?: RemoteWindowStreamPurpose;
  peerConnection: RTCPeerConnection;
  inputChannel: RTCDataChannel | null;
  framesSent?: number;
  mediaProbeReplies: number;
  mediaProbeSupported: boolean;
  fastInputChannel: RTCDataChannel | null;
  mediaStream: MediaStream;
  overviewMediaStream: MediaStream | null;
  cleanupDone: boolean;
  needsOverview: boolean;
  pathKind?: RemoteWindowPlayoutPathKind;
  trackAttached: boolean;
  overviewTrackAttached: boolean;
  requiredLaneRoles: readonly ('focus' | 'overview')[];
  laneTransceivers: Map<RTCRtpTransceiver, 'focus' | 'overview'>;
  protocolVersion: 1 | 2;
  mediaBindings: readonly RemoteWindowStreamMediaBinding[];
  playbackBindings: Map<'focus' | 'overview', RemoteWindowPlaybackBinding>;
  mediaTracks: Map<'focus' | 'overview', MediaStreamTrack>;
  retiredMediaTracks: Set<MediaStreamTrack>;
  committedFrameIds: Map<'focus' | 'overview', number>;
  remoteDescriptionApplied: boolean;
  pendingIceCandidates: RTCIceCandidateInit[];
  remoteStartDispatched: boolean;
  remoteRequestId: string | null;
  pendingLocalIceCandidates: RemoteWindowStreamIceCandidatePayload['candidate'][];
  captureStartedAt: number | null;
  answerAppliedAt: number | null;
  focusTrackAttachedAt: number | null;
  overviewTrackAttachedAt: number | null;
  trackTimeoutIds: Map<'focus' | 'overview', ReturnType<typeof setTimeout>>;
  pendingLocalIceTimers: Set<ReturnType<typeof setTimeout>>;
  relayOnly: boolean;
  disconnectTimerId: ReturnType<typeof setTimeout> | null;
  cancelNegotiation?: (reason: Error) => void;
  cancelSetup?: (reason: Error) => void;
  stopPendingRemote?: (streamId: string) => Promise<void>;
  trackWaitStartedAt: number | null;
  resolveTrack: ((result: { mediaStream: MediaStream; overviewMediaStream: MediaStream | null }) => void) | null;
  rejectTrack: ((error: Error) => void) | null;
  statsBaselines: Map<RemoteWindowVideoLane, RemoteWindowVideoStatsBaseline>;
}

interface ReceiverTrackLaneAdapterRow {
  readonly getPrimaryStream: (entry: ActiveRemoteWindowReceiverStream) => MediaStream | null;
  readonly getFallbackStream: (entry: ActiveRemoteWindowReceiverStream) => MediaStream | null;
  readonly bindEventStream: (entry: ActiveRemoteWindowReceiverStream, stream: MediaStream) => void;
  readonly appendTrack: (entry: ActiveRemoteWindowReceiverStream, track: MediaStreamTrack) => void;
  readonly markAttached: (entry: ActiveRemoteWindowReceiverStream, nowMs: number) => void;
}

export const RECEIVER_TRACK_LANE_ADAPTER_TABLE: Readonly<Record<RemoteWindowVideoLane, ReceiverTrackLaneAdapterRow>> = Object.freeze({
  overview: {
    getPrimaryStream: (e) => e.overviewMediaStream,
    getFallbackStream: (e) => e.mediaStream,
    bindEventStream: (e, stream) => { e.overviewMediaStream = stream; },
    appendTrack: (e, track) => {
      if (e.overviewMediaStream && typeof e.overviewMediaStream.addTrack === 'function') {
        e.overviewMediaStream.addTrack(track);
      }
    },
    markAttached: (e, nowMs) => {
      e.overviewTrackAttached = true;
      e.overviewTrackAttachedAt ??= nowMs;
    },
  },
  focus: {
    getPrimaryStream: (e) => e.mediaStream,
    getFallbackStream: (e) => e.overviewMediaStream,
    bindEventStream: (e, stream) => { e.mediaStream = stream; },
    appendTrack: (e, track) => {
      if (typeof e.mediaStream.addTrack === 'function') {
        const existingTracks = new Set(e.mediaStream.getTracks());
        if (!existingTracks.has(track)) {
          e.mediaStream.addTrack(track);
        }
      }
    },
    markAttached: (e, nowMs) => {
      e.trackAttached = true;
      e.focusTrackAttachedAt ??= nowMs;
    },
  },
});

export const RECEIVER_MEDIA_PLAN_RECONCILE_TABLE = Object.freeze([
  {
    id: 'serverDowngradedToSingleFocus',
    when: (ctx: { downgraded: boolean; startedPlan: string; expectedPlan: string }) => ctx.downgraded,
    apply: (entry: ActiveRemoteWindowReceiverStream) => {
      entry.needsOverview = false;
      entry.requiredLaneRoles = ['focus'];
    },
  },
  {
    id: 'exactMatch',
    when: (ctx: { downgraded: boolean; startedPlan: string; expectedPlan: string }) => ctx.startedPlan === ctx.expectedPlan,
    apply: () => {},
  },
] as const);

function normalizeLocalCandidate(candidate: RTCIceCandidate): RemoteWindowStreamIceCandidatePayload['candidate'] {
  const candidateLike = typeof candidate.toJSON === 'function'
    ? candidate.toJSON()
    : candidate;
  return {
    candidate: String(candidateLike.candidate || ''),
    sdpMid: candidateLike.sdpMid ?? null,
    sdpMLineIndex: candidateLike.sdpMLineIndex ?? null,
    usernameFragment: candidateLike.usernameFragment ?? null,
  };
}

function normalizeRtcDescription(
  description: RTCSessionDescriptionInit | RTCSessionDescription | null,
  expectedType: RemoteWindowStreamRtcDescription['type'],
): RemoteWindowStreamRtcDescription {
  if (!description || description.type !== expectedType || typeof description.sdp !== 'string') {
    throw new Error(`Remote window receiver expected ${expectedType} description`);
  }
  return {
    type: expectedType,
    sdp: description.sdp,
  };
}

function resolvePeerConnectionFactory(
  factory?: (configuration: RTCConfiguration) => RTCPeerConnection,
) {
  if (factory) {
    return factory;
  }
  if (typeof globalThis.RTCPeerConnection !== 'function') {
    throw new Error('Remote window receiver requires RTCPeerConnection');
  }
  return (configuration: RTCConfiguration) => new globalThis.RTCPeerConnection(configuration);
}

function resolveMediaStreamFactory(factory?: () => MediaStream) {
  if (factory) {
    return factory;
  }
  if (typeof globalThis.MediaStream !== 'function') {
    throw new Error('Remote window receiver requires MediaStream');
  }
  return () => new globalThis.MediaStream();
}

export function createRemoteWindowReceiverRuntime(input?: {
  peerConnectionFactory?: (configuration: RTCConfiguration) => RTCPeerConnection;
  mediaStreamFactory?: () => MediaStream;
  trackTimeoutMs?: number;
  setTimeoutFn?: typeof globalThis.setTimeout;
  clearTimeoutFn?: typeof globalThis.clearTimeout;
  nowMs?: () => number;
  onDecodedFrameCommit?: (commit: DecodedFrameCommit) => void;
  onConnectionLost?: (event: { streamId: string; reason: string }) => void;
}) {
  const activeStreams = new Map<string, ActiveRemoteWindowReceiverStream>();
  const trackTimeoutMs = Math.max(1, Math.floor(input?.trackTimeoutMs ?? REMOTE_WINDOW_RECEIVER_TRACK_TIMEOUT_MS));
  const setTimeoutFn = input?.setTimeoutFn ?? globalThis.setTimeout.bind(globalThis);
  const clearTimeoutFn = input?.clearTimeoutFn ?? globalThis.clearTimeout.bind(globalThis);
  const nowMs = input?.nowMs ?? Date.now;
  const createPeerConnection = () => resolvePeerConnectionFactory(input?.peerConnectionFactory);
  const createMediaStream = () => resolveMediaStreamFactory(input?.mediaStreamFactory);

  const resolveLaneTransceiverMid = (
    entry: ActiveRemoteWindowReceiverStream,
    lane: RemoteWindowVideoLane,
  ): string | null => {
    for (const [transceiver, registeredLane] of entry.laneTransceivers) {
      if (registeredLane === lane && typeof transceiver.mid === 'string') {
        return transceiver.mid;
      }
    }
    return null;
  };

  const isInboundRtpForLane = (
    entry: ActiveRemoteWindowReceiverStream,
    lane: RemoteWindowVideoLane,
    item: RTCStats & Record<string, unknown>,
  ): boolean => {
    const binding = entry.playbackBindings.get(lane);
    if (!binding) {
      return false;
    }
    for (const otherLane of ['focus', 'overview'] as const) {
      if (otherLane === lane) {
        continue;
      }
      const otherBinding = entry.playbackBindings.get(otherLane);
      if (otherBinding && typeof item.trackIdentifier === 'string' && item.trackIdentifier === otherBinding.trackId) {
        return false;
      }
      const otherMid = resolveLaneTransceiverMid(entry, otherLane);
      if (otherMid !== null && typeof item.mid === 'string' && item.mid === otherMid) {
        return false;
      }
    }
    if (typeof item.trackIdentifier === 'string' && item.trackIdentifier === binding.trackId) {
      return true;
    }
    const laneMid = resolveLaneTransceiverMid(entry, lane);
    return laneMid !== null && typeof item.mid === 'string' && item.mid === laneMid;
  };

  const resolveInboundIdentity = (
    entry: ActiveRemoteWindowReceiverStream,
    lane: RemoteWindowVideoLane,
    item: RTCStats & Record<string, unknown>,
  ) => {
    const binding = entry.playbackBindings.get(lane);
    if (!binding) {
      return null;
    }
    return {
      mediaEpoch: binding.mediaEpoch,
      trackId: binding.trackId,
      ssrc: typeof item.ssrc === 'number' && Number.isFinite(item.ssrc) ? item.ssrc : null,
      mid: typeof item.mid === 'string' ? item.mid : resolveLaneTransceiverMid(entry, lane),
    };
  };

  const sameStatsIdentity = (
    previous: RemoteWindowVideoStatsBaseline,
    current: RemoteWindowVideoStatsBaseline['identity'],
  ) => (
    previous.identity.mediaEpoch === current.mediaEpoch
    && previous.identity.trackId === current.trackId
    && (previous.identity.ssrc === null || current.ssrc === null || previous.identity.ssrc === current.ssrc)
    && (previous.identity.mid === null || current.mid === null || previous.identity.mid === current.mid)
  );

  const isCurrent = (entry: ActiveRemoteWindowReceiverStream) => (
    activeStreams.get(entry.streamId) === entry && !entry.cleanupDone
  );

  const cleanupEntry = (entry: ActiveRemoteWindowReceiverStream, reason: string) => {
    if (entry.cleanupDone) {
      return false;
    }
    entry.cleanupDone = true;
    entry.cancelNegotiation?.(new Error(reason));
    entry.cancelSetup?.(new Error(reason));
    entry.cancelSetup = undefined;
    if (entry.stopPendingRemote) {
      void entry.stopPendingRemote(entry.streamId).catch(cleanupError => {
        console.warn('Remote window failed startup cleanup', entry.streamId, cleanupError);
      });
      entry.stopPendingRemote = undefined;
    }
    activeStreams.delete(entry.streamId);
    setConnectionTaskRequired(entry, false);
    for (const timeoutId of entry.trackTimeoutIds.values()) {
      clearTimeoutFn(timeoutId);
    }
    entry.trackTimeoutIds.clear();
    for (const timerId of entry.pendingLocalIceTimers) {
      clearTimeoutFn(timerId);
    }
    entry.pendingLocalIceTimers.clear();
    if (entry.disconnectTimerId !== null) {
      clearTimeoutFn(entry.disconnectTimerId);
      entry.disconnectTimerId = null;
    }
    const pendingReject = entry.rejectTrack;
    entry.resolveTrack = null;
    entry.rejectTrack = null;
    if (pendingReject) {
      pendingReject(new Error(reason));
    }
    entry.peerConnection.onicecandidate = null;
    entry.peerConnection.ontrack = null;
    entry.peerConnection.ondatachannel = null;
    entry.peerConnection.onconnectionstatechange = null;
    entry.peerConnection.oniceconnectionstatechange = null;
    if (entry.inputChannel) {
      try {
        entry.inputChannel.close();
      } catch {
        // Ignore DataChannel close errors during teardown.
      }
      entry.inputChannel = null;
    }
    if (entry.fastInputChannel) {
      try {
        entry.fastInputChannel.close();
      } catch {
        // Ignore DataChannel close errors during teardown.
      }
      entry.fastInputChannel = null;
    }
    entry.mediaTracks.clear();
    for (const track of entry.mediaStream.getTracks()) {
      if (entry.retiredMediaTracks.has(track)) {
        continue;
      }
      try {
        track.stop();
      } catch {
        // Track cleanup must not mask the stream cleanup path.
      }
    }
    if (entry.overviewMediaStream) {
      for (const track of entry.overviewMediaStream.getTracks()) {
        if (entry.retiredMediaTracks.has(track)) {
          continue;
        }
        try {
          track.stop();
        } catch {
          // Overview track cleanup must not mask the stream cleanup path.
        }
      }
    }
    entry.retiredMediaTracks.clear();
    entry.peerConnection.close();
    return true;
  };

  const waitForRequiredTracks = (entry: ActiveRemoteWindowReceiverStream) => new Promise<{ mediaStream: MediaStream; overviewMediaStream: MediaStream | null }>((resolve, reject) => {
    const tryResolve = () => {
      if (entry.trackAttached && (!entry.needsOverview || entry.overviewTrackAttached)) {
        entry.resolveTrack = null;
        entry.rejectTrack = null;
        resolve({
          mediaStream: entry.mediaStream,
          overviewMediaStream: entry.needsOverview ? entry.overviewMediaStream : null,
        });
      }
    };
    if (entry.trackAttached && (!entry.needsOverview || entry.overviewTrackAttached)) {
      tryResolve();
      return;
    }
    entry.resolveTrack = tryResolve;
    entry.rejectTrack = reject;
  });

  const armTrackTimeouts = (entry: ActiveRemoteWindowReceiverStream) => {
    entry.trackWaitStartedAt ??= nowMs();
    for (const role of entry.requiredLaneRoles) {
      const attached = role === 'focus' ? entry.trackAttached : entry.overviewTrackAttached;
      if (!isCurrent(entry) || attached || entry.trackTimeoutIds.has(role)) {
        continue;
      }
      const timeoutId = setTimeoutFn(() => {
        if (!isCurrent(entry) || (role === 'focus' ? entry.trackAttached : entry.overviewTrackAttached)) {
          return;
        }
        entry.trackTimeoutIds.delete(role);
        const error = new Error(`Remote window receiver timed out waiting for required lane: ${role}`) as Error & {
          failureStage: 'track-attach';
          lane: 'focus' | 'overview';
          elapsedMs: number;
        };
        error.name = 'remote_window_receiver_lane_timeout';
        error.failureStage = 'track-attach';
        error.lane = role;
        error.elapsedMs = Math.max(0, nowMs() - (entry.trackWaitStartedAt ?? nowMs()));
        entry.rejectTrack?.(error);
      }, trackTimeoutMs);
      entry.trackTimeoutIds.set(role, timeoutId);
    }
    return entry.trackTimeoutIds.size > 0;
  };

  const attachTrack = (
    entry: ActiveRemoteWindowReceiverStream,
    event: RTCTrackEvent,
  ) => {
    if (!isCurrent(entry) || event.track?.kind !== 'video') {
      return;
    }
    applyVideoReceiverPlayoutBuffer(
      event.receiver,
      mapRemoteWindowBitrateTierToQualityPreset(readRemoteWindowBitrateTier()),
      entry.pathKind ?? 'unknown',
      readRemoteWindowGameMode(),
    );
    const eventStream = Array.isArray(event.streams) ? event.streams[0] : undefined;
    // Sender and receiver are separate WebRTC endpoints, so track/stream IDs
    // are local identities and must not be compared across the wire.
    // The transceiver returned by addTransceiver is the negotiated m-line
    // identity. Its mid is an opaque remote-controlled string and is not a
    // lane identifier, so bind by the transceiver object itself.
    let binding: RemoteWindowStreamMediaBinding | undefined;
    if (entry.protocolVersion === 2) {
      let lane = event.transceiver ? entry.laneTransceivers.get(event.transceiver) : undefined;
      if (!lane && event.transceiver?.mid !== null && event.transceiver?.mid !== undefined) {
        for (const [registeredTransceiver, registeredLane] of entry.laneTransceivers) {
          if (registeredTransceiver.mid === event.transceiver.mid) {
            lane = registeredLane;
            break;
          }
        }
      }
      if (!lane && event.transceiver) {
        const negotiatedTransceivers = entry.peerConnection.getTransceivers?.() ?? [];
        const transceiverIndex = negotiatedTransceivers.findIndex((transceiver) => (
          transceiver === event.transceiver
          || (
            event.transceiver?.mid !== null
            && event.transceiver?.mid !== undefined
            && transceiver.mid === event.transceiver.mid
          )
        ));
        lane = transceiverIndex >= 0 ? entry.requiredLaneRoles[transceiverIndex] : undefined;
        if (!lane && typeof event.transceiver.mid === 'string' && /^\d+$/.test(event.transceiver.mid)) {
          const mLineIndex = Number(event.transceiver.mid);
          if (Number.isSafeInteger(mLineIndex) && mLineIndex >= 0) {
            lane = entry.requiredLaneRoles[mLineIndex];
          }
        }
      }
      binding = lane ? entry.mediaBindings.find((item) => item.role === lane) : undefined;
      if (!binding) {
        let message = 'Remote window receiver received media track without registered transceiver lane';
        try {
          event.track.stop();
        } catch (error) {
          message += `; track cleanup failed: ${error instanceof Error ? error.message : String(error)}`;
        }
        cleanupEntry(entry, message);
        return;
      }
    }
    // V1 remains an explicit legacy adapter; product V2 never infers role.
    const isOverview = entry.protocolVersion === 2
      ? binding!.role === 'overview'
      : Boolean(eventStream && eventStream.id === 'overview');
    if ((isOverview ? entry.overviewTrackAttached : entry.trackAttached)) {
      cleanupEntry(entry, `Remote window receiver received duplicate ${isOverview ? 'overview' : 'focus'} track`);
      return;
    }
    const laneKey: RemoteWindowVideoLane = isOverview ? 'overview' : 'focus';
    const laneAdapter = RECEIVER_TRACK_LANE_ADAPTER_TABLE[laneKey];
    const mediaStream = eventStream ?? laneAdapter.getPrimaryStream(entry) ?? laneAdapter.getFallbackStream(entry);
    if (!mediaStream) {
      cleanupEntry(entry, `Remote window receiver received ${laneKey} track without media stream`);
      return;
    }
    if (eventStream) {
      laneAdapter.bindEventStream(entry, eventStream);
    } else {
      laneAdapter.appendTrack(entry, event.track);
    }
    laneAdapter.markAttached(entry, Date.now());
    const lane = isOverview ? 'overview' : 'focus';
    const mediaPlanVersion = entry.protocolVersion;
    const declaredBinding = binding ?? {
      role: lane,
      epoch: 0,
      mediaStreamId: mediaStream.id,
      trackId: event.track.id,
    };
    entry.playbackBindings.set(lane, {
      streamId: entry.streamId,
      mediaPlanVersion,
      lane,
      mediaEpoch: declaredBinding.epoch,
      mediaStream,
      trackId: event.track.id,
    });
    entry.mediaTracks.set(lane, event.track);
    const attachedRole = lane;
    const timeoutId = entry.trackTimeoutIds.get(attachedRole);
    if (timeoutId !== undefined) {
      clearTimeoutFn(timeoutId);
      entry.trackTimeoutIds.delete(attachedRole);
    }
    if (entry.trackAttached && (!entry.needsOverview || entry.overviewTrackAttached)) {
      const resolveTrack = entry.resolveTrack;
      entry.resolveTrack = null;
      entry.rejectTrack = null;
      resolveTrack?.({
        mediaStream: entry.mediaStream,
        overviewMediaStream: entry.needsOverview ? entry.overviewMediaStream : null,
      });
    }
  };

  const assertCurrent = (entry: ActiveRemoteWindowReceiverStream) => {
    if (!isCurrent(entry)) {
      throw new Error('Remote window stream was closed before receiver setup completed');
    }
  };

  // Native RTC promises can remain pending after ArkWeb suspends the peer.
  // Bound only local setup operations. Signalling and track arrival own their
  // own deadlines, and established receivers never run this timer.
  function awaitNegotiation<T>(entry: ActiveRemoteWindowReceiverStream, step: Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = globalThis.setTimeout(() => {
        cancel(new Error('Remote window WebRTC negotiation timed out'));
      }, RTC_NEGOTIATION_STEP_TIMEOUT_MS);
      const clear = () => {
        globalThis.clearTimeout(timer);
        entry.cancelNegotiation = undefined;
      };
      const cancel = (error: Error) => {
        clear();
        reject(error);
      };
      entry.cancelNegotiation = cancel;
      step.then(value => {
        clear();
        resolve(value);
      }, cancel);
    });
  }

  // The peer advertises support on its own reliable data channel. Older
  // senders must never receive a media request as a keyboard event.
  function requestMediaActivity(entry: ActiveRemoteWindowReceiverStream, operation: 'sample' | 'keyframe') {
    const channel = entry.inputChannel;
    if (entry.framesSent === undefined || channel?.readyState !== 'open' || channel.bufferedAmount > 0) return false;
    try {
      channel.send(`zterm-media-v1:${operation}`);
      return true;
    } catch (error) {
      console.warn('Remote window media request failed', entry.streamId, error);
      return false;
    }
  }

  const runtime = {
    async startStream(options: {
      streamId: string;
      sessionId?: string;
      purpose?: RemoteWindowStreamPurpose;
      target: RemoteWindowStreamTargetManifest;
      iceServers?: RTCIceServer[];
      iceTransportPolicy?: 'all' | 'relay';
      sendIceCandidate: (candidate: RemoteWindowStreamIceCandidatePayload['candidate'], requestId?: string) => void;
      startRemote: (offer: RemoteWindowStreamRtcDescription) => Promise<RemoteWindowStreamStartedPayload | RemoteWindowStreamStartedOfferV2Payload>;
      protocolVersion?: 1 | 2;
      sendAnswer?: (answer: RemoteWindowStreamAnswerV2Payload) => void | Promise<void>;
      stopRemote?: (streamId: string) => Promise<void>;
    }): Promise<RemoteWindowReceiverStartResult> {
      const streamId = options.streamId.trim();
      if (!streamId) {
        throw new Error('Remote window receiver requires streamId');
      }
      if (activeStreams.has(streamId)) {
        throw new Error(`Remote window stream already exists: ${streamId}`);
      }
      const peerConnection = createPeerConnection()({
        iceServers: options.iceServers ?? [],
        ...(options.iceTransportPolicy ? { iceTransportPolicy: options.iceTransportPolicy } : {}),
      });
      const mediaStream = createMediaStream()();
      const mediaPlan = (options.target.compositeWindows ?? []).length > 0
        ? 'overview-plus-focus' as const
        : 'single-focus' as const;
      const mediaPlanContract = options.protocolVersion === 2
        ? getRemoteWindowMediaPlanV2Contract(mediaPlan)
        : getRemoteWindowMediaPlanContract(mediaPlan);
      const needsOverview = mediaPlanContract.lanes.some((lane) => lane.role === 'overview');
      const entry: ActiveRemoteWindowReceiverStream = {
        streamId,
        sessionId: options.sessionId?.trim() || undefined,
        purpose: options.purpose,
        peerConnection,
        inputChannel: null,
        mediaProbeReplies: 0,
        mediaProbeSupported: false,
        fastInputChannel: null,
        mediaStream,
        overviewMediaStream: null,
        cleanupDone: false,
        needsOverview,
        trackAttached: false,
        overviewTrackAttached: false,
        requiredLaneRoles: mediaPlanContract.lanes.map((lane) => lane.role),
        laneTransceivers: new Map(),
        protocolVersion: options.protocolVersion ?? 1,
        mediaBindings: [],
        playbackBindings: new Map(),
        mediaTracks: new Map(),
        retiredMediaTracks: new Set(),
        committedFrameIds: new Map(),
        remoteDescriptionApplied: false,
        pendingIceCandidates: [],
        remoteStartDispatched: false,
        remoteRequestId: null,
        pendingLocalIceCandidates: [],
        captureStartedAt: null,
        answerAppliedAt: null,
        focusTrackAttachedAt: null,
        overviewTrackAttachedAt: null,
        trackTimeoutIds: new Map(),
        pendingLocalIceTimers: new Set(),
        relayOnly: options.iceTransportPolicy === 'relay',
        disconnectTimerId: null,
        trackWaitStartedAt: null,
        resolveTrack: null,
        rejectTrack: null,
        statsBaselines: new Map(),
      };
      activeStreams.set(streamId, entry);
      setConnectionTaskRequired(entry, true);

      return new Promise<RemoteWindowReceiverStartResult>((resolveSetup, rejectSetup) => {
        entry.cancelSetup = (reason: Error) => {
          if (entry.cancelSetup) {
            entry.cancelSetup = undefined;
          }
          rejectSetup(reason);
        };
        const runSetup = async (): Promise<RemoteWindowReceiverStartResult> => {
          try {
        // 双流：组合 target 协商两个 video transceiver（focus + overview）
        for (const lane of mediaPlanContract.lanes) {
          const transceiver = peerConnection.addTransceiver('video', { direction: 'recvonly' });
          entry.laneTransceivers.set(transceiver, lane.role);
          if (!lane.requiredForStart) {
            throw new Error(`Remote window media lane is not start-gated: ${lane.role}`);
          }
        }
        peerConnection.onicecandidate = (event) => {
          if (!isCurrent(entry) || !event.candidate) {
            return;
          }
          const candidate = normalizeLocalCandidate(event.candidate);
          const emitLocalCandidate = () => {
            if (!isCurrent(entry)) {
              return;
            }
            if (!entry.remoteStartDispatched || !entry.remoteRequestId) {
              entry.pendingLocalIceCandidates.push(candidate);
              return;
            }
            try {
              options.sendIceCandidate(candidate, entry.remoteRequestId);
            } catch {
              // Transport may close while trickling ICE; stream lifecycle handles teardown.
            }
          };
          const rawCandidate = typeof event.candidate.candidate === 'string' ? event.candidate.candidate : '';
          const tier = !entry.relayOnly && rawCandidate
            ? classifyIceCandidateDirectTier(rawCandidate)
            : null;
          if (tier && tier.delayMs > 0) {
            const timerId = setTimeoutFn(() => {
              entry.pendingLocalIceTimers.delete(timerId);
              if (!isCurrent(entry)) return;
              const iceState = peerConnection.iceConnectionState;
              if (iceState === 'connected' || iceState === 'completed') {
                return;
              }
              emitLocalCandidate();
            }, tier.delayMs);
            entry.pendingLocalIceTimers.add(timerId);
            return;
          }
          emitLocalCandidate();
        };
        peerConnection.ontrack = (event) => attachTrack(entry, event);
        peerConnection.ondatachannel = (event) => {
          if (!isCurrent(entry)) return;
          const role = resolveWebRtcDataChannelRole(event.channel?.label);
          if (role?.slot === 'reliableInput') {
            const channel = event.channel;
            entry.inputChannel = channel;
            entry.framesSent = undefined;
            channel.onmessage = ({ data }) => {
              if (!isCurrent(entry) || channel !== entry.inputChannel || typeof data !== 'string') return;
              const match = /^zterm-media-v1:(\d+)$/.exec(data);
              if (match && Number.isSafeInteger(Number(match[1]))) {
                entry.framesSent = Number(match[1]);
                entry.mediaProbeSupported = true;
                entry.mediaProbeReplies += 1;
              }
            };
          }
          if (role?.slot === 'fastInput') entry.fastInputChannel = event.channel;
        };
        const isPeerDisconnectedOrDead = (peerState: string | null | undefined) => (
          peerState === 'disconnected' || peerState === 'failed' || peerState === 'closed'
        );
        const clearGraceIfBothHealthy = () => {
          if (
            !isPeerDisconnectedOrDead(peerConnection.connectionState)
            && !isPeerDisconnectedOrDead(peerConnection.iceConnectionState)
            && entry.disconnectTimerId !== null
          ) {
            clearTimeoutFn(entry.disconnectTimerId);
            entry.disconnectTimerId = null;
          }
        };
        const handleTransportStateTransition = (connState: string | null | undefined, isIce: boolean) => {
          if (!isCurrent(entry)) return;
          const action = resolveWebRtcPeerConnectionStateAction(connState);
          const clearGrace = clearGraceIfBothHealthy;
          const stateActions: Record<string, () => void> = {
            'clear-grace': clearGrace,
            'fail-immediately': () => {
              if (entry.disconnectTimerId !== null) {
                clearTimeoutFn(entry.disconnectTimerId);
                entry.disconnectTimerId = null;
              }
              const reason = isIce ? `WebRTC ICE connection ${connState}` : `WebRTC connection ${connState}`;
              cleanupEntry(entry, reason);
              input?.onConnectionLost?.({ streamId, reason });
            },
            'start-grace': () => {
              if (entry.disconnectTimerId !== null) return;
              entry.disconnectTimerId = setTimeoutFn(() => {
                entry.disconnectTimerId = null;
                if (!isCurrent(entry)) return;
                if (
                  isPeerDisconnectedOrDead(peerConnection.connectionState)
                  || isPeerDisconnectedOrDead(peerConnection.iceConnectionState)
                ) {
                  cleanupEntry(entry, 'WebRTC connection disconnected');
                  input?.onConnectionLost?.({ streamId, reason: 'WebRTC connection disconnected' });
                }
              }, WEBRTC_DISCONNECTED_GRACE_MS);
            },
          };
          stateActions[action]?.();
        };
        peerConnection.oniceconnectionstatechange = () => {
          handleTransportStateTransition(peerConnection.iceConnectionState, true);
        };
        peerConnection.onconnectionstatechange = () => {
          handleTransportStateTransition(peerConnection.connectionState, false);
        };
        const trackPromise = waitForRequiredTracks(entry);
        trackPromise.catch(() => undefined);
        let startedPromise: Promise<RemoteWindowStreamStartedPayload | RemoteWindowStreamStartedOfferV2Payload>;
        if (options.protocolVersion === 2) {
          startedPromise = options.startRemote(undefined as unknown as RemoteWindowStreamRtcDescription);
        } else {
          const offer = await awaitNegotiation(entry, peerConnection.createOffer());
          assertCurrent(entry);
          await awaitNegotiation(entry, peerConnection.setLocalDescription(offer));
          assertCurrent(entry);
          const localOffer = normalizeRtcDescription(peerConnection.localDescription || offer, 'offer');
          startedPromise = options.startRemote(localOffer);
        }
        entry.remoteStartDispatched = true;
        const started = await startedPromise;
        assertCurrent(entry);
        entry.captureStartedAt = Date.now();
        if (started.streamId !== streamId) {
          throw new Error(`Remote window stream id mismatch: expected ${streamId}, got ${started.streamId}`);
        }
        entry.remoteRequestId = started.requestId;
        entry.stopPendingRemote = options.stopRemote;
        if (started.targetId !== options.target.streamTargetId) {
          throw new Error(`Remote window target mismatch: expected ${options.target.streamTargetId}, got ${started.targetId}`);
        }
        for (const candidate of entry.pendingLocalIceCandidates.splice(0)) {
          options.sendIceCandidate(candidate, started.requestId);
        }
        const serverDowngradedToSingleFocus = options.protocolVersion === 2
          && mediaPlan === 'overview-plus-focus'
          && started.mediaPlan === 'single-focus';
        const planCtx = {
          downgraded: serverDowngradedToSingleFocus,
          startedPlan: String(started.mediaPlan),
          expectedPlan: String(mediaPlan),
        };
        if (started.mediaPlanVersion !== mediaPlanContract.version) {
          throw new Error(`Remote window media plan version mismatch: expected ${mediaPlanContract.version}, got ${String(started.mediaPlanVersion)}`);
        }
        const rule = lookupRow(RECEIVER_MEDIA_PLAN_RECONCILE_TABLE, row => row.when(planCtx));
        if (!rule) {
          throw new Error(`Remote window media plan mismatch: expected ${mediaPlan}, got ${started.mediaPlan}`);
        }
        rule.apply(entry);
        if (options.protocolVersion === 2) {
          if (!('offer' in started) || !Array.isArray(started.mediaBindings)
            || started.mediaBindings.length !== entry.requiredLaneRoles.length) {
            throw new Error('Remote window media bindings do not cover the required lanes');
          }
          const roles = new Set<string>();
          const streamIds = new Set<string>();
          const trackIds = new Set<string>();
          for (const binding of started.mediaBindings) {
            if (!binding || !entry.requiredLaneRoles.includes(binding.role) || roles.has(binding.role)
              || binding.epoch !== 0
              || typeof binding.mediaStreamId !== 'string' || !binding.mediaStreamId.trim() || streamIds.has(binding.mediaStreamId)
              || typeof binding.trackId !== 'string' || !binding.trackId.trim() || trackIds.has(binding.trackId)) {
              throw new Error('Remote window media bindings contain invalid or duplicate identities');
            }
            roles.add(binding.role);
            streamIds.add(binding.mediaStreamId);
            trackIds.add(binding.trackId);
          }
          entry.mediaBindings = started.mediaBindings.map((binding) => Object.freeze({ ...binding }));
          const offer = normalizeRtcDescription(started.offer, 'offer');
          const localAnswer = await awaitNegotiation(entry, negotiateRemoteWindowReceiverOffer(peerConnection, offer, {
            preferredCodec: readRemoteWindowVideoCodec(),
            hardwareFirst: true,
          }));
          assertCurrent(entry);
          const normalizedAnswer = normalizeRtcDescription(localAnswer, 'answer');
          if (!options.sendAnswer) {
            throw new Error('Remote window v2 receiver requires an answer sender');
          }
          await options.sendAnswer({
            requestId: started.requestId,
            streamId: started.streamId,
            mediaPlanVersion: 2,
            answer: normalizedAnswer,
          });
        } else {
          const answer = normalizeRtcDescription((started as RemoteWindowStreamStartedPayload).answer, 'answer');
          await awaitNegotiation(entry, peerConnection.setRemoteDescription(answer));
        }
        assertCurrent(entry);
        entry.answerAppliedAt = Date.now();
        entry.remoteDescriptionApplied = true;
        const queuedIce = entry.pendingIceCandidates.splice(0);
        if (queuedIce.length) {
          // Individual mDNS/IPv6 candidates may be incompatible. Bound the
          // entire queue so a blocked native call cannot hold up track setup.
          await awaitNegotiation(entry, Promise.allSettled(
            queuedIce.map(candidate => peerConnection.addIceCandidate(candidate)),
          ));
        }
        assertCurrent(entry);
        armTrackTimeouts(entry);
        const attachedTracks = await trackPromise;
        assertCurrent(entry);
        if (
          entry.captureStartedAt === null
          || entry.answerAppliedAt === null
          || entry.focusTrackAttachedAt === null
          || (entry.needsOverview && entry.overviewTrackAttachedAt === null)
        ) {
          throw new Error('Remote window receiver startup telemetry is incomplete');
        }
        const bindings = Object.freeze(
          [...entry.playbackBindings.values()].map((binding) => Object.freeze({ ...binding })),
        );
        const commitDecodedFrame = (commit: DecodedFrameCommit) => {
          if (!isCurrent(entry)
            || !Number.isFinite(commit.frameId)
            || commit.frameId < 0
            || !Number.isFinite(commit.width)
            || commit.width <= 0
            || !Number.isFinite(commit.height)
            || commit.height <= 0
            || commit.streamId !== entry.streamId
            || commit.mediaPlanVersion !== entry.protocolVersion) {
            return false;
          }
          const binding = entry.playbackBindings.get(commit.lane);
          if (!binding
            || binding.mediaEpoch !== commit.mediaEpoch
            || binding.trackId !== commit.trackId) {
            return false;
          }
          const previousFrameId = entry.committedFrameIds.get(commit.lane);
          if (previousFrameId !== undefined && commit.frameId <= previousFrameId) {
            return false;
          }
          entry.committedFrameIds.set(commit.lane, commit.frameId);
          input?.onDecodedFrameCommit?.(Object.freeze({ ...commit }));
          return true;
        };
        const replaceLaneBinding = async (
          replacement: RemoteWindowStreamMediaBinding,
          replacementOffer: RemoteWindowStreamRtcDescription,
          sendAnswer: (answer: RemoteWindowStreamAnswerV2Payload) => void | Promise<void>,
        ) => {
          if (options.protocolVersion !== 2
            || !entry.requiredLaneRoles.includes(replacement.role)
            || !Number.isInteger(replacement.epoch)
            || replacement.epoch < 0
            || !replacement.mediaStreamId.trim()
            || !replacement.trackId.trim()) {
            return false;
          }
          const current = entry.mediaBindings.find((binding) => binding.role === replacement.role);
          if (!current || replacement.epoch <= current.epoch) {
            return false;
          }
          const duplicateIdentity = entry.mediaBindings.some((binding) => binding.role !== replacement.role
            && (binding.mediaStreamId === replacement.mediaStreamId || binding.trackId === replacement.trackId));
          if (duplicateIdentity) {
            return false;
          }
          const oldTrack = entry.mediaTracks.get(replacement.role);
          if (oldTrack) {
            try {
              oldTrack.stop();
            } catch {
              // Retirement is exact-once even when track cleanup throws.
            }
            entry.retiredMediaTracks.add(oldTrack);
            entry.mediaTracks.delete(replacement.role);
          }
          entry.playbackBindings.delete(replacement.role);
          entry.statsBaselines.delete(replacement.role);
          entry.committedFrameIds.delete(replacement.role);
          if (replacement.role === 'focus') {
            entry.trackAttached = false;
            entry.focusTrackAttachedAt = null;
          } else {
            entry.overviewTrackAttached = false;
            entry.overviewTrackAttachedAt = null;
          }
          entry.mediaBindings = entry.mediaBindings.map((binding) => (
            binding.role === replacement.role ? Object.freeze({ ...replacement }) : binding
          ));
          const localAnswer = await negotiateRemoteWindowReceiverOffer(
            peerConnection,
            normalizeRtcDescription(replacementOffer, 'offer'),
            {
              preferredCodec: readRemoteWindowVideoCodec(),
              hardwareFirst: true,
            },
          );
          const normalizedAnswer = normalizeRtcDescription(localAnswer, 'answer');
          await sendAnswer({
            requestId: entry.remoteRequestId ?? '',
            streamId: entry.streamId,
            mediaPlanVersion: 2,
            answer: normalizedAnswer,
          });
          return true;
        };
        // The returned receiver now owns normal shutdown.
        entry.stopPendingRemote = undefined;
        entry.cancelSetup = undefined;
        return {
          streamId,
          ...(options.purpose ? { purpose: options.purpose } : {}),
          mediaStream: attachedTracks.mediaStream,
          ...(entry.needsOverview && attachedTracks.overviewMediaStream
            ? { overviewMediaStream: attachedTracks.overviewMediaStream }
            : {}),
          bindings,
          commitDecodedFrame,
          replaceLaneBinding,
          started,
          startupTelemetry: {
            captureStartedAt: entry.captureStartedAt,
            answerAppliedAt: entry.answerAppliedAt,
            focusTrackAttachedAt: entry.focusTrackAttachedAt,
            ...(entry.overviewTrackAttachedAt !== null
              ? { overviewTrackAttachedAt: entry.overviewTrackAttachedAt }
              : {}),
          },
          collectStats: () => runtime.getStatsSample(streamId),
          readMediaActivity: () => runtime.getMediaActivitySample(streamId),
          sendDataChannelInput: (payload: unknown, lane: 'reliable' | 'continuous' = 'reliable') => (
            runtime.sendStreamInput(streamId, payload, lane)
          ),
          setPlayoutPreset: (preset: RemoteWindowQualityPreset) => {
            if (!isCurrent(entry)) return;
            const gameMode = readRemoteWindowGameMode();
            for (const receiver of entry.peerConnection.getReceivers?.() ?? []) {
              if (receiver.track?.kind === 'video') {
                applyVideoReceiverPlayoutBuffer(receiver, preset, entry.pathKind ?? 'unknown', gameMode);
              }
            }
          },
          };
          } catch (error) {
            entry.cancelSetup = undefined;
            cleanupEntry(entry, error instanceof Error ? error.message : String(error));
            throw error instanceof Error ? error : new Error(String(error));
          }
        };
        void runSetup().then(
          (result) => {
            entry.cancelSetup = undefined;
            resolveSetup(result);
          },
          (error) => {
            entry.cancelSetup = undefined;
            rejectSetup(error instanceof Error ? error : new Error(String(error)));
          },
        );
      });
    },

    async addIceCandidate(payload: RemoteWindowStreamIceCandidatePayload) {
      const entry = activeStreams.get(payload.streamId);
      if (!entry || entry.cleanupDone) {
        return false;
      }
      const candidate = {
        candidate: payload.candidate.candidate,
        sdpMid: payload.candidate.sdpMid ?? null,
        sdpMLineIndex: payload.candidate.sdpMLineIndex ?? null,
        usernameFragment: payload.candidate.usernameFragment ?? null,
      };
      if (!entry.remoteDescriptionApplied) {
        entry.pendingIceCandidates.push(candidate);
        return true;
      }
      try {
        await entry.peerConnection.addIceCandidate(candidate);
        return true;
      } catch {
        return false;
      }
    },

    stopStream(streamId: string) {
      const entry = activeStreams.get(streamId.trim());
      if (!entry) {
        return false;
      }
      // Explicit stops are already sent or confirmed by the session owner.
      entry.stopPendingRemote = undefined;
      return cleanupEntry(entry, 'Remote window stream stopped');
    },

    abortPendingSetups(reason = 'Remote window setup aborted by network/transport change', sessionId?: string) {
      const normalizedSessionId = sessionId?.trim() || undefined;
      let aborted = 0;
      for (const entry of Array.from(activeStreams.values())) {
        const tracksReady = entry.trackAttached && (!entry.needsOverview || entry.overviewTrackAttached);
        if (tracksReady) {
          continue;
        }
        if (normalizedSessionId && entry.sessionId && entry.sessionId !== normalizedSessionId) {
          continue;
        }
        if (cleanupEntry(entry, reason)) {
          aborted += 1;
        }
      }
      return aborted;
    },

    probeAndEvictDisconnected(reason = 'Client network changed with disconnected WebRTC peer') {
      let evicted = 0;
      for (const entry of Array.from(activeStreams.values())) {
        const tracksReady = entry.trackAttached && (!entry.needsOverview || entry.overviewTrackAttached);
        if (!tracksReady) {
          continue;
        }
        const connState = entry.peerConnection.connectionState;
        const iceState = entry.peerConnection.iceConnectionState;
        const deadPeer = (
          connState === 'disconnected' || connState === 'failed' || connState === 'closed'
          || iceState === 'disconnected' || iceState === 'failed' || iceState === 'closed'
        );
        const deadChannel = entry.mediaProbeSupported && entry.inputChannel?.readyState !== 'open';
        if (!deadPeer && !deadChannel) {
          continue;
        }
        const detail = deadPeer ? reason : 'Client network changed with closed data channel';
        if (cleanupEntry(entry, detail)) {
          evicted += 1;
          input?.onConnectionLost?.({ streamId: entry.streamId, reason: detail });
        }
      }
      return evicted;
    },

    async getStatsSample(
      streamId: string,
      lane: RemoteWindowVideoLane = 'focus',
    ): Promise<RemoteWindowVideoStatsSample | null> {
      const entry = activeStreams.get(streamId.trim());
      if (
        !entry
        || entry.cleanupDone
        || (lane !== 'focus' && lane !== 'overview')
        || typeof entry.peerConnection.getStats !== 'function'
      ) {
        return null;
      }
      const binding = entry.playbackBindings.get(lane);
      if (!binding) {
        return null;
      }
      const report = await entry.peerConnection.getStats();
      if (!isCurrent(entry) || binding !== entry.playbackBindings.get(lane)) return null;
      const items: Array<RTCStats & Record<string, unknown>> = [];
      report.forEach((item: RTCStats & Record<string, unknown>) => items.push(item));
      const extracted = extractWebRtcStatsSnapshot(
        report as unknown as { forEach: (cb: (r: Record<string, unknown>) => void) => void },
      );
      const sample: RemoteWindowVideoStatsSample = {
        sampledAtMs: nowMs(),
        lane,
        mediaEpoch: binding.mediaEpoch,
        trackId: binding.trackId,
      };
      const inbound = extracted.inboundVideoReports.find((item) =>
        isInboundRtpForLane(entry, lane, item as RTCStats & Record<string, unknown>),
      ) as (RTCStats & Record<string, unknown>) | undefined;
      if (!inbound) {
        return sample;
      }
      const identity = resolveInboundIdentity(entry, lane, inbound);
      if (!identity) {
        return sample;
      }
      sample.ssrc = identity.ssrc;
      sample.mid = identity.mid;
      sample.transportId = typeof inbound.transportId === 'string' ? inbound.transportId : null;
      if (typeof inbound.framesPerSecond === 'number' && Number.isFinite(inbound.framesPerSecond)) {
        sample.framesPerSecond = inbound.framesPerSecond;
      }
      const transport = typeof inbound.transportId === 'string'
        ? items.find((item) => item.type === 'transport' && item.id === inbound.transportId)
        : undefined;
      const selectedCandidatePairId = typeof transport?.selectedCandidatePairId === 'string'
        ? transport.selectedCandidatePairId
        : null;
      sample.selectedCandidatePairId = selectedCandidatePairId;
      sample.peerConnectionState = entry.peerConnection.connectionState ?? null;
      sample.iceConnectionState = entry.peerConnection.iceConnectionState ?? null;
      const selectedPair = selectedCandidatePairId === null
        ? undefined
        : resolveActiveWebRtcCandidatePair({ selectedCandidatePairId, candidatePairs: extracted.candidatePairs }, selectedCandidatePairId);
      if (selectedPair) {
        const lCand = selectedPair.localCandidateId ? extracted.candidates.get(selectedPair.localCandidateId) : undefined;
        const rCand = selectedPair.remoteCandidateId ? extracted.candidates.get(selectedPair.remoteCandidateId) : undefined;
        const nextKind: RemoteWindowPlayoutPathKind = (
          lCand?.candidateType === 'relay' || rCand?.candidateType === 'relay'
            ? 'relay'
            : classifyPathKindFromLabel(`${lCand?.ip ?? ''} ${rCand?.ip ?? ''}`)
        );
        sample.icePathKind = nextKind;
        sample.localCandidateType = lCand?.candidateType ?? null;
        sample.remoteCandidateType = rCand?.candidateType ?? null;
        sample.localCandidateIp = lCand?.ip ?? null;
        sample.remoteCandidateIp = rCand?.ip ?? null;
        if (nextKind !== entry.pathKind) {
          entry.pathKind = nextKind;
          const preset = mapRemoteWindowBitrateTierToQualityPreset(readRemoteWindowBitrateTier());
          const gameMode = readRemoteWindowGameMode();
          for (const receiver of entry.peerConnection.getReceivers?.() ?? []) {
            if (receiver.track?.kind === 'video') {
              applyVideoReceiverPlayoutBuffer(receiver, preset, nextKind, gameMode);
            }
          }
        }
      } else {
        sample.icePathKind = entry.pathKind ?? null;
      }
      sample.rttMs = typeof selectedPair?.currentRoundTripTime === 'number'
        ? selectedPair.currentRoundTripTime * 1000
        : null;
      sample.availableIncomingBitrateBps = typeof selectedPair?.availableIncomingBitrate === 'number'
        ? selectedPair.availableIncomingBitrate
        : null;
      const rawBytesReceived = typeof inbound.bytesReceived === 'number' && Number.isFinite(inbound.bytesReceived)
        ? inbound.bytesReceived
        : null;
      const rawFramesReceived = typeof inbound.framesReceived === 'number' && Number.isFinite(inbound.framesReceived)
        ? inbound.framesReceived
        : null;
      const rawFramesDropped = typeof inbound.framesDropped === 'number' && Number.isFinite(inbound.framesDropped)
        ? inbound.framesDropped
        : null;
      const rawFreezeCount = typeof inbound.freezeCount === 'number' && Number.isFinite(inbound.freezeCount)
        ? inbound.freezeCount
        : null;
      const rawJitterBufferDelay = typeof inbound.jitterBufferDelay === 'number' && Number.isFinite(inbound.jitterBufferDelay)
        ? inbound.jitterBufferDelay
        : null;
      const rawJitterBufferEmittedCount = typeof inbound.jitterBufferEmittedCount === 'number'
        && Number.isFinite(inbound.jitterBufferEmittedCount)
        ? inbound.jitterBufferEmittedCount
        : null;
      const rawPacketsReceived = typeof inbound.packetsReceived === 'number'
        && Number.isFinite(inbound.packetsReceived)
        ? inbound.packetsReceived
        : null;
      const rawPacketsLost = typeof inbound.packetsLost === 'number'
        && Number.isFinite(inbound.packetsLost)
        ? inbound.packetsLost
        : null;
      const previous = entry.statsBaselines.get(lane);
      const sameIdentity = previous !== undefined && sameStatsIdentity(previous, identity);
      // Playback commits mark a binding or size change, not every decoded frame.
      const framesDecoded = typeof inbound.framesDecoded === 'number' && Number.isFinite(inbound.framesDecoded)
        ? inbound.framesDecoded
        : null;
      let decodeStallIntervals = 0;
      let decodeStallStartedAtMs: number | null = null;
      let mediaStallReported = false;
      sample.receivedBitrateBps = null;
      sample.receivedPacketLossRatio = null;
      sample.framesDropped = null;
      sample.freezeCount = null;
      sample.jitterBufferDelayMs = null;
      if (sameIdentity && previous) {
        const elapsedMs = sample.sampledAtMs - previous.sampledAtMs;
        const receiveProgressed = rawFramesReceived !== null
          && previous.framesReceived !== null
          && rawFramesReceived > previous.framesReceived
          && entry.mediaTracks.get(lane)?.readyState !== 'ended';
        const decodeStopped = framesDecoded !== null && framesDecoded === previous.framesDecoded;
        if (receiveProgressed && decodeStopped && elapsedMs > 0) {
          decodeStallIntervals = previous.decodeStallIntervals + 1;
          decodeStallStartedAtMs = previous.decodeStallStartedAtMs ?? previous.sampledAtMs;
        } else {
          decodeStallIntervals = 0;
          decodeStallStartedAtMs = null;
        }
        if (decodeStallIntervals === 1 || decodeStallIntervals === 3) {
          requestMediaActivity(entry, 'keyframe');
        }
        mediaStallReported = decodeStallIntervals >= 4
          && decodeStallStartedAtMs !== null
          && (sample.sampledAtMs - decodeStallStartedAtMs) >= 6_000;
        if (rawBytesReceived !== null && previous.bytesReceived !== null && elapsedMs > 0) {
          sample.receivedBitrateBps = Math.max(
            0,
            (rawBytesReceived - previous.bytesReceived) * 8 * 1000 / elapsedMs,
          );
        }
        if (rawFramesDropped !== null && previous.framesDropped !== null) {
          sample.framesDropped = Math.max(0, rawFramesDropped - previous.framesDropped);
        }
        if (
          rawPacketsReceived !== null
          && previous.packetsReceived !== null
          && rawPacketsLost !== null
          && previous.packetsLost !== null
        ) {
          const receivedDelta = rawPacketsReceived - previous.packetsReceived;
          const lostDelta = rawPacketsLost - previous.packetsLost;
          const totalDelta = receivedDelta + lostDelta;
          if (
            elapsedMs > 0
            && receivedDelta >= 0
            && lostDelta >= 0
            && totalDelta > 0
          ) {
            sample.receivedPacketLossRatio = lostDelta / totalDelta;
          }
        }
        if (rawFreezeCount !== null && previous.freezeCount !== null) {
          sample.freezeCount = Math.max(0, rawFreezeCount - previous.freezeCount);
        }
        if (
          rawJitterBufferDelay !== null
          && previous.jitterBufferDelay !== null
          && rawJitterBufferEmittedCount !== null
          && previous.jitterBufferEmittedCount !== null
        ) {
          const jitterDelayDelta = Math.max(0, rawJitterBufferDelay - previous.jitterBufferDelay);
          const jitterEmittedDelta = Math.max(0, rawJitterBufferEmittedCount - previous.jitterBufferEmittedCount);
          if (jitterEmittedDelta > 0) {
            sample.jitterBufferDelayMs = (jitterDelayDelta / jitterEmittedDelta) * 1000;
          }
        }
      }
      entry.statsBaselines.set(lane, {
        bytesReceived: rawBytesReceived,
        framesReceived: rawFramesReceived,
        framesDecoded,
        decodeStallIntervals,
        decodeStallStartedAtMs,
        mediaStallReported,
        packetsReceived: rawPacketsReceived,
        packetsLost: rawPacketsLost,
        sampledAtMs: sample.sampledAtMs,
        framesDropped: rawFramesDropped,
        freezeCount: rawFreezeCount,
        jitterBufferDelay: rawJitterBufferDelay,
        jitterBufferEmittedCount: rawJitterBufferEmittedCount,
        identity,
      });
      if (sameIdentity && previous && !previous.mediaStallReported && mediaStallReported) {
        input?.onConnectionLost?.({
          streamId: entry.streamId,
          reason: 'Remote window video receive advanced without decoded frame progress',
        });
      }
      return sample;
    },

    async getMediaActivitySample(streamId: string): Promise<RemoteWindowMediaActivitySample | null> {
      const entry = activeStreams.get(streamId.trim());
      const binding = entry?.playbackBindings.get('focus');
      if (!entry || entry.cleanupDone || !binding || typeof entry.peerConnection.getStats !== 'function') return null;
      const report = await entry.peerConnection.getStats();
      if (!isCurrent(entry) || binding !== entry.playbackBindings.get('focus')) return null;
      const extracted = extractWebRtcStatsSnapshot(
        report as unknown as { forEach: (cb: (r: Record<string, unknown>) => void) => void },
      );
      const inbound = extracted.inboundVideoReports.find((item) =>
        isInboundRtpForLane(entry, 'focus', item as RTCStats & Record<string, unknown>));
      const bytesReceived = typeof inbound?.bytesReceived === 'number' && Number.isFinite(inbound.bytesReceived)
        ? inbound.bytesReceived
        : null;
      const peerDisconnected = entry.peerConnection.connectionState === 'disconnected'
        || entry.peerConnection.connectionState === 'failed'
        || entry.peerConnection.connectionState === 'closed'
        || entry.peerConnection.iceConnectionState === 'disconnected'
        || entry.peerConnection.iceConnectionState === 'failed'
        || entry.peerConnection.iceConnectionState === 'closed';
      const peerChannelClosed = entry.mediaProbeSupported && entry.inputChannel?.readyState !== 'open';
      // The control channel may be ready before the first inbound RTP report.
      // Preserve the keyframe request port without inventing a byte counter.
      if (bytesReceived === null && entry.framesSent === undefined && !peerDisconnected && !peerChannelClosed) return null;
      // Legacy senders expose progress via RTCP sender reports. Only the
      // outbound report paired with this inbound video SSRC is evidence.
      let packetsSent: number | undefined;
      if (entry.framesSent === undefined && typeof inbound?.ssrc === 'number') {
        report.forEach(item => {
          const remote = item as RTCStats & Record<string, unknown>;
          if (remote.type === 'remote-outbound-rtp' && remote.ssrc === inbound.ssrc
            && (remote.kind === undefined || remote.kind === 'video')
            && typeof remote.packetsSent === 'number' && Number.isSafeInteger(remote.packetsSent)) {
            packetsSent = remote.packetsSent;
          }
        });
      }
      requestMediaActivity(entry, 'sample');
      return {
        streamId: entry.streamId,
        lane: 'focus',
        mediaEpoch: binding.mediaEpoch,
        trackId: binding.trackId,
        bytesReceived,
        framesDecoded: typeof inbound?.framesDecoded === 'number' && Number.isFinite(inbound.framesDecoded)
          ? inbound.framesDecoded : undefined,
        framesSent: entry.framesSent,
        packetsSent,
        ...(entry.mediaProbeSupported ? { peerProbeReplies: entry.mediaProbeReplies } : {}),
        ...(peerChannelClosed ? { peerChannelClosed: true } : {}),
        ...(peerDisconnected ? { peerDisconnected: true } : {}),
        requestKeyframe: () => isCurrent(entry)
          && binding === entry.playbackBindings.get('focus')
          && requestMediaActivity(entry, 'keyframe'),
        sampledAtMs: nowMs(),
      };
    },

    sendStreamInput(
      streamId: string,
      envelope: unknown,
      lane: 'reliable' | 'continuous' = 'reliable',
    ): boolean {
      const entry = activeStreams.get(streamId);
      if (!entry || !isCurrent(entry)) {
        return false;
      }
      const preferredChannel = lane === 'continuous'
        ? (entry.fastInputChannel && entry.fastInputChannel.readyState === 'open'
            ? entry.fastInputChannel
            : entry.inputChannel)
        : entry.inputChannel;
      if (
        !preferredChannel
        || preferredChannel.readyState !== 'open'
        || (typeof preferredChannel.bufferedAmount === 'number' && preferredChannel.bufferedAmount >= DATA_CHANNEL_BUFFERED_LIMIT_BYTES)
      ) {
        return false;
      }
      try {
        preferredChannel.send(JSON.stringify(envelope));
        return true;
      } catch {
        return false;
      }
    },

    handleStatus(payload: { streamId: string; phase: 'starting' | 'streaming' | 'stopped' }) {
      if (payload.phase !== 'stopped') {
        return activeStreams.has(payload.streamId);
      }
      return runtime.stopStream(payload.streamId);
    },

    dispose(reason = 'Remote window receiver disposed') {
      for (const entry of Array.from(activeStreams.values())) {
        cleanupEntry(entry, reason);
      }
    },

    getActiveStreamIds() {
      return Array.from(activeStreams.keys());
    },
  };

  return runtime;
}

export type RemoteWindowReceiverRuntime = ReturnType<typeof createRemoteWindowReceiverRuntime>;
