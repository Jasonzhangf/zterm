import { describe, expect, it } from 'vitest';
import { reconcileWorkspaceSplitTree } from './workspace-split-tree';
import type { AndroidWorkspaceState, WorkspaceBook, WorkspaceContent } from './types';
import {
  closeWorkspaceFloatingIfTarget,
  resolveModularWorkspaceMode,
  resolveModuleSwitchAction,
  resolveNeighborWorkspaceId,
  resolveWorkspaceGridPreset,
  resolveWorkspaceLayoutMode,
  resolveWorkspacePaneCellStyle,
  resolveWorkspacePaneTitle,
  resolveWorkspaceVisiblePanes,
  transitionModularFloating,
  type ModularFloatingState,
  type ModularFloatingTarget,
} from './modular-workspace-policy';

function layout(patch: Partial<AndroidWorkspaceState> = {}): AndroidWorkspaceState {
  return {
    panes: [
      { id: 'pane-a', size: 1, activeTabId: 'tab-a', tabs: [{ id: 'tab-a', sessionId: 's1' }] },
      { id: 'pane-b', size: 1, activeTabId: 'tab-b', tabs: [{ id: 'tab-b', sessionId: 's2' }] },
    ],
    activePaneId: 'pane-a',
    ...patch,
  };
}

function book(patch: Partial<WorkspaceBook> = {}): WorkspaceBook {
  const baseLayout = layout();
  return {
    version: 1,
    activeWorkspaceId: 'w1',
    autoRestore: true,
    pages: [
      { id: 'w1', title: '工作区 1', layout: baseLayout },
      { id: 'w2', title: '工作区 2', layout: baseLayout },
    ],
    ...patch,
  };
}

describe('modular workspace policy', () => {
  it('chooses workspace mode from tabs, multiple pages, or quad layout', () => {
    const active = book().pages[0]!;
    expect(resolveModularWorkspaceMode(book(), active)).toBe('workspace');
    const standardBook = book({ pages: [{ id: 'w1', title: '工作区 1', layout: { panes: [{ id: 'pane-empty', size: 1, activeTabId: '', tabs: [] }], activePaneId: 'pane-empty' } }] });
    expect(resolveModularWorkspaceMode(standardBook, standardBook.pages[0]!)).toBe('standard');
  });

  it('derives left/bottom/single presentation and pane order', () => {
    expect(resolveWorkspaceLayoutMode(layout({ quadLayout: 'left' }))).toBe('left');
    expect(resolveWorkspaceLayoutMode(layout({ quadLayout: 'bottom' }))).toBe('bottom');
    expect(resolveWorkspaceLayoutMode(layout())).toBe('single');
    expect(resolveWorkspaceVisiblePanes(layout(), null).map((p) => p.id)).toEqual(['pane-a']);
    expect(resolveWorkspaceVisiblePanes(layout({ quadLayout: 'left' }), null).map((p) => p.id)).toEqual(['pane-a', 'pane-b']);
    expect(resolveWorkspaceVisiblePanes(layout({ quadLayout: 'bottom' }), null).map((p) => p.id)).toEqual(['pane-b', 'pane-a']);
    expect(resolveWorkspacePaneCellStyle('left', 'pane-a', 'pane-a', 0, 2)).toEqual({ gridColumn: '1', gridRow: '1 / span 1' });
    expect(resolveWorkspacePaneCellStyle('bottom', 'pane-b', 'pane-a', 0, 2)).toEqual({ gridColumn: '1', gridRow: '1' });
  });

  it('transitions floating window and orb restore state', () => {
    const target: ModularFloatingTarget = { workspaceId: 'w1', paneId: 'pane-a', title: '终端一' };
    const initial: ModularFloatingState = { target: null, minimizedToOrb: false };
    const open = transitionModularFloating(initial, { type: 'toggle-floating', target });
    expect(open.state).toEqual({ target, minimizedToOrb: false });
    const minimized = transitionModularFloating(open.state, { type: 'minimize-to-orb', target, neighborWorkspaceId: 'w2' });
    expect(minimized.state).toEqual({ target, minimizedToOrb: true });
    expect(minimized.selectWorkspaceId).toBe('w2');
    const restored = transitionModularFloating(minimized.state, { type: 'restore' });
    expect(restored.state).toEqual({ target: null, minimizedToOrb: false });
    expect(restored.restoreTarget).toEqual(target);
    const closed = transitionModularFloating(open.state, { type: 'toggle-floating', target });
    expect(closed.state).toEqual({ target: null, minimizedToOrb: false });
    const closeOnOther = closeWorkspaceFloatingIfTarget(open.state, 'w2');
    expect(closeOnOther.state).toBe(open.state);
    const closeOnTarget = closeWorkspaceFloatingIfTarget(open.state, 'w1');
    expect(closeOnTarget.state.target).toBeNull();
  });

  it('resolves neighbor workspace and stream fallback picker', () => {
    expect(resolveNeighborWorkspaceId(book(), 'w1')).toBe('w2');
    expect(resolveNeighborWorkspaceId(book({ pages: [book().pages[0]!] }), 'w1')).toBeNull();
    const empty = resolveModuleSwitchAction('stream', { tuiSessionId: 's1', tuiHostId: 'h1', streamTarget: null, streamConnectionRef: 'h1' });
    expect(empty.action).toBe('picker');
    const target = resolveModuleSwitchAction('stream', {
      tuiSessionId: 's1', tuiHostId: 'h1', streamTarget: { targetWindowId: 'win-9', title: '编辑器', appName: 'Code' }, streamConnectionRef: 'h1',
    });
    expect(target.action).toBe('attach');
    expect(target.content).toMatchObject({ kind: 'stream', targetRef: 'win-9', title: '编辑器' });
  });

  it('maps grid preset single collapse and left expansion', () => {
    const expanded = layout({ quadLayout: 'left' });
    expect(resolveWorkspaceGridPreset(expanded, '1x1', reconcileWorkspaceSplitTree).panes).toHaveLength(1);
    expect(resolveWorkspaceGridPreset(layout(), '1+2', reconcileWorkspaceSplitTree).quadLayout).toBe('left');
    expect(resolveWorkspacePaneCellStyle('single', 'pane-a', 'pane-a', 0, 1)).toEqual({});
    const content: WorkspaceContent = { kind: 'tui', sessionId: 's1', connectionRef: 'h1' };
    expect(content.kind).toBe('tui');
  });

  it('uses app ownerName instead of raw window title for stream pane labels', () => {
    const streamWithOwner: WorkspaceContent = {
      kind: 'stream',
      connectionRef: 'h1',
      targetRef: 'app-window:1:2',
      ownerName: 'Google Chrome',
      title: 'Some Long Document Title - Profile 1',
    };
    expect(resolveWorkspacePaneTitle(streamWithOwner, new Map(), 'fallback')).toBe('Google Chrome');

    const streamWithoutOwner: WorkspaceContent = {
      kind: 'stream',
      connectionRef: 'h1',
      targetRef: 'app-window:1:3',
      title: 'Fallback Title',
    };
    expect(resolveWorkspacePaneTitle(streamWithoutOwner, new Map(), 'fallback')).toBe('Fallback Title');
  });
});
