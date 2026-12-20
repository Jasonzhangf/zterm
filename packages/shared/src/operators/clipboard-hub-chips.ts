import { bindTypedChips, chip, type CompositeChip } from '../fsm/chips.js';
import { l0TableDecide } from './l0-primitives.js';

export type ClipboardEntryKind = 'text' | 'image';
export type ClipboardFilterMode = 'mixed-chronological' | 'text-only' | 'images-only';

export interface ClipboardHistoryItem {
  readonly entryId: string;
  readonly kind: ClipboardEntryKind;
  readonly text?: string;
  readonly imagePngBase64?: string;
  readonly contentHash?: string;
  readonly sourceDevice: string;
  readonly createdAt: string;
  readonly updatedAtMs: number;
  readonly shared?: boolean;
}

export interface QuickPhraseItem {
  readonly phraseId: string;
  readonly title: string;
  readonly content: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ClipboardFilterInput {
  readonly filterMode: ClipboardFilterMode;
  readonly entryKind: ClipboardEntryKind;
}

export interface ClipboardFilterRow {
  readonly filterMode: ClipboardFilterMode;
  readonly entryKind?: ClipboardEntryKind;
  readonly include: boolean;
}

// @table:decisions module=clipboard_hub_chips object=ClipboardHubFilterPolicy
export const CLIPBOARD_FILTER_POLICY_TABLE: readonly ClipboardFilterRow[] = Object.freeze([
  { filterMode: 'mixed-chronological', entryKind: undefined, include: true },
  { filterMode: 'text-only', entryKind: 'text', include: true },
  { filterMode: 'text-only', entryKind: 'image', include: false },
  { filterMode: 'images-only', entryKind: 'image', include: true },
  { filterMode: 'images-only', entryKind: 'text', include: false },
]);

export const CLIPBOARD_FILTER_CHIP: CompositeChip<
  readonly ClipboardFilterRow[],
  ClipboardFilterInput,
  boolean
> = bindTypedChips('shared.clipboard_hub.filter', 'clipboard_filter_input', 'clipboard_filter_include', [
  chip(
    'decide_clipboard_filter',
    'clipboard_filter_input',
    'clipboard_filter_decision',
    'Pure',
    (table: readonly ClipboardFilterRow[], facts: ClipboardFilterInput): boolean =>
      l0TableDecide(
        table,
        {
          filterMode: facts.filterMode,
          entryKind: facts.entryKind,
        },
        'ordered',
      ).include,
  ),
  chip(
    'project_clipboard_filter',
    'clipboard_filter_decision',
    'clipboard_filter_include',
    'Pure',
    (_table: readonly ClipboardFilterRow[], include: boolean): boolean => include,
  ),
]);

export const CLIPBOARD_FILTER_LABELS: Readonly<Record<ClipboardFilterMode, string>> = Object.freeze({
  'mixed-chronological': '混合按时间',
  'text-only': '仅文本（无图片）',
  'images-only': '仅图片',
});

export function filterAndSortClipboardEntries(
  entries: readonly ClipboardHistoryItem[],
  filterMode: ClipboardFilterMode,
): readonly ClipboardHistoryItem[] {
  return entries
    .filter((entry) =>
      CLIPBOARD_FILTER_CHIP.run(CLIPBOARD_FILTER_POLICY_TABLE, {
        filterMode,
        entryKind: entry.kind,
      }),
    )
    .slice()
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
}

export function upsertClipboardHistoryEntry(
  entries: readonly ClipboardHistoryItem[],
  incoming: ClipboardHistoryItem,
  maxItems = 100,
): readonly ClipboardHistoryItem[] {
  const deduped = entries.filter((existing) => {
    if (existing.entryId === incoming.entryId) return false;
    if (existing.kind !== incoming.kind) return true;
    if (incoming.kind === 'text') {
      return existing.text !== incoming.text;
    }
    return existing.imagePngBase64 !== incoming.imagePngBase64;
  });
  return [incoming, ...deduped].slice(0, maxItems);
}

export function createQuickPhraseDraftFromClipboard(
  entry: ClipboardHistoryItem,
): { title: string; content: string } {
  const content = entry.text ?? '';
  const firstLine = content.split(/\r?\n/).find((line) => line.trim().length > 0)?.trim() ?? '快捷短语';
  const title = firstLine.length > 28 ? `${firstLine.slice(0, 28)}…` : firstLine;
  return { title, content };
}

export function upsertQuickPhrase(
  phrases: readonly QuickPhraseItem[],
  input: { phraseId?: string; title: string; content: string },
  nowIso = new Date().toISOString(),
): readonly QuickPhraseItem[] {
  const trimmedContent = input.content;
  const trimmedTitle = input.title.trim() || '未命名短语';
  const existing = input.phraseId
    ? phrases.find((p) => p.phraseId === input.phraseId)
    : undefined;

  const nextItem: QuickPhraseItem = existing
    ? {
        ...existing,
        title: trimmedTitle,
        content: trimmedContent,
        updatedAt: nowIso,
      }
    : {
        phraseId: input.phraseId || `phrase-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        title: trimmedTitle,
        content: trimmedContent,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

  const rest = phrases.filter((p) => p.phraseId !== nextItem.phraseId);
  return [nextItem, ...rest];
}

export function removeQuickPhrase(
  phrases: readonly QuickPhraseItem[],
  phraseId: string,
): readonly QuickPhraseItem[] {
  return phrases.filter((p) => p.phraseId !== phraseId);
}

export function computeClipboardContentHash(
  kind: ClipboardEntryKind,
  text?: string,
  imagePngBase64?: string,
): string {
  const raw = kind === 'text' ? (text ?? '') : (imagePngBase64 ?? '');
  if (!raw) return '';
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (let i = 0; i < raw.length; i += 1) {
    hash ^= BigInt(raw.charCodeAt(i));
    hash = BigInt.asUintN(64, hash * prime);
  }
  return `${kind}:${raw.length}:${hash.toString(16)}`;
}

export type ClipboardSyncLoopAction = 'ignore-empty' | 'ignore-hub-echo' | 'ignore-duplicate' | 'publish-to-hub';

export interface ClipboardIdempotentSyncRow {
  readonly hasContent: boolean;
  readonly matchesHubEcho: boolean | undefined;
  readonly matchesLastSynced: boolean | undefined;
  readonly action: ClipboardSyncLoopAction;
}

export interface ClipboardIdempotentSyncInput {
  readonly contentHash: string;
  readonly lastAppliedFromHubHash?: string | null;
  readonly lastSyncedHash?: string | null;
}

// @table:decisions module=clipboard_hub_chips object=ClipboardIdempotentSyncPolicy
export const CLIPBOARD_IDEMPOTENT_SYNC_TABLE: readonly ClipboardIdempotentSyncRow[] = Object.freeze([
  { hasContent: false, matchesHubEcho: undefined, matchesLastSynced: undefined, action: 'ignore-empty' },
  { hasContent: true, matchesHubEcho: true, matchesLastSynced: undefined, action: 'ignore-hub-echo' },
  { hasContent: true, matchesHubEcho: false, matchesLastSynced: true, action: 'ignore-duplicate' },
  { hasContent: true, matchesHubEcho: false, matchesLastSynced: false, action: 'publish-to-hub' },
]);

export const CLIPBOARD_IDEMPOTENT_SYNC_CHIP: CompositeChip<
  readonly ClipboardIdempotentSyncRow[],
  ClipboardIdempotentSyncInput,
  ClipboardSyncLoopAction
> = bindTypedChips('shared.clipboard_hub.idempotent_sync', 'clipboard_sync_input', 'clipboard_sync_action', [
  chip(
    'classify_clipboard_sync',
    'clipboard_sync_input',
    'classified_clipboard_sync',
    'Pure',
    (_table: readonly ClipboardIdempotentSyncRow[], input: ClipboardIdempotentSyncInput) => {
      const hash = input.contentHash.trim();
      return {
        hasContent: hash.length > 0,
        matchesHubEcho: hash.length > 0 && hash === (input.lastAppliedFromHubHash?.trim() || ''),
        matchesLastSynced: hash.length > 0 && hash === (input.lastSyncedHash?.trim() || ''),
      };
    },
  ),
  chip(
    'decide_clipboard_sync',
    'classified_clipboard_sync',
    'clipboard_sync_action',
    'Pure',
    (
      table: readonly ClipboardIdempotentSyncRow[],
      facts: { hasContent: boolean; matchesHubEcho: boolean; matchesLastSynced: boolean },
    ): ClipboardSyncLoopAction => l0TableDecide(table, facts, 'ordered').action,
  ),
]);

export function decideClipboardIdempotentSync(
  input: ClipboardIdempotentSyncInput,
): ClipboardSyncLoopAction {
  return CLIPBOARD_IDEMPOTENT_SYNC_CHIP.run(CLIPBOARD_IDEMPOTENT_SYNC_TABLE, input);
}
