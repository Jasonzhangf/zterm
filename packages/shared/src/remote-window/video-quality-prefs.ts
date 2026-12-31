// @policy-table
/**
 * Single client-side preference schema for remote-window video quality & codec.
 *
 * Host capabilities and active effective values come exclusively from `HostStreamControl`.
 * Each client persists its own network-appropriate request preferences here under one
 * canonical storage key (`zterm:remote-window-video-prefs:v1`).
 */
import { createStorageSchemaTable, resolveDefaultBrowserStorage } from '../fsm/storage-schema-table';
import type { RemoteWindowQualityPreset } from './remote-window-semantics';
import type { RemoteWindowResolutionMode } from './remote-window-abr';

export const REMOTE_WINDOW_VIDEO_PREFS_STORAGE_KEY = 'zterm:remote-window-video-prefs:v1';

export type SharedRemoteWindowBitrateTier = 'ultra-good' | 'good' | 'ok' | 'smooth';
export type SharedRemoteWindowVideoPreference = 'smooth' | 'quality';
export type SharedRemoteWindowVideoCodecPreference = 'auto' | 'h265' | 'h264' | 'vp8' | 'av1' | 'vp9';
export type SharedRemoteWindowMaxFrameRate = 15 | 30 | 60 | 90 | 120 | 144;

export interface RemoteWindowVideoPrefs {
  readonly preset: RemoteWindowQualityPreset;
  readonly bitrateTier: SharedRemoteWindowBitrateTier;
  readonly preference: SharedRemoteWindowVideoPreference;
  readonly resolutionScale: RemoteWindowResolutionMode;
  readonly videoCodec: SharedRemoteWindowVideoCodecPreference;
  readonly maxFrameRateFps: SharedRemoteWindowMaxFrameRate;
  readonly maxBitrateCapMbps: number | null;
  readonly keyframeIntervalSec: number | null;
  readonly perTargetCaps: Readonly<Record<string, number>>;
}

export const DEFAULT_REMOTE_WINDOW_VIDEO_PREFS: RemoteWindowVideoPrefs = Object.freeze({
  preset: 'balanced',
  bitrateTier: 'good',
  preference: 'quality',
  resolutionScale: 'native',
  videoCodec: 'auto',
  maxFrameRateFps: 60,
  maxBitrateCapMbps: null,
  keyframeIntervalSec: null,
  perTargetCaps: Object.freeze({}),
});

const ALLOWED_PRESETS: Readonly<Record<string, RemoteWindowQualityPreset>> = Object.freeze({
  sharp: 'sharp',
  balanced: 'balanced',
  smooth: 'smooth',
});

const ALLOWED_BITRATE_TIERS: Readonly<Record<string, SharedRemoteWindowBitrateTier>> = Object.freeze({
  'ultra-good': 'ultra-good',
  good: 'good',
  ok: 'ok',
  smooth: 'smooth',
});

const ALLOWED_PREFERENCES: Readonly<Record<string, SharedRemoteWindowVideoPreference>> = Object.freeze({
  smooth: 'smooth',
  quality: 'quality',
});

const ALLOWED_RESOLUTIONS: Readonly<Record<string, RemoteWindowResolutionMode>> = Object.freeze({
  native: 'native',
  '2160p': '2160p',
  '1080p': '1080p',
  '720p': '720p',
  half: 'half',
});

const ALLOWED_CODECS: Readonly<Record<string, SharedRemoteWindowVideoCodecPreference>> = Object.freeze({
  auto: 'auto',
  h265: 'h265',
  hevc: 'h265',
  h264: 'h264',
  vp8: 'vp8',
  av1: 'av1',
  vp9: 'vp9',
});

const ALLOWED_FPS: Readonly<Record<number, SharedRemoteWindowMaxFrameRate>> = Object.freeze({
  15: 15,
  30: 30,
  60: 60,
  90: 90,
  120: 120,
  144: 144,
});

function pickFinitePositive(raw: unknown): number {
  return Number(typeof raw === 'number' && Number.isFinite(raw) && raw > 0);
}

function normalizeCapMbps(raw: unknown): number | null {
  const table: readonly (number | null)[] = [null, Math.max(0.5, Math.min(45, Math.round(Number(raw) * 10) / 10))];
  return table[pickFinitePositive(raw)] ?? null;
}

function normalizeKeyframeSec(raw: unknown): number | null {
  const table: readonly (number | null)[] = [null, Math.max(1, Math.min(60, Math.round(Number(raw))))];
  return table[pickFinitePositive(raw)] ?? null;
}

function asString(raw: unknown): string {
  return String(raw ?? '');
}

function asRecord(raw: unknown): Record<string, unknown> {
  const ok = Number(Boolean(raw) && typeof raw === 'object' && !Array.isArray(raw));
  const table: readonly Record<string, unknown>[] = [{}, raw as Record<string, unknown>];
  return table[ok] ?? {};
}

function mergeCapEntry(acc: Record<string, number>, entry: readonly [string, unknown]): Record<string, number> {
  const clean = normalizeCapMbps(entry[1]);
  const trimmed = entry[0].trim();
  const valid = Number(clean !== null && trimmed.length > 0);
  const next = Object.assign({}, acc, { [trimmed]: clean as number });
  const table: readonly Record<string, number>[] = [acc, next];
  return table[valid] ?? acc;
}

function normalizePerTargetCaps(raw: unknown): Record<string, number> {
  return Object.entries(asRecord(raw)).reduce(mergeCapEntry, {} as Record<string, number>);
}

