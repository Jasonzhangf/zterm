export const CLIENT_FAILURE_TELEMETRY_SCHEMA_VERSION = 1 as const;

export type ClientFailureTelemetryTrigger =
  | 'network-unreachable'
  | 'connect-timeout'
  | 'foreground-resume-timeout'
  | 'foreground-resume-slow'
  | 'stream-timeout'
  | 'stream-stall'
  | 'transport-probe-failed';

export interface ClientFailureTelemetryNetworkState {
  online: boolean;
  effectiveType?: string;
  relayWsConnected?: boolean;
}

export interface ClientFailureTelemetryAttempt {
  kind?: string;
  path?: string;
  stage?: string;
  ok?: boolean;
  reason?: string;
  rttMs?: number;
}

export interface ClientFailureTelemetryTraversalDiagnostics {
  stage?: string;
  reason?: string;
  resolvedPath?: string;
  selectedIcePair?: string;
  attempts?: ClientFailureTelemetryAttempt[];
}

export interface ClientFailureTelemetryForegroundResume {
  epoch?: number;
  phase?: string;
  waitingResource?: string;
  triggerReason?: string;
  localStates?: Record<string, string | boolean | undefined>;
  durationsMs?: Record<string, number | undefined>;
}

export type ClientFailureTelemetryExtraValue = string | number | boolean | null;

export interface ClientFailureTelemetryEvent {
  schemaVersion: typeof CLIENT_FAILURE_TELEMETRY_SCHEMA_VERSION;
  eventId: string;
  occurredAt: string;
  occurredAtMs: number;
  deviceId: string;
  deviceName?: string;
  platform: string;
  appVersion: string;
  targetHostId?: string;
  targetHostName?: string;
  trigger: ClientFailureTelemetryTrigger;
  reason: string;
  network?: ClientFailureTelemetryNetworkState;
  traversalDiagnostics?: ClientFailureTelemetryTraversalDiagnostics;
  foregroundResume?: ClientFailureTelemetryForegroundResume;
  extra?: Record<string, ClientFailureTelemetryExtraValue>;
}

export const CLIENT_FAILURE_TELEMETRY_TRIGGER_COOLDOWN_MS: Readonly<
  Record<ClientFailureTelemetryTrigger, number>
> = Object.freeze({
  'network-unreachable': 15_000,
  'connect-timeout': 15_000,
  'foreground-resume-timeout': 15_000,
  'foreground-resume-slow': 30_000,
  'stream-timeout': 15_000,
  'stream-stall': 20_000,
  'transport-probe-failed': 15_000,
});

export const CLIENT_FAILURE_TELEMETRY_RETRY_BACKOFF_MS: readonly number[] = Object.freeze([
  2_000,
  5_000,
  15_000,
  30_000,
  60_000,
]);

export const CLIENT_FAILURE_TELEMETRY_LIMITS = Object.freeze({
  maxOutboxEvents: 30,
  maxBatchEvents: 30,
  maxReasonChars: 400,
  maxAttempts: 12,
  maxExtraChars: 1024,
  maxOutboxBytes: 65_536,
  outboxTtlMs: 86_400_000,
});

const VALID_TRIGGERS = new Set<string>(Object.keys(CLIENT_FAILURE_TELEMETRY_TRIGGER_COOLDOWN_MS));

const SECRET_EXTRA_KEYS = new Set<string>([
  'token',
  'authtoken',
  'accesstoken',
  'signaltoken',
  'refreshtoken',
  'password',
  'credential',
  'authorization',
]);

