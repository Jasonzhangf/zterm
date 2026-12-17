import { bindTypedChips, chip, decideRow, type CompositeChip } from '@zterm/shared';

// 1. Remote Window Close Result & Dialog Projection Policy (4-Slot CompositeChip)
export type RemoteWindowClosePhaseKind =
  | 'closed' | 'idle' | 'confirming' | 'closing' | 'unsupported' | 'not_closed' | 'failed' | 'unverified';
export type RemoteWindowCloseActionSlot = 'none' | 'cancel-confirm' | 'confirm' | 'exit-local';

export interface RemoteWindowCloseDialogPolicyRow {
  readonly phaseKind: RemoteWindowClosePhaseKind;
  readonly isClosedOutcome: boolean;
  readonly open: boolean;
  readonly tone: 'warning' | 'error';
  readonly title: string;
  readonly fixedDialogMessage: string | null;
  readonly confirmLabel: string | undefined;
  readonly cancelLabel: string | undefined;
  readonly busy: boolean;
  readonly showCancel: boolean;
  readonly cancelSlot: RemoteWindowCloseActionSlot;
  readonly confirmSlot: RemoteWindowCloseActionSlot;
  readonly preferPayloadErrorOnResult: boolean;
  readonly fallbackResultMessage: string;
}

// @table:decisions module=remote_window_overlay_projection_policy object=RemoteWindowCloseDialogAndOutcomePolicy
export const REMOTE_WINDOW_CLOSE_DIALOG_POLICY_TABLE: readonly RemoteWindowCloseDialogPolicyRow[] = Object.freeze([
  { phaseKind: 'closed', isClosedOutcome: true, open: false, tone: 'warning', title: '', fixedDialogMessage: null, confirmLabel: undefined, cancelLabel: undefined, busy: false, showCancel: false, cancelSlot: 'none', confirmSlot: 'none', preferPayloadErrorOnResult: false, fallbackResultMessage: '' },
  { phaseKind: 'idle', isClosedOutcome: false, open: false, tone: 'warning', title: '', fixedDialogMessage: null, confirmLabel: undefined, cancelLabel: undefined, busy: false, showCancel: false, cancelSlot: 'none', confirmSlot: 'none', preferPayloadErrorOnResult: false, fallbackResultMessage: '' },
  { phaseKind: 'confirming', isClosedOutcome: false, open: true, tone: 'warning', title: '关闭远端窗口？', fixedDialogMessage: '这会请求远端关闭当前窗口并释放该串流资源，操作不可撤销。', confirmLabel: '关闭远端窗口', cancelLabel: '取消', busy: false, showCancel: true, cancelSlot: 'cancel-confirm', confirmSlot: 'confirm', preferPayloadErrorOnResult: false, fallbackResultMessage: '' },
  { phaseKind: 'closing', isClosedOutcome: false, open: true, tone: 'warning', title: '正在关闭远端窗口…', fixedDialogMessage: '关闭请求已发出，正在等待远端确认。', confirmLabel: '关闭中…', cancelLabel: '', busy: true, showCancel: false, cancelSlot: 'none', confirmSlot: 'none', preferPayloadErrorOnResult: false, fallbackResultMessage: '' },
  { phaseKind: 'unsupported', isClosedOutcome: false, open: true, tone: 'warning', title: '远端不支持关闭', fixedDialogMessage: null, confirmLabel: '本地退出', cancelLabel: '', busy: false, showCancel: false, cancelSlot: 'none', confirmSlot: 'exit-local', preferPayloadErrorOnResult: true, fallbackResultMessage: '该远端目标不支持远程关闭。' },
  { phaseKind: 'not_closed', isClosedOutcome: false, open: true, tone: 'error', title: '远端窗口未关闭', fixedDialogMessage: null, confirmLabel: '重试', cancelLabel: '本地退出', busy: false, showCancel: true, cancelSlot: 'exit-local', confirmSlot: 'confirm', preferPayloadErrorOnResult: false, fallbackResultMessage: '远端窗口仍在运行，未确认关闭。' },
  { phaseKind: 'failed', isClosedOutcome: false, open: true, tone: 'error', title: '远端关闭失败', fixedDialogMessage: null, confirmLabel: '重试', cancelLabel: '本地退出', busy: false, showCancel: true, cancelSlot: 'exit-local', confirmSlot: 'confirm', preferPayloadErrorOnResult: true, fallbackResultMessage: '无法确认远端窗口是否已关闭。' },
  { phaseKind: 'unverified', isClosedOutcome: false, open: true, tone: 'error', title: '关闭结果未确认', fixedDialogMessage: null, confirmLabel: '重试', cancelLabel: '本地退出', busy: false, showCancel: true, cancelSlot: 'exit-local', confirmSlot: 'confirm', preferPayloadErrorOnResult: true, fallbackResultMessage: '无法确认远端窗口是否已关闭。' },
]);

