/**
 * Parallel connection recovery coordinator:
 * Runs direct fast-ping (known WS / direct IP) AND centralized Relay negotiation
 * concurrently with zero blind waiting:
 *  - If direct fast-ping succeeds first, reuse direct immediately.
 *  - If direct fast-ping fails, Relay negotiation is already in-flight and returns
 *    authoritative online status, fresh direct endpoints (filtering out unreachable
 *    private LAN IPs on cellular), and guaranteed Relay fallback.
 */

export type RecoveryNetworkKind = 'wifi' | 'ethernet' | 'cellular' | 'unknown';

export interface RecoveryEndpointCandidate {
  path: 'lan' | 'tailscale' | 'ipv4' | 'ipv6' | 'relay';
  url: string;
}

export interface RelayNegotiationResult {
  reachable: boolean;
  targetOnline: boolean;
  freshEndpoints: RecoveryEndpointCandidate[];
  relayUrl?: string | null;
  error?: string | null;
}

export interface ParallelRecoveryPreflightInput {
  directBaseUrl?: string | null;
  relayBaseUrl?: string | null;
  networkKind?: RecoveryNetworkKind;
  directFastPingTimeoutMs?: number;
  directFastPing?: (directBaseUrl: string, timeoutMs: number) => Promise<{ ok: boolean; rttMs: number | null; error?: string | null }>;
  negotiateRelay?: () => Promise<RelayNegotiationResult>;
  fetchImpl?: typeof fetch;
}

export type ParallelRecoveryPreflightDecision =
  | {
      winner: 'direct-fast-ping';
      directBaseUrl: string;
      rttMs: number | null;
    }
  | {
      winner: 'relay-negotiated';
      freshEndpoints: RecoveryEndpointCandidate[];
      relayUrl: string | null;
      directPingError: string | null;
    }
  | {
      winner: 'failed';
      reason: 'relay-unreachable' | 'target-offline' | 'no-route';
      detail: string;
    };

function isPrivateLanUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.includes('://') ? rawUrl : `http://${rawUrl}`);
    const host = parsed.hostname;
    return /^192\.168\./.test(host)
      || /^10\./.test(host)
      || /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
      || host === 'localhost'
      || host === '127.0.0.1';
  } catch {
    return false;
  }
}

async function defaultDirectFastPing(
  directBaseUrl: string,
  timeoutMs: number,
  fetchFn: typeof fetch,
): Promise<{ ok: boolean; rttMs: number | null; error?: string | null }> {
  const clean = directBaseUrl.trim().replace(/\/+$/, '');
  if (!clean) {
    return { ok: false, rttMs: null, error: 'no direct url' };
  }
  const t0 = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetchFn(`${clean}/health`, {
      method: 'GET',
      cache: 'no-store',
      signal: ctrl.signal,
    });
    return {
      ok: resp.ok,
      rttMs: Date.now() - t0,
      error: resp.ok ? null : `HTTP ${resp.status}`,
    };
  } catch (err) {
    return {
      ok: false,
      rttMs: Date.now() - t0,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function runParallelRecoveryPreflight(
  input: ParallelRecoveryPreflightInput,
): Promise<ParallelRecoveryPreflightDecision> {
  const directBaseUrl = (input.directBaseUrl ?? '').trim().replace(/\/+$/, '');
  const timeoutMs = Math.max(150, input.directFastPingTimeoutMs ?? 800);
  const fetchFn = input.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const networkKind = input.networkKind ?? 'unknown';

  // Launch both lanes concurrently so direct fast-ping and Relay negotiation
  // never block each other.
  const directPromise: Promise<{ ok: boolean; rttMs: number | null; error?: string | null }> =
    directBaseUrl
      ? (input.directFastPing
          ? input.directFastPing(directBaseUrl, timeoutMs)
          : defaultDirectFastPing(directBaseUrl, timeoutMs, fetchFn))
      : Promise.resolve({ ok: false, rttMs: null, error: 'no direct url' });

  const relayPromise: Promise<RelayNegotiationResult | null> = input.negotiateRelay
    ? input.negotiateRelay().catch((err) => ({
        reachable: false,
        targetOnline: false,
        freshEndpoints: [],
        error: err instanceof Error ? err.message : String(err),
      }))
    : Promise.resolve(null);

  const directResult = await directPromise;
  if (directResult.ok && directBaseUrl) {
    // Direct fast-ping succeeded: reuse direct immediately without waiting on Relay.
    void relayPromise;
    return {
      winner: 'direct-fast-ping',
      directBaseUrl,
      rttMs: directResult.rttMs,
    };
  }

  // Direct fast-ping failed: Relay negotiation was already running in parallel.
  const relayResult = await relayPromise;
  if (!relayResult) {
    return {
      winner: 'failed',
      reason: 'no-route',
      detail: directResult.error || '直连探测失败且未配置 Relay 协商',
    };
  }
  if (!relayResult.reachable) {
    return {
      winner: 'failed',
      reason: 'relay-unreachable',
      detail: relayResult.error || 'Relay 控制服务器不可达',
    };
  }
  if (!relayResult.targetOnline) {
    return {
      winner: 'failed',
      reason: 'target-offline',
      detail: '目标设备当前在 Relay 上离线',
    };
  }

  // Filter out unreachable private LAN IPs when on cellular network so we never
  // blind-probe dead private addresses.
  const viableEndpoints = relayResult.freshEndpoints.filter((ep) => {
    if (networkKind === 'cellular' && (ep.path === 'lan' || isPrivateLanUrl(ep.url))) {
      return false;
    }
    return Boolean(ep.url && ep.url.trim());
  });

  return {
    winner: 'relay-negotiated',
    freshEndpoints: viableEndpoints,
    relayUrl: relayResult.relayUrl ?? (input.relayBaseUrl?.trim() || null),
    directPingError: directResult.error ?? null,
  };
}
