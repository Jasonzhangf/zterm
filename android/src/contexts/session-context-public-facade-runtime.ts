// @policy-table
import type {
  ClientMessage,
  ScheduleJobDraft,
  Session,
  SessionBufferState,
  SessionDebugOverlayMetrics,
  SessionScheduleState,
  TerminalViewportState,
  TerminalVisibleRange,
} from '../lib/types';
import {
  buildTerminalMuxPing,
  type TerminalMuxTargetClientMessage,
} from '@zterm/shared/protocol';
import type { SessionTransportResource } from '../lib/session-transport-runtime';
import {
  manageTmuxSessionsOnOpenTransportRuntime,
  queryTerminalSessionCatalogOnOpenTransportRuntime,
  type SessionTmuxTargetRequestStore,
} from './session-context-tmux-management-runtime';
import type {
  SessionContextValue,
  SessionManagerState,
} from './session-context-core';
import {
  deleteScheduleJobRuntime,
  getActiveSessionRuntime,
  getSessionDebugMetricsRuntime,
  getSessionRuntime,
  getSessionScheduleStateRuntime,
  requestScheduleListRuntime,
  runScheduleJobNowRuntime,
  sendMessageRawRuntime,
  sendMessageRuntime,
  toggleScheduleJobRuntime,
  updateSessionViewportRuntime,
  upsertScheduleJobRuntime,
} from './session-context-public-runtime';
import type { BridgeTransportSocket, TraversalDiagnostics } from '../lib/traversal/types';
import type { SessionBufferHeadState } from './session-buffer-planner-helpers';
import type { ClientDaemonConnection } from '../lib/client-daemon-connection';
import type {
  SessionTargetNetworkProbeFailure,
  SessionTargetNetworkSignal,
} from './session-context-target-network-probe-runtime';
import type { TargetTransportRuntime } from '../lib/session-transport-runtime';

