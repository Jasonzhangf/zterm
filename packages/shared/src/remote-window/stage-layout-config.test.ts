import { describe, expect, it } from 'vitest';
import { projectTiledLayoutToCanvasLayout } from './atlas-view-switch-fsm';
import { resolveRemoteTiledViewerCropRect } from './remote-window-semantics';
import {
  ATLAS_BANDWIDTH_STRATEGY_OPTIONS,
  ATLAS_POLICY_OVERRIDE_OPTIONS,
  createDefaultStageFontTierConfig,
  decomposeAtlasBandwidthStrategy,
  DEFAULT_ATLAS_BANDWIDTH_STRATEGY,
  DEFAULT_ATLAS_POLICY_OVERRIDE,
  DEFAULT_ATLAS_PRIMARY_SECONDARY_SCALING,
  DEFAULT_REMOTE_WINDOW_STAGE_FONT_TIER,
  deriveScaledStageFontTierConfig,
  isWindowOnActiveTransmissionPage,
  normalizeAtlasBandwidthStrategy,
  normalizeAtlasPolicyOverride,
  normalizeStageFontTierConfig,
  normalizeStageFontTierId,
  REMOTE_WINDOW_STAGE_FONT_TIERS,
  resolveAtlasBandwidthStrategySpec,
  resolveAtlasStrategyFromAxes,
  resolveEffectiveAtlasMode,
  resolveStageFontTierDimensions,
  VIRTUAL_DISPLAY_DEFAULT_HEIGHT,
  VIRTUAL_DISPLAY_DEFAULT_WIDTH,
  VIRTUAL_DISPLAY_RESOLUTION_PRESETS,
} from './stage-layout-config';

describe('virtual touch display portrait presets', () => {
  it('defaults to 600x800 portrait and exposes only the three confirmed portrait presets', () => {
    expect(VIRTUAL_DISPLAY_DEFAULT_WIDTH).toBe(600);
    expect(VIRTUAL_DISPLAY_DEFAULT_HEIGHT).toBe(800);
    const defaultPreset = VIRTUAL_DISPLAY_RESOLUTION_PRESETS.find((p) => p.isDefault);
    expect(defaultPreset).toMatchObject({ width: 600, height: 800, orientation: 'portrait' });
    expect(VIRTUAL_DISPLAY_RESOLUTION_PRESETS.map((p) => [p.width, p.height])).toEqual([
      [600, 800],
      [800, 1000],
      [1080, 1440],
    ]);
    for (const preset of VIRTUAL_DISPLAY_RESOLUTION_PRESETS) {
      expect(preset.orientation).toBe('portrait');
      expect(preset.width).toBeLessThan(preset.height);
    }
  });
});

