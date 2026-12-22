// @policy-table
import { decideWorkspaceFact } from '@zterm/shared/workspace/workspace-policy-wasm';
import type { CSSProperties } from 'react';
import { MinimalIcon } from '../components/ambient';
import { resolveRemoteWindowRestoreApp, type RemoteWindowHostAppRecord } from '../components/terminal/remote-window-overlay-storage';
import {
  DIRECT_ENDPOINT_ROUTE_RULE_TABLE,
  classifyDirectEndpointRouteKind,
  createStorageSchemaTable,
  formatRemoteWindowAppName,
  isDesktopDisplayTarget,
  recordRemoteStreamHistory,
  writeRememberedStreamTarget,
  isPrivateLanIpv4EndpointHost,
  isTailscaleEndpointHost,
  matchSavedStreamSessionTarget,
  readRemoteStreamHistory,
} from '@zterm/shared';
import { DEFAULT_BRIDGE_PORT } from '../lib/mobile-config';
import {
  mobileTheme,
  type RemoteWindowNetworkPolicy,
} from '../lib/mobile-ui';
import type {
  Host,
  RemoteWindowStreamTargetManifest,
  Session,
  TraversalRelayDeviceSnapshot,
} from '../lib/types';
import { hasRelayRtcCandidate } from '../lib/home-connection-projection';
import { formatServerDisplayLabel } from '../lib/server-identity';

export interface HostActiveStreamSummary {
  streamId: string;
  targetId?: string;
  targetTitle: string;
  tier: string;
  relayOnly: boolean;
  bitrateBps: number;
  fps: number;
}

export interface HostHealthMediaLoad {
  probedHost: string;
  routeKind: 'lan' | 'tailscale' | 'public';
  rttMs: number;
  onlineClients: number;
  activeEncoders: number;
  activeStreamsCount: number;
  totalOutboundMbps: number;
  maxUplinkMbps: number;
  activeStreams: HostActiveStreamSummary[];
}

export const isPrivateLanIpv4Host = isPrivateLanIpv4EndpointHost;
export const isTailscaleHost = isTailscaleEndpointHost;

export function isIpLikeServerLabel(label: string | null | undefined): boolean {
  const trimmed = (label || '').trim();
  return !trimmed
    || /^(\d{1,3}\.){3}\d{1,3}(:\d+)?$/.test(trimmed)
    || /^\[?[0-9a-f:]+\]?(?::\d+)?$/i.test(trimmed);
}

export const DIRECT_ROUTE_KIND_RULE_TABLE = DIRECT_ENDPOINT_ROUTE_RULE_TABLE;
export const classifyDirectRouteKind = classifyDirectEndpointRouteKind;

export function resolvePreferredServerName(host: Host, relayDevices: TraversalRelayDeviceSnapshot[]): string {
  const formattedName = formatServerDisplayLabel(host.name) || host.name.trim();
  const bridgeHostTrimmed = host.bridgeHost.trim();
  const matchedDevice = relayDevices.find((device) => (
    (host.daemonHostId && device.daemon?.hostId === host.daemonHostId)
    || (host.relayHostId && device.daemon?.hostId === host.relayHostId)
    || (host.relayDeviceId && device.deviceId === host.relayDeviceId)
    || (bridgeHostTrimmed && (device.daemon?.endpoints || []).some((ep) => ep.host?.trim() === bridgeHostTrimmed))
  ));
  const daemonLabel = formatServerDisplayLabel(host.daemonHostId || host.relayHostId || '');
  return formattedName && !isIpLikeServerLabel(formattedName)
    ? formattedName
    : matchedDevice?.deviceName?.trim()
      ? matchedDevice.deviceName.trim()
      : daemonLabel && !isIpLikeServerLabel(daemonLabel)
        ? daemonLabel
        : formattedName || bridgeHostTrimmed || 'server';
}

const TRANSIENT_STREAM_CATALOG_ERROR_TOKENS = [
  'socket=missing',
  'channel=closed',
  'requires an open daemon connection',
  'not connected',
  'closed',
  'timeout',
  'timed out',
  'network',
  'econn',
] as const;

