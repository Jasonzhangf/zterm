import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BridgeServerMessage, BridgeSettings, RemoteWindowStreamTargetManifest } from '@zterm/shared';
import type { TerminalRuntimeController } from '../../lib/terminal-runtime';
import type { MacRuntimeRegistry } from '../runtime/MacRuntimeRegistry';
import { MacRemoteWindowClient, type MacStreamSnapshot } from './MacRemoteWindowClient';
import { MacRemoteWindowStage } from './MacRemoteWindowStage';

vi.mock('../runtime/MacRuntimeRegistry', () => ({
  useMacRuntimeState: () => ({ connection: { status: 'connected', connectedSessionId: 'terminal' } }),
}));
const target = {
  streamTargetId: 'window', videoTarget: { kind: 'app-window', title: 'Fixture',
    windowBoundsTopLeftPx: { x: 0, y: 0, width: 200, height: 100 } },
} as RemoteWindowStreamTargetManifest;
const settings = {} as BridgeSettings;
function harness() {
  const listeners = new Set<(message: BridgeServerMessage) => void>();
  const send = vi.fn((_message: unknown) => true);
  const runtime = {
    onServerMessage: (listener: (message: BridgeServerMessage) => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    subscribe: () => () => {}, getState: () => ({ connection: { status: 'connected' } }), sendRawJson: send,
  } as unknown as TerminalRuntimeController;
  return { runtime, send, emit: (message: unknown) => act(() => listeners.forEach((listener) => listener(message as BridgeServerMessage))),
    last: (type: string) => send.mock.calls.map((call) => call[0] as any).filter((message) => message.type === type).at(-1) };
}
function stopped(h: ReturnType<typeof harness>, request: any, status: string) {
  h.emit({ type: 'remote-window-stream-status', payload: { ...request.payload, phase: 'stopped',
    cleanup: { status, remainingResources: status === 'cleanup_failed' ? ['capture'] : [], errors: [] } } });
}
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
describe('public Mac stream lifecycle', () => {
  it.each(['cleanup_failed', 'failed', 'unverified', undefined])('retains same-stream retry after %s and rejects stale stop replies', (status) => {
    const h = harness(); let snapshot!: MacStreamSnapshot;
    const client = new MacRemoteWindowClient(h.runtime, (next) => { snapshot = next; });
    client.start(target, settings, 'direct'); client.stop();
    const first = h.last('remote-window-stream-stop-request');
    stopped(h, { payload: { ...first.payload, requestId: 'unrelated' } }, 'released');
    expect(snapshot.phase).toBe('stopping');
    stopped(h, first, status as string);
    expect(snapshot.phase).toBe('cleanup-pending');
    client.start(target, settings, 'direct');
    expect(h.send.mock.calls.filter((call) => (call[0] as any).type === 'remote-window-stream-start-v2-request')).toHaveLength(1);
    client.stop(); const retry = h.last('remote-window-stream-stop-request');
    expect(retry.payload.streamId).toBe(first.payload.streamId);
    expect(retry.payload.requestId).not.toBe(first.payload.requestId);
    stopped(h, first, 'released'); expect(snapshot.phase).toBe('stopping');
    stopped(h, retry, 'released'); expect(snapshot.phase).toBe('idle');
    client.start(target, settings, 'direct'); expect(snapshot.phase).toBe('starting');
    client.dispose();
  });
  it('keeps timeout and send failure retryable until the host confirms absence', () => {
    vi.useFakeTimers(); const h = harness(); let snapshot!: MacStreamSnapshot;
    const client = new MacRemoteWindowClient(h.runtime, (next) => { snapshot = next; });
    client.start(target, settings, 'direct'); client.stop(); const first = h.last('remote-window-stream-stop-request');
    vi.advanceTimersByTime(12000); expect(snapshot.phase).toBe('cleanup-pending');
    h.send.mockReturnValueOnce(false); client.stop(); expect(snapshot.phase).toBe('cleanup-pending');
    client.stop(); const retry = h.last('remote-window-stream-stop-request');
    expect(retry.payload.streamId).toBe(first.payload.streamId);
    stopped(h, retry, 'absent'); expect(snapshot.phase).toBe('idle');
    expect(snapshot.cleanup?.status).toBe('absent');
    client.dispose();
  });
});
describe('stream DOM gesture release', () => {
  beforeEach(() => {
    class Pointer extends MouseEvent { pointerId: number; constructor(type: string, init: PointerEventInit) { super(type, init); this.pointerId = init.pointerId ?? 1; } }
    vi.stubGlobal('PointerEvent', Pointer);
    vi.stubGlobal('RTCPeerConnection', class {
      ontrack: any; remoteDescription = null;
      setRemoteDescription() { queueMicrotask(() => this.ontrack({ track: { kind: 'video' }, streams: [{ getTracks: () => [{ stop: vi.fn() }] }] })); return Promise.resolve(); }
      createAnswer() { return Promise.resolve({ sdp: 'answer' }); } setLocalDescription() { return Promise.resolve(); }
      close() {} addIceCandidate() { return Promise.resolve(); }
    });
  });
  it.each([
    ['pointerup', 250, 10], ['pointerup', 100, 10],
    ['pointercancel', 0, 0], ['lostpointercapture', 0, 0],
  ] as const)('releases once at the last valid point on %s at (%s, %s)', async (ending, clientX, clientY) => {
    const h = harness(); const registry = { getRuntime: () => h.runtime } as unknown as MacRuntimeRegistry;
    render(<MacRemoteWindowStage registry={registry} bridgeSettings={settings} runtimeKey={null} visible />);
    h.emit({ type: 'remote-window-targets-response', payload: { requestId: h.last('remote-window-targets-request').payload.requestId, targets: [target] } });
    fireEvent.click(screen.getByText('Start Stream'));
    const start = h.last('remote-window-stream-start-v2-request');
    await act(async () => h.emit({ type: 'remote-window-stream-offer-v2', payload: { ...start.payload, offer: { type: 'offer', sdp: 'fixture' } } }));
    const video = screen.getByLabelText('Remote desktop') as HTMLVideoElement;
    Object.defineProperties(video, { videoWidth: { value: 200 }, videoHeight: { value: 100 } });
    video.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 200 } as DOMRect);
    video.setPointerCapture = vi.fn(); video.hasPointerCapture = () => true; video.releasePointerCapture = vi.fn();
    fireEvent.loadedData(video);
    fireEvent.pointerDown(video, { pointerId: 7, clientX: 100, clientY: 10, button: 0, buttons: 1 });
    expect(video.setPointerCapture).not.toHaveBeenCalled();
    fireEvent.pointerDown(video, { pointerId: 7, clientX: 100, clientY: 100, button: 0, buttons: 1 });
    expect(video.setPointerCapture).toHaveBeenCalledWith(7);
    fireEvent.pointerMove(video, { pointerId: 7, clientX: 150, clientY: 110, buttons: 1 });
    fireEvent(video, new PointerEvent(ending, { bubbles: true, pointerId: 7, clientX, clientY, button: 0 }));
    fireEvent.lostPointerCapture(video, { pointerId: 7 }); fireEvent.pointerUp(video, { pointerId: 7, clientX: 150, clientY: 110 });
    const inputs = h.send.mock.calls.map((call) => call[0] as any).filter((message) => message.type === 'remote-window-input');
    const ups = inputs.filter((message) => message.payload.event.phase === 'up');
    expect(ups).toHaveLength(1);
    expect(ups[0].payload.event).toMatchObject({ x: 150, y: 60, button: 'left', buttons: 0, pointerId: 7 });
    fireEvent.click(screen.getByText('Stop Stream')); const stop = h.last('remote-window-stream-stop-request');
    expect(video.srcObject).toBeNull();
    stopped(h, stop, 'cleanup_failed');
    expect(screen.getByText('Retry Stop')).toBeEnabled();
    expect(screen.queryByText('Start Stream')).toBeNull();
    fireEvent.click(screen.getByText('Retry Stop'));
    stopped(h, h.last('remote-window-stream-stop-request'), 'released');
    expect(screen.getByText('Start Stream')).toBeEnabled();
  });
});
