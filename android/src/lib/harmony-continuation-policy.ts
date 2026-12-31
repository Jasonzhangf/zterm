// @policy-table
import { decideWorkspaceOrdered } from '@zterm/shared/workspace/workspace-policy-wasm';
import { normalizeHarmonyDeviceType, positiveRounded } from './harmony-continuation-math';

export { normalizeHarmonyDeviceType } from './harmony-continuation-math';

export type HarmonyDeviceFormFactor = 'phone' | 'foldable-wide' | 'tablet' | 'desktop';

export interface HarmonyDeviceProfile {
  readonly deviceType: string;
  readonly formFactor: HarmonyDeviceFormFactor;
  readonly widthVp: number;
  readonly heightVp: number;
  readonly landscape: boolean;
  readonly windowStatus?: string;
}

export type HarmonyContinuationRouteKind =
  | 'connections'
  | 'terminal'
  | 'stream'
  | 'settings'
  | 'connection-properties';

export type ContinuationQuadCategory = 'none' | 'auto' | 'horizontal' | 'vertical';

export type ContinuationLayoutAction =
  | 'promote-split-two-panes'
  | 'normalize-quad-auto-wide'
  | 'compact-quad-auto-narrow'
  | 'preserve';

export type ContinuationRouteAction =
  | 'open-terminal'
  | 'open-settings'
  | 'open-connections';

export interface HarmonyFormFactorRule {
  readonly match: 'desktop-device' | 'desktop-width' | 'tablet-device' | 'tablet-width' | 'foldable-wide-width' | 'default';
  readonly formFactor: HarmonyDeviceFormFactor;
}

export const HARMONY_FORM_FACTOR_CLASSIFICATION_RULES: readonly HarmonyFormFactorRule[] = Object.freeze([
  { match: 'desktop-device', formFactor: 'desktop' },
  { match: 'desktop-width', formFactor: 'desktop' },
  { match: 'tablet-device', formFactor: 'tablet' },
  { match: 'tablet-width', formFactor: 'tablet' },
  { match: 'foldable-wide-width', formFactor: 'foldable-wide' },
  { match: 'default', formFactor: 'phone' },
]);

export interface HarmonyFormFactorMatchRule {
  readonly desktopDevice?: boolean;
  readonly desktopWidth?: boolean;
  readonly tabletDevice?: boolean;
  readonly tabletWidth?: boolean;
  readonly foldableWideWidth?: boolean;
  readonly match: HarmonyFormFactorRule['match'];
}

export const HARMONY_FORM_FACTOR_MATCH_RULES: readonly HarmonyFormFactorMatchRule[] = Object.freeze([
  { desktopDevice: true, match: 'desktop-device' },
  { desktopWidth: true, match: 'desktop-width' },
  { tabletDevice: true, match: 'tablet-device' },
  { tabletWidth: true, match: 'tablet-width' },
  { foldableWideWidth: true, match: 'foldable-wide-width' },
  { match: 'default' },
]);

export function classifyViewportFormFactor(
  widthVp: number,
  heightVp: number,
  deviceType?: string,
  rules: readonly HarmonyFormFactorRule[] = HARMONY_FORM_FACTOR_CLASSIFICATION_RULES,
): HarmonyDeviceFormFactor {
  const normalizedDevice = normalizeHarmonyDeviceType(deviceType);
  const w = positiveRounded(widthVp, 0);
  const h = positiveRounded(heightVp, 0);
  const match = decideWorkspaceOrdered(HARMONY_FORM_FACTOR_MATCH_RULES, {
    desktopDevice: normalizedDevice === '2in1' || normalizedDevice === 'tv',
    desktopWidth: w >= 1024,
    tabletDevice: normalizedDevice === 'tablet',
    tabletWidth: w >= 768,
    foldableWideWidth: w >= 560 && h >= 420,
    default: true,
  }).match;
  return decideWorkspaceOrdered(rules, { match }).formFactor;
}

export function isWideFormFactor(formFactor: HarmonyDeviceFormFactor): boolean {
  return formFactor !== 'phone';
}

export function canSplitSinglePaneFormFactor(formFactor: HarmonyDeviceFormFactor): boolean {
  return formFactor === 'tablet' || formFactor === 'desktop';
}

