// @policy-table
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
  readonly shortcutCode?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly updatedAtMs: number;
  readonly deleted?: boolean;
}

export const QUICK_PHRASE_TOMBSTONE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const QUICK_PHRASE_MAX_ITEMS = 500;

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

export function createQuickPhraseDraftFromClipboard(
  entry: ClipboardHistoryItem,
): { title: string; content: string } {
  const content = entry.text ?? '';
  const firstLine = content.split(/\r?\n/).find((line) => line.trim().length > 0)?.trim() ?? '快捷短语';
  const title = firstLine.length > 28 ? `${firstLine.slice(0, 28)}…` : firstLine;
  return { title, content };
}

function quickPhraseIsoToMs(iso: unknown): number {
  const parsed = typeof iso === 'string' ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

function quickPhraseWithoutDeleted(phrase: QuickPhraseItem): QuickPhraseItem {
  const { deleted: _dropped, ...visible } = phrase;
  return visible;
}

/**
 * Backward-compatible normalization for persisted quick phrases written before
 * `updatedAtMs` / `shortcutCode` / `deleted` existed. Never throws; malformed
 * entries without a usable `phraseId` are dropped.
 */
export function normalizeQuickPhraseItems(rawItems: unknown): QuickPhraseItem[] {
  return (Array.isArray(rawItems) ? rawItems : [])
    .filter((raw): raw is Record<string, unknown> => typeof raw === 'object' && raw !== null)
    .map((raw) => {
      const phraseId = typeof raw.phraseId === 'string' ? raw.phraseId.trim() : '';
      const epoch = new Date(0).toISOString();
      const createdAt = typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt : epoch;
      const updatedAt = typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : createdAt;
      const updatedAtMs = typeof raw.updatedAtMs === 'number' && Number.isFinite(raw.updatedAtMs) && raw.updatedAtMs > 0
        ? Math.floor(raw.updatedAtMs)
        : (quickPhraseIsoToMs(updatedAt) || quickPhraseIsoToMs(createdAt));
      const shortcutCode = typeof raw.shortcutCode === 'string' ? raw.shortcutCode.trim() : '';
      return {
        phraseId,
        title: typeof raw.title === 'string' ? raw.title : '',
        content: typeof raw.content === 'string' ? raw.content : '',
        ...(shortcutCode ? { shortcutCode } : {}),
        createdAt,
        updatedAt,
        updatedAtMs,
        ...(raw.deleted === true ? { deleted: true } : {}),
      };
    })
    .filter((item) => item.phraseId.length > 0);
}

export function visibleQuickPhrases(phrases: readonly QuickPhraseItem[]): QuickPhraseItem[] {
  return phrases.filter((phrase) => !phrase.deleted);
}

export function pruneQuickPhraseTombstones(
  phrases: readonly QuickPhraseItem[],
  nowMs: number,
  retentionMs = QUICK_PHRASE_TOMBSTONE_RETENTION_MS,
): QuickPhraseItem[] {
  return phrases.filter((phrase) => !(phrase.deleted && nowMs - phrase.updatedAtMs > retentionMs));
}

function quickPhraseTieBreak(a: QuickPhraseItem, b: QuickPhraseItem): number {
  return a.updatedAt.localeCompare(b.updatedAt)
    || a.title.localeCompare(b.title)
    || a.content.localeCompare(b.content);
}

export function quickPhraseIsNewer(candidate: QuickPhraseItem, current: QuickPhraseItem): boolean {
  return candidate.updatedAtMs !== current.updatedAtMs
    ? candidate.updatedAtMs > current.updatedAtMs
    : quickPhraseTieBreak(candidate, current) > 0;
}

/**
 * LWW merge by `phraseId` + `updatedAtMs` (deterministic tie-break so merge is
 * commutative and idempotent across devices). Tombstones participate so a
 * stale replica can never resurrect a deleted phrase.
 */
export function mergeQuickPhrases(
  local: readonly QuickPhraseItem[],
  incoming: readonly QuickPhraseItem[],
  maxItems = QUICK_PHRASE_MAX_ITEMS,
): QuickPhraseItem[] {
  const byId = new Map<string, QuickPhraseItem>();
  [...local, ...incoming].forEach((phrase) => {
    const current = byId.get(phrase.phraseId);
    byId.set(phrase.phraseId, !current || quickPhraseIsNewer(phrase, current) ? phrase : current);
  });
  return Array.from(byId.values())
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.phraseId.localeCompare(b.phraseId))
    .slice(0, maxItems);
}

export interface QuickPhraseUpsertInput {
  readonly phraseId?: string;
  readonly title: string;
  readonly content: string;
  readonly shortcutCode?: string;
}

export function upsertQuickPhrase(
  phrases: readonly QuickPhraseItem[],
  input: QuickPhraseUpsertInput,
  nowIso = new Date().toISOString(),
): readonly QuickPhraseItem[] {
  const normalized = normalizeQuickPhraseItems(phrases);
  const trimmedContent = input.content;
  const trimmedTitle = input.title.trim() || '未命名短语';
  const shortcutCode = input.shortcutCode?.trim();
  const existing = input.phraseId
    ? normalized.find((p) => p.phraseId === input.phraseId)
    : undefined;
  const updatedAtMs = Math.max(quickPhraseIsoToMs(nowIso) || Date.now(), (existing?.updatedAtMs ?? 0) + 1);

  const nextItem: QuickPhraseItem = existing
    ? {
        ...quickPhraseWithoutDeleted(existing),
        title: trimmedTitle,
        content: trimmedContent,
        ...(shortcutCode ? { shortcutCode } : {}),
        updatedAt: nowIso,
        updatedAtMs,
      }
    : {
        phraseId: input.phraseId || `phrase-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        title: trimmedTitle,
        content: trimmedContent,
        ...(shortcutCode ? { shortcutCode } : {}),
        createdAt: nowIso,
        updatedAt: nowIso,
        updatedAtMs,
      };

  const rest = normalized.filter((p) => p.phraseId !== nextItem.phraseId);
  return [nextItem, ...rest].sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.phraseId.localeCompare(b.phraseId));
}

/**
 * Soft-delete by writing a tombstone instead of dropping the record, so other
 * replicas converge on deletion through LWW merge.
 */
export function removeQuickPhrase(
  phrases: readonly QuickPhraseItem[],
  phraseId: string,
  nowIso = new Date().toISOString(),
): readonly QuickPhraseItem[] {
  const normalized = normalizeQuickPhraseItems(phrases);
  const nowMs = quickPhraseIsoToMs(nowIso) || Date.now();
  return normalized.map((phrase) => (
    phrase.phraseId === phraseId
      ? {
          ...phrase,
          deleted: true,
          updatedAt: nowIso,
          updatedAtMs: Math.max(nowMs, phrase.updatedAtMs + 1),
        }
      : phrase
  ));
}

function hashClipboardRaw(kind: ClipboardEntryKind, raw: string): string {
  const prime = 0x100000001b3n;
  const hash = Array.from(raw).reduce(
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
