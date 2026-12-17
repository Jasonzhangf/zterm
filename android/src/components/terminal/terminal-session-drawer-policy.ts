import { bindTypedChips, chip, decideRow, type CompositeChip } from '@zterm/shared';

export type SessionDrawerFocusRestoreAction = 'ignore-focus-already-outside' | 'focus-return-target-with-blur-fallback' | 'blur-active-drawer-element';
export interface SessionDrawerFocusRestoreRow { readonly isActiveInsideDrawer: boolean; readonly isReturnTargetRestorable: boolean | undefined; readonly action: SessionDrawerFocusRestoreAction; }

// @table:decisions module=terminal_session_drawer_policy object=SessionDrawerFocusRestorePolicy
export const DRAWER_FOCUS_RESTORE_TABLE: readonly SessionDrawerFocusRestoreRow[] = Object.freeze([
  { isActiveInsideDrawer: false, isReturnTargetRestorable: undefined, action: 'ignore-focus-already-outside' },
  { isActiveInsideDrawer: true, isReturnTargetRestorable: true, action: 'focus-return-target-with-blur-fallback' },
  { isActiveInsideDrawer: true, isReturnTargetRestorable: false, action: 'blur-active-drawer-element' },
]);

export interface SessionDrawerFocusRestoreInput {
  readonly isActiveInsideDrawer: boolean;
  readonly returnTargetConnected: boolean;
  readonly returnTargetInsideDrawer: boolean;
  readonly returnTargetInertOrHidden: boolean;
}

export const DRAWER_FOCUS_RESTORE_CHIPS: CompositeChip<readonly SessionDrawerFocusRestoreRow[], SessionDrawerFocusRestoreInput, SessionDrawerFocusRestoreAction> =
  bindTypedChips('session_drawer.focus_restore.chips', 'drawer_focus_facts', 'drawer_focus_action', [
    chip('classify_drawer_focus', 'drawer_focus_facts', 'classified_drawer_focus', 'Pure',
      (_t: readonly SessionDrawerFocusRestoreRow[], input: SessionDrawerFocusRestoreInput) => ({
        isActiveInsideDrawer: input.isActiveInsideDrawer,
        isReturnTargetRestorable: input.returnTargetConnected && !input.returnTargetInsideDrawer && !input.returnTargetInertOrHidden,
      })),
    chip('decide_drawer_focus', 'classified_drawer_focus', 'drawer_focus_action', 'Pure',
      (table: readonly SessionDrawerFocusRestoreRow[], f: { isActiveInsideDrawer: boolean; isReturnTargetRestorable: boolean }): SessionDrawerFocusRestoreAction =>
        decideRow(table, (r) => r.isActiveInsideDrawer === f.isActiveInsideDrawer && (r.isReturnTargetRestorable === undefined || r.isReturnTargetRestorable === f.isReturnTargetRestorable)).action),
  ]);

export const decideDrawerFocusRestorePlan = (
  input: SessionDrawerFocusRestoreInput,
  table: readonly SessionDrawerFocusRestoreRow[] = DRAWER_FOCUS_RESTORE_TABLE,
): SessionDrawerFocusRestoreAction => DRAWER_FOCUS_RESTORE_CHIPS.run(table, input);

export type SessionDrawerSwipeCloseAction = 'abort-host-rail-target' | 'ignore-missing-touch-points' | 'ignore-insufficient-or-vertical-swipe' | 'ignore-vertical-tolerance-exceeded' | 'commit-swipe-close';
export interface SessionDrawerSwipeCloseRow {
  readonly onHostRail: boolean;
  readonly hasTouchPoints: boolean | undefined;
  readonly passesHorizontalThreshold: boolean | undefined;
  readonly exceedsVerticalTolerance: boolean | undefined;
  readonly action: SessionDrawerSwipeCloseAction;
}

// @table:decisions module=terminal_session_drawer_policy object=SessionDrawerSwipeClosePolicy
export const DRAWER_SWIPE_CLOSE_TABLE: readonly SessionDrawerSwipeCloseRow[] = Object.freeze([
  { onHostRail: true, hasTouchPoints: undefined, passesHorizontalThreshold: undefined, exceedsVerticalTolerance: undefined, action: 'abort-host-rail-target' },
  { onHostRail: false, hasTouchPoints: false, passesHorizontalThreshold: undefined, exceedsVerticalTolerance: undefined, action: 'ignore-missing-touch-points' },
  { onHostRail: false, hasTouchPoints: true, passesHorizontalThreshold: false, exceedsVerticalTolerance: undefined, action: 'ignore-insufficient-or-vertical-swipe' },
  { onHostRail: false, hasTouchPoints: true, passesHorizontalThreshold: true, exceedsVerticalTolerance: true, action: 'ignore-vertical-tolerance-exceeded' },
  { onHostRail: false, hasTouchPoints: true, passesHorizontalThreshold: true, exceedsVerticalTolerance: false, action: 'commit-swipe-close' },
]);

