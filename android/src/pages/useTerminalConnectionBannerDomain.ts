// @policy-table
import { useEffect, useRef, useState } from 'react';
import type { Session, SessionDebugOverlayMetrics } from '../lib/types';
import type { TraversalDiagnostics } from '../lib/traversal/types';
import {
  resolveRemoteWindowRouteLabel,
  type RemoteWindowRouteLatencyFacts,
} from '../components/terminal/remote-window-overlay-helpers';
import { resolveEffectiveConnectionStatus } from './terminal-page-status-helpers';

export const NETWORK_BANNER_GRACE_MS = 10_000;

export function isAccountAuthFailureMessage(message?: string | null): boolean {
const normalized = (message || '').trim();
return (!normalized) ? (() => {
    return false;
  })() : (() => {
return /authentication[-_ ]?error|auth[-_](?:close|http)|mux[-_]auth|\b(?:401|403)\b|unauthorized|forbidden|invalid token|logged out|token rotated|登录已失效|账号已登出/i.test(normalized);
})();
}

export function resolveConnectionIssueActionableKey(options: {
  sessionState: Session['state'] | SessionDebugOverlayMetrics['status'] | null | undefined;
  reconnectAttempt: number | null | undefined;
}) {
return (options.sessionState === 'error') ? (() => {
    return 'terminal-error';
  })() : (() => {
return null;
})();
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

  const isAuthFailure = isAccountAuthFailureMessage(uiSession?.lastError);

  useEffect(() => {
return (!connectionIssueActionableKey) ? (() => {
      ((connectionIssueTimerRef.current !== null) ? (() => {
        window.clearTimeout(connectionIssueTimerRef.current);
        connectionIssueTimerRef.current = null;
      })() : undefined);
      setConnectionIssueVisible(false);
      return;
    })() : (isAuthFailure) ? (() => {
      ((connectionIssueTimerRef.current !== null) ? (() => {
        window.clearTimeout(connectionIssueTimerRef.current);
        connectionIssueTimerRef.current = null;
      })() : undefined);
      setConnectionIssueVisible(true);
      return;
    })() : (connectionIssueVisible || connectionIssueTimerRef.current !== null) ? (() => {
      return;
    })() : (() => {
connectionIssueTimerRef.current = window.setTimeout(() => {
      connectionIssueTimerRef.current = null;
      setConnectionIssueVisible(true);
    }, NETWORK_BANNER_GRACE_MS);
return () => {
      ((connectionIssueTimerRef.current !== null) ? (() => {
        window.clearTimeout(connectionIssueTimerRef.current);
        connectionIssueTimerRef.current = null;
      })() : undefined);
    };
})();
}, [connectionIssueActionableKey, connectionIssueVisible, isAuthFailure]);

  const reconnectDialogPending =
    uiSessionEffectiveStatus === 'reconnecting' ||
    uiSessionEffectiveStatus === 'error' ||
    uiSessionEffectiveStatus === 'closed';

  useEffect(() => {
return (!reconnectDialogPending) ? (() => {
      ((reconnectDialogTimerRef.current !== null) ? (() => {
        window.clearTimeout(reconnectDialogTimerRef.current);
        reconnectDialogTimerRef.current = null;
      })() : undefined);
      setReconnectDialogVisible(false);
      return;
    })() : (reconnectDialogVisible || reconnectDialogTimerRef.current !== null) ? (() => {
      return;
    })() : (() => {
reconnectDialogTimerRef.current = window.setTimeout(() => {
      reconnectDialogTimerRef.current = null;
      setReconnectDialogVisible(true);
    }, NETWORK_BANNER_GRACE_MS);
return () => {
      ((reconnectDialogTimerRef.current !== null) ? (() => {
        window.clearTimeout(reconnectDialogTimerRef.current);
        reconnectDialogTimerRef.current = null;
      })() : undefined);
    };
})();
}, [reconnectDialogPending, reconnectDialogVisible]);

  return {
    connectionIssueVisible,
    connectionAuthFailure: isAuthFailure,
    reconnectDialogVisible,
    uiSessionMetrics,
    uiSessionRouteLatencyFacts,
    uiSessionEffectiveStatus,
  };
}
