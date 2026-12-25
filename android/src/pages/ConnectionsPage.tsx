// @policy-table
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  decideAppStreamRouting,
  formatRemoteWindowAppName,
  isDesktopDisplayTarget,
  isTouchScreenHostOrTarget,
  projectHostStreamCatalog,
  readRemoteStreamHistory,
  readSavedVirtualDisplayDimensions,
  resolveHostStreamCapability,
  resolveSessionSemanticDaemonId,
  resolveTouchStreamLaunchPolicy,
  sessionSemanticOwnersMatch,
  VIRTUAL_DISPLAY_DEFAULT_HEIGHT,
  VIRTUAL_DISPLAY_DEFAULT_WIDTH,
  VIRTUAL_DISPLAY_RESOLUTION_PRESETS,
  writeSavedVirtualDisplayDimensions,
  type RemoteStreamHistoryEntry,
} from '@zterm/shared';
import { registerWorkspacePickerBackHandler } from '../hooks/useWorkspaceEditorBack';
import { AmbientButton } from '../components/ambient';
import { readRemoteWindowHostApp } from '../components/terminal/remote-window-overlay-storage';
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
import {
  computePhoneVirtualDisplaySize,
  measureStreamContainerViewport,
  isRemoteWindowTerminalAppTarget,
  isWorkspaceVirtualDisplayTarget,
  VIRTUAL_DISPLAY_TARGET_TITLE,
  resolveWorkspaceStreamTarget,
  resolveWorkspaceVirtualDisplaySize,
  validateWorkspaceVirtualDisplaySize,
  type WorkspaceStreamTargetKind,
} from './workspace-stream-target';

export type { ConnectionsHomeActiveSession } from './connections-page-helpers';
import {
  NETWORK_POLICY_OPTIONS,
  buildConnectionsActiveSessionIdentityKey,
  getSessionStateSortRank,
  resolveStreamCatalogRetryDelayMs,
  computeServerProbabilityScore,
  contentStyle,
  getServerPrefKey,
  getSessionLabel,
  isIpLikeServerLabel,
  isTransientStreamCatalogError,
  pageStyle,
  readAutoResumeStreamEnabled,
  readLastStreamSession,
  readServerAliases,
  readServerUsage,
  resolvePreferredServerName,
  sectionHeaderStyle,
  sectionTitleStyle,
  SettingsGlyph,
  writeAutoResumeStreamEnabled,
  writeServerAliases,
  writeServerUsage,
  type ConnectionsHomeActiveSession,
  type HostActiveStreamSummary,
  type LastStreamSessionRecord,
  type ServerUsageRecord,
} from './connections-page-helpers';
import {
  decideConnectionsStreamCatalogPostLoad,
  decideConnectionsStreamMachineActivation,
  decideConnectionsWorkspacePickerBack,
  decideConnectionsWorkspacePickerContent,
  decideConnectionsWorkspacePickerSelectionMode,
  decideConnectionsWorkspaceTargetAdmission,
} from './connections-page-policy';
import { useConnectionsHostHealthProbe } from './useConnectionsHostHealthProbe';
import {
  ConnectionsWorkspacePickerSection,
  type WorkspacePickerBatchItem,
} from './ConnectionsWorkspacePickerSection';
import { ConnectionsSavedServersSection } from './ConnectionsSavedServersSection';

let coldStartAutoResumeConsumed = false;

const homeCardGrid = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 19rem), 1fr))',
  gap: '10px',
};
const homeAction = {
  height: 'auto', minHeight: '44px', maxWidth: '100%', whiteSpace: 'normal', overflowWrap: 'anywhere',
} as const;
const homeTitle = {
  display: 'block', fontSize: '15px', fontWeight: 900, whiteSpace: 'normal', overflowWrap: 'anywhere',
} as const;

interface ConnectionsPageProps {
  workspacePicker?: boolean;
  workspacePickerMultiSelect?: boolean;
  onCommitWorkspaceBatch?: (
    items: readonly WorkspacePickerBatchItem[],
    options?: { autoApply?: boolean },
  ) => void | Promise<void>;
  onDismissPicker?: () => void;
  initialEntryMode?: 'tui' | 'stream';
  savedConnections?: Host[];
  activeSessions?: ConnectionsHomeActiveSession[];
  streamControlSessions?: ConnectionsHomeActiveSession[];
  activeSessionId?: string | null;
  relayDevices?: TraversalRelayDeviceSnapshot[];
  onResumeSession?: (sessionId: string) => void;
  onOpenSavedConnection?: (host: Host, selection?: { name: string } | { create: true }) => void;
  onListWorkspaceSessions?: (host: Host) => Promise<string[]>;
  onCancelWorkspaceSession?: () => void;
  onRequestStreamTargets?: (sessionId: string) => Promise<{ requestId: string; targets: RemoteWindowStreamTargetManifest[] }>;
  onCloseStreamTarget?: (sessionId: string, target: RemoteWindowStreamTargetManifest) => Promise<{ status?: string; error?: string } | void>;
  onLaunchStreamTarget?: (
    sessionId: string,
    request: { kind: 'browser' | 'app'; appName?: string; appBundleId?: string; newWindow?: boolean },
  ) => Promise<{ status?: string; error?: string } | void>;
  onCloseWorkspaceTuiSession?: (host: Host, sessionName: string) => Promise<void>;
  onConnectStreamTarget?: (
    sessionId: string,
    target: RemoteWindowStreamTargetManifest,
    kind?: 'stream' | 'host-browser',
    catalog?: RemoteWindowStreamTargetManifest[],
    options?: {
      routingMode?: 'merge-multi-app' | 'standalone-virtual-display' | 'direct-solo-app';
      openInFloatingWindow?: boolean;
    },
  ) => void;
  workspaceExistingHostApps?: {
    hostAppCount: (host: Host) => number;
    hostVirtualDisplayInUse: (host: Host) => boolean;
  };
  onPrepareStreamHost?: (host: Host) => string | void;
  onOpenSettings: () => void;
  onOpenFileHub?: () => void;
  onOpenClipboardHub?: () => void;
  onAddConnection?: () => void;
  onEditConnection?: (host: Host) => void;
  focusSettingsButtonNonce?: number;
  onFocusSettingsButtonConsumed?: () => void;
}

