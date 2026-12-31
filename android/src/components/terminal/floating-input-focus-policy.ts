// @policy-table
import { decideWorkspaceOrdered } from '@zterm/shared/workspace/workspace-policy-wasm';

export type FloatingInputDockMode = 'closed' | 'window' | 'expanded' | 'orb';

export type ActiveInputDockOwner = 'floating' | 'workspace' | 'none';

export interface ActiveInputDockFacts {
  readonly floatingMode: FloatingInputDockMode;
  readonly floatingFocused: boolean;
  readonly hasFloatingDock: boolean;
  readonly hasWorkspaceDock: boolean;
  readonly workspaceBlocked: boolean;
  readonly shellOverlayBlocked: boolean;
}

export interface ActiveInputDockRule {
  readonly shellOverlayBlocked?: boolean;
  readonly floatingMode?: FloatingInputDockMode;
  readonly floatingFocused?: boolean;
  readonly hasFloatingDock?: boolean;
  readonly hasWorkspaceDock?: boolean;
  readonly workspaceBlocked?: boolean;
  readonly owner: ActiveInputDockOwner;
}

// Derived projection (canonical ontology: rust/crates/zterm-protocol/src/ontology_objects.rs)
export const FLOATING_INPUT_FOCUS_POLICY_OBJECTS = Object.freeze([
  { object: 'ActiveInputDock', idField: 'floatingMode', authorityStore: 'floating-input-focus-policy', derivedViews: 'WorkspaceControls', owner: 'floating_input_focus_policy', stateful: false },
  { object: 'FloatingInputFocus', idField: 'event', authorityStore: 'floating-input-focus-policy', derivedViews: 'App', owner: 'floating_input_focus_policy', stateful: false },
] as const);

// @table:decisions id=floating_input_focus_policy.active_input_dock_policy_table object=InputQueue module=floating-input-focus-policy
export const ACTIVE_INPUT_DOCK_POLICY_TABLE: readonly ActiveInputDockRule[] = Object.freeze([
  { shellOverlayBlocked: true, owner: 'none' },
  { floatingMode: 'expanded', hasFloatingDock: true, owner: 'floating' },
  { floatingMode: 'window', floatingFocused: true, hasFloatingDock: true, owner: 'floating' },
  { workspaceBlocked: false, hasWorkspaceDock: true, owner: 'workspace' },
  { owner: 'none' },
]);

export function decideActiveInputDockOwner(
  facts: ActiveInputDockFacts,
  table: readonly ActiveInputDockRule[] = ACTIVE_INPUT_DOCK_POLICY_TABLE,
): ActiveInputDockOwner {
  return decideWorkspaceOrdered(table, facts as unknown as Record<string, unknown>).owner;
}

export type FloatingInputFocusEvent =
  | 'open-floating'
  | 'expand'
  | 'interact-floating'
  | 'interact-workspace'
  | 'minimize-orb'
  | 'close'
  | 'switch-source';

export type FloatingFocusTransitionValue = 'true' | 'false' | 'keep';

export interface FloatingFocusTransitionRule {
  readonly event?: FloatingInputFocusEvent;
  readonly mode?: FloatingInputDockMode;
  readonly nextFocused: FloatingFocusTransitionValue;
}

// @table:decisions id=floating_input_focus_policy.floating_focus_transition_table object=InputQueue module=floating-input-focus-policy
export const FLOATING_FOCUS_TRANSITION_TABLE: readonly FloatingFocusTransitionRule[] = Object.freeze([
  { event: 'open-floating', nextFocused: 'true' },
  { event: 'expand', nextFocused: 'true' },
  { event: 'interact-floating', mode: 'window', nextFocused: 'true' },
  { event: 'interact-floating', mode: 'expanded', nextFocused: 'true' },
  { event: 'interact-floating', nextFocused: 'false' },
  { event: 'interact-workspace', mode: 'expanded', nextFocused: 'true' },
  { event: 'interact-workspace', nextFocused: 'false' },
  { event: 'minimize-orb', nextFocused: 'false' },
  { event: 'close', nextFocused: 'false' },
  { event: 'switch-source', mode: 'window', nextFocused: 'true' },
  { event: 'switch-source', mode: 'expanded', nextFocused: 'true' },
  { event: 'switch-source', nextFocused: 'false' },
  { nextFocused: 'keep' },
]);

export function reduceFloatingInputFocus(
  currentFocused: boolean,
  event: FloatingInputFocusEvent,
  mode: FloatingInputDockMode,
  table: readonly FloatingFocusTransitionRule[] = FLOATING_FOCUS_TRANSITION_TABLE,
): boolean {
  const row = decideWorkspaceOrdered(table, { event, mode });
  return { true: true, false: false, keep: currentFocused }[row.nextFocused];
}
