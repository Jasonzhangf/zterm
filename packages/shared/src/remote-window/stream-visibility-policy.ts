import { decideRow } from '../fsm/table-engine';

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
    isFocused: null,
    isVisibleInPreview: null,
    isAtlas: null,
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
    isVisibleInPreview: null,
    isAtlas: null,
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
    isVisibleInPreview: null,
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
  return decideRow(
    STREAM_VISIBILITY_RULES,
    (row) =>
      row.appForeground === facts.appForeground
      && (row.isFocused === null || row.isFocused === facts.isFocused)
      && (row.isVisibleInPreview === null || row.isVisibleInPreview === facts.isVisibleInPreview)
      && (row.isAtlas === null || row.isAtlas === facts.isAtlas),
  ).decision;
}
