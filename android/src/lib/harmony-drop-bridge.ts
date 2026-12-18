import { createTypedSignalChannel, decideRow } from '@zterm/shared';

export type HarmonyDropItem =
  | {
      readonly kind: 'text';
      readonly text: string;
    }
  | {
      readonly kind: 'image' | 'file';
      readonly id: string;
      readonly url: string;
      readonly name: string;
      readonly mimeType: string;
      readonly size: number;
    };

export interface ResolvedSuperHubDropItem {
  readonly id: string;
  readonly kind: 'text' | 'image' | 'file';
  readonly label: string;
  readonly text?: string;
  readonly file?: File;
  readonly previewUrl?: string;
  readonly mimeType: string;
  readonly size: number;
}

export type SuperHubDropRouteChoice = 'direct-remote' | 'file-hub' | 'cancel';
export type SuperHubDropRouteOutcome = 'dispatch-remote-paste' | 'stage-file-hub' | 'cancel';

// @table:decisions object=FileTransferSession module=harmony_drop_bridge
const SUPERHUB_DROP_ROUTE_RULES = [
  { hasActiveRemoteWindow: true, choice: 'direct-remote', outcome: 'dispatch-remote-paste' },
  { hasActiveRemoteWindow: false, choice: 'direct-remote', outcome: 'stage-file-hub' },
  { hasActiveRemoteWindow: null, choice: 'file-hub', outcome: 'stage-file-hub' },
  { hasActiveRemoteWindow: null, choice: 'cancel', outcome: 'cancel' },
] as const;

export function decideSuperHubDropRoute(
  hasActiveRemoteWindow: boolean,
  choice: SuperHubDropRouteChoice,
): SuperHubDropRouteOutcome {
  return decideRow(
    SUPERHUB_DROP_ROUTE_RULES,
    (row) =>
      row.choice === choice
      && (row.hasActiveRemoteWindow === null || row.hasActiveRemoteWindow === hasActiveRemoteWindow),
  ).outcome;
}

interface NativeDropBridge {
  release?: (id: string) => void;
  consumePending?: () => string;
}

type HarmonyWindow = Window & {
  ZTermHarmonyDrop?: {
    onDrop: (rawJson: string) => void;
  };
  ZTermHarmonyDropBridge?: NativeDropBridge;
};

export const harmonyDropSignalChannel = createTypedSignalChannel<HarmonyDropItem[]>();
export const remoteWindowDirectDropChannel = createTypedSignalChannel<ResolvedSuperHubDropItem[]>();
export const openFileHubSignalChannel = createTypedSignalChannel<
  { stagedItems?: ResolvedSuperHubDropItem[]; initialText?: string } | undefined
>();

let activeRemoteWindowDropTargets = 0;

export function registerActiveRemoteWindowDropTarget(): () => void {
  activeRemoteWindowDropTargets += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeRemoteWindowDropTargets = Math.max(0, activeRemoteWindowDropTargets - 1);
  };
}

export function hasActiveRemoteWindowDropTarget(): boolean {
  return activeRemoteWindowDropTargets > 0;
}

function normalizeDropItems(rawJson: string): HarmonyDropItem[] {
  if (typeof rawJson !== 'string' || !rawJson.trim()) {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) {
    return [];
  }
  const items: HarmonyDropItem[] = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    if (item.kind === 'text' && typeof item.text === 'string' && item.text.length > 0) {
      items.push({ kind: 'text', text: item.text });
      continue;
    }
    if (
      (item.kind === 'image' || item.kind === 'file')
      && typeof item.id === 'string'
      && item.id.length > 0
      && typeof item.url === 'string'
      && item.url.length > 0
    ) {
      items.push({
        kind: item.kind,
        id: item.id,
        url: item.url,
        name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : `${item.kind}-${item.id}`,
        mimeType: typeof item.mimeType === 'string' && item.mimeType.trim()
          ? item.mimeType.trim()
          : (item.kind === 'image' ? 'image/png' : 'application/octet-stream'),
        size: typeof item.size === 'number' && Number.isFinite(item.size) && item.size >= 0 ? item.size : 0,
      });
    }
  }
  return items;
}

export function publishHarmonyDropPayload(rawJson: string): HarmonyDropItem[] {
  const items = normalizeDropItems(rawJson);
  if (items.length > 0) {
    harmonyDropSignalChannel.publish(items);
  }
  return items;
}

export function installHarmonyDropBridge(): void {
  if (typeof window === 'undefined') {
    return;
  }
  const hw = window as HarmonyWindow;
  hw.ZTermHarmonyDrop = {
    onDrop: (rawJson: string) => {
      publishHarmonyDropPayload(rawJson);
    },
  };
  try {
    const pending = hw.ZTermHarmonyDropBridge?.consumePending?.();
    if (typeof pending === 'string' && pending.length > 0) {
      publishHarmonyDropPayload(pending);
    }
  } catch {
    // Native drop bridge unavailable on non-Harmony platforms.
  }
}

export async function fetchHarmonyDropFile(
  item: Extract<HarmonyDropItem, { kind: 'image' | 'file' }>,
): Promise<File> {
  const hw = typeof window !== 'undefined' ? (window as HarmonyWindow) : undefined;
  try {
    const res = await fetch(item.url);
    if (!res.ok) {
      throw new Error(`读取中转站内容失败 (HTTP ${res.status})`);
    }
    const blob = await res.blob();
    const mimeType = item.mimeType || blob.type || (item.kind === 'image' ? 'image/png' : 'application/octet-stream');
    return new File([blob], item.name, { type: mimeType });
  } finally {
    try {
      hw?.ZTermHarmonyDropBridge?.release?.(item.id);
    } catch {
      // Ignore native buffer cleanup failures.
    }
  }
}

export async function resolveHarmonyDropItems(
  items: readonly HarmonyDropItem[],
): Promise<ResolvedSuperHubDropItem[]> {
  const resolved: ResolvedSuperHubDropItem[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const entry = items[i];
    const id = `superhub-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`;
    if (entry.kind === 'text') {
      resolved.push({
        id,
        kind: 'text',
        label: entry.text,
        text: entry.text,
        mimeType: 'text/plain;charset=utf-8',
        size: new TextEncoder().encode(entry.text).length,
      });
      continue;
    }
    const file = await fetchHarmonyDropFile(entry);
    const previewUrl = entry.kind === 'image' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
      ? URL.createObjectURL(file)
      : undefined;
    resolved.push({
      id,
      kind: entry.kind,
      label: file.name,
      file,
      previewUrl,
      mimeType: file.type || entry.mimeType,
      size: file.size || entry.size,
    });
  }
  return resolved;
}

export function dropItemToUploadFile(item: ResolvedSuperHubDropItem): File {
  if (item.file) {
    return item.file;
  }
  const text = item.text ?? item.label ?? '';
  return new File([text], `clip-${Date.now()}.txt`, { type: 'text/plain;charset=utf-8' });
}
