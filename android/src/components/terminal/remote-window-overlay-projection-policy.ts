// @policy-table
import {
  evalNetworkWasm,
} from '@zterm/shared';
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';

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


export const REMOTE_WINDOW_CLOSE_DIALOG_CHIPS: WasmTerminalChip<readonly RemoteWindowCloseDialogPolicyRow[], RemoteWindowCloseDialogHotInput, RemoteWindowCloseDialogPolicyOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly RemoteWindowCloseDialogPolicyRow[]; input: RemoteWindowCloseDialogHotInput }, RemoteWindowCloseDialogPolicyOutput>('android_terminal_remote_window_overlay_projection_close_dialog', { table: table, input: input });
  },
};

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

export const REMOTE_WINDOW_ASPECT_RESIZE_CHIPS: WasmTerminalChip<readonly RemoteWindowAspectResizeRow[], RemoteWindowAspectResizeHotInput, RemoteWindowAspectResizeOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly RemoteWindowAspectResizeRow[]; input: RemoteWindowAspectResizeHotInput }, RemoteWindowAspectResizeOutput>('android_terminal_remote_window_overlay_projection_aspect_resize', { table: table, input: input });
  },
};

export function decideRemoteWindowAspectResizePolicy(
  table: readonly RemoteWindowAspectResizeRow[],
  input: RemoteWindowAspectResizeHotInput,
): RemoteWindowAspectResizeOutput {
  return REMOTE_WINDOW_ASPECT_RESIZE_CHIPS.run(table, input);
}

// 3. Remote Window Render Surface & Overlay Chrome Visibility Policy (direct decideWorkspaceExact)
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
  const row = decideWorkspaceExact(table, {
    pipActive: facts.pipActive,
    mode: facts.mode,
    embedded: facts.embedded,
    landscapeFullscreen: facts.landscapeFullscreen,
  });
  const locked = facts.phase === 'targetLocked';
  const normalOutput: RemoteWindowRenderSurfaceOutput = {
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
  const pipSuppressedOutput: RemoteWindowRenderSurfaceOutput = {
    surfaceMode: row.surfaceMode, containerStyleKind: row.containerStyleKind, quickBarSuppressed: true,
    showLockedToolbar: false, showBottomDock: false, showFloatingResizeHandles: false,
    showDesktopCandidatePill: false, showDesktopCandidateLayer: false, showNetworkHud: false,
    showCompositeStrip: false, showVirtualMouseCursor: false,
  };
  return row.suppressAllChromeForPip ? pipSuppressedOutput : normalOutput;
}

// 4. Remote Window Locked Slice & Phase Traits Projection Policy (direct decideWorkspaceExact)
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
  const row = decideWorkspaceExact(table, { phase: facts.phase });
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

export const REMOTE_WINDOW_CONTROLLER_DISPOSITION_CHIPS: WasmTerminalChip<readonly RemoteWindowControllerDispositionRow[], RemoteWindowControllerDispositionInput, RemoteWindowControllerDispositionOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly RemoteWindowControllerDispositionRow[]; input: RemoteWindowControllerDispositionInput }, RemoteWindowControllerDispositionOutput>('android_terminal_remote_window_overlay_projection_controller_disposition', { table: table, input: input });
  },
};

interface WasmTerminalChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}
