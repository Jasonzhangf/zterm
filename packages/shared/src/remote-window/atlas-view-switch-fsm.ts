import { ATLAS_FRAME_COMMIT_GATE_TABLE } from './atlas-view-switch-fsm.tables.generated';
// @policy-table
import { evalV3ChipCold, makeV3Chip } from '../chips/v3-chip-wasm.js';
import { evalNetworkWasm } from './zterm-network-wasm';
import type { RemoteWindowCanvasLayoutV1, RemoteWindowTiledLayout } from '../connection/remote-window-protocol';

/**
 * Pure zero-IO declarative FSM + decision tables for Unified Stage Atlas streaming.
 * Wave A4: geometry, packing, projection, and commit-gate decisions delegate to
 * zero-import `v3` WASM op `48` (`atlas_view_eval`).
 */

export type AtlasViewState =
  | 'Unbound'
  | 'CroppedAppView'
  | 'ReauthorizingPrimary'
  | 'AwaitingSlotSwap'
  | 'FullAtlasGridView';

export interface AtlasRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface AtlasNormCropRect {
  nx: number;
  ny: number;
  nw: number;
  nh: number;
}

export interface AtlasViewMemory {
  state: AtlasViewState;
  layoutRev: number;
  pendingLayoutRev: number | null;
  activeTargetId: string | null;
  pendingTargetId: string | null;
  atlasLayout: RemoteWindowTiledLayout | null;
  inputProjectionPaused: boolean;
}

export type AtlasViewEvent =
  | { type: 'STREAM_STARTED'; layout: RemoteWindowTiledLayout | null; layoutRev: number; activeTargetId: string | null }
  | { type: 'SELECT_APP'; targetId: string }
  | { type: 'SELECT_MULTI_APP' }
  | { type: 'ATLAS_EXPANDING'; nextLayoutRev: number }
  | { type: 'ATLAS_LAYOUT_COMMITTED'; layout: RemoteWindowTiledLayout; layoutRev: number }
  | { type: 'SWAP_TIMEOUT_OR_ERROR' }
  | { type: 'STREAM_STOPPED' };

export type AtlasViewAction =
  | { kind: 'local-crop-switch'; targetId: string }
  | { kind: 'request-slot-swap'; targetId: string }
  | { kind: 'hold-primary-frame'; nextLayoutRev: number }
  | { kind: 'commit-layout-crop'; layoutRev: number; targetId: string | null }
  | { kind: 'clear-crop-grid' };

export interface NearSquareGridSpec {
  readonly count: number;
  readonly cols: number;
  readonly rows: number;
}

export const MULTI_WINDOW_SQUARE_PACK_TABLE: readonly NearSquareGridSpec[] = [
  { count: 1, cols: 1, rows: 1 },
  { count: 2, cols: 2, rows: 1 },
  { count: 3, cols: 2, rows: 2 },
  { count: 4, cols: 2, rows: 2 },
  { count: 5, cols: 3, rows: 2 },
  { count: 6, cols: 3, rows: 2 },
] as const;

const evalAtlasViewChip = makeV3Chip<
  Record<string, unknown>,
  Record<string, unknown>
>('atlas_view_eval');

export function resolveNearSquareGrid(
  windowCount: number,
  cellW = 10,
  cellH = 12,
): { cols: number; rows: number } {
  return evalAtlasViewChip({
    op: 'near-square-grid',
    windowCount,
    cellW,
    cellH,
  }) as { cols: number; rows: number };
}

function getSlotTargetId(slot: { readonly targetId: string }): string {
  return slot.targetId;
}

export function isTargetInAtlasLayout(
  layout: RemoteWindowTiledLayout | null | undefined,
  targetId: string | null | undefined,
): boolean {
  const slotTargetIds = (layout && Array.isArray(layout.slots) && Array.from(layout.slots, getSlotTargetId)) || [];
  const out = evalAtlasViewChip({
    op: 'target-in-layout',
    slotTargetIds,
    targetId: targetId ?? null,
  }) as { included: boolean };
  return out.included;
}

function pickSlotDims(slot: { readonly width: number; readonly height: number }): { width: number; height: number } {
  return { width: slot.width, height: slot.height };
}

export function isAtlasSlotQuarterScaled(
  slots: ReadonlyArray<{ readonly width: number; readonly height: number }>,
  target: { readonly width: number; readonly height: number } | null | undefined,
): boolean {
  const out = evalAtlasViewChip({
    op: 'slot-quarter-scaled',
    slots: Array.from(slots, pickSlotDims),
    target: (target && { width: target.width, height: target.height }) || null,
  }) as { quarterScaled: boolean };
  return out.quarterScaled;
}

