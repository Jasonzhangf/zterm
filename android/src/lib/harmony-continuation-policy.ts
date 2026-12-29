// @policy-table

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

const KNOWN_DEVICE_TYPES: Readonly<Record<string, string>> = Object.freeze({
  phone: 'phone',
  tablet: 'tablet',
  '2in1': '2in1',
  car: 'car',
  tv: 'tv',
  wearable: 'wearable',
  default: 'default',
});

export function normalizeHarmonyDeviceType(raw: unknown): string {
  const key = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return KNOWN_DEVICE_TYPES[key] ?? 'default';
}

function positiveRounded(raw: number, fallback: number): number {
  return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : fallback;
}

export function classifyViewportFormFactor(
  widthVp: number,
  heightVp: number,
  deviceType?: string,
  rules: readonly HarmonyFormFactorRule[] = HARMONY_FORM_FACTOR_CLASSIFICATION_RULES,
): HarmonyDeviceFormFactor {
  const normalizedDevice = normalizeHarmonyDeviceType(deviceType);
  const w = positiveRounded(widthVp, 0);
  const h = positiveRounded(heightVp, 0);
  const predicates: Record<HarmonyFormFactorRule['match'], boolean> = {
    'desktop-device': normalizedDevice === '2in1' || normalizedDevice === 'tv',
    'desktop-width': w >= 1024,
    'tablet-device': normalizedDevice === 'tablet',
    'tablet-width': w >= 768,
    'foldable-wide-width': w >= 560 && h >= 420,
    default: true,
  };
  const matched = rules.find((rule) => predicates[rule.match]);
  return matched ? matched.formFactor : 'phone';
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
  const singlePane = facts.paneCount === 1;
  const multiPane = facts.paneCount >= 2;
  const multiTabActivePane = facts.activePaneTabCount >= 2;
  const matched = rules.find((rule) => (
    (rule.targetWide === undefined || rule.targetWide === facts.targetWide)
    && (rule.targetCanSplitSinglePane === undefined || rule.targetCanSplitSinglePane === facts.targetCanSplitSinglePane)
    && (rule.singlePane === undefined || rule.singlePane === singlePane)
    && (rule.multiPane === undefined || rule.multiPane === multiPane)
    && (rule.multiTabActivePane === undefined || rule.multiTabActivePane === multiTabActivePane)
    && (rule.savedQuadLayout === undefined || rule.savedQuadLayout === facts.savedQuadLayout)
  ));
  return {
    action: matched ? matched.action : 'preserve',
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
  const matched = rules.find((rule) => rule.route === undefined || rule.route === route);
  return matched ? matched.action : 'open-connections';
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

function resolveByFormFactor<TRule extends { readonly formFactor?: HarmonyDeviceFormFactor }, TValue>(
  widthVp: number,
  heightVp: number,
  deviceType: string | undefined,
  rules: readonly TRule[],
  select: (rule: TRule) => TValue,
  fallback: TValue,
): TValue {
  const formFactor = classifyViewportFormFactor(widthVp, heightVp, deviceType);
  const matched = rules.find((rule) => rule.formFactor === undefined || rule.formFactor === formFactor);
  return matched ? select(matched) : fallback;
}

export function resolveVirtualDisplayMaxLongEdge(
  widthVp: number,
  heightVp: number,
  deviceType?: string,
  rules: readonly VirtualDisplayTierRule[] = ADAPTIVE_VIRTUAL_DISPLAY_TIER_RULES,
): number {
  return resolveByFormFactor(widthVp, heightVp, deviceType, rules, (rule) => rule.maxLongEdgePx, 1280);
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
  return resolveByFormFactor(widthVp, heightVp, deviceType, rules, (rule) => rule.maxWidthPx, 760);
}

export type VirtualDisplayResizeSource = 'device-profile' | 'window-resize';

export type VirtualDisplayResizeGuardAction = 'apply' | 'skip' | 'defer-until-ime-close';

export interface VirtualDisplayResizeGuardFacts {
  readonly imeActive: boolean;
  readonly withinImeSettleWindow: boolean;
  readonly source: VirtualDisplayResizeSource;
}

export interface VirtualDisplayResizeGuardRule {
  readonly imeActive?: boolean;
  readonly withinImeSettleWindow?: boolean;
  readonly source?: VirtualDisplayResizeSource;
  readonly action: VirtualDisplayResizeGuardAction;
}

export const VIRTUAL_DISPLAY_RESIZE_GUARD_RULES: readonly VirtualDisplayResizeGuardRule[] = Object.freeze([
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
  const matched = rules.find((rule) => (
    (rule.imeActive === undefined || rule.imeActive === facts.imeActive)
    && (rule.withinImeSettleWindow === undefined || rule.withinImeSettleWindow === facts.withinImeSettleWindow)
    && (rule.source === undefined || rule.source === facts.source)
  ));
  return matched ? matched.action : 'apply';
}
