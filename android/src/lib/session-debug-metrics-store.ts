// @policy-table
import type { SessionDebugOverlayMetrics, SessionState } from './types';

export interface SessionWireStatsSnapshot {
  txBytes: number;
  rxBytes: number;
  renderCommits: number;
  refreshRequests: number;
  lastRenderCommitAt: number;
}

interface SessionWireStatsPreviousSnapshot {
  sample: SessionWireStatsSnapshot;
  at: number;
}

export interface SessionDebugMetricsRefreshInput {
  sessionId: string;
  sessionState: SessionState;
  active: boolean;
  pullStatePurpose: 'tail-refresh' | 'reading-repair' | null;
  bufferPullActive: boolean;
  transportBufferedBytes?: number;
  transportBackpressured?: boolean;
}

const DEFAULT_WIRE_STATS: SessionWireStatsSnapshot = {
  txBytes: 0,
  rxBytes: 0,
  renderCommits: 0,
  refreshRequests: 0,
  lastRenderCommitAt: 0,
};

function cloneWireStats(stats: SessionWireStatsSnapshot): SessionWireStatsSnapshot {
  return {
    txBytes: stats.txBytes,
    rxBytes: stats.rxBytes,
    renderCommits: stats.renderCommits,
    refreshRequests: stats.refreshRequests,
    lastRenderCommitAt: stats.lastRenderCommitAt,
  };
}

function resolveDebugStatus(
  sessionState: SessionState,
  pullStatePurpose: SessionDebugMetricsRefreshInput['pullStatePurpose'],
): SessionDebugOverlayMetrics['status'] {
  return sessionState === 'error' ? 'error'
    : sessionState === 'closed' || sessionState === 'disconnected' ? 'closed'
    : sessionState === 'reconnecting' ? 'reconnecting'
    : sessionState === 'connecting' ? 'connecting'
    : pullStatePurpose === 'reading-repair' ? 'loading'
    : pullStatePurpose ? 'refreshing'
    : 'waiting';
}

function sessionDebugMetricsEqual(
  left: Record<string, SessionDebugOverlayMetrics | undefined>,
  right: Record<string, SessionDebugOverlayMetrics | undefined>,
) {
const leftKeys = Object.keys(left);
const rightKeys = Object.keys(right);
return (leftKeys.length !== rightKeys.length) ? (() => {
    return false;
  })() : (() => {
__policyT1: for (const key of leftKeys) {
    const leftItem = left[key];
    const rightItem = right[key];
    for (let __policyOnce1 = (!leftItem && !rightItem) ? 1 : 0; __policyOnce1-- > 0;) {
      continue __policyT1;
    }
    for (let __policyOnce2 = (!leftItem || !rightItem) ? 1 : 0; __policyOnce2-- > 0;) {
      return false;
    }
    const leftValue = leftItem!;
    const rightValue = rightItem!;
    for (let __policyOnce3 = (leftValue.uplinkBps !== rightValue.uplinkBps
      || leftValue.downlinkBps !== rightValue.downlinkBps
      || leftValue.renderHz !== rightValue.renderHz
      || leftValue.pullHz !== rightValue.pullHz
      || leftValue.transportBufferedBytes !== rightValue.transportBufferedBytes
      || leftValue.transportBackpressured !== rightValue.transportBackpressured
      || leftValue.lastRenderCommitAt !== rightValue.lastRenderCommitAt
      || leftValue.bufferPullActive !== rightValue.bufferPullActive
      || leftValue.status !== rightValue.status
      || leftValue.active !== rightValue.active) ? 1 : 0; __policyOnce3-- > 0;) {
      return false;
    }
  }
return true;
})();
}

