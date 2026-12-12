import { createStorageSchemaTable } from '../fsm/storage-schema-table';

export type RemoteWindowStageFontTierId = 'xlarge' | 'large' | 'standard';

export interface RemoteWindowStageTierDimensions {
  width: number;
  height: number;
}

export type RemoteWindowStageFontTierConfig = Record<
  RemoteWindowStageFontTierId,
  RemoteWindowStageTierDimensions
>;

export interface RemoteWindowStageFontTierMeta {
  id: RemoteWindowStageFontTierId;
  label: string;
  ratioLabel: string;
  scale: number;
  defaultWidth: number;
  defaultHeight: number;
}

/** Canonical APP window aspect ratio: 10:12 (width / height). */
export const REMOTE_WINDOW_STAGE_ASPECT_WIDTH = 10;
export const REMOTE_WINDOW_STAGE_ASPECT_HEIGHT = 12;
export const REMOTE_WINDOW_STAGE_ASPECT_RATIO =
  REMOTE_WINDOW_STAGE_ASPECT_WIDTH / REMOTE_WINDOW_STAGE_ASPECT_HEIGHT;

/** Base 1:1 logical dimensions (exact 10:12 ratio). */
export const REMOTE_WINDOW_STAGE_BASE_WIDTH = 400;
export const REMOTE_WINDOW_STAGE_BASE_HEIGHT = 480;

export const REMOTE_WINDOW_STAGE_FONT_TIERS: readonly RemoteWindowStageFontTierMeta[] = [
  {
    id: 'xlarge',
    label: '特大',
    ratioLabel: '1:1',
    scale: 1.0,
    defaultWidth: REMOTE_WINDOW_STAGE_BASE_WIDTH,
    defaultHeight: REMOTE_WINDOW_STAGE_BASE_HEIGHT,
  },
  {
    id: 'large',
    label: '大',
    ratioLabel: '1.5:1',
    scale: 1.5,
    defaultWidth: Math.round(REMOTE_WINDOW_STAGE_BASE_WIDTH * 1.5),
    defaultHeight: Math.round(REMOTE_WINDOW_STAGE_BASE_HEIGHT * 1.5),
  },
  {
    id: 'standard',
    label: '标准',
    ratioLabel: '2:1',
    scale: 2.0,
    defaultWidth: 900,
    defaultHeight: 1000,
  },
] as const;

export const DEFAULT_REMOTE_WINDOW_STAGE_FONT_TIER: RemoteWindowStageFontTierId = 'standard';

export function createDefaultStageFontTierConfig(): RemoteWindowStageFontTierConfig {
  const out = {} as RemoteWindowStageFontTierConfig;
  for (const tier of REMOTE_WINDOW_STAGE_FONT_TIERS) {
    out[tier.id] = { width: tier.defaultWidth, height: tier.defaultHeight };
  }
  return out;
}

