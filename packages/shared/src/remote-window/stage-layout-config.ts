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

// @table:ui object=VirtualDisplaySizeValidation kind=resolution_presets module=stage_layout_config
export const VIRTUAL_DISPLAY_RESOLUTION_PRESETS: readonly VirtualDisplayResolutionPreset[] = Object.freeze([
  { id: 'portrait-600x800', label: '竖屏 600×800', width: 600, height: 800, orientation: 'portrait', isDefault: true },
  { id: 'portrait-720x960', label: '竖屏 720×960', width: 720, height: 960, orientation: 'portrait', isDefault: false },
  { id: 'portrait-900x1200', label: '竖屏 900×1200', width: 900, height: 1200, orientation: 'portrait', isDefault: false },
  { id: 'portrait-1080x1440', label: '竖屏 1080×1440', width: 1080, height: 1440, orientation: 'portrait', isDefault: false },
  { id: 'portrait-1200x1600', label: '竖屏 1200×1600', width: 1200, height: 1600, orientation: 'portrait', isDefault: false },
  { id: 'landscape-1280x800', label: '横屏 1280×800', width: 1280, height: 800, orientation: 'landscape', isDefault: false },
  { id: '4k-3840x2160', label: '4K 3840×2160', width: 3840, height: 2160, orientation: 'landscape', isDefault: false },
]);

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

export interface AtlasStrategyAxesRule extends AtlasStrategyAxes {
  readonly strategy: AtlasBandwidthStrategy;
}

export type AtlasPackingModeWire = 'uniform-native' | 'primary-quarter';

export interface AtlasBandwidthStrategyRule {
  readonly strategy: AtlasBandwidthStrategy;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly packingMode: AtlasPackingModeWire;
  readonly primarySecondaryScaling: boolean;
  readonly secondaryFpsThrottle: boolean;
  readonly secondaryFpsDivisor: number;
  readonly allowDynamicResolutionScale: boolean;
  readonly minDynamicScalePct: number;
}

export const DEFAULT_ATLAS_BANDWIDTH_STRATEGY: AtlasBandwidthStrategy = 'primary-high-fps';

// @table:decisions object=AtlasBandwidthStrategyPolicy module=stage_layout_config
export const ATLAS_BANDWIDTH_STRATEGY_RULES: readonly AtlasBandwidthStrategyRule[] = Object.freeze([
  {
    strategy: 'uniform-native',
    label: '均匀原画矩形',
    shortLabel: '均匀原画',
    description: '所有窗口保持原始大小比例并排成矩形，帧率与分辨率一致',
    packingMode: 'uniform-native',
    primarySecondaryScaling: false,
    secondaryFpsThrottle: false,
    secondaryFpsDivisor: 1,
    allowDynamicResolutionScale: false,
    minDynamicScalePct: 100,
  },
  {
    strategy: 'primary-quarter',
    label: '一大四小省带宽',
    shortLabel: '一大四小',
    description: '主窗口高清原画，从窗口缩为 1/4 面积节省带宽',
    packingMode: 'primary-quarter',
    primarySecondaryScaling: true,
    secondaryFpsThrottle: false,
    secondaryFpsDivisor: 1,
    allowDynamicResolutionScale: false,
    minDynamicScalePct: 100,
  },
  {
    strategy: 'primary-high-fps',
    label: '主高帧 · 从降帧',
    shortLabel: '主高从低帧',
    description: '所有窗口保持原画矩形，主窗口高帧率，从窗口降帧率',
    packingMode: 'uniform-native',
    primarySecondaryScaling: false,
    secondaryFpsThrottle: true,
    secondaryFpsDivisor: 3,
    allowDynamicResolutionScale: false,
    minDynamicScalePct: 100,
  },
  {
    strategy: 'primary-quarter-low-fps',
    label: '一大四小 · 从降帧',
    shortLabel: '缩放+降帧',
    description: '主窗口高清原画，辅助流缩为 1/4 面积并降低帧率节省带宽',
    packingMode: 'primary-quarter',
    primarySecondaryScaling: true,
    secondaryFpsThrottle: true,
    secondaryFpsDivisor: 3,
    allowDynamicResolutionScale: false,
    minDynamicScalePct: 100,
  },
  {
    strategy: 'extreme-dynamic-scale',
    label: '极弱网动态降分',
    shortLabel: '动态降分',
    description: '极弱带宽下组合主缩从、从窗降帧，并允许动态梯度降分辨率',
    packingMode: 'primary-quarter',
    primarySecondaryScaling: true,
    secondaryFpsThrottle: true,
    secondaryFpsDivisor: 4,
    allowDynamicResolutionScale: true,
    minDynamicScalePct: 50,
  },
]);

