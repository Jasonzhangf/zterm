import {
  type ImagePasteWaiterRuntime,
  ensureSessionReadyForPasteRuntime,
  requestRemoteScreenshotRuntime,
  sendFileAttachRuntime,
  sendImagePasteRuntime,
  sendInputRuntime,
} from './session-context-transfer-runtime';
import {
  requestRemoteClipboardTextRuntime,
  requestRemoteWindowStreamStartRuntime,
  requestRemoteWindowTargetsRuntime,
  setRemoteWindowBrowserUserAgentRuntime,
  resizeRemoteWindowTargetRuntime,
  sendRemoteWindowInputRuntime,
  stopRemoteWindowStreamRuntime,
  closeRemoteWindowStreamRuntime,
  launchRemoteWindowTargetRuntime,
  requestRemoteWindowHostUnlockRuntime,
  updateRemoteWindowFocusRuntime,
  updateRemoteWindowStreamQualityRuntime,
} from './session-context-remote-window-runtime';
import type { BridgeTransportSocket } from '../lib/traversal/types';
import type { ClientDaemonConnection } from '../lib/client-daemon-connection';
import type { BridgeSettings } from '../lib/bridge-settings';
import type { FileTransferMessageRuntime } from '../lib/file-transfer-message-runtime';
import type {
  AttachFileStartPayload,
  PasteImageStartPayload,
  RemoteScreenshotCapture,
  RemoteScreenshotRequestPayload,
  RemoteScreenshotStatusPayload,
  RemoteWindowInputEventPayload,
  RemoteWindowStreamPurpose,
  RemoteWindowStreamQualityRequestPayload,
  RemoteWindowStreamQualityResultPayload,
  RemoteWindowStreamStatusPayload,
  RemoteWindowStreamTargetsResponsePayload,
  RemoteWindowStreamTargetManifest,
  RemoteWindowBrowserUserAgent,
  RemoteWindowBrowserUserAgentResultPayload,
  RemoteWindowVideoProfile,
  RemoteWindowCloseResultPayload,
  RemoteWindowUnlockRequestPayload,
  RemoteWindowUnlockResponsePayload,
  Session,
} from '../lib/types';
import type { RemoteWindowReceiverStartResult } from '../lib/remote-window-receiver-runtime';
import type { WorkspacePreparation } from '../lib/remote-window-message-runtime';
import { isDagpipeNativeCapable, runDagpipePhase4RemoteWindow } from '../lib/dagpipe-native-client';

interface StateRefLike {
  current: {
    sessions: Session[];
    activeSessionId: string | null;
  };
}

interface RemoteScreenshotRuntimeLike {
  request: (
    sessionId: string,
    options: {
      ws: BridgeTransportSocket;
      onProgress?: (progress: RemoteScreenshotStatusPayload) => void;
      request?: Omit<RemoteScreenshotRequestPayload, 'requestId'>;
      sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
    },
  ) => Promise<RemoteScreenshotCapture>;
}

interface RemoteWindowMessageRuntimeLike {
  requestClipboardText: import('../lib/remote-window-message-runtime').RemoteWindowMessageRuntime['requestClipboardText'];
  requestTargets: (
    sessionId: string,
    options: {
      ws: BridgeTransportSocket;
      request?: { includeAppWindows?: boolean; includeIterm2?: boolean };
      sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
    },
  ) => Promise<RemoteWindowStreamTargetsResponsePayload>;
  requestStreamStart: (...args: any[]) => Promise<any>;
  sendStreamQuality: (...args: any[]) => Promise<RemoteWindowStreamQualityResultPayload>;
  sendStreamUpdateFocus: (...args: any[]) => void | Promise<void>;
  sendBrowserUserAgent: (...args: any[]) => Promise<RemoteWindowBrowserUserAgentResultPayload>;
  sendStreamIceCandidate: (...args: any[]) => void;
  stopStream: (...args: any[]) => Promise<RemoteWindowStreamStatusPayload>;
  requestStreamClose: (...args: any[]) => Promise<RemoteWindowCloseResultPayload>;
  requestStreamLaunch: import('../lib/remote-window-message-runtime').RemoteWindowMessageRuntime['requestStreamLaunch'];
  requestHostUnlock: (...args: any[]) => Promise<RemoteWindowUnlockResponsePayload>;
  sendInputEvent: (...args: any[]) => string;
}

