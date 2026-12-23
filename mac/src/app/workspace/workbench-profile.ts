// @policy-table
import type { Host, SplitTreeNode } from '@zterm/shared';
import type { WorkspaceProfile, WorkspaceProfileLayout } from '@zterm/shared/workspace/workspace-profile';
import {
  createConnectionTab,
  createLocalTmuxTab,
  type MacWorkbenchState,
  type MacWorkbenchTab,
} from './workbench-model';
import type { MacPaneTreeNode, MacWorkspaceRecord } from './workspace-store';

function saveLayout(node: MacPaneTreeNode): WorkspaceProfileLayout {
return (node.type === 'leaf') ? (() => { return { type: 'pane', paneId: node.pane.id }; })() : (() => {
return {
    type: 'split',
    direction: node.direction,
    ratio: node.ratio,
    first: saveLayout(node.first),
    second: saveLayout(node.second),
  };
})();
}

export function exportMacWorkbenchProfile(record: MacWorkspaceRecord, hosts: readonly Host[]): WorkspaceProfile {
  return {
    kind: 'zterm.workspace-profile',
    schemaVersion: 2,
    activePaneId: record.activePaneId,
    layout: saveLayout(record.paneTreeRoot),
    panes: record.panes.map((pane) => ({
      id: pane.id,
      activeTabId: pane.activeTabId,
      tabs: pane.tabs.map((tab): WorkspaceProfile['panes'][number]['tabs'][number] => {
const { id, title } = tab;
return (tab.kind === 'empty') ? (() => { return { id, title, target: { type: 'empty' } }; })() : (tab.kind === 'local-tmux') ? (() => {
          return { id, title, target: { type: 'local-tmux', sessionName: tab.localSessionName ?? '' } };
        })() : (tab.kind === 'web') ? (() => {
          throw new Error(`“${title}”是浏览器标签，请使用 Mac 布局 Profile 保存。`);
        })() : (() => {
const host = hosts.find((candidate) => candidate.id === tab.serverId);
return (!host) ? (() => { throw new Error(`Save the host for “${title}” before saving this workspace.`); })() : (tab.kind === 'remote-stream') ? (() => {
          return { id, title, target: { type: 'remote-stream', hostId: host.id, sessionName: tab.sessionName ?? '' } };
        })() : (host.terminalBackend === 'herdr' || host.terminalBackend === 'rex') ? (() => {
          throw new Error(`“${title}” uses ${host.terminalBackend}, which the Mac shared workspace does not support.`);
        })() : (() => {
return {
          id,
          title,
          target: { type: 'remote-tui', hostId: host.id, sessionName: tab.sessionName ?? '', backend: host.terminalBackend },
        };
})();
})();
}),
    })),
  };
}

export async function restoreMacWorkbenchProfile(
  profile: WorkspaceProfile,
  hosts: readonly Host[],
  listLocalTmuxSessions: () => Promise<string[]>,
): Promise<MacWorkbenchState> {
  const usesLocalTmux = profile.panes.some((pane) => pane.tabs.some((tab) => tab.target.type === 'local-tmux'));
  const localSessions = usesLocalTmux ? new Set(await listLocalTmuxSessions()) : undefined;
  const panes = profile.panes.map((pane) => ({
    id: pane.id,
    size: 1 / profile.panes.length,
    activeTabId: pane.activeTabId,
    tabs: pane.tabs.map(({ id, title, target }): MacWorkbenchTab => {
return (target.type === 'empty') ? (() => { return { id, title, kind: 'empty' }; })() : (target.type === 'local-tmux') ? (() => {
return (!localSessions?.has(target.sessionName)) ? (() => {
          throw new Error(`Local tmux session “${target.sessionName}” is unavailable.`);
        })() : (() => {
return { ...createLocalTmuxTab(target.sessionName), id, title };
})();
})() : (() => {
const host = hosts.find((candidate) => candidate.id === target.hostId);
return (!host) ? (() => { throw new Error(`Add the saved host for “${title}” before restoring this workspace.`); })() : (target.type === 'remote-tui' && (target.backend === 'herdr' || host.terminalBackend === 'herdr' || host.terminalBackend === 'rex')) ? (() => {
        throw new Error(`“${title}” uses a terminal backend the Mac shared workspace cannot restore.`);
      })() : (() => {
return {
        ...createConnectionTab({ ...host, sessionName: target.sessionName }, host.id, target.type === 'remote-stream' ? 'remote-stream' : 'connection'),
        id,
        title,
      };
})();
})();
}),
  }));
  const panesById = new Map(panes.map((pane) => [pane.id, pane]));
  const restoreLayout = (node: WorkspaceProfileLayout, path: string): SplitTreeNode<MacWorkbenchTab> => {
return (node.type === 'pane') ? (() => {
      return { type: 'leaf', id: path, pane: panesById.get(node.paneId)! };
    })() : (() => {
return {
      type: 'split',
      id: path,
      direction: node.direction,
      ratio: node.ratio,
      first: restoreLayout(node.first, `${path}-1`),
      second: restoreLayout(node.second, `${path}-2`),
    };
})();
};
  return {
    workspace: { panes, activePaneId: profile.activePaneId },
    paneTreeRoot: restoreLayout(profile.layout, 'profile-root'),
    launcherOpen: false,
  };
}