export interface HarmonyContinuationAdaptationFacts {
  readonly targetWide: boolean;
  readonly targetCanSplitSinglePane: boolean;
  readonly sourceFormFactor: HarmonyDeviceFormFactor;
  readonly targetFormFactor: HarmonyDeviceFormFactor;
  readonly paneCount: number;
  readonly activePaneTabCount: number;
  readonly savedQuadLayout: ContinuationQuadCategory;
  readonly hasVirtualDisplayTarget: boolean;
}

export interface HarmonyContinuationAdaptationRule {
  readonly targetWide?: boolean;
  readonly targetCanSplitSinglePane?: boolean;
  readonly singlePane?: boolean;
  readonly multiPane?: boolean;
  readonly multiTabActivePane?: boolean;
  readonly savedQuadLayout?: ContinuationQuadCategory;
  readonly action: ContinuationLayoutAction;
}

export interface HarmonyContinuationAdaptationDecision {
  readonly action: ContinuationLayoutAction;
  readonly recomputeVirtualDisplays: boolean;
}

export const HARMONY_CONTINUATION_ADAPTATION_RULES: readonly HarmonyContinuationAdaptationRule[] = Object.freeze([
  {
    targetCanSplitSinglePane: true,
    singlePane: true,
    multiTabActivePane: true,
    action: 'promote-split-two-panes',
  },
  {
    targetWide: true,
    multiPane: true,
    savedQuadLayout: 'vertical',
    action: 'normalize-quad-auto-wide',
  },
  {
    targetWide: false,
    multiPane: true,
    savedQuadLayout: 'none',
    action: 'compact-quad-auto-narrow',
  },
  {
    targetWide: false,
    multiPane: true,
    savedQuadLayout: 'horizontal',
    action: 'compact-quad-auto-narrow',
  },
  {
    action: 'preserve',
  },
]);

export function decideHarmonyContinuationAdaptation(
  facts: HarmonyContinuationAdaptationFacts,
  rules: readonly HarmonyContinuationAdaptationRule[] = HARMONY_CONTINUATION_ADAPTATION_RULES,
): HarmonyContinuationAdaptationDecision {
  const matched = decideWorkspaceOrdered(rules, {
    targetWide: facts.targetWide,
    targetCanSplitSinglePane: facts.targetCanSplitSinglePane,
    singlePane: facts.paneCount === 1,
    multiPane: facts.paneCount >= 2,
    multiTabActivePane: facts.activePaneTabCount >= 2,
    savedQuadLayout: facts.savedQuadLayout,
  });
  return {
    action: matched.action,
    recomputeVirtualDisplays: facts.hasVirtualDisplayTarget || facts.sourceFormFactor !== facts.targetFormFactor,
  };
}

export interface HarmonyContinuationRouteRule {
  readonly route?: HarmonyContinuationRouteKind;
  readonly action: ContinuationRouteAction;
}

export const HARMONY_CONTINUATION_ROUTE_TABLE: readonly HarmonyContinuationRouteRule[] = Object.freeze([
  { route: 'terminal', action: 'open-terminal' },
  { route: 'stream', action: 'open-terminal' },
  { route: 'settings', action: 'open-settings' },
  { route: 'connections', action: 'open-connections' },
  { route: 'connection-properties', action: 'open-connections' },
  { action: 'open-connections' },
]);

export function decideHarmonyContinuationRouteAction(
  route: HarmonyContinuationRouteKind,
  rules: readonly HarmonyContinuationRouteRule[] = HARMONY_CONTINUATION_ROUTE_TABLE,
): ContinuationRouteAction {
  return decideWorkspaceOrdered(rules, { route }).action;
}

export interface VirtualDisplayTierRule {
  readonly formFactor?: HarmonyDeviceFormFactor;
  readonly maxLongEdgePx: number;
}

export const ADAPTIVE_VIRTUAL_DISPLAY_TIER_RULES: readonly VirtualDisplayTierRule[] = Object.freeze([
  { formFactor: 'desktop', maxLongEdgePx: 2560 },
  { formFactor: 'tablet', maxLongEdgePx: 1920 },
  { formFactor: 'foldable-wide', maxLongEdgePx: 1920 },
  { maxLongEdgePx: 1280 },
]);

