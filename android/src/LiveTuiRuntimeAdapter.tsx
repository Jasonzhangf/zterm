import { useEffect, useMemo, useRef } from 'react';
import { TerminalView } from './components/TerminalView';
import { useSession } from './contexts/SessionContext';
import { useHostStorage } from './hooks/useHostStorage';
import { useRelayDeviceStream } from './hooks/useRelayDeviceStream';
import type { BridgeSettings } from './lib/bridge-settings';
import { projectHomeSavedConnections } from './lib/home-connection-projection';
import {
  readPersistedActiveSessionId,
  readPersistedOpenTabs,
  resolveHostForPersistedOpenTab,
} from './lib/open-tab-persistence';
import type { useBridgeSettingsStorage } from './hooks/useBridgeSettingsStorage';
import type { Host, TraversalRelayDeviceSnapshot } from './lib/types';
import type { TuiLiveHostItem, TuiRuntimePort, TuiRuntimeSnapshot } from './modules/tui';

export interface LiveTuiRuntimeAdapterOptions {
  readonly bridgeSettings: BridgeSettings;
  readonly setBridgeSettings: ReturnType<typeof useBridgeSettingsStorage>['setSettings'];
}

export interface LiveTuiRuntimeAdapterResult {
  readonly tuiRuntimePort: TuiRuntimePort;
  readonly relayDevices: TraversalRelayDeviceSnapshot[];
  readonly refreshControlDirectory: () => Promise<void>;
}

export function useLiveTuiRuntimePort({
  bridgeSettings,
  setBridgeSettings,
}: LiveTuiRuntimeAdapterOptions): LiveTuiRuntimeAdapterResult {
  const sessionCtx = useSession();
  const { hosts, isLoaded: hostsLoaded, upsertHost } = useHostStorage();
  const { relayDevices, refreshControlDirectory } = useRelayDeviceStream({
    bridgeSettings,
    setBridgeSettings,
  });

  const listenersRef = useRef(new Set<() => void>());
  const latestCtxRef = useRef(sessionCtx);
  latestCtxRef.current = sessionCtx;
  const latestUpsertHostRef = useRef(upsertHost);
  latestUpsertHostRef.current = upsertHost;
  const latestBridgeSettingsRef = useRef(bridgeSettings);
  latestBridgeSettingsRef.current = bridgeSettings;
  const restoredOnceRef = useRef(false);

  // Use the exact canonical v1 home connection projection (saved hosts + bridge presets + online Relay daemons)
  const projectedHosts = useMemo(
    () => projectHomeSavedConnections(hosts, bridgeSettings, relayDevices),
    [hosts, bridgeSettings, relayDevices],
  );

  const hostMap = useMemo(() => {
    const map = new Map<string, Host>();
    for (const host of projectedHosts) {
      map.set(host.id, host);
    }
    return map;
  }, [projectedHosts]);

  const hostMapRef = useRef(hostMap);
  hostMapRef.current = hostMap;

  // Auto-restore persisted open tabs once hosts are loaded (matching v1 startup behavior)
  useEffect(() => {
    if (!hostsLoaded || restoredOnceRef.current) return;
    if (sessionCtx.state.sessions.length > 0) {
      restoredOnceRef.current = true;
      return;
    }
    restoredOnceRef.current = true;

    const persistedTabs = readPersistedOpenTabs();
    if (persistedTabs.length === 0) return;

    const persistedActiveId = readPersistedActiveSessionId();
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
          sessionName: tab.sessionName || resolvedHost.sessionName,
        },
        {
          customName: tab.customName,
        },
      );
      if (tab.sessionId === persistedActiveId || targetActiveSessionId === null) {
        targetActiveSessionId = createdId;
      }
    }

    if (targetActiveSessionId) {
      latestCtxRef.current.switchSession(targetActiveSessionId);
    }
  }, [hostsLoaded, projectedHosts, bridgeSettings, relayDevices, sessionCtx.state.sessions.length]);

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

    const activeSession = sessionCtx.state.sessions.find(
      (s) => s.id === sessionCtx.state.activeSessionId,
    );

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
  }, [mergedHostItems, sessionCtx.state.sessions, sessionCtx.state.activeSessionId]);

  const snapshotRef = useRef<TuiRuntimeSnapshot>(snapshot);
  snapshotRef.current = snapshot;

  useEffect(() => {
    for (const listener of Array.from(listenersRef.current)) {
      listener();
    }
  }, [snapshot]);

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
        const createdId = latestCtxRef.current.createSession(host);
        latestCtxRef.current.switchSession(createdId);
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
        const createdId = latestCtxRef.current.createSession(hostObj);
        latestCtxRef.current.switchSession(createdId);
      },
      selectSession: (sessionId) => {
        latestCtxRef.current.switchSession(sessionId, { refreshSource: 'explicit-resume' });
      },
      closeSession: (sessionId) => {
        latestCtxRef.current.closeSession(sessionId);
      },
      reconnectSession: (sessionId) => {
        latestCtxRef.current.reconnectSession(sessionId);
      },
      sendInput: (sessionId, sequence) => {
        latestCtxRef.current.sendInput(sessionId, sequence);
      },
      renderStage: ({ sessionId, focused, showLineNumbers, copyMode }) => {
        const ctx = latestCtxRef.current;
        const settings = latestBridgeSettingsRef.current;
        return (
          <div
            data-testid="live-tui-terminal-stage"
            style={{ width: '100%', height: '100%', position: 'relative' }}
          >
            <TerminalView
              sessionId={sessionId}
              sessionBufferStore={ctx.getSessionRenderBufferStore()}
              active={focused}
              live={true}
              themeId={settings.terminalThemeId}
              widthMode={settings.terminalWidthMode}
              showAbsoluteLineNumbers={showLineNumbers}
              copyModeActive={copyMode}
              onInput={(sid, data) => ctx.sendInput(sid, data)}
              onResize={(sid, cols, rows) => {
                ctx.sendTerminalResize(sid, cols, rows);
              }}
              onViewportChange={(sid, range) => ctx.updateSessionViewport(sid, range)}
            />
          </div>
        );
      },
    }),
    [],
  );

  return {
    tuiRuntimePort,
    relayDevices,
    refreshControlDirectory: async () => {
      await refreshControlDirectory('manual');
    },
  };
}
