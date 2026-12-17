import {
  decideRow,
} from '@zterm/shared';

// ---------------------------------------------------------------------------
// 1. Session Drawer Focus Restore Policy (@table:decisions + decideRow)
// ---------------------------------------------------------------------------

export type SessionDrawerFocusRestoreAction =
  | 'ignore-focus-already-outside'
  | 'focus-return-target-with-blur-fallback'
  | 'blur-active-drawer-element';

type SessionDrawerFocusRestoreRow = {
  readonly isActiveInsideDrawer: boolean;
  readonly isReturnTargetRestorable: boolean | undefined;
  readonly action: SessionDrawerFocusRestoreAction;
};

// @table:decisions module=terminal_session_drawer_policy object=SessionDrawerFocusRestorePolicy
export const DRAWER_FOCUS_RESTORE_TABLE: readonly SessionDrawerFocusRestoreRow[] = [
  {
    isActiveInsideDrawer: false,
    isReturnTargetRestorable: undefined,
    action: 'ignore-focus-already-outside',
  },
  {
    isActiveInsideDrawer: true,
    isReturnTargetRestorable: true,
    action: 'focus-return-target-with-blur-fallback',
  },
  {
    isActiveInsideDrawer: true,
    isReturnTargetRestorable: false,
    action: 'blur-active-drawer-element',
  },
];

export interface SessionDrawerFocusRestoreInput {
  readonly isActiveInsideDrawer: boolean;
  readonly returnTargetConnected: boolean;
  readonly returnTargetInsideDrawer: boolean;
  readonly returnTargetInertOrHidden: boolean;
}

export function decideDrawerFocusRestorePlan(
  input: SessionDrawerFocusRestoreInput,
): SessionDrawerFocusRestoreAction {
  const stage0: {
        readonly isActiveInsideDrawer: boolean;
        readonly isReturnTargetRestorable: boolean;
      } = ((input: SessionDrawerFocusRestoreInput): {
        readonly isActiveInsideDrawer: boolean;
        readonly isReturnTargetRestorable: boolean;
      } => ({
        isActiveInsideDrawer: input.isActiveInsideDrawer,
        isReturnTargetRestorable:
          input.returnTargetConnected
          && !input.returnTargetInsideDrawer
          && !input.returnTargetInertOrHidden,
      }))(input);
  return ((facts: {
        readonly isActiveInsideDrawer: boolean;
        readonly isReturnTargetRestorable: boolean;
      }): SessionDrawerFocusRestoreAction => decideRow(
          DRAWER_FOCUS_RESTORE_TABLE,
          (row) =>
            row.isActiveInsideDrawer === facts.isActiveInsideDrawer
            && (
              row.isReturnTargetRestorable === undefined
              || row.isReturnTargetRestorable === facts.isReturnTargetRestorable
            ),
        ).action)(stage0);
}

// ---------------------------------------------------------------------------
// 2. Session Drawer Swipe-Close Gesture Policy (@table:decisions + decideRow)
// ---------------------------------------------------------------------------

export type SessionDrawerSwipeCloseAction =
  | 'abort-host-rail-target'
  | 'ignore-missing-touch-points'
  | 'ignore-insufficient-or-vertical-swipe'
  | 'ignore-vertical-tolerance-exceeded'
  | 'commit-swipe-close';

type SessionDrawerSwipeCloseRow = {
  readonly onHostRail: boolean;
  readonly hasTouchPoints: boolean | undefined;
  readonly passesHorizontalThreshold: boolean | undefined;
  readonly exceedsVerticalTolerance: boolean | undefined;
  readonly action: SessionDrawerSwipeCloseAction;
};

