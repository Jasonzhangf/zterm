import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  formatRemoteWindowAppName,
  isDesktopDisplayTarget,
  projectHostStreamCatalog,
  readRememberedStreamTarget,
  resolveStreamTargetSelectionDecision,
  readRemoteStreamHistory,
  resolveHostStreamCapability,
  resolveSessionSemanticDaemonId,
  sessionSemanticOwnersMatch,
  type RemoteStreamHistoryEntry,
} from '@zterm/shared';
import { DEFAULT_BRIDGE_PORT } from '../lib/mobile-config';
import { AmbientButton } from '../components/ambient';
import { readRemoteWindowHostApp } from '../components/terminal/remote-window-overlay-storage';
import { AmbientInput } from '../components/ambient';
import { hasRelayRtcCandidate } from '../lib/home-connection-projection';
import { useFrozenEntryOrder } from '../lib/frozen-list-order';
import { formatServerDisplayLabel } from '../lib/server-identity';
import {
  SETTINGS_NAVIGATION_HANDOFF_SESSION_TABLE,
  mobileTheme,
  readStoredNetworkPolicy,
  writeStoredNetworkPolicy,
  type RemoteWindowNetworkPolicy,
} from '../lib/mobile-ui';
import type { Host, RemoteWindowStreamTargetManifest, TraversalRelayDeviceSnapshot } from '../lib/types';

export type { ConnectionsHomeActiveSession } from './connections-page-helpers';
import {
  NETWORK_POLICY_OPTIONS,
  buildConnectionsActiveSessionIdentityKey,
  classifyDirectRouteKind,
  getSessionStateSortRank,
  resolveStreamCatalogPostLoadLaunchMode,
  resolveActiveStreamTarget,
  resolveHomeStreamTarget,
  resolveStreamCatalogRetryDelayMs,
  resolveStreamMachineActivationAction,
  type StreamCatalogPostLoadLaunchMode,
  type StreamMachineActivationAction,
  computeServerProbabilityScore,
  contentStyle,
  getHostBadge,
  getHostEndpoint,
  getServerPrefKey,
  getSessionEndpoint,
  getSessionLabel,
  getSessionStateColor,
  getSessionStateLabel,
  HomeBadge,
  isIpLikeServerLabel,
  isTransientStreamCatalogError,
  pageStyle,
  PlusGlyph,
  readAutoResumeStreamEnabled,
  readLastStreamSession,
  readServerAliases,
  readServerUsage,
  resolvePreferredServerName,
  sectionHeaderStyle,
  sectionTitleStyle,
  ServerGlyph,
  SettingsGlyph,
  writeAutoResumeStreamEnabled,
  writeServerAliases,
  writeServerUsage,
  type ConnectionsHomeActiveSession,
  type HostHealthMediaLoad,
  type HostActiveStreamSummary,
  type LastStreamSessionRecord,
  type ServerUsageRecord,
} from './connections-page-helpers';

let coldStartAutoResumeConsumed = false;

interface ConnectionsPageProps {
  savedConnections?: Host[];
  activeSessions?: ConnectionsHomeActiveSession[];
  streamControlSessions?: ConnectionsHomeActiveSession[];
  activeSessionId?: string | null;
  relayDevices?: TraversalRelayDeviceSnapshot[];
  onResumeSession?: (sessionId: string) => void;
  onOpenSavedConnection?: (host: Host) => void;
  onRequestStreamTargets?: (sessionId: string) => Promise<{ requestId: string; targets: RemoteWindowStreamTargetManifest[] }>;
  onConnectStreamTarget?: (sessionId: string, target: RemoteWindowStreamTargetManifest) => void;
  onPrepareStreamHost?: (host: Host) => string | void;
  onOpenSettings: () => void;
  onAddConnection?: () => void;
  focusSettingsButtonNonce?: number;
  onFocusSettingsButtonConsumed?: () => void;
}




interface StreamMachineActivationBehaviorContext {
  readonly selectTarget: () => void;
  readonly reloadCatalogIfBound: () => void;
  readonly prepareHost: () => void;
}

const STREAM_MACHINE_ACTIVATION_OPERATORS: Readonly<
  Record<StreamMachineActivationAction, (ctx: StreamMachineActivationBehaviorContext) => void>
> = Object.freeze({
  'select-and-reload': (ctx) => {
    ctx.selectTarget();
    ctx.reloadCatalogIfBound();
  },
  'select-only': (ctx) => {
    ctx.selectTarget();
  },
  'prepare-host': (ctx) => {
    ctx.prepareHost();
  },
  noop: () => {},
});

interface StreamCatalogPostLoadBehaviorContext {
  readonly openActiveTarget: () => void;
  readonly resumeSaved: () => void;
  readonly autoEnterDefault: () => void;
}

const STREAM_CATALOG_POST_LOAD_OPERATORS: Readonly<
  Record<StreamCatalogPostLoadLaunchMode, (ctx: StreamCatalogPostLoadBehaviorContext) => void>
> = Object.freeze({
  'open-active-target': (ctx) => ctx.openActiveTarget(),
  'resume-saved': (ctx) => ctx.resumeSaved(),
  'auto-enter-default': (ctx) => ctx.autoEnterDefault(),
  none: () => {},
});

