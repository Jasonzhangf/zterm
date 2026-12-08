import { describe, expect, it } from 'vitest';
import { resolveUnifiedStreamCanvasProfile } from './remote-window-canvas-profile';

describe('resolveUnifiedStreamCanvasProfile', () => {
  it('keeps identical 16px-aligned transport canvas resolution across large (1:1), medium (1.5:1), and small (2:1) font presets while scaling source window size', () => {
    const large = resolveUnifiedStreamCanvasProfile({
      viewportWidthCss: 500,
      viewportHeightCss: 630,
      preset: 'large',
      displayBounds: { width: 3840, height: 2160 },
    });
    const medium = resolveUnifiedStreamCanvasProfile({
      viewportWidthCss: 500,
      viewportHeightCss: 630,
      preset: 'medium',
      displayBounds: { width: 3840, height: 2160 },
    });
    const small = resolveUnifiedStreamCanvasProfile({
      viewportWidthCss: 500,
      viewportHeightCss: 630,
      preset: 'small',
      displayBounds: { width: 3840, height: 2160 },
    });

    // Fixed transport resolution across all presets (no encoder recreation / renegotiation)
    expect(large.canvasHeight).toBe(1920);
    expect(medium.canvasHeight).toBe(1920);
    expect(small.canvasHeight).toBe(1920);
    expect(large.canvasWidth).toBe(medium.canvasWidth);
    expect(medium.canvasWidth).toBe(small.canvasWidth);

    for (const p of [large, medium, small]) {
      expect(p.canvasWidth % 16).toBe(0);
      expect(p.canvasHeight % 16).toBe(0);
    }

    // Source window scales 1:1 -> 1.5:1 -> 2:1 above 960px macOS app minimum width
    expect(large.windowScale).toBe(1.0);
    expect(medium.windowScale).toBe(1.5);
    expect(small.windowScale).toBe(2.0);
    expect(large.logicalWindowWidth).toBe(960);
    expect(medium.logicalWindowWidth).toBe(1440);
    expect(small.logicalWindowWidth).toBeGreaterThan(medium.logicalWindowWidth);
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
