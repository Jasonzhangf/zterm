import {
  QUICK_PHRASE_TOMBSTONE_RETENTION_MS,
  mergeQuickPhrases,
  normalizeQuickPhraseItems,
  pruneQuickPhraseTombstones,
  type QuickPhraseItem,
} from '@zterm/shared';
import { RelayUserJsonSidecarStore } from './json-sidecar-store';

export const RELAY_QUICK_PHRASES_SCHEMA_VERSION = 1 as const;

/**
 * JSON-file fallback for the relay quick-phrases sidecar when the relay runs
 * without SQLite. LWW merge semantics are identical to `RelaySqliteStore`.
 */
export class RelayQuickPhrasesStore {
  private readonly sidecar: RelayUserJsonSidecarStore<QuickPhraseItem[]>;

  constructor(filePath: string) {
    this.sidecar = new RelayUserJsonSidecarStore({
      filePath,
      tempPrefix: 'quick-phrases',
      normalizeValue: (items) => normalizeQuickPhraseItems(items),
    });
  }

  list(userId: string): QuickPhraseItem[] {
    return this.sidecar.readDocument().users[userId] ?? [];
  }

  merge(userId: string, rawIncoming: unknown): QuickPhraseItem[] {
    const doc = this.sidecar.readDocument();
    const merged = pruneQuickPhraseTombstones(
      mergeQuickPhrases(doc.users[userId] ?? [], normalizeQuickPhraseItems(rawIncoming)),
      Date.now(),
      QUICK_PHRASE_TOMBSTONE_RETENTION_MS,
    );
    doc.users[userId] = merged;
    this.sidecar.writeDocumentAtomic(doc);
    return merged;
  }
}
