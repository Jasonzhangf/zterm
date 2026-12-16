import { useMemo } from 'react';
import { DEFAULT_BRIDGE_PORT } from '../lib/mobile-config';
import {
  buildServerIdentityAliasMap,
  formatServerDisplayLabel,
  resolveServerIdentity,
  type ServerIdentityInput,
} from '../lib/server-identity';
import { listOnlineTraversalRelayDaemonDevices } from '../lib/traversal-relay-devices';
import {
  classifySessionDrawerVisibility,
  filterSessionsByDrawerVisibility,
  normalizeSessionDrawerFilterConfig,
  resolveSessionNameForVisibility,
  sessionMatchesDrawerVisibility,
  type SessionDrawerFilterConfig,
} from '../lib/plugin-session-drawer/session-drawer-visibility';
import { UNSCOPED_HOST_GROUP_KEY } from '../components/terminal/terminal-session-drawer-helpers';
import type {
  TerminalSessionDrawerHost,
  TerminalSessionDrawerHostSummary,
  TerminalSessionDrawerItem,
} from '../lib/plugin-session-drawer/session-drawer-contract';
import {
  formatSessionDisplayTitle,
  resolveSessionDisplayBackend,
} from '../lib/session-open-helpers';
import { formatTerminalBackendSuffix } from './terminal-page-status-helpers';
import { getRelayRtcEndpointCandidates } from '../lib/session-picker';
import {
  buildSessionSemanticBackendKeySuffix,
  buildSessionSemanticOwnerKey,
  buildSessionSemanticReuseKey,
} from '../lib/session-semantic-identity';
import {
  DRAWER_ACTIVE_FALLBACK_ROW_CHIPS,
  DRAWER_ACTIVE_FALLBACK_ROW_TABLE,
  DRAWER_CATALOG_BACKEND_INFER_CHIPS,
  DRAWER_CATALOG_BACKEND_INFER_TABLE,
  DRAWER_HOST_SUMMARY_BUCKET_CHIPS,
  DRAWER_HOST_SUMMARY_BUCKET_TABLE,
  DRAWER_MANUAL_GROUP_RETENTION_CHIPS,
  DRAWER_MANUAL_GROUP_RETENTION_TABLE,
} from './terminal-drawer-projection-chips';
import type {
  Host,
  Session,
  SessionGroupHistory,
  TraversalRelayDeviceSnapshot,
} from '../lib/types';
import type { TerminalSessionGroupSlotName } from '@zterm/shared';

export type DrawerRemoteSessionTarget = {
  name: string;
  bridgeHost: string;
  bridgePort: number;
  daemonHostId?: string;
  relayHostId?: string;
  authToken?: string;
  relayEndpointCandidates?: SessionGroupHistory['relayEndpointCandidates'];
  transportMode?: Host['transportMode'];
  sessionNames: string[];
  terminalBackend?: Host['terminalBackend'];
  expectedSessionIdentity?: string;
};

function hasRelayDaemonCatalogProjectionTruth(device: TraversalRelayDeviceSnapshot) {
  return (device.daemon.sessions?.length || 0) > 0;
}

export interface UseTerminalDrawerProjectionOptions {
  relayDevices: TraversalRelayDeviceSnapshot[];
  serverIdentityAliasInputs?: ServerIdentityInput[];
  sessionDrawerFilterConfig?: SessionDrawerFilterConfig;
  sessions: Session[];
  activeSession: Session | null;
  renderedPaneSessions: Session[];
  sessionGroups: SessionGroupHistory[];
  resolveSessionGroupSlot: (sessionId: string) => TerminalSessionGroupSlotName | null;
}

