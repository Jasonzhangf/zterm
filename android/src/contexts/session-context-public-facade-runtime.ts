// @policy-table
import type {
  ClientMessage,
  PasteImageStartPayload,
  RemoteScreenshotCapture,
  RemoteScreenshotRequestPayload,
  RemoteScreenshotStatusPayload,
  RemoteWindowInputEventPayload,
  RemoteWindowBrowserUserAgent,
  RemoteWindowBrowserUserAgentResultPayload,
  RemoteWindowStreamQualityRequestPayload,
  RemoteWindowStreamQualityResultPayload,
  RemoteWindowCloseResultPayload,
  RemoteWindowUnlockRequestPayload,
  RemoteWindowUnlockResponsePayload,
  RemoteWindowStopOutcome,
  RemoteWindowStreamPurpose,
  RemoteWindowStreamTargetManifest,
  RemoteWindowStreamTargetsResponsePayload,
  RemoteWindowVideoProfile,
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
  type TerminalSessionCatalog,
} from '@zterm/shared/protocol';
import type { SessionBufferStore } from '../lib/session-buffer-store';
import type { SessionRenderBufferStore } from '../lib/session-render-buffer-store';
import type { SessionHeadStore } from '../lib/session-head-store';
import type { SessionAttachmentStore } from '../lib/session-attachment-store';
import type { SessionTransportResource } from '../lib/session-transport-runtime';
import type { RemoteWindowReceiverStartResult } from '../lib/remote-window-receiver-runtime';
import type {
  RemoteWindowControlMessage,
  RemoteWindowInputDeliveryOutcomeV1,
} from '../lib/remote-window-message-runtime';
import {
  manageTmuxSessionsOnOpenTransportRuntime,
  queryTerminalSessionCatalogOnOpenTransportRuntime,
  type SessionTmuxTargetRequestStore,
} from './session-context-tmux-management-runtime';
import type {
  CreateSessionOptions,
  SessionCloseOptions,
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

export function buildSessionContextValueRuntime(options: {
  isSessionTransportRouteCompatible: SessionContextValue['isSessionTransportRouteCompatible'];
  prepareSessionTransportRoute: SessionContextValue['prepareSessionTransportRoute'];
  state: SessionManagerState;
  scheduleStates: Record<string, SessionScheduleState>;
  getSessionDebugMetrics: (sessionId: string) => SessionDebugOverlayMetrics | null;
  getSessionTraversalDiagnostics: (sessionId: string) => TraversalDiagnostics | null;
  createSession: (host: Session['hostId'] extends string ? any : never, options?: CreateSessionOptions) => string;
  closeSession: (id: string, options?: SessionCloseOptions) => void;
  switchSession: (id: string) => void;
  moveSession: (id: string, toIndex: number) => void;
  renameSession: (id: string, name: string) => void;
  renameRemoteSession: (id: string, name: string) => void;
  reconnectSession: (id: string) => void;
  reconnectAllSessions: () => void;
  setLiveSessionIds: (ids: string[]) => void;
  setActiveBodySubscriptionSuppressed: (suppressed: boolean) => void;
  resumeActiveSessionTransport: (id: string) => boolean;
  notifyTargetNetworkSignal: (
    signal: SessionTargetNetworkSignal,
  ) => void;
  reportTargetNetworkProbeError: (failure: SessionTargetNetworkProbeFailure) => void;
  sendTerminalResize: (sessionId: string, cols?: number | null, rows?: number | null, widthMode?: 'adaptive-phone' | 'mirror-fixed') => boolean;
  sendMessage: (sessionId: string, msg: ClientMessage) => void;
  sendInput: (sessionId: string, data: string) => void;
  sendImagePaste: (
    sessionId: string,
    file: File,
    options?: { pasteTarget?: PasteImageStartPayload['pasteTarget'] },
  ) => Promise<void>;
  sendFileAttach: (
    sessionId: string,
    file: File,
    options?: { pasteTarget?: { kind: 'remote-window'; streamId: string; targetId: string } | { kind: 'downloads-reveal' } },
  ) => Promise<void>;
  requestRemoteScreenshot: (
    sessionId: string,
    onProgress?: (progress: RemoteScreenshotStatusPayload) => void,
    request?: Omit<RemoteScreenshotRequestPayload, 'requestId'>,
  ) => Promise<RemoteScreenshotCapture>;
  requestRemoteClipboardText: (sessionId: string) => Promise<string>;
  requestRemoteWindowTargets: (
    sessionId: string,
  ) => Promise<RemoteWindowStreamTargetsResponsePayload>;
  requestRemoteWindowStreamStart: (
    sessionId: string,
    target: RemoteWindowStreamTargetManifest,
    streamId: string,
    options: { videoProfile: RemoteWindowVideoProfile; purpose?: RemoteWindowStreamPurpose; takeover?: boolean; iceTransportPolicy?: 'all' | 'relay' },
  ) => Promise<RemoteWindowReceiverStartResult>;
  updateRemoteWindowStreamQuality: (
    sessionId: string,
    payload: Omit<RemoteWindowStreamQualityRequestPayload, 'requestId'>,
  ) => Promise<RemoteWindowStreamQualityResultPayload>;
  setRemoteWindowBrowserUserAgent: (
    sessionId: string,
    target: RemoteWindowStreamTargetManifest,
    userAgent: RemoteWindowBrowserUserAgent,
  ) => Promise<RemoteWindowBrowserUserAgentResultPayload>;
  updateRemoteWindowFocus: (
    sessionId: string,
    streamId: string,
    target: RemoteWindowStreamTargetManifest,
    revision?: number,
  ) => void;
  stopRemoteWindowStream: (sessionId: string, streamId: string) => Promise<RemoteWindowStopOutcome>;
  closeRemoteWindowStream: (sessionId: string, streamId: string, targetId: string) => Promise<RemoteWindowCloseResultPayload>;
  launchRemoteWindowTarget?: (
    sessionId: string,
    request: Omit<import('../lib/types').RemoteWindowLaunchRequestPayload, 'requestId' | 'sessionId'>,
  ) => Promise<import('../lib/types').RemoteWindowLaunchResultPayload>;
  unlockRemoteWindowHost: (
    sessionId: string,
    request: Omit<RemoteWindowUnlockRequestPayload, 'requestId'>,
  ) => Promise<RemoteWindowUnlockResponsePayload>;
  sendRemoteWindowInput: (
    sessionId: string,
    payload: Omit<RemoteWindowInputEventPayload, 'requestId'>,
  ) => string;
  resizeRemoteWindowTarget: (
    sessionId: string,
    payload: Omit<RemoteWindowInputEventPayload, 'requestId'>,
  ) => string;
  updateSessionViewport: (sessionId: string, visibleRange: TerminalVisibleRange | TerminalViewportState) => void;
  requestScheduleList: (sessionId: string) => void;
  manageTmuxSessionsOnOpenTransport: (
    sessionId: string,
    message: TerminalMuxTargetClientMessage,
  ) => Promise<string[] | null>;
  queryTerminalSessionCatalogOnOpenTransport: (
    sessionId: string,
    message: TerminalMuxTargetClientMessage,
  ) => Promise<TerminalSessionCatalog | null>;
  upsertScheduleJob: (sessionId: string, job: ScheduleJobDraft) => void;
  deleteScheduleJob: (sessionId: string, jobId: string) => void;
  toggleScheduleJob: (sessionId: string, jobId: string, enabled: boolean) => void;
  runScheduleJobNow: (sessionId: string, jobId: string) => void;
  getSessionScheduleState: (sessionId: string) => SessionScheduleState;
  getActiveSession: () => Session | null;
  getSession: (id: string) => Session | null;
  getSessionRenderBufferSnapshot: (sessionId: string) => any;
  getSessionBufferStore: () => SessionBufferStore;
  getSessionRenderBufferStore: () => SessionRenderBufferStore;
  getSessionHeadStore: () => SessionHeadStore;
  onFileTransferMessage: (handler: (msg: any) => void) => () => void;
  onRemoteWindowMessage: (handler: (msg: RemoteWindowControlMessage) => void) => () => void;
  onRemoteWindowInputOutcome: (handler: (outcome: RemoteWindowInputDeliveryOutcomeV1) => void) => () => void;
  sendMessageRaw: (sessionId: string, msg: unknown) => void;
  sendTargetHeartbeat: () => number;
  getPendingAttachmentCount: () => number;
  getPendingAttachments: () => ReturnType<SessionAttachmentStore['getAll']>;
  queryAttachmentHistory: () => void;
  fetchAttachmentAsset: (attachmentId: string, asset: 'preview' | 'original') => boolean;
  virtualMicSnapshot?: SessionContextValue['virtualMicSnapshot'];
  toggleVirtualMic?: SessionContextValue['toggleVirtualMic'];
  startVirtualMicPtt?: SessionContextValue['startVirtualMicPtt'];
  stopVirtualMicPtt?: SessionContextValue['stopVirtualMicPtt'];
}): SessionContextValue {
  return {
    state: options.state,
    scheduleStates: options.scheduleStates,
    isSessionTransportRouteCompatible: options.isSessionTransportRouteCompatible,
    prepareSessionTransportRoute: options.prepareSessionTransportRoute,
    getSessionDebugMetrics: options.getSessionDebugMetrics,
    getSessionTraversalDiagnostics: options.getSessionTraversalDiagnostics,
    createSession: options.createSession,
    closeSession: options.closeSession,
    switchSession: options.switchSession,
    moveSession: options.moveSession,
    renameSession: options.renameSession,
    renameRemoteSession: options.renameRemoteSession,
    reconnectSession: options.reconnectSession,
    reconnectAllSessions: options.reconnectAllSessions,
    setLiveSessionIds: options.setLiveSessionIds,
    setActiveBodySubscriptionSuppressed: options.setActiveBodySubscriptionSuppressed,
    resumeActiveSessionTransport: options.resumeActiveSessionTransport,
    notifyTargetNetworkSignal: options.notifyTargetNetworkSignal,
    reportTargetNetworkProbeError: options.reportTargetNetworkProbeError,
    sendTerminalResize: options.sendTerminalResize,
    sendMessage: options.sendMessage,
    sendInput: options.sendInput,
    sendImagePaste: options.sendImagePaste,
    sendFileAttach: options.sendFileAttach,
    requestRemoteScreenshot: options.requestRemoteScreenshot,
    requestRemoteClipboardText: options.requestRemoteClipboardText,
    requestRemoteWindowTargets: options.requestRemoteWindowTargets,
    requestRemoteWindowStreamStart: options.requestRemoteWindowStreamStart,
    updateRemoteWindowStreamQuality: options.updateRemoteWindowStreamQuality,
    setRemoteWindowBrowserUserAgent: options.setRemoteWindowBrowserUserAgent,
    updateRemoteWindowFocus: options.updateRemoteWindowFocus,
    stopRemoteWindowStream: options.stopRemoteWindowStream,
    closeRemoteWindowStream: options.closeRemoteWindowStream,
    launchRemoteWindowTarget: options.launchRemoteWindowTarget,
    unlockRemoteWindowHost: options.unlockRemoteWindowHost,
    sendRemoteWindowInput: options.sendRemoteWindowInput,
    resizeRemoteWindowTarget: options.resizeRemoteWindowTarget,
    updateSessionViewport: options.updateSessionViewport,
    requestScheduleList: options.requestScheduleList,
    manageTmuxSessionsOnOpenTransport: options.manageTmuxSessionsOnOpenTransport,
    queryTerminalSessionCatalogOnOpenTransport: options.queryTerminalSessionCatalogOnOpenTransport,
    upsertScheduleJob: options.upsertScheduleJob,
    deleteScheduleJob: options.deleteScheduleJob,
    toggleScheduleJob: options.toggleScheduleJob,
    runScheduleJobNow: options.runScheduleJobNow,
    getSessionScheduleState: options.getSessionScheduleState,
    getActiveSession: options.getActiveSession,
    getSession: options.getSession,
    getSessionRenderBufferSnapshot: options.getSessionRenderBufferSnapshot,
    getSessionBufferStore: options.getSessionBufferStore,
    getSessionRenderBufferStore: options.getSessionRenderBufferStore,
    getSessionHeadStore: options.getSessionHeadStore,
    onFileTransferMessage: options.onFileTransferMessage,
    onRemoteWindowMessage: options.onRemoteWindowMessage,
    onRemoteWindowInputOutcome: options.onRemoteWindowInputOutcome,
    sendMessageRaw: options.sendMessageRaw,
    sendTargetHeartbeat: options.sendTargetHeartbeat,
    getPendingAttachmentCount: options.getPendingAttachmentCount,
    getPendingAttachments: options.getPendingAttachments,
    queryAttachmentHistory: options.queryAttachmentHistory,
    fetchAttachmentAsset: options.fetchAttachmentAsset,
    virtualMicSnapshot: options.virtualMicSnapshot,
    toggleVirtualMic: options.toggleVirtualMic,
    startVirtualMicPtt: options.startVirtualMicPtt,
    stopVirtualMicPtt: options.stopVirtualMicPtt,
  };
}
