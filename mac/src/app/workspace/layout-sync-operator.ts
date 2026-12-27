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
  SYNCED_LAYOUT_MAX_ITEMS,
  type LocalSyncedLayoutBinding,
  type SyncedHostRef,
  type SyncedLayoutSyncStatus,
  type SyncedLayoutTabWindow,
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
import { resolveMacRemoteStreamSourceKind } from '../../operators/mac-source-policy';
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

function failSync(message: string): never {
  throw new Error(message);
}

function remoteStreamTabToSyncedTarget(tab: MacWorkbenchTab): SyncedWindowTarget {
  const rawTitle = (tab.remoteStreamSlot?.title || tab.title || '').trim();
  const targetId = tab.remoteStreamTargetId?.trim() || '';
  const isDisplayTarget = resolveMacRemoteStreamSourceKind(tab) === 'fullscreen';
  const splitParts = rawTitle.split(' · ');
  const appName = (
    tab.remoteStreamAppName?.trim()
    || extractCanonicalAppName(splitParts[0] || tab.draftTarget?.name || 'Remote Window', tab.remoteStreamAppBundleId)
    || splitParts[0]
    || 'Remote Window'
  ).trim();
  const windowTitle = splitParts.length > 1 ? splitParts.slice(1).join(' · ').trim() : undefined;
  const mode = tab.remoteStreamMode === 'fullscreen-app' ? 'fullscreen-app' as const : undefined;
  return isDisplayTarget
    ? { kind: 'display', displayName: rawTitle || '显示器', ...(targetId ? { targetId } : {}) }
    : {
        kind: 'window',
        ...(tab.remoteStreamAppBundleId?.trim() ? { appBundleId: tab.remoteStreamAppBundleId.trim() } : {}),
        appName,
        ...(windowTitle ? { windowTitle } : {}),
        ...(targetId ? { targetId } : {}),
        ...(mode ? { mode } : {}),
      };
}

function tabToSyncedTarget(tab: MacWorkbenchTab, host: Host | null): SyncedWindowTarget | null {
  const terminalTarget = (): SyncedWindowTarget => {
    const sessionName = (tab.sessionName || tab.localSessionName || host?.sessionName || '').trim();
    return {
      kind: 'terminal',
      ...(sessionName ? { sessionName } : {}),
      backend: host?.terminalBackend === 'herdr' ? 'herdr' : 'tmux',
    };
  };
  return tab.kind === 'empty'
    ? null
    : tab.kind === 'remote-stream'
      ? remoteStreamTabToSyncedTarget(tab)
      : terminalTarget();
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
  const serializeSplit = (splitNode: Extract<SplitTreeNode<MacWorkbenchTab>, { type: 'split' }>): SyncedSplitTreeNode | undefined => {
    const first = serializePaneTreeToSynced(splitNode.first, paneToItemId);
    const second = serializePaneTreeToSynced(splitNode.second, paneToItemId);
    const ratio = Number.isFinite(splitNode.ratio) ? Math.max(0.15, Math.min(0.85, splitNode.ratio)) : 0.5;
    return first && second ? { type: 'split', direction: splitNode.direction, ratio, first, second } : undefined;
  };
  const leafItemId = node?.type === 'leaf' ? paneToItemId.get(node.pane.id) : undefined;
  return !node
    ? undefined
    : node.type === 'leaf'
      ? (leafItemId ? { type: 'leaf', itemId: leafItemId } : undefined)
      : serializeSplit(node);
}

function materializeSyncedSplitTree(
  node: SyncedSplitTreeNode,
  paneByItemId: ReadonlyMap<string, WorkspacePane<MacWorkbenchTab>>,
  keyPrefix: string,
): SplitTreeNode<MacWorkbenchTab> | null {
  const buildSplit = (splitNode: Extract<SyncedSplitTreeNode, { type: 'split' }>): SplitTreeNode<MacWorkbenchTab> | null => {
    const first = materializeSyncedSplitTree(splitNode.first, paneByItemId, keyPrefix + 'l');
    const second = materializeSyncedSplitTree(splitNode.second, paneByItemId, keyPrefix + 'r');
    return first && second
      ? {
          id: keyPrefix + '-' + splitNode.direction,
          type: 'split',
          direction: splitNode.direction,
          ratio: Math.max(0.15, Math.min(0.85, splitNode.ratio)),
          first,
          second,
        }
      : null;
  };
  const leafPane = node.type === 'leaf' ? paneByItemId.get(node.itemId) : undefined;
  return node.type === 'leaf'
    ? (leafPane ? { id: 'leaf-' + leafPane.id, type: 'leaf', pane: leafPane } : null)
    : buildSplit(node);
}

