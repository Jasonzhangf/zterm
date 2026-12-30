import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import { dirname, join } from 'node:path';

export interface UserJsonSidecarDocument<TValue> {
  schemaVersion: 1;
  users: Record<string, TValue>;
}

/**
 * Shared atomic JSON sidecar persistence for per-user relay fallback stores
 * when the relay runs without SQLite.
 */
export class RelayUserJsonSidecarStore<TValue> {
  private readonly filePath: string;
  private readonly tempPrefix: string;
  private readonly normalizeValue: (raw: unknown) => TValue;

  constructor(options: {
    filePath: string;
    tempPrefix: string;
    normalizeValue: (raw: unknown) => TValue;
  }) {
    this.filePath = options.filePath;
    this.tempPrefix = options.tempPrefix;
    this.normalizeValue = options.normalizeValue;
  }

  readDocument(): UserJsonSidecarDocument<TValue> {
    const raw = fs.existsSync(this.filePath) ? fs.readFileSync(this.filePath, 'utf-8') : '';
    const parsed = raw.trim() ? (JSON.parse(raw) as Partial<UserJsonSidecarDocument<unknown>>) : {};
    const users = parsed?.users
      ? Object.fromEntries(
          Object.entries(parsed.users).map(([userId, value]) => [userId, this.normalizeValue(value)]),
        )
      : {};
    return {
      schemaVersion: 1,
      users,
    };
  }

  writeDocumentAtomic(doc: UserJsonSidecarDocument<TValue>): void {
    const parentDir = dirname(this.filePath);
    fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
    const tempPath = join(parentDir, `.${this.tempPrefix}.${process.pid}.${randomUUID()}.tmp`);
    fs.writeFileSync(tempPath, `${JSON.stringify(doc, null, 2)}\n`, { encoding: 'utf-8', mode: 0o600 });
    fs.renameSync(tempPath, this.filePath);
  }
}
