// @policy-table
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';
import {
  evalNetworkWasm,
} from '@zterm/shared';
import type { AndroidWorkspaceState, Session } from '../lib/types';

interface WasmTerminalChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}


// 1. Terminal Pane Attach Admission (4-Slot CompositeChip)
export type TerminalPaneAttachDisposition =
  | 'skip-applied' | 'reject-invalid' | 'reject-missing-pane' | 'wait-sessions' | 'attach';

export interface TerminalPaneAttachAdmissionRow {
  readonly alreadyApplied: boolean;
  readonly validPayload: boolean | undefined;
  readonly paneExists: boolean | undefined;
  readonly allSessionsPresent: boolean | undefined;
  readonly disposition: TerminalPaneAttachDisposition;
}

// @table:decisions module=terminal_page_policy object=TerminalPaneAttachAdmission
export const TERMINAL_PANE_ATTACH_ADMISSION_TABLE: readonly TerminalPaneAttachAdmissionRow[] = Object.freeze([
  { alreadyApplied: true, validPayload: undefined, paneExists: undefined, allSessionsPresent: undefined, disposition: 'skip-applied' },
  { alreadyApplied: false, validPayload: false, paneExists: undefined, allSessionsPresent: undefined, disposition: 'reject-invalid' },
  { alreadyApplied: false, validPayload: true, paneExists: false, allSessionsPresent: undefined, disposition: 'reject-missing-pane' },
  { alreadyApplied: false, validPayload: true, paneExists: true, allSessionsPresent: false, disposition: 'wait-sessions' },
  { alreadyApplied: false, validPayload: true, paneExists: true, allSessionsPresent: true, disposition: 'attach' },
]);

export interface TerminalPaneAttachChipInput {
  readonly intent: { readonly sessionIds: readonly string[]; readonly paneId: string; readonly nonce: number };
  readonly appliedNonce: number | null;
  readonly knownSessionIds: ReadonlySet<string>;
  readonly workspacePaneIds: readonly string[];
}

export interface TerminalPaneAttachChipOutput {
  readonly disposition: TerminalPaneAttachDisposition;
  readonly normalizedSessionIds: string[];
  readonly normalizedPaneId: string;
  readonly markNonceApplied: boolean;
}

export const TERMINAL_PANE_ATTACH_CHIPS: WasmTerminalChip<readonly TerminalPaneAttachAdmissionRow[], TerminalPaneAttachChipInput, TerminalPaneAttachChipOutput> = {
  run(table, input) {
    return evalNetworkWasm<unknown, TerminalPaneAttachChipOutput>('android_terminal_terminal_page_pane_attach', { table: table, input: { ...input, knownSessionIds: [...input.knownSessionIds] } });
  },
};

export function decideTerminalPaneAttach(input: TerminalPaneAttachChipInput): TerminalPaneAttachChipOutput {
  return TERMINAL_PANE_ATTACH_CHIPS.run(TERMINAL_PANE_ATTACH_ADMISSION_TABLE, input);
}

// 2. Terminal Tab Swipe Policy (4-Slot CompositeChip)
export type TerminalTabSwipeAction = 'open-drawer' | 'switch-pane-tab' | 'noop';

export interface TerminalTabSwipePolicyRow {
  readonly openDrawerOnPrevious: boolean;
  readonly hasTargetSession: boolean | undefined;
  readonly action: TerminalTabSwipeAction;
}

// @table:decisions module=terminal_page_policy object=TerminalTabSwipePolicy
export const TERMINAL_TAB_SWIPE_POLICY_TABLE: readonly TerminalTabSwipePolicyRow[] = Object.freeze([
  { openDrawerOnPrevious: true, hasTargetSession: undefined, action: 'open-drawer' },
  { openDrawerOnPrevious: false, hasTargetSession: true, action: 'switch-pane-tab' },
  { openDrawerOnPrevious: false, hasTargetSession: false, action: 'noop' },
]);

export interface TerminalTabSwipeChipInput {
  readonly sessionId: string;
  readonly direction: 'previous' | 'next';
  readonly sessionDrawerGestureEnabled: boolean;
  readonly splitActive: boolean;
  readonly allSessions: readonly Session[];
  readonly activePaneSessionIds: readonly string[];
}

export interface TerminalTabSwipeChipOutput {
  readonly action: TerminalTabSwipeAction;
  readonly targetSessionId: string | null;
}

export const TERMINAL_TAB_SWIPE_CHIPS: WasmTerminalChip<readonly TerminalTabSwipePolicyRow[], TerminalTabSwipeChipInput, TerminalTabSwipeChipOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly TerminalTabSwipePolicyRow[]; input: TerminalTabSwipeChipInput }, TerminalTabSwipeChipOutput>('android_terminal_terminal_page_tab_swipe', { table: table, input: input });
  },
};

export function decideTerminalTabSwipe(input: TerminalTabSwipeChipInput): TerminalTabSwipeChipOutput {
  return TERMINAL_TAB_SWIPE_CHIPS.run(TERMINAL_TAB_SWIPE_POLICY_TABLE, input);
}

// 3. Terminal Workspace Pane Close Plan (4-Slot CompositeChip)
export type TerminalWorkspacePaneCloseStrategy = 'quad-close' | 'clear-single-pane' | 'prune-and-focus-retained';

export interface TerminalWorkspacePaneCloseRow {
  readonly isQuadLayout: boolean;
  readonly singlePaneRemaining: boolean | undefined;
  readonly strategy: TerminalWorkspacePaneCloseStrategy;
}

