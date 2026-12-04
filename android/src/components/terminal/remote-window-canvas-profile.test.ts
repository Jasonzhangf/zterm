import { describe, expect, it } from 'vitest';
import { resolveUnifiedStreamCanvasProfile } from './remote-window-canvas-profile';

describe('resolveUnifiedStreamCanvasProfile', () => {
  it('produces three distinct 16px-aligned base canvas resolutions for small, medium, and large presets', () => {
    const large = resolveUnifiedStreamCanvasProfile({ viewportWidthCss: 412, viewportHeightCss: 860, preset: 'large' });
    const medium = resolveUnifiedStreamCanvasProfile({ viewportWidthCss: 412, viewportHeightCss: 860, preset: 'medium' });
    const small = resolveUnifiedStreamCanvasProfile({ viewportWidthCss: 412, viewportHeightCss: 860, preset: 'small' });

    expect(large.canvasHeight).toBe(1600);
    expect(medium.canvasHeight).toBe(1920);
    expect(small.canvasHeight).toBe(2160);

    for (const p of [large, medium, small]) {
      expect(p.canvasWidth % 16).toBe(0);
      expect(p.canvasHeight % 16).toBe(0);
    }

    expect(large.logicalWindowWidth).toBeLessThan(medium.logicalWindowWidth);
    expect(medium.logicalWindowWidth).toBeLessThan(small.logicalWindowWidth);
  });

  it('keeps identical canvas resolution regardless of host display bounds so APP switching never recreates the encoder', () => {
    const appA = resolveUnifiedStreamCanvasProfile({
      viewportWidthCss: 412,
      viewportHeightCss: 860,
      preset: 'medium',
      displayBounds: { width: 1440, height: 900 },
    });
    const appB = resolveUnifiedStreamCanvasProfile({
      viewportWidthCss: 412,
      viewportHeightCss: 860,
      preset: 'medium',
      displayBounds: { width: 2560, height: 1440 },
    });

    expect(appA.canvasWidth).toBe(appB.canvasWidth);
    expect(appA.canvasHeight).toBe(appB.canvasHeight);
    expect(appA.logicalWindowHeight).toBeLessThanOrEqual(900 - 72);
    expect(appB.logicalWindowHeight).toBeLessThanOrEqual(1440 - 72);
  });

  it('matches the visible video surface aspect ratio above the quickbar to prevent baked-in bottom black bars', () => {
    // 412x915 phone minus 56px top bar and 168px quickbar dock -> 412x691 visible surface.
    const visibleW = 412;
    const visibleH = 691;
    const profile = resolveUnifiedStreamCanvasProfile({
      viewportWidthCss: visibleW,
      viewportHeightCss: visibleH,
      preset: 'medium',
    });
    const visibleAspect = visibleW / visibleH;
    const canvasAspect = profile.canvasWidth / profile.canvasHeight;
    expect(Math.abs(canvasAspect - visibleAspect)).toBeLessThan(0.02);
  });
});
