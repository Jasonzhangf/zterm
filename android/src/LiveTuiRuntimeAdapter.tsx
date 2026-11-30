import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactElement } from 'react';
import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { TerminalView } from './components/TerminalView';
import { FileTransferSheet } from './components/terminal/FileTransferSheet';
import { RemoteScreenshotSheet } from './components/terminal/RemoteScreenshotSheet';
import { SessionScheduleSheet } from './components/terminal/SessionScheduleSheet';
import { TabManagerSheet } from './components/terminal/TabManagerSheet';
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
import { useShortcutFrequencyStorage } from './hooks/useShortcutFrequencyStorage';
import { useTerminalShellActions } from './hooks/useTerminalShellActions';
import {
  TERMINAL_FONT_SIZE_OPTIONS,
  type BridgeSettings,
} from './lib/bridge-settings';
import { projectHomeSavedConnections } from './lib/home-connection-projection';
import {
  readPersistedActiveSessionId,
  readPersistedOpenTabs,
  resolveHostForPersistedOpenTab,
} from './lib/open-tab-persistence';
import { openTerminalPage, type AppPageState } from './lib/page-state';
import {
  createRemoteScreenshotPreviewRuntime,
  persistRemoteScreenshotCaptureRuntime,
  type RemoteScreenshotPreviewState,
} from './lib/remote-screenshot-preview-runtime';
import { useFileBrowserSessionPortOwner } from './lib/plugin-file-browser/file-browser-session-port';
import type { useBridgeSettingsStorage } from './hooks/useBridgeSettingsStorage';
import type { Host, TraversalRelayDeviceSnapshot } from './lib/types';
import { ImeAnchor } from './plugins/ImeAnchorPlugin';
import type {
  TuiLiveHostItem,
  TuiRuntimePort,
  TuiRuntimeSnapshot,
  TuiToolActionId,
} from './modules/tui';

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
  const { quickActions } = useQuickActionStorage();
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
  const [tabManagerOpen, setTabManagerOpen] = useState(false);
  const [shortcutEditorOpen, setShortcutEditorOpen] = useState(false);
  const [newShortcutLabel, setNewShortcutLabel] = useState('');
  const [newShortcutText, setNewShortcutText] = useState('');
  const remoteScreenshotPreviewRuntimeRef = useRef(createRemoteScreenshotPreviewRuntime());
  const [remoteScreenshotPreview, setRemoteScreenshotPreview] =
    useState<RemoteScreenshotPreviewState | null>(null);
  const [toolError, setToolError] = useState<string | null>(null);

  useEffect(() => {
    const runtime = remoteScreenshotPreviewRuntimeRef.current;
    return () => {
      runtime.dispose();
    };
  }, []);

  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const pendingImageSessionIdRef = useRef<string | null>(null);
  const restoredOnceRef = useRef(false);
  const initialPersistedRestoreRef = useRef<{
    tabs: ReturnType<typeof readPersistedOpenTabs>;
    activeSessionId: string | null;
  } | null>(null);
  if (initialPersistedRestoreRef.current === null) {
    initialPersistedRestoreRef.current = {
      tabs: readPersistedOpenTabs().filter((tab) => Boolean(tab.sessionName?.trim())),
      activeSessionId: readPersistedActiveSessionId(),
    };
  }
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

  if (latestSessionHostsRef) {
    latestSessionHostsRef.current = projectedHosts;
  }

  const hostMap = useMemo(() => {
    const map = new Map<string, Host>();
    for (const host of projectedHosts) {
      map.set(host.id, host);
    }
    return map;
  }, [projectedHosts]);

  const hostMapRef = useRef(hostMap);
  hostMapRef.current = hostMap;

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
    recordBackgroundEnteredAt: sessionCtx.recordBackgroundEnteredAt,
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
      if (!session || session.state === 'closed' || !session.sessionName.trim()) {
        return;
      }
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
    if (!hostsLoaded || restoredOnceRef.current) return;
    if (sessionCtx.state.sessions.length > 0) {
      restoredOnceRef.current = true;
      return;
    }
    restoredOnceRef.current = true;

    const persistedTabs = initialPersistedRestoreRef.current?.tabs ?? [];
    if (persistedTabs.length === 0) return;

    const persistedActiveId = initialPersistedRestoreRef.current?.activeSessionId ?? null;
    const restoredTabs: typeof persistedTabs = [];
    let targetActiveSessionId: string | null = null;

    for (const tab of persistedTabs) {
      const resolvedHost = resolveHostForPersistedOpenTab({
        tab,
        hosts: projectedHosts,
      });
      if (!resolvedHost) continue;
      const createdId = latestCtxRef.current.createSession(
        {
          ...resolvedHost,
          sessionName: tab.sessionName.trim(),
        },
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
      if (tab.sessionId === persistedActiveId || targetActiveSessionId === null) {
        targetActiveSessionId = createdId;
      }
    }

    if (restoredTabs.length > 0 && targetActiveSessionId) {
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
      void auditOpenTabsAgainstRemoteSessions('resume').catch(() => {});
    }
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
    if (filtered.length > 0) {
      sessionCtx.setLiveSessionIds(filtered);
      return;
    }
    const activeId = terminalActiveSession?.id ?? sessionCtx.state.activeSessionId;
    sessionCtx.setLiveSessionIds(activeId ? [activeId] : []);
  }, [
    visibleLiveIds,
    terminalActiveSession?.id,
    sessionCtx.state.activeSessionId,
    sessionCtx.state.sessions,
    sessionCtx.setLiveSessionIds,
  ]);

  const actionsRef = useRef({
    handleOpenSavedConnection,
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
        const isRelay = Boolean(host.relayHostId || host.relayDeviceId);
        const isBridge = (host.tags || []).includes('bridge-server');
        const endpoint = `${host.bridgeHost || host.daemonHostId || host.relayHostId || 'server'}:${host.bridgePort}`;
        return Object.freeze({
          hostId: host.id,
          name: host.name || host.bridgeHost || host.id,
          address: endpoint,
          source: isRelay ? ('relay' as const) : isBridge ? ('bridge' as const) : ('saved' as const),
        });
      }),
    );
  }, [projectedHosts]);

  const snapshot = useMemo<TuiRuntimeSnapshot>(() => {
    const sessionItems = sessionCtx.state.sessions.map((s) => ({
      sessionId: s.id,
      hostId: s.hostId,
      hostName: s.connectionName || s.bridgeHost || s.hostId,
      title: s.customName || s.sessionName || s.title || s.id,
      status:
        s.state === 'connected'
          ? ('connected' as const)
          : s.state === 'connecting'
            ? ('connecting' as const)
            : s.state === 'error'
              ? ('error' as const)
              : ('disconnected' as const),
    }));

    const activeSession =
      sessionCtx.state.sessions.find((s) => s.id === sessionCtx.state.activeSessionId) ??
      terminalActiveSession;

    const connectionState: TuiRuntimeSnapshot['connectionState'] = activeSession
      ? activeSession.state === 'connected'
        ? 'connected'
        : activeSession.state === 'connecting'
          ? 'connecting'
          : 'disconnected'
      : 'disconnected';

    return Object.freeze({
      mode: 'live' as const,
      hosts: mergedHostItems,
      sessions: Object.freeze(sessionItems),
      activeSessionId: activeSession?.id ?? null,
      activeHostName: activeSession?.connectionName || activeSession?.bridgeHost || null,
      connectionState,
    });
  }, [
    mergedHostItems,
    sessionCtx.state.sessions,
    sessionCtx.state.activeSessionId,
    terminalActiveSession,
  ]);

  const snapshotRef = useRef<TuiRuntimeSnapshot>(snapshot);
  snapshotRef.current = snapshot;

  useEffect(() => {
    for (const listener of Array.from(listenersRef.current)) {
      listener();
    }
  }, [snapshot]);

  const executeTool = useCallback((sessionId: string, toolId: TuiToolActionId) => {
    const ctx = latestCtxRef.current;
    switch (toolId) {
      case 'file-transfer':
        setFileTransferSessionId(sessionId);
        break;
      case 'image-paste':
        pendingImageSessionIdRef.current = sessionId;
        imageInputRef.current?.click();
        break;
      case 'buffer-sync':
        ctx.resumeActiveSessionTransport(sessionId);
        break;
      case 'remote-screenshot': {
        const started = remoteScreenshotPreviewRuntimeRef.current.beginRequest();
        const requestEpoch = started.requestEpoch;
        setRemoteScreenshotPreview(started.state);
        void ctx
          .requestRemoteScreenshot(sessionId, (progress) => {
            setRemoteScreenshotPreview((current) =>
              remoteScreenshotPreviewRuntimeRef.current.applyProgress(current, requestEpoch, progress),
            );
          })
          .then((capture) => {
            if (!remoteScreenshotPreviewRuntimeRef.current.isRequestCurrent(requestEpoch)) return;
            setRemoteScreenshotPreview((current) =>
              remoteScreenshotPreviewRuntimeRef.current.markTransferComplete(current, requestEpoch, capture),
            );
            setRemoteScreenshotPreview((current) =>
              remoteScreenshotPreviewRuntimeRef.current.completeCapture(current, requestEpoch, capture),
            );
          })
          .catch((error: unknown) => {
            if (!remoteScreenshotPreviewRuntimeRef.current.isRequestCurrent(requestEpoch)) return;
            setRemoteScreenshotPreview((current) =>
              remoteScreenshotPreviewRuntimeRef.current.failCapture(current, requestEpoch, error),
            );
          });
        break;
      }
      case 'schedule':
        ctx.requestScheduleList(sessionId);
        setScheduleSessionId(sessionId);
        break;
      case 'tab-manager':
        setTabManagerOpen(true);
        break;
      case 'scroll-up':
        ctx.sendInput(sessionId, '\x1b[5~');
        break;
      case 'scroll-down':
        ctx.sendInput(sessionId, '\x1b[6~');
        break;
      case 'shortcut-editor':
        setShortcutEditorOpen(true);
        break;
    }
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
        if (!host) return;
        actionsRef.current.handleOpenSavedConnection(host);
      },
      openSessionPicker: (hostId) => {
        actionsRef.current.handleOpenQuickTabPicker(undefined, hostId);
      },
      quickConnect: (input) => {
        const cleanHost = input.host.trim();
        if (!cleanHost) return;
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
        if (Capacitor.isNativePlatform()) {
          void ImeAnchor.setEditorActive({ active: visible })
            .then(async () => {
              if (visible) {
                await ImeAnchor.show();
              } else {
                await ImeAnchor.hide();
              }
            })
            .catch(() => {});
        }
      },
      setVisibleLiveSessionIds: (ids) => {
        setVisibleLiveIds((prev) => {
          if (prev.length === ids.length && prev.every((v, idx) => v === ids[idx])) {
            return prev;
          }
          return [...ids];
        });
      },
      renderStage: ({ sessionId, focused, showLineNumbers, copyMode, showDebugStatus }) => {
        const ctx = latestCtxRef.current;
        const settings = latestBridgeSettingsRef.current;
        const activeSession = ctx.state.sessions.find((s) => s.id === sessionId);
        const isConnected = activeSession?.state === 'connected';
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
                onWidthModeChange={(_sid, nextMode) => {
                  setBridgeSettings((current) => ({
                    ...current,
                    terminalWidthMode: nextMode,
                  }));
                }}
                showAbsoluteLineNumbers={showLineNumbers}
                copyModeActive={copyMode}
                onInput={(sid, data) => {
                  if (isConnected) {
                    actionsRef.current.handleTerminalInput(sid, data);
                  }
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
            if (!file || !targetSessionId) return;
            void sessionCtx.sendImagePaste(targetSessionId, file).catch((error: unknown) => {
              setToolError(error instanceof Error ? error.message : String(error));
            });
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

        <RemoteScreenshotSheet
          state={remoteScreenshotPreview}
          onSave={() => {
            if (
              !remoteScreenshotPreview?.previewDataUrl ||
              !remoteScreenshotPreview.rawDataBase64 ||
              remoteScreenshotPreview.phase !== 'preview-ready'
            ) {
              return;
            }
            setRemoteScreenshotPreview((current) =>
              remoteScreenshotPreviewRuntimeRef.current.beginSave(current),
            );
            void persistRemoteScreenshotCaptureRuntime({
              fileName: remoteScreenshotPreview.fileName,
              dataBase64: remoteScreenshotPreview.rawDataBase64,
              directory: Directory.ExternalStorage,
              mkdir: Filesystem.mkdir,
              writeFile: Filesystem.writeFile,
            })
              .then(() => {
                setRemoteScreenshotPreview(
                  remoteScreenshotPreviewRuntimeRef.current.closePreview(),
                );
              })
              .catch((error: unknown) => {
                setRemoteScreenshotPreview((current) =>
                  remoteScreenshotPreviewRuntimeRef.current.restorePreviewReady(current),
                );
                setToolError(error instanceof Error ? error.message : '保存远程截图失败');
              });
          }}
          onDiscard={() => {
            setRemoteScreenshotPreview(remoteScreenshotPreviewRuntimeRef.current.closePreview());
          }}
        />

        <TabManagerSheet
          open={tabManagerOpen}
          sessions={terminalSessions.map((session) => ({
            id: session.id,
            bridgeHost: session.bridgeHost,
            bridgePort: session.bridgePort,
            sessionName: session.sessionName,
            customName: session.customName,
            resolvedPath: session.resolvedPath,
            resolvedRelayTransport: session.resolvedRelayTransport,
          }))}
          activeSessionId={terminalActiveSession?.id ?? null}
          onClose={() => setTabManagerOpen(false)}
          onSwitchSession={(id) => {
            handleSwitchSessionWithHistory(id);
            setTabManagerOpen(false);
          }}
          onRenameSession={handleRenameSession}
          onCloseSession={handleCloseSession}
          onMoveSession={sessionCtx.moveSession}
          onOpenQuickTabPicker={() => {
            setTabManagerOpen(false);
            handleOpenQuickTabPicker();
          }}
        />

        {shortcutEditorOpen ? (
          <div
            data-testid="live-tui-shortcut-editor-modal"
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 600,
              background: 'rgba(6, 9, 14, 0.72)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '20px',
            }}
            onClick={() => setShortcutEditorOpen(false)}
          >
            <div
              style={{
                width: 'min(420px, 92vw)',
                maxHeight: '80vh',
                overflowY: 'auto',
                borderRadius: '16px',
                border: '1px solid var(--zshell-border)',
                background: 'var(--zshell-surface)',
                color: 'var(--zshell-text)',
                padding: '16px',
                display: 'grid',
                gap: '12px',
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div style={{ fontWeight: 700, fontSize: '15px' }}>快捷指令编辑</div>
                <button
                  type="button"
                  className="zshell-btn"
                  onClick={() => setShortcutEditorOpen(false)}
                >
                  关闭
                </button>
              </div>
              <div style={{ display: 'grid', gap: '6px' }}>
                {shortcutActions.map((item) => (
                  <div
                    key={item.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '8px',
                      padding: '6px 10px',
                      borderRadius: '10px',
                      background: 'var(--zshell-field)',
                    }}
                  >
                    <span style={{ fontSize: '13px', fontWeight: 600 }}>{item.label}</span>
                    <button
                      type="button"
                      className="zshell-btn"
                      style={{ minHeight: '26px', padding: '2px 8px', fontSize: '11px' }}
                      onClick={() => {
                        setShortcutActions(
                          shortcutActions.filter((candidate) => candidate.id !== item.id),
                        );
                      }}
                    >
                      删除
                    </button>
                  </div>
                ))}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: '6px' }}>
                <input
                  type="text"
                  className="zshell-input"
                  placeholder="名称 (如 ls)"
                  value={newShortcutLabel}
                  onChange={(e) => setNewShortcutLabel(e.target.value)}
                />
                <input
                  type="text"
                  className="zshell-input"
                  placeholder="发送序列"
                  value={newShortcutText}
                  onChange={(e) => setNewShortcutText(e.target.value)}
                />
                <button
                  type="button"
                  className="zshell-btn"
                  data-active="true"
                  onClick={() => {
                    const label = newShortcutLabel.trim();
                    const sequence = newShortcutText;
                    if (!label || !sequence) return;
                    const maxOrder = shortcutActions.reduce(
                      (max, candidate) => Math.max(max, candidate.order),
                      0,
                    );
                    setShortcutActions([
                      ...shortcutActions,
                      {
                        id: `custom-${Date.now()}`,
                        label,
                        sequence: `${sequence}\r`,
                        order: maxOrder + 1,
                        row: 'top-scroll',
                      },
                    ]);
                    setNewShortcutLabel('');
                    setNewShortcutText('');
                  }}
                >
                  添加
                </button>
              </div>
            </div>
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
      newShortcutLabel,
      newShortcutText,
      openTabState.activeSessionId,
      openTabState.tabs,
      pickerInitialSessions,
      pickerMode,
      pickerTarget,
      projectedHosts,
      quickActions,
      remoteScreenshotPreview,
      scheduleSession,
      scheduleSessionId,
      scheduleState,
      sessionCtx,
      setShortcutActions,
      shortcutActions,
      shortcutEditorOpen,
      tabManagerOpen,
      terminalActiveSession?.id,
      terminalSessions,
      toolError,
    ],
  );

  return {
    tuiRuntimePort,
    relayDevices,
    refreshControlDirectory,
    renderAccessoryOverlays,
  };
}
