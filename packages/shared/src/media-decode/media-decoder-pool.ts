import { resolveDecodedCropRect } from './decoded-frame-crop';
import {
  buildMediaSourceKey,
  decideDecodedSourceLeaseDisposition,
  decideDecoderBackend,
} from './decoded-frame-source-contract';
import {
  globalDecodedFrameSourceHub,
  type DecodedFrameSourceHub,
} from './decoded-frame-source-hub';
import type {
  DecodedCropRect,
  DecoderBackendKind,
  MediaDecoderPoolAttachOptions,
  MediaDecoderPoolDetachOptions,
  MediaDecoderPoolEntrySnapshot,
  MediaDecoderPoolHandle,
  MediaDecoderPoolSlotLayout,
} from './decoded-frame-source-types';

type VideoWithRvfc = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: () => void) => number;
  cancelVideoFrameCallback?: (id: number) => void;
};

interface PooledDecoderEntry {
  readonly streamId: string;
  hostKey: string;
  targetId: string;
  sessionId: string | null;
  pasteShortcut?: 'cmd+v' | 'ctrl+v';
  canvasLayout: MediaDecoderPoolSlotLayout | null;
  readonly video: VideoWithRvfc;
  readonly backend: DecoderBackendKind;
  publishedKeys: string[];
  unpublishFns: Array<() => void>;
  detachedPendingLeaseRelease: boolean;
  rvfcId: number | null;
  disposed: boolean;
  readonly emitFrame: () => void;
  readonly scheduleRvfc: () => void;
}

const DECODER_HOST_ATTR = 'data-zterm-decoder-host';
const DECODER_STREAM_ATTR = 'data-zterm-decoder-stream';
const DECODER_HOST_STYLE = [
  'position: fixed',
  'left: -9999px',
  'top: -9999px',
  'width: 1px',
  'height: 1px',
  'opacity: 0.001',
  'pointer-events: none',
  'overflow: hidden',
  'z-index: -9999',
  'contain: strict',
].join('; ');

export function probeWebCodecsVideoDecoderSupport(): boolean {
  return (
    typeof globalThis !== 'undefined'
    && typeof (globalThis as { VideoDecoder?: unknown }).VideoDecoder === 'function'
  );
}

function resolveDocument(doc?: Document | null): Document | null {
  if (doc !== undefined) {
    return doc;
  }
  return typeof globalThis !== 'undefined' && 'document' in globalThis
    ? (globalThis.document ?? null)
    : null;
}

function createSlotCropResolver(
  slot: MediaDecoderPoolSlotLayout['windows'][number],
  canvasWidth: number,
  canvasHeight: number,
): (drawableW: number, drawableH: number) => DecodedCropRect {
  return (drawableW: number, drawableH: number) =>
    resolveDecodedCropRect(
      drawableW,
      drawableH,
      {
        offsetX: slot.offsetX,
        offsetY: slot.offsetY,
        width: slot.width,
        height: slot.height,
      },
      canvasWidth,
      canvasHeight,
    );
}

export class MediaDecoderPool {
  private readonly entries = new Map<string, PooledDecoderEntry>();
  private hostContainer: HTMLDivElement | null = null;
  private unsubscribeLeaseChanges: (() => void) | null = null;

  constructor(
    private readonly hub: DecodedFrameSourceHub = globalDecodedFrameSourceHub,
    private readonly doc?: Document | null,
  ) {}

