// @policy-table
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';
import {
  HOST_MAX_ATLAS_SLOTS,
  PHONE_MAX_ACTIVE_STREAM_POOL,
  generateWorkspaceId,
  selectActivePhoneWindowPool,
  syncSharedGroupMemberSelection,
  type RemoteWindowActiveEncoderGroupMember,
} from '@zterm/shared';
import type {
  AndroidWorkspacePane,
  AndroidWorkspaceState,
  Host,
  RemoteWindowStreamTargetManifest,
} from './types';
import { resolveWorkspaceHostByConnectionRef } from './workspace-persistence';
import { reconcileWorkspaceSplitTree } from './workspace-split-tree';

interface Group {
  id: string;
  primary: string;
  members: Array<{ paneId: string; targetRef: string; slot: number; kind: 'stream' | 'host-browser' }>;
}

// @table:decisions object=WorkspaceComposition module=workspace_composition
const GROUP_ROWS = [
  { kind: 'tui', duplicate: null, display: null, isolated: null, action: 'omit' },
  { kind: 'stream', duplicate: true, display: null, isolated: null, action: 'reject' },
  { kind: 'host-browser', duplicate: true, display: null, isolated: null, action: 'reject' },
  { kind: 'host-browser', duplicate: false, display: true, isolated: null, action: 'solo' },
  { kind: 'stream', duplicate: false, display: true, isolated: null, action: 'solo' },
  { kind: 'host-browser', duplicate: false, display: false, isolated: true, action: 'solo' },
  { kind: 'stream', duplicate: false, display: false, isolated: true, action: 'solo' },
  { kind: 'host-browser', duplicate: false, display: false, isolated: false, action: 'by-host' },
  { kind: 'stream', duplicate: false, display: false, isolated: false, action: 'by-host' },
] as const;

function isDisplayTargetRef(targetRef: string): boolean {
  return /^(?:app-window:0:display:|display:)/.test(targetRef);
}

export function resolveCanonicalMachineGroupKey(rawConnectionRef: string, hosts?: readonly Host[]): string {
  const resolved = hosts && rawConnectionRef
    ? resolveWorkspaceHostByConnectionRef(hosts, rawConnectionRef)
    : undefined;
  const daemonId = resolved?.daemonHostId?.trim() || resolved?.relayHostId?.trim() || resolved?.relayDeviceId?.trim();
  const bridgeHost = resolved?.bridgeHost?.trim();
  const presetDaemon = resolved ? null : /::daemon:(.+)$/.exec(rawConnectionRef);
  return resolved
    ? daemonId
      ? `daemon:${daemonId}`
      : bridgeHost && resolved.bridgePort
        ? `endpoint:${bridgeHost}:${resolved.bridgePort}`
        : resolved.id
    : presetDaemon?.[1]?.trim()
      ? `daemon:${presetDaemon[1].trim()}`
      : rawConnectionRef;
}