interface RemoteWindowReceiverRuntimeLike {
  startStream: (...args: any[]) => Promise<RemoteWindowReceiverStartResult>;
  stopStream: (streamId: string) => boolean;
}

export function buildPhase4RemoteWindowCatalogWindows(
  target: RemoteWindowStreamTargetManifest,
  selectedTargets?: readonly RemoteWindowStreamTargetManifest[],
): Array<{ id: string }> {
  const seen = new Set<string>();
  const windows: Array<{ id: string }> = [];
  const pushTarget = (candidate: RemoteWindowStreamTargetManifest) => {
const id = candidate.streamTargetId;
if ((!id || seen.has(id))) return undefined;
seen.add(id);
windows.push({ id });
return undefined;
};
  pushTarget(target);
    if ((selectedTargets)) for (const item of selectedTargets) pushTarget(item);
  return windows;
}

export function createSessionInteractionRuntime(options: {
  refs: {
    stateRef: StateRefLike;
    imagePasteWaiterRuntimeRef: { current: ImagePasteWaiterRuntime };
    fileTransferMessageRuntimeRef: { current: Pick<FileTransferMessageRuntime, 'subscribe'> };
    remoteScreenshotRuntimeRef: { current: RemoteScreenshotRuntimeLike };
    remoteWindowMessageRuntimeRef: { current: RemoteWindowMessageRuntimeLike };
    remoteWindowReceiverRuntimeRef: { current: RemoteWindowReceiverRuntimeLike };
  };
  imagePasteReadyTimeoutMs: number;
  bridgeSettings: BridgeSettings;
  runtimeDebug: (event: string, payload?: Record<string, unknown>) => void;
  daemonConnection: ClientDaemonConnection;
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
  markPendingInputTailRefresh: (sessionId: string, localRevision: number) => boolean;
  readSessionBufferSnapshot: (sessionId: string) => { revision: number };
  requestSessionBufferHead: (sessionId: string, ws?: BridgeTransportSocket | null, options?: { force?: boolean }) => boolean;
  isReconnectInFlight: (sessionId: string) => boolean;
  hasPendingSessionTransportOpen: (sessionId: string) => boolean;
  isPendingSessionTransportOpenStale: (sessionId: string) => boolean;
  resumeActiveSessionTransport?: (sessionId: string) => boolean;
  scheduleReconnect?: (
    sessionId: string,
    message: string,
    retryable?: boolean,
    options?: { immediate?: boolean; resetAttempt?: boolean; force?: boolean },
  ) => void;
}) {
  const daemonConnection = options.daemonConnection;
  const imagePasteWaiterRuntime = options.refs.imagePasteWaiterRuntimeRef.current;

  const sendInput = (sessionId: string, data: string) => {
    sendInputRuntime({
      sessionId,
      data,
      refs: {
        stateRef: options.refs.stateRef,
      },
      runtimeDebug: options.runtimeDebug,
      daemonConnection,
      isReconnectInFlight: options.isReconnectInFlight,
      sendSocketPayload: options.sendSocketPayload,
      markPendingInputTailRefresh: options.markPendingInputTailRefresh,
      readSessionBufferSnapshot: options.readSessionBufferSnapshot,
      requestSessionBufferHead: options.requestSessionBufferHead,
      hasPendingSessionTransportOpen: options.hasPendingSessionTransportOpen,
      isPendingSessionTransportOpenStale: options.isPendingSessionTransportOpenStale,
      scheduleReconnect: options.scheduleReconnect,
    });
  };

  const ensureSessionReadyForPaste = async (
    sessionId: string,
    timeoutMs = options.imagePasteReadyTimeoutMs,
  ) => ensureSessionReadyForPasteRuntime({
      sessionId,
      timeoutMs,
      sessions: options.refs.stateRef.current.sessions,
      daemonConnection,
      requestReopen: options.resumeActiveSessionTransport
        ? (sessionId, reason) => {
          options.resumeActiveSessionTransport?.(sessionId);
          options.runtimeDebug('session.transfer.request-reopen', {
            sessionId,
            reason,
          });
        }
        : undefined,
      requestReconnect: options.scheduleReconnect
        ? (sessionId, reason) => options.scheduleReconnect?.(sessionId, reason, true, {
          immediate: true,
          resetAttempt: false,
          force: true,
        })
        : undefined,
    });

  const sendImagePaste = async (
    sessionId: string,
    file: File,
    pasteOptions?: { pasteTarget?: PasteImageStartPayload['pasteTarget']; clipboardOnly?: boolean },
  ) => sendImagePasteRuntime({
      sessionId,
      file,
      clipboardOnly: pasteOptions?.clipboardOnly,
      pasteTarget: pasteOptions?.pasteTarget,
      sessions: options.refs.stateRef.current.sessions,
      imagePasteWaiterRuntime,
      imagePasteResultTimeoutMs: 30_000,
      ensureSessionReadyForPaste,
      readTargetSocket: (id) => daemonConnection.readOpenTargetSocket(id, 'image paste'),
      subscribeFileTransferMessages: options.refs.fileTransferMessageRuntimeRef.current.subscribe,
      sendSocketPayload: options.sendSocketPayload,
    });

  const sendFileAttach = async (
    sessionId: string,
    file: File,
    attachOptions?: { pasteTarget?: AttachFileStartPayload['pasteTarget'] },
  ) => sendFileAttachRuntime({
      sessionId,
      file,
      sessions: options.refs.stateRef.current.sessions,
      pasteTarget: attachOptions?.pasteTarget,
      ensureSessionReadyForPaste,
      sendSocketPayload: options.sendSocketPayload,
    });

  const requestRemoteScreenshot = async (
    sessionId: string,
    onProgress?: (progress: RemoteScreenshotStatusPayload) => void,
    request?: Omit<RemoteScreenshotRequestPayload, 'requestId'>,
  ) => requestRemoteScreenshotRuntime({
      sessionId,
      onProgress,
      request,
      ensureSessionReadyForPaste,
      remoteScreenshotRuntime: options.refs.remoteScreenshotRuntimeRef.current,
      sendSocketPayload: options.sendSocketPayload,
    });

  const requestRemoteClipboardText = (sessionId: string) => requestRemoteClipboardTextRuntime({
    sessionId, daemonConnection, sessions: options.refs.stateRef.current.sessions,
    remoteWindowMessageRuntime: options.refs.remoteWindowMessageRuntimeRef.current,
    sendSocketPayload: options.sendSocketPayload,
  });

  const requestRemoteWindowTargets = async (
    sessionId: string,
  ) => requestRemoteWindowTargetsRuntime({
      sessionId,
      sessions: options.refs.stateRef.current.sessions,
      daemonConnection,
      remoteWindowMessageRuntime: options.refs.remoteWindowMessageRuntimeRef.current,
      sendSocketPayload: options.sendSocketPayload,
    });

  const requestRemoteWindowStreamStart = async (
    sessionId: string,
    target: RemoteWindowStreamTargetManifest,
    streamId: string,
    startOptions: {
      videoProfile: RemoteWindowVideoProfile;
      purpose?: RemoteWindowStreamPurpose;
      takeover?: boolean;
      manualConnect?: boolean;
      iceTransportPolicy?: 'all' | 'relay';
      workspaceSlotId?: string;
      selectedTargets?: RemoteWindowStreamTargetManifest[];
      workspaceAtlasSlots?: number[];
      primaryTargetIds?: string[];
      atlasPolicyOverride?: import('@zterm/shared').AtlasPolicyOverride;
      workspacePreparation?: WorkspacePreparation;
      evictStreamId?: string;
      joinGroupId?: string;
      networkPathHint?: 'lan' | 'wan';
      networkPriorityPreference?: 'lan' | 'wan';
    },
  ) => {
    if ((isDagpipeNativeCapable())) {
      const remoteWindowGate = await runDagpipePhase4RemoteWindow({
        execution_id: 'client-remote-window-stream-start',
        attempt_id: '1',
        inputs: {
          'arc.stream_start_intent': { requestId: streamId, targetId: target.streamTargetId },
          'arc.catalog_request': {
            requestId: streamId,
            windows: buildPhase4RemoteWindowCatalogWindows(target, startOptions.selectedTargets),
          },
          'arc.stream_policy': {
            allowStream: true,
            allowQuality: true,
            allowInput: true,
          },
          'arc.touch_action': {
            kind: 'none',
            x: 0,
            y: 0,
          },
          'arc.quality_intent': {
            targetId: target.streamTargetId,
            mode: startOptions.videoProfile.preference,
          },
        },
      });
            if ((!remoteWindowGate.ok)) throw new Error(`DAGpipe remote window gate rejected: ${remoteWindowGate.error}`);
    }
    return requestRemoteWindowStreamStartRuntime({
      sessionId,
      streamId,
      ...(startOptions.takeover ? { takeover: true } : {}),
      ...(startOptions.manualConnect ? { manualConnect: true } : {}),
      ...(startOptions.iceTransportPolicy ? { iceTransportPolicy: startOptions.iceTransportPolicy } : {}),
      ...(startOptions.workspaceSlotId ? { workspaceSlotId: startOptions.workspaceSlotId } : {}),
      ...(startOptions.workspacePreparation ? { workspacePreparation: startOptions.workspacePreparation } : {}),
      ...(startOptions.selectedTargets ? { selectedTargets: startOptions.selectedTargets, workspaceAtlasSlots: startOptions.workspaceAtlasSlots } : {}),
      ...(startOptions.primaryTargetIds?.length ? { primaryTargetIds: startOptions.primaryTargetIds } : {}),
      ...(startOptions.atlasPolicyOverride ? { atlasPolicyOverride: startOptions.atlasPolicyOverride } : {}),
      ...(startOptions.evictStreamId ? { evictStreamId: startOptions.evictStreamId } : {}),
      ...(startOptions.joinGroupId ? { joinGroupId: startOptions.joinGroupId } : {}),
      ...(startOptions.networkPathHint ? { networkPathHint: startOptions.networkPathHint } : {}),
      ...(startOptions.networkPriorityPreference ? { networkPriorityPreference: startOptions.networkPriorityPreference } : {}),
      purpose: startOptions.purpose,
      target,
      videoProfile: startOptions.videoProfile,
      bridgeSettings: options.bridgeSettings,
      sessions: options.refs.stateRef.current.sessions,
      daemonConnection,
      remoteWindowMessageRuntime: options.refs.remoteWindowMessageRuntimeRef.current,
      remoteWindowReceiverRuntime: options.refs.remoteWindowReceiverRuntimeRef.current,
      sendSocketPayload: options.sendSocketPayload,
    });
  };

  const updateRemoteWindowStreamQuality = (
    sessionId: string,
    payload: Omit<RemoteWindowStreamQualityRequestPayload, 'requestId'>,
  ) => updateRemoteWindowStreamQualityRuntime({
      sessionId,
      payload,
      sessions: options.refs.stateRef.current.sessions,
      daemonConnection,
      remoteWindowMessageRuntime: options.refs.remoteWindowMessageRuntimeRef.current,
      sendSocketPayload: options.sendSocketPayload,
    });

  const updateRemoteWindowFocus = (
    sessionId: string,
    streamId: string,
    target: RemoteWindowStreamTargetManifest,
    revision?: number,
    confirmWorkspaceFocus?: boolean,
    atlasOptions?: {
      primaryTargetIds?: string[];
      atlasPolicyOverride?: import('@zterm/shared').AtlasPolicyOverride;
    },
  ) => updateRemoteWindowFocusRuntime({
      sessionId,
      streamId,
      revision,
      confirmWorkspaceFocus,
      target,
      ...(atlasOptions?.primaryTargetIds?.length ? { primaryTargetIds: atlasOptions.primaryTargetIds } : {}),
      ...(atlasOptions?.atlasPolicyOverride ? { atlasPolicyOverride: atlasOptions.atlasPolicyOverride } : {}),
      sessions: options.refs.stateRef.current.sessions,
      daemonConnection,
      remoteWindowMessageRuntime: options.refs.remoteWindowMessageRuntimeRef.current,
      sendSocketPayload: options.sendSocketPayload,
    });

  const setRemoteWindowBrowserUserAgent = (
    sessionId: string,
    target: RemoteWindowStreamTargetManifest,
    userAgent: RemoteWindowBrowserUserAgent,
  ) => setRemoteWindowBrowserUserAgentRuntime({
    sessionId,
    target,
    userAgent,
    sessions: options.refs.stateRef.current.sessions,
    daemonConnection,
    remoteWindowMessageRuntime: options.refs.remoteWindowMessageRuntimeRef.current,
    sendSocketPayload: options.sendSocketPayload,
  });

  const stopRemoteWindowStream = (sessionId: string, streamId: string) => stopRemoteWindowStreamRuntime({
      sessionId,
      streamId,
      sessions: options.refs.stateRef.current.sessions,
      daemonConnection,
      remoteWindowMessageRuntime: options.refs.remoteWindowMessageRuntimeRef.current,
      remoteWindowReceiverRuntime: options.refs.remoteWindowReceiverRuntimeRef.current,
      sendSocketPayload: options.sendSocketPayload,
    });

  const closeRemoteWindowStream = (sessionId: string, streamId: string, targetId: string) => closeRemoteWindowStreamRuntime({
      sessionId,
      streamId,
      targetId,
      sessions: options.refs.stateRef.current.sessions,
      daemonConnection,
      remoteWindowMessageRuntime: options.refs.remoteWindowMessageRuntimeRef.current,
      sendSocketPayload: options.sendSocketPayload,
    });

  const launchRemoteWindowTarget = (
    sessionId: string,
    request: Omit<import('../lib/types').RemoteWindowLaunchRequestPayload, 'requestId' | 'sessionId'>,
  ) => launchRemoteWindowTargetRuntime({
      sessionId,
      request,
      sessions: options.refs.stateRef.current.sessions,
      daemonConnection,
      remoteWindowMessageRuntime: options.refs.remoteWindowMessageRuntimeRef.current,
      sendSocketPayload: options.sendSocketPayload,
    });

  const unlockRemoteWindowHost = (
    sessionId: string,
    request: Omit<RemoteWindowUnlockRequestPayload, 'requestId'>,
  ) => requestRemoteWindowHostUnlockRuntime({
      sessionId,
      request,
      sessions: options.refs.stateRef.current.sessions,
      daemonConnection,
      remoteWindowMessageRuntime: options.refs.remoteWindowMessageRuntimeRef.current,
      sendSocketPayload: options.sendSocketPayload,
    });

  const sendRemoteWindowInput = (
    sessionId: string,
    payload: Omit<RemoteWindowInputEventPayload, 'requestId'>,
  ): string => sendRemoteWindowInputRuntime({
      sessionId,
      payload,
      sessions: options.refs.stateRef.current.sessions,
      daemonConnection,
      remoteWindowMessageRuntime: options.refs.remoteWindowMessageRuntimeRef.current,
      remoteWindowReceiverRuntime: options.refs.remoteWindowReceiverRuntimeRef.current,
      sendSocketPayload: options.sendSocketPayload,
    });

  const resizeRemoteWindowTarget = (
    sessionId: string,
    payload: Omit<RemoteWindowInputEventPayload, 'requestId'>,
  ): string => resizeRemoteWindowTargetRuntime({
      sessionId,
      payload,
      sessions: options.refs.stateRef.current.sessions,
      daemonConnection,
      remoteWindowMessageRuntime: options.refs.remoteWindowMessageRuntimeRef.current,
      remoteWindowReceiverRuntime: options.refs.remoteWindowReceiverRuntimeRef.current,
      sendSocketPayload: options.sendSocketPayload,
    });

  return {
    sendInput,
    ensureSessionReadyForPaste,
    sendImagePaste,
    sendFileAttach,
    requestRemoteScreenshot,
    requestRemoteWindowTargets,
    requestRemoteClipboardText,
    requestRemoteWindowStreamStart,
    updateRemoteWindowFocus,
    setRemoteWindowBrowserUserAgent,
    updateRemoteWindowStreamQuality,
    stopRemoteWindowStream,
    closeRemoteWindowStream,
    launchRemoteWindowTarget,
    unlockRemoteWindowHost,
    sendRemoteWindowInput,
    resizeRemoteWindowTarget,
  };
}
