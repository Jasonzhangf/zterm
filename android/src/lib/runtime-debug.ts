import { createStorageSchemaTable } from '@zterm/shared';
import type { RuntimeDebugLogEntry } from './types';

const RUNTIME_DEBUG_STORAGE_KEY = 'zterm:runtime-debug-log';
const RUNTIME_DEBUG_CONSOLE_STORAGE_KEY = 'zterm:runtime-debug-console';
const RUNTIME_DEBUG_EXPIRES_AT_STORAGE_KEY = 'zterm:runtime-debug-log-expires-at';
const DEFAULT_RUNTIME_DEBUG_TTL_MS = 10 * 60 * 1000;
const MAX_RUNTIME_DEBUG_QUEUE = 120;
const MAX_RUNTIME_DEBUG_PAYLOAD_CHARS = 900;
const MAX_RUNTIME_DEBUG_BATCH_ENTRIES = 8;
const MAX_RUNTIME_DEBUG_BATCH_CHARS = 4800;
const HIGH_FREQUENCY_RUNTIME_DEBUG_MIN_INTERVAL_MS = 500;
const INSPECT_RUNTIME_DEBUG_MIN_INTERVAL_MS = 1500;

const RUNTIME_DEBUG_STORAGE_SCHEMA_TABLE = createStorageSchemaTable({
  enabledFlag: {
    kind: 'custom',
    key: RUNTIME_DEBUG_STORAGE_KEY,
    fallback: false,
    parse: (raw) => raw === '1',
    serialize: (value) => (value ? '1' : '0'),
  },
  consoleFlag: {
    kind: 'custom',
    key: RUNTIME_DEBUG_CONSOLE_STORAGE_KEY,
    fallback: false,
    parse: (raw) => raw === '1',
    serialize: (value) => (value ? '1' : '0'),
  },
  expiresAtMs: {
    kind: 'custom',
    key: RUNTIME_DEBUG_EXPIRES_AT_STORAGE_KEY,
    fallback: null as number | null,
    parse: (raw) => {
      const parsed = Number.parseInt(raw || '', 10);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    },
    serialize: (value) => (value === null ? '' : String(value)),
  },
});

const CRITICAL_SCOPE_PREFIXES = [
  'terminal.ime.',
  'terminal.debug-input.',
  'session.input.send',
  'session.input.reliable',
  'session.input.drop.',
] as const;
const CRITICAL_EXACT_SCOPES = new Set([
  'session.input.transport-unavailable',
  'session.render-gate.flush.inspect',
]);

const SAMPLED_SCOPE_MIN_INTERVAL_TABLE: Readonly<Record<string, number>> = {
  'session.buffer.head': HIGH_FREQUENCY_RUNTIME_DEBUG_MIN_INTERVAL_MS,
  'session.buffer.request': HIGH_FREQUENCY_RUNTIME_DEBUG_MIN_INTERVAL_MS,
  'session.buffer.apply.inspect': INSPECT_RUNTIME_DEBUG_MIN_INTERVAL_MS,
  'session.render-gate.flush.inspect': INSPECT_RUNTIME_DEBUG_MIN_INTERVAL_MS,
};

let runtimeDebugSequence = 0;
let droppedRuntimeDebugEntries = 0;
const runtimeDebugQueue: RuntimeDebugLogEntry[] = [];
const runtimeDebugLastSampleAt = new Map<string, number>();
let runtimeDebugEnabledCache: boolean | null = null;
let runtimeDebugEnabledExpiresAtCache: number | null = null;
let runtimeDebugConsoleEnabledCache: boolean | null = null;

export function resetRuntimeDebugStateForTests() {
  runtimeDebugEnabledCache = null;
  runtimeDebugEnabledExpiresAtCache = null;
  runtimeDebugConsoleEnabledCache = null;
  runtimeDebugLastSampleAt.clear();
}

function clearRuntimeDebugStorageFlag() {
  RUNTIME_DEBUG_STORAGE_SCHEMA_TABLE.enabledFlag.clear();
  RUNTIME_DEBUG_STORAGE_SCHEMA_TABLE.expiresAtMs.clear();
  runtimeDebugEnabledCache = false;
  runtimeDebugEnabledExpiresAtCache = null;
}

