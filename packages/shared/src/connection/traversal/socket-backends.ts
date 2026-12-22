// @policy-table
import type {
  AttemptFailure,
  BridgeSocketCloseLike,
  BridgeSocketMessageLike,
  TraversalDataChannelLike,
  TraversalIceCandidateDiagnostic,
  TraversalIceCandidateInit,
  TraversalPeerConnectionLike,
  TraversalPlanCandidate,
  TraversalPlatform,
  TraversalResolvedPath,
  TraversalResolvedRelayTransport,
  TraversalSelectedIcePairDiagnostic,
  TraversalStatsRecord,
  TraversalTimerHandle,
  TraversalWebSocketLike,
} from './types';
import {
  OPEN,
  RTC_DIRECT_OPEN_STABILITY_MS,
  normalizeSocketMessageData,
  resolveRtcDisconnectedGraceMs,
  serializeIceCandidate,
  shouldAcceptIceCandidate,
  shouldSignalIceCandidate,
  stripRtcDirectSdp,
  type Backend,
} from './socket-helpers';
import {
  RTC_BACKEND_CONN_STATE_CHIPS,
  RTC_BACKEND_CONN_STATE_TABLE,
  RTC_BACKEND_READY_STATE_CHIPS,
  RTC_BACKEND_READY_STATE_TABLE,
  RTC_BACKEND_ROUTE_DETECT_CHIPS,
  RTC_BACKEND_ROUTE_DETECT_TABLE,
  RTC_BACKEND_SIGNAL_FRAME_CHIPS,
  RTC_BACKEND_SIGNAL_FRAME_TABLE,
} from './socket-backends-chips';

export class WebSocketBackend implements Backend {
  private readonly candidate: Extract<TraversalPlanCandidate, { kind: 'ws' }>;

  public socket: TraversalWebSocketLike;

  private failed = false;

  public constructor(
    candidate: Extract<TraversalPlanCandidate, { kind: 'ws' }>,
    platform: TraversalPlatform,
  ) {
    this.candidate = candidate;
    this.socket = platform.createWebSocket(candidate.url);
    this.socket.binaryType = 'arraybuffer';
  }

  public get readyState() {
    return this.socket.readyState;
  }

  public get bufferedAmount() {
    return Math.max(0, Math.floor(this.socket.bufferedAmount || 0));
  }

  public start(handlers: {
    onopen: () => void;
    onmessage: (event: BridgeSocketMessageLike) => void;
    onerror: (reason?: string) => void;
    onfailure: (failure: AttemptFailure) => void;
    onclose: (event?: BridgeSocketCloseLike) => void;
    onpath?: (
      path: TraversalResolvedPath,
      relayTransport?: TraversalResolvedRelayTransport,
      selectedIcePair?: TraversalSelectedIcePairDiagnostic,
    ) => void;
  }) {
    this.failed = false;
    this.socket.onopen = () => {
      handlers.onpath?.(this.candidate.path);
      handlers.onopen();
    };
    this.socket.onmessage = (event) => {
      handlers.onmessage({ data: normalizeSocketMessageData(event.data) });
    };
    (('onfailure' in this.socket) ? (() => {
      this.socket.onfailure = (failure) => {
return (this.failed) ? (() => {
          return;
        })() : (() => {
this.failed = true;
handlers.onfailure(failure);
})();
};
    })() : undefined);
    this.socket.onerror = (event) => {
      ((!this.failed) ? (() => {
        this.failed = true;
        handlers.onfailure({
          stage: 'connect',
          kind: 'unknown',
          cause: event,
        });
      })() : undefined);
      handlers.onerror('websocket error');
    };
    this.socket.onclose = (event) => {
      const reason = typeof event?.reason === 'string' ? event.reason : '';
      const hadFailure = this.failed;
      this.failed = true;
      ((!hadFailure) ? (() => {
        handlers.onfailure({
          stage: 'connect',
          kind: 'ws-close',
          ...(typeof event?.code === 'number' ? { code: event.code } : {}),
          ...(reason ? { reason } : {}),
          cause: event,
        });
      })() : undefined);
      handlers.onclose({
        code: typeof event?.code === 'number' ? event.code : 1000,
        reason,
      });
    };
  }

