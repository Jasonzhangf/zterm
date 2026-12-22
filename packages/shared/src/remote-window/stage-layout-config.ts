import { createStorageSchemaTable } from '../fsm/storage-schema-table';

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
