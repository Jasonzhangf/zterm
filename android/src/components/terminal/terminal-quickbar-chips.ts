import {
  bindTypedChips,
  chip,
  decideRow,
  type CompositeChip,
} from '@zterm/shared';

export const REMOTE_SCREENSHOT_STATUS_LABEL_TABLE: Readonly<Record<string, string>> = {
  capturing: '截图中',
  transferring: '传图中',
  'preview-ready': '预览中',
  saving: '保存中',
  failed: '截图失败',
  idle: '截图',
};

export function resolveVirtualMicToolLabel(
  virtualMicActive: boolean,
  virtualMicPending: boolean,
): string {
  return virtualMicActive ? '麦·开' : virtualMicPending ? '麦…' : '麦·关';
}

// ---------------------------------------------------------------------------
// 1. QuickBar Shell Surface Visibility & Collapse Policy (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type QuickBarShellSurfaceMode =
  | 'remote-window-body'
  | 'inline-expanded-rows'
  | 'inline-collapsed-reveal'
  | 'floating-or-overlay-suppressed';

type QuickBarShellSurfaceRow = {
  readonly remoteWindowMode: boolean;
  readonly isInlineMode: boolean | undefined;
  readonly shellCollapsed: boolean | undefined;
  readonly floatingMenuOpen: boolean | undefined;
  readonly mode: QuickBarShellSurfaceMode;
  readonly showInlineRows: boolean;
  readonly showCollapsedReveal: boolean;
};

// @table:decisions module=terminal_quickbar_chips object=QuickBarShellSurfacePolicy
export const QUICKBAR_SHELL_SURFACE_TABLE: readonly QuickBarShellSurfaceRow[] = [
  {
    remoteWindowMode: true,
    isInlineMode: undefined,
    shellCollapsed: undefined,
    floatingMenuOpen: undefined,
    mode: 'remote-window-body',
    showInlineRows: false,
    showCollapsedReveal: false,
  },
  {
    remoteWindowMode: false,
    isInlineMode: true,
    shellCollapsed: false,
    floatingMenuOpen: false,
    mode: 'inline-expanded-rows',
    showInlineRows: true,
    showCollapsedReveal: false,
  },
  {
    remoteWindowMode: false,
    isInlineMode: true,
    shellCollapsed: true,
    floatingMenuOpen: false,
    mode: 'inline-collapsed-reveal',
    showInlineRows: false,
    showCollapsedReveal: true,
  },
  {
    remoteWindowMode: false,
    isInlineMode: true,
    shellCollapsed: undefined,
    floatingMenuOpen: true,
    mode: 'floating-or-overlay-suppressed',
    showInlineRows: false,
    showCollapsedReveal: false,
  },
  {
    remoteWindowMode: false,
    isInlineMode: false,
    shellCollapsed: undefined,
    floatingMenuOpen: undefined,
    mode: 'floating-or-overlay-suppressed',
    showInlineRows: false,
    showCollapsedReveal: false,
  },
];

export interface QuickBarShellSurfaceInput {
  readonly remoteWindowMode: boolean;
  readonly cornerDocked: boolean;
  readonly shellMode: 'inline' | 'floating-collapsed';
  readonly collapsed: boolean;
  readonly floatingMenuOpen: boolean;
  readonly editorOpen: boolean;
  readonly shortcutEditorOpen: boolean;
}

export interface QuickBarShellSurfaceOutput {
  readonly mode: QuickBarShellSurfaceMode;
  readonly shellCollapsed: boolean;
  readonly surfaceAttr: 'transparent' | 'expanded';
  readonly showInlineRows: boolean;
  readonly showCollapsedReveal: boolean;
}

export const QUICKBAR_SHELL_SURFACE_STATE_CHIPS: CompositeChip<
  undefined,
  QuickBarShellSurfaceInput,
  QuickBarShellSurfaceOutput
