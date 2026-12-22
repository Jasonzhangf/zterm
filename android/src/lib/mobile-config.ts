// @policy-table
export {
  MOBILE_BRIDGE_CONFIG,
  DEFAULT_BRIDGE_PORT,
  DEFAULT_MEDIA_RS_PORT,
  DEFAULT_DAEMON_HOST,
  DEFAULT_DAEMON_PORT,
  DEFAULT_TERMINAL_CACHE_LINES,
  DEFAULT_RELAY_HOST,
  DEFAULT_RELAY_PORT,
  DEFAULT_RELAY_BASE_URL,
  WTERM_CONFIG_DISPLAY_PATH,
  buildDaemonSessionName,
  DEFAULT_DAEMON_SESSION_NAME,
  BRIDGE_URL_PLACEHOLDER,
  withDefaultBridgePort,
} from '@zterm/shared';
import { resolveTerminalRequestWindowLines as sharedResolveRequestWindowLines } from '@zterm/shared/terminal/viewport-utils';

export const TERMINAL_CACHE_SCREENS = 3;
// The active tick only decides how often the cadence gate is evaluated; the
// `headStalePingMs` gate below owns the actual `buffer-head-request` rate.
// Normal live body refresh is daemon push (`buffer-sync`); head requests are
// only for resume / reconnect / stale probe / health check, so an idle session
// must not poll several times per second.
export const ACTIVE_HEAD_REFRESH_TICK_MS = 33;

export interface TerminalRefreshCadence {
  headTickMs: number;
  minTailRefreshGapMs: number;
  headStalePingMs: number;
  pullRequestStaleMs: number;
  readingSyncDelayMs: number;
}

export interface TerminalRefreshCadenceOptions {
  runtimeTransport?: {
    rttMs?: number;
    bufferedBytes?: number;
    backpressure?: boolean;
    recentPayloadBytes?: number;
    hasRecentProgress?: boolean;
  } | null;
}

function readEffectiveNetworkProfile(): { effectiveType: string; saveData: boolean; rttMs: number } {
return (typeof navigator === 'undefined') ? (() => {
    return {
      effectiveType: '',
      saveData: false,
      rttMs: 0,
    };
  })() : (() => {
const connection =
    (navigator as Navigator & {
      connection?: { effectiveType?: string; saveData?: boolean; rtt?: number };
      mozConnection?: { effectiveType?: string; saveData?: boolean; rtt?: number };
      webkitConnection?: { effectiveType?: string; saveData?: boolean; rtt?: number };
    }).connection
    || (navigator as Navigator & { mozConnection?: { effectiveType?: string; saveData?: boolean; rtt?: number } }).mozConnection
    || (navigator as Navigator & { webkitConnection?: { effectiveType?: string; saveData?: boolean; rtt?: number } }).webkitConnection
    || null;
return {
    effectiveType: String(connection?.effectiveType || '').toLowerCase(),
    saveData: Boolean(connection?.saveData),
    rttMs: Number.isFinite(connection?.rtt) ? Math.max(0, Math.floor(connection?.rtt || 0)) : 0,
  };
})();
}

export function resolveTerminalRefreshCadence(options?: TerminalRefreshCadenceOptions): TerminalRefreshCadence {
const network = readEffectiveNetworkProfile();
const runtimeTransport = options?.runtimeTransport || null;
const runtimeRttMs = Number.isFinite(runtimeTransport?.rttMs)
    ? Math.max(0, Math.floor(runtimeTransport?.rttMs || 0))
    : 0;
const runtimeBufferedBytes = Number.isFinite(runtimeTransport?.bufferedBytes)
    ? Math.max(0, Math.floor(runtimeTransport?.bufferedBytes || 0))
    : 0;
return (runtimeTransport?.backpressure || runtimeBufferedBytes >= 128 * 1024) ? (() => {
    return {
      headTickMs: 120,
      minTailRefreshGapMs: 120,
      headStalePingMs: 1000,
      pullRequestStaleMs: 2500,
      readingSyncDelayMs: 72,
    };
  })() : (() => {
const hasGoodRuntimeProgress = runtimeTransport
    && (runtimeTransport.hasRecentProgress || (runtimeRttMs > 0 && runtimeRttMs < 80));
return (hasGoodRuntimeProgress) ? (() => {
    return {
      headTickMs: 16,
      minTailRefreshGapMs: 16,
      headStalePingMs: 1000,
      pullRequestStaleMs: 1200,
      readingSyncDelayMs: 16,
    };
  })() : (network.rttMs >= 800) ? (() => {
    return {
      headTickMs: 120,
      minTailRefreshGapMs: 120,
      headStalePingMs: 700,
      pullRequestStaleMs: 2500,
      readingSyncDelayMs: 72,
    };
  })() : (network.rttMs >= 300) ? (() => {
    return {
      headTickMs: 66,
      minTailRefreshGapMs: 66,
      headStalePingMs: 900,
      pullRequestStaleMs: 2000,
      readingSyncDelayMs: 48,
    };
  })() : (network.saveData || network.effectiveType === 'slow-2g' || network.effectiveType === '2g') ? (() => {
    return {
      headTickMs: 120,
      minTailRefreshGapMs: 120,
      headStalePingMs: 1000,
      pullRequestStaleMs: 2200,
      readingSyncDelayMs: 72,
    };
  })() : (network.effectiveType === '3g') ? (() => {
    return {
      headTickMs: 66,
      minTailRefreshGapMs: 66,
      headStalePingMs: 900,
      pullRequestStaleMs: 1800,
      readingSyncDelayMs: 48,
    };
  })() : (() => {
return {
    headTickMs: ACTIVE_HEAD_REFRESH_TICK_MS,
    minTailRefreshGapMs: ACTIVE_HEAD_REFRESH_TICK_MS,
    headStalePingMs: 1000,
    pullRequestStaleMs: 1500,
    readingSyncDelayMs: 24,
  };
})();
})();
}

export function resolveTerminalRequestWindowLines(rows?: number | null): number {
  const viewportRows =
    typeof rows === 'number' && Number.isFinite(rows)
      ? Math.max(1, Math.floor(rows))
      : 24;
  return sharedResolveRequestWindowLines(viewportRows);
}