export interface RemoteWindowCloseDialogHotInput {
  readonly rawPhaseOrStatus?: string | null;
  readonly stateOrPayloadMessage?: string | null;
}

export interface RemoteWindowCloseDialogPolicyOutput {
  readonly phaseKind: RemoteWindowClosePhaseKind;
  readonly isClosedOutcome: boolean;
  readonly open: boolean;
  readonly tone: 'warning' | 'error';
  readonly title: string;
  readonly dialogMessage: string | undefined;
  readonly confirmLabel: string | undefined;
  readonly cancelLabel: string | undefined;
  readonly busy: boolean;
  readonly showCancel: boolean;
  readonly cancelSlot: RemoteWindowCloseActionSlot;
  readonly confirmSlot: RemoteWindowCloseActionSlot;
  readonly resolvedResultMessage: string;
}

const KNOWN_CLOSE_PHASES = new Set<RemoteWindowClosePhaseKind>([
  'closed', 'idle', 'confirming', 'closing', 'unsupported', 'not_closed', 'failed', 'unverified',
]);

export const REMOTE_WINDOW_CLOSE_DIALOG_CHIPS: CompositeChip<
  readonly RemoteWindowCloseDialogPolicyRow[],
  RemoteWindowCloseDialogHotInput,
  RemoteWindowCloseDialogPolicyOutput
> = bindTypedChips('remote_window_overlay.close_dialog.chips', 'close_dialog_facts', 'close_dialog_projection', [
  chip<readonly RemoteWindowCloseDialogPolicyRow[], RemoteWindowCloseDialogHotInput, { readonly phaseKind: RemoteWindowClosePhaseKind; readonly stateOrPayloadMessage: string | null }>(
    'normalize_close_dialog_phase', 'close_dialog_facts', 'normalized_close_dialog_facts', 'Pure',
    (_table, input) => {
      const raw = (input.rawPhaseOrStatus ?? '') as RemoteWindowClosePhaseKind;
      return {
        phaseKind: KNOWN_CLOSE_PHASES.has(raw) ? raw : 'unverified',
        stateOrPayloadMessage: input.stateOrPayloadMessage ?? null,
      };
    },
  ),
  chip<readonly RemoteWindowCloseDialogPolicyRow[], { readonly phaseKind: RemoteWindowClosePhaseKind; readonly stateOrPayloadMessage: string | null }, RemoteWindowCloseDialogPolicyOutput>(
    'project_close_dialog_policy', 'normalized_close_dialog_facts', 'close_dialog_projection', 'Pure',
    (table, facts) => {
      const row = decideRow(table, (c) => c.phaseKind === facts.phaseKind);
      return {
        phaseKind: row.phaseKind,
        isClosedOutcome: row.isClosedOutcome,
        open: row.open,
        tone: row.tone,
        title: row.title,
        dialogMessage: row.fixedDialogMessage !== null ? row.fixedDialogMessage : row.open ? (facts.stateOrPayloadMessage ?? undefined) : undefined,
        confirmLabel: row.confirmLabel,
        cancelLabel: row.cancelLabel,
        busy: row.busy,
        showCancel: row.showCancel,
        cancelSlot: row.cancelSlot,
        confirmSlot: row.confirmSlot,
        resolvedResultMessage: row.preferPayloadErrorOnResult && facts.stateOrPayloadMessage ? facts.stateOrPayloadMessage : row.fallbackResultMessage,
      };
    },
  ),
]);