export function isTransientStreamCatalogError(message: string): boolean {
  const lower = message.toLowerCase();
  return TRANSIENT_STREAM_CATALOG_ERROR_TOKENS.some((token) => lower.includes(token));
}

export const NETWORK_POLICY_OPTIONS: ReadonlyArray<{ id: RemoteWindowNetworkPolicy; label: string }> = [
  { id: 'auto', label: '自动择优' },
  { id: 'weak-net-stable', label: '弱网保稳' },
  { id: 'high-quality', label: '高画质' },
];

export const SERVER_ALIASES_STORAGE_KEY = 'zterm:server-aliases:v1';
export const SERVER_USAGE_STORAGE_KEY = 'zterm:server-usage:v1';
export const LAST_STREAM_SESSION_STORAGE_KEY = 'zterm:last-stream-session:v1';
export const AUTO_RESUME_STREAM_STORAGE_KEY = 'zterm:auto-resume-last-stream:v1';

export interface LastStreamSessionRecord {
  machineKey: string;
  machineLabel: string;
  hostId?: string;
  streamTargetId: string;
  appBundleId: string;
  title: string;
  savedAt: number;
}

export interface ServerUsageRecord {
  count: number;
  lastUsedAt: number;
  pinned?: boolean;
}

function parseJsonRecordMap<T>(raw: string | null): Record<string, T> {
  return !raw ? {} : (() => {
    const parsed = JSON.parse(raw) as unknown;
    return !parsed || typeof parsed !== 'object' || Array.isArray(parsed)
      ? (() => { throw new TypeError('corrupt JSON record map'); })()
      : parsed as Record<string, T>;
  })();
}

export const STREAM_CATALOG_RETRY_DELAYS_MS = [350, 600, 1000, 1200, 1500, 1500] as const;

export function resolveStreamCatalogRetryDelayMs(attempt: number): number | null {
  return attempt >= 0 && attempt < STREAM_CATALOG_RETRY_DELAYS_MS.length
    ? STREAM_CATALOG_RETRY_DELAYS_MS[attempt]!
    : null;
}

export const CONNECTIONS_PAGE_STORAGE_TABLE = createStorageSchemaTable({
  lastStreamSession: {
    kind: 'custom',
    key: LAST_STREAM_SESSION_STORAGE_KEY,
    fallback: null as LastStreamSessionRecord | null,
    parse: (raw): LastStreamSessionRecord | null => !raw ? null : (() => {
      const parsed = JSON.parse(raw) as Partial<LastStreamSessionRecord>;
      return parsed.machineKey && parsed.streamTargetId
        ? {
          machineKey: parsed.machineKey,
          machineLabel: parsed.machineLabel || parsed.machineKey,
          hostId: parsed.hostId,
          streamTargetId: parsed.streamTargetId,
          appBundleId: parsed.appBundleId || '',
          title: parsed.title || parsed.streamTargetId,
          savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now(),
        }
        : null;
    })(),
    serialize: (record: LastStreamSessionRecord | null) => (record ? JSON.stringify(record) : null),
  },
  autoResumeStream: {
    kind: 'boolean',
    key: AUTO_RESUME_STREAM_STORAGE_KEY,
    fallback: false,
    trueLiteral: '1',
    falseLiteral: '0',
  },
  serverAliases: {
    kind: 'custom',
    key: SERVER_ALIASES_STORAGE_KEY,
    fallback: {} as Record<string, string>,
    parse: (raw) => parseJsonRecordMap<string>(raw),
    serialize: (aliases: Record<string, string>) => JSON.stringify(aliases),
  },
  serverUsage: {
    kind: 'custom',
    key: SERVER_USAGE_STORAGE_KEY,
    fallback: {} as Record<string, ServerUsageRecord>,
    parse: (raw) => parseJsonRecordMap<ServerUsageRecord>(raw),
    serialize: (usage: Record<string, ServerUsageRecord>) => JSON.stringify(usage),
  },
});

