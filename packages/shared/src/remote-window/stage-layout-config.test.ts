import { describe, expect, it } from 'vitest';
import {
  createDefaultStageFontTierConfig,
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
    for (const tier of ['xlarge', 'large', 'standard'] as const) {
      const dims = defaults[tier];
      expect(dims.width / dims.height).toBeCloseTo(10 / 12, 6);
    }
    expect(defaults.xlarge).toEqual({ width: 400, height: 480 });
    expect(defaults.large).toEqual({ width: 600, height: 720 });
    expect(defaults.standard).toEqual({ width: 800, height: 960 });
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
