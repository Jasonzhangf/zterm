import { bindTypedChips, chip, type CompositeChip } from '../fsm/chips.js';
import { decideRow } from '../fsm/table-engine.js';

export type ClipboardEntryKind = 'text' | 'image';
export type ClipboardFilterMode = 'mixed-chronological' | 'text-only' | 'images-only';

export interface ClipboardHistoryItem {
  readonly entryId: string;
  readonly kind: ClipboardEntryKind;
  readonly text?: string;
  readonly imagePngBase64?: string;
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
      decideRow(
        table,
        (row) =>
          row.filterMode === facts.filterMode &&
          (row.entryKind === undefined || row.entryKind === facts.entryKind),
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