  public send(data: string | ArrayBuffer, _lane?: 'control' | 'bulk') {
    this.socket.send(data);
  }

  public close(code?: number, reason?: string) {
    this.socket.close(code, reason);
  }
}

export class WebRtcBackend implements Backend {
  private static readonly MAX_PENDING_REMOTE_ICE_CANDIDATES = 64;

  private readonly candidate: Extract<TraversalPlanCandidate, { kind: 'rtc' }>;

  private readonly platform: TraversalPlatform;

  private signalSocket: TraversalWebSocketLike | null = null;

  private peerConnection: TraversalPeerConnectionLike | null = null;

  private dataChannel: TraversalDataChannelLike | null = null;

  private bulkDataChannel: TraversalDataChannelLike | null = null;

  private disconnectedTimer: TraversalTimerHandle | null = null;

  private openStabilityTimer: TraversalTimerHandle | null = null;

  private openPublished = false;

  private disposed = false;

  private channelFailureReported = false;

  private bulkChannelEnabled = false;

  private handlers: {
    onmessage: (event: BridgeSocketMessageLike) => void;
  } | null = null;

  private socketFailureReported = false;

  private pendingRemoteIceCandidates: TraversalIceCandidateInit[] = [];

  private currentResolvedPath: TraversalResolvedPath;
  private currentResolvedRelayTransport: TraversalResolvedRelayTransport | undefined;

  public constructor(
    candidate: Extract<TraversalPlanCandidate, { kind: 'rtc' }>,
    platform: TraversalPlatform,
  ) {
    this.candidate = candidate;
    this.platform = platform;
    this.currentResolvedPath = candidate.path;
  }

  public get readyState() {
    return RTC_BACKEND_READY_STATE_CHIPS.run(RTC_BACKEND_READY_STATE_TABLE, {
      disposed: this.disposed,
      openPublished: this.openPublished,
      dataChannelReadyState: this.dataChannel?.readyState,
      signalSocketReadyState: this.signalSocket?.readyState,
    });
  }

  public get bufferedAmount() {
    return Math.max(0, Math.floor(this.dataChannel?.bufferedAmount || 0)) + this.bulkBufferedAmount();
  }

  /**
   * Aggregate projection for backpressure and congestion admission. The total
   * wire bytes waiting on the physical transport are both lanes combined.
   */
  private bulkBufferedAmount() {
return (this.bulkDataChannel?.readyState === 'open') ? (() => {
      return Math.max(0, Math.floor(this.bulkDataChannel.bufferedAmount || 0));
    })() : (() => {
return 0;
})();
}

  /**
   * Lane-aware buffered bytes. `bulk` reports the `zterm-bulk` lane when it is
   * open; until then bulk frames ride `zterm`, so it falls back to the control
   * channel buffered amount.
   */
  public bufferedAmountForLane(lane: 'control' | 'bulk') {
return (lane === 'bulk' && this.bulkDataChannel?.readyState === 'open') ? (() => {
      return Math.max(0, Math.floor(this.bulkDataChannel.bufferedAmount || 0));
    })() : (() => {
return Math.max(0, Math.floor(this.dataChannel?.bufferedAmount || 0));
})();
}

