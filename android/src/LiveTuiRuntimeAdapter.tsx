import { useEffect, useMemo, useRef } from 'react';
import { TerminalView } from './components/TerminalView';
import { useSession } from './contexts/SessionContext';
import type { BridgeSettings } from './lib/bridge-settings';
import type { useBridgeSettingsStorage } from './hooks/useBridgeSettingsStorage';
import { useHostStorage } from './hooks/useHostStorage';
import { useRelayDeviceStream } from './hooks/useRelayDeviceStream';
import type { Host } from './lib/types';
import type { TuiLiveHostItem, TuiRuntimePort, TuiRuntimeSnapshot } from './modules/tui';

export interface LiveTuiRuntimeAdapterOptions {
  readonly bridgeSettings: BridgeSettings;
  readonly setBridgeSettings: ReturnType<typeof useBridgeSettingsStorage>['setSettings'];
}

export function useLiveTuiRuntimePort({
  bridgeSettings,
  setBridgeSettings,
}: LiveTuiRuntimeAdapterOptions): TuiRuntimePort {
  const sessionCtx = useSession();
  const { hosts, upsertHost } = useHostStorage();
  const { relayDevices } = useRelayDeviceStream({
    bridgeSettings,
    setBridgeSettings,
  });

  const listenersRef = useRef(new Set<() => void>());
  const latestCtxRef = useRef(sessionCtx);
  latestCtxRef.current = sessionCtx;
  const latestUpsertHostRef = useRef(upsertHost);
  latestUpsertHostRef.current = upsertHost;

  const { mergedHostObjects, mergedHostItems } = useMemo(() => {
    const hostMap = new Map<string, Host>();
    const items: TuiLiveHostItem[] = [];
    const seenEndpoint = new Set<string>();

    // 1. Saved Host entries (useHostStorage)
    for (const host of hosts) {
      hostMap.set(host.id, host);
      const address = `${host.bridgeHost}:${host.bridgePort}`;
      seenEndpoint.add(address);
      items.push({
        hostId: host.id,
        name: host.name || host.bridgeHost,
        address,
        source: 'saved',
      });
    }

    // 2. Saved Bridge Server presets (bridgeSettings.servers)
    for (const server of bridgeSettings.servers ?? []) {
      const address = `${server.targetHost}:${server.targetPort}`;
      if (hostMap.has(server.id) || seenEndpoint.has(address)) continue;
      seenEndpoint.add(address);
      const synthesized: Host = {
        id: server.id,
        createdAt: Date.now(),
        name: server.name || server.targetHost,
        bridgeHost: server.targetHost,
        bridgePort: server.targetPort,
        daemonHostId: server.relayHostId,
        sessionName: 'main',
        authToken: server.authToken,
        relayHostId: server.relayHostId,
        relayDeviceId: server.relayDeviceId,
        authType: 'password',
        tags: [],
        pinned: false,
      };
      hostMap.set(synthesized.id, synthesized);
      items.push({
        hostId: synthesized.id,
        name: synthesized.name,
        address,
        source: 'bridge',
      });
    }

    // 3. Online Relay account directory daemons (useRelayDeviceStream)
    for (const device of relayDevices) {
      if (!device.daemon?.connected || !device.daemon.hostId) continue;
      const relayId = `relay:${device.daemon.hostId}`;
      if (hostMap.has(relayId)) continue;
      const primaryEp = device.daemon.endpoints?.[0];
      const bridgeHost = primaryEp?.host || device.daemon.hostId;
      const bridgePort = primaryEp?.port || bridgeSettings.targetPort || 3001;
      const firstSession = device.daemon.sessions?.[0]?.name || 'main';
      const synthesized: Host = {
        id: relayId,
        createdAt: Date.now(),
        name: device.deviceName || device.daemon.hostId,
        bridgeHost,
        bridgePort,
        daemonHostId: device.daemon.hostId,
        sessionName: firstSession,
        relayHostId: device.daemon.hostId,
        relayDeviceId: device.deviceId,
        relayEndpointCandidates: device.daemon.endpoints,
        authType: 'password',
        tags: [],
        pinned: false,
      };
      hostMap.set(relayId, synthesized);
      items.push({
        hostId: relayId,
        name: synthesized.name,
        address: `Relay · ${device.daemon.hostId}`,
        source: 'relay',
      });
    }

    return {
      mergedHostObjects: hostMap,
      mergedHostItems: Object.freeze(items),
    };
  }, [hosts, bridgeSettings.servers, bridgeSettings.targetPort, relayDevices]);

  const hostMapRef = useRef(mergedHostObjects);
  hostMapRef.current = mergedHostObjects;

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

  return useMemo<TuiRuntimePort>(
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
}
