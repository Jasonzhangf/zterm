import {
  decideRow,
} from '@zterm/shared';
import { closeQuadPane, reconcileWorkspaceSplitTree } from '../lib/workspace-split-tree';
import type { AndroidWorkspacePane, AndroidWorkspaceState, Session } from '../lib/types';

// ---------------------------------------------------------------------------
// 1. Terminal Pane Attach Admission (@table:decisions + decideRow)
// ---------------------------------------------------------------------------

export type TerminalPaneAttachDisposition =
  | 'skip-applied'
  | 'reject-invalid'
  | 'reject-missing-pane'
  | 'wait-sessions'
  | 'attach';

type TerminalPaneAttachAdmissionRow = {
  readonly alreadyApplied: boolean;
  readonly validPayload: boolean | undefined;
  readonly paneExists: boolean | undefined;
  readonly allSessionsPresent: boolean | undefined;
  readonly disposition: TerminalPaneAttachDisposition;
};

// @table:decisions module=terminal_page_policy object=TerminalPaneAttachAdmission
export const TERMINAL_PANE_ATTACH_ADMISSION_TABLE: readonly TerminalPaneAttachAdmissionRow[] = [
  {
    alreadyApplied: true,
    validPayload: undefined,
    paneExists: undefined,
    allSessionsPresent: undefined,
    disposition: 'skip-applied',
  },
  {
    alreadyApplied: false,
    validPayload: false,
    paneExists: undefined,
    allSessionsPresent: undefined,
    disposition: 'reject-invalid',
  },
  {
    alreadyApplied: false,
    validPayload: true,
    paneExists: false,
    allSessionsPresent: undefined,
    disposition: 'reject-missing-pane',
  },
  {
    alreadyApplied: false,
    validPayload: true,
    paneExists: true,
    allSessionsPresent: false,
    disposition: 'wait-sessions',
  },
  {
    alreadyApplied: false,
    validPayload: true,
    paneExists: true,
    allSessionsPresent: true,
    disposition: 'attach',
  },
];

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

interface NormalizedPaneAttachStage {
  readonly input: TerminalPaneAttachChipInput;
  readonly alreadyApplied: boolean;
  readonly normalizedSessionIds: string[];
  readonly normalizedPaneId: string;
  readonly validPayload: boolean;
}

interface EvaluatedPaneAttachStage {
  readonly normalized: NormalizedPaneAttachStage;
  readonly paneExists: boolean;
  readonly allSessionsPresent: boolean;
}

export function decideTerminalPaneAttach(
  input: TerminalPaneAttachChipInput,
): TerminalPaneAttachChipOutput {
  const stage0: NormalizedPaneAttachStage = ((input: TerminalPaneAttachChipInput): NormalizedPaneAttachStage => {
        const normalizedSessionIds = [
          ...new Set(input.intent.sessionIds.map((sessionId) => sessionId.trim()).filter(Boolean)),
        ];
        const normalizedPaneId = input.intent.paneId.trim();
        return {
          input,
          alreadyApplied: input.appliedNonce === input.intent.nonce,
          normalizedSessionIds,
          normalizedPaneId,
          validPayload: normalizedSessionIds.length > 0 && normalizedPaneId.length > 0,
        };
      })(input);
  const stage1: EvaluatedPaneAttachStage = ((normalized: NormalizedPaneAttachStage): EvaluatedPaneAttachStage => ({
        normalized,
        paneExists: normalized.input.workspacePaneIds.includes(normalized.normalizedPaneId),
        allSessionsPresent: normalized.normalizedSessionIds.every((id) =>
          normalized.input.knownSessionIds.has(id),
        ),
      }))(stage0);
  return ((stage: EvaluatedPaneAttachStage): TerminalPaneAttachChipOutput => {
        const row = decideRow(TERMINAL_PANE_ATTACH_ADMISSION_TABLE, (candidate) => (
          candidate.alreadyApplied === stage.normalized.alreadyApplied
          && (candidate.validPayload === undefined || candidate.validPayload === stage.normalized.validPayload)
          && (candidate.paneExists === undefined || candidate.paneExists === stage.paneExists)
          && (candidate.allSessionsPresent === undefined || candidate.allSessionsPresent === stage.allSessionsPresent)
        ));
        return {
          disposition: row.disposition,
          normalizedSessionIds: stage.normalized.normalizedSessionIds,
          normalizedPaneId: stage.normalized.normalizedPaneId,
          markNonceApplied:
            row.disposition === 'reject-invalid'
            || row.disposition === 'reject-missing-pane'
            || row.disposition === 'attach',
        };
      })(stage1);
}

// ---------------------------------------------------------------------------
// 2. Terminal Tab Swipe Policy (@table:decisions + decideRow)
// ---------------------------------------------------------------------------

export type TerminalTabSwipeAction = 'open-drawer' | 'switch-pane-tab' | 'noop';

type TerminalTabSwipePolicyRow = {
  readonly openDrawerOnPrevious: boolean;
  readonly hasTargetSession: boolean | undefined;
  readonly action: TerminalTabSwipeAction;
};

// @table:decisions module=terminal_page_policy object=TerminalTabSwipePolicy
export const TERMINAL_TAB_SWIPE_POLICY_TABLE: readonly TerminalTabSwipePolicyRow[] = [
  { openDrawerOnPrevious: true, hasTargetSession: undefined, action: 'open-drawer' },
  { openDrawerOnPrevious: false, hasTargetSession: true, action: 'switch-pane-tab' },
  { openDrawerOnPrevious: false, hasTargetSession: false, action: 'noop' },
];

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

