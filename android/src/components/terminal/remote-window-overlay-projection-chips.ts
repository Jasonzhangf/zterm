import {
  bindTypedChips,
  chip,
  decideRow,
  type CompositeChip,
} from '@zterm/shared';

// ---------------------------------------------------------------------------
// 1. Remote Window Close Result & Dialog Projection Policy
//    Chip Spec §2.1 Cold Slot = readonly RemoteWindowCloseDialogPolicyRow[]
// ---------------------------------------------------------------------------

export type RemoteWindowClosePhaseKind =
  | 'closed'
  | 'idle'
  | 'confirming'
  | 'closing'
  | 'unsupported'
  | 'not_closed'
  | 'failed'
  | 'unverified';

export type RemoteWindowCloseActionSlot =
  | 'none'
  | 'cancel-confirm'
  | 'confirm'
  | 'exit-local';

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

// @table:decisions module=remote_window_overlay_projection_chips object=RemoteWindowCloseDialogAndOutcomePolicy
export const REMOTE_WINDOW_CLOSE_DIALOG_POLICY_TABLE: readonly RemoteWindowCloseDialogPolicyRow[] =
  Object.freeze([
    {
      phaseKind: 'closed',
      isClosedOutcome: true,
      open: false,
      tone: 'warning',
      title: '',
      fixedDialogMessage: null,
      confirmLabel: undefined,
      cancelLabel: undefined,
      busy: false,
      showCancel: false,
      cancelSlot: 'none',
      confirmSlot: 'none',
      preferPayloadErrorOnResult: false,
      fallbackResultMessage: '',
    },
    {
      phaseKind: 'idle',
      isClosedOutcome: false,
      open: false,
      tone: 'warning',
      title: '',
      fixedDialogMessage: null,
      confirmLabel: undefined,
      cancelLabel: undefined,
      busy: false,
      showCancel: false,
      cancelSlot: 'none',
      confirmSlot: 'none',
      preferPayloadErrorOnResult: false,
      fallbackResultMessage: '',
    },
    {
      phaseKind: 'confirming',
      isClosedOutcome: false,
      open: true,
      tone: 'warning',
      title: '关闭远端窗口？',
      fixedDialogMessage:
        '这会请求远端关闭当前窗口并释放该串流资源，操作不可撤销。',
      confirmLabel: '关闭远端窗口',
      cancelLabel: '取消',
      busy: false,
      showCancel: true,
      cancelSlot: 'cancel-confirm',
      confirmSlot: 'confirm',
      preferPayloadErrorOnResult: false,
      fallbackResultMessage: '',
    },
    {
      phaseKind: 'closing',
      isClosedOutcome: false,
      open: true,
      tone: 'warning',
      title: '正在关闭远端窗口…',
      fixedDialogMessage: '关闭请求已发出，正在等待远端确认。',
      confirmLabel: '关闭中…',
      cancelLabel: '',
      busy: true,
      showCancel: false,
      cancelSlot: 'none',
      confirmSlot: 'none',
      preferPayloadErrorOnResult: false,
      fallbackResultMessage: '',
    },
    {
      phaseKind: 'unsupported',
      isClosedOutcome: false,
      open: true,
      tone: 'warning',
      title: '远端不支持关闭',
      fixedDialogMessage: null,
      confirmLabel: '本地退出',
      cancelLabel: '',
      busy: false,
      showCancel: false,
      cancelSlot: 'none',
      confirmSlot: 'exit-local',
      preferPayloadErrorOnResult: true,
      fallbackResultMessage: '该远端目标不支持远程关闭。',
    },
    {
      phaseKind: 'not_closed',
      isClosedOutcome: false,
      open: true,
      tone: 'error',
      title: '远端窗口未关闭',
      fixedDialogMessage: null,
      confirmLabel: '重试',
      cancelLabel: '本地退出',
      busy: false,
      showCancel: true,
      cancelSlot: 'exit-local',
      confirmSlot: 'confirm',
      preferPayloadErrorOnResult: false,
      fallbackResultMessage: '远端窗口仍在运行，未确认关闭。',
    },
    {
      phaseKind: 'failed',
      isClosedOutcome: false,
      open: true,
      tone: 'error',
      title: '远端关闭失败',
      fixedDialogMessage: null,
      confirmLabel: '重试',
      cancelLabel: '本地退出',
      busy: false,
      showCancel: true,
      cancelSlot: 'exit-local',
      confirmSlot: 'confirm',
      preferPayloadErrorOnResult: true,
      fallbackResultMessage: '无法确认远端窗口是否已关闭。',
    },
    {
      phaseKind: 'unverified',
      isClosedOutcome: false,
      open: true,
      tone: 'error',
      title: '关闭结果未确认',
      fixedDialogMessage: null,
      confirmLabel: '重试',
      cancelLabel: '本地退出',
      busy: false,
      showCancel: true,
      cancelSlot: 'exit-local',
      confirmSlot: 'confirm',
      preferPayloadErrorOnResult: true,
      fallbackResultMessage: '无法确认远端窗口是否已关闭。',
    },
  ]);

