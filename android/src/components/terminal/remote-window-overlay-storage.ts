// @policy-table
/**
 * Remote window overlay 本地持久化 owner（client.remote_window_overlay）。
 * 全部持久化项通过声明式 `OVERLAY_STORAGE_SCHEMA_TABLE` 统一管理。
 */
import {
  createStorageSchemaTable,
  matchSavedStreamSessionTarget,
  readSharedNetworkHudOpen,
  writeSharedNetworkHudOpen,
} from '@zterm/shared';
import { REMOTE_WINDOW_TOUCH_SCROLL_DEFAULT_FRACTION } from '../../lib/remote-window-touch-action-runtime';
import type { RemoteWindowInputMode } from './remote-window-overlay-constants';
import type { RemoteWindowOrientationPolicy } from './remote-window-overlay-helpers';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';

export interface RemoteWindowHostAppRecord {
  hostId: string;
  appBundleId: string;
  streamTargetId?: string;
  active: boolean;
}

export const REMOTE_WINDOW_ENTRY_POSITION_STORAGE_KEY = 'zterm:remote-window:entry-position-v1';
export const REMOTE_WINDOW_BROWSER_ENTRY_POSITION_STORAGE_KEY = 'zterm:remote-window:browser-entry-position-v1';
export const REMOTE_WINDOW_TOUCH_SCROLL_FRACTION_STORAGE_KEY = 'zterm:remote-window:touch-scroll-fraction-v1';
export const REMOTE_WINDOW_TOUCH_SCROLL_INVERTED_STORAGE_KEY = 'zterm:remote-window:touch-scroll-inverted-v1';
export const REMOTE_WINDOW_INPUT_MODE_STORAGE_KEY = 'zterm:remote-window:input-mode-v1';
export const REMOTE_WINDOW_DISPLAY_ORIENTATION_STORAGE_KEY = 'zterm:remote-window:display-orientation-v1';
export const REMOTE_WINDOW_FULLSCREEN_DISPLAY_MODE_STORAGE_KEY = 'zterm:remote-window:fullscreen-display-mode-v2';
export const REMOTE_WINDOW_RESIZE_POLICY_STORAGE_KEY = 'zterm:remote-window:resize-policy-v1';
export const REMOTE_WINDOW_AUDIO_ENABLED_STORAGE_KEY = 'zterm:remote-window:audio-enabled-v1';
export const REMOTE_WINDOW_NETWORK_HUD_STORAGE_KEY = 'zterm:remote-window:network-hud-v1';
export {
  REMOTE_WINDOW_QUALITY_BITRATE_MULTIPLIER_STORAGE_KEY,
  REMOTE_WINDOW_QUALITY_MAX_FRAME_RATE_STORAGE_KEY,
  REMOTE_WINDOW_VIDEO_CAP_STORAGE_KEY,
} from '../../lib/remote-window-video-quality';

export const REMOTE_WINDOW_DISPLAY_ORIENTATION_OPTIONS = ['portrait', 'landscape', 'follow-device'] as const;
export const REMOTE_WINDOW_TOUCH_SCROLL_FRACTION_OPTIONS = [0.125, 0.25, 0.5, 1] as const;
export type RemoteWindowTouchScrollFraction = (typeof REMOTE_WINDOW_TOUCH_SCROLL_FRACTION_OPTIONS)[number];

export interface FloatingEntryPosition {
  x: number | null;
  y: number | null;
}

export function resolveTouchScrollFractionPreset(value: unknown): RemoteWindowTouchScrollFraction {
  const parsed = typeof value === 'number' ? value : Number(value);
  return REMOTE_WINDOW_TOUCH_SCROLL_FRACTION_OPTIONS.find((o) => o === parsed) ?? REMOTE_WINDOW_TOUCH_SCROLL_DEFAULT_FRACTION;
}

function parseFloatingPosition(raw: string | null): FloatingEntryPosition {
return (!raw) ? (() => { return { x: null, y: null }; })() : (() => {
const parsed = JSON.parse(raw) as Partial<{ x: number; y: number }>;
return {
    x: typeof parsed.x === 'number' && Number.isFinite(parsed.x) ? parsed.x : null,
    y: typeof parsed.y === 'number' && Number.isFinite(parsed.y) ? parsed.y : null,
  };
})();
}