function safeReadStorageFlag() {
  if (runtimeDebugEnabledCache !== null) {
    if (!runtimeDebugEnabledCache) return false;
    if (runtimeDebugEnabledExpiresAtCache !== null && Date.now() <= runtimeDebugEnabledExpiresAtCache) {
      return true;
    }
    clearRuntimeDebugStorageFlag();
    return runtimeDebugEnabledCache;
  }
  if (typeof window === 'undefined') return false;
  runtimeDebugEnabledExpiresAtCache = RUNTIME_DEBUG_STORAGE_SCHEMA_TABLE.expiresAtMs.read();
  runtimeDebugEnabledCache = RUNTIME_DEBUG_STORAGE_SCHEMA_TABLE.enabledFlag.read()
    && runtimeDebugEnabledExpiresAtCache !== null
    && Date.now() <= runtimeDebugEnabledExpiresAtCache;
  if (!runtimeDebugEnabledCache) {
    clearRuntimeDebugStorageFlag();
  }
  return runtimeDebugEnabledCache;
}

export function isRuntimeDebugEnabled() {
  return safeReadStorageFlag();
}

export function runtimeDebugForce(scope: string, payload?: unknown) {
  if (typeof process === 'undefined' || !process.env.VITEST) return;
  const now = Date.now();
  const timestamp = new Date(now).toISOString();
  enqueueRuntimeDebugEntry({
    seq: ++runtimeDebugSequence,
    ts: timestamp,
    scope,
    payload: payload === undefined ? undefined : normalizePayload(payload),
  });
}

function shouldMirrorRuntimeDebugToConsole() {
  if (runtimeDebugConsoleEnabledCache !== null) return runtimeDebugConsoleEnabledCache;
  if (typeof window === 'undefined') return false;
  runtimeDebugConsoleEnabledCache = RUNTIME_DEBUG_STORAGE_SCHEMA_TABLE.consoleFlag.read();
  return runtimeDebugConsoleEnabledCache;
}

export function setRuntimeDebugEnabled(enabled: boolean) {
  if (typeof window === 'undefined') return;
  if (enabled) {
    const expiresAt = Date.now() + DEFAULT_RUNTIME_DEBUG_TTL_MS;
    if (
      RUNTIME_DEBUG_STORAGE_SCHEMA_TABLE.enabledFlag.write(true)
      && RUNTIME_DEBUG_STORAGE_SCHEMA_TABLE.expiresAtMs.write(expiresAt)
    ) {
      runtimeDebugEnabledCache = true;
      runtimeDebugEnabledExpiresAtCache = expiresAt;
    }
    return;
  }
  clearRuntimeDebugStorageFlag();
}

