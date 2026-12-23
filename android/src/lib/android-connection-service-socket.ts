// @policy-table
import {
  addAndroidConnectionServiceListener,
  readAndroidConnectionServiceSnapshot,
  sendAndroidConnectionCommand,
  type AndroidConnectionServiceChannelClosedEvent,
  type AndroidConnectionServiceChannelMessage,
  type AndroidConnectionServiceChannelOpenedEvent,
  type AndroidConnectionServiceErrorEvent,
  type AndroidConnectionServiceServerFrame,
} from '../plugins/AndroidConnectionServicePlugin';
import type { BridgeTransportSocket, BridgeSocketCloseLike, BridgeSocketMessageLike } from './traversal/types';
import type { AndroidConnectionServiceSnapshot } from './android-connection-service-snapshot';
import { matchesAndroidConnectionServiceTargetRoute, type AndroidConnectionServiceTarget } from './android-connection-service-commands';
import { isRecord, mapFrameToCommand, readCommandChannelId } from './connection-service/mux-frame-codec';

/**
 * BridgeTransportSocket projection for the native AndroidConnectionService.
 *
 * The native service remains the only physical transport/heartbeat/reconnect
 * owner. This object only adapts typed service events into the existing
 * SessionContext BridgeTransportSocket shape so terminal channel logic can
 * consume the same mux frames. It never creates a WebSocket, schedules a
 * heartbeat, or probes/reconnects on its own.
 */
export class AndroidConnectionServiceTransportSocket implements BridgeTransportSocket {
  /**
   * Current sender-owned buffered bytes projected from the native transport
   * flow snapshot. This is the sum of native DataChannel buffered bytes and
   * service-owned queued frames. Returns 0 only when no flow observation has
   * been received yet (e.g. before mux-ready); callers must not treat 0 as a
   * proof of "native has drained".
   */
  get bufferedAmount(): number {
const flow = this.readySnapshot?.transportFlow;
return (!flow) ? (() => {
      return 0;
    })() : (() => {
return Math.max(0, Math.floor(flow.nativeBufferedBytes + flow.serviceQueuedBytes));
})();
}
  get flowUnknown(): boolean {
    return !this.readySnapshot?.transportFlow;
  }
  readonly transportOwnership = 'service' as const;
  readyState: number = WebSocket.CONNECTING;
  private openHandler: ((event?: Event) => void) | null = null;
  private messageHandler: ((event: BridgeSocketMessageLike) => void) | null = null;
  get onopen(): ((event?: Event) => void) | null { return this.openHandler; }
  set onopen(handler: ((event?: Event) => void) | null) {
    this.openHandler = handler;
    ((handler) ? (() => { this.scheduleOpenProjection(); })() : undefined);
  }
  get onmessage(): ((event: BridgeSocketMessageLike) => void) | null { return this.messageHandler; }
  set onmessage(handler: ((event: BridgeSocketMessageLike) => void) | null) {
    this.messageHandler = handler;
    ((handler) ? (() => { this.scheduleOpenProjection(); })() : undefined);
  }
  onerror: ((event?: Event) => void) | null = null;
  onclose: ((event?: BridgeSocketCloseLike) => void) | null = null;

  private readonly targetKey: string;
  private disposed = false;
  private projectionDetached = false;
  private removeListeners: Array<() => Promise<void>> = [];
  private readyGeneration: string | null = null;
  private pendingGeneration: string | null = null;
  private readonly retiredGenerations = new Set<string>();
  private muxReadyGeneration: string | null = null;
  private projectedOpenGeneration: string | null = null;
  private muxReadyPayload: Record<string, unknown> | null = null;
  private muxReadyPayloadGeneration: string | null = null;
  private readySnapshot: AndroidConnectionServiceSnapshot | null = null;
  private readyChannelIds = new Set<string>();
  private projectedChannelIds = new Set<string>();
  private projectedChannelsGeneration: string | null = null;
  private openProjectionScheduled = false;

  constructor(private readonly target: AndroidConnectionServiceTarget) {
    this.targetKey = target.targetKey;
    this.readyState = WebSocket.CONNECTING;
  }

