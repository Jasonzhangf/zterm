import { remoteWindowInputAckSignalChannel } from '@zterm/shared';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { RemoteWindowPasteShortcut } from './remote-window-overlay-helpers';
import type { RemoteWindowInputEventPayload } from '../../lib/types';

export interface RemoteWindowInputContext {
  sessionId: string;
  streamId: string;
  targetId: string;
  targetKind: RemoteWindowStreamTargetManifest['videoTarget']['kind'];
  inputTargetKind: RemoteWindowStreamTargetManifest['inputTarget']['kind'];
  focusPolicy: RemoteWindowStreamTargetManifest['focusPolicy'];
  inputRoute: RemoteWindowStreamTargetManifest['inputRoute'];
  pasteShortcut?: RemoteWindowPasteShortcut;
}

export type SendDockInput = (sessionId: string, payload: Omit<RemoteWindowInputEventPayload, 'requestId'>) => void;

export function useRemoteWindowInputFeedback(session: string | null | undefined, stream: string | null | undefined,
  target: string | undefined, sendInput?: SendDockInput) {
  const [inputError, setInputError] = useState<string | null>(null);
  useEffect(() => { setInputError(null); }, [session, stream, target]);
  const sendDockInput = useCallback((sessionId: string, payload: Omit<RemoteWindowInputEventPayload, 'requestId'>) => {
    try {
      if (!sendInput) throw new Error('输入连接未就绪');
      return sendInput(sessionId, payload);
    } catch (error) {
      setInputError(error instanceof Error ? error.message : String(error));
      return false;
    }
  }, [sendInput]);
  return { inputError, setInputError, sendDockInput };
}
import type {
  RemoteWindowCanvasLayoutV1,
  RemoteWindowStreamCapabilityTelemetry,
  RemoteWindowStreamTargetManifest,
} from '../../lib/types';
import type { RemoteWindowControlMessage } from '../../lib/remote-window-message-runtime';
import type {
  RemoteWindowReceiverStartupTelemetry,
} from '../../lib/remote-window-receiver-runtime';
import {
  acceptRemoteWindowFocusReady,
  commitRemoteWindowFocusProjection,
  failRemoteWindowDualStreamSwitch,
  markRemoteWindowFocusUpdating,
  type RemoteWindowDualStreamState,
} from '../../lib/remote-window-dual-stream-runtime';
import {
  applyRemoteWindowCaptureStarted,
  applyRemoteWindowInputResultTarget,
  createRemoteWindowAtlasViewTracker,
  failRemoteWindowStream,
  type RemoteWindowOverlayState,
} from '../../lib/remote-window-overlay-runtime';
import type { RemoteWindowVideoStatsSample } from '../../lib/remote-window-video-quality';
import type { SurfaceSize } from './remote-window-overlay-helpers';

export interface UseRemoteWindowControlMessagesOptions {
  activeSessionId?: string | null;
  workspaceAtlasTargetIds?: readonly string[];
  inputActive?: boolean;
  onRemoteWindowMessage?: (handler: (msg: RemoteWindowControlMessage) => void) => () => void;
  activeStreamIdRef: MutableRefObject<string | null>;
  activeCanvasStreamIdRef: MutableRefObject<string | null>;
  activeFocusStreamIdRef: MutableRefObject<string | null>;
  pendingFocusStreamIdRef: MutableRefObject<string | null>;
  collectStreamStatsRef: MutableRefObject<(() => Promise<RemoteWindowVideoStatsSample | null>) | null>;
  resetQualityApplyState: () => void;
  clearSurfacePointerState: () => void;
  rememberRemoteWindowCatalogTarget: (sessionId: string, target: RemoteWindowStreamTargetManifest) => void;
  setDualStreamSwitch: Dispatch<SetStateAction<RemoteWindowDualStreamState>>;
  setReceiverMediaStream: Dispatch<SetStateAction<MediaStream | null>>;
  setOverviewMediaStream: Dispatch<SetStateAction<MediaStream | null>>;
  setReceiverFrameSize: (next: SurfaceSize | null) => void;
  setReceiverStartupTelemetry: Dispatch<SetStateAction<RemoteWindowReceiverStartupTelemetry | null>>;
  setStreamCapability: Dispatch<SetStateAction<RemoteWindowStreamCapabilityTelemetry | null>>;
  setCanvasLayout: Dispatch<SetStateAction<RemoteWindowCanvasLayoutV1 | null>>;
  daemonStaticStageActiveRef?: MutableRefObject<boolean>;
  currentLockedTargetRef?: MutableRefObject<RemoteWindowStreamTargetManifest | null>;
  setState: Dispatch<SetStateAction<RemoteWindowOverlayState>>;
  setRemoteTextInputFocusNonce: Dispatch<SetStateAction<number>>;
  setRemoteTextInputBlurNonce?: Dispatch<SetStateAction<number>>;
  setInputError?: Dispatch<SetStateAction<string | null>>;
}

