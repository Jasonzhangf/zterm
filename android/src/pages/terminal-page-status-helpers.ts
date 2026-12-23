// @policy-table
/**
 * TerminalPage 连接状态表单化 helper（client.app_shell）。
 */
import { isPrivateLanIpv4Host, parseEndpointHost } from '../lib/network-target';
import { resolveDebugStatus } from './terminal-page-debug-helpers';
import type { Session, SessionDebugOverlayMetrics } from '../lib/types';

export type EffectiveConnectionStatus = SessionDebugOverlayMetrics['status'] | 'connected';

const CONTROL_DIRECTORY_SYNC_ERRORS: ReadonlySet<string> = new Set([
  'waiting for confirmed control directory',
  'control directory confirmation timeout',
]);

const CONNECTION_ACTIVITY_STATUS_LABEL_TABLE: Readonly<
  Partial<Record<EffectiveConnectionStatus, string>>
> = Object.freeze({
  reconnecting: '正在重连',
  connecting: '正在连接',
});

export function resolveConnectionActivityLabel(
  session: Session,
  status: EffectiveConnectionStatus,
) {
return (session.state === 'connected') ? (() => {
    return null;
  })() : (session.lastError && CONTROL_DIRECTORY_SYNC_ERRORS.has(session.lastError)) ? (() => {
    return '正在同步控制通道';
  })() : (() => {
return CONNECTION_ACTIVITY_STATUS_LABEL_TABLE[status] ?? null;
})();
}

export function resolveEffectiveConnectionStatus(
  session: Session,
  metrics: SessionDebugOverlayMetrics | null | undefined,
): EffectiveConnectionStatus {
return (session.state === 'connected') ? (() => {
    return 'connected' as const;
  })() : (() => {
return resolveDebugStatus(session, metrics || undefined);
})();
}

export const CONNECTION_ROUTE_LABEL_TABLE: Readonly<
  Record<string, (session: Session) => string>
> = Object.freeze({
  lan: () => '局域网',
  'rtc-direct': () => 'UDP',
  tailscale: () => 'Tailscale',
  ipv6: () => 'IPv6',
  ipv4: (session) => {
    const endpointHost = parseEndpointHost(session.resolvedEndpoint || session.bridgeHost);
    return isPrivateLanIpv4Host(endpointHost) ? '局域网' : 'IPv4';
  },
  'rtc-relay': (session) =>
    session.resolvedRelayTransport === 'turn' ? 'Relay/TURN（降级）' : 'Relay（降级）',
});

export function formatConnectionRouteLabel(session: Session) {
const formatter = session.resolvedPath
    ? CONNECTION_ROUTE_LABEL_TABLE[session.resolvedPath]
    : undefined;
return (formatter) ? (() => {
    return formatter(session);
  })() : (() => {
return session.state === 'connected' ? '已连接' : '未连接';
})();
}

export function formatTerminalBackendSuffix(backend?: Session['terminalBackend']) {
  return backend === 'herdr' ? ' (herdr)' : '';
}

export interface TerminalQuickBarCapabilityProjection {
  fileTransferSupported: boolean;
  imagePasteSupported: boolean;
  remoteScreenshotSupported: boolean;
}

const DEFAULT_QUICKBAR_CAPABILITY_PROJECTION: TerminalQuickBarCapabilityProjection = Object.freeze({
  fileTransferSupported: true,
  imagePasteSupported: true,
  remoteScreenshotSupported: true,
});

export function resolveTerminalQuickBarCapabilityProjection(
  _backend: Session['terminalBackend'] | undefined,
  _remoteWindowInputActive: boolean,
): TerminalQuickBarCapabilityProjection {
  return { ...DEFAULT_QUICKBAR_CAPABILITY_PROJECTION };
}

export const TERMINAL_PORTRAIT_STATUS_STRIP_TOP_OFFSET_PX = 8;
export const TERMINAL_PORTRAIT_STAGE_TOP_OFFSET_PX = 50;
