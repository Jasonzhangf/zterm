import { describe, expect, it } from 'vitest';
import { projectTiledLayoutToCanvasLayout } from './atlas-view-switch-fsm';
import { resolveRemoteTiledViewerCropRect } from './remote-window-semantics';
import {
  createDefaultStageFontTierConfig,
  isWindowOnActiveTransmissionPage,
  normalizeStageFontTierConfig,
  REMOTE_WINDOW_STAGE_ASPECT_RATIO,
  REMOTE_WINDOW_STAGE_FONT_TIERS,
  resolveStageFontTierDimensions,
} from './stage-layout-config';

describe('remote-window stage 10:12 font tier config', () => {
  it('defines xlarge (1:1), large (1.5:1), and standard (2:1) tiers at exact 10:12 aspect ratio', () => {
    const defaults = createDefaultStageFontTierConfig();
    expect(REMOTE_WINDOW_STAGE_ASPECT_RATIO).toBeCloseTo(10 / 12, 6);
    expect(REMOTE_WINDOW_STAGE_FONT_TIERS.map((t) => [t.id, t.scale])).toEqual([
      ['xlarge', 1.0],
      ['large', 1.5],
      ['standard', 2.0],
    ]);
    for (const tier of ['xlarge', 'large'] as const) {
      const dims = defaults[tier];
      expect(dims.width / dims.height).toBeCloseTo(10 / 12, 6);
    }
    expect(defaults.xlarge).toEqual({ width: 400, height: 480 });
    expect(defaults.large).toEqual({ width: 600, height: 720 });
    expect(defaults.standard).toEqual({ width: 900, height: 1000 });
  });

  it('normalizes user-configured pixel overrides per tier', () => {
    const custom = normalizeStageFontTierConfig({
      xlarge: { width: 450, height: 540 },
      large: { width: 650, height: 780 },
      standard: { width: 900, height: 1080 },
    });
    expect(resolveStageFontTierDimensions('xlarge', custom)).toEqual({ width: 450, height: 540 });
    expect(resolveStageFontTierDimensions('large', custom)).toEqual({ width: 650, height: 780 });
    expect(resolveStageFontTierDimensions('standard', custom)).toEqual({ width: 900, height: 1080 });
  });
});

describe('active transmission page & tiled crop projection operators', () => {
  const display = { x: 0, y: 25, width: 1920, height: 1055 };

  it('excludes windows outside the active transmission page (other monitor, off-screen, or tiny chrome)', () => {
    expect(
      isWindowOnActiveTransmissionPage({ x: 100, y: 80, width: 900, height: 700, displayId: '1', isOnScreen: true }, display, '1'),
    ).toBe(true);
    expect(
      isWindowOnActiveTransmissionPage({ x: 2100, y: 80, width: 900, height: 700, displayId: '1', isOnScreen: true }, display, '1'),
    ).toBe(false);
    expect(
      isWindowOnActiveTransmissionPage({ x: 100, y: 80, width: 900, height: 700, displayId: '2', isOnScreen: true }, display, '1'),
    ).toBe(false);
    expect(
      isWindowOnActiveTransmissionPage({ x: 100, y: 80, width: 900, height: 700, isOnScreen: false }, display, '1'),
    ).toBe(false);
    expect(
      isWindowOnActiveTransmissionPage({ x: 100, y: 80, width: 120, height: 48, isOnScreen: true }, display, '1'),
    ).toBe(false);
  });

  it('projects stacked normalized sub-rectangles and full-bounds windows without cross-app leakage', () => {
    const slots = [
      { targetId: 'app:77:201', pid: 77, windowId: 201, nx: 0, ny: 0, nw: 1, nh: 1 },
      { targetId: 'app:77:202', pid: 77, windowId: 202, nx: 0, ny: 0, nw: 1100 / 1400, nh: 720 / 900 },
    ];
    expect(resolveRemoteTiledViewerCropRect({ slots, wantedTargetIds: ['app:77:202'] })).toEqual({
      nx: 0,
      ny: 0,
      nw: 1100 / 1400,
      nh: 720 / 900,
    });
    expect(resolveRemoteTiledViewerCropRect({ slots, wantedTargetIds: ['app:77:201'] })).toBeNull();

    const projected = projectTiledLayoutToCanvasLayout(
      {
        rows: 1,
        cols: 3,
        slots: [
          { targetId: 'app:42:101', pid: 42, windowId: 101, nx: 0, ny: 0, nw: 0.4, nh: 1 },
          { targetId: 'app:42:102', pid: 42, windowId: 102, nx: 0.4, ny: 0, nw: 0.3, nh: 0.8 },
          { targetId: 'app:99:999', pid: 99, windowId: 999, nx: 0.7, ny: 0, nw: 0.3, nh: 1 },
        ],
      },
      { focusTargetId: 'app:42:101', activePid: 42 },
    );
    expect(projected).not.toBeNull();
    expect(projected!.windows.map((w) => w.windowId)).toEqual(['app:42:101', 'app:42:102']);
  });
});
