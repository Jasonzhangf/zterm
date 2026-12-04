import type {
  BridgeClientMessage,
  BridgeServerMessage,
  BridgeSettings,
  RemoteWindowCanvasLayoutV1,
  RemoteWindowStreamCleanupResult,
  RemoteWindowInputEventPayload,
  RemoteWindowStreamTargetManifest,
  RemoteWindowVideoPreference,
  RemoteWindowVideoProfile,
} from '@zterm/shared';
import { buildDirectIceServers, buildTurnIceServers } from '@zterm/shared/connection/traversal';
import type { TerminalRuntimeController } from '../../lib/terminal-runtime';

export type MacStreamRoute = 'auto' | 'direct' | 'relay';

export interface MacStreamSnapshot {
  phase: 'idle' | 'loading' | 'starting' | 'playing' | 'stopping' | 'cleanup-pending';
  cleanup?: RemoteWindowStreamCleanupResult;
  targets: RemoteWindowStreamTargetManifest[];
  media: MediaStream | null;
  canvasLayout?: RemoteWindowCanvasLayoutV1;
  quality: RemoteWindowVideoPreference;
  qualityPending: boolean;
  status: string;
}

export const EMPTY_MAC_STREAM: MacStreamSnapshot = {
  phase: 'idle', targets: [], media: null, quality: 'smooth', qualityPending: false, status: '',
};

const videoProfiles: Record<RemoteWindowVideoPreference, RemoteWindowVideoProfile> = {
  smooth: {
    preference: 'smooth', maxBitrateBps: 3_000_000, maxFrameRateFps: 30,
    maxCaptureWidth: 1280, maxCaptureHeight: 720, maxFrameAgeMs: 120,
    interactionActive: true, overviewMaxBitrateBps: 750_000, overviewMaxFrameRateFps: 6,
  },
  quality: {
    preference: 'quality', maxBitrateBps: 8_000_000, maxFrameRateFps: 30,
    maxCaptureWidth: 1920, maxCaptureHeight: 1080, maxFrameAgeMs: 120,
    interactionActive: true, overviewMaxBitrateBps: 1_500_000, overviewMaxFrameRateFps: 6,
  },
};

export class MacRemoteWindowClient {
  private snapshot = EMPTY_MAC_STREAM;
  private catalogRequest: string | undefined;
  private active: {
    id: string;
    target: RemoteWindowStreamTargetManifest;
    revision: number;
    rtc: RTCConfiguration;
    qualityRequest?: string;
    stopRequest?: string;
    failure?: string;
  } | undefined;
  private closeRequest: string | undefined;
  private peer: RTCPeerConnection | undefined;
  private ice: RTCIceCandidateInit[] = [];
  private timeout: ReturnType<typeof setTimeout> | undefined;
  private qualityTimeout: ReturnType<typeof setTimeout> | undefined;
  private readonly unsub: () => void;
  private readonly unsubState: () => void;

  constructor(
    private readonly runtime: TerminalRuntimeController,
    private readonly update: (snapshot: MacStreamSnapshot) => void,
  ) {
    this.unsub = runtime.onServerMessage((message) => this.receive(message));
    this.unsubState = runtime.subscribe(() => {
      if (this.active && runtime.getState().connection.status !== 'connected') {
        this.cleanupPending('The host connection closed. Retry Stop after reconnecting.');
      }
    });
  }

  private publish(patch: Partial<MacStreamSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    this.update(this.snapshot);
  }

  private send(message: BridgeClientMessage) {
    if (this.runtime.sendRawJson(message)) return true;
    this.publish({ status: 'The host connection is unavailable.' });
    return false;
  }

