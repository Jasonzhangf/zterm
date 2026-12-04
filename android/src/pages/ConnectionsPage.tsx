import { type CSSProperties, useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_BRIDGE_PORT } from '../lib/mobile-config';
import { AmbientButton } from '../components/ambient';
import { AmbientInput } from '../components/ambient';
import { hasRelayRtcCandidate } from '../lib/home-connection-projection';
import { formatServerDisplayLabel } from '../lib/server-identity';
import {
  mobileTheme,
  readStoredNetworkPolicy,
  writeStoredNetworkPolicy,
  type RemoteWindowNetworkPolicy,
} from '../lib/mobile-ui';
import type { Host, RemoteWindowStreamTargetManifest, Session, TraversalRelayDeviceSnapshot } from '../lib/types';

interface HostActiveStreamSummary {
  streamId: string;
  targetId: string;
  targetTitle: string;
  tier: string;
  relayOnly: boolean;
  bitrateBps: number;
  fps: number;
}

interface HostHealthMediaLoad {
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

function isPrivateLanIpv4Host(raw: string | null | undefined): boolean {
  const host = (raw || '').trim().replace(/^https?:\/\//i, '').replace(/^wss?:\/\//i, '').split('/')[0]!.split(':')[0]!;
  return /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
}

function isTailscaleHost(raw: string | null | undefined): boolean {
  const host = (raw || '').trim().toLowerCase().replace(/^https?:\/\//i, '').replace(/^wss?:\/\//i, '').split('/')[0]!.split(':')[0]!;
  return /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) || host.endsWith('.ts.net');
}

function isIpLikeServerLabel(label: string | null | undefined): boolean {
  const trimmed = (label || '').trim();
  if (!trimmed) return true;
  return /^(\d{1,3}\.){3}\d{1,3}(:\d+)?$/.test(trimmed) || /^\[?[0-9a-f:]+\]?(:\d+)?$/i.test(trimmed);
}

function classifyDirectRouteKind(host: string): 'lan' | 'tailscale' | 'public' {
  if (isTailscaleHost(host)) return 'tailscale';
  if (isPrivateLanIpv4Host(host)) return 'lan';
  return 'public';
}

function resolvePreferredServerName(host: Host, relayDevices: TraversalRelayDeviceSnapshot[]): string {
  const formattedName = formatServerDisplayLabel(host.name) || host.name.trim();
  if (formattedName && !isIpLikeServerLabel(formattedName)) {
    return formattedName;
  }
  const bridgeHostTrimmed = host.bridgeHost.trim();
  const matchedDevice = relayDevices.find((device) => (
    (host.daemonHostId && device.daemon?.hostId === host.daemonHostId)
    || (host.relayHostId && device.daemon?.hostId === host.relayHostId)
    || (host.relayDeviceId && device.deviceId === host.relayDeviceId)
    || (bridgeHostTrimmed && (device.daemon?.endpoints || []).some((ep) => ep.host?.trim() === bridgeHostTrimmed))
  ));
  if (matchedDevice?.deviceName?.trim()) {
    return matchedDevice.deviceName.trim();
  }
  const daemonLabel = formatServerDisplayLabel(host.daemonHostId || host.relayHostId || '');
  if (daemonLabel && !isIpLikeServerLabel(daemonLabel)) {
    return daemonLabel;
  }
  return formattedName || bridgeHostTrimmed || 'server';
}

function isTransientStreamCatalogError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('socket=missing')
    || lower.includes('channel=closed')
    || lower.includes('requires an open daemon connection')
    || lower.includes('not connected')
    || lower.includes('closed')
    || lower.includes('timeout')
    || lower.includes('timed out')
    || lower.includes('network')
    || lower.includes('econn')
  );
}

const NETWORK_POLICY_OPTIONS: ReadonlyArray<{ id: RemoteWindowNetworkPolicy; label: string }> = [
  { id: 'auto', label: '自动择优' },
  { id: 'weak-net-stable', label: '弱网保稳' },
  { id: 'high-quality', label: '高画质' },
];

const SERVER_ALIASES_STORAGE_KEY = 'zterm:server-aliases:v1';
const SERVER_USAGE_STORAGE_KEY = 'zterm:server-usage:v1';
const LAST_REMOTE_WINDOW_TARGET_STORAGE_KEY = 'zterm:remote-window-last-target:v1';
const LAST_STREAM_SESSION_STORAGE_KEY = 'zterm:last-stream-session:v1';
const AUTO_RESUME_STREAM_STORAGE_KEY = 'zterm:auto-resume-last-stream:v1';
let coldStartAutoResumeConsumed = false;

interface LastStreamSessionRecord {
  machineKey: string;
  machineLabel: string;
  hostId?: string;
  streamTargetId: string;
  appBundleId: string;
  title: string;
  savedAt: number;
}

function readLastStreamSession(): LastStreamSessionRecord | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(LAST_STREAM_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LastStreamSessionRecord>;
    if (!parsed.machineKey || !parsed.streamTargetId) return null;
    return {
      machineKey: parsed.machineKey,
      machineLabel: parsed.machineLabel || parsed.machineKey,
      hostId: parsed.hostId,
      streamTargetId: parsed.streamTargetId,
      appBundleId: parsed.appBundleId || '',
      title: parsed.title || parsed.streamTargetId,
      savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

function writeLastStreamSession(record: LastStreamSessionRecord): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LAST_STREAM_SESSION_STORAGE_KEY, JSON.stringify(record));
  } catch { /* ignore */ }
}

function readAutoResumeStreamEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(AUTO_RESUME_STREAM_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeAutoResumeStreamEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(AUTO_RESUME_STREAM_STORAGE_KEY, enabled ? '1' : '0');
  } catch { /* ignore */ }
}

function pickDefaultStreamTarget(targets: readonly RemoteWindowStreamTargetManifest[]): RemoteWindowStreamTargetManifest | null {
  if (targets.length === 0) return null;
  let remembered: { appBundleId?: string; title?: string } | null = null;
  try {
    const raw = window.localStorage.getItem(LAST_REMOTE_WINDOW_TARGET_STORAGE_KEY);
    if (raw) remembered = JSON.parse(raw) as { appBundleId?: string; title?: string };
  } catch { /* ignore */ }
  if (remembered?.appBundleId) {
    const exact = targets.find((t) => t.videoTarget.appBundleId === remembered!.appBundleId && (!remembered!.title || t.videoTarget.title === remembered!.title))
      || targets.find((t) => t.videoTarget.appBundleId === remembered!.appBundleId);
    if (exact) return exact;
  }
  return targets.find((t) => t.streamTargetId === 'desktop' || t.videoTarget.appBundleId === 'com.apple.windowserver') || targets[0] || null;
}

interface ServerUsageRecord {
  count: number;
  lastUsedAt: number;
  pinned?: boolean;
}

function getServerPrefKey(host: Host): string {
  return (host.daemonHostId || host.relayHostId || `${host.bridgeHost}:${host.bridgePort}` || host.id).trim();
}

function readServerAliases(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(SERVER_ALIASES_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeServerAliases(aliases: Record<string, string>) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SERVER_ALIASES_STORAGE_KEY, JSON.stringify(aliases));
  } catch {
    // ignore quota errors
  }
}

function readServerUsage(): Record<string, ServerUsageRecord> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(SERVER_USAGE_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeServerUsage(usage: Record<string, ServerUsageRecord>) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SERVER_USAGE_STORAGE_KEY, JSON.stringify(usage));
  } catch {
    // ignore quota errors
  }
}