  attachMediaStream(
    rawStreamId: string,
    mediaStream: MediaStream,
    options: MediaDecoderPoolAttachOptions,
  ): MediaDecoderPoolHandle {
    const streamId = rawStreamId.trim();
    const hostKey = options.hostKey.trim();
    const targetId = options.targetId.trim();
    const documentRef = resolveDocument(this.doc);
    if (!streamId || !hostKey || !targetId || !documentRef || !documentRef.body) {
      throw new Error('MediaDecoderPool.attachMediaStream requires streamId, hostKey, targetId, and document.body');
    }

    const existing = this.entries.get(streamId);
    if (existing) {
      existing.hostKey = hostKey;
      existing.targetId = targetId;
      existing.sessionId = options.sessionId?.trim() || null;
      existing.pasteShortcut = options.pasteShortcut;
      existing.canvasLayout = options.canvasLayout ?? null;
      existing.detachedPendingLeaseRelease = false;
      this.syncLeaseSubscription();
      if (existing.video.srcObject !== mediaStream) {
        existing.video.srcObject = mediaStream;
        void Promise.resolve(existing.video.play?.()).catch(() => undefined);
      }
      this.republishEntrySources(existing);
      return this.makeHandle(existing);
    }

    const host = this.ensureHostContainer(documentRef);
    const video = documentRef.createElement('video') as VideoWithRvfc;
    video.setAttribute(DECODER_STREAM_ATTR, streamId);
    video.muted = true;
    video.playsInline = true;
    video.autoplay = true;
    video.srcObject = mediaStream;
    host.appendChild(video);

    const backend = decideDecoderBackend({
      hasMediaStream: true,
      hasEncodedChunkSource: false,
      webCodecsSupported: probeWebCodecsVideoDecoderSupport(),
    });

    const entry: PooledDecoderEntry = {
      streamId,
      hostKey,
      targetId,
      sessionId: options.sessionId?.trim() || null,
      pasteShortcut: options.pasteShortcut,
      canvasLayout: options.canvasLayout ?? null,
      video,
      backend,
      publishedKeys: [],
      unpublishFns: [],
      detachedPendingLeaseRelease: false,
      rvfcId: null,
      disposed: false,
      emitFrame: () => {
        if (entry.disposed) {
          return;
        }
        for (const key of entry.publishedKeys) {
          this.hub.notifyFrame(key);
        }
      },
      scheduleRvfc: () => {
        if (entry.disposed || typeof entry.video.requestVideoFrameCallback !== 'function') {
          return;
        }
        entry.rvfcId = entry.video.requestVideoFrameCallback(() => {
          entry.rvfcId = null;
          entry.emitFrame();
          entry.scheduleRvfc();
        });
      },
    };

    this.entries.set(streamId, entry);
    this.republishEntrySources(entry);
    video.addEventListener('loadeddata', entry.emitFrame);
    video.addEventListener('timeupdate', entry.emitFrame);
    entry.scheduleRvfc();
    void Promise.resolve(video.play?.()).catch(() => undefined);

    return this.makeHandle(entry);
  }

  updateStreamLayout(
    rawStreamId: string,
    canvasLayout: MediaDecoderPoolSlotLayout | null,
  ): readonly string[] {
    const entry = this.entries.get(rawStreamId.trim());
    if (!entry || entry.disposed) {
      return [];
    }
    entry.canvasLayout = canvasLayout;
    this.republishEntrySources(entry);
    return [...entry.publishedKeys];
  }

  detachStream(
    rawStreamId: string,
    options?: MediaDecoderPoolDetachOptions,
  ): boolean {
    const streamId = rawStreamId.trim();
    const entry = this.entries.get(streamId);
    if (!entry || entry.disposed) {
      return false;
    }
    if (!options?.force && this.shouldRetainForFloatingLease(entry)) {
      entry.detachedPendingLeaseRelease = true;
      this.syncLeaseSubscription();
      return false;
    }
    this.disposeEntry(entry);
    return true;
  }

  getVideoElement(rawStreamId: string): HTMLVideoElement | null {
    return this.entries.get(rawStreamId.trim())?.video ?? null;
  }

  getActiveStreamIds(): readonly string[] {
    return Array.from(this.entries.keys());
  }

  getEntrySnapshot(rawStreamId: string): MediaDecoderPoolEntrySnapshot | null {
    const entry = this.entries.get(rawStreamId.trim());
    if (!entry) {
      return null;
    }
    return {
      streamId: entry.streamId,
      hostKey: entry.hostKey,
      targetId: entry.targetId,
      sourceKeys: [...entry.publishedKeys],
      detachedPendingLeaseRelease: entry.detachedPendingLeaseRelease,
      backend: entry.backend,
    };
  }

  disposeAll(): void {
    for (const entry of Array.from(this.entries.values())) {
      this.disposeEntry(entry);
    }
    this.syncLeaseSubscription();
    this.removeHostContainerIfEmpty();
  }

  private hasPendingDetachedEntries(): boolean {
    for (const entry of this.entries.values()) {
      if (entry.detachedPendingLeaseRelease && !entry.disposed) {
        return true;
      }
    }
    return false;
  }

  private syncLeaseSubscription(): void {
    const needed = this.hasPendingDetachedEntries();
    if (needed && !this.unsubscribeLeaseChanges) {
      this.unsubscribeLeaseChanges = this.hub.subscribeLeaseChanges(() => {
        this.reapPendingDetachedEntries();
      });
    } else if (!needed && this.unsubscribeLeaseChanges) {
      this.unsubscribeLeaseChanges();
      this.unsubscribeLeaseChanges = null;
    }
  }

  private reapPendingDetachedEntries(): void {
    for (const entry of Array.from(this.entries.values())) {
      if (entry.detachedPendingLeaseRelease && !entry.disposed && !this.shouldRetainForFloatingLease(entry)) {
        this.disposeEntry(entry);
      }
    }
    this.syncLeaseSubscription();
  }

