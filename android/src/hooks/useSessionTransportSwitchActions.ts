// @policy-table
import { useCallback } from 'react';
import type { MutableRefObject } from 'react';
import type { BridgeSettings } from '../lib/bridge-settings';
import { runtimeDebug } from '../lib/runtime-debug';
import type { Host, PersistedOpenTab, Session } from '../lib/types';
import type { SessionCloseOptions } from '../contexts/session-context-core';

interface UseSessionTransportSwitchActionsParams {
  bridgeSettingsRef: MutableRefObject<BridgeSettings>;
  openTabStateRef: MutableRefObject<{ tabs: PersistedOpenTab[] }>;
  sessionsRef: MutableRefObject<Session[]>;
  closeSession: (sessionId: string, options?: SessionCloseOptions) => void;
  createSession: (
    host: Host,
    options?: {
      activate?: boolean;
      connect?: boolean;
      customName?: string;
      createdAt?: number;
      sessionId?: string;
    },
  ) => string;
  switchSession: (sessionId: string) => void;
  ensureTerminalPageVisible: () => void;
  onError?: (message: string) => void;
}

function buildTransportSwitchHost(
  tab: PersistedOpenTab,
  transportMode: 'webrtc' | 'auto' | 'websocket',
  fallbackIdPrefix: string,
  relayHostId: string,
): Host {
  return {
    id: tab.hostId || `${fallbackIdPrefix}:${tab.bridgeHost}:${tab.bridgePort}:${tab.sessionName}`,
    createdAt: tab.createdAt || Date.now(),
    name: tab.connectionName || tab.sessionName,
    bridgeHost: tab.bridgeHost,
    bridgePort: tab.bridgePort,
    daemonHostId: relayHostId || undefined,
    relayHostId: relayHostId || undefined,
    sessionName: tab.sessionName,
    terminalBackend: tab.terminalBackend,
    expectedSessionIdentity: tab.expectedSessionIdentity,
    authToken: tab.authToken,
    autoCommand: tab.autoCommand,
    transportMode,
    authType: 'password',
    tags: [],
    pinned: false,
    lastConnected: Date.now(),
  };
}

