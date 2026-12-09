import { useEffect, useMemo, useState } from 'react';
import { useFrozenEntryOrder } from '../../lib/frozen-list-order';
import {
  UNSCOPED_HOST_GROUP_KEY,
  UNSCOPED_HOST_GROUP_LABEL,
  shortenFolderLabel,
} from './terminal-session-drawer-helpers';
import { formatServerDisplayLabel } from '../../lib/server-identity';
import type {
  TerminalSessionDrawerHost,
  TerminalSessionDrawerItem,
  TerminalSessionDrawerProps,
} from '../../lib/plugin-session-drawer/session-drawer-contract';
import {
  classifySessionDrawerVisibility,
  SESSION_DRAWER_FILTER_MODES,
} from '../../lib/plugin-session-drawer/session-drawer-visibility';

export interface UseTerminalSessionDrawerGroupsOptions {
  open: boolean;
  sessions: TerminalSessionDrawerItem[];
  unfilteredSessions: TerminalSessionDrawerItem[];
  hosts: TerminalSessionDrawerHost[];
  hiddenHostKeys: string[];
  hostSummaries: NonNullable<TerminalSessionDrawerProps['hostSummaries']>;
  hiddenSessionCount: number;
  unfilteredSessionCount?: number;
  filterMode?: TerminalSessionDrawerProps['filterMode'];
  selectedHostKeyProp?: string | null;
  onSelectHost?: (hostKey: string) => void;
}

/**
 * Single owner for TerminalSessionDrawer host/cwd grouping, host pinning,
 * filter segment counts, and empty-state derivation.
 */