export function ConnectionsPage({
  workspacePicker = false,
  workspacePickerMultiSelect = false,
  onCommitWorkspaceBatch,
  onDismissPicker,
  initialEntryMode = 'tui',
  savedConnections = [],
  activeSessions = [],
  streamControlSessions = [],
  activeSessionId = null,
  relayDevices = [],
  onResumeSession,
  onOpenSavedConnection,
  onListWorkspaceSessions,
  onCancelWorkspaceSession,
  onRequestStreamTargets,
  onCloseStreamTarget,
  onLaunchStreamTarget,
  onCloseWorkspaceTuiSession,
  onConnectStreamTarget,
  workspaceExistingHostApps,
  onPrepareStreamHost,
  onOpenSettings,
  onOpenFileHub,
  onOpenClipboardHub,
  onAddConnection,
  onEditConnection,
  focusSettingsButtonNonce = 0,
  onFocusSettingsButtonConsumed,
}: ConnectionsPageProps) {
const settingsEntryRef = useRef<HTMLButtonElement>(null);
const [serverAliases, setServerAliases] = useState<Record<string, string>>(() => readServerAliases());
const [serverUsage, setServerUsage] = useState<Record<string, ServerUsageRecord>>(() => readServerUsage());
const [editingAliasKey, setEditingAliasKey] = useState<string | null>(null);
const [aliasDraft, setAliasDraft] = useState('');
const [entryMode, setEntryMode] = useState(initialEntryMode);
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
const [workspacePickerKind, setWorkspacePickerKind] = useState<'tui' | WorkspaceStreamTargetKind | null>(null);
const [workspacePickerError, setWorkspacePickerError] = useState<string | null>(null);
const [closingTargetId, setClosingTargetId] = useState<string | null>(null);
const [closingTuiSessionKey, setClosingTuiSessionKey] = useState<string | null>(null);
const [launchingTargetBusy, setLaunchingTargetBusy] = useState(false);
const [remoteNames, setRemoteNames] = useState<string[] | null>(null);
const tuiListEpoch = useRef(0);
useEffect(() => () => { tuiListEpoch.current++; }, []);
const [workspaceVirtualWidth, setWorkspaceVirtualWidth] = useState(() =>
    String(readSavedVirtualDisplayDimensions()?.width ?? VIRTUAL_DISPLAY_DEFAULT_WIDTH),
  );
const [workspaceVirtualHeight, setWorkspaceVirtualHeight] = useState(() =>
    String(readSavedVirtualDisplayDimensions()?.height ?? VIRTUAL_DISPLAY_DEFAULT_HEIGHT),
  );
const [workspaceVirtualAdaptedAppId, setWorkspaceVirtualAdaptedAppId] = useState('');
const [workspaceVirtualError, setWorkspaceVirtualError] = useState<string | null>(null);
const [workspaceVirtualCandidate, setWorkspaceVirtualCandidate] = useState<RemoteWindowStreamTargetManifest | null>(null);
const [sourceId, setSourceId] = useState<string | null>(null);
const [selectedBatchItems, setSelectedBatchItems] = useState<WorkspacePickerBatchItem[]>([]);
const [batchCommitBusy, setBatchCommitBusy] = useState(false);
const selectionMode = decideConnectionsWorkspacePickerSelectionMode({
    multiSelectEnabled: Boolean(workspacePicker && workspacePickerMultiSelect && onCommitWorkspaceBatch),
  });
const multiSelectActive = selectionMode === 'multi-fill';
useEffect(() => {
return (workspacePicker || !focusSettingsButtonNonce) ? (() => {
      return;
    })() : (() => {
settingsEntryRef.current?.focus();
onFocusSettingsButtonConsumed?.();
})();
}, [focusSettingsButtonNonce, onFocusSettingsButtonConsumed, workspacePicker]);
const dedupedActiveSessions = useMemo(() => {
    const seen = new Set<string>();
    const deduped: ConnectionsHomeActiveSession[] = [];
    __policyT1: for (const session of activeSessions) {
      const key = buildConnectionsActiveSessionIdentityKey(session);
      for (let __policyOnce1 = (seen.has(key)) ? 1 : 0; __policyOnce1-- > 0;) { continue __policyT1; }
      seen.add(key);
      deduped.push(session);
    }
    return deduped;
  }, [activeSessions]);
const orderedActiveSessions = useFrozenEntryOrder(
    dedupedActiveSessions,
    buildConnectionsActiveSessionIdentityKey,
    (left, right) => {
return (left.id === activeSessionId) ? (() => { return -1; })() : (right.id === activeSessionId) ? (() => { return 1; })() : (() => {
const rankDiff = getSessionStateSortRank(left.state) - getSessionStateSortRank(right.state);
return (rankDiff !== 0) ? (() => { return rankDiff; })() : (() => {
return getSessionLabel(left).localeCompare(getSessionLabel(right));
})();
})();
},
  );
const allStreamLookupSessions = useMemo(
    () => [...streamControlSessions, ...orderedActiveSessions],
    [orderedActiveSessions, streamControlSessions],
  );
const [streamHistory] = useState<RemoteStreamHistoryEntry[]>(() => readRemoteStreamHistory());
const hostHealthByKey = useConnectionsHostHealthProbe(savedConnections);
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
const resolvePickerSourceCanStream = useCallback((host: Host | null): boolean => {
return (!host) ? (() => { return true; })() : (() => {
const health = hostHealthByKey[host.id];
const matchedRelay = relayDevices.find((d) => (
      (host.daemonHostId && d.daemon?.hostId === host.daemonHostId)
      || (host.relayHostId && d.daemon?.hostId === host.relayHostId)
      || (host.relayDeviceId && d.deviceId === host.relayDeviceId)
    ));
return (health?.mediaAvailable === undefined && !matchedRelay) ? (() => {
      return true;
    })() : (() => {
return resolveHostCanStream(host, matchedRelay);
})();
})();
}, [hostHealthByKey, relayDevices, resolveHostCanStream]);
const streamableMachines = useMemo(() => {
    const byKey = new Map<string, { key: string; label: string; sessionId: string | null; host: Host | null }>();
    __policyT2: for (const session of allStreamLookupSessions) {
      for (let __policyOnce2 = (session.state !== 'connected') ? 1 : 0; __policyOnce2-- > 0;) { continue __policyT2; }
      const matchedHost = savedConnections.find((host) => sessionSemanticOwnersMatch(host, session)) || null;
      for (let __policyOnce3 = (!resolveHostCanStream(matchedHost)) ? 1 : 0; __policyOnce3-- > 0;) { continue __policyT2; }
      const key = (session.daemonHostId || session.connectionName || `${session.bridgeHost}:${session.bridgePort}` || session.id).trim();
      ((!byKey.has(key)) ? (() => {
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
      })() : undefined);
    }
    __policyT3: for (const device of relayDevices) {
      for (let __policyOnce5 = (!device.daemon?.connected) ? 1 : 0; __policyOnce5-- > 0;) { continue __policyT3; }
      const matchedHost = savedConnections.find((h) => (
        resolveSessionSemanticDaemonId(h) === device.daemon.hostId
        || (!resolveSessionSemanticDaemonId(h) && h.relayDeviceId === device.deviceId)
      )) || null;
      for (let __policyOnce6 = (!resolveHostCanStream(matchedHost, device)) ? 1 : 0; __policyOnce6-- > 0;) { continue __policyT3; }
      const key = (device.daemon.hostId || device.deviceId || device.deviceName).trim();
      for (let __policyOnce7 = (byKey.has(key)) ? 1 : 0; __policyOnce7-- > 0;) { continue __policyT3; }
      byKey.set(key, {
        key,
        label: matchedHost ? resolvePreferredServerName(matchedHost, relayDevices) : device.deviceName,
        sessionId: null,
        host: matchedHost,
      });
    }
    __policyT4: for (const host of savedConnections) {
      for (let __policyOnce8 = (!hostHealthByKey[host.id] || !resolveHostCanStream(host)) ? 1 : 0; __policyOnce8-- > 0;) { continue __policyT4; }
      const key = getServerPrefKey(host);
      for (let __policyOnce9 = (byKey.has(key) || [...byKey.values()].some((machine) => machine.host?.id === host.id)) ? 1 : 0; __policyOnce9-- > 0;) { continue __policyT4; }
      byKey.set(key, { key, label: resolvePreferredServerName(host, relayDevices), sessionId: null, host });
    }
    return Array.from(byKey.values());
  }, [allStreamLookupSessions, hostHealthByKey, relayDevices, resolveHostCanStream, savedConnections]);
const resolvedStreamMachine = useMemo(() => {
return (!selectedStreamTarget) ? (() => {
      return null;
    })() : (() => {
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
})();
}, [allStreamLookupSessions, selectedStreamTarget]);
const resolvedStreamSessionId = resolvedStreamMachine?.sessionId ?? null;
const streamCapabilityAvailable = Boolean(resolvedStreamMachine && streamableMachines.some((machine) => (
    machine.key === resolvedStreamMachine.key
    || (resolvedStreamMachine.host && machine.host?.id === resolvedStreamMachine.host.id)
  )));
const catalogSessionId = (entryMode === 'stream' || (workspacePicker && sourceId))
    && (workspacePicker || streamCapabilityAvailable)
    && onRequestStreamTargets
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
const [lastStreamSession] = useState<LastStreamSessionRecord | null>(() => readLastStreamSession());
const [autoResumeStream, setAutoResumeStream] = useState<boolean>(() => readAutoResumeStreamEnabled());
const [networkPolicy, setNetworkPolicy] = useState<RemoteWindowNetworkPolicy>(() => readStoredNetworkPolicy());
const pendingResumeRecordRef = useRef<LastStreamSessionRecord | null>(null);
const didAutoResumeOnMountRef = useRef(false);
useLayoutEffect(() => {
    ((currentCatalogSessionRef.current && !catalogSessionId) ? (() => {
      pendingActiveTargetRef.current = null;
      pendingResumeRecordRef.current = null;
      autoEnterStreamRef.current = false;
    })() : undefined);
    currentCatalogSessionRef.current = catalogSessionId;
    streamLoadGenRef.current += 1;
    setStreamTargetSnapshot(null);
  }, [catalogSessionId, resolvedStreamMachine?.key]);
const resolvedStreamPendingSession = useMemo(() => {
return (!resolvedStreamMachine) ? (() => { return null; })() : (() => {
return allStreamLookupSessions.find((session) => (
      (!selectedStreamTarget?.sessionId || session.id === selectedStreamTarget.sessionId)
      && (resolvedStreamMachine.host
        ? sessionSemanticOwnersMatch(resolvedStreamMachine.host, session)
        : session.daemonHostId === resolvedStreamMachine.key)
    )) || null;
})();
}, [allStreamLookupSessions, resolvedStreamMachine, selectedStreamTarget]);
useEffect(() => {
return (workspacePicker || typeof window === 'undefined') ? (() => { return; })() : (() => {
((window.scrollY > 0 || window.scrollX > 0) ? (() => { window.scrollTo(0, 0); })() : undefined);
((document.documentElement.scrollTop > 0 || document.documentElement.scrollLeft > 0) ? (() => {
      document.documentElement.scrollTop = 0;
      document.documentElement.scrollLeft = 0;
    })() : undefined);
((document.body.scrollTop > 0 || document.body.scrollLeft > 0) ? (() => {
      document.body.scrollTop = 0;
      document.body.scrollLeft = 0;
    })() : undefined);
})();
}, [workspacePicker]);
useEffect(() => {
    setStreamConnectError(null);
    setStreamTargetsError(null);
  }, [selectedStreamTarget?.key]);
useEffect(() => {
return (resolvedStreamSessionId) ? (() => {
      setStreamConnectError(null);
      return;
    })() : (entryMode !== 'stream' || !resolvedStreamMachine) ? (() => {
      return;
    })() : (() => {
const pendingFailureState = resolvedStreamPendingSession?.state === 'error'
      || resolvedStreamPendingSession?.state === 'disconnected';
const pendingError = pendingFailureState ? resolvedStreamPendingSession?.lastError?.trim() : undefined;
return (pendingError) ? (() => {
      setStreamConnectError(pendingError);
      return;
    })() : (() => {
setStreamConnectError(null);
const targetLabel = resolvedStreamMachine.label;
const timer = window.setTimeout(() => {
      setStreamConnectError((current) => current || `连接 ${targetLabel} 超时，请检查网络后重试`);
    }, 12_000);
return () => window.clearTimeout(timer);
})();
})();
}, [entryMode, selectedStreamTarget, resolvedStreamMachine?.key, resolvedStreamMachine?.label, resolvedStreamPendingSession?.lastError, resolvedStreamPendingSession?.state, resolvedStreamSessionId]);
const triggerPrepareStreamHost = (machine: { key: string; label: string; host: Host | null }) => {
return (!machine.host || !onPrepareStreamHost) ? (() => { return; })() : (() => {
streamLoadGenRef.current += 1;
setStreamTargetSnapshot(null);
setStreamConnectError(null);
setStreamTargetsError(null);
setStreamTargetsLoading(false);
setSelectedStreamTarget({ ...machine, sessionId: null });
try {
      const pendingId = onPrepareStreamHost(machine.host);
      ((typeof pendingId === 'string' && pendingId) ? (() => {
        setSelectedStreamTarget({ ...machine, sessionId: pendingId });
      })() : undefined);
    } catch (error) {
      setStreamConnectError(error instanceof Error ? error.message : `连接 ${machine.label} 失败`);
    }
})();
};
const launchStreamTarget = (sessionId: string, target: RemoteWindowStreamTargetManifest) => {
return (currentCatalogSessionRef.current !== sessionId) ? (() => { return; })() : (() => {
onConnectStreamTarget?.(sessionId, target);
})();
};
const readMachineSuccessfulApp = (machine: { key: string; sessionId: string | null; host: Host | null }) => {
    const session = allStreamLookupSessions.find((item) => item.id === machine.sessionId);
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
    const effectPlan = decideConnectionsStreamMachineActivation({
      hasSessionId: Boolean(machine.sessionId),
      shouldReloadBoundCatalog,
      canPrepareHost: Boolean(machine.host && onPrepareStreamHost),
      fallbackSelectWhenUnprepared,
    });
    ((effectPlan.shouldSelectTarget) ? (() => {
      setSelectedStreamTarget(machine);
    })() : undefined);
    ((effectPlan.shouldReloadCatalog && machine.sessionId) ? (() => {
      void loadStreamTargets(machine.sessionId, 0, machine.host);
    })() : undefined);
    ((effectPlan.shouldPrepareHost) ? (() => {
      triggerPrepareStreamHost(machine);
    })() : undefined);
  };
const handleResumeLastStream = (record: LastStreamSessionRecord) => {
pendingActiveTargetRef.current = null;
const machine = findRecordedStreamMachine(record);
return (!machine) ? (() => { return; })() : (() => {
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
})();
};
const allowAutoResume = !workspacePicker && initialEntryMode !== 'stream' && autoResumeStream && lastSuccessfulApp?.active !== false;
useEffect(() => {
return (coldStartAutoResumeConsumed || didAutoResumeOnMountRef.current || !allowAutoResume || !lastStreamSession || !matchedLastStreamMachine) ? (() => {
      return;
    })() : (() => {
coldStartAutoResumeConsumed = true;
didAutoResumeOnMountRef.current = true;
handleResumeLastStream(lastStreamSession);
})();
}, [allowAutoResume, lastStreamSession, matchedLastStreamMachine]);
useEffect(() => {
return (typeof document === 'undefined' || !allowAutoResume || !lastStreamSession || !matchedLastStreamMachine) ? (() => {
      return undefined;
    })() : (() => {
let wasHidden = document.visibilityState === 'hidden';
const onVisibilityChange = () => {
return (document.visibilityState === 'hidden') ? (() => {
        wasHidden = true;
        return;
      })() : (() => {
((wasHidden && document.visibilityState === 'visible') ? (() => {
        wasHidden = false;
        handleResumeLastStream(lastStreamSession);
      })() : undefined);
})();
};
document.addEventListener('visibilitychange', onVisibilityChange);
return () => document.removeEventListener('visibilitychange', onVisibilityChange);
})();
}, [allowAutoResume, lastStreamSession, matchedLastStreamMachine]);
useEffect(() => () => {
    currentCatalogSessionRef.current = null;
    streamLoadGenRef.current += 1;
    ((streamRetryTimerRef.current !== null) ? (() => {
      window.clearTimeout(streamRetryTimerRef.current);
      streamRetryTimerRef.current = null;
    })() : undefined);
  }, []);
const loadStreamTargets = async (
    sessionId: string,
    attempt = 0,
    ownerHostOverride?: Host | null,
  ) => {
return (!onRequestStreamTargets || currentCatalogSessionRef.current !== sessionId) ? (() => {
      return;
    })() : (async () => {
((streamRetryTimerRef.current !== null) ? (() => {
      window.clearTimeout(streamRetryTimerRef.current);
      streamRetryTimerRef.current = null;
    })() : undefined);
const reqGen = attempt === 0 ? ++streamLoadGenRef.current : streamLoadGenRef.current;
setStreamTargetsLoading(true);
setStreamTargetsError(null);
setStreamSelectionError(null);
let scheduledRetry = false;
try {
      const response = await onRequestStreamTargets(sessionId);
      for (let __policyOnce21 = (streamLoadGenRef.current !== reqGen || currentCatalogSessionRef.current !== sessionId) ? 1 : 0; __policyOnce21-- > 0;) {
        return;
      }
      setStreamTargetSnapshot({ sessionId, targets: response.targets });
      for (let __policyOnce22 = (workspacePicker) ? 1 : 0; __policyOnce22-- > 0;) { return; }

      const decision = decideConnectionsStreamCatalogPostLoad({
        sessionAvailable: currentCatalogSessionRef.current === sessionId,
        sessionId,
        hostKey: resolvedStreamMachine?.key || sessionId,
        machineHost: resolvedStreamMachine?.host ?? null,
        targets: response.targets,
        canConnect: Boolean(onConnectStreamTarget),
        pendingActiveTarget: pendingActiveTargetRef.current,
        pendingResumeRecord: pendingResumeRecordRef.current,
        hasAutoEnter: Boolean(autoEnterStreamRef.current),
        successfulApp: resolvedStreamMachine ? readMachineSuccessfulApp(resolvedStreamMachine) : null,
      });
      ((decision.consumePendingActiveTarget) ? (() => {
        pendingActiveTargetRef.current = null;
      })() : undefined);
      ((decision.consumePendingResume) ? (() => {
        pendingResumeRecordRef.current = null;
      })() : undefined);
      ((decision.consumeAutoEnter) ? (() => {
        autoEnterStreamRef.current = false;
      })() : undefined);
      ((decision.errorMessage) ? (() => {
        setStreamSelectionError(decision.errorMessage);
      })() : (() => { ((decision.outcome === 'launch' && decision.target) ? (() => {
        launchStreamTarget(sessionId, decision.target);
      })() : undefined); })());
    } catch (error) {
      for (let __policyOnce27 = (streamLoadGenRef.current !== reqGen) ? 1 : 0; __policyOnce27-- > 0;) {
        return;
      }
      const rawMessage = error instanceof Error ? error.message : '读取可串流窗口失败';
      const retryDelayMs = isTransientStreamCatalogError(rawMessage)
        ? resolveStreamCatalogRetryDelayMs(attempt)
        : null;
      for (let __policyOnce1 = (retryDelayMs !== null) ? 1 : 0; __policyOnce1-- > 0;) {
        const ownerHost = ownerHostOverride ?? resolvedStreamMachine?.host ?? matchedLastStreamMachine?.host ?? null;
        for (let __policyOnce2 = (attempt === 0 && ownerHost && onPrepareStreamHost) ? 1 : 0; __policyOnce2-- > 0;) {
          try {
            const prepared = onPrepareStreamHost!(ownerHost!);
            for (let __policyOnce28 = (typeof prepared === 'string' && prepared.trim() && prepared.trim() !== sessionId) ? 1 : 0; __policyOnce28-- > 0;) {
              setSelectedStreamTarget((current) => current && { ...current, sessionId: (prepared as string).trim() });
              return;
            }
          } catch {
            // Keep retrying with existing sessionId while transport recovers.
          }
        }
        scheduledRetry = true;
        streamRetryTimerRef.current = window.setTimeout(() => {
streamRetryTimerRef.current = null;
return (streamLoadGenRef.current !== reqGen) ? (() => { return; })() : (() => {
void loadStreamTargets(sessionId, attempt + 1, ownerHost);
})();
}, retryDelayMs!);
        return;
      }
      setStreamTargetsError(
        isTransientStreamCatalogError(rawMessage)
          ? '连接恢复超时，请点击「刷新」重试'
          : rawMessage,
      );
    } finally {
      ((streamLoadGenRef.current === reqGen && !scheduledRetry) ? (() => {
        setStreamTargetsLoading(false);
      })() : undefined);
    }
})();
};
useEffect(() => {
    ((catalogSessionId) ? (() => { void loadStreamTargets(catalogSessionId); })() : undefined);
  }, [catalogSessionId, resolvedStreamMachine?.key]);
const dismissStreamCatalog = () => {
    setStreamSelectionError(null);
    pendingActiveTargetRef.current = null;
    currentCatalogSessionRef.current = null;
    streamLoadGenRef.current += 1;
    pendingResumeRecordRef.current = null;
    autoEnterStreamRef.current = false;
    ((streamRetryTimerRef.current !== null) ? (() => {
      window.clearTimeout(streamRetryTimerRef.current);
      streamRetryTimerRef.current = null;
    })() : undefined);
    setStreamTargetSnapshot(null);
    setStreamTargetsLoading(false);
    setSelectedStreamTarget(null);
    setEntryMode('tui');
  };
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
const handleSelectStreamServer = (host: Host, activeStream?: HostActiveStreamSummary) => {
setStreamSelectionError(null);
pendingActiveTargetRef.current = activeStream ? { host, targetId: activeStream.targetId } : null;
setEntryMode('stream');
((!workspacePicker) ? (() => { recordServerUsage(host); })() : undefined);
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
return (connectedSession) ? (() => {
      setSelectedStreamTarget({ key, label, host, sessionId: connectedSession.id });
      autoEnterStreamRef.current = !activeStream;
      ((entryMode === 'stream' && resolvedStreamSessionId === connectedSession.id) ? (() => {
        void loadStreamTargets(connectedSession.id, 0, host);
      })() : undefined);
      return;
    })() : (() => {
autoEnterStreamRef.current = !activeStream;
triggerPrepareStreamHost({ key, label, host });
})();
};
const entryNowMsRef = useRef<number>(Date.now());
const orderedSavedConnections = useFrozenEntryOrder(
    savedConnections,
    (host) => host.id,
    (left, right) => {
const nowMs = entryNowMsRef.current;
const leftScore = computeServerProbabilityScore(left, serverUsage[getServerPrefKey(left)], nowMs);
const rightScore = computeServerProbabilityScore(right, serverUsage[getServerPrefKey(right)], nowMs);
return (rightScore !== leftScore) ? (() => {
        return rightScore - leftScore;
      })() : (() => {
const timeDelta = (right.lastConnected || right.createdAt) - (left.lastConnected || left.createdAt);
return timeDelta || left.name.localeCompare(right.name);
})();
},
  );
const handleOpenServerWithUsage = (host: Host) => {
    recordServerUsage(host);
    onOpenSavedConnection?.(host);
  };
const source = savedConnections.find((host) => host.id === sourceId);
const tuiHost = workspacePickerKind === 'tui' ? source : undefined;
const sourceSessions = source ? orderedActiveSessions.filter((item) =>
    item.state === 'connected' && sessionSemanticOwnersMatch(source, item)) : [];
const workspacePickerTargets = workspacePickerKind === 'host-browser'
    ? currentStreamTargets?.filter((target) => resolveWorkspaceStreamTarget([target], target.streamTargetId, 'host-browser'))
    : currentStreamTargets;
const workspacePickerTuiWindowTargets = workspacePickerKind === 'tui'
    ? currentStreamTargets?.filter(isRemoteWindowTerminalAppTarget)
    : undefined;
const workspacePickerTuiWindowsLoading = workspacePickerKind === 'tui'
    && Boolean(
      onRequestStreamTargets
      && !streamTargetsError
      && !streamConnectError
      && (!catalogSessionId || streamTargetsLoading)
      && (selectedStreamTarget?.host?.id === source?.id),
    );
const pickerError = workspacePickerError || streamConnectError || streamTargetsError;
const workspacePickerLoading = !pickerError && (!catalogSessionId || streamTargetsLoading);
const clearWorkspaceContent = () => {
    tuiListEpoch.current++;
    onCancelWorkspaceSession?.();
    setRemoteNames(null);
    dismissStreamCatalog();
    setStreamConnectError(null);
    setStreamTargetsError(null);
    setWorkspacePickerKind(null);
    setSourceId(null);
    setWorkspacePickerError(null);
    setWorkspaceVirtualCandidate(null);
    setWorkspaceVirtualError(null);
    setSelectedBatchItems([]);
    setBatchCommitBusy(false);
  };
const cancelWorkspacePicker = () => {
    clearWorkspaceContent();
    onDismissPicker?.();
  };
const backWorkspacePicker = () => {
    const destination = decideConnectionsWorkspacePickerBack({
      hasSource: Boolean(source),
      hasVirtualCandidate: Boolean(workspaceVirtualCandidate),
    });
    const actions = {
      overview: cancelWorkspacePicker,
      sources: clearWorkspaceContent,
      targets: () => {
        setWorkspaceVirtualCandidate(null);
        setWorkspaceVirtualError(null);
      },
    };
    actions[destination]();
  };
useLayoutEffect(() => {
return (!workspacePicker) ? (() => { return; })() : (() => {
return registerWorkspacePickerBackHandler(() => {
      backWorkspacePicker();
      return true;
    });
})();
});
useLayoutEffect(() => {
    ((workspacePicker && sourceId && !source) ? (() => { clearWorkspaceContent(); })() : undefined);
  }, [workspacePicker, sourceId, source]);
const loadHostTuiSessions = (host: Host) => {
return (!onListWorkspaceSessions) ? (() => { return; })() : (() => {
const epoch = ++tuiListEpoch.current;
onCancelWorkspaceSession?.();
setRemoteNames(null);
setWorkspacePickerError(null);
void onListWorkspaceSessions(host).then((names) => {
      ((epoch === tuiListEpoch.current) ? (() => { setRemoteNames(names); })() : undefined);
    }, (error) => {
      ((epoch === tuiListEpoch.current) ? (() => { setWorkspacePickerError(error instanceof Error ? error.message : String(error)); })() : undefined);
    });
})();
};
const handleSelectWorkspaceSource = (hostId: string) => {
const host = savedConnections.find((item) => item.id === hostId);
setSourceId(hostId);
setSelectedBatchItems([]);
setWorkspacePickerError(null);
setWorkspaceVirtualCandidate(null);
setWorkspaceVirtualError(null);
return (!multiSelectActive || !host) ? (() => { return; })() : (() => {
setWorkspacePickerKind('stream');
((onRequestStreamTargets && (
      onPrepareStreamHost
      || allStreamLookupSessions.some((item) => item.state === 'connected' && sessionSemanticOwnersMatch(host, item))
    )) ? (() => {
      handleSelectStreamServer(host);
      autoEnterStreamRef.current = false;
    })() : undefined);
})();
};
const toggleBatchItem = (item: WorkspacePickerBatchItem) => {
    setSelectedBatchItems((prev) => {
      const exists = prev.some((candidate) => candidate.key === item.key);
      return exists ? prev.filter((candidate) => candidate.key !== item.key) : [...prev, item];
    });
  };
const removeBatchItem = (key: string) => {
    setSelectedBatchItems((prev) => prev.filter((candidate) => candidate.key !== key));
  };
const commitBatchSelection = async ({ autoApply }: { autoApply: boolean }) => {
return (!onCommitWorkspaceBatch || selectedBatchItems.length === 0 || batchCommitBusy) ? (() => { return; })() : (async () => {
setBatchCommitBusy(true);
setWorkspacePickerError(null);
try {
      await onCommitWorkspaceBatch(selectedBatchItems, { autoApply });
      setSelectedBatchItems([]);
    } catch (error) {
      setWorkspacePickerError(error instanceof Error ? error.message : String(error));
    } finally {
      setBatchCommitBusy(false);
    }
})();
};
const chooseWorkspacePickerKind = (host: Host, selectedKind: 'tui' | WorkspaceStreamTargetKind) => {
const action = decideConnectionsWorkspacePickerContent({
      selectedKind,
      canListWorkspaceSessions: Boolean(onListWorkspaceSessions),
      activeSourceSessionCount: sourceSessions.length,
    });
setWorkspacePickerKind(selectedKind);
setWorkspacePickerError(null);
const shouldLoadTuiWindowTargets = action === 'list' && Boolean(
      onRequestStreamTargets && (
        onPrepareStreamHost
        || allStreamLookupSessions.some((item) => item.state === 'connected' && sessionSemanticOwnersMatch(host, item))
      ),
    );
((action !== 'catalog' && !shouldLoadTuiWindowTargets && !multiSelectActive) ? (() => { dismissStreamCatalog(); })() : undefined);
__policyT5: __policySw1: {
const __policyDisc1 = (action);
let __policyActive1 = false;
__policyActive1 = __policyActive1 || __policyDisc1 === ('list');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
((!remoteNames || !multiSelectActive) ? (() => {
          loadHostTuiSessions(host);
        })() : undefined);
((shouldLoadTuiWindowTargets && (selectedStreamTarget?.host?.id !== host.id || !currentStreamTargets)) ? (() => {
          handleSelectStreamServer(host);
          autoEnterStreamRef.current = false;
        })() : undefined);
return;
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('choose');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
return;
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('resume');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
((!multiSelectActive) ? (() => { onResumeSession?.(sourceSessions[0]!.id); })() : undefined);
return;
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('open');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
((!multiSelectActive) ? (() => { onOpenSavedConnection?.(host); })() : undefined);
return;
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('catalog');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
break __policyT5;
}
}
return (selectedStreamTarget?.host?.id === host.id && !pickerError) ? (() => { return; })() : (!onPrepareStreamHost && !allStreamLookupSessions.some((item) => item.state === 'connected' && sessionSemanticOwnersMatch(host, item))) ? (() => {
      setWorkspacePickerError('无法连接此主机，请重试。');
      return;
    })() : (!onRequestStreamTargets) ? (() => {
      setWorkspacePickerError('主机目录读取入口不可用。');
      return;
    })() : (() => {
handleSelectStreamServer(host);
autoEnterStreamRef.current = false;
})();
};
const dispatchResolvedAppRouting = (
    host: Host,
    sessionId: string,
    resolvedTarget: RemoteWindowStreamTargetManifest,
    selectedKind: WorkspaceStreamTargetKind,
    userChoice: 'unset' | 'merge-multi-app' | 'standalone',
  ) => {
return (!workspaceExistingHostApps) ? (() => {
      onConnectStreamTarget?.(sessionId, resolvedTarget, selectedKind, currentStreamTargets ?? undefined);
      return;
    })() : (() => {
const targetKind = selectedKind === 'host-browser'
      ? 'host-browser'
      : isDesktopDisplayTarget(resolvedTarget)
        ? 'display'
        : 'app-window';
const hostSupportsVirtualDisplay = Boolean((currentStreamTargets ?? []).some(isWorkspaceVirtualDisplayTarget));
const existingHostAppCount = workspaceExistingHostApps.hostAppCount(host);
const hostVirtualDisplayInUse = workspaceExistingHostApps.hostVirtualDisplayInUse(host);
const action = decideAppStreamRouting({
      targetKind,
      existingHostAppCount,
      hostSupportsVirtualDisplay,
      hostVirtualDisplayInUse,
      userChoice,
    });
return (action === 'direct-solo') ? (() => {
      onConnectStreamTarget?.(sessionId, resolvedTarget, selectedKind, currentStreamTargets ?? undefined);
      return;
    })() : (action === 'standalone-virtual-display') ? (() => {
      const virtualTemplate = (currentStreamTargets ?? []).find(isWorkspaceVirtualDisplayTarget) ?? null;
      const container = measureStreamContainerViewport();
      const phoneSize = computePhoneVirtualDisplaySize(container.width, container.height);
      const adapted = virtualTemplate
        ? resolveWorkspaceVirtualDisplaySize(virtualTemplate, phoneSize, resolvedTarget)
        : null;
      onConnectStreamTarget?.(
        sessionId,
        adapted ?? resolvedTarget,
        selectedKind,
        currentStreamTargets ?? undefined,
        { routingMode: adapted ? 'standalone-virtual-display' : 'direct-solo-app' },
      );
      return;
    })() : (action === 'merge-multi-app') ? (() => {
      onConnectStreamTarget?.(sessionId, resolvedTarget, selectedKind, currentStreamTargets ?? undefined, {
        routingMode: 'merge-multi-app',
      });
      return;
    })() : (() => {
onConnectStreamTarget?.(sessionId, resolvedTarget, selectedKind, currentStreamTargets ?? undefined, {
      routingMode: 'direct-solo-app',
    });
})();
})();
};
const connectWorkspacePickerTarget = (
    target: RemoteWindowStreamTargetManifest,
    explicitKind?: WorkspaceStreamTargetKind,
  ) => {
const selectedKind = explicitKind ?? (workspacePickerKind && workspacePickerKind !== 'tui' ? workspacePickerKind : null);
const host = source;
return (!selectedKind || !host) ? (() => { return; })() : (() => {
const admission = decideConnectionsWorkspaceTargetAdmission({
      sessionId: catalogSessionId,
      selectedKind,
      target,
      availableTargets: (explicitKind ? currentStreamTargets : workspacePickerTargets) ?? [],
    });
return (admission.errorMessage) ? (() => {
      setWorkspacePickerError(admission.errorMessage);
      return;
    })() : (admission.action === 'open-virtual-sizer' && admission.resolvedTarget) ? (() => {
      const saved = readSavedVirtualDisplayDimensions();
      setWorkspaceVirtualCandidate(admission.resolvedTarget);
      setWorkspaceVirtualWidth(String(saved?.width ?? admission.resolvedTarget.videoTarget.windowBoundsTopLeftPx.width));
      setWorkspaceVirtualHeight(String(saved?.height ?? admission.resolvedTarget.videoTarget.windowBoundsTopLeftPx.height));
      setWorkspaceVirtualAdaptedAppId('');
      setWorkspaceVirtualError(null);
      return;
    })() : (() => {
for (let __policyOnce3 = (admission.action === 'connect-target' && admission.resolvedTarget && catalogSessionId) ? 1 : 0; __policyOnce3-- > 0;) {
      const liveTarget = admission.resolvedTarget!;
      const liveCatalogSessionId = catalogSessionId!;
      for (let __policyOnce44 = (multiSelectActive) ? 1 : 0; __policyOnce44-- > 0;) {
        const category = explicitKind ?? selectedKind;
        const appLabel = formatRemoteWindowAppName(liveTarget);
        const targetTitle = liveTarget.videoTarget.title?.trim();
        const label = targetTitle && targetTitle !== appLabel ? `${appLabel} · ${targetTitle}` : appLabel;
        toggleBatchItem({
          key: `${category}:${host.id}:${liveTarget.streamTargetId}`,
          category,
          label,
          kind: category,
          host,
          sessionId: liveCatalogSessionId,
          target: liveTarget,
          catalog: currentStreamTargets ?? undefined,
        });
        return;
      }
      dispatchResolvedAppRouting(host, liveCatalogSessionId, liveTarget, selectedKind, 'unset');
    }
})();
})();
};
const handleCloseWorkspacePickerTarget = async (target: RemoteWindowStreamTargetManifest) => {
return (!onCloseStreamTarget || !catalogSessionId || closingTargetId) ? (() => { return; })() : (async () => {
setClosingTargetId(target.streamTargetId);
setWorkspacePickerError(null);
try {
      const result = await onCloseStreamTarget(catalogSessionId, target) as { status?: string; error?: string } | undefined;
      for (let __policyOnce45 = (result && result.status && result.status !== 'closed') ? 1 : 0; __policyOnce45-- > 0;) {
        setWorkspacePickerError(result!.error || `关闭窗口失败 (${result!.status})`);
        return;
      }
      setStreamTargetSnapshot((current) =>
        current && current.sessionId === catalogSessionId
          ? {
              ...current,
              targets: current.targets.filter((item) => item.streamTargetId !== target.streamTargetId),
            }
          : current,
      );
      void loadStreamTargets(catalogSessionId);
    } catch (error) {
      setWorkspacePickerError(error instanceof Error ? error.message : '关闭窗口失败');
    } finally {
      setClosingTargetId((current) => (current === target.streamTargetId ? null : current));
    }
})();
};
const handleCloseWorkspaceTuiSession = async (host: Host, sessionName: string) => {
return (!onCloseWorkspaceTuiSession || closingTuiSessionKey) ? (() => { return; })() : (async () => {
const key = `${host.id}:${sessionName}`;
setClosingTuiSessionKey(key);
setWorkspacePickerError(null);
try {
      await onCloseWorkspaceTuiSession(host, sessionName);
      setRemoteNames((current) => current ? current.filter((name) => name !== sessionName) : current);
      ((onListWorkspaceSessions) ? (() => { loadHostTuiSessions(host); })() : undefined);
    } catch (error) {
      setWorkspacePickerError(error instanceof Error ? error.message : '关闭终端会话失败');
    } finally {
      setClosingTuiSessionKey((current) => (current === key ? null : current));
    }
})();
};
const handleLaunchWorkspacePickerTarget = async (
    request: { kind: 'browser' | 'app'; appName?: string; appBundleId?: string; newWindow?: boolean },
  ) => {
return (!onLaunchStreamTarget || !catalogSessionId || launchingTargetBusy) ? (() => { return; })() : (async () => {
setLaunchingTargetBusy(true);
setWorkspacePickerError(null);
try {
      const result = await onLaunchStreamTarget(catalogSessionId, request) as { status?: string; error?: string } | undefined;
      for (let __policyOnce47 = (result && result.status && result.status !== 'launched') ? 1 : 0; __policyOnce47-- > 0;) {
        setWorkspacePickerError(result!.error || `启动失败 (${result!.status})`);
        return;
      }
      window.setTimeout(() => {
        ((catalogSessionId) ? (() => { void loadStreamTargets(catalogSessionId); })() : undefined);
      }, 650);
    } catch (error) {
      setWorkspacePickerError(error instanceof Error ? error.message : '远程启动失败');
    } finally {
      setLaunchingTargetBusy(false);
    }
})();
};
const confirmWorkspaceVirtualDisplay = () => {
const host = source;
const selectedKind = workspacePickerKind;
return (!host || !workspaceVirtualCandidate || (selectedKind !== 'stream' && selectedKind !== 'host-browser')) ? (() => { return; })() : (() => {
const size = { width: Number(workspaceVirtualWidth), height: Number(workspaceVirtualHeight) };
const error = validateWorkspaceVirtualDisplaySize(size);
return (error) ? (() => {
      setWorkspaceVirtualError(error);
      return;
    })() : (() => {
const adaptedApp = workspaceVirtualAdaptedAppId
      ? (currentStreamTargets ?? []).find((item) => item.streamTargetId === workspaceVirtualAdaptedAppId) ?? null
      : null;
const target = resolveWorkspaceVirtualDisplaySize(workspaceVirtualCandidate, size, adaptedApp);
return (!target) ? (() => {
      setWorkspaceVirtualError('虚拟扩展屏目标无效，请重新读取主机目录。');
      return;
    })() : (() => {
writeSavedVirtualDisplayDimensions(size.width, size.height);
const sessionId = catalogSessionId;
return (!sessionId) ? (() => {
      setWorkspaceVirtualError('主机连接已变化，请重新选择主机。');
      return;
    })() : (multiSelectActive) ? (() => {
      toggleBatchItem({
        key: `${selectedKind}:${host.id}:${target.streamTargetId}`,
        category: selectedKind,
        label: target.videoTarget.title || VIRTUAL_DISPLAY_TARGET_TITLE,
        kind: selectedKind,
        host,
        sessionId,
        target,
        catalog: currentStreamTargets ?? undefined,
      });
      setWorkspaceVirtualCandidate(null);
      setWorkspaceVirtualError(null);
      return;
    })() : (() => {
onConnectStreamTarget?.(sessionId, target, selectedKind);
})();
})();
})();
})();
};
const setWorkspaceVirtualPreset = (preset: string) => {
return (preset === 'phone') ? (() => {
      const container = measureStreamContainerViewport();
      const phoneSize = computePhoneVirtualDisplaySize(container.width, container.height);
      setWorkspaceVirtualWidth(String(phoneSize.width));
      setWorkspaceVirtualHeight(String(phoneSize.height));
      setWorkspaceVirtualError(null);
      return;
    })() : (() => {
const presetRow = VIRTUAL_DISPLAY_RESOLUTION_PRESETS.find((item) => item.id === preset);
return (presetRow) ? (() => {
      setWorkspaceVirtualWidth(String(presetRow.width));
      setWorkspaceVirtualHeight(String(presetRow.height));
      setWorkspaceVirtualError(null);
      return;
    })() : (() => {
const legacy = {
      landscape: ['1280', '800'],
      portrait: [String(VIRTUAL_DISPLAY_DEFAULT_WIDTH), String(VIRTUAL_DISPLAY_DEFAULT_HEIGHT)],
      '4k': ['3840', '2160'],
    }[preset as 'landscape' | 'portrait' | '4k'];
((legacy) ? (() => {
      setWorkspaceVirtualWidth(legacy[0]);
      setWorkspaceVirtualHeight(legacy[1]);
      setWorkspaceVirtualError(null);
    })() : undefined);
})();
})();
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
      ((trimmed) ? (() => {
        next[key] = trimmed;
      })() : (() => {
        delete next[key];
      })());
      writeServerAliases(next);
      return next;
    });
    setEditingAliasKey(null);
    setAliasDraft('');
  };
