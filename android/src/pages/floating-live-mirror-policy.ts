import { FLOATING_LIVE_MIRROR_POLICY_OBJECTS, FLOATING_MIRROR_RENDER_POLICY_TABLE } from './floating-live-mirror-policy.tables.generated';
// @policy-table
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';

export type FloatingMirrorMode = 'window' | 'expanded' | 'orb';

export interface FloatingMirrorRenderFacts {
  readonly mode: FloatingMirrorMode;
  readonly hasDrawable: boolean;
  readonly onActiveWorkspace: boolean;
}

export interface FloatingMirrorRenderRow extends FloatingMirrorRenderFacts {
  readonly runRafBlit: boolean;
  readonly showFallbackBanner: boolean;
  readonly interactive: boolean;
}



export function decideFloatingMirrorRender(
  facts: FloatingMirrorRenderFacts,
  table: readonly FloatingMirrorRenderRow[] = FLOATING_MIRROR_RENDER_POLICY_TABLE,
): FloatingMirrorRenderRow {
  return decideWorkspaceExact(table, {
    mode: facts.mode,
    hasDrawable: Boolean(facts.hasDrawable),
    onActiveWorkspace: Boolean(facts.onActiveWorkspace),
  });
}

export { FLOATING_LIVE_MIRROR_POLICY_OBJECTS, FLOATING_MIRROR_RENDER_POLICY_TABLE };
