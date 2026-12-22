// @policy-table
import {
  evalNetworkWasm,
} from '@zterm/shared';

export const REMOTE_SCREENSHOT_STATUS_LABEL_TABLE: Readonly<Record<string, string>> = Object.freeze({
  capturing: '截图中',
  transferring: '传图中',
  'preview-ready': '预览中',
  saving: '保存中',
  failed: '截图失败',
  idle: '截图',
});

export function resolveVirtualMicToolLabel(virtualMicActive: boolean, virtualMicPending: boolean): string {
  return virtualMicActive ? '麦·开' : virtualMicPending ? '麦…' : '麦·关';
}

export type QuickBarShellSurfaceMode =
  | 'remote-window-body'
  | 'inline-expanded-rows'
  | 'inline-collapsed-reveal'
  | 'floating-or-overlay-suppressed';

export interface QuickBarShellSurfaceRow {
  readonly remoteWindowMode: boolean;
  readonly isInlineMode: boolean | undefined;
  readonly shellCollapsed: boolean | undefined;
  readonly floatingMenuOpen: boolean | undefined;
  readonly mode: QuickBarShellSurfaceMode;
  readonly showInlineRows: boolean;
  readonly showCollapsedReveal: boolean;
}

// @table:decisions module=terminal_quickbar_policy object=QuickBarShellSurfacePolicy
export const QUICKBAR_SHELL_SURFACE_TABLE: readonly QuickBarShellSurfaceRow[] = Object.freeze([
  { remoteWindowMode: true, isInlineMode: undefined, shellCollapsed: undefined, floatingMenuOpen: undefined, mode: 'remote-window-body', showInlineRows: false, showCollapsedReveal: false },
  { remoteWindowMode: false, isInlineMode: true, shellCollapsed: false, floatingMenuOpen: false, mode: 'inline-expanded-rows', showInlineRows: true, showCollapsedReveal: false },
  { remoteWindowMode: false, isInlineMode: true, shellCollapsed: true, floatingMenuOpen: false, mode: 'inline-collapsed-reveal', showInlineRows: false, showCollapsedReveal: true },
  { remoteWindowMode: false, isInlineMode: true, shellCollapsed: undefined, floatingMenuOpen: true, mode: 'floating-or-overlay-suppressed', showInlineRows: false, showCollapsedReveal: false },
  { remoteWindowMode: false, isInlineMode: false, shellCollapsed: undefined, floatingMenuOpen: undefined, mode: 'floating-or-overlay-suppressed', showInlineRows: false, showCollapsedReveal: false },
]);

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

export const QUICKBAR_SHELL_SURFACE_CHIPS: WasmTerminalChip<readonly QuickBarShellSurfaceRow[], QuickBarShellSurfaceInput, QuickBarShellSurfaceOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly QuickBarShellSurfaceRow[]; input: QuickBarShellSurfaceInput }, QuickBarShellSurfaceOutput>('android_terminal_terminal_quickbar_shell_surface', { table: table, input: input });
  },
};

export const decideQuickbarShellSurfaceState = (
  input: QuickBarShellSurfaceInput,
  table: readonly QuickBarShellSurfaceRow[] = QUICKBAR_SHELL_SURFACE_TABLE,
): QuickBarShellSurfaceOutput => QUICKBAR_SHELL_SURFACE_CHIPS.run(table, input);

export type QuickBarDraftSyncAction =
  | 'reset-for-session-switch'
  | 'preserve-focused-dirty-draft'
  | 'sync-persisted-and-clear-dirty'
  | 'sync-persisted-keep-dirty';

export interface QuickBarDraftSyncRow {
  readonly sessionChanged: boolean;
  readonly preserveDirtyFocusedDraft: boolean | undefined;
  readonly persistedEqualsCurrentRef: boolean | undefined;
  readonly action: QuickBarDraftSyncAction;
}

