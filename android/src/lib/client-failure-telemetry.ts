import {
  CLIENT_FAILURE_TELEMETRY_LIMITS,
  CLIENT_FAILURE_TELEMETRY_RETRY_BACKOFF_MS,
  CLIENT_FAILURE_TELEMETRY_SCHEMA_VERSION,
  CLIENT_FAILURE_TELEMETRY_TRIGGER_COOLDOWN_MS,
  sanitizeClientFailureTelemetryEvent,
  scrubTelemetryText,
  type ClientFailureTelemetryEvent,
  type ClientFailureTelemetryExtraValue,
  type ClientFailureTelemetryForegroundResume,
  type ClientFailureTelemetryTraversalDiagnostics,
  type ClientFailureTelemetryTrigger,
} from '@zterm/shared/diagnostics/client-failure-telemetry';
import type { TraversalDiagnostics } from '@zterm/shared/connection/traversal/types';
import {
  getForegroundResumeSnapshot,
  subscribeForegroundResumeSnapshot,
  type ForegroundResumeSnapshot,
} from './foreground-resume-telemetry';

export interface ClientFailureTelemetryAccountInfo {
  readonly relayBaseUrl: string;
  readonly accessToken: string;
  readonly deviceId: string;
  readonly deviceName?: string;
  readonly platform?: string;
}

export interface ClientFailureTelemetryStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

export interface ClientFailureTelemetryRuntimeProvider {
  readRelayAccount: () => ClientFailureTelemetryAccountInfo | null;
  readAppVersion: () => string;
  readStorage?: () => ClientFailureTelemetryStorageLike | null;
}

let runtimeProvider: ClientFailureTelemetryRuntimeProvider | null = null;

export function registerClientFailureTelemetryRuntime(
  provider: ClientFailureTelemetryRuntimeProvider | null,
): void {
  runtimeProvider = provider;
}

function getTelemetryStorage(): ClientFailureTelemetryStorageLike | null {
  if (runtimeProvider?.readStorage) return runtimeProvider.readStorage();
  if (typeof window === 'undefined') return null;
  const candidate = window.localStorage as Partial<ClientFailureTelemetryStorageLike> | undefined;
  return !candidate
    || typeof candidate.getItem !== 'function'
    || typeof candidate.setItem !== 'function'
    || typeof candidate.removeItem !== 'function'
    ? null
    : (candidate as ClientFailureTelemetryStorageLike);
}

function readRelayAccount(): ClientFailureTelemetryAccountInfo | null {
  return runtimeProvider?.readRelayAccount() ?? null;
}

function readAppVersion(): string {
  return runtimeProvider?.readAppVersion() ?? 'unknown';
}

const OUTBOX_STORAGE_KEY = 'zterm:client-failure-telemetry-outbox:v1';
const FLUSH_TIMEOUT_MS = 8_000;
const SLOW_FOREGROUND_RESUME_THRESHOLD_MS = 5_000;

export interface ClientFailureTelemetryTransportResult {
  ok: boolean;
  status: number;
  acceptedEventIds?: string[];
}

export interface ClientFailureTelemetryTransport {
  postBatch(input: {
    url: string;
    accessToken: string;
    deviceId: string;
    events: ClientFailureTelemetryEvent[];
    timeoutMs: number;
  }): Promise<ClientFailureTelemetryTransportResult>;
}

export interface RecordClientFailureTelemetryInput {
  trigger: ClientFailureTelemetryTrigger;
  reason: string;
  targetHostId?: string;
  targetHostName?: string;
  relayWsConnected?: boolean;
  traversalDiagnostics?: TraversalDiagnostics | ClientFailureTelemetryTraversalDiagnostics | null;
  foregroundResume?: ForegroundResumeSnapshot | ClientFailureTelemetryForegroundResume | null;
  extra?: Record<string, ClientFailureTelemetryExtraValue | undefined>;
  nowMs?: number;
}

interface OutboxEnvelope {
  schemaVersion: typeof CLIENT_FAILURE_TELEMETRY_SCHEMA_VERSION;
  events: ClientFailureTelemetryEvent[];
}