  async start(): Promise<AndroidConnectionServiceSnapshot | null> {
return (this.disposed) ? (() => {
      throw new Error('AndroidConnectionServiceTransportSocket is disposed');
    })() : (async () => {
this.projectionDetached = false;
await this.attachNativeListeners();
const snapshot = await readAndroidConnectionServiceSnapshot(this.targetKey);
this.applySnapshot(snapshot);
return snapshot;
})();
}

  /**
   * Re-attach the JS projection to the still-owned native transport after a UI
   * detach. This reads the native snapshot again and never binds/reconnects or
   * releases the service-owned target. Returns false when nothing was detached.
   */
  async reattach(): Promise<boolean> {
return (this.disposed) ? (() => {
      throw new Error('AndroidConnectionServiceTransportSocket is disposed');
    })() : (!this.projectionDetached) ? (() => {
      return false;
    })() : (async () => {
this.projectionDetached = false;
await this.attachNativeListeners();
const snapshot = await readAndroidConnectionServiceSnapshot(this.targetKey);
this.applySnapshot(snapshot);
return true;
})();
}

  private async attachNativeListeners(): Promise<void> {
    const handles = await Promise.all([
      addAndroidConnectionServiceListener('androidConnectionSnapshot', (snapshot) => {
return (this.disposed) ? (() => {
          return;
        })() : (() => {
this.applySnapshot(snapshot);
})();
}),
      addAndroidConnectionServiceListener('androidConnectionServerFrame', (frame) => {
return (this.disposed) ? (() => {
          return;
        })() : (() => {
this.dispatchServerFrame(frame);
})();
}),
      addAndroidConnectionServiceListener('androidConnectionChannelMessage', (event) => {
return (this.disposed) ? (() => {
          return;
        })() : (() => {
this.dispatchChannelMessage(event);
})();
}),
      addAndroidConnectionServiceListener('androidConnectionChannelOpened', (event) => {
return (this.disposed) ? (() => {
          return;
        })() : (() => {
this.dispatchChannelOpened(event);
})();
}),
      addAndroidConnectionServiceListener('androidConnectionChannelClosed', (event) => {
return (this.disposed) ? (() => {
          return;
        })() : (() => {
this.dispatchChannelClosed(event);
})();
}),
      addAndroidConnectionServiceListener('androidConnectionError', (error: AndroidConnectionServiceErrorEvent) => {
return (this.disposed) ? (() => {
          return;
        })() : (error.targetKey !== this.targetKey) ? (() => {
          return;
        })() : (error.kind === 'command-rejected') ? (() => {
          // Native service rejected a command for this target while the JS
          // adapter still projected the channel as usable. Rejecting one
          // channel is a channel fact, not a physical transport fact. Tell
          // the session owner so it can query tmux truth and reopen the exact
          // mux channel before the next frame is sent.
          const command = isRecord(error.command) ? error.command : null;
          const channelId = typeof command?.channelId === 'string' ? command.channelId : '';
          ((channelId
            && (this.projectedChannelIds.has(channelId) || this.readyChannelIds.has(channelId))) ? (() => {
            this.dispatchProjectedChannelClosed(
              channelId,
              error.errorCode || 'native-command-rejected',
              error.errorCode || 'native_command_rejected',
            );
          })() : undefined);
          return;
        })() : (() => {
})();
}),
    ]);
    this.removeListeners.push(...handles.map((handle) => () => handle.remove()));
  }

  getTransportFlowDiagnostics() {
const flow = this.readySnapshot?.transportFlow;
return (!flow) ? (() => {
      return null;
    })() : (() => {
return {
      nativeBufferedBytes: Math.max(0, Math.floor(flow.nativeBufferedBytes)),
      serviceQueuedBytes: Math.max(0, Math.floor(flow.serviceQueuedBytes)),
      serviceQueuedFrames: Math.max(0, Math.floor(flow.serviceQueuedFrames)),
      backpressured: Boolean(flow.backpressured),
      sendStalled: Boolean(flow.sendStalled),
      sampledAt: Math.max(0, Math.floor(flow.sampledAt)),
    };
})();
}