export function resolveVirtualDisplayMaxLongEdge(
  widthVp: number,
  heightVp: number,
  deviceType?: string,
  rules: readonly VirtualDisplayTierRule[] = ADAPTIVE_VIRTUAL_DISPLAY_TIER_RULES,
): number {
  const formFactor = classifyViewportFormFactor(widthVp, heightVp, deviceType);
  return decideWorkspaceOrdered(rules, { formFactor }).maxLongEdgePx ?? 1280;
}

export interface ConnectionsContainerWidthRule {
  readonly formFactor?: HarmonyDeviceFormFactor;
  readonly maxWidthPx: number;
}

export const CONNECTIONS_CONTAINER_WIDTH_RULES: readonly ConnectionsContainerWidthRule[] = Object.freeze([
  { formFactor: 'desktop', maxWidthPx: 1360 },
  { formFactor: 'tablet', maxWidthPx: 1080 },
  { formFactor: 'foldable-wide', maxWidthPx: 920 },
  { maxWidthPx: 760 },
]);

export function resolveConnectionsContainerMaxWidthPx(
  widthVp: number,
  heightVp: number,
  deviceType?: string,
  rules: readonly ConnectionsContainerWidthRule[] = CONNECTIONS_CONTAINER_WIDTH_RULES,
): number {
  const formFactor = classifyViewportFormFactor(widthVp, heightVp, deviceType);
  return decideWorkspaceOrdered(rules, { formFactor }).maxWidthPx ?? 760;
}

export type VirtualDisplayAdaptationAction = 'adapt-to-container' | 'keep-requested';

export interface VirtualDisplayAdaptationFacts {
  readonly isVirtualDisplay: boolean;
  readonly isAutoBrowser: boolean;
  readonly grouped: boolean;
  readonly sizeMode?: 'manual' | 'adaptive';
  readonly imeActive: boolean;
  readonly kind: 'stream' | 'host-browser';
}

export interface VirtualDisplayAdaptationRule {
  readonly isVirtualDisplay?: boolean;
  readonly isAutoBrowser?: boolean;
  readonly grouped?: boolean;
  readonly manualSize?: boolean;
  readonly imeActive?: boolean;
  readonly kind?: 'stream' | 'host-browser';
  readonly action: VirtualDisplayAdaptationAction;
}

export const VIRTUAL_DISPLAY_ADAPTATION_POLICY_RULES: readonly VirtualDisplayAdaptationRule[] = Object.freeze([
  { grouped: true, action: 'keep-requested' },
  { isVirtualDisplay: true, manualSize: true, action: 'keep-requested' },
  { isVirtualDisplay: true, imeActive: true, action: 'keep-requested' },
  { kind: 'host-browser', isAutoBrowser: true, action: 'adapt-to-container' },
  { kind: 'host-browser', isVirtualDisplay: true, action: 'adapt-to-container' },
  { kind: 'stream', isVirtualDisplay: true, action: 'adapt-to-container' },
  { action: 'keep-requested' },
]);

export function decideVirtualDisplayAdaptationMode(
  facts: VirtualDisplayAdaptationFacts,
  rules: readonly VirtualDisplayAdaptationRule[] = VIRTUAL_DISPLAY_ADAPTATION_POLICY_RULES,
): VirtualDisplayAdaptationAction {
  return decideWorkspaceOrdered(rules, {
    isVirtualDisplay: facts.isVirtualDisplay,
    isAutoBrowser: facts.isAutoBrowser,
    grouped: facts.grouped,
    manualSize: facts.sizeMode === 'manual',
    imeActive: facts.imeActive,
    kind: facts.kind,
  }).action ?? 'keep-requested';
}

export type VirtualDisplayResizeSource = 'device-profile' | 'window-resize';

export type VirtualDisplayResizeGuardAction = 'apply' | 'skip' | 'defer-until-ime-close';

export interface VirtualDisplayResizeGuardFacts {
  readonly imeActive: boolean;
  readonly withinImeSettleWindow: boolean;
  readonly source: VirtualDisplayResizeSource;
  readonly manualSize?: boolean;
}