  private buildIceCandidateDiagnostic(report?: TraversalStatsRecord): TraversalIceCandidateDiagnostic | undefined {
return (!report) ? (() => {
      return undefined;
    })() : (() => {
const address = typeof report.address === 'string' && report.address.trim()
      ? report.address.trim()
      : typeof report.ip === 'string' && report.ip.trim()
        ? report.ip.trim()
        : undefined;
const port = typeof report.port === 'number' && Number.isFinite(report.port)
      ? Math.max(0, Math.floor(report.port))
      : undefined;
return {
      id: typeof report.id === 'string' ? report.id : undefined,
      candidateType: typeof report.candidateType === 'string' ? report.candidateType : undefined,
      address,
      port,
      protocol: typeof report.protocol === 'string' ? report.protocol : undefined,
      networkType: typeof report.networkType === 'string' ? report.networkType : undefined,
      relayProtocol: typeof report.relayProtocol === 'string' ? report.relayProtocol : undefined,
      url: typeof report.url === 'string' ? report.url : undefined,
    };
})();
}

  private async detectResolvedRoute() {
return (!this.peerConnection) ? (() => {
      const uninitializedPlan = RTC_BACKEND_ROUTE_DETECT_CHIPS.run(
        RTC_BACKEND_ROUTE_DETECT_TABLE,
        {
          hasPeerConnection: false,
          statsSucceeded: false,
          hasSelectedPair: false,
          candidatePath: this.candidate.path,
          currentResolvedPath: this.currentResolvedPath,
          currentResolvedRelayTransport: this.currentResolvedRelayTransport,
        },
      );
      return {
        path: uninitializedPlan.nextPath,
        relayTransport: uninitializedPlan.nextRelayTransport,
        selectedIcePair: undefined,
      };
    })() : (async () => {
try {
      const stats = await this.peerConnection!.getStats();
      const selectedPairRef: { value: TraversalStatsRecord | null } = { value: null };
      stats.forEach((report) => {
        ((!selectedPairRef.value
          && report.type === 'candidate-pair'
          && report.state === 'succeeded'
          && report.nominated) ? (() => {
          selectedPairRef.value = report;
        })() : undefined);
      });
      const selectedPair = selectedPairRef.value;
      const local = selectedPair?.localCandidateId
        ? stats.get?.(selectedPair.localCandidateId)
        : undefined;
      const remote = selectedPair?.remoteCandidateId
        ? stats.get?.(selectedPair.remoteCandidateId)
        : undefined;
      const routePlan = RTC_BACKEND_ROUTE_DETECT_CHIPS.run(
        RTC_BACKEND_ROUTE_DETECT_TABLE,
        {
          hasPeerConnection: true,
          statsSucceeded: true,
          hasSelectedPair: Boolean(selectedPair),
          localCandidateType:
            typeof local?.candidateType === 'string'
              ? local.candidateType
              : undefined,
          remoteCandidateType:
            typeof remote?.candidateType === 'string'
              ? remote.candidateType
              : undefined,
          candidatePath: this.candidate.path,
          currentResolvedPath: this.currentResolvedPath,
          currentResolvedRelayTransport: this.currentResolvedRelayTransport,
        },
      );
      this.currentResolvedPath = routePlan.nextPath;
      this.currentResolvedRelayTransport = routePlan.nextRelayTransport;
      for (let __policyOnce5 = (!routePlan.emitSelectedPair || !selectedPair) ? 1 : 0; __policyOnce5-- > 0;) {
        return {
          path: this.currentResolvedPath,
          relayTransport: this.currentResolvedRelayTransport,
          selectedIcePair: undefined,
        };
      }
      const liveSelectedPair = selectedPair!;
      const roundTripTimeMs = typeof liveSelectedPair.currentRoundTripTime === 'number' && Number.isFinite(liveSelectedPair.currentRoundTripTime)
        ? Math.max(0, Math.round(liveSelectedPair.currentRoundTripTime * 1000))
        : undefined;
      return {
        path: this.currentResolvedPath,
        relayTransport: this.currentResolvedRelayTransport,
        selectedIcePair: {
          local: this.buildIceCandidateDiagnostic(local),
          remote: this.buildIceCandidateDiagnostic(remote),
          roundTripTimeMs,
        },
      };
    } catch (error) {
      console.warn('[TraversalSocket] Failed to inspect RTC stats:', error);
      const fallbackPlan = RTC_BACKEND_ROUTE_DETECT_CHIPS.run(
        RTC_BACKEND_ROUTE_DETECT_TABLE,
        {
          hasPeerConnection: true,
          statsSucceeded: false,
          hasSelectedPair: false,
          candidatePath: this.candidate.path,
          currentResolvedPath: this.currentResolvedPath,
          currentResolvedRelayTransport: this.currentResolvedRelayTransport,
        },
      );
      this.currentResolvedPath = fallbackPlan.nextPath;
      this.currentResolvedRelayTransport = fallbackPlan.nextRelayTransport;
      return {
        path: this.currentResolvedPath,
        relayTransport: this.currentResolvedRelayTransport,
        selectedIcePair: undefined,
      };
    }
})();
}