  private clearProjectedChannels(reason: string, code: string) {
const channelIds = Array.from(this.projectedChannelIds);
return (channelIds.length === 0) ? (() => {
      this.readyChannelIds.clear();
      return;
    })() : (() => {
for (const channelId of channelIds) {
      this.readyChannelIds.delete(channelId);
      this.projectedChannelIds.delete(channelId);
      this.onmessage?.({
        data: JSON.stringify({
          type: 'mux-channel-closed',
          payload: {
            channelId,
            reason,
            code,
          },
        }),
      });
    }
})();
}

  send(data: string | ArrayBuffer): void {
return (this.disposed) ? (() => {
      throw new Error('AndroidConnectionServiceTransportSocket is disposed');
    })() : (typeof data !== 'string') ? (() => {
      throw new Error('AndroidConnectionServiceTransportSocket requires JSON string channel frames');
    })() : (() => {
let parsed: unknown;
try {
      parsed = JSON.parse(data);
    } catch {
      this.reportFailure('invalid terminal channel frame', { authFailure: false });
      return;
    }
return (!isRecord(parsed) || typeof parsed.type !== 'string') ? (() => {
      this.reportFailure('invalid terminal channel frame', { authFailure: false });
      return;
    })() : (() => {
const command = mapFrameToCommand(parsed);
return (!command) ? (() => {
      this.reportFailure(`unsupported terminal channel frame: ${parsed.type}`, { authFailure: false });
      return;
    })() : (() => {
void Promise.resolve(sendAndroidConnectionCommand({ ...command, targetKey: this.targetKey })).catch((error) => {
return (this.disposed) ? (() => {
        return;
      })() : (() => {
const channelId = readCommandChannelId(command);
((channelId
        && (this.projectedChannelIds.has(channelId) || this.readyChannelIds.has(channelId))) ? (() => {
        this.dispatchProjectedChannelClosed(
          channelId,
          error instanceof Error ? error.message : String(error),
          'native_command_rejected',
        );
      })() : undefined);
})();
});
})();
})();
})();
}

  close(_code?: number, _reason?: string): void {
return (this.disposed) ? (() => {
      return;
    })() : (() => {
this.projectionDetached = true;
this.readyState = WebSocket.CLOSED;
this.removeNativeListeners();
this.onclose?.({ code: 1000, reason: 'ui-detach' });
})();
}

  reportFailure(reason: string, options?: { authFailure?: boolean }): void {
return (this.disposed) ? (() => {
      return;
    })() : (() => {
const event: BridgeSocketCloseLike = {
      code: options?.authFailure ? 4001 : 4000,
      reason,
      retryable: !options?.authFailure,
    };
this.disposed = true;
this.readyState = WebSocket.CLOSED;
this.removeNativeListeners();
this.onclose?.(event);
this.onerror?.(new Event('error'));
})();
}

  getDiagnostics() {
    const route = this.readySnapshot?.route;
    const resolvedPath = this.readySnapshot?.resolvedPath ?? (
      route?.mode === 'manual'
        && (route.path === 'rtc-direct' || route.path === 'rtc-relay'
          || route.path === 'lan' || route.path === 'tailscale'
          || route.path === 'ipv4' || route.path === 'ipv6')
        ? route.path
        : undefined
    );
    const mode: 'auto' | 'websocket' | 'webrtc' = route?.mode === 'manual'
      ? resolvedPath === 'rtc-direct' || resolvedPath === 'rtc-relay'
        ? 'webrtc'
        : 'websocket'
      : resolvedPath === 'rtc-direct' || resolvedPath === 'rtc-relay'
        ? 'webrtc'
        : 'auto';
    return {
      mode,
      ...(resolvedPath ? { resolvedPath } : {}),
      ...(this.readySnapshot?.resolvedRelayTransport
        ? { resolvedRelayTransport: this.readySnapshot.resolvedRelayTransport }
        : {}),
      ...(this.readySnapshot?.resolvedEndpoint
        ? { resolvedEndpoint: this.readySnapshot.resolvedEndpoint }
        : {}),
      ...(this.readySnapshot?.selectedIcePair
        ? { selectedIcePair: this.readySnapshot.selectedIcePair }
        : {}),
      stage: this.readyState === WebSocket.OPEN ? 'open' as const : 'closed' as const,
      attempts: [],
    };
  }

