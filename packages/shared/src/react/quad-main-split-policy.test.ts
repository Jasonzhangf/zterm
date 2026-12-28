import { describe, expect, it } from 'vitest';
import {
  applyQuadRailSelection,
  demotePaneFromQuadMain,
  promotePaneToQuadMain,
  reconcileQuadMainPaneIds,
  reorderQuadPaneIds,
  resolveEffectiveQuadMainColumns,
  resolveHostStreamGroupSummary,
  resolveQuadMainSplitCapacity,
  resolveQuadPaneDisplayRole,
} from './quad-main-split-policy';

describe('quad-main-split-policy', () => {
  it('resolves 1/2/3-column capacity strictly for side-rail wide screens and supports table swaps', () => {
    expect(resolveQuadMainSplitCapacity({
      stageWidth: 1600,
      stageHeight: 1000,
      quadLayout: 'bottom',
      visibleSlotCount: 4,
    })).toEqual({ maxColumns: 1, defaultColumns: 1, showSelector: false });

    expect(resolveQuadMainSplitCapacity({
      stageWidth: 1600,
      stageHeight: 1000,
      quadLayout: 'left',
      visibleSlotCount: 1,
    })).toEqual({ maxColumns: 1, defaultColumns: 1, showSelector: false });

    expect(resolveQuadMainSplitCapacity({
      stageWidth: 1100,
      stageHeight: 700,
      quadLayout: 'left',
      visibleSlotCount: 4,
    })).toEqual({ maxColumns: 2, defaultColumns: 2, showSelector: true });

    expect(resolveQuadMainSplitCapacity({
      stageWidth: 1691,
      stageHeight: 1056,
      quadLayout: 'left',
      visibleSlotCount: 4,
    })).toEqual({ maxColumns: 3, defaultColumns: 2, showSelector: true });

    expect(resolveQuadMainSplitCapacity({
      stageWidth: 1691,
      stageHeight: 1056,
      quadLayout: 'right',
      visibleSlotCount: 2,
    })).toEqual({ maxColumns: 2, defaultColumns: 2, showSelector: true });

    // Table swap flips decision immediately without changing consumer code.
    expect(resolveQuadMainSplitCapacity(
      { stageWidth: 1691, stageHeight: 1056, quadLayout: 'left', visibleSlotCount: 4 },
      [{ sideRail: true, maxColumns: 1, defaultColumns: 1, showSelector: false }],
    )).toEqual({ maxColumns: 1, defaultColumns: 1, showSelector: false });
  });

  it('clamps desired column counts against screen capacity and visible slot count', () => {
    const cap3 = { maxColumns: 3 as const, defaultColumns: 2 as const, showSelector: true };
    expect(resolveEffectiveQuadMainColumns(undefined, cap3, 4)).toBe(2);
    expect(resolveEffectiveQuadMainColumns(3, cap3, 4)).toBe(3);
    expect(resolveEffectiveQuadMainColumns(3, cap3, 2)).toBe(2);
    expect(resolveEffectiveQuadMainColumns(1, cap3, 4)).toBe(1);
  });

  it('reconciles on-stage pane ids preserving valid selections and active focus', () => {
    expect(reconcileQuadMainPaneIds({
      currentIds: ['a', 'c'],
      visibleSlotIds: ['a', 'b', 'c', 'd'],
      activePaneId: 'c',
      columnCount: 2,
    })).toEqual(['a', 'c']);

    expect(reconcileQuadMainPaneIds({
      currentIds: ['a', 'b'],
      visibleSlotIds: ['a', 'b', 'c', 'd'],
      activePaneId: 'd',
      columnCount: 2,
    })).toEqual(['a', 'd']);

    expect(reconcileQuadMainPaneIds({
      currentIds: ['a', 'b'],
      visibleSlotIds: ['a', 'b', 'c', 'd'],
      activePaneId: 'b',
      columnCount: 3,
    })).toEqual(['a', 'b', 'c']);

    expect(reconcileQuadMainPaneIds({
      currentIds: ['a', 'b', 'c'],
      visibleSlotIds: ['a', 'b', 'c', 'd'],
      activePaneId: 'c',
      columnCount: 1,
    })).toEqual(['c']);

    // Initial empty currentIds must preserve natural left-slot order [p1, p2] when focusing p2.
    expect(reconcileQuadMainPaneIds({
      currentIds: [],
      visibleSlotIds: ['p1', 'p2', 'p3', 'p4'],
      activePaneId: 'p2',
      columnCount: 2,
    })).toEqual(['p1', 'p2']);

    // When activePaneId changes externally to a non-stage pane, replace the previously focused slot only.
    expect(reconcileQuadMainPaneIds({
      currentIds: ['p1', 'p2'],
      visibleSlotIds: ['p1', 'p2', 'p3', 'p4'],
      previousActivePaneId: 'p1',
      activePaneId: 'p3',
      columnCount: 2,
    })).toEqual(['p3', 'p2']);
  });

  it('keeps both left main panes strictly independent across focus taps and right-rail replacements', () => {
    // Start with [A, B], focus on A.
    let mainPaneIds: readonly string[] = ['A', 'B'];
    let activePaneId = 'A';

    // Tap B (secondary left pane): moves focus to B without swapping [A, B].
    let step = applyQuadRailSelection({ mainPaneIds, activePaneId, clickedPaneId: 'B' });
    expect(step).toEqual({ nextMainPaneIds: ['A', 'B'], nextActivePaneId: 'B', action: 'FOCUS_IN_PLACE' });
    mainPaneIds = step.nextMainPaneIds;
    activePaneId = step.nextActivePaneId;

    // Tap C (right rail): replaces focused B only; A remains untouched.
    step = applyQuadRailSelection({ mainPaneIds, activePaneId, clickedPaneId: 'C' });
    expect(step).toEqual({ nextMainPaneIds: ['A', 'C'], nextActivePaneId: 'C', action: 'REPLACE_FOCUSED_SLOT' });
    mainPaneIds = step.nextMainPaneIds;
    activePaneId = step.nextActivePaneId;

    // Tap A (primary left pane): moves focus to A without swapping [A, C].
    step = applyQuadRailSelection({ mainPaneIds, activePaneId, clickedPaneId: 'A' });
    expect(step).toEqual({ nextMainPaneIds: ['A', 'C'], nextActivePaneId: 'A', action: 'FOCUS_IN_PLACE' });
    mainPaneIds = step.nextMainPaneIds;
    activePaneId = step.nextActivePaneId;

    // Tap D (right rail): replaces focused A only; C remains untouched.
    step = applyQuadRailSelection({ mainPaneIds, activePaneId, clickedPaneId: 'D' });
    expect(step).toEqual({ nextMainPaneIds: ['D', 'C'], nextActivePaneId: 'D', action: 'REPLACE_FOCUSED_SLOT' });
  });

  it('applies right-rail click selection via table: focus in place or replace focused slot', () => {
    expect(applyQuadRailSelection({
      mainPaneIds: ['a', 'b'],
      activePaneId: 'a',
      clickedPaneId: 'b',
    })).toEqual({
      nextMainPaneIds: ['a', 'b'],
      nextActivePaneId: 'b',
      action: 'FOCUS_IN_PLACE',
    });

    expect(applyQuadRailSelection({
      mainPaneIds: ['a', 'b'],
      activePaneId: 'b',
      clickedPaneId: 'c',
    })).toEqual({
      nextMainPaneIds: ['a', 'c'],
      nextActivePaneId: 'c',
      action: 'REPLACE_FOCUSED_SLOT',
    });

    // Table swap overrides replace behavior.
    expect(applyQuadRailSelection(
      { mainPaneIds: ['a', 'b'], activePaneId: 'b', clickedPaneId: 'c' },
      [{ action: 'APPEND_FALLBACK' }],
    )).toEqual({
      nextMainPaneIds: ['c'],
      nextActivePaneId: 'c',
      action: 'APPEND_FALLBACK',
    });
  });

  it('promotes, demotes, reorders panes and labels main/rail display roles', () => {
    expect(promotePaneToQuadMain({ currentMainIds: ['a'], paneId: 'b', columnCount: 2 })).toEqual(['a', 'b']);
    expect(promotePaneToQuadMain({ currentMainIds: ['a', 'b'], paneId: 'c', columnCount: 2 })).toEqual(['a', 'c']);
    expect(promotePaneToQuadMain({ currentMainIds: ['a', 'b', 'c'], paneId: 'd', columnCount: 3, targetSlotIndex: 1 })).toEqual(['a', 'd', 'c']);
    expect(promotePaneToQuadMain({ currentMainIds: ['a', 'b'], paneId: 'a', columnCount: 2, targetSlotIndex: 1 })).toEqual(['b', 'a']);

    expect(demotePaneFromQuadMain({ currentMainIds: ['a', 'b'], visibleSlotIds: ['a', 'b', 'c'], paneId: 'a' })).toEqual(['b']);
    expect(demotePaneFromQuadMain({ currentMainIds: ['a'], visibleSlotIds: ['a', 'b'], paneId: 'a' })).toEqual(['b']);
    expect(demotePaneFromQuadMain({ currentMainIds: ['a'], visibleSlotIds: ['a'], paneId: 'a' })).toEqual(['a']);

    expect(reorderQuadPaneIds({ ids: ['a', 'b', 'c'], paneId: 'b', direction: 'up' })).toEqual(['b', 'a', 'c']);
    expect(reorderQuadPaneIds({ ids: ['a', 'b', 'c'], paneId: 'b', direction: 'down' })).toEqual(['a', 'c', 'b']);
    expect(reorderQuadPaneIds({ ids: ['a', 'b', 'c'], paneId: 'a', direction: 'up' })).toEqual(['a', 'b', 'c']);
    expect(reorderQuadPaneIds({ ids: ['a', 'b', 'c'], paneId: 'c', direction: 'down' })).toEqual(['a', 'b', 'c']);

    expect(resolveQuadPaneDisplayRole({ paneId: 'a', mainPaneIds: ['a', 'b', 'c'] })).toEqual({
      role: 'main',
      mainSlotNumber: 1,
      label: '主位 1（大窗）',
    });
    expect(resolveQuadPaneDisplayRole({ paneId: 'c', mainPaneIds: ['a', 'b', 'c'] })).toEqual({
      role: 'main',
      mainSlotNumber: 3,
      label: '主位 3（大窗）',
    });
    expect(resolveQuadPaneDisplayRole({ paneId: 'd', mainPaneIds: ['a', 'b', 'c'] })).toEqual({
      role: 'rail',
      mainSlotNumber: null,
      label: '侧栏小窗',
    });
  });

  it('computes host stream group summaries via declarative rules and supports table swaps', () => {
    expect(resolveHostStreamGroupSummary({
      streamCount: 6,
      mergedCount: 6,
      soloCount: 0,
      primaryCount: 2,
      secondaryCount: 4,
      effectiveAtlasMode: 'multi-primary-quarter',
    })).toMatchObject({ mode: 'merged-quarter', label: '合并同流 · 2大+4小' });

    expect(resolveHostStreamGroupSummary({
      streamCount: 6,
      mergedCount: 6,
      soloCount: 0,
      primaryCount: 2,
      secondaryCount: 4,
      effectiveAtlasMode: 'uniform-native',
    })).toMatchObject({ mode: 'merged-native', label: '局域网高清 · 6原画' });

    expect(resolveHostStreamGroupSummary({
      streamCount: 2,
      mergedCount: 0,
      soloCount: 2,
      primaryCount: 0,
      secondaryCount: 0,
      effectiveAtlasMode: 'multi-primary-quarter',
    })).toMatchObject({ mode: 'solo', label: '独立流' });

    expect(resolveHostStreamGroupSummary({
      streamCount: 1,
      mergedCount: 1,
      soloCount: 0,
      primaryCount: 1,
      secondaryCount: 0,
      effectiveAtlasMode: 'uniform-native',
    })).toMatchObject({ mode: 'single-stream', label: '独立流' });

    // Table swap flips summary mode without code changes
    expect(resolveHostStreamGroupSummary(
      {
        streamCount: 4,
        mergedCount: 4,
        soloCount: 0,
        primaryCount: 1,
        secondaryCount: 3,
        effectiveAtlasMode: 'multi-primary-quarter',
      },
      [{ mode: 'merged-native' }],
    )).toMatchObject({ mode: 'merged-native', label: '局域网高清 · 4原画' });
  });
});
