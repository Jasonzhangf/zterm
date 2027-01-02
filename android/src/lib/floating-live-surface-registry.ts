import type { RefObject } from 'react';
import {
  buildMediaSourceKey,
  globalDecodedFrameSourceHub,
  globalMediaDecoderPool,
  resolveDecodedCropRect,
  type DecodedCropRect,
  type DecodedFrameSourceHub,
  type DecodedPixelSlotRect,
  type MediaDecoderPoolAttachOptions,
  type MediaDecoderPoolDetachOptions,
  type MediaDecoderPoolHandle,
} from '@zterm/shared';

export interface DecodedOverlayCompositeLayout {
  readonly windows: readonly {
    readonly windowId: string;
    readonly offsetX: number;
    readonly offsetY: number;
    readonly width: number;
    readonly height: number;
  }[];
  readonly canvasWidth: number;
  readonly canvasHeight: number;
}

export interface FloatingLiveSurfaceSessionContext {
  readonly sessionId: string;
  readonly streamId: string;
  readonly targetId: string;
  readonly pasteShortcut?: 'cmd+v' | 'ctrl+v';
}

export interface FloatingLiveSurfaceProvider {
  readonly getDrawable: () => HTMLVideoElement | HTMLCanvasElement | null;
  readonly getSourceAspect?: () => number | null;
  readonly getSessionContext: () => FloatingLiveSurfaceSessionContext | null;
}

export interface PublishDecodedOverlaySourcesOptions {
  readonly hub?: DecodedFrameSourceHub;
  readonly hostKey: string;
  readonly streamId: string | null;
  readonly targetId: string | null;
  readonly sessionId: string | null | undefined;
  readonly pasteShortcut?: 'cmd+v' | 'ctrl+v';
  readonly videoElementRef: RefObject<HTMLVideoElement | null>;
  readonly canvasLayout?: DecodedOverlayCompositeLayout | null;
  readonly subscribeDecodedFrame?: (callback: () => void) => () => void;
}

const floatingLiveSurfaceRegistry = new Map<string, FloatingLiveSurfaceProvider>();
const floatingLiveSurfaceListeners = new Map<string, Set<() => void>>();

function notifyFloatingLiveSurfaceListeners(paneKey: string): void {
  const listeners = floatingLiveSurfaceListeners.get(paneKey);
  if (!listeners) {
    return;
  }
  listeners.forEach((listener) => {
    listener();
  });
}

function makeHubSurfaceProvider(
  paneKey: string,
  hub: DecodedFrameSourceHub,
): FloatingLiveSurfaceProvider {
  return {
    getDrawable: () => hub.readFrameView(paneKey)?.drawable ?? null,
    getSourceAspect: () => hub.readFrameView(paneKey)?.aspect ?? null,
    getSessionContext: () => {
      const meta = hub.readSessionMeta(paneKey);
      return meta
        ? {
            sessionId: meta.sessionId,
            streamId: meta.streamId,
            targetId: meta.targetId,
            ...(meta.pasteShortcut ? { pasteShortcut: meta.pasteShortcut } : {}),
          }
        : null;
    },
  };
}

export function registerFloatingLiveSurface(
  paneKey: string,
  provider: FloatingLiveSurfaceProvider,
): () => void {
  floatingLiveSurfaceRegistry.set(paneKey, provider);
  notifyFloatingLiveSurfaceListeners(paneKey);
  return () => {
    const current = floatingLiveSurfaceRegistry.get(paneKey);
    if (current === provider) {
      floatingLiveSurfaceRegistry.delete(paneKey);
      notifyFloatingLiveSurfaceListeners(paneKey);
    }
  };
}

export function bindPaneAliasToDecodedSource(
  paneKey: string,
  canonicalSourceKey: string,
  fallbackProvider?: FloatingLiveSurfaceProvider,
  hub: DecodedFrameSourceHub = globalDecodedFrameSourceHub,
): () => void {
  const unalias = hub.publishAlias(paneKey, canonicalSourceKey);
  const unregisterFallback = fallbackProvider
    ? registerFloatingLiveSurface(paneKey, fallbackProvider)
    : () => undefined;
  notifyFloatingLiveSurfaceListeners(paneKey);
  return () => {
    unregisterFallback();
    unalias();
    notifyFloatingLiveSurfaceListeners(paneKey);
  };
}

function makeSlotCropResolver(
  slotRect: DecodedPixelSlotRect | null,
  canvasWidth: number,
  canvasHeight: number,
): (drawableW: number, drawableH: number) => DecodedCropRect {
  return (drawableW: number, drawableH: number) =>
    resolveDecodedCropRect(drawableW, drawableH, slotRect, canvasWidth, canvasHeight);
}

