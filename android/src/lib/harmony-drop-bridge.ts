// @policy-table
import { createTypedSignalChannel } from '@zterm/shared';
import { makeV3Chip } from '@zterm/shared/chips/v3-chip-wasm';
import { SUPERHUB_DROP_ROUTE_RULES } from './harmony-drop-bridge.tables.generated';

const evalSuperHubDrop = makeV3Chip<Record<string, unknown>, Record<string, unknown>>(
  'superhub_drop_eval',
);

function pickBool<T>(flag: boolean, whenTrue: T, whenFalse: T): T {
  const table: Record<'true' | 'false', T> = { true: whenTrue, false: whenFalse };
  return table[String(flag) as 'true' | 'false'];
}

function callBool<T>(flag: boolean, whenTrue: { (): T }, whenFalse: { (): T }): T {
  return pickBool(flag, whenTrue, whenFalse)();
}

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
  readonly cachePath?: string;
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
  return evalSuperHubDrop({
    op: 'route',
    hasActiveRemoteWindow,
    choice,
  }).outcome as SuperHubDropRouteOutcome;
}

interface NativeDropBridge {
  release?: { (id: string): void };
  consumePending?: { (): string };
}

type HarmonyWindow = Window & {
  ZTermHarmonyDrop?: {
    onDrop: { (rawJson: string): void };
  };
  ZTermHarmonyDropBridge?: NativeDropBridge;
};

export const harmonyDropSignalChannel = createTypedSignalChannel<HarmonyDropItem[]>();
export const remoteWindowDirectDropChannel = createTypedSignalChannel<ResolvedSuperHubDropItem[]>();
export const openFileHubSignalChannel = createTypedSignalChannel<
  { stagedItems?: ResolvedSuperHubDropItem[]; initialText?: string } | undefined
>();

let activeRemoteWindowDropTargets = 0;

export function registerActiveRemoteWindowDropTarget(): { (): void } {
  activeRemoteWindowDropTargets += 1;
  let released = false;
  return function releaseTarget() {
    callBool(
      released,
      function alreadyReleased() {},
      function releaseNow() {
        released = true;
        activeRemoteWindowDropTargets = Math.max(0, activeRemoteWindowDropTargets - 1);
      },
    );
  };
}

export function hasActiveRemoteWindowDropTarget(): boolean {
  return activeRemoteWindowDropTargets > 0;
}

function asOptionalStr(value: unknown): string | null {
  return pickBool(typeof value === 'string', value as string, null);
}

function asOptionalNum(value: unknown): number | null {
  return pickBool(typeof value === 'number' && Number.isFinite(value), value as number, null);
}

function normalizeDropItems(rawJson: string): HarmonyDropItem[] {
  return callBool(
    typeof rawJson !== 'string' || !rawJson.trim(),
    function empty() { return [] as HarmonyDropItem[]; },
    function parsePayload() {
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(rawJson);
      } catch {
        parsed = null;
      }
      return callBool(
        Array.isArray(parsed),
        function parseArray() {
          const list = parsed as unknown[];
          const rawItems: Array<Record<string, unknown>> = [];
          function collect(index: number): void {
            callBool(
              index >= list.length,
              function done() {},
              function step() {
                const entry = list[index];
                callBool(
                  Boolean(entry && typeof entry === 'object'),
                  function addObj() {
                    const obj = entry as Record<string, unknown>;
                    rawItems.push({
                      kind: asOptionalStr(obj.kind) ?? '',
                      text: asOptionalStr(obj.text),
                      id: asOptionalStr(obj.id),
                      url: asOptionalStr(obj.url),
                      name: asOptionalStr(obj.name),
                      mimeType: asOptionalStr(obj.mimeType),
                      size: asOptionalNum(obj.size),
                    });
                  },
                  function skipObj() {},
                );
                collect(index + 1);
              },
            );
          }
          collect(0);
          return evalSuperHubDrop({ op: 'parse-items', items: rawItems }).items as HarmonyDropItem[];
        },
        function notArray() { return [] as HarmonyDropItem[]; },
      );
    },
  );
}

export function publishHarmonyDropPayload(rawJson: string): HarmonyDropItem[] {
  const items = normalizeDropItems(rawJson);
  callBool(
    items.length > 0,
    function emit() { harmonyDropSignalChannel.publish(items); },
    function skip() {},
  );
  return items;
}

