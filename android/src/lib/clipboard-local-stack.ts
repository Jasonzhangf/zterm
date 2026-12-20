import {
  computeClipboardContentHash,
  upsertClipboardHistoryEntry,
  type ClipboardHistoryItem,
} from '@zterm/shared';
import { getBrowserStorage } from './browser-storage';

export const LOCAL_CLIPBOARD_KEY = 'zterm:android:clipboard-history:v1';

export function readLocalClipboardStack(): ClipboardHistoryItem[] {
  const storage = getBrowserStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(LOCAL_CLIPBOARD_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ClipboardHistoryItem[]) : [];
  } catch {
    return [];
  }
}

export function writeLocalClipboardStack(items: readonly ClipboardHistoryItem[]): void {
  const storage = getBrowserStorage();
  if (!storage) return;
  try {
    storage.setItem(LOCAL_CLIPBOARD_KEY, JSON.stringify(items));
  } catch {
    // ignore storage quota errors
  }
}

export function appendLocalClipboardStack(input: {
  kind: 'text' | 'image';
  text?: string;
  imagePngBase64?: string;
  sourceDevice?: string;
  contentHash?: string;
}): ClipboardHistoryItem[] {
  if (input.kind === 'text' && !input.text) return readLocalClipboardStack();
  if (input.kind === 'image' && !input.imagePngBase64) return readLocalClipboardStack();
  const nowMs = Date.now();
  const contentHash = input.contentHash || computeClipboardContentHash(input.kind, input.text, input.imagePngBase64);
  const current = readLocalClipboardStack();
  const next = [
    ...upsertClipboardHistoryEntry(current, {
      entryId: `clip-${nowMs.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      kind: input.kind,
      text: input.text,
      imagePngBase64: input.imagePngBase64,
      contentHash,
      sourceDevice: input.sourceDevice || '本机',
      createdAt: new Date(nowMs).toISOString(),
      updatedAtMs: nowMs,
    }),
  ];
  writeLocalClipboardStack(next);
  return next;
}

export function clearLocalClipboardStack(): ClipboardHistoryItem[] {
  writeLocalClipboardStack([]);
  return [];
}
