import { evalNetworkWasm } from './zterm-network-wasm';

export interface StageSideGutterPolicyRow {
  readonly blocked: boolean;
  readonly hasSideRoom: boolean | undefined;
  readonly mode: 'corner-dock' | 'side-rails';
}

// @table:decisions object=ViewportZoomPan module=zterm_shared
export const STAGE_SIDE_GUTTER_RULES: readonly StageSideGutterPolicyRow[] = Object.freeze([
  { blocked: true, hasSideRoom: undefined, mode: 'corner-dock' },
  { blocked: false, hasSideRoom: false, mode: 'corner-dock' },
  { blocked: false, hasSideRoom: true, mode: 'side-rails' },
]);

export const STAGE_SIDE_GUTTER_MIN_PX = 76;
export const STAGE_SIDE_GUTTER_MIN_HEIGHT_PX = 280;
export const STAGE_SIDE_GUTTER_MARGIN_PX = 12;
export const STAGE_SIDE_GUTTER_MIN_RAIL_WIDTH_PX = 64;
export const STAGE_SIDE_GUTTER_MAX_RAIL_WIDTH_PX = 112;

export interface StageSideGutterLayout {
  readonly mode: 'corner-dock' | 'side-rails';
  readonly leftGutterPx: number;
  readonly rightGutterPx: number;
  readonly leftRailWidth: number;
  readonly rightRailWidth: number;
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export function resolveStageSideGutterLayout(params: {
  readonly stageWidth: number;
  readonly stageHeight: number;
  readonly contentRect: { readonly left: number; readonly width: number } | null;
  readonly pipActive?: boolean;
  readonly immersiveFullscreen?: boolean;
  readonly controlsVisible?: boolean;
}): StageSideGutterLayout {
  return evalNetworkWasm<{ table: typeof STAGE_SIDE_GUTTER_RULES; input: typeof params }, StageSideGutterLayout>(
    'shared_remote_window_stage_side_gutter',
    { table: STAGE_SIDE_GUTTER_RULES, input: params },
  );
}
