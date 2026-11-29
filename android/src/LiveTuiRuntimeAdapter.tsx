import { useEffect, useMemo, useRef } from 'react';
import { TerminalView } from './components/TerminalView';
import { useSession } from './contexts/SessionContext';
import { useHostStorage } from './hooks/useHostStorage';
import type { TuiRuntimePort, TuiRuntimeSnapshot } from './modules/tui';

export function useLiveTuiRuntimePort(): TuiRuntimePort {
  const sessionCtx = useSession();
  const { hosts } = useHostStorage();

  const listenersRef = useRef(new Set<() => void>());
  const latestCtxRef = useRef(sessionCtx);
  latestCtxRef.current = sessionCtx;
  const latestHostsRef = useRef(hosts);
  latestHostsRef.current = hosts;

  const snapshot = useMemo<TuiRuntimeSnapshot>(() => {
    const hostItems = hosts.map((host) => ({
      hostId: host.id,
      name: host.name || host.bridgeHost,
      address: `${host.bridgeHost}:${host.bridgePort}`,
    }));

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
      hosts: Object.freeze(hostItems),
      sessions: Object.freeze(sessionItems),
      activeSessionId: activeSession?.id ?? null,
      activeHostName: activeSession?.connectionName || activeSession?.bridgeHost || null,
      connectionState,
    });
  }, [hosts, sessionCtx.state.sessions, sessionCtx.state.activeSessionId]);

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
        const host = latestHostsRef.current.find((h) => h.id === hostId);
        if (!host) return;
        const createdId = latestCtxRef.current.createSession(host);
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
