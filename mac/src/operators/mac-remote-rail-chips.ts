// @policy-table
import { REMOTE_WINDOW_QUALITY_PRESETS, type RemoteWindowKeyboardMode, type RemoteWindowQualityPreset, type RemoteWindowResolutionMode } from '@zterm/shared';

import { evalNetworkWasm } from '@zterm/shared';

interface WasmMacChip<TTable, TInput, TOutput> {
  run(table: TTable, input: TInput): TOutput;
}
export type MacRailRoutePolicy = 'auto' | 'direct-only' | 'relay-only';
export type MacRailRoutePolicyInput = MacRailRoutePolicy | 'webrtc-udp-ipv4' | 'webrtc-udp-ipv6';
export type MacRailLayoutMode = 'corner' | 'sidebar';
export type MacRailPanelTarget = 'ROUTE_MENU' | 'QUALITY_MENU' | 'DIAGNOSTICS';
export type MacRailActionId =
  | 'apps'
  | 'net-stats'
  | 'quality'
  | 'route'
  | 'diagnostics'
  | 'control-center'
  | 'file-transfer'
  | 'transfer-hub'
  | 'keyboard-mode'
  | 'mic'
  | 'relayout';

// ---------------------------------------------------------------------------
// 1. Source Switcher Label & Highlight Policy
// ---------------------------------------------------------------------------

export type MacRailSourceLabelKind =
  | 'explicit'
  | 'multi-app'
  | 'single-app'
  | 'corner-default'
  | 'sidebar-default';

export interface MacRailSourceLabelRow {
  readonly hasExplicitLabel: boolean;
  readonly appCountBucket: 'zero' | 'one' | 'multi' | undefined;
  readonly layout: MacRailLayoutMode | undefined;
  readonly labelKind: MacRailSourceLabelKind;
}

// @table:decisions module=mac_remote_rail_chips object=MacRailSourceLabelPolicy
export const MAC_RAIL_SOURCE_LABEL_TABLE: readonly MacRailSourceLabelRow[] = Object.freeze([
  { hasExplicitLabel: true, appCountBucket: undefined, layout: undefined, labelKind: 'explicit' },
  { hasExplicitLabel: false, appCountBucket: 'multi', layout: undefined, labelKind: 'multi-app' },
  { hasExplicitLabel: false, appCountBucket: 'one', layout: undefined, labelKind: 'single-app' },
  { hasExplicitLabel: false, appCountBucket: 'zero', layout: 'corner', labelKind: 'corner-default' },
  { hasExplicitLabel: false, appCountBucket: 'zero', layout: 'sidebar', labelKind: 'sidebar-default' },
]);

export interface MacRailSourceLabelInput {
  readonly layout: MacRailLayoutMode;
  readonly activeSourceLabel?: string;
  readonly selectedAppCount: number;
  readonly appsMenuOpen: boolean;
}

export interface MacRailSourceLabelProjection {
  readonly text: string;
  readonly active: boolean;
}

interface ClassifiedMacRailSourceFacts {
  readonly hasExplicitLabel: boolean;
  readonly trimmedLabel: string;
  readonly selectedAppCount: number;
  readonly appCountBucket: 'zero' | 'one' | 'multi';
  readonly layout: MacRailLayoutMode;
  readonly active: boolean;
}

export const MAC_RAIL_SOURCE_LABEL_CHIPS: WasmMacChip<
  readonly MacRailSourceLabelRow[],
  MacRailSourceLabelInput,
  MacRailSourceLabelProjection
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacRailSourceLabelRow[]; input: MacRailSourceLabelInput }, MacRailSourceLabelProjection>('mac_mac_remote_rail_source_label', { table, input });
    },
  };

// ---------------------------------------------------------------------------
// 2. Rail Action Routing Policy
// ---------------------------------------------------------------------------

export interface MacRailActionRouteRow {
  readonly actionId: MacRailActionId;
  readonly updateAnchor: boolean;
  readonly closeRailPanel: boolean;
  readonly dismissOuterMenus: boolean;
  readonly togglePanel: MacRailPanelTarget | null;
}

