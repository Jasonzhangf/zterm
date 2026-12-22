// @policy-table
import type { CSSProperties } from 'react';
import { type RemoteWindowDisplayMode } from '@zterm/shared';
import type { MacRemoteWindowPhase } from './mac-remote-window-client-chips';

import { evalNetworkWasm } from '@zterm/shared';
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';

interface WasmMacChip<TTable, TInput, TOutput> {
  run(table: TTable, input: TInput): TOutput;
}
export type MacStageViewportRenderMode = 'in-panel-picker' | 'layout-preview' | 'cropped-aspect-box' | 'actual-1to1' | 'full-surface';

export interface MacStageViewportModeRow {
  readonly needsInPanelPicker: boolean;
  readonly isLayoutPreview: boolean | undefined;
  readonly hasViewerCrop: boolean | undefined;
  readonly isActual1to1: boolean | undefined;
  readonly mode: MacStageViewportRenderMode;
}

// @table:decisions module=mac_remote_window_stage_chips object=MacRemoteStageViewportGeometryPolicy
export const MAC_STAGE_VIEWPORT_MODE_TABLE: readonly MacStageViewportModeRow[] = Object.freeze([
  { needsInPanelPicker: true, isLayoutPreview: undefined, hasViewerCrop: undefined, isActual1to1: undefined, mode: 'in-panel-picker' },
  { needsInPanelPicker: false, isLayoutPreview: true, hasViewerCrop: undefined, isActual1to1: undefined, mode: 'layout-preview' },
  { needsInPanelPicker: false, isLayoutPreview: false, hasViewerCrop: true, isActual1to1: undefined, mode: 'cropped-aspect-box' },
  { needsInPanelPicker: false, isLayoutPreview: false, hasViewerCrop: false, isActual1to1: true, mode: 'actual-1to1' },
  { needsInPanelPicker: false, isLayoutPreview: false, hasViewerCrop: false, isActual1to1: false, mode: 'full-surface' },
]);

export interface MacStageViewportColdPolicy {
  readonly rules: readonly MacStageViewportModeRow[];
  readonly fullFrameCropThreshold: number;
  readonly previewPaddingPx: number;
  readonly minSurfaceForPaddingPx: number;
  readonly minPreviewWidthPx: number;
  readonly minPreviewHeightPx: number;
  readonly defaultPreviewWidth: number;
  readonly defaultPreviewHeight: number;
  readonly defaultCropWidth: number;
  readonly defaultCropHeight: number;
  readonly defaultDpr: number;
}

export const DEFAULT_MAC_STAGE_VIEWPORT_POLICY: MacStageViewportColdPolicy = Object.freeze({
  rules: MAC_STAGE_VIEWPORT_MODE_TABLE,
  fullFrameCropThreshold: 0.995, previewPaddingPx: 24, minSurfaceForPaddingPx: 40,
  minPreviewWidthPx: 120, minPreviewHeightPx: 90, defaultPreviewWidth: 960,
  defaultPreviewHeight: 720, defaultCropWidth: 1600, defaultCropHeight: 900, defaultDpr: 2,
});

export interface NormalizedCropRect { readonly nx: number; readonly ny: number; readonly nw: number; readonly nh: number; }

export interface MacStageViewportHotInput {
  readonly hasSourcePersistKey: boolean;
  readonly hasSlotCropProp: boolean;
  readonly isLayoutPreview: boolean;
  readonly isActual1to1: boolean;
  readonly appScaleMode: 'actual' | 'fit';
  readonly displayMode: RemoteWindowDisplayMode;
  readonly dpr: number;
  readonly surfaceWidth: number;
  readonly surfaceHeight: number;
  readonly videoWidth: number;
  readonly videoHeight: number;
  readonly previewOrigWidth?: number;
  readonly previewOrigHeight?: number;
  readonly activeSlotOrigWidth?: number;
  readonly activeSlotOrigHeight?: number;
  readonly activeWindowWidth?: number;
  readonly activeWindowHeight?: number;
  readonly viewerCropRect: NormalizedCropRect | null;
  readonly fallbackMaskCropRect: NormalizedCropRect | null;
}

interface ResolvedMacStageViewportMode { readonly mode: MacStageViewportRenderMode; readonly input: MacStageViewportHotInput; }

export interface MacStageViewportGeometryOutput {
  readonly mode: MacStageViewportRenderMode;
  readonly previewOrigW: number;
  readonly previewOrigH: number;
  readonly boxW: number;
  readonly boxH: number;
  readonly scale: number;
  readonly croppedVideoStyle: CSSProperties;
  readonly uncroppedVideoStyle: CSSProperties;
  readonly maskOverlayStyle: CSSProperties;
  readonly screenshotFit: 'fill' | 'cover' | 'contain';
}