const lastRecordedAtByKey = new Map<string, number>();
let flushInFlight = false;
let retryAttempt = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let authPaused = false;
let lastObservedResumeFailedEpoch = 0;
let lastObservedResumeSlowEpoch = 0;
let cachedOutbox: ClientFailureTelemetryEvent[] | null = null;
let observerRefCount = 0;
let observerUnsub: (() => void) | null = null;

function createEventId(nowMs: number): string {
  const random = typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `${nowMs.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `cft-${random}`;
}

function readNavigatorOnline(): boolean {
  if (typeof navigator === 'undefined') return true;
  return navigator.onLine !== false;
}

function readNavigatorEffectiveType(): string | undefined {
  if (typeof navigator === 'undefined') return undefined;
  const conn = (navigator as Navigator & { connection?: { effectiveType?: unknown } }).connection;
  return typeof conn?.effectiveType === 'string' && conn.effectiveType.trim()
    ? conn.effectiveType.trim()
    : undefined;
}

function formatSelectedIcePair(raw: unknown): string | undefined {
  if (typeof raw === 'string') return raw.trim() || undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const local = obj.local && typeof obj.local === 'object' ? obj.local as Record<string, unknown> : null;
  const remote = obj.remote && typeof obj.remote === 'object' ? obj.remote as Record<string, unknown> : null;
  const localType = typeof local?.candidateType === 'string'
    ? local.candidateType
    : typeof obj.localType === 'string'
      ? obj.localType
      : '';
  const remoteType = typeof remote?.candidateType === 'string'
    ? remote.candidateType
    : typeof obj.remoteType === 'string'
      ? obj.remoteType
      : '';
  if (localType || remoteType) {
    const localProto = typeof local?.protocol === 'string' ? `(${local.protocol})` : '';
    const remoteProto = typeof remote?.protocol === 'string' ? `(${remote.protocol})` : '';
    const rttSuffix = typeof obj.roundTripTimeMs === 'number' && Number.isFinite(obj.roundTripTimeMs)
      ? ` ${Math.round(obj.roundTripTimeMs)}ms`
      : '';
    return `${localType || 'unknown'}${localProto}->${remoteType || 'unknown'}${remoteProto}${rttSuffix}`;
  }
  try {
    return JSON.stringify(obj).slice(0, 128);
  } catch {
    return undefined;
  }
}

export function formatTraversalDiagnosticsForTelemetry(
  raw: TraversalDiagnostics | ClientFailureTelemetryTraversalDiagnostics | null | undefined,
): ClientFailureTelemetryTraversalDiagnostics | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as unknown as Record<string, unknown>;
  const attempts = Array.isArray(obj.attempts)
    ? obj.attempts
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .slice(-CLIENT_FAILURE_TELEMETRY_LIMITS.maxAttempts)
        .map((item) => ({
          kind: typeof item.kind === 'string' ? item.kind : undefined,
          path: typeof item.path === 'string' ? item.path : undefined,
          stage: typeof item.stage === 'string' ? item.stage : undefined,
          ok: typeof item.ok === 'boolean' ? item.ok : undefined,
          reason: typeof item.reason === 'string' ? item.reason : undefined,
          rttMs: typeof item.rttMs === 'number' && Number.isFinite(item.rttMs) ? item.rttMs : undefined,
        }))
    : undefined;
  return {
    stage: typeof obj.stage === 'string' ? obj.stage : undefined,
    reason: typeof obj.reason === 'string' ? obj.reason : undefined,
    resolvedPath: typeof obj.resolvedPath === 'string' ? obj.resolvedPath : undefined,
    selectedIcePair: formatSelectedIcePair(obj.selectedIcePair),
    attempts,
  };
}

function buildOutboxFromDisk(nowMs: number): ClientFailureTelemetryEvent[] {
  const storage = getTelemetryStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(OUTBOX_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Partial<OutboxEnvelope>;
    const list = Array.isArray(parsed?.events) ? parsed.events : [];
    const minOccurredAt = nowMs - CLIENT_FAILURE_TELEMETRY_LIMITS.outboxTtlMs;
    const valid: ClientFailureTelemetryEvent[] = [];
    for (const item of list) {
      const sanitized = sanitizeClientFailureTelemetryEvent(item, nowMs);
      if (!sanitized || sanitized.occurredAtMs < minOccurredAt) continue;
      valid.push(sanitized);
    }
    return compactOutbox(valid);
  } catch {
    return [];
  }
}

function compactOutbox(events: ClientFailureTelemetryEvent[]): ClientFailureTelemetryEvent[] {
  const next = events.slice(-CLIENT_FAILURE_TELEMETRY_LIMITS.maxOutboxEvents);
  while (next.length > 0) {
    const encoded = JSON.stringify({
      schemaVersion: CLIENT_FAILURE_TELEMETRY_SCHEMA_VERSION,
      events: next,
    });
    if (encoded.length <= CLIENT_FAILURE_TELEMETRY_LIMITS.maxOutboxBytes) break;
    next.shift();
  }
  return next;
}

function readOutbox(nowMs: number = Date.now()): ClientFailureTelemetryEvent[] {
  const base = cachedOutbox ?? buildOutboxFromDisk(nowMs);
  const minOccurredAt = nowMs - CLIENT_FAILURE_TELEMETRY_LIMITS.outboxTtlMs;
  const pruned = compactOutbox(base.filter((item) => item.occurredAtMs >= minOccurredAt));
  cachedOutbox = pruned;
  return pruned;
}

function writeOutbox(events: ClientFailureTelemetryEvent[]): void {
  const compacted = compactOutbox(events);
  cachedOutbox = compacted;
  const storage = getTelemetryStorage();
  if (!storage) return;
  try {
    if (compacted.length === 0) {
      storage.removeItem(OUTBOX_STORAGE_KEY);
      return;
    }
    const payload: OutboxEnvelope = {
      schemaVersion: CLIENT_FAILURE_TELEMETRY_SCHEMA_VERSION,
      events: compacted,
    };
    storage.setItem(OUTBOX_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors; in-memory outbox remains active.
  }
}

function clearRetryTimer(): void {
  if (retryTimer !== null) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
}

function scheduleRetry(transport?: ClientFailureTelemetryTransport): void {
  if (retryTimer !== null || authPaused) return;
  const idx = Math.min(retryAttempt, CLIENT_FAILURE_TELEMETRY_RETRY_BACKOFF_MS.length - 1);
  const delayMs = CLIENT_FAILURE_TELEMETRY_RETRY_BACKOFF_MS[idx]!;
  retryAttempt = Math.min(retryAttempt + 1, CLIENT_FAILURE_TELEMETRY_RETRY_BACKOFF_MS.length - 1);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void flushClientFailureTelemetry({ reason: 'retry-backoff', transport });
  }, delayMs);
}

function buildTelemetryEndpointUrl(relayBaseUrl: string): string | null {
  const trimmed = relayBaseUrl.trim();
  if (!trimmed) return null;
  const normalized = trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
  try {
    return new URL('api/telemetry/client-events', normalized).toString();
  } catch {
    return null;
  }
}

const defaultTransport: ClientFailureTelemetryTransport = {
  async postBatch({ url, accessToken, deviceId, events, timeoutMs }) {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller
      ? setTimeout(() => controller.abort(), timeoutMs)
      : null;
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ deviceId, events }),
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!response.ok) {
        return { ok: false, status: response.status };
      }
      let acceptedEventIds: string[] | undefined;
      try {
        const body = await response.json() as { acceptedEventIds?: unknown };
        if (Array.isArray(body?.acceptedEventIds)) {
          acceptedEventIds = body.acceptedEventIds.filter((id): id is string => typeof id === 'string');
        }
      } catch {
        // Empty/non-JSON 2xx response still acknowledges the sent batch.
      }
      return { ok: true, status: response.status, acceptedEventIds };
    } catch {
      return { ok: false, status: 0 };
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  },
};

function sanitizeExtraRecord(
  extra: Record<string, ClientFailureTelemetryExtraValue | undefined> | undefined,
): Record<string, ClientFailureTelemetryExtraValue> | undefined {
  if (!extra) return undefined;
  const clean: Record<string, ClientFailureTelemetryExtraValue> = {};
  for (const [k, v] of Object.entries(extra)) {
    if (v !== undefined) clean[k] = v;
  }
  return Object.keys(clean).length > 0 ? clean : undefined;
}

function serializeForegroundResume(
  raw: ForegroundResumeSnapshot | ClientFailureTelemetryForegroundResume | null | undefined,
): ClientFailureTelemetryForegroundResume | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const candidate = raw as ForegroundResumeSnapshot;
  if (typeof candidate.epoch === 'number' && candidate.epoch <= 0) return undefined;
  return {
    epoch: candidate.epoch,
    phase: candidate.phase,
    waitingResource: candidate.waitingResource,
    triggerReason: candidate.triggerReason,
    localStates: candidate.localStates
      ? { ...(candidate.localStates as Record<string, string | boolean | undefined>) }
      : undefined,
    durationsMs: candidate.durationsMs
      ? { ...(candidate.durationsMs as Record<string, number | undefined>) }
      : undefined,
  };
}

export function getQueuedClientFailureTelemetryEvents(nowMs: number = Date.now()): ClientFailureTelemetryEvent[] {
  return [...readOutbox(nowMs)];
}

export function recordClientFailureTelemetry(
  input: RecordClientFailureTelemetryInput,
  options?: { transport?: ClientFailureTelemetryTransport; skipFlush?: boolean },
): ClientFailureTelemetryEvent | null {
  const nowMs = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs)
    ? Math.floor(input.nowMs)
    : Date.now();
  const reasonKey = scrubTelemetryText(input.reason, 80).toLowerCase();
  const dedupeKey = `${input.trigger}|${(input.targetHostId || '').trim()}|${reasonKey}`;
  const cooldownMs = CLIENT_FAILURE_TELEMETRY_TRIGGER_COOLDOWN_MS[input.trigger];
  const lastAt = lastRecordedAtByKey.get(dedupeKey) ?? 0;
  if (lastAt > 0 && nowMs - lastAt < cooldownMs) {
    return null;
  }

  const account = readRelayAccount();
  const deviceId = account?.deviceId?.trim() || 'unauthenticated-client';
  const resumeSnapshot = input.foregroundResume !== undefined
    ? input.foregroundResume
    : getForegroundResumeSnapshot();

  const event = sanitizeClientFailureTelemetryEvent({
    schemaVersion: CLIENT_FAILURE_TELEMETRY_SCHEMA_VERSION,
    eventId: createEventId(nowMs),
    occurredAt: new Date(nowMs).toISOString(),
    occurredAtMs: nowMs,
    deviceId,
    deviceName: account?.deviceName?.trim() || undefined,
    platform: account?.platform?.trim() || 'unknown',
    appVersion: readAppVersion(),
    targetHostId: input.targetHostId?.trim() || undefined,
    targetHostName: input.targetHostName?.trim() || undefined,
    trigger: input.trigger,
    reason: input.reason,
    network: {
      online: readNavigatorOnline(),
      effectiveType: readNavigatorEffectiveType(),
      ...(input.relayWsConnected !== undefined ? { relayWsConnected: input.relayWsConnected } : {}),
    },
    traversalDiagnostics: formatTraversalDiagnosticsForTelemetry(input.traversalDiagnostics),
    foregroundResume: serializeForegroundResume(resumeSnapshot),
    extra: sanitizeExtraRecord(input.extra),
  }, nowMs);

  if (!event) return null;

  lastRecordedAtByKey.set(dedupeKey, nowMs);
  const current = readOutbox(nowMs);
  writeOutbox([...current, event]);

  if (!options?.skipFlush) {
    void flushClientFailureTelemetry({ reason: 'enqueue', transport: options?.transport });
  }
  return event;
}

export async function flushClientFailureTelemetry(options?: {
  reason?: string;
  force?: boolean;
  transport?: ClientFailureTelemetryTransport;
}): Promise<{ flushed: number; remaining: number; status: 'ok' | 'idle' | 'unauthenticated' | 'paused' | 'failed' | 'dropped' }> {
  const nowMs = Date.now();
  const pending = readOutbox(nowMs);
  if (pending.length === 0) {
    clearRetryTimer();
    retryAttempt = 0;
    return { flushed: 0, remaining: 0, status: 'idle' };
  }
  if (flushInFlight) {
    return { flushed: 0, remaining: pending.length, status: 'idle' };
  }
  if (options?.force) {
    authPaused = false;
    clearRetryTimer();
  } else if (authPaused) {
    return { flushed: 0, remaining: pending.length, status: 'paused' };
  } else if (retryTimer !== null) {
    return { flushed: 0, remaining: pending.length, status: 'paused' };
  }

  const account = readRelayAccount();
  const accessToken = account?.accessToken?.trim() || '';
  const deviceId = account?.deviceId?.trim() || '';
  const url = account?.relayBaseUrl ? buildTelemetryEndpointUrl(account.relayBaseUrl) : null;
  if (!accessToken || !deviceId || !url) {
    return { flushed: 0, remaining: pending.length, status: 'unauthenticated' };
  }

  const batch = pending.slice(0, CLIENT_FAILURE_TELEMETRY_LIMITS.maxBatchEvents).map((item) => (
    item.deviceId === 'unauthenticated-client' ? { ...item, deviceId } : item
  ));
  const batchIds = new Set(batch.map((item) => item.eventId));
  const transport = options?.transport ?? defaultTransport;

  flushInFlight = true;
  try {
    const result = await transport.postBatch({
      url,
      accessToken,
      deviceId,
      events: batch,
      timeoutMs: FLUSH_TIMEOUT_MS,
    });
    if (result.ok) {
      const ackIds = new Set(
        result.acceptedEventIds && result.acceptedEventIds.length > 0
          ? result.acceptedEventIds
          : batchIds,
      );
      const remaining = readOutbox(Date.now()).filter((item) => !ackIds.has(item.eventId));
      writeOutbox(remaining);
      retryAttempt = 0;
      clearRetryTimer();
      return { flushed: ackIds.size, remaining: remaining.length, status: 'ok' };
    }
    if (result.status === 400 || result.status === 413) {
      // Poison-pill isolation: drop malformed/oversized batch so future events flow.
      const remaining = readOutbox(Date.now()).filter((item) => !batchIds.has(item.eventId));
      writeOutbox(remaining);
      retryAttempt = 0;
      clearRetryTimer();
      return { flushed: 0, remaining: remaining.length, status: 'dropped' };
    }
    if (result.status === 401 || result.status === 403) {
      authPaused = true;
      clearRetryTimer();
      return { flushed: 0, remaining: readOutbox(Date.now()).length, status: 'paused' };
    }
    scheduleRetry(transport);
    return { flushed: 0, remaining: readOutbox(Date.now()).length, status: 'failed' };
  } finally {
    flushInFlight = false;
  }
}

export function startForegroundResumeTelemetryObserver(): () => void {
  observerRefCount += 1;
  if (!observerUnsub) {
    observerUnsub = subscribeForegroundResumeSnapshot(() => {
      const snapshot = getForegroundResumeSnapshot();
      if (snapshot.epoch <= 0) return;
      if (snapshot.phase === 'failed' && snapshot.epoch !== lastObservedResumeFailedEpoch) {
        lastObservedResumeFailedEpoch = snapshot.epoch;
        recordClientFailureTelemetry({
          trigger: 'foreground-resume-timeout',
          reason: snapshot.triggerReason || snapshot.waitingResource || 'foreground resume failed',
          foregroundResume: snapshot,
        });
        return;
      }
      const totalMs = snapshot.durationsMs?.totalMs;
      if (
        snapshot.phase === 'ready'
        && typeof totalMs === 'number'
        && Number.isFinite(totalMs)
        && totalMs >= SLOW_FOREGROUND_RESUME_THRESHOLD_MS
        && snapshot.epoch !== lastObservedResumeSlowEpoch
      ) {
        lastObservedResumeSlowEpoch = snapshot.epoch;
        recordClientFailureTelemetry({
          trigger: 'foreground-resume-slow',
          reason: `foreground resume took ${Math.round(totalMs)}ms`,
          foregroundResume: snapshot,
        });
      }
    });
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    observerRefCount = Math.max(0, observerRefCount - 1);
    if (observerRefCount === 0 && observerUnsub) {
      observerUnsub();
      observerUnsub = null;
    }
  };
}

export function resetClientFailureTelemetryForTests(): void {
  lastRecordedAtByKey.clear();
  flushInFlight = false;
  retryAttempt = 0;
  clearRetryTimer();
  authPaused = false;
  lastObservedResumeFailedEpoch = 0;
  lastObservedResumeSlowEpoch = 0;
  cachedOutbox = null;
  if (observerUnsub) {
    observerUnsub();
    observerUnsub = null;
  }
  observerRefCount = 0;
  getTelemetryStorage()?.removeItem(OUTBOX_STORAGE_KEY);
}
