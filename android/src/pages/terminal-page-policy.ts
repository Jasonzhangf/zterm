import { bindTypedChips, chip, l0TableDecide, type CompositeChip } from '@zterm/shared';
import { closeQuadPane, reconcileWorkspaceSplitTree } from '../lib/workspace-split-tree';
import type { AndroidWorkspacePane, AndroidWorkspaceState, Session } from '../lib/types';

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

interface EvaluatedPaneAttachFacts {
  readonly alreadyApplied: boolean;
  readonly normalizedSessionIds: string[];
  readonly normalizedPaneId: string;
  readonly validPayload: boolean;
  readonly paneExists: boolean;
  readonly allSessionsPresent: boolean;
}

export const TERMINAL_PANE_ATTACH_CHIPS: CompositeChip<
  readonly TerminalPaneAttachAdmissionRow[],
  TerminalPaneAttachChipInput,
  TerminalPaneAttachChipOutput
> = bindTypedChips('terminal_page.pane_attach_admission.chips', 'pane_attach_input', 'pane_attach_plan', [
  chip<readonly TerminalPaneAttachAdmissionRow[], TerminalPaneAttachChipInput, EvaluatedPaneAttachFacts>(
    'evaluate_pane_attach_facts', 'pane_attach_input', 'pane_attach_facts', 'Pure',
    (_table, input) => {
      const normalizedSessionIds = [...new Set(input.intent.sessionIds.map((id) => id.trim()).filter(Boolean))];
      const normalizedPaneId = input.intent.paneId.trim();
      return {
        alreadyApplied: input.appliedNonce === input.intent.nonce,
        normalizedSessionIds,
        normalizedPaneId,
        validPayload: normalizedSessionIds.length > 0 && normalizedPaneId.length > 0,
        paneExists: input.workspacePaneIds.includes(normalizedPaneId),
        allSessionsPresent: normalizedSessionIds.every((id) => input.knownSessionIds.has(id)),
      };
    },
  ),
  chip<readonly TerminalPaneAttachAdmissionRow[], EvaluatedPaneAttachFacts, TerminalPaneAttachChipOutput>(
    'decide_pane_attach_plan', 'pane_attach_facts', 'pane_attach_plan', 'Pure',
    (table, facts) => {
      const row = l0TableDecide(table, {
        alreadyApplied: facts.alreadyApplied,
        validPayload: facts.validPayload,
        paneExists: facts.paneExists,
        allSessionsPresent: facts.allSessionsPresent,
      });
      return {
        disposition: row.disposition,
        normalizedSessionIds: facts.normalizedSessionIds,
        normalizedPaneId: facts.normalizedPaneId,
        markNonceApplied:
          row.disposition === 'reject-invalid'
          || row.disposition === 'reject-missing-pane'
          || row.disposition === 'attach',
      };
    },
  ),
]);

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

export const TERMINAL_TAB_SWIPE_CHIPS: CompositeChip<
  readonly TerminalTabSwipePolicyRow[],
  TerminalTabSwipeChipInput,
  TerminalTabSwipeChipOutput
> = bindTypedChips('terminal_page.tab_swipe.chips', 'tab_swipe_input', 'tab_swipe_plan', [
  chip<readonly TerminalTabSwipePolicyRow[], TerminalTabSwipeChipInput, { readonly openDrawerOnPrevious: boolean; readonly targetSessionId: string | null }>(
    'resolve_tab_swipe_candidate', 'tab_swipe_input', 'tab_swipe_facts', 'Pure',
    (_table, input) => {
      if (input.sessionDrawerGestureEnabled && input.direction === 'previous') {
        return { openDrawerOnPrevious: true, targetSessionId: null };
      }
      const paneScopedSessions = input.splitActive
        ? input.activePaneSessionIds
            .map((id) => input.allSessions.find((s) => s.id === id) || null)
            .filter((s): s is Session => Boolean(s))
        : input.allSessions;
      const currentIndex = paneScopedSessions.findIndex((s) => s.id === input.sessionId);
      if (currentIndex < 0) return { openDrawerOnPrevious: false, targetSessionId: null };
      const targetIndex = input.direction === 'previous' ? currentIndex - 1 : currentIndex + 1;
      const targetSession = paneScopedSessions[targetIndex] || null;
      return {
        openDrawerOnPrevious: false,
        targetSessionId: targetSession && targetSession.id !== input.sessionId ? targetSession.id : null,
      };
    },
  ),
  chip<readonly TerminalTabSwipePolicyRow[], { readonly openDrawerOnPrevious: boolean; readonly targetSessionId: string | null }, TerminalTabSwipeChipOutput>(
    'decide_tab_swipe_action', 'tab_swipe_facts', 'tab_swipe_plan', 'Pure',
    (table, facts) => {
      const row = l0TableDecide(table, {
        openDrawerOnPrevious: facts.openDrawerOnPrevious,
        hasTargetSession: Boolean(facts.targetSessionId),
      });
      return { action: row.action, targetSessionId: row.action === 'switch-pane-tab' ? facts.targetSessionId : null };
    },
  ),
]);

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

export const TERMINAL_WORKSPACE_PANE_CLOSE_CHIPS: CompositeChip<
  readonly TerminalWorkspacePaneCloseRow[],
  TerminalWorkspacePaneCloseInput,
  TerminalWorkspacePaneCloseOutput