export function createInitialAtlasViewMemory(): AtlasViewMemory {
  return {
    state: 'Unbound',
    layoutRev: 0,
    pendingLayoutRev: null,
    activeTargetId: null,
    pendingTargetId: null,
    atlasLayout: null,
    inputProjectionPaused: false,
  };
}

function atlasInLayoutExpr(targetExpr: unknown) {
  return { $containsField: [{ $get: 'memory.atlasLayout.slots' }, 'targetId', targetExpr] } as const;
}

function atlasEventInLayoutExpr(targetExpr: unknown) {
  return { $containsField: [{ $get: 'event.layout.slots' }, 'targetId', targetExpr] } as const;
}

const ATLAS_COMMITTED_PENDING_NONEMPTY = { $notEmpty: { $get: 'memory.pendingTargetId' } } as const;
const ATLAS_COMMITTED_TARGET = {
  $if: [
    ATLAS_COMMITTED_PENDING_NONEMPTY,
    { $get: 'memory.pendingTargetId' },
    { $str: { $get: 'memory.activeTargetId' } },
  ],
} as const;
const ATLAS_COMMITTED_HAS_TARGET = {
  $containsField: [
    { $get: 'event.layout.slots' },
    'targetId',
    ATLAS_COMMITTED_TARGET,
  ],
} as const;
const ATLAS_COMMITTED_NEXT_TARGET = {
  $if: [
    { $containsField: [{ $get: 'event.layout.slots' }, 'targetId', { $get: 'memory.pendingTargetId' }] },
    { $get: 'memory.pendingTargetId' },
    { $get: 'memory.activeTargetId' },
  ],
} as const;

export const ATLAS_VIEW_SWITCH_TRANSITION_TABLE = Object.freeze({
  eventPath: 'event.type',
  statePath: 'memory.state',
  rows: [
    {
      on: 'STREAM_STOPPED',
      effects: [
        {
          op: 'set',
          path: 'memory',
          value: {
            state: 'Unbound',
            layoutRev: 0,
            pendingLayoutRev: null,
            activeTargetId: null,
            pendingTargetId: null,
            atlasLayout: null,
            inputProjectionPaused: false,
          },
        },
        { op: 'set', path: 'actions', value: [] },
      ],
    },
    {
      on: 'STREAM_STARTED',
      effects: [
        {
          op: 'merge',
          path: 'memory',
          value: {
            state: {
              $if: [
                atlasEventInLayoutExpr({ $str: { $get: 'event.activeTargetId' } }),
                'CroppedAppView',
                'FullAtlasGridView',
              ],
            },
            layoutRev: { $get: 'event.layoutRev' },
            pendingLayoutRev: null,
            activeTargetId: { $get: 'event.activeTargetId' },
            pendingTargetId: null,
            atlasLayout: { $get: 'event.layout' },
            inputProjectionPaused: false,
          },
        },
        {
          op: 'set',
          path: 'actions',
          value: {
            $if: [
              atlasEventInLayoutExpr({ $str: { $get: 'event.activeTargetId' } }),
              [
                {
                  kind: 'commit-layout-crop',
                  layoutRev: { $get: 'event.layoutRev' },
                  targetId: { $str: { $get: 'event.activeTargetId' } },
                },
              ],
              [{ kind: 'clear-crop-grid' }],
            ],
          },
        },
      ],
    },
    {
      on: 'SELECT_APP',
      when: {
        $and: [
          atlasInLayoutExpr({ $str: { $get: 'event.targetId' } }),
          { $contains: [['CroppedAppView', 'FullAtlasGridView', 'AwaitingSlotSwap'], { $get: 'memory.state' }] },
        ],
      },
      effects: [
        {
          op: 'merge',
          path: 'memory',
          value: {
            state: 'CroppedAppView',
            activeTargetId: { $str: { $get: 'event.targetId' } },
            pendingTargetId: null,
            inputProjectionPaused: false,
          },
        },
        {
          op: 'set',
          path: 'actions',
          value: [{ kind: 'local-crop-switch', targetId: { $str: { $get: 'event.targetId' } } }],
        },
      ],
    },
    {
      on: 'SELECT_APP',
      when: {
        $and: [
          { $not: atlasInLayoutExpr({ $str: { $get: 'event.targetId' } }) },
          { $contains: [['CroppedAppView', 'FullAtlasGridView'], { $get: 'memory.state' }] },
        ],
      },
      effects: [
        {
          op: 'merge',
          path: 'memory',
          value: {
            state: 'AwaitingSlotSwap',
            pendingTargetId: { $str: { $get: 'event.targetId' } },
          },
        },
        {
          op: 'set',
          path: 'actions',
          value: [{ kind: 'request-slot-swap', targetId: { $str: { $get: 'event.targetId' } } }],
        },
      ],
    },
    {
      on: 'ATLAS_EXPANDING',
      effects: [
        {
          op: 'merge',
          path: 'memory',
          value: {
            state: 'ReauthorizingPrimary',
            pendingLayoutRev: { $get: 'event.nextLayoutRev' },
            inputProjectionPaused: true,
          },
        },
        {
          op: 'set',
          path: 'actions',
          value: [{ kind: 'hold-primary-frame', nextLayoutRev: { $get: 'event.nextLayoutRev' } }],
        },
      ],
    },
    {
      on: 'ATLAS_LAYOUT_COMMITTED',
      when: { $gte: [{ $get: 'event.layoutRev' }, { $get: 'memory.layoutRev' }] },
      effects: [
        {
          op: 'set',
          path: 'memory',
          value: {
            state: {
              $if: [ATLAS_COMMITTED_HAS_TARGET, 'CroppedAppView', 'FullAtlasGridView'],
            },
            layoutRev: { $get: 'event.layoutRev' },
            pendingLayoutRev: null,
            activeTargetId: ATLAS_COMMITTED_NEXT_TARGET,
            pendingTargetId: null,
            atlasLayout: { $get: 'event.layout' },
            inputProjectionPaused: false,
          },
        },
        {
          op: 'set',
          path: 'actions',
          value: [
            {
              kind: 'commit-layout-crop',
              layoutRev: { $get: 'event.layoutRev' },
              targetId: {
                $if: [ATLAS_COMMITTED_HAS_TARGET, ATLAS_COMMITTED_NEXT_TARGET, null],
              },
            },
          ],
        },
      ],
    },
    {
      on: 'SELECT_MULTI_APP',
      from: ['CroppedAppView', 'AwaitingSlotSwap'],
      effects: [
        {
          op: 'merge',
          path: 'memory',
          value: {
            state: 'FullAtlasGridView',
            pendingTargetId: null,
            inputProjectionPaused: false,
          },
        },
        { op: 'set', path: 'actions', value: [{ kind: 'clear-crop-grid' }] },
      ],
    },
    {
      on: 'SWAP_TIMEOUT_OR_ERROR',
      from: ['AwaitingSlotSwap', 'ReauthorizingPrimary'],
      effects: [
        {
          op: 'merge',
          path: 'memory',
          value: {
            state: 'CroppedAppView',
            pendingTargetId: null,
            pendingLayoutRev: null,
            inputProjectionPaused: false,
          },
        },
        { op: 'set', path: 'actions', value: [] },
      ],
    },
  ],
} as const);

