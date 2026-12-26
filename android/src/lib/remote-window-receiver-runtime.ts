// @policy-table
import { setConnectionTaskRequired } from './connection-task';
import { reconcileReceiverMediaPlanChip } from './remote-window-receiver-plan-chips';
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
  attachRemoteAudioBinaryChannel,
  classifyReceiverCandidatePathKind,
  createLocalIceTrickleGate,
  createReceiverPeerLifecycleMonitor,
  createReceiverPlayoutController,
  createReceiverStatsTracker,
  isAndroidRemoteTarget,
  negotiateRemoteWindowReceiverOffer,
  readReceiverInboundCounters,
  readAutoRemoteAudioEnabled,
  readRemoteWindowGameMode,
  resolveActiveWebRtcCandidatePair,
  resolveReceiverPeerHealth,
  resolveWebRtcDataChannelRole,
  sendReceiverMediaControl,
  sendVirtualMicBinaryFrame,
  WEBRTC_DISCONNECTED_GRACE_MS,
  type LocalIceTrickleGate,
  type ReceiverPeerLifecycleMonitor,
  type ReceiverPeerLostEvent,
  type ReceiverPlayoutController,
  type ReceiverStatsTracker,
  type RemoteAudioPlaybackController,
  type RemoteWindowQualityPreset,
  extractWebRtcStatsSnapshot,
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
  peerConnectionState?: string | null;
  iceConnectionState?: string | null;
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

interface LaneStatsState {
  tracker: ReceiverStatsTracker;
  identity: {
    mediaEpoch: number;
    trackId: string;
    ssrc: number | null;
    mid: string | null;
  };
}

function formatPeerLostReason(event: ReceiverPeerLostEvent): string {
return (event.cause === 'grace-expired') ? (() => { return 'WebRTC connection disconnected'; })() : (() => {
return event.source === 'ice'
    ? `WebRTC ICE connection ${event.iceConnectionState}`
    : `WebRTC connection ${event.connectionState}`;
})();
}

const isPeerUnhealthy = (peer: { readonly connectionState?: string | null; readonly iceConnectionState?: string | null }) => {
  const health = resolveReceiverPeerHealth(peer);
  return health === 'dead' || health === 'disconnected';
};

const DATA_CHANNEL_BUFFERED_LIMIT_BYTES = 64 * 1024;

type RemoteAudioSendVmicFn = (pcm16: Int16Array | Uint8Array, sampleRate: number) => boolean;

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
  audioChannel: RTCDataChannel | null;
  detachAudioChannel: (() => void) | null;
  sendVmicGlobal: RemoteAudioSendVmicFn | null;
  mediaStream: MediaStream;
  overviewMediaStream: MediaStream | null;
  cleanupDone: boolean;
  needsOverview: boolean;
  playoutPreset?: RemoteWindowQualityPreset;
  playout: ReceiverPlayoutController;
  iceTrickle: LocalIceTrickleGate;
  peerLifecycle: ReceiverPeerLifecycleMonitor;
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
  relayOnly: boolean;
  cancelNegotiation?: (reason: Error) => void;
  cancelSetup?: (reason: Error) => void;
  stopPendingRemote?: (streamId: string) => Promise<void>;
  trackWaitStartedAt: number | null;
  resolveTrack: ((result: { mediaStream: MediaStream; overviewMediaStream: MediaStream | null }) => void) | null;
  rejectTrack: ((error: Error) => void) | null;
  laneStats: Map<RemoteWindowVideoLane, LaneStatsState>;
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
      ((e.overviewMediaStream && typeof e.overviewMediaStream.addTrack === 'function') ? (() => {
        e.overviewMediaStream.addTrack(track);
      })() : undefined);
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
      ((typeof e.mediaStream.addTrack === 'function') ? (() => {
        const existingTracks = new Set(e.mediaStream.getTracks());
        ((!existingTracks.has(track)) ? (() => {
          e.mediaStream.addTrack(track);
        })() : undefined);
      })() : undefined);
    },
    markAttached: (e, nowMs) => {
      e.trackAttached = true;
      e.focusTrackAttachedAt ??= nowMs;
    },
  },
});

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
return (!description || description.type !== expectedType || typeof description.sdp !== 'string') ? (() => {
    throw new Error(`Remote window receiver expected ${expectedType} description`);
  })() : (() => {
return {
    type: expectedType,
    sdp: description.sdp,
  };
})();
}

function resolvePeerConnectionFactory(
  factory?: (configuration: RTCConfiguration) => RTCPeerConnection,
) {
return (factory) ? (() => {
    return factory;
  })() : (typeof globalThis.RTCPeerConnection !== 'function') ? (() => {
    throw new Error('Remote window receiver requires RTCPeerConnection');
  })() : (() => {
return (configuration: RTCConfiguration) => new globalThis.RTCPeerConnection(configuration);
})();
}

