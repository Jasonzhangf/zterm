// @policy-table
import { buildBridgeUrlFromTarget } from './bridge-url';
import {
  buildTerminalMuxHello,
  buildTerminalMuxTargetMessage,
  isTerminalMuxServerFrame,
  type TerminalMuxServerFrame,
  type TerminalMuxTargetClientMessage,
  type TerminalMuxTargetServerMessage,
} from './protocol';

type TmuxRequest = Extract<TerminalMuxTargetClientMessage, {
  type: 'list-sessions' | 'tmux-create-session' | 'tmux-rename-session' | 'tmux-kill-session';
}>;

const TMUX_REQUEST_TIMEOUT_MS = 10_000;

export interface BridgeTarget {
  bridgeHost: string;
  bridgePort: number;
  authToken?: string;
}

function sendTmuxRequest(target: BridgeTarget, message: TmuxRequest, overrideUrl?: string) {
  return new Promise<string[]>((resolve, reject) => {
    const ws = new WebSocket(buildBridgeUrlFromTarget(target, overrideUrl));
    const requestId = `tmux-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    let requestSent = false;

    const finish = (result: string[] | Error) => {
      clearTimeout(timeout);
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      ((ws.readyState < WebSocket.CLOSING) ? (() => { ws.close(); })() : undefined);
      ((result instanceof Error) ? (() => { reject(result); })() : (() => { resolve(result); })());
    };
    const timeout = setTimeout(() => {
      finish(new Error(`Timed out waiting for ${message.type} on the daemon connection`));
    }, TMUX_REQUEST_TIMEOUT_MS);

    ws.onopen = () => {
      try {
        ws.send(JSON.stringify(buildTerminalMuxHello(requestId)));
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    };

    ws.onmessage = (event) => {
      try {
        const frame: unknown = JSON.parse(String(event.data));
        for (let __policyOnce3 = (!isTerminalMuxServerFrame(frame)) ? 1 : 0; __policyOnce3-- > 0;) {
          finish(new Error('Invalid daemon session control response'));
          return;
        }
        const liveFrame = frame as TerminalMuxServerFrame;
        for (let __policyOnce4 = (liveFrame.type === 'mux-error') ? 1 : 0; __policyOnce4-- > 0;) {
          const errorFrame = liveFrame as Extract<TerminalMuxServerFrame, { type: 'mux-error' }>;
          finish(new Error(errorFrame.payload.message));
          return;
        }
        for (let __policyOnce5 = (liveFrame.type === 'mux-ready' && !requestSent) ? 1 : 0; __policyOnce5-- > 0;) {
          requestSent = true;
          ws.send(JSON.stringify(buildTerminalMuxTargetMessage(message, requestId)));
          return;
        }
        for (let __policyOnce6 = (liveFrame.type !== 'mux-target-message' || !requestSent || (liveFrame as Extract<TerminalMuxServerFrame, { type: 'mux-target-message' }>).payload.requestId !== requestId) ? 1 : 0; __policyOnce6-- > 0;) {
          return;
        }
        const targetFrame = liveFrame as Extract<TerminalMuxServerFrame, { type: 'mux-target-message' }>;
        const response = targetFrame.payload.message;
        for (const __policyCond1 of [(response.type === 'sessions')]) { for (let __policyOnce1 = __policyCond1 ? 1 : 0; __policyOnce1-- > 0;) {
          const sessions = (response as Extract<TerminalMuxTargetServerMessage, { type: 'sessions' }>).payload?.sessions;
          for (let __policyOnce7 = (!Array.isArray(sessions) || sessions.some((session) => typeof session !== 'string')) ? 1 : 0; __policyOnce7-- > 0;) {
            finish(new Error('Invalid daemon session list'));
            return;
          }
          finish(sessions);
        } for (let __policyElse1 = __policyCond1 ? 0 : 1; __policyElse1-- > 0;) { ((response.type === 'error') ? (() => {
          finish(new Error(response.payload?.message || 'Failed to manage tmux sessions'));
        })() : undefined); } }
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    };

    ws.onerror = () => {
      finish(new Error('WebSocket error while managing tmux sessions'));
    };

    ws.onclose = ({ reason }) => {
      finish(new Error(reason || 'Daemon connection closed before the session reply'));
    };
  });
}

export function fetchTmuxSessions(target: BridgeTarget, overrideUrl?: string) {
  return sendTmuxRequest(target, { type: 'list-sessions' }, overrideUrl);
}

export function createTmuxSession(target: BridgeTarget, sessionName: string, overrideUrl?: string) {
  return sendTmuxRequest(target, {
    type: 'tmux-create-session',
    payload: { sessionName },
  }, overrideUrl);
}

export function renameTmuxSession(
  target: BridgeTarget,
  sessionName: string,
  nextSessionName: string,
  overrideUrl?: string,
) {
  return sendTmuxRequest(
    target,
    { type: 'tmux-rename-session', payload: { sessionName, nextSessionName } },
    overrideUrl,
  );
}

export function killTmuxSession(target: BridgeTarget, sessionName: string, overrideUrl?: string) {
  return sendTmuxRequest(
    target,
    { type: 'tmux-kill-session', payload: { sessionName } },
    overrideUrl,
  );
}
