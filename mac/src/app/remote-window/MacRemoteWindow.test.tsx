import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { BridgeServerMessage, RemoteWindowStreamTargetManifest } from '@zterm/shared';
import { MacRemoteWindowClient } from './MacRemoteWindowClient';
import { MacRemoteWindowStage } from './MacRemoteWindowStage';

const target = {
  streamTargetId: 'window',
  inputTarget: { kind: 'macos-window', targetId: 'window' },
  inputRoute: 'os-event',
  focusPolicy: 'bring-to-focus',
  videoTarget: { kind: 'app-window', title: 'Fixture', pid: 42, windowId: '7',
    windowBoundsTopLeftPx: { x: 0, y: 0, width: 200, height: 100 } },
} as RemoteWindowStreamTargetManifest;

function harness() {
  const listeners = new Set<(message: BridgeServerMessage) => void>();
  const send = vi.fn((_message: unknown) => true);
  return {
    transport: { onServerMessage: (listener: (message: BridgeServerMessage) => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    }, sendRawJson: send, getState: () => ({ connection: { status: 'connected' } }) },
    emit: (message: unknown) => act(() => listeners.forEach(listener => listener(message as BridgeServerMessage))),
    send,
    frames: (type: string) => send.mock.calls.map(([message]) => message as { type: string; payload: Record<string, unknown> })
      .filter(message => message.type === type),
  };
}

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('keeps the same stream available for retry until the matching stop reply confirms release', () => {
  vi.useFakeTimers();
  const h = harness();
  const client = new MacRemoteWindowClient(h.transport);
  client.startStream(target, { width: 200, height: 100 });
  client.stopStream();
  const first = h.frames('remote-window-stream-stop-request').at(-1)!;
  h.emit({ type: 'remote-window-stream-status', payload: { ...first.payload, requestId: 'stale', phase: 'stopped', cleanup: { status: 'released' } } });
  expect(client.getSnapshot().phase).toBe('stopping');
  vi.advanceTimersByTime(12000);
  expect(client.getSnapshot().phase).toBe('cleanup-pending');
  h.send.mockReturnValueOnce(false);
  client.stopStream();
  expect(client.getSnapshot().phase).toBe('cleanup-pending');
  client.startStream(target, { width: 200, height: 100 });
  expect(h.frames('remote-window-stream-start-v2-request')).toHaveLength(1);
  client.stopStream();
  const retry = h.frames('remote-window-stream-stop-request').at(-1)!;
  expect(retry.payload.streamId).toBe(first.payload.streamId);
  expect(retry.payload.requestId).not.toBe(first.payload.requestId);
  h.emit({ type: 'remote-window-stream-status', payload: { ...retry.payload, phase: 'stopped', cleanup: { status: 'absent' } } });
  expect(client.getSnapshot()).toMatchObject({ phase: 'stopped', streamId: null });
  client.dispose();
});

it.each(['pointerup', 'pointercancel', 'lostpointercapture'])('releases a captured remote button once after %s outside the video', async (ending) => {
  vi.useFakeTimers();
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  class Pointer extends MouseEvent {
    pointerId: number;
    constructor(type: string, init: PointerEventInit) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
    }
  }
  vi.stubGlobal('PointerEvent', Pointer);
  vi.stubGlobal('RTCPeerConnection', class {
    ontrack?: (event: unknown) => void;
    remoteDescription = null;
    setRemoteDescription() {
      this.ontrack?.({ track: { kind: 'video' }, receiver: {}, streams: [{ getTracks: () => [] }] });
      return Promise.resolve();
    }
    createAnswer() { return Promise.resolve({ type: 'answer', sdp: 'fixture' }); }
    setLocalDescription() { return Promise.resolve(); }
    close() {}
  });
  const h = harness();
  const { container } = render(<MacRemoteWindowStage open transport={h.transport} onClose={() => {}} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  h.emit({ type: 'remote-window-targets-response', payload: { targets: [target] } });
  const start = h.frames('remote-window-stream-start-v2-request').at(-1)!;
  await act(async () => h.emit({ type: 'remote-window-stream-offer-v2', payload: { ...start.payload, offer: { type: 'offer', sdp: 'fixture' } } }));
  const video = container.querySelector('video')!;
  const surface = container.querySelector('[data-testid="mac-remote-window-surface"]') as HTMLDivElement;
  Object.defineProperties(video, { videoWidth: { value: 200 }, videoHeight: { value: 100 } });
  const rect = () => ({ left: 0, top: 0, width: 200, height: 100 }) as DOMRect;
  video.getBoundingClientRect = rect;
  surface.getBoundingClientRect = rect;
  surface.setPointerCapture = vi.fn();
  fireEvent.pointerDown(surface, { pointerId: 7, clientX: 100, clientY: 50, buttons: 1 });
  expect(surface.setPointerCapture).toHaveBeenCalledWith(7);
  fireEvent(surface, new PointerEvent(ending, { bubbles: true, pointerId: 7, clientX: 250, clientY: 110 }));
  fireEvent.lostPointerCapture(surface, { pointerId: 7 });
  const inputEvents = h.frames('remote-window-input').map(message => message.payload.event as Record<string, unknown>);
  expect(inputEvents.filter(event => event.phase === 'up')).toEqual([
    expect.objectContaining({ pointerId: 7, button: 'left', buttons: 0, normalizedX: 0.5, normalizedY: 0.5 }),
  ]);
});
