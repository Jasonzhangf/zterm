// @policy-table
import { evalNetworkWasm } from './zterm-network-wasm';

export type StreamVisibilityDeliveryMode = 'active' | 'preview-visible' | 'background-paused';

export interface StreamVisibilityPolicyDecision {
  readonly deliveryMode: StreamVisibilityDeliveryMode;
  readonly videoPaused: boolean;
  readonly maxFrameRateCap: number | null;
  readonly maxBitrateCapBps: number | null;
}

// @table:decisions object=StreamVisibilityPolicy module=zterm_shared
const STREAM_VISIBILITY_RULES = Object.freeze([
  {
    appForeground: false,
    isFocused: undefined,
    isVisibleInPreview: undefined,
    isAtlas: undefined,
    decision: {
      deliveryMode: 'background-paused' as const,
      videoPaused: true,
      maxFrameRateCap: 1,
      maxBitrateCapBps: 150_000,
    },
  },
  {
    appForeground: true,
    isFocused: true,
    isVisibleInPreview: undefined,
    isAtlas: undefined,
    decision: {
      deliveryMode: 'active' as const,
      videoPaused: false,
      maxFrameRateCap: null,
      maxBitrateCapBps: null,
    },
  },
  {
    appForeground: true,
    isFocused: false,
    isVisibleInPreview: undefined,
    isAtlas: true,
    decision: {
      deliveryMode: 'active' as const,
      videoPaused: false,
      maxFrameRateCap: null,
      maxBitrateCapBps: null,
    },
  },
  {
    appForeground: true,
    isFocused: false,
    isVisibleInPreview: true,
    isAtlas: false,
    decision: {
      deliveryMode: 'preview-visible' as const,
      videoPaused: false,
      maxFrameRateCap: 8,
      maxBitrateCapBps: 800_000,
    },
  },
  {
    appForeground: true,
    isFocused: false,
    isVisibleInPreview: false,
    isAtlas: false,
    decision: {
      deliveryMode: 'background-paused' as const,
      videoPaused: true,
      maxFrameRateCap: 1,
      maxBitrateCapBps: 150_000,
    },
  },
]);

export function resolveStreamVisibilityPolicy(facts: {
  appForeground: boolean;
  isFocused: boolean;
  isVisibleInPreview: boolean;
  isAtlas: boolean;
}): StreamVisibilityPolicyDecision {
  return evalNetworkWasm<{ table: typeof STREAM_VISIBILITY_RULES; input: typeof facts }, StreamVisibilityPolicyDecision>(
    'shared_remote_window_stream_visibility',
    { table: STREAM_VISIBILITY_RULES, input: facts },
  );
}
