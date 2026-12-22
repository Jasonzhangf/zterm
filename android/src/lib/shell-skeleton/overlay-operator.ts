// @policy-table
import type { ShellControlEventMap, TypedEventBus } from './event-bus';
import type { CornerSlotId } from './module-config';

export type OverlayDismissReason =
  | 'trigger-toggle'
  | 'backdrop-dismiss'
  | 'commit-auto-dismiss'
  | 'escape'
  | 'module-switch';

export interface ShellOverlaySnapshot {
  readonly activeCorner: CornerSlotId | null;
  readonly windowId: string | null;
}

export class ShellOverlayOperator {
  private readonly eventBus: TypedEventBus<ShellControlEventMap>;
  private readonly listeners = new Set<() => void>();
  private snapshot: ShellOverlaySnapshot = Object.freeze({
    activeCorner: null,
    windowId: null,
  });

  constructor(eventBus: TypedEventBus<ShellControlEventMap>) {
    this.eventBus = eventBus;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): ShellOverlaySnapshot => this.snapshot;

  toggleCorner(slot: CornerSlotId, windowId: string): void {
return (this.snapshot.activeCorner === slot && this.snapshot.windowId === windowId) ? (() => {
      this.dismiss('trigger-toggle', windowId);
      return;
    })() : (() => {
this.openCorner(slot, windowId);
})();
}

  openCorner(slot: CornerSlotId, windowId: string): void {
return (this.snapshot.activeCorner === slot && this.snapshot.windowId === windowId) ? (() => {
      return;
    })() : (() => {
this.snapshot = Object.freeze({
      activeCorner: slot,
      windowId,
    });
this.notify();
this.eventBus.publish(
      'shell/corner-overlay-changed',
      {
        windowId,
        activeCorner: slot,
        reason: 'trigger-toggle',
      },
      { source: 'operator.overlay' },
    );
})();
}

  dismiss(reason: OverlayDismissReason, fallbackWindowId = 'win-1'): void {
return (this.snapshot.activeCorner === null) ? (() => {
      return;
    })() : (() => {
const windowId = this.snapshot.windowId ?? fallbackWindowId;
this.snapshot = Object.freeze({
      activeCorner: null,
      windowId: null,
    });
this.notify();
this.eventBus.publish(
      'shell/corner-overlay-changed',
      {
        windowId,
        activeCorner: null,
        reason,
      },
      { source: 'operator.overlay' },
    );
})();
}

  private notify(): void {
    for (const listener of Array.from(this.listeners)) {
      listener();
    }
  }
}
