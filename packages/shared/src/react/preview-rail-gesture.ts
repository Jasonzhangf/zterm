import { l0TableDecide } from '../operators/l0-primitives';

export const PREVIEW_RAIL_LONG_PRESS_MS = 380;
export const PREVIEW_RAIL_LONG_PRESS_MOVE_SLOP_PX = 8;
export const PREVIEW_RAIL_OVERSCROLL_DEADZONE_PX = 24;
export const PREVIEW_RAIL_OVERSCROLL_ARM_PX = 64;
export const PREVIEW_RAIL_OVERSCROLL_MAX_PULL_PX = 96;

export type PreviewRailOverscrollEdge = 'start' | 'end' | null;

interface OverscrollRuleRow {
  readonly startedAtEdge: boolean;
  readonly dominantPrimary?: boolean;
  readonly atStart?: boolean;
  readonly atEnd?: boolean;
  readonly pullingPositive?: boolean;
  readonly edge: PreviewRailOverscrollEdge;
}

// @table:decisions object=PreviewRailGesture module=zterm_shared
const OVERSCROLL_RULES: readonly OverscrollRuleRow[] = Object.freeze([
  { startedAtEdge: false, dominantPrimary: undefined, atStart: undefined, atEnd: undefined, pullingPositive: undefined, edge: null },
  { startedAtEdge: true, dominantPrimary: false, atStart: undefined, atEnd: undefined, pullingPositive: undefined, edge: null },
  { startedAtEdge: true, dominantPrimary: true, atStart: true, atEnd: undefined, pullingPositive: true, edge: 'start' },
  { startedAtEdge: true, dominantPrimary: true, atStart: undefined, atEnd: true, pullingPositive: false, edge: 'end' },
  { startedAtEdge: true, dominantPrimary: true, atStart: false, atEnd: undefined, pullingPositive: true, edge: null },
  { startedAtEdge: true, dominantPrimary: true, atStart: undefined, atEnd: false, pullingPositive: false, edge: null },
]);

export function resolvePreviewRailOverscroll(facts: {
  atStart: boolean;
  atEnd: boolean;
  startedAtEdge?: boolean;
  deltaPrimaryPx: number;
  deltaCrossPx: number;
}): {
  readonly edge: PreviewRailOverscrollEdge;
  readonly pullPx: number;
  readonly armed: boolean;
} {
  const { atStart, atEnd, startedAtEdge = true, deltaPrimaryPx, deltaCrossPx } = facts;
  const absPrimary = Math.abs(deltaPrimaryPx);
  const absCross = Math.abs(deltaCrossPx);
  const dominantPrimary = absPrimary > PREVIEW_RAIL_OVERSCROLL_DEADZONE_PX && absPrimary >= absCross * 1.6;
  const pullingPositive = deltaPrimaryPx > 0;
  const { edge } = l0TableDecide(
    OVERSCROLL_RULES,
    {
      startedAtEdge,
      dominantPrimary,
      atStart,
      atEnd,
      pullingPositive,
    },
    'ordered',
  );
  if (!edge) {
    return { edge: null, pullPx: 0, armed: false };
  }
  const effectiveDelta = Math.max(0, absPrimary - PREVIEW_RAIL_OVERSCROLL_DEADZONE_PX);
  const rawPull = Math.min(PREVIEW_RAIL_OVERSCROLL_MAX_PULL_PX, effectiveDelta * 0.42);
  return {
    edge,
    pullPx: rawPull,
    armed: rawPull >= PREVIEW_RAIL_OVERSCROLL_ARM_PX,
  };
}

export function resolvePreviewRailReorderTarget(params: {
  itemCount: number;
  stepPx: number;
  pointerTrackOffsetPx: number;
  fromIndex: number;
}): number {
  const { itemCount, stepPx, pointerTrackOffsetPx, fromIndex } = params;
  if (itemCount <= 1 || stepPx <= 0 || !Number.isFinite(pointerTrackOffsetPx)) {
    return Math.max(0, Math.min(Math.max(0, itemCount - 1), fromIndex));
  }
  return Math.max(0, Math.min(itemCount - 1, Math.floor(pointerTrackOffsetPx / stepPx)));
}

export function reorderArrayItemById<T extends { id: string }>(
  items: readonly T[],
  fromId: string,
  toId: string,
): T[] {
  if (fromId === toId) return [...items];
  const fromIndex = items.findIndex((item) => item.id === fromId);
  const toIndex = items.findIndex((item) => item.id === toId);
  if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) {
    return [...items];
  }
  const next = [...items];
  const [moved] = next.splice(fromIndex, 1);
  if (!moved) return [...items];
  next.splice(toIndex, 0, moved);
  return next;
}
