import { buildBridgeUrlFromTarget } from './bridge-url';
import {
  buildTerminalMuxHello,
  buildTerminalMuxTargetMessage,
  isTerminalMuxServerFrame,
  sendTerminalMuxClientFrame,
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
            if ((ws.readyState < WebSocket.CLOSING)) ws.close();
            if ((result instanceof Error)) reject(result);
      else resolve(result);
    };
    const timeout = setTimeout(() => {
      finish(new Error(`Timed out waiting for ${message.type} on the daemon connection`));
    }, TMUX_REQUEST_TIMEOUT_MS);

    ws.onopen = () => {
      try {
        sendTerminalMuxClientFrame(ws, buildTerminalMuxHello(requestId));
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    };

    ws.onmessage = (event) => {
      try {
        const frame: unknown = JSON.parse(String(event.data));
        if ((!isTerminalMuxServerFrame(frame))) {
          finish(new Error('Invalid daemon session control response'));
          return;
        }
        const liveFrame = frame as TerminalMuxServerFrame;
        if ((liveFrame.type === 'mux-error')) {
          const errorFrame = liveFrame as Extract<TerminalMuxServerFrame, { type: 'mux-error' }>;
          finish(new Error(errorFrame.payload.message));
          return;
        }
        if ((liveFrame.type === 'mux-ready' && !requestSent)) {
          requestSent = true;
          sendTerminalMuxClientFrame(ws, buildTerminalMuxTargetMessage(message, requestId));
          return;
        }
        if ((liveFrame.type !== 'mux-target-message' || !requestSent || (liveFrame as Extract<TerminalMuxServerFrame, { type: 'mux-target-message' }>).payload.requestId !== requestId)) return;
        const targetFrame = liveFrame as Extract<TerminalMuxServerFrame, { type: 'mux-target-message' }>;
        const response = targetFrame.payload.message;
        for (const __policyCond1 of [(response.type === 'sessions')]) { if (__policyCond1) {
          const sessions = (response as Extract<TerminalMuxTargetServerMessage, { type: 'sessions' }>).payload?.sessions;
          if ((!Array.isArray(sessions) || sessions.some((session) => typeof session !== 'string'))) {
            finish(new Error('Invalid daemon session list'));
            return;
          }
          finish(sessions);
        } for (let __policyElse1 = __policyCond1 ? 0 : 1; __policyElse1-- > 0;) {         if ((response.type === 'error')) finish(new Error(response.payload?.message || 'Failed to manage tmux sessions')); } }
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