describe('remote-window stage font tier config (small 1.0x / medium 0.8x / large 0.6x)', () => {
  it('defines small (1.0x), medium (0.8x), and large (0.6x) tiers with small as default', () => {
    const defaults = createDefaultStageFontTierConfig();
    expect(DEFAULT_REMOTE_WINDOW_STAGE_FONT_TIER).toBe('small');
    expect(DEFAULT_ATLAS_PRIMARY_SECONDARY_SCALING).toBe(true);
    expect(REMOTE_WINDOW_STAGE_FONT_TIERS.map((t) => [t.id, t.scale])).toEqual([
      ['small', 1.0],
      ['medium', 0.8],
      ['large', 0.6],
    ]);
    expect(defaults.small).toEqual({ width: 900, height: 1000 });
    expect(defaults.medium).toEqual({ width: 720, height: 800 });
    expect(defaults.large).toEqual({ width: 540, height: 600 });
  });

  it('derives 0.8x and 0.6x even-pixel scaled dimensions from any base standard size', () => {
    expect(deriveScaledStageFontTierConfig({ width: 1000, height: 1200 })).toEqual({
      small: { width: 1000, height: 1200 },
      medium: { width: 800, height: 960 },
      large: { width: 600, height: 720 },
    });
  });

  it('migrates legacy tier ids and config keys cleanly', () => {
    expect(normalizeStageFontTierId('standard')).toBe('small');
    expect(normalizeStageFontTierId('medium')).toBe('medium');
    expect(normalizeStageFontTierId('xlarge')).toBe('large');
    expect(normalizeStageFontTierId('large')).toBe('large');

    const migrated = normalizeStageFontTierConfig({
      standard: { width: 920, height: 1040 },
      large: { width: 600, height: 720 },
      xlarge: { width: 400, height: 480 },
    });
    expect(resolveStageFontTierDimensions('small', migrated)).toEqual({ width: 920, height: 1040 });
    expect(resolveStageFontTierDimensions('medium', migrated)).toEqual({ width: 600, height: 720 });
    expect(resolveStageFontTierDimensions('large', migrated)).toEqual({ width: 400, height: 480 });
  });

  it('normalizes user-configured pixel overrides per tier', () => {
    const custom = normalizeStageFontTierConfig({
      small: { width: 900, height: 1080 },
      medium: { width: 720, height: 864 },
      large: { width: 540, height: 648 },
    });
    expect(resolveStageFontTierDimensions('small', custom)).toEqual({ width: 900, height: 1080 });
    expect(resolveStageFontTierDimensions('medium', custom)).toEqual({ width: 720, height: 864 });
    expect(resolveStageFontTierDimensions('large', custom)).toEqual({ width: 540, height: 648 });
  });
});