export function useTerminalSessionDrawerGroups({
  open,
  sessions,
  unfilteredSessions,
  hosts,
  hiddenHostKeys,
  hostSummaries,
  hiddenSessionCount,
  unfilteredSessionCount,
  filterMode,
  selectedHostKeyProp,
  onSelectHost,
}: UseTerminalSessionDrawerGroupsOptions) {
  const hiddenHostKeySet = useMemo(() => new Set(hiddenHostKeys), [hiddenHostKeys]);
  const hostGroups = useMemo(() => {
    const groups = new Map<
      string,
      { groupKey: string; hostKey?: string; hostLabel: string; connected?: boolean; sessions: TerminalSessionDrawerItem[] }
    >();
    for (const host of hosts) {
      const hostKey = host.hostKey.trim();
      if (!hostKey || hiddenHostKeySet.has(hostKey)) {
        continue;
      }
      groups.set(hostKey, {
        groupKey: hostKey,
        hostKey,
        hostLabel: formatServerDisplayLabel(host.hostLabel.trim() || hostKey) || hostKey,
        connected: host.connected,
        sessions: [],
      });
    }
    for (const session of unfilteredSessions) {
      const hostKey = session.hostKey;
      if (hostKey && hiddenHostKeySet.has(hostKey)) {
        continue;
      }
      if (!hostKey) {
        if (!groups.has(UNSCOPED_HOST_GROUP_KEY)) {
          groups.set(UNSCOPED_HOST_GROUP_KEY, {
            groupKey: UNSCOPED_HOST_GROUP_KEY,
            hostLabel: session.hostLabel?.trim() || UNSCOPED_HOST_GROUP_LABEL,
            sessions: [],
          });
        }
        continue;
      }
      if (!groups.has(hostKey)) {
        groups.set(hostKey, {
          groupKey: hostKey,
          hostKey,
          hostLabel: session.hostLabel || hostKey,
          sessions: [],
        });
      }
    }
    for (const session of sessions) {
      const hostKey = session.hostKey;
      if (hostKey && hiddenHostKeySet.has(hostKey)) {
        continue;
      }
      if (!hostKey) {
        let group = groups.get(UNSCOPED_HOST_GROUP_KEY);
        if (!group) {
          group = {
            groupKey: UNSCOPED_HOST_GROUP_KEY,
            hostLabel: session.hostLabel?.trim() || UNSCOPED_HOST_GROUP_LABEL,
            sessions: [],
          };
          groups.set(UNSCOPED_HOST_GROUP_KEY, group);
        }
        group.sessions.push(session);
        continue;
      }
      const hostLabel = session.hostLabel || hostKey;
      let group = groups.get(hostKey);
      if (!group) {
        group = { groupKey: hostKey, hostKey, hostLabel, sessions: [] };
        groups.set(hostKey, group);
      }
      group.sessions.push(session);
    }
    return Array.from(groups.values());
  }, [hiddenHostKeySet, hosts, sessions, unfilteredSessions]);
  const showHostRail = hostGroups.length > 0;
  const multiHost = hostGroups.length > 1;
  const [selectedHostKey, setSelectedHostKey] = useState<string | null>(() => selectedHostKeyProp?.trim() || null);
  useEffect(() => {
    if (selectedHostKeyProp && selectedHostKeyProp.trim() && !selectedHostKey) {
      setSelectedHostKey(selectedHostKeyProp.trim());
    }
  }, [selectedHostKey, selectedHostKeyProp]);
  const selectHost = (hostKey: string) => {
    setSelectedHostKey(hostKey);
    onSelectHost?.(hostKey);
  };
  const effectiveHostKey = useMemo(() => {
    if (selectedHostKey && hostGroups.some((g) => g.groupKey === selectedHostKey)) {
      return selectedHostKey;
    }
    const activeConnectedGroup = hostGroups.find((g) => (
      g.connected !== false && g.sessions.some((s) => s.active)
    ));
    if (activeConnectedGroup) {
      return activeConnectedGroup.groupKey;
    }
    const activeUnfilteredConnectedGroup = hostGroups.find((g) => (
      g.connected !== false
      && unfilteredSessions.some((s) => s.active && (s.hostKey || UNSCOPED_HOST_GROUP_KEY) === g.groupKey)
    ));
    if (activeUnfilteredConnectedGroup) {
      return activeUnfilteredConnectedGroup.groupKey;
    }
    const connectedGroup = hostGroups.find((g) => g.connected === true);
    if (connectedGroup) {
      return connectedGroup.groupKey;
    }
    const activeGroup = hostGroups.find((g) => g.sessions.some((s) => s.active))
      || hostGroups.find((g) => unfilteredSessions.some((s) => s.active && (s.hostKey || UNSCOPED_HOST_GROUP_KEY) === g.groupKey));
    return activeGroup?.groupKey || hostGroups[0]?.groupKey || null;
  }, [hostGroups, selectedHostKey, unfilteredSessions]);
  // Pin the active host once the drawer is open so background host connect/catalog
  // updates never auto-switch the user away from the machine they are viewing.
  useEffect(() => {
    if (!open || !effectiveHostKey) {
      return;
    }
    if (!selectedHostKey || !hostGroups.some((g) => g.groupKey === selectedHostKey)) {
      setSelectedHostKey(effectiveHostKey);
      onSelectHost?.(effectiveHostKey);
    }
  }, [effectiveHostKey, hostGroups, onSelectHost, open, selectedHostKey]);
  const selectedHostSummary = useMemo(() => {
    if (!effectiveHostKey) {
      return null;
    }
    return hostSummaries?.find((summary) => summary.hostKey === effectiveHostKey) ?? null;
  }, [effectiveHostKey, hostSummaries]);
  const visibleSessions = useMemo(() => {
    if (!effectiveHostKey) {
      return sessions;
    }
    const group = hostGroups.find((g) => g.groupKey === effectiveHostKey);
    return group?.sessions || [];
  }, [effectiveHostKey, hostGroups, sessions]);
  const visibleUnfilteredSessions = useMemo(() => {
    if (!unfilteredSessions || unfilteredSessions.length === 0) {
      return [];
    }
    if (!effectiveHostKey) {
      return unfilteredSessions;
    }
    return unfilteredSessions.filter((session) => (session.hostKey || UNSCOPED_HOST_GROUP_KEY) === effectiveHostKey);
  }, [effectiveHostKey, unfilteredSessions]);
  const activeFilterMode = filterMode ?? 'all';
  // Total sessions before drawer filtering. When the prop is absent, fall back
  // to the rows we have plus hidden ones so states stay truthful.
  const totalSessionCount = unfilteredSessionCount ?? sessions.length + hiddenSessionCount;
  // Truthful per-mode counts for the segmented control. Counts are scoped to
  // the selected host's non-hidden sessions and fall back to the visible rows
  // when the caller does not project an unfiltered list. A session without a
  // Collab projection counts as visible outside "仅 Master" and is never
  // silently dropped.
  const segmentCounts = useMemo(() => {
    const scope = visibleUnfilteredSessions.length > 0 ? visibleUnfilteredSessions : visibleSessions;
    let master = 0;
    let nonWorker = 0;
    for (const session of scope) {
      const sessionClass = classifySessionDrawerVisibility(session.collab);
      if (sessionClass === 'master') {
        master += 1;
      }
      if (sessionClass !== 'worker') {
        nonWorker += 1;
      }
    }
    return {
      all: scope.length,
      'only-master': master,
      'hide-worker': nonWorker,
    } satisfies Record<(typeof SESSION_DRAWER_FILTER_MODES)[number], number>;
  }, [visibleSessions, visibleUnfilteredSessions]);
  const hasHostScopedSummaries = hostSummaries.length > 0;
  // Empty-state truth belongs to the selected host. A persisted hidden name on
  // another host is still restorable from the tray, but it is never a live
  // session and never an all-hidden claim for this host.
  const hasKnownSessions = hasHostScopedSummaries
    ? (selectedHostSummary?.unfilteredSessionCount ?? 0) > 0
    : unfilteredSessionCount !== undefined
      ? unfilteredSessionCount > 0
      : sessions.length > 0 || hiddenSessionCount > 0;
  const hostHiddenCount = hasHostScopedSummaries
    ? (selectedHostSummary?.hiddenSessionCount ?? 0)
    : hiddenSessionCount;
  const rawCwdGroups = useMemo(() => {
    interface DrawerFolder {
      cwd: string;
      /** Primary rows rendered by default for this project folder. */
      items: TerminalSessionDrawerItem[];
      /** Unclassified sessions kept visible (with an explicit 未识别 marker). */
      unclassifiedItems: TerminalSessionDrawerItem[];
      /** Role-filtered sessions revealed on demand behind "+N 窗口". */
      otherItems: TerminalSessionDrawerItem[];
    }
    const groups = new Map<string, DrawerFolder>();
    const ensureFolder = (cwd: string): DrawerFolder => {
      let folder = groups.get(cwd);
      if (!folder) {
        folder = { cwd, items: [], unclassifiedItems: [], otherItems: [] };
        groups.set(cwd, folder);
      }
      return folder;
    };
    for (const session of visibleSessions) {
      ensureFolder(session.cwd?.trim() || 'cwd 未知').items.push(session);
    }
    if (activeFilterMode === 'only-master' && visibleUnfilteredSessions.length > 0) {
      const visibleIds = new Set(visibleSessions.map((session) => session.id));
      const othersByCwd = new Map<string, TerminalSessionDrawerItem[]>();
      for (const session of visibleUnfilteredSessions) {
        if (visibleIds.has(session.id)) {
          continue;
        }
        const cwd = session.cwd?.trim() || 'cwd 未知';
        const folder = ensureFolder(cwd);
        if (classifySessionDrawerVisibility(session.collab) === 'unclassified') {
          folder.unclassifiedItems.push(session);
        } else {
          const others = othersByCwd.get(cwd) || [];
          others.push(session);
          othersByCwd.set(cwd, others);
        }
      }
      for (const [cwd, others] of othersByCwd) {
        ensureFolder(cwd).otherItems.push(...others);
      }
    }
    const roleRank = (role?: string) => (role === 'ceo' ? 0 : role === 'master' ? 1 : 2);
    const entries = Array.from(groups.values()).map((folder) => ({
      ...folder,
      items: [...folder.items].sort((a, b) => roleRank(a.collab?.role) - roleRank(b.collab?.role)),
      otherItems: [...folder.otherItems].sort((a, b) => roleRank(a.collab?.role) - roleRank(b.collab?.role)),
      unclassifiedItems: [...folder.unclassifiedItems].sort((a, b) => a.title.localeCompare(b.title)),
    }));
    return entries.sort((a, b) => {
      const folderHasCeo = (folder: typeof a) => (
        folder.items.some((s) => s.collab?.role === 'ceo')
        || folder.otherItems.some((s) => s.collab?.role === 'ceo')
        || folder.unclassifiedItems.some((s) => s.collab?.role === 'ceo')
      );
      const folderHasActive = (folder: typeof a) => (
        folder.items.some((s) => s.active)
        || folder.otherItems.some((s) => s.active)
        || folder.unclassifiedItems.some((s) => s.active)
      );
      const folderHasMaster = (folder: typeof a) => (
        folder.items.some((s) => s.collab?.role === 'master')
        || folder.otherItems.some((s) => s.collab?.role === 'master')
      );
      const aCeo = folderHasCeo(a) ? 0 : 1;
      const bCeo = folderHasCeo(b) ? 0 : 1;
      if (aCeo !== bCeo) {
        return aCeo - bCeo;
      }
      const aActive = folderHasActive(a) ? 0 : 1;
      const bActive = folderHasActive(b) ? 0 : 1;
      if (aActive !== bActive) {
        return aActive - bActive;
      }
      const aUnknown = a.cwd === 'cwd 未知' ? 1 : 0;
      const bUnknown = b.cwd === 'cwd 未知' ? 1 : 0;
      if (aUnknown !== bUnknown) {
        return aUnknown - bUnknown;
      }
      const aMaster = folderHasMaster(a) ? 0 : 1;
      const bMaster = folderHasMaster(b) ? 0 : 1;
      if (aMaster !== bMaster) {
        return aMaster - bMaster;
      }
      return shortenFolderLabel(a.cwd).localeCompare(shortenFolderLabel(b.cwd), undefined, {
        numeric: true,
        sensitivity: 'base',
      });
    });
  }, [activeFilterMode, visibleSessions, visibleUnfilteredSessions]);
  // Freeze drawer folder order while the drawer is open so switching active sessions
  // does not jump folders around; re-sort once on drawer open or host/filter switch.
  const cwdGroups = useFrozenEntryOrder(
    rawCwdGroups,
    (folder) => folder.cwd,
    () => 0,
    open ? `${effectiveHostKey ?? ''}:${activeFilterMode}` : '__closed__',
  );
  const activeFolderCwd = cwdGroups.find((group) => (
    group.items.some((session) => session.active)
    || group.otherItems.some((session) => session.active)
    || group.unclassifiedItems.some((session) => session.active)
  ))?.cwd
    || cwdGroups[0]?.cwd
    || null;

  return {
    hostGroups,
    showHostRail,
    multiHost,
    selectHost,
    effectiveHostKey,
    selectedHostSummary,
    visibleSessions,
    visibleUnfilteredSessions,
    activeFilterMode,
    totalSessionCount,
    segmentCounts,
    hasHostScopedSummaries,
    hasKnownSessions,
    hostHiddenCount,
    cwdGroups,
    activeFolderCwd,
  };
}