// @table:decisions module=terminal_page_policy object=TerminalWorkspacePaneClose
export const TERMINAL_WORKSPACE_PANE_CLOSE_TABLE: readonly TerminalWorkspacePaneCloseRow[] = Object.freeze([
  { isQuadLayout: true, singlePaneRemaining: undefined, strategy: 'quad-close' },
  { isQuadLayout: false, singlePaneRemaining: true, strategy: 'clear-single-pane' },
  { isQuadLayout: false, singlePaneRemaining: false, strategy: 'prune-and-focus-retained' },
]);

export interface TerminalWorkspacePaneCloseInput {
  readonly workspace: AndroidWorkspaceState;
  readonly paneId: string;
  readonly activeSessionId: string | null;
  readonly sessions: readonly Session[];
}

export interface TerminalWorkspacePaneCloseOutput {
  readonly strategy: TerminalWorkspacePaneCloseStrategy;
  readonly nextWorkspace: AndroidWorkspaceState;
  readonly switchToTuiSessionId: string | null;
}

export const TERMINAL_WORKSPACE_PANE_CLOSE_CHIPS: WasmTerminalChip<readonly TerminalWorkspacePaneCloseRow[], TerminalWorkspacePaneCloseInput, TerminalWorkspacePaneCloseOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly TerminalWorkspacePaneCloseRow[]; input: TerminalWorkspacePaneCloseInput }, TerminalWorkspacePaneCloseOutput>('android_terminal_terminal_page_workspace_pane_close', { table: table, input: input });
  },
};

export function decideTerminalPaneClose(input: TerminalWorkspacePaneCloseInput): TerminalWorkspacePaneCloseOutput {
  return TERMINAL_WORKSPACE_PANE_CLOSE_CHIPS.run(TERMINAL_WORKSPACE_PANE_CLOSE_TABLE, input);
}

// 4. Terminal Workspace Restore & Active Session Sync (4-Slot CompositeChip for TerminalPage.tsx)
export type TerminalWorkspaceRestoreAction =
  | 'skip-inactive' | 'skip-already-restored' | 'wait-interactive-session' | 'commit-and-switch' | 'commit-only';

export interface TerminalWorkspaceRestoreRow {
  readonly eligibleWorkspace: boolean;
  readonly alreadyRestored: boolean | undefined;
  readonly waitingInteractive: boolean | undefined;
  readonly needsActiveSwitch: boolean | undefined;
  readonly action: TerminalWorkspaceRestoreAction;
  readonly commitSnapshot: boolean;
}

// @table:decisions module=terminal_page_policy object=TerminalWorkspaceRestorePolicy
export const TERMINAL_WORKSPACE_RESTORE_TABLE: readonly TerminalWorkspaceRestoreRow[] = Object.freeze([
  { eligibleWorkspace: false, alreadyRestored: undefined, waitingInteractive: undefined, needsActiveSwitch: undefined, action: 'skip-inactive', commitSnapshot: false },
  { eligibleWorkspace: true, alreadyRestored: true, waitingInteractive: undefined, needsActiveSwitch: undefined, action: 'skip-already-restored', commitSnapshot: false },
  { eligibleWorkspace: true, alreadyRestored: false, waitingInteractive: true, needsActiveSwitch: undefined, action: 'wait-interactive-session', commitSnapshot: false },
  { eligibleWorkspace: true, alreadyRestored: false, waitingInteractive: false, needsActiveSwitch: true, action: 'commit-and-switch', commitSnapshot: true },
  { eligibleWorkspace: true, alreadyRestored: false, waitingInteractive: false, needsActiveSwitch: false, action: 'commit-only', commitSnapshot: true },
]);

export interface TerminalWorkspaceRestoreInput {
  readonly workspaceId?: string | null;
  readonly workspaceEditing?: boolean;
  readonly restoredSnapshot: { readonly workspaceId: string; readonly sessionId: string | null } | null;
  readonly activePaneSessionId: string | null;
  readonly interactiveSessionId: string | null;
  readonly activeSessionId: string | null;
}

export interface TerminalWorkspaceRestoreOutput {
  readonly action: TerminalWorkspaceRestoreAction;
  readonly nextSnapshot: { readonly workspaceId: string; readonly sessionId: string | null } | null;
  readonly switchSessionId: string | null;
}

export const TERMINAL_WORKSPACE_RESTORE_CHIPS: WasmTerminalChip<readonly TerminalWorkspaceRestoreRow[], TerminalWorkspaceRestoreInput, TerminalWorkspaceRestoreOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly TerminalWorkspaceRestoreRow[]; input: TerminalWorkspaceRestoreInput }, TerminalWorkspaceRestoreOutput>('android_terminal_terminal_page_workspace_restore', { table: table, input: input });
  },
};

// 5. Terminal Session Group Slot Lookup (1-Step decideWorkspaceExact UI Table)
export interface TerminalSessionGroupSlotRow {
  readonly matchKey: 'top' | 'center' | 'bottom' | 'none';
  readonly slot: 'top' | 'center' | 'bottom' | null;
}

// @table:decisions module=terminal_page_policy object=TerminalSessionGroupSlotLookup
export const TERMINAL_SESSION_GROUP_SLOT_TABLE: readonly TerminalSessionGroupSlotRow[] = Object.freeze([
  { matchKey: 'top', slot: 'top' },
  { matchKey: 'center', slot: 'center' },
  { matchKey: 'bottom', slot: 'bottom' },
  { matchKey: 'none', slot: null },
]);

export function resolveTerminalSessionGroupSlot(
  slots: { readonly top: string | null; readonly center: string | null; readonly bottom: string | null },
  sessionId: string,
): 'top' | 'center' | 'bottom' | null {
  const matchKey = slots.top === sessionId ? 'top' : slots.center === sessionId ? 'center' : slots.bottom === sessionId ? 'bottom' : 'none';
  return decideWorkspaceExact(TERMINAL_SESSION_GROUP_SLOT_TABLE, { matchKey }).slot;
}