describe('atlas bandwidth strategy table', () => {
  it('defines uniform-native plus 4 orthogonal/weak-net bandwidth/fps/resolution strategies', () => {
    expect(DEFAULT_ATLAS_BANDWIDTH_STRATEGY).toBe('primary-high-fps');
    expect(ATLAS_BANDWIDTH_STRATEGY_OPTIONS.map((r) => r.strategy)).toEqual([
      'uniform-native',
      'primary-quarter',
      'primary-high-fps',
      'primary-quarter-low-fps',
      'extreme-dynamic-scale',
    ]);
    expect(resolveAtlasBandwidthStrategySpec('primary-quarter')).toMatchObject({
      packingMode: 'primary-quarter',
      primarySecondaryScaling: true,
      secondaryFpsThrottle: false,
      allowDynamicResolutionScale: false,
    });
    expect(resolveAtlasBandwidthStrategySpec('primary-high-fps')).toMatchObject({
      packingMode: 'uniform-native',
      primarySecondaryScaling: false,
      secondaryFpsThrottle: true,
      secondaryFpsDivisor: 3,
      allowDynamicResolutionScale: false,
    });
    expect(resolveAtlasBandwidthStrategySpec('primary-quarter-low-fps')).toMatchObject({
      packingMode: 'primary-quarter',
      primarySecondaryScaling: true,
      secondaryFpsThrottle: true,
      secondaryFpsDivisor: 3,
      allowDynamicResolutionScale: false,
    });
    expect(resolveAtlasBandwidthStrategySpec('extreme-dynamic-scale')).toMatchObject({
      packingMode: 'primary-quarter',
      primarySecondaryScaling: true,
      secondaryFpsThrottle: true,
      secondaryFpsDivisor: 4,
      allowDynamicResolutionScale: true,
      minDynamicScalePct: 50,
    });
    expect(normalizeAtlasBandwidthStrategy(undefined, true)).toBe('primary-quarter');
    expect(normalizeAtlasBandwidthStrategy(undefined, false)).toBe('primary-high-fps');
    expect(normalizeAtlasBandwidthStrategy('primary_plus_quarter')).toBe('primary-quarter');
    expect(normalizeAtlasBandwidthStrategy('quarter-low-fps')).toBe('primary-quarter-low-fps');
    expect(normalizeAtlasBandwidthStrategy('dynamic-scale')).toBe('extreme-dynamic-scale');
  });

  it('maps orthogonal scale and fps axes cleanly via the WASM strategy axes table', () => {
    expect(resolveAtlasStrategyFromAxes({ secondaryQuarterScale: false, secondaryLowFps: false, dynamicWeakNetScale: false })).toBe('uniform-native');
    expect(resolveAtlasStrategyFromAxes({ secondaryQuarterScale: true, secondaryLowFps: false, dynamicWeakNetScale: false })).toBe('primary-quarter');
    expect(resolveAtlasStrategyFromAxes({ secondaryQuarterScale: false, secondaryLowFps: true, dynamicWeakNetScale: false })).toBe('primary-high-fps');
    expect(resolveAtlasStrategyFromAxes({ secondaryQuarterScale: true, secondaryLowFps: true, dynamicWeakNetScale: false })).toBe('primary-quarter-low-fps');
    expect(resolveAtlasStrategyFromAxes({ secondaryQuarterScale: false, secondaryLowFps: false, dynamicWeakNetScale: true })).toBe('extreme-dynamic-scale');

    for (const strategy of ['uniform-native', 'primary-quarter', 'primary-high-fps', 'primary-quarter-low-fps', 'extreme-dynamic-scale'] as const) {
      expect(resolveAtlasStrategyFromAxes(decomposeAtlasBandwidthStrategy(strategy))).toBe(strategy);
    }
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

describe('atlas policy override & LAN/WAN effective mode table', () => {
  it('exposes the three override options with auto as default and normalizes aliases', () => {
    expect(DEFAULT_ATLAS_POLICY_OVERRIDE).toBe('auto');
    expect(ATLAS_POLICY_OVERRIDE_OPTIONS.map((o) => o.value)).toEqual([
      'auto',
      'uniform-native',
      'multi-primary-quarter',
    ]);
    expect(normalizeAtlasPolicyOverride('uniform_native')).toBe('uniform-native');
    expect(normalizeAtlasPolicyOverride('primary-quarter')).toBe('multi-primary-quarter');
    expect(normalizeAtlasPolicyOverride('unknown-value')).toBe('auto');
    expect(normalizeAtlasPolicyOverride(undefined)).toBe('auto');
  });

  it('resolves LAN vs WAN/Relay auto strategy and honors explicit overrides and >3 safety cap', () => {
    // Auto + LAN -> uniform-native
    expect(resolveEffectiveAtlasMode({ override: 'auto', routeKind: 'lan', primaryCount: 2 })).toBe('uniform-native');
    // Auto + WAN/Relay -> multi-primary-quarter when <= 3, else uniform-native
    expect(resolveEffectiveAtlasMode({ override: 'auto', routeKind: 'wan', primaryCount: 1 })).toBe('multi-primary-quarter');
    expect(resolveEffectiveAtlasMode({ override: 'auto', routeKind: 'relay', primaryCount: 3 })).toBe('multi-primary-quarter');
    expect(resolveEffectiveAtlasMode({ override: 'auto', routeKind: 'rtc-relay', primaryCount: 2 })).toBe('multi-primary-quarter');
    expect(resolveEffectiveAtlasMode({ override: 'auto', routeKind: 'wan', primaryCount: 4 })).toBe('uniform-native');
    // Explicit overrides win over route
    expect(resolveEffectiveAtlasMode({ override: 'uniform-native', routeKind: 'relay', primaryCount: 1 })).toBe('uniform-native');
    expect(resolveEffectiveAtlasMode({ override: 'multi-primary-quarter', routeKind: 'lan', primaryCount: 2 })).toBe('multi-primary-quarter');
    // >3 concurrent primaries never crush a focused main window even under explicit override
    expect(resolveEffectiveAtlasMode({ override: 'multi-primary-quarter', routeKind: 'lan', primaryCount: 4 })).toBe('uniform-native');

    // Table swap flips decision immediately without code changes
    expect(resolveEffectiveAtlasMode(
      { override: 'auto', routeKind: 'lan', primaryCount: 2 },
      [{ override: 'auto', routeClass: 'lan', mode: 'multi-primary-quarter' }],
    )).toBe('multi-primary-quarter');
  });
});