// @table:decisions module=terminal_quickbar_policy object=QuickBarDraftSyncPolicy
export const QUICKBAR_DRAFT_SYNC_TABLE: readonly QuickBarDraftSyncRow[] = Object.freeze([
  { sessionChanged: true, preserveDirtyFocusedDraft: undefined, persistedEqualsCurrentRef: undefined, action: 'reset-for-session-switch' },
  { sessionChanged: false, preserveDirtyFocusedDraft: true, persistedEqualsCurrentRef: undefined, action: 'preserve-focused-dirty-draft' },
  { sessionChanged: false, preserveDirtyFocusedDraft: false, persistedEqualsCurrentRef: true, action: 'sync-persisted-and-clear-dirty' },
  { sessionChanged: false, preserveDirtyFocusedDraft: false, persistedEqualsCurrentRef: false, action: 'sync-persisted-keep-dirty' },
]);

export interface QuickBarDraftSyncInput {
  readonly previousSessionId: string | null;
  readonly nextSessionId: string | null;
  readonly quickInputFocused: boolean;
  readonly quickInputDirty: boolean;
  readonly nextPersistedValue: string;
  readonly currentRefValue: string;
}

export const QUICKBAR_DRAFT_SYNC_CHIPS: WasmTerminalChip<readonly QuickBarDraftSyncRow[], QuickBarDraftSyncInput, QuickBarDraftSyncAction> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly QuickBarDraftSyncRow[]; input: QuickBarDraftSyncInput }, QuickBarDraftSyncAction>('android_terminal_terminal_quickbar_draft_sync', { table: table, input: input });
  },
};

export const decideQuickbarDraftSyncPolicy = (
  input: QuickBarDraftSyncInput,
  table: readonly QuickBarDraftSyncRow[] = QUICKBAR_DRAFT_SYNC_TABLE,
): QuickBarDraftSyncAction => QUICKBAR_DRAFT_SYNC_CHIPS.run(table, input);

export type QuickBarSplitToolMode =
  | 'hidden-corner-docked'
  | 'hidden-split-unavailable'
  | 'multi-count-pills'
  | 'binary-split-toggle';

export interface QuickBarSplitToolRow {
  readonly cornerDocked: boolean;
  readonly splitAvailable: boolean | undefined;
  readonly hasCountOptions: boolean | undefined;
  readonly mode: QuickBarSplitToolMode;
}

// @table:decisions module=terminal_quickbar_policy object=QuickBarSplitToolProjection
export const QUICKBAR_SPLIT_TOOL_TABLE: readonly QuickBarSplitToolRow[] = Object.freeze([
  { cornerDocked: true, splitAvailable: undefined, hasCountOptions: undefined, mode: 'hidden-corner-docked' },
  { cornerDocked: false, splitAvailable: false, hasCountOptions: undefined, mode: 'hidden-split-unavailable' },
  { cornerDocked: false, splitAvailable: true, hasCountOptions: true, mode: 'multi-count-pills' },
  { cornerDocked: false, splitAvailable: true, hasCountOptions: false, mode: 'binary-split-toggle' },
]);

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

export const QUICKBAR_SPLIT_TOOL_CHIPS: WasmTerminalChip<readonly QuickBarSplitToolRow[], QuickBarSplitToolInput, QuickBarSplitToolOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly QuickBarSplitToolRow[]; input: QuickBarSplitToolInput }, QuickBarSplitToolOutput>('android_terminal_terminal_quickbar_split_tool', { table: table, input: input });
  },
};

export const decideQuickbarSplitToolPlan = (
  input: QuickBarSplitToolInput,
  table: readonly QuickBarSplitToolRow[] = QUICKBAR_SPLIT_TOOL_TABLE,
): QuickBarSplitToolOutput => QUICKBAR_SPLIT_TOOL_CHIPS.run(table, input);

export type QuickBarFileAttachAction =
  | 'ignore-empty-file'
  | 'toast-missing-session'
  | 'dispatch-downloads-reveal'
  | 'dispatch-standard-attach';

export interface QuickBarFileAttachRow {
  readonly hasFile: boolean;
  readonly hasTargetSession: boolean | undefined;
  readonly isDownloadsReveal: boolean | undefined;
  readonly action: QuickBarFileAttachAction;
}

// @table:decisions module=terminal_quickbar_policy object=QuickBarFileAttachDisposition
export const QUICKBAR_FILE_ATTACH_TABLE: readonly QuickBarFileAttachRow[] = Object.freeze([
  { hasFile: false, hasTargetSession: undefined, isDownloadsReveal: undefined, action: 'ignore-empty-file' },
  { hasFile: true, hasTargetSession: false, isDownloadsReveal: undefined, action: 'toast-missing-session' },
  { hasFile: true, hasTargetSession: true, isDownloadsReveal: true, action: 'dispatch-downloads-reveal' },
  { hasFile: true, hasTargetSession: true, isDownloadsReveal: false, action: 'dispatch-standard-attach' },
]);