  requestTargets() {
    if (this.active || this.snapshot.phase === 'loading') return;
    const requestId = crypto.randomUUID();
    if (!this.send({ type: 'remote-window-targets-request', payload: { requestId } })) return;
    this.catalogRequest = requestId;
    this.publish({ phase: 'loading', status: 'Finding windows…' });
    this.timeout = setTimeout(() => {
      this.catalogRequest = undefined;
      this.publish({ phase: 'idle', status: 'The host did not return a window list. Try refreshing.' });
    }, 15000);
  }

  start(target: RemoteWindowStreamTargetManifest, settings: BridgeSettings, route: MacStreamRoute) {
    if (this.active) return;
    const turn = route === 'direct' ? [] : buildTurnIceServers(settings);
    if (route === 'relay' && turn.length === 0) {
      this.publish({ status: 'Configure a TURN server before starting a relay-only stream.' });
      return;
    }
    const iceServers = route === 'relay' ? turn : [...turn, ...buildDirectIceServers(settings)];
    const id = crypto.randomUUID();
    const payload = {
      requestId: id, streamId: id, purpose: 'focus', mediaPlan: 'single-focus', mediaPlanVersion: 2,
      target, videoProfile: videoProfiles[this.snapshot.quality],
      iceServers: iceServers.map((server) => ({ ...server })),
    } as const;
    if (!this.send({ type: 'remote-window-stream-start-v2-request', payload })) return;
    this.active = {
      id, target, revision: 0,
      rtc: { iceServers, iceTransportPolicy: route === 'relay' ? 'relay' : 'all' },
    };
    this.publish({ phase: 'starting', cleanup: undefined, status: 'Waiting for video…' });
    this.timeout = setTimeout(() => this.stop(), 30000);
  }

  stop(reason = '') {
    if (!this.active || this.snapshot.phase === 'stopping') return;
    if (reason) this.active.failure = reason;
    this.teardownMedia();
    this.active.stopRequest = crypto.randomUUID();
    this.publish({ phase: 'stopping', media: null, canvasLayout: undefined, qualityPending: false,
      status: `${reason ? `${reason} ` : ''}Waiting for the host to release the stream…` });
    if (!this.sendStop()) {
      this.cleanupPending('Could not confirm that the host released the stream. Retry Stop.');
      return;
    }
    this.timeout = setTimeout(() => this.cleanupPending('The host did not confirm that it released the stream. Retry Stop.'), 12000);
  }

  private sendStop() {
    return this.active && this.runtime.sendRawJson({
      type: 'remote-window-stream-stop-request',
      payload: { requestId: this.active.stopRequest ?? crypto.randomUUID(), streamId: this.active.id, purpose: 'focus' },
    } satisfies BridgeClientMessage);
  }

  private teardownMedia() {
    this.closeRequest = undefined;
    if (this.active) this.active.qualityRequest = undefined;
    this.ice = [];
    clearTimeout(this.timeout);
    clearTimeout(this.qualityTimeout);
    this.peer?.close();
    this.peer = undefined;
    this.snapshot.media?.getTracks().forEach((track) => track.stop());
  }

  private cleanupPending(status: string, cleanup?: RemoteWindowStreamCleanupResult) {
    this.teardownMedia();
    this.publish({ phase: 'cleanup-pending', media: null, canvasLayout: undefined, qualityPending: false, cleanup, status });
  }

  private release(status: string, cleanup?: RemoteWindowStreamCleanupResult) {
    this.teardownMedia();
    this.active = undefined;
    this.publish({ phase: 'idle', media: null, canvasLayout: undefined, qualityPending: false, cleanup, status });
  }

  setQuality(quality: RemoteWindowVideoPreference) {
    if (!this.active || this.snapshot.qualityPending || this.snapshot.phase !== 'playing') return;
    const { id, target } = this.active;
    const revision = ++this.active.revision;
    const requestId = crypto.randomUUID();
    if (this.send({
      type: 'remote-window-stream-quality-request',
      payload: {
        requestId, streamId: id, streamGroupId: id,
        mediaPlan: 'single-focus', mediaPlanVersion: 2, revision,
        targetId: target.streamTargetId, videoProfile: videoProfiles[quality],
      },
    })) {
      this.active.qualityRequest = requestId;
      this.publish({ qualityPending: true, status: 'Applying video quality…' });
      this.qualityTimeout = setTimeout(() => {
        if (this.active?.qualityRequest === requestId) this.active.qualityRequest = undefined;
        this.publish({ qualityPending: false, status: 'The host did not confirm the video quality change.' });
      }, 12000);
    }
  }