> = bindTypedChips(
  'quickbar.shell_surface_state.chips',
  'quickbar_shell_props',
  'quickbar_shell_surface_projection',
  [
    chip<
      undefined,
      QuickBarShellSurfaceInput,
      {
        readonly remoteWindowMode: boolean;
        readonly isInlineMode: boolean;
        readonly shellCollapsed: boolean;
        readonly floatingMenuOpen: boolean;
      }
    >(
      'derive_quickbar_collapse_and_mode_facts',
      'quickbar_shell_props',
      'quickbar_collapse_facts',
      'Pure',
      (_ctx, input) => ({
        remoteWindowMode: input.remoteWindowMode,
        isInlineMode: input.shellMode === 'inline',
        shellCollapsed:
          !input.cornerDocked
          && (input.shellMode === 'floating-collapsed' || input.collapsed)
          && !input.floatingMenuOpen
          && !input.editorOpen
          && !input.shortcutEditorOpen,
        floatingMenuOpen: input.floatingMenuOpen,
      }),
    ),
    chip<
      undefined,
      {
        readonly remoteWindowMode: boolean;
        readonly isInlineMode: boolean;
        readonly shellCollapsed: boolean;
        readonly floatingMenuOpen: boolean;
      },
      QuickBarShellSurfaceOutput
    >(
      'decide_quickbar_shell_surface_projection',
      'quickbar_collapse_facts',
      'quickbar_shell_surface_projection',
      'Pure',
      (_ctx, facts) => {
        const row = decideRow(
          QUICKBAR_SHELL_SURFACE_TABLE,
          (candidate) =>
            candidate.remoteWindowMode === facts.remoteWindowMode
            && (
              candidate.isInlineMode === undefined
              || candidate.isInlineMode === facts.isInlineMode
            )
            && (
              candidate.shellCollapsed === undefined
              || candidate.shellCollapsed === facts.shellCollapsed
            )
            && (
              candidate.floatingMenuOpen === undefined
              || candidate.floatingMenuOpen === facts.floatingMenuOpen
            ),
        );
        return {
          mode: row.mode,
          shellCollapsed: facts.shellCollapsed,
          surfaceAttr:
            facts.shellCollapsed || facts.floatingMenuOpen ? 'transparent' : 'expanded',
          showInlineRows: row.showInlineRows,
          showCollapsedReveal: row.showCollapsedReveal,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. QuickBar Session Draft Sync Policy (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type QuickBarDraftSyncAction =
  | 'reset-for-session-switch'
  | 'preserve-focused-dirty-draft'
  | 'sync-persisted-and-clear-dirty'
  | 'sync-persisted-keep-dirty';

type QuickBarDraftSyncRow = {
  readonly sessionChanged: boolean;
  readonly preserveDirtyFocusedDraft: boolean | undefined;
  readonly persistedEqualsCurrentRef: boolean | undefined;
  readonly action: QuickBarDraftSyncAction;
};

// @table:decisions module=terminal_quickbar_chips object=QuickBarDraftSyncPolicy
export const QUICKBAR_DRAFT_SYNC_TABLE: readonly QuickBarDraftSyncRow[] = [
  {
    sessionChanged: true,
    preserveDirtyFocusedDraft: undefined,
    persistedEqualsCurrentRef: undefined,
    action: 'reset-for-session-switch',
  },
  {
    sessionChanged: false,
    preserveDirtyFocusedDraft: true,
    persistedEqualsCurrentRef: undefined,
    action: 'preserve-focused-dirty-draft',
  },
  {
    sessionChanged: false,
    preserveDirtyFocusedDraft: false,
    persistedEqualsCurrentRef: true,
    action: 'sync-persisted-and-clear-dirty',
  },
  {
    sessionChanged: false,
    preserveDirtyFocusedDraft: false,
    persistedEqualsCurrentRef: false,
    action: 'sync-persisted-keep-dirty',
  },
];

export interface QuickBarDraftSyncInput {
  readonly previousSessionId: string | null;
  readonly nextSessionId: string | null;
  readonly quickInputFocused: boolean;
  readonly quickInputDirty: boolean;
  readonly nextPersistedValue: string;
  readonly currentRefValue: string;
}

export const QUICKBAR_DRAFT_SYNC_POLICY_CHIPS: CompositeChip<
  undefined,
  QuickBarDraftSyncInput,
  QuickBarDraftSyncAction
> = bindTypedChips(
  'quickbar.draft_sync_policy.chips',
  'quickbar_draft_sync_context',
  'quickbar_draft_sync_action',
  [
    chip<
      undefined,
      QuickBarDraftSyncInput,
      {
        readonly sessionChanged: boolean;
        readonly preserveDirtyFocusedDraft: boolean;
        readonly persistedEqualsCurrentRef: boolean;
      }
    >(
      'inspect_draft_focus_and_dirty_state',
      'quickbar_draft_sync_context',
      'normalized_draft_sync_facts',
      'Pure',
      (_ctx, input) => {
        const persistedEqualsCurrentRef =
          input.nextPersistedValue === input.currentRefValue;
        return {
          sessionChanged: input.previousSessionId !== input.nextSessionId,
          preserveDirtyFocusedDraft:
            input.quickInputFocused
            && input.quickInputDirty
            && !persistedEqualsCurrentRef,
          persistedEqualsCurrentRef,
        };
      },
    ),
    chip<
      undefined,
      {
        readonly sessionChanged: boolean;
        readonly preserveDirtyFocusedDraft: boolean;
        readonly persistedEqualsCurrentRef: boolean;
      },
      QuickBarDraftSyncAction
    >(
      'decide_quickbar_draft_sync_action',
      'normalized_draft_sync_facts',
      'quickbar_draft_sync_action',
      'Pure',
      (_ctx, facts) =>
        decideRow(
          QUICKBAR_DRAFT_SYNC_TABLE,
          (row) =>
            row.sessionChanged === facts.sessionChanged
            && (
              row.preserveDirtyFocusedDraft === undefined
              || row.preserveDirtyFocusedDraft === facts.preserveDirtyFocusedDraft
            )
            && (
              row.persistedEqualsCurrentRef === undefined
              || row.persistedEqualsCurrentRef === facts.persistedEqualsCurrentRef
            ),
        ).action,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. QuickBar Split Tool Projection (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type QuickBarSplitToolMode =
  | 'hidden-corner-docked'
  | 'hidden-split-unavailable'
  | 'multi-count-pills'
  | 'binary-split-toggle';

type QuickBarSplitToolRow = {
  readonly cornerDocked: boolean;
  readonly splitAvailable: boolean | undefined;
  readonly hasCountOptions: boolean | undefined;
  readonly mode: QuickBarSplitToolMode;
};

// @table:decisions module=terminal_quickbar_chips object=QuickBarSplitToolProjection
export const QUICKBAR_SPLIT_TOOL_TABLE: readonly QuickBarSplitToolRow[] = [
  {
    cornerDocked: true,
    splitAvailable: undefined,
    hasCountOptions: undefined,
    mode: 'hidden-corner-docked',
  },
  {
    cornerDocked: false,
    splitAvailable: false,
    hasCountOptions: undefined,
    mode: 'hidden-split-unavailable',
  },
  {
    cornerDocked: false,
    splitAvailable: true,
    hasCountOptions: true,
    mode: 'multi-count-pills',
  },
  {
    cornerDocked: false,
    splitAvailable: true,
    hasCountOptions: false,
    mode: 'binary-split-toggle',
  },
];

export interface QuickBarSplitToolInput {
  readonly cornerDocked: boolean;
  readonly splitAvailable: boolean;
  readonly splitVisible: boolean;
  readonly currentSplitCount: number;
  readonly splitCountOptions: readonly number[];
}

export interface QuickBarSplitToolOutput {
  readonly mode: QuickBarSplitToolMode;
  readonly normalizedCounts: number[];
  readonly actions: Array<{ id: string; label: string; sequence: string }>;
}

export const QUICKBAR_SPLIT_TOOL_PLAN_CHIPS: CompositeChip<
  undefined,
  QuickBarSplitToolInput,
  QuickBarSplitToolOutput
> = bindTypedChips(
  'quickbar.split_tool_plan.chips',
  'quickbar_split_tool_input',
  'quickbar_split_tool_projection',
  [
    chip<
      undefined,
      QuickBarSplitToolInput,
      {
        readonly cornerDocked: boolean;
        readonly splitAvailable: boolean;
        readonly splitVisible: boolean;
        readonly currentSplitCount: number;
        readonly normalizedCounts: number[];
      }
    >(
      'normalize_split_count_options',
      'quickbar_split_tool_input',
      'normalized_split_tool_facts',
      'Pure',
      (_ctx, input) => ({
        cornerDocked: input.cornerDocked,
        splitAvailable: input.splitAvailable,
        splitVisible: input.splitVisible,
        currentSplitCount: input.currentSplitCount,
        normalizedCounts: Array.from(
          new Set(
            input.splitCountOptions.filter(
              (count) => Number.isFinite(count) && count >= 1,
            ),
          ),
        ).sort((a, b) => a - b),
      }),
    ),
    chip<
      undefined,
      {
        readonly cornerDocked: boolean;
        readonly splitAvailable: boolean;
        readonly splitVisible: boolean;
        readonly currentSplitCount: number;
        readonly normalizedCounts: number[];
      },
      QuickBarSplitToolOutput
    >(
      'decide_split_tool_actions',
      'normalized_split_tool_facts',
      'quickbar_split_tool_projection',
      'Pure',
      (_ctx, facts) => {
        const hasCountOptions = facts.normalizedCounts.length > 0;
        const row = decideRow(
          QUICKBAR_SPLIT_TOOL_TABLE,
          (candidate) =>
            candidate.cornerDocked === facts.cornerDocked
            && (
              candidate.splitAvailable === undefined
              || candidate.splitAvailable === facts.splitAvailable
            )
            && (
              candidate.hasCountOptions === undefined
              || candidate.hasCountOptions === hasCountOptions
            ),
        );
        const actions =
          row.mode === 'multi-count-pills'
            ? facts.normalizedCounts.map((count) => ({
                id: `split-count-${count}`,
                label:
                  count === facts.currentSplitCount
                    ? `${count} 分屏 ✓`
                    : `${count} 分屏`,
                sequence: '',
              }))
            : row.mode === 'binary-split-toggle'
              ? [
                  {
                    id: 'split-toggle',
                    label: facts.splitVisible ? '关闭分屏' : '开启分屏',
                    sequence: '',
                  },
                ]
              : [];
        return {
          mode: row.mode,
          normalizedCounts: facts.normalizedCounts,
          actions,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. QuickBar Hidden File Attach Route (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type QuickBarFileAttachAction =
  | 'ignore-empty-file'
  | 'toast-missing-session'
  | 'dispatch-downloads-reveal'
  | 'dispatch-standard-attach';

type QuickBarFileAttachRow = {
  readonly hasFile: boolean;
  readonly hasTargetSession: boolean | undefined;
  readonly isDownloadsReveal: boolean | undefined;
  readonly action: QuickBarFileAttachAction;
};

// @table:decisions module=terminal_quickbar_chips object=QuickBarFileAttachDisposition
export const QUICKBAR_FILE_ATTACH_TABLE: readonly QuickBarFileAttachRow[] = [
  {
    hasFile: false,
    hasTargetSession: undefined,
    isDownloadsReveal: undefined,
    action: 'ignore-empty-file',
  },
  {
    hasFile: true,
    hasTargetSession: false,
    isDownloadsReveal: undefined,
    action: 'toast-missing-session',
  },
  {
    hasFile: true,
    hasTargetSession: true,
    isDownloadsReveal: true,
    action: 'dispatch-downloads-reveal',
  },
  {
    hasFile: true,
    hasTargetSession: true,
    isDownloadsReveal: false,
    action: 'dispatch-standard-attach',
  },
];

export interface QuickBarFileAttachInput {
  readonly hasFile: boolean;
  readonly activeSessionId: string | null | undefined;
  readonly pendingMode: 'attach' | 'downloads-reveal';
}

export const QUICKBAR_FILE_ATTACH_ROUTE_CHIPS: CompositeChip<
  undefined,
  QuickBarFileAttachInput,
  QuickBarFileAttachAction
> = bindTypedChips(
  'quickbar.file_attach_route.chips',
  'quickbar_file_input_change',
  'quickbar_file_attach_action',
  [
    chip<
      undefined,
      QuickBarFileAttachInput,
      {
        readonly hasFile: boolean;
        readonly hasTargetSession: boolean;
        readonly isDownloadsReveal: boolean;
      }
    >(
      'inspect_file_attach_target_and_mode',
      'quickbar_file_input_change',
      'normalized_file_attach_facts',
      'Pure',
      (_ctx, input) => ({
        hasFile: input.hasFile,
        hasTargetSession: Boolean(input.activeSessionId && input.activeSessionId.length > 0),
        isDownloadsReveal: input.pendingMode === 'downloads-reveal',
      }),
    ),
    chip<
      undefined,
      {
        readonly hasFile: boolean;
        readonly hasTargetSession: boolean;
        readonly isDownloadsReveal: boolean;
      },
      QuickBarFileAttachAction
    >(
      'decide_file_attach_route',
      'normalized_file_attach_facts',
      'quickbar_file_attach_action',
      'Pure',
      (_ctx, facts) =>
        decideRow(
          QUICKBAR_FILE_ATTACH_TABLE,
          (row) =>
            row.hasFile === facts.hasFile
            && (
              row.hasTargetSession === undefined
              || row.hasTargetSession === facts.hasTargetSession
            )
            && (
              row.isDownloadsReveal === undefined
              || row.isDownloadsReveal === facts.isDownloadsReveal
            ),
        ).action,
    ),
  ],
);
