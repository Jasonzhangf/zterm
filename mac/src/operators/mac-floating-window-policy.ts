import { decideRow } from '@zterm/shared';
import type { MacWorkbenchTab } from '../app/workbench';

export const FLOATING_CHROME_HEIGHT = 32;
export const DEFAULT_FLOATING_ASPECT_RATIO = 16 / 10;
export const FLOATING_ASPECT_MIN = 0.25;
export const FLOATING_ASPECT_MAX = 4.0;
export const FLOATING_ASPECT_DEADBAND = 0.015;

export type FloatingContentOrientation = 'portrait' | 'landscape' | 'square';
export type FloatingAspectSource = 'slot' | 'video' | 'target-bounds' | 'dom-rect' | 'default';

export interface FloatingAspectInput {
  readonly slotWidth?: number | null;
  readonly slotHeight?: number | null;
  readonly videoWidth?: number | null;
  readonly videoHeight?: number | null;
  readonly targetWidth?: number | null;
  readonly targetHeight?: number | null;
  readonly domWidth?: number | null;
  readonly domHeight?: number | null;
}

export interface FloatingAspectResolution {
  readonly aspectRatio: number;
  readonly orientation: FloatingContentOrientation;
  readonly source: FloatingAspectSource;
  readonly contentWidth: number;
  readonly contentHeight: number;
  readonly label: string;
}

interface FloatingAspectSourceRule {
  readonly source: FloatingAspectSource;
  readonly matches: (input: FloatingAspectInput) => boolean;
  readonly pick: (input: FloatingAspectInput) => { width: number; height: number };
}

function isPositiveDim(value: number | null | undefined, min = 0): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > min;
}

function resolveFloatingAspectSource(input: FloatingAspectInput): FloatingAspectSource {
  if (isPositiveDim(input.slotWidth) && isPositiveDim(input.slotHeight)) return 'slot';
  if (isPositiveDim(input.videoWidth) && isPositiveDim(input.videoHeight)) return 'video';
  if (isPositiveDim(input.targetWidth) && isPositiveDim(input.targetHeight)) return 'target-bounds';
  if (isPositiveDim(input.domWidth, 40) && isPositiveDim(input.domHeight, 40)) return 'dom-rect';
  return 'default';
}

// @table:decisions object=MacDisplayProjection module=mac_floating_window_policy
export const FLOATING_ASPECT_SOURCE_RULES: readonly FloatingAspectSourceRule[] = Object.freeze([
  {
    source: 'slot',
    matches: (i) => resolveFloatingAspectSource(i) === 'slot',
    pick: (i) => ({ width: i.slotWidth!, height: i.slotHeight! }),
  },
  {
    source: 'video',
    matches: (i) => resolveFloatingAspectSource(i) === 'video',
    pick: (i) => ({ width: i.videoWidth!, height: i.videoHeight! }),
  },
  {
    source: 'target-bounds',
    matches: (i) => resolveFloatingAspectSource(i) === 'target-bounds',
    pick: (i) => ({ width: i.targetWidth!, height: i.targetHeight! }),
  },
  {
    source: 'dom-rect',
    matches: (i) => resolveFloatingAspectSource(i) === 'dom-rect',
    pick: (i) => ({ width: i.domWidth!, height: i.domHeight! }),
  },
  {
    source: 'default',
    matches: (i) => resolveFloatingAspectSource(i) === 'default',
    pick: () => ({ width: 800, height: 500 }),
  },
]);

interface OrientationRule {
  readonly orientation: FloatingContentOrientation;
  readonly matches: (ratio: number) => boolean;
  readonly labelPrefix: string;
}

// @table:decisions object=MacDisplayProjection module=mac_floating_window_policy
const ORIENTATION_RULES: readonly OrientationRule[] = Object.freeze([
  { orientation: 'portrait', matches: (r) => r < 0.95, labelPrefix: '竖屏' },
  { orientation: 'landscape', matches: (r) => r > 1.05, labelPrefix: '横屏' },
  { orientation: 'square', matches: (r) => r >= 0.95 && r <= 1.05, labelPrefix: '方屏' },
]);

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x || 1;
}

export function formatAspectRatioLabel(width: number, height: number, aspectRatio: number): string {
  const orientationRow = decideRow(ORIENTATION_RULES, (row) => row.matches(aspectRatio));
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const d = gcd(w, h);
  const rw = Math.round(w / d);
  const rh = Math.round(h / d);
  if (rw <= 32 && rh <= 32) {
    return `${orientationRow.labelPrefix} ${rw}:${rh}`;
  }
  if (aspectRatio < 1) {
    const normH = Math.round((10 / aspectRatio) * 10) / 10;
    return `${orientationRow.labelPrefix} 10:${Number.isInteger(normH) ? normH : normH.toFixed(1)}`;
  }
  const normW = Math.round(aspectRatio * 10 * 10) / 10;
  return `${orientationRow.labelPrefix} ${Number.isInteger(normW) ? normW : normW.toFixed(1)}:10`;
}

export function resolveFloatingContentAspect(input: FloatingAspectInput): FloatingAspectResolution {
  const rule = decideRow(FLOATING_ASPECT_SOURCE_RULES, (row) => row.matches(input));
  const dims = rule.pick(input);
  const rawRatio = dims.width / dims.height;
  const aspectRatio = Number.isFinite(rawRatio) && rawRatio > 0
    ? Math.min(FLOATING_ASPECT_MAX, Math.max(FLOATING_ASPECT_MIN, rawRatio))
    : DEFAULT_FLOATING_ASPECT_RATIO;
  const orientation = decideRow(ORIENTATION_RULES, (row) => row.matches(aspectRatio)).orientation;
  return {
    aspectRatio,
    orientation,
    source: rule.source,
    contentWidth: Math.round(dims.width),
    contentHeight: Math.round(dims.height),
    label: formatAspectRatioLabel(dims.width, dims.height, aspectRatio),
  };
}

/**
 * Prepare a tab record to run cleanly in an independent floating OS window.
 * Follower stream tabs become standalone streams so they never depend on a sibling
 * pane in the source window.
 */
export function prepareTabForFloatingWindow(tab: MacWorkbenchTab): MacWorkbenchTab {
  const cloned: MacWorkbenchTab = {
    ...tab,
    ...(tab.draftTarget ? { draftTarget: { ...tab.draftTarget } } : {}),
    ...(tab.remoteStreamSelectedTargetIds ? { remoteStreamSelectedTargetIds: [...tab.remoteStreamSelectedTargetIds] } : {}),
    ...(tab.remoteStreamSelectedApps ? { remoteStreamSelectedApps: tab.remoteStreamSelectedApps.map((a) => ({ ...a })) } : {}),
  };
  if (cloned.kind === 'remote-stream') {
    const targetId = cloned.remoteStreamSlot?.targetId ?? cloned.remoteStreamTargetId;
    if (cloned.remoteStreamSourceKey) {
      cloned.remoteStreamSourceKey = undefined;
      cloned.remoteStreamIsolation = 'standalone';
    }
    cloned.remoteStreamSlot = undefined;
    if (targetId) {
      cloned.remoteStreamTargetId = targetId;
    }
    if (cloned.remoteStreamMode === 'fullscreen-app') {
      cloned.remoteStreamMode = undefined;
    }
  }
  return cloned;
}
