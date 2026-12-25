// @policy-pep
import type { EditableHost, Host } from './types';
import type { TerminalBackendKind } from './protocol';
import { DEFAULT_BRIDGE_PORT } from './mobile-config';
import {
  formatBridgeEndpointLabel,
  resolveEffectiveBridgePort,
  resolveNormalizedBridgeHost,
} from './bridge-endpoint';

interface LegacyStoredHost {
  id?: unknown;
  createdAt?: unknown;
  name?: unknown;
  bridgeHost?: unknown;
  bridgePort?: unknown;
  daemonHostId?: unknown;
  sessionName?: unknown;
  terminalBackend?: unknown;
  expectedSessionIdentity?: unknown;
  authToken?: unknown;
  tailscaleHost?: unknown;
  ipv6Host?: unknown;
  ipv4Host?: unknown;
  signalUrl?: unknown;
  transportMode?: unknown;
  host?: unknown;
  port?: unknown;
  username?: unknown;
  authType?: unknown;
  password?: unknown;
  privateKey?: unknown;
  tags?: unknown;
  pinned?: unknown;
  lastConnected?: unknown;
  autoCommand?: unknown;
}

function asString(value: unknown, defaultValue = '') {
  return typeof value === 'string' ? value : defaultValue;
}

function asNumber(value: unknown, defaultValue: number) {
  return typeof value === 'number' && Number.isFinite(value) ? value : defaultValue;
}

