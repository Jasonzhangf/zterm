import { describe, expect, it } from 'vitest';
import { computeThumbnailCanvasDrawRect } from './thumbnail-canvas-projection';

describe('computeThumbnailCanvasDrawRect', () => {
  it('computes container-matched canvas dimensions and centered letterbox rect when aspect differs', () => {
    // Wide 1920x1080 source inside a tall/narrow 120x160 preview tile at dpr=2
    const plan = computeThumbnailCanvasDrawRect({
      videoWidth: 1920,
      videoHeight: 1080,
      layoutWidth: 1920,
      layoutHeight: 1080,
      slotOffsetX: 0,
      slotOffsetY: 0,
      slotWidth: 1920,
      slotHeight: 1080,
      containerWidth: 120,
      containerHeight: 160,
      devicePixelRatio: 2,
      isAtlas: true,
    });
    expect(plan.action).toBe('draw-contain-cleared');
    if (plan.action !== 'draw-contain-cleared') return;
    expect(plan.canvasWidth).toBe(240);
    expect(plan.canvasHeight).toBe(320);
    expect(plan.sx).toBe(0);
    expect(plan.sy).toBe(0);
    expect(plan.sw).toBe(1920);
    expect(plan.sh).toBe(1080);
    expect(plan.dw).toBe(240);
    expect(plan.dh).toBe(135);
    expect(plan.dx).toBe(0);
    expect(plan.dy).toBe(93);
  });

  it('skips atlas thumbnail draw when transient slot exceeds normalized layout bounds', () => {
    const plan = computeThumbnailCanvasDrawRect({
      videoWidth: 1280,
      videoHeight: 720,
      layoutWidth: 1000,
      layoutHeight: 1000,
      slotOffsetX: 600,
      slotOffsetY: 0,
      slotWidth: 500,
      slotHeight: 500,
      containerWidth: 120,
      containerHeight: 160,
      isAtlas: true,
    });
    expect(plan).toEqual({ action: 'skip' });
  });

  it('draws cleanly even when atlas layout uses normalized square coords for 16:9 video', () => {
    const plan = computeThumbnailCanvasDrawRect({
      videoWidth: 1920,
      videoHeight: 1080,
      layoutWidth: 10000,
      layoutHeight: 10000,
      slotOffsetX: 5000,
      slotOffsetY: 0,
      slotWidth: 5000,
      slotHeight: 5000,
      containerWidth: 160,
      containerHeight: 120,
      devicePixelRatio: 1,
      isAtlas: true,
    });
    expect(plan).toEqual({
      action: 'draw-contain-cleared',
      canvasWidth: 160,
      canvasHeight: 120,
      sx: 960,
      sy: 0,
      sw: 960,
      sh: 540,
      dx: 0,
      dy: 15,
      dw: 160,
      dh: 90,
    });
  });

  it('clamps slot crop bounds within decoded video dimensions when layout is within epsilon', () => {
    const plan = computeThumbnailCanvasDrawRect({
      videoWidth: 1000,
      videoHeight: 800,
      layoutWidth: 1000,
      layoutHeight: 800,
      slotOffsetX: 500,
      slotOffsetY: 400,
      slotWidth: 500.5,
      slotHeight: 400.5,
      containerWidth: 100,
      containerHeight: 80,
      devicePixelRatio: 1,
      isAtlas: true,
    });
    expect(plan.action).toBe('draw-contain-cleared');
    if (plan.action !== 'draw-contain-cleared') return;
    expect(plan.sx + plan.sw).toBeLessThanOrEqual(1000);
    expect(plan.sy + plan.sh).toBeLessThanOrEqual(800);
  });
});
