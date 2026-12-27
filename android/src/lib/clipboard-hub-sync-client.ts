import {
  computeClipboardContentHash,
  decideClipboardIdempotentSync,
  normalizeQuickPhraseItems,
  upsertClipboardHistoryEntry,
  type ClipboardEntryKind,
  type ClipboardHistoryItem,
  type ClipboardSyncLoopAction,
  type QuickPhraseItem,
} from '@zterm/shared';
import { getBrowserStorage } from './browser-storage';
import type { Host } from './types';

let lastAppliedFromHubHash = '';
let lastSyncedToHubHash = '';

export function recordAppliedFromHubHash(hash: string): void {
  lastAppliedFromHubHash = hash.trim();
}

export function readAppliedFromHubHash(): string {
  return lastAppliedFromHubHash;
}

export function recordSyncedToHubHash(hash: string): void {
  lastSyncedToHubHash = hash.trim();
}

export function resetClipboardHubSyncStateForTests(): void {
  lastAppliedFromHubHash = '';
  lastSyncedToHubHash = '';
}

export function evaluateLocalClipboardSync(
  kind: ClipboardEntryKind,
  text?: string,
  imagePngBase64?: string,
): { action: ClipboardSyncLoopAction; contentHash: string } {
  const contentHash = computeClipboardContentHash(kind, text, imagePngBase64);
  const action = decideClipboardIdempotentSync({
    contentHash,
    lastAppliedFromHubHash,
    lastSyncedHash: lastSyncedToHubHash,
  });
  return { action, contentHash };
}

