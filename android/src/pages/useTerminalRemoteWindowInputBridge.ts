import { useCallback, type MutableRefObject } from 'react';
import type { RemoteWindowInputContext } from '../lib/plugin-remote-window/remote-window-contract';
import {
  buildRemoteWindowKeyInputEventsFromSequence,
  buildRemoteWindowKeyboardInputEvents,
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
    if (!context) {
      return false;
    }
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
    if (events.length === 0) {
      return true;
    }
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
    if (!onSendRemoteWindowInput) {
      events.forEach((event) => {
        recordDebug(event, false);
      });
      return true;
    }
    events.forEach((event) => {
      onSendRemoteWindowInput(context.sessionId, {
        streamId: context.streamId,
        targetId: context.targetId,
        event,
      });
      recordDebug(event, true);
    });
    return true;
  }, [onSendRemoteWindowInput, recordRemoteWindowInputDebug, remoteWindowInputContextRef]);

  const handleQuickBarSendSequence = useCallback((sequence: string) => {
    const context = remoteWindowInputContextRef.current;
    if (context && sequence === '\x16' && context.pasteShortcut === 'ctrl+v') {
      if (emitRemoteWindowInputEvents(
        [
          { kind: 'key', phase: 'down', key: 'v', code: 'KeyV', ctrlKey: true },
          { kind: 'key', phase: 'up', key: 'v', code: 'KeyV', ctrlKey: true },
        ],
        'quickbar-sequence',
      )) {
        return;
      }
    }
    if (emitRemoteWindowInputEvents(
      buildRemoteWindowKeyInputEventsFromSequence(sequence),
      'quickbar-sequence',
    )) {
      return;
    }
    onQuickActionInput?.(sequence, terminalActionSessionId || undefined);
    if (terminalKeyboardRequested) {
      keepTerminalInputFocused();
    }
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
    if (emitRemoteWindowInputEvents(
      buildRemoteWindowKeyInputEventsFromSequence(value),
      'quickbar-draft',
    )) {
      return;
    }
    onSessionDraftSend?.(value, terminalActionSessionId || undefined);
    if (terminalKeyboardRequested) {
      keepTerminalInputFocused();
    }
  }, [
    emitRemoteWindowInputEvents,
    keepTerminalInputFocused,
    onSessionDraftSend,
    terminalActionSessionId,
    terminalKeyboardRequested,
  ]);

  return {
    emitRemoteWindowInputEvents,
    handleQuickBarSendSequence,
    handleQuickBarRemoteKeyboardInput,
    handleQuickBarSessionDraftChange,
    handleQuickBarSessionDraftSend,
  };
}
