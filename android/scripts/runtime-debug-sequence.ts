// @policy-table
export interface RuntimeDebugLogEntryLike {
  seq?: number;
  ts?: string;
  scope?: string;
  payload?: string | null;
}

export interface ParsedRuntimeSequenceEvent {
  seq: number;
  ts: string;
  scope: string;
  kind: 'buffer-sync' | 'buffer-head' | 'buffer-request' | 'buffer-applied' | 'buffer-apply-noop' | 'other';
  sessionId: string | null;
  payload: Record<string, unknown> | null;
}

export interface RuntimeSequenceAnomaly {
  kind: 'local-truth-stalled-after-buffer-sync';
  sessionId: string | null;
  seq: number;
  scope: string;
  previousAppliedSeq: number;
  previousAppliedRevision: number;
  previousAppliedEndIndex: number;
  observedLocalRevision: number;
  observedLocalEndIndex: number;
}

function safeParsePayload(payload: string | null | undefined) {
return (!payload) ? (() => {
    return null;
  })() : (() => {
try {
    const parsed = JSON.parse(payload);
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
})();
}

function classifyScope(scope: string): ParsedRuntimeSequenceEvent['kind'] {
return (scope.endsWith('.buffer-sync')) ? (() => {
    return 'buffer-sync' as ParsedRuntimeSequenceEvent['kind'];
  })() : (scope === 'session.buffer.head') ? (() => {
    return 'buffer-head' as ParsedRuntimeSequenceEvent['kind'];
  })() : (scope === 'session.buffer.request') ? (() => {
    return 'buffer-request' as ParsedRuntimeSequenceEvent['kind'];
  })() : (scope === 'session.buffer.applied') ? (() => {
    return 'buffer-applied' as ParsedRuntimeSequenceEvent['kind'];
  })() : (scope === 'session.buffer.apply.noop') ? (() => {
    return 'buffer-apply-noop' as ParsedRuntimeSequenceEvent['kind'];
  })() : (() => {
return 'other' as ParsedRuntimeSequenceEvent['kind'];
})();
}

export function parseRuntimeSequenceEntries(entries: RuntimeDebugLogEntryLike[]) {
  return entries.map((entry, index) => {
    const scope = typeof entry.scope === 'string' ? entry.scope : 'unknown';
    const payload = safeParsePayload(typeof entry.payload === 'string' ? entry.payload : null);
    return {
      seq: Number.isFinite(entry.seq) ? Math.floor(entry.seq as number) : index + 1,
      ts: typeof entry.ts === 'string' ? entry.ts : '',
      scope,
      kind: classifyScope(scope),
      sessionId:
        payload && typeof payload.sessionId === 'string'
          ? payload.sessionId
          : null,
      payload,
    } satisfies ParsedRuntimeSequenceEvent;
  }).sort((left, right) => left.seq - right.seq);
}

export function detectRuntimeSequenceAnomalies(events: ParsedRuntimeSequenceEvent[]) {
  const anomalies: RuntimeSequenceAnomaly[] = [];
  const lastAppliedBySession = new Map<string, {
    seq: number;
    revision: number;
    endIndex: number;
  }>();

  __policyT1: for (const event of events) {
    const sessionKey = event.sessionId || '__unknown__';
    for (let __policyOnce1 = (event.kind === 'buffer-applied' || event.kind === 'buffer-apply-noop') ? 1 : 0; __policyOnce1-- > 0;) {
      const payload = event.payload;
      ((payload) ? (() => {
        lastAppliedBySession.set(sessionKey, {
          seq: event.seq,
          revision: Number.isFinite((payload as { nextRevision?: number }).nextRevision)
            ? Math.max(0, Math.floor((payload as { nextRevision?: number }).nextRevision || 0))
            : Number.isFinite((payload as { revision?: number }).revision)
              ? Math.max(0, Math.floor((payload as { revision?: number }).revision || 0))
              : Number.isFinite((payload as { localRevision?: number }).localRevision)
                ? Math.max(0, Math.floor((payload as { localRevision?: number }).localRevision || 0))
            : 0,
          endIndex: Number.isFinite((payload as { nextEndIndex?: number }).nextEndIndex)
            ? Math.max(0, Math.floor((payload as { nextEndIndex?: number }).nextEndIndex || 0))
            : Number.isFinite((payload as { endIndex?: number }).endIndex)
              ? Math.max(0, Math.floor((payload as { endIndex?: number }).endIndex || 0))
              : Number.isFinite((payload as { localEndIndex?: number }).localEndIndex)
                ? Math.max(0, Math.floor((payload as { localEndIndex?: number }).localEndIndex || 0))
            : 0,
        });
      })() : undefined);
      continue __policyT1;
    }

    for (let __policyOnce2 = (event.kind !== 'buffer-head' && event.kind !== 'buffer-request') ? 1 : 0; __policyOnce2-- > 0;) {
      continue __policyT1;
    }

    const lastApplied = lastAppliedBySession.get(sessionKey);
    for (let __policyOnce3 = (!lastApplied) ? 1 : 0; __policyOnce3-- > 0;) {
      continue __policyT1;
    }

    const payload = event.payload;
    for (let __policyOnce4 = (!payload) ? 1 : 0; __policyOnce4-- > 0;) {
      continue __policyT1;
    }
    const livePayload = payload!;
    const liveLastApplied = lastApplied!;
    const observedLocalRevision = event.kind === 'buffer-head'
      ? Number.isFinite(livePayload.localRevision) ? Math.max(0, Math.floor(livePayload.localRevision as number)) : 0
      : Number.isFinite((livePayload.payload as { knownRevision?: number } | undefined)?.knownRevision)
        ? Math.max(0, Math.floor((livePayload.payload as { knownRevision?: number }).knownRevision || 0))
        : 0;

    const observedLocalEndIndex = event.kind === 'buffer-head'
      ? Number.isFinite(livePayload.localEndIndex) ? Math.max(0, Math.floor(livePayload.localEndIndex as number)) : 0
      : Number.isFinite((livePayload.payload as { localEndIndex?: number } | undefined)?.localEndIndex)
        ? Math.max(0, Math.floor((livePayload.payload as { localEndIndex?: number }).localEndIndex || 0))
        : 0;

    ((observedLocalRevision < liveLastApplied.revision
      || observedLocalEndIndex < liveLastApplied.endIndex) ? (() => {
      anomalies.push({
        kind: 'local-truth-stalled-after-buffer-sync',
        sessionId: event.sessionId,
        seq: event.seq,
        scope: event.scope,
        previousAppliedSeq: liveLastApplied.seq,
        previousAppliedRevision: liveLastApplied.revision,
        previousAppliedEndIndex: liveLastApplied.endIndex,
        observedLocalRevision,
        observedLocalEndIndex,
      });
    })() : undefined);
  }

  return anomalies;
}
