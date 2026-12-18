import {
  HOST_MAX_ATLAS_SLOTS,
  PHONE_MAX_ACTIVE_STREAM_POOL,
  decideRow,
  selectActivePhoneWindowPool,
} from '@zterm/shared';
import type { AndroidWorkspaceState, Host } from './types';
import { resolveWorkspaceHostByConnectionRef } from './workspace-persistence';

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
