// @policy-table
import { evalNetworkWasm } from './zterm-network-wasm';
import type { RemoteWindowCanvasLayoutV1, RemoteWindowTiledLayout } from '../connection/remote-window-protocol';
import { decideWorkspaceExact } from '../workspace/workspace-policy-wasm';

/**
 * Pure zero-IO declarative FSM + decision tables for Unified Stage Atlas streaming.
 * Shared across Mac and Android clients so both use identical:
 * 1. Near-square grid packing (1-6 windows, minimizing bounding area & deviation from 1:1 square)
 * 2. 0ms local crop switching when target is already in atlasLayout
 * 3. 3-phase smooth expansion handoff (AtlasExpanding -> ReauthorizingPrimary -> CroppedAppView)
 * 4. Unified inverse input coordinate projection from cropped viewport -> atlas -> host screen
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
  /** True while expanding/reauthorizing so input projection pauses stale coordinates. */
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

/**
 * Declarative near-square grid packing table for 1-6 windows (10:12 cell aspect).
 * Minimizes total bounding-box area and deviation from 1:1 square.
 */
export const MULTI_WINDOW_SQUARE_PACK_TABLE: readonly NearSquareGridSpec[] = [
  { count: 1, cols: 1, rows: 1 },
  { count: 2, cols: 2, rows: 1 },
  { count: 3, cols: 2, rows: 2 },
  { count: 4, cols: 2, rows: 2 },
  { count: 5, cols: 3, rows: 2 },
  { count: 6, cols: 3, rows: 2 },
] as const;

export function resolveNearSquareGrid(
  windowCount: number,
  cellW = 10,
  cellH = 12,
): { cols: number; rows: number } {
  const n = Math.max(1, Math.floor(windowCount));
  const tableHit = MULTI_WINDOW_SQUARE_PACK_TABLE.find((entry) => entry.count === n);
  return tableHit && Math.abs(cellW / Math.max(1, cellH) - 10 / 12) < 0.05
    ? { cols: tableHit.cols, rows: tableHit.rows }
    : (() => {
      const safeW = Math.max(1, cellW);
      const safeH = Math.max(1, cellH);
      let bestCols = 1;
      let bestRows = n;
      let bestScore = Number.POSITIVE_INFINITY;
      for (let cols = 1; cols <= n; cols += 1) {
        const rows = Math.ceil(n / cols);
        const totalW = cols * safeW;
        const totalH = rows * safeH;
        const area = totalW * totalH;
        const aspectPenalty = 1 + 0.35 * Math.abs(Math.log(totalW / totalH));
        const score = area * aspectPenalty;
        score < bestScore
          ? (() => {
            bestScore = score;
            bestCols = cols;
            bestRows = rows;
          })()
          : undefined;
      }
      return { cols: bestCols, rows: bestRows };
    })();
}

export function isTargetInAtlasLayout(
  layout: RemoteWindowTiledLayout | null | undefined,
  targetId: string | null | undefined,
): boolean {
  return !layout || !targetId ? false : layout.slots.some((s) => s.targetId === targetId);
}

/**
 * True only when the target slot is significantly smaller than the largest slot
 * in a multi-window atlas (e.g. a 1/4-scale secondary tile in PrimaryPlusQuarter).
 * Uniform-resolution atlases always return false so switching stays 0ms local.
 */
export function isAtlasSlotQuarterScaled(
  slots: ReadonlyArray<{ readonly width: number; readonly height: number }>,
  target: { readonly width: number; readonly height: number } | null | undefined,
): boolean {
  const maxW = Math.max(0, ...slots.map((slot) => slot.width));
  const maxH = Math.max(0, ...slots.map((slot) => slot.height));
  return Boolean(target && slots.length >= 2 && maxW > 0 && maxH > 0)
    && (target!.width < maxW * 0.75 || target!.height < maxH * 0.75);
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

const ATLAS_IN_LAYOUT = (targetExpr: unknown) => ({
  $containsField: [{ $get: 'memory.atlasLayout.slots' }, 'targetId', targetExpr],
}) as const;

const ATLAS_EVENT_IN_LAYOUT = (targetExpr: unknown) => ({
  $containsField: [{ $get: 'event.layout.slots' }, 'targetId', targetExpr],
}) as const;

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

// @table:transitions object=AtlasViewSwitchState module=shared.remote-window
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
                ATLAS_EVENT_IN_LAYOUT({ $str: { $get: 'event.activeTargetId' } }),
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
              ATLAS_EVENT_IN_LAYOUT({ $str: { $get: 'event.activeTargetId' } }),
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
          ATLAS_IN_LAYOUT({ $str: { $get: 'event.targetId' } }),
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
          { $not: ATLAS_IN_LAYOUT({ $str: { $get: 'event.targetId' } }) },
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
  return res.refusedReason
    ? { memory, actions: [], refusedReason: res.refusedReason }
    : { memory: res.memory, actions: res.actions };
}

/**
 * Table 4 inverse input projection:
 * Maps client normalized pointer (u, v) in [0,1]^2 on the displayed cropped viewport
 * -> normalized atlas coordinate (ax, ay)
 * -> host screen coordinate (sx, sy).
 */
