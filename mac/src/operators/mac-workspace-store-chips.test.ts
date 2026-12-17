import { describe, expect, it } from 'vitest';
import {
  MAC_WORKSPACE_STORE_TAB_CLOSE_CHIPS,
  MAC_WORKSPACE_STORE_TAB_CLOSE_TABLE,
  MAC_WORKSPACE_TAB_CREATION_CHIPS,
  MAC_WORKSPACE_TAB_CREATION_TABLE,
  MAC_WORKSPACE_TAB_OPEN_CHIPS,
  MAC_WORKSPACE_TAB_OPEN_TABLE,
  MAC_WORKSPACE_TREE_UPGRADE_CHIPS,
  MAC_WORKSPACE_TREE_UPGRADE_TABLE,
  type MacWorkspaceStoreTabCloseRow,
  type MacWorkspaceTabCreationRow,
  type MacWorkspaceTabOpenRow,
  type MacWorkspaceTreeUpgradeRow,
} from './mac-workspace-store-chips';
import {
  closeMacWorkspaceTab,
  createInitialMacWorkspaceRecord,
  createLocalTmuxMacTab,
  createRemoteMacTab,
  openMacWorkspaceTab,
  splitMacWorkspacePane,
} from '../app/workspace/workspace-store';

describe('Wave 17D: mac-workspace-store-chips Chip Spec 4-slot Cold-Table circuits', () => {
  it('freezes all 4 @table:decisions Cold Tables and exposes 2-stage Pure chip graphs', () => {
    for (const table of [
      MAC_WORKSPACE_TREE_UPGRADE_TABLE,
      MAC_WORKSPACE_TAB_CREATION_TABLE,
      MAC_WORKSPACE_TAB_OPEN_TABLE,
      MAC_WORKSPACE_STORE_TAB_CLOSE_TABLE,
    ]) {
      expect(Object.isFrozen(table)).toBe(true);
    }

    for (const circuit of [
      MAC_WORKSPACE_TREE_UPGRADE_CHIPS,
      MAC_WORKSPACE_TAB_CREATION_CHIPS,
      MAC_WORKSPACE_TAB_OPEN_CHIPS,
      MAC_WORKSPACE_STORE_TAB_CLOSE_CHIPS,
    ]) {
      const inspected = circuit.inspect();
      expect(inspected.execution).toHaveLength(2);
      expect(inspected.execution.every((stage) => stage.effect === 'Pure')).toBe(true);
    }
  });

  it('proves Cold-Table swap control on MAC_WORKSPACE_TREE_UPGRADE_CHIPS without code change', () => {
    const hotInput = {
      paneCount: 2,
      hasPreviousTree: true,
      previousTreeLeafIdsMatchPanes: true,
      hasPreviousLastSplit: true,
      previousLastSplitNewPanePresent: true,
      hasActivePaneIdOverride: false,
      workspaceActivePanePresent: true,
    };
    expect(
      MAC_WORKSPACE_TREE_UPGRADE_CHIPS.run(
        MAC_WORKSPACE_TREE_UPGRADE_TABLE,
        hotInput,
      ),
    ).toEqual({
      treeResolution: 'reuse-previous-tree',
      retainLastSplitBreadcrumb: true,
      activePaneSource: 'workspace-active',
    });

    const forceRebuildTable: readonly MacWorkspaceTreeUpgradeRow[] = Object.freeze(
      MAC_WORKSPACE_TREE_UPGRADE_TABLE.map((row): MacWorkspaceTreeUpgradeRow =>
        row.treeResolution === 'reuse-previous-tree'
          ? { ...row, treeResolution: 'rebuild-from-flat-panes' }
          : row,
      ),
    );
    expect(
      MAC_WORKSPACE_TREE_UPGRADE_CHIPS.run(forceRebuildTable, hotInput)
        .treeResolution,
    ).toBe('rebuild-from-flat-panes');
  });

  it('proves Cold-Table swap control on MAC_WORKSPACE_TAB_CREATION_CHIPS and end-to-end tab builders', () => {
    const hotInput = {
      mode: 'remote' as const,
      requestedRemoteKind: null,
      trimmedTitleLength: 0,
      trimmedSessionNameLength: 0,
      trimmedServerIdLength: 0,
    };
    expect(
      MAC_WORKSPACE_TAB_CREATION_CHIPS.run(
        MAC_WORKSPACE_TAB_CREATION_TABLE,
        hotInput,
      ),
    ).toEqual({
      resolvedKind: 'remote',
      titleSource: 'default-fallback',
      defaultFallbackTitle: 'Remote session',
    });

    const customFallbackTable: readonly MacWorkspaceTabCreationRow[] =
      Object.freeze(
        MAC_WORKSPACE_TAB_CREATION_TABLE.map(
          (row): MacWorkspaceTabCreationRow =>
            row.mode === 'remote' && row.titleSource === 'default-fallback'
              ? { ...row, defaultFallbackTitle: 'Custom Remote Shell' }
              : row,
        ),
      );
    expect(
      MAC_WORKSPACE_TAB_CREATION_CHIPS.run(customFallbackTable, hotInput)
        .defaultFallbackTitle,
    ).toBe('Custom Remote Shell');

    const remoteTab = createRemoteMacTab({
      serverId: 'srv-1',
      sessionName: '',
      kind: 'remote-stream',
    });
    expect(remoteTab.kind).toBe('remote-stream');
    expect(remoteTab.title).toBe('srv-1');

    const localTab = createLocalTmuxMacTab({ sessionName: '' });
    expect(localTab.kind).toBe('local-tmux');
    expect(localTab.title).toBe('Local tmux');
  });

  it('proves Cold-Table swap control on MAC_WORKSPACE_TAB_OPEN_CHIPS and MAC_WORKSPACE_STORE_TAB_CLOSE_CHIPS', () => {
    const openInput = {
      requestedPaneFound: true,
      workspacePaneCount: 1,
      appendRequested: false,
      targetPaneTabCount: 1,
      firstTabKind: 'empty',
    };
    expect(
      MAC_WORKSPACE_TAB_OPEN_CHIPS.run(MAC_WORKSPACE_TAB_OPEN_TABLE, openInput),
    ).toEqual({
      paneSource: 'requested-pane',
      openAction: 'replace-single-empty-tab',
    });

    const forceAppendTable: readonly MacWorkspaceTabOpenRow[] = Object.freeze(
      MAC_WORKSPACE_TAB_OPEN_TABLE.map((row): MacWorkspaceTabOpenRow =>
        row.openAction === 'replace-single-empty-tab'
          ? { ...row, openAction: 'append-tab' }
          : row,
      ),
    );
    expect(
      MAC_WORKSPACE_TAB_OPEN_CHIPS.run(forceAppendTable, openInput).openAction,
    ).toBe('append-tab');

    const closeInput = {
      paneFound: true,
      paneTabCount: 1,
      workspacePaneCount: 2,
      closingActiveTab: true,
    };
    expect(
      MAC_WORKSPACE_STORE_TAB_CLOSE_CHIPS.run(
        MAC_WORKSPACE_STORE_TAB_CLOSE_TABLE,
        closeInput,
      ),
    ).toBe('remove-pane-and-collapse-split');

    const swappedCloseTable: readonly MacWorkspaceStoreTabCloseRow[] =
      Object.freeze(
        MAC_WORKSPACE_STORE_TAB_CLOSE_TABLE.map(
          (row): MacWorkspaceStoreTabCloseRow =>
            row.closeAction === 'remove-pane-and-collapse-split'
              ? { ...row, closeAction: 'reset-last-pane-to-empty' }
              : row,
        ),
      );
    expect(
      MAC_WORKSPACE_STORE_TAB_CLOSE_CHIPS.run(swappedCloseTable, closeInput),
    ).toBe('reset-last-pane-to-empty');

    // End-to-end workspace store integration check
    let workspace = createInitialMacWorkspaceRecord({
      windowId: 'win-wave17',
      updatedAt: 1000,
    });
    const tabA = createRemoteMacTab({
      id: 'tab-a',
      serverId: 'srv-main',
      sessionName: 'dev',
    });
    workspace = openMacWorkspaceTab(workspace, tabA, { updatedAt: 1001 });
    expect(workspace.panes[0]?.tabs.map((t) => t.id)).toEqual(['tab-a']);

    const tabB = createLocalTmuxMacTab({
      id: 'tab-b',
      sessionName: 'ops',
    });
    workspace = splitMacWorkspacePane(workspace, {
      direction: 'right',
      initialTab: tabB,
      updatedAt: 1002,
    });
    expect(workspace.panes).toHaveLength(2);

    workspace = closeMacWorkspaceTab(workspace, 'tab-b', 1003);
    expect(workspace.panes).toHaveLength(1);
    expect(workspace.panes[0]?.tabs.map((t) => t.id)).toEqual(['tab-a']);
  });
});