  private applySnapshot(snapshot: AndroidConnectionServiceSnapshot) {
const isThisTarget = snapshot.target?.targetKey === this.targetKey;
return (!isThisTarget) ? (() => {
      return;
    })() : (!matchesAndroidConnectionServiceTargetRoute(snapshot.target, this.target)) ? (() => {
      ((snapshot.generation) ? (() => { this.retiredGenerations.add(snapshot.generation); })() : undefined);
      return;
    })() : (snapshot.state === 'resolving-target' || snapshot.state === 'connecting') ? (() => {
return (snapshot.generation && this.retiredGenerations.has(snapshot.generation)) ? (() => { return; })() : (() => {
for (const __policyCond1 of [(this.readyGeneration)]) { for (let __policyOnce1 = __policyCond1 ? 1 : 0; __policyOnce1-- > 0;) {
        for (let __policyOnce6 = (!snapshot.generation || snapshot.generation === this.readyGeneration) ? 1 : 0; __policyOnce6-- > 0;) { return; }
        this.clearProjectedChannels('service-reconnect', 'native_reconnect');
        this.retiredGenerations.add(this.readyGeneration!);
        this.readyGeneration = null;
        this.muxReadyGeneration = null;
        this.muxReadyPayload = null;
        this.muxReadyPayloadGeneration = null;
        this.readySnapshot = null;
        this.readyChannelIds.clear();
        this.projectedChannelIds.clear();
        this.projectedChannelsGeneration = null;
      } for (let __policyElse1 = __policyCond1 ? 0 : 1; __policyElse1-- > 0;) { ((this.pendingGeneration && snapshot.generation && snapshot.generation !== this.pendingGeneration) ? (() => {
        this.retiredGenerations.add(this.pendingGeneration);
      })() : undefined); } }
this.readyState = WebSocket.CONNECTING;
this.pendingGeneration = snapshot.generation;
return;
})();
})() : (snapshot.state === 'mux-ready' || snapshot.state === 'channels-ready' || snapshot.state === 'healthy') ? (() => {
return (snapshot.generation != null && this.retiredGenerations.has(snapshot.generation)) ? (() => { return; })() : (() => {
const payload = isRecord(snapshot.muxReadyPayload)
        ? snapshot.muxReadyPayload
        : this.muxReadyPayloadGeneration === snapshot.generation ? this.muxReadyPayload : null;
return (!snapshot.generation || !payload) ? (() => { return; })() : (() => {
((this.readyGeneration && snapshot.generation !== this.readyGeneration) ? (() => {
        this.clearProjectedChannels('service-reconnect', 'native_reconnect');
        this.retiredGenerations.add(this.readyGeneration!);
        this.readyGeneration = null;
        this.muxReadyGeneration = null;
        this.muxReadyPayload = null;
        this.muxReadyPayloadGeneration = null;
        this.projectedOpenGeneration = null;
        this.readyChannelIds.clear();
        this.projectedChannelIds.clear();
        this.projectedChannelsGeneration = null;
      })() : undefined);
((this.pendingGeneration && snapshot.generation !== this.pendingGeneration) ? (() => {
        this.retiredGenerations.add(this.pendingGeneration);
        this.pendingGeneration = null;
      })() : undefined);
this.readyGeneration = snapshot.generation;
this.pendingGeneration = null;
this.muxReadyPayload = { ...payload };
this.muxReadyPayloadGeneration = snapshot.generation;
this.readySnapshot = snapshot;
((this.readyState !== WebSocket.OPEN) ? (() => {
        this.readyState = WebSocket.OPEN;
      })() : undefined);
this.reconcileSnapshotChannels(snapshot);
return;
})();
})();
})() : (snapshot.state === 'authentication-error' || snapshot.state === 'terminal-error') ? (() => {
      this.reportFailure(snapshot.error?.message || snapshot.state, {
        authFailure: snapshot.state === 'authentication-error',
      });
      return;
    })() : (() => {
for (let __policyOnce2 = (snapshot.state === 'backoff-reconnect') ? 1 : 0; __policyOnce2-- > 0;) {
      const hadReadyGeneration = Boolean(this.readyGeneration);
      const hadPendingGeneration = Boolean(this.pendingGeneration);
      for (let __policyOnce11 = (snapshot.generation && this.readyGeneration && snapshot.generation !== this.readyGeneration) ? 1 : 0; __policyOnce11-- > 0;) { return; }
      this.clearProjectedChannels('service-reconnect', 'native_reconnect');
      this.readyState = WebSocket.CLOSED;
      const retiredGeneration = snapshot.generation || this.readyGeneration || this.pendingGeneration;
      ((retiredGeneration) ? (() => { this.retiredGenerations.add(retiredGeneration); })() : undefined);
      this.readyGeneration = null;
      this.pendingGeneration = null;
      this.muxReadyGeneration = null;
      this.muxReadyPayload = null;
      this.muxReadyPayloadGeneration = null;
      this.projectedOpenGeneration = null;
      this.readySnapshot = null;
      this.readyChannelIds.clear();
      this.projectedChannelIds.clear();
      this.projectedChannelsGeneration = null;
      ((hadReadyGeneration || hadPendingGeneration) ? (() => {
        this.onclose?.({ code: 1000, reason: 'service-reconnect' });
      })() : undefined);
    }
})();
}

