import { describe, expect, it } from 'vitest';
import {
  computeClipboardContentHash,
  createQuickPhraseDraftFromClipboard,
  decideClipboardIdempotentSync,
  filterAndSortClipboardEntries,
  mergeQuickPhrases,
  normalizeQuickPhraseItems,
  pruneQuickPhraseTombstones,
  QUICK_PHRASE_TOMBSTONE_RETENTION_MS,
  removeQuickPhrase,
  upsertClipboardHistoryEntry,
  upsertQuickPhrase,
  visibleQuickPhrases,
  type ClipboardHistoryItem,
  type QuickPhraseItem,
} from './clipboard-hub-chips';

describe('clipboard hub and quick phrases chips', () => {
  it('matches legacy UTF-16 markers and publishes a change in only the low surrogate', () => {
    // Captured from df371fe61, before the code-point iteration regression.
    const legacyGrin = 'text:2:e5e45a0a241b88d8';
    const grin = computeClipboardContentHash('text', '😀');
    const beam = computeClipboardContentHash('text', '😁');
    expect(grin).toBe(legacyGrin);
    expect(beam).toBe('text:2:e5e45b0a241b8a8b');
    expect(decideClipboardIdempotentSync({ contentHash: grin, lastAppliedFromHubHash: legacyGrin })).toBe('ignore-hub-echo');
    expect(decideClipboardIdempotentSync({ contentHash: beam, lastSyncedHash: grin })).toBe('publish-to-hub');
  });

  const textOld: ClipboardHistoryItem = {
    entryId: 'e1',
    kind: 'text',
    text: 'echo hello',
    sourceDevice: 'MacStudio',
    createdAt: '2026-12-17T00:00:00.000Z',
    updatedAtMs: 1000,
  };
  const imgMid: ClipboardHistoryItem = {
    entryId: 'e2',
    kind: 'image',
    imagePngBase64: 'iVBORw0KGgo=',
    sourceDevice: 'MacStudio',
    createdAt: '2026-12-17T00:01:00.000Z',
    updatedAtMs: 2000,
  };
  const textNew: ClipboardHistoryItem = {
    entryId: 'e3',
    kind: 'text',
    text: 'git status',
    sourceDevice: 'MacStudio',
    createdAt: '2026-12-17T00:02:00.000Z',
    updatedAtMs: 3000,
  };

  it('filters and sorts clipboard entries in all 3 modes', () => {
    const items = [textOld, imgMid, textNew];
    expect(filterAndSortClipboardEntries(items, 'mixed-chronological').map((i) => i.entryId)).toEqual(['e3', 'e2', 'e1']);
    expect(filterAndSortClipboardEntries(items, 'text-only').map((i) => i.entryId)).toEqual(['e3', 'e1']);
    expect(filterAndSortClipboardEntries(items, 'images-only').map((i) => i.entryId)).toEqual(['e2']);
  });

  it('deduplicates repeated clipboard entries and manages quick phrases', () => {
    const deduped = upsertClipboardHistoryEntry([textOld, imgMid], { ...textOld, entryId: 'e1-new', updatedAtMs: 5000 });
    expect(deduped).toHaveLength(2);
    expect(deduped[0]?.entryId).toBe('e1-new');

    const draft = createQuickPhraseDraftFromClipboard(textNew);
    expect(draft).toEqual({ title: 'git status', content: 'git status' });

    const added = upsertQuickPhrase([], { title: draft.title, content: draft.content }, '2026-12-17T00:05:00.000Z');
    expect(added).toHaveLength(1);
    expect(added[0]?.updatedAtMs).toBe(Date.parse('2026-12-17T00:05:00.000Z'));
    const updated = upsertQuickPhrase(added, { phraseId: added[0]!.phraseId, title: 'Git 状态', content: 'git status -sb', shortcutCode: 'gs' }, '2026-12-17T00:06:00.000Z');
    expect(updated[0]?.title).toBe('Git 状态');
    expect(updated[0]?.content).toBe('git status -sb');
    expect(updated[0]?.shortcutCode).toBe('gs');
    expect(updated[0]?.updatedAtMs).toBe(Date.parse('2026-12-17T00:06:00.000Z'));
    const removed = removeQuickPhrase(updated, updated[0]!.phraseId, '2026-12-17T00:07:00.000Z');
    expect(visibleQuickPhrases(removed)).toHaveLength(0);
    expect(removed).toHaveLength(1);
    expect(removed[0]?.deleted).toBe(true);
  });

  it('merges quick phrases LWW by phraseId + updatedAtMs with tombstones and tie-breaks', () => {
    const base: QuickPhraseItem = {
      phraseId: 'p1',
      title: '旧标题',
      content: '旧内容',
      createdAt: '2026-12-17T00:00:00.000Z',
      updatedAt: '2026-12-17T00:00:00.000Z',
      updatedAtMs: 1000,
    };
    const newer: QuickPhraseItem = { ...base, title: '新标题', updatedAtMs: 2000, updatedAt: '2026-12-17T00:00:02.000Z' };
    const tombstone: QuickPhraseItem = { ...base, deleted: true, updatedAtMs: 3000, updatedAt: '2026-12-17T00:00:03.000Z' };
    const other: QuickPhraseItem = { ...base, phraseId: 'p2', title: '另一条', updatedAtMs: 1500, updatedAt: '2026-12-17T00:00:01.500Z' };

    const localWins = mergeQuickPhrases([newer], [base]);
    expect(localWins.find((p) => p.phraseId === 'p1')?.title).toBe('新标题');
    const incomingWins = mergeQuickPhrases([base], [newer]);
    expect(incomingWins.find((p) => p.phraseId === 'p1')?.title).toBe('新标题');
    const deletionWins = mergeQuickPhrases([newer], [tombstone]);
    expect(visibleQuickPhrases(deletionWins)).toHaveLength(0);
    const staleDeletionCannotResurrect = mergeQuickPhrases([tombstone], [newer]);
    expect(visibleQuickPhrases(staleDeletionCannotResurrect)).toHaveLength(0);

    const merged = mergeQuickPhrases([newer], [other, base]);
    expect(merged.map((p) => p.phraseId)).toEqual(['p1', 'p2']);
    expect(mergeQuickPhrases([other, newer], [base, other])).toEqual(merged);

    const tieA: QuickPhraseItem = { ...base, title: 'A', updatedAtMs: 5000 };
    const tieB: QuickPhraseItem = { ...base, title: 'B', updatedAtMs: 5000 };
    expect(mergeQuickPhrases([tieA], [tieB])).toEqual(mergeQuickPhrases([tieB], [tieA]));

    const oldTombstone = { ...tombstone, updatedAtMs: 1 };
    expect(pruneQuickPhraseTombstones([oldTombstone, newer], 1 + QUICK_PHRASE_TOMBSTONE_RETENTION_MS + 1)).toHaveLength(1);
    expect(pruneQuickPhraseTombstones([tombstone, newer], 3001)).toHaveLength(2);
  });

  it('normalizes legacy quick phrase records that predate updatedAtMs/shortcutCode/deleted', () => {
    const legacy = normalizeQuickPhraseItems([
      { phraseId: 'legacy-1', title: '旧数据', content: 'hello', createdAt: '2026-12-17T00:00:00.000Z', updatedAt: '2026-12-17T00:01:00.000Z' },
      { phraseId: '', title: '无 id', content: 'drop me' },
      null,
    ]);
    expect(legacy).toHaveLength(1);
    expect(legacy[0]?.updatedAtMs).toBe(Date.parse('2026-12-17T00:01:00.000Z'));
    expect(legacy[0]?.shortcutCode).toBeUndefined();
    expect(legacy[0]?.deleted).toBeUndefined();
    expect(normalizeQuickPhraseItems('not-an-array')).toEqual([]);
  });

  it('enforces idempotent sync by suppressing hub-echo copies and duplicates', () => {
    const hash = computeClipboardContentHash('text', 'hello hub');
    expect(hash).toMatch(/^text:9:/);
    expect(decideClipboardIdempotentSync({ contentHash: '' })).toBe('ignore-empty');
    expect(decideClipboardIdempotentSync({ contentHash: hash, lastAppliedFromHubHash: hash })).toBe('ignore-hub-echo');
    expect(decideClipboardIdempotentSync({ contentHash: hash, lastSyncedHash: hash })).toBe('ignore-duplicate');
    expect(decideClipboardIdempotentSync({ contentHash: hash, lastAppliedFromHubHash: 'other', lastSyncedHash: 'other2' })).toBe('publish-to-hub');
  });
});