export interface RemoteWindowCloseDialogHotInput {
  readonly rawPhaseOrStatus?: string | null;
  readonly stateOrPayloadMessage?: string | null;
}

interface ClassifiedCloseDialogFacts {
  readonly phaseKind: RemoteWindowClosePhaseKind;
  readonly stateOrPayloadMessage: string | null;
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

export const REMOTE_WINDOW_CLOSE_DIALOG_POLICY_CHIPS: CompositeChip<
  readonly RemoteWindowCloseDialogPolicyRow[],
  RemoteWindowCloseDialogHotInput,
  RemoteWindowCloseDialogPolicyOutput
> = bindTypedChips(
  'remote_window_overlay_projection.close_dialog_policy.chips',
  'remote_window_close_dialog_facts',
  'remote_window_close_dialog_plan',
  [
    chip<
      readonly RemoteWindowCloseDialogPolicyRow[],
      RemoteWindowCloseDialogHotInput,
      ClassifiedCloseDialogFacts
    >(
      'classify_remote_window_close_dialog_facts',
      'remote_window_close_dialog_facts',
      'classified_remote_window_close_dialog_facts',
      'Pure',
      (_table, input) => {
        const raw = input.rawPhaseOrStatus ?? '';
        const phaseKind: RemoteWindowClosePhaseKind =
          raw === 'closed'
          || raw === 'idle'
          || raw === 'confirming'
          || raw === 'closing'
          || raw === 'unsupported'
          || raw === 'not_closed'
          || raw === 'failed'
          || raw === 'unverified'
            ? raw
            : 'unverified';
        return {
          phaseKind,
          stateOrPayloadMessage: input.stateOrPayloadMessage ?? null,
        };
      },
    ),
    chip<
      readonly RemoteWindowCloseDialogPolicyRow[],
      ClassifiedCloseDialogFacts,
      RemoteWindowCloseDialogPolicyOutput
    >(
      'decide_remote_window_close_dialog_plan',
      'classified_remote_window_close_dialog_facts',
      'remote_window_close_dialog_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) => candidate.phaseKind === facts.phaseKind,
        );
        const dialogMessage =
          row.fixedDialogMessage !== null
            ? row.fixedDialogMessage
            : row.open
              ? (facts.stateOrPayloadMessage ?? undefined)
              : undefined;
        const resolvedResultMessage =
          row.preferPayloadErrorOnResult && facts.stateOrPayloadMessage
            ? facts.stateOrPayloadMessage
            : row.fallbackResultMessage;
        return {
          phaseKind: row.phaseKind,
          isClosedOutcome: row.isClosedOutcome,
          open: row.open,
          tone: row.tone,
          title: row.title,
          dialogMessage,
          confirmLabel: row.confirmLabel,
          cancelLabel: row.cancelLabel,
          busy: row.busy,
          showCancel: row.showCancel,
          cancelSlot: row.cancelSlot,
          confirmSlot: row.confirmSlot,
          resolvedResultMessage,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Remote Window Aspect Resize Eligibility & PPI Width Mode Policy
//    Chip Spec §2.1 Cold Slot = readonly RemoteWindowAspectResizeRow[]
// ---------------------------------------------------------------------------

export type RemoteWindowAspectResizeMode =
  | 'skip-resize'
  | 'preserve-current-width'
  | 'ppi-scaled-width';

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

// @table:decisions module=remote_window_overlay_projection_chips object=RemoteWindowAspectResizePolicy
export const REMOTE_WINDOW_ASPECT_RESIZE_TABLE: readonly RemoteWindowAspectResizeRow[] =
  Object.freeze([
    {
      eligibleToResize: false,
      isPpiMode: undefined,
      isNarrowSurface: undefined,
      isBrowserTarget: undefined,
      resizeMode: 'skip-resize',
      ppiScale: 1.0,
      minWidthPx: 0,
      maxWidthPx: 0,
    },
    {
      eligibleToResize: true,
      isPpiMode: false,
      isNarrowSurface: undefined,
      isBrowserTarget: undefined,
      resizeMode: 'preserve-current-width',
      ppiScale: 1.0,
      minWidthPx: 360,
      maxWidthPx: 0,
    },
    {
      eligibleToResize: true,
      isPpiMode: true,
      isNarrowSurface: true,
      isBrowserTarget: true,
      resizeMode: 'ppi-scaled-width',
      ppiScale: 1.15,
      minWidthPx: 390,
      maxWidthPx: 540,
    },
    {
      eligibleToResize: true,
      isPpiMode: true,
      isNarrowSurface: true,
      isBrowserTarget: false,
      resizeMode: 'ppi-scaled-width',
      ppiScale: 1.30,
      minWidthPx: 450,
      maxWidthPx: 1150,
    },
    {
      eligibleToResize: true,
      isPpiMode: true,
      isNarrowSurface: false,
      isBrowserTarget: undefined,
      resizeMode: 'ppi-scaled-width',
      ppiScale: 1.18,
      minWidthPx: 450,
      maxWidthPx: 1150,
    },
  ]);

export interface RemoteWindowAspectResizeHotInput {
  readonly resizePolicy: 'preserve-remote' | 'resize-remote' | 'resize-remote-ppi';
  readonly targetEligibleForAdapt: boolean;
  readonly hasValidSurfaceSize: boolean;
  readonly surfaceWidthPx: number;
  readonly aspectDeltaExceedsThresholdOrForced: boolean;
  readonly isBrowserTarget: boolean;
}

interface ClassifiedAspectResizeFacts {
  readonly eligibleToResize: boolean;
  readonly isPpiMode: boolean;
  readonly isNarrowSurface: boolean;
  readonly isBrowserTarget: boolean;
}

export interface RemoteWindowAspectResizeOutput {
  readonly resizeMode: RemoteWindowAspectResizeMode;
  readonly ppiScale: number;
  readonly minWidthPx: number;
  readonly maxWidthPx: number;
}

export const REMOTE_WINDOW_ASPECT_RESIZE_POLICY_CHIPS: CompositeChip<
  readonly RemoteWindowAspectResizeRow[],
  RemoteWindowAspectResizeHotInput,
  RemoteWindowAspectResizeOutput
> = bindTypedChips(
  'remote_window_overlay_projection.aspect_resize.chips',
  'remote_window_aspect_resize_facts',
  'remote_window_aspect_resize_plan',
  [
    chip<
      readonly RemoteWindowAspectResizeRow[],
      RemoteWindowAspectResizeHotInput,
      ClassifiedAspectResizeFacts
    >(
      'classify_remote_window_aspect_resize_facts',
      'remote_window_aspect_resize_facts',
      'classified_remote_window_aspect_resize_facts',
      'Pure',
      (_table, input) => ({
        eligibleToResize:
          input.resizePolicy !== 'preserve-remote'
          && input.targetEligibleForAdapt
          && input.hasValidSurfaceSize
          && input.aspectDeltaExceedsThresholdOrForced,
        isPpiMode: input.resizePolicy === 'resize-remote-ppi',
        isNarrowSurface: input.surfaceWidthPx < 520,
        isBrowserTarget: input.isBrowserTarget,
      }),
    ),
    chip<
      readonly RemoteWindowAspectResizeRow[],
      ClassifiedAspectResizeFacts,
      RemoteWindowAspectResizeOutput
    >(
      'decide_remote_window_aspect_resize_plan',
      'classified_remote_window_aspect_resize_facts',
      'remote_window_aspect_resize_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.eligibleToResize === facts.eligibleToResize
            && (
              candidate.isPpiMode === undefined
              || candidate.isPpiMode === facts.isPpiMode
            )
            && (
              candidate.isNarrowSurface === undefined
              || candidate.isNarrowSurface === facts.isNarrowSurface
            )
            && (
              candidate.isBrowserTarget === undefined
              || candidate.isBrowserTarget === facts.isBrowserTarget
            ),
        );
        return {
          resizeMode: row.resizeMode,
          ppiScale: row.ppiScale,
          minWidthPx: row.minWidthPx,
          maxWidthPx: row.maxWidthPx,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. Remote Window Render Surface & Overlay Chrome Visibility Policy
//    Chip Spec §2.1 Cold Slot = readonly RemoteWindowRenderSurfaceRow[]
// ---------------------------------------------------------------------------

export type RemoteWindowRenderSurfaceMode =
  | 'pip-pure-video'
  | 'fullscreen'
  | 'floating'
  | 'embedded';

export type RemoteWindowOverlayContainerStyleKind =
  | 'pip-fixed-black'
  | 'fullscreen-zero-padding'
  | 'fullscreen-standard'
  | 'embedded-floating'
  | 'standalone-floating';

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

// @table:decisions module=remote_window_overlay_projection_chips object=RemoteWindowRenderSurfaceProjectionPolicy
export const REMOTE_WINDOW_RENDER_SURFACE_TABLE: readonly RemoteWindowRenderSurfaceRow[] =
  Object.freeze([
    {
      pipActive: true,
      mode: undefined,
      embedded: undefined,
      landscapeFullscreen: undefined,
      surfaceMode: 'pip-pure-video',
      containerStyleKind: 'pip-fixed-black',
      suppressAllChromeForPip: true,
      showFloatingResizeHandles: false,
    },
    {
      pipActive: false,
      mode: 'fullscreen',
      embedded: undefined,
      landscapeFullscreen: true,
      surfaceMode: 'fullscreen',
      containerStyleKind: 'fullscreen-zero-padding',
      suppressAllChromeForPip: false,
      showFloatingResizeHandles: false,
    },
    {
      pipActive: false,
      mode: 'fullscreen',
      embedded: undefined,
      landscapeFullscreen: false,
      surfaceMode: 'fullscreen',
      containerStyleKind: 'fullscreen-standard',
      suppressAllChromeForPip: false,
      showFloatingResizeHandles: false,
    },
    {
      pipActive: false,
      mode: 'floating',
      embedded: true,
      landscapeFullscreen: undefined,
      surfaceMode: 'embedded',
      containerStyleKind: 'embedded-floating',
      suppressAllChromeForPip: false,
      showFloatingResizeHandles: true,
    },
    {
      pipActive: false,
      mode: 'floating',
      embedded: false,
      landscapeFullscreen: undefined,
      surfaceMode: 'floating',
      containerStyleKind: 'standalone-floating',
      suppressAllChromeForPip: false,
      showFloatingResizeHandles: true,
    },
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

export const REMOTE_WINDOW_RENDER_SURFACE_CHIPS: CompositeChip<
  readonly RemoteWindowRenderSurfaceRow[],
  RemoteWindowRenderSurfaceHotInput,
  RemoteWindowRenderSurfaceOutput
> = bindTypedChips(
  'remote_window_overlay_projection.render_surface.chips',
  'remote_window_render_surface_facts',
  'remote_window_render_surface_plan',
  [
    chip<
      readonly RemoteWindowRenderSurfaceRow[],
      RemoteWindowRenderSurfaceHotInput,
      RemoteWindowRenderSurfaceHotInput
    >(
      'classify_remote_window_render_surface_facts',
      'remote_window_render_surface_facts',
      'classified_remote_window_render_surface_facts',
      'Pure',
      (_table, input) => ({ ...input }),
    ),
    chip<
      readonly RemoteWindowRenderSurfaceRow[],
      RemoteWindowRenderSurfaceHotInput,
      RemoteWindowRenderSurfaceOutput
    >(
      'decide_remote_window_render_surface_plan',
      'classified_remote_window_render_surface_facts',
      'remote_window_render_surface_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.pipActive === facts.pipActive
            && (candidate.mode === undefined || candidate.mode === facts.mode)
            && (
              candidate.embedded === undefined
              || candidate.embedded === facts.embedded
            )
            && (
              candidate.landscapeFullscreen === undefined
              || candidate.landscapeFullscreen === facts.landscapeFullscreen
            ),
        );
        if (row.suppressAllChromeForPip) {
          return {
            surfaceMode: row.surfaceMode,
            containerStyleKind: row.containerStyleKind,
            quickBarSuppressed: true,
            showLockedToolbar: false,
            showBottomDock: false,
            showFloatingResizeHandles: false,
            showDesktopCandidatePill: false,
            showDesktopCandidateLayer: false,
            showNetworkHud: false,
            showCompositeStrip: false,
            showVirtualMouseCursor: false,
          };
        }
        const locked = facts.phase === 'targetLocked';
        const quickBarSuppressed =
          !facts.embedded
          && (
            facts.phase === 'targetEnumerating'
            || facts.phase === 'pickerOpen'
            || (locked && facts.mode === 'fullscreen')
          );
        return {
          surfaceMode: row.surfaceMode,
          containerStyleKind: row.containerStyleKind,
          quickBarSuppressed,
          showLockedToolbar:
            !facts.embedded
            || facts.mode === 'fullscreen'
            || facts.showEmbeddedLockedToolbar,
          showBottomDock:
            facts.mode === 'fullscreen'
            && (!facts.embedded || facts.embeddedFullscreen),
          showFloatingResizeHandles: row.showFloatingResizeHandles,
          showDesktopCandidatePill: locked && facts.isDesktopTarget,
          showDesktopCandidateLayer: locked && facts.isDesktopTarget,
          showNetworkHud: facts.networkHudOpen,
          showCompositeStrip:
            facts.hasCompositeLayout && !facts.hasLockedAppWindowGroup,
          showVirtualMouseCursor: facts.inputModeIsMouse,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. Remote Window Locked Slice & Phase Traits Projection Policy
//    Chip Spec §2.1 Cold Slot = readonly RemoteWindowLockedSlicePhaseRow[]
// ---------------------------------------------------------------------------

export interface RemoteWindowLockedSlicePhaseRow {
  readonly phase: 'closed' | 'targetEnumerating' | 'pickerOpen' | 'targetLocked';
  readonly isLocked: boolean;
  readonly isPickerOrEnumerating: boolean;
  readonly isActiveOverlayPhase: boolean;
  readonly useLockedTargetFields: boolean;
}

// @table:decisions module=remote_window_overlay_projection_chips object=RemoteWindowLockedSlicePhasePolicy
export const REMOTE_WINDOW_LOCKED_SLICE_PHASE_TABLE: readonly RemoteWindowLockedSlicePhaseRow[] =
  Object.freeze([
    {
      phase: 'closed',
      isLocked: false,
      isPickerOrEnumerating: false,
      isActiveOverlayPhase: false,
      useLockedTargetFields: false,
    },
    {
      phase: 'targetEnumerating',
      isLocked: false,
      isPickerOrEnumerating: true,
      isActiveOverlayPhase: true,
      useLockedTargetFields: false,
    },
    {
      phase: 'pickerOpen',
      isLocked: false,
      isPickerOrEnumerating: true,
      isActiveOverlayPhase: true,
      useLockedTargetFields: false,
    },
    {
      phase: 'targetLocked',
      isLocked: true,
      isPickerOrEnumerating: false,
      isActiveOverlayPhase: true,
      useLockedTargetFields: true,
    },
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

export const REMOTE_WINDOW_LOCKED_SLICE_PHASE_CHIPS: CompositeChip<
  readonly RemoteWindowLockedSlicePhaseRow[],
  RemoteWindowLockedSlicePhaseHotInput,
  RemoteWindowLockedSlicePhaseOutput
> = bindTypedChips(
  'remote_window_overlay_projection.locked_slice_phase.chips',
  'remote_window_locked_slice_facts',
  'remote_window_locked_slice_plan',
  [
    chip<
      readonly RemoteWindowLockedSlicePhaseRow[],
      RemoteWindowLockedSlicePhaseHotInput,
      RemoteWindowLockedSlicePhaseHotInput
    >(
      'classify_remote_window_locked_slice_facts',
      'remote_window_locked_slice_facts',
      'classified_remote_window_locked_slice_facts',
      'Pure',
      (_table, input) => ({ ...input }),
    ),
    chip<
      readonly RemoteWindowLockedSlicePhaseRow[],
      RemoteWindowLockedSlicePhaseHotInput,
      RemoteWindowLockedSlicePhaseOutput
    >(
      'decide_remote_window_locked_slice_plan',
      'classified_remote_window_locked_slice_facts',
      'remote_window_locked_slice_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) => candidate.phase === facts.phase,
        );
        const mode = row.useLockedTargetFields ? facts.lockedMode : 'floating';
        return {
          isLocked: row.isLocked,
          isPickerOrEnumerating: row.isPickerOrEnumerating,
          isActiveOverlayPhase: row.isActiveOverlayPhase,
          useLockedTargetFields: row.useLockedTargetFields,
          mode,
          isFullscreen: mode === 'fullscreen',
          isFloating: mode === 'floating',
          activeStreamReady:
            row.useLockedTargetFields
            && facts.streamStarted
            && facts.hasNonEmptyStreamId,
          overviewCropVisible:
            facts.dualStreamSwitchPhase === 'overview-crop-visible',
        };
      },
    ),
  ],
);
