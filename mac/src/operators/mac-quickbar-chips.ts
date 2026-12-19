import {
  bindTypedChips,
  chip,
  l0TableDecide,
  REMOTE_WINDOW_SHORTCUT_KEY_REPEAT_MS,
  REMOTE_WINDOW_SHORTCUT_TEXT_REPEAT_MS,
  type CompositeChip,
} from '@zterm/shared';

export type MacQuickBarShortcutBucket = 'single-row' | 'combo-row';
export type MacQuickBarShortcutKind = 'phrase' | 'combo' | 'single';
export type MacQuickBarDispatchKind = 'send-text' | 'send-key';

export interface MacQuickBarShortcutDescriptor {
  readonly id: string;
  readonly key: string;
  readonly code: string;
  readonly sequence?: string;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
}

// ---------------------------------------------------------------------------
// 1. Shortcut Classification, Row Placement & Repeat Dispatch Policy
// ---------------------------------------------------------------------------

export interface MacQuickBarShortcutRouteRow {
  readonly hasSequence: boolean;
  readonly hasModifier: boolean | undefined;
  readonly shortcutKind: MacQuickBarShortcutKind;
  readonly rowBucket: MacQuickBarShortcutBucket;
  readonly dispatchKind: MacQuickBarDispatchKind;
  readonly repeatIntervalMs: number;
}

// @table:decisions module=mac_quickbar_chips object=MacQuickBarShortcutRoutePolicy
export const MAC_QUICKBAR_SHORTCUT_ROUTE_TABLE: readonly MacQuickBarShortcutRouteRow[] = Object.freeze([
  {
    hasSequence: true,
    hasModifier: undefined,
    shortcutKind: 'phrase',
    rowBucket: 'combo-row',
    dispatchKind: 'send-text',
    repeatIntervalMs: REMOTE_WINDOW_SHORTCUT_TEXT_REPEAT_MS,
  },
  {
    hasSequence: false,
    hasModifier: true,
    shortcutKind: 'combo',
    rowBucket: 'combo-row',
    dispatchKind: 'send-key',
    repeatIntervalMs: REMOTE_WINDOW_SHORTCUT_KEY_REPEAT_MS,
  },
  {
    hasSequence: false,
    hasModifier: false,
    shortcutKind: 'single',
    rowBucket: 'single-row',
    dispatchKind: 'send-key',
    repeatIntervalMs: REMOTE_WINDOW_SHORTCUT_KEY_REPEAT_MS,
  },
]);

export interface MacQuickBarShortcutRouteOutput {
  readonly shortcutKind: MacQuickBarShortcutKind;
  readonly rowBucket: MacQuickBarShortcutBucket;
  readonly dispatchKind: MacQuickBarDispatchKind;
  readonly repeatIntervalMs: number;
}

interface ClassifiedMacQuickBarShortcutFacts {
  readonly hasSequence: boolean;
  readonly hasModifier: boolean;
}

export const MAC_QUICKBAR_SHORTCUT_ROUTE_CHIPS: CompositeChip<
  readonly MacQuickBarShortcutRouteRow[],
  MacQuickBarShortcutDescriptor,
  MacQuickBarShortcutRouteOutput