function computeServerProbabilityScore(host: Host, usage: ServerUsageRecord | undefined, nowMs: number): number {
  const isPinned = Boolean(host.pinned || usage?.pinned);
  const count = usage?.count ?? 0;
  const lastUsedAt = Math.max(usage?.lastUsedAt ?? 0, host.lastConnected || 0);
  const ageHours = lastUsedAt > 0 ? Math.max(0, (nowMs - lastUsedAt) / (1000 * 60 * 60)) : 720;
  const recencyBoost = Math.max(0, 100 - ageHours * 0.5);
  return (isPinned ? 1_000_000 : 0) + count * 100 + recencyBoost;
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
> & {
  error?: string;
};

interface ConnectionsPageProps {
  savedConnections?: Host[];
  activeSessions?: ConnectionsHomeActiveSession[];
  activeSessionId?: string | null;
  relayDevices?: TraversalRelayDeviceSnapshot[];
  onResumeSession?: (sessionId: string) => void;
  onOpenSavedConnection?: (host: Host) => void;
  onRequestStreamTargets?: (sessionId: string) => Promise<{ requestId: string; targets: RemoteWindowStreamTargetManifest[] }>;
  onConnectStreamTarget?: (sessionId: string, target: RemoteWindowStreamTargetManifest) => void;
  onPrepareStreamHost?: (host: Host) => string | void;
  onOpenSettings: () => void;
  focusSettingsButtonNonce?: number;
  onFocusSettingsButtonConsumed?: () => void;
}

const pageStyle: CSSProperties = {
  minHeight: '100dvh',
  maxHeight: '100dvh',
  overflowY: 'auto',
  WebkitOverflowScrolling: 'touch',
  backgroundColor: mobileTheme.colors.lightBg,
  color: mobileTheme.colors.lightText,
};

const contentStyle: CSSProperties = {
  width: 'min(100%, clamp(320px, 70vw, 880px))',
  margin: '0 auto',
  padding: `${mobileTheme.safeArea.top} 16px ${mobileTheme.safeArea.bottom}`,
  boxSizing: 'border-box',
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '16px',
};

const sectionHeaderStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '12px',
};

const sectionTitleStyle: CSSProperties = {
  margin: 0,
  fontSize: '14px',
  fontWeight: 900,
  lineHeight: 1.1,
  letterSpacing: 0,
};

function getSessionLabel(session: ConnectionsHomeActiveSession) {
  return session.customName?.trim()
    || session.title.trim()
    || session.sessionName.trim()
    || session.connectionName.trim()
    || session.id;
}

function getSessionEndpoint(session: ConnectionsHomeActiveSession) {
  return session.resolvedEndpoint?.trim() || `${session.bridgeHost}:${session.bridgePort}`;
}

function getSessionStateColor(state: ConnectionsHomeActiveSession['state']) {
  if (state === 'connected') return 'var(--zterm-settings-success)';
  if (state === 'connecting' || state === 'reconnecting') return 'var(--zterm-settings-warning)';
  if (state === 'error' || state === 'closed') return 'var(--zterm-settings-danger)';
  return mobileTheme.colors.lightMuted;
}

function getHostEndpoint(
  host: Host,
  healthLoad?: HostHealthMediaLoad | null,
  activeSession?: ConnectionsHomeActiveSession | null,
) {
  const port = host.bridgePort || DEFAULT_BRIDGE_PORT;
  if (activeSession?.state === 'connected') {
    if (activeSession.resolvedEndpoint?.trim()) {
      return activeSession.resolvedEndpoint.trim();
    }
  }
  if (healthLoad?.probedHost) {
    return `${healthLoad.probedHost}:${port}`;
  }
  const bridgeHost = host.bridgeHost.trim();
  const tailscaleCandidate = host.tailscaleHost?.trim()
    || (host.relayEndpointCandidates || []).find((c) => c.kind === 'tailscale' && c.host?.trim())?.host?.trim()
    || '';
  const publicIpv4Candidate = host.ipv4Host?.trim() && !isPrivateLanIpv4Host(host.ipv4Host)
    ? host.ipv4Host.trim()
    : '';
  // When away from LAN (no LAN health reply) and the stored bridgeHost is a private LAN IP,
  // prefer Tailscale / public IP / Relay identity instead of showing an unreachable LAN IP.
  if (bridgeHost && isPrivateLanIpv4Host(bridgeHost)) {
    if (tailscaleCandidate) {
      return `${tailscaleCandidate}:${port}`;
    }
    if (publicIpv4Candidate) {
      return `${publicIpv4Candidate}:${port}`;
    }
    if (hasRelayRtcCandidate(host)) {
      const id = host.daemonHostId?.trim() || host.relayHostId?.trim();
      return id ? `Relay · ${id}` : 'Relay 自动线路';
    }
  }
  const fallbackHost = bridgeHost || tailscaleCandidate || publicIpv4Candidate || host.daemonHostId?.trim() || host.relayHostId?.trim() || 'server';
  return `${fallbackHost}:${port}`;
}

function getHostBadge(host: Host) {
  const tagText = (host.tags || []).join(' ').toLowerCase();
  const endpoint = getHostEndpoint(host).toLowerCase();
  if (hasRelayRtcCandidate(host)) {
    return '自动线路';
  }
  if (tagText.includes('tailscale') || endpoint.includes('100.') || endpoint.includes('.ts.net')) {
    return 'Tailscale 线路';
  }
  if (tagText.includes('bridge-server')) {
    return '服务器预设';
  }
  return '直连';
}

function getSessionStateLabel(state: ConnectionsHomeActiveSession['state']) {
  if (state === 'connected') return '已连接';
  if (state === 'connecting') return '连接中';
  if (state === 'reconnecting') return '重新连接中';
  if (state === 'error') return '错误';
  if (state === 'closed') return '已关闭';
  return state;
}

function getServerMark(label: string) {
  const trimmed = label.trim();
  if (!trimmed) return '>';
  return trimmed.slice(0, 1).toUpperCase();
}

