// @policy-table
import {
  haveGroupMembersChanged,
  remoteWindowInputAckSignalChannel,
  type RemoteWindowActiveEncoderGroupMember,
} from '@zterm/shared';
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { RemoteWindowPasteShortcut } from './remote-window-overlay-helpers';
import type { RemoteWindowInputEventPayload } from '../../lib/types';
import { publishMoveAppToDisplayResult } from './RemoteDisplayAppMover';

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
      ((!sendInput) ? (() => { throw new Error('输入连接未就绪'); })() : undefined);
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
  type RemoteWindowStreamHandoffState,
} from '../../lib/remote-window-overlay-runtime';
import type { RemoteWindowVideoStatsSample } from '../../lib/remote-window-video-quality';
import type { SurfaceSize } from './remote-window-overlay-helpers';
import type { RemoteWindowHostUnlockState } from './RemoteWindowHostUnlockCard';

export interface UseRemoteWindowControlMessagesOptions {
  activeSessionId?: string | null;
  workspaceAtlasTargetIds?: readonly string[];
  inputActive?: boolean;
  onRemoteWindowMessage?: (handler: (msg: RemoteWindowControlMessage) => void) => () => void;
  activeStreamIdRef: MutableRefObject<string | null>;
  activeCanvasStreamIdRef: MutableRefObject<string | null>;
  activeFocusStreamIdRef: MutableRefObject<string | null>;
  pendingFocusStreamIdRef: MutableRefObject<string | null>;
  activeHandoffRef?: MutableRefObject<RemoteWindowStreamHandoffState | null>;
  handoffPreviousInvalidatedRef?: MutableRefObject<string | null>;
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
  setAtlasTransitionPending?: Dispatch<SetStateAction<boolean>>;
  atlasTrackerRef?: MutableRefObject<ReturnType<typeof createRemoteWindowAtlasViewTracker> | null>;
  daemonStaticStageActiveRef?: MutableRefObject<boolean>;
  currentLockedTargetRef?: MutableRefObject<RemoteWindowStreamTargetManifest | null>;
  focusedTargetIdRef?: MutableRefObject<string | null>;
  setState: Dispatch<SetStateAction<RemoteWindowOverlayState>>;
  setRemoteTextInputFocusNonce: Dispatch<SetStateAction<number>>;
  setRemoteTextInputBlurNonce?: Dispatch<SetStateAction<number>>;
  setInputError?: Dispatch<SetStateAction<string | null>>;
  onUnlockRequired?: (prompt: Omit<RemoteWindowHostUnlockState, 'pending' | 'feedback'>) => void;
  onNetworkPriorityPrompt?: (prompt: {
    streamId: string;
    existingNetworkClass: 'lan' | 'wan';
    incomingNetworkClass: 'lan' | 'wan';
    targetKind?: string;
    message: string;
  }) => void;
  onNetworkPriorityUpdated?: (primaryNetwork: 'lan' | 'wan', updatedAtMs: number) => void;
  onBackgroundReconnect?: (streamId: string, message: string) => void;
  onSharedGroupMembersChanged?: (members: readonly RemoteWindowActiveEncoderGroupMember[]) => void;
}

type StoppedStatusDetailKind =
  | 'takeover'
  | 'source-unavailable'
  | 'stream-disconnected'
  | 'custom'
  | 'empty';

type StoppedStatusRule =
  | {
      readonly scope: 'handoff-previous';
      readonly action: 'mark-handoff-invalidated';
    }
  | {
      readonly scope: 'stop-ack';
      readonly action: 'ignore-stop-ack';
    }
  | {
      readonly scope: 'fail';
      readonly detailKind: StoppedStatusDetailKind;
      readonly action: 'fail' | 'background-reconnect';
      readonly fixedMessage: string | null;
    };

// @table:decisions module=use_remote_window_control_messages object=RemoteWindowStream
const REMOTE_WINDOW_STOPPED_STATUS_RULES: ReadonlyArray<StoppedStatusRule> = [
  { scope: 'handoff-previous', action: 'mark-handoff-invalidated' },
  { scope: 'stop-ack', action: 'ignore-stop-ack' },
  {
    scope: 'fail',
    detailKind: 'takeover',
    action: 'fail',
    fixedMessage: '当前远程窗口已被其他设备接替',
  },
  {
    scope: 'fail',
    detailKind: 'source-unavailable',
    action: 'fail',
    fixedMessage: '远程窗口已关闭或不可用',
  },
  {
    scope: 'fail',
    detailKind: 'stream-disconnected',
    action: 'background-reconnect',
    fixedMessage: '网络重连中…',
  },
  {
    scope: 'fail',
    detailKind: 'custom',
    action: 'fail',
    fixedMessage: null,
  },
  {
    scope: 'fail',
    detailKind: 'empty',
    action: 'background-reconnect',
    fixedMessage: '网络重连中…',
  },
];

