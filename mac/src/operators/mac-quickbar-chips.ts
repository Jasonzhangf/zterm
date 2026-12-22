import { REMOTE_WINDOW_SHORTCUT_KEY_REPEAT_MS, REMOTE_WINDOW_SHORTCUT_TEXT_REPEAT_MS } from '@zterm/shared';

import { evalNetworkWasm } from '@zterm/shared';

interface WasmMacChip<TTable, TInput, TOutput> {
  run(table: TTable, input: TInput): TOutput;
}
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

export const MAC_QUICKBAR_SHORTCUT_ROUTE_CHIPS: WasmMacChip<
  readonly MacQuickBarShortcutRouteRow[],
  MacQuickBarShortcutDescriptor,
  MacQuickBarShortcutRouteOutput
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacQuickBarShortcutRouteRow[]; input: MacQuickBarShortcutDescriptor }, MacQuickBarShortcutRouteOutput>('mac_mac_quickbar_shortcut_route', { table, input });
    },
  };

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

export const MAC_QUICKBAR_BUTTON_ACTION_CHIPS: WasmMacChip<
  readonly MacQuickBarButtonActionRow[],
  MacQuickBarButtonActionInput,
  MacQuickBarButtonActionOutput
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: readonly MacQuickBarButtonActionRow[]; input: MacQuickBarButtonActionInput }, MacQuickBarButtonActionOutput>('mac_mac_quickbar_button_action', { table, input });
    },
  };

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

export const MAC_QUICKBAR_DRAG_CHIPS: WasmMacChip<
  MacQuickBarDragColdPolicy,
  MacQuickBarDragInput,
  MacQuickBarDragOutput
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: MacQuickBarDragColdPolicy; input: MacQuickBarDragInput }, MacQuickBarDragOutput>('mac_mac_quickbar_drag_commit', { table, input });
    },
  };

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