export interface SessionDrawerSwipeCloseInput {
  readonly onHostRail: boolean;
  readonly start: { readonly x: number; readonly y: number } | null;
  readonly current: { readonly x: number; readonly y: number } | null;
  readonly enforceVerticalTolerance: boolean;
  readonly swipeCloseThresholdPx: number;
  readonly verticalTolerancePx: number;
}

export const DRAWER_SWIPE_CLOSE_CHIPS: CompositeChip<readonly SessionDrawerSwipeCloseRow[], SessionDrawerSwipeCloseInput, SessionDrawerSwipeCloseAction> =
  bindTypedChips('session_drawer.swipe_close.chips', 'drawer_swipe_facts', 'drawer_swipe_action', [
    chip('classify_drawer_swipe', 'drawer_swipe_facts', 'classified_drawer_swipe', 'Pure',
      (_t: readonly SessionDrawerSwipeCloseRow[], input: SessionDrawerSwipeCloseInput) => {
        const hasTouchPoints = Boolean(input.start && input.current);
        const dx = hasTouchPoints ? input.current!.x - input.start!.x : 0;
        const dy = hasTouchPoints ? input.current!.y - input.start!.y : 0;
        return {
          onHostRail: input.onHostRail,
          hasTouchPoints,
          passesHorizontalThreshold: hasTouchPoints && dx <= -input.swipeCloseThresholdPx && Math.abs(dx) > Math.abs(dy),
          exceedsVerticalTolerance: input.enforceVerticalTolerance && Math.abs(dy) > input.verticalTolerancePx,
        };
      }),
    chip('decide_drawer_swipe', 'classified_drawer_swipe', 'drawer_swipe_action', 'Pure',
      (table: readonly SessionDrawerSwipeCloseRow[], f: { onHostRail: boolean; hasTouchPoints: boolean; passesHorizontalThreshold: boolean; exceedsVerticalTolerance: boolean }): SessionDrawerSwipeCloseAction =>
        decideRow(table, (r) =>
          r.onHostRail === f.onHostRail
          && (r.hasTouchPoints === undefined || r.hasTouchPoints === f.hasTouchPoints)
          && (r.passesHorizontalThreshold === undefined || r.passesHorizontalThreshold === f.passesHorizontalThreshold)
          && (r.exceedsVerticalTolerance === undefined || r.exceedsVerticalTolerance === f.exceedsVerticalTolerance)).action),
  ]);

export const decideDrawerSwipeCloseGesture = (
  input: SessionDrawerSwipeCloseInput,
  table: readonly SessionDrawerSwipeCloseRow[] = DRAWER_SWIPE_CLOSE_TABLE,
): SessionDrawerSwipeCloseAction => DRAWER_SWIPE_CLOSE_CHIPS.run(table, input);

export type SessionDrawerFolderToggleMode = 'toggle-master-collapse-set' | 'toggle-single-expanded-cwd';
export interface SessionDrawerFolderRow { readonly isOnlyMasterMode: boolean; readonly isFolderExpanded: boolean; readonly toggleMode: SessionDrawerFolderToggleMode; }

// @table:decisions module=terminal_session_drawer_policy object=SessionDrawerFolderRowProjection
export const DRAWER_FOLDER_ROW_PROJECTION_TABLE: readonly SessionDrawerFolderRow[] = Object.freeze([
  { isOnlyMasterMode: true, isFolderExpanded: true, toggleMode: 'toggle-master-collapse-set' },
  { isOnlyMasterMode: true, isFolderExpanded: false, toggleMode: 'toggle-master-collapse-set' },
  { isOnlyMasterMode: false, isFolderExpanded: true, toggleMode: 'toggle-single-expanded-cwd' },
  { isOnlyMasterMode: false, isFolderExpanded: false, toggleMode: 'toggle-single-expanded-cwd' },
]);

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

export const DRAWER_FOLDER_ROW_PROJECTION_CHIPS: CompositeChip<readonly SessionDrawerFolderRow[], SessionDrawerFolderProjectionInput, SessionDrawerFolderProjectionOutput> =
  bindTypedChips('session_drawer.folder_projection.chips', 'drawer_folder_facts', 'drawer_folder_projection', [
    chip('classify_drawer_folder', 'drawer_folder_facts', 'classified_drawer_folder', 'Pure',
      (_t: readonly SessionDrawerFolderRow[], input: SessionDrawerFolderProjectionInput) => {
        const isOnlyMasterMode = input.activeFilterMode === 'only-master';
        return {
          isOnlyMasterMode,
          isFolderExpanded: isOnlyMasterMode ? !input.isCollapsedInMasterSet : input.expandedFolderCwd === input.folderCwd,
          othersExpanded: isOnlyMasterMode && input.isOthersExpandedInMasterSet,
          primaryItemCount: input.primaryItemCount,
          otherItemCount: input.otherItemCount,
          unclassifiedItemCount: input.unclassifiedItemCount,
        };
      }),
    chip('decide_drawer_folder', 'classified_drawer_folder', 'drawer_folder_projection', 'Pure',
      (table: readonly SessionDrawerFolderRow[], f: { isOnlyMasterMode: boolean; isFolderExpanded: boolean; othersExpanded: boolean; primaryItemCount: number; otherItemCount: number; unclassifiedItemCount: number }): SessionDrawerFolderProjectionOutput => {
        const row = decideRow(table, (c) => c.isOnlyMasterMode === f.isOnlyMasterMode && c.isFolderExpanded === f.isFolderExpanded);
        return {
          isFolderExpanded: f.isFolderExpanded,
          othersExpanded: f.othersExpanded,
          showExpandOthersButton: f.isOnlyMasterMode && f.otherItemCount > 0,
          showNoMasterBanner: f.isFolderExpanded && f.isOnlyMasterMode && f.primaryItemCount === 0,
          totalFolderCount: f.primaryItemCount + f.unclassifiedItemCount + f.otherItemCount,
          toggleMode: row.toggleMode,
        };
      }),
  ]);

