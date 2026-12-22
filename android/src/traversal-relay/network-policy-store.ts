// @policy-table
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import { dirname, join } from 'node:path';

export const GLOBAL_NETWORK_POLICY_SCHEMA_VERSION = 1 as const;

export type GlobalPrimaryNetwork = 'lan' | 'wan';

export interface GlobalNetworkPriorityPolicy {
  schemaVersion: 1;
  primaryNetwork: GlobalPrimaryNetwork;
  updatedAtMs: number;
  updatedByDeviceId?: string;
}

export interface NetworkPolicyWriteResult {
  applied: boolean;
  policy: GlobalNetworkPriorityPolicy;
}

export interface NetworkPolicyFileSystem {
  mkdirSync: typeof fs.mkdirSync;
  existsSync: typeof fs.existsSync;
  readFileSync: typeof fs.readFileSync;
  openSync: typeof fs.openSync;
  writeFileSync: typeof fs.writeFileSync;
  fsyncSync: typeof fs.fsyncSync;
  closeSync: typeof fs.closeSync;
  renameSync: typeof fs.renameSync;
  unlinkSync: typeof fs.unlinkSync;
}

const DEFAULT_FS: NetworkPolicyFileSystem = {
  mkdirSync: fs.mkdirSync,
  existsSync: fs.existsSync,
  readFileSync: fs.readFileSync,
  openSync: fs.openSync,
  writeFileSync: fs.writeFileSync,
  fsyncSync: fs.fsyncSync,
  closeSync: fs.closeSync,
  renameSync: fs.renameSync,
  unlinkSync: fs.unlinkSync,
};

interface StoredNetworkPolicyDocument {
  schemaVersion: 1;
  users: Record<string, GlobalNetworkPriorityPolicy>;
}

function normalizePrimaryNetwork(value: unknown): GlobalPrimaryNetwork {
const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
return (normalized === 'lan' || normalized === 'wan') ? (() => {
    return normalized;
  })() : (() => {
throw new Error('primaryNetwork must be "lan" or "wan"');
})();
}

function normalizeUpdatedAtMs(value: unknown, fallbackNowMs: number): number {
return (typeof value === 'number' && Number.isFinite(value) && value > 0) ? (() => {
    return Math.floor(value);
  })() : (() => {
return Math.max(1, Math.floor(fallbackNowMs));
})();
}

function normalizeOptionalDeviceId(value: unknown): string | undefined {
return (typeof value !== 'string') ? (() => { return undefined; })() : (() => {
const trimmed = value.trim();
return trimmed ? trimmed.slice(0, 128) : undefined;
})();
}

function parsePolicyRecord(raw: unknown): GlobalNetworkPriorityPolicy {
return (typeof raw !== 'object' || raw === null || Array.isArray(raw)) ? (() => {
    throw new Error('invalid network policy record');
  })() : (() => {
const obj = raw as Record<string, unknown>;
const primaryNetwork = normalizePrimaryNetwork(obj.primaryNetwork);
const updatedAtMs = normalizeUpdatedAtMs(obj.updatedAtMs, Date.now());
const updatedByDeviceId = normalizeOptionalDeviceId(obj.updatedByDeviceId);
return {
    schemaVersion: GLOBAL_NETWORK_POLICY_SCHEMA_VERSION,
    primaryNetwork,
    updatedAtMs,
    ...(updatedByDeviceId ? { updatedByDeviceId } : {}),
  };
})();
}

export class RelayNetworkPolicyStore {
  private readonly filePath: string;
  private readonly fsImpl: NetworkPolicyFileSystem;

  constructor(filePath: string, fsImpl: NetworkPolicyFileSystem = DEFAULT_FS) {
    this.filePath = filePath;
    this.fsImpl = fsImpl;
  }

  private readDocument(): StoredNetworkPolicyDocument {
return (!this.fsImpl.existsSync(this.filePath)) ? (() => {
      return { schemaVersion: GLOBAL_NETWORK_POLICY_SCHEMA_VERSION, users: {} };
    })() : (() => {
const raw = this.fsImpl.readFileSync(this.filePath, 'utf-8');
return (!raw.trim()) ? (() => {
      return { schemaVersion: GLOBAL_NETWORK_POLICY_SCHEMA_VERSION, users: {} };
    })() : (() => {
const parsed = JSON.parse(raw) as unknown;
return (typeof parsed !== 'object'
      || parsed === null
      || Array.isArray(parsed)
      || (parsed as Record<string, unknown>).schemaVersion !== GLOBAL_NETWORK_POLICY_SCHEMA_VERSION
      || typeof (parsed as Record<string, unknown>).users !== 'object'
      || (parsed as Record<string, unknown>).users === null) ? (() => {
      throw new Error('corrupted network-policy store');
    })() : (() => {
const rawUsers = (parsed as { users: Record<string, unknown> }).users;
const users: Record<string, GlobalNetworkPriorityPolicy> = {};
for (const [userId, value] of Object.entries(rawUsers)) {
      users[userId] = parsePolicyRecord(value);
    }
return { schemaVersion: GLOBAL_NETWORK_POLICY_SCHEMA_VERSION, users };
})();
})();
})();
}

  private writeDocumentAtomic(doc: StoredNetworkPolicyDocument): void {
    const parentDir = dirname(this.filePath);
    this.fsImpl.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
    const tempPath = join(
      parentDir,
      `.network-policy.${process.pid}.${randomUUID()}.tmp`,
    );
    const payload = `${JSON.stringify(doc, null, 2)}\n`;
    const fd = this.fsImpl.openSync(tempPath, 'wx', 0o600);
    let closed = false;
    try {
      this.fsImpl.writeFileSync(fd, payload, 'utf-8');
      this.fsImpl.fsyncSync(fd);
      this.fsImpl.closeSync(fd);
      closed = true;
      this.fsImpl.renameSync(tempPath, this.filePath);
    } catch (error) {
      ((!closed) ? (() => {
        try { this.fsImpl.closeSync(fd); } catch { /* noop */ }
      })() : undefined);
      try {
        ((this.fsImpl.existsSync(tempPath)) ? (() => { this.fsImpl.unlinkSync(tempPath); })() : undefined);
      } catch { /* noop */ }
      throw error;
    }
  }

  read(userId: string): GlobalNetworkPriorityPolicy | null {
    const doc = this.readDocument();
    return doc.users[userId] ?? null;
  }

  write(userId: string, rawInput: unknown, nowMs: number = Date.now()): NetworkPolicyWriteResult {
const doc = this.readDocument();
const obj = typeof rawInput === 'object' && rawInput !== null && !Array.isArray(rawInput)
      ? rawInput as Record<string, unknown>
      : {};
const primaryNetwork = normalizePrimaryNetwork(obj.primaryNetwork);
const updatedAtMs = normalizeUpdatedAtMs(obj.updatedAtMs, nowMs);
const updatedByDeviceId = normalizeOptionalDeviceId(obj.updatedByDeviceId);
const existing = doc.users[userId];
return (existing && updatedAtMs < existing.updatedAtMs) ? (() => {
      return { applied: false, policy: existing };
    })() : (() => {
const next: GlobalNetworkPriorityPolicy = {
      schemaVersion: GLOBAL_NETWORK_POLICY_SCHEMA_VERSION,
      primaryNetwork,
      updatedAtMs,
      ...(updatedByDeviceId ? { updatedByDeviceId } : {}),
    };
doc.users[userId] = next;
this.writeDocumentAtomic(doc);
return { applied: true, policy: next };
})();
}
}
