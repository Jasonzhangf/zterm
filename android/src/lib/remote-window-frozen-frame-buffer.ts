// @policy-table
/**
 * Headless last-decoded-frame retention buffer for Remote Window streaming (`client.remote_window_overlay`).
 * Preserves the latest verified frame per target key across transient WebRTC disconnects,
 * stream invalidations, and reconnect handoffs until explicit user close or target switch.
 */

export interface FrozenFrameEntry {
  readonly targetKey: string;
  readonly width: number;
  readonly height: number;
  readonly capturedAtMs: number;
  readonly canvas: HTMLCanvasElement | null;
}

export interface FrozenFrameSourceRect {
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
}

const DEFAULT_MAX_FROZEN_FRAME_ENTRIES = 4;

function releaseFrozenFrameEntry(entry: FrozenFrameEntry | undefined): void {
return (!entry?.canvas) ? (() => {
    return;
  })() : (() => {
entry.canvas.width = 0;
entry.canvas.height = 0;
})();
}

export class RemoteWindowFrozenFrameBuffer {
  private entries = new Map<string, FrozenFrameEntry>();
  private readonly maxEntries: number;

  constructor(maxEntries = DEFAULT_MAX_FROZEN_FRAME_ENTRIES) {
    this.maxEntries = Math.max(1, maxEntries);
  }

  captureFromCanvas(
    targetKey: string,
    source: HTMLCanvasElement | HTMLVideoElement,
    width: number,
    height: number,
    nowMs = Date.now(),
    sourceRect?: FrozenFrameSourceRect | null,
  ): boolean {
return (!targetKey || width <= 0 || height <= 0) ? (() => {
      return false;
    })() : (() => {
const existing = this.entries.get(targetKey);
((existing) ? (() => {
      this.entries.delete(targetKey);
    })() : (() => { ((this.entries.size >= this.maxEntries) ? (() => {
      const oldestKey = this.entries.keys().next().value;
      ((oldestKey !== undefined) ? (() => {
        releaseFrozenFrameEntry(this.entries.get(oldestKey));
        this.entries.delete(oldestKey);
      })() : undefined);
    })() : undefined); })());
const backingCanvas = existing?.canvas
      ?? (typeof document !== 'undefined' ? document.createElement('canvas') : null);
for (let __policyOnce2 = (backingCanvas) ? 1 : 0; __policyOnce2-- > 0;) {
      ((backingCanvas!.width !== width || backingCanvas!.height !== height) ? (() => {
        backingCanvas!.width = width;
        backingCanvas!.height = height;
      })() : undefined);
      const ctx = backingCanvas!.getContext('2d');
      for (let __policyOnce3 = (ctx) ? 1 : 0; __policyOnce3-- > 0;) {
        try {
          ((sourceRect && sourceRect.sw > 0 && sourceRect.sh > 0) ? (() => {
            ctx!.drawImage(source, sourceRect.sx, sourceRect.sy, sourceRect.sw, sourceRect.sh, 0, 0, width, height);
          })() : (() => {
            ctx!.drawImage(source, 0, 0, width, height);
          })());
        } catch {
          return false;
        }
      }
    }
this.entries.set(targetKey, {
      targetKey,
      width,
      height,
      capturedAtMs: nowMs,
      canvas: backingCanvas,
    });
return true;
})();
}

  paintToCanvas(targetKey: string, destination: HTMLCanvasElement): boolean {
const entry = this.entries.get(targetKey);
return (!entry || !entry.canvas || entry.width <= 0 || entry.height <= 0) ? (() => {
      return false;
    })() : (() => {
((destination.width !== entry.width || destination.height !== entry.height) ? (() => {
      destination.width = entry.width;
      destination.height = entry.height;
    })() : undefined);
const ctx = destination.getContext('2d');
return (!ctx) ? (() => {
      return false;
    })() : (() => {
try {
      ctx.drawImage(entry.canvas, 0, 0, entry.width, entry.height);
      return true;
    } catch {
      return false;
    }
})();
})();
}

  hasFrame(targetKey: string): boolean {
    return this.entries.has(targetKey);
  }

  getFrameSize(targetKey: string): { width: number; height: number } | null {
    const entry = this.entries.get(targetKey);
    return entry ? { width: entry.width, height: entry.height } : null;
  }

  clear(targetKey: string): void {
    const existing = this.entries.get(targetKey);
    releaseFrozenFrameEntry(existing);
    this.entries.delete(targetKey);
  }

  clearAll(): void {
    for (const entry of this.entries.values()) {
      releaseFrozenFrameEntry(entry);
    }
    this.entries.clear();
  }
}

export const sharedRemoteWindowFrozenFrameBuffer = new RemoteWindowFrozenFrameBuffer(12);