export const decideDrawerFolderRowProjection = (
  input: SessionDrawerFolderProjectionInput,
  table: readonly SessionDrawerFolderRow[] = DRAWER_FOLDER_ROW_PROJECTION_TABLE,
): SessionDrawerFolderProjectionOutput => DRAWER_FOLDER_ROW_PROJECTION_CHIPS.run(table, input);

export type SessionDrawerEmptyStateKind = 'none-has-groups' | 'empty-filter-only-master' | 'empty-filter-worker-hidden' | 'empty-all-sessions-hidden' | 'empty-host-no-active-sessions';
export interface SessionDrawerEmptyStateRow {
  readonly isEmpty: boolean;
  readonly isFilteredWithKnownSessions: boolean | undefined;
  readonly isOnlyMasterMode: boolean | undefined;
  readonly hasHiddenHostSessions: boolean | undefined;
  readonly kind: SessionDrawerEmptyStateKind;
}

// @table:decisions module=terminal_session_drawer_policy object=SessionDrawerEmptyStatePolicy
export const DRAWER_EMPTY_STATE_TABLE: readonly SessionDrawerEmptyStateRow[] = Object.freeze([
  { isEmpty: false, isFilteredWithKnownSessions: undefined, isOnlyMasterMode: undefined, hasHiddenHostSessions: undefined, kind: 'none-has-groups' },
  { isEmpty: true, isFilteredWithKnownSessions: true, isOnlyMasterMode: true, hasHiddenHostSessions: undefined, kind: 'empty-filter-only-master' },
  { isEmpty: true, isFilteredWithKnownSessions: true, isOnlyMasterMode: false, hasHiddenHostSessions: undefined, kind: 'empty-filter-worker-hidden' },
  { isEmpty: true, isFilteredWithKnownSessions: false, isOnlyMasterMode: undefined, hasHiddenHostSessions: true, kind: 'empty-all-sessions-hidden' },
  { isEmpty: true, isFilteredWithKnownSessions: false, isOnlyMasterMode: undefined, hasHiddenHostSessions: false, kind: 'empty-host-no-active-sessions' },
]);

export interface SessionDrawerEmptyStateInput {
  readonly groupCount: number;
  readonly activeFilterMode: string;
  readonly hasKnownSessions: boolean;
  readonly hostHiddenCount: number;
}

export const DRAWER_EMPTY_STATE_CHIPS: CompositeChip<readonly SessionDrawerEmptyStateRow[], SessionDrawerEmptyStateInput, SessionDrawerEmptyStateKind> =
  bindTypedChips('session_drawer.empty_state.chips', 'drawer_empty_facts', 'drawer_empty_kind', [
    chip('classify_drawer_empty', 'drawer_empty_facts', 'classified_drawer_empty', 'Pure',
      (_t: readonly SessionDrawerEmptyStateRow[], input: SessionDrawerEmptyStateInput) => ({
        isEmpty: input.groupCount === 0,
        isFilteredWithKnownSessions: input.activeFilterMode !== 'all' && input.hasKnownSessions,
        isOnlyMasterMode: input.activeFilterMode === 'only-master',
        hasHiddenHostSessions: input.hostHiddenCount > 0,
      })),
    chip('decide_drawer_empty', 'classified_drawer_empty', 'drawer_empty_kind', 'Pure',
      (table: readonly SessionDrawerEmptyStateRow[], f: { isEmpty: boolean; isFilteredWithKnownSessions: boolean; isOnlyMasterMode: boolean; hasHiddenHostSessions: boolean }): SessionDrawerEmptyStateKind =>
        decideRow(table, (r) =>
          r.isEmpty === f.isEmpty
          && (r.isFilteredWithKnownSessions === undefined || r.isFilteredWithKnownSessions === f.isFilteredWithKnownSessions)
          && (r.isOnlyMasterMode === undefined || r.isOnlyMasterMode === f.isOnlyMasterMode)
          && (r.hasHiddenHostSessions === undefined || r.hasHiddenHostSessions === f.hasHiddenHostSessions)).kind),
  ]);

export const decideDrawerEmptyStateProjection = (
  input: SessionDrawerEmptyStateInput,
  table: readonly SessionDrawerEmptyStateRow[] = DRAWER_EMPTY_STATE_TABLE,
): SessionDrawerEmptyStateKind => DRAWER_EMPTY_STATE_CHIPS.run(table, input);
