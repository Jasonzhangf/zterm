// @policy-table
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import { dirname, join } from 'node:path';
import {
  FILE_HUB_CONFIG_SCHEMA_VERSION,
  createDefaultAccountFileHubConfig,
  parseAccountFileHubConfig,
  type AccountFileHubConfig,
} from '@zterm/shared';

export interface FileHubConfigFileSystem {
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

const DEFAULT_FS: FileHubConfigFileSystem = {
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

interface StoredFileHubConfigDocument {
  schemaVersion: 1;
  users: Record<string, AccountFileHubConfig>;
}

export class RelayFileHubConfigStore {
  private readonly filePath: string;
  private readonly fsImpl: FileHubConfigFileSystem;

  constructor(filePath: string, fsImpl: FileHubConfigFileSystem = DEFAULT_FS) {
    this.filePath = filePath;
    this.fsImpl = fsImpl;
  }

  private readDocument(): StoredFileHubConfigDocument {
return (!this.fsImpl.existsSync(this.filePath)) ? (() => {
      return { schemaVersion: FILE_HUB_CONFIG_SCHEMA_VERSION, users: {} };
    })() : (() => {
const raw = this.fsImpl.readFileSync(this.filePath, 'utf-8');
return (!raw.trim()) ? (() => {
      return { schemaVersion: FILE_HUB_CONFIG_SCHEMA_VERSION, users: {} };
    })() : (() => {
const parsed = JSON.parse(raw) as unknown;
return (typeof parsed !== 'object'
      || parsed === null
      || Array.isArray(parsed)
      || (parsed as Record<string, unknown>).schemaVersion !== FILE_HUB_CONFIG_SCHEMA_VERSION
      || typeof (parsed as Record<string, unknown>).users !== 'object'
      || (parsed as Record<string, unknown>).users === null) ? (() => {
      throw new Error('corrupted file-hub-config store');
    })() : (() => {
const rawUsers = (parsed as { users: Record<string, unknown> }).users;
const users: Record<string, AccountFileHubConfig> = {};
for (const [userId, value] of Object.entries(rawUsers)) {
      users[userId] = parseAccountFileHubConfig(value);
    }
return { schemaVersion: FILE_HUB_CONFIG_SCHEMA_VERSION, users };
})();
})();
})();
}

  private writeDocumentAtomic(doc: StoredFileHubConfigDocument): void {
    const parentDir = dirname(this.filePath);
    this.fsImpl.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
    const tempPath = join(
      parentDir,
      `.file-hub-config.${process.pid}.${randomUUID()}.tmp`,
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

  read(userId: string): AccountFileHubConfig {
    const doc = this.readDocument();
    return doc.users[userId] ?? createDefaultAccountFileHubConfig();
  }

  write(userId: string, rawConfig: unknown): AccountFileHubConfig {
    const doc = this.readDocument();
    const next = parseAccountFileHubConfig({
      ...(rawConfig && typeof rawConfig === 'object' ? rawConfig as Record<string, unknown> : {}),
      schemaVersion: FILE_HUB_CONFIG_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
    });
    doc.users[userId] = next;
    this.writeDocumentAtomic(doc);
    return next;
  }
}