export function readLastStreamSession(): LastStreamSessionRecord | null {
  const latest = readRemoteStreamHistory()[0];
  return latest?.targetId && latest.appBundleId
    ? {
      machineKey: latest.hostKey, machineLabel: latest.hostLabel, hostId: latest.hostId,
      streamTargetId: latest.targetId, title: latest.targetTitle,
      appBundleId: latest.appBundleId, savedAt: latest.updatedAt,
    }
    : CONNECTIONS_PAGE_STORAGE_TABLE.lastStreamSession.read();
}

export function writeLastStreamSession(record: LastStreamSessionRecord): void {
  CONNECTIONS_PAGE_STORAGE_TABLE.lastStreamSession.write(record);
}

export function readAutoResumeStreamEnabled(): boolean {
  return CONNECTIONS_PAGE_STORAGE_TABLE.autoResumeStream.read();
}

export function writeAutoResumeStreamEnabled(enabled: boolean): void {
  CONNECTIONS_PAGE_STORAGE_TABLE.autoResumeStream.write(enabled);
}

export function rememberPlayingStream(host: Host, target: RemoteWindowStreamTargetManifest): void {
  const machineKey = getServerPrefKey(host);
  const machineLabel = readServerAliases()[machineKey] || formatServerDisplayLabel(host.name) || host.name;
  const title = formatRemoteWindowAppName(target);
  const savedAt = Date.now();
  writeRememberedStreamTarget(machineKey, target);
  writeLastStreamSession({
    machineKey, machineLabel, hostId: host.id, streamTargetId: target.streamTargetId,
    appBundleId: target.videoTarget.appBundleId || '', title, savedAt,
  });
  recordRemoteStreamHistory({
    hostKey: machineKey, hostLabel: machineLabel, hostId: host.id,
    targetId: target.streamTargetId, targetTitle: title, updatedAt: savedAt,
    appBundleId: target.videoTarget.appBundleId, windowTitle: target.videoTarget.title,
    targetKind: isDesktopDisplayTarget(target) ? 'desktop' : 'app-window',
  });
}

export function getServerPrefKey(host: Host): string {
  return (host.daemonHostId || host.relayHostId || `${host.bridgeHost}:${host.bridgePort}` || host.id).trim();
}

export function readServerAliases(): Record<string, string> {
  return { ...CONNECTIONS_PAGE_STORAGE_TABLE.serverAliases.read() };
}

export function writeServerAliases(aliases: Record<string, string>) {
  CONNECTIONS_PAGE_STORAGE_TABLE.serverAliases.write(aliases);
}

export function readServerUsage(): Record<string, ServerUsageRecord> {
  return { ...CONNECTIONS_PAGE_STORAGE_TABLE.serverUsage.read() };
}

export function writeServerUsage(usage: Record<string, ServerUsageRecord>) {
  CONNECTIONS_PAGE_STORAGE_TABLE.serverUsage.write(usage);
}

export function computeServerProbabilityScore(host: Host, usage: ServerUsageRecord | undefined, nowMs: number): number {
  const isPinned = Boolean(host.pinned || usage?.pinned);
  const count = Math.max(0, usage?.count ?? 0);
  const lastUsedAt = Math.max(usage?.lastUsedAt ?? 0, host.lastConnected || 0);
  const ageHours = lastUsedAt > 0 ? Math.max(0, (nowMs - lastUsedAt) / (1000 * 60 * 60)) : 720;
  const frequencyScore = Math.log1p(count) * 40;
  const recencyScore = lastUsedAt > 0 ? 60 * Math.exp(-ageHours / 72) : 0;
  return (isPinned ? 1_000_000 : 0) + frequencyScore + recencyScore;
}

export type ConnectionsHomeActiveSession = Pick<
  Session,
  | 'id'
  | 'title'
  | 'customName'
  | 'connectionName'
  | 'bridgeHost'
  | 'bridgePort'
  | 'daemonHostId'
  | 'sessionName'
  | 'state'
  | 'resolvedEndpoint'
  | 'resolvedPath'
  | 'lastError'
> & {
  hostId?: string;
};

