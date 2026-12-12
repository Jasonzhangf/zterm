import { useEffect, useMemo, useState } from 'react';
import { useFrozenEntryOrder } from '../../lib/frozen-list-order';
import {
  UNSCOPED_HOST_GROUP_KEY,
  UNSCOPED_HOST_GROUP_LABEL,
  shortenFolderLabel,
} from './terminal-session-drawer-helpers';
import { formatServerDisplayLabel } from '../../lib/server-identity';
import {
  collectTerminalSessionDrawerPropMismatches,
  compareDrawerCwdFolders,
  drawerFolderHasActiveSession,
  getSessionCollabRoleRank,
  resolveDrawerEffectiveHostKey,
} from '../../lib/terminal-session-drawer-table';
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
  const effectiveHostKey = useMemo(
    () => resolveDrawerEffectiveHostKey({ selectedHostKey, hostGroups, unfilteredSessions }),
    [hostGroups, selectedHostKey, unfilteredSessions],
  );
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
    const entries = Array.from(groups.values()).map((folder) => ({
      ...folder,
      items: [...folder.items].sort((a, b) => getSessionCollabRoleRank(a.collab?.role) - getSessionCollabRoleRank(b.collab?.role)),
      otherItems: [...folder.otherItems].sort((a, b) => getSessionCollabRoleRank(a.collab?.role) - getSessionCollabRoleRank(b.collab?.role)),
      unclassifiedItems: [...folder.unclassifiedItems].sort((a, b) => a.title.localeCompare(b.title)),
    }));
    return entries.sort((a, b) => compareDrawerCwdFolders(a, b, shortenFolderLabel));
  }, [activeFilterMode, visibleSessions, visibleUnfilteredSessions]);
  // Freeze drawer folder order while the drawer is open so switching active sessions
  // does not jump folders around; re-sort once on drawer open or host/filter switch.
  const cwdGroups = useFrozenEntryOrder(
    rawCwdGroups,
    (folder) => folder.cwd,
    () => 0,
    open ? `${effectiveHostKey ?? ''}:${activeFilterMode}` : '__closed__',
  );
  const activeFolderCwd = cwdGroups.find(drawerFolderHasActiveSession)?.cwd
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
  return collectTerminalSessionDrawerPropMismatches(prev, next).length === 0;
}
