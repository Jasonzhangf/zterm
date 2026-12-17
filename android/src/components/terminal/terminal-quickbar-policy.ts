import { bindTypedChips, chip, decideRow, type CompositeChip } from '@zterm/shared';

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

interface ClassifiedQuickBarShellSurfaceFacts {
  readonly remoteWindowMode: boolean;
  readonly isInlineMode: boolean;
  readonly shellCollapsed: boolean;
  readonly floatingMenuOpen: boolean;
}

export interface QuickBarShellSurfaceOutput {
  readonly mode: QuickBarShellSurfaceMode;
  readonly shellCollapsed: boolean;
  readonly surfaceAttr: 'transparent' | 'expanded';
  readonly showInlineRows: boolean;
  readonly showCollapsedReveal: boolean;
}

export const QUICKBAR_SHELL_SURFACE_CHIPS: CompositeChip<
  readonly QuickBarShellSurfaceRow[],
  QuickBarShellSurfaceInput,
  QuickBarShellSurfaceOutput
> = bindTypedChips('terminal_quickbar.shell_surface.chips', 'quickbar_surface_facts', 'quickbar_surface_state', [
  chip('classify_quickbar_surface_facts', 'quickbar_surface_facts', 'classified_quickbar_surface', 'Pure',
    (_t: readonly QuickBarShellSurfaceRow[], input: QuickBarShellSurfaceInput): ClassifiedQuickBarShellSurfaceFacts => ({
      remoteWindowMode: input.remoteWindowMode,
      isInlineMode: input.shellMode === 'inline',
      shellCollapsed: !input.cornerDocked
        && (input.shellMode === 'floating-collapsed' || input.collapsed)
        && !input.floatingMenuOpen && !input.editorOpen && !input.shortcutEditorOpen,
      floatingMenuOpen: input.floatingMenuOpen,
    })),
  chip('decide_quickbar_surface_mode', 'classified_quickbar_surface', 'quickbar_surface_state', 'Pure',
    (table: readonly QuickBarShellSurfaceRow[], facts: ClassifiedQuickBarShellSurfaceFacts): QuickBarShellSurfaceOutput => {
      const row = decideRow(table, (c) =>
        c.remoteWindowMode === facts.remoteWindowMode
        && (c.isInlineMode === undefined || c.isInlineMode === facts.isInlineMode)
        && (c.shellCollapsed === undefined || c.shellCollapsed === facts.shellCollapsed)
        && (c.floatingMenuOpen === undefined || c.floatingMenuOpen === facts.floatingMenuOpen));
      return {
        mode: row.mode,
        shellCollapsed: facts.shellCollapsed,
        surfaceAttr: facts.shellCollapsed || facts.floatingMenuOpen ? 'transparent' : 'expanded',
        showInlineRows: row.showInlineRows,
        showCollapsedReveal: row.showCollapsedReveal,
      };
    }),
]);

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

interface ClassifiedQuickBarDraftSyncFacts {
  readonly sessionChanged: boolean;
  readonly preserveDirtyFocusedDraft: boolean;
  readonly persistedEqualsCurrentRef: boolean;
}

export const QUICKBAR_DRAFT_SYNC_CHIPS: CompositeChip<
  readonly QuickBarDraftSyncRow[],
  QuickBarDraftSyncInput,
  QuickBarDraftSyncAction
> = bindTypedChips('terminal_quickbar.draft_sync.chips', 'quickbar_draft_facts', 'quickbar_draft_action', [
  chip('classify_quickbar_draft_facts', 'quickbar_draft_facts', 'classified_quickbar_draft', 'Pure',
    (_t: readonly QuickBarDraftSyncRow[], input: QuickBarDraftSyncInput): ClassifiedQuickBarDraftSyncFacts => {
      const persistedEqualsCurrentRef = input.nextPersistedValue === input.currentRefValue;
      return {
        sessionChanged: input.previousSessionId !== input.nextSessionId,
        preserveDirtyFocusedDraft: input.quickInputFocused && input.quickInputDirty && !persistedEqualsCurrentRef,
        persistedEqualsCurrentRef,
      };
    }),
  chip('decide_quickbar_draft_action', 'classified_quickbar_draft', 'quickbar_draft_action', 'Pure',
    (table: readonly QuickBarDraftSyncRow[], facts: ClassifiedQuickBarDraftSyncFacts): QuickBarDraftSyncAction =>
      decideRow(table, (row) =>
        row.sessionChanged === facts.sessionChanged
        && (row.preserveDirtyFocusedDraft === undefined || row.preserveDirtyFocusedDraft === facts.preserveDirtyFocusedDraft)
        && (row.persistedEqualsCurrentRef === undefined || row.persistedEqualsCurrentRef === facts.persistedEqualsCurrentRef)).action),
]);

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

interface ClassifiedQuickBarSplitToolFacts {
  readonly cornerDocked: boolean;
  readonly splitAvailable: boolean;
  readonly splitVisible: boolean;
  readonly currentSplitCount: number;
  readonly normalizedCounts: number[];
}

export interface QuickBarSplitToolOutput {
  readonly mode: QuickBarSplitToolMode;
  readonly normalizedCounts: number[];
  readonly actions: Array<{ id: string; label: string; sequence: string }>;
}

export const QUICKBAR_SPLIT_TOOL_CHIPS: CompositeChip<
  readonly QuickBarSplitToolRow[],
  QuickBarSplitToolInput,
  QuickBarSplitToolOutput