function onNativeDrop(rawJson: string): void {
  publishHarmonyDropPayload(rawJson);
}

export function installHarmonyDropBridge(): void {
  callBool(
    typeof window === 'undefined',
    function noWindow() {},
    function bindBridge() {
      const hw = window as HarmonyWindow;
      hw.ZTermHarmonyDrop = { onDrop: onNativeDrop };
      try {
        const pending = hw.ZTermHarmonyDropBridge?.consumePending?.();
        callBool(
          typeof pending === 'string' && pending.length > 0,
          function emitPending() { publishHarmonyDropPayload(pending as string); },
          function skipPending() {},
        );
      } catch {
        // Native drop bridge unavailable on non-Harmony platforms.
      }
    },
  );
}

function failDropFetch(status: number): never {
  throw new Error(`读取中转站内容失败 (HTTP ${status})`);
}

function createPreviewUrlIfImage(isImage: boolean, file: File): string | undefined {
  return callBool<string | undefined>(
    isImage && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function',
    function makeUrl() { return URL.createObjectURL(file); },
    function noUrl() { return undefined; },
  );
}

export async function fetchHarmonyDropFile(
  item: Extract<HarmonyDropItem, { kind: 'image' | 'file' }>,
): Promise<File> {
  const hw = callBool<HarmonyWindow | undefined>(
    typeof window !== 'undefined',
    function readWin() { return window as HarmonyWindow; },
    function noWin() { return undefined; },
  );
  try {
    const res = await fetch(item.url);
    void (!res.ok && failDropFetch(res.status));
    const blob = await res.blob();
    const defaultMime = pickBool(item.kind === 'image', 'image/png', 'application/octet-stream');
    const mimeType = item.mimeType || blob.type || defaultMime;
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
  async function step(index: number): Promise<ResolvedSuperHubDropItem[]> {
    return callBool(
      index >= items.length,
      async function done() { return resolved; },
      async function next() {
        const entry = items[index]!;
        const id = `superhub-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 6)}`;
        const resolvedItem = await callBool<Promise<ResolvedSuperHubDropItem>>(
          entry.kind === 'text',
          async function asText() {
            const t = entry as Extract<HarmonyDropItem, { kind: 'text' }>;
            return {
              id,
              kind: 'text',
              label: t.text,
              text: t.text,
              mimeType: 'text/plain;charset=utf-8',
              size: new TextEncoder().encode(t.text).length,
            };
          },
          async function asMedia() {
            const m = entry as Extract<HarmonyDropItem, { kind: 'image' | 'file' }>;
            const file = await fetchHarmonyDropFile(m);
            return {
              id,
              kind: m.kind,
              label: file.name,
              file,
              previewUrl: createPreviewUrlIfImage(m.kind === 'image', file),
              mimeType: file.type || m.mimeType,
              size: file.size || m.size,
            };
          },
        );
        resolved.push(resolvedItem);
        return step(index + 1);
      },
    );
  }
  return step(0);
}

export function dropItemToUploadFile(item: ResolvedSuperHubDropItem): File {
  const text = item.text ?? item.label ?? '';
  return callBool(
    Boolean(item.file),
    function existing() { return item.file!; },
    function textFile() { return new File([text], `clip-${Date.now()}.txt`, { type: 'text/plain;charset=utf-8' }); },
  );
}

export function resolveHtml5DroppedFiles(dataTransfer: DataTransfer | null | undefined): ResolvedSuperHubDropItem[] {
  const files = Array.from(dataTransfer?.files ?? []);
  const out: ResolvedSuperHubDropItem[] = [];
  function step(index: number): ResolvedSuperHubDropItem[] {
    return callBool(
      index >= files.length,
      function done() { return out; },
      function next() {
        const file = files[index]!;
        const isImage = Boolean(evalSuperHubDrop({
          op: 'is-image-file',
          mimeType: file.type,
          fileName: file.name,
        }).isImage);
        const kind = pickBool<'image' | 'file'>(isImage, 'image', 'file');
        const defaultMime = pickBool(isImage, 'image/png', 'application/octet-stream');
        out.push({
          id: `html5-drop-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 6)}`,
          kind,
          label: file.name,
          file,
          previewUrl: createPreviewUrlIfImage(isImage, file),
          mimeType: file.type || defaultMime,
          size: file.size,
        });
        return step(index + 1);
      },
    );
  }
  return step(0);
}

export { SUPERHUB_DROP_ROUTE_RULES };