// @table:decisions object=HomeStreamRecoverySource module=connections-page-helpers
export const HOME_STREAM_RECOVERY_SOURCE_TABLE = Object.freeze([
  { state: 'selecting', fact: 'hasSuccessfulApp', op: 'successful-app' },
  { state: 'selecting', fact: 'hasLegacySession', op: 'legacy-session' },
  { state: 'selecting', fact: 'ordinaryEntry', op: 'legacy-default' },
] as const);

export function resolveHomeStreamTarget(
  targets: readonly RemoteWindowStreamTargetManifest[],
  successfulApp: RemoteWindowHostAppRecord | null,
  legacySession: LastStreamSessionRecord | null,
  legacyDefault: () => RemoteWindowStreamTargetManifest | null,
): RemoteWindowStreamTargetManifest | null {
  const facts = { hasSuccessfulApp: Boolean(successfulApp), hasLegacySession: Boolean(legacySession), ordinaryEntry: true };
  const source = decideWorkspaceFact(HOME_STREAM_RECOVERY_SOURCE_TABLE, facts).op;
  return source === 'successful-app'
    ? resolveRemoteWindowRestoreApp(targets, successfulApp)
    : source === 'legacy-session'
      ? matchSavedStreamSessionTarget(targets, legacySession!)
      : legacyDefault();
}

export const pageStyle: CSSProperties = {
  minHeight: '100dvh',
  maxHeight: '100dvh',
  overflowY: 'auto',
  WebkitOverflowScrolling: 'touch',
  backgroundColor: mobileTheme.colors.lightBg,
  color: mobileTheme.colors.lightText,
};

export const contentStyle: CSSProperties = {
  width: 'min(100%, 760px)',
  margin: '0 auto',
  padding: `${mobileTheme.safeArea.top} 14px ${mobileTheme.safeArea.bottom}`,
  boxSizing: 'border-box',
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '16px',
};

export const sectionHeaderStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '12px',
};

export const sectionTitleStyle: CSSProperties = {
  margin: 0,
  fontSize: '14px',
  fontWeight: 900,
  lineHeight: 1.1,
  letterSpacing: 0,
};

export function getSessionLabel(session: ConnectionsHomeActiveSession) {
  return session.customName?.trim()
    || session.title.trim()
    || session.sessionName.trim()
    || session.connectionName.trim()
    || session.id;
}

export function getSessionEndpoint(session: ConnectionsHomeActiveSession) {
  return session.resolvedEndpoint?.trim() || `${session.bridgeHost}:${session.bridgePort}`;
}

export const CONNECTIONS_SESSION_STATE_META_TABLE: Readonly<
  Record<string, { readonly label: string; readonly color: string; readonly sortRank: number }>
> = Object.freeze({
  connected: { label: '已连接', color: 'var(--zterm-settings-success)', sortRank: 0 },
  connecting: { label: '连接中', color: 'var(--zterm-settings-warning)', sortRank: 1 },
  reconnecting: { label: '重新连接中', color: 'var(--zterm-settings-warning)', sortRank: 1 },
  error: { label: '错误', color: 'var(--zterm-settings-danger)', sortRank: 2 },
  closed: { label: '已关闭', color: 'var(--zterm-settings-danger)', sortRank: 2 },
});

export function getSessionStateColor(state: ConnectionsHomeActiveSession['state']) {
  return Object.prototype.hasOwnProperty.call(CONNECTIONS_SESSION_STATE_META_TABLE, state)
    ? CONNECTIONS_SESSION_STATE_META_TABLE[state]!.color
    : mobileTheme.colors.lightMuted;
}

export function getSessionStateLabel(state: ConnectionsHomeActiveSession['state']) {
  return Object.prototype.hasOwnProperty.call(CONNECTIONS_SESSION_STATE_META_TABLE, state)
    ? CONNECTIONS_SESSION_STATE_META_TABLE[state]!.label
    : state;
}

export function getSessionStateSortRank(state: ConnectionsHomeActiveSession['state']): number {
  return Object.prototype.hasOwnProperty.call(CONNECTIONS_SESSION_STATE_META_TABLE, state)
    ? CONNECTIONS_SESSION_STATE_META_TABLE[state]!.sortRank
    : 2;
}