const OVERLAY_STORAGE_SCHEMA_TABLE = createStorageSchemaTable({
  hostApps: {
    kind: 'custom', key: 'zterm:remote-window:host-apps-v1', fallback: [] as RemoteWindowHostAppRecord[],
    parse: (raw) => {
const records: unknown = JSON.parse(raw ?? '[]');
return (!Array.isArray(records) || records.some((r) => !r || typeof r.hostId !== 'string'
        || typeof r.appBundleId !== 'string' || typeof r.active !== 'boolean'
        || (r.streamTargetId !== undefined && typeof r.streamTargetId !== 'string'))) ? (() => {
        throw new Error('Invalid remote window host App records');
      })() : (() => {
return records as RemoteWindowHostAppRecord[];
})();
},
    serialize: (records) => JSON.stringify(records),
  },
  entryPosition: {
    kind: 'custom', key: REMOTE_WINDOW_ENTRY_POSITION_STORAGE_KEY, fallback: { x: null, y: null } as FloatingEntryPosition,
    parse: parseFloatingPosition, serialize: (v) => JSON.stringify(v),
  },
  browserEntryPosition: {
    kind: 'custom', key: REMOTE_WINDOW_BROWSER_ENTRY_POSITION_STORAGE_KEY, fallback: { x: null, y: null } as FloatingEntryPosition,
    parse: parseFloatingPosition, serialize: (v) => JSON.stringify(v),
  },
  touchScrollFraction: {
    kind: 'custom', key: REMOTE_WINDOW_TOUCH_SCROLL_FRACTION_STORAGE_KEY, fallback: REMOTE_WINDOW_TOUCH_SCROLL_DEFAULT_FRACTION as RemoteWindowTouchScrollFraction,
    parse: (raw) => resolveTouchScrollFractionPreset(raw), serialize: (v) => String(v),
  },
  touchScrollInverted: {
    kind: 'boolean', key: REMOTE_WINDOW_TOUCH_SCROLL_INVERTED_STORAGE_KEY, fallback: true,
  },
  inputMode: {
    kind: 'enum', key: REMOTE_WINDOW_INPUT_MODE_STORAGE_KEY, fallback: 'touch' as RemoteWindowInputMode, allowed: ['touch', 'mouse'] as const,
  },
  displayOrientation: {
    kind: 'enum', key: REMOTE_WINDOW_DISPLAY_ORIENTATION_STORAGE_KEY, fallback: 'follow-device' as RemoteWindowOrientationPolicy,
    allowed: REMOTE_WINDOW_DISPLAY_ORIENTATION_OPTIONS, strictWrite: true,
  },
  fullscreenDisplayMode: {
    kind: 'enum', key: REMOTE_WINDOW_FULLSCREEN_DISPLAY_MODE_STORAGE_KEY, fallback: 'fit' as 'fit' | 'fill', allowed: ['fit', 'fill'] as const,
  },
  resizePolicy: {
    kind: 'enum', key: REMOTE_WINDOW_RESIZE_POLICY_STORAGE_KEY,
    fallback: 'resize-remote-ppi' as 'resize-remote' | 'resize-remote-ppi' | 'preserve-remote',
    allowed: ['resize-remote', 'resize-remote-ppi', 'preserve-remote'] as const,
  },
  audioEnabled: { kind: 'boolean', key: REMOTE_WINDOW_AUDIO_ENABLED_STORAGE_KEY, fallback: true },
  networkHudOpen: { kind: 'boolean', key: REMOTE_WINDOW_NETWORK_HUD_STORAGE_KEY, fallback: false },
});

export const readRemoteWindowHostApp = (hostId: string) =>
  OVERLAY_STORAGE_SCHEMA_TABLE.hostApps.read().find((record) => record.hostId === hostId) ?? null;
export function writeRemoteWindowHostApp(record: RemoteWindowHostAppRecord): void {
  const records = OVERLAY_STORAGE_SCHEMA_TABLE.hostApps.read().filter((item) => item.hostId !== record.hostId);
  OVERLAY_STORAGE_SCHEMA_TABLE.hostApps.write([...records, record]);
}