export interface VirtualDisplayResizeGuardRule {
  readonly manualSize?: boolean;
  readonly imeActive?: boolean;
  readonly withinImeSettleWindow?: boolean;
  readonly source?: VirtualDisplayResizeSource;
  readonly action: VirtualDisplayResizeGuardAction;
}

export const VIRTUAL_DISPLAY_RESIZE_GUARD_RULES: readonly VirtualDisplayResizeGuardRule[] = Object.freeze([
  { manualSize: true, action: 'skip' },
  { imeActive: true, source: 'device-profile', action: 'defer-until-ime-close' },
  { imeActive: true, action: 'skip' },
  { withinImeSettleWindow: true, source: 'device-profile', action: 'defer-until-ime-close' },
  { withinImeSettleWindow: true, action: 'skip' },
  { action: 'apply' },
]);

export function decideVirtualDisplayResizeGuard(
  facts: VirtualDisplayResizeGuardFacts,
  rules: readonly VirtualDisplayResizeGuardRule[] = VIRTUAL_DISPLAY_RESIZE_GUARD_RULES,
): VirtualDisplayResizeGuardAction {
  return decideWorkspaceOrdered(rules, {
    manualSize: facts.manualSize === true,
    imeActive: facts.imeActive,
    withinImeSettleWindow: facts.withinImeSettleWindow,
    source: facts.source,
  }).action ?? 'apply';
}

export type VirtualDisplayTargetSizeSource = VirtualDisplayResizeSource | 'initial' | 'recovery';

export type VirtualDisplayTargetSizeAction = 'keep-target' | 'defer-until-ime-close' | 'adapt-to-container';

export interface VirtualDisplayTargetSizeFacts {
  readonly isVirtualDisplay: boolean;
  readonly grouped: boolean;
  readonly hasExplicitSize: boolean;
  readonly isDetachedFloatingHost: boolean;
  readonly imeActive: boolean;
  readonly withinImeSettleWindow: boolean;
  readonly source: VirtualDisplayTargetSizeSource;
}

export interface VirtualDisplayTargetSizeRule {
  readonly isVirtualDisplay?: boolean;
  readonly grouped?: boolean;
  readonly hasExplicitSize?: boolean;
  readonly isDetachedFloatingHost?: boolean;
  readonly imeActive?: boolean;
  readonly withinImeSettleWindow?: boolean;
  readonly source?: VirtualDisplayTargetSizeSource;
  readonly action: VirtualDisplayTargetSizeAction;
}

// Derived projection (canonical ontology: rust/crates/zterm-protocol/src/ontology_objects.rs)
export const HARMONY_CONTINUATION_VIRTUAL_DISPLAY_OBJECTS = Object.freeze([
  { object: 'VirtualDisplayTargetSize', idField: 'source', authorityStore: 'harmony-continuation-policy', derivedViews: 'WorkspaceStreamPane', owner: 'harmony_continuation_policy', stateful: false },
] as const);

// @table:decisions id=harmony_continuation_policy.virtual_display_target_size_rules object=DesktopStage module=harmony-continuation-policy
export const VIRTUAL_DISPLAY_TARGET_SIZE_RULES: readonly VirtualDisplayTargetSizeRule[] = Object.freeze([
  { isVirtualDisplay: false, action: 'keep-target' },
  { grouped: true, action: 'keep-target' },
  { hasExplicitSize: true, action: 'keep-target' },
  { isDetachedFloatingHost: true, action: 'keep-target' },
  { imeActive: true, source: 'device-profile', action: 'defer-until-ime-close' },
  { imeActive: true, action: 'keep-target' },
  { withinImeSettleWindow: true, source: 'device-profile', action: 'defer-until-ime-close' },
  { withinImeSettleWindow: true, action: 'keep-target' },
  { action: 'adapt-to-container' },
]);

export function decideVirtualDisplayTargetSizeAction(
  facts: VirtualDisplayTargetSizeFacts,
  rules: readonly VirtualDisplayTargetSizeRule[] = VIRTUAL_DISPLAY_TARGET_SIZE_RULES,
): VirtualDisplayTargetSizeAction {
  return decideWorkspaceOrdered(rules, facts as unknown as Record<string, unknown>).action ?? 'keep-target';
}
