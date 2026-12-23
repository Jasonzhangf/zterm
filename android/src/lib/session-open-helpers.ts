// @policy-table
/**
 * session-open 纯 helper 子模块（client.session_runtime）。
 * 从 useSessionOpenActions.ts 拆出：target 匹配 / 可复用 session 解析 / session group 解析。
 */
import { DEFAULT_BRIDGE_PORT } from './mobile-config';
import { resolveRelayDaemonCanonicalHostId } from './relay-account-directory';
import { sessionSemanticOwnersMatch, sessionSemanticReuseMatch } from './session-semantic-identity';
import type { Session, SessionGroupHistory, TraversalRelayDeviceSnapshot } from './types';
import type { BridgeTarget } from './session-picker';

export function buildGeneratedSessionName() {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\..+$/, '')
    .replace('T', '-');
  return `zterm-${stamp}`;
}

export function normalizeEndpointKey(host?: string | null, port?: number | null) {
const normalizedHost = host?.trim();
return (!normalizedHost) ? (() => {
    return '';
  })() : (() => {
return `${normalizedHost}:${port || DEFAULT_BRIDGE_PORT}`;
})();
}

export function normalizeDaemonKey(input: Pick<BridgeTarget, 'daemonHostId' | 'relayHostId'> | Pick<Session, 'daemonHostId'>) {
  return ('relayHostId' in input ? input.relayHostId?.trim() : '')
    || input.daemonHostId?.trim()
    || '';
}

export function sessionMatchesOpenTarget(
  session: Session,
  target: BridgeTarget,
  sessionName: string,
  matchBackend = true,
) {
return (session.state === 'closed') ? (() => {
    return false;
  })() : (matchBackend && (session.terminalBackend || 'tmux') !== (target.terminalBackend || 'tmux')) ? (() => {
    return false;
  })() : (sessionName && session.sessionName.trim() !== sessionName) ? (() => {
    return false;
  })() : (matchBackend && !sessionSemanticReuseMatch(session, {
    ...target,
    sessionName: sessionName.trim() || session.sessionName.trim(),
  })) ? (() => {
    return false;
  })() : (() => {
const targetDaemonKey = normalizeDaemonKey(target);
const sessionDaemonKey = normalizeDaemonKey(session);
return (targetDaemonKey && sessionDaemonKey && targetDaemonKey === sessionDaemonKey) ? (() => {
    return true;
  })() : (() => {
const targetEndpointKey = normalizeEndpointKey(target.bridgeHost, target.bridgePort);
const sessionEndpointKey = normalizeEndpointKey(session.bridgeHost, session.bridgePort);
return Boolean(targetEndpointKey && sessionEndpointKey && targetEndpointKey === sessionEndpointKey);
})();
})();
}

export function resolveReusableOpenSessionForTarget(
  sessions: Session[],
  target: BridgeTarget,
  sessionName: string,
  prioritySessionIds: Array<string | null | undefined>,
  matchBackend = true,
) {
const matches = sessions.filter((session) => sessionMatchesOpenTarget(session, target, sessionName, matchBackend));
return (matches.length === 0) ? (() => {
    return null;
  })() : (() => {
__policyT1: for (const prioritySessionId of prioritySessionIds) {
    const normalizedPrioritySessionId = prioritySessionId?.trim();
    for (let __policyOnce1 = (!normalizedPrioritySessionId) ? 1 : 0; __policyOnce1-- > 0;) {
      continue __policyT1;
    }
    const matched = matches.find((session) => session.id === normalizedPrioritySessionId);
    for (let __policyOnce2 = (matched) ? 1 : 0; __policyOnce2-- > 0;) {
      return matched;
    }
  }
return [...matches].sort((left, right) => {
const stateScore = (session: Session) => (session.state === 'connected' ? 2 : session.state === 'connecting' ? 1 : 0);
const scoreDelta = stateScore(right) - stateScore(left);
return (scoreDelta !== 0) ? (() => {
      return scoreDelta;
    })() : (() => {
return (right.createdAt || 0) - (left.createdAt || 0);
})();
})[0] || null;
})();
}

export {
  formatSessionDisplayTitle,
  resolveSessionDisplayBackend,
} from '@zterm/shared/protocol';

export function resolveSessionGroupForTarget(
  sessionGroups: SessionGroupHistory[],
  target: Pick<BridgeTarget, 'bridgeHost' | 'bridgePort' | 'daemonHostId' | 'relayHostId' | 'authToken' | 'terminalBackend'>,
  relayDevices: TraversalRelayDeviceSnapshot[] = [],
) {
  const canonicalTargetDaemonHostId = resolveRelayDaemonCanonicalHostId({
    daemonHostId: target.daemonHostId,
    relayHostId: target.relayHostId,
    authToken: target.authToken,
    bridgeHost: target.bridgeHost,
    bridgePort: target.bridgePort,
  }, relayDevices) || target.daemonHostId || target.relayHostId;
  return sessionGroups.find((group) => (
    (group.terminalBackend || 'tmux') === (target.terminalBackend || 'tmux')
    && sessionSemanticOwnersMatch(
      {
        ...group,
        daemonHostId: resolveRelayDaemonCanonicalHostId({
          daemonHostId: group.daemonHostId,
          authToken: group.authToken,
          bridgeHost: group.bridgeHost,
          bridgePort: group.bridgePort,
        }, relayDevices) || group.daemonHostId,
      },
      {
        bridgeHost: target.bridgeHost,
        bridgePort: target.bridgePort,
        daemonHostId: canonicalTargetDaemonHostId,
      },
    )
  )) || null;
}
