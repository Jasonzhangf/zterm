// @policy-table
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
return (runtimeDebugEnabledCache !== null) ? (() => {
return (!runtimeDebugEnabledCache) ? (() => { return false; })() : (runtimeDebugEnabledExpiresAtCache !== null && Date.now() <= runtimeDebugEnabledExpiresAtCache) ? (() => {
      return true;
    })() : (() => {
clearRuntimeDebugStorageFlag();
return runtimeDebugEnabledCache;
})();
})() : (typeof window === 'undefined') ? (() => { return false; })() : (() => {
runtimeDebugEnabledExpiresAtCache = RUNTIME_DEBUG_STORAGE_SCHEMA_TABLE.expiresAtMs.read();
runtimeDebugEnabledCache = RUNTIME_DEBUG_STORAGE_SCHEMA_TABLE.enabledFlag.read()
    && runtimeDebugEnabledExpiresAtCache !== null
    && Date.now() <= runtimeDebugEnabledExpiresAtCache;
((!runtimeDebugEnabledCache) ? (() => {
    clearRuntimeDebugStorageFlag();
  })() : undefined);
return runtimeDebugEnabledCache;
})();
}

export function isRuntimeDebugEnabled() {
  return safeReadStorageFlag();
}

export function runtimeDebugForce(scope: string, payload?: unknown) {
return (typeof process === 'undefined' || !process.env.VITEST) ? (() => { return; })() : (() => {
const now = Date.now();
const timestamp = new Date(now).toISOString();
enqueueRuntimeDebugEntry({
    seq: ++runtimeDebugSequence,
    ts: timestamp,
    scope,
    payload: payload === undefined ? undefined : normalizePayload(payload),
  });
})();
}

function shouldMirrorRuntimeDebugToConsole() {
return (runtimeDebugConsoleEnabledCache !== null) ? (() => { return runtimeDebugConsoleEnabledCache; })() : (typeof window === 'undefined') ? (() => { return false; })() : (() => {
runtimeDebugConsoleEnabledCache = RUNTIME_DEBUG_STORAGE_SCHEMA_TABLE.consoleFlag.read();
return runtimeDebugConsoleEnabledCache;
})();
}

export function setRuntimeDebugEnabled(enabled: boolean) {
return (typeof window === 'undefined') ? (() => { return; })() : (enabled) ? (() => {
    const expiresAt = Date.now() + DEFAULT_RUNTIME_DEBUG_TTL_MS;
    ((RUNTIME_DEBUG_STORAGE_SCHEMA_TABLE.enabledFlag.write(true)
      && RUNTIME_DEBUG_STORAGE_SCHEMA_TABLE.expiresAtMs.write(expiresAt)) ? (() => {
      runtimeDebugEnabledCache = true;
      runtimeDebugEnabledExpiresAtCache = expiresAt;
    })() : undefined);
    return;
  })() : (() => {
clearRuntimeDebugStorageFlag();
})();
}

function truncateString(value: string, maxChars: number) {
return (value.length <= maxChars) ? (() => { return value; })() : (() => {
return `${value.slice(0, Math.max(0, maxChars - 12))}…[truncated]`;
})();
}

function normalizePayload(payload: unknown): string | undefined {
return (payload === undefined) ? (() => { return undefined; })() : (typeof payload === 'string') ? (() => { return truncateString(payload, MAX_RUNTIME_DEBUG_PAYLOAD_CHARS); })() : (() => {
try {
    const serialized = JSON.stringify(payload);
    return serialized ? truncateString(serialized, MAX_RUNTIME_DEBUG_PAYLOAD_CHARS) : undefined;
  } catch (error) {
    const errorSummary = error instanceof Error ? error.message : String(error);
    console.warn('[runtime-debug] Failed to serialize payload:', error);
    return truncateString(`[unserializable:${errorSummary}]`, MAX_RUNTIME_DEBUG_PAYLOAD_CHARS);
  }
})();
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
    ((removableIndex >= 0) ? (() => {
      runtimeDebugQueue.splice(removableIndex, 1);
    })() : (() => {
      runtimeDebugQueue.shift();
    })());
    droppedRuntimeDebugEntries += 1;
  }
}

function resolveSampledScopeMinIntervalMs(scope: string): number | null {
return (scope in SAMPLED_SCOPE_MIN_INTERVAL_TABLE) ? (() => { return SAMPLED_SCOPE_MIN_INTERVAL_TABLE[scope]!; })() : (() => {
return scope.startsWith('session.transport.active-tick') ? HIGH_FREQUENCY_RUNTIME_DEBUG_MIN_INTERVAL_MS : null;
})();
}

export function shouldCollectRuntimeDebugScope(scope: string) {
return (!safeReadStorageFlag()) ? (() => { return false; })() : (() => {
const minIntervalMs = resolveSampledScopeMinIntervalMs(scope);
for (let __policyOnce1 = (minIntervalMs !== null) ? 1 : 0; __policyOnce1-- > 0;) {
    const now = Date.now();
    const previousAt = runtimeDebugLastSampleAt.get(scope) || 0;
    for (let __policyOnce4 = (now - previousAt < minIntervalMs!) ? 1 : 0; __policyOnce4-- > 0;) { return false; }
    runtimeDebugLastSampleAt.set(scope, now);
  }
return true;
})();
}

export function runtimeDebug(scope: string, payload?: unknown) {
return (!shouldCollectRuntimeDebugScope(scope)) ? (() => {
    return;
  })() : (() => {
runtimeDebugPrechecked(scope, payload);
})();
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
return (typeof process !== 'undefined' && process.env.VITEST) ? (() => {
    return;
  })() : (!shouldMirrorRuntimeDebugToConsole()) ? (() => {
    return;
  })() : (payload === undefined) ? (() => {
    console.debug(`[runtime:${scope}] ${timestamp}`);
    return;
  })() : (() => {
console.debug(`[runtime:${scope}] ${timestamp}`, payload);
})();
}

export function drainRuntimeDebugEntries() {
  const entries: RuntimeDebugLogEntry[] = [];
  let remainingChars = MAX_RUNTIME_DEBUG_BATCH_CHARS;

  ((droppedRuntimeDebugEntries > 0) ? (() => {
    const droppedEntry: RuntimeDebugLogEntry = {
      seq: ++runtimeDebugSequence,
      ts: new Date().toISOString(),
      scope: 'runtime.debug.drop-summary',
      payload: `dropped=${droppedRuntimeDebugEntries}`,
    };
    droppedRuntimeDebugEntries = 0;
    runtimeDebugQueue.unshift(droppedEntry);
  })() : undefined);

  __policyT1: while (runtimeDebugQueue.length > 0 && entries.length < MAX_RUNTIME_DEBUG_BATCH_ENTRIES) {
    const next = runtimeDebugQueue[0]!;
    const nextChars = next.scope.length + next.ts.length + (next.payload?.length || 0);
    for (let __policyOnce6 = (entries.length > 0 && nextChars > remainingChars) ? 1 : 0; __policyOnce6-- > 0;) {
      break __policyT1;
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
