/// <reference path="./workspace-core-wasm.d.ts" />

import { projectRemoteStreamAxis } from 'virtual:zterm-workspace-core';
import type { RemoteWindowStreamRect } from '../connection/protocol';

export function normalizeStreamVideoPoint(
  video: HTMLVideoElement,
  clientX: number,
  clientY: number,
) {
  if (!video.videoWidth || !video.videoHeight) return null;
  const box = video.getBoundingClientRect();
  const scale = Math.min(box.width / video.videoWidth, box.height / video.videoHeight);
  const width = video.videoWidth * scale;
  const height = video.videoHeight * scale;
  if (!(width > 0 && height > 0)) return null;
  const normalizedX = (clientX - box.left - (box.width - width) / 2) / width;
  const normalizedY = (clientY - box.top - (box.height - height) / 2) / height;
  if (normalizedX < 0 || normalizedX > 1 || normalizedY < 0 || normalizedY > 1) return null;
  return { normalizedX, normalizedY };
}

export function projectStreamInputPoint(
  source: RemoteWindowStreamRect,
  normalizedX: number,
  normalizedY: number,
) {
  const x = projectRemoteStreamAxis(source.x, source.width, normalizedX);
  const y = projectRemoteStreamAxis(source.y, source.height, normalizedY);
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y, normalizedX, normalizedY } : null;
}
