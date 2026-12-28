import {
  computeClipboardContentHash,
  type ClipboardHistoryItem,
} from '@zterm/shared';
import { getBrowserStorage } from './browser-storage';
import {
  appendLocalClipboardStack,
  publishClipboardHubItem,
  readLocalClipboardStack,
} from './clipboard-hub-sync-client';
import { getFloatingLiveSurface } from './floating-live-surface-registry';
import type { Host } from './types';

export const SHARED_CLIPBOARD_STORAGE_KEY = 'zterm:android:shared-clipboard:v1';

export type PanelCaptureKind = 'stream' | 'tui';

export type PanelScreenshotSource =
  | 'live-video'
  | 'live-canvas'
  | 'tui-canvas'
  | 'tui-dom'
  | 'host-screencapture';

export interface PanelScreenshotCaptureContext {
  readonly panelKind: PanelCaptureKind;
  readonly paneKey?: string | null;
  readonly paneElement?: HTMLElement | null;
  readonly drawable?: HTMLVideoElement | HTMLCanvasElement | null;
  readonly requestHostScreenshot?: () => Promise<string | null>;
}

export interface PanelScreenshotClipboardOptions extends PanelScreenshotCaptureContext {
  readonly hubHost?: Host | null;
  readonly sourceDevice?: string;
}

export interface PanelScreenshotClipboardResult {
  readonly ok: boolean;
  readonly source: PanelScreenshotSource | null;
  readonly contentHash: string;
  readonly toastMessage: string;
  readonly localClipboardWritten: boolean;
  readonly hubPublished: boolean;
  readonly imagePngBase64?: string;
  readonly error?: string;
}

type CaptureCandidate = {
  readonly source: PanelScreenshotSource;
  readonly base64: string;
};

type CaptureStep = {
  readonly id: PanelScreenshotSource;
  readonly run: (ctx: PanelScreenshotCaptureContext) => Promise<string | null> | string | null;
};

export interface PanelCaptureStrategyRow {
  readonly panelKind: PanelCaptureKind;
  readonly steps: readonly CaptureStep[];
}

function stripPngDataUrlPrefix(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed ? /^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/s.exec(trimmed) : null;
  return trimmed ? (match ? match[1]! : trimmed).trim() : '';
}

function isUsableVideo(node: Element | null | undefined): node is HTMLVideoElement {
  return (
    typeof HTMLVideoElement !== 'undefined'
    && node instanceof HTMLVideoElement
    && node.readyState >= 2
    && node.videoWidth > 0
    && node.videoHeight > 0
  );
}

function isUsableCanvas(node: Element | null | undefined): node is HTMLCanvasElement {
  return (
    typeof HTMLCanvasElement !== 'undefined'
    && node instanceof HTMLCanvasElement
    && node.width > 0
    && node.height > 0
    && node.style.opacity !== '0'
  );
}

function canvasToPngBase64(canvas: HTMLCanvasElement): string | null {
  try {
    return stripPngDataUrlPrefix(canvas.toDataURL('image/png')) || null;
  } catch {
    return null;
  }
}

function videoToPngBase64(video: HTMLVideoElement): string | null {
  try {
    const canRender = typeof document !== 'undefined' && isUsableVideo(video);
    const canvas = canRender ? document.createElement('canvas') : null;
    const ctx = canvas
      ? ((canvas.width = video.videoWidth), (canvas.height = video.videoHeight), canvas.getContext('2d'))
      : null;
    return canvas && ctx
      ? (ctx.drawImage(video, 0, 0, canvas.width, canvas.height), canvasToPngBase64(canvas))
      : null;
  } catch {
    return null;
  }
}

function drawableToPngBase64(drawable: HTMLVideoElement | HTMLCanvasElement): string | null {
  return typeof HTMLCanvasElement !== 'undefined' && drawable instanceof HTMLCanvasElement
    ? canvasToPngBase64(drawable)
    : isUsableVideo(drawable)
      ? videoToPngBase64(drawable)
      : null;
}

function resolveRegisteredDrawable(ctx: PanelScreenshotCaptureContext): HTMLVideoElement | HTMLCanvasElement | null {
  return ctx.paneKey ? getFloatingLiveSurface(ctx.paneKey)?.getDrawable() ?? null : null;
}