return (workspacePicker) ? (() => {
    return (
      <ConnectionsWorkspacePickerSection
        source={source}
        sourceSupportsStream={resolvePickerSourceCanStream(source ?? null)}
        sourceHasBrowser={resolvePickerSourceCanStream(source ?? null)}
        tuiHost={tuiHost}
        savedConnections={savedConnections}
        orderedSavedConnections={orderedSavedConnections}
        serverAliases={serverAliases}
        relayDevices={relayDevices}
        allStreamLookupSessions={allStreamLookupSessions}
        hostHealthByKey={hostHealthByKey}
        sourceSessions={sourceSessions}
        remoteNames={remoteNames}
        workspacePickerKind={workspacePickerKind}
        workspacePickerError={workspacePickerError}
        workspacePickerLoading={workspacePickerLoading}
        pickerError={pickerError}
        workspacePickerTargets={workspacePickerTargets}
        workspacePickerTuiWindowTargets={workspacePickerTuiWindowTargets}
        workspacePickerTuiWindowsLoading={workspacePickerTuiWindowsLoading}
        selectedStreamHost={selectedStreamTarget?.host ?? null}
        pendingStreamSessionState={resolvedStreamPendingSession?.state}
        workspaceVirtualCandidate={workspaceVirtualCandidate}
        workspaceVirtualWidth={workspaceVirtualWidth}
        workspaceVirtualHeight={workspaceVirtualHeight}
        workspaceVirtualAdaptedAppId={workspaceVirtualAdaptedAppId}
        workspaceVirtualError={workspaceVirtualError}
        multiSelectMode={multiSelectActive}
        selectedBatchItems={selectedBatchItems}
        batchCommitBusy={batchCommitBusy}
        onToggleBatchItem={toggleBatchItem}
        onRemoveBatchItem={removeBatchItem}
        onCommitBatch={(options) => { void commitBatchSelection(options); }}
        onSetSourceId={handleSelectWorkspaceSource}
        onBackWorkspacePicker={backWorkspacePicker}
        onCancelWorkspacePicker={cancelWorkspacePicker}
        onClearWorkspaceContent={clearWorkspaceContent}
        onChooseWorkspacePickerKind={chooseWorkspacePickerKind}
        onConnectWorkspacePickerTarget={connectWorkspacePickerTarget}
        onCloseWorkspacePickerTarget={onCloseStreamTarget ? handleCloseWorkspacePickerTarget : undefined}
        onLaunchWorkspacePickerTarget={onLaunchStreamTarget && catalogSessionId ? handleLaunchWorkspacePickerTarget : undefined}
        onCloseWorkspaceTuiSession={onCloseWorkspaceTuiSession ? handleCloseWorkspaceTuiSession : undefined}
        closingTargetId={closingTargetId}
        closingTuiSessionKey={closingTuiSessionKey}
        launchingTargetBusy={launchingTargetBusy}
        onConfirmWorkspaceVirtualDisplay={confirmWorkspaceVirtualDisplay}
        onSetWorkspaceVirtualPreset={setWorkspaceVirtualPreset}
        onSetWorkspaceVirtualAdaptedAppId={setWorkspaceVirtualAdaptedAppId}
        onSetWorkspaceVirtualWidth={setWorkspaceVirtualWidth}
        onSetWorkspaceVirtualHeight={setWorkspaceVirtualHeight}
        onResumeSession={onResumeSession}
        onOpenSavedConnection={onOpenSavedConnection}
        onListWorkspaceSessions={onListWorkspaceSessions}
        onAddConnection={onAddConnection}
        onEditConnection={onEditConnection}
      />
    );
  })() : (() => {
return (
    <main
      data-testid="connections-home"
      className="connections-home-shell"
      style={{ ...pageStyle, minWidth: 0, overflowWrap: 'anywhere' }}
    >
      <div style={contentStyle}>
        <header
          data-testid="connections-home-header"
          style={{
            position: 'sticky',
            top: 0,
            zIndex: 4,
            margin: `calc(${mobileTheme.safeArea.top} * -1) -14px 0`,
            padding: `${mobileTheme.safeArea.top} 14px 10px`,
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
                width: '40px',
                height: '40px',
                borderRadius: '12px',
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
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            {onOpenFileHub ? (
              <AmbientButton
                variant="settings"
                data-connections-file-hub-entry="true"
                aria-label="文件中转站"
                title="跨端文件中转站 (T2S Hub)"
                onClick={onOpenFileHub}
                style={homeAction}
              >
                <span>中转站</span>
              </AmbientButton>
            ) : null}
            {onOpenClipboardHub ? (
              <AmbientButton
                variant="settings"
                data-connections-clipboard-hub-entry="true"
                aria-label="剪贴板与快捷短语"
                title="本机/共享剪贴板与快捷短语"
                onClick={onOpenClipboardHub}
                style={homeAction}
              >
                <span>剪贴板</span>
              </AmbientButton>
            ) : null}
            <AmbientButton
              variant="settings"
              data-connections-settings-entry="true"
              ref={settingsEntryRef}
              aria-label="设置和升级"
              title="设置和升级"
              onClick={onOpenSettings}
              style={homeAction}
            >
              <SettingsGlyph />
              <span>设置</span>
            </AmbientButton>
          </div>
        </header>

        <div
          data-testid="home-network-policy-bar"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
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
          <div style={{ display: 'flex', flexWrap: 'wrap', flex: '1 1 12rem', gap: '4px', minWidth: 0 }}>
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
                    ...homeAction,
                    flex: '1 1 auto',
                    padding: '0 9px',
                    borderRadius: '8px',
                    fontSize: '11px',
                    fontWeight: active ? 850 : 700,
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
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              minWidth: 0,
              maxWidth: '100%',
              boxSizing: 'border-box',
            }}
          >
            <div style={{ ...homeTitle, minWidth: 0, flex: '1 1 10rem' }}>
              {matchedLastStreamMachine.label} · {lastSuccessfulApp && lastSuccessfulApp.appBundleId !== lastStreamSession.appBundleId
                ? lastSuccessfulApp.appBundleId : lastStreamSession.title}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px' }}>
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
                  ...homeAction,
                  padding: '0 10px',
                  borderRadius: '9px',
                  fontSize: '12px',
                  fontWeight: 700,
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
                  ...homeAction,
                  padding: '0 14px',
                  borderRadius: '9px',
                  fontSize: '12px',
                  fontWeight: 800,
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
            {streamableMachines.length === 0 ? (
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
                  <AmbientButton type="button" variant="accent-wide" style={homeAction} onClick={dismissStreamCatalog}>
                    返回终端列表
                  </AmbientButton>
                </div>
              </div>
            ) : (
              <>
                {initialEntryMode === 'stream' || orderedSavedConnections.length === 0 ? (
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
                              ...homeAction,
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
                      flexWrap: 'wrap',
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
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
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
                        style={{ ...homeAction, padding: '0 10px', borderRadius: '8px', fontSize: '12px', fontWeight: 800 }}
                      >
                        网络诊断
                      </AmbientButton>
                      {resolvedStreamMachine.host && onPrepareStreamHost ? (
                        <AmbientButton
                          type="button"
                          data-testid="stream-entry-retry-connect"
                          onClick={() => triggerPrepareStreamHost(resolvedStreamMachine)}
                          style={{ ...homeAction, padding: '0 10px', borderRadius: '8px', fontSize: '12px', fontWeight: 800 }}
                        >
                          重试
                        </AmbientButton>
                      ) : null}
                    </div>
                  </div>
                ) : null}
                {resolvedStreamMachine ? (
                  <>
                    <div style={{ ...sectionHeaderStyle, flexWrap: 'wrap' }}>
                      <h2 style={{ ...sectionTitleStyle, flex: '1 1 10rem' }}>
                        {resolvedStreamMachine ? `串流选项 · ${resolvedStreamMachine.label}` : '串流选项'}
                      </h2>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                        {resolvedStreamSessionId ? (
                          <AmbientButton
                            type="button"
                            data-testid="stream-entry-refresh-targets"
                            disabled={!streamCatalog.availableOperations.includes('readCatalog')}
                            onClick={() => { void loadStreamTargets(resolvedStreamSessionId); }}
                            style={{ ...homeAction, padding: '0 10px', borderRadius: '8px', fontSize: '12px', fontWeight: 800 }}
                          >
                            {streamCatalog.state === 'checking' ? '加载中…' : '刷新'}
                          </AmbientButton>
                        ) : null}
                        <AmbientButton
                          type="button"
                          onClick={dismissStreamCatalog}
                          style={{ ...homeAction, padding: '0 10px', borderRadius: '8px', fontSize: '12px', fontWeight: 700 }}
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
                    <div data-testid="stream-entry-target-list" style={homeCardGrid}>
                      {(streamCatalog.availableOperations.includes('startStream') ? currentStreamTargets ?? [] : []).map((target) => {
                        const isDesktop = target.videoTarget.windowId.startsWith('display:');
                        const title = formatRemoteWindowAppName(target);
                        const bounds = target.videoTarget.windowBoundsTopLeftPx;
                        const touchLaunchPolicy = resolveTouchStreamLaunchPolicy(
                          isTouchScreenHostOrTarget({
                            hostCapabilities: resolvedStreamMachine.host?.hostCapabilities,
                            target,
                          }),
                        );
                        return (
                          <div
                            key={target.streamTargetId}
                            style={{ display: 'flex', alignItems: 'stretch', gap: '6px', width: '100%' }}
                          >
                            <AmbientButton
                              type="button"
                              data-testid="stream-entry-target-row"
                              onClick={() => resolvedStreamSessionId && launchStreamTarget(resolvedStreamSessionId, target)}
                              style={{
                                ...homeAction,
                                flexWrap: 'wrap',
                                flex: 1,
                                minWidth: 0,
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
                              <span style={{ minWidth: 0, flex: '1 1 8rem' }}>
                                <span style={homeTitle}>{title}</span>
                                <span style={{ display: 'block', marginTop: '3px', fontSize: '12px', color: mobileTheme.colors.lightMuted }}>
                                  {isDesktop ? '全屏桌面' : '应用窗口'}{bounds ? ` · ${Math.round(bounds.width)}×${Math.round(bounds.height)}` : ''}
                                </span>
                              </span>
                              <span style={{ fontSize: '12px', fontWeight: 900, color: 'var(--zterm-panel-accent)', whiteSpace: 'nowrap' }}>
                                进入串流 →
                              </span>
                            </AmbientButton>
                            {touchLaunchPolicy.showFloatingOption ? (
                              <AmbientButton
                                type="button"
                                data-testid="stream-entry-target-floating-btn"
                                onClick={() => {
                                  resolvedStreamSessionId
                                    && currentCatalogSessionRef.current === resolvedStreamSessionId
                                    && onConnectStreamTarget?.(
                                      resolvedStreamSessionId,
                                      target,
                                      'stream',
                                      currentStreamTargets ?? undefined,
                                      { openInFloatingWindow: true },
                                    );
                                }}
                                style={{
                                  ...homeAction,
                                  flexShrink: 0,
                                  padding: '0 12px',
                                  borderRadius: '14px',
                                  border: '1px solid var(--zterm-panel-accent)',
                                  background: 'var(--zterm-panel-surface)',
                                  color: 'var(--zterm-panel-accent)',
                                  fontSize: '12px',
                                  fontWeight: 800,
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                悬浮窗打开
                              </AmbientButton>
                            ) : null}
                          </div>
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

        <ConnectionsSavedServersSection
          savedConnections={savedConnections}
          orderedSavedConnections={orderedSavedConnections}
          orderedActiveSessions={orderedActiveSessions}
          activeSessionId={activeSessionId}
          relayDevices={relayDevices}
          hostHealthByKey={hostHealthByKey}
          streamHistory={streamHistory}
          streamableMachines={streamableMachines}
          serverAliases={serverAliases}
          serverUsage={serverUsage}
          editingAliasKey={editingAliasKey}
          aliasDraft={aliasDraft}
          canResumeRecordedStream={(record) => Boolean(findRecordedStreamMachine(record))}
          onResumeLastStream={handleResumeLastStream}
          onSelectStreamServer={handleSelectStreamServer}
          onResumeSession={onResumeSession}
          onOpenServerWithUsage={handleOpenServerWithUsage}
          onAddConnection={onAddConnection}
          onToggleServerFavorite={handleToggleServerFavorite}
          onToggleEditAlias={(prefKey, alias) => {
            setEditingAliasKey((current) => (current === prefKey ? null : prefKey));
            setAliasDraft(alias || '');
          }}
          onAliasDraftChange={setAliasDraft}
          onSaveAlias={handleSaveAlias}
        />
      </div>
    </main>
  );
})();
}