function truncateString(value: string, maxChars: number) {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, Math.max(0, maxChars - 12))}…[truncated]`;
}

function normalizePayload(payload: unknown): string | undefined {
  if (payload === undefined) return undefined;
  if (typeof payload === 'string') return truncateString(payload, MAX_RUNTIME_DEBUG_PAYLOAD_CHARS);
  try {
    const serialized = JSON.stringify(payload);
    return serialized ? truncateString(serialized, MAX_RUNTIME_DEBUG_PAYLOAD_CHARS) : undefined;
  } catch (error) {
    const errorSummary = error instanceof Error ? error.message : String(error);
    console.warn('[runtime-debug] Failed to serialize payload:', error);
    return truncateString(`[unserializable:${errorSummary}]`, MAX_RUNTIME_DEBUG_PAYLOAD_CHARS);
  }
}

function isCriticalRuntimeDebugScope(scope: string) {
  return CRITICAL_EXACT_SCOPES.has(scope) || CRITICAL_SCOPE_PREFIXES.some((prefix) => scope.startsWith(prefix));
}

function enqueueRuntimeDebugEntry(entry: RuntimeDebugLogEntry) {
  runtimeDebugQueue.push(entry);
  while (runtimeDebugQueue.length > MAX_RUNTIME_DEBUG_QUEUE) {
    const removableIndex = runtimeDebugQueue.findIndex((candidate) => (
      candidate.seq !== entry.seq && !isCriticalRuntimeDebugScope(candidate.scope)
    ));
    if (removableIndex >= 0) {
      runtimeDebugQueue.splice(removableIndex, 1);
    } else {
      runtimeDebugQueue.shift();
    }
    droppedRuntimeDebugEntries += 1;
  }
}

function resolveSampledScopeMinIntervalMs(scope: string): number | null {
  if (scope in SAMPLED_SCOPE_MIN_INTERVAL_TABLE) return SAMPLED_SCOPE_MIN_INTERVAL_TABLE[scope]!;
  return scope.startsWith('session.transport.active-tick') ? HIGH_FREQUENCY_RUNTIME_DEBUG_MIN_INTERVAL_MS : null;
}

export function shouldCollectRuntimeDebugScope(scope: string) {
  if (!safeReadStorageFlag()) return false;
  const minIntervalMs = resolveSampledScopeMinIntervalMs(scope);
  if (minIntervalMs !== null) {
    const now = Date.now();
    const previousAt = runtimeDebugLastSampleAt.get(scope) || 0;
    if (now - previousAt < minIntervalMs) return false;
    runtimeDebugLastSampleAt.set(scope, now);
  }
  return true;
}

export function runtimeDebug(scope: string, payload?: unknown) {
  if (!shouldCollectRuntimeDebugScope(scope)) {
    return;
  }
  runtimeDebugPrechecked(scope, payload);
}

export function runtimeDebugPrechecked(scope: string, payload?: unknown) {
  const now = Date.now();
  const timestamp = new Date(now).toISOString();
  const normalizedPayload = normalizePayload(payload);
  enqueueRuntimeDebugEntry({
    seq: ++runtimeDebugSequence,
    ts: timestamp,
    scope,
    payload: normalizedPayload,
  });

  if (typeof process !== 'undefined' && process.env.VITEST) {
    return;
  }

  if (!shouldMirrorRuntimeDebugToConsole()) {
    return;
  }

  if (payload === undefined) {
    console.debug(`[runtime:${scope}] ${timestamp}`);
    return;
  }

  console.debug(`[runtime:${scope}] ${timestamp}`, payload);
}

export function drainRuntimeDebugEntries() {
  const entries: RuntimeDebugLogEntry[] = [];
  let remainingChars = MAX_RUNTIME_DEBUG_BATCH_CHARS;

  if (droppedRuntimeDebugEntries > 0) {
    const droppedEntry: RuntimeDebugLogEntry = {
      seq: ++runtimeDebugSequence,
      ts: new Date().toISOString(),
      scope: 'runtime.debug.drop-summary',
      payload: `dropped=${droppedRuntimeDebugEntries}`,
    };
    droppedRuntimeDebugEntries = 0;
    runtimeDebugQueue.unshift(droppedEntry);
  }

  while (runtimeDebugQueue.length > 0 && entries.length < MAX_RUNTIME_DEBUG_BATCH_ENTRIES) {
    const next = runtimeDebugQueue[0]!;
    const nextChars = next.scope.length + next.ts.length + (next.payload?.length || 0);
    if (entries.length > 0 && nextChars > remainingChars) {
      break;
    }
    runtimeDebugQueue.shift();
    entries.push(next);
    remainingChars -= nextChars;
  }

  return entries;
}

export function getPendingRuntimeDebugEntryCount() {
  return runtimeDebugQueue.length;
}

export function readRuntimeDebugEntries(options?: {
  limit?: number;
  sinceSeq?: number;
}) {
  const limit = Math.max(1, Math.min(MAX_RUNTIME_DEBUG_QUEUE, Math.floor(options?.limit || MAX_RUNTIME_DEBUG_QUEUE)));
  const sinceSeq = typeof options?.sinceSeq === 'number' && Number.isFinite(options.sinceSeq)
    ? options.sinceSeq
    : null;
  const filtered = sinceSeq === null
    ? runtimeDebugQueue
    : runtimeDebugQueue.filter((entry) => entry.seq > sinceSeq);
  return filtered.slice(Math.max(0, filtered.length - limit));
}

export {
  MAX_RUNTIME_DEBUG_BATCH_ENTRIES,
  MAX_RUNTIME_DEBUG_BATCH_CHARS,
  MAX_RUNTIME_DEBUG_PAYLOAD_CHARS,
  MAX_RUNTIME_DEBUG_QUEUE,
  DEFAULT_RUNTIME_DEBUG_TTL_MS,
  RUNTIME_DEBUG_CONSOLE_STORAGE_KEY,
  RUNTIME_DEBUG_EXPIRES_AT_STORAGE_KEY,
  RUNTIME_DEBUG_STORAGE_KEY,
  INSPECT_RUNTIME_DEBUG_MIN_INTERVAL_MS,
};
