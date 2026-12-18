import { describe, expect, it } from 'vitest';
import {
  PREVIEW_RAIL_OVERSCROLL_ARM_PX,
  reorderArrayItemById,
  resolvePreviewRailOverscroll,
  resolvePreviewRailReorderTarget,
} from './preview-rail-gesture';

describe('preview-rail-gesture', () => {
  it('detects start and end overscroll pulls and arms only past threshold', () => {
    const lightStart = resolvePreviewRailOverscroll({
      atStart: true,
      atEnd: false,
      deltaPrimaryPx: 40,
      deltaCrossPx: 4,
    });
    expect(lightStart).toEqual({ edge: 'start', pullPx: 24.8, armed: false });

    const armedStart = resolvePreviewRailOverscroll({
      atStart: true,
      atEnd: false,
      deltaPrimaryPx: 64,
      deltaCrossPx: 5,
    });
    expect(armedStart.edge).toBe('start');
    expect(armedStart.pullPx).toBeGreaterThanOrEqual(PREVIEW_RAIL_OVERSCROLL_ARM_PX);
    expect(armedStart.armed).toBe(true);

    const armedEnd = resolvePreviewRailOverscroll({
      atStart: false,
      atEnd: true,
      deltaPrimaryPx: -64,
      deltaCrossPx: 8,
    });
    expect(armedEnd.edge).toBe('end');
    expect(armedEnd.armed).toBe(true);

    expect(
      resolvePreviewRailOverscroll({
        atStart: false,
        atEnd: false,
        deltaPrimaryPx: 140,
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
