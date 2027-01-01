// @policy-table
import { makeV3Chip } from '@zterm/shared/chips/v3-chip-wasm';
import { ATTACHMENT_BATCH_DOWNLOAD_ACTION_TABLE } from './image-viewer-touch-table.tables.generated';

const evalTouchGestures = makeV3Chip<Record<string, unknown>, Record<string, unknown>>(
  'rw_touch_gestures_eval',
);

function pickBool<T>(flag: boolean, whenTrue: T, whenFalse: T): T {
  const table: Record<'true' | 'false', T> = { true: whenTrue, false: whenFalse };
  return table[String(flag) as 'true' | 'false'];
}

function callBool<T>(flag: boolean, whenTrue: { (): T }, whenFalse: { (): T }): T {
  return pickBool(flag, whenTrue, whenFalse)();
}

export interface TouchPointClientLike {
  readonly clientX: number;
  readonly clientY: number;
}

export interface ImageViewerTouchSession {
  readonly mode: 'pinch' | 'pan' | null;
  readonly startDist: number;
  readonly startScale: number;
  readonly startX: number;
  readonly startY: number;
  readonly startPan: { readonly x: number; readonly y: number };
}

interface WireViewerSession {
  readonly mode: 'none' | 'pinch' | 'pan';
  readonly startDist: number;
  readonly startScale: number;
  readonly startX: number;
  readonly startY: number;
  readonly startPanX: number;
  readonly startPanY: number;
}

interface WireTouchPoint {
  readonly x: number;
  readonly y: number;
}

function pointToWire(pt: TouchPointClientLike): WireTouchPoint {
  return { x: pt.clientX, y: pt.clientY };
}

function toWirePoints(touches: ArrayLike<TouchPointClientLike>): WireTouchPoint[] {
  return Array.from(touches, pointToWire);
}

export function measureTwoFingerSpan(t0: TouchPointClientLike, t1: TouchPointClientLike): number {
  return evalTouchGestures({
    op: 'measure-span',
    t0: { x: t0.clientX, y: t0.clientY },
    t1: { x: t1.clientX, y: t1.clientY },
  }).span as number;
}

function pinchWhen(touches: ArrayLike<TouchPointClientLike>): boolean {
  return touches.length >= 2;
}

function pinchCreate(
  touches: ArrayLike<TouchPointClientLike>,
  scale: number,
  pan: { readonly x: number; readonly y: number },
): ImageViewerTouchSession {
  return {
    mode: 'pinch',
    startDist: measureTwoFingerSpan(touches[0]!, touches[1]!),
    startScale: scale,
    startX: (touches[0]!.clientX + touches[1]!.clientX) / 2,
    startY: (touches[0]!.clientY + touches[1]!.clientY) / 2,
    startPan: pan,
  };
}

function panWhen(touches: ArrayLike<TouchPointClientLike>, allowPan: boolean): boolean {
  return touches.length === 1 && allowPan;
}

function panCreate(
  touches: ArrayLike<TouchPointClientLike>,
  scale: number,
  pan: { readonly x: number; readonly y: number },
): ImageViewerTouchSession {
  return {
    mode: 'pan',
    startDist: 0,
    startScale: scale,
    startX: touches[0]!.clientX,
    startY: touches[0]!.clientY,
    startPan: pan,
  };
}

export const IMAGE_VIEWER_TOUCH_START_TABLE = Object.freeze([
  { mode: 'pinch' as const, when: pinchWhen, create: pinchCreate },
  { mode: 'pan' as const, when: panWhen, create: panCreate },
] as const);

export function resolveImageViewerTouchStart(
  touches: ArrayLike<TouchPointClientLike>,
  scale: number,
  pan: { readonly x: number; readonly y: number },
  allowSingleFingerPan = true,
): ImageViewerTouchSession | null {
  const session = evalTouchGestures({
    op: 'image-viewer-start',
    touches: toWirePoints(touches),
    scale,
    panX: pan.x,
    panY: pan.y,
    allowSingleFingerPan,
  }).session as WireViewerSession | null | undefined;
  return callBool<ImageViewerTouchSession | null>(
    Boolean(session && session.mode !== 'none'),
    function active() {
      const s = session!;
      return {
        mode: s.mode as 'pinch' | 'pan',
        startDist: s.startDist,
        startScale: s.startScale,
        startX: s.startX,
        startY: s.startY,
        startPan: { x: s.startPanX, y: s.startPanY },
      };
    },
    function none() { return null; },
  );
}