  private ensureHostContainer(documentRef: Document): HTMLDivElement {
    if (this.hostContainer && this.hostContainer.isConnected) {
      return this.hostContainer;
    }
    const existing = documentRef.body.querySelector(`div[${DECODER_HOST_ATTR}="true"]`);
    if (existing instanceof HTMLDivElement) {
      existing.style.cssText = DECODER_HOST_STYLE;
      this.hostContainer = existing;
      return existing;
    }
    const host = documentRef.createElement('div');
    host.setAttribute(DECODER_HOST_ATTR, 'true');
    host.style.cssText = DECODER_HOST_STYLE;
    documentRef.body.appendChild(host);
    this.hostContainer = host;
    return host;
  }

  private removeHostContainerIfEmpty(): void {
    if (this.entries.size > 0 || !this.hostContainer) {
      return;
    }
    this.hostContainer.remove();
    this.hostContainer = null;
  }

  private makeHandle(entry: PooledDecoderEntry): MediaDecoderPoolHandle {
    return {
      streamId: entry.streamId,
      get sourceKeys() {
        return [...entry.publishedKeys];
      },
      video: entry.video,
      updateLayout: (canvasLayout) => this.updateStreamLayout(entry.streamId, canvasLayout),
      detach: (options) => this.detachStream(entry.streamId, options),
    };
  }

  private clearPublishedSources(entry: PooledDecoderEntry): void {
    for (const unpublish of entry.unpublishFns) {
      unpublish();
    }
    entry.unpublishFns = [];
    entry.publishedKeys = [];
  }

  private republishEntrySources(entry: PooledDecoderEntry): void {
    this.clearPublishedSources(entry);
    const getDrawable = () => (entry.disposed ? null : entry.video);
    const layout = entry.canvasLayout;
    const windows = layout?.windows ?? [];
    if (layout && windows.length > 0) {
      for (const slot of windows) {
        const slotTargetId = slot.windowId?.trim();
        if (!slotTargetId) {
          continue;
        }
        const sourceKey = buildMediaSourceKey(entry.hostKey, slotTargetId);
        const sessionMeta = entry.sessionId
          ? {
              sessionId: entry.sessionId,
              streamId: entry.streamId,
              targetId: slotTargetId,
              ...(entry.pasteShortcut ? { pasteShortcut: entry.pasteShortcut } : {}),
            }
          : null;
        entry.publishedKeys.push(sourceKey);
        entry.unpublishFns.push(
          this.hub.publishSource(sourceKey, {
            streamId: entry.streamId,
            targetId: slotTargetId,
            getDrawable,
            getCropRect: createSlotCropResolver(slot, layout.canvasWidth, layout.canvasHeight),
            getSessionMeta: sessionMeta ? () => sessionMeta : undefined,
          }),
        );
      }
    }

    const primaryKey = buildMediaSourceKey(entry.hostKey, entry.targetId);
    if (!entry.publishedKeys.includes(primaryKey)) {
      const sessionMeta = entry.sessionId
        ? {
            sessionId: entry.sessionId,
            streamId: entry.streamId,
            targetId: entry.targetId,
            ...(entry.pasteShortcut ? { pasteShortcut: entry.pasteShortcut } : {}),
          }
        : null;
      entry.publishedKeys.push(primaryKey);
      entry.unpublishFns.push(
        this.hub.publishSource(primaryKey, {
          streamId: entry.streamId,
          targetId: entry.targetId,
          getDrawable,
          getSessionMeta: sessionMeta ? () => sessionMeta : undefined,
        }),
      );
    }
  }

  private shouldRetainForFloatingLease(entry: PooledDecoderEntry): boolean {
    for (const key of entry.publishedKeys) {
      const summary = this.hub.getLeaseSummary(key);
      const disposition = decideDecodedSourceLeaseDisposition({
        hasPanelLease: false,
        hasPreviewLease: false,
        hasFloatingLease: summary.floating > 0,
        tabMounted: false,
      });
      if (disposition === 'retain-floating') {
        return true;
      }
    }
    return false;
  }

  private disposeEntry(entry: PooledDecoderEntry): void {
    entry.disposed = true;
    entry.video.removeEventListener('loadeddata', entry.emitFrame);
    entry.video.removeEventListener('timeupdate', entry.emitFrame);
    if (entry.rvfcId !== null && typeof entry.video.cancelVideoFrameCallback === 'function') {
      entry.video.cancelVideoFrameCallback(entry.rvfcId);
      entry.rvfcId = null;
    }
    this.clearPublishedSources(entry);
    try {
      entry.video.pause?.();
    } catch {
      // Ignore pause errors during teardown.
    }
    entry.video.srcObject = null;
    entry.video.remove();
    this.entries.delete(entry.streamId);
    this.syncLeaseSubscription();
    this.removeHostContainerIfEmpty();
  }
}

export function createMediaDecoderPool(
  hub: DecodedFrameSourceHub = globalDecodedFrameSourceHub,
  doc?: Document | null,
): MediaDecoderPool {
  return new MediaDecoderPool(hub, doc);
}

export const globalMediaDecoderPool: MediaDecoderPool = createMediaDecoderPool(
  globalDecodedFrameSourceHub,
);
