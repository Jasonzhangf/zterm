// @policy-table
import { evalNetworkWasm } from '../../remote-window/zterm-network-wasm';
import type { TraversalPlanCandidate, TraversalRouteHealthRecord } from './types';

export interface TraversalRouteHealthScope {
  accountId?: string;
  daemonHostId?: string;
  /** Client network generation. Explicit values isolate route truth across WiFi/cellular/VPN/IP changes. */
  networkGeneration?: number;
}

export interface TraversalRouteHealthCacheOptions {
  ttlMs?: number;
  now?: () => number;
  storage?: TraversalRouteHealthStorage | null;
}

export interface TraversalRouteHealthStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): unknown;
  removeItem(key: string): unknown;
}

const DEFAULT_ROUTE_HEALTH_TTL_MS = 5 * 60_000;
// Transient failures use a short circuit-breaker cooldown so a recovered
// endpoint is probe-eligible without restarting Android; auth failures stay
// for the full health TTL.
const ROUTE_HEALTH_STORAGE_KEY = 'zterm:traversal-route-health:v1';

function isRouteHealthRecord(value: unknown): value is TraversalRouteHealthRecord {
return (!value || typeof value !== 'object' || Array.isArray(value)) ? (() => {
    return false;
  })() : (() => {
const candidate = value as Partial<TraversalRouteHealthRecord>;
return typeof candidate.key === 'string'
    && typeof candidate.path === 'string'
    && typeof candidate.endpoint === 'string'
    && (candidate.status === 'success' || candidate.status === 'failure' || candidate.status === 'auth-failure')
    && typeof candidate.updatedAt === 'number'
    && Number.isFinite(candidate.updatedAt);
})();
}

export function buildTraversalRouteHealthKey(
  scope: TraversalRouteHealthScope,
  candidate: Pick<TraversalPlanCandidate, 'id' | 'path' | 'endpoint'>,
) {
  // Keep legacy three-part keys for callers that have not opted into network
  // identity yet. Explicit generations form isolated route-health buckets so
  // a route that succeeded on WiFi cannot bias a cellular/Tailscale reconnect.
  const requestScope = {
    accountId: scope.accountId ?? null,
    daemonHostId: scope.daemonHostId ?? null,
    ...(scope.networkGeneration !== undefined ? { networkGeneration: scope.networkGeneration } : {}),
  };
  return evalNetworkWasm<
    {
      scope: {
        accountId: string | null;
        daemonHostId: string | null;
        networkGeneration?: number;
      };
      candidate: { id: string | null; path: string; endpoint: string };
    },
    { key: string }
  >('route_health_build_key', {
    scope: requestScope,
    candidate: {
      id: candidate.id ?? null,
      path: candidate.path,
      endpoint: candidate.endpoint,
    },
  }).key;
}

export class TraversalRouteHealthCache {
  private readonly entries = new Map<string, TraversalRouteHealthRecord>();

  private readonly ttlMs: number;

  private readonly now: () => number;

  private readonly storage: TraversalRouteHealthStorage | null;

  public constructor(options: TraversalRouteHealthCacheOptions = {}) {
    this.ttlMs = Math.max(1, Math.floor(options.ttlMs || DEFAULT_ROUTE_HEALTH_TTL_MS));
    this.now = options.now || (() => Date.now());
    this.storage = options.storage ?? null;
    this.restore();
  }

  private restore() {
return (!this.storage) ? (() => {
      return;
    })() : (() => {
try {
      const raw = this.storage.getItem(ROUTE_HEALTH_STORAGE_KEY);
      for (let __policyOnce1 = (!raw) ? 1 : 0; __policyOnce1-- > 0;) {
        return;
      }
      const parsed = JSON.parse(raw!) as unknown;
      ((!Array.isArray(parsed) || !parsed.every(isRouteHealthRecord)) ? (() => {
        throw new Error('invalid route-health persistence payload');
      })() : undefined);
      for (const record of parsed) {
        ((!this.isExpired(record)) ? (() => {
          this.entries.set(record.key, record);
        })() : undefined);
      }
      this.persist();
    } catch {
      this.entries.clear();
      this.storage.removeItem(ROUTE_HEALTH_STORAGE_KEY);
    }
})();
}

  private persist() {
return (!this.storage) ? (() => {
      return;
    })() : (this.entries.size === 0) ? (() => {
      this.storage.removeItem(ROUTE_HEALTH_STORAGE_KEY);
      return;
    })() : (() => {
this.storage.setItem(
      ROUTE_HEALTH_STORAGE_KEY,
      JSON.stringify(Array.from(this.entries.values()).sort((left, right) => left.key.localeCompare(right.key))),
    );
})();
}