> = bindTypedChips('terminal_quickbar.split_tool.chips', 'quickbar_split_facts', 'quickbar_split_plan', [
  chip('normalize_quickbar_split_counts', 'quickbar_split_facts', 'normalized_quickbar_split', 'Pure',
    (_t: readonly QuickBarSplitToolRow[], input: QuickBarSplitToolInput): ClassifiedQuickBarSplitToolFacts => ({
      cornerDocked: input.cornerDocked,
      splitAvailable: input.splitAvailable,
      splitVisible: input.splitVisible,
      currentSplitCount: input.currentSplitCount,
      normalizedCounts: Array.from(new Set(input.splitCountOptions.filter((n) => Number.isFinite(n) && n >= 1))).sort((a, b) => a - b),
    })),
  chip('project_quickbar_split_actions', 'normalized_quickbar_split', 'quickbar_split_plan', 'Pure',
    (table: readonly QuickBarSplitToolRow[], facts: ClassifiedQuickBarSplitToolFacts): QuickBarSplitToolOutput => {
      const hasCountOptions = facts.normalizedCounts.length > 0;
      const row = decideRow(table, (c) =>
        c.cornerDocked === facts.cornerDocked
        && (c.splitAvailable === undefined || c.splitAvailable === facts.splitAvailable)
        && (c.hasCountOptions === undefined || c.hasCountOptions === hasCountOptions));
      const actions = row.mode === 'multi-count-pills'
        ? facts.normalizedCounts.map((n) => ({
            id: `split-count-${n}`,
            label: n === facts.currentSplitCount ? `${n} 分屏 ✓` : `${n} 分屏`,
            sequence: '',
          }))
        : row.mode === 'binary-split-toggle'
          ? [{ id: 'split-toggle', label: facts.splitVisible ? '关闭分屏' : '开启分屏', sequence: '' }]
          : [];
      return { mode: row.mode, normalizedCounts: facts.normalizedCounts, actions };
    }),
]);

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

interface ClassifiedQuickBarFileAttachFacts {
  readonly hasFile: boolean;
  readonly hasTargetSession: boolean;
  readonly isDownloadsReveal: boolean;
}

export const QUICKBAR_FILE_ATTACH_CHIPS: CompositeChip<
  readonly QuickBarFileAttachRow[],
  QuickBarFileAttachInput,
  QuickBarFileAttachAction
> = bindTypedChips('terminal_quickbar.file_attach.chips', 'quickbar_attach_facts', 'quickbar_attach_action', [
  chip('classify_quickbar_attach_facts', 'quickbar_attach_facts', 'classified_quickbar_attach', 'Pure',
    (_t: readonly QuickBarFileAttachRow[], input: QuickBarFileAttachInput): ClassifiedQuickBarFileAttachFacts => ({
      hasFile: input.hasFile,
      hasTargetSession: Boolean(input.activeSessionId && input.activeSessionId.length > 0),
      isDownloadsReveal: input.pendingMode === 'downloads-reveal',
    })),
  chip('decide_quickbar_attach_action', 'classified_quickbar_attach', 'quickbar_attach_action', 'Pure',
    (table: readonly QuickBarFileAttachRow[], facts: ClassifiedQuickBarFileAttachFacts): QuickBarFileAttachAction =>
      decideRow(table, (row) =>
        row.hasFile === facts.hasFile
        && (row.hasTargetSession === undefined || row.hasTargetSession === facts.hasTargetSession)
        && (row.isDownloadsReveal === undefined || row.isDownloadsReveal === facts.isDownloadsReveal)).action),
]);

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

export const QUICKBAR_ROW_LAYOUT_CHIPS: CompositeChip<
  readonly QuickBarRowLayoutRow[],
  QuickBarRowLayoutInput,
  QuickBarRowLayoutPlan
> = bindTypedChips('terminal_quickbar.row_layout.chips', 'quickbar_orientation_facts', 'quickbar_row_layout_plan', [
  chip('classify_quickbar_orientation', 'quickbar_orientation_facts', 'classified_quickbar_orientation', 'Pure',
    (_t: readonly QuickBarRowLayoutRow[], input: QuickBarRowLayoutInput): QuickBarRowLayoutInput => ({
      landscape: Boolean(input.landscape),
      cornerDocked: Boolean(input.cornerDocked),
    })),
  chip('decide_quickbar_row_layout', 'classified_quickbar_orientation', 'quickbar_row_layout_plan', 'Pure',
    (table: readonly QuickBarRowLayoutRow[], facts: QuickBarRowLayoutInput): QuickBarRowLayoutPlan => {
      const row = decideRow(table, (r) => r.landscape === facts.landscape && r.cornerDocked === facts.cornerDocked);
      return {
        mode: row.mode,
        useMergedTopScroll: row.useMergedTopScroll,
        showBothTopEditors: row.showBothTopEditors,
        embedToolsInSecondRow: row.embedToolsInSecondRow,
        compactToolRow: row.compactToolRow,
        hideTopKeyboard: row.hideTopKeyboard,
      };
    }),
]);

export const decideQuickbarRowLayoutPlan = (
  input: QuickBarRowLayoutInput,
  table: readonly QuickBarRowLayoutRow[] = QUICKBAR_ROW_LAYOUT_TABLE,
): QuickBarRowLayoutPlan => QUICKBAR_ROW_LAYOUT_CHIPS.run(table, input);
