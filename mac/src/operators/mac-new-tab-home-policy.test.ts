import { describe, expect, it } from 'vitest';
import type { Host } from '@zterm/shared';
import { createInitialWorkbenchState } from '../app/workbench';
import {
  buildMultiPaneSplitTree,
  materializeMultiPaneBatchInWorkbench,
  resolveMacNewTabLayout,
  type MacNewTabBatchItem,
} from './mac-new-tab-home-policy';

function makeHost(id: string, name: string): Host {
  return {
    id,
    name,
    bridgeHost: '100.64.0.10',
    bridgePort: 3333,
    sessionName: 'main',
    authType: 'password',
    tags: [],
    pinned: false,
  };
}

describe('mac-new-tab-home-policy', () => {
  it('selects wide, medium, and narrow adaptive layouts from container width', () => {
    expect(resolveMacNewTabLayout(1280)).toEqual({
      mode: 'wide',
      hostColumns: 2,
      cloudColumns: 1,
      splitTwoColumn: true,
    });
    expect(resolveMacNewTabLayout(760)).toEqual({
      mode: 'medium',
      hostColumns: 2,
      cloudColumns: 2,
      splitTwoColumn: false,
    });
    expect(resolveMacNewTabLayout(420)).toEqual({
      mode: 'narrow',
      hostColumns: 1,
      cloudColumns: 1,
      splitTwoColumn: false,
    });
  });

  it('materializes multiple selected items into split panes in one atomic step', () => {
    const base = createInitialWorkbenchState();
    const items: MacNewTabBatchItem[] = [
      { key: 'tui:h1:main', kind: 'tui', label: 'Mac · main', host: makeHost('h1', 'Mac'), sessionName: 'main' },
      { key: 'local:1', kind: 'local-shell', label: '本地终端', sessionName: 'local-a' },
      { key: 'web:local', kind: 'web', label: 'Web', url: 'https://example.com' },
    ];
    const next = materializeMultiPaneBatchInWorkbench(base, items, {
      preset: 'auto',
      containerIsPortrait: false,
    });

    expect(next.workspace.panes).toHaveLength(3);
    expect(next.workspace.panes[0]!.tabs[0]!.kind).toBe('connection');
    expect(next.workspace.panes[1]!.tabs[0]!.kind).toBe('local-tmux');
    expect(next.workspace.panes[2]!.tabs[0]!.kind).toBe('web');
    expect(next.paneTreeRoot?.type).toBe('split');
    expect(next.launcherOpen).toBe(false);
    expect(next.appTabs?.[0]?.title).toContain('3 个窗格');
  });

  it('builds horizontal/vertical split trees matching preset and container orientation', () => {
    const panes = [
      { id: 'p1', tabs: [{ id: 't1', kind: 'local-tmux' as const, title: 'A' }], activeTabId: 't1' },
      { id: 'p2', tabs: [{ id: 't2', kind: 'web' as const, title: 'B' }], activeTabId: 't2' },
    ];
    const autoLandscape = buildMultiPaneSplitTree(panes, 'auto', false);
    expect(autoLandscape?.type === 'split' && autoLandscape.direction).toBe('row');

    const autoPortrait = buildMultiPaneSplitTree(panes, 'auto', true);
    expect(autoPortrait?.type === 'split' && autoPortrait.direction).toBe('column');

    const forcedVertical = buildMultiPaneSplitTree(panes, 'vertical', false);
    expect(forcedVertical?.type === 'split' && forcedVertical.direction).toBe('column');

    const forcedHorizontal = buildMultiPaneSplitTree(panes, 'horizontal', true);
    expect(forcedHorizontal?.type === 'split' && forcedHorizontal.direction).toBe('row');
  });
});
