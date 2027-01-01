// @policy-table
import {
  DIRECT_ENDPOINT_ROUTE_RULE_TABLE,
  classifyDirectEndpointRouteKind,
  createStorageSchemaTable,
  formatRemoteWindowAppName,
  isDesktopDisplayTarget,
  isPrivateLanIpv4EndpointHost,
  isTailscaleEndpointHost,
  matchSavedStreamSessionTarget,
  readRemoteStreamHistory,
  recordRemoteStreamHistory,
  writeRememberedStreamTarget,
} from '@zterm/shared';
import { makeV3Chip } from '@zterm/shared/chips/v3-chip-wasm';
import type { CSSProperties } from 'react';
import { MinimalIcon } from '../components/ambient';
import { findFirstInList, mapList } from '../components/terminal/remote-window-overlay-geometry';
import {
  resolveRemoteWindowRestoreApp,
  type RemoteWindowHostAppRecord,
} from '../components/terminal/remote-window-overlay-storage';
import { hasRelayRtcCandidate } from '../lib/home-connection-projection';
import { DEFAULT_BRIDGE_PORT } from '../lib/mobile-config';
import { mobileTheme, type RemoteWindowNetworkPolicy } from '../lib/mobile-ui';
import { formatServerDisplayLabel } from '../lib/server-identity';
import type {
  Host,
  RemoteWindowStreamTargetManifest,
  Session,
  TraversalRelayDeviceSnapshot,
} from '../lib/types';
import {
  HOME_STREAM_RECOVERY_SOURCE_TABLE,
  STREAM_CATALOG_POST_LOAD_LAUNCH_TABLE,
  STREAM_MACHINE_ACTIVATION_TABLE,
} from './connections-page-helpers.tables.generated';

const evalConnectionsHome = makeV3Chip<Record<string, unknown>, Record<string, unknown>>(
  'connections_home_eval',
);

function pickBool<T>(flag: boolean, whenTrue: T, whenFalse: T): T {
  const table: Record<'true' | 'false', T> = { true: whenTrue, false: whenFalse };
  return table[String(flag) as 'true' | 'false'];
}

function callBool<T>(flag: boolean, whenTrue: { (): T }, whenFalse: { (): T }): T {
  return pickBool(flag, whenTrue, whenFalse)();
}

function readStreamTargetId(target: RemoteWindowStreamTargetManifest): string {
  return target.streamTargetId;
}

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
  return Boolean(evalConnectionsHome({ op: 'is-ip-like-label', label: label ?? '' }).isIpLike);
}

export const DIRECT_ROUTE_KIND_RULE_TABLE = DIRECT_ENDPOINT_ROUTE_RULE_TABLE;
export const classifyDirectRouteKind = classifyDirectEndpointRouteKind;

function endpointMatchesHost(
  endpoints: NonNullable<TraversalRelayDeviceSnapshot['daemon']>['endpoints'],
  bridgeHostTrimmed: string,
): boolean {
  const list = endpoints || [];
  function matchEp(ep: NonNullable<typeof list>[number]): boolean {
    return ep.host?.trim() === bridgeHostTrimmed;
  }
  return Boolean(findFirstInList(list, matchEp));
}

export function resolvePreferredServerName(host: Host, relayDevices: TraversalRelayDeviceSnapshot[]): string {
  const formattedName = formatServerDisplayLabel(host.name) || host.name.trim();
  const bridgeHostTrimmed = host.bridgeHost.trim();
  function matchesDevice(device: TraversalRelayDeviceSnapshot): boolean {
    return Boolean(
      (host.daemonHostId && device.daemon?.hostId === host.daemonHostId)
      || (host.relayHostId && device.daemon?.hostId === host.relayHostId)
      || (host.relayDeviceId && device.deviceId === host.relayDeviceId)
      || (bridgeHostTrimmed && endpointMatchesHost(device.daemon?.endpoints, bridgeHostTrimmed)),
    );
  }
  const matchedDevice = findFirstInList(relayDevices, matchesDevice);
  const daemonLabel = formatServerDisplayLabel(host.daemonHostId || host.relayHostId || '');
  return evalConnectionsHome({
    op: 'preferred-server-name',
    formattedName,
    matchedDeviceName: matchedDevice?.deviceName ?? '',
    daemonLabel,
    bridgeHost: bridgeHostTrimmed,
  }).name as string;
}