// @table:decisions module=terminal_session_drawer_policy object=SessionDrawerSwipeClosePolicy
export const DRAWER_SWIPE_CLOSE_TABLE: readonly SessionDrawerSwipeCloseRow[] = [
  {
    onHostRail: true,
    hasTouchPoints: undefined,
    passesHorizontalThreshold: undefined,
    exceedsVerticalTolerance: undefined,
    action: 'abort-host-rail-target',
  },
  {
    onHostRail: false,
    hasTouchPoints: false,
    passesHorizontalThreshold: undefined,
    exceedsVerticalTolerance: undefined,
    action: 'ignore-missing-touch-points',
  },
  {
    onHostRail: false,
    hasTouchPoints: true,
    passesHorizontalThreshold: false,
    exceedsVerticalTolerance: undefined,
    action: 'ignore-insufficient-or-vertical-swipe',
  },
  {
    onHostRail: false,
    hasTouchPoints: true,
    passesHorizontalThreshold: true,
    exceedsVerticalTolerance: true,
    action: 'ignore-vertical-tolerance-exceeded',
  },
  {
    onHostRail: false,
    hasTouchPoints: true,
    passesHorizontalThreshold: true,
    exceedsVerticalTolerance: false,
    action: 'commit-swipe-close',
  },
];

export interface SessionDrawerSwipeCloseInput {
  readonly onHostRail: boolean;
  readonly start: { readonly x: number; readonly y: number } | null;
  readonly current: { readonly x: number; readonly y: number } | null;
  readonly enforceVerticalTolerance: boolean;
  readonly swipeCloseThresholdPx: number;
  readonly verticalTolerancePx: number;
}

export function decideDrawerSwipeCloseGesture(
  input: SessionDrawerSwipeCloseInput,
): SessionDrawerSwipeCloseAction {
  const stage0: {
        readonly onHostRail: boolean;
        readonly hasTouchPoints: boolean;
        readonly passesHorizontalThreshold: boolean;
        readonly exceedsVerticalTolerance: boolean;
      } = ((input: SessionDrawerSwipeCloseInput): {
        readonly onHostRail: boolean;
        readonly hasTouchPoints: boolean;
        readonly passesHorizontalThreshold: boolean;
        readonly exceedsVerticalTolerance: boolean;
      } => {
        const hasTouchPoints = Boolean(input.start && input.current);
        const dx = hasTouchPoints ? input.current!.x - input.start!.x : 0;
        const dy = hasTouchPoints ? input.current!.y - input.start!.y : 0;
        return {
          onHostRail: input.onHostRail,
          hasTouchPoints,
          passesHorizontalThreshold:
            hasTouchPoints
            && dx <= -input.swipeCloseThresholdPx
            && Math.abs(dx) > Math.abs(dy),
          exceedsVerticalTolerance:
            input.enforceVerticalTolerance && Math.abs(dy) > input.verticalTolerancePx,
        };
      })(input);
  return ((facts: {
        readonly onHostRail: boolean;
        readonly hasTouchPoints: boolean;
        readonly passesHorizontalThreshold: boolean;
        readonly exceedsVerticalTolerance: boolean;
      }): SessionDrawerSwipeCloseAction => decideRow(
          DRAWER_SWIPE_CLOSE_TABLE,
          (row) =>
            row.onHostRail === facts.onHostRail
            && (
              row.hasTouchPoints === undefined
              || row.hasTouchPoints === facts.hasTouchPoints
            )
            && (
              row.passesHorizontalThreshold === undefined
              || row.passesHorizontalThreshold === facts.passesHorizontalThreshold
            )
            && (
              row.exceedsVerticalTolerance === undefined
              || row.exceedsVerticalTolerance === facts.exceedsVerticalTolerance
            ),
        ).action)(stage0);
}

// ---------------------------------------------------------------------------
// 3. Session Drawer Folder Row Projection (@table:decisions + decideRow)
// ---------------------------------------------------------------------------

export type SessionDrawerFolderToggleMode =
  | 'toggle-master-collapse-set'
  | 'toggle-single-expanded-cwd';

type SessionDrawerFolderRow = {
  readonly isOnlyMasterMode: boolean;
  readonly isFolderExpanded: boolean;
  readonly toggleMode: SessionDrawerFolderToggleMode;
};