const buildCropTransformStyle = (crop: NormalizedCropRect): CSSProperties => ({
  position: 'absolute', left: `${(-crop.nx / crop.nw) * 100}%`, top: `${(-crop.ny / crop.nh) * 100}%`,
  width: `${100 / crop.nw}%`, height: `${100 / crop.nh}%`,
});

export const MAC_STAGE_VIEWPORT_GEOMETRY_CHIPS: WasmMacChip<MacStageViewportColdPolicy, MacStageViewportHotInput, MacStageViewportGeometryOutput> =
  {
    run(table, input) {
      return evalNetworkWasm<{ table: MacStageViewportColdPolicy; input: MacStageViewportHotInput }, MacStageViewportGeometryOutput>('mac_mac_remote_window_stage_viewport_geometry', { table, input });
    },
  };

export type MacStageInterceptedKeyAction = 'paste-remote-and-suppress-up' | 'swallow-suppressed-cmd-v-up' | 'forward-key-and-pull-clipboard' | 'forward-key-only';

export interface MacStageInterceptedKeyRow {
  readonly isCmdV: boolean;
  readonly phase: 'down' | 'up' | undefined;
  readonly canPasteChangedClipboard: boolean | undefined;
  readonly suppressedCmdVUp: boolean | undefined;
  readonly isCmdCopyOrCutUp: boolean | undefined;
  readonly action: MacStageInterceptedKeyAction;
}

// @table:decisions module=mac_remote_window_stage_chips object=MacRemoteStageInterceptedKeyPolicy
export const MAC_STAGE_INTERCEPTED_KEY_TABLE: readonly MacStageInterceptedKeyRow[] = Object.freeze([
  { isCmdV: true, phase: 'down', canPasteChangedClipboard: true, suppressedCmdVUp: undefined, isCmdCopyOrCutUp: undefined, action: 'paste-remote-and-suppress-up' },
  { isCmdV: true, phase: 'down', canPasteChangedClipboard: false, suppressedCmdVUp: undefined, isCmdCopyOrCutUp: undefined, action: 'forward-key-only' },
  { isCmdV: true, phase: 'up', canPasteChangedClipboard: undefined, suppressedCmdVUp: true, isCmdCopyOrCutUp: undefined, action: 'swallow-suppressed-cmd-v-up' },
  { isCmdV: true, phase: 'up', canPasteChangedClipboard: undefined, suppressedCmdVUp: false, isCmdCopyOrCutUp: undefined, action: 'forward-key-only' },
  { isCmdV: false, phase: undefined, canPasteChangedClipboard: undefined, suppressedCmdVUp: undefined, isCmdCopyOrCutUp: true, action: 'forward-key-and-pull-clipboard' },
  { isCmdV: false, phase: undefined, canPasteChangedClipboard: undefined, suppressedCmdVUp: undefined, isCmdCopyOrCutUp: false, action: 'forward-key-only' },
]);

export interface MacStageInterceptedKeyHotInput {
  readonly phase: 'down' | 'up';
  readonly key: string;
  readonly code: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly autoSyncClipboard: boolean;
  readonly hasTransport: boolean;
  readonly hasClipboardText: boolean;
  readonly clipboardDiffersFromLastSig: boolean;
  readonly suppressedCmdVUp: boolean;
}

interface ClassifiedMacStageInterceptedKeyFacts {
  readonly isCmdV: boolean;
  readonly phase: 'down' | 'up';
  readonly canPasteChangedClipboard: boolean;
  readonly suppressedCmdVUp: boolean;
  readonly isCmdCopyOrCutUp: boolean;
}

export const MAC_STAGE_INTERCEPTED_KEY_CHIPS: WasmMacChip<readonly MacStageInterceptedKeyRow[], MacStageInterceptedKeyHotInput, MacStageInterceptedKeyAction> =
  {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacStageInterceptedKeyRow[]; input: MacStageInterceptedKeyHotInput }, MacStageInterceptedKeyAction>('mac_mac_remote_window_stage_intercepted_key', { table, input });
    },
  };

export interface MacStageMenuAnchorRow { readonly hasRailAnchor: boolean; readonly positionMode: 'fixed-rail' | 'header-dropdown'; }

