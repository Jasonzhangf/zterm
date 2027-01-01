// @policy-table
import {
  extractCanonicalAppName,
  type Host,
  type SplitTreeNode,
  type WorkspacePane,
} from '@zterm/shared';
import { evalV3ChipCold } from '@zterm/shared/chips/v3-chip-wasm';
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

function evalWs<TRes>(req: Record<string, unknown>): TRes {
  return evalV3ChipCold<Record<string, unknown>, TRes>('mac_workspace_eval', req);
}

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

function clampSplitRatio(ratio: number): number {
  const req: Record<string, unknown> = { op: 'clamp-split-ratio', ratio: 0.5 };
  const set = Number.isFinite(ratio) && Object.assign(req, { ratio });
  void set;
  return evalWs<{ ratio: number }>(req).ratio;
}

function syncedHostGroupKey(host: SyncedHostRef): string {
  return evalWs<{ key: string }>({
    op: 'host-group-key',
    daemonHostId: host.daemonHostId?.trim() || '',
    deviceId: host.deviceId?.trim() || '',
    hostname: host.hostname?.trim() || '',
  }).key;
}

function remoteStreamTabToSyncedTarget(tab: MacWorkbenchTab): SyncedWindowTarget {
  const rawTitle = (tab.remoteStreamSlot?.title || tab.title || '').trim();
  const targetId = tab.remoteStreamTargetId?.trim() || '';
  const isDisplayTarget = resolveMacRemoteStreamSourceKind(tab) === 'fullscreen';
  const kind = evalWs<{ kind: string }>({
    op: 'classify-target-kind',
    isEmpty: false,
    isRemoteStream: true,
    isDisplayTarget,
  }).kind;
  const splitParts = rawTitle.split(' · ');
  const appName = (
    tab.remoteStreamAppName?.trim()
    || extractCanonicalAppName(splitParts[0] || tab.draftTarget?.name || 'Remote Window', tab.remoteStreamAppBundleId)
    || splitParts[0]
    || 'Remote Window'
  ).trim();
  const windowTitle = (splitParts.length > 1 && splitParts.slice(1).join(' · ').trim()) || '';
  const bundleId = tab.remoteStreamAppBundleId?.trim() || '';
  const isFullscreenApp = tab.remoteStreamMode === 'fullscreen-app';
  const displayTarget: SyncedWindowTarget = {
    kind: 'display',
    displayName: rawTitle || '显示器',
    ...((targetId && { targetId }) || {}),
  };
  const windowTarget: SyncedWindowTarget = {
    kind: 'window',
    ...((bundleId && { appBundleId: bundleId }) || {}),
    appName,
    ...((windowTitle && { windowTitle }) || {}),
    ...((targetId && { targetId }) || {}),
    ...((isFullscreenApp && { mode: 'fullscreen-app' as const }) || {}),
  };
  return (kind === 'remote-display' && displayTarget) || windowTarget;
}

function tabToSyncedTarget(tab: MacWorkbenchTab, host: Host | null): SyncedWindowTarget | null {
  const kind = evalWs<{ kind: string }>({
    op: 'classify-target-kind',
    isEmpty: tab.kind === 'empty',
    isRemoteStream: tab.kind === 'remote-stream',
    isDisplayTarget: false,
  }).kind;
  function buildTerminal(): SyncedWindowTarget {
    const sessionName = (tab.sessionName || tab.localSessionName || host?.sessionName || '').trim();
    const backend = evalWs<{ backend: 'herdr' | 'tmux' }>({
      op: 'terminal-backend',
      rawBackend: host?.terminalBackend || '',
    }).backend;
    return {
      kind: 'terminal',
      ...((sessionName && { sessionName }) || {}),
      backend,
    };
  }
  const streamTarget = (kind === 'remote-window' && remoteStreamTabToSyncedTarget(tab)) || null;
  const termTarget = (kind === 'terminal' && buildTerminal()) || null;
  return streamTarget || termTarget || null;
}