const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const KV_SECRET_PATTERN =
  /\b(accessToken|authToken|signalToken|refreshToken|password|credential|token)(\s*[=:]\s*)(["']?)[^\s&"',;}\]]+\3/gi;

export function isClientFailureTelemetryTrigger(value: unknown): value is ClientFailureTelemetryTrigger {
  return typeof value === 'string' && VALID_TRIGGERS.has(value);
}

export function scrubTelemetryText(
  raw: string,
  maxChars: number = CLIENT_FAILURE_TELEMETRY_LIMITS.maxReasonChars,
): string {
  const scrubbed = raw
    .replace(BEARER_PATTERN, 'Bearer [REDACTED]')
    .replace(KV_SECRET_PATTERN, '$1$2$3[REDACTED]$3')
    .trim();
  const cap = Math.max(0, Math.floor(maxChars));
  if (scrubbed.length <= cap) return scrubbed;
  const suffix = '...[truncated]';
  return cap <= suffix.length ? scrubbed.slice(0, cap) : `${scrubbed.slice(0, cap - suffix.length)}${suffix}`;
}

function asOptionalScrubbedString(value: unknown, maxChars: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = scrubTelemetryText(value, maxChars);
  return cleaned.length > 0 ? cleaned : undefined;
}

function asOptionalFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function sanitizeAttempts(raw: unknown): ClientFailureTelemetryAttempt[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: ClientFailureTelemetryAttempt[] = [];
  for (const item of raw) {
    if (out.length >= CLIENT_FAILURE_TELEMETRY_LIMITS.maxAttempts) break;
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const attempt: ClientFailureTelemetryAttempt = {};
    const kind = asOptionalScrubbedString(obj.kind, 48);
    const path = asOptionalScrubbedString(obj.path, 64);
    const stage = asOptionalScrubbedString(obj.stage, 48);
    const reason = asOptionalScrubbedString(obj.reason, 200);
    const rttMs = asOptionalFiniteNumber(obj.rttMs);
    if (kind !== undefined) attempt.kind = kind;
    if (path !== undefined) attempt.path = path;
    if (stage !== undefined) attempt.stage = stage;
    if (typeof obj.ok === 'boolean') attempt.ok = obj.ok;
    if (reason !== undefined) attempt.reason = reason;
    if (rttMs !== undefined) attempt.rttMs = Math.round(rttMs);
    out.push(attempt);
  }
  return out.length > 0 ? out : undefined;
}

function sanitizeTraversalDiagnostics(
  raw: unknown,
): ClientFailureTelemetryTraversalDiagnostics | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const out: ClientFailureTelemetryTraversalDiagnostics = {};
  const stage = asOptionalScrubbedString(obj.stage, 48);
  const reason = asOptionalScrubbedString(obj.reason, CLIENT_FAILURE_TELEMETRY_LIMITS.maxReasonChars);
  const resolvedPath = asOptionalScrubbedString(obj.resolvedPath, 64);
  const selectedIcePair = asOptionalScrubbedString(obj.selectedIcePair, 128);
  const attempts = sanitizeAttempts(obj.attempts);
  if (stage !== undefined) out.stage = stage;
  if (reason !== undefined) out.reason = reason;
  if (resolvedPath !== undefined) out.resolvedPath = resolvedPath;
  if (selectedIcePair !== undefined) out.selectedIcePair = selectedIcePair;
  if (attempts !== undefined) out.attempts = attempts;
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeStringBoolRecord(raw: unknown): Record<string, string | boolean | undefined> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, string | boolean | undefined> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (SECRET_EXTRA_KEYS.has(key.toLowerCase())) continue;
    if (typeof value === 'boolean') {
      out[key] = value;
    } else if (typeof value === 'string') {
      const cleaned = scrubTelemetryText(value, 64);
      if (cleaned) out[key] = cleaned;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeNumberRecord(raw: unknown): Record<string, number | undefined> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, number | undefined> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      out[key] = Math.round(value);
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeForegroundResume(
  raw: unknown,
): ClientFailureTelemetryForegroundResume | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const out: ClientFailureTelemetryForegroundResume = {};
  const epoch = asOptionalFiniteNumber(obj.epoch);
  const phase = asOptionalScrubbedString(obj.phase, 48);
  const waitingResource = asOptionalScrubbedString(obj.waitingResource, 128);
  const triggerReason = asOptionalScrubbedString(obj.triggerReason, 160);
  const localStates = sanitizeStringBoolRecord(obj.localStates);
  const durationsMs = sanitizeNumberRecord(obj.durationsMs);
  if (epoch !== undefined) out.epoch = Math.floor(epoch);
  if (phase !== undefined) out.phase = phase;
  if (waitingResource !== undefined) out.waitingResource = waitingResource;
  if (triggerReason !== undefined) out.triggerReason = triggerReason;
  if (localStates !== undefined) out.localStates = localStates;
  if (durationsMs !== undefined) out.durationsMs = durationsMs;
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeNetworkState(raw: unknown): ClientFailureTelemetryNetworkState | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.online !== 'boolean') return undefined;
  const out: ClientFailureTelemetryNetworkState = { online: obj.online };
  const effectiveType = asOptionalScrubbedString(obj.effectiveType, 32);
  if (effectiveType !== undefined) out.effectiveType = effectiveType;
  if (typeof obj.relayWsConnected === 'boolean') out.relayWsConnected = obj.relayWsConnected;
  return out;
}

function sanitizeExtra(
  raw: unknown,
): Record<string, ClientFailureTelemetryExtraValue> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, ClientFailureTelemetryExtraValue> = {};
  for (const [rawKey, value] of Object.entries(raw as Record<string, unknown>)) {
    const key = rawKey.trim().slice(0, 64);
    if (!key || SECRET_EXTRA_KEYS.has(key.toLowerCase())) continue;
    let candidate: ClientFailureTelemetryExtraValue | undefined;
    if (value === null) candidate = null;
    else if (typeof value === 'boolean') candidate = value;
    else if (typeof value === 'number' && Number.isFinite(value)) candidate = value;
    else if (typeof value === 'string') candidate = scrubTelemetryText(value, 256);
    if (candidate === undefined) continue;
    const next = { ...out, [key]: candidate };
    if (JSON.stringify(next).length > CLIENT_FAILURE_TELEMETRY_LIMITS.maxExtraChars) {
      break;
    }
    out[key] = candidate;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function sanitizeClientFailureTelemetryEvent(
  raw: unknown,
  nowMs: number = Date.now(),
): ClientFailureTelemetryEvent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const eventId = asOptionalScrubbedString(obj.eventId, 128);
  const deviceId = asOptionalScrubbedString(obj.deviceId, 128);
  const trigger = obj.trigger;
  if (!eventId || !deviceId || !isClientFailureTelemetryTrigger(trigger)) {
    return null;
  }

  const rawOccurredAtMs = asOptionalFiniteNumber(obj.occurredAtMs);
  const occurredAtMs = rawOccurredAtMs !== undefined && rawOccurredAtMs > 0
    ? Math.floor(rawOccurredAtMs)
    : Math.max(1, Math.floor(nowMs));
  const rawOccurredAt = typeof obj.occurredAt === 'string' && !Number.isNaN(Date.parse(obj.occurredAt))
    ? new Date(Date.parse(obj.occurredAt)).toISOString()
    : new Date(occurredAtMs).toISOString();

  const platform = asOptionalScrubbedString(obj.platform, 32) ?? 'unknown';
  const appVersion = asOptionalScrubbedString(obj.appVersion, 64) ?? 'unknown';
  const reason = asOptionalScrubbedString(obj.reason, CLIENT_FAILURE_TELEMETRY_LIMITS.maxReasonChars)
    ?? trigger;

  const event: ClientFailureTelemetryEvent = {
    schemaVersion: CLIENT_FAILURE_TELEMETRY_SCHEMA_VERSION,
    eventId,
    occurredAt: rawOccurredAt,
    occurredAtMs,
    deviceId,
    platform,
    appVersion,
    trigger,
    reason,
  };

  const deviceName = asOptionalScrubbedString(obj.deviceName, 128);
  const targetHostId = asOptionalScrubbedString(obj.targetHostId, 128);
  const targetHostName = asOptionalScrubbedString(obj.targetHostName, 128);
  const network = sanitizeNetworkState(obj.network);
  const traversalDiagnostics = sanitizeTraversalDiagnostics(obj.traversalDiagnostics);
  const foregroundResume = sanitizeForegroundResume(obj.foregroundResume);
  const extra = sanitizeExtra(obj.extra);

  if (deviceName !== undefined) event.deviceName = deviceName;
  if (targetHostId !== undefined) event.targetHostId = targetHostId;
  if (targetHostName !== undefined) event.targetHostName = targetHostName;
  if (network !== undefined) event.network = network;
  if (traversalDiagnostics !== undefined) event.traversalDiagnostics = traversalDiagnostics;
  if (foregroundResume !== undefined) event.foregroundResume = foregroundResume;
  if (extra !== undefined) event.extra = extra;

  return event;
}
