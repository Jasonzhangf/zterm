import { useEffect, useRef, useState } from 'react';
import type { SessionScheduleState } from '../lib/types';
import { createFileTransferMessageRuntime } from '../lib/file-transfer-message-runtime';
import {
  subscribeNativeForegroundResume,
  subscribeNativeNetworkChange,
} from '../lib/native-lifecycle-channel';
import { createRemoteScreenshotRuntime } from '../lib/remote-screenshot-runtime';
import { createRemoteWindowMessageRuntime } from '../lib/remote-window-message-runtime';
import { createRemoteWindowReceiverRuntime } from '../lib/remote-window-receiver-runtime';
import { createSessionDebugMetricsStore } from '../lib/session-debug-metrics-store';
import { createSessionHeartbeatStore } from '../lib/session-heartbeat-store';
import { createSessionReconnectStore } from '../lib/session-reconnect-store';
import { createSessionTailRefreshStore } from '../lib/session-tail-refresh-store';
import { createSessionTransportRuntimeStore } from '../lib/session-transport-runtime';
import { createSessionTargetNetworkProbeRuntime } from './session-context-target-network-probe-runtime';
import { createSessionBufferStore } from '../lib/session-buffer-store';
import { createSessionRenderGate } from '../lib/session-render-gate';
import { createSessionHeadStore } from '../lib/session-head-store';
import { runtimeDebug } from '../lib/runtime-debug';
import type { PendingSessionTransportOpenIntent } from './session-transport-open-helpers';
import type { SessionTmuxTargetRequestStore } from './session-context-tmux-management-runtime';
import type { SessionVisibleRangeState } from './session-visible-range-helpers';
import type { SessionPullStates } from '../lib/session-pull-state-helpers';
import type { RevisionResetExpectation } from './session-context-core';
import type { BufferFrameAssemblyResourceState } from './session-context-buffer-runtime';
import type {
  FinalizeSocketFailureBaselineFn,
  HandleSocketConnectedBaselineFn,
  HandleSocketServerMessageFn,
} from './session-context-provider-assembly-types';
import { createSessionAttachmentStore } from '../lib/session-attachment-store';
import { createSessionAttachmentFetchRuntime } from '../lib/session-attachment-fetch-runtime';
import { createImagePasteWaiterRuntime } from './session-context-transfer-runtime';
import {
  createVirtualMicClientController,
  type VirtualMicClientController,
} from '../lib/virtual-mic/virtual-mic-client';
import { buildDefaultDeviceId } from '../lib/traversal-relay-client';
import type { SessionAttachmentStore } from '../lib/session-attachment-store';
import type { SessionAttachmentFetchRuntime } from '../lib/session-attachment-fetch-runtime';