export function workspaceComposition(
  layout: AndroidWorkspaceState,
  hosts?: readonly Host[],
): {
  groups: Group[]; groupSignatures: Record<string, string>; error?: string; signature: string;
} {
  const rawGroups = new Map<string, {
    byHost: boolean;
    connectionRef: string;
    members: Array<{
      id: string;
      paneId: string;
      targetRef: string;
      slot: number;
      kind: 'stream' | 'host-browser';
      activeTabId: string;
      appBundleId?: string;
      ownerName?: string;
    }>;
  }>();
  const seen = new Map<string, number>();
  let error: string | undefined;
  for (const [index, pane] of layout.panes.entries()) {
    const content = pane.tabs.find(tab => tab.id === pane.activeTabId)?.content;
    const kind = content?.kind ?? 'tui';
    const targetRef = content && 'targetRef' in content ? content.targetRef : '';
    const dedupeTargetRef = content && 'adaptedAppRef' in content && content.adaptedAppRef ? content.adaptedAppRef : targetRef;
    const rawConnectionRef = content?.connectionRef ?? '';
    const connectionRef = resolveCanonicalMachineGroupKey(rawConnectionRef, hosts);
    const key = JSON.stringify([connectionRef, dedupeTargetRef]);
    const previous = seen.get(key);
    const displayTarget = isDisplayTargetRef(targetRef);
    const isolated = Boolean(content && 'streamIsolation' in content && content.streamIsolation === 'solo');
    const { action, kind: memberKind } = decideWorkspaceExact(GROUP_ROWS, {
      kind,
      duplicate: previous !== undefined,
      display: displayTarget,
      isolated,
    });
    const slot = index + 1;
    action === 'reject'
      ? (error ??= `第 ${previous} 格和第 ${slot} 格重复选择了同一目标，请更换其中一项。`)
      : undefined;
    action === 'omit' || action === 'reject' ? undefined : (() => {
      seen.set(key, slot);
      const byHost = action === 'by-host';
      const groupKey = byHost ? 'host:' + connectionRef : 'pane:' + pane.id;
      const group = rawGroups.get(groupKey) ?? { byHost, connectionRef, members: [] };
      group.members.push({
        id: pane.id,
        paneId: pane.id,
        targetRef,
        slot,
        kind: memberKind,
        activeTabId: pane.activeTabId,
        appBundleId: content && 'appBundleId' in content ? content.appBundleId : undefined,
        ownerName: content && 'ownerName' in content ? content.ownerName : undefined,
      });
      rawGroups.set(groupKey, group);
    })();
  }
  const finalizedGroups = [...rawGroups.values()].map((entry) => {
    const activeMembers = entry.byHost && entry.members.length > HOST_MAX_ATLAS_SLOTS
      ? selectActivePhoneWindowPool(entry.members, layout.activePaneId, HOST_MAX_ATLAS_SLOTS)
      : entry.members;
    const canonicalMembers = entry.byHost
      ? [...activeMembers].sort((left, right) => left.paneId.localeCompare(right.paneId))
      : activeMembers;
    const normalizedMembers = entry.byHost
      ? canonicalMembers.map((member, idx) => ({ ...member, slot: idx + 1 }))
      : activeMembers;
    const primaryMember = normalizedMembers.find((member) => member.paneId === layout.activePaneId)
      ?? normalizedMembers[0];
    return {
      id: normalizedMembers[0].paneId,
      primary: primaryMember.paneId,
      connectionRef: entry.connectionRef,
      members: normalizedMembers,
    };
  });
  const focusedGroup = finalizedGroups.find((group) =>
    group.members.some((member) => member.paneId === layout.activePaneId),
  );
  const activeGroups = layout.quadLayout && finalizedGroups.length > PHONE_MAX_ACTIVE_STREAM_POOL
    ? selectActivePhoneWindowPool(
        finalizedGroups,
        focusedGroup?.id ?? finalizedGroups[0].id,
        PHONE_MAX_ACTIVE_STREAM_POOL,
      )
    : finalizedGroups;
  const identity: Array<[string, string, number, string, string, string, string | null | undefined]> = [];
  const groupSignatures: Record<string, string> = {};
  const groups: Group[] = activeGroups.map((group) => {
    for (const member of group.members) {
      identity.push([
        group.id,
        member.paneId,
        member.slot,
        group.connectionRef,
        member.kind,
        member.targetRef,
        member.activeTabId,
      ]);
    }
    groupSignatures[group.id] = JSON.stringify([
      group.id,
      group.connectionRef,
      ...group.members.map((member) => [
        member.paneId,
        group.members.length > 1 ? member.slot : 0,
        member.kind,
        member.targetRef,
        member.activeTabId,
        member.appBundleId ?? '',
        member.ownerName ?? '',
      ]),
    ]);
    return {
      id: group.id,
      primary: group.primary,
      members: group.members.map(({ paneId, targetRef, slot, kind }) => ({
        paneId,
        targetRef,
        slot,
        kind,
      })),
    };
  });
  const signature = JSON.stringify(
    [...identity].sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))),
  );
  return error ? { groups: [], groupSignatures: {}, error, signature } : { groups, groupSignatures, signature };
}