function resolveMediaStreamFactory(factory?: () => MediaStream) {
return (factory) ? (() => {
    return factory;
  })() : (typeof globalThis.MediaStream !== 'function') ? (() => {
    throw new Error('Remote window receiver requires MediaStream');
  })() : (() => {
return () => new globalThis.MediaStream();
})();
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
  onAudioBinaryFrame?: (frame: ArrayBuffer | Uint8Array, streamId: string) => void;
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
      for (let __policyOnce3 = (registeredLane === lane && typeof transceiver.mid === 'string') ? 1 : 0; __policyOnce3-- > 0;) {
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
return (!binding) ? (() => {
      return false;
    })() : (() => {
__policyT1: for (const otherLane of ['focus', 'overview'] as const) {
      for (let __policyOnce4 = (otherLane === lane) ? 1 : 0; __policyOnce4-- > 0;) {
        continue __policyT1;
      }
      const otherBinding = entry.playbackBindings.get(otherLane);
      for (let __policyOnce5 = (otherBinding && typeof item.trackIdentifier === 'string' && item.trackIdentifier === otherBinding.trackId) ? 1 : 0; __policyOnce5-- > 0;) {
        return false;
      }
      const otherMid = resolveLaneTransceiverMid(entry, otherLane);
      for (let __policyOnce6 = (otherMid !== null && typeof item.mid === 'string' && item.mid === otherMid) ? 1 : 0; __policyOnce6-- > 0;) {
        return false;
      }
    }
return (typeof item.trackIdentifier === 'string' && item.trackIdentifier === binding.trackId) ? (() => {
      return true;
    })() : (() => {
const laneMid = resolveLaneTransceiverMid(entry, lane);
return laneMid !== null && typeof item.mid === 'string' && item.mid === laneMid;
})();
})();
};

  const resolveInboundIdentity = (
    entry: ActiveRemoteWindowReceiverStream,
    lane: RemoteWindowVideoLane,
    item: RTCStats & Record<string, unknown>,
  ) => {
const binding = entry.playbackBindings.get(lane);
return (!binding) ? (() => {
      return null;
    })() : (() => {
return {
      mediaEpoch: binding.mediaEpoch,
      trackId: binding.trackId,
      ssrc: typeof item.ssrc === 'number' && Number.isFinite(item.ssrc) ? item.ssrc : null,
      mid: typeof item.mid === 'string' ? item.mid : resolveLaneTransceiverMid(entry, lane),
    };
})();
};

  const sameStatsIdentity = (
    previous: LaneStatsState,
    current: LaneStatsState['identity'],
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
return (entry.cleanupDone) ? (() => {
      return false;
    })() : (() => {
entry.cleanupDone = true;
entry.cancelNegotiation?.(new Error(reason));
entry.cancelSetup?.(new Error(reason));
entry.cancelSetup = undefined;
((entry.stopPendingRemote) ? (() => {
      void entry.stopPendingRemote(entry.streamId).catch(cleanupError => {
        console.warn('Remote window failed startup cleanup', entry.streamId, cleanupError);
      });
      entry.stopPendingRemote = undefined;
    })() : undefined);
activeStreams.delete(entry.streamId);
setConnectionTaskRequired(entry, false);
for (const timeoutId of entry.trackTimeoutIds.values()) {
      clearTimeoutFn(timeoutId);
    }
entry.trackTimeoutIds.clear();
entry.iceTrickle.clear();
entry.peerLifecycle.dispose();
const pendingReject = entry.rejectTrack;
entry.resolveTrack = null;
entry.rejectTrack = null;
((pendingReject) ? (() => {
      pendingReject(new Error(reason));
    })() : undefined);
entry.peerConnection.onicecandidate = null;
entry.peerConnection.ontrack = null;
entry.peerConnection.ondatachannel = null;
entry.peerConnection.onconnectionstatechange = null;
entry.peerConnection.oniceconnectionstatechange = null;
((entry.inputChannel) ? (() => {
      try {
        entry.inputChannel.close();
      } catch {
        // Ignore DataChannel close errors during teardown.
      }
      entry.inputChannel = null;
    })() : undefined);
((entry.fastInputChannel) ? (() => {
      try {
        entry.fastInputChannel.close();
      } catch {
        // Ignore DataChannel close errors during teardown.
      }
      entry.fastInputChannel = null;
    })() : undefined);
((entry.detachAudioChannel) ? (() => {
      entry.detachAudioChannel();
      entry.detachAudioChannel = null;
    })() : undefined);
((entry.sendVmicGlobal && typeof window !== 'undefined') ? (() => {
      const win = window as unknown as { __ztermRemoteAudioSendVmic?: RemoteAudioSendVmicFn };
      ((win.__ztermRemoteAudioSendVmic === entry.sendVmicGlobal) ? (() => {
        win.__ztermRemoteAudioSendVmic = undefined;
      })() : undefined);
      entry.sendVmicGlobal = null;
    })() : undefined);
((entry.audioChannel) ? (() => {
      try {
        entry.audioChannel.close();
      } catch {
        // Ignore DataChannel close errors during teardown.
      }
      entry.audioChannel = null;
    })() : undefined);
entry.mediaTracks.clear();
__policyT2: for (const track of entry.mediaStream.getTracks()) {
      for (let __policyOnce14 = (entry.retiredMediaTracks.has(track)) ? 1 : 0; __policyOnce14-- > 0;) {
        continue __policyT2;
      }
      try {
        track.stop();
      } catch {
        // Track cleanup must not mask the stream cleanup path.
      }
    }
for (let __policyOnce3 = (entry.overviewMediaStream) ? 1 : 0; __policyOnce3-- > 0;) {
      __policyT3: for (const track of entry.overviewMediaStream!.getTracks()) {
        for (let __policyOnce15 = (entry.retiredMediaTracks.has(track)) ? 1 : 0; __policyOnce15-- > 0;) {
          continue __policyT3;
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
})();
};

  const waitForRequiredTracks = (entry: ActiveRemoteWindowReceiverStream) => new Promise<{ mediaStream: MediaStream; overviewMediaStream: MediaStream | null }>((resolve, reject) => {
const tryResolve = () => {
      ((entry.trackAttached && (!entry.needsOverview || entry.overviewTrackAttached)) ? (() => {
        entry.resolveTrack = null;
        entry.rejectTrack = null;
        resolve({
          mediaStream: entry.mediaStream,
          overviewMediaStream: entry.needsOverview ? entry.overviewMediaStream : null,
        });
      })() : undefined);
    };
return (entry.trackAttached && (!entry.needsOverview || entry.overviewTrackAttached)) ? (() => {
      tryResolve();
      return;
    })() : (() => {
entry.resolveTrack = tryResolve;
entry.rejectTrack = reject;
})();
});

  const armTrackTimeouts = (entry: ActiveRemoteWindowReceiverStream) => {
    entry.trackWaitStartedAt ??= nowMs();
    __policyT4: for (const role of entry.requiredLaneRoles) {
      const attached = role === 'focus' ? entry.trackAttached : entry.overviewTrackAttached;
      for (let __policyOnce17 = (!isCurrent(entry) || attached || entry.trackTimeoutIds.has(role)) ? 1 : 0; __policyOnce17-- > 0;) {
        continue __policyT4;
      }
      const timeoutId = setTimeoutFn(() => {
return (!isCurrent(entry) || (role === 'focus' ? entry.trackAttached : entry.overviewTrackAttached)) ? (() => {
          return;
        })() : (() => {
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
})();
}, trackTimeoutMs);
      entry.trackTimeoutIds.set(role, timeoutId);
    }
    return entry.trackTimeoutIds.size > 0;
  };

  const attachTrack = (
    entry: ActiveRemoteWindowReceiverStream,
    event: RTCTrackEvent,
  ) => {
return (!isCurrent(entry) || event.track?.kind !== 'video') ? (() => {
      return;
    })() : (() => {
entry.playout.applyToReceiver(event.receiver);
const eventStream = Array.isArray(event.streams) ? event.streams[0] : undefined;
let binding: RemoteWindowStreamMediaBinding | undefined;
for (let __policyOnce1 = (entry.protocolVersion === 2) ? 1 : 0; __policyOnce1-- > 0;) {
      let lane = event.transceiver ? entry.laneTransceivers.get(event.transceiver) : undefined;
      for (let __policyOnce4 = (!lane && event.transceiver?.mid !== null && event.transceiver?.mid !== undefined) ? 1 : 0; __policyOnce4-- > 0;) {
        __policyT5: for (const [registeredTransceiver, registeredLane] of entry.laneTransceivers) {
          for (let __policyOnce18 = (registeredTransceiver.mid === event.transceiver.mid) ? 1 : 0; __policyOnce18-- > 0;) {
            lane = registeredLane;
            break __policyT5;
          }
        }
      }
      ((!lane && event.transceiver) ? (() => {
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
        ((!lane && typeof event.transceiver.mid === 'string' && /^\d+$/.test(event.transceiver.mid)) ? (() => {
          const mLineIndex = Number(event.transceiver.mid);
          ((Number.isSafeInteger(mLineIndex) && mLineIndex >= 0) ? (() => {
            lane = entry.requiredLaneRoles[mLineIndex];
          })() : undefined);
        })() : undefined);
      })() : undefined);
      binding = lane ? entry.mediaBindings.find((item) => item.role === lane) : undefined;
      for (let __policyOnce20 = (!binding) ? 1 : 0; __policyOnce20-- > 0;) {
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
const isOverview = entry.protocolVersion === 2
      ? binding!.role === 'overview'
      : Boolean(eventStream && eventStream.id === 'overview');
return ((isOverview ? entry.overviewTrackAttached : entry.trackAttached)) ? (() => {
      cleanupEntry(entry, `Remote window receiver received duplicate ${isOverview ? 'overview' : 'focus'} track`);
      return;
    })() : (() => {
const laneKey: RemoteWindowVideoLane = isOverview ? 'overview' : 'focus';
const laneAdapter = RECEIVER_TRACK_LANE_ADAPTER_TABLE[laneKey];
const mediaStream = eventStream ?? laneAdapter.getPrimaryStream(entry) ?? laneAdapter.getFallbackStream(entry);
return (!mediaStream) ? (() => {
      cleanupEntry(entry, `Remote window receiver received ${laneKey} track without media stream`);
      return;
    })() : (() => {
((eventStream) ? (() => {
      laneAdapter.bindEventStream(entry, eventStream);
    })() : (() => {
      laneAdapter.appendTrack(entry, event.track);
    })());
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
((timeoutId !== undefined) ? (() => {
      clearTimeoutFn(timeoutId);
      entry.trackTimeoutIds.delete(attachedRole);
    })() : undefined);
((entry.trackAttached && (!entry.needsOverview || entry.overviewTrackAttached)) ? (() => {
      const resolveTrack = entry.resolveTrack;
      entry.resolveTrack = null;
      entry.rejectTrack = null;
      resolveTrack?.({
        mediaStream: entry.mediaStream,
        overviewMediaStream: entry.needsOverview ? entry.overviewMediaStream : null,
      });
    })() : undefined);
})();
})();
})();
};

  const assertCurrent = (entry: ActiveRemoteWindowReceiverStream) => {
return (!isCurrent(entry)) ? (() => {
      throw new Error('Remote window stream was closed before receiver setup completed');
    })() : (() => {
})();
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
return (entry.framesSent === undefined) ? (() => { return false; })() : (() => {
return sendReceiverMediaControl(entry.inputChannel, operation);
})();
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
return (!streamId) ? (() => {
        throw new Error('Remote window receiver requires streamId');
      })() : (activeStreams.has(streamId)) ? (() => {
        throw new Error(`Remote window stream already exists: ${streamId}`);
      })() : (async () => {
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
        audioChannel: null,
        detachAudioChannel: null,
        sendVmicGlobal: null,
        mediaStream,
        overviewMediaStream: null,
        cleanupDone: false,
        needsOverview,
        playout: createReceiverPlayoutController({
          getReceivers: () => peerConnection.getReceivers?.() ?? [],
          readPreset: () => entry.playoutPreset ?? mapRemoteWindowBitrateTierToQualityPreset(readRemoteWindowBitrateTier()),
          readGameMode: () => readRemoteWindowGameMode() || isAndroidRemoteTarget(options.target),
        }),
        iceTrickle: createLocalIceTrickleGate({
          readIceConnectionState: () => peerConnection.iceConnectionState,
          setTimeoutFn,
          clearTimeoutFn,
        }),
        peerLifecycle: createReceiverPeerLifecycleMonitor({
          peer: peerConnection,
          graceMs: WEBRTC_DISCONNECTED_GRACE_MS,
          setTimeoutFn,
          clearTimeoutFn,
          onLost: (event) => {
return (!isCurrent(entry)) ? (() => { return; })() : (() => {
const reason = formatPeerLostReason(event);
cleanupEntry(entry, reason);
input?.onConnectionLost?.({ streamId, reason });
})();
},
        }),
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
        relayOnly: options.iceTransportPolicy === 'relay',
        trackWaitStartedAt: null,
        resolveTrack: null,
        rejectTrack: null,
        laneStats: new Map(),
      };
activeStreams.set(streamId, entry);
setConnectionTaskRequired(entry, true);
return new Promise<RemoteWindowReceiverStartResult>((resolveSetup, rejectSetup) => {
        entry.cancelSetup = (reason: Error) => {
          ((entry.cancelSetup) ? (() => {
            entry.cancelSetup = undefined;
          })() : undefined);
          rejectSetup(reason);
        };
        const runSetup = async (): Promise<RemoteWindowReceiverStartResult> => {
          try {
        // 双流：组合 target 协商两个 video transceiver（focus + overview）
        for (const lane of mediaPlanContract.lanes) {
          const transceiver = peerConnection.addTransceiver('video', { direction: 'recvonly' });
          entry.laneTransceivers.set(transceiver, lane.role);
          ((!lane.requiredForStart) ? (() => {
            throw new Error(`Remote window media lane is not start-gated: ${lane.role}`);
          })() : undefined);
        }
        peerConnection.onicecandidate = (event) => {
return (!isCurrent(entry) || !event.candidate) ? (() => {
            return;
          })() : (() => {
const candidate = normalizeLocalCandidate(event.candidate);
const emitLocalCandidate = () => {
return (!isCurrent(entry)) ? (() => {
              return;
            })() : (!entry.remoteStartDispatched || !entry.remoteRequestId) ? (() => {
              entry.pendingLocalIceCandidates.push(candidate);
              return;
            })() : (() => {
try {
              options.sendIceCandidate(candidate, entry.remoteRequestId);
            } catch {
              // Transport may close while trickling ICE; stream lifecycle handles teardown.
            }
})();
};
const rawCandidate = typeof event.candidate.candidate === 'string' ? event.candidate.candidate : '';
entry.iceTrickle.submit(rawCandidate, emitLocalCandidate, { staggered: !entry.relayOnly });
})();
};
        peerConnection.ontrack = (event) => attachTrack(entry, event);
        peerConnection.ondatachannel = (event) => {
return (!isCurrent(entry)) ? (() => { return; })() : (() => {
const detachAudio = attachRemoteAudioBinaryChannel(
            event.channel,
            (frame) => {
return (input?.onAudioBinaryFrame) ? (() => {
                input.onAudioBinaryFrame(frame, entry.streamId);
                return;
              })() : (() => {
const player = typeof window !== 'undefined' && readAutoRemoteAudioEnabled()
                ? (window as unknown as { __ztermRemoteAudioPlayer?: RemoteAudioPlaybackController }).__ztermRemoteAudioPlayer
                : undefined;
player?.pushPcm16Binary(frame);
})();
},
            () => isCurrent(entry) && event.channel === entry.audioChannel,
          );
return (detachAudio) ? (() => {
            entry.detachAudioChannel?.();
            entry.audioChannel = event.channel;
            entry.detachAudioChannel = detachAudio;
            ((typeof window !== 'undefined') ? (() => {
              const sendVmic: RemoteAudioSendVmicFn = (pcm16, sampleRate) => (
                isCurrent(entry) && entry.audioChannel === event.channel
                  ? sendVirtualMicBinaryFrame(entry.audioChannel, pcm16, sampleRate)
                  : false
              );
              entry.sendVmicGlobal = sendVmic;
              (window as unknown as { __ztermRemoteAudioSendVmic?: RemoteAudioSendVmicFn }).__ztermRemoteAudioSendVmic = sendVmic;
            })() : undefined);
            return;
          })() : (() => {
const role = resolveWebRtcDataChannelRole(event.channel?.label);
((role?.slot === 'reliableInput') ? (() => {
            const channel = event.channel;
            entry.inputChannel = channel;
            entry.framesSent = undefined;
            channel.onmessage = ({ data }) => {
return (!isCurrent(entry) || channel !== entry.inputChannel || typeof data !== 'string') ? (() => { return; })() : (() => {
const match = /^zterm-media-v1:(\d+)$/.exec(data);
((match && Number.isSafeInteger(Number(match[1]))) ? (() => {
                entry.framesSent = Number(match[1]);
                entry.mediaProbeSupported = true;
                entry.mediaProbeReplies += 1;
              })() : undefined);
})();
};
          })() : undefined);
((role?.slot === 'fastInput') ? (() => { entry.fastInputChannel = event.channel; })() : undefined);
})();
})();
};
        peerConnection.oniceconnectionstatechange = () => {
          ((isCurrent(entry)) ? (() => { entry.peerLifecycle.observe('ice'); })() : undefined);
        };
        peerConnection.onconnectionstatechange = () => {
          ((isCurrent(entry)) ? (() => { entry.peerLifecycle.observe('connection'); })() : undefined);
        };
        const trackPromise = waitForRequiredTracks(entry);
        trackPromise.catch(() => undefined);
        let startedPromise!: Promise<RemoteWindowStreamStartedPayload | RemoteWindowStreamStartedOfferV2Payload>;
        for (const __policyCond31 of [(options.protocolVersion === 2)]) { for (let __policyOnce31 = __policyCond31 ? 1 : 0; __policyOnce31-- > 0;) {
          startedPromise = options.startRemote(undefined as unknown as RemoteWindowStreamRtcDescription);
        } for (let __policyElse31 = __policyCond31 ? 0 : 1; __policyElse31-- > 0;) {
          const offer = await awaitNegotiation(entry, peerConnection.createOffer());
          assertCurrent(entry);
          await awaitNegotiation(entry, peerConnection.setLocalDescription(offer));
          assertCurrent(entry);
          const localOffer = normalizeRtcDescription(peerConnection.localDescription || offer, 'offer');
          startedPromise = options.startRemote(localOffer);
        } }
        entry.remoteStartDispatched = true;
        const started = await startedPromise;
        assertCurrent(entry);
        entry.captureStartedAt = Date.now();
        ((started.streamId !== streamId) ? (() => {
          throw new Error(`Remote window stream id mismatch: expected ${streamId}, got ${started.streamId}`);
        })() : undefined);
        entry.remoteRequestId = started.requestId;
        entry.stopPendingRemote = options.stopRemote;
        ((started.targetId !== options.target.streamTargetId) ? (() => {
          throw new Error(`Remote window target mismatch: expected ${options.target.streamTargetId}, got ${started.targetId}`);
        })() : undefined);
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
        ((started.mediaPlanVersion !== mediaPlanContract.version) ? (() => {
          throw new Error(`Remote window media plan version mismatch: expected ${mediaPlanContract.version}, got ${String(started.mediaPlanVersion)}`);
        })() : undefined);
        const reconcile = reconcileReceiverMediaPlanChip(planCtx);
        ((!reconcile.matched) ? (() => {
          throw new Error(`Remote window media plan mismatch: expected ${mediaPlan}, got ${started.mediaPlan}`);
        })() : undefined);
        ((reconcile.ruleId === 'serverDowngradedToSingleFocus') ? (() => {
          entry.needsOverview = false;
          entry.requiredLaneRoles = ['focus'];
        })() : undefined);
        for (const __policyCond7 of [(options.protocolVersion === 2)]) { for (let __policyOnce7 = __policyCond7 ? 1 : 0; __policyOnce7-- > 0;) {
          ((!('offer' in started) || !Array.isArray(started.mediaBindings)
            || started.mediaBindings.length !== entry.requiredLaneRoles.length) ? (() => {
            throw new Error('Remote window media bindings do not cover the required lanes');
          })() : undefined);
          const roles = new Set<string>();
          const streamIds = new Set<string>();
          const trackIds = new Set<string>();
          for (const binding of started.mediaBindings) {
            ((!binding || !entry.requiredLaneRoles.includes(binding.role) || roles.has(binding.role)
              || binding.epoch !== 0
              || typeof binding.mediaStreamId !== 'string' || !binding.mediaStreamId.trim() || streamIds.has(binding.mediaStreamId)
              || typeof binding.trackId !== 'string' || !binding.trackId.trim() || trackIds.has(binding.trackId)) ? (() => {
              throw new Error('Remote window media bindings contain invalid or duplicate identities');
            })() : undefined);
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
          ((!options.sendAnswer) ? (() => {
            throw new Error('Remote window v2 receiver requires an answer sender');
          })() : undefined);
          await options.sendAnswer({
            requestId: started.requestId,
            streamId: started.streamId,
            mediaPlanVersion: 2,
            answer: normalizedAnswer,
          });
        } for (let __policyElse7 = __policyCond7 ? 0 : 1; __policyElse7-- > 0;) {
          const answer = normalizeRtcDescription((started as RemoteWindowStreamStartedPayload).answer, 'answer');
          await awaitNegotiation(entry, peerConnection.setRemoteDescription(answer));
        } }
        assertCurrent(entry);
        entry.answerAppliedAt = Date.now();
        entry.remoteDescriptionApplied = true;
        const queuedIce = entry.pendingIceCandidates.splice(0);
        for (let __policyOnce40 = (queuedIce.length) ? 1 : 0; __policyOnce40-- > 0;) {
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
        ((entry.captureStartedAt === null
          || entry.answerAppliedAt === null
          || entry.focusTrackAttachedAt === null
          || (entry.needsOverview && entry.overviewTrackAttachedAt === null)) ? (() => {
          throw new Error('Remote window receiver startup telemetry is incomplete');
        })() : undefined);
        const bindings = Object.freeze(
          [...entry.playbackBindings.values()].map((binding) => Object.freeze({ ...binding })),
        );
        const commitDecodedFrame = (commit: DecodedFrameCommit) => {
return (!isCurrent(entry)
            || !Number.isFinite(commit.frameId)
            || commit.frameId < 0
            || !Number.isFinite(commit.width)
            || commit.width <= 0
            || !Number.isFinite(commit.height)
            || commit.height <= 0
            || commit.streamId !== entry.streamId
            || commit.mediaPlanVersion !== entry.protocolVersion) ? (() => {
            return false;
          })() : (() => {
const binding = entry.playbackBindings.get(commit.lane);
return (!binding
            || binding.mediaEpoch !== commit.mediaEpoch
            || binding.trackId !== commit.trackId) ? (() => {
            return false;
          })() : (() => {
const previousFrameId = entry.committedFrameIds.get(commit.lane);
return (previousFrameId !== undefined && commit.frameId <= previousFrameId) ? (() => {
            return false;
          })() : (() => {
entry.committedFrameIds.set(commit.lane, commit.frameId);
input?.onDecodedFrameCommit?.(Object.freeze({ ...commit }));
return true;
})();
})();
})();
};
        const replaceLaneBinding = async (
          replacement: RemoteWindowStreamMediaBinding,
          replacementOffer: RemoteWindowStreamRtcDescription,
          sendAnswer: (answer: RemoteWindowStreamAnswerV2Payload) => void | Promise<void>,
        ) => {
return (options.protocolVersion !== 2
            || !entry.requiredLaneRoles.includes(replacement.role)
            || !Number.isInteger(replacement.epoch)
            || replacement.epoch < 0
            || !replacement.mediaStreamId.trim()
            || !replacement.trackId.trim()) ? (() => {
            return false;
          })() : (async () => {
const current = entry.mediaBindings.find((binding) => binding.role === replacement.role);
return (!current || replacement.epoch <= current.epoch) ? (() => {
            return false;
          })() : (async () => {
const duplicateIdentity = entry.mediaBindings.some((binding) => binding.role !== replacement.role
            && (binding.mediaStreamId === replacement.mediaStreamId || binding.trackId === replacement.trackId));
return (duplicateIdentity) ? (() => {
            return false;
          })() : (async () => {
const oldTrack = entry.mediaTracks.get(replacement.role);
((oldTrack) ? (() => {
            try {
              oldTrack.stop();
            } catch {
              // Retirement is exact-once even when track cleanup throws.
            }
            entry.retiredMediaTracks.add(oldTrack);
            entry.mediaTracks.delete(replacement.role);
          })() : undefined);
entry.playbackBindings.delete(replacement.role);
entry.laneStats.delete(replacement.role);
entry.committedFrameIds.delete(replacement.role);
((replacement.role === 'focus') ? (() => {
            entry.trackAttached = false;
            entry.focusTrackAttachedAt = null;
          })() : (() => {
            entry.overviewTrackAttached = false;
            entry.overviewTrackAttachedAt = null;
          })());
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
})();
})();
})();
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
return (!isCurrent(entry)) ? (() => { return; })() : (() => {
entry.playoutPreset = preset;
entry.playout.reapply();
})();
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
})();
},

    async addIceCandidate(payload: RemoteWindowStreamIceCandidatePayload) {
const entry = activeStreams.get(payload.streamId);
return (!entry || entry.cleanupDone) ? (() => {
        return false;
      })() : (async () => {
const candidate = {
        candidate: payload.candidate.candidate,
        sdpMid: payload.candidate.sdpMid ?? null,
        sdpMLineIndex: payload.candidate.sdpMLineIndex ?? null,
        usernameFragment: payload.candidate.usernameFragment ?? null,
      };
return (!entry.remoteDescriptionApplied) ? (() => {
        entry.pendingIceCandidates.push(candidate);
        return true;
      })() : (async () => {
try {
        await entry.peerConnection.addIceCandidate(candidate);
        return true;
      } catch {
        return false;
      }
})();
})();
},

    stopStream(streamId: string) {
const entry = activeStreams.get(streamId.trim());
return (!entry) ? (() => {
        return false;
      })() : (() => {
entry.stopPendingRemote = undefined;
return cleanupEntry(entry, 'Remote window stream stopped');
})();
},

    abortPendingSetups(reason = 'Remote window setup aborted by network/transport change', sessionId?: string) {
      const normalizedSessionId = sessionId?.trim() || undefined;
      let aborted = 0;
      __policyT6: for (const entry of Array.from(activeStreams.values())) {
        const tracksReady = entry.trackAttached && (!entry.needsOverview || entry.overviewTrackAttached);
        for (let __policyOnce44 = (tracksReady) ? 1 : 0; __policyOnce44-- > 0;) {
          continue __policyT6;
        }
        for (let __policyOnce45 = (normalizedSessionId && entry.sessionId && entry.sessionId !== normalizedSessionId) ? 1 : 0; __policyOnce45-- > 0;) {
          continue __policyT6;
        }
        ((cleanupEntry(entry, reason)) ? (() => {
          aborted += 1;
        })() : undefined);
      }
      return aborted;
    },

    probeAndEvictDisconnected(reason = 'Client network changed with disconnected WebRTC peer') {
      let evicted = 0;
      __policyT7: for (const entry of Array.from(activeStreams.values())) {
        const tracksReady = entry.trackAttached && (!entry.needsOverview || entry.overviewTrackAttached);
        for (let __policyOnce47 = (!tracksReady) ? 1 : 0; __policyOnce47-- > 0;) {
          continue __policyT7;
        }
        const deadPeer = isPeerUnhealthy(entry.peerConnection);
        const channelState = entry.inputChannel?.readyState;
        const channelExplicitlyClosed = entry.inputChannel !== null
          && (channelState === 'closing' || channelState === 'closed');
        const deadChannel = channelExplicitlyClosed
          || (entry.mediaProbeSupported && channelState !== 'open');
        for (let __policyOnce48 = (!deadPeer && !deadChannel) ? 1 : 0; __policyOnce48-- > 0;) {
          continue __policyT7;
        }
        const detail = deadPeer ? reason : 'Client network changed with closed data channel';
        ((cleanupEntry(entry, detail)) ? (() => {
          evicted += 1;
          input?.onConnectionLost?.({ streamId: entry.streamId, reason: detail });
        })() : undefined);
      }
      return evicted;
    },

    async getStatsSample(
      streamId: string,
      lane: RemoteWindowVideoLane = 'focus',
    ): Promise<RemoteWindowVideoStatsSample | null> {
const entry = activeStreams.get(streamId.trim());
return (!entry
        || entry.cleanupDone
        || (lane !== 'focus' && lane !== 'overview')
        || typeof entry.peerConnection.getStats !== 'function') ? (() => {
        return null;
      })() : (async () => {
const binding = entry.playbackBindings.get(lane);
return (!binding) ? (() => {
        return null;
      })() : (async () => {
const report = await entry.peerConnection.getStats();
return (!isCurrent(entry) || binding !== entry.playbackBindings.get(lane)) ? (() => { return null; })() : (async () => {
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
return (!inbound) ? (() => {
        return sample;
      })() : (() => {
const identity = resolveInboundIdentity(entry, lane, inbound);
return (!identity) ? (() => {
        return sample;
      })() : (() => {
sample.ssrc = identity.ssrc;
sample.mid = identity.mid;
sample.transportId = typeof inbound.transportId === 'string' ? inbound.transportId : null;
((typeof inbound.framesPerSecond === 'number' && Number.isFinite(inbound.framesPerSecond)) ? (() => {
        sample.framesPerSecond = inbound.framesPerSecond;
      })() : undefined);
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
((selectedPair) ? (() => {
        const lCand = selectedPair.localCandidateId ? extracted.candidates.get(selectedPair.localCandidateId) : undefined;
        const rCand = selectedPair.remoteCandidateId ? extracted.candidates.get(selectedPair.remoteCandidateId) : undefined;
        const nextKind = classifyReceiverCandidatePathKind(lCand, rCand);
        sample.icePathKind = nextKind;
        sample.localCandidateType = lCand?.candidateType ?? null;
        sample.remoteCandidateType = rCand?.candidateType ?? null;
        sample.localCandidateIp = lCand?.ip ?? null;
        sample.remoteCandidateIp = rCand?.ip ?? null;
        entry.playout.observePathKind(nextKind);
      })() : (() => {
        sample.icePathKind = entry.playout.pathKind ?? null;
      })());
sample.rttMs = typeof selectedPair?.currentRoundTripTime === 'number'
        ? selectedPair.currentRoundTripTime * 1000
        : null;
sample.availableIncomingBitrateBps = typeof selectedPair?.availableIncomingBitrate === 'number'
        ? selectedPair.availableIncomingBitrate
        : null;
let laneState = entry.laneStats.get(lane);
((!laneState || !sameStatsIdentity(laneState, identity)) ? (() => {
        laneState = { tracker: createReceiverStatsTracker(), identity };
        entry.laneStats.set(lane, laneState);
      })() : (() => {
        laneState.identity = identity;
      })());
const tick = laneState.tracker.sample({
        counters: readReceiverInboundCounters(inbound),
        nowMs: sample.sampledAtMs,
        armed: true,
        trackEnded: entry.mediaTracks.get(lane)?.readyState === 'ended',
      });
sample.receivedBitrateBps = tick.deltas.receivedBitrateBps;
sample.receivedPacketLossRatio = tick.deltas.packetLossRatio;
sample.framesDropped = tick.deltas.framesDroppedDelta;
sample.freezeCount = tick.deltas.freezeDelta;
sample.jitterBufferDelayMs = tick.deltas.jitterBufferDelayMs;
entry.playout.observeNetworkSample({
        jitterMs: tick.deltas.jitterBufferDelayMs,
        lossPct: tick.deltas.packetLossRatio === null ? 0 : tick.deltas.packetLossRatio * 100,
        freezeDelta: tick.deltas.freezeDelta,
        pliDelta: tick.deltas.pliDelta,
        framesDroppedDelta: tick.deltas.framesDroppedDelta,
        isMobileClient: true,
      });
((tick.action === 'request-keyframe') ? (() => {
        requestMediaActivity(entry, 'keyframe');
      })() : (() => { ((tick.action === 'escalate') ? (() => {
        input?.onConnectionLost?.({
          streamId: entry.streamId,
          reason: 'Remote window video receive advanced without decoded frame progress',
        });
      })() : undefined); })());
return sample;
})();
})();
})();
})();
})();
},

    async getMediaActivitySample(streamId: string): Promise<RemoteWindowMediaActivitySample | null> {
const entry = activeStreams.get(streamId.trim());
const binding = entry?.playbackBindings.get('focus');
return (!entry || entry.cleanupDone || !binding || typeof entry.peerConnection.getStats !== 'function') ? (() => { return null; })() : (async () => {
const report = await entry.peerConnection.getStats();
return (!isCurrent(entry) || binding !== entry.playbackBindings.get('focus')) ? (() => { return null; })() : (async () => {
const extracted = extractWebRtcStatsSnapshot(
        report as unknown as { forEach: (cb: (r: Record<string, unknown>) => void) => void },
      );
const inbound = extracted.inboundVideoReports.find((item) =>
        isInboundRtpForLane(entry, 'focus', item as RTCStats & Record<string, unknown>));
const bytesReceived = typeof inbound?.bytesReceived === 'number' && Number.isFinite(inbound.bytesReceived)
        ? inbound.bytesReceived
        : null;
const peerDisconnected = isPeerUnhealthy(entry.peerConnection);
const channelState = entry.inputChannel?.readyState;
const channelExplicitlyClosed = entry.inputChannel !== null
  && (channelState === 'closing' || channelState === 'closed');
const peerChannelClosed = channelExplicitlyClosed
  || (entry.mediaProbeSupported && channelState !== 'open');
return (bytesReceived === null && entry.framesSent === undefined && !peerDisconnected && !peerChannelClosed) ? (() => { return null; })() : (() => {
let packetsSent: number | undefined;
((entry.framesSent === undefined && typeof inbound?.ssrc === 'number') ? (() => {
        report.forEach(item => {
          const remote = item as RTCStats & Record<string, unknown>;
          ((remote.type === 'remote-outbound-rtp' && remote.ssrc === inbound.ssrc
            && (remote.kind === undefined || remote.kind === 'video')
            && typeof remote.packetsSent === 'number' && Number.isSafeInteger(remote.packetsSent)) ? (() => {
            packetsSent = remote.packetsSent;
          })() : undefined);
        });
      })() : undefined);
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
        peerConnectionState: entry.peerConnection.connectionState ?? null,
        iceConnectionState: entry.peerConnection.iceConnectionState ?? null,
        requestKeyframe: () => isCurrent(entry)
          && binding === entry.playbackBindings.get('focus')
          && requestMediaActivity(entry, 'keyframe'),
        sampledAtMs: nowMs(),
      };
})();
})();
})();
},

    sendStreamInput(
      streamId: string,
      envelope: unknown,
      lane: 'reliable' | 'continuous' = 'reliable',
    ): boolean {
const entry = activeStreams.get(streamId);
return (!entry || !isCurrent(entry)) ? (() => {
        return false;
      })() : (() => {
const preferredChannel = lane === 'continuous'
        ? (entry.fastInputChannel && entry.fastInputChannel.readyState === 'open'
            ? entry.fastInputChannel
            : entry.inputChannel)
        : entry.inputChannel;
return (!preferredChannel
        || preferredChannel.readyState !== 'open'
        || (typeof preferredChannel.bufferedAmount === 'number' && preferredChannel.bufferedAmount >= DATA_CHANNEL_BUFFERED_LIMIT_BYTES)) ? (() => {
        return false;
      })() : (() => {
try {
        preferredChannel.send(JSON.stringify(envelope));
        return true;
      } catch {
        return false;
      }
})();
})();
},

    handleStatus(payload: { streamId: string; phase: 'starting' | 'streaming' | 'stopped' }) {
return (payload.phase !== 'stopped') ? (() => {
        return activeStreams.has(payload.streamId);
      })() : (() => {
return runtime.stopStream(payload.streamId);
})();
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