export function createSessionPublicFacadeRuntime(options: {
  stateRef: { current: SessionManagerState };
  scheduleStatesRef: { current: Record<string, SessionScheduleState> };
  sessionVisibleRangeRef: { current: Map<string, any> };
  sessionHeadStoreRef: { current: { getLiveHead: (sessionId: string) => SessionBufferHeadState | null } };
  readSessionTransportResource: (sessionId: string) => SessionTransportResource;
  readSessionTransportSocket: (sessionId: string) => BridgeTransportSocket | null;
  /** Route and round-trip facts for a session, read from the transport owner (A-2). */
  readSessionTraversalDiagnostics: (sessionId: string) => TraversalDiagnostics | null;
  readTargetTransportRuntimes: () => TargetTransportRuntime[];
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
  daemonConnection: ClientDaemonConnection;
  tmuxTargetRequestsRef: { current: SessionTmuxTargetRequestStore };
  setScheduleStateForSession: (
    sessionId: string,
    nextState: SessionScheduleState | ((current: SessionScheduleState) => SessionScheduleState),
  ) => void;
  readSessionBufferSnapshot: (sessionId: string) => SessionBufferState;
  requestSessionBufferSync: (
    sessionId: string,
    requestOptions?: {
      headOverride?: { daemonHeadRevision: number; daemonHeadEndIndex: number } | null;
      reason?: string;
      force?: boolean;
      purpose?: 'tail-refresh' | 'reading-repair';
      ws?: BridgeTransportSocket | null;
      liveHead?: SessionBufferHeadState | null;
      invalidLocalWindow?: boolean;
      requestWindowOverride?: { requestStartIndex: number; requestEndIndex: number } | null;
      requestMissingRangesOverride?: Array<{ startIndex: number; endIndex: number }> | null;
    },
  ) => boolean;
  ensureActiveSessionFresh: (options: {
    sessionId: string;
    source: 'explicit-resume' | 'foreground-resume' | 'active-reentry' | 'active-tick';
    forceHead?: boolean;
    markResumeTail?: boolean;
  }) => boolean;
  notifyTargetNetworkSignal: (
    signal: SessionTargetNetworkSignal,
  ) => void;
  reportTargetNetworkProbeError: (failure: SessionTargetNetworkProbeFailure) => void;
  sendTerminalResize: (sessionId: string, cols?: number | null, rows?: number | null, widthMode?: 'adaptive-phone' | 'mirror-fixed') => boolean;
  setLiveSessionIdsSync: (ids: string[]) => void;
  setActiveBodySubscriptionSuppressedSync: (suppressed: boolean, reason?: string) => void;
  isSessionTransportActive: (sessionId: string) => boolean;
  sessionDebugMetricsStoreRef: {
    current: {
      getMetrics: (sessionId: string, sessionState: Session['state'] | null, active: boolean, now: number) => SessionDebugOverlayMetrics | null;
    };
  };
  runtimeDebug?: (event: string, payload?: Record<string, unknown>) => void;
}) {
  const daemonConnection = options.daemonConnection;

  const sendMessage = (sessionId: string, msg: ClientMessage) => {
    return sendMessageRuntime({
      sessionId,
      msg,
      daemonConnection,
    });
  };

  const requestScheduleList = (sessionId: string) => {
    requestScheduleListRuntime({
      sessionId,
      sessions: options.stateRef.current.sessions,
      setScheduleStateForSession: options.setScheduleStateForSession,
      sendMessage,
    });
  };

  const manageTmuxSessionsOnOpenTransport = (
    sessionId: string,
    message: TerminalMuxTargetClientMessage,
  ) => manageTmuxSessionsOnOpenTransportRuntime({
    sessionId,
    message,
    pendingRequestsRef: options.tmuxTargetRequestsRef,
    readSessionTransportResource: options.readSessionTransportResource,
    daemonConnection,
    sendSocketPayload: options.sendSocketPayload,
    runtimeDebug: options.runtimeDebug,
  });

  const queryTerminalSessionCatalogOnOpenTransport = (
    sessionId: string,
    message: TerminalMuxTargetClientMessage,
  ) => queryTerminalSessionCatalogOnOpenTransportRuntime({
    sessionId,
    message,
    pendingRequestsRef: options.tmuxTargetRequestsRef,
    readSessionTransportResource: options.readSessionTransportResource,
    daemonConnection,
    sendSocketPayload: options.sendSocketPayload,
    runtimeDebug: options.runtimeDebug,
  });

  const upsertScheduleJob = (sessionId: string, job: ScheduleJobDraft) => {
    upsertScheduleJobRuntime({
      sessionId,
      job,
      sessions: options.stateRef.current.sessions,
      setScheduleStateForSession: options.setScheduleStateForSession,
      sendMessage,
    });
  };

  const deleteScheduleJob = (sessionId: string, jobId: string) => {
    deleteScheduleJobRuntime({
      sessionId,
      jobId,
      sessions: options.stateRef.current.sessions,
      setScheduleStateForSession: options.setScheduleStateForSession,
      sendMessage,
    });
  };

  const toggleScheduleJob = (sessionId: string, jobId: string, enabled: boolean) => {
    toggleScheduleJobRuntime({
      sessionId,
      jobId,
      enabled,
      sessions: options.stateRef.current.sessions,
      setScheduleStateForSession: options.setScheduleStateForSession,
      sendMessage,
    });
  };

  const runScheduleJobNow = (sessionId: string, jobId: string) => {
    runScheduleJobNowRuntime({
      sessionId,
      jobId,
      sessions: options.stateRef.current.sessions,
      setScheduleStateForSession: options.setScheduleStateForSession,
      sendMessage,
    });
  };

  const setLiveSessionIds = (ids: string[]) => {
    const previousLiveSessionIds = new Set(options.stateRef.current.liveSessionIds || []);
    options.setLiveSessionIdsSync(ids);
    __policyT1: for (const sessionId of options.stateRef.current.liveSessionIds || []) {
      for (let __policyOnce1 = (previousLiveSessionIds.has(sessionId)) ? 1 : 0; __policyOnce1-- > 0;) {
        continue __policyT1;
      }
      const terminalChannel = options.daemonConnection.readSessionResource(sessionId).channel;
      for (let __policyOnce2 = (!terminalChannel || (terminalChannel.state !== 'closed' && terminalChannel.state !== 'closing')) ? 1 : 0; __policyOnce2-- > 0;) {
        continue __policyT1;
      }
      options.ensureActiveSessionFresh({
        sessionId,
        source: 'active-tick',
        forceHead: true,
      });
    }
  };

  const setActiveBodySubscriptionSuppressed = (suppressed: boolean) => {
    options.setActiveBodySubscriptionSuppressedSync(suppressed, 'remote-window-overlay');
  };

  const resumeActiveSessionTransport = (sessionId: string) => {
    return options.ensureActiveSessionFresh({
      sessionId,
      source: 'explicit-resume',
      forceHead: true,
      markResumeTail: true,
    });
  };

  const sendTerminalResize = (sessionId: string, cols?: number | null, rows?: number | null, widthMode?: 'adaptive-phone' | 'mirror-fixed') => {
    return options.sendTerminalResize(sessionId, cols, rows, widthMode);
  };

  const updateSessionViewport = (sessionId: string, visibleRange: TerminalVisibleRange | TerminalViewportState) => {
    const declaredMissingRanges = 'mode' in visibleRange && Array.isArray(visibleRange.missingRanges)
      ? visibleRange.missingRanges
      : undefined;
    const normalizedVisibleRange = 'mode' in visibleRange
      ? {
          startIndex: Math.max(0, Math.floor(visibleRange.viewportEndIndex - visibleRange.viewportRows)),
          endIndex: Math.max(0, Math.floor(visibleRange.viewportEndIndex)),
          viewportRows: Math.max(1, Math.floor(visibleRange.viewportRows)),
        }
      : visibleRange;
    updateSessionViewportRuntime({
      sessionId,
      visibleRange: normalizedVisibleRange,
      viewportMode: 'mode' in visibleRange ? visibleRange.mode : undefined,
      sessionVisibleRangeRef: options.sessionVisibleRangeRef,
      isSessionTransportActive: options.isSessionTransportActive,
      sessions: options.stateRef.current.sessions,
      sessionHeadStoreRef: options.sessionHeadStoreRef,
      readSessionBufferSnapshot: options.readSessionBufferSnapshot,
      requestSessionBufferSync: options.requestSessionBufferSync,
      triggerRepair: !('mode' in visibleRange) || visibleRange.mode !== 'follow' || Boolean(declaredMissingRanges?.length),
      requestMissingRangesOverride: declaredMissingRanges,
    });
  };

  const getActiveSession = () => {
    return getActiveSessionRuntime({
      sessions: options.stateRef.current.sessions,
      activeSessionId: options.stateRef.current.activeSessionId,
    });
  };

  const getSession = (sessionId: string) => {
    return getSessionRuntime({
      sessions: options.stateRef.current.sessions,
      sessionId,
    });
  };

  const getSessionScheduleState = (sessionId: string) => {
    return getSessionScheduleStateRuntime({
      sessionId,
      scheduleStates: options.scheduleStatesRef.current,
      sessions: options.stateRef.current.sessions,
    });
  };

  const getSessionDebugMetrics = (sessionId: string) => {
    return getSessionDebugMetricsRuntime({
      sessionId,
      sessions: options.stateRef.current.sessions,
      activeSessionId: options.stateRef.current.activeSessionId,
      readMetrics: (targetSessionId, sessionState, active, now) => (
        options.sessionDebugMetricsStoreRef.current.getMetrics(targetSessionId, sessionState, active, now)
      ),
      now: Date.now(),
    });
  };

  const sendMessageRaw = (sessionId: string, msg: unknown) => {
    return sendMessageRawRuntime({
      sessionId,
      msg,
      daemonConnection,
    });
  };

  const sendTargetHeartbeat = () => {
    let sentCount = 0;
    __policyT2: for (const targetRuntime of options.readTargetTransportRuntimes()) {
      const ws = targetRuntime.terminalTransport;
      const anchorSessionId = targetRuntime.sessionIds[0] || null;
      for (let __policyOnce3 = (!ws || ws.readyState !== WebSocket.OPEN || !targetRuntime.terminalMuxReady || !anchorSessionId) ? 1 : 0; __policyOnce3-- > 0;) {
        continue __policyT2;
      }
      const liveWs = ws!;
      const liveAnchorSessionId = anchorSessionId!;
      for (let __policyOnce4 = (liveWs.transportOwnership === 'service') ? 1 : 0; __policyOnce4-- > 0;) {
        continue __policyT2;
      }
      options.sendSocketPayload(
        liveAnchorSessionId,
        liveWs,
        JSON.stringify(buildTerminalMuxPing(Date.now())),
      );
      sentCount += 1;
    }
    return sentCount;
  };

  return {
    sendMessage,
    requestScheduleList,
    upsertScheduleJob,
    deleteScheduleJob,
    toggleScheduleJob,
    runScheduleJobNow,
    setLiveSessionIds,
    setActiveBodySubscriptionSuppressed,
    resumeActiveSessionTransport,
    notifyTargetNetworkSignal: options.notifyTargetNetworkSignal,
    reportTargetNetworkProbeError: options.reportTargetNetworkProbeError,
    sendTerminalResize,
    updateSessionViewport,
    getActiveSession,
    getSession,
    getSessionScheduleState,
    getSessionDebugMetrics,
    getSessionTraversalDiagnostics: options.readSessionTraversalDiagnostics,
    manageTmuxSessionsOnOpenTransport,
    queryTerminalSessionCatalogOnOpenTransport,
    sendMessageRaw,
    sendTargetHeartbeat,
  };
}

export function buildSessionContextValueRuntime(options: SessionContextValue): SessionContextValue {
  return { ...options };
}
