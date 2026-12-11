export const TERMINAL_PERFORMANCE_TRACE_STAGES = [
  'capture-start',
  'capture-done',
  'canonicalize-done',
  'mirror-commit',
  'send-start',
  'send-done',
  'client-rx',
  'buffer-apply-done',
  'render-raf',
  'render-commit',
] as const;

export type TerminalPerformanceTraceStage = (typeof TERMINAL_PERFORMANCE_TRACE_STAGES)[number];

export const TERMINAL_PERFORMANCE_TRACE_STAGE_SET: ReadonlySet<TerminalPerformanceTraceStage> = new Set(
  TERMINAL_PERFORMANCE_TRACE_STAGES,
);

export interface TerminalPerformanceTraceRecord {
  sessionId: string;
  traceId?: string;
  mirrorRevision?: number;
  subscriberId?: string;
  stage: TerminalPerformanceTraceStage;
  at: number;
  bytes?: number;
  lineCount?: number;
  transportKind?: string;
}

export interface RuntimeDebugPerformanceTraceEntry {
  sessionId: string;
  scope: string;
  payload?: string;
}

export interface TerminalPerformanceTraceSessionSummary {
  sessionId: string;
  traceId: string | null;
  mirrorRevision: number | null;
  subscriberId: string | null;
  captureToRenderMs: number | null;
  sendToRxMs: number | null;
  rxToRenderMs: number | null;
  bytes: number;
  lineCount: number;
}

export interface TerminalPerformanceTraceSummary {
  sessions: TerminalPerformanceTraceSessionSummary[];
  p95CaptureToRenderMs: number | null;
  p95SendToRxMs: number | null;
  p95RxToRenderMs: number | null;
}

const FORBIDDEN_PAYLOAD_KEYS = new Set(['payload', 'text', 'lines', 'cells', 'content', 'data']);
const TRACE_DEBUG_SCOPE = 'terminal.performance.trace';
const MUX_CHANNEL_ID_MARKER = ':channel:';

function assertMetadataOnly(record: Record<string, unknown>) {
  for (const key of FORBIDDEN_PAYLOAD_KEYS) {
    if (key in record) {
      throw new Error('terminal performance trace must not store payload content');
    }
  }
}

function numberOrUndefined(input: unknown) {
  return typeof input === 'number' && Number.isFinite(input)
    ? Math.max(0, Math.floor(input))
    : undefined;
}

function trimmedStringOrUndefined(input: unknown) {
  return typeof input === 'string' && input.trim() ? input.trim() : undefined;
}

export function createTerminalPerformanceTraceStore(options?: { limit?: number }) {
  const limit = Math.max(1, Math.floor(options?.limit || 500));
  const records: TerminalPerformanceTraceRecord[] = [];
  let head = 0;

  return {
    record(record: TerminalPerformanceTraceRecord) {
      assertMetadataOnly(record as unknown as Record<string, unknown>);
      const nextRecord: TerminalPerformanceTraceRecord = {
        sessionId: record.sessionId,
        traceId: record.traceId,
        mirrorRevision: numberOrUndefined(record.mirrorRevision),
        subscriberId: record.subscriberId,
        stage: record.stage,
        at: numberOrUndefined(record.at) ?? 0,
        bytes: numberOrUndefined(record.bytes),
        lineCount: numberOrUndefined(record.lineCount),
        transportKind: record.transportKind,
      };
      if (records.length < limit) {
        records.push(nextRecord);
        return;
      }
      records[head] = nextRecord;
      head = (head + 1) % limit;
    },
    snapshot() {
      const ordered = records.length < limit || head === 0
        ? records
        : records.slice(head).concat(records.slice(0, head));
      return ordered.map((record) => ({ ...record }));
    },
    clear() {
      records.splice(0, records.length);
      head = 0;
    },
  };
}

function normalizeTraceStage(input: unknown): TerminalPerformanceTraceStage | null {
  return typeof input === 'string' && TERMINAL_PERFORMANCE_TRACE_STAGE_SET.has(input as TerminalPerformanceTraceStage)
    ? (input as TerminalPerformanceTraceStage)
    : null;
}

