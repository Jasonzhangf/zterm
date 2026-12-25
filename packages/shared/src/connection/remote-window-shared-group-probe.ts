// @policy-pep
import { buildBridgeUrlFromTarget } from './bridge-url';
import {
  buildTerminalMuxHello,
  type RemoteWindowActiveEncoderGroup,
} from './protocol';
import type { BridgeTarget } from './tmux-sessions';

export type HostSharedGroupStatus = 'live' | 'saved' | 'none' | 'loading' | 'error';

export interface HostSharedGroupMemberSummary {
  readonly targetId: string;
  readonly title: string;
}

export interface HostSharedGroupSummary {
  readonly status: HostSharedGroupStatus;
  readonly groupId?: string;
  readonly title?: string;
  readonly subscriberCount: number;
  readonly members: readonly HostSharedGroupMemberSummary[];
  readonly checkedAt: number;
}

function summarizeGroupMembers(
  group: RemoteWindowActiveEncoderGroup,
): HostSharedGroupMemberSummary[] {
  return group.members
    .map((member) => ({
      targetId: String(member.targetId || ''),
      title: String(member.title || member.targetId || '').trim(),
    }))
    .filter((member) => Boolean(member.targetId || member.title));
}

export function extractCanonicalHostSharedGroup(
  activeGroups: readonly RemoteWindowActiveEncoderGroup[] | undefined,
  checkedAt = Date.now(),
): HostSharedGroupSummary {
const list = Array.isArray(activeGroups) ? activeGroups : [];
const liveGroup = list.find(
    (g) => g.kind === 'app-group' && !g.suggested && Array.isArray(g.members) && g.members.length >= 2,
  );
if ((liveGroup)) {
  return {
    status: 'live',
    groupId: liveGroup.groupId,
    title: liveGroup.title,
    subscriberCount: Math.max(0, Number(liveGroup.subscriberCount) || 0),
    members: summarizeGroupMembers(liveGroup),
    checkedAt,
  };
}
{
  const savedGroup = list.find(
      (g) =>
        g.kind === 'app-group'
        && g.suggested === true
        && typeof g.groupId === 'string'
        && g.groupId.startsWith('saved-app-group:')
        && Array.isArray(g.members)
        && g.members.length >= 2,
    );
    if ((savedGroup)) {
    return {
      status: 'saved',
      groupId: savedGroup.groupId,
      title: savedGroup.title,
      subscriberCount: 0,
      members: summarizeGroupMembers(savedGroup),
      checkedAt,
    };
  }
  return {
      status: 'none',
      subscriberCount: 0,
      members: [],
      checkedAt,
    };
}
}

export function fetchHostRemoteWindowSharedGroup(
  target: BridgeTarget,
  timeoutMs = 4000,
  overrideUrl?: string,
): Promise<HostSharedGroupSummary> {
  return new Promise<HostSharedGroupSummary>((resolve, reject) => {
    let ws: WebSocket;
    try {
      ws = new WebSocket(buildBridgeUrlFromTarget(target, overrideUrl));
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    const requestId = `rw-group-probe-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    let requestSent = false;
    let settled = false;

    const finish = (result: HostSharedGroupSummary | Error) => {
if ((settled)) return;
settled = true;
clearTimeout(timeout);
ws.onopen = null;
ws.onmessage = null;
ws.onerror = null;
ws.onclose = null;
if ((ws.readyState < WebSocket.CLOSING)) {
  try {
    ws.close();
  } catch {
    // ignore close errors on completed probe
  }
}
if ((result instanceof Error)) { reject(result); } else { resolve(result); }
};

    const timeout = setTimeout(() => {
      finish(new Error('Timed out waiting for remote-window shared group probe'));
    }, Math.max(500, timeoutMs));

    const catalogFrame = {
      type: 'mux-target-message',
      payload: {
        requestId,
        message: {
          type: 'remote-window-targets-request',
          payload: { requestId },
        },
      },
    };

    ws.onopen = () => {
      try {
        ws.send(JSON.stringify(buildTerminalMuxHello(requestId)));
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    };

    ws.onmessage = (event) => {
      try {
        const frame = JSON.parse(String(event.data)) as {
          type?: string;
          payload?: {
            message?: string | { type?: string; payload?: Record<string, unknown> };
          };
        } | null;
                if ((!frame || typeof frame !== 'object' || typeof frame.type !== 'string')) {
          return;
        }
        const liveFrame = frame!;
                if ((liveFrame.type === 'mux-error')) {
          const msg = typeof liveFrame.payload?.message === 'string'
            ? liveFrame.payload.message
            : 'Mux error during shared group probe';
          finish(new Error(msg));
          return;
        }
                if ((liveFrame.type === 'mux-ready' && !requestSent)) {
          requestSent = true;
          ws.send(JSON.stringify(catalogFrame));
          return;
        }
                if ((liveFrame.type !== 'mux-target-message' || !requestSent)) {
          return;
        }
        const response = liveFrame.payload?.message;
                if ((!response || typeof response === 'string')) {
          return; 
        }
        const liveResponse = response as { type?: string; payload?: Record<string, unknown> };
                if ((liveResponse.type === 'remote-window-targets-response')) {
        const activeGroups = liveResponse.payload?.activeGroups as readonly RemoteWindowActiveEncoderGroup[] | undefined;
        finish(extractCanonicalHostSharedGroup(activeGroups));
        } else {
                if ((liveResponse.type === 'remote-window-error' || liveResponse.type === 'error')) {
        const msg = typeof liveResponse.payload?.message === 'string'
          ? liveResponse.payload.message
          : 'Failed to read remote-window shared group';
        finish(new Error(msg));
        }
        }
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    };

    ws.onerror = () => {
      finish(new Error('WebSocket error while probing remote-window shared group'));
    };

    ws.onclose = ({ reason }) => {
      finish(new Error(reason || 'Daemon connection closed before shared group reply'));
    };
  });
}
