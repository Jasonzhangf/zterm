import { projectTiledLayoutToCanvasLayout } from '@zterm/shared';
import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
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
  failRemoteWindowStream,
  type RemoteWindowOverlayState,
} from '../../lib/remote-window-overlay-runtime';
import type { RemoteWindowVideoStatsSample } from '../../lib/remote-window-video-quality';
import type { SurfaceSize } from './remote-window-overlay-helpers';

export interface UseRemoteWindowControlMessagesOptions {
  activeSessionId?: string | null;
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
  setState: Dispatch<SetStateAction<RemoteWindowOverlayState>>;
  setRemoteTextInputFocusNonce: Dispatch<SetStateAction<number>>;
  setRemoteTextInputBlurNonce?: Dispatch<SetStateAction<number>>;
}

/**
 * Single owner for inbound remote-window control messages (`remote-window-error`,
 * `remote-window-stream-focus-result`, `remote-window-stream-status`, and
 * `remote-window-input-ack`) projected into the overlay controller state.
 */
export function useRemoteWindowControlMessages({
  activeSessionId,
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
  setState,
  setRemoteTextInputFocusNonce,
  setRemoteTextInputBlurNonce,
}: UseRemoteWindowControlMessagesOptions): void {
  useEffect(() => {
    if (!onRemoteWindowMessage) {
      return undefined;
    }
    return onRemoteWindowMessage((msg) => {
      if (msg.type === 'remote-window-error') {
        // Daemon focus-update rejection (stale / invalid / unsupported) must
        // explicitly end the in-flight switch instead of waiting for the 3s
        // timeout; otherwise the overlay hangs in focus-updating.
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
        // Phase 1 of smooth Atlas expansion: temporarily hold full primary frame.
        setCanvasLayout(null);
        return;
      }
      if (msg.type === 'remote-window-atlas-layout') {
        if (msg.payload.streamId !== activeStreamIdRef.current) {
          return;
        }
        const projected = projectTiledLayoutToCanvasLayout(msg.payload.tiledLayout, {
          layoutGeneration: msg.payload.layoutRev,
          atlasBounds: msg.payload.atlasBounds,
        });
        setCanvasLayout(projected);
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
        // The daemon's capture-started event is the only truth for "data is
        // flowing on the wire". A UI timer must not infer this stage.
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
      if (msg.type !== 'remote-window-input-ack' || msg.control.accepted !== true) {
        return;
      }
      if (msg.payload.streamId !== activeStreamIdRef.current) {
        return;
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('zterm-rw-input-ack', {
          detail: {
            sequence: msg.control.sequence,
            streamId: msg.payload.streamId,
            targetId: msg.payload.targetId,
            duplicate: Boolean(msg.control.duplicate),
          },
        }));
      }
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
        // A remote window resize changes source geometry, not the user's
        // local zoom intent. The viewport owner clamps the existing scale
        // against the new frame on the next layout pass; resetting here
        // snaps an active zoom gesture back to fill.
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
    setState,
    setStreamCapability,
  ]);
}