// @table:decisions module=mac_remote_rail_chips object=MacRailActionRoutePolicy
export const MAC_RAIL_ACTION_ROUTE_TABLE: readonly MacRailActionRouteRow[] = Object.freeze([
  { actionId: 'apps', updateAnchor: true, closeRailPanel: true, dismissOuterMenus: false, togglePanel: null },
  { actionId: 'net-stats', updateAnchor: true, closeRailPanel: true, dismissOuterMenus: false, togglePanel: null },
  { actionId: 'quality', updateAnchor: true, closeRailPanel: false, dismissOuterMenus: true, togglePanel: 'QUALITY_MENU' },
  { actionId: 'route', updateAnchor: true, closeRailPanel: false, dismissOuterMenus: true, togglePanel: 'ROUTE_MENU' },
  { actionId: 'diagnostics', updateAnchor: true, closeRailPanel: false, dismissOuterMenus: true, togglePanel: 'DIAGNOSTICS' },
  { actionId: 'control-center', updateAnchor: true, closeRailPanel: true, dismissOuterMenus: false, togglePanel: null },
  { actionId: 'file-transfer', updateAnchor: false, closeRailPanel: false, dismissOuterMenus: false, togglePanel: null },
  { actionId: 'transfer-hub', updateAnchor: false, closeRailPanel: false, dismissOuterMenus: false, togglePanel: null },
  { actionId: 'keyboard-mode', updateAnchor: false, closeRailPanel: false, dismissOuterMenus: false, togglePanel: null },
  { actionId: 'mic', updateAnchor: false, closeRailPanel: false, dismissOuterMenus: false, togglePanel: null },
  { actionId: 'relayout', updateAnchor: false, closeRailPanel: false, dismissOuterMenus: false, togglePanel: null },
]);

export interface MacRailActionRouteInput {
  readonly actionId: MacRailActionId;
  readonly hasAnchorRect: boolean;
}

export interface MacRailActionRoutePlan {
  readonly actionId: MacRailActionId;
  readonly shouldUpdateAnchor: boolean;
  readonly shouldCloseRailPanel: boolean;
  readonly shouldDismissOuterMenus: boolean;
  readonly togglePanel: MacRailPanelTarget | null;
}

export const MAC_RAIL_ACTION_ROUTE_CHIPS: WasmMacChip<
  readonly MacRailActionRouteRow[],
  MacRailActionRouteInput,
  MacRailActionRoutePlan
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacRailActionRouteRow[]; input: MacRailActionRouteInput }, MacRailActionRoutePlan>('mac_mac_remote_rail_action_route', { table, input });
    },
  };

// ---------------------------------------------------------------------------
// 3. Status Tone & Display Metadata Policy
// ---------------------------------------------------------------------------

export type MacRailRttBand = 'unknown' | 'good' | 'fair' | 'poor';

export interface MacRailStatusToneRow {
  readonly rttBand: MacRailRttBand;
  readonly color: string;
}

// @table:decisions module=mac_remote_rail_chips object=MacRailStatusTonePolicy
export const MAC_RAIL_RTT_TONE_TABLE: readonly MacRailStatusToneRow[] = Object.freeze([
  { rttBand: 'unknown', color: '#64748b' },
  { rttBand: 'good', color: '#22c55e' },
  { rttBand: 'fair', color: '#f59e0b' },
  { rttBand: 'poor', color: '#ef4444' },
]);

export interface MacRailRouteMetaRow {
  readonly policy: MacRailRoutePolicy;
  readonly iconName: 'globe' | 'bolt' | 'relay';
  readonly shortLabel: string;
  readonly menuLabel: string;
  readonly isCustomPolicy: boolean;
}

// @table:decisions module=mac_remote_rail_chips object=MacRailRoutePolicyMeta
export const MAC_RAIL_ROUTE_META_TABLE: readonly MacRailRouteMetaRow[] = Object.freeze([
  { policy: 'auto', iconName: 'globe', shortLabel: '自动', menuLabel: '自动（直连优先）', isCustomPolicy: false },
  { policy: 'direct-only', iconName: 'bolt', shortLabel: '仅直连', menuLabel: '仅直连（LAN/Tailscale）', isCustomPolicy: true },
  { policy: 'relay-only', iconName: 'relay', shortLabel: '仅中继', menuLabel: '仅 Relay 中继', isCustomPolicy: true },
]);