function matchCatalogTargetForMember(
  member: RemoteWindowActiveEncoderGroupMember,
  catalogTargets?: readonly RemoteWindowStreamTargetManifest[],
): RemoteWindowStreamTargetManifest | undefined {
  return !catalogTargets?.length ? undefined : catalogTargets.find(
    (t) =>
      t.streamTargetId === member.targetId
      || (member.pid > 0 && t.videoTarget.pid === member.pid && t.videoTarget.windowId === member.windowId),
  );
}

/**
 * Replaces the local stream panes belonging to `connectionRef`'s canonical host
 * with the accepted supported group's members (capped to `HOST_MAX_ATLAS_SLOTS`),
 * leaving TUI panes and panes belonging to other hosts untouched.
 */
export function replaceHostGroupInWorkspaceLayout(
  layout: AndroidWorkspaceState,
  connectionRef: string,
  workspaceHosts: readonly Host[] | undefined,
  members: readonly RemoteWindowActiveEncoderGroupMember[],
  catalogTargets?: readonly RemoteWindowStreamTargetManifest[],
): AndroidWorkspaceState {
  const capped = members.slice(0, HOST_MAX_ATLAS_SLOTS);
  return capped.length === 0 ? layout : (() => {
    const targetHostKey = resolveCanonicalMachineGroupKey(connectionRef, workspaceHosts);
    const existingHostPanes: AndroidWorkspacePane[] = [];
    let firstHostPaneIndex = -1;
    for (let i = 0; i < layout.panes.length; i++) {
      const pane = layout.panes[i]!;
      const activeTab = pane.tabs.find((tab) => tab.id === pane.activeTabId);
      const content = activeTab?.content;
      content
        && (content.kind === 'stream' || content.kind === 'host-browser')
        && !isDisplayTargetRef(content.targetRef)
        && resolveCanonicalMachineGroupKey(content.connectionRef, workspaceHosts) === targetHostKey
        ? (() => {
          firstHostPaneIndex < 0 ? (firstHostPaneIndex = i) : undefined;
          existingHostPanes.push(pane);
        })()
        : undefined;
    }
    const usedPaneIds = new Set<string>();
    const nextMemberPanes: AndroidWorkspacePane[] = capped.map((member) => {
      const matchedTarget = matchCatalogTargetForMember(member, catalogTargets);
      const exactPane = existingHostPanes.find((pane) => {
        const content = pane.tabs.find((tab) => tab.id === pane.activeTabId)?.content;
        return !usedPaneIds.has(pane.id)
          && Boolean(content && 'targetRef' in content && content.targetRef === member.targetId);
      });
      const appPane = exactPane ?? existingHostPanes.find((pane) => {
        const content = pane.tabs.find((tab) => tab.id === pane.activeTabId)?.content;
        const usableContent = content && content.kind !== 'tui' ? content : null;
        const bundleMatch = matchedTarget?.videoTarget.appBundleId
          && usableContent?.appBundleId
          && matchedTarget.videoTarget.appBundleId === usableContent.appBundleId;
        const ownerMatch = matchedTarget?.videoTarget.ownerName
          && usableContent?.ownerName
          && matchedTarget.videoTarget.ownerName === usableContent.ownerName;
        return !usedPaneIds.has(pane.id) && Boolean(usableContent && (bundleMatch || ownerMatch));
      });
      const targetRef = matchedTarget?.streamTargetId || member.targetId;
      const title = matchedTarget?.videoTarget.title?.trim() || member.title || targetRef;
      const appBundleId = matchedTarget?.videoTarget.appBundleId?.trim();
      const ownerName = matchedTarget?.videoTarget.ownerName?.trim();
      return appPane
        ? (() => {
          usedPaneIds.add(appPane.id);
          return {
            ...appPane,
            tabs: appPane.tabs.map((tab) => {
              return tab.id !== appPane.activeTabId || !tab.content || tab.content.kind === 'tui'
                ? tab
                : {
                  ...tab,
                  content: {
                    ...tab.content,
                    connectionRef,
                    targetRef,
                    title,
                    ...(appBundleId ? { appBundleId } : {}),
                    ...(ownerName ? { ownerName } : {}),
                  },
                };
            }),
          };
        })()
        : (() => {
          const paneId = generateWorkspaceId('pane');
          const tabId = generateWorkspaceId('stream');
          return {
            id: paneId,
            size: 1,
            activeTabId: tabId,
            tabs: [
              {
                id: tabId,
                sessionId: tabId,
                content: {
                  kind: 'stream' as const,
                  connectionRef,
                  targetRef,
                  title,
                  ...(appBundleId ? { appBundleId } : {}),
                  ...(ownerName ? { ownerName } : {}),
                },
              },
            ],
          };
        })();
    });

    const existingHostPaneSet = new Set(existingHostPanes.map((p) => p.id));
    const nextPanes: AndroidWorkspacePane[] = [];
    let inserted = false;
    for (let i = 0; i < layout.panes.length; i++) {
      const pane = layout.panes[i]!;
      const isExistingHostPane = existingHostPaneSet.has(pane.id);
      !inserted && isExistingHostPane && i === firstHostPaneIndex
        ? (() => {
          nextPanes.push(...nextMemberPanes);
          inserted = true;
        })()
        : undefined;
      isExistingHostPane ? undefined : nextPanes.push(pane);
    }
    inserted ? undefined : nextPanes.push(...nextMemberPanes);
    const activeSurvives = nextPanes.some((p) => p.id === layout.activePaneId);
    const activePaneId = activeSurvives
      ? layout.activePaneId
      : (nextMemberPanes[0]?.id ?? nextPanes[0]?.id ?? layout.activePaneId);
    return reconcileWorkspaceSplitTree({
      ...layout,
      activePaneId,
      panes: nextPanes,
    });
  })();
}

