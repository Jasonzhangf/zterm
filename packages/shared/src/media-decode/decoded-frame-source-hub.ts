import { resolveDecodedCropRect } from './decoded-frame-crop';
import type {
  DecodedConsumerKind,
  DecodedFrameConsumerLease,
  DecodedFramePublisher,
  DecodedFrameView,
  DecodedLeaseSummary,
  DecodedSourceSessionMeta,
} from './decoded-frame-source-types';

interface PublishedSourceEntry {
  readonly publisher: DecodedFramePublisher;
  readonly generation: number;
  frameSeq: number;
}

interface AliasEntry {
  readonly canonicalSourceKey: string;
  readonly generation: number;
}

interface ActiveLeaseRecord {
  readonly leaseId: number;
  readonly consumerKind: DecodedConsumerKind;
  readonly sourceKey: string;
}

type FrameListener = (view: DecodedFrameView | null) => void;
type LeaseListener = (sourceKey: string, summary: DecodedLeaseSummary) => void;

function readDrawableSize(
  drawable: HTMLVideoElement | HTMLCanvasElement | null,
): { width: number; height: number } | null {
  if (!drawable) {
    return null;
  }
  if (typeof HTMLVideoElement !== 'undefined' && drawable instanceof HTMLVideoElement) {
    if (drawable.readyState < 2 || drawable.videoWidth <= 0 || drawable.videoHeight <= 0) {
      return null;
    }
    return { width: drawable.videoWidth, height: drawable.videoHeight };
  }
  const maybeVideo = drawable as Partial<HTMLVideoElement>;
  if (typeof maybeVideo.videoWidth === 'number' && typeof maybeVideo.readyState === 'number') {
    if (maybeVideo.readyState < 2 || maybeVideo.videoWidth <= 0 || (maybeVideo.videoHeight ?? 0) <= 0) {
      return null;
    }
    return { width: maybeVideo.videoWidth, height: Number(maybeVideo.videoHeight) };
  }
  const canvas = drawable as HTMLCanvasElement;
  if (canvas.width > 0 && canvas.height > 0) {
    return { width: canvas.width, height: canvas.height };
  }
  return null;
}

export class DecodedFrameSourceHub {
  private readonly sources = new Map<string, PublishedSourceEntry>();
  private readonly aliases = new Map<string, AliasEntry>();
  private readonly leasesBySource = new Map<string, Map<number, ActiveLeaseRecord>>();
  private readonly frameListeners = new Map<string, Set<FrameListener>>();
  private readonly leaseListeners = new Set<LeaseListener>();
  private nextGeneration = 1;
  private nextLeaseId = 1;

  resolveCanonicalKey(keyOrAlias: string): string {
    let current = keyOrAlias;
    const seen = new Set<string>();
    while (!seen.has(current)) {
      seen.add(current);
      const alias = this.aliases.get(current);
      if (!alias) {
        return current;
      }
      current = alias.canonicalSourceKey;
    }
    return keyOrAlias;
  }

  publishSource(sourceKey: string, publisher: DecodedFramePublisher): () => void {
    const normalizedKey = sourceKey.trim();
    if (!normalizedKey) {
      return () => undefined;
    }
    const generation = this.nextGeneration++;
    const previous = this.sources.get(normalizedKey);
    const entry: PublishedSourceEntry = {
      publisher,
      generation,
      frameSeq: previous ? previous.frameSeq : 0,
    };
    this.sources.set(normalizedKey, entry);
    this.emitToKeyAndAliases(normalizedKey);

    let disposed = false;
    return () => {
      if (disposed) {
        return;
      }
      disposed = true;
      const current = this.sources.get(normalizedKey);
      if (current && current.generation === generation) {
        this.sources.delete(normalizedKey);
        this.emitToKeyAndAliases(normalizedKey);
      }
    };
  }

  publishAlias(aliasKey: string, canonicalSourceKey: string): () => void {
    const normalizedAlias = aliasKey.trim();
    const normalizedTarget = canonicalSourceKey.trim();
    if (!normalizedAlias || !normalizedTarget || normalizedAlias === normalizedTarget) {
      return () => undefined;
    }
    const generation = this.nextGeneration++;
    this.aliases.set(normalizedAlias, {
      canonicalSourceKey: normalizedTarget,
      generation,
    });
    this.emitToListenerSet(normalizedAlias, this.readFrameView(normalizedAlias));

    let disposed = false;
    return () => {
      if (disposed) {
        return;
      }
      disposed = true;
      const current = this.aliases.get(normalizedAlias);
      if (current && current.generation === generation) {
        this.aliases.delete(normalizedAlias);
        this.emitToListenerSet(normalizedAlias, null);
      }
    };
  }

  acquireLease(keyOrAlias: string, consumerKind: DecodedConsumerKind): DecodedFrameConsumerLease {
    const sourceKey = this.resolveCanonicalKey(keyOrAlias.trim());
    const leaseId = this.nextLeaseId++;
    let bucket = this.leasesBySource.get(sourceKey);
    if (!bucket) {
      bucket = new Map();
      this.leasesBySource.set(sourceKey, bucket);
    }
    bucket.set(leaseId, { leaseId, consumerKind, sourceKey });
    this.notifyLeaseListeners(sourceKey);

    let released = false;
    return {
      leaseId,
      consumerKind,
      sourceKey,
      release: () => {
        if (released) {
          return;
        }
        released = true;
        const activeBucket = this.leasesBySource.get(sourceKey);
        if (activeBucket) {
          activeBucket.delete(leaseId);
          if (activeBucket.size === 0) {
            this.leasesBySource.delete(sourceKey);
          }
        }
        this.notifyLeaseListeners(sourceKey);
      },
    };
  }

