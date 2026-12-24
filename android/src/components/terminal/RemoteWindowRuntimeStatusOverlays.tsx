// @policy-table
import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';
import { REMOTE_WINDOW_RECONNECT_COPY_DELAY_MS } from './remote-window-recovery-state';

export interface RemoteWindowNetworkPriorityPromptState {
  streamId: string;
  existingNetworkClass: 'lan' | 'wan';
  incomingNetworkClass: 'lan' | 'wan';
  targetKind?: string;
  message: string;
}

export function useRemoteWindowRuntimeStatus(options: {
  activeSessionId?: string | null;
  state: RemoteWindowOverlayState;
  hasDecodedFrame: boolean;
  sendStageControl?: (
    sessionId: string,
    type: 'remote-window-stream-heartbeat' | 'remote-window-encoder-priority-request',
    payload: Record<string, unknown>,
  ) => boolean | void;
  startSelectedTargetRef: MutableRefObject<
    ((target: any, targets: any[], epoch: number, intent?: 'direct-launch' | 'takeover') => void) | null
  >;
  streamRequestEpochRef: MutableRefObject<number>;
  pendingNetworkPriorityPreferenceRef: MutableRefObject<{ targetId: string; preference: 'lan' | 'wan' } | null>;
}) {
  const {
    activeSessionId,
    state,
    hasDecodedFrame,
    sendStageControl,
    startSelectedTargetRef,
    streamRequestEpochRef,
    pendingNetworkPriorityPreferenceRef,
  } = options;
  const [networkPriorityPrompt, setNetworkPriorityPrompt] =
    useState<RemoteWindowNetworkPriorityPromptState | null>(null);
  const [backgroundReconnectMessage, setBackgroundReconnectMessage] = useState<string | null>(null);
  const reconnectBadgeTimerRef = useRef<number | null>(null);
  const clearReconnectBadgeTimer = useCallback(() => {
    ((reconnectBadgeTimerRef.current !== null)
      ? (() => {
          window.clearTimeout(reconnectBadgeTimerRef.current);
          reconnectBadgeTimerRef.current = null;
        })()
      : undefined);
  }, []);
  const [activeNetworkPriority, setActiveNetworkPriority] = useState<'lan' | 'wan'>('wan');
  const activeNetworkPriorityUpdatedAtRef = useRef<number>(0);
  const currentLockedStreamId = state.phase === 'targetLocked' ? state.streamId : null;
  const currentLockedStreamStatus = state.phase === 'targetLocked' ? state.streamStatus : null;
  const lastStreamIdRef = useRef<string | null>(null);
  useEffect(() => {
    ((currentLockedStreamId && currentLockedStreamId !== lastStreamIdRef.current) ? (() => {
      lastStreamIdRef.current = currentLockedStreamId;
      activeNetworkPriorityUpdatedAtRef.current = 0;
      setActiveNetworkPriority('wan');
    })() : (() => { ((!currentLockedStreamId) ? (() => {
      lastStreamIdRef.current = null;
    })() : undefined); })());
  }, [currentLockedStreamId]);
  const applyNetworkPriorityLww = useCallback((primaryNetwork: 'lan' | 'wan', updatedAtMs: number) => {
return (updatedAtMs > 0 && activeNetworkPriorityUpdatedAtRef.current > 0 && updatedAtMs < activeNetworkPriorityUpdatedAtRef.current) ? (() => {
      return;
    })() : (() => {
((updatedAtMs > 0) ? (() => {
      activeNetworkPriorityUpdatedAtRef.current = updatedAtMs;
    })() : undefined);
setActiveNetworkPriority(primaryNetwork);
})();
}, []);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
return (!activeSessionId || !currentLockedStreamId || !sendStageControl) ? (() => {
      return undefined;
    })() : (() => {
const timer = window.setInterval(() => {
      sendStageControl(activeSessionId, 'remote-window-stream-heartbeat', {
        streamId: currentLockedStreamId,
        ts: Date.now(),
      });
    }, 30_000);
return () => {
      window.clearInterval(timer);
    };
})();
}, [activeSessionId, currentLockedStreamId, sendStageControl]);

  useEffect(() => {
    ((hasDecodedFrame && currentLockedStreamStatus === 'streaming') ? (() => {
      clearReconnectBadgeTimer();
      setBackgroundReconnectMessage(null);
    })() : undefined);
  }, [clearReconnectBadgeTimer, currentLockedStreamStatus, hasDecodedFrame]);

  useEffect(() => () => {
    clearReconnectBadgeTimer();
  }, [clearReconnectBadgeTimer]);

  const scheduleBackgroundReconnectMessage = useCallback((message: string) => {
    clearReconnectBadgeTimer();
    reconnectBadgeTimerRef.current = window.setTimeout(() => {
      reconnectBadgeTimerRef.current = null;
      setBackgroundReconnectMessage(message || '网络重连中…');
    }, REMOTE_WINDOW_RECONNECT_COPY_DELAY_MS);
  }, [clearReconnectBadgeTimer]);

  const handleBackgroundReconnect = useCallback((deadStreamId: string, message: string) => {
    scheduleBackgroundReconnectMessage(message);
    const current = stateRef.current;
    ((current.phase === 'targetLocked' && current.streamId === deadStreamId && current.streamHandoff === null) ? (() => {
      startSelectedTargetRef.current?.(current.target, current.targets, streamRequestEpochRef.current, 'takeover');
    })() : undefined);
  }, [scheduleBackgroundReconnectMessage, startSelectedTargetRef, streamRequestEpochRef]);

  const handleChooseNetworkPriority = useCallback((primaryNetwork: 'lan' | 'wan') => {
const prompt = networkPriorityPrompt;
setNetworkPriorityPrompt(null);
const updatedAtMs = Date.now();
applyNetworkPriorityLww(primaryNetwork, updatedAtMs);
return (!activeSessionId) ? (() => { return; })() : (() => {
const streamId = prompt?.streamId ?? (state.phase === 'targetLocked' ? state.streamId : '');
return (state.phase === 'targetLocked' && streamId && sendStageControl) ? (() => {
      sendStageControl(activeSessionId, 'remote-window-encoder-priority-request', {
        streamId,
        primaryNetwork,
        updatedAtMs,
      });
      return;
    })() : (() => {
((state.phase === 'targetLocked') ? (() => {
      pendingNetworkPriorityPreferenceRef.current = {
        targetId: state.target.streamTargetId,
        preference: primaryNetwork,
      };
      startSelectedTargetRef.current?.(state.target, state.targets, ++streamRequestEpochRef.current);
    })() : undefined);
})();
})();
}, [activeSessionId, applyNetworkPriorityLww, networkPriorityPrompt, pendingNetworkPriorityPreferenceRef, sendStageControl, startSelectedTargetRef, state, streamRequestEpochRef]);

  const handleToggleNetworkPriority = useCallback(() => {
    handleChooseNetworkPriority(activeNetworkPriority === 'lan' ? 'wan' : 'lan');
  }, [activeNetworkPriority, handleChooseNetworkPriority]);

  return {
    networkPriorityPrompt,
    setNetworkPriorityPrompt: setNetworkPriorityPrompt as Dispatch<SetStateAction<RemoteWindowNetworkPriorityPromptState | null>>,
    activeNetworkPriority,
    applyNetworkPriorityLww,
    handleToggleNetworkPriority,
    backgroundReconnectMessage,
    setBackgroundReconnectMessage,
    scheduleBackgroundReconnectMessage,
    handleBackgroundReconnect,
    handleChooseNetworkPriority,
  };
}