export function createSessionDebugMetricsStore() {
  const currentWireStats = new Map<string, SessionWireStatsSnapshot>();
  const previousWireStats = new Map<string, SessionWireStatsPreviousSnapshot>();
  let metricsBySessionId: Record<string, SessionDebugOverlayMetrics | undefined> = {};

  const ensureWireStats = (sessionId: string) => {
const current = currentWireStats.get(sessionId);
return (current) ? (() => {
      return current;
    })() : (() => {
const initial = cloneWireStats(DEFAULT_WIRE_STATS);
currentWireStats.set(sessionId, initial);
return initial;
})();
};

  return {
    estimateWireBytes(data: string | ArrayBuffer) {
return (typeof data === 'string') ? (() => {
        return new TextEncoder().encode(data).byteLength;
      })() : (() => {
return data.byteLength;
})();
},
    recordTxBytes(sessionId: string, data: string | ArrayBuffer) {
      ensureWireStats(sessionId).txBytes += this.estimateWireBytes(data);
    },
    recordRxBytes(sessionId: string, data: string | ArrayBuffer) {
      ensureWireStats(sessionId).rxBytes += this.estimateWireBytes(data);
    },
    recordRenderCommit(sessionId: string, at = Date.now()) {
      ensureWireStats(sessionId).renderCommits += 1;
      ensureWireStats(sessionId).lastRenderCommitAt = Math.max(0, Math.floor(at || 0));
    },
    recordRefreshRequest(sessionId: string) {
      ensureWireStats(sessionId).refreshRequests += 1;
    },
    clearSession(sessionId: string) {
      currentWireStats.delete(sessionId);
      previousWireStats.delete(sessionId);
      ((sessionId in metricsBySessionId) ? (() => {
        const next = { ...metricsBySessionId };
        delete next[sessionId];
        metricsBySessionId = next;
      })() : undefined);
    },
    refresh(inputs: SessionDebugMetricsRefreshInput[], now = Date.now()) {
      const nextMetrics: Record<string, SessionDebugOverlayMetrics | undefined> = {};

      for (const input of inputs) {
        const current = currentWireStats.get(input.sessionId) || cloneWireStats(DEFAULT_WIRE_STATS);
        const previous = previousWireStats.get(input.sessionId);
        const deltaMs = previous ? Math.max(250, now - previous.at) : 1000;
        const deltaSeconds = deltaMs / 1000;
        const txBytesDelta = current.txBytes - (previous?.sample.txBytes || 0);
        const rxBytesDelta = current.rxBytes - (previous?.sample.rxBytes || 0);
        const renderDelta = current.renderCommits - (previous?.sample.renderCommits || 0);
        const pullDelta = current.refreshRequests - (previous?.sample.refreshRequests || 0);

        nextMetrics[input.sessionId] = {
          uplinkBps: Math.max(0, Math.round(txBytesDelta / deltaSeconds)),
          downlinkBps: Math.max(0, Math.round(rxBytesDelta / deltaSeconds)),
          renderHz: Math.max(0, Number((renderDelta / deltaSeconds).toFixed(1))),
          pullHz: Math.max(0, Number((pullDelta / deltaSeconds).toFixed(1))),
          transportBufferedBytes: Math.max(0, Math.floor(input.transportBufferedBytes || 0)),
          transportBackpressured: Boolean(input.transportBackpressured),
          lastRenderCommitAt: current.lastRenderCommitAt,
          bufferPullActive: input.bufferPullActive,
          status: resolveDebugStatus(input.sessionState, input.pullStatePurpose),
          active: input.active,
          updatedAt: now,
        };

        previousWireStats.set(input.sessionId, {
          sample: cloneWireStats(current),
          at: now,
        });
      }

      ((!sessionDebugMetricsEqual(metricsBySessionId, nextMetrics)) ? (() => {
        metricsBySessionId = nextMetrics;
      })() : undefined);

      return metricsBySessionId;
    },
    getMetrics(sessionId: string, sessionState: SessionState | null, active: boolean, now = Date.now()) {
const metrics = metricsBySessionId[sessionId] || null;
return (!metrics) ? (() => {
return (!sessionState) ? (() => {
          return null;
        })() : (() => {
return {
          uplinkBps: 0,
          downlinkBps: 0,
          renderHz: 0,
          pullHz: 0,
          transportBufferedBytes: 0,
          transportBackpressured: false,
          lastRenderCommitAt: 0,
          bufferPullActive: false,
          status: resolveDebugStatus(sessionState, null),
          active,
          updatedAt: now,
        } satisfies SessionDebugOverlayMetrics;
})();
})() : (metrics.active === active) ? (() => {
        return metrics;
      })() : (() => {
return {
        ...metrics,
        active,
      };
})();
},
  };
}

export type SessionDebugMetricsStore = ReturnType<typeof createSessionDebugMetricsStore>;