function captureStreamLiveVideo(ctx: PanelScreenshotCaptureContext): string | null {
  const registered = resolveRegisteredDrawable(ctx);
  const queried = ctx.paneElement?.querySelector('[data-testid="remote-window-video"]') ?? null;
  const video = [ctx.drawable, registered, queried].find(isUsableVideo) ?? null;
  return video ? drawableToPngBase64(video) : null;
}

function captureStreamLiveCanvas(ctx: PanelScreenshotCaptureContext): string | null {
  const registered = resolveRegisteredDrawable(ctx);
  const candidates: Array<Element | null | undefined> = [
    ctx.drawable,
    registered,
    ctx.paneElement?.querySelector('[data-testid="remote-window-focus-display-canvas"]'),
    ctx.paneElement?.querySelector('canvas[data-preview-canvas="true"]'),
    ctx.paneElement?.querySelector('canvas'),
  ];
  const valid = candidates.find(isUsableCanvas) ?? null;
  return valid ? drawableToPngBase64(valid) : null;
}

function compositeCanvasesToPng(canvases: readonly HTMLCanvasElement[]): string | null {
  try {
    const base = canvases[0]!;
    const out = document.createElement('canvas');
    out.width = base.width;
    out.height = base.height;
    const outCtx = out.getContext('2d');
    return outCtx
      ? (canvases.forEach((canvas) => outCtx.drawImage(canvas, 0, 0, out.width, out.height)), canvasToPngBase64(out))
      : null;
  } catch {
    return drawableToPngBase64(canvases[0]!);
  }
}

function captureTuiCanvas(ctx: PanelScreenshotCaptureContext): string | null {
  const queried = ctx.paneElement && typeof document !== 'undefined'
    ? Array.from(ctx.paneElement.querySelectorAll('canvas')).filter(isUsableCanvas)
    : [];
  return isUsableCanvas(ctx.drawable)
    ? drawableToPngBase64(ctx.drawable)
    : queried.length === 0
      ? null
      : queried.length === 1
        ? drawableToPngBase64(queried[0]!)
        : compositeCanvasesToPng(queried);
}

function renderLinesToPngBase64(lines: readonly string[]): string | null {
  try {
    const maxChars = Math.max(20, ...lines.map((line) => line.length));
    const fontSize = 13;
    const lineHeight = 18;
    const padX = 12;
    const padY = 10;
    const canvas = document.createElement('canvas');
    canvas.width = Math.min(1600, Math.max(320, Math.ceil(maxChars * 7.8 + padX * 2)));
    canvas.height = Math.min(1200, Math.max(120, lines.length * lineHeight + padY * 2));
    const c2d = canvas.getContext('2d');
    return c2d
      ? (
          (c2d.fillStyle = '#0d0f11'),
          c2d.fillRect(0, 0, canvas.width, canvas.height),
          (c2d.fillStyle = '#eceef0'),
          (c2d.font = `${fontSize}px Menlo, Consolas, monospace`),
          (c2d.textBaseline = 'top'),
          lines.forEach((line, idx) => c2d.fillText(line, padX, padY + idx * lineHeight)),
          canvasToPngBase64(canvas)
        )
      : null;
  } catch {
    return null;
  }
}

function captureTuiDomFallback(ctx: PanelScreenshotCaptureContext): string | null {
  const root = typeof document !== 'undefined' ? ctx.paneElement : null;
  const textNode = root ? (root.querySelector('.xterm-rows, [data-testid="terminal-rows"], pre') ?? root) : null;
  const text = (textNode?.textContent ?? '').replace(/\r\n/g, '\n').trimEnd();
  return text ? renderLinesToPngBase64(text.split('\n').slice(-48)) : null;
}

async function captureHostScreencapture(ctx: PanelScreenshotCaptureContext): Promise<string | null> {
  try {
    const raw = ctx.requestHostScreenshot ? await ctx.requestHostScreenshot() : null;
    return raw ? (stripPngDataUrlPrefix(raw) || null) : null;
  } catch {
    return null;
  }
}