export interface MacRailKeyboardModeMetaRow {
  readonly mode: 'hardware' | 'auto';
  readonly label: string;
  readonly cornerTitle: string;
  readonly sidebarTitle: string;
  readonly active: boolean;
}

// @table:decisions module=mac_remote_rail_chips object=MacRailKeyboardModeMeta
export const MAC_RAIL_KEYBOARD_MODE_META_TABLE: readonly MacRailKeyboardModeMetaRow[] = Object.freeze([
  {
    mode: 'hardware',
    label: '键码:直通',
    cornerTitle: '当前：硬件键码直通（适配虚拟机）',
    sidebarTitle: '当前：硬件键码直通（适配虚拟机）',
    active: true,
  },
  {
    mode: 'auto',
    label: '键码:自动',
    cornerTitle: '当前：自动识别（普通应用支持输入法）',
    sidebarTitle: '当前：自动识别（虚拟机自动直通，普通应用支持输入法）',
    active: false,
  },
]);

export interface MacRailStatusToneColdPolicy {
  readonly rttTones: readonly MacRailStatusToneRow[];
  readonly routeMeta: readonly MacRailRouteMetaRow[];
  readonly keyboardMeta: readonly MacRailKeyboardModeMetaRow[];
  readonly goodMaxRttMs: number;
  readonly fairMaxRttMs: number;
}

export const DEFAULT_MAC_RAIL_STATUS_TONE_POLICY: MacRailStatusToneColdPolicy = Object.freeze({
  rttTones: MAC_RAIL_RTT_TONE_TABLE,
  routeMeta: MAC_RAIL_ROUTE_META_TABLE,
  keyboardMeta: MAC_RAIL_KEYBOARD_MODE_META_TABLE,
  goodMaxRttMs: 45,
  fairMaxRttMs: 120,
});

export interface MacRailStatusToneInput {
  readonly netStatsRttMs: number | null;
  readonly routePolicy: MacRailRoutePolicyInput;
  readonly routeMenuOpen: boolean;
  readonly keyboardMode: RemoteWindowKeyboardMode;
  readonly layout: MacRailLayoutMode;
}

export interface MacRailStatusToneProjection {
  readonly rttColor: string;
  readonly rttLabel: string;
  readonly routeIconName: 'globe' | 'bolt' | 'relay';
  readonly routeShortLabel: string;
  readonly routeSidebarActive: boolean;
  readonly keyboardLabel: string;
  readonly keyboardTitle: string;
  readonly keyboardActive: boolean;
}

interface ClassifiedMacRailStatusFacts {
  readonly rttBand: MacRailRttBand;
  readonly rttLabel: string;
  readonly routePolicy: MacRailRoutePolicy;
  readonly isNonAutoRoutePolicy: boolean;
  readonly routeMenuOpen: boolean;
  readonly keyboardModeKey: 'hardware' | 'auto';
  readonly layout: MacRailLayoutMode;
}

export const MAC_RAIL_STATUS_TONE_CHIPS: WasmMacChip<
  MacRailStatusToneColdPolicy,
  MacRailStatusToneInput,
  MacRailStatusToneProjection
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: MacRailStatusToneColdPolicy; input: MacRailStatusToneInput }, MacRailStatusToneProjection>('mac_mac_remote_rail_status_tone', { table, input });
    },
  };

// ---------------------------------------------------------------------------
// 4. Video Option Update Policy
// ---------------------------------------------------------------------------

export type MacRailVideoOptionKind =
  | 'quality-preset'
  | 'resolution-mode'
  | 'bitrate-cap'
  | 'frame-rate'
  | 'toggle-game-mode';

export interface MacRailVideoOptionRow {
  readonly kind: MacRailVideoOptionKind;
  readonly resetsOverrides: boolean;
  readonly usesTargetFps: boolean;
  readonly usesGameModeMaxFps: boolean;
}

