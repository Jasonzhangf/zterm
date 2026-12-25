import { UI_SURFACE_LAYOUT_TABLE } from './ui-surface-layout-table.tables.generated';
// @policy-table
import { decideWorkspaceExact } from './workspace-policy-wasm.js';

export type UiPlatform = 'mac' | 'android' | 'win';

export type UiSurfaceId =
  | 'shell'
  | 'remote-stream'
  | 'terminal-pane'
  | 'connections'
  | 'terminal'
  | 'settings'
  | 'connection-properties';

export type UiSurfacePresentation =
  | 'normal'
  | 'compact'
  | 'split'
  | 'fullscreen'
  | 'floating'
  | 'floating-window'
  | 'floating-expanded'
  | 'floating-orb'
  | 'collapsed';

export type UiSurfaceOverlayPolicy = 'none' | 'corners-only-no-redundant-toggles';
export type UiShortcutDeliveryPolicy = 'global-focus-routing' | 'touch-dock' | 'none';

export interface UiSurfaceLayoutFacts {
  readonly platform: UiPlatform;
  readonly surface: UiSurfaceId;
  readonly presentation: UiSurfacePresentation;
}

export interface UiSurfaceLayoutRow extends UiSurfaceLayoutFacts {
  readonly showTopShellHeader: boolean;
  readonly showAppTabBar: boolean;
  readonly showSidebar: boolean;
  readonly showToolbar: boolean;
  readonly showDock: boolean;
  readonly showStatusBar: boolean;
  readonly showPaneHeader: boolean;
  readonly showFloatingOrb: boolean;
  readonly showCollapsedPill: boolean;
  readonly showMainStage: boolean;
  readonly chromeHeightPx: number;
  readonly extraBottomChromeHeightPx: number;
  readonly showFloatingQuickBar: boolean;
  readonly dockBottomBar: boolean;
  readonly showStandaloneNetworkPriorityOverlay: boolean;
  readonly showCornerSourceCapsule: boolean;
  readonly showCornerStreamConfig: boolean;
  readonly showCornerLinkCapsule: boolean;
  readonly showCornerInputCapsule: boolean;
  readonly allowPaneDragToMerge: boolean;
  readonly showFloatingWindowActions: boolean;
  readonly allowSurfaceOverlay: UiSurfaceOverlayPolicy;
  readonly shortcutDelivery: UiShortcutDeliveryPolicy;
}


export function resolveUiSurfaceLayout(
  facts: UiSurfaceLayoutFacts,
  table: readonly UiSurfaceLayoutRow[] = UI_SURFACE_LAYOUT_TABLE,
): UiSurfaceLayoutRow {
  return decideWorkspaceExact(table, {
    platform: facts.platform,
    surface: facts.surface,
    presentation: facts.presentation,
  });
}

export { UI_SURFACE_LAYOUT_TABLE };
