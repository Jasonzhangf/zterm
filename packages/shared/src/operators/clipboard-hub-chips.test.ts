import { describe, expect, it } from 'vitest';
import {
  computeClipboardContentHash,
  createQuickPhraseDraftFromClipboard,
  decideClipboardIdempotentSync,
  filterAndSortClipboardEntries,
  removeQuickPhrase,
  upsertClipboardHistoryEntry,
  upsertQuickPhrase,
  type ClipboardHistoryItem,
} from './clipboard-hub-chips';

describe('clipboard hub and quick phrases chips', () => {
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
    const updated = upsertQuickPhrase(added, { phraseId: added[0]!.phraseId, title: 'Git 状态', content: 'git status -sb' }, '2026-12-17T00:06:00.000Z');
    expect(updated[0]?.title).toBe('Git 状态');
    expect(updated[0]?.content).toBe('git status -sb');
    expect(removeQuickPhrase(updated, updated[0]!.phraseId)).toHaveLength(0);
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