function serializePaneTreeToSynced(
  node: SplitTreeNode<MacWorkbenchTab> | undefined,
  paneToItemId: ReadonlyMap<string, string>,
): SyncedSplitTreeNode | undefined {
  function serializeSplit(splitNode: Extract<SplitTreeNode<MacWorkbenchTab>, { type: 'split' }>): SyncedSplitTreeNode | undefined {
    const first = serializePaneTreeToSynced(splitNode.first, paneToItemId);
    const second = serializePaneTreeToSynced(splitNode.second, paneToItemId);
    return (first && second && { type: 'split', direction: splitNode.direction, ratio: clampSplitRatio(splitNode.ratio), first, second }) || undefined;
  }
  const leafItemId = (node?.type === 'leaf' && paneToItemId.get(node.pane.id)) || '';
  const leafOut = (leafItemId && { type: 'leaf' as const, itemId: leafItemId }) || undefined;
  const splitOut = (node?.type === 'split' && serializeSplit(node)) || undefined;
  return leafOut || splitOut || undefined;
}

function materializeSyncedSplitTree(
  node: SyncedSplitTreeNode,
  paneByItemId: ReadonlyMap<string, WorkspacePane<MacWorkbenchTab>>,
  keyPrefix: string,
): SplitTreeNode<MacWorkbenchTab> | null {
  function buildSplit(splitNode: Extract<SyncedSplitTreeNode, { type: 'split' }>): SplitTreeNode<MacWorkbenchTab> | null {
    const first = materializeSyncedSplitTree(splitNode.first, paneByItemId, keyPrefix + 'l');
    const second = materializeSyncedSplitTree(splitNode.second, paneByItemId, keyPrefix + 'r');
    return (first && second && {
      id: keyPrefix + '-' + splitNode.direction,
      type: 'split',
      direction: splitNode.direction,
      ratio: clampSplitRatio(splitNode.ratio),
      first,
      second,
    }) || null;
  }
  const leafPane = (node.type === 'leaf' && paneByItemId.get(node.itemId)) || null;
  const leafOut = (leafPane && { id: 'leaf-' + leafPane.id, type: 'leaf' as const, pane: leafPane }) || null;
  const splitOut = (node.type === 'split' && buildSplit(node)) || null;
  return leafOut || splitOut || null;
}

export function macLayoutProfileToSyncedDraft(
  profile: MacLayoutProfile,
  hosts: readonly Host[],
): SyncedWindowGroupDraft {
  const emptyProfile = profile.appTabs.length === 0 && failSync('当前布局为空，无法上传同步');
  void emptyProfile;
  const items: SyncedWindowItem[] = [];
  const windows: SyncedLayoutTabWindow[] = [];
  const seenItemIds = new Set<string>();
  const activeAppTabId = profile.activeAppTabId || profile.appTabs[0]?.id;
  const state = { primaryItemId: '' };

  function visitAppTab(appTab: MacAppTab): void {
    function matchActivePane(found: WorkspacePane<MacWorkbenchTab> | null, pane: WorkspacePane<MacWorkbenchTab>) {
      return found || ((pane.id === appTab.workspace.activePaneId && pane) || null);
    }
    const appTabActivePane = appTab.workspace.panes.reduce(matchActivePane, null) ?? appTab.workspace.panes[0];
    const windowItemIds: string[] = [];
    const paneToItemId = new Map<string, string>();
    const winState = { activeItemId: '' };

    function visitPane(pane: WorkspacePane<MacWorkbenchTab>): void {
      function visitTab(tab: MacWorkbenchTab): void {
        const resolved = resolveTabTarget(tab, hosts as Host[]);
        function matchHost(found: Host | null, h: Host): Host | null {
          return found || ((h.id === tab.persistedHostId && h) || null);
        }
        const hostEntity = hosts.reduce(matchHost, null);
        const canAdd = tab.kind !== 'empty' && items.length < SYNCED_LAYOUT_MAX_ITEMS;
        const target = (canAdd && tabToSyncedTarget(tab, hostEntity)) || null;
        function pushItem(resolvedTarget: SyncedWindowTarget): void {
          const fallbackId = appTab.id + '-' + pane.id + '-' + String(items.length + 1);
          const baseId = (tab.id || fallbackId).trim();
          const id = evalWs<{ id: string }>({
            op: 'dedupe-item-id',
            baseId,
            fallbackId,
            seenIds: Array.from(seenItemIds),
            seqNum: items.length + 1,
          }).id;
          seenItemIds.add(id);
          const localHostRef = toSyncedHostRef({
            daemonHostId: (tab.kind === 'local-tmux' && 'local-mac') || undefined,
            hostname: resolved?.bridgeHost || (tab.kind === 'local-tmux' && 'localhost') || 'unknown',
            displayName: resolved?.name || (tab.kind === 'local-tmux' && 'Local Mac') || tab.title,
          });
          const hostRef = (hostEntity && hostToSyncedRef(hostEntity)) || localHostRef;
          items.push({ id, host: hostRef, target: resolvedTarget });
          windowItemIds.push(id);
          paneToItemId.set(pane.id, id);
          const isPaneActive = pane.id === appTabActivePane?.id && tab.id === appTabActivePane?.activeTabId;
          const setWinActive = isPaneActive && Object.assign(winState, { activeItemId: id });
          const setPrimary = appTab.id === activeAppTabId && isPaneActive && Object.assign(state, { primaryItemId: id });
          void setWinActive;
          void setPrimary;
        }
        const run = target && pushItem(target);
        void run;
      }
      pane.tabs.forEach(visitTab);
    }
    appTab.workspace.panes.forEach(visitPane);
    const hasSplit = windowItemIds.length > 1 && paneToItemId.size === windowItemIds.length;
    const desktopSplitTree = (hasSplit && serializePaneTreeToSynced(appTab.paneTreeRoot, paneToItemId)) || undefined;
    const trimmedTitle = appTab.title?.trim() || '';
    const append = windowItemIds.length > 0 && windows.push({
      id: appTab.id,
      ...((trimmedTitle && { title: trimmedTitle }) || {}),
      ...((appTab.floating === true && { floating: true }) || {}),
      itemIds: windowItemIds,
      ...((desktopSplitTree && { desktopSplitTree }) || {}),
      ...((winState.activeItemId && { activeItemId: winState.activeItemId }) || {}),
    });
    void append;
  }
  profile.appTabs.forEach(visitAppTab);
  const noItems = items.length === 0 && failSync('当前布局没有可同步的连接或窗口');
  void noItems;
  return {
    name: profile.name.trim(),
    primaryItemId: state.primaryItemId || items[0]!.id,
    items,
    windows,
  };
}

