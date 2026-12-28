import { VIRTUAL_DISPLAY_RESOLUTION_PRESETS } from './stage-layout-config.tables.generated';
// @policy-table
import { createStorageSchemaTable } from '../fsm/storage-schema-table';
import { evalNetworkWasm } from './zterm-network-wasm';

export type RemoteWindowStageFontTierId = 'small' | 'medium' | 'large';

export interface RemoteWindowStageTierDimensions {
  width: number;
  height: number;
}

export type RemoteWindowStageFontTierConfig = Record<
  RemoteWindowStageFontTierId,
  RemoteWindowStageTierDimensions
>;

export interface RemoteWindowStageFontTierMeta {
  id: RemoteWindowStageFontTierId;
  label: string;
  ratioLabel: string;
  scale: number;
  defaultWidth: number;
  defaultHeight: number;
}

export type VirtualDisplayPresetOrientation = 'portrait' | 'landscape';

export interface VirtualDisplayResolutionPreset {
  readonly id: string;
  readonly label: string;
  readonly width: number;
  readonly height: number;
  readonly orientation: VirtualDisplayPresetOrientation;
  readonly isDefault: boolean;
}

/** Portrait 3:4 (600:800) default for virtual touch display. */
export const VIRTUAL_DISPLAY_DEFAULT_WIDTH = 600;
export const VIRTUAL_DISPLAY_DEFAULT_HEIGHT = 800;


/** Canonical APP window aspect ratio: 10:12 (width / height). */
export const REMOTE_WINDOW_STAGE_ASPECT_WIDTH = 10;
export const REMOTE_WINDOW_STAGE_ASPECT_HEIGHT = 12;
export const REMOTE_WINDOW_STAGE_ASPECT_RATIO =
  REMOTE_WINDOW_STAGE_ASPECT_WIDTH / REMOTE_WINDOW_STAGE_ASPECT_HEIGHT;

/** Base 1.0× logical slot dimensions (standard / smallest font). */
export const REMOTE_WINDOW_STAGE_BASE_WIDTH = 900;
export const REMOTE_WINDOW_STAGE_BASE_HEIGHT = 1000;

export const REMOTE_WINDOW_STAGE_FONT_TIERS: readonly RemoteWindowStageFontTierMeta[] = [
  {
    id: 'small',
    label: '小（标准）',
    ratioLabel: '1.0×',
    scale: 1.0,
    defaultWidth: REMOTE_WINDOW_STAGE_BASE_WIDTH,
    defaultHeight: REMOTE_WINDOW_STAGE_BASE_HEIGHT,
  },
  {
    id: 'medium',
    label: '中',
    ratioLabel: '0.8×',
    scale: 0.8,
    defaultWidth: 720,
    defaultHeight: 800,
  },
  {
    id: 'large',
    label: '大',
    ratioLabel: '0.6×',
    scale: 0.6,
    defaultWidth: 540,
    defaultHeight: 600,
  },
] as const;

export const DEFAULT_REMOTE_WINDOW_STAGE_FONT_TIER: RemoteWindowStageFontTierId = 'small';

export const DEFAULT_ATLAS_PRIMARY_SECONDARY_SCALING = true;

export type AtlasBandwidthStrategy =
  | 'uniform-native'
  | 'primary-quarter'
  | 'primary-high-fps'
  | 'primary-quarter-low-fps'
  | 'extreme-dynamic-scale';

export interface AtlasStrategyAxes {
  readonly secondaryQuarterScale: boolean;
  readonly secondaryLowFps: boolean;
  readonly dynamicWeakNetScale: boolean;
}

export interface AtlasBandwidthStrategySpec {
  readonly strategy: AtlasBandwidthStrategy;
  readonly packingMode: 'uniform-native' | 'primary-quarter';
  readonly primarySecondaryScaling: boolean;
  readonly secondaryFpsThrottle: boolean;
  readonly secondaryFpsDivisor: number;
  readonly allowDynamicResolutionScale: boolean;
  readonly minDynamicScalePct: number;
}

export interface AtlasBandwidthStrategyOption {
  readonly strategy: AtlasBandwidthStrategy;
  readonly label: string;
  readonly description: string;
}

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

export const DEFAULT_ATLAS_BANDWIDTH_STRATEGY: AtlasBandwidthStrategy = 'primary-high-fps';