// @table:decisions object=AtlasBandwidthStrategyPolicy module=stage_layout_config
export const ATLAS_STRATEGY_AXES_TABLE: readonly AtlasStrategyAxesRule[] = Object.freeze([
  { secondaryQuarterScale: false, secondaryLowFps: false, dynamicWeakNetScale: false, strategy: 'uniform-native' },
  { secondaryQuarterScale: true, secondaryLowFps: false, dynamicWeakNetScale: false, strategy: 'primary-quarter' },
  { secondaryQuarterScale: false, secondaryLowFps: true, dynamicWeakNetScale: false, strategy: 'primary-high-fps' },
  { secondaryQuarterScale: true, secondaryLowFps: true, dynamicWeakNetScale: false, strategy: 'primary-quarter-low-fps' },
  { secondaryQuarterScale: false, secondaryLowFps: false, dynamicWeakNetScale: true, strategy: 'extreme-dynamic-scale' },
  { secondaryQuarterScale: true, secondaryLowFps: false, dynamicWeakNetScale: true, strategy: 'extreme-dynamic-scale' },
  { secondaryQuarterScale: false, secondaryLowFps: true, dynamicWeakNetScale: true, strategy: 'extreme-dynamic-scale' },
  { secondaryQuarterScale: true, secondaryLowFps: true, dynamicWeakNetScale: true, strategy: 'extreme-dynamic-scale' },
]);

const ATLAS_BANDWIDTH_STRATEGY_ALIAS_MAP: Readonly<Record<string, AtlasBandwidthStrategy>> = Object.freeze({
  'uniform-native': 'uniform-native',
  uniform_native: 'uniform-native',
  uniform: 'uniform-native',
  'primary-quarter': 'primary-quarter',
  primary_quarter: 'primary-quarter',
  'primary-plus-quarter': 'primary-quarter',
  primary_plus_quarter: 'primary-quarter',
  'primary-high-fps': 'primary-high-fps',
  primary_high_fps: 'primary-high-fps',
  'high-primary-fps': 'primary-high-fps',
  'primary-quarter-low-fps': 'primary-quarter-low-fps',
  primary_quarter_low_fps: 'primary-quarter-low-fps',
  'quarter-low-fps': 'primary-quarter-low-fps',
  'extreme-dynamic-scale': 'extreme-dynamic-scale',
  extreme_dynamic_scale: 'extreme-dynamic-scale',
  'dynamic-scale': 'extreme-dynamic-scale',
});

const ATLAS_STRATEGY_TABLES = {
  rules: ATLAS_BANDWIDTH_STRATEGY_RULES,
  axes: ATLAS_STRATEGY_AXES_TABLE,
  aliases: ATLAS_BANDWIDTH_STRATEGY_ALIAS_MAP,
} as const;

export function resolveAtlasStrategyFromAxes(axes: AtlasStrategyAxes): AtlasBandwidthStrategy {
  return evalNetworkWasm<{ table: typeof ATLAS_STRATEGY_TABLES; input: AtlasStrategyAxes }, { strategy: AtlasBandwidthStrategy }>(
    'shared_remote_window_atlas_from_axes',
    { table: ATLAS_STRATEGY_TABLES, input: axes },
  ).strategy;
}