export function ConnectionsPage({
  savedConnections = [],
  activeSessions = [],
  streamControlSessions = [],
  activeSessionId = null,
  relayDevices = [],
  onResumeSession,
  onOpenSavedConnection,
  onRequestStreamTargets,
  onConnectStreamTarget,
  onPrepareStreamHost,
  onOpenSettings,
  onAddConnection,
  focusSettingsButtonNonce = 0,
  onFocusSettingsButtonConsumed,
}: ConnectionsPageProps) {
  const settingsEntryRef = useRef<HTMLButtonElement>(null);
  const [serverAliases, setServerAliases] = useState<Record<string, string>>(() => readServerAliases());
  const [serverUsage, setServerUsage] = useState<Record<string, ServerUsageRecord>>(() => readServerUsage());
  const [editingAliasKey, setEditingAliasKey] = useState<string | null>(null);
  const [aliasDraft, setAliasDraft] = useState('');
  const [entryMode, setEntryMode] = useState<'tui' | 'stream'>('tui');
  const [selectedStreamTarget, setSelectedStreamTarget] = useState<{ key: string; label: string; host: Host | null; sessionId: string | null } | null>(null);
  const autoEnterStreamRef = useRef(false);
  const pendingActiveTargetRef = useRef<{ host: Host; targetId?: string } | null>(null);
  const streamLoadGenRef = useRef(0);
  const currentCatalogSessionRef = useRef<string | null>(null);
  const streamRetryTimerRef = useRef<number | null>(null);
  const [streamTargetSnapshot, setStreamTargetSnapshot] = useState<{
    sessionId: string;
    targets: RemoteWindowStreamTargetManifest[];
  } | null>(null);
  const [streamTargetsLoading, setStreamTargetsLoading] = useState(false);
  const [streamTargetsError, setStreamTargetsError] = useState<string | null>(null);
  const [streamSelectionError, setStreamSelectionError] = useState<string | null>(null);
  const [streamConnectError, setStreamConnectError] = useState<string | null>(null);

  useEffect(() => {
    if (!focusSettingsButtonNonce) {
      return;
    }
    settingsEntryRef.current?.focus();
    onFocusSettingsButtonConsumed?.();
  }, [focusSettingsButtonNonce, onFocusSettingsButtonConsumed]);

  const dedupedActiveSessions = useMemo(() => {
    const seen = new Set<string>();
    const deduped: ConnectionsHomeActiveSession[] = [];
    for (const session of activeSessions) {
      const key = buildConnectionsActiveSessionIdentityKey(session);
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(session);
    }
    return deduped;
  }, [activeSessions]);

  const orderedActiveSessions = useFrozenEntryOrder(
    dedupedActiveSessions,
    buildConnectionsActiveSessionIdentityKey,
    (left, right) => {
      if (left.id === activeSessionId) return -1;
      if (right.id === activeSessionId) return 1;
      const rankDiff = getSessionStateSortRank(left.state) - getSessionStateSortRank(right.state);
      if (rankDiff !== 0) return rankDiff;
      return getSessionLabel(left).localeCompare(getSessionLabel(right));
    },
  );

  const allStreamLookupSessions = useMemo(
    () => [...streamControlSessions, ...orderedActiveSessions],
    [orderedActiveSessions, streamControlSessions],
  );
  const [streamHistory] = useState<RemoteStreamHistoryEntry[]>(() => readRemoteStreamHistory());
  const [hostHealthByKey, setHostHealthByKey] = useState<Record<string, HostHealthMediaLoad & { mediaAvailable?: boolean }>>({});

  const resolveHostCanStream = useCallback((host: Host | null, relayDevice?: TraversalRelayDeviceSnapshot | null): boolean => {
    const health = host ? hostHealthByKey[host.id] : undefined;
    const matchedRelay = relayDevice ?? (host ? relayDevices.find((d) => (
      (host.daemonHostId && d.daemon?.hostId === host.daemonHostId)
      || (host.relayHostId && d.daemon?.hostId === host.relayHostId)
      || (host.relayDeviceId && d.deviceId === host.relayDeviceId)
    )) : undefined);
    return resolveHostStreamCapability({
      platform: matchedRelay?.platform,
      daemonVersion: (matchedRelay as { daemonVersion?: string; version?: string } | undefined)?.daemonVersion
        ?? (matchedRelay?.daemon as { version?: string } | undefined)?.version,
      relayApps: (matchedRelay?.daemon as { apps?: ReadonlyArray<{ appId: string; status: 'online' | 'busy' | 'degraded' | 'offline'; capabilities: string[] }> } | undefined)?.apps,
      healthMediaAvailable: health?.mediaAvailable,
    });
  }, [hostHealthByKey, relayDevices]);

  const streamableMachines = useMemo(() => {
    const byKey = new Map<string, { key: string; label: string; sessionId: string | null; host: Host | null }>();
    for (const session of allStreamLookupSessions) {
      if (session.state !== 'connected') continue;
      const matchedHost = savedConnections.find((host) => sessionSemanticOwnersMatch(host, session)) || null;
      if (!resolveHostCanStream(matchedHost)) continue;
      const key = (session.daemonHostId || session.connectionName || `${session.bridgeHost}:${session.bridgePort}` || session.id).trim();
      if (!byKey.has(key)) {
        byKey.set(key, {
          key,
          label: matchedHost
            ? resolvePreferredServerName(matchedHost, relayDevices)
            : (session.connectionName && !isIpLikeServerLabel(session.connectionName)
              ? session.connectionName
              : getSessionLabel(session)),
          sessionId: session.id,
          host: matchedHost,
        });
      }
    }
    for (const device of relayDevices) {
      if (!device.daemon?.connected) continue;
      const matchedHost = savedConnections.find((h) => (
        resolveSessionSemanticDaemonId(h) === device.daemon.hostId
        || (!resolveSessionSemanticDaemonId(h) && h.relayDeviceId === device.deviceId)
      )) || null;
      if (!resolveHostCanStream(matchedHost, device)) continue;
      const key = (device.daemon.hostId || device.deviceId || device.deviceName).trim();
      if (byKey.has(key)) continue;
      byKey.set(key, {
        key,
        label: matchedHost ? resolvePreferredServerName(matchedHost, relayDevices) : device.deviceName,
        sessionId: null,
        host: matchedHost,
      });
    }
    for (const host of savedConnections) {
      if (!hostHealthByKey[host.id] || !resolveHostCanStream(host)) continue;
      const key = getServerPrefKey(host);
      if (byKey.has(key) || [...byKey.values()].some((machine) => machine.host?.id === host.id)) continue;
      byKey.set(key, { key, label: resolvePreferredServerName(host, relayDevices), sessionId: null, host });
    }
    return Array.from(byKey.values());
  }, [allStreamLookupSessions, hostHealthByKey, relayDevices, resolveHostCanStream, savedConnections]);

  const resolvedStreamMachine = useMemo(() => {
    if (!selectedStreamTarget) {
      return null;
    }
    const connectedSessions = allStreamLookupSessions.filter((session) => session.state === 'connected');
    const { host, sessionId, key } = selectedStreamTarget;
    const connectedSession = connectedSessions.find((session) => (
      (!sessionId || session.id === sessionId)
      && (host ? sessionSemanticOwnersMatch(host, session) : session.daemonHostId === key)
    ));
    return {
      ...selectedStreamTarget,
      sessionId: connectedSession?.id ?? null,
    };
  }, [allStreamLookupSessions, selectedStreamTarget]);
  const resolvedStreamSessionId = resolvedStreamMachine?.sessionId ?? null;
  const streamCapabilityAvailable = Boolean(resolvedStreamMachine && streamableMachines.some((machine) => (
    machine.key === resolvedStreamMachine.key
    || (resolvedStreamMachine.host && machine.host?.id === resolvedStreamMachine.host.id)
  )));
  const catalogSessionId = entryMode === 'stream' && streamCapabilityAvailable && onRequestStreamTargets
    ? resolvedStreamSessionId
    : null;
  const currentStreamTargets = catalogSessionId && streamTargetSnapshot?.sessionId === catalogSessionId
    ? streamTargetSnapshot.targets
    : undefined;
  const streamCatalog = projectHostStreamCatalog({
    available: Boolean(catalogSessionId),
    loading: streamTargetsLoading,
    failed: Boolean(streamTargetsError),
    targetCount: currentStreamTargets?.length,
  });
  useLayoutEffect(() => {
    if (currentCatalogSessionRef.current && !catalogSessionId) {
      pendingActiveTargetRef.current = null;
      pendingResumeRecordRef.current = null;
      autoEnterStreamRef.current = false;
    }
    currentCatalogSessionRef.current = catalogSessionId;
    streamLoadGenRef.current += 1;
    setStreamTargetSnapshot(null);
  }, [catalogSessionId, resolvedStreamMachine?.key]);

  const resolvedStreamPendingSession = useMemo(() => {
    if (!resolvedStreamMachine) return null;
    return allStreamLookupSessions.find((session) => (
      (!selectedStreamTarget?.sessionId || session.id === selectedStreamTarget.sessionId)
      && (resolvedStreamMachine.host
        ? sessionSemanticOwnersMatch(resolvedStreamMachine.host, session)
        : session.daemonHostId === resolvedStreamMachine.key)
    )) || null;
  }, [allStreamLookupSessions, resolvedStreamMachine, selectedStreamTarget]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (window.scrollY > 0 || window.scrollX > 0) {
      window.scrollTo(0, 0);
    }
    if (document.documentElement.scrollTop > 0 || document.documentElement.scrollLeft > 0) {
      document.documentElement.scrollTop = 0;
      document.documentElement.scrollLeft = 0;
    }
    if (document.body.scrollTop > 0 || document.body.scrollLeft > 0) {
      document.body.scrollTop = 0;
      document.body.scrollLeft = 0;
    }
  }, []);

  useEffect(() => {
    setStreamConnectError(null);
    setStreamTargetsError(null);
  }, [selectedStreamTarget?.key]);

  useEffect(() => {
    if (entryMode !== 'stream' || !resolvedStreamMachine || resolvedStreamSessionId) {
      return;
    }
    const pendingError = resolvedStreamPendingSession?.error?.trim();
    if (pendingError) {
      setStreamConnectError(pendingError);
      return;
    }
    const targetLabel = resolvedStreamMachine.label;
    const timer = window.setTimeout(() => {
      setStreamConnectError((current) => current || `连接 ${targetLabel} 超时，请检查网络后重试`);
    }, 12_000);
    return () => window.clearTimeout(timer);
  }, [entryMode, resolvedStreamMachine?.key, resolvedStreamMachine?.label, resolvedStreamPendingSession?.error, resolvedStreamSessionId]);

  const triggerPrepareStreamHost = (machine: { key: string; label: string; host: Host | null }) => {
    if (!machine.host || !onPrepareStreamHost) return;
    streamLoadGenRef.current += 1;
    setStreamTargetSnapshot(null);
    setStreamConnectError(null);
    setStreamTargetsError(null);
    setStreamTargetsLoading(false);
    setSelectedStreamTarget({ ...machine, sessionId: null });
    try {
      const pendingId = onPrepareStreamHost(machine.host);
      if (typeof pendingId === 'string' && pendingId) {
        setSelectedStreamTarget({ ...machine, sessionId: pendingId });
      }
    } catch (error) {
      setStreamConnectError(error instanceof Error ? error.message : `连接 ${machine.label} 失败`);
    }
  };

  const [lastStreamSession] = useState<LastStreamSessionRecord | null>(() => readLastStreamSession());
  const [autoResumeStream, setAutoResumeStream] = useState<boolean>(() => readAutoResumeStreamEnabled());
  const [networkPolicy, setNetworkPolicy] = useState<RemoteWindowNetworkPolicy>(() => readStoredNetworkPolicy());
  const pendingResumeRecordRef = useRef<LastStreamSessionRecord | null>(null);
  const didAutoResumeOnMountRef = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof fetch !== 'function') return undefined;
    if (savedConnections.length === 0) return undefined;
    let cancelled = false;
    const probeSingleCandidate = async (candidateHost: string, port: number, expectedDaemonId: string): Promise<(HostHealthMediaLoad & { mediaAvailable?: boolean }) | null> => {
      const startedAt = Date.now();
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 1500);
      try {
        const res = await fetch(`http://${candidateHost}:${port}/health`, {
          signal: controller.signal,
        });
        if (!res.ok) return null;
        const data = (await res.json()) as {
          daemonHostId?: string;
          mediaAvailable?: boolean;
          mediaLoad?: Partial<HostHealthMediaLoad>;
        };
        if (expectedDaemonId && data?.daemonHostId && data.daemonHostId !== expectedDaemonId) return null;
        const ml = data?.mediaLoad;
        if (!ml && typeof data?.mediaAvailable !== 'boolean') return null;
        return {
          probedHost: candidateHost,
          routeKind: classifyDirectRouteKind(candidateHost),
          rttMs: Math.max(1, Date.now() - startedAt),
          ...(typeof data?.mediaAvailable === 'boolean' ? { mediaAvailable: data.mediaAvailable } : {}),
          onlineClients: Number(ml?.onlineClients ?? 0),
          activeEncoders: Number(ml?.activeEncoders ?? 0),
          activeStreamsCount: Number(ml?.activeStreamsCount ?? 0),
          totalOutboundMbps: Number(ml?.totalOutboundMbps ?? 0),
          maxUplinkMbps: Number(ml?.maxUplinkMbps ?? 24),
          activeStreams: Array.isArray(ml?.activeStreams) ? ml.activeStreams : [],
        };
      } catch {
        return null;
      } finally {
        window.clearTimeout(timer);
      }
    };
    const probeAll = async () => {
      const updates: Record<string, HostHealthMediaLoad> = {};
      await Promise.all(
        savedConnections.map(async (host) => {
          const bridgePort = host.bridgePort || DEFAULT_BRIDGE_PORT;
          const candidateSet = new Set<string>();
          if (host.bridgeHost?.trim()) candidateSet.add(host.bridgeHost.trim());
          if (host.tailscaleHost?.trim()) candidateSet.add(host.tailscaleHost.trim());
          if (host.ipv4Host?.trim()) candidateSet.add(host.ipv4Host.trim());
          for (const c of host.relayEndpointCandidates || []) {
            if ((c.kind === 'lan' || c.kind === 'tailscale') && c.host?.trim()) {
              candidateSet.add(c.host.trim());
            }
          }
          const candidates = Array.from(candidateSet);
          if (candidates.length === 0) return;
          const results = await Promise.all(
            candidates.map((cand) => probeSingleCandidate(cand, bridgePort, resolveSessionSemanticDaemonId(host))),
          );
          const reachable = results.filter((r): r is HostHealthMediaLoad => r !== null);
          if (reachable.length === 0) return;
          reachable.sort((a, b) => a.rttMs - b.rttMs);
          updates[host.id] = reachable[0]!;
        }),
      );
      if (!cancelled) {
        setHostHealthByKey(updates);
      }
    };
    void probeAll();
    const interval = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void probeAll();
    }, 10_000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [savedConnections]);

  const launchStreamTarget = (sessionId: string, target: RemoteWindowStreamTargetManifest) => {
    if (currentCatalogSessionRef.current !== sessionId) return;
    onConnectStreamTarget?.(sessionId, target);
  };

  const readMachineSuccessfulApp = (machine: { key: string; sessionId: string | null; host: Host | null }) => {
    const session = allStreamLookupSessions.find((item) => item.id === machine.sessionId);
    // Same identity passed by TerminalPage to the overlay, including legacy sessions without daemonHostId.
    const hostId = session?.daemonHostId || session?.hostId || machine.host?.daemonHostId || machine.host?.relayHostId;
    return hostId ? readRemoteWindowHostApp(hostId) : null;
  };

  const findRecordedStreamMachine = (record: LastStreamSessionRecord) => (
    streamableMachines.find((machine) => machine.key === record.machineKey)
    ?? streamableMachines.find(({ host }) => host?.daemonHostId === record.machineKey || host?.relayHostId === record.machineKey)
    ?? streamableMachines.find((machine) => record.hostId && machine.host?.id === record.hostId)
  );
  const matchedLastStreamMachine = lastStreamSession ? findRecordedStreamMachine(lastStreamSession) : undefined;
  const lastSuccessfulApp = matchedLastStreamMachine ? readMachineSuccessfulApp(matchedLastStreamMachine) : null;

  const executeStreamMachineActivation = (
    machine: { key: string; label: string; sessionId: string | null; host: Host | null },
    shouldReloadBoundCatalog: boolean,
    fallbackSelectWhenUnprepared: boolean,
  ) => {
    const action = resolveStreamMachineActivationAction({
      hasSessionId: Boolean(machine.sessionId),
      shouldReloadBoundCatalog,
      canPrepareHost: Boolean(machine.host && onPrepareStreamHost),
      fallbackSelectWhenUnprepared,
    });
    STREAM_MACHINE_ACTIVATION_OPERATORS[action]({
      selectTarget: () => setSelectedStreamTarget(machine),
      reloadCatalogIfBound: () => {
        if (machine.sessionId) void loadStreamTargets(machine.sessionId, 0, machine.host);
      },
      prepareHost: () => triggerPrepareStreamHost(machine),
    });
  };

  const handleResumeLastStream = (record: LastStreamSessionRecord) => {
    pendingActiveTargetRef.current = null;
    const machine = findRecordedStreamMachine(record);
    if (!machine) return;
    streamLoadGenRef.current += 1;
    setStreamTargetSnapshot(null);
    setEntryMode('stream');
    setStreamConnectError(null);
    pendingResumeRecordRef.current = record;
    autoEnterStreamRef.current = false;
    executeStreamMachineActivation(
      machine,
      Boolean(machine.sessionId && entryMode === 'stream' && resolvedStreamSessionId === machine.sessionId),
      false,
    );
  };

  useEffect(() => {
    if (coldStartAutoResumeConsumed || didAutoResumeOnMountRef.current || !autoResumeStream || !lastStreamSession || !matchedLastStreamMachine || lastSuccessfulApp?.active === false) {
      return;
    }
    coldStartAutoResumeConsumed = true;
    didAutoResumeOnMountRef.current = true;
    handleResumeLastStream(lastStreamSession);
  }, [autoResumeStream, lastStreamSession, matchedLastStreamMachine, lastSuccessfulApp?.active]);

  useEffect(() => {
    if (typeof document === 'undefined' || !autoResumeStream || !lastStreamSession || !matchedLastStreamMachine || lastSuccessfulApp?.active === false) {
      return undefined;
    }
    let wasHidden = document.visibilityState === 'hidden';
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        wasHidden = true;
        return;
      }
      if (wasHidden && document.visibilityState === 'visible') {
        wasHidden = false;
        handleResumeLastStream(lastStreamSession);
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [autoResumeStream, lastStreamSession, matchedLastStreamMachine, lastSuccessfulApp?.active]);

  useEffect(() => () => {
    currentCatalogSessionRef.current = null;
    streamLoadGenRef.current += 1;
    if (streamRetryTimerRef.current !== null) {
      window.clearTimeout(streamRetryTimerRef.current);
      streamRetryTimerRef.current = null;
    }
  }, []);

  const loadStreamTargets = async (
    sessionId: string,
    attempt = 0,
    ownerHostOverride?: Host | null,
  ) => {
    if (!onRequestStreamTargets || currentCatalogSessionRef.current !== sessionId) {
      return;
    }
    if (streamRetryTimerRef.current !== null) {
      window.clearTimeout(streamRetryTimerRef.current);
      streamRetryTimerRef.current = null;
    }
    const reqGen = attempt === 0 ? ++streamLoadGenRef.current : streamLoadGenRef.current;
    setStreamTargetsLoading(true);
    setStreamTargetsError(null);
    setStreamSelectionError(null);
    let scheduledRetry = false;
    try {
      const response = await onRequestStreamTargets(sessionId);
      if (streamLoadGenRef.current !== reqGen || currentCatalogSessionRef.current !== sessionId) {
        return;
      }
      setStreamTargetSnapshot({ sessionId, targets: response.targets });
      const catalog = projectHostStreamCatalog({
        available: currentCatalogSessionRef.current === sessionId,
        targetCount: response.targets.length,
      });
      if (!catalog.availableOperations.includes('startStream') && !pendingActiveTargetRef.current) {
        pendingResumeRecordRef.current = null;
        autoEnterStreamRef.current = false;
        return;
      }
      const launchMode = resolveStreamCatalogPostLoadLaunchMode({
        canConnect: Boolean(onConnectStreamTarget),
        hasPendingResume: Boolean(pendingResumeRecordRef.current),
        hasAutoEnter: Boolean(autoEnterStreamRef.current),
        hasPendingActiveTarget: Boolean(pendingActiveTargetRef.current),
      });
      STREAM_CATALOG_POST_LOAD_OPERATORS[launchMode]({
        openActiveTarget: () => {
          const intent = pendingActiveTargetRef.current;
          pendingActiveTargetRef.current = null;
          if (!intent) return;
          const matched = resolveActiveStreamTarget(response.targets, intent.targetId);
          if (!resolvedStreamMachine?.host || !sessionSemanticOwnersMatch(intent.host, resolvedStreamMachine.host)) {
            setStreamSelectionError('活跃串流目标所属主机已变化，请重新选择');
            return;
          }
          if (!matched) {
            setStreamSelectionError(intent.targetId?.trim()
              ? '活跃串流目标已消失或身份不唯一，请从目录重新选择'
              : '活跃串流目标缺少身份，请从目录手动选择');
            return;
          }
          launchStreamTarget(sessionId, matched);
        },
        resumeSaved: () => {
          const record = pendingResumeRecordRef.current;
          pendingResumeRecordRef.current = null;
          if (!record) return;
          const successfulApp = resolvedStreamMachine ? readMachineSuccessfulApp(resolvedStreamMachine) : null;
          const matched = resolveHomeStreamTarget(response.targets, successfulApp, record, () => null);
          if (matched) {
            launchStreamTarget(sessionId, matched);
          } else if (successfulApp) {
            setStreamSelectionError('上次成功串流的 App 已消失或窗口不唯一，请从目录重新选择');
          }
        },
        autoEnterDefault: () => {
          autoEnterStreamRef.current = false;
          const hostKey = resolvedStreamMachine?.key || sessionId;
          const successfulApp = resolvedStreamMachine ? readMachineSuccessfulApp(resolvedStreamMachine) : null;
          const defaultTarget = resolveHomeStreamTarget(response.targets, successfulApp, null, () => resolveStreamTargetSelectionDecision({
            targets: response.targets,
            remembered: readRememberedStreamTarget(hostKey),
          }));
          if (defaultTarget && !isDesktopDisplayTarget(defaultTarget)) {
            launchStreamTarget(sessionId, defaultTarget);
          } else if (successfulApp && !defaultTarget) {
            setStreamSelectionError('上次成功串流的 App 已消失或窗口不唯一，请从目录重新选择');
          }
        },
      });
    } catch (error) {
      if (streamLoadGenRef.current !== reqGen) {
        return;
      }
      const rawMessage = error instanceof Error ? error.message : '读取可串流窗口失败';
      const retryDelayMs = isTransientStreamCatalogError(rawMessage)
        ? resolveStreamCatalogRetryDelayMs(attempt)
        : null;
      if (retryDelayMs !== null) {
        const ownerHost = ownerHostOverride ?? resolvedStreamMachine?.host ?? matchedLastStreamMachine?.host ?? null;
        if (attempt === 0 && ownerHost && onPrepareStreamHost) {
          try {
            const prepared = onPrepareStreamHost(ownerHost);
            if (typeof prepared === 'string' && prepared.trim() && prepared.trim() !== sessionId) {
              setSelectedStreamTarget((current) => current && { ...current, sessionId: prepared.trim() });
              return;
            }
          } catch {
            // Keep retrying with existing sessionId while transport recovers.
          }
        }
        scheduledRetry = true;
        streamRetryTimerRef.current = window.setTimeout(() => {
          streamRetryTimerRef.current = null;
          if (streamLoadGenRef.current !== reqGen) return;
          void loadStreamTargets(sessionId, attempt + 1, ownerHost);
        }, retryDelayMs);
        return;
      }
      setStreamTargetsError(
        isTransientStreamCatalogError(rawMessage)
          ? '连接恢复超时，请点击「刷新」重试'
          : rawMessage,
      );
    } finally {
      if (streamLoadGenRef.current === reqGen && !scheduledRetry) {
        setStreamTargetsLoading(false);
      }
    }
  };

  useEffect(() => {
    if (catalogSessionId) void loadStreamTargets(catalogSessionId);
  }, [catalogSessionId, resolvedStreamMachine?.key, onRequestStreamTargets]);

  const dismissStreamCatalog = () => {
    setStreamSelectionError(null);
    pendingActiveTargetRef.current = null;
    currentCatalogSessionRef.current = null;
    streamLoadGenRef.current += 1;
    pendingResumeRecordRef.current = null;
    autoEnterStreamRef.current = false;
    if (streamRetryTimerRef.current !== null) {
      window.clearTimeout(streamRetryTimerRef.current);
      streamRetryTimerRef.current = null;
    }
    setStreamTargetSnapshot(null);
    setStreamTargetsLoading(false);
    setSelectedStreamTarget(null);
    setEntryMode('tui');
  };

  const handleSelectStreamServer = (host: Host, activeStream?: HostActiveStreamSummary) => {
    setStreamSelectionError(null);
    pendingActiveTargetRef.current = activeStream ? { host, targetId: activeStream.targetId } : null;
    setEntryMode('stream');
    recordServerUsage(host);
    streamLoadGenRef.current += 1;
    pendingResumeRecordRef.current = null;
    setStreamTargetSnapshot(null);
    setStreamConnectError(null);
    setStreamTargetsError(null);
    setStreamTargetsLoading(false);
    const key = getServerPrefKey(host);
    const label = serverAliases[key] || formatServerDisplayLabel(host.name) || host.name;
    const connectedSession = (onPrepareStreamHost ? streamControlSessions : allStreamLookupSessions).find((session) => (
      session.state === 'connected' && sessionSemanticOwnersMatch(host, session)
    ));
    if (connectedSession) {
      setSelectedStreamTarget({ key, label, host, sessionId: connectedSession.id });
      autoEnterStreamRef.current = !activeStream;
      if (entryMode === 'stream' && resolvedStreamSessionId === connectedSession.id) {
        void loadStreamTargets(connectedSession.id, 0, host);
      }
      return;
    }
    autoEnterStreamRef.current = !activeStream;
    triggerPrepareStreamHost({ key, label, host });
  };

  // Freeze server card order on page entry: sorted once with smoothed usage/recency
  // score, never reshuffled while the user is interacting with the page.
  const entryNowMsRef = useRef<number>(Date.now());
  const orderedSavedConnections = useFrozenEntryOrder(
    savedConnections,
    (host) => host.id,
    (left, right) => {
      const nowMs = entryNowMsRef.current;
      const leftScore = computeServerProbabilityScore(left, serverUsage[getServerPrefKey(left)], nowMs);
      const rightScore = computeServerProbabilityScore(right, serverUsage[getServerPrefKey(right)], nowMs);
      if (rightScore !== leftScore) {
        return rightScore - leftScore;
      }
      const timeDelta = (right.lastConnected || right.createdAt) - (left.lastConnected || left.createdAt);
      return timeDelta || left.name.localeCompare(right.name);
    },
  );

  const recordServerUsage = (host: Host) => {
    const key = getServerPrefKey(host);
    setServerUsage((current) => {
      const prev = current[key];
      const next = {
        ...current,
        [key]: {
          count: (prev?.count ?? 0) + 1,
          lastUsedAt: Date.now(),
          ...(prev?.pinned ? { pinned: true } : {}),
        },
      };
      writeServerUsage(next);
      return next;
    });
  };

  const handleOpenServerWithUsage = (host: Host) => {
    recordServerUsage(host);
    onOpenSavedConnection?.(host);
  };

  const handleToggleServerFavorite = (host: Host) => {
    const key = getServerPrefKey(host);
    setServerUsage((current) => {
      const prev = current[key];
      const next = {
        ...current,
        [key]: {
          count: prev?.count ?? 0,
          lastUsedAt: prev?.lastUsedAt ?? (host.lastConnected || 0),
          pinned: !Boolean(prev?.pinned || host.pinned),
        },
      };
      writeServerUsage(next);
      return next;
    });
  };

  const handleSaveAlias = (key: string) => {
    const trimmed = aliasDraft.trim();
    setServerAliases((current) => {
      const next = { ...current };
      if (trimmed) {
        next[key] = trimmed;
      } else {
        delete next[key];
      }
      writeServerAliases(next);
      return next;
    });
    setEditingAliasKey(null);
    setAliasDraft('');
  };

  return (
    <main
      data-testid="connections-home"
      className="connections-home-shell"
      style={pageStyle}
    >
      <div style={contentStyle}>
        <header
          data-testid="connections-home-header"
          style={{
            position: 'sticky',
            top: 0,
            zIndex: 4,
            margin: `calc(${mobileTheme.safeArea.top} * -1) -16px 0`,
            padding: `${mobileTheme.safeArea.top} 16px 14px`,
            backgroundColor: 'color-mix(in srgb, var(--zterm-settings-background) 94%, transparent)',
            backdropFilter: 'blur(14px)',
            borderBottom: `1px solid ${mobileTheme.colors.lightBorder}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0 }}>
            <div
              aria-hidden="true"
              style={{
                width: '48px',
                height: '48px',
                borderRadius: '16px',
                backgroundColor: 'var(--zterm-skeu-material-active)',
                color: 'var(--zterm-settings-accent)',
                display: 'grid',
                placeItems: 'center',
                fontSize: '18px',
                fontWeight: 950,
                boxShadow: 'var(--zterm-settings-shadow)',
                flex: '0 0 auto',
              }}
            >
              &gt;_
            </div>
            <div style={{ minWidth: 0 }}>
              <h1 style={{ margin: 0, fontSize: '22px', lineHeight: 1.05, fontWeight: 920, letterSpacing: 0 }}>
                zterm
              </h1>
              <div style={{ marginTop: '5px', display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
                <HomeBadge>{`${orderedSavedConnections.length} 台服务器`}</HomeBadge>
                {orderedActiveSessions.length > 0 ? <HomeBadge>{`${orderedActiveSessions.length} 个活跃会话`}</HomeBadge> : null}
              </div>
            </div>
          </div>
          <AmbientButton
            variant="settings"
            data-connections-settings-entry="true"
            ref={settingsEntryRef}
            aria-label="设置和升级"
            title="设置和升级"
            onClick={onOpenSettings}
          >
            <SettingsGlyph />
            <span>设置</span>
          </AmbientButton>
        </header>

        <div
          data-testid="home-network-policy-bar"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            padding: '6px 10px',
            borderRadius: '12px',
            border: '1px solid var(--zterm-panel-border)',
            background: 'var(--zterm-panel-surface)',
            minWidth: 0,
          }}
        >
          <span style={{ fontSize: '12px', fontWeight: 800, color: mobileTheme.colors.lightMuted, whiteSpace: 'nowrap' }}>
            网络策略
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px', minWidth: 0 }}>
            {NETWORK_POLICY_OPTIONS.map((option) => {
              const active = networkPolicy === option.id;
              return (
                <AmbientButton
                  key={option.id}
                  type="button"
                  data-testid={`network-policy-${option.id}`}
                  aria-pressed={active}
                  onClick={() => {
                    setNetworkPolicy(option.id);
                    writeStoredNetworkPolicy(option.id);
                  }}
                  style={{
                    height: '28px',
                    padding: '0 9px',
                    borderRadius: '8px',
                    fontSize: '11px',
                    fontWeight: active ? 850 : 700,
                    whiteSpace: 'nowrap',
                    border: active ? '1px solid var(--zterm-panel-accent-border)' : '1px solid transparent',
                    background: active ? 'var(--zterm-panel-active)' : 'transparent',
                    color: active ? 'var(--zterm-panel-accent)' : mobileTheme.colors.lightMuted,
                    cursor: 'pointer',
                  }}
                >
                  {option.label}
                </AmbientButton>
              );
            })}
          </div>
        </div>

        {lastStreamSession && matchedLastStreamMachine ? (
          <div
            data-testid="resume-last-stream-card"
            className="zterm-skeu-card"
            style={{
              padding: '10px 12px',
              borderRadius: '14px',
              border: '1px solid var(--zterm-panel-accent-border)',
              background: 'var(--zterm-panel-surface)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              minWidth: 0,
              maxWidth: '100%',
              boxSizing: 'border-box',
              overflow: 'hidden',
            }}
          >
            <div style={{ minWidth: 0, flex: '1 1 auto' }}>
              <div style={{ fontSize: '13px', fontWeight: 850, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {matchedLastStreamMachine.label} · {(lastSuccessfulApp && lastSuccessfulApp.appBundleId !== lastStreamSession.appBundleId
                  ? lastSuccessfulApp.appBundleId : lastStreamSession.title).split(' - ')[0].slice(0, 18)}
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
              <AmbientButton
                type="button"
                data-testid="auto-resume-last-stream-toggle"
                aria-pressed={autoResumeStream}
                onClick={() => {
                  const next = !autoResumeStream;
                  coldStartAutoResumeConsumed = true;
                  setAutoResumeStream(next);
                  writeAutoResumeStreamEnabled(next);
                }}
                style={{
                  height: '32px',
                  padding: '0 10px',
                  borderRadius: '9px',
                  fontSize: '12px',
                  fontWeight: 700,
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                  border: autoResumeStream ? '1px solid var(--zterm-panel-accent-border)' : '1px solid var(--zterm-panel-border)',
                  background: autoResumeStream ? 'var(--zterm-panel-active)' : 'transparent',
                  color: autoResumeStream ? 'var(--zterm-panel-accent)' : mobileTheme.colors.lightMuted,
                }}
              >
                {autoResumeStream ? '自动:开' : '自动:关'}
              </AmbientButton>
              <AmbientButton
                type="button"
                data-testid="resume-last-stream-button"
                onClick={() => handleResumeLastStream(lastStreamSession)}
                style={{
                  height: '32px',
                  padding: '0 14px',
                  borderRadius: '9px',
                  fontSize: '12px',
                  fontWeight: 800,
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                  border: '1px solid var(--zterm-panel-accent-border)',
                  background: 'var(--zterm-panel-active)',
                  color: 'var(--zterm-panel-accent)',
                }}
              >
                恢复
              </AmbientButton>
            </div>
          </div>
        ) : null}

        {entryMode === 'stream' ? (
          <section aria-label="串流入口" data-testid="home-stream-entry-panel" style={{ display: 'grid', gap: '12px' }}>
            {streamableMachines.length === 0 && orderedSavedConnections.length === 0 ? (
              <div
                className="zterm-skeu-card"
                style={{
                  padding: '20px 18px',
                  display: 'grid',
                  gap: '10px',
                  textAlign: 'center',
                }}
              >
                <div style={{ fontSize: '15px', fontWeight: 850 }}>暂无已连接的可串流机器</div>
                <div style={{ fontSize: '13px', color: mobileTheme.colors.lightMuted }}>
                  请先添加或连接一台 Mac 或桌面主机，再选择桌面或应用窗口进行串流。
                </div>
                <div>
                  <AmbientButton type="button" variant="accent" onClick={dismissStreamCatalog}>
                    返回终端列表
                  </AmbientButton>
                </div>
              </div>
            ) : (
              <>
                {orderedSavedConnections.length === 0 && streamableMachines.length > 0 ? (
                  <>
                    <div style={sectionHeaderStyle}>
                      <h2 style={sectionTitleStyle}>可串流机器</h2>
                      <span style={{ color: mobileTheme.colors.lightMuted, fontSize: '12px', fontWeight: 800 }}>
                        {streamableMachines.length}
                      </span>
                    </div>
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      {streamableMachines.map((machine) => {
                        const selected = machine.key === resolvedStreamMachine?.key;
                        return (
                          <AmbientButton
                            key={machine.key}
                            type="button"
                            data-testid="stream-entry-machine-chip"
                            onClick={() => {
                              pendingActiveTargetRef.current = null;
                              setStreamConnectError(null);
                              streamLoadGenRef.current += 1;
                              pendingResumeRecordRef.current = null;
                              autoEnterStreamRef.current = false;
                              setStreamTargetSnapshot(null);
                              executeStreamMachineActivation(
                                machine,
                                Boolean(machine.sessionId && currentCatalogSessionRef.current === machine.sessionId),
                                true,
                              );
                            }}
                            style={{
                              height: '36px',
                              padding: '0 12px',
                              borderRadius: '10px',
                              border: selected ? '1px solid var(--zterm-panel-accent-border)' : '1px solid var(--zterm-panel-border)',
                              background: selected ? 'var(--zterm-panel-active)' : 'var(--zterm-panel-surface)',
                              color: selected ? 'var(--zterm-panel-accent)' : 'var(--zterm-panel-text)',
                              fontWeight: 800,
                              fontSize: '13px',
                            }}
                          >
                            {machine.label}
                          </AmbientButton>
                        );
                      })}
                    </div>
                  </>
                ) : null}
                {resolvedStreamMachine && !resolvedStreamSessionId ? (
                  <div
                    data-testid="stream-entry-status"
                    style={{
                      padding: '10px 12px',
                      borderRadius: '12px',
                      border: '1px solid var(--zterm-panel-border)',
                      background: 'var(--zterm-panel-surface)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '10px',
                      fontSize: '13px',
                    }}
                  >
                    <span style={{ color: streamConnectError || resolvedStreamPendingSession?.state === 'error' || resolvedStreamPendingSession?.state === 'disconnected' ? 'var(--zterm-settings-danger)' : mobileTheme.colors.lightMuted }}>
                      {streamConnectError
                        ? `连接失败：${streamConnectError}`
                        : resolvedStreamPendingSession?.state === 'error' || resolvedStreamPendingSession?.state === 'disconnected'
                          ? `连接 ${resolvedStreamMachine.label} 失败或已断开，请重试`
                          : `正在连接 ${resolvedStreamMachine.label}…`}
                    </span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                      <AmbientButton
                        type="button"
                        data-testid="stream-entry-diagnostics"
                        onClick={() => {
                          SETTINGS_NAVIGATION_HANDOFF_SESSION_TABLE.initialCategory.write('system');
                          SETTINGS_NAVIGATION_HANDOFF_SESSION_TABLE.diagAutoRun.write(true);
                          SETTINGS_NAVIGATION_HANDOFF_SESSION_TABLE.diagTargetMachine.write({
                            label: resolvedStreamMachine.label,
                            host: resolvedStreamMachine.host?.bridgeHost || '',
                            port: resolvedStreamMachine.host?.bridgePort || 3333,
                          });
                          onOpenSettings();
                        }}
                        style={{ height: '30px', padding: '0 10px', borderRadius: '8px', fontSize: '12px', fontWeight: 800, whiteSpace: 'nowrap' }}
                      >
                        网络诊断
                      </AmbientButton>
                      {resolvedStreamMachine.host && onPrepareStreamHost ? (
                        <AmbientButton
                          type="button"
                          data-testid="stream-entry-retry-connect"
                          onClick={() => triggerPrepareStreamHost(resolvedStreamMachine)}
                          style={{ height: '30px', padding: '0 10px', borderRadius: '8px', fontSize: '12px', fontWeight: 800, whiteSpace: 'nowrap' }}
                        >
                          重试
                        </AmbientButton>
                      ) : null}
                    </div>
                  </div>
                ) : null}
                {resolvedStreamMachine ? (
                  <>
                <div style={sectionHeaderStyle}>
                  <h2 style={sectionTitleStyle}>
                    {resolvedStreamMachine ? `串流选项 · ${resolvedStreamMachine.label}` : '串流选项'}
                  </h2>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    {resolvedStreamSessionId ? (
                      <AmbientButton
                        type="button"
                        data-testid="stream-entry-refresh-targets"
                        disabled={!streamCatalog.availableOperations.includes('readCatalog')}
                        onClick={() => { void loadStreamTargets(resolvedStreamSessionId); }}
                        style={{ height: '30px', padding: '0 10px', borderRadius: '8px', fontSize: '12px', fontWeight: 800 }}
                      >
                        {streamCatalog.state === 'checking' ? '加载中…' : '刷新'}
                      </AmbientButton>
                    ) : null}
                    <AmbientButton
                      type="button"
                      onClick={dismissStreamCatalog}
                      style={{ height: '30px', padding: '0 10px', borderRadius: '8px', fontSize: '12px', fontWeight: 700 }}
                    >
                      收起
                    </AmbientButton>
                  </div>
                </div>
                {streamTargetsError ? (
                  <div style={{ fontSize: '12px', color: 'var(--zterm-settings-danger)' }}>{streamTargetsError}</div>
                ) : null}
                {streamSelectionError ? (
                  <div role="alert" style={{ fontSize: '12px', color: 'var(--zterm-settings-danger)' }}>{streamSelectionError}</div>
                ) : null}
                <div data-testid="stream-entry-target-list" style={{ display: 'grid', gap: '8px' }}>
                  {(streamCatalog.availableOperations.includes('startStream') ? currentStreamTargets ?? [] : []).map((target) => {
                    const isDesktop = target.videoTarget.windowId.startsWith('display:');
                    const title = formatRemoteWindowAppName(target);
                    const bounds = target.videoTarget.windowBoundsTopLeftPx;
                    return (
                      <AmbientButton
                        key={target.streamTargetId}
                        type="button"
                        data-testid="stream-entry-target-row"
                        onClick={() => resolvedStreamSessionId && launchStreamTarget(resolvedStreamSessionId, target)}
                        style={{
                          width: '100%',
                          padding: '12px 14px',
                          borderRadius: '14px',
                          border: '1px solid var(--zterm-panel-border)',
                          background: 'var(--zterm-panel-surface)',
                          color: 'var(--zterm-panel-text)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '10px',
                          textAlign: 'left',
                        }}
                      >
                        <span style={{ minWidth: 0, flex: 1 }}>
                          <span style={{ display: 'block', fontSize: '14px', fontWeight: 900, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {title}
                          </span>
                          <span style={{ display: 'block', marginTop: '3px', fontSize: '12px', color: mobileTheme.colors.lightMuted }}>
                            {isDesktop ? '全屏桌面' : '应用窗口'}{bounds ? ` · ${Math.round(bounds.width)}×${Math.round(bounds.height)}` : ''}
                          </span>
                        </span>
                        <span style={{ fontSize: '12px', fontWeight: 900, color: 'var(--zterm-panel-accent)', whiteSpace: 'nowrap' }}>
                          进入串流 →
                        </span>
                      </AmbientButton>
                    );
                  })}
                  {streamCatalog.state === 'empty' ? (
                    <div style={{ fontSize: '13px', color: mobileTheme.colors.lightMuted, padding: '8px 0' }}>
                      暂无可用串流目标，请点击右上角「刷新」重试。
                    </div>
                  ) : null}
                </div>
                  </>
                ) : null}
              </>
            )}
          </section>
        ) : null}
        {(() => {
          const activeLiveStreams = savedConnections.flatMap((host) => {
            const health = hostHealthByKey[host.id];
            if (!health?.activeStreams?.length) return [];
            const label = resolvePreferredServerName(host, relayDevices);
            return health.activeStreams.map((s) => ({ host, hostLabel: label, stream: s }));
          });
          const hasStreamPanel = activeLiveStreams.length > 0 || streamHistory.length > 0;
          if (!hasStreamPanel) return null;
          return (
            <section aria-label="活跃与历史串流" data-testid="home-stream-activity-section" style={{ display: 'grid', gap: '8px' }}>
              {activeLiveStreams.length > 0 ? (
                <>
                  <div style={sectionHeaderStyle}>
                    <h2 style={sectionTitleStyle}>活跃串流</h2>
                    <span style={{ color: mobileTheme.colors.lightMuted, fontSize: '12px', fontWeight: 800 }}>
                      {activeLiveStreams.length}
                    </span>
                  </div>
                  <div style={{ display: 'grid', gap: '8px' }}>
                    {activeLiveStreams.map(({ host, hostLabel, stream }) => (
                      <AmbientButton
                        key={`${host.id}:${stream.streamId}`}
                        type="button"
                        data-testid="active-stream-row"
                        onClick={() => {
                          handleSelectStreamServer(host, stream);
                        }}
                        style={{
                          width: '100%',
                          padding: '10px 12px',
                          borderRadius: '12px',
                          border: '1px solid var(--zterm-panel-accent-border)',
                          background: 'var(--zterm-panel-active)',
                          color: 'var(--zterm-panel-text)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '8px',
                          textAlign: 'left',
                        }}
                      >
                        <span style={{ minWidth: 0, flex: 1 }}>
                          <span style={{ display: 'block', fontSize: '13px', fontWeight: 850, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            ▶ {hostLabel} · {stream.targetTitle}
                          </span>
                          <span style={{ display: 'block', marginTop: '2px', fontSize: '11px', color: mobileTheme.colors.lightMuted }}>
                            {(stream.bitrateBps / 1_000_000).toFixed(1)} Mbps · {stream.fps} fps
                          </span>
                        </span>
                        <span style={{ fontSize: '12px', fontWeight: 800, color: 'var(--zterm-panel-accent)', whiteSpace: 'nowrap' }}>
                          打开目标 →
                        </span>
                      </AmbientButton>
                    ))}
                  </div>
                </>
              ) : null}
              {streamHistory.length > 0 ? (
                <>
                  <div style={sectionHeaderStyle}>
                    <h2 style={sectionTitleStyle}>历史串流</h2>
                    <span style={{ color: mobileTheme.colors.lightMuted, fontSize: '12px', fontWeight: 800 }}>
                      {streamHistory.length}
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    {streamHistory.slice(0, 5).map((entry) => {
                      const record: LastStreamSessionRecord = {
                        machineKey: entry.hostKey, machineLabel: entry.hostLabel, hostId: entry.hostId,
                        streamTargetId: entry.targetId ?? '', appBundleId: entry.appBundleId ?? '',
                        title: entry.windowTitle ?? entry.targetTitle, savedAt: entry.updatedAt,
                      };
                      return (
                        <AmbientButton
                          key={entry.id}
                          type="button"
                          data-testid="history-stream-chip"
                          disabled={!findRecordedStreamMachine(record)}
                          onClick={() => handleResumeLastStream(record)}
                          style={{
                            height: '32px',
                            padding: '0 10px',
                            borderRadius: '10px',
                            border: '1px solid var(--zterm-panel-border)',
                            background: 'var(--zterm-panel-surface)',
                            color: 'var(--zterm-panel-text)',
                            fontSize: '12px',
                            fontWeight: 700,
                          }}
                        >
                          {entry.hostLabel} · {entry.targetTitle}
                        </AmbientButton>
                      );
                    })}
                  </div>
                </>
              ) : null}
            </section>
          );
        })()}
        {orderedActiveSessions.length > 0 ? (
          <section aria-labelledby="active-connections-title" style={{ display: 'grid', gap: '10px' }}>
            <div style={sectionHeaderStyle}>
              <h2 id="active-connections-title" style={sectionTitleStyle}>活跃会话</h2>
              <span style={{ color: mobileTheme.colors.lightMuted, fontSize: '12px', fontWeight: 800 }}>
                {orderedActiveSessions.length}
              </span>
            </div>
            <div data-testid="active-session-list" style={{ display: 'grid', gap: '10px' }}>
              {orderedActiveSessions.map((session) => {
                const label = getSessionLabel(session);
                const stateColor = getSessionStateColor(session.state);
                return (
                  <div key={session.id} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <AmbientButton
                    variant="active-session"
                    selected={session.id === activeSessionId}
                    data-testid="active-session-row"
                    aria-label={`恢复 ${label}`}
                    onClick={() => onResumeSession?.(session.id)}
                    style={{ flex: 1, minWidth: 0 }}
                  >
                    <ServerGlyph label={label} active />
                    <span style={{ minWidth: 0 }}>
                      <span style={{ display: 'block', fontSize: '15px', fontWeight: 900, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {label}
                      </span>
                      <span style={{ display: 'block', marginTop: '5px', color: mobileTheme.colors.lightMuted, fontSize: '12px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {session.connectionName} · {getSessionEndpoint(session)}
                      </span>
                    </span>
                    <span
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        color: stateColor,
                        fontSize: '11px',
                        fontWeight: 900,
                        textTransform: 'uppercase',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      <span
                        aria-hidden="true"
                        style={{
                          width: '7px',
                          height: '7px',
                          borderRadius: '999px',
                          backgroundColor: stateColor,
                        }}
                      />
                      {session.id === activeSessionId ? '当前' : getSessionStateLabel(session.state)}
                    </span>
                  </AmbientButton>
                  </div>
                );
              })}
            </div>
          </section>
        ) : null}

        {(() => {
          const visibleSavedConnections = orderedSavedConnections;
          return (
            <section aria-labelledby="saved-connections-title" style={{ display: 'grid', gap: '10px' }}>
              <div style={sectionHeaderStyle}>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', minWidth: 0 }}>
                  <h2 id="saved-connections-title" style={sectionTitleStyle}>
                    服务器
                  </h2>
                  <span style={{ color: mobileTheme.colors.lightMuted, fontSize: '12px', fontWeight: 800 }}>
                    {visibleSavedConnections.length}
                  </span>
                </div>
                {visibleSavedConnections.length > 0 ? <AmbientButton
                  variant="accent"
                  aria-label="配置服务器"
                  title="配置服务器"
                  onClick={onAddConnection}
                  disabled={!onAddConnection}
                >
                  <PlusGlyph />
                </AmbientButton> : null}
              </div>
              {visibleSavedConnections.length === 0 ? (
            <div
              className="zterm-skeu-card"
              data-testid="connections-empty-state"
              role="region"
              aria-label="暂无已配置服务器"
              style={{
                minHeight: '160px',
                padding: '20px 18px',
                borderStyle: 'dashed',
                color: mobileTheme.colors.lightText,
                display: 'grid',
                gap: '10px',
                justifyItems: 'center',
                alignContent: 'center',
                textAlign: 'center',
              }}
            >
              <div style={{ fontSize: '15px', fontWeight: 850 }}>
                <span>暂无已配置服务器</span>
                <span aria-hidden="true"> · </span>
                配置第一台服务器以开始终端会话
              </div>
              <div style={{ fontSize: '13px', color: mobileTheme.colors.lightMuted, lineHeight: 1.5, maxWidth: '28em' }}>
                添加 Tailscale IP、桥接地址或 Relay 设备，即可从任意设备打开或重新加入 session。
              </div>
              <AmbientButton
                variant="accent-wide"
                aria-label="添加第一台服务器"
                title="添加服务器"
                onClick={onAddConnection}
                disabled={!onAddConnection}
              >
                <PlusGlyph />
                添加服务器
              </AmbientButton>
            </div>
          ) : (
            <div data-testid="saved-connection-list" style={{ display: 'grid', gap: '10px' }}>
              {visibleSavedConnections.map((host) => {
                const prefKey = getServerPrefKey(host);
                const alias = serverAliases[prefKey];
                const usage = serverUsage[prefKey];
                const isPinned = Boolean(host.pinned || usage?.pinned);
                const isFrequent = isPinned || (usage?.count ?? 0) >= 3;
                const rawLabel = resolvePreferredServerName(host, relayDevices);
                const displayName = alias || rawLabel;
                const healthLoad = hostHealthByKey[host.id];
                const matchedActiveSession = orderedActiveSessions.find((session) => (
                  (host.daemonHostId && session.daemonHostId === host.daemonHostId)
                  || (host.relayHostId && session.daemonHostId === host.relayHostId)
                  || (host.bridgeHost && session.bridgeHost === host.bridgeHost && session.bridgePort === host.bridgePort)
                )) || null;
                const endpoint = getHostEndpoint(host, healthLoad, matchedActiveSession);
                const hostBadge = getHostBadge(host);
                const relayAvailable = hasRelayRtcCandidate(host);
                const isEditingAlias = editingAliasKey === prefKey;
                const serverStreamable = streamableMachines.some((machine) => (
                  machine.host?.id === host.id
                  || (host.daemonHostId && machine.key === host.daemonHostId)
                ));
                const routeProbeLabel = healthLoad
                  ? `${healthLoad.routeKind === 'tailscale' ? 'Tailscale' : healthLoad.routeKind === 'lan' ? '局域网' : '公网'} ${healthLoad.rttMs}ms`
                  : null;
                const loadBadgeText = healthLoad
                  ? `${healthLoad.onlineClients}端在线 · ${healthLoad.activeEncoders}路编码${healthLoad.totalOutboundMbps > 0 ? ` · ${healthLoad.totalOutboundMbps}/${healthLoad.maxUplinkMbps}M` : ''}`
                  : null;
                return (
                  <div
                    key={host.id}
                    className="zterm-skeu-card"
                    data-testid="saved-connection-row"
                    style={{
                      width: '100%',
                      minHeight: '82px',
                      color: mobileTheme.colors.lightText,
                      display: 'grid',
                      gridTemplateColumns: '1fr',
                      alignItems: 'center',
                      textAlign: 'left',
                      overflow: 'hidden',
                    }}
                  >
                    <AmbientButton
                      variant="saved-open"
                      data-testid="saved-connection-open"
                      aria-label={`打开 ${displayName}`}
                      onClick={() => handleOpenServerWithUsage(host)}
                    >
                      <ServerGlyph label={displayName} />
                      <span style={{ minWidth: 0 }}>
                        <span style={{ display: 'block', fontSize: '15px', fontWeight: 900, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {displayName}
                        </span>
                        <span style={{ display: 'block', marginTop: '5px', color: mobileTheme.colors.lightMuted, fontSize: '12px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {alias ? `${rawLabel} · ${endpoint}` : endpoint}
                        </span>
                        <span style={{ marginTop: '8px', display: 'flex', gap: '6px', minWidth: 0, flexWrap: 'wrap' }}>
                          <HomeBadge>{hostBadge}</HomeBadge>
                          {routeProbeLabel ? <HomeBadge>{routeProbeLabel}</HomeBadge> : (relayAvailable && hostBadge !== '自动线路' ? <HomeBadge>自动线路</HomeBadge> : null)}
                          {serverStreamable ? <HomeBadge>可检查串流目标</HomeBadge> : null}
                          {loadBadgeText ? <HomeBadge>{loadBadgeText}</HomeBadge> : null}
                          {isFrequent ? <HomeBadge>{isPinned ? '常用' : `常用 · ${usage?.count ?? 0}次`}</HomeBadge> : null}
                        </span>
                      </span>
                      <span
                        style={{ display: 'flex', alignItems: 'center', gap: '6px' }}
                        onClick={(event) => event.stopPropagation()}
                      >
                        <AmbientButton
                          type="button"
                          aria-label={isPinned ? `取消常用 ${displayName}` : `设为常用 ${displayName}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            handleToggleServerFavorite(host);
                          }}
                          style={{ minWidth: '30px', width: '30px', height: '30px', padding: 0, borderRadius: '10px', fontSize: '14px' }}
                          title={isPinned ? '取消常用' : '设为常用'}
                        >
                          {isPinned ? '★' : '☆'}
                        </AmbientButton>
                        <AmbientButton
                          type="button"
                          aria-label={`设置 ${rawLabel} 别名`}
                          onClick={(event) => {
                            event.stopPropagation();
                            setEditingAliasKey(isEditingAlias ? null : prefKey);
                            setAliasDraft(alias || '');
                          }}
                          style={{ minWidth: '30px', height: '30px', padding: '0 8px', borderRadius: '10px', fontSize: '11px' }}
                          title="设置别名"
                        >
                          别名
                        </AmbientButton>
                      </span>
                    </AmbientButton>
                    <div
                      data-testid="saved-connection-entry-actions"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                        padding: '0 14px 12px',
                      }}
                      onClick={(event) => event.stopPropagation()}
                    >
                      <AmbientButton
                        type="button"
                        data-testid="saved-connection-open-tui"
                        aria-label={`终端 ${displayName}`}
                        onClick={() => handleOpenServerWithUsage(host)}
                        style={{
                          flex: '1 1 0',
                          minHeight: '34px',
                          padding: '0 12px',
                          borderRadius: '10px',
                          fontSize: '13px',
                          fontWeight: 850,
                          border: '1px solid var(--zterm-panel-border)',
                          background: 'var(--zterm-panel-active)',
                          color: 'var(--zterm-panel-text)',
                        }}
                      >
                        TUI 终端
                      </AmbientButton>
                      {serverStreamable ? (
                        <AmbientButton
                          type="button"
                          data-testid="saved-connection-open-stream"
                          aria-label={`串流 ${displayName}`}
                          onClick={() => {
                            handleSelectStreamServer(host);
                          }}
                          style={{
                            flex: '1 1 0',
                            minHeight: '34px',
                            padding: '0 12px',
                            borderRadius: '10px',
                            fontSize: '13px',
                            fontWeight: 850,
                            border: '1px solid var(--zterm-panel-accent-border)',
                            background: 'var(--zterm-panel-active)',
                            color: 'var(--zterm-panel-accent)',
                          }}
                        >
                          远程串流
                        </AmbientButton>
                      ) : null}
                    </div>
                    {healthLoad && healthLoad.activeStreams.length > 0 ? (
                      <div
                        data-testid="server-active-streams-strip"
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '6px',
                          flexWrap: 'wrap',
                          padding: '0 14px 10px',
                        }}
                        onClick={(event) => event.stopPropagation()}
                      >
                        <span style={{ fontSize: '11px', fontWeight: 800, color: mobileTheme.colors.lightMuted }}>
                          在线串流
                        </span>
                        {healthLoad.activeStreams.slice(0, 3).map((stream) => (
                          <AmbientButton
                            key={stream.streamId}
                            type="button"
                            onClick={() => handleSelectStreamServer(host, stream)}
                            style={{
                              height: '24px',
                              padding: '0 8px',
                              borderRadius: '7px',
                              border: '1px solid var(--zterm-panel-accent-border)',
                              background: 'var(--zterm-panel-active)',
                              color: 'var(--zterm-panel-accent)',
                              fontSize: '11px',
                              fontWeight: 750,
                              cursor: 'pointer',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {`${stream.targetTitle} · ${(stream.bitrateBps / 1_000_000).toFixed(1)}M`}
                          </AmbientButton>
                        ))}
                      </div>
                    ) : null}
                    {isEditingAlias ? (
                      <div
                        style={{ display: 'flex', gap: '8px', padding: '0 14px 12px', alignItems: 'center' }}
                        onClick={(event) => event.stopPropagation()}
                      >
                        <AmbientInput
                          aria-label="服务器别名"
                          value={aliasDraft}
                          onChange={(event) => setAliasDraft(event.target.value)}
                          placeholder={`输入 ${rawLabel} 的别名（留空清除）`}
                          style={{ flex: 1, minWidth: 0 }}
                        />
                        <AmbientButton
                          type="button"
                          onClick={() => handleSaveAlias(prefKey)}
                          style={{ minHeight: '36px', padding: '0 12px', fontSize: '12px', fontWeight: 700 }}
                        >
                          确定
                        </AmbientButton>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
            </section>
          );
        })()}
      </div>
    </main>
  );
}

