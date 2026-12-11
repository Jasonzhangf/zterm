import { createStorageSchemaTable } from '../fsm/storage-schema-table';

export type RemoteWindowStageFontTierId = 'xlarge' | 'large' | 'standard';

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

/** Canonical APP window aspect ratio: 10:12 (width / height). */
export const REMOTE_WINDOW_STAGE_ASPECT_WIDTH = 10;
export const REMOTE_WINDOW_STAGE_ASPECT_HEIGHT = 12;
export const REMOTE_WINDOW_STAGE_ASPECT_RATIO =
  REMOTE_WINDOW_STAGE_ASPECT_WIDTH / REMOTE_WINDOW_STAGE_ASPECT_HEIGHT;

/** Base 1:1 logical dimensions (exact 10:12 ratio). */
export const REMOTE_WINDOW_STAGE_BASE_WIDTH = 400;
export const REMOTE_WINDOW_STAGE_BASE_HEIGHT = 480;

export const REMOTE_WINDOW_STAGE_FONT_TIERS: readonly RemoteWindowStageFontTierMeta[] = [
  {
    id: 'xlarge',
    label: '特大',
    ratioLabel: '1:1',
    scale: 1.0,
    defaultWidth: REMOTE_WINDOW_STAGE_BASE_WIDTH,
    defaultHeight: REMOTE_WINDOW_STAGE_BASE_HEIGHT,
  },
  {
    id: 'large',
    label: '大',
    ratioLabel: '1.5:1',
    scale: 1.5,
    defaultWidth: Math.round(REMOTE_WINDOW_STAGE_BASE_WIDTH * 1.5),
    defaultHeight: Math.round(REMOTE_WINDOW_STAGE_BASE_HEIGHT * 1.5),
  },
  {
    id: 'standard',
    label: '标准',
    ratioLabel: '2:1',
    scale: 2.0,
    defaultWidth: 900,
    defaultHeight: 1000,
  },
] as const;

export const DEFAULT_REMOTE_WINDOW_STAGE_FONT_TIER: RemoteWindowStageFontTierId = 'standard';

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

export function normalizeStageFontTierConfig(
  raw?: Partial<Record<RemoteWindowStageFontTierId, Partial<RemoteWindowStageTierDimensions>>> | null,
): RemoteWindowStageFontTierConfig {
  const defaults = createDefaultStageFontTierConfig();
  if (!raw || typeof raw !== 'object') return defaults;
  const out = {} as RemoteWindowStageFontTierConfig;
  for (const tier of REMOTE_WINDOW_STAGE_FONT_TIERS) {
    const candidate = raw[tier.id];
    const base = defaults[tier.id];
    out[tier.id] = {
      width: clampDim(candidate?.width, base.width, 240, 2400),
      height: clampDim(candidate?.height, base.height, 288, 2880),
    };
  }
  return out;
}

export function resolveStageFontTierDimensions(
  tier: RemoteWindowStageFontTierId,
  config?: RemoteWindowStageFontTierConfig | null,
): RemoteWindowStageTierDimensions {
  const normalized = normalizeStageFontTierConfig(config);
  return normalized[tier] ?? normalized.standard;
}

const STAGE_FONT_TIER_CONFIG_STORAGE_KEY = 'zterm:stage-font-tier-config:v1';
const STAGE_FONT_TIER_SELECTED_STORAGE_KEY = 'zterm:stage-font-tier-selected:v1';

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
    kind: 'enum',
    key: STAGE_FONT_TIER_SELECTED_STORAGE_KEY,
    fallback: DEFAULT_REMOTE_WINDOW_STAGE_FONT_TIER,
    allowed: ['xlarge', 'large', 'standard'] as const,
  },
});

export function readStageFontTierConfig(): RemoteWindowStageFontTierConfig {
  return normalizeStageFontTierConfig(STAGE_FONT_TIER_STORAGE_TABLE.config.read());
}

export function writeStageFontTierConfig(
  config: RemoteWindowStageFontTierConfig,
): RemoteWindowStageFontTierConfig {
  const normalized = normalizeStageFontTierConfig(config);
  STAGE_FONT_TIER_STORAGE_TABLE.config.write(normalized);
  return normalized;
}

export function readSelectedStageFontTier(): RemoteWindowStageFontTierId {
  return STAGE_FONT_TIER_STORAGE_TABLE.selectedTier.read();
}

export function writeSelectedStageFontTier(tier: RemoteWindowStageFontTierId): void {
  STAGE_FONT_TIER_STORAGE_TABLE.selectedTier.write(tier);
}
