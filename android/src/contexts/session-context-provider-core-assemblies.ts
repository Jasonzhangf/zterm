// @policy-table
import { useCallback, useEffect, useMemo, useRef } from "react";
import { runtimeDebug } from "../lib/runtime-debug";
import { resolveTerminalRefreshCadence } from "../lib/mobile-config";
import { resolveSessionRuntimeTransportCadenceInput } from "../lib/session-runtime-cadence";
import { getSessionTransportResource } from "../lib/session-transport-runtime";
import {
  createSessionInfraFacadeRuntime,
} from "./session-context-infra-facade-runtime";
import {
  mergeHostWithLatestProjection,
} from "../lib/home-connection-projection";
import {
  createSessionTransportOrchestrationRuntime,
} from "./session-context-transport-orchestration-runtime";
import {
  reduceSessionAction,
} from "./session-context-core";
import {
  createSessionMessageAssemblies,
  type SessionMessageAssembliesResult,
} from "./session-context-message-assemblies";
import {
  settleSessionTmuxTargetRequestRuntime,
} from './session-context-tmux-management-runtime';
import type {
  SessionProviderAssembliesSharedOptions,
  SessionProviderCoreAssembliesResult,
} from "./session-context-provider-assembly-types";
import {
  isRemoteWindowControlMessage,
} from "../lib/remote-window-message-runtime";
import { isFileTransferMessage } from "../lib/file-transfer-message-runtime";
import type { ServerMessage } from "../lib/types";
import type {
  AttachmentAssetDataPayload,
  AttachmentHistoryPayload,
  PendingAttachmentsPayload,
  SessionActivity,
  VirtualMicStatePayload,
} from '@zterm/shared/protocol';
import { createSessionActivityNotifier } from '../lib/session-activity-notify';
import { persistDeliveredAttachmentToDownloadDir } from '../lib/session-attachment-fetch-runtime';
import { rememberRelayHostConnection } from '../lib/relay-host-recent-connection';
import { sendAndroidConnectionCommand } from '../plugins/AndroidConnectionServicePlugin';



// Stopgap: 0.1.3.2678 was killing the mux handshake at the 4s mark even when
// the daemon snapshot had already reported mux-ready and a healthy channel
// (live target daemon produces ~2-3s hello/mux-ready/channel-opened). The
// old 4s window turned every channel open into a "terminal mux channel open
// timeout" -> target failure -> 4s reconnect loop. Raise both budgets so the
// adapter has time to project the native snapshot, and so a slow but healthy
// open path never tears down the physical transport. Once the long-term
// native snapshot projection fix lands in 0.1.3.2685+ these can drop back to
// the production values, but they must remain higher than the original
// bound for at least one cycle.
const SESSION_HANDSHAKE_TIMEOUT_MS = 15000;
const SESSION_TERMINAL_READY_TIMEOUT_MS = 20000;
const ACTIVE_TRANSPORT_STALE_ACTIVITY_MS = 2500;
const DEFAULT_TERMINAL_SESSION_VIEWPORT = {
  cols: 80,
  rows: 24,
} as const;

