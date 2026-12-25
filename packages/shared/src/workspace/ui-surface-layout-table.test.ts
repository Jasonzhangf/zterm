import { describe, expect, it } from 'vitest';
import {
  UI_SURFACE_LAYOUT_TABLE,
  resolveUiSurfaceLayout,
  type UiSurfaceLayoutRow,
} from './ui-surface-layout-table';

describe('UI_SURFACE_LAYOUT_TABLE (global PDP)', () => {
  it('has unique (platform, surface, presentation) lookup keys across the entire table', () => {
    const keys = UI_SURFACE_LAYOUT_TABLE.map(
      (row) => `${row.platform}:${row.surface}:${row.presentation}`,
    );
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('forbids standalone LAN/WAN priority overlays on every remote-stream surface across all platforms', () => {
    const remoteStreamRows = UI_SURFACE_LAYOUT_TABLE.filter(
      (row) => row.surface === 'remote-stream',
    );
    expect(remoteStreamRows.length).toBeGreaterThanOrEqual(5);
    for (const row of remoteStreamRows) {
      expect(row.showStandaloneNetworkPriorityOverlay).toBe(false);
    }
  });

  it('keeps floating remote-stream windows free of bottom quickbar docks, aspect inflation, and canvas overlays', () => {
    const floatingStreamRows = UI_SURFACE_LAYOUT_TABLE.filter(
      (row) =>
        row.surface === 'remote-stream' &&
        (row.presentation === 'floating' ||
          row.presentation === 'floating-window' ||
          row.presentation === 'floating-expanded'),
    );
    expect(floatingStreamRows.length).toBeGreaterThanOrEqual(3);
    for (const row of floatingStreamRows) {
      expect(row.showFloatingQuickBar).toBe(row.platform === 'mac');
      expect(row.dockBottomBar).toBe(false);
      expect(row.extraBottomChromeHeightPx).toBe(0);
      expect(row.allowSurfaceOverlay).toBe('none');
      expect(row.showCornerSourceCapsule).toBe(false);
      expect(row.showCornerStreamConfig).toBe(false);
      expect(row.showCornerLinkCapsule).toBe(false);
      expect(row.showCornerInputCapsule).toBe(false);
    }
  });

  it('routes Mac floating remote-stream shortcuts via global focus routing without a docked bar', () => {
    const macFloatingStream = resolveUiSurfaceLayout({
      platform: 'mac',
      surface: 'remote-stream',
      presentation: 'floating',
    });
    expect(macFloatingStream.shortcutDelivery).toBe('global-focus-routing');
    expect(macFloatingStream.showFloatingQuickBar).toBe(true);
    expect(macFloatingStream.dockBottomBar).toBe(false);
    expect(macFloatingStream.showStandaloneNetworkPriorityOverlay).toBe(false);
  });

  it('supports table-swap behavioral evaluation via resolveUiSurfaceLayout', () => {
    const base = resolveUiSurfaceLayout({
      platform: 'mac',
      surface: 'remote-stream',
      presentation: 'floating',
    });
    const swappedTable: readonly UiSurfaceLayoutRow[] = Object.freeze([
      {
        ...base,
        showFloatingQuickBar: true,
        extraBottomChromeHeightPx: 48,
        shortcutDelivery: 'touch-dock',
      },
    ]);
    const swapped = resolveUiSurfaceLayout(
      {
        platform: 'mac',
        surface: 'remote-stream',
        presentation: 'floating',
      },
      swappedTable,
    );
    expect(swapped.showFloatingQuickBar).toBe(true);
    expect(swapped.extraBottomChromeHeightPx).toBe(48);
    expect(swapped.shortcutDelivery).toBe('touch-dock');
  });

  it('returns distinct chrome specs for Win normal vs compact shells', () => {
    const normal = resolveUiSurfaceLayout({
      platform: 'win',
      surface: 'shell',
      presentation: 'normal',
    });
    const compact = resolveUiSurfaceLayout({
      platform: 'win',
      surface: 'shell',
      presentation: 'compact',
    });
    expect(normal.showSidebar).toBe(true);
    expect(normal.showToolbar).toBe(true);
    expect(compact.showSidebar).toBe(false);
    expect(compact.showToolbar).toBe(false);
    expect(compact.showDock).toBe(true);
    expect(compact.showStatusBar).toBe(true);
  });
});
