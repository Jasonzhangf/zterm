// @policy-table
import {
  computeSyncedLayoutContentHash,
  computeSyncedLayoutSyncStatus,
  resolveHostForSyncedRef,
  toSyncedHostRef,
  type LocalSyncedLayoutBinding,
  type SyncedHostRef,
  type SyncedLayoutSyncStatus,
  type SyncedWindowGroup,
  type SyncedWindowGroupDraft,
  type SyncedWindowItem,
  type SyncedWindowTarget,
} from '@zterm/shared/workspace/synced-layout';
import type {
  AndroidWorkspacePane,
  AndroidWorkspaceState,
  Host,
} from './types';
import { extractCanonicalAppName } from '@zterm/shared';
import { resolveWorkspaceHostByConnectionRef } from './workspace-persistence';

function hostToSyncedRef(host: Host): SyncedHostRef {
  return toSyncedHostRef({
    daemonHostId: host.daemonHostId || host.relayHostId,
    deviceId: host.relayDeviceId,
    hostname: host.bridgeHost || host.tailscaleHost || host.ipv4Host || host.ipv6Host || host.id,
    displayName: host.name,
  });
}

function findHostByConnectionRef(hosts: readonly Host[], connectionRef: string): Host | undefined {
  return resolveWorkspaceHostByConnectionRef(hosts, connectionRef);
}

export function androidLayoutToSyncedDraft(
  name: string,
  layout: AndroidWorkspaceState,
  hosts: readonly Host[],
): SyncedWindowGroupDraft {
const items: SyncedWindowItem[] = [];
let primaryItemId = '';
__policyT1: for (const pane of layout.panes) {
    for (let __policyOnce1 = (items.length >= 16) ? 1 : 0; __policyOnce1-- > 0;) { break __policyT1; }
    const tab = pane.tabs.find((t) => t.id === pane.activeTabId) ?? pane.tabs[0];
    for (let __policyOnce2 = (!tab) ? 1 : 0; __policyOnce2-- > 0;) { continue __policyT1; }

    const content = tab.content;
    const hostEntity = content?.connectionRef
      ? findHostByConnectionRef(hosts, content.connectionRef)
      : undefined;

    const hostRef = hostEntity
      ? hostToSyncedRef(hostEntity)
      : toSyncedHostRef({
          daemonHostId: content?.connectionRef || tab.sessionId || 'local',
          displayName: content?.connectionRef || 'Host',
        });

    let target: SyncedWindowTarget;
    ((!content || content.kind === 'tui') ? (() => {
      target = {
        kind: 'terminal',
        sessionName: (content?.kind === 'tui' ? content.sessionId : undefined) || tab.sessionId || hostEntity?.sessionName || 'main',
        backend: hostEntity?.terminalBackend === 'herdr' ? 'herdr' : 'tmux',
      };
    })() : (() => { ((/^(?:app-window:0:display:|display:)/.test(content.targetRef)) ? (() => {
      target = {
        kind: 'display',
        displayName: content.targetRef,
        targetId: content.targetRef,
      };
    })() : (() => {
      const appName = extractCanonicalAppName(
        content.ownerName || content.title || content.targetRef,
        content.appBundleId,
      ) || (content.ownerName || content.title || content.targetRef || 'Window').trim();
      const windowTitle =
        content.title && content.title.trim() !== appName ? content.title.trim() : undefined;
      target = {
        kind: 'window',
        ...(content.appBundleId?.trim() ? { appBundleId: content.appBundleId.trim() } : {}),
        appName,
        ...(windowTitle ? { windowTitle } : {}),
      };
    })()); })());

    const itemId = tab.id || pane.id || `item-${items.length + 1}`;
    items.push({
      id: itemId,
      host: hostRef,
      target,
    });
    ((pane.id === layout.activePaneId) ? (() => {
      primaryItemId = itemId;
    })() : undefined);
  }
return (items.length === 0) ? (() => {
    throw new Error('当前布局没有任何可同步的窗口或终端');
  })() : (() => {
return {
    name: name.trim(),
    primaryItemId: primaryItemId || items[0]!.id,
    items,
  };
})();
}