export function decideRemoteWindowCloseDialogPolicy(
  table: readonly RemoteWindowCloseDialogPolicyRow[],
  input: RemoteWindowCloseDialogHotInput,
): RemoteWindowCloseDialogPolicyOutput {
  return REMOTE_WINDOW_CLOSE_DIALOG_CHIPS.run(table, input);
}

// 2. Remote Window Aspect Resize Eligibility & PPI Width Mode Policy (4-Slot CompositeChip)
export type RemoteWindowAspectResizeMode = 'skip-resize' | 'preserve-current-width' | 'ppi-scaled-width';

export interface RemoteWindowAspectResizeRow {
  readonly eligibleToResize: boolean;
  readonly isPpiMode: boolean | undefined;
  readonly isNarrowSurface: boolean | undefined;
  readonly isBrowserTarget: boolean | undefined;
  readonly resizeMode: RemoteWindowAspectResizeMode;
  readonly ppiScale: number;
  readonly minWidthPx: number;
  readonly maxWidthPx: number;
}

// @table:decisions module=remote_window_overlay_projection_policy object=RemoteWindowAspectResizePolicy
export const REMOTE_WINDOW_ASPECT_RESIZE_TABLE: readonly RemoteWindowAspectResizeRow[] = Object.freeze([
  { eligibleToResize: false, isPpiMode: undefined, isNarrowSurface: undefined, isBrowserTarget: undefined, resizeMode: 'skip-resize', ppiScale: 1.0, minWidthPx: 0, maxWidthPx: 0 },
  { eligibleToResize: true, isPpiMode: false, isNarrowSurface: undefined, isBrowserTarget: undefined, resizeMode: 'preserve-current-width', ppiScale: 1.0, minWidthPx: 360, maxWidthPx: 0 },
  { eligibleToResize: true, isPpiMode: true, isNarrowSurface: true, isBrowserTarget: true, resizeMode: 'ppi-scaled-width', ppiScale: 1.15, minWidthPx: 390, maxWidthPx: 540 },
  { eligibleToResize: true, isPpiMode: true, isNarrowSurface: true, isBrowserTarget: false, resizeMode: 'ppi-scaled-width', ppiScale: 1.30, minWidthPx: 450, maxWidthPx: 1150 },
  { eligibleToResize: true, isPpiMode: true, isNarrowSurface: false, isBrowserTarget: undefined, resizeMode: 'ppi-scaled-width', ppiScale: 1.18, minWidthPx: 450, maxWidthPx: 1150 },
]);

export interface RemoteWindowAspectResizeHotInput {
  readonly resizePolicy: 'preserve-remote' | 'resize-remote' | 'resize-remote-ppi';
  readonly targetEligibleForAdapt: boolean;
  readonly hasValidSurfaceSize: boolean;
  readonly surfaceWidthPx: number;
  readonly aspectDeltaExceedsThresholdOrForced: boolean;
  readonly isBrowserTarget: boolean;
}

export interface RemoteWindowAspectResizeOutput {
  readonly resizeMode: RemoteWindowAspectResizeMode;
  readonly ppiScale: number;
  readonly minWidthPx: number;
  readonly maxWidthPx: number;
}

export const REMOTE_WINDOW_ASPECT_RESIZE_CHIPS: CompositeChip<
  readonly RemoteWindowAspectResizeRow[],
  RemoteWindowAspectResizeHotInput,
  RemoteWindowAspectResizeOutput
