import { SUPERHUB_DROP_ROUTE_RULES } from './harmony-drop-bridge.tables.generated';
// @policy-table
import { createTypedSignalChannel, decideExternalDropOutcome } from '@zterm/shared';
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';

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

export type SuperHubDropRouteChoice = 'open-remote' | 'paste-path-remote' | 'send-hub' | 'direct-remote' | 'file-hub' | 'cancel';
export type SuperHubDropRouteOutcome =
  | 'upload-and-open-remote'
  | 'upload-and-paste-path'
  | 'open-hub-target-picker'
  | 'dispatch-remote-paste'
  | 'stage-file-hub'
  | 'cancel';


export function decideSuperHubDropRoute(
  hasActiveRemoteWindow: boolean,
  choice: SuperHubDropRouteChoice,
): SuperHubDropRouteOutcome {
  return (
    choice === 'open-remote'
    || choice === 'paste-path-remote'
    || choice === 'send-hub'
    || choice === 'cancel'
  )
    ? decideExternalDropOutcome(hasActiveRemoteWindow, choice)
    : decideWorkspaceExact(SUPERHUB_DROP_ROUTE_RULES, {
        hasActiveRemoteWindow,
        choice,
      }).outcome;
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
    released ? undefined : (() => {
      released = true;
      activeRemoteWindowDropTargets = Math.max(0, activeRemoteWindowDropTargets - 1);
    })();
  };
}

export function hasActiveRemoteWindowDropTarget(): boolean {
  return activeRemoteWindowDropTargets > 0;
}

function normalizeDropItems(rawJson: string): HarmonyDropItem[] {
  return (typeof rawJson !== 'string' || !rawJson.trim()) ? [] : (() => {
    const parsed: unknown = (() => {
      try {
        return JSON.parse(rawJson);
      } catch {
        return null;
      }
    })();
    return Array.isArray(parsed) ? parsed.flatMap((entry): HarmonyDropItem[] => {
      const item = entry && typeof entry === 'object'
        ? entry as Record<string, unknown>
        : null;
      const textItem: HarmonyDropItem[] = item
        && item.kind === 'text'
        && typeof item.text === 'string'
        && item.text.length > 0
        ? [{ kind: 'text', text: item.text }]
        : [];
      const mediaItem: HarmonyDropItem[] = item
        && (item.kind === 'image' || item.kind === 'file')
        && typeof item.id === 'string'
        && item.id.length > 0
        && typeof item.url === 'string'
        && item.url.length > 0
        ? [{
            kind: item.kind,
            id: item.id,
            url: item.url,
            name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : `${item.kind}-${item.id}`,
            mimeType: typeof item.mimeType === 'string' && item.mimeType.trim()
              ? item.mimeType.trim()
              : (item.kind === 'image' ? 'image/png' : 'application/octet-stream'),
            size: typeof item.size === 'number' && Number.isFinite(item.size) && item.size >= 0 ? item.size : 0,
          }]
        : [];
      return [...textItem, ...mediaItem];
    }) : [];
  })();
}

export function publishHarmonyDropPayload(rawJson: string): HarmonyDropItem[] {
  const items = normalizeDropItems(rawJson);
  items.length > 0 ? harmonyDropSignalChannel.publish(items) : undefined;
  return items;
}

export function installHarmonyDropBridge(): void {
  typeof window === 'undefined' ? undefined : (() => {
    const hw = window as HarmonyWindow;
    hw.ZTermHarmonyDrop = {
      onDrop: (rawJson: string) => {
        publishHarmonyDropPayload(rawJson);
      },
    };
    try {
      const pending = hw.ZTermHarmonyDropBridge?.consumePending?.();
      typeof pending === 'string' && pending.length > 0
        ? publishHarmonyDropPayload(pending)
        : undefined;
    } catch {
      // Native drop bridge unavailable on non-Harmony platforms.
    }
  })();
}

function failDropFetch(status: number): never {
  throw new Error(`读取中转站内容失败 (HTTP ${status})`);
}

export async function fetchHarmonyDropFile(
  item: Extract<HarmonyDropItem, { kind: 'image' | 'file' }>,
): Promise<File> {
  const hw = typeof window !== 'undefined' ? (window as HarmonyWindow) : undefined;
  try {
    const res = await fetch(item.url);
    void (!res.ok && failDropFetch(res.status));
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
    const resolvedItem: ResolvedSuperHubDropItem = entry.kind === 'text'
      ? {
          id,
          kind: 'text',
          label: entry.text,
          text: entry.text,
          mimeType: 'text/plain;charset=utf-8',
          size: new TextEncoder().encode(entry.text).length,
        }
      : await (async () => {
          const file = await fetchHarmonyDropFile(entry);
          const previewUrl = entry.kind === 'image' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
            ? URL.createObjectURL(file)
            : undefined;
          return {
            id,
            kind: entry.kind,
            label: file.name,
            file,
            previewUrl,
            mimeType: file.type || entry.mimeType,
            size: file.size || entry.size,
          };
        })();
    resolved.push(resolvedItem);
  }
  return resolved;
}

export function dropItemToUploadFile(item: ResolvedSuperHubDropItem): File {
  const text = item.text ?? item.label ?? '';
  return item.file ?? new File([text], `clip-${Date.now()}.txt`, { type: 'text/plain;charset=utf-8' });
}

export function resolveHtml5DroppedFiles(dataTransfer: DataTransfer | null | undefined): ResolvedSuperHubDropItem[] {
  const files = Array.from(dataTransfer?.files ?? []);
  return files.map((file, idx) => {
    const isImage = file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|heic|heif)$/i.test(file.name);
    const previewUrl = isImage && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
      ? URL.createObjectURL(file)
      : undefined;
    return {
      id: `html5-drop-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
      kind: isImage ? 'image' : 'file',
      label: file.name,
      file,
      previewUrl,
      mimeType: file.type || (isImage ? 'image/png' : 'application/octet-stream'),
      size: file.size,
    };
  });
}

export { SUPERHUB_DROP_ROUTE_RULES };
