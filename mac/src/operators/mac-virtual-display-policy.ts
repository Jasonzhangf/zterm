import { MAC_DISPLAY_TARGET_MATCH_TABLE } from './mac-virtual-display-policy.tables.generated';
// @policy-table
import {
  isDesktopDisplayTarget,
  type RemoteWindowStreamTargetManifest,
} from '@zterm/shared';
import { evalV3ChipCold } from '@zterm/shared/chips/v3-chip-wasm';

export const VIRTUAL_DISPLAY_BUNDLE_ID = 'com.zterm.virtual-display';
export const VIRTUAL_DISPLAY_WINDOW_ID_PREFIX = 'display:virtual:';

function evalMacOps<TRes>(req: Record<string, unknown>): TRes {
  return evalV3ChipCold<Record<string, unknown>, TRes>('mac_ops_eval', req);
}

export function isVirtualDisplayTargetId(targetId: string | null | undefined): boolean {
  return evalMacOps<{ isVirtual: boolean }>({
    op: 'is-virtual-display-target-id',
    targetId: targetId ?? null,
  }).isVirtual;
}

export function isVirtualDisplayTarget(
  target: RemoteWindowStreamTargetManifest | null | undefined,
): boolean {
  return Boolean(target) && evalMacOps<{ isVirtual: boolean }>({
    op: 'is-virtual-display-target',
    appBundleId: target?.videoTarget.appBundleId ?? null,
    windowId: target?.videoTarget.windowId ?? null,
    streamTargetId: target?.streamTargetId ?? null,
  }).isVirtual;
}

export function parseVirtualDisplayTargetId(
  targetId: string | null | undefined,
): { width: number; height: number } | null {
  return evalMacOps<{ dims: { width: number; height: number } | null }>({
    op: 'parse-virtual-display-dims',
    targetId: targetId ?? null,
  }).dims;
}

export function buildSizedVirtualDisplayTarget(
  template: RemoteWindowStreamTargetManifest,
  width: number,
  height: number,
  adaptedApp?: RemoteWindowStreamTargetManifest | null,
): RemoteWindowStreamTargetManifest {
  const windowId = `${VIRTUAL_DISPLAY_WINDOW_ID_PREFIX}${width}x${height}`;
  const bounds = { ...template.videoTarget.windowBoundsTopLeftPx, x: 0, y: 0, width, height };
  const adaptedLabel = (adaptedApp && (adaptedApp.videoTarget.ownerName || adaptedApp.videoTarget.title)) || null;
  const title = evalMacOps<{ title: string }>({
    op: 'format-virtual-display-title',
    width,
    height,
    adaptedLabel,
  }).title;
  return {
    ...template,
    streamTargetId: `app-window:0:${windowId}`,
    capture: { ...template.capture, displayBoundsTopLeftPx: bounds },
    videoTarget: {
      ...template.videoTarget,
      windowId,
      title,
      windowBoundsTopLeftPx: bounds,
      cropRectTopLeftPx: { x: 0, y: 0, width, height },
    },
  };
}

export type MacDisplayTargetMatchDisposition =
  | 'virtual-exact'
  | 'virtual-synthesize-sized'
  | 'virtual-template'
  | 'virtual-missing'
  | 'physical-exact'
  | 'physical-first';

export interface MacDisplayTargetMatchRule {
  readonly prefersVirtual: boolean;
  readonly hasExactVirtual: boolean | undefined;
  readonly hasVirtualTemplate: boolean | undefined;
  readonly hasParsedVirtualDims: boolean | undefined;
  readonly hasExactPhysical: boolean | undefined;
  readonly disposition: MacDisplayTargetMatchDisposition;
}

export function resolvePreferredDisplayTarget(input: {
  readonly targets: readonly RemoteWindowStreamTargetManifest[];
  readonly preferredTargetId?: string | null;
  readonly preferredAppBundleId?: string | null;
}): RemoteWindowStreamTargetManifest | null {
  const { targets, preferredTargetId, preferredAppBundleId } = input;
  const trimmedId = (typeof preferredTargetId === 'string' && preferredTargetId.trim()) || '';
  const prefersVirtual = isVirtualDisplayTargetId(trimmedId)
    || preferredAppBundleId === VIRTUAL_DISPLAY_BUNDLE_ID;
  function matchId(t: RemoteWindowStreamTargetManifest): boolean {
    return t.streamTargetId === trimmedId || t.videoTarget.windowId === trimmedId;
  }
  function findExactVirtual(found: RemoteWindowStreamTargetManifest | null, t: RemoteWindowStreamTargetManifest) {
    return found || ((trimmedId && isVirtualDisplayTarget(t) && matchId(t) && t) || null);
  }
  function findVirtualTemplate(found: RemoteWindowStreamTargetManifest | null, t: RemoteWindowStreamTargetManifest) {
    return found || ((isVirtualDisplayTarget(t) && t) || null);
  }
  function findExactPhysical(found: RemoteWindowStreamTargetManifest | null, t: RemoteWindowStreamTargetManifest) {
    return found || ((trimmedId && isDesktopDisplayTarget(t) && matchId(t) && t) || null);
  }
  function findPhysicalNonVirtual(found: RemoteWindowStreamTargetManifest | null, t: RemoteWindowStreamTargetManifest) {
    return found || ((isDesktopDisplayTarget(t) && !isVirtualDisplayTarget(t) && t) || null);
  }
  function findAnyDisplay(found: RemoteWindowStreamTargetManifest | null, t: RemoteWindowStreamTargetManifest) {
    return found || ((isDesktopDisplayTarget(t) && t) || null);
  }
  const exactVirtual = targets.reduce(findExactVirtual, null);
  const virtualTemplate = targets.reduce(findVirtualTemplate, null);
  const parsedDims = parseVirtualDisplayTargetId(trimmedId);
  const exactPhysical = targets.reduce(findExactPhysical, null);
  const disposition = evalMacOps<{ disposition: MacDisplayTargetMatchDisposition }>({
    op: 'display-target-match',
    prefersVirtual,
    hasExactVirtual: Boolean(exactVirtual),
    hasVirtualTemplate: Boolean(virtualTemplate),
    hasParsedVirtualDims: Boolean(parsedDims),
    hasExactPhysical: Boolean(exactPhysical),
  }).disposition;
  const sized = (disposition === 'virtual-synthesize-sized' && virtualTemplate && parsedDims
    && buildSizedVirtualDisplayTarget(virtualTemplate, parsedDims.width, parsedDims.height, null)) || null;
  const vExact = (disposition === 'virtual-exact' && exactVirtual) || null;
  const vTpl = (disposition === 'virtual-template' && virtualTemplate) || null;
  const pExact = (disposition === 'physical-exact' && exactPhysical) || null;
  const pFirst = (disposition === 'physical-first'
    && (targets.reduce(findPhysicalNonVirtual, null) ?? targets.reduce(findAnyDisplay, null))) || null;
  return vExact || sized || vTpl || pExact || pFirst || null;
}

export { MAC_DISPLAY_TARGET_MATCH_TABLE };
