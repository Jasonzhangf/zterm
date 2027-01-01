import { QUICKBAR_SHELL_SURFACE_TABLE, QUICKBAR_DRAFT_SYNC_TABLE, QUICKBAR_SPLIT_TOOL_TABLE, QUICKBAR_FILE_ATTACH_TABLE, QUICKBAR_ROW_LAYOUT_TABLE } from './terminal-quickbar-policy.tables.generated';
// @policy-table
import {
  evalNetworkWasm,
} from '@zterm/shared';
import { evalV3ChipCold } from '@zterm/shared/chips/v3-chip-wasm';

export const REMOTE_SCREENSHOT_STATUS_LABEL_TABLE: Readonly<Record<string, string>> = Object.freeze({
  capturing: '截图中',
  transferring: '传图中',
  'preview-ready': '预览中',
  saving: '保存中',
  failed: '截图失败',
  idle: '截图',
});

export function resolveVirtualMicToolLabel(virtualMicActive: boolean, virtualMicPending: boolean): string {
  return evalV3ChipCold<
    { readonly virtualMicActive: boolean; readonly virtualMicPending: boolean },
    { readonly label: string }
  >('terminal_quickbar_mic_label', { virtualMicActive, virtualMicPending }).label;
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

export function decideQuickbarShellSurfaceState(
  input: QuickBarShellSurfaceInput,
  table: readonly QuickBarShellSurfaceRow[] = QUICKBAR_SHELL_SURFACE_TABLE,
): QuickBarShellSurfaceOutput {
  return QUICKBAR_SHELL_SURFACE_CHIPS.run(table, input);
}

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

export function decideQuickbarDraftSyncPolicy(
  input: QuickBarDraftSyncInput,
  table: readonly QuickBarDraftSyncRow[] = QUICKBAR_DRAFT_SYNC_TABLE,
): QuickBarDraftSyncAction {
  return QUICKBAR_DRAFT_SYNC_CHIPS.run(table, input);
}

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

export function decideQuickbarSplitToolPlan(
  input: QuickBarSplitToolInput,
  table: readonly QuickBarSplitToolRow[] = QUICKBAR_SPLIT_TOOL_TABLE,
): QuickBarSplitToolOutput {
  return QUICKBAR_SPLIT_TOOL_CHIPS.run(table, input);
}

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

export function decideQuickbarFileAttachRoute(
  input: QuickBarFileAttachInput,
  table: readonly QuickBarFileAttachRow[] = QUICKBAR_FILE_ATTACH_TABLE,
): QuickBarFileAttachAction {
  return QUICKBAR_FILE_ATTACH_CHIPS.run(table, input);
}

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

export function decideQuickbarRowLayoutPlan(
  input: QuickBarRowLayoutInput,
  table: readonly QuickBarRowLayoutRow[] = QUICKBAR_ROW_LAYOUT_TABLE,
): QuickBarRowLayoutPlan {
  return QUICKBAR_ROW_LAYOUT_CHIPS.run(table, input);
}

interface WasmTerminalChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}

export { QUICKBAR_SHELL_SURFACE_TABLE, QUICKBAR_DRAFT_SYNC_TABLE, QUICKBAR_SPLIT_TOOL_TABLE, QUICKBAR_FILE_ATTACH_TABLE, QUICKBAR_ROW_LAYOUT_TABLE };
