import { OVERSCROLL_RULES } from './preview-rail-gesture.tables.generated';
// @policy-table
import { makeV3Chip } from '../chips/v3-chip-wasm.js';

export const PREVIEW_RAIL_LONG_PRESS_MS = 380;
export const PREVIEW_RAIL_LONG_PRESS_MOVE_SLOP_PX = 8;
export const PREVIEW_RAIL_OVERSCROLL_DEADZONE_PX = 24;
export const PREVIEW_RAIL_OVERSCROLL_ARM_PX = 64;
export const PREVIEW_RAIL_OVERSCROLL_MAX_PULL_PX = 96;

export type PreviewRailOverscrollEdge = 'start' | 'end' | null;

export interface OverscrollRuleRow {
  readonly startedAtEdge: boolean;
  readonly dominantPrimary?: boolean;
  readonly atStart?: boolean;
  readonly atEnd?: boolean;
  readonly pullingPositive?: boolean;
  readonly edge: PreviewRailOverscrollEdge;
}

const evalPreviewRailChip = makeV3Chip<
  Record<string, unknown>,
  Record<string, unknown>
>('preview_rail_eval');

const OVERSCROLL_WIRE_TO_EDGE: Readonly<Record<string, PreviewRailOverscrollEdge>> = {
  start: 'start',
  end: 'end',
  none: null,
};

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
  const out = evalPreviewRailChip({
    op: 'overscroll',
    atStart: Boolean(facts.atStart),
    atEnd: Boolean(facts.atEnd),
    startedAtEdge: facts.startedAtEdge ?? true,
    deltaPrimaryPx: facts.deltaPrimaryPx,
    deltaCrossPx: facts.deltaCrossPx,
  }) as { edge: string; pullPx: number; armed: boolean };
  return {
    edge: OVERSCROLL_WIRE_TO_EDGE[out.edge] ?? null,
    pullPx: out.pullPx,
    armed: out.armed,
  };
}

export function resolvePreviewRailReorderTarget(params: {
  itemCount: number;
  stepPx: number;
  pointerTrackOffsetPx: number;
  fromIndex: number;
}): number {
  const out = evalPreviewRailChip({
    op: 'reorder-target',
    itemCount: params.itemCount,
    stepPx: params.stepPx,
    pointerTrackOffsetPx: params.pointerTrackOffsetPx,
    fromIndex: params.fromIndex,
  }) as { targetIndex: number };
  return out.targetIndex;
}

function getItemId<T extends { id: string }>(item: T): string {
  return item.id;
}

export function reorderArrayItemById<T extends { id: string }>(
  items: readonly T[],
  fromId: string,
  toId: string,
): T[] {
  const byId = new Map<string, T>();
  function indexItem(item: T): void {
    byId.set(item.id, item);
  }
  items.forEach(indexItem);
  const out = evalPreviewRailChip({
    op: 'reorder-ids',
    items: Array.from(items, getItemId),
    fromId,
    toId,
  }) as { items: string[] };
  function lookupItem(id: string): T {
    return byId.get(id)!;
  }
  return Array.from(out.items, lookupItem);
}

export { OVERSCROLL_RULES };
