import { describe, expect, it } from 'vitest';
import { resolveStageSideGutterLayout } from './stage-gutter-layout';

describe('resolveStageSideGutterLayout', () => {
  it('activates side-rails when both horizontal gutters have sufficient room', () => {
    const layout = resolveStageSideGutterLayout({
      stageWidth: 1200,
      stageHeight: 700,
      contentRect: { left: 160, width: 880 },
      controlsVisible: true,
    });
    expect(layout.mode).toBe('side-rails');
    expect(layout.leftGutterPx).toBe(160);
    expect(layout.rightGutterPx).toBe(160);
    expect(layout.leftRailWidth).toBeLessThanOrEqual(layout.leftGutterPx);
    expect(layout.rightRailWidth).toBeLessThanOrEqual(layout.rightGutterPx);
  });

  it('falls back to corner-dock on narrow screens or during immersive/pip mode', () => {
    expect(
      resolveStageSideGutterLayout({
        stageWidth: 400,
        stageHeight: 800,
        contentRect: { left: 20, width: 360 },
      }).mode,
    ).toBe('corner-dock');
    expect(
      resolveStageSideGutterLayout({
        stageWidth: 1200,
        stageHeight: 700,
        contentRect: { left: 160, width: 880 },
        immersiveFullscreen: true,
      }).mode,
    ).toBe('corner-dock');
    expect(
      resolveStageSideGutterLayout({
        stageWidth: 1200,
        stageHeight: 700,
        contentRect: { left: 160, width: 880 },
        pipActive: true,
      }).mode,
    ).toBe('corner-dock');
    expect(
      resolveStageSideGutterLayout({
        stageWidth: 1200,
        stageHeight: 700,
        contentRect: { left: 160, width: 880 },
        imeOpen: true,
        controlsVisible: true,
      }),
    ).toMatchObject({ mode: 'corner-dock', leftRailWidth: 0, rightRailWidth: 0 });
    expect(
      resolveStageSideGutterLayout({
        stageWidth: 1200,
        stageHeight: 700,
        contentRect: { left: 160, width: 880 },
        disableSideRails: true,
        controlsVisible: true,
      }),
    ).toMatchObject({ mode: 'corner-dock', leftRailWidth: 0, rightRailWidth: 0 });
  });
});
