// @policy-table
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import type {
  RemoteWindowInputContext,
  RemoteWindowVideoDebugSnapshot,
} from '../lib/plugin-remote-window/remote-window-contract';
import type { RemoteWindowInputDebugSnapshot } from '../lib/plugin-debug-console/debug-console-contract';
import {
  REMOTE_WINDOW_INPUT_PERMISSION_DENIED,
  type RemoteWindowControlMessage,
  type RemoteWindowInputDeliveryOutcomeV1,
} from '../lib/remote-window-message-runtime';
import {
  abbreviateRemoteWindowDebugId,
  createRemoteWindowInputDebugSnapshot,
  formatRemoteWindowInputDebugEvent,
  formatRemoteWindowInputDebugPoint,
  formatRemoteWindowVideoDebug,
  incrementRemoteWindowInputDebugCounts,
  projectRemoteWindowInputDebugContext,
  truncateRemoteWindowInputResult,
  type RemoteWindowInputDebugEvent,
} from './terminal-page-debug-helpers';

export interface RemoteWindowStreamInvalidation {
  streamId: string;
  message: string;
  nonce: number;
}

export interface RemoteWindowInputNotice {
  tone: 'warning' | 'error';
  title: string;
  message: string;
  nonce: number;
}

export interface UseTerminalRemoteWindowDebugOptions {
  remoteWindowInputContext: RemoteWindowInputContext | null;
  remoteWindowInputContextRef: MutableRefObject<RemoteWindowInputContext | null>;
  onRemoteWindowMessage?: (handler: (msg: RemoteWindowControlMessage) => void) => () => void;
  onRemoteWindowInputOutcome?: (handler: (outcome: RemoteWindowInputDeliveryOutcomeV1) => void) => () => void;
}

