import { evalNetworkWasm } from '@zterm/shared';
import { splitPaneInDirection, type MacWorkbenchState } from '../workspace/workbench-model';

export type MacDisplayPaneLayoutPreset = 'single' | 'split-horizontal' | 'split-vertical' | 'grid-2x2';

export interface MacDisplayRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface MacLocalDisplayInfo {
  readonly displayId: number;
  readonly label: string;
  readonly isPrimary: boolean;
  readonly isInternal: boolean;
  readonly scaleFactor: number;
  readonly bounds: MacDisplayRect;
  readonly workArea: MacDisplayRect;
  readonly physicalWidth: number;
  readonly physicalHeight: number;
  readonly recommendedLayout: MacDisplayPaneLayoutPreset;
  readonly projectedWindowId?: string;
}

export interface MacDisplayProjectionPlanEntry {
  readonly displayId: number;
  readonly windowId: string;
  readonly title: string;
  readonly bounds: MacDisplayRect;
  readonly layoutPreset: MacDisplayPaneLayoutPreset;
}

export const MAC_DISPLAY_LAYOUT_OPTIONS: ReadonlyArray<{
  readonly value: MacDisplayPaneLayoutPreset;
  readonly label: string;
}> = Object.freeze([
  { value: 'single', label: '单窗格' },
  { value: 'split-horizontal', label: '左右双窗格' },
  { value: 'split-vertical', label: '上下双窗格' },
  { value: 'grid-2x2', label: '四宫格 (2×2)' },
]);

export function parseMacDisplayPaneLayoutPreset(raw: string | null | undefined): MacDisplayPaneLayoutPreset | null {
  return evalNetworkWasm<{ input: { raw: string | null | undefined } }, MacDisplayPaneLayoutPreset | null>(
    'mac_mac_display_preset_parse', { input: { raw } },
  );
}

export function recommendDisplayPaneLayout(
  display: Pick<MacLocalDisplayInfo, 'workArea' | 'physicalWidth' | 'physicalHeight'>,
): MacDisplayPaneLayoutPreset {
  return evalNetworkWasm<{ input: typeof display }, MacDisplayPaneLayoutPreset>(
    'mac_mac_display_recommend_layout', { input: display },
  );
}

export function resolveProjectedDisplayWindowId(displayId: number): string {
  return `display-proj-${Math.trunc(displayId)}`;
}

export function buildMacDisplayProjectionPlan(
  displays: readonly MacLocalDisplayInfo[],
  selectedDisplayIds: readonly number[],
  layoutOverrides: Readonly<Record<number, MacDisplayPaneLayoutPreset | undefined>> = {},
): MacDisplayProjectionPlanEntry[] {
  return evalNetworkWasm<{
    input: {
      displays: readonly MacLocalDisplayInfo[];
      selectedDisplayIds: readonly number[];
      layoutOverrides: Readonly<Record<number, MacDisplayPaneLayoutPreset | undefined>>;
    };
  }, MacDisplayProjectionPlanEntry[]>('mac_mac_display_projection_plan', {
    input: { displays, selectedDisplayIds, layoutOverrides },
  });
}

export function applyInitialDisplayPaneLayout(
  workbench: MacWorkbenchState,
  preset: MacDisplayPaneLayoutPreset,
): MacWorkbenchState {
if ((preset === 'single' || workbench.workspace.panes.length !== 1)) return workbench;
const firstPaneId = workbench.workspace.panes[0]!.id;
if ((preset === 'split-horizontal')) return splitPaneInDirection(workbench, firstPaneId, 'right');
if ((preset === 'split-vertical')) return splitPaneInDirection(workbench, firstPaneId, 'down');
const withTwoCols = splitPaneInDirection(workbench, firstPaneId, 'right');
const rightPane = withTwoCols.workspace.panes[1];
const withLeftSplit = splitPaneInDirection(withTwoCols, firstPaneId, 'down');
return rightPane ? splitPaneInDirection(withLeftSplit, rightPane.id, 'down') : withLeftSplit;
}

export type MacWindowDisplayAction =
  | 'collapse'
  | 'expand'
  | 'toggle-collapse'
  | 'fit-display'
  | 'snap-half-left'
  | 'snap-half-right'
  | 'auto-fit-targets'
  | 'toggle-fullscreen'
  | 'enter-fullscreen'
  | 'exit-fullscreen'
  | 'toggle-floating'
  | 'enter-floating'
  | 'exit-floating';

export interface MacWindowDisplayState {
  readonly windowId: string;
  readonly displayId: number | null;
  readonly displayLabel: string;
  readonly collapsed: boolean;
  readonly fullScreen: boolean;
  readonly floating?: boolean;
  readonly alwaysOnTop?: boolean;
  readonly floatingOrb?: boolean;
  readonly floatingOrbOverlay?: boolean;
  readonly aspectRatio?: number | null;
  readonly chromeHeight?: number;
  readonly physicalWidth?: number;
  readonly physicalHeight?: number;
  readonly recommendedLayout?: MacDisplayPaneLayoutPreset;
}

export interface MacWindowDisplayTransition {
  readonly nextCollapsed: boolean;
  readonly nextFullScreen: boolean;
  readonly fitToDisplay: boolean;
}

export function resolveMacDisplayWindowAction(
  current: { collapsed: boolean; fullScreen: boolean; floating?: boolean },
  action: MacWindowDisplayAction,
): MacWindowDisplayTransition {
  return evalNetworkWasm<{
    input: { current: { collapsed: boolean; fullScreen: boolean; floating?: boolean }; action: MacWindowDisplayAction };
  }, MacWindowDisplayTransition>('mac_mac_display_window_action', { input: { current, action } });
}

export function computeDisplayCollapsedPillBounds(workArea: MacDisplayRect): MacDisplayRect {
  return evalNetworkWasm<{ input: { workArea: MacDisplayRect } }, MacDisplayRect>(
    'mac_mac_display_collapsed_pill_bounds', { input: { workArea } },
  );
}

export {
  computeMacHalfScreenBounds,
  computeMacTargetAdaptiveWindowBounds,
  type MacWindowRect,
} from '@zterm/shared';