export function buildConnectionsActiveSessionIdentityKey(session: ConnectionsHomeActiveSession): string {
  const hostKey = (session.daemonHostId?.trim() || `${session.bridgeHost.trim()}:${session.bridgePort}`).toLowerCase();
  const sessionKey = (session.sessionName?.trim() || session.title?.trim() || session.id).toLowerCase();
  return `${hostKey}::${sessionKey}`;
}

export type StreamMachineActivationAction = 'select-and-reload' | 'select-only' | 'prepare-host' | 'noop';

export interface StreamMachineActivationContext {
  readonly hasSessionId: boolean;
  readonly shouldReloadBoundCatalog: boolean;
  readonly canPrepareHost: boolean;
  readonly fallbackSelectWhenUnprepared: boolean;
}

// @table:decisions object=StreamMachineActivationPolicy module=connections-page-helpers
export const STREAM_MACHINE_ACTIVATION_TABLE = Object.freeze([
  { state: 'selected', fact: 'boundAndReloadRequested', op: 'select-and-reload' },
  { state: 'selected', fact: 'boundSessionReady', op: 'select-only' },
  { state: 'selected', fact: 'canPrepareUnboundHost', op: 'prepare-host' },
  { state: 'selected', fact: 'fallbackSelectUnprepared', op: 'select-only' },
  { state: 'selected', fact: 'unactionable', op: 'noop' },
] as const);

export function resolveStreamMachineActivationAction(
  ctx: StreamMachineActivationContext,
): StreamMachineActivationAction {
  const facts = {
    boundAndReloadRequested: ctx.hasSessionId && ctx.shouldReloadBoundCatalog,
    boundSessionReady: ctx.hasSessionId,
    canPrepareUnboundHost: ctx.canPrepareHost,
    fallbackSelectUnprepared: ctx.fallbackSelectWhenUnprepared,
    unactionable: true,
  };
  return decideWorkspaceFact(STREAM_MACHINE_ACTIVATION_TABLE, facts).op;
}

export type StreamCatalogPostLoadLaunchMode = 'open-active-target' | 'resume-saved' | 'auto-enter-default' | 'none';

// @table:decisions object=StreamCatalogPostLoadPolicy module=connections-page-helpers
export const STREAM_CATALOG_POST_LOAD_LAUNCH_TABLE = Object.freeze([
  { state: 'catalog_loaded', fact: 'hasPendingActiveTarget', op: 'open-active-target' },
  { state: 'catalog_loaded', fact: 'canResumeSaved', op: 'resume-saved' },
  { state: 'catalog_loaded', fact: 'canAutoEnterDefault', op: 'auto-enter-default' },
  { state: 'catalog_loaded', fact: 'stayInCatalog', op: 'none' },
] as const);

export function resolveStreamCatalogPostLoadLaunchMode(ctx: {
  readonly canConnect: boolean;
  readonly hasPendingResume: boolean;
  readonly hasAutoEnter: boolean;
  readonly hasPendingActiveTarget?: boolean;
}): StreamCatalogPostLoadLaunchMode {
  const facts = {
    hasPendingActiveTarget: Boolean(ctx.hasPendingActiveTarget),
    canResumeSaved: ctx.canConnect && ctx.hasPendingResume,
    canAutoEnterDefault: ctx.canConnect && ctx.hasAutoEnter,
    stayInCatalog: true,
  };
  return decideWorkspaceFact(STREAM_CATALOG_POST_LOAD_LAUNCH_TABLE, facts).op;
}

// Active health targetId is the manifest streamTargetId, scoped to its host.
// A title, remembered app, or encoder window is not an identity substitute.
export function resolveActiveStreamTarget(
  targets: readonly RemoteWindowStreamTargetManifest[],
  targetId: string | undefined,
): RemoteWindowStreamTargetManifest | null {
  return !targetId?.trim() ? null : (() => {
    const matches = targets.filter((target) => target.streamTargetId === targetId);
    return matches.length === 1 ? matches[0]! : null;
  })();
}