  public recordSuccess(
    scope: TraversalRouteHealthScope,
    candidate: TraversalPlanCandidate,
    rttMs?: number,
  ) {
    const key = buildTraversalRouteHealthKey(scope, candidate);
    const existing = this.entries.get(key);
    const smoothedRtt = evalNetworkWasm<
      {
        existingStatus: string | null;
        existingRttMs: number | null;
        existingExpired: boolean;
        rttMs: number | null;
      },
      { smoothedRtt: number | null }
    >('route_health_smooth_rtt', {
      existingStatus: existing?.status ?? null,
      existingRttMs: typeof existing?.rttMs === 'number' ? existing.rttMs : null,
      existingExpired: existing ? this.isExpired(existing) : true,
      rttMs: typeof rttMs === 'number' ? rttMs : null,
    }).smoothedRtt;
    const record: TraversalRouteHealthRecord = {
      key,
      path: candidate.path,
      endpoint: candidate.endpoint,
      candidateId: candidate.id,
      status: 'success',
      updatedAt: this.now(),
      ...(smoothedRtt !== null ? { rttMs: smoothedRtt } : {}),
    };
    this.entries.set(key, record);
    this.persist();
    return record;
  }

  public recordFailure(
    scope: TraversalRouteHealthScope,
    candidate: TraversalPlanCandidate,
    error: string,
    options?: { authFailure?: boolean },
  ) {
    const key = buildTraversalRouteHealthKey(scope, candidate);
    const status = evalNetworkWasm<
      { authFailure: boolean },
      { status: TraversalRouteHealthRecord['status'] }
    >('route_health_failure_status', { authFailure: Boolean(options?.authFailure) }).status;
    const record: TraversalRouteHealthRecord = {
      key,
      path: candidate.path,
      endpoint: candidate.endpoint,
      candidateId: candidate.id,
      status,
      updatedAt: this.now(),
      error: error.trim() || 'route failed',
    };
    this.entries.set(key, record);
    this.persist();
    return record;
  }

  public get(
    scope: TraversalRouteHealthScope,
    candidate: Pick<TraversalPlanCandidate, 'id' | 'path' | 'endpoint'>,
  ) {
const record = this.entries.get(buildTraversalRouteHealthKey(scope, candidate));
return (!record) ? (() => {
      return null;
    })() : (this.isExpired(record)) ? (() => {
      this.entries.delete(record.key);
      this.persist();
      return null;
    })() : (() => {
return record;
})();
}

  public list(scope: TraversalRouteHealthScope = {}) {
    const records: TraversalRouteHealthRecord[] = [];
    let changed = false;
    __policyT1: for (const record of this.entries.values()) {
      for (let __policyOnce4 = (this.isExpired(record)) ? 1 : 0; __policyOnce4-- > 0;) {
        this.entries.delete(record.key);
        changed = true;
        continue __policyT1;
      }
      ((this.matchesScope(scope, record)) ? (() => {
        records.push(record);
      })() : undefined);
    }
    ((changed) ? (() => {
      this.persist();
    })() : undefined);
    return records.sort((left, right) => right.updatedAt - left.updatedAt || left.key.localeCompare(right.key));
  }

  public snapshot(scope: TraversalRouteHealthScope = {}) {
    return this.list(scope);
  }

  private matchesScope(scope: TraversalRouteHealthScope, record: TraversalRouteHealthRecord) {
    return evalNetworkWasm<
      {
        key: string;
        scope: { accountId: string | null; daemonHostId: string | null };
      },
      { matches: boolean }
    >('route_health_matches_scope', {
      key: record.key,
      scope: {
        accountId: scope.accountId ?? null,
        daemonHostId: scope.daemonHostId ?? null,
      },
    }).matches;
  }

  private isExpired(record: TraversalRouteHealthRecord) {
return (!record) ? (() => {
      return true;
    })() : (() => {
return evalNetworkWasm<
      { status: string; updatedAt: number; nowMs: number; ttlMs: number },
      { expired: boolean }
    >('route_health_is_expired', {
      status: record.status,
      updatedAt: record.updatedAt,
      nowMs: this.now(),
      ttlMs: this.ttlMs,
    }).expired;
})();
}

  public clear() {
    this.entries.clear();
    this.persist();
  }
}

export const defaultTraversalRouteHealthCache = new TraversalRouteHealthCache();
