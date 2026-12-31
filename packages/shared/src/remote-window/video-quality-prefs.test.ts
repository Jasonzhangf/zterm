import { describe, expect, it } from 'vitest';
import {
  DEFAULT_REMOTE_WINDOW_VIDEO_PREFS,
  REMOTE_WINDOW_VIDEO_PREFS_STORAGE_KEY,
  readRemoteWindowVideoPrefs,
  writeRemoteWindowVideoPrefs,
} from './video-quality-prefs';

function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    dump: () => Object.fromEntries(map.entries()),
  };
}

describe('video-quality-prefs (single canonical storage schema)', () => {
  it('returns defaults when storage is empty', () => {
    const storage = createMemoryStorage();
    expect(readRemoteWindowVideoPrefs(storage)).toEqual(DEFAULT_REMOTE_WINDOW_VIDEO_PREFS);
  });

  it('migrates legacy Android/Mac keys read-only and persists exclusively to canonical key', () => {
    const storage = createMemoryStorage({
      'zterm:remote-window-bitrate-tier:v1': 'ultra-good',
      'zterm:remote-window-resolution-scale:v1': '1080p',
      'zterm:remote-window-video-codec:v1': 'h265',
      'zterm:remote-window:quality-max-frame-rate-v1': '90',
      'zterm:mac-rw-video-prefs:v2': JSON.stringify({ qualityPreset: 'sharp', maxBitrateBps: 8_000_000, keyframeIntervalSec: 4 }),
    });
    const migrated = readRemoteWindowVideoPrefs(storage);
    expect(migrated.bitrateTier).toBe('ultra-good');
    expect(migrated.resolutionScale).toBe('1080p');
    expect(migrated.videoCodec).toBe('h265');
    expect(migrated.maxFrameRateFps).toBe(90);
    expect(migrated.preset).toBe('sharp');
    expect(migrated.maxBitrateCapMbps).toBe(8);
    expect(migrated.keyframeIntervalSec).toBe(4);

    const updated = writeRemoteWindowVideoPrefs({ maxFrameRateFps: 120 }, storage);
    expect(updated.maxFrameRateFps).toBe(120);
    expect(storage.getItem(REMOTE_WINDOW_VIDEO_PREFS_STORAGE_KEY)).toContain('"maxFrameRateFps":120');
    expect(storage.getItem('zterm:remote-window:quality-max-frame-rate-v1')).toBe('90');
  });
});
