// @policy-table
import { useCallback, useLayoutEffect, useRef, type MutableRefObject } from 'react';
import { readSystemClipboardText, writeSystemClipboardText } from '../components/terminal/useQuickBarClipboard';
import type { RemoteWindowInputContext } from '../lib/plugin-remote-window/remote-window-contract';
import {
  buildRemoteWindowKeyInputEventsFromSequence,
  buildRemoteWindowKeyboardInputEvents,
  buildRemoteWindowTextInputEvents,
} from '../lib/remote-window-input-mapping';
import { runtimeDebug } from '../lib/runtime-debug';
import type { RemoteWindowInputEventPayload } from '../lib/types';
import type { RemoteWindowInputDebugSource } from './terminal-page-debug-helpers';
import type { TerminalPageProps } from './terminal-page-types';

export interface UseTerminalRemoteWindowInputBridgeOptions {
  remoteWindowInputContextRef: MutableRefObject<RemoteWindowInputContext | null>;
  terminalActionSessionId: string | null;
  terminalKeyboardRequested: boolean;
  keepTerminalInputFocused: () => void;
  onSendRemoteWindowInput?: TerminalPageProps['onSendRemoteWindowInput'];
  onRequestRemoteClipboardText?: TerminalPageProps['onRequestRemoteClipboardText'];
  onQuickActionInput?: TerminalPageProps['onQuickActionInput'];
  onSessionDraftChange?: TerminalPageProps['onSessionDraftChange'];
  onSessionDraftSend?: TerminalPageProps['onSessionDraftSend'];
  recordRemoteWindowInputDebug: (entry: {
    source: RemoteWindowInputDebugSource;
    sent: boolean;
    sessionId: string;
    streamId: string;
    targetId: string;
    event: RemoteWindowInputEventPayload['event'];
  }) => void;
}