export function terminalSessionDrawerPropsEqual(
  prev: TerminalSessionDrawerProps,
  next: TerminalSessionDrawerProps,
) {
  const mismatchFields: string[] = [];
  if (prev.open !== next.open) mismatchFields.push('open');
  if (prev.topInsetPx !== next.topInsetPx) mismatchFields.push('topInsetPx');
  if (prev.bottomInsetPx !== next.bottomInsetPx) mismatchFields.push('bottomInsetPx');
  if (prev.sessionGroupLayoutAxis !== next.sessionGroupLayoutAxis) mismatchFields.push('sessionGroupLayoutAxis');
  if (prev.terminalShellSkin !== next.terminalShellSkin) mismatchFields.push('terminalShellSkin');
  if (prev.onClose !== next.onClose) mismatchFields.push('onClose');
  if (prev.onSelectSession !== next.onSelectSession) mismatchFields.push('onSelectSession');
  if (prev.onCloseSession !== next.onCloseSession) mismatchFields.push('onCloseSession');
  if (prev.onAssignSessionGroupSlot !== next.onAssignSessionGroupSlot) mismatchFields.push('onAssignSessionGroupSlot');
  if (prev.onHideSession !== next.onHideSession) mismatchFields.push('onHideSession');
  if (prev.onRestoreAllHiddenSessions !== next.onRestoreAllHiddenSessions) mismatchFields.push('onRestoreAllHiddenSessions');
  if (prev.onRestoreHiddenSession !== next.onRestoreHiddenSession) mismatchFields.push('onRestoreHiddenSession');
  if (prev.selectedHostKey !== next.selectedHostKey) mismatchFields.push('selectedHostKey');
  if (prev.onSelectHost !== next.onSelectHost) mismatchFields.push('onSelectHost');
  if (prev.onHideHost !== next.onHideHost) mismatchFields.push('onHideHost');
  if (prev.onRestoreHiddenHost !== next.onRestoreHiddenHost) mismatchFields.push('onRestoreHiddenHost');
  if (prev.onRestoreAllHiddenHosts !== next.onRestoreAllHiddenHosts) mismatchFields.push('onRestoreAllHiddenHosts');
  const prevHiddenHostKeys = prev.hiddenHostKeys ?? [];
  const nextHiddenHostKeys = next.hiddenHostKeys ?? [];
  if (prevHiddenHostKeys.length !== nextHiddenHostKeys.length) mismatchFields.push('hiddenHostKeys.length');
  for (let i = 0; i < Math.min(prevHiddenHostKeys.length, nextHiddenHostKeys.length); i += 1) {
    if (prevHiddenHostKeys[i] !== nextHiddenHostKeys[i]) mismatchFields.push(`hiddenHostKeys[${i}]`);
  }
  if (prev.hiddenSessionCount !== next.hiddenSessionCount) mismatchFields.push('hiddenSessionCount');
  if (prev.unfilteredSessionCount !== next.unfilteredSessionCount) mismatchFields.push('unfilteredSessionCount');
  const prevHostSummaries = prev.hostSummaries ?? [];
  const nextHostSummaries = next.hostSummaries ?? [];
  if (prevHostSummaries.length !== nextHostSummaries.length) mismatchFields.push('hostSummaries.length');
  const summaryCount = Math.min(prevHostSummaries.length, nextHostSummaries.length);
  for (let i = 0; i < summaryCount; i += 1) {
    const previous = prevHostSummaries[i]!;
    const current = nextHostSummaries[i]!;
    if (previous.hostKey !== current.hostKey) mismatchFields.push(`hostSummaries[${i}].hostKey`);
    if (previous.unfilteredSessionCount !== current.unfilteredSessionCount) {
      mismatchFields.push(`hostSummaries[${i}].unfilteredSessionCount`);
    }
    if (previous.hiddenSessionCount !== current.hiddenSessionCount) {
      mismatchFields.push(`hostSummaries[${i}].hiddenSessionCount`);
    }
    if (previous.roleFilteredSessionCount !== current.roleFilteredSessionCount) {
      mismatchFields.push(`hostSummaries[${i}].roleFilteredSessionCount`);
    }
  }
  if ((prev.filterMode ?? 'all') !== (next.filterMode ?? 'all')) mismatchFields.push('filterMode');
  if (prev.onFilterModeChange !== next.onFilterModeChange) mismatchFields.push('onFilterModeChange');
  const prevHiddenNames = prev.hiddenSessionNames ?? [];
  const nextHiddenNames = next.hiddenSessionNames ?? [];
  if (prevHiddenNames.length !== nextHiddenNames.length) mismatchFields.push('hiddenSessionNames.length');
  for (let i = 0; i < Math.min(prevHiddenNames.length, nextHiddenNames.length); i += 1) {
    if (prevHiddenNames[i] !== nextHiddenNames[i]) mismatchFields.push(`hiddenSessionNames[${i}]`);
  }
  if (prev.onOpenQuickTabPicker !== next.onOpenQuickTabPicker) mismatchFields.push('onOpenQuickTabPicker');
  if (prev.onDebugAddEvent !== next.onDebugAddEvent) mismatchFields.push('onDebugAddEvent');
  if (prev.sessions.length !== next.sessions.length) mismatchFields.push('sessions.length');
  const sessionCount = Math.min(prev.sessions.length, next.sessions.length);
  for (let i = 0; i < sessionCount; i += 1) {
    const p = prev.sessions[i]!;
    const n = next.sessions[i]!;
    if ((p.stableKey ?? p.id) !== (n.stableKey ?? n.id)) mismatchFields.push(`sessions[${i}].stableKey`);
    if ((p.title ?? '') !== (n.title ?? '')) mismatchFields.push(`sessions[${i}].title`);
    if ((p.subtitle ?? '') !== (n.subtitle ?? '')) mismatchFields.push(`sessions[${i}].subtitle`);
    if ((p.paneLabel ?? '') !== (n.paneLabel ?? '')) mismatchFields.push(`sessions[${i}].paneLabel`);
    if ((p.hostKey ?? '') !== (n.hostKey ?? '')) mismatchFields.push(`sessions[${i}].hostKey`);
    if ((p.hostLabel ?? '') !== (n.hostLabel ?? '')) mismatchFields.push(`sessions[${i}].hostLabel`);
    if ((p.terminalBackend ?? '') !== (n.terminalBackend ?? '')) mismatchFields.push(`sessions[${i}].terminalBackend`);
    if ((p.sessionGroupSlot ?? '') !== (n.sessionGroupSlot ?? '')) mismatchFields.push(`sessions[${i}].sessionGroupSlot`);
    if ((p.collab?.role ?? '') !== (n.collab?.role ?? '')) mismatchFields.push(`sessions[${i}].collab.role`);
    if ((p.collab?.displayName ?? '') !== (n.collab?.displayName ?? '')) mismatchFields.push(`sessions[${i}].collab.displayName`);
    if ((p.collab?.agentState ?? '') !== (n.collab?.agentState ?? '')) mismatchFields.push(`sessions[${i}].collab.agentState`);
    if (Boolean(p.active) !== Boolean(n.active)) mismatchFields.push(`sessions[${i}].active`);
  }
  const prevUnfiltered = prev.unfilteredSessions ?? [];
  const nextUnfiltered = next.unfilteredSessions ?? [];
  if (prevUnfiltered.length !== nextUnfiltered.length) mismatchFields.push('unfilteredSessions.length');
  const unfilteredCount = Math.min(prevUnfiltered.length, nextUnfiltered.length);
  for (let i = 0; i < unfilteredCount; i += 1) {
    const p = prevUnfiltered[i]!;
    const n = nextUnfiltered[i]!;
    if ((p.stableKey ?? p.id) !== (n.stableKey ?? n.id)) mismatchFields.push(`unfilteredSessions[${i}].stableKey`);
    if ((p.title ?? '') !== (n.title ?? '')) mismatchFields.push(`unfilteredSessions[${i}].title`);
    if ((p.collab?.role ?? '') !== (n.collab?.role ?? '')) mismatchFields.push(`unfilteredSessions[${i}].collab.role`);
    if (Boolean(p.active) !== Boolean(n.active)) mismatchFields.push(`unfilteredSessions[${i}].active`);
  }
  const prevHosts = prev.hosts ?? [];
  const nextHosts = next.hosts ?? [];
  if (prevHosts.length !== nextHosts.length) mismatchFields.push('hosts.length');
  const hostCount = Math.min(prevHosts.length, nextHosts.length);
  for (let i = 0; i < hostCount; i += 1) {
    const a = prevHosts[i]!;
    const b = nextHosts[i]!;
    if (a.hostKey !== b.hostKey) mismatchFields.push(`hosts[${i}].hostKey`);
    if (a.hostLabel !== b.hostLabel) mismatchFields.push(`hosts[${i}].hostLabel`);
  }
  return mismatchFields.length === 0;
}

