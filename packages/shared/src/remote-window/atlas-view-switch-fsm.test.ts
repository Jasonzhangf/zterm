import { describe, expect, it } from 'vitest';
import {
  ATLAS_VIEW_SWITCH_TRANSITIONS,
  applyAtlasViewSwitchEvent,
  createInitialAtlasViewMemory,
  projectAtlasInputPoint,
  resolveNearSquareGrid,
} from './atlas-view-switch-fsm';
import type { RemoteWindowTiledLayout } from '../connection/remote-window-protocol';

const TWO_SLOT_LAYOUT: RemoteWindowTiledLayout = {
  canvasWidth: 2000,
  canvasHeight: 1200,
  slots: [
    { targetId: 'app-window:1:10', pid: 1, windowId: 10, title: 'Antigravity', nx: 0, ny: 0, nw: 0.5, nh: 1 },
    { targetId: 'app-window:2:20', pid: 2, windowId: 20, title: 'Chrome', nx: 0.5, ny: 0, nw: 0.5, nh: 1 },
  ],
};

const FOUR_SLOT_LAYOUT: RemoteWindowTiledLayout = {
  canvasWidth: 2000,
  canvasHeight: 2400,
  slots: [
    { targetId: 'app-window:1:10', pid: 1, windowId: 10, title: 'Antigravity', nx: 0, ny: 0, nw: 0.5, nh: 0.5 },
    { targetId: 'app-window:2:20', pid: 2, windowId: 20, title: 'Chrome', nx: 0.5, ny: 0, nw: 0.5, nh: 0.5 },
    { targetId: 'app-window:3:30', pid: 3, windowId: 30, title: 'WeChat', nx: 0, ny: 0.5, nw: 0.5, nh: 0.5 },
  ],
};

