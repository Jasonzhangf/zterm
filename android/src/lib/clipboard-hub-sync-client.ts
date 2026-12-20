import {
  computeClipboardContentHash,
  decideClipboardIdempotentSync,
  type ClipboardEntryKind,
  type ClipboardHistoryItem,
  type ClipboardSyncLoopAction,
} from '@zterm/shared';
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
  if (!candidate) return null;
  if (/^https?:\/\//i.test(candidate)) {
    return candidate.replace(/\/+$/, '');
  }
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
  if (token) {
    headers.authorization = `Bearer ${token}`;
  }
  return headers;
}

export async function fetchClipboardHubItems(host: Host): Promise<ClipboardHistoryItem[]> {
  const baseUrl = resolveClipboardHubBaseUrl(host);
  if (!baseUrl || typeof fetch !== 'function') return [];
  const response = await fetch(`${baseUrl}/v1/clipboard-hub/items`, {
    method: 'GET',
    headers: buildAuthHeaders(host),
  });
  if (!response.ok) {
    throw new Error(`clipboard hub fetch failed: HTTP ${response.status}`);
  }
  const data = (await response.json()) as { ok?: unknown; items?: unknown };
  return Array.isArray(data?.items) ? (data.items as ClipboardHistoryItem[]) : [];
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
  if (!baseUrl || typeof fetch !== 'function') return [];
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
  if (!response.ok) {
    throw new Error(`clipboard hub publish failed: HTTP ${response.status}`);
  }
  recordSyncedToHubHash(contentHash);
  const data = (await response.json()) as { ok?: unknown; items?: unknown };
  return Array.isArray(data?.items) ? (data.items as ClipboardHistoryItem[]) : [];
}

export async function deleteClipboardHubItem(
  host: Host,
  entryId: string,
): Promise<ClipboardHistoryItem[]> {
  const baseUrl = resolveClipboardHubBaseUrl(host);
  if (!baseUrl || typeof fetch !== 'function') return [];
  const response = await fetch(
    `${baseUrl}/v1/clipboard-hub/items/${encodeURIComponent(entryId)}`,
    {
      method: 'DELETE',
      headers: buildAuthHeaders(host),
    },
  );
  if (!response.ok) {
    throw new Error(`clipboard hub delete failed: HTTP ${response.status}`);
  }
  const data = (await response.json()) as { ok?: unknown; items?: unknown };
  return Array.isArray(data?.items) ? (data.items as ClipboardHistoryItem[]) : [];
}