  input(event: RemoteWindowInputEventPayload['event'], continuous = false) {
    if (!this.active || this.snapshot.phase !== 'playing') return;
    const now = Date.now();
    this.send({
      type: 'remote-window-input',
      control: { version: 1, sequence: crypto.randomUUID(), lane: continuous ? 'continuous' : 'reliable', attempt: 1, sentAtMs: now },
      payload: {
        streamId: this.active.id, targetId: this.active.target.streamTargetId,
        ...(this.snapshot.canvasLayout && { layoutGeneration: this.snapshot.canvasLayout.layoutGeneration }),
        deliveryKind: continuous ? 'sample' : 'action', sampledAtMs: now,
        ...(!continuous && { deadlineMs: now + 8000 }),
        event,
      },
    });
  }

  closeWindow(sessionId: string) {
    if (!this.active || this.snapshot.phase !== 'playing') return;
    const requestId = crypto.randomUUID();
    if (this.send({
      type: 'remote-window-close-request',
      payload: { requestId, sessionId, streamId: this.active.id, targetId: this.active.target.streamTargetId },
    })) this.closeRequest = requestId;
  }

  private receive(message: BridgeServerMessage) {
    if (message.type === 'remote-window-targets-response' && message.payload.requestId === this.catalogRequest) {
      clearTimeout(this.timeout);
      this.catalogRequest = undefined;
      const targets = message.payload.targets;
      this.publish({ phase: 'idle', targets, status: targets.length ? 'Choose a window to stream.' : 'The host returned no stream targets.' });
    }
    if (message.type === 'remote-window-error' && message.payload.requestId === this.catalogRequest) {
      clearTimeout(this.timeout);
      this.catalogRequest = undefined;
      this.publish({ phase: 'idle', status: message.payload.message });
    }
    const active = this.active;
    if (!active || !('payload' in message) || typeof message.payload !== 'object'
      || !message.payload || !('streamId' in message.payload) || message.payload.streamId !== active.id) return;

    switch (message.type) {
      case 'remote-window-stream-offer-v2':
        if (!this.peer && this.snapshot.phase === 'starting') {
          void this.answer(message.payload).catch((error: unknown) => {
            if (this.active !== active) return;
            this.stop(String(error));
          });
        }
        break;
      case 'remote-window-stream-ice-candidate':
        if (this.snapshot.phase !== 'starting' && this.snapshot.phase !== 'playing') break;
        if (this.peer?.remoteDescription) void this.peer.addIceCandidate(message.payload.candidate).catch((error) => {
          if (this.active === active) this.publish({ status: String(error) });
        });
        else this.ice.push(message.payload.candidate);
        break;
      case 'remote-window-stream-status':
        if (message.payload.phase === 'stopped') {
          if (active.stopRequest && message.payload.requestId !== active.stopRequest) break;
          const { cleanup, message: reason } = message.payload;
          if (cleanup?.status === 'released' || cleanup?.status === 'absent') {
            const confirmation = cleanup.status === 'released' ? 'Stream stopped. Host resources released.'
              : 'The host reports no active stream.';
            this.release([active.failure, confirmation].filter(Boolean).join(' '), cleanup);
          } else {
            this.cleanupPending(`Host cleanup ${cleanup?.status ?? 'unverified'}. ${reason || cleanup?.errors[0]?.message || ''} Retry Stop.`, cleanup);
          }
        } else if (message.payload.canvasLayout && (this.snapshot.phase === 'starting' || this.snapshot.phase === 'playing')) {
          this.publish({ canvasLayout: message.payload.canvasLayout });
        }
        break;
      case 'remote-window-stream-quality-result':
        if (message.payload.revision === active.revision && message.payload.requestId === active.qualityRequest) {
          clearTimeout(this.qualityTimeout);
          active.qualityRequest = undefined;
          const { status, appliedVideoProfile, error } = message.payload;
          this.publish({
            qualityPending: false,
            quality: appliedVideoProfile?.preference ?? this.snapshot.quality,
            status: status === 'applied' ? 'Video quality updated.'
              : error?.message || (status === 'degraded-unknown-bitrate'
                ? 'The host updated capture quality but could not confirm the encoder bitrate.' : 'The host rejected the quality change.'),
          });
        }
        break;
      case 'remote-window-close-result':
        if (this.closeRequest === message.payload.requestId) {
          this.closeRequest = undefined;
          if (message.payload.status === 'closed') this.stop();
          else this.publish({ status: message.payload.error || 'The host did not confirm window closure.' });
        }
        break;
      case 'remote-window-input-ack':
        if (!message.control.accepted) {
          this.publish({ status: message.control.error?.message || 'The host rejected remote input.' });
        }
        break;
      case 'remote-window-error':
        if (active.stopRequest && message.payload.requestId === active.stopRequest) {
          this.cleanupPending(`${message.payload.message} Retry Stop.`);
        } else if (this.snapshot.phase === 'stopping' || this.snapshot.phase === 'cleanup-pending') {
          break;
        } else if (message.payload.requestId === active.qualityRequest) {
          clearTimeout(this.qualityTimeout);
          active.qualityRequest = undefined;
          this.publish({ qualityPending: false, status: message.payload.message });
        } else {
          this.stop(message.payload.message);
        }
        break;
    }
  }