  private dispatchServerFrame(frame: AndroidConnectionServiceServerFrame) {
return (this.disposed || frame.targetKey !== this.targetKey) ? (() => { return; })() : (this.retiredGenerations.has(frame.generation)
      || (this.readyGeneration && frame.generation !== this.readyGeneration)
      || (!this.readyGeneration && this.pendingGeneration && frame.generation !== this.pendingGeneration)) ? (() => { return; })() : (frame.type === 'mux-ready') ? (() => {
return (this.muxReadyGeneration === frame.generation) ? (() => { return; })() : (() => {
this.readyGeneration = frame.generation;
this.pendingGeneration = null;
((this.readyState !== WebSocket.OPEN) ? (() => { this.readyState = WebSocket.OPEN; })() : undefined);
this.muxReadyPayload = { ...frame.payload };
this.muxReadyPayloadGeneration = frame.generation;
this.scheduleOpenProjection();
return;
})();
})() : (this.readyState !== WebSocket.OPEN) ? (() => {
      return;
    })() : (() => {
this.onmessage?.({
      data: JSON.stringify({
        type: frame.type,
        payload: frame.payload,
      }),
    });
})();
}

  private dispatchChannelOpened(event: AndroidConnectionServiceChannelOpenedEvent) {
return (!this.acceptsReadyGeneration(event.targetKey, event.generation)) ? (() => {
      return;
    })() : (() => {
this.readySnapshot = event.snapshot;
const currentChannel = event.snapshot.channels.find(
      (channel) => channel.channelId === event.channelId && channel.state === 'open',
    );
return (!currentChannel) ? (() => { return; })() : (() => {
this.readyChannelIds.add(event.channelId);
this.projectChannelOpened(
      event.generation,
      event.channelId,
      currentChannel.sessionName || event.sessionName,
      event.snapshot,
      currentChannel.stableId,
    );
})();
})();
}

  private dispatchChannelMessage(event: AndroidConnectionServiceChannelMessage) {
return (!this.acceptsReadyGeneration(event.targetKey, event.generation)) ? (() => {
      return;
    })() : (() => {
this.onmessage?.({
      data: JSON.stringify({
        type: 'mux-channel-message',
        payload: {
          channelId: event.channelId,
          message: event.message,
        },
      }),
    });
})();
}

  private dispatchChannelClosed(event: AndroidConnectionServiceChannelClosedEvent) {
return (!this.acceptsReadyGeneration(event.targetKey, event.generation)) ? (() => {
      return;
    })() : (() => {
this.dispatchProjectedChannelClosed(
      event.channelId,
      event.reason || 'service-channel-closed',
      event.code,
    );
})();
}

  private dispatchProjectedChannelClosed(channelId: string, reason: string, code?: string) {
    this.readyChannelIds.delete(channelId);
    this.projectedChannelIds.delete(channelId);
    this.onmessage?.({
      data: JSON.stringify({
        type: 'mux-channel-closed',
        payload: {
          channelId,
          reason,
          ...(code ? { code } : {}),
        },
      }),
    });
  }

