// @policy-table
import type { ClientControlDirectoryRuntime } from './client-control-directory-runtime';
import type {
  BridgeSocketCloseLike,
  BridgeSocketMessageLike,
  BridgeTransportSocket,
  TraversalDiagnostics,
  TraversalTransportMode,
} from './traversal/types';

interface ClientControlPlaneTransportOptions {
  daemonHostId: string;
  mode: TraversalTransportMode;
  directoryRuntime: Pick<ClientControlDirectoryRuntime, 'isConfirmed' | 'read' | 'readStatus' | 'subscribe'>;
  openConfirmedTransport: () => BridgeTransportSocket;
  canDialSavedTarget?: () => boolean;
  confirmationTimeoutMs?: number;
}

export class ClientControlPlaneTransport implements BridgeTransportSocket {
  public onopen: ((event?: Event) => void) | null = null;

  public onmessage: ((event: BridgeSocketMessageLike) => void) | null = null;

  public onerror: ((event?: Event) => void) | null = null;

  public onclose: ((event?: BridgeSocketCloseLike) => void) | null = null;

  private inner: BridgeTransportSocket | null = null;

  private closed = false;

  private failureReason: string | undefined;

  private unsubscribe: (() => void) | null;

  private bulkChannelRequested = false;

  private confirmationTimer: ReturnType<typeof setTimeout> | null = null;

  public constructor(private readonly options: ClientControlPlaneTransportOptions) {
    this.unsubscribe = options.directoryRuntime.subscribe(() => this.openWhenConfirmed());
    this.confirmationTimer = setTimeout(
      () => this.failWaitingForControlDirectory(),
      options.confirmationTimeoutMs ?? 4_500,
    );
    queueMicrotask(() => this.openWhenConfirmed());
  }

  public get readyState() {
    return this.inner?.readyState ?? (this.closed ? WebSocket.CLOSED : WebSocket.CONNECTING);
  }

  public get bufferedAmount() {
    return this.inner?.bufferedAmount || 0;
  }

  private openWhenConfirmed() {
return (this.closed || this.inner) ? (() => { return; })() : (() => {
const confirmed = this.options.directoryRuntime.isConfirmed();
return (confirmed && !this.options.directoryRuntime.read(this.options.daemonHostId)) ? (() => {
      this.clearConfirmationTimer();
      this.closed = true;
      this.failureReason = `confirmed control directory has no target ${this.options.daemonHostId}`;
      this.unsubscribe?.();
      this.unsubscribe = null;
      this.onclose?.({ code: 4404, reason: this.failureReason });
      return;
    })() : (() => {
let inner: BridgeTransportSocket;
try {
      for (let __policyOnce1 = (!confirmed && !this.options.canDialSavedTarget?.()) ? 1 : 0; __policyOnce1-- > 0;) { return; }
      inner = this.options.openConfirmedTransport();
    } catch (error) {
      this.clearConfirmationTimer();
      this.closed = true;
      const message = error instanceof Error ? error.message : String(error);
      this.failureReason = `confirmed transport configuration failed: ${message}`;
      this.unsubscribe?.();
      this.unsubscribe = null;
      this.onclose?.({ code: 4409, reason: this.failureReason });
      return;
    }
this.clearConfirmationTimer();
this.inner = inner;
((this.bulkChannelRequested) ? (() => {
      inner.enableBulkChannel?.();
    })() : undefined);
this.unsubscribe?.();
this.unsubscribe = null;
inner.onopen = (event) => this.onopen?.(event);
inner.onmessage = (event) => this.onmessage?.(event);
inner.onerror = (event) => this.onerror?.(event);
inner.onclose = (event) => this.onclose?.(event);
})();
})();
}

  private clearConfirmationTimer() {
return (this.confirmationTimer === null) ? (() => {
      return;
    })() : (() => {
clearTimeout(this.confirmationTimer);
this.confirmationTimer = null;
})();
}

  private failWaitingForControlDirectory() {
return (this.closed || this.inner) ? (() => {
      return;
    })() : (() => {
this.confirmationTimer = null;
this.closed = true;
this.failureReason = 'control directory confirmation timeout';
this.unsubscribe?.();
this.unsubscribe = null;
this.onclose?.({ code: 4408, reason: this.failureReason });
})();
}

  private resolveWaitingReason() {
const status = this.options.directoryRuntime.readStatus(this.options.daemonHostId);
return (!status.confirmed) ? (() => {
      return `waiting for control directory generation ${status.generation} for target ${this.options.daemonHostId}`;
    })() : (status.targetPresent === false) ? (() => {
      return `confirmed control directory generation ${status.generation} has no target ${this.options.daemonHostId}`;
    })() : (() => {
return `opening confirmed control directory generation ${status.generation} target ${this.options.daemonHostId}`;
})();
}

  public send(data: string | ArrayBuffer) {
return (!this.inner || this.inner.readyState !== WebSocket.OPEN) ? (() => {
      throw new Error('control-confirmed daemon transport is not open');
    })() : (() => {
this.inner.send(data);
})();
}

  public close(code?: number, reason?: string) {
return (this.closed) ? (() => {
      return;
    })() : (() => {
this.closed = true;
this.clearConfirmationTimer();
this.unsubscribe?.();
this.unsubscribe = null;
this.inner?.close(code, reason);
})();
}

  public raceMuxHello(sessionId: string, deviceId?: string) {
    return this.inner?.raceMuxHello?.(sessionId, deviceId) ?? false;
  }

  public probeStandbyPaths() {
    return this.inner?.probeStandbyPaths?.() ?? false;
  }

  public confirmTransportReady() {
    this.inner?.confirmTransportReady?.();
  }

  public enableBulkChannel(): boolean {
    this.bulkChannelRequested = true;
    return this.inner?.enableBulkChannel?.() ?? false;
  }

  public bufferedAmountForLane(lane: 'control' | 'bulk') {
    return this.inner?.bufferedAmountForLane?.(lane) ?? this.bufferedAmount;
  }

  public reportFailure(reason: string, options?: { authFailure?: boolean }) {
    this.failureReason = reason;
    this.inner?.reportFailure(reason, options);
  }

  public getDiagnostics(): TraversalDiagnostics {
return (this.inner) ? (() => {
      return this.inner.getDiagnostics();
    })() : (() => {
return {
      mode: this.options.mode,
      stage: this.closed ? (this.failureReason ? 'error' : 'closed') : 'connecting',
      reason: this.failureReason || this.resolveWaitingReason(),
      attempts: [],
    };
})();
}
}