> = bindTypedChips('remote_window_overlay.aspect_resize.chips', 'aspect_resize_facts', 'aspect_resize_plan', [
  chip<readonly RemoteWindowAspectResizeRow[], RemoteWindowAspectResizeHotInput, { readonly eligibleToResize: boolean; readonly isPpiMode: boolean; readonly isNarrowSurface: boolean; readonly isBrowserTarget: boolean }>(
    'classify_aspect_resize_facts', 'aspect_resize_facts', 'classified_aspect_resize_facts', 'Pure',
    (_table, input) => ({
      eligibleToResize: input.resizePolicy !== 'preserve-remote' && input.targetEligibleForAdapt && input.hasValidSurfaceSize && input.aspectDeltaExceedsThresholdOrForced,
      isPpiMode: input.resizePolicy === 'resize-remote-ppi',
      isNarrowSurface: input.surfaceWidthPx < 520,
      isBrowserTarget: input.isBrowserTarget,
    }),
  ),
  chip<readonly RemoteWindowAspectResizeRow[], { readonly eligibleToResize: boolean; readonly isPpiMode: boolean; readonly isNarrowSurface: boolean; readonly isBrowserTarget: boolean }, RemoteWindowAspectResizeOutput>(
    'decide_aspect_resize_plan', 'classified_aspect_resize_facts', 'aspect_resize_plan', 'Pure',
    (table, facts) => {
      const row = decideRow(table, (c) =>
        c.eligibleToResize === facts.eligibleToResize
        && (c.isPpiMode === undefined || c.isPpiMode === facts.isPpiMode)
        && (c.isNarrowSurface === undefined || c.isNarrowSurface === facts.isNarrowSurface)
        && (c.isBrowserTarget === undefined || c.isBrowserTarget === facts.isBrowserTarget),
      );
      return { resizeMode: row.resizeMode, ppiScale: row.ppiScale, minWidthPx: row.minWidthPx, maxWidthPx: row.maxWidthPx };
    },
  ),
]);

export function decideRemoteWindowAspectResizePolicy(
  table: readonly RemoteWindowAspectResizeRow[],
  input: RemoteWindowAspectResizeHotInput,
): RemoteWindowAspectResizeOutput {
  return REMOTE_WINDOW_ASPECT_RESIZE_CHIPS.run(table, input);
}

// 3. Remote Window Render Surface & Overlay Chrome Visibility Policy (direct decideRow)
export type RemoteWindowRenderSurfaceMode = 'pip-pure-video' | 'fullscreen' | 'floating' | 'embedded';
export type RemoteWindowOverlayContainerStyleKind =
  | 'pip-fixed-black' | 'fullscreen-zero-padding' | 'fullscreen-standard' | 'embedded-floating' | 'standalone-floating';

export interface RemoteWindowRenderSurfaceRow {
  readonly pipActive: boolean;
  readonly mode: 'floating' | 'fullscreen' | undefined;
  readonly embedded: boolean | undefined;
  readonly landscapeFullscreen: boolean | undefined;
  readonly surfaceMode: RemoteWindowRenderSurfaceMode;
  readonly containerStyleKind: RemoteWindowOverlayContainerStyleKind;
  readonly suppressAllChromeForPip: boolean;
  readonly showFloatingResizeHandles: boolean;
}