export function projectAtlasInputPoint(params: {
  u: number;
  v: number;
  crop: AtlasNormCropRect | null;
  atlasBounds: AtlasRect;
}): { ax: number; ay: number; sx: number; sy: number } {
  const u = Math.max(0, Math.min(1, params.u));
  const v = Math.max(0, Math.min(1, params.v));
  const ax = params.crop ? params.crop.nx + u * params.crop.nw : u;
  const ay = params.crop ? params.crop.ny + v * params.crop.nh : v;
  return {
    ax,
    ay,
    sx: params.atlasBounds.x + ax * params.atlasBounds.w,
    sy: params.atlasBounds.y + ay * params.atlasBounds.h,
  };
}

/**
 * Pure projection from a Unified Stage Atlas `RemoteWindowTiledLayout` to
 * `RemoteWindowCanvasLayoutV1` so canvas-based clients (Android) reuse their
 * single crop/input pipeline when multiple apps share 1 Stage Atlas encoder.
 */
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
  return hasSlots ? (() => {
    const layout = tiledLayout!;
    const allowedSet = options?.allowedTargetIds && options.allowedTargetIds.length > 0
      ? new Set(options.allowedTargetIds)
      : null;
    const focusSlot = options?.focusTargetId
      ? layout.slots.find((s) => s.targetId === options.focusTargetId)
      : undefined;
    const effectivePid = options?.activePid && options.activePid > 0
      ? options.activePid
      : (focusSlot && focusSlot.pid > 0 ? focusSlot.pid : null);

    // Strictly filter out any slots outside the current transmission page (e.g., unrelated apps).
    const pageSlots = layout.slots.filter((slot) => (
      allowedSet
        ? (allowedSet.has(slot.targetId) || (effectivePid !== null && slot.pid === effectivePid))
        : (effectivePid === null || slot.pid === effectivePid)
    ));
    const effectiveSlots = pageSlots.length > 0 ? pageSlots : layout.slots;
    const hasSubFrameCrop = effectiveSlots.some((s) => s.nw < 0.995 || s.nh < 0.995);
    return effectiveSlots.length < 2 && !hasSubFrameCrop ? null : (() => {
      const atlasBoundsKnown = Boolean(
        options?.atlasBounds
        && options.atlasBounds.w > 0
        && options.atlasBounds.h > 0,
      );
      const canvasW = Math.max(1, Math.round(options?.atlasBounds?.w || 10_000));
      const canvasH = Math.max(1, Math.round(options?.atlasBounds?.h || 10_000));
      const resolvedFocusId = (options?.focusTargetId && effectiveSlots.some((s) => s.targetId === options.focusTargetId))
        ? options.focusTargetId
        : (effectiveSlots[0]?.targetId || '');
      return {
        version: 1,
        layoutGeneration: Math.max(1, Math.round(options?.layoutGeneration ?? 1)),
        atlasBoundsKnown,
        canvasSize: { width: canvasW, height: canvasH },
        focusTargetId: resolvedFocusId,
        windows: effectiveSlots.map((slot, idx) => {
          const rect = {
            x: Math.round(slot.nx * canvasW),
            y: Math.round(slot.ny * canvasH),
            width: Math.max(1, Math.round(slot.nw * canvasW)),
            height: Math.max(1, Math.round(slot.nh * canvasH)),
          };
          return {
            windowId: slot.targetId,
            sourceRectTopLeftPx: rect,
            canvasRectPx: rect,
            zIndex: idx,
          };
        }),
      };
    })();
  })() : null;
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

// @table:decisions object=AtlasViewSwitch module=atlas-view-switch-fsm
export const ATLAS_FRAME_COMMIT_GATE_TABLE: readonly AtlasFrameCommitGateRow[] = Object.freeze([
  { dimsReady: false, action: 'hold-frozen-frame', reason: 'video-or-layout-dims-missing' },
  { dimsReady: true, aspectAligned: false, action: 'hold-frozen-frame', reason: 'atlas-aspect-mismatch' },
  { dimsReady: true, aspectAligned: true, transitionBlocked: true, action: 'hold-frozen-frame', reason: 'switch-or-expansion-pending' },
  { dimsReady: true, aspectAligned: true, transitionBlocked: false, freshFrameSatisfied: false, action: 'hold-frozen-frame', reason: 'awaiting-post-layout-frame' },
  { dimsReady: true, aspectAligned: true, transitionBlocked: false, freshFrameSatisfied: true, action: 'paint-live-frame', reason: 'aligned-live-frame' },
]);

export function decideAtlasFrameCommitGate(
  input: AtlasFrameCommitGateInput,
): AtlasFrameCommitGateDecision {
  const tolerance = input.aspectTolerance ?? ATLAS_FRAME_COMMIT_GATE_DEFAULT_ASPECT_TOLERANCE;
  const dimsReady = input.videoWidth > 0
    && input.videoHeight > 0
    && input.layoutWidth > 0
    && input.layoutHeight > 0;
  const aspectAligned = !input.atlasBoundsKnown || (
    dimsReady
    && Math.abs((input.videoWidth / input.videoHeight) / (input.layoutWidth / input.layoutHeight) - 1) <= tolerance
  );
  const transitionBlocked = input.switchPending;
  const freshFrameSatisfied = !input.awaitingFreshFrame
    || input.hasFreshFrame
    || input.freshFrameTimedOut;

  const row = decideWorkspaceExact(ATLAS_FRAME_COMMIT_GATE_TABLE, {
    dimsReady,
    aspectAligned,
    transitionBlocked,
    freshFrameSatisfied,
  });
  return {
    action: row.action,
    reason: row.reason,
  };
}