export function useSessionProviderCoreAssemblies(
  options: SessionProviderAssembliesSharedOptions,
): SessionProviderCoreAssembliesResult {
  const {
    sessionDebugMetricsStoreRef,
    transportRuntimeStoreRef,
    sessionBufferStoreRef,
    sessionRenderGateRef,
    sessionHeadStoreRef,
    sessionHeartbeatStoreRef,
    targetNetworkProbeRuntimeRef,
    sessionReconnectStoreRef,
    handshakeTimeoutsRef,
    sessionVisibleRangeRef,
    sessionRevisionResetRef,
    sessionTailRefreshStoreRef,
    lastConnectedBaselineAtRef,
    connectedBaselineBurstGuardRef,
    lastHeadRequestAtRef,
    bufferFrameAssemblyRef,
    sessionPullStateRef,
    sessionAttachTokensRef,
    pendingSessionTransportOpenIntentsRef,
    tmuxTargetRequestsRef,
    activeBodySubscriptionSuppressedRef,
    fileTransferMessageRuntimeRef,
    imagePasteWaiterRuntimeRef,
    remoteWindowMessageRuntimeRef,
    remoteWindowReceiverRuntimeRef,
    handleSocketConnectedBaselineRef,
    finalizeSocketFailureBaselineRef,
    handleSocketServerMessageRef,
    attachmentStoreRef,
    attachmentFetchRuntimeRef,
    virtualMicControllerRef,
  } = options.refs;

  const sessionActivityNotifierRef = useRef(createSessionActivityNotifier({
    resolveTarget: (sessionName) => {
const session = options.stateRef.current.sessions.find((candidate) => (
        candidate.sessionName === sessionName && candidate.state !== 'closed'
      ));
return (!session) ? (() => {
        return null;
      })() : (() => {
const resource = getSessionTransportResource(transportRuntimeStoreRef.current, session.id);
return (!resource.targetKey || !resource.channel?.channelId) ? (() => {
        return null;
      })() : (() => {
return {
        targetKey: resource.targetKey,
        channelId: resource.channel.channelId,
      };
})();
})();
},
    pulseTarget: (target) => {
      void sendAndroidConnectionCommand({
        type: 'pulse-session-notification',
        targetKey: target.targetKey,
        channelId: target.channelId,
      }).catch((error) => {
        runtimeDebug('client.notification.session-pulse-error', {
          targetKey: target.targetKey,
          channelId: target.channelId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    },
  }));
  useEffect(() => () => {
    sessionActivityNotifierRef.current.dispose();
  }, []);

  const resolveSessionTerminalRefreshCadence = useCallback((sessionId?: string | null) => resolveTerminalRefreshCadence({
    runtimeTransport: sessionId
      ? resolveSessionRuntimeTransportCadenceInput({
          socket: getSessionTransportResource(transportRuntimeStoreRef.current, sessionId).socket,
          metrics: sessionDebugMetricsStoreRef.current.getMetrics(sessionId, null, false),
        })
      : null,
  }), [sessionDebugMetricsStoreRef, transportRuntimeStoreRef]);

  const sessionInfraRuntime = useMemo(() => createSessionInfraFacadeRuntime({
    stateRef: options.stateRef,
    dispatch: options.dispatch,
    reduceSessionAction,
    transportRuntimeStoreRef,
    sessionBufferStoreRef,
    sessionRenderGateRef,
    sessionHeadStoreRef,
    sessionDebugMetricsStoreRef,
    scheduleStatesRef: options.scheduleStatesRef,
    setScheduleStates: options.setScheduleStates,
    sessionAttachTokensRef,
    pendingSessionTransportOpenIntentsRef,
    activeBodySubscriptionSuppressedRef,
    reconnectStore: sessionReconnectStoreRef.current,
    tailRefreshStore: sessionTailRefreshStoreRef.current,
    bufferFrameAssemblyRef,
    sessionPullStateRef,
    heartbeatStore: sessionHeartbeatStoreRef.current,
    handshakeTimeoutsRef,
    sessionRevisionResetRef,
    lastHeadRequestAtRef,
    terminalCacheLines: options.terminalCacheLines,
    defaultRows: DEFAULT_TERMINAL_SESSION_VIEWPORT.rows,
    bridgeSettings: options.bridgeSettings,
    wsUrl: options.wsUrl,
    staleActivityMs: ACTIVE_TRANSPORT_STALE_ACTIVITY_MS,
    runtimeDebug,
    networkIdentity: options.networkIdentity,
    isTargetTransportProbePending: (targetKey, socket) => (
      targetNetworkProbeRuntimeRef.current.hasPendingForegroundProbe(targetKey, socket)
    ),
  }), [options.bridgeSettings, options.dispatch, options.scheduleStatesRef, options.setScheduleStates, options.stateRef, options.terminalCacheLines, options.wsUrl, options.networkIdentity, targetNetworkProbeRuntimeRef]);

  const {
    readTargetTransportRuntimes,
    readTargetTransportRuntime,
    readTargetTerminalSocket,
    readSessionBufferSnapshot,
    updateSessionSync,
    setActiveSessionSync,
    setLiveSessionIdsSync,
    setActiveBodySubscriptionSuppressedSync,
    reconcilePhysicalBodySubscriptions,
    createSessionSync,
    deleteSessionSync,
    moveSessionSync,
    setSessionTitleSync,
    incrementConnectedSync,
    readSessionTransportResource,
    readSessionTransportSocket,
    readSessionTraversalDiagnostics,
    readSessionTransportHost,
    readSessionTransportRuntime,
    readSessionTargetRuntime,
    readSessionTargetKey,
    readSessionTargetControlSocket,
    readSessionTargetTerminalSocket,
    readSessionTargetTerminalMuxReady,
    readSessionTerminalChannel,
    readSessionIdForTerminalChannel,
    readTargetSessionIdForTerminalChannel,
    readOpeningSessionTerminalChannelsForTarget,
    readOpeningTerminalChannelsForTarget,
    readSessionRequestedTerminalGeometry,
    writeSessionTransportHost,
    writeSessionTransportSocket,
    writeSessionTargetControlSocket,
    writeSessionTargetTerminalSocket,
    writeSessionTargetTerminalMuxReady,
    writeTargetTerminalSocket,
    writeTargetTerminalMuxReady,
    ensureSessionTerminalChannel,
    writeSessionTerminalChannelName,
    writeSessionTerminalChannelState,
    writeSessionRequestedTerminalGeometry,
    moveSessionTransportSocketAside,
    clearSessionTransportRuntime,
    drainSessionSupersededSockets,
    readSessionTransportToken,
    writeSessionTransportToken,
    isSessionTransportActive,
    shouldAcceptSessionLiveBuffer,
    hasPendingSessionTransportOpen,
    isPendingSessionTransportOpenStale,
    isReconnectInFlight,
    resolveSessionCacheLines,
    getSessionRenderBufferSnapshot,
    getSessionBufferStore,
    getSessionRenderBufferStore,
    getSessionHeadStore,
    recordSessionRx,
    recordSessionRxBytesOnly,
    scheduleSessionRenderCommit,
    markPendingInputTailRefresh,
    clearSessionPullState,
    settleSessionPullState,
    resetSessionTransportPullBookkeeping,
    isSessionTransportActivityStale,
    sendSocketPayload,
    openDaemonTargetTransportSocket,
    applyTransportDiagnostics,
    flushRuntimeDebugLogs,
    setScheduleStateForSession,
    clearHeartbeat,
    clearSessionHandshakeTimeout,
    setSessionHandshakeTimeout,
    clearTailRefreshRuntime,
    startSocketHeartbeat,
    daemonConnection,
  } = sessionInfraRuntime;

  // Start attachment fetch runtime when mux becomes ready.
  // The startup can be missed when the provider mounts before an active session
  // exists or before the mux channel is ready, so retry on a short interval until
  // the fetch runtime is actually started (and only start it once).
  const attachmentFetchStartedRef = useRef(false);
  useEffect(() => {
return (attachmentFetchStartedRef.current) ? (() => { return; })() : (!attachmentFetchRuntimeRef.current) ? (() => { return; })() : (() => {
const tryStartFetchRuntime = () => {
return (attachmentFetchStartedRef.current) ? (() => { return true; })() : (() => {
const activeSessionId = options.stateRef.current.activeSessionId;
return (!activeSessionId) ? (() => { return false; })() : (!readSessionTargetTerminalMuxReady(activeSessionId)) ? (() => { return false; })() : (() => {
const targetSocket = readSessionTargetTerminalSocket(activeSessionId);
return (!targetSocket) ? (() => { return false; })() : (() => {
attachmentFetchRuntimeRef.current!.start({
        sendMuxTargetMessage: (msg) => {
const currentActiveId = options.stateRef.current.activeSessionId;
return (!currentActiveId) ? (() => { return false; })() : (() => {
const currentSocket = readSessionTargetTerminalSocket(currentActiveId);
return (!currentSocket || currentSocket.readyState !== WebSocket.OPEN) ? (() => { return false; })() : (() => {
try {
            currentSocket.send(JSON.stringify(msg));
            return true;
          } catch {
            return false;
          }
})();
})();
},
        readMuxReady: () => {
const currentActiveId = options.stateRef.current.activeSessionId;
return (!currentActiveId) ? (() => { return false; })() : (() => {
return readSessionTargetTerminalMuxReady(currentActiveId);
})();
},
      });
attachmentFetchStartedRef.current = true;
return true;
})();
})();
})();
};
return (tryStartFetchRuntime()) ? (() => { return undefined; })() : (() => {
const retryTimer = setInterval(() => {
      ((tryStartFetchRuntime()) ? (() => {
        clearInterval(retryTimer);
      })() : undefined);
    }, 2000);
return () => clearInterval(retryTimer);
})();
})();
}, [options.stateRef, readSessionTargetTerminalMuxReady, readSessionTargetTerminalSocket]);


  const {
    cleanupControlSocket,
    clearReconnectForSession,
    cleanupSocket,
    scheduleReconnect,
    queueConnectTransportOpenIntent,
    notifyTargetNetworkSignal,
    reportTargetNetworkProbeError,
    sendTerminalResize,
  } = useMemo(() => createSessionTransportOrchestrationRuntime({
    stateRef: options.stateRef,
    readSessionBufferSnapshot,
    readTargetTransportRuntimes,
    readTargetTransportRuntime,
    readTargetTerminalSocket,
    runtimeDebug,
    clientDeviceId: options.bridgeSettings.traversalRelay?.deviceId?.trim() || undefined,
    sessionHandshakeTimeoutMs: SESSION_HANDSHAKE_TIMEOUT_MS,
    sessionTerminalReadyTimeoutMs: SESSION_TERMINAL_READY_TIMEOUT_MS,
    onSessionTransportTeardown: (sessionId, reason) => {
      remoteWindowMessageRuntimeRef.current?.teardownTransport(sessionId, reason);
      remoteWindowReceiverRuntimeRef.current?.abortPendingSetups?.(reason, sessionId);
    },
    refreshHostForReconnect: options.latestSessionHostsRef
      ? (host) => mergeHostWithLatestProjection(host, options.latestSessionHostsRef?.current || [])
      : undefined,
    refs: {
      pendingSessionTransportOpenIntentsRef,
      tmuxTargetRequestsRef,
      reconnectStore: sessionReconnectStoreRef.current,
      heartbeatStore: sessionHeartbeatStoreRef.current,
      targetNetworkProbeRuntime: targetNetworkProbeRuntimeRef.current,
      sessionDebugMetricsStoreRef,
      handleSocketServerMessageRef,
      handleSocketConnectedBaselineRef,
      finalizeSocketFailureBaselineRef,
    },
    readSessionTargetControlSocket,
    readSessionTargetTerminalSocket,
    readSessionTargetTerminalMuxReady,
    readSessionTargetRuntime,
    readSessionTargetKey,
    readSessionTerminalChannel,
    readSessionIdForTerminalChannel,
    readTargetSessionIdForTerminalChannel,
    readOpeningSessionTerminalChannelsForTarget,
    readOpeningTerminalChannelsForTarget,
    readSessionTransportSocket,
    readSessionTransportResource,
    readSessionTransportToken,
    readSessionTransportHost,
    writeSessionTransportToken,
    writeSessionTargetControlSocket,
    writeSessionTargetTerminalSocket,
    writeSessionTargetTerminalMuxReady,
    writeTargetTerminalSocket,
    writeTargetTerminalMuxReady,
    writeSessionTransportSocket,
    writeSessionTransportHost,
    ensureSessionTerminalChannel,
    writeSessionTerminalChannelState,
    moveSessionTransportSocketAside,
    drainSessionSupersededSockets,
    updateSessionSync,
    clearHeartbeat,
    clearSessionHandshakeTimeout,
    setSessionHandshakeTimeout,
    clearTailRefreshRuntime,
    clearSessionPullState,
    sendSocketPayload,
    openDaemonTargetTransportSocket,
    applyTransportDiagnostics,
    recordSessionRx,
    recordControlTransportRxBytes: recordSessionRxBytesOnly,
    flushRuntimeDebugLogs,
    startSocketHeartbeat,
    setScheduleStateForSession,
    writeSessionRequestedTerminalGeometry,
    onMuxReadyCapabilities: (caps) => {
      virtualMicControllerRef.current.setCapabilities(caps.virtualMic);
    },
    handleTargetMuxMessage: (payload, ws) => {
return (payload.message.type === 'attachment-asset-data') ? (() => {
        const dataPayload = payload.message.payload as AttachmentAssetDataPayload;
        // Decode base64 data and store
        const binaryStr = atob(dataPayload.dataBase64);
        const binaryLen = binaryStr.length;
        const bytes = new Uint8Array(binaryLen);
        for (let i = 0; i < binaryLen; i++) bytes[i] = binaryStr.charCodeAt(i);
        const blob = new Blob([bytes], { type: dataPayload.mimeType });

        const entryBefore = attachmentStoreRef.current.get(dataPayload.attachmentId);
        ((dataPayload.asset === 'preview') ? (() => {
          attachmentStoreRef.current.markPreviewReady(dataPayload.attachmentId, blob);
        })() : (() => {
          attachmentStoreRef.current.markOriginalReady(dataPayload.attachmentId, blob);
        })());
        // Auto-save delivered images and files to Android Download/zterm/<fileName>.
        const isFullPayload =
          dataPayload.asset === 'original'
          || (
            dataPayload.asset === 'preview'
            && entryBefore?.origin !== 'history'
            && (entryBefore?.originalSize ?? 0) <= (entryBefore?.previewSize ?? 0)
          );
        ((isFullPayload && entryBefore?.origin !== 'history') ? (() => {
          void persistDeliveredAttachmentToDownloadDir({
            attachmentId: dataPayload.attachmentId,
            fileName: entryBefore?.fileName || `${dataPayload.attachmentId}.bin`,
            dataBase64: dataPayload.dataBase64,
          });
        })() : undefined);
        // Ack the received asset over the mux channel so the daemon can
        // resolve the delivery instead of leaving it pending forever.
        attachmentFetchRuntimeRef.current.onAssetDataReceived(
          dataPayload.attachmentId,
          dataPayload.asset,
          dataPayload.sha256,
        );
        return true;
      })() : (payload.message.type === 'session-activity') ? (() => {
        const activities = (payload.message.payload as { activities: SessionActivity[] }).activities || [];
        for (const activity of activities) {
          sessionActivityNotifierRef.current.handleActivity(activity);
        }
        return true;
      })() : (payload.message.type === 'attachment-history') ? (() => {
        attachmentFetchRuntimeRef.current.processAttachmentHistoryPayload(payload.message.payload as AttachmentHistoryPayload);
        return true;
      })() : (payload.message.type === 'pending-attachments') ? (() => {
        const pendingPayload = payload.message.payload as PendingAttachmentsPayload;
        attachmentFetchRuntimeRef.current.processPendingAttachmentsResponse(pendingPayload);
        return true;
      })() : (payload.message.type === 'virtual-mic-state') ? (() => {
        virtualMicControllerRef.current.handleServerState(payload.message.payload as VirtualMicStatePayload);
        return true;
      })() : (() => {
const rawMsg = payload.message as ServerMessage;
return (isFileTransferMessage(rawMsg)) ? (() => {
        fileTransferMessageRuntimeRef.current.dispatch(rawMsg);
        return true;
      })() : (imagePasteWaiterRuntimeRef.current.handleTargetReceipt(ws, payload.message)) ? (() => { return true; })() : (isRemoteWindowControlMessage(rawMsg)) ? (() => {
        remoteWindowMessageRuntimeRef.current.dispatch(rawMsg, ws);
        return true;
      })() : ((rawMsg as { type?: string }).type === 'remote-audio-data') ? (() => {
        const audio = (rawMsg as { payload?: unknown }).payload as { dataBase64?: string; sampleRate?: number };
        ((audio?.dataBase64) ? (() => {
          void import('@zterm/shared').then(({ RemoteAudioPlaybackController, readAutoRemoteAudioEnabled }) => {
            const win = window as unknown as { __ztermRemoteAudioPlayer?: InstanceType<typeof RemoteAudioPlaybackController> };
            return (!readAutoRemoteAudioEnabled()) ? (() => {
              win.__ztermRemoteAudioPlayer?.dispose();
              win.__ztermRemoteAudioPlayer = undefined;
              return;
            })() : (() => {
              ((!win.__ztermRemoteAudioPlayer) ? (() => {
                win.__ztermRemoteAudioPlayer = new RemoteAudioPlaybackController();
              })() : undefined);
              win.__ztermRemoteAudioPlayer.pushPcm16Base64(audio.dataBase64!, audio.sampleRate || 24000);
            })();
          });
        })() : undefined);
        return true;
      })() : (() => {
return settleSessionTmuxTargetRequestRuntime({
        pendingRequestsRef: tmuxTargetRequestsRef,
        requestId: payload.requestId,
        message: payload.message,
        runtimeDebug,
      }) ?? false;
})();
})();
},
    readRequestedTerminalGeometry: (sessionId: string) => {
const requestedGeometry = readSessionRequestedTerminalGeometry(sessionId);
return (options.bridgeSettings.terminalWidthMode === 'adaptive-phone'
        && requestedGeometry?.widthMode === 'adaptive-phone'
        && Number.isFinite(requestedGeometry.cols)) ? (() => {
        return requestedGeometry;
      })() : (() => {
return { widthMode: 'mirror-fixed' };
})();
},
  }), [
    applyTransportDiagnostics,
    openDaemonTargetTransportSocket,
    clearHeartbeat,
    clearSessionHandshakeTimeout,
    clearSessionPullState,
    clearTailRefreshRuntime,
    drainSessionSupersededSockets,
    flushRuntimeDebugLogs,
    moveSessionTransportSocketAside,
    options.bridgeSettings.terminalWidthMode,
    options.stateRef,
    readTargetTransportRuntime,
    readTargetTransportRuntimes,
    readTargetTerminalSocket,
    readSessionTargetControlSocket,
    readSessionTargetTerminalSocket,
    readSessionTargetTerminalMuxReady,
    readSessionIdForTerminalChannel,
    readTargetSessionIdForTerminalChannel,
    readSessionTerminalChannel,
    readOpeningSessionTerminalChannelsForTarget,
    readOpeningTerminalChannelsForTarget,
    readSessionTargetKey,
    readSessionRequestedTerminalGeometry,
    readSessionTargetRuntime,
    readSessionTransportHost,
    readSessionTransportResource,
    readSessionTransportSocket,
    readSessionTransportToken,
    recordSessionRxBytesOnly,
    sendSocketPayload,
    setScheduleStateForSession,
    setSessionHandshakeTimeout,
    startSocketHeartbeat,
    updateSessionSync,
    ensureSessionTerminalChannel,
    writeSessionTargetControlSocket,
    writeSessionTargetTerminalSocket,
    writeSessionTargetTerminalMuxReady,
    writeTargetTerminalMuxReady,
    writeTargetTerminalSocket,
    writeSessionTerminalChannelState,
    writeSessionRequestedTerminalGeometry,
    writeSessionTransportSocket,
    writeSessionTransportHost,
    writeSessionTransportToken,
  ]);

  const sessionMessageRuntime: SessionMessageAssembliesResult = useMemo(() => createSessionMessageAssemblies({
    stateRef: options.stateRef,
    scheduleStatesRef: options.scheduleStatesRef,
    sessionVisibleRangeRef,
    sessionPullStateRef,
    sessionRevisionResetRef,
    sessionBufferStoreRef,
    sessionHeadStoreRef,
    sessionDebugMetricsStoreRef,
    tailRefreshStore: sessionTailRefreshStoreRef.current,
    lastHeadRequestAtRef,
    reconnectStore: sessionReconnectStoreRef.current,
    heartbeatStore: sessionHeartbeatStoreRef.current,
    lastConnectedBaselineAtRef,
    connectedBaselineBurstGuardRef,
    bufferFrameAssemblyRef,
    pendingSessionTransportOpenIntentsRef,
    fileTransferMessageRuntimeRef,
    imagePasteWaiterRuntimeRef,
    remoteWindowMessageRuntimeRef,
    readSessionTransportSocket,
    readSessionTransportResource,
    daemonConnection,
    readSessionBufferSnapshot,
    sendSocketPayload,
    clearSessionPullState,
    settleSessionPullState,
    scheduleSessionRenderCommit,
    isSessionTransportActive,
    shouldAcceptSessionLiveBuffer,
    resolveSessionCacheLines,
    resolveTerminalRefreshCadence: resolveSessionTerminalRefreshCadence,
    setScheduleStateForSession,
    setSessionTitleSync,
    updateSessionSync,
    writeSessionTransportToken,
    cleanupSocket,
    applyTransportDiagnostics,
    incrementConnectedSync,
    recordRelayHostConnection: (daemonHostId) => rememberRelayHostConnection(daemonHostId),
    handleAttachmentError: (message) => {
      for (const entry of attachmentStoreRef.current.getAll()) {
        ((entry.status === 'pending-preview' || entry.status === 'pending-original') ? (() => {
          attachmentStoreRef.current.markError(entry.attachmentId, message);
        })() : undefined);
      }
    },
  }), [
    applyTransportDiagnostics,
    cleanupSocket,
    clearSessionPullState,
    connectedBaselineBurstGuardRef,
    daemonConnection,
    fileTransferMessageRuntimeRef,
    imagePasteWaiterRuntimeRef,
    remoteWindowMessageRuntimeRef,
    attachmentStoreRef,
    incrementConnectedSync,
    isSessionTransportActive,
    lastConnectedBaselineAtRef,
    lastHeadRequestAtRef,
    sessionReconnectStoreRef,
    sessionHeartbeatStoreRef,
    bufferFrameAssemblyRef,
    options.scheduleStatesRef,
    options.stateRef,
    sessionTailRefreshStoreRef,
    pendingSessionTransportOpenIntentsRef,
    readSessionBufferSnapshot,
    readSessionTransportResource,
    readSessionTransportSocket,
    resolveSessionCacheLines,
    resolveSessionTerminalRefreshCadence,
    scheduleSessionRenderCommit,
    sendSocketPayload,
    sessionBufferStoreRef,
    sessionDebugMetricsStoreRef,
    sessionHeadStoreRef,
    sessionPullStateRef,
    sessionRevisionResetRef,
    sessionVisibleRangeRef,
    setScheduleStateForSession,
    settleSessionPullState,
    setSessionTitleSync,
    updateSessionSync,
    writeSessionTransportToken,
  ]);

  const {
    requestSessionBufferSync,
    requestSessionBufferHead,
    handleSocketServerMessage,
    handleSocketConnectedBaseline,
    finalizeSocketFailureBaseline,
  } = sessionMessageRuntime;
  handleSocketServerMessageRef.current = handleSocketServerMessage;
  handleSocketConnectedBaselineRef.current = handleSocketConnectedBaseline;
  finalizeSocketFailureBaselineRef.current = finalizeSocketFailureBaseline;
  // Reference attachment refs to prevent unused warnings
  // They are exposed via the ref objects and used by attachment UI components
  void attachmentStoreRef;
  void attachmentFetchRuntimeRef;

  return useMemo(() => ({
    getSessionRenderBufferSnapshot,
    getSessionBufferStore,
    getSessionRenderBufferStore,
    getSessionHeadStore,
    flushRuntimeDebugLogs,
    clearReconnectForSession,
    writeSessionTransportHost,
    writeSessionTerminalChannelName,
    writeSessionTransportToken,
    scheduleReconnect,
    readSessionBufferSnapshot,
    setActiveSessionSync,
    setLiveSessionIdsSync,
    setActiveBodySubscriptionSuppressedSync,
    reconcilePhysicalBodySubscriptions,
    createSessionSync,
    deleteSessionSync,
    moveSessionSync,
    updateSessionSync,
    setSessionTitleSync,
    isSessionTransportActive,
    shouldAcceptSessionLiveBuffer,
    hasPendingSessionTransportOpen,
    isPendingSessionTransportOpenStale,
    isReconnectInFlight,
    resolveSessionCacheLines,
    scheduleSessionRenderCommit,
    markPendingInputTailRefresh,
    resetSessionTransportPullBookkeeping,
    isSessionTransportActivityStale,
    sendSocketPayload,
    setScheduleStateForSession,
    clearSessionHandshakeTimeout,
    cleanupControlSocket,
    cleanupSocket,
    queueConnectTransportOpenIntent,
    notifyTargetNetworkSignal,
    reportTargetNetworkProbeError,
    sendTerminalResize,
    readTargetTransportRuntimes,
    readSessionTransportResource,
    readSessionTransportSocket,
    readSessionTraversalDiagnostics,
    readSessionTransportHost,
    readSessionTransportRuntime,
    readSessionTargetRuntime,
    readSessionTerminalChannel,
    readSessionTargetKey,
    readSessionRequestedTerminalGeometry,
    writeSessionRequestedTerminalGeometry,
    clearSessionTransportRuntime,
    requestSessionBufferSync,
    requestSessionBufferHead,
    resolveTerminalRefreshCadence: resolveSessionTerminalRefreshCadence,
    daemonConnection,
  }), [
    clearReconnectForSession,
    clearSessionHandshakeTimeout,
    cleanupControlSocket,
    cleanupSocket,
    createSessionSync,
    deleteSessionSync,
    flushRuntimeDebugLogs,
    getSessionBufferStore,
    getSessionHeadStore,
    getSessionRenderBufferSnapshot,
    getSessionRenderBufferStore,
    hasPendingSessionTransportOpen,
    isPendingSessionTransportOpenStale,
    isReconnectInFlight,
    isSessionTransportActive,
    shouldAcceptSessionLiveBuffer,
    isSessionTransportActivityStale,
    markPendingInputTailRefresh,
    moveSessionSync,
    queueConnectTransportOpenIntent,
    notifyTargetNetworkSignal,
    reportTargetNetworkProbeError,
    sendTerminalResize,
    readSessionBufferSnapshot,
    readTargetTransportRuntimes,
    readSessionTargetKey,
    readSessionTargetRuntime,
    readSessionTerminalChannel,
    readSessionTransportHost,
    readSessionTransportResource,
    readSessionTransportRuntime,
    readSessionTransportSocket,
    requestSessionBufferHead,
    requestSessionBufferSync,
    resetSessionTransportPullBookkeeping,
    resolveSessionCacheLines,
    resolveSessionTerminalRefreshCadence,
    scheduleReconnect,
    scheduleSessionRenderCommit,
    sendSocketPayload,
    setActiveSessionSync,
    setScheduleStateForSession,
    setSessionTitleSync,
    updateSessionSync,
    writeSessionTransportHost,
    writeSessionTerminalChannelName,
    writeSessionTransportToken,
    daemonConnection,
  ]);
}
