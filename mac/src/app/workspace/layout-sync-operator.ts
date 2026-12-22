// @policy-table
import {
  extractCanonicalAppName,
  type Host,
  type SplitTreeNode,
  type WorkspacePane,
} from '@zterm/shared';
import {
  computeSyncedLayoutContentHash,
  computeSyncedLayoutSyncStatus,
  resolveHostForSyncedRef,
  toSyncedHostRef,
  type LocalSyncedLayoutBinding,
  type SyncedHostRef,
  type SyncedLayoutSyncStatus,
  type SyncedSplitTreeNode,
  type SyncedWindowGroup,
  type SyncedWindowGroupDraft,
  type SyncedWindowItem,
  type SyncedWindowTarget,
} from '@zterm/shared/workspace/synced-layout';
import {
  createConnectionTab,
  resolveTabTarget,
  type MacWorkbenchTab,
} from '../workbench';
import {
  arrangeMacAppTabForPresentation,
  type MacAppTab,
  type MacLayoutProfile,
} from './layout-profile-operator';

function hostToSyncedRef(host: Host): SyncedHostRef {
  return toSyncedHostRef({
    daemonHostId: host.daemonHostId,
    deviceId: host.relayDeviceId,
    hostname: host.bridgeHost,
    displayName: host.name,
  });
}

function tabToSyncedTarget(tab: MacWorkbenchTab, host: Host | null): SyncedWindowTarget | null {
return (tab.kind === 'empty') ? (() => { return null; })() : (tab.kind === 'remote-stream') ? (() => {
const rawTitle = (tab.remoteStreamSlot?.title || tab.title || '').trim();
return (rawTitle.startsWith('显示器')) ? (() => {
      return { kind: 'display', displayName: rawTitle };
    })() : (() => {
const splitParts = rawTitle.split(' · ');
const appName = (
      tab.remoteStreamAppName?.trim()
      || extractCanonicalAppName(splitParts[0] || tab.draftTarget?.name || 'Remote Window', tab.remoteStreamAppBundleId)
      || splitParts[0]
      || 'Remote Window'
    ).trim();
const windowTitle = splitParts.length > 1 ? splitParts.slice(1).join(' · ').trim() : undefined;
return {
      kind: 'window',
      ...(tab.remoteStreamAppBundleId?.trim() ? { appBundleId: tab.remoteStreamAppBundleId.trim() } : {}),
      appName,
      ...(windowTitle ? { windowTitle } : {}),
    };
})();
})() : (() => {
const sessionName = (tab.sessionName || tab.localSessionName || host?.sessionName || '').trim();
return {
    kind: 'terminal',
    ...(sessionName ? { sessionName } : {}),
    backend: host?.terminalBackend === 'herdr' ? 'herdr' : 'tmux',
  };
})();
}

function syncedHostGroupKey(host: SyncedHostRef): string {
  return host.daemonHostId?.trim()
    || host.deviceId?.trim()
    || host.hostname?.trim().toLowerCase()
    || '';
}

function serializePaneTreeToSynced(
  node: SplitTreeNode<MacWorkbenchTab> | undefined,
  paneToItemId: ReadonlyMap<string, string>,
): SyncedSplitTreeNode | undefined {
return (!node) ? (() => { return undefined; })() : (node.type === 'leaf') ? (() => {
    const itemId = paneToItemId.get(node.pane.id);
    return itemId ? { type: 'leaf', itemId } : undefined;
  })() : (() => {
const first = serializePaneTreeToSynced(node.first, paneToItemId);
const second = serializePaneTreeToSynced(node.second, paneToItemId);
return (!first || !second) ? (() => { return undefined; })() : (() => {
const ratio = Number.isFinite(node.ratio) ? Math.max(0.15, Math.min(0.85, node.ratio)) : 0.5;
return { type: 'split', direction: node.direction, ratio, first, second };
})();
})();
}

