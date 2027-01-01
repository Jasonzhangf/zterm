// @policy-table
import { makeV3Chip } from '../chips/v3-chip-wasm.js';

export * from './clipboard-hub-quick-phrases.js';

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

export interface ClipboardFilterInput {
  readonly filterMode: ClipboardFilterMode;
  readonly entryKind: ClipboardEntryKind;
}

const evalPreviewRailChip = makeV3Chip<
  Record<string, unknown>,
  Record<string, unknown>
>('preview_rail_eval');

export const CLIPBOARD_FILTER_CHIP = {
  run(facts: ClipboardFilterInput): boolean {
    const out = evalPreviewRailChip({
      op: 'clipboard-filter',
      filterMode: facts.filterMode,
      entryKind: facts.entryKind,
    }) as { include: boolean };
    return out.include;
  },
};

export const CLIPBOARD_FILTER_LABELS: Readonly<Record<ClipboardFilterMode, string>> = Object.freeze({
  'mixed-chronological': '混合按时间',
  'text-only': '仅文本（无图片）',
  'images-only': '仅图片',
});

function compareByUpdatedAtDesc(a: ClipboardHistoryItem, b: ClipboardHistoryItem): number {
  return b.updatedAtMs - a.updatedAtMs;
}

export function filterAndSortClipboardEntries(
  entries: readonly ClipboardHistoryItem[],
  filterMode: ClipboardFilterMode,
): readonly ClipboardHistoryItem[] {
  function pushIncluded(acc: ClipboardHistoryItem[], entry: ClipboardHistoryItem): ClipboardHistoryItem[] {
    CLIPBOARD_FILTER_CHIP.run({ filterMode, entryKind: entry.kind }) && acc.push(entry);
    return acc;
  }
  return entries.reduce(pushIncluded, []).sort(compareByUpdatedAtDesc);
}

function isSameClipboardPayload(existing: ClipboardHistoryItem, incoming: ClipboardHistoryItem): boolean {
  const byKind: Readonly<Record<ClipboardEntryKind, boolean>> = {
    text: existing.text === incoming.text,
    image: existing.imagePngBase64 === incoming.imagePngBase64,
  };
  return existing.kind === incoming.kind && byKind[incoming.kind];
}

export function upsertClipboardHistoryEntry(
  entries: readonly ClipboardHistoryItem[],
  incoming: ClipboardHistoryItem,
  maxItems = 100,
): readonly ClipboardHistoryItem[] {
  function pushUnique(acc: ClipboardHistoryItem[], existing: ClipboardHistoryItem): ClipboardHistoryItem[] {
    const drop = existing.entryId === incoming.entryId || isSameClipboardPayload(existing, incoming);
    (!drop) && acc.push(existing);
    return acc;
  }
  return [incoming, ...entries.reduce(pushUnique, [])].slice(0, maxItems);
}

export function computeClipboardContentHash(
  kind: ClipboardEntryKind,
  text?: string,
  imagePngBase64?: string,
): string {
  const out = evalPreviewRailChip({
    op: 'clipboard-hash',
    entryKind: kind,
    text: text ?? '',
    imagePngBase64: imagePngBase64 ?? '',
  }) as { hash: string };
  return out.hash;
}

export type ClipboardSyncLoopAction = 'ignore-empty' | 'ignore-hub-echo' | 'ignore-duplicate' | 'publish-to-hub';

export interface ClipboardIdempotentSyncInput {
  readonly contentHash: string;
  readonly lastAppliedFromHubHash?: string | null;
  readonly lastSyncedHash?: string | null;
}

export const CLIPBOARD_IDEMPOTENT_SYNC_CHIP = {
  run(input: ClipboardIdempotentSyncInput): ClipboardSyncLoopAction {
    return (evalPreviewRailChip({
      ...input,
      op: 'clipboard-idempotent-sync',
      lastAppliedFromHubHash: input.lastAppliedFromHubHash ?? null,
      lastSyncedHash: input.lastSyncedHash ?? null,
    }) as { action: ClipboardSyncLoopAction }).action;
  },
};

export function decideClipboardIdempotentSync(
  input: ClipboardIdempotentSyncInput,
): ClipboardSyncLoopAction {
  return CLIPBOARD_IDEMPOTENT_SYNC_CHIP.run(input);
}