> = bindTypedChips('terminal_page.workspace_pane_close.chips', 'pane_close_input', 'pane_close_plan', [
  chip<readonly TerminalWorkspacePaneCloseRow[], TerminalWorkspacePaneCloseInput, { readonly input: TerminalWorkspacePaneCloseInput; readonly strategy: TerminalWorkspacePaneCloseStrategy }>(
    'classify_pane_close_strategy', 'pane_close_input', 'pane_close_strategy_facts', 'Pure',
    (table, input) => ({
      input,
      strategy: l0TableDecide(table, {
        isQuadLayout: Boolean(input.workspace.quadLayout),
        singlePaneRemaining: input.workspace.panes.length === 1,
      }).strategy,
    }),
  ),
  chip<readonly TerminalWorkspacePaneCloseRow[], { readonly input: TerminalWorkspacePaneCloseInput; readonly strategy: TerminalWorkspacePaneCloseStrategy }, TerminalWorkspacePaneCloseOutput>(
    'project_pane_close_workspace', 'pane_close_strategy_facts', 'pane_close_plan', 'Pure',
    (_table, { input, strategy }) => {
      if (strategy === 'quad-close') {
        const nextWorkspace = reconcileWorkspaceSplitTree(closeQuadPane(input.workspace, input.paneId));
        const next = nextWorkspace.panes.find((pane) => pane.id === nextWorkspace.activePaneId) ?? nextWorkspace.panes[0]!;
        const tab = next.tabs.find((item) => item.id === next.activeTabId);
        const switchToTuiSessionId =
          tab && (!tab.content || tab.content.kind === 'tui') && tab.sessionId !== input.activeSessionId && input.sessions.some((s) => s.id === tab.sessionId)
            ? tab.sessionId
            : null;
        return {
          strategy,
          nextWorkspace,
          switchToTuiSessionId,
        };
      }
      const panes: AndroidWorkspacePane[] =
        strategy === 'clear-single-pane'
          ? input.workspace.panes.map((pane) => ({ ...pane, tabs: [], activeTabId: '' }))
          : input.workspace.panes.filter((pane) => pane.id !== input.paneId);
      const next = panes.find((pane) => pane.id === input.workspace.activePaneId) ?? panes[0]!;
      const retained = panes.length === 1 ? [{ ...next, size: 1 }] : panes;
      const nextWorkspace = reconcileWorkspaceSplitTree({ ...input.workspace, panes: retained, activePaneId: next.id });
      const tab = next.tabs.find((item) => item.id === next.activeTabId);
      const switchToTuiSessionId =
        tab && (!tab.content || tab.content.kind === 'tui') && tab.sessionId !== input.activeSessionId && input.sessions.some((s) => s.id === tab.sessionId)
          ? tab.sessionId
          : null;
      return { strategy, nextWorkspace, switchToTuiSessionId };
    },
  ),
]);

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

export const TERMINAL_WORKSPACE_RESTORE_CHIPS: CompositeChip<
  readonly TerminalWorkspaceRestoreRow[],
  TerminalWorkspaceRestoreInput,
  TerminalWorkspaceRestoreOutput
> = bindTypedChips('terminal_page.workspace_restore.chips', 'workspace_restore_input', 'workspace_restore_plan', [
  chip<readonly TerminalWorkspaceRestoreRow[], TerminalWorkspaceRestoreInput, {
    readonly workspaceId: string;
    readonly activePaneSessionId: string | null;
    readonly interactiveSessionId: string | null;
    readonly eligibleWorkspace: boolean;
    readonly alreadyRestored: boolean;
    readonly waitingInteractive: boolean;
    readonly needsActiveSwitch: boolean;
  }>(
    'classify_workspace_restore_facts', 'workspace_restore_input', 'workspace_restore_facts', 'Pure',
    (_table, input) => {
      const workspaceId = input.workspaceId ?? '';
      return {
        workspaceId,
        activePaneSessionId: input.activePaneSessionId,
        interactiveSessionId: input.interactiveSessionId,
        eligibleWorkspace: Boolean(workspaceId && !input.workspaceEditing),
        alreadyRestored: Boolean(
          input.restoredSnapshot
          && input.restoredSnapshot.workspaceId === workspaceId
          && input.restoredSnapshot.sessionId === input.activePaneSessionId,
        ),
        waitingInteractive: Boolean(input.activePaneSessionId && !input.interactiveSessionId),
        needsActiveSwitch: Boolean(input.interactiveSessionId && input.activeSessionId !== input.interactiveSessionId),
      };
    },
  ),
  chip<readonly TerminalWorkspaceRestoreRow[], {
    readonly workspaceId: string;
    readonly activePaneSessionId: string | null;
    readonly interactiveSessionId: string | null;
    readonly eligibleWorkspace: boolean;
    readonly alreadyRestored: boolean;
    readonly waitingInteractive: boolean;
    readonly needsActiveSwitch: boolean;
  }, TerminalWorkspaceRestoreOutput>(
    'decide_workspace_restore_plan', 'workspace_restore_facts', 'workspace_restore_plan', 'Pure',
    (table, facts) => {
      const row = l0TableDecide(table, {
        eligibleWorkspace: facts.eligibleWorkspace,
        alreadyRestored: facts.alreadyRestored,
        waitingInteractive: facts.waitingInteractive,
        needsActiveSwitch: facts.needsActiveSwitch,
      });
      return {
        action: row.action,
        nextSnapshot: row.commitSnapshot ? { workspaceId: facts.workspaceId, sessionId: facts.activePaneSessionId } : null,
        switchSessionId: row.action === 'commit-and-switch' ? facts.interactiveSessionId : null,
      };
    },
  ),
]);

// 5. Terminal Session Group Slot Lookup (1-Step decideRow UI Table)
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
  return l0TableDecide(TERMINAL_SESSION_GROUP_SLOT_TABLE, { matchKey }).slot;
}