export function useTerminalRemoteWindowInputBridge({
  remoteWindowInputContextRef,
  terminalActionSessionId,
  terminalKeyboardRequested,
  keepTerminalInputFocused,
  onSendRemoteWindowInput,
  onRequestRemoteClipboardText,
  onQuickActionInput,
  onSessionDraftChange,
  onSessionDraftSend,
  recordRemoteWindowInputDebug,
}: UseTerminalRemoteWindowInputBridgeOptions) {
  const emitRemoteWindowInputEvents = useCallback((
    events: Array<RemoteWindowInputEventPayload['event']>,
    source: Exclude<RemoteWindowInputDebugSource, 'overlay'>,
  ) => {
const context = remoteWindowInputContextRef.current;
return (!context) ? (() => {
      return false;
    })() : (() => {
runtimeDebug('desktop.remote_window_stream.input.route', {
      source,
      sessionId: context.sessionId,
      streamId: context.streamId,
      targetId: context.targetId,
      targetKind: context.targetKind,
      inputTargetKind: context.inputTargetKind,
      inputRoute: context.inputRoute,
      focusPolicy: context.focusPolicy,
      eventCount: events.length,
    });
return (events.length === 0) ? (() => {
      return true;
    })() : (() => {
const recordDebug = (event: RemoteWindowInputEventPayload['event'], sent: boolean) => {
      recordRemoteWindowInputDebug({
        source,
        sent,
        sessionId: context.sessionId,
        streamId: context.streamId,
        targetId: context.targetId,
        event,
      });
    };
return (!onSendRemoteWindowInput) ? (() => {
      events.forEach((event) => {
        recordDebug(event, false);
      });
      return true;
    })() : (() => {
events.forEach((event) => {
      onSendRemoteWindowInput(context.sessionId, {
        streamId: context.streamId,
        targetId: context.targetId,
        event,
      });
      recordDebug(event, true);
    });
return true;
})();
})();
})();
}, [onSendRemoteWindowInput, recordRemoteWindowInputDebug, remoteWindowInputContextRef]);

  const clipboardRequest = useRef(0);
  useLayoutEffect(() => () => { clipboardRequest.current++; }, []);
  const handleRemoteClipboard = useCallback(async (direction: 'pull' | 'paste') => {
const request = ++clipboardRequest.current;
const context = remoteWindowInputContextRef.current;
return (!context) ? (() => { throw new Error('请先选中可输入的串流窗口'); })() : (async () => {
const assertCurrent = () => {
return (request !== clipboardRequest.current || context !== remoteWindowInputContextRef.current) ? (() => { throw new Error('串流窗口已切换，请重试'); })() : (() => {
})();
};
return (direction === 'pull') ? (async () => {
return (!onRequestRemoteClipboardText) ? (() => { throw new Error('当前连接不支持读取主机剪贴板'); })() : (async () => {
const text = await onRequestRemoteClipboardText(context.sessionId);
assertCurrent();
await writeSystemClipboardText(text);
return;
})();
})() : (!onSendRemoteWindowInput) ? (() => { throw new Error('当前窗口不支持输入'); })() : (async () => {
const text = await readSystemClipboardText();
assertCurrent();
return (!text) ? (() => { throw new Error('手机剪贴板没有文字'); })() : (async () => {
emitRemoteWindowInputEvents(buildRemoteWindowTextInputEvents(text), 'quickbar-sequence');
})();
})();
})();
}, [remoteWindowInputContextRef, onRequestRemoteClipboardText, onSendRemoteWindowInput, emitRemoteWindowInputEvents]);

  const handleQuickBarSendSequence = useCallback((sequence: string) => {
const context = remoteWindowInputContextRef.current;
for (let __policyOnce1 = (context && sequence === '\x16' && context.pasteShortcut === 'ctrl+v') ? 1 : 0; __policyOnce1-- > 0;) {
      for (let __policyOnce1 = (emitRemoteWindowInputEvents(
        [
          { kind: 'key', phase: 'down', key: 'v', code: 'KeyV', ctrlKey: true },
          { kind: 'key', phase: 'up', key: 'v', code: 'KeyV', ctrlKey: true },
        ],
        'quickbar-sequence',
      )) ? 1 : 0; __policyOnce1-- > 0;) {
        return;
      }
    }
return (emitRemoteWindowInputEvents(
      buildRemoteWindowKeyInputEventsFromSequence(sequence),
      'quickbar-sequence',
    )) ? (() => {
      return;
    })() : (() => {
onQuickActionInput?.(sequence, terminalActionSessionId || undefined);
((terminalKeyboardRequested) ? (() => {
      keepTerminalInputFocused();
    })() : undefined);
})();
}, [
    emitRemoteWindowInputEvents,
    keepTerminalInputFocused,
    onQuickActionInput,
    remoteWindowInputContextRef,
    terminalActionSessionId,
    terminalKeyboardRequested,
  ]);

  const handleQuickBarRemoteKeyboardInput = useCallback((input: {
    key: string;
    code: string;
    metaKey?: boolean;
    ctrlKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
  }) => {
    emitRemoteWindowInputEvents(buildRemoteWindowKeyboardInputEvents(input), 'quickbar-sequence');
  }, [emitRemoteWindowInputEvents]);

  const handleQuickBarSessionDraftChange = useCallback((value: string) => {
    onSessionDraftChange?.(value, terminalActionSessionId || undefined);
  }, [onSessionDraftChange, terminalActionSessionId]);

  const handleQuickBarSessionDraftSend = useCallback((value: string) => {
return (emitRemoteWindowInputEvents(
      buildRemoteWindowKeyInputEventsFromSequence(value),
      'quickbar-draft',
    )) ? (() => {
      return;
    })() : (() => {
onSessionDraftSend?.(value, terminalActionSessionId || undefined);
((terminalKeyboardRequested) ? (() => {
      keepTerminalInputFocused();
    })() : undefined);
})();
}, [
    emitRemoteWindowInputEvents,
    keepTerminalInputFocused,
    onSessionDraftSend,
    terminalActionSessionId,
    terminalKeyboardRequested,
  ]);

  return {
    handleRemoteClipboard,
    emitRemoteWindowInputEvents,
    handleQuickBarSendSequence,
    handleQuickBarRemoteKeyboardInput,
    handleQuickBarSessionDraftChange,
    handleQuickBarSessionDraftSend,
  };
}
