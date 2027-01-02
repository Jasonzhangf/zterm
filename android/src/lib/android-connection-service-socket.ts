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
import { parseWireTypedMessage } from '@zterm/shared/connection/protocol';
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
return (!flow) ? (0) : (Math.max(0, Math.floor(flow.nativeBufferedBytes + flow.serviceQueuedBytes)));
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
        if ((handler)) this.scheduleOpenProjection();
  }
  get onmessage(): ((event: BridgeSocketMessageLike) => void) | null { return this.messageHandler; }
  set onmessage(handler: ((event: BridgeSocketMessageLike) => void) | null) {
    this.messageHandler = handler;
        if ((handler)) this.scheduleOpenProjection();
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
  private lastDiagnosticsSnapshot: AndroidConnectionServiceSnapshot | null = null;
  private readyChannelIds = new Set<string>();
  private projectedChannelIds = new Set<string>();
  private projectedChannelsGeneration: string | null = null;
  private openProjectionScheduled = false;

  constructor(private readonly target: AndroidConnectionServiceTarget) {
    this.targetKey = target.targetKey;
    this.readyState = WebSocket.CONNECTING;
  }

  async start(): Promise<AndroidConnectionServiceSnapshot | null> {
if ((this.disposed)) throw new Error('AndroidConnectionServiceTransportSocket is disposed');
return (async () => {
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
if ((this.disposed)) throw new Error('AndroidConnectionServiceTransportSocket is disposed');
if ((!this.projectionDetached)) return false;
return (async () => {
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
if ((this.disposed)) return undefined;
this.applySnapshot(snapshot);
return undefined;
}),
      addAndroidConnectionServiceListener('androidConnectionServerFrame', (frame) => {
if ((this.disposed)) return undefined;
this.dispatchServerFrame(frame);
return undefined;
}),
      addAndroidConnectionServiceListener('androidConnectionChannelMessage', (event) => {
if ((this.disposed)) return undefined;
this.dispatchChannelMessage(event);
return undefined;
}),
      addAndroidConnectionServiceListener('androidConnectionChannelOpened', (event) => {
if ((this.disposed)) return undefined;
this.dispatchChannelOpened(event);
return undefined;
}),
      addAndroidConnectionServiceListener('androidConnectionChannelClosed', (event) => {
if ((this.disposed)) return undefined;
this.dispatchChannelClosed(event);
return undefined;
}),
      addAndroidConnectionServiceListener('androidConnectionError', (error: AndroidConnectionServiceErrorEvent) => {
if ((this.disposed)) return undefined;
if ((error.targetKey !== this.targetKey)) return undefined;
if ((error.kind === 'command-rejected')) {
// Native service rejected a command for this target while the JS
// adapter still projected the channel as usable. Rejecting one
// channel is a channel fact, not a physical transport fact. Tell
// the session owner so it can query tmux truth and reopen the exact
// mux channel before the next frame is sent.
const command = isRecord(error.command) ? error.command : null;
const channelId = typeof command?.channelId === 'string' ? command.channelId : '';
if ((channelId
  && (this.projectedChannelIds.has(channelId) || this.readyChannelIds.has(channelId)))) this.dispatchProjectedChannelClosed(
    channelId,
    error.errorCode || 'native-command-rejected',
    error.errorCode || 'native_command_rejected',
  );
return;
}
return undefined;
}),
    ]);
    this.removeListeners.push(...handles.map((handle) => () => handle.remove()));
  }

  getTransportFlowDiagnostics() {
const flow = this.readySnapshot?.transportFlow;
return (!flow) ? (null) : ({
      nativeBufferedBytes: Math.max(0, Math.floor(flow.nativeBufferedBytes)),
      serviceQueuedBytes: Math.max(0, Math.floor(flow.serviceQueuedBytes)),
      serviceQueuedFrames: Math.max(0, Math.floor(flow.serviceQueuedFrames)),
      backpressured: Boolean(flow.backpressured),
      sendStalled: Boolean(flow.sendStalled),
      sampledAt: Math.max(0, Math.floor(flow.sampledAt)),
    });
}

  private clearProjectedChannels(reason: string, code: string) {
const channelIds = Array.from(this.projectedChannelIds);
if ((channelIds.length === 0)) {
this.readyChannelIds.clear();
return;
}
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
return undefined;
}

  send(data: string | ArrayBuffer): void {
if ((this.disposed)) throw new Error('AndroidConnectionServiceTransportSocket is disposed');
if ((typeof data !== 'string')) throw new Error('AndroidConnectionServiceTransportSocket requires JSON string channel frames');
const parsed = parseWireTypedMessage(data);
if ((!parsed)) {
this.reportFailure('invalid terminal channel frame', { authFailure: false });
return;
}
const command = mapFrameToCommand(parsed);
if ((!command)) {
this.reportFailure(`unsupported terminal channel frame: ${parsed.type}`, { authFailure: false });
return;
}
void Promise.resolve(sendAndroidConnectionCommand({ ...command, targetKey: this.targetKey })).catch((error) => {
if ((this.disposed)) return undefined;
const channelId = readCommandChannelId(command);
if ((channelId
        && (this.projectedChannelIds.has(channelId) || this.readyChannelIds.has(channelId)))) this.dispatchProjectedChannelClosed(
    channelId,
    error instanceof Error ? error.message : String(error),
    'native_command_rejected',
  );
return undefined;
});
return undefined;
}

  close(_code?: number, _reason?: string): void {
if ((this.disposed)) return undefined;
this.projectionDetached = true;
this.readyState = WebSocket.CLOSED;
this.removeNativeListeners();
this.onclose?.({ code: 1000, reason: 'ui-detach' });
return undefined;
}

  reportFailure(reason: string, options?: { authFailure?: boolean }): void {
if ((this.disposed)) return undefined;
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
return undefined;
}

  async recoverTarget(reason: string, forceReset = false): Promise<boolean> {
    if (this.disposed) return false;
    const result = await sendAndroidConnectionCommand({
      type: 'recover-target',
      targetKey: this.targetKey,
      reason: reason.trim() || 'ui-recover',
      forceReset: forceReset === true,
    });
    return Boolean(result?.ok);
  }

  private rememberDiagnosticsSnapshot(snapshot: AndroidConnectionServiceSnapshot) {
    const prior = this.readySnapshot ?? this.lastDiagnosticsSnapshot;
    const nextRouteDiagnostics = Array.isArray(snapshot.routeDiagnostics) && snapshot.routeDiagnostics.length > 0
      ? snapshot.routeDiagnostics.map((entry) => ({ ...entry }))
      : prior?.routeDiagnostics;
    this.lastDiagnosticsSnapshot = {
      ...snapshot,
      resolvedPath: snapshot.resolvedPath ?? prior?.resolvedPath ?? null,
      resolvedRelayTransport: snapshot.resolvedRelayTransport ?? prior?.resolvedRelayTransport ?? null,
      resolvedEndpoint: snapshot.resolvedEndpoint ?? prior?.resolvedEndpoint ?? null,
      selectedIcePair: snapshot.selectedIcePair ?? prior?.selectedIcePair ?? null,
      ...(nextRouteDiagnostics ? { routeDiagnostics: nextRouteDiagnostics } : {}),
    };
  }

  getDiagnostics() {
    const diagSnapshot = this.readySnapshot ?? this.lastDiagnosticsSnapshot;
    const route = diagSnapshot?.route;
    const resolvedPath = diagSnapshot?.resolvedPath ?? (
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
    const attempts = (diagSnapshot?.routeDiagnostics ?? []).map((entry) => {
      const attemptReason = entry.reason || entry.failureCode || undefined;
      return {
        kind: (entry.path === 'rtc-direct' || entry.path === 'rtc-relay' ? 'rtc' : 'ws') as 'rtc' | 'ws',
        path: entry.path as NonNullable<typeof resolvedPath>,
        endpoint: entry.endpoint,
        stage: entry.selected ? 'open' as const : 'error' as const,
        ok: Boolean(entry.selected),
        ...(attemptReason ? { reason: attemptReason } : {}),
        ...(typeof entry.elapsedMs === 'number' ? { rttMs: entry.elapsedMs } : {}),
      };
    });
    return {
      mode,
      ...(resolvedPath ? { resolvedPath } : {}),
      ...(diagSnapshot?.resolvedRelayTransport
        ? { resolvedRelayTransport: diagSnapshot.resolvedRelayTransport }
        : {}),
      ...(diagSnapshot?.resolvedEndpoint
        ? { resolvedEndpoint: diagSnapshot.resolvedEndpoint }
        : {}),
      ...(diagSnapshot?.selectedIcePair
        ? { selectedIcePair: diagSnapshot.selectedIcePair }
        : {}),
      ...(this.readyState !== WebSocket.OPEN && diagSnapshot?.error?.message
        ? { reason: diagSnapshot.error.message }
        : {}),
      stage: this.readyState === WebSocket.OPEN ? 'open' as const : 'closed' as const,
      attempts,
    };
  }

  private applySnapshot(snapshot: AndroidConnectionServiceSnapshot) {
const isThisTarget = snapshot.target?.targetKey === this.targetKey;
if ((!isThisTarget)) return undefined;
if ((!matchesAndroidConnectionServiceTargetRoute(snapshot.target, this.target))) {
if ((snapshot.generation)) this.retiredGenerations.add(snapshot.generation);
return;
}
if ((snapshot.state === 'resolving-target' || snapshot.state === 'connecting')) {
if ((snapshot.generation && this.retiredGenerations.has(snapshot.generation))) return undefined;
this.rememberDiagnosticsSnapshot(snapshot);
for (const __policyCond1 of [(this.readyGeneration)]) { if (__policyCond1) {
        if ((!snapshot.generation || snapshot.generation === this.readyGeneration)) { return; }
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
      } for (let __policyElse1 = __policyCond1 ? 0 : 1; __policyElse1-- > 0;) {       if ((this.pendingGeneration && snapshot.generation && snapshot.generation !== this.pendingGeneration)) this.retiredGenerations.add(this.pendingGeneration); } }
this.readyState = WebSocket.CONNECTING;
this.pendingGeneration = snapshot.generation;
return;
}
if ((snapshot.state === 'mux-ready' || snapshot.state === 'channels-ready' || snapshot.state === 'healthy')) {
if ((snapshot.generation != null && this.retiredGenerations.has(snapshot.generation))) return undefined;
const payload = isRecord(snapshot.muxReadyPayload)
        ? snapshot.muxReadyPayload
        : this.muxReadyPayloadGeneration === snapshot.generation ? this.muxReadyPayload : null;
if ((!snapshot.generation || !payload)) return undefined;
if ((this.readyGeneration && snapshot.generation !== this.readyGeneration)) {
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
}
if ((this.pendingGeneration && snapshot.generation !== this.pendingGeneration)) {
  this.retiredGenerations.add(this.pendingGeneration);
  this.pendingGeneration = null;
}
this.readyGeneration = snapshot.generation;
this.pendingGeneration = null;
this.muxReadyPayload = { ...payload };
this.muxReadyPayloadGeneration = snapshot.generation;
this.readySnapshot = snapshot;
this.rememberDiagnosticsSnapshot(snapshot);
if ((this.readyState !== WebSocket.OPEN)) this.readyState = WebSocket.OPEN;
this.reconcileSnapshotChannels(snapshot);
return;
}
if ((snapshot.state === 'authentication-error' || snapshot.state === 'terminal-error')) {
this.rememberDiagnosticsSnapshot(snapshot);
this.reportFailure(snapshot.error?.message || snapshot.state, {
  authFailure: snapshot.state === 'authentication-error',
});
return;
}
if ((snapshot.state === 'backoff-reconnect')) {
      const hadReadyGeneration = Boolean(this.readyGeneration);
      const hadPendingGeneration = Boolean(this.pendingGeneration);
      if ((snapshot.generation && this.readyGeneration && snapshot.generation !== this.readyGeneration)) { return; }
      this.rememberDiagnosticsSnapshot(snapshot);
      this.clearProjectedChannels('service-reconnect', 'native_reconnect');
      this.readyState = WebSocket.CLOSED;
      const retiredGeneration = snapshot.generation || this.readyGeneration || this.pendingGeneration;
            if ((retiredGeneration)) this.retiredGenerations.add(retiredGeneration);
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
            if ((hadReadyGeneration || hadPendingGeneration)) this.onclose?.({ code: 1000, reason: 'service-reconnect' });
    }
return undefined;
}

  private dispatchServerFrame(frame: AndroidConnectionServiceServerFrame) {
if ((this.disposed || frame.targetKey !== this.targetKey)) return undefined;
if ((this.retiredGenerations.has(frame.generation)
      || (this.readyGeneration && frame.generation !== this.readyGeneration)
      || (!this.readyGeneration && this.pendingGeneration && frame.generation !== this.pendingGeneration))) return undefined;
if ((frame.type === 'mux-ready')) {
if ((this.muxReadyGeneration === frame.generation)) return undefined;
this.readyGeneration = frame.generation;
this.pendingGeneration = null;
if ((this.readyState !== WebSocket.OPEN)) this.readyState = WebSocket.OPEN;
this.muxReadyPayload = { ...frame.payload };
this.muxReadyPayloadGeneration = frame.generation;
this.scheduleOpenProjection();
return;
}
if ((this.readyState !== WebSocket.OPEN)) return undefined;
this.onmessage?.({
      data: JSON.stringify({
        type: frame.type,
        payload: frame.payload,
      }),
    });
return undefined;
}

  private dispatchChannelOpened(event: AndroidConnectionServiceChannelOpenedEvent) {
if ((!this.acceptsReadyGeneration(event.targetKey, event.generation))) return undefined;
this.readySnapshot = event.snapshot;
const currentChannel = event.snapshot.channels.find(
      (channel) => channel.channelId === event.channelId && channel.state === 'open',
    );
if ((!currentChannel)) return undefined;
this.readyChannelIds.add(event.channelId);
this.projectChannelOpened(
      event.generation,
      event.channelId,
      currentChannel.sessionName || event.sessionName,
      event.snapshot,
      currentChannel.stableId,
    );
return undefined;
}

  private dispatchChannelMessage(event: AndroidConnectionServiceChannelMessage) {
if ((!this.acceptsReadyGeneration(event.targetKey, event.generation))) return undefined;
this.onmessage?.({
      data: JSON.stringify({
        type: 'mux-channel-message',
        payload: {
          channelId: event.channelId,
          message: event.message,
        },
      }),
    });
return undefined;
}

  private dispatchChannelClosed(event: AndroidConnectionServiceChannelClosedEvent) {
if ((!this.acceptsReadyGeneration(event.targetKey, event.generation))) return undefined;
this.dispatchProjectedChannelClosed(
      event.channelId,
      event.reason || 'service-channel-closed',
      event.code,
    );
return undefined;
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
if ((!this.readyGeneration || snapshot.generation !== this.readyGeneration)) return undefined;
const openChannelIds = new Set(snapshot.channels
      .filter((channel) => channel.state === 'open')
      .map((channel) => channel.channelId));
for (const channelId of Array.from(this.readyChannelIds)) if ((!openChannelIds.has(channelId) && !this.projectedChannelIds.has(channelId))) this.dispatchProjectedChannelClosed(
          channelId,
          'native-snapshot-channel-closed',
          'native_channel_closed',
        );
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
return undefined;
}

  private removeNativeListeners() {
    for (const remove of this.removeListeners.splice(0)) void remove();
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
if ((!this.onmessage || generation !== this.readyGeneration)) return undefined;
if ((this.projectedChannelsGeneration !== generation)) {
  this.projectedChannelsGeneration = generation;
  this.projectedChannelIds.clear();
}
if ((this.projectedChannelIds.has(channelId))) return undefined;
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
return undefined;
}

  private scheduleOpenProjection() {
if ((this.openProjectionScheduled || this.disposed || !this.onopen)) return undefined;
this.openProjectionScheduled = true;
queueMicrotask(() => {
this.openProjectionScheduled = false;
if ((this.disposed || this.readyState !== WebSocket.OPEN || !this.onopen)) return undefined;
const generation = this.readyGeneration;
if ((!generation)) return undefined;
if ((this.projectedOpenGeneration !== generation)) {
  this.projectedOpenGeneration = generation;
  this.onopen(new Event('open'));
}
if ((this.onmessage && this.muxReadyGeneration !== generation
        && this.muxReadyPayloadGeneration === generation && this.muxReadyPayload)) {
  this.muxReadyGeneration = generation;
  this.onmessage({ data: JSON.stringify({ type: 'mux-ready', payload: this.muxReadyPayload }) });
}
if ((this.readySnapshot)) __policyT1: for (const channelId of this.readyChannelIds) {
          const readySnapshot = this.readySnapshot!;
          const channel = readySnapshot.channels.find(
            (candidate) => candidate.channelId === channelId && candidate.state === 'open',
          );
          if ((!channel?.sessionName)) { continue __policyT1; }
          this.projectChannelOpened(
            generation,
            channelId,
            channel!.sessionName!,
            readySnapshot,
            channel!.stableId,
          );
        }
return undefined;
});
return undefined;
}
}
