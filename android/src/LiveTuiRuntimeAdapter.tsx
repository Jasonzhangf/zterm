// @policy-table
import {
  canSessionSendConnectedControl,
  isSessionOpenRuntimeEntry,
  parseConnectionConfigShareLink,
  projectTuiRuntimeConnectionState,
} from '@zterm/shared';
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactElement } from 'react';
import { Capacitor } from '@capacitor/core';
import type { TerminalTabWizardEntry } from '@zterm/shared/workspace/terminal-tab-wizard';
import {
  loadWorkspaceProfile,
  saveWorkspaceProfile,
  type WorkspaceGridLayout,
  type WorkspaceProfile,
} from '@zterm/shared/workspace/workspace-profile';
import { TerminalView } from './components/TerminalView';
import { FileTransferSheet } from './components/terminal/FileTransferSheet';
import { SessionScheduleSheet } from './components/terminal/SessionScheduleSheet';
import { TmuxSessionPickerSheet } from './components/tmux/TmuxSessionPickerSheet';
import { useSession } from './contexts/SessionContext';
import { useHostStorage } from './hooks/useHostStorage';
import { useOpenTabRuntime } from './hooks/useOpenTabRuntime';
import { useQuickActionStorage } from './hooks/useQuickActionStorage';
import { useRelayDeviceStream } from './hooks/useRelayDeviceStream';
import { useSessionDraftStorage } from './hooks/useSessionDraftStorage';
import { useSessionHistoryStorage } from './hooks/useSessionHistoryStorage';
import { useSessionOpenActions } from './hooks/useSessionOpenActions';
import { useShortcutActionStorage } from './hooks/useShortcutActionStorage';
import { TerminalShortcutEditorOverlay } from './components/terminal/TerminalShortcutEditorOverlay';
import { QuickActionEditorOverlay } from './components/terminal/QuickActionEditorOverlay';
import { useShortcutFrequencyStorage } from './hooks/useShortcutFrequencyStorage';
import { useTerminalShellActions } from './hooks/useTerminalShellActions';
import {
  TERMINAL_FONT_SIZE_OPTIONS,
  upsertBridgeServer,
  type BridgeSettings,
} from './lib/bridge-settings';
import { getBrowserStorage } from './lib/browser-storage';
import { projectHomeSavedConnections } from './lib/home-connection-projection';
import { resolveRequestedOpenTabActiveSessionId } from './lib/open-tab-intent';
import {
  buildPersistedOpenTabFromHostSession,
  readPersistedActiveSessionId,
  readPersistedOpenTabs,
  resolveHostForPersistedOpenTab,
} from './lib/open-tab-persistence';
import { openTerminalPage, type AppPageState } from './lib/page-state';
import { useFileBrowserSessionPortOwner } from './lib/plugin-file-browser/file-browser-session-port';
import type { useBridgeSettingsStorage } from './hooks/useBridgeSettingsStorage';
import type { Host, Session, TraversalRelayDeviceSnapshot } from './lib/types';
import { ImeAnchor } from './plugins/ImeAnchorPlugin';
import { useAppUrlAndNotificationListeners } from './pages/useAppUrlAndNotificationListeners';
import { buildBridgeTargetFromHost } from './lib/session-picker';
import { buildTransportTargetKey } from './lib/session-transport-runtime';
import { useVerificationSessionOpen, buildVerificationSessionTarget } from './hooks/useVerificationSessionOpen';
import type { ZtermVerificationDownloadTarget } from './lib/zterm-verification-queue';
import type {
  TuiLiveHostItem,
  TuiRuntimePort,
  TuiRuntimeSnapshot,
  TuiToolActionId,
} from './modules/tui';
import {
  LIVE_TUI_HOST_SOURCE_PROJECTION_CHIPS,
  LIVE_TUI_HOST_SOURCE_PROJECTION_TABLE,
  LIVE_TUI_PROFILE_RESTORE_TAB_CHIPS,
  LIVE_TUI_PROFILE_RESTORE_TAB_TABLE,
  LIVE_TUI_PROFILE_SAVE_TAB_CHIPS,
  LIVE_TUI_PROFILE_SAVE_TAB_TABLE,
  LIVE_TUI_TOOL_ACTION_ROUTE_CHIPS,
  LIVE_TUI_TOOL_ACTION_ROUTE_TABLE,
  APP_DEEP_LINK_SESSION_ROUTE_CHIPS,
  APP_DEEP_LINK_SESSION_ROUTE_TABLE,
  type LiveTuiToolExecutionRoute,
} from './live-tui-runtime-chips';

export interface LiveTuiRuntimeAdapterOptions {
  readonly bridgeSettings: BridgeSettings;
  readonly setBridgeSettings: ReturnType<typeof useBridgeSettingsStorage>['setSettings'];
  readonly latestSessionHostsRef?: MutableRefObject<Host[] | undefined>;
}

export interface LiveTuiRuntimeAdapterResult {
  readonly tuiRuntimePort: TuiRuntimePort;
  readonly relayDevices: TraversalRelayDeviceSnapshot[];
  readonly refreshControlDirectory: (reason: string) => Promise<boolean>;
  readonly renderAccessoryOverlays: () => ReactElement;
  readonly workspaceProfile: {
    save(gridLayout: WorkspaceGridLayout): void;
    restore(): WorkspaceGridLayout | undefined;
  };
  readonly newTerminalTab: TerminalTabWizardEntry;
  readonly hosts: Host[];
  readonly prepareHostSession: (host: Host) => string;
}

function resolveFontSizePx(sizeKey: BridgeSettings['terminalFontSize']): number {
  const found = TERMINAL_FONT_SIZE_OPTIONS.find((opt) => opt.id === sizeKey);
  return found?.pixels ?? 13;
}