// @table:decisions module=terminal_session_drawer_policy object=SessionDrawerFolderRowProjection
export const DRAWER_FOLDER_ROW_PROJECTION_TABLE: readonly SessionDrawerFolderRow[] = [
  {
    isOnlyMasterMode: true,
    isFolderExpanded: true,
    toggleMode: 'toggle-master-collapse-set',
  },
  {
    isOnlyMasterMode: true,
    isFolderExpanded: false,
    toggleMode: 'toggle-master-collapse-set',
  },
  {
    isOnlyMasterMode: false,
    isFolderExpanded: true,
    toggleMode: 'toggle-single-expanded-cwd',
  },
  {
    isOnlyMasterMode: false,
    isFolderExpanded: false,
    toggleMode: 'toggle-single-expanded-cwd',
  },
];

export interface SessionDrawerFolderProjectionInput {
  readonly activeFilterMode: string;
  readonly folderCwd: string;
  readonly expandedFolderCwd: string | null;
  readonly isCollapsedInMasterSet: boolean;
  readonly isOthersExpandedInMasterSet: boolean;
  readonly primaryItemCount: number;
  readonly otherItemCount: number;
  readonly unclassifiedItemCount: number;
}

export interface SessionDrawerFolderProjectionOutput {
  readonly isFolderExpanded: boolean;
  readonly othersExpanded: boolean;
  readonly showExpandOthersButton: boolean;
  readonly showNoMasterBanner: boolean;
  readonly totalFolderCount: number;
  readonly toggleMode: SessionDrawerFolderToggleMode;
}

export function decideDrawerFolderRowProjection(
  input: SessionDrawerFolderProjectionInput,
): SessionDrawerFolderProjectionOutput {
  const stage0: {
        readonly isOnlyMasterMode: boolean;
        readonly isFolderExpanded: boolean;
        readonly othersExpanded: boolean;
        readonly primaryItemCount: number;
        readonly otherItemCount: number;
        readonly unclassifiedItemCount: number;
      } = ((input: SessionDrawerFolderProjectionInput): {
        readonly isOnlyMasterMode: boolean;
        readonly isFolderExpanded: boolean;
        readonly othersExpanded: boolean;
        readonly primaryItemCount: number;
        readonly otherItemCount: number;
        readonly unclassifiedItemCount: number;
      } => {
        const isOnlyMasterMode = input.activeFilterMode === 'only-master';
        return {
          isOnlyMasterMode,
          isFolderExpanded: isOnlyMasterMode
            ? !input.isCollapsedInMasterSet
            : input.expandedFolderCwd === input.folderCwd,
          othersExpanded: isOnlyMasterMode && input.isOthersExpandedInMasterSet,
          primaryItemCount: input.primaryItemCount,
          otherItemCount: input.otherItemCount,
          unclassifiedItemCount: input.unclassifiedItemCount,
        };
      })(input);
  return ((facts: {
        readonly isOnlyMasterMode: boolean;
        readonly isFolderExpanded: boolean;
        readonly othersExpanded: boolean;
        readonly primaryItemCount: number;
        readonly otherItemCount: number;
        readonly unclassifiedItemCount: number;
      }): SessionDrawerFolderProjectionOutput => {
        const row = decideRow(
          DRAWER_FOLDER_ROW_PROJECTION_TABLE,
          (candidate) =>
            candidate.isOnlyMasterMode === facts.isOnlyMasterMode
            && candidate.isFolderExpanded === facts.isFolderExpanded,
        );
        return {
          isFolderExpanded: facts.isFolderExpanded,
          othersExpanded: facts.othersExpanded,
          showExpandOthersButton: facts.isOnlyMasterMode && facts.otherItemCount > 0,
          showNoMasterBanner:
            facts.isFolderExpanded
            && facts.isOnlyMasterMode
            && facts.primaryItemCount === 0,
          totalFolderCount:
            facts.primaryItemCount + facts.unclassifiedItemCount + facts.otherItemCount,
          toggleMode: row.toggleMode,
        };
      })(stage0);
}

// ---------------------------------------------------------------------------
// 4. Session Drawer Empty-State Policy (@table:decisions + decideRow)
// ---------------------------------------------------------------------------

