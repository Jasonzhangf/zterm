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

// @table:objects module=floating_live_mirror_policy
export const FLOATING_LIVE_MIRROR_POLICY_OBJECTS = Object.freeze([
  {
    object: 'FloatingMirrorRenderPolicy',
    idField: 'mode',
    authorityStore: 'floating-live-mirror-policy',
    derivedViews: 'FloatingLiveStreamMirror',
    owner: 'floating_live_mirror_policy',
    stateful: false,
  },
]);

// @table:decisions module=floating_live_mirror_policy object=FloatingMirrorRenderPolicy
export const FLOATING_MIRROR_RENDER_POLICY_TABLE: readonly FloatingMirrorRenderRow[] = Object.freeze([
  { mode: 'orb', hasDrawable: false, onActiveWorkspace: false, runRafBlit: false, showFallbackBanner: false, interactive: false },
  { mode: 'orb', hasDrawable: false, onActiveWorkspace: true, runRafBlit: false, showFallbackBanner: false, interactive: false },
  { mode: 'orb', hasDrawable: true, onActiveWorkspace: false, runRafBlit: false, showFallbackBanner: false, interactive: false },
  { mode: 'orb', hasDrawable: true, onActiveWorkspace: true, runRafBlit: false, showFallbackBanner: false, interactive: false },
  { mode: 'window', hasDrawable: true, onActiveWorkspace: true, runRafBlit: true, showFallbackBanner: false, interactive: true },
  { mode: 'window', hasDrawable: true, onActiveWorkspace: false, runRafBlit: true, showFallbackBanner: false, interactive: true },
  { mode: 'window', hasDrawable: false, onActiveWorkspace: true, runRafBlit: true, showFallbackBanner: false, interactive: true },
  { mode: 'window', hasDrawable: false, onActiveWorkspace: false, runRafBlit: false, showFallbackBanner: true, interactive: false },
  { mode: 'expanded', hasDrawable: true, onActiveWorkspace: true, runRafBlit: true, showFallbackBanner: false, interactive: true },
  { mode: 'expanded', hasDrawable: true, onActiveWorkspace: false, runRafBlit: true, showFallbackBanner: false, interactive: true },
  { mode: 'expanded', hasDrawable: false, onActiveWorkspace: true, runRafBlit: true, showFallbackBanner: false, interactive: true },
  { mode: 'expanded', hasDrawable: false, onActiveWorkspace: false, runRafBlit: false, showFallbackBanner: true, interactive: false },
]);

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