// @table:decisions module=remote_window_overlay_projection_policy object=RemoteWindowRenderSurfaceProjectionPolicy
export const REMOTE_WINDOW_RENDER_SURFACE_TABLE: readonly RemoteWindowRenderSurfaceRow[] = Object.freeze([
  { pipActive: true, mode: undefined, embedded: undefined, landscapeFullscreen: undefined, surfaceMode: 'pip-pure-video', containerStyleKind: 'pip-fixed-black', suppressAllChromeForPip: true, showFloatingResizeHandles: false },
  { pipActive: false, mode: 'fullscreen', embedded: undefined, landscapeFullscreen: true, surfaceMode: 'fullscreen', containerStyleKind: 'fullscreen-zero-padding', suppressAllChromeForPip: false, showFloatingResizeHandles: false },
  { pipActive: false, mode: 'fullscreen', embedded: undefined, landscapeFullscreen: false, surfaceMode: 'fullscreen', containerStyleKind: 'fullscreen-standard', suppressAllChromeForPip: false, showFloatingResizeHandles: false },
  { pipActive: false, mode: 'floating', embedded: true, landscapeFullscreen: undefined, surfaceMode: 'embedded', containerStyleKind: 'embedded-floating', suppressAllChromeForPip: false, showFloatingResizeHandles: true },
  { pipActive: false, mode: 'floating', embedded: false, landscapeFullscreen: undefined, surfaceMode: 'floating', containerStyleKind: 'standalone-floating', suppressAllChromeForPip: false, showFloatingResizeHandles: true },
]);

export interface RemoteWindowRenderSurfaceHotInput {
  readonly phase: 'closed' | 'targetEnumerating' | 'pickerOpen' | 'targetLocked';
  readonly mode: 'floating' | 'fullscreen';
  readonly pipActive: boolean;
  readonly landscapeFullscreen: boolean;
  readonly embedded: boolean;
  readonly embeddedFullscreen: boolean;
  readonly showEmbeddedLockedToolbar: boolean;
  readonly isDesktopTarget: boolean;
  readonly networkHudOpen: boolean;
  readonly hasCompositeLayout: boolean;
  readonly hasLockedAppWindowGroup: boolean;
  readonly inputModeIsMouse: boolean;
}

export interface RemoteWindowRenderSurfaceOutput {
  readonly surfaceMode: RemoteWindowRenderSurfaceMode;
  readonly containerStyleKind: RemoteWindowOverlayContainerStyleKind;
  readonly quickBarSuppressed: boolean;
  readonly showLockedToolbar: boolean;
  readonly showBottomDock: boolean;
  readonly showFloatingResizeHandles: boolean;
  readonly showDesktopCandidatePill: boolean;
  readonly showDesktopCandidateLayer: boolean;
  readonly showNetworkHud: boolean;
  readonly showCompositeStrip: boolean;
  readonly showVirtualMouseCursor: boolean;
}

export function decideRemoteWindowRenderSurface(
  table: readonly RemoteWindowRenderSurfaceRow[],
  facts: RemoteWindowRenderSurfaceHotInput,
): RemoteWindowRenderSurfaceOutput {
  const row = decideRow(table, (c) =>
    c.pipActive === facts.pipActive
    && (c.mode === undefined || c.mode === facts.mode)
    && (c.embedded === undefined || c.embedded === facts.embedded)
    && (c.landscapeFullscreen === undefined || c.landscapeFullscreen === facts.landscapeFullscreen),
  );
  if (row.suppressAllChromeForPip) {
    return {
      surfaceMode: row.surfaceMode, containerStyleKind: row.containerStyleKind, quickBarSuppressed: true,
      showLockedToolbar: false, showBottomDock: false, showFloatingResizeHandles: false,
      showDesktopCandidatePill: false, showDesktopCandidateLayer: false, showNetworkHud: false,
      showCompositeStrip: false, showVirtualMouseCursor: false,
    };
  }
  const locked = facts.phase === 'targetLocked';
  return {
    surfaceMode: row.surfaceMode,
    containerStyleKind: row.containerStyleKind,
    quickBarSuppressed: !facts.embedded && (facts.phase === 'targetEnumerating' || facts.phase === 'pickerOpen' || (locked && facts.mode === 'fullscreen')),
    showLockedToolbar: !facts.embedded || facts.mode === 'fullscreen' || facts.showEmbeddedLockedToolbar,
    showBottomDock: facts.mode === 'fullscreen' && (!facts.embedded || facts.embeddedFullscreen),
    showFloatingResizeHandles: row.showFloatingResizeHandles,
    showDesktopCandidatePill: locked && facts.isDesktopTarget,
    showDesktopCandidateLayer: locked && facts.isDesktopTarget,
    showNetworkHud: facts.networkHudOpen,
    showCompositeStrip: facts.hasCompositeLayout && !facts.hasLockedAppWindowGroup,
    showVirtualMouseCursor: facts.inputModeIsMouse,
  };
}