/** UI-only presentation options; strategy semantics are owned by `zterm-network::atlas_bandwidth_policy`. */
export const ATLAS_BANDWIDTH_STRATEGY_OPTIONS: readonly AtlasBandwidthStrategyOption[] = Object.freeze([
  {
    strategy: 'uniform-native',
    label: '均匀原画矩形',
    description: '所有窗口保持原始大小比例并排成矩形，帧率与分辨率一致',
  },
  {
    strategy: 'primary-quarter',
    label: '一大四小省带宽',
    description: '主窗口高清原画，从窗口缩为 1/4 面积节省带宽',
  },
  {
    strategy: 'primary-high-fps',
    label: '主高帧 · 从降帧',
    description: '所有窗口保持原画矩形，主窗口高帧率，从窗口降帧率',
  },
  {
    strategy: 'primary-quarter-low-fps',
    label: '一大四小 · 从降帧',
    description: '主窗口高清原画，辅助流缩为 1/4 面积并降低帧率节省带宽',
  },
  {
    strategy: 'extreme-dynamic-scale',
    label: '极弱网动态降分',
    description: '极弱带宽下组合主缩从、从窗降帧，并允许动态梯度降分辨率',
  },
]);

export function resolveAtlasStrategyFromAxes(axes: AtlasStrategyAxes): AtlasBandwidthStrategy {
  return evalNetworkWasm<{ input: AtlasStrategyAxes }, { strategy: AtlasBandwidthStrategy }>(
    'shared_remote_window_atlas_from_axes',
    { input: axes },
  ).strategy;
}

export function decomposeAtlasBandwidthStrategy(
  strategy: AtlasBandwidthStrategy | string | null | undefined,
  fallbackScalingBool?: boolean,
): AtlasStrategyAxes {
  return evalNetworkWasm<{ input: { strategy: AtlasBandwidthStrategy | string | null | undefined; fallbackScalingBool?: boolean } }, AtlasStrategyAxes>(
    'shared_remote_window_atlas_decompose_strategy',
    { input: { strategy, fallbackScalingBool } },
  );
}

export function normalizeAtlasBandwidthStrategy(
  raw: unknown,
  fallbackScalingBool?: boolean,
): AtlasBandwidthStrategy {
  return evalNetworkWasm<{ input: { strategy: unknown; fallbackScalingBool?: boolean } }, { strategy: AtlasBandwidthStrategy }>(
    'shared_remote_window_atlas_normalize_strategy',
    { input: { strategy: raw, fallbackScalingBool } },
  ).strategy;
}

export function resolveAtlasBandwidthStrategySpec(
  strategy: AtlasBandwidthStrategy | string | null | undefined,
  fallbackScalingBool?: boolean,
): AtlasBandwidthStrategySpec {
  return evalNetworkWasm<{ input: { strategy: AtlasBandwidthStrategy | string | null | undefined; fallbackScalingBool?: boolean } }, AtlasBandwidthStrategySpec>(
    'shared_remote_window_atlas_strategy_spec',
    { input: { strategy, fallbackScalingBool } },
  );
}

const STAGE_FONT_TIER_ALIAS_MAP: Readonly<Record<string, RemoteWindowStageFontTierId>> = Object.freeze({
  small: 'small',
  s: 'small',
  standard: 'small',
  std: 'small',
  '1.0': 'small',
  '1.0x': 'small',
  '1.0×': 'small',
  '小': 'small',
  '标准': 'small',
  medium: 'medium',
  m: 'medium',
  '0.8': 'medium',
  '0.8x': 'medium',
  '0.8×': 'medium',
  '中': 'medium',
  large: 'large',
  l: 'large',
  xlarge: 'large',
  xl: 'large',
  '0.6': 'large',
  '0.6x': 'large',
  '0.6×': 'large',
  '大': 'large',
  '特大': 'large',
});

export function normalizeStageFontTierId(raw: unknown): RemoteWindowStageFontTierId {
  return typeof raw === 'string'
    ? (STAGE_FONT_TIER_ALIAS_MAP[raw.trim().toLowerCase()] ?? DEFAULT_REMOTE_WINDOW_STAGE_FONT_TIER)
    : DEFAULT_REMOTE_WINDOW_STAGE_FONT_TIER;
}

export function createDefaultStageFontTierConfig(): RemoteWindowStageFontTierConfig {
  const out = {} as RemoteWindowStageFontTierConfig;
  for (const tier of REMOTE_WINDOW_STAGE_FONT_TIERS) out[tier.id] = { width: tier.defaultWidth, height: tier.defaultHeight };
  return out;
}

function clampDim(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(min, Math.min(max, Math.round(value)))
    : fallback;
}

function roundEvenScaled(base: number, factor: number, min: number, max: number): number {
  const scaled = Math.round((base * factor) / 2) * 2;
  return Math.max(min, Math.min(max, scaled));
}

