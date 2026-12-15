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

function stubMacStreamPlayback() {
  vi.useFakeTimers();
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.stubGlobal('PointerEvent', class extends MouseEvent {
    pointerId: number;
    constructor(type: string, init: PointerEventInit) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
    }
  });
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
}

it('keeps the live slots when the host refuses a crop switch from the target menu', async () => {
  stubMacStreamPlayback();
  const h = harness(), changed = vi.fn(), layout = vi.fn();
  const other = { ...target, streamTargetId: 'second', videoTarget: { ...target.videoTarget, title: 'Second', windowId: '8' } };
  const { getByRole } = render(<MacRemoteWindowStage open embedded thumbHostKey="focus-receipt-test" transport={h.transport}
    onActiveTargetChange={changed} onTiledSlotsChange={layout} onClose={() => {}} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  h.emit({ type: 'remote-window-targets-response', payload: { targets: [target, other] } });
  const choose = (name: string) => {
    fireEvent.click(getByRole('button', { name: '目标' }));
    fireEvent.click(getByRole('button', { name }));
  };
  choose('Fixture');
  const { payload } = h.frames('remote-window-stream-start-v2-request').at(-1)!;
  const slots = [target, other].map((t, i) => ({ targetId: t.streamTargetId, pid: 42,
    windowId: Number(t.videoTarget.windowId), nx: i / 2, ny: 0, nw: .5, nh: 1 }));
  await act(async () => h.emit({ type: 'remote-window-stream-offer-v2', payload: {
    ...payload, offer: { type: 'offer', sdp: 'fixture' }, tiledLayout: { cols: 2, rows: 1, slots },
  } }));
  layout.mockClear();
  choose('Second');
  const focus = h.frames('remote-window-stream-update-focus').at(-1)!;
  await act(async () => h.emit({ type: 'remote-window-stream-switched',
    payload: { ...focus.payload, switched: false, reason: 'workspace_focus_failed' } }));
  expect(changed).toHaveBeenLastCalledWith(target);
  expect(layout).not.toHaveBeenCalledWith([]);
  expect(getByRole('alert').textContent).toContain('主机未切换');
});

it('starts the exact display or window chosen in the stream view menu', async () => {
  stubMacStreamPlayback();
  const h = harness();
  const primary = {
    ...target,
    streamTargetId: 'app-window:0:display:1',
    videoTarget: { ...target.videoTarget, pid: 0, windowId: 'display:1', title: '显示器 1' },
  } as RemoteWindowStreamTargetManifest;
  const secondary = {
    ...primary,
    streamTargetId: 'app-window:0:display:2',
    videoTarget: { ...primary.videoTarget, windowId: 'display:2', title: '显示器 2', windowBoundsTopLeftPx: { x: -1280, y: 0, width: 1280, height: 800 } },
  } as RemoteWindowStreamTargetManifest;
  const otherWindow = {
    ...target,
    streamTargetId: 'app-window:42:8',
    videoTarget: { ...target.videoTarget, windowId: '8', title: '另一个窗口' },
  } as RemoteWindowStreamTargetManifest;
  const { getByRole, getByTestId } = render(<MacRemoteWindowStage open embedded transport={h.transport} onClose={() => {}} />);
  const acceptOffer = async () => {
    const { payload } = h.frames('remote-window-stream-start-v2-request').at(-1)!;
    await act(async () => h.emit({ type: 'remote-window-stream-offer-v2', payload: { ...payload, offer: { type: 'offer', sdp: 'fixture' } } }));
  };
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  h.emit({ type: 'remote-window-targets-response', payload: { targets: [primary, secondary, target, otherWindow] } });
  expect(h.frames('remote-window-stream-start-v2-request')).toHaveLength(0);
  fireEvent.click(getByRole('button', { name: '目标' }));
  fireEvent.click(getByRole('button', { name: /显示器 2/ }));
  expect(h.frames('remote-window-stream-start-v2-request').at(-1)?.payload.target).toEqual(secondary);
  expect(h.frames('remote-window-stream-switch-target')).toHaveLength(0);
  await acceptOffer();
  fireEvent.click(getByRole('button', { name: '目标' }));
  fireEvent.click(getByRole('button', { name: '另一个窗口' }));
  expect(h.frames('remote-window-stream-start-v2-request').at(-1)?.payload.target).toEqual(otherWindow);
});

it('keeps four collapsed corner entries and opens one complete, isolated menu at a time', () => {
  const h = harness();
  const onClose = vi.fn();
  const { getByRole, getByTestId, queryByTestId } = render(<MacRemoteWindowStage open embedded transport={h.transport} onClose={onClose} />);

  const menuEntries = ['布局', '目标', '工具', '输入'].map((name) => getByRole('button', { name }));
  expect(getByTestId('mac-stream-menu-entry-target')).toBe(menuEntries[1]);
  expect(menuEntries.every((entry) => entry.getAttribute('aria-expanded') === 'false')).toBe(true);
  const corners = Array.from(document.querySelectorAll('[data-testid^="mac-stream-corner-"]'));
  expect(corners).toHaveLength(4);
  expect(corners.every((corner) => corner.querySelectorAll(':scope > button').length === 1)).toBe(true);
  expect(getByTestId('mac-stream-corner-top-left').getAttribute('aria-label')).toBe('布局');
  expect(getByTestId('mac-stream-corner-top-right').getAttribute('aria-label')).toBe('目标');
  expect(getByTestId('mac-stream-corner-bottom-left').getAttribute('aria-label')).toBe('工具');
  expect(getByTestId('mac-stream-corner-bottom-right').getAttribute('aria-label')).toBe('输入');
  expect(getByTestId('mac-stream-corner-top-left').getAttribute('data-expand-direction')).toBe('down');
  expect(getByTestId('mac-stream-corner-top-right').getAttribute('data-expand-direction')).toBe('down');
  expect(getByTestId('mac-stream-corner-bottom-left').getAttribute('data-expand-direction')).toBe('up');
  expect(getByTestId('mac-stream-corner-bottom-right').getAttribute('data-expand-direction')).toBe('up');
  expect(queryByTestId('mac-stream-menu-layout')).toBeNull();
  expect(queryByTestId('mac-stream-menu-target')).toBeNull();
  expect(queryByTestId('mac-remote-window-apps-menu')).toBeNull();
  expect(queryByTestId('mac-stream-menu-tools')).toBeNull();
  expect((getByTestId('mac-stream-menu-input') as HTMLDivElement).hidden).toBe(true);
  expect((getByTestId('mac-floating-quickbar') as HTMLDivElement).closest('[hidden]')).not.toBeNull();

  fireEvent.click(menuEntries[0]);
  expect(queryByTestId('mac-stream-menu-layout')).not.toBeNull();
  expect(getByRole('button', { name: '关闭串流标签' })).toBeTruthy();
  fireEvent.click(getByRole('button', { name: '恢复远端窗口布局' }));
  expect(h.frames('remote-window-stage-relayout-request')).toHaveLength(1);
  fireEvent.click(getByRole('button', { name: '关闭串流标签' }));
  expect(onClose).toHaveBeenCalledTimes(1);

  const originalInnerWidth = window.innerWidth;
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 320 });
  Object.defineProperty(menuEntries[1], 'getBoundingClientRect', { configurable: true, value: () => ({ top: 0, bottom: 28, left: 0, right: 56, width: 56, height: 28, x: 0, y: 0, toJSON: () => ({}) }) });
  const stageBody = document.querySelector('[data-layout-contract="four-corners-by-container-width"]')!;
  Object.defineProperty(stageBody, 'getBoundingClientRect', { configurable: true, value: () => ({ top: 0, bottom: 400, left: 0, right: 320, width: 320, height: 400, x: 0, y: 0, toJSON: () => ({}) }) });
  fireEvent.click(menuEntries[1]);
  expect(queryByTestId('mac-remote-window-apps-menu')).not.toBeNull();
  expect(queryByTestId('mac-stream-menu-layout')).toBeNull();
  const sourceMenu = getByTestId('mac-remote-window-apps-menu') as HTMLDivElement;
  expect(sourceMenu.getAttribute('data-expand-direction')).toBe('down');
  expect(sourceMenu.style.background).toBe('var(--shell-panelSurface)');
  expect(sourceMenu.style.color).toBe('var(--shell-panelText)');
  expect(sourceMenu.style.border).toContain('var(--shell-panelMuted)');
  expect(sourceMenu.querySelector(':scope > div > div')?.getAttribute('style')).toContain('var(--shell-panelText)');
  expect(sourceMenu.style.left).toBe('8px');
  expect(sourceMenu.style.width).toBe('304px');
  expect(sourceMenu.style.maxWidth).toBe('304px');
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth });

  fireEvent.click(menuEntries[2]);
  expect(queryByTestId('mac-stream-menu-tools')).not.toBeNull();
  expect(getByRole('button', { name: '打开文件传输' })).toBeTruthy();
  expect(getByRole('button', { name: '语音虚拟麦克风' })).toBeTruthy();
  expect(queryByTestId('mac-stream-menu-target')).toBeNull();

  fireEvent.click(menuEntries[3]);
  const quickbar = getByRole('toolbar', { name: 'Remote input shortcuts' });
  expect(quickbar.querySelector('[data-testid="mac-quickbar-row-1"]')).not.toBeNull();
  expect(quickbar.querySelector('[data-testid="mac-quickbar-clipboard-dialog-toggle"]')).not.toBeNull();
  expect(quickbar.querySelector('[data-testid="mac-quickbar-send-file-reveal"]')).not.toBeNull();
  expect(queryByTestId('mac-stream-menu-tools')).toBeNull();

  fireEvent.keyDown(menuEntries[3], { key: 'Enter', code: 'Enter' });
  fireEvent.wheel(quickbar, { deltaY: 40 });
  expect(h.frames('remote-window-input')).toHaveLength(0);
});

