import { decideWorkspaceStateFactUnique } from '@zterm/shared/workspace/workspace-policy-wasm';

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

export function measureTwoFingerSpan(t0: TouchPointClientLike, t1: TouchPointClientLike): number {
  return Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
}

export const IMAGE_VIEWER_TOUCH_START_TABLE = Object.freeze([
  {
    mode: 'pinch' as const,
    when: (touches: ArrayLike<TouchPointClientLike>) => touches.length >= 2,
    create: (
      touches: ArrayLike<TouchPointClientLike>,
      scale: number,
      pan: { readonly x: number; readonly y: number },
    ): ImageViewerTouchSession => ({
      mode: 'pinch',
      startDist: measureTwoFingerSpan(touches[0]!, touches[1]!),
      startScale: scale,
      startX: (touches[0]!.clientX + touches[1]!.clientX) / 2,
      startY: (touches[0]!.clientY + touches[1]!.clientY) / 2,
      startPan: pan,
    }),
  },
  {
    mode: 'pan' as const,
    when: (touches: ArrayLike<TouchPointClientLike>, allowPan: boolean) => touches.length === 1 && allowPan,
    create: (
      touches: ArrayLike<TouchPointClientLike>,
      scale: number,
      pan: { readonly x: number; readonly y: number },
    ): ImageViewerTouchSession => ({
      mode: 'pan',
      startDist: 0,
      startScale: scale,
      startX: touches[0]!.clientX,
      startY: touches[0]!.clientY,
      startPan: pan,
    }),
  },
] as const);

export function resolveImageViewerTouchStart(
  touches: ArrayLike<TouchPointClientLike>,
  scale: number,
  pan: { readonly x: number; readonly y: number },
  allowSingleFingerPan = true,
): ImageViewerTouchSession | null {
  for (const row of IMAGE_VIEWER_TOUCH_START_TABLE) {
    if (row.when(touches, allowSingleFingerPan)) {
      return row.create(touches, scale, pan);
    }
  }
  return null;
}

export type ImageViewerTouchMoveEffect =
  | { readonly kind: 'zoom'; readonly rawScale: number }
  | { readonly kind: 'pan'; readonly nextPan: { readonly x: number; readonly y: number }; readonly scale: number }
  | { readonly kind: 'none' };

export const IMAGE_VIEWER_TOUCH_MOVE_TABLE = Object.freeze([
  {
    id: 'pinchZoom',
    when: (session: ImageViewerTouchSession, touches: ArrayLike<TouchPointClientLike>) =>
      session.mode === 'pinch' && touches.length >= 2 && session.startDist > 0,
    compute: (session: ImageViewerTouchSession, touches: ArrayLike<TouchPointClientLike>): ImageViewerTouchMoveEffect => {
      const dist = measureTwoFingerSpan(touches[0]!, touches[1]!);
      return dist > 0
        ? { kind: 'zoom', rawScale: session.startScale * (dist / session.startDist) }
        : { kind: 'none' };
    },
  },
  {
    id: 'singlePan',
    when: (session: ImageViewerTouchSession, touches: ArrayLike<TouchPointClientLike>, canPan: boolean) =>
      session.mode === 'pan' && touches.length === 1 && canPan,
    compute: (session: ImageViewerTouchSession, touches: ArrayLike<TouchPointClientLike>): ImageViewerTouchMoveEffect => ({
      kind: 'pan',
      scale: session.startScale,
      nextPan: {
        x: session.startPan.x + (touches[0]!.clientX - session.startX),
        y: session.startPan.y + (touches[0]!.clientY - session.startY),
      },
    }),
  },
] as const);

export function resolveImageViewerTouchMove(
  session: ImageViewerTouchSession | null,
  touches: ArrayLike<TouchPointClientLike>,
  canPan: boolean,
): ImageViewerTouchMoveEffect {
  if (!session) return { kind: 'none' };
  for (const row of IMAGE_VIEWER_TOUCH_MOVE_TABLE) {
    if (row.when(session, touches, canPan)) {
      return row.compute(session, touches);
    }
  }
  return { kind: 'none' };
}

export type AttachmentBatchDownloadAction = 'saveReady' | 'fetchOriginal' | 'skip';

// @table:decisions object=AttachmentBatchDownloadPolicy module=image-viewer-touch-table
export const ATTACHMENT_BATCH_DOWNLOAD_ACTION_TABLE = Object.freeze([
  { state: 'selected', fact: 'hasOriginalUrl', op: 'saveReady' },
  { state: 'selected', fact: 'canFetchOriginal', op: 'fetchOriginal' },
  { state: 'selected', fact: 'unavailable', op: 'skip' },
] as const);

export function resolveAttachmentBatchDownloadAction(ctx: {
  readonly hasOriginalUrl: boolean;
  readonly canFetch: boolean;
}): AttachmentBatchDownloadAction {
  const facts = {
    hasOriginalUrl: ctx.hasOriginalUrl,
    canFetchOriginal: !ctx.hasOriginalUrl && ctx.canFetch,
    unavailable: !ctx.hasOriginalUrl && !ctx.canFetch,
  };
  return decideWorkspaceStateFactUnique(ATTACHMENT_BATCH_DOWNLOAD_ACTION_TABLE, 'selected', facts).op;
}