export function parseRuntimeDebugPerformanceTraceRecords(
  entries: RuntimeDebugPerformanceTraceEntry[],
): TerminalPerformanceTraceRecord[] {
  const records: TerminalPerformanceTraceRecord[] = [];
  for (const entry of entries) {
    if (entry.scope !== TRACE_DEBUG_SCOPE || !entry.payload) {
      continue;
    }
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(entry.payload) as Record<string, unknown>;
    } catch {
      continue;
    }
    const stage = normalizeTraceStage(parsed.stage);
    if (!stage) {
      continue;
    }
    records.push({
      sessionId: trimmedStringOrUndefined(parsed.sessionId) ?? entry.sessionId,
      traceId: trimmedStringOrUndefined(parsed.traceId),
      mirrorRevision: numberOrUndefined(parsed.mirrorRevision),
      subscriberId: trimmedStringOrUndefined(parsed.subscriberId),
      stage,
      at: numberOrUndefined(parsed.at) ?? Date.now(),
      bytes: numberOrUndefined(parsed.bytes),
      lineCount: numberOrUndefined(parsed.lineCount),
      transportKind: trimmedStringOrUndefined(parsed.transportKind),
    });
  }
  return records;
}

function percentile95(values: number[]) {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return sorted[index] ?? null;
}

function normalizeMuxChannelTraceIdentity(input: string | null | undefined) {
  const value = typeof input === 'string' ? input.trim() : '';
  if (!value) {
    return '';
  }
  const markerIndex = value.lastIndexOf(MUX_CHANNEL_ID_MARKER);
  return markerIndex < 0 ? value : value.slice(markerIndex + MUX_CHANNEL_ID_MARKER.length).trim() || value;
}

function buildTraceSampleKey(record: TerminalPerformanceTraceRecord) {
  return [
    normalizeMuxChannelTraceIdentity(record.sessionId),
    normalizeMuxChannelTraceIdentity(record.traceId) || '__legacy_trace__',
    Number.isFinite(record.mirrorRevision) ? String(record.mirrorRevision) : '__legacy_revision__',
    normalizeMuxChannelTraceIdentity(record.subscriberId || record.sessionId) || '__legacy_subscriber__',
  ].join('\u0000');
}

function computeElapsedMs(start: number | undefined, end: number | undefined): number | null {
  return Number.isFinite(start) && Number.isFinite(end)
    ? Math.max(0, (end || 0) - (start || 0))
    : null;
}

export function summarizeTerminalPerformanceTrace(
  records: TerminalPerformanceTraceRecord[],
): TerminalPerformanceTraceSummary {
  const bySample = new Map<string, TerminalPerformanceTraceRecord[]>();
  for (const record of records) {
    const sampleKey = buildTraceSampleKey(record);
    const current = bySample.get(sampleKey) || [];
    current.push(record);
    bySample.set(sampleKey, current);
  }

  const sessions = Array.from(bySample.values()).map((sessionRecords) => {
    const first = sessionRecords[0];
    const byStage = new Map<TerminalPerformanceTraceStage, TerminalPerformanceTraceRecord>();
    for (const record of sessionRecords) {
      byStage.set(record.stage, record);
    }
    const captureStart = byStage.get('capture-start')?.at;
    const sendDone = byStage.get('send-done')?.at;
    const clientRx = byStage.get('client-rx')?.at;
    const renderCommit = byStage.get('render-commit')?.at;
    return {
      sessionId: first?.sessionId || '',
      traceId: first?.traceId || null,
      mirrorRevision: numberOrUndefined(first?.mirrorRevision) ?? null,
      subscriberId: first?.subscriberId || null,
      captureToRenderMs: computeElapsedMs(captureStart, renderCommit),
      sendToRxMs: computeElapsedMs(sendDone, clientRx),
      rxToRenderMs: computeElapsedMs(clientRx, renderCommit),
      bytes: sessionRecords.reduce((sum, record) => sum + Math.max(0, record.bytes || 0), 0),
      lineCount: sessionRecords.reduce((max, record) => Math.max(max, record.lineCount || 0), 0),
    };
  });

  const finiteMetric = (pick: (s: TerminalPerformanceTraceSessionSummary) => number | null) =>
    percentile95(sessions.map(pick).filter((value): value is number => Number.isFinite(value)));

  return {
    sessions,
    p95CaptureToRenderMs: finiteMetric((s) => s.captureToRenderMs),
    p95SendToRxMs: finiteMetric((s) => s.sendToRxMs),
    p95RxToRenderMs: finiteMetric((s) => s.rxToRenderMs),
  };
}