export function getHostEndpoint(
  host: Host,
  healthLoad?: HostHealthMediaLoad | null,
  activeSession?: ConnectionsHomeActiveSession | null,
) {
  const port = host.bridgePort || DEFAULT_BRIDGE_PORT;
  const bridgeHost = host.bridgeHost.trim();
  const tailscaleCandidate = host.tailscaleHost?.trim()
    || (host.relayEndpointCandidates || []).find((c) => c.kind === 'tailscale' && c.host?.trim())?.host?.trim()
    || '';
  const publicIpv4Candidate = host.ipv4Host?.trim() && !isPrivateLanIpv4Host(host.ipv4Host)
    ? host.ipv4Host.trim()
    : '';
  const relayCandidate = bridgeHost && isPrivateLanIpv4Host(bridgeHost) && hasRelayRtcCandidate(host)
    ? (() => {
      const id = host.daemonHostId?.trim() || host.relayHostId?.trim();
      return id ? `Relay · ${id}` : 'Relay 自动线路';
    })()
    : null;
  const fallbackHost =
    bridgeHost || tailscaleCandidate || publicIpv4Candidate || host.daemonHostId?.trim() || host.relayHostId?.trim() || 'server';
  return activeSession?.state === 'connected' && activeSession.resolvedEndpoint?.trim()
    ? activeSession.resolvedEndpoint.trim()
    : healthLoad?.probedHost
      ? `${healthLoad.probedHost}:${port}`
      : bridgeHost && isPrivateLanIpv4Host(bridgeHost) && tailscaleCandidate
        ? `${tailscaleCandidate}:${port}`
        : bridgeHost && isPrivateLanIpv4Host(bridgeHost) && publicIpv4Candidate
          ? `${publicIpv4Candidate}:${port}`
          : bridgeHost && isPrivateLanIpv4Host(bridgeHost) && relayCandidate
            ? relayCandidate
            : `${fallbackHost}:${port}`;
}

export function getHostBadge(host: Host) {
  const tagText = (host.tags || []).join(' ').toLowerCase();
  const endpoint = getHostEndpoint(host).toLowerCase();
  return hasRelayRtcCandidate(host)
    ? '自动线路'
    : tagText.includes('tailscale') || endpoint.includes('100.') || endpoint.includes('.ts.net')
      ? 'Tailscale 线路'
      : tagText.includes('bridge-server') ? '服务器预设' : '直连';
}

export function getServerMark(label: string) {
  const trimmed = label.trim();
  return trimmed ? trimmed.slice(0, 1).toUpperCase() : '>';
}

export function HomeBadge({ children }: { children: string }) {
  return (
    <span
      style={{
        minWidth: 0,
        padding: '4px 8px',
        borderRadius: '999px',
        backgroundColor: 'var(--zterm-settings-field)',
        color: mobileTheme.colors.lightMuted,
        fontSize: '11px',
        fontWeight: 850,
        lineHeight: 1,
        whiteSpace: 'nowrap',
      }}
    >
      {children}
    </span>
  );
}

export function PlusGlyph() {
  return <MinimalIcon name="plus" size={20} />;
}

export function SettingsGlyph() {
  return <MinimalIcon name="settings" size={20} />;
}

export function ServerGlyph({ label, active = false }: { label: string; active?: boolean }) {
  return (
    <span
      aria-hidden="true"
      style={{
        width: '42px',
        height: '42px',
        borderRadius: '14px',
        backgroundColor: active ? 'var(--zterm-skeu-material-active)' : 'var(--zterm-settings-field)',
        color: active ? 'var(--zterm-settings-accent)' : 'var(--zterm-settings-text)',
        display: 'grid',
        placeItems: 'center',
        fontSize: active ? '17px' : '15px',
        fontWeight: 950,
        flex: '0 0 auto',
        boxShadow: active ? 'var(--zterm-settings-shadow)' : 'none',
      }}
    >
      {active ? '>_' : getServerMark(label)}
    </span>
  );
}
