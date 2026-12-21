import {
  HOST_MAX_ATLAS_SLOTS,
  PHONE_MAX_ACTIVE_STREAM_POOL,
  decideRow,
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
  if (resolved) {
    const daemonId = resolved.daemonHostId?.trim() || resolved.relayHostId?.trim() || resolved.relayDeviceId?.trim();
    if (daemonId) return `daemon:${daemonId}`;
    const bridgeHost = resolved.bridgeHost?.trim();
    if (bridgeHost && resolved.bridgePort) return `endpoint:${bridgeHost}:${resolved.bridgePort}`;
    return resolved.id;
  }
  const presetDaemon = /::daemon:(.+)$/.exec(rawConnectionRef);
  if (presetDaemon?.[1]?.trim()) return `daemon:${presetDaemon[1].trim()}`;
  return rawConnectionRef;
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
    const { action, kind: memberKind } = decideRow(GROUP_ROWS, row => row.kind === kind
      && (row.duplicate === null || row.duplicate === (previous !== undefined))
      && (row.display === null || row.display === displayTarget)
      && (row.isolated === null || row.isolated === isolated));
    if (action === 'omit') continue;
    const slot = index + 1;
    if (action === 'reject') {
      error ??= `第 ${previous} 格和第 ${slot} 格重复选择了同一目标，请更换其中一项。`;
      continue;
    }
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
  }
  const finalizedGroups = [...rawGroups.values()].map((entry) => {
    const activeMembers = entry.byHost && entry.members.length > HOST_MAX_ATLAS_SLOTS
      ? selectActivePhoneWindowPool(entry.members, layout.activePaneId, HOST_MAX_ATLAS_SLOTS)
      : entry.members;
    const needsSlotNormalization = entry.byHost && activeMembers.some((member) => member.slot > HOST_MAX_ATLAS_SLOTS);
    const normalizedMembers = needsSlotNormalization
      ? activeMembers.map((member, idx) => ({ ...member, slot: idx + 1 }))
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
  const signature = JSON.stringify(identity);
  return error ? { groups: [], groupSignatures: {}, error, signature } : { groups, groupSignatures, signature };
}

function matchCatalogTargetForMember(
  member: RemoteWindowActiveEncoderGroupMember,
  catalogTargets?: readonly RemoteWindowStreamTargetManifest[],
): RemoteWindowStreamTargetManifest | undefined {
  if (!catalogTargets?.length) return undefined;
  return catalogTargets.find(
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
  if (capped.length === 0) return layout;
  const targetHostKey = resolveCanonicalMachineGroupKey(connectionRef, workspaceHosts);
  const existingHostPanes: AndroidWorkspacePane[] = [];
  let firstHostPaneIndex = -1;
  for (let i = 0; i < layout.panes.length; i++) {
    const pane = layout.panes[i]!;
    const activeTab = pane.tabs.find((tab) => tab.id === pane.activeTabId);
    const content = activeTab?.content;
    if (
      content
      && (content.kind === 'stream' || content.kind === 'host-browser')
      && !isDisplayTargetRef(content.targetRef)
      && resolveCanonicalMachineGroupKey(content.connectionRef, workspaceHosts) === targetHostKey
    ) {
      if (firstHostPaneIndex < 0) firstHostPaneIndex = i;
      existingHostPanes.push(pane);
    }
  }
  const usedPaneIds = new Set<string>();
  const nextMemberPanes: AndroidWorkspacePane[] = capped.map((member) => {
    const matchedTarget = matchCatalogTargetForMember(member, catalogTargets);
    const exactPane = existingHostPanes.find((pane) => {
      if (usedPaneIds.has(pane.id)) return false;
      const content = pane.tabs.find((tab) => tab.id === pane.activeTabId)?.content;
      return content && 'targetRef' in content && content.targetRef === member.targetId;
    });
    const appPane = exactPane ?? existingHostPanes.find((pane) => {
      if (usedPaneIds.has(pane.id)) return false;
      const content = pane.tabs.find((tab) => tab.id === pane.activeTabId)?.content;
      if (!content || content.kind === 'tui') return false;
      const bundleMatch = matchedTarget?.videoTarget.appBundleId
        && content.appBundleId
        && matchedTarget.videoTarget.appBundleId === content.appBundleId;
      const ownerMatch = matchedTarget?.videoTarget.ownerName
        && content.ownerName
        && matchedTarget.videoTarget.ownerName === content.ownerName;
      return Boolean(bundleMatch || ownerMatch);
    });
    const targetRef = matchedTarget?.streamTargetId || member.targetId;
    const title = matchedTarget?.videoTarget.title?.trim() || member.title || targetRef;
    const appBundleId = matchedTarget?.videoTarget.appBundleId?.trim();
    const ownerName = matchedTarget?.videoTarget.ownerName?.trim();
    if (appPane) {
      usedPaneIds.add(appPane.id);
      return {
        ...appPane,
        tabs: appPane.tabs.map((tab) => {
          if (tab.id !== appPane.activeTabId || !tab.content || tab.content.kind === 'tui') return tab;
          return {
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
    }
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
            kind: 'stream',
            connectionRef,
            targetRef,
            title,
            ...(appBundleId ? { appBundleId } : {}),
            ...(ownerName ? { ownerName } : {}),
          },
        },
      ],
    };
  });

  const existingHostPaneSet = new Set(existingHostPanes.map((p) => p.id));
  const nextPanes: AndroidWorkspacePane[] = [];
  let inserted = false;
  for (let i = 0; i < layout.panes.length; i++) {
    const pane = layout.panes[i]!;
    if (existingHostPaneSet.has(pane.id)) {
      if (!inserted && i === firstHostPaneIndex) {
        nextPanes.push(...nextMemberPanes);
        inserted = true;
      }
      continue;
    }
    nextPanes.push(pane);
  }
  if (!inserted) {
    nextPanes.push(...nextMemberPanes);
  }
  const activeSurvives = nextPanes.some((p) => p.id === layout.activePaneId);
  const activePaneId = activeSurvives
    ? layout.activePaneId
    : (nextMemberPanes[0]?.id ?? nextPanes[0]?.id ?? layout.activePaneId);
  return reconcileWorkspaceSplitTree({
    ...layout,
    activePaneId,
    panes: nextPanes,
  });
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
    if (
      content
      && (content.kind === 'stream' || content.kind === 'host-browser')
      && !isDisplayTargetRef(content.targetRef)
      && resolveCanonicalMachineGroupKey(content.connectionRef, workspaceHosts) === targetHostKey
    ) {
      hostPanes.push({ paneId: pane.id, targetId: content.targetRef });
    }
  }
  if (hostPanes.length === 0) return layout;

  const activeHostPane = hostPanes.find((item) => item.paneId === layout.activePaneId);
  const synced = syncSharedGroupMemberSelection({
    currentIds: hostPanes.map((item) => item.targetId),
    activeId: activeHostPane?.targetId ?? null,
    incomingMemberIds: incomingMembers.map((member) => member.targetId),
    mode: 'live-sync',
  });
  if (!synced.changed) return layout;

  const removedTargetSet = new Set(synced.removedIds);
  const removedPaneIdSet = new Set(
    hostPanes.filter((item) => removedTargetSet.has(item.targetId)).map((item) => item.paneId),
  );
  const nextPanes = layout.panes.filter((pane) => !removedPaneIdSet.has(pane.id));
  if (nextPanes.length === 0) return layout;

  const nextActivePaneId = layout.activePaneId && !removedPaneIdSet.has(layout.activePaneId)
    ? layout.activePaneId
    : (hostPanes.find((item) => item.targetId === synced.nextActiveId && !removedPaneIdSet.has(item.paneId))?.paneId
      ?? nextPanes[0]!.id);
  return reconcileWorkspaceSplitTree({
    ...layout,
    activePaneId: nextActivePaneId,
    panes: nextPanes,
  });
}