function clampDim(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function normalizeStageFontTierConfig(
  raw?: Partial<Record<RemoteWindowStageFontTierId, Partial<RemoteWindowStageTierDimensions>>> | null,
): RemoteWindowStageFontTierConfig {
  const defaults = createDefaultStageFontTierConfig();
  if (!raw || typeof raw !== 'object') return defaults;
  const out = {} as RemoteWindowStageFontTierConfig;
  for (const tier of REMOTE_WINDOW_STAGE_FONT_TIERS) {
    const candidate = raw[tier.id];
    const base = defaults[tier.id];
    out[tier.id] = {
      width: clampDim(candidate?.width, base.width, 240, 2400),
      height: clampDim(candidate?.height, base.height, 288, 2880),
    };
  }
  return out;
}

export function resolveStageFontTierDimensions(
  tier: RemoteWindowStageFontTierId,
  config?: RemoteWindowStageFontTierConfig | null,
): RemoteWindowStageTierDimensions {
  const normalized = normalizeStageFontTierConfig(config);
  return normalized[tier] ?? normalized.standard;
}

const STAGE_FONT_TIER_CONFIG_STORAGE_KEY = 'zterm:stage-font-tier-config:v1';
const STAGE_FONT_TIER_SELECTED_STORAGE_KEY = 'zterm:stage-font-tier-selected:v1';

export const STAGE_FONT_TIER_STORAGE_TABLE = createStorageSchemaTable({
  config: {
    kind: 'custom',
    key: STAGE_FONT_TIER_CONFIG_STORAGE_KEY,
    fallback: createDefaultStageFontTierConfig(),
    parse: (raw): RemoteWindowStageFontTierConfig =>
      raw ? normalizeStageFontTierConfig(JSON.parse(raw)) : createDefaultStageFontTierConfig(),
    serialize: (value: RemoteWindowStageFontTierConfig) =>
      JSON.stringify(normalizeStageFontTierConfig(value)),
  },
  selectedTier: {
    kind: 'enum',
    key: STAGE_FONT_TIER_SELECTED_STORAGE_KEY,
    fallback: DEFAULT_REMOTE_WINDOW_STAGE_FONT_TIER,
    allowed: ['xlarge', 'large', 'standard'] as const,
  },
});

export function readStageFontTierConfig(): RemoteWindowStageFontTierConfig {
  return normalizeStageFontTierConfig(STAGE_FONT_TIER_STORAGE_TABLE.config.read());
}

export function writeStageFontTierConfig(
  config: RemoteWindowStageFontTierConfig,
): RemoteWindowStageFontTierConfig {
  const normalized = normalizeStageFontTierConfig(config);
  STAGE_FONT_TIER_STORAGE_TABLE.config.write(normalized);
  return normalized;
}

export function readSelectedStageFontTier(): RemoteWindowStageFontTierId {
  return STAGE_FONT_TIER_STORAGE_TABLE.selectedTier.read();
}

export function writeSelectedStageFontTier(tier: RemoteWindowStageFontTierId): void {
  STAGE_FONT_TIER_STORAGE_TABLE.selectedTier.write(tier);
}

// ─── Static Stage Page & Same-App Multi-Window Layout Operators ──────────────

export interface StageRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface SameAppWindowCandidate {
  readonly pid: number;
  readonly windowId: number;
  readonly targetId: string;
  readonly width: number;
  readonly height: number;
  readonly currentX?: number;
  readonly currentY?: number;
  readonly displayId?: string | null;
  readonly isOnScreen?: boolean;
}

export type SameAppMultiWindowPlacementMode =
  | 'single'
  | 'adjacent-horizontal'
  | 'adjacent-vertical'
  | 'adjacent-grid'
  | 'stacked-single-rect';

export interface PlannedSameAppWindowSlot {
  readonly pid: number;
  readonly windowId: number;
  readonly targetId: string;
  readonly rect: StageRect;
  readonly nx: number;
  readonly ny: number;
  readonly nw: number;
  readonly nh: number;
}

export interface SameAppMultiWindowLayoutPlan {
  readonly mode: SameAppMultiWindowPlacementMode;
  readonly mutated: boolean;
  readonly unionRect: StageRect;
  readonly slots: readonly PlannedSameAppWindowSlot[];
}

export function isWindowOnActiveTransmissionPage(
  candidate: {
    readonly width: number;
    readonly height: number;
    readonly x?: number;
    readonly y?: number;
    readonly displayId?: string | null;
    readonly isOnScreen?: boolean;
  },
  activeDisplayBounds?: StageRect | null,
  activeDisplayId?: string | null,
): boolean {
  if (candidate.isOnScreen === false) return false;
  if (!(candidate.width >= 200 && candidate.height >= 160)) return false;
  const wantDisp = activeDisplayId?.trim();
  const candDisp = candidate.displayId?.trim();
  if (wantDisp && candDisp && wantDisp !== candDisp) {
    return false;
  }
  if (
    activeDisplayBounds
    && activeDisplayBounds.width > 0
    && activeDisplayBounds.height > 0
    && typeof candidate.x === 'number'
    && typeof candidate.y === 'number'
    && Number.isFinite(candidate.x)
    && Number.isFinite(candidate.y)
  ) {
    const cx = candidate.x + candidate.width * 0.5;
    const cy = candidate.y + candidate.height * 0.5;
    const inCenter =
      cx >= activeDisplayBounds.x
      && cx <= activeDisplayBounds.x + activeDisplayBounds.width
      && cy >= activeDisplayBounds.y
      && cy <= activeDisplayBounds.y + activeDisplayBounds.height;
    if (!inCenter) return false;
  }
  return true;
}

function rectsOverlap(a: StageRect, b: StageRect, tolerancePx = 1): boolean {
  return (
    a.x + tolerancePx < b.x + b.width
    && a.x + a.width - tolerancePx > b.x
    && a.y + tolerancePx < b.y + b.height
    && a.y + a.height - tolerancePx > b.y
  );
}

function rectInsideBounds(inner: StageRect, outer: StageRect, tolerancePx = 2): boolean {
  return (
    inner.x >= outer.x - tolerancePx
    && inner.y >= outer.y - tolerancePx
    && inner.x + inner.width <= outer.x + outer.width + tolerancePx
    && inner.y + inner.height <= outer.y + outer.height + tolerancePx
  );
}

interface PlacementContext {
  readonly usable: StageRect;
  readonly anchorX: number;
  readonly anchorY: number;
  readonly gapPx: number;
  readonly windows: readonly SameAppWindowCandidate[];
}

const SAME_APP_PLACEMENT_STRATEGY_TABLE: ReadonlyArray<{
  readonly mode: Exclude<SameAppMultiWindowPlacementMode, 'single'>;
  readonly tryPlace: (ctx: PlacementContext) => StageRect[] | null;
}> = [
  {
    mode: 'adjacent-horizontal',
    tryPlace: ({ usable, anchorX, anchorY, gapPx, windows }) => {
      const totalW = windows.reduce((acc, w) => acc + w.width, 0) + gapPx * (windows.length - 1);
      const maxH = Math.max(...windows.map((w) => w.height));
      if (totalW > usable.width || maxH > usable.height) return null;
      let cursorX = Math.max(usable.x, Math.min(anchorX, usable.x + usable.width - totalW));
      const baseY = Math.max(usable.y, Math.min(anchorY, usable.y + usable.height - maxH));
      return windows.map((w) => {
        const rect: StageRect = { x: cursorX, y: baseY, width: w.width, height: w.height };
        cursorX += w.width + gapPx;
        return rect;
      });
    },
  },
  {
    mode: 'adjacent-vertical',
    tryPlace: ({ usable, anchorX, anchorY, gapPx, windows }) => {
      const maxW = Math.max(...windows.map((w) => w.width));
      const totalH = windows.reduce((acc, w) => acc + w.height, 0) + gapPx * (windows.length - 1);
      if (maxW > usable.width || totalH > usable.height) return null;
      const baseX = Math.max(usable.x, Math.min(anchorX, usable.x + usable.width - maxW));
      let cursorY = Math.max(usable.y, Math.min(anchorY, usable.y + usable.height - totalH));
      return windows.map((w) => {
        const rect: StageRect = { x: baseX, y: cursorY, width: w.width, height: w.height };
        cursorY += w.height + gapPx;
        return rect;
      });
    },
  },
  {
    mode: 'adjacent-grid',
    tryPlace: ({ usable, gapPx, windows }) => {
      if (windows.length < 3) return null;
      const placed: StageRect[] = [];
      let curX = usable.x;
      let curY = usable.y;
      let rowMaxH = 0;
      for (const w of windows) {
        if (w.width > usable.width || w.height > usable.height) return null;
        if (curX > usable.x && curX + w.width > usable.x + usable.width) {
          curX = usable.x;
          curY += rowMaxH + gapPx;
          rowMaxH = 0;
        }
        if (curY + w.height > usable.y + usable.height) return null;
        placed.push({ x: curX, y: curY, width: w.width, height: w.height });
        curX += w.width + gapPx;
        rowMaxH = Math.max(rowMaxH, w.height);
      }
      return placed;
    },
  },
  {
    mode: 'stacked-single-rect',
    tryPlace: ({ usable, anchorX, anchorY, windows }) => {
      const unionW = Math.min(usable.width, Math.max(...windows.map((w) => w.width)));
      const unionH = Math.min(usable.height, Math.max(...windows.map((w) => w.height)));
      const stackX = Math.max(usable.x, Math.min(anchorX, usable.x + usable.width - unionW));
      const stackY = Math.max(usable.y, Math.min(anchorY, usable.y + usable.height - unionH));
      return windows.map((w) => ({
        x: stackX,
        y: stackY,
        width: Math.min(w.width, unionW),
        height: Math.min(w.height, unionH),
      }));
    },
  },
];

function buildNormalizedPlan(
  mode: SameAppMultiWindowPlacementMode,
  mutated: boolean,
  usable: StageRect,
  windows: readonly SameAppWindowCandidate[],
  rects: readonly StageRect[],
): SameAppMultiWindowLayoutPlan {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const r of rects) {
    minX = Math.min(minX, Math.max(usable.x, r.x));
    minY = Math.min(minY, Math.max(usable.y, r.y));
    maxX = Math.max(maxX, Math.min(usable.x + usable.width, r.x + r.width));
    maxY = Math.max(maxY, Math.min(usable.y + usable.height, r.y + r.height));
  }
  const unionW = Math.max(1, maxX - minX);
  const unionH = Math.max(1, maxY - minY);
  const unionRect: StageRect = { x: minX, y: minY, width: unionW, height: unionH };
  const slots: PlannedSameAppWindowSlot[] = windows.map((w, idx) => {
    const r = rects[idx]!;
    const clampedX = Math.max(minX, Math.min(maxX, r.x));
    const clampedY = Math.max(minY, Math.min(maxY, r.y));
    const clampedRight = Math.max(clampedX + 1, Math.min(maxX, r.x + r.width));
    const clampedBottom = Math.max(clampedY + 1, Math.min(maxY, r.y + r.height));
    const nx = Math.max(0, Math.min(1, (clampedX - minX) / unionW));
    const ny = Math.max(0, Math.min(1, (clampedY - minY) / unionH));
    const nw = Math.max(0.01, Math.min(1 - nx, (clampedRight - clampedX) / unionW));
    const nh = Math.max(0.01, Math.min(1 - ny, (clampedBottom - clampedY) / unionH));
    return {
      pid: w.pid,
      windowId: w.windowId,
      targetId: w.targetId,
      rect: r,
      nx,
      ny,
      nw,
      nh,
    };
  });
  return { mode, mutated, unionRect, slots };
}