export const PANEL_CAPTURE_STRATEGY_TABLE: Readonly<Record<PanelCaptureKind, readonly CaptureStep[]>> =
  Object.freeze({
    stream: Object.freeze([
      Object.freeze({ id: 'live-video' as const, run: captureStreamLiveVideo }),
      Object.freeze({ id: 'live-canvas' as const, run: captureStreamLiveCanvas }),
      Object.freeze({ id: 'host-screencapture' as const, run: captureHostScreencapture }),
    ]),
    tui: Object.freeze([
      Object.freeze({ id: 'tui-canvas' as const, run: captureTuiCanvas }),
      Object.freeze({ id: 'tui-dom' as const, run: captureTuiDomFallback }),
      Object.freeze({ id: 'host-screencapture' as const, run: captureHostScreencapture }),
    ]),
  });

export function selectPanelCaptureStrategy(panelKind: PanelCaptureKind): readonly CaptureStep[] {
  return PANEL_CAPTURE_STRATEGY_TABLE[panelKind];
}

function base64ToPngBytes(base64: string): Uint8Array {
  const binary = atob(stripPngDataUrlPrefix(base64));
  return Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
}

export function clipboardImageBase64ToFile(
  imagePngBase64: string,
  fileNameHint?: string,
): File {
  const bytes = base64ToPngBytes(imagePngBase64);
  const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'image/png' });
  const name = (fileNameHint?.trim() || `clipboard-screenshot-${Date.now()}.png`).replace(/[^\w.-]+/g, '-');
  return new File([blob], name.endsWith('.png') ? name : `${name}.png`, { type: 'image/png' });
}

async function tryWritePngToLocalClipboard(imagePngBase64: string): Promise<boolean> {
  const supported =
    typeof navigator !== 'undefined'
    && typeof navigator.clipboard?.write === 'function'
    && typeof ClipboardItem !== 'undefined';
  try {
    const blob = supported
      ? new Blob([base64ToPngBytes(imagePngBase64).buffer as ArrayBuffer], { type: 'image/png' })
      : null;
    await (blob ? navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]) : Promise.resolve());
    return supported;
  } catch {
    return false;
  }
}

function readSharedClipboardStackCache(): ClipboardHistoryItem[] {
  const storage = getBrowserStorage();
  try {
    const raw = storage?.getItem(SHARED_CLIPBOARD_STORAGE_KEY) ?? null;
    const parsed = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed) ? (parsed as ClipboardHistoryItem[]) : [];
  } catch {
    return [];
  }
}

