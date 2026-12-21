import { evalNetworkWasm } from '../../remote-window/zterm-network-wasm';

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

function resolveRecoveryOutcome(input: {
  directBaseUrl: string;
  directResult: { ok: boolean; rttMs: number | null; error?: string | null };
  relayResult: RelayNegotiationResult | null;
  networkKind: RecoveryNetworkKind;
  relayBaseUrl: string | null;
}): ParallelRecoveryPreflightDecision {
  return evalNetworkWasm<
    {
      directBaseUrl: string;
      directResult: { ok: boolean; rttMs: number | null; error: string | null };
      relayResult: RelayNegotiationResult | null;
      networkKind: RecoveryNetworkKind;
      relayBaseUrl: string | null;
    },
    ParallelRecoveryPreflightDecision
  >('recovery_resolve_outcome', {
    directBaseUrl: input.directBaseUrl,
    directResult: {
      ok: input.directResult.ok,
      rttMs: input.directResult.rttMs,
      error: input.directResult.error ?? null,
    },
    relayResult: input.relayResult,
    networkKind: input.networkKind,
    relayBaseUrl: input.relayBaseUrl,
  });
}

export async function runParallelRecoveryPreflight(
  input: ParallelRecoveryPreflightInput,
): Promise<ParallelRecoveryPreflightDecision> {
  const prepared = evalNetworkWasm<
    {
      directBaseUrl: string | null;
      directFastPingTimeoutMs: number | null;
      networkKind: RecoveryNetworkKind | null;
    },
    { directBaseUrl: string; timeoutMs: number; networkKind: RecoveryNetworkKind }
  >('recovery_prepare_preflight', {
    directBaseUrl: input.directBaseUrl ?? null,
    directFastPingTimeoutMs: input.directFastPingTimeoutMs ?? null,
    networkKind: input.networkKind ?? null,
  });
  const directBaseUrl = prepared.directBaseUrl;
  const timeoutMs = prepared.timeoutMs;
  const networkKind = prepared.networkKind;
  const fetchFn = input.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const relayBaseUrl = input.relayBaseUrl ?? null;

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
  const earlyDecision = resolveRecoveryOutcome({
    directBaseUrl,
    directResult,
    relayResult: null,
    networkKind,
    relayBaseUrl,
  });
  if (earlyDecision.winner === 'direct-fast-ping') {
    // Direct fast-ping succeeded: reuse direct immediately without waiting on Relay.
    void relayPromise;
    return earlyDecision;
  }

  // Direct fast-ping failed: Relay negotiation was already running in parallel.
  const relayResult = await relayPromise;
  return resolveRecoveryOutcome({
    directBaseUrl,
    directResult,
    relayResult,
    networkKind,
    relayBaseUrl,
  });
}