interface SwipeCandidateStage {
  readonly openDrawerOnPrevious: boolean;
  readonly targetSessionId: string | null;
}

export function decideTerminalTabSwipe(
  input: TerminalTabSwipeChipInput,
): TerminalTabSwipeChipOutput {
  const stage0: SwipeCandidateStage = ((input: TerminalTabSwipeChipInput): SwipeCandidateStage => {
        const openDrawerOnPrevious =
          input.sessionDrawerGestureEnabled && input.direction === 'previous';
        if (openDrawerOnPrevious) {
          return { openDrawerOnPrevious: true, targetSessionId: null };
        }
        const paneScopedSessions = input.splitActive
          ? input.activePaneSessionIds
              .map((paneSessionId) =>
                input.allSessions.find((session) => session.id === paneSessionId) || null,
              )
              .filter((session): session is Session => Boolean(session))
          : input.allSessions;
        const currentIndex = paneScopedSessions.findIndex(
          (session) => session.id === input.sessionId,
        );
        if (currentIndex < 0) {
          return { openDrawerOnPrevious: false, targetSessionId: null };
        }
        const targetIndex =
          input.direction === 'previous' ? currentIndex - 1 : currentIndex + 1;
        const targetSession = paneScopedSessions[targetIndex] || null;
        if (!targetSession || targetSession.id === input.sessionId) {
          return { openDrawerOnPrevious: false, targetSessionId: null };
        }
        return { openDrawerOnPrevious: false, targetSessionId: targetSession.id };
      })(input);
  return ((stage: SwipeCandidateStage): TerminalTabSwipeChipOutput => {
        const row = decideRow(TERMINAL_TAB_SWIPE_POLICY_TABLE, (candidate) => (
          candidate.openDrawerOnPrevious === stage.openDrawerOnPrevious
          && (
            candidate.hasTargetSession === undefined
            || candidate.hasTargetSession === Boolean(stage.targetSessionId)
          )
        ));
        return {
          action: row.action,
          targetSessionId: row.action === 'switch-pane-tab' ? stage.targetSessionId : null,
        };
      })(stage0);
}

// ---------------------------------------------------------------------------
// 3. Terminal Workspace Pane Close Plan (@table:decisions + decideRow)
// ---------------------------------------------------------------------------

export type TerminalWorkspacePaneCloseStrategy =
  | 'quad-close'
  | 'clear-single-pane'
  | 'prune-and-focus-retained';

type TerminalWorkspacePaneCloseRow = {
  readonly isQuadLayout: boolean;
  readonly singlePaneRemaining: boolean | undefined;
  readonly strategy: TerminalWorkspacePaneCloseStrategy;
};

// @table:decisions module=terminal_page_policy object=TerminalWorkspacePaneClose
export const TERMINAL_WORKSPACE_PANE_CLOSE_TABLE: readonly TerminalWorkspacePaneCloseRow[] = [
  { isQuadLayout: true, singlePaneRemaining: undefined, strategy: 'quad-close' },
  { isQuadLayout: false, singlePaneRemaining: true, strategy: 'clear-single-pane' },
  { isQuadLayout: false, singlePaneRemaining: false, strategy: 'prune-and-focus-retained' },
];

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

interface ClassifiedPaneCloseStage {
  readonly input: TerminalWorkspacePaneCloseInput;
  readonly strategy: TerminalWorkspacePaneCloseStrategy;
}

export function decideTerminalPaneClose(
  input: TerminalWorkspacePaneCloseInput,
): TerminalWorkspacePaneCloseOutput {
  const stage0: ClassifiedPaneCloseStage = ((input: TerminalWorkspacePaneCloseInput): ClassifiedPaneCloseStage => {
        const row = decideRow(TERMINAL_WORKSPACE_PANE_CLOSE_TABLE, (candidate) => (
          candidate.isQuadLayout === Boolean(input.workspace.quadLayout)
          && (
            candidate.singlePaneRemaining === undefined
            || candidate.singlePaneRemaining === (input.workspace.panes.length === 1)
          )
        ));
        return { input, strategy: row.strategy };
      })(input);
  return (({ input, strategy }: ClassifiedPaneCloseStage): TerminalWorkspacePaneCloseOutput => {
        if (strategy === 'quad-close') {
          return {
            strategy,
            nextWorkspace: reconcileWorkspaceSplitTree(closeQuadPane(input.workspace, input.paneId)),
            switchToTuiSessionId: null,
          };
        }
        const panes: AndroidWorkspacePane[] =
          strategy === 'clear-single-pane'
            ? input.workspace.panes.map((pane) => ({ ...pane, tabs: [], activeTabId: '' }))
            : input.workspace.panes.filter((pane) => pane.id !== input.paneId);
        const next = panes.find((pane) => pane.id === input.workspace.activePaneId) ?? panes[0]!;
        const retained = panes.length === 1 ? [{ ...next, size: 1 }] : panes;
        const nextWorkspace = reconcileWorkspaceSplitTree({
          ...input.workspace,
          panes: retained,
          activePaneId: next.id,
        });
        const tab = next.tabs.find((item) => item.id === next.activeTabId);
        const switchToTuiSessionId =
          tab
          && (!tab.content || tab.content.kind === 'tui')
          && tab.sessionId !== input.activeSessionId
          && input.sessions.some((session) => session.id === tab.sessionId)
            ? tab.sessionId
            : null;
        return {
          strategy,
          nextWorkspace,
          switchToTuiSessionId,
        };
      })(stage0);
}
