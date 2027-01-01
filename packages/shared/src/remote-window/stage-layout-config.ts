import { VIRTUAL_DISPLAY_RESOLUTION_PRESETS } from './stage-layout-config.tables.generated';
// @policy-table
import { evalV3ChipCold, makeV3Chip } from '../chips/v3-chip-wasm.js';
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

export {
  ATLAS_EFFECTIVE_MODE_RULES,
  ATLAS_POLICY_OVERRIDE_OPTIONS,
  DEFAULT_ATLAS_POLICY_OVERRIDE,
  normalizeAtlasPolicyOverride,
  resolveEffectiveAtlasMode,
  type AtlasPolicyOverride,
  type AtlasPolicyOverrideOption,
  type AtlasRouteKind,
  type EffectiveAtlasMode,
  type EffectiveAtlasModeFacts,
  type EffectiveAtlasModeRule,
} from './atlas-policy-config';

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

const evalStageMiscChip = makeV3Chip<
  Record<string, unknown>,
  Record<string, unknown>
>('remote_window_stage_misc_eval');

export function resolveAtlasStrategyFromAxes(axes: AtlasStrategyAxes): AtlasBandwidthStrategy {
  return (evalStageMiscChip({ op: 'atlas-strategy', ...axes }) as { strategy: AtlasBandwidthStrategy }).strategy;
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

export function normalizeStageFontTierId(raw: unknown): RemoteWindowStageFontTierId {
  const out = evalStageMiscChip({
    op: 'normalize-font-tier',
    raw: (typeof raw === 'string' && raw) || null,
  }) as { tier: RemoteWindowStageFontTierId };
  return out.tier;
}

export function createDefaultStageFontTierConfig(): RemoteWindowStageFontTierConfig {
  return {
    small: { width: REMOTE_WINDOW_STAGE_BASE_WIDTH, height: REMOTE_WINDOW_STAGE_BASE_HEIGHT },
    medium: { width: 720, height: 800 },
    large: { width: 540, height: 600 },
  };
}

function clampDim(value: unknown, fallback: number, min: number, max: number): number {
  const isValid = typeof value === 'number' && Number.isFinite(value);
  return (isValid && Math.max(min, Math.min(max, Math.round(value)))) || fallback;
}

export function deriveScaledStageFontTierConfig(
  baseStandard: RemoteWindowStageTierDimensions,
): RemoteWindowStageFontTierConfig {
  const baseW = clampDim(baseStandard.width, REMOTE_WINDOW_STAGE_BASE_WIDTH, 240, 2400);
  const baseH = clampDim(baseStandard.height, REMOTE_WINDOW_STAGE_BASE_HEIGHT, 288, 2880);
  return evalV3ChipCold<
    { readonly op: 'derive-font-tier-config'; readonly baseW: number; readonly baseH: number },
    RemoteWindowStageFontTierConfig
  >('remote_window_stage_misc_eval', {
    op: 'derive-font-tier-config',
    baseW,
    baseH,
  });
}

type LegacyStageFontTierInput = Partial<
  Record<
    RemoteWindowStageFontTierId | 'standard' | 'xlarge',
    Partial<RemoteWindowStageTierDimensions>
  >
>;

function buildNormalizedStageFontTierConfig(input: LegacyStageFontTierInput): RemoteWindowStageFontTierConfig {
  const defaults = createDefaultStageFontTierConfig();
  const hasNewKeys = Boolean(input.small || input.medium);
  const smallCand = input.small ?? input.standard;
  const mediumCand = input.medium ?? ((!hasNewKeys && input.large) || undefined);
  const largeCand = (hasNewKeys && input.large) || input.xlarge;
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
}

export function normalizeStageFontTierConfig(
  raw?: LegacyStageFontTierInput | null,
): RemoteWindowStageFontTierConfig {
  const validObj = Boolean(raw && typeof raw === 'object');
  return (validObj && buildNormalizedStageFontTierConfig(raw!)) || createDefaultStageFontTierConfig();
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
const ATLAS_BANDWIDTH_STRATEGY_STORAGE_KEY = 'zterm:atlas-bandwidth-strategy:v1';

function parseStageFontTierConfigStorage(raw: string | null): RemoteWindowStageFontTierConfig {
  return (raw && normalizeStageFontTierConfig(JSON.parse(raw))) || createDefaultStageFontTierConfig();
}

function serializeStageFontTierConfigStorage(value: RemoteWindowStageFontTierConfig): string {
  return JSON.stringify(normalizeStageFontTierConfig(value));
}

function serializeStageFontTierId(value: RemoteWindowStageFontTierId): string {
  return normalizeStageFontTierId(value);
}

function serializeAtlasStrategy(value: AtlasBandwidthStrategy): string {
  return normalizeAtlasBandwidthStrategy(value);
}

export const STAGE_FONT_TIER_STORAGE_TABLE = createStorageSchemaTable({
  config: {
    kind: 'custom',
    key: STAGE_FONT_TIER_CONFIG_STORAGE_KEY,
    fallback: createDefaultStageFontTierConfig(),
    parse: parseStageFontTierConfigStorage,
    serialize: serializeStageFontTierConfigStorage,
  },
  selectedTier: {
    kind: 'custom',
    key: STAGE_FONT_TIER_SELECTED_STORAGE_KEY,
    fallback: DEFAULT_REMOTE_WINDOW_STAGE_FONT_TIER,
    parse: normalizeStageFontTierId,
    serialize: serializeStageFontTierId,
  },
  atlasBandwidthStrategy: {
    kind: 'custom',
    key: ATLAS_BANDWIDTH_STRATEGY_STORAGE_KEY,
    fallback: DEFAULT_ATLAS_BANDWIDTH_STRATEGY,
    parse: normalizeAtlasBandwidthStrategy,
    serialize: serializeAtlasStrategy,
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
  return resolveAtlasBandwidthStrategySpec(readAtlasBandwidthStrategy()).primarySecondaryScaling;
}

const SCALING_BOOL_TO_STRATEGY: Readonly<Record<'true' | 'false', AtlasBandwidthStrategy>> = {
  true: 'primary-quarter',
  false: 'uniform-native',
};

export function writeAtlasPrimarySecondaryScaling(enabled: boolean): void {
  writeAtlasBandwidthStrategy(SCALING_BOOL_TO_STRATEGY[String(Boolean(enabled)) as 'true' | 'false']);
}

export function readAtlasBandwidthStrategy(): AtlasBandwidthStrategy {
  const raw = STAGE_FONT_TIER_STORAGE_TABLE.atlasBandwidthStrategy.read();
  return normalizeAtlasBandwidthStrategy(raw);
}

export function writeAtlasBandwidthStrategy(strategy: AtlasBandwidthStrategy | string): AtlasBandwidthStrategy {
  const normalized = normalizeAtlasBandwidthStrategy(strategy);
  STAGE_FONT_TIER_STORAGE_TABLE.atlasBandwidthStrategy.write(normalized);
  return normalized;
}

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
  const out = evalStageMiscChip({
    op: 'window-on-active-page',
    width: candidate.width,
    height: candidate.height,
    x: candidate.x ?? null,
    y: candidate.y ?? null,
    displayId: candidate.displayId ?? null,
    isOnScreen: candidate.isOnScreen ?? null,
    activeDisplayBounds: activeDisplayBounds ?? null,
    activeDisplayId: activeDisplayId ?? null,
  }) as { onActivePage: boolean };
  return out.onActivePage;
}

export { VIRTUAL_DISPLAY_RESOLUTION_PRESETS };