> = bindTypedChips(
  'mac_quickbar.shortcut_route.chips',
  'quickbar_shortcut_descriptor',
  'quickbar_shortcut_route_plan',
  [
    chip<readonly MacQuickBarShortcutRouteRow[], MacQuickBarShortcutDescriptor, ClassifiedMacQuickBarShortcutFacts>(
      'classify_quickbar_shortcut_facts',
      'quickbar_shortcut_descriptor',
      'classified_quickbar_shortcut_facts',
      'Pure',
      (_table, sc) => ({
        hasSequence: Boolean(sc.sequence),
        hasModifier: Boolean(sc.ctrlKey || sc.metaKey || sc.altKey || sc.shiftKey),
      }),
    ),
    chip<readonly MacQuickBarShortcutRouteRow[], ClassifiedMacQuickBarShortcutFacts, MacQuickBarShortcutRouteOutput>(
      'decide_quickbar_shortcut_route',
      'classified_quickbar_shortcut_facts',
      'quickbar_shortcut_route_plan',
      'Pure',
      (table, facts) => {
        const row = l0TableDecide(table, {
          hasSequence: facts.hasSequence,
          hasModifier: facts.hasModifier,
        });
        return {
          shortcutKind: row.shortcutKind,
          rowBucket: row.rowBucket,
          dispatchKind: row.dispatchKind,
          repeatIntervalMs: row.repeatIntervalMs,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Shortcut Click / Repeat Action & Mic Badge Policy
// ---------------------------------------------------------------------------

export type MacQuickBarClickAction =
  | 'ignore-disabled'
  | 'consume-long-press'
  | 'stop-repeat'
  | 'fire-shortcut';

export interface MacQuickBarButtonActionRow {
  readonly keysEnabled: boolean;
  readonly longPressTriggered: boolean | undefined;
  readonly isRepeating: boolean | undefined;
  readonly action: MacQuickBarClickAction;
}

// @table:decisions module=mac_quickbar_chips object=MacQuickBarButtonActionPolicy
export const MAC_QUICKBAR_BUTTON_ACTION_TABLE: readonly MacQuickBarButtonActionRow[] = Object.freeze([
  { keysEnabled: false, longPressTriggered: undefined, isRepeating: undefined, action: 'ignore-disabled' },
  { keysEnabled: true, longPressTriggered: true, isRepeating: undefined, action: 'consume-long-press' },
  { keysEnabled: true, longPressTriggered: false, isRepeating: true, action: 'stop-repeat' },
  { keysEnabled: true, longPressTriggered: false, isRepeating: false, action: 'fire-shortcut' },
]);

export interface MacQuickBarButtonActionInput {
  readonly keysEnabled: boolean;
  readonly longPressTriggered: boolean;
  readonly isRepeating: boolean;
}

export interface MacQuickBarButtonActionOutput {
  readonly action: MacQuickBarClickAction;
  readonly clearsLongPressFlag: boolean;
}

export const MAC_QUICKBAR_BUTTON_ACTION_CHIPS: CompositeChip<
  readonly MacQuickBarButtonActionRow[],
  MacQuickBarButtonActionInput,
  MacQuickBarButtonActionOutput
> = bindTypedChips(
  'mac_quickbar.button_action.chips',
  'quickbar_button_action_input',
  'quickbar_button_action_output',
  [
    chip<readonly MacQuickBarButtonActionRow[], MacQuickBarButtonActionInput, MacQuickBarButtonActionRow>(
      'decide_quickbar_button_action_row',
      'quickbar_button_action_input',
      'quickbar_button_action_row',
      'Pure',
      (table, input) => l0TableDecide(table, {
        keysEnabled: input.keysEnabled,
        longPressTriggered: input.longPressTriggered,
        isRepeating: input.isRepeating,
      }),
    ),
    chip<readonly MacQuickBarButtonActionRow[], MacQuickBarButtonActionRow, MacQuickBarButtonActionOutput>(
      'project_quickbar_button_action',
      'quickbar_button_action_row',
      'quickbar_button_action_output',
      'Pure',
      (_table, row) => ({
        action: row.action,
        clearsLongPressFlag: row.action === 'consume-long-press',
      }),
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. Drag Move / Commit Policy
// ---------------------------------------------------------------------------

export type MacQuickBarDragPhase = 'move' | 'up';
export type MacQuickBarDragOutcome =
  | 'ignore'
  | 'noop'
  | 'update-offset'
  | 'commit-offset-and-suppress-click';

export interface MacQuickBarDragRow {
  readonly phase: MacQuickBarDragPhase;
  readonly pointerMatches: boolean;
  readonly movedAfterEval: boolean | undefined;
  readonly outcome: MacQuickBarDragOutcome;
}

// @table:decisions module=mac_quickbar_chips object=MacQuickBarDragCommitPolicy
export const MAC_QUICKBAR_DRAG_TABLE: readonly MacQuickBarDragRow[] = Object.freeze([
  { phase: 'move', pointerMatches: false, movedAfterEval: undefined, outcome: 'ignore' },
  { phase: 'move', pointerMatches: true, movedAfterEval: false, outcome: 'noop' },
  { phase: 'move', pointerMatches: true, movedAfterEval: true, outcome: 'update-offset' },
  { phase: 'up', pointerMatches: false, movedAfterEval: undefined, outcome: 'ignore' },
  { phase: 'up', pointerMatches: true, movedAfterEval: false, outcome: 'noop' },
  { phase: 'up', pointerMatches: true, movedAfterEval: true, outcome: 'commit-offset-and-suppress-click' },
]);

export interface MacQuickBarDragColdPolicy {
  readonly rules: readonly MacQuickBarDragRow[];
  readonly dragThresholdPx: number;
}

export const DEFAULT_MAC_QUICKBAR_DRAG_POLICY: MacQuickBarDragColdPolicy = Object.freeze({
  rules: MAC_QUICKBAR_DRAG_TABLE,
  dragThresholdPx: 6,
});

export interface MacQuickBarDragInput {
  readonly phase: MacQuickBarDragPhase;
  readonly pointerMatches: boolean;
  readonly alreadyMoved: boolean;
  readonly dx: number;
  readonly dy: number;
  readonly originX: number;
  readonly originY: number;
}

export interface MacQuickBarDragOutput {
  readonly outcome: MacQuickBarDragOutcome;
  readonly moved: boolean;
  readonly nextOffset: { readonly x: number; readonly y: number } | null;
}

interface ClassifiedMacQuickBarDragFacts {
  readonly phase: MacQuickBarDragPhase;
  readonly pointerMatches: boolean;
  readonly movedAfterEval: boolean;
  readonly nextOffset: { readonly x: number; readonly y: number };
}

export const MAC_QUICKBAR_DRAG_CHIPS: CompositeChip<
  MacQuickBarDragColdPolicy,
  MacQuickBarDragInput,
  MacQuickBarDragOutput
> = bindTypedChips(
  'mac_quickbar.drag_commit.chips',
  'quickbar_drag_input',
  'quickbar_drag_output',
  [
    chip<MacQuickBarDragColdPolicy, MacQuickBarDragInput, ClassifiedMacQuickBarDragFacts>(
      'classify_quickbar_drag_facts',
      'quickbar_drag_input',
      'classified_quickbar_drag_facts',
      'Pure',
      (policy, input) => {
        const crossedThreshold = Math.hypot(input.dx, input.dy) >= policy.dragThresholdPx;
        const movedAfterEval = input.phase === 'move'
          ? input.alreadyMoved || crossedThreshold
          : input.alreadyMoved;
        return {
          phase: input.phase,
          pointerMatches: input.pointerMatches,
          movedAfterEval,
          nextOffset: {
            x: Math.round(input.originX + input.dx),
            y: Math.round(input.originY + input.dy),
          },
        };
      },
    ),
    chip<MacQuickBarDragColdPolicy, ClassifiedMacQuickBarDragFacts, MacQuickBarDragOutput>(
      'decide_quickbar_drag_outcome',
      'classified_quickbar_drag_facts',
      'quickbar_drag_output',
      'Pure',
      (policy, facts) => {
        const row = l0TableDecide(policy.rules, {
          phase: facts.phase,
          pointerMatches: facts.pointerMatches,
          movedAfterEval: facts.movedAfterEval,
        });
        const emitsOffset = row.outcome === 'update-offset' || row.outcome === 'commit-offset-and-suppress-click';
        return {
          outcome: row.outcome,
          moved: facts.movedAfterEval,
          nextOffset: emitsOffset ? facts.nextOffset : null,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// Pure helpers shared by MacFloatingQuickBar
// ---------------------------------------------------------------------------

export function keyToDomCode(rawKey: string): string {
  if (rawKey === ' ') return 'Space';
  const trimmed = rawKey.trim();
  if (/^[a-zA-Z]$/.test(trimmed)) return `Key${trimmed.toUpperCase()}`;
  if (/^[0-9]$/.test(trimmed)) return `Digit${trimmed}`;
  return trimmed;
}

export function formatShortcutDraftLabel(draft: {
  readonly draftLabel: string;
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly metaKey: boolean;
}): string {
  return draft.draftLabel.trim()
    || `${draft.ctrlKey ? '⌃' : ''}${draft.altKey ? '⌥' : ''}${draft.shiftKey ? '⇧' : ''}${draft.metaKey ? '⌘' : ''}${draft.key.toUpperCase()}`;
}

export function resolveQuickBarMicBadge(micPending: boolean, micActive: boolean): string | null {
  if (micPending) return '…';
  if (micActive) return '开';
  return null;
}
