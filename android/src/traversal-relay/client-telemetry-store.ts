import {
  CLIENT_FAILURE_TELEMETRY_LIMITS,
  sanitizeClientFailureTelemetryEvent,
  type ClientFailureTelemetryEvent,
} from '@zterm/shared/diagnostics/client-failure-telemetry';
import { RelayUserJsonSidecarStore } from './json-sidecar-store';

export const MAX_TELEMETRY_EVENTS_PER_USER = 200;
export const TELEMETRY_EVENT_TTL_MS = 48 * 60 * 60 * 1000;
const MAX_HOST_QUERY_LIMIT = 200;
const MAX_ACK_HOST_IDS_PER_EVENT = 32;

export interface StoredClientTelemetryRecord {
  receivedAt: string;
  receivedAtMs: number;
  event: ClientFailureTelemetryEvent;
  ackedByHostIds: string[];
}

export interface TelemetryIngestResult {
  acceptedEventIds: string[];
  newlyStored: StoredClientTelemetryRecord[];
}

function normalizeAckedHostIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const unique = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim().slice(0, 128);
    if (!trimmed) continue;
    unique.add(trimmed);
    if (unique.size >= MAX_ACK_HOST_IDS_PER_EVENT) break;
  }
  return [...unique];
}

function normalizeRecordList(raw: unknown): StoredClientTelemetryRecord[] {
  if (!Array.isArray(raw)) return [];
  const nowMs = Date.now();
  const minReceivedAt = nowMs - TELEMETRY_EVENT_TTL_MS;
  const out: StoredClientTelemetryRecord[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<StoredClientTelemetryRecord>;
    const event = sanitizeClientFailureTelemetryEvent(obj.event, nowMs);
    if (!event) continue;
    const receivedAtMs = typeof obj.receivedAtMs === 'number' && Number.isFinite(obj.receivedAtMs)
      ? Math.floor(obj.receivedAtMs)
      : event.occurredAtMs;
    if (receivedAtMs < minReceivedAt) continue;
    const receivedAt = typeof obj.receivedAt === 'string' && !Number.isNaN(Date.parse(obj.receivedAt))
      ? new Date(Date.parse(obj.receivedAt)).toISOString()
      : new Date(receivedAtMs).toISOString();
    out.push({
      receivedAt,
      receivedAtMs,
      event,
      ackedByHostIds: normalizeAckedHostIds(obj.ackedByHostIds),
    });
  }
  return out.slice(-MAX_TELEMETRY_EVENTS_PER_USER);
}

export class TraversalRelayClientTelemetryStore {
  private readonly sidecar: RelayUserJsonSidecarStore<StoredClientTelemetryRecord[]> | null;
  private readonly users = new Map<string, StoredClientTelemetryRecord[]>();

  constructor(options?: { filePath?: string }) {
    if (options?.filePath) {
      this.sidecar = new RelayUserJsonSidecarStore<StoredClientTelemetryRecord[]>({
        filePath: options.filePath,
        tempPrefix: 'client-telemetry',
        normalizeValue: normalizeRecordList,
      });
      const doc = this.sidecar.readDocument();
      for (const [userId, records] of Object.entries(doc.users)) {
        if (records.length > 0) this.users.set(userId, records);
      }
    } else {
      this.sidecar = null;
    }
  }

  private persist(): void {
    if (!this.sidecar) return;
    const usersObj: Record<string, StoredClientTelemetryRecord[]> = {};
    for (const [userId, records] of this.users.entries()) {
      if (records.length > 0) {
        usersObj[userId] = records;
      }
    }
    this.sidecar.writeDocumentAtomic({
      schemaVersion: 1,
      users: usersObj,
    });
  }

  private pruneExpired(records: StoredClientTelemetryRecord[], nowMs: number): StoredClientTelemetryRecord[] {
    const minReceivedAt = nowMs - TELEMETRY_EVENT_TTL_MS;
    const alive = records.filter((record) => record.receivedAtMs >= minReceivedAt);
    if (alive.length > MAX_TELEMETRY_EVENTS_PER_USER) {
      return alive.slice(alive.length - MAX_TELEMETRY_EVENTS_PER_USER);
    }
    return alive;
  }

