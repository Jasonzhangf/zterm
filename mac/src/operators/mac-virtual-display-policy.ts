// @policy-table
import {
  isDesktopDisplayTarget,
  type RemoteWindowStreamTargetManifest,
} from '@zterm/shared';

export const VIRTUAL_DISPLAY_BUNDLE_ID = 'com.zterm.virtual-display';
export const VIRTUAL_DISPLAY_WINDOW_ID_PREFIX = 'display:virtual:';

const VIRTUAL_DISPLAY_DIMS_PATTERN = /display:virtual:(\d+)x(\d+)$/;

export function isVirtualDisplayTargetId(targetId: string | null | undefined): boolean {
  const normalized = typeof targetId === 'string' ? targetId.trim() : '';
  return normalized.includes(VIRTUAL_DISPLAY_WINDOW_ID_PREFIX);
}

export function isVirtualDisplayTarget(
  target: RemoteWindowStreamTargetManifest | null | undefined,
): boolean {
  return Boolean(
    target
    && (
      target.videoTarget.appBundleId === VIRTUAL_DISPLAY_BUNDLE_ID
      || isVirtualDisplayTargetId(target.videoTarget.windowId)
      || isVirtualDisplayTargetId(target.streamTargetId)
    ),
  );
}

export function parseVirtualDisplayTargetId(
  targetId: string | null | undefined,
): { width: number; height: number } | null {
  const normalized = typeof targetId === 'string' ? targetId.trim() : '';
  const match = VIRTUAL_DISPLAY_DIMS_PATTERN.exec(normalized);
  const width = match ? Number(match[1]) : 0;
  const height = match ? Number(match[2]) : 0;
  return Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0
    ? { width, height }
    : null;
}

export function buildSizedVirtualDisplayTarget(
  template: RemoteWindowStreamTargetManifest,
  width: number,
  height: number,
  adaptedApp?: RemoteWindowStreamTargetManifest | null,
): RemoteWindowStreamTargetManifest {
  const windowId = `${VIRTUAL_DISPLAY_WINDOW_ID_PREFIX}${width}x${height}`;
  const bounds = { ...template.videoTarget.windowBoundsTopLeftPx, x: 0, y: 0, width, height };
  return {
    ...template,
    streamTargetId: `app-window:0:${windowId}`,
    capture: { ...template.capture, displayBoundsTopLeftPx: bounds },
    videoTarget: {
      ...template.videoTarget,
      windowId,
      title: adaptedApp
        ? `虚拟屏 ${width}×${height} · ${adaptedApp.videoTarget.ownerName || adaptedApp.videoTarget.title}`
        : `虚拟屏 (${width}×${height})`,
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

// @table:decisions module=mac_virtual_display_policy object=MacDisplayTargetMatchDisposition
export const MAC_DISPLAY_TARGET_MATCH_TABLE: readonly MacDisplayTargetMatchRule[] = Object.freeze([
  { prefersVirtual: true, hasExactVirtual: true, hasVirtualTemplate: undefined, hasParsedVirtualDims: undefined, hasExactPhysical: undefined, disposition: 'virtual-exact' },
  { prefersVirtual: true, hasExactVirtual: false, hasVirtualTemplate: true, hasParsedVirtualDims: true, hasExactPhysical: undefined, disposition: 'virtual-synthesize-sized' },
  { prefersVirtual: true, hasExactVirtual: false, hasVirtualTemplate: true, hasParsedVirtualDims: false, hasExactPhysical: undefined, disposition: 'virtual-template' },
  { prefersVirtual: true, hasExactVirtual: false, hasVirtualTemplate: false, hasParsedVirtualDims: undefined, hasExactPhysical: undefined, disposition: 'virtual-missing' },
  { prefersVirtual: false, hasExactVirtual: undefined, hasVirtualTemplate: undefined, hasParsedVirtualDims: undefined, hasExactPhysical: true, disposition: 'physical-exact' },
  { prefersVirtual: false, hasExactVirtual: undefined, hasVirtualTemplate: undefined, hasParsedVirtualDims: undefined, hasExactPhysical: false, disposition: 'physical-first' },
]);

function matchDisplayRuleField(
  expected: boolean | undefined,
  actual: boolean,
): boolean {
  return expected === undefined || expected === actual;
}

export function resolvePreferredDisplayTarget(input: {
  readonly targets: readonly RemoteWindowStreamTargetManifest[];
  readonly preferredTargetId?: string | null;
  readonly preferredAppBundleId?: string | null;
}): RemoteWindowStreamTargetManifest | null {
  const { targets, preferredTargetId, preferredAppBundleId } = input;
  const trimmedId = typeof preferredTargetId === 'string' ? preferredTargetId.trim() : '';
  const prefersVirtual = isVirtualDisplayTargetId(trimmedId)
    || preferredAppBundleId === VIRTUAL_DISPLAY_BUNDLE_ID;
  const exactVirtual = trimmedId
    ? targets.find((t) =>
        isVirtualDisplayTarget(t)
        && (t.streamTargetId === trimmedId || t.videoTarget.windowId === trimmedId),
      ) ?? null
    : null;
  const virtualTemplate = targets.find((t) => isVirtualDisplayTarget(t)) ?? null;
  const parsedDims = parseVirtualDisplayTargetId(trimmedId);
  const exactPhysical = trimmedId
    ? targets.find((t) =>
        isDesktopDisplayTarget(t)
        && (t.streamTargetId === trimmedId || t.videoTarget.windowId === trimmedId),
      ) ?? null
    : null;
  const matchedRule = MAC_DISPLAY_TARGET_MATCH_TABLE.find((rule) =>
    rule.prefersVirtual === prefersVirtual
    && matchDisplayRuleField(rule.hasExactVirtual, Boolean(exactVirtual))
    && matchDisplayRuleField(rule.hasVirtualTemplate, Boolean(virtualTemplate))
    && matchDisplayRuleField(rule.hasParsedVirtualDims, Boolean(parsedDims))
    && matchDisplayRuleField(rule.hasExactPhysical, Boolean(exactPhysical)),
  );
  const disposition = matchedRule?.disposition ?? 'physical-first';
  return disposition === 'virtual-exact'
    ? exactVirtual
    : disposition === 'virtual-synthesize-sized' && virtualTemplate && parsedDims
      ? buildSizedVirtualDisplayTarget(virtualTemplate, parsedDims.width, parsedDims.height, null)
      : disposition === 'virtual-template'
        ? virtualTemplate
        : disposition === 'virtual-missing'
          ? null
          : disposition === 'physical-exact'
            ? exactPhysical
            : (targets.find((t) => isDesktopDisplayTarget(t) && !isVirtualDisplayTarget(t))
              ?? targets.find((t) => isDesktopDisplayTarget(t))
              ?? null);
}