export function deriveScaledStageFontTierConfig(
  baseStandard: RemoteWindowStageTierDimensions,
): RemoteWindowStageFontTierConfig {
  const baseW = clampDim(baseStandard.width, REMOTE_WINDOW_STAGE_BASE_WIDTH, 240, 2400);
  const baseH = clampDim(baseStandard.height, REMOTE_WINDOW_STAGE_BASE_HEIGHT, 288, 2880);
  return {
    small: { width: baseW, height: baseH },
    medium: {
      width: roundEvenScaled(baseW, 0.8, 240, 2400),
      height: roundEvenScaled(baseH, 0.8, 288, 2880),
    },
    large: {
      width: roundEvenScaled(baseW, 0.6, 240, 2400),
      height: roundEvenScaled(baseH, 0.6, 288, 2880),
    },
  };
}

type LegacyStageFontTierInput = Partial<
  Record<
    RemoteWindowStageFontTierId | 'standard' | 'xlarge',
    Partial<RemoteWindowStageTierDimensions>
  >
>;

export function normalizeStageFontTierConfig(
  raw?: LegacyStageFontTierInput | null,
): RemoteWindowStageFontTierConfig {
  const defaults = createDefaultStageFontTierConfig();
  const buildFromRaw = (input: LegacyStageFontTierInput): RemoteWindowStageFontTierConfig => {
    const hasNewKeys = Boolean(input.small || input.medium);
    const smallCand = input.small ?? input.standard;
    const mediumCand = input.medium ?? (hasNewKeys ? undefined : input.large);
    const largeCand = hasNewKeys ? input.large : input.xlarge;
    return {
      small: {
        width: clampDim(smallCand?.width, defaults.small.width, 240, 2400),
        height: clampDim(smallCand?.height, defaults.small.height, 288, 2880),
      },
      medium: {
        width: clampDim(mediumCand?.width, defaults.medium.width, 240, 2400),
        height: clampDim(mediumCand?.height, defaults.medium.height, 288, 2880),
      },
      large: {
        width: clampDim(largeCand?.width, defaults.large.width, 240, 2400),
        height: clampDim(largeCand?.height, defaults.large.height, 288, 2880),
      },
    };
  };
  return raw && typeof raw === 'object' ? buildFromRaw(raw) : defaults;
}

export function resolveStageFontTierDimensions(
  tier: RemoteWindowStageFontTierId,
  config?: LegacyStageFontTierInput | null,
): RemoteWindowStageTierDimensions {
  const normalized = normalizeStageFontTierConfig(config);
  return normalized[normalizeStageFontTierId(tier)] ?? normalized.small;
}

const STAGE_FONT_TIER_CONFIG_STORAGE_KEY = 'zterm:stage-font-tier-config:v1';
const STAGE_FONT_TIER_SELECTED_STORAGE_KEY = 'zterm:stage-font-tier-selected:v1';
const ATLAS_PRIMARY_SECONDARY_SCALING_STORAGE_KEY = 'zterm:atlas-primary-secondary-scaling:v1';
const ATLAS_BANDWIDTH_STRATEGY_STORAGE_KEY = 'zterm:atlas-bandwidth-strategy:v1';

export const STAGE_FONT_TIER_STORAGE_TABLE = createStorageSchemaTable({
  config: {
    kind: 'custom',
    key: STAGE_FONT_TIER_CONFIG_STORAGE_KEY,
    fallback: createDefaultStageFontTierConfig(),
    parse: (raw): RemoteWindowStageFontTierConfig =>
      raw ? normalizeStageFontTierConfig(JSON.parse(raw)) : createDefaultStageFontTierConfig(),
    serialize: (value: RemoteWindowStageFontTierConfig) =>
      JSON.stringify(normalizeStageFontTierConfig(value)),
  },
  selectedTier: {
    kind: 'custom',
    key: STAGE_FONT_TIER_SELECTED_STORAGE_KEY,
    fallback: DEFAULT_REMOTE_WINDOW_STAGE_FONT_TIER,
    parse: (raw): RemoteWindowStageFontTierId => normalizeStageFontTierId(raw),
    serialize: (value: RemoteWindowStageFontTierId) => normalizeStageFontTierId(value),
  },
  atlasPrimarySecondaryScaling: {
    kind: 'custom',
    key: ATLAS_PRIMARY_SECONDARY_SCALING_STORAGE_KEY,
    fallback: DEFAULT_ATLAS_PRIMARY_SECONDARY_SCALING,
    parse: (raw): boolean => (
      raw === 'false' || raw === '0'
        ? false
        : raw === 'true' || raw === '1'
          ? true
          : DEFAULT_ATLAS_PRIMARY_SECONDARY_SCALING
    ),
    serialize: (value: boolean) => (value ? 'true' : 'false'),
  },
  atlasBandwidthStrategy: {
    kind: 'custom',
    key: ATLAS_BANDWIDTH_STRATEGY_STORAGE_KEY,
    fallback: DEFAULT_ATLAS_BANDWIDTH_STRATEGY,
    parse: (raw): AtlasBandwidthStrategy => normalizeAtlasBandwidthStrategy(raw),
    serialize: (value: AtlasBandwidthStrategy) => normalizeAtlasBandwidthStrategy(value),
  },
});