function writeSharedClipboardStackCache(items: readonly ClipboardHistoryItem[]): void {
  const storage = getBrowserStorage();
  try {
    storage?.setItem(SHARED_CLIPBOARD_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // ignore storage quota errors
  }
}

function executeCapturePipeline(
  ctx: PanelScreenshotCaptureContext,
): Promise<CaptureCandidate | null> {
  return selectPanelCaptureStrategy(ctx.panelKind).reduce<Promise<CaptureCandidate | null>>(
    async (accPromise, step) => {
      const existing = await accPromise;
      const base64 = existing ? null : await step.run(ctx);
      return existing ?? (base64 ? { source: step.id, base64 } : null);
    },
    Promise.resolve(null),
  );
}

async function tryPublishToClipboardHub(
  hubHost: Host | null | undefined,
  imagePngBase64: string,
  sourceDevice: string,
  contentHash: string,
): Promise<boolean> {
  try {
    const remoteItems = hubHost
      ? await publishClipboardHubItem(hubHost, {
          kind: 'image',
          imagePngBase64,
          sourceDevice,
          contentHash,
        })
      : null;
    const hasItems = Boolean(remoteItems && remoteItems.length > 0);
    hasItems && writeSharedClipboardStackCache(remoteItems!);
    return Boolean(hubHost);
  } catch {
    return false;
  }
}

export async function capturePanelScreenshotToGlobalClipboard(
  options: PanelScreenshotClipboardOptions,
): Promise<PanelScreenshotClipboardResult> {
  const captured = await executeCapturePipeline(options);
  const contentHash = captured ? computeClipboardContentHash('image', undefined, captured.base64) : '';
  const sourceDevice = options.sourceDevice?.trim() || 'Android';
  const localClipboardWritten = captured ? await tryWritePngToLocalClipboard(captured.base64) : false;
  captured && appendLocalClipboardStack({
    kind: 'image',
    imagePngBase64: captured.base64,
    contentHash,
    sourceDevice,
  });
  const hubPublished = captured
    ? await tryPublishToClipboardHub(options.hubHost, captured.base64, sourceDevice, contentHash)
    : false;
  return captured
    ? {
        ok: true,
        source: captured.source,
        contentHash,
        toastMessage: '已截屏并复制到全局剪贴板',
        localClipboardWritten,
        hubPublished,
        imagePngBase64: captured.base64,
      }
    : {
        ok: false,
        source: null,
        contentHash: '',
        toastMessage: '截屏失败：当前面板暂无可捕获画面',
        localClipboardWritten: false,
        hubPublished: false,
        error: 'no-capturable-surface',
      };
}

function readMergedGlobalClipboardItems(): ClipboardHistoryItem[] {
  return [...readLocalClipboardStack(), ...readSharedClipboardStackCache()].sort(
    (a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0),
  );
}

function isUsableImageEntry(item: ClipboardHistoryItem | undefined): item is ClipboardHistoryItem {
  return Boolean(item && item.kind === 'image' && item.imagePngBase64?.trim());
}

export function resolveLatestGlobalClipboardImage(options?: {
  readonly requireNewestOverall?: boolean;
}): ClipboardHistoryItem | null {
  const merged = readMergedGlobalClipboardItems();
  const candidate = options?.requireNewestOverall
    ? merged[0]
    : merged.find(isUsableImageEntry);
  return isUsableImageEntry(candidate) ? candidate : null;
}

export type GlobalClipboardPasteTargetKind = 'tui' | 'remote-window';

export type GlobalClipboardPastePlan =
  | {
      readonly kind: 'paste-image';
      readonly targetKind: GlobalClipboardPasteTargetKind;
      readonly item: ClipboardHistoryItem;
      readonly file: File;
    }
  | {
      readonly kind: 'passthrough';
    };

export function resolveGlobalClipboardPastePlan(
  targetKind: GlobalClipboardPasteTargetKind,
): GlobalClipboardPastePlan {
  const latestImage = resolveLatestGlobalClipboardImage({ requireNewestOverall: true });
  const shortHash = (latestImage?.contentHash || 'shot').slice(0, 8);
  return latestImage?.imagePngBase64
    ? {
        kind: 'paste-image',
        targetKind,
        item: latestImage,
        file: clipboardImageBase64ToFile(latestImage.imagePngBase64, `screenshot-${shortHash}.png`),
      }
    : { kind: 'passthrough' };
}

export function isPasteImageShortcutEvent(event: KeyboardEvent): boolean {
  const isChord = (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'v';
  const target = event.target instanceof Element ? event.target : null;
  const blockedEditable = Boolean(
    target
    && target.closest('input, textarea, [contenteditable="true"]')
    && !target.classList.contains('xterm-helper-textarea'),
  );
  return isChord && !blockedEditable;
}

export function bindGlobalClipboardImagePasteListener(
  target: EventTarget,
  resolveAndDispatch: (event: KeyboardEvent) => boolean,
): () => void {
  const onKeyDown = (event: Event) => {
    const keyEvent = event as KeyboardEvent;
    const handled = isPasteImageShortcutEvent(keyEvent) && resolveAndDispatch(keyEvent);
    handled && (keyEvent.preventDefault(), keyEvent.stopPropagation());
  };
  target.addEventListener('keydown', onKeyDown, true);
  return () => target.removeEventListener('keydown', onKeyDown, true);
}

export function buildAtlasStreamPrimaryTargetIds(
  members: readonly { readonly paneId: string; readonly targetRef: string }[] | undefined,
  mainPaneIds: readonly string[],
  fallbackTargetRef: string,
): string[] {
  const memberList = members ?? [];
  const primaryRefs = mainPaneIds
    .map((mainId) => memberList.find((member) => member.paneId === mainId)?.targetRef)
    .filter((ref): ref is string => Boolean(ref));
  return members ? [...new Set([...primaryRefs, fallbackTargetRef])] : [fallbackTargetRef];
}