interface AtlasViewSwitchOutput {
  memory: AtlasViewMemory;
  actions: readonly AtlasViewAction[];
  refusedReason?: string;
}

export function applyAtlasViewSwitchEvent(
  memory: AtlasViewMemory,
  event: AtlasViewEvent,
): { memory: AtlasViewMemory; actions: readonly AtlasViewAction[]; refusedReason?: string } {
  const res = evalNetworkWasm<
    {
      table: typeof ATLAS_VIEW_SWITCH_TRANSITION_TABLE;
      input: { memory: AtlasViewMemory; event: AtlasViewEvent };
    },
    AtlasViewSwitchOutput
  >('shared_remote_window_atlas_view_switch', {
    table: ATLAS_VIEW_SWITCH_TRANSITION_TABLE,
    input: { memory, event },
  });
  const refused: { memory: AtlasViewMemory; actions: readonly AtlasViewAction[]; refusedReason?: string } | false =
    Boolean(res.refusedReason) && { memory, actions: [], refusedReason: res.refusedReason };
  return refused || { memory: res.memory, actions: res.actions };
}

export function projectAtlasInputPoint(params: {
  u: number;
  v: number;
  crop: AtlasNormCropRect | null;
  atlasBounds: AtlasRect;
}): { ax: number; ay: number; sx: number; sy: number } {
  return evalAtlasViewChip({
    op: 'project-input-point',
    u: params.u,
    v: params.v,
    crop: params.crop ?? null,
    atlasBounds: params.atlasBounds,
  }) as { ax: number; ay: number; sx: number; sy: number };
}

interface WireCanvasLayout {
  version: 1;
  layoutGeneration: number;
  atlasBoundsKnown: boolean;
  canvasWidth: number;
  canvasHeight: number;
  focusTargetId: string;
  windows: Array<{
    windowId: string;
    rect: { x: number; y: number; width: number; height: number };
    zIndex: number;
  }>;
}

