import { evaluateFrameDispatchTable, type FrameDispatchRow } from '@zterm/shared';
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

type DisplayShape = 'portrait' | 'wide' | 'standard';

// @table:decisions object=MacDisplayProjection module=display_projection
const DISPLAY_LAYOUT_RECOMMENDATION_RULES = Object.freeze([
  { on: 'portrait', handle: () => 'split-vertical' as const },
  { on: 'wide', handle: () => 'split-horizontal' as const },
  { on: 'standard', handle: () => 'single' as const },
]) satisfies readonly FrameDispatchRow<{ type: DisplayShape }, undefined, MacDisplayPaneLayoutPreset>[];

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
  switch (raw?.trim()) {
    case 'single':
    case 'split-horizontal':
    case 'split-vertical':
    case 'grid-2x2':
      return raw.trim() as MacDisplayPaneLayoutPreset;
    default:
      return null;
  }
}

export function recommendDisplayPaneLayout(
  display: Pick<MacLocalDisplayInfo, 'workArea' | 'physicalWidth' | 'physicalHeight'>,
): MacDisplayPaneLayoutPreset {
  const { workArea, physicalWidth, physicalHeight } = display;
  const shape: DisplayShape =
    workArea.height > workArea.width || physicalHeight > physicalWidth
      ? 'portrait'
      : workArea.width >= 2560 || (physicalWidth >= 3440 && workArea.width >= 1920)
        ? 'wide'
        : 'standard';
  const result = evaluateFrameDispatchTable(DISPLAY_LAYOUT_RECOMMENDATION_RULES, { type: shape });
  return result || 'single';
}

export function resolveProjectedDisplayWindowId(displayId: number): string {
  return `display-proj-${Math.trunc(displayId)}`;
}

export function buildMacDisplayProjectionPlan(
  displays: readonly MacLocalDisplayInfo[],
  selectedDisplayIds: readonly number[],
  layoutOverrides: Readonly<Record<number, MacDisplayPaneLayoutPreset | undefined>> = {},
): MacDisplayProjectionPlanEntry[] {
  const wanted = new Set(selectedDisplayIds);
  const out: MacDisplayProjectionPlanEntry[] = [];
  for (const display of displays) {
    if (!wanted.has(display.displayId)) {
      continue;
    }
    const layoutPreset =
      layoutOverrides[display.displayId]
      ?? display.recommendedLayout
      ?? recommendDisplayPaneLayout(display);
    out.push({
      displayId: display.displayId,
      windowId: display.projectedWindowId || resolveProjectedDisplayWindowId(display.displayId),
      title: `ZTerm · ${display.label}`,
      bounds: { ...display.workArea },
      layoutPreset,
    });
  }
  return out;
}

export function applyInitialDisplayPaneLayout(
  workbench: MacWorkbenchState,
  preset: MacDisplayPaneLayoutPreset,
): MacWorkbenchState {
  if (preset === 'single' || workbench.workspace.panes.length !== 1) {
    return workbench;
  }
  const firstPaneId = workbench.workspace.panes[0]!.id;
  if (preset === 'split-horizontal') {
    return splitPaneInDirection(workbench, firstPaneId, 'right');
  }
  if (preset === 'split-vertical') {
    return splitPaneInDirection(workbench, firstPaneId, 'down');
  }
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

type CanonicalWindowDisplayAction =
  | 'collapse'
  | 'expand'
  | 'fit-display'
  | 'enter-fullscreen'
  | 'exit-fullscreen'
  | 'enter-floating'
  | 'exit-floating';

// @table:decisions object=MacDisplayProjection module=display_projection
const WINDOW_ACTION_TRANSITION_RULES = Object.freeze([
  {
    on: 'collapse',
    handle: () => ({ nextCollapsed: true, nextFullScreen: false, fitToDisplay: false }),
  },
  {
    on: 'expand',
    handle: () => ({ nextCollapsed: false, nextFullScreen: false, fitToDisplay: true }),
  },
  {
    on: 'fit-display',
    handle: () => ({ nextCollapsed: false, nextFullScreen: false, fitToDisplay: true }),
  },
  {
    on: 'enter-fullscreen',
    handle: (ctx: { collapsed: boolean }) => ({
      nextCollapsed: false,
      nextFullScreen: true,
      fitToDisplay: ctx.collapsed,
    }),
  },
  {
    on: 'exit-fullscreen',
    handle: () => ({ nextCollapsed: false, nextFullScreen: false, fitToDisplay: true }),
  },
  {
    on: 'enter-floating',
    handle: () => ({ nextCollapsed: false, nextFullScreen: false, fitToDisplay: false }),
  },
  {
    on: 'exit-floating',
    handle: () => ({ nextCollapsed: false, nextFullScreen: false, fitToDisplay: false }),
  },
]) satisfies readonly FrameDispatchRow<
  { type: CanonicalWindowDisplayAction; collapsed: boolean },
  undefined,
  MacWindowDisplayTransition
>[];

export function resolveMacDisplayWindowAction(
  current: { collapsed: boolean; fullScreen: boolean; floating?: boolean },
  action: MacWindowDisplayAction,
): MacWindowDisplayTransition {
  const canonical: CanonicalWindowDisplayAction =
    action === 'toggle-collapse'
      ? (current.collapsed ? 'expand' : 'collapse')
      : action === 'toggle-fullscreen'
        ? (current.fullScreen ? 'exit-fullscreen' : 'enter-fullscreen')
        : action === 'toggle-floating'
          ? (current.floating ? 'exit-floating' : 'enter-floating')
          : action;
  return (
    evaluateFrameDispatchTable(WINDOW_ACTION_TRANSITION_RULES, {
      type: canonical,
      collapsed: current.collapsed,
    }) || {
      nextCollapsed: current.collapsed,
      nextFullScreen: current.fullScreen,
      fitToDisplay: false,
    }
  );
}

export function computeDisplayCollapsedPillBounds(workArea: MacDisplayRect): MacDisplayRect {
  const width = Math.min(212, Math.max(180, Math.round(workArea.width)));
  return {
    x: Math.round(workArea.x + Math.max(0, workArea.width - width - 16)),
    y: Math.round(workArea.y + 12),
    width,
    height: 44,
  };
}