function buildId() {
  return globalThis.crypto?.randomUUID?.() || `zterm-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function getResolvedSessionName(target: { sessionName?: string; name?: string }) {
const explicit = target.sessionName?.trim();
if ((explicit)) return explicit;
{
  const derivedName = target.name?.trim();
  return derivedName || 'zterm';
}
}

export function formatBridgeEndpoint(target: { bridgeHost: string; bridgePort: number }) {
  return formatBridgeEndpointLabel(target);
}

export function formatBridgeSessionTarget(target: {
  bridgeHost: string;
  bridgePort: number;
  sessionName?: string;
  name?: string;
}) {
  return `${formatBridgeEndpoint(target)} · ${getResolvedSessionName(target)}`;
}

function asTrimmedString(value?: string | null) {
  return typeof value === 'string' ? value.trim() : '';
}

export interface SessionSemanticOwnerInput {
  daemonHostId?: string | null;
  relayHostId?: string | null;
  bridgeHost?: string | null;
  bridgePort?: number | null;
}

function normalizeOwnerPort(value?: number | null) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

export function resolveSessionSemanticDaemonId(input: SessionSemanticOwnerInput) {
  return asTrimmedString(input.daemonHostId) || asTrimmedString(input.relayHostId);
}

export function sessionSemanticOwnersMatch(left: SessionSemanticOwnerInput, right: SessionSemanticOwnerInput) {
const leftDaemonId = resolveSessionSemanticDaemonId(left);
const rightDaemonId = resolveSessionSemanticDaemonId(right);
if ((leftDaemonId && rightDaemonId)) return leftDaemonId === rightDaemonId;
return asTrimmedString(left.bridgeHost) === asTrimmedString(right.bridgeHost)
    && normalizeOwnerPort(left.bridgePort) === normalizeOwnerPort(right.bridgePort);
}

export function buildSessionSemanticOwnerKey(input: SessionSemanticOwnerInput) {
const daemonHostId = resolveSessionSemanticDaemonId(input);
if ((daemonHostId)) return `daemon:${daemonHostId}`;
return `bridge:${asTrimmedString(input.bridgeHost)}::${normalizeOwnerPort(input.bridgePort)}`;
}

export function buildHostSemanticReuseKey(target: {
  daemonHostId?: string;
  relayHostId?: string;
  bridgeHost: string;
  bridgePort: number;
  sessionName?: string;
  name?: string;
  terminalBackend?: TerminalBackendKind;
  expectedSessionIdentity?: string;
}) {
  const backend = target.terminalBackend || 'tmux';
  return `${buildSessionSemanticOwnerKey({
    daemonHostId: target.daemonHostId || target.relayHostId,
    relayHostId: target.relayHostId,
    bridgeHost: target.bridgeHost,
    bridgePort: target.bridgePort,
  })}::session:${getResolvedSessionName(target)}${backend === 'tmux' ? '' : `::backend:${backend}`}${backend === 'rex' && target.expectedSessionIdentity ? `::identity:${encodeURIComponent(target.expectedSessionIdentity)}` : ''}`;
}

export function normalizeHost(input: unknown): Host | null {
if ((!input || typeof input !== 'object')) return null;
{
  const candidate = input as LegacyStoredHost;
    if ((candidate.terminalBackend !== undefined && candidate.terminalBackend !== 'tmux'
      && candidate.terminalBackend !== 'herdr' && candidate.terminalBackend !== 'rex')) return null;
  {
    const name = asString(candidate.name).trim();
    const rawBridgeHost = asString(candidate.bridgeHost ?? candidate.host).trim();
    const bridgePort = resolveEffectiveBridgePort({
        bridgeHost: rawBridgeHost,
        bridgePort: asNumber(candidate.bridgePort ?? candidate.port, DEFAULT_BRIDGE_PORT),
      });
    const bridgeHost = resolveNormalizedBridgeHost({
        bridgeHost: rawBridgeHost,
        bridgePort,
      });
        if ((!name || !bridgeHost)) return null;
    {
      const rawCandidates = (candidate as { relayEndpointCandidates?: unknown }).relayEndpointCandidates;
      const relayEndpointCandidates = Array.isArray(rawCandidates)
          ? rawCandidates.filter(
              (entry): entry is NonNullable<Host['relayEndpointCandidates']>[number] =>
                Boolean(entry && typeof entry === 'object' && typeof (entry as { id?: unknown }).id === 'string'),
            )
          : undefined;
      const derivedTailscaleHost =
          asString(candidate.tailscaleHost).trim()
          || relayEndpointCandidates?.find((entry) => entry.kind === 'tailscale' && typeof entry.host === 'string' && entry.host.trim())?.host?.trim()
          || '';
      const rawHostCapabilities = (candidate as { hostCapabilities?: unknown }).hostCapabilities;
      const hostCapabilities = Array.isArray(rawHostCapabilities)
          ? rawHostCapabilities
              .filter((cap): cap is string => typeof cap === 'string')
              .map((cap) => cap.trim())
              .filter(Boolean)
          : undefined;
      const rawStreamControl = (candidate as { streamControl?: unknown }).streamControl;
      const streamControl = rawStreamControl && typeof rawStreamControl === 'object'
          ? (rawStreamControl as Host['streamControl'])
          : undefined;
      const rawStorageProfile = (candidate as { storageProfile?: unknown }).storageProfile;
      const storageProfile = rawStorageProfile && typeof rawStorageProfile === 'object'
          ? (rawStorageProfile as Host['storageProfile'])
          : undefined;
      const isStorageDevice = (candidate as { isStorageDevice?: unknown }).isStorageDevice === true ? true : undefined;
      return {
          id: asString(candidate.id).trim() || buildId(),
          createdAt: asNumber(candidate.createdAt, Date.now()),
          name,
          bridgeHost,
          bridgePort,
          daemonHostId: asString(candidate.daemonHostId).trim() || asString((candidate as { relayHostId?: unknown }).relayHostId).trim() || undefined,
          sessionName: asString(candidate.sessionName ?? candidate.username).trim(),
          terminalBackend: candidate.terminalBackend,
          expectedSessionIdentity: asString(candidate.expectedSessionIdentity) || undefined,
          authToken: asString(candidate.authToken).trim(),
          relayHostId: asString((candidate as { relayHostId?: unknown }).relayHostId).trim() || undefined,
          relayDeviceId: asString((candidate as { relayDeviceId?: unknown }).relayDeviceId).trim() || undefined,
          relayEndpointCandidates: relayEndpointCandidates && relayEndpointCandidates.length > 0 ? relayEndpointCandidates : undefined,
          tailscaleHost: derivedTailscaleHost || undefined,
          ipv6Host: asString(candidate.ipv6Host).trim() || undefined,
          ipv4Host: asString(candidate.ipv4Host).trim() || undefined,
          signalUrl: asString(candidate.signalUrl).trim() || undefined,
          transportMode:
            candidate.transportMode === 'websocket' || candidate.transportMode === 'webrtc'
              ? candidate.transportMode
              : 'auto',
          authType: candidate.authType === 'key' ? 'key' : 'password',
          password: asString(candidate.password).trim() || undefined,
          privateKey: asString(candidate.privateKey).trim() || undefined,
          tags: Array.isArray(candidate.tags)
            ? candidate.tags.filter((tag): tag is string => typeof tag === 'string')
            : [],
          pinned: candidate.pinned === true,
          lastConnected:
            typeof candidate.lastConnected === 'number' && Number.isFinite(candidate.lastConnected)
              ? candidate.lastConnected
              : undefined,
          autoCommand: asString(candidate.autoCommand),
          hostPlatform: asString((candidate as { hostPlatform?: unknown }).hostPlatform).trim() || undefined,
          hostAppVersion: asString((candidate as { hostAppVersion?: unknown }).hostAppVersion).trim() || undefined,
          ...(hostCapabilities && hostCapabilities.length > 0 ? { hostCapabilities } : {}),
          ...(streamControl ? { streamControl } : {}),
          ...(isStorageDevice ? { isStorageDevice } : {}),
          ...(storageProfile ? { storageProfile } : {}),
        };
    }
  }
}
}

export function buildStoredHost(host: EditableHost): Host {
  const rawBridgeHost = host.bridgeHost.trim();
  const bridgePort = resolveEffectiveBridgePort({
    bridgeHost: rawBridgeHost,
    bridgePort: host.bridgePort,
  });
  const bridgeHost = resolveNormalizedBridgeHost({
    bridgeHost: rawBridgeHost,
    bridgePort,
  });
  return {
    ...host,
    bridgeHost,
    bridgePort,
    daemonHostId: host.daemonHostId?.trim() || host.relayHostId?.trim() || undefined,
    tailscaleHost: host.tailscaleHost?.trim() || undefined,
    ipv6Host: host.ipv6Host?.trim() || undefined,
    ipv4Host: host.ipv4Host?.trim() || undefined,
    signalUrl: host.signalUrl?.trim() || undefined,
    relayHostId: host.relayHostId?.trim() || undefined,
    relayDeviceId: host.relayDeviceId?.trim() || undefined,
    transportMode: host.transportMode === 'websocket' || host.transportMode === 'webrtc' ? host.transportMode : 'auto',
    id: buildId(),
    createdAt: Date.now(),
  };
}
