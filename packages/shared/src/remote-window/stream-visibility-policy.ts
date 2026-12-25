// @policy-table
import { evalNetworkWasm } from './zterm-network-wasm';

export type StreamVisibilityDeliveryMode = 'active' | 'preview-visible' | 'background-paused';

export interface StreamVisibilityPolicyDecision {
  readonly deliveryMode: StreamVisibilityDeliveryMode;
  readonly videoPaused: boolean;
  readonly maxFrameRateCap: number | null;
  readonly maxBitrateCapBps: number | null;
}

export function resolveStreamVisibilityPolicy(facts: {
  appForeground: boolean;
  isFocused: boolean;
  isVisibleInPreview: boolean;
  isAtlas: boolean;
}): StreamVisibilityPolicyDecision {
  return evalNetworkWasm<{ input: typeof facts }, StreamVisibilityPolicyDecision>(
    'shared_remote_window_stream_visibility',
    { input: facts },
  );
}