export function useSessionProviderRuntime(options: {
  appForegroundActive?: boolean;
  foregroundResumeEpoch?: number;
  bridgeSettings?: import('@zterm/shared').BridgeSettings;
  wsUrl?: string;
}) {
  const { bridgeSettings, wsUrl } = options;
  // wsUrl is accepted for interface compatibility; attachment assets are now
  // transferred over the mux channel, so no HTTP base URL is derived here.
  void wsUrl;

  const [scheduleStates, setScheduleStates] = useState<Record<string, SessionScheduleState>>({});
  const sessionDebugMetricsStoreRef = useRef(createSessionDebugMetricsStore());
  const transportRuntimeStoreRef = useRef(createSessionTransportRuntimeStore());
  const sessionBufferStoreRef = useRef(createSessionBufferStore());
  const sessionHeadStoreRef = useRef(createSessionHeadStore());
  const sessionRenderGateRef = useRef(createSessionRenderGate({
    liveBufferStore: sessionBufferStoreRef.current,
    liveHeadStore: sessionHeadStoreRef.current,
    recordSessionRenderCommit: (sessionId: string) => {
      sessionDebugMetricsStoreRef.current.recordRenderCommit(sessionId);
    },
    runtimeDebug,
  }));
  const sessionHeartbeatStoreRef = useRef(createSessionHeartbeatStore());
  const sessionReconnectStoreRef = useRef(createSessionReconnectStore());
  const targetNetworkProbeRuntimeRef = useRef(createSessionTargetNetworkProbeRuntime({
    probeTimeoutMs: 600,
    now: Date.now,
  }));
  const handshakeTimeoutsRef = useRef<Map<string, number>>(new Map());
  const sessionVisibleRangeRef = useRef<Map<string, SessionVisibleRangeState>>(new Map());
  const lastActivatedSessionIdRef = useRef<string | null>(null);
  const lastActiveReentryAtRef = useRef<Map<string, number>>(new Map());
  const lastConnectedBaselineAtRef = useRef<Map<string, number>>(new Map());
  const connectedBaselineBurstGuardRef = useRef<Set<string>>(new Set());
  const sessionRevisionResetRef = useRef<Map<string, RevisionResetExpectation>>(new Map());
  const sessionTailRefreshStoreRef = useRef(createSessionTailRefreshStore());
  const lastHeadRequestAtRef = useRef<Map<string, number>>(new Map());
  const bufferFrameAssemblyRef = useRef<Map<string, BufferFrameAssemblyResourceState>>(new Map());
  const sessionPullStateRef = useRef<Map<string, SessionPullStates>>(new Map());
  const sessionAttachTokensRef = useRef<Map<string, string>>(new Map());
  const pendingSessionTransportOpenIntentsRef = useRef<Map<string, PendingSessionTransportOpenIntent>>(new Map());
  const tmuxTargetRequestsRef = useRef<SessionTmuxTargetRequestStore>(new Map());
  const activeBodySubscriptionSuppressedRef = useRef(false);
  const remoteScreenshotRuntimeRef = useRef(createRemoteScreenshotRuntime());
  const remoteWindowReceiverRuntimeRef = useRef(createRemoteWindowReceiverRuntime({
    onConnectionLost: ({ streamId, reason }) => {
      remoteWindowReceiverRuntimeRef.current.stopStream(streamId);
      remoteWindowMessageRuntimeRef.current?.dispatch({
        type: 'remote-window-stream-status',
        payload: {
          streamId,
          phase: 'stopped',
          message: `WebRTC connection lost (${reason})`,
        },
      });
    },
  }));
  const remoteWindowMessageRuntimeRef = useRef(createRemoteWindowMessageRuntime({
    onStreamIceCandidate: (payload) => remoteWindowReceiverRuntimeRef.current.addIceCandidate(payload),
    onStreamStatus: (payload) => {
      remoteWindowReceiverRuntimeRef.current.handleStatus(payload);
    },
    onListenerError: (phase, error) => {
      console.error(`[SessionContext] remote-window receiver listener error (${phase}):`, error);
    },
  }));
  const fileTransferMessageRuntimeRef = useRef(createFileTransferMessageRuntime({
    onRemoteScreenshotStatus: (payload) => {
      remoteScreenshotRuntimeRef.current.handleStatus(payload);
    },
    onRemoteScreenshotChunk: (payload) => {
      remoteScreenshotRuntimeRef.current.handleChunk(payload);
    },
    onRemoteScreenshotComplete: (payload) => {
      remoteScreenshotRuntimeRef.current.handleComplete(payload);
    },
    onRemoteScreenshotError: (payload) => {
      remoteScreenshotRuntimeRef.current.handleError(payload);
    },
    onListenerError: (phase, error) => {
      console.error(`[SessionContext] fileTransfer listener error (${phase}):`, error);
    },
  }));
  const imagePasteWaiterRuntimeRef = useRef(createImagePasteWaiterRuntime());
  const foregroundActiveRef = useRef(options.appForegroundActive !== false);
  const handleSocketConnectedBaselineRef = useRef<HandleSocketConnectedBaselineFn | null>(null);
  const finalizeSocketFailureBaselineRef = useRef<FinalizeSocketFailureBaselineFn | null>(null);

  // Derive deviceId from settings (relay-assigned stable identity), falling
  // back to the platform-stable relay device id so attachment deliveries can
  // address this device even without a relay route configured.
  const deviceId = bridgeSettings?.traversalRelay?.deviceId?.trim() || buildDefaultDeviceId('android');

  const attachmentStoreRef = useRef<SessionAttachmentStore>(createSessionAttachmentStore());
  const attachmentFetchRuntimeRef = useRef<SessionAttachmentFetchRuntime>(createSessionAttachmentFetchRuntime({
    attachmentStore: attachmentStoreRef.current,
    deviceId,
  }));
  const virtualMicControllerRef = useRef<VirtualMicClientController>(createVirtualMicClientController());
  const handleSocketServerMessageRef = useRef<HandleSocketServerMessageFn | null>(null);

  useEffect(() => {
    const unsubscribeNetwork = subscribeNativeNetworkChange(() => {
      remoteWindowReceiverRuntimeRef.current.abortPendingSetups(
        'Client network changed during WebRTC setup',
      );
      remoteWindowReceiverRuntimeRef.current.probeAndEvictDisconnected(
        'Client network changed with disconnected WebRTC peer',
      );
    });
    const unsubscribeForeground = subscribeNativeForegroundResume(() => {
      remoteWindowReceiverRuntimeRef.current.abortPendingSetups(
        'Client resumed foreground during WebRTC setup',
      );
      remoteWindowReceiverRuntimeRef.current.probeAndEvictDisconnected(
        'Client resumed foreground with disconnected WebRTC peer',
      );
    });
    return () => {
      unsubscribeNetwork();
      unsubscribeForeground();
      targetNetworkProbeRuntimeRef.current.dispose();
      imagePasteWaiterRuntimeRef.current.dispose();
    };
  }, []);

  return {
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
  };
}
