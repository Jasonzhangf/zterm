// @policy-pep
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
  type SessionContextValue,
  type SessionProviderProps,
  sessionReducer,
} from './session-context-core';
export { shouldReconnectActivatedSession } from './session-transport-open-helpers';

import { sessionStatusSignalChannel, type SessionStatusSignalPayload } from '@zterm/shared';
export const subscribeSessionStatusSignal = (listener: (payload: SessionStatusSignalPayload) => void) => sessionStatusSignalChannel.subscribe(listener);

type StableSessionFacade = Omit<
  SessionContextValue,
  'state' | 'scheduleStates' | 'virtualMicSnapshot' | 'toggleVirtualMic' | 'startVirtualMicPtt' | 'stopVirtualMicPtt'
>;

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
    refs,
  } = useSessionProviderRuntime({
    appForegroundActive,
    bridgeSettings,
    wsUrl,
  });
  const {
    virtualMicControllerRef,
    transportRuntimeStoreRef,
    remoteWindowMessageRuntimeRef,
    sessionHeartbeatStoreRef,
    fileTransferMessageRuntimeRef,
    attachmentStoreRef,
    attachmentFetchRuntimeRef,
  } = refs;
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
    requestRemoteClipboardText,
    requestRemoteWindowTargets,
    requestRemoteWindowStreamStart,
    updateRemoteWindowStreamQuality,
    setRemoteWindowBrowserUserAgent,
    updateRemoteWindowFocus,
    stopRemoteWindowStream,
    closeRemoteWindowStream,
    launchRemoteWindowTarget,
    unlockRemoteWindowHost,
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
    refs,
  });

  const contextRuntime = {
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
    requestRemoteClipboardText,
    requestRemoteWindowTargets,
    requestRemoteWindowStreamStart,
    updateRemoteWindowStreamQuality,
    setRemoteWindowBrowserUserAgent,
    updateRemoteWindowFocus,
    stopRemoteWindowStream,
    closeRemoteWindowStream,
    launchRemoteWindowTarget,
    unlockRemoteWindowHost,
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
  const contextRuntimeRef = useRef(contextRuntime);
  contextRuntimeRef.current = contextRuntime;

  const stableFacade = useMemo<StableSessionFacade>(() => {
    const runtime = contextRuntimeRef.current as unknown as Record<string, unknown>;
    const forwarded: Record<string, (...args: unknown[]) => unknown> = {};
    for (const key of Object.keys(runtime)) {
      if (typeof runtime[key] !== 'function') {
        continue;
      }
      forwarded[key] = (...args: unknown[]) => {
        const latest = (contextRuntimeRef.current as unknown as Record<string, unknown>)[key];
        return typeof latest === 'function' ? (latest as (...rest: unknown[]) => unknown)(...args) : undefined;
      };
    }
    return {
      ...forwarded,
      isSessionTransportRouteCompatible: (sessionId: string, host: Parameters<typeof createSession>[0]) => (
        isSessionTransportRouteCompatible(transportRuntimeStoreRef.current, sessionId, host)
      ),
      prepareSessionTransportRoute: (host: Parameters<typeof createSession>[0]) => retireIncompatibleTargetTransport(
        transportRuntimeStoreRef.current, host,
        (targetKey) => sessionHeartbeatStoreRef.current.deleteSession(buildTargetTransportHeartbeatKey(targetKey)),
      ),
      onFileTransferMessage: (handler: (msg: any) => void) => fileTransferMessageRuntimeRef.current.subscribe(handler),
      onRemoteWindowMessage: (handler: (msg: RemoteWindowControlMessage) => void) => (
        remoteWindowMessageRuntimeRef.current.subscribe(handler)
      ),
      onRemoteWindowInputOutcome: (handler: (outcome: RemoteWindowInputDeliveryOutcomeV1) => void) => (
        remoteWindowMessageRuntimeRef.current.subscribeInputOutcome(handler)
      ),
    } as unknown as StableSessionFacade;
  }, [fileTransferMessageRuntimeRef, remoteWindowMessageRuntimeRef, transportRuntimeStoreRef, sessionHeartbeatStoreRef]);

  const [virtualMicSnapshot, setVirtualMicSnapshot] = useState(() => virtualMicControllerRef.current.getSnapshot());
  useEffect(() => {
    return virtualMicControllerRef.current.subscribe(setVirtualMicSnapshot);
  }, [virtualMicControllerRef]);

  const sendVirtualMicTargetFrame = useMemo(() => {
    return (frame: Parameters<Parameters<typeof virtualMicControllerRef.current.toggle>[0]>[0]) => {
const activeId = stateRef.current.activeSessionId;
if ((!activeId)) return false;
{
  const socket = getSessionTargetTerminalTransport(transportRuntimeStoreRef.current, activeId);
    if ((!socket || socket.readyState !== WebSocket.OPEN)) return false;
  try {
          socket.send(JSON.stringify(frame));
          return true;
        } catch {
          return false;
        }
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
                if ((result)) {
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
if ((!context)) throw new Error('useSession must be used within SessionProvider');
return context;
}