// @table:decisions module=mac_remote_window_stage_chips object=MacRemoteStageMenuAnchorPolicy
export const MAC_STAGE_MENU_ANCHOR_TABLE: readonly MacStageMenuAnchorRow[] = Object.freeze([
  { hasRailAnchor: true, positionMode: 'fixed-rail' },
  { hasRailAnchor: false, positionMode: 'header-dropdown' },
]);

export interface MacStageMenuAnchorColdPolicy {
  readonly rules: readonly MacStageMenuAnchorRow[];
  readonly edgeMarginPx: number;
  readonly railRightMinPx: number;
  readonly railGapPx: number;
  readonly targetMaxWidthPx: number;
  readonly targetMaxViewportHeightRatio: number;
  readonly netStatsReserveHeightPx: number;
  readonly controlCenterTopOffsetPx: number;
  readonly controlCenterReserveHeightPx: number;
}

export const DEFAULT_MAC_STAGE_MENU_ANCHOR_POLICY: MacStageMenuAnchorColdPolicy = Object.freeze({
  rules: MAC_STAGE_MENU_ANCHOR_TABLE,
  edgeMarginPx: 8, railRightMinPx: 76, railGapPx: 8, targetMaxWidthPx: 320,
  targetMaxViewportHeightRatio: 0.72, netStatsReserveHeightPx: 290,
  controlCenterTopOffsetPx: 120, controlCenterReserveHeightPx: 430,
});

export interface MacStageMenuAnchorHotInput {
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly railAnchorRect: { readonly top: number; readonly bottom: number; readonly left: number } | null;
  readonly targetMenuPosition: { readonly left: number; readonly top: number; readonly width: number; readonly maxHeight: number } | null;
}

interface ClassifiedMacStageMenuAnchor { readonly mode: 'fixed-rail' | 'header-dropdown'; readonly input: MacStageMenuAnchorHotInput; }
export interface MacStageMenuAnchorOutput { readonly netStatsStyle: CSSProperties; readonly controlCenterStyle: CSSProperties; readonly appsMenuPositionStyle: CSSProperties; }

export const MAC_STAGE_MENU_ANCHOR_CHIPS: WasmMacChip<MacStageMenuAnchorColdPolicy, MacStageMenuAnchorHotInput, MacStageMenuAnchorOutput> =
  {
    run(table, input) {
      return evalNetworkWasm<{ table: MacStageMenuAnchorColdPolicy; input: MacStageMenuAnchorHotInput }, MacStageMenuAnchorOutput>('mac_mac_remote_window_stage_menu_anchor', { table, input });
    },
  };

export function clampTargetCornerMenuPosition(
  triggerRect: { readonly right: number; readonly bottom: number },
  containerBounds: { readonly left: number; readonly top: number; readonly width: number; readonly height: number } | null | undefined,
  viewportWidth: number,
  viewportHeight: number,
  policy: MacStageMenuAnchorColdPolicy = DEFAULT_MAC_STAGE_MENU_ANCHOR_POLICY,
): { left: number; top: number; width: number; maxHeight: number } {
  const m = policy.edgeMarginPx;
  const cLeft = containerBounds && containerBounds.width > 0 ? containerBounds.left : 0;
  const cTop = containerBounds && containerBounds.height > 0 ? containerBounds.top : 0;
  const cWidth = containerBounds && containerBounds.width > 0 ? containerBounds.width : viewportWidth;
  const cHeight = containerBounds && containerBounds.height > 0 ? containerBounds.height : viewportHeight;
  const width = Math.max(0, Math.min(policy.targetMaxWidthPx, cWidth - m * 2));
  const maxHeight = Math.max(0, Math.min(viewportHeight * policy.targetMaxViewportHeightRatio, cHeight - m * 2));
  const minLeft = cLeft + m;
  const maxLeft = Math.max(minLeft, cLeft + cWidth - width - m);
  const minTop = cTop + m;
  const maxTop = Math.max(minTop, cTop + cHeight - maxHeight - m);
  return { left: Math.max(minLeft, Math.min(triggerRect.right - width, maxLeft)), top: Math.max(minTop, Math.min(triggerRect.bottom + m, maxTop)), width, maxHeight };
}

export interface MacStageRecoveryBannerRow {
  readonly phaseClass: 'loading-targets' | 'connecting' | 'error' | 'default';
  readonly useSnapshotError: boolean;
  readonly fallbackText: string;
}