// 4. Remote Window Locked Slice & Phase Traits Projection Policy (direct decideRow)
export interface RemoteWindowLockedSlicePhaseRow {
  readonly phase: 'closed' | 'targetEnumerating' | 'pickerOpen' | 'targetLocked';
  readonly isLocked: boolean;
  readonly isPickerOrEnumerating: boolean;
  readonly isActiveOverlayPhase: boolean;
  readonly useLockedTargetFields: boolean;
}

// @table:decisions module=remote_window_overlay_projection_policy object=RemoteWindowLockedSlicePhasePolicy
export const REMOTE_WINDOW_LOCKED_SLICE_PHASE_TABLE: readonly RemoteWindowLockedSlicePhaseRow[] = Object.freeze([
  { phase: 'closed', isLocked: false, isPickerOrEnumerating: false, isActiveOverlayPhase: false, useLockedTargetFields: false },
  { phase: 'targetEnumerating', isLocked: false, isPickerOrEnumerating: true, isActiveOverlayPhase: true, useLockedTargetFields: false },
  { phase: 'pickerOpen', isLocked: false, isPickerOrEnumerating: true, isActiveOverlayPhase: true, useLockedTargetFields: false },
  { phase: 'targetLocked', isLocked: true, isPickerOrEnumerating: false, isActiveOverlayPhase: true, useLockedTargetFields: true },
]);

export interface RemoteWindowLockedSlicePhaseHotInput {
  readonly phase: 'closed' | 'targetEnumerating' | 'pickerOpen' | 'targetLocked';
  readonly lockedMode: 'floating' | 'fullscreen';
  readonly streamStarted: boolean;
  readonly hasNonEmptyStreamId: boolean;
  readonly dualStreamSwitchPhase: string;
}

export interface RemoteWindowLockedSlicePhaseOutput {
  readonly isLocked: boolean;
  readonly isPickerOrEnumerating: boolean;
  readonly isActiveOverlayPhase: boolean;
  readonly useLockedTargetFields: boolean;
  readonly mode: 'floating' | 'fullscreen';
  readonly isFullscreen: boolean;
  readonly isFloating: boolean;
  readonly activeStreamReady: boolean;
  readonly overviewCropVisible: boolean;
}

export function decideRemoteWindowLockedSlicePhase(
  table: readonly RemoteWindowLockedSlicePhaseRow[],
  facts: RemoteWindowLockedSlicePhaseHotInput,
): RemoteWindowLockedSlicePhaseOutput {
  const row = decideRow(table, (c) => c.phase === facts.phase);
  const mode = row.useLockedTargetFields ? facts.lockedMode : 'floating';
  return {
    isLocked: row.isLocked,
    isPickerOrEnumerating: row.isPickerOrEnumerating,
    isActiveOverlayPhase: row.isActiveOverlayPhase,
    useLockedTargetFields: row.useLockedTargetFields,
    mode,
    isFullscreen: mode === 'fullscreen',
    isFloating: mode === 'floating',
    activeStreamReady: row.useLockedTargetFields && facts.streamStarted && facts.hasNonEmptyStreamId,
    overviewCropVisible: facts.dualStreamSwitchPhase === 'overview-crop-visible',
  };
}

// 5. Remote Window Controller Close & Target Pick Disposition Policy (4-Slot CompositeChip)
export type RemoteWindowTargetPickRoute = 'reject-non-browser' | 'route-workspace-atlas' | 'select-overlay-target';

export interface RemoteWindowControllerDispositionRow {
  readonly browserRestrictedReject: boolean;
  readonly hasWorkspaceAtlas: boolean | undefined;
  readonly pickRoute: RemoteWindowTargetPickRoute;
}