  ingestEvents(
    userId: string,
    deviceId: string,
    rawEvents: unknown[],
    nowMs: number = Date.now(),
  ): TelemetryIngestResult {
    const uid = userId.trim();
    const did = deviceId.trim();
    if (!uid || !did || !Array.isArray(rawEvents)) {
      return { acceptedEventIds: [], newlyStored: [] };
    }

    const existing = this.pruneExpired(this.users.get(uid) ?? [], nowMs);
    const seenIds = new Set(existing.map((record) => record.event.eventId));
    const acceptedEventIds: string[] = [];
    const newlyStored: StoredClientTelemetryRecord[] = [];
    const receivedAt = new Date(nowMs).toISOString();
    const batch = rawEvents.slice(0, CLIENT_FAILURE_TELEMETRY_LIMITS.maxBatchEvents);

    for (const raw of batch) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      // Overwrite deviceId with authenticated/resolved deviceId to prevent spoofing.
      const sanitized = sanitizeClientFailureTelemetryEvent(
        { ...(raw as Record<string, unknown>), deviceId: did },
        nowMs,
      );
      if (!sanitized) continue;
      acceptedEventIds.push(sanitized.eventId);
      if (seenIds.has(sanitized.eventId)) continue;
      seenIds.add(sanitized.eventId);
      const record: StoredClientTelemetryRecord = {
        receivedAt,
        receivedAtMs: Math.floor(nowMs),
        event: sanitized,
        ackedByHostIds: [],
      };
      existing.push(record);
      newlyStored.push(record);
    }

    const compacted = this.pruneExpired(existing, nowMs);
    this.users.set(uid, compacted);
    if (newlyStored.length > 0) {
      this.persist();
    }
    return { acceptedEventIds, newlyStored };
  }

  listPendingForHost(
    userId: string,
    hostId: string,
    options?: { limit?: number; includeAcked?: boolean; nowMs?: number },
  ): StoredClientTelemetryRecord[] {
    const uid = userId.trim();
    const hid = hostId.trim();
    if (!uid || !hid) return [];
    const nowMs = options?.nowMs ?? Date.now();
    const records = this.pruneExpired(this.users.get(uid) ?? [], nowMs);
    this.users.set(uid, records);

    const includeAcked = options?.includeAcked === true;
    const limit = Math.max(1, Math.min(MAX_HOST_QUERY_LIMIT, Math.floor(options?.limit ?? 50)));
    const matched = records.filter((record) => {
      const target = record.event.targetHostId?.trim();
      const targetMatches = !target || target === hid;
      if (!targetMatches) return false;
      if (!includeAcked && record.ackedByHostIds.includes(hid)) return false;
      return true;
    });
    return matched.slice(Math.max(0, matched.length - limit));
  }

  ackForHost(userId: string, hostId: string, eventIds: string[]): { ackedCount: number } {
    const uid = userId.trim();
    const hid = hostId.trim();
    if (!uid || !hid || !Array.isArray(eventIds) || eventIds.length === 0) {
      return { ackedCount: 0 };
    }
    const records = this.users.get(uid);
    if (!records || records.length === 0) return { ackedCount: 0 };

    const targets = new Set(
      eventIds
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.trim())
        .filter(Boolean),
    );
    if (targets.size === 0) return { ackedCount: 0 };

    let ackedCount = 0;
    let changed = false;
    for (const record of records) {
      if (!targets.has(record.event.eventId)) continue;
      ackedCount += 1;
      if (!record.ackedByHostIds.includes(hid)) {
        record.ackedByHostIds.push(hid);
        if (record.ackedByHostIds.length > MAX_ACK_HOST_IDS_PER_EVENT) {
          record.ackedByHostIds.shift();
        }
        changed = true;
      }
    }
    if (changed) {
      this.persist();
    }
    return { ackedCount };
  }
}