  getLeaseSummary(keyOrAlias: string): DecodedLeaseSummary {
    const sourceKey = this.resolveCanonicalKey(keyOrAlias.trim());
    const bucket = this.leasesBySource.get(sourceKey);
    if (!bucket || bucket.size === 0) {
      return { panel: 0, preview: 0, floating: 0, total: 0 };
    }
    let panel = 0;
    let preview = 0;
    let floating = 0;
    for (const record of bucket.values()) {
      if (record.consumerKind === 'panel') {
        panel += 1;
      } else if (record.consumerKind === 'preview') {
        preview += 1;
      } else {
        floating += 1;
      }
    }
    return { panel, preview, floating, total: panel + preview + floating };
  }

  hasActiveLease(keyOrAlias: string): boolean {
    return this.getLeaseSummary(keyOrAlias).total > 0;
  }

  subscribeLeaseChanges(listener: LeaseListener): () => void {
    this.leaseListeners.add(listener);
    return () => {
      this.leaseListeners.delete(listener);
    };
  }

  notifyFrame(sourceKey: string): void {
    const canonical = this.resolveCanonicalKey(sourceKey.trim());
    const entry = this.sources.get(canonical);
    if (entry) {
      entry.frameSeq += 1;
    }
    this.emitToKeyAndAliases(canonical);
  }

  subscribeFrame(keyOrAlias: string, listener: FrameListener): () => void {
    const normalized = keyOrAlias.trim();
    if (!normalized) {
      return () => undefined;
    }
    let set = this.frameListeners.get(normalized);
    if (!set) {
      set = new Set();
      this.frameListeners.set(normalized, set);
    }
    set.add(listener);
    listener(this.readFrameView(normalized));
    return () => {
      const current = this.frameListeners.get(normalized);
      if (!current) {
        return;
      }
      current.delete(listener);
      if (current.size === 0) {
        this.frameListeners.delete(normalized);
      }
    };
  }

  hasSource(keyOrAlias: string): boolean {
    const canonical = this.resolveCanonicalKey(keyOrAlias.trim());
    return this.sources.has(canonical);
  }

  readFrameView(keyOrAlias: string): DecodedFrameView | null {
    const canonical = this.resolveCanonicalKey(keyOrAlias.trim());
    const entry = this.sources.get(canonical);
    if (!entry) {
      return null;
    }
    const drawable = entry.publisher.getDrawable();
    const size = readDrawableSize(drawable);
    if (!drawable || !size) {
      return null;
    }
    const customCrop = entry.publisher.getCropRect?.(size.width, size.height) ?? null;
    const crop = customCrop
      ? resolveDecodedCropRect(
          size.width,
          size.height,
          { offsetX: customCrop.sx, offsetY: customCrop.sy, width: customCrop.sw, height: customCrop.sh },
          size.width,
          size.height,
        )
      : { sx: 0, sy: 0, sw: size.width, sh: size.height };
    if (crop.sw <= 0 || crop.sh <= 0) {
      return null;
    }
    const rawIntrinsic = entry.publisher.getIntrinsicAspect?.() ?? null;
    const aspect = typeof rawIntrinsic === 'number' && Number.isFinite(rawIntrinsic) && rawIntrinsic > 0
      ? rawIntrinsic
      : crop.sw / Math.max(1, crop.sh);
    return {
      sourceKey: canonical,
      streamId: entry.publisher.streamId,
      targetId: entry.publisher.targetId,
      drawable,
      crop,
      intrinsicWidth: Math.max(1, Math.round(crop.sw)),
      intrinsicHeight: Math.max(1, Math.round(crop.sh)),
      aspect,
      frameSeq: entry.frameSeq,
      generation: entry.generation,
    };
  }

  readSessionMeta(keyOrAlias: string): DecodedSourceSessionMeta | null {
    const canonical = this.resolveCanonicalKey(keyOrAlias.trim());
    const entry = this.sources.get(canonical);
    if (!entry) {
      return null;
    }
    return entry.publisher.getSessionMeta?.() ?? null;
  }

  reset(): void {
    this.sources.clear();
    this.aliases.clear();
    this.leasesBySource.clear();
    this.frameListeners.clear();
    this.leaseListeners.clear();
  }

  private emitToKeyAndAliases(canonicalSourceKey: string): void {
    const view = this.readFrameView(canonicalSourceKey);
    this.emitToListenerSet(canonicalSourceKey, view);
    for (const aliasKey of this.aliases.keys()) {
      if (this.resolveCanonicalKey(aliasKey) === canonicalSourceKey) {
        this.emitToListenerSet(aliasKey, view);
      }
    }
  }

  private emitToListenerSet(key: string, view: DecodedFrameView | null): void {
    const listeners = this.frameListeners.get(key);
    if (!listeners || listeners.size === 0) {
      return;
    }
    for (const listener of listeners) {
      listener(view);
    }
  }

  private notifyLeaseListeners(sourceKey: string): void {
    if (this.leaseListeners.size === 0) {
      return;
    }
    const summary = this.getLeaseSummary(sourceKey);
    for (const listener of this.leaseListeners) {
      listener(sourceKey, summary);
    }
  }
}

export function createDecodedFrameSourceHub(): DecodedFrameSourceHub {
  return new DecodedFrameSourceHub();
}

export const globalDecodedFrameSourceHub: DecodedFrameSourceHub = createDecodedFrameSourceHub();