export function RemoteWindowRuntimeStatusOverlays(props: {
  backgroundReconnectMessage: string | null;
  showReconnectingBadge: boolean;
  networkPriorityPrompt: RemoteWindowNetworkPriorityPromptState | null;
  onChooseNetworkPriority: (primaryNetwork: 'lan' | 'wan') => void;
}) {
  const {
    backgroundReconnectMessage,
    showReconnectingBadge,
    networkPriorityPrompt,
    onChooseNetworkPriority,
  } = props;

  return (
    <>
      {backgroundReconnectMessage && showReconnectingBadge ? (
        <div
          data-testid="remote-window-reconnecting-corner-badge"
          style={{
            position: 'fixed',
            top: 52,
            right: 14,
            zIndex: 10001,
            padding: '4px 10px',
            borderRadius: 999,
            fontSize: 12,
            background: 'rgba(15, 23, 42, 0.82)',
            color: '#fde68a',
            border: '1px solid rgba(251, 191, 36, 0.45)',
            pointerEvents: 'none',
          }}
        >
          {backgroundReconnectMessage}
        </div>
      ) : null}
      {networkPriorityPrompt ? (
        <div
          data-testid="remote-window-network-priority-prompt"
          style={{
            position: 'fixed',
            top: 64,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 10002,
            maxWidth: '92vw',
            padding: '10px 14px',
            borderRadius: 10,
            background: 'rgba(15, 23, 42, 0.94)',
            color: '#f8fafc',
            border: '1px solid rgba(56, 189, 248, 0.45)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ fontSize: 12 }}>{networkPriorityPrompt.message}</div>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
            <button
              type="button"
              data-testid="remote-window-priority-choose-lan"
              onClick={() => onChooseNetworkPriority('lan')}
              style={{ padding: '6px 12px', borderRadius: 6, border: 'none', background: '#0284c7', color: '#fff', fontSize: 12 }}
            >
              以局域网为主
            </button>
            <button
              type="button"
              data-testid="remote-window-priority-choose-wan"
              onClick={() => onChooseNetworkPriority('wan')}
              style={{ padding: '6px 12px', borderRadius: 6, border: '1px solid rgba(148,163,184,0.4)', background: 'transparent', color: '#e2e8f0', fontSize: 12 }}
            >
              以广域网为主
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}