export function macLayoutProfileToSyncedDraft(
  profile: MacLayoutProfile,
  hosts: readonly Host[],
): SyncedWindowGroupDraft {
  const assertNonEmpty = profile.appTabs.length > 0 ? () => undefined : () => failSync('当前布局为空，无法上传同步');
  assertNonEmpty();
  const items: SyncedWindowItem[] = [];
  const windows: SyncedLayoutTabWindow[] = [];
  const seenItemIds = new Set<string>();
  const activeAppTabId = profile.activeAppTabId || profile.appTabs[0]?.id;
  let primaryItemId = '';
  profile.appTabs.forEach((appTab) => {
    const appTabActivePane = appTab.workspace.panes.find((pane) => pane.id === appTab.workspace.activePaneId)
      ?? appTab.workspace.panes[0];
    const windowItemIds: string[] = [];
    const paneToItemId = new Map<string, string>();
    let windowActiveItemId: string | undefined;
    appTab.workspace.panes.forEach((pane) => {
      pane.tabs
        .filter((tab) => tab.kind !== 'empty')
        .forEach((tab) => {
          const resolved = resolveTabTarget(tab, hosts as Host[]);
          const hostEntity = hosts.find((h) => h.id === tab.persistedHostId) ?? null;
          const target = items.length < SYNCED_LAYOUT_MAX_ITEMS ? tabToSyncedTarget(tab, hostEntity) : null;
          const pushItem = (resolvedTarget: SyncedWindowTarget) => {
            const baseId = (tab.id || appTab.id + '-' + pane.id + '-' + String(items.length + 1)).trim();
            const id = seenItemIds.has(baseId) ? baseId + '-' + String(items.length + 1) : baseId;
            seenItemIds.add(id);
            const hostRef = hostEntity
              ? hostToSyncedRef(hostEntity)
              : toSyncedHostRef({
                  daemonHostId: tab.kind === 'local-tmux' ? 'local-mac' : undefined,
                  hostname: resolved?.bridgeHost || (tab.kind === 'local-tmux' ? 'localhost' : 'unknown'),
                  displayName: resolved?.name || (tab.kind === 'local-tmux' ? 'Local Mac' : tab.title),
                });
            items.push({ id, host: hostRef, target: resolvedTarget });
            windowItemIds.push(id);
            paneToItemId.set(pane.id, id);
            const isPaneActive = pane.id === appTabActivePane?.id && tab.id === appTabActivePane?.activeTabId;
            windowActiveItemId = isPaneActive ? id : windowActiveItemId;
            primaryItemId = appTab.id === activeAppTabId && isPaneActive ? id : primaryItemId;
          };
          const step = target ? () => pushItem(target) : () => undefined;
          step();
        });
    });
    const desktopSplitTree = windowItemIds.length > 1 && paneToItemId.size === windowItemIds.length
      ? serializePaneTreeToSynced(appTab.paneTreeRoot, paneToItemId)
      : undefined;
    const appendWindow = windowItemIds.length > 0
      ? () => windows.push({
          id: appTab.id,
          ...(appTab.title?.trim() ? { title: appTab.title.trim() } : {}),
          ...(appTab.floating === true ? { floating: true } : {}),
          itemIds: windowItemIds,
          ...(desktopSplitTree ? { desktopSplitTree } : {}),
          ...(windowActiveItemId ? { activeItemId: windowActiveItemId } : {}),
        })
      : () => undefined;
    appendWindow();
  });
  return items.length > 0
    ? { name: profile.name.trim(), primaryItemId: primaryItemId || items[0]!.id, items, windows }
    : failSync('当前布局没有可同步的连接或窗口');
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
  const presentation = existingProfile?.presentation ?? 'auto';
  const itemsById = new Map(group.items.map((item) => [item.id, item]));

  const buildPanes = (
    paneItems: readonly SyncedWindowItem[],
    preferredPrimaryItemId: string,
  ): {
    panes: WorkspacePane<MacWorkbenchTab>[];
    paneByItemId: Map<string, WorkspacePane<MacWorkbenchTab>>;
    primaryPane: WorkspacePane<MacWorkbenchTab>;
  } => {
    const windowGroupsByHostKey = new Map<string, SyncedWindowItem[]>();
    paneItems.forEach((item) => {
      (item.target.kind !== 'window' || item.target.mode === 'fullscreen-app') ? undefined : (() => {
        const hostKey = syncedHostGroupKey(item.host);
        (!hostKey) ? undefined : (() => {
          const bucket = windowGroupsByHostKey.get(hostKey) ?? [];
          bucket.push(item);
          windowGroupsByHostKey.set(hostKey, bucket);
        })();
      })();
    });
    const primaryIdByHostKey = new Map<string, string>();
    windowGroupsByHostKey.forEach((bucket, hostKey) => {
      (bucket.length < 2) ? undefined : (() => {
        const preferred = bucket.find((item) => item.id === preferredPrimaryItemId) ?? bucket[0]!;
        primaryIdByHostKey.set(hostKey, preferred.id);
      })();
    });

    const paneByItemId = new Map<string, WorkspacePane<MacWorkbenchTab>>();
    const panes: WorkspacePane<MacWorkbenchTab>[] = paneItems.map((item, idx) => {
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
      const displayName = item.target.kind === 'display' ? item.target.displayName : '';
      const isDisplayTarget = Boolean(displayName);
      const displayTargetId = isDisplayTarget
        ? (item.target.kind === 'display' ? item.target.targetId?.trim() || `display:${displayName}` : `display:${displayName}`)
        : undefined;
      const windowTarget = item.target.kind === 'window' ? item.target : undefined;
      const tab: MacWorkbenchTab = {
        ...createdTab,
        id: item.id,
        title,
        ...(windowTarget
          ? {
              remoteStreamSourceKind: isGroupedWindow ? 'group' as const : 'standalone' as const,
              remoteStreamAppName: windowTarget.appName,
              ...(windowTarget.appBundleId ? { remoteStreamAppBundleId: windowTarget.appBundleId } : {}),
              ...(windowTarget.targetId?.trim() ? { remoteStreamTargetId: windowTarget.targetId.trim() } : {}),
              ...(windowTarget.mode === 'fullscreen-app' ? { remoteStreamMode: 'fullscreen-app' as const } : {}),
              remoteStreamIsolation: isGroupedWindow ? 'merged' as const : 'standalone' as const,
              ...(isGroupedWindow
                ? (isGroupedPrimary
                    ? {
                        remoteStreamSelectedApps: groupedWindowItems!.map((member) => ({
                          targetId: member.target.kind === 'window' && member.target.targetId?.trim()
                            ? member.target.targetId.trim()
                            : member.id,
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
                      })
                : {}),
            }
          : isDisplayTarget
            ? {
                remoteStreamSourceKind: 'fullscreen' as const,
                remoteStreamMode: 'desktop' as const,
                remoteStreamTargetId: displayTargetId,
                remoteStreamIsolation: 'standalone' as const,
              }
            : {}),
      };
      const paneId = `pane-${idx + 1}-${item.id}`;
      const pane: WorkspacePane<MacWorkbenchTab> = {
        id: paneId,
        size: 1 / paneItems.length,
        tabs: [tab],
        activeTabId: tab.id,
      };
      paneByItemId.set(item.id, pane);
      return pane;
    });
    const primaryPane = panes.find((pane) => pane.activeTabId === preferredPrimaryItemId) ?? panes[0]!;
    return { panes, paneByItemId, primaryPane };
  };

  const buildWindowedTab = (
    window: SyncedLayoutTabWindow,
    idx: number,
  ): { appTab: MacAppTab; paneByItemId: Map<string, WorkspacePane<MacWorkbenchTab>> } => {
    const windowItems = window.itemIds
      .map((itemId) => itemsById.get(itemId))
      .filter((item): item is SyncedWindowItem => Boolean(item));
    const appTabId = window.id || `apptab-${group.id}-${idx + 1}`;
    const preferredPrimaryItemId = window.activeItemId ?? group.primaryItemId;
    const built = buildPanes(windowItems, preferredPrimaryItemId);
    const rawAppTab: MacAppTab = {
      id: appTabId,
      title: window.title || group.name,
      customTitle: true,
      ...(window.floating === true ? { floating: true } : {}),
      workspace: {
        panes: built.panes,
        activePaneId: built.primaryPane.id,
      },
    };
    const restoredTree = presentation === 'auto' && window.desktopSplitTree
      ? materializeSyncedSplitTree(window.desktopSplitTree, built.paneByItemId, appTabId)
      : null;
    return {
      appTab: restoredTree ? { ...rawAppTab, paneTreeRoot: restoredTree } : arrangeMacAppTabForPresentation(rawAppTab, presentation),
      paneByItemId: built.paneByItemId,
    };
  };

  const buildWindowedResult = () => {
    const windowed = group.windows!.map((window, idx) => buildWindowedTab(window, idx));
    const appTabs = windowed.map(({ appTab }) => appTab);
    const primaryWindow = windowed.find(({ paneByItemId }) => paneByItemId.has(group.primaryItemId)) ?? windowed[0];
    return { appTabs, activeAppTabId: primaryWindow?.appTab.id ?? appTabs[0]!.id };
  };
  const buildFlatResult = () => {
    const appTabId = existingProfile?.activeAppTabId || existingProfile?.appTabs[0]?.id || 'apptab-' + group.id;
    const builtPanes = buildPanes(group.items, group.primaryItemId);
    const rawAppTab: MacAppTab = {
      id: appTabId,
      title: group.name,
      customTitle: true,
      workspace: {
        panes: builtPanes.panes,
        activePaneId: builtPanes.primaryPane.id,
      },
    };
    const restoredTree = presentation === 'auto' && group.desktopSplitTree
      ? materializeSyncedSplitTree(group.desktopSplitTree, builtPanes.paneByItemId, appTabId)
      : null;
    const arranged = restoredTree
      ? { ...rawAppTab, paneTreeRoot: restoredTree }
      : arrangeMacAppTabForPresentation(rawAppTab, presentation);
    return { appTabs: [arranged], activeAppTabId: arranged.id };
  };
  const built = group.windows && group.windows.length > 0 ? buildWindowedResult() : buildFlatResult();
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
    appTabs: built.appTabs,
    activeAppTabId: built.activeAppTabId,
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
    const localHash = computeSyncedLayoutContentHash(
      cloud?.schemaVersion === 1 ? { ...draft, windows: undefined } : draft,
    );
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
