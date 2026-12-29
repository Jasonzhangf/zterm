// @policy-table
import { evalNetworkWasm } from '../remote-window/zterm-network-wasm.js';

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


export const CLIPBOARD_FILTER_CHIP = {
  run(facts: ClipboardFilterInput): boolean {
    return evalNetworkWasm<ClipboardFilterInput, { include: boolean }>(
      'hub_clipboard_filter',
      { filterMode: facts.filterMode, entryKind: facts.entryKind },
    ).include;
  },
};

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
      CLIPBOARD_FILTER_CHIP.run({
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

function hashClipboardRaw(kind: ClipboardEntryKind, raw: string): string {
  const prime = 0x100000001b3n;
  // Clipboard peers hash UTF-16 code units, including both halves of surrogate pairs.
  const hash = raw.split('').reduce(
    (acc, ch) => BigInt.asUintN(64, (acc ^ BigInt(ch.charCodeAt(0))) * prime),
    0xcbf29ce484222325n,
  );
  return kind + ':' + String(raw.length) + ':' + hash.toString(16);
}

export function computeClipboardContentHash(
  kind: ClipboardEntryKind,
  text?: string,
  imagePngBase64?: string,
): string {
  const raw = kind === 'text' ? (text ?? '') : (imagePngBase64 ?? '');
  return raw ? hashClipboardRaw(kind, raw) : '';
}

export type ClipboardSyncLoopAction = 'ignore-empty' | 'ignore-hub-echo' | 'ignore-duplicate' | 'publish-to-hub';


export interface ClipboardIdempotentSyncInput {
  readonly contentHash: string;
  readonly lastAppliedFromHubHash?: string | null;
  readonly lastSyncedHash?: string | null;
}


export const CLIPBOARD_IDEMPOTENT_SYNC_CHIP = {
  run(input: ClipboardIdempotentSyncInput): ClipboardSyncLoopAction {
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
};

export function decideClipboardIdempotentSync(
  input: ClipboardIdempotentSyncInput,
): ClipboardSyncLoopAction {
  return CLIPBOARD_IDEMPOTENT_SYNC_CHIP.run(input);
}