export function publishDecodedOverlaySources(
  options: PublishDecodedOverlaySourcesOptions,
): () => void {
  const {
    hub = globalDecodedFrameSourceHub,
    hostKey,
    streamId,
    targetId,
    sessionId,
    pasteShortcut,
    videoElementRef,
    canvasLayout,
    subscribeDecodedFrame,
  } = options;

  const trimmedHost = hostKey.trim();
  const trimmedStream = streamId?.trim() ?? '';
  const trimmedTarget = targetId?.trim() ?? '';
  if (!trimmedHost || !trimmedStream || !trimmedTarget) {
    return () => undefined;
  }

  const cleanups: Array<() => void> = [];
  const publishedKeys: string[] = [];
  const getDrawable = () => videoElementRef.current;

  const windows = canvasLayout?.windows ?? [];
  if (windows.length > 0 && canvasLayout) {
    for (const slot of windows) {
      const slotTargetId = slot.windowId?.trim();
      if (!slotTargetId) {
        continue;
      }
      const sourceKey = buildMediaSourceKey(trimmedHost, slotTargetId);
      const getCropRect = makeSlotCropResolver(
        {
          offsetX: slot.offsetX,
          offsetY: slot.offsetY,
          width: slot.width,
          height: slot.height,
        },
        canvasLayout.canvasWidth,
        canvasLayout.canvasHeight,
      );
      const getSessionMeta = sessionId
        ? () => ({
            sessionId,
            streamId: trimmedStream,
            targetId: slotTargetId,
            ...(pasteShortcut ? { pasteShortcut } : {}),
          })
        : undefined;
      publishedKeys.push(sourceKey);
      cleanups.push(
        hub.publishSource(sourceKey, {
          streamId: trimmedStream,
          targetId: slotTargetId,
          getDrawable,
          getCropRect,
          getSessionMeta,
        }),
      );
    }
  }

  const primaryKey = buildMediaSourceKey(trimmedHost, trimmedTarget);
  if (!publishedKeys.includes(primaryKey)) {
    const getSessionMeta = sessionId
      ? () => ({
          sessionId,
          streamId: trimmedStream,
          targetId: trimmedTarget,
          ...(pasteShortcut ? { pasteShortcut } : {}),
        })
      : undefined;
    publishedKeys.push(primaryKey);
    cleanups.push(
      hub.publishSource(primaryKey, {
        streamId: trimmedStream,
        targetId: trimmedTarget,
        getDrawable,
        getSessionMeta,
      }),
    );
  }

  if (subscribeDecodedFrame && publishedKeys.length > 0) {
    const unsubFrame = subscribeDecodedFrame(() => {
      for (const key of publishedKeys) {
        hub.notifyFrame(key);
      }
    });
    cleanups.push(unsubFrame);
  }

  return () => {
    for (const cleanup of cleanups) {
      cleanup();
    }
  };
}

export function subscribeFloatingLiveSurface(
  paneKey: string,
  listener: () => void,
): () => void {
  let listeners = floatingLiveSurfaceListeners.get(paneKey);
  if (!listeners) {
    listeners = new Set();
    floatingLiveSurfaceListeners.set(paneKey, listeners);
  }
  listeners.add(listener);
  return () => {
    const current = floatingLiveSurfaceListeners.get(paneKey);
    if (current) {
      current.delete(listener);
      if (current.size === 0) {
        floatingLiveSurfaceListeners.delete(paneKey);
      }
    }
  };
}

export function attachOverlayStreamToDecoderPool(
  streamId: string,
  mediaStream: MediaStream,
  options: MediaDecoderPoolAttachOptions,
): MediaDecoderPoolHandle {
  return globalMediaDecoderPool.attachMediaStream(streamId, mediaStream, options);
}

export function detachOverlayStreamFromDecoderPool(
  streamId: string,
  options?: MediaDecoderPoolDetachOptions,
): boolean {
  return globalMediaDecoderPool.detachStream(streamId, options);
}

export function getFloatingLiveSurface(
  paneKey: string,
  hub: DecodedFrameSourceHub = globalDecodedFrameSourceHub,
): FloatingLiveSurfaceProvider | null {
  if (hub.hasSource(paneKey)) {
    return makeHubSurfaceProvider(paneKey, hub);
  }
  return floatingLiveSurfaceRegistry.get(paneKey) ?? null;
}