  private sendSignalMessage(signalSocket: TraversalWebSocketLike, message: { type: string; payload?: unknown }) {
return (signalSocket.readyState !== OPEN) ? (() => {
      return false;
    })() : (() => {
try {
      signalSocket.send(JSON.stringify(message));
      return true;
    } catch (error) {
      console.warn('[TraversalSocket] Failed to send RTC signaling message:', error);
      return false;
    }
})();
}

  private async flushPendingRemoteIceCandidates() {
return (!this.peerConnection || !this.peerConnection.remoteDescription) ? (() => {
      return;
    })() : (async () => {
const pending = this.pendingRemoteIceCandidates.splice(0);
for (const candidate of pending) {
      await this.peerConnection!.addIceCandidate(this.platform.createIceCandidate(candidate));
    }
})();
}

  private clearDisconnectedTimer() {
return (this.disconnectedTimer === null) ? (() => {
      return;
    })() : (() => {
this.platform.timers.clearTimeout(this.disconnectedTimer);
this.disconnectedTimer = null;
})();
}

  private clearOpenStabilityTimer() {
return (this.openStabilityTimer === null) ? (() => {
      return;
    })() : (() => {
this.platform.timers.clearTimeout(this.openStabilityTimer);
this.openStabilityTimer = null;
})();
}

  private dispose() {
return (this.disposed) ? (() => {
      return;
    })() : (() => {
this.disposed = true;
this.clearDisconnectedTimer();
this.clearOpenStabilityTimer();
this.openPublished = false;
this.pendingRemoteIceCandidates = [];
this.handlers = null;
const channel = this.dataChannel;
const bulkChannel = this.bulkDataChannel;
const peerConnection = this.peerConnection;
const signalSocket = this.signalSocket;
this.dataChannel = null;
this.bulkDataChannel = null;
this.peerConnection = null;
this.signalSocket = null;
((channel) ? (() => {
      channel.onopen = null;
      channel.onmessage = null;
      channel.onerror = null;
      channel.onclose = null;
      try {
        channel.close();
      } catch (error) {
        console.warn('[TraversalSocket] Failed to close RTC data channel:', error);
      }
    })() : undefined);
((bulkChannel) ? (() => {
      bulkChannel.onmessage = null;
      bulkChannel.onerror = null;
      bulkChannel.onclose = null;
      try {
        bulkChannel.close();
      } catch (error) {
        console.warn('[TraversalSocket] Failed to close RTC bulk data channel:', error);
      }
    })() : undefined);
((peerConnection) ? (() => {
      peerConnection.onicecandidate = null;
      peerConnection.onconnectionstatechange = null;
      try {
        peerConnection.close();
      } catch (error) {
        console.warn('[TraversalSocket] Failed to close RTC peer connection:', error);
      }
    })() : undefined);
((signalSocket) ? (() => {
      signalSocket.onfailure = null;
      signalSocket.onopen = null;
      signalSocket.onmessage = null;
      signalSocket.onerror = null;
      signalSocket.onclose = null;
      try {
        signalSocket.close();
      } catch (error) {
        console.warn('[TraversalSocket] Failed to close RTC signaling socket:', error);
      }
    })() : undefined);
})();
}

