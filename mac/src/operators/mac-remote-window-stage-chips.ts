import type { CSSProperties } from 'react';
import { bindTypedChips, chip, decideRow, type CompositeChip, type RemoteWindowDisplayMode } from '@zterm/shared';
import type { MacRemoteWindowPhase } from './mac-remote-window-client-chips';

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

export const MAC_STAGE_VIEWPORT_GEOMETRY_CHIPS: CompositeChip<MacStageViewportColdPolicy, MacStageViewportHotInput, MacStageViewportGeometryOutput> =
  bindTypedChips('mac_remote_window.stage_viewport_geometry.chips', 'stage_viewport_facts', 'stage_viewport_geometry', [
    chip('decide_stage_viewport_mode', 'stage_viewport_facts', 'resolved_viewport_mode', 'Pure',
      (cold: MacStageViewportColdPolicy, input: MacStageViewportHotInput): ResolvedMacStageViewportMode => {
        const needsInPanelPicker = input.hasSourcePersistKey && !input.hasSlotCropProp;
        const hasViewerCrop = input.viewerCropRect !== null;
        const row = decideRow(cold.rules, (r) =>
          r.needsInPanelPicker === needsInPanelPicker
          && (r.isLayoutPreview === undefined || r.isLayoutPreview === input.isLayoutPreview)
          && (r.hasViewerCrop === undefined || r.hasViewerCrop === hasViewerCrop)
          && (r.isActual1to1 === undefined || r.isActual1to1 === input.isActual1to1));
        return { mode: row.mode, input };
      }),
    chip('compute_stage_viewport_metrics', 'resolved_viewport_mode', 'stage_viewport_geometry', 'Pure',
      (cold: MacStageViewportColdPolicy, stage: ResolvedMacStageViewportMode): MacStageViewportGeometryOutput => {
        const { mode, input } = stage;
        const dpr = Number.isFinite(input.dpr) && input.dpr > 0 ? input.dpr : cold.defaultDpr;
        const previewOrigW = input.previewOrigWidth || cold.defaultPreviewWidth;
        const previewOrigH = input.previewOrigHeight || cold.defaultPreviewHeight;
        let boxW = previewOrigW;
        let boxH = previewOrigH;
        let scale = 1;
        if (mode === 'layout-preview') {
          const availW = input.surfaceWidth > cold.minSurfaceForPaddingPx ? input.surfaceWidth - cold.previewPaddingPx : previewOrigW;
          const availH = input.surfaceHeight > cold.minSurfaceForPaddingPx ? input.surfaceHeight - cold.previewPaddingPx : previewOrigH;
          const rawScale = Math.min(availW / previewOrigW, availH / previewOrigH);
          scale = input.appScaleMode === 'actual' ? Math.min(1, rawScale) : rawScale;
          boxW = Math.max(cold.minPreviewWidthPx, Math.round(previewOrigW * scale));
          boxH = Math.max(cold.minPreviewHeightPx, Math.round(previewOrigH * scale));
        } else if (mode === 'cropped-aspect-box' && input.viewerCropRect) {
          const crop = input.viewerCropRect;
          const origW = (input.videoWidth > 0 ? Math.round((input.videoWidth * crop.nw) / dpr) : 0) || input.activeSlotOrigWidth || cold.defaultCropWidth;
          const origH = (input.videoHeight > 0 ? Math.round((input.videoHeight * crop.nh) / dpr) : 0) || input.activeSlotOrigHeight || cold.defaultCropHeight;
          const rawCropScale = Math.min((input.surfaceWidth > 0 ? input.surfaceWidth : origW) / origW, (input.surfaceHeight > 0 ? input.surfaceHeight : origH) / origH);
          scale = input.isActual1to1 ? Math.min(1, rawCropScale) : rawCropScale;
          boxW = Math.max(1, Math.round(origW * scale));
          boxH = Math.max(1, Math.round(origH * scale));
        }
        const croppedVideoStyle: CSSProperties = input.viewerCropRect
          ? { ...buildCropTransformStyle(input.viewerCropRect), objectFit: 'fill' } : { objectFit: 'fill' };
        const logicalW = input.videoWidth > 0 ? Math.round(input.videoWidth / dpr)
          : (input.activeWindowWidth && input.activeWindowWidth > 0 ? Math.round(input.activeWindowWidth) : undefined);
        const logicalH = input.videoHeight > 0 ? Math.round(input.videoHeight / dpr)
          : (input.activeWindowHeight && input.activeWindowHeight > 0 ? Math.round(input.activeWindowHeight) : undefined);
        const uncroppedVideoStyle: CSSProperties = input.isActual1to1
          ? { width: logicalW ? `${logicalW}px` : 'auto', height: logicalH ? `${logicalH}px` : 'auto', maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', objectPosition: 'center center' }
          : { width: '100%', height: '100%', objectFit: input.displayMode === 'fill' ? 'cover' : 'contain', objectPosition: 'center center' };
        const maskOverlayStyle: CSSProperties = input.fallbackMaskCropRect
          ? { ...buildCropTransformStyle(input.fallbackMaskCropRect), pointerEvents: 'none', zIndex: 2 }
          : { position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 2 };
        const screenshotFit: 'fill' | 'cover' | 'contain' =
          input.viewerCropRect ? 'fill' : !input.isActual1to1 && input.displayMode === 'fill' ? 'cover' : 'contain';
        return { mode, previewOrigW, previewOrigH, boxW, boxH, scale, croppedVideoStyle, uncroppedVideoStyle, maskOverlayStyle, screenshotFit };
      }),
  ]);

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

export const MAC_STAGE_INTERCEPTED_KEY_CHIPS: CompositeChip<readonly MacStageInterceptedKeyRow[], MacStageInterceptedKeyHotInput, MacStageInterceptedKeyAction> =
  bindTypedChips('mac_remote_window.stage_intercepted_key.chips', 'intercepted_key_event', 'intercepted_key_action', [
    chip('classify_intercepted_shortcut_key', 'intercepted_key_event', 'classified_shortcut_key', 'Pure',
      (_t: readonly MacStageInterceptedKeyRow[], p: MacStageInterceptedKeyHotInput): ClassifiedMacStageInterceptedKeyFacts => {
        const lowerKey = p.key.toLowerCase();
        return {
          isCmdV: p.metaKey && !p.ctrlKey && !p.altKey && !p.shiftKey && (p.code === 'KeyV' || lowerKey === 'v'),
          phase: p.phase,
          canPasteChangedClipboard: p.autoSyncClipboard && p.hasTransport && p.hasClipboardText && p.clipboardDiffersFromLastSig,
          suppressedCmdVUp: p.suppressedCmdVUp,
          isCmdCopyOrCutUp: p.phase === 'up' && p.metaKey && (lowerKey === 'c' || lowerKey === 'x'),
        };
      }),
    chip('decide_intercepted_shortcut_action', 'classified_shortcut_key', 'intercepted_key_action', 'Pure',
      (table: readonly MacStageInterceptedKeyRow[], facts: ClassifiedMacStageInterceptedKeyFacts): MacStageInterceptedKeyAction =>
        decideRow(table, (r) =>
          r.isCmdV === facts.isCmdV
          && (r.phase === undefined || r.phase === facts.phase)
          && (r.canPasteChangedClipboard === undefined || r.canPasteChangedClipboard === facts.canPasteChangedClipboard)
          && (r.suppressedCmdVUp === undefined || r.suppressedCmdVUp === facts.suppressedCmdVUp)
          && (r.isCmdCopyOrCutUp === undefined || r.isCmdCopyOrCutUp === facts.isCmdCopyOrCutUp)).action),
  ]);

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

export const MAC_STAGE_MENU_ANCHOR_CHIPS: CompositeChip<MacStageMenuAnchorColdPolicy, MacStageMenuAnchorHotInput, MacStageMenuAnchorOutput> =
  bindTypedChips('mac_remote_window.stage_menu_anchor.chips', 'menu_anchor_facts', 'menu_anchor_styles', [
    chip('resolve_menu_anchor_mode', 'menu_anchor_facts', 'classified_menu_anchor', 'Pure',
      (cold: MacStageMenuAnchorColdPolicy, input: MacStageMenuAnchorHotInput): ClassifiedMacStageMenuAnchor => ({
        mode: decideRow(cold.rules, (r) => r.hasRailAnchor === Boolean(input.railAnchorRect)).positionMode, input,
      })),
    chip('compute_clamped_menu_styles', 'classified_menu_anchor', 'menu_anchor_styles', 'Pure',
      (cold: MacStageMenuAnchorColdPolicy, stage: ClassifiedMacStageMenuAnchor): MacStageMenuAnchorOutput => {
        const { mode, input } = stage;
        const vw = input.viewportWidth > 0 ? input.viewportWidth : 1200;
        const vh = input.viewportHeight > 0 ? input.viewportHeight : 800;
        const rail = input.railAnchorRect;
        const netStatsStyle: CSSProperties = mode === 'fixed-rail' && rail
          ? { position: 'fixed', right: Math.max(cold.railRightMinPx, vw - rail.left + cold.railGapPx), top: Math.max(12, Math.min(rail.top, vh - cold.netStatsReserveHeightPx)), zIndex: 1380 }
          : { position: 'absolute', top: '100%', right: 120, marginTop: 6, zIndex: 1360 };
        const controlCenterStyle: CSSProperties = mode === 'fixed-rail' && rail
          ? { position: 'fixed', right: Math.max(cold.railRightMinPx, vw - rail.left + cold.railGapPx), top: Math.max(12, Math.min(rail.top - cold.controlCenterTopOffsetPx, vh - cold.controlCenterReserveHeightPx)), zIndex: 1380 }
          : { position: 'absolute', top: '100%', right: 12, marginTop: 6, zIndex: 1350 };
        const tp = input.targetMenuPosition;
        const appsMenuPositionStyle: CSSProperties = {
          position: 'fixed',
          left: tp?.left ?? (rail ? Math.max(cold.edgeMarginPx, Math.min(rail.left, vw - (cold.targetMaxWidthPx + cold.edgeMarginPx))) : cold.edgeMarginPx),
          top: tp?.top ?? (rail ? Math.max(cold.edgeMarginPx, Math.min(rail.bottom + cold.railGapPx, vh - 428)) : 56),
          width: tp?.width ?? cold.targetMaxWidthPx,
          maxWidth: tp?.width ?? `calc(100vw - ${cold.edgeMarginPx * 2}px)`,
          maxHeight: tp?.maxHeight ?? `${Math.round(cold.targetMaxViewportHeightRatio * 100)}vh`,
        };
        return { netStatsStyle, controlCenterStyle, appsMenuPositionStyle };
      }),
  ]);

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
  const row = decideRow(MAC_STAGE_RECOVERY_BANNER_TABLE, (r) => r.phaseClass === phaseClass);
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
export const MAC_STAGE_SLOT_CROP_RESOLUTION_CHIPS: CompositeChip<MacStageSlotCropColdPolicy, MacStageSlotCropHotInput, MacStageSlotCropOutput> =
  bindTypedChips('mac_remote_window.stage_slot_crop.chips', 'slot_crop_candidates', 'resolved_slot_crop', [
    chip('pick_raw_slot_crop', 'slot_crop_candidates', 'classified_slot_crop', 'Pure',
      (cold: MacStageSlotCropColdPolicy, h: MacStageSlotCropHotInput) => {
        const raw = h.propCrop ?? h.liveCrop ?? h.targetCrop ?? null;
        const isFullFrame = raw !== null && raw.nw >= cold.fullFrameThreshold && raw.nh >= cold.fullFrameThreshold;
        return { h, raw, isFullFrame };
      }),
    chip('decide_active_slot_crop', 'classified_slot_crop', 'resolved_slot_crop', 'Pure',
      (cold: MacStageSlotCropColdPolicy, s: { h: MacStageSlotCropHotInput; raw: NormalizedCropRect | null; isFullFrame: boolean }): MacStageSlotCropOutput => {
        const row = decideRow(cold.rules, (r) =>
          r.hasPropCrop === (s.h.propCrop !== null)
          && (r.hasLiveCrop === undefined || r.hasLiveCrop === (s.h.liveCrop !== null))
          && (r.hasTargetCrop === undefined || r.hasTargetCrop === (s.h.targetCrop !== null))
          && (r.isFullFrame === undefined || r.isFullFrame === s.isFullFrame));
        return { activeCrop: row.source === 'none' ? null : s.raw, source: row.source };
      }),
  ]);
export const resolveMacStageSlotCrop = (input: MacStageSlotCropHotInput, policy: MacStageSlotCropColdPolicy = DEFAULT_MAC_STAGE_SLOT_CROP_POLICY): NormalizedCropRect | null =>
  MAC_STAGE_SLOT_CROP_RESOLUTION_CHIPS.run(policy, input).activeCrop;