function toCanvasWindowEntry(w: WireCanvasLayout['windows'][number]) {
  return {
    windowId: w.windowId,
    sourceRectTopLeftPx: w.rect,
    canvasRectPx: w.rect,
    zIndex: w.zIndex,
  };
}

export function projectTiledLayoutToCanvasLayout(
  tiledLayout: RemoteWindowTiledLayout | null | undefined,
  options?: {
    layoutGeneration?: number;
    atlasBounds?: { w: number; h: number } | null;
    focusTargetId?: string | null;
    activePid?: number | null;
    allowedTargetIds?: ReadonlyArray<string>;
  },
): RemoteWindowCanvasLayoutV1 | null {
  const hasSlots = Boolean(tiledLayout && Array.isArray(tiledLayout.slots) && tiledLayout.slots.length > 0);
  const out = (hasSlots && evalAtlasViewChip({
    op: 'project-tiled-to-canvas',
    slots: tiledLayout!.slots,
    layoutGeneration: options?.layoutGeneration ?? null,
    atlasBoundsW: options?.atlasBounds?.w ?? null,
    atlasBoundsH: options?.atlasBounds?.h ?? null,
    focusTargetId: options?.focusTargetId ?? null,
    activePid: options?.activePid ?? null,
    allowedTargetIds: (options?.allowedTargetIds && Array.from(options.allowedTargetIds)) || [],
  })) as { layout?: WireCanvasLayout | null } | false;
  const layout = (out && out.layout) || null;
  return (layout && {
    version: layout.version,
    layoutGeneration: layout.layoutGeneration,
    atlasBoundsKnown: layout.atlasBoundsKnown,
    canvasSize: { width: layout.canvasWidth, height: layout.canvasHeight },
    focusTargetId: layout.focusTargetId,
    windows: Array.from(layout.windows, toCanvasWindowEntry),
  }) || null;
}

export const ATLAS_FRAME_COMMIT_GATE_DEFAULT_ASPECT_TOLERANCE = 0.08;
export const ATLAS_FRAME_COMMIT_GATE_SAFETY_TIMEOUT_MS = 1200;

export type AtlasFrameCommitGateReason =
  | 'video-or-layout-dims-missing'
  | 'atlas-aspect-mismatch'
  | 'switch-or-expansion-pending'
  | 'awaiting-post-layout-frame'
  | 'aligned-live-frame';

export interface AtlasFrameCommitGateInput {
  readonly videoWidth: number;
  readonly videoHeight: number;
  readonly layoutWidth: number;
  readonly layoutHeight: number;
  readonly atlasBoundsKnown: boolean;
  readonly switchPending: boolean;
  readonly awaitingFreshFrame: boolean;
  readonly hasFreshFrame: boolean;
  readonly freshFrameTimedOut: boolean;
  readonly aspectTolerance?: number;
}

export interface AtlasFrameCommitGateDecision {
  readonly action: 'hold-frozen-frame' | 'paint-live-frame';
  readonly reason: AtlasFrameCommitGateReason;
}

export interface AtlasFrameCommitGateRow {
  readonly dimsReady: boolean;
  readonly aspectAligned?: boolean;
  readonly transitionBlocked?: boolean;
  readonly freshFrameSatisfied?: boolean;
  readonly action: 'hold-frozen-frame' | 'paint-live-frame';
  readonly reason: AtlasFrameCommitGateReason;
}

export function decideAtlasFrameCommitGate(
  input: AtlasFrameCommitGateInput,
): AtlasFrameCommitGateDecision {
  return evalV3ChipCold<Record<string, unknown>, AtlasFrameCommitGateDecision>('atlas_view_eval', {
    op: 'commit-gate',
    videoWidth: input.videoWidth,
    videoHeight: input.videoHeight,
    layoutWidth: input.layoutWidth,
    layoutHeight: input.layoutHeight,
    atlasBoundsKnown: Boolean(input.atlasBoundsKnown),
    switchPending: Boolean(input.switchPending),
    awaitingFreshFrame: Boolean(input.awaitingFreshFrame),
    hasFreshFrame: Boolean(input.hasFreshFrame),
    freshFrameTimedOut: Boolean(input.freshFrameTimedOut),
    aspectTolerance: input.aspectTolerance ?? ATLAS_FRAME_COMMIT_GATE_DEFAULT_ASPECT_TOLERANCE,
  });
}

export { ATLAS_FRAME_COMMIT_GATE_TABLE };
