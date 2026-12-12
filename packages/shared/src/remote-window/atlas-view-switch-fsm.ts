import {
  evaluateFsmTable,
  type FsmTransitionRow,
} from '../fsm/table-engine';
import type { RemoteWindowCanvasLayoutV1, RemoteWindowTiledLayout } from '../connection/remote-window-protocol';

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
  if (tableHit && Math.abs(cellW / Math.max(1, cellH) - 10 / 12) < 0.05) {
    return { cols: tableHit.cols, rows: tableHit.rows };
  }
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
    if (score < bestScore) {
      bestScore = score;
      bestCols = cols;
      bestRows = rows;
    }
  }
  return { cols: bestCols, rows: bestRows };
}

export function isTargetInAtlasLayout(
  layout: RemoteWindowTiledLayout | null | undefined,
  targetId: string | null | undefined,
): boolean {
  if (!layout || !targetId) return false;
  return layout.slots.some((s) => s.targetId === targetId);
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

// @table:transitions object=AtlasViewSwitch module=atlas-view-switch-fsm initial=Unbound
export const ATLAS_VIEW_SWITCH_TRANSITION_SPEC = [
  { from: 'Unbound', op: 'STREAM_STARTED', guard: 'has_target', to: 'CroppedAppView', emit: 'commit-layout-crop' },
  { from: 'Unbound', op: 'STREAM_STARTED', guard: 'multi_grid', to: 'FullAtlasGridView', emit: 'clear-crop-grid' },
  { from: 'CroppedAppView', op: 'SELECT_APP', guard: 'in_atlas', to: 'CroppedAppView', emit: 'local-crop-switch' },
  { from: 'CroppedAppView', op: 'SELECT_APP', guard: 'needs_slot_swap', to: 'AwaitingSlotSwap', emit: 'request-slot-swap' },
  { from: 'CroppedAppView', op: 'ATLAS_EXPANDING', guard: '-', to: 'ReauthorizingPrimary', emit: 'hold-primary-frame' },
  { from: 'ReauthorizingPrimary', op: 'ATLAS_LAYOUT_COMMITTED', guard: '-', to: 'CroppedAppView', emit: 'commit-layout-crop' },
  { from: 'AwaitingSlotSwap', op: 'ATLAS_LAYOUT_COMMITTED', guard: '-', to: 'CroppedAppView', emit: 'commit-layout-crop' },
  { from: 'AwaitingSlotSwap', op: 'SWAP_TIMEOUT_OR_ERROR', guard: '-', to: 'CroppedAppView', emit: 'restore_previous_crop' },
  { from: 'CroppedAppView', op: 'SELECT_MULTI_APP', guard: '-', to: 'FullAtlasGridView', emit: 'clear-crop-grid' },
  { from: 'FullAtlasGridView', op: 'SELECT_APP', guard: '-', to: 'CroppedAppView', emit: 'local-crop-switch' },
  { from: 'CroppedAppView', op: 'STREAM_STOPPED', guard: '-', to: 'Unbound', emit: 'reset_atlas' },
  { from: 'FullAtlasGridView', op: 'STREAM_STOPPED', guard: '-', to: 'Unbound', emit: 'reset_atlas' },
  { from: 'ReauthorizingPrimary', op: 'STREAM_STOPPED', guard: '-', to: 'Unbound', emit: 'reset_atlas' },
  { from: 'AwaitingSlotSwap', op: 'STREAM_STOPPED', guard: '-', to: 'Unbound', emit: 'reset_atlas' },
] as const;

export const ATLAS_VIEW_SWITCH_TRANSITIONS: readonly FsmTransitionRow<
  AtlasViewState,
  AtlasViewMemory,
  AtlasViewEvent,
  undefined,
  AtlasViewAction
>[] = [
  // STREAM_STOPPED from any state -> Unbound
  {
    from: '*',
    on: 'STREAM_STOPPED',
    to: 'Unbound',
    reduce: () => createInitialAtlasViewMemory(),
  },
  // STREAM_STARTED -> CroppedAppView (or FullAtlasGridView if no single target)
  {
    from: '*',
    on: 'STREAM_STARTED',
    to: (_m, e) => {
      const ev = e as Extract<AtlasViewEvent, { type: 'STREAM_STARTED' }>;
      return ev.activeTargetId ? 'CroppedAppView' : 'FullAtlasGridView';
    },
    reduce: (_m, e, _ctx, nextState) => {
      const ev = e as Extract<AtlasViewEvent, { type: 'STREAM_STARTED' }>;
      return {
        state: nextState,
        layoutRev: ev.layoutRev,
        pendingLayoutRev: null,
        activeTargetId: ev.activeTargetId,
        pendingTargetId: null,
        atlasLayout: ev.layout,
        inputProjectionPaused: false,
      };
    },
  },
  // SELECT_APP [target already inside atlasLayout.slots] -> 0ms local crop switch!
  {
    from: ['CroppedAppView', 'FullAtlasGridView', 'AwaitingSlotSwap'],
    on: 'SELECT_APP',
    guard: (m, e) => {
      const ev = e as Extract<AtlasViewEvent, { type: 'SELECT_APP' }>;
      return isTargetInAtlasLayout(m.atlasLayout, ev.targetId);
    },
    to: 'CroppedAppView',
    reduce: (m, e) => {
      const ev = e as Extract<AtlasViewEvent, { type: 'SELECT_APP' }>;
      return {
        ...m,
        state: 'CroppedAppView',
        activeTargetId: ev.targetId,
        pendingTargetId: null,
        inputProjectionPaused: false,
      };
    },
    actions: (_m, e) => {
      const ev = e as Extract<AtlasViewEvent, { type: 'SELECT_APP' }>;
      return [{ kind: 'local-crop-switch', targetId: ev.targetId }];
    },
  },
  // SELECT_APP [overflow / not in atlasLayout] -> AwaitingSlotSwap (daemon LRU slot swap, no WebRTC tear-down)
  {
    from: ['CroppedAppView', 'FullAtlasGridView'],
    on: 'SELECT_APP',
    guard: (m, e) => {
      const ev = e as Extract<AtlasViewEvent, { type: 'SELECT_APP' }>;
      return !isTargetInAtlasLayout(m.atlasLayout, ev.targetId);
    },
    to: 'AwaitingSlotSwap',
    reduce: (m, e) => {
      const ev = e as Extract<AtlasViewEvent, { type: 'SELECT_APP' }>;
      return {
        ...m,
        state: 'AwaitingSlotSwap',
        pendingTargetId: ev.targetId,
      };
    },
    actions: (_m, e) => {
      const ev = e as Extract<AtlasViewEvent, { type: 'SELECT_APP' }>;
      return [{ kind: 'request-slot-swap', targetId: ev.targetId }];
    },
  },
  // Phase 1 smooth expansion: ATLAS_EXPANDING -> ReauthorizingPrimary (hold primary frame, pause stale crop input)
  {
    from: ['CroppedAppView', 'FullAtlasGridView', 'AwaitingSlotSwap', 'ReauthorizingPrimary'],
    on: 'ATLAS_EXPANDING',
    to: 'ReauthorizingPrimary',
    reduce: (m, e) => {
      const ev = e as Extract<AtlasViewEvent, { type: 'ATLAS_EXPANDING' }>;
      return {
        ...m,
        state: 'ReauthorizingPrimary',
        pendingLayoutRev: ev.nextLayoutRev,
        inputProjectionPaused: true,
      };
    },
    actions: (_m, e) => {
      const ev = e as Extract<AtlasViewEvent, { type: 'ATLAS_EXPANDING' }>;
      return [{ kind: 'hold-primary-frame', nextLayoutRev: ev.nextLayoutRev }];
    },
  },
  // Phase 2/3 commit: ATLAS_LAYOUT_COMMITTED -> atomically cut to target cropRect with new layoutRev
  {
    from: ['CroppedAppView', 'FullAtlasGridView', 'AwaitingSlotSwap', 'ReauthorizingPrimary'],
    on: 'ATLAS_LAYOUT_COMMITTED',
    guard: (m, e) => {
      const ev = e as Extract<AtlasViewEvent, { type: 'ATLAS_LAYOUT_COMMITTED' }>;
      return ev.layoutRev >= m.layoutRev;
    },
    to: (m, e) => {
      const ev = e as Extract<AtlasViewEvent, { type: 'ATLAS_LAYOUT_COMMITTED' }>;
      const targetId = m.pendingTargetId ?? m.activeTargetId;
      return targetId && isTargetInAtlasLayout(ev.layout, targetId)
        ? 'CroppedAppView'
        : 'FullAtlasGridView';
    },
    reduce: (m, e, _ctx, nextState) => {
      const ev = e as Extract<AtlasViewEvent, { type: 'ATLAS_LAYOUT_COMMITTED' }>;
      const nextTarget = m.pendingTargetId && isTargetInAtlasLayout(ev.layout, m.pendingTargetId)
        ? m.pendingTargetId
        : m.activeTargetId;
      return {
        state: nextState,
        layoutRev: ev.layoutRev,
        pendingLayoutRev: null,
        activeTargetId: nextTarget,
        pendingTargetId: null,
        atlasLayout: ev.layout,
        inputProjectionPaused: false,
      };
    },
    actions: (next) => [
      { kind: 'commit-layout-crop', layoutRev: next.layoutRev, targetId: next.activeTargetId },
    ],
  },
  // SELECT_MULTI_APP -> FullAtlasGridView
  {
    from: ['CroppedAppView', 'AwaitingSlotSwap'],
    on: 'SELECT_MULTI_APP',
    to: 'FullAtlasGridView',
    reduce: (m) => ({
      ...m,
      state: 'FullAtlasGridView',
      pendingTargetId: null,
      inputProjectionPaused: false,
    }),
    actions: [{ kind: 'clear-crop-grid' }],
  },
  // SWAP_TIMEOUT_OR_ERROR -> safely revert to previous CroppedAppView
  {
    from: ['AwaitingSlotSwap', 'ReauthorizingPrimary'],
    on: 'SWAP_TIMEOUT_OR_ERROR',
    to: 'CroppedAppView',
    reduce: (m) => ({
      ...m,
      state: 'CroppedAppView',
      pendingTargetId: null,
      pendingLayoutRev: null,
      inputProjectionPaused: false,
    }),
  },
];

export function applyAtlasViewSwitchEvent(
  memory: AtlasViewMemory,
  event: AtlasViewEvent,
): { memory: AtlasViewMemory; actions: readonly AtlasViewAction[]; refusedReason?: string } {
  const res = evaluateFsmTable(ATLAS_VIEW_SWITCH_TRANSITIONS, memory, event, undefined);
  if (res.refusedReason) {
    return { memory, actions: [], refusedReason: res.refusedReason };
  }
  return { memory: res.memory, actions: res.actions };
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
  if (!tiledLayout || !Array.isArray(tiledLayout.slots) || tiledLayout.slots.length === 0) {
    return null;
  }
  const allowedSet = options?.allowedTargetIds && options.allowedTargetIds.length > 0
    ? new Set(options.allowedTargetIds)
    : null;
  const focusSlot = options?.focusTargetId
    ? tiledLayout.slots.find((s) => s.targetId === options.focusTargetId)
    : undefined;
  const effectivePid = options?.activePid && options.activePid > 0
    ? options.activePid
    : (focusSlot && focusSlot.pid > 0 ? focusSlot.pid : null);

  // Strictly filter out any slots outside the current transmission page (e.g., unrelated apps).
  const pageSlots = tiledLayout.slots.filter((slot) => {
    if (allowedSet) {
      return allowedSet.has(slot.targetId) || (effectivePid !== null && slot.pid === effectivePid);
    }
    if (effectivePid !== null) {
      return slot.pid === effectivePid;
    }
    return true;
  });
  const effectiveSlots = pageSlots.length > 0 ? pageSlots : tiledLayout.slots;
  const hasSubFrameCrop = effectiveSlots.some((s) => s.nw < 0.995 || s.nh < 0.995);
  if (effectiveSlots.length < 2 && !hasSubFrameCrop) {
    return null;
  }
  const canvasW = Math.max(1, Math.round(options?.atlasBounds?.w || 10_000));
  const canvasH = Math.max(1, Math.round(options?.atlasBounds?.h || 10_000));
  const resolvedFocusId = (options?.focusTargetId && effectiveSlots.some((s) => s.targetId === options.focusTargetId))
    ? options.focusTargetId
    : (effectiveSlots[0]?.targetId || '');
  return {
    version: 1,
    layoutGeneration: Math.max(1, Math.round(options?.layoutGeneration ?? 1)),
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
}