it('settles pointer and wheel input on its originating host when switching A to B and back', async () => {
  stubMacStreamPlayback();
  const a = harness();
  const b = harness();
  const targetB = {
    ...target,
    videoTarget: { ...target.videoTarget, windowBoundsTopLeftPx: { x: 420, y: -120, width: 200, height: 100 } },
  } as RemoteWindowStreamTargetManifest;
  const stage = (h: typeof a, id: string) => (
    <MacRemoteWindowStage open transport={h.transport} persistKey={id} onClose={() => {}} />
  );
  const { container, rerender, getByRole } = render(stage(a, 'host-a-input-test'));
  const connect = async (h: typeof a, selected: RemoteWindowStreamTargetManifest) => {
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    h.emit({ type: 'remote-window-targets-response', payload: { targets: [selected] } });
    const start = h.frames('remote-window-stream-start-v2-request').at(-1)!;
    await act(async () => h.emit({
      type: 'remote-window-stream-offer-v2',
      payload: { ...start.payload, offer: { type: 'offer', sdp: 'fixture' } },
    }));
    const video = container.querySelector('video')!;
    const surface = container.querySelector('[data-testid="mac-remote-window-surface"]') as HTMLDivElement;
    const rect = () => ({ left: 0, top: 0, width: 200, height: 100 }) as DOMRect;
    Object.defineProperties(video, { videoWidth: { value: 200, configurable: true }, videoHeight: { value: 100, configurable: true } });
    video.getBoundingClientRect = rect;
    surface.getBoundingClientRect = rect;
    surface.setPointerCapture = vi.fn();
    return surface;
  };
  const events = (h: typeof a) => h.frames('remote-window-input').map(frame => frame.payload.event);

  const surfaceA = await connect(a, target);
  const inputEntry = getByRole('button', { name: '输入' });
  fireEvent.pointerDown(inputEntry, { pointerId: 2, clientX: 10, clientY: 10, buttons: 1 });
  fireEvent.click(inputEntry);
  const inputToolbar = container.querySelector('[data-testid="mac-floating-quickbar"]')!;
  const escapeShortcut = Array.from(inputToolbar.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Esc')!;
  fireEvent.wheel(inputToolbar, { clientX: 10, clientY: 10, deltaY: 20 });
  fireEvent.keyDown(escapeShortcut, { key: 'Tab', code: 'Tab' });
  fireEvent.keyUp(escapeShortcut, { key: 'Tab', code: 'Tab' });
  expect(events(a).some((event) => event.kind === 'scroll' || (event.kind === 'key' && event.key === 'Tab'))).toBe(false);
  fireEvent.click(escapeShortcut);
  expect(events(a)).toContainEqual(expect.objectContaining({ kind: 'key', phase: 'down', key: 'Escape' }));
  fireEvent.click(inputEntry);
  expect(container.querySelector('[data-testid="mac-stream-menu-input"]')?.hasAttribute('hidden')).toBe(true);
  fireEvent.pointerDown(surfaceA, { pointerId: 7, clientX: 100, clientY: 50, buttons: 1 });
  fireEvent.wheel(surfaceA, { clientX: 100, clientY: 50, deltaY: 10 });
  rerender(stage(b, 'host-b-input-test'));
  expect(events(a)).toContainEqual(expect.objectContaining({ kind: 'pointer', phase: 'up', pointerId: 7, x: 100, y: 50 }));
  const surfaceB = await connect(b, targetB);
  fireEvent.pointerUp(surfaceB, { pointerId: 7, clientX: 100, clientY: 50 });
  expect(events(b)).not.toContainEqual(expect.objectContaining({ kind: 'pointer', phase: 'up' }));
  expect(events(b)).not.toContainEqual(expect.objectContaining({ kind: 'scroll', phase: 'end' }));
  fireEvent.pointerDown(surfaceB, { pointerId: 8, clientX: 100, clientY: 50, buttons: 1 });
  expect(events(b)).toContainEqual(expect.objectContaining({ kind: 'pointer', phase: 'down', x: 520, y: -70 }));
  rerender(stage(a, 'host-a-input-test'));
  const returned = await connect(a, target);
  fireEvent.pointerDown(returned, { pointerId: 9, clientX: 100, clientY: 50, buttons: 1 });
  expect(events(a)).toContainEqual(expect.objectContaining({ kind: 'pointer', phase: 'down', pointerId: 9, x: 100, y: 50 }));
});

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

it('prompts for another source after a matching rejection and ignores late rejections', async () => {
  stubMacStreamPlayback();
  const h = harness();
  const client = new MacRemoteWindowClient(h.transport, false);
  const size = { width: 200, height: 100 };
  const missingDisplay = {
    ...target,
    streamTargetId: 'app-window:0:display:3',
    videoTarget: { ...target.videoTarget, windowId: 'display:3', pid: 0 },
  } as RemoteWindowStreamTargetManifest;
  try {
    client.startStream(missingDisplay, size);
    const rejected = h.frames('remote-window-stream-start-v2-request').at(-1)!.payload;
    const sourceError = {
      type: 'remote-window-error',
      payload: {
        streamId: rejected.streamId,
        requestId: rejected.requestId,
        code: 'remote_window_source_unavailable',
        message: '所选显示器已断开。请刷新来源列表。',
      },
    };
    client.requestTargets();
    h.emit({ type: 'remote-window-targets-response', payload: { targets: [target] } });
    expect(client.getSnapshot().phase).toBe('connecting');
    h.emit(sourceError);
    expect(client.getSnapshot()).toMatchObject({
      phase: 'error', activeTarget: null, error: sourceError.payload.message,
    });
    await vi.advanceTimersByTimeAsync(12_000);
    expect(h.frames('remote-window-stream-start-v2-request')).toHaveLength(1);
    client.requestTargets();
    h.emit({ type: 'remote-window-targets-response', payload: { targets: [target] } });
    client.startStream(target, size);
    const replacement = h.frames('remote-window-stream-start-v2-request').at(-1)!.payload;
    await act(async () => h.emit({
      type: 'remote-window-stream-offer-v2',
      payload: { ...replacement, offer: { type: 'offer', sdp: 'fixture' } },
    }));
    h.emit(sourceError);
    expect(client.getSnapshot()).toMatchObject({
      phase: 'streaming', streamId: replacement.streamId, activeTarget: target,
    });
  } finally {
    client.dispose();
  }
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
