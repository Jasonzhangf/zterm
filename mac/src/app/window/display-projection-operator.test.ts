import { describe, expect, it } from 'vitest';
import { createInitialWorkbenchState } from '../workspace/workbench-model';
import {
  applyInitialDisplayPaneLayout,
  buildMacDisplayProjectionPlan,
  computeDisplayCollapsedPillBounds,
  computeMacHalfScreenBounds,
  computeMacTargetAdaptiveWindowBounds,
  parseMacDisplayPaneLayoutPreset,
  recommendDisplayPaneLayout,
  resolveMacDisplayWindowAction,
  resolveProjectedDisplayWindowId,
  type MacLocalDisplayInfo,
} from './display-projection-operator';

const THREE_SCREEN_MBA: MacLocalDisplayInfo[] = [
  {
    displayId: 10,
    label: '内建显示器',
    isPrimary: true,
    isInternal: true,
    scaleFactor: 2,
    bounds: { x: 0, y: 0, width: 1470, height: 956 },
    workArea: { x: 0, y: 25, width: 1470, height: 870 },
    physicalWidth: 2560,
    physicalHeight: 1664,
    recommendedLayout: 'single',
  },
  {
    displayId: 20,
    label: '外接显示器 1',
    isPrimary: false,
    isInternal: false,
    scaleFactor: 2,
    bounds: { x: 1470, y: 0, width: 3008, height: 1692 },
    workArea: { x: 1470, y: 25, width: 3008, height: 1667 },
    physicalWidth: 6016,
    physicalHeight: 3384,
    recommendedLayout: 'split-horizontal',
  },
  {
    displayId: 30,
    label: '外接显示器 2',
    isPrimary: false,
    isInternal: false,
    scaleFactor: 2,
    bounds: { x: -1080, y: 0, width: 1080, height: 1920 },
    workArea: { x: -1080, y: 25, width: 1080, height: 1895 },
    physicalWidth: 2160,
    physicalHeight: 3840,
    recommendedLayout: 'split-vertical',
  },
];

describe('display-projection-operator', () => {
  it('recommends pane layout from resolution and orientation via table engine', () => {
    expect(recommendDisplayPaneLayout(THREE_SCREEN_MBA[0]!)).toBe('single');
    expect(recommendDisplayPaneLayout(THREE_SCREEN_MBA[1]!)).toBe('split-horizontal');
    expect(recommendDisplayPaneLayout(THREE_SCREEN_MBA[2]!)).toBe('split-vertical');
  });

  it('builds decoupled multi-screen projection entries for 3 MacBook Air displays', () => {
    const plan = buildMacDisplayProjectionPlan(THREE_SCREEN_MBA, [10, 20, 30], {
      20: 'grid-2x2',
    });
    expect(plan).toEqual([
      {
        displayId: 10,
        windowId: resolveProjectedDisplayWindowId(10),
        title: 'ZTerm · 内建显示器',
        bounds: THREE_SCREEN_MBA[0]!.workArea,
        layoutPreset: 'single',
      },
      {
        displayId: 20,
        windowId: resolveProjectedDisplayWindowId(20),
        title: 'ZTerm · 外接显示器 1',
        bounds: THREE_SCREEN_MBA[1]!.workArea,
        layoutPreset: 'grid-2x2',
      },
      {
        displayId: 30,
        windowId: resolveProjectedDisplayWindowId(30),
        title: 'ZTerm · 外接显示器 2',
        bounds: THREE_SCREEN_MBA[2]!.workArea,
        layoutPreset: 'split-vertical',
      },
    ]);
  });

  it('initializes decoupled per-display panes for single, 2-pane, and 2x2 grid presets', () => {
    const base = createInitialWorkbenchState();
    expect(applyInitialDisplayPaneLayout(base, 'single').workspace.panes).toHaveLength(1);
    expect(applyInitialDisplayPaneLayout(base, 'split-horizontal').workspace.panes).toHaveLength(2);
    expect(applyInitialDisplayPaneLayout(base, 'split-vertical').workspace.panes).toHaveLength(2);
    expect(applyInitialDisplayPaneLayout(base, 'grid-2x2').workspace.panes).toHaveLength(4);
    expect(parseMacDisplayPaneLayoutPreset('grid-2x2')).toBe('grid-2x2');
    expect(parseMacDisplayPaneLayoutPreset('unknown')).toBeNull();
  });

  it('computes collapsed pill bounds per screen and resolves collapse/fit/fullscreen transitions', () => {
    expect(computeDisplayCollapsedPillBounds(THREE_SCREEN_MBA[0]!.workArea)).toEqual({
      x: 1242,
      y: 37,
      width: 212,
      height: 44,
    });
    expect(computeDisplayCollapsedPillBounds(THREE_SCREEN_MBA[2]!.workArea)).toEqual({
      x: -228,
      y: 37,
      width: 212,
      height: 44,
    });

    expect(resolveMacDisplayWindowAction({ collapsed: false, fullScreen: false }, 'toggle-collapse')).toEqual({
      nextCollapsed: true,
      nextFullScreen: false,
      fitToDisplay: false,
    });
    expect(resolveMacDisplayWindowAction({ collapsed: true, fullScreen: false }, 'toggle-collapse')).toEqual({
      nextCollapsed: false,
      nextFullScreen: false,
      fitToDisplay: true,
    });
    expect(resolveMacDisplayWindowAction({ collapsed: false, fullScreen: false }, 'fit-display')).toEqual({
      nextCollapsed: false,
      nextFullScreen: false,
      fitToDisplay: true,
    });
    expect(resolveMacDisplayWindowAction({ collapsed: true, fullScreen: false }, 'toggle-fullscreen')).toEqual({
      nextCollapsed: false,
      nextFullScreen: true,
      fitToDisplay: true,
    });
    expect(resolveMacDisplayWindowAction({ collapsed: false, fullScreen: true }, 'toggle-fullscreen')).toEqual({
      nextCollapsed: false,
      nextFullScreen: false,
      fitToDisplay: true,
    });
  });

  it('computes left/right half-screen bounds and target-adaptive bounds without forcing fullscreen', () => {
    const workArea = { x: 0, y: 25, width: 1440, height: 875 };
    const left = computeMacHalfScreenBounds(workArea, 'left');
    const right = computeMacHalfScreenBounds(workArea, 'right');
    expect(left).toEqual({ x: 0, y: 25, width: 720, height: 875 });
    expect(right).toEqual({ x: 720, y: 25, width: 720, height: 875 });

    const singlePortrait = computeMacTargetAdaptiveWindowBounds({
      workArea,
      targetCount: 1,
      targetAspects: [0.56],
    });
    expect(singlePortrait.width).toBeLessThan(workArea.width * 0.6);
    expect(singlePortrait.height).toBeLessThanOrEqual(workArea.height);

    const twoLandscape = computeMacTargetAdaptiveWindowBounds({
      workArea,
      targetCount: 2,
      targetAspects: [1.6, 1.6],
    });
    expect(twoLandscape.width).toBeLessThanOrEqual(workArea.width);
    expect(twoLandscape.height).toBeLessThanOrEqual(workArea.height);
    expect(twoLandscape.width).toBeGreaterThanOrEqual(520);

    const cappedSingle = computeMacTargetAdaptiveWindowBounds({
      workArea: { x: 0, y: 25, width: 2560, height: 1415 },
      targetCount: 1,
      targetAspects: [960 / 720],
      targetNaturalSizes: [{ width: 960, height: 720 }],
    });
    expect(cappedSingle.width).toBe(960);
    expect(cappedSingle.height).toBe(720 + 68);
  });
});