export function normalizeRemoteWindowVideoPrefs(
  raw: Partial<RemoteWindowVideoPrefs> | Record<string, unknown> | null | undefined,
): RemoteWindowVideoPrefs {
  const src = asRecord(raw);
  return {
    preset: ALLOWED_PRESETS[asString(src.preset)] ?? DEFAULT_REMOTE_WINDOW_VIDEO_PREFS.preset,
    bitrateTier: ALLOWED_BITRATE_TIERS[asString(src.bitrateTier)] ?? DEFAULT_REMOTE_WINDOW_VIDEO_PREFS.bitrateTier,
    preference: ALLOWED_PREFERENCES[asString(src.preference)] ?? DEFAULT_REMOTE_WINDOW_VIDEO_PREFS.preference,
    resolutionScale: ALLOWED_RESOLUTIONS[asString(src.resolutionScale)] ?? DEFAULT_REMOTE_WINDOW_VIDEO_PREFS.resolutionScale,
    videoCodec: ALLOWED_CODECS[asString(src.videoCodec)] ?? DEFAULT_REMOTE_WINDOW_VIDEO_PREFS.videoCodec,
    maxFrameRateFps: ALLOWED_FPS[Number(src.maxFrameRateFps)] ?? DEFAULT_REMOTE_WINDOW_VIDEO_PREFS.maxFrameRateFps,
    maxBitrateCapMbps: normalizeCapMbps(src.maxBitrateCapMbps),
    keyframeIntervalSec: normalizeKeyframeSec(src.keyframeIntervalSec),
    perTargetCaps: normalizePerTargetCaps(src.perTargetCaps),
  };
}

function parseJsonSafe(raw: string | null | undefined): Record<string, unknown> {
  try {
    return asRecord(JSON.parse(asString(raw || '{}')));
  } catch {
    return {};
  }
}

function readLegacyVideoPrefsSeed(storage?: Pick<Storage, 'getItem'> | null): RemoteWindowVideoPrefs {
  const macPrefs = parseJsonSafe(storage?.getItem('zterm:mac-rw-video-prefs:v2'));
  const legacyCaps = parseJsonSafe(storage?.getItem('zterm:remote-window-video-quality-caps-v1'));
  const legacyPref = storage?.getItem('zterm:remote-window-video-preference-global-v2');
  const legacyTier = storage?.getItem('zterm:remote-window-bitrate-tier:v1');
  const legacyRes = storage?.getItem('zterm:remote-window-resolution-scale:v1');
  const legacyCodec = storage?.getItem('zterm:remote-window-video-codec:v1');
  const legacyFpsRaw = Number(storage?.getItem('zterm:remote-window:quality-max-frame-rate-v1'));
  const macCapMbps = Number(macPrefs.maxBitrateBps) / 1_000_000;
  return normalizeRemoteWindowVideoPrefs({
    preset: macPrefs.qualityPreset,
    bitrateTier: legacyTier,
    preference: legacyPref,
    resolutionScale: legacyRes,
    videoCodec: legacyCodec || macPrefs.preferredCodec,
    maxFrameRateFps: legacyFpsRaw,
    maxBitrateCapMbps: macCapMbps,
    keyframeIntervalSec: macPrefs.keyframeIntervalSec,
    perTargetCaps: legacyCaps,
  });
}

export const REMOTE_WINDOW_VIDEO_PREFS_STORAGE_TABLE = createStorageSchemaTable({
  prefs: {
    kind: 'custom',
    key: REMOTE_WINDOW_VIDEO_PREFS_STORAGE_KEY,
    fallback: DEFAULT_REMOTE_WINDOW_VIDEO_PREFS,
    parse: parseVideoPrefsRaw,
    serialize: serializeVideoPrefs,
  },
});

function parseVideoPrefsRaw(raw: string | null): RemoteWindowVideoPrefs {
  return normalizeRemoteWindowVideoPrefs(parseJsonSafe(raw));
}

function serializeVideoPrefs(value: RemoteWindowVideoPrefs): string {
  return JSON.stringify(normalizeRemoteWindowVideoPrefs(value));
}

export function readRemoteWindowVideoPrefs(
  storage?: Pick<Storage, 'getItem'> | null,
): RemoteWindowVideoPrefs {
  const effectiveStorage = storage ?? resolveDefaultBrowserStorage();
  const raw = effectiveStorage?.getItem(REMOTE_WINDOW_VIDEO_PREFS_STORAGE_KEY) ?? null;
  const table: readonly RemoteWindowVideoPrefs[] = [
    readLegacyVideoPrefsSeed(effectiveStorage),
    parseVideoPrefsRaw(raw),
  ];
  return table[Number(Boolean(raw))] ?? DEFAULT_REMOTE_WINDOW_VIDEO_PREFS;
}

export function writeRemoteWindowVideoPrefs(
  patch: Partial<RemoteWindowVideoPrefs>,
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null,
): RemoteWindowVideoPrefs {
  const effectiveStorage = storage ?? resolveDefaultBrowserStorage();
  const current = readRemoteWindowVideoPrefs(effectiveStorage);
  const next = normalizeRemoteWindowVideoPrefs(
    Object.assign({}, current, patch, { perTargetCaps: patch.perTargetCaps ?? current.perTargetCaps }),
  );
  try {
    effectiveStorage?.setItem(REMOTE_WINDOW_VIDEO_PREFS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    return next;
  }
  return next;
}
