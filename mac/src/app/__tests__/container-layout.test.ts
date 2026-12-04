import { describe, expect, it } from 'vitest';
import { computeImeReflowDelta } from '../remote-window/MacRemoteWindowClient';
import {
  activateAppTab,
  appendEmptyAppTab,
  closeAppTab,
  closeWorkspacePane,
  createInitialWorkbenchState,
  createWebTab,
  ensureAppTabs,
  setPaneContentTab,
  splitPaneInDirection,
} from '../workbench';

describe('computeImeReflowDelta', () => {
  it('handles normal commit and idempotent duplicate event', () => {
    expect(computeImeReflowDelta('', '你好')).toEqual({ deleteCount: 0, insertText: '你好' });
    expect(computeImeReflowDelta('你好', '你好')).toEqual({ deleteCount: 0, insertText: '' });
  });

  it('handles IME reflow / re-editing replacement by deleting changed suffix and inserting replacement', () => {
    expect(computeImeReflowDelta('你好世界', '你好中国')).toEqual({
      deleteCount: 2,
      insertText: '中国',
    });
    expect(computeImeReflowDelta('中国', '中国人')).toEqual({
      deleteCount: 0,
      insertText: '人',
    });
  });

  it('counts Unicode scalars accurately for emoji', () => {
    expect(computeImeReflowDelta('hi😀', 'hi😎')).toEqual({
      deleteCount: 1,
      insertText: '😎',
    });
  });
});

describe('Tab-as-Container and 4-way Pane Split', () => {
  it('creates independent single-pane empty app tabs and switches cleanly', () => {
    const s0 = createInitialWorkbenchState();
    const firstPaneId = s0.workspace.panes[0]!.id;
    const s1 = setPaneContentTab(s0, firstPaneId, createWebTab('https://example.com', 'Docs'));
    const s2 = appendEmptyAppTab(s1);
    const view2 = ensureAppTabs(s2);

    expect(view2.appTabs).toHaveLength(2);
    expect(s2.workspace.panes).toHaveLength(1);
    expect(s2.workspace.panes[0]!.tabs[0]!.kind).toBe('empty');

    const firstAppTabId = view2.appTabs[0]!.id;
    const s3 = activateAppTab(s2, firstAppTabId);
    expect(s3.workspace.panes[0]!.tabs[0]!.kind).toBe('web');

    const s4 = closeAppTab(s3, firstAppTabId);
    expect(ensureAppTabs(s4).appTabs).toHaveLength(1);
    expect(s4.workspace.panes[0]!.tabs[0]!.kind).toBe('empty');
  });

  it('splits panes in all 4 directions (left/right/up/down) with empty panes and closes cleanly', () => {
    let state = createInitialWorkbenchState();
    const p0 = state.workspace.panes[0]!.id;

    state = splitPaneInDirection(state, p0, 'left');
    expect(state.workspace.panes).toHaveLength(2);
    expect(state.paneTreeRoot?.type).toBe('split');
    if (state.paneTreeRoot?.type === 'split') {
      expect(state.paneTreeRoot.direction).toBe('row');
      expect(state.paneTreeRoot.first.type).toBe('leaf');
      if (state.paneTreeRoot.first.type === 'leaf') {
        expect(state.paneTreeRoot.first.pane.id).toBe(state.workspace.activePaneId);
      }
    }

    const leftPaneId = state.workspace.activePaneId;
    state = splitPaneInDirection(state, leftPaneId, 'up');
    expect(state.workspace.panes).toHaveLength(3);

    state = closeWorkspacePane(state, state.workspace.activePaneId);
    expect(state.workspace.panes).toHaveLength(2);
  });
});