// @table:decisions module=remote_window_overlay_projection_policy object=RemoteWindowControllerDispositionPolicy
export const REMOTE_WINDOW_CONTROLLER_DISPOSITION_TABLE: readonly RemoteWindowControllerDispositionRow[] = Object.freeze([
  { browserRestrictedReject: true, hasWorkspaceAtlas: undefined, pickRoute: 'reject-non-browser' },
  { browserRestrictedReject: false, hasWorkspaceAtlas: true, pickRoute: 'route-workspace-atlas' },
  { browserRestrictedReject: false, hasWorkspaceAtlas: false, pickRoute: 'select-overlay-target' },
]);

export interface RemoteWindowControllerDispositionInput {
  readonly browserOnly: boolean;
  readonly isBrowserTarget: boolean;
  readonly hasWorkspaceAtlas: boolean;
  readonly closeEmbedded: boolean;
  readonly embedded: boolean;
  readonly canStopStreams: boolean;
  readonly lockedStreamId?: string | null;
  readonly canvasStreamId?: string | null;
  readonly focusStreamId?: string | null;
  readonly pendingFocusStreamId?: string | null;
}

export interface RemoteWindowControllerDispositionOutput {
  readonly pickRoute: RemoteWindowTargetPickRoute;
  readonly suppressEmbeddedReopen: boolean;
  readonly notifyCloseEmbedded: boolean;
  readonly streamIdsToStop: readonly string[];
}

export const REMOTE_WINDOW_CONTROLLER_DISPOSITION_CHIPS: CompositeChip<
  readonly RemoteWindowControllerDispositionRow[],
  RemoteWindowControllerDispositionInput,
  RemoteWindowControllerDispositionOutput
> = bindTypedChips('remote_window_overlay.controller_disposition.chips', 'controller_disposition_facts', 'controller_disposition_plan', [
  chip<readonly RemoteWindowControllerDispositionRow[], RemoteWindowControllerDispositionInput, {
    readonly browserRestrictedReject: boolean;
    readonly hasWorkspaceAtlas: boolean;
    readonly embeddedExplicitClose: boolean;
    readonly streamIdsToStop: readonly string[];
  }>(
    'classify_controller_disposition_facts', 'controller_disposition_facts', 'classified_controller_disposition_facts', 'Pure',
    (_table, input) => {
      const ids = input.canStopStreams
        ? [...new Set([input.lockedStreamId, input.canvasStreamId, input.focusStreamId, input.pendingFocusStreamId].filter((id): id is string => Boolean(id)))]
        : [];
      return {
        browserRestrictedReject: input.browserOnly && !input.isBrowserTarget,
        hasWorkspaceAtlas: input.hasWorkspaceAtlas,
        embeddedExplicitClose: input.closeEmbedded && input.embedded,
        streamIdsToStop: ids,
      };
    },
  ),
  chip<readonly RemoteWindowControllerDispositionRow[], {
    readonly browserRestrictedReject: boolean;
    readonly hasWorkspaceAtlas: boolean;
    readonly embeddedExplicitClose: boolean;
    readonly streamIdsToStop: readonly string[];
  }, RemoteWindowControllerDispositionOutput>(
    'decide_controller_disposition_plan', 'classified_controller_disposition_facts', 'controller_disposition_plan', 'Pure',
    (table, facts) => {
      const row = decideRow(table, (c) =>
        c.browserRestrictedReject === facts.browserRestrictedReject
        && (c.hasWorkspaceAtlas === undefined || c.hasWorkspaceAtlas === facts.hasWorkspaceAtlas),
      );
      return {
        pickRoute: row.pickRoute,
        suppressEmbeddedReopen: facts.embeddedExplicitClose,
        notifyCloseEmbedded: facts.embeddedExplicitClose,
        streamIdsToStop: facts.streamIdsToStop,
      };
    },
  ),
]);