export function decomposeAtlasBandwidthStrategy(
  strategy: AtlasBandwidthStrategy | string | null | undefined,
  fallbackScalingBool?: boolean,
): AtlasStrategyAxes {
  return evalNetworkWasm<{ table: typeof ATLAS_STRATEGY_TABLES; input: { strategy: AtlasBandwidthStrategy | string | null | undefined; fallbackScalingBool?: boolean } }, AtlasStrategyAxes>(
    'shared_remote_window_atlas_decompose_strategy',
    { table: ATLAS_STRATEGY_TABLES, input: { strategy, fallbackScalingBool } },
  );
}

export function normalizeAtlasBandwidthStrategy(
  raw: unknown,
  fallbackScalingBool?: boolean,
): AtlasBandwidthStrategy {
  return evalNetworkWasm<{ table: typeof ATLAS_STRATEGY_TABLES; input: { strategy: unknown; fallbackScalingBool?: boolean } }, { strategy: AtlasBandwidthStrategy }>(
    'shared_remote_window_atlas_normalize_strategy',
    { table: ATLAS_STRATEGY_TABLES, input: { strategy: raw, fallbackScalingBool } },
  ).strategy;
}

export function resolveAtlasBandwidthStrategySpec(
  strategy: AtlasBandwidthStrategy | string | null | undefined,
  fallbackScalingBool?: boolean,
): AtlasBandwidthStrategyRule {
  return evalNetworkWasm<{ table: typeof ATLAS_STRATEGY_TABLES; input: { strategy: AtlasBandwidthStrategy | string | null | undefined; fallbackScalingBool?: boolean } }, AtlasBandwidthStrategyRule>(
    'shared_remote_window_atlas_strategy_spec',
    { table: ATLAS_STRATEGY_TABLES, input: { strategy, fallbackScalingBool } },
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
  if (typeof raw !== 'string') return DEFAULT_REMOTE_WINDOW_STAGE_FONT_TIER;
  return STAGE_FONT_TIER_ALIAS_MAP[raw.trim().toLowerCase()] ?? DEFAULT_REMOTE_WINDOW_STAGE_FONT_TIER;
}

export function createDefaultStageFontTierConfig(): RemoteWindowStageFontTierConfig {
  const out = {} as RemoteWindowStageFontTierConfig;
  for (const tier of REMOTE_WINDOW_STAGE_FONT_TIERS) {
    out[tier.id] = { width: tier.defaultWidth, height: tier.defaultHeight };
  }
  return out;
}

function clampDim(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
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
  if (!raw || typeof raw !== 'object') return defaults;
  const hasNewKeys = Boolean(raw.small || raw.medium);
  const smallCand = raw.small ?? raw.standard;
  const mediumCand = raw.medium ?? (hasNewKeys ? undefined : raw.large);
  const largeCand = hasNewKeys ? raw.large : raw.xlarge;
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
    parse: (raw): boolean => {
      if (raw === 'false' || raw === '0') return false;
      if (raw === 'true' || raw === '1') return true;
      return DEFAULT_ATLAS_PRIMARY_SECONDARY_SCALING;
    },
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
  if (candidate.isOnScreen === false) return false;
  if (!(candidate.width >= 200 && candidate.height >= 160)) return false;
  const wantDisp = activeDisplayId?.trim();
  const candDisp = candidate.displayId?.trim();
  if (wantDisp && candDisp && wantDisp !== candDisp) {
    return false;
  }
  if (
    activeDisplayBounds
    && activeDisplayBounds.width > 0
    && activeDisplayBounds.height > 0
    && typeof candidate.x === 'number'
    && typeof candidate.y === 'number'
    && Number.isFinite(candidate.x)
    && Number.isFinite(candidate.y)
  ) {
    const cx = candidate.x + candidate.width * 0.5;
    const cy = candidate.y + candidate.height * 0.5;
    const inCenter =
      cx >= activeDisplayBounds.x
      && cx <= activeDisplayBounds.x + activeDisplayBounds.width
      && cy >= activeDisplayBounds.y
      && cy <= activeDisplayBounds.y + activeDisplayBounds.height;
    if (!inCenter) return false;
  }
  return true;
}