function HomeBadge({ children }: { children: string }) {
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

function PlusGlyph() {
  return (
    <svg aria-hidden="true" fill="none" height="20" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" viewBox="0 0 24 24" width="20">
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </svg>
  );
}

function SettingsGlyph() {
  return (
    <svg aria-hidden="true" fill="none" height="20" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" viewBox="0 0 24 24" width="20">
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function ServerGlyph({ label, active = false }: { label: string; active?: boolean }) {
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

export function ConnectionsPage({
  savedConnections = [],
  activeSessions = [],
  activeSessionId = null,
  relayDevices = [],
  onResumeSession,
  onOpenSavedConnection,
  onRequestStreamTargets,
  onConnectStreamTarget,
  onPrepareStreamHost,
  onOpenSettings,
  focusSettingsButtonNonce = 0,
  onFocusSettingsButtonConsumed,
}: ConnectionsPageProps) {
  const settingsEntryRef = useRef<HTMLButtonElement>(null);
  const [serverAliases, setServerAliases] = useState<Record<string, string>>(() => readServerAliases());
  const [serverUsage, setServerUsage] = useState<Record<string, ServerUsageRecord>>(() => readServerUsage());
  const [editingAliasKey, setEditingAliasKey] = useState<string | null>(null);
  const [aliasDraft, setAliasDraft] = useState('');
  const [entryMode, setEntryMode] = useState<'tui' | 'stream'>('tui');
  const [selectedStreamTarget, setSelectedStreamTarget] = useState<{ key: string; label: string; host: Host | null; sessionId: string | null } | null>(null);
  const autoEnterStreamRef = useRef(false);
  const streamLoadGenRef = useRef(0);
  const streamRetryTimerRef = useRef<number | null>(null);
  const [streamTargetsBySession, setStreamTargetsBySession] = useState<Record<string, RemoteWindowStreamTargetManifest[]>>({});
  const [streamTargetsLoading, setStreamTargetsLoading] = useState(false);
  const [streamTargetsError, setStreamTargetsError] = useState<string | null>(null);
  const [streamConnectError, setStreamConnectError] = useState<string | null>(null);

  useEffect(() => {
    if (!focusSettingsButtonNonce) {
      return;
    }
    settingsEntryRef.current?.focus();
    onFocusSettingsButtonConsumed?.();
  }, [focusSettingsButtonNonce, onFocusSettingsButtonConsumed]);

  const orderedActiveSessions = useMemo(() => {
    const rank = (state: ConnectionsHomeActiveSession['state']) => (
      state === 'connected' ? 0 : (state === 'connecting' || state === 'reconnecting') ? 1 : 2
    );
    const sorted = [...activeSessions].sort((left, right) => {
      if (left.id === activeSessionId) return -1;
      if (right.id === activeSessionId) return 1;
      const rankDiff = rank(left.state) - rank(right.state);
      if (rankDiff !== 0) return rankDiff;
      return getSessionLabel(left).localeCompare(getSessionLabel(right));
    });
    const seen = new Set<string>();
    const deduped: ConnectionsHomeActiveSession[] = [];
    for (const session of sorted) {
      const hostKey = (session.daemonHostId?.trim() || `${session.bridgeHost.trim()}:${session.bridgePort}`).toLowerCase();
      const sessionKey = (session.sessionName?.trim() || session.title?.trim() || session.id).toLowerCase();
      const key = `${hostKey}::${sessionKey}`;
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(session);
    }
    return deduped;
  }, [activeSessionId, activeSessions]);

  const streamableMachines = useMemo(() => {
    const byKey = new Map<string, { key: string; label: string; sessionId: string | null; host: Host | null }>();
    for (const session of orderedActiveSessions) {
      if (session.state !== 'connected') continue;
      const key = (session.daemonHostId || session.connectionName || `${session.bridgeHost}:${session.bridgePort}` || session.id).trim();
      if (!byKey.has(key)) {
        const matchedHost = savedConnections.find((h) => (
          (session.daemonHostId && h.daemonHostId === session.daemonHostId)
          || (h.bridgeHost && h.bridgeHost === session.bridgeHost && h.bridgePort === session.bridgePort)
        )) || null;
        byKey.set(key, {
          key,
          label: matchedHost
            ? resolvePreferredServerName(matchedHost, relayDevices)
            : (session.connectionName && !isIpLikeServerLabel(session.connectionName)
              ? session.connectionName
              : getSessionLabel(session)),
          sessionId: session.id,
          host: matchedHost,
        });
      }
    }
    for (const device of relayDevices) {
      if (!device.daemon?.connected) continue;
      const isFullLinuxHost = device.platform === 'linux' && !String((device as { daemonVersion?: string; version?: string }).daemonVersion || (device as { version?: string }).version || '').startsWith('lite-');
      if (device.platform !== 'darwin' && device.platform !== 'win32' && !isFullLinuxHost) continue;
      const key = (device.daemon.hostId || device.deviceId || device.deviceName).trim();
      if (byKey.has(key)) continue;
      const matchedHost = savedConnections.find((h) => (
        h.daemonHostId === device.daemon.hostId
        || h.relayHostId === device.daemon.hostId
        || formatServerDisplayLabel(h.name) === device.deviceName
        || h.name === device.deviceName
      )) || null;
      byKey.set(key, {
        key,
        label: matchedHost ? resolvePreferredServerName(matchedHost, relayDevices) : device.deviceName,
        sessionId: null,
        host: matchedHost,
      });
    }
    return Array.from(byKey.values());
  }, [orderedActiveSessions, relayDevices, savedConnections]);

  const resolvedStreamMachine = useMemo(() => {
    if (!selectedStreamTarget) {
      return null;
    }
    const connectedSession = orderedActiveSessions.find((session) => (
      session.state === 'connected'
      && (
        session.id === selectedStreamTarget.sessionId
        || (selectedStreamTarget.key && session.daemonHostId === selectedStreamTarget.key)
        || (selectedStreamTarget.host?.daemonHostId && session.daemonHostId === selectedStreamTarget.host.daemonHostId)
        || (selectedStreamTarget.host?.relayHostId && session.daemonHostId === selectedStreamTarget.host.relayHostId)
        || (selectedStreamTarget.host?.bridgeHost && session.bridgeHost === selectedStreamTarget.host.bridgeHost && session.bridgePort === selectedStreamTarget.host.bridgePort)
        || (selectedStreamTarget.label && session.connectionName === selectedStreamTarget.label)
      )
    ));
    return {
      ...selectedStreamTarget,
      sessionId: connectedSession?.id ?? null,
    };
  }, [orderedActiveSessions, selectedStreamTarget]);
  const resolvedStreamSessionId = resolvedStreamMachine?.sessionId ?? null;

  const resolvedStreamPendingSession = useMemo(() => {
    if (!resolvedStreamMachine) return null;
    return orderedActiveSessions.find((session) => (
      session.id === selectedStreamTarget?.sessionId
      || (resolvedStreamMachine.host?.daemonHostId && session.daemonHostId === resolvedStreamMachine.host.daemonHostId)
      || (resolvedStreamMachine.host?.bridgeHost && session.bridgeHost === resolvedStreamMachine.host.bridgeHost && session.bridgePort === resolvedStreamMachine.host.bridgePort)
    )) || null;
  }, [orderedActiveSessions, resolvedStreamMachine, selectedStreamTarget]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (window.scrollY > 0 || window.scrollX > 0) {
      window.scrollTo(0, 0);
    }
    if (document.documentElement.scrollTop > 0 || document.documentElement.scrollLeft > 0) {
      document.documentElement.scrollTop = 0;
      document.documentElement.scrollLeft = 0;
    }
    if (document.body.scrollTop > 0 || document.body.scrollLeft > 0) {
      document.body.scrollTop = 0;
      document.body.scrollLeft = 0;
    }
  }, []);

  useEffect(() => {
    setStreamConnectError(null);
    setStreamTargetsError(null);
  }, [selectedStreamTarget?.key]);

  useEffect(() => {
    if (entryMode !== 'stream' || !resolvedStreamMachine || resolvedStreamSessionId) {
      return;
    }
    const pendingError = resolvedStreamPendingSession?.error?.trim();
    if (pendingError) {
      setStreamConnectError(pendingError);
      return;
    }
    const targetLabel = resolvedStreamMachine.label;
    const timer = window.setTimeout(() => {
      setStreamConnectError((current) => current || `连接 ${targetLabel} 超时，请检查网络后重试`);
    }, 12_000);
    return () => window.clearTimeout(timer);
  }, [entryMode, resolvedStreamMachine?.key, resolvedStreamMachine?.label, resolvedStreamPendingSession?.error, resolvedStreamSessionId]);

  const triggerPrepareStreamHost = (machine: { key: string; label: string; host: Host | null }) => {
    if (!machine.host || !onPrepareStreamHost) return;
    streamLoadGenRef.current += 1;
    setStreamConnectError(null);
    setStreamTargetsError(null);
    setStreamTargetsLoading(false);
    setSelectedStreamTarget({ ...machine, sessionId: null });
    try {
      const pendingId = onPrepareStreamHost(machine.host);
      if (typeof pendingId === 'string' && pendingId) {
        setSelectedStreamTarget({ ...machine, sessionId: pendingId });
      }
    } catch (error) {
      setStreamConnectError(error instanceof Error ? error.message : `连接 ${machine.label} 失败`);
    }
  };

  const [lastStreamSession, setLastStreamSession] = useState<LastStreamSessionRecord | null>(() => readLastStreamSession());
  const [autoResumeStream, setAutoResumeStream] = useState<boolean>(() => readAutoResumeStreamEnabled());
  const [networkPolicy, setNetworkPolicy] = useState<RemoteWindowNetworkPolicy>(() => readStoredNetworkPolicy());
  const [hostHealthByKey, setHostHealthByKey] = useState<Record<string, HostHealthMediaLoad>>({});
  const pendingResumeRecordRef = useRef<LastStreamSessionRecord | null>(null);
  const didAutoResumeOnMountRef = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof fetch !== 'function') return undefined;
    if (savedConnections.length === 0) return undefined;
    let cancelled = false;
    const probeSingleCandidate = async (candidateHost: string, port: number): Promise<HostHealthMediaLoad | null> => {
      const startedAt = Date.now();
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 1500);
      try {
        const res = await fetch(`http://${candidateHost}:${port}/health`, {
          signal: controller.signal,
        });
        if (!res.ok) return null;
        const data = (await res.json()) as {
          mediaLoad?: Partial<HostHealthMediaLoad>;
        };
        const ml = data?.mediaLoad;
        if (!ml) return null;
        return {
          probedHost: candidateHost,
          routeKind: classifyDirectRouteKind(candidateHost),
          rttMs: Math.max(1, Date.now() - startedAt),
          onlineClients: Number(ml.onlineClients ?? 0),
          activeEncoders: Number(ml.activeEncoders ?? 0),
          activeStreamsCount: Number(ml.activeStreamsCount ?? 0),
          totalOutboundMbps: Number(ml.totalOutboundMbps ?? 0),
          maxUplinkMbps: Number(ml.maxUplinkMbps ?? 24),
          activeStreams: Array.isArray(ml.activeStreams) ? ml.activeStreams : [],
        };
      } catch {
        return null;
      } finally {
        window.clearTimeout(timer);
      }
    };
    const probeAll = async () => {
      const updates: Record<string, HostHealthMediaLoad> = {};
      await Promise.all(
        savedConnections.map(async (host) => {
          const bridgePort = host.bridgePort || DEFAULT_BRIDGE_PORT;
          const candidateSet = new Set<string>();
          if (host.bridgeHost?.trim()) candidateSet.add(host.bridgeHost.trim());
          if (host.tailscaleHost?.trim()) candidateSet.add(host.tailscaleHost.trim());
          if (host.ipv4Host?.trim()) candidateSet.add(host.ipv4Host.trim());
          for (const c of host.relayEndpointCandidates || []) {
            if ((c.kind === 'lan' || c.kind === 'tailscale') && c.host?.trim()) {
              candidateSet.add(c.host.trim());
            }
          }
          const candidates = Array.from(candidateSet);
          if (candidates.length === 0) return;
          const results = await Promise.all(
            candidates.map((cand) => probeSingleCandidate(cand, bridgePort)),
          );
          const reachable = results.filter((r): r is HostHealthMediaLoad => r !== null);
          if (reachable.length === 0) return;
          reachable.sort((a, b) => a.rttMs - b.rttMs);
          updates[host.id] = reachable[0]!;
        }),
      );
      if (!cancelled) {
        setHostHealthByKey(updates);
      }
    };
    void probeAll();
    const interval = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void probeAll();
    }, 10_000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [savedConnections]);

  const launchAndRememberStreamTarget = (
    sessionId: string,
    target: RemoteWindowStreamTargetManifest,
    machine?: { key: string; label: string; host: Host | null } | null,
  ) => {
    const ownerMachine = machine ?? resolvedStreamMachine;
    if (ownerMachine) {
      const record: LastStreamSessionRecord = {
        machineKey: ownerMachine.key,
        machineLabel: ownerMachine.label,
        hostId: ownerMachine.host?.id,
        streamTargetId: target.streamTargetId,
        appBundleId: target.videoTarget.appBundleId || '',
        title: target.videoTarget.title || target.videoTarget.appBundleId || target.streamTargetId,
        savedAt: Date.now(),
      };
      writeLastStreamSession(record);
      setLastStreamSession(record);
    }
    onConnectStreamTarget?.(sessionId, target);
  };

  const matchSavedStreamTarget = (
    targets: readonly RemoteWindowStreamTargetManifest[],
    record: LastStreamSessionRecord,
  ): RemoteWindowStreamTargetManifest | null => {
    return targets.find((t) => t.streamTargetId === record.streamTargetId)
      || (record.appBundleId
        ? targets.find((t) => t.videoTarget.appBundleId === record.appBundleId && (!record.title || t.videoTarget.title === record.title))
          || targets.find((t) => t.videoTarget.appBundleId === record.appBundleId)
        : undefined)
      || pickDefaultStreamTarget(targets);
  };

  const matchedLastStreamMachine = useMemo(() => {
    if (!lastStreamSession) return null;
    return streamableMachines.find((m) => (
      m.key === lastStreamSession.machineKey
      || (lastStreamSession.hostId && m.host?.id === lastStreamSession.hostId)
      || m.label === lastStreamSession.machineLabel
    )) || null;
  }, [lastStreamSession, streamableMachines]);

  const handleResumeLastStream = (record: LastStreamSessionRecord) => {
    const machine = streamableMachines.find((m) => (
      m.key === record.machineKey
      || (record.hostId && m.host?.id === record.hostId)
      || m.label === record.machineLabel
    ));
    if (!machine) return;
    setEntryMode('stream');
    setStreamConnectError(null);
    pendingResumeRecordRef.current = record;
    autoEnterStreamRef.current = false;
    if (machine.sessionId) {
      setSelectedStreamTarget(machine);
      const cached = streamTargetsBySession[machine.sessionId];
      if (cached && cached.length > 0) {
        const matched = matchSavedStreamTarget(cached, record);
        if (matched) {
          pendingResumeRecordRef.current = null;
          launchAndRememberStreamTarget(machine.sessionId, matched, machine);
          return;
        }
      }
      void loadStreamTargets(machine.sessionId, 0, machine.host);
    } else if (machine.host && onPrepareStreamHost) {
      triggerPrepareStreamHost(machine);
    }
  };

  useEffect(() => {
    if (coldStartAutoResumeConsumed || didAutoResumeOnMountRef.current || !autoResumeStream || !lastStreamSession || !matchedLastStreamMachine) {
      return;
    }
    coldStartAutoResumeConsumed = true;
    didAutoResumeOnMountRef.current = true;
    handleResumeLastStream(lastStreamSession);
  }, [autoResumeStream, lastStreamSession, matchedLastStreamMachine]);

  useEffect(() => {
    if (typeof document === 'undefined' || !autoResumeStream || !lastStreamSession || !matchedLastStreamMachine) {
      return undefined;
    }
    let wasHidden = document.visibilityState === 'hidden';
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        wasHidden = true;
        return;
      }
      if (wasHidden && document.visibilityState === 'visible') {
        wasHidden = false;
        handleResumeLastStream(lastStreamSession);
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [autoResumeStream, lastStreamSession, matchedLastStreamMachine]);

  useEffect(() => () => {
    if (streamRetryTimerRef.current !== null) {
      window.clearTimeout(streamRetryTimerRef.current);
      streamRetryTimerRef.current = null;
    }
  }, []);

  const loadStreamTargets = async (
    sessionId: string,
    attempt = 0,
    ownerHostOverride?: Host | null,
  ) => {
    if (!onRequestStreamTargets) {
      return;
    }
    if (streamRetryTimerRef.current !== null) {
      window.clearTimeout(streamRetryTimerRef.current);
      streamRetryTimerRef.current = null;
    }
    const reqGen = attempt === 0 ? ++streamLoadGenRef.current : streamLoadGenRef.current;
    setStreamTargetsLoading(true);
    setStreamTargetsError(null);
    let scheduledRetry = false;
    try {
      const response = await onRequestStreamTargets(sessionId);
      if (streamLoadGenRef.current !== reqGen) {
        return;
      }
      setStreamTargetsBySession((current) => ({
        ...current,
        [sessionId]: response.targets,
      }));
      if (pendingResumeRecordRef.current && onConnectStreamTarget) {
        const record = pendingResumeRecordRef.current;
        pendingResumeRecordRef.current = null;
        const matched = matchSavedStreamTarget(response.targets, record);
        if (matched) {
          launchAndRememberStreamTarget(sessionId, matched, resolvedStreamMachine);
        }
      } else if (autoEnterStreamRef.current && onConnectStreamTarget) {
        autoEnterStreamRef.current = false;
        const defaultTarget = pickDefaultStreamTarget(response.targets);
        if (defaultTarget) {
          launchAndRememberStreamTarget(sessionId, defaultTarget, resolvedStreamMachine);
        }
      }
    } catch (error) {
      if (streamLoadGenRef.current !== reqGen) {
        return;
      }
      const rawMessage = error instanceof Error ? error.message : '读取可串流窗口失败';
      const maxAutoRetries = 6;
      if (isTransientStreamCatalogError(rawMessage) && attempt < maxAutoRetries) {
        const ownerHost = ownerHostOverride ?? resolvedStreamMachine?.host ?? matchedLastStreamMachine?.host ?? null;
        let nextSessionId = sessionId;
        if (attempt === 0 && ownerHost && onPrepareStreamHost) {
          try {
            const prepared = onPrepareStreamHost(ownerHost);
            if (typeof prepared === 'string' && prepared.trim()) {
              nextSessionId = prepared.trim();
            }
          } catch {
            // Keep retrying with existing sessionId while transport recovers.
          }
        }
        const retryDelaysMs = [350, 600, 1000, 1200, 1500, 1500];
        const delayMs = retryDelaysMs[attempt] ?? 1500;
        scheduledRetry = true;
        streamRetryTimerRef.current = window.setTimeout(() => {
          streamRetryTimerRef.current = null;
          if (streamLoadGenRef.current !== reqGen) return;
          void loadStreamTargets(nextSessionId, attempt + 1, ownerHost);
        }, delayMs);
        return;
      }
      setStreamTargetsError(
        isTransientStreamCatalogError(rawMessage)
          ? '连接恢复超时，请点击「刷新」重试'
          : rawMessage,
      );
    } finally {
      if (streamLoadGenRef.current === reqGen && !scheduledRetry) {
        setStreamTargetsLoading(false);
      }
    }
  };

  useEffect(() => {
    if (entryMode !== 'stream' || !resolvedStreamSessionId || !onRequestStreamTargets) {
      return;
    }
    const cached = streamTargetsBySession[resolvedStreamSessionId];
    if (cached && cached.length > 0) {
      if (pendingResumeRecordRef.current && onConnectStreamTarget) {
        const record = pendingResumeRecordRef.current;
        pendingResumeRecordRef.current = null;
        const matched = matchSavedStreamTarget(cached, record);
        if (matched) {
          launchAndRememberStreamTarget(resolvedStreamSessionId, matched, resolvedStreamMachine);
        }
      }
      return;
    }
    void loadStreamTargets(resolvedStreamSessionId);
  }, [entryMode, resolvedStreamSessionId, onRequestStreamTargets]);

  const handleSelectStreamServer = (host: Host) => {
    recordServerUsage(host);
    streamLoadGenRef.current += 1;
    setStreamConnectError(null);
    setStreamTargetsError(null);
    setStreamTargetsLoading(false);
    const key = getServerPrefKey(host);
    const label = serverAliases[key] || formatServerDisplayLabel(host.name) || host.name;
    const connectedSession = orderedActiveSessions.find((session) => (
      session.state === 'connected'
      && (
        (host.daemonHostId && session.daemonHostId === host.daemonHostId)
        || (host.bridgeHost && session.bridgeHost === host.bridgeHost && session.bridgePort === host.bridgePort)
      )
    ));
    if (connectedSession) {
      setSelectedStreamTarget({ key, label, host, sessionId: connectedSession.id });
      const cached = streamTargetsBySession[connectedSession.id];
      if (cached && cached.length > 0 && onConnectStreamTarget) {
        const defaultTarget = pickDefaultStreamTarget(cached);
        if (defaultTarget) {
          autoEnterStreamRef.current = false;
          onConnectStreamTarget(connectedSession.id, defaultTarget);
          return;
        }
      }
      autoEnterStreamRef.current = true;
      void loadStreamTargets(connectedSession.id);
      return;
    }
    autoEnterStreamRef.current = true;
    triggerPrepareStreamHost({ key, label, host });
  };

  const openStreamEntryForSession = (sessionId: string) => {
    autoEnterStreamRef.current = false;
    streamLoadGenRef.current += 1;
    setStreamConnectError(null);
    setStreamTargetsError(null);
    const matched = streamableMachines.find((m) => m.sessionId === sessionId);
    setSelectedStreamTarget(matched ?? { key: sessionId, label: sessionId, host: null, sessionId });
    setEntryMode('stream');
    if (onRequestStreamTargets && !streamTargetsBySession[sessionId]) {
      void loadStreamTargets(sessionId);
    }
  };

  const orderedSavedConnections = useMemo(() => {
    const nowMs = Date.now();
    return [...savedConnections].sort((left, right) => {
      const leftScore = computeServerProbabilityScore(left, serverUsage[getServerPrefKey(left)], nowMs);
      const rightScore = computeServerProbabilityScore(right, serverUsage[getServerPrefKey(right)], nowMs);
      if (rightScore !== leftScore) {
        return rightScore - leftScore;
      }
      const timeDelta = (right.lastConnected || right.createdAt) - (left.lastConnected || left.createdAt);
      return timeDelta || left.name.localeCompare(right.name);
    });
  }, [savedConnections, serverUsage]);

  const recordServerUsage = (host: Host) => {
    const key = getServerPrefKey(host);
    setServerUsage((current) => {
      const prev = current[key];
      const next = {
        ...current,
        [key]: {
          count: (prev?.count ?? 0) + 1,
          lastUsedAt: Date.now(),
          ...(prev?.pinned ? { pinned: true } : {}),
        },
      };
      writeServerUsage(next);
      return next;
    });
  };

  const handleOpenServerWithUsage = (host: Host) => {
    recordServerUsage(host);
    onOpenSavedConnection?.(host);
  };

  const handleToggleServerFavorite = (host: Host) => {
    const key = getServerPrefKey(host);
    setServerUsage((current) => {
      const prev = current[key];
      const next = {
        ...current,
        [key]: {
          count: prev?.count ?? 0,
          lastUsedAt: prev?.lastUsedAt ?? (host.lastConnected || 0),
          pinned: !Boolean(prev?.pinned || host.pinned),
        },
      };
      writeServerUsage(next);
      return next;
    });
  };

  const handleSaveAlias = (key: string) => {
    const trimmed = aliasDraft.trim();
    setServerAliases((current) => {
      const next = { ...current };
      if (trimmed) {
        next[key] = trimmed;
      } else {
        delete next[key];
      }
      writeServerAliases(next);
      return next;
    });
    setEditingAliasKey(null);
    setAliasDraft('');
  };

  return (
    <main
      data-testid="connections-home"
      className="connections-home-shell"
      style={pageStyle}
    >
      <div style={contentStyle}>
        <header
          data-testid="connections-home-header"
          style={{
            position: 'sticky',
            top: 0,
            zIndex: 4,
            margin: `calc(${mobileTheme.safeArea.top} * -1) -16px 0`,
            padding: `${mobileTheme.safeArea.top} 16px 14px`,
            backgroundColor: 'color-mix(in srgb, var(--zterm-settings-background) 94%, transparent)',
            backdropFilter: 'blur(14px)',
            borderBottom: `1px solid ${mobileTheme.colors.lightBorder}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0 }}>
            <div
              aria-hidden="true"
              style={{
                width: '48px',
                height: '48px',
                borderRadius: '16px',
                backgroundColor: 'var(--zterm-skeu-material-active)',
                color: 'var(--zterm-settings-accent)',
                display: 'grid',
                placeItems: 'center',
                fontSize: '18px',
                fontWeight: 950,
                boxShadow: 'var(--zterm-settings-shadow)',
                flex: '0 0 auto',
              }}
            >
              &gt;_
            </div>
            <div style={{ minWidth: 0 }}>
              <h1 style={{ margin: 0, fontSize: '22px', lineHeight: 1.05, fontWeight: 920, letterSpacing: 0 }}>
                zterm
              </h1>
              <div style={{ marginTop: '5px', display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
                <HomeBadge>{`${orderedSavedConnections.length} 台服务器`}</HomeBadge>
                {orderedActiveSessions.length > 0 ? <HomeBadge>{`${orderedActiveSessions.length} 个活跃会话`}</HomeBadge> : null}
              </div>
            </div>
          </div>
          <AmbientButton
            variant="settings"
            data-connections-settings-entry="true"
            ref={settingsEntryRef}
            aria-label="设置和升级"
            title="设置和升级"
            onClick={onOpenSettings}
          >
            <SettingsGlyph />
            <span>设置</span>
          </AmbientButton>
        </header>

        <div
          data-testid="home-network-policy-bar"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            padding: '6px 10px',
            borderRadius: '12px',
            border: '1px solid var(--zterm-panel-border)',
            background: 'var(--zterm-panel-surface)',
            minWidth: 0,
          }}
        >
          <span style={{ fontSize: '12px', fontWeight: 800, color: mobileTheme.colors.lightMuted, whiteSpace: 'nowrap' }}>
            网络策略
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px', minWidth: 0 }}>
            {NETWORK_POLICY_OPTIONS.map((option) => {
              const active = networkPolicy === option.id;
              return (
                <AmbientButton
                  key={option.id}
                  type="button"
                  data-testid={`network-policy-${option.id}`}
                  aria-pressed={active}
                  onClick={() => {
                    setNetworkPolicy(option.id);
                    writeStoredNetworkPolicy(option.id);
                  }}
                  style={{
                    height: '28px',
                    padding: '0 9px',
                    borderRadius: '8px',
                    fontSize: '11px',
                    fontWeight: active ? 850 : 700,
                    whiteSpace: 'nowrap',
                    border: active ? '1px solid var(--zterm-panel-accent-border)' : '1px solid transparent',
                    background: active ? 'var(--zterm-panel-active)' : 'transparent',
                    color: active ? 'var(--zterm-panel-accent)' : mobileTheme.colors.lightMuted,
                    cursor: 'pointer',
                  }}
                >
                  {option.label}
                </AmbientButton>
              );
            })}
          </div>
        </div>

        {lastStreamSession && matchedLastStreamMachine ? (
          <div
            data-testid="resume-last-stream-card"
            className="zterm-skeu-card"
            style={{
              padding: '10px 12px',
              borderRadius: '14px',
              border: '1px solid var(--zterm-panel-accent-border)',
              background: 'var(--zterm-panel-surface)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              minWidth: 0,
              maxWidth: '100%',
              boxSizing: 'border-box',
              overflow: 'hidden',
            }}
          >
            <div style={{ minWidth: 0, flex: '1 1 auto' }}>
              <div style={{ fontSize: '13px', fontWeight: 850, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {matchedLastStreamMachine.label} · {lastStreamSession.title.split(' - ')[0].slice(0, 18)}
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
              <AmbientButton
                type="button"
                data-testid="auto-resume-last-stream-toggle"
                aria-pressed={autoResumeStream}
                onClick={() => {
                  const next = !autoResumeStream;
                  coldStartAutoResumeConsumed = true;
                  setAutoResumeStream(next);
                  writeAutoResumeStreamEnabled(next);
                }}
                style={{
                  height: '32px',
                  padding: '0 10px',
                  borderRadius: '9px',
                  fontSize: '12px',
                  fontWeight: 700,
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                  border: autoResumeStream ? '1px solid var(--zterm-panel-accent-border)' : '1px solid var(--zterm-panel-border)',
                  background: autoResumeStream ? 'var(--zterm-panel-active)' : 'transparent',
                  color: autoResumeStream ? 'var(--zterm-panel-accent)' : mobileTheme.colors.lightMuted,
                }}
              >
                {autoResumeStream ? '自动:开' : '自动:关'}
              </AmbientButton>
              <AmbientButton
                type="button"
                data-testid="resume-last-stream-button"
                onClick={() => handleResumeLastStream(lastStreamSession)}
                style={{
                  height: '32px',
                  padding: '0 14px',
                  borderRadius: '9px',
                  fontSize: '12px',
                  fontWeight: 800,
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                  border: '1px solid var(--zterm-panel-accent-border)',
                  background: 'var(--zterm-panel-active)',
                  color: 'var(--zterm-panel-accent)',
                }}
              >
                恢复
              </AmbientButton>
            </div>
          </div>
        ) : null}

        {entryMode === 'stream' ? (
          <section aria-label="串流入口" data-testid="home-stream-entry-panel" style={{ display: 'grid', gap: '12px' }}>
            {streamableMachines.length === 0 && orderedSavedConnections.length === 0 ? (
              <div
                className="zterm-skeu-card"
                style={{
                  padding: '20px 18px',
                  display: 'grid',
                  gap: '10px',
                  textAlign: 'center',
                }}
              >
                <div style={{ fontSize: '15px', fontWeight: 850 }}>暂无已连接的可串流机器</div>
                <div style={{ fontSize: '13px', color: mobileTheme.colors.lightMuted }}>
                  请先添加或连接一台 Mac 或桌面主机，再选择桌面或应用窗口进行串流。
                </div>
                <div>
                  <AmbientButton type="button" variant="accent" onClick={() => setEntryMode('tui')}>
                    返回终端列表
                  </AmbientButton>
                </div>
              </div>
            ) : (
              <>
                {orderedSavedConnections.length === 0 && streamableMachines.length > 0 ? (
                  <>
                    <div style={sectionHeaderStyle}>
                      <h2 style={sectionTitleStyle}>可串流机器</h2>
                      <span style={{ color: mobileTheme.colors.lightMuted, fontSize: '12px', fontWeight: 800 }}>
                        {streamableMachines.length}
                      </span>
                    </div>
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      {streamableMachines.map((machine) => {
                        const selected = machine.key === resolvedStreamMachine?.key;
                        return (
                          <AmbientButton
                            key={machine.key}
                            type="button"
                            data-testid="stream-entry-machine-chip"
                            onClick={() => {
                              setStreamConnectError(null);
                              if (machine.sessionId) {
                                setSelectedStreamTarget(machine);
                                void loadStreamTargets(machine.sessionId, 0, machine.host);
                              } else if (machine.host && onPrepareStreamHost) {
                                triggerPrepareStreamHost(machine);
                              } else {
                                setSelectedStreamTarget(machine);
                              }
                            }}
                            style={{
                              height: '36px',
                              padding: '0 12px',
                              borderRadius: '10px',
                              border: selected ? '1px solid var(--zterm-panel-accent-border)' : '1px solid var(--zterm-panel-border)',
                              background: selected ? 'var(--zterm-panel-active)' : 'var(--zterm-panel-surface)',
                              color: selected ? 'var(--zterm-panel-accent)' : 'var(--zterm-panel-text)',
                              fontWeight: 800,
                              fontSize: '13px',
                            }}
                          >
                            {machine.label}
                          </AmbientButton>
                        );
                      })}
                    </div>
                  </>
                ) : null}
                {resolvedStreamMachine && !resolvedStreamSessionId ? (
                  <div
                    data-testid="stream-entry-status"
                    style={{
                      padding: '10px 12px',
                      borderRadius: '12px',
                      border: '1px solid var(--zterm-panel-border)',
                      background: 'var(--zterm-panel-surface)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '10px',
                      fontSize: '13px',
                    }}
                  >
                    <span style={{ color: streamConnectError || resolvedStreamPendingSession?.state === 'error' || resolvedStreamPendingSession?.state === 'disconnected' ? 'var(--zterm-settings-danger)' : mobileTheme.colors.lightMuted }}>
                      {streamConnectError
                        ? `连接失败：${streamConnectError}`
                        : resolvedStreamPendingSession?.state === 'error' || resolvedStreamPendingSession?.state === 'disconnected'
                          ? `连接 ${resolvedStreamMachine.label} 失败或已断开，请重试`
                          : `正在连接 ${resolvedStreamMachine.label}…`}
                    </span>
                    {resolvedStreamMachine.host && onPrepareStreamHost ? (
                      <AmbientButton
                        type="button"
                        data-testid="stream-entry-retry-connect"
                        onClick={() => triggerPrepareStreamHost(resolvedStreamMachine)}
                        style={{ height: '30px', padding: '0 10px', borderRadius: '8px', fontSize: '12px', fontWeight: 800, whiteSpace: 'nowrap' }}
                      >
                        重试
                      </AmbientButton>
                    ) : null}
                  </div>
                ) : null}
                {resolvedStreamMachine ? (
                  <>
                <div style={sectionHeaderStyle}>
                  <h2 style={sectionTitleStyle}>
                    {resolvedStreamMachine ? `串流选项 · ${resolvedStreamMachine.label}` : '串流选项'}
                  </h2>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    {resolvedStreamSessionId ? (
                      <AmbientButton
                        type="button"
                        data-testid="stream-entry-refresh-targets"
                        onClick={() => { void loadStreamTargets(resolvedStreamSessionId); }}
                        style={{ height: '30px', padding: '0 10px', borderRadius: '8px', fontSize: '12px', fontWeight: 800 }}
                      >
                        {streamTargetsLoading ? '加载中…' : '刷新'}
                      </AmbientButton>
                    ) : null}
                    <AmbientButton
                      type="button"
                      onClick={() => {
                        setEntryMode('tui');
                        setSelectedStreamTarget(null);
                      }}
                      style={{ height: '30px', padding: '0 10px', borderRadius: '8px', fontSize: '12px', fontWeight: 700 }}
                    >
                      收起
                    </AmbientButton>
                  </div>
                </div>
                {streamTargetsError ? (
                  <div style={{ fontSize: '12px', color: 'var(--zterm-settings-danger)' }}>{streamTargetsError}</div>
                ) : null}
                <div data-testid="stream-entry-target-list" style={{ display: 'grid', gap: '8px' }}>
                  {(resolvedStreamSessionId ? (streamTargetsBySession[resolvedStreamSessionId] || []) : []).map((target) => {
                    const isDesktop = target.videoTarget.windowId.startsWith('display:');
                    const title = target.videoTarget.title || target.videoTarget.appBundleId || target.streamTargetId;
                    const bounds = target.videoTarget.windowBoundsTopLeftPx;
                    return (
                      <AmbientButton
                        key={target.streamTargetId}
                        type="button"
                        data-testid="stream-entry-target-row"
                        onClick={() => resolvedStreamSessionId && launchAndRememberStreamTarget(resolvedStreamSessionId, target, resolvedStreamMachine)}
                        style={{
                          width: '100%',
                          padding: '12px 14px',
                          borderRadius: '14px',
                          border: '1px solid var(--zterm-panel-border)',
                          background: 'var(--zterm-panel-surface)',
                          color: 'var(--zterm-panel-text)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '10px',
                          textAlign: 'left',
                        }}
                      >
                        <span style={{ minWidth: 0, flex: 1 }}>
                          <span style={{ display: 'block', fontSize: '14px', fontWeight: 900, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {title}
                          </span>
                          <span style={{ display: 'block', marginTop: '3px', fontSize: '12px', color: mobileTheme.colors.lightMuted }}>
                            {isDesktop ? '全屏桌面' : '应用窗口'}{bounds ? ` · ${Math.round(bounds.width)}×${Math.round(bounds.height)}` : ''}
                          </span>
                        </span>
                        <span style={{ fontSize: '12px', fontWeight: 900, color: 'var(--zterm-panel-accent)', whiteSpace: 'nowrap' }}>
                          进入串流 →
                        </span>
                      </AmbientButton>
                    );
                  })}
                  {!streamTargetsLoading && resolvedStreamSessionId && (streamTargetsBySession[resolvedStreamSessionId] || []).length === 0 ? (
                    <div style={{ fontSize: '13px', color: mobileTheme.colors.lightMuted, padding: '8px 0' }}>
                      暂无可用串流目标，请点击右上角「刷新」重试。
                    </div>
                  ) : null}
                </div>
                  </>
                ) : null}
              </>
            )}
          </section>
        ) : null}
        {orderedActiveSessions.length > 0 ? (
          <section aria-labelledby="active-connections-title" style={{ display: 'grid', gap: '10px' }}>
            <div style={sectionHeaderStyle}>
              <h2 id="active-connections-title" style={sectionTitleStyle}>活跃会话</h2>
              <span style={{ color: mobileTheme.colors.lightMuted, fontSize: '12px', fontWeight: 800 }}>
                {orderedActiveSessions.length}
              </span>
            </div>
            <div data-testid="active-session-list" style={{ display: 'grid', gap: '10px' }}>
              {orderedActiveSessions.map((session) => {
                const label = getSessionLabel(session);
                const stateColor = getSessionStateColor(session.state);
                const canStream = session.state === 'connected';
                return (
                  <div key={session.id} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <AmbientButton
                    variant="active-session"
                    selected={session.id === activeSessionId}
                    data-testid="active-session-row"
                    aria-label={`恢复 ${label}`}
                    onClick={() => onResumeSession?.(session.id)}
                    style={{ flex: 1, minWidth: 0 }}
                  >
                    <ServerGlyph label={label} active />
                    <span style={{ minWidth: 0 }}>
                      <span style={{ display: 'block', fontSize: '15px', fontWeight: 900, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {label}
                      </span>
                      <span style={{ display: 'block', marginTop: '5px', color: mobileTheme.colors.lightMuted, fontSize: '12px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {session.connectionName} · {getSessionEndpoint(session)}
                      </span>
                    </span>
                    <span
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        color: stateColor,
                        fontSize: '11px',
                        fontWeight: 900,
                        textTransform: 'uppercase',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      <span
                        aria-hidden="true"
                        style={{
                          width: '7px',
                          height: '7px',
                          borderRadius: '999px',
                          backgroundColor: stateColor,
                        }}
                      />
                      {session.id === activeSessionId ? '当前' : getSessionStateLabel(session.state)}
                    </span>
                  </AmbientButton>
                  {canStream && onRequestStreamTargets ? (
                    <AmbientButton
                      type="button"
                      data-testid="active-session-stream-entry"
                      aria-label={`串流 ${label}`}
                      onClick={() => openStreamEntryForSession(session.id)}
                      style={{
                        height: '44px',
                        padding: '0 12px',
                        borderRadius: '12px',
                        border: '1px solid var(--zterm-panel-accent-border)',
                        background: 'var(--zterm-panel-active)',
                        color: 'var(--zterm-panel-accent)',
                        fontSize: '12px',
                        fontWeight: 900,
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                      }}
                    >
                      可串流
                    </AmbientButton>
                  ) : null}
                  </div>
                );
              })}
            </div>
          </section>
        ) : null}

        {(() => {
          const visibleSavedConnections = orderedSavedConnections;
          return (
            <section aria-labelledby="saved-connections-title" style={{ display: 'grid', gap: '10px' }}>
              <div style={sectionHeaderStyle}>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', minWidth: 0 }}>
                  <h2 id="saved-connections-title" style={sectionTitleStyle}>
                    服务器
                  </h2>
                  <span style={{ color: mobileTheme.colors.lightMuted, fontSize: '12px', fontWeight: 800 }}>
                    {visibleSavedConnections.length}
                  </span>
                </div>
                <AmbientButton
                  variant="accent"
                  aria-label="配置服务器"
                  title="配置服务器"
                  onClick={onOpenSettings}
                >
                  <PlusGlyph />
                </AmbientButton>
              </div>
              {visibleSavedConnections.length === 0 ? (
            <div
              className="zterm-skeu-card"
              data-testid="connections-empty-state"
              role="region"
              aria-label="暂无已配置服务器"
              style={{
                minHeight: '160px',
                padding: '20px 18px',
                borderStyle: 'dashed',
                color: mobileTheme.colors.lightText,
                display: 'grid',
                gap: '10px',
                justifyItems: 'center',
                alignContent: 'center',
                textAlign: 'center',
              }}
            >
              <div style={{ fontSize: '15px', fontWeight: 850 }}>
                <span>暂无已配置服务器</span>
                <span aria-hidden="true"> · </span>
                配置第一台服务器以开始终端会话
              </div>
              <div style={{ fontSize: '13px', color: mobileTheme.colors.lightMuted, lineHeight: 1.5, maxWidth: '28em' }}>
                添加 Tailscale IP、桥接地址或 Relay 设备，即可从任意设备打开或重新加入 session。
              </div>
              <AmbientButton
                variant="accent-wide"
                aria-label="添加第一台服务器"
                title="添加服务器"
                onClick={onOpenSettings}
              >
                <PlusGlyph />
                添加服务器
              </AmbientButton>
            </div>
          ) : (
            <div data-testid="saved-connection-list" style={{ display: 'grid', gap: '10px' }}>
              {visibleSavedConnections.map((host) => {
                const prefKey = getServerPrefKey(host);
                const alias = serverAliases[prefKey];
                const usage = serverUsage[prefKey];
                const isPinned = Boolean(host.pinned || usage?.pinned);
                const isFrequent = isPinned || (usage?.count ?? 0) >= 3;
                const rawLabel = resolvePreferredServerName(host, relayDevices);
                const displayName = alias || rawLabel;
                const healthLoad = hostHealthByKey[host.id];
                const matchedActiveSession = orderedActiveSessions.find((session) => (
                  (host.daemonHostId && session.daemonHostId === host.daemonHostId)
                  || (host.relayHostId && session.daemonHostId === host.relayHostId)
                  || (host.bridgeHost && session.bridgeHost === host.bridgeHost && session.bridgePort === host.bridgePort)
                )) || null;
                const endpoint = getHostEndpoint(host, healthLoad, matchedActiveSession);
                const hostBadge = getHostBadge(host);
                const relayAvailable = hasRelayRtcCandidate(host);
                const isEditingAlias = editingAliasKey === prefKey;
                const serverStreamable = streamableMachines.some((machine) => (
                  machine.host?.id === host.id
                  || (host.daemonHostId && machine.key === host.daemonHostId)
                ));
                const routeProbeLabel = healthLoad
                  ? `${healthLoad.routeKind === 'tailscale' ? 'Tailscale' : healthLoad.routeKind === 'lan' ? '局域网' : '公网'} ${healthLoad.rttMs}ms`
                  : null;
                const loadBadgeText = healthLoad
                  ? `${healthLoad.onlineClients}端在线 · ${healthLoad.activeEncoders}路编码${healthLoad.totalOutboundMbps > 0 ? ` · ${healthLoad.totalOutboundMbps}/${healthLoad.maxUplinkMbps}M` : ''}`
                  : null;
                return (
                  <div
                    key={host.id}
                    className="zterm-skeu-card"
                    data-testid="saved-connection-row"
                    style={{
                      width: '100%',
                      minHeight: '82px',
                      color: mobileTheme.colors.lightText,
                      display: 'grid',
                      gridTemplateColumns: '1fr',
                      alignItems: 'center',
                      textAlign: 'left',
                      overflow: 'hidden',
                    }}
                  >
                    <AmbientButton
                      variant="saved-open"
                      data-testid="saved-connection-open"
                      aria-label={`打开 ${displayName}`}
                      onClick={() => handleOpenServerWithUsage(host)}
                    >
                      <ServerGlyph label={displayName} />
                      <span style={{ minWidth: 0 }}>
                        <span style={{ display: 'block', fontSize: '15px', fontWeight: 900, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {displayName}
                        </span>
                        <span style={{ display: 'block', marginTop: '5px', color: mobileTheme.colors.lightMuted, fontSize: '12px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {alias ? `${rawLabel} · ${endpoint}` : endpoint}
                        </span>
                        <span style={{ marginTop: '8px', display: 'flex', gap: '6px', minWidth: 0, flexWrap: 'wrap' }}>
                          <HomeBadge>{hostBadge}</HomeBadge>
                          {routeProbeLabel ? <HomeBadge>{routeProbeLabel}</HomeBadge> : (relayAvailable && hostBadge !== '自动线路' ? <HomeBadge>自动线路</HomeBadge> : null)}
                          {serverStreamable ? <HomeBadge>可串流</HomeBadge> : null}
                          {loadBadgeText ? <HomeBadge>{loadBadgeText}</HomeBadge> : null}
                          {isFrequent ? <HomeBadge>{isPinned ? '常用' : `常用 · ${usage?.count ?? 0}次`}</HomeBadge> : null}
                        </span>
                      </span>
                      <span
                        style={{ display: 'flex', alignItems: 'center', gap: '6px' }}
                        onClick={(event) => event.stopPropagation()}
                      >
                        <AmbientButton
                          type="button"
                          aria-label={isPinned ? `取消常用 ${displayName}` : `设为常用 ${displayName}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            handleToggleServerFavorite(host);
                          }}
                          style={{ minWidth: '30px', width: '30px', height: '30px', padding: 0, borderRadius: '10px', fontSize: '14px' }}
                          title={isPinned ? '取消常用' : '设为常用'}
                        >
                          {isPinned ? '★' : '☆'}
                        </AmbientButton>
                        <AmbientButton
                          type="button"
                          aria-label={`设置 ${rawLabel} 别名`}
                          onClick={(event) => {
                            event.stopPropagation();
                            setEditingAliasKey(isEditingAlias ? null : prefKey);
                            setAliasDraft(alias || '');
                          }}
                          style={{ minWidth: '30px', height: '30px', padding: '0 8px', borderRadius: '10px', fontSize: '11px' }}
                          title="设置别名"
                        >
                          别名
                        </AmbientButton>
                      </span>
                    </AmbientButton>
                    <div
                      data-testid="saved-connection-entry-actions"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                        padding: '0 14px 12px',
                      }}
                      onClick={(event) => event.stopPropagation()}
                    >
                      <AmbientButton
                        type="button"
                        data-testid="saved-connection-open-tui"
                        aria-label={`终端 ${displayName}`}
                        onClick={() => handleOpenServerWithUsage(host)}
                        style={{
                          flex: '1 1 0',
                          minHeight: '34px',
                          padding: '0 12px',
                          borderRadius: '10px',
                          fontSize: '13px',
                          fontWeight: 850,
                          border: '1px solid var(--zterm-panel-border)',
                          background: 'var(--zterm-panel-active)',
                          color: 'var(--zterm-panel-text)',
                        }}
                      >
                        TUI 终端
                      </AmbientButton>
                      {serverStreamable ? (
                        <AmbientButton
                          type="button"
                          data-testid="saved-connection-open-stream"
                          aria-label={`串流 ${displayName}`}
                          onClick={() => {
                            setEntryMode('stream');
                            handleSelectStreamServer(host);
                          }}
                          style={{
                            flex: '1 1 0',
                            minHeight: '34px',
                            padding: '0 12px',
                            borderRadius: '10px',
                            fontSize: '13px',
                            fontWeight: 850,
                            border: '1px solid var(--zterm-panel-accent-border)',
                            background: 'var(--zterm-panel-active)',
                            color: 'var(--zterm-panel-accent)',
                          }}
                        >
                          远程串流
                        </AmbientButton>
                      ) : null}
                    </div>
                    {healthLoad && healthLoad.activeStreams.length > 0 ? (
                      <div
                        data-testid="server-active-streams-strip"
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '6px',
                          flexWrap: 'wrap',
                          padding: '0 14px 10px',
                        }}
                        onClick={(event) => event.stopPropagation()}
                      >
                        <span style={{ fontSize: '11px', fontWeight: 800, color: mobileTheme.colors.lightMuted }}>
                          在线串流
                        </span>
                        {healthLoad.activeStreams.slice(0, 3).map((stream) => (
                          <AmbientButton
                            key={stream.streamId}
                            type="button"
                            onClick={() => handleSelectStreamServer(host)}
                            style={{
                              height: '24px',
                              padding: '0 8px',
                              borderRadius: '7px',
                              border: '1px solid var(--zterm-panel-accent-border)',
                              background: 'var(--zterm-panel-active)',
                              color: 'var(--zterm-panel-accent)',
                              fontSize: '11px',
                              fontWeight: 750,
                              cursor: 'pointer',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {`${stream.targetTitle} · ${(stream.bitrateBps / 1_000_000).toFixed(1)}M`}
                          </AmbientButton>
                        ))}
                      </div>
                    ) : null}
                    {isEditingAlias ? (
                      <div
                        style={{ display: 'flex', gap: '8px', padding: '0 14px 12px', alignItems: 'center' }}
                        onClick={(event) => event.stopPropagation()}
                      >
                        <AmbientInput
                          aria-label="服务器别名"
                          value={aliasDraft}
                          onChange={(event) => setAliasDraft(event.target.value)}
                          placeholder={`输入 ${rawLabel} 的别名（留空清除）`}
                          style={{ flex: 1, minWidth: 0 }}
                        />
                        <AmbientButton
                          type="button"
                          onClick={() => handleSaveAlias(prefKey)}
                          style={{ minHeight: '36px', padding: '0 12px', fontSize: '12px', fontWeight: 700 }}
                        >
                          确定
                        </AmbientButton>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
            </section>
          );
        })()}
      </div>
    </main>
  );
}