/**
 * Pure static-layout planner for 1..=N windows of the same application on the active transmission page:
 * 1. If existing recorded/live positions already satisfy the non-overlapping adjacent (or stacked single-rect)
 *    invariant within `usableBounds`, preserves them without mutating (`mutated: false`).
 * 2. Otherwise places sibling windows adjacently without overlap (`adjacent-horizontal` -> `adjacent-vertical` -> `adjacent-grid`).
 * 3. If window minimum sizes cannot fit without overlapping (`不能放为彼此不折叠`), stacks them into their
 *    maximum single bounding rectangle (`stacked-single-rect`) for unified single-rect transmission & 0ms switching.
 */
export function planSameAppMultiWindowLayout(input: {
  readonly usableBounds: StageRect;
  readonly anchor?: { readonly x: number; readonly y: number };
  readonly gapPx?: number;
  readonly windows: readonly SameAppWindowCandidate[];
  readonly preserveRecordedStaticIfValid?: boolean;
}): SameAppMultiWindowLayoutPlan | null {
  const { usableBounds, windows, gapPx = 8, preserveRecordedStaticIfValid = true } = input;
  if (windows.length === 0 || usableBounds.width <= 0 || usableBounds.height <= 0) {
    return null;
  }
  const anchorX = input.anchor?.x ?? usableBounds.x;
  const anchorY = input.anchor?.y ?? usableBounds.y;

  if (windows.length === 1) {
    const w = windows[0]!;
    const hasValidCurrent =
      preserveRecordedStaticIfValid
      && typeof w.currentX === 'number'
      && typeof w.currentY === 'number'
      && rectInsideBounds({ x: w.currentX, y: w.currentY, width: w.width, height: w.height }, usableBounds);
    const rect: StageRect = hasValidCurrent
      ? { x: w.currentX!, y: w.currentY!, width: w.width, height: w.height }
      : {
          x: Math.max(usableBounds.x, Math.min(anchorX, usableBounds.x + Math.max(0, usableBounds.width - w.width))),
          y: Math.max(usableBounds.y, Math.min(anchorY, usableBounds.y + Math.max(0, usableBounds.height - w.height))),
          width: Math.min(w.width, usableBounds.width),
          height: Math.min(w.height, usableBounds.height),
        };
    return buildNormalizedPlan('single', !hasValidCurrent, usableBounds, windows, [rect]);
  }

  const ctx: PlacementContext = { usable: usableBounds, anchorX, anchorY, gapPx, windows };
  let chosenMode: Exclude<SameAppMultiWindowPlacementMode, 'single'> = 'stacked-single-rect';
  let chosenRects: StageRect[] = [];
  for (const row of SAME_APP_PLACEMENT_STRATEGY_TABLE) {
    const candidate = row.tryPlace(ctx);
    if (candidate) {
      chosenMode = row.mode;
      chosenRects = candidate;
      break;
    }
  }

  if (
    preserveRecordedStaticIfValid
    && windows.every((w) => typeof w.currentX === 'number' && typeof w.currentY === 'number')
  ) {
    const liveRects: StageRect[] = windows.map((w) => ({
      x: w.currentX!,
      y: w.currentY!,
      width: w.width,
      height: w.height,
    }));
    const allInside = liveRects.every((r) => rectInsideBounds(r, usableBounds));
    if (allInside) {
      let anyOverlap = false;
      for (let i = 0; i < liveRects.length && !anyOverlap; i += 1) {
        for (let j = i + 1; j < liveRects.length; j += 1) {
          if (rectsOverlap(liveRects[i]!, liveRects[j]!)) {
            anyOverlap = true;
            break;
          }
        }
      }
      if (!anyOverlap && chosenMode !== 'stacked-single-rect') {
        const liveMinX = Math.min(...liveRects.map((r) => r.x));
        const liveMaxX = Math.max(...liveRects.map((r) => r.x + r.width));
        const liveMinY = Math.min(...liveRects.map((r) => r.y));
        const liveMaxY = Math.max(...liveRects.map((r) => r.y + r.height));
        const sumW = liveRects.reduce((s, r) => s + r.width, 0) + gapPx * liveRects.length * 2;
        const sumH = liveRects.reduce((s, r) => s + r.height, 0) + gapPx * liveRects.length * 2;
        const compactAdjacent = liveMaxX - liveMinX <= sumW && liveMaxY - liveMinY <= sumH;
        if (compactAdjacent) {
          return buildNormalizedPlan(chosenMode, false, usableBounds, windows, liveRects);
        }
      } else if (chosenMode === 'stacked-single-rect') {
        const maxW = Math.max(...liveRects.map((r) => r.width));
        const maxH = Math.max(...liveRects.map((r) => r.height));
        const spanW = Math.max(...liveRects.map((r) => r.x + r.width)) - Math.min(...liveRects.map((r) => r.x));
        const spanH = Math.max(...liveRects.map((r) => r.y + r.height)) - Math.min(...liveRects.map((r) => r.y));
        if (spanW <= maxW + 4 && spanH <= maxH + 4) {
          return buildNormalizedPlan('stacked-single-rect', false, usableBounds, windows, liveRects);
        }
      }
    }
  }

  return buildNormalizedPlan(chosenMode, true, usableBounds, windows, chosenRects);
}

