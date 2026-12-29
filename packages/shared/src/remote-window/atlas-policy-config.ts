export type AtlasPolicyOverride = 'auto' | 'uniform-native' | 'multi-primary-quarter';
export type EffectiveAtlasMode = 'uniform-native' | 'multi-primary-quarter';
export type AtlasRouteKind = 'lan' | 'wan' | 'relay' | 'unknown';

export interface AtlasPolicyOverrideOption {
  readonly value: AtlasPolicyOverride;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
}

export const DEFAULT_ATLAS_POLICY_OVERRIDE: AtlasPolicyOverride = 'auto';

export const ATLAS_POLICY_OVERRIDE_OPTIONS: readonly AtlasPolicyOverrideOption[] = Object.freeze([
  {
    value: 'auto',
    label: '自动 (LAN高清/Relay省带宽)',
    shortLabel: '自动',
    description: '局域网直连保持全部原画；Relay/WAN 自动采用 K大+M小 省带宽',
  },
  {
    value: 'uniform-native',
    label: '均匀原画',
    shortLabel: '均匀原画',
    description: '所有窗口保持原画分辨率，不压缩侧栏小窗',
  },
  {
    value: 'multi-primary-quarter',
    label: 'K大+M小',
    shortLabel: 'K大+M小',
    description: '主位大窗保持原画，侧栏小窗缩为 1/4 面积并降帧',
  },
]);

const ATLAS_POLICY_OVERRIDE_ALIASES: Readonly<Record<string, AtlasPolicyOverride>> = Object.freeze({
  auto: 'auto',
  'uniform-native': 'uniform-native',
  uniform_native: 'uniform-native',
  uniform: 'uniform-native',
  'multi-primary-quarter': 'multi-primary-quarter',
  multi_primary_quarter: 'multi-primary-quarter',
  'primary-quarter': 'multi-primary-quarter',
  primary_quarter: 'multi-primary-quarter',
});

export function normalizeAtlasPolicyOverride(raw: unknown): AtlasPolicyOverride {
  return typeof raw === 'string'
    ? (ATLAS_POLICY_OVERRIDE_ALIASES[raw.trim().toLowerCase()] ?? DEFAULT_ATLAS_POLICY_OVERRIDE)
    : DEFAULT_ATLAS_POLICY_OVERRIDE;
}

export interface EffectiveAtlasModeFacts {
  readonly override?: AtlasPolicyOverride | null;
  readonly routeKind?: AtlasRouteKind | string | null;
  readonly primaryCount?: number;
}

export interface EffectiveAtlasModeRule {
  readonly override?: AtlasPolicyOverride;
  readonly routeClass?: 'lan' | 'non-lan';
  readonly maxPrimaryCount?: number;
  readonly minPrimaryCount?: number;
  readonly mode: EffectiveAtlasMode;
}

export const ATLAS_EFFECTIVE_MODE_RULES: readonly EffectiveAtlasModeRule[] = Object.freeze([
  { override: 'uniform-native', mode: 'uniform-native' },
  { override: 'multi-primary-quarter', maxPrimaryCount: 3, mode: 'multi-primary-quarter' },
  { override: 'multi-primary-quarter', minPrimaryCount: 4, mode: 'uniform-native' },
  { override: 'auto', routeClass: 'lan', mode: 'uniform-native' },
  { override: 'auto', maxPrimaryCount: 3, mode: 'multi-primary-quarter' },
  { mode: 'uniform-native' },
]);

const ATLAS_ROUTE_CLASS_MAP: Readonly<Record<string, 'lan' | 'non-lan'>> = Object.freeze({
  lan: 'lan',
});

export function resolveEffectiveAtlasMode(
  facts: EffectiveAtlasModeFacts,
  rules: readonly EffectiveAtlasModeRule[] = ATLAS_EFFECTIVE_MODE_RULES,
): EffectiveAtlasMode {
  const override = normalizeAtlasPolicyOverride(facts.override);
  const routeKey = typeof facts.routeKind === 'string' ? facts.routeKind.trim().toLowerCase() : '';
  const routeClass: 'lan' | 'non-lan' = ATLAS_ROUTE_CLASS_MAP[routeKey] ?? 'non-lan';
  const primaryCount = typeof facts.primaryCount === 'number' && Number.isFinite(facts.primaryCount)
    ? Math.max(0, Math.floor(facts.primaryCount))
    : 1;
  const matched = rules.find((rule) => (
    (rule.override === undefined || rule.override === override)
    && (rule.routeClass === undefined || rule.routeClass === routeClass)
    && (rule.maxPrimaryCount === undefined || primaryCount <= rule.maxPrimaryCount)
    && (rule.minPrimaryCount === undefined || primaryCount >= rule.minPrimaryCount)
  ));
  return matched ? matched.mode : 'uniform-native';
}