  private reconcileSnapshotChannels(snapshot: AndroidConnectionServiceSnapshot) {
return (!this.readyGeneration || snapshot.generation !== this.readyGeneration) ? (() => { return; })() : (() => {
const openChannelIds = new Set(snapshot.channels
      .filter((channel) => channel.state === 'open')
      .map((channel) => channel.channelId));
for (const channelId of Array.from(this.readyChannelIds)) {
      ((!openChannelIds.has(channelId) && !this.projectedChannelIds.has(channelId)) ? (() => {
        this.dispatchProjectedChannelClosed(
          channelId,
          'native-snapshot-channel-closed',
          'native_channel_closed',
        );
      })() : undefined);
    }
this.readyChannelIds = new Set([
      ...Array.from(openChannelIds).filter((channelId) => (
        this.readySnapshot?.channels.some((channel) => (
          channel.channelId === channelId
          && channel.state === 'open'
          && Boolean(channel.sessionName)
        ))
      )),
      ...Array.from(this.readyChannelIds).filter((channelId) => this.projectedChannelIds.has(channelId)),
    ]);
this.scheduleOpenProjection();
})();
}

  private removeNativeListeners() {
    for (const remove of this.removeListeners.splice(0)) {
      void remove();
    }
  }

  private acceptsReadyGeneration(targetKey: string, generation: string) {
    return !this.disposed && targetKey === this.targetKey
      && this.readyState === WebSocket.OPEN && generation === this.readyGeneration;
  }

  private projectChannelOpened(
    generation: string,
    channelId: string,
    sessionName: string,
    snapshot: AndroidConnectionServiceSnapshot,
    stableId?: string,
  ) {
return (!this.onmessage || generation !== this.readyGeneration) ? (() => { return; })() : (() => {
((this.projectedChannelsGeneration !== generation) ? (() => {
      this.projectedChannelsGeneration = generation;
      this.projectedChannelIds.clear();
    })() : undefined);
return (this.projectedChannelIds.has(channelId)) ? (() => { return; })() : (() => {
this.projectedChannelIds.add(channelId);
this.onmessage({
      data: JSON.stringify({
        type: 'mux-channel-opened',
        payload: {
          channelId,
          sessionName,
          ...(stableId ? { stableId } : {}),
          snapshot,
        },
      }),
    });
})();
})();
}

  private scheduleOpenProjection() {
return (this.openProjectionScheduled || this.disposed || !this.onopen) ? (() => { return; })() : (() => {
this.openProjectionScheduled = true;
queueMicrotask(() => {
this.openProjectionScheduled = false;
return (this.disposed || this.readyState !== WebSocket.OPEN || !this.onopen) ? (() => { return; })() : (() => {
const generation = this.readyGeneration;
return (!generation) ? (() => { return; })() : (() => {
((this.projectedOpenGeneration !== generation) ? (() => {
        this.projectedOpenGeneration = generation;
        this.onopen(new Event('open'));
      })() : undefined);
((this.onmessage && this.muxReadyGeneration !== generation
        && this.muxReadyPayloadGeneration === generation && this.muxReadyPayload) ? (() => {
        this.muxReadyGeneration = generation;
        this.onmessage({ data: JSON.stringify({ type: 'mux-ready', payload: this.muxReadyPayload }) });
      })() : undefined);
for (let __policyOnce3 = (this.readySnapshot) ? 1 : 0; __policyOnce3-- > 0;) {
        __policyT1: for (const channelId of this.readyChannelIds) {
          const readySnapshot = this.readySnapshot!;
          const channel = readySnapshot.channels.find(
            (candidate) => candidate.channelId === channelId && candidate.state === 'open',
          );
          for (let __policyOnce19 = (!channel?.sessionName) ? 1 : 0; __policyOnce19-- > 0;) { continue __policyT1; }
          this.projectChannelOpened(
            generation,
            channelId,
            channel!.sessionName!,
            readySnapshot,
            channel!.stableId,
          );
        }
      }
})();
})();
});
})();
}
}