export function useLiveTuiRuntimePort({
  bridgeSettings,
  setBridgeSettings,
  latestSessionHostsRef,
}: LiveTuiRuntimeAdapterOptions): LiveTuiRuntimeAdapterResult {
  const sessionCtx = useSession();
  const { hosts, isLoaded: hostsLoaded, upsertHost } = useHostStorage();
  const { relayDevices, refreshControlDirectory } = useRelayDeviceStream({
    bridgeSettings,
    setBridgeSettings,
  });
  const { quickActions, setQuickActions } = useQuickActionStorage();
  const { shortcutActions, setShortcutActions } = useShortcutActionStorage();
  const shortcutFrequencyStorage = useShortcutFrequencyStorage();
  const {
    drafts: sessionDrafts,
    setDraft: setSessionDraft,
    clearDraft: clearSessionDraft,
    pruneDrafts,
  } = useSessionDraftStorage();
  const {
    sessionGroups,
    setSessionGroupSelection,
    markSessionGroupEntered,
    deleteSessionGroup,
    pruneSessionGroupSelectionToRemoteTruth,
  } = useSessionHistoryStorage(relayDevices);

  const [, setPageState] = useState<AppPageState>(() => openTerminalPage());
  const [visibleLiveIds, setVisibleLiveIds] = useState<string[]>([]);
  const [fileTransferSessionId, setFileTransferSessionId] = useState<string | null>(null);
  const [scheduleSessionId, setScheduleSessionId] = useState<string | null>(null);
  const [screenshotPreview, setScreenshotPreview] = useState<{
    sessionId: string;
    dataUrl: string;
    width?: number;
    height?: number;
  } | null>(null);
  const [toolError, setToolError] = useState<string | null>(null);
  const [shortcutEditorOpen, setShortcutEditorOpen] = useState(false);
  const [quickActionEditorOpen, setQuickActionEditorOpen] = useState(false);
  const [appDialog, setAppDialog] = useState<{ tone: 'error' | 'warning' | 'success' | 'info'; title: string; message: string } | null>(null);
  const [pendingVerificationSessionTarget, setPendingVerificationSessionTarget] = useState<ZtermVerificationDownloadTarget | null>(null);
  const openSessionDeepLinkRef = useRef<((targetKey: string, channelId: string, sessionName: string) => void) | null>(null);
  const handleStoppedSessionNotificationRef = useRef<((sessionName: string) => void) | null>(null);
  const { openVerificationSession } = useVerificationSessionOpen();

  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const pendingImageSessionIdRef = useRef<string | null>(null);
  const restoredOnceRef = useRef(false);
  const initialPersistedRestoreRef = useRef<{
    tabs: ReturnType<typeof readPersistedOpenTabs>;
    activeSessionId: string | null;
  } | null>(null);
  ((initialPersistedRestoreRef.current === null) ? (() => {
    initialPersistedRestoreRef.current = {
      tabs: readPersistedOpenTabs().filter((tab) => Boolean(tab.sessionName?.trim())),
      activeSessionId: readPersistedActiveSessionId(),
    };
  })() : undefined);
  const listenersRef = useRef(new Set<() => void>());
  const latestCtxRef = useRef(sessionCtx);
  latestCtxRef.current = sessionCtx;
  const latestUpsertHostRef = useRef(upsertHost);
  latestUpsertHostRef.current = upsertHost;
  const latestBridgeSettingsRef = useRef(bridgeSettings);
  latestBridgeSettingsRef.current = bridgeSettings;
  const latestDraftsRef = useRef(sessionDrafts);
  latestDraftsRef.current = sessionDrafts;

  const ensureTerminalPageVisible = useCallback(() => {
    setPageState((current) => (current.kind === 'terminal' ? current : openTerminalPage()));
  }, []);

  // Canonical v1 home connection projection (saved hosts + bridge presets + online Relay daemons)
  const projectedHosts = useMemo(
    () => projectHomeSavedConnections(hosts, bridgeSettings, relayDevices),
    [hosts, bridgeSettings, relayDevices],
  );

  ((latestSessionHostsRef) ? (() => {
    latestSessionHostsRef.current = projectedHosts;
  })() : undefined);

  const hostMap = useMemo(() => {
    const map = new Map<string, Host>();
    for (const host of projectedHosts) {
      map.set(host.id, host);
    }
    return map;
  }, [projectedHosts]);

  const hostMapRef = useRef(hostMap);
  hostMapRef.current = hostMap;
  const newTabHosts = hosts.filter((host) => host.sessionName.trim());

  const {
    openTabState,
    terminalSessions,
    terminalActiveSession,
    sessionIds,
    runtimeRefs,
    applyOpenTabState,
    handleSwitchSession,
    handleRenameSession,
    handleCloseSession,
    auditOpenTabsAgainstRemoteSessions,
  } = useOpenTabRuntime({
    bridgeSettings,
    hosts: projectedHosts,
    hostsLoaded,
    restoreSwitchReason: 'explicit-resume',
    sessions: sessionCtx.state.sessions,
    sessionGroups,
    relayDevices,
    runtimeActiveSessionId: sessionCtx.state.activeSessionId,
    createSession: sessionCtx.createSession,
    closeSession: sessionCtx.closeSession,
    switchSession: sessionCtx.switchSession,
    moveSession: sessionCtx.moveSession,
    renameSession: sessionCtx.renameSession,
    reconnectSession: sessionCtx.reconnectSession,
    resumeActiveSessionTransport: sessionCtx.resumeActiveSessionTransport,
    notifyTargetNetworkSignal: sessionCtx.notifyTargetNetworkSignal,
    reportTargetNetworkProbeError: sessionCtx.reportTargetNetworkProbeError,
    manageTmuxSessionsOnOpenTransport: sessionCtx.manageTmuxSessionsOnOpenTransport,
    queryTerminalSessionCatalogOnOpenTransport: sessionCtx.queryTerminalSessionCatalogOnOpenTransport,
    clearSessionDraft,
    ensureTerminalPageVisible,
    setPageState,
    pruneSessionGroupSelectionToRemoteTruth,
  });

  const fileBrowserSessionPortOwner = useFileBrowserSessionPortOwner({
    send: sessionCtx.sendMessageRaw,
    subscribe: sessionCtx.onFileTransferMessage,
  });

  useEffect(() => {
    fileBrowserSessionPortOwner.reconcile(terminalSessions.map((session) => session.id));
  }, [fileBrowserSessionPortOwner, terminalSessions]);

  const markRuntimeSessionEntered = useCallback(
    (sessionId: string) => {
const session =
        runtimeRefs.sessionsRef.current.find((candidate) => candidate.id === sessionId) || null;
return (!session || !isSessionOpenRuntimeEntry(session) || !session.sessionName.trim()) ? (() => {
        return;
      })() : (() => {
markSessionGroupEntered(
        {
          name:
            session.connectionName ||
            session.bridgeHost ||
            session.daemonHostId ||
            session.sessionName,
          bridgeHost: session.bridgeHost,
          bridgePort: session.bridgePort,
          daemonHostId: session.daemonHostId,
          authToken: session.authToken,
        },
        session.sessionName,
      );
})();
},
    [markSessionGroupEntered, runtimeRefs.sessionsRef],
  );

  const handleSwitchSessionWithHistory = useCallback(
    (sessionId: string) => {
      markRuntimeSessionEntered(sessionId);
      handleSwitchSession(sessionId);
    },
    [handleSwitchSession, markRuntimeSessionEntered],
  );

  const {
    handleTerminalInput,
    handleTerminalViewportChange,
    handleTerminalResize,
    sessionRenderBufferStore,
  } = useTerminalShellActions({
    sendInput: sessionCtx.sendInput,
    updateSessionViewport: sessionCtx.updateSessionViewport,
    sendTerminalResize: sessionCtx.sendTerminalResize,
    getSessionRenderBufferStore: sessionCtx.getSessionRenderBufferStore,
    setSessionDraft,
    clearSessionDraft,
    pruneDrafts,
    sessionIds,
    runtimeRefs,
    handleSwitchSession: handleSwitchSessionWithHistory,
    bridgeSettings,
    shortcutFrequencyStorage,
  });

  const {
    pickerMode,
    pickerTarget,
    pickerInitialSessions,
    handleOpenSavedConnection,
    handlePrepareStreamHost,
    handleOpenQuickTabPicker,
    handleOpenSingleTmuxSession,
    handleOpenMultipleTmuxSessions,
    handleCloseGroupSession,
    handleSaveServerGroupSelection,
    handleSelectCleanSession,
    handleRemoteSessionsRefreshed,
    closePicker,
  } = useSessionOpenActions({
    bridgeSettings,
    setBridgeSettings,
    hosts: projectedHosts,
    sessionGroups,
    relayDevices,
    deleteSessionGroup,
    pruneSessionGroupSelectionToRemoteTruth,
    setSessionGroupSelection,
    markSessionGroupEntered,
    createSession: sessionCtx.createSession,
    closeSession: sessionCtx.closeSession,
    reconnectSession: sessionCtx.reconnectSession,
    switchSession: sessionCtx.switchSession,
    renameRemoteSession: sessionCtx.renameRemoteSession,
    manageTmuxSessionsOnOpenTransport: sessionCtx.manageTmuxSessionsOnOpenTransport,
    queryTerminalSessionCatalogOnOpenTransport: sessionCtx.queryTerminalSessionCatalogOnOpenTransport,
    runtimeActiveSessionId: sessionCtx.state.activeSessionId,
    runtimeRefs,
    ensureTerminalPageVisible,
    applyOpenTabState,
    onError: (message) => {
      setToolError(message);
    },
    setPageState,
    auditOpenTabsAgainstRemoteSessions,
  });

  // Cold-restore persisted open tabs once hosts are loaded (filtering out invalid/empty-sessionName tabs)
  // and kick off background remote audit via useOpenTabRuntime.
  useEffect(() => {
return (!hostsLoaded || restoredOnceRef.current) ? (() => { return; })() : (sessionCtx.state.sessions.length > 0) ? (() => {
      restoredOnceRef.current = true;
      return;
    })() : (() => {
restoredOnceRef.current = true;
const persistedTabs = initialPersistedRestoreRef.current?.tabs ?? [];
return (persistedTabs.length === 0) ? (() => { return; })() : (() => {
const persistedActiveId = initialPersistedRestoreRef.current?.activeSessionId ?? null;
const restoredTabs: typeof persistedTabs = [];
let remappedActiveSessionId: string | undefined;
__policyT1: for (const tab of persistedTabs) {
      const resolvedHost = resolveHostForPersistedOpenTab({
        tab,
        hosts: projectedHosts,
      });
      for (let __policyOnce3 = (!resolvedHost) ? 1 : 0; __policyOnce3-- > 0;) { continue __policyT1; }
      const createdId = latestCtxRef.current.createSession(
        resolvedHost,
        {
          sessionId: tab.sessionId,
          customName: tab.customName,
          connect: false,
        },
      );
      restoredTabs.push({
        ...tab,
        sessionId: createdId,
      });
      ((tab.sessionId === persistedActiveId) ? (() => {
        remappedActiveSessionId = createdId;
      })() : undefined);
    }
const targetActiveSessionId = resolveRequestedOpenTabActiveSessionId(restoredTabs, remappedActiveSessionId);
((targetActiveSessionId) ? (() => {
      applyOpenTabState(
        {
          tabs: restoredTabs,
          activeSessionId: targetActiveSessionId,
        },
        {
          switchRuntime: 'explicit-resume',
          markExplicitTruth: true,
        },
      );
      latestCtxRef.current.setLiveSessionIds([targetActiveSessionId]);
      latestCtxRef.current.switchSession(targetActiveSessionId, {
        refreshSource: 'explicit-resume',
      });
      void auditOpenTabsAgainstRemoteSessions('resume').catch((err) => { console.warn('[LiveTuiRuntimeAdapter] resume tab audit failed:', err); });
    })() : undefined);
})();
})();
}, [
    applyOpenTabState,
    auditOpenTabsAgainstRemoteSessions,
    hostsLoaded,
    projectedHosts,
    sessionCtx.state.sessions.length,
  ]);

  // Keep SessionContext.setLiveSessionIds synced with all visible TUI panes (multi-pane aware)
  useEffect(() => {
const validIds = new Set(sessionCtx.state.sessions.map((s) => s.id));
const filtered = visibleLiveIds.filter((id) => validIds.has(id));
return (filtered.length > 0) ? (() => {
      sessionCtx.setLiveSessionIds(filtered);
      return;
    })() : (() => {
const activeId = terminalActiveSession?.id ?? sessionCtx.state.activeSessionId;
sessionCtx.setLiveSessionIds(activeId ? [activeId] : []);
})();
}, [
    visibleLiveIds,
    terminalActiveSession?.id,
    sessionCtx.state.activeSessionId,
    sessionCtx.state.sessions,
    sessionCtx.setLiveSessionIds,
  ]);

  const actionsRef = useRef({
    handleOpenSavedConnection,
    handlePrepareStreamHost,
    handleOpenQuickTabPicker,
    handleSwitchSessionWithHistory,
    handleCloseSession,
    handleTerminalInput,
    handleTerminalResize,
    handleTerminalViewportChange,
    sessionRenderBufferStore,
    setSessionDraft,
  });
  actionsRef.current = {
    handleOpenSavedConnection,
    handlePrepareStreamHost,
    handleOpenQuickTabPicker,
    handleSwitchSessionWithHistory,
    handleCloseSession,
    handleTerminalInput,
    handleTerminalResize,
    handleTerminalViewportChange,
    sessionRenderBufferStore,
    setSessionDraft,
  };

  const mergedHostItems = useMemo<readonly TuiLiveHostItem[]>(() => {
    return Object.freeze(
      projectedHosts.map((host) => {
        const source = LIVE_TUI_HOST_SOURCE_PROJECTION_CHIPS.run(
          LIVE_TUI_HOST_SOURCE_PROJECTION_TABLE,
          {
            relayHostId: host.relayHostId,
            relayDeviceId: host.relayDeviceId,
            hasBridgeServerTag: (host.tags || []).includes('bridge-server'),
          },
        );
        const endpoint = `${host.bridgeHost || host.daemonHostId || host.relayHostId || 'server'}:${host.bridgePort}`;
        return Object.freeze({
          hostId: host.id,
          name: host.name || host.bridgeHost || host.id,
          address: endpoint,
          source,
        });
      }),
    );
  }, [projectedHosts]);

  const snapshot = useMemo<TuiRuntimeSnapshot>(() => {
    const statusByState: Record<string, 'connected' | 'connecting' | 'error' | 'disconnected'> = {
      connected: 'connected',
      connecting: 'connecting',
      error: 'error',
    };
    const sessionItems = sessionCtx.state.sessions.map((s) => ({
      sessionId: s.id,
      hostId: s.hostId,
      hostName: s.connectionName || s.bridgeHost || s.hostId,
      title: s.customName || s.sessionName || s.title || s.id,
      status: statusByState[s.state] ?? 'disconnected',
    }));

    const activeSession =
      sessionCtx.state.sessions.find((s) => s.id === sessionCtx.state.activeSessionId) ??
      terminalActiveSession;

    const connectionState: TuiRuntimeSnapshot['connectionState'] = projectTuiRuntimeConnectionState(activeSession);

    return Object.freeze({
      mode: 'live' as const,
      hosts: mergedHostItems,
      sessions: Object.freeze(sessionItems),
      activeSessionId: activeSession?.id ?? null,
      activeHostName: activeSession?.connectionName || activeSession?.bridgeHost || null,
      connectionState,
      quickActions: Object.freeze(quickActions.map((item) => Object.freeze({ id: item.id, label: item.label, sequence: item.sequence, order: item.order }))),
      shortcutActions: Object.freeze(shortcutActions.map((item) => Object.freeze({ id: item.id, label: item.label, sequence: item.sequence, order: item.order, row: item.row }))),
    });
  }, [
    mergedHostItems,
    sessionCtx.state.sessions,
    sessionCtx.state.activeSessionId,
    terminalActiveSession,
    quickActions,
    shortcutActions,
  ]);

  const snapshotRef = useRef<TuiRuntimeSnapshot>(snapshot);
  snapshotRef.current = snapshot;

  useEffect(() => {
    for (const listener of Array.from(listenersRef.current)) {
      listener();
    }
  }, [snapshot]);

  const handleImportConnectionShareLink = useCallback((input: string) => {
    const parsed = parseConnectionConfigShareLink(input);
    return parsed.ok
      ? (() => {
          const importedHosts = parsed.hosts.map((host) => upsertHost(host));
          (parsed.quickActions.length > 0 ? setQuickActions(parsed.quickActions) : undefined);
          (parsed.shortcutActions.length > 0 ? setShortcutActions(parsed.shortcutActions) : undefined);
          return setBridgeSettings((current) => importedHosts.reduce(
            (settings, importedHost) => upsertBridgeServer(settings, {
              name: importedHost.name,
              targetHost: importedHost.bridgeHost,
              targetPort: importedHost.bridgePort,
              authToken: importedHost.authToken,
              relayHostId: importedHost.daemonHostId || importedHost.relayHostId,
              relayDeviceId: importedHost.relayDeviceId,
              relayDeviceName: importedHost.name,
            }),
            current,
          )).ok
            ? {
                ok: true as const,
                name: [
                  importedHosts.length === 1 ? importedHosts[0]!.name : `${importedHosts.length} 个连接`,
                  parsed.quickActions.length > 0 ? `${parsed.quickActions.length} 个文本快捷指令` : '',
                  parsed.shortcutActions.length > 0 ? `${parsed.shortcutActions.length} 个终端快捷键` : '',
                ].filter(Boolean).join('，'),
              }
            : { ok: false as const, error: '桥接设置持久化失败' };
        })()
      : parsed;
  }, [setBridgeSettings, upsertHost]);

  useAppUrlAndNotificationListeners({
    handleImportConnectionShareLink,
    openSessionDeepLinkRef,
    handleStoppedSessionNotificationRef,
    setPendingVerificationSessionTarget,
    setAppDialog,
  });

  useEffect(() => {
    (hostsLoaded && pendingVerificationSessionTarget?.fileName)
      ? openVerificationSession({
          hosts,
          sessionName: 'default',
          onOpenSession: (host, sessionName) => {
            handleOpenSingleTmuxSession(buildVerificationSessionTarget(host), sessionName);
          },
          onError: (message) => {
            setAppDialog({ tone: 'error', title: '验证下载失败', message });
          },
        })
      : undefined;
    (pendingVerificationSessionTarget ? setPendingVerificationSessionTarget(null) : undefined);
  }, [hostsLoaded, hosts, pendingVerificationSessionTarget, openVerificationSession, handleOpenSingleTmuxSession]);

  handleStoppedSessionNotificationRef.current = (sessionName) => {
    const recentHost = [...hosts]
      .sort((left, right) => (right.lastConnected ?? 0) - (left.lastConnected ?? 0))
      .find((host) => (host.lastConnected ?? 0) > 0)
      || hosts[0];
    (recentHost ? handleOpenSingleTmuxSession(buildBridgeTargetFromHost(recentHost), sessionName) : undefined);
  };

  openSessionDeepLinkRef.current = (targetKey, channelId, sessionName) => {
    const trimmedTarget = targetKey.trim();
    const trimmedSession = sessionName.trim();
    const matchingSession = trimmedTarget && trimmedSession
      ? [...sessionCtx.state.sessions]
          .sort((left, right) => (
            (right.id === sessionCtx.state.activeSessionId ? 1 : 0)
            - (left.id === sessionCtx.state.activeSessionId ? 1 : 0)
          ))
          .find((candidate) => (
            isSessionOpenRuntimeEntry(candidate)
            && candidate.sessionName === trimmedSession
            && buildTransportTargetKey(candidate) === trimmedTarget
          ))
      : undefined;
    const matchingHost = trimmedTarget
      ? hosts.find((host) => buildTransportTargetKey(host) === trimmedTarget)
      : undefined;
    const route = APP_DEEP_LINK_SESSION_ROUTE_CHIPS.run(APP_DEEP_LINK_SESSION_ROUTE_TABLE, {
      targetKey,
      channelId,
      sessionName,
      matchingSessionId: matchingSession?.id ?? null,
      matchingHostFound: Boolean(matchingHost),
    });
    (route.action === 'switch-existing-session' && route.matchingSessionId
      ? actionsRef.current.handleSwitchSessionWithHistory(route.matchingSessionId)
      : undefined);
    (route.action === 'open-host-tmux-session' && matchingHost
      ? handleOpenSingleTmuxSession(buildBridgeTargetFromHost(matchingHost), route.sessionName)
      : undefined);
    (route.warningMessage
      ? setAppDialog({ tone: 'warning', title: route.warningTitle, message: route.warningMessage })
      : undefined);
  };

  const executeTool = useCallback((sessionId: string, toolId: TuiToolActionId) => {
    const ctx = latestCtxRef.current;
    const plan = LIVE_TUI_TOOL_ACTION_ROUTE_CHIPS.run(
      LIVE_TUI_TOOL_ACTION_ROUTE_TABLE,
      { toolId },
    );
    const handlers: Record<LiveTuiToolExecutionRoute, () => void> = {
      'open-file-transfer': () => {
        setFileTransferSessionId(sessionId);
      },
      'trigger-image-picker': () => {
        pendingImageSessionIdRef.current = sessionId;
        imageInputRef.current?.click();
      },
      'resume-transport': () => {
        ctx.resumeActiveSessionTransport(sessionId);
      },
      'request-remote-screenshot': () => {
        void ctx
          .requestRemoteScreenshot(sessionId)
          .then((result) => {
            setScreenshotPreview(
              result.dataBase64
                ? {
                    sessionId,
                    dataUrl: `data:${result.mimeType || 'image/png'};base64,${result.dataBase64}`,
                  }
                : null,
            );
            setToolError(result.dataBase64 ? null : '远端截图为空');
          })
          .catch((error: unknown) => {
            setToolError(error instanceof Error ? error.message : String(error));
          });
      },
      'open-schedule-sheet': () => {
        ctx.requestScheduleList(sessionId);
        setScheduleSessionId(sessionId);
      },
      'send-ansi-sequence': () => {
        ctx.sendInput(sessionId, plan.ansiSequence ?? '');
      },
      'open-shortcut-editor': () => {
        setShortcutEditorOpen(true);
      },
      'open-quick-action-editor': () => {
        setQuickActionEditorOpen(true);
      },
      noop: () => {},
    };
    handlers[plan.route]();
  }, []);

  const tuiRuntimePort = useMemo<TuiRuntimePort>(
    () => ({
      getSnapshot: () => snapshotRef.current,
      subscribe: (listener) => {
        listenersRef.current.add(listener);
        return () => {
          listenersRef.current.delete(listener);
        };
      },
      connectHost: (hostId) => {
const host = hostMapRef.current.get(hostId);
return (!host) ? (() => { return; })() : (() => {
actionsRef.current.handleOpenSavedConnection(host);
})();
},
      openSessionPicker: (hostId) => {
        actionsRef.current.handleOpenQuickTabPicker(undefined, hostId);
      },
      quickConnect: (input) => {
const cleanHost = input.host.trim();
return (!cleanHost) ? (() => { return; })() : (() => {
const cleanPort = Number.isFinite(input.port) && input.port > 0 ? input.port : 3001;
const cleanSession = input.sessionName?.trim() || 'main';
const hostObj: Host = {
          id: `quick-${cleanHost}-${cleanPort}`,
          createdAt: Date.now(),
          name: input.name?.trim() || cleanHost,
          bridgeHost: cleanHost,
          bridgePort: cleanPort,
          sessionName: cleanSession,
          authToken: input.authToken?.trim() || undefined,
          authType: 'password',
          tags: [],
          pinned: false,
        };
latestUpsertHostRef.current(hostObj);
actionsRef.current.handleOpenSavedConnection(hostObj);
})();
},
      selectSession: (sessionId) => {
        actionsRef.current.handleSwitchSessionWithHistory(sessionId);
      },
      closeSession: (sessionId) => {
        actionsRef.current.handleCloseSession(sessionId);
      },
      reconnectSession: (sessionId) => {
        latestCtxRef.current.reconnectSession(sessionId);
      },
      sendInput: (sessionId, sequence) => {
        actionsRef.current.handleTerminalInput(sessionId, sequence);
      },
      getDraft: (sessionId) => latestDraftsRef.current[sessionId] ?? '',
      setDraft: (sessionId, draft) => {
        actionsRef.current.setSessionDraft(sessionId, draft);
      },
      executeTool,
      setImeVisible: (_sessionId, visible) => {
        ((Capacitor.isNativePlatform()) ? (() => {
          void ImeAnchor.setEditorActive({ active: visible })
            .then(async () => {
              for (const __policyCond7 of [(visible)]) { for (let __policyOnce7 = __policyCond7 ? 1 : 0; __policyOnce7-- > 0;) {
                await ImeAnchor.show();
              } for (let __policyElse7 = __policyCond7 ? 0 : 1; __policyElse7-- > 0;) {
                await ImeAnchor.hide();
              } }
            })
            .catch(() => {});
        })() : undefined);
      },
      setVisibleLiveSessionIds: (ids) => {
        setVisibleLiveIds((prev) => {
return (prev.length === ids.length && prev.every((v, idx) => v === ids[idx])) ? (() => {
            return prev;
          })() : (() => {
return [...ids];
})();
});
      },
      renderStage: ({ sessionId, focused, showLineNumbers, copyMode, showDebugStatus }) => {
        const ctx = latestCtxRef.current;
        const settings = latestBridgeSettingsRef.current;
        const activeSession = ctx.state.sessions.find((s) => s.id === sessionId);
        const isConnected = canSessionSendConnectedControl(activeSession);
        const fontSize = resolveFontSizePx(settings.terminalFontSize);
        const showStatusBanner = Boolean(activeSession && !isConnected);
        const debugMetrics = showDebugStatus ? ctx.getSessionDebugMetrics(sessionId) : null;
        const traversalDiag = showDebugStatus
          ? ctx.getSessionTraversalDiagnostics(sessionId)
          : null;

        return (
          <div
            data-testid="live-tui-terminal-stage"
            style={{
              width: '100%',
              height: '100%',
              position: 'relative',
              display: 'flex',
              flexDirection: 'column',
              background: '#0d1117',
            }}
          >
            <div style={{ flex: 1, minHeight: 0, width: '100%', position: 'relative' }}>
              <TerminalView
                sessionId={sessionId}
                sessionBufferStore={actionsRef.current.sessionRenderBufferStore}
                active={focused}
                live={true}
                allowDomFocus={focused && isConnected}
                fontSize={fontSize}
                themeId={settings.terminalThemeId}
                widthMode={settings.terminalWidthMode}
                showAbsoluteLineNumbers={showLineNumbers}
                copyModeActive={copyMode}
                onInput={(sid, data) => {
                  ((isConnected) ? (() => {
                    actionsRef.current.handleTerminalInput(sid, data);
                  })() : undefined);
                }}
                onResize={
                  isConnected
                    ? (sid, cols, rows) => {
                        actionsRef.current.handleTerminalResize(sid, cols, rows);
                      }
                    : undefined
                }
                onViewportChange={
                  isConnected
                    ? (sid, range) => {
                        actionsRef.current.handleTerminalViewportChange(sid, range);
                      }
                    : undefined
                }
              />
            </div>

            {showDebugStatus && debugMetrics ? (
              <div
                data-testid="live-tui-debug-overlay"
                style={{
                  position: 'absolute',
                  top: '54px',
                  right: '14px',
                  zIndex: 14,
                  padding: '6px 10px',
                  borderRadius: '10px',
                  border: '1px solid var(--zshell-border)',
                  background: 'var(--zshell-surface)',
                  color: 'var(--zshell-text)',
                  fontSize: '11px',
                  fontFamily: 'ui-monospace, monospace',
                  backdropFilter: 'blur(12px)',
                  pointerEvents: 'none',
                }}
              >
                <div>
                  route: {traversalDiag?.resolvedPath || activeSession?.resolvedPath || 'ws'} ·
                  status: {debugMetrics.status} · {debugMetrics.renderHz}Hz
                </div>
                <div>
                  down: {Math.round(debugMetrics.downlinkBps / 1024)}KB/s · up:{' '}
                  {Math.round(debugMetrics.uplinkBps / 1024)}KB/s
                </div>
              </div>
            ) : null}

            {showStatusBanner && activeSession ? (
              <div
                data-testid="live-tui-connection-banner"
                style={{
                  position: 'absolute',
                  top: '50%',
                  left: '50%',
                  transform: 'translate(-50%, -50%)',
                  zIndex: 15,
                  padding: '12px 16px',
                  borderRadius: '14px',
                  border: '1px solid var(--zshell-border)',
                  background: 'var(--zshell-surface)',
                  color: 'var(--zshell-text)',
                  backdropFilter: 'blur(16px)',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: '8px',
                  maxWidth: 'min(360px, 88vw)',
                  textAlign: 'center',
                }}
              >
                <div style={{ fontSize: '13px', fontWeight: 700 }}>
                  {activeSession.connectionName || activeSession.bridgeHost} ·{' '}
                  {activeSession.sessionName || activeSession.title}
                </div>
                <div style={{ fontSize: '12px', color: 'var(--zshell-muted)' }}>
                  状态：{activeSession.state}
                  {activeSession.lastConnectStage ? ` (${activeSession.lastConnectStage})` : ''}
                  {activeSession.lastError ? ` · ${activeSession.lastError}` : ''}
                </div>
                <button
                  type="button"
                  className="zshell-btn"
                  data-active="true"
                  onClick={() => {
                    actionsRef.current.handleSwitchSessionWithHistory(sessionId);
                    ctx.reconnectSession(sessionId);
                  }}
                >
                  立即重连
                </button>
              </div>
            ) : null}
          </div>
        );
      },
    }),
    [executeTool],
  );

  const fileTransferSession = fileTransferSessionId
    ? terminalSessions.find((s) => s.id === fileTransferSessionId) || null
    : null;
  const fileBrowserPort = fileTransferSession
    ? fileBrowserSessionPortOwner.resolve({ session: fileTransferSession })
    : null;
  const scheduleSession = scheduleSessionId
    ? terminalSessions.find((s) => s.id === scheduleSessionId) || null
    : null;
  const scheduleState = scheduleSessionId
    ? sessionCtx.getSessionScheduleState(scheduleSessionId)
    : undefined;

  const resolveProfileHost = (id: string) => hostMap.get(id) ?? hosts.find((host) => host.id === id);
  const saveProfile = (gridLayout: WorkspaceGridLayout) => {
return (!openTabState.activeSessionId) ? (() => { throw new Error('打开一个终端会话后再保存工作台。'); })() : (() => {
const paneId = 'terminal-pane';
const tabs = openTabState.tabs.map((tab, index): WorkspaceProfile['panes'][number]['tabs'][number] => {
const saveTabAdmission = LIVE_TUI_PROFILE_SAVE_TAB_CHIPS.run(
        LIVE_TUI_PROFILE_SAVE_TAB_TABLE,
        {
          terminalBackend: tab.terminalBackend,
          hostFound: Boolean(resolveProfileHost(tab.hostId)),
        },
      );
return (saveTabAdmission === 'reject-rex-backend' || tab.terminalBackend === 'rex') ? (() => {
        throw new Error('共享工作台暂不支持保存需要稳定身份的 Rex 会话。');
      })() : (saveTabAdmission === 'reject-unsaved-host') ? (() => {
        throw new Error(`请先保存「${tab.connectionName}」的连接配置。`);
      })() : (() => {
return {
        id: `tab-${index + 1}`,
        title: tab.customName || tab.sessionName,
        target: {
          type: 'remote-tui',
          hostId: tab.hostId,
          sessionName: tab.sessionName,
          backend: tab.terminalBackend,
        },
      };
})();
});
const activeIndex = openTabState.tabs.findIndex((tab) => tab.sessionId === openTabState.activeSessionId);
const storage = getBrowserStorage();
return (!storage) ? (() => { throw new Error('本地存储不可用，无法保存工作台。'); })() : (() => {
saveWorkspaceProfile(storage as Storage, {
      kind: 'zterm.workspace-profile',
      schemaVersion: 2,
      activePaneId: paneId,
      layout: { type: 'pane', paneId },
      panes: [{ id: paneId, tabs, activeTabId: tabs[activeIndex].id }],
      gridLayout,
    });
})();
})();
};

  const restoreProfile = () => {
const storage = getBrowserStorage();
const profile = storage ? loadWorkspaceProfile(storage as Storage) : null;
return (!profile) ? (() => { throw new Error('请先保存工作台。'); })() : (profile.layout.type !== 'pane') ? (() => { throw new Error('当前 Android 终端支持恢复单窗工作台。'); })() : (() => {
const [pane] = profile.panes;
const resolved = pane.tabs.map(({ id, title, target }) => {
const host = target.type === 'remote-tui' ? resolveProfileHost(target.hostId) : undefined;
const restoreTabAdmission = LIVE_TUI_PROFILE_RESTORE_TAB_CHIPS.run(
        LIVE_TUI_PROFILE_RESTORE_TAB_TABLE,
        {
          targetType: target.type,
          hostFound: Boolean(host),
          targetBackend: target.type === 'remote-tui' ? target.backend : null,
          hostTerminalBackend: host?.terminalBackend,
        },
      );
return (restoreTabAdmission === 'reject-unsupported-target-type' || target.type !== 'remote-tui') ? (() => {
        throw new Error(`当前 Android 终端无法恢复「${title}」。`);
      })() : (restoreTabAdmission === 'reject-missing-host' || !host) ? (() => {
        throw new Error(`请先添加「${title}」使用的主机，再恢复工作台。`);
      })() : (restoreTabAdmission === 'reject-missing-rex-identity') ? (() => {
        throw new Error(`共享工作台缺少「${title}」的 Rex 稳定会话身份。`);
      })() : (() => {
return {
        id, title,
        host: {
          ...host,
          sessionName: target.sessionName,
          terminalBackend: target.backend ?? host.terminalBackend ?? 'tmux',
        },
      };
})();
});
const ctx = latestCtxRef.current;
const runtimeSessions = new Map(ctx.state.sessions.map((session) => [session.id, session]));
const unmatched = new Set(openTabState.tabs
      .map((tab) => runtimeSessions.get(tab.sessionId))
      .filter((session): session is Session => session !== undefined));
const planned = resolved.map(({ title, host }) => {
      const daemonHostId = host.daemonHostId || host.relayHostId;
      const reusable = [...unmatched].find((session) => session.sessionName === host.sessionName
        && (session.terminalBackend ?? 'tmux') === host.terminalBackend
        && ctx.isSessionTransportRouteCompatible(session.id, host));
      ((reusable) ? (() => { unmatched.delete(reusable); })() : undefined);
      const customName = title === host.sessionName ? undefined : title;
      const sessionId = reusable?.id ?? `session-${crypto.randomUUID()}`;
      const resolvedHost = { ...host, daemonHostId: daemonHostId || reusable?.daemonHostId };
      return {
        host: resolvedHost, reusable, customName,
        tab: buildPersistedOpenTabFromHostSession({
          host: resolvedHost, sessionId, customName, createdAt: reusable?.createdAt ?? Date.now(),
        }),
      };
    });
const restoredTabs = planned.map(({ tab }) => tab);
const activeIndex = resolved.findIndex((tab) => tab.id === pane.activeTabId);
const activeSessionId = restoredTabs[activeIndex].sessionId;
const reservedSessionIds = new Set(restoredTabs.map((tab) => tab.sessionId));
applyOpenTabState({ tabs: restoredTabs, activeSessionId }, { requirePersistence: true });
for (const { host } of planned) ctx.prepareSessionTransportRoute(host);
for (const session of ctx.state.sessions) {
      ((!reservedSessionIds.has(session.id)) ? (() => { ctx.closeSession(session.id); })() : undefined);
    }
for (const { host, tab, reusable, customName } of planned) {
      ctx.createSession(host, { sessionId: tab.sessionId, customName, createdAt: tab.createdAt, connect: false });
      ((reusable && customName !== reusable.customName) ? (() => { ctx.renameSession(reusable.id, customName ?? ''); })() : undefined);
    }
ctx.setLiveSessionIds([activeSessionId]);
ctx.switchSession(activeSessionId, { refreshSource: 'explicit-resume' });
return profile.gridLayout;
})();
};

  const renderAccessoryOverlays = useCallback(
    () => (
      <>
        <input
          ref={imageInputRef}
          type="file"
          accept="image/*"
          style={{ display: 'none' }}
          onChange={(event) => {
const file = event.target.files?.[0];
event.target.value = '';
const targetSessionId =
              pendingImageSessionIdRef.current || terminalActiveSession?.id || null;
pendingImageSessionIdRef.current = null;
return (!file || !targetSessionId) ? (() => { return; })() : (() => {
void sessionCtx.sendImagePaste(targetSessionId, file).catch((error: unknown) => {
              setToolError(error instanceof Error ? error.message : String(error));
            });
})();
}}
        />

        <TmuxSessionPickerSheet
          mode={
            pickerMode === 'quick-tab'
              ? 'quick-tab'
              : pickerMode === 'edit-group'
                ? 'edit-group'
                : 'new-connection'
          }
          open={pickerMode !== null}
          servers={bridgeSettings.servers}
          bridgeSettings={bridgeSettings}
          openTabs={openTabState.tabs.map((tab) => ({
            id: tab.sessionId,
            sessionName: tab.sessionName,
            customName: tab.customName,
            bridgeHost: tab.bridgeHost,
            bridgePort: tab.bridgePort,
            daemonHostId: tab.daemonHostId,
          }))}
          activeTabId={openTabState.activeSessionId}
          initialTarget={pickerTarget}
          initialSelectedSessions={pickerInitialSessions}
          onClose={closePicker}
          onSwitchOpenTab={handleSwitchSessionWithHistory}
          onRenameOpenTab={handleRenameSession}
          onCloseOpenTab={handleCloseSession}
          onOpenTmuxSession={handleOpenSingleTmuxSession}
          onOpenMultipleTmuxSessions={handleOpenMultipleTmuxSessions}
          onSelectCleanSession={handleSelectCleanSession}
          onKillTmuxSession={(target, sessionName) => handleCloseGroupSession(target, sessionName)}
          onImportConnectionLink={handleImportConnectionShareLink}
          shareableHosts={projectedHosts}
          quickActions={quickActions}
          shortcutActions={shortcutActions}
          onSaveGroupSelection={(target, sessionNames) => {
            handleSaveServerGroupSelection(target, sessionNames);
            closePicker();
          }}
          onRemoteSessionsRefreshed={(target, sessionNames) => {
            handleRemoteSessionsRefreshed(target, sessionNames);
          }}
        />

        {fileTransferSession && fileBrowserPort ? (
          <FileTransferSheet
            open={true}
            remoteCwd=""
            onClose={() => setFileTransferSessionId(null)}
            sendJson={fileBrowserPort.sendJson}
            onFileTransferMessage={fileBrowserPort.onFileTransferMessage}
            fileTransferRuntime={fileBrowserPort.fileTransferRuntime}
            onFileTransferStateChange={fileBrowserPort.onFileTransferStateChange}
            daemonFileScopeId={fileBrowserPort.daemonFileScopeId}
          />
        ) : null}

        {scheduleSession && scheduleSessionId ? (
          <SessionScheduleSheet
            open={true}
            sessionName={scheduleSession.customName || scheduleSession.sessionName || scheduleSession.title}
            scheduleState={
              scheduleState || {
                sessionName: scheduleSession.sessionName,
                jobs: [],
                loading: false,
              }
            }
            onClose={() => setScheduleSessionId(null)}
            onRefresh={() => sessionCtx.requestScheduleList(scheduleSessionId)}
            onSave={(job) => sessionCtx.upsertScheduleJob(scheduleSessionId, job)}
            onDelete={(jobId) => sessionCtx.deleteScheduleJob(scheduleSessionId, jobId)}
            onToggle={(jobId, enabled) =>
              sessionCtx.toggleScheduleJob(scheduleSessionId, jobId, enabled)
            }
            onRunNow={(jobId) => sessionCtx.runScheduleJobNow(scheduleSessionId, jobId)}
          />
        ) : null}

        {screenshotPreview ? (
          <div
            data-testid="live-tui-screenshot-modal"
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 600,
              background: 'rgba(6, 9, 14, 0.78)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '20px',
              gap: '12px',
            }}
            onClick={() => setScreenshotPreview(null)}
          >
            <img
              src={screenshotPreview.dataUrl}
              alt="Remote screenshot"
              style={{
                maxWidth: '92vw',
                maxHeight: '78vh',
                borderRadius: '12px',
                border: '1px solid var(--zshell-border)',
              }}
              onClick={(e) => e.stopPropagation()}
            />
            <button
              type="button"
              className="zshell-btn"
              onClick={() => setScreenshotPreview(null)}
            >
              关闭截图预览
            </button>
          </div>
        ) : null}

        <TerminalShortcutEditorOverlay
          open={shortcutEditorOpen}
          shortcutActions={shortcutActions}
          overlayBottomInsetStyle="0px"
          overlaySheetHeightStyle="78vh"
          onShortcutActionsChange={setShortcutActions}
          onClose={() => setShortcutEditorOpen(false)}
        />

        <QuickActionEditorOverlay
          open={quickActionEditorOpen}
          quickActions={quickActions}
          initialRequest={null}
          overlayBottomInsetStyle="0px"
          overlaySheetHeightStyle="78vh"
          onQuickActionsChange={setQuickActions}
          onClose={() => setQuickActionEditorOpen(false)}
        />

        {appDialog ? (
          <div
            data-testid="live-app-dialog"
            style={{
              position: 'fixed',
              top: '84px',
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 650,
              maxWidth: '320px',
              padding: '10px 12px',
              borderRadius: '14px',
              background: 'var(--zshell-panel, rgba(24, 28, 36, 0.96))',
              color: 'var(--zshell-text, #f5f7fb)',
              border: '1px solid var(--zshell-border, rgba(255,255,255,0.16))',
              display: 'flex',
              gap: '8px',
              alignItems: 'center',
              fontSize: '12px',
            }}
          >
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 700 }}>{appDialog.title}</div>
              <div>{appDialog.message}</div>
            </div>
            <button type="button" className="zshell-btn" onClick={() => setAppDialog(null)}>
              关闭
            </button>
          </div>
        ) : null}

        {toolError ? (
          <div
            data-testid="live-tui-tool-error"
            style={{
              position: 'fixed',
              bottom: '76px',
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 610,
              padding: '8px 14px',
              borderRadius: '12px',
              background: 'rgba(180, 35, 24, 0.92)',
              color: '#ffffff',
              fontSize: '12.5px',
              display: 'flex',
              alignItems: 'center',
              gap: '10px',
              boxShadow: '0 8px 24px rgba(0,0,0,0.35)',
            }}
          >
            <span>{toolError}</span>
            <button
              type="button"
              className="zshell-btn"
              style={{ minHeight: '24px', padding: '1px 8px', fontSize: '11px' }}
              onClick={() => setToolError(null)}
            >
              关闭
            </button>
          </div>
        ) : null}
      </>
    ),
    [
      bridgeSettings,
      closePicker,
      fileBrowserPort,
      fileTransferSession,
      handleCloseGroupSession,
      handleCloseSession,
      handleOpenMultipleTmuxSessions,
      handleOpenSingleTmuxSession,
      handleRemoteSessionsRefreshed,
      handleRenameSession,
      handleSaveServerGroupSelection,
      handleSelectCleanSession,
      handleSwitchSessionWithHistory,
      openTabState.activeSessionId,
      openTabState.tabs,
      pickerInitialSessions,
      pickerMode,
      pickerTarget,
      projectedHosts,
      quickActions,
      scheduleSession,
      scheduleSessionId,
      scheduleState,
      screenshotPreview,
      sessionCtx,
      shortcutActions,
      shortcutEditorOpen,
      terminalActiveSession?.id,
      toolError,
    ],
  );

  return {
    tuiRuntimePort,
    relayDevices,
    refreshControlDirectory,
    renderAccessoryOverlays,
    workspaceProfile: { save: saveProfile, restore: restoreProfile },
    hosts: projectedHosts,
    prepareHostSession: handlePrepareStreamHost,
    newTerminalTab: {
      hosts: newTabHosts,
      openHost: (hostId) => {
const host = newTabHosts.find((candidate) => candidate.id === hostId);
return (!host) ? (() => { return false; })() : (() => {
return handleOpenSavedConnection(host) === true;
})();
},
    },
  };
}
