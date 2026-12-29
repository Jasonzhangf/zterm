import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import { dirname, join } from 'node:path';
import {
  QUICK_PHRASE_TOMBSTONE_RETENTION_MS,
  mergeQuickPhrases,
  normalizeQuickPhraseItems,
  pruneQuickPhraseTombstones,
  type QuickPhraseItem,
} from '@zterm/shared';

export const RELAY_QUICK_PHRASES_SCHEMA_VERSION = 1 as const;

interface StoredQuickPhrasesDocument {
  schemaVersion: 1;
  users: Record<string, QuickPhraseItem[]>;
}

/**
 * JSON-file fallback for the relay quick-phrases sidecar when the relay runs
 * without SQLite. LWW merge semantics are identical to `RelaySqliteStore`.
 */
export class RelayQuickPhrasesStore {
  private readonly filePath: string;

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  private readDocument(): StoredQuickPhrasesDocument {
    const emptyUsers: Record<string, QuickPhraseItem[]> = {};
    const raw = fs.existsSync(this.filePath) ? fs.readFileSync(this.filePath, 'utf-8') : '';
    const parsed = raw.trim() ? (JSON.parse(raw) as Partial<StoredQuickPhrasesDocument>) : {};
    const users = Object.fromEntries(
      Object.entries(parsed?.users ?? {}).map(([userId, items]) => [userId, normalizeQuickPhraseItems(items)]),
    );
    return {
      schemaVersion: RELAY_QUICK_PHRASES_SCHEMA_VERSION,
      users: parsed?.users ? users : emptyUsers,
    };
  }

  private writeDocumentAtomic(doc: StoredQuickPhrasesDocument): void {
    const parentDir = dirname(this.filePath);
    fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
    const tempPath = join(parentDir, `.quick-phrases.${process.pid}.${randomUUID()}.tmp`);
    fs.writeFileSync(tempPath, `${JSON.stringify(doc, null, 2)}\n`, { encoding: 'utf-8', mode: 0o600 });
    fs.renameSync(tempPath, this.filePath);
  }

  list(userId: string): QuickPhraseItem[] {
    return this.readDocument().users[userId] ?? [];
  }

  merge(userId: string, rawIncoming: unknown): QuickPhraseItem[] {
    const doc = this.readDocument();
    const merged = pruneQuickPhraseTombstones(
      mergeQuickPhrases(doc.users[userId] ?? [], normalizeQuickPhraseItems(rawIncoming)),
      Date.now(),
      QUICK_PHRASE_TOMBSTONE_RETENTION_MS,
    );
    doc.users[userId] = merged;
    this.writeDocumentAtomic(doc);
    return merged;
  }
}