// @table:decisions module=mac_remote_rail_chips object=MacRailVideoOptionPolicy
export const MAC_RAIL_VIDEO_OPTION_TABLE: readonly MacRailVideoOptionRow[] = Object.freeze([
  { kind: 'quality-preset', resetsOverrides: true, usesTargetFps: true, usesGameModeMaxFps: false },
  { kind: 'resolution-mode', resetsOverrides: false, usesTargetFps: false, usesGameModeMaxFps: false },
  { kind: 'bitrate-cap', resetsOverrides: false, usesTargetFps: false, usesGameModeMaxFps: false },
  { kind: 'frame-rate', resetsOverrides: false, usesTargetFps: false, usesGameModeMaxFps: false },
  { kind: 'toggle-game-mode', resetsOverrides: false, usesTargetFps: true, usesGameModeMaxFps: true },
]);

export interface MacRailVideoOptionColdPolicy {
  readonly rules: readonly MacRailVideoOptionRow[];
  readonly gameModeMaxFps: 144;
}

export const DEFAULT_MAC_RAIL_VIDEO_OPTION_POLICY: MacRailVideoOptionColdPolicy = Object.freeze({
  rules: MAC_RAIL_VIDEO_OPTION_TABLE,
  gameModeMaxFps: 144,
});

export type MacRailVideoOptionInput =
  | { readonly kind: 'quality-preset'; readonly presetKey: RemoteWindowQualityPreset }
  | { readonly kind: 'resolution-mode'; readonly resolutionMode: RemoteWindowResolutionMode }
  | { readonly kind: 'bitrate-cap'; readonly bps: number }
  | { readonly kind: 'frame-rate'; readonly fps: 15 | 24 | 30 | 60 | 90 | 120 }
  | { readonly kind: 'toggle-game-mode'; readonly currentGameMode: boolean; readonly qualityPreset: RemoteWindowQualityPreset };

export interface MacRailVideoOptionPatch {
  readonly qualityPreset?: RemoteWindowQualityPreset;
  readonly resolutionMode?: RemoteWindowResolutionMode;
  readonly maxBitrateBps?: number | null;
  readonly keyframeIntervalSec?: number | null;
  readonly preferredCodec?: null;
  readonly maxFrameRateFps?: 15 | 24 | 30 | 60 | 90 | 120 | 144;
  readonly gameMode?: boolean;
}

export const MAC_RAIL_VIDEO_OPTION_CHIPS: WasmMacChip<
  MacRailVideoOptionColdPolicy,
  MacRailVideoOptionInput,
  MacRailVideoOptionPatch
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: MacRailVideoOptionColdPolicy; input: MacRailVideoOptionInput }, MacRailVideoOptionPatch>('mac_mac_remote_rail_video_option_update', { table, input });
    },
  };

// ---------------------------------------------------------------------------
// Static option tables consumed directly by RailPopovers
// ---------------------------------------------------------------------------

export const MAC_RAIL_RESOLUTION_OPTIONS: readonly (readonly [RemoteWindowResolutionMode, string])[] = Object.freeze([
  ['native', '原生'],
  ['2160p', '4K'],
  ['1080p', '1080P'],
  ['720p', '720P'],
  ['half', '1/2'],
]);

export const MAC_RAIL_BITRATE_OPTIONS: readonly (readonly [number, string])[] = Object.freeze([
  [0, '预设'],
  [4_000_000, '4M'],
  [6_000_000, '6M'],
  [10_000_000, '10M'],
  [16_000_000, '16M'],
  [22_000_000, '22M'],
  [30_000_000, '30M'],
  [45_000_000, '45M'],
]);

export const MAC_RAIL_FPS_OPTIONS: readonly (15 | 24 | 30 | 60 | 90 | 120)[] = Object.freeze([
  15, 24, 30, 60, 90, 120,
]);

export const MAC_RAIL_TOPOLOGY_SEGMENTS = Object.freeze([
  { seg: 'client-to-daemon' as const, title: '本机 ↔ 目标 Daemon 通道' },
  { seg: 'relay-to-daemon' as const, title: 'Relay ↔ 目标 Daemon 状态' },
  { seg: 'client-to-relay' as const, title: '本机 ↔ Relay 服务器通道' },
]);

export function resolveRailDiagToneColor(status: 'pass' | 'fail' | string): string {
  return status === 'pass' ? '#86efac' : status === 'fail' ? '#fca5a5' : '#fbbf24';
}
