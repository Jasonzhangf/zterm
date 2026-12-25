import { describe, expect, it } from 'vitest';
import { clampBoundsOntoVisibleDisplay } from './window-manager.js';

describe('clampBoundsOntoVisibleDisplay', () => {
  it('moves off-screen saved bounds from an unplugged external monitor onto the visible workArea', () => {
    const offscreen = { x: -3840, y: -332, width: 3840, height: 2130 };
    const workArea = { x: 0, y: 25, width: 1470, height: 931 };
    const clamped = clampBoundsOntoVisibleDisplay(offscreen, workArea);
    expect(clamped.x).toBeGreaterThanOrEqual(workArea.x);
    expect(clamped.y).toBeGreaterThanOrEqual(workArea.y);
    expect(clamped.width).toBeLessThanOrEqual(workArea.width);
    expect(clamped.height).toBeLessThanOrEqual(workArea.height);
    expect(clamped).toEqual({ x: 0, y: 25, width: 1470, height: 931 });
  });

  it('preserves saved bounds that meaningfully intersect the active display', () => {
    const saved = { x: 120, y: 80, width: 1000, height: 700 };
    const workArea = { x: 0, y: 25, width: 1470, height: 931 };
    expect(clampBoundsOntoVisibleDisplay(saved, workArea)).toEqual(saved);
  });
});