function toHostCandidate(host: Host) {
  return { host, ...hostToSyncedRef(host) };
}

function toItemEntry(item: SyncedWindowItem): [string, SyncedWindowItem] {
  return [item.id, item];
}

function formatSyncedTargetTitle(
  item: SyncedWindowItem,
  matchedName: string,
  sessionName: string,
): string {
  const win = item.target.kind === 'window' && item.target;
  const winTitle = win && ((win.windowTitle && win.windowTitle !== win.appName && `${win.appName} · ${win.windowTitle}`) || win.appName);
  const dispTitle = item.target.kind === 'display' && item.target.displayName;
  const termBase = matchedName || item.host.displayName || item.host.hostname || 'Terminal';
  const termTitle = `${termBase}${(sessionName && ` · ${sessionName}`) || ''}`;
  return winTitle || dispTitle || termTitle;
}

function toSelectedAppEntry(member: SyncedWindowItem) {
  const win = member.target.kind === 'window' && member.target;
  const targetId = (win && win.targetId?.trim()) || member.id;
  return {
    targetId,
    ...((win && {
      appName: win.appName,
      ...((win.appBundleId && { appBundleId: win.appBundleId }) || {}),
      title: win.windowTitle || win.appName,
    }) || {}),
  };
}

export function syncedGroupToMacLayoutProfile(
  group: SyncedWindowGroup,
  hosts: readonly Host[],
  existingProfile?: MacLayoutProfile,
): MacLayoutProfile {
  const hostCandidates = Array.from(hosts, toHostCandidate);
  const presentation = existingProfile?.presentation ?? 'auto';
  const itemsById = new Map(Array.from(group.items, toItemEntry));

  function buildPanes(paneItems: readonly SyncedWindowItem[], preferredPrimaryItemId: string) {
    const windowGroupsByHostKey = new Map<string, SyncedWindowItem[]>();
    function bucketItem(item: SyncedWindowItem): void {
      const eligible = item.target.kind === 'window' && item.target.mode !== 'fullscreen-app';
      const hostKey = (eligible && syncedHostGroupKey(item.host)) || '';
      const bucket = (hostKey && (windowGroupsByHostKey.get(hostKey) ?? [])) || null;
      const push = bucket && bucket.push(item);
      const put = bucket && windowGroupsByHostKey.set(hostKey, bucket);
      void push;
      void put;
    }
    paneItems.forEach(bucketItem);
    const primaryIdByHostKey = new Map<string, string>();
    function pickGroupPrimary(bucket: SyncedWindowItem[], hostKey: string): void {
      function matchPref(found: SyncedWindowItem | null, item: SyncedWindowItem) {
        return found || ((item.id === preferredPrimaryItemId && item) || null);
      }
      const preferred = bucket.reduce(matchPref, null) ?? bucket[0]!;
      const put = bucket.length >= 2 && primaryIdByHostKey.set(hostKey, preferred.id);
      void put;
    }
    windowGroupsByHostKey.forEach(pickGroupPrimary);

    const paneByItemId = new Map<string, WorkspacePane<MacWorkbenchTab>>();
    function toPane(item: SyncedWindowItem, idx: number): WorkspacePane<MacWorkbenchTab> {
      const matched = resolveHostForSyncedRef(item.host, hostCandidates)?.host;
      const fallbackHost = {
        name: item.host.displayName || item.host.hostname || '远程主机',
        bridgeHost: item.host.hostname || '',
        bridgePort: 3333,
        sessionName: (item.target.kind === 'terminal' && (item.target.sessionName || 'main')) || 'main',
        authType: 'password' as const,
        tags: [] as string[],
        pinned: false,
        ...((item.host.daemonHostId && { daemonHostId: item.host.daemonHostId }) || {}),
      };
      const targetKind = (item.target.kind === 'terminal' && 'connection') || 'remote-stream';
      const sessionName = (item.target.kind === 'terminal' && item.target.sessionName) || matched?.sessionName || 'main';
      const title = formatSyncedTargetTitle(item, matched?.name || '', sessionName);
      const createdTab = createConnectionTab({ ...(matched ?? fallbackHost), sessionName }, matched?.id, targetKind);
      const hostKey = syncedHostGroupKey(item.host);
      const groupedItems = (item.target.kind === 'window' && hostKey && windowGroupsByHostKey.get(hostKey)) || [];
      const groupedPrimaryId = (hostKey && primaryIdByHostKey.get(hostKey)) || '';
      const role = evalWs<{ role: string }>({
        op: 'decide-group-role',
        isWindowNonFullscreen: item.target.kind === 'window' && item.target.mode !== 'fullscreen-app',
        hasHostKey: Boolean(hostKey),
        groupSize: groupedItems.length,
        isPrimary: item.id === groupedPrimaryId,
      }).role;
      const isGroupedWindow = role === 'group-primary' || role === 'group-member';
      const isGroupedPrimary = role === 'group-primary';
      const windowTarget = (item.target.kind === 'window' && item.target) || null;
      const displayTarget = (item.target.kind === 'display' && item.target.displayName && item.target) || null;
      const windowExtras = (windowTarget && {
        remoteStreamSourceKind: (isGroupedWindow && ('group' as const)) || ('standalone' as const),
        remoteStreamAppName: windowTarget.appName,
        ...((windowTarget.appBundleId && { remoteStreamAppBundleId: windowTarget.appBundleId }) || {}),
        ...((windowTarget.targetId?.trim() && { remoteStreamTargetId: windowTarget.targetId.trim() }) || {}),
        ...((windowTarget.mode === 'fullscreen-app' && { remoteStreamMode: 'fullscreen-app' as const }) || {}),
        remoteStreamIsolation: (isGroupedWindow && ('merged' as const)) || ('standalone' as const),
        ...((isGroupedPrimary && { remoteStreamSelectedApps: Array.from(groupedItems, toSelectedAppEntry) }) || {}),
        ...((isGroupedWindow && !isGroupedPrimary && { remoteStreamSourceKey: groupedPrimaryId }) || {}),
      }) || {};
      const displayExtras = (displayTarget && {
        remoteStreamSourceKind: 'fullscreen' as const,
        remoteStreamMode: 'desktop' as const,
        remoteStreamTargetId: displayTarget.targetId?.trim() || `display:${displayTarget.displayName}`,
        remoteStreamIsolation: 'standalone' as const,
      }) || {};
      const tab: MacWorkbenchTab = { ...createdTab, id: item.id, title, ...windowExtras, ...displayExtras };
      const pane: WorkspacePane<MacWorkbenchTab> = {
        id: `pane-${idx + 1}-${item.id}`,
        size: 1 / paneItems.length,
        tabs: [tab],
        activeTabId: tab.id,
      };
      paneByItemId.set(item.id, pane);
      return pane;
    }
    const panes = Array.from(paneItems, toPane);
    function matchPrimaryPane(found: WorkspacePane<MacWorkbenchTab> | null, pane: WorkspacePane<MacWorkbenchTab>) {
      return found || ((pane.activeTabId === preferredPrimaryItemId && pane) || null);
    }
    return { panes, paneByItemId, primaryPane: panes.reduce(matchPrimaryPane, null) ?? panes[0]! };
  }

  function buildWindowedTab(window: SyncedLayoutTabWindow, idx: number) {
    function collectWindowItem(acc: SyncedWindowItem[], itemId: string): SyncedWindowItem[] {
      const item = itemsById.get(itemId);
      const push = item && acc.push(item);
      void push;
      return acc;
    }
    const windowItems = window.itemIds.reduce(collectWindowItem, []);
    const appTabId = window.id || `apptab-${group.id}-${idx + 1}`;
    const built = buildPanes(windowItems, window.activeItemId ?? group.primaryItemId);
    const rawAppTab: MacAppTab = {
      id: appTabId,
      title: window.title || group.name,
      customTitle: true,
      ...((window.floating === true && { floating: true }) || {}),
      workspace: { panes: built.panes, activePaneId: built.primaryPane.id },
    };
    const restoredTree = (presentation === 'auto' && window.desktopSplitTree && materializeSyncedSplitTree(window.desktopSplitTree, built.paneByItemId, appTabId)) || null;
    return {
      appTab: (restoredTree && { ...rawAppTab, paneTreeRoot: restoredTree }) || arrangeMacAppTabForPresentation(rawAppTab, presentation),
      paneByItemId: built.paneByItemId,
    };
  }

  function buildWindowedResult() {
    const windowed = Array.from(group.windows!, buildWindowedTab);
    function pickAppTab(entry: (typeof windowed)[number]) {
      return entry.appTab;
    }
    function matchPrimaryWin(found: (typeof windowed)[number] | null, entry: (typeof windowed)[number]) {
      return found || ((entry.paneByItemId.has(group.primaryItemId) && entry) || null);
    }
    const appTabs = Array.from(windowed, pickAppTab);
    const primaryWindow = windowed.reduce(matchPrimaryWin, null) ?? windowed[0];
    return { appTabs, activeAppTabId: primaryWindow?.appTab.id ?? appTabs[0]!.id };
  }

  function buildFlatResult() {
    const appTabId = existingProfile?.activeAppTabId || existingProfile?.appTabs[0]?.id || 'apptab-' + group.id;
    const builtPanes = buildPanes(group.items, group.primaryItemId);
    const rawAppTab: MacAppTab = {
      id: appTabId,
      title: group.name,
      customTitle: true,
      workspace: { panes: builtPanes.panes, activePaneId: builtPanes.primaryPane.id },
    };
    const restoredTree = (presentation === 'auto' && group.desktopSplitTree && materializeSyncedSplitTree(group.desktopSplitTree, builtPanes.paneByItemId, appTabId)) || null;
    const arranged = (restoredTree && { ...rawAppTab, paneTreeRoot: restoredTree }) || arrangeMacAppTabForPresentation(rawAppTab, presentation);
    return { appTabs: [arranged], activeAppTabId: arranged.id };
  }

  const hasWindows = Boolean(group.windows && group.windows.length > 0);
  const built = (hasWindows && buildWindowedResult()) || buildFlatResult();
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
  const targetCloudId = profile.syncBinding?.cloudId || '';
  const targetName = profile.name.trim().toLowerCase();
  function matchById(found: SyncedWindowGroup | null, item: SyncedWindowGroup) {
    return found || ((targetCloudId && item.id === targetCloudId && item) || null);
  }
  function matchByName(found: SyncedWindowGroup | null, item: SyncedWindowGroup) {
    return found || ((item.name.trim().toLowerCase() === targetName && item) || null);
  }
  const cloud = cloudLayouts.reduce(matchById, null) ?? cloudLayouts.reduce(matchByName, null) ?? undefined;
  try {
    const draft = macLayoutProfileToSyncedDraft(profile, hosts);
    const stripped = (cloud?.schemaVersion === 1 && { ...draft, windows: undefined }) || draft;
    const localHash = computeSyncedLayoutContentHash(stripped);
    return {
      status: computeSyncedLayoutSyncStatus({ localHash, binding: profile.syncBinding, cloud }),
      cloud,
    };
  } catch (error) {
    const status = evalWs<{ status: SyncedLayoutSyncStatus }>({
      op: 'sync-status-fallback',
      hasCloud: Boolean(cloud),
    }).status;
    return {
      status,
      cloud,
      error: (error instanceof Error && error.message) || String(error),
    };
  }
}
