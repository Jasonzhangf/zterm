/**
 * Unified zero-IO FSM operator barrel for zterm (shared across Mac, Android, CLI).
 *
 * Every domain object in this barrel exposes the 4-piece contract:
 * 1. enabled<Object>Operations(memory, ctx) -> EnabledOp<Op>[]
 * 2. evaluate<Object>Transition(memory, event, ctx) -> TransitionPlan | Refusal
 * 3. apply<Object>Event(memory, event, ctx) -> deterministic immutable state fold
 * 4. isFsmOpEnabled(ops, op) helper for UI & runtime gate consumers
 */

export * from './table-engine';
export * from '../remote-window/network-route-fsm';
export * from './remote-window-stream-fsm';
export * from './app-update-ota-fsm';
export * from './file-transfer-fsm';
export * from './client-transport-mux-fsm';
export * from './terminal-follow-scroll-fsm';
export * from './network-transport-plane-fsm';
export * from './video-render-pipeline-fsm';
export * from './workspace-ui-shell-fsm';
export * from './viewport-zoom-pan-fsm';
export * from './app-page-navigation-fsm';
export * from './ui-projection-tables';

export interface FsmEnabledOp<TOp extends string = string> {
  op: TOp;
  enabled: boolean;
  reason?: string;
}

export function isFsmOpEnabled<TOp extends string>(
  ops: readonly FsmEnabledOp<TOp>[] | undefined | null,
  op: TOp,
): boolean {
  if (!ops) return false;
  return ops.some((entry) => entry.op === op && entry.enabled);
}