export type SessionDrawerEmptyStateKind =
  | 'none-has-groups'
  | 'empty-filter-only-master'
  | 'empty-filter-worker-hidden'
  | 'empty-all-sessions-hidden'
  | 'empty-host-no-active-sessions';

type SessionDrawerEmptyStateRow = {
  readonly isEmpty: boolean;
  readonly isFilteredWithKnownSessions: boolean | undefined;
  readonly isOnlyMasterMode: boolean | undefined;
  readonly hasHiddenHostSessions: boolean | undefined;
  readonly kind: SessionDrawerEmptyStateKind;
};

// @table:decisions module=terminal_session_drawer_policy object=SessionDrawerEmptyStatePolicy
export const DRAWER_EMPTY_STATE_TABLE: readonly SessionDrawerEmptyStateRow[] = [
  {
    isEmpty: false,
    isFilteredWithKnownSessions: undefined,
    isOnlyMasterMode: undefined,
    hasHiddenHostSessions: undefined,
    kind: 'none-has-groups',
  },
  {
    isEmpty: true,
    isFilteredWithKnownSessions: true,
    isOnlyMasterMode: true,
    hasHiddenHostSessions: undefined,
    kind: 'empty-filter-only-master',
  },
  {
    isEmpty: true,
    isFilteredWithKnownSessions: true,
    isOnlyMasterMode: false,
    hasHiddenHostSessions: undefined,
    kind: 'empty-filter-worker-hidden',
  },
  {
    isEmpty: true,
    isFilteredWithKnownSessions: false,
    isOnlyMasterMode: undefined,
    hasHiddenHostSessions: true,
    kind: 'empty-all-sessions-hidden',
  },
  {
    isEmpty: true,
    isFilteredWithKnownSessions: false,
    isOnlyMasterMode: undefined,
    hasHiddenHostSessions: false,
    kind: 'empty-host-no-active-sessions',
  },
];

export interface SessionDrawerEmptyStateInput {
  readonly groupCount: number;
  readonly activeFilterMode: string;
  readonly hasKnownSessions: boolean;
  readonly hostHiddenCount: number;
}

export function decideDrawerEmptyStateProjection(
  input: SessionDrawerEmptyStateInput,
): SessionDrawerEmptyStateKind {
  const stage0: {
        readonly isEmpty: boolean;
        readonly isFilteredWithKnownSessions: boolean;
        readonly isOnlyMasterMode: boolean;
        readonly hasHiddenHostSessions: boolean;
      } = ((input: SessionDrawerEmptyStateInput): {
        readonly isEmpty: boolean;
        readonly isFilteredWithKnownSessions: boolean;
        readonly isOnlyMasterMode: boolean;
        readonly hasHiddenHostSessions: boolean;
      } => ({
        isEmpty: input.groupCount === 0,
        isFilteredWithKnownSessions:
          input.activeFilterMode !== 'all' && input.hasKnownSessions,
        isOnlyMasterMode: input.activeFilterMode === 'only-master',
        hasHiddenHostSessions: input.hostHiddenCount > 0,
      }))(input);
  return ((facts: {
        readonly isEmpty: boolean;
        readonly isFilteredWithKnownSessions: boolean;
        readonly isOnlyMasterMode: boolean;
        readonly hasHiddenHostSessions: boolean;
      }): SessionDrawerEmptyStateKind => decideRow(
          DRAWER_EMPTY_STATE_TABLE,
          (row) =>
            row.isEmpty === facts.isEmpty
            && (
              row.isFilteredWithKnownSessions === undefined
              || row.isFilteredWithKnownSessions === facts.isFilteredWithKnownSessions
            )
            && (
              row.isOnlyMasterMode === undefined
              || row.isOnlyMasterMode === facts.isOnlyMasterMode
            )
            && (
              row.hasHiddenHostSessions === undefined
              || row.hasHiddenHostSessions === facts.hasHiddenHostSessions
            ),
        ).kind)(stage0);
}
