import { describe, expect, it } from 'vitest';
import {
  PREVIEW_RAIL_OVERSCROLL_ARM_PX,
  reorderArrayItemById,
  resolvePreviewRailOverscroll,
  resolvePreviewRailReorderTarget,
} from './preview-rail-gesture';

describe('preview-rail-gesture', () => {
  it('ignores deadzone noise and requires a deliberate pull past threshold starting at the edge', () => {
    const jitter = resolvePreviewRailOverscroll({
      atStart: true,
      atEnd: false,
      startedAtEdge: true,
      deltaPrimaryPx: 20,
      deltaCrossPx: 2,
    });
    expect(jitter).toEqual({ edge: null, pullPx: 0, armed: false });

    const lightStart = resolvePreviewRailOverscroll({
      atStart: true,
      atEnd: false,
      startedAtEdge: true,
      deltaPrimaryPx: 80,
      deltaCrossPx: 4,
    });
    expect(lightStart.edge).toBe('start');
    expect(lightStart.pullPx).toBeCloseTo((80 - 24) * 0.42);
    expect(lightStart.armed).toBe(false);

    const armedStart = resolvePreviewRailOverscroll({
      atStart: true,
      atEnd: false,
      startedAtEdge: true,
      deltaPrimaryPx: 190,
      deltaCrossPx: 5,
    });
    expect(armedStart.edge).toBe('start');
    expect(armedStart.pullPx).toBeGreaterThanOrEqual(PREVIEW_RAIL_OVERSCROLL_ARM_PX);
    expect(armedStart.armed).toBe(true);

    const armedEnd = resolvePreviewRailOverscroll({
      atStart: false,
      atEnd: true,
      startedAtEdge: true,
      deltaPrimaryPx: -190,
      deltaCrossPx: 8,
    });
    expect(armedEnd.edge).toBe('end');
    expect(armedEnd.armed).toBe(true);

    expect(
      resolvePreviewRailOverscroll({
        atStart: true,
        atEnd: false,
        startedAtEdge: false,
        deltaPrimaryPx: 240,
        deltaCrossPx: 0,
      }),
    ).toEqual({ edge: null, pullPx: 0, armed: false });

    expect(
      resolvePreviewRailOverscroll({
        atStart: false,
        atEnd: false,
        deltaPrimaryPx: 240,
        deltaCrossPx: 0,
      }),
    ).toEqual({ edge: null, pullPx: 0, armed: false });
  });

  it('computes clamped reorder slot index and reorders array items by id', () => {
    expect(
      resolvePreviewRailReorderTarget({
        itemCount: 3,
        stepPx: 130,
        pointerTrackOffsetPx: 200,
        fromIndex: 0,
      }),
    ).toBe(1);
    expect(
      resolvePreviewRailReorderTarget({
        itemCount: 3,
        stepPx: 130,
        pointerTrackOffsetPx: 999,
        fromIndex: 0,
      }),
    ).toBe(2);

    const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
    expect(reorderArrayItemById(items, 'b', 'd').map((i) => i.id)).toEqual(['a', 'c', 'd', 'b']);
    expect(reorderArrayItemById(items, 'd', 'a').map((i) => i.id)).toEqual(['d', 'a', 'b', 'c']);
  });
});