// @table:decisions module=mac_remote_window_stage_chips object=MacRemoteStageRecoveryBannerPolicy
export const MAC_STAGE_RECOVERY_BANNER_TABLE: readonly MacStageRecoveryBannerRow[] = Object.freeze([
  { phaseClass: 'loading-targets', useSnapshotError: false, fallbackText: '正在获取可串流窗口与桌面…' },
  { phaseClass: 'connecting', useSnapshotError: false, fallbackText: '正在建立/恢复远程视频流…' },
  { phaseClass: 'error', useSnapshotError: true, fallbackText: '无法恢复连接，请检查网络' },
  { phaseClass: 'default', useSnapshotError: false, fallbackText: '正在连接默认全屏桌面…' },
]);

export function resolveMacStageRecoveryBanner(phase: MacRemoteWindowPhase, error: string): string {
  const phaseClass: MacStageRecoveryBannerRow['phaseClass'] =
    phase === 'loading-targets' || phase === 'connecting' || phase === 'error' ? phase : 'default';
  const row = decideWorkspaceExact(MAC_STAGE_RECOVERY_BANNER_TABLE, { phaseClass });
  return row.useSnapshotError && error ? error : row.fallbackText;
}

export type MacStageSlotCropSource = 'prop-crop' | 'live-slot-crop' | 'target-slot-crop' | 'none';
export interface MacStageSlotCropRow {
  readonly hasPropCrop: boolean;
  readonly hasLiveCrop: boolean | undefined;
  readonly hasTargetCrop: boolean | undefined;
  readonly isFullFrame: boolean | undefined;
  readonly source: MacStageSlotCropSource;
  readonly suppressAsFullFrame: boolean;
}
// @table:decisions module=mac_remote_window_stage_chips object=MacRemoteStageSlotCropPolicy
export const MAC_STAGE_SLOT_CROP_TABLE: readonly MacStageSlotCropRow[] = Object.freeze([
  { hasPropCrop: true, hasLiveCrop: undefined, hasTargetCrop: undefined, isFullFrame: true, source: 'none', suppressAsFullFrame: true },
  { hasPropCrop: true, hasLiveCrop: undefined, hasTargetCrop: undefined, isFullFrame: false, source: 'prop-crop', suppressAsFullFrame: false },
  { hasPropCrop: false, hasLiveCrop: true, hasTargetCrop: undefined, isFullFrame: true, source: 'none', suppressAsFullFrame: true },
  { hasPropCrop: false, hasLiveCrop: true, hasTargetCrop: undefined, isFullFrame: false, source: 'live-slot-crop', suppressAsFullFrame: false },
  { hasPropCrop: false, hasLiveCrop: false, hasTargetCrop: true, isFullFrame: true, source: 'none', suppressAsFullFrame: true },
  { hasPropCrop: false, hasLiveCrop: false, hasTargetCrop: true, isFullFrame: false, source: 'target-slot-crop', suppressAsFullFrame: false },
  { hasPropCrop: false, hasLiveCrop: false, hasTargetCrop: false, isFullFrame: undefined, source: 'none', suppressAsFullFrame: false },
]);
export interface MacStageSlotCropColdPolicy { readonly rules: readonly MacStageSlotCropRow[]; readonly fullFrameThreshold: number; }
export const DEFAULT_MAC_STAGE_SLOT_CROP_POLICY: MacStageSlotCropColdPolicy = Object.freeze({ rules: MAC_STAGE_SLOT_CROP_TABLE, fullFrameThreshold: 0.995 });
export interface MacStageSlotCropHotInput {
  readonly propCrop: NormalizedCropRect | null;
  readonly liveCrop: NormalizedCropRect | null;
  readonly targetCrop: NormalizedCropRect | null;
}
export interface MacStageSlotCropOutput { readonly activeCrop: NormalizedCropRect | null; readonly source: MacStageSlotCropSource; }
export const MAC_STAGE_SLOT_CROP_RESOLUTION_CHIPS: WasmMacChip<MacStageSlotCropColdPolicy, MacStageSlotCropHotInput, MacStageSlotCropOutput> =
  {
    run(table, input) {
      return evalNetworkWasm<{ table: MacStageSlotCropColdPolicy; input: MacStageSlotCropHotInput }, MacStageSlotCropOutput>('mac_mac_remote_window_stage_slot_crop', { table, input });
    },
  };
export const resolveMacStageSlotCrop = (input: MacStageSlotCropHotInput, policy: MacStageSlotCropColdPolicy = DEFAULT_MAC_STAGE_SLOT_CROP_POLICY): NormalizedCropRect | null =>
  MAC_STAGE_SLOT_CROP_RESOLUTION_CHIPS.run(policy, input).activeCrop;