export function useTerminalRemoteWindowDebug({
  remoteWindowInputContext,
  remoteWindowInputContextRef,
  onRemoteWindowMessage,
  onRemoteWindowInputOutcome,
}: UseTerminalRemoteWindowDebugOptions) {
  const [remoteWindowStreamInvalidation, setRemoteWindowStreamInvalidation] =
    useState<RemoteWindowStreamInvalidation | null>(null);
  const [remoteWindowInputNotice, setRemoteWindowInputNotice] =
    useState<RemoteWindowInputNotice | null>(null);
  const remoteWindowInputDebugRef = useRef<RemoteWindowInputDebugSnapshot>(
    createRemoteWindowInputDebugSnapshot(),
  );

  useEffect(() => {
    remoteWindowInputContextRef.current = remoteWindowInputContext;
    remoteWindowInputDebugRef.current = {
      ...remoteWindowInputDebugRef.current,
      ...projectRemoteWindowInputDebugContext(remoteWindowInputContext),
    };
  }, [remoteWindowInputContext, remoteWindowInputContextRef]);

  const recordRemoteWindowInputDebug = useCallback((debug: RemoteWindowInputDebugEvent) => {
    const context = remoteWindowInputContextRef.current;
    const contextProjection = projectRemoteWindowInputDebugContext(context);
    remoteWindowInputDebugRef.current = {
      ...remoteWindowInputDebugRef.current,
      ...contextProjection,
      sessionId: abbreviateRemoteWindowDebugId(debug.sessionId || context?.sessionId || null),
      streamId: abbreviateRemoteWindowDebugId(debug.streamId || context?.streamId || null),
      targetId: abbreviateRemoteWindowDebugId(debug.targetId || context?.targetId || null),
      lastSource: debug.source,
      lastEvent: formatRemoteWindowInputDebugEvent(debug.event),
      lastSent: debug.sent,
      lastAt: Date.now(),
      lastPoint: formatRemoteWindowInputDebugPoint(debug.event),
      counts: incrementRemoteWindowInputDebugCounts(remoteWindowInputDebugRef.current.counts, debug.event),
    };
  }, [remoteWindowInputContextRef]);

  const recordRemoteWindowInputResultDebug = useCallback((msg: RemoteWindowControlMessage) => {
return (msg.type === 'remote-window-input-ack') ? (() => {
      const error = msg.control.error;
      ((error?.code === 'remote_window_input_stream_missing' && msg.payload.streamId) ? (() => {
        setRemoteWindowStreamInvalidation({
          streamId: msg.payload.streamId,
          message: error.message,
          nonce: Date.now(),
        });
      })() : undefined);
      return;
    })() : (msg.type === 'remote-window-error' && msg.payload.code === 'remote_window_stream_quality_missing' && msg.payload.streamId) ? (() => {
      setRemoteWindowStreamInvalidation({
        streamId: msg.payload.streamId,
        message: msg.payload.message || 'remote window stream is not active',
        nonce: Date.now(),
      });
      return;
    })() : (() => {
((msg.type === 'remote-window-stream-focus-result' && msg.payload.phase === 'error' && msg.payload.code === 'remote_window_stream_missing' && msg.payload.streamId) ? (() => {
      setRemoteWindowStreamInvalidation({
        streamId: msg.payload.streamId,
        message: msg.payload.message || 'remote window stream is not active',
        nonce: Date.now(),
      });
    })() : undefined);
})();
}, []);

  const recordRemoteWindowInputOutcome = useCallback((outcome: RemoteWindowInputDeliveryOutcomeV1) => {
const context = remoteWindowInputContextRef.current;
const currentCounts = remoteWindowInputDebugRef.current.counts;
const delivered = outcome.status === 'delivered';
const label = outcome.status === 'delivered' ? 'ACK' : outcome.status === 'cancelled' ? 'CANCEL' : 'NAK';
remoteWindowInputDebugRef.current = {
      ...remoteWindowInputDebugRef.current,
      ...projectRemoteWindowInputDebugContext(context),
      streamId: abbreviateRemoteWindowDebugId(outcome.streamId || context?.streamId || null),
      targetId: abbreviateRemoteWindowDebugId(outcome.targetId || context?.targetId || null),
      lastResult: `${label} ${abbreviateRemoteWindowDebugId(outcome.sequence)} ${outcome.source}/${outcome.execution}${outcome.error ? ` ${outcome.error.code} ${truncateRemoteWindowInputResult(outcome.error.message)}` : ''}`,
      lastResultAt: Date.now(),
      counts: {
        ...currentCounts,
        accepted: currentCounts.accepted + (delivered ? 1 : 0),
        error: currentCounts.error + (delivered ? 0 : 1),
      },
    };
return (outcome.status === 'delivered') ? (() => {
      return;
    })() : (context && (context.streamId !== outcome.streamId || context.targetId !== outcome.targetId)) ? (() => {
      return;
    })() : (outcome.status === 'cancelled') ? (() => {
      setRemoteWindowInputNotice({
        tone: 'warning',
        title: '输入已取消',
        message: outcome.execution === 'not-dispatched'
          ? '未发送的输入已取消。'
          : '已发送的输入被取消，远端是否已执行尚未确认。',
        nonce: Date.now(),
      });
      return;
    })() : (() => {
const permissionDenied = outcome.error?.code === REMOTE_WINDOW_INPUT_PERMISSION_DENIED;
setRemoteWindowInputNotice({
      tone: 'error',
      title: permissionDenied ? '远端未授权输入' : '输入未送达',
      message: outcome.execution === 'not-dispatched'
        ? permissionDenied && outcome.error?.message
          ? truncateRemoteWindowInputResult(outcome.error.message)
          : '远端未执行该输入。'
        : outcome.error?.message
          ? `远端是否已执行该输入尚未确认：${truncateRemoteWindowInputResult(outcome.error.message)}`
          : '远端是否已执行该输入尚未确认。',
      nonce: Date.now(),
    });
})();
}, [remoteWindowInputContextRef]);

  const recordRemoteWindowVideoDebug = useCallback((snapshot: RemoteWindowVideoDebugSnapshot) => {
    remoteWindowInputDebugRef.current = {
      ...remoteWindowInputDebugRef.current,
      video: formatRemoteWindowVideoDebug(snapshot),
    };
  }, []);

  const getRemoteWindowInputDebug = useCallback(() => remoteWindowInputDebugRef.current, []);

  useEffect(() => {
return (!onRemoteWindowMessage) ? (() => {
      return undefined;
    })() : (() => {
return onRemoteWindowMessage((msg) => {
      recordRemoteWindowInputResultDebug(msg);
    });
})();
}, [onRemoteWindowMessage, recordRemoteWindowInputResultDebug]);

  useEffect(() => {
return (!onRemoteWindowInputOutcome) ? (() => {
      return undefined;
    })() : (() => {
return onRemoteWindowInputOutcome((outcome) => {
      recordRemoteWindowInputOutcome(outcome);
    });
})();
}, [onRemoteWindowInputOutcome, recordRemoteWindowInputOutcome]);

  useEffect(() => {
return (!remoteWindowInputNotice) ? (() => {
      return undefined;
    })() : (() => {
const timer = window.setTimeout(() => {
      setRemoteWindowInputNotice((current) => (current?.nonce === remoteWindowInputNotice.nonce ? null : current));
    }, 3600);
return () => window.clearTimeout(timer);
})();
}, [remoteWindowInputNotice]);

  return {
    remoteWindowStreamInvalidation,
    remoteWindowInputNotice,
    setRemoteWindowInputNotice,
    remoteWindowInputDebugRef,
    recordRemoteWindowInputDebug,
    recordRemoteWindowVideoDebug,
    getRemoteWindowInputDebug,
  };
}
