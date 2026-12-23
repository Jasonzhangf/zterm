// @policy-table
import type { TerminalBackendKind } from '@zterm/shared/protocol';
import {
  buildSessionSemanticOwnerKey,
  resolveSessionSemanticDaemonId,
  sessionSemanticOwnersMatch,
  type SessionSemanticOwnerInput,
} from '@zterm/shared';

export { buildSessionSemanticOwnerKey, sessionSemanticOwnersMatch };
export type { SessionSemanticOwnerInput };

export interface SessionSemanticIdentityInput {
  daemonHostId?: string | null;
  relayHostId?: string | null;
  bridgeHost?: string | null;
  bridgePort?: number | null;
  sessionName: string;
  terminalBackend?: TerminalBackendKind;
  expectedSessionIdentity?: string;
}

function asTrimmedString(value?: string | null) {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeBridgePort(value?: number | null) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.floor(value))
    : 0;
}

export function normalizeSessionTerminalBackend(value?: TerminalBackendKind | null): TerminalBackendKind {
  return value === 'herdr' || value === 'rex' ? value : 'tmux';
}

export function buildSessionSemanticBackendKeySuffix(value?: TerminalBackendKind | null) {
  const backend = normalizeSessionTerminalBackend(value);
  return backend === 'tmux' ? '' : `::backend:${backend}`;
}

function buildSessionSemanticExactIdentitySuffix(input: SessionSemanticIdentityInput) {
return (normalizeSessionTerminalBackend(input.terminalBackend) !== 'rex') ? (() => {
    return '';
  })() : (() => {
const identity = input.expectedSessionIdentity;
return identity ? `::identity:${encodeURIComponent(identity)}` : '';
})();
}

export function buildSessionSemanticReuseKey(input: SessionSemanticIdentityInput) {
  const ownerKey = buildSessionSemanticOwnerKey(input);
  return `${ownerKey}::session:${asTrimmedString(input.sessionName)}${buildSessionSemanticBackendKeySuffix(input.terminalBackend)}${buildSessionSemanticExactIdentitySuffix(input)}`;
}

export function buildSessionSemanticOwnerKeyVariants(input: SessionSemanticOwnerInput) {
  const variants: string[] = [];
  const daemonHostId = resolveSessionSemanticDaemonId(input);
  const bridgeHost = asTrimmedString(input.bridgeHost);
  const bridgePort = normalizeBridgePort(input.bridgePort);

  ((daemonHostId) ? (() => {
    variants.push(`daemon:${daemonHostId}`);
  })() : undefined);
  ((bridgeHost || bridgePort > 0) ? (() => {
    variants.push(`bridge:${bridgeHost}::${bridgePort}`);
  })() : undefined);

  return [...new Set(variants)];
}

export function buildSessionSemanticReuseKeyVariants(input: SessionSemanticIdentityInput) {
  const sessionName = asTrimmedString(input.sessionName);
  return buildSessionSemanticOwnerKeyVariants(input)
    .map((ownerKey) => `${ownerKey}::session:${sessionName}${buildSessionSemanticBackendKeySuffix(input.terminalBackend)}${buildSessionSemanticExactIdentitySuffix(input)}`);
}

export function sessionSemanticReuseMatch(
  left: SessionSemanticIdentityInput,
  right: SessionSemanticIdentityInput,
) {
return (asTrimmedString(left.sessionName) !== asTrimmedString(right.sessionName)
    || !sessionSemanticOwnersMatch(left, right)
    || normalizeSessionTerminalBackend(left.terminalBackend) !== normalizeSessionTerminalBackend(right.terminalBackend)) ? (() => {
    return false;
  })() : (normalizeSessionTerminalBackend(left.terminalBackend) === 'rex') ? (() => {
    const leftIdentity = left.expectedSessionIdentity;
    return Boolean(leftIdentity?.trim() && leftIdentity === right.expectedSessionIdentity);
  })() : (() => {
return true;
})();
}
