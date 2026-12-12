import { describe, expect, it } from 'vitest';
import { projectTiledLayoutToCanvasLayout } from './atlas-view-switch-fsm';
import { resolveRemoteTiledViewerCropRect } from './remote-window-semantics';
import {
  createDefaultStageFontTierConfig,
  isWindowOnActiveTransmissionPage,
  normalizeStageFontTierConfig,
  planSameAppMultiWindowLayout,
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

describe('static stage page & same-app multi-window layout operators', () => {
  const display = { x: 0, y: 25, width: 1920, height: 1055 };

  it('excludes windows outside the active transmission page (other monitor, off-screen, or tiny chrome)', () => {
    expect(
      isWindowOnActiveTransmissionPage({ x: 100, y: 80, width: 900, height: 700, displayId: '1', isOnScreen: true }, display, '1'),
    ).toBe(true);
    // Secondary monitor window (center outside primary display)
    expect(
      isWindowOnActiveTransmissionPage({ x: 2100, y: 80, width: 900, height: 700, displayId: '1', isOnScreen: true }, display, '1'),
    ).toBe(false);
    // Mismatched displayId
    expect(
      isWindowOnActiveTransmissionPage({ x: 100, y: 80, width: 900, height: 700, displayId: '2', isOnScreen: true }, display, '1'),
    ).toBe(false);
    // Off-screen (another macOS Space)
    expect(
      isWindowOnActiveTransmissionPage({ x: 100, y: 80, width: 900, height: 700, isOnScreen: false }, display, '1'),
    ).toBe(false);
    // Tiny auxiliary tooltip
    expect(
      isWindowOnActiveTransmissionPage({ x: 100, y: 80, width: 120, height: 48, isOnScreen: true }, display, '1'),
    ).toBe(false);
  });

  it('places two same-app windows adjacently without overlap and preserves recorded static layout on re-evaluation', () => {
    const firstPass = planSameAppMultiWindowLayout({
      usableBounds: display,
      anchor: { x: 40, y: 40 },
      gapPx: 8,
      windows: [
        { pid: 42, windowId: 101, targetId: 'app:42:101', width: 800, height: 700, currentX: 200, currentY: 200 },
        { pid: 42, windowId: 102, targetId: 'app:42:102', width: 600, height: 500, currentX: 240, currentY: 220 },
      ],
    });
    expect(firstPass).not.toBeNull();
    expect(firstPass!.mode).toBe('adjacent-horizontal');
    expect(firstPass!.mutated).toBe(true);
    expect(firstPass!.slots[0]!.rect).toEqual({ x: 40, y: 40, width: 800, height: 700 });
    expect(firstPass!.slots[1]!.rect).toEqual({ x: 848, y: 40, width: 600, height: 500 });
    expect(firstPass!.unionRect).toEqual({ x: 40, y: 40, width: 1408, height: 700 });

    // Re-evaluating with settled static coordinates must NOT mutate layout again (mutated: false)
    const secondPass = planSameAppMultiWindowLayout({
      usableBounds: display,
      anchor: { x: 0, y: 25 },
      gapPx: 8,
      windows: firstPass!.slots.map((s) => ({
        pid: s.pid,
        windowId: s.windowId,
        targetId: s.targetId,
        width: s.rect.width,
        height: s.rect.height,
        currentX: s.rect.x,
        currentY: s.rect.y,
      })),
    });
    expect(secondPass!.mutated).toBe(false);
    expect(secondPass!.slots.map((s) => s.rect)).toEqual(firstPass!.slots.map((s) => s.rect));
  });

  it('computes the stacked maximum single bounding rectangle when windows cannot fit without overlapping', () => {
    const plan = planSameAppMultiWindowLayout({
      usableBounds: display,
      anchor: { x: 100, y: 60 },
      gapPx: 8,
      windows: [
        { pid: 77, windowId: 201, targetId: 'app:77:201', width: 1400, height: 900 },
        { pid: 77, windowId: 202, targetId: 'app:77:202', width: 1100, height: 720 },
      ],
    });
    expect(plan).not.toBeNull();
    expect(plan!.mode).toBe('stacked-single-rect');
    expect(plan!.mutated).toBe(true);
    // Max single bounding rectangle when stacked: max(1400, 1100) x max(900, 720) = 1400 x 900
    expect(plan!.unionRect).toEqual({ x: 100, y: 60, width: 1400, height: 900 });
    expect(plan!.slots[0]).toMatchObject({ nx: 0, ny: 0, nw: 1, nh: 1 });
    expect(plan!.slots[1]!.nw).toBeCloseTo(1100 / 1400, 4);
    expect(plan!.slots[1]!.nh).toBeCloseTo(720 / 900, 4);

    // Selecting the smaller stacked popup crops cleanly to its normalized sub-rect
    expect(
      resolveRemoteTiledViewerCropRect({
        slots: plan!.slots,
        wantedTargetIds: ['app:77:202'],
      }),
    ).toEqual({
      nx: 0,
      ny: 0,
      nw: plan!.slots[1]!.nw,
      nh: plan!.slots[1]!.nh,
    });
    // Selecting the full-bounds main window uses the full union rectangle (null crop)
    expect(
      resolveRemoteTiledViewerCropRect({
        slots: plan!.slots,
        wantedTargetIds: ['app:77:201'],
      }),
    ).toBeNull();
  });

  it('filters unrelated apps outside the active transmission page when projecting tiled layout to canvas layout', () => {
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