export interface QuickBarFileAttachInput {
  readonly hasFile: boolean;
  readonly activeSessionId: string | null | undefined;
  readonly pendingMode: 'attach' | 'downloads-reveal';
}

export const QUICKBAR_FILE_ATTACH_CHIPS: WasmTerminalChip<readonly QuickBarFileAttachRow[], QuickBarFileAttachInput, QuickBarFileAttachAction> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly QuickBarFileAttachRow[]; input: QuickBarFileAttachInput }, QuickBarFileAttachAction>('android_terminal_terminal_quickbar_file_attach', { table: table, input: input });
  },
};

export const decideQuickbarFileAttachRoute = (
  input: QuickBarFileAttachInput,
  table: readonly QuickBarFileAttachRow[] = QUICKBAR_FILE_ATTACH_TABLE,
): QuickBarFileAttachAction => QUICKBAR_FILE_ATTACH_CHIPS.run(table, input);

export type QuickBarRowLayoutMode =
  | 'landscape-merged-docked'
  | 'landscape-merged-standard'
  | 'portrait-split-docked'
  | 'portrait-split-standard';

export interface QuickBarRowLayoutRow {
  readonly landscape: boolean;
  readonly cornerDocked: boolean;
  readonly mode: QuickBarRowLayoutMode;
  readonly useMergedTopScroll: boolean;
  readonly showBothTopEditors: boolean;
  readonly embedToolsInSecondRow: boolean;
  readonly compactToolRow: boolean;
  readonly hideTopKeyboard: boolean;
}

// @table:decisions module=terminal_quickbar_policy object=QuickBarRowLayoutPolicy
export const QUICKBAR_ROW_LAYOUT_TABLE: readonly QuickBarRowLayoutRow[] = Object.freeze([
  { landscape: true, cornerDocked: true, mode: 'landscape-merged-docked', useMergedTopScroll: true, showBothTopEditors: true, embedToolsInSecondRow: true, compactToolRow: true, hideTopKeyboard: true },
  { landscape: true, cornerDocked: false, mode: 'landscape-merged-standard', useMergedTopScroll: true, showBothTopEditors: true, embedToolsInSecondRow: true, compactToolRow: true, hideTopKeyboard: false },
  { landscape: false, cornerDocked: true, mode: 'portrait-split-docked', useMergedTopScroll: false, showBothTopEditors: false, embedToolsInSecondRow: false, compactToolRow: false, hideTopKeyboard: true },
  { landscape: false, cornerDocked: false, mode: 'portrait-split-standard', useMergedTopScroll: false, showBothTopEditors: false, embedToolsInSecondRow: false, compactToolRow: false, hideTopKeyboard: false },
]);

export interface QuickBarRowLayoutInput {
  readonly landscape: boolean;
  readonly cornerDocked: boolean;
}

export interface QuickBarRowLayoutPlan {
  readonly mode: QuickBarRowLayoutMode;
  readonly useMergedTopScroll: boolean;
  readonly showBothTopEditors: boolean;
  readonly embedToolsInSecondRow: boolean;
  readonly compactToolRow: boolean;
  readonly hideTopKeyboard: boolean;
}

export const QUICKBAR_ROW_LAYOUT_CHIPS: WasmTerminalChip<readonly QuickBarRowLayoutRow[], QuickBarRowLayoutInput, QuickBarRowLayoutPlan> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly QuickBarRowLayoutRow[]; input: QuickBarRowLayoutInput }, QuickBarRowLayoutPlan>('android_terminal_terminal_quickbar_row_layout', { table: table, input: input });
  },
};

export const decideQuickbarRowLayoutPlan = (
  input: QuickBarRowLayoutInput,
  table: readonly QuickBarRowLayoutRow[] = QUICKBAR_ROW_LAYOUT_TABLE,
): QuickBarRowLayoutPlan => QUICKBAR_ROW_LAYOUT_CHIPS.run(table, input);

interface WasmTerminalChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}