export type RemoteWindowStoppedStatusDisposition =
  | { action: 'mark-handoff-invalidated' }
  | { action: 'ignore-stop-ack' }
  | { action: 'background-reconnect'; message: string }
  | { action: 'fail'; message: string };

export function resolveRemoteWindowStoppedStatusDisposition(input: {
  isHandoffPrevious: boolean;
  hasCleanupAck: boolean;
  message?: string;
  reason?: string;
}): RemoteWindowStoppedStatusDisposition {
const rawDetail = (input.message || input.reason || '').trim();
const scope: StoppedStatusRule['scope'] = input.isHandoffPrevious
    ? 'handoff-previous'
    : input.hasCleanupAck
      ? 'stop-ack'
      : 'fail';
const detailKind: StoppedStatusDetailKind = rawDetail.includes('remote_window_takeover')
    ? 'takeover'
    : rawDetail.includes('remote_window_source_unavailable')
      ? 'source-unavailable'
      : rawDetail.includes('stream_disconnected') || rawDetail.includes('heartbeat_expired')
        ? 'stream-disconnected'
        : rawDetail.length > 0
          ? 'custom'
          : 'empty';
const row = decideWorkspaceExact(
    REMOTE_WINDOW_STOPPED_STATUS_RULES,
    scope === 'fail' ? { scope, detailKind } : { scope },
  );
return (row.action === 'mark-handoff-invalidated') ? (() => {
    return { action: 'mark-handoff-invalidated' };
  })() : (row.action === 'ignore-stop-ack') ? (() => {
    return { action: 'ignore-stop-ack' };
  })() : (row.action === 'background-reconnect') ? (() => {
    return { action: 'background-reconnect', message: row.fixedMessage ?? '网络重连中…' };
  })() : (() => {
return {
    action: 'fail',
    message: row.fixedMessage ?? rawDetail,
  };
})();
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
  activeHandoffRef,
  handoffPreviousInvalidatedRef,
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
  setAtlasTransitionPending,
  atlasTrackerRef: externalAtlasTrackerRef,
  daemonStaticStageActiveRef,
  currentLockedTargetRef,
  focusedTargetIdRef,
  setState,
  setRemoteTextInputFocusNonce,
  setRemoteTextInputBlurNonce,
  setInputError,
  onUnlockRequired,
  onNetworkPriorityPrompt,
  onNetworkPriorityUpdated,
  onBackgroundReconnect,
  onSharedGroupMembersChanged,
}: UseRemoteWindowControlMessagesOptions): void {
  const internalAtlasTrackerRef = useRef<ReturnType<typeof createRemoteWindowAtlasViewTracker> | null>(null);
  const atlasTrackerRef = externalAtlasTrackerRef ?? internalAtlasTrackerRef;
  const lastAtlasStreamIdRef = useRef<string | null>(null);
  // Permission changes must not replace the transport listener during a handoff.
  const inputActiveRef = useRef(inputActive);
  useLayoutEffect(() => { inputActiveRef.current = inputActive; }, [inputActive]);
  const onNetworkPriorityPromptRef = useRef(onNetworkPriorityPrompt);
  useLayoutEffect(() => { onNetworkPriorityPromptRef.current = onNetworkPriorityPrompt; }, [onNetworkPriorityPrompt]);
  const onNetworkPriorityUpdatedRef = useRef(onNetworkPriorityUpdated);
  useLayoutEffect(() => { onNetworkPriorityUpdatedRef.current = onNetworkPriorityUpdated; }, [onNetworkPriorityUpdated]);
  const onBackgroundReconnectRef = useRef(onBackgroundReconnect);
  useLayoutEffect(() => { onBackgroundReconnectRef.current = onBackgroundReconnect; }, [onBackgroundReconnect]);
  ((!atlasTrackerRef.current) ? (() => {
    atlasTrackerRef.current = createRemoteWindowAtlasViewTracker();
  })() : undefined);
  useEffect(() => {
return (!onRemoteWindowMessage) ? (() => {
      return undefined;
    })() : (() => {
return onRemoteWindowMessage((msg) => {
return (msg.type === 'remote-window-move-app-to-display-result') ? (() => {
        publishMoveAppToDisplayResult(msg.payload);
        return;
      })() : (msg.type === 'remote-window-encoder-priority-result') ? (() => {
        const p = msg.payload as {
          streamId?: string;
          ok?: boolean;
          primaryNetwork?: string;
          updatedAtMs?: number;
          global?: boolean;
        };
        ((p?.ok && p.streamId && p.streamId === activeStreamIdRef.current) ? (() => {
          ((p.primaryNetwork === 'lan' || p.primaryNetwork === 'wan') ? (() => {
            const ts = typeof p.updatedAtMs === 'number' && Number.isFinite(p.updatedAtMs) ? p.updatedAtMs : 0;
            onNetworkPriorityUpdatedRef.current?.(p.primaryNetwork, ts);
          })() : undefined);
        })() : undefined);
        return;
      })() : (msg.type === 'remote-window-error') ? (() => {
return (msg.payload?.code === 'LAN_WAN_PRIORITY_CONFLICT') ? (() => {
const p = msg.payload as {
            streamId?: string;
            existingNetworkClass?: string;
            incomingNetworkClass?: string;
            targetKind?: string;
            message?: string;
          };
return (p.streamId && activeStreamIdRef.current && p.streamId !== activeStreamIdRef.current) ? (() => {
            return;
          })() : (() => {
onNetworkPriorityPromptRef.current?.({
            streamId: String(p.streamId || activeStreamIdRef.current || ''),
            existingNetworkClass: p.existingNetworkClass === 'lan' ? 'lan' : 'wan',
            incomingNetworkClass: p.incomingNetworkClass === 'lan' ? 'lan' : 'wan',
            targetKind: p.targetKind,
            message: String(p.message || '当前这一路目标同时存在局域网与广域网连接，请选择本路以哪方为主（仅影响当前路）'),
          });
return;
})();
})() : (() => {
((msg.payload?.code === 'WINDOWS_INTERACTIVE_DISPLAY_UNAVAILABLE') ? (() => {
          onUnlockRequired?.({
            supported: msg.payload.unlockSupported !== false,
            hasSavedCredential: Boolean(msg.payload.hasSavedCredential),
            autoUnlockEnabled: Boolean(msg.payload.autoUnlockEnabled),
            username: String(msg.payload.username || ''),
            message: String(msg.payload.message || 'Windows 当前已锁屏或未登录交互桌面'),
          });
        })() : undefined);
return (msg.payload?.streamId && msg.payload.streamId !== activeStreamIdRef.current) ? (() => {
          return;
        })() : (() => {
setDualStreamSwitch((current) => {
return (current.phase === 'idle' || current.phase === 'focus-committed') ? (() => {
            return current;
          })() : (() => {
return failRemoteWindowDualStreamSwitch(
            current,
            msg.payload?.message || 'Remote window focus update rejected',
          );
})();
});
return;
})();
})();
})() : (msg.type === 'remote-window-stream-focus-result') ? (() => {
return (msg.payload.streamId !== activeStreamIdRef.current) ? (() => {
          return;
        })() : (() => {
setDualStreamSwitch((current) => {
const matchesCurrentSwitch = msg.payload.revision === current.revision
            && msg.payload.targetId === current.pendingTargetId
            && msg.payload.streamId === current.focusStreamId;
return (!matchesCurrentSwitch) ? (() => {
            return current;
          })() : (msg.payload.phase === 'accepted') ? (() => {
            return markRemoteWindowFocusUpdating(current);
          })() : (msg.payload.phase === 'error') ? (() => {
            return failRemoteWindowDualStreamSwitch(
              current,
              msg.payload.message || 'Remote window focus update failed',
            );
          })() : (msg.payload.phase === 'ready') ? (() => {
            return commitRemoteWindowFocusProjection(
              acceptRemoteWindowFocusReady(current, msg.payload),
            );
          })() : (() => {
return current;
})();
});
return;
})();
})() : (msg.type === 'remote-window-atlas-expanding') ? (() => {
return (msg.payload.streamId !== activeStreamIdRef.current) ? (() => {
          return;
        })() : (() => {
((lastAtlasStreamIdRef.current !== msg.payload.streamId) ? (() => {
          atlasTrackerRef.current!.dispatch({ type: 'STREAM_STOPPED' });
          lastAtlasStreamIdRef.current = msg.payload.streamId;
        })() : undefined);
const nextLayoutRev = typeof msg.payload.nextLayoutRev === 'number' && Number.isFinite(msg.payload.nextLayoutRev)
          ? msg.payload.nextLayoutRev
          : 0;
const outcome = atlasTrackerRef.current!.dispatch({
          type: 'ATLAS_EXPANDING',
          nextLayoutRev,
        });
((outcome.holdPrimaryFrame) ? (() => {
          setAtlasTransitionPending?.(true);
        })() : undefined);
return;
})();
})() : (msg.type === 'remote-window-atlas-layout') ? (() => {
return (msg.payload.streamId !== activeStreamIdRef.current) ? (() => {
          return;
        })() : (() => {
((lastAtlasStreamIdRef.current !== msg.payload.streamId) ? (() => {
          atlasTrackerRef.current!.dispatch({ type: 'STREAM_STOPPED' });
          lastAtlasStreamIdRef.current = msg.payload.streamId;
        })() : undefined);
return (!msg.payload.tiledLayout) ? (() => {
          ((daemonStaticStageActiveRef) ? (() => { daemonStaticStageActiveRef.current = false; })() : undefined);
          setAtlasTransitionPending?.(false);
          setCanvasLayout(null);
          return;
        })() : (() => {
((daemonStaticStageActiveRef) ? (() => {
          daemonStaticStageActiveRef.current = msg.payload.tiledLayout.slots.length > 0;
        })() : undefined);
const lockedTarget = currentLockedTargetRef?.current ?? null;
const focusTargetId = focusedTargetIdRef?.current ?? lockedTarget?.streamTargetId ?? null;
const nextLayoutRev = typeof msg.payload.layoutRev === 'number' && Number.isFinite(msg.payload.layoutRev)
          ? msg.payload.layoutRev
          : 0;
const outcome = atlasTrackerRef.current!.dispatch(
          {
            type: 'ATLAS_LAYOUT_COMMITTED',
            layout: msg.payload.tiledLayout,
            layoutRev: nextLayoutRev,
          },
          msg.payload.atlasBounds,
          {
            focusTargetId,
            allowedTargetIds: workspaceAtlasTargetIds,
            activePid: workspaceAtlasTargetIds?.length
              ? null
              : (lockedTarget && lockedTarget.videoTarget.pid > 0 ? lockedTarget.videoTarget.pid : null),
          },
        );
((outcome.canvasLayout !== undefined) ? (() => {
          setAtlasTransitionPending?.(false);
          setCanvasLayout(outcome.canvasLayout);
          ((workspaceAtlasTargetIds?.length && outcome.canvasLayout) ? (() => {
            const focusedSlot = outcome.canvasLayout.windows.find(
              (win) => win.windowId === focusTargetId || (lockedTarget && win.windowId === lockedTarget.videoTarget.windowId),
            );
            ((focusedSlot && focusedSlot.sourceRectTopLeftPx.width > 0 && focusedSlot.sourceRectTopLeftPx.height > 0) ? (() => {
              setReceiverFrameSize({
                width: focusedSlot.sourceRectTopLeftPx.width,
                height: focusedSlot.sourceRectTopLeftPx.height,
              });
            })() : undefined);
          })() : undefined);
        })() : undefined);
((onSharedGroupMembersChanged
          && Array.isArray(msg.payload.members)
          && msg.payload.members.length > 0
          && haveGroupMembersChanged(workspaceAtlasTargetIds ?? [], msg.payload.members)) ? (() => {
          onSharedGroupMembersChanged(msg.payload.members);
        })() : undefined);
return;
})();
})();
})() : (msg.type === 'remote-window-stream-status') ? (() => {
return (msg.payload.streamId !== activeStreamIdRef.current) ? (() => {
          return;
        })() : (() => {
const statusStage = (msg.payload as { stage?: string }).stage;
return (statusStage === 'network-priority-prompt') ? (() => {
          const p = msg.payload as {
            streamId: string;
            existingNetworkClass?: string;
            incomingNetworkClass?: string;
            message?: string;
          };
          onNetworkPriorityPromptRef.current?.({
            streamId: p.streamId,
            existingNetworkClass: p.existingNetworkClass === 'lan' ? 'lan' : 'wan',
            incomingNetworkClass: p.incomingNetworkClass === 'lan' ? 'lan' : 'wan',
            message: String(p.message || '当前目标同时存在局域网与广域网连接，请选择以哪路为主'),
          });
          return;
        })() : (msg.payload.phase === 'stopped') ? (() => {
const stoppedStreamId = activeStreamIdRef.current;
return (!stoppedStreamId) ? (() => {
            return;
          })() : (() => {
const disposition = resolveRemoteWindowStoppedStatusDisposition({
            isHandoffPrevious: Boolean(
              activeHandoffRef?.current && activeHandoffRef.current.previousStreamId === stoppedStreamId,
            ),
            hasCleanupAck: Boolean(msg.payload.cleanup),
            message: msg.payload.message,
            reason: msg.payload.reason,
          });
return (disposition.action === 'mark-handoff-invalidated') ? (() => {
            ((handoffPreviousInvalidatedRef) ? (() => {
              handoffPreviousInvalidatedRef.current = stoppedStreamId;
            })() : undefined);
            return;
          })() : (disposition.action === 'ignore-stop-ack') ? (() => {
            return;
          })() : (disposition.action === 'background-reconnect' && onBackgroundReconnectRef.current) ? (() => {
            onBackgroundReconnectRef.current(stoppedStreamId, disposition.message);
            return;
          })() : (() => {
atlasTrackerRef.current!.dispatch({ type: 'STREAM_STOPPED' });
setAtlasTransitionPending?.(false);
lastAtlasStreamIdRef.current = null;
activeStreamIdRef.current = null;
((stoppedStreamId === activeCanvasStreamIdRef.current) ? (() => {
            activeCanvasStreamIdRef.current = null;
          })() : undefined);
((stoppedStreamId === activeFocusStreamIdRef.current) ? (() => {
            activeFocusStreamIdRef.current = null;
          })() : undefined);
((stoppedStreamId === pendingFocusStreamIdRef.current) ? (() => {
            pendingFocusStreamIdRef.current = null;
          })() : undefined);
collectStreamStatsRef.current = null;
resetQualityApplyState();
clearSurfacePointerState();
setReceiverMediaStream(null);
setOverviewMediaStream(null);
setReceiverStartupTelemetry(null);
setStreamCapability(null);
setState((current) => failRemoteWindowStream(
            current,
            stoppedStreamId,
            new Error(disposition.message),
          ));
return;
})();
})();
})() : (() => {
((msg.payload.stage === 'capability-verified' && msg.payload.capability) ? (() => {
          setStreamCapability(msg.payload.capability);
        })() : undefined);
((msg.payload.stage === 'capture-started') ? (() => {
          setState((current) => applyRemoteWindowCaptureStarted(
            current,
            msg.payload.streamId,
          ));
        })() : undefined);
((msg.payload.canvasLayout) ? (() => {
          setCanvasLayout((current) => (
            !current || msg.payload.canvasLayout!.layoutGeneration > current.layoutGeneration
              ? msg.payload.canvasLayout!
              : current
          ));
        })() : undefined);
return;
})();
})();
})() : (msg.type !== 'remote-window-input-ack' || !inputActiveRef.current) ? (() => {
        return;
      })() : (msg.payload.streamId !== activeStreamIdRef.current
        && !(activeFocusStreamIdRef.current && msg.payload.streamId === activeFocusStreamIdRef.current)) ? (() => {
        return;
      })() : (() => {
const expectedTargetId = focusedTargetIdRef?.current ?? currentLockedTargetRef?.current?.streamTargetId;
return (msg.payload.targetId !== expectedTargetId
        && msg.payload.targetId !== currentLockedTargetRef?.current?.streamTargetId) ? (() => {
        return;
      })() : (!msg.control.accepted) ? (() => {
        setInputError?.(msg.control.error?.message || '远端拒绝输入');
        return;
      })() : (() => {
setInputError?.(null);
remoteWindowInputAckSignalChannel.publish({
        sequence: msg.control.sequence,
        streamId: msg.payload.streamId,
        targetId: msg.payload.targetId,
        duplicate: Boolean(msg.control.duplicate),
      });
((msg.payload.textInputFocused === true) ? (() => {
        setRemoteTextInputFocusNonce((n) => n + 1);
      })() : (() => { ((msg.payload.textInputFocused === false) ? (() => {
        setRemoteTextInputBlurNonce?.((n) => n + 1);
      })() : undefined); })());
((msg.payload.capture) ? (() => {
        setReceiverFrameSize({
          width: msg.payload.capture.frameWidth,
          height: msg.payload.capture.frameHeight,
        });
      })() : undefined);
((msg.payload.target) ? (() => {
        const targetSessionId = activeSessionId?.trim() || '';
        ((targetSessionId) ? (() => {
          rememberRemoteWindowCatalogTarget(
            targetSessionId,
            msg.payload.target as RemoteWindowStreamTargetManifest,
          );
        })() : undefined);
        setState((current) => applyRemoteWindowInputResultTarget(
          current,
          msg.payload.streamId,
          msg.payload.targetId,
          msg.payload.target as RemoteWindowStreamTargetManifest,
        ));
      })() : undefined);
})();
})();
});
})();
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
    atlasTrackerRef,
    setAtlasTransitionPending,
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
    onSharedGroupMembersChanged,
  ]);
}