export function resolveClipboardHubBaseUrl(host: Host): string | null {
const port = host.bridgePort || 3333;
const candidate = host.tailscaleHost?.trim() || host.bridgeHost?.trim() || host.ipv4Host?.trim();
if ((!candidate)) return null;
if ((/^https?:\/\//i.test(candidate))) return candidate.replace(/\/+$/, '');
const normalizedHost = candidate.includes(':') && !candidate.startsWith('[')
    ? `[${candidate}]`
    : candidate;
return `http://${normalizedHost}:${port}`;
}

function buildAuthHeaders(host: Host): Record<string, string> {
  const headers: Record<string, string> = {
    accept: 'application/json',
  };
  const token = host.authToken?.trim();
    if ((token)) headers.authorization = `Bearer ${token}`;
  return headers;
}

export async function fetchClipboardHubItems(host: Host): Promise<ClipboardHistoryItem[]> {
const baseUrl = resolveClipboardHubBaseUrl(host);
return (!baseUrl || typeof fetch !== 'function') ? ([]) : (async () => {
const response = await fetch(`${baseUrl}/v1/clipboard-hub/items`, {
    method: 'GET',
    headers: buildAuthHeaders(host),
  });
if ((!response.ok)) throw new Error(`clipboard hub fetch failed: HTTP ${response.status}`);
return (async () => {
const data = (await response.json()) as { ok?: unknown; items?: unknown };
return Array.isArray(data?.items) ? (data.items as ClipboardHistoryItem[]) : [];
})();
})();
}

export async function publishClipboardHubItem(
  host: Host,
  payload: {
    kind: ClipboardEntryKind;
    text?: string;
    imagePngBase64?: string;
    sourceDevice: string;
    contentHash?: string;
  },
): Promise<ClipboardHistoryItem[]> {
const baseUrl = resolveClipboardHubBaseUrl(host);
return (!baseUrl || typeof fetch !== 'function') ? ([]) : (async () => {
const contentHash = payload.contentHash || computeClipboardContentHash(
    payload.kind,
    payload.text,
    payload.imagePngBase64,
  );
const response = await fetch(`${baseUrl}/v1/clipboard-hub/items`, {
    method: 'POST',
    headers: {
      ...buildAuthHeaders(host),
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      ...payload,
      contentHash,
    }),
  });
if ((!response.ok)) throw new Error(`clipboard hub publish failed: HTTP ${response.status}`);
return (async () => {
recordSyncedToHubHash(contentHash);
const data = (await response.json()) as { ok?: unknown; items?: unknown };
return Array.isArray(data?.items) ? (data.items as ClipboardHistoryItem[]) : [];
})();
})();
}

export async function deleteClipboardHubItem(
  host: Host,
  entryId: string,
): Promise<ClipboardHistoryItem[]> {
const baseUrl = resolveClipboardHubBaseUrl(host);
if ((!baseUrl || typeof fetch !== 'function')) return [];
return (async () => {
const response = await fetch(
    `${baseUrl}/v1/clipboard-hub/items/${encodeURIComponent(entryId)}`,
    {
      method: 'DELETE',
      headers: buildAuthHeaders(host),
    },
  );
if ((!response.ok)) throw new Error(`clipboard hub delete failed: HTTP ${response.status}`);
return (async () => {
const data = (await response.json()) as { ok?: unknown; items?: unknown };
return Array.isArray(data?.items) ? (data.items as ClipboardHistoryItem[]) : [];
})();
})();
}

export const LOCAL_CLIPBOARD_KEY = 'zterm:android:clipboard-history:v1';

export function readLocalClipboardStack(): ClipboardHistoryItem[] {
const storage = getBrowserStorage();
if ((!storage)) return [];
try {
    const raw = storage.getItem(LOCAL_CLIPBOARD_KEY);
    if ((!raw)) { return []; }
    const parsed = JSON.parse(raw!);
    return Array.isArray(parsed) ? (parsed as ClipboardHistoryItem[]) : [];
  } catch {
    return [];
  }
}

export function writeLocalClipboardStack(items: readonly ClipboardHistoryItem[]): void {
const storage = getBrowserStorage();
if ((!storage)) return undefined;
try {
    storage.setItem(LOCAL_CLIPBOARD_KEY, JSON.stringify(items));
  } catch {
    // ignore storage quota errors
  }
return undefined;
}

export function appendLocalClipboardStack(input: {
  kind: 'text' | 'image';
  text?: string;
  imagePngBase64?: string;
  sourceDevice?: string;
  contentHash?: string;
}): ClipboardHistoryItem[] {
if ((input.kind === 'text' && !input.text)) return readLocalClipboardStack();
if ((input.kind === 'image' && !input.imagePngBase64)) return readLocalClipboardStack();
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

async function requireOkResponse(
  response: { ok: boolean; status: number },
  label: string,
): Promise<void> {
  return response.ok
    ? undefined
    : Promise.reject(new Error(`${label} failed: HTTP ${response.status}`));
}

export async function fetchQuickPhrases(host: Host): Promise<QuickPhraseItem[]> {
  const baseUrl = resolveClipboardHubBaseUrl(host);
  return (!baseUrl || typeof fetch !== 'function')
    ? []
    : (async () => {
        const response = await fetch(`${baseUrl}/v1/quick-phrases`, {
          method: 'GET',
          headers: buildAuthHeaders(host),
        });
        await requireOkResponse(response, 'quick phrases fetch');
        const data = (await response.json()) as { ok?: unknown; phrases?: unknown };
        return normalizeQuickPhraseItems(data?.phrases);
      })();
}

export async function pushQuickPhrases(
  host: Host,
  phrases: readonly QuickPhraseItem[],
): Promise<QuickPhraseItem[]> {
  const baseUrl = resolveClipboardHubBaseUrl(host);
  return (!baseUrl || typeof fetch !== 'function')
    ? []
    : (async () => {
        const response = await fetch(`${baseUrl}/v1/quick-phrases`, {
          method: 'PUT',
          headers: {
            ...buildAuthHeaders(host),
            'content-type': 'application/json',
          },
          body: JSON.stringify({ phrases: normalizeQuickPhraseItems(phrases) }),
        });
        await requireOkResponse(response, 'quick phrases push');
        const data = (await response.json()) as { ok?: unknown; phrases?: unknown };
        return normalizeQuickPhraseItems(data?.phrases);
      })();
}