function materializeSyncedSplitTree(
  node: SyncedSplitTreeNode,
  paneByItemId: ReadonlyMap<string, WorkspacePane<MacWorkbenchTab>>,
  keyPrefix: string,
): SplitTreeNode<MacWorkbenchTab> | null {
return (node.type === 'leaf') ? (() => {
const pane = paneByItemId.get(node.itemId);
return (!pane) ? (() => { return null; })() : (() => {
return { id: `leaf-${pane.id}`, type: 'leaf', pane };
})();
})() : (() => {
const first = materializeSyncedSplitTree(node.first, paneByItemId, `${keyPrefix}l`);
const second = materializeSyncedSplitTree(node.second, paneByItemId, `${keyPrefix}r`);
return (!first || !second) ? (() => { return null; })() : (() => {
return {
    id: `${keyPrefix}-${node.direction}`,
    type: 'split',
    direction: node.direction,
    ratio: Math.max(0.15, Math.min(0.85, node.ratio)),
    first,
    second,
  };
})();
})();
}

export function macLayoutProfileToSyncedDraft(
  profile: MacLayoutProfile,
  hosts: readonly Host[],
): SyncedWindowGroupDraft {
const activeAppTab =
    profile.appTabs.find((tab) => tab.id === profile.activeAppTabId) ?? profile.appTabs[0];
return (!activeAppTab) ? (() => {
    throw new Error('当前布局为空，无法上传同步');
  })() : (() => {
const items: SyncedWindowItem[] = [];
const paneToItemId = new Map<string, string>();
let primaryItemId = '';
const panes = activeAppTab.workspace.panes;
__policyT2: for (const pane of panes) {
    const candidateTabs = pane.tabs.filter((t) => t.kind !== 'empty');
    for (let __policyOnce1 = (panes.length === 1 && candidateTabs.length > 1) ? 1 : 0; __policyOnce1-- > 0;) {
      __policyT1: for (const tab of candidateTabs) {
        for (let __policyOnce1 = (items.length >= 16) ? 1 : 0; __policyOnce1-- > 0;) { break __policyT1; }
        const resolved = resolveTabTarget(tab, hosts as Host[]);
        const hostEntity = hosts.find((h) => h.id === tab.persistedHostId) ?? null;
        const target = tabToSyncedTarget(tab, hostEntity);
        for (let __policyOnce2 = (!target) ? 1 : 0; __policyOnce2-- > 0;) { continue __policyT1; }
        const hostRef = hostEntity
          ? hostToSyncedRef(hostEntity)
          : toSyncedHostRef({
              daemonHostId: tab.kind === 'local-tmux' ? 'local-mac' : undefined,
              hostname: resolved?.bridgeHost || (tab.kind === 'local-tmux' ? 'localhost' : 'unknown'),
              displayName: resolved?.name || (tab.kind === 'local-tmux' ? 'Local Mac' : tab.title),
            });
        const id = tab.id || `item-${items.length + 1}`;
        const resolvedTarget = target!;
        items.push({ id, host: hostRef, target: resolvedTarget });
        ((pane.id === activeAppTab.workspace.activePaneId && tab.id === pane.activeTabId) ? (() => {
          primaryItemId = id;
        })() : undefined);
      }
      continue __policyT2;
    }

    for (let __policyOnce4 = (items.length >= 16) ? 1 : 0; __policyOnce4-- > 0;) { break __policyT2; }
    const activeTab =
      pane.tabs.find((tab) => tab.id === pane.activeTabId)
      ?? pane.tabs[0];
    for (let __policyOnce5 = (!activeTab) ? 1 : 0; __policyOnce5-- > 0;) { continue __policyT2; }
    const hostEntity = hosts.find((h) => h.id === activeTab.persistedHostId) ?? null;
    const resolved = resolveTabTarget(activeTab, hosts as Host[]);
    const target = tabToSyncedTarget(activeTab, hostEntity);
    for (let __policyOnce6 = (!target) ? 1 : 0; __policyOnce6-- > 0;) { continue __policyT2; }
    const hostRef = hostEntity
      ? hostToSyncedRef(hostEntity)
      : toSyncedHostRef({
          daemonHostId: activeTab.kind === 'local-tmux' ? 'local-mac' : undefined,
          hostname: resolved?.bridgeHost || (activeTab.kind === 'local-tmux' ? 'localhost' : 'unknown'),
          displayName: resolved?.name || (activeTab.kind === 'local-tmux' ? 'Local Mac' : activeTab.title),
        });
    const id = activeTab.id || pane.id || `item-${items.length + 1}`;
    const resolvedTarget = target!;
    items.push({ id, host: hostRef, target: resolvedTarget });
    paneToItemId.set(pane.id, id);
    ((pane.id === activeAppTab.workspace.activePaneId) ? (() => {
      primaryItemId = id;
    })() : undefined);
  }
return (items.length === 0) ? (() => {
    throw new Error('当前布局没有可同步的连接或窗口');
  })() : (() => {
const desktopSplitTree = activeAppTab.paneTreeRoot?.type === 'split' && paneToItemId.size >= 2
    ? serializePaneTreeToSynced(activeAppTab.paneTreeRoot, paneToItemId)
    : undefined;
return {
    name: profile.name.trim(),
    primaryItemId: primaryItemId || items[0]!.id,
    items,
    ...(desktopSplitTree ? { desktopSplitTree } : {}),
  };
})();
})();
}