  private scheduleDisconnectedClose(
    peerConnection: TraversalPeerConnectionLike,
    signalSocket: TraversalWebSocketLike,
    handlers: {
      onfailure: (failure: AttemptFailure) => void;
      onclose: (event?: BridgeSocketCloseLike) => void;
    },
  ) {
return (this.disconnectedTimer !== null) ? (() => {
      return;
    })() : (() => {
const signalOpen = signalSocket.readyState === OPEN;
((signalOpen) ? (() => {
      this.initiateIceRestart(peerConnection, signalSocket);
    })() : undefined);
this.disconnectedTimer = this.platform.timers.setTimeout(() => {
this.disconnectedTimer = null;
return (this.peerConnection !== peerConnection || peerConnection.connectionState !== 'disconnected') ? (() => {
        return;
      })() : (() => {
this.channelFailureReported = true;
this.dispose();
handlers.onfailure({
        stage: 'rtc',
        kind: 'rtc-state',
        state: 'disconnected-expired',
      });
handlers.onclose({ code: 1006, reason: 'rtc peer disconnected' });
})();
}, resolveRtcDisconnectedGraceMs(signalOpen));
})();
}

  private initiateIceRestart(
    peerConnection: TraversalPeerConnectionLike,
    signalSocket: TraversalWebSocketLike,
  ) {
    try {
      peerConnection.restartIce?.();
    } catch (error) {
      console.warn('[TraversalSocket] restartIce failed:', error);
    }
    void (async () => {
      try {
        for (let __policyOnce11 = (this.peerConnection !== peerConnection
          || this.signalSocket !== signalSocket
          || signalSocket.readyState !== OPEN) ? 1 : 0; __policyOnce11-- > 0;) {
          return;
        }
        const offer = await peerConnection.createOffer({ iceRestart: true });
        await peerConnection.setLocalDescription(offer);
        this.sendSignalMessage(signalSocket, {
          type: 'rtc-offer',
          payload: { sdp: offer.sdp, type: offer.type },
        });
      } catch (error) {
        console.warn('[TraversalSocket] ICE restart signaling failed:', error);
      }
    })();
  }

