import { useEffect, useRef, useState } from 'react';
import type { Session, SessionDebugOverlayMetrics } from '../lib/types';
import type { TraversalDiagnostics } from '../lib/traversal/types';
import {
  resolveRemoteWindowRouteLabel,
  type RemoteWindowRouteLatencyFacts,
} from '../components/terminal/remote-window-overlay-helpers';
import { resolveEffectiveConnectionStatus } from './terminal-page-status-helpers';

export const NETWORK_BANNER_GRACE_MS = 10_000;

export function resolveConnectionIssueActionableKey(options: {
  sessionState: Session['state'] | SessionDebugOverlayMetrics['status'] | null | undefined;
  reconnectAttempt: number | null | undefined;
}) {
  if (options.sessionState === 'error') {
    return 'terminal-error';
  }
  return null;
}

export function resolveConnectionIssueActionable(options: {
  sessionState: Session['state'] | SessionDebugOverlayMetrics['status'] | null | undefined;
  reconnectAttempt: number | null | undefined;
}) {
  return resolveConnectionIssueActionableKey(options) !== null;
}

export interface UseTerminalConnectionBannerDomainOptions {
  uiSession: Session | null;
  getSessionDebugMetrics?: (sessionId: string) => SessionDebugOverlayMetrics | null;
  getSessionTraversalDiagnostics?: (sessionId: string) => TraversalDiagnostics | null;
}

export function useTerminalConnectionBannerDomain({
  uiSession,
  getSessionDebugMetrics,
  getSessionTraversalDiagnostics,
}: UseTerminalConnectionBannerDomainOptions) {
  const [connectionIssueVisible, setConnectionIssueVisible] = useState(false);
  const [reconnectDialogVisible, setReconnectDialogVisible] = useState(false);
  const connectionIssueTimerRef = useRef<number | null>(null);
  const reconnectDialogTimerRef = useRef<number | null>(null);

  const uiSessionMetrics = uiSession ? getSessionDebugMetrics?.(uiSession.id) || null : null;
  const uiSessionTraversal = uiSession ? getSessionTraversalDiagnostics?.(uiSession.id) || null : null;
  const uiSessionRouteLatencyFacts: RemoteWindowRouteLatencyFacts | null = uiSessionTraversal
    ? {
        routeLabel: resolveRemoteWindowRouteLabel(uiSessionTraversal.resolvedPath),
        networkRttMs: uiSessionTraversal.selectedIcePair?.roundTripTimeMs ?? null,
        frameLatencyMs: null,
      }
    : null;
  const uiSessionEffectiveStatus = uiSession
    ? resolveEffectiveConnectionStatus(uiSession, uiSessionMetrics)
    : null;
  const connectionIssueActionableKey = resolveConnectionIssueActionableKey({
    sessionState: uiSessionEffectiveStatus,
    reconnectAttempt: uiSession?.reconnectAttempt,
  });

  useEffect(() => {
    if (!connectionIssueActionableKey) {
      if (connectionIssueTimerRef.current !== null) {
        window.clearTimeout(connectionIssueTimerRef.current);
        connectionIssueTimerRef.current = null;
      }
      setConnectionIssueVisible(false);
      return;
    }

    if (connectionIssueVisible || connectionIssueTimerRef.current !== null) {
      return;
    }

    connectionIssueTimerRef.current = window.setTimeout(() => {
      connectionIssueTimerRef.current = null;
      setConnectionIssueVisible(true);
    }, NETWORK_BANNER_GRACE_MS);

    return () => {
      if (connectionIssueTimerRef.current !== null) {
        window.clearTimeout(connectionIssueTimerRef.current);
        connectionIssueTimerRef.current = null;
      }
    };
  }, [connectionIssueActionableKey, connectionIssueVisible]);

  const reconnectDialogPending =
    uiSessionEffectiveStatus === 'reconnecting' ||
    uiSessionEffectiveStatus === 'error' ||
    uiSessionEffectiveStatus === 'closed';

  useEffect(() => {
    if (!reconnectDialogPending) {
      if (reconnectDialogTimerRef.current !== null) {
        window.clearTimeout(reconnectDialogTimerRef.current);
        reconnectDialogTimerRef.current = null;
      }
      setReconnectDialogVisible(false);
      return;
    }

    if (reconnectDialogVisible || reconnectDialogTimerRef.current !== null) {
      return;
    }

    reconnectDialogTimerRef.current = window.setTimeout(() => {
      reconnectDialogTimerRef.current = null;
      setReconnectDialogVisible(true);
    }, NETWORK_BANNER_GRACE_MS);

    return () => {
      if (reconnectDialogTimerRef.current !== null) {
        window.clearTimeout(reconnectDialogTimerRef.current);
        reconnectDialogTimerRef.current = null;
      }
    };
  }, [reconnectDialogPending, reconnectDialogVisible]);

  return {
    connectionIssueVisible,
    reconnectDialogVisible,
    uiSessionMetrics,
    uiSessionRouteLatencyFacts,
    uiSessionEffectiveStatus,
  };
}