  private async answer(payload: Extract<BridgeServerMessage, { type: 'remote-window-stream-offer-v2' }>['payload']) {
    const peer = new RTCPeerConnection(this.active?.rtc);
    this.peer = peer;
    this.publish({ canvasLayout: payload.canvasLayout });
    peer.onicecandidate = ({ candidate }) => {
      if (candidate && this.peer === peer) this.send({
        type: 'remote-window-stream-ice-candidate',
        payload: {
          requestId: payload.requestId, streamId: payload.streamId,
          candidate: { candidate: candidate.candidate, sdpMid: candidate.sdpMid,
            sdpMLineIndex: candidate.sdpMLineIndex, usernameFragment: candidate.usernameFragment },
        },
      });
    };
    peer.ontrack = ({ track, streams }) => {
      if (this.peer === peer && this.snapshot.phase === 'starting' && track.kind === 'video') {
        this.publish({ media: streams[0] ?? new MediaStream([track]) });
      }
    };
    peer.onconnectionstatechange = () => {
      if (this.peer === peer && peer.connectionState === 'failed') this.stop();
    };
    await peer.setRemoteDescription(payload.offer);
    if (this.peer !== peer) return;
    for (const candidate of this.ice.splice(0)) await peer.addIceCandidate(candidate);
    const answer = await peer.createAnswer();
    await peer.setLocalDescription(answer);
    if (this.peer !== peer) return;
    this.send({
      type: 'remote-window-stream-answer-v2',
      payload: { requestId: payload.requestId, streamId: payload.streamId, mediaPlanVersion: 2, answer: { type: 'answer', sdp: answer.sdp ?? '' } },
    });
  }

  playing() {
    if (this.snapshot.phase !== 'starting' || !this.snapshot.media) return;
    clearTimeout(this.timeout);
    this.publish({ phase: 'playing', status: '' });
  }

  dispose() {
    this.unsub();
    this.unsubState();
    if (this.snapshot.phase !== 'stopping') this.sendStop();
    this.release('');
  }
}