/**
 * Applies a live shared-group membership update from the host:
 * - Removes locally configured panes whose target left the shared group and
 *   advances `activePaneId` to the NEXT surviving pane if the active pane was removed.
 * - Preserves the preceding client's existing local panes and split layout untouched
 *   when new members are added by another client.
 * - Never touches TUI panes or panes belonging to other hosts.
 */
export function syncHostGroupRemovalInWorkspaceLayout(
  layout: AndroidWorkspaceState,
  connectionRef: string,
  workspaceHosts: readonly Host[] | undefined,
  incomingMembers: readonly RemoteWindowActiveEncoderGroupMember[],
): AndroidWorkspaceState {
  const targetHostKey = resolveCanonicalMachineGroupKey(connectionRef, workspaceHosts);
  const hostPanes: Array<{ paneId: string; targetId: string }> = [];
  for (const pane of layout.panes) {
    const activeTab = pane.tabs.find((tab) => tab.id === pane.activeTabId);
    const content = activeTab?.content;
    content
      && (content.kind === 'stream' || content.kind === 'host-browser')
      && !isDisplayTargetRef(content.targetRef)
      && resolveCanonicalMachineGroupKey(content.connectionRef, workspaceHosts) === targetHostKey
      ? hostPanes.push({ paneId: pane.id, targetId: content.targetRef })
      : undefined;
  }
  return hostPanes.length === 0 ? layout : (() => {
    const activeHostPane = hostPanes.find((item) => item.paneId === layout.activePaneId);
    const synced = syncSharedGroupMemberSelection({
      currentIds: hostPanes.map((item) => item.targetId),
      activeId: activeHostPane?.targetId ?? null,
      incomingMemberIds: incomingMembers.map((member) => member.targetId),
      mode: 'live-sync',
    });
    return !synced.changed ? layout : (() => {
      const removedTargetSet = new Set(synced.removedIds);
      const removedPaneIdSet = new Set(
        hostPanes.filter((item) => removedTargetSet.has(item.targetId)).map((item) => item.paneId),
      );
      const nextPanes = layout.panes.filter((pane) => !removedPaneIdSet.has(pane.id));
      return nextPanes.length === 0 ? layout : (() => {
        const nextActivePaneId = layout.activePaneId && !removedPaneIdSet.has(layout.activePaneId)
          ? layout.activePaneId
          : (hostPanes.find((item) => item.targetId === synced.nextActiveId && !removedPaneIdSet.has(item.paneId))?.paneId
            ?? nextPanes[0]!.id);
        return reconcileWorkspaceSplitTree({
          ...layout,
          activePaneId: nextActivePaneId,
          panes: nextPanes,
        });
      })();
    })();
  })();
}
