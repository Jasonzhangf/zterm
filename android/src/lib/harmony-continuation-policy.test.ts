import { describe, expect, it } from 'vitest';
import {
  classifyViewportFormFactor,
  decideHarmonyContinuationAdaptation,
  decideHarmonyContinuationRouteAction,
  decideVirtualDisplayAdaptationMode,
  decideVirtualDisplayResizeGuard,
  normalizeHarmonyDeviceType,
  resolveConnectionsContainerMaxWidthPx,
  resolveVirtualDisplayMaxLongEdge,
} from './harmony-continuation-policy';

describe('harmony-continuation-policy', () => {
  it('classifies HarmonyOS device types and viewport widths into canonical form factors and supports table swap', () => {
    expect(normalizeHarmonyDeviceType('2in1')).toBe('2in1');
    expect(normalizeHarmonyDeviceType('Tablet')).toBe('tablet');
    expect(normalizeHarmonyDeviceType('unknown-kind')).toBe('default');

    expect(classifyViewportFormFactor(390, 844, 'phone')).toBe('phone');
    expect(classifyViewportFormFactor(680, 720, 'phone')).toBe('foldable-wide');
    expect(classifyViewportFormFactor(820, 1180, 'tablet')).toBe('tablet');
    expect(classifyViewportFormFactor(1280, 800, '2in1')).toBe('desktop');
    expect(classifyViewportFormFactor(1440, 900, 'default')).toBe('desktop');

    // Table swap: force default fallback to tablet
    expect(classifyViewportFormFactor(390, 844, 'phone', [
      { match: 'default', formFactor: 'tablet' },
    ])).toBe('tablet');
  });

  it('decides continuation layout adaptations across phone, foldable, tablet, and 2-in-1', () => {
    expect(decideHarmonyContinuationAdaptation({
      targetWide: true,
      targetCanSplitSinglePane: true,
      sourceFormFactor: 'phone',
      targetFormFactor: 'tablet',
      paneCount: 1,
      activePaneTabCount: 2,
      savedQuadLayout: 'none',
      hasVirtualDisplayTarget: false,
    })).toEqual({
      action: 'promote-split-two-panes',
      recomputeVirtualDisplays: true,
    });

    expect(decideHarmonyContinuationAdaptation({
      targetWide: true,
      targetCanSplitSinglePane: false,
      sourceFormFactor: 'phone',
      targetFormFactor: 'foldable-wide',
      paneCount: 2,
      activePaneTabCount: 1,
      savedQuadLayout: 'vertical',
      hasVirtualDisplayTarget: false,
    })).toEqual({
      action: 'normalize-quad-auto-wide',
      recomputeVirtualDisplays: true,
    });

    expect(decideHarmonyContinuationAdaptation({
      targetWide: false,
      targetCanSplitSinglePane: false,
      sourceFormFactor: 'desktop',
      targetFormFactor: 'phone',
      paneCount: 2,
      activePaneTabCount: 1,
      savedQuadLayout: 'horizontal',
      hasVirtualDisplayTarget: true,
    })).toEqual({
      action: 'compact-quad-auto-narrow',
      recomputeVirtualDisplays: true,
    });

    // Table swap: override phone->tablet promotion to preserve
    expect(decideHarmonyContinuationAdaptation({
      targetWide: true,
      targetCanSplitSinglePane: true,
      sourceFormFactor: 'phone',
      targetFormFactor: 'tablet',
      paneCount: 1,
      activePaneTabCount: 2,
      savedQuadLayout: 'none',
      hasVirtualDisplayTarget: false,
    }, [
      { action: 'preserve' },
    ])).toEqual({
      action: 'preserve',
      recomputeVirtualDisplays: true,
    });
  });

  it('maps continuation routes and wide-screen tier sizing via declarative tables', () => {
    expect(decideHarmonyContinuationRouteAction('terminal')).toBe('open-terminal');
    expect(decideHarmonyContinuationRouteAction('stream')).toBe('open-terminal');
    expect(decideHarmonyContinuationRouteAction('settings')).toBe('open-settings');
    expect(decideHarmonyContinuationRouteAction('connections')).toBe('open-connections');
    expect(decideHarmonyContinuationRouteAction('settings', [
      { action: 'open-connections' },
    ])).toBe('open-connections');

    expect(resolveVirtualDisplayMaxLongEdge(390, 844, 'phone')).toBe(1280);
    expect(resolveVirtualDisplayMaxLongEdge(680, 720, 'phone')).toBe(1920);
    expect(resolveVirtualDisplayMaxLongEdge(900, 1200, 'tablet')).toBe(1920);
    expect(resolveVirtualDisplayMaxLongEdge(1280, 800, '2in1')).toBe(2560);
    expect(resolveVirtualDisplayMaxLongEdge(1280, 800, '2in1', [
      { formFactor: 'desktop', maxLongEdgePx: 1920 },
      { maxLongEdgePx: 1280 },
    ])).toBe(1920);

    expect(resolveConnectionsContainerMaxWidthPx(390, 844, 'phone')).toBe(760);
    expect(resolveConnectionsContainerMaxWidthPx(680, 720, 'phone')).toBe(920);
    expect(resolveConnectionsContainerMaxWidthPx(900, 1200, 'tablet')).toBe(1080);
    expect(resolveConnectionsContainerMaxWidthPx(1280, 800, '2in1')).toBe(1360);
    expect(resolveConnectionsContainerMaxWidthPx(1280, 800, '2in1', [
      { maxWidthPx: 800 },
    ])).toBe(800);
  });

  it('guards virtual display resize against IME shrink and settle windows with table swap', () => {
    expect(decideVirtualDisplayResizeGuard({
      imeActive: true,
      withinImeSettleWindow: false,
      source: 'window-resize',
    })).toBe('skip');

    expect(decideVirtualDisplayResizeGuard({
      imeActive: true,
      withinImeSettleWindow: false,
      source: 'device-profile',
    })).toBe('defer-until-ime-close');

    expect(decideVirtualDisplayResizeGuard({
      imeActive: false,
      withinImeSettleWindow: true,
      source: 'window-resize',
    })).toBe('skip');

    expect(decideVirtualDisplayResizeGuard({
      imeActive: false,
      withinImeSettleWindow: true,
      source: 'device-profile',
    })).toBe('defer-until-ime-close');

    expect(decideVirtualDisplayResizeGuard({
      imeActive: false,
      withinImeSettleWindow: false,
      source: 'window-resize',
    })).toBe('apply');

    expect(decideVirtualDisplayResizeGuard({
      imeActive: false,
      withinImeSettleWindow: false,
      source: 'device-profile',
    })).toBe('apply');

    // Table swap overrides default guard policy
    expect(decideVirtualDisplayResizeGuard({
      imeActive: true,
      withinImeSettleWindow: false,
      source: 'window-resize',
    }, [
      { action: 'apply' },
    ])).toBe('apply');

    // Manual size always skips automatic resize
    expect(decideVirtualDisplayResizeGuard({
      imeActive: false,
      withinImeSettleWindow: false,
      source: 'device-profile',
      manualSize: true,
    })).toBe('skip');
  });

  it('decides virtual display adaptation mode via policy table and supports table swap', () => {
    expect(decideVirtualDisplayAdaptationMode({
      isVirtualDisplay: true,
      isAutoBrowser: false,
      grouped: false,
      sizeMode: 'manual',
      imeActive: false,
      kind: 'stream',
    })).toBe('keep-requested');

    expect(decideVirtualDisplayAdaptationMode({
      isVirtualDisplay: true,
      isAutoBrowser: false,
      grouped: false,
      sizeMode: 'adaptive',
      imeActive: false,
      kind: 'stream',
    })).toBe('adapt-to-container');

    expect(decideVirtualDisplayAdaptationMode({
      isVirtualDisplay: true,
      isAutoBrowser: false,
      grouped: false,
      imeActive: false,
      kind: 'stream',
    })).toBe('adapt-to-container');

    expect(decideVirtualDisplayAdaptationMode({
      isVirtualDisplay: true,
      isAutoBrowser: false,
      grouped: true,
      sizeMode: 'adaptive',
      imeActive: false,
      kind: 'stream',
    })).toBe('keep-requested');

    expect(decideVirtualDisplayAdaptationMode({
      isVirtualDisplay: true,
      isAutoBrowser: false,
      grouped: false,
      sizeMode: 'adaptive',
      imeActive: true,
      kind: 'stream',
    })).toBe('keep-requested');

    expect(decideVirtualDisplayAdaptationMode({
      isVirtualDisplay: false,
      isAutoBrowser: true,
      grouped: false,
      imeActive: false,
      kind: 'host-browser',
    })).toBe('adapt-to-container');

    expect(decideVirtualDisplayAdaptationMode({
      isVirtualDisplay: false,
      isAutoBrowser: false,
      grouped: false,
      imeActive: false,
      kind: 'stream',
    })).toBe('keep-requested');

    // Table swap overrides default policy
    expect(decideVirtualDisplayAdaptationMode({
      isVirtualDisplay: true,
      isAutoBrowser: false,
      grouped: false,
      sizeMode: 'manual',
      imeActive: false,
      kind: 'stream',
    }, [
      { action: 'adapt-to-container' },
    ])).toBe('adapt-to-container');
  });
});
