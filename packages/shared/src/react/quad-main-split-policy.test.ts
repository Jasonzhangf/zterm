import { describe, expect, it } from 'vitest';
import {
  applyQuadRailSelection,
  reconcileQuadMainPaneIds,
  resolveEffectiveQuadMainColumns,
  resolveQuadMainSplitCapacity,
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
});