/**
 * Single owner for inbound remote-window control messages (`remote-window-error`,
 * `remote-window-stream-focus-result`, `remote-window-stream-status`, and
 * `remote-window-input-ack`) projected into the overlay controller state.
 */
export function useRemoteWindowControlMessages({
  activeSessionId,
  workspaceAtlasTargetIds,
  inputActive = true,
  onRemoteWindowMessage,
  activeStreamIdRef,
  activeCanvasStreamIdRef,
  activeFocusStreamIdRef,
  pendingFocusStreamIdRef,
  collectStreamStatsRef,
  resetQualityApplyState,
  clearSurfacePointerState,
  rememberRemoteWindowCatalogTarget,
  setDualStreamSwitch,
  setReceiverMediaStream,
  setOverviewMediaStream,
  setReceiverFrameSize,
  setReceiverStartupTelemetry,
  setStreamCapability,
  setCanvasLayout,
  daemonStaticStageActiveRef,
  currentLockedTargetRef,
  setState,
  setRemoteTextInputFocusNonce,
  setRemoteTextInputBlurNonce,
  setInputError,
}: UseRemoteWindowControlMessagesOptions): void {
  const atlasTrackerRef = useRef<ReturnType<typeof createRemoteWindowAtlasViewTracker> | null>(null);
  // Permission changes must not replace the transport listener during a handoff.
  const inputActiveRef = useRef(inputActive);
  useLayoutEffect(() => { inputActiveRef.current = inputActive; }, [inputActive]);
  if (!atlasTrackerRef.current) {
    atlasTrackerRef.current = createRemoteWindowAtlasViewTracker();
  }
  useEffect(() => {
    if (!onRemoteWindowMessage) {
      return undefined;
    }
    return onRemoteWindowMessage((msg) => {
      if (msg.type === 'remote-window-error') {
        if (msg.payload?.streamId && msg.payload.streamId !== activeStreamIdRef.current) {
          return;
        }
        setDualStreamSwitch((current) => {
          if (current.phase === 'idle' || current.phase === 'focus-committed') {
            return current;
          }
          return failRemoteWindowDualStreamSwitch(
            current,
            msg.payload?.message || 'Remote window focus update rejected',
          );
        });
        return;
      }
      if (msg.type === 'remote-window-stream-focus-result') {
        if (msg.payload.streamId !== activeStreamIdRef.current) {
          return;
        }
        setDualStreamSwitch((current) => {
          const matchesCurrentSwitch = msg.payload.revision === current.revision
            && msg.payload.targetId === current.pendingTargetId
            && msg.payload.streamId === current.focusStreamId;
          if (!matchesCurrentSwitch) {
            return current;
          }
          if (msg.payload.phase === 'accepted') {
            return markRemoteWindowFocusUpdating(current);
          }
          if (msg.payload.phase === 'error') {
            return failRemoteWindowDualStreamSwitch(
              current,
              msg.payload.message || 'Remote window focus update failed',
            );
          }
          if (msg.payload.phase === 'ready') {
            return commitRemoteWindowFocusProjection(
              acceptRemoteWindowFocusReady(current, msg.payload),
            );
          }
          return current;
        });
        return;
      }
      if (msg.type === 'remote-window-atlas-expanding') {
        if (msg.payload.streamId !== activeStreamIdRef.current) {
          return;
        }
        const outcome = atlasTrackerRef.current!.dispatch({
          type: 'ATLAS_EXPANDING',
          nextLayoutRev: msg.payload.nextLayoutRev ?? 0,
        });
        if (outcome.holdPrimaryFrame) {
          setCanvasLayout(null);
        }
        return;
      }
      if (msg.type === 'remote-window-atlas-layout') {
        if (msg.payload.streamId !== activeStreamIdRef.current) {
          return;
        }
        if (!msg.payload.tiledLayout) {
          if (daemonStaticStageActiveRef) daemonStaticStageActiveRef.current = false;
          setCanvasLayout(null);
          return;
        }
        if (daemonStaticStageActiveRef) {
          daemonStaticStageActiveRef.current = msg.payload.tiledLayout.slots.length > 0;
        }
        const lockedTarget = currentLockedTargetRef?.current ?? null;
        const outcome = atlasTrackerRef.current!.dispatch(
          {
            type: 'ATLAS_LAYOUT_COMMITTED',
            layout: msg.payload.tiledLayout,
            layoutRev: msg.payload.layoutRev,
          },
          msg.payload.atlasBounds,
          {
            focusTargetId: lockedTarget?.streamTargetId ?? null,
            allowedTargetIds: workspaceAtlasTargetIds,
            activePid: lockedTarget && lockedTarget.videoTarget.pid > 0 ? lockedTarget.videoTarget.pid : null,
          },
        );
        if (outcome.canvasLayout !== undefined) {
          setCanvasLayout(outcome.canvasLayout);
        }
        return;
      }
      if (msg.type === 'remote-window-stream-status') {
        if (msg.payload.streamId !== activeStreamIdRef.current) {
          return;
        }
        if (msg.payload.phase === 'stopped') {
          const stoppedStreamId = activeStreamIdRef.current;
          if (!stoppedStreamId) {
            return;
          }
          atlasTrackerRef.current!.dispatch({ type: 'STREAM_STOPPED' });
          activeStreamIdRef.current = null;
          if (stoppedStreamId === activeCanvasStreamIdRef.current) {
            activeCanvasStreamIdRef.current = null;
          }
          if (stoppedStreamId === activeFocusStreamIdRef.current) {
            activeFocusStreamIdRef.current = null;
          }
          if (stoppedStreamId === pendingFocusStreamIdRef.current) {
            pendingFocusStreamIdRef.current = null;
          }
          collectStreamStatsRef.current = null;
          resetQualityApplyState();
          clearSurfacePointerState();
          setReceiverMediaStream(null);
          setOverviewMediaStream(null);
          setReceiverFrameSize(null);
          setReceiverStartupTelemetry(null);
          setStreamCapability(null);
          setCanvasLayout(null);
          setState((current) => failRemoteWindowStream(
            current,
            stoppedStreamId,
            new Error(
              msg.payload.message?.includes('remote_window_takeover')
                ? '当前远程窗口已被其他设备接替'
                : (msg.payload.message || 'remote window stream stopped'),
            ),
          ));
          return;
        }
        if (msg.payload.stage === 'capability-verified' && msg.payload.capability) {
          setStreamCapability(msg.payload.capability);
        }
        if (msg.payload.stage === 'capture-started') {
          setState((current) => applyRemoteWindowCaptureStarted(
            current,
            msg.payload.streamId,
          ));
        }
        if (msg.payload.canvasLayout) {
          setCanvasLayout((current) => (
            !current || msg.payload.canvasLayout!.layoutGeneration > current.layoutGeneration
              ? msg.payload.canvasLayout!
              : current
          ));
        }
        return;
      }
      if (msg.type !== 'remote-window-input-ack' || !inputActiveRef.current) {
        return;
      }
      if (msg.payload.streamId !== activeStreamIdRef.current) {
        return;
      }
      if (msg.payload.targetId !== currentLockedTargetRef?.current?.streamTargetId) {
        return;
      }
      if (!msg.control.accepted) {
        setInputError?.(msg.control.error?.message || '远端拒绝输入');
        return;
      }
      setInputError?.(null);
      remoteWindowInputAckSignalChannel.publish({
        sequence: msg.control.sequence,
        streamId: msg.payload.streamId,
        targetId: msg.payload.targetId,
        duplicate: Boolean(msg.control.duplicate),
      });
      if (msg.payload.textInputFocused === true) {
        setRemoteTextInputFocusNonce((n) => n + 1);
      } else if (msg.payload.textInputFocused === false) {
        setRemoteTextInputBlurNonce?.((n) => n + 1);
      }
      if (msg.payload.capture) {
        setReceiverFrameSize({
          width: msg.payload.capture.frameWidth,
          height: msg.payload.capture.frameHeight,
        });
      }
      if (msg.payload.target) {
        const targetSessionId = activeSessionId?.trim() || '';
        if (targetSessionId) {
          rememberRemoteWindowCatalogTarget(
            targetSessionId,
            msg.payload.target as RemoteWindowStreamTargetManifest,
          );
        }
        setState((current) => applyRemoteWindowInputResultTarget(
          current,
          msg.payload.streamId,
          msg.payload.targetId,
          msg.payload.target as RemoteWindowStreamTargetManifest,
        ));
      }
    });
  }, [
    activeCanvasStreamIdRef,
    activeFocusStreamIdRef,
    activeSessionId,
    workspaceAtlasTargetIds,
    activeStreamIdRef,
    clearSurfacePointerState,
    collectStreamStatsRef,
    onRemoteWindowMessage,
    pendingFocusStreamIdRef,
    rememberRemoteWindowCatalogTarget,
    resetQualityApplyState,
    setCanvasLayout,
    setDualStreamSwitch,
    setOverviewMediaStream,
    setReceiverFrameSize,
    setReceiverMediaStream,
    setReceiverStartupTelemetry,
    setRemoteTextInputFocusNonce,
    setRemoteTextInputBlurNonce,
    setInputError,
    setState,
    setStreamCapability,
  ]);
}