export function syncedGroupToMacLayoutProfile(
  group: SyncedWindowGroup,
  hosts: readonly Host[],
  existingProfile?: MacLayoutProfile,
): MacLayoutProfile {
  const hostCandidates = hosts.map((host) => ({
    host,
    ...hostToSyncedRef(host),
  }));

  const windowGroupsByHostKey = new Map<string, SyncedWindowItem[]>();
  __policyT3: for (const item of group.items) {
    for (let __policyOnce8 = (item.target.kind !== 'window') ? 1 : 0; __policyOnce8-- > 0;) { continue __policyT3; }
    const hostKey = syncedHostGroupKey(item.host);
    for (let __policyOnce9 = (!hostKey) ? 1 : 0; __policyOnce9-- > 0;) { continue __policyT3; }
    const bucket = windowGroupsByHostKey.get(hostKey) ?? [];
    bucket.push(item);
    windowGroupsByHostKey.set(hostKey, bucket);
  }
  const primaryIdByHostKey = new Map<string, string>();
  __policyT4: for (const [hostKey, bucket] of windowGroupsByHostKey) {
    for (let __policyOnce10 = (bucket.length < 2) ? 1 : 0; __policyOnce10-- > 0;) { continue __policyT4; }
    const preferred = bucket.find((item) => item.id === group.primaryItemId) ?? bucket[0]!;
    primaryIdByHostKey.set(hostKey, preferred.id);
  }

  const paneByItemId = new Map<string, WorkspacePane<MacWorkbenchTab>>();
  const panes: WorkspacePane<MacWorkbenchTab>[] = group.items.map((item, idx) => {
    const matched = resolveHostForSyncedRef(item.host, hostCandidates)?.host;
    const fallbackHost = {
      name: item.host.displayName || item.host.hostname || '远程主机',
      bridgeHost: item.host.hostname || '',
      bridgePort: 3333,
      sessionName: item.target.kind === 'terminal' ? item.target.sessionName || 'main' : 'main',
      authType: 'password' as const,
      tags: [] as string[],
      pinned: false,
      ...(item.host.daemonHostId ? { daemonHostId: item.host.daemonHostId } : {}),
    };
    const targetKind = item.target.kind === 'terminal' ? 'connection' : 'remote-stream';
    const sessionName = item.target.kind === 'terminal'
      ? item.target.sessionName || matched?.sessionName || 'main'
      : matched?.sessionName || 'main';
    const title = item.target.kind === 'window'
      ? item.target.windowTitle && item.target.windowTitle !== item.target.appName
        ? `${item.target.appName} · ${item.target.windowTitle}`
        : item.target.appName
      : item.target.kind === 'display'
        ? item.target.displayName
        : `${matched?.name || item.host.displayName || item.host.hostname || 'Terminal'}${sessionName ? ` · ${sessionName}` : ''}`;

    const createdTab = createConnectionTab(
      {
        ...(matched ?? fallbackHost),
        sessionName,
      },
      matched?.id,
      targetKind,
    );
    const hostKey = syncedHostGroupKey(item.host);
    const groupedWindowItems = item.target.kind === 'window' && hostKey ? windowGroupsByHostKey.get(hostKey) : undefined;
    const groupedPrimaryId = hostKey ? primaryIdByHostKey.get(hostKey) : undefined;
    const isGroupedWindow = Boolean(groupedWindowItems && groupedWindowItems.length >= 2 && groupedPrimaryId);
    const isGroupedPrimary = isGroupedWindow && item.id === groupedPrimaryId;
    const tab: MacWorkbenchTab = {
      ...createdTab,
      id: item.id,
      title,
      ...(item.target.kind === 'window'
        ? {
            remoteStreamAppName: item.target.appName,
            ...(item.target.appBundleId ? { remoteStreamAppBundleId: item.target.appBundleId } : {}),
            ...(isGroupedWindow
              ? {
                  remoteStreamIsolation: 'merged' as const,
                  ...(isGroupedPrimary
                    ? {
                        remoteStreamSelectedApps: groupedWindowItems!.map((member) => ({
                          targetId: member.id,
                          ...(member.target.kind === 'window'
                            ? {
                                appName: member.target.appName,
                                ...(member.target.appBundleId ? { appBundleId: member.target.appBundleId } : {}),
                                title: member.target.windowTitle || member.target.appName,
                              }
                            : {}),
                        })),
                      }
                    : {
                        remoteStreamSourceKey: groupedPrimaryId,
                      }),
                }
              : {}),
          }
        : {}),
    };
    const paneId = `pane-${idx + 1}-${item.id}`;
    const pane: WorkspacePane<MacWorkbenchTab> = {
      id: paneId,
      size: 1 / group.items.length,
      tabs: [tab],
      activeTabId: tab.id,
    };
    paneByItemId.set(item.id, pane);
    return pane;
  });

  const primaryPane =
    panes.find((pane) => pane.activeTabId === group.primaryItemId)
    ?? panes[0]!;
  const presentation = existingProfile?.presentation ?? 'auto';
  const appTabId = existingProfile?.activeAppTabId || existingProfile?.appTabs[0]?.id || `apptab-${group.id}`;
  const rawAppTab: MacAppTab = {
    id: appTabId,
    title: group.name,
    customTitle: true,
    workspace: {
      panes,
      activePaneId: primaryPane.id,
    },
  };
  const restoredTree = presentation === 'auto' && group.desktopSplitTree
    ? materializeSyncedSplitTree(group.desktopSplitTree, paneByItemId, appTabId)
    : null;
  const arranged = restoredTree
    ? { ...rawAppTab, paneTreeRoot: restoredTree }
    : arrangeMacAppTabForPresentation(rawAppTab, presentation);
  const binding: LocalSyncedLayoutBinding = {
    cloudId: group.id,
    lastSyncedVersion: group.version,
    lastSyncedHash: group.contentHash,
    syncedAt: Date.now(),
  };

  return {
    id: existingProfile?.id || `profile-cloud-${group.id}`,
    name: group.name,
    updatedAt: Date.now(),
    isDefault: existingProfile?.isDefault ?? false,
    appTabs: [arranged],
    activeAppTabId: arranged.id,
    presentation,
    syncBinding: binding,
  };
}

export function getMacProfileSyncStatus(
  profile: MacLayoutProfile,
  hosts: readonly Host[],
  cloudLayouts: readonly SyncedWindowGroup[],
): { status: SyncedLayoutSyncStatus; cloud?: SyncedWindowGroup; error?: string } {
  const cloud =
    (profile.syncBinding?.cloudId
      ? cloudLayouts.find((item) => item.id === profile.syncBinding!.cloudId)
      : undefined)
    ?? cloudLayouts.find(
      (item) => item.name.trim().toLowerCase() === profile.name.trim().toLowerCase(),
    );

  try {
    const draft = macLayoutProfileToSyncedDraft(profile, hosts);
    const localHash = computeSyncedLayoutContentHash(draft);
    return {
      status: computeSyncedLayoutSyncStatus({
        localHash,
        binding: profile.syncBinding,
        cloud,
      }),
      cloud,
    };
  } catch (error) {
    return {
      status: cloud ? 'diverged' : 'local-only',
      cloud,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
