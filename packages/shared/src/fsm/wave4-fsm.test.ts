import { describe, expect, it } from 'vitest';
import {
  applyNetworkTransportPlaneEvent,
  createInitialNetworkTransportPlaneMemory,
  enabledNetworkTransportPlaneOperations,
} from './network-transport-plane-fsm';
import {
  applyVideoRenderPipelineEvent,
  createInitialVideoRenderPipelineMemory,
  enabledVideoRenderPipelineOperations,
} from './video-render-pipeline-fsm';
import {
  applyWorkspaceUiShellEvent,
  createInitialWorkspaceUiShellMemory,
  enabledWorkspaceUiShellOperations,
} from './workspace-ui-shell-fsm';
import {
  applyViewportZoomPanEvent,
  createInitialViewportZoomPanMemory,
  enabledViewportZoomPanOperations,
} from './viewport-zoom-pan-fsm';

describe('Wave 4 FSM operators (transport, render, UI shell, viewport zoom/pan)', () => {
  it('network-transport-plane-fsm isolates fast small-packet DC backpressure from control WS', () => {
    let mem = createInitialNetworkTransportPlaneMemory(100);
    mem = applyNetworkTransportPlaneEvent(mem, { type: 'CONTROL_WS_OPENED' }, 200).memory;
    expect(mem.state).toBe('CONTROL_WS_ONLY');

    const fast = applyNetworkTransportPlaneEvent(mem, { type: 'FAST_DC_OPENED' }, 300);
    expect(fast.memory.state).toBe('FAST_DATACHANNEL_OPEN');
    expect(fast.activeLane).toBe('fast-dc');

    const bp = applyNetworkTransportPlaneEvent(fast.memory, { type: 'BUFFERED_BYTES_UPDATED', bufferedBytes: 20_000 }, 400);
    expect(bp.memory.state).toBe('FAST_DATACHANNEL_BACKPRESSURED');
    expect(enabledNetworkTransportPlaneOperations(bp.memory).find((o) => o.op === 'dropCoalescableMove')?.enabled).toBe(true);
    expect(bp.activeLane).toBe('control-ws');

    const cleared = applyNetworkTransportPlaneEvent(bp.memory, { type: 'BUFFERED_BYTES_UPDATED', bufferedBytes: 100 }, 500);
    expect(cleared.memory.state).toBe('FAST_DATACHANNEL_OPEN');
    expect(cleared.activeLane).toBe('fast-dc');

    const degraded = applyNetworkTransportPlaneEvent(cleared.memory, { type: 'DC_CLOSED' }, 600);
    expect(degraded.memory.state).toBe('DEGRADED_WS_FALLBACK');
    expect(degraded.activeLane).toBe('control-ws');

    const reset = applyNetworkTransportPlaneEvent(degraded.memory, { type: 'RESET' }, 700);
    expect(reset.memory.state).toBe('DISCONNECTED');
    expect(reset.activeLane).toBe('none');
    expect(enabledNetworkTransportPlaneOperations(reset.memory).find((o) => o.op === 'sendControlWs')?.reason).toBe('control WS closed');
  });

  it('video-render-pipeline-fsm preserves frozen placeholder across reconnect until live frame decodes', () => {
    let mem = createInitialVideoRenderPipelineMemory(100);
    mem = applyVideoRenderPipelineEvent(mem, { type: 'ATTACH_STREAM', hasFrozenFrame: false }, 200).memory;
    expect(mem.state).toBe('AWAITING_FIRST_FRAME');

    mem = applyVideoRenderPipelineEvent(mem, { type: 'LIVE_FRAME_DECODED', width: 1504, height: 1670, presentedFrames: 1 }, 300).memory;
    expect(mem.state).toBe('RENDERING_LIVE_FOCUS');
    expect(enabledVideoRenderPipelineOperations(mem).find((o) => o.op === 'paintLiveFocus')?.enabled).toBe(true);

    mem = applyVideoRenderPipelineEvent(mem, { type: 'STREAM_RECONNECTING' }, 400).memory;
    expect(mem.state).toBe('RENDERING_FROZEN_PLACEHOLDER');
    expect(enabledVideoRenderPipelineOperations(mem).find((o) => o.op === 'showFrozenPlaceholder')?.enabled).toBe(true);
  });

  it('workspace-ui-shell-fsm enforces mutually exclusive panels and locks panels in PiP', () => {
    let mem = createInitialWorkspaceUiShellMemory(100);
    expect(enabledWorkspaceUiShellOperations(mem).find((o) => o.op === 'closePanel')?.reason).toBe('no open panel');
    mem = applyWorkspaceUiShellEvent(mem, { type: 'TOGGLE_PANEL', panel: 'DIAGNOSTICS' }, 200).memory;
    expect(mem.activePanel).toBe('DIAGNOSTICS');

    const toggledOff = applyWorkspaceUiShellEvent(mem, { type: 'TOGGLE_PANEL', panel: 'DIAGNOSTICS' }, 250);
    expect(toggledOff.memory.activePanel).toBe('NONE');
    expect(toggledOff.memory.previousPanel).toBe('DIAGNOSTICS');
    expect(applyWorkspaceUiShellEvent(toggledOff.memory, { type: 'CLOSE_PANEL' }, 260).refusedReason).toBe('no active panel to close');

    mem = applyWorkspaceUiShellEvent(mem, { type: 'OPEN_PANEL', panel: 'CONTROL_CENTER' }, 300).memory;
    expect(mem.activePanel).toBe('CONTROL_CENTER');

    mem = applyWorkspaceUiShellEvent(mem, { type: 'ENTER_PIP' }, 400).memory;
    expect(mem.state).toBe('PIP_COMPACT');
    expect(enabledWorkspaceUiShellOperations(mem).find((o) => o.op === 'openPanel')?.enabled).toBe(false);
    expect(enabledWorkspaceUiShellOperations(mem).find((o) => o.op === 'enterPip')?.reason).toBe('already in PiP');
    const blocked = applyWorkspaceUiShellEvent(mem, { type: 'OPEN_PANEL', panel: 'NETWORK_HUD' }, 450);
    expect(blocked.refusedReason).toBe('cannot open panel in PiP');
    expect(blocked.memory).toEqual(mem);

    const exited = applyWorkspaceUiShellEvent(mem, { type: 'EXIT_PIP' }, 500);
    expect(exited.memory.state).toBe('NONE');
    expect(exited.memory.activePanel).toBe('NONE');
    expect(exited.memory.previousPanel).toBe('PIP_COMPACT');
  });

  it('viewport-zoom-pan-fsm defaults to width-fit centered, clamps zoom/pan, and locks in PiP', () => {
    let mem = createInitialViewportZoomPanMemory(100);
    expect(mem.state).toBe('FIT_WIDTH_CENTERED');
    expect(enabledViewportZoomPanOperations(mem).find((o) => o.op === 'pan')?.enabled).toBe(false);
    expect(enabledViewportZoomPanOperations(mem).find((o) => o.op === 'zoomOut')?.reason).toBe('at minScale');
    expect(enabledViewportZoomPanOperations(mem).find((o) => o.op === 'resetZoom')?.reason).toBe('already at baseline viewport');

    mem = applyViewportZoomPanEvent(mem, { type: 'ZOOM_TO', scale: 2 }, 200).memory;
    expect(mem.state).toBe('ZOOMED_INTERACTIVE');
    expect(enabledViewportZoomPanOperations(mem).find((o) => o.op === 'pan')?.enabled).toBe(true);

    mem = applyViewportZoomPanEvent(mem, { type: 'PAN_BY', deltaX: 500, deltaY: -500, maxPanX: 120, maxPanY: 80 }, 300).memory;
    expect(mem.panX).toBe(120);
    expect(mem.panY).toBe(-80);

    mem = applyViewportZoomPanEvent(mem, { type: 'IME_LIFT_CHANGED', imeLiftPx: 42.6 }, 350).memory;
    expect(mem.imeLiftPx).toBe(43);
    expect(mem.state).toBe('IME_LIFTED');

    const fill = applyViewportZoomPanEvent(mem, { type: 'SET_DISPLAY_MODE', mode: 'fill' }, 360).memory;
    expect(fill.displayMode).toBe('fill');
    expect(fill.scale).toBe(1);
    expect(fill.panX).toBe(0);
    expect(fill.state).toBe('IME_LIFTED');

    mem = applyViewportZoomPanEvent(fill, { type: 'SET_PIP', active: true }, 400).memory;
    expect(mem.state).toBe('PIP_LOCKED');
    const blocked = applyViewportZoomPanEvent(mem, { type: 'ZOOM_TO', scale: 3 }, 450);
    expect(blocked.refusedReason).toBe('viewport locked in PiP');
    expect(blocked.memory).toEqual(mem);

    const restored = applyViewportZoomPanEvent(mem, { type: 'SET_PIP', active: false }, 500).memory;
    expect(restored.state).toBe('IME_LIFTED');
    expect(restored.enteredStateAtMs).toBe(500);
  });
});