export function syncedGroupToAndroidLayout(
  group: SyncedWindowGroup,
  hosts: readonly Host[],
): AndroidWorkspaceState {
const hostCandidates = hosts.map((host) => ({
    host,
    ...hostToSyncedRef(host),
  }));
const usedTargetKeys = new Set<string>();
const panes: AndroidWorkspacePane[] = group.items.map((item, idx) => {
const matched = resolveHostForSyncedRef(item.host, hostCandidates)?.host
  ?? resolveWorkspaceHostByConnectionRef(
    hosts,
    item.host.daemonHostId || item.host.deviceId || item.host.hostname,
  );
const connectionRef =
      matched?.id
      || item.host.daemonHostId
      || item.host.deviceId
      || item.host.hostname
      || `remote-${idx + 1}`;
const paneId = `pane-${idx + 1}-${item.id}`;
const tabId = item.id;
return (item.target.kind === 'terminal') ? (() => {
      const sessionName = item.target.sessionName || matched?.sessionName || 'main';
      return {
        id: paneId,
        size: 1,
        activeTabId: tabId,
        tabs: [
          {
            id: tabId,
            sessionId: sessionName,
            content: {
              kind: 'tui',
              sessionId: sessionName,
              connectionRef,
            },
          },
        ],
      };
    })() : (() => {
const displayTargetRef = item.target.kind === 'display'
      ? (item.target.targetId
          || (/^(?:app-window:0:display:|display:)/.test(item.target.displayName)
            ? item.target.displayName
            : `display:${item.target.displayName}`))
      : '';
let baseTargetRef =
      item.target.kind === 'display'
        ? displayTargetRef
        : item.target.appBundleId
          ? `app:${item.target.appBundleId}:${item.target.windowTitle || item.target.appName}`
          : `win:${item.target.appName}:${item.target.windowTitle || item.id}`;
const uniqueKey = `${connectionRef}::${baseTargetRef}`;
((usedTargetKeys.has(uniqueKey)) ? (() => {
      baseTargetRef = `${baseTargetRef}#${item.id}`;
    })() : undefined);
usedTargetKeys.add(`${connectionRef}::${baseTargetRef}`);
const title =
      item.target.kind === 'display'
        ? (baseTargetRef.includes('display:virtual:')
          ? '触控扩展屏'
          : (/^(?:app-window:0:display:|display:)/.test(item.target.displayName)
            ? '全屏桌面'
            : item.target.displayName))
        : item.target.windowTitle || item.target.appName;
return {
      id: paneId,
      size: 1,
      activeTabId: tabId,
      tabs: [
        {
          id: tabId,
          sessionId: tabId,
          content: {
            kind: 'stream',
            connectionRef,
            targetRef: baseTargetRef,
            title,
            ...(item.target.kind === 'window' && item.target.appBundleId
              ? { appBundleId: item.target.appBundleId }
              : {}),
            ...(item.target.kind === 'window' ? { ownerName: item.target.appName } : {}),
          },
        },
      ],
    };
})();
});
const primaryPane =
    panes.find((pane) => pane.activeTabId === group.primaryItemId)
    ?? panes[0]!;
return (panes.length === 1) ? (() => {
    return {
      panes,
      activePaneId: primaryPane.id,
    };
  })() : (() => {
const normalizedPanes = panes.map((pane) => ({
    ...pane,
    size: 1 / panes.length,
  }));
return {
    quadLayout: 'bottom',
    panes: normalizedPanes,
    activePaneId: primaryPane.id,
  };
})();
}

export function getAndroidLayoutSyncStatus(
  name: string,
  layout: AndroidWorkspaceState,
  hosts: readonly Host[],
  binding: LocalSyncedLayoutBinding | undefined,
  cloudLayouts: readonly SyncedWindowGroup[],
): { status: SyncedLayoutSyncStatus; cloud?: SyncedWindowGroup; error?: string } {
  const cloud =
    (binding?.cloudId
      ? cloudLayouts.find((item) => item.id === binding.cloudId)
      : undefined)
    ?? cloudLayouts.find(
      (item) => item.name.trim().toLowerCase() === name.trim().toLowerCase(),
    );

  try {
    const draft = androidLayoutToSyncedDraft(name, layout, hosts);
    const localHash = computeSyncedLayoutContentHash(draft);
    return {
      status: computeSyncedLayoutSyncStatus({
        localHash,
        binding,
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