  public start(handlers: {
    onopen: () => void;
    onmessage: (event: BridgeSocketMessageLike) => void;
    onerror: (reason?: string) => void;
    onfailure: (failure: AttemptFailure) => void;
    onclose: (event?: BridgeSocketCloseLike) => void;
    onpath?: (
      path: TraversalResolvedPath,
      relayTransport?: TraversalResolvedRelayTransport,
      selectedIcePair?: TraversalSelectedIcePairDiagnostic,
    ) => void;
  }) {
    const signalSocket = this.platform.createWebSocket(this.candidate.signalUrl);
    this.signalSocket = signalSocket;
    this.handlers = { onmessage: handlers.onmessage };
    signalSocket.onopen = async () => {
      try {
        for (let __policyOnce12 = (this.disposed || this.signalSocket !== signalSocket) ? 1 : 0; __policyOnce12-- > 0;) {
          return;
        }
        const peerConnection = this.platform.createPeerConnection({
          iceServers: this.candidate.iceServers,
          iceTransportPolicy: this.candidate.iceTransportPolicy,
        });
        this.peerConnection = peerConnection;
        const channel = peerConnection.createDataChannel('zterm', {
          ordered: true,
        });
        this.dataChannel = channel;
        this.channelFailureReported = false;
        const publishOpen = async () => {
return (this.disposed || this.openPublished || this.dataChannel !== channel || channel.readyState !== 'open') ? (() => {
            return;
          })() : (async () => {
this.openPublished = true;
const nextRoute = await this.detectResolvedRoute();
handlers.onpath?.(nextRoute.path, nextRoute.relayTransport, nextRoute.selectedIcePair);
handlers.onopen();
})();
};

        channel.binaryType = 'arraybuffer';
        channel.onopen = async () => {
return (this.candidate.path !== 'rtc-direct') ? (async () => {
            await publishOpen();
            return;
          })() : (async () => {
this.clearOpenStabilityTimer();
this.openStabilityTimer = this.platform.timers.setTimeout(() => {
            this.openStabilityTimer = null;
            void publishOpen();
          }, RTC_DIRECT_OPEN_STABILITY_MS);
})();
};
        channel.onmessage = (event) => {
          handlers.onmessage({ data: normalizeSocketMessageData(event.data) });
        };
        channel.onerror = () => {
          ((!this.channelFailureReported) ? (() => {
            this.channelFailureReported = true;
            handlers.onfailure({
              stage: 'rtc',
              kind: 'unknown',
            });
          })() : undefined);
          handlers.onerror('rtc data channel error');
        };
        channel.onclose = () => {
          const hadFailure = this.channelFailureReported;
          this.channelFailureReported = true;
          this.dispose();
          ((!hadFailure) ? (() => {
            handlers.onfailure({
              stage: 'rtc',
              kind: 'unknown',
            });
          })() : undefined);
          handlers.onclose({ code: 1000, reason: 'rtc data channel closed' });
        };

        peerConnection.onicecandidate = (event) => {
return (!event.candidate) ? (() => {
            return;
          })() : (() => {
const payload = serializeIceCandidate(event.candidate);
return (!shouldSignalIceCandidate(this.candidate, payload)) ? (() => {
            return;
          })() : (() => {
this.sendSignalMessage(signalSocket, {
            type: 'rtc-candidate',
            payload,
          });
})();
})();
};
        peerConnection.onconnectionstatechange = async () => {
const currentState = peerConnection.connectionState;
const statePlan = RTC_BACKEND_CONN_STATE_CHIPS.run(
            RTC_BACKEND_CONN_STATE_TABLE,
            { connectionState: currentState },
          );
return (statePlan.action === 'dispose-and-fail-rtc-state') ? (() => {
            this.channelFailureReported = true;
            this.dispose();
            handlers.onfailure({
              stage: 'rtc',
              kind: 'rtc-state',
              state: 'failed',
            });
            handlers.onclose({
              code: statePlan.closeCode ?? 1006,
              reason: 'rtc peer connection failed',
            });
            return;
          })() : (statePlan.action === 'dispose-and-fail-closed') ? (() => {
            this.channelFailureReported = true;
            this.dispose();
            handlers.onfailure({
              stage: 'rtc',
              kind: 'unknown',
            });
            handlers.onclose({
              code: statePlan.closeCode ?? 1000,
              reason: `rtc peer ${currentState}`,
            });
            return;
          })() : (statePlan.action === 'schedule-disconnected-grace') ? (() => {
            this.scheduleDisconnectedClose(peerConnection, signalSocket, handlers);
            return;
          })() : (async () => {
for (let __policyOnce15 = (statePlan.action === 'clear-grace-and-refresh-route') ? 1 : 0; __policyOnce15-- > 0;) {
            this.clearDisconnectedTimer();
            const nextRoute = await this.detectResolvedRoute();
            handlers.onpath?.(nextRoute.path, nextRoute.relayTransport, nextRoute.selectedIcePair);
          }
})();
};

        ((!this.sendSignalMessage(signalSocket, {
          type: 'rtc-init',
          payload: {
            iceServers: this.candidate.iceServers,
            iceTransportPolicy: this.candidate.iceTransportPolicy,
          },
        })) ? (() => {
          throw new Error('rtc signaling websocket closed before init');
        })() : undefined);

        const offer = await peerConnection.createOffer();
        ((this.candidate.path === 'rtc-direct') ? (() => {
          offer.sdp = stripRtcDirectSdp(offer.sdp || '');
        })() : undefined);
        await peerConnection.setLocalDescription(offer);
        ((!this.sendSignalMessage(signalSocket, {
          type: 'rtc-offer',
          payload: { sdp: offer.sdp, type: offer.type },
        })) ? (() => {
          throw new Error('rtc signaling websocket closed before offer');
        })() : undefined);
      } catch (error) {
        handlers.onfailure({
          stage: 'signal',
          kind: 'unknown',
          cause: error,
        });
        handlers.onerror(error instanceof Error ? error.message : 'rtc init error');
      }
    };

    signalSocket.onmessage = async (event) => {
      try {
        const message = JSON.parse(String(event.data)) as {
          type: 'rtc-answer' | 'rtc-candidate' | 'rtc-error';
          payload?: Record<string, unknown>;
        };
        const candidatePayload =
          message.type === 'rtc-candidate' && message.payload?.candidate
            ? (message.payload as TraversalIceCandidateInit)
            : undefined;
        const frameAction = RTC_BACKEND_SIGNAL_FRAME_CHIPS.run(
          RTC_BACKEND_SIGNAL_FRAME_TABLE,
          {
            messageType: message.type,
            hasPeerConnection: Boolean(this.peerConnection),
            hasCandidatePayload: Boolean(candidatePayload),
            candidateAcceptedByPolicy: candidatePayload
              ? shouldAcceptIceCandidate(this.candidate, candidatePayload)
              : false,
            hasRemoteDescription: Boolean(this.peerConnection?.remoteDescription),
            pendingIceCount: this.pendingRemoteIceCandidates.length,
            maxPendingIceCount: WebRtcBackend.MAX_PENDING_REMOTE_ICE_CANDIDATES,
          },
        );
        for (let __policyOnce19 = (frameAction === 'reject-rtc-error') ? 1 : 0; __policyOnce19-- > 0;) {
          const reason = typeof message.payload?.message === 'string' ? message.payload.message : 'rtc signaling error';
          const rawCode = message.payload?.code;
          this.socketFailureReported = true;
          this.dispose();
          handlers.onfailure({
            stage: 'signal',
            kind: 'rtc-rejection',
            messageType: 'rtc-error',
            ...(typeof rawCode === 'string' || typeof rawCode === 'number' ? { code: rawCode } : {}),
            cause: message,
          });
          handlers.onclose({ code: 4004, reason });
          return;
        }
        for (let __policyOnce20 = (frameAction === 'reject-answer-before-init') ? 1 : 0; __policyOnce20-- > 0;) {
          handlers.onfailure({
            stage: 'signal',
            kind: 'protocol',
            code: 'unexpected-frame',
            cause: message,
          });
          handlers.onerror('rtc answer before peer init');
          return;
        }
        for (let __policyOnce21 = (frameAction === 'apply-remote-answer' && this.peerConnection) ? 1 : 0; __policyOnce21-- > 0;) {
          const rawSdp = typeof message.payload?.sdp === 'string' ? message.payload.sdp : '';
          const sdp = this.candidate.path === 'rtc-direct' ? stripRtcDirectSdp(rawSdp) : rawSdp;
          await this.peerConnection!.setRemoteDescription(this.platform.createSessionDescription({
            type: 'answer',
            sdp,
          }));
          await this.flushPendingRemoteIceCandidates();
          return;
        }
        ((frameAction === 'throw-ice-queue-full') ? (() => {
          throw new Error('rtc remote ICE candidate queue full before answer');
        })() : undefined);
        for (let __policyOnce23 = (frameAction === 'enqueue-pending-ice' && candidatePayload) ? 1 : 0; __policyOnce23-- > 0;) {
          this.pendingRemoteIceCandidates.push(candidatePayload!);
          return;
        }
        for (let __policyOnce24 = (frameAction === 'apply-live-ice' && this.peerConnection && candidatePayload) ? 1 : 0; __policyOnce24-- > 0;) {
          await this.peerConnection!.addIceCandidate(this.platform.createIceCandidate(candidatePayload!));
        }
      } catch (error) {
        handlers.onfailure({
          stage: 'signal',
          kind: 'protocol',
          code: 'invalid-json',
          cause: error,
        });
        handlers.onerror(error instanceof Error ? error.message : 'rtc signaling parse error');
      }
    };

    (('onfailure' in signalSocket) ? (() => {
      signalSocket.onfailure = (failure) => {
return (this.socketFailureReported || this.dataChannel?.readyState === 'open') ? (() => {
          return;
        })() : (() => {
this.socketFailureReported = true;
handlers.onfailure(failure);
})();
};
    })() : undefined);
    signalSocket.onerror = (event) => {
return (this.dataChannel?.readyState === 'open') ? (() => {
        return;
      })() : (() => {
((!this.socketFailureReported) ? (() => {
        this.socketFailureReported = true;
        handlers.onfailure({
          stage: 'signal',
          kind: 'unknown',
          cause: event,
        });
      })() : undefined);
handlers.onerror('rtc signaling websocket error');
})();
};
    signalSocket.onclose = (event) => {
return (this.dataChannel?.readyState === 'open') ? (() => {
        return;
      })() : (() => {
const reason = typeof event?.reason === 'string' ? event.reason : '';
const hadFailure = this.socketFailureReported;
this.socketFailureReported = true;
this.dispose();
((!hadFailure) ? (() => {
        handlers.onfailure({
          stage: 'signal',
          kind: 'ws-close',
          ...(typeof event?.code === 'number' ? { code: event.code } : {}),
          ...(reason ? { reason } : {}),
          cause: event,
        });
      })() : undefined);
handlers.onclose({ code: event?.code, reason: reason || 'rtc signaling websocket closed' });
})();
};
  }

