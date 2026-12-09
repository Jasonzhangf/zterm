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
    defaultWidth: Math.round(REMOTE_WINDOW_STAGE_BASE_WIDTH * 2.0),
    defaultHeight: Math.round(REMOTE_WINDOW_STAGE_BASE_HEIGHT * 2.0),
  },
] as const;

export const DEFAULT_REMOTE_WINDOW_STAGE_FONT_TIER: RemoteWindowStageFontTierId = 'standard';

export function createDefaultStageFontTierConfig(): RemoteWindowStageFontTierConfig {
  return {
    xlarge: { width: 400, height: 480 },
    large: { width: 600, height: 720 },
    standard: { width: 800, height: 960 },
  };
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
  return {
    xlarge: {
      width: clampDim(raw.xlarge?.width, defaults.xlarge.width, 240, 2400),
      height: clampDim(raw.xlarge?.height, defaults.xlarge.height, 288, 2880),
    },
    large: {
      width: clampDim(raw.large?.width, defaults.large.width, 240, 2400),
      height: clampDim(raw.large?.height, defaults.large.height, 288, 2880),
    },
    standard: {
      width: clampDim(raw.standard?.width, defaults.standard.width, 240, 2400),
      height: clampDim(raw.standard?.height, defaults.standard.height, 288, 2880),
    },
  };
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

export function readStageFontTierConfig(): RemoteWindowStageFontTierConfig {
  if (typeof window === 'undefined') return createDefaultStageFontTierConfig();
  try {
    const raw = window.localStorage.getItem(STAGE_FONT_TIER_CONFIG_STORAGE_KEY);
    if (!raw) return createDefaultStageFontTierConfig();
    return normalizeStageFontTierConfig(JSON.parse(raw));
  } catch {
    return createDefaultStageFontTierConfig();
  }
}

export function writeStageFontTierConfig(
  config: RemoteWindowStageFontTierConfig,
): RemoteWindowStageFontTierConfig {
  const normalized = normalizeStageFontTierConfig(config);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STAGE_FONT_TIER_CONFIG_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      // ignore storage errors
    }
  }
  return normalized;
}

export function readSelectedStageFontTier(): RemoteWindowStageFontTierId {
  if (typeof window === 'undefined') return DEFAULT_REMOTE_WINDOW_STAGE_FONT_TIER;
  try {
    const raw = window.localStorage.getItem(STAGE_FONT_TIER_SELECTED_STORAGE_KEY);
    if (raw === 'xlarge' || raw === 'large' || raw === 'standard') {
      return raw;
    }
  } catch {
    // ignore
  }
  return DEFAULT_REMOTE_WINDOW_STAGE_FONT_TIER;
}

export function writeSelectedStageFontTier(tier: RemoteWindowStageFontTierId): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STAGE_FONT_TIER_SELECTED_STORAGE_KEY, tier);
  } catch {
    // ignore
  }
}