export function resolveRemoteWindowRestoreApp(
  targets: readonly RemoteWindowStreamTargetManifest[], remembered: RemoteWindowHostAppRecord | null,
): RemoteWindowStreamTargetManifest | null {
return (!remembered?.appBundleId) ? (() => { return null; })() : (() => {
const appTargets = targets.filter((item) => item.videoTarget.appBundleId === remembered.appBundleId);
return matchSavedStreamSessionTarget(appTargets, {
    streamTargetId: remembered.streamTargetId ?? '', appBundleId: remembered.appBundleId,
  });
})();
}

export const readStoredEntryPosition = () => OVERLAY_STORAGE_SCHEMA_TABLE.entryPosition.read();
export const writeStoredEntryPosition = (p: FloatingEntryPosition) => OVERLAY_STORAGE_SCHEMA_TABLE.entryPosition.write(p);
export const readStoredBrowserEntryPosition = () => OVERLAY_STORAGE_SCHEMA_TABLE.browserEntryPosition.read();
export const writeStoredBrowserEntryPosition = (p: FloatingEntryPosition) => OVERLAY_STORAGE_SCHEMA_TABLE.browserEntryPosition.write(p);
export const readRemoteWindowTouchScrollFraction = () => OVERLAY_STORAGE_SCHEMA_TABLE.touchScrollFraction.read();
export const writeRemoteWindowTouchScrollFraction = (f: RemoteWindowTouchScrollFraction) => OVERLAY_STORAGE_SCHEMA_TABLE.touchScrollFraction.write(f);
export const readRemoteWindowTouchScrollInverted = () => OVERLAY_STORAGE_SCHEMA_TABLE.touchScrollInverted.read();
export const writeRemoteWindowTouchScrollInverted = (i: boolean) => OVERLAY_STORAGE_SCHEMA_TABLE.touchScrollInverted.write(i);
export const readRemoteWindowInputMode = () => OVERLAY_STORAGE_SCHEMA_TABLE.inputMode.read();
export const writeRemoteWindowInputMode = (m: RemoteWindowInputMode) => OVERLAY_STORAGE_SCHEMA_TABLE.inputMode.write(m);
export const readRemoteWindowDisplayOrientation = () => OVERLAY_STORAGE_SCHEMA_TABLE.displayOrientation.read();
export const writeRemoteWindowDisplayOrientation = (o: RemoteWindowOrientationPolicy) => OVERLAY_STORAGE_SCHEMA_TABLE.displayOrientation.write(o);
export const readRemoteWindowFullscreenDisplayMode = () => OVERLAY_STORAGE_SCHEMA_TABLE.fullscreenDisplayMode.read();
export const writeRemoteWindowFullscreenDisplayMode = (m: 'fit' | 'fill') => OVERLAY_STORAGE_SCHEMA_TABLE.fullscreenDisplayMode.write(m);
export const readRemoteWindowResizePolicy = () => OVERLAY_STORAGE_SCHEMA_TABLE.resizePolicy.read();
export const writeRemoteWindowResizePolicy = (p: 'resize-remote' | 'resize-remote-ppi' | 'preserve-remote') => OVERLAY_STORAGE_SCHEMA_TABLE.resizePolicy.write(p);
export const readRemoteWindowAudioEnabled = () => OVERLAY_STORAGE_SCHEMA_TABLE.audioEnabled.read();
export const writeRemoteWindowAudioEnabled = (e: boolean) => OVERLAY_STORAGE_SCHEMA_TABLE.audioEnabled.write(e);
export const readRemoteWindowNetworkHudOpen = () => readSharedNetworkHudOpen();
export const writeRemoteWindowNetworkHudOpen = (o: boolean) => writeSharedNetworkHudOpen(o);

export { readRemoteWindowVideoQualitySettings, writeRemoteWindowVideoQualitySettings } from '../../lib/remote-window-video-quality';
export type { RemoteWindowVideoQualitySettings } from '../../lib/remote-window-video-quality';
