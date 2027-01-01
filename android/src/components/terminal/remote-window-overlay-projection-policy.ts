import { REMOTE_WINDOW_CLOSE_DIALOG_POLICY_TABLE, REMOTE_WINDOW_ASPECT_RESIZE_TABLE, REMOTE_WINDOW_RENDER_SURFACE_TABLE, REMOTE_WINDOW_LOCKED_SLICE_PHASE_TABLE, REMOTE_WINDOW_CONTROLLER_DISPOSITION_TABLE, REMOTE_WINDOW_PERSISTENT_BOTTOM_DOCK_RESERVE_TABLE } from './remote-window-overlay-projection-policy.tables.generated';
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
  const surfacePick: Record<'true' | 'false', RemoteWindowRenderSurfaceOutput> = {
    true: pipSuppressedOutput,
    false: normalOutput,
  };
  return surfacePick[String(row.suppressAllChromeForPip) as 'true' | 'false'];
}

// 4. Remote Window Locked Slice & Phase Traits Projection Policy (direct decideWorkspaceExact)
export interface RemoteWindowLockedSlicePhaseRow {
  readonly phase: 'closed' | 'targetEnumerating' | 'pickerOpen' | 'targetLocked';
  readonly isLocked: boolean;
  readonly isPickerOrEnumerating: boolean;
  readonly isActiveOverlayPhase: boolean;
  readonly useLockedTargetFields: boolean;
}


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
  const modePick: Record<'true' | 'false', 'floating' | 'fullscreen'> = {
    true: facts.lockedMode,
    false: 'floating',
  };
  const mode = modePick[String(row.useLockedTargetFields) as 'true' | 'false'];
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

// 6. Persistent Bottom Dock Reserve Policy (direct decideWorkspaceExact)
export const REMOTE_WINDOW_PERSISTENT_BOTTOM_DOCK_RESERVE_PX = 56;

export interface RemoteWindowPersistentBottomDockReserveInput {
  readonly phase: 'closed' | 'targetEnumerating' | 'pickerOpen' | 'targetLocked';
  readonly mode: 'floating' | 'fullscreen';
  readonly showBottomDock: boolean;
  readonly pipActive: boolean;
  readonly androidMinimalChrome: boolean;
  readonly immersiveFullscreen: boolean;
  readonly landscapeFullscreen: boolean;
  readonly sideRailsActive: boolean;
  readonly workspaceSplit: boolean;
  readonly workspaceQuad: boolean;
  readonly workspacePaneZoomed: boolean;
  readonly workspacePreviewTile: boolean;
}

export interface RemoteWindowPersistentBottomDockReserveRow {
  readonly isLockedFullscreen: boolean;
  readonly showBottomDock: boolean | undefined;
  readonly dockSuppressed: boolean | undefined;
  readonly isUnzoomedNonQuadSplit: boolean | undefined;
  readonly reservePx: number;
}

export function resolveRemoteWindowPersistentBottomDockReservePx(
  input: RemoteWindowPersistentBottomDockReserveInput,
  table: readonly RemoteWindowPersistentBottomDockReserveRow[] = REMOTE_WINDOW_PERSISTENT_BOTTOM_DOCK_RESERVE_TABLE,
): number {
  return decideWorkspaceExact(table, {
    isLockedFullscreen: input.phase === 'targetLocked' && input.mode === 'fullscreen',
    showBottomDock: input.showBottomDock,
    dockSuppressed:
      input.pipActive
      || input.androidMinimalChrome
      || input.immersiveFullscreen
      || input.sideRailsActive
      || input.workspacePreviewTile,
    isUnzoomedNonQuadSplit: input.workspaceSplit && !input.workspaceQuad && !input.workspacePaneZoomed,
  }).reservePx;
}

export { REMOTE_WINDOW_CLOSE_DIALOG_POLICY_TABLE, REMOTE_WINDOW_ASPECT_RESIZE_TABLE, REMOTE_WINDOW_RENDER_SURFACE_TABLE, REMOTE_WINDOW_LOCKED_SLICE_PHASE_TABLE, REMOTE_WINDOW_CONTROLLER_DISPOSITION_TABLE, REMOTE_WINDOW_PERSISTENT_BOTTOM_DOCK_RESERVE_TABLE };
