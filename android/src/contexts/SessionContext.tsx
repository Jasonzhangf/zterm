/**
 * SessionContext - 管理 Session 状态、重连和持久化
 */

import React, { createContext, useContext, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { VirtualMicPttKey } from '@zterm/shared/protocol';
import {
  buildTransportTargetKey,
  getSessionTargetTerminalTransport,
} from '../lib/session-transport-runtime';
import { registerSharedTmuxControlExecutor } from '../lib/client-daemon-connection';
import type {
  SessionScheduleState,
} from '../lib/types';
import type {
  RemoteWindowControlMessage,
  RemoteWindowInputDeliveryOutcomeV1,
} from '../lib/remote-window-message-runtime';
import type {
  SessionTargetNetworkProbeFailure,
  SessionTargetNetworkSignal,
} from './session-context-target-network-probe-runtime';
import { DEFAULT_BRIDGE_SETTINGS } from '../lib/bridge-settings';
import { isSessionTransportRouteCompatible, retireIncompatibleTargetTransport } from '../lib/session-transport-runtime';
import { buildTargetTransportHeartbeatKey } from './session-context-socket-runtime';
import {
  DEFAULT_TERMINAL_CACHE_LINES,
} from '../lib/mobile-config';
import {
  buildSessionContextValueRuntime,
} from './session-context-public-facade-runtime';
import {
  useSessionProviderRuntime,
} from './session-context-provider-runtime';
import {
  useSessionProviderAssemblies,
} from './session-context-provider-assemblies';
import {
  initialSessionManagerState,
  type SessionCloseOptions,
  type SessionContextValue,
  type SessionProviderProps,
  sessionReducer,
} from './session-context-core';
export { shouldReconnectActivatedSession } from './session-transport-open-helpers';

const SESSION_STATUS_EVENT = 'zterm:session-status';

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({
  children,
  wsUrl,
  terminalCacheLines = DEFAULT_TERMINAL_CACHE_LINES,
  bridgeSettings = DEFAULT_BRIDGE_SETTINGS,
  appForegroundActive,
  foregroundResumeEpoch,
  latestSessionHostsRef,
  networkIdentity,
}: SessionProviderProps) {
  const [state, dispatch] = useReducer(sessionReducer, initialSessionManagerState);
  const stateRef = useRef(state);
  const scheduleStatesRef = useRef<Record<string, SessionScheduleState>>({});
  const {
    scheduleStates,
    setScheduleStates,
    refs: {
      sessionDebugMetricsStoreRef,
      transportRuntimeStoreRef,
      sessionBufferStoreRef,
      sessionRenderGateRef,
      sessionHeadStoreRef,
      sessionHeartbeatStoreRef,
      sessionReconnectStoreRef,
      targetNetworkProbeRuntimeRef,
      handshakeTimeoutsRef,
      sessionVisibleRangeRef,
      lastActivatedSessionIdRef,
      lastActiveReentryAtRef,
      lastConnectedBaselineAtRef,
      connectedBaselineBurstGuardRef,
      lastBackgroundEnteredAtRef,
      sessionRevisionResetRef,
      sessionTailRefreshStoreRef,
      lastHeadRequestAtRef,
      bufferFrameAssemblyRef,
      sessionPullStateRef,
      sessionAttachTokensRef,
      pendingSessionTransportOpenIntentsRef,
      tmuxTargetRequestsRef,
      activeBodySubscriptionSuppressedRef,
      remoteScreenshotRuntimeRef,
      remoteWindowMessageRuntimeRef,
      remoteWindowReceiverRuntimeRef,
      fileTransferMessageRuntimeRef,
      imagePasteWaiterRuntimeRef,
      foregroundActiveRef,
      handleSocketConnectedBaselineRef,
      finalizeSocketFailureBaselineRef,
      handleSocketServerMessageRef,
      attachmentStoreRef,
      attachmentFetchRuntimeRef,
      virtualMicControllerRef,
    },
 } = useSessionProviderRuntime({
   appForegroundActive,
    bridgeSettings,
    wsUrl,
  });
  const {
    scheduleStates: assembledScheduleStates,
    getSessionRenderBufferSnapshot,
    getSessionBufferStore,
    getSessionRenderBufferStore,
    getSessionHeadStore,
    createSession,
    closeSession,
    switchSession,
    moveSession,
    renameSession,
    renameRemoteSession,
    reconnectSession,
    reconnectAllSessions,
    setLiveSessionIds,
    setActiveBodySubscriptionSuppressed,
    resumeActiveSessionTransport,
    notifyTargetNetworkSignal,
    reportTargetNetworkProbeError,
    sendTerminalResize,
    sendMessage,
    sendInput,
    sendImagePaste,
    sendFileAttach,
    requestRemoteScreenshot,
    requestRemoteWindowTargets,
    requestRemoteWindowStreamStart,
    updateRemoteWindowStreamQuality,
    setRemoteWindowBrowserUserAgent,
    updateRemoteWindowFocus,
    stopRemoteWindowStream,
    closeRemoteWindowStream,
    sendRemoteWindowInput,
    resizeRemoteWindowTarget,
    updateSessionViewport,
    requestScheduleList,
    manageTmuxSessionsOnOpenTransport,
    queryTerminalSessionCatalogOnOpenTransport,
    upsertScheduleJob,
    deleteScheduleJob,
    toggleScheduleJob,
    runScheduleJobNow,
    getSessionScheduleState,
    getActiveSession,
    getSession,
    getSessionDebugMetrics,
    getSessionTraversalDiagnostics,
    sendMessageRaw,
    sendTargetHeartbeat,
  } = useSessionProviderAssemblies({
    appForegroundActive,
    foregroundResumeEpoch,
    latestSessionHostsRef,
    networkIdentity,
    state,
    stateRef,
    dispatch,
    scheduleStates,
    scheduleStatesRef,
    setScheduleStates,
    bridgeSettings,
    terminalCacheLines,
    wsUrl,
    refs: {
      sessionDebugMetricsStoreRef,
      transportRuntimeStoreRef,
      sessionBufferStoreRef,
      sessionRenderGateRef,
      sessionHeadStoreRef,
      sessionHeartbeatStoreRef,
      sessionReconnectStoreRef,
      targetNetworkProbeRuntimeRef,
      handshakeTimeoutsRef,
      sessionVisibleRangeRef,
      lastActivatedSessionIdRef,
      lastActiveReentryAtRef,
      lastConnectedBaselineAtRef,
      connectedBaselineBurstGuardRef,
      lastBackgroundEnteredAtRef,
      sessionRevisionResetRef,
      sessionTailRefreshStoreRef,
      lastHeadRequestAtRef,
      bufferFrameAssemblyRef,
      sessionPullStateRef,
      sessionAttachTokensRef,
      pendingSessionTransportOpenIntentsRef,
      tmuxTargetRequestsRef,
      activeBodySubscriptionSuppressedRef,
      remoteScreenshotRuntimeRef,
      remoteWindowMessageRuntimeRef,
      remoteWindowReceiverRuntimeRef,
      fileTransferMessageRuntimeRef,
      imagePasteWaiterRuntimeRef,
      foregroundActiveRef,
      handleSocketConnectedBaselineRef,
      finalizeSocketFailureBaselineRef,
      handleSocketServerMessageRef,
      attachmentStoreRef,
      attachmentFetchRuntimeRef,
      virtualMicControllerRef,
    },
  });

  const contextRuntimeRef = useRef({
    getSessionDebugMetrics,
    getSessionTraversalDiagnostics,
    createSession,
    closeSession,
    switchSession,
    moveSession,
    renameSession,
    renameRemoteSession,
    reconnectSession,
    reconnectAllSessions,
    setLiveSessionIds,
    setActiveBodySubscriptionSuppressed,
    resumeActiveSessionTransport,
    notifyTargetNetworkSignal,
    reportTargetNetworkProbeError,
    sendTerminalResize,
    sendMessage,
    sendInput,
    sendImagePaste,
    sendFileAttach,
    requestRemoteScreenshot,
    requestRemoteWindowTargets,
    requestRemoteWindowStreamStart,
    updateRemoteWindowStreamQuality,
    setRemoteWindowBrowserUserAgent,
    updateRemoteWindowFocus,
    stopRemoteWindowStream,
    closeRemoteWindowStream,
    sendRemoteWindowInput,
    resizeRemoteWindowTarget,
    updateSessionViewport,
    requestScheduleList,
    manageTmuxSessionsOnOpenTransport,
    queryTerminalSessionCatalogOnOpenTransport,
    upsertScheduleJob,
    deleteScheduleJob,
    toggleScheduleJob,
    runScheduleJobNow,
    getSessionScheduleState,
    getActiveSession,
    getSession,
    getSessionRenderBufferSnapshot,
    getSessionBufferStore,
    getSessionRenderBufferStore,
    getSessionHeadStore,
    onRemoteWindowMessage: (handler: (msg: RemoteWindowControlMessage) => void) => (
      remoteWindowMessageRuntimeRef.current.subscribe(handler)
    ),
    onRemoteWindowInputOutcome: (handler: (outcome: RemoteWindowInputDeliveryOutcomeV1) => void) => (
      remoteWindowMessageRuntimeRef.current.subscribeInputOutcome(handler)
    ),
    sendMessageRaw,
    sendTargetHeartbeat,
    getPendingAttachmentCount: () => attachmentStoreRef.current.getPendingCount(),
    getPendingAttachments: () => attachmentStoreRef.current.getAll(),
    queryAttachmentHistory: () => {
      attachmentFetchRuntimeRef.current.queryAttachmentHistory(() => {});
    },
    fetchAttachmentAsset: (attachmentId: string, asset: 'preview' | 'original') => {
      return attachmentFetchRuntimeRef.current.fetchAsset(attachmentId, asset);
    },
  });

  contextRuntimeRef.current = {
    getSessionDebugMetrics,
    getSessionTraversalDiagnostics,
    createSession,
    closeSession,
    switchSession,
    moveSession,
    renameSession,
    renameRemoteSession,
    reconnectSession,
    reconnectAllSessions,
    setLiveSessionIds,
    setActiveBodySubscriptionSuppressed,
    resumeActiveSessionTransport,
    notifyTargetNetworkSignal,
    reportTargetNetworkProbeError,
    sendTerminalResize,
    sendMessage,
    sendInput,
    sendImagePaste,
    sendFileAttach,
    requestRemoteScreenshot,
    requestRemoteWindowTargets,
    requestRemoteWindowStreamStart,
    updateRemoteWindowStreamQuality,
    setRemoteWindowBrowserUserAgent,
    updateRemoteWindowFocus,
    stopRemoteWindowStream,
    closeRemoteWindowStream,
    sendRemoteWindowInput,
    resizeRemoteWindowTarget,
    updateSessionViewport,
    requestScheduleList,
    manageTmuxSessionsOnOpenTransport,
    queryTerminalSessionCatalogOnOpenTransport,
    upsertScheduleJob,
    deleteScheduleJob,
    toggleScheduleJob,
    runScheduleJobNow,
    getSessionScheduleState,
    getActiveSession,
    getSession,
    getSessionRenderBufferSnapshot,
    getSessionBufferStore,
    getSessionRenderBufferStore,
    getSessionHeadStore,
    onRemoteWindowMessage: (handler: (msg: RemoteWindowControlMessage) => void) => (
      remoteWindowMessageRuntimeRef.current.subscribe(handler)
    ),
    onRemoteWindowInputOutcome: (handler: (outcome: RemoteWindowInputDeliveryOutcomeV1) => void) => (
      remoteWindowMessageRuntimeRef.current.subscribeInputOutcome(handler)
    ),
    sendMessageRaw,
    sendTargetHeartbeat,
    getPendingAttachmentCount: () => attachmentStoreRef.current.getPendingCount(),
    getPendingAttachments: () => attachmentStoreRef.current.getAll(),
    queryAttachmentHistory: () => {
      attachmentFetchRuntimeRef.current.queryAttachmentHistory(() => {});
    },
    fetchAttachmentAsset: (attachmentId: string, asset: 'preview' | 'original') => {
      return attachmentFetchRuntimeRef.current.fetchAsset(attachmentId, asset);
    },
  };

  const stableFacade = useMemo(() => ({
    isSessionTransportRouteCompatible: (sessionId: string, host: Parameters<typeof createSession>[0]) => (
      isSessionTransportRouteCompatible(transportRuntimeStoreRef.current, sessionId, host)
    ),
    prepareSessionTransportRoute: (host: Parameters<typeof createSession>[0]) => retireIncompatibleTargetTransport(
      transportRuntimeStoreRef.current, host,
      (targetKey) => sessionHeartbeatStoreRef.current.deleteSession(buildTargetTransportHeartbeatKey(targetKey)),
    ),
    getSessionDebugMetrics: (sessionId: string) => contextRuntimeRef.current.getSessionDebugMetrics(sessionId),
    getSessionTraversalDiagnostics: (sessionId: string) => contextRuntimeRef.current.getSessionTraversalDiagnostics(sessionId),
    createSession: (...args: Parameters<typeof createSession>) => contextRuntimeRef.current.createSession(...args),
    closeSession: (id: string, options?: SessionCloseOptions) => contextRuntimeRef.current.closeSession(id, options),
    switchSession: (id: string, options?: { refreshSource?: 'explicit-resume' | 'active-reentry' }) => (
      contextRuntimeRef.current.switchSession(id, options)
    ),
    moveSession: (id: string, toIndex: number) => contextRuntimeRef.current.moveSession(id, toIndex),
    renameSession: (id: string, name: string) => contextRuntimeRef.current.renameSession(id, name),
    renameRemoteSession: (id: string, name: string) => contextRuntimeRef.current.renameRemoteSession(id, name),
    reconnectSession: (id: string) => contextRuntimeRef.current.reconnectSession(id),
    reconnectAllSessions: () => contextRuntimeRef.current.reconnectAllSessions(),
    recordBackgroundEnteredAt: (sessionIds: string[], at: number) => {
      const now = at > 0 ? at : Date.now();
      for (const sessionId of sessionIds) {
        lastBackgroundEnteredAtRef.current.set(sessionId, now);
      }
    },
    setLiveSessionIds: (ids: string[]) => contextRuntimeRef.current.setLiveSessionIds(ids),
    setActiveBodySubscriptionSuppressed: (suppressed: boolean) => (
      contextRuntimeRef.current.setActiveBodySubscriptionSuppressed(suppressed)
    ),
    resumeActiveSessionTransport: (id: string) => contextRuntimeRef.current.resumeActiveSessionTransport(id),
    notifyTargetNetworkSignal: (
      signal: SessionTargetNetworkSignal,
    ) => contextRuntimeRef.current.notifyTargetNetworkSignal(signal),
    reportTargetNetworkProbeError: (failure: SessionTargetNetworkProbeFailure) => (
      contextRuntimeRef.current.reportTargetNetworkProbeError(failure)
    ),
    sendTerminalResize: (sessionId: string, cols?: number | null, rows?: number | null, widthMode?: 'adaptive-phone' | 'mirror-fixed') => (
      contextRuntimeRef.current.sendTerminalResize(sessionId, cols, rows, widthMode)
    ),
    sendMessage: (sessionId: string, msg: Parameters<typeof sendMessage>[1]) => (
      contextRuntimeRef.current.sendMessage(sessionId, msg)
    ),
    sendInput: (sessionId: string, data: string) => contextRuntimeRef.current.sendInput(sessionId, data),
    sendImagePaste: (...args: Parameters<typeof sendImagePaste>) => (
      contextRuntimeRef.current.sendImagePaste(...args)
    ),
    sendFileAttach: (...args: Parameters<typeof sendFileAttach>) => (
      contextRuntimeRef.current.sendFileAttach(...args)
    ),
    requestRemoteScreenshot: (
      sessionId: string,
      onProgress?: Parameters<typeof requestRemoteScreenshot>[1],
      request?: Parameters<typeof requestRemoteScreenshot>[2],
    ) => contextRuntimeRef.current.requestRemoteScreenshot(sessionId, onProgress, request),
    requestRemoteWindowTargets: (
      sessionId: string,
    ) => (
      contextRuntimeRef.current.requestRemoteWindowTargets(sessionId)
    ),
    requestRemoteWindowStreamStart: (...args: Parameters<typeof requestRemoteWindowStreamStart>) => (
      contextRuntimeRef.current.requestRemoteWindowStreamStart(...args)
    ),
    updateRemoteWindowStreamQuality: (...args: Parameters<typeof updateRemoteWindowStreamQuality>) => (
      contextRuntimeRef.current.updateRemoteWindowStreamQuality(...args)
    ),
    setRemoteWindowBrowserUserAgent: (...args: Parameters<typeof setRemoteWindowBrowserUserAgent>) => (
      contextRuntimeRef.current.setRemoteWindowBrowserUserAgent(...args)
    ),
    updateRemoteWindowFocus: (...args: Parameters<typeof updateRemoteWindowFocus>) => (
      contextRuntimeRef.current.updateRemoteWindowFocus(...args)
    ),
    stopRemoteWindowStream: (sessionId: string, streamId: string) => (
      contextRuntimeRef.current.stopRemoteWindowStream(sessionId, streamId)
    ),
    closeRemoteWindowStream: (sessionId: string, streamId: string, targetId: string) => (
      contextRuntimeRef.current.closeRemoteWindowStream(sessionId, streamId, targetId)
    ),
    sendRemoteWindowInput: (...args: Parameters<typeof sendRemoteWindowInput>): string => (
      contextRuntimeRef.current.sendRemoteWindowInput(...args)
    ),
    resizeRemoteWindowTarget: (...args: Parameters<typeof resizeRemoteWindowTarget>) => (
      contextRuntimeRef.current.resizeRemoteWindowTarget(...args)
    ),
    updateSessionViewport: (
      sessionId: string,
      visibleRange: Parameters<typeof updateSessionViewport>[1],
    ) => contextRuntimeRef.current.updateSessionViewport(sessionId, visibleRange),
    requestScheduleList: (sessionId: string) => contextRuntimeRef.current.requestScheduleList(sessionId),
    manageTmuxSessionsOnOpenTransport: (
      sessionId: string,
      message: Parameters<typeof manageTmuxSessionsOnOpenTransport>[1],
    ) => contextRuntimeRef.current.manageTmuxSessionsOnOpenTransport(sessionId, message),
    queryTerminalSessionCatalogOnOpenTransport: (
      sessionId: string,
      message: Parameters<typeof manageTmuxSessionsOnOpenTransport>[1],
    ) => contextRuntimeRef.current.queryTerminalSessionCatalogOnOpenTransport(sessionId, message),
    upsertScheduleJob: (sessionId: string, job: Parameters<typeof upsertScheduleJob>[1]) => (
      contextRuntimeRef.current.upsertScheduleJob(sessionId, job)
    ),
    deleteScheduleJob: (sessionId: string, jobId: string) => contextRuntimeRef.current.deleteScheduleJob(sessionId, jobId),
    toggleScheduleJob: (sessionId: string, jobId: string, enabled: boolean) => (
      contextRuntimeRef.current.toggleScheduleJob(sessionId, jobId, enabled)
    ),
    runScheduleJobNow: (sessionId: string, jobId: string) => contextRuntimeRef.current.runScheduleJobNow(sessionId, jobId),
    getSessionScheduleState: (sessionId: string) => contextRuntimeRef.current.getSessionScheduleState(sessionId),
    getActiveSession: () => contextRuntimeRef.current.getActiveSession(),
    getSession: (id: string) => contextRuntimeRef.current.getSession(id),
    getSessionRenderBufferSnapshot: (sessionId: string) => contextRuntimeRef.current.getSessionRenderBufferSnapshot(sessionId),
    getSessionBufferStore: () => contextRuntimeRef.current.getSessionBufferStore(),
    getSessionRenderBufferStore: () => contextRuntimeRef.current.getSessionRenderBufferStore(),
    getSessionHeadStore: () => contextRuntimeRef.current.getSessionHeadStore(),
    onFileTransferMessage: (handler: (msg: any) => void) => {
      return fileTransferMessageRuntimeRef.current.subscribe(handler);
    },
    getPendingAttachmentCount: () => attachmentStoreRef.current.getPendingCount(),
    getPendingAttachments: () => attachmentStoreRef.current.getAll(),
    queryAttachmentHistory: () => {
      return contextRuntimeRef.current.queryAttachmentHistory();
    },
    fetchAttachmentAsset: (attachmentId: string, asset: 'preview' | 'original') => {
      return contextRuntimeRef.current.fetchAttachmentAsset(attachmentId, asset);
    },
    onRemoteWindowMessage: (handler: (msg: RemoteWindowControlMessage) => void) => {
      return remoteWindowMessageRuntimeRef.current.subscribe(handler);
    },
    onRemoteWindowInputOutcome: (handler: (outcome: RemoteWindowInputDeliveryOutcomeV1) => void) => {
      return remoteWindowMessageRuntimeRef.current.subscribeInputOutcome(handler);
    },
    sendMessageRaw: (sessionId: string, msg: unknown) => contextRuntimeRef.current.sendMessageRaw(sessionId, msg),
    sendTargetHeartbeat: () => contextRuntimeRef.current.sendTargetHeartbeat(),
  }), [fileTransferMessageRuntimeRef, remoteWindowMessageRuntimeRef, transportRuntimeStoreRef, sessionHeartbeatStoreRef]);

  const [virtualMicSnapshot, setVirtualMicSnapshot] = useState(() => virtualMicControllerRef.current.getSnapshot());
  useEffect(() => {
    return virtualMicControllerRef.current.subscribe(setVirtualMicSnapshot);
  }, [virtualMicControllerRef]);

  const sendVirtualMicTargetFrame = useMemo(() => {
    return (frame: Parameters<Parameters<typeof virtualMicControllerRef.current.toggle>[0]>[0]) => {
      const activeId = stateRef.current.activeSessionId;
      if (!activeId) return false;
      const socket = getSessionTargetTerminalTransport(transportRuntimeStoreRef.current, activeId);
      if (!socket || socket.readyState !== WebSocket.OPEN) return false;
      try {
        socket.send(JSON.stringify(frame));
        return true;
      } catch {
        return false;
      }
    };
  }, [transportRuntimeStoreRef, virtualMicControllerRef]);

  const toggleVirtualMic = useMemo(() => {
    return async () => {
      await virtualMicControllerRef.current.toggle(sendVirtualMicTargetFrame);
    };
  }, [sendVirtualMicTargetFrame, virtualMicControllerRef]);

  const startVirtualMicPtt = useMemo(() => {
    return async (pttKey: VirtualMicPttKey) => {
      await virtualMicControllerRef.current.startPtt(sendVirtualMicTargetFrame, pttKey);
    };
  }, [sendVirtualMicTargetFrame, virtualMicControllerRef]);

  const stopVirtualMicPtt = useMemo(() => {
    return async () => {
      await virtualMicControllerRef.current.stopPtt(sendVirtualMicTargetFrame);
    };
  }, [sendVirtualMicTargetFrame, virtualMicControllerRef]);

  const sessionsListRef = useRef(state.sessions);
  sessionsListRef.current = state.sessions;

  useEffect(() => {
    registerSharedTmuxControlExecutor(async (target, message) => {
      const wantedKey = buildTransportTargetKey(target);
      const candidates = sessionsListRef.current.filter((session) => (
        session.state !== 'closed'
        && buildTransportTargetKey(session) === wantedKey
      ));
      for (const candidate of candidates) {
        const result = await contextRuntimeRef.current.queryTerminalSessionCatalogOnOpenTransport(
          candidate.id,
          message,
        );
        if (result) {
          return result;
        }
      }
      return null;
    });
    return () => {
      registerSharedTmuxControlExecutor(null);
    };
  }, []);

  const value: SessionContextValue = buildSessionContextValueRuntime({
    state,
    scheduleStates: assembledScheduleStates,
    ...stableFacade,
    virtualMicSnapshot,
    toggleVirtualMic,
    startVirtualMicPtt,
    stopVirtualMicPtt,
  });

  return React.createElement(SessionContext.Provider, { value }, children);
}

export function useSession(): SessionContextValue {
  const context = useContext(SessionContext);
  if (!context) {
    throw new Error('useSession must be used within SessionProvider');
  }
  return context;
}

export { SESSION_STATUS_EVENT };
