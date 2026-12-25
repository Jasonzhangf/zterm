// @policy-table
import { decideWorkspaceOrdered } from '../workspace/workspace-policy-wasm';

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

// @table:decisions id=zterm_shared.overscroll_rules object=PreviewRailGesture module=zterm_shared
const OVERSCROLL_RULES: readonly OverscrollRuleRow[] = Object.freeze([
  { startedAtEdge: false, edge: null },
  { startedAtEdge: true, dominantPrimary: false, edge: null },
  { startedAtEdge: true, dominantPrimary: true, atStart: true, pullingPositive: true, edge: 'start' },
  { startedAtEdge: true, dominantPrimary: true, atEnd: true, pullingPositive: false, edge: 'end' },
  { startedAtEdge: true, dominantPrimary: true, atStart: false, pullingPositive: true, edge: null },
  { startedAtEdge: true, dominantPrimary: true, atEnd: false, pullingPositive: false, edge: null },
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
  const { edge } = decideWorkspaceOrdered(OVERSCROLL_RULES, {
    startedAtEdge,
    dominantPrimary,
    atStart,
    atEnd,
    pullingPositive,
  });
  const effectiveDelta = Math.max(0, absPrimary - PREVIEW_RAIL_OVERSCROLL_DEADZONE_PX);
  const rawPull = Math.min(PREVIEW_RAIL_OVERSCROLL_MAX_PULL_PX, effectiveDelta * 0.42);
  return edge
    ? {
        edge,
        pullPx: rawPull,
        armed: rawPull >= PREVIEW_RAIL_OVERSCROLL_ARM_PX,
      }
    : { edge: null, pullPx: 0, armed: false };
}

export function resolvePreviewRailReorderTarget(params: {
  itemCount: number;
  stepPx: number;
  pointerTrackOffsetPx: number;
  fromIndex: number;
}): number {
  const { itemCount, stepPx, pointerTrackOffsetPx, fromIndex } = params;
  return itemCount <= 1 || stepPx <= 0 || !Number.isFinite(pointerTrackOffsetPx)
    ? Math.max(0, Math.min(Math.max(0, itemCount - 1), fromIndex))
    : Math.max(0, Math.min(itemCount - 1, Math.floor(pointerTrackOffsetPx / stepPx)));
}

export function reorderArrayItemById<T extends { id: string }>(
  items: readonly T[],
  fromId: string,
  toId: string,
): T[] {
  const fromIndex = items.findIndex((item) => item.id === fromId);
  const toIndex = items.findIndex((item) => item.id === toId);
  const canMove = fromId !== toId
    && fromIndex >= 0
    && toIndex >= 0
    && fromIndex !== toIndex;
  const next = [...items];
  const [moved] = canMove ? next.splice(fromIndex, 1) : [];
  moved ? next.splice(toIndex, 0, moved) : undefined;
  return canMove && moved ? next : [...items];
}
