import {
  bindTypedChips,
  chip,
  decideRow,
  type CompositeChip,
} from '@zterm/shared';
import { closeQuadPane, reconcileWorkspaceSplitTree } from '../lib/workspace-split-tree';
import type { AndroidWorkspacePane, AndroidWorkspaceState, Session } from '../lib/types';

// ---------------------------------------------------------------------------
// 1. Terminal Pane Attach Admission (@table:decisions + CompositeChip)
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

// @table:decisions module=terminal_page_chips object=TerminalPaneAttachAdmission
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

export const TERMINAL_PANE_ATTACH_CHIPS: CompositeChip<
  undefined,
  TerminalPaneAttachChipInput,
  TerminalPaneAttachChipOutput
> = bindTypedChips(
  'terminal.pane_attach_admit.chips',
  'pane_attach_intent',
  'pane_attach_decision',
  [
    chip<undefined, TerminalPaneAttachChipInput, NormalizedPaneAttachStage>(
      'normalize_attach_intent',
      'pane_attach_intent',
      'normalized_attach_intent',
      'Pure',
      (_ctx, input) => {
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
      },
    ),
    chip<undefined, NormalizedPaneAttachStage, EvaluatedPaneAttachStage>(
      'inspect_workspace_membership',
      'normalized_attach_intent',
      'evaluated_attach_membership',
      'Read',
      (_ctx, normalized) => ({
        normalized,
        paneExists: normalized.input.workspacePaneIds.includes(normalized.normalizedPaneId),
        allSessionsPresent: normalized.normalizedSessionIds.every((id) =>
          normalized.input.knownSessionIds.has(id),
        ),
      }),
    ),
    chip<undefined, EvaluatedPaneAttachStage, TerminalPaneAttachChipOutput>(
      'decide_attach_disposition',
      'evaluated_attach_membership',
      'pane_attach_decision',
      'Pure',
      (_ctx, stage) => {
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
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Terminal Tab Swipe Policy (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type TerminalTabSwipeAction = 'open-drawer' | 'switch-pane-tab' | 'noop';

type TerminalTabSwipePolicyRow = {
  readonly openDrawerOnPrevious: boolean;
  readonly hasTargetSession: boolean | undefined;
  readonly action: TerminalTabSwipeAction;
};

// @table:decisions module=terminal_page_chips object=TerminalTabSwipePolicy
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

export const TERMINAL_TAB_SWIPE_CHIPS: CompositeChip<
  undefined,
  TerminalTabSwipeChipInput,
  TerminalTabSwipeChipOutput
> = bindTypedChips(
  'terminal.tab_swipe_route.chips',
  'tab_swipe_gesture',
  'tab_swipe_route',
  [
    chip<undefined, TerminalTabSwipeChipInput, SwipeCandidateStage>(
      'resolve_swipe_candidates',
      'tab_swipe_gesture',
      'swipe_candidate_stage',
      'Read',
      (_ctx, input) => {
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
      },
    ),
    chip<undefined, SwipeCandidateStage, TerminalTabSwipeChipOutput>(
      'decide_swipe_route',
      'swipe_candidate_stage',
      'tab_swipe_route',
      'Pure',
      (_ctx, stage) => {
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
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. Terminal Workspace Pane Close Plan (@table:decisions + CompositeChip)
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

// @table:decisions module=terminal_page_chips object=TerminalWorkspacePaneClose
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

export const TERMINAL_PANE_CLOSE_CHIPS: CompositeChip<
  undefined,
  TerminalWorkspacePaneCloseInput,
  TerminalWorkspacePaneCloseOutput
> = bindTypedChips(
  'terminal.pane_close_plan.chips',
  'pane_close_request',
  'pane_close_plan',
  [
    chip<undefined, TerminalWorkspacePaneCloseInput, ClassifiedPaneCloseStage>(
      'classify_pane_topology',
      'pane_close_request',
      'pane_close_strategy',
      'Pure',
      (_ctx, input) => {
        const row = decideRow(TERMINAL_WORKSPACE_PANE_CLOSE_TABLE, (candidate) => (
          candidate.isQuadLayout === Boolean(input.workspace.quadLayout)
          && (
            candidate.singlePaneRemaining === undefined
            || candidate.singlePaneRemaining === (input.workspace.panes.length === 1)
          )
        ));
        return { input, strategy: row.strategy };
      },
    ),
    chip<undefined, ClassifiedPaneCloseStage, TerminalWorkspacePaneCloseOutput>(
      'project_closed_workspace',
      'pane_close_strategy',
      'pane_close_plan',
      'Pure',
      (_ctx, { input, strategy }) => {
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
      },
    ),
  ],
);