export function useTerminalDrawerProjection({
  relayDevices,
  serverIdentityAliasInputs,
  sessionDrawerFilterConfig,
  sessions,
  activeSession,
  renderedPaneSessions,
  sessionGroups,
  resolveSessionGroupSlot,
}: UseTerminalDrawerProjectionOptions) {
  const onlineRelayDaemonDevices = useMemo(
    () => listOnlineTraversalRelayDaemonDevices(relayDevices),
    [relayDevices],
  );
  const relayCatalogProjectionDevices = useMemo(
    () => onlineRelayDaemonDevices.filter(hasRelayDaemonCatalogProjectionTruth),
    [onlineRelayDaemonDevices],
  );
  const relayDeviceByDaemonHostId = useMemo(() => {
    const devices = new Map<string, TraversalRelayDeviceSnapshot>();
    for (const device of relayCatalogProjectionDevices) {
      const hostId = device.daemon.hostId.trim();
      if (hostId) {
        devices.set(hostId, device);
      }
    }
    return devices;
  }, [relayCatalogProjectionDevices]);
  const drawerServerIdentityAliases = useMemo(() => {
    const aliasInputs: ServerIdentityInput[] = [...(serverIdentityAliasInputs || [])];
    for (const device of onlineRelayDaemonDevices) {
      const daemonHostId = device.daemon.hostId.trim();
      if (!daemonHostId) {
        continue;
      }
      for (const endpoint of device.daemon.endpoints || []) {
        if (!endpoint.host?.trim() || !endpoint.port) {
          continue;
        }
        aliasInputs.push({
          bridgeHost: endpoint.host,
          bridgePort: endpoint.port,
          daemonHostId,
          connectionName: device.deviceName || daemonHostId,
        });
      }
    }
    return buildServerIdentityAliasMap(aliasInputs);
  }, [onlineRelayDaemonDevices, serverIdentityAliasInputs]);
  const onlineDrawerServerIdentityAliases = useMemo(() => {
    const aliasInputs: ServerIdentityInput[] = [];
    for (const device of onlineRelayDaemonDevices) {
      const daemonHostId = device.daemon.hostId.trim();
      if (!daemonHostId) {
        continue;
      }
      for (const endpoint of device.daemon.endpoints || []) {
        if (!endpoint.host?.trim() || !endpoint.port) {
          continue;
        }
        aliasInputs.push({
          bridgeHost: endpoint.host,
          bridgePort: endpoint.port,
          daemonHostId,
          connectionName: device.deviceName || daemonHostId,
        });
      }
    }
    return buildServerIdentityAliasMap(aliasInputs);
  }, [onlineRelayDaemonDevices]);
  const resolvedSessionDrawerFilterConfig = useMemo(
    () => normalizeSessionDrawerFilterConfig(sessionDrawerFilterConfig),
    [sessionDrawerFilterConfig],
  );
  const drawerRemoteSessions = useMemo(() => {
    const resolveDrawerIdentity = (input: ServerIdentityInput) => {
      const rawIdentity = resolveServerIdentity(input);
      const onlineIdentity = resolveServerIdentity(input, onlineDrawerServerIdentityAliases);
      if (onlineIdentity.key !== rawIdentity.key || input.daemonHostId?.trim()) {
        return onlineIdentity;
      }
      return resolveServerIdentity(input, drawerServerIdentityAliases);
    };
    const relayHostIds = new Set(
      relayCatalogProjectionDevices.map((device) => device.daemon.hostId.trim()).filter(Boolean),
    );
    const relayCatalogGroups: SessionGroupHistory[] = relayCatalogProjectionDevices.flatMap((device) => {
      const daemonHostId = device.daemon.hostId.trim();
      if (!daemonHostId) {
        return [];
      }
      const catalogSessions = device.daemon.sessions || [];
      const matchingDeviceGroups = sessionGroups.filter((group) => (
        group.daemonHostId?.trim() === daemonHostId
        || resolveDrawerIdentity(group).key === daemonHostId
        || (device.daemon.endpoints || []).some((endpoint) => (
          endpoint.host?.trim() === group.bridgeHost.trim() && endpoint.port === group.bridgePort
        ))
      ));
      const knownBackendBySessionName = new Map<string, 'tmux' | 'herdr' | 'rex'>();
      // When Relay strips `backend` (older Relay server) or `daemonHostId` differs
      // between Relay (`mac-studio`) and direct LAN (`daemon-Macstudio.local-*`),
      // infer the backend from any non-tmux group that owns the exact session name.
      const backendLookupGroups = matchingDeviceGroups.length > 0 ? matchingDeviceGroups : sessionGroups;
      for (const group of backendLookupGroups) {
        const backend = DRAWER_CATALOG_BACKEND_INFER_CHIPS.run(
          DRAWER_CATALOG_BACKEND_INFER_TABLE,
          {
            explicitBackend: group.terminalBackend,
            knownHistoricalBackend: null,
            sessionNameStartsWithRexPrefix: false,
          },
        );
        if (backend === 'tmux') continue;
        for (const name of group.sessionNames) {
          const trimmed = name.trim();
          if (trimmed && !knownBackendBySessionName.has(trimmed)) {
            knownBackendBySessionName.set(trimmed, backend);
          }
        }
      }
      const sessionsByBackend = new Map<'tmux' | 'herdr' | 'rex', typeof catalogSessions>();
      for (const session of catalogSessions) {
        const trimmedName = session.name.trim();
        const backend = DRAWER_CATALOG_BACKEND_INFER_CHIPS.run(
          DRAWER_CATALOG_BACKEND_INFER_TABLE,
          {
            explicitBackend: session.backend,
            knownHistoricalBackend: knownBackendBySessionName.get(trimmedName) ?? null,
            sessionNameStartsWithRexPrefix: trimmedName.startsWith('rex-'),
          },
        );
        const bucket = sessionsByBackend.get(backend) || [];
        bucket.push(session);
        sessionsByBackend.set(backend, bucket);
      }
      if (sessionsByBackend.size === 0) {
        sessionsByBackend.set('tmux', []);
      }
      return [...sessionsByBackend.entries()].map(([groupBackend, backendSessions]) => {
        const existingGroup = sessionGroups.find((group) => {
          if ((group.terminalBackend || 'tmux') !== groupBackend) {
            return false;
          }
          const groupDaemonId = group.daemonHostId?.trim() || '';
          if (groupDaemonId && groupDaemonId !== daemonHostId) {
            return false;
          }
          return (
            groupDaemonId === daemonHostId
            || resolveDrawerIdentity(group).key === daemonHostId
            || (device.daemon.endpoints || []).some((endpoint) => (
              endpoint.host?.trim() === group.bridgeHost.trim() && endpoint.port === group.bridgePort
            ))
            || (groupBackend !== 'tmux' && backendSessions.some((s) => group.sessionNames.includes(s.name.trim())))
          );
        });
        const directEndpoint = (device.daemon.endpoints || []).find((endpoint) => (
          existingGroup?.bridgeHost?.trim()
          && endpoint.host?.trim() === existingGroup.bridgeHost.trim()
          && endpoint.port
        )) || (device.daemon.endpoints || []).find((endpoint) => (
          endpoint.kind === 'lan' && endpoint.host?.trim() && endpoint.port
        )) || (device.daemon.endpoints || []).find((endpoint) => (
          endpoint.kind === 'tailscale' && endpoint.host?.trim() && endpoint.port
        )) || (device.daemon.endpoints || []).find((endpoint) => endpoint.host?.trim() && endpoint.port);
        const sessionNames = [...new Set(
          backendSessions.map((session) => session.name.trim()).filter(Boolean),
        )].sort((left, right) => left.localeCompare(right));
        const sessionCwdByName = Object.fromEntries([
          ...Object.entries(existingGroup?.sessionCwdByName || {}),
          ...backendSessions
            .filter((session) => session.name.trim() && session.cwd?.trim())
            .map((session) => [session.name.trim(), session.cwd!.trim()] as const),
        ].filter(([name]) => sessionNames.includes(name)));
        const sessionIdentityByName = Object.fromEntries([
          ...Object.entries(existingGroup?.sessionIdentityByName || {}),
          ...backendSessions
            .filter((session) => session.name.trim() && session.stableId?.trim())
            .map((session) => [session.name.trim(), session.stableId!.trim()] as const),
        ].filter(([name]) => sessionNames.includes(name)));
        const mergedCollabByName = Object.fromEntries([
          ...Object.entries(existingGroup?.sessionCollabByName || {}),
          ...backendSessions
            .filter((session) => session.name.trim() && session.collab?.role && session.collab?.displayName)
            .map((session) => [session.name.trim(), session.collab!] as const),
        ]);
        // A live catalog row that exists without a collab projection is
        // authoritative. Clear any stored historical role so a deregistered,
        // ambiguous, or failed-resample session stays unclassified instead of
        // resurrecting an obsolete master/worker from history.
        for (const name of sessionNames) {
          const liveSession = backendSessions.find((session) => session.name.trim() === name);
          if (liveSession && !(liveSession.collab?.role && liveSession.collab?.displayName)) {
            delete mergedCollabByName[name];
          }
        }
        const sessionCollabByName = Object.fromEntries(
          Object.entries(mergedCollabByName).filter(([name]) => sessionNames.includes(name)),
        );
        const lastOpenedSessionName = existingGroup?.lastOpenedSessionName?.trim();
        return {
          id: groupBackend === 'tmux' ? `daemon:${daemonHostId}` : `daemon:${daemonHostId}:${groupBackend}`,
          name: device.deviceName.trim() || daemonHostId,
          bridgeHost: directEndpoint?.host?.trim() || existingGroup?.bridgeHost?.trim() || '',
          bridgePort: directEndpoint?.port || existingGroup?.bridgePort || DEFAULT_BRIDGE_PORT,
          daemonHostId,
          terminalBackend: groupBackend,
          authToken: directEndpoint?.authToken || existingGroup?.authToken,
          relayEndpointCandidates: device.daemon.endpoints,
          sessionNames,
          ...(Object.keys(sessionCwdByName).length > 0 ? { sessionCwdByName } : {}),
          ...(Object.keys(sessionIdentityByName).length > 0 ? { sessionIdentityByName } : {}),
          ...(Object.keys(sessionCollabByName).length > 0 ? { sessionCollabByName } : {}),
          missingSessionNames: [],
          lastOpenedSessionName: lastOpenedSessionName && sessionNames.includes(lastOpenedSessionName)
            ? lastOpenedSessionName
            : undefined,
          lastOpenedAt: existingGroup?.lastOpenedAt || 0,
        };
      });
    });
    const relayCatalogGroupBackendKeys = new Set(
      relayCatalogGroups.map((group) => `${group.daemonHostId?.trim() || ''}::${group.terminalBackend || 'tmux'}`),
    );
    const relayCatalogSessionKeys = new Set(
      relayCatalogGroups.flatMap((group) => {
        const backend = group.terminalBackend || 'tmux';
        return group.sessionNames.map((name) => `${backend}::${name.trim()}`);
      }),
    );
    const rexSessionNamesByHost = new Map<string, Set<string>>();
    for (const group of sessionGroups) {
      if (group.terminalBackend !== 'rex') continue;
      const explicitHostId = group.daemonHostId?.trim() || '';
      const resolvedHostId = resolveDrawerIdentity(group).key;
      for (const hostKey of [explicitHostId, resolvedHostId]) {
        if (!hostKey) continue;
        let names = rexSessionNamesByHost.get(hostKey);
        if (!names) {
          names = new Set<string>();
          rexSessionNamesByHost.set(hostKey, names);
        }
        for (const name of group.sessionNames) {
          const trimmed = name.trim();
          if (trimmed) names.add(trimmed);
        }
      }
    }
    const manualHistoryGroups: SessionGroupHistory[] = [];
    for (const group of sessionGroups) {
      const explicitHostId = group.daemonHostId?.trim() || '';
      const resolvedHostId = resolveDrawerIdentity(group).key;
      const groupBackend = group.terminalBackend || 'tmux';
      const isTmuxGroup = groupBackend === 'tmux';
      const coveredByRelaySessionNames = !isTmuxGroup
        && group.sessionNames.length > 0
        && group.sessionNames.every((name) => relayCatalogSessionKeys.has(`${groupBackend}::${name.trim()}`));
      const rexNames = rexSessionNamesByHost.get(explicitHostId) || rexSessionNamesByHost.get(resolvedHostId);
      const filteredNames = isTmuxGroup && rexNames && rexNames.size > 0
        ? group.sessionNames.filter(
            (name) => !(name.trim().startsWith('rex-') && rexNames.has(name.trim())),
          )
        : group.sessionNames;
      const disposition = DRAWER_MANUAL_GROUP_RETENTION_CHIPS.run(
        DRAWER_MANUAL_GROUP_RETENTION_TABLE,
        {
          isTmuxGroup,
          coveredByExplicitBackendKey: relayCatalogGroupBackendKeys.has(`${explicitHostId}::${groupBackend}`),
          coveredByResolvedBackendKey: relayCatalogGroupBackendKeys.has(`${resolvedHostId}::${groupBackend}`),
          coveredByRelaySessionNames,
          coveredByRelayHost: relayHostIds.has(explicitHostId) || relayHostIds.has(resolvedHostId),
          rexShadowMatchCount: group.sessionNames.length - filteredNames.length,
          postShadowFilterSessionCount: filteredNames.length,
        },
      );
      if (disposition === 'retain-as-is') {
        manualHistoryGroups.push(group);
      } else if (disposition === 'retain-stripped-rex-shadows') {
        manualHistoryGroups.push({
          ...group,
          sessionNames: filteredNames,
        });
      }
    }
    const catalogGroups = [...relayCatalogGroups, ...manualHistoryGroups];
    const liveSessionByReuseKey = new Map<string, Session>();
    const liveSessionByDaemonSession = new Map<string, Session>();
    for (const session of sessions) {
      liveSessionByReuseKey.set(
        buildSessionSemanticReuseKey({
          daemonHostId: session.daemonHostId,
          bridgeHost: session.bridgeHost,
          bridgePort: session.bridgePort,
          sessionName: session.sessionName,
          terminalBackend: session.terminalBackend,
          expectedSessionIdentity: session.expectedSessionIdentity,
        }),
        session,
      );
      const daemonKey = session.daemonHostId?.trim() || resolveServerIdentity(session).key;
      if (daemonKey && session.sessionName.trim()) {
        liveSessionByDaemonSession.set(`${daemonKey}::${session.terminalBackend || 'tmux'}::${session.sessionName.trim()}${session.expectedSessionIdentity?.trim() ? `::identity:${session.expectedSessionIdentity}` : ''}`, session);
      }
      const rawIdentity = resolveServerIdentity(session);
      const aliasedIdentity = resolveDrawerIdentity(session);
      if (aliasedIdentity.key && aliasedIdentity.key !== rawIdentity.key) {
        liveSessionByReuseKey.set(
          buildSessionSemanticReuseKey({
            daemonHostId: aliasedIdentity.key,
            bridgeHost: session.bridgeHost,
            bridgePort: session.bridgePort,
            sessionName: session.sessionName,
            terminalBackend: session.terminalBackend,
            expectedSessionIdentity: session.expectedSessionIdentity,
          }),
          session,
        );
      }
    }
    const catalogLiveSessionIds = new Set<string>();
    const targets = new Map<string, {
      target: DrawerRemoteSessionTarget;
      sessionName: string;
    }>();
    const closeTargets = new Map<string, {
      target: DrawerRemoteSessionTarget;
      sessionName: string;
      localSessionId: string | null;
    }>();
    const rowIdByCanonicalSessionKey = new Map<string, string>();
    // 同一物理 endpoint 可能同时存在于 bridge-only 历史组和 daemon 组，
    // canonical key 会因 alias 解析不同而分叉；stable key 做第二层防重。
    const rowIdByStableSessionKey = new Map<string, string>();
    const items: TerminalSessionDrawerItem[] = [];
    for (const group of catalogGroups) {
      const groupBackend = group.terminalBackend || 'tmux';
      const explicitDaemonHostId = group.daemonHostId?.trim() || '';
      const serverIdentity = resolveDrawerIdentity(group);
      const resolvedDaemonHostId = relayDeviceByDaemonHostId.has(serverIdentity.key)
        ? serverIdentity.key
        : explicitDaemonHostId;
      const canonicalGroup = {
        ...group,
        ...(resolvedDaemonHostId ? { daemonHostId: resolvedDaemonHostId } : {}),
      };
      const ownerKey = `${buildSessionSemanticOwnerKey(canonicalGroup)}${buildSessionSemanticBackendKeySuffix(groupBackend)}`;
      for (const sessionName of group.sessionNames) {
        if (!sessionName) {
          continue;
        }
        const relayDevice = resolvedDaemonHostId ? relayDeviceByDaemonHostId.get(resolvedDaemonHostId) || null : null;
        const liveCatalogSession = relayDevice?.daemon.sessions?.find(
          (session) => (session.backend || 'tmux') === groupBackend && session.name.trim() === sessionName.trim(),
        );
        // Prefer the current catalog truth; only fall back to stored history
        // when the live catalog does not cover this session and history has not
        // been authoritatively cleared.
        const sessionCollab = liveCatalogSession?.collab
          ?? (!group.sessionCollabByNameCleared ? group.sessionCollabByName?.[sessionName] : undefined);
        const relayRtcCandidates = getRelayRtcEndpointCandidates(relayDevice?.daemon.endpoints || []);
        const useLiveDaemonTarget = Boolean(relayDevice);
        const liveDirectEndpoint = (relayDevice?.daemon.endpoints || []).find((endpoint) => (
          group.bridgeHost?.trim()
          && endpoint.host?.trim() === group.bridgeHost.trim()
          && endpoint.port
        )) || (relayDevice?.daemon.endpoints || []).find((endpoint) => (
          endpoint.kind === 'lan' && endpoint.host?.trim() && endpoint.port
        )) || (relayDevice?.daemon.endpoints || []).find((endpoint) => (
          endpoint.kind === 'tailscale' && endpoint.host?.trim() && endpoint.port
        )) || (relayDevice?.daemon.endpoints || []).find((endpoint) => endpoint.host?.trim() && endpoint.port);
        const resolvedSessionIdentity = group.sessionIdentityByName?.[sessionName]?.trim()
          || liveCatalogSession?.stableId?.trim()
          || (groupBackend === 'rex' ? sessionName.trim() : '');
        const reuseKey = buildSessionSemanticReuseKey({
          daemonHostId: resolvedDaemonHostId || group.daemonHostId,
          bridgeHost: liveDirectEndpoint?.host?.trim() || group.bridgeHost,
          bridgePort: liveDirectEndpoint?.port || group.bridgePort,
          sessionName,
          terminalBackend: groupBackend,
          expectedSessionIdentity: resolvedSessionIdentity || undefined,
        });
        const liveSession = liveSessionByReuseKey.get(reuseKey)
          || liveSessionByDaemonSession.get(`${resolvedDaemonHostId || group.daemonHostId || serverIdentity.key}::${groupBackend}::${sessionName.trim()}${resolvedSessionIdentity ? `::identity:${resolvedSessionIdentity}` : ''}`)
          || null;
        // 业务 id 保持原语义（本地已打开 → local id，未打开 → remote key）；
        // React key 稳定性改由 stableKey 承担，避免亚秒级连接状态抖动触发整列表重建。
        const id = liveSession?.id || `remote:${ownerKey}::session:${sessionName}`;
        // The catalog came from the currently online daemon. Reuse that
        // daemon's live direct endpoint for the subsequent attach; a saved
        // group endpoint may be stale or point at a different tmux server.
        const targetBridgeHost = useLiveDaemonTarget
          ? liveDirectEndpoint?.host?.trim() || liveSession?.bridgeHost?.trim() || group.bridgeHost
          : group.bridgeHost;
        const targetBridgePort = useLiveDaemonTarget
          ? liveDirectEndpoint?.port || liveSession?.bridgePort || group.bridgePort
          : group.bridgePort;
        const relayEndpointCandidates = relayDevice && relayRtcCandidates.length > 0
          ? relayDevice.daemon.endpoints || relayRtcCandidates
          : group.relayEndpointCandidates || [];
        const canonicalDaemonHostId = resolvedDaemonHostId || group.daemonHostId?.trim() || '';
        const remoteCatalogTarget = {
          name: group.name,
          bridgeHost: targetBridgeHost,
          bridgePort: targetBridgePort,
          terminalBackend: groupBackend,
          ...(resolvedSessionIdentity
            ? { expectedSessionIdentity: resolvedSessionIdentity }
            : {}),
          ...(canonicalDaemonHostId ? { daemonHostId: canonicalDaemonHostId, relayHostId: canonicalDaemonHostId } : {}),
          authToken: liveDirectEndpoint?.authToken || group.authToken,
          ...(relayEndpointCandidates?.length ? { relayEndpointCandidates } : {}),
          ...(relayDevice ? { transportMode: 'auto' as const } : {}),
          sessionNames: group.sessionNames,
        };
        const canonicalSessionRowKey = `${serverIdentity.key}${buildSessionSemanticBackendKeySuffix(groupBackend)}::session:${sessionName}${groupBackend === 'rex' && resolvedSessionIdentity ? `::identity:${resolvedSessionIdentity}` : ''}`;
        const stableKey = `catalog:${canonicalDaemonHostId || `${group.bridgeHost}:${group.bridgePort}`}${buildSessionSemanticBackendKeySuffix(groupBackend)}::session:${sessionName}${groupBackend === 'rex' && resolvedSessionIdentity ? `::identity:${resolvedSessionIdentity}` : ''}`;
        const existingRowId = rowIdByCanonicalSessionKey.get(canonicalSessionRowKey)
          || rowIdByStableSessionKey.get(stableKey);
        if (existingRowId) {
          rowIdByCanonicalSessionKey.set(canonicalSessionRowKey, existingRowId);
          rowIdByStableSessionKey.set(stableKey, existingRowId);
          const existingCloseTarget = closeTargets.get(existingRowId);
          closeTargets.set(existingRowId, {
            target: useLiveDaemonTarget ? remoteCatalogTarget : existingCloseTarget?.target || remoteCatalogTarget,
            sessionName,
            localSessionId: existingCloseTarget?.localSessionId || liveSession?.id || null,
          });
          if (!liveSession && !targets.has(existingRowId)) {
            targets.set(existingRowId, {
              target: remoteCatalogTarget,
              sessionName,
            });
          }
          if (liveSession) {
            catalogLiveSessionIds.add(liveSession.id);
          }
          continue;
        }
        rowIdByCanonicalSessionKey.set(canonicalSessionRowKey, id);
        rowIdByStableSessionKey.set(stableKey, id);
        closeTargets.set(id, {
          target: remoteCatalogTarget,
          sessionName,
          localSessionId: liveSession?.id || null,
        });
        if (liveSession) {
          catalogLiveSessionIds.add(liveSession.id);
        } else {
          targets.set(id, {
            target: remoteCatalogTarget,
            sessionName,
          });
        }
        const displayBackend = resolveSessionDisplayBackend({
          terminalBackend: liveSession?.terminalBackend || groupBackend,
          expectedSessionIdentity: liveSession?.expectedSessionIdentity || group.sessionIdentityByName?.[sessionName],
          sessionName,
        });
        const displayTitle = formatSessionDisplayTitle({
          sessionName,
          customName: liveSession?.customName,
          title: liveSession?.title,
          terminalBackend: displayBackend,
          expectedSessionIdentity: liveSession?.expectedSessionIdentity || group.sessionIdentityByName?.[sessionName],
          collab: sessionCollab,
        });
        items.push({
          id,
          // stableKey 必须不受 relay 身份归并抖动影响（daemonHostId 在 alias 间
          // 振荡会让 ownerKey/identity key 亚秒级变化 → React key 变 → 整列表重建）。
          // 用物理端点（bridgeHost:bridgePort）+ sessionName 作为纯稳定键。
          stableKey,
          title: displayTitle,
          sessionName,
          paneLabel: undefined,
          sessionGroupSlot: null,
          active: false,
          hostKey: serverIdentity.key,
          hostLabel: serverIdentity.label,
          terminalBackend: displayBackend,
          closeDisabled: displayBackend === 'rex' && !liveSession,
          cwd: group.sessionCwdByName?.[sessionName],
          ...(sessionCollab ? { collab: sessionCollab } : {}),
          subtitle: displayBackend === 'rex'
            ? `${serverIdentity.label} · rex`
            : `${serverIdentity.label} · ${sessionName}${formatTerminalBackendSuffix(displayBackend)}`,
        });
      }
    }

    // An open client session is authoritative for the current process. A
    // transiently empty remote catalog must not hide its drawer row (or the
    // rename/close actions attached to that row).
    const trimmedActiveSessionName = activeSession?.sessionName.trim() || '';
    const admitFallbackRow = DRAWER_ACTIVE_FALLBACK_ROW_CHIPS.run(
      DRAWER_ACTIVE_FALLBACK_ROW_TABLE,
      {
        catalogItemCount: items.length,
        hasActiveSession: Boolean(activeSession),
        activeAlreadyInCatalog: Boolean(activeSession && catalogLiveSessionIds.has(activeSession.id)),
        trimmedSessionNameLength: trimmedActiveSessionName.length,
        activeSessionState: activeSession?.state ?? null,
      },
    );
    if (admitFallbackRow && activeSession) {
      const serverIdentity = resolveDrawerIdentity(activeSession);
      const displayBackend = resolveSessionDisplayBackend(activeSession);
      items.push({
        id: activeSession.id,
        stableKey: `local:${activeSession.id}::session:${trimmedActiveSessionName}`,
        title: formatSessionDisplayTitle({
          sessionName: trimmedActiveSessionName,
          customName: activeSession.customName,
          title: activeSession.title,
          terminalBackend: displayBackend,
          expectedSessionIdentity: activeSession.expectedSessionIdentity,
        }),
        sessionName: trimmedActiveSessionName,
        subtitle: displayBackend === 'rex'
          ? `${serverIdentity.label} · rex`
          : `${serverIdentity.label} · ${trimmedActiveSessionName}${formatTerminalBackendSuffix(displayBackend)}`,
        paneLabel: undefined,
        sessionGroupSlot: resolveSessionGroupSlot(activeSession.id),
        active: renderedPaneSessions.some((session) => session.id === activeSession.id),
        hostKey: serverIdentity.key,
        hostLabel: serverIdentity.label,
        terminalBackend: displayBackend,
      });
    }
    return {
      unfilteredItems: items,
      items: filterSessionsByDrawerVisibility(
        items,
        resolvedSessionDrawerFilterConfig,
        (item) => resolveSessionNameForVisibility(item),
        (item) => item.collab,
      ),
      unfilteredItemCount: items.length,
      targets,
      closeTargets,
      catalogLiveSessionIds,
    };
  }, [activeSession, drawerServerIdentityAliases, onlineDrawerServerIdentityAliases, relayCatalogProjectionDevices, relayDeviceByDaemonHostId, renderedPaneSessions, resolveSessionGroupSlot, resolvedSessionDrawerFilterConfig, sessionGroups, sessions]);
  const drawerHosts = useMemo<TerminalSessionDrawerHost[]>(() => {
    const hosts = new Map<string, TerminalSessionDrawerHost>();
    for (const device of relayCatalogProjectionDevices) {
      const hostKey = device.daemon.hostId.trim();
      if (!hostKey) {
        continue;
      }
      hosts.set(hostKey, {
        hostKey,
        hostLabel: formatServerDisplayLabel(device.deviceName.trim() || hostKey) || hostKey,
        connected: device.daemon.connected,
      });
    }
    for (const item of drawerRemoteSessions.items) {
      const hostKey = item.hostKey?.trim();
      if (!hostKey || hosts.has(hostKey)) {
        if (hostKey && hosts.has(hostKey)) {
          const existing = hosts.get(hostKey)!;
          hosts.set(hostKey, { ...existing, connected: true });
        }
        continue;
      }
      hosts.set(hostKey, {
        hostKey,
        hostLabel: formatServerDisplayLabel(item.hostLabel?.trim() || hostKey) || hostKey,
        connected: true,
      });
    }
    return [...hosts.values()].sort((left, right) => {
      const labelDiff = left.hostLabel.localeCompare(right.hostLabel, undefined, { sensitivity: 'base' });
      if (labelDiff !== 0) return labelDiff;
      return left.hostKey.localeCompare(right.hostKey);
    });
  }, [drawerRemoteSessions.items, relayCatalogProjectionDevices]);
  // Host-scoped pre-filter membership and removal reasons. The drawer empty
  // state reads this so a stale hidden name on one host can never describe a
  // genuinely empty or different selected host.
  const drawerHostSummaries = useMemo<TerminalSessionDrawerHostSummary[]>(() => {
    const hiddenNames = new Set(resolvedSessionDrawerFilterConfig.hiddenSessionNames);
    const mode = resolvedSessionDrawerFilterConfig.mode;
    const summaries = new Map<string, TerminalSessionDrawerHostSummary>();
    const ensure = (hostKey: string) => {
      let summary = summaries.get(hostKey);
      if (!summary) {
        summary = {
          hostKey,
          unfilteredSessionCount: 0,
          hiddenSessionCount: 0,
          roleFilteredSessionCount: 0,
        };
        summaries.set(hostKey, summary);
      }
      return summary;
    };
    for (const host of drawerHosts) {
      ensure(host.hostKey);
    }
    for (const item of drawerRemoteSessions.unfilteredItems) {
      const hostKey = item.hostKey?.trim() || UNSCOPED_HOST_GROUP_KEY;
      const summary = ensure(hostKey);
      summary.unfilteredSessionCount += 1;
      const sessionName = resolveSessionNameForVisibility(item).trim();
      const bucket = DRAWER_HOST_SUMMARY_BUCKET_CHIPS.run(
        DRAWER_HOST_SUMMARY_BUCKET_TABLE,
        {
          trimmedSessionNameLength: sessionName.length,
          isExplicitlyHiddenName: hiddenNames.has(sessionName),
          matchesRoleVisibilityMode: sessionMatchesDrawerVisibility(
            classifySessionDrawerVisibility(item.collab),
            mode,
          ),
        },
      );
      if (bucket === 'count-hidden') {
        summary.hiddenSessionCount += 1;
      } else if (bucket === 'count-role-filtered') {
        summary.roleFilteredSessionCount += 1;
      }
    }
    return [...summaries.values()];
  }, [drawerHosts, drawerRemoteSessions.unfilteredItems, resolvedSessionDrawerFilterConfig]);

  return {
    onlineRelayDaemonDevices,
    relayCatalogProjectionDevices,
    relayDeviceByDaemonHostId,
    drawerServerIdentityAliases,
    onlineDrawerServerIdentityAliases,
    resolvedSessionDrawerFilterConfig,
    drawerRemoteSessions,
    drawerHosts,
    drawerHostSummaries,
  };
}