  public send(data: string | ArrayBuffer, lane: 'control' | 'bulk' = 'control') {
return (lane === 'bulk' && this.bulkDataChannel?.readyState === 'open') ? (() => {
      this.bulkDataChannel.send(data);
      return;
    })() : (() => {
this.dataChannel?.send(data);
})();
}

  /**
   * Create the ordered-reliable `zterm-bulk` lane in-band on the established
   * PeerConnection (SCTP DCEP). Idempotent. Returns true when the bulk lane is
   * (or becomes) available; the control `zterm` lane keeps carrying every frame
   * until `zterm-bulk` is OPEN.
   */
  public enableBulkChannel(): boolean {
return (this.bulkChannelEnabled) ? (() => {
      return this.bulkDataChannel?.readyState === 'open';
    })() : (() => {
const peerConnection = this.peerConnection;
const handlers = this.handlers;
return (this.disposed || !peerConnection || !handlers) ? (() => {
      return false;
    })() : (() => {
this.bulkChannelEnabled = true;
try {
      const channel = peerConnection.createDataChannel('zterm-bulk', {
        ordered: true,
      });
      this.bulkDataChannel = channel;
      channel.binaryType = 'arraybuffer';
      channel.onmessage = (event) => {
        handlers.onmessage({ data: normalizeSocketMessageData(event.data) });
      };
      // A bulk-only failure must not tear down the physical transport: the
      // control `zterm` lane owns recovery. Drop the bulk channel and fall back
      // to `zterm` for every subsequent frame.
      channel.onerror = () => {
        ((this.bulkDataChannel === channel) ? (() => {
          this.bulkDataChannel = null;
        })() : undefined);
        try {
          channel.close();
        } catch (error) {
          console.warn('[TraversalSocket] Failed to close errored RTC bulk data channel:', error);
        }
      };
      channel.onclose = () => {
        ((this.bulkDataChannel === channel) ? (() => {
          this.bulkDataChannel = null;
        })() : undefined);
      };
    } catch (error) {
      console.warn('[TraversalSocket] Failed to open zterm-bulk channel:', error);
      return false;
    }
return this.bulkDataChannel?.readyState === 'open';
})();
})();
}

  public close(_code?: number, _reason = 'rtc close') {
    this.dispose();
  }
}