export type ImageViewerTouchMoveEffect =
  | { readonly kind: 'zoom'; readonly rawScale: number }
  | { readonly kind: 'pan'; readonly nextPan: { readonly x: number; readonly y: number }; readonly scale: number }
  | { readonly kind: 'none' };

function pinchMoveWhen(session: ImageViewerTouchSession, touches: ArrayLike<TouchPointClientLike>): boolean {
  return session.mode === 'pinch' && touches.length >= 2 && session.startDist > 0;
}

function pinchMoveCompute(session: ImageViewerTouchSession, touches: ArrayLike<TouchPointClientLike>): ImageViewerTouchMoveEffect {
  const dist = measureTwoFingerSpan(touches[0]!, touches[1]!);
  return pickBool<ImageViewerTouchMoveEffect>(
    dist > 0,
    { kind: 'zoom', rawScale: session.startScale * (dist / session.startDist) },
    { kind: 'none' },
  );
}

function panMoveWhen(
  session: ImageViewerTouchSession,
  touches: ArrayLike<TouchPointClientLike>,
  canPan: boolean,
): boolean {
  return session.mode === 'pan' && touches.length === 1 && canPan;
}

function panMoveCompute(session: ImageViewerTouchSession, touches: ArrayLike<TouchPointClientLike>): ImageViewerTouchMoveEffect {
  return {
    kind: 'pan',
    scale: session.startScale,
    nextPan: {
      x: session.startPan.x + (touches[0]!.clientX - session.startX),
      y: session.startPan.y + (touches[0]!.clientY - session.startY),
    },
  };
}

export const IMAGE_VIEWER_TOUCH_MOVE_TABLE = Object.freeze([
  { id: 'pinchZoom', when: pinchMoveWhen, compute: pinchMoveCompute },
  { id: 'singlePan', when: panMoveWhen, compute: panMoveCompute },
] as const);

export function resolveImageViewerTouchMove(
  session: ImageViewerTouchSession | null,
  touches: ArrayLike<TouchPointClientLike>,
  canPan: boolean,
): ImageViewerTouchMoveEffect {
  const wireSession = callBool<WireViewerSession | null>(
    Boolean(session && session.mode),
    function encode() {
      const s = session!;
      return {
        mode: s.mode as 'pinch' | 'pan',
        startDist: s.startDist,
        startScale: s.startScale,
        startX: s.startX,
        startY: s.startY,
        startPanX: s.startPan.x,
        startPanY: s.startPan.y,
      };
    },
    function none() { return null; },
  );
  const effect = evalTouchGestures({
    op: 'image-viewer-move',
    session: wireSession,
    touches: toWirePoints(touches),
    canPan,
  }).effect as { kind: 'none' } | { kind: 'zoom'; rawScale: number } | { kind: 'pan'; nextPanX: number; nextPanY: number; scale: number };
  const handlers: Record<'none' | 'zoom' | 'pan', { (): ImageViewerTouchMoveEffect }> = {
    none: function onNone() { return { kind: 'none' }; },
    zoom: function onZoom() {
      const z = effect as { kind: 'zoom'; rawScale: number };
      return { kind: 'zoom', rawScale: z.rawScale };
    },
    pan: function onPan() {
      const p = effect as { kind: 'pan'; nextPanX: number; nextPanY: number; scale: number };
      return { kind: 'pan', nextPan: { x: p.nextPanX, y: p.nextPanY }, scale: p.scale };
    },
  };
  return handlers[effect.kind]();
}

export type AttachmentBatchDownloadAction = 'saveReady' | 'fetchOriginal' | 'skip';

const BATCH_DOWNLOAD_MAP: Readonly<Record<string, AttachmentBatchDownloadAction>> = Object.freeze({
  'save-ready': 'saveReady',
  'fetch-original': 'fetchOriginal',
  skip: 'skip',
});

export function resolveAttachmentBatchDownloadAction(ctx: {
  readonly hasOriginalUrl: boolean;
  readonly canFetch: boolean;
}): AttachmentBatchDownloadAction {
  const action = evalTouchGestures({
    op: 'batch-download-action',
    hasOriginalUrl: ctx.hasOriginalUrl,
    canFetch: ctx.canFetch,
  }).action as string;
  return BATCH_DOWNLOAD_MAP[action]!;
}

export { ATTACHMENT_BATCH_DOWNLOAD_ACTION_TABLE };