export function readStageFontTierConfig(): RemoteWindowStageFontTierConfig {
  return normalizeStageFontTierConfig(STAGE_FONT_TIER_STORAGE_TABLE.config.read());
}

export function writeStageFontTierConfig(
  config: LegacyStageFontTierInput,
): RemoteWindowStageFontTierConfig {
  const normalized = normalizeStageFontTierConfig(config);
  STAGE_FONT_TIER_STORAGE_TABLE.config.write(normalized);
  return normalized;
}

export function readSelectedStageFontTier(): RemoteWindowStageFontTierId {
  return normalizeStageFontTierId(STAGE_FONT_TIER_STORAGE_TABLE.selectedTier.read());
}

export function writeSelectedStageFontTier(tier: RemoteWindowStageFontTierId | string): void {
  STAGE_FONT_TIER_STORAGE_TABLE.selectedTier.write(normalizeStageFontTierId(tier));
}

export function readAtlasPrimarySecondaryScaling(): boolean {
  return STAGE_FONT_TIER_STORAGE_TABLE.atlasPrimarySecondaryScaling.read();
}

export function writeAtlasPrimarySecondaryScaling(enabled: boolean): void {
  STAGE_FONT_TIER_STORAGE_TABLE.atlasPrimarySecondaryScaling.write(Boolean(enabled));
}

export function readAtlasBandwidthStrategy(): AtlasBandwidthStrategy {
  const raw = STAGE_FONT_TIER_STORAGE_TABLE.atlasBandwidthStrategy.read();
  return normalizeAtlasBandwidthStrategy(raw);
}

export function writeAtlasBandwidthStrategy(strategy: AtlasBandwidthStrategy | string): AtlasBandwidthStrategy {
  const normalized = normalizeAtlasBandwidthStrategy(strategy);
  STAGE_FONT_TIER_STORAGE_TABLE.atlasBandwidthStrategy.write(normalized);
  const spec = resolveAtlasBandwidthStrategySpec(normalized);
  STAGE_FONT_TIER_STORAGE_TABLE.atlasPrimarySecondaryScaling.write(spec.primarySecondaryScaling);
  return normalized;
}

// ─── Static Stage Page & Same-App Multi-Window Layout Operators ──────────────

export interface StageRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}


export function isWindowOnActiveTransmissionPage(
  candidate: {
    readonly width: number;
    readonly height: number;
    readonly x?: number;
    readonly y?: number;
    readonly displayId?: string | null;
    readonly isOnScreen?: boolean;
  },
  activeDisplayBounds?: StageRect | null,
  activeDisplayId?: string | null,
): boolean {
  const wantDisp = activeDisplayId?.trim();
  const candDisp = candidate.displayId?.trim();
  const displayOk = !(wantDisp && candDisp && wantDisp !== candDisp);
  const visibleOk = candidate.isOnScreen !== false
    && candidate.width >= 200
    && candidate.height >= 160;
  const hasBounds = Boolean(
    activeDisplayBounds
    && activeDisplayBounds.width > 0
    && activeDisplayBounds.height > 0
    && typeof candidate.x === 'number'
    && typeof candidate.y === 'number'
    && Number.isFinite(candidate.x)
    && Number.isFinite(candidate.y),
  );
  const cx = hasBounds ? candidate.x! + candidate.width * 0.5 : 0;
  const cy = hasBounds ? candidate.y! + candidate.height * 0.5 : 0;
  const inCenter = !hasBounds || (
    cx >= activeDisplayBounds!.x
    && cx <= activeDisplayBounds!.x + activeDisplayBounds!.width
    && cy >= activeDisplayBounds!.y
    && cy <= activeDisplayBounds!.y + activeDisplayBounds!.height
  );
  return displayOk && visibleOk && inCenter;
}

export { VIRTUAL_DISPLAY_RESOLUTION_PRESETS };