export function useSessionTransportSwitchActions(
  params: UseSessionTransportSwitchActionsParams,
) {
  const {
    bridgeSettingsRef,
    openTabStateRef,
    sessionsRef,
    closeSession,
    createSession,
    switchSession,
    ensureTerminalPageVisible,
    onError,
  } = params;

  const resolveCanonicalRelayHostId = useCallback((tab: PersistedOpenTab) => {
    const currentBridgeSettings = bridgeSettingsRef.current;
    return (
      currentBridgeSettings.servers.find((server) => (
        server.id === currentBridgeSettings.defaultServerId
        && server.targetHost === tab.bridgeHost
        && server.targetPort === tab.bridgePort
        && server.relayHostId?.trim()
      ))?.relayHostId?.trim()
      || currentBridgeSettings.servers.find((server) => (
        server.targetHost === tab.bridgeHost
        && server.targetPort === tab.bridgePort
        && server.relayHostId?.trim()
        && server.relayDeviceId?.trim()
      ))?.relayHostId?.trim()
      || ''
    );
  }, [bridgeSettingsRef]);

  const resolveSwitchTarget = useCallback((sessionId: string): {
    tab: PersistedOpenTab;
    isOpenTab: boolean;
    liveSession: Session | null;
  } | null => {
const normalizedSessionId = sessionId.trim();
const tab = openTabStateRef.current.tabs.find((item) => item.sessionId === normalizedSessionId) || null;
const liveSession = sessionsRef.current.find((item) => item.id === normalizedSessionId) || null;
return (tab) ? (() => {
      return { tab, isOpenTab: true, liveSession };
    })() : (!liveSession) ? (() => {
      return null;
    })() : (() => {
const servers = bridgeSettingsRef.current.servers;
const matchedServer = servers.find((server) => (
      (liveSession.daemonHostId && server.relayHostId?.trim() === liveSession.daemonHostId.trim())
      || (liveSession.hostId && server.id === liveSession.hostId)
      || (liveSession.bridgeHost && server.targetHost === liveSession.bridgeHost)
    )) || null;
const bridgeHost = liveSession.bridgeHost?.trim() || matchedServer?.targetHost?.trim() || '';
const bridgePort = liveSession.bridgePort || matchedServer?.targetPort || 0;
const relayHostId = liveSession.daemonHostId?.trim() || matchedServer?.relayHostId?.trim() || '';
return (!bridgeHost && !relayHostId) ? (() => {
      return null;
    })() : (() => {
return {
      isOpenTab: false,
      liveSession,
      tab: {
        sessionId: normalizedSessionId,
        hostId: liveSession.hostId || matchedServer?.id || '',
        connectionName: liveSession.title || matchedServer?.name || liveSession.sessionName,
        customName: undefined,
        createdAt: liveSession.createdAt || Date.now(),
        bridgeHost,
        bridgePort,
        daemonHostId: relayHostId || undefined,
        sessionName: liveSession.sessionName,
        terminalBackend: liveSession.terminalBackend,
        expectedSessionIdentity: liveSession.expectedSessionIdentity,
        authToken: matchedServer?.authToken,
        autoCommand: undefined,
      },
    };
})();
})();
}, [bridgeSettingsRef, openTabStateRef, sessionsRef]);

  const reconnectOpenTabWithHost = useCallback((
    sessionId: string,
    host: Host,
    tab: PersistedOpenTab,
    isOpenTab: boolean,
    eventName: string,
    payload: Record<string, unknown>,
  ) => {
    runtimeDebug(eventName, payload);
    closeSession(sessionId);
    createSession(host, {
      sessionId,
      createdAt: tab.createdAt,
      customName: tab.customName,
      ...(isOpenTab ? {} : { activate: false }),
    });
    ((isOpenTab) ? (() => {
      switchSession(sessionId);
      ensureTerminalPageVisible();
    })() : undefined);
  }, [closeSession, createSession, ensureTerminalPageVisible, switchSession]);

  const handleForceRelaySession = useCallback((sessionId: string) => {
const normalizedSessionId = sessionId.trim();
const resolved = resolveSwitchTarget(normalizedSessionId);
const relayAccessToken = bridgeSettingsRef.current.traversalRelay?.accessToken?.trim();
return (!relayAccessToken) ? (() => {
      onError?.('请先在 Settings 登录 Relay 控制面。');
      return;
    })() : (!resolved) ? (() => {
      onError?.('当前 tab 缺少连接信息，无法强制 Relay。请从 Relay Daemon 设备重新打开。');
      return;
    })() : (() => {
const { tab, isOpenTab, liveSession } = resolved;
const relayHostId = resolveCanonicalRelayHostId(tab) || tab.daemonHostId?.trim() || liveSession?.daemonHostId?.trim() || '';
return (!relayHostId) ? (() => {
      onError?.('当前 tab 缺少 daemonHostId，无法强制 Relay。请从 Relay Daemon 设备重新打开。');
      return;
    })() : (() => {
const relayHost = buildTransportSwitchHost(tab, 'webrtc', 'force-relay', relayHostId);
reconnectOpenTabWithHost(normalizedSessionId, relayHost, tab, isOpenTab, 'app.session.force-relay', {
      sessionId: normalizedSessionId,
      relayHostId,
      sessionName: relayHost.sessionName,
      bridgeHost: relayHost.bridgeHost,
      bridgePort: relayHost.bridgePort,
    });
})();
})();
}, [
    bridgeSettingsRef,
    onError,
    reconnectOpenTabWithHost,
    resolveCanonicalRelayHostId,
    resolveSwitchTarget,
  ]);

  const handleUseAutoSession = useCallback((sessionId: string) => {
const normalizedSessionId = sessionId.trim();
const resolved = resolveSwitchTarget(normalizedSessionId);
return (!resolved) ? (() => {
      onError?.('当前 tab 缺少连接信息，无法切回 Auto。请从连接列表重新打开。');
      return;
    })() : (() => {
const { tab, isOpenTab, liveSession } = resolved;
const relayHostId = tab.daemonHostId?.trim() || liveSession?.daemonHostId?.trim() || '';
const autoHost = buildTransportSwitchHost(tab, 'auto', 'auto', relayHostId);
reconnectOpenTabWithHost(normalizedSessionId, autoHost, tab, isOpenTab, 'app.session.use-auto', {
      sessionId: normalizedSessionId,
      relayHostId: relayHostId || null,
      sessionName: autoHost.sessionName,
      bridgeHost: autoHost.bridgeHost,
      bridgePort: autoHost.bridgePort,
    });
})();
}, [onError, reconnectOpenTabWithHost, resolveSwitchTarget]);

  const handleUseWebSocketSession = useCallback((sessionId: string) => {
const normalizedSessionId = sessionId.trim();
const resolved = resolveSwitchTarget(normalizedSessionId);
return (!resolved) ? (() => {
      onError?.('当前 tab 缺少连接信息，无法切到直连。请从连接列表重新打开。');
      return;
    })() : (() => {
const { tab, isOpenTab, liveSession } = resolved;
const relayHostId = tab.daemonHostId?.trim() || liveSession?.daemonHostId?.trim() || '';
const directHost = buildTransportSwitchHost(tab, 'websocket', 'websocket', relayHostId);
reconnectOpenTabWithHost(normalizedSessionId, directHost, tab, isOpenTab, 'app.session.use-websocket', {
      sessionId: normalizedSessionId,
      relayHostId: relayHostId || null,
      sessionName: directHost.sessionName,
      bridgeHost: directHost.bridgeHost,
      bridgePort: directHost.bridgePort,
    });
})();
}, [onError, reconnectOpenTabWithHost, resolveSwitchTarget]);

  return {
    handleForceRelaySession,
    handleUseAutoSession,
    handleUseWebSocketSession,
  };
}
