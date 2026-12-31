// @policy-table
import { evalNetworkWasm } from './zterm-network-wasm';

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

export function resolveStageSideGutterLayout(params: {
  readonly stageWidth: number;
  readonly stageHeight: number;
  readonly contentRect: { readonly left: number; readonly width: number } | null;
  readonly pipActive?: boolean;
  readonly immersiveFullscreen?: boolean;
  readonly imeOpen?: boolean;
  readonly disableSideRails?: boolean;
  readonly controlsVisible?: boolean;
}): StageSideGutterLayout {
  return evalNetworkWasm<{ input: typeof params }, StageSideGutterLayout>(
    'shared_remote_window_stage_side_gutter',
    { input: params },
  );
}
