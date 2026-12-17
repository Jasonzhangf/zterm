// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { shouldAllowQuickBarShellPointerEvent } from './terminal-quickbar-shell-guards';
import {
  QUICKBAR_DRAFT_SYNC_CHIPS,
  QUICKBAR_FILE_ATTACH_CHIPS,
  QUICKBAR_ROW_LAYOUT_CHIPS,
  QUICKBAR_SHELL_SURFACE_CHIPS,
  QUICKBAR_SPLIT_TOOL_CHIPS,
  decideQuickbarDraftSyncPolicy,
  decideQuickbarFileAttachRoute,
  decideQuickbarRowLayoutPlan,
  decideQuickbarShellSurfaceState,
  decideQuickbarSplitToolPlan,
} from './terminal-quickbar-policy';

function makeElement(markup: string) {
  const host = document.createElement('div');
  host.innerHTML = markup.trim();
  return host.firstElementChild as HTMLElement;
}

describe('terminal-quickbar-shell-guards & 4-slot policy chips', () => {
  it('allows only quickbar-owned interactive targets through the shell guard', () => {
    expect(shouldAllowQuickBarShellPointerEvent(makeElement('<button>ok</button>'))).toBe(true);
    expect(shouldAllowQuickBarShellPointerEvent(makeElement('<input />'))).toBe(true);
    expect(shouldAllowQuickBarShellPointerEvent(makeElement('<label>ok</label>'))).toBe(true);
    expect(
      shouldAllowQuickBarShellPointerEvent(
        makeElement('<div data-quickbar-allow-pointer="true"></div>'),
      ),
    ).toBe(true);
    expect(shouldAllowQuickBarShellPointerEvent(makeElement('<div></div>'))).toBe(false);
  });

  it('swaps Cold Tables across all 5 quickbar 4-slot CompositeChips without changing chip code', () => {
    const surfaceHot = {
      remoteWindowMode: false,
      cornerDocked: false,
      shellMode: 'inline' as const,
      collapsed: false,
      floatingMenuOpen: false,
      editorOpen: false,
      shortcutEditorOpen: false,
    };
    expect(decideQuickbarShellSurfaceState(surfaceHot).mode).toBe('inline-expanded-rows');
    expect(
      QUICKBAR_SHELL_SURFACE_CHIPS.run(
        [{ remoteWindowMode: false, isInlineMode: true, shellCollapsed: false, floatingMenuOpen: false, mode: 'floating-or-overlay-suppressed', showInlineRows: false, showCollapsedReveal: false }],
        surfaceHot,
      ).showInlineRows,
    ).toBe(false);

    const draftHot = {
      previousSessionId: 's1',
      nextSessionId: 's1',
      quickInputFocused: true,
      quickInputDirty: true,
      nextPersistedValue: '',
      currentRefValue: 'ls',
    };
    expect(decideQuickbarDraftSyncPolicy(draftHot)).toBe('preserve-focused-dirty-draft');
    expect(
      QUICKBAR_DRAFT_SYNC_CHIPS.run(
        [{ sessionChanged: false, preserveDirtyFocusedDraft: true, persistedEqualsCurrentRef: undefined, action: 'reset-for-session-switch' }],
        draftHot,
      ),
    ).toBe('reset-for-session-switch');

    const splitHot = {
      cornerDocked: false,
      splitAvailable: true,
      splitVisible: false,
      currentSplitCount: 2,
      splitCountOptions: [2, 3],
    };
    expect(decideQuickbarSplitToolPlan(splitHot).mode).toBe('multi-count-pills');
    expect(
      QUICKBAR_SPLIT_TOOL_CHIPS.run(
        [{ cornerDocked: false, splitAvailable: true, hasCountOptions: true, mode: 'hidden-split-unavailable' }],
        splitHot,
      ).actions,
    ).toEqual([]);

    const attachHot = { hasFile: true, activeSessionId: 's1', pendingMode: 'attach' as const };
    expect(decideQuickbarFileAttachRoute(attachHot)).toBe('dispatch-standard-attach');
    expect(
      QUICKBAR_FILE_ATTACH_CHIPS.run(
        [{ hasFile: true, hasTargetSession: true, isDownloadsReveal: false, action: 'dispatch-downloads-reveal' }],
        attachHot,
      ),
    ).toBe('dispatch-downloads-reveal');

    const layoutHot = { landscape: true, cornerDocked: false };
    expect(decideQuickbarRowLayoutPlan(layoutHot).mode).toBe('landscape-merged-standard');
    expect(
      QUICKBAR_ROW_LAYOUT_CHIPS.run(
        [{ landscape: true, cornerDocked: false, mode: 'portrait-split-standard', useMergedTopScroll: false, showBothTopEditors: false, embedToolsInSecondRow: false, compactToolRow: false, hideTopKeyboard: true }],
        layoutHot,
      ).useMergedTopScroll,
    ).toBe(false);
  });
});