export function isTransientStreamCatalogError(message: string): boolean {
  return Boolean(evalConnectionsHome({ op: 'is-transient-catalog-error', message }).transient);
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

function failCorruptRecordMap(): never {
  throw new TypeError('corrupt JSON record map');
}

function parseJsonRecordMap<T>(raw: string | null): Record<string, T> {
  const parsed: unknown = callBool(
    Boolean(raw),
    function decode() { return JSON.parse(raw as string); },
    function empty() { return {}; },
  );
  const invalid = !parsed || typeof parsed !== 'object' || Array.isArray(parsed);
  return callBool(
    invalid,
    failCorruptRecordMap,
    function valid() { return parsed as Record<string, T>; },
  );
}

function parseStringRecordMap(raw: string | null): Record<string, string> {
  return parseJsonRecordMap<string>(raw);
}

function parseUsageRecordMap(raw: string | null): Record<string, ServerUsageRecord> {
  return parseJsonRecordMap<ServerUsageRecord>(raw);
}

function serializeRecordMap(value: object): string {
  return JSON.stringify(value);
}

function parseLastStreamSession(raw: string | null): LastStreamSessionRecord | null {
  return callBool(
    !raw,
    function missing() { return null; },
    function decode() {
      const parsed = JSON.parse(raw as string) as Partial<LastStreamSessionRecord>;
      return callBool(
        Boolean(parsed.machineKey && parsed.streamTargetId),
        function valid() {
          return {
            machineKey: parsed.machineKey!,
            machineLabel: parsed.machineLabel || parsed.machineKey!,
            hostId: parsed.hostId,
            streamTargetId: parsed.streamTargetId!,
            appBundleId: parsed.appBundleId || '',
            title: parsed.title || parsed.streamTargetId!,
            savedAt: pickBool(typeof parsed.savedAt === 'number', parsed.savedAt as number, Date.now()),
          };
        },
        function invalid() { return null; },
      );
    },
  );
}

function serializeLastStreamSession(record: LastStreamSessionRecord | null): string | null {
  return callBool(
    Boolean(record),
    function encode() { return JSON.stringify(record); },
    function empty() { return null; },
  );
}

export const STREAM_CATALOG_RETRY_DELAYS_MS = [350, 600, 1000, 1200, 1500, 1500] as const;

export function resolveStreamCatalogRetryDelayMs(attempt: number): number | null {
  const delay = evalConnectionsHome({ op: 'catalog-retry-delay', attempt: Math.trunc(attempt) }).delayMs;
  return (delay as number | null | undefined) ?? null;
}

export const CONNECTIONS_PAGE_STORAGE_TABLE = createStorageSchemaTable({
  lastStreamSession: {
    kind: 'custom',
    key: LAST_STREAM_SESSION_STORAGE_KEY,
    fallback: null as LastStreamSessionRecord | null,
    parse: parseLastStreamSession,
    serialize: serializeLastStreamSession,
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
    parse: parseStringRecordMap,
    serialize: serializeRecordMap,
  },
  serverUsage: {
    kind: 'custom',
    key: SERVER_USAGE_STORAGE_KEY,
    fallback: {} as Record<string, ServerUsageRecord>,
    parse: parseUsageRecordMap,
    serialize: serializeRecordMap,
  },
});

export function readLastStreamSession(): LastStreamSessionRecord | null {
  const latest = readRemoteStreamHistory()[0];
  return callBool<LastStreamSessionRecord | null>(
    Boolean(latest?.targetId && latest.appBundleId),
    function fromHistory() {
      return {
        machineKey: latest!.hostKey,
        machineLabel: latest!.hostLabel,
        hostId: latest!.hostId,
        streamTargetId: latest!.targetId!,
        title: latest!.targetTitle,
        appBundleId: latest!.appBundleId!,
        savedAt: latest!.updatedAt,
      };
    },
    function fromStorage() {
      return CONNECTIONS_PAGE_STORAGE_TABLE.lastStreamSession.read();
    },
  );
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
    machineKey,
    machineLabel,
    hostId: host.id,
    streamTargetId: target.streamTargetId,
    appBundleId: target.videoTarget.appBundleId || '',
    title,
    savedAt,
  });
  recordRemoteStreamHistory({
    hostKey: machineKey,
    hostLabel: machineLabel,
    hostId: host.id,
    targetId: target.streamTargetId,
    targetTitle: title,
    updatedAt: savedAt,
    appBundleId: target.videoTarget.appBundleId,
    windowTitle: target.videoTarget.title,
    targetKind: pickBool(isDesktopDisplayTarget(target), 'desktop', 'app-window'),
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
  const count = Math.max(0, Math.trunc(usage?.count ?? 0));
  const lastUsedAtMs = Math.max(0, Math.trunc(Math.max(usage?.lastUsedAt ?? 0, host.lastConnected || 0)));
  return evalConnectionsHome({
    op: 'server-probability-score',
    isPinned,
    count,
    lastUsedAtMs,
    nowMs: Math.trunc(nowMs),
  }).score as number;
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

export function resolveHomeStreamTarget(
  targets: readonly RemoteWindowStreamTargetManifest[],
  successfulApp: RemoteWindowHostAppRecord | null,
  legacySession: LastStreamSessionRecord | null,
  legacyDefault: { (): RemoteWindowStreamTargetManifest | null },
): RemoteWindowStreamTargetManifest | null {
  const source = evalConnectionsHome({
    op: 'home-stream-target',
    hasSuccessfulApp: Boolean(successfulApp),
    hasLegacySession: Boolean(legacySession),
  }).source as 'successful-app' | 'legacy-session' | 'legacy-default';
  const resolvers: Record<typeof source, { (): RemoteWindowStreamTargetManifest | null }> = {
    'successful-app': function fromSuccessfulApp() { return resolveRemoteWindowRestoreApp(targets, successfulApp); },
    'legacy-session': function fromLegacySession() { return matchSavedStreamSessionTarget(targets, legacySession!); },
    'legacy-default': legacyDefault,
  };
  return resolvers[source]();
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
  fontWeight: 600,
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

function hasSessionStateMeta(state: string): boolean {
  return Object.prototype.hasOwnProperty.call(CONNECTIONS_SESSION_STATE_META_TABLE, state);
}

export function getSessionStateColor(state: ConnectionsHomeActiveSession['state']) {
  return pickBool(
    hasSessionStateMeta(state),
    CONNECTIONS_SESSION_STATE_META_TABLE[state]?.color ?? mobileTheme.colors.lightMuted,
    mobileTheme.colors.lightMuted,
  );
}

export function getSessionStateLabel(state: ConnectionsHomeActiveSession['state']) {
  return pickBool(
    hasSessionStateMeta(state),
    CONNECTIONS_SESSION_STATE_META_TABLE[state]?.label ?? state,
    state,
  );
}

export function getSessionStateSortRank(state: ConnectionsHomeActiveSession['state']): number {
  return pickBool(
    hasSessionStateMeta(state),
    CONNECTIONS_SESSION_STATE_META_TABLE[state]?.sortRank ?? 2,
    2,
  );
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

export function resolveStreamMachineActivationAction(
  ctx: StreamMachineActivationContext,
): StreamMachineActivationAction {
  return evalConnectionsHome({
    op: 'stream-machine-activation',
    hasSessionId: ctx.hasSessionId,
    shouldReloadCatalog: ctx.shouldReloadBoundCatalog,
    canPrepareHost: ctx.canPrepareHost,
    fallbackSelectUnprepared: ctx.fallbackSelectWhenUnprepared,
  }).action as StreamMachineActivationAction;
}

export type StreamCatalogPostLoadLaunchMode = 'open-active-target' | 'resume-saved' | 'auto-enter-default' | 'none';

export function resolveStreamCatalogPostLoadLaunchMode(ctx: {
  readonly canConnect: boolean;
  readonly hasPendingResume: boolean;
  readonly hasAutoEnter: boolean;
  readonly hasPendingActiveTarget?: boolean;
}): StreamCatalogPostLoadLaunchMode {
  return evalConnectionsHome({
    op: 'catalog-post-load-launch',
    canConnect: ctx.canConnect,
    hasPendingResume: ctx.hasPendingResume,
    hasAutoEnter: ctx.hasAutoEnter,
    hasPendingActiveTarget: Boolean(ctx.hasPendingActiveTarget),
  }).mode as StreamCatalogPostLoadLaunchMode;
}

export function resolveActiveStreamTarget(
  targets: readonly RemoteWindowStreamTargetManifest[],
  targetId: string | undefined,
): RemoteWindowStreamTargetManifest | null {
  const matchedId = evalConnectionsHome({
    op: 'active-stream-target',
    targetIds: mapList(targets, readStreamTargetId),
    requestedId: targetId ?? '',
  }).targetId as string | null | undefined;
  return callBool(
    Boolean(matchedId),
    function findTarget() {
      function isTarget(target: RemoteWindowStreamTargetManifest): boolean {
        return target.streamTargetId === matchedId;
      }
      return findFirstInList(targets, isTarget) ?? null;
    },
    function missing() { return null; },
  );
}

function isTailscaleCandidate(candidate: NonNullable<Host['relayEndpointCandidates']>[number]): boolean {
  return candidate.kind === 'tailscale' && Boolean(candidate.host?.trim());
}

export function getHostEndpoint(
  host: Host,
  healthLoad?: HostHealthMediaLoad | null,
  activeSession?: ConnectionsHomeActiveSession | null,
) {
  const port = host.bridgePort || DEFAULT_BRIDGE_PORT;
  const tailscaleRelay = findFirstInList(host.relayEndpointCandidates || [], isTailscaleCandidate);
  const tailscaleHost = host.tailscaleHost?.trim() || tailscaleRelay?.host?.trim() || '';
  const publicIpv4Host = pickBool(
    Boolean(host.ipv4Host?.trim() && !isPrivateLanIpv4Host(host.ipv4Host)),
    host.ipv4Host?.trim() ?? '',
    '',
  );
  const activeConnectedEndpoint = pickBool(
    activeSession?.state === 'connected',
    activeSession?.resolvedEndpoint?.trim() ?? '',
    '',
  );
  return evalConnectionsHome({
    op: 'host-endpoint',
    port,
    bridgeHost: host.bridgeHost.trim(),
    tailscaleHost,
    publicIpv4Host,
    relayHostId: host.daemonHostId?.trim() || host.relayHostId?.trim() || '',
    hasRelayRtcCandidate: hasRelayRtcCandidate(host),
    activeConnectedEndpoint,
    probedHost: healthLoad?.probedHost ?? '',
  }).endpoint as string;
}

export function getHostBadge(host: Host) {
  return evalConnectionsHome({
    op: 'host-badge',
    hasRelayRtcCandidate: hasRelayRtcCandidate(host),
    tagsLower: (host.tags || []).join(' ').toLowerCase(),
    endpoint: getHostEndpoint(host),
  }).badge as string;
}

export function getServerMark(label: string) {
  return evalConnectionsHome({ op: 'server-mark', label }).mark as string;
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
        fontWeight: 600,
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
        borderRadius: '8px',
        backgroundColor: pickBool(active, 'var(--zterm-skeu-material-active)', 'var(--zterm-settings-field)'),
        color: pickBool(active, 'var(--zterm-settings-accent)', 'var(--zterm-settings-text)'),
        display: 'grid',
        placeItems: 'center',
        fontSize: pickBool(active, '17px', '15px'),
        fontWeight: 600,
        flex: '0 0 auto',
      }}
    >
      {pickBool(active, '>_', getServerMark(label))}
    </span>
  );
}

export {
  HOME_STREAM_RECOVERY_SOURCE_TABLE,
  STREAM_CATALOG_POST_LOAD_LAUNCH_TABLE,
  STREAM_MACHINE_ACTIVATION_TABLE,
};
