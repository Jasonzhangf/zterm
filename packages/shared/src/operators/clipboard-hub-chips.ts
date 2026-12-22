// @policy-table
import type { CompositeChip } from '../fsm/chips.js';
import { evalNetworkWasm } from '../remote-window/zterm-network-wasm.js';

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

export const CLIPBOARD_FILTER_CHIP = {
  run(
    _table: readonly ClipboardFilterRow[],
    facts: ClipboardFilterInput,
  ): boolean {
    return evalNetworkWasm<ClipboardFilterInput, { include: boolean }>(
      'hub_clipboard_filter',
      { filterMode: facts.filterMode, entryKind: facts.entryKind },
    ).include;
  },
} as CompositeChip<readonly ClipboardFilterRow[], ClipboardFilterInput, boolean>;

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
  const deduped = entries.filter((existing) => (
    existing.entryId === incoming.entryId
      ? false
      : existing.kind !== incoming.kind
        ? true
        : incoming.kind === 'text'
          ? existing.text !== incoming.text
          : existing.imagePngBase64 !== incoming.imagePngBase64
  ));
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
  return raw ? (() => {
    let hash = 0xcbf29ce484222325n;
    const prime = 0x100000001b3n;
    for (let i = 0; i < raw.length; i += 1) {
      hash ^= BigInt(raw.charCodeAt(i));
      hash = BigInt.asUintN(64, hash * prime);
    }
    return `${kind}:${raw.length}:${hash.toString(16)}`;
  })() : '';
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

export const CLIPBOARD_IDEMPOTENT_SYNC_CHIP = {
  run(
    _table: readonly ClipboardIdempotentSyncRow[],
    input: ClipboardIdempotentSyncInput,
  ): ClipboardSyncLoopAction {
    return evalNetworkWasm<
      {
        contentHash: string;
        lastAppliedFromHubHash: string | null;
        lastSyncedHash: string | null;
      },
      { action: ClipboardSyncLoopAction }
    >('hub_clipboard_idempotent_sync', {
      contentHash: input.contentHash,
      lastAppliedFromHubHash: input.lastAppliedFromHubHash ?? null,
      lastSyncedHash: input.lastSyncedHash ?? null,
    }).action;
  },
} as CompositeChip<
  readonly ClipboardIdempotentSyncRow[],
  ClipboardIdempotentSyncInput,
  ClipboardSyncLoopAction
>;

export function decideClipboardIdempotentSync(
  input: ClipboardIdempotentSyncInput,
): ClipboardSyncLoopAction {
  return CLIPBOARD_IDEMPOTENT_SYNC_CHIP.run(CLIPBOARD_IDEMPOTENT_SYNC_TABLE, input);
}