describe('atlas-view-switch-fsm & near-square packing', () => {
  it('uses the stop destination when resetting the atlas', () => {
    const row = ATLAS_VIEW_SWITCH_TRANSITIONS.find(r => r.from === 'Unbound' && r.on === 'STREAM_STOPPED')!;
    const original = row.to;
    try {
      Object.assign(row, { to: 'FullAtlasGridView' });
      expect(applyAtlasViewSwitchEvent(createInitialAtlasViewMemory(), { type: 'STREAM_STOPPED' }).memory.state)
        .toBe('FullAtlasGridView');
    } finally {
      Object.assign(row, { to: original });
    }
  });

  it('selects near-square compact grids for 1-6 windows', () => {
    expect(resolveNearSquareGrid(1)).toEqual({ cols: 1, rows: 1 });
    expect(resolveNearSquareGrid(2)).toEqual({ cols: 2, rows: 1 });
    expect(resolveNearSquareGrid(3)).toEqual({ cols: 2, rows: 2 });
    expect(resolveNearSquareGrid(4)).toEqual({ cols: 2, rows: 2 });
    expect(resolveNearSquareGrid(5)).toEqual({ cols: 3, rows: 2 });
    expect(resolveNearSquareGrid(6)).toEqual({ cols: 3, rows: 2 });
  });

  it('performs 0ms local crop switch when target is already in atlasLayout', () => {
    let mem = createInitialAtlasViewMemory();
    mem = applyAtlasViewSwitchEvent(mem, {
      type: 'STREAM_STARTED',
      layout: TWO_SLOT_LAYOUT,
      layoutRev: 1,
      activeTargetId: 'app-window:1:10',
    }).memory;
    expect(mem.state).toBe('CroppedAppView');

    const switched = applyAtlasViewSwitchEvent(mem, {
      type: 'SELECT_APP',
      targetId: 'app-window:2:20',
    });
    expect(switched.memory.state).toBe('CroppedAppView');
    expect(switched.memory.activeTargetId).toBe('app-window:2:20');
    expect(switched.actions).toEqual([{ kind: 'local-crop-switch', targetId: 'app-window:2:20' }]);
  });

  it('follows 3-phase smooth expansion handoff: ATLAS_EXPANDING -> ReauthorizingPrimary -> CroppedAppView', () => {
    let mem = createInitialAtlasViewMemory();
    mem = applyAtlasViewSwitchEvent(mem, {
      type: 'STREAM_STARTED',
      layout: TWO_SLOT_LAYOUT,
      layoutRev: 1,
      activeTargetId: 'app-window:1:10',
    }).memory;

    // Select overflow app -> AwaitingSlotSwap
    const swap = applyAtlasViewSwitchEvent(mem, {
      type: 'SELECT_APP',
      targetId: 'app-window:3:30',
    });
    expect(swap.memory.state).toBe('AwaitingSlotSwap');
    expect(swap.actions).toEqual([{ kind: 'request-slot-swap', targetId: 'app-window:3:30' }]);

    // Daemon starts expanding bbox -> ReauthorizingPrimary (pauses stale input projection)
    const expanding = applyAtlasViewSwitchEvent(swap.memory, {
      type: 'ATLAS_EXPANDING',
      nextLayoutRev: 2,
    });
    expect(expanding.memory.state).toBe('ReauthorizingPrimary');
    expect(expanding.memory.inputProjectionPaused).toBe(true);
    expect(expanding.actions).toEqual([{ kind: 'hold-primary-frame', nextLayoutRev: 2 }]);

    // Daemon commits expanded layout rev 2 -> atomic cut to target cropRect
    const committed = applyAtlasViewSwitchEvent(expanding.memory, {
      type: 'ATLAS_LAYOUT_COMMITTED',
      layout: FOUR_SLOT_LAYOUT,
      layoutRev: 2,
    });
    expect(committed.memory.state).toBe('CroppedAppView');
    expect(committed.memory.layoutRev).toBe(2);
    expect(committed.memory.activeTargetId).toBe('app-window:3:30');
    expect(committed.memory.inputProjectionPaused).toBe(false);
    expect(committed.actions).toEqual([
      { kind: 'commit-layout-crop', layoutRev: 2, targetId: 'app-window:3:30' },
    ]);
  });

  it('projects cropped viewport input coordinates accurately back to host screen coordinates', () => {
    const pt = projectAtlasInputPoint({
      u: 0.5,
      v: 0.5,
      crop: { nx: 0.5, ny: 0, nw: 0.5, nh: 1 },
      atlasBounds: { x: 100, y: 40, w: 2000, h: 1200 },
    });
    expect(pt.ax).toBeCloseTo(0.75);
    expect(pt.ay).toBeCloseTo(0.5);
    expect(pt.sx).toBeCloseTo(1600);
    expect(pt.sy).toBeCloseTo(640);
  });

  it('accepts ATLAS_LAYOUT_COMMITTED from Unbound and emits commit-layout-crop', () => {
    const mem = createInitialAtlasViewMemory();
    expect(mem.state).toBe('Unbound');
    const committed = applyAtlasViewSwitchEvent(mem, {
      type: 'ATLAS_LAYOUT_COMMITTED',
      layout: FOUR_SLOT_LAYOUT,
      layoutRev: 2,
    });
    expect(committed.refusedReason).toBeUndefined();
    expect(committed.memory.state).toBe('FullAtlasGridView');
    expect(committed.memory.layoutRev).toBe(2);
    expect(committed.memory.atlasLayout).toBe(FOUR_SLOT_LAYOUT);
    expect(committed.actions).toEqual([
      { kind: 'commit-layout-crop', layoutRev: 2, targetId: null },
    ]);
  });

  it('accepts ATLAS_EXPANDING from Unbound and emits hold-primary-frame', () => {
    const mem = createInitialAtlasViewMemory();
    const expanding = applyAtlasViewSwitchEvent(mem, {
      type: 'ATLAS_EXPANDING',
      nextLayoutRev: 2,
    });
    expect(expanding.refusedReason).toBeUndefined();
    expect(expanding.memory.state).toBe('ReauthorizingPrimary');
    expect(expanding.memory.pendingLayoutRev).toBe(2);
    expect(expanding.memory.inputProjectionPaused).toBe(true);
    expect(expanding.actions).toEqual([
      { kind: 'hold-primary-frame', nextLayoutRev: 2 },
    ]);
  });
});
