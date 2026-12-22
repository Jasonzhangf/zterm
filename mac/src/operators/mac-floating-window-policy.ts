// @policy-table
import { evalNetworkWasm } from '@zterm/shared';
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

export function formatAspectRatioLabel(width: number, height: number, aspectRatio: number): string {
  return evalNetworkWasm<{ input: { width: number; height: number; aspectRatio: number } }, string>(
    'mac_mac_floating_format_label', { input: { width, height, aspectRatio } },
  );
}

export function resolveFloatingContentAspect(input: FloatingAspectInput): FloatingAspectResolution {
  return evalNetworkWasm<{ input: FloatingAspectInput }, FloatingAspectResolution>(
    'mac_mac_floating_aspect_resolve', { input },
  );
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
  ((cloned.kind === 'remote-stream') ? (() => {
    const targetId = cloned.remoteStreamSlot?.targetId ?? cloned.remoteStreamTargetId;
    ((cloned.remoteStreamSourceKey) ? (() => {
      cloned.remoteStreamSourceKey = undefined;
      cloned.remoteStreamIsolation = 'standalone';
    })() : undefined);
    cloned.remoteStreamSlot = undefined;
    ((targetId) ? (() => {
      cloned.remoteStreamTargetId = targetId;
    })() : undefined);
    ((cloned.remoteStreamMode === 'fullscreen-app') ? (() => {
      cloned.remoteStreamMode = undefined;
    })() : undefined);
  })() : undefined);
  return cloned;
}
