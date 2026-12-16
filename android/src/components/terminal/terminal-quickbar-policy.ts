import {
  decideRow,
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
// 1. QuickBar Shell Surface Visibility & Collapse Policy (@table:decisions + decideRow)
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

// @table:decisions module=terminal_quickbar_policy object=QuickBarShellSurfacePolicy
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

export function decideQuickbarShellSurfaceState(
  input: QuickBarShellSurfaceInput,
): QuickBarShellSurfaceOutput {
  const stage0: {
        readonly remoteWindowMode: boolean;
        readonly isInlineMode: boolean;
        readonly shellCollapsed: boolean;
        readonly floatingMenuOpen: boolean;
      } = ((input: QuickBarShellSurfaceInput): {
        readonly remoteWindowMode: boolean;
        readonly isInlineMode: boolean;
        readonly shellCollapsed: boolean;
        readonly floatingMenuOpen: boolean;
      } => ({
        remoteWindowMode: input.remoteWindowMode,
        isInlineMode: input.shellMode === 'inline',
        shellCollapsed:
          !input.cornerDocked
          && (input.shellMode === 'floating-collapsed' || input.collapsed)
          && !input.floatingMenuOpen
          && !input.editorOpen
          && !input.shortcutEditorOpen,
        floatingMenuOpen: input.floatingMenuOpen,
      }))(input);
  return ((facts: {
        readonly remoteWindowMode: boolean;
        readonly isInlineMode: boolean;
        readonly shellCollapsed: boolean;
        readonly floatingMenuOpen: boolean;
      }): QuickBarShellSurfaceOutput => {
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
      })(stage0);
}

// ---------------------------------------------------------------------------
// 2. QuickBar Session Draft Sync Policy (@table:decisions + decideRow)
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

// @table:decisions module=terminal_quickbar_policy object=QuickBarDraftSyncPolicy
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

export function decideQuickbarDraftSyncPolicy(
  input: QuickBarDraftSyncInput,
): QuickBarDraftSyncAction {
  const stage0: {
        readonly sessionChanged: boolean;
        readonly preserveDirtyFocusedDraft: boolean;
        readonly persistedEqualsCurrentRef: boolean;
      } = ((input: QuickBarDraftSyncInput): {
        readonly sessionChanged: boolean;
        readonly preserveDirtyFocusedDraft: boolean;
        readonly persistedEqualsCurrentRef: boolean;
      } => {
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
      })(input);
  return ((facts: {
        readonly sessionChanged: boolean;
        readonly preserveDirtyFocusedDraft: boolean;
        readonly persistedEqualsCurrentRef: boolean;
      }): QuickBarDraftSyncAction => decideRow(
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
        ).action)(stage0);
}

// ---------------------------------------------------------------------------
// 3. QuickBar Split Tool Projection (@table:decisions + decideRow)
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

// @table:decisions module=terminal_quickbar_policy object=QuickBarSplitToolProjection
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

export function decideQuickbarSplitToolPlan(
  input: QuickBarSplitToolInput,
): QuickBarSplitToolOutput {
  const stage0: {
        readonly cornerDocked: boolean;
        readonly splitAvailable: boolean;
        readonly splitVisible: boolean;
        readonly currentSplitCount: number;
        readonly normalizedCounts: number[];
      } = ((input: QuickBarSplitToolInput): {
        readonly cornerDocked: boolean;
        readonly splitAvailable: boolean;
        readonly splitVisible: boolean;
        readonly currentSplitCount: number;
        readonly normalizedCounts: number[];
      } => ({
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
      }))(input);
  return ((facts: {
        readonly cornerDocked: boolean;
        readonly splitAvailable: boolean;
        readonly splitVisible: boolean;
        readonly currentSplitCount: number;
        readonly normalizedCounts: number[];
      }): QuickBarSplitToolOutput => {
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
      })(stage0);
}

// ---------------------------------------------------------------------------
// 4. QuickBar Hidden File Attach Route (@table:decisions + decideRow)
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

// @table:decisions module=terminal_quickbar_policy object=QuickBarFileAttachDisposition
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

export function decideQuickbarFileAttachRoute(
  input: QuickBarFileAttachInput,
): QuickBarFileAttachAction {
  const stage0: {
        readonly hasFile: boolean;
        readonly hasTargetSession: boolean;
        readonly isDownloadsReveal: boolean;
      } = ((input: QuickBarFileAttachInput): {
        readonly hasFile: boolean;
        readonly hasTargetSession: boolean;
        readonly isDownloadsReveal: boolean;
      } => ({
        hasFile: input.hasFile,
        hasTargetSession: Boolean(input.activeSessionId && input.activeSessionId.length > 0),
        isDownloadsReveal: input.pendingMode === 'downloads-reveal',
      }))(input);
  return ((facts: {
        readonly hasFile: boolean;
        readonly hasTargetSession: boolean;
        readonly isDownloadsReveal: boolean;
      }): QuickBarFileAttachAction => decideRow(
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
        ).action)(stage0);
}
